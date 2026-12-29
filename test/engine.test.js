"use strict";
/* Daketi engine tests — run with `npm test` (Node's built-in runner).
   These lock in the documented rules: draw-then-play, capture/steal/
   self-stack keep the turn, top-group-only Daketi steal, protected
   cards underneath, teammate protection, final round with no extra
   turns, leftovers to the last capturer, and full-game card/point
   conservation across every format and scoring system. */
const test = require("node:test");
const assert = require("node:assert/strict");
const { _test } = require("../server.js");
const {
  cardPoints, sumPoints, getTopGroup, makeDeck, chooseBotMove,
  performDraw, performPlay, startMatch, clearBotTimer, roomPublicState, validateStartable
} = _test;

let seq = 0;
const C = (rank, suit = "♠") => ({ id: `${rank}${suit}-t${seq++}`, rank, suit });

function makeRoom({ format = "1v1", scoring = "standard", players = 2, bots = false } = {}) {
  const room = {
    code: "TEST01", format, scoring, speed: "fast",
    isTeams: format === "2v2",
    hostId: "p0", started: false, finished: false, phase: "lobby",
    current: 0, deck: [], table: [], log: [], matchId: 0,
    finalRound: false, lastCapturerId: null, lastMessage: "", lastMove: null,
    botTimer: null, busyBot: false,
    players: Array.from({ length: players }, (_, i) => ({
      id: `p${i}`, name: `P${i}`, isBot: bots, botDiff: "smart",
      connected: true, socketId: null, hand: [], captured: [], seat: i, team: i
    }))
  };
  return room;
}

/* Put a room into a controlled mid-game state. */
function setup(room, { deck = [C("3"), C("4"), C("5"), C("6")], table = [], hands, piles } = {}) {
  room.started = true; room.finished = false; room.finalRound = false;
  room.current = 0; room.phase = "play";
  room.deck = deck; room.table = table;
  room.players.forEach((p, i) => {
    p.hand = hands?.[i] || [];
    p.captured = piles?.[i] || [];
    p.team = room.isTeams ? i % 2 : i;
  });
  return room;
}

test("scoring: standard 5/10 and Daketi bonus", () => {
  assert.equal(cardPoints("A", "standard"), 10);
  assert.equal(cardPoints("K", "standard"), 10);
  assert.equal(cardPoints("10", "standard"), 5);
  assert.equal(cardPoints("2", "standard"), 5);
  assert.equal(cardPoints("A", "daketi"), 20);
  assert.equal(cardPoints("10", "daketi"), 10);
  assert.equal(cardPoints("Q", "daketi"), 10);
  assert.equal(cardPoints("9", "daketi"), 5);
  // Whole-deck totals: standard 4*(4*10 + 9*5)=340, daketi 4*(20+4*10+8*5)=400
  assert.equal(sumPoints(makeDeck(), "standard"), 340);
  assert.equal(sumPoints(makeDeck(), "daketi"), 400);
});

test("deck is 52 unique cards", () => {
  const deck = makeDeck();
  assert.equal(deck.length, 52);
  assert.equal(new Set(deck.map(c => c.rank + c.suit)).size, 52);
});

test("top group is only the contiguous matching rank on top", () => {
  const pile = [C("7"), C("7", "♥"), C("K"), C("K", "♥"), C("K", "♦")];
  assert.deepEqual(getTopGroup(pile).map(c => c.rank), ["K", "K", "K"]);
  assert.deepEqual(getTopGroup([]), []);
});

test("table capture collects all matching ranks and keeps the turn", () => {
  const play = C("9");
  const room = setup(makeRoom(), {
    table: [C("9", "♥"), C("2"), C("9", "♦")],
    hands: [[play, C("3")], [C("4")]]
  });
  const res = performPlay(room, room.players[0], { cardId: play.id, targetType: "table" });
  assert.equal(res.kind, "capture");
  assert.equal(room.players[0].captured.length, 3);
  assert.deepEqual(room.table.map(c => c.rank), ["2"]);
  assert.equal(room.current, 0, "capture keeps turn");
  assert.equal(room.phase, "draw");
  assert.equal(room.lastCapturerId, "p0");
});

