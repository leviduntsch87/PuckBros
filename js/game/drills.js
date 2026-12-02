// Training drills, scored with bronze / silver / gold medals.
//
// A drill runs inside a normal Game in training mode. The game calls:
//   start()            once, after the players are built
//   ai(dt)             every frame while live, to drive the bots
//   update(dt)         every frame while live (timers, gates, lost pucks)
//   onGoal(y, z)       the puck crossed a goal line
//   onWhistle(reason)  play stopped (goalie froze it, puck out of play)
//   afterWait()        a pause set with wait() is over
// and finish() hands the result to hooks.drillDone.

import * as THREE from '../../vendor/three.module.js';
import { RINK, GOAL, clamp, rand } from '../core/constants.js';
import { emptyInput } from './player.js';
import { steer, clearInput } from './ai.js';

export const DRILLS = [
  { id: 'slalom', name: 'Stickhandling Slalom', icon: '〰️', kind: 'Handling', desc: 'Weave through every gate with the puck, then bury it in the empty net. Fastest time wins.', medals: [900, 1300, 1700], size: 1 },
  { id: 'targets', name: 'Target Practice', icon: '🎯', kind: 'Shooting', desc: '10 pucks. Hit the lit target in the net for 300, any other target for 100, the net for 50.', medals: [900, 1500, 2100], size: 1 },
  { id: 'passing', name: 'Passing Lanes', icon: '🔁', kind: 'Passing', desc: 'Hit your teammate in the blue circle as many times as you can in 60 seconds.', medals: [600, 1000, 1400], size: 2 },
  { id: 'speed', name: 'Speed Lap', icon: '⚡', kind: 'Skating', desc: 'Skate through every ring around the rink as fast as you can. Sprint with Shift.', medals: [1000, 1450, 1800], size: 1 },
  { id: 'breakaway', name: 'Breakaway Challenge', icon: '🥅', kind: 'Scoring', desc: '6 breakaways against the goalie. Score fast for bonus points.', medals: [800, 1300, 1800], size: 1 },
  { id: 'barrage', name: 'Goalie Shot Barrage', icon: '🧤', kind: 'Goalie', desc: 'You are in net. Stop as many of the 15 shots as you can. Saves in a row score extra.', medals: [1250, 1600, 1950], size: 1 },
];
export const drillById = (id) => DRILLS.find((d) => d.id === id);
export function medalFor(def, score) {
  let m = 0;
  def.medals.forEach((t, i) => {
    if (score >= t) m = i + 1;
  });
  return m;
}

const fmt = (t) => {
  t = Math.max(0, t);
  return `${Math.floor(t / 60)}:${String(Math.floor(t % 60)).padStart(2, '0')}.${Math.floor((t % 1) * 10)}`;
};

const mat = (color, opacity = 1) => new THREE.MeshBasicMaterial({ color, transparent: opacity < 1, opacity, side: THREE.DoubleSide, depthWrite: opacity >= 1 });

