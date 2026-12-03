import { RINK, GOAL, PUCK, G, clamp, netDepth, netGive } from '../core/constants.js';

// Signed contact with the rounded-rectangle boards for a circle of radius r.
// Returns { nx, nz, pen } with the normal pointing back into the rink, or null.
export function boardContact(x, z, r) {
  const cx = RINK.HL - RINK.CR;
  const cz = RINK.HW - RINK.CR;
  const ax = Math.abs(x);
  const az = Math.abs(z);
  if (ax > cx && az > cz) {
    const dx = ax - cx;
    const dz = az - cz;
    const d = Math.hypot(dx, dz) || 1e-6;
    const pen = d + r - RINK.CR;
    if (pen > 0) return { nx: (-Math.sign(x) * dx) / d, nz: (-Math.sign(z) * dz) / d, pen };
    return null;
  }
  let best = null;
  const penX = ax + r - RINK.HL;
  if (penX > 0) best = { nx: -Math.sign(x), nz: 0, pen: penX };
  const penZ = az + r - RINK.HW;
  if (penZ > 0 && (!best || penZ > best.pen)) best = { nx: 0, nz: -Math.sign(z), pen: penZ };
  return best;
}

// Keep a circular body (skater) out of both goal frames. Mutates body {x,z,vx,vz}.
export function collideCircleWithGoals(b, r) {
  for (const s of [-1, 1]) {
    const x0 = Math.min(s * RINK.GOAL_X, s * (RINK.GOAL_X + GOAL.DEPTH));
    const x1 = Math.max(s * RINK.GOAL_X, s * (RINK.GOAL_X + GOAL.DEPTH));
    const z0 = -GOAL.HW - 0.05;
    const z1 = GOAL.HW + 0.05;
    const cx = clamp(b.x, x0, x1);
    const cz = clamp(b.z, z0, z1);
    let dx = b.x - cx;
    let dz = b.z - cz;
    let d = Math.hypot(dx, dz);
    if (d < r) {
      if (d < 1e-5) {
        // center inside: push out the front
        dx = -s;
        dz = 0;
        d = 1;
        b.x = s * RINK.GOAL_X - s * r;
      } else {
        const push = r - d;
        b.x += (dx / d) * push;
        b.z += (dz / d) * push;
      }
      const nx = dx / d;
      const nz = dz / d;
      const vn = b.vx * nx + b.vz * nz;
      if (vn < 0) {
        b.vx -= 1.3 * vn * nx;
        b.vz -= 1.3 * vn * nz;
      }
    }
  }
}

// ---------- the puck ----------

export class Puck {
  constructor() {
    this.x = 0;
    this.y = 0;
    this.z = 0;
    this.vx = 0;
    this.vy = 0;
    this.vz = 0;
    this.spin = 0;
    this.rot = 0;
    this.holder = null;      // skater in possession
    this.goalieHolder = null;
    this.inNet = 0;          // side of the net the puck entered through the mouth
    this.lastTouch = null;   // last player (skater or goalie) to touch
    this.lastTouchTeam = -1;
    this.touches = [];       // history for assists
    this.icing = null;       // { team } candidate
    this.shooter = null;     // set while a shot is in flight
    this.shotTime = 0;
    this.events = [];        // collected per step: {type,...}
  }

  reset(x, z, y = 0) {
    this.x = x;
    this.z = z;
    this.y = y;
    this.vx = this.vy = this.vz = 0;
    this.holder = null;
    this.goalieHolder = null;
    this.inNet = 0;
    this.netHitT = 0;
    this.icing = null;
    this.shooter = null;
    this.lastTouch = null;
    this.lastTouchTeam = -1;
    this.touches = [];
  }

  get speed() {
    return Math.hypot(this.vx, this.vz);
  }

  touch(player) {
    this.lastTouch = player;
    this.lastTouchTeam = player.team;
    if (!this.touches.length || this.touches[this.touches.length - 1] !== player) {
      this.touches.push(player);
      if (this.touches.length > 6) this.touches.shift();
    }
    this.icing = null;
  }

