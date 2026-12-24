"""Write a briefing and a short summary for each bill from its full text.

Reads docs/data/bills_2027GS.json and writes it back. The source is the whole
bill (the XML on le.utah.gov), with removed and added wording marked, plus the
Legislature's description. A bill is redone only when its text changes.

Full text costs far more than the description did, so each run has a word
budget. Bills with nothing yet go first, then the shortest. The rest wait for a
later run and keep their old summary until then.

Providers (pick with SUMMARY_PROVIDER):
  cloudflare  Workers AI, Mistral Small 3.1 24B. Needs CF_ACCOUNT_ID and CF_API_TOKEN.
              Free plan: 10,000 neurons a day, shared with the page's AI search.
              Cloudflare says it does not train on Workers AI customer content.
  gemini      Gemini API. Needs GEMINI_API_KEY. The free tier lets Google use
              prompts and outputs to improve its products.

Bill text is public record, so the data risk is low either way. Summaries are
still unverified AI output and the site labels them that way.
"""
import argparse
import difflib
import functools
import hashlib
import http.client
import html
import json
import re
import os
import sys
import time
import urllib.error
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path

DATA_PATH = Path(__file__).resolve().parent.parent / "docs" / "data" / "bills_2027GS.json"

# Bump when the prompt changes so every bill is redone.
PROMPT_VERSION = "9"
# Longest stretch of bill sent in one request. Longer bills are read in parts.
PART_WORDS = 30000

SYSTEM = (
    "You tell Utah voters what a bill would do, so they can skim it in ten seconds. "
    "Write so a high school student understands it: everyday words, short sentences (under 20 words), "
    "one idea per sentence, active voice. No legal or government jargon. Never write words like "
    "amends, provisions, statute, pursuant, modifies, establishes, sunset, appropriates or entity. "
    "Say the real thing instead, such as 'changes the law', 'ends', 'sets aside money' or 'agency'. "
    "If a legal term cannot be avoided, explain it in the same sentence. "
    "Nothing has passed yet, so always say 'would', never 'will' and never a headline like "
    "'Utah ends commercial driver licenses for noncitizens'. Write it like this instead: "
    "'If passed, this bill would let only U.S. residents get a commercial driver license in Utah.' "
    "Every sentence and every bullet needs a subject that says who or what does the thing. "
    "Never begin one with a verb: not 'Creates a fund' or 'Repeals a rule', but 'The state would create a fund'. "
    "Be concrete: who has to do what, who can no longer do what, how much money, what penalty, what date. "
    "Stay neutral. Do not guess at motives or say whether the bill is good or bad. "
    "Only use facts in the text you are given. Never say a bill would create or require something "
    "that current law already does. Never repeat a point. Reply with JSON only."
)
PROMPT = (
    "Bill: {label}, {title}\n"
    "Official description: {description}\n"
    "Highlighted provisions:\n{provisions}\n"
    "Money appropriated: {appropriations}\n\n"
    "{body_label}. For sections that change current law, you only see the passages that change, "
    "with a little of the text around them. [removed: ...] is wording taken out of current law and "
    "[added: ...] is new wording. Unmarked text in those sections is already law: it is there so you "
    "understand the change, and you must never present it as new. If the bill only removes a "
    "condition or a date, say what would be different without it.\n<bill>\n{body}\n</bill>\n\n"
    "Return a JSON object with these keys:\n"
    '  "summary": 1 or 2 sentences, under 40 words. It must start with "If passed, this bill would".\n'
    '  "briefing": a list of 4 to 6 strings. The first is one sentence starting "If passed, this bill would" with the '
    "biggest change. Each of the others is one short bullet under 18 words that starts with a subject, never a verb: who it affects, what else changes, "
    'money, penalties. Leave out cleanup edits, cross-references and section numbers. '
    'Be concrete: never say \"more details\" or \"certain information\", name the actual things. Give old and new amounts. '
    'Say what a council, board or program is the first time you name it. '
    'Do not say when the bill takes effect unless it is a date other than May 5, 2027.\n'
    '  "contention": 1 to 5. How likely this is to draw organized public disagreement '
    "(1 = technical cleanup, 5 = hot-button issue like guns, abortion, LGBTQ rights, immigration, elections, taxes, public lands).\n"
    '  "committees": a list of 1 or 2 ids from this list that would most likely hear it in its first chamber:\n'
    "{committees}"
)

