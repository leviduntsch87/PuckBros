import { RINK, GOAL, DOTS, PUCK, G, TEAMS, FIRST_NAMES, LAST_NAMES, clamp, rand, angleTo, wrapAngle, netDepth } from '../core/constants.js';
import { Puck, boardContact } from './physics.js';
import { Skater, Goalie, emptyInput } from './player.js';
import { createSkaterModel, createGoalieModel, createPuckModel } from '../render/characters.js';
import { runTeamAI, shooterAI } from './ai.js';
import { Replay } from './replay.js';
import { createDrill, drillById } from './drills.js';

const STEP = 1 / 120;

const DIFFICULTY = {
  easy: {
    sk: { speed: 0.9, accel: 0.88, agility: 0.9, shot: 0.9, acc: 0.55, poke: 0.6 },
    ai: { think: 0.4, aggr: 0.6, shootiness: 0.8, aimErr: 0.35 },
    gk: { react: 0.32, move: 0.85, speed: 0.85, reach: 0.85, catch: 0.45 },
    faceoff: 0.4,
  },
  normal: {
    sk: { speed: 0.97, accel: 0.98, agility: 1, shot: 1, acc: 0.75, poke: 0.8 },
    ai: { think: 0.26, aggr: 0.9, shootiness: 1, aimErr: 0.22 },
    gk: { react: 0.27, move: 1, speed: 1, reach: 1, catch: 0.55 },
    faceoff: 0.5,
  },
  hard: {
    sk: { speed: 1.03, accel: 1.08, agility: 1.08, shot: 1.05, acc: 0.9, poke: 0.95 },
    ai: { think: 0.15, aggr: 1.2, shootiness: 1.15, aimErr: 0.12 },
    gk: { react: 0.19, move: 1.1, speed: 1.12, reach: 1.08, catch: 0.7 },
    faceoff: 0.58,
  },
};
const USER_TEAM = {
  sk: { speed: 1, accel: 1, agility: 1, shot: 1, acc: 0.8, poke: 0.85 },
  ai: { think: 0.22, aggr: 0.9, shootiness: 1, aimErr: 0.2 },
  gk: { react: 0.25, move: 1.0, speed: 1.0, reach: 1, catch: 0.58 },
};

const ROLES = { 1: ['C'], 2: ['F', 'D'], 3: ['C', 'W', 'D'] };
const ROLE_ORDER = { C: 0, F: 0, S: 0, W: 1, D: 2 };

export class Game {
  constructor(scene, settings, hooks) {
    this.scene = scene;
    this.settings = settings;
    this.hooks = hooks; // { message, sound, intermission, gameOver, replay }
    this.replay = new Replay(this);
    // training: one skater, both goalies, endless pucks
    this.training = settings.mode === 'training';
    this.replays = settings.replays !== false && !this.training;
    this.rules = this.training ? { offside: false, icing: false, penalties: false } : { offside: settings.offside, icing: settings.icing, penalties: settings.penalties };
    this.diff = DIFFICULTY[settings.difficulty] || DIFFICULTY.normal;
    this.teams = [TEAMS[settings.home], TEAMS[settings.away]];
    this.time = 0;
    this.acc = 0;
    this.events = [];
    this.attackDir = [1, -1];
    this.score = [0, 0];
    this.shots = [0, 0];
    this.period = 1;
    this.periodLen = settings.periodLen;
    this.clock = this.periodLen;
    this.penaltyLen = Math.max(20, Math.round((120 * this.periodLen) / 1200));
    this.penalties = [];
    this.delayedPenalty = null;
    this.pendingPenaltyShot = null;
    this.state = 'init';
    this.stateT = 0;
    this.autoGoalie = false;
    this.models = [];
    this.goalLog = [];
    this.so = null;
    this.paused = false;
    this.excitement = 0;
    this.online = !!settings.online;

    const drillDef = this.training && settings.drill ? drillById(settings.drill) : null;
    const size = drillDef ? drillDef.size : settings.mode === '1v1' || settings.mode === 'training' ? 1 : settings.mode === '2v2' ? 2 : 3;
    this.teamSize = size;
    this.skaters = [];
    let usedNumbers = new Set();
    for (let t = 0; t < 2; t++) {
      ROLES[size].forEach((role, i) => {
        let num;
        do num = 2 + Math.floor(Math.random() * 97);
        while (usedNumbers.has(num));
        usedNumbers.add(num);
        let info = {
          name: FIRST_NAMES[(Math.random() * FIRST_NAMES.length) | 0] + ' ' + LAST_NAMES[(Math.random() * LAST_NAMES.length) | 0],
          number: num,
          leftShot: Math.random() < 0.6,
        };
        // online games share one roster so every screen shows the same players
        if (settings.roster) info = settings.roster.skaters[this.skaters.length];
        const sk = new Skater(this, t, i, role, info);
        sk.model = createSkaterModel(this.teams[t], num, info.leftShot);
        scene.add(sk.model.root);
        this.skaters.push(sk);
      });
    }
    this.goalies = [0, 1].map((t) => {
      const gname = settings.roster ? settings.roster.goalies[t] : FIRST_NAMES[(Math.random() * FIRST_NAMES.length) | 0] + ' ' + LAST_NAMES[(Math.random() * LAST_NAMES.length) | 0];
      const g = new Goalie(this, t, { name: gname });
      g.model = createGoalieModel(this.teams[t]);
      scene.add(g.model.root);
      return g;
    });
    this.puck = new Puck();
    this.puckModel = createPuckModel();
    scene.add(this.puckModel.group, this.puckModel.shadow);

    // Humans: one for single player, several in an online party. Everyone else is a bot.
    // { id, name, team, homePos, entity, ui, basis, lastPress }
    const hs = settings.humans || [{ id: 'local', name: 'You', team: 0, pos: settings.position }];
    this.humans = hs.map((h) => ({ id: h.id, name: h.name, team: h.team, homePos: h.pos, stick: h.stick || null, entity: null, ui: null, basis: null, lastPress: -10, stats: { g: 0, a: 0, sog: 0, sa: 0, ga: 0, hits: 0 } }));
    this.local = this.humans.find((h) => h.id === (settings.localId || 'local')) || null;
    this.assignAllHome();
    // each human's own stick goes on their player
    for (const h of this.humans) {
      if (!h.stick) continue;
      const sk = this.skaters.find((s) => s.team === h.team && s.role === h.homePos) || this.skaters.find((s) => s.team === h.team);
      if (sk) sk.model.setStick(h.stick);
    }
  }

  // ------------------------------------------------------------ who controls what
  get controlled() {
    return this.local ? this.local.entity : null;
  }
  get userTeam() {
    return this.local ? this.local.team : 0;
  }
  humansOn(team) {
    return this.humans.filter((h) => h.team === team);
  }
  rosterData() {
    return {
      skaters: this.skaters.map((s) => ({ name: s.name, number: s.number, leftShot: s.leftShot })),
      goalies: this.goalies.map((g) => g.name),
    };
  }
  setControlFor(h, p) {
    if (!h) return;
    if (this.demo) p = null;
    if (p && p.controlledBy && p.controlledBy !== h) return false; // another human has them
    if (h.entity && h.entity !== p) {
      // a bot takes over the player you leave, starting from a clean slate
      const old = h.entity;
      old.controlled = false;
      old.controlledBy = null;
      if (!old.isGoalie) {
        old.input = emptyInput();
        old.aimPt = null;
        old.charge = 0;
        if (old.ai) old.ai.plan = null;
      }
    }
    h.entity = p || null;
    if (p) {
      p.controlled = true;
      p.controlledBy = h;
    }
    return true;
  }
  setControl(p) {
    this.setControlFor(this.local, p);
  }
  // put a human back on their chosen position (or the closest free thing to it)
  assignHome(h) {
    const free = (e) => e && (!e.controlledBy || e.controlledBy === h);
    const g = this.goalies[h.team];
    let target = null;
    if (h.homePos === 'G' && free(g) && g.active) target = g;
    if (!target) target = this.skaters.find((s) => s.team === h.team && s.role === h.homePos && s.canPlay() && free(s));
    if (!target) target = this.skaters.find((s) => s.team === h.team && s.canPlay() && free(s));
    if (!target && free(g) && g.active) target = g;
    this.setControlFor(h, target);
  }
  assignAllHome() {
    for (const h of this.humans) this.setControlFor(h, null);
    // goalies first so a human who picked G gets the net
    const order = [...this.humans].sort((a, b) => (b.homePos === 'G') - (a.homePos === 'G'));
    for (const h of order) this.assignHome(h);
  }

  dispose() {
    if (this.drill) this.drill.dispose();
    for (const s of this.skaters) this.scene.remove(s.model.root);
    for (const g of this.goalies) this.scene.remove(g.model.root);
    this.scene.remove(this.puckModel.group, this.puckModel.shadow);
  }

  start() {
    if (this.training && this.settings.drill) {
      this.drill = createDrill(this, this.settings.drill);
      this.drill.start();
    } else if (this.training) {
      this.startTraining();
    } else if (this.settings.mode === 'shootout') {
      this.period = 5;
      this.startShootout();
    } else {
      this.startPeriod();
    }
  }

