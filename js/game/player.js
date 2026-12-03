import { RINK, GOAL, PUCK, SKATER, G, clamp, lerp, rotateToward, angleTo, wrapAngle, rand } from '../core/constants.js';
import { boardContact, collideCircleWithGoals, launchVelocity } from './physics.js';

export function emptyInput() {
  return { mx: 0, mz: 0, sprint: false, back: false, stop: false, shoot: false, pass: false, check: false, poke: false, faceAngle: undefined, aim: null, passDir: null };
}

// ======================================================================= Skater

export class Skater {
  constructor(game, team, idx, role, info) {
    this.game = game;
    this.team = team;
    this.idx = idx;
    this.role = role; // 'C', 'W', 'D', 'F', 'S'
    this.name = info.name;
    this.number = info.number;
    this.leftShot = info.leftShot;
    this.side = info.leftShot ? 1 : -1;
    this.isGoalie = false;
    this.x = 0;
    this.z = 0;
    this.vx = 0;
    this.vz = 0;
    this.facing = 0;
    this.state = 'skate';
    this.visible = true;
    this.input = emptyInput();
    this.controlled = false;
    this.stamina = 1;
    this.bodyRadius = 0.26;
    this.blade = { lx: this.side * 0.38, ly: 0.02, lz: 1.0 };
    this.anim = { stride: Math.random() * 6, windup: 0, accel: 0, stop: 0, stopSide: 1, twist: 0, look: 0, follow: 0 };
    this.celebrate = false;
    this.backskating = false;
    this.charge = 0;
    this.pokeT = 0;
    this.pokeCD = 0;
    this.pokeResolved = false;
    this.checkT = 0;
    this.checkCD = 0;
    this.pickupCD = 0;
    this.downT = 0;
    this.passCD = 0;
    this.queuedShot = null;
    this.sweep = null;
    this.stats = { g: 0, a: 0, sog: 0, pim: 0 };
    this.ai = { decideT: 0, target: null, plan: null };
  }

  onIce() {
    return (this.state === 'skate' || this.state === 'down') && this.visible;
  }
  canPlay() {
    return this.state === 'skate' && this.visible;
  }
  get speed() {
    return Math.hypot(this.vx, this.vz);
  }
  get dirX() {
    return Math.sin(this.facing);
  }
  get dirZ() {
    return Math.cos(this.facing);
  }
  hasPuck() {
    return this.game.puck.holder === this;
  }
  localToWorld(lx, lz) {
    const c = Math.cos(this.facing);
    const s = Math.sin(this.facing);
    return { x: this.x + lx * c + lz * s, z: this.z - lx * s + lz * c };
  }
  bladeWorld() {
    return this.localToWorld(this.blade.lx, this.blade.lz);
  }
  skill() {
    return this.game.skillFor(this.team);
  }

  teleport(x, z, facing) {
    this.x = this.px = x;
    this.z = this.pz = z;
    this.vx = this.vz = 0;
    this.facing = this.pf = facing;
    this.turnVel = 0;
    this.charge = 0;
    this.queuedShot = null;
    this.sweep = null;
    this.pokeT = this.checkT = 0;
    this.anim.windup = 0;
    this.celebrate = false;
    if (this.state === 'down') this.state = 'skate';
  }

  knockDown(time = 1.1) {
    this.state = 'down';
    this.downT = time;
    this.charge = 0;
    this.queuedShot = null;
    this.sweep = null;
    if (this.hasPuck()) {
      const p = this.game.puck;
      p.holder = null;
      p.vx = this.vx * 0.8 + rand(-2, 2);
      p.vz = this.vz * 0.8 + rand(-2, 2);
      this.pickupCD = 0.6;
    }
  }

