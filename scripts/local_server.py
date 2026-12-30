"""Serve the site and its local-only editor."""

import argparse
import base64
import hashlib
import json
import re
import webbrowser
from binascii import Error as Base64Error
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock, Timer
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from catalogue import (
    AVAILABILITY, BOOKS, ROOT, fetch_published_availability, merge_published_availability,
    now, read_json, update_book, write_bytes, write_json,
)
from goodreads_metadata import goodreads_cover
from hkpl_search import make_session
from isbn_metadata import COVERS, canonical_isbn, lookup_isbn, open_library_cover


SITE_FILES = {"/", "/index.html", "/books.json", "/availability.json",
              "/assets/site.css", "/assets/app.js", "/assets/editor.js"}
LOCK = Lock()
COVER_PATH = re.compile(r"covers/[a-zA-Z0-9_-]+\.jpe?g", re.IGNORECASE)
MANAGED_COVER = re.compile(r"covers/[a-f0-9]{32}-[a-f0-9]{16}\.jpg")
MAX_COVER_BYTES = 2 * 1024 * 1024


class FormError(ValueError):
    pass


def validated_book(data, books):
    if not isinstance(data, dict):
        raise FormError("Expected a book.")
    fields = {"id": 32, "title": 300, "author": 300, "isbn": 40, "year": 30,
              "category": 20, "source": 200, "sourceUrl": 1500, "note": 1000, "cover": 1500}
    book = {}
    for key, limit in fields.items():
        value = data.get(key, "")
        if not isinstance(value, str) or len(value.strip()) > limit:
            raise FormError(f"Check the {key} field.")
        book[key] = value.strip()
    if not book["title"] or not book["author"]:
        raise FormError("Enter a title and author.")
    if book["category"] not in {"award", "booktok", "other"}:
        raise FormError("Choose a recommendation source.")
    if book["category"] == "award" and not book["source"]:
        raise FormError("Enter the award or shortlist name.")
    validate_source_url(book["sourceUrl"])
    if book["isbn"]:
        isbn = canonical_isbn(book["isbn"])
        if not isbn:
            raise FormError("Enter a valid ISBN-10 or ISBN-13.")
        if any(row["id"] != book["id"] and row.get("isbn") == isbn for row in books):
            raise FormError("This ISBN is already in the catalogue.")
        book["isbn"] = isbn
    previous = next((row for row in books if row["id"] == book["id"]), None)
    if book["id"] and previous is None:
        raise FormError("This book is no longer in the catalogue.")
    if book["cover"] and (not previous or book["cover"] != previous.get("cover")):
        raise FormError("Select or import the cover image before saving.")
    book["id"] = book["id"] or uuid4().hex
    book["genres"] = validated_genres(data.get("genres", previous.get("genres", []) if previous else []), books)
    previous_sources = previous.get("additionalSources", []) if previous else []
    sources = validated_sources(data.get("additionalSources", previous_sources), book["source"])
    if sources:
        book["additionalSources"] = sources
    return book


def validate_source_url(value):
    if not value:
        return
    try:
        url = urlsplit(value)
        if url.scheme != "https" or not url.hostname or url.username or url.password:
            raise ValueError
    except ValueError as error:
        raise FormError("Use a valid HTTPS source link.") from error


def validated_sources(values, primary):
    if not isinstance(values, list) or len(values) > 10:
        raise FormError("Use up to 10 additional recommendation sources.")
    sources = []
    seen = {primary.casefold()}
    for value in values:
        if not isinstance(value, dict):
            raise FormError("Enter an additional source name and optional link.")
        label, url = value.get("label", ""), value.get("url", "")
        if not isinstance(label, str) or not isinstance(url, str):
            raise FormError("Enter an additional source name and optional link.")
        label, url = label.strip(), url.strip()
        if not label or len(label) > 200 or len(url) > 1500:
            raise FormError("Check the additional source name and link.")
        validate_source_url(url)
        if label.casefold() in seen:
            continue
        seen.add(label.casefold())
        sources.append({"label": label, "url": url})
    return sources


