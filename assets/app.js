const byId = id => document.getElementById(id);
const content = byId('app-content');
const staleAfter = 36 * 60 * 60 * 1000;
const hongKongTime = new Intl.DateTimeFormat('en-HK', {
  dateStyle: 'medium', timeStyle: 'short', timeZone: 'Asia/Hong_Kong',
});
const categoryNames = { award: 'Book awards', booktok: 'BookTok', other: 'Other picks' };
const facetNames = {
  branch: 'Branch', source: 'Source', genre: 'Genre', award: 'Award', awardYear: 'Award year',
  result: 'Award result', originalLanguage: 'Original language', year: 'Publication year', length: 'Length', language: 'Language',
  theme: 'Theme', mood: 'Mood', pace: 'Pace', form: 'Form',
};
const facetKeys = Object.keys(facetNames);
const statuses = { hkpl: 'At HKPL', available: 'Available', all: 'All', unavailable: 'None available', missing: 'No match', unchecked: 'Unchecked' };
const sortNames = {
  curated: 'Curated order', recent: 'Recently added', newest: 'Publication date · newest',
  oldest: 'Publication date · oldest', copies: 'Most copies', branches: 'Most branches',
  title: 'Title A–Z', 'title-desc': 'Title Z–A', author: 'Author A–Z', shuffle: 'Shuffle', relevance: 'Relevance',
};
let books = [];
let rankedCollections = [];
let snapshot = {};
let editor = null;
let snapshotLoadFailed = false;
let route = null;
let filterDialog = null;
let manageOpen = false;
let lastRouteUrl = '';
let storage = { saved: [], recent: [], branches: [] };
try {
  const stored = JSON.parse(localStorage.getItem('hkpl-reading-room') || '{}');
  for (const key of Object.keys(storage)) if (Array.isArray(stored[key])) storage[key] = stored[key].filter(v => typeof v === 'string');
} catch { /* Storage may be disabled. */ }

