# Private notes and whip counts

`session-private` is its own Cloudflare Worker with its own D1 database. The public board has no binding to it.

Lives at https://session-private.david-chappell-office-it.workers.dev

## Who can get in

You sign in with your bill board username and password. The account also needs the `private.notes` permission, which only a trusted Neon connection can grant:

```sql
INSERT INTO user_permissions (user_id, permission_key)
SELECT id, 'private.notes' FROM users WHERE id = 1
ON CONFLICT DO NOTHING;
```

The grant is tied to the account id, not the username. Sessions last 12 hours and are separate from the public board's. An account with the grant gets 10 sign-in tries an hour. You can change the password on this page, which signs the account out everywhere. There is no password reset.

## Limits

Use a long password you use nowhere else: it is the only lock. Ten bad tries an hour means someone guessing can also lock you out for that hour. Anyone who can push to `main` or manage the Cloudflare or Neon account can change this code or read the data. Notes are not end-to-end encrypted.
