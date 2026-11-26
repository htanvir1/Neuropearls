# NeuroPearls

Anonymous daily neurology learning pearls and a shared events calendar for a clinical team. Installable on phones (add to home screen) with a daily 8am pearl-of-the-day notification.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/htanvir1/neuropearls)

## What it runs on
- One Cloudflare Worker (free plan): serves the app, the API and the daily push at 08:00 UTC.
- One Cloudflare D1 database (free plan), created automatically by the deploy button. Tables are created on first use.
- No accounts. Everyone uses a shared **team code**. Pearls are stored with no name, device or IP.

## Setup
1. Click **Deploy to Cloudflare** above and sign in (or create a free Cloudflare account).
2. When asked, set:
   - `JOIN_CODE`: the code your team types once to open the app.
   - `ADMIN_CODE`: your private moderator code (delete any post, send a test reminder).
3. Deploy. Your app lives at `https://neuropearls.<your-subdomain>.workers.dev`.
4. Open it, enter the team code, then **Settings → Moderator code** on your own phone.

## For the team
- **iPhone:** open the link in Safari → Share → **Add to Home Screen** → open from the icon → tap **Daily reminder**.
- **Android / desktop:** open in Chrome or Edge → Install / Add to Home screen → tap **Daily reminder**.

## Notes
- Never post patient-identifiable information.
- Change the team code at any time in Cloudflare → Workers → neuropearls → Settings → Variables and secrets.
- Change the reminder time in `wrangler.jsonc` (`triggers.crons`, UTC).
- Local development: `npm install`, copy `.dev.vars.example` to `.dev.vars`, `npx wrangler dev`.

No patient-identifiable data, ever.
