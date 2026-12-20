/* ---------------- Color Clash: a card game played in a Mini App, started with /clash in a group ----------------
   The group gets a post with a Play link (t.me/<bot>/clash?startapp=g<id>). That link opens the game straight from
   the group, no bot chat needed. It needs the "clash" Mini App made once in BotFather (/newapp).
   Rules: match the top card's colour or symbol. Skip, Reverse, +2, Wild (pick a colour), Wild +4. Call "Last card!"
   when you're down to one, or anyone can catch you and you draw 2. First to empty their hand wins.
   State is one JSON row per game; every change bumps v, and writes only land if v didn't move (so two taps at once
   can't both apply). Players' apps ask for the state every second or two while open. */

const CC_APP = 'clash';                       // the Mini App's short name in BotFather
const CC_COLORS = ['r', 'y', 'g', 'b'];       // red, yellow, green, blue
const CC_TURN_MS = 45 * 1000;                 // a turn left this long is played for you (draw, then pass)
const CC_IDLE_KICK = 3;                       // missing this many turns in a row takes you out of the game
const CC_MAX = 10, CC_HAND = 7;
const CC_LOBBY_MS = 60 * 60 * 1000;           // a game nobody starts closes after an hour
const CC_NAMES = { r: 'red', y: 'yellow', g: 'green', b: 'blue' };

function ccDeck() {
  const d = [];
  for (const c of CC_COLORS) {
    d.push(c + '0');
    for (let i = 1; i <= 9; i++) d.push(c + i, c + i);
    for (const a of ['S', 'R', 'D']) d.push(c + a, c + a); // Skip, Reverse, +2 (D for draw)
  }
  for (let i = 0; i < 4; i++) d.push('W', 'W4');
  return gwPick(d, d.length);
}
const ccVal = (c) => (c[0] === 'W' ? c : c.slice(1));
const ccCan = (s, c) => c[0] === 'W' || c[0] === s.color || ccVal(c) === ccVal(s.top);
function ccLabel(c) {
  if (c === 'W') return 'Wild';
  if (c === 'W4') return 'Wild +4';
  const v = { S: 'Skip', R: 'Reverse', D: '+2' }[c.slice(1)] || c.slice(1);
  return CC_NAMES[c[0]] + ' ' + v;
}
function ccName(u) { return ([u.first_name, u.last_name].filter(Boolean).join(' ') || (u.username ? '@' + u.username : 'Player')).slice(0, 32); }

function ccDraw(s, p, n) {
  for (let i = 0; i < n; i++) {
    if (!s.deck.length) { // reshuffle the played cards (all but the top one) into a new deck
      const top = s.pile.pop();
      s.deck = gwPick(s.pile, s.pile.length);
      s.pile = [top];
      if (!s.deck.length) return;
    }
    p.hand.push(s.deck.pop());
  }
}
function ccNext(s, steps = 1) {
  const n = s.players.length;
  s.turn = (((s.turn + s.dir * steps) % n) + n) % n;
  s.drew = null;
  s.turnAt = Date.now();
}
function ccLog(s, text) { s.log.push(text); if (s.log.length > 8) s.log.shift(); }

function ccStart(s) {
  s.deck = ccDeck(); s.pile = []; s.dir = 1; s.drew = null; s.uncalled = null; s.log = []; s.winner = null;
  for (const p of s.players) { p.hand = []; p.idle = 0; ccDraw(s, p, CC_HAND); }
  let top = s.deck.pop();
  while (!/^[rygb]\d$/.test(top)) { s.deck.unshift(top); top = s.deck.pop(); } // start on a number card
  s.pile.push(top); s.top = top; s.color = top[0];
  s.turn = gwPick(s.players.map((_, i) => i), 1)[0];
  s.turnAt = Date.now(); s.status = 'play'; s.startedAt = Date.now();
  ccLog(s, `Game on! ${s.players[s.turn].name} goes first.`);
}

function ccFinish(s, p) {
  s.status = 'done'; s.winner = { id: p.id, name: p.name }; s.endedAt = Date.now();
  ccLog(s, `🏆 ${p.name} won!`);
}

// Take someone out (left, or missed too many turns). Their cards go back under the deck.
function ccRemove(s, idx, why) {
  const p = s.players[idx];
  if (s.status === 'play') s.deck.unshift(...p.hand);
  s.players.splice(idx, 1);
  if (s.uncalled === p.id) s.uncalled = null;
  if (s.status === 'lobby') {
    if (s.host === p.id && s.players.length) s.host = s.players[0].id;
    return;
  }
  if (s.status !== 'play') return;
  ccLog(s, `${p.name} ${why}.`);
  if (s.players.length < 2) { if (s.players.length) ccFinish(s, s.players[0]); else s.status = 'done'; return; }
  if (idx < s.turn) s.turn--;
  else if (idx === s.turn) { s.turn = s.dir === 1 ? idx % s.players.length : (idx - 1 + s.players.length) % s.players.length; s.drew = null; s.turnAt = Date.now(); }
  if (s.turn >= s.players.length) s.turn = 0;
}

