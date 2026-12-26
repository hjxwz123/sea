// Procedural, deterministic and infinite world definition.
// Units are metres, +Y is up, sea level is y = 0. At spawn the camera looks toward -Z (the sea).
// The neighbourhood of the spawn point is shaped after the reference photo (Hainan coast): a granite
// boulder shore running diagonally to the front-right, open sea to the left and a mountainous headland
// on the far right. Further away everything blends into a fully procedural world of continents,
// islands, beaches, rocky coves, cliffs, rolling hills and mountain ranges.

import { makeNoise2D, fbm, ridged, clamp, lerp, smoothstep } from './noise.js';
import { ISLANDS } from './sites.js';

export const WORLD_SEED = 1031;
export const SPAWN = { x: 0, z: 0 };

// Designed coastline (land lies on the left-hand side when walking along the list, i.e. the side
// where cross(dir, p - a) > 0).
const COAST = [
  [-60000, 15000], [-16000, 9200], [-6500, 5600], [-2600, 3300], [-950, 1500], [-300, 478], [-55, 106],
  [9, 6], [80, -108], [300, -520], [800, -1290], [1500, -2380], [2250, -3750], [2900, -5500],
  [3300, -7600], [3650, -9800], [4100, -12300], [5200, -15200], [7600, -17300], [12000, -18800], [22000, -20000], [60000, -22000],
];
const NSEG = COAST.length - 1;
const SEG = new Float64Array(NSEG * 6); // ax, az, dx, dz, len2, (unused)
for (let i = 0; i < NSEG; i++) {
  const [ax, az] = COAST[i], [bx, bz] = COAST[i + 1];
  SEG[i * 6] = ax; SEG[i * 6 + 1] = az;
  SEG[i * 6 + 2] = bx - ax; SEG[i * 6 + 3] = bz - az;
  SEG[i * 6 + 4] = (bx - ax) ** 2 + (bz - az) ** 2;
}
// vertex pseudo normals (land side), used for the sign when the closest point is a vertex
const VN = new Float64Array(COAST.length * 2);
for (let i = 0; i < COAST.length; i++) {
  let nx = 0, nz = 0;
  for (const s of [i - 1, i]) {
    if (s < 0 || s >= NSEG) continue;
    const dx = SEG[s * 6 + 2], dz = SEG[s * 6 + 3], l = Math.hypot(dx, dz);
    nx += -dz / l; nz += dx / l;
  }
  VN[i * 2] = nx; VN[i * 2 + 1] = nz;
}

function designedCoastDistance(x, z) {
  let best = Infinity, sign = 1;
  for (let i = 0; i < NSEG; i++) {
    const ax = SEG[i * 6], az = SEG[i * 6 + 1], dx = SEG[i * 6 + 2], dz = SEG[i * 6 + 3], l2 = SEG[i * 6 + 4];
    const px = x - ax, pz = z - az;
    let t = (px * dx + pz * dz) / l2;
    t = t < 0 ? 0 : t > 1 ? 1 : t;
    const qx = px - dx * t, qz = pz - dz * t;
    const d2 = qx * qx + qz * qz;
    if (d2 < best) {
      best = d2;
      if (t > 0 && t < 1) sign = dx * pz - dz * px >= 0 ? 1 : -1;
      else {
        const vi = t <= 0 ? i : i + 1;
        const vx = COAST[vi][0], vz = COAST[vi][1];
        sign = VN[vi * 2] * (x - vx) + VN[vi * 2 + 1] * (z - vz) >= 0 ? 1 : -1;
      }
    }
  }
  return Math.sqrt(best) * sign;
}

