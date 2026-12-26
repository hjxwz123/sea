// Physically based sky: single-scattering atmosphere (Rayleigh + Mie + ozone) and raymarched volumetric
// clouds (Perlin-Worley shape noise, Worley erosion, multi-scattering approximation). The sky is baked into
// a cube map in small time-sliced strips (so the expensive raymarch costs ~1 ms per frame), which is then
// used for the background, image based lighting (PMREM), water reflections and aerial perspective.
import * as THREE from 'three';
import { FullscreenPass, makePassMaterial } from '../render/fullscreen.js';
import { GLSL_HASH } from '../render/glslCommon.js';
import * as ATM from './atmosphere.js';

export const CLOUD_BOTTOM = 1500;
export const CLOUD_TOP = 4200;
export const SUN_INTENSITY = 20.0;

const NOISE_GLSL = /* glsl */ `
${GLSL_HASH}
float perlin3(vec3 p, float per) {
  vec3 i = floor(p), f = fract(p);
  vec3 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float n000 = dot(hash33(mod(i + vec3(0,0,0), per)) * 2.0 - 1.0, f - vec3(0,0,0));
  float n100 = dot(hash33(mod(i + vec3(1,0,0), per)) * 2.0 - 1.0, f - vec3(1,0,0));
  float n010 = dot(hash33(mod(i + vec3(0,1,0), per)) * 2.0 - 1.0, f - vec3(0,1,0));
  float n110 = dot(hash33(mod(i + vec3(1,1,0), per)) * 2.0 - 1.0, f - vec3(1,1,0));
  float n001 = dot(hash33(mod(i + vec3(0,0,1), per)) * 2.0 - 1.0, f - vec3(0,0,1));
  float n101 = dot(hash33(mod(i + vec3(1,0,1), per)) * 2.0 - 1.0, f - vec3(1,0,1));
  float n011 = dot(hash33(mod(i + vec3(0,1,1), per)) * 2.0 - 1.0, f - vec3(0,1,1));
  float n111 = dot(hash33(mod(i + vec3(1,1,1), per)) * 2.0 - 1.0, f - vec3(1,1,1));
  return mix(mix(mix(n000, n100, u.x), mix(n010, n110, u.x), u.y), mix(mix(n001, n101, u.x), mix(n011, n111, u.x), u.y), u.z);
}
float perlinFbm3(vec3 p, float freq, int oct) {
  float amp = 1.0, n = 0.0, norm = 0.0;
  for (int i = 0; i < 8; i++) {
    if (i >= oct) break;
    n += amp * perlin3(p * freq, freq);
    norm += amp;
    freq *= 2.0;
    amp *= 0.555;
  }
  return n / norm;
}
float worley3(vec3 p, float freq) {
  vec3 q = p * freq;
  vec3 id = floor(q), f = fract(q);
  float md = 1e4;
  for (int z = -1; z <= 1; z++)
  for (int y = -1; y <= 1; y++)
  for (int x = -1; x <= 1; x++) {
    vec3 o = vec3(float(x), float(y), float(z));
    vec3 h = hash33(mod(id + o, vec3(freq))) + o;
    vec3 d = f - h;
    md = min(md, dot(d, d));
  }
  return clamp(1.0 - md, 0.0, 1.0);
}
float worleyFbm3(vec3 p, float freq) {
  return worley3(p, freq) * 0.625 + worley3(p, freq * 2.0) * 0.25 + worley3(p, freq * 4.0) * 0.125;
}
float perlin2(vec2 p, float per) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * f * (f * (f * 6.0 - 15.0) + 10.0);
  float a = dot(hash22(mod(i, per)) * 2.0 - 1.0, f);
  float b = dot(hash22(mod(i + vec2(1, 0), per)) * 2.0 - 1.0, f - vec2(1, 0));
  float c = dot(hash22(mod(i + vec2(0, 1), per)) * 2.0 - 1.0, f - vec2(0, 1));
  float d = dot(hash22(mod(i + vec2(1, 1), per)) * 2.0 - 1.0, f - vec2(1, 1));
  return mix(mix(a, b, u.x), mix(c, d, u.x), u.y) * 1.4;
}
float worley2(vec2 p, float freq) {
  vec2 q = p * freq;
  vec2 id = floor(q), f = fract(q);
  float md = 1e4;
  for (int y = -1; y <= 1; y++)
  for (int x = -1; x <= 1; x++) {
    vec2 o = vec2(float(x), float(y));
    vec2 h = hash22(mod(id + o, vec2(freq))) + o;
    vec2 d = f - h;
    md = min(md, dot(d, d));
  }
  return clamp(1.0 - md, 0.0, 1.0);
}
`;

const SHAPE_FRAG = /* glsl */ `
uniform float uZ;
varying vec2 vUv;
${NOISE_GLSL}
void main() {
  vec3 p = vec3(vUv, uZ);
  float pf = perlinFbm3(p, 4.0, 7) * 0.5 + 0.5;
  pf = abs(pf * 2.0 - 1.0);
  float g = worleyFbm3(p, 4.0);
  float b = worleyFbm3(p, 8.0);
  float a = worleyFbm3(p, 16.0);
  float r = remap(pf, 0.0, 1.0, g, 1.0);
  gl_FragColor = vec4(clamp(r, 0.0, 1.0), g, b, a);
}`;

