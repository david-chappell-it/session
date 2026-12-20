"""Legislators, phone numbers and committee rosters for the call tool.

Writes docs/data/legislators.json:
  {"legislators": [...], "committees": [...], "source": "...", "scraped_at": "..."}

Live source is le.utah.gov/data/legislators.json and committees.json, the files
the Legislature's own site uses. Before the 2027 term those still list the 2026
members, so scraper/seed_2027.json (built from house.utleg.gov and the Senate's
2027 committee PDF) wins until le.utah.gov catches up.
"""
import json
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "data" / "legislators.json"
SEED = Path(__file__).resolve().parent / "seed_2027.json"
LEG_URL = "https://le.utah.gov/data/legislators.json"
COM_URL = "https://le.utah.gov/data/committees.json"
USER_AGENT = "bill-discussion-board/0.2"

# Committees that hear bills during the session. Interim and appropriations
# groups don't vote on bills, so they're left out of the call tool.
BILL_COMMITTEE_PREFIXES = ("HST", "SST")


def get(url):
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read())


def phone_for(p):
    for k in ("cell", "workPhone", "homePhone"):
        if p.get(k):
            return p[k]
    return ""


def from_le():
    people = [{
        "id": p["id"],
        "name": p.get("formatName") or p.get("fullName"),
        "chamber": p["house"],
        "district": int(p["district"]),
        "party": p.get("party", ""),
        "phone": phone_for(p),
        "can_text": bool(p.get("cell")),
        "email": p.get("email", ""),
        "image": p.get("image", ""),
    } for p in get(LEG_URL)["legislators"]]
    committees = [{
        "id": c["id"],
        "name": c["description"],
        "chamber": c["id"][0],
        "members": [{"id": m["id"], "position": m.get("position", "member")} for m in c.get("members", [])],
    } for c in get(COM_URL)["committees"] if c["id"].startswith(BILL_COMMITTEE_PREFIXES)]
    return people, committees


def main():
    people, committees = from_le()
    source = "le.utah.gov"

    if SEED.exists():
        seed = json.loads(SEED.read_text(encoding="utf-8"))
        live = {(p["chamber"], p["district"]): p["name"].split()[-1].lower() for p in people}
        same = sum(1 for p in seed["legislators"]
                   if live.get((p["chamber"], p["district"])) == p["name"].split()[-1].lower())
        # le.utah.gov has switched to the new term once nearly every seat matches the seed
        if same < 0.95 * len(seed["legislators"]):
            people, committees = seed["legislators"], seed["committees"]
            source = seed.get("source", "seed_2027.json")
            print(f"Using seed: only {same}/{len(seed['legislators'])} seats match le.utah.gov")

    if len(people) < 100:
        sys.exit(f"Only {len(people)} legislators found; not overwriting.")
    OUT.write_text(json.dumps({
        "source": source,
        "scraped_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "legislators": sorted(people, key=lambda p: (p["chamber"], p["district"])),
        "committees": committees,
    }, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Wrote {len(people)} legislators and {len(committees)} committees from {source}")


if __name__ == "__main__":
    main()
