"""Find a larger book cover on demand. Run with --help for the standalone CLI.

Only documented, fixed provider endpoints are requested. No catalogue files are
modified. Provider images are decoded and normalized before comparison.
"""

from __future__ import annotations

import argparse
import hashlib
import io
import json
import math
import re
import sys
import warnings
from dataclasses import dataclass
from http.client import HTTPException
from html.parser import HTMLParser
from pathlib import Path
from threading import Lock
from time import monotonic, sleep
from urllib.error import HTTPError
from urllib.parse import parse_qs, urlencode, urlsplit, urlunsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from PIL import Image, ImageOps, ImageStat, UnidentifiedImageError

import goodreads_metadata
from isbn_metadata import USER_AGENT, canonical_isbn, isbn10_equivalent

MAX_WIDTH = 800
MAX_HEIGHT = 1200
PREFERRED_WIDTH = 600
MAX_JPEG_BYTES = 2 * 1024 * 1024
MAX_DOWNLOAD_BYTES = 8 * 1024 * 1024
MAX_METADATA_BYTES = 2 * 1024 * 1024
MAX_PIXELS = 24_000_000
OL = "https://openlibrary.org"
OL_COVERS = "https://covers.openlibrary.org"
PRH = "https://images.randomhouse.com"
PRH_LARGE_FORMATS = ("d/", "m/", "700jpg/")
PRH_COVER_QUERY = "alt=none&quality=90"
GOOGLE_BOOKS = "https://books.google.com/books"
GOOGLE_BOOKS_CALLBACK = "hkplCover"
HACHETTE_UK = "https://www.hachette.co.uk"
_ol_lock = Lock()
_last_ol_request = 0.0


@dataclass(frozen=True)
class CoverResult:
    image: bytes
    width: int
    height: int
    source: str
    url: str


def _valid_image(image):
    """Reject small, implausibly shaped, or near-uniform placeholder images."""
    width, height = image.size
    if width < 100 or height < 150 or not 0.4 <= width / height <= 1.1:
        return False
    sample = image.convert("L")
    sample.thumbnail((64, 64))
    return ImageStat.Stat(sample).stddev[0] >= 8


def _open_image(data):
    if not isinstance(data, bytes) or not data or len(data) > MAX_DOWNLOAD_BYTES:
        raise ValueError("Invalid image size")
    with warnings.catch_warnings():
        warnings.simplefilter("error", Image.DecompressionBombWarning)
        image = Image.open(io.BytesIO(data))
        if image.format not in {"JPEG", "PNG", "WEBP"} or image.width * image.height > MAX_PIXELS:
            image.close()
            raise ValueError("Unsupported image")
        return image


def cover_dimensions(image: bytes) -> tuple[int, int]:
    """Return the oriented dimensions, or (0, 0) for an invalid image."""
    try:
        with _open_image(image) as original:
            oriented = ImageOps.exif_transpose(original)
            try:
                return oriented.size
            finally:
                oriented.close()
    except (OSError, ValueError, UnidentifiedImageError, Image.DecompressionBombError,
            Image.DecompressionBombWarning, SyntaxError):
        return (0, 0)


def normalize_cover(data):
    """Return (JPEG bytes, width, height), or None for unusable images."""
    try:
        with _open_image(data) as original:
            image = ImageOps.exif_transpose(original)
            try:
                if not _valid_image(image):
                    return None
                # JPEG has no alpha channel. Use white behind transparent artwork.
                if image.mode in {"RGBA", "LA"} or "transparency" in image.info:
                    rgba = image.convert("RGBA")
                    rgb = Image.new("RGB", image.size, "white")
                    rgb.paste(rgba, mask=rgba.getchannel("A"))
                    rgba.close()
                else:
                    rgb = image.convert("RGB")
                try:
                    rgb.thumbnail((MAX_WIDTH, MAX_HEIGHT), Image.Resampling.LANCZOS)
                    if not _valid_image(rgb):
                        return None
                    for quality in (90, 85, 80, 75, 70, 60, 50):
                        output = io.BytesIO()
                        rgb.save(output, "JPEG", quality=quality, optimize=True)
                        if output.tell() <= MAX_JPEG_BYTES:
                            return output.getvalue(), *rgb.size
                finally:
                    rgb.close()
            finally:
                image.close()
    except (OSError, ValueError, UnidentifiedImageError, Image.DecompressionBombError,
            Image.DecompressionBombWarning, SyntaxError):
        return None
    return None


