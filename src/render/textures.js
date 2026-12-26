// Texture loading helpers. Material sets are stored as three opaque RGB images per material
// (see tools/build-assets.mjs):  _a = albedo, _n = normal.xy + height, _m = roughness + AO + height.
import * as THREE from 'three';

const BASE = import.meta.env.BASE_URL || '/';

async function loadBitmap(url) {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`Failed to load ${url} (${res.status})`);
  const blob = await res.blob();
  return createImageBitmap(blob, { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
}

let _canvas = null, _ctx = null;
function pixels(bitmap, size) {
  if (!_canvas || _canvas.width !== size) {
    _canvas = typeof OffscreenCanvas !== 'undefined' ? new OffscreenCanvas(size, size) : Object.assign(document.createElement('canvas'), { width: size, height: size });
    _canvas.width = size; _canvas.height = size;
    _ctx = _canvas.getContext('2d', { willReadFrequently: true });
  }
  _ctx.clearRect(0, 0, size, size);
  _ctx.drawImage(bitmap, 0, 0, size, size);
  return _ctx.getImageData(0, 0, size, size).data;
}

/**
 * Builds two texture arrays from a list of material names:
 *   albedo: SRGB, rgb = albedo, a = height
 *   normal: linear, rg = normal xy, b = roughness, a = ambient occlusion
 */
export async function loadMaterialArray(names, dir, size, onProgress) {
  const layers = names.length;
  const albedo = new Uint8Array(size * size * 4 * layers);
  const normal = new Uint8Array(size * size * 4 * layers);
  let done = 0;
  const all = await Promise.all(names.map(async (n) => {
    const [a, nm, m] = await Promise.all([
      loadBitmap(`${BASE}assets/${dir}/${n}_a.webp`),
      loadBitmap(`${BASE}assets/${dir}/${n}_n.webp`),
      loadBitmap(`${BASE}assets/${dir}/${n}_m.webp`),
    ]);
    done++;
    if (onProgress) onProgress(done / layers);
    return [a, nm, m];
  }));
  all.forEach(([a, nm, m], layer) => {
    const pa = pixels(a, size);
    const offset = layer * size * size * 4;
    for (let i = 0; i < size * size; i++) {
      albedo[offset + i * 4] = pa[i * 4];
      albedo[offset + i * 4 + 1] = pa[i * 4 + 1];
      albedo[offset + i * 4 + 2] = pa[i * 4 + 2];
    }
    const pn = pixels(nm, size);
    for (let i = 0; i < size * size; i++) {
      normal[offset + i * 4] = pn[i * 4];
      normal[offset + i * 4 + 1] = pn[i * 4 + 1];
      albedo[offset + i * 4 + 3] = pn[i * 4 + 2]; // height
    }
    const pm = pixels(m, size);
    for (let i = 0; i < size * size; i++) {
      normal[offset + i * 4 + 2] = pm[i * 4];     // roughness
      normal[offset + i * 4 + 3] = pm[i * 4 + 1]; // ao
    }
    a.close(); nm.close(); m.close();
  });
  const mk = (data, srgb) => {
    const t = new THREE.DataArrayTexture(data, size, size, layers);
    t.format = THREE.RGBAFormat;
    t.type = THREE.UnsignedByteType;
    t.wrapS = t.wrapT = THREE.RepeatWrapping;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.generateMipmaps = true;
    t.anisotropy = 8;
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    t.needsUpdate = true;
    return t;
  };
  return { albedo: mk(albedo, true), normal: mk(normal, false), layers };
}

/** Loads one material set as three regular textures (albedo sRGB, normal, masks). */
export async function loadMaterialSet(name, dir, anisotropy = 8) {
  const loader = new THREE.TextureLoader();
  const load = (suffix, srgb) => new Promise((resolve, reject) => {
    loader.load(`${BASE}assets/${dir}/${name}_${suffix}.webp`, (t) => {
      t.wrapS = t.wrapT = THREE.RepeatWrapping;
      t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
      t.anisotropy = anisotropy;
      t.generateMipmaps = true;
      t.minFilter = THREE.LinearMipmapLinearFilter;
      resolve(t);
    }, undefined, reject);
  });
  const [albedo, normal, masks] = await Promise.all([load('a', true), load('n', false), load('m', false)]);
  return { albedo, normal, masks };
}
