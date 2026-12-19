"""Add plain-language summaries to each bill.

Reads docs/data/bills_2027GS.json and writes it back. The source text is the
Legislature's own General Description and Highlighted Provisions, written by
nonpartisan staff. Each summary stores a hash of that text, so a bill is only
re-summarized when the Legislature changes its description.

Providers (pick with SUMMARY_PROVIDER):
  cloudflare  Workers AI. Needs CF_ACCOUNT_ID and CF_API_TOKEN.
              Free plan: 10,000 neurons a day. Cloudflare says it does not
              train on Workers AI customer content.
  gemini      Gemini API. Needs GEMINI_API_KEY. The free tier lets Google use
              prompts and outputs to improve its products.

Bill text is public record, so the data risk is low either way. Summaries are
still unverified AI output and the site labels them that way.
"""
import argparse
import hashlib
import json
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timezone
from pathlib import Path

DATA_PATH = Path(__file__).resolve().parent.parent / "docs" / "data" / "bills_2027GS.json"

SYSTEM = (
    "You explain Utah bills to regular people. Write at an 8th grade reading level. "
    "Stay neutral: no opinions, no praise, no criticism, no guessing about motives. "
    "Only use facts in the text you are given. If the text does not say something, do not add it."
)
PROMPT = (
    "Summarize this bill in 2 or 3 short sentences. Say what it would change and who it affects. "
    "Plain words, no legal jargon, no bullet points, no preamble.\n\n"
    "Bill: {label}, {title}\n"
    "Official description: {description}\n"
    "Highlighted provisions:\n{provisions}\n"
    "Money appropriated: {appropriations}"
)

CF_MODEL = os.environ.get("CF_MODEL", "@cf/meta/llama-3.1-8b-instruct")
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash-lite")


def post_json(url, body, headers):
    req = urllib.request.Request(
        url, data=json.dumps(body).encode(), method="POST",
        headers={"Content-Type": "application/json", **headers},
    )
    with urllib.request.urlopen(req, timeout=60) as resp:
        return json.loads(resp.read())


def ask_cloudflare(prompt):
    account = os.environ["CF_ACCOUNT_ID"]
    url = f"https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/{CF_MODEL}"
    out = post_json(url, {
        "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}],
        "max_tokens": 220,
        "temperature": 0.2,
    }, {"Authorization": f"Bearer {os.environ['CF_API_TOKEN']}"})
    if not out.get("success", True):
        raise RuntimeError(out.get("errors"))
    return out["result"]["response"], CF_MODEL


def ask_gemini(prompt):
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{GEMINI_MODEL}:generateContent"
    out = post_json(url, {
        "systemInstruction": {"parts": [{"text": SYSTEM}]},
        "contents": [{"role": "user", "parts": [{"text": prompt}]}],
        "generationConfig": {"temperature": 0.2, "maxOutputTokens": 220},
    }, {"x-goog-api-key": os.environ["GEMINI_API_KEY"]})
    return out["candidates"][0]["content"]["parts"][0]["text"], GEMINI_MODEL


PROVIDERS = {"cloudflare": ask_cloudflare, "gemini": ask_gemini}


def source_text(bill):
    return PROMPT.format(
        label=bill["label"],
        title=bill["title"],
        description=bill.get("description") or "(none given)",
        provisions="\n".join(f"- {p}" for p in bill.get("provisions") or []) or "(none given)",
        appropriations=bill.get("appropriations") or "None",
    )


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=150, help="max bills per run, keeps inside the free tier")
    ap.add_argument("--dry-run", action="store_true", help="print the first prompt and stop")
    args = ap.parse_args()

    data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    pending = []
    for bill in data["bills"]:
        if not bill.get("description"):
            continue  # nothing to summarize from yet
        prompt = source_text(bill)
        digest = hashlib.sha256(prompt.encode()).hexdigest()[:16]
        if bill.get("summary") and bill.get("summary_source_hash") == digest:
            continue
        pending.append((bill, prompt, digest))

    print(f"{len(pending)} bills need a summary.")
    if args.dry_run:
        if pending:
            print(pending[0][1])
        return
    if not pending:
        return

    name = os.environ.get("SUMMARY_PROVIDER", "")
    if name not in PROVIDERS:
        sys.exit(f"Set SUMMARY_PROVIDER to one of: {', '.join(PROVIDERS)}. Nothing was sent.")
    ask = PROVIDERS[name]

    done = 0
    for bill, prompt, digest in pending[: args.limit]:
        try:
            text, model = ask(prompt)
        except (urllib.error.URLError, KeyError, IndexError, RuntimeError) as err:
            print(f"  {bill['id']}: {err}", file=sys.stderr)
            if isinstance(err, urllib.error.HTTPError) and err.code == 429:
                print("Rate limited. Stopping; the next run picks up the rest.", file=sys.stderr)
                break
            continue
        bill["summary"] = " ".join(text.split())
        bill["summary_model"] = model
        bill["summary_source_hash"] = digest
        bill["summary_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        done += 1
        time.sleep(0.3)

    DATA_PATH.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Summarized {done} bills.")


if __name__ == "__main__":
    main()
