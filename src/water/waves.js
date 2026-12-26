// The large-scale ocean swell, shared by the ocean shader (as uniforms) and by everything that floats
// (the seaplane, splashes), so objects ride exactly the waves that are drawn.

export const WIND_ANGLE = 0.62; // waves travel toward +X/+Z (onto the spawn beach)
export const SWELL_Q = 0.55;

// direction angle (relative to the wind), wavelength (m), amplitude (m)
export const SWELL = [
  [0.0, 52.0, 0.16],
  [0.35, 31.0, 0.1],
  [-0.42, 21.0, 0.075],
  [0.8, 13.0, 0.05],
  [-0.9, 9.0, 0.035],
  [0.15, 6.2, 0.025],
  [1.25, 4.3, 0.016],
  [-1.3, 3.1, 0.011],
];

const W = SWELL.map(([da, lambda, amp]) => {
  const a = WIND_ANGLE + da;
  return { dx: Math.cos(a), dz: Math.sin(a), k: (2 * Math.PI) / lambda, amp };
});

const smooth = (e0, e1, x) => {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
};

/**
 * Water surface height and its vertical velocity at a world position.
 * depth: water depth below sea level at that point (m, >= 0), damps the swell in the shallows.
 * out: optional [eta, etaDot] array.
 */
export function swellAt(x, z, t, depth, out = [0, 0]) {
  const shallow = 0.25 + 0.75 * smooth(0.15, 4.5, depth);
  const d = Math.max(depth, 0.3);
  let eta = 0, etaDot = 0;
  for (let i = 0; i < W.length; i++) {
    const w = W[i];
    const omega = Math.sqrt(9.81 * w.k * Math.tanh(w.k * d));
    const ph = w.k * (w.dx * x + w.dz * z) - omega * t;
    const A = w.amp * shallow;
    eta += A * Math.sin(ph);
    etaDot -= A * omega * Math.cos(ph);
  }
  out[0] = eta; out[1] = etaDot;
  return out;
}
