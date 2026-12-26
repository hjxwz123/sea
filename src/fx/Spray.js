// Water spray and splash particles: camera-facing soft billboards, lit by the sun (with strong forward
// scattering, like real spray backlit by a low sun) and the sky. Rendered in the effects pass after
// the water, depth tested against the opaque scene and the water surface.
import * as THREE from 'three';

const MAX = 1400;

const VERT = /* glsl */ `
attribute vec4 aPos;     // xyz (render space), size
attribute vec4 aData;    // alpha, age 0..1, seed, kind (0 spray, 1 mist)
varying vec2 vUv;
varying float vAlpha;
varying float vSeed;
varying float vKind;
varying vec3 vWorld;
varying float vViewZ;
void main() {
  vec4 mv = viewMatrix * vec4(aPos.xyz, 1.0);
  float ang = aData.z * 6.2831;
  vec2 c = position.xy;
  vec2 r = vec2(c.x * cos(ang) - c.y * sin(ang), c.x * sin(ang) + c.y * cos(ang));
  mv.xy += r * aPos.w;
  vUv = position.xy * 0.5 + 0.5;
  vAlpha = aData.x;
  vSeed = aData.z;
  vKind = aData.w;
  vWorld = aPos.xyz;
  vViewZ = -mv.z;
  gl_Position = projectionMatrix * mv;
}`;

const FRAG = /* glsl */ `
uniform vec3 uSunDir;
uniform vec3 uSunColor;
uniform vec3 uAmbient;
uniform sampler2D uSceneDepth;
uniform vec2 uResolution;
uniform mat4 uInvProj;
uniform float uReversed;
varying vec2 vUv;
varying float vAlpha;
varying float vSeed;
varying float vKind;
varying vec3 vWorld;
varying float vViewZ;
float h21(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float vn(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(h21(i), h21(i + vec2(1, 0)), f.x), mix(h21(i + vec2(0, 1)), h21(i + vec2(1, 1)), f.x), f.y); }
void main() {
  vec2 p = vUv * 2.0 - 1.0;
  float r = length(p);
  if (r > 1.0) discard;
  // clumpy droplet texture for spray, smooth for mist
  float n = vn(p * 3.0 + vSeed * 17.0) * 0.6 + vn(p * 7.0 - vSeed * 9.0) * 0.4;
  float shape = vKind < 0.5 ? smoothstep(1.0, 0.25, r) * smoothstep(0.25, 0.65, n + 0.25 * (1.0 - r)) : smoothstep(1.0, 0.0, r) * (0.6 + 0.4 * n);
  float a = shape * vAlpha;
  // soft intersection with the opaque scene
  vec2 suv = gl_FragCoord.xy / uResolution;
  float d = texture(uSceneDepth, suv).r;
  float z = uReversed > 0.5 ? d : d * 2.0 - 1.0;
  vec4 v = uInvProj * vec4(suv * 2.0 - 1.0, z, 1.0);
  float sceneZ = -v.z / v.w;
  a *= smoothstep(0.0, 0.6, sceneZ - vViewZ);
  if (a < 0.004) discard;
  vec3 V = normalize(cameraPosition - vWorld);
  float fwd = pow(max(dot(-V, uSunDir), 0.0), 6.0);
  vec3 col = uSunColor * (0.11 + 0.45 * fwd) * (0.7 + 0.3 * n) + uAmbient * 0.9;
  gl_FragColor = vec4(col * a, a);
}`;

