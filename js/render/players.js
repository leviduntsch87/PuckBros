import * as THREE from '../../vendor/three.module.js';
import { GLTFLoader } from '../../vendor/addons/GLTFLoader.js';
import { clone as cloneSkinned } from '../../vendor/addons/SkeletonUtils.js';
import { STICKS } from '../core/gear.js';

// Loads the Blender-built player models (assets/models/*.glb) and makes per-player
// copies dressed in a team's colours.
//
// Kit meshes carry a colour *slot* per face in their UVs (u = slot + 0.5); the slot
// list must match SLOTS in tools/blender/build_players.py. A team palette turns slots
// into vertex colours, so one model works for every team.

export const SLOT = { P: 0, S: 1, T: 2, BLACK: 3, WHITE: 4, PALM: 5, GREY: 6, DARK: 7, SHAFT: 8, ACCENT: 9, BLADE: 10, TAPE: 11, KNOB: 12, EYEW: 13, IRIS: 14, PAD: 15, CAGE: 16 };
const NSLOT = 17;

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
  g.setIndex(geo.index);
  for (const gr of geo.groups) g.addGroup(gr.start, gr.count, gr.materialIndex);
  g.boundingBox = geo.boundingBox;
  g.boundingSphere = geo.boundingSphere;
  geoCache.set(k, g);
  return g;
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
    Cloth: cachedMat('cloth', () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.86, metalness: 0 })),
    Gloss: cachedMat('gloss', () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.34, metalness: 0.05 })),
    Skin: cachedMat('skin', () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.62 })),
    Eye: cachedMat('eye', () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.18 })),
    Hair: cachedMat('hair' + hair, () => new THREE.MeshStandardMaterial({ color: hair, roughness: 0.92 })),
    Steel: cachedMat('steel', () => new THREE.MeshStandardMaterial({ color: 0xc9d0d8, roughness: 0.25, metalness: 0.55 })),
    Visor: cachedMat('visor', () => new THREE.MeshStandardMaterial({ color: 0xeef6ff, roughness: 0.05, metalness: 0.0, transparent: true, opacity: 0.12, depthWrite: false })),
    Stick: cachedMat('stick', () => new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.4 })),
    Crest: cachedMat('crest' + teamKey, () => new THREE.MeshStandardMaterial({ map: crestTexture(team), transparent: true, alphaTest: 0.3, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2 })),
    Number: cachedMat(`num${opts.number}|${teamKey}`, () => {
      const dark = luminance(team.primary) > 0.5;
      const fill = dark ? team.secondary : team.trim;
      const outline = dark ? team.trim : team.secondary;
      return new THREE.MeshStandardMaterial({ map: numberTexture(opts.number ?? 1, fill, outline === fill ? team.primary : outline), transparent: true, alphaTest: 0.3, roughness: 0.8, polygonOffset: true, polygonOffsetFactor: -2 });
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
