import * as THREE from '../../vendor/three.module.js';
import { GLTFLoader } from '../../vendor/addons/GLTFLoader.js';
import { clone as cloneSkinned } from '../../vendor/addons/SkeletonUtils.js';
import { STICKS } from '../core/gear.js';

// Loads the Blender-built player models (assets/models/*.glb) and makes per-player
// copies dressed in a team's colours.
//
// Kit meshes carry a colour *slot* per face in their UVs (u = slot + 0.5); the slot
// list must match SLOTS in tools/blender/build_players.py. A team palette turns slots
// into vertex colours, so one model works for every team. The UV's v carries the
// surface kind (KIND below), which picks the fabric / leather / carbon detail the
// material shader adds on top.

export const SLOT = { P: 0, S: 1, T: 2, BLACK: 3, WHITE: 4, PALM: 5, GREY: 6, DARK: 7, SHAFT: 8, ACCENT: 9, BLADE: 10, TAPE: 11, KNOB: 12, EYEW: 13, IRIS: 14, PAD: 15, CAGE: 16, GLOVEPALM: 17 };
const NSLOT = 18;
// Surface kinds (KIND in build_players.py). glTF stores v flipped: v = 0.5 - kind.
export const KIND = { JERSEY: 0, BREEZER: 1, SOCK: 2, GLOVE: 3, BOOT: 4, HARD: 5, PAD: 6, STICK: 7, PLAIN: 8 };
const NKIND = 9;

const SKIN = [0xe0a878, 0xd09060, 0xb87a4c, 0x8a5636, 0xe8b590, 0xc98d64];
const HAIR = [0x2b1d14, 0x4a3121, 0x7a5230, 0xb08850, 0x161616, 0x5b3a1e];
const IRIS = [0x3b2a1e, 0x2f4f6f, 0x4a5d3a, 0x2a2a2a];

let assets = null;
let loading = null;

export function loadPlayerModels(base = 'assets/models/') {
  if (loading) return loading;
  const loader = new GLTFLoader();
  const get = (f) => new Promise((res, rej) => loader.load(base + f, res, undefined, rej));
  loading = Promise.all([get('skater.glb'), get('goalie.glb')]).then(([skater, goalie]) => {
    assets = { skater, goalie };
    return assets;
  });
  return loading;
}
export const playerModelsReady = () => !!assets;

// ------------------------------------------------------------------ colours

const hashInt = (n) => {
  const h = Math.imul(n | 0, 2654435761) >>> 0;
  return (h ^ (h >>> 15)) >>> 0;
};

function paletteFor(team, extra = {}) {
  const pal = new Array(NSLOT).fill(0x888888);
  pal[SLOT.P] = team.primary;
  pal[SLOT.S] = team.secondary;
  pal[SLOT.T] = team.trim;
  pal[SLOT.BLACK] = 0x141417;
  pal[SLOT.WHITE] = 0xf0f0ee;
  pal[SLOT.PALM] = 0x8b7b68;
  pal[SLOT.GREY] = 0x5d6168;
  pal[SLOT.DARK] = 0x1c1d22;
  pal[SLOT.EYEW] = 0xeeeae4;
  pal[SLOT.IRIS] = 0x3b2a1e;
  pal[SLOT.PAD] = 0xf6f6f4;
  pal[SLOT.CAGE] = 0xd5d9de;
  pal[SLOT.GLOVEPALM] = 0x2e2c2a;
  const st = extra.stick || STICKS[0];
  pal[SLOT.SHAFT] = st.shaft;
  pal[SLOT.ACCENT] = st.accent;
  pal[SLOT.BLADE] = st.blade;
  pal[SLOT.TAPE] = st.tape;
  pal[SLOT.KNOB] = st.knob;
  Object.assign(pal, extra.slots || {});
  return pal.map((h) => new THREE.Color(h));
}

