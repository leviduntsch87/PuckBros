import { RINK, GOAL, DOTS, PUCK, G, TEAMS, FIRST_NAMES, LAST_NAMES, clamp, rand } from './constants.js';
import { Puck, boardContact } from './physics.js';
import { Skater, Goalie, emptyInput } from './player.js';
import { createSkaterModel, createGoalieModel, createPuckModel } from './character.js';
import { runTeamAI, shooterAI } from './ai.js';

const STEP = 1 / 120;

const DIFFICULTY = {
  easy: {
    sk: { speed: 0.9, accel: 0.88, agility: 0.9, shot: 0.9, acc: 0.55, poke: 0.6 },
    ai: { think: 0.4, aggr: 0.6, shootiness: 0.8, aimErr: 0.35 },
    gk: { react: 0.24, move: 0.85, speed: 0.85, reach: 0.85, catch: 0.45 },
    faceoff: 0.4,
  },
  normal: {
    sk: { speed: 0.97, accel: 0.98, agility: 1, shot: 1, acc: 0.75, poke: 0.8 },
    ai: { think: 0.26, aggr: 0.9, shootiness: 1, aimErr: 0.22 },
    gk: { react: 0.2, move: 1, speed: 1, reach: 1, catch: 0.55 },
    faceoff: 0.5,
  },
  hard: {
    sk: { speed: 1.03, accel: 1.08, agility: 1.08, shot: 1.05, acc: 0.9, poke: 0.95 },
    ai: { think: 0.15, aggr: 1.2, shootiness: 1.15, aimErr: 0.12 },
    gk: { react: 0.13, move: 1.1, speed: 1.12, reach: 1.08, catch: 0.7 },
    faceoff: 0.58,
  },
};
const USER_TEAM = {
  sk: { speed: 1, accel: 1, agility: 1, shot: 1, acc: 0.8, poke: 0.85 },
  ai: { think: 0.22, aggr: 0.9, shootiness: 1, aimErr: 0.2 },
  gk: { react: 0.19, move: 1.0, speed: 1.0, reach: 1, catch: 0.58 },
};

const ROLES = { 1: ['C'], 2: ['F', 'D'], 3: ['C', 'W', 'D'] };
const ROLE_ORDER = { C: 0, F: 0, S: 0, W: 1, D: 2 };

export class Game {
  constructor(scene, settings, hooks) {
    this.scene = scene;
    this.settings = settings;
    this.hooks = hooks; // { message, sound, intermission, gameOver }
    this.rules = { offside: settings.offside, icing: settings.icing, penalties: settings.penalties };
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
    this.userTeam = 0;
    this.excitement = 0;
    this.lastFaceoffPress = -10;

    const size = settings.mode === '1v1' ? 1 : settings.mode === '2v2' ? 2 : 3;
    this.teamSize = size;
    this.skaters = [];
    let usedNumbers = new Set();
    for (let t = 0; t < 2; t++) {
      ROLES[size].forEach((role, i) => {
        let num;
        do num = 2 + Math.floor(Math.random() * 97);
        while (usedNumbers.has(num));
        usedNumbers.add(num);
        const info = {
          name: FIRST_NAMES[(Math.random() * FIRST_NAMES.length) | 0] + ' ' + LAST_NAMES[(Math.random() * LAST_NAMES.length) | 0],
          number: num,
          leftShot: Math.random() < 0.6,
        };
        const sk = new Skater(this, t, i, role, info);
        sk.model = createSkaterModel(this.teams[t], num, info.leftShot);
        scene.add(sk.model.root);
        this.skaters.push(sk);
      });
    }
    this.goalies = [0, 1].map((t) => {
      const g = new Goalie(this, t, { name: FIRST_NAMES[(Math.random() * FIRST_NAMES.length) | 0] + ' ' + LAST_NAMES[(Math.random() * LAST_NAMES.length) | 0] });
      g.model = createGoalieModel(this.teams[t]);
      scene.add(g.model.root);
      return g;
    });
    this.puck = new Puck();
    this.puckModel = createPuckModel();
    scene.add(this.puckModel.group, this.puckModel.shadow);

    // user control
    this.controlled = null;
    this.homePosition = settings.position;
    if (settings.position === 'G') this.setControl(this.goalies[0]);
    else this.setControl(this.skaters.find((s) => s.team === 0 && s.role === settings.position) || this.skaters.find((s) => s.team === 0));
  }

  dispose() {
    for (const s of this.skaters) this.scene.remove(s.model.root);
    for (const g of this.goalies) this.scene.remove(g.model.root);
    this.scene.remove(this.puckModel.group, this.puckModel.shadow);
  }

  start() {
    if (this.settings.mode === 'shootout') {
      this.period = 5;
      this.startShootout();
    } else {
      this.startPeriod();
    }
  }

