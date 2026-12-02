import { RINK, GOAL, clamp, rand, angleTo } from '../core/constants.js';

// Steering: converts a destination into the same input a human would give.
export function steer(sk, tx, tz, opts = {}) {
  const inp = sk.input;
  // keep targets inside the rink
  tx = clamp(tx, -RINK.HL + 1.2, RINK.HL - 1.2);
  tz = clamp(tz, -RINK.HW + 1.2, RINK.HW - 1.2);
  const dx = tx - sk.x;
  const dz = tz - sk.z;
  const d = Math.hypot(dx, dz);
  const arrive = opts.arrive ?? 2.5;
  if (d < 0.35) {
    inp.mx = inp.mz = 0;
    inp.stop = sk.speed > 2.5 && !opts.back;
  } else {
    const m = clamp(d / arrive, 0.25, 1);
    inp.mx = (dx / d) * m;
    inp.mz = (dz / d) * m;
    // brake when about to overshoot
    const vToward = (sk.vx * dx + sk.vz * dz) / d;
    inp.stop = !opts.back && d < 1.6 && vToward > 4.5;
  }
  inp.sprint = !!opts.sprint && d > 5 && sk.stamina > 0.25;
  inp.back = !!opts.back;
  inp.faceAngle = opts.faceAngle;
}

function interceptPoint(game, sk) {
  const p = game.puck;
  let t = Math.hypot(p.x - sk.x, p.z - sk.z) / 8;
  for (let i = 0; i < 3; i++) {
    const px = p.x + p.vx * t * 0.85;
    const pz = p.z + p.vz * t * 0.85;
    t = Math.hypot(px - sk.x, pz - sk.z) / 8.5;
  }
  t = Math.min(t, 2);
  return { x: p.x + p.vx * t * 0.85, z: p.z + p.vz * t * 0.85, t };
}

function nearestOpponent(game, sk) {
  let best = null;
  let bd = Infinity;
  for (const o of game.skaters) {
    if (o.team === sk.team || !o.canPlay()) continue;
    const d = Math.hypot(o.x - sk.x, o.z - sk.z);
    if (d < bd) {
      bd = d;
      best = o;
    }
  }
  return { opp: best, dist: bd };
}

export function clearInput(sk) {
  const inp = sk.input;
  inp.shoot = inp.pass = inp.check = inp.poke = false;
  inp.aim = null;
  inp.passDir = null;
}

// ------------------------------------------------------------------ main team AI

