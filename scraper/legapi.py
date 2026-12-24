"""The Legislature's developer API (le.utah.gov/data/developer.htm).

The token comes from the LEG_API_TOKEN environment variable. It goes in the URL,
so never print a request URL.
"""
import json
import os
import sys
import time
import urllib.request

BASE = "https://glen.le.utah.gov"
USER_AGENT = "bill-discussion-board/0.3"


def get(path, delay=0.3):
    token = os.environ.get("LEG_API_TOKEN", "").strip()
    if not token:
        sys.exit("Set LEG_API_TOKEN (get one at le.utah.gov/data/developer.htm).")
    time.sleep(delay)
    req = urllib.request.Request(f"{BASE}/{path}/{token}", headers={"User-Agent": USER_AGENT})
    for attempt in (1, 2, 3):
        try:
            with urllib.request.urlopen(req, timeout=60) as r:
                return json.loads(r.read())
        except (OSError, ValueError) as err:
            if attempt == 3:
                # The error text never includes the address, so the token stays private
                print(f"::warning::Legislature API failed on {path}: {type(err).__name__} {err}")
                raise
            time.sleep(20 * attempt)


def write_if_changed(path, payload):
    """Leave the file alone when only the timestamp would change, so the
    hourly job doesn't commit (and redeploy) for nothing."""
    if path.exists():
        old = json.loads(path.read_text(encoding="utf-8"))
        if {**old, "scraped_at": None} == {**payload, "scraped_at": None}:
            return False
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(payload, indent=1, ensure_ascii=False) + "\n", encoding="utf-8")
    return True