  // ---------------------------------------------------------- movement physics
  step(dt) {
    if (this.state === 'box' || this.state === 'bench') return;
    const game = this.game;
    this.pokeT = Math.max(0, this.pokeT - dt);
    this.pokeCD = Math.max(0, this.pokeCD - dt);
    this.checkT = Math.max(0, this.checkT - dt);
    this.checkCD = Math.max(0, this.checkCD - dt);
    this.pickupCD = Math.max(0, this.pickupCD - dt);
    this.passCD = Math.max(0, this.passCD - dt);
    this.anim.follow = Math.max(0, this.anim.follow - dt * 3);
    this.anim.stop = Math.max(0, this.anim.stop - dt * 4);
    this.anim.accel = Math.max(0, this.anim.accel - dt * 3);
    // faceoff stance: crouch in while the linesman holds the puck, spring up on the drop
    const foT = game.state === 'faceoff' ? this.drawPose || 0 : 0;
    this.anim.faceoff = lerp(this.anim.faceoff || 0, foT, 1 - Math.exp(-dt * (foT > (this.anim.faceoff || 0) ? 4 : 9)));
    this.backskating = false;

    let speed = this.speed;

    if (this.state === 'down') {
      this.downT -= dt;
      const k = Math.max(0, 1 - 2.2 * dt);
      this.vx *= k;
      this.vz *= k;
      if (this.downT <= 0) this.state = 'skate';
    } else {
      const inp = this.input;
      const sk = this.skill();
      let mx = inp.mx;
      let mz = inp.mz;
      let mag = Math.hypot(mx, mz);
      if (mag > 1) {
        mx /= mag;
        mz /= mag;
        mag = 1;
      }
      const sprinting = inp.sprint && this.stamina > 0.04 && mag > 0.2;
      if (sprinting) this.stamina = Math.max(0, this.stamina - dt * 0.16);
      else this.stamina = Math.min(1, this.stamina + dt * (mag > 0.2 ? 0.07 : 0.14));
      const tired = 0.85 + 0.15 * this.stamina;
      const hasPuck = this.hasPuck();
      const maxF = (sprinting ? SKATER.SPRINT : SKATER.WALK) * sk.speed * tired * (hasPuck ? 0.94 : 1);

      const velAngle = Math.atan2(this.vx, this.vz);
      if (inp.stop && speed > 0.8) {
        this.hockeyStop(dt, speed, velAngle);
      } else if (inp.back) {
        // backward skating: hold facing, translate freely (C-cuts / crossovers)
        this.backskating = true;
        if (inp.faceAngle !== undefined) this.facing = rotateToward(this.facing, inp.faceAngle, 5 * dt);
        if (mag > 0.1) {
          const maxB = (sprinting ? SKATER.BACK_SPRINT : SKATER.BACK) * sk.speed * tired;
          let dvx = mx * maxB - this.vx;
          let dvz = mz * maxB - this.vz;
          const dl = Math.hypot(dvx, dvz);
          const acc = 5.4 * sk.accel * dt;
          if (dl > acc) {
            dvx *= acc / dl;
            dvz *= acc / dl;
          }
          this.vx += dvx;
          this.vz += dvz;
          this.anim.stride += (1.5 + speed * 0.9) * dt;
        }
      } else if (mag > 0.1) {
        const desired = Math.atan2(mx, mz);
        if (speed > 4.2 && Math.abs(angleTo(velAngle, desired)) > 2.15) {
          // reversing direction at speed: dig in with a hockey stop
          this.hockeyStop(dt, speed, velAngle);
        } else {
          const turnRate = lerp(11, 3.3, clamp(speed / SKATER.SPRINT, 0, 1)) * (sprinting ? 0.88 : 1) * sk.agility;
          const prevFacing = this.facing;
          // turn with momentum: the body eases into a turn and eases out as it lines
          // up, rather than snapping round at a fixed rate
          const err = angleTo(this.facing, desired);
          const wantRate = clamp(err * 20, -turnRate, turnRate);
          this.turnVel = lerp(this.turnVel || 0, wantRate, 1 - Math.exp(-dt * 30));
          this.facing = wrapAngle(this.facing + this.turnVel * dt);
          this.anim.twist = lerp(this.anim.twist, clamp(angleTo(prevFacing, this.facing) / dt * 0.06, -0.35, 0.35), 1 - Math.exp(-dt * 24));
          // edges carve the velocity toward the blade direction, quickly at first and
          // gently as the two line up
          if (speed > 0.2) {
            const d = angleTo(velAngle, this.facing);
            const maxCarve = (2.4 + 5 / (1 + speed * 0.35)) * dt;
            const turn = clamp(d, -maxCarve, maxCarve);
            const ns = Math.max(0, speed - Math.abs(turn) * 0.07 * speed);
            const na = velAngle + turn;
            this.vx = Math.sin(na) * ns;
            this.vz = Math.cos(na) * ns;
          }
          const fx = Math.sin(this.facing);
          const fz = Math.cos(this.facing);
          const fwd = this.vx * fx + this.vz * fz;
          const target = maxF * mag;
          if (fwd < target) {
            // strides push hard from low speed and taper off smoothly into top speed
            const taper = clamp((target - fwd) / 1.1, 0, 1);
            const acc = (sprinting ? 7.6 : 5.8) * sk.accel * (1 - 0.65 * Math.max(0, fwd) / maxF) * (0.25 + 0.75 * taper);
            this.vx += fx * acc * dt;
            this.vz += fz * acc * dt;
            this.anim.accel = Math.min(1, this.anim.accel + dt * 6);
          } else if (fwd > target + 0.3) {
            // over speed (let off sprint): coast down gently
            const k = clamp((fwd - target - 0.3) / 1.5, 0, 1);
            this.vx -= fx * 1.6 * k * dt;
            this.vz -= fz * 1.6 * k * dt;
          }
          this.anim.stride += (1.2 + Math.min(speed, 9) * 0.95 * (sprinting ? 1.1 : 1)) * dt;
        }
      } else {
        this.turnVel = (this.turnVel || 0) * Math.exp(-dt * 12);
        this.anim.twist *= Math.exp(-dt * 12);
        // glide, slowly recover stride to neutral
        this.anim.stride += Math.min(speed, 3) * 0.2 * dt;
      }
    }

    // ice friction + air drag
    speed = this.speed;
    if (speed > 0) {
      const dec = (this.state === 'down' ? 1.5 : 0.22) + 0.0035 * speed * speed;
      const ns = Math.max(0, speed - dec * dt);
      this.vx *= ns / speed;
      this.vz *= ns / speed;
    }

    this.x += this.vx * dt;
    this.z += this.vz * dt;

    const c = boardContact(this.x, this.z, SKATER.R);
    if (c) {
      this.x += c.nx * c.pen;
      this.z += c.nz * c.pen;
      const vn = this.vx * c.nx + this.vz * c.nz;
      if (vn < 0) {
        this.vx -= 1.3 * vn * c.nx;
        this.vz -= 1.3 * vn * c.nz;
        this.vx *= 0.9;
        this.vz *= 0.9;
        if (-vn > 3.5) game.events.push({ type: 'boardsHit', power: -vn, x: this.x, z: this.z });
      }
    }
    collideCircleWithGoals(this, SKATER.R);

    this.updateBlade(dt);
  }

