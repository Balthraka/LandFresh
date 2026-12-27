# Which outside hosts the page talks to

The page (`web/index.html`, built from `web/src`) has no privacy screen of its own; the legal pages (`legal/`) cover it. This list is what the privacy policy must cover. `test-web/e2e-real.py` fails if the page contacts a host that is not named here.

React, the planner, the airport list and the sunrise code are inside the page itself, so there is no CDN and no font host. The page has no script tag that points anywhere else.

| Host | What it is for | What it can see |
|---|---|---|
| `accounts.google.com` | The "Sign in with Google" button and script (loaded by the page when the sign-in screen opens). Google serves this script itself, so it cannot be pinned with a hash | Google sees that the visitor opened the page |
| The LandFresh Worker on Cloudflare (`landfresh-api.<subdomain>.workers.dev`) | Sign-in, the profile, trips, plan choices, done and missed steps, download and delete | Everything the visitor saves |
| GitHub Pages | Serves the page and the legal pages | The visitor's IP address |

No analytics, no ads, no fonts from outside, no location lookups, no email.
