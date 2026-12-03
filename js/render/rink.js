import * as THREE from '../../vendor/three.module.js';
import { RINK, GOAL, DOTS, PUCK, netDepth, netPoint } from '../core/constants.js';

// ---------- geometry helpers ----------

// Points along a rounded rectangle (x,z), counter-clockwise, same count for any offset.
export function roundedRectPoints(hx, hz, r, seg = 14) {
  const pts = [];
  const corners = [
    [hx - r, hz - r, 0],
    [-(hx - r), hz - r, Math.PI / 2],
    [-(hx - r), -(hz - r), Math.PI],
    [hx - r, -(hz - r), Math.PI * 1.5],
  ];
  for (const [cx, cz, a0] of corners) {
    for (let i = 0; i <= seg; i++) {
      const a = a0 + (i / seg) * (Math.PI / 2);
      pts.push([cx + Math.cos(a) * r, cz + Math.sin(a) * r]);
    }
  }
  return pts;
}

function ringPoints(offset) {
  return roundedRectPoints(RINK.HL + offset, RINK.HW + offset, RINK.CR + offset);
}

// Builds a closed strip between two rings: ring A at (offsetA, heightA) and ring B.
// heights may be numbers or functions of (x,z).
function ringStrip(offA, yA, offB, yB, material, uvRepeat = 8) {
  const a = ringPoints(offA);
  const b = ringPoints(offB);
  const n = a.length;
  const pos = [];
  const uv = [];
  const idx = [];
  let dist = 0;
  for (let i = 0; i <= n; i++) {
    const p = a[i % n];
    const q = b[i % n];
    if (i > 0) {
      const pp = a[(i - 1) % n];
      dist += Math.hypot(p[0] - pp[0], p[1] - pp[1]);
    }
    const ha = typeof yA === 'function' ? yA(p[0], p[1]) : yA;
    const hb = typeof yB === 'function' ? yB(q[0], q[1]) : yB;
    pos.push(p[0], ha, p[1], q[0], hb, q[1]);
    uv.push(dist / uvRepeat, 0, dist / uvRepeat, 1);
  }
  for (let i = 0; i < n; i++) {
    const k = i * 2;
    idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2));
  g.setIndex(idx);
  g.computeVertexNormals();
  const m = new THREE.Mesh(g, material);
  return m;
}

// ---------- ice texture ----------

