# HKPL Reading List

A read-only catalogue of your picks with the latest checked Hong Kong Public Libraries print availability. Browse all picks or show available copies, then filter by library branch, recommendation source, or genre. Search by title, author, ISBN, or genre.

[Open the live HKPL Reading List](https://jonnlo.github.io/hkpl/).

## Add and edit books

On macOS, open **Start Local Editor.command**. The first launch installs the two Python dependencies in a local virtual environment. It opens the editor on [127.0.0.1:8766](http://127.0.0.1:8766/).

To start it from the terminal with Python 3.9 or newer:

```sh
python3 -m venv .venv
.venv/bin/python -m pip install -r requirements.txt
.venv/bin/python scripts/local_server.py
```

1. Select **Add book**. Enter an ISBN and select **Look up ISBN**, or enter the details manually.
2. Review the edition and choose a recommendation category. Enter the award name, year and result, or a BookTok creator or list as the source. Use **Additional recommendation sources** to show the same book under several prize lists. You can also add a link and a short note in your own words.
3. Add optional genres separated by commas, such as `Literary fiction, Historical fiction`. Keep genre names consistent so readers can browse across recommendation sources.
4. Select **Save book**. This writes the entry to `books.json` and saves the cover, if present, in `covers/`. Select **Check HKPL** on its card to check availability immediately on your Mac.
5. Commit and push `books.json` and any changes in `covers/` to `main` to update the hosted catalogue. The Actions workflow checks new and changed books on pushes.

The ISBN lookup validates ISBN-10 and ISBN-13 and tries Open Library first. If it cannot supply metadata, the local editor tries the existing unofficial Goodreads lookup and verifies the edition ISBN. Goodreads can change or restrict the endpoint and its [terms](https://www.goodreads.com/about/terms) exclude automated extraction from the standard license. The manual entry fields and Goodreads book links work independently of lookup.

ISBN lookup previews the edition cover when available. You can replace it with a file or import an HTTPS image link. If the image host blocks imports, use a file instead. Saving the book writes a resized JPEG and stores its relative path in `cover`, for example `covers/<book-id>-<version>.jpg`. Genres are stored as an array of strings, for example `"genres": ["Literary fiction", "Historical fiction"]`. Both fields are optional.

The editor uses the existing ISBN provider code from [jon’s books](https://github.com/jonnlo/jons-books), and the catalogue parser and availability views build on the local HKPL checker.

## Refresh availability

- **Test HKPL access** checks three known titles for print matches and branch counts from a GitHub-hosted runner.
- **Refresh HKPL reading list** runs daily at about **5:23 a.m. Hong Kong time**, on changes to the catalogue or application, and via **Run workflow**. The daily and manual runs check every title. A failed check preserves the last successful result for the same edition. Previously available titles remain in the availability view, which is labelled **Available at last check** if any of those results are older than 36 hours or a recheck failed. A warning and last-known badges distinguish these results from fresh checks, including their saved branch holdings and previous check time.
- The refresh workflow stores its snapshot on `hkpl-data` and saves an `hkpl-static-site` artifact. Keep `books.json` on `main`. Local changes to `availability.json` are for preview.
- Opening or reloading the local editor syncs availability for matching book editions from the deployed GitHub Pages site. Local additions and edition edits keep their own checks. If Pages is unreachable, the editor shows the saved local results.
- For a manual local batch check, run `.venv/bin/python scripts/refresh.py`. With `--changed-only`, it checks additions, edits and prior failures.

The checker looks up the exact ISBN first and tries matching the title and author if the ISBN has no print match. It shows one print edition per book. The record link opens HKPL for current holdings and reservations.

## Static hosting

This repository contains the local editor, book catalogue, and GitHub Pages build. The refresh workflow stages the public files and deploys them through GitHub Actions. Pages uses **Settings → Pages → GitHub Actions** as its publishing source. See [GitHub Pages publishing settings](https://docs.github.com/en/pages/getting-started-with-github-pages/configuring-a-publishing-source-for-your-github-pages-site).

The hosted site requires only HTML, CSS, JavaScript, the two JSON files, and any cover images. To preview a downloaded artifact, run `python3 -m http.server 8000 --bind 127.0.0.1` inside the extracted directory and visit [localhost:8000](http://localhost:8000/).