def materially_better(size, current_size):
    """Require both sides to grow by 5% and total pixel area by 25%."""
    width, height = size
    old_width, old_height = current_size
    if width <= 0 or height <= 0:
        return False
    if not old_width and not old_height:
        return True
    return (width > old_width and height > old_height
            and width >= math.ceil(old_width * 1.05)
            and height >= math.ceil(old_height * 1.05)
            and width * height >= old_width * old_height * 1.25)


def _safe_redirect(url, provider, isbn):
    """Only permit a redirect to an expected endpoint for the same edition."""
    parts = urlsplit(url)
    if parts.scheme != "https" or parts.username or parts.password or parts.port or parts.fragment:
        return False
    if provider == "ol-metadata":
        return (parts.netloc == "openlibrary.org" and not parts.query
                and bool(re.fullmatch(r"/books/OL[0-9]+M\.json", parts.path)))
    if provider == "ol-cover":
        return (parts.netloc == "covers.openlibrary.org"
                and bool(re.fullmatch(r"/b/(?:id/[1-9][0-9]{0,11}|olid/OL[0-9]+M)-L\.jpg", parts.path))
                and parts.query in ("", "default=false"))
    if provider == "prh":
        return (parts.netloc in {"images.randomhouse.com", "images.penguinrandomhouse.com"}
                and parts.path in {f"/cover/{variant}{isbn}" for variant in (*PRH_LARGE_FORMATS, "")}
                and parts.query in ("", PRH_COVER_QUERY))
    if provider == "hachette-page":
        return _hachette_edition(url, isbn)
    return False


def _open_library_archive_redirect(source_url, target_url, cover_id):
    """Follow the backing archive for the same numeric Open Library cover ID."""
    source, target = urlsplit(source_url), urlsplit(target_url)
    if target.scheme != "https" or target.fragment:
        return False
    group = f"l_covers_{cover_id // 1_000_000:04d}"
    part = cover_id // 10_000 % 100
    archive = f"{group}/{group}_{part:02d}.zip"
    filename = f"{cover_id:010d}-L.jpg"
    download = f"/download/{archive}/{filename}"
    if source.netloc == "covers.openlibrary.org":
        return target.netloc == "archive.org" and target.path == download and not target.query
    if (source.netloc != "archive.org" or source.path != download or target.path != "/view_archive.php"
            or not re.fullmatch(r"ia[0-9]+\.us\.archive\.org", target.netloc)):
        return False
    try:
        query = parse_qs(target.query, strict_parsing=True, max_num_fields=2)
        member, = query["file"]
        storage_path, = query["archive"]
    except (KeyError, ValueError):
        return False
    return member == filename and bool(re.fullmatch(rf"/[0-9]+/items/{re.escape(archive)}", storage_path))


