"""Refresh the published availability snapshot."""

import argparse
import time

from catalogue import AVAILABILITY, BOOKS, identity, now, read_json, update_book, write_json
from hkpl_search import make_session


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--changed-only", action="store_true", help="Only check new, changed or failed titles")
    args = parser.parse_args()
    books = read_json(BOOKS)
    snapshot = read_json(AVAILABILITY)
    previous = snapshot["books"]
    results = {}
    failures = 0
    successes = 0
    with make_session() as session:
        for book in books:
            old = previous.get(book["id"], {})
            if args.changed_only and old.get("identity") == identity(book) and not old.get("lastAttemptFailed"):
                results[book["id"]] = old
                continue
            result = update_book(session, book, old)
            results[book["id"]] = result
            failures += bool(result["lastAttemptFailed"])
            successes += not result["lastAttemptFailed"]
            time.sleep(1)
    snapshot = {"updatedAt": now() if successes else snapshot["updatedAt"], "books": results}
    write_json(AVAILABILITY, snapshot)
    print(f"{successes} checks succeeded, {failures} failed, {len(books) - successes - failures} reused.", flush=True)
    if failures:
        print(f"::warning::{failures} HKPL checks failed. The last successful results were preserved.", flush=True)


if __name__ == "__main__":
    main()
