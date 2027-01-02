import io
import json
import os
import sys
import unittest
from contextlib import redirect_stdout
from tempfile import TemporaryDirectory
from pathlib import Path
from unittest.mock import ANY, Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import goodreads_metadata
import isbn_metadata
import local_server
import catalogue
from fetch_covers import CoverResult
import fetch_metadata


class MetadataTests(unittest.TestCase):
    def setUp(self):
        self.environment = patch.dict(os.environ, {"HKPL_GOODREADS_AUTHORIZED": "0"})
        self.environment.start()
        self.addCleanup(self.environment.stop)

    def test_default_never_calls_goodreads(self):
        with patch.object(goodreads_metadata.GoodreadsProvider, "lookup") as gr, \
             patch.object(isbn_metadata.OpenLibraryProvider, "lookup", return_value={"summary": "OL"}):
            result = isbn_metadata.lookup_isbn("9780140328721")
        gr.assert_not_called()
        self.assertEqual(result["provider"], "Open Library")
        with patch.object(goodreads_metadata, "build_opener") as network:
            with self.assertRaises(ValueError):
                goodreads_metadata.GoodreadsProvider().lookup("9780140328721")
            with self.assertRaises(ValueError):
                goodreads_metadata.goodreads_cover("https://example.org/cover.jpg")
            network.assert_not_called()

    def test_work_cover_verifies_the_main_book_title_and_author(self):
        title = "The Great Dune Trilogy"
        url = "https://images.gr-assets.com/books/123i/456.jpg"
        state = {
            "ROOT_QUERY": {"getBookByLegacyId({})": {"__ref": "Book:1"}},
            "Book:1": {"legacyId": 1, "title": title, "imageUrl": url,
                       "primaryContributorEdge": {"node": {"__ref": "Contributor:1"}}},
            "Contributor:1": {"name": "Frank Herbert"},
        }
        html = '<script id="__NEXT_DATA__">' + json.dumps({
            "props": {"pageProps": {"apolloState": state}},
        }) + "</script>"
        self.assertEqual(goodreads_metadata._book_page_cover(
            html, "1", title + ": Dune, Dune Messiah, Children of Dune", "Frank Herbert"), url)
        self.assertIsNone(goodreads_metadata._book_page_cover(
            html, "1", "The Second Great Dune Trilogy", "Frank Herbert"))
        self.assertIsNone(goodreads_metadata._book_page_cover(html, "1", title, "Brian Herbert"))

    def test_local_goodreads_authorization_and_environment_override(self):
        with TemporaryDirectory() as directory, \
             patch.object(goodreads_metadata, "AUTHORIZATION_FILE", Path(directory) / ".hkpl-goodreads-authorized"):
            os.environ.pop("HKPL_GOODREADS_AUTHORIZED", None)
            self.assertFalse(goodreads_metadata.authorized())
            goodreads_metadata.AUTHORIZATION_FILE.touch()
            self.assertTrue(goodreads_metadata.authorized())
            with patch.object(goodreads_metadata.GoodreadsProvider, "lookup", return_value={"summary": "GR"}) as gr, \
                 patch.object(isbn_metadata.OpenLibraryProvider, "lookup", return_value={"summary": "OL"}):
                self.assertEqual(isbn_metadata.lookup_isbn("9780140328721")["metadata"]["summary"], "GR")
                gr.assert_called_once()
            os.environ["HKPL_GOODREADS_AUTHORIZED"] = "0"
            self.assertFalse(goodreads_metadata.authorized())
            goodreads_metadata.AUTHORIZATION_FILE.unlink()
            os.environ["HKPL_GOODREADS_AUTHORIZED"] = "1"
            self.assertTrue(goodreads_metadata.authorized())

    def test_authorized_goodreads_summary_wins_and_missing_fields_fill(self):
        source = {"label": "Goodreads", "url": "https://www.goodreads.com/book/show/1"}
        with patch.dict(os.environ, {"HKPL_GOODREADS_AUTHORIZED": "1"}), \
             patch.object(goodreads_metadata.GoodreadsProvider, "lookup",
                          return_value={"summary": "GR", "summarySource": source, "title": "Manual edition"}), \
             patch.object(isbn_metadata.OpenLibraryProvider, "lookup",
                          return_value={"summary": "OL", "summarySource": {"label": "Open Library"},
                                        "title": "Other", "pages": 123}):
            result = isbn_metadata.lookup_isbn("9780140328721")
        self.assertEqual(result["provider"], "Goodreads")
        self.assertEqual(result["metadata"]["summary"], "GR")
        self.assertEqual(result["metadata"]["summarySource"], source)
        self.assertEqual(result["metadata"]["pages"], 123)
        self.assertEqual(result["metadata"]["title"], "Manual edition")
        self.assertEqual(result["origins"]["pages"]["label"], "Open Library")
        self.assertEqual(result["origins"]["summary"], source)

    def test_missing_or_failed_goodreads_summary_falls_back(self):
        for value in ({"title": "Book"}, {"title": "Book", "summary": ""}, ValueError("unavailable")):
            with self.subTest(value=value), patch.dict(os.environ, {"HKPL_GOODREADS_AUTHORIZED": "1"}), \
                 patch.object(goodreads_metadata.GoodreadsProvider, "lookup") as gr, \
                 patch.object(isbn_metadata.OpenLibraryProvider, "lookup",
                              return_value={"summary": "OL", "summarySource": {"label": "Open Library"}}):
                if isinstance(value, Exception):
                    gr.side_effect = value
                else:
                    gr.return_value = value
                result = isbn_metadata.lookup_isbn("9780140328721")
                self.assertEqual(result["metadata"]["summary"], "OL")
                self.assertEqual(result["metadata"]["summarySource"]["label"], "Open Library")

    def test_open_library_edition_and_work_description_provenance(self):
        edition = {"key": "/books/OL1M", "title": "Title", "works": [{"key": "/works/OL2W"}],
                   "number_of_pages": 123, "publishers": ["Publisher"],
                   "languages": [{"key": "/languages/eng"}], "isbn_13": ["9780140328721"]}
        work = {"description": {"value": "<p>Work description</p><script>bad()</script>"}}
        def response(path, window):
            return edition if path.startswith("/isbn/") else work
        with patch.object(isbn_metadata, "open_library_json", side_effect=response):
            result = isbn_metadata.OpenLibraryProvider().lookup("9780140328721")
        self.assertEqual(result["summary"], "Work description")
        self.assertEqual(result["summarySource"]["url"], "https://openlibrary.org/works/OL2W")
        self.assertEqual(result["metadataSource"]["url"], "https://openlibrary.org/books/OL1M")
        self.assertEqual((result["pages"], result["publisher"], result["language"]), (123, "Publisher", "English"))

    def test_batch_metadata_reports_partial_results_and_keeps_description_provenance(self):
        source = {"label": "Open Library", "url": "https://openlibrary.org/works/OL2W"}
        found = {"provider": "Open Library", "metadata": {"summary": "Description", "summarySource": source},
                 "origins": {"summary": source}}
        without_summary = {"provider": "Open Library", "metadata": {"title": "Book"}, "origins": {}}
        output = io.StringIO()
        with TemporaryDirectory() as directory:
            path = Path(directory) / "isbns.txt"
            path.write_text("\n0-14-032872-6\n9780525561132\ninvalid\n9780141439518\n9780140449136\n",
                            encoding="utf-8")
            with patch.object(fetch_metadata, "lookup_isbn",
                              side_effect=[found, OSError("provider offline"), None, without_summary]) as lookup, \
                 redirect_stdout(output):
                status = fetch_metadata.main(["9780140328721", "--file", str(path)])
        self.assertEqual(status, 1)
        self.assertEqual([call.args[0] for call in lookup.call_args_list],
                         ["9780140328721", "9780525561132", "9780141439518", "9780140449136"])
        report = json.loads(output.getvalue())
        self.assertEqual([row["status"] for row in report],
                         ["found", "unavailable", "invalid_isbn", "not_found", "found"])
        self.assertEqual(report[0]["origins"]["summary"], source)
        self.assertEqual(report[0]["metadata"]["summary"], "Description")
        self.assertNotIn("summary", report[-1]["metadata"])

    def test_cover_search_returns_preview_and_validates_inputs(self):
        handler = object.__new__(local_server.Handler)
        handler.send_json = Mock()
        result = CoverResult(b"preview", 600, 900, "Publisher", "https://example.org/cover.jpg")
        with patch.object(local_server, "find_better_cover", return_value=result) as search:
            handler.search_covers("isbn=0-14-032872-6&width=300&height=450")
            search.assert_called_once_with("9780140328721", current_size=(300, 450))
            handler.send_json.assert_called_once_with(200, {"cover": {
                "image": "cHJldmlldw==", "width": 600, "height": 900, "source": "Publisher",
            }})
            search.reset_mock()
            for query in ("isbn=invalid&width=300&height=450", "isbn=9780140328721&width=0&height=450"):
                handler.search_covers(query)
                self.assertEqual(handler.send_json.call_args.args[0], 400)
            search.assert_not_called()
            search.return_value = None
            handler.search_covers("isbn=9780140328721&width=0&height=0")
            handler.send_json.assert_called_with(200, {"cover": None})

    def test_cover_search_options_return_smaller_covers_for_review(self):
        handler = object.__new__(local_server.Handler)
        handler.send_json = Mock()
        result = CoverResult(b"preview", 200, 300, "Goodreads", "https://example.org/cover.jpg")
        with patch.object(local_server, "find_cover_options", return_value=[result]) as search:
            handler.search_covers("isbn=9780140328721&width=314&height=500&title=Book&author=Author&options=1")
        search.assert_called_once_with("9780140328721", title="Book", author="Author")
        handler.send_json.assert_called_once_with(200, {"covers": [{
            "image": "cHJldmlldw==", "width": 200, "height": 300, "source": "Goodreads",
        }]})

    def test_edit_preserves_existing_fields_and_manual_metadata(self):
        original = {"id": "a" * 32, "title": "Book", "author": "Author", "category": "other",
                    "summary": "Manual", "summarySource": {"label": "Goodreads", "url": "https://example.org"},
                    "pages": 123, "themes": ["Family"], "mood": ["Quiet"], "editorPick": True,
                    "recognitions": [{"name": "Prize", "year": "2024", "result": "Winner", "url": ""}],
                    "addedAt": "2020-01-01T00:00:00+00:00", "futureField": {"keep": True}}
        updated = local_server.validated_book({"id": original["id"], "title": "New title"}, [original])
        for key in original.keys() - {"title"}:
            self.assertEqual(updated[key], original[key], key)
        self.assertEqual(updated["title"], "New title")
        self.assertEqual(original["title"], "Book")

    def test_new_book_and_metadata_validation(self):
        data = {"title": "Book", "author": "Author", "category": "other", "pages": 15,
                "summary": "Description", "summarySource": {"label": "Goodreads", "url": "https://example.org"},
                "themes": ["Family", "family"], "mood": ["Quiet"], "editorPick": True,
                "recognitions": [{"name": "Prize", "year": "2024", "result": "Winner", "url": ""}]}
        book = local_server.validated_book(data, [])
        self.assertTrue(book["addedAt"])
        self.assertEqual(book["themes"], ["Family"])
        self.assertTrue(book["editorPick"])
        for invalid in ({"pages": -1}, {"pages": True}, {"themes": "Family"},
                        {"summarySource": {"label": "Source", "url": "javascript:bad"}},
                        {"recognitions": [{"name": "Prize", "year": "bad"}]}, {"editorPick": "yes"}):
            with self.subTest(invalid=invalid), self.assertRaises(local_server.FormError):
                local_server.validated_book({**data, **invalid}, [])

    def test_availability_merge_preserves_newer_success_and_failed_attempt(self):
        book = {"id": "a", "title": "Book", "author": "Author", "isbn": "123"}
        identity = catalogue.identity(book)
        local = {"identity": identity, "checkedAt": "2025-03-01T00:00:00Z", "status": "available",
                 "lastAttemptFailed": False}
        saved = {"updatedAt": "2025-03-01T00:00:00Z", "books": {"a": local}}
        old = {"identity": identity, "checkedAt": "2025-02-01T00:00:00Z", "status": "missing"}
        remote = {"updatedAt": "2025-02-01T00:00:00Z", "books": {"a": old}}
        merged = catalogue.merge_published_availability([book], saved, remote)
        self.assertEqual(merged["books"]["a"], local)
        self.assertEqual(merged["updatedAt"], saved["updatedAt"])
        remote = {"updatedAt": "2025-04-01T00:00:00Z",
                  "books": {"a": {"identity": identity, "lastAttemptFailed": True}}}
        merged = catalogue.merge_published_availability([book], saved, remote)
        self.assertEqual(merged["books"]["a"]["status"], "available")
        self.assertTrue(merged["books"]["a"]["lastAttemptFailed"])
        remote["books"]["a"]["identity"] = ["different", "edition", ""]
        self.assertEqual(catalogue.merge_published_availability([book], saved, remote), saved)

    def test_original_language_and_translator_preserved(self):
        book = local_server.validated_book({"title": "Book", "author": "Author", "category": "other",
                                            "originalLanguage": "French", "translator": "Translator"}, [])
        edited = local_server.validated_book({"id": book["id"], "title": "New"}, [book])
        self.assertEqual((edited["originalLanguage"], edited["translator"]), ("French", "Translator"))