class Drill {
  constructor(game, def) {
    this.g = game;
    this.def = def;
    this.score = 0;
    this.t = 0; // time spent live
    this.objs = [];
    this.info = '';
    this.done = false;
    this.after = null;
  }
  get a() {
    return this.g.attackDir[0];
  }
  X(u) {
    return this.a * u;
  }
  get me() {
    return this.g.skaters.find((s) => s.team === 0);
  }
  add(o) {
    this.g.scene.add(o);
    this.objs.push(o);
    return o;
  }
  dispose() {
    for (const o of this.objs) this.g.scene.remove(o);
    this.objs = [];
  }
  // show just these players
  cast({ skaters = [], goalies = [] }) {
    const g = this.g;
    for (const s of g.skaters) {
      const on = skaters.includes(s);
      s.state = on ? 'skate' : 'bench';
      s.visible = on;
    }
    g.goalies.forEach((k, i) => {
      k.active = k.visible = goalies.includes(i);
      k.reset();
    });
  }
  control(e) {
    this.g.setControlFor(this.g.local, e);
  }
  // put a skater somewhere facing a point, optionally with the puck on the stick
  place(sk, x, z, lookX, lookZ, withPuck) {
    sk.teleport(x, z, Math.atan2(lookX - x, lookZ - z));
    sk.input = emptyInput();
    sk.ai.plan = null;
    sk.aimPt = null;
    if (withPuck) this.givePuck(sk);
  }
  givePuck(sk) {
    const p = this.g.puck;
    p.reset(sk.x + Math.sin(sk.facing) * 0.7, sk.z + Math.cos(sk.facing) * 0.7, 0);
    p.sogCounted = false;
    p.passTarget = null;
    p.holder = sk;
    p.touch(sk);
  }
  wait(t, fn, text, sub, color = '#ffffff') {
    const g = this.g;
    g.state = 'train_wait';
    g.stateT = t;
    g.puck.holder = null;
    this.after = fn;
    if (text || sub) g.message(text || '', sub || '', color, Math.min(t, 2.2));
  }
  afterWait() {
    const f = this.after;
    this.after = null;
    if (f) f();
    if (!this.done && this.g.state === 'train_wait') this.g.state = 'play';
  }
  go() {
    this.g.state = 'play';
    this.g.prevPuckX = this.g.puck.x;
  }
  start() {}
  ai() {}
  update(dt) {
    this.t += dt;
  }
  onGoal() {}
  onWhistle() {}
  finish(text) {
    if (this.done) return;
    this.done = true;
    this.score = Math.max(0, Math.round(this.score));
    this.medal = medalFor(this.def, this.score);
    const g = this.g;
    g.state = 'drill_done';
    g.puck.holder = null;
    g.sound('horn');
    g.message(text || 'DRILL COMPLETE', `${this.score} points`, '#ffd54f', 2.5);
    setTimeout(() => g.hooks.drillDone && g.hooks.drillDone(this), 1300);
  }
  hud() {
    return { title: this.def.name, time: fmt(this.clock()), score: Math.round(this.score), info: this.info, medals: this.def.medals };
  }
  clock() {
    return this.t;
  }
}

// ------------------------------------------------------------------ slalom
class Slalom extends Drill {
  start() {
    const g = this.g;
    const me = this.me;
    this.cast({ skaters: [me], goalies: [] });
    this.control(me);
    this.gates = [];
    for (let i = 0; i < 7; i++) {
      const u = -18 + i * 6;
      const z = (i % 2 ? 1 : -1) * 2.0;
      const grp = new THREE.Group();
      const poleM = mat(0xff7a1a);
      for (const sd of [-1, 1]) {
        const pole = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.55, 12), poleM);
        pole.position.set(0, 0.27, sd * 1.4);
        grp.add(pole);
      }
      const lineM = mat(0xffffff, 0.55);
      const line = new THREE.Mesh(new THREE.PlaneGeometry(0.12, 2.8), lineM);
      line.rotation.x = -Math.PI / 2;
      line.position.y = 0.012;
      grp.add(line);
      grp.position.set(this.X(u), 0, z);
      this.add(grp);
      this.gates.push({ u, z, grp, poleM, lineM, state: 0 });
    }
    this.next = 0;
    this.missed = 0;
    this.penalty = 0;
    this.prevU = -24;
    this.looseT = 0;
    this.place(me, this.X(-24), 0, this.X(0), 0, true);
    this.paint();
    this.wait(1.6, () => this.go(), 'SLALOM', 'Go through the gates with the puck — clock starts now!', '#ffd54f');
    this.after = () => this.go();
  }
  paint() {
    this.gates.forEach((gt, i) => {
      const c = gt.state === 1 ? 0x9e9e9e : gt.state === 2 ? 0xff5252 : i === this.next ? 0x22ff66 : 0xff7a1a;
      gt.poleM.color.setHex(c);
      gt.lineM.color.setHex(i === this.next ? 0x22ff66 : 0xffffff);
      gt.lineM.opacity = i === this.next ? 0.8 : gt.state ? 0.15 : 0.45;
    });
    const left = this.gates.length - this.next;
    this.info = left > 0 ? `Gate ${this.next + 1} / ${this.gates.length}${this.missed ? ` · ${this.missed} missed (+3s)` : ''}` : 'Shoot it into the empty net!';
  }
  update(dt) {
    super.update(dt);
    const me = this.me;
    const g = this.g;
    const p = g.puck;
    const u = this.a * me.x;
    const gt = this.gates[this.next];
    if (gt && this.prevU < gt.u && u >= gt.u) {
      const near = Math.hypot(p.x - me.x, p.z - me.z) < 1.6;
      if (Math.abs(me.z - gt.z) < 1.45 && near) {
        gt.state = 1;
        g.sound('stick', { soft: true });
      } else {
        gt.state = 2;
        this.missed++;
        g.message('', 'Missed a gate! +3 seconds', '#ff8a80', 1);
      }
      this.next++;
      this.paint();
    }
    this.prevU = u;
    // lost the puck for a while: it comes back, with a time penalty
    this.looseT = p.holder === me ? 0 : this.looseT + dt;
    if (this.looseT > (p.shooter === me && this.next >= this.gates.length ? 3 : 2.2)) {
      this.penalty += 2;
      g.message('', 'Lost the puck: +2 seconds', '#ff8a80', 1.2);
      this.givePuck(me);
      this.looseT = 0;
    }
  }
  clock() {
    return this.t + this.missed * 3 + this.penalty;
  }
  onGoal() {
    if (this.next < this.gates.length) {
      // scored before finishing the course: puck back, keep going
      this.wait(0.6, () => this.givePuck(this.me), '', 'Finish the gates first!');
      return;
    }
    this.score = 2500 - this.clock() * 100;
    this.finish('FINISHED!');
  }
  onWhistle() {
    this.wait(0.5, () => {
      this.penalty += 2;
      this.givePuck(this.me);
    }, '', 'Puck out: +2 seconds');
  }
}

