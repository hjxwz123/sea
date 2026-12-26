// Ocean surface.
//  * geometry: world-aligned polar grid that follows the camera; Gerstner swell with per-wave
//    anti-aliasing (waves fade out where the grid cannot resolve them) and shallow-water damping
//  * detail: a 64-wave dispersion-correct height/normal field re-synthesised on the GPU every frame
//    (tileable), sampled at two scales
//  * shading: refraction of the opaque scene with Beer-Lambert absorption over the true water depth
//    (from the depth buffer), Fresnel sky reflection, GGX sun glitter with distance-aware roughness,
//    subsurface glow in backlit wave crests, shoreline foam bands and whitecaps, aerial perspective.
import * as THREE from 'three';
import { FullscreenPass, makePassMaterial } from '../render/fullscreen.js';
import { GLSL_HASH, GLSL_ENV_UNIFORMS, GLSL_ENV_FUNCS } from '../render/glslCommon.js';
import { SWELL, WIND_ANGLE, SWELL_Q } from './waves.js';

const TILE_A = 34.0;
const NUM_DETAIL_WAVES = 64;

// Gerstner swell components (shared with the floating-object physics)


const DETAIL_FRAG = /* glsl */ `
varying vec2 vUv;
uniform vec4 uWaves[${NUM_DETAIL_WAVES}]; // kx, ky (rad/m), amplitude, phase
uniform float uTime;
void main() {
  vec2 p = vUv * ${TILE_A.toFixed(1)};
  float h = 0.0;
  vec2 d = vec2(0.0);
  float jxx = 0.0, jyy = 0.0, jxy = 0.0;
  for (int i = 0; i < ${NUM_DETAIL_WAVES}; i++) {
    vec4 w = uWaves[i];
    float k = length(w.xy);
    float omega = sqrt(9.81 * k);
    float ph = dot(w.xy, p) - omega * uTime + w.w;
    float c = cos(ph), s = sin(ph);
    h += w.z * c;
    d += -w.xy * w.z * s;
    // horizontal (choppy) displacement derivatives for the foam jacobian
    vec2 kn = w.xy / max(k, 1e-4);
    jxx += kn.x * w.xy.x * w.z * c;
    jyy += kn.y * w.xy.y * w.z * c;
    jxy += kn.x * w.xy.y * w.z * c;
  }
  float lambda = 1.15;
  float J = (1.0 - lambda * jxx) * (1.0 - lambda * jyy) - lambda * lambda * jxy * jxy;
  gl_FragColor = vec4(d.x, d.y, h, J);
}`;

const FOAM_FRAG = /* glsl */ `
varying vec2 vUv;
${GLSL_HASH}
float worleyT(vec2 p, float per) {
  vec2 i = floor(p), f = fract(p);
  float md = 8.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 o = vec2(float(x), float(y));
    vec2 h = hash22(mod(i + o, per)) + o;
    md = min(md, length(f - h));
  }
  return md;
}
void main() {
  vec2 p = vUv;
  float f = 0.0;
  // bubbly foam: inverted worley cells at several scales
  f += smoothstep(0.65, 0.1, worleyT(p * 8.0, 8.0)) * 0.5;
  f += smoothstep(0.55, 0.05, worleyT(p * 19.0, 19.0)) * 0.35;
  f += smoothstep(0.5, 0.0, worleyT(p * 41.0, 41.0)) * 0.25;
  float holes = smoothstep(0.08, 0.22, worleyT(p * 27.0 + 3.0, 27.0));
  f = clamp(f * holes * 1.25, 0.0, 1.0);
  float streak = worleyT(vec2(p.x * 5.0, p.y * 5.0), 5.0);
  gl_FragColor = vec4(f, smoothstep(0.05, 0.6, streak), 0.0, 1.0);
}`;