  // Integrate a free puck. `obstacles` provides goalies and skaters for collision.
  step(dt, world) {
    if (this.holder || this.goalieHolder) return;
    const sp = Math.hypot(this.vx, this.vy, this.vz);
    // the soft net is a stiff spring: keep the steps short while the puck is in it
    const n = Math.max(this.inNet ? Math.ceil(dt / 0.002) : 1, Math.ceil((sp * dt) / 0.04));
    const h = dt / n;
    for (let i = 0; i < n; i++) {
      this.substep(h, world);
      if (this.holder || this.goalieHolder) break;
    }
    this.rot += this.spin * dt;
    this.spin *= 1 - 0.8 * dt;
  }

  substep(h, world) {
    const px = this.x;
    const py = this.y;
    const pz = this.z;
    const onIce = this.y <= 0.001 && this.vy <= 0.01;

    if (onIce) {
      this.y = 0;
      this.vy = 0;
      const s = Math.hypot(this.vx, this.vz);
      if (s > 0) {
        const dec = PUCK.ICE_DECEL + PUCK.AIR_DRAG * s * s;
        const ns = Math.max(0, s - dec * h);
        this.vx *= ns / s;
        this.vz *= ns / s;
      }
    } else {
      this.vy -= G * h;
      const s = Math.hypot(this.vx, this.vy, this.vz);
      if (s > 0) {
        const k = 1 - PUCK.AIR_DRAG * s * h;
        this.vx *= k;
        this.vy *= k;
        this.vz *= k;
      }
    }
    this.x += this.vx * h;
    this.y += this.vy * h;
    this.z += this.vz * h;

    // ice bounce
    if (this.y < 0) {
      this.y = 0;
      if (this.vy < -1.2) {
        this.vy = -this.vy * 0.28;
        this.vx *= 0.96;
        this.vz *= 0.96;
      } else this.vy = 0;
    }

    // boards & glass
    const c = boardContact(this.x, this.z, PUCK.R);
    if (c) {
      const glassTop = Math.abs(this.x) > RINK.HL - RINK.CR ? RINK.GLASS_END : RINK.GLASS_SIDE;
      if (this.y > glassTop) {
        this.events.push({ type: 'out', x: this.x, z: this.z });
        // park the puck just outside so it does not keep bouncing
        this.vx = this.vy = this.vz = 0;
        return;
      }
      this.x += c.nx * c.pen;
      this.z += c.nz * c.pen;
      const vn = this.vx * c.nx + this.vz * c.nz;
      if (vn < 0) {
        const tx = this.vx - vn * c.nx;
        const tz = this.vz - vn * c.nz;
        const e = this.y > RINK.BOARD_H ? 0.35 : PUCK.BOARD_E; // glass is softer
        this.vx = tx * 0.88 - e * vn * c.nx;
        this.vz = tz * 0.88 - e * vn * c.nz;
        this.vy *= 0.7;
        this.spin += (tx * c.nz - tz * c.nx) * 2;
        if (-vn > 1.5) this.events.push({ type: this.y > RINK.BOARD_H ? 'glass' : 'boards', power: -vn });
      }
    }

    this.collideGoals(px, py, pz, h);

    // goalies (sphere-based bodies); once the puck is over the line it's a goal and no
    // glove or pad can reach back into the net for it
    for (const gk of world.goalies) {
      if (!gk.active || this.inNet) continue;
      if (gk.collidePuck(this, h)) {
        if (this.goalieHolder) return;
      }
    }
    // skater bodies block shots / deflect off skates
    for (const sk of world.skaters) {
      if (!sk.onIce()) continue;
      if (this.shooter === sk && world.time - this.shotTime < 0.2) continue;
      if (this.y > 1.7) continue;
      const dx = this.x - sk.x;
      const dz = this.z - sk.z;
      const rr = sk.bodyRadius + PUCK.R;
      const d2 = dx * dx + dz * dz;
      if (d2 < rr * rr) {
        const d = Math.sqrt(d2) || 1e-5;
        const nx = dx / d;
        const nz = dz / d;
        const rvx = this.vx - sk.vx;
        const rvz = this.vz - sk.vz;
        const vn = rvx * nx + rvz * nz;
        if (vn < -4) {
          this.x = sk.x + nx * rr;
          this.z = sk.z + nz * rr;
          this.vx -= 1.25 * vn * nx;
          this.vz -= 1.25 * vn * nz;
          this.vx = this.vx * 0.7 + sk.vx * 0.3;
          this.vz = this.vz * 0.7 + sk.vz * 0.3;
          if (this.vy > 0) this.vy *= 0.4;
          if (-vn > 6) this.events.push({ type: 'block', player: sk, power: -vn });
          this.touch(sk);
        }
      }
    }
  }

