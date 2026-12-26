// HDR render pipeline:
//   1. opaque scene (MSAA, reversed-Z float depth)            -> rtScene (+ depth texture)
//   2. screen space ambient occlusion (half resolution)        -> rtAO
//   3. composite opaque * AO into rtMain, then render the water surface on top
//      (the water samples rtScene colour/depth for refraction, absorption and shore foam)
//   4. auto exposure (log-average luminance, temporal adaptation, all on the GPU)
//   5. bloom (13-tap downsample chain + tent upsample) and sun shafts
//   6. final grade: exposure, AgX tone mapping, colour grading, vignette, grain -> canvas
import * as THREE from 'three';
import { FullscreenPass, makePassMaterial } from './fullscreen.js';
import { GLSL_HASH } from './glslCommon.js';

const DEPTH_GLSL = /* glsl */ `
uniform sampler2D uDepth;
uniform mat4 uInvProj;
uniform float uReversed;
vec3 viewPosFromDepth(vec2 uv, float d) {
  float z = uReversed > 0.5 ? d : d * 2.0 - 1.0;
  vec4 v = uInvProj * vec4(uv * 2.0 - 1.0, z, 1.0);
  return v.xyz / v.w;
}
bool isSky(float d) { return uReversed > 0.5 ? d <= 0.0 : d >= 1.0; }
`;

const AO_FRAG = /* glsl */ `
varying vec2 vUv;
uniform vec2 uTexel;
uniform float uRadius;
uniform float uIntensity;
uniform float uProjScale;
${DEPTH_GLSL}
${GLSL_HASH}
void main() {
  float d = texture(uDepth, vUv).r;
  if (isSky(d)) { gl_FragColor = vec4(1.0); return; }
  vec3 P = viewPosFromDepth(vUv, d);
  // normal from the smaller neighbouring depth difference (avoids silhouettes)
  vec3 Pr = viewPosFromDepth(vUv + vec2(uTexel.x, 0.0), texture(uDepth, vUv + vec2(uTexel.x, 0.0)).r);
  vec3 Pl = viewPosFromDepth(vUv - vec2(uTexel.x, 0.0), texture(uDepth, vUv - vec2(uTexel.x, 0.0)).r);
  vec3 Pu = viewPosFromDepth(vUv + vec2(0.0, uTexel.y), texture(uDepth, vUv + vec2(0.0, uTexel.y)).r);
  vec3 Pd = viewPosFromDepth(vUv - vec2(0.0, uTexel.y), texture(uDepth, vUv - vec2(0.0, uTexel.y)).r);
  vec3 dx = abs(Pr.z - P.z) < abs(P.z - Pl.z) ? Pr - P : P - Pl;
  vec3 dy = abs(Pu.z - P.z) < abs(P.z - Pd.z) ? Pu - P : P - Pd;
  vec3 N = normalize(cross(dx, dy));
  float dist = -P.z;
  float rad = uRadius * (1.0 + dist * 0.02);
  float screenR = rad * uProjScale / dist;
  if (screenR < 1.5 * uTexel.y) { gl_FragColor = vec4(1.0); return; }
  float ang = hash12(gl_FragCoord.xy) * 6.2831853;
  float occ = 0.0;
  const int S = 12;
  for (int i = 0; i < S; i++) {
    float fi = (float(i) + 0.5) / float(S);
    float a = ang + float(i) * 2.399963;
    vec2 off = vec2(cos(a), sin(a)) * screenR * sqrt(fi);
    vec2 suv = vUv + off * vec2(uTexel.y / uTexel.x, 1.0);
    float sd = texture(uDepth, suv).r;
    vec3 S3 = viewPosFromDepth(suv, sd);
    vec3 v = S3 - P;
    float vv = dot(v, v);
    float vn = dot(v, N);
    float rangeK = 1.0 - smoothstep(rad * 0.6, rad * 1.6, sqrt(vv));
    occ += max(0.0, vn - 0.02 * dist) / (vv + 0.02) * rangeK;
  }
  float ao = max(0.0, 1.0 - 2.0 * uIntensity * occ / float(S));
  gl_FragColor = vec4(ao, 0.0, 0.0, 1.0);
}`;

