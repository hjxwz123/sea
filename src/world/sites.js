// Hand-placed sites shared by the world generator, the workers (object exclusion zones) and the main
// thread (structures, landmarks, the seaplane mooring). Pure data + small helpers, no three.js.

// --- authored offshore islands (merged into the continent field by worldgen) -----------------------
// r: coastline radius (m), peak: extra summit height, hills: scale of the generic hills, rocky / palm:
// biome overrides, reef: radius of a shallow reef flat around the island (0 = none)
export const ISLANDS = [
  { id: 'twinA', x: -3289, z: 1197, r: 175, peak: 34, hills: 0.4, rocky: 1.0, palm: 0.35, cliff: 0.25, reef: 0 },
  { id: 'twinB', x: -3640, z: 1420, r: 125, peak: 24, hills: 0.3, rocky: 1.0, palm: 0.15, cliff: 0.3, reef: 0 },
  { id: 'turtle', x: -5909, z: -1042, r: 1150, peak: 185, hills: 0.8, rocky: 0.55, palm: 0.95, cliff: 0.0, reef: 0 },
  { id: 'cay', x: -10392, z: -6000, r: 240, peak: 0.6, hills: 0.0, rocky: 0.0, palm: 1.0, cliff: 0.0, reef: 1150 },
];

// --- fisherman's jetty --------------------------------------------------------------------------------
// Local frame: u along the jetty (seaward), v to the right when looking seaward.
const JDX = -0.8352, JDZ = -0.5500;
const jl = Math.hypot(JDX, JDZ);
export const JETTY = {
  x: -164.1, z: 268.2,            // where the jetty crosses the shoreline
  dx: JDX / jl, dz: JDZ / jl,      // seaward direction
  u0: -10, u1: 62,                 // extent along the jetty
  halfWidth: 1.2,
  deck: 1.25,                      // deck height above sea level
  rampEnd: -3,                     // the deck ramps up from the beach until this u
  start: 0.52,                     // deck height at u0 (just above the sand)
};
export function jettyToWorld(u, v) {
  const J = JETTY;
  // right-hand side when looking seaward: (-dz, dx)
  return [J.x + J.dx * u - J.dz * v, J.z + J.dz * u + J.dx * v];
}
export function worldToJetty(x, z) {
  const J = JETTY;
  const px = x - J.x, pz = z - J.z;
  return [px * J.dx + pz * J.dz, -px * J.dz + pz * J.dx];
}
export function jettyDeckHeight(u) {
  const J = JETTY;
  const t = Math.min(1, Math.max(0, (u - J.u0) / (J.rampEnd - J.u0)));
  return J.start + (J.deck - J.start) * t * t * (3 - 2 * t);
}

// the seaplane is moored alongside the end of the jetty (jetty on its left / pilot side), nose seaward
export const MOORING = (() => {
  const [x, z] = jettyToWorld(50, 3.3);
  // heading: yaw so that the body -Z axis points seaward
  const yaw = Math.atan2(-JETTY.dx, -JETTY.dz);
  return { x, z, yaw };
})();

// --- lighthouse -----------------------------------------------------------------------------------------
export const LIGHTHOUSE = { x: -2000, z: 2680 };

// Circles where no boulders / palms / trees / plants may be placed: [x, z, radius]
export const EXCLUSION = (() => {
  const out = [];
  for (let u = JETTY.u0 - 4; u <= JETTY.u1 + 6; u += 5) {
    const [x, z] = jettyToWorld(u, 0);
    out.push([x, z, 6.5]);
  }
  // mooring basin (plane + wings)
  for (let u = 36; u <= 66; u += 6) for (const v of [3.3, 9]) {
    const [x, z] = jettyToWorld(u, v);
    out.push([x, z, 7.5]);
  }
  // take-off lane: open water straight out from the mooring, free of boulders
  for (let u = 66; u <= 430; u += 11) for (const v of [3.3, 14]) {
    const [x, z] = jettyToWorld(u, v);
    out.push([x, z, 8.5]);
  }
  out.push([LIGHTHOUSE.x, LIGHTHOUSE.z, 14]);
  out.push([LIGHTHOUSE.x + 9, LIGHTHOUSE.z - 3, 8]);
  return out;
})();

export function excluded(x, z, extra = 0) {
  for (let i = 0; i < EXCLUSION.length; i++) {
    const e = EXCLUSION[i];
    const dx = x - e[0], dz = z - e[1], r = e[2] + extra;
    if (dx * dx + dz * dz < r * r) return true;
  }
  return false;
}

// --- named places shown on the map and discovered by visiting them -----------------------------------
export const LANDMARKS = [
  { id: 'shore', name: 'Granite Shore', kind: 'shore', x: 0, z: -20, radius: 140, blurb: 'Where it all began: barnacled boulders in warm, clear water.' },
  { id: 'jetty', name: "Fisherman's Jetty", kind: 'jetty', x: -205, z: 241, radius: 120, blurb: 'A weathered timber jetty. The seaplane is moored at its end.' },
  { id: 'bay', name: 'Coconut Bay', kind: 'bay', x: 690, z: -1170, radius: 260, blurb: 'A long sweep of sand under leaning coconut palms.' },
  { id: 'lighthouse', name: 'Lighthouse Bluff', kind: 'lighthouse', x: LIGHTHOUSE.x, z: LIGHTHOUSE.z, radius: 220, blurb: 'The old light still sweeps the strait after dark.' },
  { id: 'twins', name: 'Twin Islets', kind: 'island', x: -3460, z: 1300, radius: 600, blurb: 'Two granite domes rising from deep blue water.' },
  { id: 'turtle', name: 'Turtle Island', kind: 'island', x: -5909, z: -1042, radius: 1500, blurb: 'A forested island with a quiet bay on its lee side.' },
  { id: 'cay', name: 'Coral Cay', kind: 'island', x: -10392, z: -6000, radius: 1300, blurb: 'A palm-topped sand cay ringed by a turquoise reef flat.' },
  { id: 'ridge', name: 'Headland Ridge', kind: 'ridge', x: 6100, z: -12300, radius: 2200, blurb: 'The hazy ridge on the horizon of the granite shore.' },
  { id: 'peak', name: 'Cloud Peak', kind: 'peak', x: 7750, z: -14750, radius: 900, blurb: 'The highest summit on the island, nearly a kilometre up.' },
];