CF_MODEL = os.environ.get("CF_MODEL", "@cf/mistralai/mistral-small-3.1-24b-instruct")
ROSTER = DATA_PATH.parent / "legislators.json"
GEMINI_MODEL = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash-lite")


def post_json(url, body, headers):
    req = urllib.request.Request(
        url, data=json.dumps(body).encode(), method="POST",
        headers={"Content-Type": "application/json", **headers},
    )
    with urllib.request.urlopen(req, timeout=180) as resp:
        return json.loads(resp.read())


def ask_cloudflare(prompt):
    account = os.environ["CF_ACCOUNT_ID"]
    url = f"https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/{CF_MODEL}"
    out = post_json(url, {
        "messages": [{"role": "system", "content": SYSTEM}, {"role": "user", "content": prompt}],
        "max_tokens": 900,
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
        "generationConfig": {"temperature": 0.2, "maxOutputTokens": 900, "responseMimeType": "application/json"},
    }, {"x-goog-api-key": os.environ["GEMINI_API_KEY"]})
    return out["candidates"][0]["content"]["parts"][0]["text"], GEMINI_MODEL


PROVIDERS = {"cloudflare": ask_cloudflare, "gemini": ask_gemini}


def committee_menu(chamber):
    if not ROSTER.exists():
        return ""
    coms = json.loads(ROSTER.read_text(encoding="utf-8"))["committees"]
    return "\n".join(f"  {c['id']}: {c['name']}" for c in coms
                     if c["chamber"] == chamber and not c["id"].endswith("RUL"))


def parse_reply(text):
    """Models sometimes wrap JSON in prose or code fences. Pull out the object."""
    m = re.search(r"\{.*\}", text, re.S)
    if not m:
        raise ValueError("no JSON in reply")
    out = json.loads(m.group(0), strict=False)
    summary = " ".join(str(out.get("summary", "")).split())
    briefing = out.get("briefing") or []
    if isinstance(briefing, str):
        briefing = briefing.split("\n")
    briefing = list(dict.fromkeys(" ".join(str(p).split()) for p in briefing if str(p).strip()))
    if not summary or not briefing:
        raise ValueError("empty summary or briefing")
    # Hold the model to the required opening; a miss is retried on a later run
    opening = "If passed, this bill would"
    summary, briefing[0] = (re.sub(r"^If (this bill passes|passed),? (this bill |it )?would", opening, t, flags=re.I)
                            for t in (summary, briefing[0]))
    if not summary.startswith(opening) or not briefing[0].startswith(opening):
        raise ValueError("reply did not start with the required words")
    try:
        contention = max(1, min(5, int(out.get("contention", 1))))
    except (TypeError, ValueError):
        contention = 1
    coms = [c for c in out.get("committees") or [] if isinstance(c, str)][:2]
    return summary, briefing, contention, coms


def marked_text(xml):
    """Bill XML to plain text, keeping track of what is removed and added."""
    body = re.sub(r"<(info|tbox|comrec)\b.*?</\1>", " ", xml, flags=re.S)

    def mark(m):
        inner = re.sub(r"<[^>]+>", "", m[2]).strip()
        if not inner:
            return " "
        # A renumbered list item or a moved comma is not a change to the law
        if re.fullmatch(r"(\([0-9A-Za-z]{1,4}\)\s*)+|[\W_]+", inner):
            return " " if 'ea="erase"' in m[1] else f" {inner} "
        kind = "removed" if 'ea="erase"' in m[1] else "added"
        return f" [{kind}: {inner}] "

    body = re.sub(r"<amend\b([^>]*?)(?<!/)>(.*?)</amend>", mark, body, flags=re.S)
    body = re.sub(r"(?=<subsection\b)|</(subsection|section|bsec|catline|secline|repsec)>", "\n", body)
    body = html.unescape(re.sub(r"<[^>]+>", " ", body))
    return re.sub(r"[ \t]+", " ", re.sub(r"\s*\n\s*", "\n", body)).strip()


