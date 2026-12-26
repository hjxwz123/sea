// Granite boulders: procedurally sculpted (spheroidal weathering, joint planes, fissures), three LODs,
// GPU instanced, photoscanned triplanar material with a procedural barnacle crust in the tidal band,
// wet sheen near the water, algae below it. Each variant also gets a top-surface height map so the
// player can walk and climb on the rocks.
import * as THREE from 'three';
import { mergeVertices } from 'three/addons/utils/BufferGeometryUtils.js';
import { makeNoise3D, mulberry32 } from '../world/noise.js';
import { patchMaterial } from '../render/materials.js';
import { UpdateGate } from './UpdateGate.js';
import { ROCK_STRIDE } from '../world/scatter.js';

export const ROCK_VARIANTS = 12;
const LOD_DETAIL = [4, 3, 1];
const HM = 40; // collision height map resolution
const HM_EXT = 1.6;

function softMin(a, b, k) {
  const h = Math.max(k - Math.abs(a - b), 0) / k;
  return Math.min(a, b) - h * h * k * 0.25;
}

function makeShape(seed, variant) {
  const rnd = mulberry32(seed * 977 + 13);
  const n3 = makeNoise3D(seed + 101);
  const egg = variant === 0; // the smooth egg-shaped boulder from the reference photo
  const planes = [];
  const np = egg ? 0 : 2 + Math.floor(rnd() * 4);
  for (let i = 0; i < np; i++) {
    const th = rnd() * Math.PI * 2, ph = (rnd() - 0.35) * 1.8;
    planes.push({ n: [Math.cos(th) * Math.cos(ph), Math.sin(ph), Math.sin(th) * Math.cos(ph)], c: 0.55 + rnd() * 0.3, k: 0.05 + rnd() * 0.1 });
  }
  const taper = egg ? 0.12 : (rnd() - 0.5) * 0.4;
  const o = [rnd() * 50, rnd() * 50, rnd() * 50];
  const lowAmp = egg ? 0.04 : 0.14 + rnd() * 0.16;
  const stretch = egg ? [0.95, 1.0, 1.1] : [1 + (rnd() - 0.5) * 0.5, 1 + (rnd() - 0.5) * 0.35, 1 + (rnd() - 0.5) * 0.5];
  const clefts = [];
  const nc = egg ? 0 : rnd() < 0.45 ? 1 + Math.floor(rnd() * 2) : 0;
  for (let i = 0; i < nc; i++) {
    const th = rnd() * Math.PI * 2;
    clefts.push({ n: [Math.cos(th), (rnd() - 0.5) * 0.5, Math.sin(th)], off: (rnd() - 0.5) * 0.5, w: 0.03 + rnd() * 0.04, d: 0.08 + rnd() * 0.14 });
  }
  return function radius(x, y, z) {
    let r = (1 + taper * y) / Math.sqrt((x / stretch[0]) ** 2 + (y / stretch[1]) ** 2 + (z / stretch[2]) ** 2);
    r += lowAmp * (n3(x * 1.1 + o[0], y * 1.1 + o[1], z * 1.1 + o[2]) + 0.5 * n3(x * 2.3 + o[1], y * 2.3 + o[2], z * 2.3 + o[0]));
    r += (egg ? 0.01 : 0.055) * n3(x * 3.2 + o[2], y * 3.2 + o[0], z * 3.2 + o[1]);
    r += (egg ? 0.006 : 0.02) * n3(x * 7.0 + o[1], y * 7.0 + o[2], z * 7.0 + o[0]) + 0.006 * n3(x * 14 + o[0], y * 14, z * 14 + o[1]);
    for (const c of clefts) {
      const d = x * c.n[0] + y * c.n[1] + z * c.n[2] - c.off;
      r -= c.d * Math.exp(-(d * d) / (c.w * c.w)) * Math.max(0, 0.4 + y);
    }
    for (const pl of planes) {
      const dn = x * pl.n[0] + y * pl.n[1] + z * pl.n[2];
      if (dn > 0.05) {
        const s = r * dn;
        const t = softMin(s, pl.c, pl.k);
        r *= t / s;
      }
    }
    if (y < -0.05) {
      const s = -r * y;
      const t = softMin(s, 0.7, 0.2);
      r *= t / s;
    }
    return r;
  };
}

