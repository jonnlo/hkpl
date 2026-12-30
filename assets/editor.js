const byId = id => document.getElementById(id);
const maxSourceBytes = 8 * 1024 * 1024;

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

async function jsonRequest(path, data, signal) {
  const options = data === undefined ? { signal } : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(data),
  };
  const response = await fetch(path, options);
  const result = await response.json();
  if (!response.ok) throw new Error(result.error || 'The request failed.');
  return result;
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
  const coverRemove = byId('cover-remove');
  const coverMessage = byId('cover-message');
  const deleteButton = byId('delete-book');
  const additionalSources = byId('additional-sources');
  const sourceRows = byId('source-rows');
  const addSource = byId('add-source');
  let editingId = '';
  let lookup = null;
  let coverPath = '';
  let coverUpload = '';
  let autoCover = false;
  let coverRequest = null;
  let coverRevision = 0;
  let busy = false;
  let refreshingId = '';

  function updateCover() {
    const src = coverUpload ? `data:image/jpeg;base64,${coverUpload}` : coverUrl(coverPath)?.href;
    cover.hidden = !src;
    coverRemove.hidden = !src && !coverRequest;
    if (src) {
      cover.referrerPolicy = 'no-referrer';
      if (cover.src !== src) cover.src = src;
    } else cover.removeAttribute('src');
  }

  function cancelCover() {
    coverRequest?.controller.abort();
    coverRequest = null;
    refreshControls();
  }

  async function stageCover(getImage, message, automatic = false) {
    cancelCover();
    coverRevision++;
    const request = { controller: new AbortController(), automatic };
    coverRequest = request;
    coverMessage.textContent = 'Preparing cover…';
    updateCover();
    refreshControls();
    try {
      const image = await coverAsJpeg(await getImage(request.controller.signal));
      if (coverRequest !== request) return;
      coverUpload = image;
      autoCover = automatic;
      coverMessage.textContent = 'Cover ready. Save the book to keep it.';
    } catch {
      if (coverRequest === request) coverMessage.textContent = message;
    } finally {
      if (coverRequest === request) {
        cancelCover();
        updateCover();
      }
    }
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
    coverPath = book.cover || '';
    coverUpload = '';
    autoCover = false;
    coverLink.value = safeUrl(coverPath)?.href || '';
    for (const field of Object.keys(book)) {
      if (field !== 'genres' && form.elements.namedItem(field)) form.elements[field].value = book[field];
    }
    form.elements.genres.value = Array.isArray(book.genres) ? book.genres.join(', ') : '';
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
      stageCover(() => file, 'Could not read that image. Choose a supported image under 8 MB.');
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
    await stageCover(async signal => {
      if (providerHost) {
        try {
          return await fetchImage(`api/cover?url=${encodeURIComponent(url.href)}`, signal);
        } catch (error) {
          if (signal.aborted) throw error;
        }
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
  coverRemove.addEventListener('click', () => {
    cancelCover();
    coverRevision++;
    coverPath = coverUpload = '';
    autoCover = false;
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
    if (coverRequest?.automatic) cancelCover();
    if (autoCover) {
      coverUpload = '';
      autoCover = false;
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
    const autofillFields = ['title', 'author', 'year'];
    const revision = coverRevision;
    const original = Object.fromEntries(autofillFields.map(key => [key, form.elements[key].value]));
    const controller = new AbortController();
    lookup = controller;
    isbnButton.disabled = true;
    isbnMessage.textContent = 'Looking up the edition…';
    try {
      const result = await jsonRequest(`api/isbn?isbn=${encodeURIComponent(value)}`, undefined, controller.signal);
      if (lookup !== controller) return;
      isbn.value = result.isbn;
      for (const key of autofillFields) {
        const input = form.elements[key];
        if (result.metadata[key] && !original[key] && input.value === original[key]) {
          input.value = result.metadata[key];
        }
      }
      isbnMessage.textContent = `Found in ${result.provider}. Review the edition and save.`;
      if (result.metadata.cover && !coverPath && !coverUpload && !coverRequest && revision === coverRevision) {
        const url = `api/cover?url=${encodeURIComponent(result.metadata.cover)}`;
        stageCover(signal => fetchImage(url, signal), 'This edition’s cover is unavailable. You can still save the book.', true);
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
      const book = { ...data, id: editingId, genres, cover: coverPath, additionalSources: sources };
      if (coverUpload) book.coverUpload = coverUpload;
      await jsonRequest('api/book', book);
      dialog.close();
      await load();
      setStatus('all');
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