  // ------------------------------------------------------------ helpers
  // teams with a human get the friendly tuning; all-bot teams use the chosen difficulty
  hasHumans(team) {
    return this.humans.some((h) => h.team === team);
  }
  skillFor(team) {
    return this.hasHumans(team) ? USER_TEAM.sk : this.diff.sk;
  }
  goalieSkillFor(team) {
    return this.hasHumans(team) ? USER_TEAM.gk : this.diff.gk;
  }
  aiTuning(team) {
    return this.hasHumans(team) ? USER_TEAM.ai : this.diff.ai;
  }
  goalieDefending(attackingTeam) {
    return this.goalies[1 - attackingTeam];
  }
  canShoot() {
    return this.state === 'play' || this.state === 'so_attempt';
  }
  onIceCount(team) {
    return this.skaters.filter((s) => s.team === team && s.onIce()).length;
  }
  openness(m) {
    let d = 8;
    for (const o of this.skaters) {
      if (o.team === m.team || !o.onIce()) continue;
      d = Math.min(d, Math.hypot(o.x - m.x, o.z - m.z));
    }
    return d;
  }
  laneBlocked(x1, z1, x2, z2, team, width) {
    const dx = x2 - x1;
    const dz = z2 - z1;
    const L2 = dx * dx + dz * dz || 1;
    for (const o of this.skaters) {
      if (o.team === team || !o.onIce()) continue;
      const t = clamp(((o.x - x1) * dx + (o.z - z1) * dz) / L2, 0, 1);
      if (t <= 0.02 || t >= 0.98) continue;
      const px = x1 + dx * t;
      const pz = z1 + dz * t;
      if (Math.hypot(o.x - px, o.z - pz) < width) return true;
    }
    return false;
  }
  message(text, sub = '', color = '#fff', dur = 2) {
    this.hooks.message(text, sub, color, dur);
  }
  sound(name, opts) {
    this.hooks.sound(name, opts);
  }

  // FIFA-style: the teammate E would switch to (the free one closest to the puck)
  switchTarget(h = this.local) {
    if (!h || !h.entity || h.entity.isGoalie || (h.entity.hasPuck && h.entity.hasPuck())) return null;
    let best = null;
    let bd = Infinity;
    for (const s of this.skaters) {
      if (s.team !== h.team || !s.canPlay() || s === h.entity || s.controlledBy) continue;
      const d = Math.hypot(s.x - this.puck.x, s.z - this.puck.z);
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    return best;
  }

  // R: step through every teammate in turn (goalie last); a bot takes over whoever you leave
  cyclePlayer(h = this.local) {
    if (!h || this.state.startsWith('so_') || this.training) return;
    const cur = h.entity;
    if (cur && !cur.isGoalie && cur.hasPuck()) return;
    const list = this.skaters.filter((s) => s.team === h.team && s.canPlay()).sort((p, q) => ROLE_ORDER[p.role] - ROLE_ORDER[q.role]);
    const g = this.goalies[h.team];
    if (g.active) list.push(g);
    const i = list.indexOf(cur);
    for (let k = 1; k <= list.length; k++) {
      const next = list[(i + k) % list.length];
      if (next === cur) return;
      if (!next.controlledBy) {
        this.setControlFor(h, next);
        return;
      }
    }
  }

  switchPlayer(h = this.local) {
    if (!h || this.training) return;
    const cur = h.entity;
    const mates = this.skaters.filter((s) => s.team === h.team && s.canPlay() && s !== cur && !s.controlledBy);
    if (!mates.length) return;
    // prefer the teammate closest to the puck
    mates.sort((a, b) => Math.hypot(a.x - this.puck.x, a.z - this.puck.z) - Math.hypot(b.x - this.puck.x, b.z - this.puck.z));
    if (cur && !cur.isGoalie && cur.hasPuck()) return;
    this.setControlFor(h, mates[0]);
  }
  toggleGoalie(h = this.local) {
    if (!h || this.state.startsWith('so_') || this.training) return;
    if (h.entity && h.entity.isGoalie) {
      const sk =
        this.skaters.find((s) => s.team === h.team && s.canPlay() && !s.controlledBy && s.role === h.homePos) ||
        this.skaters.find((s) => s.team === h.team && s.canPlay() && !s.controlledBy);
      if (sk) this.setControlFor(h, sk);
    } else {
      this.setControlFor(h, this.goalies[h.team]);
    }
  }

  // ------------------------------------------------------------ flow
  startPeriod() {
    this.clock = this.period >= 4 ? Math.min(this.periodLen, 300) : this.periodLen;
    const label = this.period <= 3 ? `PERIOD ${this.period}` : 'OVERTIME';
    this.message(label, this.period === 4 ? 'Sudden death — next goal wins!' : 'Face-off at center ice', '#ffd54f', 2.2);
    this.setupFaceoff({ x: 0, z: 0 });
  }

  periodLabel() {
    if (this.replica) return this.label || 'P1';
    if (this.drill) return 'DRILL';
    if (this.training) return 'TRAINING';
    if (this.state.startsWith('so_') || this.period === 5) return this.settings.mode === 'shootout' ? 'SHOOTOUT' : 'SO';
    if (this.pendingPenaltyShot || this.penaltyShotActive) return 'PEN SHOT';
    return this.period <= 3 ? `P${this.period}` : 'OT';
  }

  endPeriod() {
    this.state = 'intermission';
    this.sound('horn');
    this.penaltyShotActive = false;
    const tied = this.score[0] === this.score[1];
    if (this.period < 3) {
      this.hooks.intermission(this, `End of Period ${this.period}`, () => {
        this.period++;
        this.attackDir = [-this.attackDir[0], -this.attackDir[1]];
        this.startPeriod();
      });
    } else if (this.period === 3 && tied) {
      this.hooks.intermission(this, 'End of Regulation — Tied!', () => {
        this.period = 4;
        this.attackDir = [-this.attackDir[0], -this.attackDir[1]];
        this.startPeriod();
      });
    } else if (this.period === 4 && tied) {
      this.hooks.intermission(this, 'Overtime solves nothing...', () => {
        this.period = 5;
        this.startShootout();
      });
    } else {
      this.endGame();
    }
  }

  endGame() {
    this.state = 'gameover';
    this.sound('horn');
    this.hooks.gameOver(this);
  }

  setupFaceoff(dot) {
    this.replay.clear();
    this.state = 'faceoff';
    this.stateT = 1.7;
    this.faceoffDot = dot;
    this.delayedPenalty = null;
    const puck = this.puck;
    puck.reset(dot.x, dot.z, 1.1);
    for (const g of this.goalies) {
      g.active = true;
      g.visible = true;
      g.reset();
    }
    for (let t = 0; t < 2; t++) {
      const a = this.attackDir[t];
      const face = a > 0 ? Math.PI / 2 : -Math.PI / 2;
      const list = this.skaters.filter((s) => s.team === t && s.onIce()).sort((p, q) => ROLE_ORDER[p.role] - ROLE_ORDER[q.role]);
      const awayFromBoards = dot.z === 0 ? (t === 0 ? 1 : -1) : -Math.sign(dot.z);
      list.forEach((sk, i) => {
        let x;
        let z;
        if (i === 0) {
          x = dot.x - a * 1.35; // blades meet on the dot
          z = dot.z;
        } else if (sk.role === 'D') {
          x = dot.x - a * 5.5;
          z = dot.z + (i % 2 ? 2.4 : -2.4) * (dot.z === 0 ? 1 : 0.6);
        } else {
          x = dot.x - a * 1.6;
          z = dot.z + awayFromBoards * 3.6;
        }
        const c = boardContact(x, z, 1.0);
        if (c) {
          x += c.nx * c.pen;
          z += c.nz * c.pen;
        }
        sk.state = 'skate';
        sk.teleport(x, z, face);
        // the centers bend right down over the dot; everyone else sets in a ready crouch
        sk.drawPose = i === 0 ? 1 : 0.55;
        sk.input = emptyInput();
        sk.ai.plan = null;
      });
    }
    // a lone human on a team takes the draw; with several humans everyone keeps their spot
    for (let t = 0; t < 2; t++) {
      const hs = this.humansOn(t);
      if (hs.length !== 1 || !this.settings.autoSwitch || !hs[0].entity || hs[0].entity.isGoalie) continue;
      const c = this.skaters.filter((s) => s.team === t && s.onIce()).sort((p, q) => ROLE_ORDER[p.role] - ROLE_ORDER[q.role])[0];
      if (c) this.setControlFor(hs[0], c);
    }
    this.prevPuckX = dot.x;
  }

  dropPuck() {
    const puck = this.puck;
    const centers = [0, 1].map((t) =>
      this.skaters.filter((s) => s.team === t && s.onIce()).sort((p, q) => ROLE_ORDER[p.role] - ROLE_ORDER[q.role])[0]
    );
    const h0 = this.hasHumans(0);
    const h1 = this.hasHumans(1);
    let p0 = h0 === h1 ? 0.5 : h0 ? 1 - this.diff.faceoff : this.diff.faceoff;
    // a human center who times the draw (Space/F as the puck drops) gets a big edge
    for (let t = 0; t < 2; t++) {
      const hc = centers[t] && centers[t].controlledBy;
      if (!hc) continue;
      const timed = this.time - hc.lastPress < 0.45;
      p0 += (t === 0 ? 1 : -1) * (timed ? 0.3 : -0.08);
    }
    p0 = clamp(p0, 0.05, 0.95);
    const winTeam = Math.random() < p0 ? 0 : 1;
    const winner = centers[winTeam];
    const loser = centers[1 - winTeam];
    puck.y = 0;
    this.state = 'play';
    this.sound('drop');
    if (!winner) return;
    if (loser) loser.pickupCD = 0.6;
    // draw it back to a teammate, or keep it
    const mates = this.skaters.filter((s) => s.team === winTeam && s.onIce() && s !== winner);
    if (mates.length) {
      const m = mates.reduce((b, s) => (Math.hypot(s.x - puck.x, s.z - puck.z) < Math.hypot(b.x - puck.x, b.z - puck.z) ? s : b));
      const d = Math.hypot(m.x - puck.x, m.z - puck.z) || 1;
      puck.vx = ((m.x - puck.x) / d) * 7;
      puck.vz = ((m.z - puck.z) / d) * 7;
      puck.passTarget = m;
      puck.passTime = this.time;
      winner.pickupCD = 0.5;
      puck.touch(winner);
    } else {
      puck.holder = winner;
      puck.touch(winner);
    }
    if (this.online) this.message('', `${this.teams[winTeam].short} win the face-off`, '#fff', 1);
    else this.message('', winTeam === this.userTeam ? 'Face-off won!' : 'Face-off lost', '#fff', 1);
  }

  whistle(reason, dot, sub = '') {
    if (this.drill) {
      if (this.state === 'play') this.drill.onWhistle(reason);
      return;
    }
    if (this.training) return this.trainingStop(reason === 'WHISTLE' ? 'SAVE!' : reason, sub);
    if (this.state !== 'play') return;
    this.state = 'whistle';
    this.stateT = 2.0;
    this.sound('whistle');
    this.pendingDot = dot;
    if (this.delayedPenalty) {
      const dp = this.delayedPenalty;
      this.delayedPenalty = null;
      const fd = this.assessPenalty(dp);
      this.pendingDot = fd;
      if (reason === 'DELAYED PENALTY') {
        reason = 'PENALTY';
        sub = `${this.teams[dp.offender.team].short} #${dp.offender.number} — ${dp.type}`;
      }
    }
    this.message(reason, sub, '#ffffff', 2);
    this.puck.holder = null;
  }

  nearestDot(x, z) {
    const dots = [{ x: 0, z: 0 }];
    for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
      dots.push({ x: sx * DOTS.END_X, z: sz * DOTS.Z }, { x: sx * DOTS.NEUTRAL_X, z: sz * DOTS.Z });
    }
    return dots.reduce((b, d) => (Math.hypot(d.x - x, d.z - z) < Math.hypot(b.x - x, b.z - z) ? d : b));
  }
  defensiveDot(team, z) {
    return { x: -this.attackDir[team] * DOTS.END_X, z: (Math.sign(z) || 1) * DOTS.Z };
  }

