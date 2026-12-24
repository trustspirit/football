# Matchday Cards

Pick football player cards, build two squads by formation, and watch a simulated 90-minute match — passes, interceptions, shots and goals animated on a pitch.

## Run

No build step. Open `index.html` in a browser, or serve the folder:

```sh
python3 -m http.server 8000
```

Live: https://trustspirit.github.io/football/

Installable as a PWA (works offline after the first visit; tablet/touch friendly — add it to the home screen from Safari/Chrome).

Player photos are loaded at runtime from the Wikipedia / Wikimedia Commons API (internet required; initials are shown as a fallback).

## How it works

- **Squad builder** — build the home team, then the away team. Cards are grouped by position (GK / DEF / MID / FWD); tap a card, target a slot first, or drag a card onto the pitch (mouse or touch — long-press a card on touch screens). Any player can play any slot (out-of-position players get a stat penalty). Search accepts Korean or English names. A filter switches the pool between all players, current players and legends (66 all-time greats such as Pelé, Maradona, Zidane, Maldini, Yashin, Cha Bum-kun and Park Ji-sung, rated at their peak); auto-fill follows the filter, so it can build an all-legends XI. Each team picks tactics (mentality, style, press), and up to 6 squads can be saved on the device and loaded again.
- **Players** — attack / passing / defending plus pace, dribbling, physical (aerial, strength) and kicking (set pieces, long shots). Good dribblers take defenders on: a won duel gains ground (and sometimes a foul), a lost one gives the ball to the tackler. Pace decides through balls and running speed on the pitch, physical decides aerial duels, kicking decides free kicks, corners and long-range shots.
- **Engine** (`js/sim.js`) — a pure, seeded function that turns two lineups into a list of events. Passes come in kinds (short, through ball, long ball, switch, cross, cut-back, goalkeeper punt) and shots too (inside the box, long-range, header or volley after a cross), each with its own success odds. Attacks build forward: shots only come from the attacking half, players in the final third rarely play it all the way back, and a clear chance (through ball in behind, beating a man in the box, a late run onto a cut-back) is met with a shot or a take-on. Wide players run down the line and deliver crosses or cut-backs. Each player has a shooting skill (open-play shots, penalties) and a free-kick skill (direct free kicks, set-piece delivery). Fouls bring free kicks (direct shots over a wall, or deliveries into the box), penalties, yellow and red cards (a sent-off player is gone for the rest of the match). Each match has a (fictional) referee whose strictness sets how many fouls are given and how many cards come out; booked players go in more carefully. Runs in behind can be flagged offside (now and then a goal is ruled out), shots can hit the woodwork, and parries or rebounds off the frame give second chances. Late on, a team that is behind throws men forward while the leader sits back and slows the game down, and every player has a form on the day. The result screen shows xG and a momentum chart. Corners come from blocked shots, parries and cleared crosses. Formation line strength and tactics trade off against each other. Each half gets stoppage time (45+2, 90+4), and every player gets a 0–10 match rating with a man of the match.
- **Options** (설정) — *stamina & substitutions* (off by default): players tire over the match (strong players last longer), each team can name a 5-player bench, and tired players are replaced automatically from the hour mark (max 5). *Sound* (on by default, mute button on the match screen): whistle, ball strikes and crowd, synthesised with WebAudio — no audio files.
- **Playback** (`js/match.js`) — physics in pitch meters on a `requestAnimationFrame` loop. Players are steering agents (max speed, acceleration, separation) holding a team shape that follows the ball, pressing the carrier and making runs. The ball is dribbled, rolls with grass friction on ground passes, flies in an arc with a shadow on lofted ones, bounces and rolls after lofted balls, leaves a trail on hard shots, and keepers dive, catch or parry. Set pieces are staged (wall, penalty spot, crowded box), fouled players go down and the referee shows cards. The match screen fits a single viewport in landscape and portrait, and everything moves with GPU-composited transforms.
- **Broadcast view** (`js/view*.js`, `js/scenes.js`, `js/looks.js`; a setting, off by default and still being built) — an Engine 2 match watched from the main stand instead of from above, kick-off to final whistle (about 15 minutes, or 2× and 4×; or *하이라이트만*: its shots only). The match is computed first (about 0.1 s) and cut into pieces that join without a trace, the next one prepared a few milliseconds a frame while this one plays; paper covers what is left out (the way back to the kick-off, half-time, long waits). A goal is celebrated, each player in his own way, and shown once more from behind it; half-time puts the score and a few numbers on the paper. Held sideways the picture takes the whole width, with the last line of the log and the controls under it. Drawn on one canvas without a library: 3D skeletons whose feet stay planted and whose feet, hands and heads meet the ball, a ball with height that rolls from touch to touch in a dribble, stands with a crowd, and every card's own skin, hair, beard and height. It lowers its resolution by itself when a device cannot keep up, *성능 표시* writes frames a second and drawing time on the picture, and if it ever fails the match goes on in the usual screen from the same moment. The match itself is the same either way. The men are one body modelled in Blender and drawn with WebGL (`js/view-figure.js`; *입체 선수* switches back to the drawn ones, which also stand in where there is no WebGL 2). From the result, *골 다시 보기* shows the goals once more.

### The men of the broadcast view

`js/view-mesh.js` is made by `tools/men.py` in [Blender](https://www.blender.org/), out of Blender Studio's [Human Base Meshes](https://www.blender.org/download/demo-files/) (CC0). To change a man's build or his kit, edit the script and run:

```sh
blender -b -Y --factory-startup --python tools/men.py -- path/to/human_base_meshes_bundle.blend
```

## Test

```sh
node --test
```

Engine 2 has two more reports: `node tests/e2-metrics.js` (match numbers against real-football ranges) and `node tests/e2-sense.js` (scenes that make no football sense — a corner straight after a corner, a man in front of goal running the ball to the corner flag — with the seed and time of each). The ⚑ button on the match screen marks the moment on screen as odd; its text (also copied to the clipboard) replays that exact moment with `node tests/e2-replay.js '<text>'`.

Ratings are rough illustrative numbers, not official data.
