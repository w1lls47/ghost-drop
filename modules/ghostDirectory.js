/**
 * THE GHOST DIRECTORY (The Storage) — v1.3.3
 * --------------------------------------------
 * Permanent shelf files live in %APPDATA%\\Ghost-Drop\\Shelf\\ and remain
 * available across application restarts until explicitly deleted by the user.
 * New imports are written directly here; no per-session staging folder is used.
 */
const fs = require('fs/promises');
const fsSync = require('fs');
const os = require('os');
const path = require('path');
const https = require('https');
const http = require('http');
const PREFIX = 'GhostDrop_';
let _shelfDir = null;
let _appForTests = null;
function tempRoot() {
  return os.tmpdir();
}
// Called lazily — app must be ready before app.getPath() works.
function getShelfDir() {
  if (_shelfDir) return _shelfDir;
  // Electron is required lazily so storage operations can be tested without it.
  const app = _appForTests || require('electron').app;
  _shelfDir = path.join(app.getPath('userData'), 'Shelf');
  return _shelfDir;
}
// Allows node:test to inject an isolated Electron app path without Electron.
function setAppForTests(app) {
  _appForTests = app || null;
  _shelfDir = null;
}
/** Reduce an imported or generated filename to a safe, portable leaf name. */
function sanitizeFilename(value, fallback = 'file') {
  let name = String(value == null ? '' : value).replace(/\\/g, '/').split('/').pop() || '';
  name = name
    .replace(/[\x00-\x1f\x7f<>:"/\\|?*]/g, '_')
    .replace(/[. ]+$/g, '')
    .trim();
  if (!name || name === '.' || name === '..') name = fallback;
  if (/^(?:CON|PRN|AUX|NUL|CONIN\$|CONOUT\$|COM[1-9¹²³]|LPT[1-9¹²³])(?:\.|$)/i.test(name)) {
    name = `_${name}`;
  }
  // Keep below common per-component filesystem limits while preserving suffix.
  if (Buffer.byteLength(name, 'utf8') > 240) {
    const ext = path.extname(name);
    const stem = name.slice(0, name.length - ext.length);
    let shortened = '';
    for (const char of stem) {
      if (Buffer.byteLength(shortened + char + ext, 'utf8') > 240) break;
      shortened += char;
    }
    name = `${shortened || 'file'}${ext}`;
  }
  return name;
}
function numberedName(baseName, n) {
  const ext = path.extname(baseName);
  const stem = path.basename(baseName, ext);
  return n === 0 ? baseName : `${stem} (${n})${ext}`;
}
/** Atomically reserve a new direct-child path using exclusive file creation. */
async function uniquePath(dir, requestedName) {
  await fs.mkdir(dir, { recursive: true });
  const baseName = sanitizeFilename(requestedName);
  for (let n = 0; ; n++) {
    const dest = path.join(dir, numberedName(baseName, n));
    try {
      const handle = await fs.open(dest, 'wx');
      await handle.close();
      return dest;
    } catch (err) {
      if (err.code !== 'EEXIST') throw err;
    }
  }
}
// --- STARTUP ROUTINES -------------------------------------------------------
/** Sweep %TEMP% for GhostDrop_* folders left by any previous crash. */
async function purgeOrphans() {
  const root = tempRoot();
  let entries = [];
  try { entries = await fs.readdir(root, { withFileTypes: true }); } catch { return; }
  const orphans = entries.filter(e => e.isDirectory() && e.name.startsWith(PREFIX));
  await Promise.all(orphans.map(e =>
    fs.rm(path.join(root, e.name), { recursive: true, force: true }).catch(() => {})
  ));
}
/** Copy a local file into the permanent shelf. Returns its new shelf path. */
async function copyFileIn(sourcePath) {
  const dest = await uniquePath(getShelfDir(), path.basename(String(sourcePath).replace(/\\/g, '/')));
  try {
    await fs.copyFile(sourcePath, dest);
    return dest;
  } catch (err) {
    await fs.unlink(dest).catch(() => {});
    throw err;
  }
}
function urlFileName(url) {
  try {
    const parsed = new URL(url);
    const leaf = decodeURIComponent(path.posix.basename(parsed.pathname)) || 'download';
    return sanitizeFilename(leaf, 'download');
  } catch {
    return 'download';
  }
}
/** Fetch a remote URL into the shelf, following up to five HTTP(S) redirects. */
async function fetchUrlToShelf(url, redirectCount = 0) {
  let parsed;
  try { parsed = new URL(url); } catch { throw new Error('Only http/https URLs are supported'); }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http/https URLs are supported');
  }
  if (redirectCount > 5) throw new Error('Too many redirects');

  return new Promise((resolve, reject) => {
    const rawName = urlFileName(parsed.href);
    const protocol = parsed.protocol === 'https:' ? https : http;
    const req = protocol.get(parsed, {
      headers: { 'User-Agent': 'Mozilla/5.0 Ghost-Drop/1.2' },
      timeout: 30000,
    }, async (res) => {
      if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
        res.resume();
        let redirectUrl;
        try { redirectUrl = new URL(res.headers.location, parsed).href; } catch (err) { reject(err); return; }
        fetchUrlToShelf(redirectUrl, redirectCount + 1).then(resolve).catch(reject);
        return;
      }
      if (res.statusCode !== 200) {
        res.resume();
        reject(new Error(`HTTP ${res.statusCode}`));
        return;
      }
      let name = rawName;
      if (!path.extname(name)) {
        const ct = res.headers['content-type'] || '';
        if (ct.includes('image/png')) name += '.png';
        else if (ct.includes('image/jpeg')) name += '.jpg';
        else if (ct.includes('image/gif')) name += '.gif';
        else if (ct.includes('image/webp')) name += '.webp';
        else if (ct.includes('image/svg')) name += '.svg';
        else if (ct.includes('image/bmp')) name += '.bmp';
        else if (ct.includes('video/mp4')) name += '.mp4';
        else if (ct.includes('application/pdf')) name += '.pdf';
      }
      let dest;
      try { dest = await uniquePath(getShelfDir(), name); } catch (err) {
        res.resume();
        reject(err);
        return;
      }
      const writeStream = fsSync.createWriteStream(dest);
      res.pipe(writeStream);
      writeStream.on('finish', () => {
        writeStream.close();
        resolve(dest);
      });
      writeStream.on('error', err => {
        writeStream.close();
        fs.unlink(dest).catch(() => {});
        reject(err);
      });
      res.on('error', err => {
        writeStream.close();
        fs.unlink(dest).catch(() => {});
        reject(err);
      });
    });
    req.on('timeout', () => {
      req.destroy();
      reject(new Error('Request timed out'));
    });
    req.on('error', reject);
  });
}
/** Write a raw buffer (from a browser blob / canvas export) to the shelf. */
async function writeBufferToShelf(buffer, fileName) {
  const dest = await uniquePath(getShelfDir(), fileName || 'file');
  try {
    await fs.writeFile(dest, Buffer.from(buffer));
    return dest;
  } catch (err) {
    await fs.unlink(dest).catch(() => {});
    throw err;
  }
}
/** Return regular files only; directories and symlinks are not shelf items. */
async function listShelfFiles() {
  const shelf = getShelfDir();
  await fs.mkdir(shelf, { recursive: true });
  const entries = await fs.readdir(shelf, { withFileTypes: true });
  return entries
    .filter(entry => entry.isFile())
    .map(entry => ({ name: entry.name, path: path.join(shelf, entry.name) }))
    .sort((a, b) => a.name.localeCompare(b.name));
}
/** Delete only a regular, direct-child file identified by its shelf filename. */
async function deleteShelfFile(fileName) {
  if (typeof fileName !== 'string' || !fileName || path.basename(fileName) !== fileName || /[\\/]/.test(fileName)) return false;
  const shelf = getShelfDir();
  const dest = path.resolve(shelf, fileName);
  if (path.dirname(dest) !== path.resolve(shelf)) return false;
  try {
    const stat = await fs.lstat(dest);
    if (!stat.isFile()) return false;
    await fs.unlink(dest);
    return true;
  } catch {
    return false;
  }
}
module.exports = {
  purgeOrphans,
  copyFileIn,
  fetchUrlToShelf,
  writeBufferToShelf,
  listShelfFiles,
  deleteShelfFile,
  setAppForTests,
  PREFIX,
};
