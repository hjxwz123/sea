// Infinite terrain: CDLOD-style quadtree of chunks generated in workers, with per-vertex geomorphing
// toward the parent level (no popping, no cracks), skirts as a safety net, and a layered material that
// blends photoscanned texture arrays by height, slope and biome weights.
import * as THREE from 'three';
import { patchMaterial } from '../render/materials.js';

const N = 64;          // quads per chunk side
const MIN_SIZE = 64;   // finest chunk size (1 m vertex spacing)

function buildIndex() {
  const idx = [];
  const V = (N + 1) * (N + 1);
  for (let j = 0; j < N; j++) {
    for (let i = 0; i < N; i++) {
      const a = j * (N + 1) + i, b = a + 1, c = a + (N + 1), d = c + 1;
      idx.push(a, c, d, a, d, b);
    }
  }
  const side = (sd, k) => V + sd * (N + 1) + k;
  const border = [
    (k) => k,
    (k) => k * (N + 1) + N,
    (k) => N * (N + 1) + k,
    (k) => k * (N + 1),
  ];
  for (let k = 0; k < N; k++) {
    // side 0 (j=0) and 1 (i=N): outward winding A; side 2 (j=N) and 3 (i=0): winding B
    for (const sd of [0, 1]) {
      const p0 = border[sd](k), p1 = border[sd](k + 1), s0 = side(sd, k), s1 = side(sd, k + 1);
      if (sd === 0) idx.push(p0, p1, s0, s0, p1, s1);
      else idx.push(p0, s0, p1, s0, s1, p1);
    }
    for (const sd of [2, 3]) {
      const p0 = border[sd](k), p1 = border[sd](k + 1), s0 = side(sd, k), s1 = side(sd, k + 1);
      if (sd === 2) idx.push(p0, s0, p1, s0, s1, p1);
      else idx.push(p0, p1, s0, s0, p1, s1);
    }
  }
  return new THREE.BufferAttribute(new Uint32Array(idx), 1);
}

const TERRAIN_PARS_VERT = /* glsl */ `
attribute vec4 aMorph;
attribute vec4 aW0;
attribute vec4 aW1;
uniform float uLodBase;
uniform vec3 uOriginMod;
varying vec4 vW0;
varying vec4 vW1;
varying vec3 vTexPos;
varying vec3 vWNormal;
`;

const TERRAIN_BEGINNORMAL = /* glsl */ `
float tCamDist = distance((modelMatrix * vec4(position, 1.0)).xyz, cameraPosition);
float tEnd = uLodBase * exp2(aMorph.w + 1.0) * 0.95;
float tMorph = smoothstep(tEnd * 0.62, tEnd, tCamDist);
vec3 tCoarseN = vec3(aMorph.y, sqrt(max(0.0, 1.0 - aMorph.y * aMorph.y - aMorph.z * aMorph.z)), aMorph.z);
vec3 objectNormal = normalize(mix(normal, tCoarseN, tMorph));
vWNormal = objectNormal;
`;

const TERRAIN_BEGIN = /* glsl */ `
vec3 transformed = vec3(position.x, mix(position.y, aMorph.x, tMorph), position.z);
vW0 = aW0;
vW1 = aW1;
vTexPos = (modelMatrix * vec4(transformed, 1.0)).xyz + uOriginMod;
`;

const TERRAIN_PARS_FRAG = /* glsl */ `
uniform sampler2DArray uAlbedoArr;
uniform sampler2DArray uNormalArr;
uniform float uScales[7];
uniform vec3 uTints[7];
uniform float uRough[7];
uniform float uCanopyStart;
uniform vec3 uOriginT;
varying vec4 vW0;
varying vec4 vW1;
varying vec3 vTexPos;
varying vec3 vWNormal;
vec3 tNormalW;
float tAO;
float tWet;
float tUnder;
`;