test("discard to table ends the turn", () => {
  const play = C("9");
  const room = setup(makeRoom(), { table: [C("2")], hands: [[play], [C("4")]] });
  const res = performPlay(room, room.players[0], { cardId: play.id, targetType: "table" });
  assert.equal(res.kind, "discard");
  assert.equal(room.current, 1);
  assert.equal(room.table.length, 2);
});

test("Daketi steal takes only the exposed top group; underneath stays safe", () => {
  const play = C("K");
  const room = setup(makeRoom(), {
    hands: [[play, C("3")], [C("4")]],
    piles: [[], [C("7"), C("7", "♥"), C("K", "♥"), C("K", "♦")]]
  });
  const res = performPlay(room, room.players[0],
    { cardId: play.id, targetType: "opponent", targetPlayerId: "p1" });
  assert.equal(res.kind, "steal");
  assert.deepEqual(room.players[1].captured.map(c => c.rank), ["7", "7"], "protected cards remain");
  assert.equal(room.players[0].captured.length, 3, "2 stolen + played card");
  assert.equal(room.current, 0, "steal keeps turn");
});

test("steal with non-matching rank is rejected and changes nothing", () => {
  const play = C("Q");
  const room = setup(makeRoom(), {
    hands: [[play], [C("4")]],
    piles: [[], [C("K", "♥")]]
  });
  const res = performPlay(room, room.players[0],
    { cardId: play.id, targetType: "opponent", targetPlayerId: "p1" });
  assert.equal(res.ok, false);
  assert.equal(room.players[0].hand.length, 1);
  assert.equal(room.players[1].captured.length, 1);
});

test("self-stack grows the top group and keeps the turn", () => {
  const play = C("8");
  const room = setup(makeRoom(), {
    hands: [[play, C("3")], [C("4")]],
    piles: [[C("2"), C("8", "♥")], []]
  });
  const res = performPlay(room, room.players[0], { cardId: play.id, targetType: "self" });
  assert.equal(res.kind, "stack");
  assert.equal(getTopGroup(room.players[0].captured).length, 2);
  assert.equal(room.current, 0);
});

test("2v2: teammate pile cannot be stolen", () => {
  const play = C("K");
  const room = setup(makeRoom({ format: "2v2", players: 4 }), {
    hands: [[play], [C("4")], [C("5")], [C("6")]],
    piles: [[], [], [C("K", "♥")], []]
  });
  const res = performPlay(room, room.players[0],
    { cardId: play.id, targetType: "opponent", targetPlayerId: "p2" });
  assert.equal(res.ok, false);
  assert.match(res.error, /teammate/);
});

test("invalid target type is rejected, not treated as table", () => {
  const play = C("9");
  const room = setup(makeRoom(), { table: [C("9", "♥")], hands: [[play], [C("4")]] });
  const res = performPlay(room, room.players[0], { cardId: play.id, targetType: "bogus" });
  assert.equal(res.ok, false);
  assert.equal(room.players[0].hand.length, 1);
  assert.equal(room.table.length, 1);
});

test("draw phase: only current player, exactly one card, then must play", () => {
  const room = setup(makeRoom(), { hands: [[C("3")], [C("4")]] });
  room.phase = "draw";
  assert.equal(performDraw(room, room.players[1]).ok, false, "not your turn");
  const before = room.deck.length;
  const res = performDraw(room, room.players[0]);
  assert.equal(res.ok, true);
  assert.equal(room.deck.length, before - 1);
  assert.equal(room.players[0].hand.length, 2);
  assert.equal(room.phase, "play");
  assert.equal(performDraw(room, room.players[0]).ok, false, "no second draw");
});

test("final round: capture does NOT keep the turn once deck is empty", () => {
  const play = C("9");
  const room = setup(makeRoom(), {
    deck: [],
    table: [C("9", "♥")],
    hands: [[play, C("3")], [C("4"), C("5")]]
  });
  room.finalRound = true;
  const res = performPlay(room, room.players[0], { cardId: play.id, targetType: "table" });
  assert.equal(res.kind, "capture");
  assert.equal(room.current, 1, "turn passes in final round");
  assert.equal(room.phase, "play");
});

