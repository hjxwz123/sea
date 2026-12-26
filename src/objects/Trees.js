// Tropical broadleaf trees (sea-almond / banyan-like silhouettes) for the vegetated interior:
// procedural branching wood + leaf-cluster cards with a canvas-painted leaf atlas, spherical crown
// normals for soft foliage shading, wind sway, three LODs and GPU instancing.
import * as THREE from 'three';
import { mulberry32 } from '../world/noise.js';
import { patchMaterial } from '../render/materials.js';
import { UpdateGate } from './UpdateGate.js';
import { TREE_STRIDE } from '../world/scatter.js';

export const TREE_VARIANTS = 6;
const LODS = 3;

function makeLeafTexture() {
  const S = 512;
  const c = document.createElement('canvas');
  c.width = S; c.height = S;
  const g = c.getContext('2d');
  g.fillStyle = 'rgba(60,90,30,0.01)';
  g.fillRect(0, 0, S, S);
  const rnd = mulberry32(42);
  const cols = [[52, 86, 26], [66, 104, 30], [44, 74, 22], [84, 116, 38], [58, 96, 34], [96, 120, 44]];
  // twigs
  g.strokeStyle = 'rgba(70,58,40,0.9)';
  g.lineWidth = 3;
  for (let i = 0; i < 7; i++) {
    g.beginPath();
    g.moveTo(S / 2, S * 0.98);
    const a = -Math.PI / 2 + (rnd() - 0.5) * 2.2;
    const l = S * (0.3 + rnd() * 0.25);
    g.quadraticCurveTo(S / 2 + Math.cos(a) * l * 0.5, S * 0.98 + Math.sin(a) * l * 0.5, S / 2 + Math.cos(a) * l, S * 0.98 + Math.sin(a) * l);
    g.stroke();
  }
  for (let i = 0; i < 230; i++) {
    // leaves fill a rounded cluster shape
    let x, y;
    do { x = rnd(); y = rnd(); } while ((x - 0.5) ** 2 / 0.22 + (y - 0.45) ** 2 / 0.19 > 1);
    x *= S; y *= S;
    const len = 26 + rnd() * 26, wid = len * (0.38 + rnd() * 0.12);
    const ang = Math.atan2(y - S * 0.9, x - S * 0.5) + (rnd() - 0.5) * 1.4;
    const col = cols[Math.floor(rnd() * cols.length)];
    const k = 0.8 + rnd() * 0.4;
    g.save();
    g.translate(x, y);
    g.rotate(ang);
    const grad = g.createLinearGradient(-len / 2, 0, len / 2, 0);
    grad.addColorStop(0, `rgb(${col[0] * k * 0.8 | 0},${col[1] * k * 0.8 | 0},${col[2] * k * 0.8 | 0})`);
    grad.addColorStop(1, `rgb(${Math.min(255, col[0] * k * 1.15) | 0},${Math.min(255, col[1] * k * 1.12) | 0},${Math.min(255, col[2] * k * 1.1) | 0})`);
    g.fillStyle = grad;
    g.beginPath();
    g.ellipse(0, 0, len / 2, wid / 2, 0, 0, Math.PI * 2);
    g.fill();
    g.strokeStyle = 'rgba(150,170,90,0.35)';
    g.lineWidth = 1;
    g.beginPath(); g.moveTo(-len / 2, 0); g.lineTo(len / 2, 0); g.stroke();
    g.restore();
  }
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 4;
  return t;
}

function tube(out, pts, radii, radial, color, windK) {
  const base = out.pos.length / 3;
  let arc = 0;
  const up = new THREE.Vector3(0, 1, 0);
  for (let i = 0; i < pts.length; i++) {
    const T = (i < pts.length - 1 ? pts[i + 1].clone().sub(pts[i]) : pts[i].clone().sub(pts[i - 1])).normalize();
    let N = new THREE.Vector3().crossVectors(T, Math.abs(T.y) > 0.95 ? new THREE.Vector3(1, 0, 0) : up).normalize();
    const B = new THREE.Vector3().crossVectors(T, N).normalize();
    if (i > 0) arc += pts[i].distanceTo(pts[i - 1]);
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const n = N.clone().multiplyScalar(Math.cos(a)).addScaledVector(B, Math.sin(a));
      const v = pts[i].clone().addScaledVector(n, radii[i]);
      out.pos.push(v.x, v.y, v.z);
      out.nor.push(n.x, n.y, n.z);
      out.uv.push(j / radial, arc / 1.1);
      out.col.push(color, color * 0.97, color * 0.93);
      out.wind.push(windK[i], 0, 0);
    }
  }
  const ring = radial + 1;
  for (let i = 0; i < pts.length - 1; i++) for (let j = 0; j < radial; j++) {
    const a = base + i * ring + j, b = a + 1, c = a + ring, d = c + 1;
    out.idx.push(a, b, c, b, d, c);
  }
}