function makeIceTexture(renderer) {
  const W = 2048;
  const H = Math.round((W * RINK.HW) / RINK.HL);
  const c = document.createElement('canvas');
  c.width = W;
  c.height = H;
  const ctx = c.getContext('2d');
  const sx = W / (2 * RINK.HL);
  const px = (x) => (x + RINK.HL) * sx;
  const pz = (z) => (z + RINK.HW) * sx;
  const m = (v) => v * sx;

  // base ice with a subtle cool gradient
  const grad = ctx.createRadialGradient(W / 2, H / 2, 50, W / 2, H / 2, W * 0.6);
  grad.addColorStop(0, '#f7fbff');
  grad.addColorStop(1, '#e4eef7');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, W, H);

  // skate scratches
  ctx.strokeStyle = 'rgba(160,185,210,0.10)';
  ctx.lineWidth = 1;
  for (let i = 0; i < 1400; i++) {
    const x = Math.random() * W;
    const y = Math.random() * H;
    const a = Math.random() * Math.PI;
    const l = 10 + Math.random() * 60;
    ctx.beginPath();
    ctx.moveTo(x, y);
    ctx.quadraticCurveTo(x + Math.cos(a) * l * 0.5 + 6, y + Math.sin(a) * l * 0.5, x + Math.cos(a) * l, y + Math.sin(a) * l);
    ctx.stroke();
  }

  const RED = '#c8102e';
  const BLUE = '#0033a0';
  const line = (x, w, color) => {
    ctx.fillStyle = color;
    ctx.fillRect(px(x) - m(w) / 2, 0, m(w), H);
  };

  // center red line (dashed look) & blue lines
  line(0, 0.30, RED);
  ctx.fillStyle = 'rgba(255,255,255,0.8)';
  for (let z = -RINK.HW; z < RINK.HW; z += 1.2) ctx.fillRect(px(0) - m(0.04), pz(z), m(0.08), m(0.5));
  line(RINK.BLUE_X, 0.30, BLUE);
  line(-RINK.BLUE_X, 0.30, BLUE);
  line(RINK.GOAL_X, 0.05, RED);
  line(-RINK.GOAL_X, 0.05, RED);

  const circle = (x, z, r, color, w = 0.05, fill = null) => {
    ctx.beginPath();
    ctx.arc(px(x), pz(z), m(r), 0, Math.PI * 2);
    if (fill) {
      ctx.fillStyle = fill;
      ctx.fill();
    }
    ctx.lineWidth = m(w);
    ctx.strokeStyle = color;
    ctx.stroke();
  };
  const dot = (x, z, r, color) => {
    ctx.beginPath();
    ctx.arc(px(x), pz(z), m(r), 0, Math.PI * 2);
    ctx.fillStyle = color;
    ctx.fill();
  };

  // center circle + logo
  circle(0, 0, 4.57, BLUE, 0.05);
  ctx.save();
  ctx.translate(px(0), pz(0));
  ctx.beginPath();
  ctx.arc(0, 0, m(3.2), 0, Math.PI * 2);
  ctx.fillStyle = 'rgba(20,33,61,0.10)';
  ctx.fill();
  ctx.font = `900 ${m(1.25)}px "Arial Black", Arial, sans-serif`;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = 'rgba(20,33,61,0.55)';
  ctx.fillText('PUCK', 0, -m(0.65));
  ctx.fillStyle = 'rgba(242,107,29,0.65)';
  ctx.fillText('BROS', 0, m(0.75));
  ctx.restore();
  dot(0, 0, 0.15, BLUE);

  // end zone faceoff circles with hash marks
  for (const sx2 of [-1, 1]) {
    for (const sz of [-1, 1]) {
      const x = sx2 * DOTS.END_X;
      const z = sz * DOTS.Z;
      circle(x, z, 4.57, RED, 0.05);
      dot(x, z, 0.3, RED);
      ctx.fillStyle = RED;
      for (const hx of [-0.9, 0.9]) {
        for (const hz of [-1, 1]) {
          ctx.fillRect(px(x + hx) - m(0.03), pz(z + hz * 4.57) - (hz > 0 ? 0 : m(0.6)), m(0.06), m(0.6));
        }
      }
      // L marks around dot
      for (const ax of [-1, 1]) {
        for (const az of [-1, 1]) {
          ctx.fillRect(px(x + ax * 0.3) - (ax < 0 ? m(0.9) : 0), pz(z + az * 0.45), m(0.9), m(0.05));
        }
      }
    }
    // neutral zone dots
    dot(sx2 * DOTS.NEUTRAL_X, DOTS.Z, 0.3, RED);
    dot(sx2 * DOTS.NEUTRAL_X, -DOTS.Z, 0.3, RED);

    // goal crease
    const gx = sx2 * RINK.GOAL_X;
    ctx.beginPath();
    if (sx2 > 0) ctx.arc(px(gx), pz(0), m(1.83), Math.PI / 2, Math.PI * 1.5, false);
    else ctx.arc(px(gx), pz(0), m(1.83), -Math.PI / 2, Math.PI / 2, false);
    ctx.closePath();
    ctx.fillStyle = 'rgba(90,170,255,0.55)';
    ctx.fill();
    ctx.lineWidth = m(0.05);
    ctx.strokeStyle = RED;
    ctx.stroke();

    // goalie trapezoid behind the net
    ctx.beginPath();
    ctx.moveTo(px(gx), pz(-3.35));
    ctx.lineTo(px(sx2 * RINK.HL), pz(-4.27));
    ctx.moveTo(px(gx), pz(3.35));
    ctx.lineTo(px(sx2 * RINK.HL), pz(4.27));
    ctx.stroke();
  }

  // referee crease
  ctx.beginPath();
  ctx.arc(px(0), pz(RINK.HW), m(3.0), Math.PI, 0);
  ctx.lineWidth = m(0.05);
  ctx.strokeStyle = RED;
  ctx.stroke();

  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = renderer.capabilities.getMaxAnisotropy();
  return tex;
}

