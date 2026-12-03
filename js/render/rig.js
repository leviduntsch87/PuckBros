import * as THREE from '../../vendor/three.module.js';

// Runtime posing for the Blender-built skeletons (see tools/blender/build_players.py).
// Everything here works in "model space": the armature's own frame, which is the
// game's character frame (x = player's left, y = up, z = forward), before the
// character's position, facing and scale are applied.

const _m3a = new THREE.Matrix3();
const _m3b = new THREE.Matrix3();
const _m4 = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _q2 = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _x = new THREE.Vector3();
const _y = new THREE.Vector3();
const _z = new THREE.Vector3();

// Orthonormal basis with x along `dir` and z toward `pole` (written into m4).
function basis(out, dir, pole) {
  _x.copy(dir).normalize();
  _z.copy(pole).addScaledVector(_x, -pole.dot(_x));
  if (_z.lengthSq() < 1e-10) _z.set(_x.y, -_x.x, 0.3).addScaledVector(_x, -_x.z * 0.3);
  _z.normalize();
  _y.crossVectors(_z, _x);
  return out.makeBasis(_x, _y, _z);
}
const _bA = new THREE.Matrix4();
const _bB = new THREE.Matrix4();

export class Rig {
  // armature: the glTF node whose children are the bones.
  constructor(armature, leafDirs = {}) {
    this.armature = armature;
    this.bones = {};
    armature.traverse((o) => {
      if (o.isBone) this.bones[o.name] = o;
    });
    this.order = [];
    const visit = (b) => {
      this.order.push(b);
      for (const c of b.children) if (c.isBone) visit(c);
    };
    for (const c of armature.children) if (c.isBone) visit(c);
    // rest pose, model space
    this.rest = {};
    this.ms = {}; // current model-space { q, p }
    for (const b of this.order) {
      const parent = b.parent && b.parent.isBone ? this.rest[b.parent.name] : null;
      const q = parent ? parent.msq.clone().multiply(b.quaternion) : b.quaternion.clone();
      const p = parent ? b.position.clone().applyQuaternion(parent.msq).add(parent.msp) : b.position.clone();
      this.rest[b.name] = { q: b.quaternion.clone(), p: b.position.clone(), msq: q, msp: p, dir: null };
      this.ms[b.name] = { q: q.clone(), p: p.clone() };
    }
    // rest direction of each bone: toward its first bone child, or given for leaves
    for (const b of this.order) {
      const r = this.rest[b.name];
      const child = b.children.find((c) => c.isBone && c.name !== 'stick');
      if (leafDirs[b.name]) r.dir = leafDirs[b.name].clone().normalize();
      else if (child) r.dir = this.rest[child.name].msp.clone().sub(r.msp).normalize();
      else r.dir = new THREE.Vector3(0, 1, 0);
      r.len = child ? this.rest[child.name].msp.distanceTo(r.msp) : 0.1;
    }
  }

  reset() {
    for (const b of this.order) {
      const r = this.rest[b.name];
      b.quaternion.copy(r.q);
      b.position.copy(r.p);
      this.ms[b.name].q.copy(r.msq);
      this.ms[b.name].p.copy(r.msp);
    }
  }

  // Recompute the cached model-space transform of a bone from its parent.
  refresh(name) {
    const b = this.bones[name];
    const m = this.ms[name];
    if (b.parent && b.parent.isBone) {
      const pm = this.ms[b.parent.name];
      m.q.copy(pm.q).multiply(b.quaternion);
      m.p.copy(b.position).applyQuaternion(pm.q).add(pm.p);
    } else {
      m.q.copy(b.quaternion);
      m.p.copy(b.position);
    }
    return m;
  }

  // Refresh the whole skeleton's cache (after an animation clip has posed it).
  refreshAll() {
    for (const b of this.order) this.refresh(b.name);
  }

  pos(name) {
    return this.ms[name].p;
  }

  // Set a bone's model-space rotation (and optionally its model-space position).
  setMS(name, q, p = null) {
    const b = this.bones[name];
    if (b.parent && b.parent.isBone) {
      const pm = this.ms[b.parent.name];
      _q2.copy(pm.q).invert();
      b.quaternion.copy(_q2).multiply(q);
      if (p) b.position.copy(p).sub(pm.p).applyQuaternion(_q2);
    } else {
      b.quaternion.copy(q);
      if (p) b.position.copy(p);
    }
    // keep a valid local position for children
    if (!p) b.position.copy(this.rest[name].p);
    return this.refresh(name);
  }