const DETAIL_FRAG = /* glsl */ `
uniform float uZ;
varying vec2 vUv;
${NOISE_GLSL}
void main() {
  vec3 p = vec3(vUv, uZ);
  gl_FragColor = vec4(worleyFbm3(p, 2.0), worleyFbm3(p, 4.0), worleyFbm3(p, 8.0), 1.0);
}`;

const WEATHER_FRAG = /* glsl */ `
varying vec2 vUv;
${NOISE_GLSL}
void main() {
  vec2 uv = vUv;
  float p = 0.0, amp = 1.0, freq = 3.0, norm = 0.0;
  for (int i = 0; i < 6; i++) { p += amp * perlin2(uv * freq, freq); norm += amp; freq *= 2.0; amp *= 0.55; }
  p = p / norm * 0.5 + 0.5;
  float w = worley2(uv, 6.0) * 0.6 + worley2(uv, 13.0) * 0.4;
  float cov = clamp(remap(p, 0.28, 0.78, 0.0, 1.0), 0.0, 1.0) * 0.72 + w * 0.32;
  float type = clamp(perlin2(uv * 2.0 + 0.37, 2.0) * 0.7 + 0.62, 0.0, 1.0);
  float dens = clamp(0.62 + perlin2(uv * 5.0 + 1.7, 5.0) * 0.5, 0.25, 1.0);
  gl_FragColor = vec4(cov, type, dens, 1.0);
}`;

const CLOUD_GLSL = /* glsl */ `
uniform sampler3D uShape;
uniform sampler3D uDetail;
uniform sampler2D uWeather;
uniform float uCoverage;
uniform float uCloudDensity;
uniform vec3 uWind;
uniform vec2 uWindDir;
uniform vec4 uBreak;   // cloud-space segment start (xy) and end (zw) of a thinner corridor in the deck
uniform float uBreakR; // corridor radius (0 = off)
const float CB = ${CLOUD_BOTTOM.toFixed(1)};
const float CT = ${CLOUD_TOP.toFixed(1)};
const float SIGMA_T = 0.042;
float cloudProfile(float hf, float type) {
  float strat = smoothstep(0.0, 0.07, hf) * (1.0 - smoothstep(0.16, 0.42, hf));
  float cumu = smoothstep(0.0, 0.1, hf) * (1.0 - smoothstep(0.38, 0.97, hf));
  return mix(strat, cumu, type);
}
float cloudDensity(vec3 p, float hf, bool detailed) {
  if (hf <= 0.0 || hf >= 1.0) return 0.0;
  vec3 pw = p + uWind;
  pw.xz += uWindDir * (hf * hf * 250.0);
  vec3 wm = textureLod(uWeather, pw.xz * (1.0 / 38000.0), 0.0).rgb;
  float cov = clamp(wm.r * 0.9 + (uCoverage - 0.5) * 1.2 + 0.05, 0.0, 0.92);
  if (uBreakR > 0.0) {
    vec2 ba = uBreak.zw - uBreak.xy;
    float bt = clamp(dot(pw.xz - uBreak.xy, ba) / dot(ba, ba), 0.0, 1.0);
    float bd = length(pw.xz - uBreak.xy - ba * bt) / (uBreakR * (0.55 + 0.6 * bt));
    cov *= mix(0.6, 1.0, smoothstep(0.25, 1.0, bd + (wm.g - 0.5) * 0.5));
  }
  if (cov < 0.01) return 0.0;
  vec4 n = textureLod(uShape, pw * (1.0 / 5600.0), 0.0);
  float fbmLow = n.g * 0.625 + n.b * 0.25 + n.a * 0.125;
  float base = remap(n.r, fbmLow - 1.0, 1.0, 0.0, 1.0);
  base = clamp((base - 0.5) / 0.45, 0.0, 1.0);
  base *= cloudProfile(hf, wm.g);
  float c = clamp(remap(base, 1.0 - cov, 1.0, 0.0, 1.0), 0.0, 1.0) * cov;
  if (detailed && c > 0.0) {
    vec3 d = textureLod(uDetail, pw * (1.0 / 720.0), 0.0).rgb;
    float hfbm = d.r * 0.625 + d.g * 0.25 + d.b * 0.125;
    float md = mix(hfbm, 1.0 - hfbm, clamp(hf * 5.0, 0.0, 1.0));
    c = clamp(remap(c, md * 0.34, 1.0, 0.0, 1.0), 0.0, 1.0);
  }
  return c * uCloudDensity * (0.45 + wm.b * 0.8);
}
`;

