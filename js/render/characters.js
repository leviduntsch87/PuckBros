import * as THREE from '../../vendor/three.module.js';
import { clamp, lerp, PUCK } from '../core/constants.js';
import { STICKS } from '../core/gear.js';
import { Rig } from './rig.js';
import { instantiate, loadPlayerModels, playerModelsReady } from './players.js';

// Hockey players: Blender-built rigged models (tools/blender/build_players.py) posed
// every frame from the simulation. Skating, stickhandling and shooting are solved
// here so the stick blade always sits exactly where the physics puts it; the
// celebration, the fall and the goalie's butterfly are clips authored in Blender.
//
// Local frame of every character: +Z forward, +X the character's left, Y up.

// Life size: the models are ~1.85 m players on a regulation rink with 4 ft nets.
export const SKATER_SCALE = 1.12;
export const GOALIE_SCALE = 1.05;
// top hand target (model space, relative to the hips; x toward the off side)
const TOP_X = 0.18;
const TOP_Y = 0.04;
const TOP_Z = 0.06;
// bottom-hand reach: shoulders turn toward the stick (KT), and that clavicle rolls
// forward (KY) and drops (KR)
const KT = 0.45;
const KY = 0.3;
const KR = 0.15;
// share of the upper arm's roll moved down to the elbow (see Rig.untwist)
const UNTWIST = 0.6;
const qChest = new THREE.Quaternion();
const qb = new THREE.Quaternion();

// Where the glove's fist closes, from the wrist (see GS and GRIP in build_players.py):
// along the hand and toward the palm. The stick shaft runs through this point.
const GLOVE_GS = 1.15;
const GRIP_ALONG = 0.08 * GLOVE_GS;
const GRIP_PALM = 0.026 * GLOVE_GS;
export const loadCharacters = loadPlayerModels;
export const charactersReady = playerModelsReady;

const smooth = (a, b, x) => {
  const t = clamp((x - a) / (b - a), 0, 1);
  return t * t * (3 - 2 * t);
};
const damp = (cur, target, rate, dt) => lerp(cur, target, 1 - Math.exp(-rate * dt));

const X = new THREE.Vector3(1, 0, 0);
const Y = new THREE.Vector3(0, 1, 0);
const Z = new THREE.Vector3(0, 0, 1);
const LIE = (3 * Math.PI) / 4; // 135 degrees between shaft and blade

// scratch
const q1 = new THREE.Quaternion();
const q2 = new THREE.Quaternion();
const q3 = new THREE.Quaternion();
const v1 = new THREE.Vector3();
const v2 = new THREE.Vector3();
const v3 = new THREE.Vector3();
const m4 = new THREE.Matrix4();
const m4b = new THREE.Matrix4();

function yawPitch(out, yaw, pitch, roll = 0) {
  q2.setFromAxisAngle(X, pitch);
  q3.setFromAxisAngle(Z, roll);
  return out.setFromAxisAngle(Y, yaw).multiply(q2).multiply(q3);
}

// Leaf bones have no child to point at; their rest directions match the Blender script.
function leafDirs(rigRoot) {
  const dirs = { head: new THREE.Vector3(0, 1, 0), foot_L: new THREE.Vector3(0, -0.095, 0.17), foot_R: new THREE.Vector3(0, -0.095, 0.17) };
  return dirs;
}

