const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rendererSource = fs.readFileSync(
  path.join(__dirname, '..', 'renderer', 'renderer.js'),
  'utf8'
);
const stylesheet = fs.readFileSync(
  path.join(__dirname, '..', 'renderer', 'style.css'),
  'utf8'
);
const htmlSource = fs.readFileSync(
  path.join(__dirname, '..', 'renderer', 'index.html'),
  'utf8'
);

class FakeClassList {
  constructor() { this.values = new Set(); }
  add(value) { this.values.add(value); }
  remove(value) { this.values.delete(value); }
  contains(value) { return this.values.has(value); }
  toggle(value, force = !this.values.has(value)) {
    if (force) this.values.add(value);
    else this.values.delete(value);
    return force;
  }
}

class FakeElement {
  constructor() {
    this.classList = new FakeClassList();
    this.dataset = {};
    this.handlers = {};
    this.children = [];
    this._innerHTML = '';
  }
  addEventListener(type, handler) { this.handlers[type] = handler; }
  appendChild(child) { this.children.push(child); return child; }
  append(...children) { this.children.push(...children); }
  setAttribute() {}
  set innerHTML(value) {
    this._innerHTML = value;
    if (value === '') this.children = [];
  }
  get innerHTML() { return this._innerHTML; }
}

function createRenderer(savedFiles = [], options = {}) {
  let hovering = false;
  let expandCalls = 0;
  let confirmResult = options.confirmResult ?? true;
  const deletedNames = [];
  const elementIds = [
    'dropzone', 'count', 'filePanel', 'fileList', 'pinBtn', 'clearAllBtn',
  ];
  const elements = Object.fromEntries(elementIds.map(id => [id, new FakeElement()]));
  const body = new FakeElement();
  body.matches = selector => selector === ':hover' && hovering;
  const windowHandlers = {};
  const window = {
    addEventListener(type, handler) { windowHandlers[type] = handler; },
    confirm: () => confirmResult,
    alert: () => {},
    ghostDrop: {
      listShelf: () => Promise.resolve(savedFiles),
      expand: () => { expandCalls++; return options.expandPromise ?? Promise.resolve(true); },
      collapseDone: () => Promise.resolve(true),
      deleteFile: async name => { deletedNames.push(name); return true; },
      startNativeDrag: () => {},
    },
  };
  const document = {
    body,
    getElementById: id => elements[id],
    createElement: () => new FakeElement(),
  };
  const context = {
    window,
    document,
    console,
    setTimeout,
    clearTimeout,
    requestAnimationFrame: callback => callback(),
    CSS: { escape: value => value },
  };

  vm.runInNewContext(rendererSource, context, { filename: 'renderer.js' });
  const restored = new Promise(resolve => setImmediate(resolve));

  return {
    body,
    elements,
    windowHandlers,
    deletedNames,
    setHover(value) { hovering = value; },
    setConfirmResult(value) { confirmResult = value; },
    getExpandCalls() { return expandCalls; },
    restored,
  };
}

function delay(ms = 120) {
  return new Promise(resolve => setTimeout(resolve, ms));
}

const twoFiles = [
  { name: 'first.txt', path: 'C:/Shelf/first.txt' },
  { name: 'second.txt', path: 'C:/Shelf/second.txt' },
];

test('restored shelf stays collapsed outside, then expands from mouse movement alone', async () => {
  const app = createRenderer(twoFiles);
  await app.restored;
  assert.equal(app.getExpandCalls(), 0);
  assert.equal(app.body.dataset.state, 'populated');

  app.setHover(true);
  app.windowHandlers.mousemove({ buttons: 0 });
  await delay();

  assert.equal(app.getExpandCalls(), 1);
  assert.equal(app.body.dataset.state, 'expanded');
});

test('one restored file never expands, and an empty shelf returns to idle', async () => {
  const oneFile = createRenderer([twoFiles[0]]);
  await oneFile.restored;
  oneFile.setHover(true);
  oneFile.windowHandlers.mousemove({ buttons: 0 });
  await delay();
  assert.equal(oneFile.getExpandCalls(), 0);
  assert.equal(oneFile.body.dataset.state, 'populated');

  const empty = createRenderer([]);
  await empty.restored;
  assert.equal(empty.body.dataset.state, 'idle');
  assert.equal(empty.elements.count.classList.contains('hidden'), true);
});

test('native drag-out does not leave the icon stuck in active drag state', async () => {
  const app = createRenderer(twoFiles);
  await app.restored;

  app.elements.dropzone.handlers.dragstart({ preventDefault() {} });
  assert.equal(app.body.dataset.state, 'populated');

  // A synthesized dragenter during the outbound OS drag must be ignored.
  app.windowHandlers.dragenter();
  assert.equal(app.body.dataset.state, 'populated');

  // Once the pointer is free, a later inbound file drag must still work.
  app.windowHandlers.mousemove({ buttons: 0 });
  app.windowHandlers.dragenter();
  assert.equal(app.body.dataset.state, 'hover');
  app.windowHandlers.dragleave();
  assert.equal(app.body.dataset.state, 'populated');
});

