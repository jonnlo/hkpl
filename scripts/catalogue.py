"""Read and write the curated catalogue and the generated HKPL snapshot."""

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile

import requests

from hkpl_search import lookup_book


ROOT = Path(__file__).resolve().parent.parent
BOOKS = ROOT / "books.json"
AVAILABILITY = ROOT / "availability.json"


def read_json(path):
    return json.loads(path.read_text(encoding="utf-8"))


def write_json(path, value):
    write_bytes(path, (json.dumps(value, ensure_ascii=False, indent=2) + "\n").encode("utf-8"))


def write_bytes(path, data):
    with NamedTemporaryFile(dir=path.parent, suffix=".tmp", delete=False) as output:
        temporary = Path(output.name)
        try:
            output.write(data)
            output.close()
            os.replace(temporary, path)
        finally:
            temporary.unlink(missing_ok=True)


def now():
    return datetime.now(timezone.utc).isoformat(timespec="seconds")


def identity(book):
    return [book.get(key, "") for key in ("title", "author", "isbn")]


def update_book(session, book, previous):
    signature = identity(book)
    try:
        result = lookup_book(session, book)
    except (requests.RequestException, ValueError) as error:
        print(f"HKPL check failed for {book['title']!r}: {error}", flush=True)
        result = previous if previous.get("identity") == signature else {}
        return {**result, "identity": signature, "lastAttemptFailed": True}
    return {**result, "identity": signature, "checkedAt": now(), "lastAttemptFailed": False}