const TERRAIN_MAP = /* glsl */ `
{
  vec3 tp = vTexPos;
  vec3 gN = normalize(vWNormal);
  vec2 ddx = dFdx(tp.xz), ddy = dFdy(tp.xz);
  float w[7];
  w[0] = vW0.x; w[1] = vW0.y; w[2] = vW0.z; w[3] = vW0.w;
  w[4] = vW1.x + vW1.w * 0.5; w[5] = vW1.y; w[6] = vW1.z;
  float forestShade = vW1.w;
  // macro variation (breaks up tiling at every distance)
  float m1 = vnoise(tp.xz * 0.011), m2 = vnoise(tp.xz * 0.047 + 3.1), m3 = vnoise(tp.xz * 0.19 + 7.7);
  float macro = m1 * 0.5 + m2 * 0.35 + m3 * 0.15;
  vec3 accA = vec3(0.0);
  vec2 accN = vec2(0.0);
  float accR = 0.0, accAO = 0.0, wsum = 0.0;
  for (int i = 0; i < 7; i++) {
    float wi = w[i];
    if (wi < 0.003) continue;
    float sc = uScales[i];
    vec4 a, n;
    if (i == 5) {
      // triplanar for cliffs
      vec3 bw = pow(abs(gN), vec3(4.0));
      bw /= (bw.x + bw.y + bw.z);
      vec3 q = tp / sc;
      vec3 dqx = dFdx(tp) / sc, dqy = dFdy(tp) / sc;
      vec4 ax = textureGrad(uAlbedoArr, vec3(q.zy, 5.0), dqx.zy, dqy.zy);
      vec4 ay = textureGrad(uAlbedoArr, vec3(q.xz, 5.0), dqx.xz, dqy.xz);
      vec4 az = textureGrad(uAlbedoArr, vec3(q.xy, 5.0), dqx.xy, dqy.xy);
      vec4 nx = textureGrad(uNormalArr, vec3(q.zy, 5.0), dqx.zy, dqy.zy);
      vec4 ny = textureGrad(uNormalArr, vec3(q.xz, 5.0), dqx.xz, dqy.xz);
      vec4 nz = textureGrad(uNormalArr, vec3(q.xy, 5.0), dqx.xy, dqy.xy);
      a = ax * bw.x + ay * bw.y + az * bw.z;
      n = nx * bw.x + ny * bw.y + nz * bw.z;
    } else {
      // two rotated scales blended by noise: no visible repetition
      vec2 uv = tp.xz / sc;
      vec2 uv2 = mat2(0.8, -0.6, 0.6, 0.8) * tp.xz / (sc * 2.7) + 0.37;
      vec2 gx2 = mat2(0.8, -0.6, 0.6, 0.8) * ddx / (sc * 2.7), gy2 = mat2(0.8, -0.6, 0.6, 0.8) * ddy / (sc * 2.7);
      vec4 a1 = textureGrad(uAlbedoArr, vec3(uv, float(i)), ddx / sc, ddy / sc);
      vec4 a2 = textureGrad(uAlbedoArr, vec3(uv2, float(i)), gx2, gy2);
      vec4 n1 = textureGrad(uNormalArr, vec3(uv, float(i)), ddx / sc, ddy / sc);
      vec4 n2 = textureGrad(uNormalArr, vec3(uv2, float(i)), gx2, gy2);
      float k = smoothstep(0.3, 0.7, m2 * 0.7 + m3 * 0.5);
      a = mix(a1, a2, k * 0.6);
      n = mix(n1, n2, k * 0.6);
    }
    // height based blending: taller texture features win the transitions
    float hw = wi * pow(0.35 + a.a, 3.0);
    vec3 col = a.rgb * uTints[i];
    accA += col * hw;
    accN += (n.xy * 2.0 - 1.0) * hw;
    accR += mix(uRough[i], n.z, 0.6) * hw;
    accAO += n.w * hw;
    wsum += hw;
  }
  accA /= max(wsum, 1e-4);
  accN /= max(wsum, 1e-4);
  accR /= max(wsum, 1e-4);
  accAO /= max(wsum, 1e-4);
  accA *= mix(0.86, 1.12, macro);
  accA = mix(accA, accA * vec3(0.62, 0.66, 0.55), forestShade * 0.55);
  // distant woodland canopy (beyond the range of the instanced trees)
  float camD = length(vFogWorldPos - cameraPosition);
  float canopyW = smoothstep(0.15, 0.6, forestShade) * smoothstep(uCanopyStart * 0.75, uCanopyStart * 1.25, camD);
  vec2 canopyGrad = vec2(0.0);
  if (canopyW > 0.01) {
    vec2 cp = tp.xz / 6.5;
    float cr = vnoise(cp) * 0.62 + vnoise(cp * 2.4 + 1.3) * 0.38;
    vec3 canopyCol = mix(vec3(0.03, 0.052, 0.018), vec3(0.075, 0.11, 0.032), cr) * mix(0.85, 1.15, m2);
    accA = mix(accA, canopyCol, canopyW);
    canopyGrad = vec2(vnoise(cp + vec2(0.15, 0.0)) - vnoise(cp - vec2(0.15, 0.0)), vnoise(cp + vec2(0.0, 0.15)) - vnoise(cp - vec2(0.0, 0.15))) * 3.0 * canopyW;
    accR = mix(accR, 0.82, canopyW);
    accAO = mix(accAO, 0.75 + 0.25 * cr, canopyW);
  }

  // sea level effects
  float y = vFogWorldPos.y;
  float swash = 0.18 + 0.14 * sin(uTime * 0.55 + tp.x * 0.031 + tp.z * 0.017) + 0.08 * sin(uTime * 1.3 + tp.z * 0.11);
  float sandness = clamp(w[0] + w[1] + w[2], 0.0, 1.0);
  tWet = (1.0 - smoothstep(uWaterLevel + swash * 0.6, uWaterLevel + swash + 0.55, y)) * mix(0.6, 1.0, sandness);
  tUnder = smoothstep(uWaterLevel + 0.05, uWaterLevel - 0.25, y);
  // sea bed: darker, mottled with algae and silt near the granite shore; bright, clean coral sand on
  // the open sandy bottoms and reef flats elsewhere (what makes tropical shallows glow turquoise)
  float mott = vnoise(tp.xz * 0.35) * 0.6 + vnoise(tp.xz * 1.7) * 0.4;
  float coral = smoothstep(500.0, 1300.0, length(vFogWorldPos.xz + uOriginT.xz)) * smoothstep(0.4, 0.9, sandness) * tUnder;
  accA *= mix(1.0, mix(0.62, 0.92, coral), tWet);
  vec3 bedTint = mix(vec3(0.42, 0.46, 0.38), vec3(0.75, 0.76, 0.68), mott);
  accA = mix(accA, accA * bedTint, tUnder * (1.0 - coral));
  vec3 coralSand = min(accA * vec3(2.5, 2.45, 2.25) + vec3(0.06, 0.06, 0.05), vec3(0.78));
  coralSand *= mix(0.86, 1.08, mott);
  accA = mix(accA, coralSand, coral);
  accR = mix(accR, 0.18, tWet * 0.85 * (1.0 - tUnder));
  diffuseColor.rgb = accA;
  tAO = accAO;
  // detail normal (whiteout blend in world space). Data arrays are not flipped: green points to -z.
  vec3 tn = vec3(accN.x, 0.0, -accN.y) * (1.0 - canopyW) + vec3(canopyGrad.x, 0.0, canopyGrad.y);
  float nStrength = mix(1.0, 0.5, tWet);
  tNormalW = normalize(gN + tn * nStrength * 1.2);
  tNormalW = normalize(mix(tNormalW, gN, tUnder * 0.5));
  roughnessFactorT = accR;
}
`;