  hockeyStop(dt, speed, velAngle) {
    const ns = Math.max(0, speed - 11 * dt);
    this.vx *= ns / speed;
    this.vz *= ns / speed;
    // body turns sideways to the direction of travel
    const a1 = wrapAngle(velAngle + Math.PI / 2);
    const a2 = wrapAngle(velAngle - Math.PI / 2);
    // pick the nearer side, but once a stop is under way keep turning the same way
    // unless the other side is clearly closer (near a tie it would flip every frame)
    const d1 = Math.abs(angleTo(this.facing, a1));
    const d2 = Math.abs(angleTo(this.facing, a2));
    const keep = this.anim.stop > 0.5 ? 0.6 : 0;
    const side = this.anim.stopSide === 1 ? (d1 < d2 + keep ? 1 : -1) : d2 < d1 + keep ? -1 : 1;
    const tgt = side === 1 ? a1 : a2;
    this.anim.stopSide = side;
    this.facing = rotateToward(this.facing, tgt, 14 * dt);
    this.anim.stop = 1;
    if (speed > 2.5) this.game.events.push({ type: 'spray', x: this.x, z: this.z, vx: this.vx, vz: this.vz, power: speed });
  }

  updateBlade(dt) {
    const hasPuck = this.hasPuck();
    // blade ~1 m out in front: where a life-size player's stick reaches the ice
    let lx = this.side * 0.38;
    let lz = 1.0;
    let ly = 0.02;
    let rate = 16;
    this.anim.handle = (this.anim.handle || 0) * Math.exp(-dt * 6);
    const w = this.anim.windup;
    if (hasPuck) {
      // stickhandling: a clear forehand/backhand dribble across the body. The
      // phase is accumulated so changes in skating speed never make the puck jump.
      const sp = Math.min(this.speed, 10);
      const calm = 1 - w; // the dribble fades out while loading a shot
      this.anim.dangle = (this.anim.dangle || 0) + dt * (5.2 + sp * 0.25) * calm;
      const sn = Math.sin(this.anim.dangle);
      const amp = 0.24 * (1 - Math.min(1, sp / 14) * 0.35) * calm;
      lx = this.side * 0.12 + sn * amp;
      lz = 0.94 + Math.cos(this.anim.dangle * 2) * 0.05 * calm;
      this.anim.handle = sn * calm;
      rate = 22;
      // loading a shot: drag the puck back beside the back skate, blade on the ice
      lx = lerp(lx, this.side * 0.62, w);
      lz = lerp(lz, -0.02, w);
    } else {
      lx += this.side * w * 0.45;
      lz -= w * 0.65;
      ly += w * w * 0.55;
    }
    const fo = this.anim.faceoff || 0;
    if (fo > 0.01 && !hasPuck) {
      // faceoff: blade flat on the ice right beside the dot
      const k = Math.min(1, fo / 0.55);
      lx = lerp(lx, this.side * 0.06 * fo, k);
      lz = lerp(lz, 1.32, k);
      ly = 0.02;
    }
    if (this.sweep) {
      // release: whip the blade forward through the puck
      const k = 1 - this.sweep.t / this.sweep.dur;
      lx = lerp(this.side * 0.62, this.side * 0.2, k);
      lz = lerp(-0.02, 1.12, k);
      rate = 60;
    }
    if (this.pokeT > 0) {
      const k = Math.sin((this.pokeT / 0.32) * Math.PI);
      lz += k * 0.8;
      lx *= 1 - k * 0.6;
    }
    const f = this.anim.follow;
    lz += f * 0.45;
    ly += f * 0.5;
    lx -= this.side * f * 0.3;
    const k = 1 - Math.exp(-dt * rate);
    this.blade.lx = lerp(this.blade.lx, lx, k);
    this.blade.lz = lerp(this.blade.lz, lz, k);
    this.blade.ly = lerp(this.blade.ly, ly, k);
  }

  // start the forward sweep; the puck leaves the blade at the end of it
  release(power, aim) {
    if (this.sweep) return;
    this.sweep = { t: 0.08, dur: 0.08, power, aim };
  }

  // ---------------------------------------------------------- actions
  actions(dt) {
    if (!this.canPlay()) {
      this.charge = 0;
      this.sweep = null;
      this.anim.windup = Math.max(0, this.anim.windup - dt * 4);
      return;
    }
    const inp = this.input;
    const game = this.game;
    if (this.sweep) {
      this.sweep.t -= dt;
      this.anim.windup = Math.max(0, this.anim.windup - dt * 8);
      if (this.sweep.t <= 0 || !this.hasPuck()) {
        const q = this.sweep;
        this.sweep = null;
        if (this.hasPuck()) this.shoot(q.power, q.aim);
      }
      return;
    }
    if (this.hasPuck()) {
      if (this.queuedShot) {
        this.queuedShot.t -= dt;
        this.anim.windup = Math.min(1, this.anim.windup + dt * 3.5) * this.queuedShot.power;
        if (this.queuedShot.t <= 0) {
          const q = this.queuedShot;
          this.queuedShot = null;
          this.release(q.power, q.aim);
        }
      } else if (inp.shoot && game.canShoot()) {
        this.charge = Math.min(1, this.charge + dt / 0.85);
        this.anim.windup = this.charge;
      } else if (this.charge > 0) {
        const p = this.charge;
        this.charge = 0;
        this.release(p, inp.aim);
      } else {
        this.anim.windup = Math.max(0, this.anim.windup - dt * 5);
      }
      if (inp.pass && this.passCD <= 0 && !this.queuedShot) this.pass(inp.passDir);
    } else {
      this.charge = 0;
      this.queuedShot = null;
      this.anim.windup = Math.max(0, this.anim.windup - dt * 5);
      if (inp.check && this.checkCD <= 0 && game.canShoot()) {
        this.checkT = 0.4;
        this.checkCD = 1.1;
        const boost = 2.6;
        this.vx += Math.sin(this.facing) * boost;
        this.vz += Math.cos(this.facing) * boost;
        game.events.push({ type: 'whoosh' });
      }
      if (inp.poke && this.pokeCD <= 0) {
        this.pokeT = 0.32;
        this.pokeCD = 0.7;
        this.pokeResolved = false;
      }
    }
  }

