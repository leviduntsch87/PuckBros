// Goal replays. The game keeps the last few seconds of every player's pose; after a
// goal it plays them back (slowing down near the goal) and then puts everything back
// exactly as it was. Only what the models draw is touched, never the simulation.

const SKATER_NUM = ['x', 'z', 'facing', 'vx', 'vz', 'blade.lx', 'blade.ly', 'blade.lz', 'anim.windup', 'anim.stop', 'anim.stopSide', 'anim.twist', 'anim.accel', 'anim.follow', 'anim.stride', 'anim.dangle', 'anim.look'];
const SKATER_RAW = ['visible', 'celebrate', 'backskating', 'state'];
const GOALIE_NUM = ['x', 'z', 'facing', 'vx', 'vz', 'butterfly', 'glove.lx', 'glove.ly', 'glove.lz', 'blocker.lx', 'blocker.ly', 'blocker.lz', 'stick.lx', 'stick.lz'];
const GOALIE_RAW = ['visible', 'active'];
const PUCK_NUM = ['x', 'y', 'z', 'rot'];
const PUCK_RAW = ['holder', 'goalieHolder', 'inNet'];
const ANGLES = new Set(['facing']);

const getter = (path) => {
  const [a, b] = path.split('.');
  return b ? (o) => (o[a] ? o[a][b] : 0) || 0 : (o) => o[a];
};
const setter = (path) => {
  const [a, b] = path.split('.');
  return b ? (o, v) => o[a] && (o[a][b] = v) : (o, v) => (o[a] = v);
};
const plan = (num, raw) => ({
  num: num.map((p) => ({ p, get: getter(p), set: setter(p), ang: ANGLES.has(p) })),
  raw: raw.map((p) => ({ get: getter(p), set: setter(p) })),
});
const PLANS = { s: plan(SKATER_NUM, SKATER_RAW), g: plan(GOALIE_NUM, GOALIE_RAW), p: plan(PUCK_NUM, PUCK_RAW) };

function grab(o, pl) {
  return { n: pl.num.map((f) => Number(f.get(o)) || 0), r: pl.raw.map((f) => f.get(o)) };
}
function put(o, pl, a, b, k) {
  pl.num.forEach((f, i) => {
    let v = a.n[i];
    if (b) {
      let d = b.n[i] - v;
      if (f.ang) d = Math.atan2(Math.sin(d), Math.cos(d));
      v += d * k;
    }
    f.set(o, v);
  });
  const r = b && k > 0.5 ? b.r : a.r;
  pl.raw.forEach((f, i) => f.set(o, r[i]));
}

const KEEP = 7; // seconds of history
const BEFORE = 4.2; // replay starts this long before the goal
const AFTER = 1.2; // ...and runs this long after it, so the puck is seen settling in the net
const SLOW_FROM = 1.3; // last part before the goal plays in slow motion

export class Replay {
  constructor(game) {
    this.game = game;
    this.frames = [];
    this.lastAt = -1;
    this.active = false;
    this.pending = null;
  }

  snapshot() {
    const g = this.game;
    return {
      s: g.skaters.map((o) => grab(o, PLANS.s)),
      g: g.goalies.map((o) => grab(o, PLANS.g)),
      p: grab(g.puck, PLANS.p),
    };
  }

  apply(a, b, k) {
    const g = this.game;
    g.skaters.forEach((o, i) => put(o, PLANS.s, a.s[i], b && b.s[i], k));
    g.goalies.forEach((o, i) => put(o, PLANS.g, a.g[i], b && b.g[i], k));
    put(g.puck, PLANS.p, a.p, b && b.p, k);
  }

  // called every simulation frame
  record() {
    const g = this.game;
    if (this.active) return;
    const t = g.time;
    if (t - this.lastAt < 1 / 61) return; // every frame, so the net impact is not missed
    this.lastAt = t;
    this.frames.push({ t, d: this.snapshot() });
    while (this.frames.length && t - this.frames[0].t > KEEP) this.frames.shift();
  }

  clear() {
    this.frames = [];
    this.pending = null;
  }

  // a goal was just scored: replay it once the celebration has had a moment
  goal(delay = 1.4) {
    this.pending = { goalAt: this.game.time, startAt: this.game.time + delay };
  }

  // returns true when a replay starts
  maybeStart() {
    const p = this.pending;
    if (!p || this.game.time < p.startAt) return false;
    this.pending = null;
    const from = p.goalAt - BEFORE;
    const to = p.goalAt + AFTER;
    const clip = this.frames.filter((f) => f.t >= from && f.t <= to);
    if (clip.length < 10) return false;
    this.clip = clip;
    this.goalAt = p.goalAt;
    this.t = clip[0].t;
    this.live = this.snapshot();
    this.active = true;
    return true;
  }

  // advance playback; returns false when it has finished
  tick(dt) {
    if (!this.active) return false;
    // slow motion from just before the goal until the net has caught the puck
    const slow = this.t > this.goalAt - SLOW_FROM && this.t < this.goalAt + 0.45;
    this.rate = slow ? 0.4 : 1;
    this.t += dt * this.rate;
    const c = this.clip;
    if (this.t >= c[c.length - 1].t) {
      this.stop();
      return false;
    }
    let i = 0;
    while (i < c.length - 2 && c[i + 1].t < this.t) i++;
    const a = c[i];
    const b = c[i + 1];
    const k = Math.min(1, Math.max(0, (this.t - a.t) / Math.max(1e-4, b.t - a.t)));
    this.apply(a.d, b.d, k);
    return true;
  }

  stop() {
    if (!this.active) return;
    this.active = false;
    this.apply(this.live, null, 0);
    this.live = null;
    this.clip = null;
  }
}