test("leftovers go to the last capturer when hands run out", () => {
  const play = C("9");
  const room = setup(makeRoom(), {
    deck: [],
    table: [C("9", "♥"), C("2"), C("A")],
    hands: [[play], []]
  });
  room.finalRound = true;
  room.lastCapturerId = "p1"; // someone else captured last before this
  performPlay(room, room.players[0], { cardId: play.id, targetType: "table" });
  assert.equal(room.finished, true);
  // p0 captured the 9s (becoming last capturer), so leftovers 2+A sweep to p0
  assert.equal(room.table.length, 0);
  assert.deepEqual(room.players[0].captured.map(c => c.rank).sort(), ["2", "9", "9", "A"]);
});

test("public state never exposes other players' hands", () => {
  const room = setup(makeRoom(), { hands: [[C("A")], [C("K")]] });
  const view = roomPublicState(room, "p0");
  assert.equal(view.myHand.length, 1);
  assert.equal(view.players[1].handCount, 1);
  assert.equal(view.players[1].hand, undefined);
});

test("bot never picks a 'discard' that would actually capture", () => {
  // Every bot card matches the table: the only legal table plays capture.
  for (const diff of ["casual", "smart", "pro"]) {
    const room = setup(makeRoom({ bots: true }), {
      table: [C("9", "♥"), C("Q", "♥")],
      hands: [[C("9"), C("Q")], [C("4")]]
    });
    room.players[0].botDiff = diff;
    for (let i = 0; i < 40; i++) {
      const move = chooseBotMove(room, room.players[0]);
      const card = room.players[0].hand.find(c => c.id === move.cardId);
      if (move.targetType === "table") {
        assert.ok(room.table.some(c => c.rank === card.rank),
          `${diff}: table move must be an honest capture`);
        assert.equal(move.kind, "capture");
      }
    }
  }
});

test("full bot-vs-bot games finish with 52 cards and all points accounted for", () => {
  const formats = [
    { format: "1v1", players: 2 },
    { format: "1v1v1", players: 3 },
    { format: "2v2", players: 4 },
    { format: "1v1v1v1", players: 4 }
  ];
  for (const scoring of ["standard", "daketi"]) {
    for (const f of formats) {
      for (const diff of ["casual", "smart", "pro"]) {
        const room = makeRoom({ ...f, scoring, bots: true });
        room.players.forEach(p => { p.botDiff = diff; });
        startMatch(room);
        clearBotTimer(room);
        let guard = 0;
        while (!room.finished && guard++ < 5000) {
          const cur = room.players[room.current];
          if (room.phase === "draw") {
            const r = performDraw(room, cur);
            assert.equal(r.ok, true, `${f.format}/${scoring}/${diff} draw`);
          } else {
            const move = chooseBotMove(room, cur);
            assert.ok(move, "bot must always have a move");
            const r = performPlay(room, cur, move);
            assert.equal(r.ok, true,
              `${f.format}/${scoring}/${diff} play ${JSON.stringify(move)} -> ${r.error}`);
          }
          clearBotTimer(room);
          const total = room.deck.length + room.table.length +
            room.players.reduce((n, p) => n + p.hand.length + p.captured.length, 0);
          assert.equal(total, 52, "card conservation during game");
        }
        assert.equal(room.finished, true, `${f.format}/${scoring}/${diff} must finish`);
        const captured = room.players.flatMap(p => p.captured);
        assert.equal(captured.length, 52);
        assert.equal(new Set(captured.map(c => c.rank + c.suit)).size, 52);
        assert.equal(sumPoints(captured, scoring), scoring === "daketi" ? 400 : 340);
      }
    }
  }
});

test("start/rematch validation is identical for every format", () => {
  const room = (format, players) => ({ format, isTeams: format === "2v2", players: Array(players) });
  assert.match(validateStartable(room("1v1", 1)), /friend or a bot/);
  assert.equal(validateStartable(room("1v1", 2)), null);
  assert.match(validateStartable(room("1v1v1", 2)), /needs 3/);
  assert.equal(validateStartable(room("1v1v1", 3)), null);
  assert.match(validateStartable(room("2v2", 3)), /needs 4/);
  assert.equal(validateStartable(room("2v2", 4)), null);
  assert.equal(validateStartable(room("1v1v1v1", 2)), null);
  assert.equal(validateStartable(room("1v1v1v1", 4)), null);
});