  // ------------------------------------------------------------ penalties
  callPenalty(offender, type, victim) {
    if (!this.rules.penalties || this.state !== 'play' || offender.isGoalie) return;
    if (this.delayedPenalty) return;
    const puck = this.puck;
    const offTeam = offender.team;
    const dp = { offender, type, victim };
    const theyHaveIt = (puck.holder && puck.holder.team === offTeam) || (puck.goalieHolder && puck.goalieHolder.team === offTeam);
    if (theyHaveIt) {
      this.delayedPenalty = dp;
      this.whistle('PENALTY', this.defensiveDot(offTeam, puck.z), `${this.teams[offTeam].short} #${offender.number} — ${type}`);
    } else {
      this.delayedPenalty = dp;
      this.sound('ref');
      this.message('DELAYED PENALTY', `${this.teams[offTeam].short} #${offender.number} — ${type}`, '#ffeb3b', 2);
    }
  }

  assessPenalty(dp) {
    const team = dp.offender.team;
    const minOnIce = Math.ceil(this.teamSize / 2);
    dp.offender.stats.pim += 2;
    if (this.onIceCount(team) - 1 < minOnIce) {
      this.pendingPenaltyShot = { team: 1 - team, shooter: dp.victim && !dp.victim.isGoalie ? dp.victim : null, type: dp.type };
      return this.defensiveDot(team, this.puck.z);
    }
    const sk = dp.offender;
    if (sk.hasPuck()) this.puck.holder = null;
    sk.state = 'box';
    sk.visible = true;
    sk.teleport(team === 0 ? -1.7 : 1.7, -(RINK.HW + 1.3), 0);
    sk.state = 'box';
    this.penalties.push({ player: sk, team, type: dp.type, time: this.penaltyLen });
    if (sk.controlledBy) {
      const h = sk.controlledBy;
      const other = this.skaters.find((s) => s.team === team && s.canPlay() && !s.controlledBy);
      this.setControlFor(h, other || null);
    }
    return this.defensiveDot(team, this.puck.z);
  }

  releasePenalty(p) {
    this.penalties.splice(this.penalties.indexOf(p), 1);
    const sk = p.player;
    sk.state = 'skate';
    sk.teleport(p.team === 0 ? -1.7 : 1.7, -(RINK.HW - 1.2), 0);
    // anyone left without a player (or who wants their own position back) takes this one
    for (const h of this.humansOn(sk.team)) {
      if (sk.controlledBy) break;
      if (!h.entity || (!this.settings.autoSwitch && h.homePos === sk.role && !h.entity.isGoalie)) this.setControlFor(h, sk);
    }
  }

  // ------------------------------------------------------------ goals & shots
  registerShotOnGoal(goalie, puck) {
    if (puck.sogCounted || !puck.shooter || puck.shooter.team === goalie.team) return false;
    const s = goalie.netSide;
    if (puck.vx * s <= 0) return false;
    const t = (s * RINK.GOAL_X - puck.x) / puck.vx;
    const z = puck.z + puck.vz * t;
    const y = puck.y + puck.vy * t - 0.5 * G * t * t;
    if (Math.abs(z) < GOAL.HW + 0.05 && y < GOAL.H + 0.05) {
      puck.sogCounted = true;
      if (!this.so) this.shots[puck.shooter.team]++;
      puck.shooter.stats.sog++;
      goalie.stats.saves++;
      if (puck.shooter.controlledBy) puck.shooter.controlledBy.stats.sog++;
      if (goalie.controlledBy) goalie.controlledBy.stats.sa++;
      return true;
    }
    return false;
  }

  // NHL-style goal light: the goal mouth glows green with a target where it went in
  goalFx() {
    const p = this.puck;
    this.events.push({ type: 'goalfx', side: Math.sign(p.x) || 1, y: clamp(p.y, 0.04, GOAL.H - 0.04), z: clamp(p.z, -GOAL.HW + 0.04, GOAL.HW - 0.04) });
  }

  goalScored(team) {
    this.goalFx();
    const puck = this.puck;
    // a human in the net that was beaten
    const gh = this.goalies[1 - team].controlledBy;
    if (gh) {
      gh.stats.ga++;
      if (!puck.sogCounted) gh.stats.sa++;
    }
    if (this.drill) {
      const fxe = this.events[this.events.length - 1];
      this.drill.onGoal(fxe.y, fxe.z);
      return;
    }
    if (this.training) return this.trainingGoal();
    this.state = 'goal';
    this.stateT = 4;
    this.score[team]++;
    if (!puck.sogCounted) this.shots[team]++;
    // credit: last scoring-team skater to touch it, assists from the previous two
    const touches = puck.touches.filter((p) => !p.isGoalie);
    let scorer = null;
    const assists = [];
    for (let i = touches.length - 1; i >= 0; i--) {
      const p = touches[i];
      if (p.team !== team) {
        if (scorer) break;
        continue;
      }
      if (!scorer) scorer = p;
      else if (p !== scorer && !assists.includes(p) && assists.length < 2) assists.push(p);
    }
    if (scorer) scorer.stats.g++;
    assists.forEach((p) => p.stats.a++);
    if (scorer && scorer.controlledBy) {
      scorer.controlledBy.stats.g++;
      if (!puck.sogCounted) scorer.controlledBy.stats.sog++;
    }
    assists.forEach((p) => p.controlledBy && p.controlledBy.stats.a++);
    const ppGoal = this.onIceCount(team) > this.onIceCount(1 - team);
    const shGoal = this.onIceCount(team) < this.onIceCount(1 - team);
    const name = scorer ? `#${scorer.number} ${scorer.name}` : 'Own goal';
    const ast = assists.length ? `Assists: ${assists.map((p) => '#' + p.number).join(', ')}` : 'Unassisted';
    const tag = ppGoal ? 'POWER PLAY GOAL!' : shGoal ? 'SHORTHANDED GOAL!' : 'GOAL!';
    this.goalLog.push({ team, period: this.periodLabel(), clock: this.clockText(), scorer: name, assists: assists.map((p) => '#' + p.number), tag });
    this.message(tag, `${this.teams[team].short} ${name} — ${ast}`, '#' + this.teams[team].primary.toString(16).padStart(6, '0'), 3.6);
    this.sound('horn');
    this.sound('goal', { team });
    this.excitement = 1;
    if (this.replays) this.replay.goal(1.4);
    for (const s of this.skaters) s.celebrate = s.team === team && s.onIce();
    // power play goal ends the oldest minor of the shorthanded team
    if (ppGoal) {
      const p = this.penalties.find((q) => q.team === 1 - team);
      if (p) this.releasePenalty(p);
    }
    // a delayed penalty against the team that got scored on is wiped out
    if (this.delayedPenalty && this.delayedPenalty.offender.team !== team) this.delayedPenalty = null;
    this.goalTeam = team;
  }

  clockText(t = this.clock) {
    t = Math.max(0, t);
    if (t < 60) return `${Math.floor(t)}.${Math.floor((t % 1) * 10)}`;
    const m = Math.floor(t / 60);
    const s = Math.floor(t % 60);
    return `${m}:${String(s).padStart(2, '0')}`;
  }

