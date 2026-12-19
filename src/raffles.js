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
