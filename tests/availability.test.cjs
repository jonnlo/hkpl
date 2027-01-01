const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const vm = require('node:vm');

const app = readFileSync(require.resolve('../assets/app.js'), 'utf8').split('\nstart().catch(')[0];
const NOW = Date.parse('2027-01-01T10:00:00+08:00');
const checkedAt = new Date(NOW - 3600000).toISOString();
const oldCheckedAt = new Date(NOW - 37 * 3600000).toISOString();
class FixedDate extends Date { static now() { return NOW; } }
function page(books, snapshot) {
  const context = vm.createContext({
    document: { getElementById: () => ({}) },
    localStorage: { getItem: () => null },
    Date: FixedDate, Intl, URL, URLSearchParams, inputBooks: books, inputSnapshot: snapshot,
  });
  vm.runInContext(app, context);
  vm.runInContext('books = inputBooks; snapshot = inputSnapshot;', context);
  return expression => vm.runInContext(expression, context);
}
const book = (id, title = id) => ({ id, title, author: 'Author', isbn: '' });
const result = (b, status, overrides = {}) => ({
  identity: [b.title, b.author, b.isbn], status, checkedAt, lastAttemptFailed: false,
  ...(status === 'available' ? { count: 3, locations: [{ library: 'Central', count: 2 }, { library: 'West', count: 1 }] } : {}),
  ...overrides,
});
test('availability tiers retain last-known results when refresh fails', () => {
  const books = ['a', 'b', 'c', 'd'].map(id => book(id));
  const run = page(books, { books: {
    a: result(books[0], 'available', { lastAttemptFailed: true }),
    b: result(books[1], 'unavailable'), c: result(books[2], 'missing'),
    d: { identity: ['d', 'Author', ''], lastAttemptFailed: true },
  } });
  assert.equal(run("books.filter(b => matchesBook(b, browseRoute())).length"), 2);
  assert.equal(run("books.filter(b => matchesBook(b, browseRoute({status:'available'}))).length"), 1);
  assert.equal(run("books.filter(b => matchesBook(b, browseRoute({status:'all'}))).length"), 4);
  assert.equal(run("statusLabel(getStatus(books[0]))"), 'Last checked: 3 copies available');
  assert.equal(run("statusKind(getStatus(books[3]))"), 'unchecked');
});
test('old and failed checks remain stale and current checks do not', () => {
  const b = book('a');
  const run = page([b], { books: { a: result(b, 'available', { checkedAt: oldCheckedAt }) } });
  assert.equal(run('isStale(getStatus(books[0]))'), true);
  assert.equal(run('isStale({checkedAt: inputSnapshot.books.a.checkedAt, lastAttemptFailed:true})'), true);
  assert.equal(run('isStale({})'), false);
});
test('different edition holdings cannot be reused', () => {
  const b = book('a');
  const run = page([b], { books: { a: result(b, 'available', { identity: ['a', 'Author', 'different ISBN'] }) } });
  assert.equal(run('statusKind(getStatus(books[0]))'), 'unchecked');
  assert.equal(run('isAtHkpl(getStatus(books[0]))'), false);
});
test('branch filters and copy sorting scope to selected holdings', () => {
  const b = book('a');
  const run = page([b], { books: { a: result(b, 'available') } });
  assert.equal(run("scopedCount(getStatus(books[0]), browseRoute({filters:{branch:['Central']}}))"), 2);
  assert.equal(run("scopedLocations(getStatus(books[0]), browseRoute({filters:{branch:['West']}})).length"), 1);
  assert.equal(run("matchesBook(books[0], browseRoute({filters:{branch:['Elsewhere']}}))"), false);
});
test('award year and result must match the same recognition', () => {
  const b = { ...book('a'), recognitions: [
    { name: 'Booker Prize', year: '2024', result: 'Shortlist' },
    { name: 'Pulitzer Prize for Fiction', year: '2025', result: 'Winner' },
  ] };
  const run = page([b], { books: {} });
  assert.equal(run("matchesBook(books[0], browseRoute({status:'all', filters:{award:['Booker Prize'],result:['Winner']}}))"), false);
  assert.equal(run("matchesBook(books[0], browseRoute({status:'all', filters:{award:['Booker Prize'],awardYear:['2024'],result:['Shortlist']}}))"), true);
});
test('shuffle is reproducible and search includes themes and original language', () => {
  const books = [{ ...book('a'), themes: ['Memory'], originalLanguage: 'Korean' }, book('b'), book('c')];
  const run = page(books, { books: {} });
  assert.equal(run("matchesBook(books[0], browseRoute({status:'all',q:'korean memory'}))"), true);
  assert.equal(run("shuffled(books, 42).map(b=>b.id).join() === shuffled(books, 42).map(b=>b.id).join()"), true);
});
test('stale unmatched and unavailable labels remain distinct', () => {
  const run = page([], { books: {} });
  assert.equal(run("cardStatusLabel({status:'missing',lastAttemptFailed:true})"), 'No HKPL match · last check');
  assert.equal(run("cardStatusLabel({status:'unavailable',lastAttemptFailed:true})"), 'None available · last check');
});
test('award facet counts use matching recognition records', () => {
  const b = { ...book('a'), recognitions: [
    { name: 'Booker Prize', year: '2018', result: 'Shortlist' },
    { name: 'Pulitzer Prize for Fiction', year: '2019', result: 'Winner' },
  ] };
  const run = page([b], { books: {} });
  assert.equal(run("allFacetOptions('awardYear', browseRoute({status:'all',filters:{award:['Pulitzer Prize for Fiction'],result:['Winner']}})).map(x=>x[0]).join()"), '2019');
});
