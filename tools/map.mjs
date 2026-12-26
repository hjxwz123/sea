// Renders a top-down preview of the procedural world: node tools/map.mjs <out.png> <centerX> <centerZ> <sizeMeters> [px]
import sharp from 'sharp';
import { createWorld } from '../src/world/worldgen.js';
const [,, out = 'map.png', cx = '0', cz = '0', size = '60000', px = '512'] = process.argv;
const W = +px, S = +size, CX = +cx, CZ = +cz;
const world = createWorld();
const buf = Buffer.alloc(W * W * 3);
const t0 = performance.now();
const hs = new Float32Array(W * W);
for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
  const x = CX + (i / W - 0.5) * S, z = CZ + (j / W - 0.5) * S;
  hs[j * W + i] = world.height(x, z);
}
const cell = S / W;
for (let j = 0; j < W; j++) for (let i = 0; i < W; i++) {
  const h = hs[j * W + i];
  const hx = hs[j * W + Math.min(W - 1, i + 1)] - h, hz = hs[Math.min(W - 1, j + 1) * W + i] - h;
  const shade = Math.max(0.35, Math.min(1.25, 1 + (-hx - hz) / cell * 2.0));
  let r, g, b;
  if (h < 0) { const d = Math.min(1, -h / 60); r = 40 * (1 - d) + 10; g = 170 * (1 - d) + 40; b = 200 * (1 - d) + 90; if (h > -1.5) { r = 90; g = 200; b = 210; } }
  else if (h < 3) { r = 225; g = 205; b = 150; }
  else if (h < 60) { r = 80; g = 140; b = 60; }
  else if (h < 300) { r = 100; g = 120; b = 70; }
  else if (h < 700) { r = 130; g = 110; b = 90; }
  else { r = 230; g = 230; b = 230; }
  if (h >= 0) { r *= shade; g *= shade; b *= shade; }
  const k = (j * W + i) * 3; buf[k] = Math.min(255, r); buf[k + 1] = Math.min(255, g); buf[k + 2] = Math.min(255, b);
}
// spawn marker + view direction (-Z)
const si = Math.round((0 - CX) / S * W + W / 2), sj = Math.round((0 - CZ) / S * W + W / 2);
for (let t = 0; t < 40; t++) for (const a of [-0.65, 0, 0.65]) {
  const i = Math.round(si + Math.sin(a) * t), j = Math.round(sj - Math.cos(a) * t);
  if (i >= 0 && j >= 0 && i < W && j < W) { const k = (j * W + i) * 3; buf[k] = 255; buf[k + 1] = 0; buf[k + 2] = 0; }
}
await sharp(buf, { raw: { width: W, height: W, channels: 3 } }).png().toFile(out);
console.log('ok', ((performance.now() - t0) / 1000).toFixed(2) + 's', (W * W / ((performance.now() - t0) / 1000) / 1e6).toFixed(2), 'M samples/s');
