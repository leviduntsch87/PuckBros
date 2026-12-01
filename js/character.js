import * as THREE from '../vendor/three.module.js';
import { clamp, lerp, PUCK } from './constants.js';

// Cel-shaded cartoon characters built from primitives and animated procedurally.
// Local frame of every character: +Z is forward, +X is the character's left, Y up.

let gradientMap = null;
function toon(color) {
  if (!gradientMap) {
    gradientMap = new THREE.DataTexture(new Uint8Array([90, 165, 255]), 3, 1, THREE.RedFormat);
    gradientMap.minFilter = gradientMap.magFilter = THREE.NearestFilter;
    gradientMap.needsUpdate = true;
  }
  return new THREE.MeshToonMaterial({ color, gradientMap });
}
const outlineMat = new THREE.MeshBasicMaterial({ color: 0x0d0d14, side: THREE.BackSide });

// Characters are drawn smaller than life so the net looks big next to them.
export const SKATER_SCALE = 0.84;
export const GOALIE_SCALE = 0.9;

const SPHERE = new THREE.SphereGeometry(1, 18, 14);
const CYL = new THREE.CylinderGeometry(1, 1, 1, 12);
const BOX = new THREE.BoxGeometry(1, 1, 1);

function part(geo, mat, sx, sy, sz, outline = 1.07) {
  const m = new THREE.Mesh(geo, mat);
  m.scale.set(sx, sy, sz);
  m.castShadow = true;
  if (outline) {
    const o = new THREE.Mesh(geo, outlineMat);
    o.scale.setScalar(outline);
    m.add(o);
  }
  return m;
}

function limb(radius, mat) {
  const m = new THREE.Mesh(CYL, mat);
  m.castShadow = true;
  m.userData.r = radius;
  const o = new THREE.Mesh(CYL, outlineMat);
  o.scale.set(1.22, 1.0, 1.22);
  m.add(o);
  return m;
}

const _a = new THREE.Vector3();
const _b = new THREE.Vector3();
const _xAxis = new THREE.Vector3();
const _yAxis = new THREE.Vector3();
const _zAxis = new THREE.Vector3();
const _basis = new THREE.Matrix4();
const _up = new THREE.Vector3(0, 1, 0);
const _fwd = new THREE.Vector3(0, 0, 1);
function placeLimb(m, a, b) {
  _a.subVectors(b, a);
  const len = _a.length() || 1e-4;
  m.position.copy(a).addScaledVector(_a, 0.5);
  m.scale.set(m.userData.r, len, m.userData.r);
  m.quaternion.setFromUnitVectors(_up, _a.divideScalar(len));
}

