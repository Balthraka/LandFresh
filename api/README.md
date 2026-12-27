# LandFresh API

A small Cloudflare Worker plus D1 database for LandFresh, a jet lag planner. Google sign-in, and invite-only: with `ALLOW_SIGNUPS = "false"` only an address already in the `users` table can sign in, so a new deployment has no users until you add one with `scripts/invite.mjs`.

- `core/` is the shared sign-in and request layer (identical in every app of this family).
- `src/` holds the routes, validation and storage. `schema.sql` is the database.
- `engine/` is the circadian planner (runs in the browser, not in the Worker). `web/src` is the page.
- `npm install`, then `npm test`.

Replace the placeholders in `wrangler.toml` (database id, Google client id, allowed origin) with your own before deploying.
LandFresh gives general wellness guidance, not medical advice.