function buildGeometry(shape, detail) {
  let g = new THREE.IcosahedronGeometry(1, detail);
  g.deleteAttribute('normal');
  g.deleteAttribute('uv');
  g = mergeVertices(g, 1e-5);
  const pos = g.attributes.position;
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    const l = Math.hypot(x, y, z);
    const dx = x / l, dy = y / l, dz = z / l;
    const r = shape(dx, dy, dz);
    pos.setXYZ(i, dx * r, dy * r, dz * r);
  }
  g.computeVertexNormals();
  g.computeBoundingSphere();
  g.computeBoundingBox();
  return g;
}

// rasterise the top surface of a mesh into a max-height grid (local units)
function buildHeightMap(g) {
  const hm = new Float32Array(HM * HM).fill(-10);
  const pos = g.attributes.position, idx = g.index.array;
  const toG = (v) => ((v + HM_EXT) / (2 * HM_EXT)) * (HM - 1);
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t], b = idx[t + 1], c = idx[t + 2];
    const ax = toG(pos.getX(a)), az = toG(pos.getZ(a)), ay = pos.getY(a);
    const bx = toG(pos.getX(b)), bz = toG(pos.getZ(b)), by = pos.getY(b);
    const cx = toG(pos.getX(c)), cz = toG(pos.getZ(c)), cy = pos.getY(c);
    const minX = Math.max(0, Math.floor(Math.min(ax, bx, cx))), maxX = Math.min(HM - 1, Math.ceil(Math.max(ax, bx, cx)));
    const minZ = Math.max(0, Math.floor(Math.min(az, bz, cz))), maxZ = Math.min(HM - 1, Math.ceil(Math.max(az, bz, cz)));
    const den = (bz - cz) * (ax - cx) + (cx - bx) * (az - cz);
    if (Math.abs(den) < 1e-9) continue;
    for (let j = minZ; j <= maxZ; j++) for (let i = minX; i <= maxX; i++) {
      const w0 = ((bz - cz) * (i - cx) + (cx - bx) * (j - cz)) / den;
      const w1 = ((cz - az) * (i - cx) + (ax - cx) * (j - cz)) / den;
      const w2 = 1 - w0 - w1;
      if (w0 < -0.02 || w1 < -0.02 || w2 < -0.02) continue;
      const y = w0 * ay + w1 * by + w2 * cy;
      if (y > hm[j * HM + i]) hm[j * HM + i] = y;
    }
  }
  return hm;
}

const ROCK_PARS_VERT = /* glsl */ `
attribute vec4 aRock;
varying vec4 vRock;
varying vec3 vWN;
`;
const ROCK_PARS_FRAG = /* glsl */ `
uniform sampler2D uRockA;
uniform sampler2D uRockN;
uniform sampler2D uRockM;
uniform sampler2D uRockA2;
uniform float uRockScale;
uniform vec3 uOriginModR;
varying vec4 vRock;
varying vec3 vWN;
vec3 rNormalW;
float rAO;
float rRough;
vec4 voronoi3(vec3 p) {
  vec3 ip = floor(p), fp = fract(p);
  float md = 8.0;
  vec3 mr = vec3(0.0), mid = vec3(0.0);
  for (int k = -1; k <= 1; k++)
  for (int j = -1; j <= 1; j++)
  for (int i = -1; i <= 1; i++) {
    vec3 g = vec3(float(i), float(j), float(k));
    vec3 o = hash33(ip + g) * 0.8 + 0.1;
    vec3 r = g + o - fp;
    float d = dot(r, r);
    if (d < md) { md = d; mr = r; mid = ip + g; }
  }
  return vec4(sqrt(md), hash13(mid), mr.xy);
}
`;

