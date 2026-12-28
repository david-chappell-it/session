# API

The API is a Cloudflare Worker ([worker/index.js](../worker/index.js), settings in [wrangler.jsonc](../wrangler.jsonc)) at `https://session.david-chappell-office-it.workers.dev`. Data is in Neon Postgres (project `session-board`). The Worker creates its tables if they're missing. The site itself is static files in `docs/`, served by GitHub Pages.

## Endpoints

| Endpoint | What it does |
| --- | --- |
| `POST /api/signup`, `POST /api/login`, `POST /api/logout` | Accounts: username and password, no email |
| `GET`, `PUT /api/me` | Read or change your profile |
| `POST /api/household` | Check an address and return a signed pass |
| `GET /api/where` | Whether the visitor looks to be outside Utah, for a warning |
| `GET /api/tallies`, `POST /api/vote` | Yes and no counts, and voting |
| `GET`, `POST /api/comments` | Comments on bills |
| `POST /api/moderate` | Hide, show, delete, pin or unpin a comment. Signed-in people can delete their own |
| `POST /api/ask` | AI search answers |

## Roles

`david` posts as the representative and can pin. `david` and `volunteer` can hide or delete comments, but only `david` can change the representative's. The names are set at the top of the comments section in the Worker.

## Limits, per internet address per minute

Sign-in 10, signup 10 (and 10 a day), address checks 10, AI questions 10, comments 5 (no limit for `david`). Up to 8 voters per household, except addresses in `OPEN_ADDRESSES`.

## Settings

- `TURNSTILE_SECRET`: Worker secret for the Turnstile widget `session-board`, checked on signup and address lookup. Deploys fail without it. The site key is in `docs/app.js`.
- `DATABASE_URL`: Worker secret holding the Neon connection string. Deploys fail without it.
- `OPEN_ADDRESSES`: GitHub repo secret, copied to the Worker by the deploy workflow.
- `DISTRICT_URL`, `SITE_DATA`, `ALLOWED_ORIGINS`: in `wrangler.jsonc`.

Every push to `main` deploys.

## Not built

Password reset, account deletion, CSV export and private messages.