const TERRAIN_NORMAL = /* glsl */ `
normal = normalize((viewMatrix * vec4(tNormalW, 0.0)).xyz);
`;

const TERRAIN_AO = /* glsl */ `
{
  float ambientOcclusion = mix(1.0, tAO, 0.85);
  reflectedLight.indirectDiffuse *= ambientOcclusion;
  float dotNVt = saturate(dot(geometryNormal, geometryViewDir));
  reflectedLight.indirectSpecular *= computeSpecularOcclusion(dotNVt, ambientOcclusion, material.roughness);
  // caustics on the sea bed (focused sun light under the surface)
  if (tUnder > 0.0) {
    float depthW = max(uWaterLevel - vFogWorldPos.y, 0.0);
    vec2 cp = vTexPos.xz * 0.38 + uSunDirection.xz * depthW * 0.4;
    float cs = caustics(cp, uTime * 0.9) + 0.6 * caustics(cp * 1.9 + 4.0, uTime * 1.2);
    float cfade = smoothstep(0.0, 0.5, depthW) * exp(-depthW * 0.16);
    float ndl = max(dot(geometryNormal, normalize((viewMatrix * vec4(uSunDirection, 0.0)).xyz)), 0.0);
    reflectedLight.directDiffuse += diffuseColor.rgb * uSunColor * cs * cfade * ndl * envCloudShadow * 0.28;
  }
}
`;