const AO_BLUR_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uAO;
uniform vec2 uDir;
${DEPTH_GLSL}
void main() {
  float d0 = texture(uDepth, vUv).r;
  float z0 = viewPosFromDepth(vUv, d0).z;
  float sum = 0.0, wsum = 0.0;
  for (int i = -3; i <= 3; i++) {
    vec2 uv = vUv + uDir * float(i);
    float z = viewPosFromDepth(uv, texture(uDepth, uv).r).z;
    float w = exp(-abs(z - z0) / (abs(z0) * 0.03 + 0.05)) * (1.0 - abs(float(i)) / 4.5);
    sum += texture(uAO, uv).r * w;
    wsum += w;
  }
  gl_FragColor = vec4(sum / max(wsum, 1e-4), 0.0, 0.0, 1.0);
}`;

const COMPOSITE_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uAO;
uniform sampler2D uDepthC;
uniform float uAOOn;
void main() {
  vec3 c = texture(uScene, vUv).rgb;
  float ao = uAOOn > 0.5 ? texture(uAO, vUv).r : 1.0;
  gl_FragColor = vec4(c * (0.25 + 0.75 * ao), 1.0);
  // carry the opaque depth over, so the water and the effects pass are depth tested against it
  gl_FragDepth = texture(uDepthC, vUv).r;
}`;

// Bokeh depth of field (photo mode): scatter-as-gather over a golden-angle spiral, physically based
// circle of confusion from the focal length, f-number and focus distance.
const DOF_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uColor;
uniform sampler2D uDepthD;
uniform mat4 uInvProj;
uniform float uReversed;
uniform float uFocus;      // metres, <= 0: autofocus on the centre of the frame
uniform float uCocScale;   // pixels of blur diameter per dioptre of defocus
uniform float uMaxBlur;    // max blur radius (pixels)
uniform vec2 uTexel;
float linZ(vec2 uv) {
  float d = texture(uDepthD, uv).r;
  if (uReversed > 0.5 ? d <= 0.0 : d >= 1.0) return 1e5;
  float z = uReversed > 0.5 ? d : d * 2.0 - 1.0;
  vec4 v = uInvProj * vec4(uv * 2.0 - 1.0, z, 1.0);
  return max(-v.z / v.w, 0.01);
}
float cocR(float z, float focus) { return clamp(0.5 * uCocScale * abs(1.0 / focus - 1.0 / z), 0.0, uMaxBlur); }
void main() {
  float focus = uFocus;
  if (focus <= 0.0) {
    focus = 0.0;
    for (int i = 0; i < 5; i++) {
      vec2 o = vec2(float(i == 1) - float(i == 2), float(i == 3) - float(i == 4)) * 0.012;
      focus += min(linZ(vec2(0.5) + o), 5000.0);
    }
    focus /= 5.0;
  }
  float cz = linZ(vUv);
  float centerSize = cocR(cz, focus);
  vec3 color = min(texture(uColor, vUv).rgb, vec3(3000.0));
  float tot = 1.0;
  const float RAD_SCALE = 0.6;
  float radius = RAD_SCALE;
  float ang = 0.0;
  for (int i = 0; i < 320; i++) {
    if (radius >= uMaxBlur) break;
    vec2 tc = vUv + vec2(cos(ang), sin(ang)) * uTexel * radius;
    vec3 sc = min(texture(uColor, tc).rgb, vec3(3000.0));
    float sz = linZ(tc);
    float ss = cocR(sz, focus);
    if (sz > cz) ss = clamp(ss, 0.0, centerSize * 2.0);
    float m = smoothstep(radius - 0.5, radius + 0.5, ss);
    color += mix(color / tot, sc, m);
    tot += 1.0;
    radius += RAD_SCALE / radius;
    ang += 2.39996323;
  }
  gl_FragColor = vec4(color / tot, 1.0);
}`;

const LUM_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uSrc;
void main() {
  vec3 c = texture(uSrc, vUv).rgb;
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  // centre weighted metering
  vec2 q = vUv - 0.5;
  float w = 1.0 - dot(q, q) * 1.2;
  gl_FragColor = vec4(log2(max(l, 1e-4)) * w, w, 0.0, 1.0);
}`;