export class Spray {
  constructor({ env, pipeline }) {
    this.env = env;
    const quad = new THREE.PlaneGeometry(2, 2);
    const geo = new THREE.InstancedBufferGeometry();
    geo.index = quad.index;
    geo.setAttribute('position', quad.getAttribute('position'));
    this.aPos = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
    this.aData = new THREE.InstancedBufferAttribute(new Float32Array(MAX * 4), 4);
    this.aPos.setUsage(THREE.DynamicDrawUsage);
    this.aData.setUsage(THREE.DynamicDrawUsage);
    geo.setAttribute('aPos', this.aPos);
    geo.setAttribute('aData', this.aData);
    geo.instanceCount = 0;
    this.uniforms = {
      uSunDir: env.uSunDirection,
      uSunColor: env.uSunColor,
      uAmbient: { value: new THREE.Color(0.2, 0.25, 0.3) },
      uSceneDepth: { value: null },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uInvProj: { value: new THREE.Matrix4() },
      uReversed: { value: pipeline.reversed ? 1 : 0 },
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT, fragmentShader: FRAG, uniforms: this.uniforms,
      transparent: true, depthWrite: false, depthTest: true,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 10;
    this.geo = geo;
    // particle state (world space, doubles)
    this.p = new Float64Array(MAX * 3);
    this.v = new Float32Array(MAX * 3);
    this.life = new Float32Array(MAX);  // remaining
    this.span = new Float32Array(MAX);  // total
    this.size = new Float32Array(MAX * 2); // start, end
    this.alpha = new Float32Array(MAX);
    this.seed = new Float32Array(MAX);
    this.kind = new Uint8Array(MAX);
    this.drag = new Float32Array(MAX);
    this.count = 0;
  }

  emit(x, y, z, vx, vy, vz, { life = 1.2, size0 = 0.3, size1 = 1.4, alpha = 0.7, kind = 0, drag = 0.6 } = {}) {
    let i = this.count;
    if (i >= MAX) {
      // replace the oldest-looking particle
      i = (Math.random() * MAX) | 0;
    } else this.count++;
    this.p[i * 3] = x; this.p[i * 3 + 1] = y; this.p[i * 3 + 2] = z;
    this.v[i * 3] = vx; this.v[i * 3 + 1] = vy; this.v[i * 3 + 2] = vz;
    this.life[i] = life; this.span[i] = life;
    this.size[i * 2] = size0; this.size[i * 2 + 1] = size1;
    this.alpha[i] = alpha; this.seed[i] = Math.random(); this.kind[i] = kind; this.drag[i] = drag;
  }

  // a ring burst (splash): n particles thrown up and out
  splash(x, y, z, strength = 1, n = 40) {
    for (let k = 0; k < n; k++) {
      const a = Math.random() * Math.PI * 2, s = (1 + Math.random() * 3) * strength;
      this.emit(x + Math.cos(a) * 0.3, y, z + Math.sin(a) * 0.3, Math.cos(a) * s, (2 + Math.random() * 4) * strength, Math.sin(a) * s,
        { life: 0.8 + Math.random() * 0.8, size0: 0.15 * strength, size1: (0.6 + Math.random()) * strength, alpha: 0.75, kind: 0, drag: 0.8 });
    }
  }

  update(dt, origin, waterLevel = 0) {
    const g = 9.81;
    let n = this.count;
    for (let i = 0; i < n; i++) {
      this.life[i] -= dt;
      if (this.life[i] <= 0) {
        // swap-remove
        n--;
        const j = n;
        if (i !== j) {
          this.p[i * 3] = this.p[j * 3]; this.p[i * 3 + 1] = this.p[j * 3 + 1]; this.p[i * 3 + 2] = this.p[j * 3 + 2];
          this.v[i * 3] = this.v[j * 3]; this.v[i * 3 + 1] = this.v[j * 3 + 1]; this.v[i * 3 + 2] = this.v[j * 3 + 2];
          this.life[i] = this.life[j]; this.span[i] = this.span[j];
          this.size[i * 2] = this.size[j * 2]; this.size[i * 2 + 1] = this.size[j * 2 + 1];
          this.alpha[i] = this.alpha[j]; this.seed[i] = this.seed[j]; this.kind[i] = this.kind[j]; this.drag[i] = this.drag[j];
        }
        i--;
        continue;
      }
      const k = Math.exp(-this.drag[i] * dt);
      this.v[i * 3] *= k; this.v[i * 3 + 2] *= k;
      this.v[i * 3 + 1] = this.v[i * 3 + 1] * k - g * dt * (this.kind[i] === 1 ? 0.08 : 1);
      this.p[i * 3] += this.v[i * 3] * dt;
      this.p[i * 3 + 1] += this.v[i * 3 + 1] * dt;
      this.p[i * 3 + 2] += this.v[i * 3 + 2] * dt;
      if (this.p[i * 3 + 1] < waterLevel - 0.3 && this.kind[i] === 0) this.life[i] = Math.min(this.life[i], 0.05);
    }
    this.count = n;
    const P = this.aPos.array, D = this.aData.array;
    for (let i = 0; i < n; i++) {
      const t = 1 - this.life[i] / this.span[i];
      P[i * 4] = this.p[i * 3] - origin.x;
      P[i * 4 + 1] = this.p[i * 3 + 1];
      P[i * 4 + 2] = this.p[i * 3 + 2] - origin.z;
      P[i * 4 + 3] = this.size[i * 2] + (this.size[i * 2 + 1] - this.size[i * 2]) * Math.sqrt(t);
      D[i * 4] = this.alpha[i] * Math.min(1, t * 8) * (1 - t) * (1 - t);
      D[i * 4 + 1] = t;
      D[i * 4 + 2] = this.seed[i];
      D[i * 4 + 3] = this.kind[i];
    }
    this.geo.instanceCount = n;
    this.aPos.clearUpdateRanges(); this.aPos.addUpdateRange(0, n * 4); this.aPos.needsUpdate = true;
    this.aData.clearUpdateRanges(); this.aData.addUpdateRange(0, n * 4); this.aData.needsUpdate = true;
    this.mesh.visible = n > 0;
  }

  setFrame(camera, pipeline, ambient) {
    const u = this.uniforms;
    u.uSceneDepth.value = pipeline.depthTexture;
    u.uResolution.value.set(pipeline.width, pipeline.height);
    u.uInvProj.value.copy(camera.projectionMatrixInverse);
    if (ambient) u.uAmbient.value.copy(ambient);
  }
}