export function runTeamAI(game, team, dt) {
  const puck = game.puck;
  const a = game.attackDir[team];
  const ownNetX = -a * RINK.GOAL_X;
  const oppNetX = a * RINK.GOAL_X;
  const diff = game.aiTuning(team);
  const mine = game.skaters.filter((s) => s.team === team && s.canPlay());
  const theirs = game.skaters.filter((s) => s.team !== team && s.canPlay());
  const carrier = puck.holder;
  const gHolder = puck.goalieHolder;
  const ourPuck = (carrier && carrier.team === team) || (gHolder && gHolder.team === team);
  const theirPuck = (carrier && carrier.team !== team) || (gHolder && gHolder.team !== team);
  const puckU = a * puck.x;

  // who chases a loose puck: fastest to reach it
  let chaser = null;
  if (!carrier && !gHolder) {
    let bt = Infinity;
    for (const s of mine) {
      const ip = interceptPoint(game, s);
      const t = Math.hypot(ip.x - s.x, ip.z - s.z) / 8 + (s.state === 'down' ? 2 : 0);
      if (t < bt) {
        bt = t;
        chaser = s;
      }
    }
  }
  // primary defender vs the carrier
  let pressure = null;
  if (carrier && carrier.team !== team) {
    let bd = Infinity;
    for (const s of mine) {
      const d = Math.hypot(carrier.x - s.x, carrier.z - s.z);
      // prefer defenders who are goal-side
      const goalSide = a * (carrier.x - s.x) > 0 ? -1.5 : 0;
      if (d + goalSide < bd) {
        bd = d + goalSide;
        pressure = s;
      }
    }
  }
  // marking assignments
  const marked = new Set();
  if (pressure && pressure.controlled) marked.add(carrier);

  const supportSlots = [];
  let slotIdx = 0;

  for (const sk of mine) {
    if (sk.controlled) continue;
    clearInput(sk);
    sk.ai.decideT -= dt;
    const decide = sk.ai.decideT <= 0;
    if (decide) sk.ai.decideT = diff.think * rand(0.7, 1.3);
    const u = a * sk.x;

    // incoming pass: get to the puck's path
    if (puck.passTarget === sk && !carrier && !gHolder) {
      const ip = interceptPoint(game, sk);
      steer(sk, ip.x - sk.dirX * 0.8, ip.z - sk.dirZ * 0.8, { arrive: 1.5 });
      continue;
    }

    if (carrier === sk) {
      carrierAI(game, sk, a, decide, diff, theirs, mine);
      continue;
    }

    if (ourPuck) {
      // support the attack
      let tx;
      let tz;
      const puckSide = Math.sign(puck.z || 1);
      if (sk.role === 'D') {
        if (puckU > RINK.BLUE_X) {
          tx = a * (RINK.BLUE_X + 1.6);
          tz = puckSide * 3.5 * (slotIdx++ % 2 ? -1 : 1);
        } else {
          tx = a * (puckU - 5);
          tz = -puckSide * 4;
        }
      } else {
        if (puckU > RINK.BLUE_X - 0.2) {
          const spots = [
            [RINK.GOAL_X - 4, -puckSide * 1.3],
            [RINK.GOAL_X - 8.5, -puckSide * 5.5],
            [RINK.GOAL_X - 7, puckSide * 1],
          ];
          const sp = spots[supportSlots.length % spots.length];
          supportSlots.push(sk);
          tx = a * sp[0];
          tz = sp[1];
        } else {
          tx = a * Math.min(puckU + 7, RINK.BLUE_X - 1.0);
          tz = (sk.role === 'W' ? -puckSide : puckSide) * 6.5;
        }
      }
      // stay onside: if the puck is outside the zone, don't be inside it
      if (game.rules.offside && puckU < RINK.BLUE_X && u > RINK.BLUE_X - 0.6) {
        tx = a * (RINK.BLUE_X - 1.4);
      }
      steer(sk, tx, tz, { sprint: Math.abs(a * tx - u) > 8 });
      continue;
    }

    if (!carrier && !gHolder) {
      if (sk === chaser) {
        const ip = interceptPoint(game, sk);
        steer(sk, ip.x - sk.dirX * 0.75, ip.z - sk.dirZ * 0.75, { sprint: true, arrive: 0.8 });
        if (decide && Math.hypot(puck.x - sk.x, puck.z - sk.z) < 1.4 && Math.random() < 0.3) sk.input.poke = true;
        continue;
      }
      // position: defensive if puck in our half, else get open
      if (puckU < 0 || sk.role === 'D') {
        const tx = a * Math.max(-RINK.GOAL_X + 4, Math.min(puckU - 4, -2));
        steer(sk, tx, clamp(puck.z * 0.5, -5, 5) + (sk.idx % 2 ? 2 : -2));
      } else {
        let tx = a * Math.min(puckU + 3, RINK.GOAL_X - 6);
        if (game.rules.offside && puckU < RINK.BLUE_X && u > RINK.BLUE_X - 0.6) tx = a * (RINK.BLUE_X - 1.4);
        steer(sk, tx, -Math.sign(puck.z || 1) * 4);
      }
      continue;
    }

    // defending
    if (sk === pressure && carrier) {
      const toNetX = ownNetX - carrier.x;
      const toNetZ = -carrier.z;
      const dn = Math.hypot(toNetX, toNetZ) || 1;
      const gap = 1.2;
      const gx = carrier.x + (toNetX / dn) * gap;
      const gz = carrier.z + (toNetZ / dn) * gap;
      const dist = Math.hypot(carrier.x - sk.x, carrier.z - sk.z);
      const carrierToNet = (carrier.vx * toNetX + carrier.vz * toNetZ) / dn;
      const goalSide = a * (carrier.x - sk.x) > 0.3;
      const face = Math.atan2(carrier.x - sk.x, carrier.z - sk.z);
      if (goalSide && carrierToNet > 2 && dist < 8 && dist > 1.0) {
        steer(sk, gx, gz, { back: true, faceAngle: face, sprint: dist < 4 });
      } else {
        steer(sk, gx, gz, { sprint: dist > 3, arrive: 1 });
      }
      if (decide && dist < 2.1) {
        if (Math.random() < 0.4 * diff.aggr) sk.input.poke = true;
        else if (dist < 1.5 && sk.speed > 3 && Math.abs(angleTo(sk.facing, face)) < 0.6 && Math.random() < 0.35 * diff.aggr) sk.input.check = true;
      }
      continue;
    }
    // mark the most dangerous unmarked opponent
    let target = null;
    let bd = Infinity;
    for (const o of theirs) {
      if (marked.has(o) || o === carrier) continue;
      const danger = Math.hypot(o.x - ownNetX, o.z) + Math.hypot(o.x - sk.x, o.z - sk.z) * 0.5;
      if (danger < bd) {
        bd = danger;
        target = o;
      }
    }
    if (target) {
      marked.add(target);
      const dx = ownNetX - target.x;
      const dz = -target.z;
      const d = Math.hypot(dx, dz) || 1;
      steer(sk, target.x + (dx / d) * 1.6, target.z + (dz / d) * 1.6, { sprint: true });
    } else {
      steer(sk, ownNetX + a * 4.5, clamp(puck.z * 0.3, -2, 2), { sprint: true });
    }
  }
}

