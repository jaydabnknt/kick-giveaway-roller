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
