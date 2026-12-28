"""Legislators, committees and the Capitol schedule, from the developer API.

Writes docs/data/legislators.json:
  {"legislators": [...], "committees": [...], "schedule": [...], "source": "...", "scraped_at": "..."}

Before the 2027 term the API still lists the 2026 members, so
scraper/seed_2027.json (built from house.utleg.gov and the Senate's 2027
committee PDF) wins until the API catches up.

--schedule refreshes only committees' meeting times and the Capitol schedule,
which the API allows more often than the legislator list.

Needs LEG_API_TOKEN.
"""
import html
import json
import re
import sys
from datetime import datetime, timezone
from pathlib import Path

import legapi

ROOT = Path(__file__).resolve().parent.parent
OUT = ROOT / "docs" / "data" / "legislators.json"
SEED = Path(__file__).resolve().parent / "seed_2027.json"
ABOUT = ("position", "profession", "counties", "serviceStart", "education", "professionalAffiliations",
         "recognitionsAndHonors", "bio", "twitter", "facebook", "instagram", "linkedin",
         "legislation", "demographic", "FinanceReport", "CofI", "committees")

# Committees that hear bills during the session. Interim and appropriations
# groups don't vote on bills, so they're left out of the call tool.
BILL_COMMITTEE_PREFIXES = ("HST", "SST")


def phone_for(p):
    for k in ("cell", "workPhone", "homePhone"):
        if p.get(k):
            return p[k]
    return ""


def about(p):
    """Everything else the API knows about a legislator."""
    out = {k: p[k] for k in ABOUT if p.get(k)}
    if "bio" in out:
        out["bio"] = re.sub(r"\s+", " ", html.unescape(re.sub(r"<[^>]+>", " ", out["bio"]))).strip()
        if out["bio"].lower() in ("true", "false"):  # a flag, not a biography
            del out["bio"]
    if "CofI" in out:  # conflict of interest forms
        out["CofI"] = [x["url"] for x in out["CofI"] if x.get("url")]
    if "committees" in out:
        out["committees"] = [c["name"] for c in out["committees"] if c.get("name")]
    return out


def from_committees():
    return [{
        "id": c["id"],
        "name": c["description"],
        "chamber": c["id"][0],
        "members": [{"id": m["id"], "position": m.get("position", "member")} for m in c.get("members", [])],
        "meetings": [{"time": m["mtgTime"][:16], "place": m.get("mtgPlace", "")} for m in c.get("meetings", [])],
    } for c in legapi.get("committees")["committees"] if c["id"].startswith(BILL_COMMITTEE_PREFIXES)]


def from_api():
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
        **about(p),
    } for p in legapi.get("legislators")["legislators"]]
    committees = from_committees()
    return people, committees


def schedule():
    """Upcoming floor time and committee meetings. The API marks times with a Z,
    but they are Utah clock times, so the Z is dropped."""
    out = []
    for x in legapi.get("legcal")["items"]:
        name = x.get("committee") or x.get("item")
        time = (x.get("mtgTime") or x.get("itemTime") or "")[:16]
        if name and time:
            out.append({"name": name, "time": time, "place": x.get("mtgPlace", ""), "link": x.get("link", "")})
    return sorted(out, key=lambda x: (x["time"], x["name"]))


def refresh_schedule():
    data = json.loads(OUT.read_text(encoding="utf-8"))
    if data["source"] == "le.utah.gov":  # seed rosters have no meeting times to replace
        data["committees"] = from_committees()
    data["schedule"] = schedule()
    data["scraped_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
    legapi.write_if_changed(OUT, data)
    print(f"{len(data['schedule'])} items on the schedule")


def main():
    if "--schedule" in sys.argv:
        return refresh_schedule()
    people, committees = from_api()
    source = "le.utah.gov"

    if SEED.exists():
        seed = json.loads(SEED.read_text(encoding="utf-8"))
        live = {(p["chamber"], p["district"]): p["name"].split()[-1].lower() for p in people}
        same = sum(1 for p in seed["legislators"]
                   if live.get((p["chamber"], p["district"])) == p["name"].split()[-1].lower())
        # The API has switched to the new term once nearly every seat matches the seed
        if same < 0.95 * len(seed["legislators"]):
            print(f"Using seed: only {same}/{len(seed['legislators'])} seats match the API")
            by_id = {p["id"]: p for p in people}
            # Returning members keep the profile details the API already has
            people = [{**{k: v for k, v in by_id.get(p["id"], {}).items() if k in ABOUT}, **p}
                      for p in seed["legislators"]]
            committees = seed["committees"]
            source = seed.get("source", "seed_2027.json")

    if len(people) < 100:
        sys.exit(f"Only {len(people)} legislators found; not overwriting.")
    legapi.write_if_changed(OUT, {
        "source": source,
        "scraped_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
        "legislators": sorted(people, key=lambda p: (p["chamber"], p["district"])),
        "committees": committees,
        "schedule": schedule(),
    })
    print(f"{len(people)} legislators and {len(committees)} committees from {source}")


if __name__ == "__main__":
    main()
