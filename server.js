const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");
const path = require("path");

const app = express();
const server = http.createServer(app);
const io = new Server(server, {
  pingInterval: 20000,
  pingTimeout: 25000,
  maxHttpBufferSize: 1e5
});

const PORT = process.env.PORT || 3000;
app.use(express.static(path.join(__dirname, "public"), {
  setHeaders(res, filePath) {
    // Game code must never be served stale after a deploy.
    if (/\.(html|js|css)$/.test(filePath)) res.setHeader("Cache-Control", "no-cache");
  }
}));

app.get("/health", (_req, res) => {
  res.status(200).json({ ok: true, rooms: rooms.size, uptime: Math.round(process.uptime()) });
});

/* ---------------- CONSTANTS ---------------- */
const SUITS = ["♠", "♥", "♦", "♣"];
const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
const FORMAT_CONFIG = {
  "1v1": { maxPlayers: 2, isTeams: false, label: "1v1" },
  "1v1v1": { maxPlayers: 3, isTeams: false, label: "1v1v1" },
  "2v2": { maxPlayers: 4, isTeams: true, label: "2v2" },
  "1v1v1v1": { maxPlayers: 4, isTeams: false, label: "1v1v1v1" }
};
const SPEED_TIMINGS = {
  slow: { think: 850, afterDraw: 650, afterMove: 1150, dealStart: 700 },
  normal: { think: 500, afterDraw: 460, afterMove: 820, dealStart: 500 },
  fast: { think: 280, afterDraw: 290, afterMove: 500, dealStart: 320 }
};
const ALLOWED_REACTIONS = new Set(["🔥", "😮", "👏", "😄", "😅", "👑"]);
const BOT_NAMES = ["Zara", "Hamza", "Bilal", "Ayesha", "Omar", "Sana", "Tariq", "Hina"];
const RECONNECT_GRACE_MS = 90_000;

const rooms = new Map();

/* ---------------- HELPERS ---------------- */
function cardPoints(rank, scoring = "standard") {
  if (scoring === "daketi") {
    if (rank === "A") return 20;
    if (rank === "10" || rank === "J" || rank === "Q" || rank === "K") return 10;
    return 5;
  }
  return ["A", "J", "Q", "K"].includes(rank) ? 10 : 5;
}

function sumPoints(cards, scoring) {
  let total = 0;
  for (let i = 0; i < cards.length; i++) total += cardPoints(cards[i].rank, scoring);
  return total;
}

function getTopGroup(pile) {
  if (!pile || !pile.length) return [];
  const topRank = pile[pile.length - 1].rank;
  const group = [];
  for (let i = pile.length - 1; i >= 0; i--) {
    if (pile[i].rank === topRank) group.unshift(pile[i]);
    else break;
  }
  return group;
}

function cleanName(raw, fallback = "Player") {
  const s = String(raw || "").replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, 18);
  return s || fallback;
}

function cleanClientId(raw) {
  const s = String(raw || "").trim().slice(0, 64);
  return s || crypto.randomBytes(8).toString("hex");
}

function makeRoomCode() {
  const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
  for (let attempt = 0; attempt < 200; attempt++) {
    const bytes = crypto.randomBytes(6);
    let out = "";
    for (let i = 0; i < 6; i++) out += chars[bytes[i] % chars.length];
    if (!rooms.has(out)) return out;
  }
  return crypto.randomBytes(3).toString("hex").toUpperCase();
}

function makeDeck() {
  const deck = [];
  for (const suit of SUITS) {
    for (const rank of RANKS) {
      deck.push({ id: `${rank}${suit}-${crypto.randomBytes(3).toString("hex")}`, rank, suit });
    }
  }
  // Cryptographic Fisher-Yates shuffle
  for (let i = deck.length - 1; i > 0; i--) {
    const j = crypto.randomInt(0, i + 1);
    const tmp = deck[i];
    deck[i] = deck[j];
    deck[j] = tmp;
  }
  return deck;
}

function normalizeFormat(rawFormat, rawMode) {
  if (rawFormat && FORMAT_CONFIG[rawFormat]) return rawFormat;
  if (rawMode === "teams") return "2v2";
  return "1v1v1v1";
}

function getFormatInfo(room) {
  return FORMAT_CONFIG[room.format] || FORMAT_CONFIG["1v1v1v1"];
}

function pickBotName(room) {
  const used = new Set(room.players.map(p => p.name.toLowerCase()));
  for (const n of BOT_NAMES) {
    if (!used.has(n.toLowerCase())) return n;
  }
  return `Bot ${room.players.length + 1}`;
}

function clearBotTimer(room) {
  if (room.botTimer) {
    clearTimeout(room.botTimer);
    room.botTimer = null;
  }
}

function clearDisconnectTimer(player) {
  if (player.disconnectTimer) {
    clearTimeout(player.disconnectTimer);
    player.disconnectTimer = null;
  }
}

function findPlayerBySocket(room, socketId) {
  return room.players.find(p => p.socketId === socketId) || null;
}

function findPlayerById(room, playerId) {
  return room.players.find(p => p.id === playerId) || null;
}

function isSameTeam(room, a, b) {
  return room.isTeams && a.team === b.team;
}