  // AI helper: wind up then release after a delay
  queueShot(power, aim) {
    if (this.queuedShot) return;
    this.queuedShot = { power, aim, t: 0.04 + power * 0.32 };
  }

  shoot(power, aim) {
    const game = this.game;
    const puck = game.puck;
    if (puck.holder !== this) return;
    const sk = this.skill();
    const a = game.attackDir[this.team];
    const netX = a * RINK.GOAL_X;
    const gk = game.goalieDefending(this.team);

    let tz;
    let ty;
    if (aim && aim.z !== undefined) {
      tz = aim.z;
      ty = aim.y;
    } else {
      // pick the side the goalie is not covering
      const gz = gk && gk.active ? gk.z : 0;
      tz = gz > 0.05 ? -0.62 : gz < -0.05 ? 0.62 : (Math.random() < 0.5 ? -0.62 : 0.62);
      ty = 0.15 + Math.random() * 0.8;
    }
    // shots get higher with power (slapshots rise), stay low with a flick
    if (power < 0.25 && !this.controlled) ty = Math.min(ty, 0.45);

    let tx = netX;
    const angToNet = Math.atan2(netX - puck.x, tz - puck.z);
    const off = angleTo(this.facing, angToNet);
    // net off to the side (cutting across, backhand): still shoot at it, just a
    // touch weaker and less accurate. Only a net that is truly behind us (or a
    // puck behind the goal line) sends the shot where we are facing.
    const so = clamp((Math.abs(off) - 1.2) / 1.1, 0, 1);
    const sideOn = so * so * (3 - 2 * so);
    if (Math.abs(off) > 2.45 || a * (netX - puck.x) < 0.4) {
      tx = puck.x + Math.sin(this.facing) * 20;
      tz = puck.z + Math.cos(this.facing) * 20;
      ty = 0.3 + power * 0.8;
    }
    const isSlap = power > 0.6 && sideOn < 0.5;
    const speed = lerp(20, isSlap ? 46 : 36, Math.pow(power, 1.1)) * sk.shot * (1 - 0.18 * sideOn);
    const v = launchVelocity(puck.x, 0.03, puck.z, tx, ty, tz, speed);
    // accuracy error grows with power and skating speed
    // shot spread: your own shots are much tighter so you can pick corners
    const err = this.controlled
      ? (0.004 + power * 0.008 + this.speed * 0.0008) * (1.25 - sk.acc) * 2.2
      : (0.02 + power * 0.045 + this.speed * 0.002) * (1.25 - sk.acc);
    const errS = err * (1 + 0.6 * sideOn);
    const e = rand(-errS, errS);
    const c = Math.cos(e);
    const s = Math.sin(e);
    const vx = v.vx * c - v.vz * s;
    const vz = v.vx * s + v.vz * c;
    puck.holder = null;
    puck.y = 0.03;
    puck.vx = vx + this.vx * 0.25;
    puck.vz = vz + this.vz * 0.25;
    puck.vy = clamp(v.vy + rand(-errS, errS) * (this.controlled ? 2 : 6), 0, 10);
    puck.spin = rand(-30, 30);
    puck.touch(this);
    puck.shooter = this;
    puck.shotTime = game.time;
    puck.sogCounted = false;
    puck.passTarget = null;
    if (a * this.x < 0) puck.icing = { team: this.team };
    this.pickupCD = 0.4;
    this.anim.windup = 0;
    this.anim.follow = 1;
    game.events.push({ type: 'shot', power, slap: isSlap, player: this });
  }