// A geometry sharing every buffer with `geo` plus a colour attribute from the palette.
const geoCache = new Map();
function paintedGeometry(geo, pal, key) {
  const k = geo.uuid + '|' + key;
  let g = geoCache.get(k);
  if (g) return g;
  const uv = geo.attributes.uv;
  const n = geo.attributes.position.count;
  const col = new Float32Array(n * 3);
  for (let i = 0; i < n; i++) {
    const s = uv ? Math.min(NSLOT - 1, Math.max(0, Math.floor(uv.getX(i)))) : 0;
    const c = pal[s];
    col[i * 3] = c.r;
    col[i * 3 + 1] = c.g;
    col[i * 3 + 2] = c.b;
  }
  g = new THREE.BufferGeometry();
  for (const name of Object.keys(geo.attributes)) if (name !== 'uv') g.setAttribute(name, geo.attributes[name]);
  g.setAttribute('color', new THREE.BufferAttribute(col, 3));
  g.setAttribute('kind', kindAttribute(geo));
  g.setIndex(geo.index);
  for (const gr of geo.groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
  g.boundingBox = geo.boundingBox;
  g.boundingSphere = geo.boundingSphere;
  geoCache.set(k, g);
  return g;
}

// Per-vertex surface kind, shared by every team's copy of a geometry.
const kindCache = new Map();
function kindAttribute(geo) {
  let a = kindCache.get(geo.uuid);
  if (a) return a;
  const uv = geo.attributes.uv;
  const n = geo.attributes.position.count;
  const k = new Float32Array(n).fill(KIND.PLAIN);
  if (uv) for (let i = 0; i < n; i++) k[i] = Math.min(NKIND - 1, Math.max(0, Math.round(0.5 - uv.getY(i))));
  a = new THREE.BufferAttribute(k, 1);
  kindCache.set(geo.uuid, a);
  return a;
}

// ------------------------------------------------------------------ surface detail
//
// One tiling 256x256 height texture, a pattern per channel:
//   R  athletic mesh (the dimpled jersey fabric)
//   G  twill weave (breezer shell nylon, carbon on the stick)
//   B  pebble grain (glove and skate leather, pads, textured plastic)
//   A  knit ribs (socks)
// The material shader samples it triplanar on the bind-pose surface (so the pattern
// moves with the body) and turns it into bump and cavity shading, plus broad fabric
// folds from 3D noise so the kit still reads as cloth at broadcast distance.

let detailTex = null;
function detailTexture() {
  if (detailTex) return detailTex;
  const N = 256;
  const d = new Uint8Array(N * N * 4);
  // seeded random so the texture is the same on every machine
  let seed = 1234567;
  const rnd = () => ((seed = (Math.imul(seed, 1103515245) + 12345) >>> 0) / 4294967296);
  // pebble grain: tileable Worley noise on a 16x16 cell grid
  const C = 16;
  const pts = [];
  for (let i = 0; i < C * C; i++) pts.push([rnd(), rnd(), 0.7 + 0.3 * rnd()]);
  const sm = (a, b, x) => {
    const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
    return t * t * (3 - 2 * t);
  };
  for (let y = 0; y < N; y++) {
    for (let x = 0; x < N; x++) {
      const o = (y * N + x) * 4;
      // R: offset rows of small holes in a knitted mesh
      const hc = 16;
      const fy = (y / N) * hc;
      const row = Math.floor(fy);
      const fx = (x / N) * hc + (row % 2) * 0.5;
      const dx = fx - Math.floor(fx) - 0.5;
      const dy = fy - row - 0.5;
      const r = Math.hypot(dx * 1.15, dy);
      const knit = 0.5 + 0.5 * Math.sin(((x + 0.5) / N) * Math.PI * 2 * 64);
      d[o] = 255 * (sm(0.2, 0.34, r) * (0.88 + 0.12 * knit));
      // G: 2/2 twill, diagonal ribs broken into over/under floats
      const tw = (x + y) % 8;
      const float_ = (Math.floor(x / 4) + Math.floor(y / 4)) % 2;
      d[o + 1] = 255 * (0.35 + 0.65 * Math.sin((tw / 8) * Math.PI) * (float_ ? 1 : 0.8));
      // B: pebble grain
      const cx = (x / N) * C;
      const cy = (y / N) * C;
      const ix = Math.floor(cx);
      const iy = Math.floor(cy);
      let f1 = 9;
      let f2 = 9;
      for (let j = -1; j <= 1; j++) {
        for (let i = -1; i <= 1; i++) {
          const gx = (ix + i + C) % C;
          const gy = (iy + j + C) % C;
          const pt = pts[gy * C + gx];
          const dd = Math.hypot(ix + i + pt[0] - cx, iy + j + pt[1] - cy);
          if (dd < f1) {
            f2 = f1;
            f1 = dd;
          } else if (dd < f2) f2 = dd;
        }
      }
      d[o + 2] = 255 * Math.min(1, sm(0.0, 0.22, f2 - f1) * 0.85 + 0.15 * (1 - f1));
      // A: knit ribs (vary across x, run along y) with stitch bumps down each rib
      const rib = Math.abs(Math.sin(((x + 0.5) / N) * Math.PI * 32));
      const stitch = 0.85 + 0.15 * Math.abs(Math.sin(((y + 0.5) / N) * Math.PI * 64));
      d[o + 3] = 255 * Math.pow(rib, 0.7) * stitch;
    }
  }
  const t = new THREE.DataTexture(d, N, N, THREE.RGBAFormat);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.needsUpdate = true;
  detailTex = t;
  return t;
}

// Per kind: channel mask, and [tile size (m), bump height (m), cavity shade, fold].
const KIND_CHAN = [
  [1, 0, 0, 0], // jersey: mesh
  [0, 1, 0, 0], // breezer: twill
  [0, 0, 0, 1], // sock: ribs
  [0, 0, 1, 0], // glove: grain
  [0, 0, 1, 0], // boot: grain
  [0, 0, 1, 0], // hard plastic: fine matte grain
  [0, 0, 1, 0], // goalie pads: grain
  [0, 1, 0, 0], // stick: carbon weave
  [0, 0, 0, 0], // plain
].map((v) => new THREE.Vector4(...v));
const KIND_PARAM = [
  [0.055, 0.0007, 0.16, 1.0],
  [0.03, 0.00035, 0.08, 0.75],
  [0.07, 0.0008, 0.14, 0.55],
  [0.05, 0.0005, 0.1, 0.35],
  [0.04, 0.0003, 0.07, 0.0],
  [0.1, 0.00008, 0.02, 0.0],
  [0.08, 0.0004, 0.06, 0.3],
  [0.022, 0.00012, 0.1, 0.0],
  [1, 0, 0, 0],
].map((v) => new THREE.Vector4(...v));

const DETAIL_VERT_PARS = /* glsl */ `
attribute float kind;
varying vec3 vBindPos;
varying vec3 vBindNrm;
varying float vKind;
`;
const DETAIL_FRAG_PARS = /* glsl */ `
uniform sampler2D uDetail;
uniform vec4 uKindChan[${NKIND}];
uniform vec4 uKindParam[${NKIND}];
varying vec3 vBindPos;
varying vec3 vBindNrm;
varying float vKind;
float dHash(vec3 p) {
  p = fract(p * 0.3183099 + 0.1);
  p *= 17.0;
  return fract(p.x * p.y * p.z * (p.x + p.y + p.z));
}
float dNoise(vec3 x) {
  vec3 i = floor(x);
  vec3 f = fract(x);
  f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(dHash(i), dHash(i + vec3(1, 0, 0)), f.x), mix(dHash(i + vec3(0, 1, 0)), dHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(dHash(i + vec3(0, 0, 1)), dHash(i + vec3(1, 0, 1)), f.x), mix(dHash(i + vec3(0, 1, 1)), dHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
vec3 detailPerturb(vec3 surfPos, vec3 surfNorm, vec2 dHdxy, float faceDir) {
  vec3 sx = dFdx(surfPos);
  vec3 sy = dFdy(surfPos);
  vec3 r1 = cross(sy, surfNorm);
  vec3 r2 = cross(surfNorm, sx);
  float det = dot(sx, r1) * faceDir;
  vec3 grad = sign(det) * (dHdxy.x * r1 + dHdxy.y * r2);
  return normalize(abs(det) * surfNorm - grad);
}
`;
const DETAIL_COLOR = /* glsl */ `
  int dk = int(clamp(floor(vKind + 0.5), 0.0, ${NKIND - 1}.0));
  vec4 dChan = uKindChan[dk];
  vec4 dPar = uKindParam[dk];
  vec3 dW = pow(abs(normalize(vBindNrm)), vec3(4.0));
  dW /= (dW.x + dW.y + dW.z + 1e-5);
  vec3 dP = vBindPos / dPar.x;
  vec4 dT = texture2D(uDetail, dP.zy) * dW.x + texture2D(uDetail, dP.xz) * dW.y + texture2D(uDetail, dP.xy) * dW.z;
  float dh = dot(dT, dChan);
  float dUse = dot(dChan, vec4(1.0));
  // broad folds and wear: two octaves of noise on a ~12 cm scale
  float dFold = (dNoise(vBindPos * 8.0) * 0.65 + dNoise(vBindPos * 21.0 + 3.7) * 0.35 - 0.5) * dPar.w;
  diffuseColor.rgb *= (1.0 - dPar.z * (1.0 - dh) * dUse) * (1.0 + dFold * 0.22);
  // the weave is finer than a pixel at playing distance: there its bump only aliases into
  // a crawling shimmer as the cloth moves, so fade it out by the pixel's footprint
  // (bind-pose metres per pixel) against the pattern's ~1/16-tile period
  float dFoot = length(fwidth(vBindPos));
  float dAA = 1.0 - smoothstep(0.15, 0.6, dFoot / (dPar.x / 16.0));
  float dHeight = (dh - 0.5) * dPar.y * dUse * dAA + dFold * 0.004;
`;
const DETAIL_NORMAL = /* glsl */ `
  normal = detailPerturb(-vViewPosition, normal, vec2(dFdx(dHeight), dFdy(dHeight)), faceDirection);
`;

// Add the surface detail to a vertex-coloured kit material.
function withDetail(mat, key) {
  mat.onBeforeCompile = (shader) => {
    shader.uniforms.uDetail = { value: detailTexture() };
    shader.uniforms.uKindChan = { value: KIND_CHAN };
    shader.uniforms.uKindParam = { value: KIND_PARAM };
    shader.vertexShader = DETAIL_VERT_PARS + shader.vertexShader.replace(
      '#include <begin_vertex>',
      '#include <begin_vertex>\n  vBindPos = position;\n  vBindNrm = normal;\n  vKind = kind;'
    );
    shader.fragmentShader = DETAIL_FRAG_PARS + shader.fragmentShader
      .replace('#include <color_fragment>', '#include <color_fragment>\n' + DETAIL_COLOR)
      .replace('#include <normal_fragment_maps>', '#include <normal_fragment_maps>\n' + DETAIL_NORMAL);
  };
  mat.customProgramCacheKey = () => 'kit-detail-' + key;
  return mat;
}

// ------------------------------------------------------------------ armpit tuck
//
// The jersey is one surface: sleeves skinned to the arm, the torso to the spine.
// When an arm comes in against the body (stick held at the hip, arm across the chest)
// the sleeve passes through the torso, and where the two surfaces nearly touch they
// fight for the same pixels and the cloth seems to shimmer and fold through itself.
// After skinning, the vertex shader tucks any cloth the arm has moved toward (closer
// than in the bind pose) inside the sleeve, so the sleeve always lies cleanly on top.

function armRig(kind) {
  let mesh = null;
  assets[kind].scene.traverse((o) => {
    if (o.isSkinnedMesh && !mesh) mesh = o;
  });
  const bones = mesh.skeleton.bones;
  const idx = (n) => bones.findIndex((b) => b.name === n);
  const m = new THREE.Matrix4();
  const pos = (n) => new THREE.Vector3().setFromMatrixPosition(m.copy(mesh.skeleton.boneInverses[idx(n)]).invert());
  const v = (p) => `vec3(${p.x.toFixed(4)}, ${p.y.toFixed(4)}, ${p.z.toFixed(4)})`;
  const side = (n) => ({ u: idx('upperarm_' + n), f: idx('forearm_' + n), h: idx('hand_' + n), s: v(pos('upperarm_' + n)), e: v(pos('forearm_' + n)), w: v(pos('hand_' + n)) });
  return { L: side('L'), R: side('R'), sleeve: kind === 'goalie' ? 1.12 : 1.0 };
}

function tuckPars(r) {
  const arm = (n) => `
  {
    // cloth riding rigidly on this arm keeps its bind distance and isn't touched; the
    // glove (on the hand bone) is left alone
    float wH = boneWeight(${r[n].h}.0);
    P = mix(tuckArm(P, PB, ${r[n].u}.0, ${r[n].f}.0, ${r[n].s}, ${r[n].e}, ${r[n].w}), P, smoothstep(0.0, 0.3, wH));
  }`;
  return /* glsl */ `
float boneWeight(float i) {
  return dot(step(abs(skinIndex - vec4(i)), vec4(0.5)), skinWeight);
}
vec3 segPt(vec3 p, vec3 a, vec3 b, out float t) {
  vec3 ab = b - a;
  t = clamp(dot(p - a, ab) / dot(ab, ab), 0.0, 1.0);
  return a + ab * t;
}
vec3 bonePt(const in float i, vec3 pB) {
  return (bindMatrixInverse * getBoneMatrix(i) * bindMatrix * vec4(pB, 1.0)).xyz;
}
// Tuck P toward one bone segment (current a-b, bind aB-bB, sleeve radius r0..r1):
// returns the displacement, scaled by how much closer than in the bind pose it is.
vec3 tuckSeg(vec3 P, vec3 PB, vec3 a, vec3 b, vec3 aB, vec3 bB, float r0, float r1) {
  float t, tB;
  vec3 q = segPt(P, a, b, t);
  float r = mix(r0, r1, t);
  float d = length(P - q);
  float D1 = r + 0.04;
  if (d >= D1 || d < 1e-4) return vec3(0.0);
  float gB = length(PB - segPt(PB, aB, bB, tB)) - mix(r0, r1, tB);
  float k = smoothstep(0.0, 0.03, gB - (d - r));
  // pull it in: the sleeve surface (d = r) maps 1.5 cm inside the sleeve
  float dn = max(D1 - (D1 - d) * 1.375, d * 0.4);
  return (P - q) * ((mix(d, dn, k) - d) / d);
}
// P: skinned vertex, PB: bind-pose vertex; one arm's shoulder/elbow/wrist at bind.
// Each segment is judged on its own, so the inside of the elbow tucks under the
// forearm sleeve as well as the torso under the upper arm.
vec3 tuckArm(vec3 P, vec3 PB, const in float iU, const in float iF, vec3 sB, vec3 eB, vec3 wB) {
  const float K = ${r.sleeve.toFixed(3)};
  vec3 s = bonePt(iU, sB);
  vec3 e = bonePt(iF, eB);
  vec3 w = bonePt(iF, wB);
  // sleeve radius, fuller round the elbow pad
  vec3 m1 = tuckSeg(P, PB, s, e, sB, eB, 0.095 * K, 0.088 * K);
  vec3 m2 = tuckSeg(P, PB, e, w, eB, wB, 0.088 * K, 0.064 * K);
  return P + (dot(m1, m1) > dot(m2, m2) ? m1 : m2);
}
vec3 armTuck(vec3 P, vec3 PB) {${arm('L')}${arm('R')}
  return P;
}
`;
}

// Add the armpit tuck to a skinned material (after any other shader edits).
function withTuck(mat, kind) {
  const r = armRig(kind);
  const prev = mat.onBeforeCompile;
  const prevKey = mat.customProgramCacheKey;
  mat.onBeforeCompile = (shader, renderer) => {
    if (prev) prev.call(mat, shader, renderer);
    shader.vertexShader = shader.vertexShader
      .replace('void main() {', '#ifdef USE_SKINNING\n' + tuckPars(r) + '#endif\nvoid main() {')
      .replace('#include <skinning_vertex>', '#include <skinning_vertex>\n#ifdef USE_SKINNING\n  transformed = armTuck(transformed, (bindMatrix * vec4(position, 1.0)).xyz);\n#endif');
  };
  const base = prevKey ? prevKey.call(mat) : '';
  mat.customProgramCacheKey = () => base + '|tuck-' + kind;
  return mat;
}

const hex = (n) => '#' + n.toString(16).padStart(6, '0');
function luminance(n) {
  const c = new THREE.Color(n);
  return 0.3 * c.r + 0.59 * c.g + 0.11 * c.b;
}

const texCache = new Map();
function numberTexture(num, fill, outline) {
  const k = `n${num}|${fill}|${outline}`;
  if (texCache.has(k)) return texCache.get(k);
  const cv = document.createElement('canvas');
  cv.width = 256;
  cv.height = 200;
  const ctx = cv.getContext('2d');
  ctx.font = '900 168px "Arial Black", Impact, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.lineJoin = 'round';
  ctx.lineWidth = 18;
  ctx.strokeStyle = hex(outline);
  ctx.strokeText(String(num), 128, 108);
  ctx.fillStyle = hex(fill);
  ctx.fillText(String(num), 128, 108);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = false; // glTF UVs
  t.anisotropy = 4;
  texCache.set(k, t);
  return t;
}

function crestTexture(team) {
  const k = `c${team.short}|${team.primary}|${team.secondary}|${team.trim}`;
  if (texCache.has(k)) return texCache.get(k);
  const cv = document.createElement('canvas');
  cv.width = cv.height = 256;
  const ctx = cv.getContext('2d');
  ctx.beginPath();
  ctx.arc(128, 128, 120, 0, Math.PI * 2);
  ctx.fillStyle = hex(team.trim);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(128, 128, 106, 0, Math.PI * 2);
  ctx.fillStyle = hex(team.secondary);
  ctx.fill();
  ctx.beginPath();
  ctx.arc(128, 128, 92, 0, Math.PI * 2);
  ctx.lineWidth = 6;
  ctx.strokeStyle = hex(team.primary);
  ctx.stroke();
  ctx.font = '900 70px "Arial Black", Impact, sans-serif';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = hex(luminance(team.secondary) > 0.55 ? team.trim === 0xffffff ? team.primary : team.trim : team.trim);
  ctx.fillText(team.short, 128, 134);
  const t = new THREE.CanvasTexture(cv);
  t.colorSpace = THREE.SRGBColorSpace;
  t.flipY = false; // glTF UVs
  t.anisotropy = 4;
  texCache.set(k, t);
  return t;
}

const matCache = new Map();
function cachedMat(key, make) {
  let m = matCache.get(key);
  if (!m) {
    m = make();
    matCache.set(key, m);
  }
  return m;
}

// ------------------------------------------------------------------ instancing

// opts: { number, stick (STICKS style), seed }
export function instantiate(kind, team, opts = {}) {
  if (!assets) throw new Error('player models not loaded');
  const src = assets[kind];
  const scene = cloneSkinned(src.scene);
  const seed = hashInt((opts.number || 1) * 31 + (team.short || '').charCodeAt(0));
  const skin = new THREE.Color(SKIN[seed % SKIN.length]);
  const hair = HAIR[(seed >>> 4) % HAIR.length];
  const iris = IRIS[(seed >>> 8) % IRIS.length];
  const teamKey = `${team.primary}|${team.secondary}|${team.trim}`;
  const kitPal = paletteFor(team, { slots: { [SLOT.IRIS]: iris } });
  const lips = skin.clone().multiplyScalar(0.82).lerp(new THREE.Color(0xb05a50), 0.25);
  const skinPal = kitPal.slice();
  skinPal[SLOT.P] = skin;
  skinPal[SLOT.GREY] = lips;

  const mats = {
    Cloth: cachedMat('cloth' + kind, () => withTuck(withDetail(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0 }), 'cloth'), kind)),
    Gloss: cachedMat('gloss', () => withDetail(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.34, metalness: 0.05 }), 'gloss')),
    Skin: cachedMat('skin', () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62 })),
    Eye: cachedMat('eye', () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.18 })),
    Hair: cachedMat('hair' + hair, () => new THREE.MeshStandardMaterial({ color: hair, roughness: 0.92 })),
    Steel: cachedMat('steel', () => new THREE.MeshStandardMaterial({ color: 0xc9d0d8, roughness: 0.25, metalness: 0.55 })),
    Visor: cachedMat('visor', () => new THREE.MeshStandardMaterial({ color: 0xeef6ff, roughness: 0.05, metalness: 0.0, transparent: true, opacity: 0.12, depthWrite: false })),
    Stick: cachedMat('stick', () => withDetail(new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4 }), 'stick')),
    Crest: cachedMat('crest' + kind + teamKey, () => withTuck(new THREE.MeshStandardMaterial({ map: crestTexture(team), transparent: true, alphaTest: 0.3, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2 }), kind)),
    Number: cachedMat(`num${kind}${opts.number}|${teamKey}`, () => {
      const dark = luminance(team.primary) > 0.5;
      const fill = dark ? team.secondary : team.trim;
      const outline = dark ? team.trim : team.secondary;
      return withTuck(new THREE.MeshStandardMaterial({ map: numberTexture(opts.number ?? 1, fill, outline === fill ? team.primary : outline), transparent: true, alphaTest: 0.3, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2 }), kind);
    }),
  };

  const meshes = [];
  let armature = null;
  let stick = null;
  scene.traverse((o) => {
    if (o.isBone && !armature) armature = o.parent;
    if (!o.isMesh) return;
    const name = o.material.name;
    if (name === 'Stick') stick = o;
    if (name === 'Cloth' || name === 'Gloss' || name === 'Eye') o.geometry = paintedGeometry(o.geometry, kitPal, teamKey + '|' + iris);
    if (name === 'Skin') o.geometry = paintedGeometry(o.geometry, skinPal, skin.getHexString() + teamKey);
    if (mats[name]) o.material = mats[name];
    // shadows from the same tucked cloth the camera sees
    if (name === 'Cloth') o.customDepthMaterial = cachedMat('clothDepth' + kind, () => withTuck(new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking }), kind));
    o.castShadow = name !== 'Visor' && name !== 'Eye' && name !== 'Number' && name !== 'Crest';
    o.receiveShadow = name === 'Cloth' || name === 'Skin';
    o.frustumCulled = false; // skinned bounds are the bind pose; the rig moves far from it
    meshes.push(o);
  });

  const stickGeo = stick ? stick.geometry : null;
  function setStick(style) {
    if (!stick) return;
    const pal = paletteFor(team, { stick: style });
    stick.geometry = paintedGeometry(stickGeo, pal, 'stick|' + style.id);
  }
  setStick(opts.stick || STICKS[0]);

  const mixer = new THREE.AnimationMixer(scene);
  const actions = {};
  for (const clip of src.animations) {
    const a = mixer.clipAction(clip);
    a.play();
    a.weight = 0;
    a.paused = true;
    actions[clip.name] = a;
  }
  return { scene, armature, stick, meshes, mixer, actions, setStick };
}