function recomputeTeams(room) {
  room.players.forEach((p, idx) => {
    p.seat = idx;
    p.team = room.isTeams ? idx % 2 : idx;
  });
}

function pushLog(room, entry) {
  room.log.unshift({ ...entry, ts: Date.now() });
  if (room.log.length > 50) room.log.length = 50;
}

function roomPublicState(room, viewerPlayerId) {
  const fmt = getFormatInfo(room);
  const scoring = room.scoring;
  const players = room.players.map((p, idx) => {
    const topGroup = getTopGroup(p.captured);
    return {
      id: p.id,
      seat: idx,
      name: p.name,
      isBot: !!p.isBot,
      botDiff: p.botDiff || "smart",
      team: room.isTeams ? idx % 2 : idx,
      connected: p.isBot ? true : p.connected,
      handCount: p.hand.length,
      captured: p.captured, // Publicly visible in Daketi
      capturedCount: p.captured.length,
      topCard: p.captured.length ? p.captured[p.captured.length - 1] : null,
      topGroupCount: topGroup.length,
      safeCount: Math.max(0, p.captured.length - topGroup.length),
      score: sumPoints(p.captured, scoring)
    };
  });

  const viewer = findPlayerById(room, viewerPlayerId);
  let teamScores = null;
  if (room.isTeams) {
    teamScores = [0, 0];
    players.forEach(p => { teamScores[p.team] = (teamScores[p.team] || 0) + p.score; });
  }

  return {
    code: room.code,
    format: room.format,
    mode: room.isTeams ? "teams" : "solo",
    isTeams: room.isTeams,
    maxPlayers: fmt.maxPlayers,
    scoring: room.scoring,
    speed: room.speed,
    hostId: room.hostId,
    started: room.started,
    finished: room.finished,
    phase: room.phase, // "lobby" | "draw" | "play" | "over"
    finalRound: room.finalRound,
    current: room.current,
    currentPlayerId: room.players[room.current]?.id || null,
    deckCount: room.deck.length,
    table: room.table,
    players,
    teamScores,
    lastCapturerId: room.lastCapturerId,
    lastMessage: room.lastMessage,
    lastMove: room.lastMove,
    log: room.log.slice(0, 30),
    matchId: room.matchId,
    myPlayerId: viewer ? viewer.id : null,
    myHand: viewer ? viewer.hand : [],
    myCaptured: viewer ? viewer.captured : [],
    isHost: viewer ? viewer.id === room.hostId : false
  };
}

function sendRoomState(room, extraEvent = null) {
  for (const p of room.players) {
    if (p.isBot || !p.socketId || !p.connected) continue;
    const payload = roomPublicState(room, p.id);
    if (extraEvent) payload.event = extraEvent;
    io.to(p.socketId).emit("state", payload);
  }
}

function broadcastEvent(room, evt) {
  io.to(room.code).emit("gameEvent", evt);
}

/* ---------------- GAME LOGIC ---------------- */
function startMatch(room) {
  clearBotTimer(room);
  room.matchId += 1;
  room.deck = makeDeck();
  room.table = [];
  room.lastCapturerId = null;
  room.lastMove = null;
  room.log = [];
  room.finalRound = false;
  room.finished = false;
  room.started = true;
  room.current = 0;
  room.phase = "draw";
  room.busyBot = false;

  recomputeTeams(room);
  for (const p of room.players) {
    p.hand = [];
    p.captured = [];
  }

  for (let n = 0; n < 4; n++) {
    for (const p of room.players) {
      if (room.deck.length) p.hand.push(room.deck.pop());
    }
  }
  for (let n = 0; n < 4; n++) {
    if (room.deck.length) room.table.push(room.deck.pop());
  }

  if (room.deck.length === 0) {
    room.finalRound = true;
    room.phase = "play";
  }

  const starter = room.players[0];
  room.lastMessage = `${starter.name}'s turn — draw a card!`;
  pushLog(room, { kind: "info", text: `Match started (${room.format.toUpperCase()} · ${room.scoring === "daketi" ? "Daketi Bonus" : "Standard 5/10"}).` });

  sendRoomState(room);
  broadcastEvent(room, {
    type: "deal",
    matchId: room.matchId,
    tableCount: room.table.length,
    playersCount: room.players.length
  });

  scheduleBotIfNeeded(room, true);
}

