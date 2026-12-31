// ToolBot: a tiny Kick chat bot for Giveaway Tools, running on Cloudflare Workers' free plan. It posts as the
// Kick app's own bot (bot badge) in channels whose streamer pressed Allow on their bot page; their Kick tokens
// live in Workers KV and are refreshed here, never in the site.
//
// Routes:  GET /allow -> the streamer allows the bot on Kick (once); /callback stores their token
//          POST /say {channel, event, data} from the site, POST /webhook from Kick (chat commands)
//          GET /channel?ch= for the site's bot pages, /room?ch=, /clips?ch=, /health, /setup

const SCOPES = "user:read channel:read chat:write events:subscribe";
const json = (data, status = 200) => new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json", ...CORS } });
const CORS = { "access-control-allow-origin": "*", "access-control-allow-headers": "content-type, x-bot-key, authorization", "access-control-allow-methods": "GET, POST, OPTIONS" };
const b64url = buf => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const randomString = n => b64url(crypto.getRandomValues(new Uint8Array(n)));
const page = (title, body) => new Response(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>${title}</title><body style="font:16px system-ui;background:#0b0e0f;color:#e8f0ea;padding:24px;max-width:520px;margin:auto"><h2>${title}</h2><p>${body}</p>`, { headers: { "content-type": "text/html;charset=utf-8" } });

function redirectUri(req) { return new URL("/callback", req.url).toString(); }

async function tokenRequest(env, params) {
  const r = await fetch("https://id.kick.com/oauth/token", {
    method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
    body: new URLSearchParams({ client_id: env.KICK_CLIENT_ID, client_secret: env.KICK_CLIENT_SECRET, ...params })
  });
  const t = await r.json().catch(() => ({}));
  if (!r.ok || !t.access_token) throw new Error("Kick token request failed: " + r.status + " " + JSON.stringify(t).slice(0, 200));
  return { access: t.access_token, refresh: t.refresh_token, exp: Date.now() + (t.expires_in || 3600) * 1000 };
}

async function accessToken(env, key) {   // key is "stok:<streamer's user id>"
  const tok = await env.STORE.get(key, "json");
  if (!tok) throw new Error("not signed in");
  if (Date.now() < tok.exp - 120000) return tok.access;
  const fresh = await tokenRequest(env, { grant_type: "refresh_token", refresh_token: tok.refresh });
  if (!fresh.refresh) fresh.refresh = tok.refresh;
  await env.STORE.put(key, JSON.stringify(fresh));
  return fresh.access;
}

async function kickApi(env, path, init = {}, key) {
  const r = await fetch("https://api.kick.com/public/v1" + path, {
    ...init, headers: { accept: "application/json", "content-type": "application/json", authorization: "Bearer " + await accessToken(env, key), ...(init.headers || {}) }
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Kick API ${path} -> ${r.status} ${JSON.stringify(data).slice(0, 200)}`);
  return data;
}

async function broadcasterId(env, slug) {
  slug = String(slug || "").trim().toLowerCase().replace(/^@/, "").replace(/_/g, "-");
  if (!/^[a-z0-9-]{2,40}$/.test(slug)) throw new Error("bad channel name");
  const cached = await env.STORE.get("ch:" + slug);
  if (cached) return Number(cached);
  const d = await kickApp(env, "/channels?slug=" + encodeURIComponent(slug));
  const id = d.data && d.data[0] && d.data[0].broadcaster_user_id;
  if (!id) throw new Error("channel not found: " + slug);
  await env.STORE.put("ch:" + slug, String(id));
  return id;
}

// Keyless mode: the site sends an event name and a few fields, and the bot builds the line itself, so
// nobody can make ToolBot say arbitrary text. Only requests from the site's own page are accepted, and
// each channel is rate limited.
const clean = (v, n = 40) => String(v == null ? "" : v).replace(/[\u0000-\u001f]/g, " ").replace(/\s+/g, " ").trim().slice(0, n);
const at = v => { const n = clean(v, 30).replace(/^@/, ""); return /^[A-Za-z0-9_.-]{1,30}$/.test(n) ? "@" + n : ""; };
const plural = (n, a, b) => `${n} ${n === 1 ? a : b}`;
const TEMPLATES = {
  test: () => "👋 Bot is connected and working!",
  winner: d => at(d.name) && (d.claim ? `🎲 A winner has been picked! ${at(d.name)}, type anything in chat within ${+d.secs || 30} seconds to claim it.` : `🎉 ${at(d.name)} won the giveaway! (${plural(+d.n || 0, "entry", "entries")})`),
  claimed: d => at(d.name) && `🎉 ${at(d.name)} has been picked and claimed the giveaway! Congrats!`,
  asleep: d => at(d.name) && `😴 ${at(d.name)} was sadly asleep and didn't claim in time, so they're out of this one.`,
  gtbOpen: d => `💰 Guess the Balance is open! Type ${clean(d.cmd, 15) || "!gtb"} <amount> to guess. One guess each${d.subs ? ", subs only" : ""}.`,
  gtbClose: d => `🔒 Guesses are closed! ${plural(+d.n || 0, "guess", "guesses")} in.`,
  gtbWin: d => at(d.name) ? `🏆 ${at(d.name)} wins Guess the Balance with ${clean(d.amount, 20)}! The balance was ${clean(d.final, 20)}.` : `The balance was ${clean(d.final, 20)}. Nobody won this round.`,
  callsOpen: d => `🎰 Slot calls are open! Type ${clean(d.cmd, 15) || "!call"} <slot name>. ${plural(+d.max || 1, "call", "calls")} each${d.subs ? ", subs only" : ""}.`,
  callsClose: d => `🔒 Slot calls are closed! ${plural(+d.n || 0, "call", "calls")} in.`,
  nowPlaying: d => at(d.name) && `▶️ Now playing ${clean(d.slot, 60)}, called by ${at(d.name)}`,
  bonus: d => at(d.name) && `🎁 ${clean(d.slot, 60)} (called by ${at(d.name)}) hit ${/^[aeiou]/i.test(clean(d.type)) ? "an" : "a"} ${clean(d.type, 10)} bonus! ${+d.n || 1} in the bonus hunt.`,
  callAck: d => at(d.name) && `${at(d.name)} called ${clean(d.slot, 60)} (${+d.i || 1}/${+d.max || 1})`,
  raid: d => at(d.name) && `🚨 Thank you ${at(d.name)} for the raid${+d.viewers > 0 ? " with " + plural(+d.viewers, "viewer", "viewers") : ""}! Everyone go check them out and drop a follow: https://kick.com/${at(d.name).slice(1).toLowerCase().replace(/_/g, "-")}`
};
const STREAMER_ONLY = new Set(["test", "winner", "claimed", "asleep", "gtbOpen", "gtbClose", "gtbWin", "callsOpen", "callsClose", "nowPlaying", "bonus", "callAck"]);
async function modSession(req, env) {   // a signed-in mod whose name is still on the access list, else null
  const tk = bearer(req), m = /^[A-Za-z0-9_-]{20,80}$/.test(tk) ? await env.STORE.get("ms:" + tk, "json") : null;
  const access = m ? (await env.STORE.get("modaccess", "json")) || [] : [];
  return m && access.some(x => x.name === modName(m.name)) ? m : null;
}
const DB_FIELDS = ["kick", "telegram", "discord", "stake"];
const CONNECT_TTL_MS = 30 * 60 * 1000;   // a Telegram /connect link works this long
const escHtml = t => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
const modName = v => { const n = String(v || "").trim().replace(/^@/, "").toLowerCase(); return /^[a-z0-9_-]{2,40}$/.test(n) ? n : ""; };
const bearer = req => (req.headers.get("authorization") || "").replace(/^Bearer\s+/, "");
// Viewers (anyone with a Kick account) sign in on the site's Settings to see and add their connected accounts.
// A streamer session works too. Returns { uid, name } or null.
async function acctSession(req, env) {
  const t = bearer(req);
  if (t.length <= 20) return null;
  return (await env.STORE.get("as:" + t, "json")) || (await env.STORE.get("ss:" + t, "json"));
}
const nkick = s => String(s || "").trim().replace(/^@/, "").toLowerCase().replace(/-/g, "_");
// Add verified details to someone's entry in the mod tools user database (made if they have none yet).
async function udbLink(env, kick, fields) {
  const list = (await env.STORE.get("moddb", "json")) || [];
  const e = list.find(x => x.kick && nkick(x.kick) === nkick(kick));
  if (e) Object.assign(e, fields, { eby: "Connected on toolbot.live", eat: Date.now() });
  else if (list.length < 5000) list.push({ id: randomString(9), kick, telegram: "", discord: "", stake: "", by: "Connected on toolbot.live", at: Date.now(), ...fields });
  else return false;
  await env.STORE.put("moddb", JSON.stringify(list));
  return true;
}
const OVCFG_BOOL = ["chat", "notes", "alerts", "giveaway", "calls", "hunt", "raids"];
const OVCFG_NUM = [["size", 50, 300], ["psize", 50, 200], ["lines", 1, 30], ["fade", 0, 600]];
async function streamerSession(req, env) {
  const t = bearer(req);
  return t.length > 20 ? await env.STORE.get("ss:" + t, "json") : null;
}
async function rateOk(env, channel) {
  const k = "rl:" + channel + ":" + Math.floor(Date.now() / 60000);
  const n = Number(await env.STORE.get(k) || 0);
  if (n >= 12) return false;
  await env.STORE.put(k, String(n + 1), { expirationTtl: 120 });
  return true;
}
function fromSite(req, env) {
  const o = req.headers.get("origin") || "";
  return o === new URL(env.SITE_URL).origin || o === "https://toolbot.live" || o === "https://www.toolbot.live" || o === "https://jaydabnknt.github.io" || /^https:\/\/([a-z0-9-]+\.)?toolbott?(-[a-z0-9]+)?\.pages\.dev$/.test(o);
}

async function checkKey(req, env) {
  const key = req.headers.get("x-bot-key") || "";
  const real = await env.STORE.get("sitekey");
  return !!real && key.length > 20 && key === real;
}

// ---------- chat commands (work on their own, no site needed) ----------
// Kick sends every chat message in BOT_CHANNEL to /webhook (set in the Kick developer app). The bot checks
// Kick's signature, then answers commands. Kick has no API for bots to cut clips, so !clip saves a
// timestamped marker instead; the list is at /clips.
async function appToken(env) {
  const c = await env.STORE.get("apptoken", "json");
  if (c && c.cid === env.KICK_CLIENT_ID && Date.now() < c.exp - 120000) return c.access;   // a new Kick app gets a new token
  const t = await tokenRequest(env, { grant_type: "client_credentials" });
  await env.STORE.put("apptoken", JSON.stringify({ ...t, cid: env.KICK_CLIENT_ID }));
  return t.access;
}
async function kickApp(env, path, init = {}) {
  const r = await fetch("https://api.kick.com/public/v1" + path, {
    ...init, headers: { accept: "application/json", "content-type": "application/json", authorization: "Bearer " + await appToken(env), ...(init.headers || {}) }
  });
  const data = await r.json().catch(() => ({}));
  if (!r.ok) throw new Error(`Kick API ${path} -> ${r.status} ${JSON.stringify(data).slice(0, 300)}`);
  return data;
}
async function subscribeChat(env, slug = env.BOT_CHANNEL, only) {   // only: e.g. ["chat.message.sent"] for log-only channels
  const id = await broadcasterId(env, slug);
  const have = await kickApp(env, "/events/subscriptions?broadcaster_user_id=" + id).catch(e => ({ error: String(e.message) }));
  const want = only || ["chat.message.sent", ...ALERT_EVENTS, ...String(env.EXTRA_EVENTS || "").split(",").map(x => x.trim()).filter(Boolean)];
  const got = new Set((have.data || []).map(x => x.event || x.name));
  const missing = want.filter(n => !got.has(n));
  // ban/timeout events for the chat logs: asked for on their own, so if Kick refuses them the chat subscription still works
  if (!got.has("moderation.banned") && !have.error) {
    const r = await kickApp(env, "/events/subscriptions", { method: "POST", body: JSON.stringify({ broadcaster_user_id: id, method: "webhook", events: [{ name: "moderation.banned", version: 1 }] }) }).then(() => "ok").catch(e => String(e.message || e).slice(0, 300));
    const prev = await env.STORE.get("modsub:" + slug, "json").catch(() => null);   // KV writes are scarce: only when the answer changes
    if (!prev || prev.r !== r) await env.STORE.put("modsub:" + slug, JSON.stringify({ at: Date.now(), r })).catch(() => {});
  }
  if (!missing.length) return { ok: true, already: true, have: have.data };
  const res = await kickApp(env, "/events/subscriptions", { method: "POST", body: JSON.stringify({ broadcaster_user_id: id, method: "webhook", events: missing.map(name => ({ name, version: 1 })) }) });
  return { ok: true, res, before: have };
}
let kickKey = null;
async function verifyKick(req, body) {
  const id = req.headers.get("kick-event-message-id"), ts = req.headers.get("kick-event-message-timestamp"), sig = req.headers.get("kick-event-signature");
  if (!id || !ts || !sig) return false;
  if (!kickKey) {
    const d = await fetch("https://api.kick.com/public/v1/public-key").then(r => r.json());
    const pem = (d.data && d.data.public_key) || "";
    const der = Uint8Array.from(atob(pem.replace(/-----[^-]+-----|\s/g, "")), c => c.charCodeAt(0));
    kickKey = await crypto.subtle.importKey("spki", der, { name: "RSASSA-PKCS1-v1_5", hash: "SHA-256" }, false, ["verify"]);
  }
  const sigBytes = Uint8Array.from(atob(sig), c => c.charCodeAt(0));
  return crypto.subtle.verify("RSASSA-PKCS1-v1_5", kickKey, sigBytes, new TextEncoder().encode(`${id}.${ts}.${body}`));
}
const hms = s => { s = Math.max(0, Math.floor(s)); const h = Math.floor(s / 3600), m = Math.floor(s / 60) % 60, x = s % 60; return (h ? h + ":" + String(m).padStart(2, "0") : m) + ":" + String(x).padStart(2, "0"); };
async function liveStart(env, id) {
  const d = await kickApp(env, "/livestreams?broadcaster_user_id=" + id).catch(() => ({}));
  const ls = d.data && d.data[0];
  return ls && ls.started_at ? Date.parse(ls.started_at) : null;
}
// Post a line in a channel as the app's bot (the one with the bot badge). Kick only allows that with the
// streamer's permission, which they give once with the Allow button on their bot page (/allow).
async function postAsBot(env, broadcasterUserId, text) {
  if (!(await env.STORE.get("stok:" + broadcasterUserId))) throw new Error("this channel hasn't pressed Allow on its bot page");
  await kickApi(env, "/chat", { method: "POST", body: JSON.stringify({ content: text.slice(0, 500), type: "bot" }) }, "stok:" + broadcasterUserId);
}
async function setOnce(env, k, v) { if ((await env.STORE.get(k)) !== v) await env.STORE.put(k, v); }