function makeAdTexture() {
  const c = document.createElement('canvas');
  c.width = 1024;
  c.height = 128;
  const ctx = c.getContext('2d');
  const ads = [
    ['#14213d', '#ffffff', 'PUCK BROS'],
    ['#ffffff', '#c8102e', 'ZAMBONI-FREE ICE CO.'],
    ['#ffd54f', '#14213d', 'BISCUIT BAKERY'],
    ['#ffffff', '#0033a0', 'COLD SNAP COLA'],
  ];
  const w = c.width / ads.length;
  ads.forEach(([bg, fg, text], i) => {
    ctx.fillStyle = bg;
    ctx.fillRect(i * w, 0, w, c.height);
    ctx.fillStyle = fg;
    ctx.font = '900 44px Arial, sans-serif';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(text, i * w + w / 2, c.height / 2 + 4, w - 20);
  });
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.wrapS = THREE.RepeatWrapping;
  return t;
}

// Knotted nylon netting: square mesh with slightly thicker knots, white on clear.
function makeNetTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 256;
  const ctx = c.getContext('2d');
  const n = 4; // cells per tile
  const step = 256 / n;
  // faint haze between the strands: from a distance a real net reads as a soft white veil
  ctx.fillStyle = 'rgba(255,255,255,0.1)';
  ctx.fillRect(0, 0, 256, 256);
  ctx.strokeStyle = 'rgba(250,250,246,1)';
  ctx.lineWidth = 7;
  ctx.lineCap = 'round';
  for (let i = 0; i <= n; i++) {
    const p = i * step;
    ctx.beginPath();
    ctx.moveTo(p, 0);
    ctx.lineTo(p, 256);
    ctx.moveTo(0, p);
    ctx.lineTo(256, p);
    ctx.stroke();
  }
  ctx.fillStyle = 'rgba(255,255,255,1)';
  for (let i = 0; i <= n; i++) {
    for (let j = 0; j <= n; j++) {
      ctx.beginPath();
      ctx.arc(i * step, j * step, 6.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  const t = new THREE.CanvasTexture(c);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.anisotropy = 8;
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}

// ---------- goal ----------

const NET_CELL = 0.06; // mesh opening (m)
const NET_TH = 56; // segments post to post round the back
const NET_V = 18; // segments from the ice to the top frame
const FIRE_RED = 0xce1620; // fire-engine red frame

function buildGoal(side) {
  const g = new THREE.Group();
  const red = new THREE.MeshPhysicalMaterial({ color: FIRE_RED, roughness: 0.32, metalness: 0.05, clearcoat: 1, clearcoatRoughness: 0.08 });
  const white = new THREE.MeshStandardMaterial({ color: 0xf4f4f0, roughness: 0.85 });
  const netTex = makeNetTexture();
  const netMat = new THREE.MeshStandardMaterial({
    map: netTex,
    color: 0xffffff,
    transparent: true,
    alphaTest: 0.04,
    depthWrite: false,
    side: THREE.DoubleSide,
    roughness: 0.95,
  });
  const tmp = new THREE.Vector3();

  // ---- frame: posts and crossbar, then the curved back frame top and bottom
  const postGeo = new THREE.CylinderGeometry(GOAL.POST_R, GOAL.POST_R, GOAL.H, 16);
  for (const z of [-GOAL.HW, GOAL.HW]) {
    const p = new THREE.Mesh(postGeo, red);
    p.position.set(0, GOAL.H / 2, z);
    p.castShadow = true;
    g.add(p);
  }
  const bar = new THREE.Mesh(new THREE.CylinderGeometry(GOAL.POST_R, GOAL.POST_R, GOAL.HW * 2 + 0.06, 16), red);
  bar.rotation.x = Math.PI / 2;
  bar.position.set(0, GOAL.H, 0);
  bar.castShadow = true;
  g.add(bar);
  const frameCurve = (v, inset = 0) => {
    const pts = [];
    for (let i = 0; i <= 40; i++) {
      netPoint(-Math.PI / 2 + (Math.PI * i) / 40, v, tmp);
      pts.push(new THREE.Vector3(tmp.x * (1 - inset), tmp.y, tmp.z * (1 - inset * 0.3)));
    }
    return new THREE.CatmullRomCurve3(pts);
  };
  const topCurve = frameCurve(1);
  topCurve.points.forEach((p) => (p.y = GOAL.H - 0.01));
  const top = new THREE.Mesh(new THREE.TubeGeometry(topCurve, 60, 0.019, 10, false), red);
  top.castShadow = true;
  g.add(top);
  const baseCurve = frameCurve(0);
  baseCurve.points.forEach((p) => (p.y = 0.03));
  g.add(new THREE.Mesh(new THREE.TubeGeometry(baseCurve, 60, 0.028, 10, false), red));
  // the back brace from the top frame down to the base
  const brace = new THREE.CatmullRomCurve3([0, 0.35, 0.7, 1].map((v) => netPoint(0, v, new THREE.Vector3())));
  brace.points[0].y = 0.03;
  brace.points[3].y = GOAL.H - 0.01;
  g.add(new THREE.Mesh(new THREE.TubeGeometry(brace, 16, 0.016, 8, false), red));

  // ---- white padded skirt round the inside of the base
  {
    const pos = [];
    const idx = [];
    const SK = 0.16;
    for (let i = 0; i <= NET_TH; i++) {
      const th = -Math.PI / 2 + (Math.PI * i) / NET_TH;
      for (const y of [0.005, SK]) {
        netPoint(th, y / GOAL.H, tmp);
        pos.push(tmp.x * 0.97 - 0.01, y, tmp.z * 0.985);
      }
    }
    for (let i = 0; i < NET_TH; i++) {
      const k = i * 2;
      idx.push(k, k + 1, k + 2, k + 1, k + 3, k + 2);
    }
    const sg = new THREE.BufferGeometry();
    sg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    sg.setIndex(idx);
    sg.computeVertexNormals();
    const skirt = new THREE.Mesh(sg, new THREE.MeshStandardMaterial({ color: 0xf6f6f2, roughness: 0.9, side: THREE.DoubleSide }));
    skirt.receiveShadow = true;
    g.add(skirt);
  }

  // ---- netting: sides and back as one sheet, posts to posts, ice to top frame
  const cols = NET_TH + 1;
  const rows = NET_V + 1;
  const rest = new Float32Array(cols * rows * 3);
  const nrm = new Float32Array(cols * rows * 3);
  const pin = new Float32Array(cols * rows);
  const uv = new Float32Array(cols * rows * 2);
  // arc length along the base for the texture, so every cell is the same size
  let arc = 0;
  const prev = new THREE.Vector3();
  for (let i = 0; i < cols; i++) {
    const th = -Math.PI / 2 + (Math.PI * i) / NET_TH;
    netPoint(th, 0.5, tmp);
    if (i > 0) arc += tmp.distanceTo(prev);
    prev.copy(tmp);
    for (let j = 0; j < rows; j++) {
      const v = j / NET_V;
      netPoint(th, v, tmp);
      const k = j * cols + i;
      rest.set([tmp.x, tmp.y, tmp.z], k * 3);
      uv[k * 2] = arc / (NET_CELL * 4);
      uv[k * 2 + 1] = tmp.y / (NET_CELL * 4);
      // pinned to the frame along the top, the base and the posts
      const edge = Math.min(1, v / 0.06) * Math.min(1, (1 - v) / 0.1) * Math.min(1, (Math.PI / 2 - Math.abs(th)) / 0.22);
      pin[k] = edge * edge * (3 - 2 * edge);
    }
  }
  const idx = [];
  for (let j = 0; j < NET_V; j++) {
    for (let i = 0; i < NET_TH; i++) {
      const a = j * cols + i;
      idx.push(a, a + 1, a + cols, a + 1, a + cols + 1, a + cols);
    }
  }
  const ng = new THREE.BufferGeometry();
  ng.setAttribute('position', new THREE.BufferAttribute(rest.slice(), 3));
  ng.setAttribute('uv', new THREE.BufferAttribute(uv, 2));
  ng.setIndex(idx);
  ng.computeVertexNormals();
  // outward normals for the bulge
  const n0 = ng.attributes.normal.array;
  for (let k = 0; k < cols * rows; k++) {
    let nx = n0[k * 3];
    let ny = n0[k * 3 + 1];
    let nz = n0[k * 3 + 2];
    if (nx * rest[k * 3] + nz * rest[k * 3 + 2] < 0) {
      nx = -nx;
      ny = -ny;
      nz = -nz;
    }
    nrm.set([nx, ny * 0.3, nz], k * 3);
  }
  const net = new THREE.Mesh(ng, netMat);
  net.renderOrder = 2;
  g.add(net);

  // ---- roof: from the crossbar back to the top frame
  {
    const pos = [];
    const ruv = [];
    const ridx = [];
    const RW = 6;
    for (let i = 0; i <= NET_TH; i++) {
      const th = -Math.PI / 2 + (Math.PI * i) / NET_TH;
      netPoint(th, 1, tmp);
      for (let j = 0; j <= RW; j++) {
        const w = j / RW;
        const x = tmp.x * w;
        pos.push(x, GOAL.H - 0.015, tmp.z);
        ruv.push(tmp.z / (NET_CELL * 4), x / (NET_CELL * 4));
      }
    }
    for (let i = 0; i < NET_TH; i++) {
      for (let j = 0; j < RW; j++) {
        const a = i * (RW + 1) + j;
        ridx.push(a, a + 1, a + RW + 1, a + 1, a + RW + 2, a + RW + 1);
      }
    }
    const rg = new THREE.BufferGeometry();
    rg.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    rg.setAttribute('uv', new THREE.Float32BufferAttribute(ruv, 2));
    rg.setIndex(ridx);
    rg.computeVertexNormals();
    const roof = new THREE.Mesh(rg, netMat);
    roof.renderOrder = 2;
    g.add(roof);
  }

  g.position.set(side * RINK.GOAL_X, 0, 0);
  if (side < 0) g.rotation.y = Math.PI;

  // ---- the mesh bellies out round the puck and wobbles back after it lets go.
  // Driven only by where the puck is drawn, so goal replays show it too.
  const st = { amp: 0, vel: 0, cy: 0.5, cz: 0 };
  const posAttr = ng.attributes.position;
  const P = posAttr.array;
  let idle = true;
  g.userData.updateNet = (puck, dt) => {
    let target = 0;
    if (puck) {
      const lx = side * puck.x - RINK.GOAL_X;
      const lz = side * puck.z;
      const ly = puck.y;
      if (lx > 0 && Math.abs(lz) < GOAL.HW + 0.05 && ly < GOAL.H + 0.05) {
        const pen = lx + PUCK.R - netDepth(lz, ly);
        if (pen > 0) {
          target = pen + 0.01;
          st.cy = ly;
          st.cz = lz;
        }
      }
    }
    if (target >= st.amp) {
      st.amp = target;
      st.vel = 0;
    } else {
      // springy nylon: settles back with a couple of shrinking wobbles
      const w = 24;
      const acc = -w * w * (st.amp - target) - 2 * 0.22 * w * st.vel;
      const h = Math.min(dt, 1 / 30);
      st.vel += acc * h;
      st.amp += st.vel * h;
      st.amp = Math.max(target, st.amp);
      if (st.amp < 0.002 && Math.abs(st.vel) < 0.02 && target === 0) {
        st.amp = 0;
        st.vel = 0;
      }
    }
    if (st.amp === 0 && idle) return;
    idle = st.amp === 0;
    const sig = 0.16 + st.amp * 0.9;
    const inv = 1 / (sig * sig);
    const cx = netDepth(st.cz, st.cy);
    for (let k = 0; k < cols * rows; k++) {
      const rx = rest[k * 3];
      const ry = rest[k * 3 + 1];
      const rz = rest[k * 3 + 2];
      let d = 0;
      if (st.amp > 0) {
        const dx = rx - cx;
        const dy = ry - st.cy;
        const dz = rz - st.cz;
        d = st.amp * Math.exp(-(dx * dx + dy * dy + dz * dz) * inv) * pin[k];
      }
      P[k * 3] = rx + nrm[k * 3] * d;
      P[k * 3 + 1] = ry + nrm[k * 3 + 1] * d;
      P[k * 3 + 2] = rz + nrm[k * 3 + 2] * d;
    }
    posAttr.needsUpdate = true;
  };
  return g;
}

// ---------- crowd & arena ----------

function buildArena(scene) {
  const tierMat = new THREE.MeshStandardMaterial({ color: 0x2b3548, roughness: 0.9, side: THREE.DoubleSide });
  const riserMat = new THREE.MeshStandardMaterial({ color: 0x8c1c2b, roughness: 0.8, side: THREE.DoubleSide });
  const rows = 12;
  const crowdPts = [];
  let prevH = RINK.GLASS_SIDE - 0.6;
  for (let i = 0; i < rows; i++) {
    const off0 = 1.4 + i * 0.95;
    const off1 = off0 + 0.95;
    const h = 1.6 + i * 0.6;
    scene.add(ringStrip(off0, prevH, off0, h, riserMat));
    scene.add(ringStrip(off0, h, off1, h, tierMat));
    prevH = h;
    const ring = ringPoints(off0 + 0.55);
    // spread seats evenly by distance
    let acc = 0;
    for (let k = 0; k < ring.length; k++) {
      const p = ring[k];
      const q = ring[(k + 1) % ring.length];
      const segLen = Math.hypot(q[0] - p[0], q[1] - p[1]);
      while (acc < segLen) {
        const t = acc / segLen;
        const x = p[0] + (q[0] - p[0]) * t;
        const z = p[1] + (q[1] - p[1]) * t;
        // leave a gap behind the benches side for the tunnel
        if (!(Math.abs(x) < 3 && z < 0 && i < 4)) crowdPts.push([x, h, z]);
        acc += 0.62;
      }
      acc -= segLen;
    }
  }

  const count = crowdPts.length;
  const bodyGeo = new THREE.CapsuleGeometry(0.2, 0.32, 3, 8);
  const headGeo = new THREE.SphereGeometry(0.14, 10, 8);
  const bodyMat = new THREE.MeshLambertMaterial();
  const headMat = new THREE.MeshLambertMaterial();
  const bodies = new THREE.InstancedMesh(bodyGeo, bodyMat, count);
  const heads = new THREE.InstancedMesh(headGeo, headMat, count);
  const shirtColors = [0xf26b1d, 0x14213d, 0x2a7de1, 0xffffff, 0xd32f2f, 0x8e24aa, 0x2e7d32, 0xffd54f, 0x212121, 0x9e9e9e];
  const skin = [0xf1c27d, 0xe0ac69, 0xc68642, 0x8d5524, 0xffdbac];
  const col = new THREE.Color();
  const m = new THREE.Matrix4();
  const phases = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const [x, y, z] = crowdPts[i];
    m.makeTranslation(x, y + 0.36, z);
    bodies.setMatrixAt(i, m);
    m.makeTranslation(x, y + 0.75, z);
    heads.setMatrixAt(i, m);
    bodies.setColorAt(i, col.setHex(shirtColors[(Math.random() * shirtColors.length) | 0]));
    heads.setColorAt(i, col.setHex(skin[(Math.random() * skin.length) | 0]));
    phases[i] = Math.random() * Math.PI * 2;
  }
  scene.add(bodies, heads);

  // outer walls + roof darkness
  const wall = new THREE.Mesh(
    new THREE.CylinderGeometry(70, 70, 40, 32, 1, true),
    new THREE.MeshBasicMaterial({ color: 0x0c1220, side: THREE.BackSide })
  );
  wall.position.y = 18;
  scene.add(wall);

  // light rigs
  const rigMat = new THREE.MeshBasicMaterial({ color: 0xfffbe6 });
  for (let x = -24; x <= 24; x += 12) {
    for (const z of [-8, 8]) {
      const l = new THREE.Mesh(new THREE.BoxGeometry(2.4, 0.2, 0.8), rigMat);
      l.position.set(x, 28, z);
      scene.add(l);
    }
  }

  return {
    bodies,
    heads,
    points: crowdPts,
    phases,
    update(time, excitement) {
      if (excitement < 0.02 && this._still) return;
      this._still = excitement < 0.02;
      for (let i = 0; i < count; i++) {
        const [x, y, z] = crowdPts[i];
        const b = Math.max(0, Math.sin(time * 9 + phases[i])) * 0.35 * excitement;
        m.makeTranslation(x, y + 0.36 + b, z);
        bodies.setMatrixAt(i, m);
        m.makeTranslation(x, y + 0.75 + b, z);
        heads.setMatrixAt(i, m);
      }
      bodies.instanceMatrix.needsUpdate = true;
      heads.instanceMatrix.needsUpdate = true;
    },
  };
}

function buildBenches(scene) {
  const mat = new THREE.MeshStandardMaterial({ color: 0x1f2a3c, roughness: 0.8 });
  const seat = new THREE.MeshStandardMaterial({ color: 0x3d4b63 });
  const zEdge = -(RINK.HW + 0.1);
  const benchZ = zEdge - 1.2;
  for (const [x0, x1] of [[-13, -4], [4, 13], [-3, -0.4], [0.4, 3]]) {
    const floor = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, 0.1, 2.2), mat);
    floor.position.set((x0 + x1) / 2, 0.05, benchZ);
    floor.receiveShadow = true;
    scene.add(floor);
    const s = new THREE.Mesh(new THREE.BoxGeometry(x1 - x0, 0.5, 0.5), seat);
    s.position.set((x0 + x1) / 2, 0.35, benchZ - 0.8);
    scene.add(s);
  }
}

