// Deterministic object placement (boulders, palms, understory) for one world tile.
import { hash2i, mulberry32, smoothstep, clamp } from './noise.js';
import { excluded, EXCLUSION } from './sites.js';

export const TILE = 128;
export const ROCK_STRIDE = 11; // x y z rotY tiltX tiltZ sx sy sz variant wetness
export const PALM_STRIDE = 7;  // x y z rotY scale variant lean
export const PLANT_STRIDE = 7; // x y z rotY scale variant type
export const TREE_STRIDE = 6;  // x y z rotY scale variant

// Hand-placed boulders recreating the reference photo (camera at the origin looking toward -Z).
// [x, z, rx, ry, rz, rotY, variant, topAboveWater]
export const SPAWN_ROCKS = [
  [0.2, 0.75, 1.15, 0.5, 1.05, 0.2, 8, -0.16],       // flat boulder the player starts on
  // foreground
  [-0.55, -4.1, 0.95, 0.75, 0.82, 0.4, 0, 0.76],       // the big egg-shaped boulder
  [-3.3, -2.0, 0.85, 0.61, 0.71, 1.9, 3, 0.66],      // boulder pile on the left
  [-2.6, -0.9, 0.75, 0.48, 0.61, 0.7, 5, 0.57],
  [-4.6, -4.2, 0.92, 0.65, 0.75, 2.7, 9, 0.69],
  [-1.7, -6.3, 0.68, 0.51, 0.61, 1.3, 10, 0.57],
  [-2.1, -3.0, 0.75, 0.56, 0.65, 1.2, 1, 0.60],
  [-2.95, -5.4, 0.75, 0.53, 0.65, 2.1, 2, 0.63],
  [-1.35, -3.9, 0.54, 0.42, 0.49, 0.2, 3, 0.36],
  [-0.62, -7.3, 0.85, 0.53, 0.71, 2.6, 4, 0.62],
  [-0.2, -9.6, 0.65, 0.48, 0.58, 1.0, 5, 0.56],
  [-1.05, -1.55, 0.68, 0.37, 0.53, 0.6, 6, 0.21],
  [-0.3, -1.75, 0.61, 0.41, 0.48, 2.9, 7, 0.24],
  [0.7, -2.0, 1.09, 0.27, 0.65, 0.15, 8, 0.19],       // flat slab at the bottom of the frame
  [0.75, -8.8, 0.39, 0.33, 0.35, 1.7, 9, 0.31],
  [2.75, -9.0, 0.56, 0.33, 0.45, 0.9, 10, 0.27],
  [2.3, -3.8, 1.02, 0.68, 0.78, 2.3, 11, 0.69],
  [5.1, -7.8, 1.05, 0.73, 0.88, 1.1, 0, 0.91],
  [-4.3, -2.2, 0.68, 0.48, 0.54, 0.8, 2, 0.54],
  [-5.4, -6.4, 0.82, 0.54, 0.65, 2.2, 5, 0.60],
  // middle distance
  [5.6, -25.0, 1.3, 0.62, 1.05, 0.5, 3, 0.35],
  [-4.4, -40.5, 2.3, 0.72, 1.45, 1.4, 8, 0.4],
  [-26.0, -96.0, 1.7, 0.6, 1.2, 0.3, 4, 0.35],
  [-33.0, -74.0, 1.9, 0.62, 1.25, 2.0, 1, 0.3],
  [18.5, -52.5, 1.6, 0.62, 1.25, 1.2, 9, 0.32],
  [-9.0, -15.5, 0.9, 0.5, 0.75, 0.7, 6, 0.18],
  [9.5, -14.0, 1.0, 0.62, 0.85, 2.6, 7, 0.3],
  [12.0, -30.0, 1.2, 0.55, 0.9, 0.4, 10, 0.25],
  [8.0, -18.0, 1.1, 0.55, 0.9, 0.3, 2, 0.32],
  [-12.0, -24.0, 1.4, 0.7, 1.1, 1.8, 6, 0.4],
  [3.0, -35.0, 1.6, 0.6, 1.2, 2.2, 9, 0.38],
  [-6.0, -55.0, 2.0, 0.8, 1.4, 0.9, 5, 0.5],
  [22.0, -40.0, 1.5, 0.7, 1.2, 2.9, 3, 0.45],
  [30.0, -75.0, 2.2, 0.9, 1.6, 1.4, 10, 0.6],
  [-45.0, -60.0, 1.8, 0.6, 1.3, 0.6, 7, 0.35],
  [-60.0, -110.0, 2.5, 1.0, 1.8, 2.5, 4, 0.7],
  [48.0, -120.0, 2.6, 1.0, 1.9, 0.2, 11, 0.75],
  [12.0, -150.0, 3.0, 1.2, 2.2, 1.1, 1, 0.8],
  [-25.0, -190.0, 3.2, 1.2, 2.3, 2.0, 9, 0.9],
  // the low flat rock island in the distance
  [18.0, -300.0, 14.0, 3.8, 6.2, 0.12, 8, 3.3],
  [32.0, -296.0, 7.5, 3.2, 4.8, 0.9, 4, 3.6],
  [4.0, -303.0, 6.5, 2.6, 4.2, 2.4, 11, 2.4],
  [26.0, -306.0, 5.0, 2.0, 3.5, 1.6, 2, 1.6],
];
export const SPAWN_CLEAR_RADIUS = 34;

