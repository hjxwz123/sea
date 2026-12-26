// Coconut palms (Cocos nucifera), generated procedurally: curved leaning trunks with a swollen base,
// V-folded pinnate fronds (canvas-generated leaflet atlas, alpha-to-coverage), coconut clusters,
// wind sway / frond flutter in the vertex shader (shared with the shadow pass), leaf translucency.
import * as THREE from 'three';
import { mergeGeometries } from 'three/addons/utils/BufferGeometryUtils.js';
import { mulberry32 } from '../world/noise.js';
import { patchMaterial } from '../render/materials.js';
import { UpdateGate } from './UpdateGate.js';
import { PALM_STRIDE } from '../world/scatter.js';

export const PALM_VARIANTS = 8;
const LODS = 3;

// ------------------------------------------------------------------------------------------------
// frond texture atlas: left half = living frond, right half = dead frond
function drawFrond(g, x0, W, H, dead, seed) {
  const rnd = mulberry32(seed);
  const cx = x0 + W / 2;
  const N = 74;
  const baseCols = dead
    ? [[118, 92, 58], [140, 116, 78], [102, 82, 54], [156, 132, 92]]
    : [[92, 118, 34], [118, 138, 44], [76, 102, 30], [140, 150, 52], [104, 128, 38]];
  for (const side of [-1, 1]) {
    for (let i = 0; i < N; i++) {
      const v = 0.035 + (i / N) * 0.95 + (rnd() - 0.5) * 0.006;
      if (rnd() < (dead ? 0.16 : 0.05)) continue;
      const yBase = H * (1 - v);
      const ang = ((dead ? 48 : 34) + rnd() * 10) * Math.PI / 180;
      const reach = (W / 2 - 3) * (v < 0.08 ? 0.5 + v * 6 : 1) * (0.9 + rnd() * 0.1) * (dead && rnd() < 0.3 ? 0.6 : 1);
      const xs = cx + side * 2.5, ys = yBase;
      const xe = cx + side * reach, ye = yBase - reach * Math.tan(ang) * 0.75;
      const wMax = (dead ? 5 : 7.5) + rnd() * 3;
      const col = baseCols[Math.floor(rnd() * baseCols.length)];
      const k = 0.85 + rnd() * 0.3;
      const grad = g.createLinearGradient(xs, ys, xe, ye);
      const c0 = `rgb(${Math.min(255, col[0] * k * 0.85) | 0},${Math.min(255, col[1] * k * 0.85) | 0},${Math.min(255, col[2] * k * 0.8) | 0})`;
      const c1 = `rgb(${Math.min(255, col[0] * k * 1.08) | 0},${Math.min(255, col[1] * k * 1.06) | 0},${Math.min(255, col[2] * k) | 0})`;
      const brownTip = rnd() < (dead ? 0.6 : 0.18);
      grad.addColorStop(0, c0);
      grad.addColorStop(0.55, c1);
      grad.addColorStop(1, brownTip ? 'rgb(132,108,64)' : c1);
      g.fillStyle = grad;
      // leaflet outline: narrow at the rachis, widest at ~30%, pointed tip, gentle droop curve
      const dx = xe - xs, dy = ye - ys;
      const len = Math.hypot(dx, dy);
      const nx = -dy / len, ny = dx / len;
      const droop = (rnd() * 0.08 + 0.04) * len;
      const p = (t, w) => [xs + dx * t + nx * w + nx * droop * Math.sin(t * Math.PI) * side, ys + dy * t + ny * w + ny * droop * Math.sin(t * Math.PI) * side];
      g.beginPath();
      const steps = 10;
      for (let s = 0; s <= steps; s++) {
        const t = s / steps;
        const w = wMax * 0.5 * Math.pow(Math.sin(Math.min(1, t * 1.05) * Math.PI), 0.6) * (1 - t * 0.35);
        const [px, py] = p(t, w);
        if (s === 0) g.moveTo(px, py); else g.lineTo(px, py);
      }
      for (let s = steps; s >= 0; s--) {
        const t = s / steps;
        const w = wMax * 0.5 * Math.pow(Math.sin(Math.min(1, t * 1.05) * Math.PI), 0.6) * (1 - t * 0.35);
        const [px, py] = p(t, -w);
        g.lineTo(px, py);
      }
      g.closePath();
      g.fill();
      // midrib highlight
      g.strokeStyle = dead ? 'rgba(170,150,110,0.5)' : 'rgba(190,190,90,0.45)';
      g.lineWidth = 0.8;
      g.beginPath();
      const [ax, ay] = p(0.02, 0), [bx, by] = p(0.5, 0), [ex, ey] = p(0.95, 0);
      g.moveTo(ax, ay); g.quadraticCurveTo(bx, by, ex, ey);
      g.stroke();
    }
  }
  // rachis
  const rg = g.createLinearGradient(0, H, 0, 0);
  rg.addColorStop(0, dead ? 'rgb(130,104,70)' : 'rgb(150,140,70)');
  rg.addColorStop(1, dead ? 'rgb(120,98,66)' : 'rgb(120,130,50)');
  g.fillStyle = rg;
  g.beginPath();
  g.moveTo(cx - 5, H); g.lineTo(cx + 5, H); g.lineTo(cx + 1, 0); g.lineTo(cx - 1, 0);
  g.closePath();
  g.fill();
}