const ATMOS_GLSL = /* glsl */ `
#define PI 3.14159265359
const float R_E = 6360e3;
const float R_A = 6420e3;
const vec3 BETA_R = vec3(5.802e-6, 13.558e-6, 33.1e-6);
const float BETA_M = 3.996e-6;
const float BETA_M_EXT = 4.44e-6;
const vec3 BETA_O = vec3(0.65e-6, 1.881e-6, 0.085e-6);
const float H_R = 8000.0;
const float H_M = 1200.0;
uniform float uMieScale;
uniform float uSunIntensity;
uniform vec3 uSunDir;
vec2 raySphere(vec3 ro, vec3 rd, float r) {
  float b = dot(ro, rd);
  float c = dot(ro, ro) - r * r;
  float d = b * b - c;
  if (d < 0.0) return vec2(-1e9, -1e9);
  d = sqrt(d);
  return vec2(-b - d, -b + d);
}
float ozoneDensity(float h) { return max(0.0, 1.0 - abs(h - 25000.0) / 15000.0); }
vec3 extinctionOf(vec3 od) { return BETA_R * od.x + BETA_M_EXT * uMieScale * od.y + BETA_O * od.z; }
vec3 sunOpticalDepth(vec3 p, vec3 sd) {
  vec2 tg = raySphere(p, sd, R_E);
  if (tg.x > 0.0) return vec3(1e9);
  float tMax = raySphere(p, sd, R_A).y;
  float dt = tMax / 8.0;
  vec3 od = vec3(0.0);
  for (int i = 0; i < 8; i++) {
    vec3 q = p + sd * ((float(i) + 0.5) * dt);
    float h = length(q) - R_E;
    od += vec3(exp(-h / H_R), exp(-h / H_M), ozoneDensity(h)) * dt;
  }
  return od;
}
void atmosphere(vec3 ro, vec3 rd, out vec3 inscatter, out vec3 trans) {
  float tMax = raySphere(ro, rd, R_A).y;
  vec2 tg = raySphere(ro, rd, R_E);
  if (tg.x > 0.0) tMax = min(tMax, tg.x);
  float mu = dot(rd, uSunDir);
  float pR = 3.0 / (16.0 * PI) * (1.0 + mu * mu);
  const float g = 0.76;
  float pM = 3.0 / (8.0 * PI) * ((1.0 - g * g) * (1.0 + mu * mu)) / ((2.0 + g * g) * pow(1.0 + g * g - 2.0 * g * mu, 1.5));
  vec3 od = vec3(0.0);
  vec3 sumR = vec3(0.0), sumM = vec3(0.0);
  float tPrev = 0.0;
  const int N = 20;
  for (int i = 0; i < N; i++) {
    float tn = tMax * pow(float(i + 1) / float(N), 2.0);
    float dt = tn - tPrev;
    float t = 0.5 * (tPrev + tn);
    tPrev = tn;
    vec3 p = ro + rd * t;
    float h = length(p) - R_E;
    vec3 d = vec3(exp(-h / H_R), exp(-h / H_M), ozoneDensity(h)) * dt;
    vec3 T = exp(-extinctionOf(od + d * 0.5 + sunOpticalDepth(p, uSunDir)));
    od += d;
    sumR += T * d.x;
    sumM += T * d.y;
  }
  inscatter = uSunIntensity * (sumR * BETA_R * (pR + 0.035) + sumM * BETA_M * uMieScale * pM);
  trans = exp(-extinctionOf(od));
}
`;

const CUBE_FRAG = /* glsl */ `
uniform float uSize;
uniform int uFace;
uniform vec3 uCamPos;
uniform vec3 uSunCloud;
uniform vec3 uAmbTop;
uniform vec3 uAmbBottom;
uniform vec3 uGroundAlbedo;
uniform float uMaxSteps;
uniform float uCloudsOn;
${GLSL_HASH}
${ATMOS_GLSL}
${CLOUD_GLSL}

vec3 cubeDir(vec2 uv) {
  vec2 c = uv * 2.0 - 1.0;
  if (uFace == 0) return normalize(vec3(1.0, -c.y, -c.x));
  if (uFace == 1) return normalize(vec3(-1.0, -c.y, c.x));
  if (uFace == 2) return normalize(vec3(c.x, 1.0, c.y));
  if (uFace == 3) return normalize(vec3(c.x, -1.0, -c.y));
  if (uFace == 4) return normalize(vec3(c.x, -c.y, 1.0));
  return normalize(vec3(-c.x, -c.y, -1.0));
}
float hg(float c, float g) {
  float g2 = g * g;
  return (1.0 - g2) / (4.0 * PI * pow(max(1.0 + g2 - 2.0 * g * c, 1e-4), 1.5));
}
float sunPhaseMS(float od, float mu) {
  // single scattering (dual-lobe HG, strong forward peak -> silver linings) plus a few octaves of
  // attenuated, increasingly isotropic multiple scattering
  float single = mix(hg(mu, 0.82), hg(mu, -0.22), 0.26) * exp(-od);
  float sum = single, a = 0.4, b = 0.55, c = 0.55;
  for (int o = 0; o < 3; o++) {
    float ph = mix(hg(mu, 0.82 * c), hg(mu, -0.22 * c), 0.3);
    sum += b * ph * exp(-od * a);
    a *= 0.4; b *= 0.55; c *= 0.55;
  }
  sum += 0.03 * exp(-od * 0.2);
  return sum;
}
float lightMarch(vec3 p) {
  float od = 0.0, s = 0.0;
  for (int j = 0; j < 6; j++) {
    float ds = 45.0 * pow(1.85, float(j));
    s += ds * 0.5;
    vec3 q = p + uSunDir * s;
    float h = length(q) - R_E;
    float hf = (h - CB) / (CT - CB);
    if (hf >= 1.0) break;
    od += cloudDensity(vec3(q.x + uCamPos.x, h, q.z + uCamPos.z), hf, j < 2) * ds;
    s += ds * 0.5;
  }
  return od * SIGMA_T;
}
vec4 marchClouds(vec3 ro, vec3 rd, float t0, float t1, out float cdist) {
  float len = t1 - t0;
  float steps = clamp(len / 55.0, 24.0, uMaxSteps);
  float dt = len / steps;
  float t = t0 + dt * hash12(gl_FragCoord.xy + vec2(float(uFace) * 61.7, 13.1));
  vec3 L = vec3(0.0);
  float T = 1.0;
  float mu = dot(rd, uSunDir);
  float wsum = 0.0, dsum = 0.0;
  for (int i = 0; i < 192; i++) {
    if (float(i) >= steps || T < 0.008) break;
    vec3 p = ro + rd * t;
    float h = length(p) - R_E;
    float hf = (h - CB) / (CT - CB);
    float d = cloudDensity(vec3(p.x + uCamPos.x, h, p.z + uCamPos.z), hf, true);
    if (d > 0.003) {
      float sigma = d * SIGMA_T;
      float odL = lightMarch(p);
      float powder = 1.0 - 0.6 * exp(-sigma * 120.0);
      vec3 S = uSunCloud * sunPhaseMS(odL, mu) * powder + mix(uAmbBottom, uAmbTop, clamp(hf * 1.3, 0.0, 1.0)) * 0.2;
      float Ti = exp(-sigma * dt);
      float w = T * (1.0 - Ti);
      L += S * w;
      wsum += w;
      dsum += w * t;
      T *= Ti;
    }
    t += dt;
  }
  cdist = wsum > 1e-4 ? dsum / wsum : t0;
  return vec4(L, T);
}

void main() {
  vec3 rd = cubeDir(gl_FragCoord.xy / uSize);
  vec3 ro = vec3(0.0, R_E + max(uCamPos.y, 2.0), 0.0);
  vec3 skyIn, skyT;
  atmosphere(ro, rd, skyIn, skyT);
  vec3 col = skyIn;
  vec2 tg = raySphere(ro, rd, R_E);
  float cloudT = 1.0;
  if (tg.x > 0.0) {
    vec3 pg = ro + rd * tg.x;
    vec3 n = normalize(pg);
    vec3 sunT = exp(-extinctionOf(sunOpticalDepth(pg + n * 20.0, uSunDir)));
    vec3 E = uSunIntensity * sunT * max(dot(n, uSunDir), 0.0) + uAmbTop * 2.0;
    col += skyT * uGroundAlbedo / PI * E;
  } else if (uCloudsOn > 0.5) {
    vec2 tb = raySphere(ro, rd, R_E + CB);
    vec2 tt = raySphere(ro, rd, R_E + CT);
    float t0 = tb.y;
    float t1 = tt.y;
    if (t0 > 0.0 && t0 < 95000.0) {
      float cd;
      vec4 cl = marchClouds(ro, rd, t0, min(t1, t0 + 28000.0), cd);
      float fade = 1.0 - smoothstep(50000.0, 95000.0, t0);
      float T = mix(1.0, cl.a, fade);
      vec3 L = cl.rgb * fade;
      float f = 1.0 - exp(-cd / 21000.0);
      col = col * f + (1.0 - f) * (L + col * T);
      cloudT = T;
    }
  }
  gl_FragColor = vec4(col, cloudT);
}`;

