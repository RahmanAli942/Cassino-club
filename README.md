# Cassino Club — Daketi Edition

A completely free-to-play, private-room **Pakistani Daketi / Cassino** multiplayer card game built with Node.js, Express, and Socket.IO. Ready to deploy directly on **Render**. No money, betting, coins, deposits, or payment features.

## What's New in v2.0
- **Pure Pakistani Daketi rules**
  - Draw 1 card from the deck on your turn, then play 1 card (keeps your turn when you capture, steal, or self-stack while the deck still has cards).
  - **Top-Group Only Daketi Steal:** matching an opponent's exposed top card steals **only** the contiguous matching-rank cards at the top of their pile. Cards underneath stay safe!
  - **Self-Stacking onto My Pile:** play a matching-rank card onto your own pile to increase the top group and keep your turn.
  - **Final Round:** once the deck hits 0, players play 1 card per turn alternating until hands are empty (no extra turns). Leftover table cards go to the last capturer.
  - **Zero match hints:** no glow recommendations, so you can genuinely miss shots!
- **Modes & Bots:** `1v1`, `1v1v1`, `2v2` (teams with teammate-steal protection & combined scores), and `1v1v1v1` — both in **instant local Play vs Bots** and **online Private Rooms** (hosts can also add/remove Casual, Smart, or Pro bots and swap 2v2 teams!).
- **Modern Mobile-First UI:**
  - Relocated **My Pile** inside the felt table with a dedicated two-row bottom dock (no overlapping cards).
  - **Burgundy Lounge** (default), **Emerald Classic**, and **Royal Sapphire** felt themes.
  - **Jumbo-index playing cards** with underlined `6`/`9` and custom vector `J`/`Q`/`K`/`A` emblems.
  - **Collected Cards Vault** showing Pinned Top Card Spotlight, two-band Stack Order (`Exposed Top Group` vs `Protected Underneath`), and `By Rank` view.
  - **Pointer Drag-and-Drop + Tap targeting**, smooth staggered animations (`Slow` / `Normal` / `Fast`), Last-Move ribbon + Match Log drawer, quick reactions, synthesized Web Audio SFX + Test Sound, and **Yes / No exit & back-button protection**.
- **Multiplayer Polish (Render Ready):**
  - Cryptographically shuffled 52-card deck (`crypto.randomBytes`), collision-safe 6-char room codes, reconnect recovery, server-side bot takeover if someone disconnects mid-game, host rematch button, and `/health` endpoint.
  - Host-selectable scoring: **Standard 5/10** (default: A/J/Q/K = 10, 2–10 = 5) or **Classic Daketi Bonus** (`A = 20, 10/J/Q/K = 10, 2–9 = 5`).

## Files Structure
- `package.json` — Dependencies & Render start script (`node server.js`, Node >= 18)
- `server.js` — Express static server, Socket.IO multiplayer & authoritative Daketi engine
- `public/index.html` — Lobby, tabletop, Vault, Log, Settings, Exit & End-of-Match modals
- `public/style.css` — Responsive felt themes, jumbo cards, animations, pointer-safe FX layers
- `public/app.js` — Local instant bot engine + live Socket.IO multiplayer client, drag-and-drop & SFX
- `README.md` — Documentation

## Run Locally
1. Install Node.js 18 or newer.
2. Run `npm install`.
3. Run `npm start`.
4. Open `http://localhost:3000`.

## Deploy on Render
1. Push all files to your GitHub repository (`RahmanAli942/Cassino-club`).
2. Render Web Service settings:
   - **Build Command:** `npm install`
   - **Start Command:** `npm start`
   - **Health Check Path (optional):** `/health`
3. If **Auto-Deploy** is enabled, pushing updates redeploys automatically. Note that rooms are held in memory, so redeploys clear active matches.

## Free-to-Play Note
Made purely for fun with friends. No real money, gambling, betting, deposits, or withdrawals.