const OCEAN_VERT = /* glsl */ `
uniform float uWaterLevel;
uniform vec3 uCamXZ;          // camera position (render space)
uniform vec4 uSwell[${SWELL.length}];   // dir.x, dir.y, k, amplitude
uniform float uSwellQ;
uniform float uSwellPhase[${SWELL.length}];
uniform float uTimeW;
uniform sampler2D uDepthMap;  // terrain height around the camera
uniform vec4 uDepthRect;      // min.xz, 1/size
uniform float uGridK;         // grid spacing per metre of radius
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vCrest;
varying float vViewDepth;
varying vec4 vClip;
varying float vShore;

float terrainAt(vec2 xz) {
  vec2 uv = (xz - uDepthRect.xy) * uDepthRect.zw;
  if (any(lessThan(uv, vec2(0.0))) || any(greaterThan(uv, vec2(1.0)))) return -30.0;
  return texture(uDepthMap, uv).r;
}

void main() {
  vec2 local = position.xz;
  vec2 xz = uCamXZ.xz + local;
  float r = length(local);
  float spacing = max(r * uGridK, 0.12);
  float ground = terrainAt(xz);
  float depth = max(-ground, 0.0);
  float shallow = smoothstep(0.15, 4.5, depth);
  vShore = depth;
  vec3 disp = vec3(0.0);
  vec3 N = vec3(0.0, 1.0, 0.0);
  float crest = 0.0;
  float tx = 0.0, tz = 0.0, bxz = 0.0;
  for (int i = 0; i < ${SWELL.length}; i++) {
    vec4 w = uSwell[i];
    float k = w.z;
    float lambda = 6.2831853 / k;
    // anti-aliasing: fade waves the grid cannot resolve
    float aa = 1.0 - smoothstep(lambda * 0.12, lambda * 0.3, spacing);
    float A = w.w * aa * mix(0.25, 1.0, shallow);
    if (A <= 0.0) continue;
    float omega = sqrt(9.81 * k * tanh(k * max(depth, 0.3)));
    float ph = k * dot(w.xy, xz) + uSwellPhase[i] - omega * uTimeW;
    float c = cos(ph), s = sin(ph);
    float Q = uSwellQ / (k * A * float(${SWELL.length}) + 1e-4);
    Q = min(Q, 1.0);
    disp.x += Q * A * w.x * c;
    disp.z += Q * A * w.y * c;
    disp.y += A * s;
    float wa = k * A;
    N.x -= w.x * wa * c;
    N.z -= w.y * wa * c;
    N.y -= Q * wa * s;
    crest += s * A * k;
  }
  vec3 wp = vec3(xz.x + disp.x, uWaterLevel + disp.y, xz.y + disp.z);
  vWorld = wp;
  vNormalW = normalize(N);
  vCrest = crest;
  // planetary curvature
  vec2 dc = wp.xz - cameraPosition.xz;
  vec3 cp = wp;
  cp.y -= dot(dc, dc) * 7.86e-8;
  vec4 mv = viewMatrix * vec4(cp, 1.0);
  vViewDepth = -mv.z;
  gl_Position = projectionMatrix * mv;
  vClip = gl_Position;
}`;