function buildTree(seed, lod) {
  const rnd = mulberry32(seed * 3301 + 11);
  const H = 7 + rnd() * 6;
  const trunkH = H * (0.32 + rnd() * 0.14);
  const r0 = 0.2 + rnd() * 0.12;
  const wood = { pos: [], nor: [], uv: [], col: [], wind: [], idx: [] };
  const radial = [7, 5, 4][lod];
  const lean = new THREE.Vector3((rnd() - 0.5) * 0.25, 1, (rnd() - 0.5) * 0.25).normalize();
  const tpts = [], trad = [], twk = [];
  const ts = [6, 3, 2][lod];
  for (let i = 0; i <= ts; i++) {
    const t = i / ts;
    tpts.push(lean.clone().multiplyScalar(trunkH * t).add(new THREE.Vector3(Math.sin(t * 3 + seed) * 0.15 * t, 0, Math.cos(t * 2.3 + seed) * 0.12 * t)));
    trad.push(r0 * (1 - 0.3 * t) + 0.12 * Math.exp(-t * 6));
    twk.push(t * trunkH / H);
  }
  tube(wood, tpts, trad, radial, 0.62 + rnd() * 0.15, twk);
  const top = tpts[ts];
  const crownC = top.clone().add(new THREE.Vector3(0, (H - trunkH) * 0.45, 0));
  const crownR = (H - trunkH) * (0.8 + rnd() * 0.35);
  const tips = [];
  const nb = [6, 4, 0][lod] || 0;
  for (let b = 0; b < nb; b++) {
    const az = (b / nb) * Math.PI * 2 + rnd() * 0.6;
    const el = 0.45 + rnd() * 0.5;
    const L = crownR * (0.75 + rnd() * 0.35);
    const start = tpts[Math.max(1, ts - 1)].clone().lerp(top, rnd());
    const dir = new THREE.Vector3(Math.cos(az) * Math.cos(el), Math.sin(el), Math.sin(az) * Math.cos(el));
    const pts = [], rad = [], wk = [];
    const bs = lod === 0 ? 4 : 2;
    for (let i = 0; i <= bs; i++) {
      const t = i / bs;
      const p = start.clone().addScaledVector(dir, L * t);
      p.y += Math.sin(t * Math.PI) * L * 0.15 - t * t * L * 0.12;
      pts.push(p);
      rad.push(r0 * 0.5 * (1 - t * 0.75));
      wk.push(Math.min(1, p.y / H + t * 0.2));
    }
    tube(wood, pts, rad, Math.max(3, radial - 2), 0.6, wk);
    tips.push(pts[bs], pts[Math.floor(bs * 0.6)]);
  }
  // leaf cluster cards
  const leaf = { pos: [], nor: [], uv: [], wind: [], idx: [] };
  const nCards = [110, 46, 14][lod];
  for (let k = 0; k < nCards; k++) {
    // distribute cluster centres in an oblate crown volume, biased to the outer shell
    let p;
    if (tips.length && rnd() < 0.35) {
      p = tips[Math.floor(rnd() * tips.length)].clone().add(new THREE.Vector3((rnd() - 0.5) * 1.5, (rnd() - 0.3) * 1.0, (rnd() - 0.5) * 1.5));
    } else {
      const u = rnd() * 2 - 1, a = rnd() * Math.PI * 2, rr = Math.pow(rnd(), 0.35);
      const sxz = Math.sqrt(1 - u * u);
      p = crownC.clone().add(new THREE.Vector3(Math.cos(a) * sxz * crownR * rr, u * crownR * 0.55 * rr, Math.sin(a) * sxz * crownR * rr));
    }
    const size = (lod === 2 ? 3.2 : lod === 1 ? 2.3 : 1.6) * (0.8 + rnd() * 0.5);
    const out = p.clone().sub(crownC);
    const n = out.clone().normalize();
    // two crossed quads per cluster, roughly facing outward/up
    const facing = n.clone().lerp(new THREE.Vector3(0, 1, 0), 0.4).normalize();
    for (let q = 0; q < (lod === 2 ? 1 : 2); q++) {
      const t1 = new THREE.Vector3().crossVectors(facing, new THREE.Vector3(rnd() - 0.5, rnd() - 0.5, rnd() - 0.5)).normalize();
      const t2 = new THREE.Vector3().crossVectors(facing, t1).normalize();
      const ax = q === 0 ? t1 : t1.clone().lerp(facing, 0.7).normalize();
      const ay = q === 0 ? t2 : t2;
      const base = leaf.pos.length / 3;
      for (const [u, v] of [[0, 0], [1, 0], [1, 1], [0, 1]]) {
        const vv = p.clone().addScaledVector(ax, (u - 0.5) * size).addScaledVector(ay, (v - 0.5) * size);
        leaf.pos.push(vv.x, vv.y, vv.z);
        const nn = vv.clone().sub(crownC).normalize().lerp(new THREE.Vector3(0, 1, 0), 0.25).normalize();
        leaf.nor.push(nn.x, nn.y, nn.z);
        leaf.uv.push(u, v);
        leaf.wind.push(Math.min(1, vv.y / H), Math.min(1, out.length() / crownR), 1);
      }
      leaf.idx.push(base, base + 1, base + 2, base, base + 2, base + 3);
    }
  }
  const mk = (o, hasCol) => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(o.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(o.nor, 3));
    g.setAttribute('uv', new THREE.Float32BufferAttribute(o.uv, 2));
    if (hasCol) g.setAttribute('color', new THREE.Float32BufferAttribute(o.col, 3));
    g.setAttribute('aWind', new THREE.Float32BufferAttribute(o.wind, 3));
    g.setIndex(o.idx);
    g.computeBoundingSphere();
    return g;
  };
  return { wood: mk(wood, true), leaves: mk(leaf, false), height: H };
}

