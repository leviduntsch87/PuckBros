# Puck Bros 🏒

A 3D hockey game for the browser: realistic rigged players in full gear (modelled in Blender), a regulation-size rink, physics for skating and the puck, and the main rules of hockey.

## Run it

It's plain HTML and JavaScript ES modules (Three.js is included in `vendor/`), so there's no build step. Serve the folder with any static web server:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. It also works as-is on GitHub Pages. (Opening `index.html` straight from disk won't work: browsers block loading the player models from `file://`.)

## Modes
- **1 v 1, 2 v 2, 3 v 3**: each team also has a goalie. Play as Center, Wing, Forward, Defense, or **Goalie**. You can switch players (E) or take over your goalie (G) at any time.
- **Shootout**: best of 3, then sudden death. You shoot when it's your team's turn and play goalie when it isn't.

## Training Center

Six scored drills, each with bronze, silver and gold medals:

| Drill | What you do |
|---|---|
| Stickhandling Slalom | Weave through 7 gates with the puck, then score on the empty net. Fastest time wins; missed gates and lost pucks add time. |
| Target Practice | 10 pucks. The lit target in the net is worth 300, the others 100, any other goal 50. |
| Passing Lanes | 60 seconds of passing to a teammate who moves between circles on the ice. |
| Speed Lap | Skate through 8 rings around the rink against the clock. |
| Breakaway Challenge | 6 breakaways against the goalie; faster goals score more. |
| Goalie Shot Barrage | You're in net for 15 shots; saves in a row score extra. |

There is also free practice as a shooter (unlimited pucks against the goalie) or as a goalie (a bot shooter keeps coming).

## Accounts, tokens, sticks and leaderboards

- **Accounts:** click the chip at the top of the menu to create an account with an email, player name and password. Accounts are saved in the browser on that device (passwords are stored hashed, never in plain text). Anything you earned as a Guest moves into your new account.
- **Tokens:** you earn them from games (10 for playing, 20 more for a win, plus goals, assists, saves and hits) and from drill medals (new medals give a big bonus).
- **Stick Shop:** spend tokens on stick designs (shaft, graphics, blade and tape colours). Your stick shows on your player, in online parties too.
- **Leaderboards:** time played, goals, assists, points, shots, saves, hits, wins, games, gold medals, tokens earned and every drill's best score. They rank all the accounts on the device.

## Admin portal

Open **`admin.html`** (e.g. http://localhost:8000/admin.html, or `/admin.html` on your GitHub Pages site). The first visit asks you to create an admin PIN, which is stored hashed in that browser.

- **Overview:** account count, games, goals, saves, hits, time on ice, tokens, and top-5 lists.
- **Accounts:** search and sort every account (name, email, created, tokens, record, sticks). Click one to rename it, add, remove or set tokens, give or take sticks, equip a stick, set a new password, reset stats, or delete it. Password hashes are never shown.
- **Players:** the full career stat sheet (GP, W, L, win %, G, A, P, P/GP, shots, shooting %, saves, hits, time on ice, drill medals).
- **Drills, Teams, Sticks:** drill leaderboards, the six teams and the bot name pool, and stick shop ownership and tokens spent.
- **Data:** export the accounts as JSON (with or without passwords) or CSV, import a JSON export from another computer, change the admin PIN.

Accounts are stored per browser, so the portal shows the accounts on the device you open it on. Use Export and Import to gather them in one place. If you forget the admin PIN, remove the `puckbros.admin.v1` entry from the site's local storage in the browser's dev tools.

### Live account sync (optional)

Out of the box, accounts stay on each device. To collect every new account in one place automatically, connect the game to a Google Sheet:

1. Open the Google Sheet that will hold the accounts. Its first row needs these headers: `email, name, created, updated, tokens, earned, owned, stick, games, wins, losses, time, goals, assists, shots, saves, hits, drillRuns, golds, drills`.
2. Click **Extensions → Apps Script**, replace the code with `tools/account-sync/Code.gs`, set `SHEET_ID` in it to your sheet's ID (the long part of the sheet's URL), and save.
3. Click **Deploy → New deployment**, choose **Web app**, set *Execute as* to **Me** and *Who has access* to **Anyone**, then **Deploy** and allow access.
4. Copy the web app URL (`https://script.google.com/macros/s/…/exec`) into `ACCOUNT_SYNC_URL` in `js/core/config.js` and publish the game.

From then on, the game sends each account's player name, email and stats (never the password) to the sheet. It sends one when the account is made, again a few seconds after it changes, and every account on a device once when the game opens. The sign-up form tells players this. The sheet is one row per account, so any admin view that reads it stays up to date.

Note: anyone who reads the game's code can find the web app URL and post rows to the sheet. Deleting an account in `admin.html` doesn't remove its row; delete the row in the sheet as well.

## Online party (play with friends)
1. Click **Online Party** in the main menu, type your name, and click **HOST PARTY**. The game mode, teams, period length, difficulty and rules come from the main menu, and you can still change the mode in the lobby.
2. Click **Copy invite link** and send it to your friends, or just tell them the 5-letter party code. They open the link (or click **Online Party** and type the code) and press **JOIN**.
3. In the lobby, everyone picks their team and position. Friends can play on the same team or against each other.
4. The host clicks **START GAME**. **Bots play every empty spot**, goalies included.

**Public, private, locked:**
- Parties start **private**: only people with the code or link can join.
- Tick **🌐 Public** in the lobby to list your party under **Find public games**, so anyone can join.
- Tick **🔒 Lock party** to stop anyone new from joining.
- As host, you can **Kick** any player from the lobby.

How it works: the host's browser runs the game and streams it to everyone else over a direct peer-to-peer WebRTC connection. To find each other, players send short "here's how to reach me" messages through several free public MQTT message servers at the same time (EMQX, HiveMQ, Mosquitto, Eclipse), so it keeps working when one of them is down. The free PeerJS server is a backup on top of that. Hosts announce public parties on the same message servers. There's no game server to run, so it all works from GitHub Pages. If the host leaves, the party ends. If a guest leaves, a bot takes over their player. Some networks (school Wi-Fi, strict routers, phone hotspots) block direct peer-to-peer links, so a guest tries two routes at once: the direct link and a tunnel that carries the game through those same message servers. Whichever connects first is used, and if the direct link comes up later the party switches to it. Only a network that blocks the message servers too stops online play; the local network party below works without them.

## Local network party (same Wi-Fi, no internet needed)
One computer runs a tiny party server, and everyone on the same Wi-Fi plays through it with a party code.

1. Install [Node.js](https://nodejs.org) on that computer (the free "LTS" version).
2. Download this game: on GitHub click **Code → Download ZIP**, then unzip it.
3. Start the server:
   - **Windows:** double-click `start-lan-party.bat`.
   - **Mac:** right-click `start-lan-party.command` → **Open**.
   - **Any computer:** in a terminal inside the game folder, run `node lan-server.js`.
4. The window shows an address like `http://192.168.1.20:8123/`. Everyone on the same Wi-Fi opens that address in their browser. Phones and tablets can open it too, but you need a keyboard or gamepad to play.
5. Click **Online Party**: one person hosts and everyone else joins with the 5-letter code, exactly like online. **Find public games** lists the public parties on your network.

Keep the server window open while you play. If your computer asks whether to allow Node.js on the network, click **Allow**. Some school or guest Wi-Fi networks stop devices from seeing each other, and then local play can't connect.

## Rules
- Three periods, and the teams switch ends each period. A tie goes to sudden-death **overtime**, then a **shootout**.
- **Face-offs** happen at center ice and at the nearest dot after a stoppage. Time the draw (press Space or F as the puck drops) to win it more often.
- **Offside**, **icing** (not called on a team that is shorthanded), and pucks over the glass.
- Offside, icing, penalties and auto-switch are **off by default**. Turn them on in the main menu.
- After every goal there's a **replay**, slowing down near the goal. Press Space or click to skip it.
- A goalie who freezes the puck stops play.
- **Penalties** (2-minute minors, scaled to the period length): tripping, hooking, boarding, charging, interference, goaltender interference, and delay of game.
  - **Delayed penalty**: play continues until the team that committed the penalty touches the puck.
  - **Power play**: a power-play goal ends the penalty early.
  - **Penalty shot**: awarded instead of a minor when a team can't drop another skater.
- A scoreboard shows shots on goal, penalty clocks, and power plays. There is also a center-hung jumbotron and goal/assist tracking with a box score.

## Physics
- Skating has acceleration, edge carving (sharper turns at low speed; top speed about 8.6 m/s, or 11.6 sprinting), sprinting that uses stamina, backward skating with your facing locked, and hockey stops with ice spray.
- The puck has ice friction, air drag, gravity, and bounces off the boards, glass, posts, and crossbar. Shots are aimed ballistically.
- Players collide with each other using momentum, so body checks can knock players down.
- Goalies are built from collision spheres for the pads, glove, blocker, body, and stick. They react to the shot's predicted path, can drop into the butterfly, catch the puck with the glove, and give up rebounds.

## Controls
| Key | Action |
| --- | --- |
| WASD / arrows | Skate (relative to the camera) |
| Shift | Sprint |
| X (hold) | Skate backwards |
| Q | Hockey stop |
| Space | Shoot. Tap for a wrist shot, hold for a slapshot. While you hold it, a gold target appears on the net and on a mini net by the power bar: W/S move it up and down, A/D move it left and right, then let go to shoot there. Without the puck: body check. Also skips a goal replay. |
| F | Pass toward the teammate you point at. Without the puck: poke check. |
| E / Tab | Switch to the teammate nearest the puck (white ring) |
| R | Cycle through every teammate, goalie included; a bot takes over the one you leave |
| G | Control your goalie: he stays square to the puck and moves on an arc in front of the net (left/right = post to post, up/down = step out or back in). Space = butterfly, F = pass, Q = freeze the puck |
| C | Camera: broadcast, behind the play, or overhead |
| P / Esc | Pause |
| M | Mute |

Gamepads are supported too.

## Players and animation (Blender pipeline)
The skater and goalie are built in Blender by a Python script, `tools/blender/build_players.py`, and exported to `assets/models/skater.glb` and `goalie.glb`. Each model has:
- A full kit: jersey with shoulder yoke, V-neck, striped hem and sleeves, crest and numbers; breezers; striped socks over shin guards; laced skates with holders and steel; gloves; a helmet with visor and chin strap, or a goalie mask with a cage, pads, blocker and trapper.
- A 20-bone skeleton with smooth skin weights, plus a stick bone.
- Clips authored in Blender: `Celebrate` and `Fall` for skaters, `Butterfly` for goalies (from a bent-knee ready stance down to both pads flat on the ice, flared to the sides). Players are drawn life size on the regulation rink.

**Team colours.** Every face of the kit stores a colour slot (primary, secondary, trim, skate black, and so on) in its UVs. The game paints the slots with the colours of whichever team is playing, so one model works for every team (`js/render/players.js`). Skin tone, hair and eye colour vary from player to player.

**Surface texture.** Each face also stores a surface kind (jersey mesh, breezer twill, knit socks, glove and skate leather, hard plastic, goalie pads, carbon stick). The kit materials turn it into fine bump detail and cavity shading from one generated tiling texture, plus broad fabric folds that still read from the broadcast camera.

**Grip.** The gloves are modelled as closed fists. Each frame the hands are turned to the shaft and the arms reach so the fist's grip channel sits on the stick, not the wrist; the bottom hand slides up the shaft when it would run out of arm.

**Animation.** Skating, stickhandling and shooting can't be canned clips: the blade has to be exactly where the physics puts it. `js/render/characters.js` poses the skeleton every frame with two-bone IK (`js/render/rig.js`):
- A skating stride that pushes out on the inside edge and recovers under the hips, crossovers in turns, backward C-cuts, and a two-skate hockey stop.
- Hip sway, a forward lean that grows with speed, and shoulders that counter-rotate.
- A rigid stick with a real 135° lie, whose blade trails the puck and cups it forehand and backhand. Both hands grip the shaft; the bottom hand lets go and swings when you sprint without the puck.
- A wind-up, weight shift and follow-through on shots, with the stick drawn high for slapshots.

**Rebuilding the models** (only needed if you change the script):

```bash
pip install bpy        # Blender as a Python module (Python 3.11+); or use Blender itself
python tools/blender/build_players.py
```

or `blender --background --python tools/blender/build_players.py`. Open `tools/viewer.html` from the local server to inspect the models in every pose and team colour.

## Code layout
| Folder | What's there |
| --- | --- |
| `js/main.js` | Entry point: renderer, camera, menus, HUD and the game loop |
| `js/core/` | Constants, input, audio, accounts and tokens (`profile.js`), stick designs (`gear.js`) |
| `js/game/` | Simulation: game flow and rules, skater/goalie physics, AI, drills, replays |
| `js/net/` | Online and LAN parties (`net.js`) and the relay tunnel (`relay.js`) |
| `js/render/` | Rink, player models and animation (`players.js`, `rig.js`, `characters.js`) |
| `assets/models/` | Player models built by `tools/blender/build_players.py` |
| `tools/` | The Blender build script and a model viewer |
| `vendor/` | Three.js (plus its glTF loader) and PeerJS |