const EXPOSURE_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uLum;
uniform sampler2D uPrev;
uniform float uLumLod;
uniform float uDt;
uniform float uKey;
uniform float uMin;
uniform float uMax;
uniform float uReset;
uniform samplerCube uSkyCubeE;
uniform vec3 uSunDirE;
uniform float uIntoSun;
void main() {
  vec2 s = textureLod(uLum, vec2(0.5), uLumLod).rg;
  float avgLog = s.x / max(s.y, 1e-4);
  float target = clamp(uKey / exp2(avgLog), uMin, uMax);
  if (uIntoSun > 0.001) {
    // expose for the bright sky around the sun (like a photographer shooting into the light)
    float ls = dot(textureLod(uSkyCubeE, uSunDirE, 3.0).rgb, vec3(0.2126, 0.7152, 0.0722));
    float hl = 1.5 / max(ls, 1e-3);
    target = mix(target, clamp(min(target, hl), uMin, uMax), uIntoSun);
  }
  float prev = texture(uPrev, vec2(0.5)).r;
  float e = uReset > 0.5 ? target : prev + (target - prev) * (1.0 - exp(-uDt * 1.6));
  gl_FragColor = vec4(e, 0.0, 0.0, 1.0);
}`;

const DOWN_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uFirst;
vec3 s(vec2 o) { return texture(uSrc, vUv + o * uTexel).rgb; }
float lumaW(vec3 c) { return 1.0 / (1.0 + dot(c, vec3(0.2126, 0.7152, 0.0722)) * 0.04); }
void main() {
  vec3 a = s(vec2(-2, 2)), b = s(vec2(0, 2)), c = s(vec2(2, 2));
  vec3 d = s(vec2(-2, 0)), e = s(vec2(0, 0)), f = s(vec2(2, 0));
  vec3 g = s(vec2(-2, -2)), h = s(vec2(0, -2)), i = s(vec2(2, -2));
  vec3 j = s(vec2(-1, 1)), k = s(vec2(1, 1)), l = s(vec2(-1, -1)), m = s(vec2(1, -1));
  vec3 col;
  if (uFirst > 0.5) {
    // Karis average on the first level to suppress fireflies (sun glints)
    vec3 g0 = (a + b + d + e) * 0.25, g1 = (b + c + e + f) * 0.25, g2 = (d + e + g + h) * 0.25, g3 = (e + f + h + i) * 0.25, g4 = (j + k + l + m) * 0.25;
    float w0 = lumaW(g0), w1 = lumaW(g1), w2 = lumaW(g2), w3 = lumaW(g3), w4 = lumaW(g4);
    col = (g0 * w0 * 0.125 + g1 * w1 * 0.125 + g2 * w2 * 0.125 + g3 * w3 * 0.125 + g4 * w4 * 0.5) /
          (w0 * 0.125 + w1 * 0.125 + w2 * 0.125 + w3 * 0.125 + w4 * 0.5);
    col = min(col, vec3(4000.0));
  } else {
    col = e * 0.125 + (a + c + g + i) * 0.03125 + (b + d + f + h) * 0.0625 + (j + k + l + m) * 0.125;
  }
  gl_FragColor = vec4(col, 1.0);
}`;

const UP_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uSrc;
uniform vec2 uTexel;
uniform float uWeight;
void main() {
  vec3 c = texture(uSrc, vUv + vec2(-1, 1) * uTexel).rgb + texture(uSrc, vUv + vec2(0, 1) * uTexel).rgb * 2.0 + texture(uSrc, vUv + vec2(1, 1) * uTexel).rgb
         + texture(uSrc, vUv + vec2(-1, 0) * uTexel).rgb * 2.0 + texture(uSrc, vUv).rgb * 4.0 + texture(uSrc, vUv + vec2(1, 0) * uTexel).rgb * 2.0
         + texture(uSrc, vUv + vec2(-1, -1) * uTexel).rgb + texture(uSrc, vUv + vec2(0, -1) * uTexel).rgb * 2.0 + texture(uSrc, vUv + vec2(1, -1) * uTexel).rgb;
  gl_FragColor = vec4(c / 16.0 * uWeight, 1.0);
}`;

const SHAFT_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uSrc;
uniform sampler2D uDepth;
uniform float uReversed;
uniform vec2 uSunUV;
uniform float uThreshold;
void main() {
  // radial blur of the bright, un-occluded sky toward the sun position
  vec2 delta = (uSunUV - vUv);
  const int N = 48;
  vec2 stepUV = delta / float(N) * 0.9;
  vec2 uv = vUv;
  vec3 acc = vec3(0.0);
  float decay = 1.0;
  for (int i = 0; i < N; i++) {
    float d = texture(uDepth, uv).r;
    bool sky = uReversed > 0.5 ? d <= 0.0 : d >= 1.0;
    vec3 c = sky ? max(texture(uSrc, uv).rgb - uThreshold, 0.0) : vec3(0.0);
    acc += c * decay;
    decay *= 0.965;
    uv += stepUV;
  }
  gl_FragColor = vec4(acc / float(N), 1.0);
}`;