class AvailabilityBatchTests(unittest.TestCase):
    def test_batch_saves_incrementally_and_preserves_current_results(self):
        books = [
            {"id": "1", "title": "First", "author": "Author"},
            {"id": "2", "title": "Second", "author": "Author"},
            {"id": "3", "title": "Third", "author": "Author"},
        ]
        with TemporaryDirectory() as directory:
            books_file = Path(directory) / "books.json"
            availability_file = Path(directory) / "availability.json"
            catalogue.write_json(books_file, books)
            catalogue.write_json(availability_file, {"books": {}, "updatedAt": None})

            def lookup(session, book):
                if book["id"] == "1":
                    return {"status": "missing"}
                saved = catalogue.read_json(availability_file)
                self.assertEqual(saved["books"]["1"]["status"], "missing")
                if book["id"] == "2":
                    # A Pages sync can supply a newer result while this lookup is running.
                    saved["books"]["2"] = {"identity": catalogue.identity(book), "status": "available",
                                           "count": 3, "checkedAt": "2027-01-01T12:00:00+00:00"}
                    catalogue.write_json(availability_file, saved)
                    raise ValueError("HKPL unavailable")
                edited = [*books[:2], {**book, "title": "Updated third book"}]
                catalogue.write_json(books_file, edited)
                return {"status": "missing"}

            with patch.multiple(local_server, BOOKS=books_file, AVAILABILITY=availability_file), \
                 patch.object(local_server, "Thread") as worker, \
                 patch.object(local_server, "make_session"), patch.object(local_server, "sleep"), \
                 patch.object(catalogue, "lookup_book", side_effect=lookup) as checker:
                batch = local_server.AvailabilityBatch()
                self.assertEqual(batch.start(), batch.start())
                worker.assert_called_once()
                task = worker.call_args.kwargs
                task["target"](*task["args"])

            checker.assert_called_with(ANY, books[2])
            self.assertEqual(checker.call_count, 3)
            self.assertEqual(batch.progress(), {"phase": "finished", "total": 3,
                                               "succeeded": 1, "failed": 1, "skipped": 1})
            saved = catalogue.read_json(availability_file)
            self.assertTrue(saved["updatedAt"])
            self.assertEqual(saved["books"]["2"]["count"], 3)
            self.assertTrue(saved["books"]["2"]["lastAttemptFailed"])
            self.assertNotIn("3", saved["books"])


if __name__ == "__main__":
    unittest.main()