function makeFrondTexture() {
  const W = 256, H = 1024;
  const c = document.createElement('canvas');
  c.width = W * 2; c.height = H;
  const g = c.getContext('2d');
  // near-transparent green background so mip levels do not bleed black fringes
  g.fillStyle = 'rgba(100,120,40,0.01)';
  g.fillRect(0, 0, W, H);
  g.fillStyle = 'rgba(128,104,66,0.01)';
  g.fillRect(W, 0, W, H);
  drawFrond(g, 0, W, H, false, 7);
  drawFrond(g, W, W, H, true, 19);
  const t = new THREE.CanvasTexture(c);
  t.colorSpace = THREE.SRGBColorSpace;
  t.anisotropy = 8;
  t.generateMipmaps = true;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.wrapS = THREE.ClampToEdgeWrapping;
  t.wrapT = THREE.ClampToEdgeWrapping;
  return t;
}

// ------------------------------------------------------------------------------------------------
function buildPalm(seed, lod, strongLean) {
  const rnd = mulberry32(seed * 7717 + 3);
  const H = 9.5 + rnd() * 6.5;
  const lean = (strongLean ? 0.28 + rnd() * 0.35 : rnd() * 0.16);
  const curveK = 0.35 + rnd() * 0.5;
  const segs = [34, 10, 5][lod];
  const radial = [14, 8, 5][lod];
  const r0 = 0.2 + rnd() * 0.05;

  // trunk centreline
  const pts = [], tans = [];
  let p = new THREE.Vector3();
  const d0 = new THREE.Vector3(Math.sin(lean), Math.cos(lean), 0);
  const up = new THREE.Vector3(0, 1, 0);
  const wob = rnd() * 6.28;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    const d = d0.clone().lerp(up, Math.min(1, curveK * Math.pow(t, 1.15))).normalize();
    d.z += Math.sin(t * 3.0 + wob) * 0.04;
    d.normalize();
    pts.push(p.clone());
    tans.push(d.clone());
    p.addScaledVector(d, H / segs);
  }
  const top = pts[segs].clone();
  const topDir = tans[segs].clone();

  const tPos = [], tNor = [], tUv = [], tCol = [], tWind = [], tIdx = [];
  const zRef = new THREE.Vector3(0, 0, 1);
  let arc = 0;
  for (let i = 0; i <= segs; i++) {
    const t = i / segs;
    if (i > 0) arc += pts[i].distanceTo(pts[i - 1]);
    const T = tans[i];
    const N = new THREE.Vector3().crossVectors(zRef, T).normalize();
    const B = new THREE.Vector3().crossVectors(T, N).normalize();
    const hReal = t * H;
    const r = r0 * (1 - 0.32 * t) + 0.16 * Math.exp(-hReal / 0.55) + 0.05 * Math.exp(-hReal / 2.2);
    for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const n = N.clone().multiplyScalar(Math.cos(a)).addScaledVector(B, Math.sin(a));
      const v = pts[i].clone().addScaledVector(n, r);
      tPos.push(v.x, v.y, v.z);
      tNor.push(n.x, n.y, n.z);
      tUv.push((j / radial) * 2, arc / 0.85);
      const shade = (0.62 + 0.14 * Math.min(1, hReal / 1.5)) * (0.9 + 0.1 * Math.sin(hReal * 1.7 + seed));
      tCol.push(shade, shade * 0.95, shade * 0.88);
      tWind.push(t, 0, 0);
    }
  }
  const ring = radial + 1;
  for (let i = 0; i < segs; i++) for (let j = 0; j < radial; j++) {
    const a = i * ring + j, b = a + 1, c = a + ring, d = c + 1;
    tIdx.push(a, b, c, b, d, c);
  }
  // crown shaft cap (fibrous, darker)
  {
    const base = tPos.length / 3;
    const capH = 0.55;
    const rTop = r0 * 0.68;
    const N = new THREE.Vector3().crossVectors(zRef, topDir).normalize();
    const B = new THREE.Vector3().crossVectors(topDir, N).normalize();
    for (let k = 0; k <= 1; k++) for (let j = 0; j <= radial; j++) {
      const a = (j / radial) * Math.PI * 2;
      const n = N.clone().multiplyScalar(Math.cos(a)).addScaledVector(B, Math.sin(a));
      const rr = k === 0 ? rTop * 1.25 : rTop * 0.6;
      const v = top.clone().addScaledVector(topDir, k * capH).addScaledVector(n, rr);
      tPos.push(v.x, v.y, v.z);
      tNor.push(n.x, n.y + 0.3, n.z);
      tUv.push((j / radial) * 2, (arc + k * capH) / 0.85);
      tCol.push(0.36, 0.33, 0.24);
      tWind.push(1, 0, 0);
    }
    for (let j = 0; j < radial; j++) {
      const a = base + j, b = a + 1, c = a + ring, d = c + 1;
      tIdx.push(a, b, c, b, d, c);
    }
  }
  // coconuts
  if (lod < 2) {
    const nc = 7 + Math.floor(rnd() * 8);
    const sph = new THREE.IcosahedronGeometry(1, lod === 0 ? 1 : 0);
    const sp = sph.attributes.position, sn = sph.attributes.normal;
    const N = new THREE.Vector3().crossVectors(zRef, topDir).normalize();
    const B = new THREE.Vector3().crossVectors(topDir, N).normalize();
    for (let k = 0; k < nc; k++) {
      const a = rnd() * Math.PI * 2;
      const rr = 0.24 + rnd() * 0.12;
      const center = top.clone().addScaledVector(topDir, -0.15 - rnd() * 0.35)
        .addScaledVector(N, Math.cos(a) * rr).addScaledVector(B, Math.sin(a) * rr);
      const s = 0.11 + rnd() * 0.035;
      const ripe = rnd();
      const col = ripe < 0.6 ? [0.2 + rnd() * 0.08, 0.26 + rnd() * 0.08, 0.05] : [0.42, 0.3 + rnd() * 0.06, 0.1];
      const base = tPos.length / 3;
      for (let i = 0; i < sp.count; i++) {
        tPos.push(center.x + sp.getX(i) * s, center.y + sp.getY(i) * s * 1.15, center.z + sp.getZ(i) * s);
        tNor.push(sn.getX(i), sn.getY(i), sn.getZ(i));
        tUv.push(0.1 + sp.getX(i) * 0.05, 0.2 + sp.getY(i) * 0.05);
        tCol.push(col[0] * 2.2, col[1] * 2.2, col[2] * 2.2);
        tWind.push(1, 0, 0);
      }
      for (let i = 0; i < sp.count; i++) tIdx.push(base + i);
    }
  }
  const trunk = new THREE.BufferGeometry();
  trunk.setAttribute('position', new THREE.Float32BufferAttribute(tPos, 3));
  trunk.setAttribute('normal', new THREE.Float32BufferAttribute(tNor, 3));
  trunk.setAttribute('uv', new THREE.Float32BufferAttribute(tUv, 2));
  trunk.setAttribute('color', new THREE.Float32BufferAttribute(tCol, 3));
  trunk.setAttribute('aWind', new THREE.Float32BufferAttribute(tWind, 3));
  trunk.setIndex(tIdx);
  trunk.computeBoundingSphere();

  // fronds
  const F = [Math.floor(24 + rnd() * 8), 16, 9][lod];
  const S = [12, 6, 3][lod];
  const scaleK = Math.pow(H / 12, 0.3);
  const fPos = [], fNor = [], fUv = [], fWind = [], fIdx = [];
  const crown = top.clone().addScaledVector(topDir, 0.4);
  const ages = [];
  for (let i = 0; i < F; i++) ages.push(rnd());
  ages.sort((a, b) => a - b);
  for (let i = 0; i < F; i++) {
    const age = ages[i];
    const dead = lod < 2 && age > 0.93;
    const phi = i * 2.39996 + rnd() * 0.3;
    let e0 = THREE.MathUtils.lerp(1.15, -0.35, age) + (rnd() - 0.5) * 0.25;
    if (dead) e0 = -1.25 - rnd() * 0.2;
    const L = (dead ? 3.2 : 4.2 + rnd() * 1.6) * scaleK;
    const droop = dead ? 0.15 : 0.75 + age * 0.35 + rnd() * 0.5;
    const Wmax = (dead ? 0.6 : 0.95 + rnd() * 0.2) * scaleK;
    const twist = (rnd() - 0.5) * 0.7;
    const base = fPos.length / 3;
    let P = crown.clone().add(new THREE.Vector3(Math.cos(phi) * 0.18, -0.05, Math.sin(phi) * 0.18));
    const sections = [];
    for (let k = 0; k <= S; k++) {
      const s = k / S;
      const e = e0 - droop * Math.pow(s, 1.6);
      const T = new THREE.Vector3(Math.cos(e) * Math.cos(phi), Math.sin(e), Math.cos(e) * Math.sin(phi));
      if (k > 0) P = P.clone().addScaledVector(sections[k - 1].T, L / S);
      sections.push({ P: P.clone(), T, s });
    }
    for (const sec of sections) {
      const { P: Pp, T, s } = sec;
      let Lat = new THREE.Vector3().crossVectors(T, up);
      if (Lat.lengthSq() < 1e-6) Lat.set(1, 0, 0);
      Lat.normalize();
      let U = new THREE.Vector3().crossVectors(Lat, T).normalize();
      const tw = twist * s;
      const Lr = Lat.clone().multiplyScalar(Math.cos(tw)).addScaledVector(U, Math.sin(tw));
      const Ur = U.clone().multiplyScalar(Math.cos(tw)).addScaledVector(Lat, -Math.sin(tw));
      const prof = Math.max(0.12, Math.pow(Math.sin(Math.min(1, s * 1.15 + 0.08) * Math.PI), 0.7) * (1 - 0.25 * s));
      const w = Wmax * (s < 0.06 ? 0.4 : prof);
      const fold = (dead ? 0.9 : 0.38) + 0.55 * s;
      const left = Pp.clone().addScaledVector(Lr, -w * Math.cos(fold)).addScaledVector(Ur, -w * Math.sin(fold));
      const right = Pp.clone().addScaledVector(Lr, w * Math.cos(fold)).addScaledVector(Ur, -w * Math.sin(fold));
      const nL = Ur.clone().multiplyScalar(Math.cos(fold)).addScaledVector(Lr, -Math.sin(fold)).normalize().lerp(up, 0.35).normalize();
      const nR = Ur.clone().multiplyScalar(Math.cos(fold)).addScaledVector(Lr, Math.sin(fold)).normalize().lerp(up, 0.35).normalize();
      const nC = Ur.clone().lerp(up, 0.35).normalize();
      const u0 = dead ? 0.5 : 0.0;
      for (const [v, n, u, edge] of [[left, nL, u0, 1], [Pp, nC, u0 + 0.25, 0], [right, nR, u0 + 0.5, 1]]) {
        fPos.push(v.x, v.y, v.z);
        fNor.push(n.x, n.y, n.z);
        fUv.push(u, s);
        fWind.push(1, s, edge);
      }
    }
    for (let k = 0; k < S; k++) {
      const a = base + k * 3;
      fIdx.push(a, a + 3, a + 1, a + 1, a + 3, a + 4);
      fIdx.push(a + 1, a + 4, a + 2, a + 2, a + 4, a + 5);
    }
  }
  const fronds = new THREE.BufferGeometry();
  fronds.setAttribute('position', new THREE.Float32BufferAttribute(fPos, 3));
  fronds.setAttribute('normal', new THREE.Float32BufferAttribute(fNor, 3));
  fronds.setAttribute('uv', new THREE.Float32BufferAttribute(fUv, 2));
  fronds.setAttribute('aWind', new THREE.Float32BufferAttribute(fWind, 3));
  fronds.setIndex(fIdx);
  fronds.computeBoundingSphere();
  return { trunk, fronds, height: H, top };
}