  // Rotate a bone by R (model space, relative to its rest orientation).
  rotate(name, R, p = null) {
    _q.copy(R).multiply(this.rest[name].msq);
    return this.setMS(name, _q, p);
  }

  // Point a bone along `dir`, turning the side that faced `restPole` at rest to `pole`.
  aim(name, dir, pole, restPole) {
    const r = this.rest[name];
    basis(_bA, dir, pole);
    basis(_bB, r.dir, restPole);
    _m4.copy(_bA).multiply(_bB.transpose());
    _q.setFromRotationMatrix(_m4);
    return this.rotate(name, _q);
  }

  // Two-bone IK: put the end of a (upper, lower) chain at `target`; the middle joint
  // bends toward `poleHint`. Returns the joint position actually reached.
  twoBone(upper, lower, target, poleHint, restPole) {
    const a = this.pos(upper);
    const l1 = this.rest[upper].len;
    const l2 = this.rest[lower].len;
    const d = _tb.d.subVectors(target, a);
    let dist = d.length();
    dist = Math.min(Math.max(dist, Math.abs(l1 - l2) + 1e-3), l1 + l2 - 1e-4);
    d.normalize();
    const ca = (l1 * l1 + dist * dist - l2 * l2) / (2 * l1 * dist);
    const ang = Math.acos(Math.max(-1, Math.min(1, ca)));
    const pl = _tb.pl.copy(poleHint).addScaledVector(d, -poleHint.dot(d));
    if (pl.lengthSq() < 1e-8) pl.set(0, 0, 1).addScaledVector(d, -d.z);
    pl.normalize();
    const j = _tb.j.copy(a).addScaledVector(d, l1 * Math.cos(ang)).addScaledVector(pl, l1 * Math.sin(ang));
    const e = _tb.e.copy(a).addScaledVector(d, dist);
    this.aim(upper, _tb.u.subVectors(j, a), pl, restPole);
    this.aim(lower, _tb.u.subVectors(e, j), pl, restPole);
    return e;
  }

  // Take a share k (0..1) of the twist about its own axis off `upper` (relative to its
  // rest pose), leaving where it points, and with it the joint below, unchanged; `lower`
  // keeps its model-space orientation, so the twist moves down to that joint. Skinned
  // cloth wrings where weights blend, and the shoulder (chest, clavicle and arm all
  // blending over the pads) wrings far worse than the elbow.
  untwist(upper, lower, k) {
    const r = this.rest[upper];
    const m = this.ms[upper];
    const lq = _ut.lq.copy(this.ms[lower].q);
    const R = _ut.R.copy(m.q).multiply(_q2.copy(r.msq).invert());
    // swing-twist about the rest direction: R = swing * twist
    const d = r.dir;
    const dot = R.x * d.x + R.y * d.y + R.z * d.z;
    const tw = _ut.tw.set(d.x * dot, d.y * dot, d.z * dot, R.w);
    if (tw.lengthSq() < 1e-10) return;
    tw.normalize();
    const swing = _ut.sw.copy(R).multiply(_q.copy(tw).invert());
    tw.slerp(_ut.id, k);
    _ut.R.copy(swing).multiply(tw).multiply(r.msq);
    this.setMS(upper, _ut.R);
    this.setMS(lower, lq);
  }

  // Snapshot / blend of local transforms (for mixing clips with procedural poses).
  snapshot(out = []) {
    this.order.forEach((b, i) => {
      if (!out[i]) out[i] = { q: new THREE.Quaternion(), p: new THREE.Vector3() };
      out[i].q.copy(b.quaternion);
      out[i].p.copy(b.position);
    });
    return out;
  }

  // Blend the current pose toward a snapshot by weight w (0 = keep current).
  blendTo(snap, w) {
    if (w <= 0) return;
    this.order.forEach((b, i) => {
      b.quaternion.slerp(snap[i].q, w);
      b.position.lerp(snap[i].p, w);
    });
    this.refreshAll();
  }
}
const _ut = { lq: new THREE.Quaternion(), R: new THREE.Quaternion(), tw: new THREE.Quaternion(), sw: new THREE.Quaternion(), id: new THREE.Quaternion() };
const _tb = { d: new THREE.Vector3(), pl: new THREE.Vector3(), j: new THREE.Vector3(), e: new THREE.Vector3(), u: new THREE.Vector3() };

export function yawQuat(out, a) {
  return out.setFromAxisAngle(_v.set(0, 1, 0), a);
}