const OCEAN_FRAG = /* glsl */ `
${GLSL_HASH}
${GLSL_ENV_UNIFORMS}
${GLSL_ENV_FUNCS}
uniform sampler2D uSceneColor;
uniform sampler2D uSceneDepth;
uniform sampler2D uDetail;
uniform sampler2D uFoamTex;
uniform mat4 uInvProj;
uniform mat4 uCamWorldM;
uniform float uReversed;
uniform vec2 uResolution;
uniform float uTimeW;
uniform vec3 uAbsorb;
uniform vec3 uScatterColor;
uniform vec3 uSSSColor;
uniform vec2 uWindDir;
uniform float uUnderwater;
uniform vec4 uDetailOff;
uniform vec2 uDetailOffC;
uniform vec4 uWake[40];   // xz (render space), age (s), strength
uniform int uWakeCount;
uniform vec4 uWakeBox;    // bounding box of the wake (render space)
uniform vec2 uGustOff;    // origin offset for the large scale gust pattern
varying vec3 vWorld;
varying vec3 vNormalW;
varying float vCrest;
varying float vViewDepth;
varying vec4 vClip;
varying float vShore;

float linearDepth(float d, vec2 uv) {
  float z = uReversed > 0.5 ? d : d * 2.0 - 1.0;
  vec4 v = uInvProj * vec4(uv * 2.0 - 1.0, z, 1.0);
  return -v.z / v.w;
}

float D_GGX(float NoH, float a) {
  float a2 = a * a;
  float d = NoH * NoH * (a2 - 1.0) + 1.0;
  return a2 / (3.14159265 * d * d);
}

void main() {
  vec2 suv = gl_FragCoord.xy / uResolution;
  float sceneD = texture(uSceneDepth, suv).r;
  float fragD = gl_FragCoord.z;
  // manual depth test against the opaque scene (reversed-Z aware)
  bool occluded = uReversed > 0.5 ? (sceneD > fragD + 1e-7) : (sceneD < fragD - 1e-7);
  if (occluded) discard;

  vec3 camPos = cameraPosition;
  vec3 V = camPos - vWorld;
  float dist = length(V);
  V /= dist;
  bool below = !gl_FrontFacing;

  // --- normals: swell (vertex) + two scales of the synthesised detail field ---
  vec2 wxz = vWorld.xz;
  vec4 dA = texture(uDetail, wxz / ${TILE_A.toFixed(1)} + uDetailOff.xy);
  vec2 rxz = mat2(0.83, -0.56, 0.56, 0.83) * wxz;
  vec4 dB = texture(uDetail, rxz / 11.3 + vec2(0.37, 0.71) + uDetailOff.zw);
  vec4 dC = texture(uDetail, wxz / 97.0 + vec2(0.13, 0.5) + uDetailOffC);
  vec2 sxz = mat2(0.6, 0.8, -0.8, 0.6) * wxz;
  vec4 dD = texture(uDetail, sxz / 3.9 + vec2(0.71, 0.29) + uDetailOff.zw * 2.9);
  vec2 exz = mat2(-0.28, 0.96, -0.96, -0.28) * wxz;
  vec4 dE = texture(uDetail, exz / 1.35 + vec2(0.17, 0.83) + uDetailOff.xy * 25.2);
  float detailFade = exp(-dist * 0.0016);
  float bFade = exp(-dist * 0.008);
  float dFade = exp(-dist * 0.035);
  float eFade = exp(-dist * 0.14);
  float nearCalm = mix(0.55, 1.0, smoothstep(3.0, 25.0, dist)); // big facets read as mirrors up close
  vec2 slope = dA.xy * detailFade * nearCalm + dB.xy * 0.8 * bFade + dC.xy * 0.45 + dD.xy * 0.5 * dFade + dE.xy * 0.16 * eFade;
  float shoreCalm = smoothstep(0.0, 1.4, vShore);
  slope *= mix(0.45, 1.0, shoreCalm);
  // gusts: patches of rougher and calmer water drifting with the wind (what the sea looks like from the air)
  vec2 gp = wxz + uGustOff;
  float gust = vnoise(gp / 520.0 + uWindDir * uTimeW * 0.004) * 0.6 + vnoise(gp / 170.0 - uWindDir * uTimeW * 0.011 + 3.7) * 0.4;
  slope *= mix(0.62, 1.22, gust);
  vec3 Ng = normalize(vNormalW);
  vec3 N = normalize(vec3(Ng.x - slope.x, Ng.y, Ng.z - slope.y));
  if (below) N = -N;

  // sub-pixel waves become roughness (keeps the sun glitter path wide and stable far away)
  float pix = dist * 0.0012;
  float rough = clamp(0.1 + pix * 0.9 + (1.0 - detailFade) * 0.07 + (1.0 - dFade) * 0.03 + (1.0 - eFade) * 0.02, 0.1, 0.34);

  // --- refraction / absorption over the true water depth ---
  float sceneLin = linearDepth(sceneD, suv);
  float waterLin = vViewDepth;
  float thick = max(sceneLin - waterLin, 0.0);
  vec2 roff = N.xz * 0.06 * clamp(thick * 0.35, 0.0, 1.0) / max(1.0, dist * 0.08);
  vec2 ruv = clamp(suv + roff, vec2(0.001), vec2(0.999));
  float rD = texture(uSceneDepth, ruv).r;
  float rLin = linearDepth(rD, ruv);
  if (rLin < waterLin) { ruv = suv; rLin = sceneLin; }
  float rThick = max(rLin - waterLin, 0.0);
  bool sky = uReversed > 0.5 ? rD <= 0.0 : rD >= 1.0;
  if (sky) rThick = 400.0;
  // the path length travelled under water (view ray) + the vertical depth for the light coming in
  float vdepth = rThick * max(abs(V.y), 0.08);
  vec3 refr = texture(uSceneColor, ruv).rgb;
  vec3 Tr = exp(-uAbsorb * (rThick + vdepth * 0.6));
  // light scattered by the water body (lit by sun + sky, attenuated toward depth)
  float sunUp = max(uSunDirection.y, 0.0);
  float cs = cloudShadowAt(vWorld);
  vec3 skyAmb = textureLod(uSkyCube, vec3(0.0, 1.0, 0.0), uSkyLod).rgb;
  vec3 inscat = uScatterColor * (uSunColor * (0.18 * sunUp * cs + 0.02) + skyAmb * 0.55);
  // backlit water glows: sunlight scattered forward through the water toward the viewer
  float fwdS = pow(clamp(dot(-V, uSunDirection) * 0.5 + 0.5, 0.0, 1.0), 3.0);
  inscat += uScatterColor * uSunColor * fwdS * 0.28 * (0.35 + 0.65 * cs);
  vec3 body = refr * Tr + inscat * (1.0 - Tr);

  // subsurface glow in wave crests facing away from the sun (backlit, like the reference photo)
  float back = pow(clamp(dot(V, -uSunDirection) * 0.5 + 0.5, 0.0, 1.0), 4.0);
  float crestK = clamp(vCrest * 2.5 + slope.x * 0.3 + 0.25, 0.0, 1.2);
  body += uSSSColor * uSunColor * back * crestK * 0.05 * cs * shoreCalm;

  // --- reflection ---
  vec3 R = reflect(-V, N);
  // rays reflected down into the water see the dark backs of other waves, not the bright horizon
  float rDown = smoothstep(-0.14, 0.05, R.y);
  R.y = max(R.y, 0.015);
  float NoV = max(dot(N, V), 0.0);
  float F = 0.02 + 0.98 * pow(1.0 - NoV, 5.0);
  F = mix(F, 1.0, 0.0);
  vec3 refl = textureLod(uSkyCube, R, rough * 7.0).rgb;
  // horizon reflections are dimmed by the far side of the waves
  refl *= mix(0.75, 1.0, smoothstep(0.0, 0.25, R.y)) * mix(0.22, 1.0, rDown);

  // sun glitter
  vec3 L = uSunDirection;
  vec3 H = normalize(L + V);
  float NoL = max(dot(N, L), 0.0);
  float NoH = max(dot(N, H), 0.0);
  float a = rough * rough;
  float spec = D_GGX(NoH, a) * F * 0.25 / max(NoV * NoL, 0.05) * NoL;
  vec3 sunSpec = uSunColor * spec * cs * smoothstep(-0.02, 0.04, L.y);

  vec3 col = mix(body, refl, F) + sunSpec;

  // --- foam ---
  float tFoam = uTimeW;
  vec2 fuv = wxz * 0.22 + uWindDir * tFoam * 0.04;
  vec4 ft = texture(uFoamTex, fuv);
  vec4 ft2 = texture(uFoamTex, wxz * 0.53 - uWindDir * tFoam * 0.03 + 0.5);
  float foamPattern = clamp(ft.r * 0.65 + ft2.r * 0.55, 0.0, 1.0);
  // shoreline: a thin lace of foam where the water meets sand and rock, plus sparse bands of
  // broken water rolling in with the waves
  float shoreT = thick * max(abs(V.y), 0.2);
  float lace = (1.0 - smoothstep(0.0, 0.13, shoreT)) * smoothstep(0.35, 0.75, foamPattern + 0.12 * sin(uTimeW * 0.9 + wxz.x * 0.7));
  float wavePh = shoreT * 4.2 - uTimeW * 1.25 + ft.g * 2.5 + dot(wxz, uWindDir) * 0.05;
  float bandWave = pow(sin(wavePh) * 0.5 + 0.5, 7.0) * (1.0 - smoothstep(0.08, 0.7, shoreT)) * smoothstep(0.02, 0.08, shoreT);
  // white water thrown up where swell crests run into rocks and shallows
  float surge = smoothstep(0.08, 0.32, vCrest) * (1.0 - smoothstep(0.08, 0.6, shoreT)) * smoothstep(0.2, 0.6, foamPattern);
  float shoreFoam = lace * 0.85 + bandWave * smoothstep(0.3, 0.75, foamPattern) + surge * smoothstep(0.35, 0.8, foamPattern);
  // whitecaps on steep, compressed crests (jacobian of the detail field)
  float J = dA.w * detailFade + (1.0 - detailFade);
  float caps = smoothstep(0.45, 0.0, J) * 0.5 + smoothstep(0.3, 0.5, vCrest) * 0.25;
  // lingering, streaky foam drifting over the shallows after the waves break
  float streaks = smoothstep(0.65, 1.0, ft2.r * 0.6 + ft.g * 0.6) * (1.0 - smoothstep(0.08, 0.5, shoreT)) * 0.45;
  float foam = clamp(shoreFoam + streaks + caps * smoothstep(0.35, 0.8, foamPattern) * mix(0.3, 1.15, gust), 0.0, 1.0);
  // wake of the seaplane: two narrow white tracks off the floats that break up within seconds, and a
  // faint, slowly spreading streak of aerated water behind them
  float aer = 0.0;
  if (uWakeCount > 1 && wxz.x > uWakeBox.x && wxz.y > uWakeBox.y && wxz.x < uWakeBox.z && wxz.y < uWakeBox.w) {
    float wf = 0.0;
    for (int i = 0; i < 39; i++) {
      if (i >= uWakeCount - 1) break;
      vec4 a = uWake[i], b = uWake[i + 1];
      if (a.w <= 0.0 || b.w <= 0.0) continue;
      vec2 ab = b.xy - a.xy;
      float t = clamp(dot(wxz - a.xy, ab) / max(dot(ab, ab), 1e-4), 0.0, 1.0);
      float d = length(wxz - a.xy - ab * t);
      float age = mix(a.z, b.z, t);
      float str = mix(a.w, b.w, t);
      float spread = 1.35 + age * 0.35;
      float tw = 0.22 + age * 0.12;
      float tracks = exp(-pow((d - spread) / tw, 2.0)) * exp(-age * 1.1);
      float streak = (1.0 - smoothstep(0.6 + age * 0.3, 1.6 + age * 0.55, d)) * exp(-age * 0.15);
      wf = max(wf, tracks * str);
      aer = max(aer, streak * str);
    }
    foam = max(foam, wf * 0.85 * smoothstep(0.32, 0.85, foamPattern + 0.08));
  }
  foam *= 1.0 - smoothstep(60.0, 400.0, dist) * 0.6;
  vec3 foamLight = uSunColor * (max(dot(Ng, L), 0.0) * 0.8 + 0.2) * cs * (1.0 / 3.14159) + skyAmb * 0.8;
  col = mix(col, col * 1.12 + uScatterColor * skyAmb * 0.25, aer * 0.45);
  col = mix(col, foamLight * 0.8, foam * 0.85);

  // soft edge where the water meets the shore (hides the intersection line)
  float edge = smoothstep(0.0, 0.035, shoreT);
  col = mix(texture(uSceneColor, suv).rgb, col, edge);

  if (!below) col = aerialPerspective(col, vWorld, camPos);
  gl_FragColor = vec4(col, 1.0);
}`;