const FINAL_FRAG = /* glsl */ `
varying vec2 vUv;
uniform sampler2D uScene;
uniform sampler2D uBloom;
uniform sampler2D uShafts;
uniform sampler2D uExposure;
uniform float uBloomStrength;
uniform float uShaftStrength;
uniform vec3 uShaftColor;
uniform float uExposureBias;
uniform float uSaturation;
uniform float uContrast;
uniform float uVignette;
uniform vec3 uWhiteBalance;
uniform float uTime;
uniform vec2 uResolution;
uniform float uGrain;
uniform float uUnderwater;
uniform vec2 uSunUV;
uniform float uSunVis;
uniform vec3 uSunGlare;
uniform vec3 uSunDirW;
uniform samplerCube uSkyCubeF;
uniform sampler2D uDepthF;
uniform float uReversedF;
uniform float uAspect;
uniform float uLocalTM;
uniform float uSharpen;
uniform float uMono;
uniform float uFade;
uniform vec3 uTint;
#include <common>
const mat3 LINEAR_REC2020_TO_LINEAR_SRGB = mat3(
  vec3(1.6605, -0.1246, -0.0182), vec3(-0.5876, 1.1329, -0.1006), vec3(-0.0728, -0.0083, 1.1187));
const mat3 LINEAR_SRGB_TO_LINEAR_REC2020 = mat3(
  vec3(0.6274, 0.0691, 0.0164), vec3(0.3293, 0.9195, 0.0880), vec3(0.0433, 0.0113, 0.8956));
vec3 agxContrast(vec3 x) {
  vec3 x2 = x * x;
  vec3 x4 = x2 * x2;
  return + 15.5 * x4 * x2 - 40.14 * x4 * x + 31.96 * x4 - 6.868 * x2 * x + 0.4298 * x2 + 0.1191 * x - 0.00232;
}
vec3 agx(vec3 color) {
  const mat3 AgXInsetMatrix = mat3(
    vec3(0.856627153315983, 0.137318972929847, 0.11189821299995),
    vec3(0.0951212405381588, 0.761241990602591, 0.0767994186031903),
    vec3(0.0482516061458583, 0.101439036467562, 0.811302368396859));
  const mat3 AgXOutsetMatrix = mat3(
    vec3(1.1271005818144368, -0.1413297634984383, -0.14132976349843826),
    vec3(-0.11060664309660323, 1.157823702216272, -0.11060664309660294),
    vec3(-0.016493938717834573, -0.016493938717834257, 1.2519364065950405));
  const float AgxMinEv = -12.47393;
  const float AgxMaxEv = 4.026069;
  color = LINEAR_SRGB_TO_LINEAR_REC2020 * color;
  color = AgXInsetMatrix * color;
  color = max(color, 1e-10);
  color = log2(color);
  color = (color - AgxMinEv) / (AgxMaxEv - AgxMinEv);
  color = clamp(color, 0.0, 1.0);
  color = agxContrast(color);
  // "punchy" look: hue-preserving contrast (on luminance) + saturation in the AgX domain
  float l = max(dot(color, vec3(0.2126, 0.7152, 0.0722)), 1e-5);
  color *= pow(l, uContrast - 1.0);
  l = dot(color, vec3(0.2126, 0.7152, 0.0722));
  color = max(l + (color - l) * uSaturation, 0.0);
  color = AgXOutsetMatrix * color;
  color = pow(max(vec3(0.0), color), vec3(2.2));
  color = LINEAR_REC2020_TO_LINEAR_SRGB * color;
  return clamp(color, 0.0, 1.0);
}
vec3 srgbEncode(vec3 c) {
  return mix(c * 12.92, 1.055 * pow(c, vec3(1.0 / 2.4)) - 0.055, step(0.0031308, c));
}
float ign(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
void main() {
  vec2 uv = vUv;
  vec2 cuv = uv - 0.5;
  // very subtle lateral chromatic aberration near the frame edges
  float ca = dot(cuv, cuv) * 0.0035;
  vec3 c;
  c.r = texture(uScene, uv - cuv * ca).r;
  c.g = texture(uScene, uv).g;
  c.b = texture(uScene, uv + cuv * ca).b;
  vec3 b = texture(uBloom, uv).rgb;
  c = mix(c, b, uBloomStrength);
  c += texture(uShafts, uv).rgb * uShaftColor * uShaftStrength;
  // photographic veiling glare around the sun (dimmed by clouds and by anything in front of it)
  if (uSunVis > 0.001) {
    float occ = 0.0;
    for (int i = 0; i < 5; i++) {
      vec2 o = vec2(float(i == 1) - float(i == 2), float(i == 3) - float(i == 4)) * 0.004;
      float d = texture(uDepthF, clamp(uSunUV + o, 0.001, 0.999)).r;
      occ += (uReversedF > 0.5 ? float(d <= 0.0) : float(d >= 1.0));
    }
    float vis = uSunVis * (occ / 5.0) * (0.35 + 0.65 * textureLod(uSkyCubeF, uSunDirW, 0.0).a);
    vec2 dd = (uv - uSunUV) * vec2(uAspect, 1.0);
    float r = length(dd);
    float g = 0.001 / (r * r + 0.0005) + 0.0019 / (r * r + 0.012);
    c += uSunGlare * vis * g;
  }
  float exposure = texture(uExposure, vec2(0.5)).r * exp2(uExposureBias);
  // local tone mapping (HDR-photo look): lift dark regions, compress the blazing sky around the sun.
  // The bloom pyramid is a multi-scale blur of the frame, a good estimate of the local adaptation level.
  if (uLocalTM > 0.0) {
    float localL = dot(b, vec3(0.2126, 0.7152, 0.0722)) / 3.07 * exposure;
    float k = clamp(pow(max(localL, 1e-4) / 0.18, -uLocalTM), 0.55, 2.6);
    c *= k;
  }
  c *= exposure * uWhiteBalance * uTint;
  if (uUnderwater > 0.5) c = mix(c, c * vec3(0.4, 0.85, 0.95), 0.6);
  c = agx(c);
  // contrast adaptive sharpening (on the tone mapped image, limited where it would ring)
  if (uSharpen > 0.0) {
    vec2 px = 1.0 / uResolution;
    float ek = exposure;
    vec3 n0 = agx(texture(uScene, uv + vec2(px.x, 0.0)).rgb * ek * uWhiteBalance * uTint);
    vec3 n1 = agx(texture(uScene, uv - vec2(px.x, 0.0)).rgb * ek * uWhiteBalance * uTint);
    vec3 n2 = agx(texture(uScene, uv + vec2(0.0, px.y)).rgb * ek * uWhiteBalance * uTint);
    vec3 n3 = agx(texture(uScene, uv - vec2(0.0, px.y)).rgb * ek * uWhiteBalance * uTint);
    vec3 cc = agx(texture(uScene, uv).rgb * ek * uWhiteBalance * uTint);
    vec3 mn = min(cc, min(min(n0, n1), min(n2, n3)));
    vec3 mx = max(cc, max(max(n0, n1), max(n2, n3)));
    vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, 1e-4), 0.0, 1.0));
    c += (cc - (n0 + n1 + n2 + n3) * 0.25) * amp * uSharpen;
    c = clamp(c, 0.0, 1.0);
  }
  // photo filters: black and white, faded blacks
  if (uMono > 0.0) c = mix(c, vec3(dot(c, vec3(0.2126, 0.7152, 0.0722))), uMono);
  c = c * (1.0 - uFade) + uFade * 0.6 * (1.0 - c) * c + uFade * 0.06;
  float vig = 1.0 - uVignette * pow(dot(cuv, cuv) * 1.9, 1.6);
  c *= clamp(vig, 0.0, 1.0);
  c = srgbEncode(c);
  float n = ign(gl_FragCoord.xy + fract(uTime * 7.31) * 113.0) - 0.5;
  c += n * (1.0 / 255.0 + uGrain);
  gl_FragColor = vec4(c, 1.0);
}`;

