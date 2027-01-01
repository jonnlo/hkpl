import os
import sys
import unittest
from tempfile import TemporaryDirectory
from pathlib import Path
from unittest.mock import Mock, patch

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import goodreads_metadata
import isbn_metadata
import local_server
import catalogue
from fetch_covers import CoverResult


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


if __name__ == "__main__":
    unittest.main()