  pass(dirHint) {
    const game = this.game;
    const puck = game.puck;
    if (puck.holder !== this) return;
    const mates = game.skaters.filter((s) => s.team === this.team && s !== this && s.canPlay());
    let target = null;
    if (mates.length) {
      let best = Infinity;
      for (const m of mates) {
        const dx = m.x - this.x;
        const dz = m.z - this.z;
        const d = Math.hypot(dx, dz);
        let score;
        if (dirHint && Math.hypot(dirHint.x, dirHint.z) > 0.3) {
          const ang = Math.abs(angleTo(Math.atan2(dirHint.x, dirHint.z), Math.atan2(dx, dz)));
          score = ang * 10 + d * 0.15;
        } else {
          score = d * 0.2 - game.openness(m) * 2 - game.attackDir[this.team] * m.x * 0.1;
        }
        if (score < best) {
          best = score;
          target = m;
        }
      }
    }
    let tx;
    let tz;
    let speed;
    let lift = 0;
    if (target) {
      const d0 = Math.hypot(target.x - this.x, target.z - this.z);
      speed = clamp(d0 * 0.9 + 9, 11, 21);
      const t = d0 / speed;
      tx = target.x + target.vx * t * 0.85 + Math.sin(target.facing) * 0.6;
      tz = target.z + target.vz * t * 0.85 + Math.cos(target.facing) * 0.6;
      if (game.laneBlocked(puck.x, puck.z, tx, tz, this.team, 0.7)) lift = 1;
    } else {
      // no teammate (1v1): chip it ahead
      const dir = dirHint && Math.hypot(dirHint.x, dirHint.z) > 0.3 ? Math.atan2(dirHint.x, dirHint.z) : this.facing;
      tx = this.x + Math.sin(dir) * 12;
      tz = this.z + Math.cos(dir) * 12;
      speed = 13;
      lift = 0.5;
    }
    const d = Math.hypot(tx - puck.x, tz - puck.z) || 1;
    const err = 0.04 * (1.2 - this.skill().acc);
    const ang = Math.atan2(tx - puck.x, tz - puck.z) + rand(-err, err);
    puck.holder = null;
    puck.vx = Math.sin(ang) * speed;
    puck.vz = Math.cos(ang) * speed;
    puck.y = 0.02;
    puck.vy = lift ? Math.min(4, 0.5 * G * (d / speed) * 0.7) * lift : 0;
    puck.touch(this);
    puck.shooter = null;
    puck.passTarget = target;
    puck.passTime = game.time;
    if (game.attackDir[this.team] * this.x < 0) puck.icing = { team: this.team };
    this.pickupCD = 0.3;
    this.passCD = 0.3;
    this.anim.follow = 0.6;
    game.events.push({ type: 'pass', from: this, to: target });
    // you go with the puck: control jumps to the teammate you passed to
    const h = this.controlledBy;
    if (h && target && !target.controlledBy && game.settings.followPass !== false && !game.training && !game.state.startsWith('so_')) game.setControlFor(h, target);
  }
}

// ======================================================================= Goalie

// Hit-sphere layout [lx, ly, lz, r] for standing and butterfly stances (same count).
const STAND = [
  [0, 0.72, 0.08, 0.3], [0, 1.07, 0.12, 0.28], [0, 1.4, 0.16, 0.16], [0, 0.45, 0.14, 0.22],
  [0.19, 0.47, 0.2, 0.15], [0.21, 0.24, 0.14, 0.15], [0.25, 0.08, 0.1, 0.11],
  [-0.19, 0.47, 0.2, 0.15], [-0.21, 0.24, 0.14, 0.15], [-0.25, 0.08, 0.1, 0.11],
  [0, 0.1, 0.24, 0.11],
];
const FLY = [
  [0, 0.6, 0.02, 0.32], [0, 0.93, 0.06, 0.27], [0, 1.24, 0.08, 0.16], [0, 0.32, 0.1, 0.24],
  [0.24, 0.13, 0.14, 0.14], [0.44, 0.13, 0.1, 0.14], [0.64, 0.12, 0.06, 0.13],
  [-0.24, 0.13, 0.14, 0.14], [-0.44, 0.13, 0.1, 0.14], [-0.64, 0.12, 0.06, 0.13],
  [0, 0.13, 0.2, 0.15],
];
const GLOVE_BASE = { lx: 0.4, ly: 0.8, lz: 0.28 };
const BLOCKER_BASE = { lx: -0.4, ly: 0.7, lz: 0.28 };

export class Goalie {
  constructor(game, team, info) {
    this.game = game;
    this.team = team;
    this.isGoalie = true;
    this.name = info.name;
    this.number = 1;
    this.x = 0;
    this.z = 0;
    this.vx = 0;
    this.vz = 0;
    this.facing = 0;
    this.active = true;
    this.visible = true;
    this.controlled = false;
    this.input = emptyInput();
    this.butterfly = 0;
    this.glove = { ...GLOVE_BASE };
    this.blocker = { ...BLOCKER_BASE };
    this.stick = { lx: 0.05, ly: 0, lz: 0.5 };
    this.track = null;
    this.reactT = 0;
    this.saveT = 0;
    this.holdT = 0;
    this.freezeWanted = false;
    this.cooldown = 0;
    this.stats = { saves: 0, sa: 0 };
  }

  get netSide() {
    return -this.game.attackDir[this.team];
  }
  get netX() {
    return this.netSide * RINK.GOAL_X;
  }
  get baseFacing() {
    return this.netSide > 0 ? -Math.PI / 2 : Math.PI / 2;
  }
  skill() {
    return this.game.goalieSkillFor(this.team);
  }
  canPlay() {
    return this.active && this.visible;
  }
  onIce() {
    return this.active && this.visible;
  }
  hasPuck() {
    return this.game.puck.goalieHolder === this;
  }

  reset() {
    const s = this.netSide;
    this.x = s * (RINK.GOAL_X - 0.5);
    this.z = 0;
    this.vx = this.vz = 0;
    this.facing = this.baseFacing;
    this.butterfly = 0;
    this.glove = { ...GLOVE_BASE };
    this.blocker = { ...BLOCKER_BASE };
    this.track = null;
    this.saveT = 0;
    this.holdT = 0;
    this.cooldown = 0;
  }

