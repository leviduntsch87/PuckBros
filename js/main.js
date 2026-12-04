import './core/migrate.js'; // must run first: brings saved data over from the old web address
import * as THREE from '../vendor/three.module.js';
import { RINK, GOAL, TEAMS, clamp } from './core/constants.js';
import { buildRink, roundedRectPoints } from './render/rink.js';
import { Game } from './game/game.js';
import { Input } from './core/input.js';
import { ACTIONS, keysFor, keyLabel, keyName, setBind, clearBind, resetBinds, allBinds, onBindsChange } from './core/keys.js';
import { Audio } from './core/audio.js';
import { Party, Directory, detectLan, lanInfo, warmUp } from './net/net.js';
import * as profile from './core/profile.js';
import * as social from './core/social.js';
import { syncEnabled, syncStatus, onSyncStatus } from './core/sync.js';
import { STICKS, stickById } from './core/gear.js';
import { DRILLS, drillById } from './game/drills.js';
import { loadCharacters } from './render/characters.js';

// The player models (built in Blender, see tools/blender) load before anything else.
{
  const note = document.createElement('div');
  note.className = 'load-note';
  note.textContent = 'Loading players…';
  document.body.append(note);
  try {
    await loadCharacters();
    note.remove();
  } catch (e) {
    note.textContent = 'Could not load the player models. Open the game through a web server (see README).';
    throw e;
  }
}

// ------------------------------------------------------------------ renderer & scene
const canvas = document.getElementById('view');
const renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
renderer.setPixelRatio(Math.min(window.devicePixelRatio, 2));
renderer.setSize(window.innerWidth, window.innerHeight);
renderer.shadowMap.enabled = true;
renderer.shadowMap.type = THREE.PCFSoftShadowMap;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.05;
renderer.outputColorSpace = THREE.SRGBColorSpace;

const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0a0f1a);
scene.fog = new THREE.Fog(0x0a0f1a, 60, 120);
const camera = new THREE.PerspectiveCamera(42, window.innerWidth / window.innerHeight, 0.1, 300);
camera.position.set(0, 14, 26);

const arena = buildRink(scene, renderer);
const input = new Input();
const audio = new Audio();

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
});

// ------------------------------------------------------------------ particles (ice spray)
const MAXP = 500;
const pGeo = new THREE.BufferGeometry();
const pPos = new Float32Array(MAXP * 3);
pGeo.setAttribute('position', new THREE.BufferAttribute(pPos, 3));
const particles = [];
for (let i = 0; i < MAXP; i++) {
  particles.push({ life: 0, x: 0, y: -10, z: 0, vx: 0, vy: 0, vz: 0 });
  pPos[i * 3 + 1] = -10;
}
const pMat = new THREE.PointsMaterial({ color: 0xffffff, size: 0.09, transparent: true, opacity: 0.85, depthWrite: false });
const points = new THREE.Points(pGeo, pMat);
points.frustumCulled = false;
scene.add(points);
let pCursor = 0;

