"""Read print holdings from the HKPL catalogue's public search results."""

import re
import time
import unicodedata
from urllib.parse import urljoin, urlsplit

import requests
from bs4 import BeautifulSoup, Tag
from requests.adapters import HTTPAdapter
from urllib3.util.retry import Retry

from isbn_metadata import canonical_isbn


BASE_URL = "https://webcat.hkpl.gov.hk"
SEARCH_URL = f"{BASE_URL}/search/query"


def make_session():
    session = requests.Session()
    session.headers.update({
        "Accept-Language": "en-US,en;q=0.9,zh-HK;q=0.8",
        "User-Agent": "HKPLReadingList/1.0",
    })
    retry = Retry(
        total=2, backoff_factor=1.5, status_forcelist=(429, 500, 502, 503, 504),
        allowed_methods=("GET",), raise_on_status=False,
    )
    session.mount("https://", HTTPAdapter(max_retries=retry))
    return session


def normalize(value):
    text = unicodedata.normalize("NFKC", value or "").casefold()
    return " ".join(re.findall(r"\w+", text))


def text(node):
    return node.get_text(" ", strip=True) if node else ""


def first_int(value):
    match = re.search(r"\d+", value)
    return int(match.group()) if match else 0


def parse_results(html):
    # Selectors and holdings parsing adapted from hkpl-local-app/hkpl_search.py.
    soup = BeautifulSoup(html, "html.parser")
    results = []
    for record in soup.select("ul.records > li.record"):
        link = record.select_one("a.title")
        if not isinstance(link, Tag):
            raise ValueError("An HKPL result has no title link")
        url = urljoin(BASE_URL, link.get("href", ""))
        target = urlsplit(url)
        if target.scheme != "https" or target.netloc != "webcat.hkpl.gov.hk":
            raise ValueError("Unexpected HKPL record URL")
        image = record.select_one(".recordImage")
        icon = record.select_one(".formatImage img")
        if not icon or "alt" not in icon.attrs:
            raise ValueError("An HKPL result has no format")
        availability = text(record.select_one(".availabilityTotal"))
        fields = {}
        for row in record.select(".itemSearchResultFields tr"):
            cells = row.select("td")
            if len(cells) >= 2:
                fields[text(cells[0]).rstrip(":：")] = text(cells[1])
        locations = []
        for row in record.select("li.locationAvailability"):
            library = text(row.select_one(".availabilityLocation"))
            count = first_int(text(row.select_one(".availabilityCount")))
            if library and count:
                locations.append({"library": library, "count": count})
        results.append({
            "title": text(link),
            "author": text(record.select_one("a.author")),
            "isbn": canonical_isbn(str(image.get("data-isbn", ""))) if image else None,
            "format": str(icon["alt"]).strip().casefold(),
            "url": url,
            "count": first_int(availability) if availability else None,
            "locations": locations,
            "callNumber": fields.get("索書號") or fields.get("Call number") or fields.get("Call Number") or "",
        })
    if not results:
        message = soup.get_text(" ", strip=True).casefold()
        no_results = re.search(
            r"no (?:search )?(?:results?|records?|matches) (?:found|were found)|"
            r"your search (?:did not|didn't) (?:return|match)|"
            r"(?:沒有|找不到|未找到).{0,12}(?:搜尋結果|符合|記錄)",
            message,
        )
        if not no_results and not soup.select_one("ul.records"):
            raise ValueError("HKPL returned an unrecognized search page")
    return results


def search(session, term, field):
    response = session.get(
        SEARCH_URL,
        params={"match_1": "MUST", "field_1": field, "term_1": term, "theme": "WEB"},
        timeout=(8, 20),
    )
    response.raise_for_status()
    destination = urlsplit(response.url).hostname
    if destination != "webcat.hkpl.gov.hk":
        raise ValueError(f"HKPL redirected outside the catalogue (destination: {destination or 'unknown'})")
    return parse_results(response.text)


def same_work(book, record):
    wanted_title = normalize(book["title"])
    found_title = normalize(record["title"].split(" /", 1)[0])
    book_author = re.sub(r"(?:^|,\s*)[^,()]+\s*\(translator\)", "", book.get("author", ""), flags=re.I)
    wanted_author = set(normalize(book_author).split())
    found_author = set(normalize(record["author"]).split())
    if not wanted_author or not wanted_author <= found_author:
        return False
    return wanted_title == found_title or (
        normalize(book["title"].split(":", 1)[0]) == normalize(record["title"].split(" /", 1)[0].split(":", 1)[0])
        and len(wanted_title.split()) > 1
    )


def lookup_book(session, book):
    isbn = book.get("isbn")
    if isbn:
        exact = [
            row for row in search(session, isbn, "isbn")
            if row["format"] == "book" and row["isbn"] == isbn
        ]
        if exact:
            # Several catalogue records can share the same ISBN.
            return holdings(max(exact, key=lambda row: row["count"] if row["count"] is not None else -1))
        time.sleep(1)
    for row in search(session, book["title"], "t"):
        if row["format"] == "book" and same_work(book, row):
            return holdings(row)
    return {"status": "missing"}


def holdings(row):
    if row["count"] is None or (row["count"] > 0 and not row["locations"]):
        raise ValueError("HKPL returned incomplete availability data")
    return {
        "status": "available" if row["count"] else "unavailable",
        "count": row["count"],
        "locations": row["locations"],
        "url": row["url"],
        "callNumber": row["callNumber"],
        "matchedIsbn": row["isbn"],
    }


def smoke():
    samples = (
        ("Ways of Seeing", "9780140135152"),
        ("Why We Sleep", "9781501144318"),
        ("香港三部曲", "9780193999183"),
    )
    books_with_branches = 0
    with make_session() as session:
        for title, isbn in samples:
            rows = search(session, isbn, "isbn")
            exact = next((row for row in rows if row["format"] == "book" and row["isbn"] == isbn), None)
            if not exact:
                raise SystemExit(f"No exact print match for {title} ({isbn})")
            result = holdings(exact)
            books_with_branches += bool(result["locations"])
            print(f"{title}: {result['count']} copies across {len(result['locations'])} branches", flush=True)
            time.sleep(1)
    if not books_with_branches:
        raise SystemExit("None of the known records returned branch availability")


if __name__ == "__main__":
    smoke()