// ---------- jumbotron ----------

function buildJumbotron(scene) {
  const c = document.createElement('canvas');
  c.width = 512;
  c.height = 256;
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const g = new THREE.Group();
  const body = new THREE.Mesh(new THREE.BoxGeometry(6.4, 3.6, 6.4), new THREE.MeshStandardMaterial({ color: 0x111111, metalness: 0.6, roughness: 0.4 }));
  g.add(body);
  const screenMat = new THREE.MeshBasicMaterial({ map: tex });
  for (let i = 0; i < 4; i++) {
    const s = new THREE.Mesh(new THREE.PlaneGeometry(6, 3), screenMat);
    const a = (i * Math.PI) / 2;
    s.position.set(Math.sin(a) * 3.21, 0, Math.cos(a) * 3.21);
    s.rotation.y = a;
    g.add(s);
  }
  g.position.set(0, 16, 0);
  scene.add(g);
  const ctx = c.getContext('2d');
  let last = '';
  return {
    group: g,
    draw(info) {
      const key = JSON.stringify(info);
      if (key === last) return;
      last = key;
      ctx.fillStyle = '#05070d';
      ctx.fillRect(0, 0, 512, 256);
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.font = '900 40px Arial';
      ctx.fillStyle = info.homeColor;
      ctx.fillText(info.home, 110, 50);
      ctx.fillStyle = info.awayColor;
      ctx.fillText(info.away, 402, 50);
      ctx.fillStyle = '#ffd54f';
      ctx.font = '900 110px "Courier New", monospace';
      ctx.fillText(String(info.hs), 110, 150);
      ctx.fillText(String(info.as), 402, 150);
      ctx.fillStyle = '#ff5252';
      ctx.font = '900 64px "Courier New", monospace';
      ctx.fillText(info.clock, 256, 120);
      ctx.fillStyle = '#ffffff';
      ctx.font = '700 34px Arial';
      ctx.fillText(info.period, 256, 190);
      if (info.flash) {
        ctx.fillStyle = info.flashColor || '#ffd54f';
        ctx.font = '900 36px Arial';
        ctx.fillText(info.flash, 256, 235);
      }
      tex.needsUpdate = true;
    },
  };
}