function rt(w, h, opts = {}) {
  return new THREE.WebGLRenderTarget(w, h, {
    type: THREE.HalfFloatType,
    format: THREE.RGBAFormat,
    depthBuffer: false,
    minFilter: THREE.LinearFilter,
    magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping,
    wrapT: THREE.ClampToEdgeWrapping,
    ...opts,
  });
}

export class Pipeline {
  constructor(renderer, quality) {
    this.renderer = renderer;
    this.quality = quality;
    this.reversed = renderer.capabilities.reversedDepthBuffer === true;
    this.pass = new FullscreenPass(makePassMaterial('void main(){}'));
    this.width = 0;
    this.height = 0;
    this.aoOn = quality.ao;
    this.bloomLevels = 6;
    this.firstFrame = true;
    this.grade = {
      exposureBias: 0.0,
      bloomStrength: 0.055,
      shaftStrength: 0.35,
      saturation: 1.2,
      contrast: 1.42,
      vignette: 0.28,
      grain: 0.012,
      whiteBalance: new THREE.Color(0.93, 0.975, 1.07),
      key: 0.09,
      glare: 1.0,
      minExposure: 0.02,
      maxExposure: 30,
    };

    const depthU = () => ({
      uDepth: { value: null },
      uInvProj: { value: new THREE.Matrix4() },
      uReversed: { value: this.reversed ? 1 : 0 },
    });
    this.aoMat = makePassMaterial(AO_FRAG, {
      ...depthU(),
      uTexel: { value: new THREE.Vector2() },
      uRadius: { value: 1.2 },
      uIntensity: { value: 1.0 },
      uProjScale: { value: 1 },
    });
    this.aoBlurMat = makePassMaterial(AO_BLUR_FRAG, { ...depthU(), uAO: { value: null }, uDir: { value: new THREE.Vector2() } });
    this.compositeMat = makePassMaterial(COMPOSITE_FRAG, { uScene: { value: null }, uAO: { value: null }, uDepthC: { value: null }, uAOOn: { value: 1 } },
      { depthTest: true, depthWrite: true, depthFunc: THREE.AlwaysDepth });
    this.lumMat = makePassMaterial(LUM_FRAG, { uSrc: { value: null } });
    this.expMat = makePassMaterial(EXPOSURE_FRAG, {
      uLum: { value: null }, uPrev: { value: null }, uLumLod: { value: 6 }, uDt: { value: 0.016 },
      uKey: { value: 0.18 }, uMin: { value: 0.01 }, uMax: { value: 50 }, uReset: { value: 1 },
      uSkyCubeE: { value: null }, uSunDirE: { value: new THREE.Vector3() }, uIntoSun: { value: 0 },
    });
    this.downMat = makePassMaterial(DOWN_FRAG, { uSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uFirst: { value: 0 } });
    this.upMat = makePassMaterial(UP_FRAG, { uSrc: { value: null }, uTexel: { value: new THREE.Vector2() }, uWeight: { value: 1 } },
      { blending: THREE.CustomBlending, blendEquation: THREE.AddEquation, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor });
    this.shaftMat = makePassMaterial(SHAFT_FRAG, {
      uSrc: { value: null }, uDepth: { value: null }, uReversed: { value: this.reversed ? 1 : 0 },
      uSunUV: { value: new THREE.Vector2() }, uThreshold: { value: 2.0 },
    });
    this.finalMat = makePassMaterial(FINAL_FRAG, {
      uScene: { value: null }, uBloom: { value: null }, uShafts: { value: null }, uExposure: { value: null },
      uBloomStrength: { value: 0.05 }, uShaftStrength: { value: 0.3 }, uShaftColor: { value: new THREE.Color(1, 0.9, 0.75) },
      uExposureBias: { value: 0 }, uSaturation: { value: 1.1 }, uContrast: { value: 1.05 }, uVignette: { value: 0.25 },
      uWhiteBalance: { value: new THREE.Color(1, 1, 1) }, uTime: { value: 0 }, uResolution: { value: new THREE.Vector2() },
      uGrain: { value: 0.01 }, uUnderwater: { value: 0 },
      uSunUV: { value: new THREE.Vector2() }, uSunVis: { value: 0 }, uSunGlare: { value: new THREE.Color() },
      uSunDirW: { value: new THREE.Vector3() }, uSkyCubeF: { value: null }, uDepthF: { value: null },
      uReversedF: { value: this.reversed ? 1 : 0 }, uAspect: { value: 1 }, uLocalTM: { value: 0.32 },
      uSharpen: { value: 0.35 }, uMono: { value: 0 }, uFade: { value: 0 }, uTint: { value: new THREE.Color(1, 1, 1) },
    });
    this.dofMat = makePassMaterial(DOF_FRAG, {
      uColor: { value: null }, uDepthD: { value: null }, uInvProj: { value: new THREE.Matrix4() },
      uReversed: { value: this.reversed ? 1 : 0 }, uFocus: { value: -1 }, uCocScale: { value: 20 },
      uMaxBlur: { value: 18 }, uTexel: { value: new THREE.Vector2() },
    });
    // photo mode controls
    this.dof = { enabled: false, focus: -1, fStop: 2.8 };
    this.filter = { mono: 0, fade: 0, tint: new THREE.Color(1, 1, 1), sharpen: 0.35 };

    this.lumRT = rt(128, 128, { generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter });
    this.expRT = [rt(1, 1, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter }),
      rt(1, 1, { type: THREE.HalfFloatType, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter })];
    this.expIndex = 0;
    this.sunScreen = new THREE.Vector3();
    this.shaftsVisible = 0;
  }

  setSize(w, h) {
    w = Math.max(2, Math.floor(w)); h = Math.max(2, Math.floor(h));
    if (w === this.width && h === this.height) return;
    this.width = w; this.height = h;
    const q = this.quality;
    const dispose = (t) => t && t.dispose();
    dispose(this.rtScene); dispose(this.rtMain); dispose(this.rtAO); dispose(this.rtAO2); dispose(this.rtShafts); dispose(this.rtDof);
    (this.bloom || []).forEach(dispose);

    const depthTexture = new THREE.DepthTexture(w, h);
    depthTexture.type = THREE.FloatType;
    depthTexture.format = THREE.DepthFormat;
    depthTexture.minFilter = depthTexture.magFilter = THREE.NearestFilter;
    this.rtScene = rt(w, h, { depthBuffer: true, samples: q.msaa, depthTexture, minFilter: THREE.NearestFilter, magFilter: THREE.NearestFilter });
    this.rtScene.resolveDepthBuffer = true;
    const mainDepth = new THREE.DepthTexture(w, h);
    mainDepth.type = THREE.FloatType;
    mainDepth.format = THREE.DepthFormat;
    mainDepth.minFilter = mainDepth.magFilter = THREE.NearestFilter;
    this.rtMain = rt(w, h, { depthBuffer: true, depthTexture: mainDepth });
    this.rtDof = rt(w, h);
    const hw = Math.max(1, w >> 1), hh = Math.max(1, h >> 1);
    this.rtAO = rt(hw, hh, { type: THREE.HalfFloatType });
    this.rtAO2 = rt(hw, hh, { type: THREE.HalfFloatType });
    this.rtShafts = rt(Math.max(1, w >> 2), Math.max(1, h >> 2));
    this.bloom = [];
    let bw = hw, bh = hh;
    for (let i = 0; i < this.bloomLevels; i++) {
      this.bloom.push(rt(Math.max(1, bw), Math.max(1, bh)));
      bw >>= 1; bh >>= 1;
    }
    this.firstFrame = true;
  }

  get depthTexture() { return this.rtScene.depthTexture; }
  get sceneTexture() { return this.rtScene.texture; }

  render(scene, camera, waterScene, dt, time, sunDir, sky, fxScene) {
    const r = this.renderer;
    const g = this.grade;
    r.autoClear = false;

    // 1. opaque
    r.setRenderTarget(this.rtScene);
    r.setClearColor(0x000000, 1);
    r.clear(true, true, false);
    r.render(scene, camera);

    const invProj = camera.projectionMatrixInverse;

    // 2. AO
    const aoOn = this.aoOn;
    if (aoOn) {
      const u = this.aoMat.uniforms;
      u.uDepth.value = this.rtScene.depthTexture;
      u.uInvProj.value.copy(invProj);
      u.uTexel.value.set(1 / this.rtAO.width, 1 / this.rtAO.height);
      u.uProjScale.value = camera.projectionMatrix.elements[5] * 0.5;
      this.pass.material = this.aoMat;
      this.pass.render(r, this.rtAO);
      const b = this.aoBlurMat.uniforms;
      b.uDepth.value = this.rtScene.depthTexture;
      b.uInvProj.value.copy(invProj);
      b.uAO.value = this.rtAO.texture;
      b.uDir.value.set(1 / this.rtAO.width, 0);
      this.pass.material = this.aoBlurMat;
      this.pass.render(r, this.rtAO2);
      b.uAO.value = this.rtAO2.texture;
      b.uDir.value.set(0, 1 / this.rtAO.height);
      this.pass.render(r, this.rtAO);
    }

    // 3. composite + water
    const c = this.compositeMat.uniforms;
    c.uScene.value = this.rtScene.texture;
    c.uAO.value = this.rtAO.texture;
    c.uAOOn.value = aoOn ? 1 : 0;
    c.uDepthC.value = this.rtScene.depthTexture;
    this.pass.material = this.compositeMat;
    r.setRenderTarget(this.rtMain);
    r.clear(false, true, false);
    r.render(this.pass.scene, this.pass.camera);
    if (waterScene) r.render(waterScene, camera);
    // effects (spray, propeller disc, light beams): depth tested against terrain, objects and water
    if (fxScene) r.render(fxScene, camera);

    // depth of field (photo mode)
    let main = this.rtMain;
    if (this.dof.enabled) {
      const u = this.dofMat.uniforms;
      u.uColor.value = this.rtMain.texture;
      u.uDepthD.value = this.rtMain.depthTexture;
      u.uInvProj.value.copy(camera.projectionMatrixInverse);
      u.uFocus.value = this.dof.focus;
      // circle of confusion: full frame sensor, focal length from the field of view
      const f = 0.024 / (2 * Math.tan(THREE.MathUtils.degToRad(camera.fov) / 2));
      u.uCocScale.value = ((f * f) / Math.max(this.dof.fStop, 0.7) / 0.024) * this.height;
      u.uMaxBlur.value = Math.max(4, this.height / 60);
      u.uTexel.value.set(1 / this.width, 1 / this.height);
      this.pass.material = this.dofMat;
      this.pass.render(r, this.rtDof);
      main = this.rtDof;
    }

    // 4. exposure
    this.lumMat.uniforms.uSrc.value = main.texture;
    this.pass.material = this.lumMat;
    this.pass.render(r, this.lumRT);
    const e = this.expMat.uniforms;
    e.uLum.value = this.lumRT.texture;
    e.uLumLod.value = 7;
    e.uPrev.value = this.expRT[this.expIndex].texture;
    e.uDt.value = Math.min(dt, 0.1);
    // nights stay dark: lower key and cap the exposure when the sun is down.
    // Shooting into a low sun, expose for the bright sky like a photographer would.
    const night = this.night || 0;
    _tmp.copy(sunDir);
    const facing = THREE.MathUtils.smoothstep(_tmp.dot(camera.getWorldDirection(_tmp2)), 0.55, 0.92);
    const lowSun = 1 - THREE.MathUtils.smoothstep(sunDir.y, 0.25, 0.5);
    const intoSun = facing * lowSun * THREE.MathUtils.smoothstep(sunDir.y, -0.03, 0.04);
    e.uKey.value = g.key * (1 - 0.72 * night) * (1 - 0.2 * intoSun);
    e.uIntoSun.value = sky ? intoSun * (1 - night) : 0;
    if (sky) { e.uSkyCubeE.value = sky.skyTexture; e.uSunDirE.value.copy(sunDir); }
    e.uMin.value = g.minExposure;
    e.uMax.value = THREE.MathUtils.lerp(g.maxExposure, 9, night);
    e.uReset.value = this.firstFrame ? 1 : 0;
    this.pass.material = this.expMat;
    this.expIndex = 1 - this.expIndex;
    this.pass.render(r, this.expRT[this.expIndex]);

    // 5. bloom
    const d = this.downMat.uniforms;
    this.pass.material = this.downMat;
    let src = main;
    for (let i = 0; i < this.bloom.length; i++) {
      d.uSrc.value = src.texture;
      d.uTexel.value.set(1 / src.width, 1 / src.height);
      d.uFirst.value = i === 0 ? 1 : 0;
      this.pass.render(r, this.bloom[i]);
      src = this.bloom[i];
    }
    const up = this.upMat.uniforms;
    this.pass.material = this.upMat;
    for (let i = this.bloom.length - 1; i > 0; i--) {
      up.uSrc.value = this.bloom[i].texture;
      up.uTexel.value.set(1 / this.bloom[i].width, 1 / this.bloom[i].height);
      up.uWeight.value = 0.72;
      this.pass.render(r, this.bloom[i - 1]);
    }

    // sun shafts (only when the sun is in front of the camera)
    this.sunScreen.copy(sunDir).multiplyScalar(1000).add(camera.position).project(camera);
    const inFront = _tmp.copy(sunDir).dot(camera.getWorldDirection(_tmp2)) > 0.05;
    const sx = this.sunScreen.x * 0.5 + 0.5, sy = this.sunScreen.y * 0.5 + 0.5;
    const edge = Math.max(Math.abs(sx - 0.5), Math.abs(sy - 0.5));
    const vis = inFront ? THREE.MathUtils.clamp(1.6 - edge * 1.6, 0, 1) * THREE.MathUtils.smoothstep(sunDir.y, -0.02, 0.06) : 0;
    this.shaftsVisible = vis;
    if (vis > 0.001 && this.quality.shafts) {
      const s = this.shaftMat.uniforms;
      s.uSrc.value = main.texture;
      s.uDepth.value = this.rtScene.depthTexture;
      s.uSunUV.value.set(sx, sy);
      s.uThreshold.value = 1.5 / Math.max(1e-3, this._lastExposureGuess || 1);
      this.pass.material = this.shaftMat;
      this.pass.render(r, this.rtShafts);
    }

    // 6. final
    const f = this.finalMat.uniforms;
    f.uScene.value = main.texture;
    f.uSharpen.value = this.filter.sharpen;
    f.uMono.value = this.filter.mono;
    f.uFade.value = this.filter.fade;
    f.uTint.value.copy(this.filter.tint);
    f.uBloom.value = this.bloom[0].texture;
    f.uShafts.value = this.rtShafts.texture;
    f.uExposure.value = this.expRT[this.expIndex].texture;
    f.uBloomStrength.value = g.bloomStrength;
    f.uShaftStrength.value = this.quality.shafts ? g.shaftStrength * vis : 0;
    f.uExposureBias.value = g.exposureBias;
    f.uSaturation.value = g.saturation;
    f.uContrast.value = g.contrast;
    f.uVignette.value = g.vignette;
    f.uGrain.value = g.grain;
    f.uWhiteBalance.value.copy(g.whiteBalance);
    f.uTime.value = time;
    f.uResolution.value.set(this.width, this.height);
    f.uSunUV.value.set(sx, sy);
    f.uSunVis.value = inFront ? THREE.MathUtils.smoothstep(sunDir.y, -0.015, 0.03) * THREE.MathUtils.clamp(2.2 - edge * 2.0, 0, 1) : 0;
    f.uSunDirW.value.copy(sunDir);
    f.uDepthF.value = this.rtScene.depthTexture;
    f.uAspect.value = this.width / this.height;
    if (sky) {
      f.uSkyCubeF.value = sky.skyTexture;
      f.uSunGlare.value.copy(sky.sunIlluminance).multiplyScalar(1.4 * this.grade.glare);
    }
    this.pass.material = this.finalMat;
    r.setRenderTarget(null);
    r.render(this.pass.scene, this.pass.camera);
    this.firstFrame = false;
  }
}

const _tmp = new THREE.Vector3();
const _tmp2 = new THREE.Vector3();
