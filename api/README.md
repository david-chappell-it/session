# API

The API is a Cloudflare Worker ([worker/index.js](../worker/index.js), settings in [wrangler.jsonc](../wrangler.jsonc)) at `https://session.david-chappell-office-it.workers.dev`. Data is in Neon Postgres (project `session-board`). The Worker creates its tables if they're missing. The site itself is static files in `docs/`, served by GitHub Pages.

Account names and checked street addresses are stored in the database. A user's street address is only returned to that signed-in account; public comments show districts, not street addresses.

## Endpoints

| Endpoint | What it does |
| --- | --- |
| `POST /api/signup`, `POST /api/login`, `POST /api/logout` | Accounts: username and password; signup requires a checked address |
| `POST /api/recovery/email`, `POST /api/recovery/link` | Request a one-time email sign-in link or redeem it |
| `POST /api/recovery/trail`, `POST /api/recovery/badge` | Recover an account with its trail pass or ranger badge |
| `POST /api/recovery/badge/rotate` | Replace the signed-in account's ranger badge |
| `GET /api/private`, `POST /api/private/note`, `POST /api/private/position` | Private notes and whip count, `private.notes` only |
| `POST /api/password` | Change your password. Signs the account out everywhere; recovery sign-ins may set a new password for 30 minutes |
| `GET`, `PUT /api/me` | Read or change your name, checked address and districts |
| `POST /api/household` | Check an address and return a signed pass. For someone not signed in, `account: true` means an account already uses that address (never which one), so the page can offer sign-in. Matching uses the address stored for accounts or prior household votes |
| `GET /api/tallies`, `POST /api/vote` | Yes and no counts, and voting |
| `GET /api/results?bill=` | One bill's counts by House district, for the map |
| `GET`, `POST`, `PUT /api/comments` | Read, post, or edit comments |
| `POST /api/moderate` | Hide, show, soft-delete, pin or unpin a comment |
| `POST /api/comments/privacy` | Hide or show your name, HD or SD on your own comment |
| `POST /api/prefs` | Save topics, update email updates or recovery email |
| `POST /api/vote-privacy` | Hide or show your vote next to your comments on one bill. Votes show by default |
| `POST /api/ask` | AI search answers |

## Comment permissions

The Worker creates and seeds the `permissions` catalog. Grants are stored per account in `user_permissions`. New signups automatically receive `comments.edit_own` and `comments.delete_own`; a checked account address or address pass is required to comment. Assign or revoke moderator/official grants through a trusted Neon database connection, not from a public endpoint.
On deployment, the first API request creates these tables. Old username-based privileges are not carried forward automatically. To preserve the current representative account's existing comments and access, run this after that request:

```sql
UPDATE comments AS c
SET official = TRUE
FROM users AS u
WHERE c.voter = 'user:' || u.id
  AND lower(u.username) = lower('david')
  AND c.official = FALSE;

INSERT INTO user_permissions (user_id, permission_key)
SELECT u.id, p.permission_key
FROM users AS u
CROSS JOIN (VALUES
    ('comments.official'),
    ('comments.edit_own'),
    ('comments.delete_own'),
    ('comments.delete_any'),
    ('comments.pin'),
    ('comments.hide')
) AS p(permission_key)
WHERE lower(u.username) = lower('david')
ON CONFLICT (user_id, permission_key) DO NOTHING;
```

| Permission | Effect |
| --- | --- |
| `comments.edit_own` | Edit comments posted by that account |
| `comments.edit_any` | Edit any non-official comment |
| `comments.delete_own` | Soft-delete your own comment |
| `comments.delete_any` | Soft-delete any comment and its replies |
| `comments.hide` | Hide or unhide comments |
| `comments.pin` | Pin or unpin comments |
| `private.notes` | Sign in to [private notes](../private/README.md) |
| `comments.official` | Post as the official representative; bypasses the address-pass requirement |

New accounts must check an address before signup; their saved address is used for comments and voting after sign-in. Visitors without an account can still comment and vote using a valid address pass. A self-delete hides the author's comment; if it has replies, a deleted-parent placeholder remains so those replies stay visible. Authors cannot self-delete a thread containing an official reply; a moderator with `comments.delete_any` can decide whether to remove that thread, including the official reply. Official comments are protected from edit, hide, and pin actions unless the actor also has `comments.official`. Deleted records are retained in the database.

