import io
import json
import os
import sys
import unittest
from contextlib import redirect_stderr, redirect_stdout
from pathlib import Path
from tempfile import TemporaryDirectory
from unittest.mock import patch
from urllib.request import Request

from PIL import Image, ImageDraw

sys.path.insert(0, str(Path(__file__).resolve().parents[1] / "scripts"))
import fetch_covers as covers

ISBN = "9780140328721"


def artwork(width, height):
    image = Image.new("RGB", (width, height), "navy")
    draw = ImageDraw.Draw(image)
    for y in range(0, height, 8):
        draw.rectangle((0, y, width, y + 3), fill=(y % 256, 150, 40))
    buffer = io.BytesIO()
    image.save(buffer, "PNG")
    return buffer.getvalue()


class CoverTests(unittest.TestCase):
    def setUp(self):
        env = patch.dict(os.environ, {"HKPL_GOODREADS_AUTHORIZED": "0"})
        env.start()
        self.addCleanup(env.stop)

    def test_normalization_and_dimensions(self):
        data = artwork(1600, 2400)
        self.assertEqual(covers.cover_dimensions(data), (1600, 2400))
        image, width, height = covers.normalize_cover(data)
        self.assertEqual((width, height), (800, 1200))
        self.assertEqual(covers.cover_dimensions(image), (800, 1200))
        self.assertLessEqual(len(image), covers.MAX_JPEG_BYTES)
        with Image.open(io.BytesIO(image)) as decoded:
            self.assertEqual(decoded.format, "JPEG")
        small = covers.normalize_cover(artwork(200, 300))
        self.assertEqual(small[1:], (200, 300))

    def test_placeholders_and_invalid_images(self):
        plain = io.BytesIO()
        Image.new("RGB", (400, 600), "white").save(plain, "JPEG")
        for data in (b"", b"not an image", plain.getvalue(), artwork(20, 30), artwork(500, 100)):
            self.assertIsNone(covers.normalize_cover(data))
        self.assertEqual(covers.cover_dimensions(b"invalid"), (0, 0))

    def test_comparison_after_normalization(self):
        self.assertFalse(covers.materially_better((800, 1200), (900, 1300)))
        self.assertFalse(covers.materially_better((800, 1200), (750, 1100)))
        self.assertFalse(covers.materially_better((800, 1200), (800, 900)))
        self.assertTrue(covers.materially_better((800, 1200), (700, 1000)))
        self.assertTrue(covers.materially_better((100, 150), (0, 0)))

    def test_selects_largest_usable_normalized_candidate(self):
        with patch.object(covers, "_open_library", return_value=[(artwork(500, 750), "OL", "ol")]), \
             patch.object(covers, "_prh", return_value=[(artwork(1200, 1800), "PRH", "prh")]), \
             patch.object(covers, "_goodreads") as gr:
            result = covers.find_better_cover(ISBN, current_size=(400, 600))
        self.assertEqual((result.width, result.height, result.source, result.url), (800, 1200, "PRH", "prh"))
        gr.assert_not_called()

    def test_no_improvement_and_failure_are_distinct(self):
        with patch.object(covers, "_open_library", return_value=[]), \
             patch.object(covers, "_prh", side_effect=OSError("offline")):
            self.assertIsNone(covers.find_better_cover(ISBN))
        with patch.object(covers, "_open_library", side_effect=OSError("offline")), \
             patch.object(covers, "_prh", side_effect=ValueError("bad redirect")):
            with self.assertRaises(OSError):
                covers.find_better_cover(ISBN)
        with patch.object(covers, "_open_library", return_value=[(artwork(1200, 1800), "OL", "ol")]), \
             patch.object(covers, "_prh", return_value=[]):
            self.assertIsNone(covers.find_better_cover(ISBN, current_size=(900, 1350)))

    def test_validation_and_legacy_dimensions(self):
        with patch.object(covers, "_open_library", return_value=[]) as ol, \
             patch.object(covers, "_prh", return_value=[]):
            for size in ((0, 12), (-1, 3), (65536, 3), (1.5, 2), None):
                with self.assertRaises(ValueError):
                    covers.find_better_cover(ISBN, current_size=size)
            with self.assertRaises(ValueError):
                covers.find_better_cover("bad")
            self.assertIsNone(covers.find_better_cover(ISBN, current_size=(65535, 65535)))
        ol.assert_called_once_with(ISBN)

    def test_edition_identifiers_and_bounded_cover_ids(self):
        edition = {"isbn_13": [ISBN], "covers": [1, 1, -1, True, 2, 3], "key": "/books/OL123M"}
        with patch.object(covers, "_get", return_value=json.dumps(edition).encode()):
            self.assertEqual(len(covers._open_library_candidates(ISBN)), 2)
        edition["isbn_13"] = ["9780306406157"]
        with patch.object(covers, "_get", return_value=json.dumps(edition).encode()):
            self.assertEqual(covers._open_library_candidates(ISBN), [])
        edition = {"isbn_13": [ISBN], "key": "/books/OL123M"}
        with patch.object(covers, "_get", return_value=json.dumps(edition).encode()):
            self.assertIn("/olid/OL123M-L.jpg", covers._open_library_candidates(ISBN)[0])

    def test_redirects_are_restricted(self):
        redirects = covers.ProviderRedirects("ol-cover", ISBN)
        req = Request("https://covers.openlibrary.org/b/id/12-L.jpg?default=false")
        for url in ("http://127.0.0.1/a", "https://evil.example/b/id/12-L.jpg",
                    "https://covers.openlibrary.org@evil.example/b/id/12-L.jpg",
                    "https://covers.openlibrary.org/b/id/13-L.jpg?default=false"):
            with self.assertRaises(ValueError):
                redirects.redirect_request(req, None, 302, "", {}, url)
        self.assertIsNotNone(redirects.redirect_request(
            req, None, 302, "", {}, "https://covers.openlibrary.org/b/id/12-L.jpg?default=false"))
        self.assertFalse(covers._safe_redirect("https://images.randomhouse.com/cover/9780306406157", "prh", ISBN))
        self.assertTrue(covers._safe_redirect(f"https://images.penguinrandomhouse.com/cover/700jpg/{ISBN}?alt=none&quality=90", "prh", ISBN))

    def test_publisher_checks_larger_formats_before_the_default_jpeg(self):
        publisher_cover = artwork(466, 700)
        with patch.object(covers, "_get", side_effect=[None, None, publisher_cover]) as get:
            result, = covers._prh(ISBN)
        self.assertEqual(result[:2], (publisher_cover, "Penguin Random House"))
        self.assertIn(f"/cover/700jpg/{ISBN}?", result[2])
        self.assertEqual(get.call_count, 3)
        with patch.object(covers, "_get", side_effect=[None, None, None, publisher_cover]) as get:
            result, = covers._prh(ISBN)
        self.assertIn(f"/cover/{ISBN}?", result[2])
        self.assertEqual(get.call_count, 4)

    def test_open_library_follows_only_the_archived_file_for_the_same_cover(self):
        redirects = covers.ProviderRedirects("ol-cover", ISBN, 15277280)
        start = Request("https://covers.openlibrary.org/b/id/15277280-L.jpg?default=false")
        archive = "l_covers_0015/l_covers_0015_27.zip"
        filename = "0015277280-L.jpg"
        download = f"https://archive.org/download/{archive}/{filename}"
        member = f"https://ia800603.us.archive.org/view_archive.php?archive=/25/items/{archive}&file={filename}"
        next_request = redirects.redirect_request(start, None, 302, "", {}, download)
        self.assertEqual(next_request.full_url, download)
        self.assertEqual(redirects.redirect_request(next_request, None, 302, "", {}, member).full_url, member)
        for wrong_member in (member.replace(filename, "0015277281-L.jpg"), member + "&file=other.jpg",
                             member.replace("us.archive.org", "us.archive.org.invalid"),
                             member.replace("0015_27", "0015_28")):
            with self.assertRaises(ValueError):
                redirects.redirect_request(next_request, None, 302, "", {}, wrong_member)
        with self.assertRaises(ValueError):
            redirects.redirect_request(start, None, 302, "", {}, member)

    def test_cli_does_not_overwrite_or_mutate_catalogue(self):
        result = covers.CoverResult(b"jpeg", 400, 600, "Test", "https://example.org/test")
        with TemporaryDirectory() as directory:
            root = Path(directory)
            catalogue = root / "books.json"
            catalogue.write_text(json.dumps([{"isbn": ISBN, "cover": "covers/test.jpg"}]))
            (root / "covers").mkdir()
            (root / "covers/test.jpg").write_bytes(artwork(200, 300))
            output = root / "new.jpg"
            args = [ISBN, "--catalogue", str(catalogue), "--output", str(output)]
            with patch.object(covers, "find_better_cover", return_value=result) as fetch, \
                 redirect_stdout(io.StringIO()) as report, redirect_stderr(io.StringIO()):
                self.assertEqual(covers.main(args), 0)
                fetch.assert_called_once_with(ISBN, current_size=(200, 300))
                self.assertEqual(json.loads(report.getvalue())["status"], "found")
                self.assertEqual(covers.main(args), 2)
            self.assertEqual(output.read_bytes(), b"jpeg")
            self.assertEqual(json.loads(catalogue.read_text())[0]["cover"], "covers/test.jpg")


if __name__ == "__main__":
    unittest.main()