  // ------------------------------------------------------------ shootout / penalty shot
  startShootout() {
    this.so = { results: [[], []], turn: 0, count: [0, 0], penalty: false };
    this.attackDirSaved = [...this.attackDir];
    this.message('SHOOTOUT', 'Best of 3, then sudden death', '#ffd54f', 2.5);
    this.state = 'so_wait';
    this.stateT = 2.5;
    this.soNext = () => this.setupAttempt(this.so.turn);
  }

  startPenaltyShot(ps) {
    this.penaltyShotActive = true;
    this.so = { results: [[], []], turn: ps.team, count: [0, 0], penalty: true, ps };
    this.attackDirSaved = [...this.attackDir];
    this.message('PENALTY SHOT', `${this.teams[ps.team].short} awarded a penalty shot (${ps.type})`, '#ffd54f', 2.5);
    this.state = 'so_wait';
    this.stateT = 2.5;
    this.soNext = () => this.setupAttempt(ps.team, ps.shooter);
  }

  setupAttempt(team, forcedShooter = null) {
    const def = 1 - team;
    this.attackDir[team] = 1;
    this.attackDir[def] = -1;
    const roster = this.skaters.filter((s) => s.team === team && s.state !== 'box');
    const shooter = forcedShooter && forcedShooter.state !== 'box' ? forcedShooter : roster[this.so.count[team] % roster.length];
    for (const s of this.skaters) {
      if (s.state !== 'box') {
        s.state = 'bench';
        s.visible = false;
      }
    }
    shooter.state = 'skate';
    shooter.visible = true;
    shooter.teleport(-1.5, 0, Math.PI / 2);
    shooter.input = emptyInput();
    shooter.ai.plan = null;
    this.puck.reset(-0.6, 0, 0);
    this.goalies[team].active = false;
    this.goalies[team].visible = false;
    this.goalies[def].active = true;
    this.goalies[def].visible = true;
    this.goalies[def].reset();
    this.so.shooter = shooter;
    this.so.shotTaken = false;
    this.so.attemptT = 0;
    this.so.hitPost = false;
    this.so.endT = 0;
    // humans on the shooting team take turns shooting; a human on the other team (their
    // goalie if they picked G) tends the net; everyone else watches
    for (const h of this.humans) this.setControlFor(h, null);
    const shooters = this.humansOn(team);
    if (shooters.length) this.setControlFor(shooters[this.so.count[team] % shooters.length], shooter);
    const defenders = this.humansOn(def);
    const keeper = defenders.find((h) => h.homePos === 'G') || defenders[this.so.count[team] % Math.max(1, defenders.length)];
    if (keeper) this.setControlFor(keeper, this.goalies[def]);
    this.replay.clear();
    this.state = 'so_ready';
    this.stateT = 1.6;
    const who = this.online ? `${this.teams[team].short} SHOOTS` : team === this.userTeam ? 'YOUR SHOT' : 'DEFEND THE NET';
    this.message(who, `${this.teams[team].short} #${shooter.number} ${shooter.name}`, '#ffffff', 1.6);
    this.prevPuckX = this.puck.x;
  }

  endAttempt(scored) {
    if (this.state !== 'so_attempt') return;
    const so = this.so;
    const team = so.shooter.team;
    this.state = 'so_result';
    this.stateT = 2.4;
    so.results[team].push(scored);
    so.count[team]++;
    if (scored && this.settings.mode === 'shootout') this.score[team]++;
    if (scored) {
      this.goalFx();
      this.sound('horn');
      this.sound('goal', { team });
      this.excitement = 1;
      so.shooter.celebrate = true;
      if (this.replays) this.replay.goal(1.1);
      this.message('SCORES!', `${this.teams[team].short} #${so.shooter.number}`, '#69f0ae', 2.2);
    } else {
      this.sound('whistle');
      this.message('NO GOAL', this.lastSaveText || (this.so.hitPost ? 'Off the post!' : 'Missed the net'), '#ff8a80', 2.2);
    }
    this.lastSaveText = '';

    if (so.penalty) {
      this.soNext = () => this.finishPenaltyShot(scored, team);
      return;
    }
    // decide whether the shootout is over
    const g = so.results.map((r) => r.filter(Boolean).length);
    const n = so.results.map((r) => r.length);
    let winner = -1;
    if (n[0] <= 3 && n[1] <= 3 && !(n[0] === 3 && n[1] === 3)) {
      const left = [3 - n[0], 3 - n[1]];
      if (g[0] > g[1] + left[1]) winner = 0;
      else if (g[1] > g[0] + left[0]) winner = 1;
    } else if (n[0] === n[1] && g[0] !== g[1]) {
      winner = g[0] > g[1] ? 0 : 1;
    }
    if (winner >= 0) {
      this.soNext = () => {
        this.soWinner = winner;
        if (this.settings.mode !== 'shootout') this.score[winner]++;
        this.restoreAfterShootout();
        this.endGame();
      };
    } else {
      so.turn = 1 - so.turn;
      this.soNext = () => this.setupAttempt(so.turn);
    }
  }

  restoreAfterShootout() {
    this.attackDir = this.attackDirSaved || [1, -1];
    for (const s of this.skaters) {
      if (s.state === 'bench') {
        s.state = 'skate';
        s.visible = true;
      }
      s.celebrate = false;
    }
    for (const g of this.goalies) {
      g.active = true;
      g.visible = true;
    }
  }

  finishPenaltyShot(scored, team) {
    this.so = null;
    this.restoreAfterShootout();
    this.penaltyShotActive = false;
    if (scored) this.score[team]++;
    if (scored) this.goalLog.push({ team, period: this.periodLabel(), clock: this.clockText(), scorer: 'Penalty shot', assists: [], tag: 'PENALTY SHOT GOAL' });
    if (scored && this.period === 4) {
      this.endGame();
      return;
    }
    this.assignAllHome();
    this.setupFaceoff(scored ? { x: 0, z: 0 } : { x: -this.attackDir[1 - team] * DOTS.END_X, z: DOTS.Z });
  }

  // ------------------------------------------------------------ training
  // You shoot on a goalie (or, if you picked Goalie, a bot shoots on you). There is
  // no clock and no other skaters; a fresh puck comes after every goal, save or miss.
  startTraining() {
    const me = this.local && this.local.entity;
    const team = me && me.isGoalie ? 1 - me.team : this.userTeam;
    const shooter = this.skaters.find((s) => s.team === team);
    for (const s of this.skaters) {
      if (s === shooter) continue;
      s.state = 'bench';
      s.visible = false;
    }
    this.train = { team, shooter, spot: 0, looseT: 0 };
    this.message('TRAINING', me && me.isGoalie ? 'Stop the shooter! Unlimited pucks' : 'Shoot on the goalie — unlimited pucks', '#ffd54f', 2.4);
    this.trainingReset();
  }

  trainingReset() {
    const tr = this.train;
    const sk = tr.shooter;
    const a = this.attackDir[tr.team];
    const spots = sk.controlled
      ? [[14, 0], [12, -5.5], [12, 5.5], [8, -3], [8, 3], [19, -4], [19, 4], [16, 0]]
      : [[2, 0], [4, -5], [4, 5], [8, 0]];
    const [u, z] = sk.controlled ? spots[tr.spot++ % spots.length] : spots[(Math.random() * spots.length) | 0];
    const x = a * u;
    const netX = a * RINK.GOAL_X;
    const facing = Math.atan2(netX - x, -z);
    sk.state = 'skate';
    sk.visible = true;
    sk.teleport(x, z, facing);
    sk.input = emptyInput();
    sk.ai.plan = null;
    sk.aimPt = null;
    for (const g of this.goalies) {
      g.active = true;
      g.visible = true;
      g.reset();
      g.holdT = 0;
    }
    const puck = this.puck;
    puck.reset(x + Math.sin(facing) * 0.7, z + Math.cos(facing) * 0.7, 0);
    puck.sogCounted = false;
    puck.passTarget = null;
    puck.holder = sk;
    puck.touch(sk);
    tr.looseT = 0;
    this.state = 'play';
    this.prevPuckX = puck.x;
  }

  // a goal, save or miss: show it, then a new puck
  trainingStop(text, sub, color = '#ffffff', wait = 1.3) {
    if (this.state !== 'play') return;
    const tr = this.train;
    this.state = 'train_wait';
    this.stateT = wait;
    this.puck.holder = null;
    this.score[1 - tr.team] = Math.max(0, this.shots[tr.team] - this.score[tr.team]);
    this.message(text, sub, color, wait);
  }

  // shooting % when you shoot, save % when you're in net
  trainingPct() {
    const t = this.train.team;
    const n = this.shots[t];
    if (!n) return '';
    const goals = Math.min(n, this.score[t]);
    return this.goalies[1 - t].controlled ? `SV ${Math.round((100 * (n - goals)) / n)}%` : `SH ${Math.round((100 * goals) / n)}%`;
  }

  trainingGoal() {
    const tr = this.train;
    const puck = this.puck;
    this.score[tr.team]++;
    if (!puck.sogCounted) this.shots[tr.team]++;
    tr.shooter.stats.g++;
    if (tr.shooter.controlledBy) {
      tr.shooter.controlledBy.stats.g++;
      if (!puck.sogCounted) tr.shooter.controlledBy.stats.sog++;
    }
    puck.sogCounted = true;
    this.sound('horn');
    this.sound('goal', { team: tr.team });
    this.excitement = 1;
    const vsMe = this.goalies[1 - tr.team].controlled;
    const n = this.score[tr.team];
    const sub = `${n} goal${n === 1 ? '' : 's'}${vsMe ? ' allowed' : ''} on ${this.shots[tr.team]} shot${this.shots[tr.team] === 1 ? '' : 's'}`;
    this.trainingStop(vsMe ? 'SCORED ON' : 'GOAL!', sub, vsMe ? '#ff8a80' : '#69f0ae', 1.8);
  }

