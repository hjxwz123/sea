// Converts the downloaded CC0 source assets into the compact runtime formats used by the engine.
//   albedo  -> <name>_a.webp  (RGB albedo, a touch of AO baked in)
//   normal  -> <name>_n.webp  (R = normal.x, G = normal.y, B = height)
//   masks   -> <name>_m.webp  (R = roughness, G = ambient occlusion, B = height)
// All images are opaque RGB so they can be decoded losslessly through a 2D canvas.
// Usage: node tools/build-assets.mjs
import fs from 'node:fs';
import path from 'node:path';
import sharp from 'sharp';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const SRC = path.join(ROOT, 'assets_src', 'polyhaven');
const OUT = path.join(ROOT, 'public', 'assets');

function srcFile(id, kind) {
  const dir = path.join(SRC, id);
  const f = fs.readdirSync(dir).find((n) => n.includes(`_${kind}_`) && n.endsWith('.jpg'));
  return f ? path.join(dir, f) : null;
}

async function raw(file, size, channels = 3) {
  const { data } = await sharp(file).resize(size, size, { fit: 'fill' }).removeAlpha().toColourspace('srgb')
    .raw().toBuffer({ resolveWithObject: true });
  if (channels === 1) {
    const out = Buffer.alloc(size * size);
    for (let i = 0; i < size * size; i++) out[i] = data[i * 3];
    return out;
  }
  return data;
}

async function writeRGB(buf, size, file, quality = 92) {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  await sharp(buf, { raw: { width: size, height: size, channels: 3 } }).webp({ quality, effort: 5 }).toFile(file);
  console.log('  ->', path.relative(ROOT, file), (fs.statSync(file).size / 1024).toFixed(0) + ' KB');
}

// tint: multiply albedo (linear-ish in sRGB space, good enough for art direction)
async function buildMaterial(id, outName, size, opts = {}) {
  console.log('material', id, '->', outName, size);
  const diff = await raw(srcFile(id, 'diff'), size);
  const nor = await raw(srcFile(id, 'nor_gl'), size);
  const arm = await raw(srcFile(id, 'arm'), size); // R = AO, G = roughness, B = metal
  const dispFile = srcFile(id, 'disp');
  const disp = dispFile ? await raw(dispFile, size, 1) : null;
  const n = size * size;
  const a = Buffer.alloc(n * 3), nn = Buffer.alloc(n * 3), m = Buffer.alloc(n * 3);
  const tint = opts.tint || [1, 1, 1];
  const aoBake = opts.aoBake ?? 0.35;
  const sat = opts.saturation ?? 1.0;
  const bright = opts.brightness ?? 1.0;
  for (let i = 0; i < n; i++) {
    const ao = arm[i * 3] / 255;
    const k = (1 - aoBake + aoBake * ao) * bright;
    let r = diff[i * 3] * k * tint[0], g = diff[i * 3 + 1] * k * tint[1], b = diff[i * 3 + 2] * k * tint[2];
    if (sat !== 1) {
      const l = 0.2126 * r + 0.7152 * g + 0.0722 * b;
      r = l + (r - l) * sat; g = l + (g - l) * sat; b = l + (b - l) * sat;
    }
    a[i * 3] = Math.max(0, Math.min(255, Math.round(r)));
    a[i * 3 + 1] = Math.max(0, Math.min(255, Math.round(g)));
    a[i * 3 + 2] = Math.max(0, Math.min(255, Math.round(b)));
    const h = disp ? disp[i] : Math.round(ao * 255);
    nn[i * 3] = nor[i * 3];
    nn[i * 3 + 1] = nor[i * 3 + 1];
    nn[i * 3 + 2] = h;
    m[i * 3] = arm[i * 3 + 1];
    m[i * 3 + 1] = arm[i * 3];
    m[i * 3 + 2] = h;
  }
  await writeRGB(a, size, path.join(OUT, outName + '_a.webp'), 90);
  await writeRGB(nn, size, path.join(OUT, outName + '_n.webp'), 94);
  await writeRGB(m, size, path.join(OUT, outName + '_m.webp'), 90);
}

function copyDir(src, dst) {
  fs.mkdirSync(dst, { recursive: true });
  for (const e of fs.readdirSync(src, { withFileTypes: true })) {
    const s = path.join(src, e.name), d = path.join(dst, e.name);
    if (e.isDirectory()) copyDir(s, d); else fs.copyFileSync(s, d);
  }
}

// Terrain layers (texture array, 1024^2)
await buildMaterial('dense_sand', 'terrain/sand', 1024, { tint: [1.02, 1.0, 0.95], brightness: 1.18, saturation: 0.72, aoBake: 0.2 });
await buildMaterial('aerial_beach_01', 'terrain/ripples', 1024, { tint: [1.08, 1.02, 0.9], brightness: 1.05, aoBake: 0.25 });
await buildMaterial('damp_beach_sand', 'terrain/wetsand', 1024, { tint: [1.0, 0.98, 0.94], aoBake: 0.3 });
await buildMaterial('leafy_grass', 'terrain/grass', 1024, { aoBake: 0.4, saturation: 1.05 });
await buildMaterial('forrest_ground_01', 'terrain/lushgrass', 1024, { aoBake: 0.4 });
await buildMaterial('rock_wall_02', 'terrain/cliff', 1024, { aoBake: 0.45 });
await buildMaterial('rock_face', 'terrain/laterite', 1024, { aoBake: 0.4, saturation: 0.9 });

// Boulder materials (granite)
await buildMaterial('seaside_rock', 'rock/granite', 2048, { aoBake: 0.25, tint: [1.02, 1.0, 0.97] });
await buildMaterial('rock_surface', 'rock/granite_brown', 1024, { aoBake: 0.25 });

// Palm trunk
await buildMaterial('palm_tree_bark', 'palm/bark', 1024, { aoBake: 0.5, tint: [0.92, 0.9, 0.86] });

// Understory plant models
for (const id of ['fern_02', 'calathea_orbifolia_01']) {
  copyDir(path.join(SRC, id), path.join(OUT, 'models', id));
  console.log('model', id);
}
console.log('done');
