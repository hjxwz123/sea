// Terrain + scatter generation worker.
import { createWorld } from './worldgen.js';
import { scatterTile } from './scatter.js';

const world = createWorld();
const W = new Float64Array(8);

function chunk(msg) {
  const { x0, z0, size, level, N } = msg;
  const sp = size / N;
  const B = 2; // border samples for normals / coarse normals
  const G = N + 1 + 2 * B;
  const h = new Float64Array(G * G);
  for (let j = 0; j < G; j++) {
    const z = z0 + (j - B) * sp;
    for (let i = 0; i < G; i++) h[j * G + i] = world.height(x0 + (i - B) * sp, z);
  }
  const V = (N + 1) * (N + 1);
  const skirt = 4 * (N + 1);
  const total = V + skirt;
  const pos = new Float32Array(total * 3);
  const nor = new Float32Array(total * 3);
  const morph = new Float32Array(total * 4);
  const w0 = new Uint8Array(total * 4);
  const w1 = new Uint8Array(total * 4);
  const H = (i, j) => h[(j + B) * G + (i + B)];
  let minY = Infinity, maxY = -Infinity;

  // fine normals
  const fn = new Float32Array(V * 3);
  const cn = new Float32Array(V * 3);
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) {
      let nx = (H(i - 1, j) - H(i + 1, j)) / (2 * sp);
      let nz = (H(i, j - 1) - H(i, j + 1)) / (2 * sp);
      let l = Math.sqrt(nx * nx + 1 + nz * nz);
      const k = (j * (N + 1) + i) * 3;
      fn[k] = nx / l; fn[k + 1] = 1 / l; fn[k + 2] = nz / l;
      // coarse normal (spacing doubled), valid on even vertices
      nx = (H(i - 2, j) - H(i + 2, j)) / (4 * sp);
      nz = (H(i, j - 2) - H(i, j + 2)) / (4 * sp);
      l = Math.sqrt(nx * nx + 1 + nz * nz);
      cn[k] = nx / l; cn[k + 1] = 1 / l; cn[k + 2] = nz / l;
    }
  }
  const s = {};
  for (let j = 0; j <= N; j++) {
    for (let i = 0; i <= N; i++) {
      const v = j * (N + 1) + i;
      const y = H(i, j);
      minY = Math.min(minY, y); maxY = Math.max(maxY, y);
      pos[v * 3] = i * sp; pos[v * 3 + 1] = y; pos[v * 3 + 2] = j * sp;
      nor[v * 3] = fn[v * 3]; nor[v * 3 + 1] = fn[v * 3 + 1]; nor[v * 3 + 2] = fn[v * 3 + 2];
      // coarse (parent level) height / normal, interpolated along the shared triangulation
      const ie = (i & 1) === 0, je = (j & 1) === 0;
      let cy, cnx, cnz;
      const cidx = (a, b) => (b * (N + 1) + a) * 3;
      if (ie && je) { cy = y; cnx = cn[v * 3]; cnz = cn[v * 3 + 2]; }
      else if (!ie && je) {
        cy = 0.5 * (H(i - 1, j) + H(i + 1, j));
        const a = cidx(i - 1, j), b = cidx(Math.min(N, i + 1), j);
        cnx = 0.5 * (cn[a] + cn[b]); cnz = 0.5 * (cn[a + 2] + cn[b + 2]);
      } else if (ie && !je) {
        cy = 0.5 * (H(i, j - 1) + H(i, j + 1));
        const a = cidx(i, j - 1), b = cidx(i, Math.min(N, j + 1));
        cnx = 0.5 * (cn[a] + cn[b]); cnz = 0.5 * (cn[a + 2] + cn[b + 2]);
      } else {
        cy = 0.5 * (H(i - 1, j - 1) + H(i + 1, j + 1));
        const a = cidx(i - 1, j - 1), b = cidx(Math.min(N, i + 1), Math.min(N, j + 1));
        cnx = 0.5 * (cn[a] + cn[b]); cnz = 0.5 * (cn[a + 2] + cn[b + 2]);
      }
      morph[v * 4] = cy; morph[v * 4 + 1] = cnx; morph[v * 4 + 2] = cnz; morph[v * 4 + 3] = level;
      // material weights
      world.sample(x0 + i * sp, z0 + j * sp, s);
      world.materialWeights(s, fn[v * 3 + 1], W);
      for (let k = 0; k < 4; k++) {
        w0[v * 4 + k] = Math.round(Math.min(1, Math.max(0, W[k])) * 255);
        w1[v * 4 + k] = Math.round(Math.min(1, Math.max(0, W[k + 4])) * 255);
      }
    }
  }
  // skirts
  const depth = Math.max(1.5, sp * 1.5);
  const sides = [
    (k) => k, // j = 0
    (k) => k * (N + 1) + N, // i = N
    (k) => N * (N + 1) + k, // j = N
    (k) => k * (N + 1), // i = 0
  ];
  for (let sd = 0; sd < 4; sd++) {
    for (let k = 0; k <= N; k++) {
      const src = sides[sd](k);
      const dst = V + sd * (N + 1) + k;
      pos[dst * 3] = pos[src * 3]; pos[dst * 3 + 1] = pos[src * 3 + 1] - depth; pos[dst * 3 + 2] = pos[src * 3 + 2];
      nor[dst * 3] = nor[src * 3]; nor[dst * 3 + 1] = nor[src * 3 + 1]; nor[dst * 3 + 2] = nor[src * 3 + 2];
      morph[dst * 4] = morph[src * 4] - depth; morph[dst * 4 + 1] = morph[src * 4 + 1]; morph[dst * 4 + 2] = morph[src * 4 + 2]; morph[dst * 4 + 3] = level;
      for (let c = 0; c < 4; c++) { w0[dst * 4 + c] = w0[src * 4 + c]; w1[dst * 4 + c] = w1[src * 4 + c]; }
    }
  }
  return { result: { pos, nor, morph, w0, w1, minY: minY - depth, maxY }, transfer: [pos.buffer, nor.buffer, morph.buffer, w0.buffer, w1.buffer] };
}