// ------------------------------------------------------------------------------------------------
const WIND_GLSL = /* glsl */ `
attribute vec3 aWind;
uniform float uWindTime;
uniform vec2 uWindDirP;
uniform float uWindStrength;
vec3 palmWind(vec3 pos, vec3 aw) {
  #ifdef USE_INSTANCING
    vec3 ip = instanceMatrix[3].xyz;
    vec3 lw = normalize(transpose(mat3(instanceMatrix)) * vec3(uWindDirP.x, 0.0, uWindDirP.y));
  #else
    vec3 ip = vec3(0.0);
    vec3 lw = vec3(uWindDirP.x, 0.0, uWindDirP.y);
  #endif
  float ph = dot(ip.xz, vec2(0.131, 0.173));
  float t = uWindTime;
  float gust = 0.65 + 0.35 * sin(t * 0.21 + ph * 0.3);
  float sway = (sin(t * 0.85 + ph) * 0.6 + sin(t * 1.63 + ph * 1.7) * 0.25 + 0.55) * uWindStrength * gust;
  float hf = aw.x;
  vec3 d = lw * sway * hf * hf * 0.32;
  float s = aw.y, e = aw.z;
  float flutter = sin(t * 2.7 + ph * 2.0 + s * 3.5) * 0.14 * s * s + sin(t * 8.1 + ph * 5.0 + s * 11.0 + e * 2.0) * 0.035 * e * (0.3 + s);
  d.y += flutter * uWindStrength * gust;
  d += lw * s * s * 0.28 * uWindStrength * gust * (0.7 + 0.3 * sin(t * 1.4 + ph));
  return pos + d;
}
`;