  // ------------------------------------------------------------ user input
  applyHumanInput(h, ui, basis) {
    if (!ui || !basis) return;
    if (ui.shootPressed || ui.passPressed) h.lastPress = this.time;
    if (ui.switchPressed && h.entity && !h.entity.isGoalie) this.switchPlayer(h);
    else if (ui.switchPressed && !this.state.startsWith('so_')) this.toggleGoalie(h);
    if (ui.goaliePressed) this.toggleGoalie(h);
    if (ui.cyclePressed) this.cyclePlayer(h);
    const c = h.entity;
    if (!c) return;
    const inp = c.input;
    const mx = basis.fx * ui.fwd + basis.rx * ui.right;
    const mz = basis.fz * ui.fwd + basis.rz * ui.right;
    inp.mx = mx;
    inp.mz = mz;
    if (c.isGoalie) {
      inp.shoot = ui.shoot; // butterfly
      if (c.hasPuck()) {
        if (ui.passPressed) c.passOut();
        else if (ui.stopPressed || c.holdT > 3) this.goalieFreeze(c);
      }
      return;
    }
    inp.sprint = ui.sprint;
    inp.back = ui.back;
    inp.stop = ui.stop;
    inp.faceAngle = undefined;
    const hasPuck = c.hasPuck();
    if (hasPuck) {
      inp.shoot = ui.shoot;
      inp.pass = ui.passPressed;
      inp.passDir = Math.hypot(mx, mz) > 0.3 ? { x: mx, z: mz } : null;
      // Aiming. Holding shoot puts a gold target on the net (also drawn on a small
      // net next to the power bar). While it is held, up/down moves the target up and
      // down and left/right moves it across, as the shooter sees the net. Let go to shoot.
      if (ui.shoot || c.charge > 0) {
        if (!c.aimPt) {
          const side = Math.abs(ui.right) > 0.35 ? Math.sign(ui.right) * this.attackDir[c.team] : this.goalieDefending(c.team).z > 0 ? -1 : 1;
          c.aimPt = { z: side * 0.55, y: 0.35 };
        }
        const a = this.attackDir[c.team];
        const dt = this.frameDt || 1 / 60;
        // the shooter's right is +z when attacking +x
        c.aimPt.z = clamp(c.aimPt.z + ui.right * a * 4.2 * dt, -0.8, 0.8);
        c.aimPt.y = clamp(c.aimPt.y + ui.fwd * 3.2 * dt, 0.08, 1.1);
        inp.aim = { z: c.aimPt.z, y: c.aimPt.y };
        // while aiming, the stick steers the target and the skater just glides
        inp.mx = inp.mz = 0;
        inp.passDir = null;
      } else c.aimPt = null;
      inp.check = inp.poke = false;
    } else {
      inp.shoot = false;
      inp.pass = false;
      inp.check = ui.shootPressed;
      inp.poke = ui.passPressed;
    }
  }

  goalieFreeze(g) {
    const puck = this.puck;
    if (this.state === 'so_attempt') {
      this.lastSaveText = 'Covered by the goalie';
      this.endAttempt(false);
      return;
    }
    this.whistle('WHISTLE', this.defensiveDot(g.team, puck.z), 'Goalie freezes the puck');
    this.goalies.forEach((x) => (x.holdT = 0));
  }

  // ------------------------------------------------------------ main update
  update(dt, ui, basis) {
    if (this.replica) {
      this.replicaUpdate(dt);
      return;
    }
    if (this.paused || this.state === 'intermission' || this.state === 'gameover' || this.state === 'init' || this.state === 'drill_done') {
      this.updateVisuals(dt);
      return;
    }
    // goal replay: the simulation waits while the last few seconds play back
    if (this.replay.active) {
      if (!this.replay.tick(dt)) this.afterReplay();
      this.updateVisuals(dt);
      return;
    }
    this.time += dt;
    this.frameDt = dt;
    if (this.replay.maybeStart()) {
      this.hooks.replay && this.hooks.replay(true);
      this.updateVisuals(dt);
      return;
    }
    this.excitement = Math.max(0, this.excitement - dt * 0.25);
    const live = this.state === 'play' || this.state === 'so_attempt';

    // timers & state transitions
    if (this.state === 'faceoff') {
      this.stateT -= dt;
      if (this.stateT <= 0) this.dropPuck();
    } else if (this.state === 'whistle') {
      this.stateT -= dt;
      if (this.stateT <= 0) {
        if (this.pendingPenaltyShot) {
          const ps = this.pendingPenaltyShot;
          this.pendingPenaltyShot = null;
          this.startPenaltyShot(ps);
        } else this.setupFaceoff(this.pendingDot || { x: 0, z: 0 });
      }
    } else if (this.state === 'goal') {
      this.stateT -= dt;
      if (this.stateT <= 0) {
        for (const s of this.skaters) s.celebrate = false;
        if (this.period >= 4) this.endGame();
        else if (this.clock <= 0) this.endPeriod();
        else this.setupFaceoff({ x: 0, z: 0 });
      }
    } else if (this.state === 'so_wait' || this.state === 'so_result') {
      this.stateT -= dt;
      if (this.stateT <= 0) this.soNext();
    } else if (this.state === 'train_wait') {
      this.stateT -= dt;
      if (this.stateT <= 0) {
        if (this.drill) this.drill.afterWait();
        else this.trainingReset();
      }
    } else if (this.state === 'so_ready') {
      this.stateT -= dt;
      if (this.stateT <= 0) {
        this.state = 'so_attempt';
        this.puck.holder = this.so.shooter;
        this.puck.touch(this.so.shooter);
        this.sound('whistle', { short: true });
      }
    }

    // inputs
    for (const s of this.skaters) {
      if (!s.controlled) s.input = s.input || emptyInput();
    }
    const userActive = live || this.state === 'faceoff' || this.state === 'whistle' || this.state === 'goal';
    if (live) {
      if (this.training) {
        if (this.drill) this.drill.ai(dt);
        else if (!this.train.shooter.controlled) shooterAI(this, this.train.shooter, dt);
      } else if (this.state === 'play') {
        runTeamAI(this, 0, dt);
        runTeamAI(this, 1, dt);
      } else if (!this.so.shooter.controlled) {
        shooterAI(this, this.so.shooter, dt);
      }
    } else {
      for (const s of this.skaters) if (!s.controlled) s.input = emptyInput();
    }
    if (this.local) {
      this.local.ui = ui;
      this.local.basis = basis;
    }
    for (const h of this.humans) {
      if (userActive) this.applyHumanInput(h, h.ui, h.basis);
      // remote button presses are one-shot: consume them once applied
      if (h !== this.local && h.ui) h.ui = { ...h.ui, shootPressed: false, passPressed: false, stopPressed: false, switchPressed: false, goaliePressed: false, cyclePressed: false };
      if ((this.state === 'faceoff' || this.state === 'so_ready') && h.entity) {
        h.entity.input.mx = h.entity.input.mz = 0;
      }
    }
    // goalie AI decisions with the puck
    for (const g of this.goalies) {
      if (!g.hasPuck() || g.controlled) continue;
      if (this.state === 'so_attempt' || (this.training && g.holdT > 0.4)) {
        this.goalieFreeze(g);
        continue;
      }
      if (this.training) continue;
      if (g.holdT > 0.6) {
        const threat = this.skaters.some((s) => s.team !== g.team && s.canPlay() && Math.hypot(s.x - g.x, s.z - g.z) < 5);
        const mates = this.skaters.some((s) => s.team === g.team && s.canPlay());
        if (threat || !mates || g.holdT > 2) this.goalieFreeze(g);
        else g.passOut();
      }
    }

    // fixed-step physics
    this.acc += Math.min(dt, 0.1);
    while (this.acc >= STEP) {
      this.acc -= STEP;
      this.savePrev();
      this.physicsStep(STEP);
    }

    // training: a puck nobody is playing gets replaced
    if (this.drill && this.state === 'play') this.drill.update(dt);
    else if (this.training && this.state === 'play') {
      const tr = this.train;
      const puck = this.puck;
      const loose = puck.holder !== tr.shooter;
      tr.looseT = loose ? tr.looseT + dt : 0;
      if (tr.looseT > (puck.speed < 1 ? 2.2 : 4)) this.trainingStop(puck.sogCounted ? 'SAVE!' : 'MISSED', puck.sogCounted ? 'Rebound cleared' : 'New puck coming');
    }

    // clocks
    if (this.state === 'play' && !this.training) {
      this.clock -= dt;
      for (const p of [...this.penalties]) {
        p.time -= dt;
        if (p.time <= 0) this.releasePenalty(p);
      }
      if (this.clock <= 0) {
        this.clock = 0;
        this.endPeriod();
      }
    }
    if (this.state === 'so_attempt') this.updateAttempt(dt);

    this.processEvents();
    // draw everything part-way between the last two physics steps, so motion is
    // smooth whatever the screen's refresh rate
    this.updateVisuals(dt, this.acc / STEP);
    this.replay.record();
  }

  afterReplay() {
    // straight back to the face-off once the replay is over
    if (this.state === 'goal' || this.state === 'so_result') this.stateT = Math.min(this.stateT, 0.9);
    this.hooks.replay && this.hooks.replay(false);
  }