function carrierAI(game, sk, a, decide, diff, theirs, mine) {
  const puck = game.puck;
  const u = a * sk.x;
  const netX = a * RINK.GOAL_X;
  const dNet = Math.hypot(netX - sk.x, sk.z);
  const { dist: pressureDist } = nearestOpponent(game, sk);

  if (sk.queuedShot || sk.sweep) {
    steer(sk, sk.x + a * 3, sk.z * 0.8);
    return;
  }

  if (decide) {
    // shoot?
    const inFront = u < RINK.GOAL_X - 0.8;
    const angleOk = Math.abs(sk.z) < (RINK.GOAL_X - u) * 1.3 + 0.5;
    const facingNet = Math.abs(angleTo(sk.facing, Math.atan2(netX - sk.x, -sk.z))) < 1.2;
    let pShoot = 0;
    if (inFront && angleOk && facingNet && dNet < 17) {
      pShoot = dNet < 5 ? 0.75 : dNet < 9 ? 0.5 : dNet < 13 ? 0.25 : 0.1;
      if (game.laneBlocked(sk.x, sk.z, netX, 0, sk.team, 0.7)) pShoot *= 0.3;
      pShoot *= diff.shootiness;
    }
    if (Math.random() < pShoot) {
      const power = dNet > 11 ? rand(0.75, 1) : dNet > 6 ? rand(0.35, 0.8) : rand(0.15, 0.5);
      const gk = game.goalieDefending(sk.team);
      const gz = gk ? gk.z : 0;
      const z = (gz > 0 ? -1 : 1) * rand(0.45, 0.78);
      const y = Math.random() < 0.5 ? rand(0.08, 0.35) : rand(0.7, 1.05);
      const err = diff.aimErr;
      sk.queueShot(power, { z: z + rand(-err, err), y: y + rand(-err, err) });
      return;
    }
    // pass?
    const mates = mine.filter((m) => m !== sk);
    if (mates.length && (pressureDist < 2.4 || Math.random() < 0.12)) {
      let best = null;
      let bs = -Infinity;
      for (const m of mates) {
        const mu = a * m.x;
        if (game.rules.offside && mu > RINK.BLUE_X && u < RINK.BLUE_X - 0.2) continue;
        if (game.laneBlocked(sk.x, sk.z, m.x, m.z, sk.team, 0.8)) continue;
        const d = Math.hypot(m.x - sk.x, m.z - sk.z);
        if (d < 3 || d > 25) continue;
        const sc = game.openness(m) + (mu - u) * 0.12 - Math.hypot(netX - m.x, m.z) * 0.05;
        if (sc > bs) {
          bs = sc;
          best = m;
        }
      }
      if (best && (bs > 1.2 || pressureDist < 1.6)) {
        sk.input.pass = true;
        sk.input.passDir = { x: best.x - sk.x, z: best.z - sk.z };
        return;
      }
    }
  }

  // skate with the puck: drive to the slot, avoid defenders
  let tx;
  let tz;
  if (u < RINK.BLUE_X + 3) {
    tx = sk.x + a * 10;
    tz = sk.z * 0.85;
  } else if (u > RINK.GOAL_X - 1) {
    // behind the net: come out front
    tx = a * (RINK.GOAL_X - 5);
    tz = Math.sign(sk.z || 1) * 3;
  } else {
    tx = a * (RINK.GOAL_X - 5.5);
    tz = sk.z * 0.4;
    if (dNet < 7) {
      // cut across the crease
      tx = a * (RINK.GOAL_X - 2.5);
      tz = -Math.sign(sk.z || 1) * 1.8;
    }
  }
  // avoidance
  for (const o of theirs) {
    const dx = o.x - sk.x;
    const dz = o.z - sk.z;
    const d = Math.hypot(dx, dz);
    if (d < 5 && a * dx > -0.5) {
      const side = Math.sign(sk.z - o.z || (Math.random() - 0.5));
      tz += side * (5 - d) * 0.9;
    }
  }
  steer(sk, tx, tz, { sprint: pressureDist > 2.5 || u < 0, arrive: 1 });
}

