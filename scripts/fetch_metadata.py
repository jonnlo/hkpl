"""Fetch ISBN metadata and available descriptions as a JSON review report."""

import argparse
import json
from http.client import HTTPException
from pathlib import Path

from isbn_metadata import canonical_isbn, lookup_isbn


def lookup_batch(values):
    seen = set()
    for value in values:
        isbn = canonical_isbn(value)
        if not isbn:
            yield {"input": value, "status": "invalid_isbn"}
            continue
        if isbn in seen:
            continue
        seen.add(isbn)
        try:
            result = lookup_isbn(isbn)
        except (OSError, ValueError, HTTPException):
            yield {"isbn": isbn, "status": "unavailable"}
            continue
        if result is None:
            yield {"isbn": isbn, "status": "not_found"}
            continue
        yield {"isbn": isbn, "status": "found", **result}


def main(argv=None):
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("isbns", metavar="ISBN", nargs="*", help="ISBN-10 or ISBN-13")
    parser.add_argument("--file", type=Path, help="UTF-8 file with one ISBN per line")
    args = parser.parse_args(argv)
    values = args.isbns
    if args.file:
        try:
            values.extend(line.strip() for line in args.file.read_text(encoding="utf-8-sig").splitlines()
                          if line.strip())
        except (OSError, UnicodeError) as error:
            parser.error(str(error))
    if not values:
        parser.error("provide at least one ISBN as an argument or in --file")

    report = list(lookup_batch(values))
    print(json.dumps(report, indent=2))
    return int(any(row["status"] != "found" for row in report))


if __name__ == "__main__":
    raise SystemExit(main())