  skipReplay() {
    if (!this.replay.active) return;
    this.replay.stop();
    this.afterReplay();
  }

  updateAttempt(dt) {
    const so = this.so;
    const puck = this.puck;
    so.attemptT += dt;
    const sh = so.shooter;
    if (!so.shotTaken && puck.holder !== sh && puck.lastTouch === sh && !puck.goalieHolder) so.shotTaken = true;
    if (so.shotTaken && puck.holder === sh) {
      this.lastSaveText = 'No rebounds in a shootout';
      this.endAttempt(false);
      return;
    }
    let end = false;
    if (so.attemptT > 15) {
      this.lastSaveText = 'Time ran out';
      end = true;
    }
    if (puck.x < -8 && !puck.holder) end = true;
    if (so.shotTaken && !puck.inNet) {
      const slow = Math.hypot(puck.vx, puck.vz) < 1.2;
      const behind = puck.x > RINK.GOAL_X + 0.4;
      const away = puck.vx < -1 && puck.lastTouch && puck.lastTouch.isGoalie;
      if (slow || behind || away) so.endT += dt;
      if (so.endT > 0.5) end = true;
    }
    if (puck.goalieHolder) {
      this.lastSaveText = 'Glove save!';
      end = true;
    }
    if (end) this.endAttempt(false);
  }

  physicsStep(h) {
    const live = this.state === 'play' || this.state === 'so_attempt';
    const puck = this.puck;
    if (live) for (const s of this.skaters) s.actions(h);
    for (const s of this.skaters) s.step(h);
    this.collideSkaters();
    for (const g of this.goalies) g.step(h);

    // puck
    const ox = puck.x;
    const oz = puck.z;
    if (!puck.holder) puck.heldBy = null;
    if (this.state === 'faceoff' || this.state === 'so_ready') {
      // held over the dot by the linesman
    } else if (puck.holder) {
      const sk = puck.holder;
      const b = sk.bladeWorld();
      let x = b.x;
      let z = b.z;
      const c = boardContact(x, z, PUCK.R);
      if (c) {
        x += c.nx * c.pen;
        z += c.nz * c.pen;
      }
      // the puck glides onto the blade for a moment after a pickup, then stays
      // locked to it so stick and puck always move together
      if (puck.heldBy !== sk) {
        puck.heldBy = sk;
        puck.holdT = 0;
      }
      puck.holdT += h;
      const follow = puck.holdT < 0.12 ? 1 - Math.exp(-h * 28) : 1;
      // carry it with the skater, then ease the remaining gap to the blade
      const cx = puck.x + sk.vx * h;
      const cz = puck.z + sk.vz * h;
      const nx = cx + (x - cx) * follow;
      const nz = cz + (z - cz) * follow;
      puck.vx = (nx - puck.x) / h;
      puck.vz = (nz - puck.z) / h;
      if (Math.hypot(puck.vx - sk.vx, puck.vz - sk.vz) > 12) {
        puck.vx = sk.vx;
        puck.vz = sk.vz;
      }
      puck.x = nx;
      puck.z = nz;
      puck.y = 0;
      puck.vy = 0;
      puck.rot += h * (2 + sk.speed * 0.6);
    } else if (!puck.goalieHolder) {
      puck.step(h, this);
    }
    if (live && (puck.holder || puck.goalieHolder) && !puck.inNet) this.carriedIn(ox, oz);

    if (live) {
      this.possession();
      this.checkRules();
    }
    this.prevPuckX = puck.x;
  }

  collideSkaters() {
    const list = this.skaters.filter((s) => s.onIce());
    const R = 0.36;
    for (let i = 0; i < list.length; i++) {
      for (let j = i + 1; j < list.length; j++) {
        const A = list[i];
        const B = list[j];
        let dx = B.x - A.x;
        let dz = B.z - A.z;
        const d = Math.hypot(dx, dz);
        if (d >= 2 * R || d < 1e-5) continue;
        const nx = dx / d;
        const nz = dz / d;
        const over = (2 * R - d) / 2;
        A.x -= nx * over;
        A.z -= nz * over;
        B.x += nx * over;
        B.z += nz * over;
        const rel = (A.vx - B.vx) * nx + (A.vz - B.vz) * nz;
        if (rel <= 0) continue;
        const j2 = (1 + 0.25) * rel / 2;
        A.vx -= j2 * nx;
        A.vz -= j2 * nz;
        B.vx += j2 * nx;
        B.vz += j2 * nz;
        if (A.team !== B.team && (this.state === 'play' || this.state === 'so_attempt')) this.bodyContact(A, B, rel, nx, nz);
      }
    }
    // goalies are (nearly) immovable
    for (const g of this.goalies) {
      if (!g.active) continue;
      for (const s of list) {
        const dx = s.x - g.x;
        const dz = s.z - g.z;
        const d = Math.hypot(dx, dz);
        const rr = 0.45 + R;
        if (d >= rr || d < 1e-5) continue;
        const nx = dx / d;
        const nz = dz / d;
        s.x = g.x + nx * rr;
        s.z = g.z + nz * rr;
        const vn = s.vx * nx + s.vz * nz;
        if (vn < 0) {
          s.vx -= 1.3 * vn * nx;
          s.vz -= 1.3 * vn * nz;
          if (s.team !== g.team && -vn > 6 && this.state === 'play' && !this.training && Math.random() < 0.3) {
            this.sound('hit', { power: -vn });
            this.callPenalty(s, 'Goaltender Interference', null);
          }
        }
      }
    }
  }

  bodyContact(A, B, rel, nx, nz) {
    // who initiated? the checker, otherwise the faster one along the normal
    let hitter = A;
    let victim = B;
    const aDrive = A.vx * nx + A.vz * nz + (A.checkT > 0 ? 3 : 0);
    const bDrive = -(B.vx * nx + B.vz * nz) + (B.checkT > 0 ? 3 : 0);
    if (bDrive > aDrive) {
      hitter = B;
      victim = A;
    }
    const checking = hitter.checkT > 0;
    if (!(checking && rel > 2.8) && rel < 6.5) return;
    const impact = rel * (checking ? 1.35 : 1);
    this.sound('hit', { power: impact });
    this.events.push({ type: 'hitfx', x: (A.x + B.x) / 2, z: (A.z + B.z) / 2, power: impact });
    this.excitement = Math.min(1, this.excitement + 0.3);
    if (impact > 4.6 && Math.random() < 0.85) victim.knockDown(0.9 + impact * 0.08);
    if (impact > 3.5 && hitter.controlledBy && checking) hitter.controlledBy.stats.hits++;
    else if (victim.hasPuck() && Math.random() < 0.65) {
      this.puck.holder = null;
      this.puck.vx = victim.vx + rand(-3, 3);
      this.puck.vz = victim.vz + rand(-3, 3);
      victim.pickupCD = 0.5;
    }
    hitter.checkT = 0;
    // illegal hits
    const toVictimX = victim.x - hitter.x;
    const toVictimZ = victim.z - hitter.z;
    const tl = Math.hypot(toVictimX, toVictimZ) || 1;
    const fromBehind = (Math.sin(victim.facing) * toVictimX + Math.cos(victim.facing) * toVictimZ) / tl > 0.55;
    const nearBoards = !!boardContact(victim.x, victim.z, 1.5);
    const puckFar = !victim.hasPuck() && Math.hypot(this.puck.x - victim.x, this.puck.z - victim.z) > 4;
    if (nearBoards && fromBehind && impact > 6.5 && Math.random() < 0.4) this.callPenalty(hitter, 'Boarding', victim);
    else if (impact > 11.5 && Math.random() < 0.3) this.callPenalty(hitter, 'Charging', victim);
    else if (checking && puckFar && Math.random() < 0.25) this.callPenalty(hitter, 'Interference', victim);
  }

