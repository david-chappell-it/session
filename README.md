# session

Starter for a bill discussion board for the 2027 Utah General Session. One thread per bill.

## Layout

- `scraper/scrape_bills.py` reads the bill list from le.utah.gov, then each bill's JSON at `le.utah.gov/data/2027GS/<ID>.json` (the file the Legislature's own bill page loads). That adds the staff-written description, highlighted provisions, topics and last action. Writes `docs/data/bills_2027GS.json`.
- `scraper/summarize.py` turns the Legislature's description into a 2 to 3 sentence plain-language summary. Only new or changed bills are sent.
- `.github/workflows/refresh-bills.yml` runs both every morning and commits the data.
- `scraper/scrape_people.py` writes `docs/data/legislators.json`: every legislator's phone, email and photo, plus the House and Senate standing committee rosters. It reads le.utah.gov and falls back to `scraper/seed_2027.json` until le.utah.gov lists the 2027 members.
- Each bill gets a `stage` (not introduced, in committee, on the floor, governor, passed, dead) plus any upcoming hearing. The page uses it to decide who to call.
- `docs/index.html` is the one-page board. Each bill is a row that expands to show the summary, your vote, the latest comments and a link to its full discussion.
- `docs/discussion.html?bill=HB0011` is the full discussion page for one bill.
- `docs/squarespace-loader.html` goes in a Code block on the Squarespace bills page. `docs/squarespace-loader-discussion.html` goes on a second Squarespace page for the full discussion. Both set the page paths at the top (`/bills` and `/bill-discussion` by default).
- `api/README.md` lists the planned accounts, votes, comments and CSV export. Nothing is built yet.

## Address lookup

The "Your legislators" box posts `{action: "districts"}` to the Get Help Apps Script, which geocodes with UGRC and returns House and Senate district numbers. The page keeps only those two numbers in localStorage. The Apps Script needs the `lookupBothDistricts` function from `website/gethelp-apps-script/Code.gs` in the project files and a new deployment of the same web app.

## Turn on AI summaries

Pick one provider and add its secrets under Settings > Secrets and variables > Actions.

| Provider | Secrets | Free tier | Data terms |
| --- | --- | --- | --- |
| Cloudflare Workers AI (default) | `CF_ACCOUNT_ID`, `CF_API_TOKEN` (token needs Workers AI read/edit) | 10,000 neurons a day, roughly 500 bills a day with Llama 3.1 8B | Cloudflare says it does not train on Workers AI customer content |
| Gemini API | `GEMINI_API_KEY`, plus a repo variable `SUMMARY_PROVIDER=gemini` | Free tier on Flash-Lite | Free tier lets Google use prompts and outputs to improve its products |

Then run the "Refresh bills" workflow by hand from the Actions tab, or wait for the morning run. The input is public bill text, so the privacy risk is low either way.

Locally:

```
python3 scraper/scrape_bills.py
SUMMARY_PROVIDER=cloudflare CF_ACCOUNT_ID=... CF_API_TOKEN=... python3 scraper/summarize.py
python3 scraper/summarize.py --dry-run     # shows the prompt, sends nothing
python3 -m http.server -d docs             # then open localhost:8000
```

## Notes

- Concurrent resolutions (SCR, SJR) have no JSON file on le.utah.gov right now, so they show without a description.
- Summaries are unverified AI output. The page labels them and links the bill text. Bills without one show the Legislature's own description.
- Votes and comments are still localStorage only.