function finishMatch(room) {
  clearBotTimer(room);
  const leftovers = room.table.splice(0);
  let sweptBy = null;
  if (leftovers.length) {
    const recipient = findPlayerById(room, room.lastCapturerId) || room.players[0];
    if (recipient) {
      recipient.captured.push(...leftovers);
      sweptBy = { id: recipient.id, name: recipient.name, cards: leftovers, count: leftovers.length };
      pushLog(room, {
        kind: "sweep",
        actorId: recipient.id,
        actorName: recipient.name,
        cards: leftovers,
        text: `${recipient.name} collected ${leftovers.length} leftover table card${leftovers.length === 1 ? "" : "s"}.`
      });
    }
  }

  room.finished = true;
  room.phase = "over";
  room.lastMessage = "Game finished!";

  let winnerText = "Match complete!";
  if (room.isTeams) {
    const totals = [0, 0];
    room.players.forEach((p, idx) => { totals[idx % 2] += sumPoints(p.captured, room.scoring); });
    if (totals[0] === totals[1]) winnerText = `Tie game (${totals[0]} – ${totals[1]} pts)`;
    else winnerText = `${totals[0] > totals[1] ? "Team A" : "Team B"} wins! (${totals[0]} – ${totals[1]} pts)`;
  } else {
    const ranked = [...room.players].sort((a, b) => sumPoints(b.captured, room.scoring) - sumPoints(a.captured, room.scoring));
    const topScore = sumPoints(ranked[0].captured, room.scoring);
    const winners = ranked.filter(p => sumPoints(p.captured, room.scoring) === topScore);
    winnerText = winners.length > 1
      ? `Tie: ${winners.map(w => w.name).join(" & ")} (${topScore} pts)`
      : `${winners[0].name} wins with ${topScore} pts!`;
  }
  pushLog(room, { kind: "info", text: winnerText });

  sendRoomState(room);
  broadcastEvent(room, {
    type: "gameOver",
    matchId: room.matchId,
    sweptBy,
    winnerText
  });
}

function advanceTurn(room, keepTurn) {
  // Check if deck ran out -> enter final round
  let enteredFinal = false;
  if (!room.finalRound && room.deck.length === 0) {
    room.finalRound = true;
    enteredFinal = true;
    pushLog(room, { kind: "final", text: "Deck empty! FINAL ROUND — 1 card each, no extra turns." });
  }

  // Check if all hands are empty and deck is empty
  if (room.deck.length === 0 && room.players.every(p => p.hand.length === 0)) {
    finishMatch(room);
    return { finished: true, enteredFinal: false, keepTurn: false };
  }

  if (keepTurn && !room.finalRound && room.deck.length > 0) {
    room.phase = "draw";
    return { finished: false, enteredFinal, keepTurn: true };
  }

  // Advance to next seat with cards (or deck available)
  const n = room.players.length;
  for (let step = 1; step <= n; step++) {
    const idx = (room.current + step) % n;
    const candidate = room.players[idx];
    if (candidate.hand.length > 0 || room.deck.length > 0) {
      room.current = idx;
      break;
    }
  }

  room.phase = (!room.finalRound && room.deck.length > 0) ? "draw" : "play";
  return { finished: false, enteredFinal, keepTurn: false };
}

function performDraw(room, player) {
  if (!room.started || room.finished) return { ok: false, error: "Game is not active." };
  if (room.players[room.current]?.id !== player.id) return { ok: false, error: "It is not your turn." };
  if (room.phase !== "draw") return { ok: false, error: "Play a card first." };
  if (room.deck.length <= 0) {
    room.finalRound = true;
    room.phase = "play";
    return { ok: false, error: "Deck is empty — final round." };
  }

  const card = room.deck.pop();
  player.hand.push(card);
  room.phase = "play";
  room.lastMessage = `${player.name} drew a card.`;

  // Send private card only to drawing player; everyone else gets cardBack animation event
  sendRoomState(room);
  broadcastEvent(room, {
    type: "draw",
    matchId: room.matchId,
    playerId: player.id,
    playerName: player.name,
    isBot: !!player.isBot,
    deckCount: room.deck.length
    // Never include the drawn card (or its id, which encodes rank+suit):
    // opponents must not learn what was drawn. The drawer gets it via callback.
  });

  if (player.isBot) return { ok: true, card };
  return { ok: true, card };
}