  // ------------------------------------------------------------ helpers
  skillFor(team) {
    return team === this.userTeam ? USER_TEAM.sk : this.diff.sk;
  }
  goalieSkillFor(team) {
    return team === this.userTeam ? USER_TEAM.gk : this.diff.gk;
  }
  aiTuning(team) {
    return team === this.userTeam ? USER_TEAM.ai : this.diff.ai;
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

  setControl(p) {
    if (this.demo) p = null;
    if (this.controlled) this.controlled.controlled = false;
    this.controlled = p;
    if (p) p.controlled = true;
  }
  switchPlayer() {
    const mates = this.skaters.filter((s) => s.team === this.userTeam && s.canPlay() && s !== this.controlled);
    if (!mates.length) return;
    // prefer the teammate closest to the puck
    mates.sort((a, b) => Math.hypot(a.x - this.puck.x, a.z - this.puck.z) - Math.hypot(b.x - this.puck.x, b.z - this.puck.z));
    if (this.controlled && !this.controlled.isGoalie && this.controlled.hasPuck()) return;
    this.setControl(mates[0]);
  }
  toggleGoalie() {
    if (this.state.startsWith('so_')) return;
    if (this.controlled && this.controlled.isGoalie) {
      const sk = this.skaters.find((s) => s.team === this.userTeam && s.canPlay() && s.role === this.homePosition) || this.skaters.find((s) => s.team === this.userTeam && s.canPlay());
      if (sk) this.setControl(sk);
    } else {
      this.setControl(this.goalies[this.userTeam]);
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
          x = dot.x - a * 1.0;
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
        sk.input = emptyInput();
        sk.ai.plan = null;
      });
    }
    if (this.settings.autoSwitch && this.controlled && !this.controlled.isGoalie) {
      const c = this.skaters.filter((s) => s.team === this.userTeam && s.onIce()).sort((p, q) => ROLE_ORDER[p.role] - ROLE_ORDER[q.role])[0];
      if (c) this.setControl(c);
    }
    this.prevPuckX = dot.x;
  }

  dropPuck() {
    const puck = this.puck;
    const centers = [0, 1].map((t) =>
      this.skaters.filter((s) => s.team === t && s.onIce()).sort((p, q) => ROLE_ORDER[p.role] - ROLE_ORDER[q.role])[0]
    );
    let p0 = 1 - this.diff.faceoff;
    const userCenter = centers[this.userTeam] && centers[this.userTeam].controlled;
    if (userCenter) {
      const dtPress = this.time - this.lastFaceoffPress;
      if (dtPress < 0.45) p0 += 0.3; // timed the draw
      else p0 -= 0.08;
    }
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
    this.message('', winTeam === this.userTeam ? 'Face-off won!' : 'Face-off lost', '#fff', 1);
  }

  whistle(reason, dot, sub = '') {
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
    if (sk.controlled) {
      const other = this.skaters.find((s) => s.team === team && s.canPlay());
      if (other) this.setControl(other);
    }
    return this.defensiveDot(team, this.puck.z);
  }

  releasePenalty(p) {
    this.penalties.splice(this.penalties.indexOf(p), 1);
    const sk = p.player;
    sk.state = 'skate';
    sk.teleport(p.team === 0 ? -1.7 : 1.7, -(RINK.HW - 1.2), 0);
    if (!this.settings.autoSwitch && sk.team === this.userTeam && sk.role === this.homePosition && !(this.controlled && this.controlled.isGoalie)) this.setControl(sk);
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
      return true;
    }
    return false;
  }

  goalScored(team) {
    const puck = this.puck;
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
    const ppGoal = this.onIceCount(team) > this.onIceCount(1 - team);
    const shGoal = this.onIceCount(team) < this.onIceCount(1 - team);
    const name = scorer ? `#${scorer.number} ${scorer.name}` : 'Own goal';
    const ast = assists.length ? `Assists: ${assists.map((p) => '#' + p.number).join(', ')}` : 'Unassisted';
    const tag = ppGoal ? 'POWER PLAY GOAL!' : shGoal ? 'SHORTHANDED GOAL!' : 'GOAL!';
    this.goalLog.push({ team, period: this.periodLabel(), clock: this.clockText(), scorer: name, assists: assists.map((p) => '#' + p.number), tag });
    this.message(tag, `${this.teams[team].short} ${name} — ${ast}`, '#' + this.teams[team].primary.toString(16).padStart(6, '0'), 3.6);
    this.sound('horn');
    this.sound('goal', { home: team === this.userTeam });
    this.excitement = 1;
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
    if (team === this.userTeam) this.setControl(shooter);
    else this.setControl(this.goalies[this.userTeam]);
    this.state = 'so_ready';
    this.stateT = 1.6;
    const who = team === this.userTeam ? 'YOUR SHOT' : 'DEFEND THE NET';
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
      this.sound('horn');
      this.sound('goal', { home: team === this.userTeam });
      this.excitement = 1;
      so.shooter.celebrate = true;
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
    if (this.homePosition === 'G') this.setControl(this.goalies[this.userTeam]);
    else {
      const sk = this.skaters.find((s) => s.team === this.userTeam && s.role === this.homePosition && s.canPlay()) || this.skaters.find((s) => s.team === this.userTeam && s.canPlay());
      this.setControl(sk);
    }
    this.setupFaceoff(scored ? { x: 0, z: 0 } : { x: -this.attackDir[1 - team] * DOTS.END_X, z: DOTS.Z });
  }

  // ------------------------------------------------------------ user input
  applyUserInput(ui, basis) {
    const c = this.controlled;
    if (!c) return;
    const inp = c.input;
    const mx = basis.fx * ui.fwd + basis.rx * ui.right;
    const mz = basis.fz * ui.fwd + basis.rz * ui.right;
    inp.mx = mx;
    inp.mz = mz;
    if (ui.shootPressed || ui.passPressed) this.lastFaceoffPress = this.time;
    if (ui.switchPressed && !c.isGoalie) this.switchPlayer();
    else if (ui.switchPressed && c.isGoalie && !this.state.startsWith('so_')) this.toggleGoalie();
    if (ui.goaliePressed) this.toggleGoalie();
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
      // aim: lateral input picks the post, charge picks the height
      const p = c.charge;
      if (ui.shoot || c.charge > 0) {
        inp.aim = { z: Math.abs(mz) > 0.35 ? Math.sign(mz) * 0.52 : (this.goalieDefending(c.team).z > 0 ? -0.5 : 0.5), y: Math.min(0.9, 0.1 + p * 0.85) };
      }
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
    if (this.paused || this.state === 'intermission' || this.state === 'gameover' || this.state === 'init') {
      this.updateVisuals(dt);
      return;
    }
    this.time += dt;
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
      if (this.state === 'play') {
        runTeamAI(this, 0, dt);
        runTeamAI(this, 1, dt);
      } else if (!this.so.shooter.controlled) {
        shooterAI(this, this.so.shooter, dt);
      }
    } else {
      for (const s of this.skaters) if (!s.controlled) s.input = emptyInput();
    }
    if (this.controlled && userActive) this.applyUserInput(ui, basis);
    if ((this.state === 'faceoff' || this.state === 'so_ready') && this.controlled) {
      const i = this.controlled.input;
      i.mx = i.mz = 0;
    }
    // goalie AI decisions with the puck
    for (const g of this.goalies) {
      if (!g.hasPuck() || (g.controlled && !this.autoGoalie)) continue;
      if (this.state === 'so_attempt') {
        this.goalieFreeze(g);
        continue;
      }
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
      this.physicsStep(STEP);
    }

    // clocks
    if (this.state === 'play') {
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
    this.updateVisuals(dt);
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
      // the puck glides onto the blade instead of snapping to it
      const follow = 1 - Math.exp(-h * 28);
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
          if (s.team !== g.team && -vn > 6 && this.state === 'play' && Math.random() < 0.3) {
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
    if (best.team === this.userTeam && this.settings.autoSwitch && this.controlled && !this.controlled.isGoalie && this.state === 'play') this.setControl(best);
    if (this.delayedPenalty && this.delayedPenalty.offender.team === best.team) {
      this.whistle('DELAYED PENALTY', this.defensiveDot(best.team, puck.z));
    }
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

  updateVisuals(dt) {
    for (const s of this.skaters) s.model.update(s, dt, this.time);
    for (const g of this.goalies) g.model.update(g, dt, this.time);
    const p = this.puck;
    const pm = this.puckModel;
    pm.group.position.set(p.x, p.y, p.z);
    pm.group.rotation.y = p.rot;
    pm.group.visible = !(this.state === 'so_wait');
    pm.shadow.position.set(p.x, 0.004, p.z);
    pm.shadow.visible = p.y > 0.05;
    pm.ring.visible = !p.goalieHolder;
  }

  // ------------------------------------------------------------ HUD data
  hud() {
    const pp = [0, 1].map((t) => this.penalties.filter((p) => p.team === t));
    return {
      teams: this.teams,
      score: this.score,
      shots: this.shots,
      period: this.periodLabel(),
      clock: this.so ? '' : this.clockText(),
      penalties: pp.map((list) => list.map((p) => ({ num: p.player.number, time: this.clockText(p.time), type: p.type }))),
      delayed: this.delayedPenalty ? this.teams[this.delayedPenalty.offender.team].short : null,
      so: this.so && !this.so.penalty ? this.so.results : null,
      controlled: this.controlled,
      state: this.state,
    };
  }
}