  collideGoals(px, py, pz, h) {
    const r = PUCK.R;
    for (const s of [-1, 1]) {
      const gx = s * RINK.GOAL_X;
      // posts
      if (this.y < GOAL.H) {
        for (const pzp of [-GOAL.HW, GOAL.HW]) {
          const dx = this.x - gx;
          const dz = this.z - pzp;
          const rr = GOAL.POST_R + r;
          const d2 = dx * dx + dz * dz;
          if (d2 < rr * rr) {
            const d = Math.sqrt(d2) || 1e-5;
            const nx = dx / d;
            const nz = dz / d;
            this.x = gx + nx * rr;
            this.z = pzp + nz * rr;
            const vn = this.vx * nx + this.vz * nz;
            if (vn < 0) {
              this.vx -= 1.75 * vn * nx;
              this.vz -= 1.75 * vn * nz;
              if (-vn > 2) this.events.push({ type: 'post', power: -vn });
            }
          }
        }
      }
      // crossbar (cylinder along z)
      if (Math.abs(this.z) < GOAL.HW) {
        const dx = this.x - gx;
        const dy = this.y - GOAL.H;
        const rr = GOAL.POST_R + r;
        const d2 = dx * dx + dy * dy;
        if (d2 < rr * rr) {
          const d = Math.sqrt(d2) || 1e-5;
          const nx = dx / d;
          const ny = dy / d;
          this.x = gx + nx * rr;
          this.y = GOAL.H + ny * rr;
          const vn = this.vx * nx + this.vy * ny;
          if (vn < 0) {
            this.vx -= 1.7 * vn * nx;
            this.vy -= 1.7 * vn * ny;
            if (-vn > 2) this.events.push({ type: 'post', power: -vn });
          }
        }
      }

      // net box
      const u = s * this.x; // distance past center towards this goal
      const inBox = u > RINK.GOAL_X && Math.abs(this.z) < GOAL.HW && this.y < GOAL.H && u - RINK.GOAL_X < netDepth(this.z, this.y);
      if (this.inNet === s) {
        // inside the net: the mesh is soft. Past its resting shape it pushes back like
        // a heavily damped spring (stiffening as it stretches), so a hard shot bulges
        // the back of the net, dies and drops instead of bouncing off a wall.
        const lx = u - RINK.GOAL_X;
        const lz = s * this.z;
        const ly = this.y;
        const d = netDepth(lz, ly) - r;
        const pen = lx - d;
        if (pen > 0) {
          // outward normal of the net surface f = x - netDepth(z, y), in local coords
          const e = 0.01;
          const gz = -(netDepth(lz + e, ly) - netDepth(lz - e, ly)) / (2 * e);
          const gy = -(netDepth(lz, ly + e) - netDepth(lz, ly - e)) / (2 * e);
          const inv = 1 / Math.hypot(1, gy, gz);
          const nx = s * inv; // back to world: local x and z are flipped for s < 0
          const ny = gy * inv;
          const nz = s * gz * inv;
          const p = pen * inv;
          const vn = this.vx * nx + this.vy * ny + this.vz * nz;
          const f = Math.max(0, NET_K * p * (1 + (p / 0.22) * (p / 0.22)) + NET_C * vn);
          this.vx -= f * nx * h;
          this.vy -= f * ny * h;
          this.vz -= f * nz * h;
          // the mesh grabs the puck: sliding along it is slowed hard
          const g = Math.exp(-h * 6);
          const vt = vn;
          this.vx = (this.vx - vt * nx) * g + vt * nx;
          this.vy = (this.vy - vt * ny) * g + vt * ny;
          this.vz = (this.vz - vt * nz) * g + vt * nz;
          // the mesh lets go gently: it never flings the puck back out
          const vb = this.vx * nx + this.vy * ny + this.vz * nz;
          if (vb < -NET_RELEASE) {
            const dv = -NET_RELEASE - vb;
            this.vx += dv * nx;
            this.vy += dv * ny;
            this.vz += dv * nz;
          }
          // it can only stretch so far (hardly at all down at the skirt)
          const pm = netGive(ly);
          if (p > pm) {
            this.x -= nx * (p - pm);
            this.y -= ny * (p - pm);
            this.z -= nz * (p - pm);
            if (vn > 0) {
              this.vx -= vn * nx;
              this.vy -= vn * ny;
              this.vz -= vn * nz;
            }
          }
          if (vn > 3 && !this.netHitT) {
            this.netHitT = 0.3;
            this.events.push({ type: 'netBack', power: vn });
          }
        }
        if (this.netHitT) this.netHitT = Math.max(0, this.netHitT - h);
        // drag from rubbing on the mesh, and on the skirt along the ice
        const k = Math.exp(-h * (this.y < 0.02 ? 2.5 : 0.8));
        this.vx *= k;
        this.vz *= k;
        // the side mesh near the posts and the roof are firm
        if (Math.abs(this.z) > GOAL.HW - r) {
          this.z = Math.sign(this.z) * (GOAL.HW - r);
          this.vz = -this.vz * 0.1;
        }
        if (this.y > GOAL.H - r) {
          this.y = GOAL.H - r;
          this.vy = Math.min(0, this.vy);
        }
        // once in, it stays in: make sure the whole puck is over the line
        if (u < RINK.GOAL_X + r + 0.01) {
          this.x = s * (RINK.GOAL_X + r + 0.01);
          if (s * this.vx < 0) this.vx = 0;
        }
        this.events.push({ type: 'goalline', side: s });
        continue;
      }
      if (!inBox) continue;
      const pu = s * px;
      // in through the mouth, or already inside at the start of the step: a goalie (or
      // skater) knocked it back over the line, and it can only have got there from the
      // front. Only a puck coming from outside the net's shape hits the mesh from outside.
      const wasInside = pu > RINK.GOAL_X && Math.abs(pz) < GOAL.HW && py < GOAL.H && pu - RINK.GOAL_X < netDepth(pz, py);
      const cameFromFront = wasInside || (pu <= RINK.GOAL_X + 0.001 && Math.abs(pz) < GOAL.HW && py < GOAL.H);
      if (cameFromFront) {
        this.inNet = s;
        this.events.push({ type: 'netEntry', side: s });
        this.events.push({ type: 'goalline', side: s });
        continue;
      }
      // hit the outside of the net
      if (Math.abs(pz) >= GOAL.HW) {
        this.z = Math.sign(pz) * (GOAL.HW + 0.001);
        this.vz = -this.vz * 0.25;
        this.vx *= 0.6;
      } else if (py >= GOAL.H) {
        this.y = GOAL.H + 0.001;
        this.vy = Math.abs(this.vy) * 0.2;
        this.vx *= 0.5;
        this.vz *= 0.5;
      } else {
        // off the outside of the curved back of the net
        this.x = s * (RINK.GOAL_X + netDepth(this.z, this.y) + 0.001);
        this.vx = -this.vx * 0.3;
        this.vz *= 0.6;
      }
      this.events.push({ type: 'net', power: 1 });
    }
  }
}

// soft net: spring stiffness (1/s^2) and damping (1/s) per unit stretch
const NET_K = 700;
const NET_C = 100;
const NET_RELEASE = 0.8; // fastest the stretched mesh pushes the puck back (m/s)

// Ballistic launch velocity to reach a target point at a given horizontal speed.
export function launchVelocity(fromX, fromY, fromZ, toX, toY, toZ, speed) {
  const dx = toX - fromX;
  const dz = toZ - fromZ;
  const d = Math.hypot(dx, dz) || 1e-5;
  const t = d / speed;
  const vy = (toY - fromY) / t + 0.5 * G * t;
  return { vx: (dx / d) * speed, vy, vz: (dz / d) * speed };
}