// ------------------------------------------------------------------ target practice
const TARGETS = [[-0.62, 0.92], [0.62, 0.92], [-0.62, 0.22], [0.62, 0.22]];
class Targets extends Drill {
  start() {
    const me = this.me;
    this.cast({ skaters: [me], goalies: [] });
    this.control(me);
    this.pucks = 10;
    this.n = 0;
    this.spots = [[15, 0], [13, -5], [13, 5], [10, -2.5], [10, 2.5]];
    const s = this.a;
    const grp = new THREE.Group();
    grp.position.set(s * (RINK.GOAL_X - 0.03), 0, 0);
    grp.rotation.y = s > 0 ? -Math.PI / 2 : Math.PI / 2;
    this.add(grp);
    this.tg = TARGETS.map(([z, y]) => {
      const m = mat(0xffffff, 0.85);
      const ring = new THREE.Mesh(new THREE.RingGeometry(0.12, 0.2, 28), m);
      const dot = new THREE.Mesh(new THREE.CircleGeometry(0.06, 16), m);
      const t = new THREE.Group();
      t.add(ring, dot);
      t.position.set(s * z, y, 0);
      t.renderOrder = 5;
      grp.add(t);
      return { z, y, m, t };
    });
    this.nextPuck(true);
  }
  nextPuck(first) {
    if (this.n >= this.pucks) {
      this.finish();
      return;
    }
    this.lit = (Math.random() * TARGETS.length) | 0;
    this.tg.forEach((t, i) => {
      t.m.color.setHex(i === this.lit ? 0x22ff66 : 0xffffff);
      t.m.opacity = i === this.lit ? 1 : 0.55;
    });
    const [u, z] = this.spots[this.n % this.spots.length];
    this.place(this.me, this.X(u), z, this.X(RINK.GOAL_X), 0, true);
    this.shotT = 0;
    this.n++;
    this.info = `Puck ${this.n} / ${this.pucks} · aim for the green target`;
    this.wait(first ? 1.6 : 0.6, () => this.go(), first ? 'TARGET PRACTICE' : '', first ? 'Hold Space to aim with WASD, release to shoot' : '');
    this.after = () => this.go();
  }
  update(dt) {
    super.update(dt);
    const p = this.g.puck;
    this.shotT += dt;
    if (p.holder === this.me) return;
    // a shot that doesn't go in is a miss after a moment
    if (this.shotT > 9 || (p.shooter && this.g.time - (p.shotTime || 0) > 1.6) || (!p.shooter && p.holder !== this.me && this.shotT > 3)) this.result(0, 'MISS');
  }
  result(points, text) {
    this.score += points;
    const col = points >= 300 ? '#69f0ae' : points ? '#ffd54f' : '#ff8a80';
    this.wait(1.1, () => this.nextPuck(), text, points ? `+${points}` : 'No points', col);
  }
  onGoal(y, z) {
    const s = this.a;
    let best = -1;
    let bd = 9;
    this.tg.forEach((t, i) => {
      const d = Math.hypot(t.z - z * 1, t.y - y);
      if (d < bd) {
        bd = d;
        best = i;
      }
    });
    void s;
    if (bd < 0.24 && best === this.lit) this.result(300, 'BULLSEYE!');
    else if (bd < 0.24) this.result(100, 'TARGET');
    else this.result(50, 'GOAL');
  }
  onWhistle() {
    this.result(0, 'MISS');
  }
}

