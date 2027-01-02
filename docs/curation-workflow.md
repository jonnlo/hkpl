# Book curation workflow

A practical reference for agents adding books, extending collections or maintaining the editorial content of HKPL Reading Room.

## Quick workflow

1. Establish the collection's scope and verify its source.
2. Compare candidates against existing titles and ISBNs.
3. Resolve suitable editions, fetch metadata and review descriptions.
4. Find, verify and attach a high-resolution cover for each new book. Record any cover gaps.
5. Add or merge records with source attribution and any reviewed tags.
6. Check collection membership and feature selection.
7. Refresh HKPL availability where reachable, preserving last-known results.
8. Validate the JSON, run tests and preview the relevant pages.
9. Report the changes and any outstanding checks. Publish only within the requested scope.

## 1. Editorial direction

HKPL Reading Room helps readers discover worthwhile books and find their print copies at Hong Kong Public Libraries. The catalogue is intentionally curated. Its existing emphasis is literary award selections, with room for BookTok recommendations, independent reading lists, nonfiction and other sources when relevant to the requested collection.

- Start with the user's reading interest or the reason for the collection. A meaningful selection can be more useful than a large list of loosely related titles.
- Give each book a clear reason for inclusion and accurate edition information. Use suitable source descriptions and reviewed browsing tags where available.
- Use availability to help readers choose what to borrow. Keep worthwhile books that are currently loaned out, unmatched or awaiting a check.
- Include a variety of perspectives, authors, publication years and reading experiences as appropriate for the collection. Avoid adding titles simply to reach a quota.
- Treat the user's existing edits and curation decisions as part of the project. Preserve them unless changing them is within the requested task.

## 2. Understand the current project

Read the current files before editing. Catalogue contents and UI implementation may change after this guide is written.

| File | Role |
| --- | --- |
| `books.json` | Source of truth for curated books, edition metadata, recommendation sources and discovery tags. |
| `covers/` | Bundled book cover JPEGs, referenced by relative paths. |
| `assets/app.js` | Collection definitions, Browse filters, Discover shelves, book details and related-book ranking. |
| `assets/editor.js` | Local editor form, metadata lookup, cover preparation and metadata gap review. |
| `scripts/isbn_metadata.py`, `scripts/fetch_metadata.py` | ISBN validation, provider lookup and batch metadata reports. |
| `scripts/fetch_covers.py` | Exact-ISBN cover search and reviewable JPEG export. |
| `scripts/goodreads_metadata.py` | Goodreads metadata lookup when authorized. |
| `scripts/local_server.py` | Local book add/edit validation, cover storage and individual availability checks. |
| `scripts/catalogue.py`, `scripts/hkpl_search.py`, `scripts/refresh.py` | Availability lookup, snapshot preservation and batch refresh. |
| `availability.json` | Generated availability snapshot, with last successful results and failure flags. |
| `.github/workflows/refresh.yml` | Refreshes availability and deploys the public static website. |

The public website reads static JSON and bundled covers. Keep third-party book lookup in the local tooling. A normal book addition does not require frontend changes.

## 3. Decide the collection scope and research candidates

Establish the selection criteria from the request. For a prize collection, confirm the award, prize year and whether the user wants winners, a shortlist, a longlist or a selection across years. For a thematic, creator or personal reading list, identify the source, the intended audience and the common thread.

Use this source order when researching candidates.

1. Official award or reading-list pages for the selected titles and their recognition.
2. Author and publisher pages for plot facts, edition information and cover references.
3. ISBN-specific bibliographic records from Goodreads, Open Library or reputable library and bookseller catalogues for additional metadata.
4. Other reputable sources if the primary material leaves a gap.

Verify current award results from the awarding body. Publication date and award year are separate facts. A Nobel Prize in Literature laureate is an awarded author, so identify the recognition as `Laureate` when including one of their books. Do not describe the chosen book as a prize-winning title on that basis.

Compare every candidate with the existing catalogue.

- Find exact matches by canonical ISBN-13.
- Also search normalized title and author, including alternative titles and translations. The catalogue normally has one record per work.
- If a book already exists, add the relevant recommendation source or recognition to that entry. Keep the existing ID, original addition date, reviewed synopsis and tags unless they require correction.
- Different printings or formats do not normally justify duplicate entries. A distinct translation or edition may justify its own entry when the user's collection specifically concerns it.
- If a title or its inclusion cannot be verified, mark it for follow-up instead of guessing.