  possession() {
    const puck = this.puck;
    // poke checks
    for (const s of this.skaters) {
      if (s.pokeT <= 0 || s.pokeResolved || !s.canPlay()) continue;
      const h = puck.holder;
      if (!h || h.team === s.team) continue;
      const b = s.bladeWorld();
      const dp = Math.hypot(b.x - puck.x, b.z - puck.z);
      if (dp < 0.6) {
        s.pokeResolved = true;
        if (Math.random() < 0.62 * s.skill().poke) {
          puck.holder = null;
          const dx = puck.x - s.x;
          const dz = puck.z - s.z;
          const d = Math.hypot(dx, dz) || 1;
          const sp = rand(3, 6);
          puck.vx = (dx / d) * sp + h.vx * 0.4 + rand(-1.5, 1.5);
          puck.vz = (dz / d) * sp + h.vz * 0.4 + rand(-1.5, 1.5);
          h.pickupCD = 0.5;
          puck.touch(s);
          this.sound('stick');
          this.events.push({ type: 'poke' });
        }
      } else if (Math.hypot(b.x - h.x, b.z - h.z) < 0.45) {
        s.pokeResolved = true;
        if (Math.random() < 0.06) {
          h.knockDown(1.0);
          this.sound('hit', { power: 3 });
          this.callPenalty(s, Math.random() < 0.5 ? 'Tripping' : 'Hooking', h);
        }
      }
    }

    if (puck.holder || puck.goalieHolder || puck.inNet || puck.y > 0.45) return;
    let best = null;
    let bd = Infinity;
    for (const s of this.skaters) {
      if (!s.canPlay() || s.pickupCD > 0) continue;
      const b = s.bladeWorld();
      let d = Math.hypot(b.x - puck.x, b.z - puck.z);
      const reach = 0.5 + (s.pokeT > 0 ? 0.12 : 0);
      const rel = Math.hypot(puck.vx - s.vx, puck.vz - s.vz);
      // a slow puck in the skates gets kicked up to the stick
      if (d > reach && rel < 6 && Math.hypot(s.x - puck.x, s.z - puck.z) < 0.6) d = reach;
      if (d > reach) continue;
      if (rel > 27) {
        // redirect/tip
        const ang = Math.atan2(puck.vx, puck.vz) + rand(-0.35, 0.35);
        const sp = Math.hypot(puck.vx, puck.vz) * 0.85;
        puck.vx = Math.sin(ang) * sp;
        puck.vz = Math.cos(ang) * sp;
        puck.vy += rand(0, 1.5);
        puck.touch(s);
        s.pickupCD = 0.25;
        this.sound('stick');
        continue;
      }
      if (d < bd) {
        bd = d;
        best = s;
      }
    }
    if (!best) return;
    const rel = Math.hypot(puck.vx - best.vx, puck.vz - best.vz);
    if (rel > 15 && Math.random() < 0.3) {
      // bobbled
      puck.vx = puck.vx * 0.35 + best.vx * 0.5;
      puck.vz = puck.vz * 0.35 + best.vz * 0.5;
      best.pickupCD = 0.2;
      puck.touch(best);
      this.sound('stick');
      return;
    }
    puck.holder = best;
    puck.touch(best);
    puck.passTarget = null;
    puck.shooter = null;
    puck.vy = 0;
    this.sound('stick', { soft: true });
    // a lone human on the team follows the puck to whoever receives it
    const hs = this.humansOn(best.team);
    if (hs.length === 1 && this.settings.autoSwitch && hs[0].entity && !hs[0].entity.isGoalie && !best.controlledBy && this.state === 'play') this.setControlFor(hs[0], best);
    if (this.delayedPenalty && this.delayedPenalty.offender.team === best.team) {
      this.whistle('DELAYED PENALTY', this.defensiveDot(best.team, puck.z));
    }
  }

  // A held puck is moved with the stick (or glove), not by the physics, so the net's
  // goal-line check never saw it: a skater could skate it into the net on the blade
  // (or a goalie back over the line with it) and it sat in there without counting.
  // Carried all the way over the line through the mouth, it's in.
  carriedIn(ox, oz) {
    const p = this.puck;
    const s = Math.sign(p.x) || 1;
    const u = s * p.x - RINK.GOAL_X;
    const u0 = s * ox - RINK.GOAL_X;
    if (u <= PUCK.R || u0 > PUCK.R) return; // has to go fully over the line this step
    if (Math.abs(p.z) >= GOAL.HW || p.y >= GOAL.H || u > netDepth(p.z, p.y)) return;
    // ...between the posts, not round the side of the net
    const zc = oz + (p.z - oz) * ((PUCK.R - u0) / (u - u0 || 1e-6));
    if (Math.abs(zc) >= GOAL.HW) return;
    if (p.holder && p.holder.charge) p.holder.charge = 0;
    p.holder = null;
    p.heldBy = null;
    p.goalieHolder = null;
    p.inNet = s;
    p.vx *= 0.5;
    p.vz *= 0.5;
    p.events.push({ type: 'goalline', side: s });
  }

  checkRules() {
    const puck = this.puck;
    // events from the puck integrator
    for (const e of puck.events) {
      if (e.type === 'goalline') {
        if (this.state === 'play') {
          const team = this.attackDir[0] === e.side ? 0 : 1;
          this.goalScored(team);
        } else if (this.state === 'so_attempt') {
          this.endAttempt(true);
        }
        break;
      }
      if (e.type === 'out' && this.state === 'play') {
        const t = puck.lastTouchTeam;
        if (t >= 0 && puck.icing && puck.icing.team === t && -this.attackDir[t] * puck.x > RINK.BLUE_X && this.rules.penalties && puck.shooter && puck.lastTouch === puck.shooter) {
          this.callPenalty(puck.lastTouch, 'Delay of Game', null);
        }
        this.whistle('OUT OF PLAY', this.nearestDot(puck.x, puck.z), 'Puck over the glass');
        break;
      }
      if (e.type === 'out' && this.state === 'so_attempt') {
        this.endAttempt(false);
        break;
      }
    }
    if (this.state !== 'play') return;

    // ---- offside: puck crosses the blue line into the attacking zone
    if (this.rules.offside) {
      for (let t = 0; t < 2; t++) {
        const a = this.attackDir[t];
        const prevU = a * this.prevPuckX;
        const u = a * puck.x;
        const line = RINK.BLUE_X + PUCK.R;
        if (prevU <= line && u > line) {
          const ctl = puck.holder ? puck.holder.team : puck.lastTouchTeam;
          if (ctl !== t) continue;
          const off = this.skaters.find((s) => s.team === t && s.onIce() && s !== puck.holder && a * s.x > RINK.BLUE_X + 0.35);
          if (off) {
            this.whistle('OFFSIDE', { x: a * DOTS.NEUTRAL_X, z: (Math.sign(puck.z) || 1) * DOTS.Z }, `${this.teams[t].short} #${off.number} was over the line`);
            return;
          }
        }
      }
    }

    // ---- icing
    if (this.rules.icing && puck.icing && !puck.holder && !puck.goalieHolder && !puck.inNet) {
      const t = puck.icing.team;
      const a = this.attackDir[t];
      if (a * puck.x > RINK.GOAL_X + PUCK.R && Math.abs(puck.z) > GOAL.HW + 0.1) {
        puck.icing = null;
        const shorthanded = this.onIceCount(t) < this.onIceCount(1 - t);
        if (!shorthanded) {
          this.whistle('ICING', this.defensiveDot(t, puck.z), `${this.teams[t].short} iced the puck`);
          return;
        }
      }
    }
  }

  processEvents() {
    const puck = this.puck;
    for (const e of puck.events) {
      if (e.type === 'boards') this.sound('boards', { power: e.power });
      else if (e.type === 'glass') this.sound('glass', { power: e.power });
      else if (e.type === 'post') {
        if (this.so) this.so.hitPost = true;
        this.sound('post');
        this.excitement = Math.min(1, this.excitement + 0.5);
        this.message('', 'DING! Off the post!', '#ffd54f', 1.2);
      } else if (e.type === 'net') this.sound('boards', { power: 2 });
      else if (e.type === 'netBack') this.sound('netBack', { power: e.power });
      else if (e.type === 'block') this.sound('hit', { power: 2 });
    }
    puck.events.length = 0;
    for (const e of this.events) {
      if (e.type === 'shot') this.sound(e.slap ? 'slap' : 'shot', { power: e.power });
      else if (e.type === 'pass') this.sound('pass');
      else if (e.type === 'save') {
        this.sound(e.kind === 'glove' ? 'glove' : 'pad', { power: e.power });
        if (e.shot) this.excitement = Math.min(1, this.excitement + 0.35);
        if (e.kind === 'glove') this.lastSaveText = 'Glove save!';
        else if (this.state === 'so_attempt') this.lastSaveText = 'Saved!';
      } else if (e.type === 'boardsHit') this.sound('boards', { power: e.power * 2 });
      else if (e.type === 'whoosh') this.sound('whoosh');
      this.hooks.fx && this.hooks.fx(e);
    }
    this.events.length = 0;
  }

  // remember where everything was before a physics step (for interpolated drawing)
  savePrev() {
    for (const e of this.skaters) {
      e.px = e.x;
      e.pz = e.z;
      e.pf = e.facing;
    }
    for (const e of this.goalies) {
      e.px = e.x;
      e.pz = e.z;
      e.pf = e.facing;
    }
    const p = this.puck;
    p.px = p.x;
    p.py = p.y;
    p.pz = p.z;
  }

  // alpha < 1 draws each body between its previous and current physics state.
  // The drawn position is kept in rx/rz (the camera follows it too).
  updateVisuals(dt, alpha = 1) {
    const lerpBody = (e, fn) => {
      const ok = alpha < 1 && e.px !== undefined && Math.abs(e.x - e.px) + Math.abs(e.z - e.pz) < 1.5;
      if (!ok) {
        e.rx = e.x;
        e.rz = e.z;
        fn();
        return;
      }
      const x = e.x;
      const z = e.z;
      const f = e.facing;
      e.x = e.rx = e.px + (x - e.px) * alpha;
      e.z = e.rz = e.pz + (z - e.pz) * alpha;
      e.facing = e.pf + Math.atan2(Math.sin(f - e.pf), Math.cos(f - e.pf)) * alpha;
      fn();
      e.x = x;
      e.z = z;
      e.facing = f;
    };
    for (const s of this.skaters) lerpBody(s, () => s.model.update(s, dt, this.time));
    for (const g of this.goalies) lerpBody(g, () => g.model.update(g, dt, this.time));
    const p = this.puck;
    const pm = this.puckModel;
    let qx = p.x;
    let qy = p.y;
    let qz = p.z;
    if (alpha < 1 && p.px !== undefined && Math.abs(p.x - p.px) + Math.abs(p.z - p.pz) < 1.5) {
      qx = p.px + (p.x - p.px) * alpha;
      qy = p.py + (p.y - p.py) * alpha;
      qz = p.pz + (p.z - p.pz) * alpha;
    }
    p.rx = qx;
    p.ry = qy;
    p.rz = qz;
    pm.group.position.set(qx, qy, qz);
    pm.group.rotation.y = p.rot;
    pm.group.visible = !(this.state === 'so_wait') && !(this.drill && this.drill.noPuck);
    pm.shadow.position.set(qx, 0.004, qz);
    pm.shadow.visible = p.y > 0.05;
    pm.ring.visible = !p.goalieHolder;
  }

