"""Pull the 2027 General Session bill list from le.utah.gov.

Stdlib only. Writes docs/data/bills_2027GS.json, which the site reads.
The list page is plain HTML, one <li> per bill. Bill-level pages
(/~2027/bills/static/HB0011.html) hold the full text and fiscal notes,
so they are fetched only when --detail is passed.
"""
import argparse
import html
import json
import re
import sys
import time
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

LIST_URL = "https://le.utah.gov/billlist.jsp?session=2027GS"
ROW_RE = re.compile(
    r'<LI><A HREF="(?P<url>[^"]+)" class="billlink">(?P<label>[^<]+)</A>\s*--\s*'
    r"<B>(?P<title>[^<]+)</B>\s*<I>\((?P<sponsor>[^<]*)\)</I>"
    r"<br><em>(?P<updated>[^<]+)</em></LI>",
    re.IGNORECASE,
)
USER_AGENT = "bill-discussion-starter/0.1 (contact: site maintainer)"
OUT_PATH = Path(__file__).resolve().parent.parent / "docs" / "data" / "bills_2027GS.json"


def fetch(url, delay=1.0):
    time.sleep(delay)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read().decode("utf-8", errors="replace")


def slug_for(label):
    # "H.B. 11 " -> "HB0011", "S.J.R. 3" -> "SJR0003"
    prefix, number = re.match(r"([A-Z.]+)\s*(\d+)", label.strip()).groups()
    return prefix.replace(".", "") + number.zfill(4)


def parse_list(markup):
    bills = []
    for m in ROW_RE.finditer(markup):
        label = html.unescape(m["label"]).strip()
        bills.append({
            "id": slug_for(label),
            "label": label,
            "title": html.unescape(m["title"]).strip(),
            "sponsor": html.unescape(m["sponsor"]).strip(),
            "url": m["url"],
            "legislature_updated": m["updated"].strip(),
        })
    return bills


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", help="read list HTML from a local file instead of the network")
    ap.add_argument("--out", default=str(OUT_PATH))
    args = ap.parse_args()

    markup = Path(args.source).read_text(encoding="utf-8") if args.source else fetch(LIST_URL)
    bills = parse_list(markup)
    if not bills:
        sys.exit("No bills parsed. The page layout may have changed; check ROW_RE.")

    payload = {
        "session": "2027GS",
        "source": LIST_URL,
        "scraped_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "count": len(bills),
        "bills": bills,
    }
    out = Path(args.out)
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {len(bills)} bills to {out}")


if __name__ == "__main__":
    main()