const SHADOW_FRAG = /* glsl */ `
uniform vec2 uCenter;
uniform float uSizeW;
varying vec2 vUv;
${GLSL_HASH}
uniform vec3 uSunDir;
${CLOUD_GLSL}
void main() {
  vec2 xz = uCenter + (vUv - 0.5) * uSizeW;
  vec3 sd = normalize(vec3(uSunDir.x, max(uSunDir.y, 0.08), uSunDir.z));
  float t0 = CB / sd.y, t1 = CT / sd.y;
  float od = 0.0;
  const int N = 12;
  float dt = (t1 - t0) / float(N);
  for (int i = 0; i < N; i++) {
    float t = t0 + (float(i) + 0.5) * dt;
    vec3 p = vec3(xz.x, 0.0, xz.y) + sd * t;
    float hf = (p.y - CB) / (CT - CB);
    od += cloudDensity(p, hf, false) * dt;
  }
  float T = exp(-od * SIGMA_T * 0.3);
  gl_FragColor = vec4(mix(0.2, 1.0, T), 0.0, 0.0, 1.0);
}`;

const DOWNSAMPLE_FRAG = /* glsl */ `
uniform samplerCube uSrc;
uniform int uFace;
uniform float uSize;
uniform float uLod;
vec3 cubeDir(vec2 uv) {
  vec2 c = uv * 2.0 - 1.0;
  if (uFace == 0) return normalize(vec3(1.0, -c.y, -c.x));
  if (uFace == 1) return normalize(vec3(-1.0, -c.y, c.x));
  if (uFace == 2) return normalize(vec3(c.x, 1.0, c.y));
  if (uFace == 3) return normalize(vec3(c.x, -1.0, -c.y));
  if (uFace == 4) return normalize(vec3(c.x, -c.y, 1.0));
  return normalize(vec3(-c.x, -c.y, -1.0));
}
void main() {
  vec3 d = cubeDir(gl_FragCoord.xy / uSize);
  gl_FragColor = vec4(textureLod(uSrc, d, uLod).rgb, 1.0);
}`;