// ------------------------------------------------------------------ passing
const ZONES = [[8, -7], [16, 5], [0, 7], [-8, -6], [14, -2], [4, -2], [-6, 5], [10, 8]];
class Passing extends Drill {
  start() {
    const g = this.g;
    const [me, mate] = g.skaters.filter((s) => s.team === 0);
    this.meS = me;
    this.mate = mate;
    this.cast({ skaters: [me, mate], goalies: [] });
    this.control(me);
    this.limit = 60;
    this.passes = 0;
    this.zoneI = 0;
    const ringM = mat(0x29b6f6, 0.8);
    this.ring = this.add(new THREE.Mesh(new THREE.RingGeometry(1.5, 1.8, 40), ringM));
    this.ring.rotation.x = -Math.PI / 2;
    this.ring.position.y = 0.015;
    this.moveZone();
    this.place(me, this.X(-4), 0, this.X(0), 0, true);
    this.place(mate, this.zone.x, this.zone.z, me.x, me.z, false);
    this.holdT = 0;
    this.last = me;
    this.info = 'Pass with F toward your teammate';
    this.wait(1.6, () => this.go(), 'PASSING LANES', 'Pass (F) to the teammate in the blue circle', '#ffd54f');
    this.after = () => this.go();
  }
  get me() {
    return this.meS;
  }
  moveZone() {
    const [u, z] = ZONES[this.zoneI++ % ZONES.length];
    this.zone = { x: this.X(u), z };
    this.ring.position.x = this.zone.x;
    this.ring.position.z = this.zone.z;
  }
  ai(dt) {
    const g = this.g;
    const m = this.mate;
    const p = g.puck;
    clearInput(m);
    if (p.holder === m) {
      // look back at you, then return it
      this.holdT += dt;
      m.input.mx = m.input.mz = 0;
      m.input.faceAngle = Math.atan2(this.me.x - m.x, this.me.z - m.z);
      if (this.holdT > 0.5) {
        m.input.pass = true;
        m.input.passDir = { x: this.me.x - m.x, z: this.me.z - m.z };
      }
      return;
    }
    this.holdT = 0;
    // a pass coming his way: step onto its line and stop it
    if (!p.holder && p.speed > 2) {
      const vx = p.vx / p.speed;
      const vz = p.vz / p.speed;
      const along = (m.x - p.x) * vx + (m.z - p.z) * vz;
      if (along > 0) {
        const ix = p.x + vx * along;
        const iz = p.z + vz * along;
        if (Math.hypot(ix - m.x, iz - m.z) < 4) {
          // put the blade, not the skates, on the puck's line
          const bw = m.bladeWorld();
          steer(m, ix - (bw.x - m.x), iz - (bw.z - m.z), { arrive: 0.8 });
          m.input.faceAngle = Math.atan2(-vx, -vz);
          return;
        }
      }
    }
    const loose = !p.holder && p.speed < 5;
    if (loose && Math.hypot(p.x - m.x, p.z - m.z) < Math.hypot(p.x - this.me.x, p.z - this.me.z)) steer(m, p.x, p.z);
    else steer(m, this.zone.x, this.zone.z, { arrive: 1.5 });
  }
  update(dt) {
    super.update(dt);
    const p = this.g.puck;
    const h = p.holder;
    // was he in the circle when you let the pass go?
    if (!h && this.last === this.me && p.passTarget === this.mate && this.sentInZone === undefined) {
      this.sentInZone = Math.hypot(this.mate.x - this.zone.x, this.mate.z - this.zone.z) < 2.2;
    }
    if (h && h !== this.last) {
      if (h === this.mate && this.last === this.me) {
        const inZone = this.sentInZone ?? Math.hypot(this.mate.x - this.zone.x, this.mate.z - this.zone.z) < 2.2;
        const pts = inZone ? 100 : 30;
        this.score += pts;
        this.passes++;
        this.g.message('', inZone ? `Perfect pass! +${pts}` : `Pass outside the circle +${pts}`, inZone ? '#69f0ae' : '#ffd54f', 0.9);
        this.moveZone();
      }
      this.sentInZone = undefined;
      this.last = h;
    }
    this.info = `${this.passes} pass${this.passes === 1 ? '' : 'es'}`;
    // a puck nobody gets to comes back to you
    this.looseT = !h && p.speed < 2 ? (this.looseT || 0) + dt : 0;
    if (this.looseT > 2.5) {
      this.looseT = 0;
      this.givePuck(this.me);
      this.last = this.me;
    }
    if (this.t >= this.limit) this.finish("TIME'S UP");
  }
  clock() {
    return this.limit - this.t;
  }
  onGoal() {
    this.wait(0.5, () => this.givePuck(this.me), '', 'Pass it, don\'t shoot it!');
  }
  onWhistle() {
    this.wait(0.5, () => this.givePuck(this.me), '', 'New puck');
  }
}