For batches, gather a candidate list with source URLs, ISBNs, proposed additions and existing entries to update before writing. Check that the final list covers the requested scope.

## 4. Find the correct edition and enrich metadata

Prefer a print edition appropriate for the readership, generally using the publisher's ISBN or a clearly matching HKPL edition when known. Validate and store ISBNs as canonical ISBN-13 strings using `canonical_isbn()` from `scripts/isbn_metadata.py`. An unavailable print edition is still valid for the curated catalogue. The library may carry another edition.

### Metadata provider order

The local editor and batch script use `lookup_isbn()` to fetch edition metadata and existing descriptions. When Goodreads access is authorized, the lookup tries Goodreads first and fills missing fields from Open Library. Open Library checks the edition description and falls back to the work description.

- Authorization is local to this checkout through the ignored `.hkpl-goodreads-authorized` file. `HKPL_GOODREADS_AUTHORIZED=1` enables it for a process and `0` disables it. In a checkout without either authorization setting, the lookup defaults to Open Library.
- Reuse the existing provider clients, ISBN matching, caching and rate limits. Do not fetch from providers in the public browser or deployment workflow.
- Treat missing data and temporarily blocked requests as normal. Use the fallback or verify the missing information from a bibliographic source.
- Keep the actual source of imported content. `origins` in a lookup result indicates individual field provenance. Goodreads may supply some fields while Open Library supplies others.
- Review imported descriptions and covers before publishing them. The user's permission for Goodreads applies to authorized use. Do not copy material from unrelated sources on that basis.
- For an existing book, fill missing fields or correct verified errors. Never automatically replace a reviewed summary, note, cover or other manual metadata.

### Book record fields

The server validator in `scripts/local_server.py` is the authority for field types and limits. The following table describes the current schema and editorial intent. A blank or omitted optional value is acceptable when reliable information cannot be found.

| Field | What to enter |
| --- | --- |
| `id` | Stable 32-character UUID hex, generated by the editor. Preserve IDs on existing records. |
| `title`, `author` | The work title and credited author. Keep them consistent across editions. Store translator separately. |
| `isbn` | Valid ISBN-13 for the selected edition. |
| `year` | Selected edition publication date, using YYYY, YYYY-MM or YYYY-MM-DD where verified. |
| `firstPublished` | Original publication year or date, if known. |
| `publisher`, `pages` | Publisher or imprint and positive integer page count for the selected ISBN. |
| `language`, `originalLanguage`, `translator` | Language of the listed edition, original language and translation credit where applicable. Use English language names. |
| `category` | One of `award`, `booktok`, or `other`. |
| `source`, `sourceUrl` | Human-readable primary recommendation and its HTTPS reference. |
| `additionalSources` | Array of additional objects with `label` and `url`. |
| `recognitions` | Array of objects with `name`, string `year`, `result` and `url`. |
| `summary`, `summarySource` | A synopsis and its attribution object with `label` and `url`. |
| `metadataSource` | Attribution object with `label` and `url` for verified edition facts. |
| `note` | Optional original editorial recommendation or context, separate from the synopsis. |
| `genres`, `themes`, `mood` | Arrays of readable, consistently named discovery labels. |
| `pace`, `form` | Single reading-pace and literary-form labels. |
| `editorPick` | Boolean indicating whether to feature the book in Editor picks. |
| `cover` | Local path to the correct edition's cover JPEG. |
| `addedAt` | Actual time the book entered the catalogue, in ISO 8601 format. Do not reset it on edit. |

Use verified HTTPS links and retain edition-specific URLs when possible. Avoid substituting page counts from a different ISBN or the matched HKPL edition. If the source lists a different format, investigate before assigning the data.

### Multiple recommendation sources

The same book can belong to several award lists or curated recommendations. For example, the existing record for *James* contains both of the following distinctions.

```json
{
  "source": "2024 Booker Prize shortlist",
  "sourceUrl": "https://thebookerprizes.com/the-booker-library/prize-years/2024",
  "additionalSources": [
    {
      "label": "2025 Pulitzer Prize for Fiction",
      "url": "https://www.pulitzer.org/winners/percival-everett"
    }
  ],
  "recognitions": [
    {
      "name": "Booker Prize",
      "year": "2024",
      "result": "Shortlist",
      "url": "https://thebookerprizes.com/the-booker-library/prize-years/2024"
    },
    {
      "name": "Pulitzer Prize for Fiction",
      "year": "2025",
      "result": "Winner",
      "url": "https://www.pulitzer.org/winners/percival-everett"
    }
  ]
}
```