def changed_lines(text):
    """From a section of current law, keep its heading and lead-in, each changed
    line, and the line before it. Everything else is law that stays the same."""
    lines = text.split("\n")
    keep = {0, 1, 2}
    for i, line in enumerate(lines):
        if "[added:" in line or "[removed:" in line:
            keep.update((i - 1, i))
    out, last = [], -1
    for i in sorted(k for k in keep if 0 <= k < len(lines)):
        if i > last + 1:
            out.append("...")
        out.append(lines[i])
        last = i
    return "\n".join(out)


def changes_text(xml):
    """The bill, cut down to what it would change. New sections and repeals are kept whole."""
    sections = re.findall(r"<bsec\b[^>]*>.*?</bsec>", xml, flags=re.S)
    if not sections:
        return marked_text(xml)
    out = []
    for sec in sections:
        kind = re.search(r'\btype="(\w+)"', sec.split(">", 1)[0])
        text = marked_text(sec)
        out.append(changed_lines(text) if kind and kind[1] in ("amend", "renumamend") else text)
    return "\n\n".join(out)


@functools.lru_cache(maxsize=4)
def bill_xml(url):
    req = urllib.request.Request(url.replace(" ", "%20"), headers={"User-Agent": "bill-discussion-board/0.3"})
    with urllib.request.urlopen(req, timeout=60) as resp:
        raw = resp.read()
    return raw.decode("utf-16" if raw[:2] in (b"\xff\xfe", b"\xfe\xff") else "utf-8", errors="replace")


def bill_text(bill):
    """What the bill would change."""
    return changes_text(bill_xml(bill["doc_url"]))


def full_text(bill):
    """The whole bill, including the current law around each change."""
    return marked_text(bill_xml(bill["doc_url"]))


BACKGROUND_PROMPT = (
    "Bill: {label}, {title}\n"
    "Official description: {description}\n\n"
    "Bill text. Unmarked text and [removed: ...] text is the law today. [added: ...] is only proposed.\n"
    "<bill>\n{body}\n</bill>\n\n"
    "A voter does not know this topic. Explain only how things work today, before this bill: "
    "what the program, board or rule this bill touches is, who is in charge, and today's amounts, limits or end dates. "
    "Do not say what the bill would do. Do not guess why the bill was written. If the text does not show it, leave it out.\n"
    'Return {{"background": [1 to 3 short sentences]}}.'
)
BACKGROUND_CHECK = (
    "Text of a bill. Unmarked text and [removed: ...] text is the law today. [added: ...] is only proposed.\n"
    "<bill>\n{body}\n</bill>\n\n"
    "Statements about how things work today:\n{statements}\n\n"
    "A statement passes only if the text shows it is true today, with every detail right. If unsure, fail it.\n"
    'Return {{"pass": [numbers of the statements that pass]}}.'
)


def reply_json(reply):
    m = re.search(r"\{.*\}", reply, re.S)
    return json.loads(m.group(0), strict=False) if m else {}


def background(bill, whole, ask, check):
    """How things work now, checked against the bill. Empty when nothing holds up."""
    body = " ".join(whole.split(" ")[:12000])
    reply, _ = ask(BACKGROUND_PROMPT.format(label=bill["label"], title=bill["title"],
                                            description=bill.get("description") or "(none)", body=body))
    lines = [" ".join(str(s).split()) for s in reply_json(reply).get("background") or []][:3]
    if not lines:
        return []
    verdict, _ = check(BACKGROUND_CHECK.format(body=body, statements="\n".join(f"{i}. {s}" for i, s in enumerate(lines, 1))))
    passed = {int(n) for n in reply_json(verdict).get("pass", [])}
    allowed = numbers(body)
    return [s for i, s in enumerate(lines, 1) if i in passed and numbers(s) <= allowed]


def usual_start(statement):
    """Nearly every bill starts May 5, so saying so tells the reader nothing."""
    return bool(re.search(r"May 5, 2027", statement) and re.search(r"(take|go)(s)? (in)?to effect|take(s)? effect|start(s)?\b|begin", statement, re.I))