export function createWorld(seed = WORLD_SEED) {
  const N = (k) => makeNoise2D(seed * 31 + k);
  const nWarpA = N(1), nWarpB = N(2), nCont = N(3), nCoastDetail = N(4), nHills = N(5), nRolling = N(6);
  const nMount = N(7), nMountMask = N(8), nCliff = N(9), nRocky = N(10), nDune = N(11), nSeabed = N(12);
  const nDetail = N(13), nForest = N(14), nPalm = N(15), nLaterite = N(16), nMoist = N(17), nRipple = N(18);
  const nIsland = N(19), nReef = N(20);

  // smooth maximum (keeps the distance field free of creases where an island meets the main field)
  const smax = (a, b, k) => {
    const h = Math.max(k - Math.abs(a - b), 0) / k;
    return Math.max(a, b) + h * h * k * 0.25;
  };

  const DESIGN_CX = 2500, DESIGN_CZ = -5000;

  // Large scale land/sea field. Returns roughly the signed distance to the coast in metres (+ = land).
  function continent(x, z) {
    const dxs = x - DESIGN_CX, dzs = z - DESIGN_CZ;
    const rs = Math.sqrt(dxs * dxs + dzs * dzs);
    const w = 1 - smoothstep(20000, 56000, rs);
    let cp = 0;
    if (w < 1) {
      const wx = x + 3200 * fbm(nWarpA, x / 16000, z / 16000, 3);
      const wz = z + 3200 * fbm(nWarpB, x / 16000 + 7.3, z / 16000 - 3.1, 3);
      cp = (fbm(nCont, wx / 30000, wz / 30000, 7, 2.0, 0.53) - 0.07) * 11000;
    }
    let cd = 0;
    if (w > 0) cd = designedCoastDistance(x, z);
    let c = lerp(cp, cd, w);
    // authored offshore islands: signed distance to an irregular outline, merged with a smooth max
    for (let i = 0; i < ISLANDS.length; i++) {
      const isl = ISLANDS[i];
      const dx = x - isl.x, dz = z - isl.z;
      const lim = isl.r * 1.3 - c + 300;
      if (dx > lim || dx < -lim || dz > lim || dz < -lim) continue;
      const d = Math.sqrt(dx * dx + dz * dz);
      const ci = isl.r - d + isl.r * 0.24 * fbm(nIsland, x / (isl.r * 0.85) + i * 7.1, z / (isl.r * 0.85) - i * 3.3, 3);
      c = smax(c, ci, Math.min(200, isl.r * 0.6));
    }
    // small scale coastline variation (kept calm right at the spawn point)
    const spawnR = Math.sqrt(x * x + z * z);
    const wig = smoothstep(120, 900, spawnR);
    c += (55 * fbm(nCoastDetail, x / 600, z / 600, 4) + 11 * fbm(nCoastDetail, x / 95 + 40, z / 95, 2)) * (0.2 + 0.8 * wig);
    return c;
  }

  const out = {
    h: 0, c: 0, rocky: 0, cliff: 0, mount: 0, forest: 0, palm: 0, laterite: 0, moist: 0, dune: 0, spawnR: 0,
  };

  // Full terrain sample. Fills and returns `o`.
  function sample(x, z, o = out) {
    const c = continent(x, z);
    const spawnR = Math.sqrt(x * x + z * z);
    const nearSpawn = 1 - smoothstep(250, 900, spawnR);

    // biome masks
    let rocky = smoothstep(-0.05, 0.35, fbm(nRocky, x / 1400, z / 1400, 3));
    rocky = Math.max(rocky, nearSpawn);
    let cliff = smoothstep(0.22, 0.55, fbm(nCliff, x / 1900, z / 1900, 3)) * (1 - nearSpawn);
    const hx = x - 7400, hz = z + 13200;
    const headland = Math.exp(-(hx * hx + hz * hz) / (2 * 4200 * 4200));
    const mount = clamp(smoothstep(-0.05, 0.45, fbm(nMountMask, x / 26000, z / 26000, 3)) * (1 - headland * 0.5) + headland * 0.55, 0, 1);
    const forest = smoothstep(-0.25, 0.35, fbm(nForest, x / 900, z / 900, 4));
    let palm = smoothstep(-0.35, 0.3, fbm(nPalm, x / 420, z / 420, 3));
    const laterite = smoothstep(0.25, 0.6, fbm(nLaterite, x / 650, z / 650, 3));
    const moist = fbm(nMoist, x / 3000, z / 3000, 3) * 0.5 + 0.5;

    // nearest authored island: biome overrides, summit and reef
    let iw = 0, iIsl = null, iD = 1e9;
    for (let i = 0; i < ISLANDS.length; i++) {
      const isl = ISLANDS[i];
      const dx = x - isl.x, dz = z - isl.z;
      const reach = Math.max(isl.r * 1.6 + 600, isl.reef * 1.3);
      if (Math.abs(dx) > reach || Math.abs(dz) > reach) continue;
      const d = Math.sqrt(dx * dx + dz * dz);
      const wi = 1 - smoothstep(isl.r * 1.1, isl.r * 1.1 + 600, d);
      if (wi > iw || (iIsl === null && d < reach)) { iw = wi; iIsl = isl; iD = d; }
    }
    if (iw > 0) {
      rocky = lerp(rocky, iIsl.rocky, iw);
      palm = lerp(palm, iIsl.palm, iw);
      cliff = lerp(cliff, iIsl.cliff, iw);
    }

    let h;
    if (c >= 0) {
      const inland = smoothstep(25, 650, c);
      // beach: gentle slope up to a berm, low dunes behind
      const beach = Math.min(c, 70) * 0.042 + Math.max(0, Math.min(c, 400) - 70) * 0.006;
      const dune = (fbm(nDune, x / 70, z / 70, 3) * 0.5 + 0.5) * 2.2 * smoothstep(35, 110, c) * (1 - inland * 0.6);
      // cliffs: steep rise right at the shoreline
      const cliffH = Math.min(c, 45) * 0.85 * cliff;
      const ihills = iw > 0 ? lerp(1, iIsl.hills, iw) : 1;
      const hills = (fbm(nHills, x / 750, z / 750, 5) * 0.5 + 0.5) * 34 * inland * ihills;
      const rolling = (fbm(nRolling, x / 2600, z / 2600, 4) * 0.5 + 0.5) * 120 * smoothstep(250, 2600, c);
      let m = ridged(nMount, x / 6000, z / 6000, 8, 2.05, 0.48);
      // rounded, weathered tropical ranges rather than alpine spikes
      m = Math.pow(m, 1.35) * 0.85 + (fbm(nRolling, x / 3000 + 9.1, z / 3000 - 4.2, 4) * 0.5 + 0.5) * 0.25;
      let mountains = m * 1000 * mount * smoothstep(150, 3200, c) * (1 - iw);
      // authored ridge on the far headland (the hazy mountains on the right of the reference photo)
      {
        const ax = 4300, az = -10800, bx = 8200, bz = -15800;
        const dx = bx - ax, dz = bz - az;
        let t = ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz);
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = x - ax - dx * t, qz = z - az - dz * t;
        const d2 = qx * qx + qz * qz;
        if (d2 < 4.0e7) {
          const prof = Math.exp(-d2 / (2 * 1500 * 1500)) * (0.55 + 0.45 * Math.sin(t * Math.PI));
          mountains += prof * (330 + 300 * m) * smoothstep(60, 900, c);
        }
      }
      {
        const ax = 8200, az = -15800, bx = 15500, bz = -18500;
        const dx = bx - ax, dz = bz - az;
        let t = ((x - ax) * dx + (z - az) * dz) / (dx * dx + dz * dz);
        t = t < 0 ? 0 : t > 1 ? 1 : t;
        const qx = x - ax - dx * t, qz = z - az - dz * t;
        const d2 = qx * qx + qz * qz;
        if (d2 < 3.0e7) mountains += Math.exp(-d2 / (2 * 1300 * 1300)) * (180 + 260 * m) * (0.7 + 0.3 * Math.sin(t * 9.0)) * smoothstep(60, 900, c);
      }
      const detail = fbm(nDetail, x / 45, z / 45, 3) * 0.6 * smoothstep(8, 60, c);
      let summit = 0;
      if (iw > 0 && iIsl.peak > 0) {
        const q = iD / (iIsl.r * 0.52);
        summit = iIsl.peak * Math.exp(-q * q) * smoothstep(0, Math.min(140, iIsl.r * 0.55), c) * iw;
        // weathered granite domes: a little extra relief from the ridged noise
        summit *= 0.85 + 0.3 * (ridged(nMount, x / 400, z / 400, 3, 2.0, 0.5) - 0.5);
      }
      h = beach * (1 - cliff * 0.85) + dune + cliffH + hills + rolling * (1 - iw * 0.6) + mountains + detail + summit;
    } else {
      const dd = -c;
      const nearK = 1 + 1.45 * (1 - smoothstep(60, 400, spawnR));
      let sea = -(Math.min(dd, 160) * 0.028 * nearK + Math.max(0, Math.min(dd, 2600) - 160) * 0.0115 + Math.max(0, dd - 2600) * 0.004);
      sea *= 1 + cliff * 1.2;
      sea = Math.max(sea, -85);
      sea += fbm(nSeabed, x / 140, z / 140, 3) * 0.9 * smoothstep(4, 45, dd);
      sea += fbm(nRipple, x / 18, z / 18, 2) * 0.12 * smoothstep(2, 12, dd);
      // shallow reef flat around a coral cay (bright sand and coral patches under turquoise water)
      if (iIsl && iIsl.reef > 0 && iD < iIsl.reef * 1.3) {
        const R = iIsl.reef;
        const patch = fbm(nReef, x / 70, z / 70, 3);
        let reef = -1.1 - 0.8 * (patch * 0.5 + 0.5) + 0.55 * smoothstep(0.25, 0.6, patch);
        reef += fbm(nReef, x / 15 + 9.0, z / 15, 2) * 0.18;
        // a deeper sandy moat inside the reef crest, then the drop-off into deep water
        // irregular outline: the reef edge wanders by a quarter of its radius
        const edge = iD + fbm(nReef, x / 520 + 3.1, z / 520 - 2.3, 3) * R * 0.5 + patch * 70;
        reef -= 1.2 * Math.exp(-Math.pow((edge - R * 0.5) / (R * 0.14), 2));
        reef = lerp(reef, -46, smoothstep(R * 0.8, R * 1.15, edge));
        sea = Math.max(sea, reef);
      }
      h = sea;
    }

    o.h = h; o.c = c; o.rocky = rocky; o.cliff = cliff; o.mount = mount; o.forest = forest;
    o.palm = palm; o.laterite = laterite; o.moist = moist; o.spawnR = spawnR;
    return o;
  }

  function height(x, z) {
    return sample(x, z, out).h;
  }

  // Material weights (8 layers):
  // 0 sand, 1 rippled sand, 2 wet sand / seabed, 3 grass, 4 lush grass, 5 cliff rock, 6 laterite, 7 forest floor shade
  function materialWeights(s, ny, w) {
    const h = s.h, c = s.c;
    const slope = 1 - ny;
    const rock = smoothstep(0.36, 0.62, slope) * (h > 120 ? 0.75 : 1) + s.cliff * smoothstep(0.12, 0.3, slope);
    const rockW = clamp(rock, 0, 1);
    const beachZone = 1 - smoothstep(38, 95, c + (s.moist - 0.5) * 40);
    const wet = 1 - smoothstep(0.15, 0.7, h);
    let sand = beachZone * (1 - wet);
    const ripple = sand * smoothstep(0.1, 0.6, s.palm * 0.5 + (1 - s.rocky) * 0.5) * 0.6;
    sand -= ripple;
    const veg = (1 - beachZone) * (1 - wet);
    const lush = veg * clamp(s.moist * 1.4 + s.forest * 0.5 + smoothstep(120, 600, c) * 0.35 - 0.05, 0, 1);
    const grass = veg - lush;
    const lat = veg * s.laterite * 0.8 * smoothstep(0.08, 0.25, slope + 0.1);
    w[0] = sand; w[1] = ripple; w[2] = wet; w[3] = grass * (1 - s.laterite * 0.6); w[4] = lush * (1 - s.laterite * 0.6);
    w[5] = 0; w[6] = lat; w[7] = veg * s.forest * smoothstep(80, 300, c);
    // rocky coasts: dark gravel and rock on the sea bed and in the swash zone
    const rockyBed = s.rocky * (1 - smoothstep(-0.2, 0.6, h)) * smoothstep(-60, -2, c) * 0.3;
    // rock overrides everything on steep slopes (except under water where wet sand stays)
    const rk = clamp(rockW + rockyBed, 0, 1);
    for (let i = 0; i < 7; i++) w[i] *= 1 - rk;
    w[5] = rk;
    let sum = 0;
    for (let i = 0; i < 7; i++) sum += w[i];
    if (sum < 1e-4) { w[2] = 1; sum = 1; }
    for (let i = 0; i < 7; i++) w[i] /= sum;
    return w;
  }

  return { sample, height, continent, materialWeights };
}