function performPlay(room, player, { cardId, targetType, targetPlayerId }) {
  if (!room.started || room.finished) return { ok: false, error: "Game is not active." };
  if (room.players[room.current]?.id !== player.id) return { ok: false, error: "It is not your turn." };
  if (room.phase !== "play") return { ok: false, error: "Draw a card from the deck first." };

  const idx = player.hand.findIndex(c => c.id === cardId);
  if (idx < 0) return { ok: false, error: "Card not in hand." };
  const card = player.hand[idx];

  if (!["table", "opponent", "self"].includes(targetType)) return { ok: false, error: "Invalid target." };
  const tType = targetType;
  const scoring = room.scoring;

  if (tType === "opponent") {
    const victim = findPlayerById(room, targetPlayerId);
    if (!victim || victim.id === player.id) return { ok: false, error: "Invalid opponent pile." };
    if (isSameTeam(room, player, victim)) return { ok: false, error: "Cannot Daketi your teammate's pile." };
    if (!victim.captured.length) return { ok: false, error: `${victim.name}'s pile is empty.` };
    const topCard = victim.captured[victim.captured.length - 1];
    if (topCard.rank !== card.rank) return { ok: false, error: "No match on top card." };

    const topGroup = getTopGroup(victim.captured);
    const stolen = victim.captured.splice(victim.captured.length - topGroup.length);
    const safeRemaining = victim.captured.length;

    player.hand.splice(idx, 1);
    player.captured.push(...stolen, card);
    room.lastCapturerId = player.id;

    const gained = sumPoints([...stolen, card], scoring);
    const canKeep = !room.finalRound && room.deck.length > 0;
    const msg = `${player.name} Daketi'd ${stolen.length}× ${card.rank} from ${victim.name}${safeRemaining ? ` (${safeRemaining} safe)` : ""}!`;
    room.lastMessage = msg;
    room.lastMove = { kind: "steal", actorId: player.id, actorName: player.name, victimId: victim.id, victimName: victim.name, card, captured: stolen, safeRemaining, gained, keepTurn: canKeep };
    pushLog(room, { kind: "steal", actorId: player.id, actorName: player.name, victimName: victim.name, card, cards: stolen, safeRemaining, gained, text: `${msg} (+${gained}p)` });

    const adv = advanceTurn(room, true);
    sendRoomState(room);
    broadcastEvent(room, {
      type: "steal",
      matchId: room.matchId,
      actorId: player.id,
      actorName: player.name,
      isBot: !!player.isBot,
      victimId: victim.id,
      victimName: victim.name,
      card,
      stolen,
      safeRemaining,
      gained,
      keepTurn: adv.keepTurn,
      enteredFinal: adv.enteredFinal
    });
    if (!adv.finished) scheduleBotIfNeeded(room, false);
    return { ok: true, kind: "steal" };
  }

  if (tType === "self") {
    if (!player.captured.length) return { ok: false, error: "Your pile is empty." };
    const topCard = player.captured[player.captured.length - 1];
    if (topCard.rank !== card.rank) return { ok: false, error: "No match on your top card." };

    player.hand.splice(idx, 1);
    player.captured.push(card);
    room.lastCapturerId = player.id;

    const gained = cardPoints(card.rank, scoring);
    const canKeep = !room.finalRound && room.deck.length > 0;
    const msg = `${player.name} stacked ${card.rank}${card.suit} onto their pile.`;
    room.lastMessage = msg;
    room.lastMove = { kind: "stack", actorId: player.id, actorName: player.name, card, captured: [], gained, keepTurn: canKeep };
    pushLog(room, { kind: "stack", actorId: player.id, actorName: player.name, card, gained, text: `${msg} (+${gained}p)` });

    const adv = advanceTurn(room, true);
    sendRoomState(room);
    broadcastEvent(room, {
      type: "stack",
      matchId: room.matchId,
      actorId: player.id,
      actorName: player.name,
      isBot: !!player.isBot,
      card,
      gained,
      keepTurn: adv.keepTurn,
      enteredFinal: adv.enteredFinal
    });
    if (!adv.finished) scheduleBotIfNeeded(room, false);
    return { ok: true, kind: "stack" };
  }

  // Table target: capture matching rank cards, else discard face-up to table
  const matches = room.table.filter(c => c.rank === card.rank);
  player.hand.splice(idx, 1);

  if (matches.length) {
    room.table = room.table.filter(c => c.rank !== card.rank);
    player.captured.push(...matches, card);
    room.lastCapturerId = player.id;

    const gained = sumPoints([...matches, card], scoring);
    const canKeep = !room.finalRound && room.deck.length > 0;
    const msg = `${player.name} captured ${matches.length}× ${card.rank} from table.`;
    room.lastMessage = msg;
    room.lastMove = { kind: "capture", actorId: player.id, actorName: player.name, card, captured: matches, gained, keepTurn: canKeep };
    pushLog(room, { kind: "capture", actorId: player.id, actorName: player.name, card, cards: matches, gained, text: `${msg} (+${gained}p)` });

    const adv = advanceTurn(room, true);
    sendRoomState(room);
    broadcastEvent(room, {
      type: "capture",
      matchId: room.matchId,
      actorId: player.id,
      actorName: player.name,
      isBot: !!player.isBot,
      card,
      captured: matches,
      gained,
      keepTurn: adv.keepTurn,
      enteredFinal: adv.enteredFinal
    });
    if (!adv.finished) scheduleBotIfNeeded(room, false);
    return { ok: true, kind: "capture" };
  }

  // Discard face-up to table -> turn ends!
  room.table.push(card);
  const msg = `${player.name} placed ${card.rank}${card.suit} on the table.`;
  room.lastMessage = msg;
  room.lastMove = { kind: "discard", actorId: player.id, actorName: player.name, card, captured: [], gained: 0, keepTurn: false };
  pushLog(room, { kind: "discard", actorId: player.id, actorName: player.name, card, text: msg });

  const adv = advanceTurn(room, false);
  sendRoomState(room);
  broadcastEvent(room, {
    type: "discard",
    matchId: room.matchId,
    actorId: player.id,
    actorName: player.name,
    isBot: !!player.isBot,
    card,
    enteredFinal: adv.enteredFinal
  });
  if (!adv.finished) scheduleBotIfNeeded(room, false);
  return { ok: true, kind: "discard" };
}

