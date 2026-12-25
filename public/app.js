const socket = io();
const $ = id => document.getElementById(id);
let roomState = null, roomCode = null;
const show = (id, yes=true) => $(id).classList.toggle("hidden", !yes);
function err(id, msg=""){ $(id).textContent = msg; }
function name(){ return $("name").value.trim() || "Player"; }
$("create").onclick = () => {
  err("lobbyError");
  socket.emit("createRoom",{name:name(),mode:$("mode").value},res=>{
    if(!res.ok) return err("lobbyError",res.error);
    roomCode=res.code; enterRoom();
  });
};
$("join").onclick = () => {
  err("lobbyError");
  socket.emit("joinRoom",{name:name(),code:$("roomCode").value.trim().toUpperCase()},res=>{
    if(!res.ok) return err("lobbyError",res.error);
    roomCode=res.code; enterRoom();
  });
};
function enterRoom(){ show("lobby",false); show("room",true); $("roomTitle").textContent=roomCode; }
$("copy").onclick = async () => {
  try { await navigator.clipboard.writeText(roomCode); $("copy").textContent="Copied!"; setTimeout(()=>$("copy").textContent="Copy code",1300); }
  catch { $("copy").textContent=roomCode; }
};
$("start").onclick = () => { err("roomError"); socket.emit("startGame",res=>{if(!res?.ok)err("roomError",res?.error||"Could not start.");}); };
$("leave").onclick = () => location.reload();
function cardEl(card, clickable=false, disabled=false){
  const div=document.createElement("button"); div.className="card"+(["♥","♦"].includes(card.suit)?" red":"");
  div.disabled=disabled; div.innerHTML=`<span class="rank">${card.rank}</span><span class="suit">${card.suit}</span>`;
  if(clickable) div.onclick=()=>socket.emit("playCard",{cardId:card.id},res=>{if(!res?.ok) $("gameMessage").textContent=res?.error||"Move failed.";});
  return div;
}
socket.on("state",s=>{
  roomState=s; roomCode=s.code; $("roomTitle").textContent=s.code;
  $("playerCount").textContent=`${s.players.length}/4 players`;
  $("players").innerHTML="";
  s.players.forEach((p,i)=>{
    const d=document.createElement("div");d.className="player"+(s.started&&i===s.current?" active":"");
    d.innerHTML=`<strong>${escapeHtml(p.name)} ${p.id===s.hostId?"★":""}</strong><small>${s.started?`${p.handCount} cards left · ${p.score} points`:"Ready to play"}</small>`;
    $("players").appendChild(d);
  });
  $("waiting").textContent=s.started?"Game in progress":(s.players.length<4?"Share the room code with friends.":"Room is full.");
  $("start").disabled=s.started || s.players.length<2 || s.players[0].id!==s.hostId;
  $("start").textContent=s.started?"Game started":(s.mode==="teams"?"Start 2 vs 2 game":"Start game");
  show("board",s.started);
  if(!s.started)return;
  const current=s.players[s.current];
  $("turn").textContent=current?.id===socket.id?"YOUR TURN":`${current?.name||"Player"}'s turn`;
  $("deckCount").textContent=`${s.deckCount} cards in deck`;
  $("tableCards").innerHTML="";s.table.forEach(c=>$("tableCards").appendChild(cardEl(c)));
  $("hand").innerHTML="";(s.myHand||[]).forEach(c=>$("hand").appendChild(cardEl(c,true,current?.id!==socket.id)));
  $("gameMessage").textContent=s.lastMessage||"Match a card by rank. Suit does not matter.";
  $("scores").innerHTML="";
  s.players.forEach(p=>{
    const line=document.createElement("div");line.className="scoreline";
    line.innerHTML=`<span>${escapeHtml(p.name)}${s.mode==="teams"?(p.team===0?" · Team A":" · Team B"):""}</span><b>${p.score} pts</b>`;
    $("scores").appendChild(line);
  });
  if(s.finished)$("gameMessage").textContent="Game finished! Final scores are shown above.";
});
socket.on("notice",m=>$("gameMessage").textContent=m);
function escapeHtml(s){return String(s).replace(/[&<>"']/g,c=>({"&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;"}[c]));}
