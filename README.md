# Cassino Club

A free-to-play, private-room Cassino-style card game prototype.

## Included rules
- Standard 52-card deck, no Jokers.
- 2–4 players; solo/free-for-all, or 2-vs-2 teams (team mode requires 4 players).
- Four cards are dealt to each player and four are placed face-up on the table.
- Players play one card on their turn. If one or more table cards have the same rank, all cards of that rank are captured. Suit/colour does not matter.
- If no same-rank card is on the table, the played card is placed on the table.
- When all players run out of hand cards, four more are dealt to each player until the deck is exhausted.
- House scoring in this prototype: each number card 1–9 = 5 points; A/J/Q/K = 10 points.

## Run locally
1. Install Node.js 18 or newer.
2. In this folder run `npm install`.
3. Run `npm start`.
4. Open http://localhost:3000.

To play with someone on another device over the internet, deploy this Node app to a host that supports persistent WebSocket connections (for example, Render). Share the deployed URL and room code.

## Important prototype limitations
- Rooms are held in server memory. They are lost when the server restarts or redeploys. There is no permanent database, account system, or saved match history.
- This is a casual prototype, not a hardened public service. Anyone who knows a room code may attempt to join before the game starts. Do not enter personal or sensitive information.
- The initial version has no reconnect recovery, anti-cheat hardening, or persistent database.
- Team labels are assigned in join order: players 1 and 3 are Team A; players 2 and 4 are Team B.
- The scoring rule was interpreted as each captured card scoring 5 points for ranks 1–9 and 10 points for A/J/Q/K. Confirm this matches your house rules before a serious game.