/* ---------------- BOT AI ---------------- */
function chooseBotMove(room, bot) {
  const scoring = room.scoring;
  const diff = bot.botDiff || "smart";
  const moves = [];

  for (const card of bot.hand) {
    // Steals
    for (const other of room.players) {
      if (other.id === bot.id || isSameTeam(room, bot, other) || !other.captured.length) continue;
      if (other.captured[other.captured.length - 1].rank === card.rank) {
        const grp = getTopGroup(other.captured);
        const pts = sumPoints([...grp, card], scoring);
        moves.push({ cardId: card.id, targetType: "opponent", targetPlayerId: other.id, kind: "steal", score: pts + 12 + grp.length * 4 });
      }
    }
    // Table captures
    const tMatches = room.table.filter(c => c.rank === card.rank);
    if (tMatches.length) {
      const pts = sumPoints([...tMatches, card], scoring);
      moves.push({ cardId: card.id, targetType: "table", targetPlayerId: null, kind: "capture", score: pts + tMatches.length * 3 });
    }
    // Self-stack
    if (bot.captured.length && bot.captured[bot.captured.length - 1].rank === card.rank) {
      const pts = cardPoints(card.rank, scoring);
      moves.push({ cardId: card.id, targetType: "self", targetPlayerId: bot.id, kind: "stack", score: pts + (diff === "pro" ? 4 : 2) });
    }
    // Discard
    let discardScore = -cardPoints(card.rank, scoring);
    if (diff === "pro") {
      const oppsCanSteal = bot.captured.length > 0 && bot.captured[bot.captured.length - 1].rank === card.rank;
      if (oppsCanSteal) discardScore -= 5;
      // Slightly prefer discarding ranks with lowest points
      discardScore -= sumPoints(room.table.filter(c => c.rank === card.rank), scoring);
    }
    if (!tMatches.length) {
      moves.push({ cardId: card.id, targetType: "table", targetPlayerId: null, kind: "discard", score: discardScore - 20 });
    }
  }

  const positive = moves.filter(m => m.kind !== "discard");
  const discards = moves.filter(m => m.kind === "discard");

  if (diff === "casual") {
    if (positive.length && Math.random() < 0.62) {
      return positive[Math.floor(Math.random() * positive.length)];
    }
    if (!discards.length) return positive[Math.floor(Math.random() * positive.length)] || moves[0];
    return discards[Math.floor(Math.random() * discards.length)] || moves[0];
  }

  if (diff === "smart") {
    if (positive.length) {
      positive.sort((a, b) => b.score - a.score);
      const top = positive.slice(0, Math.min(2, positive.length));
      return top[Math.floor(Math.random() * top.length)];
    }
    discards.sort((a, b) => b.score - a.score);
    return discards[0] || moves[0];
  }

  // Pro
  if (positive.length) {
    positive.sort((a, b) => b.score - a.score);
    return positive[0];
  }
  discards.sort((a, b) => b.score - a.score);
  return discards[0] || moves[0];
}

function scheduleBotIfNeeded(room, isInitial) {
  clearBotTimer(room);
  if (!room.started || room.finished) return;
  const active = room.players[room.current];
  if (!active || !active.isBot) return;

  const timing = SPEED_TIMINGS[room.speed] || SPEED_TIMINGS.normal;
  const matchSnap = room.matchId;

  const stepDelay = isInitial ? timing.dealStart : (room.phase === "draw" ? timing.afterMove : timing.think);

  room.botTimer = setTimeout(() => {
    room.botTimer = null;
    if (!rooms.has(room.code) || room.matchId !== matchSnap || !room.started || room.finished) return;
    const cur = room.players[room.current];
    if (!cur || !cur.isBot) return;

    if (room.phase === "draw" && room.deck.length > 0) {
      performDraw(room, cur);
      room.botTimer = setTimeout(() => {
        room.botTimer = null;
        if (!rooms.has(room.code) || room.matchId !== matchSnap || !room.started || room.finished) return;
        const c2 = room.players[room.current];
        if (!c2 || !c2.isBot || room.phase !== "play") return;
        const move = chooseBotMove(room, c2);
        if (move) performPlay(room, c2, move);
      }, timing.afterDraw);
    } else if (room.phase === "play") {
      const move = chooseBotMove(room, cur);
      if (move) performPlay(room, cur, move);
    }
  }, stepDelay);
}

function validateStartable(room) {
  const n = room.players.length;
  if (n < 2) return "Add a friend or a bot first.";
  if (room.format === "1v1" && n !== 2) return "1v1 mode needs exactly 2 players.";
  if (room.format === "1v1v1" && n !== 3) return "1v1v1 mode needs 3 players (add a bot to fill).";
  if (room.isTeams && n !== 4) return "2v2 mode needs 4 players (you can add bots).";
  return null;
}