  // ------------------------------------------------------------ online sync
  // The host runs the real simulation and sends compact snapshots ~20x a second.
  // Everyone else runs a "replica" that smoothly follows those snapshots.
  entityId(e) {
    if (!e) return null;
    return e.isGoalie ? 'g' + e.team : 's' + this.skaters.indexOf(e);
  }
  entityById(id) {
    if (!id) return null;
    return id[0] === 'g' ? this.goalies[+id.slice(1)] : this.skaters[+id.slice(1)];
  }

  snapshot() {
    const r = (v) => Math.round(v * 1000) / 1000;
    const STATES = ['skate', 'down', 'box', 'bench'];
    const p = this.puck;
    return {
      st: this.state,
      lbl: this.periodLabel(),
      clk: r(this.clock),
      sc: this.score,
      sh: this.shots,
      ad: this.attackDir,
      ex: r(this.excitement),
      pen: this.penalties.map((q) => [this.skaters.indexOf(q.player), r(q.time), q.type]),
      del: this.delayedPenalty ? this.delayedPenalty.offender.team : -1,
      so: this.so ? { r: this.so.results, p: this.so.penalty } : null,
      sk: this.skaters.map((s) => [
        r(s.x), r(s.z), r(s.vx), r(s.vz), r(s.facing), STATES.indexOf(s.state), s.visible ? 1 : 0,
        r(s.blade.lx), r(s.blade.ly), r(s.blade.lz), r(s.anim.windup), r(s.anim.stop), s.anim.stopSide,
        r(s.anim.twist), r(s.anim.accel), s.celebrate ? 1 : 0, s.backskating ? 1 : 0, r(s.stamina), r(s.charge), r(s.anim.follow),
        s.aimPt ? r(s.aimPt.z) : null, s.aimPt ? r(s.aimPt.y) : null,
      ]),
      gk: this.goalies.map((g) => [
        r(g.x), r(g.z), r(g.facing), r(g.butterfly), r(g.glove.lx), r(g.glove.ly), r(g.glove.lz),
        r(g.blocker.lx), r(g.blocker.ly), r(g.blocker.lz), r(g.stick.lx), r(g.stick.lz), g.active ? 1 : 0, g.visible ? 1 : 0, r(g.vx), r(g.vz),
      ]),
      pk: [r(p.x), r(p.y), r(p.z), r(p.vx), r(p.vy), r(p.vz), p.holder ? this.skaters.indexOf(p.holder) : -1, p.goalieHolder ? p.goalieHolder.team : -1, p.inNet],
      hu: this.humans.map((h) => [h.id, this.entityId(h.entity)]),
      rp: this.replay.active ? 1 : 0,
    };
  }

  applySnapshot(d) {
    const STATES = ['skate', 'down', 'box', 'bench'];
    const first = !this.snap;
    this.snap = d;
    this.snapAt = performance.now();
    this.state = d.st;
    this.label = d.lbl;
    this.clock = d.clk;
    this.score = d.sc;
    this.shots = d.sh;
    this.attackDir = d.ad;
    this.excitement = d.ex;
    this.penalties = d.pen.map(([i, time, type]) => ({ player: this.skaters[i], team: this.skaters[i].team, time, type }));
    this.delayedPenalty = d.del >= 0 ? { offender: { team: d.del } } : null;
    this.so = d.so ? { results: d.so.r, penalty: d.so.p } : null;
    this.replayShown = !!d.rp;
    d.sk.forEach((a, i) => {
      const s = this.skaters[i];
      s.state = STATES[a[5]];
      const wasVisible = s.visible;
      s.visible = !!a[6];
      if (first || !wasVisible) {
        s.x = a[0];
        s.z = a[1];
        s.facing = a[4];
      }
      s.vx = a[2];
      s.vz = a[3];
      s.anim.stopSide = a[12];
      s.celebrate = !!a[15];
      s.backskating = !!a[16];
      s.stamina = a[17];
      s.charge = a[18];
      s.aimPt = a[20] === null || a[20] === undefined ? null : { z: a[20], y: a[21] };
    });
    d.gk.forEach((a, t) => {
      const g = this.goalies[t];
      g.active = !!a[12];
      g.visible = !!a[13];
      if (first) {
        g.x = a[0];
        g.z = a[1];
        g.facing = a[2];
      }
    });
    const pk = d.pk;
    this.puck.holder = pk[6] >= 0 ? this.skaters[pk[6]] : null;
    this.puck.goalieHolder = pk[7] >= 0 ? this.goalies[pk[7]] : null;
    this.puck.inNet = pk[8] || 0;
    if (first) [this.puck.x, this.puck.y, this.puck.z] = pk;
    for (const [id, eid] of d.hu) {
      const h = this.humans.find((x) => x.id === id);
      if (!h) continue;
      if (h.entity) {
        h.entity.controlled = false;
        h.entity.controlledBy = null;
      }
      h.entity = this.entityById(eid);
      if (h.entity) {
        h.entity.controlled = true;
        h.entity.controlledBy = h;
      }
    }
  }

  replicaUpdate(dt) {
    const d = this.snap;
    if (!d) {
      this.updateVisuals(dt);
      return;
    }
    this.time += dt;
    // extrapolate a little from the last snapshot, then ease toward it
    const age = Math.min(0.2, (performance.now() - this.snapAt) / 1000);
    const k = 1 - Math.exp(-dt * 18);
    const ease = (o, key, target, snap = 3) => {
      if (Math.abs(target - o[key]) > snap) o[key] = target;
      else o[key] += (target - o[key]) * k;
    };
    d.sk.forEach((a, i) => {
      const s = this.skaters[i];
      ease(s, 'x', a[0] + a[2] * age);
      ease(s, 'z', a[1] + a[3] * age);
      s.facing = wrapAngle(s.facing + angleTo(s.facing, a[4]) * k);
      ease(s.blade, 'lx', a[7]);
      ease(s.blade, 'ly', a[8]);
      ease(s.blade, 'lz', a[9]);
      ease(s.anim, 'windup', a[10]);
      ease(s.anim, 'stop', a[11]);
      ease(s.anim, 'twist', a[13]);
      ease(s.anim, 'accel', a[14]);
      ease(s.anim, 'follow', a[19]);
      // leg stride runs locally from speed so skating looks smooth
      const sp = Math.hypot(s.vx, s.vz);
      if (sp > 0.3) s.anim.stride += (1.2 + Math.min(sp, 9) * 0.95) * dt;
    });
    d.gk.forEach((a, t) => {
      const g = this.goalies[t];
      ease(g, 'x', a[0] + a[14] * age);
      ease(g, 'z', a[1] + a[15] * age);
      g.facing = wrapAngle(g.facing + angleTo(g.facing, a[2]) * k);
      ease(g, 'butterfly', a[3]);
      ease(g.glove, 'lx', a[4]);
      ease(g.glove, 'ly', a[5]);
      ease(g.glove, 'lz', a[6]);
      ease(g.blocker, 'lx', a[7]);
      ease(g.blocker, 'ly', a[8]);
      ease(g.blocker, 'lz', a[9]);
      ease(g.stick, 'lx', a[10]);
      ease(g.stick, 'lz', a[11]);
    });
    const p = this.puck;
    const pk = d.pk;
    if (p.holder && p.holder.visible) {
      // a carried puck sits on the (smoothly moving) blade of its carrier
      const b = p.holder.bladeWorld();
      ease(p, 'x', b.x, 1.5);
      ease(p, 'z', b.z, 1.5);
      p.y = 0;
    } else {
      ease(p, 'x', pk[0] + pk[3] * age, 2);
      ease(p, 'z', pk[2] + pk[5] * age, 2);
      ease(p, 'y', pk[1], 2);
    }
    p.rot += dt * Math.hypot(pk[3], pk[5]) * 0.8;
    this.updateVisuals(dt);
  }

  statsData() {
    return {
      score: this.score,
      shots: this.shots,
      period: this.period,
      goalLog: this.goalLog,
      sk: this.skaters.map((s) => s.stats),
      gk: this.goalies.map((g) => g.stats),
      so: this.so ? this.so.results : null,
      soWinner: this.soWinner,
    };
  }
  applyStats(d) {
    this.score = d.score;
    this.shots = d.shots;
    this.period = d.period;
    this.goalLog = d.goalLog;
    d.sk.forEach((st, i) => (this.skaters[i].stats = st));
    d.gk.forEach((st, i) => (this.goalies[i].stats = st));
    if (d.so) this.so = { results: d.so };
    this.soWinner = d.soWinner === null ? undefined : d.soWinner;
  }

  // ------------------------------------------------------------ HUD data
  hud() {
    const pp = [0, 1].map((t) => this.penalties.filter((p) => p.team === t));
    return {
      teams: this.teams,
      score: this.score,
      shots: this.shots,
      period: this.periodLabel(),
      clock: this.drill ? this.drill.hud().time : this.training ? this.trainingPct() : this.so ? '' : this.clockText(),
      penalties: pp.map((list) => list.map((p) => ({ num: p.player.number, time: this.clockText(p.time), type: p.type }))),
      delayed: this.delayedPenalty ? this.teams[this.delayedPenalty.offender.team].short : null,
      so: this.so && !this.so.penalty ? this.so.results : null,
      controlled: this.controlled,
      state: this.state,
    };
  }
}