// ------------------------------------------------------------------ shootout / penalty shot shooter

export function shooterAI(game, sk, dt) {
  clearInput(sk);
  const a = game.attackDir[sk.team];
  const netX = a * RINK.GOAL_X;
  const puck = game.puck;
  if (!sk.ai.plan) {
    sk.ai.plan = {
      type: Math.random() < 0.5 ? 'shoot' : 'deke',
      shootAt: rand(6, 11),
      laneZ: rand(-3, 3),
      dekeSide: Math.random() < 0.5 ? 1 : -1,
      phase: 0,
    };
  }
  const plan = sk.ai.plan;
  if (!sk.hasPuck()) {
    if (!puck.shooter && !puck.goalieHolder) steer(sk, puck.x, puck.z);
    else steer(sk, sk.x + a * 2, sk.z);
    return;
  }
  if (sk.queuedShot || sk.sweep) {
    steer(sk, netX, sk.z * 0.6);
    return;
  }
  const dNet = Math.hypot(netX - sk.x, sk.z);
  const gk = game.goalieDefending(sk.team);
  const diff = game.aiTuning(sk.team);
  if (plan.type === 'shoot') {
    const weave = Math.sin(game.time * 1.6) * 2;
    steer(sk, netX - a * 4, plan.laneZ * (dNet / 25) + weave * clamp(dNet / 20, 0, 1), { sprint: dNet > 18 });
    if (dNet < plan.shootAt) {
      const z = (gk.z > 0 ? -1 : 1) * rand(0.5, 0.78);
      sk.queueShot(rand(0.4, 0.9), { z: z + rand(-diff.aimErr, diff.aimErr), y: rand(0.1, 1.0) });
    }
  } else {
    if (plan.phase === 0) {
      steer(sk, netX - a * 6, plan.laneZ * 0.3, { sprint: dNet > 16 });
      if (dNet < 7) plan.phase = 1;
    } else {
      steer(sk, netX - a * 1.8, plan.dekeSide * 1.6, { arrive: 0.5 });
      const goalieCommitted = Math.abs(gk.z - plan.dekeSide * 0.4) < 0.5 || gk.butterfly > 0.6;
      if (dNet < 3.2 || (goalieCommitted && dNet < 4.5)) {
        const z = (gk.z > sk.z ? -1 : 1) * 0.72;
        sk.queueShot(0.12, { z, y: rand(0.1, 0.9) });
      }
    }
  }
}