// ------------------------------------------------------------------ speed lap
const RINGS = [[12, -8], [21, 0], [12, 8], [0, 9], [-12, 8], [-21, 0], [-12, -8], [0, -8.5]];
class Speed extends Drill {
  get noPuck() {
    return true;
  }
  start() {
    const me = this.me;
    this.cast({ skaters: [me], goalies: [] });
    this.control(me);
    this.next = 0;
    this.rings = RINGS.map(([u, z], i) => {
      const m = mat(0xffffff, 0.5);
      const r = this.add(new THREE.Mesh(new THREE.RingGeometry(1.55, 1.9, 40), m));
      r.rotation.x = -Math.PI / 2;
      r.position.set(this.X(u), 0.015, z);
      const post = this.add(new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.05, 1.4, 8), m));
      post.position.set(this.X(u), 0.7, z);
      return { x: this.X(u), z, m, last: i === RINGS.length - 1 };
    });
    this.g.puck.reset(this.X(-29.5), 0, 0); // tucked away behind your own net
    this.place(me, this.X(-1), -8.5, this.X(12), -8, false);
    this.paint();
    this.wait(1.6, () => this.go(), 'SPEED LAP', 'Skate through every ring. Shift to sprint!', '#ffd54f');
    this.after = () => this.go();
  }
  paint() {
    this.rings.forEach((r, i) => {
      r.m.color.setHex(i === this.next ? 0x22ff66 : i < this.next ? 0x9e9e9e : 0xffffff);
      r.m.opacity = i === this.next ? 0.95 : i < this.next ? 0.15 : 0.45;
    });
    this.info = `Ring ${Math.min(this.next + 1, this.rings.length)} / ${this.rings.length}`;
  }
  update(dt) {
    super.update(dt);
    const r = this.rings[this.next];
    const me = this.me;
    if (r && Math.hypot(me.x - r.x, me.z - r.z) < 1.9) {
      this.next++;
      this.g.sound('stick', { soft: true });
      this.paint();
      if (this.next >= this.rings.length) {
        this.score = 3000 - this.t * 100;
        this.finish('FINISHED!');
      }
    }
    if (this.t > 60) {
      this.score = 0;
      this.finish("TIME'S UP");
    }
  }
}

// ------------------------------------------------------------------ breakaways
class Breakaway extends Drill {
  start() {
    const me = this.me;
    this.cast({ skaters: [me], goalies: [1] });
    this.control(me);
    this.tries = 6;
    this.n = 0;
    this.goals = 0;
    this.next(true);
  }
  next(first) {
    if (this.n >= this.tries) {
      this.finish();
      return;
    }
    this.n++;
    this.attT = 0;
    this.g.goalies[1].reset();
    this.place(this.me, this.X(0), rand(-2, 2), this.X(RINK.GOAL_X), 0, true);
    this.info = `Breakaway ${this.n} / ${this.tries} · ${this.goals} goal${this.goals === 1 ? '' : 's'}`;
    this.wait(first ? 1.6 : 0.9, () => this.go(), first ? 'BREAKAWAY CHALLENGE' : '', first ? 'Beat the goalie — the faster you score, the more points' : '');
    this.after = () => this.go();
  }
  update(dt) {
    super.update(dt);
    this.attT += dt;
    const p = this.g.puck;
    if (this.attT > 8 || (p.holder !== this.me && p.shooter && this.g.time - (p.shotTime || 0) > 2.2)) this.result(false, this.attT > 8 ? 'Too slow!' : 'Missed');
  }
  result(goal, sub) {
    let pts = 0;
    if (goal) {
      this.goals++;
      pts = 400 + Math.round(Math.max(0, 8 - this.attT) * 15);
    }
    this.score += pts;
    this.wait(1.3, () => this.next(), goal ? 'GOAL!' : 'NO GOAL', goal ? `+${pts}` : sub, goal ? '#69f0ae' : '#ff8a80');
  }
  onGoal() {
    this.result(true);
  }
  onWhistle() {
    this.result(false, 'Saved!');
  }
}

