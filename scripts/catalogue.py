"""Read and write the curated catalogue and the generated HKPL snapshot."""

import json
import os
from datetime import datetime, timezone
from pathlib import Path
from tempfile import NamedTemporaryFile
from urllib.request import Request, urlopen

import requests

from hkpl_search import lookup_book


ROOT = Path(__file__).resolve().parent.parent
BOOKS = ROOT / "books.json"
AVAILABILITY = ROOT / "availability.json"
PUBLISHED_AVAILABILITY = "https://jonnlo.github.io/hkpl/availability.json"
PUBLISHED_LIMIT = 8 * 1024 * 1024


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


def fetch_published_availability():
    request = Request(PUBLISHED_AVAILABILITY, headers={
        "Accept": "application/json",
        "Cache-Control": "no-cache",
    })
    with urlopen(request, timeout=5) as response:
        payload = response.read(PUBLISHED_LIMIT + 1)
    if len(payload) > PUBLISHED_LIMIT:
        raise ValueError("Published availability is too large")
    snapshot = json.loads(payload)
    if not isinstance(snapshot, dict) or not isinstance(snapshot.get("books"), dict):
        raise ValueError("Invalid published availability snapshot")
    updated = snapshot.get("updatedAt")
    if updated is not None:
        if not isinstance(updated, str):
            raise ValueError("Invalid published availability timestamp")
        datetime.fromisoformat(updated.replace("Z", "+00:00"))
    return snapshot


def timestamp(value):
    try:
        parsed = datetime.fromisoformat(value.replace("Z", "+00:00"))
        return parsed.replace(tzinfo=timezone.utc) if parsed.tzinfo is None else parsed
    except (AttributeError, TypeError, ValueError):
        return datetime.min.replace(tzinfo=timezone.utc)


def merge_published_availability(books, saved, published):
    results = dict(saved.get("books", {}))
    matched = False
    for book in books:
        row = published["books"].get(book["id"])
        if isinstance(row, dict) and row.get("identity") == identity(book):
            local = results.get(book["id"], {})
            if not isinstance(local, dict) or local.get("identity") != identity(book):
                local = {}
            local_time, remote_time = timestamp(local.get("checkedAt")), timestamp(row.get("checkedAt"))
            if remote_time < local_time:
                if row.get("lastAttemptFailed") and not row.get("checkedAt") and timestamp(published.get("updatedAt")) >= local_time:
                    results[book["id"]] = {**local, "lastAttemptFailed": True}
                continue
            if remote_time == local_time and local:
                results[book["id"]] = {**local, "lastAttemptFailed": bool(
                    local.get("lastAttemptFailed") or row.get("lastAttemptFailed"))}
            else:
                results[book["id"]] = row
            matched = True
    return {
        **saved,
        "updatedAt": max((saved.get("updatedAt"), published.get("updatedAt") if matched else None),
                         key=timestamp),
        "books": results,
    }


def update_book(session, book, previous):
    signature = identity(book)
    try:
        result = lookup_book(session, book)
    except (requests.RequestException, ValueError) as error:
        print(f"HKPL check failed for {book['title']!r}: {error}", flush=True)
        result = previous if previous.get("identity") == signature else {}
        return {**result, "identity": signature, "lastAttemptFailed": True}
    return {**result, "identity": signature, "checkedAt": now(), "lastAttemptFailed": False}