// Short-lived flags (repeat deliveries, cooldowns) are kept in memory: KV's free plan only allows 1,000
// writes a day, and a busy chat would use that up. A flag can be lost when Cloudflare restarts the worker;
// that only means a command might answer twice.
const flags = new Map();
function flag(k, secs) {
  const now = Date.now();
  if (flags.size > 5000) for (const [x, t] of flags) if (t < now) flags.delete(x);
  if ((flags.get(k) || 0) > now) return false;
  flags.set(k, now + secs * 1000); return true;
}

// ---------- chat logs (mod tools) ----------
// Every chat message in channels with the bot goes into the free D1 database (binding DB). D1's free plan allows
// about 100k row writes a day, so a user's row (name, picture, last seen) is refreshed at most every 10 minutes.
let dbReady = null;
function chatDb(env) {
  if (!env.DB) return null;
  if (!dbReady) dbReady = env.DB.batch([
    env.DB.prepare("CREATE TABLE IF NOT EXISTS users (uid INTEGER PRIMARY KEY, name TEXT, pic TEXT, first INTEGER, last INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS msgs (id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER, ch TEXT, text TEXT, at INTEGER)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS msgs_uid ON msgs (uid, id)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS users_last ON users (last)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS shares (id TEXT PRIMARY KEY, uid INTEGER, name TEXT, color TEXT, pic TEXT, msgs TEXT, n INTEGER, by TEXT, at INTEGER)"),
    env.DB.prepare("CREATE TABLE IF NOT EXISTS rolls (id TEXT PRIMARY KEY, ch TEXT, at INTEGER, keyword TEXT, luck INTEGER, pool TEXT, n INTEGER, seed TEXT, hash TEXT, ticket INTEGER, winner TEXT)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS rolls_ch ON rolls (ch, at)"),
    // bans and timeouts (Kick's moderation.banned event): kind "ban" | "timeout" | "unban" (seen chatting again while banned)
    env.DB.prepare("CREATE TABLE IF NOT EXISTS mods (id INTEGER PRIMARY KEY AUTOINCREMENT, uid INTEGER, ch TEXT, at INTEGER, until INTEGER, kind TEXT, by TEXT, reason TEXT)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS mods_uid ON mods (uid, ch, id)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS mods_ch ON mods (ch, id)"),
    // ideas from the site's Feedback page (no sign-in; ip is a salted hash, only used to slow down spam)
    env.DB.prepare("CREATE TABLE IF NOT EXISTS feedback (id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT, idea TEXT, at INTEGER, ip TEXT)"),
    env.DB.prepare("CREATE INDEX IF NOT EXISTS feedback_ip ON feedback (ip, at)"),
    // the all-in-one OBS overlay's switches, per channel (which parts show, chat size, side)
    env.DB.prepare("CREATE TABLE IF NOT EXISTS ovcfg (ch TEXT PRIMARY KEY, data TEXT, at INTEGER)"),
  ]).then(async () => {   // columns added later (name colour, badges); "duplicate column" just means they're there
    for (const sql of ["ALTER TABLE users ADD COLUMN color TEXT", "ALTER TABLE msgs ADD COLUMN badges TEXT"]) await env.DB.prepare(sql).run().catch(() => {});
  }).catch(e => { dbReady = null; throw e; });
  return dbReady.then(() => env.DB);
}
async function logChat(env, slug, ev) {
  const s = ev.sender || {}, uid = Number(s.user_id), text = String(ev.content || "").slice(0, 500);
  if (!uid || !text) return;
  const db = await chatDb(env); if (!db) return;
  const at = Date.parse(ev.created_at) || Date.now(), pic = /^https:\/\//.test(s.profile_picture || "") ? String(s.profile_picture) : "";
  const id = s.identity || {}, color = /^#[0-9a-f]{3,8}$/i.test(id.username_color || "") ? id.username_color : "";
  // "subscriber:5,moderator": the type, plus the count where Kick gives one (sub months, gifted subs) so the logs can show the right badge
  const badges = (id.badges || []).map(b => { const t = String(b.type || b.text || "").toLowerCase().replace(/[^a-z_]/g, ""), n = Math.floor(Number(b.count)); return t && (n > 0 ? t + ":" + Math.min(n, 999999) : t); }).filter(Boolean).slice(0, 6).join(",");
  const q = [db.prepare("INSERT INTO msgs (uid, ch, text, at, badges) VALUES (?, ?, ?, ?, ?)").bind(uid, slug, text, at, badges)];
  // Kick sends no unban event. If someone types while their last ban (or timeout) in this channel is still on,
  // a mod must have lifted it: note that once. One indexed lookup per message, cheap in rows read.
  const last = await db.prepare("SELECT kind, until FROM mods WHERE uid = ? AND ch = ? AND kind != 'delete' ORDER BY id DESC LIMIT 1").bind(uid, slug).first().catch(() => null);
  if (last && (last.kind === "ban" || (last.kind === "timeout" && last.until > at + 5000))) q.push(db.prepare("INSERT INTO mods (uid, ch, at, until, kind, by, reason) VALUES (?, ?, ?, NULL, 'unban', '', '')").bind(uid, slug, at));
  if (flag("lu:" + uid, 600)) q.push(db.prepare("INSERT INTO users (uid, name, pic, first, last, color) VALUES (?, ?, ?, ?, ?, ?) ON CONFLICT(uid) DO UPDATE SET name = excluded.name, pic = CASE WHEN excluded.pic = '' THEN users.pic ELSE excluded.pic END, last = excluded.last, color = CASE WHEN excluded.color = '' THEN users.color ELSE excluded.color END").bind(uid, String(s.username || "").slice(0, 40), pic, at, at, color));
  await db.batch(q);
}

// Rows of mods (oldest first, any channels) -> { bans, timeouts, active: "ban"|"timeout"|"", until, ch }.
// active = their latest record in a channel is a ban, or a timeout that hasn't ended (an "unban" record clears it).
function modSummary(rows, now = Date.now()) {
  const out = { bans: 0, timeouts: 0, active: "", until: 0, ch: "" }, last = {};
  for (const r of rows) { if (r.kind === "delete") continue; if (r.kind === "ban") out.bans++; else if (r.kind === "timeout") out.timeouts++; last[r.ch] = r; }
  for (const ch in last) {
    const r = last[ch];
    if (r.kind === "ban") { out.active = "ban"; out.ch = ch; out.until = 0; break; }
    if (r.kind === "timeout" && r.until > now && r.until > out.until) { out.active = "timeout"; out.until = r.until; out.ch = ch; }
  }
  return out;
}
// A ban or timeout in a logged channel. Kick's moderation.banned: banned_user, moderator, broadcaster,
// metadata {reason, created_at, expires_at}; expires_at is null for a permanent ban, a time for a timeout.
async function onBan(env, ev) {
  const b = ev.banned_user || {}, mod = ev.moderator || {}, chan = ev.broadcaster || {}, md = ev.metadata || {};
  const uid = Number(b.user_id), slug = normSlug(chan.channel_slug || chan.username);
  if (!uid || !slug) return;
  if (!(await isEnabled(env, slug)) && !(await logChans(env)).some(c => c.slug === slug)) return;
  const db = await chatDb(env); if (!db) return;
  const at = Date.parse(md.created_at) || Date.now(), until = Date.parse(md.expires_at) || null;
  const pic = /^https:\/\//.test(b.profile_picture || "") ? String(b.profile_picture) : "";
  await db.batch([
    db.prepare("INSERT INTO mods (uid, ch, at, until, kind, by, reason) VALUES (?, ?, ?, ?, ?, ?, ?)").bind(uid, slug, at, until, until ? "timeout" : "ban", String(mod.username || "").slice(0, 40), String(md.reason || "").slice(0, 300)),
    // someone banned before ever typing still gets a row, so mods can look them up
    db.prepare("INSERT INTO users (uid, name, pic, first, last, color) VALUES (?, ?, ?, ?, ?, '') ON CONFLICT(uid) DO NOTHING").bind(uid, String(b.username || "").slice(0, 40), pic, at, at),
  ]);
}

