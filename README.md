# HKPL Reading Room

[Open the reading room](https://jonnlo.github.io/hkpl/). This independent reading list pairs a curated catalogue with the latest recorded print holdings from Hong Kong Public Libraries (HKPL). The public site reads local JSON and cover images. It does not query book providers or the library as you browse.

## Find a book

- **Discover** features books available to borrow, themed shelves, editor picks, prize lists and rotating recommendations. **View all** opens the shelf in Browse.
- **Browse** starts with **At HKPL**, which includes matched editions even when all copies are out. **Available** requires a copy at the last successful check. **All** also includes books without a match or a successful check. The detailed filters separate these cases.
- Search by title, author, ISBN, genre or theme. Select several options within a filter to include any of them. Different filters work together. Branch filters use available copies at the selected branches. Switch between covers, a compact grid and a list with call numbers.
- **Collections** groups titles by interest and recognition. A prize for an author, such as the Nobel Prize in Literature, is identified by the laureate result. A single book can appear on multiple lists.
- Open a book for its summary, editorial note, edition details, branch breakdown and related reading. Share the address of a book or a filtered shelf. Browser Back returns to your previous view.
- **Saved** keeps your bookmarks, recent books and preferred branches in this browser's local storage. They stay on this device and browser profile. Clearing site data clears those choices. A shared URL does not transfer your saved list.

## Add and edit books locally

For future agents and maintainers, see the [book curation workflow](docs/curation-workflow.md) for researching books, enriching metadata, adding collections and verifying changes.

On macOS, open **Start Local Editor.command**. The first launch installs the dependencies in a virtual environment and opens [127.0.0.1:8766](http://127.0.0.1:8766/). Restart the Python server after updating the editor so it understands the new fields.

To start from a terminal with Python 3.9 or newer, run these commands from the repository root.

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python scripts/local_server.py
```

1. Open **Manage** and choose **Add book**, or open a book and choose **Edit**. Enter an ISBN-10 or ISBN-13 and select **Look up ISBN**. You can also enter details manually. Lookup fills empty fields and leaves existing text and covers alone.
2. Review the edition and recommendation. The primary source and additional sources identify the lists or people who recommended it. Enter genres separated by commas.
3. Use **Manage → Review metadata gaps** to find incomplete entries. Open **Description and discovery details** to review the summary, its source, publication data, themes, mood, pace, form and recognition. Each recognition has its own name, year, result and optional link. The summary describes the book. **Why I picked it** is a separate editorial note. Select **Editor pick** to feature the book on Discover.
4. Select **Find better cover** to look for a higher-resolution image for the ISBN. Review the preview and its dimensions. Choose **Undo cover change** to restore the previous preview, or upload or import a verified publisher image. For new books, complete the [required cover step](docs/curation-workflow.md#required-cover-step-for-every-new-book).
5. Choose **Save book** to write the reviewed entry to `books.json`. Covers are resized and saved as versioned JPEGs in `covers/`. Open the book and choose **Check HKPL** for an immediate local check.
6. Review your changes before publishing. Pushing `books.json` and cover changes to `main` triggers the Pages workflow. Saving locally does not publish a book.

For terminal use, run `.venv/bin/python scripts/fetch_covers.py ISBN`. Add `--output /path/to/new-cover.jpg` to export a JPEG for review and import. The same command accepts catalogue ISBNs and ISBNs for books you are adding. See the [cover-fetching workflow](docs/curation-workflow.md#fetch-a-cover-from-the-terminal).

### Metadata and provenance

The editor and batch lookup fetch existing descriptions and edition metadata. They try Goodreads first when authorized, then fill missing fields from Open Library. Open Library checks the edition description first, then the work description. Provider responses are cached in memory in 15-minute windows. Goodreads links work independently of lookup. Operators with permission for automated access and reuse can enable Goodreads persistently by creating the ignored file `.hkpl-goodreads-authorized` in the repository root. Without that file, lookup defaults to Open Library. The environment variable `HKPL_GOODREADS_AUTHORIZED` overrides the local file. Set it to `1` to enable Goodreads or `0` to disable it for that process. Review your permissions before importing or publishing descriptions and images. [Goodreads terms](https://www.goodreads.com/about/terms)

Use a suitable provider description with attribution where available. Books can be saved with a blank summary. AI is optional for curation tasks such as suggesting shelves, tags or featured picks.

For a batch of ISBNs, run `.venv/bin/python scripts/fetch_metadata.py --file /path/to/isbns.txt`. The script writes JSON to standard output for review. See the [batch workflow](docs/curation-workflow.md#batch-additions) for the input format and lookup results.

The initial 65 entries have original short editorial summaries. `summarySource` identifies the description separately from the edition reference in `metadataSource`. Page counts come from edition listings and can differ from the matched HKPL print copy. Language describes the listed edition. The original-language filter distinguishes translated works, which also have translator credits. Themes, moods and pace are editorial judgements. `addedAt` uses the first Git commit containing each existing book ID. New entries use the local server's save time.

## Refresh availability

The checker looks up an exact ISBN first and can fall back to a title and author match. It tracks one print edition per book. When the ISBN differs, the book page identifies the matched edition. Always follow the catalogue link to confirm current holdings and reservations.

- **Manage → Check all books** starts a local check for the entire catalogue. The menu shows progress, and the editor saves each result to `availability.json` as it comes in. Keep the local server running while the check finishes.
- **Test HKPL access** checks three known titles for print matches and branch counts from a GitHub-hosted runner.
- **Refresh HKPL reading list** runs daily at about **5:23 a.m. Hong Kong time**, on relevant pushes and through **Run workflow**. Daily and manual runs check every title. A failed check preserves the previous result only when title, author and ISBN still match. A failed recheck or an age over 36 hours marks the last known result. A book without a prior successful check remains unchecked.
- The workflow stores its snapshot on `hkpl-data` and saves an `hkpl-static-site` artifact. Keep `books.json` on `main`. Local changes to `availability.json` are for preview.
- On startup the local editor syncs the published snapshot for matching editions. Use **Manage → Sync from Pages** to repeat that sync. If the site is unreachable, the local results remain available.
- For a local batch check, run `.venv/bin/python scripts/refresh.py`. Add `--changed-only` to check additions, edition changes and previous failures.

## Test and preview

Run the offline checks from the repository root with Node.js and the Python environment above.

```sh
node --test tests/*.test.cjs
.venv/bin/python -m unittest discover -s tests -p 'test_*.py'
```

The refresh workflow stages `index.html`, `assets/app.js`, `assets/site.css`, the two JSON files and local covers. The editor scripts, its stylesheet and the Python service stay local. Keep GitHub Pages set to **Settings → Pages → GitHub Actions**. See [GitHub Pages publishing settings](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).

To preview a downloaded artifact, run `python3 -m http.server 8000 --bind 127.0.0.1` inside the extracted directory and visit [localhost:8000](http://localhost:8000/).

The ISBN provider code builds on [jon’s books](https://github.com/jonnlo/jons-books). The catalogue parser and holdings views build on the local HKPL checker.
