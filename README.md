# ToolBot for Telegram

Posts in your Telegram groups and channels when chosen Kick streamers go live, with a Telegram Mini App for managing it.
Part of ToolBot (see the `gh-pages` and `bot` branches).

- `worker.js` is the whole bot: Telegram webhook, live checks (cron every minute, 3 checks per run), the Mini App page and its API.
- `src/app.html` is the Mini App source. After editing it, run `node scripts/build-app.mjs` to copy it into `worker.js`.
- Push to this branch deploys the Worker `toolbot-telegram` on the ToolBot Cloudflare account (`.github/workflows/deploy-telegram.yml`).
  It creates the D1 database `toolbot-telegram` if needed, sets the keys from GitHub secrets
  (`TELEGRAM_BOT_TOKEN`, `KICK_CLIENT_ID`, `KICK_CLIENT_SECRET`, `CLOUDFLARE_API_TOKEN`) and connects Telegram (`/setup`) automatically.