const ROCK_MAP = /* glsl */ `
{
  vec3 wp = vFogWorldPos + uOriginModR;
  vec3 gN = normalize(vWN);
  vec3 bw = pow(abs(gN), vec3(5.0));
  bw /= dot(bw, vec3(1.0));
  vec3 q = wp / uRockScale;
  vec4 ax = texture(uRockA, q.zy), ay = texture(uRockA, q.xz), az = texture(uRockA, q.xy);
  vec4 nx = texture(uRockN, q.zy), ny = texture(uRockN, q.xz), nz = texture(uRockN, q.xy);
  vec4 mx = texture(uRockM, q.zy), my = texture(uRockM, q.xz), mz = texture(uRockM, q.xy);
  vec3 alb = ax.rgb * bw.x + ay.rgb * bw.y + az.rgb * bw.z;
  vec3 msk = mx.rgb * bw.x + my.rgb * bw.y + mz.rgb * bw.z;
  vec3 q2 = wp / (uRockScale * 2.6) + 0.31;
  vec3 alb2 = texture(uRockA2, q2.zy).rgb * bw.x + texture(uRockA2, q2.xz).rgb * bw.y + texture(uRockA2, q2.xy).rgb * bw.z;
  // mineral streaks / iron staining instead of blotches
  float vary = smoothstep(0.35, 0.75, vnoise(vec2(wp.x * 0.9 + wp.z * 0.4, wp.y * 3.5) + vRock.x * 17.0) * 0.55 + vnoise(wp.xz * 2.1 + wp.y) * 0.45);
  alb = mix(alb, alb2 * vec3(0.85, 0.8, 0.74), vary * 0.18);
  // weathered granite reads cool grey in the photo: pull the scan toward neutral
  alb = mix(alb, vec3(dot(alb, vec3(0.2126, 0.7152, 0.0722))) * vec3(0.98, 1.0, 1.03), 0.45);
  alb *= mix(0.62, 0.86, vRock.x);
  // UDN triplanar normal blend
  vec2 tnX = nx.xy * 2.0 - 1.0, tnY = ny.xy * 2.0 - 1.0, tnZ = nz.xy * 2.0 - 1.0;
  tnX *= 1.5; tnY *= 1.5; tnZ *= 1.5;
  vec3 tX = vec3(tnX + gN.zy, abs(gN.x));
  vec3 tY = vec3(tnY + gN.xz, abs(gN.y));
  vec3 tZ = vec3(tnZ + gN.xy, abs(gN.z));
  vec3 sgn = sign(gN);
  tX.z *= sgn.x; tY.z *= sgn.y; tZ.z *= sgn.z;
  vec3 nW = normalize(tX.zyx * bw.x + tY.xzy * bw.y + tZ.xyz * bw.z);
  // coarse granite grain: procedural micro relief on top of the photoscan
  {
    vec3 gp = wp * 9.0;
    float e = 0.07;
    float b0 = vnoise(gp.xz + gp.y * 0.7) + vnoise(gp.zy * 1.9 + 3.0) * 0.5;
    float bx = vnoise((gp + vec3(e, 0.0, 0.0)).xz + gp.y * 0.7) + vnoise((gp + vec3(e, 0.0, 0.0)).zy * 1.9 + 3.0) * 0.5;
    float bz = vnoise((gp + vec3(0.0, 0.0, e)).xz + gp.y * 0.7) + vnoise((gp + vec3(0.0, 0.0, e)).zy * 1.9 + 3.0) * 0.5;
    float by = vnoise(gp.xz + (gp.y + e) * 0.7) + vnoise((gp + vec3(0.0, e, 0.0)).zy * 1.9 + 3.0) * 0.5;
    vec3 gb = vec3(bx - b0, by - b0, bz - b0) / e;
    float grainFade = 1.0 - smoothstep(4.0, 25.0, length(vFogWorldPos - cameraPosition));
    nW = normalize(nW - (gb - gN * dot(gb, gN)) * 0.035 * grainFade);
  }
  float rough = mix(0.62, 0.9, msk.r);
  float ao = msk.g;

  // tidal band: barnacle crust + algae, wet below the splash line
  float y = vFogWorldPos.y - uWaterLevel;
  float coastal = vRock.y;
  float bandTop = 0.26 + 0.3 * vnoise(wp.xz * 0.9 + vRock.x * 9.0) + 0.1 * vnoise(wp.xz * 4.7 + wp.y);
  float bMask = smoothstep(bandTop + 0.04, bandTop - 0.08, y) * smoothstep(-1.2, -0.5, y) * coastal;
  float patchN = vnoise(wp.xz * 2.3 + wp.y * 1.7) * 0.6 + vnoise(vec2(wp.x + wp.z, wp.y) * 5.0) * 0.4;
  bMask *= smoothstep(0.05, 0.3, patchN + 0.5 * smoothstep(bandTop - 0.05, bandTop - 0.4, y));
  float cellPx = length(fwidth(wp)) * 58.0;
  float detailK = 1.0 - smoothstep(0.35, 0.9, cellPx);
  vec3 bAvg = vec3(0.5, 0.49, 0.46);
  vec3 bCol = bAvg;
  vec3 bN = nW;
  if (bMask > 0.01 && detailK > 0.01) {
    vec4 vc = voronoi3(wp * 58.0);
    float r = vc.x;
    float shell = smoothstep(0.52, 0.28, r);
    float hole = smoothstep(0.17, 0.08, r) * step(0.25, vc.y);
    float crevice = smoothstep(0.42, 0.68, r);
    bCol = mix(vec3(0.42, 0.41, 0.39), vec3(0.86, 0.85, 0.8), vc.y) * (1.0 - 0.88 * hole) * (1.0 - 0.7 * crevice);
    vec3 toC = normalize(vec3(vc.z, 0.0, vc.w) + 1e-4);
    bN = normalize(nW - toC * (shell * 1.0 - hole * 1.1));
    bCol = mix(bAvg, bCol, detailK);
    bN = normalize(mix(nW, bN, detailK));
  }
  alb = mix(alb, bCol, bMask * 0.95);
  nW = normalize(mix(nW, bN, bMask));
  rough = mix(rough, 0.86, bMask);
  ao *= mix(1.0, 0.85, bMask);

  // algae / dark wet film at and below the water line
  float algae = smoothstep(0.1, -0.3, y) * coastal;
  alb = mix(alb, alb * vec3(0.42, 0.5, 0.34), algae * 0.75);
  // wet: splash zone (varies over time and around the rock)
  float splash = 0.22 + 0.3 * vnoise(wp.xz * 0.8 + vec2(uTime * 0.05)) + 0.12 * sin(uTime * 0.9 + wp.x * 0.7 + wp.z * 0.4);
  float wet = smoothstep(splash + 0.3, splash - 0.1, y) * coastal;
  alb *= mix(1.0, mix(0.55, 0.88, bMask), wet);
  rough = mix(rough, mix(0.3, 0.6, bMask), wet);
  diffuseColor.rgb = alb;
  rNormalW = nW;
  rAO = ao;
  rRough = rough;
}
`;