function grassmap(msg) {
  const { x0, z0, size, res } = msg;
  const out = new Float32Array(res * res * 4);
  const sp = size / (res - 1);
  const s = {};
  for (let j = 0; j < res; j++) {
    for (let i = 0; i < res; i++) {
      const x = x0 + i * sp, z = z0 + j * sp;
      world.sample(x, z, s);
      const h = s.h;
      const hx = world.height(x + 0.7, z), hz = world.height(x, z + 0.7);
      const nx = (h - hx) / 0.7, nz = (h - hz) / 0.7;
      const ny = 1 / Math.sqrt(nx * nx + 1 + nz * nz);
      world.materialWeights(s, ny, W);
      let dens = (W[3] + W[4] * 1.1 + W[7] * 0.6) * (1 - W[5]) * (1 - W[6] * 0.7);
      // sparse beach grass on the dunes behind the beach
      dens += W[0] * Math.max(0, Math.min(1, (s.c - 22) / 40)) * 0.35;
      if (h < 0.55) dens = 0;
      dens = Math.max(0, Math.min(1, dens * 1.15));
      const k = (j * res + i) * 4;
      out[k] = h;
      out[k + 1] = dens;
      out[k + 2] = Math.max(0, Math.min(1, s.moist * 0.8 + s.forest * 0.3));
      out[k + 3] = 0.22 + 0.26 * (W[4] + W[7]) + 0.1 * s.moist;
    }
  }
  return { result: { data: out }, transfer: [out.buffer] };
}

function heights(msg) {
  const { x0, z0, size, res } = msg;
  const out = new Float32Array(res * res);
  const sp = size / (res - 1);
  for (let j = 0; j < res; j++) for (let i = 0; i < res; i++) out[j * res + i] = world.height(x0 + i * sp, z0 + j * sp);
  return { result: { data: out }, transfer: [out.buffer] };
}

