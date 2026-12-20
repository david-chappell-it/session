"""Build scraper/seed_2027.json: the 2027-28 members and bill committees.

Used until le.utah.gov switches its own roster to the new term (scrape_people.py
checks). Run once by hand, or again if assignments change:

    python3 scraper/build_seed_2027.py

Sources:
  seats      scraper/seats_2027.csv (chamber, district, name, party), from the
             Nov 3, 2026 certified results
  House      https://house.utleg.gov/2027-utah-house-committee-assignments/
  Senate     https://senate.utah.gov/wp-content/uploads/Senate-Committee-Assignments-2027.pdf
             (needs pdftotext from poppler-utils)
  contact    https://le.utah.gov/data/legislators.json for returning members'
             phone, email and photo. New members have none until the
             Legislature posts them, so the page shows the chamber's main line.
"""
import csv
import html
import json
import re
import subprocess
import sys
import tempfile
import urllib.request
from pathlib import Path

HERE = Path(__file__).resolve().parent
SEATS = HERE / "seats_2027.csv"
OUT = HERE / "seed_2027.json"
HOUSE_URL = "https://house.utleg.gov/2027-utah-house-committee-assignments/"
SENATE_URL = "https://senate.utah.gov/wp-content/uploads/Senate-Committee-Assignments-2027.pdf"
LE_LEG = "https://le.utah.gov/data/legislators.json"
LE_COM = "https://le.utah.gov/data/committees.json"
UA = {"User-Agent": "Mozilla/5.0 (bill-discussion-board)"}

# Only committees that vote on bills during the session.
HOUSE_KEEP_SECTIONS = ("Standing Committees",)
EXTRA = ("House Rules Committee", "Senate Rules Committee")


def get(url):
    with urllib.request.urlopen(urllib.request.Request(url, headers=UA), timeout=60) as r:
        return r.read()


def norm(s):
    s = s.lower().replace("&", "and")
    return re.sub(r"[^a-z ]", "", re.sub(r"\s+", " ", s)).replace(" committee", "").strip()


def last(name):
    return re.sub(r"[^a-z-]", "", name.split()[-1].lower())


def load_seats():
    seats = []
    with SEATS.open(encoding="utf-8") as f:
        for r in csv.DictReader(f):
            seats.append({"chamber": r["chamber"], "district": int(r["district"]),
                          "name": r["name"], "party": r["party"]})
    return seats


def attach_contact(seats, le):
    """Copy phone/email/photo from le.utah.gov when it is the same person."""
    for s in seats:
        hits = [p for p in le if last(p["formatName"]) == last(s["name"])
                and p["formatName"][0].lower() == s["name"][0].lower()]
        if len(hits) > 1:
            hits = [p for p in hits if p["house"] == s["chamber"]] or hits
        p = hits[0] if len(hits) == 1 else None
        s["id"] = p["id"] if p else f"NEW-{s['chamber']}{s['district']}"
        s["phone"] = (p.get("cell") or p.get("workPhone") or p.get("homePhone") or "") if p else ""
        s["can_text"] = bool(p and p.get("cell"))
        s["email"] = p.get("email", "") if p else ""
        s["image"] = p.get("image", "") if p else ""
        s["new"] = p is None


def find(seats, chamber, token):
    """'T. Peterson' or 'Keith Grover' -> seat in that chamber."""
    token = token.replace("Sen.", "").strip()
    initial = None
    m = re.match(r"^([A-Z])\.\s+(.+)$", token)
    if m:
        initial, token = m.groups()
    pool = [s for s in seats if s["chamber"] == chamber and last(s["name"]) == last(token)]
    if initial and len(pool) > 1:
        pool = [s for s in pool if s["name"][0] == initial] or pool
    if len(pool) > 1:  # Senate PDF gives full names
        first = token.split()[0].lower()
        pool = [s for s in pool if s["name"].lower().startswith(first)] or pool
    if len(pool) != 1:
        raise LookupError(f"{chamber}: can't match '{token}' ({len(pool)} hits)")
    return pool[0]


def house_committees(seats):
    text = html.unescape(re.sub(r"<[^>]+>", "\n", get(HOUSE_URL).decode("utf-8", "replace")))
    lines = [l.strip() for l in text.splitlines() if l.strip()]
    out, section, i = [], None, 0
    while i < len(lines):
        l = lines[i]
        if l in ("Standing Committees", "Appropriations Committees", "Other Committees & Commissions"):
            section = l
        elif i + 2 < len(lines) and lines[i + 1].startswith(("Chair:", "House Chair:")) and lines[i + 2].startswith("Members:"):
            if section in HOUSE_KEEP_SECTIONS or l in EXTRA:
                members = []
                for part in lines[i + 1].split("|"):
                    pos, _, who = part.partition(":")
                    members.append((who.strip(), pos.replace("House", "").strip().lower()))
                members += [(w.strip(), "member") for w in lines[i + 2][len("Members:"):].split(",") if w.strip()]
                out.append({"name": l, "chamber": "H",
                            "members": [{"id": find(seats, "H", w)["id"], "position": p} for w, p in members]})
            i += 3
            continue
        i += 1
    return out


def senate_committees(seats):
    with tempfile.NamedTemporaryFile(suffix=".pdf") as f:
        f.write(get(SENATE_URL))
        f.flush()
        text = subprocess.run(["pdftotext", "-layout", f.name, "-"], capture_output=True, text=True, check=True).stdout
    out, cur, section = [], None, None
    for raw in text.splitlines():
        l = raw.strip()
        if not l:
            continue
        if l in ("Standing Committees", "Appropriations Subcommittees", "Other Committees"):
            section = l
            cur = None
            continue
        if l.startswith("•"):
            if cur is None:
                continue
            who = l.lstrip("• ").strip()
            pos = "member"
            if "," in who:
                who, pos = [x.strip() for x in who.split(",", 1)]
                pos = pos.lower()
            cur["members"].append({"id": find(seats, "S", who)["id"], "position": pos})
            continue
        name = l if l.startswith("Senate") else None
        keep = section == "Standing Committees" or (name in EXTRA)
        cur = {"name": name if name.endswith("Committee") else f"{name} Committee", "chamber": "S", "members": []} if (name and keep) else None
        if cur:
            out.append(cur)
    return out


def match_ids(committees, le_coms):
    """Give each committee the le.utah.gov id and exact name the bill data uses."""
    by_norm = {norm(c["description"]): c for c in le_coms if c["id"].startswith(("HST", "SST"))}
    for c in committees:
        hit = by_norm.get(norm(c["name"]))
        if not hit:
            raise LookupError(f"No le.utah.gov committee for '{c['name']}'")
        c["id"], c["name"] = hit["id"], hit["description"]


def main():
    seats = load_seats()
    le = json.loads(get(LE_LEG))["legislators"]
    le_coms = json.loads(get(LE_COM))["committees"]
    attach_contact(seats, le)
    committees = house_committees(seats) + senate_committees(seats)
    match_ids(committees, le_coms)
    OUT.write_text(json.dumps({
        "source": "house.utleg.gov + senate.utah.gov 2027 assignments; contact info from le.utah.gov",
        "legislators": seats,
        "committees": committees,
    }, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    new = sum(s["new"] for s in seats)
    print(f"Wrote {len(seats)} members ({new} new, no phone yet) and {len(committees)} committees to {OUT}")


if __name__ == "__main__":
    sys.exit(main())