const TERRAIN_OPAQUE = /* glsl */ `
if (tUnder > 0.0) {
  // light reaching the sea bed was already filtered by the water above it
  float depthW = max(uWaterLevel - vFogWorldPos.y, 0.0);
  vec3 absorb = exp(-vec3(0.42, 0.075, 0.05) * depthW * (1.0 / max(uSunDirection.y, 0.45)));
  outgoingLight *= mix(vec3(1.0), absorb, tUnder);
}
#include <opaque_fragment>
`;

export class Terrain {
  constructor({ world, pool, quality, env, textures, scene }) {
    this.world = world;
    this.pool = pool;
    this.quality = quality;
    this.scene = scene;
    this.K = quality.terrainRanges;
    this.maxLevel = quality.terrainMaxLevels - 1;
    this.cache = new Map();
    this.group = new THREE.Group();
    this.group.name = 'terrain';
    scene.add(this.group);
    this.index = buildIndex();
    this.origin = new THREE.Vector3();
    this.camWorld = new THREE.Vector3();
    this.frame = 0;
    this.selected = [];
    this.pendingCount = 0;

    this.uniforms = {
      uAlbedoArr: { value: textures.albedo },
      uNormalArr: { value: textures.normal },
      // metres per texture repeat: sand, ripples, wet sand, grass, lush grass, cliff, laterite
      uScales: { value: [2.6, 7.0, 3.4, 3.2, 3.0, 9.0, 4.5] },
      uTints: { value: [new THREE.Color(1.0, 0.98, 0.94), new THREE.Color(1.02, 0.99, 0.93), new THREE.Color(0.98, 0.95, 0.9),
        new THREE.Color(0.66, 1.0, 0.5), new THREE.Color(0.68, 1.0, 0.55), new THREE.Color(0.88, 0.86, 0.82), new THREE.Color(1.0, 0.92, 0.86)] },
      uRough: { value: [0.92, 0.9, 0.55, 0.88, 0.85, 0.78, 0.9] },
      uLodBase: { value: MIN_SIZE * this.K },
      uCanopyStart: { value: quality.treeRadius * 0.8 },
      uOriginMod: { value: new THREE.Vector3() },
      uOriginT: { value: new THREE.Vector3() },
    };

    const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 1, metalness: 0 });
    patchMaterial(mat, env, {
      key: 'terrain',
      uniforms: this.uniforms,
      onCompile: (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\n' + TERRAIN_PARS_VERT)
          .replace('#include <beginnormal_vertex>', TERRAIN_BEGINNORMAL)
          .replace('#include <begin_vertex>', TERRAIN_BEGIN);
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\n' + TERRAIN_PARS_FRAG + '\nfloat roughnessFactorT = 1.0;')
          .replace('#include <map_fragment>', TERRAIN_MAP)
          .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughnessFactorT;')
          .replace('#include <normal_fragment_maps>', TERRAIN_NORMAL)
          .replace('#include <aomap_fragment>', TERRAIN_AO)
          .replace('#include <opaque_fragment>', TERRAIN_OPAQUE);
      },
    });
    this.material = mat;

    // shadow caster depth material with the same geomorphing
    this.depthMaterial = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    this.depthMaterial.onBeforeCompile = (shader) => {
      shader.uniforms.uLodBase = this.uniforms.uLodBase;
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 aMorph;\nuniform float uLodBase;')
        .replace('#include <begin_vertex>', `
          float tCamDist = distance((modelMatrix * vec4(position, 1.0)).xyz, cameraPosition);
          float tEnd = uLodBase * exp2(aMorph.w + 1.0) * 0.95;
          float tMorph = smoothstep(tEnd * 0.62, tEnd, tCamDist);
          vec3 transformed = vec3(position.x, mix(position.y, aMorph.x, tMorph), position.z);`);
    };
    this.depthMaterial.customProgramCacheKey = () => 'terrain-depth';
  }

  nodeSize(level) { return MIN_SIZE * Math.pow(2, level); }

  setOrigin(origin) {
    this.origin.copy(origin);
    for (const n of this.cache.values()) if (n.mesh) n.mesh.position.set(n.x0 - origin.x, 0, n.z0 - origin.z);
    // keep texture coordinates continuous across origin shifts (all tilings divide 4096 m... approximately)
    const P = 4096 * 9;
    this.uniforms.uOriginMod.value.set(((origin.x % P) + P) % P, 0, ((origin.z % P) + P) % P);
    this.uniforms.uOriginT.value.copy(origin);
  }

  _dist(x0, z0, size, node) {
    const c = this.camWorld;
    const dx = Math.max(x0 - c.x, 0, c.x - (x0 + size));
    const dz = Math.max(z0 - c.z, 0, c.z - (z0 + size));
    const minY = node && node.ready ? node.minY : -40, maxY = node && node.ready ? node.maxY : 60;
    const dy = Math.max(minY - c.y, 0, c.y - maxY);
    return Math.sqrt(dx * dx + dy * dy + dz * dz);
  }

  _request(level, ix, iz, priorityDist) {
    const key = `${level}:${ix}:${iz}`;
    let node = this.cache.get(key);
    if (node) { node.used = this.frame; return node; }
    const size = this.nodeSize(level);
    node = { key, level, ix, iz, x0: ix * size, z0: iz * size, size, ready: false, mesh: null, used: this.frame, minY: 0, maxY: 0 };
    this.cache.set(key, node);
    this.pendingCount++;
    const cx = node.x0 + size / 2, cz = node.z0 + size / 2;
    node.job = this.pool.run(
      { kind: 'chunk', x0: node.x0, z0: node.z0, size, level, N },
      () => {
        const d = Math.hypot(cx - this.camWorld.x, cz - this.camWorld.z) - size * 0.7;
        return d / Math.max(1, Math.sqrt(size / MIN_SIZE)) - (this.frame - node.used < 2 ? 1e6 : 0);
      }
    );
    node.job.promise.then((data) => {
      this.pendingCount--;
      if (!this.cache.has(key)) return; // evicted meanwhile
      this._buildMesh(node, data);
    }).catch((e) => { this.pendingCount--; console.error(e); this.cache.delete(key); });
    return node;
  }

  _buildMesh(node, data) {
    const g = new THREE.BufferGeometry();
    g.setIndex(this.index);
    g.setAttribute('position', new THREE.BufferAttribute(data.pos, 3));
    g.setAttribute('normal', new THREE.BufferAttribute(data.nor, 3));
    g.setAttribute('aMorph', new THREE.BufferAttribute(data.morph, 4));
    g.setAttribute('aW0', new THREE.BufferAttribute(data.w0, 4, true));
    g.setAttribute('aW1', new THREE.BufferAttribute(data.w1, 4, true));
    const s = node.size;
    const cy = (data.minY + data.maxY) / 2;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(s / 2, cy, s / 2), Math.sqrt(s * s / 2 + ((data.maxY - data.minY) / 2) ** 2) + 2);
    g.boundingBox = new THREE.Box3(new THREE.Vector3(0, data.minY, 0), new THREE.Vector3(s, data.maxY, s));
    const mesh = new THREE.Mesh(g, this.material);
    mesh.customDepthMaterial = this.depthMaterial;
    mesh.position.set(node.x0 - this.origin.x, 0, node.z0 - this.origin.z);
    mesh.matrixAutoUpdate = true;
    mesh.receiveShadow = true;
    mesh.castShadow = node.level <= 3;
    mesh.visible = false;
    mesh.frustumCulled = node.level < 7;
    node.mesh = mesh;
    node.minY = data.minY; node.maxY = data.maxY;
    node.ready = true;
    this.group.add(mesh);
  }

  _allReady(level, ix, iz) {
    for (let k = 0; k < 4; k++) {
      const n = this.cache.get(`${level}:${2 * ix + (k & 1)}:${2 * iz + (k >> 1)}`);
      if (!n || !n.ready) return false;
    }
    return true;
  }

  _select(level, ix, iz, out) {
    const size = this.nodeSize(level);
    const key = `${level}:${ix}:${iz}`;
    let node = this.cache.get(key);
    const d = this._dist(ix * size, iz * size, size, node);
    if (d > 70000) return;
    const split = level > 0 && d < size * this.K;
    if (split) {
      const cl = level - 1;
      let allReady = true;
      for (let k = 0; k < 4; k++) {
        const cx = 2 * ix + (k & 1), cz = 2 * iz + (k >> 1);
        const cn = this._request(cl, cx, cz, d);
        if (!cn.ready) allReady = false;
      }
      if (allReady) {
        for (let k = 0; k < 4; k++) this._select(cl, 2 * ix + (k & 1), 2 * iz + (k >> 1), out);
        return;
      }
    }
    node = this._request(level, ix, iz, d);
    if (node.ready) { out.push(node); return; }
    if (level > 0 && this._allReady(level - 1, ix, iz)) {
      for (let k = 0; k < 4; k++) out.push(this.cache.get(`${level - 1}:${2 * ix + (k & 1)}:${2 * iz + (k >> 1)}`));
    }
  }

  update(camWorld) {
    this.frame++;
    this.camWorld.copy(camWorld);
    const rootSize = this.nodeSize(this.maxLevel);
    const rx = Math.floor(camWorld.x / rootSize), rz = Math.floor(camWorld.z / rootSize);
    const out = [];
    for (let dz = -1; dz <= 1; dz++) for (let dx = -1; dx <= 1; dx++) this._select(this.maxLevel, rx + dx, rz + dz, out);
    for (const n of this.selected) if (n.mesh) n.mesh.visible = false;
    for (const n of out) { n.mesh.visible = true; n.used = this.frame; }
    this.selected = out;
    if (this.frame % 60 === 0) this._evict();
  }

  _evict() {
    const max = 800;
    if (this.cache.size < max) return;
    const nodes = [...this.cache.values()].filter((n) => n.ready && this.frame - n.used > 120);
    nodes.sort((a, b) => a.used - b.used);
    const remove = nodes.slice(0, this.cache.size - max * 0.8);
    for (const n of remove) {
      if (n.mesh) { this.group.remove(n.mesh); n.mesh.geometry.dispose(); }
      this.cache.delete(n.key);
    }
  }

  // true once the terrain around the camera is fully generated at the desired detail
  get settled() { return this.pendingCount === 0; }

  // Height of the rendered finest LOD at a world position (matches the triangulation).
  heightAt(x, z) {
    const i = Math.floor(x), j = Math.floor(z);
    const fx = x - i, fz = z - j;
    const h = this.world.height;
    const h00 = h(i, j), h11 = h(i + 1, j + 1);
    // triangles (a,c,d) and (a,d,b) split along the a-d diagonal
    if (fz > fx) {
      const h01 = h(i, j + 1);
      return h00 + (h01 - h00) * fz + (h11 - h01) * fx;
    }
    const h10 = h(i + 1, j);
    return h00 + (h10 - h00) * fx + (h11 - h10) * fz;
  }
}