  toLocal(wx, wz) {
    const c = Math.cos(this.facing);
    const s = Math.sin(this.facing);
    const dx = wx - this.x;
    const dz = wz - this.z;
    return { lx: dx * c - dz * s, lz: dx * s + dz * c };
  }
  toWorld(lx, lz) {
    const c = Math.cos(this.facing);
    const s = Math.sin(this.facing);
    return { x: this.x + lx * c + lz * s, z: this.z - lx * s + lz * c };
  }

  step(dt) {
    if (!this.active) return;
    const game = this.game;
    const puck = game.puck;
    const base = this.skill();
    // one-on-one breakaways (shootout / penalty shot) give shooters a fair chance
    const sk = game.state === 'so_attempt' ? { ...base, react: base.react + 0.04, speed: base.speed * 0.9, move: base.move * 0.9 } : base;
    const s = this.netSide;
    const netX = this.netX;
    this.cooldown = Math.max(0, this.cooldown - dt);

    // where is the puck (or its carrier's blade)?
    let px = puck.x;
    let pz = puck.z;

    // ---- shot tracking: predict where a moving puck crosses our plane
    let wantButterfly = false;
    let limbTarget = null;
    const free = !puck.holder && !puck.goalieHolder && !puck.inNet;
    if (free && -s * puck.vx < -6 && Math.hypot(puck.vx, puck.vz) > 7) {
      const t = (this.x - puck.x) / puck.vx;
      if (t > 0 && t < 1.2) {
        const zAt = puck.z + puck.vz * t;
        const yAt = Math.max(0, puck.y + puck.vy * t - 0.5 * G * t * t);
        const zAtLine = puck.z + puck.vz * ((netX - puck.x) / puck.vx);
        if (Math.abs(zAtLine) < GOAL.HW + 0.6) {
          if (!this.track) {
            this.track = { delay: sk.react * rand(0.8, 1.25) };
          }
          this.track.delay -= dt;
          if (this.track.delay <= 0) {
            this.track.z = zAt;
            this.track.y = yAt;
            this.saveT = 0.45;
          }
        }
      }
    } else if (this.saveT <= 0) {
      this.track = null;
    }
    this.saveT = Math.max(0, this.saveT - dt);
    if (this.track && this.track.z !== undefined && this.saveT > 0) {
      const loc = this.toLocal(this.x, this.track.z);
      limbTarget = { lx: loc.lx, ly: this.track.y };
      if (this.track.y < 0.42 && Math.abs(loc.lx) < 1.1) wantButterfly = true;
    }

    // ---- positioning
    let tx;
    let tz;
    let maxSpd = 3.3 * sk.move;
    if (this.controlled && !game.autoGoalie) {
      // Goalie mode: the goalie stays square to the puck and moves on an arc round the
      // middle of the goal line. Input across the arc shuffles post to post (or slides,
      // in the butterfly); input along it steps out to challenge or backs in.
      const inp = this.input;
      const ox = -s * (this.x - netX);
      let ang = Math.atan2(this.z / 0.95, Math.max(0.05, ox));
      let depth = Math.hypot(ox, this.z / 0.95);
      const lat = inp.mx * s * Math.sin(ang) + inp.mz * Math.cos(ang);
      const rad = -inp.mx * s * Math.cos(ang) + inp.mz * Math.sin(ang);
      // aim ~0.6 m ahead along the arc; the speed limit below sets the pace
      ang = clamp(ang + (lat * 0.6) / Math.max(depth, 0.45), -1.4, 1.4);
      depth = clamp(depth + rad * 0.6, 0.3, 2.6);
      // at the end of the arc, hug the post instead of drifting along the goal line
      depth = Math.min(depth, (GOAL.HW + 0.4) / (0.95 * Math.max(0.2, Math.abs(Math.sin(ang)))));
      tx = netX - s * Math.cos(ang) * depth;
      tz = Math.sin(ang) * depth * 0.95;
      maxSpd = 3.8;
      if (inp.shoot) wantButterfly = true;
    } else {
      const dxp = px - netX;
      const dzp = pz;
      const outDist = -s * dxp;
      const dist = Math.hypot(dxp, dzp);
      if (outDist > 0.2) {
        const ang = clamp(Math.atan2(dzp, outDist), -1.25, 1.25);
        let depth = clamp(0.3 + dist * 0.05, 0.3, 0.95);
        const carrier = puck.holder;
        if (carrier && carrier.team !== this.team && dist < 4) depth = lerp(0.35, depth, (dist - 1) / 3);
        tx = netX - s * Math.cos(ang) * depth;
        tz = Math.sin(ang) * depth * 0.95;
      } else {
        // puck behind the goal line: hug the post on that side
        tx = netX - s * 0.3;
        tz = Math.sign(dzp || 1) * (GOAL.HW - 0.25);
      }
      if (limbTarget) {
        // push across toward the shot
        const w = this.toWorld(limbTarget.lx * 0.5, 0);
        tz = lerp(tz, w.z, 0.5);
      }
    }
    // stay in the crease area, in front of the goal line
    tx = s > 0 ? Math.min(tx, netX - 0.22) : Math.max(tx, netX + 0.22);
    const dn = Math.hypot(tx - netX, tz);
    if (dn > 4.5) {
      tx = netX + ((tx - netX) / dn) * 4.5;
      tz = (tz / dn) * 4.5;
    }
    const human = this.controlled && !game.autoGoalie;
    if (this.butterfly > 0.5 || (wantButterfly && !this.hasPuck())) {
      // Butterfly slide (from the moment the goalie starts to drop): down on the pads the goalie keeps his momentum and glides,
      // with light friction from the ice. Pushing (input, or the AI's target) drives
      // a slide along the ice instead of the quick steps used when standing.
      const pushing = human ? Math.hypot(this.input.mx, this.input.mz) > 0.2 : true;
      if (pushing) {
        const cap = maxSpd * (limbTarget ? 1.3 : 1.05);
        let dvx = clamp((tx - this.x) * 7, -cap, cap) - this.vx;
        let dvz = clamp((tz - this.z) * 7, -cap * 1.2, cap * 1.2) - this.vz;
        const acc = (limbTarget ? 18 : 10) * dt;
        const dl = Math.hypot(dvx, dvz);
        if (dl > acc) {
          dvx *= acc / dl;
          dvz *= acc / dl;
        }
        this.vx += dvx;
        this.vz += dvz;
      } else {
        const sp = Math.hypot(this.vx, this.vz);
        const k = sp > 1e-4 ? Math.max(0, sp - 2.2 * dt) / sp : 0;
        this.vx *= k;
        this.vz *= k;
      }
    } else {
      let dvx = clamp((tx - this.x) * 7, -maxSpd, maxSpd) - this.vx;
      let dvz = clamp((tz - this.z) * 7, -maxSpd * 1.2, maxSpd * 1.2) - this.vz;
      const acc = 22 * dt;
      const dl = Math.hypot(dvx, dvz);
      if (dl > acc) {
        dvx *= acc / dl;
        dvz *= acc / dl;
      }
      this.vx += dvx;
      this.vz += dvz;
    }
    // a slide stops at the posts and the goal line, it doesn't carry into the net
    const pz0 = this.z;
    this.x += this.vx * dt;
    this.z += this.vz * dt;
    if (s > 0 ? this.x > netX - 0.2 : this.x < netX + 0.2) {
      this.x = netX - s * 0.2;
      this.vx = 0;
    }
    this.z = clamp(this.z, -6, 6);
    if (human && Math.abs(this.z) > GOAL.HW + 0.45 && Math.abs(this.z) > Math.abs(pz0) && -s * (this.x - netX) < 1.2) {
      this.z = pz0;
      this.vz = 0;
    }

    // face the puck, within limits
    const fa = Math.atan2(px - this.x, pz - this.z);
    const lim = human ? 1.45 : 1.2;
    const rel = clamp(angleTo(this.baseFacing, fa), -lim, lim);
    this.facing = rotateToward(this.facing, wrapAngle(this.baseFacing + rel), (human ? 10 : 6) * dt);

    // stance
    if (this.hasPuck()) wantButterfly = false;
    const bTarget = wantButterfly ? 1 : 0;
    const bRate = wantButterfly ? 9 * sk.speed : 3;
    this.butterfly = clamp(this.butterfly + Math.sign(bTarget - this.butterfly) * bRate * dt, 0, 1);

    // limbs
    const limbSpd = 2.0 * sk.speed * dt;
    const moveLimb = (L, base, tgt) => {
      let gx = base.lx;
      let gy = base.ly - this.butterfly * 0.25;
      let gz = base.lz;
      if (tgt) {
        gx = tgt.lx;
        gy = tgt.ly;
        gz = base.lz + 0.1;
        // limited reach
        const dx = gx - base.lx;
        const dy = gy - (base.ly - this.butterfly * 0.25);
        const d = Math.hypot(dx, dy);
        const reach = 0.42 * sk.reach;
        if (d > reach) {
          gx = base.lx + (dx / d) * reach;
          gy = base.ly - this.butterfly * 0.25 + (dy / d) * reach;
        }
      }
      const ex = gx - L.lx;
      const ey = gy - L.ly;
      const ez = gz - L.lz;
      const el = Math.hypot(ex, ey, ez);
      const k = el > limbSpd ? limbSpd / el : 1;
      L.lx += ex * k;
      L.ly += ey * k;
      L.lz += ez * k;
    };
    let gT = null;
    let bT = null;
    if (limbTarget && limbTarget.ly > 0.3) {
      if (limbTarget.lx > -0.05) gT = limbTarget;
      else bT = limbTarget;
    }
    if (this.hasPuck()) gT = { lx: 0.25, ly: 0.95 };
    moveLimb(this.glove, GLOVE_BASE, gT);
    moveLimb(this.blocker, BLOCKER_BASE, bT);
    this.stick.lx = lerp(this.stick.lx, limbTarget && limbTarget.ly < 0.3 ? clamp(limbTarget.lx, -0.6, 0.6) : 0.05, Math.min(1, dt * 8));
    this.stick.lz = 0.5 - 0.14 * this.butterfly;

    // ---- loose puck in the crease: cover it or play it
    if (free && !this.cooldown && puck.y < 0.3 && Math.hypot(puck.vx, puck.vz) < 3.5) {
      const d = Math.hypot(puck.x - this.x, puck.z - this.z);
      if (d < 0.95 && -s * (puck.x - netX) > -0.1) {
        puck.goalieHolder = this;
        puck.vx = puck.vy = puck.vz = 0;
        puck.touch(this);
        this.holdT = 0;
        game.events.push({ type: 'cover', goalie: this });
      }
    }
    if (this.hasPuck()) {
      this.holdT += dt;
      const w = this.toWorld(this.glove.lx, this.glove.lz);
      puck.x = w.x;
      puck.z = w.z;
      puck.y = this.glove.ly;
    }
  }