// ---------- channels that use ToolBot ----------
// Any streamer can add the bot from their page on the site (?c=name): they get a short code, put it in their
// stream title or channel bio for a moment, and the bot checks it there. Nobody signs in to anything.
const normSlug = v => String(v || "").trim().toLowerCase().replace(/^https?:\/\/(www\.)?kick\.com\//, "").replace(/[/?#].*$/, "").replace(/^@/, "").replace(/_/g, "-");
async function channelList(env) {
  const list = (await env.STORE.get("channels", "json")) || [];
  if (!list.some(c => c.slug === env.BOT_CHANNEL)) list.unshift({ slug: env.BOT_CHANNEL, since: 0 });
  return list;
}
const isBanned = async (env, slug) => ((await env.STORE.get("banned", "json")) || []).some(x => x.slug === normSlug(slug));
// Log-only channels (mod tools): the bot doesn't post there, it only keeps chat logs. KV "logchans" [{slug, at, by}].
let logChansCache = null;
async function logChans(env, fresh) {
  if (!fresh && logChansCache && logChansCache.until > Date.now()) return logChansCache.list;
  const list = (await env.STORE.get("logchans", "json")) || [];
  logChansCache = { list, until: Date.now() + 60000 }; return list;
}
const isEnabled = async (env, slug) => (await channelList(env)).some(c => c.slug === normSlug(slug));
async function unsubscribe(env, slug) {
  const id = await broadcasterId(env, slug);
  const have = await kickApp(env, "/events/subscriptions?broadcaster_user_id=" + id).catch(() => ({}));
  for (const x of have.data || []) await kickApp(env, "/events/subscriptions?id=" + encodeURIComponent(x.id), { method: "DELETE" }).catch(() => {});
}
// ---------- access keys (Jay's dashboard) ----------
// Each key is its own KV entry "key:TB-XXXX-XXXX" with { note, at, ch?, usedBy?, usedAt? } as metadata, and each
// request is "req:<slug>" with { note, at, approved? }, so two changes close together can't overwrite each
// other. A key with ch only works for that channel (that's what approving a request makes).
// KV listings can show an old copy for up to a minute, so a key revoked a moment ago would come back on the
// next change. Every change is also written to one small "recent" record (read directly, so it's current),
// which is laid over the listing for 10 minutes.
async function listMeta(env, prefix) {
  const out = {}; let cursor;
  do { const r = await env.STORE.list({ prefix, cursor }); for (const k of r.keys) out[k.name.slice(prefix.length)] = k.metadata || {}; cursor = r.list_complete ? null : r.cursor; } while (cursor);
  if (prefix === "key:" || prefix === "req:") {
    const recent = (await env.STORE.get("recent", "json")) || {};
    for (const n in recent) if (n.startsWith(prefix)) { const k = n.slice(prefix.length); if (recent[n].rec) out[k] = recent[n].rec; else delete out[k]; }
  }
  return out;
}
async function saveMeta(env, name, rec) {   // rec null deletes
  if (rec) await env.STORE.put(name, "1", { metadata: rec }); else await env.STORE.delete(name);
  const recent = (await env.STORE.get("recent", "json")) || {}, now = Date.now();
  for (const n in recent) if (now - recent[n].t > 600000) delete recent[n];
  recent[name] = { t: now, rec: rec || null };
  await env.STORE.put("recent", JSON.stringify(recent));
}
const getKeys = env => listMeta(env, "key:"), getRequests = env => listMeta(env, "req:");
const putKey = (env, k, rec) => saveMeta(env, "key:" + k, rec);
const putReq = (env, slug, rec) => saveMeta(env, "req:" + slug, rec);
async function findKey(env, key, slug) {   // a usable key for this channel: the one typed, or one made for it
  const keys = await getKeys(env);
  if (key && keys[key] && !keys[key].usedBy && (!keys[key].ch || keys[key].ch === slug)) return key;
  return Object.keys(keys).find(k => keys[k].ch === slug && !keys[k].usedBy) || null;
}
const newKey = () => "TB-" + Array.from(crypto.getRandomValues(new Uint8Array(8)), b => "ABCDEFGHJKLMNPQRSTUVWXYZ23456789"[b % 32]).join("").replace(/(.{4})(.{4})/, "$1-$2");
async function removeChannel(env, slug) {
  if (slug === env.BOT_CHANNEL) return;
  const id = await broadcasterId(env, slug).catch(() => 0);
  await env.STORE.put("channels", JSON.stringify((await channelList(env)).filter(c => c.slug !== slug)));
  if (id) { await env.STORE.delete("stok:" + id); await unsubscribe(env, slug).catch(() => {}); }
}
// Channels that pressed Allow before the dashboard existed (or whose join got lost when two saves of the list
// overlapped) still have a streamer token "stok:<id>". Put any of those back on the list.
async function syncChannels(env) {
  const list = await channelList(env), have = new Set(list.map(c => String(c.id || "")));
  let names = null, changed = false;
  for (const uid of Object.keys(await listMeta(env, "stok:"))) {
    if (have.has(uid)) continue;
    let slug = await kickApp(env, "/channels?broadcaster_user_id=" + uid).then(d => d.data && d.data[0] && d.data[0].slug).catch(() => null);
    if (!slug) {   // Kick didn't answer: look for the name we saved for this id
      if (!names) { names = {}; for (const k of Object.keys(await listMeta(env, "ch:"))) names[await env.STORE.get("ch:" + k)] = k; }
      slug = names[uid];
    }
    if (!slug) continue;
    slug = normSlug(slug);
    const c = list.find(x => x.slug === slug);
    if (c) { if (!c.id) { c.id = Number(uid); changed = true; } continue; }
    list.push({ slug, id: Number(uid), since: 0, before: true }); changed = true;
    await env.STORE.put("ch:" + slug, uid);
    await subscribeChat(env, slug).catch(() => {});
  }
  if (changed) await env.STORE.put("channels", JSON.stringify(list));
  return list;
}
async function adminOk(req, env) {
  const t = (req.headers.get("authorization") || "").replace(/^Bearer\s+/, "");
  return t.length > 20 && !!(await env.STORE.get("sess:" + t));
}

// Mods add, edit and delete a channel's own commands with !tb add|edit|delete.
const MGMT = "tb";
const BUILTINS = [
  ["!commands", "Shows this list", "Everyone"],
  ["!uptime", "Shows stream uptime", "Everyone"],
  ["!followage", "Shows how long you've followed", "Everyone"],
  ["!followers", "Shows the follower count", "Everyone"],
  ["!watchtime", "Shows your watchtime", "Everyone"],
  ["!top", "Shows the top 5 by watchtime", "Everyone"],
  ["!clip [seconds]", "Clips the last 30s (max 120)", "Everyone"],
  ["!so name", "Shoutout a streamer", "Mods"],
  ["!" + MGMT + " add/edit/delete", "Adds, edits or deletes a command", "Mods"]
];
const RESERVED = new Set(["commands", "clip", "uptime", "so", MGMT, "gtb", "followage", "followers", "watchtime", "top"]);

// Chat activity for !watchtime / !top. Kick doesn't tell bots who is watching, so someone counts as watching
// for up to 10 minutes after each message they send while the stream is live. Totals are saved to KV every
// 5 minutes.
const pending = new Map(), lastSave = new Map(), liveCache = new Map();
async function isLive(env, bid) {
  const c = liveCache.get(bid);
  if (c && Date.now() - c.at < 60000) return c.live;
  const live = !!(await liveStart(env, bid));
  liveCache.set(bid, { live, at: Date.now() }); return live;
}
async function loyalty(env, slug) {   // saved totals plus what hasn't been saved yet
  const saved = (await env.STORE.get("loyal:" + slug, "json")) || {};
  for (const [name, p] of pending.get(slug) || []) { const t = saved[name] || (saved[name] = { m: 0 }); t.m += p.m; }
  return saved;
}
async function noteChat(env, slug, bid, who) {
  if (!(await isLive(env, bid))) return;
  const key = who.toLowerCase(), map = pending.get(slug) || new Map(); pending.set(slug, map);
  const p = map.get(key) || { m: 0, last: 0 }, now = Date.now();
  if (p.last) p.m += Math.min(10, (now - p.last) / 60000);
  p.last = now; map.set(key, p);
  if (now - (lastSave.get(slug) || now - 1) < 300000) { if (!lastSave.has(slug)) lastSave.set(slug, now); return; }
  lastSave.set(slug, now);
  const all = await loyalty(env, slug);
  for (const q of map.values()) q.m = 0;
  await env.STORE.put("loyal:" + slug, JSON.stringify(all));
}
function since(t) {   // "1 year, 2 months, 5 days"
  const a = new Date(t), b = new Date(Date.now());
  let mo = (b.getUTCFullYear() - a.getUTCFullYear()) * 12 + b.getUTCMonth() - a.getUTCMonth();
  if (b.getUTCDate() < a.getUTCDate()) mo--;
  const from = new Date(a); from.setUTCMonth(a.getUTCMonth() + mo);
  const d = Math.floor((b - from) / 86400000), y = Math.floor(mo / 12); mo %= 12;
  const part = (n, w) => n ? `${n} ${w}${n === 1 ? "" : "s"}` : "";
  return [part(y, "year"), part(mo, "month"), part(d, "day")].filter(Boolean).join(", ") || "less than a day";
}
const dur = mins => { mins = Math.floor(mins); const d = Math.floor(mins / 1440), h = Math.floor(mins / 60) % 24, m = mins % 60; return [d && d + "d", h && h + "h", m + "m"].filter(Boolean).join(" "); };
async function kickV2(path) {
  const r = await fetch("https://kick.com/api/v2/" + path, { headers: { accept: "application/json", "user-agent": "Mozilla/5.0" } });
  return r.ok ? r.text() : "";
}
async function onChat(env, ev) {
  const text = String(ev.content || "").trim(), who = (ev.sender && ev.sender.username) || "";
  const chan = ev.broadcaster || {}, bid = chan.user_id, slug = normSlug(chan.channel_slug || chan.username);
  // Ignore the bot's own messages: by its Kick user id (its chat name comes from the Kick app and can differ), or by name.
  const self = Number(ev.sender && ev.sender.user_id) === Number(env.BOT_USER_ID) || who.replace(/^@/, "").toLowerCase() === String(env.BOT_USERNAME).toLowerCase();
  if (!bid || self) return;
  if (ev.message_id && !flag("msg:" + ev.message_id, 600)) return;   // the same chat message can arrive twice
  if (!(await isEnabled(env, slug))) {   // a log-only channel: just keep the chat log
    if ((await logChans(env)).some(c => c.slug === slug)) await logChat(env, slug, ev).catch(e => env.STORE.put("lastdberror", String(e.message || e).slice(0, 300)).catch(() => {}));
    return;
  }
  const badges = ((ev.sender && ev.sender.identity && ev.sender.identity.badges) || []).map(b => String(b.type || b.text || "").toLowerCase());
  const isStreamer = normSlug(who) === slug || badges.includes("broadcaster");
  const isMod = isStreamer || badges.some(b => /moderator|^mod$/.test(b));
  await logChat(env, slug, ev).catch(e => env.STORE.put("lastdberror", String(e.message || e).slice(0, 300)).catch(() => {}));
  await noteChat(env, slug, bid, who).catch(() => {});
  if (!text.startsWith("!")) return;
  const [cmd, arg] = [text.split(/\s+/)[0].toLowerCase(), text.split(/\s+/)[1] || ""];
  const cdKey = "cd:" + bid + ":" + cmd;                      // a few seconds' cooldown per command
  const cooldown = secs => flag(cdKey, secs);
  if (flags.get(cdKey) > Date.now()) return;
  const target = (arg || who).replace(/^@/, "").replace(/[^A-Za-z0-9_-]/g, "");
  if (cmd === "!followage") {
    cooldown(5);
    const t = await kickV2(`channels/${slug}/users/${encodeURIComponent(target.toLowerCase())}`).catch(() => "");
    const m = t.match(/"following_since"\s*:\s*"([^"]+)"/);
    if (!m) return postAsBot(env, bid, `@${target} isn't following ${chan.username || slug}.`);
    return postAsBot(env, bid, `@${target} has been following for ${since(Date.parse(m[1]))}`);
  }
  if (cmd === "!followers") {
    cooldown(15);
    const t = await kickV2("channels/" + slug).catch(() => ""), m = t.match(/"followers_?[cC]ount"\s*:\s*(\d+)/);
    return postAsBot(env, bid, m ? `${chan.username || slug} has ${Number(m[1]).toLocaleString("en-US")} followers` : "Couldn't get the follower count right now.");
  }
  if (cmd === "!watchtime") {
    cooldown(5);
    const t = (await loyalty(env, slug))[target.toLowerCase()] || { m: 0 };
    return postAsBot(env, bid, `@${target} has watched for ${dur(t.m)}`);
  }
  if (cmd === "!top") {
    cooldown(15);
    const top = Object.entries(await loyalty(env, slug)).filter(([n]) => normSlug(n) !== slug && n.toLowerCase() !== String(env.BOT_USERNAME).toLowerCase())   // not the streamer (it's their channel) or the bot
      .sort((a, b) => b[1].m - a[1].m).slice(0, 5);
    return postAsBot(env, bid, top.length ? "🏆 " + top.map(([n, t], i) => `${i + 1}. ${n} (${dur(t.m)})`).join(" · ") : "No watchtime yet.");
  }
  if (cmd === "!clip") {
    cooldown(60);
    const secs = Math.min(120, Math.max(5, parseInt(arg, 10) || 30));
    const start = await liveStart(env, bid);
    if (!start) return postAsBot(env, bid, `@${who} the stream isn't live, so there's nothing to clip.`);
    const end = (Date.now() - start) / 1000;
    const list = (await env.STORE.get("clips:" + bid, "json")) || [];
    list.unshift({ by: who, secs, from: Math.max(0, end - secs), to: end, stream: start, at: Date.now() });
    await env.STORE.put("clips:" + bid, JSON.stringify(list.slice(0, 200)));
    return postAsBot(env, bid, `📌 @${who} marked a clip: ${hms(end - secs)} to ${hms(end)} of this stream (last ${secs}s). Saved for the streamer to cut from the VOD.`);
  }
  if (cmd === "!uptime") {
    cooldown(60);
    const start = await liveStart(env, bid);
    return postAsBot(env, bid, start ? `⏱️ Live for ${hms((Date.now() - start) / 1000)}` : "The stream is offline.");
  }
  if (cmd === "!so") {
    if (!isMod) return;
    const target = arg.replace(/^@/, "").replace(/^https?:\/\/(www\.)?kick\.com\//i, "").replace(/[^A-Za-z0-9_-]/g, "");
    if (!target) return postAsBot(env, bid, "Usage: !so name");
    cooldown(10);
    return postAsBot(env, bid, await shoutout(env, target));
  }
  if (cmd === "!commands") {
    cooldown(30);
    return postAsBot(env, bid, `Here are the available commands: ${env.SITE_URL}?c=${slug}`);
  }
  const key = "cmds:" + slug;
  if (cmd === "!" + MGMT) {
    if (!isMod) return;
    const m = text.match(new RegExp("^!" + MGMT + String.raw`\s+(\S+)(?:\s+!?(\S+))?(?:\s+([\s\S]+))?$`, "i")) || [];
    const sub = (m[1] || "").toLowerCase(), name = (m[2] || "").toLowerCase(), reply = clean(m[3], 400);
    const cmds = (await env.STORE.get(key, "json")) || {};
    const usage = `Usage: !${MGMT} add command text · !${MGMT} edit command text · !${MGMT} delete command`;
    if (sub !== "add" && sub !== "edit" && !/^(del|delete|remove)$/.test(sub)) return postAsBot(env, bid, usage);
    if (!/^[a-z0-9_]{1,20}$/.test(name)) return postAsBot(env, bid, usage);
    if (RESERVED.has(name)) return postAsBot(env, bid, `!${name} is built in, so pick another name.`);
    if (sub === "add" || sub === "edit") {
      if (!reply) return postAsBot(env, bid, usage);
      if (sub === "add" && cmds[name]) return postAsBot(env, bid, `!${name} already exists. Use !${MGMT} edit ${name} text to change it.`);
      if (sub === "edit" && !cmds[name]) return postAsBot(env, bid, `There's no !${name} yet. Use !${MGMT} add ${name} text.`);
      if (sub === "add" && Object.keys(cmds).length >= 100) return postAsBot(env, bid, "This channel already has 100 commands. Delete one first.");
      cmds[name] = { text: reply, by: who, at: Date.now() };
      await env.STORE.put(key, JSON.stringify(cmds));
      return postAsBot(env, bid, sub === "add" ? `✅ Added !${name}` : `✏️ Updated !${name}`);
    }
    if (!cmds[name]) return postAsBot(env, bid, `There's no !${name}.`);
    delete cmds[name];
    await env.STORE.put(key, JSON.stringify(cmds));
    return postAsBot(env, bid, `🗑️ Deleted !${name}`);
  }
  const all = (await env.STORE.get(key, "json")) || {}, custom = all[cmd.slice(1)];
  if (custom) {
    cooldown(5);
    if (/\{count\}/i.test(custom.text)) { custom.count = (custom.count || 0) + 1; await env.STORE.put(key, JSON.stringify(all)); }
    return postAsBot(env, bid, custom.text.replace(/\{user\}/gi, "@" + who).replace(/\{touser\}/gi, "@" + target).replace(/\{count\}/gi, String(custom.count || 0)));
  }
}
async function channelInfo(env, slug) {
  slug = String(slug).toLowerCase().replace(/_/g, "-");
  const d = await kickApp(env, "/channels?slug=" + encodeURIComponent(slug)).catch(() => ({}));
  return d.data && d.data[0];
}
async function shoutout(env, name) {
  const ch = await channelInfo(env, name);
  const slug = (ch && ch.slug) || name.toLowerCase().replace(/_/g, "-");
  const what = ch && ch.category && ch.category.name ? ` · last streaming ${ch.category.name}` : "";
  return ch ? `📣 Go show some love to ${name}! Check them out at https://kick.com/${slug}${what}` : `Couldn't find a Kick channel called ${name}.`;
}
// ---------- follow / sub / gift thank-yous, timed messages, and the streamer's bot settings ----------
const ALERT_EVENTS = ["channel.followed", "channel.subscription.new", "channel.subscription.renewal", "channel.subscription.gifts"];
const BOTCFG_DEFAULT = { follow: true, sub: true, gift: true, timers: [] };
async function botCfg(env, slug) { return { ...BOTCFG_DEFAULT, ...((await env.STORE.get("botcfg:" + slug, "json")) || {}) }; }
const uname = u => (u && (u.username || u.name)) || "";
function chanKey(slug) {   // the same overlay topic name the site uses (three FNV-1a hashes of the channel)
  let out = "kgc";
  for (const seed of [2166136261, 3335557771, 1234567891]) {
    let h = seed; for (const ch of "kick-giveaway-tools:" + slug) { h ^= ch.charCodeAt(0); h = Math.imul(h, 16777619) >>> 0; }
    out += h.toString(36).padStart(7, "0");
  }
  return out;
}
async function onAlert(env, type, ev) {
  const b = ev.broadcaster || {}, slug = normSlug(b.channel_slug || b.username), bid = b.user_id;
  if (!bid || !(await isEnabled(env, slug))) return;
  const cfg = await botCfg(env, slug);
  let line = "", alert = null;
  if (type === "channel.followed") {
    const n = uname(ev.follower); if (!n || !flag("fol:" + slug + ":" + n.toLowerCase(), 86400)) return;   // unfollow/refollow spam
    alert = { kind: "follow", name: n }; if (cfg.follow) line = `💚 Thanks for the follow, @${n}!`;
  } else if (type === "channel.subscription.new" || type === "channel.subscription.renewal") {
    const n = uname(ev.subscriber), m = +ev.duration || 0; if (!n) return;
    const re = type.endsWith("renewal") && m > 1;
    alert = { kind: re ? "resub" : "sub", name: n, months: m };
    if (cfg.sub) line = re ? `🔁 @${n} just resubscribed for ${m} months! Thank you!` : `🎉 @${n} just subscribed! Welcome to the squad!`;
  } else if (type === "channel.subscription.gifts") {
    const g = ev.gifter || {}, n = g.is_anonymous ? "Someone" : uname(g) || "Someone", k = (ev.giftees || []).length || 1;
    alert = { kind: "gift", name: n, count: k };
    if (cfg.gift) line = `🎁 ${n === "Someone" ? "Someone" : "@" + n} just gifted ${k} ${k === 1 ? "sub" : "subs"}! Thank you!`;
  }
  if (alert) await fetch("https://ntfy.sh/" + chanKey(slug) + "-a", { method: "POST", body: JSON.stringify({ t: "a", ...alert, at: Date.now() }) }).catch(() => {});
  if (line) await postAsBot(env, bid, line);
}
// Timed messages: the cron runs every 5 minutes. A timer posts when (5-minute slot) lines up with its interval,
// so nothing needs saving between runs, and only while the channel is live.
async function runTimers(env, when) {
  const slot = Math.floor(when / 300000);
  for (const slug of (await env.STORE.get("timerchans", "json")) || []) {
    const cfg = await botCfg(env, slug), due = (cfg.timers || []).filter((t, i) => { const every = Math.max(1, Math.round((+t.every || 15) / 5)); return (slot + i) % every === 0; });
    if (!due.length || !(await isEnabled(env, slug))) continue;
    const ch = await channelInfo(env, slug).catch(() => null);
    if (!ch || !ch.stream || !ch.stream.is_live) continue;
    for (const t of due.slice(0, 2)) await postAsBot(env, ch.broadcaster_user_id || await broadcasterId(env, slug), t.text).catch(() => {});
  }
}
async function onRaid(env, ev) {
  const raider = ev.raider || ev.host || ev.from_broadcaster || ev.broadcaster_from || {};
  const name = raider.username || raider.channel_slug || raider.slug || "";
  const bid = (ev.broadcaster && ev.broadcaster.user_id) || await broadcasterId(env, env.BOT_CHANNEL);
  const viewers = ev.viewers || ev.viewer_count || ev.number_viewers || 0;
  if (!name) { await env.STORE.put("lastraid", JSON.stringify(ev).slice(0, 2000)); return; }
  const slug = String(raider.channel_slug || name).toLowerCase().replace(/_/g, "-");
  await postAsBot(env, bid, `🚨 Thank you ${name} for the raid${viewers ? " with " + viewers + " viewers" : ""}! Everyone go check them out and drop a follow: https://kick.com/${slug}`);
}
async function clipsPage(env, slug) {
  const id = await broadcasterId(env, slug || env.BOT_CHANNEL);
  const list = (await env.STORE.get("clips:" + id, "json")) || [];
  const esc = t => String(t).replace(/[&<>"]/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" })[c]);
  const rows = list.map(c => `<tr><td>${new Date(c.stream).toISOString().slice(0, 10)}</td><td><b>${hms(c.from)} – ${hms(c.to)}</b></td><td>${esc(c.by)}</td><td>${c.secs}s</td></tr>`).join("");
  return page("Clip markers", `Times are from the start of each stream, so you can find them in the VOD.<table style="width:100%;margin-top:12px;border-collapse:collapse" cellpadding="6"><tr style="text-align:left;color:#9aa"><th>Stream</th><th>Time</th><th>By</th><th>Length</th></tr>${rows || '<tr><td colspan="4">No clips marked yet.</td></tr>'}</table>`);
}

