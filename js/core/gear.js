// Stick designs: colours for the shaft, its graphic band, the blade, blade tape and
// knob tape. Everyone plays with the Classic; the rest are bought with tokens.
export const STICKS = [
  { id: 'classic', name: 'Classic', price: 0, shaft: 0x26262b, accent: 0x9aa0a8, blade: 0x26262b, tape: 0xf2f2f2, knob: 0xf2f2f2 },
  { id: 'blackout', name: 'Blackout', price: 60, shaft: 0x111114, accent: 0x3a3a40, blade: 0x111114, tape: 0x1c1c1f, knob: 0x1c1c1f },
  { id: 'woodie', name: 'Old School Wood', price: 90, shaft: 0xc89a5b, accent: 0x8a5a2b, blade: 0xb88446, tape: 0xf2f2f2, knob: 0x26262b },
  { id: 'ice', name: 'Ice Storm', price: 120, shaft: 0xe9f3ff, accent: 0x4fc3f7, blade: 0xffffff, tape: 0x4fc3f7, knob: 0x4fc3f7 },
  { id: 'fire', name: 'Firestarter', price: 150, shaft: 0x1a1a1d, accent: 0xff5722, blade: 0xff5722, tape: 0x1a1a1d, knob: 0xffc107 },
  { id: 'lime', name: 'Lime Laser', price: 160, shaft: 0x2b2b2b, accent: 0x76ff03, blade: 0x76ff03, tape: 0xf2f2f2, knob: 0x76ff03 },
  { id: 'royal', name: 'Royal Purple', price: 200, shaft: 0x4a148c, accent: 0xffd54f, blade: 0x4a148c, tape: 0xffd54f, knob: 0xffd54f },
  { id: 'candy', name: 'Candy Cane', price: 220, shaft: 0xf5f5f5, accent: 0xe53935, blade: 0xe53935, tape: 0xf5f5f5, knob: 0xe53935 },
  { id: 'carbon', name: 'Carbon Pro', price: 300, shaft: 0x37474f, accent: 0x00e5ff, blade: 0x263238, tape: 0x00e5ff, knob: 0x263238 },
  { id: 'gold', name: 'Golden Twig', price: 500, shaft: 0xd4a017, accent: 0xfff3b0, blade: 0xd4a017, tape: 0x1a1a1d, knob: 0xfff3b0 },
];
export const stickById = (id) => STICKS.find((s) => s.id === id) || STICKS[0];