def prompt_for(bill, body, body_label="The full bill"):
    return PROMPT.format(
        committees=committee_menu("S" if bill["id"].startswith("S") else "H"),
        label=bill["label"],
        title=bill["title"],
        description=bill.get("description") or "(none given)",
        provisions="\n".join(f"- {p}" for p in bill.get("provisions") or []) or "(none given)",
        appropriations=bill.get("appropriations") or "None",
        body=body,
        body_label=body_label,
    )


CHANGE_PROMPT = (
    "Bill: {label}, {title}\n"
    "The legislature replaced this bill with a new version. Below are only the lines that differ. "
    "Lines starting with - were in the old version. Lines starting with + are in the new version. "
    "[added: ...] and [removed: ...] show what that version would do to current law.\n"
    "<differences>\n{diff}\n</differences>\n\n"
    'Return a JSON object with one key, "update": 1 or 2 short sentences, under 35 words, saying what is '
    'different for people. It must start with "The new version". If only wording or numbering '
    'changed, say "The new version only cleans up the wording."'
)


def what_changed(bill, old_text, new_text, ask):
    """One or two sentences on how a new version differs, or None if the lines are the same."""
    diff = [l for l in difflib.unified_diff(old_text.split("\n"), new_text.split("\n"), lineterm="", n=0)
            if l[:1] in "+-" and l[:3] not in ("+++", "---")]
    if not diff:
        return None
    words = "\n".join(diff).split(" ")[:12000]
    reply, _ = ask(CHANGE_PROMPT.format(label=bill["label"], title=bill["title"], diff=" ".join(words)))
    m = re.search(r"\{.*\}", reply, re.S)
    update = " ".join(str(json.loads(m.group(0), strict=False).get("update", "")).split()) if m else ""
    if not update.startswith("The new version"):
        raise ValueError("no usable change note")
    return update


CHECK_MODEL = os.environ.get("CF_CHECK_MODEL", "@cf/meta/llama-3.3-70b-instruct-fp8-fast")
CHECK_SYSTEM = "You fact-check summaries of legislative bills. You are strict. Reply with JSON only."
CHECK_PROMPT = (
    "Bill: {label}, {title}\n"
    "Official description: {description}\n"
    "Official list of changes:\n{provisions}\n\n"
    "Bill text. Only [added: ...] and [removed: ...] mark changes; unmarked text in a section of current law is already law.\n"
    "<bill>\n{body}\n</bill>\n\n"
    "Statements about the bill:\n{statements}\n\n"
    "A statement passes only if the text or official list shows the bill itself would make that change, "
    "and every detail in it is right. It fails if it describes something that is already law, adds a detail "
    "that isn't there, gets who or what wrong, or says the opposite. If unsure, fail it.\n"
    'Return {{"pass": [numbers of the statements that pass]}}.'
)

NUMBER = re.compile(r"\d[\d,]*(?:\.\d+)?")


def numbers(text):
    return {n.replace(",", "").rstrip(".") for n in NUMBER.findall(text)}


def changed_numbers(bill, text):
    """Numbers the bill actually changes, or that its official description uses."""
    official = [bill.get("title"), bill.get("description"), bill.get("appropriations"), *(bill.get("provisions") or [])]
    marked = re.findall(r"\[(?:added|removed): ([^\]]*)\]", text)
    return numbers(" ".join([str(x) for x in official if x] + marked))


def verify(bill, text, briefing, check):
    """Keep only the statements that hold up. None if the main one doesn't, or too little is left."""
    allowed = changed_numbers(bill, text)
    words = text.split(" ")
    reply, _ = check(CHECK_PROMPT.format(
        label=bill["label"], title=bill["title"], description=bill.get("description") or "(none)",
        provisions="\n".join(f"- {p}" for p in bill.get("provisions") or []) or "(none)",
        body=" ".join(words[:12000]),
        statements="\n".join(f"{i}. {s}" for i, s in enumerate(briefing, 1))))
    m = re.search(r"\{.*\}", reply, re.S)
    passed = {int(n) for n in json.loads(m.group(0)).get("pass", [])} if m else set()
    # A number the bill doesn't change means current law is being passed off as new
    kept = [s for i, s in enumerate(briefing, 1) if i in passed and numbers(s) <= allowed]
    if not kept or kept[0] != briefing[0] or (len(briefing) > 2 and len(kept) < 2):
        return None
    return kept


