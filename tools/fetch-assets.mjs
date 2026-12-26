// Downloads the CC0 source assets (Poly Haven) used by the scene into assets_src/.
// Usage: node tools/fetch-assets.mjs
import fs from 'node:fs';
import path from 'node:path';

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
const OUT = path.join(ROOT, 'assets_src', 'polyhaven');

// [id, resolution, maps]
const TEXTURES = [
  ['dense_sand', '1k', ['Diffuse', 'nor_gl', 'arm', 'Displacement']],
  ['coast_sand_01', '1k', ['Diffuse', 'nor_gl', 'arm', 'Displacement']],
  ['damp_beach_sand', '1k', ['Diffuse', 'nor_gl', 'arm', 'Displacement']],
  ['aerial_beach_01', '1k', ['Diffuse', 'nor_gl', 'arm', 'Displacement']],
  ['leafy_grass', '1k', ['Diffuse', 'nor_gl', 'arm', 'Displacement']],
  ['forrest_ground_01', '1k', ['Diffuse', 'nor_gl', 'arm', 'Displacement']],
  ['rock_face', '1k', ['Diffuse', 'nor_gl', 'arm', 'Displacement']],
  ['rock_wall_02', '1k', ['Diffuse', 'nor_gl', 'arm', 'Displacement']],
  ['seaside_rock', '2k', ['Diffuse', 'nor_gl', 'arm', 'Displacement']],
  ['rock_surface', '1k', ['Diffuse', 'nor_gl', 'arm', 'Displacement']],
  ['palm_bark', '1k', ['Diffuse', 'nor_gl', 'arm']],
  ['palm_tree_bark', '1k', ['Diffuse', 'nor_gl', 'arm']],
];

const MODELS = [
  ['fern_02', '1k'],
  ['anthurium_botany_01', '1k'],
  ['calathea_orbifolia_01', '1k'],
  ['lambis_shell', '1k'],
  ['shrub_04', '1k'],
];

async function download(url, dest) {
  if (fs.existsSync(dest) && fs.statSync(dest).size > 0) return;
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  const r = await fetch(url);
  if (!r.ok) throw new Error(`HTTP ${r.status} for ${url}`);
  fs.writeFileSync(dest, Buffer.from(await r.arrayBuffer()));
  console.log('  ', path.relative(ROOT, dest));
}

async function filesFor(id) {
  const r = await fetch(`https://api.polyhaven.com/files/${id}`);
  if (!r.ok) throw new Error(`files ${id}: HTTP ${r.status}`);
  return r.json();
}

for (const [id, res, maps] of TEXTURES) {
  console.log('texture', id);
  const files = await filesFor(id);
  for (const m of maps) {
    const entry = files[m]?.[res]?.jpg;
    if (!entry) { console.warn('   missing', m); continue; }
    await download(entry.url, path.join(OUT, id, path.basename(entry.url)));
  }
}

for (const [id, res] of MODELS) {
  console.log('model', id);
  const files = await filesFor(id);
  const g = files.gltf?.[res]?.gltf;
  if (!g) { console.warn('   no gltf'); continue; }
  const dir = path.join(OUT, id);
  await download(g.url, path.join(dir, path.basename(g.url)));
  for (const [rel, inc] of Object.entries(g.include || {})) {
    await download(inc.url, path.join(dir, rel));
  }
}
console.log('done');
