const express = require("express");
const http = require("http");
const { Server } = require("socket.io");
const crypto = require("crypto");

const app = express();
const server = http.createServer(app);
const io = new Server(server);
const PORT = process.env.PORT || 3000;
app.use(express.static("public"));

const rooms = new Map();
const suits = ["♠", "♥", "♦", "♣"];
const ranks = ["A","2","3","4","5","6","7","8","9","10","J","Q","K"];
const points = r => ["J","Q","K","A"].includes(r) ? 10 : 5;
const code = () => crypto.randomBytes(3).toString("hex").toUpperCase();

function deck52() {
  const d = [];
  for (const s of suits) for (const r of ranks) d.push({ id: `${r}${s}-${crypto.randomBytes(3).toString("hex")}`, rank:r, suit:s });
  return d.sort(() => Math.random() - 0.5);
}
function publicState(room) {
  return {
    code: room.code, hostId: room.hostId, started: room.started,
    mode: room.mode, players: room.players.map(p => ({
      id:p.id, name:p.name, handCount:p.hand.length, score:p.captured.reduce((n,c)=>n+points(c.rank),0),
      capturedCount:p.captured.length, team:p.team
    })),
    table: room.table, current: room.current, deckCount: room.deck.length,
    round: room.round, lastMessage: room.lastMessage
  };
}
function sendRoom(room) {
  for (const p of room.players) {
    const view = publicState(room);
    view.myHand = p.hand;
    view.myCaptured = p.captured;
    io.to(p.id).emit("state", view);
  }
}
function deal(room) {
  for (let n=0;n<4;n++) for (const p of room.players) if (room.deck.length) p.hand.push(room.deck.pop());
  if (room.table.length === 0 && room.round === 1) {
    for (let n=0;n<4;n++) if (room.deck.length) room.table.push(room.deck.pop());
  }
}
function nextPlayer(room) {
  if (room.players.every(p => p.hand.length === 0) && room.deck.length) {
    deal(room);
    room.lastMessage = "New cards dealt.";
  }
  room.current = (room.current + 1) % room.players.length;
  let tries = 0;
  while (room.players[room.current].hand.length === 0 && tries++ < room.players.length) {
    if (room.players.every(p => p.hand.length === 0) && !room.deck.length) break;
    room.current = (room.current + 1) % room.players.length;
  }
  if (room.players.every(p => p.hand.length === 0) && !room.deck.length) {
    const leftover = room.table.splice(0);
    const last = room.players[(room.current - 1 + room.players.length) % room.players.length];
    last.captured.push(...leftover);
    room.finished = true;
    room.lastMessage = "Game finished!";
  }
}
function startGame(room) {
  room.deck = deck52();
  room.table = [];
  room.players.forEach(p => { p.hand=[]; p.captured=[]; });
  room.current = 0; room.round = 1; room.started = true; room.finished = false;
  deal(room);
  room.lastMessage = "Game started. Match the rank; suits do not matter.";
}
function leaveRoom(socket) {
  const room = rooms.get(socket.data.roomCode);
  if (!room) return;
  room.players = room.players.filter(p => p.id !== socket.id);
  socket.leave(room.code);
  if (!room.players.length) rooms.delete(room.code);
  else {
    if (room.hostId === socket.id) room.hostId = room.players[0].id;
    if (room.current >= room.players.length) room.current = 0;
    sendRoom(room);
    io.to(room.code).emit("notice", "A player left the room.");
  }
  socket.data.roomCode = null;
}
io.on("connection", socket => {
  socket.on("createRoom", ({name, mode}, cb) => {
    const roomCode = code();
    const room = {code:roomCode, hostId:socket.id, players:[], mode: mode === "teams" ? "teams" : "solo",
      deck:[], table:[], current:0, round:1, started:false, finished:false, lastMessage:"Waiting for players."};
    rooms.set(roomCode, room);
    room.players.push({id:socket.id, name:String(name||"Player 1").slice(0,18), hand:[], captured:[], team:0});
    socket.join(roomCode); socket.data.roomCode=roomCode;
    cb({ok:true, code:roomCode}); sendRoom(room);
  });
  socket.on("joinRoom", ({name, code:roomCode}, cb) => {
    const room = rooms.get(String(roomCode||"").toUpperCase());
    if (!room) return cb({ok:false, error:"Room not found. Check the code."});
    if (room.started) return cb({ok:false, error:"This game has already started."});
    if (room.players.length >= 4) return cb({ok:false, error:"This room is full."});
    if (socket.data.roomCode) leaveRoom(socket);
    const idx = room.players.length;
    room.players.push({id:socket.id, name:String(name||`Player ${idx+1}`).slice(0,18), hand:[], captured:[], team:idx%2});
    socket.join(room.code); socket.data.roomCode=room.code;
    cb({ok:true, code:room.code}); sendRoom(room);
  });
  socket.on("startGame", cb => {
    const room = rooms.get(socket.data.roomCode);
    if (!room) return cb?.({ok:false,error:"Join a room first."});
    if (room.hostId !== socket.id) return cb?.({ok:false,error:"Only the room host can start."});
    if (room.players.length < 2) return cb?.({ok:false,error:"At least 2 players are needed."});
    if (room.mode === "teams" && room.players.length !== 4) return cb?.({ok:false,error:"Team mode needs exactly 4 players."});
    startGame(room); sendRoom(room); cb?.({ok:true});
  });
  socket.on("playCard", ({cardId}, cb) => {
    const room = rooms.get(socket.data.roomCode);
    if (!room || !room.started || room.finished) return cb?.({ok:false,error:"Game is not active."});
    const player = room.players.find(p=>p.id===socket.id);
    if (!player || room.players[room.current].id !== socket.id) return cb?.({ok:false,error:"It's not your turn."});
    const idx = player.hand.findIndex(c=>c.id===cardId);
    if (idx < 0) return cb?.({ok:false,error:"That card is not in your hand."});
    const [card] = player.hand.splice(idx,1);
    const matches = room.table.filter(c=>c.rank===card.rank);
    if (matches.length) {
      player.captured.push(card, ...matches);
      room.table = room.table.filter(c=>c.rank!==card.rank);
      room.lastMessage = `${player.name} captured ${matches.length + 1} card(s) with ${card.rank}.`;
    } else {
      room.table.push(card);
      room.lastMessage = `${player.name} placed ${card.rank}. No matching card on the table.`;
    }
    nextPlayer(room);
    sendRoom(room); cb?.({ok:true});
  });
  socket.on("disconnect", () => leaveRoom(socket));
});

server.listen(PORT, () => console.log(`Cassino Club running on ${PORT}`));