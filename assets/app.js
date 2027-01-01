const byId = id => document.getElementById(id);
const search = byId('search');
const branch = byId('branch');
const source = byId('source');
const genre = byId('genre');
const statusFilter = byId('status-filter');
const bookList = byId('book-list');

const categoryNames = { award: 'Book awards', booktok: 'BookTok', other: 'Other picks' };
const staleAfter = 36 * 60 * 60 * 1000;
const hongKongTime = new Intl.DateTimeFormat('en-HK', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Hong_Kong',
});

let books = [];
let snapshot = {};
let availabilityOnly = true;
let editor = null;
let snapshotLoadFailed = false;
let syncFailed = false;

function node(tag, content = '', className = '') {
  const element = document.createElement(tag);
  if (content) element.textContent = content;
  if (className) element.className = className;
  return element;
}

function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch {
    return null;
  }
}

function coverUrl(value) {
  if (/^covers\/[a-z0-9_-]+\.jpe?g$/i.test(value || '')) {
    return new URL(value, document.baseURI);
  }
  return safeUrl(value);
}

function genresOf(book) {
  return Array.isArray(book.genres) ? book.genres : [];
}

function externalLink(label, url) {
  const link = node('a', label);
  link.href = url.href;
  link.target = '_blank';
  link.rel = 'noreferrer';
  return link;
}

function getStatus(book) {
  const saved = snapshot.books?.[book.id];
  const identity = [book.title, book.author || '', book.isbn || ''];
  if (!saved || !identity.every((value, index) => saved.identity?.[index] === value)) return {};
  return saved;
}

function isStale(status) {
  return Boolean(status.lastAttemptFailed ||
    (status.checkedAt && Date.now() - Date.parse(status.checkedAt) > staleAfter));
}

function isAvailable(status) {
  // A failed recheck does not invalidate the last successful result.
  return status.status === 'available';
}

function updateAvailabilityNotice(rows) {
  const failed = rows.filter(({ status }) => status.lastAttemptFailed).length;
  const outdated = rows.filter(({ status }) => !status.lastAttemptFailed && isStale(status)).length;
  const unchecked = rows.filter(({ status }) => !status.status && !status.lastAttemptFailed).length;
  const hasStaleAvailable = rows.some(({ status }) => isAvailable(status) && isStale(status));
  statusFilter.querySelector('[data-status="available"]').textContent =
    hasStaleAvailable ? 'Available at last check' : 'Available now';

  const messages = [];
  if (syncFailed) messages.push('Could not sync with the live site.');
  if (snapshotLoadFailed) messages.push('Could not load saved HKPL availability.');
  if (failed) messages.push(`${failed} of ${rows.length} books could not be refreshed.`);
  if (outdated) messages.push(`${outdated} ${outdated === 1 ? 'book has' : 'books have'} results older than 36 hours.`);
  if (unchecked && !snapshotLoadFailed) messages.push(`${unchecked} ${unchecked === 1 ? 'book is' : 'books are'} awaiting an availability check.`);
  if (failed || outdated || syncFailed) {
    messages.push('Showing last successful results where available. Availability and branch holdings may have changed.');
  }
  const notice = byId('availability-notice');
  notice.textContent = messages.join(' ');
  notice.hidden = !messages.length;
  return Boolean(failed || outdated || unchecked || snapshotLoadFailed || syncFailed);
}

function statusLabel(status) {
  switch (status.status) {
    case 'available':
      return `${status.count} ${status.count === 1 ? 'copy' : 'copies'} available`;
    case 'unavailable':
      return 'Found, none available';
    case 'missing':
      return 'No print match';
    default:
      return status.lastAttemptFailed ? 'Check failed' : 'Awaiting check';
  }
}

function recommendations(book) {
  const label = book.source || (book.category === 'award' ? 'Book award' :
    book.category === 'booktok' ? 'BookTok' : '');
  const primary = label || book.sourceUrl ? [{ label, url: book.sourceUrl }] : [];
  return [...primary, ...(book.additionalSources || [])];
}

function coverFor(book) {
  const cover = node('div', '', 'cover');
  const initials = book.title.split(/\s+/).slice(0, 3).map(word => [...word][0]).join('');
  const placeholder = node('span', initials, 'cover-placeholder');
  cover.setAttribute('aria-hidden', 'true');
  cover.append(placeholder);
  const url = coverUrl(book.cover);
  if (url) {
    const image = node('img');
    image.alt = '';
    image.loading = 'lazy';
    image.referrerPolicy = 'no-referrer';
    image.addEventListener('error', () => image.remove(), { once: true });
    image.src = url.href;
    cover.append(image);
  }
  return cover;
}

