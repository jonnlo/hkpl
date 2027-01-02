"""Goodreads fallback using the public pages used by the Calibre plugin."""

import json
import os
import re
import unicodedata
from datetime import datetime, timezone
from functools import lru_cache
from html.parser import HTMLParser
from pathlib import Path
from threading import Lock
from time import monotonic, sleep
from urllib.error import HTTPError
from urllib.parse import urlencode, urlsplit
from urllib.request import HTTPRedirectHandler, Request, build_opener

from isbn_metadata import USER_AGENT, canonical_isbn, language_name, publication_date, text_value


BASE = "https://www.goodreads.com"
AUTHORIZATION_FILE = Path(__file__).resolve().parents[1] / ".hkpl-goodreads-authorized"
_request_lock = Lock()
_last_request = 0


def authorized():
    override = os.environ.get("HKPL_GOODREADS_AUTHORIZED")
    if override is not None:
        return override == "1"
    return AUTHORIZATION_FILE.is_file()


def require_authorization():
    if not authorized():
        raise ValueError("Goodreads access has not been authorized by the operator")


class GoodreadsRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        target = urlsplit(newurl)
        if target.scheme != "https" or target.netloc != "www.goodreads.com":
            raise ValueError("Unexpected Goodreads redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class CoverRedirects(HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):
        if not safe_cover(newurl):
            raise ValueError("Unexpected Goodreads cover redirect")
        return super().redirect_request(req, fp, code, msg, headers, newurl)


class BookPage(HTMLParser):
    def __init__(self):
        super().__init__()
        self.scripts = []
        self.canonical = ""
        self.current = None

    def handle_starttag(self, tag, attrs):
        attrs = dict(attrs)
        if tag == "link" and attrs.get("rel") == "canonical":
            self.canonical = attrs.get("href", "")
        if tag == "script" and (attrs.get("id") == "__NEXT_DATA__" or attrs.get("type") == "application/ld+json"):
            self.current = (attrs.get("id"), [])

    def handle_data(self, data):
        if self.current is not None:
            self.current[1].append(data)

    def handle_endtag(self, tag):
        if tag == "script" and self.current is not None:
            kind, parts = self.current
            self.scripts.append((kind, "".join(parts)))
            self.current = None


class PlainText(HTMLParser):
    def __init__(self):
        super().__init__()
        self.parts = []
        self.hidden = 0

    def handle_starttag(self, tag, attrs):
        if tag in {"script", "style"}:
            self.hidden += 1
        if tag in {"p", "br", "div"} and not self.hidden:
            self.parts.append("\n")

    def handle_endtag(self, tag):
        if tag in {"script", "style"}:
            self.hidden = max(0, self.hidden - 1)
        if tag in {"p", "div"} and not self.hidden:
            self.parts.append("\n")

    def handle_data(self, data):
        if not self.hidden:
            self.parts.append(data)


def plain_text(value):
    parser = PlainText()
    parser.feed(text_value(value))
    return re.sub(r"\n{3,}", "\n\n", "".join(parser.parts)).strip()


def object_value(value):
    return value if isinstance(value, dict) else {}


def timestamp_date(value):
    if type(value) not in (int, float):
        return ""
    try:
        return datetime.fromtimestamp(value / 1000, timezone.utc).date().isoformat()
    except (ValueError, OverflowError, OSError):
        return ""


def safe_cover(value):
    url = text_value(value)
    pattern = (r"https://(?:(?:i\.gr-assets\.com|m\.media-amazon\.com)/images/S/compressed\.photo\.goodreads\.com"
               r"|images\.gr-assets\.com)/books/[0-9]+[a-z]/[-\w.]+\.jpe?g")
    return url if re.fullmatch(pattern, url, re.IGNORECASE) else ""


def goodreads_cover(url):
    require_authorization()
    if not safe_cover(url):
        return None
    request = Request(url, headers={"User-Agent": USER_AGENT, "Accept": "image/jpeg"})
    with build_opener(CoverRedirects()).open(request, timeout=6) as response:
        if response.headers.get_content_type() != "image/jpeg":
            return None
        limit = 8 * 1024 * 1024
        image = response.read(limit + 1)
        return image if image.startswith(b"\xff\xd8\xff") and len(image) <= limit else None


def _normalized_name(value):
    value = unicodedata.normalize("NFKC", text_value(value)).casefold()
    return " ".join(re.findall(r"[^\W_]+", value, re.UNICODE))


def _same_work_title(left, right):
    """Allow a subtitle on one record when the complete main title agrees."""
    left, right = text_value(left), text_value(right)
    if not left or not right:
        return False
    if _normalized_name(left) == _normalized_name(right):
        return True
    # Two different subtitles may identify different works.
    if (":" in left) == (":" in right):
        return False
    return _normalized_name(left.split(":", 1)[0]) == _normalized_name(right.split(":", 1)[0])


def _book_page_cover(html, book_id, title, author):
    """Read only the main edition on a Goodreads page and verify its identity."""
    page = BookPage()
    page.feed(html)
    for kind, raw in page.scripts:
        if kind != "__NEXT_DATA__":
            continue
        try:
            data = json.loads(raw)
        except ValueError:
            continue
        state = object_value(object_value(object_value(data).get("props")).get("pageProps")).get("apolloState")
        state = object_value(state)

        def resolve(value):
            value = object_value(value)
            ref = value.get("__ref")
            return object_value(state.get(ref)) if isinstance(ref, str) else value

        root = object_value(state.get("ROOT_QUERY"))
        book = next((resolve(value) for key, value in root.items() if key.startswith("getBookByLegacyId(")), {})
        if not book:
            canonical = re.search(r"^https://www\.goodreads\.com/book/show/([0-9]+)(?:[.\-/?#]|$)", page.canonical)
            if canonical and canonical[1] == book_id:
                book = next((value for key, value in state.items() if key.startswith("Book:")
                             and isinstance(value, dict) and str(value.get("legacyId")) == book_id), {})
        if not book or (book.get("legacyId") is not None and str(book["legacyId"]) != book_id):
            continue
        if not _same_work_title(book.get("title"), title):
            continue
        primary = object_value(book.get("primaryContributorEdge"))
        name = resolve(primary.get("node")).get("name")
        if not _normalized_name(name) or _normalized_name(name) != _normalized_name(author):
            continue
        url = safe_cover(book.get("imageUrl"))
        if url:
            return url
    return None


def cover_url_variants(url):
    # Goodreads serves size variants of the same image with an _SX/_SY suffix.
    if not safe_cover(url):
        return ()
    larger = re.sub(r"_S[XY][0-9]{1,4}_\.jpe?g$", "_SY1200_.jpg", url, flags=re.IGNORECASE)
    return tuple(dict.fromkeys((safe_cover(larger) or url, url)))


def iter_work_covers(title, author):
    """Yield covers for verified same-title, same-author editions when authorized.

    This lookup is separate from the exact-ISBN metadata provider.
    """
    require_authorization()
    title, author = text_value(title), text_value(author)
    if not _normalized_name(title) or not _normalized_name(author):
        return
    window = int(monotonic() // 900)
    base = title.split(":", 1)[0]
    queries = dict.fromkeys((f"{base} {author}", base))
    seen = set()
    yielded = set()
    for query in queries:
        raw = goodreads_page("/book/auto_complete?" + urlencode({"format": "json", "q": query}), window)
        if raw is None:
            continue
        candidates = json.loads(raw)
        if not isinstance(candidates, list):
            raise ValueError("Unexpected Goodreads discovery response")
        for candidate in candidates[:6]:
            candidate = object_value(candidate)
            book_id = str(candidate.get("bookId", ""))
            if not re.fullmatch(r"[0-9]{1,15}", book_id) or book_id in seen:
                continue
            if not _same_work_title(candidate.get("title"), title):
                continue
            candidate_author = candidate.get("authorName") or object_value(candidate.get("author")).get("name")
            if candidate_author and _normalized_name(candidate_author) != _normalized_name(author):
                continue
            seen.add(book_id)
            html = goodreads_page(f"/book/show/{book_id}.xml", window)
            if html:
                url = _book_page_cover(html, book_id, title, author)
                if url and url not in yielded:
                    yielded.add(url)
                    yield url
                    if len(yielded) >= 3:
                        return


def parse_goodreads(html, isbn):
    page = BookPage()
    page.feed(html)
    state, schema = {}, []
    for kind, raw in page.scripts:
        try:
            data = json.loads(raw)
        except ValueError:
            continue
        if kind == "__NEXT_DATA__":
            state = object_value(object_value(object_value(data).get("props")).get("pageProps")).get("apolloState")
            state = object_value(state)
        else:
            entries = data if isinstance(data, list) else object_value(data).get("@graph", [data])
            if isinstance(entries, list):
                schema.extend(entry for entry in entries if object_value(entry).get("@type") == "Book")

    def resolve(value):
        value = object_value(value)
        if "__ref" not in value:
            return value
        reference = value["__ref"]
        return object_value(state.get(reference)) if isinstance(reference, str) else {}

    def matches(book):
        details = object_value(book.get("details"))
        return any(canonical_isbn(text_value(details.get(key))) == isbn for key in ("isbn13", "isbn", "isbn10"))

    book = None
    root = object_value(state.get("ROOT_QUERY"))
    for key, value in root.items():
        if key.startswith("getBookByLegacyId("):
            book = resolve(value)
            break
    books = [value for key, value in state.items() if key.startswith("Book:") and isinstance(value, dict)]
    if not book:
        page_id = re.search(r"goodreads\.com/book/show/([0-9]+)", page.canonical)
        if page_id:
            book = next((value for value in books if str(value.get("legacyId")) == page_id[1]), None)
    # A recommendation elsewhere in the page must never override the main edition.
    if book and not matches(book):
        return None
    if not book:
        candidates = [value for value in books if matches(value)]
        book = candidates[0] if len(candidates) == 1 else {}
    structured = next((entry for entry in schema if canonical_isbn(text_value(entry.get("isbn"))) == isbn), {})
    if not book and not structured:
        return None

    details = object_value(book.get("details"))
    secondary = book.get("secondaryContributorEdges")
    edges = [book.get("primaryContributorEdge")] + (secondary if isinstance(secondary, list) else [])
    authors = [text_value(resolve(edge.get("node")).get("name")) for edge in edges
               if isinstance(edge, dict) and edge.get("role") in {"Author", "Pseudonym"}]
    if not any(authors):
        authors = structured.get("author", [])
        authors = authors if isinstance(authors, list) else [authors]
        authors = [text_value(value.get("name")) if isinstance(value, dict) else text_value(value) for value in authors]
    if not any(authors):
        authors = [text_value(resolve(object_value(book.get("primaryContributorEdge")).get("node")).get("name"))]
    work = resolve(book.get("work"))
    pages = details.get("numPages", structured.get("numberOfPages"))
    if isinstance(pages, str) and pages.isdecimal():
        pages = int(pages)
    language = details.get("language") or structured.get("inLanguage")
    if isinstance(language, dict):
        language = language.get("name") or language.get("code")
    publisher = details.get("publisher") or structured.get("publisher")
    if isinstance(publisher, dict):
        publisher = publisher.get("name")
    metadata = {
        "title": text_value(book.get("title")) or text_value(structured.get("name")),
        "author": ", ".join(dict.fromkeys(filter(None, authors))),
        "year": publication_date(structured.get("datePublished")) or timestamp_date(details.get("publicationTime")),
        "firstPublished": timestamp_date(object_value(work.get("details")).get("publicationTime")),
        "pages": pages if type(pages) is int and pages > 0 else None,
        "language": language_name(language),
        "publisher": text_value(publisher),
        "summary": plain_text(book.get("description") or structured.get("description")),
        "cover": (safe_cover(book.get("imageUrl")) or safe_cover(object_value(structured.get("image")).get("url"))
                  or safe_cover(structured.get("image"))),
    }
    return {key: value for key, value in metadata.items() if value} or None


def goodreads_page(path, cache_window):
    require_authorization()
    return cached_goodreads_page(path, cache_window)


@lru_cache(maxsize=64)
def cached_goodreads_page(path, cache_window):
    global _last_request
    with _request_lock:
        sleep(max(0, _last_request + 1.1 - monotonic()))
        _last_request = monotonic()
    request = Request(BASE + path, headers={"User-Agent": USER_AGENT, "Accept": "text/html,application/json"})
    try:
        with build_opener(GoodreadsRedirects()).open(request, timeout=6) as response:
            if response.status != 200 or response.headers.get("x-amzn-waf-action"):
                raise ValueError("Goodreads returned a challenge or unavailable response")
            payload = response.read(5 * 1024 * 1024 + 1)
            if not payload or len(payload) > 5 * 1024 * 1024:
                raise ValueError("Invalid Goodreads response size")
            return payload.decode("utf-8")
    except HTTPError as error:
        if error.code == 404:
            return None
        raise


class GoodreadsProvider:
    name = "Goodreads"

    def lookup(self, isbn):
        require_authorization()
        window = int(monotonic() // 900)
        raw = goodreads_page("/book/auto_complete?" + urlencode({"format": "json", "q": isbn}), window)
        if raw is None:
            return None
        candidates = json.loads(raw)
        if not isinstance(candidates, list):
            raise ValueError("Unexpected Goodreads discovery response")
        if not candidates:
            return None
        book_id = str(object_value(candidates[0]).get("bookId", ""))
        if not re.fullmatch(r"[0-9]{1,15}", book_id):
            raise ValueError("Invalid Goodreads book ID")
        html = goodreads_page(f"/book/show/{book_id}.xml", window)
        if html is None:
            return None
        if "__NEXT_DATA__" not in html and "application/ld+json" not in html:
            raise ValueError("Goodreads returned no structured book data")
        metadata = parse_goodreads(html, isbn)
        if metadata:
            source = {"label": self.name, "url": f"{BASE}/book/show/{book_id}"}
            metadata["metadataSource"] = source
            if metadata.get("summary"):
                metadata["summarySource"] = source
        return metadata