function persist() {
  try { localStorage.setItem('hkpl-reading-room', JSON.stringify(storage)); } catch { /* Keep the current session usable. */ }
  updateSavedCount();
}
function node(tag, text = '', className = '') {
  const el = document.createElement(tag);
  if (text !== '') el.textContent = text;
  if (className) el.className = className;
  return el;
}
function safeUrl(value) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password ? url : null;
  } catch { return null; }
}
function coverUrl(value) {
  if (/^covers\/[a-z0-9_-]+\.jpe?g$/i.test(value || '')) return new URL(value, document.baseURI);
  return safeUrl(value);
}
function externalLink(label, url) {
  const link = node('a', label);
  link.href = url.href || url;
  link.target = '_blank';
  link.rel = 'noreferrer';
  return link;
}
function icon(name) {
  const paths = {
    search: 'M10.5 17a6.5 6.5 0 1 0 0-13 6.5 6.5 0 0 0 0 13zm5-1.5L21 21',
    bookmark: 'M6 3h12v18l-6-4-6 4z',
    filter: 'M3 6h18M6 12h12M9 18h6',
    arrow: 'M4 12h15m-6-6 6 6-6 6',
    back: 'M20 12H5m6-6-6 6 6 6',
    grid: 'M4 4h6v6H4zm10 0h6v6h-6zM4 14h6v6H4zm10 0h6v6h-6z',
    compact: 'M4 4h4v6H4zm6 0h4v6h-4zm6 0h4v6h-4zM4 14h4v6H4zm6 0h4v6h-4zm6 0h4v6h-4z',
    list: 'M4 6h16M4 12h16M4 18h16',
    close: 'M6 6l12 12M18 6 6 18',
    pin: 'M19 10c0 5-7 11-7 11S5 15 5 10a7 7 0 1 1 14 0zm-7 2a2 2 0 1 0 0-4 2 2 0 0 0 0 4z',
  };
  const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
  svg.setAttribute('viewBox', '0 0 24 24');
  svg.setAttribute('aria-hidden', 'true');
  svg.setAttribute('class', 'icon');
  const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
  path.setAttribute('d', paths[name] || '');
  svg.append(path);
  return svg;
}
function button(label, className, handler, iconName) {
  const el = node('button', '', className);
  el.type = 'button';
  if (iconName) el.append(icon(iconName));
  if (label) el.append(document.createTextNode(label));
  el.addEventListener('click', handler);
  return el;
}
function genresOf(book) { return Array.isArray(book.genres) ? book.genres : []; }
function arrayOf(value) { return Array.isArray(value) ? value.filter(v => typeof v === 'string' && v) : []; }
function recommendations(book) {
  const primary = book.source || book.sourceUrl ? [{ label: book.source || categoryNames[book.category] || 'Source', url: book.sourceUrl }] : [];
  return [...primary, ...(Array.isArray(book.additionalSources) ? book.additionalSources : [])];
}
function recognitions(book) { return Array.isArray(book.recognitions) ? book.recognitions : []; }
function getStatus(book) {
  const saved = snapshot.books?.[book.id];
  const identity = [book.title, book.author || '', book.isbn || ''];
  return saved && identity.every((value, index) => saved.identity?.[index] === value) ? saved : {};
}
function isStale(status) {
  return Boolean(status.lastAttemptFailed || (status.checkedAt && Date.now() - Date.parse(status.checkedAt) > staleAfter));
}
function statusKind(status) {
  return ['available', 'unavailable', 'missing'].includes(status.status) ? status.status : 'unchecked';
}
function isAtHkpl(status) { return ['available', 'unavailable'].includes(statusKind(status)); }
function statusLabel(status) {
  const kind = statusKind(status);
  const label = kind === 'available' ? `${status.count} ${status.count === 1 ? 'copy' : 'copies'} available`
    : kind === 'unavailable' ? 'None available' : kind === 'missing' ? 'No HKPL match'
    : status.lastAttemptFailed ? 'Check failed' : 'Not checked';
  return isStale(status) && kind !== 'unchecked' ? `Last checked: ${label}` : label;
}
function cardStatusLabel(status) {
  const kind = statusKind(status);
  if (!isStale(status) || kind === 'unchecked') return statusLabel(status);
  if (kind === 'available') return `${status.count} ${status.count === 1 ? 'copy' : 'copies'} · last check`;
  return (kind === 'missing' ? 'No HKPL match' : 'None available') + ' · last check';
}
function availableLocations(status) {
  return (status.locations || []).filter(location => Number(location.count) > 0);
}
function formatTime(value) {
  if (!value || !Number.isFinite(Date.parse(value))) return '';
  return `${hongKongTime.format(new Date(value))} HKT`;
}
function updateNotice() {
  const failed = books.filter(b => getStatus(b).lastAttemptFailed).length;
  const old = books.filter(b => !getStatus(b).lastAttemptFailed && isStale(getStatus(b))).length;
  const unchecked = books.filter(b => statusKind(getStatus(b)) === 'unchecked' && !getStatus(b).lastAttemptFailed).length;
  const messages = [];
  if (snapshotLoadFailed) messages.push('Saved availability could not be loaded.');
  if (failed) messages.push(`${failed} ${failed === 1 ? 'book could' : 'books could'} not be refreshed. Last successful results are shown where available.`);
  if (snapshot.updatedAt && (failed || old)) messages.push('Snapshot · ' + formatTime(snapshot.updatedAt) + '.');
  if (old) messages.push(`${old} ${old === 1 ? 'result is' : 'results are'} older than 36 hours.`);
  if (unchecked) messages.push(`${unchecked} awaiting a check.`);
  const notice = byId('availability-notice');
  notice.textContent = messages.join(' ');
  notice.hidden = !messages.length;
}
function updateSavedCount() {
  const count = byId('saved-count');
  count.textContent = String(storage.saved.length);
  count.hidden = !storage.saved.length;
}
function readRoute() {
  const params = new URLSearchParams(location.search);
  const view = ['discover', 'browse', 'collections', 'saved', 'book'].includes(params.get('view')) ? params.get('view') : 'discover';
  const filters = {};
  for (const key of facetKeys) filters[key] = params.getAll(key).filter(Boolean);
  return {
    view, filters, q: params.get('q') || '',
    status: Object.hasOwn(statuses, params.get('status')) ? params.get('status') : 'hkpl',
    sort: Object.hasOwn(sortNames, params.get('sort')) ? params.get('sort') : 'curated',
    layout: ['grid', 'compact', 'list'].includes(params.get('layout')) ? params.get('layout') : 'grid',
    collection: params.get('collection') || '', saved: params.get('saved') === '1',
    id: params.get('id') || '', seed: params.get('seed') || '',
  };
}
function routeUrl(next) {
  const params = new URLSearchParams();
  if (next.view && next.view !== 'discover') params.set('view', next.view);
  if (next.view === 'book' && next.id) params.set('id', next.id);
  if (next.view === 'browse') {
    if (next.q) params.set('q', next.q);
    if (next.status && next.status !== 'hkpl') params.set('status', next.status);
    for (const key of facetKeys) for (const value of next.filters?.[key] || []) params.append(key, value);
    if (next.collection) params.set('collection', next.collection);
    if (next.saved) params.set('saved', '1');
    if (next.sort && next.sort !== 'curated') params.set('sort', next.sort);
    if (next.layout && next.layout !== 'grid') params.set('layout', next.layout);
    if (next.seed) params.set('seed', next.seed);
  }
  const query = params.toString();
  return location.pathname + (query ? '?' + query : '');
}
function freshRoute(view, extra = {}) {
  return { view, filters: {}, q: '', status: 'hkpl', sort: 'curated', layout: 'grid', collection: '', saved: false, id: '', seed: '', ...extra };
}
function navigate(next, { replace = false, keepScroll = false } = {}) {
  const url = routeUrl(next);
  if (manageOpen) closeManage();
  if (!replace) {
    history.replaceState({ ...history.state, scroll: window.scrollY }, '', location.href);
    history.pushState({ scroll: 0, previous: location.pathname + location.search }, '', url);
  } else history.replaceState({ ...history.state }, '', url);
  route = next;
  lastRouteUrl = url;
  render();
  if (!keepScroll) window.scrollTo(0, 0);
}
function routeLink(label, next, className = '') {
  const link = node('a', label, className);
  link.href = routeUrl(next);
  link.addEventListener('click', event => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    navigate(next);
  });
  return link;
}
function openBook(book) {
  storage.recent = [book.id, ...storage.recent.filter(id => id !== book.id)].slice(0, 24);
  persist();
  navigate(freshRoute('book', { id: book.id }));
}
function bookLink(book, className) {
  const link = node('a', '', className);
  link.href = routeUrl(freshRoute('book', { id: book.id }));
  link.addEventListener('click', event => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    openBook(book);
  });
  return link;
}
function toggleSaved(book) {
  storage.saved = storage.saved.includes(book.id) ? storage.saved.filter(id => id !== book.id) : [book.id, ...storage.saved];
  persist();
  render();
}
function saveButton(book) {
  const saved = storage.saved.includes(book.id);
  const el = button('', 'save-button' + (saved ? ' is-saved' : ''), () => toggleSaved(book), 'bookmark');
  el.setAttribute('aria-label', `${saved ? 'Remove' : 'Save'} ${book.title}${saved ? ' from saved books' : ' to saved books'}`);
  el.setAttribute('aria-pressed', String(saved));
  el.title = saved ? 'Remove from saved books' : 'Save book';
  return el;
}
function coverFor(book, eager = false) {
  const cover = node('div', '', 'cover');
  cover.setAttribute('aria-hidden', 'true');
  cover.append(node('span', book.title.split(/\s+/).slice(0, 3).map(word => [...word][0]).join(''), 'cover-placeholder'));
  // The public site only loads bundled covers. Remote image imports happen in the local editor.
  if (/^covers\/[a-z0-9_-]+\.jpe?g$/i.test(book.cover || '')) {
    const image = node('img');
    image.alt = '';
    image.loading = eager ? 'eager' : 'lazy';
    image.addEventListener('error', () => image.remove(), { once: true });
    image.src = coverUrl(book.cover).href;
    cover.append(image);
  }
  return cover;
}
function scopedLocations(status, r) {
  const selected = r?.view === 'browse' ? r.filters?.branch || [] : [];
  return availableLocations(status).filter(l => !selected.length || selected.includes(l.library));
}
function scopedCount(status, r) {
  const selected = r?.view === 'browse' ? r.filters?.branch || [] : [];
  return selected.length ? scopedLocations(status, r).reduce((sum, l) => sum + Number(l.count), 0) : Number(status.count) || 0;
}
function bookCard(book, layout = 'grid', eager = false, scope = route) {
  const status = getStatus(book);
  const card = node('article', '', 'book-card');
  const visual = node('div', '', 'card-visual');
  const coverLink = bookLink(book, 'cover-link');
  coverLink.setAttribute('aria-label', `View ${book.title}`);
  coverLink.append(coverFor(book, eager));
  visual.append(coverLink, saveButton(book));
  const info = node('div', '', 'card-info');
  const heading = node('h3');
  const title = bookLink(book, 'book-title');
  title.textContent = book.title;
  const rank = scope?.collection && rankedCollections.find(c => c.id === scope.collection)?.ranks.get(book.id);
  if (rank) heading.append(node('span', `#${rank} `, 'collection-rank'));
  heading.append(title);
  info.append(heading, node('p', book.author || '', 'author'));
  const cardStatus = scope?.view === 'browse' && scope.filters?.branch?.length && statusKind(status) === 'available'
    ? { ...status, count: scopedCount(status, scope) } : status;
  const compactLabel = cardStatusLabel(cardStatus);
  const availability = node('p', compactLabel, 'availability ' + (isStale(status) ? 'stale' : statusKind(status)));
  info.append(availability);
  if (layout === 'list' && status.callNumber) info.append(node('p', `Call no. ${status.callNumber}`, 'call-number'));
  card.append(visual, info);
  return card;
}
function bookGrid(list, layout = 'grid', eager = false, scope = route) {
  const grid = node('div', '', 'book-grid layout-' + layout);
  grid.append(...list.map(book => bookCard(book, layout, eager, scope)));
  return grid;
}
function sectionHeading(kicker, title, description, link) {
  const heading = node('div', '', 'section-heading');
  const text = node('div');
  if (kicker) text.append(node('p', kicker, 'eyebrow'));
  text.append(node('h2', title));
  if (description) text.append(node('p', description, 'section-description'));
  heading.append(text);
  if (link) heading.append(link);
  return heading;
}

