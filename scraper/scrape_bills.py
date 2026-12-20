"""Pull the 2027 General Session bill list from le.utah.gov.

Stdlib only. Writes docs/data/bills_2027GS.json, which the site reads.

Two sources:
  1. billlist.jsp, plain HTML, one <li> per bill.
  2. /data/2027GS/<ID>.json, the same file the Legislature's own bill page loads.
     It carries the staff-written "General Description" and "Highlighted
     Provisions", subjects and last action. These feed the summarizer.

Every run refetches each bill's JSON, because a committee referral or a new
hearing does not always change the list date. Summaries already in the output
file are kept.
"""
import argparse
import html
import json
import re
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

SESSION = "2027GS"
BASE = "https://le.utah.gov"
LIST_URL = f"{BASE}/billlist.jsp?session={SESSION}"
DETAIL_URL = BASE + "/data/{session}/{id}.json"
ROW_RE = re.compile(
    r'<LI><A HREF="(?P<url>[^"]+)" class="billlink">(?P<label>[^<]+)</A>\s*--\s*'
    r"<B>(?P<title>[^<]+)</B>\s*<I>\((?P<sponsor>[^<]*)\)</I>"
    r"<br><em>(?P<updated>[^<]+)</em></LI>",
    re.IGNORECASE,
)
USER_AGENT = "bill-discussion-board/0.2"
OUT_PATH = Path(__file__).resolve().parent.parent / "docs" / "data" / f"bills_{SESSION}.json"
KEEP = ("summary", "summary_model", "summary_source_hash", "summary_at")


def fetch(url, delay=0.5):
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


def plain(text):
    text = re.sub(r"<[^>]+>", " ", text or "")
    return re.sub(r"\s+", " ", html.unescape(text)).strip()


def provisions(raw):
    # "This bill:<hr><ltbullet>defines ...<ltbullet>requires ..." -> ["defines ...", "requires ..."]
    if not raw:
        return []
    parts = re.split(r"<ltbullet>|<hr>", raw)
    items = [plain(p) for p in parts]
    return [p for p in items if p and p.lower().rstrip(":") != "this bill"]


# Where the bill sits, from its last non-fiscal action. The fiscal-note steps
# (LFA1..LFA4) move the "owner" to staff, which says nothing about the next vote.
STAFF = ("Legislative Fiscal", "Version Sponsor", "Released")


def stage_for(d):
    owner = ""
    for a in d.get("actionHistoryList") or []:
        if a.get("actionClass") == "F" or a.get("owner", "").startswith(STAFF):
            continue
        owner = a.get("owner") or owner
    owner = owner or d.get("lastActionOwner") or ""
    chamber = "H" if owner.startswith("House") or owner == "Clerk of the House" else (
        "S" if owner.startswith("Senate") else "")

    if "file for bills not passed" in owner:
        kind = "dead"
    elif owner.startswith("Lieutenant Governor"):
        kind = "law"
    elif "Governor" in owner or "Enrolling" in owner:
        kind = "governor"
    elif owner == "Conference Committee":
        kind = "floor"
    elif "Committee" in owner:
        kind = "committee"
    elif "Calendar" in owner or owner in ("House Speaker", "Senate President"):
        kind = "floor"
    elif owner in ("Clerk of the House", "Senate Secretary") or owner.startswith("Waiting for Introduction"):
        kind = "introduced"
        if owner.endswith("House"):
            chamber = "H"
        elif owner.endswith("Senate"):
            chamber = "S"
    else:
        kind = "drafting"  # numbered, not yet read in

    hearing = None
    for g in d.get("agendaList") or []:
        if g.get("upcomming"):
            hearing = {"date": g.get("mtgDate", "")[:16], "place": g.get("mtgPlace", ""),
                       "committee": g.get("committeeName", ""), "committee_id": g.get("committeeID", "")}
            break
    return {"kind": kind, "chamber": chamber, "place": owner, "hearing": hearing}


def parse_detail(d):
    versions = d.get("billVersionList") or []
    active = next((v for v in versions if v.get("activeVersion")), versions[-1] if versions else {})
    return {
        "description": plain(d.get("generalProvisions")),
        "provisions": provisions(d.get("highlightedProvisions")),
        "appropriations": plain(d.get("moniesAppropriated")),
        "floor_sponsor": d.get("floorSponsorName") or "",
        "subjects": [s["description"] for s in active.get("subjectList") or [] if s.get("description")],
        "last_action": plain(d.get("lastAction")),
        "last_action_date": d.get("lastActionDate") or "",
        "stage": stage_for(d),
    }


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--source", help="read list HTML from a local file instead of the network")
    ap.add_argument("--out", default=str(OUT_PATH))
    ap.add_argument("--no-detail", action="store_true", help="skip the per-bill JSON")
    ap.add_argument("--quick", action="store_true",
                    help="skip bills whose list date did not change (status and hearings can go stale)")
    args = ap.parse_args()

    markup = Path(args.source).read_text(encoding="utf-8") if args.source else fetch(LIST_URL, 0)
    bills = parse_list(markup)
    if not bills:
        sys.exit("No bills parsed. The page layout may have changed; check ROW_RE.")

    out = Path(args.out)
    old = {}
    if out.exists():
        old = {b["id"]: b for b in json.loads(out.read_text(encoding="utf-8")).get("bills", [])}

    fetched = 0
    for bill in bills:
        prev = old.get(bill["id"], {})
        for k in KEEP:
            if k in prev:
                bill[k] = prev[k]
        unchanged = prev.get("legislature_updated") == bill["legislature_updated"] and "stage" in prev
        if args.no_detail or (unchanged and args.quick):
            for k in ("description", "provisions", "appropriations", "floor_sponsor",
                      "subjects", "last_action", "last_action_date", "stage"):
                if k in prev:
                    bill[k] = prev[k]
            continue
        try:
            bill.update(parse_detail(json.loads(fetch(DETAIL_URL.format(session=SESSION, id=bill["id"])))))
            fetched += 1
        except (urllib.error.URLError, json.JSONDecodeError, TimeoutError) as err:
            print(f"  {bill['id']}: detail fetch failed ({err}), keeping old data", file=sys.stderr)
            for k in ("description", "provisions", "subjects", "stage"):
                if k in prev:
                    bill[k] = prev[k]

    payload = {
        "session": SESSION,
        "source": LIST_URL,
        "scraped_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "count": len(bills),
        "bills": bills,
    }
    out.parent.mkdir(parents=True, exist_ok=True)
    out.write_text(json.dumps(payload, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {len(bills)} bills to {out} ({fetched} detail pages fetched)")


if __name__ == "__main__":
    main()
