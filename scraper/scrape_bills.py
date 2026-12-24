"""Pull the 2027 General Session bills from the Legislature's developer API.

Stdlib only. Writes docs/data/bills_2027GS.json, which the site reads.

The bill list says when each bill last changed, so a normal run only refetches
those. --full refetches everything, because a new hearing does not always change
that time. Summaries already in the output file are kept.

Needs LEG_API_TOKEN.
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

import legapi

SESSION = "2027GS"
BASE = "https://le.utah.gov"
USER_AGENT = legapi.USER_AGENT
ROOT = Path(__file__).resolve().parent.parent
OUT_PATH = ROOT / "docs" / "data" / f"bills_{SESSION}.json"
KEEP = ("summary", "briefing", "contention", "likely_committees",
        "summary_model", "summary_source_hash", "summary_at",
        "summary_text_hash", "summary_doc_url", "summary_fails", "updates", "briefing_checked", "background")


def fetch(url, delay=0.5):
    time.sleep(delay)
    req = urllib.request.Request(url, headers={"User-Agent": USER_AGENT})
    with urllib.request.urlopen(req, timeout=30) as resp:
        return resp.read()


def slug_for(number):
    # "HB0011" -> "HB0011", "HCR001" -> "HCR0001" (the ids votes are stored under)
    prefix, n = re.match(r"([A-Z]+)0*(\d+)", number).groups()
    return prefix + n.zfill(4)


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


def chamber_of(owner):
    if owner.startswith("House") or owner == "Clerk of the House" or owner.endswith("in the House"):
        return "H"
    if owner.startswith("Senate") or owner.endswith("in the Senate"):
        return "S"
    return ""


# Steps every bill can take. The page draws these as a row of arrows.
#  0 numbered and public   1 origin Rules   2 origin committee   3 origin floor
#  4 second chamber committee   5 second chamber floor   6 governor   7 law
def stage_for(d, bill_id):
    origin = "S" if bill_id.startswith("S") else "H"
    step, owner, status, status_date, dead = 0, "", "", "", False
    for a in d.get("actionHistoryList") or []:
        own = a.get("owner") or ""
        if a.get("actionClass") == "F" or own.startswith(STAFF):
            continue
        owner = own or owner
        status, status_date = plain(a.get("description")), (a.get("actionDate") or "")[:10]
        c = chamber_of(own)
        if "file for bills not passed" in own:
            dead = True
        elif own.startswith("Lieutenant Governor"):
            step = max(step, 7)
        elif "Governor" in own or "Enrolling" in own:
            step = max(step, 6)
        elif c and c != origin:
            step = max(step, 5 if "Calendar" in own else 4)
        elif c == origin:
            if own.endswith("Rules Committee"):
                step = max(step, 1)
            elif "Committee" in own and own != "Conference Committee":
                step = max(step, 2)
            elif "Calendar" in own:
                step = max(step, 3)

    # Which body votes next, so the page knows who to call.
    where = chamber_of(owner) or origin
    if dead:
        kind = "dead"
    elif step == 7:
        kind = "law"
    elif step == 6:
        kind = "governor"
    elif owner.endswith("Committee") and owner != "Conference Committee":
        kind = "committee"
    elif "Calendar" in owner or owner in ("House Speaker", "Senate President", "Conference Committee"):
        kind = "floor"
    else:
        # numbered, or received by the clerk/secretary: Rules decides where it goes
        kind = "committee"
        owner = ("House" if where == "H" else "Senate") + " Rules Committee"

    hearing = None
    for g in d.get("agendaList") or []:
        if g.get("upcomming"):
            hearing = {"date": g.get("mtgDate", "")[:16], "place": g.get("mtgPlace", ""),
                       "committee": g.get("committeeName", ""), "committee_id": g.get("committeeID", "")}
            break
    return {"kind": kind, "chamber": where, "origin": origin, "step": step, "place": owner,
            "status": status or "Not yet numbered", "status_date": status_date, "hearing": hearing}


def history(d):
    """What has happened, oldest first, with recorded votes."""
    out = []
    for a in d.get("actionHistoryList") or []:
        own = a.get("owner") or ""
        if a.get("actionClass") == "F" or own.startswith(STAFF):
            continue
        item = {"date": (a.get("actionDate") or "")[:10], "text": plain(a.get("description"))}
        yeas_nays = a.get("voteStr") or ""
        if yeas_nays and not yeas_nays.startswith("0-0"):
            item["vote"] = yeas_nays  # "yeas-nays-absent"
        out.append(item)
    return out


def records(d):
    """Hearings, floor recordings, recommendations and every document."""
    hearings = [{
        "date": (g.get("mtgDate") or "")[:16], "committee": g.get("committeeName", ""),
        "agenda": BASE + g["agendaURL"] if g.get("agendaURL") else "",
        "minutes": BASE + g["minutesURL"] if g.get("minutesURL") else "",
    } for g in d.get("agendaList") or []]
    debates = [{"date": f.get("sessionDate", ""), "chamber": f.get("house", ""),
                "url": f"{BASE}/av/floorArchive.jsp?markerID={f['markerID']}"}
               for f in d.get("floorDebateList") or [] if f.get("markerID")]
    documents = []
    for v in d.get("billVersionList") or []:
        for x in v.get("billDocs") or []:
            url = x.get("url", "")
            if not url or url.endswith(".xml"):
                continue
            kind = url.rsplit(".", 1)[-1].upper()
            documents.append({"name": f"{x.get('shortDesc') or x.get('fileType')} ({kind})",
                              "url": url if url.startswith("http") else BASE + url.replace(" ", "%20")})
    return {"hearings": hearings, "debates": debates, "documents": documents,
            "recommended_by": [c["name"] for c in d.get("recommendingCommitteeList") or [] if c.get("name")]}


def parse_detail(d, bill_id):
    versions = d.get("billVersionList") or []
    active = next((v for v in versions if v.get("activeVersion")), versions[-1] if versions else {})
    docs = active.get("billDocs") or []
    return {
        "label": d.get("billNumberShort") or bill_id,
        "title": plain(d.get("shortTitle")),
        "sponsor": d.get("primeSponsorName") or "",
        "sponsor_id": d.get("primeSponsor") or "",
        "floor_sponsor": d.get("floorSponsorName") or "",
        "floor_sponsor_id": d.get("floorSponsor") or "",
        "cosponsors": [c.get("name") or c.get("id") for c in active.get("coSponsorList") or []],
        "description": plain(d.get("generalProvisions")),
        "provisions": provisions(d.get("highlightedProvisions")),
        "appropriations": plain(d.get("moniesAppropriated")),
        "subjects": [s["description"] for s in active.get("subjectList") or [] if s.get("description")],
        "last_action": plain(d.get("lastAction")),
        "last_action_date": d.get("lastActionDate") or "",
        "stage": stage_for(d, bill_id),
        "history": history(d),
        **records(d),
        "sections": len(active.get("sectionAffectedList") or []),
        "doc_url": next((BASE + x["url"] for x in docs if x.get("url", "").endswith(".xml")), ""),
        "fiscal_note_url": next((x["url"] for x in docs if x.get("fileType") == "PubFN" and x.get("url", "").endswith(".html")), ""),
    }


def text_stats(bill, prev):
    """Word count of the bill text, plus the first part of it for search.
    The XML only changes with a new version, so reuse the old count when the URL is the same."""
    if prev.get("doc_url") == bill.get("doc_url") and prev.get("words", 0) > 50:
        return {"words": prev["words"]}
    if not bill.get("doc_url"):
        return {}
    raw = fetch(bill["doc_url"].replace(" ", "%20"), 0.3)
    enc = "utf-16" if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8"
    text = raw.decode(enc, errors="replace")
    return {"words": len(plain(text).split())}


def roster():
    """Everyone who might sponsor: {id: (chamber, name, party)}."""
    seed = json.loads((ROOT / "scraper" / "seed_2027.json").read_text(encoding="utf-8"))["legislators"]
    people = {p["id"]: (p["chamber"], p["name"], p["party"]) for p in seed}
    for p in legapi.get("legislators")["legislators"]:
        people[p["id"]] = (p["house"], p["formatName"], p["party"])
    return people


def party_of(bill, people):
    if bill.get("sponsor_id") in people:
        return people[bill["sponsor_id"]][2]
    m = re.match(r"(Rep|Sen)\.\s+([^,]+),\s*(\S)?", bill.get("sponsor", ""))
    if not m:
        return ""
    ch, lastname, init = ("S" if m[1] == "Sen" else "H"), m[2].strip().split()[-1].lower(), (m[3] or "").lower()
    hits = {p[2] for p in people.values() if p[0] == ch and p[1].split()[-1].lower() == lastname
            and (not init or p[1][0].lower() == init)}
    return hits.pop() if len(hits) == 1 else ""


# The API doesn't say which committee opened a bill file, so this is copied from the
# state's "Committee Bill Files Opened" list (as of September 21, 2026).
COMMITTEE_BILLS = {
    "Large Data Center Amendments": "Economic Development",
    "Food Recovery Amendments": "Natural Resources",
    "Speedy Trial Amendments": "Law Enforcement",
    "Revisor's Technical Corrections to Utah Code": "Legislative Management",
    "Revisor's Supplemental Corrections to Utah Code": "Legislative Management",
}


def drafts(listed, people):
    """Bills still being drafted: a title and a sponsor, no number or text yet."""
    out = []
    for f in legapi.get(f"bills/{SESSION}/filelist"):
        if f.get("trackingID") in listed:
            continue
        who = people.get(f.get("sponsor"))
        first, _, last = who[1].rpartition(" ") if who else ("", "", "")
        out.append({"id": f.get("trackingID"), "title": plain(f.get("shortTitle")),
                    "sponsor": f"{'Sen' if who[0] == 'S' else 'Rep'}. {last}, {first}" if who else "",
                    "sponsor_id": f.get("sponsor", ""), "chamber": who[0] if who else "",
                    "sponsor_party": who[2] if who else ""})
        if not who and out[-1]["title"] in COMMITTEE_BILLS:
            out[-1]["committee"] = COMMITTEE_BILLS[out[-1]["title"]]
    return sorted(out, key=lambda d: d["title"])


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--full", action="store_true", help="refetch every bill, not just changed ones")
    ap.add_argument("--out", default=str(OUT_PATH))
    args = ap.parse_args()

    listed = legapi.get(f"bills/{SESSION}/billlist")
    if not listed:
        sys.exit("The API returned no bills; not overwriting.")

    out = Path(args.out)
    old = {}
    if out.exists():
        old = {b["id"]: b for b in json.loads(out.read_text(encoding="utf-8")).get("bills", [])}

    people = roster()
    bills, fetched = [], 0
    for row in listed:
        bill_id = slug_for(row["number"])
        prev = old.get(bill_id, {})
        updated = f"{row.get('updatetime', '')}|{row.get('lastActionTime', '')}"
        bill = dict(prev)
        if args.full or prev.get("updated") != updated or "documents" not in prev:
            try:
                d = legapi.get(f"bills/{SESSION}/{row['number']}")
                bill = {"id": bill_id, **{k: prev[k] for k in KEEP if k in prev},
                        "url": prev.get("url") or f"{BASE}/~2027/bills/static/{row['number']}.html",
                        "updated": updated, **parse_detail(d, bill_id)}
                bill.update(text_stats(bill, prev))
                fetched += 1
            except (urllib.error.URLError, json.JSONDecodeError, TimeoutError) as err:
                print(f"  {bill_id}: fetch failed ({err}), keeping old data", file=sys.stderr)
        if not bill:
            continue
        party = party_of(bill, people)
        if party:
            bill["sponsor_party"] = party
        bills.append(bill)

    # Passed bills: when, what the governor did, and when the law takes effect
    passed = {slug_for(p["number"]): p for p in legapi.get(f"bills/{SESSION}/passedlist").get("passedbills", [])}
    for bill in bills:
        p = passed.get(bill["id"])
        if p:
            bill["passed"] = {"date": (p.get("datepassed") or "")[:10], "governor": p.get("govaction", ""),
                              "governor_date": (p.get("govactiondate") or "")[:10],
                              "effective": (p.get("effectivedate") or "")[:10]}

    payload = {
        "session": SESSION,
        "source": f"{BASE}/data/developer.htm",
        "scraped_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "count": len(bills),
        "bills": sorted(bills, key=lambda b: b["id"]),
        "drafts": drafts({r.get("trackingID") for r in listed}, people),
    }
    wrote = legapi.write_if_changed(out, payload)
    print(f"{len(bills)} bills, {len(payload['drafts'])} drafts, {fetched} refetched" + ("" if wrote else " (no change)"))


if __name__ == "__main__":
    main()