function numberTexture(num, color, outline) {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const ctx = c.getContext('2d');
  ctx.font = '900 92px "Arial Black", Arial, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineWidth = 10;
  ctx.strokeStyle = outline;
  ctx.strokeText(String(num), 64, 70);
  ctx.fillStyle = color;
  ctx.fillText(String(num), 64, 70);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

const hex = (n) => '#' + n.toString(16).padStart(6, '0');

function buildHead(team, goalie) {
  const head = new THREE.Group();
  const skin = toon(team.skin);
  const face = part(SPHERE, skin, 0.19, 0.19, 0.19);
  face.position.set(0, -0.02, 0.05);
  head.add(face);
  const eyeW = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const eyeB = new THREE.MeshBasicMaterial({ color: 0x111111 });
  for (const s of [-1, 1]) {
    const e = new THREE.Mesh(SPHERE, eyeW);
    e.scale.set(0.055, 0.065, 0.04);
    e.position.set(s * 0.07, 0.0, 0.215);
    head.add(e);
    const p = new THREE.Mesh(SPHERE, eyeB);
    p.scale.set(0.03, 0.036, 0.02);
    p.position.set(s * 0.07, 0.0, 0.245);
    head.add(p);
    const brow = new THREE.Mesh(BOX, eyeB);
    brow.scale.set(0.07, 0.016, 0.02);
    brow.position.set(s * 0.07, 0.075, 0.225);
    brow.rotation.z = s * -0.18;
    head.add(brow);
  }
  const nose = new THREE.Mesh(SPHERE, skin);
  nose.scale.set(0.035, 0.035, 0.04);
  nose.position.set(0, -0.05, 0.24);
  head.add(nose);
  if (goalie) {
    const mask = part(SPHERE, toon(0xf5f5f5), 0.235, 0.24, 0.245);
    mask.position.set(0, 0.02, -0.02);
    head.add(mask);
    const paint = part(SPHERE, toon(team.primary), 0.237, 0.12, 0.2, 0);
    paint.position.set(0, 0.12, -0.04);
    head.add(paint);
    const cageMat = new THREE.MeshBasicMaterial({ color: 0x333333 });
    for (let i = -2; i <= 2; i++) {
      const bar = new THREE.Mesh(BOX, cageMat);
      bar.scale.set(0.012, 0.22, 0.012);
      bar.position.set(i * 0.05, -0.02, 0.265 - Math.abs(i) * 0.015);
      head.add(bar);
    }
    for (const y of [-0.08, 0.04]) {
      const bar = new THREE.Mesh(BOX, cageMat);
      bar.scale.set(0.22, 0.012, 0.012);
      bar.position.set(0, y, 0.262);
      head.add(bar);
    }
  } else {
    const shellM = toon(team.primary);
    const helmet = part(SPHERE, shellM, 0.228, 0.2, 0.24);
    helmet.position.set(0, 0.07, -0.03);
    head.add(helmet);
    // raised centre ridge + vents
    const ridge = part(BOX, shellM, 0.06, 0.05, 0.36, 1.05);
    ridge.position.set(0, 0.25, -0.04);
    head.add(ridge);
    const ventM = toon(0x111111);
    for (const vz of [-0.12, 0.0, 0.1]) {
      for (const s of [-1, 1]) {
        const vent = new THREE.Mesh(BOX, ventM);
        vent.scale.set(0.025, 0.015, 0.06);
        vent.position.set(s * 0.08, 0.255 - Math.abs(vz) * 0.25, vz - 0.03);
        head.add(vent);
      }
    }
    // ear guards & chin strap
    const blackM = toon(0x1b1b1f);
    for (const s of [-1, 1]) {
      const ear = part(SPHERE, blackM, 0.035, 0.07, 0.06);
      ear.position.set(s * 0.215, -0.02, 0.03);
      head.add(ear);
      const strap = new THREE.Mesh(BOX, blackM);
      strap.scale.set(0.015, 0.16, 0.025);
      strap.position.set(s * 0.15, -0.14, 0.11);
      strap.rotation.z = s * 0.35;
      head.add(strap);
    }
    const chin = part(SPHERE, blackM, 0.06, 0.035, 0.045);
    chin.position.set(0, -0.2, 0.17);
    head.add(chin);
    // half visor with a frame
    const visor = new THREE.Mesh(BOX, new THREE.MeshBasicMaterial({ color: 0x9fd3ff, transparent: true, opacity: 0.35 }));
    visor.scale.set(0.34, 0.09, 0.04);
    visor.position.set(0, 0.06, 0.215);
    visor.rotation.x = 0.15;
    head.add(visor);
    const vFrame = new THREE.Mesh(BOX, toon(0x2b2b2b));
    vFrame.scale.set(0.35, 0.018, 0.045);
    vFrame.position.set(0, 0.11, 0.21);
    head.add(vFrame);
  }
  return head;
}

// ------------------------------------------------------------------ skater

export function createSkaterModel(team, number, leftShot) {
  const root = new THREE.Group();
  const jersey = toon(team.primary);
  const pantsM = toon(team.secondary);
  const trimM = toon(team.trim);
  const black = toon(0x1b1b1f);
  const steel = new THREE.MeshStandardMaterial({ color: 0xdfe6ee, metalness: 0.9, roughness: 0.2 });

  const pelvis = new THREE.Group();
  root.add(pelvis);
  // padded breezers with side stripes and hip pads
  const pants = part(SPHERE, pantsM, 0.3, 0.24, 0.24);
  pants.position.y = -0.01;
  pelvis.add(pants);
  for (const s of [-1, 1]) {
    const hipPad = part(SPHERE, pantsM, 0.07, 0.14, 0.13);
    hipPad.position.set(s * 0.26, -0.03, 0);
    pelvis.add(hipPad);
    const pStripe = part(BOX, trimM, 0.02, 0.32, 0.07, 0);
    pStripe.position.set(s * 0.3, -0.06, 0);
    pelvis.add(pStripe);
  }
  const belt = part(CYL, pantsM, 0.31, 0.05, 0.25, 0);
  belt.position.y = 0.17;
  pelvis.add(belt);
  // jersey over chest protector: boxy, padded upper body
  const torso = part(SPHERE, jersey, 0.36, 0.41, 0.29);
  torso.position.y = 0.42;
  pelvis.add(torso);
  const chestPad = part(SPHERE, jersey, 0.27, 0.2, 0.22);
  chestPad.position.set(0, 0.55, 0.06);
  pelvis.add(chestPad);
  // collar
  const collar = part(CYL, trimM, 0.13, 0.05, 0.11, 1.1);
  collar.position.set(0, 0.8, 0.01);
  pelvis.add(collar);
  const vneck = new THREE.Mesh(BOX, pantsM);
  vneck.scale.set(0.08, 0.08, 0.02);
  vneck.position.set(0, 0.74, 0.205);
  vneck.rotation.z = Math.PI / 4;
  pelvis.add(vneck);
  const stripe = part(CYL, trimM, 0.335, 0.07, 0.27, 0);
  stripe.position.y = 0.17;
  pelvis.add(stripe);
  const stripe2 = part(CYL, pantsM, 0.325, 0.05, 0.262, 0);
  stripe2.position.y = 0.11;
  pelvis.add(stripe2);
  // big shoulder caps with yoke stripe
  for (const s of [-1, 1]) {
    const sh = part(SPHERE, jersey, 0.15, 0.12, 0.16);
    sh.position.set(s * 0.27, 0.64, 0);
    sh.rotation.z = s * -0.3;
    pelvis.add(sh);
    const yoke = part(SPHERE, trimM, 0.153, 0.035, 0.163, 0);
    yoke.position.set(s * 0.27, 0.6, 0);
    yoke.rotation.z = s * -0.3;
    pelvis.add(yoke);
  }
  const numMat = new THREE.MeshBasicMaterial({ map: numberTexture(number, hex(team.trim), hex(team.secondary)), transparent: true });
  const numBack = new THREE.Mesh(new THREE.PlaneGeometry(0.36, 0.36), numMat);
  numBack.position.set(0, 0.45, -0.275);
  numBack.rotation.y = Math.PI;
  pelvis.add(numBack);
  const numFront = new THREE.Mesh(new THREE.PlaneGeometry(0.2, 0.2), numMat);
  numFront.position.set(0, 0.5, 0.27);
  pelvis.add(numFront);

  const head = buildHead(team, false);
  pelvis.add(head);

  const legs = [];
  for (const s of [-1, 1]) {
    const thigh = limb(0.11, pantsM); // baggy breezer leg
    const shin = limb(0.095, jersey); // sock over the shin guard
    const sock = limb(0.098, trimM);
    const sock2 = limb(0.099, pantsM);
    const knee = part(SPHERE, jersey, 0.095, 0.095, 0.1); // knee cap of the shin guard
    // skate: boot, toe cap, tongue, white holder, steel runner
    const boot = new THREE.Group();
    const shell = part(BOX, black, 0.12, 0.13, 0.24, 1.1);
    shell.position.set(0, 0.0, -0.01);
    const toe = part(SPHERE, black, 0.062, 0.06, 0.08, 1.1);
    toe.position.set(0, -0.02, 0.11);
    const tongue = part(BOX, toon(0xf2f2f2), 0.08, 0.1, 0.03, 0);
    tongue.position.set(0, 0.09, 0.07);
    tongue.rotation.x = -0.25;
    const heel = part(SPHERE, black, 0.06, 0.08, 0.06, 0);
    heel.position.set(0, 0.03, -0.11);
    const holder = new THREE.Mesh(BOX, toon(0xf5f5f5));
    holder.scale.set(0.035, 0.05, 0.27);
    holder.position.y = -0.085;
    const blade = new THREE.Mesh(BOX, steel);
    blade.scale.set(0.012, 0.025, 0.3);
    blade.position.y = -0.12;
    boot.add(shell, toe, tongue, heel, holder, blade);
    boot.traverse((o) => (o.castShadow = true));
    root.add(thigh, shin, sock, sock2, knee, boot);
    legs.push({ s, thigh, shin, sock, sock2, knee, boot });
  }
  const arms = [];
  for (const s of [-1, 1]) {
    const upper = limb(0.085, jersey);
    const fore = limb(0.075, jersey);
    const elbowPad = part(SPHERE, jersey, 0.078, 0.078, 0.078);
    const elbowStripe = part(SPHERE, trimM, 0.08, 0.025, 0.08, 0);
    elbowPad.add(elbowStripe);
    elbowStripe.scale.set(1.02, 0.3, 1.02);
    // gauntlet glove: long cuff, padded back-hand, finger rolls, thumb
    const glove = new THREE.Group();
    const cuff = part(CYL, pantsM, 0.085, 0.13, 0.085);
    cuff.position.y = -0.08;
    const cuffRoll = part(CYL, trimM, 0.088, 0.03, 0.088, 0);
    cuffRoll.position.y = -0.14;
    const back = part(BOX, pantsM, 0.12, 0.1, 0.11);
    back.position.y = 0.02;
    glove.add(cuff, cuffRoll, back);
    for (let i = 0; i < 3; i++) {
      const roll = part(CYL, i % 2 ? trimM : pantsM, 0.035, 0.12, 0.035, 0);
      roll.rotation.z = Math.PI / 2;
      roll.position.set(0, 0.08 + i * 0.035, 0.01);
      glove.add(roll);
    }
    const thumb = part(SPHERE, pantsM, 0.035, 0.05, 0.035, 0);
    thumb.position.set(s * 0.065, 0.04, 0.03);
    glove.add(thumb);
    glove.traverse((o) => (o.castShadow = true));
    root.add(upper, fore, elbowPad, glove);
    arms.push({ s, upper, fore, elbowPad, glove });
  }
  const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.035, 0.035, 1).translate(0, 0, 0.5), new THREE.MeshToonMaterial({ color: 0x2b2b2b, gradientMap }));
  shaft.castShadow = true;
  const tape = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 0.1).translate(0, 0, 0.05), new THREE.MeshBasicMaterial({ color: 0xffffff }));
  shaft.add(tape);
  const bladeMesh = new THREE.Mesh(new THREE.BoxGeometry(0.025, 0.08, 0.3).translate(0, 0.04, 0.12), new THREE.MeshToonMaterial({ color: 0xf5f5f5, gradientMap }));
  bladeMesh.castShadow = true;
  root.add(shaft, bladeMesh);

  const side = leftShot ? 1 : -1; // blade side in local x
  const v = {
    hip: new THREE.Vector3(),
    knee: new THREE.Vector3(),
    ankle: new THREE.Vector3(),
    foot: new THREE.Vector3(),
    sh: new THREE.Vector3(),
    elbow: new THREE.Vector3(),
    hand: new THREE.Vector3(),
    T: new THREE.Vector3(),
    B: new THREE.Vector3(),
    dir: new THREE.Vector3(),
  };

  let downT = 0;
  let celebT = 0;

  function toRoot(out, px, py, pz, lean, hipH) {
    const c = Math.cos(lean);
    const sn = Math.sin(lean);
    return out.set(px, hipH + py * c - pz * sn, py * sn + pz * c);
  }

  return {
    root,
    update(sk, dt, time) {
      root.visible = sk.visible;
      if (!sk.visible) return;
      root.position.set(sk.x, 0, sk.z);
      root.rotation.y = sk.facing;
      root.scale.setScalar(SKATER_SCALE);

      const speed = Math.hypot(sk.vx, sk.vz);
      const amt = clamp(speed / 7, 0, 1);
      const crouch = 0.06 + amt * 0.1 + sk.anim.windup * 0.06;
      const hipH = 0.9 - crouch;
      let lean = 0.18 + amt * 0.35 + sk.anim.accel * 0.08;
      if (sk.backskating) lean = 0.15 + amt * 0.1;
      if (sk.anim.stop > 0) lean = -0.05;

      // celebration / falling
      celebT = lerp(celebT, sk.celebrate ? 1 : 0, Math.min(1, dt * 6));
      downT = lerp(downT, sk.state === 'down' ? 1 : 0, Math.min(1, dt * (sk.state === 'down' ? 9 : 3)));
      lean = lerp(lean, -0.15, celebT);
      root.rotation.x = downT * 1.35;
      root.rotation.z = sk.anim.stop * 0.3 * (sk.anim.stopSide || 1);
      root.position.y = downT * 0.2;

      pelvis.position.set(0, hipH, 0);
      pelvis.rotation.x = lean;
      head.position.set(0, 0.92, 0.02);
      head.rotation.x = -lean * 0.8;
      head.rotation.y = clamp(sk.anim.look || 0, -0.8, 0.8);
      pelvis.rotation.y = sk.anim.twist || 0;

      // legs: stride (push out & back), C-cuts when skating backwards
      const ph = sk.anim.stride;
      for (const L of legs) {
        const k = L.s;
        const phase = ph + (k > 0 ? 0 : Math.PI);
        const sn = Math.sin(phase);
        const push = Math.max(0, sn);
        const lift = Math.max(0, -sn);
        let fx = k * (0.17 + push * 0.3 * amt);
        let fz = -push * 0.22 * amt + lift * 0.12 * amt;
        let fy = lift * 0.1 * amt;
        if (sk.backskating) {
          fx = k * (0.18 + push * 0.22 * amt);
          fz = push * 0.25 * amt - 0.05;
          fy = lift * 0.06 * amt;
        }
        if (sk.anim.stop > 0) {
          fx = k * 0.26;
          fz = k * 0.15 * (sk.anim.stopSide || 1);
          fy = 0;
        }
        if (celebT > 0.5) {
          fx = k * 0.2;
          fz = 0;
          fy = 0;
        }
        toRoot(v.hip, k * 0.13, -0.04, 0, lean, hipH);
        v.foot.set(fx, 0.1 + fy, fz);
        v.ankle.set(fx, 0.2 + fy, fz);
        v.knee.addVectors(v.hip, v.ankle).multiplyScalar(0.5);
        v.knee.z += 0.16 + crouch * 0.8;
        v.knee.x += k * 0.03;
        placeLimb(L.thigh, v.hip, v.knee);
        placeLimb(L.shin, v.knee, v.ankle);
        _a.lerpVectors(v.knee, v.ankle, 0.35);
        _b.lerpVectors(v.knee, v.ankle, 0.5);
        placeLimb(L.sock, _a, _b);
        _a.lerpVectors(v.knee, v.ankle, 0.58);
        _b.lerpVectors(v.knee, v.ankle, 0.66);
        placeLimb(L.sock2, _a, _b);
        L.knee.position.copy(v.knee);
        L.knee.position.z += 0.03;
        L.boot.position.set(fx, 0.12 + fy, fz + 0.04);
        L.boot.rotation.set(0, k * (push * 0.35 * amt), 0);
      }

      // stick: blade from entity, top of the stick near the chest
      const b = sk.blade;
      v.B.set(b.lx / SKATER_SCALE, b.ly / SKATER_SCALE, b.lz / SKATER_SCALE);
      const w = sk.anim.windup;
      toRoot(v.T, -side * 0.12 + side * w * 0.25, 0.5 + w * 0.3, 0.34 - w * 0.25, lean, hipH);
      if (celebT > 0.01) {
        const up = new THREE.Vector3(side * 0.15, 2.7, 0.5);
        const top = new THREE.Vector3(-side * 0.15, 1.75, 0.15);
        v.B.lerp(up, celebT);
        v.T.lerp(top, celebT);
      }
      v.dir.subVectors(v.B, v.T);
      const L = v.dir.length();
      v.dir.divideScalar(L);
      shaft.position.copy(v.T);
      shaft.scale.set(1, 1, L);
      shaft.quaternion.setFromUnitVectors(_fwd, v.dir);
      // blade lies on ice, toe away from body
      let hx = v.dir.x;
      let hz = v.dir.z;
      const hl = Math.hypot(hx, hz) || 1;
      hx /= hl;
      hz /= hl;
      let px = -hz;
      let pz = hx;
      if (px * side < 0) {
        px = -px;
        pz = -pz;
      }
      bladeMesh.position.copy(v.B);
      bladeMesh.rotation.set(0, Math.atan2(px, pz), 0);

      // arms reach the grips
      for (const A of arms) {
        const k = A.s;
        toRoot(v.sh, k * 0.28, 0.6, 0, lean, hipH);
        const top = k === -side; // top hand is on the side opposite the blade
        v.hand.copy(v.T).addScaledVector(v.dir, top ? 0.04 : 0.45);
        if (celebT > 0.5 && !top) v.hand.set(k * 0.35, 1.95, 0.2);
        v.elbow.addVectors(v.sh, v.hand).multiplyScalar(0.5);
        v.elbow.x += k * 0.12;
        v.elbow.y -= 0.08;
        placeLimb(A.upper, v.sh, v.elbow);
        placeLimb(A.fore, v.elbow, v.hand);
        A.elbowPad.position.copy(v.elbow);
        A.glove.position.copy(v.hand);
        _a.subVectors(v.hand, v.elbow).normalize();
        A.glove.quaternion.setFromUnitVectors(_up, _a);
      }
    },
  };
}

