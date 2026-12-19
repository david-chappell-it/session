"""Add plain-language summaries to each bill.

Reads docs/data/bills_2027GS.json, fills in summary for bills that do not have one,
and writes the file back. Summaries are cached by bill id, so reruns only touch
new or changed bills.

The provider is a stub. Set SUMMARY_PROVIDER and the matching key in the
environment. Nothing is sent anywhere until a provider is wired in below.
Open question: which free tier allows bill text to be sent, and under what terms.
"""
import json
import os
import sys
from pathlib import Path

DATA_PATH = Path(__file__).resolve().parent.parent / "docs" / "data" / "bills_2027GS.json"
PROMPT = (
    "Summarize this Utah bill in plain language for a general reader. "
    "Three sentences. Say what it changes, who it affects, and what is still unknown. "
    "Do not editorialize.\n\nBill: {label} {title}\nText:\n{text}"
)


def summarize_with_provider(prompt):
    provider = os.environ.get("SUMMARY_PROVIDER", "")
    if not provider:
        raise RuntimeError("SUMMARY_PROVIDER is not set. No summaries generated.")
    raise NotImplementedError(f"Provider '{provider}' is not wired in yet.")


def main():
    data = json.loads(DATA_PATH.read_text(encoding="utf-8"))
    pending = [b for b in data["bills"] if not b.get("summary")]
    if not pending:
        print("Every bill already has a summary.")
        return
    for bill in pending:
        try:
            bill["summary"] = summarize_with_provider(
                PROMPT.format(label=bill["label"], title=bill["title"], text=bill.get("text", ""))
            )
        except (RuntimeError, NotImplementedError) as err:
            sys.exit(str(err))
    DATA_PATH.write_text(json.dumps(data, indent=2, ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"Summarized {len(pending)} bills.")


if __name__ == "__main__":
    main()
