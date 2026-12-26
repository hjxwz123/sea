// Ground vegetation near the player:
//  * GPU grass: two toroidally wrapped blade lattices (dense near, sparse far) that follow the camera
//    without swimming; placement, height and density come from a terrain/biome map built in a worker
//  * understory plants: photoscanned ferns and calathea (Poly Haven, CC0), instanced, with wind
import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { patchMaterial } from '../render/materials.js';
import { PLANT_STRIDE } from '../world/scatter.js';
import { UpdateGate } from './UpdateGate.js';

const BASE = import.meta.env.BASE_URL || '/';

const GRASS_VERT_PARS = /* glsl */ `
uniform sampler2D uGrassMap;    // r = height, g = density, b = tint, a = blade height
uniform vec4 uGrassRect;        // min xz (render space), texel size, resolution
uniform vec3 uCamR;             // camera (render space)
uniform float uSpacing;
uniform float uGridSize;
uniform float uInner;
uniform float uOuter;
uniform float uTimeG;
uniform vec2 uWindG;
uniform vec3 uOriginG;          // origin modulo hash period
uniform float uBladeW;
attribute vec2 aCell;           // lattice index
attribute vec2 aBlade;          // x = side (0..1), y = height along blade (0..1)
varying float vTip;
varying float vTint;
varying float vAOg;
varying float vDry;

float gHash(vec2 p) { vec3 p3 = fract(vec3(p.xyx) * 0.1031); p3 += dot(p3, p3.yzx + 33.33); return fract((p3.x + p3.y) * p3.z); }

vec4 grassMap(vec2 xz) {
  vec2 g = (xz - uGrassRect.xy) / uGrassRect.z;
  vec2 i = floor(g), f = g - i;
  int R = int(uGrassRect.w);
  ivec2 i0 = clamp(ivec2(i), ivec2(0), ivec2(R - 1)), i1 = clamp(ivec2(i) + 1, ivec2(0), ivec2(R - 1));
  vec4 a = texelFetch(uGrassMap, ivec2(i0.x, i0.y), 0), b = texelFetch(uGrassMap, ivec2(i1.x, i0.y), 0);
  vec4 c = texelFetch(uGrassMap, ivec2(i0.x, i1.y), 0), d = texelFetch(uGrassMap, ivec2(i1.x, i1.y), 0);
  return mix(mix(a, b, f.x), mix(c, d, f.x), f.y);
}
`;

const GRASS_BEGIN = /* glsl */ `
  // toroidal wrap: every blade keeps a fixed world position until it leaves the patch
  vec2 base = (aCell + 0.5) * uSpacing;
  vec2 rel = mod(base - uCamR.xz, uGridSize) - uGridSize * 0.5;
  vec2 xz = uCamR.xz + rel;
  vec2 cellId = floor((xz + uOriginG.xz) / uSpacing + 0.5);
  float h1 = gHash(cellId), h2 = gHash(cellId + 17.3), h3 = gHash(cellId + 41.7), h4 = gHash(cellId + 73.1);
  xz += (vec2(h1, h2) - 0.5) * uSpacing * 0.95;
  float d = length(xz - uCamR.xz);
  vec4 gm = grassMap(xz);
  float dens = gm.g * (1.0 - smoothstep(uOuter * 0.72, uOuter, d)) * smoothstep(uInner * 0.85, uInner, d);
  float alive = step(h3, dens);
  float clump = gHash(floor((xz + uOriginG.xz) * 0.6));
  float hgt = gm.a * (0.45 + 0.9 * h4 * h4 + 0.35 * clump) * alive * smoothstep(0.0, 0.25, dens);
  hgt *= 1.0 - smoothstep(uOuter * 0.6, uOuter, d) * 0.7;
  float ang = h1 * 6.2831853;
  vec2 dir = vec2(cos(ang), sin(ang));
  float t = aBlade.y;                    // 0 at root, 1 at tip
  float side = aBlade.x - 0.5;
  float w = uBladeW * (0.7 + 0.6 * h2) * (1.0 - t * 0.85) * (alive > 0.5 ? 1.0 : 0.0);
  // bend: static lean + wind
  float ph = dot(xz + uOriginG.xz, vec2(0.21, 0.17));
  float wind = (sin(uTimeG * 1.7 + ph) * 0.5 + sin(uTimeG * 3.1 + ph * 1.9) * 0.2 + 0.45) * (0.6 + 0.4 * sin(uTimeG * 0.3 + ph * 0.05));
  vec2 bendDir = normalize(dir * (0.3 + h4 * 0.4) + uWindG * wind);
  float bend = (0.25 + 0.55 * wind) * t * t;
  vec3 p = vec3(xz.x, gm.r, xz.y);
  vec2 perp = vec2(-dir.y, dir.x);
  p.xz += perp * side * w;
  p.xz += bendDir * bend * hgt * 0.75;
  p.y += hgt * t * (1.0 - bend * 0.35);
  vec3 transformed = p;
  vTip = t;
  vTint = gm.b * 0.6 + h2 * 0.4;
  vAOg = alive;
  vDry = step(0.86, h3 * 0.5 + h1 * 0.5) * 0.8 + 0.2 * h4;
`;

