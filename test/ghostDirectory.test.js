'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const http = require('node:http');
const ghostDirectory = require('../modules/ghostDirectory');

async function createAppRoot(t) {
  const userData = await fs.mkdtemp(path.join(os.tmpdir(), 'ghost-drop-test-'));
  const app = { getPath: name => {
    assert.equal(name, 'userData');
    return userData;
  } };
  ghostDirectory.setAppForTests(app);
  t.after(async () => {
    ghostDirectory.setAppForTests(null);
    await fs.rm(userData, { recursive: true, force: true });
  });
  return { userData, shelf: path.join(userData, 'Shelf'), app };
}

test('shelf files persist and listing returns only regular files', async t => {
  const { shelf, app } = await createAppRoot(t);
  const savedPath = await ghostDirectory.writeBufferToShelf('persistent data', 'kept.txt');
  await fs.mkdir(path.join(shelf, 'a-folder'));
  await fs.utimes(savedPath, new Date(0), new Date(0));

  // Simulate a process restart: resolve a fresh shelf path from the same app data.
  ghostDirectory.setAppForTests(app);
  const listed = await ghostDirectory.listShelfFiles();
  assert.deepEqual(listed, [{ name: 'kept.txt', path: savedPath }]);
  assert.equal(await fs.readFile(savedPath, 'utf8'), 'persistent data');
});

test('deletion removes the actual shelf file and rejects traversal', async t => {
  const { userData, shelf } = await createAppRoot(t);
  const actualPath = await ghostDirectory.writeBufferToShelf('delete me', 'remove.txt');
  const outsidePath = path.join(userData, 'outside.txt');
  await fs.writeFile(outsidePath, 'outside must remain');

  assert.equal(await ghostDirectory.deleteShelfFile('../outside.txt'), false);
  assert.equal(await ghostDirectory.deleteShelfFile(path.join(shelf, 'remove.txt')), false);
  assert.equal(await fs.readFile(outsidePath, 'utf8'), 'outside must remain');
  assert.equal(await ghostDirectory.deleteShelfFile('remove.txt'), true);
  await assert.rejects(fs.access(actualPath));
  assert.equal(await ghostDirectory.deleteShelfFile('remove.txt'), false);
});

test('unsafe imported and generated names are contained within the shelf', async t => {
  const { userData, shelf } = await createAppRoot(t);
  const traversalPath = await ghostDirectory.writeBufferToShelf('safe', '../../outside.txt');
  const windowsPath = await ghostDirectory.writeBufferToShelf('also safe', 'C:\\..\\bad?.png');
  const reservedPath = await ghostDirectory.writeBufferToShelf('device name', 'CON.txt');

  assert.equal(path.dirname(traversalPath), shelf);
  assert.equal(path.dirname(windowsPath), shelf);
  assert.equal(path.basename(reservedPath), '_CON.txt');
  assert.equal(path.basename(traversalPath), 'outside.txt');
  assert.ok(!path.basename(windowsPath).includes('?'));
  await assert.rejects(fs.access(path.join(userData, 'outside.txt')));
  assert.ok((await ghostDirectory.listShelfFiles()).every(item => path.dirname(item.path) === shelf));
});

test('concurrent imports with the same name allocate distinct files without overwriting', async t => {
  const { shelf } = await createAppRoot(t);
  const payloads = Array.from({ length: 24 }, (_, index) => `payload-${index}`);
  const paths = await Promise.all(payloads.map(payload =>
    ghostDirectory.writeBufferToShelf(payload, 'duplicate.bin')
  ));

  assert.equal(new Set(paths).size, payloads.length);
  const contents = await Promise.all(paths.map(file => fs.readFile(file, 'utf8')));
  assert.deepEqual(new Set(contents), new Set(payloads));
  assert.ok(paths.every(file => path.dirname(file) === shelf));
});

test('HTTP download supports a relative redirect and an ordinary fetch', async t => {
  const { shelf } = await createAppRoot(t);
  const server = http.createServer((req, res) => {
    if (req.url === '/redirect/start') {
      res.writeHead(302, { Location: '../downloads/redirected.bin' });
      res.end();
    } else if (req.url === '/downloads/redirected.bin') {
      res.writeHead(200, { 'Content-Type': 'application/octet-stream' });
      res.end('redirect payload');
    } else if (req.url === '/plain.txt') {
      res.writeHead(200, { 'Content-Type': 'text/plain' });
      res.end('ordinary payload');
    } else {
      res.writeHead(404);
      res.end('not found');
    }
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  t.after(() => new Promise(resolve => server.close(resolve)));
  const base = `http://127.0.0.1:${server.address().port}`;

  const redirectedPath = await ghostDirectory.fetchUrlToShelf(`${base}/redirect/start`);
  const plainPath = await ghostDirectory.fetchUrlToShelf(`${base}/plain.txt`);
  assert.equal(path.basename(redirectedPath), 'redirected.bin');
  assert.equal(await fs.readFile(redirectedPath, 'utf8'), 'redirect payload');
  assert.equal(path.basename(plainPath), 'plain.txt');
  assert.equal(await fs.readFile(plainPath, 'utf8'), 'ordinary payload');
  assert.ok([redirectedPath, plainPath].every(file => path.dirname(file) === shelf));
  await assert.rejects(ghostDirectory.fetchUrlToShelf('file:///etc/passwd'), /Only http\/https/);
});