export default {
  async scheduled(event, env, ctx) {   // every 5 min: timed messages; every 6 h: keep every channel's event subscriptions alive
    if (event.cron === "*/5 * * * *") { ctx.waitUntil(runTimers(env, event.scheduledTime || Date.now()).catch(e => env.STORE.put("lasterror", String(e.message || e)))); return; }
    ctx.waitUntil((async () => {
      const bot = await channelList(env);
      for (const c of bot) await subscribeChat(env, c.slug).catch(() => {});
      for (const c of await logChans(env, true)) if (!bot.some(b => b.slug === c.slug)) await subscribeChat(env, c.slug, ["chat.message.sent"]).catch(() => {});
    })());
  },
  async fetch(req, env, ctx) {
    const url = new URL(req.url);
    if (req.method === "OPTIONS") return new Response(null, { headers: CORS });

    if (url.pathname === "/webhook" && req.method === "POST") {
      const body = await req.text();
      if (!(await verifyKick(req, body).catch(() => false))) return new Response("bad signature", { status: 401 });
      const mid = req.headers.get("kick-event-message-id");
      if (!flag("seen:" + mid, 600)) return new Response("dup");
      const type = req.headers.get("kick-event-type") || "";
      const fail = e => env.STORE.put("lasterror", String(e.message || e));
      if (type === "chat.message.sent") ctx.waitUntil(onChat(env, JSON.parse(body)).catch(fail));
      else if (type === "moderation.banned") ctx.waitUntil(onBan(env, JSON.parse(body)).catch(fail));
      else if (ALERT_EVENTS.includes(type)) ctx.waitUntil(onAlert(env, type, JSON.parse(body)).catch(fail));
      else if (/raid|host/i.test(type)) ctx.waitUntil(onRaid(env, JSON.parse(body)).catch(fail));
      else ctx.waitUntil(env.STORE.put("lastevent:" + type, body.slice(0, 2000), { expirationTtl: 86400 * 7 }));
      return new Response("ok");
    }
    if (url.pathname === "/setup") {       // harmless: (re)subscribes BOT_CHANNEL's chat to /webhook
      await env.STORE.delete("appbot-off");   // and lets the app bot be tried again right away
      const out = {};
      for (const c of await channelList(env)) out[c.slug] = await subscribeChat(env, c.slug).catch(e => ({ ok: false, error: String(e.message || e) }));
      return json(out);
    }
    if (url.pathname === "/clips") return clipsPage(env, normSlug(url.searchParams.get("ch")));
    if (url.pathname === "/try-event") {   // which event names does Kick accept? (one at a time, BOT_CHANNEL only)
      const name = clean(url.searchParams.get("name"), 60);
      try {
        const id = await broadcasterId(env, env.BOT_CHANNEL);
        return json(await kickApp(env, "/events/subscriptions", { method: "POST", body: JSON.stringify({ broadcaster_user_id: id, method: "webhook", events: [{ name, version: 1 }] }) }));
      } catch (e) { return json({ ok: false, error: String(e.message || e) }); }
    }

    if (url.pathname === "/" ) return page("ToolBot", `This is the chat bot for Giveaway Tools. Add it to your channel from your bot page on <a style="color:#53fc18" href="${env.SITE_URL}?c=">the site</a>.`);

    // /allow: a streamer lets the badge bot post in their chat. New channels need an access key from Jay's
    // dashboard (or an approved request); channels already using the bot can re-allow without one.
    // /admin/login: Jay signs in to the dashboard with Kick.
    // /login: a streamer proves who they are, so only they can run GTB and slot calls for their channel.
    // /modlogin: someone on Jay's mod tools access list signs in to mod tools (anyone else just lands back home).
    // /connectkick: the Telegram bot's /connect page sends people here to prove which Kick account is theirs.
    // Only the user:read scope (name and id); the result goes on their /connect row in the Telegram bot's database.
    if (url.pathname === "/connectkick") {
      const t = String(url.searchParams.get("t") || "");
      const expired = () => page("Link expired", "Send /connect to the ToolBot Telegram bot again.");
      if (!/^[A-Za-z0-9]{20,80}$/.test(t) || !env.TGDB) return expired();
      const row = await env.TGDB.prepare("SELECT created, done FROM connects WHERE token=?").bind(t).first().catch(() => null);
      if (!row || row.done || Date.now() - row.created > CONNECT_TTL_MS) return expired();
      const state = "k" + randomString(24), verifier = randomString(32);
      const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
      await env.STORE.put("oauth:" + state, JSON.stringify({ v: verifier, t }), { expirationTtl: 600 });
      const u = new URL("https://id.kick.com/oauth/authorize");
      for (const [k, v] of Object.entries({ client_id: env.KICK_CLIENT_ID, response_type: "code", redirect_uri: redirectUri(req), scope: "user:read", state, code_challenge: challenge, code_challenge_method: "S256" })) u.searchParams.set(k, v);
      return Response.redirect(u.toString(), 302);
    }
    // /acctlogin: anyone signs in (user:read only) to see their connected accounts in Settings.
    if (url.pathname === "/allow" || url.pathname === "/admin/login" || url.pathname === "/login" || url.pathname === "/modlogin" || url.pathname === "/acctlogin") {
      const admin = url.pathname !== "/allow", streamer = url.pathname === "/login", mod = url.pathname === "/modlogin", acct = url.pathname === "/acctlogin";
      const ch = normSlug(url.searchParams.get("ch")), key = clean(url.searchParams.get("key"), 40).toUpperCase();
      // Anyone can add the bot now (no keys or approval); Kick tells us whose channel it is at the callback.
      const state = (acct ? "v" : mod ? "m" : streamer ? "s" : admin ? "d" : "a") + randomString(24), verifier = randomString(32);
      const challenge = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(verifier)));
      const back = /^\?(tools|admin|add|settings|feedback|c=[a-z0-9_-]{0,40})?$/.test(url.searchParams.get("back") || "") ? url.searchParams.get("back") : "?tools";
      const raffle = acct && /^[A-Za-z0-9]{6,20}$/.test(url.searchParams.get("r") || "") ? url.searchParams.get("r") : "";   // signing in to enter a raffle
      await env.STORE.put("oauth:" + state, JSON.stringify({ v: verifier, key, ch, back, ...(raffle ? { r: raffle } : {}) }), { expirationTtl: 600 });
      const u = new URL("https://id.kick.com/oauth/authorize");
      for (const [k, v] of Object.entries({ client_id: env.KICK_CLIENT_ID, response_type: "code", redirect_uri: redirectUri(req), scope: admin ? "user:read" : SCOPES, state, code_challenge: challenge, code_challenge_method: "S256" })) u.searchParams.set(k, v);
      return Response.redirect(u.toString(), 302);
    }

    if (url.pathname === "/callback") {
      const code = url.searchParams.get("code"), state = url.searchParams.get("state") || "";
      if (url.searchParams.get("error")) return page("Sign-in cancelled", "Kick said: " + url.searchParams.get("error"));
      const saved = await env.STORE.get("oauth:" + state);
      if (!code || !saved) return page("Link expired", "Open your bot page and tap Allow again.");
      const st = saved.startsWith("{") ? JSON.parse(saved) : { v: saved }, verifier = st.v;
      await env.STORE.delete("oauth:" + state);
      const tok = await tokenRequest(env, { grant_type: "authorization_code", redirect_uri: redirectUri(req), code, code_verifier: verifier });
      const me = await fetch("https://api.kick.com/public/v1/users", { headers: { accept: "application/json", authorization: "Bearer " + tok.access } }).then(r => r.json()).catch(() => ({}));
      const name = (me.data && me.data[0] && me.data[0].name) || "";
      const uid = me.data && me.data[0] && me.data[0].user_id;
      if (!uid) return page("Couldn't check your account", "Kick didn't say who you are. Try again.");
      const pic = String((me.data[0] && me.data[0].profile_picture) || "");
      const signIn = async (slug, back) => {   // a streamer session for the site (separate from the dashboard's)
        const sess = randomString(32);
        await env.STORE.put("ss:" + sess, JSON.stringify({ uid: Number(uid), slug, name: name || slug, pic: /^https:\/\//.test(pic) ? pic : "" }), { expirationTtl: 30 * 86400 });
        return Response.redirect(env.SITE_URL + back + "#ss=" + sess + "&ch=" + encodeURIComponent(slug), 302);
      };
      const viewerIn = async (where) => {   // a viewer session: Settings, connected accounts, raffles (no streamer tools)
        const sess = randomString(32);
        await env.STORE.put("as:" + sess, JSON.stringify({ uid: Number(uid), name, pic: /^https:\/\//.test(pic) ? pic : "" }), { expirationTtl: 30 * 86400 });
        return Response.redirect(env.SITE_URL + where + "#as=" + sess, 302);
      };
      if (state.startsWith("v")) return viewerIn(st.r ? "raffle/" + st.r : "?settings");   // a viewer's sign-in for Settings > Connections
      if (state.startsWith("k")) {   // /connect from Telegram: note which Kick account this is
        const r = await env.TGDB.prepare("UPDATE connects SET kick_id=?, kick_name=? WHERE token=? AND done=0 AND created>?")
          .bind(Number(uid), name, String(st.t || ""), Date.now() - CONNECT_TTL_MS).run().catch(() => null);
        if (!r || !r.meta.changes) return page("Link expired", "Send /connect to the ToolBot Telegram bot again.");
        return page("Kick connected ✅", `You're <b>${escHtml(name)}</b> on Kick. Go back to Telegram to finish.</p><p><a href="https://t.me/LiveToolBot" style="display:inline-block;background:#53fc18;color:#0b0e0f;font-weight:800;padding:12px 18px;border-radius:4px;text-decoration:none">Back to Telegram</a>`);
      }
      if (state.startsWith("m")) {   // mod tools: only Kick usernames on the access list get a session
        const uname = modName(name), list = (await env.STORE.get("modaccess", "json")) || [];
        if (!uname || !list.some(x => x.name === uname)) return Response.redirect(env.SITE_URL + "?settings&err=notmod", 302);
        const sess = randomString(32);
        await env.STORE.put("ms:" + sess, JSON.stringify({ uid: Number(uid), name: name || uname, pic: /^https:\/\//.test(pic) ? pic : "" }), { expirationTtl: 30 * 86400 });
        return Response.redirect(env.SITE_URL + "?mod#ms=" + sess, 302);
      }
      if (state.startsWith("s")) {   // sign in: only works once the bot is in your chat
        const ch = await fetch("https://api.kick.com/public/v1/channels?broadcaster_user_id=" + uid, { headers: { accept: "application/json", authorization: "Bearer " + tok.access } }).then(r => r.json()).catch(() => ({}));
        const slug = normSlug((ch.data && ch.data[0] && ch.data[0].slug) || name);
        // anyone can log in: without ToolBot in their chat (or a channel that can't use it) they get a viewer session, on the page they were on
        if ((await isBanned(env, slug)) || !(await isEnabled(env, slug))) return viewerIn(st.back && st.back !== "?tools" && st.back !== "?admin" ? st.back : "");
        return signIn(slug, st.back === undefined ? "?tools" : st.back);
      }
      if (state.startsWith("d")) {   // dashboard sign-in: only the home channel's owner gets in
        if (Number(uid) !== Number(await broadcasterId(env, env.BOT_CHANNEL))) return page("Not allowed", "This dashboard is only for the owner of ToolBot.");
        const sess = randomString(32);
        await env.STORE.put("sess:" + sess, String(uid), { expirationTtl: 30 * 86400 });
        return Response.redirect(env.SITE_URL + "?admin#s=" + sess, 302);
      }
      {
        const ch = await fetch("https://api.kick.com/public/v1/channels?broadcaster_user_id=" + uid, { headers: { accept: "application/json", authorization: "Bearer " + tok.access } }).then(r => r.json()).catch(() => ({}));
        const slug = normSlug((ch.data && ch.data[0] && ch.data[0].slug) || name);
        if (await isBanned(env, slug)) return Response.redirect(env.SITE_URL + "?err=banned", 302);
        await env.STORE.put("stok:" + uid, JSON.stringify(tok));
        await env.STORE.put("ch:" + slug, String(uid));
        const list = await channelList(env);
        await subscribeChat(env, slug).catch(() => {});   // also when re-adding (e.g. after a new Kick app)
        if (!list.some(c => c.slug === slug)) {
          list.push({ slug, id: uid, since: Date.now() }); await env.STORE.put("channels", JSON.stringify(list));
          ctx.waitUntil(postAsBot(env, uid, "👋 ToolBot is here! Type !commands").catch(e => env.STORE.put("lasterror", String(e.message || e))));
        }
        return signIn(slug, "?tools");   // adding the bot also signs you in
      }
      return page("Link expired", "Open your bot page and tap Allow again.");
    }

    if (url.pathname === "/health") {   // public: is the bot signed in? (no secrets)
      return json({ ok: true, bot: env.BOT_USERNAME, kickKeys: !!(env.KICK_CLIENT_ID && env.KICK_CLIENT_SECRET), channels: (await channelList(env)).length, lastError: await env.STORE.get("lasterror"), lastRaidRaw: await env.STORE.get("lastraid") });
    }

    if (url.pathname === "/chanmods") {   // giveaway roller: bans/timeouts in the signed-in streamer's own chat, by lowercase name
      const me = await streamerSession(req, env); if (!me || !me.slug) return json({ ok: false, error: "signin" }, 401);
      const db = await chatDb(env).catch(() => null); if (!db) return json({ ok: true, names: {} });
      const rows = (await db.prepare("SELECT m.uid, m.ch, m.kind, m.until, lower(u.name) AS n FROM mods m JOIN users u ON u.uid = m.uid WHERE m.ch = ? AND m.kind != 'delete' ORDER BY m.id DESC LIMIT 5000").bind(me.slug).all()).results.reverse();
      const by = {}; for (const r of rows) (by[r.n] = by[r.n] || []).push(r);
      const names = {}; for (const n in by) names[n.replace(/^@/, "")] = modSummary(by[n]);
      return json({ ok: true, names });
    }
    if (url.pathname === "/roll") {   // verifiable giveaway rolls: ToolBot picks the seed, so the streamer can't
      // choose the result; the winner is ticket (first 13 hex digits of SHA-256(seed)) mod pool size, in the sorted pool.
      const db = await chatDb(env).catch(() => null);
      if (!db) return json({ ok: false, error: "The roll database isn't set up yet." }, 503);
      if (req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const me = await streamerSession(req, env);
        const mine = me && (me.slug === normSlug(b.channel) || me.uid === await broadcasterId(env, b.channel).catch(() => -1));
        if (!mine) return json({ ok: false, error: "Only the streamer can roll for this channel." }, 403);
        const pool = (Array.isArray(b.pool) ? b.pool : []).map(x => String(x == null ? "" : x).trim().slice(0, 40)).filter(Boolean)
          .sort((x, y) => { const a = x.toLowerCase(), c = y.toLowerCase(); return a < c ? -1 : a > c ? 1 : 0; });
        if (pool.length < 2 || pool.length > 5000) return json({ ok: false, error: "A roll needs 2 to 5000 tickets." }, 400);
        const ch = normSlug(b.channel), at = Date.now();
        const seed = `${Math.floor(at / 1000)}-${[...crypto.getRandomValues(new Uint8Array(8))].map(x => x.toString(16).padStart(2, "0")).join("")}-${ch}`;
        const hash = [...new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(seed)))].map(x => x.toString(16).padStart(2, "0")).join("");
        const ticket = parseInt(hash.slice(0, 13), 16) % pool.length, winner = pool[ticket], id = randomString(9);
        await db.prepare("INSERT INTO rolls (id, ch, at, keyword, luck, pool, n, seed, hash, ticket, winner) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
          .bind(id, ch, at, clean(b.keyword, 40), b.luck ? 1 : 0, JSON.stringify(pool), pool.length, seed, hash, ticket, winner).run();
        return json({ ok: true, id, seed, hash, ticket, winner, n: pool.length });
      }
      const id = String(url.searchParams.get("id") || "");
      const row = /^[A-Za-z0-9_-]{8,20}$/.test(id) ? await db.prepare("SELECT * FROM rolls WHERE id = ?").bind(id).first() : null;
      if (!row) return json({ ok: false, error: "This roll doesn't exist." }, 404);
      // every roll on the channel is numbered, so a re-roll can't be hidden
      const no = (await db.prepare("SELECT COUNT(*) AS n FROM rolls WHERE ch = ? AND at <= ?").bind(row.ch, row.at).first()).n;
      const near = (await db.prepare("SELECT id, at, winner FROM rolls WHERE ch = ? AND at BETWEEN ? AND ? ORDER BY at").bind(row.ch, row.at - 3600000, row.at + 3600000).all()).results;
      return json({ ok: true, id: row.id, ch: row.ch, at: row.at, keyword: row.keyword, luck: !!row.luck, pool: JSON.parse(row.pool), n: row.n, seed: row.seed, hash: row.hash, ticket: row.ticket, winner: row.winner, no, near });
    }
    if (url.pathname === "/share") {   // public: a shared pick of someone's chat messages (anyone with the link)
      const id = String(url.searchParams.get("id") || "");
      const db = /^[A-Za-z0-9_-]{8,20}$/.test(id) ? await chatDb(env).catch(() => null) : null;
      const sh = db ? await db.prepare("SELECT name, color, pic, msgs, at FROM shares WHERE id = ?").bind(id).first() : null;
      if (!sh) return json({ ok: false, error: "This link was removed or never existed." }, 404);
      return json({ ok: true, name: sh.name, color: sh.color || "", pic: sh.pic || "", at: sh.at, msgs: JSON.parse(sh.msgs || "[]") });
    }
    if (url.pathname === "/modshare") {   // mods: make a public link for picked messages, list the links, remove one
      const m = await modSession(req, env); if (!m) return json({ ok: false, error: "signin" }, 401);
      const db = await chatDb(env).catch(() => null);
      if (!db) return json({ ok: false, error: "The chat log database isn't set up yet." }, 503);
      if (req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        if (b.op === "del") { await db.prepare("DELETE FROM shares WHERE id = ?").bind(String(b.id || "")).run(); }
        else {
          const uid = Number(b.uid), ids = [...new Set((Array.isArray(b.ids) ? b.ids : []).map(Number).filter(n => n > 0))].slice(0, 300);
          if (!uid || !ids.length) return json({ ok: false, error: "Pick at least one message." }, 400);
          const user = await db.prepare("SELECT name, color, pic FROM users WHERE uid = ?").bind(uid).first();
          const want = new Set(ids);   // (D1 caps bound values per query, so read the id range and keep the picked ones)
          const msgs = (await db.prepare("SELECT id, ch, text, at, badges FROM msgs WHERE uid = ? AND id BETWEEN ? AND ? ORDER BY id").bind(uid, Math.min(...ids), Math.max(...ids)).all()).results.filter(x => want.has(x.id));
          if (!user || !msgs.length) return json({ ok: false, error: "Those messages are gone." }, 404);
          const id = randomString(9);
          await db.prepare("INSERT INTO shares (id, uid, name, color, pic, msgs, n, by, at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").bind(id, uid, user.name, user.color || "", user.pic || "", JSON.stringify(msgs.map(x => ({ ch: x.ch, text: x.text, at: x.at, badges: x.badges || "" }))), msgs.length, m.name, Date.now()).run();
          return json({ ok: true, id });
        }
      }
      const shares = (await db.prepare("SELECT id, uid, name, color, pic, n, by, at FROM shares ORDER BY at DESC LIMIT 500").all()).results;
      return json({ ok: true, shares });
    }
    if (url.pathname === "/modchans") {   // mod tools: channels whose chat is logged (bot channels + log-only ones); add/remove log-only
      const m = await modSession(req, env); if (!m) return json({ ok: false, error: "signin" }, 401);
      const bot = await channelList(env);
      let extra = await logChans(env, true);
      if (req.method === "POST") {
        const b = await req.json().catch(() => ({})), slug = normSlug(String(b.name || "").replace(/^@/, "").replace(/_/g, "-"));
        if (!/^[a-z0-9-]{2,40}$/.test(slug)) return json({ ok: false, error: "Type a Kick channel name." }, 400);
        if (b.op === "del") {
          if (bot.some(c => c.slug === slug)) return json({ ok: false, error: "The bot is in that channel, so its chat is always logged." }, 400);
          await unsubscribe(env, slug).catch(() => {});
          extra = extra.filter(c => c.slug !== slug);
        } else {
          if (bot.some(c => c.slug === slug) || extra.some(c => c.slug === slug)) return json({ ok: false, error: "That channel is already logged." }, 400);
          if (extra.length >= 50) return json({ ok: false, error: "That's the most log-only channels (50)." }, 400);
          try { await broadcasterId(env, slug); } catch (e) { return json({ ok: false, error: "There's no Kick channel called " + slug + "." }, 404); }
          try { await subscribeChat(env, slug, ["chat.message.sent"]); }
          catch (e) { return json({ ok: false, error: "Kick wouldn't let the bot listen to that chat: " + String(e.message || e).slice(0, 200) }, 502); }
          extra.push({ slug, at: Date.now(), by: m.name });
        }
        await env.STORE.put("logchans", JSON.stringify(extra)); logChansCache = null;
      }
      const chans = [...bot.map(c => ({ slug: c.slug, bot: true, at: c.since || 0 })), ...extra.filter(c => !bot.some(x => x.slug === c.slug)).map(c => ({ slug: c.slug, bot: false, at: c.at, by: c.by }))];
      return json({ ok: true, chans });
    }
    // The site's Feedback page: anyone sends a name and an idea. Jay reads them on the Admin page.
    if (url.pathname === "/feedback" && req.method === "POST") {
      if (!fromSite(req, env)) return json({ ok: false, error: "not allowed" }, 403);
      const db = await chatDb(env); if (!db) return json({ ok: false, error: "Feedback isn't set up yet." }, 503);
      const b = await req.json().catch(() => ({}));
      if (b.website) return json({ ok: true });   // the hidden field only bots fill in
      const name = String(b.name || "").replace(/\s+/g, " ").trim().slice(0, 40), idea = String(b.idea || "").replace(/\r/g, "").trim().slice(0, 1000);
      if (!name) return json({ ok: false, error: "Type your name." }, 400);
      if (idea.length < 3) return json({ ok: false, error: "Type your idea." }, 400);
      const ip = b64url(await crypto.subtle.digest("SHA-256", new TextEncoder().encode("toolbot-feedback:" + (req.headers.get("cf-connecting-ip") || "")))).slice(0, 16);
      const now = Date.now();
      const mine = (await db.prepare("SELECT COUNT(*) AS n FROM feedback WHERE ip = ? AND at > ?").bind(ip, now - 10 * 60000).first()).n;
      if (mine >= 3) return json({ ok: false, error: "Thanks! That's a lot of ideas at once. Try again in a few minutes." }, 429);
      const today = (await db.prepare("SELECT COUNT(*) AS n FROM feedback WHERE at > ?").bind(now - 86400000).first()).n;
      if (today >= 300) return json({ ok: false, error: "Too many ideas today. Try again tomorrow." }, 429);
      await db.prepare("INSERT INTO feedback (name, idea, at, ip) VALUES (?, ?, ?, ?)").bind(name, idea, now, ip).run();
      return json({ ok: true });
    }
    // Settings > Connections: which accounts are proven to be this Kick user's, and connecting Discord.
    if (url.pathname === "/acct") {
      const me = await acctSession(req, env); if (!me) return json({ ok: false, error: "signin" }, 401);
      const b = req.method === "POST" ? await req.json().catch(() => ({})) : {};
      if (b.op === "logout") { await env.STORE.delete("as:" + bearer(req)); return json({ ok: true }); }
      if (b.op === "discord") {   // Discord sign-in with only the identify scope (username and id)
        if (!env.DISCORD_CLIENT_ID || !env.DISCORD_CLIENT_SECRET) return json({ ok: false, error: "Discord isn't set up yet." }, 503);
        const state = randomString(24);
        await env.STORE.put("dc:" + state, JSON.stringify({ uid: me.uid, name: me.name }), { expirationTtl: 600 });
        const u = new URL("https://discord.com/oauth2/authorize");
        for (const [k, v] of Object.entries({ client_id: env.DISCORD_CLIENT_ID, response_type: "code", redirect_uri: new URL("/discord/callback", req.url).toString(), scope: "identify", state, prompt: "none" })) u.searchParams.set(k, v);
        return json({ ok: true, url: u.toString() });
      }
      const e = ((await env.STORE.get("moddb", "json")) || []).find(x => x.kick && nkick(x.kick) === nkick(me.name));
      // bananas (ToolBot's points) are kept by the Telegram bot, one row per payment in thousandths, under the Kick user id
      const nana = { n: 0, log: [] };
      if (env.TGDB && me.uid) try {
        const [sum, log] = await env.TGDB.batch([
          env.TGDB.prepare("SELECT SUM(amt) AS n FROM bananas WHERE kick_id=?").bind(Number(me.uid)),
          env.TGDB.prepare("SELECT amt, why, at FROM bananas WHERE kick_id=? ORDER BY id DESC LIMIT 20").bind(Number(me.uid))]);
        nana.n = ((sum.results[0] && sum.results[0].n) || 0) / 1000; nana.log = log.results.map(r => ({ n: r.amt / 1000, why: r.why, at: r.at }));
      } catch (x) { console.error("bananas", x && x.message); nana.n = null; }
      return json({ ok: true, kick: me.name, pic: me.pic || "", bananas: nana.n, bananaLog: nana.log,
        telegram: e && e.verified && e.telegram ? (/^\d+$/.test(e.telegram) ? "id " + e.telegram : "@" + e.telegram) : null,
        discord: e && e.dverified && e.discord ? e.discord : null, discordReady: !!(env.DISCORD_CLIENT_ID && env.DISCORD_CLIENT_SECRET) });
    }
    if (url.pathname === "/discord/callback") {
      const back = r => Response.redirect(env.SITE_URL + "?settings&dc=" + r, 302);
      const state = url.searchParams.get("state") || "", code = url.searchParams.get("code");
      const st = state && await env.STORE.get("dc:" + state, "json");
      if (!st) return back("expired");
      await env.STORE.delete("dc:" + state);
      if (!code) return back("cancelled");
      const tok = await fetch("https://discord.com/api/oauth2/token", { method: "POST", headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({ client_id: env.DISCORD_CLIENT_ID, client_secret: env.DISCORD_CLIENT_SECRET, grant_type: "authorization_code", code, redirect_uri: new URL("/discord/callback", req.url).toString() }) }).then(r => r.json()).catch(() => ({}));
      if (!tok.access_token) return back("failed");
      const du = await fetch("https://discord.com/api/users/@me", { headers: { authorization: "Bearer " + tok.access_token } }).then(r => r.json()).catch(() => ({}));
      if (!du.id || !du.username) return back("failed");
      const dname = (du.discriminator && du.discriminator !== "0" ? du.username + "#" + du.discriminator : du.username).replace(/[^\w.\-#]/g, "").slice(0, 40);
      const ok = await udbLink(env, st.name, { discord: dname, discord_id: String(du.id), dverified: Date.now() });
      return back(ok ? "ok" : "full");
    }
    if (url.pathname === "/modlog") {   // mod tools chat logs: who typed (newest first) or one user's messages
      const m = await modSession(req, env); if (!m) return json({ ok: false, error: "signin" }, 401);
      const db = await chatDb(env).catch(() => null);
      if (!db) return json({ ok: false, error: "The chat log database isn't set up yet." }, 503);
      let uid = Number(url.searchParams.get("uid")) || 0; const before = Number(url.searchParams.get("before")) || 0;
      const byName = String(url.searchParams.get("name") || "").trim().replace(/^@/, "").toLowerCase().slice(0, 40);
      if (byName) {   // a tapped @name: that person's id, if they've ever typed in a channel with the bot
        const u = await db.prepare("SELECT uid FROM users WHERE lower(name) = ? OR lower(name) = ?").bind(byName, "@" + byName).first();
        if (!u) return json({ ok: true, user: null, msgs: [], count: 0, more: false });
        uid = u.uid;
      }
      if (uid) {
        const user = await db.prepare("SELECT uid, name, pic, first, last, color FROM users WHERE uid = ?").bind(uid).first();
        // ?s= searches this user's messages (any part of the text, any case); count is then the number of matches
        const sq = String(url.searchParams.get("s") || "").trim().toLowerCase().replace(/[%_\\]/g, "\\$&").slice(0, 80);
        const like = "%" + sq + "%";
        const MODQ = "SELECT id, ch, at, until, kind, by, reason FROM mods WHERE uid = ? AND at >= ? AND at < ? ORDER BY at DESC LIMIT 200";
        const modsIn = async (lo, hi) => (await db.prepare(MODQ).bind(uid, lo, hi).all().catch(() => ({ results: [] }))).results;
        const atOf = async id => ((await db.prepare("SELECT at FROM msgs WHERE id = ?").bind(id).first()) || {}).at;
        const jump = Number(url.searchParams.get("at")) || 0, after = Number(url.searchParams.get("after")) || 0;
        if (jump && !sq) {   // jump to a point in time (a ban or timeout): 60 messages before it and 60 after, newest first
          const older = (await db.prepare("SELECT id, ch, text, at, badges FROM msgs WHERE uid = ? AND at < ? ORDER BY id DESC LIMIT 60").bind(uid, jump).all()).results;
          const newer = (await db.prepare("SELECT id, ch, text, at, badges FROM msgs WHERE uid = ? AND at >= ? ORDER BY id ASC LIMIT 60").bind(uid, jump).all()).results;
          const lo = older.length === 60 ? older[older.length - 1].at : 0, hi = newer.length === 60 ? newer[newer.length - 1].at : 9e15;
          return json({ ok: true, user, msgs: newer.reverse().concat(older), more: older.length === 60, newer: newer.length === 60, mods: await modsIn(lo, hi) });
        }
        if (after && !sq) {   // newer messages after a jump: 100 after this id, newest first
          const rows = (await db.prepare("SELECT id, ch, text, at, badges FROM msgs WHERE uid = ? AND id > ? ORDER BY id ASC LIMIT 100").bind(uid, after).all()).results;
          const lo = (await atOf(after)) || 0, hi = rows.length === 100 ? rows[rows.length - 1].at : 9e15;
          return json({ ok: true, user, msgs: rows.reverse(), newer: rows.length === 100, mods: await modsIn(lo, hi) });
        }
        const msgs = (await db.prepare("SELECT id, ch, text, at, badges FROM msgs WHERE uid = ? AND id < ? AND (? = '' OR lower(text) LIKE ? ESCAPE '\\') ORDER BY id DESC LIMIT 100").bind(uid, before || 9e15, sq, like).all()).results;
        const count = before ? undefined : (await db.prepare("SELECT COUNT(*) AS n FROM msgs WHERE uid = ? AND (? = '' OR lower(text) LIKE ? ESCAPE '\\')").bind(uid, sq, like).first()).n;
        // bans/timeouts in the same stretch of time as this page of messages (all of them on the last page); none while searching
        let mods = [];
        if (!sq) {
          const hi = before ? (await atOf(before)) || 9e15 : 9e15;
          const lo = msgs.length === 100 ? msgs[msgs.length - 1].at : 0;
          mods = await modsIn(lo, hi);
        }
        const modsNow = before ? undefined : (await db.prepare("SELECT ch, kind, until, at FROM mods WHERE id IN (SELECT MAX(id) FROM mods WHERE uid = ? AND kind != 'delete' GROUP BY ch)").bind(uid).all().catch(() => ({ results: [] }))).results;
        // every ban, timeout and lift for this person (newest first), for the mod history list
        const history = before ? undefined : (await db.prepare("SELECT id, ch, at, until, kind, by, reason FROM mods WHERE uid = ? AND kind != 'delete' ORDER BY at DESC LIMIT 100").bind(uid).all().catch(() => ({ results: [] }))).results;
        return json({ ok: true, user, msgs, count, more: msgs.length === 100, mods, modsNow, history });
      }
      const q = String(url.searchParams.get("q") || "").trim().replace(/^@/, "").toLowerCase().replace(/[%_\\]/g, "\\$&").slice(0, 40);
      const users = (await db.prepare("SELECT uid, name, pic, first, last, color FROM users WHERE (? = '' OR lower(name) LIKE ? ESCAPE '\\') AND last < ? ORDER BY last DESC LIMIT 50").bind(q, "%" + q + "%", before || 9e15).all()).results;
      if (users.length) {
        const rows = (await db.prepare(`SELECT uid, ch, kind, until FROM mods WHERE uid IN (${users.map(() => "?").join(",")}) AND kind != 'delete' ORDER BY id`).bind(...users.map(u => u.uid)).all().catch(() => ({ results: [] }))).results;
        for (const u of users) { const mine = rows.filter(r => r.uid === u.uid); if (mine.length) u.mod = modSummary(mine); }
      }
      const total = before || q ? undefined : (await db.prepare("SELECT COUNT(*) AS n FROM users").first()).n;
      return json({ ok: true, users, total, more: users.length === 50 });
    }
    if (url.pathname === "/moddb") {   // mod tools user database: one shared list of people's Kick/Telegram/Discord/Stake names
      const m = await modSession(req, env); if (!m) return json({ ok: false, error: "signin" }, 401);
      const db = (await env.STORE.get("moddb", "json")) || [];
      if (req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const acct = v => String(v == null ? "" : v).trim().replace(/^@/, "").replace(/[^\w.\-#]/g, "").slice(0, 40);
        const f = {}; for (const k of DB_FIELDS) f[k] = acct(b[k]);
        if (b.op === "add" || b.op === "edit") {
          if (!DB_FIELDS.some(k => f[k])) return json({ ok: false, error: "Type at least one username." }, 400);
          if (b.op === "add") {
            if (db.length >= 5000) return json({ ok: false, error: "The database is full." }, 400);
            db.push({ id: randomString(9), ...f, by: m.name, at: Date.now() });
          } else {
            const e = db.find(x => x.id === b.id); if (!e) return json({ ok: false, error: "That entry is gone." }, 404);
            Object.assign(e, f, { eby: m.name, eat: Date.now() });
          }
        } else if (b.op === "del") {
          const i = db.findIndex(x => x.id === b.id); if (i >= 0) db.splice(i, 1);
        } else return json({ ok: false, error: "not found" }, 404);
        await env.STORE.put("moddb", JSON.stringify(db));
      }
      return json({ ok: true, entries: db });
    }
    if (url.pathname === "/modme") {   // is this mod tools session still good (and the name still on the list)?
      const tk = bearer(req), m = /^[A-Za-z0-9_-]{20,80}$/.test(tk) ? await env.STORE.get("ms:" + tk, "json") : null;
      if (m && req.method === "POST") { await env.STORE.delete("ms:" + tk); return json({ ok: true }); }
      const list = m ? (await env.STORE.get("modaccess", "json")) || [] : [];
      if (!m || !list.some(x => x.name === modName(m.name))) { if (m) await env.STORE.delete("ms:" + tk); return json({ ok: false, error: "signin" }, 401); }
      return json({ ok: true, name: m.name, pic: m.pic || "" });
    }
    if (url.pathname === "/me") {   // which channel the tools page is signed in as
      const me = await streamerSession(req, env);
      if (me && req.method === "POST") { await env.STORE.delete("ss:" + bearer(req)); return json({ ok: true }); }
      // approved = the channel has the bot (added with a key from Jay or an approved request)
      return me ? json({ ok: true, slug: me.slug, name: me.name || me.slug, pic: me.pic || "", approved: await isEnabled(env, me.slug) }) : json({ ok: false, error: "signin" }, 401);
    }
    if (url.pathname === "/slotsdb") {   // owner-only: Jay's Stake slot list (uploaded from the slot scraper file), one KV key
      const me = await streamerSession(req, env);
      if (!me || me.uid !== Number(await broadcasterId(env, env.BOT_CHANNEL).catch(() => -1))) return json({ ok: false, error: "Owner only." }, 403);
      if (req.method === "POST") {
        const b = await req.json().catch(() => null);
        const rows = b && Array.isArray(b.slots) ? b.slots : null;
        if (!rows || !rows.length) return json({ ok: false, error: "That file has no slots in it." }, 400);
        const str = (v, n) => typeof v === "string" ? v.slice(0, n) : "";
        const numOr = v => typeof v === "number" && isFinite(v) ? v : null;
        const slots = rows.slice(0, 20000).filter(r => r && (r.name || r.slug)).map(r => ({
          name: str(r.name, 120), slug: str(r.slug, 160), provider: str(r.provider, 80), rtp: numOr(r.rtp), maxWin: numOr(r.maxWin),
          tags: Array.isArray(r.tags) ? r.tags.filter(t => typeof t === "string").slice(0, 20).map(t => t.slice(0, 40)) : [], type: str(r.type, 40) }));
        const at = Date.now();
        await env.STORE.put("slotsdb", JSON.stringify({ at, slots }));
        return json({ ok: true, count: slots.length, at });
      }
      const db = await env.STORE.get("slotsdb", "json");
      return json({ ok: true, ...(db || { at: 0, slots: [] }) });
    }
    if (url.pathname === "/stake" && req.method === "POST") {   // owner-only experiment: pass Jay's own Stake API call through (the key is never stored here)
      const me = await streamerSession(req, env);
      if (!me || me.uid !== Number(await broadcasterId(env, env.BOT_CHANNEL).catch(() => -1))) return json({ ok: false, error: "Owner only." }, 403);
      const b = await req.json().catch(() => ({}));
      const host = ["stake.com", "stake.us", "stake.ac", "stake.bet"].includes(b.host) ? b.host : "stake.com";
      const key = String(b.key || "").trim();
      if (!/^[A-Za-z0-9_-]{20,200}$/.test(key)) return json({ ok: false, error: "That doesn't look like a Stake API key." }, 400);
      try {
        const r = await fetch(`https://${host}/_api/graphql`, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", "x-access-token": key, origin: `https://${host}`, referer: `https://${host}/`, "user-agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0 Safari/537.36" },
          body: JSON.stringify({ query: String(b.query || "").slice(0, 4000), variables: b.variables || {} }) });
        const text = await r.text();
        let data = null; try { data = JSON.parse(text); } catch (e) {}
        return json({ ok: r.ok && !!data && !data.errors, status: r.status, data: data && data.data, errors: data && data.errors, blocked: !data ? text.replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").slice(0, 200) : undefined });
      } catch (e) { return json({ ok: false, error: String(e.message || e).slice(0, 200) }, 502); }
    }
    if (url.pathname === "/botcfg") {   // Settings > Bot: thank-yous on/off and timed messages
      const me = await streamerSession(req, env);
      if (!me) return json({ ok: false, error: "Sign in with Kick first." }, 401);
      if (req.method === "POST") {
        const b = await req.json().catch(() => ({}));
        const timers = (Array.isArray(b.timers) ? b.timers : []).slice(0, 5).map(t => ({ text: clean(t.text, 400), every: Math.min(120, Math.max(5, Math.round((+t.every || 15) / 5) * 5)) })).filter(t => t.text);
        const cfg = { follow: !!b.follow, sub: !!b.sub, gift: !!b.gift, timers };
        await env.STORE.put("botcfg:" + me.slug, JSON.stringify(cfg));
        const list = new Set((await env.STORE.get("timerchans", "json")) || []);
        const had = list.has(me.slug); timers.length ? list.add(me.slug) : list.delete(me.slug);
        if (had !== list.has(me.slug)) await env.STORE.put("timerchans", JSON.stringify([...list]));
        ctx.waitUntil(subscribeChat(env, me.slug).catch(() => {}));   // make sure follow/sub events are subscribed
        return json({ ok: true, cfg });
      }
      return json({ ok: true, cfg: await botCfg(env, me.slug) });
    }
    if (url.pathname === "/leave" && req.method === "POST") {   // Settings > Account: the streamer removes the bot from their chat
      const me = await streamerSession(req, env);
      if (!me) return json({ ok: false, error: "Sign in with Kick first." }, 401);
      if (me.slug === env.BOT_CHANNEL) return json({ ok: false, error: "ToolBot can't leave its home channel." }, 400);
      await postAsBot(env, me.uid, "👋 ToolBot is leaving this channel. Add it back any time from " + env.SITE_URL).catch(() => {});
      await removeChannel(env, me.slug);
      await env.STORE.delete("ss:" + bearer(req));
      return json({ ok: true });
    }
    if (url.pathname === "/cmds" && req.method === "POST") {   // the streamer adds, edits or deletes their commands on their bot page
      const me = await streamerSession(req, env);
      if (!me) return json({ ok: false, error: "Sign in with Kick first." }, 401);
      if (!(await isEnabled(env, me.slug))) return json({ ok: false, error: "ToolBot isn't added to your channel yet." }, 403);
      const b = await req.json().catch(() => ({}));
      const name = String(b.name || "").trim().toLowerCase().replace(/^!/, ""), old = String(b.old || "").trim().toLowerCase().replace(/^!/, "");
      const key = "cmds:" + me.slug, cmds = (await env.STORE.get(key, "json")) || {};
      if (b.action === "delete") {
        if (!cmds[name]) return json({ ok: false, error: `There's no !${name}.` }, 404);
        delete cmds[name];
      } else {
        const text = clean(b.text, 400);
        if (!/^[a-z0-9_]{1,20}$/.test(name)) return json({ ok: false, error: "Names can use letters, numbers and _ (up to 20)." }, 400);
        if (RESERVED.has(name)) return json({ ok: false, error: `!${name} is built in, so pick another name.` }, 400);
        if (!text) return json({ ok: false, error: "Type what the bot should say." }, 400);
        if (name !== old && cmds[name]) return json({ ok: false, error: `!${name} already exists.` }, 409);
        if (!old && Object.keys(cmds).length >= 100) return json({ ok: false, error: "You already have 100 commands. Delete one first." }, 400);
        const prev = cmds[old] || {};
        if (old && old !== name) delete cmds[old];
        cmds[name] = { text, by: me.name || me.slug, at: Date.now(), ...(prev.count ? { count: prev.count } : {}) };
      }
      await env.STORE.put(key, JSON.stringify(cmds));
      return json({ ok: true, custom: Object.entries(cmds).sort(([a], [c]) => a.localeCompare(c)).map(([n, c]) => ({ name: "!" + n, text: c.text, by: c.by })) });
    }
    if (url.pathname === "/say" && req.method === "POST") {
      const keyed = await checkKey(req, env);
      if (!keyed && !fromSite(req, env)) return json({ ok: false, error: "not allowed" }, 403);
      const body = await req.json().catch(() => ({}));
      if (!keyed && STREAMER_ONLY.has(body.event)) {   // GTB and slot calls: only the channel's own streamer
        const me = await streamerSession(req, env);
        const mine = me && (me.slug === normSlug(body.channel) || me.uid === await broadcasterId(env, body.channel).catch(() => -1));
        if (!mine) return json({ ok: false, error: "Only the streamer can run this. Log in with Kick on the site." }, 403);
      }
      const tpl = TEMPLATES[body.event];
      let text = keyed && body.text ? String(body.text).replace(/\s+/g, " ").trim().slice(0, 500) : tpl ? clean(tpl(body.data || {}) || "", 500) : "";
      const vid = body.data && String(body.data.verify || "");
      if (text && body.event === "winner" && /^[A-Za-z0-9_-]{8,20}$/.test(vid)) text += " Verify this roll: " + env.SITE_URL + "?verify=" + vid;
      if (!keyed && !(await isEnabled(env, body.channel))) return json({ ok: false, error: "ToolBot isn't added to this channel yet" }, 403);
      if (!keyed && !(await rateOk(env, clean(body.channel).toLowerCase()))) return json({ ok: false, error: "slow down" }, 429);
      if (!text) return json({ ok: false, error: "empty" }, 400);
      if (body.event === "raid") {           // the site and every OBS overlay may all see the same raid; thank it once
        const k = "raid:" + clean(body.channel).toLowerCase() + ":" + at(body.data && body.data.name).toLowerCase();
        if (await env.STORE.get(k)) return json({ ok: true, duplicate: true });
        await env.STORE.put(k, "1", { expirationTtl: 900 });
      }
      try {
        const id = await broadcasterId(env, body.channel);
        await postAsBot(env, id, text);
        return json({ ok: true });
      } catch (e) {
        return json({ ok: false, error: String(e.message || e) }, 502);
      }
    }
    if (url.pathname === "/channel") {   // public info for a channel's page on the site
      const slug = normSlug(url.searchParams.get("ch"));
      if (!/^[a-z0-9-]{2,40}$/.test(slug)) return json({ ok: false, error: "bad channel" }, 400);
      const enabled = await isEnabled(env, slug);
      const cmds = (await env.STORE.get("cmds:" + slug, "json")) || {};
      let clips = [];
      if (enabled) clips = ((await env.STORE.get("clips:" + await broadcasterId(env, slug).catch(() => 0), "json")) || []).slice(0, 50);
      const badge = enabled && !!(await env.STORE.get("stok:" + await broadcasterId(env, slug).catch(() => 0)));
      const requested = !enabled && !!(await getRequests(env))[slug], approved = !enabled && !!(await findKey(env, "", slug));
      return json({ ok: true, slug, enabled, badge, requested, approved, home: slug === env.BOT_CHANNEL, bot: env.BOT_USERNAME, builtins: BUILTINS.map(([name, , who]) => ({ name, who })),
        custom: Object.entries(cmds).sort(([a], [b]) => a.localeCompare(b)).map(([name, c]) => ({ name: "!" + name, text: c.text, by: c.by })), clips });
    }
    if (url.pathname === "/request" && req.method === "POST") {   // a streamer asks Jay for access
      const b = await req.json().catch(() => ({}));
      const slug = normSlug(b.ch);
      if (!/^[a-z0-9-]{2,40}$/.test(slug)) return json({ ok: false, error: "Type your Kick channel name." }, 400);
      if (await isEnabled(env, slug)) return json({ ok: true, enabled: true });
      try { await broadcasterId(env, slug); } catch (e) { return json({ ok: false, error: "Kick has no channel called " + slug + "." }, 404); }
      const reqs = await getRequests(env);
      if (!reqs[slug]) {
        if (Object.keys(reqs).length >= 100) return json({ ok: false, error: "Too many requests right now. Try again later." }, 429);
        await putReq(env, slug, { note: clean(b.note, 200), at: Date.now() });
      }
      return json({ ok: true, requested: true, approved: !!(await findKey(env, "", slug)) });
    }
    if (url.pathname.startsWith("/admin/")) {
      if (!(await adminOk(req, env))) return json({ ok: false, error: "signin" }, 401);
      const b = req.method === "POST" ? await req.json().catch(() => ({})) : {};
      // The dashboard lists every channel with the bot, and keeps a banned list: banned streamers can't add it.
      const op = url.pathname.slice(7), banned = (await env.STORE.get("banned", "json")) || [];
      if (op === "logout") { await env.STORE.delete("sess:" + (req.headers.get("authorization") || "").replace(/^Bearer\s+/, "")); return json({ ok: true }); }
      if (op === "feedback" || op === "fbdel") {   // ideas from the Feedback page
        const db = await chatDb(env); if (!db) return json({ ok: false, error: "No database." }, 500);
        if (op === "fbdel") await db.prepare("DELETE FROM feedback WHERE id = ?").bind(Number(b.id) || 0).run();
        const before = Number(url.searchParams.get("before")) || 9e15;
        const { results } = await db.prepare("SELECT id, name, idea, at FROM feedback WHERE id < ? ORDER BY id DESC LIMIT 100").bind(before).all();
        return json({ ok: true, feedback: results, more: results.length === 100 });
      }
      if (op === "gws" || op === "gw") {   // the Telegram bot's giveaway log (never cleared)
        if (!env.TGDB) return json({ ok: false, error: "The giveaway log isn't connected." }, 500);
        try {
          if (op === "gw") {   // one giveaway: everyone who joined
            const id = Number(url.searchParams.get("id")) || 0;
            const { results } = await env.TGDB.prepare("SELECT name, at FROM gw_entries WHERE gw_id=? ORDER BY at").bind(id).all();
            return json({ ok: true, entries: results });
          }
          const before = Number(url.searchParams.get("before")) || 9e15;
          const { results } = await env.TGDB.prepare("SELECT g.*, c.title AS ctitle FROM gws g LEFT JOIN chats c ON c.chat_id = g.chat_id WHERE g.id < ? AND g.msg_id IS NOT NULL ORDER BY g.id DESC LIMIT 50").bind(before).all();
          const gws = results.map(g => ({ id: g.id, chat: g.chat_title || g.ctitle || String(g.chat_id), type: g.chat_type || (g.chat_id < 0 ? "group" : "private"),
            by: g.by_name, winners: g.winners, secs: g.secs, started: g.started_at || g.ends_at - g.secs * 1000, ends: g.ends_at,
            done: !!g.done, n: g.n, result: g.result ? JSON.parse(g.result) : [], cleared: g.cleared_at || null }));
          return json({ ok: true, gws, more: results.length === 50 });
        } catch (e) { return json({ ok: false, error: String(e.message || e).slice(0, 200) }, 500); }
      }
      if (op === "nanas" || op === "nanasend" || op === "nanaprize") {   // bananas: every payment, and sending some to a Kick account (owner's dashboard only)
        if (!env.TGDB) return json({ ok: false, error: "The Telegram bot's database isn't connected." }, 500);
        try {
          if (op === "nanaprize") {   // what the winner of Jay's Color Clash games gets (kept in the Telegram bot's settings; 0 = nothing)
            if (req.method !== "POST") return json({ ok: false, error: "post" }, 405);
            const t = String(b.amt == null ? "" : b.amt).trim().replace(",", "."), n = /^\d{1,6}(\.\d{1,3})?$/.test(t) ? Math.round(Number(t) * 1000) : -1;
            if (n < 0 || n > 10000000) return json({ ok: false, error: "Type an amount from 0.001 to 10000, or 0 for no prize." }, 400);
            await env.TGDB.prepare("INSERT OR REPLACE INTO kv (k, v) VALUES ('cc_prize', ?)").bind(String(n)).run();
            return json({ ok: true, prize: n / 1000 });
          }
          if (op === "nanasend") {
            if (req.method !== "POST") return json({ ok: false, error: "post" }, 405);
            const t = String(b.amt == null ? "" : b.amt).trim().replace(",", "."), amt = /^\d{1,6}(\.\d{1,3})?$/.test(t) ? Math.round(Number(t) * 1000) : 0;
            if (!(amt > 0 && amt <= 10000000)) return json({ ok: false, error: "Type an amount from 0.001 to 10000." }, 400);
            if (!/^[A-Za-z0-9]{12,40}$/.test(b.key || "")) return json({ ok: false, error: "Reload the page and try again." }, 400);
            let id;
            try { id = await broadcasterId(env, b.name); }
            catch (e) { return json({ ok: false, error: /channel not found|bad channel/.test(e.message) ? "There's no Kick account with that name." : "Kick didn't answer. Try again." }, 400); }
            const who = String(b.name).trim().replace(/^@/, "").slice(0, 40);
            // key is made by the page for each send, so a double tap or a retry can't pay twice
            await env.TGDB.prepare("INSERT OR IGNORE INTO bananas (ref, kick_id, amt, why, at, who) VALUES (?,?,?,?,?,?)").bind("web" + b.key, Number(id), amt, "Sent by Jay", Date.now(), who).run();
            return json({ ok: true, who, n: amt / 1000 });
          }
          const { results } = await env.TGDB.prepare(`SELECT b.id, b.amt, b.why, b.at, b.kick_id, b.who, t.username AS tu, t.name AS tn,
            (SELECT c.kick_name FROM connects c WHERE c.kick_id = b.kick_id AND c.done = 1 ORDER BY c.created DESC LIMIT 1) AS kn
            FROM bananas b LEFT JOIN tgusers t ON t.user_id = b.tg_id ORDER BY b.id DESC LIMIT 100`).all();
          const pz = await env.TGDB.prepare("SELECT v FROM kv WHERE k='cc_prize'").first();
          return json({ ok: true, prize: pz ? Number(pz.v) / 1000 : 0.1, list: results.map(r => ({ n: r.amt / 1000, why: r.why, at: r.at, waiting: !r.kick_id, who: r.kn || r.who || (r.tu ? "@" + r.tu : r.tn) || "Someone" })) });
        } catch (e) { return json({ ok: false, error: String(e.message || e).slice(0, 200) }, 500); }
      }
      if (op === "tgchats" || op === "tgchat") {   // every Telegram group and channel the Telegram bot is in or was in (owner's dashboard only)
        if (!env.TGDB) return json({ ok: false, error: "The Telegram bot's database isn't connected." }, 500);
        try {
          if (op === "tgchat") {
            const { results } = await env.TGDB.prepare("SELECT at, event, by_name FROM chat_events WHERE chat_id=? ORDER BY id DESC LIMIT 200").bind(Number(url.searchParams.get("id")) || 0).all();
            return json({ ok: true, events: results });
          }
          const { results } = await env.TGDB.prepare("SELECT l.*, (SELECT COUNT(*) FROM subs s WHERE s.chat_id = l.chat_id) AS alerts FROM chat_log l ORDER BY (l.status IN ('member','administrator','creator','restricted')) DESC, COALESCE(l.last_seen, l.added_at, l.left_at, 0) DESC LIMIT 1000").all();
          return json({ ok: true, chats: results });
        } catch (e) { return json({ ok: false, error: /no such table/.test(String(e.message)) ? "The chat log starts after the next Telegram bot deploy." : String(e.message || e).slice(0, 200) }, 500); }
      }
      const mods = (await env.STORE.get("modaccess", "json")) || [];
      if (op === "raffles" || op === "raffle") {   // raffle log for the dashboard, with everyone who entered
        if (!env.TGDB) return json({ ok: false, error: "The raffle log isn't connected." }, 500);
        try {
          if (op === "raffle") {
            const { results } = await env.TGDB.prepare("SELECT kick_name, stake, tg_name, at FROM raffle_entries WHERE raffle_id=? ORDER BY at").bind(Number(url.searchParams.get("id") || b.id) || 0).all();
            return json({ ok: true, entries: results });
          }
          const before = Number(url.searchParams.get("before") || b.before) || 9e15;
          const { results } = await env.TGDB.prepare("SELECT id, code, chat_title, chat_type, by_name, winners, secs, started_at, ends_at, done, n, result FROM raffles WHERE id < ? AND msg_id IS NOT NULL ORDER BY id DESC LIMIT 50").bind(before).all();
          return json({ ok: true, raffles: results.map(r => ({ ...r, by_name: String(r.by_name || "").replace(/<[^>]+>/g, ""), result: r.result ? JSON.parse(r.result) : [] })), more: results.length === 50 });
        } catch (e) { return json({ ok: false, error: String(e.message || e).slice(0, 200) }, 500); }
      }
      if (!["state", "ban", "unban", "modadd", "moddel"].includes(op)) return json({ ok: false, error: "not found" }, 404);
      try {
        const slug = normSlug(b.ch);
        if (op === "modadd" || op === "moddel") {   // mod tools access list (Kick usernames)
          const n = modName(b.name);
          if (!n) return json({ ok: false, error: "Type a Kick username." }, 400);
          const i = mods.findIndex(x => x.name === n);
          if (op === "modadd" && i < 0) { if (mods.length >= 200) return json({ ok: false, error: "The list is full." }, 400); mods.push({ name: n, at: Date.now() }); }
          if (op === "moddel" && i >= 0) mods.splice(i, 1);
          await env.STORE.put("modaccess", JSON.stringify(mods));
        } else if (op === "ban") {
          if (!/^[a-z0-9-]{2,40}$/.test(slug)) return json({ ok: false, error: "Type a Kick channel name." }, 400);
          if (slug === env.BOT_CHANNEL) return json({ ok: false, error: "You can't ban your own channel." }, 400);
          if (!banned.some(x => x.slug === slug)) { banned.push({ slug, at: Date.now() }); await env.STORE.put("banned", JSON.stringify(banned)); }
          if (await isEnabled(env, slug)) await removeChannel(env, slug);   // banning also takes the bot out of their chat
        } else if (op === "unban") {
          const i = banned.findIndex(x => x.slug === slug);
          if (i >= 0) { banned.splice(i, 1); await env.STORE.put("banned", JSON.stringify(banned)); }
        }
      } catch (e) { return json({ ok: false, error: String(e.message || e).slice(0, 200) }, 500); }
      return json({ ok: true, home: env.BOT_CHANNEL, channels: op === "state" ? await syncChannels(env) : await channelList(env), banned: banned.slice().sort((x, y) => y.at - x.at), mods: mods.slice().sort((x, y) => y.at - x.at) });
    }
    if (url.pathname === "/raffle") {
      // Raffles started with /raffle in Telegram (the Telegram bot posts them and picks the winners). Here people see
      // one and enter it: signed in with Kick, with their Stake username, which also goes in the user database.
      if (!env.TGDB) return json({ ok: false, error: "Raffles aren't set up yet." }, 503);
      const b = req.method === "POST" ? await req.json().catch(() => ({})) : {};
      const code = String(b.code || url.searchParams.get("code") || "");
      if (!/^[A-Za-z0-9]{6,20}$/.test(code)) return json({ ok: false, error: "This raffle link isn't right." }, 404);
      const r = await env.TGDB.prepare("SELECT id, winners, ends_at, secs, done, n, result, chat_title, chat_type, started_at FROM raffles WHERE code=?").bind(code).first().catch(() => null);
      if (!r) return json({ ok: false, error: "This raffle doesn't exist." }, 404);
      const me = await acctSession(req, env);
      const view = async (entry) => {
        let mine = entry, tgc = null, stake = "";
        if (me) {
          if (mine === undefined) mine = await env.TGDB.prepare("SELECT stake FROM raffle_entries WHERE raffle_id=? AND kick_id=?").bind(r.id, me.uid).first();
          tgc = await env.TGDB.prepare("SELECT tg_id, tg_user, tg_name FROM connects WHERE kick_id=? AND done=1 ORDER BY created DESC LIMIT 1").bind(me.uid).first().catch(() => null);
          const e = ((await env.STORE.get("moddb", "json")) || []).find(x => x.kick && nkick(x.kick) === nkick(me.name));
          stake = (e && e.stake) || "";
        }
        const res = r.done ? JSON.parse(r.result || "[]").map(x => ({ kick: x.kick, stake: x.stake })) : null;
        return json({ ok: true, raffle: { winners: r.winners, endsAt: r.ends_at, startedAt: r.started_at, done: !!r.done, n: r.n, where: r.chat_title || "", result: res, now: Date.now() },
          me: me ? { kick: me.name, pic: me.pic || "", telegram: tgc ? (tgc.tg_user ? "@" + tgc.tg_user : tgc.tg_name || "connected") : null, stake, entered: mine ? mine.stake : null } : null });
      };
      if (req.method !== "POST") return view();
      if (!fromSite(req, env)) return json({ ok: false, error: "not allowed" }, 403);
      if (!me) return json({ ok: false, error: "signin" }, 401);
      if (r.done || r.ends_at <= Date.now()) return json({ ok: false, error: "This raffle has ended." }, 400);
      const stake = String(b.stake || "").trim().replace(/^@/, "");
      if (!/^[A-Za-z0-9_.-]{2,32}$/.test(stake)) return json({ ok: false, error: "Type your Stake username (letters, numbers, _ . or -)." }, 400);
      const taken = await env.TGDB.prepare("SELECT kick_id FROM raffle_entries WHERE raffle_id=? AND lower(stake)=lower(?)").bind(r.id, stake).first();
      if (taken && Number(taken.kick_id) !== Number(me.uid)) return json({ ok: false, error: "Someone else already entered with that Stake username." }, 400);
      const tgc = await env.TGDB.prepare("SELECT tg_id, tg_user, tg_name FROM connects WHERE kick_id=? AND done=1 ORDER BY created DESC LIMIT 1").bind(me.uid).first().catch(() => null);
      const had = await env.TGDB.prepare("SELECT stake FROM raffle_entries WHERE raffle_id=? AND kick_id=?").bind(r.id, me.uid).first();
      if (had) await env.TGDB.prepare("UPDATE raffle_entries SET stake=? WHERE raffle_id=? AND kick_id=?").bind(stake, r.id, me.uid).run();
      else {
        await env.TGDB.batch([
          env.TGDB.prepare("INSERT INTO raffle_entries (raffle_id, kick_id, kick_name, stake, tg_id, tg_name, at) VALUES (?,?,?,?,?,?,?)")
            .bind(r.id, me.uid, me.name, stake, tgc ? tgc.tg_id : null, tgc ? (tgc.tg_user ? "@" + tgc.tg_user : tgc.tg_name || "") : null, Date.now()),
          env.TGDB.prepare("UPDATE raffles SET n=n+1 WHERE id=?").bind(r.id),
        ]);
        r.n++;
      }
      // the Stake username goes in their user database entry (only written when it changed: KV writes are scarce)
      const e = ((await env.STORE.get("moddb", "json")) || []).find(x => x.kick && nkick(x.kick) === nkick(me.name));
      if (!e || e.stake !== stake) await udbLink(env, me.name, { stake });
      return view({ stake });
    }
    if (url.pathname === "/modevent" && req.method === "POST") {
      // Kick's webhooks only send bans and timeouts. Unbans, removed timeouts and deleted messages only show up in
      // Kick's live chat feed, so ToolBot pages watching a chat (Stream page, OBS overlays) pass them on here.
      // Each one is checked against what's already logged, so a made-up report can't add anything that didn't happen
      // to a logged message or an active ban; several open pages reporting the same thing only write it once.
      if (!fromSite(req, env)) return json({ ok: false, error: "not allowed" }, 403);
      const b = await req.json().catch(() => ({}));
      const slug = normSlug(b.ch), uid = Number(b.uid), now = Date.now();
      if (!/^[a-z0-9-]{2,40}$/.test(slug) || !(uid > 0)) return json({ ok: false, error: "bad event" }, 400);
      const db = await chatDb(env).catch(() => null); if (!db) return json({ ok: true });
      if (b.kind === "unban") {
        const last = await db.prepare("SELECT kind, until FROM mods WHERE uid = ? AND ch = ? AND kind != 'delete' ORDER BY id DESC LIMIT 1").bind(uid, slug).first().catch(() => null);
        if (!last || !(last.kind === "ban" || (last.kind === "timeout" && last.until > now))) return json({ ok: true, skipped: true });
        await db.prepare("INSERT INTO mods (uid, ch, at, until, kind, by, reason) VALUES (?, ?, ?, NULL, 'unban', ?, ?)").bind(uid, slug, now, clean(b.by, 40).replace(/^@/, ""), last.kind).run();
        return json({ ok: true });
      }
      if (b.kind === "delete") {
        const text = String(b.text || "").slice(0, 500);
        if (!text) return json({ ok: false, error: "bad event" }, 400);
        const msg = await db.prepare("SELECT id FROM msgs WHERE uid = ? AND ch = ? AND text = ? AND at > ? ORDER BY id DESC LIMIT 1").bind(uid, slug, text, now - 6 * 3600000).first().catch(() => null);
        if (!msg) return json({ ok: true, skipped: true });
        const dup = await db.prepare("SELECT id FROM mods WHERE uid = ? AND ch = ? AND kind = 'delete' AND until = ? LIMIT 1").bind(uid, slug, msg.id).first().catch(() => null);
        if (dup) return json({ ok: true, skipped: true });
        // until holds the deleted message's row id; reason holds its text
        await db.prepare("INSERT INTO mods (uid, ch, at, until, kind, by, reason) VALUES (?, ?, ?, ?, 'delete', '', ?)").bind(uid, slug, now, msg.id, text).run();
        return json({ ok: true });
      }
      return json({ ok: false, error: "bad event" }, 400);
    }
    if (url.pathname === "/ovcfg") {   // the all-in-one OBS overlay's switches: anyone can read a channel's, only its streamer can change them
      const db = await chatDb(env).catch(() => null); if (!db) return json({ ok: false, error: "The database isn't set up yet." }, 503);
      if (req.method === "POST") {
        const me = await streamerSession(req, env); if (!me || !me.slug) return json({ ok: false, error: "signin" }, 401);
        const b = await req.json().catch(() => ({})), c = b.cfg || {}, out = {};
        for (const k of OVCFG_BOOL) if (k in c) out[k] = c[k] ? 1 : 0;
        if (["left", "right"].includes(c.side)) out.side = c.side;
        for (const [k, lo, hi] of OVCFG_NUM) if (k in c) { const n = Math.round(Number(c[k])); if (!(n >= lo && n <= hi)) return json({ ok: false, error: "bad " + k }, 400); out[k] = n; }
        await db.prepare("INSERT INTO ovcfg (ch, data, at) VALUES (?,?,?) ON CONFLICT(ch) DO UPDATE SET data=excluded.data, at=excluded.at").bind(String(me.slug).toLowerCase(), JSON.stringify(out), Date.now()).run();
        return json({ ok: true, cfg: out });
      }
      const slug = clean(url.searchParams.get("ch"), 40).toLowerCase().replace(/^@/, "");
      if (!/^[a-z0-9_-]{1,40}$/.test(slug)) return json({ ok: false, error: "bad channel" }, 400);
      const row = await db.prepare("SELECT data FROM ovcfg WHERE ch = ?").bind(slug).first();
      let cfg = {}; try { cfg = row ? JSON.parse(row.data) : {}; } catch (e) {}
      return json({ ok: true, cfg });
    }
    if (url.pathname === "/room") {   // a channel's chatroom number, so OBS overlays can watch chat for raids
      if (req.method === "POST") {
        if (!fromSite(req, env)) return json({ ok: false, error: "not allowed" }, 403);
        const b = await req.json().catch(() => ({}));
        const slug = clean(b.ch, 40).toLowerCase(), id = Number(b.id);
        if (!/^[a-z0-9_-]{1,40}$/.test(slug) || !(id > 0)) return json({ ok: false, error: "bad room" }, 400);
        await env.STORE.put("room:" + slug, String(id));
        return json({ ok: true });
      }
      const slug = clean(url.searchParams.get("ch"), 40).toLowerCase().replace(/^@/, "");
      let id = Number(await env.STORE.get("room:" + slug)) || null;
      if (!id && slug) {                // Kick often blocks this from servers, so the site's copy above comes first
        const t = await fetch("https://kick.com/api/v2/channels/" + encodeURIComponent(slug), { headers: { accept: "application/json", "user-agent": "Mozilla/5.0" } }).then(r => r.ok ? r.text() : "").catch(() => "");
        const m = t.match(/"chatroom"\s*:\s*\{[^{}]*?"id"\s*:\s*(\d+)/);
        if (m) { id = Number(m[1]); await env.STORE.put("room:" + slug, String(id)); }
      }
      return json({ ok: !!id, id });
    }
    return json({ ok: false, error: "not found" }, 404);
  }
};
