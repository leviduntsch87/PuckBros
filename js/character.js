import * as THREE from '../vendor/three.module.js';
import { clamp, lerp, PUCK } from './constants.js';
import { STICKS } from './gear.js';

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

// Smooth body shapes turned on a lathe from an (radius, height) profile, so torsos
// and pants taper like real bodies instead of looking like balls.
function lathe(profile, seg = 20) {
  return new THREE.LatheGeometry(profile.map(([r, y]) => new THREE.Vector2(r, y)), seg);
}
// Shell cap of a sphere (polar angle 0..theta), used for helmets.
function cap(theta, seg = 22) {
  return new THREE.SphereGeometry(1, seg, 14, 0, Math.PI * 2, 0, theta);
}
// A curved patch wrapped around an elliptical body (numbers, visor).
function wrapPatch(mat, r, h, center, arc, zScale) {
  const g = new THREE.CylinderGeometry(r, r, h, 12, 1, true, center - arc / 2, arc);
  const m = new THREE.Mesh(g, mat);
  m.scale.z = zScale;
  return m;
}
// Horizontal arc (torus slice) centred on the front of the head.
function frontArc(r, tube, arc, mat) {
  const g = new THREE.TorusGeometry(r, tube, 6, 20, arc);
  g.rotateX(Math.PI / 2);
  g.rotateY(arc / 2 - Math.PI / 2);
  return new THREE.Mesh(g, mat);
}

