"""Vectors for the AI search box.

Writes docs/data/embeddings_2027GS.json: {"model": ..., "bills": {id: [floats], ...}}.
The Worker (worker/index.js) embeds the visitor's question with the same model
and ranks bills by cosine similarity. Only bills whose text changed are redone.

Needs CF_ACCOUNT_ID and CF_API_TOKEN. bge-small costs about 1,841 neurons per
million tokens, so the whole list is a few hundred neurons.
"""
import hashlib
import json
import os
import sys
import urllib.error
import urllib.request
from pathlib import Path

DATA = Path(__file__).resolve().parent.parent / "docs" / "data"
BILLS = DATA / "bills_2027GS.json"
OUT = DATA / "embeddings_2027GS.json"
MODEL = "@cf/baai/bge-small-en-v1.5"
BATCH = 50


def text_for(b):
    parts = [b["label"], b["title"], b.get("summary") or "", b.get("description") or "",
             " ".join(b.get("provisions") or []), ", ".join(b.get("subjects") or [])]
    return " \n".join(p for p in parts if p)[:2000]


def embed(texts):
    url = f"https://api.cloudflare.com/client/v4/accounts/{os.environ['CF_ACCOUNT_ID']}/ai/run/{MODEL}"
    req = urllib.request.Request(url, data=json.dumps({"text": texts}).encode(), method="POST", headers={
        "Content-Type": "application/json", "Authorization": f"Bearer {os.environ['CF_API_TOKEN']}"})
    with urllib.request.urlopen(req, timeout=60) as r:
        return json.loads(r.read())["result"]["data"]


def main():
    if not os.environ.get("CF_API_TOKEN"):
        sys.exit("CF_API_TOKEN not set; skipping embeddings.")
    bills = json.loads(BILLS.read_text(encoding="utf-8"))["bills"]
    old = json.loads(OUT.read_text(encoding="utf-8")) if OUT.exists() else {}
    vecs, hashes = old.get("bills", {}), old.get("hashes", {})
    if old.get("model") != MODEL:
        vecs, hashes = {}, {}

    todo = []
    for b in bills:
        t = text_for(b)
        h = hashlib.sha256(t.encode()).hexdigest()[:12]
        if hashes.get(b["id"]) != h or b["id"] not in vecs:
            todo.append((b["id"], t, h))
    for i in range(0, len(todo), BATCH):
        chunk = todo[i:i + BATCH]
        try:
            out = embed([t for _, t, _ in chunk])
        except urllib.error.URLError as err:
            print(f"embedding failed: {err}", file=sys.stderr)
            break
        for (bid, _, h), v in zip(chunk, out):
            vecs[bid] = [round(x, 4) for x in v]
            hashes[bid] = h

    keep = {b["id"] for b in bills}
    OUT.write_text(json.dumps({"model": MODEL,
                               "bills": {k: v for k, v in vecs.items() if k in keep},
                               "hashes": {k: v for k, v in hashes.items() if k in keep}},
                              separators=(",", ":")) + "\n", encoding="utf-8")
    print(f"Embedded {len(todo)} bills; {len(vecs)} total.")


if __name__ == "__main__":
    main()