const GRASS_NORMAL = /* glsl */ `
  vec3 objectNormal = vec3(0.0, 1.0, 0.0);
`;

export class Vegetation {
  constructor({ quality, env, scene, pool }) {
    this.quality = quality;
    this.scene = scene;
    this.pool = pool;
    this.origin = new THREE.Vector3();
    this.enabled = quality.grassRadius > 0;
    this.plantTiles = new Map();
    this.plantMeshes = [];
    this.windUniforms = {
      uWindTime: { value: 0 },
    };
    if (this.enabled) this._initGrass(env);
  }

  _initGrass(env) {
    const q = this.quality;
    const res = 256;
    this.mapRes = res;
    this.mapSize = Math.max(64, q.grassRadius * 2 + 32);
    this.mapData = new Float32Array(res * res * 4);
    this.mapTex = new THREE.DataTexture(this.mapData, res, res, THREE.RGBAFormat, THREE.FloatType);
    this.mapTex.minFilter = this.mapTex.magFilter = THREE.NearestFilter;
    this.mapTex.needsUpdate = true;
    this.mapCenter = new THREE.Vector2(1e9, 1e9);
    this.mapJob = null;
    this.mapWorld = null;

    this.grassUniforms = {
      uGrassMap: { value: this.mapTex },
      uGrassRect: { value: new THREE.Vector4(0, 0, 1, res) },
      uCamR: { value: new THREE.Vector3() },
      uTimeG: { value: 0 },
      uWindG: { value: new THREE.Vector2(0.8, 0.6) },
      uOriginG: { value: new THREE.Vector3() },
    };
    const mkPatch = (spacing, gridSize, inner, outer, bladeW, segs) => {
      const n = Math.floor(gridSize / spacing);
      // blade geometry: strip with `segs` segments
      const pos = [], uv = [], idx = [];
      for (let s = 0; s <= segs; s++) {
        const t = s / segs;
        if (s < segs) {
          pos.push(0, 0, 0, 0, 0, 0);
          uv.push(0, t, 1, t);
        } else {
          pos.push(0, 0, 0);
          uv.push(0.5, 1);
        }
      }
      for (let s = 0; s < segs - 1; s++) {
        const a = s * 2;
        idx.push(a, a + 1, a + 2, a + 1, a + 3, a + 2);
      }
      const last = (segs - 1) * 2;
      idx.push(last, last + 1, last + 2);
      const geo = new THREE.InstancedBufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setAttribute('aBlade', new THREE.Float32BufferAttribute(uv, 2));
      geo.setIndex(idx);
      const cells = new Float32Array(n * n * 2);
      for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) { cells[(j * n + i) * 2] = i; cells[(j * n + i) * 2 + 1] = j; }
      geo.setAttribute('aCell', new THREE.InstancedBufferAttribute(cells, 2));
      geo.instanceCount = n * n;
      geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
      const mat = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.75, metalness: 0, side: THREE.DoubleSide });
      const u = {
        ...this.grassUniforms,
        uSpacing: { value: spacing }, uGridSize: { value: n * spacing }, uInner: { value: inner }, uOuter: { value: outer }, uBladeW: { value: bladeW },
      };
      patchMaterial(mat, env, {
        key: 'grass-' + spacing, uniforms: u, foliage: true, translucency: 0.7,
        onCompile: (shader) => {
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\n' + GRASS_VERT_PARS)
            .replace('#include <beginnormal_vertex>', GRASS_NORMAL)
            .replace('#include <begin_vertex>', GRASS_BEGIN);
          shader.fragmentShader = shader.fragmentShader
            .replace('#include <common>', '#include <common>\nvarying float vTip;\nvarying float vTint;\nvarying float vAOg;\nvarying float vDry;')
            .replace('#include <map_fragment>', `
              vec3 gBase = mix(vec3(0.05, 0.09, 0.02), vec3(0.09, 0.13, 0.03), vTint);
              vec3 gTip = mix(vec3(0.2, 0.32, 0.06), vec3(0.32, 0.38, 0.1), vTint);
              gTip = mix(gTip, vec3(0.42, 0.36, 0.17), vDry * 0.7);
              gBase = mix(gBase, vec3(0.16, 0.13, 0.06), vDry * 0.5);
              diffuseColor.rgb = mix(gBase, gTip, smoothstep(0.0, 1.0, vTip));
              diffuseColor.rgb *= mix(0.55, 1.0, smoothstep(0.0, 0.5, vTip));`)
            .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
              normal = normalize(mix(normal, (viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz, 0.55));`);
        },
      });
      const mesh = new THREE.Mesh(geo, mat);
      mesh.frustumCulled = false;
      mesh.receiveShadow = true;
      mesh.castShadow = false;
      mesh.visible = false;
      this.scene.add(mesh);
      return mesh;
    };
    const R = q.grassRadius;
    const dens = q.grassDensity;
    this.grassNear = mkPatch(0.095 / Math.sqrt(dens), 2 * 12 + 2, 0, 12, 0.03, 4);
    this.grassFar = mkPatch(0.24 / Math.sqrt(dens), 2 * R + 4, 11, R, 0.075, 3);
  }

  async loadPlants(env) {
    const loader = new GLTFLoader();
    const load = (url) => new Promise((res, rej) => loader.load(url, res, undefined, rej));
    const defs = [
      { url: `${BASE}assets/models/fern_02/fern_02_1k.gltf`, scale: 3.0, type: 0 },
      { url: `${BASE}assets/models/calathea_orbifolia_01/calathea_orbifolia_01_1k.gltf`, scale: 2.4, type: 1 },
    ];
    this.plantTypes = [];
    for (const def of defs) {
      const gltf = await load(def.url);
      const variants = [];
      let material = null;
      gltf.scene.traverse((o) => {
        if (o.isMesh) {
          const g = o.geometry.clone();
          g.scale(def.scale, def.scale, def.scale);
          const h = new Float32Array(g.attributes.position.count);
          const p = g.attributes.position;
          let maxY = 0;
          for (let i = 0; i < p.count; i++) maxY = Math.max(maxY, p.getY(i));
          for (let i = 0; i < p.count; i++) h[i] = Math.max(0, p.getY(i)) / Math.max(maxY, 0.01);
          g.setAttribute('aSway', new THREE.BufferAttribute(h, 1));
          variants.push(g);
          material = material || o.material;
        }
      });
      const mat = material.clone();
      mat.alphaTest = 0.5;
      mat.alphaToCoverage = this.quality.msaa > 0;
      mat.side = THREE.DoubleSide;
      mat.transparent = false;
      mat.envMapIntensity = 0.8;
      patchMaterial(mat, env, {
        key: 'plant-' + def.type, foliage: true, translucency: 0.8, uniforms: this.windUniforms,
        onCompile: (shader) => {
          shader.vertexShader = shader.vertexShader
            .replace('#include <common>', '#include <common>\nattribute float aSway;\nuniform float uWindTime;')
            .replace('#include <begin_vertex>', `
              vec3 transformed = vec3(position);
              #ifdef USE_INSTANCING
                vec2 ipp = instanceMatrix[3].xz;
              #else
                vec2 ipp = vec2(0.0);
              #endif
              float phw = dot(ipp, vec2(0.37, 0.29));
              transformed.x += sin(uWindTime * 1.9 + phw) * 0.045 * aSway * aSway;
              transformed.z += sin(uWindTime * 2.3 + phw * 1.3) * 0.035 * aSway * aSway;
              transformed.y += sin(uWindTime * 3.7 + phw * 2.1 + position.x * 4.0) * 0.015 * aSway;`);
        },
      });
      const meshes = variants.map((g) => {
        const m = new THREE.InstancedMesh(g, mat, 256);
        m.count = 0;
        m.frustumCulled = false;
        m.castShadow = true;
        m.receiveShadow = true;
        m.instanceMatrix.setUsage(THREE.DynamicDrawUsage);
        m.userData.cap = 256;
        this.scene.add(m);
        return m;
      });
      this.plantTypes.push({ def, variants, mat, meshes });
    }
  }

  setOrigin(o) {
    this.origin.copy(o);
    if (this.enabled) {
      const P = 1024;
      this.grassUniforms.uOriginG.value.set(((o.x % P) + P) % P, 0, ((o.z % P) + P) % P);
      this._applyMapRect();
    }
  }

  _applyMapRect() {
    if (!this.mapWorld) return;
    const px = this.mapSize / (this.mapRes - 1);
    this.grassUniforms.uGrassRect.value.set(this.mapWorld.x0 - this.origin.x, this.mapWorld.z0 - this.origin.z, px, this.mapRes);
  }

  addPlantTile(key, data) { this.plantTiles.set(key, data && data.length ? data : null); this.plantVersion = (this.plantVersion || 0) + 1; }
  removePlantTile(key) { if (this.plantTiles.delete(key)) this.plantVersion = (this.plantVersion || 0) + 1; }

  update(camera, camWorld, time, dt) {
    this.windUniforms.uWindTime.value = time;
    if (this.enabled) {
      // refresh the grass map when the camera has moved far enough
      const step = 16;
      const cx = Math.round(camWorld.x / step) * step, cz = Math.round(camWorld.z / step) * step;
      if ((cx !== this.mapCenter.x || cz !== this.mapCenter.y) && !this.mapJob) {
        const x0 = cx - this.mapSize / 2, z0 = cz - this.mapSize / 2;
        this.mapJob = this.pool.run({ kind: 'grassmap', x0, z0, size: this.mapSize, res: this.mapRes }, () => -1e8);
        this.mapJob.promise.then((r) => {
          this.mapData.set(r.data);
          this.mapTex.needsUpdate = true;
          this.mapCenter.set(cx, cz);
          this.mapWorld = { x0, z0 };
          this._applyMapRect();
          this.mapJob = null;
          this.grassNear.visible = this.grassFar.visible = true;
        });
      }
      this.grassUniforms.uCamR.value.copy(camera.position);
      this.grassUniforms.uTimeG.value = time;
      // hide grass when flying high above it
      const high = camWorld.y - (this.groundY ?? 0) > 60;
      if (this.mapWorld) this.grassNear.visible = this.grassFar.visible = !high;
    }
    if (this.plantTypes) {
      if (!this.plantGate) this.plantGate = new UpdateGate(1.0, 360);
      if (this.plantGate.check(camera, camWorld, (this.plantVersion || 0) + this.origin.x * 1e-3 + this.origin.z * 1e-7)) this._updatePlants(camWorld);
    }
  }

  _updatePlants(camWorld) {
    const maxD = this.quality.detailRadius;
    const ox = this.origin.x, oz = this.origin.z;
    for (const pt of this.plantTypes) for (const m of pt.meshes) m.userData.n = 0;
    const tmp = this._mtx || (this._mtx = new THREE.Matrix4());
    const q = this._q || (this._q = new THREE.Quaternion());
    const s3 = this._s3 || (this._s3 = new THREE.Vector3());
    const p3 = this._p3 || (this._p3 = new THREE.Vector3());
    const up = this._up || (this._up = new THREE.Vector3(0, 1, 0));
    for (const data of this.plantTiles.values()) {
      if (!data) continue;
      for (let o = 0; o < data.length; o += PLANT_STRIDE) {
        const x = data[o], y = data[o + 1], z = data[o + 2];
        const dx = x - camWorld.x, dz = z - camWorld.z;
        if (dx * dx + dz * dz > maxD * maxD) continue;
        const type = data[o + 6] | 0;
        const pt = this.plantTypes[type];
        if (!pt) continue;
        const m = pt.meshes[(data[o + 5] | 0) % pt.meshes.length];
        let n = m.userData.n;
        if (n >= m.userData.cap) continue;
        q.setFromAxisAngle(up, data[o + 3]);
        s3.setScalar(data[o + 4]);
        p3.set(x - ox, y, z - oz);
        tmp.compose(p3, q, s3);
        tmp.toArray(m.instanceMatrix.array, n * 16);
        m.userData.n = n + 1;
      }
    }
    for (const pt of this.plantTypes) for (const m of pt.meshes) {
      m.count = m.userData.n;
      m.instanceMatrix.needsUpdate = true;
    }
  }
}