export class Ocean {
  constructor({ renderer, quality, env, sceneColor, sceneDepth, reversed }) {
    this.renderer = renderer;
    this.env = env;
    this.scene = new THREE.Scene();
    this.windAngle = WIND_ANGLE; // waves travel toward +X/+Z (onto the spawn beach)

    // detail field
    this.detailRT = new THREE.WebGLRenderTarget(256, 256, {
      type: THREE.HalfFloatType, format: THREE.RGBAFormat, depthBuffer: false,
      wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
    });
    this.detailRT.texture.anisotropy = 8;
    const waves = [];
    let seed = 7;
    const rnd = () => { seed = (seed * 16807) % 2147483647; return seed / 2147483647; };
    const windDir = [Math.cos(this.windAngle), Math.sin(this.windAngle)];
    for (let i = 0; i < NUM_DETAIL_WAVES; i++) {
      // pick integer wave numbers so the field tiles; favour the wind direction
      let m, n, tries = 0;
      const kmag = 1 + Math.pow(i / NUM_DETAIL_WAVES, 1.6) * 40;
      do {
        const ang = Math.atan2(windDir[1], windDir[0]) + (rnd() - 0.5) * 2.4 * (0.4 + i / NUM_DETAIL_WAVES);
        m = Math.round(Math.cos(ang) * kmag);
        n = Math.round(Math.sin(ang) * kmag);
        tries++;
      } while (m === 0 && n === 0 && tries < 10);
      const kx = (2 * Math.PI * m) / TILE_A, ky = (2 * Math.PI * n) / TILE_A;
      const k = Math.hypot(kx, ky) || 1;
      const lambda = (2 * Math.PI) / k;
      // amplitude roughly following a Phillips-like spectrum (steepness ~ constant)
      const amp = 0.03 * lambda * Math.pow(lambda / TILE_A, 0.18) * (0.5 + rnd() * 0.7) / Math.sqrt(NUM_DETAIL_WAVES / 8);
      waves.push(new THREE.Vector4(kx, ky, amp, rnd() * Math.PI * 2));
    }
    this.detailMat = makePassMaterial(DETAIL_FRAG, { uWaves: { value: waves }, uTime: { value: 0 } });
    this.pass = new FullscreenPass(this.detailMat);

    // foam texture (static)
    this.foamRT = new THREE.WebGLRenderTarget(512, 512, {
      type: THREE.UnsignedByteType, depthBuffer: false, wrapS: THREE.RepeatWrapping, wrapT: THREE.RepeatWrapping,
      minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter, generateMipmaps: true,
    });
    const fm = makePassMaterial(FOAM_FRAG, {});
    this.pass.material = fm;
    this.pass.render(renderer, this.foamRT);
    fm.dispose();
    this.pass.material = this.detailMat;

    // shallow water map (terrain heights around the camera)
    this.depthSize = 1536;
    this.depthRes = 192;
    this.depthTex = new THREE.DataTexture(new Float32Array(this.depthRes * this.depthRes).fill(-30), this.depthRes, this.depthRes, THREE.RedFormat, THREE.FloatType);
    const floatLinear = renderer.extensions.has('OES_texture_float_linear');
    this.depthTex.minFilter = this.depthTex.magFilter = floatLinear ? THREE.LinearFilter : THREE.NearestFilter;
    this.depthTex.needsUpdate = true;
    this.depthCenter = new THREE.Vector2(1e9, 1e9);
    this.depthRect = new THREE.Vector4(0, 0, 1 / this.depthSize, 1 / this.depthSize);
    this.depthJob = null;

    // geometry: polar grid
    const M = quality.waterRings >= 9 ? 288 : 224;
    const q = 1 + (2 * Math.PI) / M;
    const radii = [0];
    let r = 0.6;
    while (r < 42000) { radii.push(r); r *= q; }
    const pos = new Float32Array(radii.length * M * 3);
    let k = 0;
    for (let i = 0; i < radii.length; i++) {
      for (let j = 0; j < M; j++) {
        const a = (j / M) * Math.PI * 2;
        pos[k++] = Math.cos(a) * radii[i];
        pos[k++] = 0;
        pos[k++] = Math.sin(a) * radii[i];
      }
    }
    const idx = new Uint32Array((radii.length - 1) * M * 6);
    k = 0;
    for (let i = 0; i < radii.length - 1; i++) {
      for (let j = 0; j < M; j++) {
        const a = i * M + j, b = i * M + ((j + 1) % M), c = (i + 1) * M + j, d = (i + 1) * M + ((j + 1) % M);
        idx[k++] = a; idx[k++] = b; idx[k++] = c;
        idx[k++] = b; idx[k++] = d; idx[k++] = c;
      }
    }
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
    geo.setIndex(new THREE.BufferAttribute(idx, 1));
    geo.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);

