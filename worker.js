// ToolBot for Telegram: Kick live alerts (Cloudflare Worker "toolbot-telegram")
// Bindings: D1 database as DB
// Secrets: BOT_TOKEN, KICK_CLIENT_ID, KICK_CLIENT_SECRET, WEBHOOK_SECRET
// Cron trigger: * * * * *   (every minute)

const DEFAULT_TPL = '🔴 <b>{streamer}</b> is live on Kick!\n\n{title}\n🎮 {category}\n\n{url}';
const DEFAULT_OFFLINE_TPL = '⚫ <b>{streamer}</b> was live on Kick — stream ended.\n\n{title}\n⏱ {duration}';
const COOLDOWN_MS = 0; // 0 = alert every time they go live. e.g. 10 * 60 * 1000 = skip re-alerts within 10 min
const KICK_BATCH = 25;
const UNPIN_AFTER_MS = 5 * 60 * 1000; // unpin a pinned alert this long after the stream ends
const VERSION = '2026-12-14 toolbot';
const CHECKS_PER_MINUTE = 3; // 3 = every 20 seconds. Keep it at 4 or less.

const SCHEMA = [
  'CREATE TABLE IF NOT EXISTS chats (chat_id INTEGER PRIMARY KEY, title TEXT, added_by INTEGER)',
  'CREATE TABLE IF NOT EXISTS subs (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER, slug TEXT, template TEXT, photo INTEGER DEFAULT 0, UNIQUE(chat_id, slug))',
  'CREATE TABLE IF NOT EXISTS streamers (slug TEXT PRIMARY KEY, is_live INTEGER DEFAULT 0, last_notified INTEGER DEFAULT 0)',
  'CREATE TABLE IF NOT EXISTS pending (user_id INTEGER PRIMARY KEY, action TEXT, data TEXT)',
  'CREATE TABLE IF NOT EXISTS kv (k TEXT PRIMARY KEY, v TEXT)',
  'CREATE TABLE IF NOT EXISTS users (user_id INTEGER PRIMARY KEY, name TEXT, code TEXT, added_at INTEGER)',
  'CREATE TABLE IF NOT EXISTS codes (code TEXT PRIMARY KEY, created_at INTEGER, used_by INTEGER)',
  // forum topics the bot has learned (Telegram doesn't let bots list them)
  'CREATE TABLE IF NOT EXISTS topics (chat_id INTEGER, thread_id INTEGER, name TEXT, PRIMARY KEY (chat_id, thread_id))',
  // group giveaways (/tbgw): n = how many joined, shown = the count the post shows now, edited_at = last time the post was edited
  'CREATE TABLE IF NOT EXISTS gws (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER, thread_id INTEGER, msg_id INTEGER, winners INTEGER, ends_at INTEGER, secs INTEGER, by_id INTEGER, by_name TEXT, done INTEGER DEFAULT 0, n INTEGER DEFAULT 0, shown INTEGER DEFAULT 0, edited_at INTEGER DEFAULT 0, result TEXT)',
  'CREATE TABLE IF NOT EXISTS gw_entries (gw_id INTEGER, user_id INTEGER, name TEXT, at INTEGER, PRIMARY KEY (gw_id, user_id))',
  'CREATE INDEX IF NOT EXISTS gws_open ON gws (done, ends_at)',
  // /connect: someone proves they own a Telegram and a Kick account (the Kick half is filled in by the Kick bot)
  // group tools: settings per group (JSON), notes, filters, warnings, approved users, and @usernames seen (for /ban @name)
  'CREATE TABLE IF NOT EXISTS gset (chat_id INTEGER PRIMARY KEY, data TEXT)',
  'CREATE TABLE IF NOT EXISTS notes (chat_id INTEGER, name TEXT, kind TEXT, text TEXT, file_id TEXT, PRIMARY KEY (chat_id, name))',
  'CREATE TABLE IF NOT EXISTS filters (chat_id INTEGER, trig TEXT, kind TEXT, text TEXT, file_id TEXT, PRIMARY KEY (chat_id, trig))',
  'CREATE TABLE IF NOT EXISTS warns (chat_id INTEGER, user_id INTEGER, n INTEGER, reasons TEXT, PRIMARY KEY (chat_id, user_id))',
  'CREATE TABLE IF NOT EXISTS approved (chat_id INTEGER, user_id INTEGER, name TEXT, at INTEGER, PRIMARY KEY (chat_id, user_id))',
  'CREATE TABLE IF NOT EXISTS tgusers (user_id INTEGER PRIMARY KEY, username TEXT, name TEXT)',
  'CREATE INDEX IF NOT EXISTS tgusers_name ON tgusers (username)',
  // raffles (/raffle): people enter on toolbot.live/raffle/<code> (the Kick bot adds the entries)
  'CREATE TABLE IF NOT EXISTS raffles (id INTEGER PRIMARY KEY AUTOINCREMENT, code TEXT UNIQUE, chat_id INTEGER, thread_id INTEGER, msg_id INTEGER, winners INTEGER, ends_at INTEGER, secs INTEGER, by_id INTEGER, by_name TEXT, done INTEGER DEFAULT 0, n INTEGER DEFAULT 0, shown INTEGER DEFAULT 0, edited_at INTEGER DEFAULT 0, result TEXT, started_at INTEGER, chat_title TEXT, chat_type TEXT, unpin_at INTEGER)',
  'CREATE TABLE IF NOT EXISTS raffle_entries (raffle_id INTEGER, kick_id INTEGER, kick_name TEXT, stake TEXT, tg_id INTEGER, tg_name TEXT, at INTEGER, PRIMARY KEY (raffle_id, kick_id))',
  'CREATE UNIQUE INDEX IF NOT EXISTS raffle_stake ON raffle_entries (raffle_id, stake)',
  'CREATE INDEX IF NOT EXISTS raffles_open ON raffles (done, ends_at)',
  // Color Clash card games (/clash): the whole game is one JSON state; v goes up with every change
  'CREATE TABLE IF NOT EXISTS kick_seen (slug TEXT PRIMARY KEY, live_at INTEGER, started INTEGER)',
  // every group and channel ToolBot is in or was in (never deleted), and what happened in each
  'CREATE TABLE IF NOT EXISTS chat_log (chat_id INTEGER PRIMARY KEY, type TEXT, title TEXT, username TEXT, status TEXT, members INTEGER, added_by INTEGER, added_by_name TEXT, added_at INTEGER, left_at INTEGER, last_seen INTEGER)',
  'CREATE TABLE IF NOT EXISTS chat_events (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER, at INTEGER, event TEXT, by_id INTEGER, by_name TEXT)',
  'CREATE INDEX IF NOT EXISTS chat_events_chat ON chat_events (chat_id, id)',
  'CREATE TABLE IF NOT EXISTS cc_games (id INTEGER PRIMARY KEY AUTOINCREMENT, chat_id INTEGER, thread_id INTEGER, msg_id INTEGER, host_id INTEGER, status TEXT, state TEXT, v INTEGER DEFAULT 0, created INTEGER, updated INTEGER, chat_title TEXT, by_name TEXT)',
  'CREATE INDEX IF NOT EXISTS cc_chat ON cc_games (chat_id, status)',
  // bananas: one row per payment, in thousandths (kick_id is empty until the person has connected their Kick account)
  'CREATE TABLE IF NOT EXISTS bananas (id INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT UNIQUE, tg_id INTEGER, kick_id INTEGER, amt INTEGER, why TEXT, at INTEGER)',
  'CREATE INDEX IF NOT EXISTS bananas_kick ON bananas (kick_id)',
  'CREATE INDEX IF NOT EXISTS bananas_tg ON bananas (tg_id)',
  // /rain and /giveaway: the bananas put in, and who tapped the button
  "CREATE TABLE IF NOT EXISTS bn_pots (id INTEGER PRIMARY KEY AUTOINCREMENT, ref TEXT UNIQUE, kind TEXT, chat_id INTEGER, thread_id INTEGER, msg_id INTEGER, by_tg INTEGER, by_kick INTEGER, by_name TEXT, who TEXT, amt INTEGER, winners INTEGER, secs INTEGER, ends_at INTEGER, n INTEGER DEFAULT 0, shown INTEGER DEFAULT 0, edited_at INTEGER DEFAULT 0, done INTEGER DEFAULT 0, paid TEXT, posted INTEGER DEFAULT 0, result TEXT)",
  'CREATE INDEX IF NOT EXISTS bn_pots_open ON bn_pots (posted, ends_at)',
  'CREATE TABLE IF NOT EXISTS bn_joins (pot_id INTEGER, kick_id INTEGER, tg_id INTEGER, name TEXT, who TEXT, PRIMARY KEY (pot_id, kick_id))',
  'CREATE TABLE IF NOT EXISTS connects (token TEXT PRIMARY KEY, tg_id INTEGER, tg_name TEXT, tg_user TEXT, tg_ok INTEGER DEFAULT 0, kick_id INTEGER, kick_name TEXT, created INTEGER, done INTEGER DEFAULT 0)',
];

// Columns added in later versions (added to existing databases automatically)
const NEW_COLUMNS = [
  'ALTER TABLE bananas ADD COLUMN who TEXT', // the receiver's name, for the owner's list
  'ALTER TABLE subs ADD COLUMN preview INTEGER DEFAULT 1',
  'ALTER TABLE subs ADD COLUMN offline_edit INTEGER DEFAULT 0',
  'ALTER TABLE subs ADD COLUMN offline_tpl TEXT',
  'ALTER TABLE subs ADD COLUMN last_msg_id INTEGER',
  'ALTER TABLE subs ADD COLUMN last_msg_photo INTEGER DEFAULT 0',
  'ALTER TABLE subs ADD COLUMN last_vars TEXT',
  'ALTER TABLE streamers ADD COLUMN live_at INTEGER',
  'ALTER TABLE subs ADD COLUMN enabled INTEGER DEFAULT 1',
  'ALTER TABLE subs ADD COLUMN pin INTEGER DEFAULT 0',
  'ALTER TABLE subs ADD COLUMN pinned_msg_id INTEGER',
  'ALTER TABLE subs ADD COLUMN unpin_at INTEGER',
  'ALTER TABLE subs ADD COLUMN thread_id INTEGER', // forum topic to post in (NULL = General)
  'ALTER TABLE chats ADD COLUMN is_forum INTEGER DEFAULT 0',
  'ALTER TABLE gws ADD COLUMN unpin_at INTEGER', // ended giveaway posts stay pinned this long
  // giveaway log (owner's dashboard on the site): kept for good, even after /tbgw clear removes the posts
  'ALTER TABLE gws ADD COLUMN started_at INTEGER',
  'ALTER TABLE gws ADD COLUMN chat_title TEXT',
  'ALTER TABLE gws ADD COLUMN chat_type TEXT',
  'ALTER TABLE gws ADD COLUMN cleared_at INTEGER',
  // /connect sent in a group: the bot's reply there (changes to "connected", then goes away) and the command message
  'ALTER TABLE connects ADD COLUMN g_chat INTEGER',
  'ALTER TABLE connects ADD COLUMN g_msg INTEGER',
  'ALTER TABLE connects ADD COLUMN g_cmd INTEGER',
];

let schemaReady = false;

async function ensureSchema(env) {
  if (schemaReady) return;
  await env.DB.batch(SCHEMA.map((s) => env.DB.prepare(s)));
  for (const sql of NEW_COLUMNS) {
    try { await env.DB.prepare(sql).run(); } catch (_) { /* column already exists */ }
  }
  schemaReady = true;
}

export default {
  async fetch(req, env, ctx) {
    const url = new URL(req.url);

    if (url.pathname === '/tg' && req.method === 'POST') {
      if (req.headers.get('X-Telegram-Bot-Api-Secret-Token') !== env.WEBHOOK_SECRET) {
        return new Response('forbidden', { status: 403 });
      }
      try {
        await handleUpdate(await req.json(), env, ctx);
      } catch (e) {
        console.error('update error', e && e.stack || e);
      }
      return new Response('ok');
    }

    if (url.pathname === '/setup') {
      if (url.searchParams.get('secret') !== env.WEBHOOK_SECRET) {
        return new Response('wrong secret', { status: 403 });
      }
      await ensureSchema(env);
      const logged = await clBackfill(env).catch((e) => 'error: ' + e.message);
      const me = await tg(env, 'getMe', {});
      if (me.ok) await kvSet(env, 'bot_username', me.result.username);
      const webhook = await tg(env, 'setWebhook', {
        url: url.origin + '/tg',
        secret_token: env.WEBHOOK_SECRET,
        allowed_updates: ['message', 'channel_post', 'callback_query', 'my_chat_member'],
        drop_pending_updates: true,
      });
      // Command lists (what shows when typing "/"). First note what Telegram had for each place, then set ours.
      const scopes = ['default', 'all_private_chats', 'all_group_chats', 'all_chat_administrators'];
      const cmdsIn = async () => Object.fromEntries(await Promise.all(scopes.map(async (t) => {
        const r = await tg(env, 'getMyCommands', { scope: { type: t } });
        return [t, r.ok ? r.result.map((c) => '/' + c.command).join(' ') || '(none)' : 'error: ' + r.description];
      })));
      const cmdsBefore = await cmdsIn();
      const cmdSet = {};
      // anything left in the default list (e.g. set by hand in BotFather) isn't a ToolBot command: clear it
      cmdSet.default = await tg(env, 'deleteMyCommands', { scope: { type: 'default' } });
      cmdSet.private = await tg(env, 'setMyCommands', {
        commands: [
          { command: 'start', description: 'Live alerts' },
          { command: 'app', description: 'Open the app' },
          { command: 'status', description: 'Check alerts work' },
          { command: 'cancel', description: 'Cancel this step' },
          { command: 'connect', description: 'Link Kick account' },
          { command: 'bananas', description: 'Your bananas' },
          { command: 'help', description: 'All commands' },
        ],
        scope: { type: 'all_private_chats' },
      });
      cmdSet.admins = await tg(env, 'setMyCommands', {
        commands: [
          { command: 'here', description: 'Alerts in this topic' },
          { command: 'tbgw', description: 'Start a giveaway' },
          { command: 'raffle', description: 'Start a raffle' },
          { command: 'clash', description: 'Play Color Clash' },
          { command: 'bananas', description: 'Your bananas' },
          { command: 'bip', description: 'Tip bananas' },
          { command: 'rain', description: 'Rain bananas' },
          { command: 'giveaway', description: 'Give away bananas' },
          { command: 'connect', description: 'Link Kick account' },
        ],
        scope: { type: 'all_chat_administrators' },
      });
      // everyone else in groups (admins get the list above instead, so /connect is in both)
      cmdSet.groups = await tg(env, 'setMyCommands', {
        commands: [{ command: 'connect', description: 'Link Kick account' },
          { command: 'clash', description: 'Play Color Clash' },
          { command: 'bananas', description: 'Your bananas' },
          { command: 'bip', description: 'Tip bananas' },
          { command: 'rain', description: 'Rain bananas' },
          { command: 'giveaway', description: 'Give away bananas' }],
        scope: { type: 'all_group_chats' },
      });
      const cmdsAfter = await cmdsIn();
      // the "Open app" button next to the message box
      const appUrl = url.origin + '/app';
      await kvSet(env, 'app_url', appUrl);
      const menu = await tg(env, 'setChatMenuButton', {
        menu_button: { type: 'web_app', text: 'Open app', web_app: { url: appUrl } },
      });
      let kick = 'ok';
      try { await kickToken(env, true); } catch (e) { kick = String(e.message || e); }
      const okOrWhy = (r) => (r.ok ? 'ok' : r.description);
      return Response.json({ bot: me.ok ? '@' + me.result.username : me, webhook, kick, chatsLogged: logged, app: menu.ok ? appUrl : menu,
        commands: { set: Object.fromEntries(Object.entries(cmdSet).map(([k, r]) => [k, okOrWhy(r)])), before: cmdsBefore, after: cmdsAfter } },
        { headers: { 'content-type': 'application/json' } });
    }

    if (url.pathname === '/connect') {
      return new Response(CONNECT_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/connect/api' && req.method === 'POST') {
      try { return await connectApi(req, env, ctx); } catch (e) {
        console.error('connect error', e && e.stack || e);
        return Response.json({ error: 'Something went wrong. Try again.' }, { status: 500 });
      }
    }

    if (url.pathname === '/play') {
      return new Response(PLAY_HTML, { headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' } });
    }
    if (url.pathname === '/play/api' && req.method === 'POST') {
      try { return await ccApi(req, env, ctx); } catch (e) {
        console.error('game error', e && e.stack || e);
        return Response.json({ error: 'Something went wrong. Try again.' }, { status: 500 });
      }
    }

    if (url.pathname === '/app') {
      return new Response(APP_HTML, {
        headers: { 'content-type': 'text/html; charset=utf-8', 'cache-control': 'no-store' },
      });
    }

    if (url.pathname === '/api' && req.method === 'POST') {
      try {
        return await handleApi(req, env);
      } catch (e) {
        console.error('api error', e && e.stack || e);
        return Response.json({ error: 'Something went wrong. Try again.' }, { status: 500 });
      }
    }

    return new Response('ToolBot for Telegram is running. Version: ' + VERSION);
  },

  // Cron fires once a minute; inside each run we check several times, spaced out
  async scheduled(event, env, ctx) {
    ctx.waitUntil((async () => {
      const later = [];
      for (let i = 0; i < CHECKS_PER_MINUTE; i++) {
        if (i) await new Promise((r) => setTimeout(r, 60000 / CHECKS_PER_MINUTE));
        await poll(env);
        later.push(...await gwTick(env, 60000 / CHECKS_PER_MINUTE + 2000).catch((e) => { console.error('giveaway tick', e); return []; }));
        later.push(...await bnPotTick(env, 60000 / CHECKS_PER_MINUTE + 2000).catch((e) => { console.error('banana tick', e); return []; }));
        later.push(...await rafTick(env, 60000 / CHECKS_PER_MINUTE + 2000).catch((e) => { console.error('raffle tick', e); return []; }));
      }
      await Promise.all(later);
    })());
  },
};

/* ---------------- Telegram helpers ---------------- */

async function tg(env, method, body) {
  const r = await fetch(`https://api.telegram.org/bot${env.BOT_TOKEN}/${method}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  return r.json();
}

function esc(s) {
  return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// Turn a Telegram message's formatting (bold, italic, links...) into HTML
function toHtml(text, entities = []) {
  const tags = { bold: 'b', italic: 'i', underline: 'u', strikethrough: 's', code: 'code', spoiler: 'tg-spoiler' };
  const opens = {};
  const closes = {};
  for (const e of entities) {
    let open, close;
    if (tags[e.type]) { open = `<${tags[e.type]}>`; close = `</${tags[e.type]}>`; }
    else if (e.type === 'text_link') { open = `<a href="${esc(e.url)}">`; close = '</a>'; }
    else continue;
    (opens[e.offset] ||= []).push(open);
    (closes[e.offset + e.length] ||= []).unshift(close);
  }
  let out = '';
  for (let i = 0; i <= text.length; i++) {
    if (closes[i]) out += closes[i].join('');
    if (opens[i]) out += opens[i].join('');
    if (i < text.length) out += esc(text[i]);
  }
  return out;
}

function render(tpl, vars) {
  return tpl.replace(/\{(\w+)\}/g, (m, k) => (k in vars ? esc(vars[k]) : m));
}

function previewOpts(sub, vars) {
  return sub.preview === 0
    ? { is_disabled: true }
    : { url: vars.url, prefer_large_media: true };
}

// Returns Telegram's answer; r.asPhoto is true when it went out as a photo
async function sendAlert(env, chatId, sub, vars) {
  const text = render(sub.template, vars);
  // into the chosen forum topic, but only when posting to the alert's own chat
  const where = { chat_id: chatId, ...(chatId === sub.chat_id && sub.thread_id ? { message_thread_id: sub.thread_id } : {}) };
  if (sub.photo && vars.thumbnail) {
    const r = await toTopic(env, 'sendPhoto', { ...where, photo: vars.thumbnail, caption: text.slice(0, 1024), parse_mode: 'HTML' }, sub);
    if (r.ok) { r.asPhoto = true; return r; }
  }
  return toTopic(env, 'sendMessage', { ...where, text, parse_mode: 'HTML', link_preview_options: previewOpts(sub, vars) }, sub);
}

// Send to a topic; if the topic was deleted or closed, post in General instead and note it
async function toTopic(env, method, body, sub) {
  const r = await tg(env, method, body);
  if (!r.ok && body.message_thread_id && /thread|topic/i.test(r.description || '')) {
    const { message_thread_id, ...general } = body;
    const r2 = await tg(env, method, general);
    if (r2.ok) r2.topicFallback = r.description;
    return r2;
  }
  return r;
}

async function topicName(env, chatId, threadId) {
  if (!threadId) return 'General';
  const t = await db(env, 'SELECT name FROM topics WHERE chat_id=? AND thread_id=?', chatId, threadId).first();
  return t ? t.name : 'Topic #' + threadId;
}

// Ask Telegram whether a group has topics turned on (it can change at any time)
async function refreshForum(env, chatId) {
  const c = await tg(env, 'getChat', { chat_id: chatId });
  if (!c.ok) return null;
  const f = c.result.is_forum ? 1 : 0;
  await db(env, 'UPDATE chats SET is_forum=? WHERE chat_id=?', f, chatId).run();
  return f;
}

async function listTopics(env, chatId) {
  const { results } = await db(env, 'SELECT thread_id, name FROM topics WHERE chat_id=? ORDER BY name COLLATE NOCASE', chatId).all();
  return results.map((t) => ({ id: t.thread_id, name: t.name || 'Topic #' + t.thread_id }));
}

async function hereCommand(env) {
  const bot = await kvGet(env, 'bot_username');
  return '/here' + (bot ? '@' + bot : '');
}

// Remember a forum topic (from a topic being created/renamed, or /here sent inside it)
async function learnTopic(env, chatId, threadId, name) {
  if (!threadId) return;
  await env.DB.batch([
    db(env, 'INSERT INTO topics (chat_id,thread_id,name) VALUES (?,?,?) ON CONFLICT(chat_id,thread_id) DO UPDATE SET name=COALESCE(excluded.name, topics.name)',
      chatId, threadId, name || null),
    db(env, 'UPDATE chats SET is_forum=1 WHERE chat_id=?', chatId),
  ]);
}

function formatDuration(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  const h = Math.floor(m / 60);
  return h ? `${h}h ${m % 60}m` : `${m}m`;
}

// offline_edit: 0 = nothing, 1 = edit the live alert, 2 = post a new message
const OFFLINE_MODES = ['nothing', 'edit alert', 'new message'];
// pin: 0 = don't pin, 1 = pin quietly, 2 = pin and notify all members
const PIN_MODES = ['off', 'pin quietly', 'pin + notify all'];

// Can the bot pin in this chat? Returns null if yes, otherwise what's missing.
async function pinProblem(env, chatId) {
  let botId = await kvGet(env, 'bot_id');
  if (!botId) {
    const me = await tg(env, 'getMe', {});
    if (!me.ok) return null;
    botId = String(me.result.id);
    await kvSet(env, 'bot_id', botId);
  }
  const [m, c] = await Promise.all([
    tg(env, 'getChatMember', { chat_id: chatId, user_id: Number(botId) }),
    tg(env, 'getChat', { chat_id: chatId }),
  ]);
  if (!m.ok || !c.ok) return null; // can't tell, don't nag
  const r = m.result, isChannel = c.result.type === 'channel';
  if (r.status !== 'administrator') return "I'm not an admin in this chat, so I can't pin.";
  if (isChannel ? r.can_edit_messages === false : r.can_pin_messages === false) {
    return `I'm an admin but missing the “${isChannel ? 'Edit messages' : 'Pin messages'}” right, so I can't pin.`;
  }
  return null;
}

// The "stream ended" message: edits the live alert, or posts a new one
async function editToOffline(env, sub, liveAt) {
  const vars = { ...(sub.last_vars ? JSON.parse(sub.last_vars) : sampleVars(sub.slug)) };
  vars.duration = liveAt ? formatDuration(Date.now() - liveAt) : '';
  vars.viewers = '';
  const text = render(sub.offline_tpl || DEFAULT_OFFLINE_TPL, vars);
  if (sub.offline_edit === 2) {
    return toTopic(env, 'sendMessage', {
      chat_id: sub.chat_id, ...(sub.thread_id ? { message_thread_id: sub.thread_id } : {}),
      text, parse_mode: 'HTML', link_preview_options: previewOpts(sub, vars),
    }, sub);
  }
  return sub.last_msg_photo
    ? tg(env, 'editMessageCaption', { chat_id: sub.chat_id, message_id: sub.last_msg_id, caption: text.slice(0, 1024), parse_mode: 'HTML' })
    : tg(env, 'editMessageText', { chat_id: sub.chat_id, message_id: sub.last_msg_id, text, parse_mode: 'HTML', link_preview_options: previewOpts(sub, vars) });
}

/* ---------------- DB helpers ---------------- */

const db = (env, sql, ...args) => env.DB.prepare(sql).bind(...args);

async function kvGet(env, k) {
  const r = await db(env, 'SELECT v FROM kv WHERE k=?', k).first();
  return r ? r.v : null;
}
async function kvSet(env, k, v) {
  await db(env, 'INSERT OR REPLACE INTO kv (k,v) VALUES (?,?)', k, v).run();
}
async function setPending(env, userId, action, data) {
  await db(env, 'INSERT OR REPLACE INTO pending (user_id,action,data) VALUES (?,?,?)', userId, action, String(data)).run();
}
async function clearPending(env, userId) {
  await db(env, 'DELETE FROM pending WHERE user_id=?', userId).run();
}
async function cleanupStreamers(env) {
  await db(env, 'DELETE FROM streamers WHERE slug NOT IN (SELECT slug FROM subs)').run();
}

/* ---------------- Kick API ---------------- */

async function kickToken(env, force = false) {
  if (!force) {
    const raw = await kvGet(env, 'kick_token');
    if (raw) {
      const t = JSON.parse(raw);
      if (t.exp > Date.now() + 60000) return t.token;
    }
  }
  const r = await fetch('https://id.kick.com/oauth/token', {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({
      grant_type: 'client_credentials',
      client_id: env.KICK_CLIENT_ID,
      client_secret: env.KICK_CLIENT_SECRET,
    }),
  });
  const j = await r.json().catch(() => ({}));
  if (!j.access_token) throw new Error('Kick login failed — check KICK_CLIENT_ID / KICK_CLIENT_SECRET (' + r.status + ')');
  await kvSet(env, 'kick_token', JSON.stringify({ token: j.access_token, exp: Date.now() + (j.expires_in || 3600) * 1000 }));
  return j.access_token;
}

async function kickChannels(env, slugs) {
  const out = {};
  for (let i = 0; i < slugs.length; i += KICK_BATCH) {
    const qs = slugs.slice(i, i + KICK_BATCH).map((s) => 'slug=' + encodeURIComponent(s)).join('&');
    const get = (token) => fetch('https://api.kick.com/public/v1/channels?' + qs, {
      headers: { Authorization: 'Bearer ' + token, Accept: 'application/json' },
    });
    let r = await get(await kickToken(env));
    if (r.status === 401) r = await get(await kickToken(env, true));
    if (!r.ok) throw new Error('Kick API ' + r.status + ': ' + (await r.text()).slice(0, 200));
    const j = await r.json();
    for (const c of j.data || []) out[String(c.slug || '').toLowerCase()] = c;
  }
  return out;
}

function varsFrom(c, slug) {
  const s = (c && c.stream) || {};
  return {
    streamer: (c && c.slug) || slug,
    title: (c && c.stream_title) || '',
    category: (c && c.category && c.category.name) || '',
    viewers: s.viewer_count != null ? String(s.viewer_count) : '',
    url: 'https://kick.com/' + slug,
    thumbnail: s.thumbnail || '',
  };
}

function sampleVars(slug) {
  return { streamer: slug, title: 'Example stream title', category: 'Just Chatting', viewers: '1234', url: 'https://kick.com/' + slug, thumbnail: '', duration: '2h 15m' };
}

function parseSlug(input) {
  let s = input.trim().replace(/^@/, '');
  const m = s.match(/kick\.com\/([A-Za-z0-9_-]+)/i);
  if (m) s = m[1];
  return /^[A-Za-z0-9_-]{2,40}$/.test(s) ? s.toLowerCase() : null;
}

/* ---------------- Poller (cron) ---------------- */

async function poll(env) {
  const status = { at: Date.now(), error: null, streamers: {}, sendErrors: [], fields: null };
  try {
    await pollInner(env, status);
  } catch (e) {
    status.error = String(e && e.message || e);
    console.error('poll error', e && e.stack || e);
  }
  await kvSet(env, 'status', JSON.stringify(status));
  if (status.sendErrors.length) {
    await kvSet(env, 'send_errors', JSON.stringify({ at: status.at, list: status.sendErrors }));
  }
}

async function statusText(env, userId) {
  // only this person's own streamers and chats
  const { results: mine } = await db(env,
    'SELECT DISTINCT subs.slug FROM subs JOIN chats ON chats.chat_id = subs.chat_id WHERE chats.added_by=?', userId).all();
  const mySlugs = new Set(mine.map((r) => r.slug));
  const { results: myChats } = await db(env, 'SELECT chat_id FROM chats WHERE added_by=?', userId).all();
  const myChatIds = myChats.map((c) => String(c.chat_id));

  const raw = await kvGet(env, 'status');
  if (!raw) return '⚠️ The background check has <b>never run</b>. Check the Cron Trigger (<code>* * * * *</code>) in Cloudflare → Settings → Trigger events.';
  const s = JSON.parse(raw);
  const ago = Math.round((Date.now() - s.at) / 1000);
  let t = `<b>Last check:</b> ${ago}s ago ${ago > 150 ? '⚠️ (cron may have stopped)' : '✅'}\n`;
  if (s.error) t += `\n❌ <b>Error:</b> ${esc(s.error)}\n`;
  const names = Object.keys(s.streamers).filter((n) => mySlugs.has(n));
  t += '\n<b>What Kick reports:</b>\n' + (names.length
    ? names.map((n) => `• ${esc(n)}: ${esc(s.streamers[n])}`).join('\n')
    : '(no streamers added yet)');
  const rows = (await db(env, 'SELECT slug, is_live, last_notified FROM streamers').all()).results.filter((r) => mySlugs.has(r.slug));
  if (rows.length) {
    t += '\n\n<b>Bot memory:</b>\n' + rows.map((r) =>
      `• ${esc(r.slug)}: ${r.is_live ? 'live' : 'offline'}, last alert ${r.last_notified ? new Date(r.last_notified).toISOString().slice(0, 16).replace('T', ' ') + ' UTC' : 'never'}`
    ).join('\n');
  }
  const se = await kvGet(env, 'send_errors');
  const e = se ? JSON.parse(se) : null;
  const myErrors = e ? e.list.filter((line) => myChatIds.some((id) => line.includes('→ ' + id + ':'))) : [];
  if (myErrors.length) {
    e.list = myErrors;
    t += `\n\n<b>Last failed alert</b> (${new Date(e.at).toISOString().slice(0, 16).replace('T', ' ')} UTC):\n` + e.list.map(esc).join('\n');
  }
  if (s.fields) t += `\n\n<i>Kick fields: ${esc(s.fields.channel.join(', '))} | stream: ${esc((s.fields.stream || []).join(', '))}</i>`;
  return t;
}

async function pollInner(env, status) {
  await ensureSchema(env);
  const now = Date.now();

  // unpin alerts whose stream ended at least UNPIN_AFTER_MS ago
  const { results: due } = await db(env,
    'SELECT id, chat_id, slug, pinned_msg_id FROM subs WHERE unpin_at IS NOT NULL AND unpin_at <= ?', now).all();
  for (const sub of due) {
    const r = await tg(env, 'unpinChatMessage', { chat_id: sub.chat_id, message_id: sub.pinned_msg_id });
    if (!r.ok && !/not found|not modified|MESSAGE_ID_INVALID/i.test(r.description || '')) {
      status.sendErrors.push(`${sub.slug} → ${sub.chat_id}: unpin failed: ${r.description}`);
    }
    await db(env, 'UPDATE subs SET pinned_msg_id=NULL, unpin_at=NULL WHERE id=?', sub.id).run();
  }

  const { results: rows } = await db(env, 'SELECT * FROM streamers').all();
  if (!rows.length) return;
  const data = await kickChannels(env, rows.map((r) => r.slug));
  const any = Object.values(data)[0];
  if (any) status.fields = { channel: Object.keys(any), stream: any.stream ? Object.keys(any.stream) : null };

  for (const s of rows) {
    const c = data[s.slug];
    if (!c) { status.streamers[s.slug] = 'not returned by Kick'; continue; } // don't flip state
    const live = c.stream && c.stream.is_live ? 1 : 0;
    status.streamers[s.slug] = live ? 'live' : 'offline';
    if (live === s.is_live) continue;

    if (live && now - (s.last_notified || 0) > COOLDOWN_MS) {
      await db(env, 'UPDATE streamers SET is_live=1, last_notified=?, live_at=? WHERE slug=?', now, now, s.slug).run();
      const { results: subs } = await db(env, 'SELECT * FROM subs WHERE slug=? AND COALESCE(enabled,1)=1', s.slug).all();
      const vars = varsFrom(c, s.slug);
      for (const sub of subs) {
        const r = await sendAlert(env, sub.chat_id, sub, vars);
        if (r.ok && r.topicFallback) {
          status.sendErrors.push(`${s.slug} → ${sub.chat_id}: topic unavailable (${r.topicFallback}), posted in General instead`);
        }
        if (r.ok) {
          // remember the message so it can be edited when the stream ends
          await db(env, 'UPDATE subs SET last_msg_id=?, last_msg_photo=?, last_vars=? WHERE id=?',
            r.result.message_id, r.asPhoto ? 1 : 0, JSON.stringify(vars), sub.id).run();
          if (sub.pin) {
            // back live before the last alert was unpinned: unpin the old one now
            if (sub.pinned_msg_id) {
              await tg(env, 'unpinChatMessage', { chat_id: sub.chat_id, message_id: sub.pinned_msg_id });
            }
            const pr = await tg(env, 'pinChatMessage', {
              chat_id: sub.chat_id, message_id: r.result.message_id, disable_notification: sub.pin !== 2,
            });
            if (pr.ok) {
              await db(env, 'UPDATE subs SET pinned_msg_id=?, unpin_at=NULL WHERE id=?', r.result.message_id, sub.id).run();
            } else {
              status.sendErrors.push(`${s.slug} → ${sub.chat_id}: pin failed: ${pr.description}`);
            }
          }
        } else {
          status.sendErrors.push(`${s.slug} → ${sub.chat_id}: ${r.description}`);
          console.error('send failed', sub.chat_id, r.description);
        }
      }
      status.streamers[s.slug] = 'live — alert sent';
    } else if (live) {
      await db(env, 'UPDATE streamers SET is_live=1, live_at=COALESCE(live_at, ?) WHERE slug=?', now, s.slug).run();
    } else {
      // stream ended
      await db(env, 'UPDATE streamers SET is_live=0 WHERE slug=?', s.slug).run();
      // schedule the pinned alert to be unpinned in 5 minutes
      await db(env, 'UPDATE subs SET unpin_at=? WHERE slug=? AND pinned_msg_id IS NOT NULL AND unpin_at IS NULL',
        now + UNPIN_AFTER_MS, s.slug).run();
      const { results: subs } = await db(env,
        'SELECT * FROM subs WHERE slug=? AND offline_edit>0 AND last_msg_id IS NOT NULL', s.slug).all();
      for (const sub of subs) {
        const r = await editToOffline(env, sub, s.live_at);
        if (!r.ok) status.sendErrors.push(`${s.slug} → ${sub.chat_id}: stream-ended message failed: ${r.description}`);
        await db(env, 'UPDATE subs SET last_msg_id=NULL WHERE id=?', sub.id).run();
      }
      if (subs.length) status.streamers[s.slug] = 'offline — stream-ended message done';
    }
  }
}

/* ---------------- bananas: ToolBot's own points, shared with toolbot.live ----------------
   Every payment is one row in "bananas"; a balance is the sum of someone's rows. Amounts are whole thousandths (100 = 0.1).
   They belong to the Kick account. Someone who hasn't connected yet has rows with no kick_id: those wait for them and
   get their kick_id when they finish /connect. ref is unique, so the same thing can never pay twice. */
const bnFmt = (n) => String((Number(n) || 0) / 1000);
const bnPayGame = (env, id) => db(env, `INSERT OR IGNORE INTO bananas (ref, tg_id, kick_id, amt, why, at)
  SELECT 'cc' || g.id, json_extract(g.state, '$.winner.id'),
    (SELECT c.kick_id FROM connects c WHERE c.tg_id = json_extract(g.state, '$.winner.id') AND c.done = 1 ORDER BY c.created DESC LIMIT 1),
    json_extract(g.state, '$.prize'), 'Won Color Clash', ?
  FROM cc_games g WHERE g.id = ? AND g.status = 'done' AND json_extract(g.state, '$.prize') > 0 AND json_extract(g.state, '$.winner.id') IS NOT NULL`, Date.now(), id);
async function bnCollect(env, tgId, kickId) { // just connected: hand over what was waiting; returns how much
  const { results } = await db(env, 'UPDATE bananas SET kick_id=? WHERE tg_id=? AND kick_id IS NULL RETURNING amt', kickId, tgId).all();
  return results.reduce((a, r) => a + r.amt, 0);
}
// "/sendbananas 5" as a reply, or "/sendbananas @name 5": only the bot's owner. Everyone else gets no answer at all.
const BN_MAX = 10000 * 1000; // a typo guard: at most 10,000 at once
function bnAmount(v) { // "0.5" or "0,5" -> thousandths, 0 if it isn't a usable amount
  const t = String(v || '').replace(',', '.');
  const n = /^\d{1,6}(\.\d{1,3})?$/.test(t) ? Math.round(Number(t) * 1000) : 0;
  return n > 0 && n <= BN_MAX ? n : 0;
}
// "/prize 0.5": what the winner of a /paidclash game gets from now on (0 = nothing). Owner only, silent for others.
async function bnPrize(env, msg) {
  if (!msg.from || msg.from.id !== (await ownerId(env))) return;
  const a = (msg.text || '').trim().split(/\s+/)[1], say = bnReply(env, msg), show = (n) => n ? `<b>${bnFmt(n)} bananas</b>` : '<b>nothing</b>';
  if (a === undefined) return say(`🍌 The winner of a /paidclash game gets ${show(await ccPrize(env))}.\nChange it with <code>/prize 0.5</code>, or <code>/prize 0</code> for no prize.`);
  const n = /^0([.,]0+)?$/.test(a) ? 0 : bnAmount(a);
  if (!n && !/^0([.,]0+)?$/.test(a)) return say('Write it like this: <code>/prize 0.5</code>. From 0.001 to 10000, or 0 for no prize.');
  await kvSet(env, 'cc_prize', String(n));
  return say(`🍌 From your next /paidclash, the winner gets ${show(n)}.`);
}
async function bnSend(env, msg) {
  if (!msg.from || msg.from.id !== (await ownerId(env))) return;
  const say = (text) => tg(env, 'sendMessage', { chat_id: msg.chat.id, ...(msg.is_topic_message && msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}), parse_mode: 'HTML', text,
    reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } });
  const args = (msg.text || '').trim().split(/\s+/).slice(1), amt = bnAmount(args[args.length - 1]);
  const t = await gtTarget(env, msg, args);
  if (t && t.missing) return say(`I don't know who ${esc(t.missing)} is yet. Reply to one of their messages with <code>/sendbananas 5</code> instead.`);
  if (!amt || !t || !t.user) return say('Reply to someone with <code>/sendbananas 5</code>, or write <code>/sendbananas @name 5</code>. From 0.001 to 10000.');
  const u = t.user;
  if (u.chan || u.is_bot) return say('Bananas can only go to a person.');
  const name = u.username ? '@' + u.username : [u.first_name, u.last_name].filter(Boolean).join(' ') || String(u.id);
  // the ref is this message, so Telegram delivering it twice can't pay twice
  const w = await db(env, `INSERT OR IGNORE INTO bananas (ref, tg_id, kick_id, amt, why, at, who)
    VALUES (?, ?, (SELECT kick_id FROM connects WHERE tg_id=? AND done=1 ORDER BY created DESC LIMIT 1), ?, 'Sent by Jay', ?, ?)`, `tg${msg.chat.id}:${msg.message_id}`, u.id, u.id, amt, Date.now(), name).run();
  if (!w.meta.changes) return;
  return say(`🍌 ${gwWho(u)} got <b>${bnFmt(amt)} bananas</b>!` + ((await connectedAs(env, u.id)) ? '' : ' Send /connect to connect your Kick account and collect them.'));
}
/* People spend their own bananas: /bip, /rain and /giveaway. Only someone with a connected Kick account has a balance to spend.
   Every check that they have enough is inside the same SQL statement that takes it, so two commands at once can't overspend.
   A rain or giveaway takes the whole amount from the starter first (the "pot"), and pays all of it out when the time is up. */
const BN_JOIN_GAP_MS = 3000;
const bnMe = (env, tgId) => db(env, 'SELECT kick_id, kick_name FROM connects WHERE tg_id=? AND done=1 ORDER BY created DESC LIMIT 1', tgId).first();
const bnBal = async (env, kickId) => ((await db(env, 'SELECT SUM(amt) AS n FROM bananas WHERE kick_id=?', kickId).first()) || {}).n || 0;
const bnName = (u) => u.username ? '@' + u.username : [u.first_name, u.last_name].filter(Boolean).join(' ') || String(u.id);
const bnReply = (env, msg) => (text) => tg(env, 'sendMessage', { chat_id: msg.chat.id, ...(msg.is_topic_message && msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}), parse_mode: 'HTML', text,
  reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } });
const BN_CONNECT = 'Connect your Kick account first: send /connect.';

async function bnTip(env, msg) {
  if (!msg.from || msg.from.is_bot || msg.sender_chat) return;
  const say = bnReply(env, msg), args = (msg.text || '').trim().split(/\s+/).slice(1), amt = bnAmount(args[args.length - 1]);
  const t = await gtTarget(env, msg, args);
  if (t && t.missing) return say(`I don't know who ${esc(t.missing)} is yet. Reply to one of their messages with <code>/bip 0.5</code> instead.`);
  if (!amt || !t || !t.user) return say('Reply to someone with <code>/bip 0.5</code>, or write <code>/bip @name 0.5</code>.');
  const u = t.user;
  if (u.chan || u.is_bot) return say('Bananas can only go to a person.');
  const me = await bnMe(env, msg.from.id);
  if (!me) return say(BN_CONNECT);
  const to = await bnMe(env, u.id);
  if (u.id === msg.from.id || (to && to.kick_id === me.kick_id)) return say("You can't tip yourself.");
  const ref = `tip${msg.chat.id}:${msg.message_id}`, now = Date.now(), mine = bnName(msg.from), theirs = bnName(u);
  const [out] = await env.DB.batch([
    db(env, `INSERT OR IGNORE INTO bananas (ref, tg_id, kick_id, amt, why, at, who)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE (SELECT SUM(amt) FROM bananas WHERE kick_id=?) >= ?`, ref + ':out', msg.from.id, me.kick_id, -amt, 'Tipped ' + theirs, now, mine, me.kick_id, amt),
    db(env, `INSERT OR IGNORE INTO bananas (ref, tg_id, kick_id, amt, why, at, who)
      SELECT ?, ?, ?, ?, ?, ?, ? WHERE EXISTS (SELECT 1 FROM bananas WHERE ref=?)`, ref + ':in', u.id, to ? to.kick_id : null, amt, 'Tip from ' + mine, now, theirs, ref + ':out'),
  ]);
  if (!out.meta.changes) {
    if (await db(env, 'SELECT 1 AS x FROM bananas WHERE ref=?', ref + ':out').first()) return; // Telegram delivered the same message twice
    return say(`You don't have enough bananas. You have <b>${bnFmt(await bnBal(env, me.kick_id))}</b>.`);
  }
  return say(`🍌 ${gwWho(msg.from)} tipped ${gwWho(u)} <b>${bnFmt(amt)} bananas</b>!` + (to ? '' : ' Send /connect to connect your Kick account and collect them.'));
}

const bnPotText = (p) => {
  const rain = p.kind === 'rain', total = `<b>${bnFmt(p.amt)} bananas</b>`;
  if (!p.done) return rain
    ? `🍌🌧 <b>Banana rain!</b>\n\n${p.by_name} is raining ${total}.\n⏰ ${gwDur(p.secs)}\n👥 <b>${p.n}</b> catching\n\nTap <b>Catch</b>. Everyone who does gets an equal share.`
    : `🍌🎁 <b>Banana giveaway!</b>\n\n${p.by_name} is giving away ${total}.\n🏆 ${p.winners === 1 ? '1 winner' : p.winners + ' winners'}\n⏰ ${gwDur(p.secs)}\n👥 <b>${p.n}</b> joined\n\nTap <b>Join</b> to enter.`;
  const won = JSON.parse(p.result || '[]'), head = rain ? '🍌🌧 <b>The rain is over</b>' : '🍌🎁 <b>Banana giveaway ended</b>';
  if (!won.length) return `${head}\n\nNobody joined, so ${p.by_name} got the ${total} back.`;
  const top = won.slice(0, 30).map((w) => `${w.name}: <b>${bnFmt(w.amt)}</b>`).join('\n');
  return `${head}\n\n${p.by_name} ${rain ? 'rained' : 'gave away'} ${total}${rain ? ` on ${won.length} ${won.length === 1 ? 'person' : 'people'}` : ''}.\n\n${rain ? '' : '🏆 '}${top}${won.length > 30 ? `\n…and ${won.length - 30} more` : ''}`;
};
const bnPotKeys = (p) => ({ inline_keyboard: p.done ? [] : [[{ text: `🍌 ${p.kind === 'rain' ? 'Catch' : 'Join'} (${p.n})`, callback_data: 'bnj:' + p.id }]] });

// "/rain 1" (or "/rain 1 5m"): shared by everyone who taps. "/giveaway 1 2 10m": 1 banana split between 2 random winners.
async function bnPotStart(env, msg, ctx, kind) {
  if (!msg.from || msg.from.is_bot || msg.sender_chat) return;
  const say = bnReply(env, msg), rain = kind === 'rain';
  if (!['group', 'supergroup'].includes(msg.chat.type)) return say(`/${kind} works in groups.`);
  const args = (msg.text || '').trim().split(/\s+/).slice(1), nums = args.filter((a) => /^\d+([.,]\d+)?$/.test(a)), rest = args.filter((a) => !nums.includes(a));
  const amt = bnAmount(nums[0]), winners = rain ? 0 : nums[1] === undefined ? 1 : /^\d{1,3}$/.test(nums[1]) ? Number(nums[1]) : 0;
  const secs = rest.length ? gwParseTime(rest[0]) : rain ? 60 : 0;
  if (!amt || !secs || rest.length > 1 || nums.length > (rain ? 1 : 2) || (!rain && !(winners >= 1 && winners <= 100))) {
    return say(rain ? 'Start a rain like this: <code>/rain 1</code>. Everyone who taps Catch within a minute shares it.\nFor longer: <code>/rain 1 5m</code>.'
      : 'Start a giveaway like this: <code>/giveaway 1 2 10m</code>\n1 = bananas in total, 2 = how many winners share them (up to 100), 10m = how long it runs.');
  }
  if (secs < GW_MIN_SECS || secs > GW_MAX_SECS) return say('The time has to be between 10 seconds and 24 hours.');
  if (amt < 10) return say('The smallest amount is 0.01 bananas.');
  if (winners > amt) return say("That's too many winners for so few bananas.");
  const me = await bnMe(env, msg.from.id);
  if (!me) return say(BN_CONNECT);
  const ref = `pot${msg.chat.id}:${msg.message_id}`, now = Date.now(), thread = msg.is_topic_message && msg.message_thread_id ? msg.message_thread_id : null;
  const [made] = await env.DB.batch([
    db(env, `INSERT OR IGNORE INTO bn_pots (ref, kind, chat_id, thread_id, by_tg, by_kick, by_name, who, amt, winners, secs, ends_at)
      SELECT ?,?,?,?,?,?,?,?,?,?,?,? WHERE (SELECT SUM(amt) FROM bananas WHERE kick_id=?) >= ?`,
      ref, kind, msg.chat.id, thread, msg.from.id, me.kick_id, gwWho(msg.from), bnName(msg.from), amt, winners, secs, now + secs * 1000, me.kick_id, amt),
    db(env, `INSERT OR IGNORE INTO bananas (ref, tg_id, kick_id, amt, why, at, who)
      SELECT ref || ':out', by_tg, by_kick, -amt, ?, ?, who FROM bn_pots WHERE ref=?`, rain ? 'Started a rain' : 'Started a giveaway', now, ref),
  ]);
  const p = await db(env, 'SELECT * FROM bn_pots WHERE ref=?', ref).first();
  if (!made.meta.changes) return p ? undefined : say(`You don't have enough bananas. You have <b>${bnFmt(await bnBal(env, me.kick_id))}</b>.`);
  const sent = await tg(env, 'sendMessage', { chat_id: p.chat_id, ...(thread ? { message_thread_id: thread } : {}), parse_mode: 'HTML', text: bnPotText(p), reply_markup: bnPotKeys(p) });
  if (!sent.ok) return bnPotEnd(env, p.id, true); // couldn't post it: nobody can join, so the starter gets it back now
  await db(env, 'UPDATE bn_pots SET msg_id=? WHERE id=?', sent.result.message_id, p.id).run();
  await tg(env, 'deleteMessage', { chat_id: p.chat_id, message_id: msg.message_id }); // tidy up the command if allowed
  if (ctx && secs <= 25) ctx.waitUntil(new Promise((r) => setTimeout(r, secs * 1000)).then(() => bnPotEnd(env, p.id)).catch((e) => console.error('pot end', e)));
}

async function bnPotJoin(env, cq, ctx) {
  const id = Number(String(cq.data).slice(4)), now = Date.now();
  const toast = (text, alert) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text, show_alert: !!alert });
  const p = await db(env, 'SELECT * FROM bn_pots WHERE id=?', id).first();
  if (!p || p.done || p.ends_at <= now) return toast('This has ended.');
  const me = await bnMe(env, cq.from.id);
  if (!me) return toast('Bananas go to your Kick account. Send /connect here first, then tap again.', true);
  if (cq.from.id === p.by_tg || me.kick_id === p.by_kick) return toast('This one is yours, so you can\'t join it.');
  // one entry per Kick account, and never after the time is up
  const [r] = await env.DB.batch([
    db(env, 'INSERT OR IGNORE INTO bn_joins (pot_id, kick_id, tg_id, name, who) SELECT id, ?, ?, ?, ? FROM bn_pots WHERE id=? AND done=0', me.kick_id, cq.from.id, gwWho(cq.from), bnName(cq.from), id),
    db(env, 'UPDATE bn_pots SET n=(SELECT COUNT(*) FROM bn_joins WHERE pot_id=?) WHERE id=?', id, id),
  ]);
  if (!r.meta.changes) return toast("You're already in ✅");
  await toast(p.kind === 'rain' ? "You're in! 🍌" : "You're in! 🍌 Good luck");
  const wait = await bnPotRefresh(env, id, now);
  if (wait && ctx) ctx.waitUntil(new Promise((ok) => setTimeout(ok, wait)).then(() => bnPotRefresh(env, id)).catch(() => {}));
}

// show the current count on the post, at most every 3 seconds; returns how long to wait if it's too soon
async function bnPotRefresh(env, id, now = Date.now()) {
  const claim = await db(env, 'UPDATE bn_pots SET edited_at=?, shown=n WHERE id=? AND done=0 AND n<>shown AND edited_at<=?', now, id, now - BN_JOIN_GAP_MS).run();
  const p = await db(env, 'SELECT * FROM bn_pots WHERE id=?', id).first();
  if (!claim.meta.changes) return p && !p.done && p.n !== p.shown ? Math.max(200, p.edited_at + BN_JOIN_GAP_MS - now + 100) : 0;
  await tg(env, 'editMessageText', { chat_id: p.chat_id, message_id: p.msg_id, parse_mode: 'HTML', text: bnPotText(p), reply_markup: bnPotKeys(p) });
  return 0;
}

async function bnPotEnd(env, id, early) {
  const p = await db(env, 'SELECT * FROM bn_pots WHERE id=?', id).first();
  if (!p || p.done || (!early && p.ends_at > Date.now() + 500)) return;
  // close it to new entries first, then read who is in
  await db(env, 'UPDATE bn_pots SET done=2 WHERE id=? AND done=0', id).run();
  const { results: all } = await db(env, 'SELECT kick_id, tg_id, name, who FROM bn_joins WHERE pot_id=?', id).all();
  await bnPotPay(env, p, all);
  return bnPotShow(env, id);
}
// done: 0 = running, 2 = closed but not paid yet, 1 = paid. Paying and marking it paid happen together, so it's once or not at all.
async function bnPotPay(env, p, all) {
  const k = Math.min(all.length, p.amt, p.kind === 'rain' ? all.length : p.winners), picked = gwPick(all, k); // random order, so any spare 0.001 is random too
  const base = k ? Math.floor(p.amt / k) : 0, spare = k ? p.amt - base * k : 0;
  const won = picked.map((e, i) => ({ ...e, amt: base + (i < spare ? 1 : 0) }));
  const pay = won.length ? won : [{ kick_id: p.by_kick, tg_id: p.by_tg, who: p.who, amt: p.amt }];
  const why = !won.length ? 'Returned, nobody joined' : p.kind === 'rain' ? 'Caught a rain from ' + p.who : 'Won a giveaway from ' + p.who;
  const token = connectToken();
  await env.DB.batch([
    db(env, 'UPDATE bn_pots SET done=1, paid=?, n=?, result=? WHERE id=? AND done=2', token, all.length, JSON.stringify(won.map((w) => ({ name: w.name, amt: w.amt }))), p.id),
    db(env, `INSERT OR IGNORE INTO bananas (ref, tg_id, kick_id, amt, why, at, who)
      SELECT ? || ':' || j.key, json_extract(j.value, '$.tg_id'), json_extract(j.value, '$.kick_id'), json_extract(j.value, '$.amt'), ?, ?, json_extract(j.value, '$.who')
      FROM json_each(?) j WHERE EXISTS (SELECT 1 FROM bn_pots WHERE id=? AND paid=?)`, p.ref, why, Date.now(), JSON.stringify(pay), p.id, token),
  ]);
}
async function bnPotShow(env, id) {
  const p = await db(env, 'SELECT * FROM bn_pots WHERE id=?', id).first();
  if (!p || p.done !== 1 || p.posted) return;
  if (p.msg_id) {
    const r = await tg(env, 'editMessageText', { chat_id: p.chat_id, message_id: p.msg_id, parse_mode: 'HTML', text: bnPotText(p), reply_markup: bnPotKeys(p) });
    if (!r.ok && r.error_code === 429) return; // Telegram is busy: the next check tries again
  }
  await db(env, 'UPDATE bn_pots SET posted=1 WHERE id=?', id).run();
}
// from the scheduled checks, like gwTick; also finishes any that got cut off halfway
async function bnPotTick(env, windowMs) {
  const now = Date.now(), later = [];
  const { results } = await db(env, 'SELECT * FROM bn_pots WHERE posted=0 AND (done<>0 OR ends_at <= ? OR n <> shown)', now + windowMs).all();
  for (const p of results) {
    if (p.done === 1) await bnPotShow(env, p.id);
    else if (p.done === 2) { if (p.ends_at < now - 15000) { await bnPotPay(env, p, (await db(env, 'SELECT kick_id, tg_id, name, who FROM bn_joins WHERE pot_id=?', p.id).all()).results); await bnPotShow(env, p.id); } }
    else if (p.ends_at <= now) await bnPotEnd(env, p.id);
    else {
      if (p.ends_at <= now + windowMs) later.push(new Promise((r) => setTimeout(r, p.ends_at - now)).then(() => bnPotEnd(env, p.id)));
      if (p.n !== p.shown) await bnPotRefresh(env, p.id, now);
    }
  }
  return later;
}

async function bnText(env, u) {
  const c = await db(env, 'SELECT kick_id, kick_name FROM connects WHERE tg_id=? AND done=1 ORDER BY created DESC LIMIT 1', u.id).first();
  const r = c ? await db(env, 'SELECT SUM(amt) AS n FROM bananas WHERE kick_id=?', c.kick_id).first()
    : await db(env, 'SELECT SUM(amt) AS n FROM bananas WHERE tg_id=? AND kick_id IS NULL', u.id).first();
  const n = (r && r.n) || 0;
  if (c) return `🍌 <b>${esc(c.kick_name)}</b> has <b>${bnFmt(n)} bananas</b>.`;
  return (n ? `🍌 You have <b>${bnFmt(n)} bananas</b> waiting.` : '🍌 You have no bananas yet.') + ' Send /connect to connect your Kick account' + (n ? ' and collect them.' : ', so you can receive them.');
}

/* ---------------- /connect: link a Kick and a Telegram account ---------------- */
// "/connect" sends a button that opens the connect page (a Mini App) with a one-time token.
// Telegram: proven by Telegram's signed Mini App data (no permission prompt; it only tells us who opened it).
// Kick: the Kick bot signs them in with only the user:read scope and fills in the Kick name on the same row.
// Continue (once both are proven) saves the pair to the mod tools user database and closes the page.
const CONNECT_TTL_MS = 30 * 60 * 1000;
const CONNECT_REPLY_MS = 10 * 1000; // the "connected" note in the group goes away after this

function connectToken() {
  const abc = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';
  return Array.from(crypto.getRandomValues(new Uint8Array(32)), (x) => abc[x % abc.length]).join('');
}

// /connect in a group: the page only opens in a private chat, so reply with a button to it. The button carries
// a token tied to whoever sent /connect, so their reply changes to "connected" when they finish (see connectApi).
// someone who already finished /connect: their latest connection, else null
const connectedAs = (env, tgId) => db(env, 'SELECT kick_name, tg_name FROM connects WHERE tg_id=? AND done=1 ORDER BY created DESC LIMIT 1', tgId).first();
const alreadyText = (c, who) => `✅ ${who} already connected: Kick <b>${esc(c.kick_name)}</b>, Telegram <b>${esc(c.tg_name)}</b>.`;

async function connectInGroup(env, msg, ctx) {
  const bot = await kvGet(env, 'bot_username');
  if (!bot || !msg.from || msg.sender_chat) return;
  const token = connectToken(), now = Date.now();
  await tg(env, 'deleteMessage', { chat_id: msg.chat.id, message_id: msg.message_id }); // the command goes away right away (needs Delete messages)
  const done = await connectedAs(env, msg.from.id);
  if (done) { // just say so, and tidy that away too after 10 seconds
    const r = await tg(env, 'sendMessage', { chat_id: msg.chat.id, ...(msg.message_thread_id && msg.is_topic_message ? { message_thread_id: msg.message_thread_id } : {}),
      parse_mode: 'HTML', text: alreadyText(done, gwWho(msg.from) + ' is') });
    if (r.ok && ctx) ctx.waitUntil(new Promise((ok) => setTimeout(ok, CONNECT_REPLY_MS)).then(() => tg(env, 'deleteMessage', { chat_id: msg.chat.id, message_id: r.result.message_id })).catch(() => {}));
    return;
  }
  await db(env, 'INSERT INTO connects (token, tg_id, created, g_chat) VALUES (?,?,?,?)', token, msg.from.id, now, msg.chat.id).run();
  const sent = await tg(env, 'sendMessage', { chat_id: msg.chat.id, ...(msg.message_thread_id && msg.is_topic_message ? { message_thread_id: msg.message_thread_id } : {}),
    parse_mode: 'HTML', text: `🔗 ${gwWho(msg.from)}, connecting your accounts happens in a private chat with me.`,
    reply_markup: { inline_keyboard: [[{ text: '🔗 Connect in private', url: `https://t.me/${bot}?start=g${token}` }]] } });
  if (sent.ok) await db(env, 'UPDATE connects SET g_msg=? WHERE token=?', sent.result.message_id, token).run();
}

async function connectStart(env, msg, fromGroup) {
  const app = await kvGet(env, 'app_url');
  await tg(env, 'deleteMessage', { chat_id: msg.chat.id, message_id: msg.message_id }); // tidy: the /connect (or /start) message goes away
  const done = await connectedAs(env, msg.from.id);
  if (done) return reply(env, msg.from.id, alreadyText(done, "You're"));
  if (!app) return reply(env, msg.from.id, "Connecting isn't set up yet.");
  let token = connectToken();
  const now = Date.now();
  await db(env, 'DELETE FROM connects WHERE done=0 AND created < ?', now - 86400000).run(); // tidy up old unfinished ones
  // from someone's group reply: carry on with that one if it's theirs (anyone else just gets their own)
  const g = fromGroup && await db(env, 'SELECT token, tg_id, created, done FROM connects WHERE token=?', fromGroup).first();
  if (g && g.tg_id === msg.from.id && !g.done && now - g.created < CONNECT_TTL_MS) token = g.token;
  else await db(env, 'INSERT INTO connects (token, tg_id, created) VALUES (?,?,?)', token, msg.from.id, now).run();
  return tg(env, 'sendMessage', { chat_id: msg.from.id, parse_mode: 'HTML',
    text: '🔗 <b>Connect your accounts</b>\n\nTap below and connect your Kick and Telegram accounts. ToolBot only gets your usernames.\n\nThis button works for 30 minutes.',
    reply_markup: { inline_keyboard: [[{ text: '🔗 Connect', web_app: { url: app.replace(/\/app$/, '/connect') + '?t=' + token } }]] } });
}

const dbName = (v) => String(v == null ? '' : v).trim().replace(/^@/, '').replace(/[^\w.\-#]/g, '').slice(0, 40);

async function connectApi(req, env, ctx) {
  await ensureSchema(env);
  const J = (data, status = 200) => Response.json(data, { status });
  const b = await req.json().catch(() => ({}));
  const user = await verifyInitData(env, b.initData);
  if (!user || !user.id) return J({ error: 'Open this from @LiveToolBot in Telegram: send it /connect.' }, 401);
  const row = await db(env, 'SELECT * FROM connects WHERE token=?', String(b.t || '').slice(0, 80)).first();
  if (!row || row.tg_id !== user.id) return J({ error: "This link isn't yours. Send /connect to get your own." }, 403);
  const state = (r) => ({ tg: r.tg_ok ? r.tg_name : null, kick: r.kick_name || null, done: !!r.done,
    kickUrl: (env.KICK_BOT_URL || '') + '/connectkick?t=' + r.token });
  if (row.done) return J(state(row));
  if (Date.now() - row.created > CONNECT_TTL_MS) return J({ error: 'This link expired. Send /connect again.' }, 410);

  if (b.op === 'tg') {
    const full = [user.first_name, user.last_name].filter(Boolean).join(' ');
    row.tg_ok = 1; row.tg_name = user.username ? '@' + user.username : full || String(user.id);
    row.tg_user = dbName(user.username) || String(user.id); // what goes in the database: the @username, or the id if they have none
    await db(env, 'UPDATE connects SET tg_ok=1, tg_name=?, tg_user=? WHERE token=?', row.tg_name, row.tg_user, row.token).run();
  } else if (b.op === 'finish') {
    if (!row.tg_ok || !row.kick_name) return J({ error: 'Connect both first.' }, 400);
    if (!env.BOTSTORE) return J({ error: "The database isn't connected." }, 500);
    const claim = await db(env, 'UPDATE connects SET done=1 WHERE token=? AND done=0', row.token).run();
    if (claim.meta.changes) {
      const nanas = row.kick_id ? await bnCollect(env, row.tg_id, row.kick_id) : 0;
      const list = (await env.BOTSTORE.get('moddb', 'json')) || [];
      const kick = dbName(row.kick_name), tgu = row.tg_user, low = (x) => String(x || '').toLowerCase();
      const e = list.find((x) => low(x.kick) === low(kick)) || list.find((x) => low(x.telegram) === low(tgu));
      if (e) Object.assign(e, { kick, telegram: tgu, eby: 'Verified with /connect', eat: Date.now(), verified: Date.now() });
      else list.push({ id: connectToken().slice(0, 9), kick, telegram: tgu, discord: '', stake: '', by: 'Verified with /connect', at: Date.now(), verified: Date.now() });
      await env.BOTSTORE.put('moddb', JSON.stringify(list));
      await tg(env, 'sendMessage', { chat_id: row.tg_id, parse_mode: 'HTML',
        text: `✅ <b>Connected</b>\n\nKick: <b>${esc(row.kick_name)}</b>\nTelegram: <b>${esc(row.tg_name)}</b>` + (nanas ? `\n\n🍌 You collected <b>${bnFmt(nanas)} bananas</b>.` : '') });
      if (row.g_chat && row.g_msg) { // the reply in the group: show it worked, then tidy up after 10 seconds
        await tg(env, 'editMessageText', { chat_id: row.g_chat, message_id: row.g_msg, parse_mode: 'HTML',
          text: `✅ <b>${esc(row.tg_name)}</b> is connected to Kick account <b>${esc(row.kick_name)}</b>.`, reply_markup: { inline_keyboard: [] } });
        const tidy = new Promise((r) => setTimeout(r, CONNECT_REPLY_MS))
          .then(() => tg(env, 'deleteMessages', { chat_id: row.g_chat, message_ids: [row.g_msg, row.g_cmd].filter(Boolean) })).catch(() => {});
        if (ctx) ctx.waitUntil(tidy);
      }
    }
    row.done = 1;
  }
  return J(state(row));
}

/* ---------------- /execute: "/execute @name" or reply to someone with /execute (hidden: not in the command menu) ---------------- */
async function executeCmd(env, msg) {
  const where = msg.message_thread_id && msg.is_topic_message ? { message_thread_id: msg.message_thread_id } : {};
  const text = msg.text || '';
  let who = '';
  // a tagged person: @username, or a person without a username picked from the list (text_mention)
  for (const e of msg.entities || []) {
    if (e.type === 'text_mention' && e.user) { who = gwWho(e.user); break; }
    if (e.type === 'mention') { who = esc(text.substr(e.offset, e.length)); break; }
  }
  // else the person whose message this replies to (not the "topic created" message topics reply to by default)
  const r = msg.reply_to_message;
  if (!who && r && !r.forum_topic_created && (r.from || r.sender_chat)) who = r.from && !(r.sender_chat) ? gwWho(r.from) : esc(r.sender_chat.title || 'them');
  if (!who) {
    return tg(env, 'sendMessage', { chat_id: msg.chat.id, ...where, parse_mode: 'HTML', text: 'Tag someone or reply to their message: <code>/execute @name</code>',
      reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } });
  }
  return tg(env, 'sendMessage', { chat_id: msg.chat.id, ...where, parse_mode: 'HTML', text: `${who} has been executed!`,
    ...(r && !r.forum_topic_created ? { reply_parameters: { message_id: r.message_id, allow_sending_without_reply: true } } : {}) });
}

/* ---------------- Group giveaways: /tbgw <winners> <time> ---------------- */
// "/tbgw 5 10m" posts a giveaway with a Join button that shows how many joined. When the time is up, ToolBot
// picks the winners at random, edits the post to show them and pins it for a moment. Works in groups and channels.
// "/tbgw clear" (owner only) removes the ended posts; every giveaway stays in the log on the owner's site dashboard. Times: 30s, 10m, 2h, 1h30m.
const GW_MIN_SECS = 10, GW_MAX_SECS = 24 * 3600, GW_MAX_WINNERS = 100;
const GW_PIN_MS = 5 * 1000; // an ended giveaway (showing the winners) stays pinned for 5 seconds
const GW_EDIT_GAP_MS = 3000; // Telegram limits edits, so the count on the post is refreshed at most every 3 seconds

function gwParseTime(t) {
  const m = /^(?:(\d+)h)?(?:(\d+)m)?(?:(\d+)s)?$/i.exec(String(t || '').replace(/(hours?|hrs?)$/i, 'h').replace(/(minutes?|mins?)$/i, 'm').replace(/(seconds?|secs?)$/i, 's'));
  if (!m || !(m[1] || m[2] || m[3])) return 0;
  return (Number(m[1] || 0) * 3600) + (Number(m[2] || 0) * 60) + Number(m[3] || 0);
}
function gwDur(secs) {
  const h = Math.floor(secs / 3600), m = Math.floor(secs / 60) % 60, x = secs % 60;
  return [h && h + (h === 1 ? ' hour' : ' hours'), m && m + ' min', x && x + ' sec'].filter(Boolean).join(' ');
}
function gwWho(u) { // a name that tags the person: @username, or a link to them if they have none
  return u.username ? '@' + esc(u.username) : `<a href="tg://user?id=${u.id}">${esc([u.first_name, u.last_name].filter(Boolean).join(' ') || 'someone')}</a>`;
}
function gwText(g) {
  const w = g.winners === 1 ? '1 winner' : g.winners + ' winners';
  if (!g.done) {
    return `🎁 <b>Giveaway!</b>\n\n🏆 ${w}\n⏰ Runs for ${gwDur(g.secs)}\n👥 <b>${g.n}</b> joined\n\nPress <b>Join</b> to enter. Started by ${g.by_name}.`;
  }
  const res = JSON.parse(g.result || '[]');
  if (!res.length) return `🎁 <b>Giveaway ended</b>\n\n🏆 ${w}\n👥 Nobody joined, so there are no winners.`;
  return `🎁 <b>Giveaway ended</b>\n\n🏆 ${res.length === 1 ? 'Winner' : 'Winners'}:\n${res.map((r, i) => `${i + 1}. ${r}`).join('\n')}\n\n👥 ${g.n} joined. Started by ${g.by_name}.`;
}
const gwKeyboard = (g) => ({ inline_keyboard: [[{ text: `🎉 Join (${g.n})`, callback_data: 'gwj:' + g.id }]] });

async function gwIsAdmin(env, msg) {
  if (msg.sender_chat && msg.sender_chat.id === msg.chat.id) return true; // an anonymous group admin, or a channel post
  if (!msg.from) return false;
  if (await isAllowed(env, msg.from.id)) return true; // the bot's owner and approved users
  const r = await tg(env, 'getChatMember', { chat_id: msg.chat.id, user_id: msg.from.id });
  return r.ok && ['creator', 'administrator'].includes(r.result.status);
}

async function gwStart(env, msg, ctx) {
  const chatId = msg.chat.id, where = msg.is_topic_message && msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {};
  const say = (text) => tg(env, 'sendMessage', { chat_id: chatId, ...where, parse_mode: 'HTML', text, reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } });
  const args = (msg.text || '').trim().split(/\s+/).slice(1);
  if ((args[0] || '').toLowerCase() === 'clear') return gwClear(env, msg, ctx);
  if (!(await gwIsAdmin(env, msg))) return say('Only group admins can start a giveaway.');
  const winners = Number(args.find((a) => /^\d+$/.test(a)));
  const secs = gwParseTime(args.find((a) => !/^\d+$/.test(a)));
  if (!winners || !secs) {
    return say('Start a giveaway like this: <code>/tbgw 5 10m</code>\n5 = how many winners, 10m = how long it runs.\nTime can be seconds, minutes or hours: <code>30s</code>, <code>10m</code>, <code>2h</code>, <code>1h30m</code>.');
  }
  if (winners > GW_MAX_WINNERS) return say(`That's too many winners. The most is ${GW_MAX_WINNERS}.`);
  if (secs < GW_MIN_SECS || secs > GW_MAX_SECS) return say('The time has to be between 10 seconds and 24 hours.');

  const now = Date.now();
  const byName = msg.sender_chat && msg.sender_chat.id === chatId ? esc(msg.sender_chat.title || 'the admins') : gwWho(msg.from);
  const ins = await db(env, 'INSERT INTO gws (chat_id, thread_id, winners, ends_at, secs, by_id, by_name, edited_at, started_at, chat_title, chat_type) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    chatId, where.message_thread_id || null, winners, now + secs * 1000, secs, msg.from ? msg.from.id : null, byName, 0,
    now, msg.chat.title || msg.chat.username || String(chatId), msg.chat.type || null).run();
  const g = { id: ins.meta.last_row_id, winners, secs, n: 0, done: 0, by_name: byName };
  const sent = await tg(env, 'sendMessage', { chat_id: chatId, ...where, parse_mode: 'HTML', text: gwText(g), reply_markup: gwKeyboard(g) });
  if (!sent.ok) { await db(env, 'DELETE FROM gws WHERE id=?', g.id).run(); return; }
  await db(env, 'UPDATE gws SET msg_id=? WHERE id=?', sent.result.message_id, g.id).run();
  await tg(env, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id }); // tidy up the command if allowed
  // short giveaways may end before the next scheduled check, so end those right from here
  if (ctx && secs <= 25) ctx.waitUntil(new Promise((r) => setTimeout(r, secs * 1000)).then(() => gwEnd(env, g.id)).catch((e) => console.error('giveaway end', e)));
}

// "/tbgw clear": the bot's owner removes the ended giveaway posts in this chat (running ones stay).
// The giveaways stay in the log on the owner's dashboard. Telegram may refuse posts older than 48 hours.
async function gwClear(env, msg, ctx) {
  const chatId = msg.chat.id, where = msg.message_thread_id && msg.is_topic_message ? { message_thread_id: msg.message_thread_id } : {};
  const owner = await ownerId(env);
  const tidyLater = (r) => { // the bot's answer disappears again after a few seconds
    if (r && r.ok && ctx) ctx.waitUntil(new Promise((ok) => setTimeout(ok, 5000)).then(() => tg(env, 'deleteMessage', { chat_id: chatId, message_id: r.result.message_id })).catch(() => {}));
  };
  await tg(env, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id });
  if (!owner || !msg.from || msg.from.id !== owner) {
    return tidyLater(await tg(env, 'sendMessage', { chat_id: chatId, ...where, text: 'Only the owner of ToolBot can clear giveaways.' }));
  }
  const { results } = await db(env, 'SELECT id, msg_id FROM gws WHERE chat_id=? AND done=1 AND msg_id IS NOT NULL AND cleared_at IS NULL', chatId).all();
  const ids = results.map((g) => g.msg_id);
  for (let i = 0; i < ids.length; i += 100) await tg(env, 'deleteMessages', { chat_id: chatId, message_ids: ids.slice(i, i + 100) });
  if (results.length) {
    await db(env, 'UPDATE gws SET cleared_at=?, unpin_at=NULL WHERE chat_id=? AND done=1 AND msg_id IS NOT NULL AND cleared_at IS NULL AND id<=?',
      Date.now(), chatId, Math.max(...results.map((g) => g.id))).run();
  }
  tidyLater(await tg(env, 'sendMessage', { chat_id: chatId, ...where,
    text: results.length ? `🧹 Cleared ${results.length} giveaway ${results.length === 1 ? 'post' : 'posts'}.` : 'No giveaway posts to clear.' }));
}

async function gwJoin(env, cq, ctx) {
  const id = Number(String(cq.data).slice(4)), now = Date.now();
  const toast = (text) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text });
  const g = await db(env, 'SELECT * FROM gws WHERE id=?', id).first();
  if (!g) return toast('This giveaway is gone.');
  if (g.done || g.ends_at <= now) return toast('This giveaway has ended.');
  const u = cq.from, name = gwWho(u);
  const r = await db(env, 'INSERT OR IGNORE INTO gw_entries (gw_id, user_id, name, at) VALUES (?,?,?,?)', id, u.id, name, now).run();
  if (!r.meta.changes) return toast("You're already in ✅");
  await db(env, 'UPDATE gws SET n=n+1 WHERE id=?', id).run();
  await toast("You're in! 🎉 Good luck");
  const wait = await gwRefresh(env, id, now);
  // edited a moment ago: refresh once the 3 seconds are up (whichever press gets there first does it)
  if (wait && ctx) ctx.waitUntil(new Promise((r) => setTimeout(r, wait)).then(() => gwRefresh(env, id)).catch(() => {}));
}

// Show the current count on the post, unless it was edited less than 3 seconds ago.
// Returns how many ms to wait before trying again in that case, else 0.
async function gwRefresh(env, id, now = Date.now()) {
  const claim = await db(env, 'UPDATE gws SET edited_at=? WHERE id=? AND done=0 AND n<>shown AND edited_at<=?', now, id, now - GW_EDIT_GAP_MS).run();
  if (!claim.meta.changes) {
    const g = await db(env, 'SELECT edited_at, n, shown, done FROM gws WHERE id=?', id).first();
    return g && !g.done && g.n !== g.shown ? Math.max(200, g.edited_at + GW_EDIT_GAP_MS - now + 100) : 0;
  }
  const g = await db(env, 'SELECT * FROM gws WHERE id=?', id).first();
  const r = await tg(env, 'editMessageText', { chat_id: g.chat_id, message_id: g.msg_id, parse_mode: 'HTML', text: gwText(g), reply_markup: gwKeyboard(g) });
  if (r.ok || /not modified/i.test(r.description || '')) await db(env, 'UPDATE gws SET shown=? WHERE id=?', g.n, id).run();
  return 0;
}

// Fair pick of k entries: Fisher-Yates with crypto random numbers (rejection sampling, so no number is favoured).
function gwPick(list, k) {
  const a = list.slice(), rnd = (n) => { const lim = Math.floor(0x100000000 / n) * n; const b = new Uint32Array(1); do crypto.getRandomValues(b); while (b[0] >= lim); return b[0] % n; };
  for (let i = a.length - 1; i > 0; i--) { const j = rnd(i + 1); [a[i], a[j]] = [a[j], a[i]]; }
  return a.slice(0, k);
}

async function gwEnd(env, id) {
  const claim = await db(env, 'UPDATE gws SET done=1 WHERE id=? AND done=0', id).run();
  if (!claim.meta.changes) return; // already ended
  const { results: entries } = await db(env, 'SELECT user_id, name FROM gw_entries WHERE gw_id=?', id).all();
  const g = await db(env, 'SELECT * FROM gws WHERE id=?', id).first();
  const won = gwPick(entries, g.winners).map((e) => e.name);
  g.result = JSON.stringify(won); g.n = entries.length;
  await db(env, 'UPDATE gws SET result=?, n=?, shown=? WHERE id=?', g.result, g.n, g.n, id).run();
  await tg(env, 'editMessageText', { chat_id: g.chat_id, message_id: g.msg_id, parse_mode: 'HTML', text: gwText(g), reply_markup: { inline_keyboard: [] } });
  // pin the post with the winners for a few seconds (quietly; needs the "Pin messages" admin right).
  // gwEnd always runs inside a request that waits for it, so unpin right here; unpin_at is the backup
  // for the scheduled checks in case that wait gets cut short.
  const pin = await tg(env, 'pinChatMessage', { chat_id: g.chat_id, message_id: g.msg_id, disable_notification: true });
  if (!pin.ok) return;
  await db(env, 'UPDATE gws SET unpin_at=? WHERE id=?', Date.now() + GW_PIN_MS, id).run();
  await new Promise((r) => setTimeout(r, GW_PIN_MS));
  const un = await db(env, 'UPDATE gws SET unpin_at=NULL WHERE id=? AND unpin_at IS NOT NULL', id).run();
  if (un.meta.changes) await tg(env, 'unpinChatMessage', { chat_id: g.chat_id, message_id: g.msg_id });
}

// From the scheduled checks: end giveaways that are due, set exact timers for ones ending within the next
// windowMs, and bring post counts up to date. Returns the timers so the caller can wait for them.
async function gwTick(env, windowMs) {
  const now = Date.now();
  const { results: unpin } = await db(env, 'SELECT id, chat_id, msg_id FROM gws WHERE unpin_at IS NOT NULL AND unpin_at <= ?', now).all();
  for (const g of unpin) {
    const un = await db(env, 'UPDATE gws SET unpin_at=NULL WHERE id=? AND unpin_at IS NOT NULL', g.id).run();
    if (un.meta.changes) await tg(env, 'unpinChatMessage', { chat_id: g.chat_id, message_id: g.msg_id });
  }
  const { results } = await db(env, 'SELECT id, ends_at, n, shown FROM gws WHERE done=0 AND (ends_at <= ? OR n <> shown)', now + windowMs).all();
  const later = [];
  for (const g of results) {
    if (g.ends_at <= now) await gwEnd(env, g.id);
    else if (g.ends_at <= now + windowMs) later.push(new Promise((r) => setTimeout(r, g.ends_at - now)).then(() => gwEnd(env, g.id)));
    if (g.ends_at > now && g.n !== g.shown) await gwRefresh(env, g.id, now);
  }
  return later;
}

/* ---------------- Updates ---------------- */

async function handleUpdate(u, env, ctx) {
  await ensureSchema(env);
  if (u.my_chat_member) { await clMembership(env, u.my_chat_member).catch((e) => console.error('chat log', e)); return onMembership(u.my_chat_member, env); }
  const seenChat = (u.message || u.channel_post || {}).chat;
  if (seenChat && seenChat.type !== 'private') clSeen(env, seenChat, ctx);
  // giveaway Join buttons work for everyone in the group, not only people with access to the bot
  if (u.callback_query && String(u.callback_query.data || '').startsWith('gwj:')) return gwJoin(env, u.callback_query, ctx);
  if (u.callback_query && String(u.callback_query.data || '').startsWith('bnj:')) return bnPotJoin(env, u.callback_query, ctx);
  // group tools buttons (remove warning, rules) work for group admins and members, not only people with access
  if (u.callback_query && /^gt[wr]/.test(String(u.callback_query.data || ''))) return gtCallback(env, u.callback_query);
  if (u.callback_query) return onCallback(u.callback_query, env);
  if (u.message) return onMessage(u.message, env, ctx);
  if (u.channel_post) return onChannelPost(u.channel_post, env, ctx);
}

// Posts in channels the bot is in: only /tbgw (anyone who can post in a channel is one of its admins)
async function onChannelPost(msg, env, ctx) {
  const cmd = (msg.text || '').trim().split(/\s+/)[0].toLowerCase();
  if (cmd === '/tbgw' || cmd.startsWith('/tbgw@')) return gwStart(env, msg, ctx);
  if (cmd === '/raffle' || cmd.startsWith('/raffle@')) return rafStart(env, msg, ctx);
}

/* ---------------- Access control ---------------- */

async function ownerId(env) {
  const v = await kvGet(env, 'owner');
  return v ? Number(v) : null;
}

async function isAllowed(env, userId) {
  if (userId === (await ownerId(env))) return true;
  return !!(await db(env, 'SELECT 1 AS x FROM users WHERE user_id=?', userId).first());
}

function displayName(u) {
  return u.username ? '@' + u.username : [u.first_name, u.last_name].filter(Boolean).join(' ') || String(u.id);
}

function newCode() {
  const abc = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const b = crypto.getRandomValues(new Uint8Array(10));
  return Array.from(b, (x) => abc[x % abc.length]).join('');
}

// Try an access code (or the owner secret). Returns 'owner', 'ok' or 'invalid'.
async function redeemCode(env, user, rawCode) {
  const code = String(rawCode || '').trim();
  if (!code) return 'invalid';
  if (!(await ownerId(env)) && code === env.WEBHOOK_SECRET) {
    await kvSet(env, 'owner', String(user.id));
    if (user.username) await kvSet(env, 'owner_username', user.username);
    return 'owner';
  }
  const row = await db(env, 'SELECT * FROM codes WHERE code=? AND used_by IS NULL', code.toUpperCase()).first();
  if (!row) return 'invalid';
  const name = displayName(user);
  await env.DB.batch([
    db(env, 'UPDATE codes SET used_by=? WHERE code=?', user.id, row.code),
    db(env, 'INSERT OR REPLACE INTO users (user_id,name,code,added_at) VALUES (?,?,?,?)', user.id, name, row.code, Date.now()),
  ]);
  const owner = await ownerId(env);
  if (owner) await reply(env, owner, `✅ ${esc(name)} joined with code <code>${row.code}</code>.`);
  return 'ok';
}

// Messages from people who don't have access yet
async function handleLocked(env, msg) {
  const userId = msg.from.id;
  const code = msg.text.trim().replace(/^\/start\s*/, '').trim();
  if (!code) return show(env, userId, await lockedScreen(env));
  const result = await redeemCode(env, msg.from, code);
  if (result === 'invalid') return show(env, userId, await lockedScreen(env, "❌ That code isn't valid or was already used."));
  await reply(env, userId, result === 'owner'
    ? '👑 You are now the owner. Use the <b>👑 Access</b> button to make codes for other people.'
    : '✅ Access granted!');
  return show(env, userId, await mainScreen(env, userId));
}

async function lockedScreen(env, note = '') {
  const uname = await kvGet(env, 'owner_username');
  const kb = [];
  const app = await appButton(env);
  if (app) kb.push([app]);
  if (uname) kb.push([{ text: '💬 Message the owner', url: `https://t.me/${uname}` }]);
  kb.push([{ text: '🙋 Request access', callback_data: 'req' }]);
  return {
    text: (note ? note + '\n\n' : '') +
      '🔒 <b>This bot is private.</b>\n\nIf you have an access code, send it here. ' +
      'To get one, contact the owner or tap <b>Request access</b>.',
    kb,
  };
}

// A person without access tapped "Request access"
async function onAccessRequest(env, cq) {
  return requestAccess(env, cq.from);
}

async function requestAccess(env, u) {
  const owner = await ownerId(env);
  if (!owner) return 'The bot has no owner yet.';
  const key = 'req:' + u.id;
  const prev = await kvGet(env, key);
  if (prev && Date.now() - JSON.parse(prev).at < 3600000) return 'Already requested. The owner will get back to you.';
  const name = displayName(u);
  await kvSet(env, key, JSON.stringify({ at: Date.now(), name }));
  await tg(env, 'sendMessage', {
    chat_id: owner,
    text: `🙋 <b>${esc(name)}</b> is asking for access to the bot.` + (u.username ? '' : `\n(user ID ${u.id})`),
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: [[
      { text: '✅ Give access', callback_data: 'ok:' + u.id },
      { text: '✖️ Ignore', callback_data: 'no:' + u.id },
    ]] },
  });
  return 'Request sent to the owner ✅';
}

// Owner approves (ok=true) or ignores an access request. Returns the person's name.
async function decideRequest(env, uid, ok) {
  const req = await kvGet(env, 'req:' + uid);
  const name = req ? JSON.parse(req).name : String(uid);
  await db(env, 'DELETE FROM kv WHERE k=?', 'req:' + uid).run();
  if (ok) {
    await db(env, 'INSERT OR REPLACE INTO users (user_id,name,code,added_at) VALUES (?,?,?,?)', uid, name, 'request', Date.now()).run();
    await reply(env, uid, '✅ The owner gave you access!');
    await show(env, uid, await mainScreen(env, uid));
  }
  return name;
}

async function createCode(env) {
  const code = newCode();
  await db(env, 'INSERT INTO codes (code,created_at) VALUES (?,?)', code, Date.now()).run();
  return code;
}

// Remove a person: leave the chats they added and delete their setup. Returns their name.
async function removeUser(env, uid) {
  const u = await db(env, 'SELECT * FROM users WHERE user_id=?', uid).first();
  const { results: ch } = await db(env, 'SELECT chat_id FROM chats WHERE added_by=?', uid).all();
  for (const c of ch) await tg(env, 'leaveChat', { chat_id: c.chat_id });
  await env.DB.batch([
    db(env, 'DELETE FROM subs WHERE chat_id IN (SELECT chat_id FROM chats WHERE added_by=?)', uid),
    db(env, 'DELETE FROM chats WHERE added_by=?', uid),
    db(env, 'DELETE FROM users WHERE user_id=?', uid),
    db(env, 'DELETE FROM pending WHERE user_id=?', uid),
  ]);
  await cleanupStreamers(env);
  return u ? u.name : String(uid);
}

async function codeNote(env, code) {
  const bot = await kvGet(env, 'bot_username');
  return `🔑 New code: <code>${code}</code>\n` +
    (bot ? `Or send them this link, which enters the code for them:\n<code>https://t.me/${bot}?start=${code}</code>` : '');
}

async function accessScreen(env, note = '') {
  const { results: users } = await db(env, 'SELECT * FROM users ORDER BY added_at').all();
  const { results: codes } = await db(env, 'SELECT code FROM codes WHERE used_by IS NULL ORDER BY created_at').all();
  return {
    text: (note ? note + '\n\n' : '') +
      `<b>👑 Access</b>\nPeople with access: ${users.length}\nUnused codes: ${codes.length}\n\n` +
      'Each code works once. Tap ❌ to remove a person (I also leave the groups they added) or delete an unused code.',
    kb: [
      [{ text: '🔑 New code', callback_data: 'nc' }],
      ...users.map((u) => [{ text: '❌ ' + u.name, callback_data: 'ux:' + u.user_id }]),
      ...codes.map((c) => [{ text: '❌ code ' + c.code, callback_data: 'cx:' + c.code }]),
      [{ text: '« Back', callback_data: 'm' }],
    ],
  };
}

/* ---------------- Chat log: every group and channel ToolBot is added to ---------------- */
const clName = (u) => (u ? [u.first_name, u.last_name].filter(Boolean).join(' ') + (u.username ? ' (@' + u.username + ')' : '') : '');
async function clMembers(env, id) { const r = await tg(env, 'getChatMemberCount', { chat_id: id }); return r.ok && typeof r.result === 'number' ? r.result : null; }
// added, removed, made admin, admin taken away: one row per chat (kept after it leaves) plus an event line
async function clMembership(env, m) {
  const c = m.chat; if (c.type === 'private') return;
  const st = m.new_chat_member.status, old = m.old_chat_member.status, now = Date.now(), inNow = st === 'member' || st === 'administrator';
  const wasIn = old === 'member' || old === 'administrator' || old === 'restricted';
  const event = inNow && !wasIn ? 'added' : !inNow && wasIn ? (st === 'kicked' ? 'removed' : 'left') : st === 'administrator' && old !== 'administrator' ? 'made admin' : old === 'administrator' && st !== 'administrator' ? 'admin removed' : st;
  const members = inNow ? await clMembers(env, c.id) : null;
  const by = m.from || {};
  await env.DB.batch([
    db(env, `INSERT INTO chat_log (chat_id, type, title, username, status, members, added_by, added_by_name, added_at, left_at, last_seen) VALUES (?,?,?,?,?,?,?,?,?,?,?)
      ON CONFLICT(chat_id) DO UPDATE SET type=excluded.type, title=excluded.title, username=excluded.username, status=excluded.status, members=COALESCE(excluded.members, chat_log.members),
      added_by=CASE WHEN ?12 THEN excluded.added_by ELSE chat_log.added_by END, added_by_name=CASE WHEN ?12 THEN excluded.added_by_name ELSE chat_log.added_by_name END,
      added_at=CASE WHEN ?12 THEN excluded.added_at ELSE chat_log.added_at END, left_at=excluded.left_at, last_seen=excluded.last_seen`,
      c.id, c.type, c.title || '', c.username || null, st, members, by.id || null, clName(by), now, inNow ? null : now, now, event === 'added' ? 1 : 0),
    db(env, 'INSERT INTO chat_events (chat_id, at, event, by_id, by_name) VALUES (?,?,?,?,?)', c.id, now, event, by.id || null, clName(by)),
  ]);
}
// a message or post in a chat: note when ToolBot last saw activity there (at most every 6 hours per chat, so it costs almost no writes)
const clSeenAt = new Map();
function clSeen(env, c, ctx) {
  const now = Date.now();
  if (now - (clSeenAt.get(c.id) || 0) < 6 * 3600e3) return;
  clSeenAt.set(c.id, now);
  const p = db(env, `INSERT INTO chat_log (chat_id, type, title, username, status, last_seen, added_at) VALUES (?,?,?,?,'member',?,NULL)
    ON CONFLICT(chat_id) DO UPDATE SET type=excluded.type, title=excluded.title, username=excluded.username, last_seen=excluded.last_seen,
    status=CASE WHEN chat_log.status IN ('left','kicked') THEN 'member' ELSE chat_log.status END, left_at=CASE WHEN chat_log.status IN ('left','kicked') THEN NULL ELSE chat_log.left_at END
    WHERE chat_log.last_seen IS NULL OR chat_log.last_seen < ?`, c.id, c.type, c.title || '', c.username || null, now, now - 6 * 3600e3).run().catch(() => {});
  if (ctx) ctx.waitUntil(p);
}
// fill the log with chats ToolBot was in before the log existed (run by /setup): only ones not logged yet, checked with Telegram
async function clBackfill(env) {
  const ids = new Set();
  for (const t of ['chats', 'gset', 'subs', 'gws', 'raffles', 'cc_games', 'notes', 'filters', 'warns', 'topics']) {
    const { results } = await env.DB.prepare(`SELECT DISTINCT chat_id FROM ${t} WHERE chat_id < 0 AND chat_id NOT IN (SELECT chat_id FROM chat_log) LIMIT 300`).all().catch(() => ({ results: [] }));
    for (const r of results) ids.add(r.chat_id);
  }
  const me = await tg(env, 'getMe', {}), botId = me.ok && me.result.id; let n = 0;
  for (const id of [...ids].slice(0, 150)) {
    const c = await tg(env, 'getChat', { chat_id: id });
    const mem = botId && await tg(env, 'getChatMember', { chat_id: id, user_id: botId });
    const st = !c.ok ? 'left' : (mem && mem.ok ? mem.result.status : 'member');
    const added = (await db(env, 'SELECT added_by FROM chats WHERE chat_id=?', id).first().catch(() => null)) || {};
    const who = added.added_by ? await db(env, 'SELECT username, name FROM tgusers WHERE user_id=?', added.added_by).first().catch(() => null) : null;
    await db(env, 'INSERT OR IGNORE INTO chat_log (chat_id, type, title, username, status, members, added_by, added_by_name, added_at, left_at, last_seen) VALUES (?,?,?,?,?,?,?,?,NULL,?,NULL)',
      id, c.ok ? c.result.type : null, c.ok ? c.result.title || '' : '(gone)', c.ok ? c.result.username || null : null, st,
      c.ok && (st === 'member' || st === 'administrator') ? await clMembers(env, id) : null, added.added_by || null,
      who ? (who.name || '') + (who.username ? ' (@' + who.username + ')' : '') : null, c.ok && (st === 'member' || st === 'administrator') ? null : Date.now()).run();
    n++;
  }
  return n;
}

async function onMembership(m, env) {
  const chat = m.chat;
  if (chat.type === 'private') return;
  const st = m.new_chat_member.status;

  if ((st === 'member' || st === 'administrator') && !(await isAllowed(env, m.from.id))) {
    await tg(env, 'leaveChat', { chat_id: chat.id });
    await reply(env, m.from.id, '🔒 This bot is private, so I left that chat. Send me an access code from the owner first.');
    return;
  }

  if (st === 'member' || st === 'administrator') {
    await db(env,
      'INSERT INTO chats (chat_id,title,added_by,is_forum) VALUES (?,?,?,?) ON CONFLICT(chat_id) DO UPDATE SET title=excluded.title, is_forum=excluded.is_forum',
      chat.id, chat.title || String(chat.id), m.from.id, chat.is_forum ? 1 : 0).run();
    const old = m.old_chat_member.status;
    if (old === 'left' || old === 'kicked') {
      await tg(env, 'sendMessage', {
        chat_id: m.from.id,
        text: `✅ I was added to <b>${esc(chat.title || chat.id)}</b>.\nTap /start to pick which Kick streamers to announce there.`,
        parse_mode: 'HTML',
      });
    }
  } else if (st === 'left' || st === 'kicked') {
    await env.DB.batch([
      db(env, 'DELETE FROM subs WHERE chat_id=?', chat.id),
      db(env, 'DELETE FROM topics WHERE chat_id=?', chat.id),
      db(env, 'DELETE FROM chats WHERE chat_id=?', chat.id),
    ]);
    await cleanupStreamers(env);
  }
}

// Messages inside groups: only used to learn forum topics
async function onGroupMessage(msg, env, ctx) {
  const chatId = msg.chat.id;
  const tid = msg.message_thread_id;
  if (msg.forum_topic_created) return learnTopic(env, chatId, tid, msg.forum_topic_created.name);
  if (msg.forum_topic_edited && msg.forum_topic_edited.name) return learnTopic(env, chatId, tid, msg.forum_topic_edited.name);

  // moderation, notes, filters, greetings, locks and the rest (also skips commands switched off in this group)
  if (await gtMessage(env, msg, ctx)) return;

  const cmd = (msg.text || '').trim().split(/\s+/)[0].toLowerCase();
  if (cmd === '/tbgw' || cmd.startsWith('/tbgw@')) return gwStart(env, msg, ctx);
  if (cmd === '/raffle' || cmd.startsWith('/raffle@')) return rafStart(env, msg, ctx);
  if (cmd === '/clash' || cmd.startsWith('/clash@')) return ccStartCmd(env, msg, ctx);
  if (cmd === '/paidclash' || cmd.startsWith('/paidclash@')) return ccPaidCmd(env, msg);
  if (cmd === '/prize' || cmd.startsWith('/prize@')) return bnPrize(env, msg);
  if (cmd === '/bip' || cmd.startsWith('/bip@')) return bnTip(env, msg);
  if (cmd === '/rain' || cmd.startsWith('/rain@')) return bnPotStart(env, msg, ctx, 'rain');
  if (cmd === '/giveaway' || cmd.startsWith('/giveaway@')) return bnPotStart(env, msg, ctx, 'giveaway');
  if (cmd === '/sendbananas' || cmd.startsWith('/sendbananas@')) return bnSend(env, msg);
  if (cmd === '/bananas' || cmd.startsWith('/bananas@')) {
    if (!msg.from || msg.sender_chat) return;
    return tg(env, 'sendMessage', { chat_id: chatId, ...(msg.is_topic_message && tid ? { message_thread_id: tid } : {}), parse_mode: 'HTML', text: await bnText(env, msg.from),
      reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } });
  }
  if (cmd === '/connect' || cmd.startsWith('/connect@')) return connectInGroup(env, msg, ctx);
  if (cmd === '/execute' || cmd.startsWith('/execute@')) return executeCmd(env, msg);
  if (cmd !== '/here' && !cmd.startsWith('/here@')) return;
  const chat = await db(env, 'SELECT * FROM chats WHERE chat_id=?', chatId).first();
  if (!chat || chat.added_by !== msg.from.id) return; // only the person who set the bot up here
  if (!msg.chat.is_forum || !msg.is_topic_message || !tid) {
    await tg(env, 'sendMessage', { chat_id: chatId, ...(tid ? { message_thread_id: tid } : {}),
      text: 'This is the General topic. Alerts go here unless you pick another topic.' });
    return;
  }
  // in a topic, messages reply to the "topic created" message, which carries the name
  const created = msg.reply_to_message && msg.reply_to_message.forum_topic_created;
  await learnTopic(env, chatId, tid, created ? created.name : null);
  const name = await topicName(env, chatId, tid);
  await tg(env, 'sendMessage', { chat_id: chatId, message_thread_id: tid, parse_mode: 'HTML',
    text: `✅ Got it. <b>${esc(name)}</b> can now be picked for alerts in the bot.` });
  await tg(env, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id }); // tidy up if allowed
}

async function onMessage(msg, env, ctx) {
  // group upgraded to supergroup: chat id changes
  if (msg.migrate_to_chat_id) {
    await env.DB.batch([
      db(env, 'UPDATE OR IGNORE chats SET chat_id=? WHERE chat_id=?', msg.migrate_to_chat_id, msg.chat.id),
      db(env, 'UPDATE OR IGNORE subs SET chat_id=? WHERE chat_id=?', msg.migrate_to_chat_id, msg.chat.id),
      db(env, 'UPDATE OR IGNORE topics SET chat_id=? WHERE chat_id=?', msg.migrate_to_chat_id, msg.chat.id),
      db(env, "UPDATE OR IGNORE chat_log SET chat_id=?, type='supergroup' WHERE chat_id=?", msg.migrate_to_chat_id, msg.chat.id),
      db(env, 'UPDATE chat_events SET chat_id=? WHERE chat_id=?', msg.migrate_to_chat_id, msg.chat.id),
    ]);
    return;
  }
  if (msg.chat.type !== 'private') return onGroupMessage(msg, env, ctx);
  if (!msg.text) return;

  const userId = msg.from.id;
  const text = msg.text.trim();

  // /help (or "help" from the button in a group): the full command list, here in private only
  if (/^\/clash(@\w+)?$/i.test(text)) return tg(env, 'sendMessage', { chat_id: userId, text: '🃏 Color Clash is played in groups. Add me to a group and type /clash there, then everyone taps Play.' });
  if (/^\/help(@\w+)?$/i.test(text) || text === '/start help') return tg(env, 'sendMessage', { chat_id: userId, parse_mode: 'HTML', text: gtHelpText(), link_preview_options: { is_disabled: true } });

  // /connect and /bananas are for everyone, not only people with access to the alerts
  if (/^\/paidclash(@\w+)?(\s|$)/i.test(text) && userId === (await ownerId(env))) return ccPaidCmd(env, msg);
  if (/^\/prize(@\w+)?(\s|$)/i.test(text) && userId === (await ownerId(env))) return bnPrize(env, msg);
  if (/^\/bip(@\w+)?(\s|$)/i.test(text)) return bnTip(env, msg);
  if (/^\/(rain|giveaway)(@\w+)?(\s|$)/i.test(text)) return bnPotStart(env, msg, ctx, /^\/rain/i.test(text) ? 'rain' : 'giveaway');
  if (/^\/sendbananas(@\w+)?(\s|$)/i.test(text) && userId === (await ownerId(env))) return bnSend(env, msg);
  if (/^\/bananas(@\w+)?$/i.test(text)) return tg(env, 'sendMessage', { chat_id: userId, parse_mode: 'HTML', text: await bnText(env, msg.from) });
  if (/^\/connect(@\w+)?$/i.test(text) || text === '/start connect') return connectStart(env, msg);
  if (/^\/start g[A-Za-z0-9]{20,80}$/.test(text)) return connectStart(env, msg, text.slice(8));
  // /settings in a group sends admins here: open the app on that group's tools (the app checks they're an admin)
  if (/^\/start gs-?\d{3,20}$/.test(text)) {
    const appUrl = await kvGet(env, 'app_url');
    if (!appUrl) return reply(env, userId, "The app isn't set up yet.");
    return tg(env, 'sendMessage', { chat_id: userId, text: 'Tap below to open the group settings.',
      reply_markup: { inline_keyboard: [[{ text: '⚙️ Group settings', web_app: { url: appUrl + '#g=' + text.slice(9) } }]] } });
  }

  if (!(await isAllowed(env, userId))) return handleLocked(env, msg);

  // keep the owner's @username current for the "Message the owner" button
  if (userId === (await ownerId(env)) && msg.from.username &&
      msg.from.username !== (await kvGet(env, 'owner_username'))) {
    await kvSet(env, 'owner_username', msg.from.username);
  }

  if (text === '/newcode' && userId === (await ownerId(env))) {
    const code = await createCode(env);
    return show(env, userId, await accessScreen(env, await codeNote(env, code)));
  }
  if (text === '/app') {
    const app = await appButton(env);
    return app
      ? show(env, userId, { text: 'Tap below to open the app.', kb: [[app]] })
      : reply(env, userId, 'The app isn\'t set up yet. The owner needs to open the setup link once.');
  }
  if (text.startsWith('/start') || text === '/menu') {
    await clearPending(env, userId);
    return show(env, userId, await mainScreen(env, userId));
  }
  if (text === '/status') {
    return reply(env, userId, await statusText(env, userId));
  }
  if (text === '/cancel') {
    await clearPending(env, userId);
    return show(env, userId, await mainScreen(env, userId));
  }

  const p = await db(env, 'SELECT * FROM pending WHERE user_id=?', userId).first();
  if (!p) return show(env, userId, await mainScreen(env, userId));

  if (p.action === 'add') {
    const chatId = Number(p.data);
    const r = await addStreamer(env, userId, chatId, text);
    if (r.gone) { await clearPending(env, userId); return reply(env, userId, r.error); }
    if (r.error) return reply(env, userId, r.error + ' Or /cancel.');
    await clearPending(env, userId);
    return show(env, userId, await subScreen(env, userId, r.subId, `✅ Now watching <b>${esc(r.slug)}</b>.`));
  }

  if (p.action === 'tpl' || p.action === 'otpl') {
    const sub = await getSub(env, Number(p.data));
    if (!sub || !(await canManage(env, userId, sub.chat_id))) { await clearPending(env, userId); return reply(env, userId, 'That alert no longer exists.'); }
    const tpl = toHtml(msg.text, msg.entities || []);
    // validate by sending a preview to the user
    const test = await sendAlert(env, userId, { ...sub, template: tpl, photo: 0 }, sampleVars(sub.slug));
    if (!test.ok) return reply(env, userId, 'Telegram rejected that message: ' + esc(test.description || 'unknown error') + '\nTry again or /cancel.');
    await db(env, `UPDATE subs SET ${p.action === 'tpl' ? 'template' : 'offline_tpl'}=? WHERE id=?`, tpl, sub.id).run();
    await clearPending(env, userId);
    return show(env, userId, await subScreen(env, userId, sub.id, '✅ Message saved (preview above).'));
  }

  await clearPending(env, userId);
  return show(env, userId, await mainScreen(env, userId));
}

async function onCallback(cq, env) {
  const userId = cq.from.id;
  const msgId = cq.message && cq.message.message_id;
  const [act, arg] = String(cq.data || '').split(':');
  let toast = '';

  try {
    if (!(await isAllowed(env, userId))) {
      toast = act === 'req' ? await onAccessRequest(env, cq) : 'This bot is private. Send your access code first.';
      return;
    }
    const isOwner = userId === (await ownerId(env));

    if (['acc', 'nc', 'ux', 'uxy', 'cx', 'ok', 'no'].includes(act)) {
      if (!isOwner) { toast = 'Owner only'; return; }
      if (act === 'ok' || act === 'no') {
        const name = await decideRequest(env, Number(arg), act === 'ok');
        await tg(env, 'editMessageText', {
          chat_id: userId, message_id: msgId, parse_mode: 'HTML',
          text: act === 'ok' ? `✅ Gave access to <b>${esc(name)}</b>.` : `✖️ Ignored the request from <b>${esc(name)}</b>.`,
        });
      } else if (act === 'acc') {
        await clearPending(env, userId);
        await show(env, userId, await accessScreen(env), msgId);
      } else if (act === 'nc') {
        const code = await createCode(env);
        await show(env, userId, await accessScreen(env, await codeNote(env, code)), msgId);
      } else if (act === 'cx') {
        await db(env, 'DELETE FROM codes WHERE code=? AND used_by IS NULL', arg).run();
        await show(env, userId, await accessScreen(env, `🗑 Code ${esc(arg)} deleted.`), msgId);
      } else if (act === 'ux') {
        const u = await db(env, 'SELECT * FROM users WHERE user_id=?', Number(arg)).first();
        if (!u) { await show(env, userId, await accessScreen(env), msgId); return; }
        const { results: ch } = await db(env, 'SELECT title FROM chats WHERE added_by=?', u.user_id).all();
        await show(env, userId, {
          text: `Remove <b>${esc(u.name)}</b>?\n\n` + (ch.length
            ? `I'll also leave the chats they added:\n${ch.map((c) => '• ' + esc(c.title)).join('\n')}`
            : "They haven't added me to any chats."),
          kb: [[{ text: '❌ Yes, remove', callback_data: 'uxy:' + u.user_id }], [{ text: '« Back', callback_data: 'acc' }]],
        }, msgId);
      } else if (act === 'uxy') {
        const name = await removeUser(env, Number(arg));
        await show(env, userId, await accessScreen(env, `🗑 Removed ${esc(name)}.`), msgId);
      }
    } else if (act === 'ad') {
      await show(env, userId, await addScreen(env, arg === '1'), msgId);
    } else if (act === 'm') {
      await clearPending(env, userId);
      await show(env, userId, await mainScreen(env, userId), msgId);
    } else if (act === 'c') {
      await clearPending(env, userId);
      await show(env, userId, await chatScreen(env, userId, Number(arg)), msgId);
    } else if (act === 's') {
      await clearPending(env, userId);
      await show(env, userId, await subScreen(env, userId, Number(arg)), msgId);
    } else if (act === 'a') {
      if (!(await canManage(env, userId, Number(arg)))) toast = 'Not allowed';
      else {
        await setPending(env, userId, 'add', arg);
        await show(env, userId, {
          text: 'Send me the Kick username or channel link, e.g. <code>xqc</code> or <code>https://kick.com/xqc</code>',
          kb: [[{ text: '« Cancel', callback_data: 'c:' + arg }]],
        }, msgId);
      }
    } else {
      const sub = await getSub(env, Number(String(arg).split('_')[0]));
      if (!sub || !(await canManage(env, userId, sub.chat_id))) toast = 'Not found';
      else if (act === 'tp') {
        await show(env, userId, await topicScreen(env, sub), msgId);
      } else if (act === 'ts') {
        const tid = Number(String(arg).split('_')[1]) || 0;
        const known = !tid || (await db(env, 'SELECT 1 AS x FROM topics WHERE chat_id=? AND thread_id=?', sub.chat_id, tid).first());
        if (!known) toast = 'Unknown topic';
        else {
          await db(env, 'UPDATE subs SET thread_id=? WHERE id=?', tid || null, sub.id).run();
          await show(env, userId, await subScreen(env, userId, sub.id, `💬 Alerts now go to <b>${esc(await topicName(env, sub.chat_id, tid))}</b>.`), msgId);
        }
      }
      else if (act === 'e') {
        await setPending(env, userId, 'tpl', sub.id);
        await show(env, userId, {
          text:
            'Send the new alert message.\n\nYou can use Telegram formatting (bold, italic, links) and these placeholders:\n' +
            '<code>{streamer}</code> – channel name\n<code>{title}</code> – stream title\n<code>{category}</code> – game/category\n' +
            '<code>{viewers}</code> – viewer count\n<code>{url}</code> – stream link\n\n' +
            'Example:\n<code>' + esc('{streamer} is live: {title}\n{url}') + '</code>',
          kb: [[{ text: '« Cancel', callback_data: 's:' + sub.id }]],
        }, msgId);
      } else if (act === 'eo') {
        await setPending(env, userId, 'otpl', sub.id);
        await show(env, userId, {
          text:
            'Send the "stream ended" message.\n\nPlaceholders:\n' +
            '<code>{streamer}</code> – channel name\n<code>{title}</code> – the stream\'s title\n<code>{category}</code> – game/category\n' +
            '<code>{duration}</code> – how long they were live\n<code>{url}</code> – channel link\n\n' +
            'Example:\n<code>' + esc('Stream is offline. {streamer} was live for {duration}.') + '</code>',
          kb: [[{ text: '« Cancel', callback_data: 's:' + sub.id }]],
        }, msgId);
      } else if (act === 'pn') {
        await db(env, 'UPDATE subs SET pin=? WHERE id=?', ((sub.pin || 0) + 1) % 3, sub.id).run();
        await show(env, userId, await subScreen(env, userId, sub.id), msgId);
      } else if (act === 'oe') {
        await db(env, 'UPDATE subs SET offline_edit=? WHERE id=?', ((sub.offline_edit || 0) + 1) % 3, sub.id).run();
        await show(env, userId, await subScreen(env, userId, sub.id), msgId);
      } else if (act === 'ph' || act === 'lp' || act === 'en') {
        const col = { ph: 'photo', lp: 'preview', en: 'enabled' }[act];
        const on = (act === 'lp' || act === 'en') ? sub[col] !== 0 : !!sub[col];
        await db(env, `UPDATE subs SET ${col}=? WHERE id=?`, on ? 0 : 1, sub.id).run();
        await show(env, userId, await subScreen(env, userId, sub.id), msgId);
      } else if (act === 'r') {
        await db(env, 'UPDATE subs SET template=?, offline_tpl=NULL WHERE id=?', DEFAULT_TPL, sub.id).run();
        await show(env, userId, await subScreen(env, userId, sub.id, '↩️ Messages reset to default.'), msgId);
      } else if (act === 'p' || act === 't') {
        const r = await sendSample(env, userId, sub, act === 'p' ? 'preview' : 'test');
        toast = r.ok ? (act === 'p' ? 'Preview sent below' : 'Test sent to the chat') : 'Failed: ' + (r.description || '').slice(0, 150);
      } else if (act === 'd') {
        await removeSub(env, sub);
        await show(env, userId, await chatScreen(env, userId, sub.chat_id, `🗑 Removed <b>${esc(sub.slug)}</b>.`), msgId);
      }
    }
  } finally {
    await tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text: toast || undefined, show_alert: toast.startsWith('Failed') });
  }
}

/* ---------------- Shared actions (chat + app) ---------------- */

// Add a Kick streamer to one of the user's chats.
// Returns { subId, slug } or { error } (gone: true when the chat can't be managed anymore).
async function addStreamer(env, userId, chatId, input) {
  if (!(await canManage(env, userId, chatId))) return { error: "You can't manage that chat anymore.", gone: true };
  const slug = parseSlug(String(input || ''));
  if (!slug) return { error: 'That doesn\'t look like a Kick username. Send something like <code>xqc</code> or <code>https://kick.com/xqc</code>.' };
  let ch;
  try { ch = (await kickChannels(env, [slug]))[slug]; }
  catch (e) { return { error: 'Kick API error: ' + esc(e.message) + '. Try again in a minute.' }; }
  if (!ch) return { error: `Couldn't find <b>kick.com/${esc(slug)}</b>. Check the spelling.` };
  await db(env, 'INSERT OR IGNORE INTO subs (chat_id,slug,template,photo) VALUES (?,?,?,0)', chatId, slug, DEFAULT_TPL).run();
  await db(env, 'INSERT OR IGNORE INTO streamers (slug,is_live,last_notified) VALUES (?,?,0)', slug, ch.stream && ch.stream.is_live ? 1 : 0).run();
  const sub = await db(env, 'SELECT id FROM subs WHERE chat_id=? AND slug=?', chatId, slug).first();
  return { subId: sub.id, slug };
}

// Send the alert as a preview to the user ('preview') or into the chat ('test')
async function sendSample(env, userId, sub, mode) {
  let vars = sampleVars(sub.slug);
  try {
    const ch = (await kickChannels(env, [sub.slug]))[sub.slug];
    if (ch && ch.stream && ch.stream.is_live) vars = varsFrom(ch, sub.slug);
  } catch (_) { /* fall back to sample values */ }
  const r = await sendAlert(env, mode === 'preview' ? userId : sub.chat_id, sub, vars);
  if (r.ok && mode === 'preview' && sub.offline_edit) {
    // also show what it turns into when the stream ends
    await sendAlert(env, userId, { ...sub, template: (sub.offline_edit === 2 ? '<i>When the stream ends, it posts:</i>\n\n' : '<i>When the stream ends, the alert changes to:</i>\n\n') + (sub.offline_tpl || DEFAULT_OFFLINE_TPL), photo: 0 },
      { ...vars, duration: '2h 15m', viewers: '' });
  }
  return r;
}

async function removeSub(env, sub) {
  await db(env, 'DELETE FROM subs WHERE id=?', sub.id).run();
  await cleanupStreamers(env);
}

// Check a template by sending it to the user and deleting it straight away.
// Returns null if Telegram accepts it, otherwise Telegram's error.
async function checkTemplate(env, userId, sub, tpl) {
  const r = await tg(env, 'sendMessage', {
    chat_id: userId, text: render(tpl, sampleVars(sub.slug)), parse_mode: 'HTML',
    disable_notification: true, link_preview_options: { is_disabled: true },
  });
  if (!r.ok) return r.description || 'Telegram rejected the message';
  await tg(env, 'deleteMessage', { chat_id: userId, message_id: r.result.message_id });
  return null;
}

/* ---------------- Permissions ---------------- */

async function canManage(env, userId, chatOrId) {
  if (!(await isAllowed(env, userId))) return false;
  const chat = typeof chatOrId === 'object' ? chatOrId : await db(env, 'SELECT * FROM chats WHERE chat_id=?', chatOrId).first();
  // each person only ever sees and manages the chats they added themselves
  return !!chat && chat.added_by === userId;
}

async function getSub(env, id) {
  return db(env, 'SELECT subs.*, chats.title AS chat_title, chats.is_forum AS chat_is_forum FROM subs JOIN chats ON chats.chat_id = subs.chat_id WHERE subs.id=?', id).first();
}

/* ---------------- Screens ---------------- */

async function show(env, userId, screen, editMsgId) {
  const body = {
    chat_id: userId,
    text: screen.text,
    parse_mode: 'HTML',
    reply_markup: { inline_keyboard: screen.kb || [] },
    link_preview_options: { is_disabled: true },
  };
  if (editMsgId) {
    const r = await tg(env, 'editMessageText', { ...body, message_id: editMsgId });
    if (r.ok || /not modified/i.test(r.description || '')) return;
  }
  await tg(env, 'sendMessage', body);
}

// Inline button that opens the Mini App (null until /setup has run)
async function appButton(env) {
  const url = await kvGet(env, 'app_url');
  return url ? { text: '📱 Open app', web_app: { url } } : null;
}

function reply(env, userId, text) {
  return tg(env, 'sendMessage', { chat_id: userId, text, parse_mode: 'HTML', link_preview_options: { is_disabled: true } });
}

// Telegram's "add bot" links. pin=true also asks for pin rights (and edit rights in channels).
function addLinks(bot, pin) {
  return {
    group: `https://t.me/${bot}?startgroup=true` + (pin ? '&admin=pin_messages' : ''),
    channel: `https://t.me/${bot}?startchannel=true&admin=post_messages` + (pin ? '+edit_messages+pin_messages' : ''),
  };
}

async function addScreen(env, pin) {
  const bot = await kvGet(env, 'bot_username');
  const l = addLinks(bot, pin);
  return {
    text: (pin ? '📌 <b>Add with pin permissions</b>\nI\'ll ask to be an admin that can pin alerts.' : '➕ <b>Add me</b>') +
      '\n\nWhere do you want me?',
    kb: [
      [{ text: '👥 Group', url: l.group }, { text: '📢 Channel', url: l.channel }],
      [{ text: '« Back', callback_data: 'm' }],
    ],
  };
}

async function mainScreen(env, userId) {
  const { results } = await db(env, 'SELECT * FROM chats').all();
  const mine = (await Promise.all(results.map(async (c) => ((await canManage(env, userId, c)) ? c : null)))).filter(Boolean);
  const bot = await kvGet(env, 'bot_username');
  const addRow = bot ? [
    [{ text: '➕ Add to group/channel', callback_data: 'ad:0' }],
    [{ text: '📌 Add to group/channel with pin permissions', callback_data: 'ad:1' }],
  ] : [];
  if (userId === (await ownerId(env))) addRow.push([{ text: '👑 Access', callback_data: 'acc' }]);
  const app = await appButton(env);
  if (app) addRow.unshift([app]);

  if (!mine.length) {
    return {
      text: '👋 I post a message in your Telegram group or channel whenever a Kick streamer goes live.\n\n1. Add me to your group (or to your channel as admin).\n2. Come back here and tap Refresh.',
      kb: [...addRow, [{ text: '🔄 Refresh', callback_data: 'm' }]],
    };
  }
  const counts = await db(env, 'SELECT chat_id, COUNT(*) AS n FROM subs GROUP BY chat_id').all();
  const n = Object.fromEntries(counts.results.map((r) => [r.chat_id, r.n]));
  return {
    text: '<b>Your chats</b>\nPick one to manage its Kick alerts:',
    kb: [
      ...mine.map((c) => [{ text: `${c.title} (${n[c.chat_id] || 0})`, callback_data: 'c:' + c.chat_id }]),
      ...addRow,
    ],
  };
}

async function chatScreen(env, userId, chatId, note = '') {
  const chat = await db(env, 'SELECT * FROM chats WHERE chat_id=?', chatId).first();
  if (!chat || !(await canManage(env, userId, chat))) {
    return { text: "That chat isn't in your list.", kb: [[{ text: '« Back', callback_data: 'm' }]] };
  }
  const { results: subs } = await db(env,
    'SELECT subs.id, subs.slug, subs.enabled, streamers.is_live FROM subs LEFT JOIN streamers ON streamers.slug = subs.slug WHERE chat_id=? ORDER BY subs.slug', chatId).all();
  return {
    text: (note ? note + '\n\n' : '') + `<b>${esc(chat.title)}</b>\n` +
      (subs.length ? 'Streamers I announce here (🔴 = live now):' : 'No streamers yet. Add one below.'),
    kb: [
      ...subs.map((s) => [{ text: (s.is_live ? '🔴 ' : '⚪ ') + s.slug + (s.enabled === 0 ? '  🔕 paused' : ''), callback_data: 's:' + s.id }]),
      [{ text: '➕ Add streamer', callback_data: 'a:' + chatId }],
      [{ text: '« Back', callback_data: 'm' }],
    ],
  };
}

async function topicScreen(env, sub) {
  const topics = await listTopics(env, sub.chat_id);
  const mark = (id) => ((sub.thread_id || 0) === id ? '✅ ' : '');
  return {
    text: `<b>Which topic should ${esc(sub.slug)} alerts go to?</b>\n\n` +
      `Don't see a topic? Open it in <b>${esc(sub.chat_title)}</b> and send <code>${esc(await hereCommand(env))}</code> there once. ` +
      'New topics show up here by themselves.',
    kb: [
      [{ text: mark(0) + '# General', callback_data: `ts:${sub.id}_0` }],
      ...topics.map((t) => [{ text: mark(t.id) + '# ' + t.name, callback_data: `ts:${sub.id}_${t.id}` }]),
      [{ text: '🔄 Refresh', callback_data: 'tp:' + sub.id }],
      [{ text: '« Back', callback_data: 's:' + sub.id }],
    ],
  };
}

async function subScreen(env, userId, subId, note = '') {
  const sub = await getSub(env, subId);
  if (!sub || !(await canManage(env, userId, sub.chat_id))) {
    return { text: 'That alert no longer exists.', kb: [[{ text: '« Back', callback_data: 'm' }]] };
  }
  const enabled = sub.enabled !== 0;
  const preview = sub.preview !== 0;
  const onOff = (v) => (v ? 'on' : 'off');
  const sample = { ...sampleVars(sub.slug), viewers: '' };
  const pinWarn = sub.pin ? await pinProblem(env, sub.chat_id) : null;
  const forum = sub.chat_id < 0 && (await refreshForum(env, sub.chat_id)) === 1;
  const topic = forum ? await topicName(env, sub.chat_id, sub.thread_id) : null;
  return {
    text: (note ? note + '\n\n' : '') +
      `<b>kick.com/${esc(sub.slug)}</b> → ${esc(sub.chat_title)}${topic ? ' › ' + esc(topic) : ''}\n` +
      (enabled ? '🔔 Alerts are <b>on</b>' : '🔕 Alerts are <b>paused</b>. Nothing is posted until you turn them back on.') + '\n\n' +
      `<i>Alert message (example values):</i>\n${render(sub.template, sampleVars(sub.slug))}\n\n` +
      (sub.offline_edit
        ? `<i>When the stream ends, ${sub.offline_edit === 2 ? 'it posts' : 'the alert changes to'}:</i>\n${render(sub.offline_tpl || DEFAULT_OFFLINE_TPL, sample)}\n\n`
        : '') +
      `Thumbnail photo: ${onOff(sub.photo)} · Link preview: ${onOff(preview)} · When stream ends: ${OFFLINE_MODES[sub.offline_edit || 0]} · Pin: ${PIN_MODES[sub.pin || 0]}` +
      (pinWarn ? `\n\n⚠️ ${pinWarn} Make me an admin there with that right, or remove me and re-add me with 📌 Add to group/channel with pin permissions in /start.` : ''),
    kb: [
      [{ text: enabled ? '🔕 Pause alerts' : '🔔 Resume alerts', callback_data: 'en:' + sub.id }],
      [{ text: '✏️ Edit message', callback_data: 'e:' + sub.id }],
      ...(forum ? [[{ text: `💬 Topic: ${topic}`, callback_data: 'tp:' + sub.id }]] : []),
      [{ text: `🖼 Thumbnail: ${onOff(sub.photo)}`, callback_data: 'ph:' + sub.id }, { text: `🔗 Link preview: ${onOff(preview)}`, callback_data: 'lp:' + sub.id }],
      [{ text: `📌 Pin alert: ${PIN_MODES[sub.pin || 0]}`, callback_data: 'pn:' + sub.id }],
      [{ text: `⏹ When stream ends: ${OFFLINE_MODES[sub.offline_edit || 0]}`, callback_data: 'oe:' + sub.id }],
      ...(sub.offline_edit ? [[{ text: '✏️ Edit "stream ended" message', callback_data: 'eo:' + sub.id }]] : []),
      [{ text: '👁 Preview here', callback_data: 'p:' + sub.id }, { text: '📣 Test in chat', callback_data: 't:' + sub.id }],
      [{ text: '↩️ Default messages', callback_data: 'r:' + sub.id }, { text: '🗑 Remove', callback_data: 'd:' + sub.id }],
      [{ text: '« Back', callback_data: 'c:' + sub.chat_id }],
    ],
  };
}

/* ---------------- Mini App API ---------------- */

const enc = new TextEncoder();
const toHex = (buf) => Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');

// Check that initData really comes from Telegram for this bot. Returns the user or null.
async function verifyInitData(env, initData) {
  if (!initData) return null;
  const p = new URLSearchParams(initData);
  const hash = p.get('hash');
  if (!hash) return null;
  p.delete('hash');
  const check = [...p.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0)).map(([k, v]) => `${k}=${v}`).join('\n');
  const k1 = await crypto.subtle.importKey('raw', enc.encode('WebAppData'), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const secret = await crypto.subtle.sign('HMAC', k1, enc.encode(env.BOT_TOKEN));
  const k2 = await crypto.subtle.importKey('raw', secret, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = toHex(await crypto.subtle.sign('HMAC', k2, enc.encode(check)));
  if (sig.length !== hash.length) return null;
  let diff = 0;
  for (let i = 0; i < sig.length; i++) diff |= sig.charCodeAt(i) ^ hash.charCodeAt(i);
  if (diff) return null;
  if (Date.now() / 1000 - Number(p.get('auth_date') || 0) > 86400) return null; // older than a day
  try { return JSON.parse(p.get('user')); } catch (_) { return null; }
}

const SUB_FIELDS = { enabled: [0, 1], photo: [0, 1], preview: [0, 1], pin: [0, 1, 2], offline_edit: [0, 1, 2] };

async function handleApi(req, env) {
  await ensureSchema(env);
  const json = (data, status = 200) => Response.json(data, { status });
  let body;
  try { body = await req.json(); } catch (_) { return json({ error: 'Bad request' }, 400); }
  const user = await verifyInitData(env, body.initData);
  if (!user || !user.id) return json({ error: 'auth' }, 401);

  const uid = user.id;
  const a = body.action;
  const owner = await ownerId(env);
  const isOwner = uid === owner;
  const allowed = await isAllowed(env, uid);
  if (isOwner && user.username && user.username !== (await kvGet(env, 'owner_username'))) {
    await kvSet(env, 'owner_username', user.username);
  }

  // group tools: for that group's admins, whether or not they have access to the alerts
  if (['group', 'groupSet', 'groupDel'].includes(a)) {
    const r = await gtApi(env, uid, body);
    return json(r.data, r.status || 200);
  }

  if (a === 'me') {
    return json({ allowed, isOwner, ownerUsername: await kvGet(env, 'owner_username'), hasOwner: !!owner });
  }

  // people without access can only unlock or ask
  if (!allowed) {
    if (a === 'redeem') return json({ result: await redeemCode(env, user, body.code) });
    if (a === 'request') return json({ message: await requestAccess(env, user) });
    return json({ error: 'locked' }, 403);
  }

  const mySub = async () => {
    const sub = await getSub(env, Number(body.id));
    return sub && (await canManage(env, uid, sub.chat_id)) ? sub : null;
  };

  switch (a) {
    case 'home': {
      const { results: chats } = await db(env,
        'SELECT chats.chat_id, chats.title, COUNT(subs.id) AS n, SUM(CASE WHEN streamers.is_live=1 THEN 1 ELSE 0 END) AS live ' +
        'FROM chats LEFT JOIN subs ON subs.chat_id = chats.chat_id LEFT JOIN streamers ON streamers.slug = subs.slug ' +
        'WHERE chats.added_by=? GROUP BY chats.chat_id ORDER BY chats.title', uid).all();
      return json({ chats, bot: await kvGet(env, 'bot_username'), isOwner });
    }

    case 'chat': {
      const chat = await db(env, 'SELECT * FROM chats WHERE chat_id=?', Number(body.chatId)).first();
      if (!chat || !(await canManage(env, uid, chat))) return json({ error: "That chat isn't in your list." }, 404);
      const { results: subs } = await db(env,
        'SELECT subs.id, subs.slug, subs.enabled, subs.pin, streamers.is_live, ' +
        "CASE WHEN chats.is_forum=1 THEN COALESCE(topics.name, CASE WHEN subs.thread_id IS NULL THEN 'General' ELSE 'Topic #' || subs.thread_id END) END AS topic " +
        'FROM subs JOIN chats ON chats.chat_id = subs.chat_id LEFT JOIN streamers ON streamers.slug = subs.slug ' +
        'LEFT JOIN topics ON topics.chat_id = subs.chat_id AND topics.thread_id = subs.thread_id ' +
        'WHERE subs.chat_id=? ORDER BY subs.slug', chat.chat_id).all();
      return json({ chat: { id: chat.chat_id, title: chat.title }, subs });
    }

    case 'addStreamer': {
      const r = await addStreamer(env, uid, Number(body.chatId), body.input);
      return r.error ? json({ error: r.error.replace(/<[^>]+>/g, '') }, 400) : json(r);
    }

    case 'sub': {
      const sub = await mySub();
      if (!sub) return json({ error: 'That alert no longer exists.' }, 404);
      const st = await db(env, 'SELECT is_live FROM streamers WHERE slug=?', sub.slug).first();
      const forum = sub.chat_id < 0 && (await refreshForum(env, sub.chat_id)) === 1;
      return json({
        topics: forum ? { current: sub.thread_id || 0, list: await listTopics(env, sub.chat_id), here: await hereCommand(env) } : null,
        sub: {
          id: sub.id, slug: sub.slug, chatId: sub.chat_id, chatTitle: sub.chat_title,
          enabled: sub.enabled !== 0 ? 1 : 0, photo: sub.photo ? 1 : 0, preview: sub.preview !== 0 ? 1 : 0,
          pin: sub.pin || 0, offline_edit: sub.offline_edit || 0,
          template: sub.template, offline_tpl: sub.offline_tpl || DEFAULT_OFFLINE_TPL,
          isLive: !!(st && st.is_live),
        },
        pinWarn: sub.pin ? await pinProblem(env, sub.chat_id) : null,
      });
    }

    case 'setSub': {
      const sub = await mySub();
      if (!sub) return json({ error: 'That alert no longer exists.' }, 404);
      const ok = SUB_FIELDS[body.field];
      const v = Number(body.value);
      if (!ok || !ok.includes(v)) return json({ error: 'Bad setting' }, 400);
      await db(env, `UPDATE subs SET ${body.field}=? WHERE id=?`, v, sub.id).run();
      return json({ ok: true, pinWarn: body.field === 'pin' && v ? await pinProblem(env, sub.chat_id) : null });
    }

    case 'saveTemplate': {
      const sub = await mySub();
      if (!sub) return json({ error: 'That alert no longer exists.' }, 404);
      const tpl = String(body.text || '').replace(/\r\n/g, '\n').trim();
      if (!tpl) return json({ error: 'The message is empty.' }, 400);
      if (tpl.length > 3500) return json({ error: 'That message is too long (max 3500 characters).' }, 400);
      const problem = await checkTemplate(env, uid, sub, tpl);
      if (problem) return json({ error: 'Telegram rejected that message: ' + problem }, 400);
      await db(env, `UPDATE subs SET ${body.which === 'offline' ? 'offline_tpl' : 'template'}=? WHERE id=?`, tpl, sub.id).run();
      return json({ ok: true });
    }

    case 'reset': {
      const sub = await mySub();
      if (!sub) return json({ error: 'That alert no longer exists.' }, 404);
      await db(env, 'UPDATE subs SET template=?, offline_tpl=NULL WHERE id=?', DEFAULT_TPL, sub.id).run();
      return json({ ok: true });
    }

    case 'preview':
    case 'test': {
      const sub = await mySub();
      if (!sub) return json({ error: 'That alert no longer exists.' }, 404);
      const r = await sendSample(env, uid, sub, a);
      return r.ok ? json({ ok: true }) : json({ error: 'Failed: ' + (r.description || 'unknown error') }, 400);
    }

    case 'setTopic': {
      const sub = await mySub();
      if (!sub) return json({ error: 'That alert no longer exists.' }, 404);
      const tid = Number(body.threadId) || 0;
      if (tid && !(await db(env, 'SELECT 1 AS x FROM topics WHERE chat_id=? AND thread_id=?', sub.chat_id, tid).first())) {
        return json({ error: 'Unknown topic' }, 400);
      }
      await db(env, 'UPDATE subs SET thread_id=? WHERE id=?', tid || null, sub.id).run();
      return json({ ok: true, name: await topicName(env, sub.chat_id, tid) });
    }

    case 'removeSub': {
      const sub = await mySub();
      if (!sub) return json({ error: 'That alert no longer exists.' }, 404);
      await removeSub(env, sub);
      return json({ ok: true });
    }

    case 'status':
      return json({ html: await statusText(env, uid) });
  }

  // owner only from here
  if (!isOwner) return json({ error: 'Owner only' }, 403);
  switch (a) {
    case 'access': {
      const { results: users } = await db(env, 'SELECT user_id, name, added_at FROM users ORDER BY added_at').all();
      const { results: codes } = await db(env, 'SELECT code, created_at FROM codes WHERE used_by IS NULL ORDER BY created_at').all();
      const { results: reqRows } = await db(env, "SELECT k, v FROM kv WHERE k LIKE 'req:%'").all();
      const requests = reqRows.map((r) => ({ userId: Number(r.k.slice(4)), ...JSON.parse(r.v) }));
      const { results: chatCounts } = await db(env, 'SELECT added_by, COUNT(*) AS n FROM chats GROUP BY added_by').all();
      const n = Object.fromEntries(chatCounts.map((r) => [r.added_by, r.n]));
      return json({
        users: users.map((u) => ({ ...u, chats: n[u.user_id] || 0 })),
        codes, requests, bot: await kvGet(env, 'bot_username'),
      });
    }
    case 'newCode':
      return json({ code: await createCode(env), bot: await kvGet(env, 'bot_username') });
    case 'deleteCode':
      await db(env, 'DELETE FROM codes WHERE code=? AND used_by IS NULL', String(body.code || '')).run();
      return json({ ok: true });
    case 'removeUser':
      return json({ name: await removeUser(env, Number(body.userId)) });
    case 'decide':
      return json({ name: await decideRequest(env, Number(body.userId), !!body.ok) });
  }
  return json({ error: 'Unknown action' }, 400);
}

// GROUP_TOOLS_START (copied from src/group-tools.js by scripts/build-app.mjs; edit that file, not this)
/* ---------------- Group tools: moderation, notes, filters, greetings, rules, locks and more ----------------
   Works in groups where ToolBot is an admin (it needs the rights for each action: ban users, delete and pin
   messages, add admins). Every command can be switched off per group, with /disable or in the app's Group tools.
   Settings live in gset (one JSON row per group) and are cached for a minute, so ordinary messages cost no
   database writes. Flood counting is kept in memory only, so it's a best effort. */

// [name, section, who ('all' = anyone, 'admin' = group admins), what it does]
const GT_CMDS = [
  ['help', 'Info', 'all', 'List the commands'],
  ['id', 'Info', 'all', 'Show the chat id and a user id'],
  ['info', 'Info', 'all', 'Show info about a user'],
  ['adminlist', 'Info', 'all', 'List the admins'],
  ['admincache', 'Info', 'admin', 'Refresh the admin list'],
  ['promote', 'Admins', 'admin', 'Make someone an admin'],
  ['demote', 'Admins', 'admin', 'Remove someone as admin'],
  ['ban', 'Bans', 'admin', 'Ban a user'],
  ['sban', 'Bans', 'admin', 'Ban quietly (the command is deleted)'],
  ['dban', 'Bans', 'admin', 'Delete the replied message and ban'],
  ['tban', 'Bans', 'admin', 'Ban for a while, e.g. /tban 1d'],
  ['unban', 'Bans', 'admin', 'Unban a user'],
  ['kick', 'Bans', 'admin', 'Remove a user (they can join again)'],
  ['skick', 'Bans', 'admin', 'Kick quietly'],
  ['dkick', 'Bans', 'admin', 'Delete the replied message and kick'],
  ['kickme', 'Bans', 'all', 'Leave the group'],
  ['mute', 'Mutes', 'admin', 'Stop a user from sending messages'],
  ['smute', 'Mutes', 'admin', 'Mute quietly'],
  ['dmute', 'Mutes', 'admin', 'Delete the replied message and mute'],
  ['tmute', 'Mutes', 'admin', 'Mute for a while, e.g. /tmute 30m'],
  ['unmute', 'Mutes', 'admin', 'Unmute a user'],
  ['warn', 'Warnings', 'admin', 'Warn a user'],
  ['swarn', 'Warnings', 'admin', 'Warn quietly'],
  ['dwarn', 'Warnings', 'admin', 'Delete the replied message and warn'],
  ['warns', 'Warnings', 'all', "See someone's warnings"],
  ['rmwarn', 'Warnings', 'admin', 'Remove the latest warning'],
  ['resetwarn', 'Warnings', 'admin', "Clear someone's warnings"],
  ['warnlimit', 'Warnings', 'admin', 'Set how many warnings before action'],
  ['warnmode', 'Warnings', 'admin', 'What happens at the limit: ban, kick, mute, tban, tmute'],
  ['purge', 'Cleaning', 'admin', 'Delete from the replied message to now'],
  ['spurge', 'Cleaning', 'admin', 'Purge quietly'],
  ['del', 'Cleaning', 'admin', 'Delete the replied message'],
  ['pin', 'Pins', 'admin', 'Pin the replied message (add "loud" to notify)'],
  ['unpin', 'Pins', 'admin', 'Unpin the replied or latest pin'],
  ['unpinall', 'Pins', 'admin', 'Unpin everything'],
  ['pinned', 'Pins', 'all', 'Link to the pinned message'],
  ['save', 'Notes', 'admin', 'Save a note: /save name text, or reply'],
  ['get', 'Notes', 'all', 'Show a note (or type #name)'],
  ['notes', 'Notes', 'all', 'List the notes'],
  ['clear', 'Notes', 'admin', 'Delete a note'],
  ['filter', 'Filters', 'admin', 'Auto-reply to a word: /filter word reply'],
  ['filters', 'Filters', 'all', 'List the filters'],
  ['stop', 'Filters', 'admin', 'Delete a filter'],
  ['stopall', 'Filters', 'admin', 'Delete every filter'],
  ['welcome', 'Greetings', 'admin', 'Welcome messages on or off'],
  ['setwelcome', 'Greetings', 'admin', 'Set the welcome message'],
  ['resetwelcome', 'Greetings', 'admin', 'Back to the default welcome'],
  ['goodbye', 'Greetings', 'admin', 'Goodbye messages on or off'],
  ['setgoodbye', 'Greetings', 'admin', 'Set the goodbye message'],
  ['resetgoodbye', 'Greetings', 'admin', 'Back to the default goodbye'],
  ['cleanwelcome', 'Greetings', 'admin', 'Delete the previous welcome when someone new joins'],
  ['cleanservice', 'Greetings', 'admin', 'Delete "joined" and "left" messages'],
  ['rules', 'Rules', 'all', 'Show the rules'],
  ['setrules', 'Rules', 'admin', 'Set the rules'],
  ['resetrules', 'Rules', 'admin', 'Remove the rules'],
  ['lock', 'Locks', 'admin', 'Block a kind of message, e.g. /lock sticker'],
  ['unlock', 'Locks', 'admin', 'Allow it again'],
  ['locks', 'Locks', 'all', 'What is locked'],
  ['locktypes', 'Locks', 'all', 'Everything that can be locked'],
  ['flood', 'Antiflood', 'all', 'Show the flood setting'],
  ['setflood', 'Antiflood', 'admin', 'Messages in a row before action (off to turn off)'],
  ['setfloodmode', 'Antiflood', 'admin', 'What happens: ban, kick, mute, tban, tmute'],
  ['addblocklist', 'Blocklist', 'admin', 'Block words (one per line)'],
  ['rmblocklist', 'Blocklist', 'admin', 'Unblock words'],
  ['blocklist', 'Blocklist', 'all', 'List blocked words'],
  ['blocklistmode', 'Blocklist', 'admin', 'What happens: delete, warn, mute, kick, ban, tban, tmute'],
  ['unblocklistall', 'Blocklist', 'admin', 'Clear the blocklist'],
  ['approve', 'Approval', 'admin', 'Let someone skip locks, blocklist and antiflood'],
  ['unapprove', 'Approval', 'admin', 'Take that away'],
  ['approved', 'Approval', 'admin', 'List approved users'],
  ['approval', 'Approval', 'all', 'Check if someone is approved'],
  ['report', 'Reports', 'all', 'Report a message to the admins (or type @admin)'],
  ['reports', 'Reports', 'admin', 'Reports on or off'],
  ['kicklinks', 'Kick links', 'admin', 'Kick links as live/offline cards: /kicklinks on, off, delete or reply'],
  ['disable', 'Commands', 'admin', 'Turn commands off in this group'],
  ['enable', 'Commands', 'admin', 'Turn them back on'],
  ['disabled', 'Commands', 'all', 'List the commands that are off'],
  ['settings', 'Commands', 'admin', 'Open the group settings in the app'],
  // ToolBot's own commands, so they can be switched off too
  ['tbgw', 'ToolBot', 'admin', 'Start a giveaway, e.g. /tbgw 5 10m'],
  ['raffle', 'ToolBot', 'admin', 'Start a raffle on toolbot.live, e.g. /raffle 5 10m'],
  ['connect', 'ToolBot', 'all', 'Connect your Kick and Telegram accounts'],
  ['execute', 'ToolBot', 'all', 'Execute someone (just for fun)'],
  ['clash', 'ToolBot', 'all', 'Play Color Clash, a card game, with the group'],
  ['bananas', 'ToolBot', 'all', 'See how many bananas you have'],
  ['bip', 'ToolBot', 'all', 'Tip someone bananas: reply with /bip 0.5, or /bip @name 0.5'],
  ['rain', 'ToolBot', 'all', 'Share your bananas with everyone who taps: /rain 1, or /rain 1 5m'],
  ['giveaway', 'ToolBot', 'all', 'Give away your bananas: /giveaway 1 2 10m (1 banana, 2 winners, 10 minutes)'],
];
const GT_INFO = Object.fromEntries(GT_CMDS.map((c) => [c[0], { section: c[1], who: c[2], desc: c[3] }]));
const GT_ALWAYS_ON = new Set(['disable', 'enable', 'settings', 'help']);
const GT_DEFAULT_WELCOME = 'Hey {mention}, welcome to {chatname}! 👋';
const GT_DEFAULT_GOODBYE = '{fullname} left. 👋';
const GT_ACTIONS = ['ban', 'kick', 'mute', 'tban', 'tmute'];
const GT_BL_ACTIONS = ['delete', 'warn', 'mute', 'kick', 'ban', 'tban', 'tmute'];
const GT_DEFAULTS = {
  off: [], warn_limit: 3, warn_mode: 'mute', warn_time: 0,
  flood: 0, flood_mode: 'mute', flood_time: 0,
  welcome_on: 0, welcome: '', goodbye_on: 0, goodbye: '', clean_welcome: 0, last_welcome: 0, clean_service: 0,
  rules: '', locks: [], bl: [], bl_mode: 'delete', bl_time: 0, reports: 1,
  kl_on: 0, kl_mode: 'delete', kl_thumb: 1, // Kick links: off until an admin turns them on
  cc_stack: 1, cc_challenge: 1, cc_turn: 45, cc_start: 'all', cc_free: 1,  // Color Clash: +2 stacking, Wild +4 challenge, seconds per turn, who can start a game
};
const CC_TURNS = [20, 30, 45, 60, 90];

// What /lock can block. Each test gets the message; admins and approved users are never affected.
const GT_LOCKS = {
  all: () => true,
  text: (m) => !!m.text && !m.text.startsWith('/'),
  sticker: (m) => !!m.sticker,
  gif: (m) => !!m.animation,
  photo: (m) => !!m.photo,
  video: (m) => !!m.video,
  document: (m) => !!m.document && !m.animation,
  audio: (m) => !!m.audio,
  voice: (m) => !!m.voice,
  videonote: (m) => !!m.video_note,
  poll: (m) => !!m.poll,
  location: (m) => !!(m.location || m.venue),
  contact: (m) => !!m.contact,
  game: (m) => !!m.game,
  dice: (m) => !!m.dice,
  story: (m) => !!m.story,
  forward: (m) => !!(m.forward_origin || m.forward_date) && !m.is_automatic_forward,
  url: (m) => gtEnts(m).some((e) => e.type === 'url' || e.type === 'text_link'),
  invitelink: (m) => /(t\.me|telegram\.me|telegram\.dog)\/(joinchat\/|\+)/i.test(m.text || m.caption || ''),
  mention: (m) => gtEnts(m).some((e) => e.type === 'mention' || e.type === 'text_mention'),
  email: (m) => gtEnts(m).some((e) => e.type === 'email'),
  phone: (m) => gtEnts(m).some((e) => e.type === 'phone_number'),
  command: (m) => !!(m.text && m.text.startsWith('/')),
  inline: (m) => !!m.via_bot,
  button: (m) => !!(m.reply_markup && m.reply_markup.inline_keyboard),
  spoiler: (m) => !!m.has_media_spoiler || gtEnts(m).some((e) => e.type === 'spoiler'),
  anonchannel: (m) => !!(m.sender_chat && m.sender_chat.id !== m.chat.id && !m.is_automatic_forward),
  bot: () => false, // bots added by non-admins are removed when they join (see gtJoined)
};
const GT_LOCK_INFO = {
  all: 'every message', text: 'plain text', sticker: 'stickers', gif: 'GIFs', photo: 'photos', video: 'videos', document: 'files',
  audio: 'music', voice: 'voice messages', videonote: 'round videos', poll: 'polls', location: 'locations', contact: 'contacts',
  game: 'games', dice: 'dice and emoji games', story: 'stories', forward: 'forwarded messages', url: 'links', invitelink: 'Telegram invite links',
  mention: '@mentions', email: 'email addresses', phone: 'phone numbers', command: 'commands', inline: 'messages sent with inline bots',
  button: 'messages with buttons', spoiler: 'spoilers', anonchannel: 'posting as a channel', bot: 'bots added by non-admins',
};
function gtEnts(m) { return (m.entities || []).concat(m.caption_entities || []); }

/* ---------- small caches (per running copy of the worker) ---------- */
const gtCache = new Map(); // key -> { at, v }
function gtCached(key, ms) { const c = gtCache.get(key); return c && Date.now() - c.at < ms ? c.v : undefined; }
function gtPut(key, v) { if (gtCache.size > 3000) gtCache.clear(); gtCache.set(key, { at: Date.now(), v }); return v; }

async function gtSettings(env, chatId) {
  const hit = gtCached('s' + chatId, 60000);
  if (hit) return hit;
  const row = await db(env, 'SELECT data FROM gset WHERE chat_id=?', chatId).first();
  let s = {};
  try { s = row ? JSON.parse(row.data) : {}; } catch (_) {}
  return gtPut('s' + chatId, { ...GT_DEFAULTS, ...s });
}
async function gtSave(env, chatId, patch) {
  const s = { ...(await gtSettings(env, chatId)), ...patch };
  gtCache.delete('s' + chatId);
  const keep = {};
  for (const k of Object.keys(GT_DEFAULTS)) if (JSON.stringify(s[k]) !== JSON.stringify(GT_DEFAULTS[k])) keep[k] = s[k];
  await db(env, 'INSERT INTO gset (chat_id, data) VALUES (?,?) ON CONFLICT(chat_id) DO UPDATE SET data=excluded.data', chatId, JSON.stringify(keep)).run();
  return gtPut('s' + chatId, s);
}
// Admins of a chat: Map(user_id -> chat member). Cached for 10 minutes; /admincache refreshes it.
async function gtAdmins(env, chatId, fresh) {
  const hit = !fresh && gtCached('a' + chatId, 600000);
  if (hit) return hit;
  const r = await tg(env, 'getChatAdministrators', { chat_id: chatId });
  const m = new Map();
  if (r.ok) for (const a of r.result) m.set(a.user.id, a);
  return gtPut('a' + chatId, m);
}
async function gtBotId(env) {
  const hit = gtCached('botid', 3600000);
  if (hit) return hit;
  let id = Number(await kvGet(env, 'bot_id'));
  if (!id) { const me = await tg(env, 'getMe', {}); id = me.ok ? me.result.id : 0; if (id) await kvSet(env, 'bot_id', String(id)); }
  return gtPut('botid', id);
}
async function gtBotName(env) {
  const hit = gtCached('botname', 3600000);
  if (hit) return hit;
  return gtPut('botname', String((await kvGet(env, 'bot_username')) || '').toLowerCase());
}
// Remember @usernames we've seen, so /ban @name works (Telegram doesn't let bots look them up).
async function gtSeen(env, u) {
  if (!u || u.is_bot) return;
  const name = [u.first_name, u.last_name].filter(Boolean).join(' ').slice(0, 80), key = 'u' + u.id, val = (u.username || '') + '|' + name;
  if (gtCached(key, 6 * 3600000) === val) return;
  gtPut(key, val);
  await db(env, 'INSERT INTO tgusers (user_id, username, name) VALUES (?,?,?) ON CONFLICT(user_id) DO UPDATE SET username=excluded.username, name=excluded.name WHERE tgusers.username IS NOT excluded.username OR tgusers.name IS NOT excluded.name',
    u.id, u.username ? u.username.toLowerCase() : null, name).run().catch(() => {});
}

/* ---------- helpers ---------- */
function gtWhere(msg) { return msg.is_topic_message && msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}; }
function gtSay(env, msg, html, extra = {}) {
  return tg(env, 'sendMessage', { chat_id: msg.chat.id, ...gtWhere(msg), parse_mode: 'HTML', text: html, link_preview_options: { is_disabled: true },
    reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true }, ...extra });
}
function gtName(u) { return [u.first_name, u.last_name].filter(Boolean).join(' ') || u.name || (u.username ? '@' + u.username : String(u.id)); }
function gtTag(u) { return `<a href="tg://user?id=${u.id}">${esc(gtName(u))}</a>`; }
// "4m", "3h", "2d", "1w" -> seconds (Telegram treats anything under 30 seconds as forever, so the least is 1 minute)
function gtTime(t) {
  const m = /^(\d+)\s*(m|min|mins|h|hr|hrs|d|day|days|w|wk|wks)$/i.exec(String(t || '').trim());
  if (!m) return 0;
  const mult = { m: 60, h: 3600, d: 86400, w: 604800 }[m[2][0].toLowerCase()];
  return Math.min(Number(m[1]) * mult, 366 * 86400);
}
function gtDur(s) {
  if (!s) return 'forever';
  for (const [n, w] of [[604800, 'week'], [86400, 'day'], [3600, 'hour'], [60, 'minute']]) if (s % n === 0 && s >= n) return `${s / n} ${w}${s / n === 1 ? '' : 's'}`;
  return Math.round(s / 60) + ' minutes';
}
function gtFill(text, u, chat) {
  const first = u.first_name || '', last = u.last_name || '';
  const v = { first: esc(first), last: esc(last), fullname: esc([first, last].filter(Boolean).join(' ')), username: u.username ? '@' + esc(u.username) : gtTag(u),
    mention: gtTag(u), id: String(u.id), chatname: esc(chat.title || '') };
  return String(text).replace(/\{(first|last|fullname|username|mention|id|chatname)\}/g, (_, k) => v[k]);
}
const GT_NO_PERMS = { can_send_messages: false, can_send_audios: false, can_send_documents: false, can_send_photos: false, can_send_videos: false,
  can_send_video_notes: false, can_send_voice_notes: false, can_send_polls: false, can_send_other_messages: false, can_add_web_page_previews: false };

// Who is this command about: the replied-to person, a mention, an @username we've seen, or a user id.
async function gtTarget(env, msg, args) {
  const r = msg.reply_to_message;
  if (r && !r.forum_topic_created && r.from && !(r.sender_chat && r.sender_chat.id === msg.chat.id)) {
    return { user: r.sender_chat ? { id: r.sender_chat.id, first_name: r.sender_chat.title, chan: true } : r.from, rest: args };
  }
  const a = args[0] || '';
  const tm = (msg.entities || []).find((e) => e.type === 'text_mention' && e.user);
  if (tm) return { user: tm.user, rest: args.slice(1) };
  if (/^@[A-Za-z0-9_]{4,32}$/.test(a)) {
    const row = await db(env, 'SELECT user_id, username, name FROM tgusers WHERE username=?', a.slice(1).toLowerCase()).first();
    if (row) return { user: { id: row.user_id, username: row.username, first_name: row.name }, rest: args.slice(1) };
    return { missing: a };
  }
  if (/^\d{4,15}$/.test(a)) {
    const row = await db(env, 'SELECT user_id, username, name FROM tgusers WHERE user_id=?', Number(a)).first();
    return { user: row ? { id: row.user_id, username: row.username, first_name: row.name } : { id: Number(a), first_name: 'User ' + a }, rest: args.slice(1) };
  }
  return null;
}

// Is the sender an admin, with this right? (creator has every right; an anonymous admin counts as one)
async function gtIsAdmin(env, msg, right) {
  if (msg.sender_chat && msg.sender_chat.id === msg.chat.id) return true;
  if (!msg.from) return false;
  const a = (await gtAdmins(env, msg.chat.id)).get(msg.from.id);
  if (!a) return false;
  return a.status === 'creator' || !right || !!a[right];
}
async function gtNeed(env, msg, right, what) {
  if (await gtIsAdmin(env, msg, right)) return true;
  const a = msg.from && (await gtAdmins(env, msg.chat.id)).get(msg.from.id);
  await gtSay(env, msg, a ? `You need the <b>${what}</b> admin right for that.` : 'Only admins can do that.');
  return false;
}
async function gtTargetOrSay(env, msg, args, verb) {
  const t = await gtTarget(env, msg, args);
  if (t && t.user) return t;
  await gtSay(env, msg, t && t.missing
    ? `I don't know who ${esc(t.missing)} is yet. Reply to one of their messages with /${verb} instead.`
    : `Reply to someone's message with /${verb}, or write /${verb} @username.`);
  return null;
}
function gtTgError(r) {
  const d = String(r.description || '');
  if (/not enough rights|CHAT_ADMIN_REQUIRED|have no rights/i.test(d)) return "I'm missing an admin right for that. Make me an admin with that right.";
  if (/user is an administrator|can't remove chat owner|USER_ADMIN_INVALID|participant_id_invalid/i.test(d)) return "I can't do that to an admin.";
  if (/user not found|PARTICIPANT_ID_INVALID/i.test(d)) return "That user isn't in this group.";
  if (/message to delete not found|message can't be deleted/i.test(d)) return "I couldn't delete that message (it may be too old).";
  return 'Telegram said: ' + esc(d || 'unknown error');
}

/* ---------- actions ---------- */
// kind: ban | kick | mute | tban | tmute | unban | unmute. secs: for tban/tmute.
async function gtPunish(env, chatId, userId, kind, secs) {
  const until = secs ? Math.floor(Date.now() / 1000) + secs : 0;
  if (kind === 'ban' || kind === 'tban') return tg(env, 'banChatMember', { chat_id: chatId, user_id: userId, ...(until ? { until_date: until } : {}) });
  if (kind === 'kick') {
    // Remove them with a ban that runs out by itself in a minute (so a kick can never stay a ban), then lift it now and check it's gone.
    const r = await tg(env, 'banChatMember', { chat_id: chatId, user_id: userId, until_date: Math.floor(Date.now() / 1000) + 60 });
    if (!r.ok) return r;
    for (let i = 0; i < 3; i++) {
      if (i) await new Promise((ok) => setTimeout(ok, 1500 * i));
      const un = await tg(env, 'unbanChatMember', { chat_id: chatId, user_id: userId, only_if_banned: true });
      if (!un.ok) { console.error('kick: unban failed', chatId, userId, un.description); continue; }
      const m = await tg(env, 'getChatMember', { chat_id: chatId, user_id: userId });
      if (!(m.ok && m.result.status === 'kicked')) return r;
      console.error('kick: still banned after unban', chatId, userId);
    }
    return { ...r, stillBanned: true };
  }
  if (kind === 'mute' || kind === 'tmute') return tg(env, 'restrictChatMember', { chat_id: chatId, user_id: userId, permissions: GT_NO_PERMS, use_independent_chat_permissions: true, ...(until ? { until_date: until } : {}) });
  if (kind === 'unban') return tg(env, 'unbanChatMember', { chat_id: chatId, user_id: userId, only_if_banned: true });
  if (kind === 'unmute') {
    const c = await tg(env, 'getChat', { chat_id: chatId });
    const perms = (c.ok && c.result.permissions) || { can_send_messages: true };
    return tg(env, 'restrictChatMember', { chat_id: chatId, user_id: userId, permissions: perms, use_independent_chat_permissions: true });
  }
  return { ok: false, description: 'unknown action' };
}
const GT_DONE = { ban: 'banned', tban: 'banned', kick: 'kicked', mute: 'muted', tmute: 'muted', unban: 'unbanned', unmute: 'unmuted' };

async function gtModCmd(env, msg, cmd, args) {
  const base = cmd.replace(/^[sd](?=(ban|kick|mute|warn)$)/, '');
  const quiet = cmd.startsWith('s') && cmd !== base, del = cmd.startsWith('d') && cmd !== base;
  const right = 'can_restrict_members';
  if (!(await gtNeed(env, msg, right, 'Ban users'))) return;
  if (del && !(await gtNeed(env, msg, 'can_delete_messages', 'Delete messages'))) return;
  if (del && !msg.reply_to_message) return gtSay(env, msg, `Reply to the message you want to delete with /${cmd}.`);
  const t = await gtTargetOrSay(env, msg, args, cmd);
  if (!t) return;
  const u = t.user;
  if (u.id === (await gtBotId(env))) return gtSay(env, msg, "I'm not going to do that to myself.");
  if (!['unban', 'unmute'].includes(base) && (await gtAdmins(env, msg.chat.id)).has(u.id)) return gtSay(env, msg, "I can't do that to an admin.");
  let secs = 0, rest = t.rest;
  if (base === 'tban' || base === 'tmute') {
    secs = gtTime(rest[0]);
    if (!secs) return gtSay(env, msg, `Add how long, like <code>/${cmd} @user 30m</code>. Use m, h, d or w (minutes, hours, days, weeks).`);
    rest = rest.slice(1);
  }
  if (base === 'warn') return gtWarn(env, msg, u, rest.join(' '), { quiet, del });
  if (u.chan && base !== 'ban' && base !== 'unban') return gtSay(env, msg, 'For a channel, use /ban or /unban.');
  const r = u.chan
    ? await tg(env, base === 'ban' ? 'banChatSenderChat' : 'unbanChatSenderChat', { chat_id: msg.chat.id, sender_chat_id: u.id })
    : await gtPunish(env, msg.chat.id, u.id, base, secs);
  if (!r.ok) return gtSay(env, msg, gtTgError(r));
  if (del) await tg(env, 'deleteMessage', { chat_id: msg.chat.id, message_id: msg.reply_to_message.message_id });
  if (quiet) return tg(env, 'deleteMessage', { chat_id: msg.chat.id, message_id: msg.message_id });
  const reason = rest.join(' ').trim();
  await gtSay(env, msg, `${gtTag(u)} has been ${GT_DONE[base]}${secs ? ' for ' + gtDur(secs) : ''}.${reason ? '\nReason: ' + esc(reason.slice(0, 300)) : ''}`
    + (r.stillBanned ? '\n⚠️ Telegram didn\'t let me lift the ban right away. It runs out by itself within a minute, then they can join again.' : ''));
}

async function gtWarn(env, msg, u, reason, { quiet, del, auto } = {}) {
  const s = await gtSettings(env, msg.chat.id), chatId = msg.chat.id;
  const row = await db(env, 'SELECT n, reasons FROM warns WHERE chat_id=? AND user_id=?', chatId, u.id).first();
  const reasons = row ? JSON.parse(row.reasons || '[]') : [];
  reasons.push(String(reason || '').slice(0, 200));
  const n = reasons.length;
  if (del && msg.reply_to_message) await tg(env, 'deleteMessage', { chat_id: chatId, message_id: msg.reply_to_message.message_id });
  if (quiet) await tg(env, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id });
  if (n >= s.warn_limit) {
    await db(env, 'DELETE FROM warns WHERE chat_id=? AND user_id=?', chatId, u.id).run();
    const kind = s.warn_mode, secs = kind === 'tban' || kind === 'tmute' ? s.warn_time || 86400 : 0;
    const r = await gtPunish(env, chatId, u.id, kind, secs);
    const text = r.ok
      ? `⚠️ ${gtTag(u)} reached ${n}/${s.warn_limit} warnings and has been ${GT_DONE[kind]}${secs ? ' for ' + gtDur(secs) : ''}.`
      : `⚠️ ${gtTag(u)} reached ${n}/${s.warn_limit} warnings, but I couldn't act: ${gtTgError(r)}`;
    return quiet ? null : tg(env, 'sendMessage', { chat_id: chatId, ...gtWhere(msg), parse_mode: 'HTML', text });
  }
  await db(env, 'INSERT INTO warns (chat_id, user_id, n, reasons) VALUES (?,?,?,?) ON CONFLICT(chat_id, user_id) DO UPDATE SET n=excluded.n, reasons=excluded.reasons',
    chatId, u.id, n, JSON.stringify(reasons)).run();
  if (quiet) return;
  const text = `⚠️ ${gtTag(u)} has ${n}/${s.warn_limit} warnings${auto ? ' (' + esc(auto) + ')' : ''}.${reason ? '\nReason: ' + esc(String(reason).slice(0, 200)) : ''}`;
  return tg(env, 'sendMessage', { chat_id: chatId, ...gtWhere(msg), parse_mode: 'HTML', text,
    reply_markup: { inline_keyboard: [[{ text: 'Remove warning (admins)', callback_data: `gtw:${u.id}` }]] } });
}

/* ---------- notes and filters: text or one piece of media ---------- */
// Read what to save from the command's own text (after skip words) or from the replied-to message.
function gtContent(msg, skipWords) {
  const r = msg.reply_to_message;
  const text = msg.text || '', ents = msg.entities || [];
  // the part of the command message after the first skipWords words, keeping its formatting
  let at = 0;
  for (let i = 0; i < skipWords; i++) { const m = /^\s*\S+/.exec(text.slice(at)); if (!m) { at = text.length; break; } at += m[0].length; }
  while (at < text.length && /\s/.test(text[at])) at++;
  const own = text.slice(at);
  const shifted = ents.filter((e) => e.offset >= at).map((e) => ({ ...e, offset: e.offset - at }));
  if (own.trim()) return { kind: 'text', text: toHtml(own, shifted), file_id: null };
  if (!r) return null;
  const media = [['photo', r.photo && r.photo[r.photo.length - 1].file_id], ['video', r.video && r.video.file_id], ['animation', r.animation && r.animation.file_id],
    ['document', r.document && !r.animation && r.document.file_id], ['sticker', r.sticker && r.sticker.file_id], ['audio', r.audio && r.audio.file_id],
    ['voice', r.voice && r.voice.file_id], ['video_note', r.video_note && r.video_note.file_id]].find((x) => x[1]);
  const cap = r.caption ? toHtml(r.caption, r.caption_entities || []) : '';
  if (media) return { kind: media[0], text: cap, file_id: media[1] };
  if (r.text) return { kind: 'text', text: toHtml(r.text, r.entities || []), file_id: null };
  return null;
}
async function gtSend(env, chatId, where, item, replyTo, fill) {
  const text = fill ? fill(item.text || '') : item.text || '';
  const base = { chat_id: chatId, ...where, ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}) };
  if (item.kind === 'text') return tg(env, 'sendMessage', { ...base, parse_mode: 'HTML', text, link_preview_options: { is_disabled: true } });
  const method = { photo: 'sendPhoto', video: 'sendVideo', animation: 'sendAnimation', document: 'sendDocument', sticker: 'sendSticker', audio: 'sendAudio', voice: 'sendVoice', video_note: 'sendVideoNote' }[item.kind];
  const field = item.kind;
  return tg(env, method, { ...base, [field]: item.file_id, ...(text && !['sticker', 'video_note'].includes(item.kind) ? { caption: text, parse_mode: 'HTML' } : {}) });
}
async function gtFilters(env, chatId) {
  const hit = gtCached('f' + chatId, 60000);
  if (hit) return hit;
  const { results } = await db(env, 'SELECT trig, kind, text, file_id FROM filters WHERE chat_id=?', chatId).all();
  return gtPut('f' + chatId, results);
}
function gtWordRe(w) { return new RegExp('(^|[^\\p{L}\\p{N}_])' + w.replace(/[.*+?^${}()|[\]\\]/g, '\\$&').replace(/\\\*/g, '\\S*') + '(?=$|[^\\p{L}\\p{N}_])', 'iu'); }

/* ---------- the commands ---------- */
async function gtCommand(env, msg, ctx, cmd, args, s) {
  const chatId = msg.chat.id, uFrom = msg.from || {};
  const onOff = (v) => (/^(on|yes|true|1|enable)$/i.test(v || '') ? 1 : /^(off|no|false|0|disable)$/i.test(v || '') ? 0 : null);
  switch (cmd) {
    case 'help': {   // the list itself is only sent in private
      const bot = await kvGet(env, 'bot_username');
      return gtSay(env, msg, 'Tap below to see every command in a private chat with me.', { reply_markup: { inline_keyboard: [[{ text: '📖 Open help', url: `https://t.me/${bot}?start=help` }]] } });
    }
    case 'id': {
      const r = msg.reply_to_message;
      const lines = [`This chat: <code>${chatId}</code>`];
      if (msg.from) lines.push(`You: <code>${msg.from.id}</code>`);
      if (r && r.from && !r.forum_topic_created) lines.push(`${esc(gtName(r.from))}: <code>${r.from.id}</code>`);
      if (r && r.forward_origin && r.forward_origin.sender_user) lines.push(`Forwarded from ${esc(gtName(r.forward_origin.sender_user))}: <code>${r.forward_origin.sender_user.id}</code>`);
      return gtSay(env, msg, lines.join('\n'));
    }
    case 'info': {
      const t = (await gtTarget(env, msg, args)) || { user: msg.from };
      if (!t.user) return gtSay(env, msg, `I don't know who ${esc(t.missing)} is yet.`);
      const u = t.user;
      const m = await tg(env, 'getChatMember', { chat_id: chatId, user_id: u.id });
      const w = await db(env, 'SELECT n FROM warns WHERE chat_id=? AND user_id=?', chatId, u.id).first();
      const ap = await db(env, 'SELECT 1 AS x FROM approved WHERE chat_id=? AND user_id=?', chatId, u.id).first();
      const st = m.ok ? { creator: 'Owner', administrator: 'Admin', member: 'Member', restricted: 'Restricted', left: 'Not in the group', kicked: 'Banned' }[m.result.status] : '?';
      const mu = m.ok ? m.result.user : u;
      return gtSay(env, msg, [`👤 ${gtTag(mu)}`, `ID: <code>${u.id}</code>`, mu.username ? `Username: @${esc(mu.username)}` : null, `Status: ${st}`,
        `Warnings: ${w ? w.n : 0}/${s.warn_limit}`, ap ? 'Approved ✅' : null].filter(Boolean).join('\n'));
    }
    case 'adminlist': {
      const admins = [...(await gtAdmins(env, chatId)).values()].filter((a) => !a.user.is_bot && !a.is_anonymous);
      return gtSay(env, msg, `👮 <b>Admins in ${esc(msg.chat.title || 'this group')}</b>\n` +
        admins.map((a) => `${a.status === 'creator' ? '👑' : '•'} ${esc(gtName(a.user))}${a.custom_title ? ' <i>(' + esc(a.custom_title) + ')</i>' : ''}`).join('\n'));
    }
    case 'admincache': {
      if (!(await gtNeed(env, msg, null))) return;
      await gtAdmins(env, chatId, true);
      return gtSay(env, msg, '✅ Admin list refreshed.');
    }
    case 'promote': case 'demote': {
      if (!(await gtNeed(env, msg, 'can_promote_members', 'Add new admins'))) return;
      const t = await gtTargetOrSay(env, msg, args, cmd); if (!t) return;
      const up = cmd === 'promote';
      const r = await tg(env, 'promoteChatMember', { chat_id: chatId, user_id: t.user.id, can_delete_messages: up, can_restrict_members: up, can_pin_messages: up,
        can_invite_users: up, can_manage_video_chats: up, can_change_info: false, can_promote_members: false, can_manage_chat: up });
      if (!r.ok) return gtSay(env, msg, gtTgError(r));
      gtCache.delete('a' + chatId);
      if (up && t.rest.length) await tg(env, 'setChatAdministratorCustomTitle', { chat_id: chatId, user_id: t.user.id, custom_title: t.rest.join(' ').slice(0, 16) });
      return gtSay(env, msg, up ? `⭐ ${gtTag(t.user)} is now an admin.` : `${gtTag(t.user)} is no longer an admin.`);
    }
    case 'kickme': {
      if (!msg.from) return;
      if ((await gtAdmins(env, chatId)).has(msg.from.id)) return gtSay(env, msg, "You're an admin, so I can't kick you.");
      const r = await gtPunish(env, chatId, msg.from.id, 'kick');
      return gtSay(env, msg, r.ok ? `👋 ${gtTag(msg.from)} left.` : gtTgError(r));
    }
    case 'ban': case 'sban': case 'dban': case 'tban': case 'unban': case 'kick': case 'skick': case 'dkick':
    case 'mute': case 'smute': case 'dmute': case 'tmute': case 'unmute': case 'warn': case 'swarn': case 'dwarn':
      return gtModCmd(env, msg, cmd, args);
    case 'warns': {
      const t = (await gtTarget(env, msg, args)) || { user: msg.from };
      if (!t.user) return gtSay(env, msg, `I don't know who ${esc(t.missing)} is yet.`);
      const row = await db(env, 'SELECT reasons FROM warns WHERE chat_id=? AND user_id=?', chatId, t.user.id).first();
      const list = row ? JSON.parse(row.reasons || '[]') : [];
      if (!list.length) return gtSay(env, msg, `${gtTag(t.user)} has no warnings.`);
      return gtSay(env, msg, `⚠️ ${gtTag(t.user)} has ${list.length}/${s.warn_limit} warnings:\n` + list.map((r, i) => `${i + 1}. ${r ? esc(r) : '<i>no reason</i>'}`).join('\n'));
    }
    case 'rmwarn': case 'resetwarn': {
      if (!(await gtNeed(env, msg, 'can_restrict_members', 'Ban users'))) return;
      const t = await gtTargetOrSay(env, msg, args, cmd); if (!t) return;
      const row = await db(env, 'SELECT reasons FROM warns WHERE chat_id=? AND user_id=?', chatId, t.user.id).first();
      const list = row ? JSON.parse(row.reasons || '[]') : [];
      if (!list.length) return gtSay(env, msg, `${gtTag(t.user)} has no warnings.`);
      if (cmd === 'resetwarn' || list.length === 1) await db(env, 'DELETE FROM warns WHERE chat_id=? AND user_id=?', chatId, t.user.id).run();
      else await db(env, 'UPDATE warns SET n=?, reasons=? WHERE chat_id=? AND user_id=?', list.length - 1, JSON.stringify(list.slice(0, -1)), chatId, t.user.id).run();
      return gtSay(env, msg, cmd === 'resetwarn' ? `✅ ${gtTag(t.user)}'s warnings are cleared.` : `✅ Removed a warning. ${gtTag(t.user)} has ${list.length - 1}/${s.warn_limit}.`);
    }
    case 'warnlimit': {
      if (!args[0]) return gtSay(env, msg, `People get ${s.warn_limit} warnings before action. Change it with <code>/warnlimit 5</code>.`);
      if (!(await gtNeed(env, msg, 'can_restrict_members', 'Ban users'))) return;
      const n = Number(args[0]);
      if (!(n >= 1 && n <= 50)) return gtSay(env, msg, 'Pick a number from 1 to 50.');
      await gtSave(env, chatId, { warn_limit: Math.round(n) });
      return gtSay(env, msg, `✅ The warning limit is now ${Math.round(n)}.`);
    }
    case 'warnmode': case 'setfloodmode': case 'blocklistmode': {
      const [field, tfield, allowed] = { warnmode: ['warn_mode', 'warn_time', GT_ACTIONS], setfloodmode: ['flood_mode', 'flood_time', GT_ACTIONS], blocklistmode: ['bl_mode', 'bl_time', GT_BL_ACTIONS] }[cmd];
      const mode = String(args[0] || '').toLowerCase();
      if (!mode) return gtSay(env, msg, `Right now: <b>${s[field]}</b>${s[tfield] ? ' for ' + gtDur(s[tfield]) : ''}. Options: ${allowed.join(', ')}. For tban/tmute add a time, like <code>/${cmd} tmute 1h</code>.`);
      if (!(await gtNeed(env, msg, 'can_restrict_members', 'Ban users'))) return;
      if (!allowed.includes(mode)) return gtSay(env, msg, `Use one of: ${allowed.join(', ')}.`);
      const secs = mode === 'tban' || mode === 'tmute' ? gtTime(args[1]) : 0;
      if ((mode === 'tban' || mode === 'tmute') && !secs) return gtSay(env, msg, `Add how long, like <code>/${cmd} ${mode} 1h</code>.`);
      await gtSave(env, chatId, { [field]: mode, [tfield]: secs });
      return gtSay(env, msg, `✅ Set to <b>${mode}</b>${secs ? ' for ' + gtDur(secs) : ''}.`);
    }
    case 'purge': case 'spurge': case 'del': {
      if (!(await gtNeed(env, msg, 'can_delete_messages', 'Delete messages'))) return;
      const r = msg.reply_to_message;
      if (!r || r.forum_topic_created) return gtSay(env, msg, `Reply to a message with /${cmd}.`);
      if (cmd === 'del') { await tg(env, 'deleteMessages', { chat_id: chatId, message_ids: [r.message_id, msg.message_id] }); return; }
      const ids = [];
      for (let i = r.message_id; i <= msg.message_id && ids.length < 1000; i++) ids.push(i);
      for (let i = 0; i < ids.length; i += 100) await tg(env, 'deleteMessages', { chat_id: chatId, message_ids: ids.slice(i, i + 100) });
      if (cmd === 'spurge') return;
      const done = await tg(env, 'sendMessage', { chat_id: chatId, ...gtWhere(msg), text: `🧹 Purged ${ids.length} messages.` });
      if (done.ok && ctx) ctx.waitUntil(new Promise((ok) => setTimeout(ok, 5000)).then(() => tg(env, 'deleteMessage', { chat_id: chatId, message_id: done.result.message_id })));
      return;
    }
    case 'pin': {
      if (!(await gtNeed(env, msg, 'can_pin_messages', 'Pin messages'))) return;
      const r = msg.reply_to_message;
      if (!r || r.forum_topic_created) return gtSay(env, msg, 'Reply to the message you want to pin with /pin.');
      const loud = /^(loud|notify|violent)$/i.test(args[0] || '');
      const p = await tg(env, 'pinChatMessage', { chat_id: chatId, message_id: r.message_id, disable_notification: !loud });
      return p.ok ? null : gtSay(env, msg, gtTgError(p));
    }
    case 'unpin': case 'unpinall': {
      if (!(await gtNeed(env, msg, 'can_pin_messages', 'Pin messages'))) return;
      const r = msg.reply_to_message && !msg.reply_to_message.forum_topic_created ? msg.reply_to_message : null;
      const p = cmd === 'unpinall' ? await tg(env, 'unpinAllChatMessages', { chat_id: chatId })
        : await tg(env, 'unpinChatMessage', { chat_id: chatId, ...(r ? { message_id: r.message_id } : {}) });
      return gtSay(env, msg, p.ok ? (cmd === 'unpinall' ? '📌 Unpinned everything.' : '📌 Unpinned.') : gtTgError(p));
    }
    case 'pinned': {
      const c = await tg(env, 'getChat', { chat_id: chatId });
      const p = c.ok && c.result.pinned_message;
      if (!p) return gtSay(env, msg, 'Nothing is pinned.');
      const link = msg.chat.username ? `https://t.me/${msg.chat.username}/${p.message_id}` : `https://t.me/c/${String(chatId).replace(/^-100/, '')}/${p.message_id}`;
      return gtSay(env, msg, `📌 <a href="${link}">The pinned message</a>`);
    }
    case 'save': {
      if (!(await gtNeed(env, msg, null))) return;
      const name = String(args[0] || '').toLowerCase().replace(/^#/, '');
      if (!/^[\p{L}\p{N}_-]{1,40}$/u.test(name)) return gtSay(env, msg, 'Save a note like this: <code>/save name the text</code>, or reply to a message with <code>/save name</code>.');
      const c = gtContent(msg, 2);
      if (!c) return gtSay(env, msg, 'Add the note text after the name, or reply to a message.');
      await db(env, 'INSERT INTO notes (chat_id, name, kind, text, file_id) VALUES (?,?,?,?,?) ON CONFLICT(chat_id, name) DO UPDATE SET kind=excluded.kind, text=excluded.text, file_id=excluded.file_id',
        chatId, name, c.kind, c.text, c.file_id).run();
      return gtSay(env, msg, `📝 Saved <b>#${esc(name)}</b>. Get it with <code>/get ${esc(name)}</code> or <code>#${esc(name)}</code>.`);
    }
    case 'get': {
      const name = String(args[0] || '').toLowerCase().replace(/^#/, '');
      return gtNote(env, msg, name, true);
    }
    case 'notes': {
      const { results } = await db(env, 'SELECT name FROM notes WHERE chat_id=? ORDER BY name', chatId).all();
      return gtSay(env, msg, results.length ? `📝 <b>Notes</b>\n${results.map((n) => '• <code>#' + esc(n.name) + '</code>').join('\n')}\n\nGet one with /get name or #name.` : 'No notes yet. Admins can add one with /save.');
    }
    case 'clear': {
      if (!(await gtNeed(env, msg, null))) return;
      const name = String(args[0] || '').toLowerCase().replace(/^#/, '');
      const r = await db(env, 'DELETE FROM notes WHERE chat_id=? AND name=?', chatId, name).run();
      return gtSay(env, msg, r.meta.changes ? `🗑 Deleted #${esc(name)}.` : 'There is no note with that name.');
    }
    case 'filter': {
      if (!(await gtNeed(env, msg, null))) return;
      const text = msg.text || '';
      const after = text.replace(/^\/\S+\s*/, '');
      const q = /^"([^"]{1,100})"/.exec(after);
      const trig = (q ? q[1] : (after.split(/\s+/)[0] || '')).trim().toLowerCase();
      if (!trig) return gtSay(env, msg, 'Add a filter like this: <code>/filter hello Hi there!</code> or <code>/filter "good morning" Morning!</code>, or reply to a message with <code>/filter word</code>.');
      const skip = 1 + (q ? q[0].split(/\s+/).length : 1);
      const c = gtContent(msg, skip);
      if (!c) return gtSay(env, msg, 'Add what I should reply after the word, or reply to a message.');
      const n = await db(env, 'SELECT COUNT(*) AS n FROM filters WHERE chat_id=?', chatId).first();
      if (n.n >= 150) return gtSay(env, msg, 'This group has 150 filters already. Remove some with /stop first.');
      await db(env, 'INSERT INTO filters (chat_id, trig, kind, text, file_id) VALUES (?,?,?,?,?) ON CONFLICT(chat_id, trig) DO UPDATE SET kind=excluded.kind, text=excluded.text, file_id=excluded.file_id',
        chatId, trig, c.kind, c.text, c.file_id).run();
      gtCache.delete('f' + chatId);
      return gtSay(env, msg, `✅ When someone says <b>${esc(trig)}</b>, I'll reply.`);
    }
    case 'filters': {
      const list = await gtFilters(env, chatId);
      return gtSay(env, msg, list.length ? `💬 <b>Filters</b>\n${list.map((f) => '• <code>' + esc(f.trig) + '</code>').join('\n')}` : 'No filters yet. Admins can add one with /filter.');
    }
    case 'stop': case 'stopall': {
      if (!(await gtNeed(env, msg, null))) return;
      if (cmd === 'stopall') {
        const a = (await gtAdmins(env, chatId)).get(uFrom.id);
        if (!(msg.sender_chat && msg.sender_chat.id === chatId) && (!a || a.status !== 'creator')) return gtSay(env, msg, 'Only the group owner can remove every filter.');
        await db(env, 'DELETE FROM filters WHERE chat_id=?', chatId).run();
        gtCache.delete('f' + chatId);
        return gtSay(env, msg, '🗑 All filters removed.');
      }
      const trig = String((msg.text || '').replace(/^\/\S+\s*/, '')).replace(/^"|"$/g, '').trim().toLowerCase();
      const r = await db(env, 'DELETE FROM filters WHERE chat_id=? AND trig=?', chatId, trig).run();
      gtCache.delete('f' + chatId);
      return gtSay(env, msg, r.meta.changes ? `🗑 Stopped the filter <b>${esc(trig)}</b>.` : 'There is no filter like that. See /filters.');
    }
    case 'welcome': case 'goodbye': {
      const on = onOff(args[0]), f = cmd === 'welcome' ? 'welcome' : 'goodbye';
      if (on === null) {
        const text = s[f] || (f === 'welcome' ? GT_DEFAULT_WELCOME : GT_DEFAULT_GOODBYE);
        await gtSay(env, msg, `${f === 'welcome' ? 'Welcome' : 'Goodbye'} messages are <b>${s[f + '_on'] ? 'on' : 'off'}</b>. Turn them ${s[f + '_on'] ? 'off' : 'on'} with <code>/${cmd} ${s[f + '_on'] ? 'off' : 'on'}</code>. It looks like this:`);
        return tg(env, 'sendMessage', { chat_id: chatId, ...gtWhere(msg), parse_mode: 'HTML', text: gtFill(text, uFrom.id ? uFrom : { id: 0, first_name: 'Someone' }, msg.chat) });
      }
      if (!(await gtNeed(env, msg, 'can_change_info', 'Change group info'))) return;
      await gtSave(env, chatId, { [f + '_on']: on });
      return gtSay(env, msg, `✅ ${f === 'welcome' ? 'Welcome' : 'Goodbye'} messages are ${on ? 'on' : 'off'}.`);
    }
    case 'setwelcome': case 'setgoodbye': case 'setrules': {
      if (!(await gtNeed(env, msg, 'can_change_info', 'Change group info'))) return;
      const c = gtContent(msg, 1);
      if (!c || c.kind !== 'text') return gtSay(env, msg, `Write the text after the command, or reply to a text message. ${cmd === 'setrules' ? '' : 'You can use {first}, {last}, {fullname}, {username}, {mention}, {id} and {chatname}.'}`);
      const f = { setwelcome: 'welcome', setgoodbye: 'goodbye', setrules: 'rules' }[cmd];
      if (c.text.length > 3500) return gtSay(env, msg, 'That is too long (the most is 3500 characters).');
      await gtSave(env, chatId, { [f]: c.text, ...(f === 'rules' ? {} : { [f + '_on']: 1 }) });
      return gtSay(env, msg, f === 'rules' ? '✅ Rules saved. Anyone can see them with /rules.' : `✅ ${f === 'welcome' ? 'Welcome' : 'Goodbye'} message saved and turned on.`);
    }
    case 'resetwelcome': case 'resetgoodbye': case 'resetrules': {
      if (!(await gtNeed(env, msg, 'can_change_info', 'Change group info'))) return;
      const f = { resetwelcome: 'welcome', resetgoodbye: 'goodbye', resetrules: 'rules' }[cmd];
      await gtSave(env, chatId, { [f]: '' });
      return gtSay(env, msg, f === 'rules' ? '✅ Rules removed.' : `✅ The ${f} message is back to the default.`);
    }
    case 'cleanwelcome': case 'cleanservice': case 'reports': {
      const f = { cleanwelcome: 'clean_welcome', cleanservice: 'clean_service', reports: 'reports' }[cmd];
      const on = onOff(args[0]);
      if (on === null) return gtSay(env, msg, `It's <b>${s[f] ? 'on' : 'off'}</b>. Use <code>/${cmd} on</code> or <code>/${cmd} off</code>.`);
      if (!(await gtNeed(env, msg, cmd === 'reports' ? null : 'can_delete_messages', 'Delete messages'))) return;
      await gtSave(env, chatId, { [f]: on });
      return gtSay(env, msg, `✅ ${on ? 'On' : 'Off'}.`);
    }
    case 'kicklinks': {
      // Admins only, and quietly: anyone else gets no reply. The command and the reply both go away after 5 seconds.
      const tidy = (ids) => { const p = new Promise((ok) => setTimeout(ok, 5000)).then(() => tg(env, 'deleteMessages', { chat_id: chatId, message_ids: ids })).catch(() => {}); if (ctx) ctx.waitUntil(p); };
      if (!(await gtIsAdmin(env, msg, null))) { tidy([msg.message_id]); return; }
      const say = async (html) => { const r = await gtSay(env, msg, html); tidy(r && r.ok ? [msg.message_id, r.result.message_id] : [msg.message_id]); };
      const a = String(args[0] || '').toLowerCase(), on = onOff(a);
      const now = () => `Kick links are <b>${s.kl_on ? 'on' : 'off'}</b> (${s.kl_mode === 'delete' ? 'the link is deleted and a card posted' : 'a card is posted as a reply'}).`;
      if (on === null && a !== 'delete' && a !== 'reply') return say(now() + '\nUse <code>/kicklinks on</code>, <code>off</code>, <code>delete</code> or <code>reply</code>.');
      const patch = on !== null ? { kl_on: on } : { kl_on: 1, kl_mode: a };
      const s2 = await gtSave(env, chatId, patch);
      let warn = '';
      if (s2.kl_on && s2.kl_mode === 'delete') {
        const me = await tg(env, 'getChatMember', { chat_id: chatId, user_id: await gtBotId(env) });
        if (!(me.ok && me.result.status === 'administrator' && me.result.can_delete_messages)) warn = "\n⚠️ I can't delete messages here, so I'll reply under links instead. Make me an admin with <b>Delete messages</b>.";
      }
      return say('✅ ' + (s2.kl_on ? `Kick links are on: ${s2.kl_mode === 'delete' ? 'I delete the link and post a card instead' : 'I reply under links with a card'}.` : 'Kick links are off.') + warn);
    }
    case 'rules': {
      if (!s.rules) return gtSay(env, msg, 'This group has no rules set. Admins can add them with /setrules.');
      return gtSay(env, msg, `📜 <b>Rules of ${esc(msg.chat.title || 'this group')}</b>\n\n${s.rules}`);
    }
    case 'lock': case 'unlock': {
      if (!(await gtNeed(env, msg, 'can_delete_messages', 'Delete messages'))) return;
      const types = args.map((a) => a.toLowerCase()).filter(Boolean);
      const bad = types.filter((t) => !GT_LOCKS[t]);
      if (!types.length || bad.length) return gtSay(env, msg, `${bad.length ? `I don't know: ${esc(bad.join(', '))}. ` : ''}Use one or more of: ${Object.keys(GT_LOCKS).join(', ')}.`);
      const set = new Set(s.locks);
      for (const t of types) cmd === 'lock' ? set.add(t) : set.delete(t);
      await gtSave(env, chatId, { locks: [...set] });
      return gtSay(env, msg, `${cmd === 'lock' ? '🔒 Locked' : '🔓 Unlocked'}: ${types.map((t) => GT_LOCK_INFO[t]).join(', ')}.${cmd === 'lock' ? ' Admins and approved users are not affected.' : ''}`);
    }
    case 'locks': return gtSay(env, msg, s.locks.length ? `🔒 <b>Locked</b>\n${s.locks.map((t) => `• ${t} (${GT_LOCK_INFO[t]})`).join('\n')}` : 'Nothing is locked.');
    case 'locktypes': return gtSay(env, msg, `🔒 <b>Things you can lock</b>\n${Object.entries(GT_LOCK_INFO).map(([k, v]) => `• <code>${k}</code>: ${v}`).join('\n')}`);
    case 'flood': return gtSay(env, msg, s.flood ? `Antiflood is on: more than ${s.flood} messages in a row gets a <b>${s.flood_mode}</b>${s.flood_time ? ' for ' + gtDur(s.flood_time) : ''}.` : 'Antiflood is off. Turn it on with <code>/setflood 7</code>.');
    case 'setflood': {
      if (!(await gtNeed(env, msg, 'can_restrict_members', 'Ban users'))) return;
      const v = String(args[0] || '').toLowerCase();
      const n = /^(off|no|0)$/.test(v) ? 0 : Number(v);
      if (!(n === 0 || (n >= 3 && n <= 100))) return gtSay(env, msg, 'Use a number from 3 to 100, or <code>off</code>.');
      await gtSave(env, chatId, { flood: Math.round(n) });
      return gtSay(env, msg, n ? `✅ Antiflood is on: more than ${Math.round(n)} messages in a row gets a ${s.flood_mode}.` : '✅ Antiflood is off.');
    }
    case 'addblocklist': case 'rmblocklist': {
      if (!(await gtNeed(env, msg, 'can_delete_messages', 'Delete messages'))) return;
      const raw = (msg.text || '').replace(/^\/\S+\s*/, '');
      const words = raw.split(/\n|,/).map((w) => w.trim().toLowerCase().replace(/^"|"$/g, '')).filter((w) => w && w.length <= 60);
      if (!words.length) return gtSay(env, msg, `Write the words after the command, one per line or separated by commas. Use * as a wildcard, like <code>/${cmd} spam*</code>.`);
      const set = new Set(s.bl);
      for (const w of words) cmd === 'addblocklist' ? set.add(w) : set.delete(w);
      if (set.size > 300) return gtSay(env, msg, 'The blocklist can have up to 300 entries.');
      await gtSave(env, chatId, { bl: [...set] });
      return gtSay(env, msg, cmd === 'addblocklist' ? `🚫 Added ${words.length} to the blocklist. Mode: <b>${s.bl_mode}</b> (change it with /blocklistmode).` : `✅ Removed ${words.length} from the blocklist.`);
    }
    case 'blocklist': return gtSay(env, msg, s.bl.length ? `🚫 <b>Blocklist</b> (mode: ${s.bl_mode})\n${s.bl.map((w) => '• <code>' + esc(w) + '</code>').join('\n')}` : 'The blocklist is empty.');
    case 'unblocklistall': {
      if (!(await gtNeed(env, msg, 'can_delete_messages', 'Delete messages'))) return;
      await gtSave(env, chatId, { bl: [] });
      return gtSay(env, msg, '✅ The blocklist is cleared.');
    }
    case 'approve': case 'unapprove': {
      if (!(await gtNeed(env, msg, 'can_restrict_members', 'Ban users'))) return;
      const t = await gtTargetOrSay(env, msg, args, cmd); if (!t) return;
      if (cmd === 'approve') await db(env, 'INSERT OR REPLACE INTO approved (chat_id, user_id, name, at) VALUES (?,?,?,?)', chatId, t.user.id, gtName(t.user), Date.now()).run();
      else await db(env, 'DELETE FROM approved WHERE chat_id=? AND user_id=?', chatId, t.user.id).run();
      gtCache.delete('ap' + chatId);
      return gtSay(env, msg, cmd === 'approve' ? `✅ ${gtTag(t.user)} is approved: locks, the blocklist and antiflood won't affect them.` : `${gtTag(t.user)} is no longer approved.`);
    }
    case 'approved': {
      if (!(await gtNeed(env, msg, null))) return;
      const { results } = await db(env, 'SELECT user_id, name FROM approved WHERE chat_id=? ORDER BY at', chatId).all();
      return gtSay(env, msg, results.length ? `✅ <b>Approved</b>\n${results.map((r) => '• ' + gtTag({ id: r.user_id, first_name: r.name })).join('\n')}` : 'Nobody is approved.');
    }
    case 'approval': {
      const t = (await gtTarget(env, msg, args)) || { user: msg.from };
      if (!t.user) return gtSay(env, msg, `I don't know who ${esc(t.missing)} is yet.`);
      const ap = await db(env, 'SELECT 1 AS x FROM approved WHERE chat_id=? AND user_id=?', chatId, t.user.id).first();
      return gtSay(env, msg, `${gtTag(t.user)} is ${ap ? '' : 'not '}approved.`);
    }
    case 'report': return gtReport(env, msg, s);
    case 'disable': case 'enable': {
      if (!(await gtNeed(env, msg, null))) return;
      const names = args.map((a) => a.toLowerCase().replace(/^\//, ''));
      const bad = names.filter((n) => !GT_INFO[n] || GT_ALWAYS_ON.has(n));
      if (!names.length || bad.length) return gtSay(env, msg, `${bad.length ? `Can't ${cmd}: ${esc(bad.join(', '))}. ` : ''}Write the commands, like <code>/${cmd} kickme execute</code>. See /disabled for what's off.`);
      const off = new Set(s.off);
      for (const n of names) cmd === 'disable' ? off.add(n) : off.delete(n);
      await gtSave(env, chatId, { off: [...off] });
      return gtSay(env, msg, `${cmd === 'disable' ? '⛔ Turned off' : '✅ Turned on'}: ${names.map((n) => '/' + n).join(' ')}`);
    }
    case 'disabled': return gtSay(env, msg, s.off.length ? `⛔ <b>Off in this group</b>: ${s.off.map((n) => '/' + n).join(' ')}` : 'Every command is on.');
    case 'settings': {
      if (!(await gtNeed(env, msg, null))) return;
      const bot = await kvGet(env, 'bot_username');
      return gtSay(env, msg, '⚙️ Group settings open in a private chat with me, so only you see them.',
        { reply_markup: { inline_keyboard: [[{ text: '⚙️ Open group settings', url: `https://t.me/${bot}?start=gs${chatId}` }]] } });
    }
  }
}

// The full list for /help in private: every group command with what it does
function gtHelpText() {
  const sections = {};
  for (const [name, sec, who, desc] of GT_CMDS) if (name !== 'execute') (sections[sec] ||= []).push(`/${name}${who === 'admin' ? ' 🔒' : ''}: ${esc(desc)}`);
  return '🛠 <b>ToolBot group commands</b>\n🔒 = group admins only\n\n' +
    Object.entries(sections).map(([sec, l]) => `<b>${sec}</b>\n${l.join('\n')}`).join('\n\n') +
    '\n\n<b>Tips</b>\nReply to someone\'s message to use a command on them, or write their @username.\nTimes: 30m, 2h, 1d, 1w.\nIn a group, /settings opens switches to turn any command on or off, plus all the settings.\nI need to be an admin (ban, delete and pin rights) for most of these.';
}

async function gtNote(env, msg, name, sayMissing) {
  const n = name && await db(env, 'SELECT kind, text, file_id FROM notes WHERE chat_id=? AND name=?', msg.chat.id, name).first();
  if (!n) return sayMissing ? gtSay(env, msg, name ? `There's no note called #${esc(name)}. See /notes.` : 'Which note? Like <code>/get rules</code>.') : null;
  const replyTo = msg.reply_to_message && !msg.reply_to_message.forum_topic_created ? msg.reply_to_message.message_id : msg.message_id;
  return gtSend(env, msg.chat.id, gtWhere(msg), n, replyTo, (t) => gtFill(t, msg.from || { id: 0 }, msg.chat));
}

async function gtReport(env, msg, s) {
  if (!s.reports) return;
  const r = msg.reply_to_message;
  if (!r || r.forum_topic_created) return gtSay(env, msg, 'Reply to the message you want to report.');
  if (msg.from && (await gtAdmins(env, msg.chat.id)).has(msg.from.id)) return gtSay(env, msg, "You're an admin. You can deal with it yourself 🙂");
  const admins = [...(await gtAdmins(env, msg.chat.id)).values()].filter((a) => !a.user.is_bot && !a.is_anonymous);
  const pings = admins.map((a) => `<a href="tg://user?id=${a.user.id}">\u200b</a>`).join('');
  return tg(env, 'sendMessage', { chat_id: msg.chat.id, ...gtWhere(msg), parse_mode: 'HTML',
    reply_parameters: { message_id: r.message_id, allow_sending_without_reply: true },
    text: `🚨 Reported ${r.from ? gtTag(r.from) : 'this message'} to the admins.${pings}` });
}

// Act on someone automatically (flood, blocklist). Returns the text to post.
async function gtAuto(env, msg, kind, secs, why) {
  const u = msg.from;
  if (kind === 'warn') { await gtWarn(env, msg, u, why, { auto: why }); return null; }
  if (kind === 'delete') return null;
  const r = await gtPunish(env, msg.chat.id, u.id, kind, kind === 'tban' || kind === 'tmute' ? secs || 3600 : 0);
  return r.ok ? `${gtTag(u)} has been ${GT_DONE[kind]}${secs && (kind === 'tban' || kind === 'tmute') ? ' for ' + gtDur(secs) : ''} (${esc(why)}).` : null;
}

const gtFlood = new Map(); // chat id -> { user, n }

// Someone joined: remove bots added by non-admins when bots are locked, welcome people.
async function gtJoined(env, msg, s) {
  const chatId = msg.chat.id;
  const adderAdmin = msg.from && ((await gtAdmins(env, chatId)).has(msg.from.id) || msg.from.id === (await gtBotId(env)));
  let welcomed = false;
  for (const u of msg.new_chat_members) {
    if (u.id === (await gtBotId(env))) continue;
    if (u.is_bot) {
      if (s.locks.includes('bot') && !adderAdmin) await gtPunish(env, chatId, u.id, 'kick');
      continue;
    }
    await gtSeen(env, u);
    if (!s.welcome_on || welcomed) continue;
    welcomed = true;
    const sent = await tg(env, 'sendMessage', { chat_id: chatId, ...gtWhere(msg), parse_mode: 'HTML', link_preview_options: { is_disabled: true },
      text: gtFill(s.welcome || GT_DEFAULT_WELCOME, u, msg.chat), ...(s.rules ? { reply_markup: { inline_keyboard: [[{ text: '📜 Rules', callback_data: 'gtr' }]] } } : {}) });
    if (sent.ok && s.clean_welcome) {
      if (s.last_welcome) await tg(env, 'deleteMessage', { chat_id: chatId, message_id: s.last_welcome });
      await gtSave(env, chatId, { last_welcome: sent.result.message_id });
    }
  }
}

// Every group message comes through here first. Returns true if it was dealt with.
async function gtMessage(env, msg, ctx) {
  if (!['group', 'supergroup'].includes(msg.chat.type)) return false;
  const chatId = msg.chat.id, s = await gtSettings(env, chatId);
  if (msg.from) await gtSeen(env, msg.from);

  // service messages
  if (msg.new_chat_members) {
    await gtJoined(env, msg, s);
    if (s.clean_service) await tg(env, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id });
    return true;
  }
  if (msg.left_chat_member) {
    const u = msg.left_chat_member;
    if (s.goodbye_on && !u.is_bot) await tg(env, 'sendMessage', { chat_id: chatId, ...gtWhere(msg), parse_mode: 'HTML', text: gtFill(s.goodbye || GT_DEFAULT_GOODBYE, u, msg.chat) });
    if (s.clean_service) await tg(env, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id });
    return true;
  }

  const text = msg.text || msg.caption || '';
  const m = /^\/([A-Za-z0-9_]{1,32})(?:@([A-Za-z0-9_]+))?(?:\s|$)/.exec(msg.text || '');
  const forOtherBot = m && m[2] && m[2].toLowerCase() !== (await gtBotName(env));

  // rules for everyone who isn't an admin or approved
  const sender = msg.from && !(msg.sender_chat && msg.sender_chat.id === chatId) ? msg.from : null;
  const exempt = !sender || (await gtAdmins(env, chatId)).has(sender.id) || (await gtApproved(env, chatId, sender.id));
  if (!exempt && !msg.is_automatic_forward) {
    const locked = s.locks.find((t) => GT_LOCKS[t] && GT_LOCKS[t](msg));
    if (locked) { await tg(env, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id }); return true; }
    if (s.bl.length && text) {
      const low = text.toLowerCase();
      const hit = s.bl.find((w) => gtWordRe(w).test(low));
      if (hit) {
        await tg(env, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id });
        const t = await gtAuto(env, msg, s.bl_mode, s.bl_time, 'blocked word');
        if (t) await tg(env, 'sendMessage', { chat_id: chatId, ...gtWhere(msg), parse_mode: 'HTML', text: t });
        return true;
      }
    }
    if (s.flood) {
      const f = gtFlood.get(chatId);
      const n = f && f.user === sender.id && Date.now() - f.at < 60000 ? f.n + 1 : 1;
      gtFlood.set(chatId, { user: sender.id, n, at: Date.now() });
      if (n > s.flood) {
        gtFlood.delete(chatId);
        const t = await gtAuto(env, msg, s.flood_mode, s.flood_time, 'flooding');
        if (t) await tg(env, 'sendMessage', { chat_id: chatId, ...gtWhere(msg), parse_mode: 'HTML', text: t });
        return true;
      }
    }
  } else if (sender) gtFlood.delete(chatId);

  if (m && !forOtherBot) {
    const cmd = m[1].toLowerCase();
    if (!GT_INFO[cmd]) return false;
    if (s.off.includes(cmd)) return true; // switched off in this group: ignore it
    if (['tbgw', 'connect', 'execute', 'raffle', 'clash', 'bananas', 'bip', 'rain', 'giveaway'].includes(cmd)) return false; // handled by ToolBot's own code
    const args = (msg.text || '').trim().split(/\s+/).slice(1);
    await gtCommand(env, msg, ctx, cmd, args, s);
    return true;
  }
  if (forOtherBot) return true;

  // kick.com/<name> links -> live/offline cards
  if (s.kl_on && !msg.is_automatic_forward && (await klHandle(env, msg, s))) return true;

  // #note
  const hash = /^#([\p{L}\p{N}_-]{1,40})$/u.exec((msg.text || '').trim().split(/\s+/)[0] || '');
  if (hash && !s.off.includes('get')) { await gtNote(env, msg, hash[1].toLowerCase(), false); return true; }
  // @admin / @admins reports
  if (/(^|\s)@admins?(\s|$)/i.test(text) && !s.off.includes('report') && msg.reply_to_message) { await gtReport(env, msg, s); return true; }
  // filters
  if (text && !s.off.includes('filter')) {
    const list = await gtFilters(env, chatId);
    const low = text.toLowerCase();
    const f = list.find((x) => gtWordRe(x.trig).test(low));
    if (f) { await gtSend(env, chatId, gtWhere(msg), f, msg.message_id, (t) => gtFill(t, msg.from || { id: 0 }, msg.chat)); return true; }
  }
  return false;
}
async function gtApproved(env, chatId, userId) {
  let set = gtCached('ap' + chatId, 120000);
  if (!set) {
    const { results } = await db(env, 'SELECT user_id FROM approved WHERE chat_id=?', chatId).all();
    set = gtPut('ap' + chatId, new Set(results.map((r) => r.user_id)));
  }
  return set.has(userId);
}

// Buttons on group tools messages: "Remove warning" and "Rules"
async function gtCallback(env, cq) {
  const chatId = cq.message && cq.message.chat.id;
  const toast = (text, alert) => tg(env, 'answerCallbackQuery', { callback_query_id: cq.id, text, show_alert: !!alert });
  if (cq.data === 'gtr') {
    const s = await gtSettings(env, chatId);
    return toast(s.rules ? s.rules.replace(/<[^>]+>/g, '').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&').slice(0, 190) : 'No rules set.', true);
  }
  if (cq.data.startsWith('gtw:')) {
    const a = (await gtAdmins(env, chatId)).get(cq.from.id);
    if (!a || !(a.status === 'creator' || a.can_restrict_members)) return toast('Only admins who can ban users can do that.');
    const uid = Number(cq.data.slice(4));
    const row = await db(env, 'SELECT reasons FROM warns WHERE chat_id=? AND user_id=?', chatId, uid).first();
    const list = row ? JSON.parse(row.reasons || '[]') : [];
    if (list.length <= 1) await db(env, 'DELETE FROM warns WHERE chat_id=? AND user_id=?', chatId, uid).run();
    else await db(env, 'UPDATE warns SET n=?, reasons=? WHERE chat_id=? AND user_id=?', list.length - 1, JSON.stringify(list.slice(0, -1)), chatId, uid).run();
    await tg(env, 'editMessageText', { chat_id: chatId, message_id: cq.message.message_id, parse_mode: 'HTML',
      text: `✅ Warning removed by ${gtTag(cq.from)}.` });
    return toast('Removed');
  }
  return toast('');
}

/* ---------- the app's Group tools screen ---------- */
// The person must be an admin of that group right now (asked fresh), or the bot's owner.
async function gtAppAuth(env, uid, chatId) {
  if (!chatId) return null;
  const c = await tg(env, 'getChat', { chat_id: chatId });
  if (!c.ok) return null;
  if (uid !== (await ownerId(env))) {
    const m = await tg(env, 'getChatMember', { chat_id: chatId, user_id: uid });
    if (!m.ok || !['creator', 'administrator'].includes(m.result.status)) return null;
  }
  return c.result;
}
const GT_EDITABLE = {
  warn_limit: (v) => Number.isInteger(v) && v >= 1 && v <= 50,
  warn_mode: (v) => GT_ACTIONS.includes(v), warn_time: (v) => Number.isInteger(v) && v >= 0 && v <= 366 * 86400,
  flood: (v) => v === 0 || (Number.isInteger(v) && v >= 3 && v <= 100),
  flood_mode: (v) => GT_ACTIONS.includes(v), flood_time: (v) => Number.isInteger(v) && v >= 0 && v <= 366 * 86400,
  welcome_on: (v) => v === 0 || v === 1, goodbye_on: (v) => v === 0 || v === 1, clean_welcome: (v) => v === 0 || v === 1,
  clean_service: (v) => v === 0 || v === 1, reports: (v) => v === 0 || v === 1,
  welcome: (v) => typeof v === 'string' && v.length <= 3500, goodbye: (v) => typeof v === 'string' && v.length <= 3500, rules: (v) => typeof v === 'string' && v.length <= 3500,
  locks: (v) => Array.isArray(v) && v.every((t) => GT_LOCKS[t]),
  bl: (v) => Array.isArray(v) && v.length <= 300 && v.every((w) => typeof w === 'string' && w.trim() && w.length <= 60),
  bl_mode: (v) => GT_BL_ACTIONS.includes(v), bl_time: (v) => Number.isInteger(v) && v >= 0 && v <= 366 * 86400,
  off: (v) => Array.isArray(v) && v.every((n) => GT_INFO[n] && !GT_ALWAYS_ON.has(n)),
  kl_on: (v) => v === 0 || v === 1, kl_mode: (v) => v === 'delete' || v === 'reply', kl_thumb: (v) => v === 0 || v === 1,
  cc_stack: (v) => v === 0 || v === 1, cc_challenge: (v) => v === 0 || v === 1, cc_turn: (v) => CC_TURNS.includes(v), cc_start: (v) => ['all', 'admin', 'owner'].includes(v), cc_free: (v) => v === 0 || v === 1,
};
async function gtApi(env, uid, body) {
  const chatId = Number(body.chatId);
  const chat = await gtAppAuth(env, uid, chatId);
  if (!chat) return { status: 403, data: { error: "You need to be an admin of that group." } };
  if (!['group', 'supergroup'].includes(chat.type)) return { status: 400, data: { error: 'Group tools only work in groups.', channel: true } };
  const a = body.action;
  if (a === 'group') {
    const s = await gtSettings(env, chatId);
    const { results: notes } = await db(env, 'SELECT name, kind FROM notes WHERE chat_id=? ORDER BY name', chatId).all();
    const filters = await gtFilters(env, chatId);
    const { results: approved } = await db(env, 'SELECT user_id, name FROM approved WHERE chat_id=? ORDER BY at', chatId).all();
    const me = await tg(env, 'getChatMember', { chat_id: chatId, user_id: await gtBotId(env) });
    const r = me.ok ? me.result : {};
    const rights = r.status === 'administrator' ? ['can_restrict_members', 'can_delete_messages', 'can_pin_messages', 'can_promote_members', 'can_change_info'].filter((k) => r[k]) : [];
    const { last_welcome, ...settings } = s;
    return { data: { chat: { id: chatId, title: chat.title }, settings, cmds: GT_CMDS.map(([name, section, who, desc]) => ({ name, section, who, desc, always: GT_ALWAYS_ON.has(name) })),
      locks: GT_LOCK_INFO, notes, filters: filters.map((f) => ({ trig: f.trig, kind: f.kind })), approved, botAdmin: r.status === 'administrator', rights } };
  }
  if (a === 'groupSet') {
    const patch = {};
    for (const [k, v] of Object.entries(body.patch || {})) {
      if (!GT_EDITABLE[k] || !GT_EDITABLE[k](v)) return { status: 400, data: { error: 'Bad setting: ' + k } };
      patch[k] = k === 'bl' ? [...new Set(v.map((w) => w.trim().toLowerCase()))] : v;
    }
    const s = await gtSave(env, chatId, patch);
    return { data: { ok: true, settings: s } };
  }
  if (a === 'groupDel') {
    const name = String(body.name || '');
    if (body.kind === 'note') await db(env, 'DELETE FROM notes WHERE chat_id=? AND name=?', chatId, name).run();
    else if (body.kind === 'filter') { await db(env, 'DELETE FROM filters WHERE chat_id=? AND trig=?', chatId, name).run(); gtCache.delete('f' + chatId); }
    else if (body.kind === 'approved') { await db(env, 'DELETE FROM approved WHERE chat_id=? AND user_id=?', chatId, Number(name)).run(); gtCache.delete('ap' + chatId); }
    else return { status: 400, data: { error: 'Bad request' } };
    return { data: { ok: true } };
  }
  return { status: 404, data: { error: 'Unknown action' } };
}


/* ---------- Kick links: someone posts kick.com/<name>, the bot posts a live/offline card for it ----------
   Live status, title, category, viewers and live-since come from Kick's official API (cached a minute, so the
   same link posted again doesn't ask Kick again; the cache is Cloudflare's, which costs no KV writes).
   Kick's official API has no "last streamed" time for offline channels, so for that, in order:
     1. Kick's website list of past streams (kick.com/api/v2/channels/<name>/videos): unofficial, only there when
        the channel keeps VODs and Kick lets servers in. Times there are UTC.
     2. When ToolBot itself last saw the channel live (noted whenever a lookup finds it live, at most every 10 min).
     3. Otherwise just "offline" and the link. */
const KL_NOT_CHANNELS = new Set(['categories', 'category', 'browse', 'following', 'search', 'video', 'videos', 'clips', 'clip',
  'terms-of-service', 'privacy-policy', 'dmca-policy', 'community-guidelines', 'about', 'help', 'faq', 'careers', 'contact',
  'login', 'signup', 'register', 'settings', 'dashboard', 'subscriptions', 'messages', 'notifications', 'api', 'creator',
  'creators', 'app', 'apps', 'download', 'blog', 'press', 'brand', 'legal', 'support', 'stream', 'streams', 'live', 'mobile',
  'popout', 'emotes', 'channels', 'drops', 'home', 'cookies', 'jobs', 'auth', 'oauth', 'kicks', 'shop', 'store', 'feed']);
const KL_RE = /(?<![\w.@-])(?:https?:\/\/)?(?:www\.|m\.)?kick\.com\/([A-Za-z0-9_-]{2,40})(\/[^\s?#]*)?/gi;

// the channel names linked in a message (at most 3), and the message text without those links
function klLinks(msg) {
  const text = msg.text || msg.caption || '';
  const hidden = gtEnts(msg).filter((e) => e.type === 'text_link' && e.url).map((e) => e.url);
  const slugs = [];
  for (const src of [text, ...hidden]) {
    for (const m of src.matchAll(KL_RE)) {
      const slug = m[1].toLowerCase(), rest = (m[2] || '').replace(/\/+$/, '');
      if (rest || KL_NOT_CHANNELS.has(slug) || slugs.includes(slug)) continue; // kick.com/x/videos/... etc. aren't channel links
      slugs.push(slug);
    }
  }
  const left = text.replace(KL_RE, '').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim();
  return { slugs: slugs.slice(0, 3), left };
}

async function klLookup(env, slug) {
  const mem = gtCached('kl' + slug, 30000);
  if (mem) return mem;
  const key = new Request('https://kick-links.cache/' + slug);
  const cache = typeof caches !== 'undefined' ? caches.default : null;
  if (cache) { const hit = await cache.match(key); if (hit) return gtPut('kl' + slug, await hit.json()); }
  const c = (await kickChannels(env, [slug]))[slug];
  let info = { missing: true };
  if (c) {
    const st = c.stream || {}, live = !!st.is_live;
    const t = live && st.start_time ? Date.parse(st.start_time) : NaN;
    info = {
      slug: c.slug || slug, title: c.stream_title || '', category: (c.category && c.category.name) || '', live,
      viewers: live && st.viewer_count != null ? Number(st.viewer_count) : null,
      started: t > Date.parse('2010-01-01') ? t : null, thumb: live ? st.thumbnail || '' : '',
    };
    if (live) await klSeen(env, info.slug, info.started);
    else info.last = await klLast(env, info.slug);
  }
  if (cache) await cache.put(key, new Response(JSON.stringify(info), { headers: { 'content-type': 'application/json', 'cache-control': 'max-age=' + (info.missing ? 300 : info.live ? 60 : 120) } }));
  return gtPut('kl' + slug, info);
}
async function klSeen(env, slug, started) {
  if (gtCached('kls' + slug, 600000)) return;
  gtPut('kls' + slug, 1);
  const now = Date.now();
  await db(env, 'INSERT INTO kick_seen (slug, live_at, started) VALUES (?,?,?) ON CONFLICT(slug) DO UPDATE SET live_at=excluded.live_at, started=excluded.started WHERE excluded.live_at > kick_seen.live_at + 600000',
    slug, now, started || null).run();
}
async function klLast(env, slug) {
  try {
    const r = await fetch('https://kick.com/api/v2/channels/' + encodeURIComponent(slug) + '/videos', { headers: { accept: 'application/json', 'user-agent': 'Mozilla/5.0' } });
    if (r.ok) {
      const list = await r.json();
      const v = Array.isArray(list) ? list.find((x) => x && !x.is_live && (x.start_time || x.created_at)) : null;
      if (v) {
        const start = Date.parse(String(v.start_time || v.created_at).replace(' ', 'T') + 'Z');
        if (start > 0) return { kind: 'vod', start, end: start + Math.max(0, Number(v.duration) || 0), title: v.session_title || '' };
      }
    }
  } catch (_) {}
  const row = await db(env, 'SELECT live_at, started FROM kick_seen WHERE slug=?', slug).first();
  return row ? { kind: 'seen', end: row.live_at, start: row.started || null } : null;
}

function klAgo(ms) {
  const m = Math.max(1, Math.round(ms / 60000));
  if (m < 60) return m + (m === 1 ? ' minute' : ' minutes') + ' ago';
  const h = Math.round(m / 60);
  if (h < 24) return h + (h === 1 ? ' hour' : ' hours') + ' ago';
  const d = Math.round(h / 24);
  if (d < 45) return d + (d === 1 ? ' day' : ' days') + ' ago';
  const mo = Math.round(d / 30);
  return mo < 12 ? mo + ' months ago' : 'over a year ago';
}
function klDur(ms) { const m = Math.max(1, Math.round(ms / 60000)); return m >= 60 ? Math.floor(m / 60) + 'h ' + (m % 60) + 'm' : m + 'm'; }
function klCard(info, by, quote) {
  const name = esc(info.slug), lines = [];
  if (info.live) {
    lines.push(`🟢 <b>${name}</b> is live on Kick`);
    if (info.title) lines.push(`<b>${esc(info.title)}</b>`);
    const bits = [info.category && '🎮 ' + esc(info.category), info.viewers != null && '👀 ' + info.viewers.toLocaleString('en-US') + ' watching',
      info.started && '⏱ live for ' + klDur(Date.now() - info.started)].filter(Boolean);
    if (bits.length) lines.push(bits.join(' · '));
  } else {
    lines.push(`⚫ <b>${name}</b> is offline`);
    const l = info.last;
    if (l && l.kind === 'vod') lines.push(`🕒 Last streamed ${klAgo(Date.now() - l.end)}` + (l.end - l.start >= 60000 ? ` (${klDur(l.end - l.start)})` : ''));
    else if (l) lines.push(`🕒 Last seen live ${klAgo(Date.now() - l.end)}`);
    const title = (l && l.title) || info.title;
    if (title) lines.push(`📝 ${esc(title)}`);
  }
  if (quote) lines.push('', `💬 ${esc(quote)}`);
  lines.push('', `Shared by ${by}`);
  return lines.join('\n');
}

// Returns true when it posted cards (the message is then dealt with).
async function klHandle(env, msg, s) {
  const { slugs, left } = klLinks(msg);
  if (!slugs.length) return false;
  const infos = [];
  for (const slug of slugs) {
    try { const i = await klLookup(env, slug); if (!i.missing) infos.push(i); } catch (e) { console.error('kick links', slug, e && e.message); }
  }
  if (!infos.length) return false; // not real channels, or Kick didn't answer: leave the message alone
  const chatId = msg.chat.id, where = gtWhere(msg);
  const anon = msg.sender_chat && (msg.sender_chat.id === chatId || msg.sender_chat.type === 'channel');
  const by = anon ? '<b>' + esc(msg.sender_chat.title || 'the group') + '</b>' : msg.from && msg.from.username ? '@' + esc(msg.from.username) : msg.from ? gtTag(msg.from) : 'someone';
  let deleted = false;
  if (s.kl_mode === 'delete') deleted = !!(await tg(env, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id })).ok; // no right to delete: reply instead
  // when the link was deleted, keep what else they wrote, and keep their reply-to
  const quote = deleted ? left.slice(0, 300) : '';
  const r = msg.reply_to_message;
  const replyTo = !deleted ? msg.message_id : r && !r.forum_topic_created ? r.message_id : null;
  for (let i = 0; i < infos.length; i++) {
    const info = infos[i], url = 'https://kick.com/' + info.slug;
    const thumb = info.live && s.kl_thumb && /^https:\/\//.test(info.thumb) ? info.thumb + (info.thumb.includes('?') ? '' : '?t=' + Math.floor(Date.now() / 60000)) : '';
    await tg(env, 'sendMessage', {
      chat_id: chatId, ...where, parse_mode: 'HTML', text: klCard(info, by, i === 0 ? quote : ''),
      reply_markup: { inline_keyboard: [[{ text: info.live ? '▶️ Watch on Kick' : '🔗 Open on Kick', url }]] },
      link_preview_options: thumb ? { url: thumb, prefer_large_media: true, show_above_text: true } : { is_disabled: true },
      ...(replyTo ? { reply_parameters: { message_id: replyTo, allow_sending_without_reply: true } } : {}),
    });
  }
  return true;
}

// GROUP_TOOLS_END

// RAFFLES_START (copied from src/raffles.js by scripts/build-app.mjs; edit that file, not this)
/* ---------------- Raffles (/raffle 5 10m) ----------------
   Like /tbgw, but people enter on toolbot.live/raffle/<code>: they sign in with Kick and give their Stake username.
   The Kick bot (toolbot.toolbott.workers.dev) adds the entries to raffle_entries and counts them in raffles.n;
   this bot posts the raffle, keeps the count on the post up to date, and picks the winners when time is up. */

const RAFFLE_URL = 'https://toolbot.live/raffle/';

function rafCode() {
  const abc = 'abcdefghijkmnpqrstuvwxyzABCDEFGHJKLMNPQRSTUVWXYZ23456789', b = new Uint8Array(10);
  crypto.getRandomValues(b);
  return [...b].map((x) => abc[x % abc.length]).join(''); // 56 letters: 256 % 56 leaves a tiny bias, fine for a link name
}
function rafText(r) {
  const w = r.winners === 1 ? '1 winner' : r.winners + ' winners';
  if (!r.done) {
    return `🎟 <b>Raffle!</b>\n\n🏆 ${w}\n⏰ Runs for ${gwDur(r.secs)}\n👥 <b>${r.n}</b> entered\n\nTap <b>Enter raffle</b>: sign in with Kick and add your Stake username. Started by ${r.by_name}.`;
  }
  const res = JSON.parse(r.result || '[]');
  if (!res.length) return `🎟 <b>Raffle ended</b>\n\n🏆 ${w}\n👥 Nobody entered, so there are no winners.`;
  const line = (x, i) => `${i + 1}. <b>${esc(x.kick)}</b> · Stake: <code>${esc(x.stake)}</code>${x.tg_id ? ` · <a href="tg://user?id=${x.tg_id}">${esc(x.tg_name || 'Telegram')}</a>` : ''}`;
  return `🎟 <b>Raffle ended</b>\n\n🏆 ${res.length === 1 ? 'Winner' : 'Winners'}:\n${res.map(line).join('\n')}\n\n👥 ${r.n} entered. Started by ${r.by_name}.`;
}
const rafKeyboard = (r) => ({ inline_keyboard: [[{ text: r.done ? '🎟 See the raffle' : `🎟 Enter raffle (${r.n})`, url: RAFFLE_URL + r.code }]] });

async function rafStart(env, msg, ctx) {
  const chatId = msg.chat.id, where = msg.is_topic_message && msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {};
  const say = (text) => tg(env, 'sendMessage', { chat_id: chatId, ...where, parse_mode: 'HTML', text, reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } });
  if (!(await gwIsAdmin(env, msg))) return say('Only group admins can start a raffle.');
  const args = (msg.text || '').trim().split(/\s+/).slice(1);
  const winners = Number(args.find((a) => /^\d+$/.test(a)));
  const secs = gwParseTime(args.find((a) => !/^\d+$/.test(a)));
  if (!winners || !secs) {
    return say('Start a raffle like this: <code>/raffle 5 10m</code>\n5 = how many winners, 10m = how long it runs.\nTime can be seconds, minutes or hours: <code>30s</code>, <code>10m</code>, <code>2h</code>, <code>1h30m</code>.\nPeople enter on toolbot.live with their Kick account and Stake username.');
  }
  if (winners > GW_MAX_WINNERS) return say(`That's too many winners. The most is ${GW_MAX_WINNERS}.`);
  if (secs < GW_MIN_SECS || secs > GW_MAX_SECS) return say('The time has to be between 10 seconds and 24 hours.');
  const now = Date.now(), code = rafCode();
  const byName = msg.sender_chat && msg.sender_chat.id === chatId ? esc(msg.sender_chat.title || 'the admins') : gwWho(msg.from);
  const ins = await db(env, 'INSERT INTO raffles (code, chat_id, thread_id, winners, ends_at, secs, by_id, by_name, started_at, chat_title, chat_type) VALUES (?,?,?,?,?,?,?,?,?,?,?)',
    code, chatId, where.message_thread_id || null, winners, now + secs * 1000, secs, msg.from ? msg.from.id : null, byName, now,
    msg.chat.title || msg.chat.username || String(chatId), msg.chat.type || null).run();
  const r = { id: ins.meta.last_row_id, code, winners, secs, n: 0, done: 0, by_name: byName };
  const sent = await tg(env, 'sendMessage', { chat_id: chatId, ...where, parse_mode: 'HTML', text: rafText(r), reply_markup: rafKeyboard(r) });
  if (!sent.ok) { await db(env, 'DELETE FROM raffles WHERE id=?', r.id).run(); return say('I couldn\'t post the raffle: ' + esc(sent.description || 'unknown error')); }
  await db(env, 'UPDATE raffles SET msg_id=? WHERE id=?', sent.result.message_id, r.id).run();
  await tg(env, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id });
  if (ctx && secs <= 25) ctx.waitUntil(new Promise((ok) => setTimeout(ok, secs * 1000)).then(() => rafEnd(env, r.id)).catch((e) => console.error('raffle end', e)));
}

async function rafRefresh(env, id, now = Date.now()) {
  const claim = await db(env, 'UPDATE raffles SET edited_at=? WHERE id=? AND done=0 AND n<>shown AND edited_at<=?', now, id, now - GW_EDIT_GAP_MS).run();
  if (!claim.meta.changes) return;
  const r = await db(env, 'SELECT * FROM raffles WHERE id=?', id).first();
  const e = await tg(env, 'editMessageText', { chat_id: r.chat_id, message_id: r.msg_id, parse_mode: 'HTML', text: rafText(r), reply_markup: rafKeyboard(r) });
  if (e.ok || /not modified/i.test(e.description || '')) await db(env, 'UPDATE raffles SET shown=? WHERE id=?', r.n, id).run();
}

async function rafEnd(env, id) {
  const claim = await db(env, 'UPDATE raffles SET done=1 WHERE id=? AND done=0', id).run();
  if (!claim.meta.changes) return;
  const { results: entries } = await db(env, 'SELECT kick_name, stake, tg_id, tg_name FROM raffle_entries WHERE raffle_id=?', id).all();
  const r = await db(env, 'SELECT * FROM raffles WHERE id=?', id).first();
  const won = gwPick(entries, r.winners).map((e) => ({ kick: e.kick_name, stake: e.stake, tg_id: e.tg_id || null, tg_name: e.tg_name || '' }));
  r.result = JSON.stringify(won); r.n = entries.length;
  await db(env, 'UPDATE raffles SET result=?, n=?, shown=? WHERE id=?', r.result, r.n, r.n, id).run();
  if (!r.msg_id) return;
  await tg(env, 'editMessageText', { chat_id: r.chat_id, message_id: r.msg_id, parse_mode: 'HTML', text: rafText(r), reply_markup: rafKeyboard(r), link_preview_options: { is_disabled: true } });
  const pin = await tg(env, 'pinChatMessage', { chat_id: r.chat_id, message_id: r.msg_id, disable_notification: true });
  if (!pin.ok) return;
  await db(env, 'UPDATE raffles SET unpin_at=? WHERE id=?', Date.now() + GW_PIN_MS, id).run();
  await new Promise((ok) => setTimeout(ok, GW_PIN_MS));
  const un = await db(env, 'UPDATE raffles SET unpin_at=NULL WHERE id=? AND unpin_at IS NOT NULL', id).run();
  if (un.meta.changes) await tg(env, 'unpinChatMessage', { chat_id: r.chat_id, message_id: r.msg_id });
}

// From the scheduled checks, like gwTick.
async function rafTick(env, windowMs) {
  const now = Date.now();
  const { results: unpin } = await db(env, 'SELECT id, chat_id, msg_id FROM raffles WHERE unpin_at IS NOT NULL AND unpin_at <= ?', now).all();
  for (const r of unpin) {
    const un = await db(env, 'UPDATE raffles SET unpin_at=NULL WHERE id=? AND unpin_at IS NOT NULL', r.id).run();
    if (un.meta.changes) await tg(env, 'unpinChatMessage', { chat_id: r.chat_id, message_id: r.msg_id });
  }
  const { results } = await db(env, 'SELECT id, ends_at, n, shown FROM raffles WHERE done=0 AND (ends_at <= ? OR n <> shown)', now + windowMs).all();
  const later = [];
  for (const r of results) {
    if (r.ends_at <= now) await rafEnd(env, r.id);
    else if (r.ends_at <= now + windowMs) later.push(new Promise((ok) => setTimeout(ok, r.ends_at - now)).then(() => rafEnd(env, r.id)));
    if (r.ends_at > now && r.n !== r.shown) await rafRefresh(env, r.id, now);
  }
  return later;
}

// RAFFLES_END

// ENGINE_START (copied from src/engine.js by scripts/build-app.mjs; edit that file, not this)
/* uno-engine (https://github.com/danguilherme/uno, commit 1961ac2) with its dependencies "shuffle" and "events",
   bundled with esbuild into one block that defines CC_ENGINE. The only change: Math.random was swapped for ccRand
   (crypto random numbers, defined in src/cards.js) when bundling:
     esbuild src/uno-engine.ts --bundle --format=iife --global-name=CC_ENGINE --platform=neutral
             --main-fields=main,module --target=es2022 --define:Math.random=ccRand --legal-comments=none

MIT License

Copyright (c) 2018 Guilherme Ventura

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
*/
var CC_ENGINE = (() => {
  var __create = Object.create;
  var __defProp = Object.defineProperty;
  var __getOwnPropDesc = Object.getOwnPropertyDescriptor;
  var __getOwnPropNames = Object.getOwnPropertyNames;
  var __getProtoOf = Object.getPrototypeOf;
  var __hasOwnProp = Object.prototype.hasOwnProperty;
  var __commonJS = (cb, mod) => function __require() {
    try {
      return mod || (0, cb[__getOwnPropNames(cb)[0]])((mod = { exports: {} }).exports, mod), mod.exports;
    } catch (e) {
      throw mod = 0, e;
    }
  };
  var __export = (target, all) => {
    for (var name in all)
      __defProp(target, name, { get: all[name], enumerable: true });
  };
  var __copyProps = (to, from, except, desc) => {
    if (from && typeof from === "object" || typeof from === "function") {
      for (let key of __getOwnPropNames(from))
        if (!__hasOwnProp.call(to, key) && key !== except)
          __defProp(to, key, { get: () => from[key], enumerable: !(desc = __getOwnPropDesc(from, key)) || desc.enumerable });
    }
    return to;
  };
  var __toESM = (mod, isNodeMode, target) => (target = mod != null ? __create(__getProtoOf(mod)) : {}, __copyProps(
    // If the importer is in node compatibility mode or this is not an ESM
    // file that has been converted to a CommonJS file using a Babel-
    // compatible transform (i.e. "__esModule" has not been set), then set
    // "default" to the CommonJS "module.exports" for node compatibility.
    isNodeMode || !mod || !mod.__esModule ? __defProp(target, "default", { value: mod, enumerable: true }) : target,
    mod
  ));
  var __toCommonJS = (mod) => __copyProps(__defProp({}, "__esModule", { value: true }), mod);

  // node_modules/shuffle/src/deck.js
  var require_deck = __commonJS({
    "node_modules/shuffle/src/deck.js"(exports, module) {
      module.exports = function(cards, random) {
        this.reset = function() {
          this.cards = cards.slice(0);
          this.length = this.cards.length;
        };
        this.shuffle = function() {
          fisherYates(this.cards);
        };
        this.reset();
        this.shuffle();
        this.deal = function(numberOfCards, arrayOfHands) {
          for (var i = 0; i < numberOfCards; i++) {
            for (var j = 0; j < arrayOfHands.length; j++) {
              if (!arrayOfHands[j] || !arrayOfHands[j].push) {
                throw new Error("Deck#deal | Undefined Hand");
              }
              arrayOfHands[j].push(this.cards.pop());
            }
          }
          this.length = this.cards.length;
        };
        this.draw = function(num) {
          if (!num || num <= 1) {
            this.length = this.cards.length - 1;
            return this.cards.pop();
          }
          var ret = [];
          for (var i = 0; i < num; i++)
            ret.push(this.cards.pop());
          this.length = this.cards.length;
          return ret;
        };
        this.drawFromBottomOfDeck = function(num) {
          if (!num || num < 1) {
            num = 1;
          }
          var ret = [];
          for (var i = 0; i < num; i++) {
            ret.push(this.cards.shift());
          }
          this.length = this.cards.length;
          if (ret.length === 1) {
            return ret[0];
          } else {
            return ret;
          }
        };
        this.drawRandom = function(num) {
          var _draw = function() {
            var index = Math.floor(random() * this.cards.length);
            var card = this.cards[index];
            this.cards.splice(index, 1);
            this.length = this.cards.length;
            return card;
          };
          if (!num || num <= 1) {
            return _draw.apply(this);
          } else {
            var cards2 = [];
            for (var i = 0; i < num; i++) {
              cards2.push(_draw.apply(this));
            }
            return cards2;
          }
        };
        this.putOnTopOfDeck = function(cards2) {
          if (!cards2 instanceof Array)
            this.cards.push(cards2);
          else
            for (var i = 0; i < cards2.length; i++)
              this.cards.push(cards2[i]);
          this.length = this.cards.length;
        };
        this.putOnBottomOfDeck = function(cards2) {
          if (!cards2 instanceof Array)
            this.cards.unshift(cards2);
          else
            for (var i = 0; i < cards2.length; i++)
              this.cards.unshift(cards2[i]);
          this.length = this.cards.length;
        };
        function fisherYates(arr) {
          var i = arr.length;
          if (i === 0)
            return false;
          while (--i) {
            var j = Math.floor(random() * (i + 1));
            var tempi = arr[i];
            var tempj = arr[j];
            arr[i] = tempj;
            arr[j] = tempi;
          }
        }
      };
    }
  });

  // node_modules/shuffle/src/playingCard.js
  var require_playingCard = __commonJS({
    "node_modules/shuffle/src/playingCard.js"(exports, module) {
      module.exports = function(suit, description, sort) {
        this.suit = suit;
        this.description = description;
        this.sort = sort;
        this.toString = function() {
          return this.description + " of " + this.suit + "s";
        };
        this.toShortDisplayString = function() {
          var suit2 = this.suit.substring(0, 1);
          var value;
          switch (this.sort) {
            case 11:
              value = "J";
              break;
            case 12:
              value = "Q";
              break;
            case 13:
              value = "K";
              break;
            case 14:
              value = "A";
              break;
            default:
              value = this.sort;
          }
          return value + suit2;
        };
      };
    }
  });

  // node_modules/shuffle/src/playingCardDeck.js
  var require_playingCardDeck = __commonJS({
    "node_modules/shuffle/src/playingCardDeck.js"(exports, module) {
      var playingCard = require_playingCard();
      module.exports = function() {
        this.cards = [
          new playingCard("Club", "Two", 2),
          new playingCard("Club", "Three", 3),
          new playingCard("Club", "Four", 4),
          new playingCard("Club", "Five", 5),
          new playingCard("Club", "Six", 6),
          new playingCard("Club", "Seven", 7),
          new playingCard("Club", "Eight", 8),
          new playingCard("Club", "Nine", 9),
          new playingCard("Club", "Ten", 10),
          new playingCard("Club", "Jack", 11),
          new playingCard("Club", "Queen", 12),
          new playingCard("Club", "King", 13),
          new playingCard("Club", "Ace", 14),
          new playingCard("Diamond", "Two", 2),
          new playingCard("Diamond", "Three", 3),
          new playingCard("Diamond", "Four", 4),
          new playingCard("Diamond", "Five", 5),
          new playingCard("Diamond", "Six", 6),
          new playingCard("Diamond", "Seven", 7),
          new playingCard("Diamond", "Eight", 8),
          new playingCard("Diamond", "Nine", 9),
          new playingCard("Diamond", "Ten", 10),
          new playingCard("Diamond", "Jack", 11),
          new playingCard("Diamond", "Queen", 12),
          new playingCard("Diamond", "King", 13),
          new playingCard("Diamond", "Ace", 14),
          new playingCard("Heart", "Two", 2),
          new playingCard("Heart", "Three", 3),
          new playingCard("Heart", "Four", 4),
          new playingCard("Heart", "Five", 5),
          new playingCard("Heart", "Six", 6),
          new playingCard("Heart", "Seven", 7),
          new playingCard("Heart", "Eight", 8),
          new playingCard("Heart", "Nine", 9),
          new playingCard("Heart", "Ten", 10),
          new playingCard("Heart", "Jack", 11),
          new playingCard("Heart", "Queen", 12),
          new playingCard("Heart", "King", 13),
          new playingCard("Heart", "Ace", 14),
          new playingCard("Spade", "Two", 2),
          new playingCard("Spade", "Three", 3),
          new playingCard("Spade", "Four", 4),
          new playingCard("Spade", "Five", 5),
          new playingCard("Spade", "Six", 6),
          new playingCard("Spade", "Seven", 7),
          new playingCard("Spade", "Eight", 8),
          new playingCard("Spade", "Nine", 9),
          new playingCard("Spade", "Ten", 10),
          new playingCard("Spade", "Jack", 11),
          new playingCard("Spade", "Queen", 12),
          new playingCard("Spade", "King", 13),
          new playingCard("Spade", "Ace", 14)
        ];
      };
    }
  });

  // node_modules/shuffle/src/index.js
  var require_src = __commonJS({
    "node_modules/shuffle/src/index.js"(exports, module) {
      var deck = require_deck();
      var playingCardDeck = require_playingCardDeck();
      var shuffle2 = module.exports = {};
      var defaultOptions = {
        deck: new playingCardDeck().cards,
        numberOfDecks: 1,
        random: function() {
          return ccRand();
        }
      };
      shuffle2.playingCards = function() {
        return new playingCardDeck().cards;
      };
      shuffle2.shuffle = function(options) {
        if (!options)
          options = defaultOptions;
        if (!options.deck) {
          options.deck = defaultOptions.deck;
        }
        if (options.numberOfDecks) {
          var oneDeck = options.deck;
          for (var i = 0; i < options.numberOfDecks - 1; i++) {
            options.deck = options.deck.concat(oneDeck);
          }
        }
        if (!options.random) {
          options.random = defaultOptions.random;
        }
        return new deck(options.deck, options.random);
      };
    }
  });

  // node_modules/events/events.js
  var require_events = __commonJS({
    "node_modules/events/events.js"(exports, module) {
      "use strict";
      var R = typeof Reflect === "object" ? Reflect : null;
      var ReflectApply = R && typeof R.apply === "function" ? R.apply : function ReflectApply2(target, receiver, args) {
        return Function.prototype.apply.call(target, receiver, args);
      };
      var ReflectOwnKeys;
      if (R && typeof R.ownKeys === "function") {
        ReflectOwnKeys = R.ownKeys;
      } else if (Object.getOwnPropertySymbols) {
        ReflectOwnKeys = function ReflectOwnKeys2(target) {
          return Object.getOwnPropertyNames(target).concat(Object.getOwnPropertySymbols(target));
        };
      } else {
        ReflectOwnKeys = function ReflectOwnKeys2(target) {
          return Object.getOwnPropertyNames(target);
        };
      }
      function ProcessEmitWarning(warning) {
        if (console && console.warn) console.warn(warning);
      }
      var NumberIsNaN = Number.isNaN || function NumberIsNaN2(value) {
        return value !== value;
      };
      function EventEmitter2() {
        EventEmitter2.init.call(this);
      }
      module.exports = EventEmitter2;
      module.exports.once = once;
      EventEmitter2.EventEmitter = EventEmitter2;
      EventEmitter2.prototype._events = void 0;
      EventEmitter2.prototype._eventsCount = 0;
      EventEmitter2.prototype._maxListeners = void 0;
      var defaultMaxListeners = 10;
      function checkListener(listener) {
        if (typeof listener !== "function") {
          throw new TypeError('The "listener" argument must be of type Function. Received type ' + typeof listener);
        }
      }
      Object.defineProperty(EventEmitter2, "defaultMaxListeners", {
        enumerable: true,
        get: function() {
          return defaultMaxListeners;
        },
        set: function(arg) {
          if (typeof arg !== "number" || arg < 0 || NumberIsNaN(arg)) {
            throw new RangeError('The value of "defaultMaxListeners" is out of range. It must be a non-negative number. Received ' + arg + ".");
          }
          defaultMaxListeners = arg;
        }
      });
      EventEmitter2.init = function() {
        if (this._events === void 0 || this._events === Object.getPrototypeOf(this)._events) {
          this._events = /* @__PURE__ */ Object.create(null);
          this._eventsCount = 0;
        }
        this._maxListeners = this._maxListeners || void 0;
      };
      EventEmitter2.prototype.setMaxListeners = function setMaxListeners(n) {
        if (typeof n !== "number" || n < 0 || NumberIsNaN(n)) {
          throw new RangeError('The value of "n" is out of range. It must be a non-negative number. Received ' + n + ".");
        }
        this._maxListeners = n;
        return this;
      };
      function _getMaxListeners(that) {
        if (that._maxListeners === void 0)
          return EventEmitter2.defaultMaxListeners;
        return that._maxListeners;
      }
      EventEmitter2.prototype.getMaxListeners = function getMaxListeners() {
        return _getMaxListeners(this);
      };
      EventEmitter2.prototype.emit = function emit(type) {
        var args = [];
        for (var i = 1; i < arguments.length; i++) args.push(arguments[i]);
        var doError = type === "error";
        var events = this._events;
        if (events !== void 0)
          doError = doError && events.error === void 0;
        else if (!doError)
          return false;
        if (doError) {
          var er;
          if (args.length > 0)
            er = args[0];
          if (er instanceof Error) {
            throw er;
          }
          var err = new Error("Unhandled error." + (er ? " (" + er.message + ")" : ""));
          err.context = er;
          throw err;
        }
        var handler = events[type];
        if (handler === void 0)
          return false;
        if (typeof handler === "function") {
          ReflectApply(handler, this, args);
        } else {
          var len = handler.length;
          var listeners = arrayClone(handler, len);
          for (var i = 0; i < len; ++i)
            ReflectApply(listeners[i], this, args);
        }
        return true;
      };
      function _addListener(target, type, listener, prepend) {
        var m;
        var events;
        var existing;
        checkListener(listener);
        events = target._events;
        if (events === void 0) {
          events = target._events = /* @__PURE__ */ Object.create(null);
          target._eventsCount = 0;
        } else {
          if (events.newListener !== void 0) {
            target.emit(
              "newListener",
              type,
              listener.listener ? listener.listener : listener
            );
            events = target._events;
          }
          existing = events[type];
        }
        if (existing === void 0) {
          existing = events[type] = listener;
          ++target._eventsCount;
        } else {
          if (typeof existing === "function") {
            existing = events[type] = prepend ? [listener, existing] : [existing, listener];
          } else if (prepend) {
            existing.unshift(listener);
          } else {
            existing.push(listener);
          }
          m = _getMaxListeners(target);
          if (m > 0 && existing.length > m && !existing.warned) {
            existing.warned = true;
            var w = new Error("Possible EventEmitter memory leak detected. " + existing.length + " " + String(type) + " listeners added. Use emitter.setMaxListeners() to increase limit");
            w.name = "MaxListenersExceededWarning";
            w.emitter = target;
            w.type = type;
            w.count = existing.length;
            ProcessEmitWarning(w);
          }
        }
        return target;
      }
      EventEmitter2.prototype.addListener = function addListener(type, listener) {
        return _addListener(this, type, listener, false);
      };
      EventEmitter2.prototype.on = EventEmitter2.prototype.addListener;
      EventEmitter2.prototype.prependListener = function prependListener(type, listener) {
        return _addListener(this, type, listener, true);
      };
      function onceWrapper() {
        if (!this.fired) {
          this.target.removeListener(this.type, this.wrapFn);
          this.fired = true;
          if (arguments.length === 0)
            return this.listener.call(this.target);
          return this.listener.apply(this.target, arguments);
        }
      }
      function _onceWrap(target, type, listener) {
        var state = { fired: false, wrapFn: void 0, target, type, listener };
        var wrapped = onceWrapper.bind(state);
        wrapped.listener = listener;
        state.wrapFn = wrapped;
        return wrapped;
      }
      EventEmitter2.prototype.once = function once2(type, listener) {
        checkListener(listener);
        this.on(type, _onceWrap(this, type, listener));
        return this;
      };
      EventEmitter2.prototype.prependOnceListener = function prependOnceListener(type, listener) {
        checkListener(listener);
        this.prependListener(type, _onceWrap(this, type, listener));
        return this;
      };
      EventEmitter2.prototype.removeListener = function removeListener(type, listener) {
        var list, events, position, i, originalListener;
        checkListener(listener);
        events = this._events;
        if (events === void 0)
          return this;
        list = events[type];
        if (list === void 0)
          return this;
        if (list === listener || list.listener === listener) {
          if (--this._eventsCount === 0)
            this._events = /* @__PURE__ */ Object.create(null);
          else {
            delete events[type];
            if (events.removeListener)
              this.emit("removeListener", type, list.listener || listener);
          }
        } else if (typeof list !== "function") {
          position = -1;
          for (i = list.length - 1; i >= 0; i--) {
            if (list[i] === listener || list[i].listener === listener) {
              originalListener = list[i].listener;
              position = i;
              break;
            }
          }
          if (position < 0)
            return this;
          if (position === 0)
            list.shift();
          else {
            spliceOne(list, position);
          }
          if (list.length === 1)
            events[type] = list[0];
          if (events.removeListener !== void 0)
            this.emit("removeListener", type, originalListener || listener);
        }
        return this;
      };
      EventEmitter2.prototype.off = EventEmitter2.prototype.removeListener;
      EventEmitter2.prototype.removeAllListeners = function removeAllListeners(type) {
        var listeners, events, i;
        events = this._events;
        if (events === void 0)
          return this;
        if (events.removeListener === void 0) {
          if (arguments.length === 0) {
            this._events = /* @__PURE__ */ Object.create(null);
            this._eventsCount = 0;
          } else if (events[type] !== void 0) {
            if (--this._eventsCount === 0)
              this._events = /* @__PURE__ */ Object.create(null);
            else
              delete events[type];
          }
          return this;
        }
        if (arguments.length === 0) {
          var keys = Object.keys(events);
          var key;
          for (i = 0; i < keys.length; ++i) {
            key = keys[i];
            if (key === "removeListener") continue;
            this.removeAllListeners(key);
          }
          this.removeAllListeners("removeListener");
          this._events = /* @__PURE__ */ Object.create(null);
          this._eventsCount = 0;
          return this;
        }
        listeners = events[type];
        if (typeof listeners === "function") {
          this.removeListener(type, listeners);
        } else if (listeners !== void 0) {
          for (i = listeners.length - 1; i >= 0; i--) {
            this.removeListener(type, listeners[i]);
          }
        }
        return this;
      };
      function _listeners(target, type, unwrap) {
        var events = target._events;
        if (events === void 0)
          return [];
        var evlistener = events[type];
        if (evlistener === void 0)
          return [];
        if (typeof evlistener === "function")
          return unwrap ? [evlistener.listener || evlistener] : [evlistener];
        return unwrap ? unwrapListeners(evlistener) : arrayClone(evlistener, evlistener.length);
      }
      EventEmitter2.prototype.listeners = function listeners(type) {
        return _listeners(this, type, true);
      };
      EventEmitter2.prototype.rawListeners = function rawListeners(type) {
        return _listeners(this, type, false);
      };
      EventEmitter2.listenerCount = function(emitter, type) {
        if (typeof emitter.listenerCount === "function") {
          return emitter.listenerCount(type);
        } else {
          return listenerCount.call(emitter, type);
        }
      };
      EventEmitter2.prototype.listenerCount = listenerCount;
      function listenerCount(type) {
        var events = this._events;
        if (events !== void 0) {
          var evlistener = events[type];
          if (typeof evlistener === "function") {
            return 1;
          } else if (evlistener !== void 0) {
            return evlistener.length;
          }
        }
        return 0;
      }
      EventEmitter2.prototype.eventNames = function eventNames() {
        return this._eventsCount > 0 ? ReflectOwnKeys(this._events) : [];
      };
      function arrayClone(arr, n) {
        var copy = new Array(n);
        for (var i = 0; i < n; ++i)
          copy[i] = arr[i];
        return copy;
      }
      function spliceOne(list, index) {
        for (; index + 1 < list.length; index++)
          list[index] = list[index + 1];
        list.pop();
      }
      function unwrapListeners(arr) {
        var ret = new Array(arr.length);
        for (var i = 0; i < ret.length; ++i) {
          ret[i] = arr[i].listener || arr[i];
        }
        return ret;
      }
      function once(emitter, name) {
        return new Promise(function(resolve, reject) {
          function errorListener(err) {
            emitter.removeListener(name, resolver);
            reject(err);
          }
          function resolver() {
            if (typeof emitter.removeListener === "function") {
              emitter.removeListener("error", errorListener);
            }
            resolve([].slice.call(arguments));
          }
          ;
          eventTargetAgnosticAddListener(emitter, name, resolver, { once: true });
          if (name !== "error") {
            addErrorHandlerIfEventEmitter(emitter, errorListener, { once: true });
          }
        });
      }
      function addErrorHandlerIfEventEmitter(emitter, handler, flags) {
        if (typeof emitter.on === "function") {
          eventTargetAgnosticAddListener(emitter, "error", handler, flags);
        }
      }
      function eventTargetAgnosticAddListener(emitter, name, listener, flags) {
        if (typeof emitter.on === "function") {
          if (flags.once) {
            emitter.once(name, listener);
          } else {
            emitter.on(name, listener);
          }
        } else if (typeof emitter.addEventListener === "function") {
          emitter.addEventListener(name, function wrapListener(arg) {
            if (flags.once) {
              emitter.removeEventListener(name, wrapListener);
            }
            listener(arg);
          });
        } else {
          throw new TypeError('The "emitter" argument must be of type EventEmitter. Received type ' + typeof emitter);
        }
      }
    }
  });

  // ../src/src/uno-engine.ts
  var uno_engine_exports = {};
  __export(uno_engine_exports, {
    BeforeCardPlayEvent: () => BeforeCardPlayEvent,
    BeforeDrawEvent: () => BeforeDrawEvent,
    BeforePassEvent: () => BeforePassEvent,
    Card: () => Card,
    CardPlayEvent: () => CardPlayEvent,
    Color: () => Color,
    CumulativeDrawFour: () => cumulative_draw_four_default,
    CumulativeDrawTwo: () => cumulative_draw_two_default,
    DrawEvent: () => DrawEvent,
    Game: () => Game,
    GameDirection: () => GameDirection,
    GameEndEvent: () => GameEndEvent,
    JumpIn: () => jump_in_default,
    NextPlayerEvent: () => NextPlayerEvent,
    Player: () => Player,
    Value: () => Value,
    colors: () => colors,
    isValidColor: () => isValidColor,
    isValidValue: () => isValidValue,
    isWild: () => isWild,
    values: () => values
  });

  // ../src/src/card/colors.ts
  var Color = /* @__PURE__ */ ((Color3) => {
    Color3[Color3["RED"] = 1] = "RED";
    Color3[Color3["BLUE"] = 2] = "BLUE";
    Color3[Color3["GREEN"] = 3] = "GREEN";
    Color3[Color3["YELLOW"] = 4] = "YELLOW";
    return Color3;
  })(Color || {});
  var colors = [1 /* RED */, 2 /* BLUE */, 3 /* GREEN */, 4 /* YELLOW */];
  function isValidColor(color) {
    return colors.indexOf(color) !== -1;
  }

  // ../src/src/card/values.ts
  var Value = /* @__PURE__ */ ((Value2) => {
    Value2[Value2["ZERO"] = 0] = "ZERO";
    Value2[Value2["ONE"] = 1] = "ONE";
    Value2[Value2["TWO"] = 2] = "TWO";
    Value2[Value2["THREE"] = 3] = "THREE";
    Value2[Value2["FOUR"] = 4] = "FOUR";
    Value2[Value2["FIVE"] = 5] = "FIVE";
    Value2[Value2["SIX"] = 6] = "SIX";
    Value2[Value2["SEVEN"] = 7] = "SEVEN";
    Value2[Value2["EIGHT"] = 8] = "EIGHT";
    Value2[Value2["NINE"] = 9] = "NINE";
    Value2[Value2["DRAW_TWO"] = 10] = "DRAW_TWO";
    Value2[Value2["REVERSE"] = 11] = "REVERSE";
    Value2[Value2["SKIP"] = 12] = "SKIP";
    Value2[Value2["WILD"] = 13] = "WILD";
    Value2[Value2["WILD_DRAW_FOUR"] = 14] = "WILD_DRAW_FOUR";
    return Value2;
  })(Value || {});
  var values = [
    0 /* ZERO */,
    1 /* ONE */,
    2 /* TWO */,
    3 /* THREE */,
    4 /* FOUR */,
    5 /* FIVE */,
    6 /* SIX */,
    7 /* SEVEN */,
    8 /* EIGHT */,
    9 /* NINE */,
    10 /* DRAW_TWO */,
    11 /* REVERSE */,
    12 /* SKIP */,
    13 /* WILD */,
    14 /* WILD_DRAW_FOUR */
  ];
  function isWild(value) {
    return value === 13 /* WILD */ || value === 14 /* WILD_DRAW_FOUR */;
  }
  function isValidValue(value) {
    return values.indexOf(value) !== -1;
  }

  // ../src/src/card/card.ts
  var Card = class {
    constructor(value, color) {
      if (!isWild(value) && color === void 0) {
        throw Error("Only wild cards can be initialized with no color");
      }
      this.value = value;
      this.color = color;
    }
    get value() {
      return this._value;
    }
    set value(value) {
      if (this._value !== void 0 && !this.isWildCard())
        throw new Error("Card values cannot be changed.");
      else if (!isValidValue(value))
        throw new Error("The value must be a value from Value enum.");
      this._value = value;
    }
    /**
     * Index of the card color (from 0 to 3).
     *
     * WILD and WILD DRAW FOUR will not have this property set at start,
     * leaving it `undefined` until user sets it.
     */
    get color() {
      return this._color;
    }
    /**
     * @throws if trying to change the color of a non-wild card.
     * @throws if trying to set this to an unexistent color.
     */
    set color(color) {
      if (this._color !== void 0 && !this.isWildCard())
        throw new Error("Only wild cards can have theirs colors changed.");
      else if (color !== void 0 && !isValidColor(color))
        throw new Error("The color must be a value from Color enum.");
      this._color = color;
    }
    isWildCard() {
      return isWild(this.value);
    }
    isSpecialCard() {
      return this.isWildCard() || this.value === 10 /* DRAW_TWO */ || this.value === 11 /* REVERSE */ || this.value === 12 /* SKIP */;
    }
    /**
     * Checks if this card instance may be played upon
     * the given card.
     *
     * @example
     *
     * const blueZero = new Card(CardValue.ZERO, CardColor.BLUE);
     * const wild = new Card(CardValue.WILD);
     * const redSkip = new Card(CardValue.SKIP, CardColor.RED);
     * blueZero.matches(redSkip);
     * //> false
     * blueZero.matches(new Card(CardValue.ZERO, CardColor.YELLOW));
     * //> true
     * wild.matches(redSkip);
     * //> true
     *
     * @throws If any of the cards don't have their colors set.
     *
     * @param other The card to be compared with
     */
    matches(other) {
      if (this.isWildCard()) return true;
      else if (this.color === void 0 || other.color === void 0)
        throw new Error(
          "Both cards must have theirs colors set before comparing"
        );
      return other.value === this.value || other.color === this.color;
    }
    get score() {
      switch (this.value) {
        case 10 /* DRAW_TWO */:
        case 12 /* SKIP */:
        case 11 /* REVERSE */:
          return 20;
        case 13 /* WILD */:
        case 14 /* WILD_DRAW_FOUR */:
          return 50;
        default:
          return this.value;
      }
    }
    /**
     * Check if the card exactly equals with the provided values.
     *
     * If `color` is not specified, only `value` is checked.
     *
     * @param value Value to check against
     * @param color Color to check against
     */
    is(value, color) {
      let matches = this.value === value;
      if (!!color) matches = matches && this.color === color;
      return matches;
    }
    toString() {
      return `${Color[this.color] || "NO_COLOR"} ${Value[this.value]}`;
    }
  };

  // ../src/src/events/event.ts
  var defaults = {
    isCancelable: true
  };
  var Event = class {
    get type() {
      return this._type;
    }
    get isCancelable() {
      return this._isCancelable;
    }
    get canceled() {
      return this._canceled;
    }
    constructor(type, options) {
      if (!type) throw new Error("Event type is mandatory");
      options = Object.assign({}, defaults, options);
      if (typeof options.isCancelable === "undefined")
        options.isCancelable = true;
      this._type = type;
      this._isCancelable = options.isCancelable;
      this._canceled = false;
    }
    preventDefault() {
      if (this.isCancelable) this._canceled = true;
    }
  };

  // ../src/src/events/game-events.ts
  var BeforeDrawEvent = class extends Event {
    /**
     * @param {Player} player   The player will draw
     * @param {number} quantity The quantity of cards will be drawn
     */
    constructor(player, quantity) {
      super("beforedraw");
      this.player = player;
      this.quantity = quantity;
    }
  };
  var DrawEvent = class extends Event {
    /**
     * @param {Player} player The player that has drawn
     * @param {Card[]} cards The cards that were drawn
     */
    constructor(player, cards) {
      super("draw");
      this.player = player;
      this.cards = cards;
    }
  };
  var BeforePassEvent = class extends Event {
    /**
     * @param {Player} player The player that will pass
     */
    constructor(player) {
      super("beforepass");
      this.player = player;
    }
  };
  var BeforeCardPlayEvent = class extends Event {
    /**
     * @param {Card} card The card that will be played
     * @param {Player} player The player that will play
     */
    constructor(card, player) {
      super("beforecardplay");
      this.card = card;
      this.player = player;
    }
  };
  var CardPlayEvent = class extends Event {
    /**
     * @param {Card} card The card that was played
     * @param {Player} player The player that played
     */
    constructor(card, player) {
      super("cardplay");
      this.card = card;
      this.player = player;
    }
  };
  var NextPlayerEvent = class extends Event {
    /**
     * @param {Player} player The new player
     */
    constructor(player) {
      super("nextplayer");
      this.player = player;
    }
  };
  var GameEndEvent = class extends Event {
    /**
     * @param {Player} winner The big winner
     * @param {number} score Player's final score
     */
    constructor(winner, score) {
      super("end", {
        isCancelable: false
      });
      this.winner = winner;
      this.score = score;
    }
  };

  // ../src/src/deck.ts
  var import_shuffle = __toESM(require_src());
  function createUnoDeck() {
    const deck = [];
    const createCards = (qty, value, color) => {
      const cards = [];
      for (let i = 0; i < qty; i++) cards.push(new Card(value, color));
      return cards;
    };
    colors.forEach((color) => {
      deck.push.apply(deck, createCards(1, 0 /* ZERO */, color));
      for (let n = 1 /* ONE */; n <= 9 /* NINE */; n++) {
        deck.push.apply(deck, createCards(2, n, color));
      }
      deck.push.apply(deck, createCards(2, 10 /* DRAW_TWO */, color));
      deck.push.apply(deck, createCards(2, 12 /* SKIP */, color));
      deck.push.apply(deck, createCards(2, 11 /* REVERSE */, color));
    });
    deck.push.apply(deck, createCards(4, 13 /* WILD */));
    deck.push.apply(deck, createCards(4, 14 /* WILD_DRAW_FOUR */));
    return deck;
  }
  var Deck = class {
    constructor() {
      this.shuffle = (0, import_shuffle.shuffle)({ deck: createUnoDeck() });
    }
    get cards() {
      return this.shuffle.cards;
    }
    get length() {
      return this.shuffle.length;
    }
    /**
     * Takes `num` cards (1 by default) from the top of the pile, or as many
     * as are left when there are fewer.
     */
    draw(num) {
      num = Math.min(num === void 0 ? 1 : num, this.length);
      if (num <= 0) return [];
      const drawn = this.shuffle.draw(num);
      return Array.isArray(drawn) ? drawn : [drawn];
    }
    /**
     * Puts the given cards into the pile and shuffles it.
     */
    add(cards) {
      this.shuffle.putOnBottomOfDeck(cards);
      this.shuffle.shuffle();
    }
  };

  // ../src/src/events/cancelable-emitter.ts
  var import_events = __toESM(require_events());
  function createProxyListener(originalListener, context) {
    return function(event) {
      const returnValue = originalListener.call(context, event);
      const shouldContinue = returnValue !== false;
      if (!shouldContinue) event.preventDefault();
      return !event.canceled;
    };
  }
  var CancelableEventEmitter = class extends import_events.EventEmitter {
    on(eventName, listener) {
      return super.on(eventName, createProxyListener(listener, this));
    }
    emit(type, data) {
      throw new Error("Event dispatching must be done via #dispatchEvent");
    }
    /**
     * @param {Event} event
     */
    dispatchEvent(event) {
      return this.listeners(event.type).every(
        (handler) => handler(event)
      );
    }
  };

  // ../src/src/game-directions.ts
  var GameDirection = /* @__PURE__ */ ((GameDirection2) => {
    GameDirection2[GameDirection2["CLOCKWISE"] = 1] = "CLOCKWISE";
    GameDirection2[GameDirection2["COUNTER_CLOCKWISE"] = 2] = "COUNTER_CLOCKWISE";
    return GameDirection2;
  })(GameDirection || {});

  // ../src/src/player.ts
  var Player = class {
    constructor(name) {
      this.hand = [];
      name = !!name ? name.trim() : name;
      if (!name) throw new Error("Player must have a name");
      this.name = name;
    }
    getCardByValue(value) {
      if (!value) return void 0;
      return this.hand.find((c) => c.value === value);
    }
    hasCard(card) {
      return this.findCardIndex(card) !== -1;
    }
    /**
     * Removes the given card from the hand: the same instance if the hand holds it,
     * else a card with the same value and color (any wild card of the same value).
     *
     * @returns the removed card.
     */
    removeCard(card) {
      const i = this.findCardIndex(card);
      if (i === -1) return void 0;
      return this.hand.splice(i, 1)[0];
    }
    findCardIndex(card) {
      if (!card) return -1;
      const same = this.hand.indexOf(card);
      if (same !== -1) return same;
      return this.hand.findIndex(
        (c) => c.value === card.value && (c.color === card.color || c.isWildCard() && c.color === void 0)
      );
    }
    valueOf() {
      return this.name;
    }
    toString() {
      return this.name;
    }
  };

  // ../src/src/game.ts
  var CARDS_PER_PLAYER = 7;
  var Game = class extends CancelableEventEmitter {
    constructor(playerNames, houseRules = []) {
      super();
      this._players = [];
      this._discardPile = [];
      // control vars
      /**
       * The player have draw in his turn?
       */
      this.drawn = false;
      /**
       * Who yelled uno?
       *
       * key: player name
       * value: true/false
       */
      this.yellers = {};
      /**
       * Draw cards that stack (see the CumulativeDrawTwo and CumulativeDrawFour house rules).
       */
      this.stackable = [];
      /**
       * Cards the current player must draw unless they stack another card of `stackValue`.
       */
      this._cardsToDraw = 0;
      /** See the JumpIn house rule. */
      this.jumpInAllowed = false;
      this._players = this.fixPlayers(playerNames);
      houseRules.forEach((rule) => rule.setup(this));
      this.newGame();
    }
    newGame() {
      this.drawPile = new Deck();
      this.direction = 1 /* CLOCKWISE */;
      this._discardPile = [];
      this.yellers = {};
      this.drawn = false;
      this._cardsToDraw = 0;
      this.stackValue = void 0;
      this._winner = void 0;
      this._players.forEach(
        (p) => p.hand = this.drawPile.draw(CARDS_PER_PLAYER)
      );
      let first;
      do {
        first = this.drawPile.draw()[0];
        this._discardPile.push(first);
      } while (first.isSpecialCard());
      this._currentPlayer = this._players[getRandomInt(0, this._players.length - 1)];
    }
    getPlayer(name) {
      const player = this._players[this.getPlayerIndex(name)];
      if (!player) return void 0;
      return player;
    }
    get currentPlayer() {
      return this._currentPlayer;
    }
    set currentPlayer(player) {
      player = this.getPlayer(player.name);
      if (!player) throw new Error("The given player does not exist");
      this._currentPlayer = player;
    }
    get nextPlayer() {
      return this.getNextPlayer();
    }
    get discardedCard() {
      return this._discardPile[this._discardPile.length - 1];
    }
    set discardedCard(card) {
      if (!card) return;
      if (card.color === void 0 || card.color === null)
        throw new Error("Discarded cards cannot have theirs colors as null");
      this._discardPile.push(card);
    }
    /**
     * Cards in the discard pile, the top card last.
     */
    get discardPile() {
      return this._discardPile.slice();
    }
    /**
     * Cards the current player must draw because of stacked draw cards
     * (only with a cumulative house rule; 0 otherwise).
     */
    get cardsToDraw() {
      return this._cardsToDraw;
    }
    /**
     * Whether the current player has already drawn in this turn.
     */
    get hasDrawn() {
      return this.drawn;
    }
    /**
     * Whether the given player has yelled UNO! and still holds the card(s) it was yelled for.
     */
    hasYelledUno(player) {
      const name = typeof player === "string" ? player : player.name;
      return !!this.yellers[name];
    }
    /**
     * The player who emptied their hand, once the game is over.
     */
    get winner() {
      return this._winner;
    }
    get isOver() {
      return this._winner !== void 0;
    }
    /**
     * Lets a player play a card identical to the top of the discard pile out of turn.
     *
     * @internal used by the JumpIn house rule.
     */
    enableJumpIn() {
      this.jumpInAllowed = true;
    }
    /**
     * `player` plays `card` out of turn because it is identical (same value and color) to the
     * top of the discard pile. Play continues from `player`, skipping everyone in between.
     * Only with the JumpIn house rule; wild cards cannot jump in.
     *
     * @fires `beforecardplay`
     * @fires `cardplay`
     * @fires `nextplayer`
     * @fires `end`
     */
    jumpIn(player, card) {
      this.assertNotOver();
      if (!this.jumpInAllowed) throw new Error("Jumping in is not allowed in this game");
      player = this.getPlayer(player.name);
      if (!player) throw new Error("The given player does not exist");
      const top = this.discardedCard;
      if (!card || card.isWildCard() || card.value !== top.value || card.color !== top.color)
        throw new Error(`Only a card identical to ${top} can jump in`);
      if (!player.hasCard(card)) throw new Error(`${player} does not have card ${card} at hand`);
      this._currentPlayer = player;
      this.drawn = false;
      this.play(card);
    }
    /**
     * Lets cards of `value` (DRAW TWO or WILD DRAW FOUR) stack on each other.
     *
     * @internal used by the cumulative house rules.
     */
    enableStacking(value) {
      if (!this.stackable.includes(value)) this.stackable.push(value);
    }
    get players() {
      return this._players;
    }
    get deck() {
      return this.drawPile;
    }
    get playingDirection() {
      return this.direction;
    }
    set playingDirection(dir) {
      if (dir !== 1 /* CLOCKWISE */ && dir != 2 /* COUNTER_CLOCKWISE */)
        throw new Error("Invalid direction");
      if (dir !== this.direction) this.reverseGame();
    }
    /**
     * @fires `beforedraw`
     * @fires `draw`
     */
    draw(player, qty, { silent } = { silent: false }) {
      this.assertNotOver();
      player = player || this._currentPlayer;
      const isCurrent = player.name === this._currentPlayer.name;
      const paysStack = isCurrent && this._cardsToDraw > 0;
      if (isCurrent && this.drawn && !paysStack)
        throw new Error(`${player} has already drawn in this turn`);
      qty = paysStack ? this._cardsToDraw : qty || 1;
      if (!silent && !this.dispatchEvent(new BeforeDrawEvent(player, qty)))
        return;
      const drawnCards = this.privateDraw(player, qty);
      if (paysStack) {
        this._cardsToDraw = 0;
        this.stackValue = void 0;
      }
      if (isCurrent) this.drawn = true;
      if (!silent && !this.dispatchEvent(new DrawEvent(player, drawnCards)))
        return;
      if (paysStack) this.goToNextPlayer();
    }
    /**
     * @fires `beforepass`
     * @fires `nextplayer`
     */
    pass() {
      this.assertNotOver();
      if (this._cardsToDraw > 0)
        throw new Error(
          `${this._currentPlayer} must draw ${this._cardsToDraw} cards before passing`
        );
      if (!this.drawn)
        throw new Error(
          `${this._currentPlayer} must draw at least one card before passing`
        );
      if (!this.dispatchEvent(new BeforePassEvent(this._currentPlayer))) return;
      this.goToNextPlayer();
    }
    /**
     * @fires `beforecardplay`
     * @fires `cardplay`
     * @fires `nextplayer`
     * @fires `end`
     */
    play(card, { silent } = { silent: false }) {
      this.assertNotOver();
      const currentPlayer = this._currentPlayer;
      if (!card) return;
      if (!currentPlayer.hasCard(card))
        throw new Error(`${currentPlayer} does not have card ${card} at hand`);
      if (!silent && !this.dispatchEvent(new BeforeCardPlayEvent(card, this._currentPlayer)))
        return;
      if (card.color == void 0)
        throw new Error("Card must have its color set before playing");
      if (this._cardsToDraw > 0 && !card.is(this.stackValue))
        throw new Error(
          `${currentPlayer} must draw ${this._cardsToDraw} cards or stack a ${Value[this.stackValue]}`
        );
      if (!card.matches(this.discardedCard))
        throw new Error(
          `${this.discardedCard}, from discard pile, does not match ${card}`
        );
      const played = currentPlayer.removeCard(card);
      this._discardPile.push(played);
      if (!silent && !this.dispatchEvent(new CardPlayEvent(card, this._currentPlayer)))
        return;
      if (currentPlayer.hand.length == 0) {
        const score = this.calculateScore();
        this._winner = currentPlayer;
        this.dispatchEvent(new GameEndEvent(this._currentPlayer, score));
        return;
      }
      switch (played.value) {
        case 14 /* WILD_DRAW_FOUR */:
        case 10 /* DRAW_TWO */: {
          const amount = played.value === 10 /* DRAW_TWO */ ? 2 : 4;
          if (this.stackable.includes(played.value)) {
            this._cardsToDraw += amount;
            this.stackValue = played.value;
            break;
          }
          this.privateDraw(this.getNextPlayer(), amount);
          this.goToNextPlayer(true);
          break;
        }
        case 12 /* SKIP */:
          this.goToNextPlayer(true);
          break;
        case 11 /* REVERSE */:
          this.reverseGame();
          if (this._players.length == 2)
            this.goToNextPlayer(true);
          break;
      }
      this.goToNextPlayer();
    }
    /**
     * Yell UNO!
     *
     * @param yellingPlayer
     * Who is yelling UNO!
     * If no player is given, {@link Game.currentPlayer} is used for this value.
     *
     * @returns
     * The players that need to draw because they did not yell Uno while having 1 card.
     */
    uno(yellingPlayer) {
      this.assertNotOver();
      yellingPlayer = yellingPlayer || this._currentPlayer;
      let drawingPlayers;
      if (yellingPlayer.hand.length <= 2 && !this.yellers[yellingPlayer.name]) {
        this.yellers[yellingPlayer.name] = true;
        return [];
      } else {
        drawingPlayers = this._players.filter(
          (p) => p.hand.length == 1 && !this.yellers[p.name]
        );
        if (drawingPlayers.length == 0) {
          drawingPlayers = [yellingPlayer];
        }
      }
      drawingPlayers.forEach((p) => this.privateDraw(p, 2));
      return drawingPlayers;
    }
    /**
     * `accuser` says `accused` has one card and did not yell UNO!
     *
     * If that is true, `accused` draws 2 cards; otherwise the accusation is false
     * and `accuser` draws 2 cards.
     *
     * @returns the player who drew.
     */
    catchUno(accuser, accused) {
      this.assertNotOver();
      accuser = this.getPlayer(accuser.name);
      accused = this.getPlayer(accused.name);
      if (!accuser || !accused) throw new Error("The given player does not exist");
      if (accuser === accused) throw new Error("A player cannot catch themselves");
      const caught = accused.hand.length === 1 && !this.yellers[accused.name];
      const drawing = caught ? accused : accuser;
      this.privateDraw(drawing, 2);
      return drawing;
    }
    fixPlayers(playerNames) {
      if (!playerNames || !playerNames.length || playerNames.length < 2 || playerNames.length > 10)
        throw new Error("There must be 2 to 10 players in the game");
      else if (findDuplicates(playerNames).length)
        throw new Error("Player names must be different");
      return playerNames.map((player) => {
        return new Player(player);
      });
    }
    getNextPlayer() {
      let idx = this.getPlayerIndex(this._currentPlayer);
      if (++idx == this._players.length) idx = 0;
      return this._players[idx];
    }
    getPlayerIndex(playerName) {
      if (typeof playerName !== "string") playerName = playerName.name;
      return this._players.map((p) => p.name).indexOf(playerName);
    }
    /**
     * Set current player to the next in the line,
     * with no validations, reseting all per-turn controllers
     * (`draw`, ...)
     *
     * @fires `nextplayer`
     */
    goToNextPlayer(silent) {
      this.drawn = false;
      this._currentPlayer = this.getNextPlayer();
      if (!silent) this.dispatchEvent(new NextPlayerEvent(this._currentPlayer));
    }
    reverseGame() {
      this._players.reverse();
      this.direction = this.direction == 1 /* CLOCKWISE */ ? 2 /* COUNTER_CLOCKWISE */ : 1 /* CLOCKWISE */;
    }
    /**
     * Add the given amount of cards to the given player's hand
     * from the draw pile.
     *
     * @param player the player to deliver the cards
     * @param amount the amount that must be drawn
     * @returns the drawn cards
     */
    privateDraw(player, amount) {
      if (!player) throw new Error("Player is mandatory");
      if (this.drawPile.length < amount) this.reshuffleDiscardPile();
      const cards = this.drawPile.draw(Math.min(amount, this.drawPile.length));
      player.hand = player.hand.concat(cards);
      this.yellers[player.name] = false;
      return cards;
    }
    /**
     * Moves every card of the discard pile but the top one back into the
     * draw pile, shuffled. Wild cards lose the color they were played as.
     */
    reshuffleDiscardPile() {
      const top = this._discardPile.pop();
      const cards = this._discardPile;
      cards.forEach((c) => {
        if (c.isWildCard()) c.color = void 0;
      });
      this.drawPile.add(cards);
      this._discardPile = top ? [top] : [];
    }
    assertNotOver() {
      if (this.isOver) throw new Error(`The game is over: ${this._winner} won`);
    }
    calculateScore() {
      return this._players.map((player) => player.hand).reduce((amount, cards) => {
        amount += cards.reduce((s, c) => s += c.score, 0);
        return amount;
      }, 0);
    }
  };
  function getRandomInt(min, max) {
    return Math.floor(ccRand() * (max - min + 1)) + min;
  }
  function findDuplicates(array) {
    const uniq = array.map((name, idx) => {
      return { count: 1, name };
    }).reduce((a, b) => {
      a[b.name] = (a[b.name] || 0) + b.count;
      return a;
    }, {});
    const duplicates = Object.keys(uniq).filter((a) => uniq[a] > 1);
    return duplicates;
  }

  // ../src/src/house-rules/cumulative-draw-two.ts
  var cumulative_draw_two_default = {
    setup(game) {
      game.enableStacking(10 /* DRAW_TWO */);
    }
  };

  // ../src/src/house-rules/cumulative-draw-four.ts
  var cumulative_draw_four_default = {
    setup(game) {
      game.enableStacking(14 /* WILD_DRAW_FOUR */);
    }
  };

  // ../src/src/house-rules/jump-in.ts
  var jump_in_default = {
    setup(game) {
      game.enableJumpIn();
    }
  };
  return __toCommonJS(uno_engine_exports);
})();

// ENGINE_END
// CARDS_START (copied from src/cards.js by scripts/build-app.mjs; edit that file, not this)
/* ---------------- Color Clash: a card game played in a Mini App, started with /clash in a group ----------------
   The group gets a post with a Play link (t.me/<bot>/clash?startapp=g<id>). That link opens the game straight from
   the group, no bot chat needed. It needs the "clash" Mini App made once in BotFather (/newapp).
   Rules (from the uno-engine library, see below): match the top card's colour or symbol. Skip, Reverse, +2, Wild (pick a colour), Wild +4.
   +2s stack (the engine's CumulativeDrawTwo house rule): answer a +2 with a +2 and the next player owes 4, and so on; drawing pays it all and loses the turn.
   Wild +4 challenge: a +4 is only fair when you hold no card of the current colour. The next player can take the 4, or challenge:
   a bluff makes the player of the +4 draw 4 instead (the challenger plays on); a fair +4 makes the challenger draw 6 and miss the turn.
   Group admins switch these on/off and set the turn length in the app's Group tools (gset: cc_stack, cc_challenge, cc_turn).
   A game takes the group's settings when it starts (s.rules), so changing them never changes a game already running. Call "Last card!"
   when you're down to one, or anyone can catch you and you draw 2. First to empty their hand wins.
   State is one JSON row per game; every change bumps v, and writes only land if v didn't move (so two taps at once
   can't both apply). Players' apps ask for the state every second or two while open. */

const CC_PRIZE = 100;                          // bananas for winning a /paidclash game, in thousandths (100 = 0.1), until the owner sets another amount
async function ccPrize(env) { // set with /prize or on the website's Admin page; 0 = no prize
  const v = await kvGet(env, 'cc_prize');
  return v !== null && v !== undefined && /^\d+$/.test(v) ? Number(v) : CC_PRIZE;
}
const CC_APP = 'clash';                       // the Mini App's short name in BotFather
const CC_COLORS = ['r', 'y', 'g', 'b'];       // red, yellow, green, blue
const CC_IDLE_KICK = 3;                       // missing this many turns in a row takes you out of the game
const CC_MAX = 10;                            // the engine allows 2 to 10 players
const CC_LOBBY_MS = 60 * 60 * 1000;           // a game nobody starts closes after an hour
const CC_NAMES = { r: 'red', y: 'yellow', g: 'green', b: 'blue' };

// The rules come from the uno-engine library (github.com/danguilherme/uno, MIT licence), pasted in above as
// CC_ENGINE by scripts/build-app.mjs from src/engine.js. Its shuffle is Fisher-Yates; the random numbers it uses
// come from ccRand (crypto) instead of Math.random. The engine keeps the game in objects, so each request loads
// the saved JSON into a fresh engine game (ccGame), applies one move, and saves it back (ccSave).
function ccRand() { return crypto.getRandomValues(new Uint32Array(1))[0] / 4294967296; }
const CC_C2E = { r: 1, b: 2, g: 3, y: 4 }, CC_E2C = { 1: 'r', 2: 'b', 3: 'g', 4: 'y' };
const CC_V2E = { D: 10, R: 11, S: 12, W: 13, W4: 14 }, CC_E2V = { 10: 'D', 11: 'R', 12: 'S', 13: 'W', 14: 'W4' };
// card codes the app uses: r5, bS (skip), gR (reverse), yD (+2), W, W4
function ccCode(card) { return card.value >= 13 ? CC_E2V[card.value] : CC_E2C[card.color] + (card.value <= 9 ? card.value : CC_E2V[card.value]); }
function ccCard(code, color) {
  if (code[0] === 'W') { const c = new CC_ENGINE.Card(CC_V2E[code]); if (color) c.color = CC_C2E[color]; return c; }
  const v = code.slice(1);
  return new CC_ENGINE.Card(/^\d$/.test(v) ? Number(v) : CC_V2E[v], CC_C2E[code[0]]);
}
const ccVal = (c) => (c[0] === 'W' ? c : c.slice(1));
function ccLabel(c) {
  if (c === 'W') return 'Wild';
  if (c === 'W4') return 'Wild +4';
  const v = { S: 'Skip', R: 'Reverse', D: '+2' }[c.slice(1)] || c.slice(1);
  return CC_NAMES[c[0]] + ' ' + v;
}
function ccName(u) { return ([u.first_name, u.last_name].filter(Boolean).join(' ') || (u.username ? '@' + u.username : 'Player')).slice(0, 32); }
// Every move is logged as an event with a running number, so the app can replay each one in order (animations
// and the play-by-play feed), even if several happened between two of its checks.
function ccLog(s, text, ev) { s.seq = (s.seq || 0) + 1; s.log.push({ n: s.seq, text, ...(ev || {}) }); if (s.log.length > 30) s.log.shift(); }
const ccWho = (s, id) => (s.players.find((p) => String(p.id) === String(id)) || { name: 'Someone' }).name;

// The rules a game is played with. Games from before these settings existed keep what they had: +2 stacking, no challenge, 45s.
const ccR = (s) => ({ stack: 1, challenge: 0, turn: 45, ...(s.rules || {}) });
const ccTurnMs = (s) => ccR(s).turn * 1000;
const ccRulesFrom = (gs) => ({ stack: gs.cc_stack ? 1 : 0, challenge: gs.cc_challenge ? 1 : 0, turn: gs.cc_turn });
const ccRules = (s) => (ccR(s).stack ? [CC_ENGINE.CumulativeDrawTwo] : []);   // +2 stacking
// saved JSON -> engine game. Player names inside the engine are Telegram ids (they must be unique).
function ccGame(s) {
  const E = CC_ENGINE;
  const g = new E.Game(s.players.map((p) => String(p.id)), ccRules(s));
  g._players = s.players.map((p) => { const x = new E.Player(String(p.id)); x.hand = p.hand.map((c) => ccCard(c)); return x; });
  g.drawPile.shuffle.cards = s.deck.map((c) => ccCard(c));
  g.drawPile.shuffle.length = s.deck.length;
  g._discardPile = s.pile.map((c) => { const [code, col] = c.split(':'); return ccCard(code, col); });
  g.direction = s.dir === -1 ? E.GameDirection.COUNTER_CLOCKWISE : E.GameDirection.CLOCKWISE;
  g._currentPlayer = g._players.find((x) => x.name === String(s.cur)) || g._players[0];
  g.drawn = !!s.drawn;
  g.yellers = { ...(s.yellers || {}) };
  // cards owed: a +2 stack waiting to be answered, or a Wild +4 waiting to be taken or challenged (s.w4)
  g._cardsToDraw = s.stack || 0; g.stackValue = s.stack ? (s.w4 ? CC_V2E.W4 : CC_V2E.D) : undefined;
  return g;
}
// engine game -> saved JSON (players keep the engine's seating order, which flips on Reverse)
function ccSave(s, g, newTurn) {
  const byId = Object.fromEntries(s.players.map((p) => [String(p.id), p]));
  s.players = g.players.map((x) => Object.assign(byId[x.name], { hand: x.hand.map(ccCode) }));
  s.deck = g.deck.cards.map(ccCode);
  s.pile = g.discardPile.map((c) => ccCode(c) + (c.isWildCard() ? ':' + CC_E2C[c.color] : ''));
  const top = g.discardedCard;
  s.top = ccCode(top); s.color = CC_E2C[top.color];
  s.dir = g.playingDirection === CC_ENGINE.GameDirection.COUNTER_CLOCKWISE ? -1 : 1;
  s.yellers = Object.fromEntries(Object.entries(g.yellers).filter(([, v]) => v));
  s.drawn = g.hasDrawn;
  s.stack = g.cardsToDraw || 0;
  const cur = Number(g.currentPlayer.name);
  if (newTurn || cur !== s.cur) { s.cur = cur; s.turnAt = Date.now(); }
  if (g.winner) ccFinish(s, byId[g.winner.name]);
}

function ccStart(s) {
  const g = new CC_ENGINE.Game(s.players.map((p) => String(p.id)), ccRules(s));
  s.log = []; s.winner = null; s.cur = null; s.status = 'play'; s.startedAt = Date.now();
  for (const p of s.players) p.idle = 0;
  ccSave(s, g, true);
  ccLog(s, `Game on! ${ccWho(s, s.cur)} goes first.`, { t: 'start', who: s.cur });
}
function ccFinish(s, p) {
  s.status = 'done'; s.winner = { id: p.id, name: p.name }; s.endedAt = Date.now();
  ccLog(s, `🏆 ${p.name} won!`, { t: 'win', who: p.id });
}

// Take someone out of a running game (left, or missed too many turns). Their cards go under the deck.
function ccDrop(s, id, why) {
  const g = ccGame(s), x = g.getPlayer(String(id));
  if (!x) return;
  const wasTurn = g.currentPlayer === x;
  if (wasTurn) { g._cardsToDraw = 0; g.stackValue = undefined; s.w4 = null; g.goToNextPlayer(true); }   // cards they owed go away with them
  else if (s.w4 && String(s.w4.by) === String(id)) { g._cardsToDraw = 0; g.stackValue = undefined; s.w4 = null; } // the +4 can't be challenged any more: let it go
  g._players.splice(g._players.indexOf(x), 1);
  g.drawPile.shuffle.putOnBottomOfDeck(x.hand);
  delete g.yellers[x.name];
  const name = ccWho(s, id);
  ccSave(s, g, wasTurn);
  ccLog(s, `${name} ${why}.`, { t: 'out', who: Number(id) });
  if (s.players.length < 2) { if (s.players.length) ccFinish(s, s.players[0]); else s.status = 'done'; }
}
function ccRemove(s, idx, why) {
  const p = s.players[idx];
  if (s.status === 'play') return ccDrop(s, p.id, why);
  s.players.splice(idx, 1);
  if (s.status === 'lobby' && s.host === p.id && s.players.length) s.host = s.players[0].id;
}

// A turn that ran out: draw a card for them (unless they already drew) and pass.
function ccTimeouts(s) {
  if (s.status === 'play' && s.cur == null) { s.status = 'cancelled'; return true; } // a game saved by the old version
  let changed = false, guard = 0;
  while (s.status === 'play' && Date.now() - s.turnAt > ccTurnMs(s) && guard++ < 20) {
    const at = s.turnAt, p = s.players.find((x) => x.id === s.cur);
    p.idle = (p.idle || 0) + 1;
    changed = true;
    if (p.idle >= CC_IDLE_KICK) { ccDrop(s, p.id, `missed ${CC_IDLE_KICK} turns and is out`); continue; }
    const g = ccGame(s), owed = g.cardsToDraw;
    if (owed) { g.draw(); s.w4 = null; }   // a +2 stack or a +4: they take all of it, and the turn moves on
    else { if (!g.hasDrawn) g.draw(); g.pass(); }
    ccSave(s, g, true);
    s.turnAt = Math.min(Date.now(), at + ccTurnMs(s)); // catch up fairly if several ran out
    ccLog(s, owed ? `${p.name} ran out of time and drew ${owed} cards.` : `${p.name} ran out of time and drew a card.`, { t: 'timeout', who: p.id, k: owed || 1 });
  }
  return changed;
}

// engine errors -> plain words
function ccErr(e) {
  const m = String((e && e.message) || e);
  if (/does not match/.test(m)) return "That card doesn't match.";
  if (/already drawn/.test(m)) return 'You already drew this turn. Play a card or pass.';
  if (/must draw at least one/.test(m)) return 'Draw a card first.';
  if (/does not have card/.test(m)) return "You don't have that card.";
  const st = /must draw (\d+) cards or stack/.exec(m);
  if (st) return `Play a +2, or tap the deck to draw ${st[1]}.`;
  if (/must draw \d+ cards/.test(m)) return m.replace(/^\S+ /, 'You ');
  return 'That move is not allowed.';
}

// One player's move. Returns an error string, or '' when done.
function ccMove(s, me, op, b) {
  const idx = s.players.findIndex((p) => p.id === me.id), p = s.players[idx];
  if (op === 'join') {
    if (s.status !== 'lobby') return 'This game already started.';
    if (p) return '';
    if (s.run && s.host === me.id) return "You're running this game, so you can't play in it.";
    if (s.players.length >= CC_MAX) return `The game is full (${CC_MAX} players).`;
    s.players.push({ id: me.id, name: ccName(me), hand: [], idle: 0 });
    return '';
  }
  if (op === 'leave') {
    if (!p) return '';
    ccRemove(s, idx, 'left the game');
    if (s.status === 'lobby' && !s.players.length && !s.run) s.status = 'cancelled';
    return '';
  }
  if (op === 'close') { // /paidclash: the one running it calls it off before it starts
    if (!s.run || s.host !== me.id || s.status !== 'lobby') return "You can't close this game.";
    s.status = 'cancelled';
    return '';
  }
  if (op === 'start') {
    if (s.status !== 'lobby') return 'This game already started.';
    if (s.host !== me.id) return 'Only the person who started the game can begin it.';
    if (s.players.length < 2) return 'You need at least 2 players.';
    ccStart(s);
    return '';
  }
  if (s.status !== 'play') return 'The game is not running.';
  if (!p) return "You're watching this game, not playing.";
  const g = ccGame(s), mine = g.getPlayer(String(me.id));
  try {
    if (op === 'uno') { // call LAST CARD (allowed with 1 or 2 cards, any time)
      if (mine.hand.length > 2) return 'You can only call LAST CARD with 1 or 2 cards left.';
      if (g.hasYelledUno(mine)) return '';
      g.uno(mine); ccSave(s, g);
      ccLog(s, `${p.name}: LAST CARD! 🔥`, { t: 'uno', who: p.id });
      return '';
    }
    if (op === 'catch') {
      const target = g.players.find((x) => x.name === String(b.target)) || g.players.find((x) => x !== mine && x.hand.length === 1 && !g.hasYelledUno(x));
      if (!target || target === mine || target.hand.length !== 1 || g.hasYelledUno(target)) return 'Too late, nobody to catch.';
      const drew = g.catchUno(mine, target);
      ccSave(s, g);
      const ok = drew === target;
      ccLog(s, ok ? `${p.name} caught ${ccWho(s, target.name)} not calling last card: +2 cards!` : `${p.name} called a catch that wasn't there: +2 cards for ${p.name}.`, { t: 'catch', by: p.id, who: Number(drew.name), ok, k: 2 });
      return '';
    }
    if (g.currentPlayer !== mine) return "It's not your turn.";
    p.idle = 0;
    if (op === 'draw') {
      const owed = g.cardsToDraw, w4 = s.w4;
      if (owed) {   // pay a +2 stack or take a +4: draw all of it, turn over
        g.draw(); s.w4 = null; ccSave(s, g, true);
        ccLog(s, w4 ? `${p.name} took the 4 cards.` : `${p.name} drew ${owed} cards from the +2 stack.`, { t: 'hit', who: p.id, k: owed });
        return '';
      }
      g.draw();
      const top = g.discardedCard;
      if (!mine.hand.some((c) => c.matches(top))) { g.pass(); ccSave(s, g, true); ccLog(s, `${p.name} drew a card and passed.`, { t: 'draw', who: p.id, k: 1, passed: true }); }
      else { ccSave(s, g); ccLog(s, `${p.name} drew a card.`, { t: 'draw', who: p.id, k: 1 }); }
      return '';
    }
    if (op === 'challenge') {   // say the +4 was a bluff
      const w4 = s.w4;
      if (!w4) return 'There is no Wild +4 to challenge.';
      const by = g.getPlayer(String(w4.by)), byName = ccWho(s, w4.by), col = CC_NAMES[w4.color] || 'that colour';
      s.w4 = null; g._cardsToDraw = 0; g.stackValue = undefined;
      if (w4.bluff && by) {   // caught: they draw 4, the challenger plays on
        g.draw(by, 4, { silent: true }); delete g.yellers[by.name];
        ccSave(s, g);
        ccLog(s, `${p.name} challenged the +4 and was right: ${byName} had a ${col} card. ${byName} draws 4, ${p.name} plays on.`, { t: 'challenge', by: p.id, who: w4.by, ok: true, k: 4 });
      } else {                // it was fair: the challenger draws 6 and misses the turn
        g._cardsToDraw = 6; g.draw(); ccSave(s, g, true);
        ccLog(s, `${p.name} challenged, but ${byName}'s +4 was fair (no ${col} card). ${p.name} draws 6 and is skipped.`, { t: 'challenge', by: p.id, who: p.id, ok: false, k: 6 });
      }
      return '';
    }
    if (s.w4) return 'Take the 4 cards or challenge first.';
    if (op === 'pass') {
      g.pass(); ccSave(s, g, true);
      ccLog(s, `${p.name} passed.`, { t: 'pass', who: p.id });
      return '';
    }
    if (op === 'play') {
      const code = String(b.card || '');
      if (!/^([rygb]([0-9]|[SRD])|W4?)$/.test(code)) return "You don't have that card.";
      const want = ccCard(code);
      const card = mine.hand.find((c) => c.value === want.value && (c.isWildCard() || c.color === want.color));
      if (!card) return "You don't have that card.";
      if (card.isWildCard()) {
        if (!CC_COLORS.includes(b.color)) return 'Pick a colour.';
        card.color = CC_C2E[b.color];
      }
      // Wild +4 with the challenge rule: it waits for the next player instead of hitting at once. Was it a bluff?
      // (fair only when you hold no card of the current colour; other wilds don't count)
      const w4c = card.value === CC_V2E.W4 && ccR(s).challenge ? { by: p.id, color: s.color, bluff: mine.hand.some((c) => c !== card && !c.isWildCard() && CC_E2C[c.color] === s.color) } : null;
      if (w4c) g.enableStacking(CC_V2E.W4);
      const called = !!b.call && mine.hand.length === 2 && !g.hasYelledUno(mine);
      if (called) g.uno(mine);
      const next = g.getNextPlayer(), n = g.players.length;
      g.play(card);
      ccSave(s, g, true);
      ccLog(s, `${p.name} played ${ccLabel(code)}${card.isWildCard() ? ' → ' + CC_NAMES[s.color] : ''}.`, { t: 'play', by: p.id, card: code, color: s.color, left: mine.hand.length });
      if (s.status !== 'play') return '';
      if (called && mine.hand.length === 1) ccLog(s, `${p.name}: LAST CARD! 🔥`, { t: 'uno', who: p.id });
      const v = ccVal(code);
      const nid = Number(next.name);
      if (w4c) { s.w4 = w4c; ccLog(s, `${ccWho(s, nid)}: take 4, or challenge?`, { t: 'w4', who: nid, by: p.id, k: 4, color: w4c.color }); return ''; }
      if (v === 'S') ccLog(s, `${ccWho(s, nid)} is skipped.`, { t: 'skip', who: nid });
      else if (v === 'R') ccLog(s, n === 2 ? `Reverse! ${ccWho(s, nid)} is skipped.` : 'The order is reversed.', { t: 'rev', who: n === 2 ? nid : null, dir: s.dir });
      else if (v === 'D' && s.stack) ccLog(s, `+${s.stack}! ${ccWho(s, nid)} must play a +2 or draw ${s.stack}.`, { t: 'stack', who: nid, k: s.stack });
      else if (v === 'D' || v === 'W4') ccLog(s, `${ccWho(s, nid)} draws ${v === 'D' ? 2 : 4} and is skipped.`, { t: 'hit', who: nid, k: v === 'D' ? 2 : 4 });
      return '';
    }
  } catch (e) { return ccErr(e); }
  return 'Unknown move.';
}

// What one person sees: their own hand, everyone else's card count.
function ccView(g, s, uid) {
  const me = s.players.find((p) => p.id === uid), yell = s.yellers || {};
  const playing = s.status === 'play';
  return {
    id: g.id, v: g.v, status: s.status, host: s.host, chat: g.chat_title || '',
    players: s.players.map((p) => ({ id: p.id, name: p.name, n: (p.hand || []).length, turn: playing && p.id === s.cur })),
    top: s.top || null, color: s.color || null, dir: s.dir || 1, deck: (s.deck || []).length,
    stack: playing ? s.stack || 0 : 0,
    w4: playing && s.w4 ? { by: s.w4.by, color: s.w4.color } : null,   // never send whether it was a bluff
    rules: ccR(s),
    hand: me ? me.hand : null, drew: !!(me && playing && s.cur === uid && s.drawn),
    yelled: !!(me && yell[String(uid)]),
    uncalled: playing ? s.players.filter((p) => p.hand.length === 1 && !yell[String(p.id)]).map((p) => p.id) : [],
    log: (s.log || []).map((l) => (typeof l === 'string' ? { n: 0, text: l } : l)), winner: s.winner || null, prize: s.prize ? bnFmt(s.prize) : null, free: s.free ? 1 : 0, run: s.run ? 1 : 0, hostName: s.run ? s.hostName : null,
    under: (s.pile || []).slice(-4, -1), // the cards just below the top, so the pile looks like a pile
    pileN: (s.pile || []).length,
    turnEndsAt: playing ? s.turnAt + ccTurnMs(s) : null, now: Date.now(), me: uid, max: CC_MAX,
  };
}

function ccPostText(s, byName) {
  const names = s.players.map((p) => esc(p.name));
  if (s.status === 'lobby') return `🃏 <b>Color Clash</b>\n${s.run ? 'Run' : 'Started'} by ${byName}\n\n👥 <b>Players (${names.length}/${CC_MAX})</b>\n${names.join('\n') || '–'}\n\n${s.prize ? `🍌 The winner gets <b>${bnFmt(s.prize)} bananas</b>.\n\n` : s.free ? '🆓 Free game, no prize.\n\n' : ''}Tap <b>Play</b> to join. ${s.run ? 'The person running it' : 'The person who started it'} begins the game once everyone's in.`;
  if (s.status === 'play') return `🃏 <b>Color Clash is on!</b>\n\n👥 ${names.join(', ')}\n\nTap <b>Watch</b> to follow the game.`;
  if (s.status === 'cancelled') return '🃏 <b>Color Clash</b>\n\nThis game was closed. Start a new one with /clash.';
  return s.winner ? `🃏 <b>Color Clash</b>\n\n🏆 <b>${esc(s.winner.name)}</b> won!${s.prize ? `\n🍌 <b>+${bnFmt(s.prize)} bananas</b>${s.winner.linked ? '' : '. Send /connect to connect your Kick account and collect them.'}` : ''}\n\nStart another with /clash.` : '🃏 <b>Color Clash</b>\n\nGame over. Start another with /clash.';
}
async function ccLink(env, id) { return `https://t.me/${(await kvGet(env, 'bot_username')) || 'LiveToolBot'}/${CC_APP}?startapp=g${id}`; }
async function ccPostKb(env, g, s) {
  if (s.status === 'done' || s.status === 'cancelled') return { inline_keyboard: [] };
  return { inline_keyboard: [[{ text: s.status === 'play' ? '👀 Watch' : '🃏 Play', url: await ccLink(env, g.id) }]] };
}
async function ccUpdatePost(env, g, s) {
  if (!g.msg_id) return;
  await tg(env, 'editMessageText', { chat_id: g.chat_id, message_id: g.msg_id, parse_mode: 'HTML', text: ccPostText(s, g.by_name), reply_markup: await ccPostKb(env, g, s), link_preview_options: { is_disabled: true } });
}

// /clash in a group: open a new game (or point to the one already going there)
async function ccStartCmd(env, msg, ctx) {
  const chatId = msg.chat.id, where = msg.is_topic_message && msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {};
  const say = (text, kb) => tg(env, 'sendMessage', { chat_id: chatId, ...where, parse_mode: 'HTML', text, ...(kb ? { reply_markup: kb } : {}), reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } });
  if (!['group', 'supergroup'].includes(msg.chat.type)) return say('Color Clash is played in groups. Add me to a group and type /clash there.');
  if (!msg.from || (msg.sender_chat && msg.sender_chat.id === chatId)) return say('Send /clash as yourself (not as the group) so I know who is playing.');
  // Who may open a normal game is a group setting (cc_start). Everyone else's /clash opens a free game instead (no prize),
  // unless the group switched free games off (cc_free). Joining is always open to everyone.
  const set = await gtSettings(env, chatId), who = set.cc_start;
  let free = false;
  if (who !== 'all') {
    const m = await tg(env, 'getChatMember', { chat_id: chatId, user_id: msg.from.id }), st = m.ok ? m.result.status : '';
    free = !(st === 'creator' || (who === 'admin' && st === 'administrator'));
  }
  // A /paidclash game and a normal one can be open at the same time, so neither blocks the other.
  // A paid game that is still waiting for players comes first (not for the one running it, who can't play in it).
  const { results: going } = await db(env, "SELECT id, status, host_id, json_extract(state, '$.prize') AS prize FROM cc_games WHERE chat_id=? AND status IN ('lobby','play') AND updated > ? ORDER BY id DESC", chatId, Date.now() - 2 * 3600000).all();
  const open = going.find((g) => g.prize && g.status === 'lobby' && g.host_id !== msg.from.id) || going.find((g) => !g.prize) || (free && !set.cc_free && going[0]);
  if (open) return say('There is already a game here. Tap below to join or watch it.', { inline_keyboard: [[{ text: '🃏 Open the game', url: await ccLink(env, open.id) }]] });
  if (free && !set.cc_free) {
    const r = await say(who === 'owner' ? 'Only the group owner can start a game here.' : 'Only admins can start a game here.');
    const ids = r && r.ok ? [msg.message_id, r.result.message_id] : [msg.message_id];
    const p = new Promise((ok) => setTimeout(ok, 5000)).then(() => tg(env, 'deleteMessages', { chat_id: chatId, message_ids: ids })).catch(() => {});
    if (ctx && ctx.waitUntil) ctx.waitUntil(p);
    return;
  }
  const s = { status: 'lobby', host: msg.from.id, players: [{ id: msg.from.id, name: ccName(msg.from), hand: [], idle: 0 }], log: [], rules: ccRulesFrom(set) };
  if (free) s.free = 1;
  return ccOpen(env, msg, where, s);
}

// "/paidclash" (or "/paidclash 0.5"): a game with a banana prize that the bot's owner runs without playing in it.
// Owner only; nobody else gets an answer.
async function ccPaidCmd(env, msg) {
  if (!msg.from || msg.from.id !== (await ownerId(env))) return;
  const say = bnReply(env, msg), chatId = msg.chat.id, a = (msg.text || '').trim().split(/\s+/)[1];
  if (!['group', 'supergroup'].includes(msg.chat.type)) return say('Type /paidclash in the group where the game should be.');
  const prize = a === undefined ? await ccPrize(env) : bnAmount(a);
  if (!prize) return say(a === undefined ? 'The prize is set to 0. Say how much: <code>/paidclash 0.5</code>' : 'Write it like this: <code>/paidclash 0.5</code>. From 0.001 to 10000.');
  const open = await db(env, "SELECT id FROM cc_games WHERE chat_id=? AND status IN ('lobby','play') AND json_extract(state, '$.prize') > 0 AND updated > ? ORDER BY id DESC LIMIT 1", chatId, Date.now() - 2 * 3600000).first();
  if (open) return tg(env, 'sendMessage', { chat_id: chatId, ...(msg.is_topic_message && msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {}), text: 'There is already a paid game here.',
    reply_markup: { inline_keyboard: [[{ text: '🃏 Open the game', url: await ccLink(env, open.id) }]] }, reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } });
  return ccOpen(env, msg, msg.is_topic_message && msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {},
    { status: 'lobby', host: msg.from.id, hostName: ccName(msg.from), run: 1, prize, players: [], log: [], rules: ccRulesFrom(await gtSettings(env, chatId)) });
}

// save a new game and post it in the group
async function ccOpen(env, msg, where, s) {
  const chatId = msg.chat.id, now = Date.now(), byName = gwWho(msg.from);
  const ins = await db(env, 'INSERT INTO cc_games (chat_id, thread_id, host_id, status, state, v, created, updated, chat_title, by_name) VALUES (?,?,?,?,?,?,?,?,?,?)',
    chatId, where.message_thread_id || null, msg.from.id, 'lobby', JSON.stringify(s), 1, now, now, msg.chat.title || '', byName).run();
  const g = { id: ins.meta.last_row_id, chat_id: chatId, by_name: byName };
  const sent = await tg(env, 'sendMessage', { chat_id: chatId, ...where, parse_mode: 'HTML', text: ccPostText(s, byName), reply_markup: await ccPostKb(env, g, s), link_preview_options: { is_disabled: true } });
  if (!sent.ok) { await db(env, 'DELETE FROM cc_games WHERE id=?', g.id).run(); return; }
  await db(env, 'UPDATE cc_games SET msg_id=? WHERE id=?', sent.result.message_id, g.id).run();
  await tg(env, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id });
}

// Hold a "what's new?" request open (up to 9 seconds) until the game changes, so moves reach everyone almost at once
// with fewer requests. Changes made on this copy of the worker are noticed from memory; others with one small read.
const ccSeen = new Map(); // game id -> newest version made here
const CC_HOLD_MS = 9000, CC_HOLD_READ_MS = 600;
async function ccWait(env, id, v) {
  const end = Date.now() + CC_HOLD_MS; let read = 0, stop = end;
  while (Date.now() < stop) {
    if ((ccSeen.get(id) || 0) > v) return;
    if (Date.now() >= read) {
      const g = await db(env, "SELECT v, status, json_extract(state, '$.turnAt') AS at, json_extract(state, '$.rules.turn') AS turn FROM cc_games WHERE id=?", id).first();
      if (!g || g.v !== v || (g.status !== 'play' && g.status !== 'lobby')) return;
      if (g.status === 'play' && g.at) stop = Math.min(end, g.at + (g.turn || 45) * 1000 + 50); // a turn running out is a change too
      read = Date.now() + CC_HOLD_READ_MS;
    }
    await new Promise((ok) => setTimeout(ok, 120));
  }
}

// The game's Mini App talks to this. Body: { initData, game, op, v, card, color, call }
async function ccApi(req, env, ctx) {
  await ensureSchema(env);
  const json = (d, status = 200) => Response.json(d, { status });
  let b; try { b = await req.json(); } catch (_) { return json({ error: 'Bad request' }, 400); }
  const me = await verifyInitData(env, b.initData);
  if (!me || !me.id) return json({ error: 'Open the game from Telegram.' }, 401);
  const id = Number(String(b.game || '').replace(/^g/, ''));
  if (!id) return json({ error: 'No game picked. Open it from the Play button in your group.' }, 400);
  const op = String(b.op || 'state');
  if (op === 'state' && b.hold && Number(b.v) > 0) await ccWait(env, id, Number(b.v));
  for (let attempt = 0; attempt < 4; attempt++) {
    const g = await db(env, 'SELECT * FROM cc_games WHERE id=?', id).first();
    if (!g) return json({ error: "This game doesn't exist anymore." }, 404);
    const s = JSON.parse(g.state);
    const before = s.status, beforePlayers = s.players.map((p) => p.id).join(',');
    let rulesNew = false;
    if (s.status === 'lobby') { // the group's current game settings (admins can change them until the game starts)
      const r = ccRulesFrom(await gtSettings(env, g.chat_id));
      if (JSON.stringify(r) !== JSON.stringify(s.rules)) { s.rules = r; rulesNew = true; }
    }
    let changed = ccTimeouts(s) || rulesNew, err = '';
    if (s.status === 'lobby' && Date.now() - g.created > CC_LOBBY_MS) { s.status = 'cancelled'; changed = true; }
    if (op !== 'state') { err = ccMove(s, me, op, b); if (!err) changed = true; }
    if (!changed) {
      if (err) return json({ error: err, state: ccView(g, s, me.id) }, 400);
      return json(Number(b.v) === g.v ? { same: true, v: g.v, now: Date.now() } : ccView(g, s, me.id));
    }
    const pays = s.prize && s.winner && s.status === 'done' && before !== 'done';
    if (pays) s.winner.linked = !!(await connectedAs(env, s.winner.id));
    const save = db(env, 'UPDATE cc_games SET state=?, status=?, v=v+1, updated=? WHERE id=? AND v=?', JSON.stringify(s), s.status, Date.now(), id, g.v);
    // the prize is saved together with the result, so a finished game always pays, and only once
    const w = pays ? (await env.DB.batch([save, bnPayGame(env, id)]))[0] : await save.run();
    if (!w.meta.changes) continue; // someone else moved at the same moment: try again on the fresh state
    g.v++; ccSeen.set(id, g.v); if (ccSeen.size > 300) ccSeen.delete(ccSeen.keys().next().value);
    if (s.status !== before || (s.status === 'lobby' && s.players.map((p) => p.id).join(',') !== beforePlayers)) {
      const p = ccUpdatePost(env, g, s).catch(() => {});
      if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
    }
    return json(ccView(g, s, me.id));
  }
  return json({ error: 'Busy, try again.' }, 409);
}

// CARDS_END

// PLAY_HTML_START (generated from src/play.html by scripts/build-app.mjs)
const PLAY_HTML = "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover, user-scalable=no\">\n<title>Color Clash</title>\n<script src=\"https://telegram.org/js/telegram-web-app.js\"></script>\n<style>\n  :root {\n    --bg: #0e1013; --panel: #191b1f; --panel2: #24272c; --line: #2f333a; --text: #eff1f3; --muted: #8b929b; --accent: #53fc18;\n    --r: #ff4d4d; --y: #ffc933; --g: #53fc18; --b: #3aa0ff; --ease: cubic-bezier(.16, 1, .3, 1); --amb: #53fc18;\n  }\n  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }\n  html, body { margin: 0; background: var(--bg); color: var(--text); height: 100%; }\n  body { font: 15px/1.35 Inter, -apple-system, \"Segoe UI\", Roboto, system-ui, sans-serif; overflow: hidden; user-select: none; -webkit-user-select: none; }\n  button { font: inherit; color: inherit; border: 0; cursor: pointer; }\n  #app { height: 100%; display: flex; flex-direction: column; max-width: 560px; margin: 0 auto; position: relative; }\n  .center { flex: 1; display: grid; place-items: center; text-align: center; padding: 24px; color: var(--muted); }\n\n  /* header */\n  .head { display: flex; align-items: center; gap: 10px; padding: 10px 14px 6px; position: relative; z-index: 2; }\n  .logo { display: flex; gap: 2px; }\n  .logo i { width: 8px; height: 13px; border-radius: 2px; display: block; animation: logo 2.4s ease-in-out infinite; }\n  .logo i:nth-child(2) { animation-delay: .12s; } .logo i:nth-child(3) { animation-delay: .24s; } .logo i:nth-child(4) { animation-delay: .36s; }\n  .head h1 { font-size: 17px; margin: 0; font-weight: 900; letter-spacing: -.01em; }\n  .head h1 span { color: var(--accent); }\n  .head .where { color: var(--muted); font-size: 12px; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; flex: 1; text-align: right; }\n  .histbtn { flex: none; background: var(--panel2); border-radius: 4px; padding: 6px 10px; font-size: 12px; font-weight: 800; color: var(--text); }\n\n  /* buttons */\n  .btn { display: inline-flex; align-items: center; justify-content: center; gap: 8px; min-height: 46px; padding: 0 18px; border-radius: 4px; font-weight: 800; background: var(--panel2); transition: transform .15s var(--ease), opacity .2s; position: relative; overflow: hidden; }\n  .btn:active { transform: scale(.96); }\n  .btn.primary { background: var(--accent); color: #0b0e0f; }\n  .btn.primary.ready::after { content: \"\"; position: absolute; inset: 0; background: linear-gradient(105deg, transparent 35%, rgba(255,255,255,.55) 50%, transparent 65%); transform: translateX(-100%); animation: shine 2.2s ease-in-out infinite; }\n  .btn.danger { color: #ff6b6b; }\n  .btn:disabled { opacity: .45; pointer-events: none; }\n  .btn.wide { width: 100%; }\n\n  /* lobby */\n  .lobby { flex: 1; overflow: auto; padding: 6px 14px 20px; display: grid; gap: 12px; align-content: start; position: relative; z-index: 1; }\n  .box { background: color-mix(in srgb, var(--panel) 92%, transparent); border-radius: 4px; padding: 14px; }\n  .box h2 { margin: 0 0 10px; font-size: 13px; text-transform: uppercase; letter-spacing: .12em; color: var(--muted); display: flex; justify-content: space-between; }\n  .plist { display: grid; gap: 6px; }\n  .pl { display: flex; align-items: center; gap: 10px; padding: 8px 10px; border-radius: 4px; background: var(--panel2); }\n  .pl.new { animation: joinIn .7s var(--ease) backwards; }\n  .pl .nm { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 700; }\n  .pl .tag { font-size: 11px; font-weight: 800; color: var(--accent); text-transform: uppercase; letter-spacing: .08em; }\n  .waitdots i { display: inline-block; width: 6px; height: 6px; border-radius: 50%; background: currentColor; margin: 0 2px; animation: dot 1.2s ease-in-out infinite; }\n  .waitdots i:nth-child(2) { animation-delay: .15s; } .waitdots i:nth-child(3) { animation-delay: .3s; }\n  .rules { color: var(--muted); font-size: 13.5px; margin: 0; padding-left: 18px; }\n  .rules li + li { margin-top: 4px; }\n  .floaters { position: fixed; inset: 0; pointer-events: none; overflow: hidden; z-index: 0; }\n  .floaters .cc { position: absolute; opacity: .16; animation: drift linear infinite; will-change: transform; }\n\n  .av { width: 30px; height: 30px; border-radius: 50%; display: grid; place-items: center; font-weight: 900; font-size: 13px; color: #0b0e0f; flex: none; position: relative; }\n\n  /* turn pill: whose turn it is, and the time left as its fill */\n  .bar { padding: 2px 14px 0; position: relative; z-index: 2; }\n  .turnpill { position: relative; height: 36px; border-radius: 4px; background: var(--panel); overflow: hidden; display: grid; place-items: center; }\n  .turnpill i { position: absolute; inset: 0; background: var(--panel2); transform-origin: 0 50%; transition: transform .26s linear, background .3s; }\n  .turnpill span { position: relative; font-weight: 800; font-size: 14.5px; color: var(--text); max-width: 94%; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: color .2s; }\n  .turnpill.mine i { background: var(--accent); } .turnpill.mine { background: #2b6d14; } .turnpill.mine span { color: #0b0e0f; }\n  .turnpill.low i { background: #ff4d4d; } .turnpill.low.mine { background: #7a2626; }\n  .ticker { height: 30px; padding: 0 14px; display: flex; align-items: center; justify-content: center; position: relative; z-index: 2; overflow: hidden; }\n  .ticker .fr, .ticker .fr:first-child { background: none; min-height: 0; height: 30px; padding: 0; font-size: 12.5px; color: var(--muted); max-width: 100%; }\n  .ticker .mc { width: 15px; height: 21px; font-size: 9px; }\n\n  /* players: seats around the table. left/top come from seatAll(), so animations are free to use transform */\n  .chip { position: absolute; width: 0; height: 0; z-index: 2; transition: left .5s var(--ease), top .5s var(--ease), opacity .4s; }\n  .table.snap .chip, .table.snap .mid { transition: none; }\n  .chip .ring { position: absolute; left: -24px; top: -28px; width: 48px; height: 48px; border-radius: 50%; display: grid; place-items: center; background: conic-gradient(var(--tc, var(--accent)) calc(var(--p, 0) * 1%), #30353c 0); transition: --p .26s linear; z-index: 1; }\n  .chip .ring .av { width: 40px; height: 40px; font-size: 17px; box-shadow: 0 0 0 2px #131518; }\n  .chip .ring::before { content: \"\"; position: absolute; inset: -7px; border-radius: 50%; background: radial-gradient(closest-side, transparent 78%, var(--gl, var(--accent)) 80%, transparent); opacity: 0; transition: opacity .3s; }\n  .chip.turn .ring::before { animation: halo 1.6s ease-in-out infinite; }\n  .chip.one .ring::before { --gl: #ff4d4d; opacity: .55; } .chip.fire .ring::before { --gl: #ff9d00; opacity: .9; }\n  .chip .nm { position: absolute; top: 23px; left: 0; transform: translateX(-50%); font-weight: 700; font-size: 12px; line-height: 17px; padding: 0 7px; max-width: var(--nw, 92px); border-radius: 4px; background: #131518; box-shadow: 0 1px 4px rgba(0,0,0,.35); overflow: hidden; text-overflow: ellipsis; white-space: nowrap; transition: background .3s, color .3s; z-index: 2; }\n  .chip.turn .nm { background: var(--accent); color: #0b0e0f; }\n  /* the cards they hold: face-down, fanned out behind their picture, with the number on top */\n  .chip .fan { position: absolute; left: 0; top: -16px; }\n  .chip .fan i { position: absolute; left: -9px; top: -25px; width: 18px; height: 27px; border-radius: 3px; background: #2f7d17; border: 2px solid #e4e7ea; box-shadow: 0 1px 3px rgba(0,0,0,.5); transform-origin: 50% 150%; transform: rotate(var(--a)); transition: transform .35s var(--ease); }\n  .chip .ct { position: absolute; right: -7px; top: -5px; min-width: 21px; height: 21px; padding: 0 5px; border-radius: 99px; display: grid; place-items: center; background: #eff1f3; color: #0b0e0f; font: 800 12px/1 ui-monospace, Menlo, monospace; box-shadow: 0 0 0 2px #131518; transition: background .3s, color .3s; }\n  .chip.one .ct { background: #ff4d4d; color: #fff; }\n  .chip.fire .ring .av::after { content: \"🔥\"; position: absolute; left: -7px; top: -9px; font-size: 15px; animation: flick .5s ease-in-out infinite alternate; }\n  .chip.gone { opacity: .3; }\n  .chip .catch { position: absolute; left: -36px; top: -17px; width: 72px; height: 34px; background: #ff4d4d; color: #fff; font-size: 12px; font-weight: 900; padding: 0; border-radius: 4px; animation: pop .35s var(--ease), wiggle 1s ease-in-out .4s infinite; z-index: 3; }\n  .chip .catch::after { content: \"\"; position: absolute; inset: -12px; }\n  .table.many .chip .ring { left: -20px; top: -24px; width: 40px; height: 40px; } .table.many .chip .ring .av { width: 33px; height: 33px; font-size: 14px; }\n  .table.many .chip .nm { top: 18px; font-size: 11px; line-height: 15px; padding: 0 5px; } .table.many .chip .fan { top: -13px; transform: scale(.85); }\n\n  /* mini cards (feed, chips, history) */\n  .mc { display: inline-grid; place-items: center; width: 18px; height: 26px; border-radius: 3px; font: 900 10px/1 Inter, system-ui, sans-serif; color: #fff; flex: none; box-shadow: 0 2px 4px rgba(0,0,0,.4); background: var(--c); }\n  .mc.r { --c: var(--r); } .mc.y { --c: var(--y); color: #0b0e0f; } .mc.g { --c: var(--g); color: #0b0e0f; } .mc.b { --c: var(--b); }\n  .mc.w { background: conic-gradient(var(--r) 0 25%, var(--y) 0 50%, var(--g) 0 75%, var(--b) 0); text-shadow: 0 1px 2px #000; }\n\n  /* table */\n  .table { flex: 1; min-height: 220px; position: relative; margin: 0 4px; z-index: 2; }\n  .felt { position: absolute; left: 50%; top: 50%; border-radius: 999px; background: #1a1d21; border: 7px solid #2c3138; box-shadow: 0 0 0 1.5px #3b414a, inset 0 0 0 1.5px #101215, 0 16px 34px rgba(0,0,0,.45); overflow: hidden; }\n  .felt::before { content: \"\"; position: absolute; inset: 0; background: radial-gradient(closest-side, var(--amb), transparent); opacity: .26; transition: background-color .6s; }\n  .felt::after { content: \"\"; position: absolute; inset: 9px; border-radius: inherit; border: 1.5px solid rgba(255,255,255,.055); }\n  /* deck and pile, scaled to the room there is (--k from seatAll) */\n  .mid { position: absolute; left: 50%; top: 50%; display: flex; gap: 24px; transform: translate(-50%, -50%) scale(var(--k, .8)); z-index: 1; transition: transform .4s var(--ease); }\n  .dir { position: absolute; left: 50%; top: 50%; width: var(--d, 220px); height: var(--d, 220px); margin: calc(var(--d, 220px) / -2) 0 0 calc(var(--d, 220px) / -2); pointer-events: none; }\n  .dir svg { width: 100%; height: 100%; overflow: visible; display: block; }\n  .dir circle { fill: none; stroke: #fff; stroke-opacity: .13; stroke-width: 2; stroke-dasharray: 5 10; }\n  .dir path { fill: #fff; fill-opacity: .42; transition: opacity .3s; }\n  .dir .cw, .dir.rev .ccw { opacity: 1; } .dir .ccw, .dir.rev .cw { opacity: 0; }\n  .pile { position: relative; width: 96px; height: 140px; }\n  .pile > .cc { position: absolute; left: 0; top: 0; }\n  .pile .under::after { content: \"\"; position: absolute; inset: 0; border-radius: inherit; background: rgba(0,0,0,.35); }\n  .w4box { position: absolute; left: 10px; right: 10px; bottom: calc(12px + env(safe-area-inset-bottom)); z-index: 6; padding: 14px; border-radius: 4px; background: var(--panel); box-shadow: 0 0 0 1.5px #ffc933, 0 -10px 40px rgba(0,0,0,.6); animation: w4In .4s var(--ease); }\n  @keyframes w4In { from { transform: translateY(40px); opacity: 0; } }\n  .w4q { font-weight: 700; font-size: 14px; line-height: 1.35; }\n  .w4btns { display: flex; gap: 8px; margin: 10px 0 8px; }\n  .w4btns .btn { flex: 1 1 0; min-height: 44px; }\n  .btn.chal { background: #ffc933; color: #191b1f; }\n  .w4n { font-size: 12px; color: var(--muted); }\n  .nana { color: #ffd23a !important; font-weight: 800; text-align: center; }\n  .rchips { display: flex; flex-wrap: wrap; gap: 6px; }\n  .rchip { padding: 5px 10px; border-radius: 4px; background: var(--panel2); color: var(--muted); font-weight: 700; font-size: 13px; }\n  .rchip.on { color: var(--accent); }\n  .rnote { margin-top: 8px; font-size: 12px; color: var(--muted); }\n  .stackpill { position: absolute; right: -18px; top: -14px; z-index: 30; padding: 3px 9px; border-radius: 999px; background: #ffc933; color: #191b1f; font-weight: 900; font-size: 18px; box-shadow: 0 0 0 3px rgba(25,27,31,.9), 0 0 22px rgba(255,201,51,.7); animation: stackPulse 1s ease-in-out infinite; }\n  @keyframes stackPulse { 0%, 100% { transform: scale(1); } 50% { transform: scale(1.14); } }\n  @media (prefers-reduced-motion: reduce) { .stackpill { animation: none; } }\n  .colorlbl { position: absolute; left: 50%; bottom: -34px; transform: translateX(-50%); font-size: 14px; font-weight: 900; text-transform: uppercase; letter-spacing: .06em; color: #0b0e0f; background: var(--amb); padding: 2px 10px; border-radius: 4px; white-space: nowrap; transition: background .4s; }\n  .colorlbl:empty { display: none; }\n  .deckbtn { position: relative; background: none; padding: 0; width: 96px; height: 140px; }\n  .deckbtn .stack { position: absolute; inset: 0; }\n  .deckbtn .stack .back { position: absolute; inset: 0; }\n  .deckbtn .stack .back:nth-child(1) { transform: translate(4px, 4px); filter: brightness(.6); }\n  .deckbtn .stack .back:nth-child(2) { transform: translate(2px, 2px); filter: brightness(.8); }\n  .deckbtn .count { position: absolute; left: 50%; bottom: -33px; transform: translateX(-50%); font: 700 14px/22px Inter, system-ui, sans-serif; color: #c3c9d0; background: #1a1d21; padding: 0 8px; border-radius: 4px; white-space: nowrap; }\n  .deckbtn .stack .back:last-child { transition: transform .18s var(--ease), box-shadow .25s; }\n  .deckbtn.can .stack .back:last-child { box-shadow: 0 0 0 3px var(--accent), 0 0 24px rgba(83,252,24,.4); }\n  .deckbtn.can:active .stack .back:last-child, .deckbtn.pulled .stack .back:last-child { transform: translateY(-16px) rotate(-3deg); }\n  .deckbtn.can .count { color: var(--accent); }\n\n  /* plays */\n  .fr { display: flex; align-items: center; gap: 8px; font-size: 13px; color: var(--muted); padding: 4px 8px; border-radius: 4px; background: color-mix(in srgb, var(--panel) 70%, transparent); min-height: 30px; }\n  .fr:first-child { color: var(--text); background: var(--panel); }\n  .fr .dotc { width: 8px; height: 8px; border-radius: 50%; flex: none; }\n  .fr .tx { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n  .fr.in { animation: feedIn .5s var(--ease); }\n\n  /* always the same height, so the table never jumps when a button comes or goes */\n  .actions { display: flex; gap: 8px; padding: 0 14px; height: 42px; align-items: center; justify-content: center; position: relative; z-index: 4; }\n  .actions .btn { min-height: 40px; font-size: 14px; flex: 0 1 190px; animation: popSoft .25s var(--ease); }\n  .actions .hint { color: var(--muted); font-size: 13px; }\n  .btn.call { background: linear-gradient(135deg, #ff4d4d, #ff9d00); color: #fff; }\n  .btn.call.on { background: var(--panel2); color: #ff9d00; opacity: 1; }\n\n  /* hand: every card is placed by layHand() and glides there by itself */\n  .hand { --hw: 84px; --hh: 123px; position: relative; z-index: 3; height: calc(var(--hh) + 38px + env(safe-area-inset-bottom)); overflow-x: auto; overflow-y: hidden; scrollbar-width: none; flex: none; touch-action: pan-x; }\n  .hand::-webkit-scrollbar { display: none; }\n  .hand .row { position: relative; height: 100%; min-width: 100%; }\n  .hand .cc { position: absolute; left: 0; top: 22px; width: var(--hw); height: var(--hh); transform-origin: 50% 110%; transition: transform .38s var(--ease); cursor: default; }\n  .hand .cc .sym { font-size: 38px; } .hand .cc .sym.small { font-size: 29px; }\n  .hand .cc .cr { font-size: 19px; } .hand .cc .cr.a { top: 9px; left: 9px; }\n  .hand .cc::after { content: \"\"; position: absolute; inset: 0; border-radius: inherit; background: #0e1013; opacity: 0; transition: opacity .25s; pointer-events: none; }\n  .hand .cc.no::after { opacity: .56; } .hand .cc.idle::after { opacity: .18; }\n  .hand .cc.ok { cursor: pointer; box-shadow: 0 0 0 2px #fff, 0 8px 18px rgba(0,0,0,.5); }\n  .hand .cc .in { transition: scale .15s; } .hand .cc.ok:active { scale: 1.05; }\n  @media (hover: hover) { .hand .cc.ok:hover { translate: 0 -8px; } }\n  @media (max-height: 640px) { .hand { --hw: 74px; --hh: 108px; } .w4n { display: none; } .ticker { height: 22px; } }\n  @keyframes halo { 0%, 100% { opacity: .15; } 50% { opacity: .95; } }\n  .spect { text-align: center; color: var(--muted); padding: 14px 14px calc(18px + env(safe-area-inset-bottom)); font-size: 13.5px; position: relative; z-index: 2; }\n\n  /* cards: ToolBot's own look. A coloured card with a dark inner panel and a big symbol */\n  .cc { --c: var(--panel2); width: 74px; height: 108px; border-radius: 7px; background: var(--c); position: relative; box-shadow: 0 6px 16px rgba(0,0,0,.45); flex: none; }\n  .cc .in { position: absolute; inset: 5px; border-radius: 4px; background: linear-gradient(160deg, rgba(255,255,255,.08), rgba(0,0,0,.18) 40%, rgba(0,0,0,.5)); display: grid; place-items: center; overflow: hidden; }\n  .cc .in::before { content: \"\"; position: absolute; inset: 0; background: repeating-linear-gradient(135deg, rgba(255,255,255,.05) 0 6px, transparent 6px 12px); }\n  .cc .sym { position: relative; font: 900 34px/1 Inter, system-ui, sans-serif; color: #fff; text-shadow: 0 2px 0 rgba(0,0,0,.35); letter-spacing: -.03em; }\n  .cc .sym.small { font-size: 26px; }\n  .cc .u { text-decoration: underline; text-decoration-thickness: .08em; text-underline-offset: .08em; }\n  .cc .cr { position: absolute; font: 900 12px/1 Inter, system-ui, sans-serif; color: #fff; text-shadow: 0 1px 0 rgba(0,0,0,.4); }\n  .cc .cr.a { top: 8px; left: 8px; }\n  .cc .cr.z { bottom: 8px; right: 8px; transform: rotate(180deg); }\n  .cc.r { --c: var(--r); } .cc.y { --c: var(--y); } .cc.g { --c: var(--g); } .cc.b { --c: var(--b); }\n  .cc.y .sym, .cc.y .cr, .cc.g .sym, .cc.g .cr { color: #0b0e0f; text-shadow: 0 1px 0 rgba(255,255,255,.25); }\n  .cc.w { --c: #15171a; }\n  .cc.w .in { background: conic-gradient(var(--r) 0 25%, var(--y) 0 50%, var(--g) 0 75%, var(--b) 0); }\n  .cc.w .in::before { background: radial-gradient(circle, rgba(15,17,20,.92) 0 34%, transparent 35%); }\n  .cc.big { width: 96px; height: 140px; border-radius: 9px; }\n  .cc.big .sym { font-size: 46px; }\n  .cc.big .sym.small { font-size: 34px; }\n  .cc.big .cr { font-size: 15px; }\n  .back { width: 96px; height: 140px; border-radius: 9px; background: #15171a; border: 3px solid #2a2e35; box-shadow: 0 8px 20px rgba(0,0,0,.45); display: grid; place-items: center; position: relative; overflow: hidden; }\n  .back::before { content: \"\"; position: absolute; inset: 8px; border-radius: 5px; background: repeating-linear-gradient(45deg, rgba(83,252,24,.09) 0 8px, transparent 8px 16px); border: 1px solid rgba(83,252,24,.28); }\n  .back b { position: relative; font: 900 15px Inter, sans-serif; color: var(--accent); transform: rotate(-20deg); letter-spacing: .04em; }\n\n  /* effects layer */\n  #fx { position: fixed; inset: 0; pointer-events: none; z-index: 8; overflow: hidden; }\n  .f3 { position: fixed; width: 96px; height: 140px; transform-style: preserve-3d; will-change: transform; }\n  .f3 > div { position: absolute; inset: 0; backface-visibility: hidden; -webkit-backface-visibility: hidden; }\n  .f3 > .fb { transform: rotateY(180deg); }\n  .f3 .cc, .f3 .back { box-shadow: 0 18px 36px rgba(0,0,0,.55); }\n  .ringfx { position: fixed; border-radius: 50%; border: 4px solid; }\n  .pt { position: fixed; width: 9px; height: 13px; border-radius: 2px; }\n  .pop { position: fixed; font-weight: 900; white-space: nowrap; letter-spacing: -.02em; text-shadow: 0 4px 0 rgba(0,0,0,.45), 0 0 28px currentColor; }\n  .pop.fire { background: linear-gradient(180deg, #fff3a0, #ff9d00 45%, #ff3d00); -webkit-background-clip: text; background-clip: text; color: transparent; text-shadow: none; filter: drop-shadow(0 3px 0 rgba(0,0,0,.5)) drop-shadow(0 0 16px rgba(255,120,0,.8)); }\n  .pop.stamp { border: 4px solid currentColor; border-radius: 8px; padding: 2px 10px; background: rgba(14,16,19,.75); text-shadow: none; }\n  .wave { position: fixed; inset: 0; }\n  .flash { position: fixed; inset: 0; box-shadow: inset 0 0 140px 30px rgba(255,40,40,.75); }\n  .sweep { position: fixed; left: -20px; right: -20px; height: 70px; display: grid; place-items: center; background: linear-gradient(90deg, transparent, var(--c) 18%, var(--c) 82%, transparent); }\n  .sweep span { font: 900 32px/1 Inter, system-ui, sans-serif; color: #0b0e0f; letter-spacing: .08em; transform: skewX(12deg); }\n\n  /* sheets and overlays */\n  .sheet { position: fixed; inset: 0; background: rgba(0,0,0,.6); display: grid; align-items: end; z-index: 10; animation: fade .2s ease-out; }\n  .sheet .box2 { background: var(--panel); border-radius: 14px 14px 0 0; padding: 18px 16px calc(18px + env(safe-area-inset-bottom)); animation: up .4s var(--ease); max-height: 80vh; overflow: auto; }\n  .sheet h3 { margin: 0 0 14px; text-align: center; }\n  .colors { display: grid; grid-template-columns: repeat(2, 1fr); gap: 10px; }\n  .colors button { height: 72px; border-radius: 8px; font-weight: 900; font-size: 17px; text-transform: capitalize; animation: popSoft .4s var(--ease) backwards; transition: transform .15s; }\n  .colors button:active { transform: scale(.94); }\n  .colors button:nth-child(2) { animation-delay: .05s; } .colors button:nth-child(3) { animation-delay: .1s; } .colors button:nth-child(4) { animation-delay: .15s; }\n  .hist { display: grid; gap: 4px; }\n  .hist .fr { color: var(--text); background: var(--panel2); }\n  @media (max-height: 640px) { .w4n { display: none; } .w4box { padding: 8px 10px; margin-bottom: 0; } .w4box .w4btns { margin: 8px 0 0; } .hand { padding-top: 20px; min-height: 0; } .feed { min-height: 36px; } .feed .fr:nth-child(2) { display: none; } }\n  .win { position: fixed; inset: 0; display: grid; place-items: center; background: radial-gradient(circle at 50% 40%, rgba(20,24,28,.75), rgba(8,10,12,.93)); z-index: 9; text-align: center; padding: 24px; animation: fade .4s ease-out; }\n  .win .t { font-size: 72px; line-height: 1; animation: trophy 1.1s var(--ease); display: inline-block; }\n  .win .wav { width: 64px; height: 64px; font-size: 26px; margin: 0 auto 6px; animation: pop .6s var(--ease) .2s backwards; }\n  .win h2 { margin: 10px 0 4px; font-size: 30px; animation: up2 .6s var(--ease) .25s backwards; }\n  .win h2.me { background: linear-gradient(90deg, var(--r), var(--y), var(--g), var(--b), var(--r)); background-size: 200% 100%; -webkit-background-clip: text; background-clip: text; color: transparent; animation: up2 .6s var(--ease) .25s backwards, rainbow 2.5s linear infinite; }\n  .win p { color: var(--muted); margin: 0 0 18px; animation: up2 .6s var(--ease) .35s backwards; }\n  .win .btn { animation: up2 .6s var(--ease) .45s backwards; }\n  .confetti { position: fixed; inset: 0; pointer-events: none; overflow: hidden; z-index: 9; }\n  .confetti i { position: absolute; top: -14px; width: 8px; height: 13px; border-radius: 2px; animation: fall linear forwards; }\n  #toast { position: fixed; left: 50%; bottom: calc(170px + env(safe-area-inset-bottom)); transform: translate(-50%, 10px); background: rgba(20,22,26,.96); padding: 9px 14px; border-radius: 4px; font-size: 14px; opacity: 0; transition: opacity .2s, transform .25s var(--ease); pointer-events: none; z-index: 20; max-width: calc(100% - 32px); text-align: center; }\n  #toast.show { opacity: 1; transform: translate(-50%, 0); }\n\n  @property --p { syntax: \"<number>\"; inherits: true; initial-value: 0; }\n  @keyframes logo { 0%, 70%, 100% { transform: translateY(0); } 80% { transform: translateY(-4px); } }\n  @keyframes shine { 0% { transform: translateX(-100%); } 60%, 100% { transform: translateX(100%); } }\n  @keyframes joinIn { 0% { opacity: 0; transform: translateX(-30px) scale(.9); } 60% { transform: translateX(4px) scale(1.02); } 100% { opacity: 1; transform: none; } }\n  @keyframes dot { 0%, 80%, 100% { transform: translateY(0); opacity: .4; } 40% { transform: translateY(-5px); opacity: 1; } }\n  @keyframes drift { from { transform: translate(0, 110vh) rotate(0deg); } to { transform: translate(var(--dx, 40px), -160px) rotate(var(--rot, 200deg)); } }\n  @keyframes turnGlow { 0%, 100% { box-shadow: 0 0 0 0 rgba(83,252,24,.0); } 50% { box-shadow: 0 0 18px 2px rgba(83,252,24,.35); } }\n  @keyframes flick { from { transform: scale(1) rotate(-6deg); } to { transform: scale(1.2) rotate(6deg); } }\n  @keyframes wiggle { 0%, 100% { transform: rotate(0); } 25% { transform: rotate(-6deg); } 75% { transform: rotate(6deg); } }\n  @keyframes blink { 50% { opacity: .35; } }\n  @keyframes pillPulse { 50% { box-shadow: 0 0 0 6px rgba(83,252,24,.18); } }\n  @keyframes feedIn { from { opacity: 0; transform: translateY(-14px) scale(.96); background: color-mix(in srgb, var(--accent) 30%, var(--panel)); } }\n  @keyframes popSoft { from { opacity: 0; transform: scale(.85); } }\n  @keyframes callPulse { 50% { box-shadow: 0 0 0 6px rgba(255,120,0,.25), 0 0 22px rgba(255,120,0,.5); } }\n  @keyframes okGlow { 50% { box-shadow: 0 0 0 1.5px rgba(255,255,255,.45), 0 0 22px rgba(255,255,255,.4); } }\n  @keyframes dealIn { from { transform: translateY(-140px) rotate(-30deg) scale(.6); opacity: 0; } }\n  @keyframes fade { from { opacity: 0; } }\n  @keyframes up { from { transform: translateY(100%); } }\n  @keyframes up2 { from { transform: translateY(24px); opacity: 0; } }\n  @keyframes pop { from { transform: scale(.3); opacity: 0; } }\n  @keyframes trophy { 0% { transform: scale(0) rotate(-40deg); } 55% { transform: scale(1.35) rotate(10deg); } 75% { transform: scale(.92) rotate(-4deg); } 100% { transform: scale(1) rotate(0); } }\n  @keyframes rainbow { to { background-position: 200% 0; } }\n  @keyframes spin { to { transform: rotate(360deg); } }\n  @keyframes nudge { 50% { transform: translateY(-5px); } }\n  @keyframes fall { to { transform: translateY(110vh) rotate(760deg); } }\n  @media (prefers-reduced-motion: reduce) { *, *::before, *::after { animation-duration: .01s !important; animation-iteration-count: 1 !important; } }\n</style>\n</head>\n<body>\n<div id=\"app\"><div class=\"center\">Loading…</div></div>\n<div id=\"fx\"></div>\n<div id=\"toast\"></div>\n<script>\n(() => {\n  'use strict';\n  const TG = window.Telegram && window.Telegram.WebApp;\n  const initData = TG ? TG.initData : '';\n  const hashGame = (location.hash.match(/g=?(\\d+)/) || [])[1];\n  const game = (TG && TG.initDataUnsafe && TG.initDataUnsafe.start_param) || (hashGame ? 'g' + hashGame : '');\n  const app = document.getElementById('app'), fx = document.getElementById('fx');\n  const NAMES = { r: 'red', y: 'yellow', g: 'green', b: 'blue' };\n  const HEX = { r: '#ff4d4d', y: '#ffc933', g: '#53fc18', b: '#3aa0ff' };\n  const AVC = ['#53fc18', '#3aa0ff', '#ffc933', '#ff4d4d', '#b07cff', '#ff9d00', '#00d1c1', '#ff6fb1'];\n  const RM = matchMedia('(prefers-reduced-motion: reduce)').matches;\n  let S = null, skew = 0, busy = false, pollT = null, picker = null, shownWin = false, lastTurnId = null;\n  let seen = null, pileN = 0, lobbyIds = new Set();\n  const Q = []; let running = false, pending = null, speed = 1, localFly = Promise.resolve(), localPlays = [];\n\n  if (TG) { TG.ready(); TG.expand(); try { TG.setHeaderColor('#0e1013'); TG.setBackgroundColor('#0e1013'); TG.disableVerticalSwipes && TG.disableVerticalSwipes(); } catch (e) {} }\n  const haptic = k => { try { const H = TG.HapticFeedback; k === 'turn' ? H.notificationOccurred('success') : k === 'err' ? H.notificationOccurred('error') : k === 'warn' ? H.notificationOccurred('warning') : H.impactOccurred(k || 'light'); } catch (e) {} };\n  let toastT;\n  const toast = t => { const el = document.getElementById('toast'); el.textContent = t; el.classList.add('show'); clearTimeout(toastT); toastT = setTimeout(() => el.classList.remove('show'), 2200); };\n  const h = (tag, attrs, ...kids) => {\n    const el = document.createElement(tag);\n    for (const [k, v] of Object.entries(attrs || {})) {\n      if (v == null || v === false) continue;\n      if (k === 'class') el.className = v; else if (k === 'text') el.textContent = v; else if (k.startsWith('on')) el.addEventListener(k.slice(2), v); else if (k === 'style') el.style.cssText = v; else el.setAttribute(k, v === true ? '' : v);\n    }\n    for (const c of kids.flat()) if (c != null && c !== false) el.append(c);\n    return el;\n  };\n  const wait = ms => new Promise(r => setTimeout(r, ms));\n  const T = ms => ms * speed * (RM ? .35 : 1);\n  const pcol = id => AVC[Math.abs(Number(id)) % AVC.length];\n  const avatar = p => h('span', { class: 'av', style: `background:${pcol(p.id)}`, text: (p.name || '?').trim().slice(0, 1).toUpperCase() });\n  const pname = id => { const p = S && S.players.find(x => x.id === id); return p ? (p.id === S.me ? 'You' : p.name) : 'Someone'; };\n\n  function card(c, big) {\n    const wild = c[0] === 'W', v = wild ? c : c.slice(1);\n    const sym = { S: '⊘', R: '⇄', D: '+2', W: '✦', W4: '+4' }[v] || v;\n    const corner = { W: '✦', W4: '+4' }[v] || sym;\n    const u = v === '6' || v === '9' ? ' u' : '';\n    return h('div', { class: 'cc ' + (wild ? 'w' : c[0]) + (big ? ' big' : ''), 'data-c': c },\n      h('div', { class: 'in' }, h('span', { class: 'sym' + (sym.length > 1 ? ' small' : '') + u, text: sym })),\n      h('span', { class: 'cr a' + u, text: corner }), h('span', { class: 'cr z' + u, text: corner }));\n  }\n  const back = () => h('div', { class: 'back' }, h('b', { text: 'TOOLBOT' }));\n  const mini = c => { const w = c[0] === 'W', v = w ? c : c.slice(1); return h('span', { class: 'mc ' + (w ? 'w' : c[0]), text: { S: '⊘', R: '⇄', D: '+2', W: '✦', W4: '+4' }[v] || v }); };\n  const val = c => (c[0] === 'W' ? c : c.slice(1));\n  const canPlay = c => !!S && !S.w4 && (S.stack ? val(c) === 'D' : (c[0] === 'W' || c[0] === S.color || (!!S.top && val(c) === val(S.top))));   // a +2 stack: only a +2 answers it\n  // every card on the pile gets its own fixed little tilt, so the pile looks thrown, not stacked\n  const tilt = i => ({ r: ((i * 47) % 23) - 11, x: ((i * 31) % 11) - 5, y: ((i * 17) % 9) - 4 });\n  const place = (el, i) => { const t = tilt(i); el.style.transform = `translate(${t.x}px,${t.y}px) rotate(${t.r}deg)`; return el; };\n\n  /* ---------- talking to the bot ---------- */\n  async function api(op, extra) {\n    const r = await fetch('play/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ initData, game, op, v: (pending || S) ? (pending || S).v : 0, ...(extra || {}) }), ...(op === 'state' ? { signal: (pollAbort = new AbortController()).signal } : {}) });\n    const j = await r.json().catch(() => ({ error: 'Bad response from the bot.' }));\n    if (j.error) { if (j.state) take(j.state); throw new Error(j.error); }\n    take(j);\n    return j;\n  }\n  const maxN = j => (j.log || []).reduce((m, e) => Math.max(m, e.n || 0), 0);\n  // New state from the bot. Moves we haven't shown yet are replayed one by one before the screen catches up.\n  function take(j) {\n    skew = j.now - Date.now();\n    if (j.same) return;\n    const prev = pending || S;\n    if (prev && j.v <= prev.v) return;   // nothing new, or an older answer that arrived late\n    if (seen === null || !S || j.status === 'lobby' || j.status === 'cancelled') { seen = maxN(j); S = j; pileN = j.pileN || 0; render(); return; }\n    if (prev && prev.status === 'lobby' && j.status === 'play') { // the game just started: deal\n      seen = maxN(j); S = j; pileN = j.pileN; lastTurnId = null; render(); dealAnim(); sweep('GAME ON', 'var(--accent)'); return;\n    }\n    const fresh = (j.log || []).filter(e => e.n > seen);\n    seen = Math.max(seen, maxN(j));\n    pending = j;\n    Q.push(...fresh);\n    if (!running) runQueue();\n  }\n  async function runQueue() {\n    running = true;\n    try {\n      await localFly;\n      while (Q.length) {\n        speed = wantTap ? .3 : Q.length > 4 ? .4 : Q.length > 2 ? .6 : 1; // catch up quicker when lots happened at once\n        const e = Q.shift();\n        try { await show(e); } catch (err) { console.error(err); }\n      }\n    } finally {\n      running = false; speed = 1;\n      if (pending) { S = pending; pending = null; pileN = S.pileN || pileN; render(); }\n      const t = wantTap; wantTap = null; if (t) t();\n    }\n  }\n  // The bot holds this request open until something changes, so moves show up right away (and idle games ask less often).\n  let polling = false, pollAbort = null, wantTap = null, acted = false;\n  async function poll() {\n    clearTimeout(pollT);\n    if (polling) return;\n    polling = true;\n    const t0 = Date.now(), had = (pending || S || {}).v; let failed = false;\n    try { await api('state', { hold: S && !document.hidden ? 1 : 0 }); }\n    catch (e) { failed = true; if (!S) { app.replaceChildren(h('div', { class: 'center', text: e.message })); polling = false; return; } }\n    polling = false;\n    const st = (pending || S || {}).status;\n    if (st === 'done' || st === 'cancelled') return;\n    const quick = Date.now() - t0 < 400 && (pending || S).v === had;   // nothing new and it didn't wait: don't hammer\n    pollT = setTimeout(poll, document.hidden ? 5000 : failed ? 2000 : quick ? 900 : 30);\n  }\n  document.addEventListener('visibilitychange', () => { if (document.hidden) return; if (pollAbort) pollAbort.abort(); setTimeout(poll, 20); });\n  // Moves go out one after the other, so a quick LAST CARD + card both count.\n  let line = Promise.resolve();\n  function act(op, extra) {\n    haptic();\n    const run = line.then(async () => {\n      busy = true;\n      try { await api(op, extra); return true; }\n      catch (e) { haptic('err'); toast(/fetch|network|load failed/i.test(e.message) ? 'No connection. Try again.' : e.message); return false; }\n      finally { busy = false; }\n    });\n    line = run.catch(() => {});\n    return run;\n  }\n\n  /* ---------- effects ---------- */\n  const mid = el => { const r = el.getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2 }; };\n  const $ = s => document.querySelector(s);\n  const chipOf = id => $(`.chip[data-id=\"${id}\"]`);\n  const deckEl = () => $('#deck');\n  const pileEl = () => $('#pile');\n  const spot = id => { // where cards go to or come from for a player: their hand if it's you, else their seat\n    if (S && id === S.me && $('.hand')) { const r = $('.hand').getBoundingClientRect(); return { x: r.left + r.width / 2, y: r.top + r.height / 2, me: true }; }\n    const c = chipOf(id); if (c) { const q = mid(c.querySelector('.av')); return { x: q.x, y: q.y - 14, me: false }; }\n    return mid(deckEl() || app);\n  };\n  const gap = ms => (Q.length ? wait(T(ms)) : Promise.resolve());   // only pause between moves; after the last one the game is yours right away\n  // a card flying across the screen in an arc; flip = it starts face down and turns over on the way\n  function fly({ code, from, to, flip = false, dur = 560, r0 = -25, r1 = 0, s0 = .4, s1 = K, delay = 0, lift = 70 }) {\n    const el = h('div', { class: 'f3' }, h('div', { class: 'fa' }, code ? card(code, true) : back()), flip ? h('div', { class: 'fb' }, back()) : null);\n    el.style.left = (to.x - 48) + 'px'; el.style.top = (to.y - 70) + 'px';\n    fx.append(el);\n    const dx = from.x - to.x, dy = from.y - to.y, fl = a => (flip ? ` rotateY(${a}deg)` : '');\n    const a = el.animate([\n      { transform: `translate(${dx}px,${dy}px) rotate(${r0}deg) scale(${s0})` + fl(180), opacity: 0 },\n      { opacity: 1, offset: .1 },\n      { transform: `translate(${dx * .42}px,${dy * .42 - lift}px) rotate(${(r0 + r1) / 2}deg) scale(${Math.max(s0, s1) * 1.12})` + fl(90), offset: .55 },\n      { transform: `translate(0,0) rotate(${r1}deg) scale(${s1})` + fl(0), opacity: 1 },\n    ], { duration: T(dur), delay: T(delay), easing: 'cubic-bezier(.33,.75,.25,1)', fill: 'both' });\n    return a.finished.then(() => el.remove(), () => el.remove());\n  }\n  function ring(p, color, size = 120, dur = 650) {\n    const el = h('div', { class: 'ringfx', style: `left:${p.x - size / 2}px;top:${p.y - size / 2}px;width:${size}px;height:${size}px;border-color:${color}` });\n    fx.append(el);\n    el.animate([{ transform: 'scale(.35)', opacity: .95 }, { transform: 'scale(1.5)', opacity: 0 }], { duration: T(dur), easing: 'cubic-bezier(.15,.8,.25,1)' }).finished.then(() => el.remove());\n  }\n  function burst(p, colors, n = 16, dist = 120, dur = 800) {\n    if (RM) return;\n    for (let i = 0; i < n; i++) {\n      const a = (i / n) * Math.PI * 2 + Math.random() * .5, d = dist * (.45 + Math.random() * .75);\n      const el = h('i', { class: 'pt', style: `left:${p.x - 4}px;top:${p.y - 6}px;background:${colors[i % colors.length]}` });\n      fx.append(el);\n      el.animate([\n        { transform: 'translate(0,0) rotate(0) scale(1)', opacity: 1 },\n        { transform: `translate(${Math.cos(a) * d}px,${Math.sin(a) * d + 40}px) rotate(${Math.random() * 720 - 360}deg) scale(.2)`, opacity: 0 },\n      ], { duration: T(dur * (.7 + Math.random() * .5)), easing: 'cubic-bezier(.1,.75,.3,1)' }).finished.then(() => el.remove());\n    }\n  }\n  function pop(p, text, { color = '#fff', size = 44, dur = 1100, cls = '', rot = -8, rise = 40 } = {}) {\n    const el = h('div', { class: 'pop ' + cls, text, style: `left:${p.x}px;top:${p.y}px;color:${color};font-size:${size}px` });\n    fx.append(el);\n    return el.animate([\n      { transform: `translate(-50%,-50%) scale(.2) rotate(${rot}deg)`, opacity: 0 },\n      { transform: 'translate(-50%,-50%) scale(1.25) rotate(2deg)', opacity: 1, offset: .22 },\n      { transform: 'translate(-50%,-50%) scale(1) rotate(0)', opacity: 1, offset: .38 },\n      { transform: 'translate(-50%,-50%) scale(1) rotate(0)', opacity: 1, offset: .75 },\n      { transform: `translate(-50%,calc(-50% - ${rise}px)) scale(.85)`, opacity: 0 },\n    ], { duration: T(dur), easing: 'ease-out' }).finished.then(() => el.remove());\n  }\n  function stamp(p, text, color) {\n    const el = h('div', { class: 'pop stamp', text, style: `left:${p.x}px;top:${p.y}px;color:${color};font-size:22px` });\n    fx.append(el);\n    return el.animate([\n      { transform: 'translate(-50%,-50%) scale(3) rotate(-18deg)', opacity: 0 },\n      { transform: 'translate(-50%,-50%) scale(.92) rotate(-10deg)', opacity: 1, offset: .22 },\n      { transform: 'translate(-50%,-50%) scale(1) rotate(-10deg)', opacity: 1, offset: .8 },\n      { transform: 'translate(-50%,-50%) scale(1.1) rotate(-10deg)', opacity: 0 },\n    ], { duration: T(1100), easing: 'cubic-bezier(.2,.9,.3,1)' }).finished.then(() => el.remove());\n  }\n  function shake(el, px = 7, dur = 450) {\n    if (!el || RM) return;\n    el.animate([0, -1, 1, -1, 1, -.5, .5, 0].map(k => ({ transform: `translateX(${k * px}px)` })), { duration: T(dur), easing: 'ease-out' });\n  }\n  function wave(p, color) {\n    const el = h('div', { class: 'wave', style: `background:${color}` });\n    fx.append(el);\n    el.animate([\n      { clipPath: `circle(0px at ${p.x}px ${p.y}px)`, opacity: .5 },\n      { clipPath: `circle(140vmax at ${p.x}px ${p.y}px)`, opacity: 0 },\n    ], { duration: T(950), easing: 'cubic-bezier(.3,.7,.3,1)' }).finished.then(() => el.remove());\n  }\n  function flash() {\n    const el = h('div', { class: 'flash' }); fx.append(el);\n    el.animate([{ opacity: 0 }, { opacity: 1, offset: .2 }, { opacity: 0 }], { duration: T(700) }).finished.then(() => el.remove());\n  }\n  function sweep(text, color, at = .42) {\n    const el = h('div', { class: 'sweep', style: `top:${innerHeight * at - 35}px;--c:${color}` }, h('span', { text }));\n    fx.append(el);\n    return el.animate([\n      { transform: 'translateX(-115%) skewX(-12deg)', opacity: 1 },\n      { transform: 'translateX(0) skewX(-12deg)', offset: .28 },\n      { transform: 'translateX(2%) skewX(-12deg)', offset: .72 },\n      { transform: 'translateX(115%) skewX(-12deg)', opacity: 1 },\n    ], { duration: T(1300), easing: 'cubic-bezier(.5,0,.3,1)' }).finished.then(() => el.remove());\n  }\n  function setCount(c, n) {\n    const b = c.querySelector('.ct b'), f = c.querySelector('.fan'), k = Math.min(n, 7);\n    if (b.textContent !== String(n)) b.textContent = n;\n    c.classList.toggle('one', n === 1); if (n > 1) c.classList.remove('fire');\n    while (f.children.length > k) f.lastChild.remove();\n    while (f.children.length < k) f.append(h('i', { style: '--a:0deg' }));\n    [...f.children].forEach((x, i) => x.style.setProperty('--a', ((i - (k - 1) / 2) * (k > 4 ? 15 : 18)) + 'deg'));\n  }\n  function bump(id, d) {\n    const c = chipOf(id); if (!c) return;\n    setCount(c, Math.max(0, Number(c.querySelector('.ct b').textContent) + d));\n    c.querySelector('.ct').animate([{ transform: 'scale(1.5)' }, { transform: 'scale(1)' }], { duration: T(380), easing: 'cubic-bezier(.2,.9,.3,1)' });\n  }\n  function setAmb(color) { if (color) document.documentElement.style.setProperty('--amb', HEX[color]); }\n  let pileKey = '';\n  function setPile(code, color, n) { // put a card on top of the pile (the old top slides under)\n    const pile = pileEl(); if (!pile) return;\n    const old = pile.querySelector('.top');\n    if (old) { old.classList.remove('top'); old.classList.add('under'); }\n    const unders = pile.querySelectorAll('.under');\n    if (unders.length > 3) unders[0].remove();\n    const el = place(card(code, true), n); el.classList.add('top'); pile.insertBefore(el, pile.querySelector('.colorlbl'));\n    const t = el.style.transform;\n    el.animate([{ transform: t + ' scale(1.08)' }, { transform: t }], { duration: T(220), easing: 'ease-out' });\n    setAmb(color); pileKey = code + ':' + n;\n    const lbl = $('.colorlbl'); if (lbl) lbl.textContent = NAMES[color];\n  }\n  function feedRow(e, isNew) {\n    const who = e.by != null ? e.by : e.who;\n    return h('div', { class: 'fr' + (isNew ? ' in' : '') },\n      who != null ? h('span', { class: 'dotc', style: `background:${pcol(who)}` }) : null,\n      e.t === 'play' && e.card ? mini(e.card) : null,\n      h('span', { class: 'tx', text: e.text || '' }));\n  }\n  function feedAdd(e) { const f = $('#ticker'); if (f && e.text) f.replaceChildren(feedRow(e, true)); }\n  function landFx(code, color) { // the moment a card hits the pile\n    const p = mid(pileEl()), v = val(code), cols = code[0] === 'W' ? [HEX[color]] : [HEX[code[0]]];\n    ring(p, HEX[color] || '#fff', 120);\n    burst(p, code[0] === 'W' ? [HEX.r, HEX.y, HEX.g, HEX.b] : cols.concat('#ffffff'), /\\d/.test(v) ? 7 : 16, /\\d/.test(v) ? 70 : 130);\n    if (code[0] === 'W') { wave(p, HEX[color]); setTimeout(() => pop({ x: p.x, y: p.y - 96 }, NAMES[color].toUpperCase() + '!', { color: HEX[color], size: 34, dur: 1100 }), T(120)); }\n    if (v === 'W4' || v === 'D') shake(pileEl(), 5, 350);\n    haptic(code[0] === 'W' || !/\\d/.test(v) ? 'medium' : 'light');\n  }\n\n  // Show one move. Each kind of move has its own animation; they play one after another.\n  async function show(e) {\n    const p = mid(pileEl() || app);\n    switch (e.t) {\n      case 'start': await sweep('GAME ON', 'var(--accent)'); break;\n      case 'play': {\n        pileN++;\n        if (e.by === S.me && localPlays[0] === e.card) { localPlays.shift(); bump(e.by, -1); feedAdd(e); break; } // already flew it when you tapped\n        const from = spot(e.by); if (e.by === S.me) handDrop(e.card);\n        bump(e.by, -1);\n        await fly({ code: e.card, from, to: p, flip: true, s0: .2, r0: -30, r1: tilt(pileN).r, dur: 430, lift: 30 });\n        setPile(e.card, e.color, pileN); landFx(e.card, e.color); feedAdd(e);\n        await gap(e.card[0] === 'W' ? 450 : /\\d/.test(val(e.card)) ? 140 : 260);\n        break;\n      }\n      case 'skip': {\n        const c = chipOf(e.who); feedAdd(e);\n        if (c) { const q = mid(c); shake(c, 6); stamp({ x: Math.min(Math.max(q.x, 70), innerWidth - 70), y: q.y + 34 }, '⊘ SKIP', '#ff4d4d'); }\n        pop({ x: p.x, y: p.y }, '⊘', { color: '#fff', size: 110, dur: 800, rise: 0 });\n        haptic('warn'); await gap(500); break;\n      }\n      case 'rev': {\n        feedAdd(e);\n        spinDir(e.dir || 1, true); const d = null; if (d) d.animate([{ transform: 'rotate(0) scale(1)' }, { transform: `rotate(${(e.dir || 1) < 0 ? -720 : 720}deg) scale(1.2)`, offset: .7 }, { transform: `rotate(${(e.dir || 1) < 0 ? -720 : 720}deg) scale(1)` }], { duration: T(1100), easing: 'cubic-bezier(.2,.8,.2,1)' });\n        const el = h('div', { class: 'pop', text: '⇄', style: `left:${p.x}px;top:${p.y}px;font-size:120px;color:#fff` }); fx.append(el);\n        el.animate([{ transform: 'translate(-50%,-50%) rotate(0) scale(.2)', opacity: 0 }, { transform: 'translate(-50%,-50%) rotate(180deg) scale(1.2)', opacity: 1, offset: .5 }, { transform: 'translate(-50%,-50%) rotate(360deg) scale(.6)', opacity: 0 }], { duration: T(1000), easing: 'cubic-bezier(.3,.7,.3,1)' }).finished.then(() => el.remove());\n        pop({ x: p.x, y: p.y + 96 }, 'REVERSE!', { color: '#fff', size: 30, dur: 1000, rot: 6 });\n        if (e.who) { const c = chipOf(e.who); if (c) { const q = mid(c); stamp({ x: Math.min(Math.max(q.x, 70), innerWidth - 70), y: q.y + 34 }, '⊘ SKIP', '#ff4d4d'); } }\n        haptic('medium'); await gap(600); break;\n      }\n      case 'stack': {   // a +2 answered with a +2: the total grows and moves on\n        feedAdd(e);\n        const c = chipOf(e.who), q = c ? mid(c) : p;\n        ring(p, '#ffc933', 120); burst(p, ['#ffc933', '#ff4d4d', '#ffffff'], 18 + e.k * 2, 90 + e.k * 6);\n        shake(app, Math.min(4 + e.k, 14), 450); haptic('heavy');\n        pop({ x: p.x, y: p.y - 10 }, '+' + e.k, { color: '#ffc933', size: Math.min(80 + e.k * 6, 150), dur: 1100, rot: -8 });\n        if (c) { shake(c, 8, 600); stamp({ x: Math.min(Math.max(q.x, 90), innerWidth - 90), y: q.y + 50 }, e.who === S.me ? `+2 OR DRAW ${e.k}` : `STACK +${e.k}`, '#ffc933'); }\n        if (e.who === S.me) flash();\n        await gap(650); break;\n      }\n      case 'w4': {   // a Wild +4 waiting: take it or challenge\n        feedAdd(e);\n        const c = chipOf(e.who), q = c ? mid(c) : p;\n        ring(p, '#ffffff', 120); haptic('heavy');\n        pop({ x: p.x, y: p.y - 10 }, '+4?', { color: '#fff', size: 88, dur: 1100, rot: -8 });\n        if (c) { shake(c, 8, 600); stamp({ x: Math.min(Math.max(q.x, 90), innerWidth - 90), y: q.y + 50 }, e.who === S.me ? 'TAKE 4 OR CHALLENGE?' : 'CHALLENGE?', '#ffc933'); }\n        if (e.who === S.me) flash();\n        await gap(650); break;\n      }\n      case 'challenge': {   // the verdict: bluff (the +4 player draws 4) or fair (the challenger draws 6)\n        feedAdd(e);\n        const c = chipOf(e.who), q = c ? mid(c) : p;\n        flash(); haptic('heavy'); shake(app, 8, 500);\n        await pop({ x: innerWidth / 2, y: Math.max(p.y - 40, innerHeight * .28) }, e.ok ? '🚨 BLUFF!' : '✅ FAIR +4', { color: e.ok ? '#ff4d4d' : '#53fc18', size: Math.min(54, innerWidth / 7), dur: 1200, rot: -8 });\n        if (c) stamp({ x: Math.min(Math.max(q.x, 80), innerWidth - 80), y: q.y + 50 }, '+' + e.k, '#ff4d4d');\n        await drawTo(e.who, e.k); shake(c, 6, 400);\n        await gap(200); break;\n      }\n      case 'hit': {\n        feedAdd(e);\n        const to = spot(e.who), big = e.k === 4;\n        const txt = h('div', { class: 'pop', text: '+' + e.k, style: `left:${p.x}px;top:${p.y}px;font-size:${big ? 92 : 76}px;color:${big ? '#fff' : '#ffc933'}` });\n        fx.append(txt);\n        txt.animate([\n          { transform: 'translate(-50%,-50%) scale(.3)', opacity: 0 },\n          { transform: 'translate(-50%,-50%) scale(1.3)', opacity: 1, offset: .3 },\n          { transform: 'translate(-50%,-50%) scale(1.1)', opacity: 1, offset: .55 },\n          { transform: `translate(calc(-50% + ${to.x - p.x}px),calc(-50% + ${to.y - p.y}px)) scale(.4)`, opacity: .2 },\n        ], { duration: T(800), easing: 'cubic-bezier(.5,0,.3,1)' }).finished.then(() => txt.remove());\n        await wait(T(260));\n        shake(chipOf(e.who), 6, 450);\n        if (e.who === S.me) { shake(app, 7, 400); haptic('heavy'); flash(); }\n        await drawTo(e.who, e.k);\n        await gap(150); break;\n      }\n      case 'draw': case 'timeout': {\n        feedAdd(e);\n        const to = spot(e.who);\n        if (e.t === 'timeout') pop({ x: to.x, y: to.y - 30 }, '⏱ TIME', { color: '#ff9d00', size: 22, dur: 900 });\n        await drawTo(e.who, e.k || 1);\n        if (e.passed) pop({ x: to.x, y: to.y - 26 }, 'PASS', { color: '#eff1f3', size: 18, dur: 700 });\n        await gap(100); break;\n      }\n      case 'pass': {\n        feedAdd(e); const to = spot(e.who);\n        pop({ x: to.x, y: to.y - 26 }, 'PASS', { color: '#eff1f3', size: 20, dur: 700 }); await gap(250);\n        break;\n      }\n      case 'uno': {\n        feedAdd(e);\n        const c = chipOf(e.who), q = c ? mid(c) : p;\n        if (c) c.classList.add('fire');\n        burst(q, ['#ff3d00', '#ff9d00', '#ffd23a', '#fff3a0'], 22, 110, 900);\n        ring(q, '#ff9d00', 90);\n        haptic('medium');\n        pop({ x: innerWidth / 2, y: p.y }, 'LAST CARD!', { cls: 'fire', size: Math.min(44, innerWidth / 8.5), dur: 1100, rot: -10 }); await gap(500);\n        break;\n      }\n      case 'catch': {\n        feedAdd(e);\n        const c = chipOf(e.who), q = c ? mid(c) : p;\n        flash(); haptic('heavy');\n        stamp({ x: Math.min(Math.max(q.x, 80), innerWidth - 80), y: q.y + 50 }, e.ok ? '🚨 CAUGHT! +2' : '❌ WRONG CALL +2', '#ff4d4d');\n        shake(c, 8);\n        await wait(T(200)); await drawTo(e.who, 2); if (c) c.classList.remove('fire');\n        await gap(200); break;\n      }\n      case 'out': {\n        feedAdd(e); const c = chipOf(e.who);\n        if (c) { const q = mid(c); stamp({ x: Math.min(Math.max(q.x, 50), innerWidth - 50), y: q.y + 34 }, 'OUT', '#8b929b'); c.classList.add('gone'); }\n        await gap(500); break;\n      }\n      case 'win': {\n        feedAdd(e);\n        for (let i = 0; i < 3; i++) { burst(p, [HEX.r, HEX.y, HEX.g, HEX.b, '#fff'], 26, 200, 1100); ring(p, Object.values(HEX)[i], 140); await wait(T(200)); }\n        break;\n      }\n      default: feedAdd(e); await wait(T(200));\n    }\n  }\n\n  // k cards from the deck to a player. Yours turn over on the way and land in their own place in your hand.\n  async function drawTo(id, k) {\n    const dk = deckEl(), from = dk ? mid(dk) : mid(app); if (dk) dk.classList.remove('pulled');\n    if (S && id === S.me && $('.hand')) {\n      const els = handNew((pending || S).hand || [], k);\n      if (els.length) { bump(id, els.length); layHand(); await toHand(els, from, 90); return; }\n      return bump(id, k);\n    }\n    const to = spot(id), n = Math.min(k, 8);\n    for (let i = 0; i < n; i++) setTimeout(() => bump(id, i === n - 1 ? k - n + 1 : 1), T(i * 80 + 300));\n    await Promise.all(Array.from({ length: n }, (_, i) => fly({ from, to, s0: K, s1: .2, r0: 0, r1: (i - n / 2) * 8, delay: i * 80, dur: 380, lift: 24 })));\n  }\n  const toHand = (els, from, step, start = 0) => {\n    els.forEach(el => { el.style.visibility = 'hidden'; });\n    return Promise.all(els.map((el, i) => {\n      const H = $('.hand').getBoundingClientRect(), w = el.offsetWidth, a = el._r * Math.PI / 180, oy = el.offsetHeight * .6;   // where it will be, also while others still glide\n      const to = { x: H.left - $('.hand').scrollLeft + el._x + w / 2 + Math.sin(a) * oy, y: H.top + 22 + el._y + el.offsetHeight / 2 + (1 - Math.cos(a)) * oy };\n      return fly({ code: el.dataset.c, from, to, flip: true, s0: K, s1: w / 96, r0: 0, r1: el._r, delay: start + i * step, dur: 420, lift: 40 }).then(() => { el.style.visibility = ''; haptic('light'); });\n    }));\n  };\n  // the opening deal: cards fly from the deck into everyone's hands\n  function dealAnim() {\n    const dk = deckEl(); if (!dk) return;\n    const from = mid(dk);\n    if ($('.hand')) toHand([...document.querySelectorAll('.hand .cc')], from, 90, 300);\n    S.players.filter(p => p.id !== S.me).forEach((p, k) => {\n      const to = spot(p.id);\n      for (let i = 0; i < 3; i++) fly({ from, to, s0: K, s1: .2, r0: 0, r1: 10, delay: 300 + k * 60 + i * 150, dur: 420, lift: 30 });\n    });\n  }\n\n  /* ---------- screens ---------- */\n  function header() {\n    return h('div', { class: 'head' },\n      h('div', { class: 'logo' }, ['r', 'y', 'g', 'b'].map(c => h('i', { style: `background:var(--${c})` }))),\n      h('h1', null, 'Color ', h('span', { text: 'Clash' })),\n      h('span', { class: 'where', text: S && S.chat ? S.chat : '' }),\n      S && S.status !== 'lobby' && S.log && S.log.length ? h('button', { class: 'histbtn', onclick: history }, '📜 Plays') : null);\n  }\n  function floaters() {\n    if (RM) return null;\n    const box = h('div', { class: 'floaters' });\n    const codes = ['r7', 'bS', 'W', 'gR', 'yD', 'W4', 'b2', 'r9'];\n    codes.forEach((c, i) => {\n      const el = card(c);\n      el.style.cssText = `left:${(i * 13 + 4) % 92}%;animation-duration:${16 + (i % 4) * 5}s;animation-delay:-${i * 3.3}s;--dx:${(i % 2 ? 1 : -1) * (30 + i * 9)}px;--rot:${(i % 2 ? 1 : -1) * (160 + i * 30)}deg`;\n      box.append(el);\n    });\n    return box;\n  }\n\n  function lobby() {\n    const me = S.players.find(p => p.id === S.me), host = S.players.find(p => p.id === S.host);\n    const isHost = S.host === S.me, ready = S.players.length >= 2;\n    const R = S.rules || { stack: 1, challenge: 0, turn: 45 };\n    const rows = S.players.map(p => {\n      const isNew = !lobbyIds.has(p.id);\n      return h('div', { class: 'pl' + (isNew ? ' new' : '') }, avatar(p), h('span', { class: 'nm', text: p.name + (p.id === S.me ? ' (you)' : '') }), p.id === S.host ? h('span', { class: 'tag', text: 'Host' }) : null);\n    });\n    lobbyIds = new Set(S.players.map(p => p.id));\n    return [header(), h('div', { class: 'lobby' },\n      h('div', { class: 'box' }, h('h2', null, h('span', { text: 'Players' }), h('span', { text: `${S.players.length}/${S.max}` })), h('div', { class: 'plist' }, rows)),\n      !me && !(S.run && isHost) ? h('button', { class: 'btn primary wide ready', onclick: () => act('join') }, '🃏 Join the game')\n        : isHost ? h('button', { class: 'btn primary wide' + (ready ? ' ready' : ''), disabled: !ready, onclick: () => act('start') }, ready ? `▶ Start (${S.players.length} players)` : h('span', { class: 'waitdots' }, 'Waiting for players ', h('i'), h('i'), h('i')))\n        : h('div', { class: 'box', style: 'text-align:center;color:var(--muted)' }, `Waiting for ${host ? host.name : S.hostName || 'the host'} to start `, h('span', { class: 'waitdots' }, h('i'), h('i'), h('i'))),\n      S.free ? h('div', { class: 'box', style: 'text-align:center', text: '🆓 Free game, no prize' }) : null,\n      S.prize ? h('div', { class: 'box nana', text: `🍌 The winner gets ${S.prize} bananas` }) : null,\n      me ? h('button', { class: 'btn danger wide', onclick: () => act('leave') }, 'Leave') : null,\n      S.run && isHost ? h('button', { class: 'btn danger wide', onclick: () => act('close') }, 'Close this game') : null,\n      h('div', { class: 'box' }, h('h2', null, 'How to play'), h('ul', { class: 'rules' },\n        h('li', { text: 'Match the top card by colour or by number/symbol.' }),\n        h('li', { text: '⊘ skips the next player, ⇄ reverses the order, +2 makes the next player draw 2 and miss their turn.' }),\n        R.stack ? h('li', { text: '+2s stack: hit with a +2, answer with your own +2 and the next player owes 4, then 6, and so on. Whoever has no +2 draws the whole pile and misses their turn.' }) : null,\n        h('li', { text: '✦ Wild lets you pick the colour. +4 also makes the next player draw 4.' }),\n        R.challenge ? h('li', { text: \"+4 is only allowed when you have no card of the current colour. Hit by a +4? Take the 4, or challenge: if they bluffed they draw 4 and you play on; if it was fair you draw 6 and miss your turn.\" }) : null,\n        h('li', { text: \"Can't play? Tap the deck to draw. If something fits after that, play it, or pass.\" }),\n        h('li', { text: \"Down to 1 or 2 cards? Tap LAST CARD. If you're on 1 card without calling it, anyone can catch you for +2.\" }),\n        h('li', { text: `First to play all their cards wins. Turns are ${R.turn} seconds.` }))),\n      h('div', { class: 'box rulesbox' }, h('h2', null, 'This group\\'s rules'),\n        h('div', { class: 'rchips' }, h('span', { class: 'rchip' + (R.stack ? ' on' : ''), text: (R.stack ? '✓' : '✕') + ' +2 stacking' }),\n          h('span', { class: 'rchip' + (R.challenge ? ' on' : ''), text: (R.challenge ? '✓' : '✕') + ' +4 challenge' }), h('span', { class: 'rchip on', text: '⏱ ' + R.turn + 's turns' })),\n        h('div', { class: 'rnote', text: 'Group admins change these in the bot\\'s Group tools (/settings in the group).' })))];\n  }\n\n  // the players in seat order, starting with you (or the first player, if you're watching)\n  function seated() {\n    const a = S.players.slice(); if (S.dir < 0) a.reverse();   // a Reverse flips the bot's list, but nobody changes seats\n    const i = a.findIndex(p => p.id === S.me);\n    return i > 0 ? a.slice(i).concat(a.slice(0, i)) : a;\n  }\n  // Put the seats evenly along the table's edge, clockwise from the bottom, and size the cards on it to the room there is.\n  let K = .8; // how big the cards on the table are (1 = 96x140)\n  function seatAll(snap) {\n    const t = $('.table'); if (!t || !t.clientWidth) return;\n    const W = t.clientWidth, H = t.clientHeight, seats = [...t.querySelectorAll('.chip')].sort((a, b) => a._i - b._i), n = seats.length, many = n > 7;\n    t.classList.toggle('many', many); if (snap) t.classList.add('snap');\n    const up = many ? 38 : 45, down = many ? 34 : 41, nw = many ? 78 : n === 4 ? 84 : n > 2 ? 104 : 150;\n    t.style.setProperty('--nw', nw + 'px');\n    const names = seats.map(el => Math.max(many ? 27 : 32, el.querySelector('.nm').offsetWidth / 2));\n    const side = Math.min(W / 2 - (n > 2 ? Math.min(Math.max(...names.slice(1)), nw / 2) : 40) - 1, 230);\n    const hx = side, hy = Math.min((H - up - down) / 2, Math.max(150, hx * 1.5)), cy = H / 2 + (up - down) / 2, rad = Math.min(hx, hy);\n    // the edge as a line of points: bottom middle -> left -> top -> right -> back\n    const pts = []; const arc = (cx, cyy, a0) => { for (let i = 0; i <= 24; i++) { const a = a0 + i / 24 * Math.PI / 2; pts.push([cx + Math.cos(a) * rad, cyy + Math.sin(a) * rad]); } };\n    pts.push([0, hy]); arc(-(hx - rad), hy - rad, Math.PI / 2); arc(-(hx - rad), -(hy - rad), Math.PI); arc(hx - rad, -(hy - rad), Math.PI * 1.5); arc(hx - rad, hy - rad, 0); pts.push([0, hy]);\n    const len = [0]; for (let i = 1; i < pts.length; i++) len.push(len[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]));\n    const at = seats.map((el, i) => { const d = len[len.length - 1] * i / n; let k = 1; while (k < len.length - 1 && len[k] < d) k++; const f = (d - len[k - 1]) / ((len[k] - len[k - 1]) || 1);\n      return { x: pts[k - 1][0] + (pts[k][0] - pts[k - 1][0]) * f, y: pts[k - 1][1] + (pts[k][1] - pts[k - 1][1]) * f }; });\n    at.forEach((p, i) => { seats[i].style.left = (W / 2 + p.x) + 'px'; seats[i].style.top = (cy + p.y) + 'px'; });\n    // the biggest cards that touch nobody: the deck and pile with their labels against each picture and each name\n    const clash = k => { const mx = 110 * k, top = -72 * k, bot = 106 * k, R = many ? 22 : 27;\n      return at.some((p, i) => { const box = (x0, x1, y0, y1) => x0 < mx && x1 > -mx && y0 < bot && y1 > top;\n        return box(p.x - R, p.x + R, p.y - up + 2, p.y + 18) || box(p.x - names[i], p.x + names[i], p.y + 17, p.y + down); }); };\n    K = 1; while (K > .5 && clash(K)) K -= .01;\n    t.style.setProperty('--k', K.toFixed(2)); t.style.setProperty('--d', Math.round(Math.min(hx, hy) * 2 - (many ? 62 : 74)) + 'px');\n    const f = t.querySelector('.felt'); f.style.cssText = `width:${hx * 2}px;height:${hy * 2}px;margin:${-hy + (up - down) / 2}px 0 0 ${-hx}px`;\n    t.querySelector('.mid').style.top = t.querySelector('.dir').style.top = cy + 'px';\n    if (snap) { t.offsetWidth; t.classList.remove('snap'); }\n  }\n\n  /* ---------- your hand ---------- */\n  const ORDER = c => (c[0] === 'W' ? 400 + (c === 'W4' ? 1 : 0) : 'rygb'.indexOf(c[0]) * 100 + ('SRD'.indexOf(c[1]) >= 0 ? 20 + 'SRD'.indexOf(c[1]) : Number(c.slice(1))));\n  const handEls = () => [...document.querySelectorAll('.hand .cc')].filter(e => !e._out);\n  function handCard(c) { const el = card(c); el._new = true; el.addEventListener('click', () => tapCard(c, el)); $('.hand .row').append(el); return el; }\n  function handDrop(c) { const el = handEls().find(e => e.dataset.c === c); if (el) { el._out = true; el.remove(); layHand(); } }\n  function handNew(codes, k) { // the first k cards you have now that aren't on screen yet\n    const left = handEls().map(e => e.dataset.c), out = [];\n    for (const c of codes) { const i = left.indexOf(c); if (i >= 0) left.splice(i, 1); else if (out.length < k) out.push(handCard(c)); }\n    return out;\n  }\n  function layHand() {\n    const box = $('.hand'); if (!box) return;\n    const els = handEls().sort((a, b) => ORDER(a.dataset.c) - ORDER(b.dataset.c)), n = els.length, row = box.firstChild; if (!n) return;\n    const w = els[0].offsetWidth || 84, W = box.clientWidth, side = n > 2 ? 32 : 14;\n    const step = n > 1 ? Math.max(30, Math.min(w * .8, (W - 2 * side - w) / (n - 1))) : 0, total = w + step * (n - 1), x0 = Math.max(side, (W - total) / 2);\n    row.style.width = (total + 2 * side > W + 1 ? total + 2 * side : W) + 'px';\n    const mine = myGo(), turn = n > 1 ? Math.min(4, 22 / (n - 1)) : 0;\n    els.forEach((el, i) => {\n      const o = i - (n - 1) / 2, e = n > 1 ? o / ((n - 1) / 2) : 0, ok = mine && canPlay(el.dataset.c);\n      el._x = x0 + i * step; el._y = e * e * Math.min(12, n * 1.6) - (ok ? 14 : 0); el._r = o * turn;\n      el.style.zIndex = i; el.classList.toggle('ok', ok); el.classList.toggle('no', mine && !ok); el.classList.toggle('idle', !mine);\n      if (el._new) { el.style.transition = 'none'; }\n      el.style.transform = `translate(${el._x.toFixed(1)}px,${el._y.toFixed(1)}px) rotate(${el._r.toFixed(2)}deg)`;\n      if (el._new) { el._new = false; el.offsetWidth; el.style.transition = ''; }\n    });\n  }\n  const myGo = () => { if (!S || S.status !== 'play' || acted) return false; const t = S.players.find(p => p.turn); return !!t && t.id === S.me; };\n\n  /* ---------- the game screen: built once, then only changed where something changed ---------- */\n  let ui = null, dirSpin = null, dirNow = 1;\n  function spinDir(d, kick) {\n    dirNow = d; const el = $('.dir'); if (!el) return;\n    el.classList.toggle('rev', d < 0);\n    if (!dirSpin) return;\n    dirSpin.updatePlaybackRate(d * (kick ? 14 : 1)); if (kick) setTimeout(() => dirSpin && dirSpin.updatePlaybackRate(dirNow), T(600));\n  }\n  function build() {\n    const svg = '<svg viewBox=\"0 0 240 240\"><circle cx=\"120\" cy=\"120\" r=\"116\"/><g class=\"cw\"><path d=\"M114 -5 l13 9 -13 9z\"/><path d=\"M126 227 l-13 9 13 9z\"/></g><g class=\"ccw\"><path d=\"M126 -5 l-13 9 13 9z\"/><path d=\"M114 227 l13 9 -13 9z\"/></g></svg>';\n    const dir = h('div', { class: 'dir' }); dir.innerHTML = svg;\n    ui = {\n      pill: h('div', { class: 'turnpill' }, h('i', { id: 'tbar' }), h('span')), tick: h('div', { class: 'ticker', id: 'ticker' }),\n      deck: h('button', { class: 'deckbtn', id: 'deck', 'aria-label': 'Draw a card', onclick: tapDeck }, h('div', { class: 'stack' }, back(), back(), back()), h('span', { class: 'count' })),\n      pile: h('div', { class: 'pile', id: 'pile' }, h('span', { class: 'colorlbl' })),\n      acts: h('div', { class: 'actions' }), foot: h('div'), seats: new Map(), me: null, w4: null,\n    };\n    ui.table = h('div', { class: 'table snap' }, h('div', { class: 'felt' }), dir, h('div', { class: 'mid' }, ui.deck, ui.pile));\n    app.replaceChildren(header(), h('div', { class: 'bar' }, ui.pill), ui.tick, ui.table, ui.acts, ui.foot);\n    if (!RM && dir.animate) { dirSpin = dir.animate([{ transform: 'rotate(0deg)' }, { transform: 'rotate(360deg)' }], { duration: 18000, iterations: Infinity }); dirSpin.currentTime = 18000 * 5000; }\n    pileKey = '';\n    new ResizeObserver(() => { seatAll(true); layHand(); }).observe(ui.table);\n  }\n  const setText = (el, t) => { if (el.textContent !== t) el.textContent = t; };\n  function table() {\n    if (!ui || !ui.table.isConnected) build();\n    const me = S.players.find(p => p.id === S.me), turnP = S.players.find(p => p.turn), playing = S.status === 'play';\n    const mine = playing && !!turnP && turnP.id === S.me;\n    setAmb(S.color);\n    // whose turn\n    ui.pill.classList.toggle('mine', mine);\n    setText(ui.pill.lastChild, S.status === 'done' ? (S.winner ? `🏆 ${S.winner.id === S.me ? 'You win!' : S.winner.name + ' wins!'}` : 'Game over')\n      : mine ? (S.w4 ? 'Wild +4 on you' : S.stack ? `+${S.stack} on you! Play a +2 or draw ${S.stack}` : S.drew ? 'Play a card, or pass' : 'Your turn') : turnP ? `${turnP.name}'s turn` : '');\n    if (!ui.tick.firstChild) { const l = (S.log || []).filter(e => e.text).pop(); if (l) ui.tick.append(feedRow(l, false)); }\n    // seats\n    const ids = new Set(S.players.map(p => p.id)); let moved = false;\n    for (const [id, el] of ui.seats) if (!ids.has(id)) { el.remove(); ui.seats.delete(id); moved = true; }\n    seated().forEach((p, i) => {\n      let c = ui.seats.get(p.id);\n      if (!c) {\n        c = h('div', { class: 'chip', 'data-id': p.id }, h('div', { class: 'fan' }), h('div', { class: 'ring', style: '--p:0' }, avatar(p), h('div', { class: 'ct' }, h('b'))), h('div', { class: 'nm', text: p.id === S.me ? 'You' : p.name }));\n        ui.seats.set(p.id, c); ui.table.append(c); moved = true;\n      }\n      if (c._i !== i) { c._i = i; moved = true; }\n      c.classList.toggle('turn', !!p.turn); if (!p.turn) c.querySelector('.ring').style.setProperty('--p', 0);\n      setCount(c, p.n);\n      const open = (S.uncalled || []).includes(p.id) && p.id !== S.me && !!me, btn = c.querySelector('.catch');\n      if (open && !btn) c.append(h('button', { class: 'catch', onclick: () => act('catch', { target: p.id }) }, 'CATCH!')); else if (!open && btn) btn.remove();\n      if (p.n === 1 && playing && !(S.uncalled || []).includes(p.id)) c.classList.add('fire');\n    });\n    // deck and pile\n    const canDraw = mine && !S.drew && !acted;\n    ui.deck.disabled = !canDraw; ui.deck.classList.toggle('can', canDraw); ui.deck.classList.remove('pulled');\n    setText(ui.deck.lastChild, mine && S.w4 ? 'Take 4' : mine && S.stack ? 'Draw ' + S.stack : canDraw ? 'Tap to draw' : S.deck + ' left');\n    if (S.top && pileKey !== S.top + ':' + (S.pileN || 1)) {\n      ui.pile.querySelectorAll('.cc').forEach(x => x.remove());\n      const lbl = ui.pile.querySelector('.colorlbl'), under = S.under || [];\n      under.forEach((c, k) => { const el = place(card(c.split(':')[0], true), (S.pileN || 1) - under.length + k); el.classList.add('under'); ui.pile.insertBefore(el, lbl); });\n      const el = place(card(S.top, true), S.pileN || 1); el.classList.add('top'); ui.pile.insertBefore(el, lbl);\n      pileKey = S.top + ':' + (S.pileN || 1);\n    }\n    setText(ui.pile.querySelector('.colorlbl'), S.color ? NAMES[S.color] : '');\n    let sp = ui.pile.querySelector('.stackpill');\n    if (S.stack) { if (!sp) { sp = h('span', { class: 'stackpill' }); ui.pile.append(sp); } setText(sp, '+' + S.stack); } else if (sp) sp.remove();\n    if (!running) spinDir(S.dir || 1);\n    if (moved) seatAll(ui.fresh !== false); ui.fresh = false;\n    // your hand, or a note if you're not playing\n    const kind = me && playing ? 'hand' : playing ? 'watch' : 'end';\n    if (ui.kind !== kind) {\n      ui.kind = kind;\n      const el = kind === 'hand' ? h('div', { class: 'hand', id: 'hand' }, h('div', { class: 'row' }))\n        : h('div', { class: 'spect' }, kind === 'end' ? h('button', { class: 'btn primary', onclick: () => TG ? TG.close() : null }, 'Back to the chat') : S.run && S.host === S.me ? \"You're running this game, so you're only watching.\" : \"You're watching. Join the next game when it starts.\");\n      ui.foot.replaceWith(el); ui.foot = el; ui.acts.hidden = kind !== 'hand'; ui.acts.style.display = kind === 'hand' ? '' : 'none';\n    }\n    if (kind === 'hand') {\n      const want = S.hand.slice(); // make the cards on screen match what the bot says\n      for (const el of handEls()) { const i = want.indexOf(el.dataset.c); if (i >= 0) want.splice(i, 1); else { el._out = true; el.remove(); } }\n      want.forEach(handCard); layHand();\n    }\n    // buttons\n    const pass = mine && S.drew && !acted, call = kind === 'hand' && me.n <= 2, key = [pass, call, S.yelled].join();\n    if (ui.actKey !== key) {\n      ui.actKey = key;\n      ui.acts.replaceChildren(...[\n        pass ? h('button', { class: 'btn', onclick: () => { acted = true; table(); act('pass').then(undo); } }, 'Pass') : null,\n        call ? (S.yelled ? h('button', { class: 'btn call on', disabled: true }, '🔥 Called') : h('button', { class: 'btn call', onclick: e => { e.currentTarget.disabled = true; const b = e.currentTarget; act('uno').then(ok => { if (!ok) b.disabled = false; }); } }, '🔥 LAST CARD')) : null].filter(Boolean));\n    }\n    // a Wild +4 on you: the choice slides over your hand, so the table stays where it is\n    const w4 = mine && S.w4 && !acted;\n    if (w4 && !ui.w4) {\n      const by = S.players.find(p => p.id === S.w4.by), go = op => () => { acted = true; table(); act(op).then(undo); };\n      ui.w4 = h('div', { class: 'w4box' },\n        h('div', { class: 'w4q', text: `Did ${by ? by.name : 'they'} have a ${NAMES[S.w4.color]} card? A +4 is only allowed with no ${NAMES[S.w4.color]} cards.` }),\n        h('div', { class: 'w4btns' }, h('button', { class: 'btn', onclick: go('draw') }, '🃏 Take 4'), h('button', { class: 'btn chal', onclick: go('challenge') }, '⚖️ Challenge')),\n        h('div', { class: 'w4n', text: 'Right: they draw 4 and you play. Wrong: you draw 6 and miss your turn.' }));\n      app.append(ui.w4);\n    } else if (!w4 && ui.w4) { ui.w4.remove(); ui.w4 = null; }\n    return { mine, turnP };\n  }\n  // a move the bot refused: put the screen back how it was\n  const undo = ok => { if (ok) return; acted = false; localPlays = []; pileKey = ''; if (!running && S) render(); };\n\n  function tapDeck() {\n    if (running) { wantTap = tapDeck; speed = .3; return; }\n    if (!myGo() || S.drew) return;\n    acted = true; table(); ui.deck.classList.add('pulled'); // the top card lifts at once; it flies as soon as the bot says which one it is\n    act('draw').then(undo);\n  }\n  function tapCard(c, el) {\n    if (running) { wantTap = () => el.isConnected && tapCard(c, el); speed = .3; return; }   // tapped while a move is still showing: hurry up, then play it\n    if (!myGo()) return;\n    if (!canPlay(c)) { haptic('err'); toast(S.w4 ? 'Take the 4 cards or challenge first.' : S.stack ? `Only a +2 stops it. Or tap the deck to draw ${S.stack}.` : \"That card doesn't match.\"); return; }\n    if (c[0] === 'W') return pickColor(color => playCard(c, el, color));\n    playCard(c, el);\n  }\n  // your own card flies to the pile right away; the bot confirms it in the background\n  function playCard(c, el, color) {\n    const pile = pileEl(); if (!pile || !el.isConnected || !myGo()) return;\n    const from = mid(el), n = (S.pileN || pileN) + 1, w = el.offsetWidth;\n    acted = true; el._out = true; el.remove(); localPlays.push(c); table0(); // the rest of the hand closes up at once\n    localFly = fly({ code: c, from, to: mid(pile), s0: w / 96, r0: el._r || 0, r1: tilt(n).r, dur: 300, lift: 24 })\n      .then(() => { if (localPlays.length || !pileKey.endsWith(':' + n)) { setPile(c, color || c[0], n); landFx(c, color || c[0]); } });\n    act('play', { card: c, color }).then(ok => { if (!ok) localFly.then(() => undo(false)); });\n  }\n  const table0 = () => { layHand(); ui.deck.disabled = true; ui.deck.classList.remove('can'); setText(ui.deck.lastChild, S.deck + ' left'); ui.actKey = null; if (S.drew) ui.acts.replaceChildren(); };\n  function pickColor(done) {\n    if (picker) picker.remove();\n    picker = h('div', { class: 'sheet', onclick: e => { if (e.target === picker) { picker.remove(); picker = null; } } },\n      h('div', { class: 'box2' }, h('h3', { text: 'Pick a colour' }), h('div', { class: 'colors' },\n        ['r', 'y', 'g', 'b'].map(c => h('button', { style: `background:var(--${c});color:${c === 'r' || c === 'b' ? '#fff' : '#0b0e0f'}`, onclick: () => { picker.remove(); picker = null; done(c); } }, NAMES[c])))));\n    document.body.append(picker);\n  }\n  function history() {\n    const sh = h('div', { class: 'sheet', onclick: e => { if (e.target === sh) sh.remove(); } },\n      h('div', { class: 'box2' }, h('h3', { text: 'Every play' }), h('div', { class: 'hist' }, (S.log || []).filter(e => e.text).slice().reverse().map(e => feedRow(e, false))),\n        h('button', { class: 'btn wide', style: 'margin-top:12px', onclick: () => sh.remove() }, 'Close')));\n    document.body.append(sh);\n  }\n  function winScreen() {\n    if (shownWin || !S.winner) return;\n    shownWin = true;\n    const me = S.winner.id === S.me, wp = S.players.find(p => p.id === S.winner.id) || S.winner;\n    haptic(me ? 'turn' : 'warn');\n    const conf = h('div', { class: 'confetti' });\n    if (!RM) for (let i = 0; i < (me ? 110 : 40); i++) conf.append(h('i', { style: `left:${Math.random() * 100}%;background:var(--${'rygb'[i % 4]});animation-duration:${1.8 + Math.random() * 2}s;animation-delay:${Math.random() * .9}s;width:${6 + Math.random() * 6}px` }));\n    const w = h('div', { class: 'win' }, h('div', null,\n      me ? h('div', { class: 't', text: '🏆' }) : h('div', { class: 'av wav', style: `background:${pcol(wp.id)}`, text: (wp.name || '?').slice(0, 1).toUpperCase() }),\n      h('h2', { class: me ? 'me' : '', text: me ? 'You win!' : wp.name + ' wins!' }),\n      S.prize ? h('p', { class: 'nana', text: `🍌 +${S.prize} bananas` }) : null,\n      S.prize && me && !S.winner.linked ? h('p', { text: 'Send /connect in the group to connect your Kick account and collect them.' }) : null,\n      h('p', { text: 'Start another round with /clash in the group.' }),\n      h('button', { class: 'btn primary', onclick: () => { w.remove(); conf.remove(); } }, 'See the table')));\n    document.body.append(w, conf);\n    if (me && !RM) { let k = 0; const fw = setInterval(() => { burst({ x: innerWidth * (.15 + Math.random() * .7), y: innerHeight * (.15 + Math.random() * .4) }, [HEX.r, HEX.y, HEX.g, HEX.b, '#fff'], 24, 150, 1200); if (++k > 7) clearInterval(fw); }, 320); }\n    setTimeout(() => conf.remove(), 5000);\n  }\n\n  let lobbyBox = null;\n  function render() {\n    if (!S) return;\n    if (S.status === 'lobby') {\n      if (!lobbyBox || !lobbyBox.isConnected) { lobbyBox = h('div', { style: 'display:contents' }); app.replaceChildren(...[floaters(), lobbyBox].filter(Boolean)); }\n      const was = lobbyBox.querySelector('.lobby'), y = was ? was.scrollTop : 0;\n      lobbyBox.replaceChildren(...lobby()); lobbyBox.querySelector('.lobby').scrollTop = y; return;\n    }\n    if (S.status === 'cancelled') { ui = null; app.replaceChildren(header(), h('div', { class: 'center', text: 'This game was closed. Start a new one with /clash in the group.' })); return; }\n    acted = false;\n    const { mine, turnP } = table();\n    if (S.status === 'play' && turnP && turnP.id !== lastTurnId) {\n      if (lastTurnId !== null) { const c = chipOf(turnP.id); if (c) c.querySelector('.ring').animate([{ transform: 'scale(1)' }, { transform: 'scale(1.14)' }, { transform: 'scale(1)' }], { duration: 380, easing: 'ease-out' }); }\n      if (mine) haptic('turn');\n      lastTurnId = turnP.id;\n    }\n    tick();\n    if (S.status === 'done') setTimeout(winScreen, T(500));\n  }\n  // turn timer: the pill empties for everyone, and the ring around whoever's turn it is\n  function tick() {\n    const bar = document.getElementById('tbar'); if (!bar || !S) return;\n    if (S.status !== 'play' || !S.turnEndsAt) { bar.style.transform = 'scaleX(0)'; ui.pill.classList.remove('low'); return; }\n    const left = S.turnEndsAt - (Date.now() + skew), pct = Math.max(0, Math.min(100, left / (((S.rules || {}).turn || 45) * 10)));\n    bar.style.transform = `scaleX(${(pct / 100).toFixed(4)})`; ui.pill.classList.toggle('low', left < 10000);\n    const r = document.querySelector('.chip.turn .ring');\n    if (r) { r.style.setProperty('--p', pct.toFixed(1)); r.style.setProperty('--tc', left < 10000 ? '#ff4d4d' : 'var(--accent)'); }\n  }\n  setInterval(tick, 250);\n\n  if (!initData) { app.replaceChildren(h('div', { class: 'center', text: 'Open Color Clash from the Play button in your Telegram group.' })); return; }\n  if (!game) { app.replaceChildren(header(), h('div', { class: 'center', text: 'No game picked. Type /clash in a group to start one, then tap Play.' })); return; }\n  poll();\n})();\n</script>\n</body>\n</html>\n";
// PLAY_HTML_END

// APP_HTML_START (generated from src/app.html by scripts/build-app.mjs)
const APP_HTML = "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n<title>ToolBot</title>\n<script src=\"https://telegram.org/js/telegram-web-app.js\"></script>\n<style>\n  :root {\n    --page: var(--tg-theme-secondary-bg-color, #0e1013);\n    --card: var(--tg-theme-section-bg-color, var(--tg-theme-bg-color, #181b20));\n    --text: var(--tg-theme-text-color, #eef0f2);\n    --hint: var(--tg-theme-hint-color, #8a919b);\n    --link: var(--tg-theme-link-color, #5fb4f5);\n    --head: var(--tg-theme-section-header-text-color, var(--hint));\n    --danger: var(--tg-theme-destructive-text-color, #ff5c5c);\n    --sep: rgba(127, 127, 127, .16);\n    --accent: #53fc18;\n    --accent-ink: #08130a;\n    --live: #ff3b4e;\n    --radius: 14px;\n  }\n  * { box-sizing: border-box; -webkit-tap-highlight-color: transparent; }\n  html, body { margin: 0; background: var(--page); color: var(--text); }\n  body {\n    font: 15px/1.4 -apple-system, BlinkMacSystemFont, \"Segoe UI\", Roboto, system-ui, sans-serif;\n    padding: 12px 16px calc(28px + env(safe-area-inset-bottom));\n    min-height: 100vh;\n  }\n  button, input, textarea { font: inherit; color: inherit; }\n  h1 { font-size: 22px; line-height: 1.2; margin: 6px 0 2px; letter-spacing: -.01em; }\n  .sub { color: var(--hint); font-size: 13.5px; margin: 0 0 16px; }\n  .section { color: var(--head); font-size: 12.5px; font-weight: 600; text-transform: uppercase; letter-spacing: .04em; margin: 22px 4px 8px; }\n  .card { background: var(--card); border-radius: var(--radius); overflow: hidden; }\n  .card + .card { margin-top: 10px; }\n  .row {\n    display: flex; align-items: center; gap: 12px; width: 100%; min-height: 50px; padding: 10px 14px;\n    background: none; border: 0; text-align: left; position: relative;\n  }\n  .row + .row::before { content: \"\"; position: absolute; top: 0; left: 14px; right: 0; border-top: 1px solid var(--sep); }\n  button.row { cursor: pointer; }\n  button.row:active { background: var(--sep); }\n  .row .grow { flex: 1; min-width: 0; }\n  .row .title { font-weight: 550; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }\n  .row .meta { color: var(--hint); font-size: 13px; }\n  .chev { color: var(--hint); font-size: 18px; line-height: 1; }\n  .icon { width: 32px; height: 32px; border-radius: 9px; display: grid; place-items: center; flex: none; font-size: 16px; background: var(--sep); }\n  .dot { width: 9px; height: 9px; border-radius: 50%; background: var(--hint); opacity: .5; flex: none; }\n  .dot.live { background: var(--live); opacity: 1; box-shadow: 0 0 0 4px rgba(255, 59, 78, .18); }\n  .tag { font-size: 11.5px; padding: 2px 7px; border-radius: 99px; background: var(--sep); color: var(--hint); white-space: nowrap; }\n  .tag.live { background: rgba(255, 59, 78, .16); color: var(--live); font-weight: 600; }\n  .tag.green { background: rgba(83, 252, 24, .16); color: #3cc80c; font-weight: 600; }\n\n  .btn {\n    display: flex; align-items: center; justify-content: center; gap: 8px; width: 100%; min-height: 46px; padding: 10px 16px;\n    border: 0; border-radius: 12px; font-weight: 600; cursor: pointer; background: var(--card); color: var(--link);\n  }\n  .btn.primary { background: var(--accent); color: var(--accent-ink); }\n  .btn.danger { color: var(--danger); }\n  .btn:disabled { opacity: .5; }\n  .btn + .btn, .btns + .btn, .btn + .btns { margin-top: 10px; }\n  .btns { display: flex; gap: 10px; }\n  .btns .btn { margin: 0; }\n\n  .field { display: flex; gap: 8px; padding: 10px; }\n  input.text, textarea.text {\n    width: 100%; border: 1px solid var(--sep); background: var(--page); border-radius: 10px; padding: 11px 12px; outline: none;\n  }\n  input.text:focus, textarea.text:focus { border-color: var(--accent); }\n  textarea.text { min-height: 150px; resize: vertical; font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace; font-size: 13.5px; line-height: 1.5; }\n  .field .btn { width: auto; flex: none; min-height: 44px; }\n\n  /* switch */\n  .switch { position: relative; width: 46px; height: 28px; flex: none; }\n  .switch input { opacity: 0; position: absolute; inset: 0; margin: 0; cursor: pointer; z-index: 1; }\n  .switch span { position: absolute; inset: 0; border-radius: 99px; background: var(--sep); transition: background .15s; }\n  .switch span::after { content: \"\"; position: absolute; top: 3px; left: 3px; width: 22px; height: 22px; border-radius: 50%; background: #fff; box-shadow: 0 1px 3px rgba(0,0,0,.3); transition: transform .15s; }\n  .switch input:checked + span { background: var(--accent); }\n  .switch input:checked + span::after { transform: translateX(18px); }\n\n  /* segmented */\n  .seg { display: flex; background: var(--page); border-radius: 10px; padding: 3px; gap: 3px; margin: 0 14px 12px; }\n  .seg button { flex: 1; border: 0; background: none; padding: 8px 4px; border-radius: 8px; font-size: 13px; font-weight: 550; color: var(--hint); cursor: pointer; }\n  .seg button.on { background: var(--card); color: var(--text); box-shadow: 0 1px 3px rgba(0,0,0,.18); }\n  .seglabel { padding: 12px 14px 8px; font-weight: 550; }\n  .seglabel .meta { font-weight: 400; color: var(--hint); font-size: 13px; }\n\n  .msg {\n    margin: 0 14px 12px; padding: 10px 12px; border-radius: 12px 12px 12px 4px; background: var(--page);\n    white-space: pre-wrap; word-wrap: break-word; font-size: 14.5px;\n  }\n  .msg a { color: var(--link); }\n  .msg code { font-family: ui-monospace, Menlo, monospace; font-size: 13px; }\n  .msg tg-spoiler, .msg .tg-spoiler { background: var(--hint); color: transparent; border-radius: 3px; }\n  .msglabel { padding: 12px 14px 8px; display: flex; align-items: center; justify-content: space-between; gap: 8px; }\n  .msglabel b { font-weight: 550; }\n  .linkbtn { border: 0; background: none; color: var(--link); font-weight: 600; cursor: pointer; padding: 4px 0; }\n\n  .warn { margin: 10px 0 0; padding: 11px 13px; border-radius: 12px; background: rgba(255, 176, 32, .13); color: #e0a020; font-size: 13.5px; }\n  .note { padding: 12px 14px; color: var(--hint); font-size: 13.5px; }\n  .note code { font-family: ui-monospace, Menlo, monospace; color: var(--text); }\n  .err { color: var(--danger); font-size: 13.5px; padding: 0 14px 12px; }\n\n  .chips { display: flex; flex-wrap: wrap; gap: 6px; padding: 10px 10px 4px; }\n  .chip { border: 1px solid var(--sep); background: none; border-radius: 99px; padding: 5px 10px; font-size: 12.5px; cursor: pointer; color: var(--link); font-family: ui-monospace, Menlo, monospace; }\n  .tools { display: flex; gap: 6px; padding: 10px 10px 0; }\n  .tool { border: 0; background: var(--page); border-radius: 8px; min-width: 38px; height: 34px; cursor: pointer; font-size: 14px; }\n\n  .hero { text-align: center; padding: 28px 8px 8px; }\n  .hero .badge { width: 72px; height: 72px; margin: 0 auto 14px; border-radius: 22px; background: #000; display: grid; place-items: center; }\n  .hero h1 { margin-bottom: 6px; }\n  .hero p { color: var(--hint); margin: 0 auto 22px; max-width: 320px; }\n\n  .code { font: 600 22px/1.2 ui-monospace, Menlo, monospace; letter-spacing: .08em; text-align: center; padding: 16px 14px 6px; user-select: all; }\n  .codelink { text-align: center; color: var(--hint); font-size: 12.5px; padding: 0 14px 14px; word-break: break-all; user-select: all; }\n\n  .status { padding: 14px; white-space: pre-wrap; font-size: 14px; }\n  .skeleton { height: 50px; border-radius: var(--radius); background: var(--card); opacity: .6; margin-top: 10px; animation: pulse 1.2s ease-in-out infinite; }\n  @keyframes pulse { 50% { opacity: .3; } }\n  .center { text-align: center; color: var(--hint); padding: 40px 10px; }\n\n  #toast {\n    position: fixed; left: 50%; bottom: calc(24px + env(safe-area-inset-bottom)); transform: translate(-50%, 20px); opacity: 0;\n    background: rgba(20, 22, 26, .94); color: #fff; padding: 10px 16px; border-radius: 12px; font-size: 14px; max-width: calc(100% - 32px);\n    transition: opacity .2s, transform .2s; pointer-events: none; z-index: 10; text-align: center;\n  }\n  #toast.show { opacity: 1; transform: translate(-50%, 0); }\n</style>\n</head>\n<body>\n<div id=\"app\"></div>\n<div id=\"toast\"></div>\n<script>\n(function () {\n  'use strict';\n  var TG = window.Telegram && window.Telegram.WebApp;\n  var initData = TG ? TG.initData : '';\n  var app = document.getElementById('app');\n  var stack = [];\n  var token = 0;\n\n  if (TG) {\n    TG.ready();\n    TG.expand();\n    try { TG.setHeaderColor('secondary_bg_color'); TG.setBackgroundColor('secondary_bg_color'); } catch (e) {}\n    TG.BackButton.onClick(function () { back(); });\n  }\n\n  var BANANA = \"<svg viewBox=\\\"0 0 17 15\\\" width=\\\"46\\\" height=\\\"40\\\" shape-rendering=\\\"crispEdges\\\" fill=\\\"#53fc18\\\"><rect x=\\\"13\\\" y=\\\"0\\\" width=\\\"1\\\" height=\\\"1\\\"/><rect x=\\\"13\\\" y=\\\"1\\\" width=\\\"2\\\" height=\\\"1\\\"/><rect x=\\\"12\\\" y=\\\"2\\\" width=\\\"3\\\" height=\\\"1\\\"/><rect x=\\\"12\\\" y=\\\"3\\\" width=\\\"4\\\" height=\\\"1\\\"/><rect x=\\\"12\\\" y=\\\"4\\\" width=\\\"4\\\" height=\\\"1\\\"/><rect x=\\\"11\\\" y=\\\"5\\\" width=\\\"5\\\" height=\\\"1\\\"/><rect x=\\\"11\\\" y=\\\"6\\\" width=\\\"5\\\" height=\\\"1\\\"/><rect x=\\\"10\\\" y=\\\"7\\\" width=\\\"5\\\" height=\\\"1\\\"/><rect x=\\\"9\\\" y=\\\"8\\\" width=\\\"6\\\" height=\\\"1\\\"/><rect x=\\\"8\\\" y=\\\"9\\\" width=\\\"6\\\" height=\\\"1\\\"/><rect x=\\\"6\\\" y=\\\"10\\\" width=\\\"7\\\" height=\\\"1\\\"/><rect x=\\\"4\\\" y=\\\"11\\\" width=\\\"8\\\" height=\\\"1\\\"/><rect x=\\\"1\\\" y=\\\"12\\\" width=\\\"9\\\" height=\\\"1\\\"/><rect x=\\\"0\\\" y=\\\"13\\\" width=\\\"7\\\" height=\\\"1\\\"/><rect x=\\\"1\\\" y=\\\"14\\\" width=\\\"3\\\" height=\\\"1\\\"/></svg>\";\n\n  /* ---------- helpers ---------- */\n  function h(tag, attrs) {\n    var el = document.createElement(tag);\n    if (attrs) for (var k in attrs) {\n      var v = attrs[k];\n      if (v == null || v === false) continue;\n      if (k === 'class') el.className = v;\n      else if (k === 'text') el.textContent = v;\n      else if (k === 'html') el.innerHTML = v;\n      else if (k.slice(0, 2) === 'on') el.addEventListener(k.slice(2), v);\n      else el.setAttribute(k, v === true ? '' : v);\n    }\n    for (var i = 2; i < arguments.length; i++) add(el, arguments[i]);\n    return el;\n  }\n  function add(el, c) {\n    if (c == null || c === false) return;\n    if (Array.isArray(c)) { c.forEach(function (x) { add(el, x); }); return; }\n    el.appendChild(typeof c === 'string' ? document.createTextNode(c) : c);\n  }\n  function esc(s) { return String(s).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/\"/g, '&quot;'); }\n\n  var toastTimer;\n  function toast(msg) {\n    var t = document.getElementById('toast');\n    t.textContent = msg; t.classList.add('show');\n    clearTimeout(toastTimer); toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2400);\n  }\n  function haptic(kind) {\n    try {\n      if (kind === 'ok') TG.HapticFeedback.notificationOccurred('success');\n      else if (kind === 'err') TG.HapticFeedback.notificationOccurred('error');\n      else TG.HapticFeedback.selectionChanged();\n    } catch (e) {}\n  }\n  function alertBox(msg) {\n    return new Promise(function (res) {\n      if (TG && TG.showAlert) { try { TG.showAlert(msg, res); return; } catch (e) {} }\n      window.alert(msg); res();\n    });\n  }\n  function confirmBox(msg) {\n    return new Promise(function (res) {\n      if (TG && TG.showConfirm) { try { TG.showConfirm(msg, res); return; } catch (e) {} }\n      res(window.confirm(msg));\n    });\n  }\n  // ask Group or Channel, then open Telegram's add-bot screen\n  function addMe(bot, pin) {\n    var links = {\n      group: 'https://t.me/' + bot + '?startgroup=true' + (pin ? '&admin=pin_messages' : ''),\n      channel: 'https://t.me/' + bot + '?startchannel=true&admin=post_messages' + (pin ? '+edit_messages+pin_messages' : ''),\n    };\n    var msg = pin ? \"I'll ask to be an admin that can pin alerts. Where do you want me?\" : 'Where do you want me?';\n    if (TG && TG.showPopup) {\n      try {\n        TG.showPopup({\n          title: pin ? 'Add with pin permissions' : 'Add me',\n          message: msg,\n          buttons: [{ id: 'group', type: 'default', text: 'Group' }, { id: 'channel', type: 'default', text: 'Channel' }, { type: 'cancel' }],\n        }, function (id) { if (links[id]) openTg(links[id]); });\n        return;\n      } catch (e) {}\n    }\n    openTg(window.confirm(msg + '\\n\\nOK = Group, Cancel = Channel') ? links.group : links.channel);\n  }\n  function openTg(url) { if (TG && TG.openTelegramLink) TG.openTelegramLink(url); else window.open(url, '_blank'); }\n  function openUrl(url) { if (TG && TG.openLink) TG.openLink(url); else window.open(url, '_blank'); }\n\n  function api(action, data) {\n    var body = Object.assign({ initData: initData, action: action }, data || {});\n    return fetch('api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })\n      .then(function (r) {\n        return r.json().catch(function () { return { error: 'Bad response from the bot.' }; }).then(function (j) {\n          if (r.status === 401) throw new Error('Your session expired. Close the app and open it again.');\n          if (j.error === 'locked') { stack = [{ name: 'locked' }]; render(); throw new Error('locked'); }\n          if (j.error) throw new Error(j.error);\n          return j;\n        });\n      });\n  }\n  // run an action with a busy button; shows errors\n  function act(btn, fn) {\n    if (btn) btn.disabled = true;\n    return Promise.resolve().then(fn).catch(function (e) {\n      if (e.message !== 'locked') { haptic('err'); alertBox(e.message); }\n    }).then(function () { if (btn) btn.disabled = false; });\n  }\n\n  /* Telegram-HTML message preview (only safe tags survive) */\n  var OK_TAGS = { B: 1, STRONG: 1, I: 1, EM: 1, U: 1, INS: 1, S: 1, STRIKE: 1, DEL: 1, CODE: 1, PRE: 1, A: 1, 'TG-SPOILER': 1, BLOCKQUOTE: 1, SPAN: 1, BR: 1 };\n  function cleanNode(node) {\n    Array.prototype.slice.call(node.childNodes).forEach(function (c) {\n      if (c.nodeType === 3) return;\n      if (c.nodeType !== 1 || /^(SCRIPT|STYLE|IFRAME|OBJECT|EMBED|SVG|MATH)$/.test(c.tagName)) { c.remove(); return; }\n      cleanNode(c);\n      if (!OK_TAGS[c.tagName]) { c.replaceWith.apply(c, Array.prototype.slice.call(c.childNodes)); return; }\n      var href = c.tagName === 'A' ? c.getAttribute('href') : null;\n      var cls = c.tagName === 'SPAN' && c.getAttribute('class') === 'tg-spoiler' ? 'tg-spoiler' : null;\n      Array.prototype.slice.call(c.attributes).forEach(function (at) { c.removeAttribute(at.name); });\n      if (href && /^https?:\\/\\//i.test(href)) {\n        c.setAttribute('href', href);\n        c.addEventListener('click', function (e) { e.preventDefault(); openUrl(href); });\n      }\n      if (cls) c.setAttribute('class', cls);\n    });\n  }\n  function msgView(html) {\n    var doc = new DOMParser().parseFromString('<div>' + html + '</div>', 'text/html');\n    var root = doc.body.firstChild || doc.createElement('div');\n    cleanNode(root);\n    var box = h('div', { class: 'msg' });\n    while (root.firstChild) box.appendChild(document.adoptNode(root.firstChild));\n    box.querySelectorAll('a[href]').forEach(function (a) {\n      a.addEventListener('click', function (e) { e.preventDefault(); openUrl(a.getAttribute('href')); });\n    });\n    return box;\n  }\n  function sampleVars(slug) {\n    return { streamer: slug, title: 'Example stream title', category: 'Just Chatting', viewers: '1234', url: 'https://kick.com/' + slug, duration: '2h 15m' };\n  }\n  function renderTpl(tpl, vars) {\n    return tpl.replace(/\\{(\\w+)\\}/g, function (m, k) { return k in vars ? esc(vars[k]) : m; });\n  }\n\n  /* ---------- navigation ---------- */\n  function go(name, params) { stack.push({ name: name, params: params || {} }); render(); window.scrollTo(0, 0); }\n  function back() { if (stack.length > 1) { stack.pop(); render(); } }\n  function replaceTop(name, params) { stack[stack.length - 1] = { name: name, params: params || {} }; render(); }\n  function render() {\n    var cur = stack[stack.length - 1];\n    if (TG) { if (stack.length > 1) TG.BackButton.show(); else TG.BackButton.hide(); }\n    var my = ++token;\n    app.innerHTML = '';\n    app.appendChild(loading());\n    Promise.resolve(screens[cur.name](cur.params)).then(function (view) {\n      if (my !== token || !view) return;\n      app.innerHTML = '';\n      app.appendChild(view);\n    }).catch(function (e) {\n      if (my !== token || e.message === 'locked') return;\n      app.innerHTML = '';\n      app.appendChild(h('div', null,\n        h('div', { class: 'center', text: e.message }),\n        h('button', { class: 'btn', onclick: function () { render(); } }, 'Try again')));\n    });\n  }\n  function refresh() { render(); }\n  function loading() { return h('div', null, h('div', { class: 'skeleton', style: 'width:55%;height:26px;margin-top:6px' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' }), h('div', { class: 'skeleton' })); }\n\n  function rowBtn(opts) {\n    return h('button', { class: 'row', onclick: opts.onclick },\n      opts.left,\n      h('div', { class: 'grow' }, h('div', { class: 'title', text: opts.title }), opts.meta ? h('div', { class: 'meta', text: opts.meta }) : null),\n      opts.right, h('span', { class: 'chev', text: '›' }));\n  }\n  function toggleRow(label, meta, checked, onchange) {\n    var input = h('input', { type: 'checkbox' });\n    input.checked = !!checked;\n    input.addEventListener('change', function () { haptic(); onchange(input.checked, input); });\n    return h('label', { class: 'row' },\n      h('div', { class: 'grow' }, h('div', { text: label }), meta ? h('div', { class: 'meta', text: meta }) : null),\n      h('span', { class: 'switch' }, input, h('span')));\n  }\n  function segmented(options, value, onpick) {\n    var wrap = h('div', { class: 'seg' });\n    options.forEach(function (o, i) {\n      wrap.appendChild(h('button', {\n        class: i === value ? 'on' : '', text: o,\n        onclick: function () {\n          if (i === value) return;\n          haptic();\n          wrap.querySelectorAll('button').forEach(function (b, j) { b.className = j === i ? 'on' : ''; });\n          value = i; onpick(i);\n        },\n      }));\n    });\n    return wrap;\n  }\n\n  /* ---------- screens ---------- */\n  var screens = {};\n\n  screens.outside = function () {\n    return h('div', { class: 'hero' },\n      h('div', { class: 'badge', html: BANANA }),\n      h('h1', { text: 'ToolBot' }),\n      h('p', { text: 'Open this app from the bot in Telegram.' }));\n  };\n\n  screens.boot = function () {\n    return api('me').then(function (me) {\n      window.__me = me;\n      replaceTop(me.allowed ? 'home' : 'locked');\n    });\n  };\n\n  screens.locked = function (p) {\n    return api('me').then(function (me) {\n      var input = h('input', { class: 'text', placeholder: 'Access code', autocomplete: 'off', autocapitalize: 'characters' });\n      var err = h('div', { class: 'err' });\n      function unlock(btn) {\n        err.textContent = '';\n        return act(btn, function () {\n          return api('redeem', { code: input.value }).then(function (r) {\n            if (r.result === 'invalid') { haptic('err'); err.textContent = \"That code isn't valid or was already used.\"; return; }\n            haptic('ok');\n            toast(r.result === 'owner' ? '👑 You are now the owner' : '✅ Access granted');\n            stack = [{ name: 'home' }]; render();\n          });\n        });\n      }\n      input.addEventListener('keydown', function (e) { if (e.key === 'Enter') unlock(); });\n      var unlockBtn = h('button', { class: 'btn primary', onclick: function () { unlock(unlockBtn); } }, 'Unlock');\n      var reqBtn = h('button', {\n        class: 'btn',\n        onclick: function () {\n          act(reqBtn, function () { return api('request').then(function (r) { haptic('ok'); alertBox(r.message); }); });\n        },\n      }, '🙋 Request access');\n      return h('div', null,\n        h('div', { class: 'hero' },\n          h('div', { class: 'badge', html: BANANA }),\n          h('h1', { text: 'This bot is private' }),\n          h('p', { text: \"It's completely free. You just need access: enter a code from the owner, or ask for one.\" })),\n        h('div', { class: 'card' }, h('div', { class: 'field' }, input), err),\n        h('div', { style: 'height:10px' }),\n        unlockBtn,\n        h('div', { class: 'section', text: 'No code?' }),\n        reqBtn,\n        me.ownerUsername ? h('button', { class: 'btn', onclick: function () { openTg('https://t.me/' + me.ownerUsername); } }, '💬 Message the owner') : null);\n    });\n  };\n\n  screens.home = function () {\n    return api('home').then(function (d) {\n      var bot = d.bot;\n      var chats = d.chats.length\n        ? h('div', { class: 'card' }, d.chats.map(function (c) {\n            return rowBtn({\n              left: h('div', { class: 'icon', text: '💬' }),\n              title: c.title,\n              meta: c.n + (c.n === 1 ? ' streamer' : ' streamers'),\n              right: c.live ? h('span', { class: 'tag live', text: c.live + ' live' }) : null,\n              onclick: function () { go('chat', { chatId: c.chat_id }); },\n            });\n          }))\n        : h('div', { class: 'card' }, h('div', { class: 'note', text: \"You haven't added me to a group or channel yet. Add me below, then come back here.\" }));\n      var addLinks = bot ? h('div', { class: 'card' },\n        rowBtn({ left: h('div', { class: 'icon', text: '➕' }), title: 'Add to group/channel', meta: 'Posts alerts', onclick: function () { addMe(bot, false); } }),\n        rowBtn({ left: h('div', { class: 'icon', text: '📌' }), title: 'Add with pin permissions', meta: 'Group/channel · posts and pins alerts', onclick: function () { addMe(bot, true); } })) : null;\n      return h('div', null,\n        h('h1', { text: 'ToolBot' }),\n        h('p', { class: 'sub', text: 'Posts in your chats when your streamers go live.' }),\n        h('div', { class: 'section', text: 'Your chats' }), chats,\n        h('div', { class: 'section', text: 'Add me' }), addLinks,\n        h('div', { class: 'section', text: 'More' }),\n        h('div', { class: 'card' },\n          rowBtn({ left: h('div', { class: 'icon', text: '📊' }), title: 'Status', meta: 'Check that live checks are working', onclick: function () { go('status'); } }),\n          d.isOwner ? rowBtn({ left: h('div', { class: 'icon', text: '👑' }), title: 'Access', meta: 'Codes, requests and people', onclick: function () { go('access'); } }) : null));\n    });\n  };\n\n  screens.chat = function (p) {\n    return api('chat', { chatId: p.chatId }).then(function (d) {\n      var input = h('input', { class: 'text', placeholder: 'Kick name or link, e.g. xqc', autocomplete: 'off', autocapitalize: 'none' });\n      var err = h('div', { class: 'err' });\n      var addBtn = h('button', { class: 'btn primary', onclick: function () { addIt(); } }, 'Add');\n      function addIt() {\n        err.textContent = '';\n        if (!input.value.trim()) { input.focus(); return; }\n        act(addBtn, function () {\n          return api('addStreamer', { chatId: d.chat.id, input: input.value }).then(function (r) {\n            haptic('ok'); toast('✅ Now watching ' + r.slug);\n            input.value = '';\n            go('sub', { id: r.subId });\n          }).catch(function (e) { if (e.message !== 'locked') { haptic('err'); err.textContent = e.message; } });\n        });\n      }\n      input.addEventListener('keydown', function (e) { if (e.key === 'Enter') addIt(); });\n      return h('div', null,\n        h('h1', { text: d.chat.title }),\n        h('p', { class: 'sub', text: 'Streamers I announce here' }),\n        d.subs.length ? h('div', { class: 'card' }, d.subs.map(function (s) {\n          var tags = [];\n          if (s.is_live) tags.push(h('span', { class: 'tag live', text: 'LIVE' }));\n          if (s.enabled === 0) tags.push(h('span', { class: 'tag', text: 'Paused' }));\n          if (s.pin) tags.push(h('span', { class: 'tag', text: '📌' }));\n          return rowBtn({\n            left: h('span', { class: 'dot' + (s.is_live ? ' live' : '') }),\n            title: s.slug, meta: s.topic ? '# ' + s.topic : null,\n            right: tags.length ? h('div', { style: 'display:flex;gap:6px' }, tags) : null,\n            onclick: function () { go('sub', { id: s.id }); },\n          });\n        })) : h('div', { class: 'card' }, h('div', { class: 'note', text: 'No streamers yet. Add one below.' })),\n        h('div', { class: 'section', text: 'Add streamer' }),\n        h('div', { class: 'card' }, h('div', { class: 'field' }, input, addBtn), err),\n        d.chat.id < 0 ? h('div', { class: 'section', text: 'Group' }) : null,\n        d.chat.id < 0 ? h('div', { class: 'card' }, rowBtn({ left: h('div', { class: 'icon', text: '🛠' }), title: 'Group tools',\n          meta: 'Turn commands on and off, welcome, rules, locks…', onclick: function () { go('group', { chatId: d.chat.id }); } })) : null);\n    });\n  };\n\n  /* ---------- Group tools: commands on/off and their settings ---------- */\n  function secsToText(s) {\n    if (!s) return '';\n    var units = [[604800, 'w'], [86400, 'd'], [3600, 'h'], [60, 'm']];\n    for (var i = 0; i < units.length; i++) if (s % units[i][0] === 0) return (s / units[i][0]) + units[i][1];\n    return Math.round(s / 60) + 'm';\n  }\n  function textToSecs(t) {\n    var m = /^(\\d+)\\s*([mhdw])$/i.exec(String(t || '').trim());\n    return m ? Number(m[1]) * { m: 60, h: 3600, d: 86400, w: 604800 }[m[2].toLowerCase()] : 0;\n  }\n  screens.group = function (p) {\n    return api('group', { chatId: p.chatId }).then(function (d) {\n      var st = d.settings, chatId = d.chat.id;\n      function save(patch, msg) {\n        return api('groupSet', { chatId: chatId, patch: patch }).then(function (r) {\n          st = r.settings; haptic('ok'); toast(msg || '✅ Saved');\n        }).catch(function (e) { if (e.message !== 'locked') { haptic('err'); alertBox(e.message); } });\n      }\n      function card() { return h('div', { class: 'card' }, Array.prototype.slice.call(arguments)); }\n      function sec(t) { return h('div', { class: 'section', text: t }); }\n      function note(t) { return h('div', { class: 'note', html: t }); }\n      // a mode picker (ban, mute...) with a time box for tban / tmute\n      function modeBlock(label, modeKey, timeKey, modes) {\n        var timeIn = h('input', { class: 'text', placeholder: 'e.g. 1h, 1d', value: secsToText(st[timeKey]) || '' });\n        var timeBtn = h('button', { class: 'btn', onclick: function () {\n          var secs = textToSecs(timeIn.value);\n          if (!secs) { haptic('err'); alertBox('Write a time like 30m, 2h, 1d or 1w.'); return; }\n          act(timeBtn, function () { return save(obj(timeKey, secs)); });\n        } }, 'Save');\n        var timeRow = h('div', { class: 'field' }, timeIn, timeBtn);\n        function showTime() { timeRow.style.display = /^t/.test(st[modeKey]) ? '' : 'none'; }\n        var seg = segmented(modes, Math.max(0, modes.indexOf(st[modeKey])), function (i) {\n          var patch = obj(modeKey, modes[i]);\n          if (/^t/.test(modes[i]) && !st[timeKey]) patch[timeKey] = 86400;\n          save(patch).then(function () { timeIn.value = secsToText(st[timeKey]); showTime(); });\n        });\n        showTime();\n        return [h('div', { class: 'seglabel', text: label }), seg, timeRow];\n      }\n      function obj(k, v) { var o = {}; o[k] = v; return o; }\n      function textBlock(label, key, hint, placeholder, extraPatch) {\n        var area = h('textarea', { class: 'text', placeholder: placeholder || '' });\n        area.value = st[key] || '';\n        var b = h('button', { class: 'btn primary', onclick: function () {\n          act(b, function () { var patch = Object.assign(obj(key, area.value.trim()), extraPatch || {}); return save(patch); });\n        } }, 'Save');\n        return [h('div', { class: 'seglabel', text: label }), hint ? note(hint) : null, h('div', { class: 'field', style: 'flex-direction:column' }, area, b)];\n      }\n      function numberBlock(label, key, min, max, offOk) {\n        var inp = h('input', { class: 'text', type: 'number', min: offOk ? 0 : min, max: max, value: String(st[key]) });\n        var b = h('button', { class: 'btn', onclick: function () {\n          var n = Math.round(Number(inp.value));\n          if (!((offOk && n === 0) || (n >= min && n <= max))) { haptic('err'); alertBox('Pick a number from ' + min + ' to ' + max + (offOk ? ', or 0 for off' : '') + '.'); return; }\n          act(b, function () { return save(obj(key, n)); });\n        } }, 'Save');\n        return [h('div', { class: 'seglabel', text: label }), h('div', { class: 'field' }, inp, b)];\n      }\n      function listCard(items, label, onDel) {\n        if (!items.length) return card(note('None yet.'));\n        return card(items.map(function (it) {\n          var del = h('button', { class: 'linkbtn', style: 'color:var(--danger)', text: 'Delete' });\n          var row = h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { class: 'title', text: label(it) })), del);\n          del.addEventListener('click', function () {\n            confirmBox('Delete ' + label(it) + '?').then(function (yes) {\n              if (yes) act(del, function () { return onDel(it).then(function () { haptic('ok'); row.remove(); }); });\n            });\n          });\n          return row;\n        }));\n      }\n\n      // commands, grouped like /help\n      var off = {}; st.off.forEach(function (n) { off[n] = 1; });\n      var groups = {}, order = [];\n      d.cmds.forEach(function (c) { if (c.always) return; if (!groups[c.section]) { groups[c.section] = []; order.push(c.section); } groups[c.section].push(c); });\n      var cmdCards = order.map(function (sname) {\n        return [sec(sname), card(groups[sname].map(function (c) {\n          return toggleRow('/' + c.name + (c.who === 'admin' ? ' · admins' : ''), c.desc, !off[c.name], function (on) {\n            if (on) delete off[c.name]; else off[c.name] = 1;\n            save({ off: Object.keys(off) }, on ? '✅ /' + c.name + ' is on' : '⛔ /' + c.name + ' is off');\n          });\n        }))];\n      });\n\n      var locks = {}; st.locks.forEach(function (t) { locks[t] = 1; });\n      var lockRows = Object.keys(d.locks).map(function (t) {\n        return toggleRow(t, d.locks[t], !!locks[t], function (on) {\n          if (on) locks[t] = 1; else delete locks[t];\n          save({ locks: Object.keys(locks) }, on ? '🔒 Locked ' + t : '🔓 Unlocked ' + t);\n        });\n      });\n\n      var blArea = h('textarea', { class: 'text', placeholder: 'one word or phrase per line, * for any ending' });\n      blArea.value = st.bl.join('\\n');\n      var blBtn = h('button', { class: 'btn primary', onclick: function () {\n        var words = blArea.value.split('\\n').map(function (w) { return w.trim(); }).filter(Boolean);\n        act(blBtn, function () { return save({ bl: words }); });\n      } }, 'Save');\n\n      var placeholders = 'You can use <code>{first}</code> <code>{last}</code> <code>{fullname}</code> <code>{username}</code> <code>{mention}</code> <code>{id}</code> <code>{chatname}</code>, and &lt;b&gt;bold&lt;/b&gt;, &lt;i&gt;italic&lt;/i&gt;, &lt;a href=\"…\"&gt;links&lt;/a&gt;.';\n      return h('div', null,\n        h('h1', { text: d.chat.title }),\n        h('p', { class: 'sub', text: 'Group tools. Changes work straight away.' }),\n        !d.botAdmin ? h('div', { class: 'warn', text: \"⚠️ I'm not an admin in this group, so I can't ban, delete or pin. Make me an admin there.\" }) : null,\n        h('div', { class: 'section', text: 'Commands on or off' }),\n        card(note('Off means I ignore that command in this group, for everyone. /help, /settings, /disable and /enable always work.')),\n        cmdCards,\n        sec('Warnings'),\n        card(numberBlock('Warnings before action', 'warn_limit', 1, 50), modeBlock('At the limit', 'warn_mode', 'warn_time', ['ban', 'kick', 'mute', 'tban', 'tmute'])),\n        sec('Antiflood'),\n        card(numberBlock('Messages in a row before action (0 = off)', 'flood', 3, 100, true), modeBlock('Then', 'flood_mode', 'flood_time', ['ban', 'kick', 'mute', 'tban', 'tmute'])),\n        sec('Welcome and goodbye'),\n        card(\n          toggleRow('Welcome new members', null, st.welcome_on, function (on) { save({ welcome_on: on ? 1 : 0 }); }),\n          textBlock('Welcome message', 'welcome', placeholders, 'Hey {mention}, welcome to {chatname}! 👋'),\n          toggleRow('Delete the previous welcome', 'Keeps only the newest one', st.clean_welcome, function (on) { save({ clean_welcome: on ? 1 : 0 }); })),\n        card(\n          toggleRow('Say goodbye when people leave', null, st.goodbye_on, function (on) { save({ goodbye_on: on ? 1 : 0 }); }),\n          textBlock('Goodbye message', 'goodbye', null, '{fullname} left. 👋')),\n        card(toggleRow('Delete \"joined\" and \"left\" messages', null, st.clean_service, function (on) { save({ clean_service: on ? 1 : 0 }); })),\n        sec('Rules'),\n        card(textBlock('Rules', 'rules', 'Shown with /rules, and as a button on the welcome message.', 'Be nice. No spam.')),\n        sec('Locks'),\n        card(note('Locked kinds of messages are deleted. Admins and approved users are not affected.'), lockRows),\n        sec('Blocklist'),\n        card(h('div', { class: 'field', style: 'flex-direction:column' }, blArea, blBtn), modeBlock('When someone uses one', 'bl_mode', 'bl_time', ['delete', 'warn', 'mute', 'kick', 'ban', 'tban', 'tmute'])),\n        sec('Reports'),\n        card(toggleRow('/report and @admin', 'Members can alert the admins to a message', st.reports, function (on) { save({ reports: on ? 1 : 0 }); })),\n        sec('Kick links'),\n        card(\n          note('When someone posts a <code>kick.com/name</code> link, I post a card for that channel: 🟢 live with the title, category and a Watch button, or ⚫ offline with when they last streamed.'),\n          toggleRow('Kick link cards', 'For everyone in the group, admins too', st.kl_on, function (on) { save({ kl_on: on ? 1 : 0 }, on ? '🟢 Kick link cards are on' : '⚫ Kick link cards are off'); }),\n          h('div', { class: 'seglabel', text: 'The message with the link' }),\n          segmented(['Delete it, post the card', 'Keep it, reply under it'], st.kl_mode === 'reply' ? 1 : 0, function (i) { save({ kl_mode: i ? 'reply' : 'delete' }); }),\n          toggleRow('Show the stream preview image', 'Only when the channel is live', st.kl_thumb, function (on) { save({ kl_thumb: on ? 1 : 0 }); }),\n          d.rights.indexOf('can_delete_messages') < 0 ? h('div', { class: 'warn', text: \"⚠️ I don't have the Delete messages right here, so I'll reply under links instead of deleting them.\" }) : null),\n        sec('Color Clash'),\n        card(\n          note('Rules for <code>/clash</code> games in this group. A game uses the rules it started with.'),\n          h('div', { class: 'seglabel', text: 'Who can start a game' }),\n          segmented(['Everyone', 'Admins', 'Only the owner'], Math.max(0, ['all', 'admin', 'owner'].indexOf(st.cc_start)), function (i) { save({ cc_start: ['all', 'admin', 'owner'][i] }, ['🟢 Everyone can start a game', '🛡 Only admins can start a game', '👑 Only the group owner can start a game'][i]); }),\n          toggleRow('Free games for everyone else', \"People who can't start a game get one with no prize when they type /clash\", st.cc_free, function (on) { save({ cc_free: on ? 1 : 0 }, on ? '🆓 Everyone else can start free games' : '⚫ Free games are off'); }),\n          note('Everyone can join any game.'),\n          toggleRow('+2 stacking', 'Answer a +2 with a +2, and the next player owes 4, then 6…', st.cc_stack, function (on) { save({ cc_stack: on ? 1 : 0 }, on ? '🟢 +2 stacking is on' : '⚫ +2 stacking is off'); }),\n          toggleRow('Wild +4 challenge', 'Challenge a +4 played while holding the current colour', st.cc_challenge, function (on) { save({ cc_challenge: on ? 1 : 0 }, on ? '🟢 +4 challenge is on' : '⚫ +4 challenge is off'); }),\n          h('div', { class: 'seglabel', text: 'Time per turn' }),\n          segmented(['20s', '30s', '45s', '60s', '90s'], Math.max(0, [20, 30, 45, 60, 90].indexOf(st.cc_turn)), function (i) { save({ cc_turn: [20, 30, 45, 60, 90][i] }, '⏱ Turns are ' + [20, 30, 45, 60, 90][i] + ' seconds'); })),\n        sec('Notes'),\n        listCard(d.notes, function (n) { return '#' + n.name + (n.kind !== 'text' ? ' (' + n.kind.replace('_', ' ') + ')' : ''); },\n          function (n) { return api('groupDel', { chatId: chatId, kind: 'note', name: n.name }); }),\n        card(note('Add notes in the group: <code>/save name text</code>, or reply to a message with <code>/save name</code>.')),\n        sec('Filters'),\n        listCard(d.filters, function (f) { return f.trig; }, function (f) { return api('groupDel', { chatId: chatId, kind: 'filter', name: f.trig }); }),\n        card(note('Add filters in the group: <code>/filter word reply</code>.')),\n        sec('Approved users'),\n        listCard(d.approved, function (a) { return a.name || String(a.user_id); }, function (a) { return api('groupDel', { chatId: chatId, kind: 'approved', name: String(a.user_id) }); }),\n        card(note('Approve someone in the group with <code>/approve</code> (reply to them).')));\n    });\n  };\n\n  screens.sub = function (p) {\n    return api('sub', { id: p.id }).then(function (d) {\n      var s = d.sub;\n      var warnBox = h('div');\n      function showWarn(w) {\n        warnBox.innerHTML = '';\n        if (w) warnBox.appendChild(h('div', { class: 'warn', text: '⚠️ ' + w + ' Make me an admin there with that right, or remove me and re-add me with “Add to group/channel with pin permissions”.' }));\n      }\n      showWarn(d.pinWarn);\n      function set(field, value) {\n        return api('setSub', { id: s.id, field: field, value: value }).then(function (r) {\n          s[field] = value;\n          if (field === 'pin') showWarn(r.pinWarn);\n          return r;\n        }).catch(function (e) { if (e.message !== 'locked') { haptic('err'); alertBox(e.message); refresh(); } });\n      }\n      var vars = sampleVars(s.slug);\n      var offVars = Object.assign({}, vars, { viewers: '' });\n\n      // forum topic picker (only for groups with topics turned on)\n      var topicBlock = null, subLine = h('p', { class: 'sub' });\n      function topicLabel() {\n        if (!d.topics) return '';\n        if (!d.topics.current) return 'General';\n        var t = d.topics.list.filter(function (x) { return x.id === d.topics.current; })[0];\n        return t ? t.name : 'Topic #' + d.topics.current;\n      }\n      function drawSubLine() { subLine.textContent = 'kick.com/' + s.slug + ' → ' + s.chatTitle + (d.topics ? ' › ' + topicLabel() : ''); }\n      drawSubLine();\n      if (d.topics) {\n        var list = h('div', { class: 'card' });\n        var drawTopics = function () {\n          list.innerHTML = '';\n          [{ id: 0, name: 'General' }].concat(d.topics.list).forEach(function (t) {\n            var on = t.id === d.topics.current;\n            var row = h('button', { class: 'row', onclick: function () {\n              if (on) return;\n              haptic();\n              api('setTopic', { id: s.id, threadId: t.id }).then(function (r) {\n                d.topics.current = t.id; drawTopics(); drawSubLine(); toast('💬 Alerts now go to ' + r.name);\n              }).catch(function (e) { if (e.message !== 'locked') { haptic('err'); alertBox(e.message); } });\n            } },\n              h('div', { class: 'icon', text: '#' }),\n              h('div', { class: 'grow' }, h('div', { class: 'title', text: t.name })),\n              on ? h('span', { style: 'color:var(--accent);font-weight:700;font-size:18px', text: '✓' }) : null);\n            list.appendChild(row);\n          });\n        };\n        drawTopics();\n        topicBlock = [\n          h('div', { class: 'section', text: 'Post in topic' }),\n          list,\n          h('div', { class: 'note' }, 'Don’t see a topic? Open it in the group and send ',\n            h('code', { text: d.topics.here }), ' there once. New topics show up here by themselves. ',\n            h('button', { class: 'linkbtn', onclick: function () { copy(d.topics.here); } }, 'Copy command')),\n        ];\n      }\n\n      var offlineBlock = h('div');\n      function drawOffline() {\n        offlineBlock.innerHTML = '';\n        if (!s.offline_edit) return;\n        offlineBlock.appendChild(h('div', { class: 'msglabel' },\n          h('b', { text: s.offline_edit === 2 ? 'Stream-ended message' : 'Alert changes to' }),\n          h('button', { class: 'linkbtn', onclick: function () { go('editor', { id: s.id, which: 'offline', slug: s.slug, text: s.offline_tpl }); } }, 'Edit')));\n        offlineBlock.appendChild(msgView(renderTpl(s.offline_tpl, offVars)));\n      }\n      drawOffline();\n\n      var previewBtn = h('button', { class: 'btn', onclick: function () {\n        act(previewBtn, function () { return api('preview', { id: s.id }).then(function () { haptic('ok'); toast('👁 Preview sent to your chat with the bot'); }); });\n      } }, '👁 Preview');\n      var testBtn = h('button', { class: 'btn', onclick: function () {\n        confirmBox('Post a test alert in “' + s.chatTitle + '”? Everyone there will see it.').then(function (yes) {\n          if (yes) act(testBtn, function () { return api('test', { id: s.id }).then(function () { haptic('ok'); toast('📣 Test sent to ' + s.chatTitle); }); });\n        });\n      } }, '📣 Test in chat');\n      var resetBtn = h('button', { class: 'btn', onclick: function () {\n        confirmBox('Reset both messages to the default text?').then(function (yes) {\n          if (yes) act(resetBtn, function () { return api('reset', { id: s.id }).then(function () { haptic('ok'); toast('↩️ Messages reset'); refresh(); }); });\n        });\n      } }, '↩️ Default messages');\n      var removeBtn = h('button', { class: 'btn danger', onclick: function () {\n        confirmBox('Stop announcing ' + s.slug + ' in “' + s.chatTitle + '”?').then(function (yes) {\n          if (yes) act(removeBtn, function () { return api('removeSub', { id: s.id }).then(function () { haptic('ok'); toast('🗑 Removed ' + s.slug); back(); }); });\n        });\n      } }, '🗑 Remove streamer');\n\n      return h('div', null,\n        h('div', { style: 'display:flex;align-items:center;gap:10px;margin-top:6px' },\n          h('h1', { style: 'margin:0', text: s.slug }),\n          s.isLive ? h('span', { class: 'tag live', text: 'LIVE' }) : null),\n        subLine,\n\n        h('div', { class: 'card' },\n          toggleRow('Alerts', s.enabled ? 'On' : 'Paused. Nothing is posted.', s.enabled, function (on, el) {\n            set('enabled', on ? 1 : 0).then(function () { el.closest('.row').querySelector('.meta').textContent = on ? 'On' : 'Paused. Nothing is posted.'; });\n          })),\n        topicBlock,\n\n        h('div', { class: 'section', text: 'Live alert' }),\n        h('div', { class: 'card' },\n          h('div', { class: 'msglabel' }, h('b', { text: 'Message' }),\n            h('button', { class: 'linkbtn', onclick: function () { go('editor', { id: s.id, which: 'live', slug: s.slug, text: s.template }); } }, 'Edit')),\n          msgView(renderTpl(s.template, vars)),\n          toggleRow('Thumbnail photo', 'Post the stream picture with the alert', s.photo, function (on) { set('photo', on ? 1 : 0); }),\n          toggleRow('Link preview', 'Show the kick.com preview card', s.preview, function (on) { set('preview', on ? 1 : 0); })),\n\n        h('div', { class: 'section', text: 'Pin alert' }),\n        h('div', { class: 'card' },\n          h('div', { class: 'seglabel' }, h('div', { class: 'meta', text: 'Pinned alerts are unpinned 5 minutes after the stream ends.' })),\n          segmented(['Off', 'Quietly', 'Notify all'], s.pin, function (i) { set('pin', i); })),\n        warnBox,\n\n        h('div', { class: 'section', text: 'When the stream ends' }),\n        h('div', { class: 'card' },\n          h('div', { style: 'height:12px' }),\n          segmented(['Nothing', 'Edit alert', 'New message'], s.offline_edit, function (i) { set('offline_edit', i).then(function () { drawOffline(); }); }),\n          offlineBlock),\n\n        h('div', { class: 'section', text: 'Try it' }),\n        h('div', { class: 'btns' }, previewBtn, testBtn),\n        h('div', { class: 'section', text: 'Manage' }),\n        resetBtn, removeBtn);\n    });\n  };\n\n  screens.editor = function (p) {\n    var live = p.which === 'live';\n    var area = h('textarea', { class: 'text', spellcheck: 'false' });\n    area.value = p.text || '';\n    var prev = h('div');\n    var err = h('div', { class: 'err' });\n    var vars = sampleVars(p.slug);\n    if (!live) vars.viewers = '';\n    function draw() { prev.innerHTML = ''; prev.appendChild(msgView(renderTpl(area.value, vars))); }\n    area.addEventListener('input', draw);\n    draw();\n    function insert(before, after) {\n      var a = area.selectionStart, b = area.selectionEnd, v = area.value;\n      area.value = v.slice(0, a) + before + v.slice(a, b) + (after || '') + v.slice(b);\n      var pos = after ? a + before.length + (b - a) : a + before.length;\n      area.focus(); area.setSelectionRange(after ? a + before.length : pos, pos);\n      draw(); haptic();\n    }\n    function wrap(tag) { return function () { insert('<' + tag + '>', '</' + tag + '>'); }; }\n    var tools = h('div', { class: 'tools' },\n      h('button', { class: 'tool', onclick: wrap('b'), html: '<b>B</b>' }),\n      h('button', { class: 'tool', onclick: wrap('i'), html: '<i>I</i>' }),\n      h('button', { class: 'tool', onclick: wrap('u'), html: '<u>U</u>' }),\n      h('button', { class: 'tool', onclick: wrap('s'), html: '<s>S</s>' }),\n      h('button', { class: 'tool', onclick: wrap('code'), text: '</>' }),\n      h('button', { class: 'tool', onclick: function () { insert('<a href=\"https://\">', '</a>'); }, text: '🔗' }));\n    var names = live ? ['streamer', 'title', 'category', 'viewers', 'url'] : ['streamer', 'title', 'category', 'duration', 'url'];\n    var chips = h('div', { class: 'chips' }, names.map(function (n) {\n      return h('button', { class: 'chip', text: '{' + n + '}', onclick: function () { insert('{' + n + '}'); } });\n    }));\n    var saveBtn = h('button', { class: 'btn primary', onclick: function () {\n      err.textContent = '';\n      act(saveBtn, function () {\n        return api('saveTemplate', { id: p.id, which: p.which, text: area.value }).then(function () {\n          haptic('ok'); toast('✅ Message saved'); back();\n        }).catch(function (e) { if (e.message !== 'locked') { haptic('err'); err.textContent = e.message; } });\n      });\n    } }, 'Save');\n    return h('div', null,\n      h('h1', { text: live ? 'Live alert message' : 'Stream-ended message' }),\n      h('p', { class: 'sub', text: 'Select text and tap a style, or tap a placeholder to insert it.' }),\n      h('div', { class: 'card' }, tools, chips, h('div', { class: 'field' }, area), err),\n      h('div', { class: 'section', text: 'Preview (example values)' }),\n      h('div', { class: 'card' }, h('div', { style: 'height:12px' }), prev),\n      h('div', { style: 'height:16px' }),\n      saveBtn);\n  };\n\n  screens.status = function () {\n    return api('status').then(function (d) {\n      var box = msgView(d.html);\n      box.className = 'status';\n      return h('div', null,\n        h('h1', { text: 'Status' }),\n        h('p', { class: 'sub', text: 'Only your own streamers and chats are shown.' }),\n        h('div', { class: 'card' }, box),\n        h('div', { style: 'height:12px' }),\n        h('button', { class: 'btn', onclick: refresh }, '🔄 Refresh'));\n    });\n  };\n\n  screens.access = function (p) {\n    return api('access').then(function (d) {\n      var codeCard = h('div');\n      function showCode(code) {\n        var link = d.bot ? 'https://t.me/' + d.bot + '?start=' + code : '';\n        codeCard.innerHTML = '';\n        codeCard.appendChild(h('div', { class: 'card' },\n          h('div', { class: 'code', text: code }),\n          link ? h('div', { class: 'codelink', text: link }) : null));\n        codeCard.appendChild(h('div', { style: 'height:10px' }));\n        codeCard.appendChild(h('div', { class: 'btns' },\n          h('button', { class: 'btn', onclick: function () { copy(code); } }, '📋 Copy code'),\n          link ? h('button', { class: 'btn', onclick: function () {\n            openTg('https://t.me/share/url?url=' + encodeURIComponent(link) + '&text=' + encodeURIComponent('Here is your access to ToolBot'));\n          } }, '📤 Share link') : null));\n      }\n      if (p.newCode) showCode(p.newCode);\n      var newBtn = h('button', { class: 'btn primary', onclick: function () {\n        act(newBtn, function () {\n          return api('newCode').then(function (r) { haptic('ok'); stack[stack.length - 1].params = { newCode: r.code }; render(); });\n        });\n      } }, '🔑 New access code');\n\n      var reqs = d.requests.length ? h('div', { class: 'card' }, d.requests.map(function (r) {\n        var yes = h('button', { class: 'btn primary', style: 'width:auto;min-height:36px;padding:6px 12px' }, 'Give access');\n        var no = h('button', { class: 'btn', style: 'width:auto;min-height:36px;padding:6px 12px;color:var(--hint)' }, 'Ignore');\n        yes.onclick = function () { act(yes, function () { return api('decide', { userId: r.userId, ok: true }).then(function () { haptic('ok'); toast('✅ Gave access to ' + r.name); refresh(); }); }); };\n        no.onclick = function () { act(no, function () { return api('decide', { userId: r.userId, ok: false }).then(function () { toast('Ignored ' + r.name); refresh(); }); }); };\n        return h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { class: 'title', text: r.name }), h('div', { class: 'meta', text: 'Asked ' + ago(r.at) })), no, yes);\n      })) : null;\n\n      var people = d.users.length ? h('div', { class: 'card' }, d.users.map(function (u) {\n        var rm = h('button', { class: 'linkbtn', style: 'color:var(--danger)' }, 'Remove');\n        rm.onclick = function () {\n          confirmBox('Remove ' + u.name + '?' + (u.chats ? ' I will also leave the ' + u.chats + (u.chats === 1 ? ' chat' : ' chats') + ' they added.' : '')).then(function (y) {\n            if (y) act(rm, function () { return api('removeUser', { userId: u.user_id }).then(function () { haptic('ok'); toast('🗑 Removed ' + u.name); refresh(); }); });\n          });\n        };\n        return h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { class: 'title', text: u.name }),\n          h('div', { class: 'meta', text: u.chats + (u.chats === 1 ? ' chat' : ' chats') + ' · joined ' + ago(u.added_at) })), rm);\n      })) : h('div', { class: 'card' }, h('div', { class: 'note', text: 'Nobody else has access yet.' }));\n\n      var codes = d.codes.length ? h('div', { class: 'card' }, d.codes.map(function (c) {\n        var del = h('button', { class: 'linkbtn', style: 'color:var(--danger)' }, 'Delete');\n        del.onclick = function () { act(del, function () { return api('deleteCode', { code: c.code }).then(function () { toast('Code deleted'); refresh(); }); }); };\n        var cp = h('button', { class: 'linkbtn', onclick: function () { copy(c.code); } }, 'Copy');\n        return h('div', { class: 'row' }, h('div', { class: 'grow' }, h('div', { class: 'title', style: 'font-family:ui-monospace,Menlo,monospace', text: c.code }),\n          h('div', { class: 'meta', text: 'Created ' + ago(c.created_at) })), cp, del);\n      })) : null;\n\n      return h('div', null,\n        h('h1', { text: 'Access' }),\n        h('p', { class: 'sub', text: 'Each code works once. You can also approve requests here.' }),\n        newBtn, h('div', { style: 'height:10px' }), codeCard,\n        reqs ? [h('div', { class: 'section', text: 'Requests' }), reqs] : null,\n        h('div', { class: 'section', text: 'People with access' }), people,\n        codes ? [h('div', { class: 'section', text: 'Unused codes' }), codes] : null);\n    });\n  };\n\n  function ago(ms) {\n    if (!ms) return '';\n    var m = Math.round((Date.now() - ms) / 60000);\n    if (m < 1) return 'just now';\n    if (m < 60) return m + ' min ago';\n    var hh = Math.round(m / 60);\n    if (hh < 24) return hh + ' h ago';\n    var d = Math.round(hh / 24);\n    return d + (d === 1 ? ' day ago' : ' days ago');\n  }\n  function copy(text) {\n    var done = function () { haptic('ok'); toast('📋 Copied'); };\n    if (navigator.clipboard && navigator.clipboard.writeText) {\n      navigator.clipboard.writeText(text).then(done, function () { fallback(); });\n    } else fallback();\n    function fallback() {\n      var t = h('textarea', { style: 'position:fixed;opacity:0' }); t.value = text; document.body.appendChild(t); t.select();\n      try { document.execCommand('copy'); done(); } catch (e) { alertBox(text); }\n      t.remove();\n    }\n  }\n\n  // refresh lists when coming back to the app (e.g. after adding the bot to a group)\n  document.addEventListener('visibilitychange', function () {\n    var cur = stack[stack.length - 1];\n    if (!document.hidden && cur && (cur.name === 'home' || cur.name === 'chat')) render();\n  });\n\n  // opened from /settings in a group: go straight to that group's tools\n  var gm = /[#&]g=(-?\\d+)/.exec(location.hash || '');\n  stack = [gm && initData ? { name: 'group', params: { chatId: Number(gm[1]) } } : { name: initData ? 'boot' : 'outside' }];\n  render();\n})();\n</script>\n</body>\n</html>\n";
// APP_HTML_END

// CONNECT_HTML_START (generated from src/connect.html by scripts/build-app.mjs)
const CONNECT_HTML = "<!doctype html>\n<html lang=\"en\">\n<head>\n<meta charset=\"utf-8\">\n<meta name=\"viewport\" content=\"width=device-width, initial-scale=1, viewport-fit=cover\">\n<title>Connect · ToolBot</title>\n<script src=\"https://telegram.org/js/telegram-web-app.js\"></script>\n<style>\n:root { --bg: #0b0e0f; --panel: #191b1f; --panel-2: #24272c; --fg: #eef2ef; --muted: #9aa3a0; --accent: #53fc18; --ease: cubic-bezier(.2, .8, .2, 1); }\n* { box-sizing: border-box; }\nhtml, body { margin: 0; background: var(--bg); color: var(--fg); }\nbody { font: 15px/1.45 system-ui, -apple-system, \"Segoe UI\", Roboto, sans-serif; padding: 18px 16px 28px; }\nmain { max-width: 460px; margin: 0 auto; display: grid; gap: 12px; }\nh1 { font-size: 23px; font-weight: 900; margin: 4px 0 0; letter-spacing: -.01em; }\nh1 span { color: var(--accent); }\n.lead { color: var(--muted); margin: 0 0 6px; }\n.card { background: var(--panel); border-radius: 4px; padding: 14px; display: flex; align-items: center; gap: 12px; animation: rise .45s var(--ease) backwards; transition: box-shadow .35s var(--ease); }\n.card + .card { animation-delay: .06s; }\n.card.ok { box-shadow: inset 0 0 0 1px color-mix(in srgb, var(--accent) 45%, transparent); }\n.ic { width: 42px; height: 42px; border-radius: 4px; display: grid; place-items: center; flex: none; }\n.ic svg { width: 22px; height: 22px; }\n.kick .ic { background: var(--accent); color: #0b0e0f; }\n.tg .ic { background: #2aabee; color: #fff; }\n.t { flex: 1; min-width: 0; }\n.t b { display: block; font-weight: 800; }\n.t span { color: var(--muted); font-size: 13.5px; overflow-wrap: anywhere; }\n.card.ok .t span { color: var(--accent); font-weight: 700; }\nbutton { font: inherit; font-weight: 800; border: 0; border-radius: 4px; padding: 10px 16px; min-height: 42px; cursor: pointer; background: var(--accent); color: #0b0e0f; transition: filter .2s, opacity .2s, transform .15s; }\nbutton:active { transform: scale(.97); }\nbutton:disabled { opacity: .45; cursor: default; }\n.check { display: none; width: 30px; height: 30px; border-radius: 50%; background: var(--accent); color: #0b0e0f; place-items: center; font-weight: 900; animation: pop .4s var(--ease); }\n.card.ok button { display: none; }\n.card.ok .check { display: grid; }\n#go { width: 100%; min-height: 50px; font-size: 16.5px; margin-top: 6px; animation: rise .45s var(--ease); }\n#go[hidden] { display: none; }\n.err { color: #ff6b6b; margin: 0; }\n.err:empty { display: none; }\n.note { color: var(--muted); font-size: 12.5px; margin: 4px 0 0; }\n@keyframes rise { from { opacity: 0; transform: translateY(8px); } }\n@keyframes pop { from { transform: scale(.4); opacity: 0; } }\n</style>\n</head>\n<body>\n<main>\n  <h1>Connect your <span>accounts</span></h1>\n  <p class=\"lead\">Connect both to prove they're yours. ToolBot only gets your usernames.</p>\n  <div class=\"card kick\" id=\"kick\">\n    <div class=\"ic\"><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path fill=\"currentColor\" d=\"M4 3h5v5h2V6h2V3h7v6h-2v2h-2v2h2v2h2v6h-7v-3h-2v-2H9v5H4z\"/></svg></div>\n    <div class=\"t\"><b>Kick</b><span id=\"kickS\">Not connected</span></div>\n    <button type=\"button\" id=\"kickB\" disabled>Connect</button>\n    <div class=\"check\" aria-hidden=\"true\">✓</div>\n  </div>\n  <div class=\"card tg\" id=\"tg\">\n    <div class=\"ic\"><svg viewBox=\"0 0 24 24\" aria-hidden=\"true\"><path fill=\"currentColor\" d=\"M21.5 4.2 2.9 11.4c-1.3.5-1.2 1.3-.2 1.6l4.7 1.5 1.8 5.6c.2.6.4.8.9.8.4 0 .6-.2.9-.4l2.3-2.2 4.7 3.5c.9.5 1.5.2 1.7-.8l3.1-14.6c.3-1.3-.5-1.9-1.3-1.5zM9.6 14.5l-.4 3.9-1.4-4.4 9.4-6-7.6 6.5z\"/></svg></div>\n    <div class=\"t\"><b>Telegram</b><span id=\"tgS\">Not connected</span></div>\n    <button type=\"button\" id=\"tgB\" disabled>Connect</button>\n    <div class=\"check\" aria-hidden=\"true\">✓</div>\n  </div>\n  <p class=\"err\" id=\"err\" role=\"alert\"></p>\n  <button type=\"button\" id=\"go\" hidden>Continue</button>\n  <p class=\"note\" id=\"note\">Kick opens in your browser. Come back here when it says you're connected.</p>\n</main>\n<script>\n(function () {\n  var W = window.Telegram && window.Telegram.WebApp;\n  if (W) { try { W.ready(); W.expand(); W.setHeaderColor('#0b0e0f'); W.setBackgroundColor('#0b0e0f'); } catch (e) {} }\n  var $ = function (id) { return document.getElementById(id); };\n  var t = new URLSearchParams(location.search).get('t') || '';\n  var initData = W ? W.initData : '';\n  var st = {}, stopped = false;\n\n  function api(op) {\n    return fetch('/connect/api', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ op: op, t: t, initData: initData }) })\n      .then(function (r) { return r.json().catch(function () { return { error: 'Something went wrong. Try again.' }; }); })\n      .then(function (j) { if (j.error) throw new Error(j.error); return j; });\n  }\n  function fail(e) { $('err').textContent = e.message; }\n  function show(j) {\n    st = j; $('err').textContent = '';\n    $('kick').classList.toggle('ok', !!j.kick); $('kickS').textContent = j.kick || 'Not connected';\n    $('tg').classList.toggle('ok', !!j.tg); $('tgS').textContent = j.tg || 'Not connected';\n    $('kickB').disabled = !j.kickUrl; $('tgB').disabled = false;\n    $('go').hidden = !(j.kick && j.tg);\n    $('note').hidden = !!j.kick;\n    if (j.done) { stopped = true; $('go').hidden = false; $('go').textContent = 'Done · Close'; }\n  }\n  function refresh() { return api('state').then(show).catch(function (e) { stopped = true; fail(e); }); }\n\n  $('tgB').addEventListener('click', function () {\n    var b = this; b.disabled = true;\n    if (W && W.HapticFeedback) W.HapticFeedback.impactOccurred('light');\n    api('tg').then(function (j) { show(j); if (W && W.HapticFeedback) W.HapticFeedback.notificationOccurred('success'); })\n      .catch(function (e) { b.disabled = false; fail(e); });\n  });\n  $('kickB').addEventListener('click', function () {\n    if (!st.kickUrl) return;\n    if (W && W.openLink) W.openLink(st.kickUrl); else window.open(st.kickUrl, '_blank');\n  });\n  $('go').addEventListener('click', function () {\n    var b = this; b.disabled = true;\n    var close = function () { if (W) W.close(); else history.back(); };\n    if (st.done) return close();\n    api('finish').then(function () { if (W && W.HapticFeedback) W.HapticFeedback.notificationOccurred('success'); close(); })\n      .catch(function (e) { b.disabled = false; fail(e); });\n  });\n\n  if (!initData) { fail(new Error('Open this from @LiveToolBot in Telegram: send it /connect.')); return; }\n  refresh();\n  // pick up the Kick sign-in that happens in the browser\n  setInterval(function () { if (!stopped && !document.hidden && !(st.kick && st.tg)) refresh(); }, 3000);\n  document.addEventListener('visibilitychange', function () { if (!document.hidden && !stopped) refresh(); });\n})();\n</script>\n</body>\n</html>\n";
// CONNECT_HTML_END
