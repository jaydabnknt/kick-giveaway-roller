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
