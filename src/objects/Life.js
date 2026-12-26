// Signs of life: fishing boats riding the swell far out at sea and seabirds circling the coast.
import * as THREE from 'three';
import { hash2i, mulberry32 } from '../world/noise.js';
import { patchMaterial } from '../render/materials.js';

function boatGeometry(seed) {
  const rnd = mulberry32(seed);
  const L = 7 + rnd() * 7, B = L * (0.28 + rnd() * 0.06), D = B * 0.45;
  const pos = [], col = [], idx = [];
  const hullCol = rnd() < 0.5 ? [0.82, 0.82, 0.8] : rnd() < 0.5 ? [0.12, 0.28, 0.52] : [0.62, 0.12, 0.1];
  const N = 10;
  // hull: sections along the length, V-shaped, pointed bow
  const sections = [];
  for (let i = 0; i <= N; i++) {
    const t = i / N;
    const x = (t - 0.5) * L;
    const w = B * 0.5 * Math.pow(Math.sin(Math.min(1, (1 - t) * 1.6 + 0.12) * Math.PI * 0.5), 0.8) * (t < 0.1 ? 0.85 + t * 1.5 : 1);
    const sheer = D * (0.9 + 0.35 * Math.pow(t, 3));
    sections.push([x, w, sheer]);
  }
  const push = (p, c) => { pos.push(...p); col.push(...c); return pos.length / 3 - 1; };
  const ring = [];
  for (const [x, w, sh] of sections) {
    ring.push([push([x, sh, -w], hullCol), push([x, 0.02, -w * 0.85], hullCol), push([x, -D * 0.55, 0], [0.15, 0.12, 0.1]), push([x, 0.02, w * 0.85], hullCol), push([x, sh, w], hullCol)]);
  }
  for (let i = 0; i < N; i++) for (let k = 0; k < 4; k++) {
    const a = ring[i][k], b = ring[i][k + 1], c = ring[i + 1][k], d = ring[i + 1][k + 1];
    idx.push(a, c, b, b, c, d);
  }
  // deck
  for (let i = 0; i < N; i++) {
    const a = ring[i][0], b = ring[i][4], c = ring[i + 1][0], d = ring[i + 1][4];
    idx.push(a, b, c, b, d, c);
  }
  // cabin box
  const cx = -L * (0.05 + rnd() * 0.15), cl = L * 0.28, cw = B * 0.35, ch = D * (1.2 + rnd() * 0.8), base = D * 0.95;
  const cc = [0.9, 0.9, 0.88];
  const v = [];
  for (const sx of [-1, 1]) for (const sy of [0, 1]) for (const sz of [-1, 1]) v.push(push([cx + sx * cl / 2, base + sy * ch, sz * cw], cc));
  const faces = [[0, 1, 3, 2], [4, 6, 7, 5], [0, 4, 5, 1], [2, 3, 7, 6], [1, 5, 7, 3], [0, 2, 6, 4]];
  for (const f of faces) { idx.push(v[f[0]], v[f[1]], v[f[2]], v[f[0]], v[f[2]], v[f[3]]); }
  // mast
  const mx = L * 0.15, mh = D * 4 + rnd() * D * 3;
  const m = [push([mx - 0.06, base, -0.06], [0.3, 0.3, 0.3]), push([mx + 0.06, base, 0.06], [0.3, 0.3, 0.3]), push([mx, base + mh, 0], [0.3, 0.3, 0.3])];
  idx.push(m[0], m[1], m[2], m[1], m[0], m[2]);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setAttribute('color', new THREE.Float32BufferAttribute(col, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  return g;
}

const BOB_GLSL = /* glsl */ `
uniform float uLifeTime;
vec3 boatBob(vec3 p) {
  #ifdef USE_INSTANCING
    vec2 ip = instanceMatrix[3].xz;
  #else
    vec2 ip = vec2(0.0);
  #endif
  float ph = dot(ip, vec2(0.013, 0.021));
  float roll = sin(uLifeTime * 0.9 + ph) * 0.06;
  float pitch = sin(uLifeTime * 0.63 + ph * 1.7) * 0.035;
  p.y += sin(uLifeTime * 0.75 + ph * 2.3) * 0.18 + p.z * roll + p.x * pitch;
  return p;
}
`;

export class Life {
  constructor({ env, scene, world }) {
    this.world = world;
    this.scene = scene;
    this.origin = new THREE.Vector3();
    this.uniforms = { uLifeTime: { value: 0 } };
    const mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.6, metalness: 0 });
    patchMaterial(mat, env, {
      key: 'boat', uniforms: this.uniforms,
      onCompile: (shader) => {
        shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\n' + BOB_GLSL)
          .replace('#include <begin_vertex>', 'vec3 transformed = boatBob(vec3(position));');
      },
    });
    this.boats = [0, 1, 2].map((k) => {
      const m = new THREE.InstancedMesh(boatGeometry(k * 17 + 5), mat, 24);
      m.count = 0;
      m.frustumCulled = false;
      m.castShadow = false;
      m.receiveShadow = true;
      scene.add(m);
      return m;
    });
    this.lastCell = '';

    // seabirds
    const bird = new THREE.BufferGeometry();
    const bp = [0, 0, 0.25, 0, 0.02, -0.2, -0.55, 0.05, -0.02, 0, 0, 0.25, 0, 0.02, -0.2, 0.55, 0.05, -0.02, 0, 0, 0.25, 0, -0.04, -0.15, 0, 0.02, -0.2];
    const side = [0, 0, 1, 0, 0, 1, 0, 0, 1];
    bird.setAttribute('position', new THREE.Float32BufferAttribute(bp, 3));
    bird.setAttribute('aWing', new THREE.Float32BufferAttribute([0, 0, -1, 0, 0, 1, 0, 0, 0], 1));
    bird.computeVertexNormals();
    const bmat = new THREE.MeshStandardMaterial({ color: 0x9a9a98, roughness: 0.8, side: THREE.DoubleSide });
    patchMaterial(bmat, env, {
      key: 'bird', uniforms: this.uniforms,
      onCompile: (shader) => {
        shader.vertexShader = shader.vertexShader.replace('#include <common>', '#include <common>\nuniform float uLifeTime;\nattribute float aWing;')
          .replace('#include <begin_vertex>', `
            vec3 transformed = vec3(position);
            #ifdef USE_INSTANCING
              float bph = instanceMatrix[3].x * 0.37 + instanceMatrix[3].z * 0.11;
            #else
              float bph = 0.0;
            #endif
            float flap = sin(uLifeTime * 5.5 + bph) * 0.6 + 0.15;
            transformed.y += abs(aWing) * flap * 0.5;
            transformed.x *= 1.0 - abs(aWing) * abs(flap) * 0.15;`);
      },
    });
    this.birdCount = 14;
    this.birds = new THREE.InstancedMesh(bird, bmat, this.birdCount);
    this.birds.frustumCulled = false;
    this.birds.castShadow = false;
    scene.add(this.birds);
    this.birdState = [];
    const rnd = mulberry32(99);
    for (let i = 0; i < this.birdCount; i++) {
      this.birdState.push({ r: 25 + rnd() * 45, h: 14 + rnd() * 30, sp: (0.18 + rnd() * 0.12) * (rnd() < 0.5 ? -1 : 1), ph: rnd() * 6.28, wob: rnd() * 6.28, s: 0.9 + rnd() * 0.5 });
    }
    this.flockCenter = new THREE.Vector3(-30, 0, -80);
    this._m = new THREE.Matrix4();
    this._q = new THREE.Quaternion();
    this._e = new THREE.Euler();
    this._v = new THREE.Vector3();
    this._s = new THREE.Vector3();
  }

  setOrigin(o) { this.origin.copy(o); this.lastCell = ''; }

  update(dt, camWorld, time) {
    this.uniforms.uLifeTime.value = time;
    // boats: one candidate per 900 m sea cell, re-evaluated when the camera changes cell
    const C = 900;
    const cx = Math.floor(camWorld.x / C), cz = Math.floor(camWorld.z / C);
    const key = `${cx}:${cz}`;
    if (key !== this.lastCell) {
      this.lastCell = key;
      const counts = [0, 0, 0];
      const s = {};
      for (let dz = -7; dz <= 7; dz++) for (let dx = -7; dx <= 7; dx++) {
        const gx = cx + dx, gz = cz + dz;
        const h = hash2i(gx, gz, 7);
        if (h > 0.22) continue;
        const x = (gx + 0.2 + hash2i(gx, gz, 8) * 0.6) * C, z = (gz + 0.2 + hash2i(gx, gz, 9) * 0.6) * C;
        this.world.sample(x, z, s);
        if (s.c > -400 || s.h > -8) continue;
        const type = Math.floor(hash2i(gx, gz, 10) * 3);
        const m = this.boats[type];
        if (counts[type] >= 24) continue;
        this._q.setFromAxisAngle(this._v.set(0, 1, 0), hash2i(gx, gz, 11) * 6.28);
        this._m.compose(this._v.set(x - this.origin.x, 0, z - this.origin.z), this._q, this._s.set(1, 1, 1));
        m.setMatrixAt(counts[type]++, this._m);
      }
      // a few boats on the horizon of the spawn view, as in the photo
      for (const [x, z, t, a] of [[-2600, -3900, 0, 0.4], [-1500, -4600, 1, 2.0], [-3300, -2600, 2, 1.1], [-900, -5600, 0, 2.6]]) {
        if (Math.hypot(x - camWorld.x, z - camWorld.z) > 12000) continue;
        const m = this.boats[t];
        if (counts[t] >= 24) continue;
        this._q.setFromAxisAngle(this._v.set(0, 1, 0), a);
        this._m.compose(this._v.set(x - this.origin.x, 0, z - this.origin.z), this._q, this._s.set(1, 1, 1));
        m.setMatrixAt(counts[t]++, this._m);
      }
      this.boats.forEach((m, i) => { m.count = counts[i]; m.instanceMatrix.needsUpdate = true; });
    }
    // birds: loose circling flock that drifts along with the player over the coast
    const fc = this.flockCenter;
    const d = Math.hypot(fc.x - camWorld.x, fc.z - camWorld.z);
    if (d > 250) { fc.x += (camWorld.x - fc.x) * 0.002; fc.z += (camWorld.z - fc.z) * 0.002; }
    if (d > 900) { fc.x = camWorld.x - 40; fc.z = camWorld.z - 90; }
    for (let i = 0; i < this.birdCount; i++) {
      const b = this.birdState[i];
      const a = b.ph + time * b.sp;
      const r = b.r * (1 + 0.25 * Math.sin(time * 0.13 + b.wob));
      const x = fc.x + Math.cos(a) * r, z = fc.z + Math.sin(a) * r;
      const y = Math.max(4, b.h + Math.sin(time * 0.31 + b.wob) * 5);
      const tangent = Math.atan2(-Math.sin(a) * Math.sign(b.sp), Math.cos(a) * Math.sign(b.sp));
      this._e.set(0, -tangent + Math.PI / 2, -Math.sign(b.sp) * 0.35);
      this._q.setFromEuler(this._e);
      this._m.compose(this._v.set(x - this.origin.x, y, z - this.origin.z), this._q, this._s.setScalar(b.s));
      this.birds.setMatrixAt(i, this._m);
    }
    this.birds.instanceMatrix.needsUpdate = true;
  }
}
