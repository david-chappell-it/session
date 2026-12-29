# Private notes and whip counts

They live inside the bill board now: sign in on `/session` and open a bill. This folder only redirects the old address.

- Code: `worker/private.js` and `docs/whip.js`. Data: the D1 database `session-private`.
- The account needs the `private.notes` permission, granted from a trusted Neon connection:

```sql
INSERT INTO user_permissions (user_id, permission_key)
SELECT id, 'private.notes' FROM users WHERE id = 1
ON CONFLICT DO NOTHING;
```

- Notes need a sign-in from the last 12 hours. That account gets 10 sign-in tries an hour.
- The sign-in token sits in the browser on davidforutah.com, so any script running on that page could read the notes.
- Anyone who can push to `main` or manage the Cloudflare or Neon account can change this code or read the data.
- Desk positions come from Elevate Utah's 2027 House seating chart.