// ------------------------------------------------------------------ goalie

export function createGoalieModel(team) {
  const root = new THREE.Group();
  const jersey = toon(team.primary);
  const pantsM = toon(team.secondary);
  const padM = toon(0xf7f7f7);
  const padTrim = toon(team.primary);
  const black = toon(0x1b1b1f);

  const pelvis = new THREE.Group();
  root.add(pelvis);
  const pants = part(SPHERE, pantsM, 0.37, 0.26, 0.3);
  pelvis.add(pants);
  for (const s of [-1, 1]) {
    const hp = part(SPHERE, pantsM, 0.12, 0.17, 0.17);
    hp.position.set(s * 0.32, -0.04, 0);
    pelvis.add(hp);
  }
  const torso = part(SPHERE, jersey, 0.44, 0.45, 0.33);
  torso.position.set(0, 0.42, 0.03);
  pelvis.add(torso);
  const stripe = part(CYL, toon(team.trim), 0.44, 0.07, 0.33, 0);
  stripe.position.y = 0.18;
  pelvis.add(stripe);
  const belly = part(SPHERE, jersey, 0.36, 0.24, 0.3);
  belly.position.set(0, 0.18, 0.08);
  pelvis.add(belly);
  const gcollar = part(CYL, toon(team.trim), 0.15, 0.06, 0.13, 1.1);
  gcollar.position.set(0, 0.84, 0.01);
  pelvis.add(gcollar);
  const neckGuard = part(SPHERE, padM, 0.09, 0.06, 0.04);
  neckGuard.position.set(0, 0.76, 0.24);
  pelvis.add(neckGuard);
  for (const s of [-1, 1]) {
    // stacked shoulder floaters
    const sh = part(SPHERE, jersey, 0.19, 0.15, 0.19);
    sh.position.set(s * 0.33, 0.64, 0.02);
    pelvis.add(sh);
    const sh2 = part(SPHERE, jersey, 0.16, 0.1, 0.17);
    sh2.position.set(s * 0.38, 0.55, 0.02);
    pelvis.add(sh2);
    const shStripe = part(SPHERE, toon(team.trim), 0.165, 0.03, 0.175, 0);
    shStripe.position.set(s * 0.38, 0.53, 0.02);
    pelvis.add(shStripe);
  }
  const numMat = new THREE.MeshBasicMaterial({ map: numberTexture(1, hex(team.trim), hex(team.secondary)), transparent: true });
  const num = new THREE.Mesh(new THREE.PlaneGeometry(0.4, 0.4), numMat);
  num.position.set(0, 0.45, -0.33);
  num.rotation.y = Math.PI;
  pelvis.add(num);
  const head = buildHead(team, true);
  pelvis.add(head);

  const pads = [];
  const secM = toon(team.secondary);
  for (const s of [-1, 1]) {
    // leg pad: face, thigh rise, knee stacks, outer roll, ridges, boot break, toe bridge
    const pad = new THREE.Group();
    const face = part(BOX, padM, 0.21, 0.8, 0.14, 1.05);
    pad.add(face);
    const rise = part(BOX, padTrim, 0.19, 0.14, 0.12, 1.05);
    rise.position.set(0, 0.46, -0.01);
    pad.add(rise);
    for (const [y, w] of [[0.16, 0.15], [0.05, 0.18]]) {
      const stack = part(BOX, padM, w, 0.1, 0.07, 1.08);
      stack.position.set(0, y, 0.09);
      pad.add(stack);
    }
    const kneeTrim = part(BOX, padTrim, 0.19, 0.03, 0.08, 0);
    kneeTrim.position.set(0, 0.105, 0.095);
    pad.add(kneeTrim);
    const roll = part(CYL, padM, 0.038, 0.82, 0.038, 1.08);
    roll.position.set(s * 0.11, 0.0, 0.04);
    pad.add(roll);
    const rollStripe = part(CYL, padTrim, 0.04, 0.12, 0.04, 0);
    rollStripe.position.set(s * 0.11, -0.15, 0.04);
    pad.add(rollStripe);
    for (const y of [-0.06, -0.18, -0.3]) {
      const ridge = part(BOX, y === -0.18 ? padTrim : padM, 0.19, 0.025, 0.035, 0);
      ridge.position.set(0, y, 0.08);
      pad.add(ridge);
    }
    const bootBreak = part(BOX, secM, 0.2, 0.04, 0.15, 0);
    bootBreak.position.set(0, -0.36, 0.005);
    pad.add(bootBreak);
    const toeBridge = part(BOX, padM, 0.16, 0.07, 0.1, 1.06);
    toeBridge.position.set(0, -0.42, 0.06);
    pad.add(toeBridge);
    const strap = part(BOX, black, 0.23, 0.03, 0.15, 0);
    strap.position.set(0, 0.3, -0.02);
    pad.add(strap);
    const skate = part(BOX, black, 0.13, 0.12, 0.3);
    // the pad hangs from a knee pivot so it rotates around the knee like a real leg
    const knee = new THREE.Group();
    pad.position.set(0, -0.12, 0.07);
    pad.scale.set(1.45, 1.1, 1.3);
    knee.add(pad);
    const thigh = limb(0.12, pantsM);
    root.add(knee, skate, thigh);
    pads.push({ s, knee, skate, thigh });
  }
  const arms = [];
  for (const s of [-1, 1]) {
    const upper = limb(0.095, jersey);
    const fore = limb(0.085, jersey);
    const elbowPad = part(SPHERE, jersey, 0.1, 0.095, 0.1);
    const ring = part(SPHERE, toon(team.trim), 0.103, 0.025, 0.103, 0);
    elbowPad.add(ring);
    ring.scale.set(1.02, 0.28, 1.02);
    root.add(upper, fore, elbowPad);
    arms.push({ s, upper, fore, elbowPad });
  }
  // catching glove (left) and blocker (right)
  // trapper: cuff, rounded body, T-trap web, finger rolls
  const glove = new THREE.Group();
  const disc = new THREE.CylinderGeometry(1, 1, 1, 18);
  const gl = part(disc, padM, 0.16, 0.08, 0.19);
  gl.rotation.x = Math.PI / 2;
  glove.add(gl);
  const gCuff = part(BOX, padTrim, 0.2, 0.1, 0.1);
  gCuff.position.set(0, -0.2, -0.01);
  glove.add(gCuff);
  const pocket = part(disc, toon(0xd8d8d8), 0.1, 0.085, 0.12, 0);
  pocket.rotation.x = Math.PI / 2;
  pocket.position.set(0, 0.02, 0.01);
  glove.add(pocket);
  const webM = toon(0x3a2a1a);
  const webV = new THREE.Mesh(BOX, webM);
  webV.scale.set(0.03, 0.2, 0.09);
  webV.position.set(0.07, 0.1, 0.02);
  glove.add(webV);
  const webH = new THREE.Mesh(BOX, webM);
  webH.scale.set(0.11, 0.03, 0.09);
  webH.position.set(0.07, 0.2, 0.02);
  glove.add(webH);
  const fRoll = part(CYL, padTrim, 0.035, 0.24, 0.035, 0);
  fRoll.position.set(-0.13, 0.06, 0.0);
  fRoll.rotation.z = 0.2;
  glove.add(fRoll);
  // blocker: board with stripes, finger protector, hand glove behind
  const blocker = new THREE.Group();
  const board = part(BOX, padM, 0.2, 0.32, 0.05);
  blocker.add(board);
  const bStripe = part(BOX, padTrim, 0.204, 0.07, 0.054, 0);
  bStripe.position.y = 0.06;
  blocker.add(bStripe);
  const bStripe2 = part(BOX, padTrim, 0.04, 0.32, 0.054, 0);
  bStripe2.position.x = 0.06;
  blocker.add(bStripe2);
  const fingerProt = part(BOX, padM, 0.08, 0.1, 0.07);
  fingerProt.position.set(-0.11, 0.12, -0.02);
  blocker.add(fingerProt);
  const bHand = part(BOX, secM, 0.1, 0.12, 0.09);
  bHand.position.set(0, -0.02, -0.07);
  blocker.add(bHand);
  const bCuff = part(BOX, padTrim, 0.12, 0.09, 0.11);
  bCuff.position.set(0, -0.17, -0.06);
  blocker.add(bCuff);
  glove.traverse((o) => (o.castShadow = true));
  blocker.traverse((o) => (o.castShadow = true));
  root.add(glove, blocker);
  const stickShaft = new THREE.Mesh(new THREE.BoxGeometry(0.04, 0.04, 1).translate(0, 0, 0.5), new THREE.MeshToonMaterial({ color: 0x333333, gradientMap }));
  const paddle = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.09, 0.42).translate(0, 0.045, 0), new THREE.MeshToonMaterial({ color: 0xf5f5f5, gradientMap }));
  stickShaft.castShadow = paddle.castShadow = true;
  root.add(stickShaft, paddle);

  const v = {
    hip: new THREE.Vector3(),
    knee: new THREE.Vector3(),
    ankle: new THREE.Vector3(),
    sh: new THREE.Vector3(),
    elbow: new THREE.Vector3(),
    hand: new THREE.Vector3(),
    T: new THREE.Vector3(),
    B: new THREE.Vector3(),
    dir: new THREE.Vector3(),
  };

  return {
    root,
    update(gk) {
      root.visible = gk.visible;
      if (!gk.visible) return;
      root.position.set(gk.x, 0, gk.z);
      root.rotation.y = gk.facing;
      root.scale.setScalar(GOALIE_SCALE);
      const S = 1 / GOALIE_SCALE;
      const b = gk.butterfly;
      const hipH = lerp(0.72, 0.4, b);
      pelvis.position.set(0, hipH, -0.02);
      pelvis.rotation.x = lerp(0.3, 0.12, b);
      head.position.set(0, 0.95, 0.02);
      head.rotation.x = -0.3;

      const toRoot = (out, x, y, z) => {
        const lean = pelvis.rotation.x;
        const c = Math.cos(lean);
        const s = Math.sin(lean);
        return out.set(x, hipH - 0.02 + y * c - z * s, y * s + z * c);
      };

      // Legs. Standing: knees bent forward over the skates. Butterfly: knees drop
      // forward and together onto the ice while the shins rotate out to the sides,
      // so each pad pivots around its knee and seals the ice.
      // The knee travels on an arc (forward, then down) for a natural drop.
      const arc = Math.sin(b * Math.PI) * 0.12;
      for (const P of pads) {
        const k = P.s;
        v.knee.set(lerp(k * 0.2, k * 0.17, b), lerp(0.5, 0.17, b) + arc * 0.3, lerp(0.16, 0.34, b) + arc);
        v.ankle.set(lerp(k * 0.21, k * 0.74, b), lerp(0.07, 0.17, b), lerp(0.02, 0.1, b));
        // pivot basis: Y runs ankle -> knee, Z faces the shooter
        _yAxis.subVectors(v.knee, v.ankle).normalize();
        _zAxis.set(0, 0, 1).addScaledVector(_yAxis, -_yAxis.z).normalize();
        _xAxis.crossVectors(_yAxis, _zAxis);
        _basis.makeBasis(_xAxis, _yAxis, _zAxis);
        P.knee.position.copy(v.knee);
        P.knee.quaternion.setFromRotationMatrix(_basis);
        // thigh from hip to knee
        toRoot(v.hip, k * 0.17, -0.06, 0.02);
        placeLimb(P.thigh, v.hip, v.knee);
        // skate at the ankle, pointing along the shin's outward direction when down
        P.skate.position.copy(v.ankle);
        P.skate.position.y = lerp(0.06, 0.1, b);
        P.skate.rotation.set(0, Math.atan2(v.ankle.x - v.knee.x, v.ankle.z - v.knee.z) * b, lerp(0, -k * 1.2, b));
      }
      glove.position.set(gk.glove.lx * S, gk.glove.ly * S, gk.glove.lz * S);
      glove.rotation.set(0, 0.3, 0);
      blocker.position.set(gk.blocker.lx * S, gk.blocker.ly * S, gk.blocker.lz * S);
      blocker.rotation.set(0, -0.2, 0);

      // stick from blocker to the paddle on the ice
      v.T.set(gk.blocker.lx * S + 0.02, gk.blocker.ly * S - 0.05, gk.blocker.lz * S);
      v.B.set(gk.stick.lx * S, 0.0, gk.stick.lz * S);
      v.dir.subVectors(v.B, v.T);
      const L = v.dir.length();
      v.dir.divideScalar(L);
      stickShaft.position.copy(v.T);
      stickShaft.scale.set(1, 1, L);
      stickShaft.quaternion.setFromUnitVectors(_fwd, v.dir);
      paddle.position.set(v.B.x + 0.15, 0.005, v.B.z);
      paddle.rotation.set(0, Math.PI / 2, 0);

      for (const A of arms) {
        const k = A.s;
        toRoot(v.sh, k * 0.34, 0.6, 0.02);
        const target = k > 0 ? gk.glove : gk.blocker;
        v.hand.set(target.lx * S - k * 0.05, target.ly * S, target.lz * S - 0.05);
        v.elbow.addVectors(v.sh, v.hand).multiplyScalar(0.5);
        v.elbow.x += k * 0.12;
        v.elbow.y -= 0.1;
        placeLimb(A.upper, v.sh, v.elbow);
        placeLimb(A.fore, v.elbow, v.hand);
        A.elbowPad.position.copy(v.elbow);
      }
    },
  };
}

// ------------------------------------------------------------------ puck mesh

export function createPuckModel() {
  const g = new THREE.Group();
  const m = new THREE.Mesh(new THREE.CylinderGeometry(PUCK.R, PUCK.R, PUCK.H, 20), new THREE.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.5 }));
  m.castShadow = true;
  m.position.y = PUCK.H / 2;
  g.add(m);
  // glow ring to make the puck readable from the broadcast camera
  const ring = new THREE.Mesh(
    new THREE.RingGeometry(PUCK.R * 1.5, PUCK.R * 2.4, 28),
    new THREE.MeshBasicMaterial({ color: 0xffeb3b, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false })
  );
  ring.rotation.x = -Math.PI / 2;
  ring.position.y = 0.003;
  g.add(ring);
  const shadow = new THREE.Mesh(
    new THREE.CircleGeometry(PUCK.R * 1.3, 18),
    new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.35, depthWrite: false })
  );
  shadow.rotation.x = -Math.PI / 2;
  return { group: g, puck: m, ring, shadow };
}