// ---------- main builder ----------

export function buildRink(scene, renderer) {
  // ice
  const shape = new THREE.Shape();
  const pts = roundedRectPoints(RINK.HL, RINK.HW, RINK.CR, 20);
  shape.moveTo(pts[0][0], -pts[0][1]);
  for (const p of pts) shape.lineTo(p[0], -p[1]);
  const iceGeo = new THREE.ShapeGeometry(shape);
  const uvAttr = iceGeo.attributes.uv;
  const posAttr = iceGeo.attributes.position;
  for (let i = 0; i < uvAttr.count; i++) {
    uvAttr.setXY(i, (posAttr.getX(i) + RINK.HL) / (2 * RINK.HL), (posAttr.getY(i) + RINK.HW) / (2 * RINK.HW));
  }
  const ice = new THREE.Mesh(
    iceGeo,
    new THREE.MeshStandardMaterial({ map: makeIceTexture(renderer), roughness: 0.12, metalness: 0.05 })
  );
  ice.rotation.x = -Math.PI / 2;
  ice.receiveShadow = true;
  scene.add(ice);

  // floor under arena
  const floor = new THREE.Mesh(new THREE.CircleGeometry(80, 32), new THREE.MeshStandardMaterial({ color: 0x1a1f2b }));
  floor.rotation.x = -Math.PI / 2;
  floor.position.y = -0.02;
  scene.add(floor);

  // boards
  const kickMat = new THREE.MeshStandardMaterial({ color: 0xf2c200, roughness: 0.6, side: THREE.DoubleSide });
  const adTex = makeAdTexture();
  const boardMat = new THREE.MeshStandardMaterial({ map: adTex, roughness: 0.5, side: THREE.DoubleSide });
  const capMat = new THREE.MeshStandardMaterial({ color: 0x1565c0, roughness: 0.4, side: THREE.DoubleSide });
  const kick = ringStrip(0, 0, 0, 0.22, kickMat);
  const boards = ringStrip(0, 0.22, 0, RINK.BOARD_H, boardMat, 14);
  const cap = ringStrip(0, RINK.BOARD_H, 0.22, RINK.BOARD_H, capMat);
  const outer = ringStrip(0.22, RINK.BOARD_H, 0.22, 0, new THREE.MeshStandardMaterial({ color: 0x222831, side: THREE.DoubleSide }));
  boards.receiveShadow = kick.receiveShadow = true;
  scene.add(kick, boards, cap, outer);

  // glass
  const glassH = (x) => (Math.abs(x) > RINK.HL - RINK.CR ? RINK.GLASS_END : RINK.GLASS_SIDE);
  const glassMat = new THREE.MeshPhysicalMaterial({
    color: 0xdff3ff,
    transparent: true,
    opacity: 0.12,
    roughness: 0.05,
    metalness: 0,
    side: THREE.DoubleSide,
    depthWrite: false,
  });
  scene.add(ringStrip(0.1, RINK.BOARD_H, 0.1, glassH, glassMat));
  const edgeMat = new THREE.MeshBasicMaterial({ color: 0xbfd9ea, transparent: true, opacity: 0.5, side: THREE.DoubleSide });
  scene.add(ringStrip(0.1, (x, z) => glassH(x) - 0.04, 0.1, glassH, edgeMat));

  // goals
  const goals = [buildGoal(1), buildGoal(-1)];
  goals.forEach((g) => scene.add(g));

  buildBenches(scene);
  const crowd = buildArena(scene);
  const jumbo = buildJumbotron(scene);

  // lighting
  scene.add(new THREE.HemisphereLight(0xeaf4ff, 0x445566, 1.1));
  const sun = new THREE.DirectionalLight(0xffffff, 1.6);
  sun.position.set(8, 30, 12);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  const sc = sun.shadow.camera;
  sc.left = -34;
  sc.right = 34;
  sc.top = 18;
  sc.bottom = -18;
  sc.near = 1;
  sc.far = 80;
  sun.shadow.bias = -0.0005;
  sun.shadow.normalBias = 0.02;
  scene.add(sun);
  scene.add(sun.target);
  const fill = new THREE.DirectionalLight(0xcfe3ff, 0.5);
  fill.position.set(-10, 20, -15);
  scene.add(fill);

  const updateNets = (puck, dt) => goals.forEach((g) => g.userData.updateNet(puck, dt));
  return { crowd, jumbo, jumboGroup: jumbo.group, updateNets };
}
