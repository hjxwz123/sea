// CPU side of the physically based atmosphere (same model as the GPU sky shader).
// Used to derive the sun light colour, ambient terms and exposure without GPU read-backs.

export const R_E = 6360e3;
export const R_A = 6420e3;
export const BETA_R = [5.802e-6, 13.558e-6, 33.1e-6];
export const BETA_M = 3.996e-6;
export const BETA_M_EXT = 4.44e-6;
export const BETA_O = [0.65e-6, 1.881e-6, 0.085e-6];
export const H_R = 8000;
export const H_M = 1200;

function raySphere(ox, oy, oz, dx, dy, dz, r) {
  const b = ox * dx + oy * dy + oz * dz;
  const c = ox * ox + oy * oy + oz * oz - r * r;
  const d = b * b - c;
  if (d < 0) return null;
  const s = Math.sqrt(d);
  return [-b - s, -b + s];
}

function ozone(h) {
  return Math.max(0, 1 - Math.abs(h - 25000) / 15000);
}

// optical depth along a ray to the top of the atmosphere ( [rayleigh, mie, ozone] )
function opticalDepth(ox, oy, oz, dx, dy, dz, steps = 16) {
  const ta = raySphere(ox, oy, oz, dx, dy, dz, R_A);
  if (!ta) return [0, 0, 0];
  const tg = raySphere(ox, oy, oz, dx, dy, dz, R_E);
  if (tg && tg[0] > 0) return null; // hits the planet
  const tMax = ta[1];
  const dt = tMax / steps;
  let r = 0, m = 0, o = 0;
  for (let i = 0; i < steps; i++) {
    const t = (i + 0.5) * dt;
    const px = ox + dx * t, py = oy + dy * t, pz = oz + dz * t;
    const h = Math.sqrt(px * px + py * py + pz * pz) - R_E;
    r += Math.exp(-h / H_R) * dt;
    m += Math.exp(-h / H_M) * dt;
    o += ozone(h) * dt;
  }
  return [r, m, o];
}

export function transmittance(height, dir, mieScale) {
  const od = opticalDepth(0, R_E + Math.max(height, 1), 0, dir[0], dir[1], dir[2]);
  if (!od) return [0, 0, 0];
  return [0, 1, 2].map((i) => Math.exp(-(BETA_R[i] * od[0] + BETA_M_EXT * mieScale * od[1] + BETA_O[i] * od[2])));
}

// Single scattering sky radiance for a view direction (same integration scheme as the shader).
export function skyRadiance(height, dir, sunDir, mieScale, sunIntensity, steps = 20) {
  const ox = 0, oy = R_E + Math.max(height, 1), oz = 0;
  const ta = raySphere(ox, oy, oz, dir[0], dir[1], dir[2], R_A);
  if (!ta) return [0, 0, 0];
  let tMax = ta[1];
  const tg = raySphere(ox, oy, oz, dir[0], dir[1], dir[2], R_E);
  if (tg && tg[0] > 0) tMax = Math.min(tMax, tg[0]);
  const mu = dir[0] * sunDir[0] + dir[1] * sunDir[1] + dir[2] * sunDir[2];
  const phaseR = (3 / (16 * Math.PI)) * (1 + mu * mu);
  const g = 0.76;
  const phaseM = (3 / (8 * Math.PI)) * ((1 - g * g) * (1 + mu * mu)) / ((2 + g * g) * Math.pow(1 + g * g - 2 * g * mu, 1.5));
  let odR = 0, odM = 0, odO = 0;
  const sumR = [0, 0, 0], sumM = [0, 0, 0];
  let tPrev = 0;
  for (let i = 0; i < steps; i++) {
    const tNext = tMax * Math.pow((i + 1) / steps, 2);
    const dt = tNext - tPrev;
    const t = 0.5 * (tPrev + tNext);
    tPrev = tNext;
    const px = ox + dir[0] * t, py = oy + dir[1] * t, pz = oz + dir[2] * t;
    const h = Math.sqrt(px * px + py * py + pz * pz) - R_E;
    const dR = Math.exp(-h / H_R) * dt, dM = Math.exp(-h / H_M) * dt, dO = ozone(h) * dt;
    const cR = odR + dR * 0.5, cM = odM + dM * 0.5, cO = odO + dO * 0.5;
    odR += dR; odM += dM; odO += dO;
    const sod = opticalDepth(px, py, pz, sunDir[0], sunDir[1], sunDir[2], 8);
    if (!sod) continue;
    for (let k = 0; k < 3; k++) {
      const tr = Math.exp(-(BETA_R[k] * (cR + sod[0]) + BETA_M_EXT * mieScale * (cM + sod[1]) + BETA_O[k] * (cO + sod[2])));
      sumR[k] += tr * dR;
      sumM[k] += tr * dM;
    }
  }
  return [0, 1, 2].map((k) => sunIntensity * (sumR[k] * BETA_R[k] * phaseR + sumM[k] * BETA_M * mieScale * phaseM));
}

// Sun direction (unit vector, world space) for a given local solar time.
// World axes: +X = north, +Y = up, +Z = east. At spawn the camera looks west (-Z).
export function sunDirection(hours, latitudeDeg = 18.2, declinationDeg = 9) {
  const H = ((hours - 12) * 15 * Math.PI) / 180;
  const phi = (latitudeDeg * Math.PI) / 180;
  const dec = (declinationDeg * Math.PI) / 180;
  const up = Math.sin(phi) * Math.sin(dec) + Math.cos(phi) * Math.cos(dec) * Math.cos(H);
  const east = -Math.cos(dec) * Math.sin(H);
  const north = Math.sin(dec) * Math.cos(phi) - Math.cos(dec) * Math.sin(phi) * Math.cos(H);
  const l = Math.hypot(up, east, north);
  return [north / l, up / l, east / l];
}

// The moon roughly opposite to the sun, a bit offset so it is not exactly anti-solar.
export function moonDirection(hours, latitudeDeg = 18.2) {
  return sunDirection(hours + 12.4, latitudeDeg, -6);
}