/* ---------------- ROOM MANAGEMENT ---------------- */
function removePlayerExplicit(socket, { forceRemove = true } = {}) {
  const roomCode = socket.data.roomCode;
  if (!roomCode) return;
  const room = rooms.get(roomCode);
  socket.leave(roomCode);
  socket.data.roomCode = null;
  if (!room) return;

  const idx = room.players.findIndex(p => p.socketId === socket.id);
  if (idx < 0) return;
  const player = room.players[idx];
  clearDisconnectTimer(player);

  if (forceRemove && room.started && !room.finished) {
    // Check if any other connected human remains
    const remainingHumans = room.players.filter(p => !p.isBot && p.id !== player.id && p.connected);
    if (!remainingHumans.length) {
      clearBotTimer(room);
      rooms.delete(room.code);
      return;
    }
    // Convert departing player to a Smart bot so friends can keep playing seamlessly
    player.isBot = true;
    player.botDiff = "smart";
    player.connected = true;
    player.socketId = null;
    player.name = `${player.name.replace(/ \(Bot\)$/, "")} (Bot)`;
    if (room.hostId === player.id) {
      const newHost = room.players.find(p => !p.isBot);
      if (newHost) room.hostId = newHost.id;
    }
    pushLog(room, { kind: "info", text: `${player.name} took over the seat.` });
    sendRoomState(room);
    io.to(room.code).emit("notice", `${player.name} took over so the match continues.`);
    scheduleBotIfNeeded(room, false);
    return;
  }

  // Lobby or finished match -> remove completely
  room.players.splice(idx, 1);
  const remainingHumans = room.players.filter(p => !p.isBot);
  if (!remainingHumans.length) {
    clearBotTimer(room);
    rooms.delete(room.code);
    return;
  }
  if (room.hostId === player.id) {
    room.hostId = remainingHumans[0].id;
  }
  if (room.current >= room.players.length) room.current = 0;
  recomputeTeams(room);
  sendRoomState(room);
  io.to(room.code).emit("notice", `${player.name} left the room.`);
}

function handleSocketDisconnect(socket) {
  const roomCode = socket.data.roomCode;
  if (!roomCode) return;
  const room = rooms.get(roomCode);
  if (!room) return;

  const player = findPlayerBySocket(room, socket.id);
  if (!player) return;

  // During an active game, hold seat for reconnect grace window
  if (room.started && !room.finished) {
    player.connected = false;
    player.socketId = null;
    clearDisconnectTimer(player);
    sendRoomState(room);
    io.to(room.code).emit("notice", `${player.name} lost connection — waiting to reconnect...`);

    player.disconnectTimer = setTimeout(() => {
      player.disconnectTimer = null;
      if (!rooms.has(room.code) || player.connected) return;
      const otherHumans = room.players.filter(p => !p.isBot && p.id !== player.id && p.connected);
      if (!otherHumans.length) {
        clearBotTimer(room);
        rooms.delete(room.code);
        return;
      }
      player.isBot = true;
      player.botDiff = "smart";
      player.connected = true;
      player.name = `${player.name.replace(/ \(Bot\)$/, "")} (Bot)`;
      if (room.hostId === player.id) room.hostId = otherHumans[0].id;
      pushLog(room, { kind: "info", text: `${player.name} took over (player timed out).` });
      sendRoomState(room);
      io.to(room.code).emit("notice", `${player.name} took over.`);
      scheduleBotIfNeeded(room, false);
    }, RECONNECT_GRACE_MS);
    return;
  }

  // In lobby or after finish, wait a brief 5s grace in case of accidental page refresh
  player.connected = false;
  player.socketId = null;
  clearDisconnectTimer(player);
  sendRoomState(room);
  player.disconnectTimer = setTimeout(() => {
    player.disconnectTimer = null;
    if (!rooms.has(room.code) || player.connected) return;
    const i = room.players.findIndex(p => p.id === player.id);
    if (i < 0) return;
    room.players.splice(i, 1);
    const humans = room.players.filter(p => !p.isBot);
    if (!humans.length) {
      clearBotTimer(room);
      rooms.delete(room.code);
      return;
    }
    if (room.hostId === player.id) room.hostId = humans[0].id;
    recomputeTeams(room);
    sendRoomState(room);
  }, 8000);
}

