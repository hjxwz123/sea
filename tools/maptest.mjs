// Renders the in-game world map (worker map job) to a PNG: node tools/maptest.mjs out.png <cx> <cz> <size> <px>
import sharp from 'sharp';
globalThis.self = { postMessage: (m) => { globalThis.__msg = m; } };
await import('../src/world/terrain.worker.js');
const [,, out, cx, cz, size, W] = process.argv;
const w = +W, mpp = +size / w;
const t0 = performance.now();
self.onmessage({ data: { id: 1, kind: 'map', x0: +cx - +size / 2, z0: +cz - +size / 2, mpp, W: w, r0: 0, r1: w, contour: +size > 12000 ? 100 : 20 } });
const m = globalThis.__msg;
if (!m.ok) { console.log(m.error); process.exit(1); }
console.log('ms', (performance.now() - t0).toFixed(0));
await sharp(Buffer.from(m.data.buffer), { raw: { width: w, height: w, channels: 4 } }).png().toFile(out);