// A turn that ran out: draw a card for them (unless they already drew) and move on.
function ccTimeouts(s) {
  let changed = false, guard = 0;
  while (s.status === 'play' && Date.now() - s.turnAt > CC_TURN_MS && guard++ < 20) {
    const p = s.players[s.turn];
    if (s.drew == null) ccDraw(s, p, 1);
    p.idle = (p.idle || 0) + 1;
    changed = true;
    if (p.idle >= CC_IDLE_KICK) { ccRemove(s, s.turn, `missed ${CC_IDLE_KICK} turns and is out`); continue; }
    ccLog(s, `${p.name} ran out of time and drew a card.`);
    const at = s.turnAt; ccNext(s); s.turnAt = Math.min(Date.now(), at + CC_TURN_MS); // catch up fairly if several ran out
  }
  return changed;
}

// One player's move. Returns an error string, or '' when done.
function ccMove(s, me, op, b) {
  const idx = s.players.findIndex((p) => p.id === me.id), p = s.players[idx];
  if (op === 'join') {
    if (s.status !== 'lobby') return 'This game already started.';
    if (p) return '';
    if (s.players.length >= CC_MAX) return `The game is full (${CC_MAX} players).`;
    s.players.push({ id: me.id, name: ccName(me), hand: [], idle: 0 });
    return '';
  }
  if (op === 'leave') {
    if (!p) return '';
    ccRemove(s, idx, 'left the game');
    if (s.status === 'lobby' && !s.players.length) s.status = 'cancelled';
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
  if (op === 'catch') {
    const v = s.players.find((x) => x.id === s.uncalled);
    if (!v || v.id === me.id) return 'Too late, nobody to catch.';
    ccDraw(s, v, 2); s.uncalled = null;
    ccLog(s, `${p.name} caught ${v.name} not calling last card: +2 cards for ${v.name}!`);
    return '';
  }
  if (idx !== s.turn) return "It's not your turn.";
  p.idle = 0;
  if (s.uncalled && s.uncalled !== me.id) s.uncalled = null; // the window to catch someone closes when the next player moves
  if (op === 'draw') {
    if (s.drew != null) return 'You already drew. Play that card or pass.';
    ccDraw(s, p, 1);
    const c = p.hand[p.hand.length - 1];
    if (c && ccCan(s, c)) { s.drew = c; ccLog(s, `${p.name} drew a card.`); }
    else { ccLog(s, `${p.name} drew a card and passed.`); ccNext(s); }
    return '';
  }
  if (op === 'pass') {
    if (s.drew == null) return 'Draw a card first.';
    ccLog(s, `${p.name} passed.`); ccNext(s);
    return '';
  }
  if (op === 'play') {
    const card = String(b.card || '');
    const at = p.hand.indexOf(card);
    if (at < 0) return "You don't have that card.";
    if (s.drew != null && card !== s.drew) return 'After drawing you can only play the card you drew.';
    if (!ccCan(s, card)) return "That card doesn't match.";
    if (card[0] === 'W' && !CC_COLORS.includes(b.color)) return 'Pick a colour.';
    p.hand.splice(at, 1);
    s.pile.push(card); s.top = card; s.color = card[0] === 'W' ? b.color : card[0];
    if (s.pile.length > 60) s.pile.splice(0, s.pile.length - 60);
    ccLog(s, `${p.name} played ${ccLabel(card)}${card[0] === 'W' ? ' → ' + CC_NAMES[s.color] : ''}.`);
    if (!p.hand.length) { ccFinish(s, p); return ''; }
    if (p.hand.length === 1) {
      if (b.call) ccLog(s, `${p.name}: LAST CARD! 🔥`);
      else s.uncalled = p.id;
    }
    const v = ccVal(card), n = s.players.length;
    if (v === 'S') { ccLog(s, `${s.players[(((s.turn + s.dir) % n) + n) % n].name} is skipped.`); ccNext(s, 2); }
    else if (v === 'R') { if (n === 2) ccNext(s, 2); else { s.dir = -s.dir; ccNext(s); } }
    else if (v === 'D' || v === 'W4') {
      const victim = s.players[(((s.turn + s.dir) % n) + n) % n], k = v === 'D' ? 2 : 4;
      ccDraw(s, victim, k); ccLog(s, `${victim.name} draws ${k} and is skipped.`);
      ccNext(s, 2);
    } else ccNext(s);
    return '';
  }
  return 'Unknown move.';
}

// What one person sees: their own hand, everyone else's card count.
function ccView(g, s, uid) {
  const me = s.players.find((p) => p.id === uid);
  return {
    id: g.id, v: g.v, status: s.status, host: s.host, chat: g.chat_title || '',
    players: s.players.map((p, i) => ({ id: p.id, name: p.name, n: (p.hand || []).length, turn: s.status === 'play' && i === s.turn })),
    top: s.top || null, color: s.color || null, dir: s.dir || 1, deck: (s.deck || []).length,
    hand: me ? me.hand : null, drew: me && s.status === 'play' && s.players[s.turn] && s.players[s.turn].id === uid ? s.drew : null,
    uncalled: s.uncalled || null, log: s.log || [], winner: s.winner || null,
    turnEndsAt: s.status === 'play' ? s.turnAt + CC_TURN_MS : null, now: Date.now(), me: uid, max: CC_MAX,
  };
}

function ccPostText(s, byName) {
  const names = s.players.map((p) => esc(p.name));
  if (s.status === 'lobby') return `🃏 <b>Color Clash</b>\nStarted by ${byName}\n\n👥 <b>Players (${names.length}/${CC_MAX})</b>\n${names.join('\n') || '–'}\n\nTap <b>Play</b> to join. The person who started it begins the game once everyone's in.`;
  if (s.status === 'play') return `🃏 <b>Color Clash is on!</b>\n\n👥 ${names.join(', ')}\n\nTap <b>Watch</b> to follow the game.`;
  if (s.status === 'cancelled') return '🃏 <b>Color Clash</b>\n\nThis game was closed. Start a new one with /clash.';
  return s.winner ? `🃏 <b>Color Clash</b>\n\n🏆 <b>${esc(s.winner.name)}</b> won!\n\nStart another with /clash.` : '🃏 <b>Color Clash</b>\n\nGame over. Start another with /clash.';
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
async function ccStartCmd(env, msg) {
  const chatId = msg.chat.id, where = msg.is_topic_message && msg.message_thread_id ? { message_thread_id: msg.message_thread_id } : {};
  const say = (text, kb) => tg(env, 'sendMessage', { chat_id: chatId, ...where, parse_mode: 'HTML', text, ...(kb ? { reply_markup: kb } : {}), reply_parameters: { message_id: msg.message_id, allow_sending_without_reply: true } });
  if (!['group', 'supergroup'].includes(msg.chat.type)) return say('Color Clash is played in groups. Add me to a group and type /clash there.');
  if (!msg.from || (msg.sender_chat && msg.sender_chat.id === chatId)) return say('Send /clash as yourself (not as the group) so I know who is playing.');
  const open = await db(env, "SELECT id FROM cc_games WHERE chat_id=? AND status IN ('lobby','play') AND updated > ? ORDER BY id DESC LIMIT 1", chatId, Date.now() - 2 * 3600000).first();
  if (open) return say('There is already a game here. Tap below to join or watch it.', { inline_keyboard: [[{ text: '🃏 Open the game', url: await ccLink(env, open.id) }]] });
  const now = Date.now(), byName = gwWho(msg.from);
  const s = { status: 'lobby', host: msg.from.id, players: [{ id: msg.from.id, name: ccName(msg.from), hand: [], idle: 0 }], log: [] };
  const ins = await db(env, 'INSERT INTO cc_games (chat_id, thread_id, host_id, status, state, v, created, updated, chat_title, by_name) VALUES (?,?,?,?,?,?,?,?,?,?)',
    chatId, where.message_thread_id || null, msg.from.id, 'lobby', JSON.stringify(s), 1, now, now, msg.chat.title || '', byName).run();
  const g = { id: ins.meta.last_row_id, chat_id: chatId, by_name: byName };
  const sent = await tg(env, 'sendMessage', { chat_id: chatId, ...where, parse_mode: 'HTML', text: ccPostText(s, byName), reply_markup: await ccPostKb(env, g, s), link_preview_options: { is_disabled: true } });
  if (!sent.ok) { await db(env, 'DELETE FROM cc_games WHERE id=?', g.id).run(); return; }
  await db(env, 'UPDATE cc_games SET msg_id=? WHERE id=?', sent.result.message_id, g.id).run();
  await tg(env, 'deleteMessage', { chat_id: chatId, message_id: msg.message_id });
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
  for (let attempt = 0; attempt < 4; attempt++) {
    const g = await db(env, 'SELECT * FROM cc_games WHERE id=?', id).first();
    if (!g) return json({ error: "This game doesn't exist anymore." }, 404);
    const s = JSON.parse(g.state);
    const before = s.status, beforePlayers = s.players.map((p) => p.id).join(',');
    let changed = ccTimeouts(s), err = '';
    if (s.status === 'lobby' && Date.now() - g.created > CC_LOBBY_MS) { s.status = 'cancelled'; changed = true; }
    if (op !== 'state') { err = ccMove(s, me, op, b); if (!err) changed = true; }
    if (!changed) {
      if (err) return json({ error: err, state: ccView(g, s, me.id) }, 400);
      return json(Number(b.v) === g.v ? { same: true, v: g.v, now: Date.now() } : ccView(g, s, me.id));
    }
    const w = await db(env, 'UPDATE cc_games SET state=?, status=?, v=v+1, updated=? WHERE id=? AND v=?', JSON.stringify(s), s.status, Date.now(), id, g.v).run();
    if (!w.meta.changes) continue; // someone else moved at the same moment: try again on the fresh state
    g.v++;
    if (s.status !== before || (s.status === 'lobby' && s.players.map((p) => p.id).join(',') !== beforePlayers)) {
      const p = ccUpdatePost(env, g, s).catch(() => {});
      if (ctx && ctx.waitUntil) ctx.waitUntil(p); else await p;
    }
    return json(ccView(g, s, me.id));
  }
  return json({ error: 'Busy, try again.' }, 409);
}