// Skater helmet shell. Spherical coordinates (u round the head, 0 = front; th down
// from the crown) pushed out into a rounded box that is longer front to back. The
// bottom edge sits above the brows, over the ears at the sides and low at the back.
let _helmet = null;
function helmetShell() {
  if (_helmet) return _helmet;
  const RX = 0.212;
  const RY = 0.2;
  const RZ = 0.255;
  const C = new THREE.Vector3(0, 0.02, 0.012);
  const thMax = (u) => Math.PI * (0.51 - 0.18 * Math.cos(u));
  const at = (u, th, lift = 0) => {
    const hx = Math.sin(u);
    const hz = Math.cos(u);
    const n = 2.7;
    const k = 1 / Math.pow(Math.abs(hx) ** n + Math.abs(hz) ** n, 1 / n);
    const st = Math.sin(th);
    const ct = Math.cos(th);
    const flat = Math.sign(ct) * Math.abs(ct) ** 0.85;
    const sc = 1 + lift / 0.21;
    return new THREE.Vector3(C.x + RX * st * hx * k * sc, C.y + RY * flat * sc, C.z + RZ * st * hz * k * sc);
  };
  const U = 48;
  const V = 18;
  const pos = [];
  const idx = [];
  for (let j = 0; j <= V; j++) {
    for (let i = 0; i <= U; i++) {
      const u = (i / U) * Math.PI * 2;
      const p = at(u, (j / V) * thMax(u));
      pos.push(p.x, p.y, p.z);
    }
  }
  for (let j = 0; j < V; j++) {
    for (let i = 0; i < U; i++) {
      const a = j * (U + 1) + i;
      const b = a + U + 1;
      idx.push(a, b, a + 1, a + 1, b, b + 1);
    }
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  geo.setIndex(idx);
  geo.computeVertexNormals();
  const edge = [];
  for (let i = 0; i < U; i++) {
    const u = (i / U) * Math.PI * 2;
    edge.push(at(u, thMax(u), 0.002));
  }
  // put a small part on the shell: local y along the surface normal, local z along the head
  const place = (m, u, th, lift = 0) => {
    const p = at(u, th, lift);
    const q = at(u, th + 0.05, lift);
    const nrm = p.clone().sub(C).normalize();
    const along = q.sub(p).normalize();
    const x = new THREE.Vector3().crossVectors(nrm, along).normalize();
    const z = new THREE.Vector3().crossVectors(x, nrm).normalize();
    m.quaternion.setFromRotationMatrix(new THREE.Matrix4().makeBasis(x, nrm, z));
    m.position.copy(p);
  };
  _helmet = { geo, edge, at, thMax, place };
  return _helmet;
}

// Hockey stick blade: a side profile pushed out to blade thickness, then bent so
// the toe curves forward. Built along +z from the heel (z = -0.09) to the toe.
function bladeGeometry(side, thick, profile) {
  const shape = new THREE.Shape();
  profile.forEach(([x, y], i) => (i ? shape.lineTo(x, y) : shape.moveTo(x, y)));
  const g = new THREE.ExtrudeGeometry(shape, { depth: thick, bevelEnabled: false, curveSegments: 4 });
  const p = g.attributes.position;
  for (let i = 0; i < p.count; i++) {
    const len = p.getX(i);
    const y = p.getY(i);
    const t = p.getZ(i) - thick / 2;
    const s = len / 0.3;
    p.setXYZ(i, t - side * 0.035 * s * s, y, len - 0.09);
  }
  g.computeVertexNormals();
  return g;
}
const BLADE_PROFILE = [[0, 0.1], [0, 0.012], [0.02, 0], [0.25, 0], [0.285, 0.012], [0.3, 0.035], [0.297, 0.06], [0.28, 0.077], [0.24, 0.082], [0.06, 0.07], [0.03, 0.075], [0.018, 0.1]];
const TAPE_PROFILE = [[0.05, 0.008], [0.255, 0.008], [0.255, 0.066], [0.05, 0.062]];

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
  const eyeW = new THREE.MeshBasicMaterial({ color: 0xffffff });
  const eyeB = new THREE.MeshBasicMaterial({ color: 0x111111 });
  if (!goalie) {
  const face = part(SPHERE, skin, 0.19, 0.19, 0.19);
  face.position.set(0, -0.02, 0.05);
  head.add(face);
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
  }
  if (goalie) {
    // Classic white goalie mask: tall shell tapering to a long chin, vent grooves
    // on the crown, ear tabs, two cage bolts, a dark eye opening and a silver cage.
    const white = toon(0xf7f8fa);
    const shade = toon(0xe3e7ec);
    const groove = toon(0xd2d8df);
    const shell = part(SPHERE, white, 0.21, 0.25, 0.22);
    shell.position.set(0, 0.05, -0.01);
    head.add(shell);
    const jaw = part(SPHERE, shade, 0.155, 0.17, 0.16);
    jaw.position.set(0, -0.12, 0.05);
    head.add(jaw);
    const chin = part(SPHERE, shade, 0.09, 0.12, 0.1);
    chin.position.set(0, -0.24, 0.1);
    head.add(chin);
    // crown vents: a centre groove flanked by two angled ones
    for (const [x, rz] of [[0, 0], [-0.065, 0.35], [0.065, -0.35]]) {
      const v = new THREE.Mesh(BOX, groove);
      v.scale.set(0.02, 0.07, 0.012);
      v.position.set(x * 0.9, 0.225, 0.135);
      v.rotation.set(-0.95, 0, rz);
      head.add(v);
    }
    // ear tabs down each side
    for (const sd of [-1, 1]) {
      for (const [y, h] of [[0.06, 0.07], [-0.04, 0.07]]) {
        const tab = part(SPHERE, shade, 0.018, h * 0.42, 0.045, 1.04);
        tab.position.set(sd * 0.2, y, 0.07);
        head.add(tab);
      }
    }
    // dark eye opening, wrapped onto the front of the shell
    const holeM = new THREE.MeshBasicMaterial({ color: 0x173338 });
    const hole = wrapPatch(holeM, 0.205, 0.15, 0, 1.25, 1.06);
    hole.position.set(0, 0.0, -0.01);
    head.add(hole);
    const holeLow = wrapPatch(new THREE.MeshBasicMaterial({ color: 0x24484d }), 0.206, 0.05, 0, 1.25, 1.06);
    holeLow.position.set(0, -0.045, -0.01);
    head.add(holeLow);
    for (const sd of [-1, 1]) {
      const e = new THREE.Mesh(SPHERE, eyeW);
      e.scale.set(0.04, 0.045, 0.02);
      e.position.set(sd * 0.06, 0.015, 0.205);
      head.add(e);
      const pp = new THREE.Mesh(SPHERE, eyeB);
      pp.scale.set(0.022, 0.027, 0.012);
      pp.position.set(sd * 0.06, 0.015, 0.222);
      head.add(pp);
    }
    // bolts holding the cage
    const metal = toon(0xaab3bd);
    for (const sd of [-1, 1]) {
      const bolt = new THREE.Mesh(SPHERE, metal);
      bolt.scale.setScalar(0.017);
      bolt.position.set(sd * 0.06, 0.115, 0.198);
      head.add(bolt);
    }
    // silver cage: top rail with a bracket, oval bars round the opening,
    // a centre post and a lower rail that wraps the chin
    const cage = toon(0xb9c2cb);
    for (const [y, r, arc] of [[0.09, 0.214, 1.75], [-0.095, 0.218, 1.6]]) {
      const bar = frontArc(r, 0.008, arc, cage);
      bar.position.set(0, y, -0.01);
      head.add(bar);
    }
    // the big oval round the eye opening and a smaller curve under it
    for (const [y, rx, ry, z] of [[0.0, 0.125, 0.072, 0.214], [-0.045, 0.08, 0.038, 0.22]]) {
      // bend the ring back so it follows the curve of the shell
      const og = new THREE.TorusGeometry(1, 0.008 / rx, 6, 36);
      const pos = og.attributes.position;
      for (let i = 0; i < pos.count; i++) {
        const x = pos.getX(i) * rx;
        pos.setZ(i, pos.getZ(i) - (x * x) / 0.43 / rx);
      }
      og.computeVertexNormals();
      const oval = new THREE.Mesh(og, cage);
      oval.scale.set(rx, ry, rx);
      oval.position.set(0, y, z);
      oval.rotation.x = -0.05;
      head.add(oval);
    }
    const bracket = frontArc(0.216, 0.007, 0.5, cage);
    bracket.position.set(0, 0.075, -0.01);
    head.add(bracket);
    const post = new THREE.Mesh(CYL, cage);
    post.scale.set(0.008, 0.2, 0.008);
    post.position.set(0, 0.0, 0.217);
    head.add(post);
    for (const sd of [-1, 1]) {
      for (const [x, z] of [[0.125, 0.172], [0.185, 0.085]]) {
        const side = new THREE.Mesh(CYL, cage);
        side.scale.set(0.008, 0.19, 0.008);
        side.position.set(sd * x, 0.0, z);
        head.add(side);
      }
    }
    // backplate
    const back = part(SPHERE, white, 0.16, 0.19, 0.07);
    back.position.set(0, 0.05, -0.235);
    head.add(back);
  } else {
    // Modern skater helmet: a longish two-piece shell with a squared-off front, a
    // rubber edge, raised ridges, vent slots, solid ear covers, a rear adjustment
    // lock, chin strap and a half visor.
    const shellM = toon(team.primary);
    shellM.side = THREE.DoubleSide;
    const H = helmetShell();
    const shell = part(H.geo, shellM, 1, 1, 1, 1.05);
    head.add(shell);
    const blackM = toon(0x1b1b1f);
    // rubber trim round the bottom edge
    const edge = new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(H.edge, true), 64, 0.011, 6, true), blackM);
    head.add(edge);
    // seam between the front and back pieces, just behind the crown
    const seam = [];
    for (let i = 0; i <= 24; i++) {
      const t = i / 24;
      const u = t < 0.5 ? Math.PI / 2 + 0.25 : -Math.PI / 2 - 0.25;
      const th = H.thMax(u) * Math.abs(1 - 2 * t);
      seam.push(H.at(u, th, 0.004));
    }
    head.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(seam), 32, 0.006, 5), blackM));
    // two raised ridges running front to back
    const ridgeM = toon(team.primary);
    for (const sd of [-1, 1]) {
      const pts = [];
      for (let i = 0; i <= 20; i++) {
        const t = i / 20;
        const u = t < 0.5 ? sd * 0.42 : Math.PI - sd * 0.42;
        const th = (t < 0.5 ? H.thMax(u) * (1 - t * 2) * 0.92 : H.thMax(u) * (t * 2 - 1) * 0.8) + 0.18;
        pts.push(H.at(u, th, 0.008));
      }
      head.add(new THREE.Mesh(new THREE.TubeGeometry(new THREE.CatmullRomCurve3(pts), 24, 0.011, 5), ridgeM));
    }
    // vent slots
    for (const [u, th] of [[0.0, 0.55], [0.25, 0.75], [-0.25, 0.75], [Math.PI, 0.6], [Math.PI - 0.5, 0.95], [Math.PI + 0.5, 0.95], [1.1, 0.95], [-1.1, 0.95]]) {
      const vent = new THREE.Mesh(BOX, blackM);
      vent.scale.set(0.016, 0.01, 0.05);
      H.place(vent, u, th, 0.002);
      head.add(vent);
    }
    // ear covers and the rear adjustment lock
    for (const sd of [-1, 1]) {
      const ear = part(SPHERE, blackM, 0.026, 0.06, 0.07, 1.06);
      ear.position.set(sd * 0.205, -0.075, 0.03);
      ear.rotation.x = 0.35;
      head.add(ear);
      const strap = new THREE.Mesh(BOX, blackM);
      strap.scale.set(0.012, 0.15, 0.02);
      strap.position.set(sd * 0.15, -0.16, 0.12);
      strap.rotation.z = sd * 0.4;
      head.add(strap);
      const lock = new THREE.Mesh(BOX, blackM);
      lock.scale.set(0.05, 0.022, 0.02);
      const lp = H.at(Math.PI + sd * 0.55, H.thMax(Math.PI) - 0.12, 0.006);
      lock.position.copy(lp);
      lock.rotation.y = sd * 0.5;
      head.add(lock);
    }
    const chinCup = part(SPHERE, blackM, 0.05, 0.03, 0.04);
    chinCup.position.set(0, -0.2, 0.17);
    head.add(chinCup);
    // half visor under the front edge, with side clips
    const visor = wrapPatch(new THREE.MeshBasicMaterial({ color: 0xa8dcff, transparent: true, opacity: 0.3, side: THREE.DoubleSide }), 0.232, 0.1, 0, 2.2, 1.12);
    visor.position.set(0, 0.035, 0.015);
    head.add(visor);
    const vClip = part(CYL, toon(0x2b2b2b), 0.02, 0.012, 0.02, 0);
    for (const sd of [-1, 1]) {
      const c = vClip.clone();
      c.rotation.z = Math.PI / 2;
      c.position.set(sd * 0.222, 0.05, 0.11);
      head.add(c);
    }
  }
  return head;
}