  // Play the puck out to a teammate.
  passOut() {
    const game = this.game;
    const puck = game.puck;
    if (puck.goalieHolder !== this) return;
    const mates = game.skaters.filter((m) => m.team === this.team && m.canPlay());
    let target = null;
    let best = -Infinity;
    for (const m of mates) {
      const sc = game.openness(m) * 3 - Math.hypot(m.x - this.x, m.z - this.z) * 0.1;
      if (sc > best) {
        best = sc;
        target = m;
      }
    }
    const w = this.toWorld(0, 0.7);
    puck.goalieHolder = null;
    puck.x = w.x;
    puck.z = w.z;
    puck.y = 0;
    let tx;
    let tz;
    if (target) {
      tx = target.x;
      tz = target.z;
    } else {
      tx = this.x - this.netSide * 10;
      tz = this.z > 0 ? 8 : -8;
    }
    const d = Math.hypot(tx - puck.x, tz - puck.z) || 1;
    const sp = clamp(d * 0.9 + 6, 9, 18);
    puck.vx = ((tx - puck.x) / d) * sp;
    puck.vz = ((tz - puck.z) / d) * sp;
    puck.vy = 0;
    puck.touch(this);
    puck.passTarget = target;
    puck.passTime = game.time;
    puck.shooter = null;
    if (game.attackDir[this.team] * this.x < 0) puck.icing = { team: this.team };
    this.cooldown = 0.8;
    game.events.push({ type: 'pass', from: this, to: target });
  }

