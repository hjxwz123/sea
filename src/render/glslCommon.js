// Shared GLSL snippets.

export const GLSL_HASH = /* glsl */ `
float hash12(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * 0.1031);
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.x + p3.y) * p3.z);
}
vec2 hash22(vec2 p) {
  vec3 p3 = fract(vec3(p.xyx) * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yzx + 33.33);
  return fract((p3.xx + p3.yz) * p3.zy);
}
vec3 hash33(vec3 p3) {
  p3 = fract(p3 * vec3(0.1031, 0.1030, 0.0973));
  p3 += dot(p3, p3.yxz + 33.33);
  return fract((p3.xxy + p3.yxx) * p3.zyx);
}
float hash13(vec3 p3) {
  p3 = fract(p3 * 0.1031);
  p3 += dot(p3, p3.zyx + 31.32);
  return fract((p3.x + p3.y) * p3.z);
}
float remap(float v, float lo, float ho, float ln, float hn) {
  return ln + (v - lo) * (hn - ln) / (ho - lo);
}
float vnoise(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f);
  return mix(mix(hash12(i), hash12(i + vec2(1, 0)), u.x), mix(hash12(i + vec2(0, 1)), hash12(i + vec2(1, 1)), u.x), u.y);
}
`;

// Aerial perspective + cloud shadow + caustics helpers used by every lit surface.
// Requires: uniform samplerCube uSkyCube; float uFogDensity, uFogFalloff, uSkyLod; sampler2D uCloudShadow;
// vec4 uCloudShadowRect; float uTime; vec3 uSunDirection; vec3 uSunColor
export const GLSL_ENV_UNIFORMS = /* glsl */ `
uniform samplerCube uSkyCube;
uniform float uFogDensity;
uniform float uFogFalloff;
uniform float uSkyLod;
uniform sampler2D uCloudShadow;
uniform vec4 uCloudShadowRect; // xy = min corner (world xz), zw = 1/size
uniform float uTime;
uniform vec3 uSunDirection;
uniform vec3 uSunColor;
uniform float uWaterLevel;
uniform vec3 uFogTint;
`;

export const GLSL_ENV_FUNCS = /* glsl */ `
vec3 aerialPerspective(vec3 color, vec3 worldPos, vec3 camPos) {
  vec3 d = worldPos - camPos;
  float dist = length(d);
  vec3 dir = d / max(dist, 1e-4);
  float k = uFogFalloff;
  float h0 = max(camPos.y, -20.0);
  float h1 = max(worldPos.y, -20.0);
  float dh = h1 - h0;
  float e0 = exp(-k * h0);
  float od = abs(dh) > 0.05 ? uFogDensity * dist * (e0 - exp(-k * h1)) / (k * dh) : uFogDensity * dist * e0;
  float T = exp(-od);
  vec3 hdir = normalize(vec3(dir.x, max(dir.y, 0.0) * 0.35 + 0.02, dir.z));
  vec3 sky = textureLod(uSkyCube, hdir, uSkyLod).rgb * uFogTint;
  return color * T + sky * (1.0 - T);
}

float cloudShadowAt(vec3 worldPos) {
  vec2 uv = (worldPos.xz - uCloudShadowRect.xy) * uCloudShadowRect.zw;
  float s = texture(uCloudShadow, uv).r;
  vec2 e = abs(uv - 0.5);
  float fade = smoothstep(0.5, 0.42, max(e.x, e.y));
  return mix(1.0, s, fade);
}

float causticLayer(vec2 p, float t) {
  vec2 ip = floor(p), fp = fract(p);
  float f1 = 8.0, f2 = 8.0;
  for (int j = -1; j <= 1; j++)
  for (int i = -1; i <= 1; i++) {
    vec2 g = vec2(float(i), float(j));
    vec2 o = hash22(ip + g);
    o = 0.5 + 0.42 * sin(t * (0.6 + 0.4 * o.yx) + 6.2831 * o);
    vec2 r = g + o - fp;
    float d = dot(r, r);
    if (d < f1) { f2 = f1; f1 = d; } else if (d < f2) { f2 = d; }
  }
  return sqrt(f2) - sqrt(f1);
}
float caustics(vec2 p, float t) {
  float a = causticLayer(p, t);
  float b = causticLayer(p * 1.31 + vec2(3.7, 1.9), t * 1.17 + 2.0);
  float e = min(a, b);
  return pow(1.0 - smoothstep(0.0, 0.22, e), 2.5);
}
`;
