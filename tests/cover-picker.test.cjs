const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../assets/editor.js'), 'utf8');
const editor = import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

class Element {
  constructor(tag = '') {
    this.tag = tag;
    this.children = [];
    this.listeners = {};
    this.attributes = {};
    this.value = '';
    this.hidden = false;
  }
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; }
  after() {}
  closest() { return this; }
  addEventListener(type, listener) { (this.listeners[type] ||= []).push(listener); }
  setAttribute(key, value) { this.attributes[key] = value; }
  getAttribute(key) { return key === 'src' ? this.src || null : this.attributes[key]; }
  removeAttribute(key) { delete this.attributes[key]; if (key === 'src') delete this.src; }
  focus() { this.focused = true; }
  fire(type) { for (const listener of this.listeners[type] || []) listener({ target: this }); }
}

test('cover options preview before staging, support undo, and expire when identity changes', async t => {
  const ids = new Map();
  const created = [];
  const byId = id => {
    if (!ids.has(id)) ids.set(id, new Element(id));
    return ids.get(id);
  };
  const fields = Object.fromEntries(['genres', 'title', 'author', 'category'].map(key => [key, new Element(key)]));
  byId('editor-form').elements = fields;
  const document = {
    getElementById: byId,
    createTextNode: text => text,
  };
  const previousDocument = globalThis.document;
  globalThis.document = document;
  t.after(() => { globalThis.document = previousDocument; });
  const candidates = [
    { image: 'FIRST', width: 400, height: 600, source: 'One' },
    { image: 'SECOND', width: 200, height: 300, source: 'Two' },
  ];
  const fetch = t.mock.method(globalThis, 'fetch', async url => {
    assert.match(url, /options=1/);
    return Response.json({ covers: candidates });
  });
  const { setupEditor } = await editor;
  setupEditor({
    node: (tag, text, cls) => {
      const element = new Element(tag);
      element.textContent = text;
      element.className = cls;
      created.push(element);
      return element;
    },
    load() {}, setStatus() {}, safeUrl() {}, coverUrl() {},
  });
  byId('isbn').value = '9780140328721';
  fields.title.value = 'Title';
  fields.author.value = 'Author';
  byId('cover-find').fire('click');
  await new Promise(resolve => setImmediate(resolve));
  const picker = created.find(element => element.className === 'cover-picker');
  assert.equal(picker.hidden, false);
  const [grid, preview] = picker.children.slice(2);
  grid.children[1].fire('click');
  assert.equal(preview.hidden, false);
  assert.match(preview.children[0].src, /SECOND$/);
  assert.equal(byId('cover-preview').src, undefined);
  preview.children[2].fire('click');
  assert.match(byId('cover-preview').src, /SECOND$/);
  assert.equal(byId('cover-undo').hidden, false);
  byId('cover-undo').fire('click');
  assert.equal(byId('cover-preview').src, undefined);
  byId('cover-find').fire('click');
  await new Promise(resolve => setImmediate(resolve));
  fields.author.value = 'Different author';
  fields.author.fire('input');
  assert.equal(picker.hidden, true);
  assert.equal(fetch.mock.callCount(), 2);
});
