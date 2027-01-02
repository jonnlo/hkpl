const byId = id => document.getElementById(id);
const maxSourceBytes = 8 * 1024 * 1024;

export function metadataGaps(book) {
  const fields = {
    summary: 'Summary', summarySource: 'Summary source', pages: 'Pages',
    language: 'Language', themes: 'Themes', mood: 'Mood', pace: 'Pace',
    form: 'Form', publisher: 'Publisher', firstPublished: 'First published',
    metadataSource: 'Metadata source', addedAt: 'Date added',
  };
  if (book.category === 'award') fields.recognitions = 'Recognition';
  return Object.entries(fields).filter(([key]) => {
    const value = book[key];
    return Array.isArray(value) ? !value.length : typeof value === 'object' && value !== null
      ? !value.label : !value;
  }).map(([, label]) => label);
}

export function normalizedIsbn(value) {
  const clean = value.replace(/[\s-]+/g, '').toUpperCase();
  if (!/^[0-9]{9}[0-9X]$/.test(clean)) return clean;
  const digits = '978' + clean.slice(0, 9);
  const sum = [...digits].reduce((total, digit, i) => total + Number(digit) * (i % 2 ? 3 : 1), 0);
  return digits + ((10 - sum % 10) % 10);
}

export function importAttribution(values, origins) {
  const sources = new Map();
  for (const key of Object.keys(values)) {
    if (key === 'summary') continue;
    const source = origins[key];
    if (source?.label) sources.set(source.label, source);
  }
  const list = [...sources.values()];
  return list.length === 1 ? list[0] : list.length ? { label: list.map(s => s.label).join(', '), url: '' } : null;
}

export function lookupFillValues(metadata, original, current) {
  const values = {};
  for (const key of ['title', 'author', 'year', 'summary', 'pages', 'language', 'publisher', 'firstPublished']) {
    if (metadata[key] && !original[key] && current[key] === original[key] &&
        (key !== 'summary' || metadata[key].length <= 6000)) values[key] = metadata[key];
  }
  return values;
}

async function coverAsJpeg(file) {
  if (!/^image\/(jpeg|png|webp|avif|gif)$/i.test(file.type) || file.size > maxSourceBytes) {
    throw new Error('Choose a JPEG, PNG, WebP, AVIF, or GIF under 8 MB.');
  }
  const objectUrl = URL.createObjectURL(file);
  try {
    const image = new Image();
    image.src = objectUrl;
    await image.decode();
    const ratio = Math.min(1, 800 / image.naturalWidth, 1200 / image.naturalHeight);
    const canvas = document.createElement('canvas');
    canvas.width = Math.max(1, Math.round(image.naturalWidth * ratio));
    canvas.height = Math.max(1, Math.round(image.naturalHeight * ratio));
    const context = canvas.getContext('2d');
    context.fillStyle = '#fff';
    context.fillRect(0, 0, canvas.width, canvas.height);
    context.drawImage(image, 0, 0, canvas.width, canvas.height);
    return canvas.toDataURL('image/jpeg', 0.85).split(',')[1];
  } finally {
    URL.revokeObjectURL(objectUrl);
  }
}

async function fetchImage(url, signal) {
  const response = await fetch(url, { signal, referrerPolicy: 'no-referrer' });
  if (!response.ok || Number(response.headers.get('Content-Length')) > maxSourceBytes) {
    throw new Error('Image unavailable');
  }
  return response.blob();
}

export async function jsonRequest(path, data, signal) {
  const options = data === undefined ? { signal } : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  };
  const response = await fetch(path, options);
  const result = await response.json().catch(error => {
    if (error instanceof SyntaxError) {
      throw new Error('The local editor returned an unexpected response. Restart it, reload this page, and try again.');
    }
    throw error;
  });
  if (!response.ok) throw new Error(result?.error || 'The request failed.');
  return result;
}

