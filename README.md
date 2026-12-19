# session

Starter for a bill discussion board for the 2027 Utah General Session. One thread per bill.

## Layout

- `scraper/scrape_bills.py` reads the bill list from le.utah.gov and writes `site/data/bills_2027GS.json`.
- `scraper/summarize.py` adds plain-language summaries. Provider is a stub.
- `site/` is the static page. GitHub Pages serves it at `https://david-chappell-it.github.io/session/`.
- `site/squarespace-loader.html` goes in a Squarespace code block. It fetches the Pages version and runs it, same pattern as gethelp.
- `api/README.md` lists the planned accounts, votes, comments and CSV export. Nothing is built yet.

## Run it

```
python3 scraper/scrape_bills.py            # live fetch
python3 scraper/scrape_bills.py --source saved.html   # offline, from a saved copy
python3 scraper/summarize.py               # needs SUMMARY_PROVIDER set
```

Then open `site/index.html` in a browser, or serve the folder with `python3 -m http.server -d site`.

## Notes

- The Legislature's bill data page points to a Power BI report, not a documented API or bulk file. The scraper uses the public bill list HTML. Check again before the session starts in case a feed shows up.
- Each bill's full text lives at `le.utah.gov/~2027/bills/static/<ID>.html`. The starter does not pull it yet.
- Summaries are unverified AI output. Show a note on the page and link the source text.