class ProviderRedirects(HTTPRedirectHandler):
    def __init__(self, provider, isbn, cover_id=None):
        self.provider = provider
        self.isbn = isbn
        self.cover_id = cover_id

    def redirect_request(self, req, fp, code, msg, headers, newurl):
        allowed = _safe_redirect(newurl, self.provider, self.isbn)
        if self.provider == "ol-cover":
            allowed = ((allowed and urlsplit(newurl).path == urlsplit(req.full_url).path)
                       or (self.cover_id and _open_library_archive_redirect(req.full_url, newurl, self.cover_id)))
        if not allowed:
            raise ValueError("Unexpected cover provider redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


def _get(url, provider, isbn, limit, accept):
    global _last_ol_request
    if provider.startswith("ol-"):
        # Space Open Library calls across threads and avoid bulk requests.
        with _ol_lock:
            sleep(max(0, _last_ol_request + 1.1 - monotonic()))
            _last_ol_request = monotonic()
    request = Request(url, headers={"User-Agent": USER_AGENT, "Accept": accept})
    cover = re.fullmatch(r"/b/id/([1-9][0-9]{0,11})-L\.jpg", urlsplit(url).path) if provider == "ol-cover" else None
    try:
        redirects = ProviderRedirects(provider, isbn, int(cover[1]) if cover else None)
        with build_opener(redirects).open(request, timeout=8) as response:
            content_type = response.headers.get_content_type()
            if (accept == "application/json" and content_type != "application/json"
                    or accept == "text/html" and content_type != "text/html"
                    or accept == "application/javascript" and content_type not in (
                        "application/javascript", "text/javascript")
                    or accept == "image/*" and not content_type.startswith("image/")):
                return None
            data = response.read(limit + 1)
            return data if len(data) <= limit else None
    except HTTPError as error:
        if error.code in (404, 410):
            return None
        raise


def _open_library_candidates(isbn):
    data = _get(f"{OL}/isbn/{isbn}.json", "ol-metadata", isbn, MAX_METADATA_BYTES, "application/json")
    if data is None:
        return []
    edition = json.loads(data)
    if not isinstance(edition, dict):
        raise ValueError("Invalid Open Library edition")
    identifiers = []
    for field in ("isbn_13", "isbn_10"):
        values = edition.get(field)
        if isinstance(values, list):
            identifiers.extend(value for value in values if isinstance(value, str))
    # An explicit matching identifier is required even if the ISBN endpoint
    # redirected to an edition with a different format or ISBN.
    if not any(canonical_isbn(value) == isbn for value in identifiers):
        return []
    keys = []
    covers = edition.get("covers")
    if isinstance(covers, list):
        for value in covers:
            key = f"id/{value}"
            if type(value) is int and 0 < value < 10**12 and key not in keys:
                keys.append(key)
                if len(keys) == 2:
                    break
    key = edition.get("key")
    if not keys and isinstance(key, str) and re.fullmatch(r"/books/OL[0-9]+M", key):
        keys.append("olid/" + key.removeprefix("/books/"))
    return [f"{OL_COVERS}/b/{key}-L.jpg?default=false" for key in dict.fromkeys(keys)]


def _download_candidates(urls, provider, isbn, label):
    candidates = []
    failure = None
    succeeded = False
    for url in urls:
        try:
            data = _get(url, provider, isbn, MAX_DOWNLOAD_BYTES, "image/*")
            succeeded = True
            if data:
                candidates.append((data, label, url))
        except (OSError, ValueError, HTTPException) as error:
            failure = error
    if failure and not succeeded:
        raise failure
    return candidates


def _open_library(isbn):
    urls = _open_library_candidates(isbn)
    return _download_candidates(urls, "ol-cover", isbn, "Open Library")


def _prh(isbn):
    # These are separate publisher image files. The default JPEG is 450 px tall.
    urls = [f"{PRH}/cover/{variant}{isbn}?{PRH_COVER_QUERY}" for variant in PRH_LARGE_FORMATS]
    candidates = _download_candidates(urls, "prh", isbn, "Penguin Random House")
    if candidates:
        return candidates
    default = f"{PRH}/cover/{isbn}?{PRH_COVER_QUERY}"
    return _download_candidates([default], "prh", isbn, "Penguin Random House")


def _hachette_edition(url, isbn):
    parts = urlsplit(url)
    return (parts.scheme == "https" and parts.netloc == "www.hachette.co.uk"
            and not parts.query and not parts.fragment
            and bool(re.fullmatch(rf"/titles/[a-z0-9-]+/[a-z0-9-]+/{isbn}/?", parts.path)))


class HachetteEditionMetadata(HTMLParser):
    def __init__(self):
        super().__init__()
        self.values = {}

    def handle_starttag(self, tag, attrs):
        if tag == "meta":
            attributes = dict(attrs)
            name = attributes.get("property")
            if name in ("og:url", "og:image"):
                self.values.setdefault(name, attributes.get("content") or "")


def _hachette_uk(isbn):
    page = _get(f"{HACHETTE_UK}/?s={isbn}", "hachette-page", isbn, MAX_METADATA_BYTES, "text/html")
    if not page:
        return []
    metadata = HachetteEditionMetadata()
    metadata.feed(page.decode("utf-8", errors="replace"))
    if not _hachette_edition(metadata.values.get("og:url", ""), isbn):
        return []
    url = metadata.values.get("og:image", "")
    parts = urlsplit(url)
    if (parts.scheme != "https" or parts.netloc != "www.hachette.co.uk" or parts.fragment
            or not re.fullmatch(r"/wp-content/uploads/[0-9]{4}/[0-9]{2}/[\w.-]+\.(?:jpe?g|png|webp)", parts.path, re.I)):
        return []
    return _download_candidates([url], "hachette-cover", isbn, "Hachette UK")


def _google_books(isbn):
    bib_key = f"ISBN:{isbn}"
    query = urlencode({"jscmd": "viewapi", "bibkeys": bib_key, "callback": GOOGLE_BOOKS_CALLBACK})
    response = _get(f"{GOOGLE_BOOKS}?{query}", "google-books", isbn,
                    MAX_METADATA_BYTES, "application/javascript")
    if response is None:
        return []
    # Dynamic Links wraps JSON in a named callback. Parse the data without executing it.
    text = response.decode("utf-8").strip()
    wrapper = re.fullmatch(rf"{GOOGLE_BOOKS_CALLBACK}\((.*)\);?", text, flags=re.DOTALL)
    if not wrapper:
        raise ValueError("Unexpected Google Books response")
    records = json.loads(wrapper[1])
    if not isinstance(records, dict):
        raise ValueError("Invalid Google Books records")
    record = records.get(bib_key) or {}
    if not isinstance(record, dict) or record.get("bib_key") != bib_key:
        return []
    url = record.get("thumbnail_url")
    if not isinstance(url, str):
        return []
    parts = urlsplit(url)
    if (parts.scheme not in ("http", "https") or parts.netloc != "books.google.com"
            or parts.path not in ("/books", "/books/content") or parts.fragment):
        return []
    params = parse_qs(parts.query, max_num_fields=10)
    if (not re.fullmatch(r"[A-Za-z0-9_-]{1,64}", params.get("id", [""])[0])
            or params.get("img") != ["1"]):
        return []
    cover_url = urlunsplit(parts._replace(scheme="https"))
    return _download_candidates([cover_url], "google-books-cover", isbn, "Google Books")


def _goodreads(isbn):
    # The existing provider enforces operator authorization and exact ISBN match.
    metadata = goodreads_metadata.GoodreadsProvider().lookup(isbn)
    url = goodreads_metadata.safe_cover((metadata or {}).get("cover"))
    return _download_goodreads(url, "Goodreads")


def _download_goodreads(url, source):
    for candidate in goodreads_metadata.cover_url_variants(url):
        try:
            data = goodreads_metadata.goodreads_cover(candidate)
        except HTTPError as error:
            if error.code in (404, 410):
                continue
            raise
        if data:
            return [(data, source, candidate)]
    return []


def _iter_cover_candidates(isbn, title, author):
    if not isinstance(isbn, str) or not (isbn := canonical_isbn(isbn)):
        raise ValueError("Enter a valid ISBN-10 or ISBN-13")
    providers = []
    if goodreads_metadata.authorized():
        if title and author:
            def goodreads_work(_isbn):
                for url in goodreads_metadata.iter_work_covers(title, author):
                    yield from _download_goodreads(url, "Goodreads (same work)")
            providers.append(goodreads_work)
        providers.append(_goodreads)
    providers.extend((_hachette_uk, _prh, _open_library, _google_books))
    failures = []
    attempted_urls = set()
    image_hashes = set()
    for provider in providers:
        try:
            for data, source, url in provider(isbn):
                if url in attempted_urls:
                    continue
                attempted_urls.add(url)
                normalized = normalize_cover(data)
                if not normalized:
                    continue
                image, width, height = normalized
                digest = hashlib.sha256(image).digest()
                if digest in image_hashes:
                    continue
                image_hashes.add(digest)
                yield CoverResult(image, width, height, source, url)
        except (OSError, ValueError, HTTPException) as error:
            failures.append(error)
    if not image_hashes and len(failures) == len(providers):
        raise OSError("All cover providers failed. Try again later.") from failures[0]


def find_cover_options(isbn, *, title="", author="") -> list[CoverResult]:
    """Return distinct usable covers in provider order for manual review."""
    return list(_iter_cover_candidates(isbn, title, author))


def find_better_cover(isbn, *, current_size=(0, 0), title="", author="") -> CoverResult | None:
    """Find a resolution upgrade, preferring qualifying Goodreads covers."""
    if (not isinstance(current_size, (tuple, list)) or len(current_size) != 2
            or any(type(value) is not int or not 0 <= value <= 65535 for value in current_size)
            or (current_size[0] == 0) != (current_size[1] == 0)):
        raise ValueError("Invalid current cover dimensions")
    best = None
    for result in _iter_cover_candidates(isbn, title, author):
        if not materially_better((result.width, result.height), current_size):
            continue
        if result.source.startswith("Goodreads") and result.width >= PREFERRED_WIDTH:
            return result
        if best is None or result.width * result.height > best.width * best.height:
            best = result
    return best


def _catalogue_book(catalogue, isbn):
    records = json.loads(catalogue.read_text(encoding="utf-8"))
    if not isinstance(records, list):
        raise ValueError("Expected a catalogue list")
    return next((record for record in records if isinstance(record, dict)
                 and canonical_isbn(str(record.get("isbn", ""))) == isbn), {})


def _catalogue_size(catalogue, book):
    """Read the matching local cover without allowing paths outside covers/."""
    if not book or not book.get("cover"):
        return (0, 0)
    cover = book["cover"]
    if not isinstance(cover, str) or not re.fullmatch(r"covers/[a-zA-Z0-9_-]+\.jpe?g", cover, re.I):
        return (0, 0)
    base = (catalogue.parent / "covers").resolve()
    path = (catalogue.parent / cover).resolve()
    if path.parent != base or not path.is_file():
        return (0, 0)
    return _file_dimensions(path)


def _file_dimensions(path):
    with path.open("rb") as handle:
        data = handle.read(MAX_DOWNLOAD_BYTES + 1)
    size = cover_dimensions(data)
    if size == (0, 0):
        raise ValueError("Current cover is invalid or too large to inspect")
    return size


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("isbn", help="ISBN-10 or ISBN-13 to look up")
    parser.add_argument("--catalogue", type=Path, default=Path(__file__).resolve().parents[1] / "books.json",
                        help="Catalogue to check for the current cover (default: repository books.json)")
    parser.add_argument("--current", type=Path, help="Compare against this image instead of the catalogue")
    parser.add_argument("--title", help="Book title for Goodreads work lookup (defaults to the matching catalogue record)")
    parser.add_argument("--author", help="Book author for Goodreads work lookup (defaults to the matching catalogue record)")
    parser.add_argument("--output", type=Path, help="Write the selected JPEG to a new file; otherwise preview only")
    args = parser.parse_args(argv)
    isbn = canonical_isbn(args.isbn)
    if not isbn:
        parser.error("Enter a valid ISBN-10 or ISBN-13")
    try:
        book = _catalogue_book(args.catalogue, isbn) if args.catalogue.exists() else {}
        current = (_file_dimensions(args.current) if args.current else
                   _catalogue_size(args.catalogue, book))
        title, author = args.title or book.get("title"), args.author or book.get("author")
        identity = {"title": title, "author": author} if title and author else {}
        result = find_better_cover(isbn, current_size=current, **identity)
        if result is None:
            print(json.dumps({"isbn": isbn, "current": current, "status": "no_better_cover"}))
            return 1
        if args.output:
            # Never overwrite an existing file or mutate the catalogue.
            with args.output.open("xb") as handle:
                handle.write(result.image)
        print(json.dumps({"isbn": isbn, "current": current, "status": "found", "width": result.width,
                          "height": result.height, "source": result.source, "url": result.url,
                          "output": str(args.output) if args.output else None}))
        return 0
    except (OSError, ValueError) as error:
        print(str(error), file=sys.stderr)
        return 2


if __name__ == "__main__":
    sys.exit(main())