const interestDefinitions = [
  { id: 'futures', name: 'Futures we fear', description: 'Dystopias, speculative worlds and climate fiction.', match: b => genresOf(b).some(g => /dystopian/i.test(g)) },
  { id: 'translation', name: 'Across languages', description: 'Fiction and nonfiction in translation.', match: b => genresOf(b).some(g => /in translation/i.test(g)) },
  { id: 'history', name: 'History in fiction', description: 'Lives shaped by the past.', match: b => genresOf(b).some(g => /historical/i.test(g)) },
  { id: 'coming-of-age', name: 'Coming of age', description: 'Stories of growing up and becoming oneself.', match: b => genresOf(b).some(g => /coming.of.age/i.test(g)) },
  { id: 'satire', name: 'A satirical edge', description: 'Sharp observations and dark humour.', match: b => genresOf(b).some(g => /satire/i.test(g)) },
  ...['Environment', 'Queer lives', 'Family', 'War', 'Art', 'Migration', 'Memory', 'Friendship', 'Grief', 'Power', 'Resistance', 'Class'].map(theme => ({
    id: 'theme:' + theme, name: theme, description: 'Books exploring ' + theme.toLowerCase() + '.', match: b => arrayOf(b.themes).includes(theme),
  })),
  { id: 'contemporary', name: 'Contemporary lives', description: 'Literary stories of the present day.', match: b => genresOf(b).some(g => /contemporary/i.test(g)) },
];
const time2026 = {
  id: 'time-2026', name: 'TIME’s 100 Must-Read Books of 2026',
  description: 'Fiction, nonfiction and poetry selected by TIME.',
  match: book => recommendations(book).some(source => source.label === 'TIME’s 100 Must-Read Books of 2026'),
};
function awardRecords(book) {
  if (recognitions(book).length) return recognitions(book);
  return recommendations(book).flatMap(({ label = '', url = '' }) => {
    const year = label.match(/\b(19|20)\d{2}\b/)?.[0];
    const name = /Booker Prize/i.test(label) ? 'Booker Prize' : /Pulitzer Prize for Fiction/i.test(label) ? 'Pulitzer Prize for Fiction'
      : /Nobel Prize in Literature/i.test(label) ? 'Nobel Prize in Literature' : '';
    if (!name) return [];
    const result = /shortlist/i.test(label) ? 'Shortlist' : /longlist/i.test(label) ? 'Longlist'
      : /laureate/i.test(label) ? 'Laureate' : 'Winner';
    return [{ name, year, result, url }];
  });
}
function collections() {
  const result = [time2026, ...rankedCollections, ...interestDefinitions];
  const awards = [...new Set(books.flatMap(b => awardRecords(b).map(a => a.name)).filter(Boolean))].sort();
  for (const name of awards) result.push({
    id: 'award:' + name, name, description: 'Explore recognized books from the ' + name + '.',
    match: b => awardRecords(b).some(a => a.name === name),
  });
  result.push({
    id: 'booker-2024', name: 'The 2024 Booker Prize', description: 'The 2024 shortlist, including the winner.',
    match: b => awardRecords(b).some(a => a.name === 'Booker Prize' && String(a.year) === '2024'),
  });
  return result.filter(c => books.some(c.match));
}
function collectionById(id) { return collections().find(c => c.id === id); }
function browseRoute(extra = {}) { return freshRoute('browse', extra); }
function collectionRoute(id) { return browseRoute({ collection: id, status: 'all' }); }
function collectionShelf(id) { return books.filter(collectionById(id)?.match || (() => false)); }
function preferredAvailable() {
  const preferred = new Set(storage.branches);
  return books.filter(b => {
    const status = getStatus(b);
    return statusKind(status) === 'available' && (!preferred.size || availableLocations(status).some(l => preferred.has(l.library)));
  });
}
function uniqueBooks(list) { return [...new Map(list.map(b => [b.id, b])).values()]; }
function heroBooks() {
  const names = ['Orbital', 'James', 'The Vegetarian', 'Western Lane'];
  const selected = names.map(title => books.find(b => b.title.toLowerCase() === title.toLowerCase())).filter(Boolean);
  return uniqueBooks([...selected, ...books.filter(b => b.cover)]).slice(0, 4);
}
function renderDiscover() {
  const fragment = document.createDocumentFragment();
  const hero = node('section', '', 'hero');
  const intro = node('div', '', 'hero-copy');
  intro.append(node('h1', 'Find your next great read.'),
    node('p', 'A curated guide to remarkable books on the shelves of Hong Kong Public Libraries.', 'hero-description'));
  const actions = node('div', '', 'hero-actions');
  actions.append(routeLink('Browse the shelves', browseRoute(), 'hero-primary'),
    routeLink('Explore collections', freshRoute('collections'), 'hero-secondary'));
  intro.append(actions);
  const art = node('div', '', 'hero-art');
  art.setAttribute('aria-label', 'Featured books');
  const featured = heroBooks();
  featured.forEach((b, i) => {
    const link = bookLink(b, 'hero-cover hero-cover-' + i);
    link.setAttribute('aria-label', 'View ' + b.title);
    link.append(coverFor(b, true));
    art.append(link);
  });
  hero.append(intro, art);
  fragment.append(hero);

  function shelf(kicker, title, description, list, destination, note = false) {
    if (!list.length) return;
    const section = node('section', '', 'discovery-section');
    const more = routeLink('View all', destination, 'view-all');
    more.append(icon('arrow'));
    section.append(sectionHeading(kicker, title, description, more));
    const grid = bookGrid(list.slice(0, 6), 'shelf', true, title === 'Available at your branches'
      ? browseRoute({ status: 'available', filters: { branch: storage.branches } }) : null);
    if (note) {
      [...grid.children].forEach((card, i) => {
        if (list[i].note) card.querySelector('.card-info').append(node('p', list[i].note, 'shelf-note'));
      });
    }
    section.append(grid);
    fragment.append(section);
  }
  const branchFilters = storage.branches.length ? { branch: [...storage.branches] } : {};
  shelf('01 / LIBRARY SHELF', storage.branches.length ? 'Available at your branches' : 'Available to borrow',
    storage.branches.length ? 'Copies at your preferred HKPL branches, at the last check.' : 'Books with copies available at the last HKPL check.',
    preferredAvailable(), browseRoute({ status: 'available', filters: branchFilters }));
  const interest = collectionById('futures') || collections()[0];
  if (interest) {
    const section = node('section', '', 'discovery-section interest-section');
    const dynamicMore = node('a', 'View all', 'view-all');
    dynamicMore.append(icon('arrow'));
    let selectedTheme = interest.id;
    dynamicMore.href = routeUrl(collectionRoute(selectedTheme));
    dynamicMore.addEventListener('click', event => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault(); navigate(collectionRoute(selectedTheme));
    });
    section.append(sectionHeading('02 / EXPLORE A THEME', 'Browse by interest', 'Follow a thread through the collection.', dynamicMore));
    const choices = node('div', '', 'interest-tabs');
    const shelfArea = node('div');
    const themeList = collections().filter(c => !c.id.startsWith('award:') && c.id !== 'booker-2024').slice(0, 6);
    for (const c of themeList) {
      const tab = button(c.name, 'interest-tab', () => {
        [...choices.children].forEach(el => el.setAttribute('aria-pressed', String(el.dataset.id === c.id)));
        selectedTheme = c.id;
        dynamicMore.href = routeUrl(collectionRoute(c.id));
        shelfArea.replaceChildren(node('p', c.description, 'theme-description'), bookGrid(collectionShelf(c.id).slice(0, 6), 'shelf'));
      });
      tab.dataset.id = c.id;
      choices.append(tab);
    }
    choices.children[0]?.click();
    section.append(choices, shelfArea);
    fragment.append(section);
  }
  const picks = books.filter(b => b.editorPick);
  shelf('03 / THE EDITOR’S DESK', 'Editor picks', 'A closer look at the books we keep coming back to.',
    picks, browseRoute({ status: 'all', collection: 'editor-picks' }), true);
  const booker = collectionById('award:Booker Prize');
  if (booker) shelf('04 / AWARD SHELF', 'The Booker Prize', 'Explore books recognized by the Booker judges.',
    books.filter(booker.match), collectionRoute(booker.id));
  if (books.length) {
    const day = Math.floor(Date.now() / 86400000);
    const rotating = shuffled(books.filter(b => isAtHkpl(getStatus(b))), day);
    shelf('05 / A SECOND LOOK', 'Rediscover', 'A rotating selection from the reading room.',
      rotating, browseRoute({ status: 'hkpl', sort: 'shuffle', seed: String(day) }));
  }
  return fragment;
}