/* ---------------- SOCKET EVENTS ---------------- */
io.on("connection", socket => {
  socket.on("createRoom", (payload, cb) => {
    try {
      if (socket.data.roomCode) removePlayerExplicit(socket, { forceRemove: true });
      const { name, format, mode, scoring, speed, clientId } = payload || {};
      const fmtKey = normalizeFormat(format, mode);
      const roomCode = makeRoomCode();
      const cid = cleanClientId(clientId);
      const pid = `p-${crypto.randomBytes(4).toString("hex")}`;

      const room = {
        code: roomCode,
        format: fmtKey,
        isTeams: FORMAT_CONFIG[fmtKey].isTeams,
        scoring: scoring === "daketi" ? "daketi" : "standard",
        speed: SPEED_TIMINGS[speed] ? speed : "normal",
        hostId: pid,
        players: [{
          id: pid,
          clientId: cid,
          socketId: socket.id,
          name: cleanName(name, "Player 1"),
          isBot: false,
          connected: true,
          hand: [],
          captured: [],
          team: 0,
          seat: 0,
          disconnectTimer: null
        }],
        deck: [],
        table: [],
        current: 0,
        phase: "lobby",
        started: false,
        finished: false,
        finalRound: false,
        lastCapturerId: null,
        lastMessage: "Waiting for players...",
        lastMove: null,
        log: [],
        matchId: 0,
        botTimer: null,
        createdAt: Date.now()
      };

      rooms.set(roomCode, room);
      socket.join(roomCode);
      socket.data.roomCode = roomCode;
      socket.data.playerId = pid;
      socket.data.lastReaction = 0;

      cb?.({ ok: true, code: roomCode, playerId: pid });
      sendRoomState(room);
    } catch (_err) {
      cb?.({ ok: false, error: "Could not create room." });
    }
  });

  socket.on("joinRoom", (payload, cb) => {
    try {
      const now = Date.now();
      socket.data.joinAttempts = (socket.data.joinAttempts || []).filter(t => now - t < 60_000);
      if (socket.data.joinAttempts.length >= 12) {
        return cb?.({ ok: false, error: "Too many join attempts. Wait a minute and try again." });
      }
      socket.data.joinAttempts.push(now);
      const { name, code: rawCode, clientId } = payload || {};
      const codeUpper = String(rawCode || "").trim().toUpperCase();
      const room = rooms.get(codeUpper);
      if (!room) return cb?.({ ok: false, error: "Room not found. Check the code." });

      const cid = cleanClientId(clientId);
      // Check if this is a reconnect of an existing human seat
      const existing = room.players.find(p => !p.isBot && p.clientId === cid);
      if (existing) {
        if (socket.data.roomCode && socket.data.roomCode !== room.code) {
          removePlayerExplicit(socket, { forceRemove: true });
        }
        clearDisconnectTimer(existing);
        existing.socketId = socket.id;
        existing.connected = true;
        if (name) existing.name = cleanName(name, existing.name);
        socket.join(room.code);
        socket.data.roomCode = room.code;
        socket.data.playerId = existing.id;
        cb?.({ ok: true, code: room.code, playerId: existing.id, reconnected: true });
        sendRoomState(room);
        io.to(room.code).emit("notice", `${existing.name} reconnected.`);
        return;
      }

      if (room.started && !room.finished) return cb?.({ ok: false, error: "This game has already started." });
      const fmt = getFormatInfo(room);
      if (room.players.length >= fmt.maxPlayers) {
        return cb?.({ ok: false, error: `Room is full (${fmt.maxPlayers}/${fmt.maxPlayers}).` });
      }

      if (socket.data.roomCode) removePlayerExplicit(socket, { forceRemove: true });

      const pid = `p-${crypto.randomBytes(4).toString("hex")}`;
      room.players.push({
        id: pid,
        clientId: cid,
        socketId: socket.id,
        name: cleanName(name, `Player ${room.players.length + 1}`),
        isBot: false,
        connected: true,
        hand: [],
        captured: [],
        team: 0,
        seat: room.players.length,
        disconnectTimer: null
      });
      recomputeTeams(room);
      socket.join(room.code);
      socket.data.roomCode = room.code;
      socket.data.playerId = pid;
      socket.data.lastReaction = 0;

      cb?.({ ok: true, code: room.code, playerId: pid });
      sendRoomState(room);
    } catch (_err) {
      cb?.({ ok: false, error: "Could not join room." });
    }
  });

  socket.on("reconnectRoom", (payload, cb) => {
    const { code: rawCode, clientId } = payload || {};
    const room = rooms.get(String(rawCode || "").trim().toUpperCase());
    if (!room) return cb?.({ ok: false, error: "Room expired." });
    const existing = room.players.find(p => !p.isBot && p.clientId === String(clientId || ""));
    if (!existing) return cb?.({ ok: false, error: "Seat not found." });
    if (socket.data.roomCode && socket.data.roomCode !== room.code) {
      removePlayerExplicit(socket, { forceRemove: true });
    }

    clearDisconnectTimer(existing);
    existing.socketId = socket.id;
    existing.connected = true;
    socket.join(room.code);
    socket.data.roomCode = room.code;
    socket.data.playerId = existing.id;
    cb?.({ ok: true, code: room.code, playerId: existing.id });
    sendRoomState(room);
  });

  socket.on("updateRoomSettings", (payload, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb?.({ ok: false, error: "Join a room first." });
    const player = findPlayerBySocket(room, socket.id);
    if (!player || player.id !== room.hostId) return cb?.({ ok: false, error: "Only host can change settings." });
    if (room.started && !room.finished) return cb?.({ ok: false, error: "Cannot change settings mid-game." });

    const { format, scoring, speed } = payload || {};
    if (format && FORMAT_CONFIG[format]) {
      const nextMax = FORMAT_CONFIG[format].maxPlayers;
      if (room.players.length > nextMax) {
        return cb?.({ ok: false, error: `Remove extra players/bots before switching to ${format}.` });
      }
      room.format = format;
      room.isTeams = FORMAT_CONFIG[format].isTeams;
      recomputeTeams(room);
    }
    if (scoring === "standard" || scoring === "daketi") room.scoring = scoring;
    if (speed && SPEED_TIMINGS[speed]) room.speed = speed;
    sendRoomState(room);
    cb?.({ ok: true });
  });

  socket.on("addBot", (payload, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb?.({ ok: false, error: "Join a room first." });
    const player = findPlayerBySocket(room, socket.id);
    if (!player || player.id !== room.hostId) return cb?.({ ok: false, error: "Only host can add bots." });
    if (room.started && !room.finished) return cb?.({ ok: false, error: "Game already started." });

    const fmt = getFormatInfo(room);
    if (room.players.length >= fmt.maxPlayers) return cb?.({ ok: false, error: "All seats are filled." });

    const diff = ["casual", "smart", "pro"].includes(payload?.difficulty) ? payload.difficulty : "smart";
    room.players.push({
      id: `bot-${crypto.randomBytes(3).toString("hex")}`,
      clientId: null,
      socketId: null,
      name: pickBotName(room),
      isBot: true,
      botDiff: diff,
      connected: true,
      hand: [],
      captured: [],
      team: 0,
      seat: room.players.length,
      disconnectTimer: null
    });
    recomputeTeams(room);
    sendRoomState(room);
    cb?.({ ok: true });
  });

  socket.on("removeBot", (payload, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb?.({ ok: false, error: "Join a room first." });
    const player = findPlayerBySocket(room, socket.id);
    if (!player || player.id !== room.hostId) return cb?.({ ok: false, error: "Only host can remove bots." });
    if (room.started && !room.finished) return cb?.({ ok: false, error: "Game already started." });

    const idx = room.players.findIndex(p => p.id === payload?.botId && p.isBot);
    if (idx < 0) return cb?.({ ok: false, error: "Bot not found." });
    room.players.splice(idx, 1);
    recomputeTeams(room);
    sendRoomState(room);
    cb?.({ ok: true });
  });

  socket.on("swapSeat", (payload, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb?.({ ok: false, error: "Join a room first." });
    const player = findPlayerBySocket(room, socket.id);
    if (!player || player.id !== room.hostId) return cb?.({ ok: false, error: "Only host can swap seats." });
    if (room.started && !room.finished) return cb?.({ ok: false, error: "Cannot swap mid-game." });
    const a = Number(payload?.a);
    const b = Number(payload?.b);
    if (!Number.isInteger(a) || !Number.isInteger(b) || a < 0 || b < 0 || a >= room.players.length || b >= room.players.length || a === b) {
      return cb?.({ ok: false, error: "Invalid seats." });
    }
    const tmp = room.players[a];
    room.players[a] = room.players[b];
    room.players[b] = tmp;
    recomputeTeams(room);
    sendRoomState(room);
    cb?.({ ok: true });
  });

  socket.on("startGame", cb => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb?.({ ok: false, error: "Join a room first." });
    const player = findPlayerBySocket(room, socket.id);
    if (!player || player.id !== room.hostId) return cb?.({ ok: false, error: "Only the room host can start." });
    if (room.started && !room.finished) return cb?.({ ok: false, error: "Game already in progress." });
    const startError = validateStartable(room);
    if (startError) return cb?.({ ok: false, error: startError });
    startMatch(room);
    cb?.({ ok: true });
  });

  socket.on("rematch", cb => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb?.({ ok: false, error: "Room not found." });
    const player = findPlayerBySocket(room, socket.id);
    if (!player || player.id !== room.hostId) return cb?.({ ok: false, error: "Only host can start rematch." });
    if (!room.finished) return cb?.({ ok: false, error: "Finish the current match first." });
    const startError = validateStartable(room);
    if (startError) return cb?.({ ok: false, error: startError });
    startMatch(room);
    cb?.({ ok: true });
  });

  socket.on("drawCard", cb => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb?.({ ok: false, error: "Join a room first." });
    const player = findPlayerBySocket(room, socket.id);
    if (!player) return cb?.({ ok: false, error: "Player not in room." });
    const res = performDraw(room, player);
    cb?.(res.ok ? { ok: true, card: res.card } : res);
  });

  socket.on("playCard", (payload, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb?.({ ok: false, error: "Join a room first." });
    const player = findPlayerBySocket(room, socket.id);
    if (!player) return cb?.({ ok: false, error: "Player not in room." });
    const res = performPlay(room, player, payload || {});
    cb?.(res);
  });

  socket.on("sendReaction", (payload, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb?.({ ok: false });
    const player = findPlayerBySocket(room, socket.id);
    if (!player) return cb?.({ ok: false });
    const emoji = String(payload?.emoji || "");
    if (!ALLOWED_REACTIONS.has(emoji)) return cb?.({ ok: false });
    const now = Date.now();
    if (now - (socket.data.lastReaction || 0) < 900) return cb?.({ ok: false });
    socket.data.lastReaction = now;
    io.to(room.code).emit("reaction", { playerId: player.id, playerName: player.name, emoji });
    cb?.({ ok: true });
  });

  socket.on("leaveRoom", cb => {
    removePlayerExplicit(socket, { forceRemove: true });
    cb?.({ ok: true });
  });

  socket.on("disconnect", () => handleSocketDisconnect(socket));
});

// Cleanup stale unused rooms every 30 minutes
setInterval(() => {
  const cutoff = Date.now() - 1000 * 60 * 60 * 6;
  for (const [code, room] of rooms.entries()) {
    const anyOnline = room.players.some(p => !p.isBot && p.connected);
    if (!anyOnline && room.createdAt < cutoff) {
      clearBotTimer(room);
      rooms.delete(code);
    }
  }
}, 1000 * 60 * 30).unref();

if (require.main === module) {
  server.listen(PORT, () => {
    console.log(`Cassino Club v2.0 running on port ${PORT}`);
  });
}

module.exports = {
  app, server, io, rooms,
  _test: {
    cardPoints, sumPoints, getTopGroup, makeDeck, chooseBotMove,
    performDraw, performPlay, startMatch, finishMatch, advanceTurn,
    clearBotTimer, roomPublicState, validateStartable
  }
};