def validated_genres(values, books):
    if not isinstance(values, list) or len(values) > 20:
        raise FormError("Use up to 20 genres.")
    existing = {}
    for row in books:
        for label in row.get("genres") or []:
            existing.setdefault(label.casefold(), label)
    genres = {}
    for value in values:
        if not isinstance(value, str):
            raise FormError("Enter genres as text.")
        label = " ".join(value.split())
        if len(label) > 50 or "," in label:
            raise FormError("Use up to 50 characters per genre, separated by commas.")
        if label:
            key = label.casefold()
            genres.setdefault(key, existing.get(key, label))
    return list(genres.values())


def prepare_cover(book, value):
    if not isinstance(value, str) or not value or len(value) > (MAX_COVER_BYTES + 2) // 3 * 4:
        raise FormError("Choose a JPEG cover under 2 MB.")
    try:
        image = base64.b64decode(value, validate=True)
    except (Base64Error, ValueError) as error:
        raise FormError("The cover image could not be read.") from error
    if len(image) > MAX_COVER_BYTES or not image.startswith(b"\xff\xd8\xff") or not image.endswith(b"\xff\xd9"):
        raise FormError("Choose a JPEG cover under 2 MB.")
    if not re.fullmatch(r"[a-f0-9]{32}", book["id"]):
        raise FormError("The book ID cannot be used as a cover filename.")
    version = hashlib.sha256(image).hexdigest()[:16]
    book["cover"] = f"covers/{book['id']}-{version}.jpg"
    return image