This is a partial record to illustrate the format. Retain the other fields. Keep all relevant recognitions when updating an existing book. Use a consistent award name across years and the most specific applicable result for a recognition (for example, `Winner` rather than a second redundant `Shortlist` entry for the same prize and year).

For informal lists, use `source` and `additionalSources` without inventing an award recognition.

## 5. Review descriptions and curate discovery details

### Summary

Use the editor or batch script to fetch descriptions. Keep a suitable description and its `summarySource` when reuse is permitted. Leave the summary blank if the available descriptions are missing or unsuitable.

Create new editorial summaries only when explicitly requested. Keep them concise, grounded in verified sources and free of major spoilers. Attribute them as `{"label": "Editorial summary", "url": ""}` and keep the underlying source reference when useful.

### Editorial notes and featured picks

`note` can explain why a work belongs on the shelf, what to notice while reading or who might enjoy it. Keep it distinct from the summary.

AI is optional for curation, such as proposing a shortlist, suggesting tags or drafting a requested editorial note. Review those suggestions before saving them.

For featured picks, set `editorPick: true` selectively. A specific note is especially helpful here. Do not claim the user has read, enjoyed or personally recommended a title unless that is known. Preserve the user's existing notes.

### Tagging

Start with the vocabulary already used in `books.json` so filters and recommendations remain meaningful. Add an accurate new label when a new subject requires it.

| Dimension | Examples from the existing catalogue | Guidance |
| --- | --- | --- |
| Genre | Historical fiction, Contemporary fiction, Fiction in translation, Dystopian fiction | Use specific, recognizable categories. Broad Literary fiction alone has limited discovery value. |
| Theme | Family, Memory, Grief, Migration, Class, Environment, Resistance | Identify substantive recurring subjects. Usually a few strong themes suffice. |
| Mood | Contemplative, Unsettling, Wry, Intimate, Lyrical | Describe the reading experience, based on the work or credible descriptions. |
| Pace | Brisk, Measured, Unhurried | Use the current vocabulary unless there is a clear reason to extend it. |
| Form | Novel, Novella, Verse novel, Poetry, Linked stories, Memoir | Identify literary structure, independently of genre. |

These are editorial judgements. Avoid treating them as objectively measured properties. If unsure of the mood or pace, leave it open for review. Keep theme naming consistent, including capitalization and singular/plural forms. Translated works can use the existing `Fiction in translation` or `Nonfiction in translation` genre as appropriate, in addition to the language metadata.

## 6. Add or update records and covers

### Normal additions

Use **Start Local Editor.command** or run the local server:

```sh
.venv/bin/python -B scripts/local_server.py
```

