/* =====================================================================
   Cassino Club — Daketi Edition v2.0 (Client)
   Supports:
     1) Live Socket.IO Multiplayer (Private Rooms on Render / localhost)
     2) Instant Local Play vs Bots (zero latency, offline capable)
     3) Offline Standalone Preview Simulator (when STANDALONE_PREVIEW=true)
   ===================================================================== */
(function () {
  "use strict";

  const IS_STANDALONE = Boolean(window.STANDALONE_PREVIEW) || (typeof window.io !== "function");

  /* ---------------- CONSTANTS ---------------- */
  const SUITS = ["♠", "♥", "♦", "♣"];
  const RANKS = ["A", "2", "3", "4", "5", "6", "7", "8", "9", "10", "J", "Q", "K"];
  const RANK_ORDER = { A: 14, K: 13, Q: 12, J: 11, "10": 10, "9": 9, "8": 8, "7": 7, "6": 6, "5": 5, "4": 4, "3": 3, "2": 2 };
  const FORMAT_META = {
    "1v1": { max: 2, isTeams: false, label: "1v1" },
    "1v1v1": { max: 3, isTeams: false, label: "1v1v1" },
    "2v2": { max: 4, isTeams: true, label: "2v2" },
    "1v1v1v1": { max: 4, isTeams: false, label: "1v1v1v1" }
  };
  const BOT_NAMES = ["Zara", "Hamza", "Bilal", "Ayesha", "Omar", "Sana", "Tariq", "Hina"];

  const SPEED_CONFIG = {
    slow: {
      botThink: 540, drawFlight: 400, revealHold: 580,
      captureFlight: 360, stealFlight: 400, discardFlight: 300,
      stepGap: 170, dealStagger: 48, shuffleMs: 920, dealFlight: 380
    },
    normal: {
      botThink: 310, drawFlight: 270, revealHold: 360,
      captureFlight: 235, stealFlight: 255, discardFlight: 195,
      stepGap: 105, dealStagger: 30, shuffleMs: 620, dealFlight: 290
    },
    fast: {
      botThink: 175, drawFlight: 175, revealHold: 210,
      captureFlight: 155, stealFlight: 170, discardFlight: 135,
      stepGap: 55, dealStagger: 18, shuffleMs: 400, dealFlight: 210
    }
  };

  /* ---------------- SAFE BROWSER HELPERS ---------------- */
  const $ = id => document.getElementById(id);
  const on = (id, ev, fn) => { const el = $(id); if (el) el.addEventListener(ev, fn); };

  // Older Android WebViews may lack CSS.escape; renderGame depends on it.
  try {
    if (typeof window.CSS === "undefined") window.CSS = {};
    if (typeof window.CSS.escape !== "function") {
      window.CSS.escape = value => String(value).replace(/[^a-zA-Z0-9_-]/g, ch => "\\" + ch);
    }
  } catch (_e) {}

  // Measure the *visible* height and expose it as --app-h. File-viewer
  // WebViews can report a layout viewport taller than the visible area
  // (viewer chrome, edge-to-edge, tall embedded frame); 100dvh then pushes
  // bottom-anchored UI below the fold. visualViewport tracks what is seen.
  function syncViewportHeight() {
    try {
      const vv = window.visualViewport;
      const h = Math.round((vv && vv.height) || window.innerHeight || 0);
      if (h > 0) document.documentElement.style.setProperty("--app-h", h + "px");
    } catch (_e) {}
  }
  syncViewportHeight();
  window.addEventListener("resize", syncViewportHeight);
  window.addEventListener("orientationchange", () => setTimeout(syncViewportHeight, 60));
  try {
    if (window.visualViewport) window.visualViewport.addEventListener("resize", syncViewportHeight);
  } catch (_e) {}

  // Embedded viewers keep the document scroll offset when screens swap;
  // a leftover offset can leave the visible area past the game screen,
  // showing only the dark page background. Always land at the top.
  function resetScrollTop() {
    try { window.scrollTo(0, 0); } catch (_e) {}
    try { document.documentElement.scrollTop = 0; } catch (_e) {}
    try { document.body.scrollTop = 0; } catch (_e) {}
    const lobby = $("screen-lobby");
    if (lobby) { try { lobby.scrollTop = 0; } catch (_e) {} }
  }

  // Single entry point for opening modals: show, lock body scroll, and pull
  // the sheet into the visible area even if the layout viewport is taller
  // than what the viewer actually displays.
  let modalReturnFocus = null;
  function openModal(id) {
    const el = $(id);
    if (!el) return;
    if (el.classList.contains("hidden")) modalReturnFocus = document.activeElement;
    syncViewportHeight();
    el.classList.remove("hidden");
    document.body.classList.add("modal-open");
    try {
      const sheet = el.querySelector(".modal-sheet");
      if (sheet && sheet.scrollIntoView) sheet.scrollIntoView({ block: "center" });
      const focusable = el.querySelector("[data-close], .modal-actions button, button:not([disabled])");
      if (focusable && focusable.focus) focusable.focus({ preventScroll: true });
    } catch (_e) {}
  }
  function closeModal(id) {
    const el = $(id);
    if (el) el.classList.add("hidden");
    if (!topOpenModalId()) {
      document.body.classList.remove("modal-open");
      try {
        if (modalReturnFocus && modalReturnFocus.isConnected && modalReturnFocus.focus) {
          modalReturnFocus.focus({ preventScroll: true });
        }
      } catch (_e) {}
      modalReturnFocus = null;
    }
  }

  function lsGet(key, fallback) {
    try { const v = window.localStorage.getItem(key); return v !== null ? v : fallback; }
    catch (_e) { return fallback; }
  }
  function lsSet(key, val) {
    try { window.localStorage.setItem(key, String(val)); } catch (_e) {}
  }
  function getClientId() {
    let cid = lsGet("cc_client_id", "");
    if (!cid) {
      cid = "cid-" + randHex(8);
      lsSet("cc_client_id", cid);
    }
    return cid;
  }
  function randHex(bytes) {
    try {
      const arr = new Uint8Array(bytes);
      window.crypto.getRandomValues(arr);
      return Array.from(arr, b => b.toString(16).padStart(2, "0")).join("");
    } catch (_e) {
      let out = "";
      for (let i = 0; i < bytes; i++) out += Math.floor(Math.random() * 256).toString(16).padStart(2, "0");
      return out;
    }
  }
  function randInt(max) {
    try {
      const arr = new Uint32Array(1);
      window.crypto.getRandomValues(arr);
      return arr[0] % max;
    } catch (_e) {
      return Math.floor(Math.random() * max);
    }
  }
  function escapeHtml(s) {
    return String(s == null ? "" : s).replace(/[&<>"']/g, c => ({
      "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
    }[c]));
  }
  function prefersReducedMotion() {
    try { return Boolean(window.matchMedia && window.matchMedia("(prefers-reduced-motion: reduce)").matches); }
    catch (_e) { return false; }
  }
  function haptic(pattern) {
    try {
      if (!prefersReducedMotion() && navigator.vibrate) navigator.vibrate(pattern);
    } catch (_e) {}
  }
  function sleep(ms) {
    return new Promise(res => setTimeout(res, ms));
  }
  function safePushHistory() {
    try { window.history.pushState({ cassinoGame: true }, ""); } catch (_e) {}
  }
  async function safeCopy(text) {
    try {
      if (navigator.clipboard && navigator.clipboard.writeText) {
        await navigator.clipboard.writeText(text);
        return true;
      }
    } catch (_e) {}
    try {
      const ta = document.createElement("textarea");
      ta.value = text;
      ta.style.position = "fixed";
      ta.style.opacity = "0";
      document.body.appendChild(ta);
      ta.select();
      document.execCommand("copy");
      ta.remove();
      return true;
    } catch (_e) {
      return false;
    }
  }

  /* ---------------- AUDIO ENGINE (Procedural Web Audio) ---------------- */
  const SFX = {
    ctx: null,
    enabled: lsGet("cc_sound", "1") !== "0",
    ensure() {
      if (!this.enabled) return null;
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return null;
        if (!this.ctx) this.ctx = new AC();
        if (this.ctx.state === "suspended") this.ctx.resume().catch(() => {});
        return this.ctx;
      } catch (_e) { return null; }
    },
    status() {
      if (!this.enabled) return "Muted";
      try {
        const AC = window.AudioContext || window.webkitAudioContext;
        if (!AC) return "Unavailable";
        if (!this.ctx) return "Tap to unlock";
        return `Audio: ${this.ctx.state}`;
      } catch (_e) { return "Unavailable"; }
    },
    tone(freq, dur = 0.08, type = "sine", vol = 0.09, delay = 0, slideTo = null) {
      const ctx = this.ensure();
      if (!ctx) return;
      try {
        const now = ctx.currentTime + delay;
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        osc.type = type;
        osc.frequency.setValueAtTime(freq, now);
        if (slideTo) osc.frequency.exponentialRampToValueAtTime(slideTo, now + dur);
        gain.gain.setValueAtTime(0.0001, now);
        gain.gain.exponentialRampToValueAtTime(vol, now + 0.012);
        gain.gain.exponentialRampToValueAtTime(0.0001, now + dur);
        osc.connect(gain);
        gain.connect(ctx.destination);
        osc.start(now);
        osc.stop(now + dur + 0.02);
      } catch (_e) {}
    },
    tap() { this.tone(360, 0.055, "triangle", 0.07, 0, 220); },
    draw() { this.tone(300, 0.07, "triangle", 0.075, 0, 520); },
    discard() { this.tone(240, 0.07, "sine", 0.08, 0, 170); },
    capture() { this.tone(520, 0.09, "triangle", 0.09, 0); this.tone(690, 0.12, "triangle", 0.09, 0.065); },
    stack() { this.tone(580, 0.08, "sine", 0.085, 0); this.tone(860, 0.14, "sine", 0.085, 0.06); },
    steal() {
      this.tone(420, 0.09, "sawtooth", 0.055, 0, 280);
      this.tone(620, 0.11, "triangle", 0.085, 0.06);
      this.tone(880, 0.16, "triangle", 0.08, 0.12);
    },
    reject() { this.tone(210, 0.08, "square", 0.04, 0, 150); },
    finalRound() { this.tone(520, 0.12, "triangle", 0.08, 0); this.tone(520, 0.18, "triangle", 0.08, 0.15, 390); },
    win() {
      [523.25, 659.25, 783.99, 1046.5].forEach((f, i) => this.tone(f, 0.2, "triangle", 0.09, i * 0.09));
    },
    test() {
      const ctx = this.ensure();
      this.capture();
      return ctx ? ctx.state : "unavailable";
    }
  };

  /* ---------------- CARD RULES HELPERS ---------------- */
  function cardPoints(rank, scoring = "standard") {
    if (scoring === "daketi") {
      if (rank === "A") return 20;
      if (rank === "10" || rank === "J" || rank === "Q" || rank === "K") return 10;
      return 5;
    }
    return (rank === "A" || rank === "J" || rank === "Q" || rank === "K") ? 10 : 5;
  }
  function sumPoints(cards, scoring) {
    let t = 0;
    for (let i = 0; i < (cards ? cards.length : 0); i++) t += cardPoints(cards[i].rank, scoring);
    return t;
  }
  function getTopGroup(pile) {
    if (!pile || !pile.length) return [];
    const topRank = pile[pile.length - 1].rank;
    const grp = [];
    for (let i = pile.length - 1; i >= 0; i--) {
      if (pile[i].rank === topRank) grp.unshift(pile[i]);
      else break;
    }
    return grp;
  }
  function isRedSuit(suit) { return suit === "♥" || suit === "♦"; }

  function makeDeck52() {
    const d = [];
    for (const suit of SUITS) {
      for (const rank of RANKS) {
        d.push({ id: `${rank}${suit}-${randHex(3)}`, rank, suit });
      }
    }
    for (let i = d.length - 1; i > 0; i--) {
      const j = randInt(i + 1);
      const t = d[i]; d[i] = d[j]; d[j] = t;
    }
    return d;
  }

  /* ---------------- SVG & CARD RENDERING ---------------- */
  const ICON_CROWN = `<svg class="leader-crown" viewBox="0 0 24 24" fill="currentColor"><path d="M3 18h18l-1.5-10-4.5 4L12 5l-3 7-4.5-4L3 18zm0 2h18v1.5H3V20z"/></svg>`;

  function royalSvg(rank, suit) {
    if (rank === "A") {
      return `<svg class="c-royal-svg" viewBox="0 0 48 48" fill="none">
        <circle cx="24" cy="24" r="19" stroke="currentColor" stroke-width="1.5" opacity="0.28"/>
        <circle cx="24" cy="24" r="15" stroke="currentColor" stroke-width="1" stroke-dasharray="3 2" opacity="0.45"/>
        <text x="24" y="31" text-anchor="middle" font-size="22" fill="currentColor" font-family="Georgia,serif">${suit}</text>
      </svg>`;
    }
    if (rank === "J") {
      return `<svg class="c-royal-svg" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M13 37L35 11"/><path d="M35 37L13 11"/>
        <path d="M24 10l9 5v9c0 6.5-4 11-9 14-5-3-9-7.5-9-14v-9l9-5z" fill="currentColor" fill-opacity="0.1"/>
        <circle cx="24" cy="23" r="2.2" fill="currentColor"/>
      </svg>`;
    }
    if (rank === "Q") {
      return `<svg class="c-royal-svg" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
        <path d="M9 32L13 15l11 9 11-9 4 17H9z" fill="currentColor" fill-opacity="0.12"/>
        <line x1="11" y1="36" x2="37" y2="36"/>
        <circle cx="13" cy="12" r="2" fill="currentColor"/><circle cx="24" cy="18" r="2" fill="currentColor"/><circle cx="35" cy="12" r="2" fill="currentColor"/>
        <circle cx="24" cy="40" r="1.8" fill="currentColor"/>
      </svg>`;
    }
    // K
    return `<svg class="c-royal-svg" viewBox="0 0 48 48" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round">
      <path d="M8 30L10 14l7 7 7-11 7 11 7-7 2 16H8z" fill="currentColor" fill-opacity="0.13"/>
      <line x1="10" y1="34" x2="38" y2="34"/>
      <path d="M24 38v4M20 40h8"/>
      <circle cx="24" cy="24" r="2.2" fill="currentColor"/>
    </svg>`;
  }

  function cardInnerHtml(card, isNew = false) {
    const uCls = (card.rank === "6" || card.rank === "9") ? " underlined" : "";
    const center = (card.rank === "A" || card.rank === "J" || card.rank === "Q" || card.rank === "K")
      ? royalSvg(card.rank, card.suit)
      : `<span class="c-pip-big">${card.suit}</span>`;
    return `
      ${isNew ? '<span class="new-badge">NEW</span>' : ""}
      <div class="c-top">
        <span class="c-rank${uCls}">${escapeHtml(card.rank)}</span>
        <span class="c-suit-sm">${card.suit}</span>
      </div>
      <div class="c-center">${center}</div>
    `;
  }

  function makeCardEl(card, extraClass = "", isNew = false) {
    const div = document.createElement("div");
    div.className = `pcard${isRedSuit(card.suit) ? " red" : ""}${extraClass ? " " + extraClass : ""}`;
    div.dataset.cardId = card.id;
    div.innerHTML = cardInnerHtml(card, isNew);
    return div;
  }

  function miniChipHtml(card) {
    return `<span class="mini-chip${isRedSuit(card.suit) ? " red" : ""}">${escapeHtml(card.rank)}${card.suit}</span>`;
  }

  /* ---------------- APP STATE ---------------- */
  const prefs = {
    name: lsGet("cc_name", "You"),
    theme: lsGet("cc_theme", "burgundy"),
    speed: SPEED_CONFIG[lsGet("cc_speed", "normal")] ? lsGet("cc_speed", "normal") : "normal",
    scoring: lsGet("cc_scoring", "standard") === "daketi" ? "daketi" : "standard",
    autoDraw: lsGet("cc_autodraw", "0") === "1",
    format: "1v1",
    botDiff: "smart"
  };

  let activeMode = "local"; // "local" | "online" | "sim"
  let state = null;         // unified render state snapshot
  let selectedCardId = null;
  let lastDrawnCardId = null;
  let animBusy = false;
  let localMatchSeq = 0;
  let localBotTimer = null;
  let autoDrawTimer = null;
  let vaultPlayerId = null;
  let vaultMode = "stack"; // "stack" | "rank"
  let lobbyTab = "bots";
  let socket = null;
  let simRoom = null;
  let swapPickIdx = null;
  let activeDrag = null;
  let lastKnownTurnKey = "";
  let historyArmed = false;
  let onlinePending = false;

  /* ---------------- THEME / PREFS UI ---------------- */
  function applyTheme(t) {
    if (!["burgundy", "emerald", "sapphire"].includes(t)) t = "burgundy";
    prefs.theme = t;
    document.body.dataset.theme = t;
    lsSet("cc_theme", t);
    document.querySelectorAll("[data-theme]").forEach(b => {
      b.classList.toggle("active", b.dataset.theme === t);
      b.setAttribute("aria-pressed", b.dataset.theme === t ? "true" : "false");
    });
  }

  function applySpeed(sp) {
    if (!SPEED_CONFIG[sp]) sp = "normal";
    prefs.speed = sp;
    lsSet("cc_speed", sp);
    document.querySelectorAll("#settings-speed-row .pill-choice").forEach(b => {
      b.classList.toggle("active", b.dataset.speed === sp);
      b.setAttribute("aria-pressed", b.dataset.speed === sp ? "true" : "false");
    });
    if (activeMode === "online" && socket && state && state.isHost && (!state.started || state.finished)) {
      socket.emit("updateRoomSettings", { speed: sp });
    }
  }

  function applyScoring(sc) {
    prefs.scoring = sc === "daketi" ? "daketi" : "standard";
    lsSet("cc_scoring", prefs.scoring);
    document.querySelectorAll("[data-scoring]").forEach(b => {
      b.classList.toggle("active", b.dataset.scoring === prefs.scoring);
      b.setAttribute("aria-pressed", b.dataset.scoring === prefs.scoring ? "true" : "false");
    });
    if (simRoom) { simRoom.scoring = prefs.scoring; renderWaitingRoom(); }
    if (activeMode === "online" && socket && state && state.isHost && (!state.started || state.finished)) {
      socket.emit("updateRoomSettings", { scoring: prefs.scoring });
    }
  }

  function syncSettingsUI() {
    applyTheme(prefs.theme);
    applySpeed(prefs.speed);
    document.querySelectorAll("[data-scoring]").forEach(b => { b.classList.toggle("active", b.dataset.scoring === prefs.scoring); b.setAttribute("aria-pressed", b.dataset.scoring === prefs.scoring ? "true" : "false"); });
    $("toggle-autodraw")?.classList.toggle("on", prefs.autoDraw);
    $("toggle-autodraw")?.setAttribute("aria-checked", prefs.autoDraw ? "true" : "false");
    $("toggle-sound")?.classList.toggle("on", SFX.enabled);
    $("toggle-sound")?.setAttribute("aria-checked", SFX.enabled ? "true" : "false");
    $("btn-toggle-sound")?.setAttribute("aria-pressed", SFX.enabled ? "true" : "false");
    $("sound-icon-on")?.classList.toggle("hidden", !SFX.enabled);
    $("sound-icon-off")?.classList.toggle("hidden", SFX.enabled);
    if ($("sound-status")) $("sound-status").textContent = SFX.status();
  }

  /* ---------------- TOAST / FX / SPARKLES / CONFETTI ---------------- */
  function showToast(text, kind = "", dur = 1800) {
    const layer = $("toast-layer");
    if (!layer) return;
    while (layer.children.length >= 2) layer.firstElementChild.remove();
    const el = document.createElement("div");
    el.className = `toast-pill${kind ? " " + kind : ""}`;
    el.textContent = text;
    layer.appendChild(el);
    setTimeout(() => {
      el.style.transition = "opacity 0.25s ease, transform 0.25s ease";
      el.style.opacity = "0";
      el.style.transform = "translateY(-8px)";
      setTimeout(() => el.remove(), 260);
    }, dur);
  }

  function getCenter(el) {
    if (!el) return { x: window.innerWidth / 2, y: window.innerHeight / 2 };
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  }

  function floatBadge(text, targetEl, kind = "") {
    const layer = $("fx-layer");
    if (!layer || !targetEl) return;
    const pt = getCenter(targetEl);
    const el = document.createElement("div");
    el.className = `float-badge${kind ? " " + kind : ""}`;
    el.textContent = text;
    const siblings = layer.querySelectorAll(".float-badge").length;
    el.style.left = `${pt.x}px`;
    el.style.top = `${pt.y - 6 - siblings * 30}px`;
    layer.appendChild(el);
    setTimeout(() => el.remove(), 1100);
  }

  function pulseSeat(playerId, cls) {
    const el = document.querySelector(`[data-seat-id="${CSS.escape(String(playerId))}"]`);
    if (!el) return;
    el.classList.remove("impact-shake", "impact-pop");
    void el.offsetWidth;
    el.classList.add(cls);
    setTimeout(() => el.classList.remove(cls), 460);
  }

  function spawnSparkles(targetEl, color = "#f6dc96", count = 6) {
    count = Math.min(count, 6);
    if (prefersReducedMotion()) return;
    const layer = $("sparkle-layer");
    if (!layer || !targetEl) return;
    const pt = getCenter(targetEl);
    for (let i = 0; i < count; i++) {
      const dot = document.createElement("div");
      dot.className = "sparkle-dot";
      dot.style.background = color;
      dot.style.left = `${pt.x}px`;
      dot.style.top = `${pt.y}px`;
      layer.appendChild(dot);
      const angle = (Math.PI * 2 * i) / count + (Math.random() - 0.5) * 0.4;
      const dist = 28 + Math.random() * 34;
      const tx = Math.cos(angle) * dist;
      const ty = Math.sin(angle) * dist;
      try {
        if (dot.animate) {
          dot.animate([
            { transform: "translate(-50%,-50%) scale(1.1)", opacity: 1 },
            { transform: `translate(calc(-50% + ${tx}px), calc(-50% + ${ty}px)) scale(0.2)`, opacity: 0 }
          ], { duration: 420 + Math.random() * 140, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" });
        }
      } catch (_e) {}
      setTimeout(() => dot.remove(), 620);
    }
  }

  function spawnConfetti() {
    if (prefersReducedMotion()) return;
    const layer = $("confetti-layer");
    if (!layer) return;
    const colors = ["#f6dc96", "#e6c473", "#5ed096", "#ff8d96", "#80b8ff", "#faf6ec"];
    for (let i = 0; i < 24; i++) {
      const p = document.createElement("div");
      p.className = "confetti-piece";
      p.style.left = `${Math.random() * 100}vw`;
      p.style.background = colors[i % colors.length];
      layer.appendChild(p);
      const dx = (Math.random() - 0.5) * 140;
      const rot = (Math.random() - 0.5) * 720;
      try {
        if (p.animate) {
          p.animate([
            { transform: "translate(0, 0) rotate(0deg)", opacity: 1 },
            { transform: `translate(${dx}px, ${window.innerHeight + 30}px) rotate(${rot}deg)`, opacity: 0.2 }
          ], {
            duration: 1600 + Math.random() * 900,
            delay: Math.random() * 250,
            easing: "cubic-bezier(0.25, 0.46, 0.45, 0.94)",
            fill: "forwards"
          });
        }
      } catch (_e) {}
      setTimeout(() => p.remove(), 2900);
    }
  }

  function flyCard(cardOrBack, fromEl, toEl, durMs, delayMs = 0, arcLift = 34, opts = {}) {
    if (prefersReducedMotion() || !fromEl || !toEl) return Promise.resolve();
    const layer = $("fx-layer");
    if (!layer) return Promise.resolve();
    const a = getCenter(fromEl);
    const b = getCenter(toEl);
    const el = cardOrBack === "back"
      ? (() => { const d = document.createElement("div"); d.className = "pcard-back fly-card"; return d; })()
      : makeCardEl(cardOrBack, "table-card fly-card");
    el.style.position = "fixed";
    el.style.left = `${a.x}px`;
    el.style.top = `${a.y}px`;
    el.style.margin = "0";
    el.style.transform = "translate(-50%, -50%) scale(0.9)";
    el.style.zIndex = "605";
    layer.appendChild(el);

    const dx = b.x - a.x;
    const dy = b.y - a.y;
    const tilt = Math.max(-14, Math.min(14, dx * 0.04)) + (opts.spin || 0);
    const endScale = opts.endScale || 0.76;

    return new Promise(resolve => {
      setTimeout(() => {
        try {
          if (el.animate) {
            const anim = el.animate([
              { transform: "translate(-50%, -50%) scale(0.92) rotate(0deg)", opacity: 0.96 },
              { transform: `translate(calc(-50% + ${dx * 0.5}px), calc(-50% + ${dy * 0.5 - arcLift}px)) scale(1.06) rotate(${tilt}deg)`, opacity: 1, offset: 0.52 },
              { transform: `translate(calc(-50% + ${dx}px), calc(-50% + ${dy}px)) scale(${endScale}) rotate(${tilt * 0.3}deg)`, opacity: 0.95 }
            ], { duration: durMs, easing: "cubic-bezier(0.22, 1, 0.36, 1)", fill: "forwards" });
            anim.onfinish = () => { el.remove(); resolve(); };
          } else {
            el.remove(); resolve();
          }
        } catch (_e) { el.remove(); resolve(); }
        setTimeout(() => { if (el.isConnected) el.remove(); resolve(); }, durMs + 80);
      }, delayMs);
    });
  }

  async function revealPlayedCard(card, labelText, holdMs) {
    if (prefersReducedMotion()) return;
    const layer = $("reveal-layer");
    if (!layer) return;
    const wrap = document.createElement("div");
    wrap.className = "reveal-card-wrap";
    wrap.appendChild(makeCardEl(card, "table-card"));
    const lab = document.createElement("div");
    lab.className = "reveal-label";
    lab.textContent = labelText;
    wrap.appendChild(lab);
    layer.innerHTML = "";
    layer.appendChild(wrap);
    await sleep(holdMs);
    wrap.style.transition = "opacity 0.16s ease, transform 0.16s ease";
    wrap.style.opacity = "0";
    wrap.style.transform = "scale(0.88) translateY(-6px)";
    await sleep(160);
    if (wrap.isConnected) wrap.remove();
  }

  // Gather won cards into a neat stack first, then sweep the whole stack
  // into the winner's collected pile — the "collecting" moment.
  async function collectSweep(cards, fromEls, toEl, durMs) {
    if (!cards.length || !toEl) return;
    if (prefersReducedMotion()) return;
    const gatherEl = $("table-zone") || toEl;
    const gatherMs = Math.round(durMs * 0.45);
    await Promise.all(cards.map((c, i) =>
      flyCard(c, fromEls[i] || gatherEl, gatherEl, gatherMs, i * 20, 24, { spin: (i % 2 ? -7 : 7), endScale: 0.82 })
    ));
    await Promise.all(cards.map((c, i) =>
      flyCard(c, gatherEl, toEl, durMs, i * 24, 34, { spin: (i % 2 ? 10 : -10), endScale: 0.6 })
    ));
  }

  // Opponent hand backs: the physical fan at each seat.
  function handBacksEl(playerId) {
    return document.querySelector(`[data-seat-id="${CSS.escape(String(playerId))}"] .hand-backs`);
  }
  function animateBackLeave(playerId) {
    const backs = handBacksEl(playerId);
    const last = backs && backs.querySelector(".opp-back:last-of-type");
    if (last) last.classList.add("back-leave");
  }
  function animateBackArrive(playerId) {
    const backs = handBacksEl(playerId);
    const last = backs && backs.querySelector(".opp-back:last-of-type");
    if (last) { last.classList.remove("back-pending"); last.classList.add("back-arrive"); }
  }
  let prevHandCounts = {};

  let introMatchKey = "";
  // Riffle-shuffle overlay, then deal flights deck -> seats/table/hand.
  async function playShuffleDealIntro(matchKey) {
    if (prefersReducedMotion()) return;
    if (introMatchKey === matchKey) return;
    introMatchKey = matchKey;
    const spd = SPEED_CONFIG[prefs.speed];
    const layer = $("shuffle-layer");
    // Independent failsafe: whatever happens below (throw, stalled timer,
    // WebView quirk), the overlay is forced off shortly after its cue.
    let failsafe = null;
    const hideLayer = () => {
      if (failsafe) { clearTimeout(failsafe); failsafe = null; }
      if (layer) { layer.classList.add("hidden"); layer.classList.remove("riffle"); }
    };
    try {
      if (layer) {
        layer.classList.remove("hidden");
        layer.classList.remove("riffle");
        void layer.offsetWidth;
        layer.classList.add("riffle");
        failsafe = setTimeout(hideLayer, spd.shuffleMs + 1500);
        SFX.draw();
        await sleep(spd.shuffleMs);
        hideLayer();
      }
    const deckEl = $("deck-btn");
    if (!deckEl || !state) return;
    const targets = [];
    state.players.forEach(pl => {
      const el = pl.id === state.myPlayerId ? $("hand-tray")
        : (handBacksEl(pl.id) || document.querySelector(`[data-seat-id="${CSS.escape(pl.id)}"]`));
      if (el) targets.push(el);
    });
    const flights = [];
    let delay = 0;
    for (let round = 0; round < 4; round++) {
      for (const t of targets) {
        flights.push(flyCard("back", deckEl, t, spd.dealFlight, delay, 30, { spin: round % 2 ? 6 : -6, endScale: 0.7 }));
        delay += spd.dealStagger;
      }
    }
    const tableEl = $("table-zone");
    if (tableEl) {
      for (let i = 0; i < 4; i++) {
        flights.push(flyCard("back", deckEl, tableEl, spd.dealFlight, delay, 36, { spin: i % 2 ? -8 : 8, endScale: 0.85 }));
        delay += spd.dealStagger;
      }
    }
    await Promise.all(flights);
    } catch (_e) {
      // Intro is decoration only; never let it break or blank the game.
    } finally {
      hideLayer();
    }
  }

  function showReactionFloat(playerId, emoji) {
    const layer = $("float-reaction-layer");
    if (!layer) return;
    const seat = document.querySelector(`[data-seat-id="${CSS.escape(String(playerId))}"]`);
    const pt = getCenter(seat || $("table-zone"));
    const el = document.createElement("div");
    el.className = "float-emoji";
    el.textContent = emoji;
    el.style.left = `${pt.x}px`;
    el.style.top = `${pt.y}px`;
    layer.appendChild(el);
    setTimeout(() => el.remove(), 1400);
  }

  /* ---------------- LOCAL GAME ENGINE (Matches server.js 100%) ---------------- */
  let localState = null;

  function pickUniqueBotName(usedSet) {
    for (const n of BOT_NAMES) {
      if (!usedSet.has(n.toLowerCase())) { usedSet.add(n.toLowerCase()); return n; }
    }
    return `Bot ${usedSet.size + 1}`;
  }

  function createLocalMatch({ format, scoring, botDiff, playerName, customSeats = null }) {
    clearTimeout(localBotTimer);
    clearTimeout(autoDrawTimer);
    localMatchSeq += 1;
    const fmt = FORMAT_META[format] || FORMAT_META["1v1"];
    const deck = makeDeck52();
    const used = new Set([String(playerName || "You").toLowerCase()]);

    let players = [];
    if (customSeats && customSeats.length >= 2) {
      players = customSeats.map((s, idx) => ({
        id: s.id,
        seat: idx,
        name: s.name,
        isBot: !!s.isBot,
        botDiff: s.botDiff || botDiff || "smart",
        team: fmt.isTeams ? idx % 2 : idx,
        connected: true,
        hand: [],
        captured: []
      }));
    } else {
      players.push({
        id: "me", seat: 0, name: playerName || "You", isBot: false,
        botDiff: "smart", team: 0, connected: true, hand: [], captured: []
      });
      for (let i = 1; i < fmt.max; i++) {
        players.push({
          id: `bot-${i}`, seat: i, name: pickUniqueBotName(used), isBot: true,
          botDiff: botDiff || "smart", team: fmt.isTeams ? i % 2 : i, connected: true,
          hand: [], captured: []
        });
      }
    }

    for (let n = 0; n < 4; n++) {
      for (const p of players) if (deck.length) p.hand.push(deck.pop());
    }
    const table = [];
    for (let n = 0; n < 4; n++) if (deck.length) table.push(deck.pop());

    localState = {
      code: activeMode === "sim" && simRoom ? simRoom.code : "LOCAL",
      format,
      isTeams: fmt.isTeams,
      maxPlayers: fmt.max,
      scoring: scoring === "daketi" ? "daketi" : "standard",
      speed: prefs.speed,
      hostId: "me",
      isHost: true,
      started: true,
      finished: false,
      phase: deck.length ? "draw" : "play",
      finalRound: deck.length === 0,
      current: 0,
      deck,
      table,
      players,
      lastCapturerId: null,
      lastMessage: "Match started. Tap deck to draw.",
      lastMove: null,
      log: [{ kind: "info", text: `Match started (${fmt.label} · ${scoring === "daketi" ? "Daketi A=20" : "Standard 5/10"}).` }],
      matchId: localMatchSeq,
      myPlayerId: "me"
    };

    selectedCardId = null;
    lastDrawnCardId = null;
    animBusy = false;
    lastKnownTurnKey = "";
    syncLocalSnapshot();
    enterGameScreen();
    const introKey = `local-${localState.matchId}`;
    animBusy = true;
    const finishIntro = () => {
      if (!localState || `local-${localState.matchId}` !== introKey) return;
      animBusy = false;
      const layer = $("shuffle-layer");
      if (layer) { layer.classList.add("hidden"); layer.classList.remove("riffle"); }
      resetScrollTop();
      showToast(`${fmt.label} · Ready!`, "good", 1300);
      syncLocalSnapshot();
      scheduleLocalBotIfNeeded();
    };
    playShuffleDealIntro(introKey).then(finishIntro, finishIntro);
  }

  function syncLocalSnapshot() {
    if (!localState) return;
    const sc = localState.scoring;
    const players = localState.players.map((p, idx) => {
      const grp = getTopGroup(p.captured);
      return {
        id: p.id, seat: idx, name: p.name, isBot: p.isBot, botDiff: p.botDiff,
        team: localState.isTeams ? idx % 2 : idx, connected: true,
        handCount: p.hand.length, captured: [...p.captured], capturedCount: p.captured.length,
        topCard: p.captured.length ? p.captured[p.captured.length - 1] : null,
        topGroupCount: grp.length,
        safeCount: Math.max(0, p.captured.length - grp.length),
        score: sumPoints(p.captured, sc)
      };
    });
    const me = localState.players.find(p => p.id === "me");
    let teamScores = null;
    if (localState.isTeams) {
      teamScores = [0, 0];
      players.forEach(p => { teamScores[p.team] = (teamScores[p.team] || 0) + p.score; });
    }
    state = {
      code: localState.code,
      format: localState.format,
      isTeams: localState.isTeams,
      maxPlayers: localState.maxPlayers,
      scoring: sc,
      speed: prefs.speed,
      hostId: "me",
      isHost: true,
      started: true,
      finished: localState.finished,
      phase: localState.phase,
      finalRound: localState.finalRound,
      current: localState.current,
      currentPlayerId: localState.players[localState.current]?.id || null,
      deckCount: localState.deck.length,
      table: [...localState.table],
      players,
      teamScores,
      lastMessage: localState.lastMessage,
      lastMove: localState.lastMove,
      log: localState.log.slice(0, 35),
      matchId: localState.matchId,
      myPlayerId: "me",
      myHand: me ? [...me.hand] : [],
      myCaptured: me ? [...me.captured] : []
    };
    state.players.forEach(pl => { prevHandCounts[pl.id] = pl.handCount; });
    renderGame();
  }

  function localPushLog(entry) {
    if (!localState) return;
    localState.log.unshift({ ...entry, ts: Date.now() });
    if (localState.log.length > 50) localState.log.length = 50;
  }

  function localSameTeam(a, b) { return localState.isTeams && a.team === b.team; }

  function chooseLocalBotMove(bot) {
    const sc = localState.scoring;
    const diff = bot.botDiff || "smart";
    const moves = [];
    for (const card of bot.hand) {
      for (const other of localState.players) {
        if (other.id === bot.id || localSameTeam(bot, other) || !other.captured.length) continue;
        if (other.captured[other.captured.length - 1].rank === card.rank) {
          const grp = getTopGroup(other.captured);
          moves.push({ cardId: card.id, targetType: "opponent", targetPlayerId: other.id, kind: "steal", score: sumPoints([...grp, card], sc) + 12 + grp.length * 4 });
        }
      }
      const tMatches = localState.table.filter(c => c.rank === card.rank);
      if (tMatches.length) {
        moves.push({ cardId: card.id, targetType: "table", targetPlayerId: null, kind: "capture", score: sumPoints([...tMatches, card], sc) + tMatches.length * 3 });
      }
      if (bot.captured.length && bot.captured[bot.captured.length - 1].rank === card.rank) {
        moves.push({ cardId: card.id, targetType: "self", targetPlayerId: bot.id, kind: "stack", score: cardPoints(card.rank, sc) + (diff === "pro" ? 4 : 2) });
      }
      let ds = -cardPoints(card.rank, sc);
      if (diff === "pro") {
        if (bot.captured.length && bot.captured[bot.captured.length - 1].rank === card.rank) ds -= 5;
        ds -= sumPoints(localState.table.filter(c => c.rank === card.rank), sc);
      }
      if (!tMatches.length) {
        moves.push({ cardId: card.id, targetType: "table", targetPlayerId: null, kind: "discard", score: ds - 20 });
      }
    }
    const pos = moves.filter(m => m.kind !== "discard");
    const dis = moves.filter(m => m.kind === "discard");
    if (diff === "casual") {
      if (pos.length && Math.random() < 0.62) return pos[randInt(pos.length)];
      if (!dis.length) return pos[randInt(pos.length)] || moves[0];
      return dis[randInt(dis.length)] || moves[0];
    }
    if (diff === "smart") {
      if (pos.length) { pos.sort((a, b) => b.score - a.score); return pos[randInt(Math.min(2, pos.length))]; }
      dis.sort((a, b) => b.score - a.score);
      return dis[0] || moves[0];
    }
    if (pos.length) { pos.sort((a, b) => b.score - a.score); return pos[0]; }
    dis.sort((a, b) => b.score - a.score);
    return dis[0] || moves[0];
  }

  async function localFinish() {
    if (!localState) return;
    const mid = localState.matchId;
    const spd = SPEED_CONFIG[prefs.speed];
    const leftovers = localState.table.splice(0);
    if (leftovers.length) {
      const rec = localState.players.find(p => p.id === localState.lastCapturerId) || localState.players[0];
      const targetEl = document.querySelector(`[data-seat-id="${CSS.escape(rec.id)}"]`);
      await collectSweep(leftovers, leftovers.map(() => $("table-zone")), targetEl, spd.captureFlight);
      if (!localState || localState.matchId !== mid) return;
      rec.captured.push(...leftovers);
      localPushLog({ kind: "sweep", actorName: rec.name, cards: leftovers, text: `${rec.name} collected ${leftovers.length} leftover table card${leftovers.length === 1 ? "" : "s"}.` });
      showToast(`${rec.name} collected ${leftovers.length} leftover`, "good", 1600);
    }
    localState.finished = true;
    localState.phase = "over";
    syncLocalSnapshot();
    SFX.win();
    openSummaryModal();
  }

  async function localAdvance(keepTurn) {
    let enteredFinal = false;
    if (!localState.finalRound && localState.deck.length === 0) {
      localState.finalRound = true;
      enteredFinal = true;
      localPushLog({ kind: "final", text: "Deck empty! FINAL ROUND — 1 card each, no extra turns." });
      SFX.finalRound();
      showToast("FINAL ROUND — 1 card each!", "final", 2200);
    }
    if (localState.deck.length === 0 && localState.players.every(p => p.hand.length === 0)) {
      await localFinish();
      return;
    }
    if (keepTurn && !localState.finalRound && localState.deck.length > 0) {
      localState.phase = "draw";
      syncLocalSnapshot();
      scheduleLocalBotIfNeeded();
      return;
    }
    const n = localState.players.length;
    for (let s = 1; s <= n; s++) {
      const idx = (localState.current + s) % n;
      if (localState.players[idx].hand.length > 0 || localState.deck.length > 0) {
        localState.current = idx; break;
      }
    }
    localState.phase = (!localState.finalRound && localState.deck.length > 0) ? "draw" : "play";
    syncLocalSnapshot();
    if (enteredFinal) await sleep(200);
    scheduleLocalBotIfNeeded();
  }

  async function localDraw(player) {
    if (!localState || localState.finished || localState.phase !== "draw" || !localState.deck.length) return;
    if (localState.players[localState.current]?.id !== player.id) return;
    if (animBusy) return;
    const mid = localState.matchId;
    const spd = SPEED_CONFIG[prefs.speed];
    animBusy = true;
    try {
      const card = localState.deck.pop();
      const destEl = player.id === "me" ? $("hand-tray")
        : (handBacksEl(player.id) || document.querySelector(`[data-seat-id="${CSS.escape(player.id)}"]`));
      SFX.draw();
      await flyCard(player.id === "me" ? card : "back", $("deck-btn"), destEl, spd.drawFlight, 0, 26);
      if (!localState || localState.matchId !== mid) return;
      player.hand.push(card);
      if (player.id === "me") lastDrawnCardId = card.id;
      localState.phase = "play";
      localState.lastMessage = player.id === "me" ? `Drew ${card.rank}${card.suit} — pick a target.` : `${player.name} drew a card.`;
      syncLocalSnapshot();
      if (player.id !== "me") animateBackArrive(player.id);
    } finally {
      // A newer match may own animBusy now (exit + restart mid-animation);
      // only the match that set it may clear it.
      if (!localState || localState.matchId === mid) animBusy = false;
    }
  }

  async function localPlay(player, { cardId, targetType, targetPlayerId }) {
    if (!localState || localState.finished || localState.phase !== "play" || animBusy) return false;
    if (localState.players[localState.current]?.id !== player.id) return false;
    const idx = player.hand.findIndex(c => c.id === cardId);
    if (idx < 0) return false;
    const card = player.hand[idx];
    if (!["table", "opponent", "self"].includes(targetType)) return false;
    const sc = localState.scoring;
    const spd = SPEED_CONFIG[prefs.speed];
    const mid = localState.matchId;

    const mySeatEl = document.querySelector(`[data-seat-id="${CSS.escape(player.id)}"]`);
    const fromCardEl = player.id === "me"
      ? (document.querySelector(`#hand-tray [data-card-id="${CSS.escape(card.id)}"]`) || $("hand-tray"))
      : (handBacksEl(player.id) || mySeatEl);

    if (targetType === "opponent") {
      const victim = localState.players.find(p => p.id === targetPlayerId);
      if (!victim || victim.id === player.id || localSameTeam(player, victim)) {
        if (player.id === "me") { SFX.reject(); showToast("Can't target that pile"); }
        return false;
      }
      if (!victim.captured.length || victim.captured[victim.captured.length - 1].rank !== card.rank) {
        if (player.id === "me") { SFX.reject(); showToast("No match on top card"); }
        return false;
      }
      animBusy = true;
      try {
        if (player.id === "me") { selectedCardId = null; lastDrawnCardId = null; }
        if (player.id !== "me") animateBackLeave(player.id);
        if (player.isBot) await revealPlayedCard(card, `${player.name} → Daketi ${victim.name}!`, spd.revealHold);
        if (!localState || localState.matchId !== mid) return false;

        const grp = getTopGroup(victim.captured);
        const stolen = victim.captured.splice(victim.captured.length - grp.length);
        const safeRem = victim.captured.length;
        const victimEl = document.querySelector(`[data-seat-id="${CSS.escape(victim.id)}"]`);

        player.hand.splice(idx, 1);
        player.captured.push(...stolen, card);
        localState.lastCapturerId = player.id;
        const gained = sumPoints([...stolen, card], sc);
        const canKeep = !localState.finalRound && localState.deck.length > 0;

        SFX.steal();
        if (player.id === "me" || victim.id === "me") haptic([18, 40, 26]);
        pulseSeat(victim.id, "impact-shake");
        floatBadge(`DAKETI! -${stolen.length}${safeRem ? ` (${safeRem} safe)` : ""}`, victimEl, "steal");
        await flyCard(card, fromCardEl, victimEl, spd.stealFlight, 0, 38, { spin: -8 });
        await collectSweep([...stolen, card], [...stolen.map(() => victimEl), victimEl], mySeatEl, spd.stealFlight);
        if (!localState || localState.matchId !== mid) return true;

        pulseSeat(player.id, "impact-pop");
        floatBadge(`+${gained} pts`, mySeatEl, "again");
        spawnSparkles(mySeatEl, "#f06d75", 12);
        if (canKeep) floatBadge("Again!", mySeatEl, "again");

        const msg = `${player.name} Daketi'd ${stolen.length}× ${card.rank} from ${victim.name}${safeRem ? ` (${safeRem} safe)` : ""}!`;
        localState.lastMessage = msg;
        localState.lastMove = { kind: "steal", actorName: player.name, card, captured: stolen, gained };
        localPushLog({ kind: "steal", actorName: player.name, card, cards: stolen, gained, text: `${msg} (+${gained}p)` });
        await sleep(spd.stepGap);
        await localAdvance(true);
        return true;
      } finally { if (!localState || localState.matchId === mid) animBusy = false; }
    }

    if (targetType === "self") {
      if (!player.captured.length || player.captured[player.captured.length - 1].rank !== card.rank) {
        if (player.id === "me") { SFX.reject(); showToast("No match on your top card"); }
        return false;
      }
      animBusy = true;
      try {
        if (player.id === "me") { selectedCardId = null; lastDrawnCardId = null; }
        if (player.id !== "me") animateBackLeave(player.id);
        if (player.isBot) await revealPlayedCard(card, `${player.name} stacked ${card.rank}${card.suit}`, spd.revealHold);
        if (!localState || localState.matchId !== mid) return false;

        player.hand.splice(idx, 1);
        player.captured.push(card);
        localState.lastCapturerId = player.id;
        const gained = cardPoints(card.rank, sc);
        const canKeep = !localState.finalRound && localState.deck.length > 0;

        SFX.stack();
        await flyCard(card, fromCardEl, mySeatEl, spd.captureFlight, 0, 28);
        if (!localState || localState.matchId !== mid) return true;
        pulseSeat(player.id, "impact-pop");
        spawnSparkles(mySeatEl, "#f6dc96", 10);
        if (canKeep) floatBadge("Again!", mySeatEl, "again");

        const msg = `${player.name} stacked ${card.rank}${card.suit}.`;
        localState.lastMessage = msg;
        localState.lastMove = { kind: "stack", actorName: player.name, card, captured: [], gained };
        localPushLog({ kind: "stack", actorName: player.name, card, gained, text: `${msg} (+${gained}p)` });
        await sleep(spd.stepGap);
        await localAdvance(true);
        return true;
      } finally { if (!localState || localState.matchId === mid) animBusy = false; }
    }

    // Table target: capture or discard
    animBusy = true;
    try {
      if (player.id === "me") { selectedCardId = null; lastDrawnCardId = null; }
      const matches = localState.table.filter(c => c.rank === card.rank);
      if (player.id !== "me") animateBackLeave(player.id);
      if (player.isBot) {
        const label = matches.length ? `${player.name} captured ${matches.length}× ${card.rank}` : `${player.name} placed ${card.rank}${card.suit}`;
        await revealPlayedCard(card, label, spd.revealHold);
      }
      if (!localState || localState.matchId !== mid) return false;

      player.hand.splice(idx, 1);
      if (matches.length) {
        const matchEls = matches.map(m => document.querySelector(`#table-zone [data-card-id="${CSS.escape(m.id)}"]`) || $("table-zone"));
        matchEls.forEach(el => el.classList && el.classList.add("table-lift"));
        localState.table = localState.table.filter(c => c.rank !== card.rank);
        player.captured.push(...matches, card);
        localState.lastCapturerId = player.id;
        const gained = sumPoints([...matches, card], sc);
        const canKeep = !localState.finalRound && localState.deck.length > 0;

        SFX.capture();
        if (player.id === "me") haptic(16);
        await flyCard(card, fromCardEl, $("table-zone"), spd.captureFlight, 0, 32, { spin: 6 });
        await collectSweep([...matches, card], [...matchEls, $("table-zone")], mySeatEl, spd.captureFlight);
        if (!localState || localState.matchId !== mid) return true;
        pulseSeat(player.id, "impact-pop");
        floatBadge(`+${gained} pts`, mySeatEl, "again");
        spawnSparkles(mySeatEl, "#5ed096", 10);
        if (canKeep) floatBadge("Again!", mySeatEl, "again");

        const msg = `${player.name} captured ${matches.length}× ${card.rank} from table.`;
        localState.lastMessage = msg;
        localState.lastMove = { kind: "capture", actorName: player.name, card, captured: matches, gained };
        localPushLog({ kind: "capture", actorName: player.name, card, cards: matches, gained, text: `${msg} (+${gained}p)` });
        await sleep(spd.stepGap);
        await localAdvance(true);
        return true;
      }

      // Discard to table -> turn ends
      SFX.discard();
      await flyCard(card, fromCardEl, $("table-zone"), spd.discardFlight, 0, 26);
      if (!localState || localState.matchId !== mid) return true;
      localState.table.push(card);
      const msg = `${player.name} placed ${card.rank}${card.suit} on the table.`;
      localState.lastMessage = msg;
      localState.lastMove = { kind: "discard", actorName: player.name, card, captured: [], gained: 0 };
      localPushLog({ kind: "discard", actorName: player.name, card, text: msg });
      await sleep(spd.stepGap);
      await localAdvance(false);
      return true;
    } finally { if (!localState || localState.matchId === mid) animBusy = false; }
  }

  function scheduleLocalBotIfNeeded() {
    clearTimeout(localBotTimer);
    if (!localState || localState.finished) return;
    const cur = localState.players[localState.current];
    if (!cur || !cur.isBot) return;
    const mid = localState.matchId;
    const spd = SPEED_CONFIG[prefs.speed];

    localBotTimer = setTimeout(async () => {
      if (!localState || localState.matchId !== mid || localState.finished) return;
      if (animBusy) { scheduleLocalBotIfNeeded(); return; }
      const active = localState.players[localState.current];
      if (!active || !active.isBot) return;
      if (localState.phase === "draw" && localState.deck.length > 0) {
        await localDraw(active);
        if (!localState || localState.matchId !== mid || localState.finished) return;
        await sleep(spd.botThink);
        if (!localState || localState.matchId !== mid || localState.finished) return;
      }
      const move = chooseLocalBotMove(active);
      if (move) await localPlay(active, move);
    }, spd.botThink);
  }

  /* ---------------- SOCKET.IO ONLINE CLIENT ---------------- */
  function ensureSocket() {
    if (IS_STANDALONE) return null;
    if (socket) return socket;
    try {
      socket = window.io({ reconnectionAttempts: 12, reconnectionDelay: 1000 });
    } catch (_e) {
      updateConnBadge(false, "Offline");
      return null;
    }

    socket.on("connect", () => {
      updateConnBadge(true, "Live Multiplayer");
      const savedCode = lsGet("cc_last_room", "");
      if (savedCode && activeMode === "online") {
        socket.emit("reconnectRoom", { code: savedCode, clientId: getClientId() }, () => {});
      }
    });

    socket.on("disconnect", () => {
      updateConnBadge(false, "Reconnecting…");
    });

    socket.on("state", s => {
      if (activeMode !== "online") return;
      const prevStarted = state?.started;
      state = s;
      lsSet("cc_last_room", s.code);
      if (!s.started) {
        renderWaitingRoom();
        return;
      }
      if (!prevStarted || $("screen-game").classList.contains("hidden")) {
        enterGameScreen();
      }
      renderGame();
    });

    socket.on("gameEvent", async evt => {
      if (activeMode !== "online" || !evt) return;
      const spd = SPEED_CONFIG[prefs.speed];
      if (evt.type === "deal") {
        playShuffleDealIntro(`online-${evt.matchId}`).then(
          () => showToast("Cards dealt!", "good", 1200),
          () => showToast("Cards dealt!", "good", 1200)
        );
      } else if (evt.type === "draw") {
        SFX.draw();
        if (evt.playerId !== state?.myPlayerId) {
          const seatEl = handBacksEl(evt.playerId) || document.querySelector(`[data-seat-id="${CSS.escape(evt.playerId)}"]`);
          flyCard("back", $("deck-btn"), seatEl, spd.drawFlight, 0, 22)
            .then(() => animateBackArrive(evt.playerId));
        }
      } else if (evt.type === "capture") {
        SFX.capture();
        const seatEl = document.querySelector(`[data-seat-id="${CSS.escape(evt.actorId)}"]`);
        if (evt.actorId !== state?.myPlayerId && evt.card) {
          revealPlayedCard(evt.card, `${evt.actorName} captured ${(evt.captured || []).length}× ${evt.card.rank}`, spd.revealHold);
        }
        if (evt.card) {
          const won = [...(evt.captured || []), evt.card];
          collectSweep(won, won.map(() => $("table-zone")), seatEl, spd.captureFlight)
            .then(() => floatBadge(`+${evt.gained || 0} pts`, seatEl, "again"));
        }
        pulseSeat(evt.actorId, "impact-pop");
        spawnSparkles(seatEl, "#5ed096", 10);
        if (evt.keepTurn) floatBadge("Again!", seatEl, "again");
        if (evt.enteredFinal) { SFX.finalRound(); showToast("FINAL ROUND — 1 card each!", "final", 2200); }
      } else if (evt.type === "steal") {
        SFX.steal();
        const thiefEl = document.querySelector(`[data-seat-id="${CSS.escape(evt.actorId)}"]`);
        const victimEl = document.querySelector(`[data-seat-id="${CSS.escape(evt.victimId)}"]`);
        if (evt.actorId !== state?.myPlayerId && evt.card) {
          revealPlayedCard(evt.card, `${evt.actorName} → Daketi ${evt.victimName}!`, spd.revealHold);
        }
        pulseSeat(evt.victimId, "impact-shake");
        floatBadge(`DAKETI! -${(evt.stolen || []).length}${evt.safeRemaining ? ` (${evt.safeRemaining} safe)` : ""}`, victimEl, "steal");
        if (evt.card) {
          const won = [...(evt.stolen || []), evt.card];
          collectSweep(won, won.map(() => victimEl), thiefEl, spd.stealFlight)
            .then(() => floatBadge(`+${evt.gained || 0} pts`, thiefEl, "again"));
        }
        pulseSeat(evt.actorId, "impact-pop");
        spawnSparkles(thiefEl, "#f06d75", 12);
        if (evt.keepTurn) floatBadge("Again!", thiefEl, "again");
        if (evt.enteredFinal) { SFX.finalRound(); showToast("FINAL ROUND — 1 card each!", "final", 2200); }
      } else if (evt.type === "stack") {
        SFX.stack();
        const seatEl = document.querySelector(`[data-seat-id="${CSS.escape(evt.actorId)}"]`);
        if (evt.card && evt.actorId !== state?.myPlayerId) {
          revealPlayedCard(evt.card, `${evt.actorName} stacked ${evt.card.rank}${evt.card.suit}`, spd.revealHold);
        }
        if (evt.card) flyCard(evt.card, handBacksEl(evt.actorId) || seatEl, seatEl, spd.captureFlight, 0, 40, { spin: 8, endScale: 0.62 });
        pulseSeat(evt.actorId, "impact-pop");
        spawnSparkles(seatEl, "#f6dc96", 10);
        if (evt.keepTurn) floatBadge("Again!", seatEl, "again");
        if (evt.enteredFinal) { SFX.finalRound(); showToast("FINAL ROUND — 1 card each!", "final", 2200); }
      } else if (evt.type === "discard") {
        SFX.discard();
        if (evt.actorId !== state?.myPlayerId && evt.card) {
          revealPlayedCard(evt.card, `${evt.actorName} placed ${evt.card.rank}${evt.card.suit}`, Math.min(420, spd.revealHold));
          const seatEl = handBacksEl(evt.actorId) || document.querySelector(`[data-seat-id="${CSS.escape(evt.actorId)}"]`);
          flyCard(evt.card, seatEl, $("table-zone"), spd.discardFlight, 0, 26, { spin: -6 });
        }
        if (evt.enteredFinal) { SFX.finalRound(); showToast("FINAL ROUND — 1 card each!", "final", 2200); }
      } else if (evt.type === "gameOver") {
        SFX.win();
        if (evt.sweptBy) {
          showToast(`${evt.sweptBy.name} collected ${evt.sweptBy.count} leftover`, "good", 1800);
          const seatEl = document.querySelector(`[data-seat-id="${CSS.escape(evt.sweptBy.id)}"]`);
          const cards = evt.sweptBy.cards || [];
          if (cards.length && seatEl) {
            await collectSweep(cards, cards.map(() => $("table-zone")), seatEl, spd.captureFlight);
          }
        }
        openSummaryModal();
      }
    });

    socket.on("reaction", ({ playerId, emoji }) => {
      if (playerId && emoji) showReactionFloat(playerId, emoji);
    });

    socket.on("notice", msg => {
      if (msg) showToast(msg, "", 2000);
    });

    return socket;
  }

  function updateConnBadge(ok, label) {
    $("conn-dot")?.classList.toggle("off", !ok);
    if ($("conn-label")) $("conn-label").textContent = label;
  }

  /* ---------------- ACTION DISPATCHERS (Unified Local + Online) ---------------- */
  function isMyTurn() {
    return Boolean(state && state.started && !state.finished && state.currentPlayerId === state.myPlayerId);
  }

  function actionDraw() {
    if (!state || !isMyTurn() || state.phase !== "draw" || animBusy || onlinePending || state.deckCount <= 0) return;
    if (activeMode === "online" && socket) {
      onlinePending = true;
      socket.emit("drawCard", res => {
        onlinePending = false;
        if (!res?.ok) { SFX.reject(); showToast(res?.error || "Can't draw right now"); return; }
        if (res.card) {
          lastDrawnCardId = res.card.id;
          flyCard(res.card, $("deck-btn"), $("hand-tray"), SPEED_CONFIG[prefs.speed].drawFlight, 0, 30, { spin: 5 });
          renderGame();
        }
      });
    } else if (localState) {
      const me = localState.players.find(p => p.id === "me");
      if (me) localDraw(me);
    }
  }

  function actionPlay(cardId, targetType, targetPlayerId = null) {
    if (!state || !isMyTurn() || state.phase !== "play" || animBusy || onlinePending) return;
    if (activeMode === "online" && socket) {
      onlinePending = true;
      socket.emit("playCard", { cardId, targetType, targetPlayerId }, res => {
        onlinePending = false;
        if (!res?.ok) {
          SFX.reject();
          showToast(res?.error || "No match");
        } else {
          selectedCardId = null;
          lastDrawnCardId = null;
          renderGame();
        }
      });
    } else if (localState) {
      const me = localState.players.find(p => p.id === "me");
      if (me) localPlay(me, { cardId, targetType, targetPlayerId });
    }
  }

  function actionReact(emoji) {
    $("reaction-popover")?.classList.add("hidden");
    $("btn-react-toggle")?.setAttribute("aria-expanded", "false");
    SFX.tap();
    if (activeMode === "online" && socket) {
      socket.emit("sendReaction", { emoji }, () => {});
    } else if (state) {
      showReactionFloat(state.myPlayerId, emoji);
    }
  }

  /* ---------------- RENDERING ---------------- */
  function seatHtml(p, { isLeader, isActive, isSelf, isAlly }) {
    const top = p.topCard;
    const isRed = top && isRedSuit(top.suit);
    const layers = Math.min(3, Math.max(0, p.capturedCount - 1));
    const thumb = top
      ? `<div class="pile-stack" aria-hidden="true">
           ${layers >= 2 ? '<span class="pile-layer l2"></span>' : ""}
           ${layers >= 1 ? '<span class="pile-layer l1"></span>' : ""}
           <div class="pile-thumb${isRed ? " red" : ""}">
             <span class="pt-rank">${escapeHtml(top.rank)}</span>
             <span class="pt-suit">${top.suit}</span>
             <span class="pt-tag">TOP</span>
             <span class="count-badge">${p.capturedCount}</span>
             ${p.topGroupCount > 1 ? `<span class="grp-badge">×${p.topGroupCount} exposed</span>` : ""}
           </div>
         </div>`
      : `<div class="pile-stack" aria-hidden="true"><div class="pile-thumb empty"><span>EMPTY</span></div></div>`;
    const initials = String(p.name || "?").trim().split(/\s+/).slice(0, 2).map(w => w[0]).join("").toUpperCase() || "?";
    const hc = Math.max(0, p.handCount || 0);
    const overlap = hc <= 4 ? -10 : hc === 5 ? -12 : -14;
    const backsHtml = Array.from({ length: hc }, (_, i) => {
      const rot = hc > 1 ? ((i - (hc - 1) / 2) * 5).toFixed(1) : 0;
      return `<i class="opp-back" style="--back-rot:${rot}deg;--back-overlap:${overlap}px;z-index:${i + 1}"></i>`;
    }).join("");
    const handBacks = isSelf ? "" : (hc
      ? `<span class="hand-backs" data-hand-count="${hc}" aria-hidden="true">${backsHtml}</span><span class="hand-count">${hc}</span>`
      : `<span class="hand-backs" data-hand-count="0" aria-hidden="true"></span><span class="hand-none">No cards</span>`);

    const badges = [];
    if (isAlly) badges.push(`<span class="ally-pill">Ally</span>`);
    if (p.safeCount > 0) badges.push(`<span class="safe-pill">${p.safeCount} safe</span>`);
    if (!p.isBot && p.connected === false) badges.push(`<span class="disc-pill">Off</span>`);

    return `
      <div class="seat-info">
        <div class="seat-name-line">
          <span class="avatar-circle" aria-hidden="true"><span class="avatar-initials">${escapeHtml(initials)}</span>${isActive && p.isBot ? '<span class="think-dot"></span>' : ""}</span>
          <span class="seat-name">${escapeHtml(isSelf ? `${p.name} (You)` : p.name)}</span>
          ${isLeader ? ICON_CROWN : ""}
        </div>
        <div class="seat-meta">${p.capturedCount} collected · <b>${p.score} pts</b></div>
        ${handBacks ? `<div class="seat-handrow">${handBacks}</div>` : ""}
        ${badges.length ? `<div class="seat-subrow">${badges.join("")}</div>` : ""}
      </div>
      ${thumb}
    `;
  }

  function renderGame() {
    if (!state) return;
    const myId = state.myPlayerId;
    const me = state.players.find(p => p.id === myId) || state.players[0];
    const myIdx = state.players.findIndex(p => p.id === myId);
    const maxPts = Math.max(1, ...state.players.map(p => p.score));

    // Header pill
    const cur = state.players[state.current];
    const mine = isMyTurn();
    const turnPill = $("turn-pill");
    if (turnPill) {
      turnPill.classList.toggle("mine", mine);
      turnPill.classList.toggle("final", Boolean(state.finalRound));
    }
    const fmtLabel = FORMAT_META[state.format]?.label || state.format;
    $("turn-pill-text").textContent = state.finished
      ? `${fmtLabel} · Match Over`
      : state.finalRound
        ? `FINAL · ${mine ? "Your Turn" : (cur?.name || "...")}`
        : `${fmtLabel} · ${mine ? "Your Turn" : (cur?.name || "...")}`;

    // Last-move ribbon
    const lm = state.lastMove;
    $("last-move-text").textContent = state.lastMessage || "Match in progress";
    const lmChips = $("last-move-chips");
    if (lmChips) {
      if (lm && lm.card) {
        const chips = [miniChipHtml(lm.card)];
        if (lm.captured && lm.captured.length) {
          lm.captured.slice(0, 3).forEach(c => chips.push(miniChipHtml(c)));
        }
        lmChips.innerHTML = chips.join("");
      } else {
        lmChips.innerHTML = "";
      }
    }

    // Opponents ordered clockwise starting after me
    const opponents = [];
    for (let i = 1; i < state.players.length; i++) {
      opponents.push(state.players[(myIdx + i) % state.players.length]);
    }
    const oppRow = $("opponents-row");
    oppRow.className = `opponents-row count-${Math.min(3, Math.max(1, opponents.length))}`;
    oppRow.innerHTML = "";
    opponents.forEach(p => {
      const btn = document.createElement("button");
      btn.type = "button";
      const active = !state.finished && p.id === state.currentPlayerId;
      btn.className = `seat-card${active ? " active-turn" : ""}`;
      btn.dataset.seatId = p.id;
      btn.dataset.dropTarget = "opponent";
      btn.setAttribute("aria-label", `${p.name}, ${p.handCount || 0} cards in hand, ${p.capturedCount} collected cards, ${p.score} points${p.topCard ? `, top card ${p.topCard.rank} of ${p.topCard.suit}, ${p.topGroupCount} exposed` : ", pile empty"}. Activate to ${selectedCardId ? "play selected card here" : "view collected cards"}.`);
      btn.innerHTML = seatHtml(p, {
        isLeader: p.score > 0 && p.score === maxPts,
        isActive: active,
        isSelf: false,
        isAlly: state.isTeams && p.team === me.team
      });
      btn.addEventListener("click", () => {
        if (selectedCardId && isMyTurn() && state.phase === "play") {
          actionPlay(selectedCardId, "opponent", p.id);
        } else {
          SFX.tap();
          openVault(p.id);
        }
      });
      oppRow.appendChild(btn);
    });

    // Physical hand transitions (online state arrives before its event):
    // a drawn card's back stays hidden until the flight lands; a played
    // card leaves a fading ghost back so the fan visibly shrinks.
    opponents.forEach(pl => {
      const prev = prevHandCounts[pl.id];
      const now = Math.max(0, pl.handCount || 0);
      if (prev != null && now > prev) {
        const backs = handBacksEl(pl.id);
        const last = backs && backs.querySelector(".opp-back:last-of-type");
        if (last) {
          last.classList.add("back-pending");
          setTimeout(() => animateBackArrive(pl.id), SPEED_CONFIG[prefs.speed].drawFlight + 60);
        }
      } else if (prev != null && now < prev) {
        const backs = handBacksEl(pl.id);
        if (backs) {
          const ghost = document.createElement("i");
          ghost.className = "opp-back-ghost";
          ghost.style.setProperty("--back-overlap", "-12px");
          backs.appendChild(ghost);
          setTimeout(() => ghost.remove(), 380);
        }
      }
      prevHandCounts[pl.id] = now;
    });
    prevHandCounts[me.id] = Math.max(0, me.handCount || 0);

    // Center prompt + deck
    const deckBtn = $("deck-btn");
    const drawReady = mine && state.phase === "draw" && state.deckCount > 0;
    deckBtn.classList.toggle("draw-ready", drawReady);
    deckBtn.classList.toggle("empty", state.deckCount <= 0);
    deckBtn.setAttribute("aria-label", state.deckCount > 0 ? `Draw deck, ${state.deckCount} cards left${drawReady ? ". Activate to draw." : ""}` : "Deck empty, final round");
    deckBtn.disabled = !(drawReady);
    $("deck-count").textContent = state.deckCount > 0 ? String(state.deckCount) : "0";
    $("deck-sub").textContent = state.deckCount > 0 ? "DECK" : "FINAL";

    let promptText = "";
    if (state.finished) promptText = "Match complete!";
    else if (drawReady) promptText = "Your turn — tap the deck to draw";
    else if (mine && state.phase === "play") {
      const sel = selectedCardId ? (state.myHand || []).find(c => c.id === selectedCardId) : null;
      promptText = sel
        ? `${sel.rank}${sel.suit} selected — tap the table or a pile`
        : (state.finalRound ? "Final round — play 1 card" : "Drag or tap a card to play");
    } else if (cur) {
      promptText = state.phase === "draw" && state.deckCount > 0
        ? `${cur.name} is drawing…`
        : `${cur.name} is playing…`;
    } else {
      promptText = "Waiting…";
    }
    $("table-prompt").textContent = promptText;

    // Face-up table cards, grouped into rank stacks so captures read clearly.
    // (Grouping only organises what is already face-up; no match hints.)
    const tZone = $("table-zone");
    tZone.innerHTML = "";
    tZone.dataset.groups = "0";
    if (!state.table.length) {
      tZone.innerHTML = `<span class="table-empty-note"><span class="empty-suit" aria-hidden="true">♠</span>Table is empty — play a card here</span>`;
    } else {
      const groups = new Map();
      state.table.forEach(c => {
        if (!groups.has(c.rank)) groups.set(c.rank, []);
        groups.get(c.rank).push(c);
      });
      tZone.dataset.groups = String(groups.size);
      [...groups.entries()]
        .sort((a, b) => (RANK_ORDER[b[0]] || 0) - (RANK_ORDER[a[0]] || 0))
        .forEach(([rank, cards]) => {
          const g = document.createElement("div");
          g.className = "table-group";
          g.setAttribute("aria-label", `${cards.length} card${cards.length === 1 ? "" : "s"} of rank ${rank} on the table`);
          cards.forEach((c, i) => {
            const el = makeCardEl(c, "table-card");
            el.style.setProperty("--stack-i", String(i));
            el.style.zIndex = String(i + 1);
            g.appendChild(el);
          });
          if (cards.length > 1) {
            const badge = document.createElement("span");
            badge.className = "group-count";
            badge.textContent = `×${cards.length}`;
            g.appendChild(badge);
          }
          tZone.appendChild(g);
        });
    }

    // Relocated My Pile inside Felt
    const myPileWrap = $("my-pile-wrap");
    myPileWrap.innerHTML = "";
    const mySeatBtn = document.createElement("button");
    mySeatBtn.type = "button";
    const myActive = !state.finished && me.id === state.currentPlayerId;
    mySeatBtn.className = `seat-card${myActive ? " active-turn" : ""}`;
    mySeatBtn.dataset.seatId = me.id;
    mySeatBtn.dataset.dropTarget = "self";
    mySeatBtn.setAttribute("aria-label", `Your collected pile, ${me.capturedCount} cards, ${me.score} points${me.topCard ? `, top card ${me.topCard.rank} of ${me.topCard.suit}, ${me.topGroupCount} exposed` : ", empty"}.`);
    mySeatBtn.innerHTML = seatHtml(me, {
      isLeader: me.score > 0 && me.score === maxPts,
      isActive: myActive,
      isSelf: true,
      isAlly: false
    });
    mySeatBtn.addEventListener("click", () => {
      if (selectedCardId && isMyTurn() && state.phase === "play") {
        actionPlay(selectedCardId, "self", me.id);
      } else {
        SFX.tap();
        openVault(me.id);
      }
    });
    myPileWrap.appendChild(mySeatBtn);

    // Utility Dock
    $("dock-my-pile-label").textContent = `My Pile · ${me.capturedCount}`;
    const teamPill = $("dock-team-pill");
    if (state.isTeams && state.teamScores) {
      teamPill.classList.remove("hidden");
      const myTeam = me.team;
      const oppTeam = 1 - myTeam;
      teamPill.textContent = `Us ${state.teamScores[myTeam] || 0} · Them ${state.teamScores[oppTeam] || 0}`;
    } else {
      teamPill.classList.add("hidden");
    }

    // Hand tray (full width, clean spacing, neutral NEW badge only)
    const handTray = $("hand-tray");
    handTray.innerHTML = "";
    const hand = state.myHand || [];
    if (selectedCardId && !hand.some(c => c.id === selectedCardId)) selectedCardId = null;

    handTray.dataset.count = String(hand.length);
    hand.forEach((c, i) => {
      const isSel = c.id === selectedCardId;
      const isNew = c.id === lastDrawnCardId;
      const el = makeCardEl(c, `hand-card${isSel ? " selected" : ""}${isNew ? " drawn-new" : ""}`, isNew);
      const mid = (hand.length - 1) / 2;
      el.style.setProperty("--fan-rot", `${(i - mid) * 4.5}deg`);
      el.style.setProperty("--fan-lift", `${Math.abs(i - mid) * 4}px`);
      el.style.zIndex = isSel ? "30" : String(i + 1);
      el.setAttribute("role", "button");
      el.setAttribute("tabindex", "0");
      el.setAttribute("aria-pressed", isSel ? "true" : "false");
      el.setAttribute("aria-label", `${c.rank} of ${c.suit}${isNew ? ", newly drawn" : ""}${isSel ? ", selected" : ""}`);
      el.addEventListener("keydown", e => {
        if (e.key === "Enter" || e.key === " ") {
          e.preventDefault();
          if (!isMyTurn() || state.phase !== "play" || animBusy) return;
          SFX.tap();
          selectedCardId = selectedCardId === c.id ? null : c.id;
          renderGame();
          document.querySelector(`#hand-tray [data-card-id="${CSS.escape(c.id)}"]`)?.focus();
        } else if (e.key === "ArrowRight" || e.key === "ArrowLeft") {
          e.preventDefault();
          const cards = [...handTray.querySelectorAll(".hand-card")];
          const next = cards[i + (e.key === "ArrowRight" ? 1 : -1)];
          if (next) next.focus();
        }
      });
      attachHandPointer(el, c);
      handTray.appendChild(el);
    });
    if (!hand.length) {
      handTray.innerHTML = `<span class="hand-empty">${state.finished ? "Match complete" : "No cards in hand"}</span>`;
    }

    // Keep an open vault/log live while opponents move underneath it.
    if (!$("modal-vault").classList.contains("hidden")) renderVault();
    if (!$("modal-log").classList.contains("hidden")) renderLog();

    // Optional Auto-Draw when it becomes my draw phase
    const turnKey = `${state.matchId}-${state.currentPlayerId}-${state.phase}-${state.deckCount}`;
    if (turnKey !== lastKnownTurnKey) {
      lastKnownTurnKey = turnKey;
      clearTimeout(autoDrawTimer);
      if (prefs.autoDraw && drawReady && !animBusy) {
        autoDrawTimer = setTimeout(() => {
          if (state && isMyTurn() && state.phase === "draw" && !animBusy && !$("screen-game").classList.contains("hidden")) {
            actionDraw();
          }
        }, 320);
      }
    }
  }

  /* ---------------- POINTER DRAG-AND-DROP + TAP ---------------- */
  function attachHandPointer(cardEl, card) {
    cardEl.addEventListener("pointerdown", e => {
      if (e.button !== undefined && e.button !== 0) return;
      if (activeDrag) return; // one finger owns the drag; ignore extra touches
      if (!state || !isMyTurn() || state.phase !== "play" || animBusy) return;
      activeDrag = {
        kind: "card",
        card,
        cardEl,
        startX: e.clientX,
        startY: e.clientY,
        pointerId: e.pointerId,
        dragging: false,
        ghost: null,
        hoveredEl: null
      };
      try { cardEl.setPointerCapture(e.pointerId); } catch (_e) {}
    });

    cardEl.addEventListener("pointermove", e => {
      if (!activeDrag || activeDrag.kind !== "card" || activeDrag.pointerId !== e.pointerId) return;
      const dx = e.clientX - activeDrag.startX;
      const dy = e.clientY - activeDrag.startY;
      if (!activeDrag.dragging && Math.hypot(dx, dy) > 8) {
        activeDrag.dragging = true;
        selectedCardId = card.id;
        cardEl.classList.add("dragging-ghost");
        const g = makeCardEl(card, "table-card fly-card");
        g.style.position = "fixed";
        g.style.margin = "0";
        g.style.left = "0";
        g.style.top = "0";
        g.style.transform = `translate(${e.clientX}px, ${e.clientY}px) translate(-50%, -50%) scale(1.06)`;
        $("drag-layer").appendChild(g);
        activeDrag.ghost = g;
      }
      if (activeDrag.dragging && activeDrag.ghost) {
        e.preventDefault();
        const tilt = Math.max(-16, Math.min(16, dx * 0.08));
        // Transform-only movement: no layout work per pointermove.
        activeDrag.ghost.style.transform = `translate(${e.clientX}px, ${e.clientY}px) translate(-50%, -50%) scale(1.06) rotate(${tilt}deg)`;
        const hit = findDropTarget(e.clientX, e.clientY);
        if (activeDrag.hoveredEl !== hit?.el) {
          activeDrag.hoveredEl?.classList.remove("drop-hover");
          hit?.el?.classList.add("drop-hover");
          activeDrag.hoveredEl = hit?.el || null;
        }
      }
    });

    const endDrag = e => {
      if (!activeDrag || activeDrag.kind !== "card" || activeDrag.pointerId !== e.pointerId) return;
      const drag = activeDrag;
      activeDrag = null;
      drag.hoveredEl?.classList.remove("drop-hover");
      if (drag.ghost) drag.ghost.remove();
      drag.cardEl.classList.remove("dragging-ghost");

      if (!drag.dragging) {
        // Short tap -> toggle select
        SFX.tap();
        selectedCardId = (selectedCardId === card.id) ? null : card.id;
        renderGame();
        return;
      }

      const hit = findDropTarget(e.clientX, e.clientY);
      if (hit) {
        actionPlay(card.id, hit.type, hit.playerId || null);
      } else {
        renderGame();
      }
    };

    cardEl.addEventListener("pointerup", endDrag);
    cardEl.addEventListener("pointercancel", e => {
      // A cancelled pointer (scroll takeover, call, gesture) must never
      // drop the card — just put it back.
      if (!activeDrag || activeDrag.kind !== "card" || activeDrag.pointerId !== e.pointerId) return;
      activeDrag.hoveredEl?.classList.remove("drop-hover");
      if (activeDrag.ghost) activeDrag.ghost.remove();
      activeDrag.cardEl.classList.remove("dragging-ghost");
      activeDrag = null;
      renderGame();
    });
  }

  function findDropTarget(x, y) {
    const seats = document.querySelectorAll("[data-drop-target]");
    for (const s of seats) {
      const r = s.getBoundingClientRect();
      if (x >= r.left - 8 && x <= r.right + 8 && y >= r.top - 8 && y <= r.bottom + 8) {
        return { el: s, type: s.dataset.dropTarget, playerId: s.dataset.seatId };
      }
    }
    const tz = $("table-zone");
    if (tz) {
      const r = tz.getBoundingClientRect();
      if (x >= r.left - 10 && x <= r.right + 10 && y >= r.top - 10 && y <= r.bottom + 10) {
        return { el: tz, type: "table", playerId: null };
      }
    }
    return null;
  }

  // Deck tap & downward drag
  function bindDeckPointer() {
    const deckBtn = $("deck-btn");
    if (!deckBtn) return;
    let dStart = null;
    deckBtn.addEventListener("pointerdown", e => {
      if (!state || !isMyTurn() || state.phase !== "draw" || state.deckCount <= 0) return;
      dStart = { x: e.clientX, y: e.clientY, pid: e.pointerId };
    });
    deckBtn.addEventListener("pointerup", e => {
      if (!dStart || dStart.pid !== e.pointerId) return;
      dStart = null;
      actionDraw();
    });
    deckBtn.addEventListener("click", e => {
      // Fallback for keyboard / assistive clicks
      if (e.detail === 0) actionDraw();
    });
  }

  /* ---------------- VAULT INSPECTOR ---------------- */
  function openVault(playerId) {
    if (!state) return;
    vaultPlayerId = playerId || state.myPlayerId;
    renderVault();
    openModal("modal-vault");
  }

  function renderVault() {
    if (!state) return;
    const tabs = $("vault-player-tabs");
    tabs.innerHTML = "";
    state.players.forEach(p => {
      const btn = document.createElement("button");
      btn.type = "button";
      btn.className = `vault-tab${p.id === vaultPlayerId ? " active" : ""}`;
      btn.textContent = `${p.id === state.myPlayerId ? "You" : p.name} (${p.capturedCount})`;
      btn.addEventListener("click", () => {
        vaultPlayerId = p.id;
        renderVault();
      });
      tabs.appendChild(btn);
    });

    $("vault-mode-stack").classList.toggle("active", vaultMode === "stack");
    $("vault-mode-rank").classList.toggle("active", vaultMode === "rank");

    const player = state.players.find(p => p.id === vaultPlayerId) || state.players[0];
    const pile = player.captured || [];
    const topGroup = getTopGroup(pile);
    const safeCards = pile.slice(0, Math.max(0, pile.length - topGroup.length));
    const sc = state.scoring;

    const out = $("vault-content");
    out.innerHTML = "";

    // Spotlight
    const spot = document.createElement("div");
    spot.className = "vault-spotlight";
    if (pile.length) {
      spot.appendChild(makeCardEl(pile[pile.length - 1], "vault-card"));
      const info = document.createElement("div");
      info.className = "vault-spot-info";
      info.innerHTML = `
        <strong>${escapeHtml(player.name)} · ${player.score} pts</strong>
        <span>${pile.length} collected card${pile.length === 1 ? "" : "s"}</span>
        <span>Top group: <b>${topGroup.length}× ${escapeHtml(topGroup[0].rank)}</b> · Safe underneath: <b>${safeCards.length}</b></span>
      `;
      spot.appendChild(info);
    } else {
      spot.innerHTML = `<div class="vault-spot-info"><strong>${escapeHtml(player.name)}</strong><span>No cards collected yet.</span></div>`;
    }
    out.appendChild(spot);

    if (!pile.length) return;

    if (vaultMode === "stack") {
      const exp = document.createElement("div");
      exp.className = "vault-band exposed";
      exp.innerHTML = `<div class="vault-band-title">Exposed Top Group (${topGroup.length}) — Can be Daketi'd</div>`;
      const eg = document.createElement("div");
      eg.className = "vault-cards-grid";
      [...topGroup].reverse().forEach(c => eg.appendChild(makeCardEl(c, "vault-card")));
      exp.appendChild(eg);
      out.appendChild(exp);

      const safe = document.createElement("div");
      safe.className = "vault-band safe";
      safe.innerHTML = `<div class="vault-band-title">Protected Underneath (${safeCards.length}) — Safe</div>`;
      const sg = document.createElement("div");
      sg.className = "vault-cards-grid";
      if (safeCards.length) {
        [...safeCards].reverse().forEach(c => sg.appendChild(makeCardEl(c, "vault-card")));
      } else {
        sg.innerHTML = `<span style="font-size:12px;color:var(--muted);">Nothing underneath yet.</span>`;
      }
      safe.appendChild(sg);
      out.appendChild(safe);
    } else {
      const groups = new Map();
      pile.forEach(c => {
        if (!groups.has(c.rank)) groups.set(c.rank, []);
        groups.get(c.rank).push(c);
      });
      const sortedRanks = [...groups.keys()].sort((a, b) => (RANK_ORDER[b] || 0) - (RANK_ORDER[a] || 0));
      const wrap = document.createElement("div");
      wrap.style.display = "flex";
      wrap.style.flexDirection = "column";
      wrap.style.gap = "7px";
      sortedRanks.forEach(rank => {
        const cards = groups.get(rank);
        const row = document.createElement("div");
        row.className = "rank-group-row";
        row.innerHTML = `<span class="rank-group-meta">${escapeHtml(rank)} ×${cards.length} (${sumPoints(cards, sc)}p)</span>
          <div class="rank-group-cards">${cards.map(miniChipHtml).join("")}</div>`;
        wrap.appendChild(row);
      });
      out.appendChild(wrap);
    }
  }

  /* ---------------- MATCH LOG & SUMMARY ---------------- */
  function renderLog() {
    if (!state) return;
    const list = $("log-list");
    list.innerHTML = "";
    const entries = state.log || [];
    if (!entries.length) {
      list.innerHTML = `<p style="color:var(--muted);font-size:13px;">No moves yet.</p>`;
    } else {
      entries.forEach(e => {
        const div = document.createElement("div");
        div.className = `log-entry ${escapeHtml(e.kind || "")}`;
        const chips = [];
        if (e.card) chips.push(miniChipHtml(e.card));
        if (e.cards && e.cards.length) e.cards.forEach(c => chips.push(miniChipHtml(c)));
        div.innerHTML = `<div>${escapeHtml(e.text || "")}</div>${chips.length ? `<div class="log-chips">${chips.join("")}</div>` : ""}`;
        list.appendChild(div);
      });
    }
  }

  function openLog() {
    if (!state) return;
    renderLog();
    openModal("modal-log");
  }

  function openSummaryModal() {
    if (!state) return;
    const rowsEl = $("summary-rows");
    rowsEl.innerHTML = "";

    if (state.isTeams) {
      const totals = [0, 0];
      state.players.forEach(p => { totals[p.team] = (totals[p.team] || 0) + p.score; });
      const winTeam = totals[0] === totals[1] ? -1 : (totals[0] > totals[1] ? 0 : 1);
      $("summary-winner").textContent = winTeam < 0 ? "Tie Game!" : `Team ${winTeam === 0 ? "A" : "B"} Wins!`;
      $("summary-sub").textContent = `Team A: ${totals[0]} pts · Team B: ${totals[1]} pts`;
      [0, 1].forEach(t => {
        const names = state.players.filter(p => p.team === t).map(p => p.name).join(" & ");
        const r = document.createElement("div");
        r.className = `summary-row${t === winTeam ? " winner" : ""}`;
        r.innerHTML = `<span><b>Team ${t === 0 ? "A" : "B"}</b> · ${escapeHtml(names)}</span><b>${totals[t]} pts</b>`;
        rowsEl.appendChild(r);
      });
    } else {
      const sorted = [...state.players].sort((a, b) => b.score - a.score);
      const top = sorted[0]?.score || 0;
      const winners = sorted.filter(p => p.score === top);
      $("summary-winner").textContent = winners.length > 1 ? `Tie! ${winners.map(w => w.name).join(" & ")}` : `${winners[0].name} Wins!`;
      $("summary-sub").textContent = `${state.scoring === "daketi" ? "Classic Daketi Bonus (A=20)" : "Standard 5/10 Scoring"}`;
      sorted.forEach((p, idx) => {
        const r = document.createElement("div");
        r.className = `summary-row${p.score === top ? " winner" : ""}`;
        r.innerHTML = `<span>#${idx + 1} ${escapeHtml(p.name)} · ${p.capturedCount} cards</span><b>${p.score} pts</b>`;
        rowsEl.appendChild(r);
      });
    }

    const rematchBtn = $("btn-summary-rematch");
    if (activeMode === "online" && state && !state.isHost) {
      rematchBtn.disabled = true;
      rematchBtn.textContent = "Host Starts Rematch";
    } else {
      rematchBtn.disabled = false;
      rematchBtn.textContent = "Play Again";
    }

    openModal("modal-summary");
    const meNow = state.players.find(p => p.id === state.myPlayerId);
    let iWon = false;
    if (state.isTeams && meNow) {
      const totals = [0, 0];
      state.players.forEach(p => { totals[p.team] = (totals[p.team] || 0) + p.score; });
      iWon = totals[meNow.team] > totals[1 - meNow.team];
    } else if (meNow) {
      iWon = meNow.score > 0 && state.players.every(p => p.id === meNow.id || p.score < meNow.score);
    }
    if (iWon) { spawnConfetti(); haptic([24, 60, 24, 60, 40]); }
  }

  /* ---------------- LOBBY & PRIVATE ROOM ---------------- */
  function getPlayerName() {
    const raw = ($("player-name")?.value || "").trim().slice(0, 18);
    const val = raw || "You";
    prefs.name = val;
    lsSet("cc_name", val);
    return val;
  }

  function switchLobbyTab(tab) {
    lobbyTab = tab;
    $("tab-bots").classList.toggle("active", tab === "bots");
    $("tab-room").classList.toggle("active", tab === "room");
    $("tab-bots").setAttribute("aria-selected", tab === "bots" ? "true" : "false");
    $("tab-room").setAttribute("aria-selected", tab === "room" ? "true" : "false");
    $("panel-bots").classList.toggle("hidden", tab !== "bots");
    $("panel-room").classList.toggle("hidden", tab !== "room");
    if (tab === "room") {
      if (IS_STANDALONE) {
        updateConnBadge(true, "Offline Room Simulator");
      } else {
        ensureSocket();
      }
    }
  }

  function createSimRoom() {
    const fmt = FORMAT_META[prefs.format] || FORMAT_META["1v1"];
    const chars = "ABCDEFGHJKLMNPQRSTUVWXYZ23456789";
    let code = "";
    for (let i = 0; i < 6; i++) code += chars[randInt(chars.length)];
    simRoom = {
      code,
      format: prefs.format,
      isTeams: fmt.isTeams,
      maxPlayers: fmt.max,
      scoring: prefs.scoring,
      hostId: "me",
      isHost: true,
      players: [{ id: "me", name: getPlayerName(), isBot: false, team: 0, connected: true }]
    };
    activeMode = "sim";
    state = simRoom;
    renderWaitingRoom();
  }

  function renderWaitingRoom() {
    const room = activeMode === "sim" ? simRoom : state;
    if (!room) return;
    $("room-entry-view").classList.add("hidden");
    $("room-waiting-view").classList.remove("hidden");
    $("shared-setup-block").classList.add("hidden");

    const fmt = FORMAT_META[room.format] || FORMAT_META["1v1"];
    $("waiting-room-code").textContent = room.code;
    $("waiting-seat-count").textContent = `${room.players.length}/${fmt.max}`;
    $("waiting-scoring-tag").textContent = room.scoring === "daketi" ? "Daketi A=20" : "Standard 5/10";

    const list = $("waiting-seat-list");
    list.innerHTML = "";
    for (let i = 0; i < fmt.max; i++) {
      const p = room.players[i];
      const row = document.createElement("div");
      row.className = `room-seat${p ? "" : " empty"}`;
      if (!p) {
        row.innerHTML = `<span class="room-seat-name">Empty seat ${i + 1}</span>`;
      } else {
        const teamBadge = room.isTeams
          ? `<span class="seat-badge ${i % 2 === 0 ? "team-a" : "team-b"}">${i % 2 === 0 ? "Team A" : "Team B"}</span>`
          : "";
        const kindBadge = p.isBot ? `<span class="seat-badge bot">${escapeHtml(p.botDiff || "Bot")}</span>` : (p.id === room.hostId ? `<span class="seat-badge">Host</span>` : "");
        row.innerHTML = `
          <span class="room-seat-name">${escapeHtml(p.name)}</span>
          ${teamBadge}${kindBadge}
        `;
        if (room.isHost && p.isBot) {
          const del = document.createElement("button");
          del.type = "button";
          del.className = "seat-mini-btn del";
          del.textContent = "Remove";
          del.addEventListener("click", () => {
            if (activeMode === "sim") {
              simRoom.players.splice(i, 1);
              renderWaitingRoom();
            } else if (socket) {
              socket.emit("removeBot", { botId: p.id });
            }
          });
          row.appendChild(del);
        } else if (room.isHost && room.isTeams && room.players.length >= 2) {
          const sw = document.createElement("button");
          sw.type = "button";
          sw.className = "seat-mini-btn";
          sw.textContent = swapPickIdx === i ? "Picked" : "Swap";
          sw.addEventListener("click", () => {
            if (swapPickIdx === null) { swapPickIdx = i; renderWaitingRoom(); return; }
            if (swapPickIdx === i) { swapPickIdx = null; renderWaitingRoom(); return; }
            const a = swapPickIdx, b = i;
            swapPickIdx = null;
            if (activeMode === "sim") {
              const t = simRoom.players[a]; simRoom.players[a] = simRoom.players[b]; simRoom.players[b] = t;
              renderWaitingRoom();
            } else if (socket) {
              socket.emit("swapSeat", { a, b });
            }
          });
          row.appendChild(sw);
        }
      }
      list.appendChild(row);
    }

    const canStart = room.isHost && room.players.length >= 2 && (!room.isTeams || room.players.length === 4) && (room.format !== "1v1v1" || room.players.length === 3);
    $("waiting-host-controls").classList.toggle("hidden", !room.isHost);
    $("waiting-nonhost-note").classList.toggle("hidden", Boolean(room.isHost));
    $("btn-add-bot").disabled = room.players.length >= fmt.max;
    $("btn-swap-team").classList.toggle("hidden", !room.isTeams || room.players.length < 2);
    $("btn-start-room").disabled = !canStart;
  }

  function resetToLobby() {
    clearTimeout(localBotTimer);
    clearTimeout(autoDrawTimer);
    closeAllModals();
    $("reaction-popover")?.classList.add("hidden");
    $("screen-game").classList.add("hidden");
    $("screen-lobby").classList.remove("hidden");
    syncViewportHeight();
    resetScrollTop();
    $("room-waiting-view").classList.add("hidden");
    $("room-entry-view").classList.remove("hidden");
    $("shared-setup-block").classList.remove("hidden");
    $("lobby-error").textContent = "";
    $("room-error").textContent = "";
    localState = null;
    simRoom = null;
    state = null;
    selectedCardId = null;
    lastDrawnCardId = null;
    swapPickIdx = null;
    animBusy = false;
    onlinePending = false;
    activeMode = "local";
    historyArmed = false;
    introMatchKey = "";
    prevHandCounts = {};
    activeDrag = null;
    ["fx-layer", "sparkle-layer", "reveal-layer", "float-reaction-layer", "toast-layer", "drag-layer", "confetti-layer"]
      .forEach(id => { const l = $(id); if (l) l.innerHTML = ""; });
    $("btn-react-toggle")?.setAttribute("aria-expanded", "false");
    $("shuffle-layer")?.classList.add("hidden");
    lsSet("cc_last_room", "");
  }

  function enterGameScreen() {
    closeAllModals();
    syncViewportHeight();
    $("screen-lobby").classList.add("hidden");
    $("screen-game").classList.remove("hidden");
    resetScrollTop();
    if (!historyArmed) {
      historyArmed = true;
      safePushHistory();
    }
  }

  function closeAllModals() {
    ["modal-vault", "modal-log", "modal-settings", "modal-exit", "modal-summary"].forEach(id => {
      $(id)?.classList.add("hidden");
    });
    document.body.classList.remove("modal-open");
  }

  function topOpenModalId() {
    const order = ["modal-exit", "modal-summary", "modal-settings", "modal-log", "modal-vault"];
    for (const id of order) {
      const el = $(id);
      if (el && !el.classList.contains("hidden")) return id;
    }
    return null;
  }

  function requestExit() {
    const pop = $("reaction-popover");
    if (pop && !pop.classList.contains("hidden")) {
      pop.classList.add("hidden");
      $("btn-react-toggle")?.setAttribute("aria-expanded", "false");
      return;
    }
    const openId = topOpenModalId();
    if (openId && openId !== "modal-exit") {
      closeModal(openId);
      return;
    }
    if ($("screen-game").classList.contains("hidden")) return;
    openModal("modal-exit");
  }

  function confirmExitYes() {
    if (activeMode === "online" && socket && socket.connected) {
      let done = false;
      const finish = () => { if (!done) { done = true; resetToLobby(); } };
      socket.emit("leaveRoom", finish);
      setTimeout(finish, 1200);
    } else {
      resetToLobby();
    }
  }

  // Double-tap guard for lobby actions that create rooms/matches.
  // Per-action, so leaving a room and immediately starting bots still works.
  const lobbyActionLocks = new Set();
  function withLobbyLock(key, fn) {
    if (lobbyActionLocks.has(key)) return;
    lobbyActionLocks.add(key);
    try { fn(); } finally { setTimeout(() => lobbyActionLocks.delete(key), 600); }
  }

  /* ---------------- INIT & EVENT BINDINGS ---------------- */
  function init() {
    if ($("player-name")) $("player-name").value = prefs.name;
    syncSettingsUI();
    document.querySelectorAll("#format-grid .format-btn").forEach(b =>
      b.setAttribute("aria-pressed", b.classList.contains("active") ? "true" : "false"));
    document.querySelectorAll("#bot-diff-row .pill-choice, #room-bot-diff-row .pill-choice").forEach(b =>
      b.setAttribute("aria-pressed", b.classList.contains("active") ? "true" : "false"));
    if (IS_STANDALONE) updateConnBadge(true, "Offline Room Simulator");

    // Lobby tabs
    on("tab-bots", "click", () => { SFX.tap(); switchLobbyTab("bots"); });
    on("tab-room", "click", () => { SFX.tap(); switchLobbyTab("room"); });

    // Format buttons
    document.querySelectorAll("#format-grid .format-btn").forEach(btn => {
      btn.addEventListener("click", () => {
        SFX.tap();
        prefs.format = btn.dataset.format || "1v1";
        document.querySelectorAll("#format-grid .format-btn").forEach(b => {
          b.classList.toggle("active", b === btn);
          b.setAttribute("aria-pressed", b === btn ? "true" : "false");
        });
      });
    });

    // Bot difficulty (lobby + private-room pickers stay in sync)
    document.querySelectorAll("#bot-diff-row .pill-choice, #room-bot-diff-row .pill-choice").forEach(btn => {
      btn.addEventListener("click", () => {
        SFX.tap();
        prefs.botDiff = btn.dataset.diff || "smart";
        document.querySelectorAll("#bot-diff-row .pill-choice, #room-bot-diff-row .pill-choice")
          .forEach(b => {
            b.classList.toggle("active", b.dataset.diff === prefs.botDiff);
            b.setAttribute("aria-pressed", b.dataset.diff === prefs.botDiff ? "true" : "false");
          });
      });
    });

    // Scoring (both lobby & settings)
    document.querySelectorAll("[data-scoring]").forEach(btn => {
      btn.addEventListener("click", () => { SFX.tap(); applyScoring(btn.dataset.scoring); });
    });

    // Themes (dots & settings)
    document.querySelectorAll("[data-theme]").forEach(btn => {
      btn.addEventListener("click", () => { SFX.tap(); applyTheme(btn.dataset.theme); });
    });

    // Speed
    document.querySelectorAll("#settings-speed-row .pill-choice").forEach(btn => {
      btn.addEventListener("click", () => { SFX.tap(); applySpeed(btn.dataset.speed); });
    });

    // Start local bot match
    on("btn-start-bots", "click", () => withLobbyLock("start-bots", () => {
      SFX.ensure();
      activeMode = "local";
      simRoom = null; // a bot match must not inherit sim-room seats on rematch
      createLocalMatch({
        format: prefs.format,
        scoring: prefs.scoring,
        botDiff: prefs.botDiff,
        playerName: getPlayerName()
      });
    }));

    // Create private room
    on("btn-create-room", "click", () => withLobbyLock("create-room", () => {
      SFX.ensure();
      $("lobby-error").textContent = "";
      if (IS_STANDALONE) {
        createSimRoom();
        return;
      }
      const s = ensureSocket();
      if (!s) { createSimRoom(); return; }
      s.emit("createRoom", {
        name: getPlayerName(),
        format: prefs.format,
        scoring: prefs.scoring,
        speed: prefs.speed,
        clientId: getClientId()
      }, res => {
        if (!res?.ok) { $("lobby-error").textContent = res?.error || "Could not create room."; return; }
        activeMode = "online";
        lsSet("cc_last_room", res.code);
      });
    }));

    // Join private room
    on("btn-join-room", "click", () => withLobbyLock("join-room", () => {
      SFX.ensure();
      $("lobby-error").textContent = "";
      const code = ($("join-code-input")?.value || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
      if (code.length !== 6) { $("lobby-error").textContent = "Enter the 6-character room code."; return; }
      if (IS_STANDALONE) {
        $("lobby-error").textContent = "Online join requires the live Render server. Use Create Room to test offline.";
        return;
      }
      const s = ensureSocket();
      if (!s) { $("lobby-error").textContent = "Server unavailable."; return; }
      s.emit("joinRoom", { name: getPlayerName(), code, clientId: getClientId() }, res => {
        if (!res?.ok) { $("lobby-error").textContent = res?.error || "Could not join room."; return; }
        activeMode = "online";
        lsSet("cc_last_room", res.code);
      });
    }));

    // Copy room code
    on("btn-copy-code", "click", async () => {
      const code = $("waiting-room-code").textContent.trim();
      const ok = await safeCopy(code);
      $("btn-copy-code").textContent = ok ? "Copied!" : code;
      setTimeout(() => { if ($("btn-copy-code")) $("btn-copy-code").textContent = "Copy"; }, 1400);
    });

    // Waiting room host buttons
    on("btn-add-bot", "click", () => {
      SFX.tap();
      if (activeMode === "sim" && simRoom) {
        if (simRoom.players.length >= simRoom.maxPlayers) return;
        const used = new Set(simRoom.players.map(p => p.name.toLowerCase()));
        simRoom.players.push({ id: `bot-${randHex(3)}`, name: pickUniqueBotName(used), isBot: true, botDiff: prefs.botDiff, connected: true });
        renderWaitingRoom();
      } else if (socket) {
        socket.emit("addBot", { difficulty: prefs.botDiff }, res => {
          if (!res?.ok && $("room-error")) $("room-error").textContent = res?.error || "";
        });
      }
    });

    on("btn-swap-team", "click", () => {
      SFX.tap();
      const room = activeMode === "sim" ? simRoom : state;
      if (!room || room.players.length < 2) return;
      const bIdx = room.players.length === 2 ? 0 : 2;
      if (activeMode === "sim") {
        const tmp = simRoom.players[1];
        simRoom.players[1] = simRoom.players[bIdx];
        simRoom.players[bIdx] = tmp;
        renderWaitingRoom();
      } else if (socket) {
        socket.emit("swapSeat", { a: 1, b: bIdx });
      }
    });

    on("btn-start-room", "click", () => withLobbyLock("start-room", () => {
      SFX.ensure();
      $("room-error").textContent = "";
      if (activeMode === "sim" && simRoom) {
        createLocalMatch({
          format: simRoom.format,
          scoring: simRoom.scoring,
          botDiff: prefs.botDiff,
          playerName: getPlayerName(),
          customSeats: simRoom.players
        });
      } else if (socket) {
        socket.emit("startGame", res => {
          if (!res?.ok && $("room-error")) $("room-error").textContent = res?.error || "Could not start.";
        });
      }
    }));

    on("btn-leave-waiting", "click", () => {
      if (activeMode === "online" && socket) socket.emit("leaveRoom", () => resetToLobby());
      else resetToLobby();
    });

    // Game header & dock
    on("btn-exit-game", "click", requestExit);
    on("btn-open-log", "click", () => { SFX.tap(); openLog(); });
    on("last-move-ribbon", "click", () => { SFX.tap(); openLog(); });
    on("btn-open-settings", "click", () => { SFX.tap(); syncSettingsUI(); openModal("modal-settings"); });
    on("lobby-settings-btn", "click", () => { SFX.tap(); syncSettingsUI(); openModal("modal-settings"); });

    on("btn-toggle-sound", "click", () => {
      SFX.enabled = !SFX.enabled;
      lsSet("cc_sound", SFX.enabled ? "1" : "0");
      if (SFX.enabled) SFX.test();
      syncSettingsUI();
    });
    on("toggle-sound", "click", () => {
      SFX.enabled = !SFX.enabled;
      lsSet("cc_sound", SFX.enabled ? "1" : "0");
      if (SFX.enabled) SFX.test();
      syncSettingsUI();
    });
    on("toggle-autodraw", "click", () => {
      SFX.tap();
      prefs.autoDraw = !prefs.autoDraw;
      lsSet("cc_autodraw", prefs.autoDraw ? "1" : "0");
      syncSettingsUI();
      if (prefs.autoDraw && state && isMyTurn() && state.phase === "draw" && !animBusy) {
        lastKnownTurnKey = "";
        renderGame();
      }
    });
    on("btn-test-sound", "click", () => {
      const st = SFX.test();
      if ($("sound-status")) $("sound-status").textContent = `Audio: ${st}`;
    });

    on("btn-my-pile", "click", () => { SFX.tap(); if (state) openVault(state.myPlayerId); });
    on("btn-all-piles", "click", () => { SFX.tap(); if (state) openVault(state.myPlayerId); });

    // Reactions
    on("btn-react-toggle", "click", () => {
      SFX.tap();
      const pop = $("reaction-popover");
      pop.classList.toggle("hidden");
      $("btn-react-toggle").setAttribute("aria-expanded", pop.classList.contains("hidden") ? "false" : "true");
    });
    document.addEventListener("pointerdown", e => {
      const pop = $("reaction-popover");
      if (!pop || pop.classList.contains("hidden")) return;
      if (pop.contains(e.target) || $("btn-react-toggle")?.contains(e.target)) return;
      pop.classList.add("hidden");
      $("btn-react-toggle")?.setAttribute("aria-expanded", "false");
    });
    document.querySelectorAll(".react-emoji-btn").forEach(btn => {
      btn.addEventListener("click", () => actionReact(btn.dataset.emoji));
    });

    // Vault mode switch
    on("vault-mode-stack", "click", () => { vaultMode = "stack"; renderVault(); });
    on("vault-mode-rank", "click", () => { vaultMode = "rank"; renderVault(); });

    on("join-code-input", "input", e => {
      const cleaned = e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, "").slice(0, 6);
      if (e.target.value !== cleaned) e.target.value = cleaned;
    });
    on("join-code-input", "keydown", e => {
      if (e.key === "Enter") { e.preventDefault(); $("btn-join-room")?.click(); }
    });

    // Table tap target when card selected
    on("table-zone", "keydown", e => {
      if ((e.key === "Enter" || e.key === " ") && selectedCardId && isMyTurn() && state?.phase === "play") {
        e.preventDefault();
        actionPlay(selectedCardId, "table", null);
      }
    });
    on("table-zone", "click", () => {
      if (selectedCardId && isMyTurn() && state?.phase === "play") {
        actionPlay(selectedCardId, "table", null);
      }
    });

    // Deck pointer
    bindDeckPointer();

    // Generic modal close buttons & backdrop click
    document.querySelectorAll("[data-close]").forEach(btn => {
      btn.addEventListener("click", () => closeModal(btn.dataset.close));
    });
    ["modal-vault", "modal-log", "modal-settings"].forEach(id => {
      on(id, "click", e => { if (e.target === $(id)) closeModal(id); });
    });

    // Exit confirm
    on("btn-exit-no", "click", () => { SFX.tap(); closeModal("modal-exit"); });
    on("btn-exit-yes", "click", confirmExitYes);

    // Summary actions
    on("btn-summary-lobby", "click", confirmExitYes);
    on("btn-summary-rematch", "click", () => {
      SFX.ensure();
      closeModal("modal-summary");
      if (activeMode === "online" && socket) {
        socket.emit("rematch", res => { if (!res?.ok) showToast(res?.error || "Wait for host"); });
      } else if (localState) {
        createLocalMatch({
          format: localState.format,
          scoring: localState.scoring,
          botDiff: localState.players.find(pl => pl.isBot)?.botDiff || prefs.botDiff,
          playerName: getPlayerName(),
          customSeats: simRoom ? simRoom.players : null
        });
      }
    });

    // Hardware Back button & Escape protection
    window.addEventListener("keydown", e => {
      if (e.key !== "Escape") return;
      if (!$("screen-game").classList.contains("hidden")) { requestExit(); return; }
      const openId = topOpenModalId();
      if (openId) closeModal(openId);
    });
    window.addEventListener("popstate", () => {
      if (!$("screen-game").classList.contains("hidden")) {
        requestExit();
        safePushHistory();
      }
    });
  }

  if (document.readyState === "loading") {
    document.addEventListener("DOMContentLoaded", init);
  } else {
    init();
  }
})();
