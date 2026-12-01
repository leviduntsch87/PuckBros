# Puck Bros 🏒

A 3D hockey game for the browser: cel-shaded cartoon players in full gear, a regulation-size rink, physics for skating and the puck, and the main rules of hockey.

## Run it

It's plain HTML and JavaScript ES modules (Three.js is included in `vendor/`), so there's no build step. Serve the folder with any static web server:

```bash
python3 -m http.server 8000
```

Then open http://localhost:8000. It also works as-is on GitHub Pages.

## Modes
- **1 v 1, 2 v 2, 3 v 3**: each team also has a goalie. Play as Center, Wing, Forward, Defense, or **Goalie**. You can switch players (E) or take over your goalie (G) at any time.
- **Shootout**: best of 3, then sudden death. You shoot when it's your team's turn and play goalie when it isn't.

## Rules
- Three periods, and the teams switch ends each period. A tie goes to sudden-death **overtime**, then a **shootout**.
- **Face-offs** happen at center ice and at the nearest dot after a stoppage. Time the draw (press Space or F as the puck drops) to win it more often.
- **Offside**, **icing** (not called on a team that is shorthanded), and pucks over the glass.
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
| Space | Shoot. Tap for a wrist shot, hold for a slapshot. Hold a direction to pick a post. Without the puck: body check. |
| F | Pass toward the teammate you point at. Without the puck: poke check. |
| E / Tab | Switch player |
| G | Control your goalie (Space = butterfly, F = pass, Q = freeze the puck) |
| C | Camera: broadcast, behind the play, or overhead |
| P / Esc | Pause |
| M | Mute |

Gamepads are supported too.