test('pointer re-entry cancels an expanded shelf collapse timer', async () => {
  const app = createRenderer(twoFiles);
  await app.restored;
  app.setHover(true);
  app.body.handlers.pointerenter();
  await delay(380); // allow the open transition and resize guard to finish
  assert.equal(app.body.dataset.state, 'expanded');

  app.setHover(false);
  app.body.handlers.pointerleave();
  app.setHover(true);
  app.body.handlers.pointerenter();
  await delay(900); // longer than the normal leave delay

  assert.equal(app.body.dataset.state, 'expanded');
  assert.equal(app.elements.filePanel.classList.contains('collapsing'), false);
});

test('a real pointer leave during window resize is reconciled after the guard', async () => {
  const app = createRenderer(twoFiles);
  await app.restored;
  app.setHover(true);
  app.body.handlers.pointerenter();
  await delay(80); // open has started, resize guard is still active

  app.setHover(false);
  app.body.handlers.pointerleave(); // transient-event guard suppresses this event
  await delay(1100); // guard expires, then the ordinary 800 ms leave delay elapses

  assert.equal(app.body.dataset.state, 'populated');
  assert.equal(app.elements.filePanel.classList.contains('collapsing'), true);
});

test('hover animation waits for native resize acknowledgement without duplicate expansions', async () => {
  let acknowledgeResize;
  const expandPromise = new Promise(resolve => { acknowledgeResize = resolve; });
  const app = createRenderer(twoFiles, { expandPromise });
  await app.restored;
  app.setHover(true);
  app.body.handlers.pointerenter();
  await delay(80); // hover delay elapsed, but native window resize is still pending

  assert.equal(app.getExpandCalls(), 1);
  assert.equal(app.body.dataset.state, 'populated'); // panel remains hidden until bounds are ready

  app.windowHandlers.mousemove({ buttons: 0 });
  await delay(80);
  assert.equal(app.getExpandCalls(), 1); // in-flight expansion is not restarted

  acknowledgeResize(true);
  await delay(40);
  assert.equal(app.body.dataset.state, 'expanded');
});

test('image thumbnails load lazily and decode asynchronously', async () => {
  const imageFile = { name: 'preview.png', path: 'C:/Shelf/preview.png' };
  const app = createRenderer([imageFile]);
  await app.restored;

  const image = app.elements.fileList.children[0].children[0].children[0];
  assert.equal(image.loading, 'lazy');
  assert.equal(image.decoding, 'async');
});

test('count font is locally bundled and filenames keep their inherited font', () => {
  const countRule = stylesheet.match(/#count\s*\{([^}]*)\}/);
  const filenameRule = stylesheet.match(/\.file-name\s*\{([^}]*)\}/);
  assert.ok(countRule);
  assert.ok(filenameRule);
  assert.match(stylesheet, /BebasNeue-Regular\.ttf/);
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'renderer', 'assets', 'BebasNeue-Regular.ttf')));
  assert.ok(fs.existsSync(path.join(__dirname, '..', 'renderer', 'assets', 'BebasNeue-OFL.txt')));
  assert.match(countRule[1], /font-family:\s*"Bebas Neue"/);
  assert.doesNotMatch(filenameRule[1], /font-family/i);
});

test('panel animation avoids backdrop blur and max-height transitions; Clear all has an SVG icon', () => {
  assert.match(stylesheet, /transform 220ms cubic-bezier/);
  assert.doesNotMatch(stylesheet, /backdrop-filter\s*:/i);
  assert.doesNotMatch(stylesheet, /max-height\s+\d+ms/i);
  assert.match(htmlSource, /id="clearAllBtn"[\s\S]*?<svg/);
  assert.match(stylesheet, /\.clear-all-btn\s*\{[^}]*opacity:\s*0\.95/s);
  // The .collapsing override must keep opacity and transform durations
  // aligned (both 180 ms) so the compositor finishes both together.
  assert.match(stylesheet, /\.collapsing\s*\{[\s\S]*?opacity\s+180ms[\s\S]*?transform\s+180ms/);
});

test('Clear all confirms before deleting every file and returns the shelf to idle', async () => {
  const app = createRenderer(twoFiles);
  await app.restored;
  app.setHover(true);
  app.body.handlers.pointerenter();
  await delay();
  assert.equal(app.getExpandCalls(), 1);

  const clearButton = app.elements.clearAllBtn;
  await clearButton.handlers.click({ stopPropagation() {} });

  assert.deepEqual(app.deletedNames, ['first.txt', 'second.txt']);
  assert.equal(app.body.dataset.state, 'idle');
  assert.equal(app.elements.count.classList.contains('hidden'), true);
  assert.equal(app.elements.fileList.children.length, 0);
});
