# session

Starter for a bill discussion board for the 2027 Utah General Session. One thread per bill.

## Layout

- `scraper/scrape_bills.py` reads the Legislature's [developer API](https://le.utah.gov/data/developer.htm): each bill's description, provisions, sponsors, history and votes, law sections changed, and the titles of bills still being drafted. Writes `docs/data/bills_2027GS.json`.
- `scraper/summarize.py` reads each bill's full text and writes a briefing, a short plain-language summary, a 1 to 5 guess at how contested the bill is (not shown or used for sorting right now) and the likely committees while the bill sits in Rules. Only new or changed bills are sent, up to a word budget per run.
- `.github/workflows/refresh-bills.yml` runs hourly for changed bills and fully every morning, and commits only when something changed.
- `scraper/scrape_people.py` writes `docs/data/legislators.json`: contacts, photos, profiles, House and Senate standing committees and the upcoming schedule. `scraper/seed_2027.json` stands in until the API lists the 2027 members.
- Both need a developer token in `LEG_API_TOKEN` (a repo secret for the workflow). The token goes in request URLs, so keep it out of the code and the page.
- Each bill gets a `stage`: the real last action from le.utah.gov (for example "Numbered Bill Publicly Distributed"), a step number from 0 (numbered) to 7 (law) for the chevron diagram, where it sits now, and any upcoming hearing. The page uses it to decide who to call. Bills also carry sponsor party, word count and number of code sections changed for the sorts.
- `scraper/embed.py` writes `docs/data/embeddings_2027GS.json` (one small vector per bill) for the AI search.
- `worker/index.js` is a Cloudflare Worker (`wrangler.jsonc`) with a Neon Postgres database (production project `session-board`; the `DATABASE_URL` Worker secret holds its connection string): accounts (username + password, PBKDF2 hashed, with a checked address and optional email, trail-pass or ranger-badge recovery), shared yea/nay counts, and `/api/ask` for AI search answers. Up to 8 voters per household can vote. Production's `OPEN_ADDRESSES` secret lists exceptions; test deploys do not receive it. GitHub Actions deploys the `test` API and static-assets Worker on pushes to the `test` branch, and the production API on pushes to `main`. The test API uses separate Neon and D1 databases. The test website is at `session-test-site.david-chappell-office-it.workers.dev`; the existing GitHub Pages site stays on production.
- `docs/index.html` is the whole board. Each bill is a row that expands to show the briefing, your vote, who to call and the discussion.
- Comments are stored by the Worker and shown to everyone. Commenting requires a checked address and shows the person's House and Senate districts. The `david` account posts as the representative and can pin. `david` and `volunteer` can hide or delete comments. Those names and `d4u` can't be newly signed up.
- `docs/squarespace-loader.html` goes in a Code block on the Squarespace bills page. `docs/discussion.html` and its loader only redirect old links to the bill on the board.
- `api/README.md` lists the Worker's endpoints, settings and limits, and documents account-recovery setup. Resend email links require `RESEND_API_KEY` and a verified `RECOVERY_FROM` address in both GitHub deployment environments.

## Results map

`docs/data/house_districts.json` holds the 2022 to 2032 Utah House district outlines from UGRC, simplified. The counts come from `GET /api/results`.

## Address lookup

The "Your legislators" box posts `{action: "districts"}` to the Get Help Apps Script, which geocodes with UGRC and returns House and Senate district numbers. The page keeps those two numbers, the first name, address and voting pass in localStorage, so the popup can show what's saved. Signing out clears everything the board keeps in this browser (info, votes, reasons, sign-in and device id) and reloads the page. The Apps Script needs the `lookupBothDistricts` function from `website/gethelp-apps-script/Code.gs` in the project files and a new deployment of the same web app.

## Turn on AI summaries

Pick one provider and add its secrets under Settings > Secrets and variables > Actions.

| Provider | Secrets | Free tier | Data terms |
| --- | --- | --- | --- |
| Cloudflare Workers AI (default) | `CF_ACCOUNT_ID`, `CF_API_TOKEN` (token needs Workers AI read/edit) | 10,000 neurons a day, roughly 300 bills a day with Mistral Small 3.1 | Cloudflare says it does not train on Workers AI customer content |
| Gemini API | `GEMINI_API_KEY`, plus a repo variable `SUMMARY_PROVIDER=gemini` | Free tier on Flash-Lite | Free tier lets Google use prompts and outputs to improve its products |

Then run the "Refresh bills" workflow by hand from the Actions tab, or wait for the morning run. The input is public bill text, so the privacy risk is low either way.

Locally:

```
LEG_API_TOKEN=... python3 scraper/scrape_bills.py --full
LEG_API_TOKEN=... python3 scraper/scrape_people.py
SUMMARY_PROVIDER=cloudflare CF_ACCOUNT_ID=... CF_API_TOKEN=... python3 scraper/summarize.py
python3 scraper/summarize.py --dry-run     # shows the prompt, sends nothing
python3 -m http.server -d docs             # then open localhost:8000
```

## Notes

- Concurrent resolutions (SCR, SJR) have no JSON file on le.utah.gov right now, so they show without a description.
- Summaries are unverified AI output. The page labels them and links the bill text. Bills without one show the Legislature's own description.
- Fiscal-note sort waits on 2027 fiscal notes, which aren't posted yet.