export class Palms {
  constructor({ quality, env, textures, scene }) {
    this.quality = quality;
    this.scene = scene;
    this.tiles = new Map();
    this.origin = new THREE.Vector3();
    this.lodDist = quality.palmLodDist;
    this.frondTex = makeFrondTexture();
    this.windUniforms = {
      uWindTime: { value: 0 },
      uWindDirP: { value: new THREE.Vector2(0.8, 0.6) },
      uWindStrength: { value: 0.75 },
    };
    this.variants = [];
    for (let v = 0; v < PALM_VARIANTS; v++) {
      const lods = [];
      for (let l = 0; l < LODS; l++) lods.push(buildPalm(v * 13 + 1, l, v < 4));
      this.variants.push(lods);
    }

    const windVert = (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\n' + WIND_GLSL)
        .replace('#include <begin_vertex>', 'vec3 transformed = palmWind(vec3(position), aWind);');
    };

    const trunkMat = new THREE.MeshStandardMaterial({
      map: textures.bark.albedo, normalMap: textures.bark.normal, roughness: 0.92, metalness: 0, vertexColors: true,
      normalScale: new THREE.Vector2(1.2, 1.2),
    });
    patchMaterial(trunkMat, env, { key: 'palm-trunk', uniforms: this.windUniforms, onCompile: windVert });
    const frondMat = new THREE.MeshStandardMaterial({
      map: this.frondTex, roughness: 0.62, metalness: 0, side: THREE.DoubleSide,
      alphaTest: 0.5, alphaToCoverage: quality.msaa > 0,
    });
    patchMaterial(frondMat, env, {
      key: 'palm-frond', uniforms: this.windUniforms, foliage: true, translucency: 0.9,
      onCompile: (shader) => {
        windVert(shader);
        // keep alpha-to-coverage leaf coverage stable across mip levels
        shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>', `
          {
            // preserve leaf coverage in distant mip levels (alpha boost by estimated mip level)
            vec2 tsz = vec2(512.0, 1024.0);
            vec2 ddxu = dFdx(vMapUv * tsz), ddyu = dFdy(vMapUv * tsz);
            float mipL = 0.5 * log2(max(max(dot(ddxu, ddxu), dot(ddyu, ddyu)), 1e-6));
            diffuseColor.a *= 1.0 + max(mipL, 0.0) * 0.32;
          }
          #ifdef ALPHA_TO_COVERAGE
            diffuseColor.a = smoothstep(alphaTest - fwidth(diffuseColor.a) * 0.7, alphaTest + fwidth(diffuseColor.a) * 0.7, diffuseColor.a * 1.15);
            if (diffuseColor.a < 0.02) discard;
          #else
            if (diffuseColor.a < alphaTest) discard;
          #endif`);
      },
    });
    this.trunkMat = trunkMat;
    this.frondMat = frondMat;
    const depthWind = (shader) => {
      Object.assign(shader.uniforms, this.windUniforms);
      windVert(shader);
    };
    this.trunkDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    this.trunkDepth.onBeforeCompile = depthWind;
    this.trunkDepth.customProgramCacheKey = () => 'palm-trunk-depth';
    this.frondDepth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: this.frondTex, alphaTest: 0.5, side: THREE.DoubleSide });
    this.frondDepth.onBeforeCompile = (shader) => {
      depthWind(shader);
      shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>', `
        {
          vec2 tsz = vec2(512.0, 1024.0);
          vec2 ddxu = dFdx(vMapUv * tsz), ddyu = dFdy(vMapUv * tsz);
          float mipL = 0.5 * log2(max(max(dot(ddxu, ddxu), dot(ddyu, ddyu)), 1e-6));
          diffuseColor.a *= 1.0 + max(mipL, 0.0) * 0.32;
        }
        #include <alphatest_fragment>`);
    };
    this.frondDepth.customProgramCacheKey = () => 'palm-frond-depth';

    this.meshes = []; // [variant][lod] = { trunk, fronds, cap }
    for (let v = 0; v < PALM_VARIANTS; v++) {
      const row = [];
      for (let l = 0; l < LODS; l++) row.push(this._make(v, l, 32));
      this.meshes.push(row);
    }
    this.frustum = new THREE.Frustum();
    this.projScreen = new THREE.Matrix4();
    this.near = [];
    this.count = 0;
  }

  _make(v, l, cap) {
    const geo = this.variants[v][l];
    const trunk = new THREE.InstancedMesh(geo.trunk, this.trunkMat, cap);
    const fronds = new THREE.InstancedMesh(geo.fronds, this.frondMat, cap);
    for (const m of [trunk, fronds]) {
      m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = l < 2;
      m.receiveShadow = true;
      this.scene.add(m);
    }
    trunk.customDepthMaterial = this.trunkDepth;
    fronds.customDepthMaterial = this.frondDepth;
    return { trunk, fronds, cap };
  }

  _ensure(v, l, n) {
    const e = this.meshes[v][l];
    if (n <= e.cap) return e;
    let cap = e.cap;
    while (cap < n) cap *= 2;
    for (const m of [e.trunk, e.fronds]) { this.scene.remove(m); m.dispose(); }
    const ne = this._make(v, l, cap);
    this.meshes[v][l] = ne;
    return ne;
  }

  setOrigin(o) { this.origin.copy(o); this.version = (this.version || 0) + 1; }

  addTile(key, data) {
    this.version = (this.version || 0) + 1;
    const n = data.length / PALM_STRIDE;
    if (!n) { this.tiles.set(key, null); return; }
    const info = new Float64Array(n * 5); // x y z scale variant
    const rot = new Float32Array(n * 2);
    let cx = 0, cz = 0;
    for (let i = 0; i < n; i++) {
      const o = i * PALM_STRIDE;
      const lean = data[o + 6];
      const variant = (lean > 0.22 ? 0 : 4) + (Math.floor(data[o + 5]) % 4);
      info[i * 5] = data[o]; info[i * 5 + 1] = data[o + 1]; info[i * 5 + 2] = data[o + 2];
      info[i * 5 + 3] = data[o + 4]; info[i * 5 + 4] = variant;
      rot[i * 2] = Math.cos(data[o + 3]); rot[i * 2 + 1] = Math.sin(data[o + 3]);
      cx += data[o]; cz += data[o + 2];
    }
    cx /= n; cz /= n;
    let rad = 0;
    for (let i = 0; i < n; i++) rad = Math.max(rad, Math.hypot(info[i * 5] - cx, info[i * 5 + 2] - cz));
    this.tiles.set(key, { n, info, rot, cx, cz, rad: rad + 12 });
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
    const counts = this._counts || (this._counts = new Int32Array(PALM_VARIANTS * LODS));
    counts.fill(0);
    const sel = this._sel || (this._sel = []);
    sel.length = 0;
    const near = this.near;
    near.length = 0;
    const [d0, d1] = this.lodDist;
    const maxDist = d1 * 4.5;
    for (const t of this.tiles.values()) {
      if (!t) continue;
      const tdist = Math.hypot(t.cx - camWorld.x, t.cz - camWorld.z);
      if (tdist - t.rad > maxDist) continue;
      const info = t.info;
      for (let i = 0; i < t.n; i++) {
        const x = info[i * 5], y = info[i * 5 + 1], z = info[i * 5 + 2], s = info[i * 5 + 3];
        const dx = x - camWorld.x, dz = z - camWorld.z, dy = y + 7 * s - camWorld.y;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist < 30) near.push(x, z, 0.32 * s);
        if (dist > maxDist) continue;
        const r = 9 * s;
        const rx = x - ox, ry = y + 6 * s, rz = z - oz;
        const margin = dist < 150 ? 30 : 0;
        let vis = true;
        for (let p = 0; p < 6; p++) {
          const pl = planes[p];
          if (pl.normal.x * rx + pl.normal.y * ry + pl.normal.z * rz + pl.constant < -(r + margin)) { vis = false; break; }
        }
        if (!vis) continue;
        const lod = dist < d0 ? 0 : dist < d1 ? 1 : 2;
        const v = info[i * 5 + 4];
        counts[v * LODS + lod]++;
        sel.push(t, i, v * LODS + lod);
      }
    }
    for (let v = 0; v < PALM_VARIANTS; v++) for (let l = 0; l < LODS; l++) {
      const e = this._ensure(v, l, counts[v * LODS + l]);
      e.trunk.count = e.fronds.count = counts[v * LODS + l];
    }
    const cursors = this._cursors || (this._cursors = new Int32Array(PALM_VARIANTS * LODS));
    cursors.fill(0);
    for (let k = 0; k < sel.length; k += 3) {
      const t = sel[k], i = sel[k + 1], slot = sel[k + 2];
      const v = (slot / LODS) | 0, l = slot % LODS;
      const e = this.meshes[v][l];
      const c = cursors[slot]++;
      const s = t.info[i * 5 + 3];
      const cs = t.rot[i * 2] * s, sn = t.rot[i * 2 + 1] * s;
      for (const m of [e.trunk, e.fronds]) {
        const a = m.instanceMatrix.array, o = c * 16;
        a[o] = cs; a[o + 1] = 0; a[o + 2] = -sn; a[o + 3] = 0;
        a[o + 4] = 0; a[o + 5] = s; a[o + 6] = 0; a[o + 7] = 0;
        a[o + 8] = sn; a[o + 9] = 0; a[o + 10] = cs; a[o + 11] = 0;
        a[o + 12] = t.info[i * 5] - ox; a[o + 13] = t.info[i * 5 + 1]; a[o + 14] = t.info[i * 5 + 2] - oz; a[o + 15] = 1;
      }
    }
    let total = 0;
    for (let v = 0; v < PALM_VARIANTS; v++) for (let l = 0; l < LODS; l++) {
      const e = this.meshes[v][l];
      for (const m of [e.trunk, e.fronds]) {
        if (m.count) {
          m.instanceMatrix.clearUpdateRanges();
          m.instanceMatrix.addUpdateRange(0, m.count * 16);
          m.instanceMatrix.needsUpdate = true;
        }
      }
      total += e.trunk.count;
    }
    this.count = total;
  }
}