Open [the local editor](http://127.0.0.1:8766/). Under Manage, choose Add book, or open an existing book and choose Edit.

1. Enter the ISBN and select Look up ISBN.
2. Verify the returned edition and fill recommendation details.
3. Open Description and discovery details. Review the summary, provenance, structured metadata, tags and any recognitions.
4. Complete the required cover step below. Use **Find cover options** to review the jackets and their pixel dimensions before choosing one.
5. Save the book. Use its detail page to check it appears correctly.
6. Use Check HKPL to obtain a local availability result if the library is reachable.

The editor creates the ID and addition timestamp and validates the submitted fields. Use Manage → Review metadata gaps to locate missing information.

### Required cover step for every new book

Find a clean jacket for the book, including during batch additions. Aim for at least 600 px wide after import. Start with the publisher’s edition page or press assets, then use **Find cover options** in the editor or run `scripts/fetch_covers.py` to check supported providers. Verify the jacket visually and use an image you can publish. When the available images are small, use the best verified jacket and record the gap and sources checked. Leave the cover empty if there is no usable image.

**Find cover options** shows usable jackets with their source and dimensions, including smaller images. Choose a jacket to preview it, use **Undo cover change** to restore the previous preview, or use **Save book** to keep the selection. You can also upload a file or import a direct HTTPS image URL.

When authorized, the search starts with verified Goodreads title and author matches. The preview labels same-work matches, which can show a different edition. Goodreads, Hachette UK, Penguin Random House, Open Library and Google Books also supply ISBN-based results. Hachette UK uses the image from the verified edition page. Google Books uses the cover thumbnail from its Dynamic Links service and requires no API key. The editor shows the dimensions of the JPEG that would actually be saved, after fitting it within 800 × 1200 pixels. Review the options for photographed books and promotional graphics. Automatic searches from the command line or batch tools still favor Goodreads jackets at least 600 pixels wide. When comparing with an existing image, the command-line search requires each dimension to improve by at least 5% and pixel area to increase by at least 25%.

### Fetch a cover from the terminal

From the repository root, pass the edition’s ISBN to the same search the editor uses. Omit `--output` to see the source and dimensions without saving an image.

```sh
.venv/bin/python scripts/fetch_covers.py 9780525561132
.venv/bin/python scripts/fetch_covers.py 9780525561132 --output /tmp/glory-cover.jpg
```

The script compares with the current JPEG if that ISBN already appears in `books.json`. A new ISBN starts without a comparison image. Use `--current path/to/cover.jpg` to compare with another file. When a better cover is found, `--output` writes to a new path for review and import into the editor. Keep the current cover if the search finds no improvement. The script returns `0` for a match, `1` for no improvement and `2` for an error.

### Batch additions

Once suitable print ISBNs have been identified, fetch metadata and descriptions for the batch. Pass ISBNs as arguments or use a UTF-8 text file with one ISBN per line.

```sh
.venv/bin/python scripts/fetch_metadata.py 9780525561132 9780140328721
.venv/bin/python scripts/fetch_metadata.py --file /tmp/isbns.txt > /tmp/hkpl-metadata.json
```

The report contains one lookup per distinct valid ISBN, with the original provider metadata and field attribution. A `found` entry can still have gaps, including a missing summary. Entries marked `invalid_isbn`, `not_found` or `unavailable` need follow-up. The command returns status 1 if any lookup is unresolved and still prints the full report. Review the report, match candidates against the catalogue and merge useful fields into the appropriate records.

For larger curated lists, maintainers may update the JSON directly or use the existing Python helpers. Preserve the existing object structure, IDs, catalogue ordering and all unrelated fields. Prefer appending new records and merging additions into existing records. Use `uuid.uuid4().hex` for new IDs and `catalogue.now()` for addition timestamps. Use `catalogue.write_json()` for atomic JSON writes. Re-read the catalogue if other edits may have happened during research.

Validate new candidates with `local_server.validated_book(data, books)` using an empty ID and cover for a new record. The validator treats arbitrary incoming cover paths as invalid because the editor uses `coverUpload` to create managed files. For programmatic imports, prepare the cover via `local_server.prepare_cover()` after validation, or use the editor. Do not save a path until its image exists.

Complete the required cover step for each addition. Frontend browsing expects bundled local JPEGs. The editor accepts source images up to 8 MB, scales them to fit within 800 × 1200 pixels without upscaling and converts them to JPEG. The server accepts managed JPEGs up to 2 MB. Managed names are `covers/<book-id>-<first-16-hex-characters-of-sha256>.jpg`.

Keep lookup and image work incremental, so a failed fetch cannot invalidate the whole batch.

## 7. Integrate collections into discovery

There is no separate collection JSON or database currently. Collections are derived in `assets/app.js` from the book metadata, with additional explicit definitions.

| Collection type | Current mechanism |
| --- | --- |
| Award by name | Automatically generated in `collections()` from structured `recognitions`. |
| Award for a specific year | Filter Browse by award and award year. Add an explicit collection in `collections()` if it deserves its own editorial tile. |
| Thematic or genre shelf | Use the existing rules in `interestDefinitions`. Books join automatically when their tags match. |
| New named thematic collection | Add a definition with stable `id`, `name`, `description` and membership `match` predicate. |
| Handpicked list | Define a collection with membership based on stable book IDs when the selection is explicitly curated. |
| Editor picks | Set `editorPick` on selected records. |
| Hero feature | Change the selection in `heroBooks()` if the user requests a new featured collection. |
| Personal bookmarks | Stored per browser in Saved. Do not use them as public curated content. |

Before adding a new collection definition, check whether an existing award, genre or theme filter already expresses the same selection. Most new books join relevant collections through metadata alone.

Use a short, human-readable title and a description explaining the common thread. Avoid duplicate shelves with nearly identical members. Ensure every book is legitimately relevant. A themed collection can include both popular and less obvious titles when the connection is meaningful.

The following uses the existing collection object convention. The membership rule is illustrative.

```js
{
  id: 'family-and-memory',
  name: 'Family and memory',
  description: 'Stories about how family histories shape the present.',
  match: book => arrayOf(book.themes).includes('Family') &&
    arrayOf(book.themes).includes('Memory'),
}
```

Existing collection links use `collectionRoute(id)`, which opens Browse with All books and the chosen collection filter. Award filters should use structured recognition records, so selecting a prize and a year applies to the same recognition.

Discover previews up to six books per shelf and six thematic tabs. If a new theme should be featured there, consider its position in `interestDefinitions`. The full collection remains accessible from Collections. Review the preview, ordering, collection count and View all destination together. Keep hero and shelf presentation compact so readers can see covers early.

The related-book ranking uses themes, genres, author, award and availability. Improving the accuracy and specificity of metadata is usually the best way to improve these recommendations.

## 8. Verify library matching and availability

The availability checker first searches for the exact ISBN and then tries a title and author match. It records one matched print edition per book. It may find a different ISBN from the curated edition. Keep the curated edition metadata separate from the library record, and link readers to the actual matched HKPL record for borrowing or reservation.

| Status | Meaning |
| --- | --- |
| `available` | A matching print record with copies available at the last successful check. |
| `unavailable` | A matching print record with no copies available at the last successful check. |
| `missing` | A successful search found no matching print record. |
| No successful status | Unchecked or check failed before a successful result. |

At HKPL includes both available and unavailable books. All also includes unmatched and unchecked books. Branch filters use locations with available copies. When checking a specific branch, do not use the citywide count as the branch count.

Use the detail page's Check HKPL action for individual additions. For batches, use the following command.

```sh
.venv/bin/python -B scripts/refresh.py --changed-only
```

This refreshes new, changed and previously failed entries; it may retry more than the new additions. When HKPL is under maintenance, use the saved snapshot and defer live checks. A network error, maintenance response or failed parse does not mean the library has no matching book.

Never fabricate holdings, matched ISBNs, call numbers, URLs or check timestamps. Preserve previous successful results when a refresh fails, and keep `lastAttemptFailed` and `checkedAt` consistent. If title, author or ISBN changes, do not reuse availability unless the saved identity matches. `availability.json` is generated data. The published snapshot is managed on the `hkpl-data` branch.

## 9. Validate and hand off

Run the following commands from the repository root.

```sh
node --test tests/*.test.cjs
.venv/bin/python -B -m unittest discover -s tests -p 'test_*.py'
git diff --check
git status --short
```

For a quick offline catalogue check, the following validates saved records, IDs, ISBNs and managed cover references without writing or calling external services.

```sh
.venv/bin/python -B - <<'PY'
import re
import sys
from pathlib import Path

sys.path.insert(0, "scripts")
from catalogue import BOOKS, read_json
from local_server import validated_book, cover_file
from isbn_metadata import canonical_isbn

books = read_json(BOOKS)
ids = set()
isbns = set()
for book in books:
    title = book["title"]
    book_id = book["id"]
    assert re.fullmatch(r"[a-f0-9]{32}", book_id), title
    assert book_id not in ids, f"Duplicate ID: {title}"
    ids.add(book_id)
    isbn = book.get("isbn")
    if isbn:
        assert canonical_isbn(isbn) == isbn, title
        assert isbn not in isbns, f"Duplicate ISBN: {title}"
        isbns.add(isbn)
    validated_book(book, books)
    if book.get("cover"):
        path = cover_file(book["cover"])
        assert path and path.is_file(), f"Missing cover: {title}"
print(f"Validated {len(books)} books.")
PY
```

Also flag any duplicate works that have different ISBNs and review actual metadata sources. Validation checks structure, not factual accuracy.

Preview the changed books and collections on the local site. Verify the relevant items below.

- Newly added books appear under All even before a successful HKPL check.
- Each new cover matches the selected ISBN, and any unresolved high-resolution cover gaps are recorded.
- Covers, summaries, editor notes and source links are correct on the book detail pages.
- Award and theme filters include the intended titles. View all links and shared URLs open the corresponding selection.
- No unrelated edits, duplicate book records, inaccurate prize results or broken cover paths have been introduced.
- Any live HKPL lookup failures leave prior results intact.

Summarize the work to the user, including titles added, existing entries enriched, new collections or featured shelves, and any remaining metadata gaps or availability checks. Distinguish verified results from unverified or stale information.

For deployment, keep curated content on `main`. The Pages workflow refreshes the snapshot and publishes when relevant files are pushed. Do not include the ignored local authorization marker or replace published availability data manually. Follow the user's requested Git and publication scope.