const TREE_WIND = /* glsl */ `
attribute vec3 aWind;
uniform float uWindTime;
uniform vec2 uWindDirT;
vec3 treeWind(vec3 pos, vec3 aw) {
  #ifdef USE_INSTANCING
    vec3 ip = instanceMatrix[3].xyz;
    vec3 lw = normalize(transpose(mat3(instanceMatrix)) * vec3(uWindDirT.x, 0.0, uWindDirT.y));
  #else
    vec3 ip = vec3(0.0);
    vec3 lw = vec3(uWindDirT.x, 0.0, uWindDirT.y);
  #endif
  float ph = dot(ip.xz, vec2(0.11, 0.19));
  float t = uWindTime;
  float sway = (sin(t * 0.7 + ph) * 0.6 + sin(t * 1.9 + ph * 1.7) * 0.2 + 0.4) * aw.x * aw.x * 0.25;
  vec3 d = lw * sway;
  d.y += sin(t * 4.3 + ph * 3.0 + pos.x * 1.7 + pos.z * 1.3) * 0.04 * aw.z * aw.y;
  d += lw * sin(t * 3.1 + ph + pos.y) * 0.05 * aw.z * aw.y;
  return pos + d;
}
`;

export class Trees {
  constructor({ quality, env, textures, scene }) {
    this.quality = quality;
    this.scene = scene;
    this.tiles = new Map();
    this.origin = new THREE.Vector3();
    this.leafTex = makeLeafTexture();
    this.windUniforms = { uWindTime: { value: 0 }, uWindDirT: { value: new THREE.Vector2(0.8, 0.6) } };
    this.variants = [];
    for (let v = 0; v < TREE_VARIANTS; v++) {
      const l = [];
      for (let k = 0; k < LODS; k++) l.push(buildTree(v * 7 + 3, k));
      this.variants.push(l);
    }
    const windVert = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n' + TREE_WIND)
        .replace('#include <begin_vertex>', 'vec3 transformed = treeWind(vec3(position), aWind);');
    };
    const mipBoost = `
      {
        vec2 tsz = vec2(512.0);
        vec2 ddxu = dFdx(vMapUv * tsz), ddyu = dFdy(vMapUv * tsz);
        float mipL = 0.5 * log2(max(max(dot(ddxu, ddxu), dot(ddyu, ddyu)), 1e-6));
        diffuseColor.a *= 1.0 + max(mipL, 0.0) * 0.3;
      }`;
    this.woodMat = new THREE.MeshStandardMaterial({ map: textures.bark.albedo, normalMap: textures.bark.normal, roughness: 0.95, vertexColors: true });
    patchMaterial(this.woodMat, env, { key: 'tree-wood', uniforms: this.windUniforms, onCompile: windVert });
    this.leafMat = new THREE.MeshStandardMaterial({
      map: this.leafTex, roughness: 0.7, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: quality.msaa > 0,
    });
    patchMaterial(this.leafMat, env, {
      key: 'tree-leaf', uniforms: this.windUniforms, foliage: true, translucency: 0.75,
      onCompile: (shader) => {
        windVert(shader);
        shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>', mipBoost + `
          #ifdef ALPHA_TO_COVERAGE
            diffuseColor.a = smoothstep(alphaTest - fwidth(diffuseColor.a) * 0.7, alphaTest + fwidth(diffuseColor.a) * 0.7, diffuseColor.a);
            if (diffuseColor.a < 0.02) discard;
          #else
            if (diffuseColor.a < alphaTest) discard;
          #endif`);
      },
    });
    const depthWind = (shader) => { Object.assign(shader.uniforms, this.windUniforms); windVert(shader); };
    this.woodDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    this.woodDepth.onBeforeCompile = depthWind;
    this.woodDepth.customProgramCacheKey = () => 'tree-wood-depth';
    this.leafDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: this.leafTex, alphaTest: 0.5, side: THREE.DoubleSide });
    this.leafDepth.onBeforeCompile = (shader) => {
      depthWind(shader);
      shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>', mipBoost + '\n#include <alphatest_fragment>');
    };
    this.leafDepth.customProgramCacheKey = () => 'tree-leaf-depth';
    this.meshes = [];
    for (let v = 0; v < TREE_VARIANTS; v++) {
      const row = [];
      for (let l = 0; l < LODS; l++) row.push(this._make(v, l, 64));
      this.meshes.push(row);
    }
    this.frustum = new THREE.Frustum();
    this.projScreen = new THREE.Matrix4();
    this.near = [];
    this.count = 0;
    this.lodDist = [quality.palmLodDist[0] * 0.9, quality.palmLodDist[1] * 0.85];
    this.maxDist = quality.treeRadius;
  }

  _make(v, l, cap) {
    const g = this.variants[v][l];
    const wood = new THREE.InstancedMesh(g.wood, this.woodMat, cap);
    const leaves = new THREE.InstancedMesh(g.leaves, this.leafMat, cap);
    for (const m of [wood, leaves]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = l < 2;
      m.receiveShadow = true;
      this.scene.add(m);
    }
    wood.customDepthMaterial = this.woodDepth;
    leaves.customDepthMaterial = this.leafDepth;
    return { wood, leaves, cap };
  }

  _ensure(v, l, n) {
    const e = this.meshes[v][l];
    if (n <= e.cap) return e;
    let cap = e.cap;
    while (cap < n) cap *= 2;
    for (const m of [e.wood, e.leaves]) { this.scene.remove(m); m.dispose(); }
    const ne = this._make(v, l, cap);
    this.meshes[v][l] = ne;
    return ne;
  }

  setOrigin(o) { this.origin.copy(o); this.version = (this.version || 0) + 1; }

  addTile(key, data) {
    this.version = (this.version || 0) + 1;
    if (!data || !data.length) { this.tiles.set(key, null); return; }
    const n = data.length / TREE_STRIDE;
    let cx = 0, cz = 0;
    for (let i = 0; i < n; i++) { cx += data[i * TREE_STRIDE]; cz += data[i * TREE_STRIDE + 2]; }
    cx /= n; cz /= n;
    let rad = 0;
    for (let i = 0; i < n; i++) rad = Math.max(rad, Math.hypot(data[i * TREE_STRIDE] - cx, data[i * TREE_STRIDE + 2] - cz));
    this.tiles.set(key, { n, data, cx, cz, rad: rad + 12 });
  }

  removeTile(key) { if (this.tiles.delete(key)) this.version = (this.version || 0) + 1; }

  update(camera, camWorld, time) {
    this.windUniforms.uWindTime.value = time;
    if (!this.gate) this.gate = new UpdateGate(0.3, 0.6);
    if (!this.gate.check(camera, camWorld, this.version || 0)) return;
    this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen, THREE.WebGLCoordinateSystem, camera.reversedDepth);
    const planes = this.frustum.planes;
    const ox = this.origin.x, oz = this.origin.z;
    const counts = this._counts || (this._counts = new Int32Array(TREE_VARIANTS * LODS));
    counts.fill(0);
    const sel = this._sel || (this._sel = []);
    sel.length = 0;
    const near = this.near;
    near.length = 0;
    const [d0, d1] = this.lodDist;
    const maxD = this.maxDist;
    for (const t of this.tiles.values()) {
      if (!t) continue;
      if (Math.hypot(t.cx - camWorld.x, t.cz - camWorld.z) - t.rad > maxD) continue;
      const d = t.data;
      for (let i = 0; i < t.n; i++) {
        const o = i * TREE_STRIDE;
        const x = d[o], y = d[o + 1], z = d[o + 2], s = d[o + 4];
        const dx = x - camWorld.x, dz = z - camWorld.z, dy = y + 5 * s - camWorld.y;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist < 30) near.push(x, z, 0.35 * s);
        if (dist > maxD) continue;
        const r = 8 * s, rx = x - ox, ry = y + 5 * s, rz = z - oz;
        const margin = dist < 150 ? 25 : 0;
        let vis = true;
        for (let p = 0; p < 6; p++) {
          const pl = planes[p];
          if (pl.normal.x * rx + pl.normal.y * ry + pl.normal.z * rz + pl.constant < -(r + margin)) { vis = false; break; }
        }
        if (!vis) continue;
        const lod = dist < d0 ? 0 : dist < d1 ? 1 : 2;
        const v = d[o + 5] | 0;
        counts[v * LODS + lod]++;
        sel.push(t, i, v * LODS + lod);
      }
    }
    for (let v = 0; v < TREE_VARIANTS; v++) for (let l = 0; l < LODS; l++) {
      const e = this._ensure(v, l, counts[v * LODS + l]);
      e.wood.count = e.leaves.count = counts[v * LODS + l];
    }
    const cursors = this._cursors || (this._cursors = new Int32Array(TREE_VARIANTS * LODS));
    cursors.fill(0);
    for (let k = 0; k < sel.length; k += 3) {
      const t = sel[k], i = sel[k + 1], slot = sel[k + 2];
      const v = (slot / LODS) | 0, l = slot % LODS;
      const e = this.meshes[v][l];
      const c = cursors[slot]++;
      const o = i * TREE_STRIDE, d = t.data;
      const s = d[o + 4], cs = Math.cos(d[o + 3]) * s, sn = Math.sin(d[o + 3]) * s;
      for (const m of [e.wood, e.leaves]) {
        const a = m.instanceMatrix.array, q = c * 16;
        a[q] = cs; a[q + 1] = 0; a[q + 2] = -sn; a[q + 3] = 0;
        a[q + 4] = 0; a[q + 5] = s; a[q + 6] = 0; a[q + 7] = 0;
        a[q + 8] = sn; a[q + 9] = 0; a[q + 10] = cs; a[q + 11] = 0;
        a[q + 12] = d[o] - ox; a[q + 13] = d[o + 1]; a[q + 14] = d[o + 2] - oz; a[q + 15] = 1;
      }
    }
    let total = 0;
    for (let v = 0; v < TREE_VARIANTS; v++) for (let l = 0; l < LODS; l++) {
      const e = this.meshes[v][l];
      for (const m of [e.wood, e.leaves]) {
        if (m.count) {
          m.instanceMatrix.clearUpdateRanges();
          m.instanceMatrix.addUpdateRange(0, m.count * 16);
          m.instanceMatrix.needsUpdate = true;
        }
      }
      total += e.wood.count;
    }
    this.count = total;
  }
}