def check_cloudflare(prompt):
    account = os.environ["CF_ACCOUNT_ID"]
    out = post_json(f"https://api.cloudflare.com/client/v4/accounts/{account}/ai/run/{CHECK_MODEL}", {
        "messages": [{"role": "system", "content": CHECK_SYSTEM}, {"role": "user", "content": prompt}],
        "max_tokens": 200,
        "temperature": 0,
    }, {"Authorization": f"Bearer {os.environ['CF_API_TOKEN']}"})
    if not out.get("success", True):
        raise RuntimeError(out.get("errors"))
    reply = out["result"]["response"]
    return reply if isinstance(reply, str) else json.dumps(reply), CHECK_MODEL


CHECKERS = {"cloudflare": check_cloudflare, "gemini": ask_gemini}


def version_name(url):
    """".../HB0071S02.xml" is the 2nd substitute. Anything else is an amended version."""
    m = re.search(r"S(\d\d)\.xml$", url)
    return f"Substitute {int(m[1])}" if m and int(m[1]) else "Amended version"


def summarize(bill, ask, text=None):
    words = (text or bill_text(bill)).split(" ")
    parts = [" ".join(words[i:i + PART_WORDS]) for i in range(0, len(words), PART_WORDS)]
    if len(parts) == 1:
        text, model = ask(prompt_for(bill, parts[0]))
        return parse_reply(text), model
    notes = []
    for n, part in enumerate(parts, 1):
        text, _ = ask(prompt_for(bill, part, f"Part {n} of {len(parts)} of the bill"))
        notes.append(f"Part {n}: " + " ".join(parse_reply(text)[1]))
        time.sleep(0.3)
    text, model = ask(prompt_for(bill, "\n".join(notes), "Notes on every part of this long bill"))
    return parse_reply(text), model


def source_hash(bill):
    """Changes when the bill's text does. The XML address changes with each version."""
    source = [PROMPT_VERSION, bill.get("doc_url"), bill.get("description"), bill.get("provisions")]
    return hashlib.sha256(json.dumps(source).encode()).hexdigest()[:16]


def save(data):
    # A stray half-character in a reply must not stop the file from being written
    text = json.dumps(data, indent=1, ensure_ascii=False) + "\n"
    DATA_PATH.write_bytes(text.encode("utf-8", errors="replace"))


