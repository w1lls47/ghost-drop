const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const rendererSource = fs.readFileSync(
  path.join(__dirname, '..', 'renderer', 'renderer.js'),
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
      expand: () => { expandCalls++; },
      collapseDone: () => {},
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
