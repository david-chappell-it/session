# Planned API (not built)

The starter has no server. Comments and votes stay in the browser's localStorage so the layout can be tested.

Planned endpoints when this moves to a real backend:

- `POST /accounts` with username and passcode. No email, no 2FA. Sessions stay logged in.
- `POST /bills/:id/votes` with `yea` or `nay`. Anyone can vote. Each vote gets a district tag when the address is in District 62.
- `POST /bills/:id/comments` and `DELETE /comments/:id`. Authors can edit and delete their own. Volunteers with the mod role can delete any comment.
- `GET /bills/:id/export.csv` for the CSV export.
- Private messages to the representative go in a separate table. Not public.

Open questions before building:

- Who hosts the backend, and is there a free tier that fits the traffic?
- Does the site store addresses? The gethelp form already decided against a privacy promise, so keep this aligned.
- Moderation policy for spam and abusive comments.