// marker under / above the player you control
const marker = new THREE.Group();
const ringMesh = new THREE.Mesh(
  new THREE.RingGeometry(0.55, 0.68, 32),
  new THREE.MeshBasicMaterial({ color: 0xffeb3b, transparent: true, opacity: 0.85, side: THREE.DoubleSide, depthWrite: false })
);
ringMesh.rotation.x = -Math.PI / 2;
ringMesh.position.y = 0.02;
const arrow = new THREE.Mesh(new THREE.ConeGeometry(0.16, 0.3, 4), new THREE.MeshBasicMaterial({ color: 0xffeb3b }));
arrow.rotation.x = Math.PI;
arrow.position.y = 2.35;
marker.add(ringMesh, arrow);
scene.add(marker);
// white ring under the teammate that E would switch to
const nextRing = new THREE.Mesh(new THREE.RingGeometry(0.5, 0.58, 32), new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, opacity: 0.55, side: THREE.DoubleSide, depthWrite: false }));
nextRing.rotation.x = -Math.PI / 2;
nextRing.position.y = 0.02;
scene.add(nextRing);
function updateMarker(t) {
  const nt = game && !game.replica && game.state === 'play' && game.switchTarget();
  nextRing.visible = !!nt;
  if (nt) nextRing.position.set(nt.x, 0.02, nt.z);
  const c = game && game.controlled;
  marker.visible = !!(c && c.visible && game.state !== 'gameover');
  if (!marker.visible) return;
  marker.position.set(c.x, 0, c.z);
  arrow.position.y = (c.isGoalie ? 1.85 : 2.05) + Math.sin(t * 6) * 0.08;
  ringMesh.material.color.setHex(c.hasPuck && c.hasPuck() ? 0xff9100 : 0xffeb3b);
}
// shot aiming target on the net, shown while you hold shoot
const aimMat = new THREE.MeshBasicMaterial({ color: 0xffd54f, transparent: true, opacity: 0.95, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
const aimTarget = new THREE.Group();
const aimRing = new THREE.Mesh(new THREE.RingGeometry(0.12, 0.16, 28), aimMat);
const aimDot = new THREE.Mesh(new THREE.CircleGeometry(0.035, 12), aimMat);
aimTarget.add(aimRing, aimDot);
for (let i = 0; i < 4; i++) {
  const tick = new THREE.Mesh(new THREE.PlaneGeometry(0.07, 0.016), aimMat);
  const a = (i * Math.PI) / 2;
  tick.position.set(Math.cos(a) * 0.17, Math.sin(a) * 0.17, 0);
  tick.rotation.z = a;
  aimTarget.add(tick);
}
aimTarget.traverse((o) => (o.renderOrder = 999));
aimTarget.visible = false;
scene.add(aimTarget);
// the mini net next to the power bar: the goal as the shooter sees it
let aimCanvas = null;
let actx = null;
function drawAimNet(c, a) {
  const W = aimCanvas.width;
  const H = aimCanvas.height;
  actx.clearRect(0, 0, W, H);
  const pad = 18;
  const nw = W - pad * 2;
  const nh = nw * (1.22 / 1.83);
  const x0 = pad;
  const y0 = H - 12 - nh;
  // mesh
  actx.strokeStyle = 'rgba(255,255,255,0.25)';
  actx.lineWidth = 1;
  for (let i = 1; i < 8; i++) {
    actx.beginPath();
    actx.moveTo(x0 + (nw * i) / 8, y0);
    actx.lineTo(x0 + (nw * i) / 8, y0 + nh);
    actx.stroke();
  }
  for (let i = 1; i < 5; i++) {
    actx.beginPath();
    actx.moveTo(x0, y0 + (nh * i) / 5);
    actx.lineTo(x0 + nw, y0 + (nh * i) / 5);
    actx.stroke();
  }
  // posts, crossbar and ice
  actx.strokeStyle = '#e53935';
  actx.lineWidth = 5;
  actx.beginPath();
  actx.moveTo(x0, y0 + nh);
  actx.lineTo(x0, y0);
  actx.lineTo(x0 + nw, y0);
  actx.lineTo(x0 + nw, y0 + nh);
  actx.stroke();
  actx.fillStyle = '#cfe3ff';
  actx.fillRect(4, y0 + nh, W - 8, 4);
  // target: shooter's right is +z when attacking +x
  const across = (c.aimPt.z * a) / 0.915; // -1 left post .. 1 right post
  const tx = x0 + nw / 2 + (across * nw) / 2;
  const ty = y0 + nh - (c.aimPt.y / 1.22) * nh;
  actx.strokeStyle = '#ffd54f';
  actx.fillStyle = '#ffd54f';
  actx.lineWidth = 3;
  actx.beginPath();
  actx.arc(tx, ty, 9, 0, Math.PI * 2);
  actx.stroke();
  actx.beginPath();
  actx.arc(tx, ty, 3, 0, Math.PI * 2);
  actx.fill();
}
function updateAimTarget(t) {
  const c = game && game.controlled;
  const show = !!(c && !c.isGoalie && c.aimPt && c.hasPuck() && (c.charge > 0 || c.sweep) && !(game.replay.active || game.replayShown));
  aimTarget.visible = show;
  if (!aimCanvas) {
    aimCanvas = document.getElementById('aimNet');
    actx = aimCanvas.getContext('2d');
  }
  aimCanvas.classList.toggle('hidden', !show);
  if (!show) return;
  drawAimNet(c, game.attackDir[c.team]);
  const a = game.attackDir[c.team];
  aimTarget.position.set(a * (RINK.GOAL_X + 0.02), c.aimPt.y, c.aimPt.z);
  aimTarget.rotation.set(0, a > 0 ? -Math.PI / 2 : Math.PI / 2, 0);
  aimTarget.scale.setScalar(1.5 + Math.sin(t * 10) * 0.1);
  aimRing.rotation.z = t * 2;
}
function spawn(x, y, z, vx, vy, vz, life) {
  const p = particles[pCursor];
  pCursor = (pCursor + 1) % MAXP;
  Object.assign(p, { x, y, z, vx, vy, vz, life });
}
function updateParticles(dt) {
  for (let i = 0; i < MAXP; i++) {
    const p = particles[i];
    if (p.life <= 0) {
      pPos[i * 3 + 1] = -10;
      continue;
    }
    p.life -= dt;
    p.vy -= 9.8 * dt;
    p.x += p.vx * dt;
    p.y += p.vy * dt;
    p.z += p.vz * dt;
    if (p.y < 0.01) {
      p.y = 0.01;
      p.vx *= 0.8;
      p.vz *= 0.8;
      p.vy = 0;
    }
    pPos[i * 3] = p.x;
    pPos[i * 3 + 1] = p.y;
    pPos[i * 3 + 2] = p.z;
  }
  pGeo.attributes.position.needsUpdate = true;
}
// goal light: red goal mouth + a target where the puck went in
const GOAL_RED = 0xff2a1e;
const goalFx = new THREE.Group();
const gfxAdd = (m) => ((m.renderOrder = 998), goalFx.add(m), m);
const gfxMouthMat = new THREE.MeshBasicMaterial({ color: GOAL_RED, transparent: true, opacity: 0.35, side: THREE.DoubleSide, depthWrite: false });
const gfxMouth = gfxAdd(new THREE.Mesh(new THREE.PlaneGeometry(GOAL.HW * 2, GOAL.H), gfxMouthMat));
gfxMouth.position.y = GOAL.H / 2;
const gfxFrameMat = new THREE.MeshBasicMaterial({ color: GOAL_RED, transparent: true, side: THREE.DoubleSide, depthWrite: false });
for (const [w, h, y, z] of [[0.1, GOAL.H + 0.1, GOAL.H / 2, -GOAL.HW], [0.1, GOAL.H + 0.1, GOAL.H / 2, GOAL.HW], [GOAL.HW * 2 + 0.1, 0.1, GOAL.H, 0], [GOAL.HW * 2 + 0.1, 0.05, 0.025, 0]]) {
  const m = gfxAdd(new THREE.Mesh(new THREE.PlaneGeometry(w, h), gfxFrameMat));
  m.material = gfxFrameMat;
  m.position.set(z, y, 0.01);
}
const gfxTargetMat = new THREE.MeshBasicMaterial({ color: 0xffffff, transparent: true, side: THREE.DoubleSide, depthTest: false, depthWrite: false });
const gfxTarget = new THREE.Group();
for (const [r0, r1] of [[0.05, 0.075], [0.13, 0.155], [0.21, 0.23]]) gfxTarget.add(new THREE.Mesh(new THREE.RingGeometry(r0, r1, 32), gfxTargetMat));
gfxTarget.add(new THREE.Mesh(new THREE.CircleGeometry(0.025, 12), gfxTargetMat));
for (const r of [0, Math.PI / 2]) {
  const bar = new THREE.Mesh(new THREE.PlaneGeometry(0.56, 0.012), gfxTargetMat);
  bar.rotation.z = r;
  gfxTarget.add(bar);
}
gfxTarget.children.forEach((m) => (m.renderOrder = 999));
goalFx.add(gfxTarget);
goalFx.visible = false;
scene.add(goalFx);
// ---- the red goal lamp on the glass behind each net: dark until a goal, then it
// flares and a rotating beacon sweeps red light over the end of the rink
function glowTexture() {
  const c = document.createElement('canvas');
  c.width = c.height = 128;
  const x = c.getContext('2d');
  const g = x.createRadialGradient(64, 64, 0, 64, 64, 64);
  g.addColorStop(0, 'rgba(255,255,255,1)');
  g.addColorStop(0.18, 'rgba(255,120,100,0.9)');
  g.addColorStop(0.45, 'rgba(255,30,20,0.35)');
  g.addColorStop(1, 'rgba(255,0,0,0)');
  x.fillStyle = g;
  x.fillRect(0, 0, 128, 128);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  return t;
}
const LAMP_RED = new THREE.Color(0xff1a10);
const lampGlowTex = glowTexture();
const beamGeo = new THREE.ConeGeometry(0.55, 3.2, 24, 1, true);
beamGeo.translate(0, -1.6, 0); // apex at the lamp
beamGeo.rotateZ(Math.PI / 2); // points along +x
const goalLamps = [-1, 1].map((s) => {
  const g = new THREE.Group();
  g.position.set(s * (RINK.HL + 0.12), RINK.GLASS_END + 0.02, 0);
  g.scale.setScalar(1.7); // oversized so it reads from the broadcast camera
  const housing = new THREE.Mesh(new THREE.CylinderGeometry(0.2, 0.24, 0.16, 20), new THREE.MeshStandardMaterial({ color: 0x1b1d22, metalness: 0.5, roughness: 0.4 }));
  housing.position.y = 0.08;
  g.add(housing);
  const domeMat = new THREE.MeshStandardMaterial({ color: 0x5a0a08, emissive: LAMP_RED, emissiveIntensity: 0, roughness: 0.15, transparent: true, opacity: 0.92 });
  const dome = new THREE.Mesh(new THREE.SphereGeometry(0.19, 24, 12, 0, Math.PI * 2, 0, Math.PI / 2), domeMat);
  dome.position.y = 0.16;
  dome.scale.y = 1.5;
  g.add(dome);
  // spinning reflector: two opposed beams, additive so they read as light in the air
  const spin = new THREE.Group();
  spin.position.y = 0.27;
  const beamMat = new THREE.MeshBasicMaterial({ color: LAMP_RED, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false, side: THREE.DoubleSide });
  for (const a of [0, Math.PI]) {
    const b = new THREE.Mesh(beamGeo, beamMat);
    b.rotation.y = a;
    spin.add(b);
  }
  g.add(spin);
  const glowMat = new THREE.SpriteMaterial({ map: lampGlowTex, color: 0xffffff, transparent: true, opacity: 0, blending: THREE.AdditiveBlending, depthWrite: false });
  const glow = new THREE.Sprite(glowMat);
  glow.position.y = 0.3;
  glow.scale.setScalar(1.6);
  g.add(glow);
  g.traverse((o) => (o.renderOrder = o.isSprite || o.material === beamMat ? 997 : 0));
  scene.add(g);
  return { s, g, domeMat, spin, beamMat, glowMat, glow };
});
// one red light shared by both lamps (always in the scene, so switching it on doesn't
// recompile every material); it hangs just in front of the lit lamp
const lampLight = new THREE.PointLight(0xff2010, 0, 22, 1.6);
scene.add(lampLight);
let lampT = 0;
let lampSide = 1;
function startGoalLamp(s) {
  lampSide = s;
  lampT = 5;
}
function updateGoalLamp(dt, t) {
  lampT = Math.max(0, lampT - dt);
  const on = lampT > 0 ? Math.min(1, (5 - lampT) / 0.12) * Math.min(1, lampT / 0.6) : 0;
  for (const L of goalLamps) {
    const k = L.s === lampSide ? on : 0;
    L.spin.visible = k > 0;
    L.glow.visible = k > 0;
    L.domeMat.emissiveIntensity = k * 3.2;
    if (k <= 0) continue;
    const ang = t * 9; // ~1.4 turns a second, like a beacon
    L.spin.rotation.y = ang;
    // the beam flashes toward the rink each time a reflector sweeps past it
    const face = Math.pow(Math.abs(Math.cos(ang + (L.s > 0 ? 0 : Math.PI) )), 6);
    L.beamMat.opacity = k * (0.18 + 0.22 * face);
    L.glowMat.opacity = k * (0.65 + 0.35 * face);
    L.glow.scale.setScalar(1.4 + 1.6 * face * k);
  }
  lampLight.intensity = on * (14 + 30 * Math.pow(Math.abs(Math.cos(t * 9)), 6));
  lampLight.position.set(lampSide * (RINK.HL - 1.5), RINK.GLASS_END - 0.3, 0);
}

let goalFxT = 0;
function startGoalFx(e) {
  startGoalLamp(e.side || 1);
  const s = e.side || 1;
  goalFx.position.set(s * (RINK.GOAL_X - 0.01), 0, 0);
  // planes face the rink
  goalFx.rotation.y = s > 0 ? -Math.PI / 2 : Math.PI / 2;
  // the group's local x runs along world z (flipped at the -x net)
  gfxTarget.position.set(s * (e.z || 0), e.y || 0.3, 0.03);
  goalFxT = 3.6;
  goalFx.visible = true;
}
function updateGoalFx(dt, t) {
  if (goalFxT <= 0) return;
  goalFxT -= dt;
  if (goalFxT <= 0 || !game) {
    goalFx.visible = false;
    goalFxT = 0;
    return;
  }
  const fade = Math.min(1, goalFxT / 0.8);
  const intro = Math.min(1, (3.6 - goalFxT) / 0.25);
  const flash = 0.75 + Math.sin(t * 14) * 0.25;
  gfxMouthMat.opacity = 0.55 * fade * flash * intro;
  gfxFrameMat.opacity = fade * intro;
  gfxTargetMat.opacity = fade * intro;
  // the rings pop in big and settle on the spot
  gfxTarget.scale.setScalar(1 + Math.max(0, 1 - (3.6 - goalFxT) / 0.35) * 2.5 + Math.sin(t * 8) * 0.04);
}

let sprayBudget = 0;
function fx(e) {
  if (e.type === 'goalfx') {
    startGoalFx(e);
  } else if (e.type === 'spray') {
    if (sprayBudget <= 0) return;
    sprayBudget--;
    for (let i = 0; i < 2; i++) {
      spawn(e.x + (Math.random() - 0.5) * 0.4, 0.05, e.z + (Math.random() - 0.5) * 0.4,
        e.vx * 0.6 + (Math.random() - 0.5) * 2, 1 + Math.random() * 1.8, e.vz * 0.6 + (Math.random() - 0.5) * 2, 0.5 + Math.random() * 0.3);
    }
    audio.play('spray');
  } else if (e.type === 'hitfx') {
    for (let i = 0; i < 30; i++) {
      spawn(e.x, 0.3 + Math.random(), e.z, (Math.random() - 0.5) * 5, Math.random() * 4, (Math.random() - 0.5) * 5, 0.6);
    }
  } else if (e.type === 'shot' && e.slap) {
    for (let i = 0; i < 14; i++) {
      const p = game.puck;
      spawn(p.x, 0.05, p.z, (Math.random() - 0.5) * 4, Math.random() * 3, (Math.random() - 0.5) * 4, 0.45);
    }
  }
}

// ------------------------------------------------------------------ UI: menu
const $ = (id) => document.getElementById(id);
const hex = (n) => '#' + n.toString(16).padStart(6, '0');
const settings = {
  mode: '3v3',
  position: 'C',
  home: 0,
  away: 1,
  periodLen: 180,
  difficulty: 'normal',
};
const POSITIONS = {
  '1v1': [['C', 'Skater'], ['G', 'Goalie']],
  '2v2': [['F', 'Forward'], ['D', 'Defense'], ['G', 'Goalie']],
  '3v3': [['C', 'Center'], ['W', 'Wing'], ['D', 'Defense'], ['G', 'Goalie']],
  shootout: [['C', 'Shooter 1'], ['W', 'Shooter 2'], ['D', 'Shooter 3']],
  training: [['C', 'Shooter'], ['G', 'Goalie']],
};
function renderPositions() {
  const seg = $('posSeg');
  seg.innerHTML = '';
  const opts = POSITIONS[settings.mode];
  if (!opts.some(([v]) => v === settings.position)) settings.position = opts[0][0];
  for (const [v, label] of opts) {
    const b = document.createElement('button');
    b.dataset.v = v;
    b.textContent = label;
    if (v === settings.position) b.classList.add('on');
    b.onclick = () => {
      settings.position = v;
      renderPositions();
      audio.play('click');
    };
    seg.appendChild(b);
  }
  const so = settings.mode === 'shootout' || settings.mode === 'training';
  $('ruleOpts').classList.toggle('hidden', so);
  $('gameOpts').querySelector('div').classList.toggle('hidden', so);
}
function renderTeams() {
  for (const [id, key, other] of [['homePick', 'home', 'away'], ['awayPick', 'away', 'home']]) {
    const box = $(id);
    box.innerHTML = '';
    TEAMS.forEach((t, i) => {
      const b = document.createElement('button');
      b.innerHTML = `<span class="sw" style="background:${hex(t.primary)};border-color:${hex(t.secondary)}"></span>${t.name}`;
      if (settings[key] === i) b.classList.add('on');
      if (settings[other] === i) b.disabled = true;
      b.onclick = () => {
        settings[key] = i;
        renderTeams();
        audio.play('click');
      };
      box.appendChild(b);
    });
  }
}
document.querySelectorAll('.seg[data-key]').forEach((seg) => {
  if (seg.id === 'posSeg') return;
  seg.querySelectorAll('button').forEach((b) => {
    b.onclick = () => {
      seg.querySelectorAll('button').forEach((x) => x.classList.remove('on'));
      b.classList.add('on');
      const k = seg.dataset.key;
      settings[k] = k === 'periodLen' ? Number(b.dataset.v) : b.dataset.v;
      if (k === 'mode') renderPositions();
      audio.play('click');
    };
  });
});
renderPositions();
renderTeams();

$('helpBtn').onclick = () => openPanel('help');
$('pauseHelpBtn').onclick = () => openPanel('help', 'pause');
$('pauseSetBtn').onclick = () => openPanel('settings', 'pause');
$('helpClose').onclick = () => goBack();

// ------------------------------------------------------------------ messages / overlays
let msgTimer = 0;
function showMessage(text, sub, color, dur) {
  const m = $('msg');
  const big = m.querySelector('.big');
  if (text) {
    big.textContent = text;
    big.style.color = color || '#fff';
    m.classList.remove('pop');
    void m.offsetWidth;
    m.classList.add('pop');
  } else {
    big.textContent = '';
  }
  m.querySelector('.sub').textContent = sub || '';
  m.classList.add('show');
  msgTimer = dur;
}

function statsTable(g) {
  const rows = g.skaters
    .map((s) => `<tr><td><span style="color:${hex(g.teams[s.team].primary)}">■</span> #${s.number} ${s.name}${s.controlled ? ' ★' : ''}</td><td>${s.role}</td><td>${s.stats.g}</td><td>${s.stats.a}</td><td>${s.stats.g + s.stats.a}</td><td>${s.stats.sog}</td><td>${s.stats.pim}</td></tr>`)
    .join('');
  const gk = g.goalies
    .map((x) => `<tr><td><span style="color:${hex(g.teams[x.team].primary)}">■</span> #1 ${x.name}</td><td>G</td><td colspan="5">${x.stats.saves} saves</td></tr>`)
    .join('');
  return `<table class="statgrid"><tr><th>Player</th><th>Pos</th><th>G</th><th>A</th><th>P</th><th>SOG</th><th>PIM</th></tr>${rows}${gk}</table>`;
}
function goalLogHtml(g) {
  if (!g.goalLog.length) return '<div class="goal-log">No goals yet.</div>';
  return `<div class="goal-log">${g.goalLog
    .map((e) => `<div><b style="color:${hex(g.teams[e.team].primary)}">${g.teams[e.team].short}</b> ${e.period} ${e.clock} — ${e.tag.replace('!', '')}: ${e.scorer}${e.assists.length ? ' (' + e.assists.join(', ') + ')' : ''}</div>`)
    .join('')}</div>`;
}
function scoreHtml(g) {
  const t = g.teams;
  return `<div class="t"><b style="color:${hex(t[0].primary)}">${g.score[0]}</b>${t[0].name}<span class="small">SOG ${g.shots[0]}</span></div><div>–</div><div class="t"><b style="color:${hex(t[1].primary)}">${g.score[1]}</b>${t[1].name}<span class="small">SOG ${g.shots[1]}</span></div>`;
}

let continueFn = null;
const hooks = {
  message: showMessage,
  sound: (n, o) => audio.play(n, n === 'goal' ? { home: !!(game && o && o.team === game.userTeam) } : o),
  fx,
  intermission(g, title, cont) {
    $('sumTitle').textContent = title;
    $('sumScore').innerHTML = scoreHtml(g);
    $('sumBody').innerHTML = goalLogHtml(g) + statsTable(g);
    const act = $('sumActions');
    act.innerHTML = '';
    if (cont) {
      const b = document.createElement('button');
      b.className = 'big-btn';
      b.textContent = 'CONTINUE';
      continueFn = () => {
        continueFn = null;
        $('summary').classList.add('hidden');
        cont();
      };
      b.onclick = continueFn;
      act.appendChild(b);
    } else {
      continueFn = null;
      act.innerHTML = '<p class="status">Waiting for the host to continue…</p>';
    }
    setTimeout(() => $('summary').classList.remove('hidden'), 1200);
  },
  gameOver(g, role = 'solo') {
    const so = g.soWinner !== undefined;
    const w = g.score[0] > g.score[1] || (g.settings.mode === 'shootout' && g.soWinner === 0) ? 0 : 1;
    const youWin = w === g.userTeam;
    const earned = recordResult(g, youWin ? 'win' : 'loss');
    $('sumTitle').textContent = (youWin ? 'VICTORY! ' : 'DEFEAT — ') + g.teams[w].name + ' win' + (g.period === 4 ? ' in OT' : so ? ' in a shootout' : '');
    $('sumScore').innerHTML = scoreHtml(g);
    let body = g.settings.mode === 'shootout' ? '' : goalLogHtml(g);
    if (g.so) {
      const r = g.so.results;
      body += `<div class="goal-log">Shootout: ${g.teams[0].short} ${r[0].map((x) => (x ? '●' : '○')).join(' ')} &nbsp; ${g.teams[1].short} ${r[1].map((x) => (x ? '●' : '○')).join(' ')}</div>`;
    }
    $('sumBody').innerHTML = body + statsTable(g) + `<p class="tok-pill" style="display:inline-block;margin-top:10px">+${earned} tokens · 🪙 ${profile.current().tokens}</p>`;
    const act = $('sumActions');
    act.innerHTML = '';
    const btn = (cls, text, fn) => {
      const b = document.createElement('button');
      b.className = cls;
      b.textContent = text;
      b.onclick = fn;
      act.appendChild(b);
    };
    if (role === 'host') {
      btn('big-btn', 'BACK TO LOBBY', () => backToLobby());
      btn('ghost-btn', 'End party', () => leaveParty());
    } else if (role === 'guest') {
      act.innerHTML = '<p class="status">Waiting for the host…</p>';
      btn('ghost-btn', 'Leave party', () => leaveParty());
    } else {
      btn('big-btn', 'REMATCH', () => {
        $('summary').classList.add('hidden');
        startGame(lastExtra);
      });
      btn('ghost-btn', 'Main menu', quitToMenu);
    }
    continueFn = null;
    setTimeout(() => $('summary').classList.remove('hidden'), 2200);
  },
};

// ------------------------------------------------------------------ game lifecycle
let game = null;
let camMode = 0;
const CAM_MODES = ['Broadcast', 'Behind the play', 'Overhead'];

let lastExtra = {};
function startGame(extra = {}) {
  audio.init();
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  if (game) game.dispose();
  if (!extra || extra instanceof Event) extra = {};
  lastExtra = extra;
  const s = {
    ...settings,
    offside: $('rOffside').checked,
    icing: $('rIcing').checked,
    penalties: $('rPenalties').checked,
    autoSwitch: $('rAutoSwitch').checked,
    followPass: $('sFollowPass').checked,
    ...extra,
  };
  s.humans = [{ id: 'local', name: profile.current().name, team: 0, pos: s.position, stick: profile.myStick() }];
  if (s.mode === 'training') s.autoSwitch = false;
  game = new Game(scene, s, hooks);
  recorded = false;
  hideScreens();
  $('summary').classList.add('hidden');
  $('hud').classList.remove('hidden');
  game.start();
  snapCamera = true;
}
function quitToMenu() {
  if (party && party.active) return leaveParty();
  const wasTraining = game && game.training;
  if (game) {
    recordResult(game, null);
    game.dispose();
  }
  game = null;
  profile.flushTime();
  $('pause').classList.add('hidden');
  $('summary').classList.add('hidden');
  $('hud').classList.add('hidden');
  openPanel(wasTraining ? 'train' : 'menu', null);
}
$('startBtn').onclick = () => startGame();

// ------------------------------------------------------------------ career: accounts, tokens, drills, shop, boards
let recorded = false;
// what the local human did this game goes into their account (once per game)
function recordResult(g, result) {
  if (!g || recorded || g.training) return 0;
  recorded = true;
  const h = g.local;
  const st = (h && h.stats) || {};
  return profile.recordGame({ goals: st.g, assists: st.a, shots: st.sog, saves: Math.max(0, (st.sa || 0) - (st.ga || 0)), hits: st.hits, result });
}

// ---- screens: title → play hub → (quick game | party | training | shop | boards); settings/help/account open from anywhere
const SCREENS = ['title', 'play', 'menu', 'party', 'train', 'shop', 'boards', 'account', 'settings', 'help'];
const PARENT = { title: null, play: 'title', menu: 'play', party: 'play', train: 'play', shop: 'play', boards: 'play' };
const backTo = {};
let screen = 'title';
function hideScreens() {
  for (const o of SCREENS) $(o).classList.add('hidden');
  screen = null;
}
// `from` is where Back returns to (defaults to the screen we're leaving; null = use the normal parent)
function openPanel(id, from = screen) {
  if (from === 'pause') $('pause').classList.add('hidden');
  if (from !== null && from !== id) backTo[id] = from;
  else if (from === null) delete backTo[id];
  for (const o of SCREENS) $(o).classList.toggle('hidden', o !== id);
  screen = id;
  if (id === 'train') renderTraining();
  if (id === 'shop') renderShop();
  if (id === 'boards') renderBoards();
  if (id === 'account') renderAccount();
  if (id === 'settings') renderSettings();
  if (id === 'help') renderHelpKeys();
  if (id === 'title') renderTitleBoard();
  if (id === 'play') renderFriends();
}
function goBack() {
  const cur = screen;
  if (!cur) return;
  stopCapture();
  input.pressed.clear(); // the Esc that got us here mustn't also toggle pause
  // the hub screens always step back up the tree; account/settings/help go back to wherever they were opened from
  const to = cur in PARENT ? PARENT[cur] : backTo[cur] || 'title';
  if (cur === 'party') return $('pBackBtn').click();
  if (!to) return;
  if (to === 'pause') {
    hideScreens();
    $('pause').classList.remove('hidden');
    return;
  }
  openPanel(to, null);
}
document.querySelectorAll('[data-close]').forEach((b) => (b.onclick = () => goBack()));
$('playBtn').onclick = () => {
  audio.init();
  openPanel('play');
};
$('quickBtn').onclick = () => {
  if (settings.mode === 'shootout' || settings.mode === 'training') document.querySelector('.seg[data-key="mode"] button[data-v="3v3"]').click();
  openPanel('menu');
};
$('soBtn').onclick = () => {
  document.querySelector('.seg[data-key="mode"] button[data-v="shootout"]').click();
  openPanel('menu');
};
$('trainBtn').onclick = () => openPanel('train');
$('shopBtn').onclick = () => openPanel('shop');
$('boardsBtn').onclick = () => openPanel('boards');
$('settingsBtn').onclick = () => openPanel('settings');
$('acctChip').onclick = () => openPanel('account');
// Esc steps back through the menus (in a game, the pause key still pauses)
window.addEventListener('keydown', (e) => {
  if (e.code !== 'Escape' || capturing || !screen || screen === 'title') return;
  if (e.target && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') return;
  e.preventDefault();
  goBack();
});

// ---- settings: keybinds + gameplay preferences
const PREFS_KEY = 'puckbros.prefs.v1';
const prefs = (() => {
  const d = { followPass: true, autoSwitch: false, muted: false };
  try {
    return { ...d, ...JSON.parse(localStorage.getItem(PREFS_KEY) || '{}') };
  } catch {
    return d;
  }
})();
function savePrefs() {
  try {
    localStorage.setItem(PREFS_KEY, JSON.stringify(prefs));
  } catch {}
}
$('sFollowPass').checked = prefs.followPass;
$('rAutoSwitch').checked = prefs.autoSwitch;
$('sMute').checked = prefs.muted;
$('sFollowPass').onchange = (e) => {
  prefs.followPass = e.target.checked;
  savePrefs();
  if (game && !game.replica) game.settings.followPass = prefs.followPass;
};
$('rAutoSwitch').onchange = (e) => {
  prefs.autoSwitch = e.target.checked;
  savePrefs();
  if (game && !game.replica && !game.training) game.settings.autoSwitch = prefs.autoSwitch;
};
$('sMute').onchange = (e) => setMuted(e.target.checked);
$('sPublic').onchange = (e) => profile.setPublic(e.target.checked);

document.querySelectorAll('#setTabs button').forEach((b) => {
  b.onclick = () => {
    stopCapture();
    document.querySelectorAll('#setTabs button').forEach((x) => x.classList.toggle('on', x === b));
    document.querySelectorAll('#settings .tabpane').forEach((p) => p.classList.toggle('hidden', p.dataset.pane !== b.dataset.v));
  };
});

let capturing = null; // { id, slot, btn }
function stopCapture() {
  if (!capturing) return;
  capturing = null;
  input.capture = false;
  renderBinds();
}
function renderBinds() {
  const list = $('bindList');
  list.innerHTML = '';
  const binds = allBinds();
  let group = '';
  for (const a of ACTIONS) {
    if (a.group !== group) {
      group = a.group;
      const h = document.createElement('h3');
      h.textContent = group;
      list.appendChild(h);
    }
    const row = document.createElement('div');
    row.className = 'bind-row';
    const name = document.createElement('span');
    name.textContent = a.label;
    row.appendChild(name);
    for (let slot = 0; slot < 2; slot++) {
      const b = document.createElement('button');
      const listening = capturing && capturing.id === a.id && capturing.slot === slot;
      b.className = 'key-btn' + (listening ? ' listening' : '') + (binds[a.id][slot] ? '' : ' empty');
      b.textContent = listening ? 'Press a key…' : binds[a.id][slot] ? keyName(binds[a.id][slot]) : '+ add';
      b.title = slot ? 'Alternate key' : 'Main key';
      b.onclick = () => {
        capturing = { id: a.id, slot };
        input.capture = true;
        renderBinds();
      };
      row.appendChild(b);
    }
    list.appendChild(row);
  }
}
window.addEventListener(
  'keydown',
  (e) => {
    if (!capturing) return;
    e.preventDefault();
    e.stopImmediatePropagation();
    const { id, slot } = capturing;
    if (e.code === 'Escape') return stopCapture();
    if (e.code === 'Backspace' || e.code === 'Delete') clearBind(id, slot);
    else setBind(id, slot, e.code);
    capturing = null;
    // let the key go before the game can see it
    setTimeout(() => (input.capture = false), 0);
    renderBinds();
  },
  true
);
$('bindReset').onclick = () => {
  stopCapture();
  resetBinds();
};
function renderSettings() {
  renderBinds();
  $('sPublic').checked = !profile.isGuest() && !profile.current().private;
  $('sPublic').disabled = profile.isGuest();
  $('sMute').checked = muted;
}
function renderHelpKeys() {
  document.querySelectorAll('kbd[data-k]').forEach((k) => (k.textContent = keyLabel(k.dataset.k)));
}
function renderHint() {
  const L = (id) => keysFor(id).map(keyName)[0] || '—';
  const move = ['up', 'left', 'down', 'right'].map(L).join('');
  $('hint').textContent = `${move} skate · ${L('sprint')} sprint · ${L('back')} backwards · ${L('shoot')} shoot/check · ${L('pass')} pass/poke · ${L('switch')} switch · ${L('cycle')} cycle · ${L('goalie')} goalie · ${L('camera')} camera · ${L('pause')} pause`;
}
onBindsChange(() => {
  renderHint();
  renderHelpKeys();
  if (screen === 'settings') renderBinds();
});
renderHint();

function refreshAccount() {
  const a = profile.current();
  $('acctName').textContent = a.name;
  $('acctTokens').textContent = a.tokens;
  $('acctAction').textContent = profile.isGuest() ? 'Sign in' : 'Account';
  document.querySelectorAll('.tokCount').forEach((e) => (e.textContent = a.tokens));
  if (!$('pName').value && !profile.isGuest()) $('pName').value = a.name;
}
profile.onChange(refreshAccount);
refreshAccount();

const fmtTime = (sec) => {
  sec = Math.round(sec || 0);
  const h = Math.floor(sec / 3600);
  const m = Math.floor((sec % 3600) / 60);
  return h ? `${h}h ${m}m` : `${m}m ${sec % 60}s`;
};

// account panel
let acctMode = 'up';
document.querySelectorAll('#acctTabs button').forEach((b) => {
  b.onclick = () => {
    acctMode = b.dataset.v;
    renderAccount();
  };
});
function renderAccount() {
  const guest = profile.isGuest();
  $('acctForms').classList.toggle('hidden', !guest);
  $('aSyncNote').classList.toggle('hidden', !syncEnabled());
  $('acctView').classList.toggle('hidden', guest);
  $('aStatus').textContent = '';
  if (guest) {
    document.querySelectorAll('#acctTabs button').forEach((b) => b.classList.toggle('on', b.dataset.v === acctMode));
    $('aNameRow').classList.toggle('hidden', acctMode !== 'up');
    $('aGo').textContent = acctMode === 'up' ? 'CREATE ACCOUNT' : 'SIGN IN';
    $('aPass').autocomplete = acctMode === 'up' ? 'new-password' : 'current-password';
    return;
  }
  const a = profile.current();
  $('avName').textContent = a.name;
  $('avEmail').textContent = a.email;
  showSync();
  const s = a.stats;
  const tiles = [
    ['🪙 Tokens', a.tokens], ['Time played', fmtTime(s.time)], ['Games', s.games], ['Wins', s.wins],
    ['Goals', s.goals], ['Assists', s.assists], ['Points', s.goals + s.assists], ['Shots', s.shots],
    ['Saves', s.saves], ['Hits', s.hits], ['Drills run', s.drills], ['Gold medals', s.golds],
  ];
  $('avStats').innerHTML = tiles.map(([k, v]) => `<div><b>${v}</b><span>${k}</span></div>`).join('');
}
// is this account on the admin page yet?
function showSync() {
  const el = $('avSync');
  const a = profile.current();
  if (profile.isGuest() || !syncEnabled()) return (el.textContent = '');
  const st = a.syncId && syncStatus(a.syncId);
  const t = (ms) => new Date(ms).toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
  el.textContent = !st || st.state === 'sending' ? 'Syncing to the admin page…'
    : st.state === 'saved' ? `✓ Synced to the admin page at ${t(st.at)}`
    : st.state === 'offline' ? '⚠ Not synced: this network blocks the sync servers (online parties won\'t work here either).'
    : '⚠ Not synced yet. It will try again.';
}
onSyncStatus(() => !$('acctView').classList.contains('hidden') && showSync());

$('aGo').onclick = async () => {
  const st = $('aStatus');
  st.classList.remove('err');
  st.textContent = acctMode === 'up' ? 'Creating your account…' : 'Signing in…';
  try {
    if (acctMode === 'up') await profile.signUp($('aEmail').value, $('aName').value, $('aPass').value);
    else await profile.signIn($('aEmail').value, $('aPass').value);
    $('aPass').value = '';
    renderAccount();
  } catch (e) {
    st.classList.add('err');
    st.textContent = e.message || String(e);
  }
};
$('aPass').addEventListener('keydown', (e) => e.key === 'Enter' && $('aGo').click());
$('aOut').onclick = () => {
  profile.signOut();
  acctMode = 'in';
  renderAccount();
};
$('aRename').onclick = () => {
  const n = prompt('New player name', profile.current().name);
  if (n) profile.rename(n);
  renderAccount();
};

// training center
const medalDot = (m) => `<span class="medal m${m}"></span>`;
function renderTraining() {
  refreshAccount();
  const a = profile.current();
  const free = [
    { key: 'freeC', icon: '🏒', name: 'Free Practice: Shooter', kind: 'Practice', desc: 'You against the goalie with unlimited pucks. No clock, no score to beat.', start: { mode: 'training', drill: null, position: 'C' } },
    { key: 'freeG', icon: '🥅', name: 'Free Practice: Goalie', kind: 'Practice', desc: 'You in net against a bot shooter that keeps coming. Tracks your save %.', start: { mode: 'training', drill: null, position: 'G' } },
  ];
  const cards = DRILLS.map((d) => {
    const r = a.drills[d.id] || { best: 0, medal: 0 };
    return `<button class="drill" data-drill="${d.id}">
      <div class="d-kind">${d.kind}</div>
      <div class="d-top"><span class="ic">${d.icon}</span>${d.name}</div>
      <p>${d.desc}</p>
      <div class="d-foot"><span>${medalDot(r.medal)}Best ${r.best || '—'}</span><span>${medalDot(1)}${d.medals[0]} ${medalDot(2)}${d.medals[1]} ${medalDot(3)}${d.medals[2]}</span></div>
    </button>`;
  });
  const fcards = free.map((f) => `<button class="drill" data-free="${f.key}"><div class="d-kind">${f.kind}</div><div class="d-top"><span class="ic">${f.icon}</span>${f.name}</div><p>${f.desc}</p></button>`);
  $('drillGrid').innerHTML = cards.join('') + fcards.join('');
  $('drillGrid').querySelectorAll('[data-drill]').forEach((b) => (b.onclick = () => startGame({ mode: 'training', drill: b.dataset.drill, position: drillById(b.dataset.drill).id === 'barrage' ? 'G' : 'C' })));
  $('drillGrid').querySelectorAll('[data-free]').forEach((b) => (b.onclick = () => startGame(free.find((f) => f.key === b.dataset.free).start)));
}

// stick shop
const cssHex = (n) => '#' + n.toString(16).padStart(6, '0');
function stickSvg(st) {
  return `<svg viewBox="0 0 240 64"><g transform="rotate(-8 120 32)">
    <rect x="8" y="26" width="168" height="9" rx="3" fill="${cssHex(st.shaft)}" stroke="#000" stroke-opacity=".5"/>
    <rect x="8" y="25" width="26" height="11" rx="3" fill="${cssHex(st.knob)}"/>
    <rect x="86" y="26" width="40" height="9" fill="${cssHex(st.accent)}"/>
    <path d="M170 27 L200 33 Q206 34 206 40 L206 44 L176 36 Z" fill="${cssHex(st.blade)}"/>
    <path d="M196 38 Q228 40 232 48 Q232 56 222 56 L198 54 Q192 50 196 38 Z" fill="${cssHex(st.blade)}" stroke="#000" stroke-opacity=".5"/>
    <path d="M202 42 Q222 44 226 50 L224 52 L203 51 Z" fill="${cssHex(st.tape)}"/>
  </g></svg>`;
}
function renderShop(msg = '') {
  refreshAccount();
  const a = profile.current();
  $('stickGrid').innerHTML = STICKS.map((st) => {
    const own = a.owned.includes(st.id);
    const eq = a.stick === st.id;
    const btn = eq ? '<button disabled>Equipped</button>' : own ? `<button data-eq="${st.id}">Equip</button>` : `<button class="buy" data-buy="${st.id}" ${a.tokens < st.price ? 'disabled' : ''}>Buy · 🪙 ${st.price}</button>`;
    return `<div class="stick${eq ? ' eq' : ''}">${stickSvg(st)}<div class="s-row"><span>${st.name}</span>${btn}</div></div>`;
  }).join('');
  $('shopStatus').textContent = msg;
  $('stickGrid').querySelectorAll('[data-buy]').forEach((b) => {
    b.onclick = () => {
      const st = stickById(b.dataset.buy);
      if (profile.buy(st.id)) {
        audio.play('goal', { home: true });
        renderShop(`You bought the ${st.name}! It's on your stick now.`);
      } else renderShop('Not enough tokens yet.');
    };
  });
  $('stickGrid').querySelectorAll('[data-eq]').forEach((b) => {
    b.onclick = () => {
      profile.equip(b.dataset.eq);
      renderShop(`${stickById(b.dataset.eq).name} equipped.`);
    };
  });
}

// leaderboards
const BOARDS = [
  ['time', 'Time played', fmtTime], ['goals', 'Goals'], ['assists', 'Assists'], ['points', 'Points'], ['shots', 'Shots'],
  ['saves', 'Saves'], ['hits', 'Hits'], ['wins', 'Wins'], ['games', 'Games'], ['golds', 'Gold medals'], ['earned', 'Tokens earned'],
  ...DRILLS.map((d) => ['drill:' + d.id, d.name]),
];
let boardKey = 'time';
let boardScope = 'all';
let tbKey = 'time';
let tbScope = 'all';
const TB_CATS = [['time', 'Time played'], ['goals', 'Goals'], ['points', 'Points'], ['wins', 'Wins'], ['saves', 'Saves'], ['hits', 'Hits']];
const fmtBoard = (key, v) => (key === 'time' ? fmtTime(v) : v.toLocaleString());
function fmtAgo(t) {
  if (!t) return 'Not seen yet';
  const s = (Date.now() - t) / 1000;
  if (s < 3600) return `Seen ${Math.max(1, Math.round(s / 60))} min ago`;
  if (s < 86400) return `Seen ${Math.round(s / 3600)} h ago`;
  return `Seen ${Math.round(s / 86400)} d ago`;
}
function scopeSeg(el, get, set) {
  el.querySelectorAll('button').forEach((b) => {
    b.classList.toggle('on', b.dataset.v === get());
    b.onclick = () => {
      set(b.dataset.v);
      el.querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    };
  });
}
// a leaderboard name cell: name, online dot, ★ for you, + to add as a friend
function nameCell(r) {
  const dot = r.online && !r.me ? '<i class="dot on" title="Online now"></i>' : '';
  const tag = r.me ? ' <span class="you">you</span>' : r.friend ? ' <span class="fr">friend</span>' : r.guest ? ' <span class="small">(guest)</span>' : '';
  const add = r.code && !r.me && !r.friend ? ` <button class="add-fr" data-add="${r.code}" data-name="${escapeHtml(r.name)}" title="Add ${escapeHtml(r.name)} as a friend">+ friend</button>` : '';
  return `${dot}<span class="nm">${escapeHtml(r.name)}</span>${tag}${add}`;
}
function wireAdds(root) {
  root.querySelectorAll('[data-add]').forEach((b) => (b.onclick = (e) => {
    e.stopPropagation();
    profile.addFriend(b.dataset.add, b.dataset.name);
    toastFriend(`${b.dataset.name} added to your friends`);
  }));
}
function renderTitleBoard() {
  $('tbTabs').innerHTML = TB_CATS.map(([k, n]) => `<button role="tab" data-k="${k}" class="${k === tbKey ? 'on' : ''}">${n}</button>`).join('');
  $('tbTabs').querySelectorAll('button').forEach((b) => (b.onclick = () => {
    tbKey = b.dataset.k;
    renderTitleBoard();
  }));
  const rows = social.board(tbKey, { friendsOnly: tbScope === 'friends' });
  const TOP = 8;
  let shown = rows.slice(0, TOP).map((r, i) => [i + 1, r]);
  const mi = rows.findIndex((r) => r.me);
  if (mi >= TOP) shown.push([mi + 1, rows[mi]]);
  $('tbRows').innerHTML = shown.length
    ? shown.map(([n, r], i) => `${i === TOP ? '<li class="gap">⋯</li>' : ''}<li class="${r.me ? 'me' : ''} ${n <= 3 ? 'top' + n : ''}"><span class="rk">${n}</span><span class="who">${nameCell(r)}</span><b>${fmtBoard(tbKey, r.value)}</b></li>`).join('')
    : `<li class="empty">${tbScope === 'friends' ? 'Add friends in PLAY to see them here.' : 'No one yet. Go play!'}</li>`;
  wireAdds($('tbRows'));
  const n = social.playerCount();
  const on = social.board('time').filter((r) => r.online && !r.me).length;
  $('tbCount').textContent = social.socialEnabled() ? (n ? `${n} player${n === 1 ? '' : 's'}${on ? ` · ${on} online` : ''}` : 'Connecting…') : 'This device only';
}
scopeSeg($('tbScope'), () => tbScope, (v) => {
  tbScope = v;
  renderTitleBoard();
});
scopeSeg($('bScope'), () => boardScope, (v) => {
  boardScope = v;
  renderBoards();
});
$('tbAll').onclick = () => {
  boardKey = tbKey;
  boardScope = tbScope;
  scopeSeg($('bScope'), () => boardScope, (v) => {
    boardScope = v;
    renderBoards();
  });
  openPanel('boards');
};

// ---- friends bar (Play hub)
let toastT2 = 0;
function toastFriend(text, undo) {
  const st = $('fbStatus');
  st.classList.remove('err');
  st.textContent = text;
  if (undo) {
    const b = document.createElement('button');
    b.className = 'link-btn';
    b.textContent = 'Undo';
    b.onclick = () => {
      undo();
      st.textContent = '';
    };
    st.append(' ', b);
  }
  clearTimeout(toastT2);
  toastT2 = setTimeout(() => (st.textContent = ''), 6000);
}
function renderFriends() {
  const me = $('fbMe');
  const code = social.myCode();
  if (!social.socialEnabled()) me.innerHTML = '<span class="small">Friends need the game to be opened over https.</span>';
  else if (profile.isGuest()) {
    me.innerHTML = '<button class="ghost-btn" id="fbSign">Sign in to get your friend code</button>';
    $('fbSign').onclick = () => openPanel('account');
  } else if (!code) me.innerHTML = '<span class="small">Making your friend code…</span>';
  else {
    me.innerHTML = `<span class="small">Your code</span> <b class="my-code">${code}</b> <button class="ghost-btn sm" id="fbCopy">Copy</button>`;
    $('fbCopy').onclick = async () => {
      try {
        await navigator.clipboard.writeText(code);
        toastFriend('Code copied. Send it to a friend so they can add you.');
      } catch {
        toastFriend('Your code is ' + code);
      }
    };
  }
  const list = profile.friends().map((f) => {
    const c = social.cardFor(f.code);
    return { ...f, name: (c && c.name) || f.name || 'Code ' + f.code, card: c, online: social.isOnline(f.code) };
  });
  list.sort((a, b) => b.online - a.online || (b.card ? b.card.at : 0) - (a.card ? a.card.at : 0) || a.name.localeCompare(b.name));
  const on = list.filter((f) => f.online).length;
  $('fbOnline').textContent = list.length ? `${on} of ${list.length} online` : '';
  $('fbList').innerHTML = list.length
    ? list.map((f) => {
        const st = f.card ? f.card.stats : null;
        return `<div class="fchip ${f.online ? 'on' : ''}">
          <span class="av" aria-hidden="true">${escapeHtml(f.name.slice(0, 1).toUpperCase())}</span>
          <span class="fi"><b>${escapeHtml(f.name)}</b><small>${f.online ? '<i class="dot on"></i>Online now' : fmtAgo(f.card && f.card.at)}${st ? ` · ⏱ ${fmtTime(st.time)} · 🥅 ${st.goals}` : ''}</small></span>
          <button class="fx" data-rm="${f.code}" title="Remove ${escapeHtml(f.name)}" aria-label="Remove ${escapeHtml(f.name)}">×</button>
        </div>`;
      }).join('')
    : '<p class="small fb-empty">No friends yet. Add someone with their friend code, or hit <b>+ friend</b> next to a name on the leaderboards.</p>';
  $('fbList').querySelectorAll('[data-rm]').forEach((b) => (b.onclick = () => {
    const f = profile.friends().find((x) => x.code === b.dataset.rm);
    profile.removeFriend(b.dataset.rm);
    toastFriend(`Removed ${(f && f.name) || 'friend'}.`, () => profile.addFriend(f.code, f.name));
  }));
}
$('fbAdd').onsubmit = (e) => {
  e.preventDefault();
  const code = social.normCode($('fbCode').value);
  const st = $('fbStatus');
  const err = (t) => {
    st.textContent = t;
    st.classList.add('err');
  };
  if (!social.validCode(code)) return err('Friend codes are 7 letters and numbers, like K7Q2MXA.');
  if (code === social.myCode()) return err("That's your own code. Send it to a friend!");
  if (profile.friends().some((f) => f.code === code)) return err('They are already your friend.');
  const c = social.cardFor(code);
  profile.addFriend(code, c ? c.name : '');
  $('fbCode').value = '';
  toastFriend(c ? `${c.name} added!` : `Added ${code}. They'll show up here once they play.`);
};
const liveRender = () => {
  if (screen === 'title') renderTitleBoard();
  if (screen === 'play') renderFriends();
  if (screen === 'boards') renderBoards();
};
social.onSocial(liveRender);
profile.onChange(liveRender);
setInterval(liveRender, 30000); // "seen x min ago" / online dots age
social.startSocial();
renderTitleBoard();

function renderBoards() {
  $('boardTabs').innerHTML = BOARDS.map(([k, n]) => `<button data-k="${k}" class="${k === boardKey ? 'on' : ''}">${n}</button>`).join('');
  $('boardTabs').querySelectorAll('button').forEach((b) => (b.onclick = () => {
    boardKey = b.dataset.k;
    renderBoards();
  }));
  const def = BOARDS.find((b) => b[0] === boardKey);
  const f = def[2] || ((v) => v);
  $('boardCol').textContent = def[1];
  const rows = social.board(boardKey, { friendsOnly: boardScope === 'friends' }).slice(0, 100);
  $('boardRows').innerHTML = rows.length
    ? rows.map((r, i) => `<tr class="${r.me ? 'me' : ''}"><td>${i + 1}</td><td class="who">${nameCell(r)}</td><td>${f(r.value)}</td></tr>`).join('')
    : `<tr><td colspan="3">${boardScope === 'friends' ? 'No friends yet. Add some in PLAY.' : 'No one yet. Go play!'}</td></tr>`;
  wireAdds($('boardRows'));
  $('bNote').textContent = social.socialEnabled() ? `Ranks every player with an account (${social.playerCount()} so far). Guests only count on their own device.` : 'Ranks the accounts on this device.';
}
function escapeHtml(t) {
  return String(t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
}

// end of a drill
function drillDone(d) {
  if (!game || game.drill !== d) return;
  const r = profile.recordDrill(d.def.id, d.score, d.medal);
  const names = ['No medal', 'Bronze', 'Silver', 'Gold'];
  const icons = ['🏒', '🥉', '🥈', '🥇'];
  $('sumTitle').textContent = d.def.name;
  $('sumScore').innerHTML = '';
  $('sumBody').innerHTML = `<div class="drill-result"><div class="medal-big">${icons[d.medal]}</div>
    <div class="score">${d.score}</div>
    <p><b>${names[d.medal]}</b>${r.upgraded ? ' — new medal!' : ''}${r.newBest ? ' · New personal best!' : ` · Best ${r.best}`}</p>
    <p class="small">${medalDot(1)}${d.def.medals[0]} &nbsp; ${medalDot(2)}${d.def.medals[1]} &nbsp; ${medalDot(3)}${d.def.medals[2]}</p>
    <p class="tok-pill" style="display:inline-block">+${r.tokens} tokens · 🪙 ${profile.current().tokens}</p></div>`;
  const act = $('sumActions');
  act.innerHTML = '';
  const btn = (cls, text, fn) => {
    const b = document.createElement('button');
    b.className = cls;
    b.textContent = text;
    b.onclick = fn;
    act.appendChild(b);
  };
  btn('big-btn', 'TRY AGAIN', () => startGame(lastExtra));
  btn('ghost-btn', 'Training Center', quitToMenu);
  continueFn = () => startGame(lastExtra);
  $('summary').classList.remove('hidden');
}
hooks.drillDone = drillDone;
$('resumeBtn').onclick = () => togglePause(false);
$('quitBtn').onclick = quitToMenu;

let pauseOpen = false;
function togglePause(v) {
  if (!game || game.state === 'gameover') return;
  pauseOpen = v ?? !pauseOpen;
  // online games keep running for everyone else; the menu is just an overlay
  if (!game.online) game.paused = pauseOpen;
  $('pause').classList.toggle('hidden', !pauseOpen);
  $('quitBtn').textContent = party && party.active ? 'Leave party' : 'Quit to menu';
}
let muted = false;
function setMuted(v) {
  muted = v;
  audio.setMuted(muted);
  prefs.muted = muted;
  savePrefs();
  $('sMute').checked = muted;
}
setMuted(prefs.muted);
window.addEventListener('keydown', (e) => {
  if (e.target && e.target.tagName === 'INPUT' && e.target.type !== 'checkbox') return;
  if (keysFor('mute').includes(e.code)) setMuted(!muted);
  if ((e.code === 'Enter' || e.code === 'Space') && continueFn && !$('summary').classList.contains('hidden')) {
    e.preventDefault();
    continueFn();
  }
});

// ------------------------------------------------------------------ online party
let party = null;
let netQueue = [];
let netSendT = 0;
let inputSendT = 0;
let heldPresses = {};
const quietHooks = { message() {}, sound() {}, fx() {}, intermission() {}, gameOver() {} };
const PRESS_KEYS = ['shootPressed', 'passPressed', 'stopPressed', 'switchPressed', 'goaliePressed', 'cyclePressed'];

try {
  $('pName').value = localStorage.getItem('puckbros-name') || '';
} catch (e) {
  /* storage unavailable */
}
const myName = () => {
  const n = ($('pName').value || '').trim().slice(0, 16) || 'Player';
  try {
    localStorage.setItem('puckbros-name', n);
  } catch (e) {
    /* storage unavailable */
  }
  return n;
};
const plainFx = (e) => {
  const o = { type: e.type };
  for (const k of ['x', 'y', 'z', 'vx', 'vz', 'power', 'slap', 'side']) if (typeof e[k] === 'number' || typeof e[k] === 'boolean') o[k] = e[k];
  return o;
};
function currentSettings() {
  return {
    ...settings,
    // training is single player only; parties fall back to 3 v 3
    mode: settings.mode === 'training' ? '3v3' : settings.mode,
    offside: $('rOffside').checked,
    icing: $('rIcing').checked,
    penalties: $('rPenalties').checked,
    autoSwitch: $('rAutoSwitch').checked,
    followPass: $('sFollowPass').checked,
  };
}

// the host shows everything locally and forwards it to the guests
const hostHooks = {
  message: (...a) => {
    showMessage(...a);
    netQueue.push(['m', ...a]);
  },
  sound: (n, o) => {
    hooks.sound(n, o);
    netQueue.push(['s', n, o || null]);
  },
  fx: (e) => {
    fx(e);
    netQueue.push(['f', plainFx(e)]);
  },
  intermission: (g, title, cont) => {
    flushNet();
    party.broadcast({ t: 'inter', title, stats: g.statsData() });
    hooks.intermission(g, title, () => {
      party.broadcast({ t: 'cont' });
      cont();
    });
  },
  gameOver: (g) => {
    flushNet();
    party.broadcast({ t: 'over', stats: g.statsData() });
    hooks.gameOver(g, 'host');
  },
};

function flushNet() {
  if (!party || !party.isHost || !game) return;
  party.broadcast({ t: 's', d: game.snapshot(), ev: netQueue });
  netQueue = [];
}

function netTick(dt, ui) {
  if (party.isHost) {
    netSendT += dt;
    if (netSendT >= 0.05) {
      netSendT = 0;
      flushNet();
    }
    return;
  }
  // guests: send controller state ~30x a second, never dropping a button press
  for (const k of PRESS_KEYS) if (ui[k]) heldPresses[k] = true;
  inputSendT += dt;
  if (inputSendT >= 1 / 30) {
    inputSendT = 0;
    const u = { fwd: ui.fwd, right: ui.right, sprint: ui.sprint, back: ui.back, stop: ui.stop, shoot: ui.shoot, ...heldPresses };
    for (const k of PRESS_KEYS) u[k] = !!u[k];
    party.sendInput(u, { ...basis });
    heldPresses = {};
  }
}

function showPartyPanel(which) {
  if (screen !== 'party') openPanel('party');
  $('partyEntry').classList.toggle('hidden', which !== 'entry');
  $('partyLobby').classList.toggle('hidden', which !== 'lobby');
  $('partyBrowse').classList.toggle('hidden', which !== 'browse');
  if (which === 'browse') openDirectory();
  updatePublishing();
}

// ---- public games directory
let directory = null;
function openDirectory() {
  if (!window.Peer) return;
  if (!directory) directory = new Directory((items) => renderBrowse(items));
  directory.open();
}
// host: keep our listing up to date (only while public, unlocked, not full and in the lobby)
function updatePublishing() {
  const browseOpen = !$('partyBrowse').classList.contains('hidden') && !$('party').classList.contains('hidden');
  const listed = !!(party && party.active && party.isHost && party.isPublic && !party.locked && !party.inGame && party.members.length < party.maxPlayers);
  if (listed) {
    openDirectory();
    directory.publish(party.listing());
  } else if (directory) {
    directory.unpublish();
    if (!browseOpen) directory.close();
  }
}
function renderBrowse(items) {
  if ($('partyBrowse').classList.contains('hidden')) return;
  const esc = (t) => String(t).replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
  const modeName = { '1v1': '1 v 1', '2v2': '2 v 2', '3v3': '3 v 3', shootout: 'Shootout' };
  const list = (items || []).filter((x) => x && x.code && TEAMS[x.home] && TEAMS[x.away]);
  $('pPublicList').innerHTML = list
    .map(
      (x) =>
        `<tr><td>${esc(x.host).slice(0, 40)}</td><td>${modeName[x.mode] || ''} · ${TEAMS[x.home].short} vs ${TEAMS[x.away].short}</td>` +
        `<td>${x.players}/${x.max}</td><td><button class="join-btn" data-code="${esc(x.code)}" ${x.players >= x.max ? 'disabled' : ''}>JOIN</button></td></tr>`
    )
    .join('');
  $('pPublicList').querySelectorAll('.join-btn').forEach((b) => {
    b.onclick = () => {
      $('pCodeIn').value = b.dataset.code;
      showPartyPanel('entry');
      $('pJoinBtn').click();
    };
  });
  setStatus('pBrowseStatus', list.length ? '' : 'No public games right now. Host one and tick "Public" so others can find it!');
}
$('pBrowseBtn').onclick = () => {
  myName();
  setStatus('pBrowseStatus', 'Looking for games…');
  $('pPublicList').innerHTML = '';
  showPartyPanel('browse');
};
$('pBrowseBack').onclick = () => showPartyPanel('entry');
$('pPublic').onchange = () => party && party.isHost && party.setPublic($('pPublic').checked);
$('pLocked').onchange = () => party && party.isHost && party.setLocked($('pLocked').checked);
function setStatus(id, text, err = false) {
  $(id).textContent = text || '';
  $(id).classList.toggle('err', !!err);
}

function withStick(p) {
  p.stick = profile.current().stick;
  return p;
}
function makeParty() {
  return withStick(new Party({
    lobby: () => renderLobby(),
    start: (s) => guestStart(s),
    snap: (d, ev) => {
      if (!game || !game.replica) return;
      game.applySnapshot(d);
      for (const e of ev || []) {
        if (e[0] === 'm') showMessage(e[1], e[2], e[3], e[4]);
        else if (e[0] === 's') hooks.sound(e[1], e[2]);
        else if (e[0] === 'f') fx(e[1]);
      }
    },
    inter: (title, stats) => {
      if (!game) return;
      game.applyStats(stats);
      hooks.intermission(game, title, null);
    },
    cont: () => {
      continueFn = null;
      $('summary').classList.add('hidden');
    },
    over: (stats) => {
      if (!game) return;
      game.applyStats(stats);
      game.state = 'gameover';
      hooks.gameOver(game, 'guest');
    },
    toLobby: () => {
      disposeGame();
      showPartyPanel('lobby');
      renderLobby();
    },
    input: (id, u, b) => {
      if (!game) return;
      const h = game.humans.find((x) => x.id === id);
      if (!h) return;
      // keep presses that have not been applied yet
      const prev = h.ui || {};
      for (const k of PRESS_KEYS) u[k] = !!(u[k] || prev[k]);
      h.ui = u;
      h.basis = b;
    },
    left: (id, m) => {
      if (!game) return;
      const h = game.humans.find((x) => x.id === id);
      if (h) {
        game.setControlFor(h, null);
        game.humans.splice(game.humans.indexOf(h), 1);
        hostHooks.message('', `${m ? m.name : 'A player'} left — a bot takes over`, '#fff', 2.5);
      }
    },
    closed: (why) => {
      disposeGame();
      party = null;
      showPartyPanel('entry');
      setStatus('pStatus', why, true);
    },
    error: (e) => console.warn('party error', e),
  }));
}

function disposeGame() {
  if (game) game.dispose();
  game = null;
  pauseOpen = false;
  for (const sp of nameTags.values()) scene.remove(sp);
  nameTags.clear();
  $('pause').classList.add('hidden');
  $('summary').classList.add('hidden');
  $('hud').classList.add('hidden');
}

function leaveParty() {
  if (directory) directory.unpublish();
  if (party) party.leave();
  party = null;
  updatePublishing();
  disposeGame();
  openPanel('play', null);
}

function backToLobby() {
  if (!party || !party.isHost) return;
  party.inGame = false;
  disposeGame();
  party.broadcast({ t: 'toLobby' });
  party.setSettings(currentSettings());
  showPartyPanel('lobby');
  renderLobby();
}

$('partyBtn').onclick = () => {
  warmUp();
  audio.init();
  showPartyPanel('entry');
  setStatus('pStatus', '');
};
$('pBackBtn').onclick = () => {
  if (directory) directory.close();
  openPanel('play', null);
};
$('pBackArrow').onclick = () => $('pBackBtn').click();
$('pHostBtn').onclick = async () => {
  if (!window.Peer) return setStatus('pStatus', 'Online play could not load. Check your connection and reload the page.', true);
  audio.init();
  setStatus('pStatus', 'Creating party…');
  party = makeParty();
  try {
    await party.host(myName());
    party.setSettings(currentSettings());
    showPartyPanel('lobby');
    renderLobby();
  } catch (e) {
    party = null;
    const why = e.type || e.message;
    const msg = why === 'browser-incompatible'
      ? "This browser can't play online. Try Chrome, Edge or Firefox."
      : ['network', 'server-error', 'socket-error', 'socket-closed', 'timeout'].includes(why)
        ? "Couldn't reach the online party server. Your Wi-Fi may block it (school Wi-Fi often does), or it's busy for a moment. Try again, or try another network."
        : "Couldn't create a party. Try again in a moment.";
    setStatus('pStatus', msg + ' (' + why + ')', true);
  }
};
$('pJoinBtn').onclick = async () => {
  if (!window.Peer) return setStatus('pStatus', 'Online play could not load. Check your connection and reload the page.', true);
  const code = ($('pCodeIn').value || '').trim().toUpperCase();
  if (code.length !== 5) return setStatus('pStatus', 'Party codes are 5 letters.', true);
  audio.init();
  setStatus('pStatus', 'Joining ' + code + '…');
  party = makeParty();
  try {
    await party.join(code, myName());
    showPartyPanel('lobby');
    renderLobby();
  } catch (e) {
    party = null;
    setStatus('pStatus', e.message, true);
  }
};
$('pCodeIn').addEventListener('keydown', (e) => {
  if (e.code === 'Enter') $('pJoinBtn').click();
});
$('pLeaveBtn').onclick = leaveParty;
// address friends on the same network should open (lan-server.js)
function lanUrl() {
  if (!lanInfo) return null;
  const local = /^(localhost|127\.|\[?::1)/.test(location.hostname);
  return local && lanInfo.urls && lanInfo.urls.length ? lanInfo.urls[0] : location.origin + '/';
}
detectLan().then((info) => {
  if (!info) {
    $('pLanNote').innerHTML = '🏠 Same Wi-Fi with no internet? Run the free <a href="https://github.com/leviduntsch87/PuckBros#local-network-party-same-wi-fi-no-internet-needed" target="_blank" rel="noopener">local party server</a> on one computer.';
    $('pLanNote').classList.add('lan-off');
    $('pLanNote').classList.remove('hidden');
    return;
  }
  const html = `🏠 <b>Local network mode.</b> Friends on the same Wi-Fi open <b>${lanUrl()}</b> and join with your code — no internet needed.`;
  for (const id of ['pLanNote', 'pLanLobby']) {
    $(id).innerHTML = html;
    $(id).classList.remove('hidden');
  }
});
$('pCopyBtn').onclick = async () => {
  const u = new URL(lanUrl() || location.href);
  u.searchParams.set('party', party.code);
  try {
    await navigator.clipboard.writeText(u.toString());
    setStatus('pLobbyStatus', 'Invite link copied — send it to your friends!');
  } catch (e) {
    setStatus('pLobbyStatus', 'Invite link: ' + u.toString());
  }
};
document.querySelectorAll('#pModeSeg button').forEach((b) => {
  b.onclick = () => {
    if (!party || !party.isHost) return;
    settings.mode = b.dataset.v;
    document.querySelectorAll('.seg[data-key="mode"] button').forEach((x) => x.classList.toggle('on', x.dataset.v === settings.mode));
    renderPositions();
    party.setSettings(currentSettings());
    renderLobby();
  };
});
$('pStartBtn').onclick = () => {
  if (party && party.isHost) hostStart();
};

function renderLobby() {
  if (!party) return;
  const s = party.settings || currentSettings();
  const mode = s.mode;
  const positions = POSITIONS[mode];
  $('pCode').textContent = party.code;
  const t0 = TEAMS[s.home];
  const t1 = TEAMS[s.away];
  const diffName = { easy: 'Rookie', normal: 'Pro', hard: 'All-Star' }[s.difficulty];
  $('pSummary').textContent =
    `${t0.name} vs ${t1.name} · ` +
    (mode === 'shootout' ? 'Shootout' : `${mode.replace('v', ' v ')} · ${Math.round(s.periodLen / 60)} min periods · ${diffName} bots`);
  document.querySelectorAll('#pModeSeg button').forEach((b) => {
    b.classList.toggle('on', b.dataset.v === mode);
    b.disabled = !party.isHost;
  });
  // my own row: make sure I have a valid position
  const me = party.members.find((m) => m.id === party.myId);
  if (me && !positions.some(([v]) => v === me.pos)) {
    const taken = party.members.filter((m) => m !== me && m.team === me.team).map((m) => m.pos);
    const free = positions.find(([v]) => !taken.includes(v)) || positions[0];
    party.pick(me.team, free[0]);
    return;
  }
  const rows = party.members
    .map((m) => {
      const mine = m.id === party.myId;
      const tags = (m.host ? '<span class="tagpill">HOST</span>' : '') + (mine ? '<span class="tagpill you">YOU</span>' : '');
      const teamSel = mine
        ? `<select data-k="team">${[t0, t1].map((t, i) => `<option value="${i}" ${m.team === i ? 'selected' : ''}>${t.name}</option>`).join('')}</select>`
        : `<span style="color:${hex(TEAMS[m.team === 0 ? s.home : s.away].primary)}">${(m.team === 0 ? t0 : t1).name}</span>`;
      const posLabel = (positions.find(([v]) => v === m.pos) || ['', '—'])[1];
      const posSel = mine
        ? `<select data-k="pos">${positions.map(([v, l]) => `<option value="${v}" ${m.pos === v ? 'selected' : ''}>${l}</option>`).join('')}</select>`
        : posLabel;
      const esc = m.name.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]);
      const kick = party.isHost && !mine ? `<button class="kick-btn" data-kick="${m.id}">Kick</button>` : '';
      return `<tr><td>${esc}${tags}</td><td>${teamSel}</td><td>${posSel}</td><td>${kick}</td></tr>`;
    })
    .join('');
  $('pMembers').innerHTML = rows;
  $('pMembers').querySelectorAll('.kick-btn').forEach((b) => {
    b.onclick = () => party.kick(b.dataset.kick);
  });
  $('pHostToggles').classList.toggle('hidden', !party.isHost);
  $('pPublic').checked = party.isPublic;
  $('pLocked').checked = party.locked;
  $('pAccess').textContent = party.locked
    ? '🔒 This party is locked — nobody new can join.'
    : party.isPublic
      ? '🌐 Public — anyone can find this party in "Find public games".'
      : '🔑 Private — only people with the code or invite link can join.';
  updatePublishing();
  $('pMembers').querySelectorAll('select').forEach((sel) => {
    sel.onchange = () => {
      const me2 = party.members.find((m) => m.id === party.myId);
      if (sel.dataset.k === 'team') party.pick(Number(sel.value), me2.pos);
      else party.pick(me2.team, sel.value);
    };
  });
  const size = mode === '1v1' ? 1 : mode === '2v2' ? 2 : 3;
  const note = [0, 1]
    .map((t) => {
      const n = party.members.filter((m) => m.team === t).length;
      const bots = Math.max(0, size + (mode === 'shootout' ? 0 : 1) - n);
      return `${(t === 0 ? t0 : t1).short}: ${n} player${n === 1 ? '' : 's'} + ${bots} bot${bots === 1 ? '' : 's'}`;
    })
    .join(' · ');
  $('pBotsNote').textContent = `${note}. Bots fill every empty spot (goalies included).`;
  $('pStartBtn').classList.toggle('hidden', !party.isHost);
  if (!party.isHost) setStatus('pLobbyStatus', 'Waiting for the host to start the game…');
  else if (!$('pLobbyStatus').textContent.startsWith('Invite')) setStatus('pLobbyStatus', party.members.length > 1 ? '' : 'Share the code or invite link with your friends.');
}

function hostStart() {
  audio.init();
  // make sure the keyboard drives the game, not a lobby dropdown
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  const s = currentSettings();
  const positions = POSITIONS[s.mode];
  const humans = party.members.map((m) => ({ id: m.id, name: m.name, team: m.team, pos: positions.some(([v]) => v === m.pos) ? m.pos : positions[0][0], stick: stickById(m.stick) }));
  disposeGame();
  game = new Game(scene, { ...s, online: true, humans, localId: 'host' }, hostHooks);
  party.inGame = true;
  updatePublishing();
  netQueue = [];
  party.broadcast({ t: 'start', settings: { ...s, online: true, humans, roster: game.rosterData() } });
  hideScreens();
  $('hud').classList.remove('hidden');
  game.start();
  snapCamera = true;
}

function guestStart(s) {
  audio.init();
  // make sure the keyboard drives the game, not a lobby dropdown
  if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
  disposeGame();
  game = new Game(scene, { ...s, localId: party.myId }, quietHooks);
  game.replica = true;
  hideScreens();
  $('hud').classList.remove('hidden');
  snapCamera = true;
}

// names floating over your friends' players
const nameTags = new Map();
function makeNameTag(name, color) {
  const c = document.createElement('canvas');
  c.width = 256;
  c.height = 64;
  const ctx = c.getContext('2d');
  ctx.font = '800 30px Inter, Arial, sans-serif';
  const w = Math.min(244, ctx.measureText(name).width + 28);
  ctx.fillStyle = 'rgba(0,0,0,0.6)';
  ctx.beginPath();
  ctx.roundRect((256 - w) / 2, 8, w, 46, 14);
  ctx.fill();
  ctx.strokeStyle = color;
  ctx.lineWidth = 4;
  ctx.stroke();
  ctx.fillStyle = '#fff';
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(name, 128, 32, 230);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  const sp = new THREE.Sprite(new THREE.SpriteMaterial({ map: tex, depthTest: false, transparent: true }));
  sp.scale.set(1.6, 0.4, 1);
  sp.renderOrder = 10;
  return sp;
}
function updateNameTags() {
  const want = new Set();
  if (game && game.online) {
    for (const h of game.humans) {
      const e = h.entity;
      if (h === game.local || !e || !e.visible) continue;
      want.add(h.id);
      let sp = nameTags.get(h.id);
      if (!sp) {
        sp = makeNameTag(h.name, hex(game.teams[h.team].primary));
        scene.add(sp);
        nameTags.set(h.id, sp);
      }
      sp.visible = true;
      sp.position.set(e.x, e.isGoalie ? 2.0 : 2.15, e.z);
    }
  }
  for (const [id, sp] of nameTags) if (!want.has(id)) sp.visible = false;
}

// opening an invite link drops you straight into the join screen
{
  const code = new URLSearchParams(location.search).get('party');
  if (code) {
    $('pCodeIn').value = code.toUpperCase().slice(0, 5);
    detectLan().then(() => warmUp());
    showPartyPanel('entry');
    setStatus('pStatus', 'Enter your name and press JOIN.');
  }
}

// ------------------------------------------------------------------ camera
const camPos = new THREE.Vector3(0, 14, 26);
const camLook = new THREE.Vector3();
let snapCamera = true;
const basis = { fx: 0, fz: -1, rx: 1, rz: 0 };

let camOverride = null;
function updateCamera(dt) {
  if (camOverride) {
    camera.position.set(...camOverride.pos);
    camera.lookAt(...camOverride.look);
    return;
  }
  const tgtPos = new THREE.Vector3();
  const tgtLook = new THREE.Vector3();
  if (!game) {
    // menu: slow orbit
    const t = performance.now() * 0.00006;
    tgtPos.set(Math.sin(t) * 34, 16, Math.cos(t) * 26);
    tgtLook.set(0, 0, 0);
  } else {
    // follow where things are drawn (interpolated between physics steps)
    const rp = (e) => ({ x: e.rx !== undefined ? e.rx : e.x, z: e.rz !== undefined ? e.rz : e.z });
    const p = rp(game.puck);
    const c0 = game.controlled;
    const c = c0 ? Object.assign(rp(c0), { visible: c0.visible, isGoalie: c0.isGoalie, netSide: c0.netSide }) : null;
    // drills without a puck in play (speed lap) follow the skater instead
    const pw = game.drill && game.drill.noPuck ? 0 : 0.65;
    const fxp = c && c.visible ? p.x * pw + c.x * (1 - pw) : p.x;
    const fzp = c && c.visible ? p.z * pw + c.z * (1 - pw) : p.z;
    const so = game.state.startsWith('so_');
    let mode = camMode;
    if (so) mode = 1;
    if (game.replay.active || game.replayShown) {
      // replay camera: low and close, looking at the net the puck is near
      const sd = Math.sign(p.x) || 1;
      tgtPos.set(clamp(p.x, -26, 26) - sd * 6, 3.0, p.z * 0.6 + 6.2);
      tgtLook.set(p.x + sd * 1.2, 0.5, p.z * 0.85);
    } else if (mode === 0) {
      const x = clamp(fxp, -23, 23);
      tgtPos.set(x * 0.94, 9.8, 16.5 + fzp * 0.12);
      tgtLook.set(x, 0, fzp * 0.45 - 1.2);
    } else if (mode === 1) {
      if (c && c.isGoalie) {
        const s = c.netSide;
        tgtPos.set(s * (RINK.GOAL_X + 4.5), 4.6, c.z * 0.5);
        tgtLook.set(s * (RINK.GOAL_X - 5.5), 0, c.z * 0.5 + (p.z - c.z) * 0.2);
      } else {
        const who = c && c.visible ? c : p;
        const a = game.attackDir[game.userTeam];
        tgtPos.set(who.x - a * 9.5, 6.2, who.z * 0.85);
        tgtLook.set(who.x + a * 7, 0.6, who.z * 0.9);
      }
    } else {
      tgtPos.set(clamp(fxp, -16, 16), 36, 12);
      tgtLook.set(clamp(fxp, -16, 16), 0, 0);
    }
  }
  const k = snapCamera ? 1 : 1 - Math.exp(-dt * 4.5);
  camPos.lerp(tgtPos, k);
  camLook.lerp(tgtLook, k);
  snapCamera = false;
  camera.position.copy(camPos);
  camera.lookAt(camLook);
  // movement basis on the ice from the camera
  const f = new THREE.Vector3();
  camera.getWorldDirection(f);
  f.y = 0;
  f.normalize();
  basis.fx = f.x;
  basis.fz = f.z;
  basis.rx = -f.z;
  basis.rz = f.x;
}

// ------------------------------------------------------------------ HUD
const minimap = $('minimap');
const mctx = minimap.getContext('2d');
const rinkPts = roundedRectPoints(RINK.HL, RINK.HW, RINK.CR, 8);
function drawMinimap(g) {
  const W = minimap.width;
  const H = minimap.height;
  const s = (W - 12) / (2 * RINK.HL);
  const X = (x) => W / 2 + x * s;
  const Z = (z) => H / 2 + z * s;
  mctx.clearRect(0, 0, W, H);
  mctx.beginPath();
  rinkPts.forEach((p, i) => (i ? mctx.lineTo(X(p[0]), Z(p[1])) : mctx.moveTo(X(p[0]), Z(p[1]))));
  mctx.closePath();
  mctx.fillStyle = 'rgba(235,245,255,0.9)';
  mctx.fill();
  mctx.lineWidth = 2;
  mctx.strokeStyle = '#1565c0';
  mctx.stroke();
  const vline = (x, c, w) => {
    mctx.fillStyle = c;
    mctx.fillRect(X(x) - w / 2, Z(-RINK.HW) + 1, w, (2 * RINK.HW) * s - 2);
  };
  vline(0, '#c8102e', 2);
  vline(RINK.BLUE_X, '#0033a0', 2);
  vline(-RINK.BLUE_X, '#0033a0', 2);
  vline(RINK.GOAL_X, '#c8102e', 1);
  vline(-RINK.GOAL_X, '#c8102e', 1);
  const dot = (x, z, r, fill, stroke) => {
    mctx.beginPath();
    mctx.arc(X(x), Z(z), r, 0, Math.PI * 2);
    mctx.fillStyle = fill;
    mctx.fill();
    if (stroke) {
      mctx.lineWidth = 2;
      mctx.strokeStyle = stroke;
      mctx.stroke();
    }
  };
  for (const gk of g.goalies) if (gk.visible) dot(gk.x, gk.z, 4, hex(g.teams[gk.team].primary), '#000');
  for (const sk of g.skaters) {
    if (!sk.onIce()) continue;
    dot(sk.x, sk.z, 4.5, hex(g.teams[sk.team].primary), sk.controlled ? '#ffeb3b' : 'rgba(0,0,0,0.6)');
  }
  if (g.controlled && g.controlled.isGoalie) dot(g.controlled.x, g.controlled.z, 6, 'rgba(0,0,0,0)', '#ffeb3b');
  dot(g.puck.x, g.puck.z, 2.5, '#000');
}

const hudCache = {};
function setText(id, v) {
  if (hudCache[id] !== v) {
    hudCache[id] = v;
    $(id).textContent = v;
  }
}
let lastCtl = null;
let toastT = 0;
function updateHUD(g) {
  const h = g.hud();
  // drills get their own panel instead of the scoreboard
  const d = g.drill;
  $('drillHud').classList.toggle('hidden', !d);
  $('scorebug').classList.toggle('hidden', !!d);
  $('subbug').classList.toggle('hidden', !!d);
  if (d) {
    const dh = d.hud();
    const el = $('drillHud');
    el.querySelector('.dh-title').textContent = dh.title;
    el.querySelector('.dh-time').textContent = '⏱ ' + dh.time;
    el.querySelector('.dh-score').textContent = dh.score + ' pts';
    el.querySelector('.dh-info').textContent = dh.info;
    el.querySelector('.dh-medals').innerHTML = `🥉 ${dh.medals[0]} · 🥈 ${dh.medals[1]} · 🥇 ${dh.medals[2]}`;
  }
  // FIFA-style switch: say who you have now
  const nowCtl = g.controlled;
  if (nowCtl !== lastCtl) {
    if (nowCtl && lastCtl && !g.training) {
      $('switchToast').textContent = nowCtl.isGoalie ? `🎮 Now controlling: Goalie ${nowCtl.name}` : `🎮 Now controlling: #${nowCtl.number} ${nowCtl.name} (${nowCtl.role})`;
      $('switchToast').classList.remove('hidden');
      toastT = 1.6;
    }
    lastCtl = nowCtl;
  }
  const home = $('hudHome');
  const away = $('hudAway');
  home.querySelector('.abbr').textContent = h.teams[0].short;
  home.querySelector('.abbr').style.background = hex(h.teams[0].primary);
  away.querySelector('.abbr').textContent = h.teams[1].short;
  away.querySelector('.abbr').style.background = hex(h.teams[1].primary);
  home.querySelector('.score').textContent = h.score[0];
  away.querySelector('.score').textContent = h.score[1];
  setText('hudPeriod', h.period);
  setText('hudClock', h.clock || '—');
  setText('hudShots', `SOG ${h.shots[0]} – ${h.shots[1]}`);
  let pp = '';
  const n0 = h.penalties[0].length;
  const n1 = h.penalties[1].length;
  if (n0 || n1) {
    const parts = [];
    if (n1 > n0) parts.push(`${h.teams[0].short} POWER PLAY`);
    if (n0 > n1) parts.push(`${h.teams[1].short} POWER PLAY`);
    for (let t = 0; t < 2; t++) for (const p of h.penalties[t]) parts.push(`${h.teams[t].short} #${p.num} ${p.time}`);
    pp = parts.join(' · ');
  }
  if (h.delayed) pp = (pp ? pp + ' · ' : '') + `DELAYED PENALTY ${h.delayed}`;
  setText('hudPP', pp);

  const st = $('soTrack');
  if (h.so) {
    st.classList.remove('hidden');
    const rows = [0, 1]
      .map((t) => {
        const r = h.so[t];
        const total = Math.max(3, h.so[0].length, h.so[1].length);
        let dots = '';
        for (let i = 0; i < total; i++) dots += `<span class="d ${r[i] === undefined ? '' : r[i] ? 'y' : 'n'}"></span>`;
        return `<div class="row"><b style="color:${hex(h.teams[t].primary)}">${h.teams[t].short}</b>${dots}</div>`;
      })
      .join('');
    if (st.innerHTML !== rows) st.innerHTML = rows;
  } else st.classList.add('hidden');

  const c = h.controlled;
  if (c) {
    const pos = c.isGoalie ? 'Goalie' : { C: 'Center', W: 'Wing', D: 'Defense', F: 'Forward' }[c.role] || 'Skater';
    setText('pcName', `#${c.number} ${c.name} · ${pos}`);
    $('stamina').style.width = `${Math.round((c.isGoalie ? 1 : c.stamina) * 100)}%`;
    $('stamina').style.background = !c.isGoalie && c.stamina < 0.25 ? '#ff7043' : '#4fc3f7';
    $('power').style.width = `${Math.round((c.isGoalie ? 0 : Math.max(c.charge, c.anim.windup * 0)) * 100)}%`;
  }
  drawMinimap(g);
}

// ------------------------------------------------------------------ loop
let last = performance.now();
let first = true;
let replayClick = false;
$('view').addEventListener('pointerdown', () => {
  if (game && game.replay.active) replayClick = true;
});

function frame(now) {
  const dt = Math.min(0.05, (now - last) / 1000);
  last = now;
  const ui = input.poll();
  sprayBudget = 6;

  if (game) {
    // goal replays: Space, Enter, pass or a click skips (the host decides online)
    const inReplay = game.replay.active || game.replayShown;
    if (inReplay && !pauseOpen && (ui.shootPressed || ui.passPressed || input.hit('Enter') || replayClick)) {
      if (game.replay.active) game.skipReplay();
    }
    replayClick = false;
    $('replayBadge').classList.toggle('hidden', !inReplay);
    $('msg').style.visibility = inReplay ? 'hidden' : '';
    if (inReplay) $('replaySkip').textContent = game.replica ? 'The host can skip' : `Press ${keyLabel('shoot')} or click to skip`;
    // while settings/help are open over the pause menu, the pause key doesn't fight them
    if (ui.pausePressed && !screen) togglePause();
    if (ui.cameraPressed) {
      camMode = (camMode + 1) % CAM_MODES.length;
      showMessage('', `Camera: ${CAM_MODES[camMode]}`, '#fff', 1.2);
    }
    game.update(game.paused ? 0 : dt, ui, basis);
    if (party && party.active && game) netTick(dt, ui);
    if (!game) {
      requestAnimationFrame(frame);
      return;
    }
    audio.setCrowd(game.excitement);
    arena.crowd.update(now / 1000, game.excitement);
    const h = game.hud();
    arena.jumbo.draw({
      home: h.teams[0].short,
      away: h.teams[1].short,
      homeColor: hex(h.teams[0].primary),
      awayColor: hex(h.teams[1].primary),
      hs: h.score[0],
      as: h.score[1],
      clock: h.clock ? h.clock.split('.')[0] : 'SO',
      period: h.period,
      flash: game.state === 'goal' ? 'GOAL!!!' : h.penalties[0].length + h.penalties[1].length ? 'POWER PLAY' : '',
      flashColor: game.state === 'goal' ? '#ffd54f' : '#4fc3f7',
    });
    updateHUD(game);
  } else {
    arena.crowd.update(now / 1000, 0);
    arena.jumbo.draw({ home: 'PUCK', away: 'BROS', homeColor: '#f26b1d', awayColor: '#2a7de1', hs: 0, as: 0, clock: 'READY', period: 'WELCOME', flash: '' });
  }
  if (msgTimer > 0) {
    msgTimer -= dt;
    if (msgTimer <= 0) $('msg').classList.remove('show');
  }
  if (toastT > 0) {
    toastT -= dt;
    if (toastT <= 0) $('switchToast').classList.add('hidden');
  }
  if (game && !game.paused && !pauseOpen && game.state !== 'gameover' && game.state !== 'drill_done' && game.state !== 'intermission') profile.addTime(dt);
  updateParticles(dt);
  updateMarker(now / 1000);
  updateAimTarget(now / 1000);
  updateGoalFx(dt, now / 1000);
  updateGoalLamp(dt, now / 1000);
  // replays play back in slow motion, so the net wobbles at the replay's pace
  arena.updateNets(game ? game.puck : null, game && game.replay.active ? dt * (game.replay.rate || 1) : dt);
  updateNameTags();
  updateCamera(dt);
  arena.jumboGroup.visible = !(game && camMode === 2);
  renderer.render(scene, camera);
  if (first) {
    first = false;
    $('loading').classList.add('hidden');
  }
  requestAnimationFrame(frame);
}
requestAnimationFrame(frame);

// for debugging / automated tests
window.__puck = { get game() { return game; }, get party() { return party; }, startGame, settings, setCam: (m) => { camMode = m; }, camOverride: (o) => { camOverride = o; }, get scene() { return scene; }, render: () => { updateCamera(0.016); renderer.render(scene, camera); } };