// Shared setup for skaters and goalies.
function makeBody(kind, team, opts) {
  const inst = instantiate(kind, team, opts);
  const root = new THREE.Group();
  root.add(inst.scene);
  inst.scene.updateMatrixWorld(true);
  const rig = new Rig(inst.armature, leafDirs());
  // hands: rest direction continues the forearm; grip axis = forward, square to it
  for (const n of ['L', 'R']) {
    const r = rig.rest['hand_' + n];
    r.dir = rig.rest['hand_' + n].msp.clone().sub(rig.rest['forearm_' + n].msp).normalize();
    r.grip = Z.clone().addScaledVector(r.dir, -r.dir.z).normalize();
    r.palm = new THREE.Vector3().crossVectors(r.dir, r.grip).multiplyScalar(n === 'L' ? 1 : -1);
    // fist centre in the hand bone's own frame
    const gcRest = r.msp.clone().addScaledVector(r.dir, GRIP_ALONG).addScaledVector(r.palm, GRIP_PALM);
    r.gripLocal = gcRest.sub(r.msp).applyQuaternion(r.msq.clone().invert());
  }
  // The stick is drawn from its own frame (heel at the origin, blade along +x, forehand
  // +z). Keep it under the armature so gameplay can place it directly; clips move the
  // 'stick' bone, and `offset` maps that bone onto the stick.
  let stickOffset = null;
  if (inst.stick) {
    const inv = m4.copy(inst.armature.matrixWorld).invert();
    const stickMS = new THREE.Matrix4().multiplyMatrices(inv, inst.stick.matrixWorld);
    const boneMS = new THREE.Matrix4().multiplyMatrices(inv, rig.bones.stick.matrixWorld);
    stickOffset = boneMS.invert().multiply(stickMS);
    inst.armature.add(inst.stick);
    inst.stick.matrixAutoUpdate = false;
    inst.stick.matrix.copy(stickMS);
  }
  return { inst, root, rig, stickOffset };
}

// Sample a Blender clip at time t (seconds) into the rig, returning a pose snapshot.
// The tracks are evaluated directly rather than through AnimationMixer: the mixer
// only writes a bone when its value changed since the last update, and the rig is
// reset to rest every frame, so a clip held on one frame (a goalie staying down in
// the butterfly, a celebration's last beat) would snap back to the rest pose.
function sampleClip(body, name, t, out) {
  const { inst, rig } = body;
  const a = inst.actions[name];
  if (!a) return null;
  body.clipTracks ||= {};
  let tracks = body.clipTracks[name];
  if (!tracks) {
    tracks = [];
    for (const tr of a.getClip().tracks) {
      const dot = tr.name.lastIndexOf('.');
      const bone = rig.bones[tr.name.slice(0, dot)];
      const prop = tr.name.slice(dot + 1);
      if (!bone || (prop !== 'quaternion' && prop !== 'position')) continue;
      tracks.push({ bone, prop, interp: tr.createInterpolant() });
    }
    body.clipTracks[name] = tracks;
  }
  const time = clamp(t, 0, a.getClip().duration);
  for (const k of tracks) {
    const v = k.interp.evaluate(time);
    if (k.prop === 'quaternion') k.bone.quaternion.set(v[0], v[1], v[2], v[3]).normalize();
    else k.bone.position.set(v[0], v[1], v[2]);
  }
  rig.refreshAll();
  return rig.snapshot(out);
}

// Place a rigid stick: blade heel at `heel`, shaft running toward `u`, forehand facing nf.
// h = +1 for a left shot (the modelled stick), -1 mirrors it for a right shot.
function stickMatrix(out, heel, b, nf, h) {
  v3.crossVectors(nf, b).multiplyScalar(h);
  return out.makeBasis(b, v3, nf).setPosition(heel);
}

// ------------------------------------------------------------------ skater

const STICK_LEN = 1.29; // heel to knob, model units (matches the Blender stick)
const BLADE_MID = 0.15;

