"""Serve the site and its local-only editor."""

import argparse
import json
import webbrowser
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from threading import Lock, Timer
from urllib.parse import parse_qs, urlsplit
from uuid import uuid4

from catalogue import AVAILABILITY, BOOKS, ROOT, now, read_json, update_book, write_json
from hkpl_search import make_session
from isbn_metadata import COVERS, canonical_isbn, lookup_isbn


SITE_FILES = {"/", "/index.html", "/books.json", "/availability.json",
              "/assets/site.css", "/assets/app.js", "/assets/editor.js"}
LOCK = Lock()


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
    for key in ("sourceUrl", "cover"):
        if book[key]:
            try:
                url = urlsplit(book[key])
                if url.scheme != "https" or not url.hostname or url.username or url.password:
                    raise ValueError
            except ValueError as error:
                raise FormError("Use a valid HTTPS link.") from error
    if book["isbn"]:
        isbn = canonical_isbn(book["isbn"])
        if not isbn:
            raise FormError("Enter a valid ISBN-10 or ISBN-13.")
        if any(row["id"] != book["id"] and row.get("isbn") == isbn for row in books):
            raise FormError("This ISBN is already in the catalogue.")
        book["isbn"] = isbn
    if book["id"] and not any(row["id"] == book["id"] for row in books):
        raise FormError("This book is no longer in the catalogue.")
    book["id"] = book["id"] or uuid4().hex
    return book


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

    def do_POST(self):
        if not self.local_request() or self.path not in {"/api/book", "/api/delete", "/api/refresh"}:
            return self.send_error(404)
        if self.headers.get_content_type() != "application/json":
            return self.send_error(415)
        try:
            length = self.headers.get("Content-Length", "0")
            if not length.isascii() or not length.isdecimal() or len(length) > 5:
                raise FormError("Invalid request length.")
            size = int(length)
            if not 0 < size <= 16384:
                raise FormError("The request is too large or empty.")
            data = json.loads(self.rfile.read(size))
            if not isinstance(data, dict):
                raise FormError("Expected a book.")
            with LOCK:
                result = self.mutate(data)
            return self.send_json(200, result)
        except (FormError, json.JSONDecodeError, UnicodeDecodeError) as error:
            return self.send_json(400, {"error": str(error)})
        except (OSError, ValueError) as error:
            self.log_error("Catalogue update failed: %s", error)
            return self.send_json(500, {"error": "The catalogue could not be updated."})

    def mutate(self, data):
        books = read_json(BOOKS)
        if self.path == "/api/book":
            book = validated_book(data, books)
            if any(row["id"] == book["id"] for row in books):
                books = [book if row["id"] == book["id"] else row for row in books]
            else:
                books.append(book)
            write_json(BOOKS, books)
            return {"id": book["id"]}

        book = next((row for row in books if row["id"] == data.get("id")), None)
        if not book:
            raise FormError("This book is no longer in the catalogue.")
        if self.path == "/api/delete":
            write_json(BOOKS, [row for row in books if row["id"] != book["id"]])
            return {"deleted": True}

        snapshot = read_json(AVAILABILITY)
        with make_session() as session:
            result = update_book(session, book, snapshot["books"].get(book["id"], {}))
        snapshot["books"][book["id"]] = result
        if result.get("checkedAt") and not result.get("lastAttemptFailed"):
            snapshot["updatedAt"] = now()
        write_json(AVAILABILITY, snapshot)
        return result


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
