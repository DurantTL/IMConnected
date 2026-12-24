# Security and spam protection


- Story text has HTML escaped and link syntax neutralized, because Astro renders raw HTML in `.md` files.
- Photos are checked by file signature (JPG, PNG, WebP or AVIF only), up to 6 photos at 10 MB each. The public form shrinks large JPG/PNG photos to a 2000 px long edge before upload; WebP and AVIF originals are retained. The server stores the received bytes unchanged.
- Spam protection: a hidden honeypot field, a minimum time to fill out the form, an Origin check, a per-IP hourly limit (`SUBMIT_RATE_LIMIT`), Cloudflare Turnstile, email domain checks and a confirmation email (see [Submissions and Studio in the dashboard](EDITOR-GUIDE.md#submissions-and-studio-in-the-dashboard)).
- Submitter email addresses and phone numbers live only in the dashboard database and the editor-only submitter panel (never in a pull request: there are none now). They are never logged, never in a story row, and never in the editor notification emails.
- There is no GitHub token to protect: the app makes no GitHub call.
- Photos are files in `DATA_DIR/media` (on the data volume, included in the nightly backup). If that folder ever gets large, move it to object storage and store URLs in `story_photos.url` instead.


## Roles and permissions

- Three roles: Administrator, Editor and Contributor (see [the editor guide](EDITOR-GUIDE.md#roles)). `users.access` (migration 042) defaults to `contributor`, so an account created without saying gets the least access; the role is read from the database on every request.
- `src/lib/permissions.ts` is the only decision point and refuses anything it does not recognise. It is applied in three places: the middleware (Contributors reach only an explicit list of admin addresses, so a new route is refused until listed), each route, and the shared publish, unpublish, reject, schedule, edit and photo functions.
- A draft a person may not open answers 404, the same as a missing one; an action they may not perform on a draft they can open answers 403. Contributor lists and counts are scoped in the SQL query.
- Submitter contact details, AI agent notes, source links and internal reject notes are never rendered for a Contributor, and new-submission emails never go to them.
- A scheduled draft publishes only if the person who scheduled it is still active and may still publish it.
- **Rollback:** an older image does not know about Contributors and would treat them as full Editors. Disable those accounts before rolling back. An Editor invited while the older image runs becomes a Contributor when the newer one returns; an administrator sets the role again.
- `scripts/test-permissions.mjs` tries every admin page, API route and draft action as each role and fails when one is added without being listed.