    const swell = SWELL.map(([da, lambda, amp]) => {
      const a = this.windAngle + da;
      return new THREE.Vector4(Math.cos(a), Math.sin(a), (2 * Math.PI) / lambda, amp);
    });
    this.uniforms = {
      ...env,
      uCamXZ: { value: new THREE.Vector3() },
      uSwell: { value: swell },
      uSwellQ: { value: SWELL_Q },
      uSwellPhase: { value: new Array(SWELL.length).fill(0) },
      uDetailOff: { value: new THREE.Vector4() },
      uDetailOffC: { value: new THREE.Vector2() },
      uTimeW: { value: 0 },
      uDepthMap: { value: this.depthTex },
      uDepthRect: { value: this.depthRect },
      uGridK: { value: (2 * Math.PI) / M },
      uSceneColor: { value: sceneColor },
      uSceneDepth: { value: sceneDepth },
      uDetail: { value: this.detailRT.texture },
      uFoamTex: { value: this.foamRT.texture },
      uInvProj: { value: new THREE.Matrix4() },
      uCamWorldM: { value: new THREE.Matrix4() },
      uReversed: { value: reversed ? 1 : 0 },
      uResolution: { value: new THREE.Vector2(1, 1) },
      uAbsorb: { value: new THREE.Vector3(0.42, 0.075, 0.055) },
      uScatterColor: { value: new THREE.Color(0.04, 0.18, 0.2) },
      uSSSColor: { value: new THREE.Color(0.12, 0.58, 0.5) },
      uWindDir: { value: new THREE.Vector2(windDir[0], windDir[1]) },
      uUnderwater: { value: 0 },
      uWake: { value: Array.from({ length: 40 }, () => new THREE.Vector4()) },
      uWakeCount: { value: 0 },
      uWakeBox: { value: new THREE.Vector4() },
      uGustOff: { value: new THREE.Vector2() },
    };
    this.material = new THREE.ShaderMaterial({
      vertexShader: OCEAN_VERT,
      fragmentShader: OCEAN_FRAG,
      uniforms: this.uniforms,
      side: THREE.DoubleSide,
      depthWrite: true,
      depthTest: true,
      toneMapped: false,
    });
    this.mesh = new THREE.Mesh(geo, this.material);
    this.mesh.frustumCulled = false;
    this.scene.add(this.mesh);
    this.time = 0;
  }

  setTargets(sceneColor, sceneDepth, w, h) {
    this.uniforms.uSceneColor.value = sceneColor;
    this.uniforms.uSceneDepth.value = sceneDepth;
    this.uniforms.uResolution.value.set(w, h);
  }

  // terrain height texture around the camera for shallow water damping
  updateDepthMap(pool, camWorld, origin) {
    const cx = Math.round(camWorld.x / 256) * 256, cz = Math.round(camWorld.z / 256) * 256;
    if ((cx === this.depthCenter.x && cz === this.depthCenter.y) || this.depthJob) return;
    const x0 = cx - this.depthSize / 2, z0 = cz - this.depthSize / 2;
    this.depthJob = pool.run({ kind: 'heights', x0, z0, size: this.depthSize, res: this.depthRes }, () => -1e9);
    this.depthJob.promise.then((r) => {
      this.depthTex.image.data.set(r.data);
      this.depthTex.needsUpdate = true;
      this.depthCenter.set(cx, cz);
      this.depthWorld = { x0, z0 };
      this.depthJob = null;
      this.applyOrigin(origin);
    });
  }

  applyOrigin(origin) {
    // continuous wave phases / texture coordinates across floating origin shifts
    const u = this.uniforms;
    const sw = u.uSwell.value;
    for (let i = 0; i < sw.length; i++) {
      const ph = sw[i].z * (sw[i].x * origin.x + sw[i].y * origin.z);
      u.uSwellPhase.value[i] = ph % (Math.PI * 2);
    }
    const fr = (v) => v - Math.floor(v);
    const rx = 0.83 * origin.x - 0.56 * origin.z, rz = 0.56 * origin.x + 0.83 * origin.z;
    u.uDetailOff.value.set(fr(origin.x / TILE_A), fr(origin.z / TILE_A), fr(rx / 11.3), fr(rz / 11.3));
    u.uDetailOffC.value.set(fr(origin.x / 97), fr(origin.z / 97));
    u.uGustOff.value.set(origin.x % 52000, origin.z % 52000);
    this.origin = origin;
    if (!this.depthWorld) return;
    // texture covers [x0, x0+size] with texel centres at the grid samples
    const px = this.depthSize / (this.depthRes - 1);
    const size = px * this.depthRes;
    this.depthRect.set(this.depthWorld.x0 - px / 2 - origin.x, this.depthWorld.z0 - px / 2 - origin.z, 1 / size, 1 / size);
  }

  // wake points: [{ x, z, t, s }] in world space, now: current time on the same clock
  setWake(points, now) {
    const u = this.uniforms;
    const o = this.origin || { x: 0, z: 0 };
    const n = Math.min(points.length, 40);
    if (n < 2) { u.uWakeCount.value = 0; return; }
    let x0 = Infinity, z0 = Infinity, x1 = -Infinity, z1 = -Infinity;
    const off = points.length - n;
    for (let i = 0; i < n; i++) {
      const p = points[off + i];
      const x = p.x - o.x, z = p.z - o.z;
      u.uWake.value[i].set(x, z, now - p.t, p.s);
      x0 = Math.min(x0, x); z0 = Math.min(z0, z); x1 = Math.max(x1, x); z1 = Math.max(z1, z);
    }
    u.uWakeBox.value.set(x0 - 40, z0 - 40, x1 + 40, z1 + 40);
    u.uWakeCount.value = n;
  }

  update(dt, camera) {
    this.time += dt;
    const u = this.uniforms;
    u.uTimeW.value = this.time;
    u.uCamXZ.value.set(camera.position.x, 0, camera.position.z);
    u.uInvProj.value.copy(camera.projectionMatrixInverse);
    u.uCamWorldM.value.copy(camera.matrixWorld);
    this.detailMat.uniforms.uTime.value = this.time;
    this.pass.render(this.renderer, this.detailRT);
  }
}