function renderBook({ book, status }) {
  const card = node('article', '', 'book');
  const content = node('div');
  const stale = isStale(status);
  const label = statusLabel(status);
  content.append(
    node('span', stale && status.status ? `Last known: ${label}` : label,
      `badge ${stale ? 'stale' : status.status || ''}`),
    node('h3', book.title),
    node('p', book.author, 'author'),
  );

  for (const pick of recommendations(book)) {
    const sourceUrl = safeUrl(pick.url);
    const sourceLine = node('p', '', 'recommendation');
    if (sourceUrl) sourceLine.append(externalLink(pick.label || 'Recommendation source', sourceUrl));
    else sourceLine.textContent = pick.label;
    content.append(sourceLine);
  }
  if (book.note) content.append(node('p', book.note, 'note'));
  const genres = genresOf(book);
  if (genres.length) {
    const tags = node('div', '', 'genre-tags');
    for (const label of genres) {
      const tag = node('button', label, 'genre-tag');
      tag.type = 'button';
      tag.setAttribute('aria-label', `Filter by ${label}`);
      tag.addEventListener('click', () => {
        genre.value = label.toLowerCase();
        render();
        genre.focus();
      });
      tags.append(tag);
    }
    content.append(tags);
  }
  if (status.callNumber) content.append(node('p', `Call number ${status.callNumber}`, 'book-detail'));

  const locations = status.locations || [];
  if (locations.length) {
    const details = node('details');
    details.append(node('summary', branch.value ?
      `Branch holdings for ${branch.value}` :
      `${locations.length} ${locations.length === 1 ? 'branch' : 'branches'}`));
    const list = node('ul');
    const rows = branch.value ? locations.filter(location => location.library === branch.value) : locations;
    for (const location of rows) list.append(node('li', `${location.library} (${location.count})`));
    details.open = Boolean(branch.value);
    details.append(list);
    content.append(details);
  }

  const links = node('div', '', 'book-links');
  const catalogueUrl = safeUrl(status.url);
  if (catalogueUrl?.hostname === 'webcat.hkpl.gov.hk') {
    links.append(externalLink('View HKPL record', catalogueUrl));
  }
  if (book.isbn) {
    const goodreads = new URL('https://www.goodreads.com/search');
    goodreads.searchParams.set('q', book.isbn);
    links.append(externalLink('Goodreads', goodreads));
  }
  if (status.checkedAt) {
    links.append(node('time', hongKongTime.format(new Date(status.checkedAt))));
    links.lastElementChild.dateTime = status.checkedAt;
  }
  if (editor) editor.appendActions(links, content, book);
  if (links.childElementCount) content.append(links);
  card.append(coverFor(book), content);
  return card;
}

function updateOptions(rows) {
  const selectedBranch = branch.value;
  const selectedSource = source.value;
  const selectedGenre = genre.value;
  const branches = new Set();
  const sources = new Map();
  const genres = new Map();
  for (const { book, status } of rows) {
    if (!availabilityOnly || isAvailable(status)) {
      for (const location of status.locations || []) branches.add(location.library);
    }
    if (book.category && categoryNames[book.category]) {
      sources.set(book.category, categoryNames[book.category]);
    }
    if (book.source) sources.set(`list:${book.source}`, book.source);
    for (const pick of book.additionalSources || []) sources.set(`list:${pick.label}`, pick.label);
    for (const label of genresOf(book)) {
      if (!genres.has(label.toLowerCase())) genres.set(label.toLowerCase(), label);
    }
  }
  branch.replaceChildren(new Option('Any branch', ''),
    ...[...branches].sort((a, b) => a.localeCompare(b, 'en-HK')).map(name => new Option(name, name)));
  source.replaceChildren(new Option('All sources', ''),
    ...[...sources].sort(([, a], [, b]) => a.localeCompare(b)).map(([key, label]) => new Option(label, key)));
  genre.replaceChildren(new Option('All genres', ''),
    ...[...genres].sort(([, a], [, b]) => a.localeCompare(b)).map(([key, label]) => new Option(label, key)));
  if (branches.has(selectedBranch)) branch.value = selectedBranch;
  if (sources.has(selectedSource)) source.value = selectedSource;
  if (genres.has(selectedGenre)) genre.value = selectedGenre;
}

