# API

The API is a Cloudflare Worker ([worker/index.js](../worker/index.js), settings in [wrangler.jsonc](../wrangler.jsonc)) at `https://session.david-chappell-office-it.workers.dev`. Data is in Neon Postgres (project `session-board`). The Worker creates its tables if they're missing. The site itself is static files in `docs/`, served by GitHub Pages.

## Endpoints

| Endpoint | What it does |
| --- | --- |
| `POST /api/signup`, `POST /api/login`, `POST /api/logout` | Accounts: username and password, no email |
| `GET`, `PUT /api/me` | Read or change your profile |
| `POST /api/household` | Check an address and return a signed pass. For someone not signed in, `account: true` means an account already uses that address (never which one), so the page can offer the sign-in. Accounts are matched by the household hash saved with signups and profile saves, or by having voted from it |
| `GET /api/tallies`, `POST /api/vote` | Yes and no counts, and voting |
| `GET /api/results?bill=` | One bill's counts by House district, for the map |
| `GET`, `POST /api/comments` | Comments on bills |
| `POST /api/moderate` | Hide, show, delete, pin, unpin or edit a comment. Signed-in people can edit (`action: "edit"` with `text`) and delete their own; an edited comment shows `edited: true` |
| `POST /api/ask` | AI search answers |

## Roles

`david` posts as the representative and can pin. `david` and `volunteer` can hide or delete comments, but only `david` can change the representative's. The names are set at the top of the comments section in the Worker.

## Limits, per internet address per minute

Sign-in 10, signup 10, address checks 10, AI questions 10, comments 5 (no limit for `david`). Up to 8 voters per household, except addresses in `OPEN_ADDRESSES`.

## Settings

- `DATABASE_URL`: Worker secret holding the Neon connection string. Deploys fail without it.
- `OPEN_ADDRESSES`: GitHub repo secret, copied to the Worker by the deploy workflow.
- `DISTRICT_URL`, `SITE_DATA`, `ALLOWED_ORIGINS`: in `wrangler.jsonc`.

Every push to `main` deploys.

## Not built

Password reset, account deletion, CSV export and private messages.
