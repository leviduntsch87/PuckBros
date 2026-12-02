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