function showEmpty(title, message) {
  byId('empty').hidden = false;
  byId('empty-title').textContent = title;
  byId('empty-message').textContent = message;
}

function render() {
  const rows = books.map(book => ({ book, status: getStatus(book) }));
  const availabilityUncertain = updateAvailabilityNotice(rows);
  updateOptions(rows);
  const query = search.value.trim().toLocaleLowerCase().split(/\s+/).filter(Boolean);
  const matches = rows.filter(({ book, status }) => {
    const genres = genresOf(book);
    const haystack = [book.title, book.author, book.isbn, ...genres].join(' ').toLocaleLowerCase();
    return (!availabilityOnly || isAvailable(status)) &&
      (!branch.value || status.locations?.some(location => location.library === branch.value)) &&
      (!source.value || source.value === book.category ||
        recommendations(book).some(pick => source.value === `list:${pick.label}`)) &&
      (!genre.value || genres.some(label => label.toLowerCase() === genre.value)) &&
      query.every(word => haystack.includes(word) || (book.isbn && book.isbn.includes(word.replaceAll('-', ''))));
  });
  const hasFilters = Boolean(query.length || branch.value || source.value || genre.value);
  byId('clear-filters').hidden = !hasFilters;
  byId('result-count').textContent = `${matches.length} of ${books.length} ${books.length === 1 ? 'book' : 'books'}`;
  byId('empty').hidden = true;
  bookList.replaceChildren(...matches.map(renderBook));
  if (!books.length) {
    showEmpty('The shelf is empty', editor ? 'Add a book to start your reading list.' : 'Books will appear here as they’re added to the reading list.');
  } else if (!matches.length) {
    if (hasFilters) showEmpty('No books match', 'Clear a filter or try another search.');
    else if (availabilityUncertain) showEmpty('Current availability is unknown', 'Switch to All books to browse the shelf while HKPL availability is being refreshed.');
    else showEmpty('No available copies in the latest checks', 'Switch to All books to browse the full shelf and check HKPL directly.');
  }
}

function setStatus(status, shouldRender = true) {
  availabilityOnly = status === 'available';
  for (const button of statusFilter.querySelectorAll('button')) {
    button.setAttribute('aria-pressed', String(button.dataset.status === status));
  }
  if (shouldRender) render();
}

async function load() {
  const [booksResponse, snapshotResponse] = await Promise.all([
    fetch('books.json', { cache: 'no-cache' }),
    fetch('availability.json', { cache: 'no-cache' }).catch(() => null),
  ]);
  if (!booksResponse.ok) throw new Error('Could not load books');
  books = await booksResponse.json();
  try {
    if (!snapshotResponse?.ok) throw new Error('Could not load availability');
    snapshot = await snapshotResponse.json();
    if (!snapshot || !snapshot.books || typeof snapshot.books !== 'object') throw new Error('Invalid availability');
    snapshotLoadFailed = false;
  } catch {
    snapshot = {};
    snapshotLoadFailed = true;
  }
  byId('snapshot').hidden = !snapshot.updatedAt;
  if (snapshot.updatedAt) byId('snapshot').textContent = `Last successful HKPL update ${hongKongTime.format(new Date(snapshot.updatedAt))} HKT`;
  render();
}

statusFilter.addEventListener('click', event => {
  const button = event.target.closest('button[data-status]');
  if (button) setStatus(button.dataset.status);
});
search.addEventListener('input', render);
branch.addEventListener('change', render);
source.addEventListener('change', render);
genre.addEventListener('change', render);
byId('clear-filters').addEventListener('click', () => {
  search.value = branch.value = source.value = genre.value = '';
  render();
  search.focus();
});

async function start() {
  if (['localhost', '127.0.0.1'].includes(location.hostname)) {
    try {
      const response = await fetch('api/editor');
      if (response.ok && (await response.json()).enabled) {
        const { setupEditor } = await import('./editor.js');
        editor = setupEditor({ node, load, setStatus, safeUrl, coverUrl });
        setStatus('all', false);
      }
    } catch {
      // A plain local static preview can browse the site without the editor.
    }
  }
  if (editor) {
    byId('result-count').textContent = 'Syncing HKPL availability…';
    try {
      await editor.syncAvailability();
    } catch {
      syncFailed = true;
    }
  }
  await load();
}

start().catch(error => {
  console.error(error);
  byId('result-count').textContent = 'Reading list unavailable';
  showEmpty('Could not load the reading list', 'Reload this page to try again.');
});