export function createSkaterModel(team, number, leftShot, stickStyle = null) {
  const body = makeBody('skater', team, { number, stick: stickStyle || STICKS[0] });
  const { inst, root, rig } = body;
  const side = leftShot ? 1 : -1; // blade side in local x
  const h = side; // stick handedness
  const top = side > 0 ? 'R' : 'L'; // top hand holds the knob, opposite the blade
  const bot = side > 0 ? 'L' : 'R';
  const sTop = top === 'L' ? 1 : -1;
  const sBot = -sTop;

  const st = {
    celebT: 0,
    downT: 0,
    celebClock: 0,
    backT: 0,
    bank: 0,
    // smoothed copies of the game's animation switches (they can flip in one frame)
    w: 0,
    fol: 0,
    stop: 0,
    ss: 1,
    pk: 0,
    th: 0,
    slide: -1,
    nf: new THREE.Vector3(-side, 0, 1).normalize(),
    snapA: [],
    snapB: [],
  };
  const B = new THREE.Vector3();
  const T = new THREE.Vector3();
  const heel = new THREE.Vector3();
  const u = new THREE.Vector3();
  const nf = new THREE.Vector3();
  const bdir = new THREE.Vector3();
  const knob = new THREE.Vector3();
  const df = new THREE.Vector3();
  const tmp = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const grip = new THREE.Vector3();
  const gripPt = new THREE.Vector3();
  const gcv = new THREE.Vector3();
  const restPoleArm = new THREE.Vector3(0, 0, -1);
  const pole = new THREE.Vector3();
  const foot = new THREE.Vector3();
  const fdir = new THREE.Vector3();
  const qa = new THREE.Quaternion();

  // Foot placement for one leg at stride phase ph. Returns [x, lift, z, yaw, roll].
  function strideFoot(s, ph, amt, turn) {
    const cyc = ((ph % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const u01 = cyc / (Math.PI * 2);
    const outer = Math.max(0, -s * turn);
    const inner = Math.max(0, s * turn);
    const reach = 0.34 * amt;
    let x, y, z, yaw, roll;
    if (u01 < 0.5) {
      // push: the blade carves out and back, toe turned out, on the inside edge
      const p = u01 / 0.5;
      const e = Math.pow(p, 1.25);
      const out = reach * e * (1 - inner) - 0.16 * amt * inner * e;
      x = s * (0.13 + out);
      z = 0.07 * amt - 0.27 * amt * p;
      y = 0;
      yaw = s * 0.62 * amt * Math.min(1, p * 1.6) * (1 - inner * 0.6);
      roll = s * 0.32 * amt * Math.sin(p * Math.PI);
    } else {
      // recovery: lift, draw the foot back under the hips and set it down ahead
      const r = (u01 - 0.5) / 0.5;
      const back = 1 - smooth(0, 0.75, r);
      const cross = outer * 0.22 * smooth(0.25, 0.9, r);
      x = s * (0.13 + reach * back - cross);
      z = lerp(-0.2 * amt, 0.07 * amt + 0.05 * outer, smooth(0.1, 1, r));
      y = 0.085 * amt * Math.sin(Math.PI * Math.min(1, r * 1.12));
      yaw = s * 0.62 * amt * (1 - smooth(0, 0.7, r));
      roll = 0;
    }
    return [x, y, z, yaw, roll];
  }

  function backFoot(s, ph, amt) {
    const cyc = ((ph % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    const u01 = cyc / (Math.PI * 2);
    if (u01 < 0.5) {
      const p = u01 / 0.5;
      const c = Math.sin(p * Math.PI);
      return [s * (0.15 + 0.15 * amt * c), 0, lerp(-0.06, 0.15, p) * amt, -s * 0.45 * amt * c, s * 0.22 * amt * c];
    }
    const r = (u01 - 0.5) / 0.5;
    return [s * 0.15, 0.03 * amt * Math.sin(r * Math.PI), lerp(0.15, -0.06, r) * amt, 0, 0];
  }

  function placeLeg(n, s, f, kneeOut) {
    foot.set(f[0], 0.165 + f[1], f[2]);
    pole.set(Math.sin(f[3] * 0.7) + s * kneeOut, 0.15, Math.cos(f[3] * 0.7));
    rig.twoBone('thigh_' + n, 'shin_' + n, foot, pole, Z);
    yawPitch(qa, f[3], 0, f[4]);
    rig.rotate('foot_' + n, qa);
  }

  // The fist closes round the shaft ~9 cm past the wrist: move a grip point to the wrist.
  function wristFor(n, g, shaftDown) {
    fdir.subVectors(g, rig.pos('upperarm_' + n));
    fdir.addScaledVector(shaftDown, -fdir.dot(shaftDown)).normalize();
    g.addScaledVector(fdir, -GRIP_ALONG);
  }

  // Current fist centre of a hand (model space).
  function fistCentre(n, out) {
    const m = rig.ms['hand_' + n];
    return out.copy(rig.rest['hand_' + n].gripLocal).applyQuaternion(m.q).add(m.p);
  }

  // Close a fist round the shaft at D. The hand's turn comes from the shaft and the
  // shoulder (not the forearm), so the wrist that puts the glove's grip channel on D
  // follows in one step; the arm then reaches it with two-bone IK.
  // Leaves the wrist target in `wrist`.
  function gripOn(n, D, shaftDown, poleHint, wrist) {
    const hn = 'hand_' + n;
    fdir.subVectors(D, rig.pos('upperarm_' + n));
    fdir.addScaledVector(shaftDown, -fdir.dot(shaftDown));
    if (fdir.lengthSq() < 1e-6) fdir.set(0, -1, 0);
    fdir.normalize();
    rig.aim(hn, fdir, shaftDown, rig.rest[hn].grip);
    gcv.copy(rig.rest[hn].gripLocal).applyQuaternion(rig.ms[hn].q);
    wrist.copy(D).sub(gcv);
    rig.twoBone('upperarm_' + n, 'forearm_' + n, wrist, poleHint, restPoleArm);
    rig.untwist('upperarm_' + n, 'forearm_' + n, UNTWIST);
    rig.aim(hn, fdir, shaftDown, rig.rest[hn].grip); // again, now the forearm has moved
  }


  // Hand grip: fist round the shaft, thumb toward the blade.
  function gripHand(n, shaftDown) {
    const fore = rig.pos('hand_' + n);
    fdir.subVectors(fore, rig.pos('forearm_' + n)).normalize();
    fdir.addScaledVector(shaftDown, -fdir.dot(shaftDown));
    if (fdir.lengthSq() < 1e-6) fdir.set(0, -1, 0);
    rig.aim('hand_' + n, fdir, shaftDown, rig.rest['hand_' + n].grip);
  }

  const model = {
    root,
    setStick: inst.setStick,
    rig,
    update(sk, dt, time) {
      root.visible = sk.visible;
      if (!sk.visible) return;
      dt = Math.min(dt || 0.016, 0.05);
      root.position.set(sk.x, 0, sk.z);
      root.scale.setScalar(SKATER_SCALE);
      const S = SKATER_SCALE;
      const an = sk.anim;
      const speed = Math.hypot(sk.vx, sk.vz);
      const amt = clamp(speed / 7, 0, 1);
      // the game flips some of these from 0 to 1 in a single frame (a shot's release,
      // the start of a hockey stop, picking up the puck): ease them so the body and
      // arms move into the new pose instead of popping
      const ease = (key, target, up, down) => (st[key] = damp(st[key], target, target > st[key] ? up : down, dt));
      const w = ease('w', an.windup || 0, 30, 14);
      const fol = ease('fol', an.follow || 0, 16, 30);
      const stop = ease('stop', an.stop || 0, 12, 30);
      const stopSide = ease('ss', an.stopSide || 1, 12, 12);
      const hasPuck = sk.hasPuck ? sk.hasPuck() : false;
      const pk = ease('pk', hasPuck ? 1 : 0, 10, 10);
      st.backT = damp(st.backT, sk.backskating ? 1 : 0, 7, dt);
      const turn = clamp((an.twist || 0) / 0.25, -1, 1) * amt * (1 - st.backT);
      st.bank = damp(st.bank, -turn * 0.2 + (stop > 0 ? -stopSide * 0.12 * stop : 0), 8, dt);
      root.rotation.set(0, sk.facing, st.bank, 'XYZ');

      st.celebT = damp(st.celebT, sk.celebrate ? 1 : 0, 5, dt);
      st.celebClock = sk.celebrate ? st.celebClock + dt : 0;
      st.downT = damp(st.downT, sk.state === 'down' ? 1 : 0, sk.state === 'down' ? 7 : 3, dt);

      rig.reset();
      const ph = an.stride || 0;
      const back = st.backT;

      // ---- hips: crouch with speed and when loading a shot, sway over the glide leg
      // faceoff: knees deep, hips back, chest out over the dot (1 = center taking the draw)
      const fo = clamp(an.faceoff || 0, 0, 1);
      const crouch = 0.15 + 0.05 * amt + 0.07 * w + 0.12 * stop + 0.05 * back + 0.25 * fo;
      const sway = -Math.sin(ph) * 0.045 * amt * (1 - back * 0.6);
      const hx = sway + side * 0.06 * w - side * 0.05 * fol;
      const hy = 1.0 - crouch + Math.cos(ph * 2) * 0.012 * amt;
      const hz = -0.03 * stop - 0.02 * back - 0.1 * fo;
      const stopYaw = stopSide * 0.95 * stop;
      const hipYaw = Math.sin(ph) * 0.13 * amt * (1 - back) + side * 0.28 * w - side * 0.22 * fol + stopYaw;
      yawPitch(qa, hipYaw, 0.12 + 0.1 * amt, Math.sin(ph) * 0.05 * amt);
      rig.rotate('hips', qa, v1.set(hx, hy, hz));

      // ---- upper body: lean with speed, counter-rotate the shoulders, wind up shots
      let lean = 0.44 + 0.24 * amt + 0.12 * (an.accel || 0);
      lean = lerp(lean, 0.2 + 0.1 * amt, back);
      lean = lerp(lean, -0.02, stop);
      lean += 0.1 * w + 0.16 * fol;
      lean = lerp(lean, 0.98, fo);
      const tw = -hipYaw * 0.75 + side * 0.62 * w - side * 0.45 * fol + turn * 0.3 + stopYaw * 0.15;
      // the shoulders turn a little toward the stick side so the bottom hand can
      // reach down the shaft (less so while winding up or following through)
      const reachTw = -side * KT * (1 - 0.6 * Math.max(w, fol)) * (1 - fo * 0.5);
      yawPitch(qa, hipYaw + (tw + reachTw - hipYaw) * 0.45, lean * 0.6);
      rig.rotate('spine', qa);
      yawPitch(qa, tw + reachTw, lean);
      rig.rotate('chest', qa);
      qChest.copy(qa);
      const look = clamp(an.look || 0, -0.9, 0.9);
      yawPitch(qa, tw * 0.6 + look * 0.4, lean * 0.4);
      rig.rotate('neck', qa);
      yawPitch(qa, look + tw * 0.2 - hipYaw * 0.1, -0.06 + 0.12 * fol + 0.25 * fo);
      rig.rotate('head', qa);
      // bottom-hand shoulder rolls forward and drops toward the stick, as a player's
      // does reaching down the shaft
      yawPitch(qb, -side * KY, 0, -side * KR);
      rig.rotate('clavicle_' + bot, qb.premultiply(qChest));
      rig.refreshAll();

      // ---- legs
      for (const [n, s] of [['L', 1], ['R', -1]]) {
        const legPh = ph + (s > 0 ? 0 : Math.PI);
        const f = strideFoot(s, legPh, amt, turn);
        if (back > 0.01) {
          const b = backFoot(s, legPh, amt);
          for (let i = 0; i < 5; i++) f[i] = lerp(f[i], b[i], back);
        }
        if (stop > 0) {
          // hockey stop: both skates turned across, feet wide, edges dug in
          const ss = stopSide;
          const sf = [s * 0.21, 0, s * ss * 0.1 - 0.02, ss * 1.25, -ss * 0.35];
          for (let i = 0; i < 5; i++) f[i] = lerp(f[i], sf[i], stop);
        }
        // shots: plant the back leg wide, then push onto the front one
        f[0] += s * 0.04 * w;
        f[2] += (s === side ? -0.06 : 0.05) * w;
        // faceoff: feet wider than the shoulders, toes turned a little out
        f[0] += s * 0.12 * fo;
        f[2] += 0.02 * fo;
        f[3] += s * 0.18 * fo;
        placeLeg(n, s, f, 0.12 + 0.1 * stop);
      }

      // ---- stick: rigid, blade where the physics says, shaft toward the top hand
      const blade = sk.blade;
      B.set(blade.lx / S, blade.ly / S, blade.lz / S);
      if (pk < 1 && w > 0) {
        // slap shot: the physics only needs the blade near the ice, but the stick is
        // drawn coming back high over the shoulder
        const k = w * w * (1 - pk);
        B.x += side * 0.2 * k;
        B.y += 0.95 * k;
        B.z -= 0.35 * k;
      }
      const chest = rig.pos('chest');
      // top hand: beside the opposite hip, where the knob of a full-length stick lands
      // with the blade a metre out (aiming it further forward only pushes the knob up
      // into the shoulder and folds the arm), pulled back on a windup, high on the
      // follow-through
      T.set(-side * TOP_X, TOP_Y, TOP_Z).applyAxisAngle(Y, tw * 0.7).add(v1.set(0, rig.pos('hips').y - 0.02, rig.pos('hips').z));
      T.x += side * 0.04 * w;
      T.z += -0.1 * w;
      T.y += lerp(0.28 * w * w, 0.05 * w, pk);
      T.x += -side * 0.06 * fol;
      T.y += 0.14 * fol;
      if (sk.pokeT > 0) T.z += 0.18 * Math.sin((sk.pokeT / 0.32) * Math.PI);
      // faceoff: top hand low and forward, forearm resting just above the knee
      T.y -= 0.12 * fo;
      T.z += 0.14 * fo;
      T.x += side * 0.04 * fo;
      // forehand: toward the middle and forward; square to the target while shooting
      df.set(-side * 0.75, 0, 0.66).lerp(v1.set(-side * 0.25, 0, 1), Math.max(w, fol)).normalize();
      // stickhandling: the blade trails the puck, cupping it forehand then backhand
      const calm = 1 - w;
      const m = lerp(1, clamp(-side * Math.cos(an.dangle || 0) * 2.2 * calm + w, -1, 1), pk);
      const off = PUCK.R / S + 0.01;
      heel.copy(B);
      const reach = (rig.rest['upperarm_' + top].len + rig.rest['forearm_' + top].len) * 0.97;
      const shoulder = rig.pos('upperarm_' + top);
      for (let it = 0; it < 4; it++) {
        u.subVectors(T, heel).normalize();
        // forehand normal: the wanted direction made square to the shaft, rolled so the
        // blade lies as flat on the ice as the shaft angle allows
        e1.copy(df).addScaledVector(u, -df.dot(u));
        if (e1.lengthSq() < 1e-6) e1.set(-side, 0, 0);
        e1.normalize();
        e2.crossVectors(u, e1);
        // blade dir b(theta) = rot(u, -h*LIE about nf(theta)); find theta with b.y ~ 0
        // coarse search, then refine: a stepped answer makes the stick (and both
        // hands on it) tick between angles from frame to frame
        const rollScore = (th) => {
          nf.copy(e1).multiplyScalar(Math.cos(th)).addScaledVector(e2, Math.sin(th));
          bdir.copy(u).applyAxisAngle(nf, -h * LIE);
          return Math.abs(bdir.y + 0.03) * 3 + Math.abs(th) * 0.15 + Math.abs(th - st.th) * 0.5;
        };
        let bestT = 0;
        let best = 1e9;
        for (let k = -6; k <= 6; k++) {
          const sc = rollScore(k * 0.15);
          if (sc < best) {
            best = sc;
            bestT = k * 0.15;
          }
        }
        for (let stp = 0.075; stp > 0.002; stp *= 0.5) {
          const a1 = rollScore(bestT - stp);
          const a2 = rollScore(bestT + stp);
          if (a1 < best && a1 <= a2) {
            best = a1;
            bestT -= stp;
          } else if (a2 < best) {
            best = a2;
            bestT += stp;
          }
        }
        st.th = bestT;
        nf.copy(e1).multiplyScalar(Math.cos(bestT)).addScaledVector(e2, Math.sin(bestT));
        bdir.copy(u).applyAxisAngle(nf, -h * LIE);
        heel.copy(B).addScaledVector(bdir, -BLADE_MID).addScaledVector(nf, -off * m);
        heel.y = B.y - 0.025 - bdir.y * BLADE_MID;
        knob.copy(heel).addScaledVector(u, STICK_LEN);
        // keep the knob within the top hand's reach: if it isn't, swing the shaft to the
        // nearest knob position that is (on the circle where the sphere the knob can
        // sweep round the heel meets the hand's reach), so the stick slides along the
        // limit instead of jumping when it's hit
        const R = reach * 0.97 + 0.06;
        if (knob.distanceTo(shoulder) > R) {
          tmp.subVectors(shoulder, heel);
          const dd = tmp.length();
          tmp.divideScalar(dd);
          const a = clamp((dd * dd + STICK_LEN * STICK_LEN - R * R) / (2 * dd), -STICK_LEN, STICK_LEN);
          grip.subVectors(knob, heel).addScaledVector(tmp, -u.dot(tmp) * STICK_LEN);
          if (grip.lengthSq() < 1e-8) grip.set(0, 1, 0).addScaledVector(tmp, -tmp.y);
          grip.normalize();
          T.copy(heel).addScaledVector(tmp, a).addScaledVector(grip, Math.sqrt(STICK_LEN * STICK_LEN - a * a));
        } else if (it > 0) break;
      }
      // smooth the face so the blade never snaps between frames
      st.nf.lerp(nf, 1 - Math.exp(-dt * 30)).normalize();

      // ---- arms: both fists closed round the shaft
      const shaftDown = v2.copy(u).negate();
      gripPt.copy(knob).addScaledVector(u, -0.065);
      pole.set(sTop * 1, -0.35, -0.45);
      gripOn(top, gripPt, shaftDown, pole, grip);
      // bottom hand slides down the shaft (both hands always stay on the stick)
      let slide = 0.42 + 0.08 * w + 0.06 * fol + 0.14 * fo; // choked down for a draw
      {
        // slide up the shaft if the fist can't reach that far down it
        const sh = rig.pos('upperarm_' + bot);
        const armB = rig.rest['upperarm_' + bot].len + rig.rest['forearm_' + bot].len;
        tmp.subVectors(knob, sh);
        const c = u.dot(tmp);
        // keep the elbow bent: reach no further than ~80% of the arm if the shaft
        // allows it, otherwise as little further as needed. The limit eases with
        // the gap instead of switching, so the hand never jumps along the shaft.
        const need = Math.sqrt(Math.max(0, tmp.lengthSq() - c * c)); // shaft's closest approach
        const r = Math.max(armB * 0.8, Math.min(armB * 0.98, need + 0.06)) + GRIP_ALONG * 0.7;
        const disc = c * c - (tmp.lengthSq() - r * r);
        const sq = Math.sqrt(Math.max(0, disc));
        slide = Math.max(0.18, clamp(slide, c - sq, c + sq));
        // the hand slides along the shaft, it doesn't teleport
        slide = st.slide = st.slide < 0 ? slide : damp(st.slide, slide, 25, dt);
      }
      gripPt.copy(knob).addScaledVector(u, -slide);
      pole.set(sBot * 1.0, 0.05, -0.12); // bottom elbow out to the side, clear of the body
      gripOn(bot, gripPt, shaftDown, pole, grip);

      // ---- authored clips: celebration and falling down
      const clipW = Math.max(st.celebT, st.downT);
      let useClipStick = false;
      if (clipW > 0.01) {
        const proc = rig.snapshot(st.snapA);
        const clip = st.downT >= st.celebT ? sampleClip(body, 'Fall', st.downT * 1.0, st.snapB) : sampleClip(body, 'Celebrate', Math.min(st.celebClock, 2.0), st.snapB);
        if (clip) {
          rig.order.forEach((b, i) => {
            b.quaternion.copy(proc[i].q);
            b.position.copy(proc[i].p);
          });
          rig.refreshAll();
          rig.blendTo(clip, smooth(0, 1, clipW));
          useClipStick = clipW > 0.5;
        }
      }
      const sm = inst.stick;
      if (sm) {
        if (useClipStick && body.stickOffset) {
          const ms = rig.ms.stick;
          m4b.compose(ms.p, ms.q, v1.set(1, 1, 1)).multiply(body.stickOffset);
          sm.matrix.copy(m4b);
        } else {
          bdir.copy(u).applyAxisAngle(st.nf, -h * LIE);
          stickMatrix(sm.matrix, heel, bdir, st.nf, h);
        }
        sm.matrixWorldNeedsUpdate = true;
      }
      root.position.y = 0;
    },
  };
  return model;
}

// ------------------------------------------------------------------ goalie

export function createGoalieModel(team) {
  const body = makeBody('goalie', team, { number: 1, stick: { shaft: 0x2b2b2b, accent: 0xf2f2f2, blade: 0xf2f2f2, tape: 0xf2f2f2, knob: 0x1a1a1a, id: 'goalie' } });
  const { inst, root, rig } = body;
  const st = { snap: [] };
  const hand = new THREE.Vector3();
  const pole = new THREE.Vector3();
  const heel = new THREE.Vector3();
  const u = new THREE.Vector3();
  const nf = new THREE.Vector3();
  const bdir = new THREE.Vector3();
  const qa = new THREE.Quaternion();
  return {
    root,
    update(gk, dt) {
      root.visible = gk.visible;
      if (!gk.visible) return;
      root.position.set(gk.x, 0, gk.z);
      root.rotation.set(0, gk.facing, 0);
      root.scale.setScalar(GOALIE_SCALE);
      const S = 1 / GOALIE_SCALE;
      const b = clamp(gk.butterfly || 0, 0, 1);
      rig.reset();
      if (!sampleClip(body, 'Butterfly', b * 1.0, st.snap)) rig.refreshAll();
      // head up, tracking the play
      yawPitch(qa, 0, -0.1 - 0.15 * b);
      rig.rotate('head', qa);
      rig.refreshAll();
      // trapper (left) and blocker (right) go where the save logic puts them
      hand.set(gk.glove.lx * S, gk.glove.ly * S, gk.glove.lz * S);
      rig.twoBone('upperarm_L', 'forearm_L', hand, pole.set(1, -0.5, -0.4), v1.set(0, 0, -1));
      rig.aim('hand_L', v1.set(0.15, 0.85, 0.35), v2.set(-0.25, 0.05, 1), rig.rest.hand_L.palm);
      hand.set(gk.blocker.lx * S, gk.blocker.ly * S, gk.blocker.lz * S);
      rig.twoBone('upperarm_R', 'forearm_R', hand, pole.set(-1, -0.5, -0.4), v1.set(0, 0, -1));
      rig.aim('hand_R', v1.set(-0.1, 0.6, 0.55), v2.set(0.15, 0.1, 1), v3.copy(rig.rest.hand_R.palm).negate());
      // stick: paddle on the ice at the stick point, shaft up into the blocker hand
      const sm = inst.stick;
      if (sm) {
        const hp = rig.pos('hand_R');
        const P = v3.set(gk.stick.lx * S, 0, gk.stick.lz * S);
        heel.copy(P);
        for (let it = 0; it < 3; it++) {
          u.subVectors(hp, heel).normalize();
          nf.copy(Z).addScaledVector(u, -u.z).normalize();
          bdir.copy(u).applyAxisAngle(nf, -LIE);
          heel.copy(P).addScaledVector(bdir, -0.19);
          heel.y = Math.max(0, -bdir.y * 0.19);
        }
        stickMatrix(sm.matrix, heel, bdir, nf, 1);
        sm.matrixWorldNeedsUpdate = true;
      }
    },
  };
}
const v1b = new THREE.Vector3();

// ------------------------------------------------------------------ puck mesh

export function createPuckModel() {
  const g = new THREE.Group();
  const m = new THREE.Mesh(new THREE.CylinderGeometry(PUCK.R, PUCK.R, PUCK.H, 24), new THREE.MeshStandardMaterial({ color: 0x0a0a0a, roughness: 0.5 }));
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