  spheres() {
    const b = this.butterfly;
    const out = [];
    for (let i = 0; i < STAND.length; i++) {
      const a = STAND[i];
      const f = FLY[i];
      out.push([lerp(a[0], f[0], b), lerp(a[1], f[1], b), lerp(a[2], f[2], b), lerp(a[3], f[3], b), 'body']);
    }
    out.push([this.glove.lx, this.glove.ly, this.glove.lz, 0.14, 'glove']);
    out.push([this.blocker.lx, this.blocker.ly, this.blocker.lz, 0.14, 'blocker']);
    out.push([this.stick.lx + 0.12, 0.04, this.stick.lz, 0.1, 'stick']);
    out.push([this.stick.lx - 0.12, 0.04, this.stick.lz, 0.1, 'stick']);
    return out;
  }

  collidePuck(puck, h) {
    if (this.cooldown > 0.5 && puck.lastTouch === this) return false;
    // quick reject
    const dx0 = puck.x - this.x;
    const dz0 = puck.z - this.z;
    if (dx0 * dx0 + dz0 * dz0 > 2.0 || puck.y > 1.8) return false;
    const c = Math.cos(this.facing);
    const s = Math.sin(this.facing);
    let hit = false;
    for (const sp of this.spheres()) {
      const wx = this.x + sp[0] * c + sp[2] * s;
      const wz = this.z - sp[0] * s + sp[2] * c;
      const wy = sp[1];
      const dx = puck.x - wx;
      const dy = puck.y + PUCK.H / 2 - wy;
      const dz = puck.z - wz;
      const rr = sp[3] + PUCK.R;
      const d2 = dx * dx + dy * dy + dz * dz;
      if (d2 >= rr * rr) continue;
      const d = Math.sqrt(d2) || 1e-5;
      let nx = dx / d;
      let ny = dy / d;
      let nz = dz / d;
      const rvx = puck.vx - this.vx;
      const rvz = puck.vz - this.vz;
      const vn = rvx * nx + puck.vy * ny + rvz * nz;
      puck.x = wx + nx * rr;
      puck.y = Math.max(0, wy + ny * rr - PUCK.H / 2);
      puck.z = wz + nz * rr;
      if (vn >= 0) continue;
      const speed = Math.hypot(puck.vx, puck.vy, puck.vz);
      const shot = this.game.registerShotOnGoal(this, puck);
      if (sp[4] === 'glove' && speed < 44 && Math.random() < this.skill().catch && puck.lastTouchTeam !== this.team) {
        puck.goalieHolder = this;
        puck.vx = puck.vy = puck.vz = 0;
        puck.touch(this);
        this.holdT = 0;
        this.game.events.push({ type: 'save', goalie: this, kind: 'glove', shot });
        return true;
      }
      const e = sp[4] === 'stick' ? 0.45 : sp[4] === 'body' ? 0.18 : 0.3;
      // remove normal velocity, damp tangential, kick rebounds away from the net
      const tvx = rvx - vn * nx;
      const tvy = puck.vy - vn * ny;
      const tvz = rvz - vn * nz;
      puck.vx = tvx * 0.45 - e * vn * nx + this.vx;
      puck.vy = tvy * 0.35 - e * vn * ny;
      puck.vz = tvz * 0.45 - e * vn * nz + this.vz;
      // goalies steer rebounds toward the corners
      const out = -this.netSide;
      if (puck.vx * out < 0.5 && speed > 6) puck.vx += out * rand(1, 3);
      puck.vz += Math.sign(puck.z - this.z || 1) * rand(0.5, 2.5) * (speed > 10 ? 1 : 0.3);
      puck.touch(this);
      hit = true;
      this.game.events.push({ type: 'save', goalie: this, kind: sp[4], shot, power: speed });
      this.cooldown = 0.15;
    }
    return hit;
  }
}