// Shaded topographic map strip: rows [r0, r1) of a W-wide image whose pixel (i, j) covers world
// (x0 + (i + 0.5) * mpp, z0 + (j + 0.5) * mpp). Colours come from the same material weights as the
// terrain renderer, with hill shading, depth tinted water and contour lines.
const MAP_COL = [
  [222, 206, 160], [214, 196, 150], [170, 160, 128], [128, 160, 84], [76, 118, 60], [140, 128, 112], [170, 104, 66], [52, 88, 46],
];
function mapStrip(msg) {
  const { x0, z0, mpp, W, r0, r1, contour } = msg;
  const H = r1 - r0;
  const GW = W + 2, GH = H + 2;
  const hs = new Float32Array(GW * GH);
  const s = {};
  const NB = 7;
  const bio = new Float32Array(W * H * NB); // c, rocky, forest, cliff, moist, laterite, palm
  for (let j = -1; j <= H; j++) {
    const z = z0 + (r0 + j + 0.5) * mpp;
    for (let i = -1; i <= W; i++) {
      const x = x0 + (i + 0.5) * mpp;
      if (j >= 0 && j < H && i >= 0 && i < W) {
        world.sample(x, z, s);
        hs[(j + 1) * GW + (i + 1)] = s.h;
        const k = (j * W + i) * NB;
        bio[k] = s.c; bio[k + 1] = s.rocky; bio[k + 2] = s.forest; bio[k + 3] = s.cliff; bio[k + 4] = s.moist; bio[k + 5] = s.laterite; bio[k + 6] = s.palm;
      } else hs[(j + 1) * GW + (i + 1)] = world.height(x, z);
    }
  }
  const out = new Uint8ClampedArray(W * H * 4);
  const Wt = new Float64Array(8);
  const lx = -0.5, ly = 0.62, lz = -0.6; // light from the north-west
  const ll = Math.hypot(lx, ly, lz);
  const exag = Math.max(1.5, Math.min(6, mpp / 6));
  for (let j = 0; j < H; j++) {
    for (let i = 0; i < W; i++) {
      const g = (j + 1) * GW + (i + 1);
      const h = hs[g];
      const hl = hs[g - 1], hr = hs[g + 1], hu = hs[g - GW], hd = hs[g + GW];
      const nx = (hl - hr) / (2 * mpp) * exag, nz = (hu - hd) / (2 * mpp) * exag;
      const nl = Math.hypot(nx, 1, nz);
      const shade = (nx * lx + ly + nz * lz) / (nl * ll);
      const ny = 1 / Math.hypot((hl - hr) / (2 * mpp), 1, (hu - hd) / (2 * mpp));
      let r, gg, b;
      const k = (j * W + i) * NB;
      if (h < 0) {
        const d = -h;
        const stops = [[0, 128, 222, 212], [1.5, 96, 206, 205], [5, 50, 168, 190], [14, 34, 130, 172], [28, 27, 110, 155], [60, 21, 90, 138], [120, 15, 66, 112], [300, 10, 46, 86]];
        let a = stops[0], bb = stops[stops.length - 1];
        for (let q = 0; q < stops.length - 1; q++) if (d >= stops[q][0] && d <= stops[q + 1][0]) { a = stops[q]; bb = stops[q + 1]; break; }
        const t = Math.min(1, Math.max(0, (d - a[0]) / Math.max(bb[0] - a[0], 1e-3)));
        r = a[1] + (bb[1] - a[1]) * t; gg = a[2] + (bb[2] - a[2]) * t; b = a[3] + (bb[3] - a[3]) * t;
        const sh = 0.92 + 0.16 * (shade - 0.6);
        r *= sh; gg *= sh; b *= sh;
        if (d < 0.35) { r = r * 0.4 + 240 * 0.6; gg = gg * 0.4 + 238 * 0.6; b = b * 0.4 + 226 * 0.6; }
      } else {
        s.h = h; s.c = bio[k]; s.rocky = bio[k + 1]; s.forest = bio[k + 2];
        s.cliff = bio[k + 3]; s.moist = bio[k + 4]; s.laterite = bio[k + 5]; s.palm = bio[k + 6];
        world.materialWeights(s, ny, Wt);
        r = 0; gg = 0; b = 0;
        let sum = 0;
        for (let q = 0; q < 7; q++) { r += Wt[q] * MAP_COL[q][0]; gg += Wt[q] * MAP_COL[q][1]; b += Wt[q] * MAP_COL[q][2]; sum += Wt[q]; }
        r /= sum; gg /= sum; b /= sum;
        const f = Math.min(1, Wt[7] * 1.2);
        r += (MAP_COL[7][0] - r) * f; gg += (MAP_COL[7][1] - gg) * f; b += (MAP_COL[7][2] - b) * f;
        const hi = Math.min(1, Math.max(0, (h - 500) / 500));
        r += (168 - r) * hi * 0.5; gg += (160 - gg) * hi * 0.5; b += (140 - b) * hi * 0.5;
        const sh = Math.max(0.42, Math.min(1.3, 0.35 + shade * 1.05));
        r *= sh; gg *= sh; b *= sh;
      }
      // contour lines on land, coastline
      if (contour > 0 && h > 0) {
        const c0 = Math.floor(h / contour);
        if (c0 !== Math.floor(hr / contour) || c0 !== Math.floor(hd / contour)) { const m = c0 % 5 === 4 ? 0.62 : 0.8; r *= m; gg *= m; b *= m; }
      }
      if ((h >= 0) !== (hr >= 0) || (h >= 0) !== (hd >= 0)) { r = r * 0.5 + 250 * 0.5; gg = gg * 0.5 + 248 * 0.5; b = b * 0.5 + 236 * 0.5; }
      const o = (j * W + i) * 4;
      out[o] = r; out[o + 1] = gg; out[o + 2] = b; out[o + 3] = 255;
    }
  }
  return { result: { data: out, r0, r1 }, transfer: [out.buffer] };
}

self.onmessage = (e) => {
  const msg = e.data;
  let r;
  try {
    if (msg.kind === 'chunk') r = chunk(msg);
    else if (msg.kind === 'scatter') r = scatterTile(world, msg);
    else if (msg.kind === 'heights') r = heights(msg);
    else if (msg.kind === 'grassmap') r = grassmap(msg);
    else if (msg.kind === 'map') r = mapStrip(msg);
    else throw new Error('unknown job ' + msg.kind);
    self.postMessage({ id: msg.id, ok: true, ...r.result }, r.transfer);
  } catch (err) {
    self.postMessage({ id: msg.id, ok: false, error: String(err && err.stack || err) });
  }
};
