const byId = id => document.getElementById(id);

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

export function setupEditor({ node, load, setStatus, safeUrl }) {
  const dialog = byId('editor');
  const form = byId('editor-form');
  const isbn = byId('isbn');
  const isbnButton = byId('isbn-lookup');
  const isbnMessage = byId('isbn-message');
  const saveMessage = byId('save-message');
  const saveButton = byId('save-book');
  const cover = byId('cover-preview');
  const deleteButton = byId('delete-book');
  let editingId = '';
  let lookup = null;
  let busy = false;
  let refreshingId = '';

  function updateCover() {
    const image = safeUrl(form.elements.cover.value);
    cover.hidden = !image;
    if (image) {
      cover.referrerPolicy = 'no-referrer';
      if (cover.src !== image.href) cover.src = image.href;
    } else cover.removeAttribute('src');
  }

  function cancelLookup() {
    lookup?.abort();
    lookup = null;
    isbnButton.disabled = busy;
  }

  function setBusy(value) {
    busy = value;
    saveButton.disabled = busy;
    deleteButton.disabled = busy;
    isbnButton.disabled = busy || Boolean(lookup);
    byId('close-editor').disabled = busy;
  }

  function show(book = {}) {
    cancelLookup();
    form.reset();
    editingId = book.id || '';
    for (const field of Object.keys(book)) {
      if (form.elements.namedItem(field)) form.elements[field].value = book[field];
    }
    byId('editor-title').textContent = editingId ? 'Edit book' : 'Add book';
    deleteButton.hidden = !editingId;
    isbnMessage.textContent = '';
    saveMessage.textContent = '';
    form.elements.source.required = form.elements.category.value === 'award';
    updateCover();
    dialog.showModal();
    (editingId ? form.elements.title : isbn).focus();
  }

  cover.addEventListener('error', () => { cover.hidden = true; });
  form.elements.cover.addEventListener('change', updateCover);
  form.elements.category.addEventListener('change', () => {
    form.elements.source.required = form.elements.category.value === 'award';
  });
  byId('add-book').hidden = false;
  byId('add-book').addEventListener('click', () => show());
  byId('close-editor').addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });
  dialog.addEventListener('close', cancelLookup);
  isbn.addEventListener('input', () => {
    cancelLookup();
    isbnMessage.textContent = '';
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
    const autofillFields = ['title', 'author', 'year', 'cover'];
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
      updateCover();
      isbnMessage.textContent = `Found in ${result.provider}. Review the edition and save.`;
    } catch (error) {
      if (lookup === controller) isbnMessage.textContent = error.message;
    } finally {
      if (lookup === controller) cancelLookup();
    }
  });

  form.addEventListener('submit', async event => {
    event.preventDefault();
    cancelLookup();
    setBusy(true);
    saveMessage.textContent = 'Saving…';
    try {
      await jsonRequest('api/book', { ...Object.fromEntries(new FormData(form)), id: editingId });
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

  return { appendActions };
}