const VARIANTS_BIG = 12;

export function scatterTile(world, msg) {
  const { tx, tz, detail } = msg;
  const x0 = tx * TILE, z0 = tz * TILE;
  const rnd = mulberry32(((tx * 73856093) ^ (tz * 19349663) ^ 0x5bd1e995) >>> 0);
  const s = {};
  const rocks = [];
  const palms = [];
  const plants = [];
  const trees = [];

  // coarse classification of the tile
  let minC = Infinity, maxC = -Infinity, maxH = -Infinity, minH = Infinity;
  for (let j = 0; j <= 4; j++) for (let i = 0; i <= 4; i++) {
    world.sample(x0 + i * TILE / 4, z0 + j * TILE / 4, s);
    minC = Math.min(minC, s.c); maxC = Math.max(maxC, s.c);
    minH = Math.min(minH, s.h); maxH = Math.max(maxH, s.h);
  }
  const nearSpawnTile = Math.abs(x0 + TILE / 2) < 600 && Math.abs(z0 + TILE / 2) < 600;
  // structures (jetty, lighthouse) keep their surroundings clear of boulders and plants
  let hasExcl = false;
  for (const e of EXCLUSION) {
    if (e[0] + e[2] + 4 > x0 && e[0] - e[2] - 4 < x0 + TILE && e[1] + e[2] + 4 > z0 && e[1] - e[2] - 4 < z0 + TILE) { hasExcl = true; break; }
  }
  const clear = (x, z, r) => hasExcl && excluded(x, z, r);

  const placedRocks = [];
  function overlaps(x, z, r) {
    for (let k = 0; k < placedRocks.length; k += 3) {
      const dx = placedRocks[k] - x, dz = placedRocks[k + 1] - z, rr = placedRocks[k + 2] + r;
      if (dx * dx + dz * dz < rr * rr * 0.55) return true;
    }
    return false;
  }
  function addRock(x, z, rx, ry, rz, rotY, variant, sinkFrac, tilt, groundY) {
    const y = groundY + ry * (1 - 2 * sinkFrac);
    const wet = 0;
    rocks.push(x, y, z, rotY, tilt * (rnd() - 0.5), tilt * (rnd() - 0.5), rx, ry, rz, variant, wet);
    placedRocks.push(x, z, Math.max(rx, rz));
  }

  // --- hand placed spawn composition ---------------------------------------------------------
  if (nearSpawnTile) {
    for (const r of SPAWN_ROCKS) {
      const [x, z, rx, ry, rz, rotY, variant, top] = r;
      if (x < x0 || x >= x0 + TILE || z < z0 || z >= z0 + TILE) continue;
      // centre so that the top sits `top` metres above sea level
      const y = top - ry;
      rocks.push(x, y, z, rotY, 0, 0, rx, ry, rz, variant % VARIANTS_BIG, 0);
      placedRocks.push(x, z, Math.max(rx, rz));
    }
  }

  // --- coastal boulders ---------------------------------------------------------------------
  if (minC < 160 && maxC > -650) {
    const cell = 2.6;
    const n = Math.floor(TILE / cell);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = x0 + (i + rnd()) * cell, z = z0 + (j + rnd()) * cell;
      const r0 = rnd();
      if (r0 > 0.42) continue;
      world.sample(x, z, s);
      const c = s.c;
      if (c > 70 || c < -650) continue;
      const sr = Math.sqrt(x * x + z * z);
      if (sr < SPAWN_CLEAR_RADIUS) continue;
      // band around the waterline, with sparse outliers further out
      const band = Math.exp(-((c + 6) * (c + 6)) / (2 * 22 * 22)) + 0.18 * smoothstep(-650, -60, c) * (1 - smoothstep(-40, 0, c));
      const clump = 0.5 + 0.5 * Math.sin(x * 0.071 + Math.sin(z * 0.053) * 2.1) * Math.sin(z * 0.067 + Math.sin(x * 0.041) * 1.7);
      let p = s.rocky * band * (0.25 + 0.95 * clump * clump);
      if (sr < 900) p *= 1.35;
      if (r0 > p * 0.42) continue;
      // lognormal-ish size distribution, a few large boulders
      const u = rnd();
      let size = 0.35 + 1.4 * u * u + (rnd() < 0.07 ? 1.5 + rnd() * 3.5 : 0);
      if (c < -60) size = Math.max(size, Math.min(5.5, -s.h * 0.45 + 0.8 + rnd() * 1.8)); // offshore rocks must break the surface
      if (overlaps(x, z, size) || clear(x, z, size)) continue;
      const flat = 0.55 + rnd() * 0.4;
      const rx = size * (0.85 + rnd() * 0.35), rz = size * (0.75 + rnd() * 0.35), ry = size * flat;
      const sink = 0.12 + rnd() * 0.22;
      addRock(x, z, rx, ry, rz, rnd() * Math.PI * 2, 1 + Math.floor(rnd() * (VARIANTS_BIG - 1)), sink, size < 1 ? 0.6 : 0.35, s.h);
    }
  }

  // --- inland boulders on hills ------------------------------------------------------------
  if (maxC > 60) {
    const cell = 9;
    const n = Math.floor(TILE / cell);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = x0 + (i + rnd()) * cell, z = z0 + (j + rnd()) * cell;
      const r0 = rnd();
      if (r0 > 0.2) continue;
      world.sample(x, z, s);
      if (s.c < 60) continue;
      const p = s.rocky * 0.35 * (0.3 + s.cliff) * smoothstep(60, 300, s.c);
      if (r0 > p * 0.2) continue;
      const size = 0.6 + rnd() * rnd() * 3.5;
      if (overlaps(x, z, size) || clear(x, z, size)) continue;
      addRock(x, z, size * (0.9 + rnd() * 0.3), size * (0.6 + rnd() * 0.3), size * (0.8 + rnd() * 0.3), rnd() * 6.283, Math.floor(rnd() * VARIANTS_BIG), 0.3, 0.3, s.h);
    }
  }

  // --- coconut palms -------------------------------------------------------------------------
  if (maxC > 5 && minC < 1400 && maxH > 0.3) {
    const cell = 6.5;
    const n = Math.floor(TILE / cell);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = x0 + (i + 0.15 + rnd() * 0.7) * cell, z = z0 + (j + 0.15 + rnd() * 0.7) * cell;
      const r0 = rnd();
      world.sample(x, z, s);
      const c = s.c, h = s.h;
      if (c < 7 || h < 0.7 || h > 70) continue;
      if (Math.sqrt(x * x + z * z) < 16) continue;
      const coastal = smoothstep(7, 22, c) * (1 - smoothstep(110, 300, c));
      const inland = smoothstep(150, 400, c) * (1 - smoothstep(700, 1100, c)) * 0.12;
      const grove = smoothstep(0.35, 0.8, s.palm);
      let p = (coastal * (0.08 + 0.92 * grove) + inland * grove) * (1 - s.cliff * 0.8) * 0.75;
      // keep space between palms and big boulders
      if (overlaps(x, z, 1.6) || clear(x, z, 1.5)) continue;
      if (r0 > p * 0.55) continue;
      // slope check
      const hx = world.height(x + 1.5, z) - world.height(x - 1.5, z);
      const hz = world.height(x, z + 1.5) - world.height(x, z - 1.5);
      if (hx * hx + hz * hz > 1.2) continue;
      // lean toward the sea (down the continent gradient)
      const cx = world.continent(x + 6, z) - world.continent(x - 6, z);
      const cz = world.continent(x, z + 6) - world.continent(x, z - 6);
      const dir = Math.atan2(-cz, -cx);
      const nearCoast = 1 - smoothstep(15, 140, c);
      const lean = nearCoast * (0.12 + rnd() * 0.3) + rnd() * 0.08;
      const rotY = -dir + (rnd() - 0.5) * 0.9;
      const scale = 0.78 + rnd() * 0.42;
      palms.push(x, h - 0.15, z, rotY, scale, Math.floor(rnd() * 8), lean);
    }
  }

  // --- broadleaf trees (interior woodland, scattered trees in grassland) -----------------------
  if (maxC > 50 && maxH > 1.5) {
    const cell = 7.0;
    const n = Math.floor(TILE / cell);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = x0 + (i + 0.1 + rnd() * 0.8) * cell, z = z0 + (j + 0.1 + rnd() * 0.8) * cell;
      const r0 = rnd();
      if (r0 > 0.7) continue;
      world.sample(x, z, s);
      const c = s.c, h = s.h;
      if (c < 55 || h < 1.2) continue;
      const forestP = smoothstep(0.2, 0.7, s.forest) * smoothstep(60, 220, c);
      const scattered = 0.06 * smoothstep(90, 320, c);
      const p = (forestP * 0.95 + scattered) * (1 - s.cliff * 0.7) * (h > 650 ? 0.35 : 1);
      if (r0 > p * 0.7) continue;
      if (overlaps(x, z, 2.5) || clear(x, z, 3)) continue;
      const hx = world.height(x + 2, z) - world.height(x - 2, z), hz = world.height(x, z + 2) - world.height(x, z - 2);
      if (hx * hx + hz * hz > 7) continue;
      trees.push(x, h - 0.25, z, rnd() * 6.283, 0.75 + rnd() * 0.6, Math.floor(rnd() * 6));
    }
  }

  // --- understory and small details (only near the player) ------------------------------------
  if (detail) {
    const cell = 2.2;
    const n = Math.floor(TILE / cell);
    for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
      const x = x0 + (i + rnd()) * cell, z = z0 + (j + rnd()) * cell;
      const r0 = rnd(), r1 = rnd();
      world.sample(x, z, s);
      const c = s.c, h = s.h;
      if (h < 0.4) {
        // pebbles and cobbles around the coastal boulders, in the swash zone
        if (h > -1.2 && c > -40 && r0 < 0.09 * s.rocky && !clear(x, z, 0.5)) {
          const size = 0.07 + r1 * r1 * 0.35;
          rocks.push(x, h + size * 0.25, z, rnd() * 6.28, rnd() - 0.5, rnd() - 0.5, size * 1.2, size * 0.7, size, Math.floor(rnd() * VARIANTS_BIG), 0);
        }
        continue;
      }
      if (overlaps(x, z, 0.6) || clear(x, z, 0.5)) continue;
      const veg = smoothstep(85, 150, c);
      if (c < 60 && h < 3.5 && r0 < 0.05 * s.rocky) {
        const size = 0.08 + r1 * r1 * 0.3;
        rocks.push(x, h + size * 0.2, z, rnd() * 6.28, rnd() - 0.5, rnd() - 0.5, size * 1.2, size * 0.7, size, Math.floor(rnd() * VARIANTS_BIG), 0);
        continue;
      }
      if (veg <= 0) continue;
      // ferns in moist / forest areas, broad-leaved calathea in shade
      const fernP = veg * (0.08 + 0.35 * s.forest) * (0.4 + s.moist);
      if (r0 < fernP * 0.6) {
        plants.push(x, h - 0.05, z, rnd() * 6.283, 0.7 + rnd() * 0.7, Math.floor(rnd() * 4), 0);
      } else if (r0 < fernP * 0.6 + veg * 0.06 * s.forest) {
        plants.push(x, h - 0.03, z, rnd() * 6.283, 0.8 + rnd() * 0.6, Math.floor(rnd() * 5), 1);
      }
    }
  }

  const R = new Float32Array(rocks), P = new Float32Array(palms), L = new Float32Array(plants), T = new Float32Array(trees);
  return { result: { rocks: R, palms: P, plants: L, trees: T }, transfer: [R.buffer, P.buffer, L.buffer, T.buffer] };
}
