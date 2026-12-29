# Private notes and whip counts

`session-private` is its own Cloudflare Worker with its own D1 database. The public board has no binding to it.

## Who can get in

Cloudflare Access sits in front of it. The Worker also checks the Access token on every request and refuses anything without one for `ALLOWED_EMAIL`. With any of these secrets missing it refuses everything.

| Secret | Value |
| --- | --- |
| `ACCESS_TEAM_DOMAIN` | `https://<team>.cloudflareaccess.com` |
| `ACCESS_AUD` | The Access application's audience tag |
| `ALLOWED_EMAIL` | The one address allowed in |

Set each with `npx wrangler secret put NAME -c private/wrangler.jsonc`, or in the Cloudflare dashboard. Never commit them.

## Limits

Anyone who can push to `main` or manage the Cloudflare account can change this code or read the database. Notes are not end-to-end encrypted.
