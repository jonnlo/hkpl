const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const app = readFileSync(require.resolve('../assets/app.js'), 'utf8').split('\nstart().catch(')[0];
const NOW = Date.parse('2027-01-01T10:00:00+08:00');
const checkedAt = new Date(NOW - 3600000).toISOString();
const oldCheckedAt = new Date(NOW - 37 * 3600000).toISOString();

class Element {
  constructor() { this.children = []; this.value = ''; this.dataset = {}; this.hidden = false; }
  setAttribute() {}
  addEventListener() {}
  append(...children) { this.children.push(...children); }
  replaceChildren(...children) { this.children = children; this.value = ''; }
  get lastElementChild() { return this.children.at(-1); }
  get childElementCount() { return this.children.length; }
  querySelector() { return this.children[0]; }
  querySelectorAll() { return this.children; }
}

function createPage(books, snapshot) {
  const elements = new Map();
  const get = id => {
    if (!elements.has(id)) elements.set(id, new Element());
    return elements.get(id);
  };
  const available = new Element();
  available.dataset.status = 'available';
  const all = new Element();
  all.dataset.status = 'all';
  get('status-filter').append(available, all);
  class FixedDate extends Date { static now() { return NOW; } }
  class Option extends Element { constructor(label, value) { super(); this.textContent = label; this.value = value; } }
  const context = vm.createContext({
    document: { getElementById: get, createElement: () => new Element(), baseURI: 'https://example.com/' },
    URL, Date: FixedDate, Intl, Option, inputBooks: books, inputSnapshot: snapshot,
  });
  vm.runInContext(app, context);
  vm.runInContext('books = inputBooks; snapshot = inputSnapshot; render();', context);
  return { get, available, run: script => vm.runInContext(script, context) };
}

const book = (id, title = id) => ({ id, title, author: 'Author', isbn: '' });
const result = (b, status, overrides = {}) => ({
  identity: [b.title, b.author, b.isbn], status, checkedAt, lastAttemptFailed: false,
  ...(status === 'available' ? { count: 1, locations: [{ library: 'Central', count: 1 }] } : {}),
  ...overrides,
});

function badge(card) { return card.children[1].children[0]; }

test('all-failed refresh retains last-known available books and branch filters', () => {
  const books = [book('a'), book('b'), book('c')];
  const page = createPage(books, { books: {
    a: result(books[0], 'available', { lastAttemptFailed: true }),
    b: result(books[1], 'unavailable', { lastAttemptFailed: true }),
    c: result(books[2], 'missing', { lastAttemptFailed: true }),
  } });
  assert.equal(page.get('result-count').textContent, '1 of 3 books');
  assert.equal(page.available.textContent, 'Available at last check');
  assert.match(page.get('availability-notice').textContent, /3 of 3 books could not be refreshed/);
  assert.equal(badge(page.get('book-list').children[0]).textContent, 'Last known: 1 copy available');
  assert.equal(page.get('branch').children[1].value, 'Central');
  page.get('branch').value = 'Central';
  page.run('render()');
  assert.equal(page.get('result-count').textContent, '1 of 3 books');
  page.get('branch').value = '';
  page.run("setStatus('all')");
  assert.equal(page.get('result-count').textContent, '3 of 3 books');
});

test('fresh successful checks restore the usual availability view', () => {
  const books = [book('a'), book('b')];
  const page = createPage(books, { books: { a: result(books[0], 'available'), b: result(books[1], 'unavailable') } });
  assert.equal(page.get('result-count').textContent, '1 of 2 books');
  assert.equal(page.available.textContent, 'Available now');
  assert.equal(page.get('availability-notice').hidden, true);
  assert.equal(badge(page.get('book-list').children[0]).textContent, '1 copy available');
});

test('older results remain visible and identify their age', () => {
  const a = book('a');
  const page = createPage([a], { books: { a: result(a, 'available', { checkedAt: oldCheckedAt }) } });
  assert.equal(page.get('result-count').textContent, '1 of 1 book');
  assert.equal(page.available.textContent, 'Available at last check');
  assert.match(page.get('availability-notice').textContent, /1 book has results older than 36 hours/);
});

test('no successful availability result during an outage is unknown, not zero availability', () => {
  const a = book('a');
  const page = createPage([a], { books: { a: { identity: [a.title, a.author, a.isbn], lastAttemptFailed: true } } });
  assert.equal(page.get('result-count').textContent, '0 of 1 book');
  assert.equal(page.get('empty-title').textContent, 'Current availability is unknown');
});

test('current availability stays empty when successful checks found no copies', () => {
  const a = book('a');
  const page = createPage([a], { books: { a: result(a, 'unavailable') } });
  assert.equal(page.get('empty-title').textContent, 'No available copies in the latest checks');
  assert.equal(page.get('availability-notice').hidden, true);
});

test('saved holdings from a different edition are never reused', () => {
  const a = book('a');
  const page = createPage([a], { books: { a: result(a, 'available', { identity: [a.title, a.author, 'different ISBN'] }) } });
  assert.equal(page.get('result-count').textContent, '0 of 1 book');
  assert.equal(page.get('empty-title').textContent, 'Current availability is unknown');
});