def fails_so_far(bill):
    fails = bill.get("summary_fails") or {}
    return fails.get("n", 0) if fails.get("hash") == source_hash(bill) else 0


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--limit", type=int, default=250, help="max bills per run")
    ap.add_argument("--max-words", type=int, default=120000, help="words of bill changes to send per run, keeps inside the free tier")
    ap.add_argument("--new-only", action="store_true", help="new bills and new versions only, not the backlog")
    ap.add_argument("--dry-run", action="store_true", help="print the first prompt and stop")
    args = ap.parse_args()

    data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    pending = []
    for bill in data["bills"]:
        if not bill.get("doc_url"):
            continue  # nothing to read yet
        # Hourly runs take new bills and new versions; the older backlog waits for the morning
        if args.new_only and bill.get("summary") and not bill.get("briefing"):
            continue
        if bill.get("briefing_checked") and bill.get("summary_source_hash") == source_hash(bill):
            continue
        # Three bad replies for one version is enough; don't keep paying for it
        fails = bill.get("summary_fails") or {}
        if fails.get("hash") == source_hash(bill) and fails.get("n", 0) >= 3:
            continue
        pending.append(bill)
    # Out-of-date briefings are already on the page, so they are redone before new ones
    pending.sort(key=lambda b: (not b.get("briefing"), b.get("words", 0)))

    print(f"{len(pending)} bills need a briefing.")
    if args.dry_run:
        if pending:
            print(prompt_for(pending[0], bill_text(pending[0])))
        return
    if not pending:
        return

    name = os.environ.get("SUMMARY_PROVIDER", "")
    if name not in PROVIDERS:
        sys.exit(f"Set SUMMARY_PROVIDER to one of: {', '.join(PROVIDERS)}. Nothing was sent.")
    ask = PROVIDERS[name]

    done, read, rejected, errors = 0, 0, 0, []
    check = CHECKERS[name]
    # Anything written before the fact check is taken down until it passes
    for bill in pending:
        if not bill.get("briefing_checked"):
            for key in ("summary", "briefing"):
                bill.pop(key, None)
    valid = {c["id"] for c in json.loads(ROSTER.read_text(encoding="utf-8"))["committees"]} if ROSTER.exists() else set()
    for bill in pending[: args.limit]:
        try:
            text = bill_text(bill)
            text_hash = hashlib.sha256((PROMPT_VERSION + text).encode()).hexdigest()[:16]
            # A new file address with the same words is not a new bill: no AI call
            if bill.get("briefing_checked") and bill.get("summary_text_hash") == text_hash:
                bill["summary_source_hash"] = source_hash(bill)
                bill["summary_doc_url"] = bill["doc_url"]
                continue
            # The budget counts what is actually sent. The first bill always runs,
            # so one huge bill can't get stuck forever
            size = len(text.split())
            if read and read + size > args.max_words:
                break
            read += size
            update = None
            before = bill.get("summary_doc_url")
            if before and before != bill["doc_url"]:
                update = what_changed(bill, bill_text({"doc_url": before}), text, ask)
            if update and not numbers(update) <= changed_numbers(bill, text):
                update = None
            (summary, briefing, contention, coms), model = summarize(bill, ask, text)
            briefing = verify(bill, text, [b for i, b in enumerate(briefing) if not i or not usual_start(b)], check)
            if not briefing:
                # Better the Legislature's own wording than something we can't stand behind
                rejected += 1
                bill["summary_fails"] = {"hash": source_hash(bill), "n": fails_so_far(bill) + 1}
                for key in ("summary", "briefing", "briefing_checked"):
                    bill.pop(key, None)
                continue
        except Exception as err:  # whatever goes wrong with one bill, the others still get done
            print(f"  {bill['id']}: {type(err).__name__} {err}", file=sys.stderr)
            errors.append(f"{bill['id']} {type(err).__name__} {err}"[:120])
            if isinstance(err, urllib.error.HTTPError) and err.code == 429:
                # "::warning::" puts this on the run's summary page, not just in the log
                print("::warning::The AI service said rate limited (429), so summaries stopped. The next run picks up the rest.")
                break
            # A dropped connection is not the bill's fault, so it doesn't count against it
            if not isinstance(err, (OSError, http.client.HTTPException)):
                n = fails_so_far(bill) + 1
                bill["summary_fails"] = {"hash": source_hash(bill), "n": n}
            continue
        try:
            today_now = background(bill, full_text(bill), ask, check)
        except Exception as err:
            errors.append(f"{bill['id']} background {type(err).__name__} {err}"[:120])
            today_now = []
        bill["background"] = today_now
        # The one-line summary is the checked lead sentence, never unchecked text
        bill["summary"] = briefing[0]
        bill["briefing"] = briefing
        bill["briefing_checked"] = True
        bill["contention"] = contention
        bill["likely_committees"] = [c for c in coms if c in valid]
        bill["summary_model"] = model
        bill["summary_source_hash"] = source_hash(bill)
        bill["summary_text_hash"] = text_hash
        bill["summary_doc_url"] = bill["doc_url"]
        bill.pop("summary_fails", None)
        if update:
            today = datetime.now(timezone(timedelta(hours=-7))).date().isoformat()
            bill["updates"] = bill.get("updates", []) + [
                {"date": today, "version": version_name(bill["doc_url"]), "text": update}]
        bill["summary_at"] = datetime.now(timezone.utc).isoformat(timespec="seconds")
        done += 1
        if done % 10 == 0:
            save(data)  # so a cancelled or crashed run keeps what it already paid for
        time.sleep(0.3)

    save(data)
    print(f"::notice::Summarized {done} of {len(pending)} bills that needed a briefing. {rejected} failed the fact check, {len(errors)} had errors.")
    if errors:
        print(f"::warning::First errors: {'; '.join(errors[:5])}")


if __name__ == "__main__":
    main()