// ------------------------------------------------------------------ goalie barrage
class Barrage extends Drill {
  start() {
    const g = this.g;
    this.shooter = g.skaters.find((s) => s.team === 1);
    this.cast({ skaters: [this.shooter], goalies: [0] });
    this.control(g.goalies[0]);
    this.shots = 15;
    this.n = 0;
    this.saves = 0;
    this.streak = 0;
    this.next(true);
  }
  next(first) {
    if (this.n >= this.shots) {
      this.finish();
      return;
    }
    this.n++;
    this.g.goalies[0].reset();
    // the shooter attacks your net, at the -a end
    const a1 = this.g.attackDir[1];
    const net = a1 * RINK.GOAL_X;
    const d = rand(7, 15);
    const z = rand(-6, 6) * clamp(d / 12, 0.4, 1);
    this.place(this.shooter, net - a1 * d, z, net, 0, true);
    this.fireT = rand(0.35, 0.9);
    this.fired = false;
    this.shotAt = 0;
    this.info = `Shot ${this.n} / ${this.shots} · ${this.saves} saves${this.streak > 1 ? ` · streak ${this.streak}` : ''}`;
    this.wait(first ? 1.8 : 0.8, () => this.go(), first ? 'SHOT BARRAGE' : '', first ? 'Move with WASD, hold Space to drop into the butterfly' : '');
    this.after = () => this.go();
  }
  ai(dt) {
    const s = this.shooter;
    clearInput(s);
    s.input.mx = s.input.mz = 0;
    if (!this.fired && s.hasPuck()) {
      this.fireT -= dt;
      if (this.fireT <= 0) {
        this.fired = true;
        const corner = Math.random() < 0.5 ? -1 : 1;
        const high = Math.random() < 0.5;
        s.queueShot(rand(0.45, 1), { z: corner * rand(0.45, 0.78), y: high ? rand(0.75, 1.05) : rand(0.08, 0.3) });
      }
    }
  }
  update(dt) {
    super.update(dt);
    const p = this.g.puck;
    if (this.fired && !this.shotAt && p.shooter === this.shooter) this.shotAt = this.t;
    // shot didn't go in: a save (if it was on net) or a miss
    if (this.shotAt && this.t - this.shotAt > 1.8) this.result(p.sogCounted ? 'save' : 'miss');
    if (!this.shotAt && this.fired && this.t > 30) this.result('miss');
  }
  result(kind) {
    let pts = 0;
    if (kind === 'save') {
      this.saves++;
      this.streak++;
      pts = 100 + 10 * (this.streak - 1);
    } else if (kind === 'goal') this.streak = 0;
    this.score += pts;
    const txt = kind === 'save' ? 'SAVE!' : kind === 'goal' ? 'GOAL AGAINST' : 'WIDE';
    this.wait(1.1, () => this.next(), txt, pts ? `+${pts}` : kind === 'miss' ? 'Missed the net — no points' : 'No points', kind === 'save' ? '#69f0ae' : kind === 'goal' ? '#ff8a80' : '#ffffff');
  }
  onGoal() {
    this.result('goal');
  }
  onWhistle(reason) {
    this.result(reason === 'WHISTLE' || this.g.puck.sogCounted ? 'save' : 'miss');
  }
}

const KINDS = { slalom: Slalom, targets: Targets, passing: Passing, speed: Speed, breakaway: Breakaway, barrage: Barrage };
export function createDrill(game, id) {
  const def = drillById(id);
  return def ? new KINDS[id](game, def) : null;
}
