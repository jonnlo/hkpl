const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');

const source = fs.readFileSync(path.join(__dirname, '../assets/editor.js'), 'utf8');
const editor = import('data:text/javascript;base64,' + Buffer.from(source).toString('base64'));

test('the editor reports a helpful error for an HTML response and preserves JSON errors', async t => {
  const { jsonRequest } = await editor;
  const fetch = t.mock.method(globalThis, 'fetch', async () => new Response('<!DOCTYPE html>', { status: 404 }));
  await assert.rejects(jsonRequest('api/cover/search'), /Restart it, reload this page, and try again/);
  fetch.mock.mockImplementation(async () => Response.json({ error: 'Enter a valid ISBN-10 or ISBN-13.' }, { status: 400 }));
  await assert.rejects(jsonRequest('api/cover/search'), /Enter a valid ISBN-10 or ISBN-13/);
});

test('lookup fills only unchanged empty fields and preserves manual descriptions', async () => {
  const { lookupFillValues } = await editor;
  const original = { title: '', author: '', year: '', summary: 'My summary', pages: '', language: '' };
  const current = { ...original, author: 'Typed during lookup' };
  const values = lookupFillValues({ title: 'Title', author: 'Author', summary: 'Provider summary',
    pages: 123, language: 'English' }, original, current);
  assert.deepEqual(values, { title: 'Title', pages: 123, language: 'English' });
  assert.deepEqual(lookupFillValues({ summary: 'x'.repeat(6001) }, { summary: '' }, { summary: '' }), {});
});

test('metadata review distinguishes missing lists and awards', async () => {
  const { metadataGaps } = await editor;
  const gaps = metadataGaps({ category: 'award', summary: 'Text', summarySource: { label: 'Source' },
    themes: ['Family'], mood: [], recognitions: [] });
  assert(!gaps.includes('Summary'));
  assert(!gaps.includes('Themes'));
  assert(gaps.includes('Mood'));
  assert(gaps.includes('Recognition'));
  assert(!metadataGaps({ category: 'other' }).includes('Recognition'));
});

test('ISBN normalization and attribution use only fields actually imported', async () => {
  const { normalizedIsbn, importAttribution } = await editor;
  assert.equal(normalizedIsbn('0-14-032872-6'), normalizedIsbn('9780140328721'));
  const gr = { label: 'Goodreads', url: 'https://example.org/gr' };
  const ol = { label: 'Open Library', url: 'https://example.org/ol' };
  assert.deepEqual(importAttribution({ pages: 123, summary: 'Text' }, { pages: ol, summary: gr }), ol);
  assert.deepEqual(importAttribution({ title: 'Title', pages: 123 }, { title: gr, pages: ol }),
    { label: 'Goodreads, Open Library', url: '' });
});