export function setupBatchAvailability(control, feedback, load) {
  async function check(start = false) {
    control.disabled = true;
    if (start) feedback.textContent = 'Starting HKPL check…';
    let running = false;
    try {
      const job = await jsonRequest('api/refresh-all', start ? {} : undefined);
      running = job.phase === 'running';
      const processed = job.succeeded + job.failed + job.skipped;
      if (running) {
        const message = `Checking HKPL… ${processed} of ${job.total} processed.`;
        if (feedback.textContent !== message) feedback.textContent = message;
        setTimeout(check, 1500);
      } else if (job.phase !== 'idle') {
        const outcome = `${job.succeeded} saved, ${job.failed} failed.`;
        const skipped = job.skipped ? ` Skipped ${job.skipped} due to catalogue changes.` : '';
        const prefix = job.phase === 'failed' ? `Check stopped after ${processed} of ${job.total} books. ` : '';
        feedback.textContent = prefix + outcome + skipped;
        await load();
      }
    } catch (error) {
      feedback.textContent = error.message;
    } finally {
      control.disabled = running;
    }
  }
  control.addEventListener('click', () => check(true));
  check();
}

export function setupEditor({ node, load, setStatus, safeUrl, coverUrl }) {
  const dialog = byId('editor');
  const form = byId('editor-form');
  const isbn = byId('isbn');
  const isbnButton = byId('isbn-lookup');
  const isbnMessage = byId('isbn-message');
  const saveMessage = byId('save-message');
  const saveButton = byId('save-book');
  const cover = byId('cover-preview');
  const coverFile = byId('cover-file');
  const coverLink = byId('cover-url');
  const coverImport = byId('cover-import');
  const coverFind = byId('cover-find');
  const coverUndo = byId('cover-undo');
  const coverRemove = byId('cover-remove');
  const coverMessage = byId('cover-message');
  const deleteButton = byId('delete-book');
  const additionalSources = byId('additional-sources');
  const sourceRows = byId('source-rows');
  const addSource = byId('add-source');
  const details = node('details', '', 'discovery-editor field-wide');
  details.append(node('summary', 'Description and discovery details'));
  const detailGrid = node('div', '', 'discovery-editor-grid');
  details.append(detailGrid);
  function detailField(name, label, options = {}) {
    const wrapper = node('label', label, options.wide ? 'detail-wide' : '');
    const input = node(options.multiline ? 'textarea' : 'input');
    input.name = name;
    if (options.type) input.type = options.type;
    if (options.maxLength) input.maxLength = options.maxLength;
    if (options.placeholder) input.placeholder = options.placeholder;
    if (options.multiline) input.rows = 5;
    if (options.type === 'number') {
      input.min = '1';
      input.max = '100000';
      input.step = '1';
    }
    wrapper.append(input);
    detailGrid.append(wrapper);
    return input;
  }
  detailField('summary', 'Book summary', { multiline: true, wide: true, maxLength: 6000 });
  detailField('summarySourceLabel', 'Summary source', { maxLength: 200, placeholder: 'Goodreads or Open Library' });
  detailField('summarySourceUrl', 'Summary source link', { type: 'url', maxLength: 1500, placeholder: 'https://' });
  detailField('pages', 'Pages', { type: 'number' });
  detailField('language', 'Language', { maxLength: 80, placeholder: 'English' });
  detailField('originalLanguage', 'Original language', { maxLength: 80 });
  detailField('translator', 'Translator', { maxLength: 300 });
  detailField('publisher', 'Publisher', { maxLength: 300 });
  detailField('firstPublished', 'First published', { maxLength: 30, placeholder: 'YYYY' });
  detailField('themes', 'Themes', { maxLength: 1000, placeholder: 'Comma-separated' });
  detailField('mood', 'Mood', { maxLength: 1000, placeholder: 'Comma-separated' });
  detailField('pace', 'Pace', { maxLength: 80, placeholder: 'Slow, medium, fast' });
  detailField('form', 'Form', { maxLength: 100, placeholder: 'Novel, memoir, essays' });
  detailField('metadataSourceLabel', 'Metadata source', { maxLength: 200 });
  detailField('metadataSourceUrl', 'Metadata source link', { type: 'url', maxLength: 1500, placeholder: 'https://' });
  const pickLabel = node('label', '', 'detail-checkbox detail-wide');
  const pick = node('input');
  pick.type = 'checkbox';
  pick.name = 'editorPick';
  pickLabel.append(pick, document.createTextNode(' Editor pick'));
  detailGrid.append(pickLabel);
  const recognitionArea = node('div', '', 'detail-wide recognition-editor');
  recognitionArea.append(node('h3', 'Awards and recognition'));
  const recognitionRows = node('div', '', 'recognition-rows');
  const addRecognition = node('button', 'Add recognition', 'text-button');
  addRecognition.type = 'button';
  recognitionArea.append(recognitionRows, addRecognition);
  detailGrid.append(recognitionArea);
  form.elements.genres.closest('label').after(details);

  function appendRecognition(value = {}) {
    const row = node('div', '', 'recognition-row');
    for (const [key, label, limit] of [
      ['name', 'Award or list', 200], ['year', 'Year', 4],
      ['result', 'Result', 100], ['url', 'Link', 1500],
    ]) {
      const wrapper = node('label', label);
      const input = node('input');
      input.dataset.key = key;
      input.value = value[key] || '';
      input.maxLength = limit;
      if (key === 'name') input.required = true;
      if (key === 'year') input.pattern = '[0-9]{4}';
      if (key === 'url') input.type = 'url';
      wrapper.append(input);
      row.append(wrapper);
    }
    const remove = node('button', 'Remove recognition', 'text-button');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      row.remove();
      addRecognition.disabled = false;
      addRecognition.focus();
    });
    row.append(remove);
    recognitionRows.append(row);
    addRecognition.disabled = recognitionRows.childElementCount >= 20;
    return row.querySelector('input');
  }
  addRecognition.addEventListener('click', () => appendRecognition().focus());
  form.addEventListener('invalid', event => {
    if (details.contains(event.target)) details.open = true;
  }, true);
  let editingId = '';
  let savedIsbn = '';
  let importedIsbn = '';
  let importedFields = {};
  let lookup = null;
  let coverPath = '';
  let coverUpload = null;
  let undoCover;
  let coverRequest = null;
  let coverRevision = 0;
  let pickerEdition = '';
  let pickerIdentity = '';
  const coverPicker = node('section', '', 'cover-picker');
  coverPicker.hidden = true;
  coverPicker.setAttribute('aria-label', 'Cover options');
  coverMessage.after(coverPicker);
  let busy = false;
  let refreshingId = '';

  function updateCover() {
    const src = coverUpload ? `data:image/jpeg;base64,${coverUpload.image}` : coverUrl(coverPath)?.href;
    cover.hidden = !src;
    coverUndo.hidden = undoCover === undefined;
    coverRemove.hidden = !src && !coverRequest;
    if (src) {
      cover.referrerPolicy = 'no-referrer';
      if (cover.src !== src) cover.src = src;
    } else cover.removeAttribute('src');
  }

  function cancelCover() {
    coverRequest?.controller.abort();
    coverRequest = null;
    clearCoverPicker();
    refreshControls();
  }

  function clearCoverPicker() {
    pickerEdition = '';
    pickerIdentity = '';
    coverPicker.hidden = true;
    coverPicker.replaceChildren();
  }

  function coverIdentity() {
    return JSON.stringify([form.elements.title.value.trim(), form.elements.author.value.trim()]);
  }

  function invalidateCoverIdentity() {
    const identity = coverIdentity();
    if (coverRequest?.identity !== undefined && coverRequest.identity !== identity) {
      cancelCover();
      coverMessage.textContent = '';
    } else if (pickerIdentity && pickerIdentity !== identity) {
      clearCoverPicker();
      coverMessage.textContent = '';
    }
  }

  function showCoverPicker(candidates, edition, identity) {
    clearCoverPicker();
    if (!candidates.length) return;
    pickerEdition = edition;
    pickerIdentity = identity;
    coverPicker.append(node('h3', 'Cover options'), node('p', 'Choose a jacket to preview it. Your current cover stays in place until you use a cover.', 'field-message'));
    const grid = node('div', '', 'cover-picker-grid');
    const preview = node('div', '', 'cover-option-preview');
    preview.hidden = true;
    const previewImage = node('img');
    previewImage.alt = 'Selected jacket preview';
    const previewLabel = node('p', '', 'field-message');
    const use = node('button', 'Use this cover', 'button');
    use.type = 'button';
    let selected = null;
    use.addEventListener('click', () => {
      if (!selected) return;
      const { candidate, label } = selected;
      cancelCover();
      coverRevision++;
      if (undoCover === undefined) undoCover = coverUpload;
      coverUpload = { image: candidate.image, edition };
      coverMessage.textContent = `${label}. Review the cover and save to keep it.`;
      updateCover();
      coverUndo.focus();
    });
    preview.append(previewImage, previewLabel, use);
    for (const candidate of candidates) {
      const button = node('button', '', 'cover-option');
      button.type = 'button';
      const image = node('img');
      image.src = `data:image/jpeg;base64,${candidate.image}`;
      image.alt = '';
      const label = `${candidate.source} · ${candidate.width} × ${candidate.height} px`;
      button.append(image, node('span', label));
      button.setAttribute('aria-label', `Preview ${label}`);
      button.setAttribute('aria-pressed', 'false');
      button.addEventListener('click', () => {
        selected = { candidate, label };
        for (const option of grid.children) option.setAttribute('aria-pressed', String(option === button));
        previewImage.src = image.src;
        previewLabel.textContent = label;
        preview.hidden = false;
      });
      grid.append(button);
    }
    const dismiss = node('button', 'Close cover options', 'text-button');
    dismiss.type = 'button';
    dismiss.addEventListener('click', () => {
      clearCoverPicker();
      coverMessage.textContent = 'Cover options closed. Current cover unchanged.';
      coverFind.focus();
    });
    coverPicker.append(grid, preview, dismiss);
    coverPicker.hidden = false;
  }

  async function stageCover(prepare, { failure, pending = 'Preparing cover…', edition = '', identity } = {}) {
    cancelCover();
    coverRevision++;
    const request = { controller: new AbortController(), edition, identity };
    coverRequest = request;
    coverMessage.textContent = pending;
    updateCover();
    refreshControls();
    try {
      const { image, message } = await prepare(request.controller.signal);
      if (coverRequest !== request) return;
      if (image) {
        undoCover = undefined;
        coverUpload = { image, edition };
      }
      coverMessage.textContent = message || 'Cover ready. Save the book to keep it.';
    } catch (error) {
      if (coverRequest === request) coverMessage.textContent = failure || error.message;
    } finally {
      if (coverRequest === request) {
        coverRequest = null;
        refreshControls();
        updateCover();
      }
    }
  }

  function stageCoverImage(getImage, failure, edition = '') {
    return stageCover(async signal => ({ image: await coverAsJpeg(await getImage(signal)) }), { failure, edition });
  }

  function cancelLookup() {
    lookup?.abort();
    lookup = null;
    isbnButton.disabled = busy;
  }

  function setBusy(value) {
    busy = value;
    refreshControls();
  }

  function refreshControls() {
    saveButton.disabled = busy || Boolean(coverRequest);
    deleteButton.disabled = busy;
    isbnButton.disabled = busy || Boolean(lookup);
    coverFile.disabled = busy;
    coverImport.disabled = busy;
    coverFind.disabled = busy || Boolean(coverRequest);
    coverUndo.disabled = busy;
    coverRemove.disabled = busy;
    byId('close-editor').disabled = busy;
  }

  function appendSource(source = {}) {
    const row = node('div', '', 'source-row');
    const title = node('label', 'Source or list');
    const label = node('input');
    label.value = source.label || '';
    label.maxLength = 200;
    label.required = true;
    title.append(label);
    const link = node('label', 'Source link');
    const url = node('input');
    url.type = 'url';
    url.maxLength = 1500;
    url.value = source.url || '';
    link.append(url);
    const remove = node('button', 'Remove source', 'text-button');
    remove.type = 'button';
    remove.addEventListener('click', () => {
      row.remove();
      addSource.disabled = false;
      addSource.focus();
    });
    row.append(title, link, remove);
    sourceRows.append(row);
    addSource.disabled = sourceRows.childElementCount >= 10;
    return label;
  }

  addSource.addEventListener('click', () => appendSource().focus());
  form.addEventListener('invalid', event => {
    if (sourceRows.contains(event.target)) additionalSources.open = true;
  }, true);

  function show(book = {}) {
    cancelLookup();
    cancelCover();
    form.reset();
    editingId = book.id || '';
    savedIsbn = normalizedIsbn(book.isbn || '');
    importedIsbn = '';
    importedFields = {};
    coverPath = book.cover || '';
    coverUpload = null;
    undoCover = undefined;
    coverLink.value = safeUrl(coverPath)?.href || '';
    for (const field of Object.keys(book)) {
      if (!['genres', 'themes', 'mood', 'editorPick'].includes(field) && form.elements.namedItem(field)) {
        form.elements[field].value = book[field];
      }
    }
    form.elements.genres.value = Array.isArray(book.genres) ? book.genres.join(', ') : '';
    for (const key of ['themes', 'mood']) form.elements[key].value = (book[key] || []).join(', ');
    for (const key of ['summarySource', 'metadataSource']) {
      form.elements[key + 'Label'].value = book[key]?.label || '';
      form.elements[key + 'Url'].value = book[key]?.url || '';
    }
    pick.checked = Boolean(book.editorPick);
    recognitionRows.replaceChildren();
    addRecognition.disabled = false;
    for (const recognition of book.recognitions || []) appendRecognition(recognition);
    details.open = !editingId;
    sourceRows.replaceChildren();
    addSource.disabled = false;
    for (const source of book.additionalSources || []) appendSource(source);
    additionalSources.open = sourceRows.childElementCount > 0;
    byId('editor-title').textContent = editingId ? 'Edit book' : 'Add book';
    deleteButton.hidden = !editingId;
    isbnMessage.textContent = '';
    saveMessage.textContent = '';
    coverMessage.textContent = '';
    form.elements.source.required = form.elements.category.value === 'award';
    updateCover();
    dialog.showModal();
    (editingId ? form.elements.title : isbn).focus();
  }

  cover.addEventListener('error', () => { cover.hidden = true; });
  coverFile.addEventListener('change', () => {
    const file = coverFile.files[0];
    if (file) {
      stageCoverImage(() => file, 'Could not read that image. Choose a supported image under 8 MB.');
    }
    coverFile.value = '';
  });
  coverImport.addEventListener('click', async () => {
    const url = safeUrl(coverLink.value.trim());
    if (!url) {
      coverMessage.textContent = 'Enter a valid HTTPS image link.';
      coverLink.focus();
      return;
    }
    const providerHost = ['covers.openlibrary.org', 'i.gr-assets.com', 'images.gr-assets.com', 'm.media-amazon.com']
      .includes(url.hostname);
    await stageCoverImage(async signal => {
      if (providerHost) {
        return fetchImage(`api/cover?url=${encodeURIComponent(url.href)}`, signal);
      }
      return fetchImage(url.href, signal);
    },
      'Could not import that link. Save the image to your Mac and choose the file.');
  });
  coverLink.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!coverImport.disabled) coverImport.click();
    }
  });
  coverFind.addEventListener('click', () => {
    const value = isbn.value.trim();
    if (!value) {
      coverMessage.textContent = 'Enter the edition’s ISBN first.';
      isbn.focus();
      return;
    }
    const identity = coverIdentity();
    const [title, author] = JSON.parse(identity);
    stageCover(async signal => {
      const [width, height] = cover.getAttribute('src')
        ? await cover.decode().then(() => [cover.naturalWidth, cover.naturalHeight], () => [0, 0])
        : [0, 0];
      const query = new URLSearchParams({ isbn: value, width, height, options: '1',
        title, author });
      const { covers = [] } = await jsonRequest(`api/cover/search?${query}`, undefined, signal);
      if (signal.aborted) return {};
      showCoverPicker(covers, normalizedIsbn(value), identity);
      return { message: covers.length ? 'Choose a cover to preview.' : 'No cover options found for this book.' };
    }, { edition: normalizedIsbn(value), identity, pending: 'Looking for cover options…' });
  });
  for (const field of [form.elements.title, form.elements.author]) {
    field.addEventListener('input', invalidateCoverIdentity);
  }
  coverUndo.addEventListener('click', () => {
    cancelCover();
    coverRevision++;
    coverUpload = undoCover;
    undoCover = undefined;
    coverMessage.textContent = 'Cover change undone.';
    updateCover();
    (coverPath || coverUpload ? coverFind : coverFile).focus();
  });
  coverRemove.addEventListener('click', () => {
    cancelCover();
    coverRevision++;
    coverPath = '';
    coverUpload = null;
    undoCover = undefined;
    coverMessage.textContent = '';
    updateCover();
    coverFile.focus();
  });
  form.elements.category.addEventListener('change', () => {
    form.elements.source.required = form.elements.category.value === 'award';
  });
  byId('add-book').hidden = false;
  byId('add-book').addEventListener('click', () => show());
  byId('close-editor').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    cancelLookup();
    cancelCover();
  });
  isbn.addEventListener('input', () => {
    cancelLookup();
    isbnMessage.textContent = '';
    const edition = normalizedIsbn(isbn.value);
    if (pickerEdition && edition !== pickerEdition) clearCoverPicker();
    if (importedIsbn && edition !== importedIsbn) {
      for (const [key, value] of Object.entries(importedFields)) {
        if (form.elements[key].value === value) form.elements[key].value = '';
      }
      importedFields = {};
      importedIsbn = '';
    }
    if (coverRequest?.edition && edition !== coverRequest.edition) cancelCover();
    if (coverUpload?.edition && edition !== coverUpload.edition) {
      coverUpload = undoCover?.edition && edition !== undoCover.edition ? null : undoCover ?? null;
      undoCover = undefined;
    } else if (undoCover?.edition && edition !== undoCover.edition) {
      undoCover = undefined;
    }
    if (!coverRequest) coverMessage.textContent = '';
    updateCover();
  });
  isbn.addEventListener('keydown', event => {
    if (event.key === 'Enter') {
      event.preventDefault();
      if (!isbnButton.disabled) isbnButton.click();
    }
  });

  isbnButton.addEventListener('click', async () => {
    const value = isbn.value.trim();
    if (!value) {
      isbnMessage.textContent = 'Enter an ISBN first.';
      isbn.focus();
      return;
    }
    const autofillFields = ['title', 'author', 'year', 'summary', 'pages', 'language', 'publisher', 'firstPublished'];
    const revision = coverRevision;
    const original = Object.fromEntries(autofillFields.map(key => [key, form.elements[key].value]));
    const originalSources = Object.fromEntries(['summarySource', 'metadataSource'].map(key => [
      key, [form.elements[key + 'Label'].value, form.elements[key + 'Url'].value],
    ]));
    const controller = new AbortController();
    lookup = controller;
    isbnButton.disabled = true;
    isbnMessage.textContent = 'Looking up the edition…';
    try {
      const result = await jsonRequest(`api/isbn?isbn=${encodeURIComponent(value)}`, undefined, controller.signal);
      if (lookup !== controller) return;
      isbn.value = result.isbn;
      const current = Object.fromEntries(autofillFields.map(key => [key, form.elements[key].value]));
      const values = lookupFillValues(result.metadata, original, current);
      importedIsbn = normalizedIsbn(result.isbn);
      for (const [key, value] of Object.entries(values)) {
        form.elements[key].value = value;
        importedFields[key] = form.elements[key].value;
      }
      invalidateCoverIdentity();
      const attributions = {
        summarySource: result.origins?.summary || result.metadata.summarySource,
        metadataSource: importAttribution(values, result.origins || {}),
      };
      for (const key of ['summarySource', 'metadataSource']) {
        const label = form.elements[key + 'Label'];
        const url = form.elements[key + 'Url'];
        const source = attributions[key];
        if ((key === 'summarySource' ? Boolean(values.summary) : Object.keys(values).length > 0) && source &&
            !originalSources[key].some(Boolean) && !label.value && !url.value) {
          label.value = source.label || '';
          url.value = source.url || '';
          importedFields[key + 'Label'] = label.value;
          importedFields[key + 'Url'] = url.value;
        }
      }
      if (Object.keys(values).length) details.open = true;
      isbnMessage.textContent = `Found in ${result.provider}. Review the edition and save.`;
      if (result.metadata.cover && !coverPath && !coverUpload && !coverRequest && revision === coverRevision) {
        const url = `api/cover?url=${encodeURIComponent(result.metadata.cover)}`;
        stageCoverImage(signal => fetchImage(url, signal), 'This edition’s cover is unavailable. You can still save the book.', importedIsbn);
      }
    } catch (error) {
      if (lookup === controller) isbnMessage.textContent = error.message;
    } finally {
      if (lookup === controller) cancelLookup();
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy || coverRequest) return;
    if (editingId && normalizedIsbn(isbn.value) !== savedIsbn &&
        !confirm('The ISBN has changed. Review the retained details for this edition before saving. Save now?')) return;
    cancelLookup();
    setBusy(true);
    saveMessage.textContent = 'Saving…';
    try {
      const data = Object.fromEntries(new FormData(form));
      const genres = data.genres.split(',').map(label => label.trim()).filter(Boolean);
      const sources = [...sourceRows.children].map(row => {
        const [label, url] = row.querySelectorAll('input');
        return { label: label.value, url: url.value };
      });
      const splitLabels = value => value.split(',').map(label => label.trim()).filter(Boolean);
      const attribution = key => ({ label: data[key + 'Label'], url: data[key + 'Url'] });
      const recognitions = [...recognitionRows.children].map(row => Object.fromEntries(
        [...row.querySelectorAll('input')].map(input => [input.dataset.key, input.value])
      ));
      const book = {
        ...data, id: editingId, genres, cover: coverPath, additionalSources: sources,
        pages: data.pages ? Number(data.pages) : null, themes: splitLabels(data.themes),
        mood: splitLabels(data.mood), editorPick: pick.checked, recognitions,
        summarySource: attribution('summarySource'), metadataSource: attribution('metadataSource'),
      };
      if (coverUpload) book.coverUpload = coverUpload.image;
      const result = await jsonRequest('api/book', book);
      dialog.close();
      await load();
      setStatus('saved', result.id);
    } catch (error) {
      saveMessage.textContent = error.message;
    } finally {
      setBusy(false);
    }
  });

  deleteButton.addEventListener('click', async () => {
    if (!confirm(`Remove “${form.elements.title.value.trim()}” from the reading list?`)) return;
    cancelLookup();
    setBusy(true);
    saveMessage.textContent = 'Deleting…';
    try {
      await jsonRequest('api/delete', { id: editingId });
      dialog.close();
      await load();
      setStatus('deleted');
    } catch (error) {
      saveMessage.textContent = error.message;
    } finally {
      setBusy(false);
    }
  });

  function appendActions(links, content, book) {
    const edit = node('button', 'Edit', 'text-button');
    edit.type = 'button';
    edit.addEventListener('click', () => show(book));

    const refresh = node('button', 'Check HKPL', 'text-button');
    const feedback = node('p', '', 'editor-feedback');
    feedback.setAttribute('role', 'status');
    refresh.type = 'button';
    refresh.disabled = refreshingId === book.id;
    refresh.textContent = refresh.disabled ? 'Checking…' : 'Check HKPL';
    refresh.addEventListener('click', async () => {
      if (refreshingId) {
        feedback.textContent = 'A check is already running.';
        return;
      }
      refreshingId = book.id;
      refresh.disabled = true;
      refresh.textContent = 'Checking…';
      feedback.textContent = 'Checking the library catalogue…';
      try {
        await jsonRequest('api/refresh', { id: book.id });
        refreshingId = '';
        await load();
      } catch (error) {
        feedback.textContent = error.message;
      } finally {
        refreshingId = '';
        refresh.disabled = false;
        refresh.textContent = 'Check HKPL';
      }
    });
    links.append(edit, refresh);
    content.append(feedback);
  }

  return { appendActions, syncAvailability: () => jsonRequest('api/sync-availability', {}) };
}