// ------------------------------------------------------------------ skater

export function createSkaterModel(team, number, leftShot, stickStyle = null) {
  const root = new THREE.Group();
  const jersey = toon(team.primary);
  const pantsM = toon(team.secondary);
  const trimM = toon(team.trim);
  const black = toon(0x1b1b1f);
  const steel = new THREE.MeshStandardMaterial({ color: 0xdfe6ee, metalness: 0.9, roughness: 0.2 });

  const pelvis = new THREE.Group();
  root.add(pelvis);
  // breezers: tapered shorts, a little wider at the hem, side stripes
  const pants = part(lathe([[0.001, 0.16], [0.235, 0.16], [0.24, 0.06], [0.255, -0.08], [0.26, -0.16], [0.23, -0.21], [0.001, -0.21]]), pantsM, 1, 1, 0.8);
  pants.position.y = 0.0;
  pelvis.add(pants);
  for (const s of [-1, 1]) {
    const pStripe = part(BOX, trimM, 0.015, 0.3, 0.06, 0);
    pStripe.position.set(s * 0.255, -0.05, 0);
    pelvis.add(pStripe);
  }
  const belt = part(CYL, pantsM, 0.24, 0.05, 0.195, 0);
  belt.position.y = 0.16;
  pelvis.add(belt);
  // jersey: narrow at the waist, broadening into the chest and shoulders
  const torso = part(lathe([[0.001, -0.3], [0.245, -0.3], [0.238, -0.18], [0.232, -0.06], [0.25, 0.06], [0.27, 0.17], [0.265, 0.24], [0.215, 0.29], [0.12, 0.315], [0.001, 0.32]]), jersey, 1, 1, 0.76);
  torso.position.y = 0.44;
  pelvis.add(torso);
  // collar
  const collar = part(CYL, trimM, 0.1, 0.05, 0.085, 1.1);
  collar.position.set(0, 0.77, 0.0);
  pelvis.add(collar);
  const vneck = new THREE.Mesh(BOX, pantsM);
  vneck.scale.set(0.07, 0.07, 0.02);
  vneck.position.set(0, 0.72, 0.12);
  vneck.rotation.z = Math.PI / 4;
  pelvis.add(vneck);
  const stripe = part(CYL, trimM, 0.25, 0.06, 0.192, 0);
  stripe.position.y = 0.24;
  pelvis.add(stripe);
  const stripe2 = part(CYL, pantsM, 0.248, 0.04, 0.19, 0);
  stripe2.position.y = 0.19;
  pelvis.add(stripe2);
  // shoulder caps with yoke stripe
  for (const s of [-1, 1]) {
    const sh = part(SPHERE, jersey, 0.1, 0.075, 0.105);
    sh.position.set(s * 0.235, 0.645, 0);
    sh.rotation.z = s * -0.35;
    pelvis.add(sh);
    const yoke = part(SPHERE, trimM, 0.102, 0.022, 0.107, 0);
    yoke.position.set(s * 0.235, 0.618, 0);
    yoke.rotation.z = s * -0.35;
    pelvis.add(yoke);
  }
  const numMat = new THREE.MeshBasicMaterial({ map: numberTexture(number, hex(team.trim), hex(team.secondary)), transparent: true });
  const numBack = wrapPatch(numMat, 0.262, 0.26, Math.PI, 1.25, 0.77);
  numBack.position.y = 0.5;
  pelvis.add(numBack);
  const numFront = wrapPatch(numMat, 0.268, 0.17, 0, 0.75, 0.77);
  numFront.position.y = 0.53;
  pelvis.add(numFront);

  const head = buildHead(team, false);
  pelvis.add(head);

  const legs = [];
  for (const s of [-1, 1]) {
    const thigh = limb(0.088, pantsM); // breezer leg
    const shin = limb(0.075, jersey); // sock over the shin guard
    const sock = limb(0.078, trimM);
    const sock2 = limb(0.079, pantsM);
    const knee = part(SPHERE, jersey, 0.078, 0.078, 0.082); // knee cap of the shin guard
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
    const upper = limb(0.066, jersey);
    const fore = limb(0.058, jersey);
    const elbowPad = part(SPHERE, jersey, 0.064, 0.064, 0.064);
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
  // stick: a slim shaft (scaled to length along z, 0 = top) with knob tape, a
  // graphic band and a tapered hosel; a curved, taped blade
  const side = leftShot ? 1 : -1; // blade side in local x
  const stickM = { shaft: toon(0), accent: toon(0), blade: toon(0), tape: toon(0), knob: toon(0) };
  const shaft = new THREE.Mesh(new THREE.BoxGeometry(0.03, 0.022, 1).translate(0, 0, 0.5), stickM.shaft);
  shaft.castShadow = true;
  const knob = new THREE.Mesh(new THREE.BoxGeometry(0.036, 0.028, 0.11).translate(0, 0, 0.055), stickM.knob);
  const knobEnd = new THREE.Mesh(SPHERE, stickM.knob);
  knobEnd.scale.set(0.022, 0.018, 0.01);
  const band = new THREE.Mesh(new THREE.BoxGeometry(0.032, 0.024, 0.18).translate(0, 0, 0.09), stickM.accent);
  band.position.z = 0.42;
  const hosel = new THREE.Mesh(new THREE.CylinderGeometry(0.013, 0.017, 0.16, 6).rotateX(Math.PI / 2).translate(0, 0, 0.92), stickM.blade);
  hosel.scale.set(1, 0.8, 1);
  shaft.add(knob, knobEnd, band, hosel);
  const bladeMesh = new THREE.Mesh(bladeGeometry(side, 0.011, BLADE_PROFILE), stickM.blade);
  bladeMesh.castShadow = true;
  bladeMesh.add(new THREE.Mesh(bladeGeometry(side, 0.016, TAPE_PROFILE), stickM.tape));
  root.add(shaft, bladeMesh);
  function setStick(style) {
    for (const k of Object.keys(stickM)) stickM[k].color.setHex(style[k]);
  }
  setStick(stickStyle || STICKS[0]);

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
    setStick,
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
      // blade lies on the ice with its toe away from the body; the puck sits in
      // the middle of the blade and the shaft meets the heel just inside it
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
      v.B.x -= px * 0.08;
      v.B.z -= pz * 0.08;
      v.B.y += 0.03;
      v.dir.subVectors(v.B, v.T);
      const L = v.dir.length();
      v.dir.divideScalar(L);
      shaft.position.copy(v.T);
      shaft.scale.set(1, 1, L);
      shaft.quaternion.setFromUnitVectors(_fwd, v.dir);

      // arms reach the grips
      for (const A of arms) {
        const k = A.s;
        toRoot(v.sh, k * 0.24, 0.6, 0, lean, hipH);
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
  const pants = part(lathe([[0.001, 0.2], [0.3, 0.2], [0.315, 0.06], [0.335, -0.1], [0.32, -0.2], [0.001, -0.22]]), pantsM, 1, 1, 0.82);
  pelvis.add(pants);
  // jersey over a squared-off chest protector
  const torso = part(lathe([[0.001, -0.38], [0.315, -0.38], [0.31, -0.2], [0.315, -0.02], [0.34, 0.14], [0.35, 0.25], [0.3, 0.35], [0.16, 0.4], [0.001, 0.41]]), jersey, 1, 1, 0.8);
  torso.position.set(0, 0.44, 0.03);
  pelvis.add(torso);
  const stripe = part(CYL, toon(team.trim), 0.318, 0.07, 0.258, 0);
  stripe.position.set(0, 0.18, 0.03);
  pelvis.add(stripe);
  const gcollar = part(CYL, toon(team.trim), 0.14, 0.06, 0.12, 1.1);
  gcollar.position.set(0, 0.84, 0.03);
  pelvis.add(gcollar);
  for (const s of [-1, 1]) {
    // stacked shoulder floaters
    const sh = part(SPHERE, jersey, 0.16, 0.11, 0.16);
    sh.position.set(s * 0.3, 0.68, 0.03);
    sh.rotation.z = s * -0.3;
    pelvis.add(sh);
    const sh2 = part(SPHERE, jersey, 0.13, 0.08, 0.14);
    sh2.position.set(s * 0.35, 0.58, 0.03);
    sh2.rotation.z = s * -0.45;
    pelvis.add(sh2);
    const shStripe = part(SPHERE, toon(team.trim), 0.135, 0.022, 0.145, 0);
    shStripe.position.set(s * 0.355, 0.56, 0.03);
    shStripe.rotation.z = s * -0.45;
    pelvis.add(shStripe);
  }
  const numMat = new THREE.MeshBasicMaterial({ map: numberTexture(1, hex(team.trim), hex(team.secondary)), transparent: true });
  const num = wrapPatch(numMat, 0.336, 0.34, Math.PI, 1.2, 0.81);
  num.position.set(0, 0.47, 0.03);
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
      head.position.set(0, 0.9, 0.03);
      head.scale.setScalar(0.74);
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
        toRoot(v.sh, k * 0.3, 0.6, 0.02);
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