export class Rocks {
  constructor({ quality, env, textures, scene }) {
    this.quality = quality;
    this.scene = scene;
    this.tiles = new Map();
    this.origin = new THREE.Vector3();
    this.lodDist = quality.rockLodDist;
    this.shapes = [];
    this.geos = [];
    this.heightMaps = [];
    for (let v = 0; v < ROCK_VARIANTS; v++) {
      const shape = makeShape(v * 31 + 5, v);
      this.shapes.push(shape);
      const lods = LOD_DETAIL.map((d) => buildGeometry(shape, d));
      this.geos.push(lods);
      this.heightMaps.push(buildHeightMap(lods[1]));
    }

    this.uniforms = {
      uRockA: { value: textures.granite.albedo },
      uRockN: { value: textures.granite.normal },
      uRockM: { value: textures.granite.masks },
      uRockA2: { value: textures.graniteBrown.albedo },
      uRockScale: { value: 1.05 },
      uOriginModR: { value: new THREE.Vector3() },
    };
    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
    patchMaterial(mat, env, {
      key: 'rock',
      uniforms: this.uniforms,
      onCompile: (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\n' + ROCK_PARS_VERT)
          .replace('#include <begin_vertex>', `#include <begin_vertex>
            vRock = aRock;
            #ifdef USE_INSTANCING
              vWN = normalize(mat3(modelMatrix) * (mat3(instanceMatrix) * (normal / vec3(dot(instanceMatrix[0].xyz, instanceMatrix[0].xyz), dot(instanceMatrix[1].xyz, instanceMatrix[1].xyz), dot(instanceMatrix[2].xyz, instanceMatrix[2].xyz)))));
            #else
              vWN = normalize(mat3(modelMatrix) * normal);
            #endif`);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\n' + ROCK_PARS_FRAG)
          .replace('#include <map_fragment>', ROCK_MAP)
          .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = rRough;')
          .replace('#include <normal_fragment_maps>', 'normal = normalize((viewMatrix * vec4(rNormalW, 0.0)).xyz);')
          .replace('#include <aomap_fragment>', `
            {
              float ambientOcclusion = mix(1.0, rAO, 0.9);
              reflectedLight.indirectDiffuse *= ambientOcclusion;
              float dotNVr = saturate(dot(geometryNormal, geometryViewDir));
              reflectedLight.indirectSpecular *= computeSpecularOcclusion(dotNVr, ambientOcclusion, material.roughness);
            }`)
          .replace('#include <opaque_fragment>', `
            {
              float yUnder = uWaterLevel - vFogWorldPos.y;
              if (yUnder > 0.0) {
                vec3 absorb = exp(-vec3(0.42, 0.075, 0.05) * yUnder * (1.0 / max(uSunDirection.y, 0.45)));
                vec2 cp = vFogWorldPos.xz * 0.4 + uSunDirection.xz * yUnder * 0.4;
                float cs = caustics(cp, uTime * 0.9);
                outgoingLight += diffuseColor.rgb * uSunColor * cs * 0.12 * smoothstep(0.0, 0.4, yUnder) * exp(-yUnder * 0.2) * envCloudShadow;
                outgoingLight *= absorb;
              }
            }
            #include <opaque_fragment>`);
      },
    });
    this.material = mat;

    // instanced meshes per variant and LOD
    this.meshes = [];
    for (let v = 0; v < ROCK_VARIANTS; v++) {
      const row = [];
      for (let l = 0; l < LOD_DETAIL.length; l++) {
        row.push(this._makeMesh(this.geos[v][l], 64, l));
      }
      this.meshes.push(row);
    }
    this.frustum = new THREE.Frustum();
    this.projScreen = new THREE.Matrix4();
    this.near = []; // rocks close to the player (for collisions)
    this.count = 0;
  }