function publicationYear(book) {
  return String(book.year || '').match(/^\d{4}/)?.[0] || '';
}
function lengthGroup(book) {
  const pages = Number(book.pages);
  return !pages ? '' : pages < 200 ? 'Under 200 pages' : pages < 400 ? '200–399 pages' : '400+ pages';
}
function facetValues(book, key) {
  const status = getStatus(book);
  switch (key) {
    case 'branch': return availableLocations(status).map(l => l.library);
    case 'source': return recommendations(book).map(r => r.label).filter(Boolean);
    case 'genre': return genresOf(book);
    case 'award': return awardRecords(book).map(a => a.name).filter(Boolean);
    case 'awardYear': return awardRecords(book).map(a => String(a.year || '')).filter(Boolean);
    case 'result': return awardRecords(book).map(a => a.result).filter(Boolean);
    case 'year': return [publicationYear(book)].filter(Boolean);
    case 'length': return [lengthGroup(book)].filter(Boolean);
    case 'language': return [book.language].filter(Boolean);
    case 'originalLanguage': return [book.originalLanguage || book.language].filter(Boolean);
    case 'theme': return arrayOf(book.themes);
    case 'mood': return arrayOf(book.mood);
    case 'pace': return [book.pace].filter(Boolean);
    case 'form': return [book.form].filter(Boolean);
    default: return [];
  }
}
function matchesBook(book, r, omitFacet = '') {
  const status = getStatus(book);
  const kind = statusKind(status);
  if (r.status === 'hkpl' && !isAtHkpl(status)) return false;
  if (!['hkpl', 'all'].includes(r.status) && kind !== r.status) return false;
  if (r.saved && !storage.saved.includes(book.id)) return false;
  if (r.collection === 'metadata-gaps' && !metadataGaps?.(book)?.length) return false;
  if (r.collection === 'editor-picks' && !book.editorPick) return false;
  if (r.collection && !['editor-picks', 'metadata-gaps'].includes(r.collection) && !collectionById(r.collection)?.match(book)) return false;
  const awardKeys = ['award', 'awardYear', 'result'].filter(k => k !== omitFacet && r.filters?.[k]?.length);
  if (awardKeys.length && !awardRecords(book).some(a => awardKeys.every(k => {
    const value = k === 'award' ? a.name : k === 'awardYear' ? String(a.year || '') : a.result;
    return r.filters[k].some(v => v.toLowerCase() === String(value || '').toLowerCase());
  }))) return false;
  for (const key of facetKeys) {
    if (['award', 'awardYear', 'result'].includes(key)) continue;
    if (key === omitFacet || !r.filters?.[key]?.length) continue;
    const values = facetValues(book, key).map(v => v.toLocaleLowerCase());
    if (!r.filters[key].some(v => values.includes(v.toLocaleLowerCase()))) return false;
  }
  const words = (r.q || '').toLocaleLowerCase().trim().split(/\s+/).filter(Boolean);
  const haystack = [book.title, book.author, book.isbn, book.note, ...genresOf(book), ...recommendations(book).map(s => s.label),
    ...arrayOf(book.themes), ...arrayOf(book.mood), book.language, book.originalLanguage, book.translator].filter(Boolean).join(' ').toLocaleLowerCase();
  return words.every(word => haystack.includes(word) || (book.isbn || '').includes(word.replaceAll('-', '')));
}
function shuffled(list, seed) {
  let state = Number(seed) || 1;
  const result = [...list];
  for (let i = result.length - 1; i > 0; i--) {
    state = (state * 1664525 + 1013904223) >>> 0;
    const j = state % (i + 1);
    [result[i], result[j]] = [result[j], result[i]];
  }
  return result;
}
function sortedBooks(list, r) {
  const compare = (a, b) => String(a || '').localeCompare(String(b || ''), 'en-HK', { numeric: true });
  const title = b => b.title.replace(/^(the|a|an)\s+/i, '');
  const publication = b => b.year || '';
  const copies = b => statusKind(getStatus(b)) === 'available' ? scopedCount(getStatus(b), r) : 0;
  const branches = b => scopedLocations(getStatus(b), r).length;
  if (r.sort === 'curated') {
    const ranks = rankedCollections.find(c => c.id === r.collection)?.ranks;
    if (ranks) return [...list].sort((a, b) => ranks.get(a.id) - ranks.get(b.id));
  }
  if (r.sort === 'shuffle') return shuffled(list, r.seed);
  const scores = b => {
    const q = r.q.toLowerCase().trim();
    return b.title.toLowerCase() === q ? 3 : b.title.toLowerCase().startsWith(q) ? 2 : b.title.toLowerCase().includes(q) ? 1 : 0;
  };
  const comparators = {
    recent: (a, b) => compare(b.addedAt, a.addedAt),
    newest: (a, b) => compare(publication(b), publication(a)),
    oldest: (a, b) => compare(publication(a), publication(b)),
    copies: (a, b) => copies(b) - copies(a),
    branches: (a, b) => branches(b) - branches(a),
    title: (a, b) => compare(title(a), title(b)),
    'title-desc': (a, b) => compare(title(b), title(a)),
    author: (a, b) => compare(a.author, b.author),
    relevance: (a, b) => scores(b) - scores(a),
  };
  return comparators[r.sort] ? [...list].sort(comparators[r.sort]) : [...list];
}
function allFacetOptions(key, r) {
  const counts = new Map();
  const awardKeys = ['award', 'awardYear', 'result'];
  for (const book of books) {
    if (!matchesBook(book, r, key)) continue;
    let values;
    if (awardKeys.includes(key)) {
      const records = awardRecords(book).filter(a => awardKeys.every(k => {
        if (k === key || !r.filters?.[k]?.length) return true;
        const value = k === 'award' ? a.name : k === 'awardYear' ? String(a.year || '') : a.result;
        return r.filters[k].some(v => v.toLowerCase() === String(value || '').toLowerCase());
      }));
      values = records.map(a => key === 'award' ? a.name : key === 'awardYear' ? String(a.year || '') : a.result).filter(Boolean);
    } else values = facetValues(book, key);
    for (const value of new Set(values)) counts.set(value, (counts.get(value) || 0) + 1);
  }
  for (const value of r.filters?.[key] || []) if (!counts.has(value)) counts.set(value, 0);
  return [...counts].sort(([a], [b]) => a.localeCompare(b, 'en-HK', { numeric: true }));
}
function changeBrowse(changes, options = {}) {
  navigate({ ...route, ...changes }, { replace: true, keepScroll: true, ...options });
}
function updateResults() {
  const results = byId('browse-results');
  if (!results) return;
  const matches = sortedBooks(books.filter(b => matchesBook(b, route)), route);
  byId('browse-count').textContent = `${matches.length} of ${books.length} books`;
  const chips = byId('active-filters');
  chips.replaceChildren();
  const addChip = (label, remove) => {
    const chip = button(label, 'filter-chip', remove, 'close');
    chips.append(chip);
  };
  if (route.q) addChip('Search: ' + route.q, () => changeBrowse({ q: '' }));
  if (route.status !== 'hkpl') addChip(statuses[route.status], () => changeBrowse({ status: 'hkpl' }));
  for (const key of facetKeys) for (const value of route.filters?.[key] || []) {
    addChip(`${facetNames[key]}: ${value}`, () => changeBrowse({
      filters: { ...route.filters, [key]: route.filters[key].filter(v => v !== value) },
    }));
  }
  if (route.collection) addChip(collectionById(route.collection)?.name || (route.collection === 'editor-picks' ? 'Editor picks' : route.collection === 'metadata-gaps' ? 'Metadata gaps' : route.collection),
    () => changeBrowse({ collection: '' }));
  if (route.saved) addChip('Saved only', () => changeBrowse({ saved: false }));
  if (chips.childElementCount) chips.append(button('Clear all', 'clear-filters', () => changeBrowse({
    q: '', status: 'hkpl', filters: {}, collection: '', saved: false,
  })));
  if (matches.length) {
    if (route.collection === 'metadata-gaps' && metadataGaps) {
      const list = node('div', '', 'book-grid layout-' + route.layout);
      for (const book of matches) {
        const card = bookCard(book, route.layout);
        card.querySelector('.card-info').append(node('p', 'Missing: ' + metadataGaps(book).join(', '), 'shelf-note'));
        list.append(card);
      }
      results.replaceChildren(list);
    } else results.replaceChildren(bookGrid(matches, route.layout));
  } else {
    const empty = node('div', '', 'empty-state');
    const uncertain = snapshotLoadFailed || books.some(b => statusKind(getStatus(b)) === 'unchecked' || getStatus(b).lastAttemptFailed);
    const noFilters = !route.q && !route.collection && !route.saved && !Object.values(route.filters || {}).some(v => v.length);
    const title = route.collection === 'metadata-gaps' ? 'No metadata gaps found'
      : noFilters && uncertain && route.status === 'available' ? 'Availability is uncertain' : 'No books found';
    const message = noFilters && uncertain && route.status === 'available'
      ? 'Some checks are missing or could not be refreshed. Browse all books to explore the full shelf.'
      : 'Try another search or remove a filter to widen the shelf.';
    empty.append(node('h2', title), node('p', message),
      button('Clear filters', 'primary-button', () => changeBrowse({ q: '', status: 'all', filters: {}, collection: '', saved: false })));
    results.replaceChildren(empty);
  }
}
function renderBrowse() {
  const root = node('div', '', 'browse-page');
  const heading = node('div', '', 'page-heading');
  heading.append(node('h1', 'Browse the shelves', 'visually-hidden'));
  root.append(heading);
  const toolbar = node('div', '', 'browse-toolbar');
  const top = node('div', '', 'toolbar-top');
  const searchWrap = node('div', '', 'search-box');
  searchWrap.append(icon('search'));
  const input = node('input');
  input.id = 'browse-search';
  input.type = 'search';
  input.placeholder = 'Search books';
  input.setAttribute('aria-label', 'Search the catalogue');
  input.value = route.q;
  input.addEventListener('input', () => {
    const sort = route.sort === 'curated' && input.value.trim() ? 'relevance'
      : route.sort === 'relevance' && !input.value.trim() ? 'curated' : route.sort;
    route = { ...route, q: input.value, sort };
    select.value = sort;
    history.replaceState({ ...history.state }, '', routeUrl(route));
    updateResults();
  });
  searchWrap.append(input);
  top.append(searchWrap, button('Filters', 'toolbar-button', () => openFilters(), 'filter'));
  const sortWrap = node('label', '', 'sort-label');
  sortWrap.append(node('span', 'Sort'));
  const select = node('select');
  select.setAttribute('aria-label', 'Sort books');
  for (const [value, name] of Object.entries(sortNames)) {
    const opt = node('option', name);
    opt.value = value;
    select.append(opt);
  }
  select.value = route.sort;
  select.addEventListener('change', () => {
    route = { ...route, sort: select.value, seed: select.value === 'shuffle' ? String(Date.now() >>> 0) : '' };
    history.replaceState({ ...history.state }, '', routeUrl(route));
    updateResults();
  });
  sortWrap.append(select);
  top.append(sortWrap);
  toolbar.append(top);
  const bottom = node('div', '', 'toolbar-bottom');
  const tabs = node('div', '', 'status-tabs');
  tabs.setAttribute('role', 'group');
  tabs.setAttribute('aria-label', 'HKPL availability');
  for (const [value, name] of Object.entries(statuses)) {
    if (['unavailable', 'missing', 'unchecked'].includes(value)) continue;
    const count = books.filter(b => {
      const s = getStatus(b);
      return value === 'all' || (value === 'hkpl' ? isAtHkpl(s) : statusKind(s) === value);
    }).length;
    const tab = button(name + ' ' + count, 'status-tab', () => changeBrowse({ status: value }));
    tab.setAttribute('aria-pressed', String(route.status === value));
    tabs.append(tab);
  }
  const layouts = node('div', '', 'layout-switch');
  layouts.setAttribute('role', 'group');
  layouts.setAttribute('aria-label', 'Display layout');
  for (const [value, label, glyph] of [['grid', 'Cover grid', 'grid'], ['compact', 'Compact grid', 'compact'], ['list', 'List view', 'list']]) {
    const control = button('', 'layout-button', () => changeBrowse({ layout: value }), glyph);
    control.setAttribute('aria-label', label);
    control.title = label;
    control.setAttribute('aria-pressed', String(route.layout === value));
    layouts.append(control);
  }
  bottom.append(tabs, layouts);
  toolbar.append(bottom);
  root.append(toolbar);
  const resultHeader = node('div', '', 'result-header');
  const count = node('p', '', 'result-count');
  count.id = 'browse-count';
  count.setAttribute('role', 'status');
  resultHeader.append(count);
  const chips = node('div', '', 'active-filters');
  chips.id = 'active-filters';
  const results = node('div', '', 'browse-results');
  results.id = 'browse-results';
  root.append(resultHeader, chips, results);
  return root;
}
function openFilters(preferences = false) {
  if (filterDialog) return;
  const dialog = node('dialog', '', 'filter-sheet');
  filterDialog = dialog;
  const header = node('div', '', 'sheet-heading');
  header.append(node('h2', preferences ? 'Preferred branches' : 'Filter the shelves'),
    button('', 'icon-button', () => dialog.close(), 'close'));
  header.lastChild.setAttribute('aria-label', 'Close filters');
  const form = node('form');
  const fields = node('div', '', 'sheet-fields');
  const base = preferences ? browseRoute({ status: 'all' }) : route;
  let draft = {
    ...base, filters: Object.fromEntries(facetKeys.map(k => [k, [...(base.filters?.[k] || [])]])),
    saved: Boolean(base.saved), collection: base.collection || '', status: base.status,
  };
  if (preferences) draft.filters.branch = [...storage.branches];
  const keys = preferences ? ['branch'] : facetKeys;
  const groups = new Map();
  const controls = {};
  function selectField(labelText, entries, value, onChange) {
    const label = node('label', labelText, 'sheet-select');
    const select = node('select');
    for (const [v, name] of entries) {
      const option = node('option', name); option.value = v; select.append(option);
    }
    select.value = value;
    select.addEventListener('change', () => { onChange(select.value); refresh(); });
    label.append(select); fields.append(label);
    return select;
  }
  if (!preferences) {
    controls.status = selectField('Availability', Object.entries(statuses), draft.status, v => { draft.status = v; });
    const savedLabel = node('label', '', 'facet-option');
    controls.saved = node('input'); controls.saved.type = 'checkbox'; controls.saved.checked = draft.saved;
    controls.saved.addEventListener('change', () => { draft.saved = controls.saved.checked; refresh(); });
    savedLabel.append(controls.saved, node('span', 'Saved books only')); fields.append(savedLabel);
    controls.collection = selectField('Collection', [['', 'All collections'],
      ...collections().map(c => [c.id, c.name]), ['editor-picks', 'Editor picks']],
      draft.collection, v => { draft.collection = v; });
  }
  const actions = node('div', '', 'sheet-actions');
  const clear = button('Clear', 'clear-filters', () => {
    for (const key of keys) draft.filters[key] = [];
    if (!preferences) {
      draft.saved = false; controls.saved.checked = false;
      draft.collection = ''; controls.collection.value = '';
      draft.status = 'hkpl'; controls.status.value = 'hkpl';
    }
    refresh();
  });
  const apply = node('button', preferences ? 'Save branches' : 'Show results', 'primary-button');
  apply.type = 'submit';
  actions.append(clear, apply);
  function refresh(activeKey = '', activeValue = '') {
    for (const [key, group] of groups) {
      const { title, search, choices } = group;
      title.textContent = facetNames[key] + (draft.filters[key].length ? ' · ' + draft.filters[key].length : '');
      const oldScroll = choices.scrollTop;
      const options = allFacetOptions(key, draft);
      choices.replaceChildren();
      for (const [value, count] of options) {
        if (!value.toLowerCase().includes(search.value.toLowerCase())) continue;
        const label = node('label', '', 'facet-option');
        const checkbox = node('input');
        checkbox.type = 'checkbox';
        checkbox.checked = draft.filters[key].includes(value);
        checkbox.addEventListener('change', () => {
          draft.filters[key] = checkbox.checked ? [...draft.filters[key], value] : draft.filters[key].filter(v => v !== value);
          refresh(key, value);
        });
        label.append(checkbox, node('span', value), node('small', String(count)));
        choices.append(label);
        if (key === activeKey && value === activeValue) checkbox.focus({ preventScroll: true });
      }
      if (!choices.childElementCount) choices.append(node('p', 'No matching options.', 'muted'));
      choices.scrollTop = oldScroll;
    }
    if (!preferences) apply.textContent = 'Show ' + books.filter(b => matchesBook(b, draft)).length + ' results';
  }
  for (const key of keys) {
    const group = node('details', '', 'facet-group');
    const title = node('summary', facetNames[key]);
    group.open = preferences || Boolean(draft.filters[key].length);
    const search = node('input');
    search.type = 'search'; search.placeholder = 'Find ' + facetNames[key].toLowerCase();
    search.setAttribute('aria-label', search.placeholder);
    const choices = node('div', '', 'facet-options');
    groups.set(key, { title, search, choices });
    search.addEventListener('input', () => refresh());
    group.append(title, search, choices); fields.append(group);
  }
  refresh();
  form.append(fields, actions);
  form.addEventListener('submit', event => {
    event.preventDefault();
    if (preferences) {
      storage.branches = draft.filters.branch;
      persist(); dialog.close(); render();
    } else {
      dialog.close();
      changeBrowse({ filters: draft.filters, status: draft.status, saved: draft.saved, collection: draft.collection });
    }
  });
  dialog.append(header, form); document.body.append(dialog);
  dialog.addEventListener('close', () => { dialog.remove(); filterDialog = null; });
  dialog.showModal();
}