def cover_file(relative):
    if not isinstance(relative, str) or not COVER_PATH.fullmatch(relative):
        return None
    path = ROOT / relative
    return path if path.resolve() == path else None


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *args, **kwargs):
        super().__init__(*args, directory=str(ROOT), **kwargs)

    def local_request(self):
        port = self.server.server_port
        hosts = {f"localhost:{port}", f"127.0.0.1:{port}"}
        origin = self.headers.get("Origin")
        return (self.client_address[0] == "127.0.0.1"
                and self.headers.get("Host", "").lower() in hosts
                and self.headers.get("Sec-Fetch-Site", "none") in {"same-origin", "none"}
                and (origin is None or origin in {f"http://{host}" for host in hosts}))

    def send_head(self):
        path = self.path.partition("?")[0]
        if path not in SITE_FILES:
            cover = cover_file(path.removeprefix("/"))
            if not cover or not cover.is_file():
                self.send_error(404)
                return None
        return super().send_head()

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        self.send_header("X-Content-Type-Options", "nosniff")
        super().end_headers()

    def send_json(self, code, data):
        body = json.dumps(data, ensure_ascii=False).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        path, _, query = self.path.partition("?")
        if not path.startswith("/api/"):
            return super().do_GET()
        if not self.local_request():
            return self.send_error(404)
        if path == "/api/editor":
            return self.send_json(200, {"enabled": True})
        if path == "/api/cover":
            return self.send_provider_cover(query)
        if path != "/api/isbn":
            return self.send_error(404)
        try:
            values = parse_qs(query, max_num_fields=3).get("isbn", [])
            isbn = canonical_isbn(values[0]) if len(values) == 1 else None
        except ValueError:
            isbn = None
        if not isbn:
            return self.send_json(400, {"error": "Enter a valid ISBN-10 or ISBN-13."})
        try:
            result = lookup_isbn(isbn)
        except (OSError, ValueError) as error:
            self.log_error("ISBN provider unavailable: %s", error)
            return self.send_json(502, {"error": "ISBN lookup is unavailable. You can enter the details manually."})
        if not result:
            return self.send_json(404, {"error": "No matching edition. You can enter the details manually."})
        metadata = result["metadata"]
        if result["provider"] == "Open Library" and metadata.get("cover"):
            metadata["cover"] = f"{COVERS}/b/{metadata['cover']}-L.jpg?default=false"
        return self.send_json(200, {**result, "isbn": isbn})

    def send_provider_cover(self, query):
        try:
            values = parse_qs(query, max_num_fields=1).get("url", [])
            url = values[0] if len(values) == 1 else ""
            open_library = re.fullmatch(re.escape(COVERS) + r"/b/(.+)-L\.jpg\?default=false", url)
            image = open_library_cover(open_library[1]) if open_library else goodreads_cover(url)
        except (OSError, ValueError):
            image = None
        if not image:
            return self.send_error(404)
        self.send_response(200)
        self.send_header("Content-Type", "image/jpeg")
        self.send_header("Content-Length", str(len(image)))
        self.end_headers()
        self.wfile.write(image)

    def do_POST(self):
        if not self.local_request() or self.path not in {"/api/book", "/api/delete", "/api/refresh", "/api/sync-availability"}:
            return self.send_error(404)
        if self.headers.get_content_type() != "application/json":
            return self.send_error(415)
        try:
            length = self.headers.get("Content-Length", "0")
            if not length.isascii() or not length.isdecimal() or len(length) > 7:
                raise FormError("Invalid request length.")
            size = int(length)
            limit = 3 * 1024 * 1024 if self.path == "/api/book" else 16384
            if not 0 < size <= limit:
                raise FormError("The request is too large or empty.")
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise FormError("Expected a book.")
            if self.path == "/api/sync-availability":
                return self.sync_availability()
            with LOCK:
                result = self.mutate(data)
            return self.send_json(200, result)
        except (FormError, json.JSONDecodeError, UnicodeDecodeError) as error:
            return self.send_json(400, {"error": str(error)})
        except (OSError, ValueError) as error:
            self.log_error("Catalogue update failed: %s", error)
            return self.send_json(500, {"error": "The catalogue could not be updated."})

    def sync_availability(self):
        try:
            published = fetch_published_availability()
        except (OSError, ValueError) as error:
            self.log_error("Published availability unavailable: %s", error)
            return self.send_json(502, {"error": "Could not reach published availability."})
        with LOCK:
            try:
                saved = read_json(AVAILABILITY)
            except FileNotFoundError:
                saved = {}
            snapshot = merge_published_availability(read_json(BOOKS), saved, published)
            if snapshot != saved:
                write_json(AVAILABILITY, snapshot)
        return self.send_json(200, {"updatedAt": snapshot["updatedAt"]})

    def mutate(self, data):
        books = read_json(BOOKS)
        if self.path == "/api/book":
            book = validated_book(data, books)
            previous = next((row for row in books if row["id"] == book["id"]), None)
            if previous:
                books = [book if row["id"] == book["id"] else row for row in books]
            else:
                books.append(book)
            new_cover = None
            if "coverUpload" in data:
                image = prepare_cover(book, data["coverUpload"])
                target = cover_file(book["cover"])
                if target is None:
                    raise FormError("The cover folder must be inside the catalogue.")
                if not target.exists():
                    target.parent.mkdir(exist_ok=True)
                    write_bytes(target, image)
                    new_cover = target
            try:
                write_json(BOOKS, books)
            except OSError:
                if new_cover:
                    new_cover.unlink(missing_ok=True)
                raise
            if previous:
                self.remove_unused_cover(previous.get("cover", ""), books)
            return {"id": book["id"]}

        book = next((row for row in books if row["id"] == data.get("id")), None)
        if not book:
            raise FormError("This book is no longer in the catalogue.")
        if self.path == "/api/delete":
            remaining = [row for row in books if row["id"] != book["id"]]
            write_json(BOOKS, remaining)
            self.remove_unused_cover(book.get("cover", ""), remaining)
            return {"deleted": True}

        snapshot = read_json(AVAILABILITY)
        with make_session() as session:
            result = update_book(session, book, snapshot["books"].get(book["id"], {}))
        snapshot["books"][book["id"]] = result
        if result.get("checkedAt") and not result.get("lastAttemptFailed"):
            snapshot["updatedAt"] = now()
        write_json(AVAILABILITY, snapshot)
        return result

    def remove_unused_cover(self, relative, books):
        if not relative or not MANAGED_COVER.fullmatch(relative) or any(row.get("cover") == relative for row in books):
            return
        target = cover_file(relative)
        if target:
            try:
                target.unlink(missing_ok=True)
            except OSError as error:
                self.log_error("Unused cover cleanup failed: %s", error)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--port", type=int, default=8766)
    parser.add_argument("--open", action="store_true")
    args = parser.parse_args()
    with ThreadingHTTPServer(("127.0.0.1", args.port), Handler) as server:
        url = f"http://127.0.0.1:{server.server_port}/"
        print(f"Local editor: {url}", flush=True)
        if args.open:
            Timer(0.4, webbrowser.open, args=(url,)).start()
        try:
            server.serve_forever()
        except KeyboardInterrupt:
            pass


if __name__ == "__main__":
    main()