For example, after the volunteer has signed up, grant that account moderation permissions by replacing the two usernames below:

```sql
INSERT INTO user_permissions (user_id, permission_key, granted_by)
SELECT target.id, p.permission_key, admin.id
FROM users AS target
JOIN users AS admin ON lower(admin.username) = lower('trusted-admin')
JOIN permissions AS p ON p.permission_key IN ('comments.hide', 'comments.delete_any')
WHERE lower(target.username) = lower('volunteer-account')
ON CONFLICT (user_id, permission_key) DO NOTHING;
```

Revoke a grant by deleting its row from `user_permissions`. There is no account-facing permission-management endpoint.

## Roles

The API reports a role worked out from permissions. Signed-out visitors are "everyone".

| Role | Has |
| --- | --- |
| rep | `comments.official` |
| volunteer | `comments.hide`, `comments.delete_any` or `comments.pin` |
| account | a sign-in and none of the above |

The rep and volunteers get a "View as" menu. It only changes what their own browser draws.

Pins come in two kinds. A superpin sits above the briefing. A pin sits on top of the comments. Both need `comments.pin`.

## Account recovery and email updates

An email address is optional. When supplied, the account stores its lowercase SHA-256 hash for account recovery. Checking the email-updates box additionally stores the address in plain text for the update list. A signed-in user can replace or remove their recovery email in account settings. Existing saved addresses are migrated into the recovery-hash column on the Worker's next startup.

New accounts also receive a four-word trail pass from the 2,048-word BIP-39 English list. Only its hash is stored; it is shown once at signup. A ranger badge is a downloadable HTML card with a QR login code. Anyone holding the card can access the account. Replacing a badge invalidates the prior code.

Recovery links and recovery-code sign-ins permit setting a new password without the old one for 30 minutes. Email recovery sends a single-use link that expires after 30 minutes; after signing in, users can also see their username. Recovery attempts are rate-limited by IP. Email delivery uses Resend; configure `RESEND_API_KEY` as a GitHub environment secret and `RECOVERY_FROM` as a verified sender address in the `test` and `prod` GitHub environments. Until both are configured, email recovery returns an explicit configuration error; trail pass and ranger badge recovery remain available.

Nothing is sent to Substack automatically. To move people over, run this and import the file in Substack's dashboard:

```sql
SELECT email FROM users WHERE wants_email AND email <> '';
```

## Limits

Per internet address per minute: sign-in 10, signup 10, address checks 10, AI questions 10, comments 5 (no limit for accounts with `comments.official`), and recovery-code guesses 10. Email recovery requests are limited to 5 per IP and 3 per email address per minute.

Up to 8 voters per household, except addresses in `OPEN_ADDRESSES`.

## Settings

- `DATABASE_URL`: Worker secret holding the Neon connection string. Deploys fail without it.
- `RESEND_API_KEY`, `RECOVERY_FROM`: Resend API key and verified sender address, supplied by the `test` and `prod` GitHub environments for account-recovery email.
- `OPEN_ADDRESSES`: production GitHub Actions secret, copied to the production Worker by the deploy workflow. Test deploys do not receive it.
- `DISTRICT_URL`, `SITE_DATA`, `ALLOWED_ORIGINS`: in `wrangler.jsonc`.

Pushes to the `test` branch deploy the isolated `session-test` API Worker and the static-assets Worker serving `docs/` at `https://session-test-site.david-chappell-office-it.workers.dev`. The test site calls the test API. Pushes to `main` deploy the production API Worker and the private redirect Worker; the existing GitHub Pages site also publishes from `main`.

## Not built

Account deletion, CSV export and private messages.

On its first request after deployment, the Worker moves legacy profile fields into user columns and the `addresses` table, then removes the old profile JSON and account-level household hash. Existing accounts without a saved address can still sign in, but must check an address before commenting or voting.

Names and House/Senate districts are stored on `users`; street, city, ZIP and unit are stored in the one-to-one `addresses` table. Household hashes remain only for voter-slot tracking and are derived from the saved address when needed.