const BG_VERT = /* glsl */ `
uniform mat4 uInvProj;
uniform mat4 uCamWorld;
varying vec3 vDir;
void main() {
  vec4 v = uInvProj * vec4(position.xy, 0.5, 1.0);
  v /= v.w;
  vDir = (uCamWorld * vec4(v.xyz, 0.0)).xyz;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

const BG_FRAG = /* glsl */ `
uniform samplerCube uSkyCube;
uniform vec3 uSunDir;
uniform vec3 uSunDisc;
uniform float uSunRadius;
uniform vec3 uMoonDir;
uniform vec3 uMoonDisc;
uniform float uStars;
uniform float uTime;
uniform float uPixelAngle;
varying vec3 vDir;
${GLSL_HASH}
void main() {
  vec3 d = normalize(vDir);
  vec4 sky = texture(uSkyCube, d);
  vec3 col = sky.rgb;
  float horizonFade = smoothstep(-0.004, 0.006, d.y);
  // sun disc with limb darkening
  float ang = acos(clamp(dot(d, uSunDir), -1.0, 1.0));
  if (ang < uSunRadius * 1.6) {
    float r = ang / uSunRadius;
    float edge = 1.0 - smoothstep(1.0 - uPixelAngle / uSunRadius, 1.0 + uPixelAngle / uSunRadius, r);
    float mu = sqrt(max(0.0, 1.0 - min(r, 1.0) * min(r, 1.0)));
    float limb = 1.0 - 0.6 * (1.0 - mu) - 0.2 * (1.0 - mu) * (1.0 - mu);
    col += uSunDisc * limb * edge * sky.a * horizonFade;
  }
  // moon
  float angM = acos(clamp(dot(d, uMoonDir), -1.0, 1.0));
  if (angM < 0.012) {
    float edgeM = 1.0 - smoothstep(0.0085, 0.0085 + uPixelAngle * 1.5, angM);
    float tex = 0.85 + 0.15 * vnoise(d.xz * 900.0) - 0.1 * vnoise(d.xy * 400.0);
    col += uMoonDisc * edgeM * tex * sky.a * horizonFade;
  }
  // stars
  if (uStars > 0.001 && d.y > 0.0) {
    vec3 q = d * 420.0;
    vec3 id = floor(q);
    float h = hash13(id);
    if (h > 0.985) {
      vec3 c = id + 0.5 + (hash33(id) - 0.5) * 0.6;
      float dd = length(q - c);
      float s = exp(-dd * dd * 18.0) * pow((h - 0.985) / 0.015, 3.0);
      float tw = 0.75 + 0.25 * sin(uTime * (2.0 + h * 9.0) + h * 100.0);
      col += vec3(1.0, 0.95, 0.88) * s * tw * uStars * sky.a * smoothstep(0.0, 0.15, d.y);
    }
  }
  gl_FragColor = vec4(col, 1.0);
}`;

function make3DTarget(size) {
  const rt = new THREE.WebGL3DRenderTarget(size, size, size, {
    format: THREE.RGBAFormat,
    type: THREE.UnsignedByteType,
    depthBuffer: false,
  });
  const t = rt.texture;
  t.wrapS = t.wrapT = t.wrapR = THREE.RepeatWrapping;
  t.minFilter = THREE.LinearFilter;
  t.magFilter = THREE.LinearFilter;
  t.generateMipmaps = false;
  return rt;
}

function makeCube(size, renderer, mips = true) {
  const rt = new THREE.WebGLCubeRenderTarget(size, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    colorSpace: THREE.LinearSRGBColorSpace,
    generateMipmaps: mips,
    minFilter: mips ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    depthBuffer: false,
  });
  // allocate immutable storage with the full mip chain, then take over mip generation manually
  renderer.initRenderTarget(rt);
  rt.texture.generateMipmaps = false;
  return rt;
}

export class Sky {
  constructor(renderer, quality) {
    this.renderer = renderer;
    this.quality = quality;
    this.cubeSize = quality.skyCubeSize;
    this.strips = quality.skyStrips;
    this.params = {
      timeOfDay: 17.42,
      coverage: 0.6,
      density: 1.85,
      mieScale: 0.95,
      windSpeed: 7.0,
      windAngle: -0.9,
      declination: 9.5,
      clouds: true,
    };
    // initial cloud field offset: puts a broken cumulus field around the low sun as seen from spawn
    this.wind = new THREE.Vector3(5640, 0, 10050);
    this.time = 0;
    this.sunDir = new THREE.Vector3(0, 1, 0);
    this.lightDir = new THREE.Vector3(0, 1, 0); // sun, or moon at night
    this.moonDir = new THREE.Vector3(0, -1, 0);
    this.sunIlluminance = new THREE.Color(1, 1, 1); // irradiance of the dominant light at ground level
    this.ambientColor = new THREE.Color();
    this.nightFactor = 0;
    this._lastAtmosKey = '';
    this.cycleCount = 0;
    this.cycleIndex = 0;
    this.pmremEvery = 2;
    this.onCycle = null;

    this.pass = new FullscreenPass(makePassMaterial('void main(){}'));

    this._makeNoise();
    this._makeWeather();

    const cloudUniforms = {
      uShape: { value: this.shapeRT.texture },
      uDetail: { value: this.detailRT.texture },
      uWeather: { value: this.weatherRT.texture },
      uCoverage: { value: this.params.coverage },
      uCloudDensity: { value: this.params.density },
      uWind: { value: this.wind },
      uWindDir: { value: new THREE.Vector2(1, 0) },
      uBreak: { value: new THREE.Vector4(0, 0, 0, 0) },
      uBreakR: { value: 0 },
    };
    this.cloudUniforms = cloudUniforms;

    this.cubes = [makeCube(this.cubeSize, renderer), makeCube(this.cubeSize, renderer)];
    this.front = 0;
    this.cubeMat = makePassMaterial(CUBE_FRAG, {
      ...cloudUniforms,
      uSize: { value: this.cubeSize },
      uFace: { value: 0 },
      uCamPos: { value: new THREE.Vector3() },
      uSunCloud: { value: new THREE.Color() },
      uAmbTop: { value: new THREE.Color() },
      uAmbBottom: { value: new THREE.Color() },
      uGroundAlbedo: { value: new THREE.Color(0.05, 0.075, 0.085) },
      uMaxSteps: { value: quality.cloudSteps },
      uCloudsOn: { value: 1 },
      uMieScale: { value: this.params.mieScale },
      uSunIntensity: { value: SUN_INTENSITY },
      uSunDir: { value: this.lightDir },
    });
    this.camPosAtCycle = new THREE.Vector3();

    // cloud shadow map (top-down transmittance toward the sun)
    this.shadowSize = 14000;
    this.shadowRT = new THREE.WebGLRenderTarget(quality.cloudShadowRes, quality.cloudShadowRes, {
      type: THREE.HalfFloatType,
      format: THREE.RGBAFormat,
      depthBuffer: false,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    this.shadowMat = makePassMaterial(SHADOW_FRAG, {
      ...cloudUniforms,
      uCenter: { value: new THREE.Vector2() },
      uSizeW: { value: this.shadowSize },
      uSunDir: { value: this.lightDir },
    });

    // small cube used as PMREM source (cheaper IBL updates)
    this.envSrcSize = 128;
    this.envSrc = makeCube(this.envSrcSize, renderer, false);
    this.downMat = makePassMaterial(DOWNSAMPLE_FRAG, {
      uSrc: { value: null },
      uFace: { value: 0 },
      uSize: { value: this.envSrcSize },
      uLod: { value: Math.log2(this.cubeSize / this.envSrcSize) },
    });
    this.pmrem = new THREE.PMREMGenerator(renderer);
    this.envRT = null;

    // shared uniforms consumed by every lit material (fog / aerial perspective, cloud shadows...)
    this.envUniforms = {
      uSkyCube: { value: this.cubes[0].texture },
      uFogDensity: { value: 1 / 24000 },
      uFogFalloff: { value: 1 / 1100 },
      uSkyLod: { value: Math.log2(this.cubeSize) - 4.0 },
      uCloudShadow: { value: this.shadowRT.texture },
      uCloudShadowRect: { value: new THREE.Vector4() },
      uTime: { value: 0 },
      uSunDirection: { value: this.lightDir },
      uSunColor: { value: this.sunIlluminance },
      uWaterLevel: { value: 0 },
      uFogTint: { value: new THREE.Color(0.8, 0.86, 0.96) },
    };

    // background (drawn first in the opaque pass)
    this.bgMat = new THREE.ShaderMaterial({
      vertexShader: BG_VERT,
      fragmentShader: BG_FRAG,
      uniforms: {
        uSkyCube: this.envUniforms.uSkyCube,
        uSunDir: { value: this.sunDir },
        uSunDisc: { value: new THREE.Color() },
        uSunRadius: { value: 0.0058 },
        uMoonDir: { value: this.moonDir },
        uMoonDisc: { value: new THREE.Color() },
        uStars: { value: 0 },
        uTime: this.envUniforms.uTime,
        uPixelAngle: { value: 0.001 },
        uInvProj: { value: new THREE.Matrix4() },
        uCamWorld: { value: new THREE.Matrix4() },
      },
      depthTest: false,
      depthWrite: false,
      toneMapped: false,
    });
    const bgGeo = new THREE.BufferGeometry();
    bgGeo.setAttribute('position', new THREE.Float32BufferAttribute([-1, -1, 0, 3, -1, 0, -1, 3, 0], 3));
    this.background = new THREE.Mesh(bgGeo, this.bgMat);
    this.background.frustumCulled = false;
    this.background.renderOrder = -10000;

    this.updateSun(true);
    // a break in the deck where the low sun shines through as seen from the spawn point
    {
      const d = this.sunDir;
      const h = Math.hypot(d.x, d.z) || 1;
      const elev = Math.max(0.05, Math.asin(Math.min(1, d.y)));
      const far = Math.min(19000, (CLOUD_BOTTOM + 1200) / Math.tan(elev)), near = 6500;
      const ux = d.x / h, uz = d.z / h;
      cloudUniforms.uBreak.value.set(ux * near + this.wind.x, uz * near + this.wind.z, ux * far + this.wind.x, uz * far + this.wind.z);
      cloudUniforms.uBreakR.value = 2500;
    }
  }

  _makeNoise() {
    const r = this.renderer;
    const q = this.quality;
    this.shapeRT = make3DTarget(q.cloudShapeRes);
    this.detailRT = make3DTarget(32);
    const shapeMat = makePassMaterial(SHAPE_FRAG, { uZ: { value: 0 } });
    const detailMat = makePassMaterial(DETAIL_FRAG, { uZ: { value: 0 } });
    this.pass.material = shapeMat;
    for (let z = 0; z < q.cloudShapeRes; z++) {
      shapeMat.uniforms.uZ.value = (z + 0.5) / q.cloudShapeRes;
      this.pass.render(r, this.shapeRT, z);
    }
    this.pass.material = detailMat;
    for (let z = 0; z < 32; z++) {
      detailMat.uniforms.uZ.value = (z + 0.5) / 32;
      this.pass.render(r, this.detailRT, z);
    }
    shapeMat.dispose();
    detailMat.dispose();
    r.setRenderTarget(null);
  }

  _makeWeather() {
    this.weatherRT = new THREE.WebGLRenderTarget(512, 512, {
      type: THREE.UnsignedByteType,
      depthBuffer: false,
      wrapS: THREE.RepeatWrapping,
      wrapT: THREE.RepeatWrapping,
      minFilter: THREE.LinearFilter,
      magFilter: THREE.LinearFilter,
    });
    const m = makePassMaterial(WEATHER_FRAG, {});
    this.pass.material = m;
    this.pass.render(this.renderer, this.weatherRT);
    m.dispose();
    this.renderer.setRenderTarget(null);
  }

  get skyTexture() { return this.cubes[this.front].texture; }

  // --- sun / atmosphere --------------------------------------------------------------------------
  updateSun(force = false) {
    const p = this.params;
    const s = ATM.sunDirection(p.timeOfDay, 18.2, p.declination);
    this.sunDir.set(s[0], s[1], s[2]);
    const m = ATM.moonDirection(p.timeOfDay);
    this.moonDir.set(m[0], m[1], m[2]);

    // night: switch the dominant light to the moon once the sun is well below the horizon
    const sunUp = THREE.MathUtils.smoothstep(this.sunDir.y, -0.11, 0.0);
    this.nightFactor = 1 - THREE.MathUtils.smoothstep(this.sunDir.y, -0.16, -0.04);
    const useMoon = this.sunDir.y < -0.1;
    const L = useMoon ? this.moonDir : this.sunDir;
    this.lightDir.copy(L);
    if (this.lightDir.y < 0.015) this.lightDir.y = 0.015;
    this.lightDir.normalize();
    const lightIntensity = useMoon ? SUN_INTENSITY * 0.0035 : SUN_INTENSITY * Math.max(sunUp, 0.02);
    this.lightIntensity = lightIntensity;

    const key = `${this.lightDir.x.toFixed(4)},${this.lightDir.y.toFixed(4)},${p.mieScale},${p.coverage},${lightIntensity.toFixed(4)}`;
    if (!force && key === this._lastAtmosKey) return;
    this._lastAtmosKey = key;

    const ld = [this.lightDir.x, this.lightDir.y, this.lightDir.z];
    const Tg = ATM.transmittance(2, ld, p.mieScale);
    const Tc = ATM.transmittance(2800, ld, p.mieScale);
    const tint = useMoon ? [0.75, 0.85, 1.1] : [1, 1, 1];
    this.sunIlluminance.setRGB(Tg[0] * lightIntensity * tint[0], Tg[1] * lightIntensity * tint[1], Tg[2] * lightIntensity * tint[2]);
    this.cubeMat.uniforms.uSunCloud.value.setRGB(Tc[0] * lightIntensity * tint[0], Tc[1] * lightIntensity * tint[1], Tc[2] * lightIntensity * tint[2]);

    // ambient sky radiance (average over a few upper hemisphere directions)
    const dirs = [[0, 1, 0], [0.7, 0.7, 0], [-0.7, 0.7, 0], [0, 0.7, 0.7], [0, 0.7, -0.7], [0.94, 0.33, 0], [-0.94, 0.33, 0], [0, 0.33, 0.94], [0, 0.33, -0.94]];
    const acc = [0, 0, 0];
    for (const d of dirs) {
      const l = Math.hypot(d[0], d[1], d[2]);
      const r = ATM.skyRadiance(2, [d[0] / l, d[1] / l, d[2] / l], ld, p.mieScale, lightIntensity, 12);
      acc[0] += r[0]; acc[1] += r[1]; acc[2] += r[2];
    }
    for (let i = 0; i < 3; i++) acc[i] /= dirs.length;
    // clouds dim and whiten the ambient light
    const cov = p.clouds ? p.coverage : 0;
    const avg = (acc[0] + acc[1] + acc[2]) / 3;
    const k = THREE.MathUtils.clamp(cov * 1.1, 0, 1);
    this.ambientColor.setRGB(
      THREE.MathUtils.lerp(acc[0], avg * 1.05, k * 0.6),
      THREE.MathUtils.lerp(acc[1], avg * 1.02, k * 0.6),
      THREE.MathUtils.lerp(acc[2], avg * 0.95, k * 0.6)
    );
    const amb = this.ambientColor;
    this.cubeMat.uniforms.uAmbTop.value.setRGB(amb.r * 0.7, amb.g * 0.88, amb.b * 1.15);
    const gb = 0.1 * Math.max(this.lightDir.y, 0) / Math.PI;
    this.cubeMat.uniforms.uAmbBottom.value.setRGB(
      amb.r * 0.24 + this.sunIlluminance.r * gb * 0.5,
      amb.g * 0.3 + this.sunIlluminance.g * gb * 0.5,
      amb.b * 0.4 + this.sunIlluminance.b * gb * 0.5
    );

    // sun and moon discs (radiance clamped to stay within half-float range)
    const solid = Math.PI * 0.0058 * 0.0058;
    const sd = (useMoon ? 0 : 1) * Math.min(1, sunUp * 1.5);
    const sunT = ATM.transmittance(2, [this.sunDir.x, Math.max(this.sunDir.y, 0.0), this.sunDir.z], p.mieScale);
    const sunRad = (SUN_INTENSITY / solid) * 0.35;
    const clampMax = 38000;
    const sR = Math.min(sunT[0] * sunRad, clampMax), sG = Math.min(sunT[1] * sunRad, clampMax), sB = Math.min(sunT[2] * sunRad, clampMax);
    this.bgMat.uniforms.uSunDisc.value.setRGB(sR * sd, sG * sd, sB * sd);
    const moonVis = THREE.MathUtils.smoothstep(this.moonDir.y, -0.02, 0.05) * this.nightFactor;
    this.bgMat.uniforms.uMoonDisc.value.setRGB(1.6 * moonVis, 1.65 * moonVis, 1.75 * moonVis);
    this.bgMat.uniforms.uStars.value = this.nightFactor * 2.5;
  }

  // --- per-frame update -------------------------------------------------------------------------
  applyParams() {
    const p = this.params;
    const wa = p.windAngle;
    this.cloudUniforms.uWindDir.value.set(Math.cos(wa), Math.sin(wa));
    this.cloudUniforms.uCoverage.value = p.coverage;
    this.cloudUniforms.uCloudDensity.value = p.density;
    this.cubeMat.uniforms.uCloudsOn.value = p.clouds ? 1 : 0;
    this.cubeMat.uniforms.uMieScale.value = p.mieScale;
    this.updateSun();
  }

  update(dt, camera, frame) {
    const p = this.params;
    this.time += dt;
    this.envUniforms.uTime.value = this.time;
    const wa = p.windAngle;
    this.wind.x += Math.cos(wa) * p.windSpeed * dt;
    this.wind.z += Math.sin(wa) * p.windSpeed * dt;
    this.applyParams();

    // background matrices
    const u = this.bgMat.uniforms;
    u.uInvProj.value.copy(camera.projectionMatrixInverse);
    u.uCamWorld.value.copy(camera.matrixWorld);
    const h = this.renderer.getDrawingBufferSize(_v2).y || 1080;
    u.uPixelAngle.value = (camera.fov * Math.PI / 180) / h;

    this.renderStrip(camera);
  }

  renderStrip(camera, count = 1) {
    const r = this.renderer;
    const back = this.cubes[1 - this.front];
    const stripH = this.cubeSize / this.strips;
    for (let k = 0; k < count; k++) {
      if (this.cycleIndex === 0) {
        this.camPosAtCycle.copy(camera.position);
        this.cubeMat.uniforms.uCamPos.value.copy(camera.position);
        this.cubeMat.uniforms.uCamPos.value.add(this.worldOffset || _zero);
      }
      const face = Math.floor(this.cycleIndex / this.strips);
      const strip = this.cycleIndex % this.strips;
      this.cubeMat.uniforms.uFace.value = face;
      this.pass.material = this.cubeMat;
      back.scissor.set(0, strip * stripH, this.cubeSize, stripH);
      back.scissorTest = true;
      this.pass.render(r, back, face);
      back.scissorTest = false;
      this.cycleIndex++;
      if (this.cycleIndex >= 6 * this.strips) {
        this.cycleIndex = 0;
        this._finishCycle(camera);
      }
    }
    r.setRenderTarget(null);
  }

  renderFull(camera) {
    this.applyParams();
    this.cycleIndex = 0;
    this.renderStrip(camera, 6 * this.strips);
  }

  _finishCycle(camera) {
    const r = this.renderer;
    const back = this.cubes[1 - this.front];
    // generate mips for the freshly baked cube (render a no-op into it with mip generation enabled)
    back.texture.generateMipmaps = true;
    const ac = r.autoClear;
    r.autoClear = false;
    r.setRenderTarget(back, 0);
    r.render(_mipScene, _mipCam); // empty scene -> triggers updateRenderTargetMipmap
    r.autoClear = ac;
    back.texture.generateMipmaps = false;
    this.front = 1 - this.front;
    this.envUniforms.uSkyCube.value = this.cubes[this.front].texture;
    this.cycleCount++;

    // cloud shadows
    const cx = camera.position.x + (this.worldOffset ? this.worldOffset.x : 0);
    const cz = camera.position.z + (this.worldOffset ? this.worldOffset.z : 0);
    const snap = this.shadowSize / this.quality.cloudShadowRes * 4;
    const scx = Math.round(cx / snap) * snap, scz = Math.round(cz / snap) * snap;
    this.shadowMat.uniforms.uCenter.value.set(scx, scz);
    this.pass.material = this.shadowMat;
    this.pass.render(r, this.shadowRT);
    const ox = this.worldOffset ? this.worldOffset.x : 0, oz = this.worldOffset ? this.worldOffset.z : 0;
    this.envUniforms.uCloudShadowRect.value.set(scx - this.shadowSize / 2 - ox, scz - this.shadowSize / 2 - oz, 1 / this.shadowSize, 1 / this.shadowSize);

    if (this.cycleCount % this.pmremEvery === 1 || this.envRT === null) this.updateEnvironment();
    r.setRenderTarget(null);
    if (this.onCycle) this.onCycle();
  }

  updateEnvironment() {
    const r = this.renderer;
    this.downMat.uniforms.uSrc.value = this.cubes[this.front].texture;
    this.pass.material = this.downMat;
    for (let f = 0; f < 6; f++) {
      this.downMat.uniforms.uFace.value = f;
      this.pass.render(r, this.envSrc, f);
    }
    this.envRT = this.pmrem.fromCubemap(this.envSrc.texture, this.envRT);
    r.setRenderTarget(null);
  }

  get environment() { return this.envRT ? this.envRT.texture : null; }
}

const _v2 = new THREE.Vector2();
const _zero = new THREE.Vector3();
const _mipScene = new THREE.Scene();
const _mipCam = new THREE.Camera();
