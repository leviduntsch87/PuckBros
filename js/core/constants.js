// All distances in meters, using regulation (NHL) rink dimensions.
// The rink's length runs along the X axis, width along Z, Y is up.

export const RINK = {
  HL: 30.48,        // half length (200 ft)
  HW: 12.95,        // half width (85 ft)
  CR: 8.53,         // corner radius (28 ft)
  GOAL_X: 27.13,    // goal line distance from center (11 ft from end boards)
  BLUE_X: 7.62,     // blue line distance from center
  BOARD_H: 1.07,    // boards height (42 in)
  GLASS_SIDE: 2.3,  // top of glass along the sides
  GLASS_END: 3.0,   // top of glass behind the nets
};

export const GOAL = {
  HW: 0.915,        // half of the 6 ft opening
  H: 1.22,          // 4 ft tall
  DEPTH: 1.12,      // net depth
  POST_R: 0.03,
};

export const DOTS = {
  END_X: 21.03,     // end-zone faceoff dots
  NEUTRAL_X: 6.1,   // neutral-zone dots
  Z: 6.71,
};

export const PUCK = {
  R: 0.066,         // oversized (vs 3 in regulation) so it is easy to see and handle
  H: 0.038,
  MASS: 0.17,
  ICE_DECEL: 0.38,  // kinetic friction (~mu 0.04)
  AIR_DRAG: 0.0016, // quadratic drag coefficient
  BOARD_E: 0.55,    // restitution off the boards
};

export const SKATER = {
  R: 0.38,
  MASS: 88,
  WALK: 8.6,        // cruising top speed (m/s)
  SPRINT: 11.6,      // sprint top speed
  BACK: 6.6,        // backwards top speed
  BACK_SPRINT: 8.0,
};

export const G = 9.81;

export const TEAMS = [
  { name: 'Frostbite Foxes',   short: 'FOX', primary: 0xf26b1d, secondary: 0x14213d, trim: 0xffffff, skin: 0xf1c27d },
  { name: 'Glacier Grizzlies', short: 'GRZ', primary: 0x2a7de1, secondary: 0x0b2545, trim: 0xffffff, skin: 0xe0ac69 },
  { name: 'Thunder Moose',     short: 'MSE', primary: 0x2e7d32, secondary: 0xffd54f, trim: 0x102a12, skin: 0xc68642 },
  { name: 'Neon Narwhals',     short: 'NAR', primary: 0x8e24aa, secondary: 0x00e5ff, trim: 0x1a0526, skin: 0xffdbac },
  { name: 'Blizzard Badgers',  short: 'BDG', primary: 0xd32f2f, secondary: 0x212121, trim: 0xf5f5f5, skin: 0x8d5524 },
  { name: 'Polar Pirates',     short: 'PIR', primary: 0x212121, secondary: 0xffc107, trim: 0xb0bec5, skin: 0xf1c27d },
];

export const FIRST_NAMES = ['Max', 'Leo', 'Kai', 'Finn', 'Jake', 'Theo', 'Nate', 'Owen', 'Eli', 'Gus', 'Ty', 'Rex', 'Cole', 'Hugo', 'Ivan', 'Bo'];
export const LAST_NAMES = ['Blade', 'Frost', 'Slapper', 'Deke', 'Ricochet', 'Puckett', 'Snipe', 'Glover', 'Iceberg', 'Boards', 'Marsh', 'Skatesworth', 'Wrister', 'Biscuit', 'Hatfield', 'Pylon'];

export const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
export const lerp = (a, b, t) => a + (b - a) * t;

// ---- net shape (shared by the puck physics and the net mesh)
// Seen from above the net is a rounded "D": the base frame swings back from the
// posts to the full depth, the top frame is rounder and only about half as deep,
// and the mesh slopes between them. Coordinates are local to one goal: x is the
// distance behind the goal line, z across the mouth, y up.
const NET_TOP_DEPTH = 0.55;
const supEll = (a, p) => Math.pow(Math.max(0, 1 - Math.pow(Math.min(1, a), p)), 1 / p);
export function netDepth(z, y) {
  const a = Math.abs(z) / GOAL.HW;
  const t = clamp(y / GOAL.H, 0, 1);
  const base = GOAL.DEPTH * supEll(a, 5);
  const top = GOAL.DEPTH * NET_TOP_DEPTH * supEll(a, 4);
  // the mesh hangs a little, so it stays deep for the lower part of the net
  const k = t * t * (3 - 2 * t);
  return base + (top - base) * k;
}
// How far the mesh can stretch at a height: the bottom is the padded skirt and
// base frame, which barely give; above that the mesh bellies out freely.
export function netGive(y) {
  const t = clamp(y / 0.28, 0, 1);
  return 0.03 + 0.31 * t * t * (3 - 2 * t);
}
// A point on the net surface from (theta, v): theta -PI/2..PI/2 runs post to post
// round the back, v 0..1 runs from the ice up to the top frame.
export function netPoint(theta, v, out) {
  const c = Math.cos(theta);
  const s = Math.sin(theta);
  const y = v * GOAL.H;
  const k = v * v * (3 - 2 * v);
  const pb = 5;
  const pt = 4;
  const xb = GOAL.DEPTH * Math.pow(Math.abs(c), 2 / pb);
  const zb = GOAL.HW * Math.sign(s) * Math.pow(Math.abs(s), 2 / pb);
  const xt = GOAL.DEPTH * NET_TOP_DEPTH * Math.pow(Math.abs(c), 2 / pt);
  const zt = GOAL.HW * Math.sign(s) * Math.pow(Math.abs(s), 2 / pt);
  out.x = xb + (xt - xb) * k;
  out.y = y;
  out.z = zb + (zt - zb) * k;
  return out;
}
export const wrapAngle = (a) => {
  while (a > Math.PI) a -= Math.PI * 2;
  while (a < -Math.PI) a += Math.PI * 2;
  return a;
};
export const angleTo = (from, to) => wrapAngle(to - from);
export const rotateToward = (from, to, maxStep) => {
  const d = angleTo(from, to);
  if (Math.abs(d) <= maxStep) return to;
  return wrapAngle(from + Math.sign(d) * maxStep);
};
export const rand = (a, b) => a + Math.random() * (b - a);