function renderCollections() {
  const root = node('div', '', 'collections-page');
  const heading = node('div', '', 'page-heading');
  heading.append(node('p', 'THE READING ROOM', 'eyebrow'), node('h1', 'Collections'),
    node('p', 'Explore reading lists shaped by prizes, themes and literary traditions.', 'page-description'));
  root.append(heading);
  const all = collections();
  for (const [title, list] of [
    ['Reading lists', all.filter(c => c === time2026 || c.ranks)],
    ['By theme', all.filter(c => c !== time2026 && !c.ranks && !c.id.startsWith('award:') && c.id !== 'booker-2024')],
    ['By award', all.filter(c => c.id.startsWith('award:') || c.id === 'booker-2024')],
  ]) {
    if (!list.length) continue;
    const section = node('section', '', 'discovery-section');
    section.append(sectionHeading('', title));
    const grid = node('div', '', 'collection-grid');
    for (const c of list) {
      const members = books.filter(c.match);
      const link = routeLink('', collectionRoute(c.id), 'collection-card');
      const art = node('div', '', 'collection-art');
      members.slice(0, 3).forEach(b => art.append(coverFor(b)));
      const info = node('div', '', 'collection-info');
      info.append(node('h3', c.name), node('p', c.description), node('span', `${members.length} ${members.length === 1 ? 'book' : 'books'} →`, 'collection-count'));
      link.append(art, info);
      grid.append(link);
    }
    section.append(grid);
    root.append(section);
  }
  return root;
}
function renderSaved() {
  const root = node('div', '', 'saved-page');
  const heading = node('div', '', 'page-heading');
  heading.append(node('p', 'YOUR READING ROOM', 'eyebrow'), node('h1', 'Saved books'),
    node('p', 'Your reading list stays on this device.', 'page-description'));
  root.append(heading);
  const saved = storage.saved.map(id => books.find(b => b.id === id)).filter(Boolean);
  if (saved.length) root.append(bookGrid(saved));
  else {
    const empty = node('div', '', 'empty-state');
    empty.append(node('h2', 'Your list is empty'), node('p', 'Save books using the bookmark on any cover.'),
      routeLink('Browse the shelves', browseRoute(), 'primary-button'));
    root.append(empty);
  }
  const recent = storage.recent.map(id => books.find(b => b.id === id)).filter(Boolean);
  if (recent.length) {
    const section = node('section', '', 'discovery-section');
    section.append(sectionHeading('RECENTLY VIEWED', 'Pick up where you left off'), bookGrid(recent.slice(0, 6), 'shelf'));
    root.append(section);
  }
  const branches = node('section', '', 'discovery-section preferences');
  branches.append(sectionHeading('YOUR PREFERENCES', 'Preferred branches',
    storage.branches.length ? storage.branches.join(' · ') : 'Choose branches to personalize your available-to-borrow shelf.',
    button('Choose branches', 'toolbar-button', () => openFilters(true), 'pin')));
  root.append(branches);
  return root;
}
function relatedBooks(book) {
  const ownGenres = genresOf(book).map(s => s.toLowerCase());
  const ownThemes = arrayOf(book.themes).map(s => s.toLowerCase());
  const ownAwards = awardRecords(book).map(a => a.name);
  return books.filter(b => b.id !== book.id).map(b => {
    const reasons = [];
    let score = 0;
    if (b.author && b.author === book.author) { score += 9; reasons.push('Same author'); }
    const themes = arrayOf(b.themes).filter(t => ownThemes.includes(t.toLowerCase()));
    if (themes.length) { score += 4 * themes.length; reasons.push('Shared theme: ' + themes[0]); }
    const genres = genresOf(b).filter(g => ownGenres.includes(g.toLowerCase()));
    if (genres.length) {
      score += genres.reduce((n, g) => n + (/^literary fiction$/i.test(g) ? 1 : 3), 0);
      reasons.push('Shared genre: ' + (genres.find(g => !/^literary fiction$/i.test(g)) || genres[0]));
    }
    if (awardRecords(b).some(a => ownAwards.includes(a.name))) { score += 2; reasons.push('Same award'); }
    if (score && statusKind(getStatus(b)) === 'available') score += .5;
    return { book: b, score, reason: reasons[0] };
  }).filter(r => r.score > 0).sort((a, b) => b.score - a.score).slice(0, 6);
}
function detailRow(label, value) {
  const row = node('div', '', 'detail-row');
  row.append(node('dt', label), node('dd', String(value)));
  return row;
}
function renderBookDetail() {
  const root = node('div', '', 'detail-page');
  const book = books.find(b => b.id === route.id);
  const back = button('Back to browsing', 'back-link', () => {
    if (history.state?.previous) history.back();
    else navigate(browseRoute({ status: 'all' }));
  }, 'back');
  root.append(back);
  if (!book) {
    root.append(node('h1', 'Book not found'), node('p', 'This book may have been removed from the reading room.'));
    return root;
  }
  const status = getStatus(book);
  const top = node('section', '', 'detail-top');
  const visual = node('div', '', 'detail-cover');
  visual.append(coverFor(book, true));
  const info = node('div', '', 'detail-info');
  info.append(node('p', 'FROM THE COLLECTION', 'eyebrow'), node('h1', book.title), node('p', book.author, 'detail-author'));
  const labels = node('div', '', 'detail-tags');
  for (const genre of genresOf(book)) labels.append(routeLink(genre, browseRoute({ status: 'all', filters: { genre: [genre] } }), 'tag'));
  info.append(labels);
  const actions = node('div', '', 'detail-actions');
  actions.append(button(storage.saved.includes(book.id) ? 'Saved' : 'Save book', 'primary-button', () => toggleSaved(book), 'bookmark'));
  const catalogue = safeUrl(status.url);
  if (catalogue?.hostname === 'webcat.hkpl.gov.hk') actions.append(externalLink('View HKPL record ↗', catalogue));
  info.append(actions);
  const summary = node('div', '', 'detail-summary');
  if (book.summary) {
    summary.append(node('h2', 'About the book'), node('p', book.summary));
    const source = book.summarySource;
    const url = safeUrl(source?.url);
    if (source?.label) summary.append(url ? externalLink(source.label, url) : node('p', source.label, 'muted'));
  }
  if (book.note) {
    summary.append(node('h2', 'Editor’s note'), node('p', book.note, 'editor-note'));
  }
  info.append(summary);
  top.append(visual, info);
  root.append(top);

  const columns = node('div', '', 'detail-columns');
  const holdings = node('section', '', 'detail-panel');
  holdings.append(node('h2', 'HKPL holdings'), node('p', statusLabel(status), 'detail-status ' + statusKind(status)));
  if (status.checkedAt) holdings.append(node('p', 'Checked ' + formatTime(status.checkedAt), 'muted'));
  if (status.lastAttemptFailed) holdings.append(node('p', 'The latest refresh failed. The last successful result is shown where available.', 'muted'));
  if (status.callNumber) holdings.append(node('p', 'Call number · ' + status.callNumber));
  if (status.matchedIsbn && book.isbn && status.matchedIsbn !== book.isbn) {
    holdings.append(node('p', 'HKPL lists a different edition · ISBN ' + status.matchedIsbn, 'muted'));
  }
  const locations = availableLocations(status).sort((a, b) => b.count - a.count || a.library.localeCompare(b.library, 'en-HK'));
  if (locations.length) {
    const list = node('ul', '', 'holdings-list');
    for (const l of locations) {
      const item = node('li');
      item.append(node('span', l.library), node('strong', String(l.count)));
      list.append(item);
    }
    holdings.append(list);
  }
  if (catalogue?.hostname === 'webcat.hkpl.gov.hk') holdings.append(externalLink('Open catalogue record ↗', catalogue));
  const facts = node('section', '', 'detail-panel');
  facts.append(node('h2', 'Book details'));
  const dl = node('dl', '', 'detail-facts');
  for (const [label, value] of [
    ['ISBN', book.isbn], ['Publication date', book.year], ['First published', book.firstPublished],
    ['Publisher', book.publisher], ['Pages', book.pages], ['Language', book.language],
    ['Original language', book.originalLanguage], ['Translator', book.translator], ['Form', book.form],
    ['Pace', book.pace], ['Themes', arrayOf(book.themes).join(', ')], ['Mood', arrayOf(book.mood).join(', ')],
  ]) if (value) dl.append(detailRow(label, value));
  facts.append(dl);
  if (book.metadataSource?.label) {
    const attribution = node('p', 'Edition metadata · ', 'muted');
    const sourceUrl = safeUrl(book.metadataSource.url);
    attribution.append(sourceUrl ? externalLink(book.metadataSource.label, sourceUrl) : node('span', book.metadataSource.label));
    facts.append(attribution);
  }
  const links = node('div', '', 'external-links');
  const query = book.isbn || `${book.title} ${book.author}`;
  for (const [label, base] of [['Goodreads ↗', 'https://www.goodreads.com/search'], ['Open Library ↗', 'https://openlibrary.org/search']]) {
    const url = new URL(base); url.searchParams.set('q', query);
    links.append(externalLink(label, url));
  }
  facts.append(links);
  columns.append(holdings, facts);
  root.append(columns);

  const sources = node('section', '', 'discovery-section sources-section');
  sources.append(sectionHeading('', 'Recognition & sources'));
  const sourceList = node('ul');
  for (const a of awardRecords(book)) {
    const li = node('li');
    const label = [a.name, a.year, a.result].filter(Boolean).join(' · ');
    const url = safeUrl(a.url);
    li.append(url ? externalLink(label, url) : node('span', label));
    sourceList.append(li);
  }
  for (const r of recommendations(book)) {
    if (awardRecords(book).some(a => a.url && a.url === r.url)) continue;
    const li = node('li'); const url = safeUrl(r.url);
    li.append(url ? externalLink(r.label || 'Source', url) : node('span', r.label || 'Source'));
    sourceList.append(li);
  }
  if (sourceList.childElementCount) { sources.append(sourceList); root.append(sources); }
  if (editor) {
    const editArea = node('section', '', 'local-actions');
    editArea.append(node('h2', 'Local management'));
    const controls = node('div', '', 'external-links');
    editor.appendActions(controls, editArea, book);
    editArea.append(controls);
    root.append(editArea);
  }
  const related = relatedBooks(book);
  if (related.length) {
    const section = node('section', '', 'discovery-section');
    section.append(sectionHeading('KEEP READING', 'Related books'));
    const grid = node('div', '', 'book-grid layout-shelf');
    for (const r of related) {
      const card = bookCard(r.book, 'shelf');
      card.querySelector('.card-info').append(node('p', r.reason, 'shelf-note'));
      grid.append(card);
    }
    section.append(grid);
    root.append(section);
  }
  return root;
}
function render() {
  if (route.view === 'book' && books.some(b => b.id === route.id) && storage.recent[0] !== route.id) {
    storage.recent = [route.id, ...storage.recent.filter(id => id !== route.id)].slice(0, 24);
    persist();
  }
  updateSavedCount();
  for (const link of document.querySelectorAll('.main-nav [data-route]')) {
    const active = link.dataset.route === route.view || (route.view === 'book' && link.dataset.route === 'browse');
    if (active) link.setAttribute('aria-current', 'page');
    else link.removeAttribute('aria-current');
  }
  let page;
  switch (route.view) {
    case 'browse': page = renderBrowse(); break;
    case 'collections': page = renderCollections(); break;
    case 'saved': page = renderSaved(); break;
    case 'book': page = renderBookDetail(); break;
    default: page = renderDiscover();
  }
  content.replaceChildren(page);
  if (route.view === 'browse') updateResults();
  document.title = route.view === 'book' ? (books.find(b => b.id === route.id)?.title || 'Book') + ' · HKPL Reading Room'
    : (route.view === 'discover' ? 'HKPL Reading Room' : route.view[0].toUpperCase() + route.view.slice(1) + ' · HKPL Reading Room');
}
async function load() {
  const [bookResponse, snapshotResponse, collectionResponse] = await Promise.all([
    fetch('books.json', { cache: 'no-cache' }),
    fetch('availability.json', { cache: 'no-cache' }).catch(() => null),
    fetch('collections.json', { cache: 'no-cache' }).catch(() => null),
  ]);
  if (!bookResponse.ok) throw new Error('Could not load books');
  books = await bookResponse.json();
  if (!Array.isArray(books)) throw new Error('Invalid books');
  rankedCollections = [];
  try {
    if (collectionResponse?.ok) {
      const definitions = (await collectionResponse.json()).collections;
      rankedCollections = definitions.filter(c => c.type === 'ranked' && c.visible !== false).map(c => {
        const ranks = new Map(c.members.map(m => [m.bookId, m.rank]));
        return { id: c.id, name: c.title, description: c.description, ranks, match: b => ranks.has(b.id) };
      });
    }
  } catch { /* The rest of the catalogue can load without reading lists. */ }
  try {
    if (!snapshotResponse?.ok) throw new Error('Could not load availability');
    snapshot = await snapshotResponse.json();
    if (!snapshot?.books || typeof snapshot.books !== 'object') throw new Error('Invalid availability');
    snapshotLoadFailed = false;
  } catch {
    snapshot = {};
    snapshotLoadFailed = true;
  }
  updateNotice();
  render();
}
function closeManage() {
  manageOpen = false;
  byId('manage-panel').hidden = true;
  byId('manage-toggle').setAttribute('aria-expanded', 'false');
}
function setupNavigation() {
  const header = document.querySelector('.masthead');
  const setHeaderHeight = () => document.documentElement.style.setProperty('--header-height', header.offsetHeight + 'px');
  setHeaderHeight();
  if ('ResizeObserver' in window) new ResizeObserver(setHeaderHeight).observe(header);
  window.addEventListener('resize', setHeaderHeight);
  let scrollTimer;
  window.addEventListener('scroll', () => {
    clearTimeout(scrollTimer);
    scrollTimer = setTimeout(() => history.replaceState({ ...history.state, scroll: window.scrollY }, '', location.href), 120);
  }, { passive: true });
  for (const link of document.querySelectorAll('[data-route]')) {
    link.addEventListener('click', event => {
      if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
      event.preventDefault(); navigate(freshRoute(link.dataset.route));
    });
  }
  byId('nav-search').addEventListener('click', event => {
    if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    if (route.view !== 'browse') navigate(browseRoute({ status: 'all' }));
    byId('browse-search')?.focus();
  });
  history.scrollRestoration = 'manual';
  window.addEventListener('popstate', () => {
    route = readRoute();
    render();
    requestAnimationFrame(() => window.scrollTo(0, history.state?.scroll || 0));
  });
}
async function setupLocalEditor() {
  if (!['localhost', '127.0.0.1'].includes(location.hostname)) return;
  try {
    const response = await fetch('api/editor');
    if (!response.ok) return;
    const config = await response.json();
    if (!config.enabled) return;
    const toggle = byId('manage-toggle');
    toggle.hidden = false;
    const panel = byId('manage-panel');
    toggle.setAttribute('aria-expanded', 'false');
    toggle.addEventListener('click', () => {
      manageOpen = !manageOpen;
      panel.hidden = !manageOpen;
      toggle.setAttribute('aria-expanded', String(manageOpen));
    });
    if (config.schemaVersion !== 2) {
      byId('sync-availability').hidden = true;
      byId('manage-feedback').textContent = 'Restart Start Local Editor.command to enable editing with the current version.';
      return;
    }
    const stylesheet = node('link');
    stylesheet.rel = 'stylesheet'; stylesheet.href = 'assets/editor.css';
    document.head.append(stylesheet);
    const module = await import('./editor.js');
    editor = module.setupEditor({ node, load, safeUrl, coverUrl,
      setStatus: (action, id) => {
        if (action === 'saved' && id) navigate(freshRoute('book', { id }));
        else if (action === 'deleted') navigate(browseRoute({ status: 'all' }));
      },
    });
    if (module.metadataGaps) {
      const gaps = button('Review metadata gaps', 'button', () => {
        navigate(browseRoute({ status: 'all', collection: 'metadata-gaps' }));
      });
      panel.append(gaps);
      metadataGaps = module.metadataGaps;
    }
    byId('add-book').addEventListener('click', closeManage);
    if (config.batchAvailability && module.setupBatchAvailability) {
      const checkAll = node('button', 'Check all books', 'button');
      checkAll.type = 'button';
      const feedback = node('p');
      feedback.setAttribute('role', 'status');
      byId('sync-availability').before(checkAll, feedback);
      module.setupBatchAvailability(checkAll, feedback, load);
    }
    byId('sync-availability').textContent = 'Sync from Pages';
    byId('sync-availability').addEventListener('click', async () => {
      const feedback = byId('manage-feedback');
      const control = byId('sync-availability');
      control.disabled = true; feedback.textContent = 'Syncing published availability…';
      try { await editor.syncAvailability(); await load(); feedback.textContent = 'Availability refresh finished.'; }
      catch (error) { feedback.textContent = error.message || 'Refresh failed.'; }
      finally { control.disabled = false; }
    });
    render();
    try { await editor.syncAvailability(); await load(); }
    catch (error) { byId('manage-feedback').textContent = error.message || 'Published availability could not be synced.'; }
  } catch (error) { console.error('Local editor unavailable', error); }
}
let metadataGaps = null;
async function start() {
  route = readRoute();
  setupNavigation();
  await load();
  await setupLocalEditor();
}

start().catch(error => {
  console.error(error);
  content.replaceChildren(node('h1', 'Could not load the reading room'), node('p', 'Reload this page to try again.'));
});