  _makeMesh(geo, cap, lod) {
    const g = geo.clone();
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(cap * 4), 4);
    attr.setUsage(THREE.DynamicDrawUsage);
    g.setAttribute('aRock', attr);
    const m = new THREE.InstancedMesh(g, this.material, cap);
    m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
    m.count = 0;
    m.frustumCulled = false;
    m.castShadow = lod < 2;
    m.receiveShadow = true;
    m.userData.cap = cap;
    this.scene.add(m);
    return m;
  }

  _ensure(v, l, n) {
    const m = this.meshes[v][l];
    if (n <= m.userData.cap) return m;
    let cap = m.userData.cap;
    while (cap < n) cap *= 2;
    this.scene.remove(m);
    m.geometry.dispose();
    m.dispose();
    const nm = this._makeMesh(this.geos[v][l], cap, l);
    this.meshes[v][l] = nm;
    return nm;
  }

  setOrigin(origin) {
    this.version = (this.version || 0) + 1;
    this.origin.copy(origin);
    const P = 1.05 * 2.6 * 600;
    this.uniforms.uOriginModR.value.set(((origin.x % P) + P) % P, 0, ((origin.z % P) + P) % P);
  }

  addTile(key, data) {
    this.version = (this.version || 0) + 1;
    const n = data.length / ROCK_STRIDE;
    if (!n) { this.tiles.set(key, null); return; }
    // precompute rotation*scale (9 floats), centre, bounding radius
    const rs = new Float32Array(n * 9);
    const info = new Float64Array(n * 6); // x y z radius variant coastal
    const e = new THREE.Euler(), mq = new THREE.Matrix4();
    let cx = 0, cz = 0;
    for (let i = 0; i < n; i++) {
      const o = i * ROCK_STRIDE;
      const x = data[o], y = data[o + 1], z = data[o + 2];
      e.set(data[o + 4], data[o + 3], data[o + 5], 'YXZ');
      mq.makeRotationFromEuler(e);
      const m = mq.elements;
      const sx = data[o + 6], sy = data[o + 7], sz = data[o + 8];
      rs.set([m[0] * sx, m[1] * sx, m[2] * sx, m[4] * sy, m[5] * sy, m[6] * sy, m[8] * sz, m[9] * sz, m[10] * sz], i * 9);
      const top = y + sy;
      info[i * 6] = x; info[i * 6 + 1] = y; info[i * 6 + 2] = z;
      info[i * 6 + 3] = Math.max(sx, sy, sz) * 1.25;
      info[i * 6 + 4] = data[o + 9];
      info[i * 6 + 5] = (y - sy < 0.6 && top > -1.5) ? 1 : 0; // spans the tidal band
      cx += x; cz += z;
    }
    cx /= n; cz /= n;
    let rad = 0;
    for (let i = 0; i < n; i++) rad = Math.max(rad, Math.hypot(info[i * 6] - cx, info[i * 6 + 2] - cz) + info[i * 6 + 3]);
    this.tiles.set(key, { n, rs, info, data, cx, cz, rad });
  }

  removeTile(key) { if (this.tiles.delete(key)) this.version = (this.version || 0) + 1; }

  update(camera, camWorld) {
    if (!this.gate) this.gate = new UpdateGate(0.2, 0.5);
    if (!this.gate.check(camera, camWorld, this.version || 0)) return;
    this.projScreen.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.projScreen, THREE.WebGLCoordinateSystem, camera.reversedDepth);
    const ox = this.origin.x, oz = this.origin.z;
    const counts = this._counts || (this._counts = new Int32Array(ROCK_VARIANTS * 3));
    counts.fill(0);
    const planes = this.frustum.planes;
    const cwx = camWorld.x, cwy = camWorld.y, cwz = camWorld.z;
    const [d0, d1] = this.lodDist;
    const near = this.near;
    near.length = 0;
    // pass 1: classify
    const sel = this._sel || (this._sel = []);
    sel.length = 0;
    for (const t of this.tiles.values()) {
      if (!t) continue;
      const tdx = t.cx - cwx, tdz = t.cz - cwz;
      const tdist = Math.sqrt(tdx * tdx + tdz * tdz);
      if (tdist - t.rad > 4000) continue;
      // tile sphere vs frustum (with a margin for shadow casters)
      let tileIn = true;
      for (let p = 0; p < 6; p++) {
        const pl = planes[p];
        if (pl.normal.x * (t.cx - ox) + pl.normal.y * 0 + pl.normal.z * (t.cz - oz) + pl.constant < -(t.rad + 60)) { tileIn = false; break; }
      }
      const info = t.info;
      for (let i = 0; i < t.n; i++) {
        const x = info[i * 6], y = info[i * 6 + 1], z = info[i * 6 + 2], r = info[i * 6 + 3];
        const dx = x - cwx, dy = y - cwy, dz = z - cwz;
        const dist = Math.sqrt(dx * dx + dy * dy + dz * dz);
        if (dist < 60) near.push(t, i);
        if (!tileIn) continue;
        const rx = x - ox, rz = z - oz;
        const margin = dist < 200 ? 25 : 0;
        let vis = true;
        for (let p = 0; p < 6; p++) {
          const pl = planes[p];
          if (pl.normal.x * rx + pl.normal.y * y + pl.normal.z * rz + pl.constant < -(r + margin)) { vis = false; break; }
        }
        if (!vis) continue;
        const sizeK = dist / Math.max(r, 0.2);
        // screen-size based LOD
        let lod = sizeK < d0 * 0.3 ? 0 : sizeK < d1 * 0.3 ? 1 : 2;
        if (r < 0.25 && dist > 120) continue; // pebbles vanish at distance
        const v = info[i * 6 + 4] | 0;
        counts[v * 3 + lod]++;
        sel.push(t, i, v * 3 + lod);
      }
    }
    // pass 2: write instances
    const cursors = this._cursors || (this._cursors = new Int32Array(ROCK_VARIANTS * 3));
    cursors.fill(0);
    for (let v = 0; v < ROCK_VARIANTS; v++) for (let l = 0; l < 3; l++) {
      const m = this._ensure(v, l, counts[v * 3 + l]);
      m.count = counts[v * 3 + l];
    }
    for (let k = 0; k < sel.length; k += 3) {
      const t = sel[k], i = sel[k + 1], slot = sel[k + 2];
      const v = (slot / 3) | 0, l = slot % 3;
      const m = this.meshes[v][l];
      const c = cursors[slot]++;
      const a = m.instanceMatrix.array;
      const rs = t.rs, info = t.info, o = c * 16, ri = i * 9;
      a[o] = rs[ri]; a[o + 1] = rs[ri + 1]; a[o + 2] = rs[ri + 2]; a[o + 3] = 0;
      a[o + 4] = rs[ri + 3]; a[o + 5] = rs[ri + 4]; a[o + 6] = rs[ri + 5]; a[o + 7] = 0;
      a[o + 8] = rs[ri + 6]; a[o + 9] = rs[ri + 7]; a[o + 10] = rs[ri + 8]; a[o + 11] = 0;
      a[o + 12] = info[i * 6] - ox; a[o + 13] = info[i * 6 + 1]; a[o + 14] = info[i * 6 + 2] - oz; a[o + 15] = 1;
      const ra = m.geometry.attributes.aRock.array;
      const seed = (Math.sin(info[i * 6] * 12.9898 + info[i * 6 + 2] * 78.233) * 43758.5453) % 1;
      ra[c * 4] = Math.abs(seed); ra[c * 4 + 1] = info[i * 6 + 5]; ra[c * 4 + 2] = 0; ra[c * 4 + 3] = 0;
    }
    let total = 0;
    for (let v = 0; v < ROCK_VARIANTS; v++) for (let l = 0; l < 3; l++) {
      const m = this.meshes[v][l];
      if (m.count) {
        m.instanceMatrix.clearUpdateRanges();
        m.instanceMatrix.addUpdateRange(0, m.count * 16);
        m.instanceMatrix.needsUpdate = true;
        const ra = m.geometry.attributes.aRock;
        ra.clearUpdateRanges();
        ra.addUpdateRange(0, m.count * 4);
        ra.needsUpdate = true;
      }
      total += m.count;
    }
    this.count = total;
  }

  // Highest rock surface under (x, z) near the player, or -Infinity.
  heightAt(x, z) {
    let best = -Infinity;
    const near = this.near;
    for (let k = 0; k < near.length; k += 2) {
      const t = near[k], i = near[k + 1];
      const info = t.info;
      const dx = x - info[i * 6], dz = z - info[i * 6 + 2];
      const r = info[i * 6 + 3];
      if (dx * dx + dz * dz > r * r) continue;
      const o = i * ROCK_STRIDE;
      const d = t.data;
      // inverse transform into the rock's local frame (yaw + scale; tilt ignored for collisions)
      const rotY = d[o + 3];
      const c = Math.cos(rotY), s = Math.sin(rotY);
      const lx = (c * dx - s * dz) / d[o + 6];
      const lz = (s * dx + c * dz) / d[o + 8];
      if (Math.abs(lx) >= HM_EXT || Math.abs(lz) >= HM_EXT) continue;
      const hm = this.heightMaps[d[o + 9] | 0];
      const gx = ((lx + HM_EXT) / (2 * HM_EXT)) * (HM - 1), gz = ((lz + HM_EXT) / (2 * HM_EXT)) * (HM - 1);
      const i0 = Math.floor(gx), j0 = Math.floor(gz), fx = gx - i0, fz = gz - j0;
      const h00 = hm[j0 * HM + i0], h10 = hm[j0 * HM + i0 + 1], h01 = hm[(j0 + 1) * HM + i0], h11 = hm[(j0 + 1) * HM + i0 + 1];
      if (h00 < -5 || h10 < -5 || h01 < -5 || h11 < -5) continue;
      const hl = (h00 * (1 - fx) + h10 * fx) * (1 - fz) + (h01 * (1 - fx) + h11 * fx) * fz;
      const y = d[o + 1] + hl * d[o + 7];
      if (y > best) best = y;
    }
    return best;
  }
}
