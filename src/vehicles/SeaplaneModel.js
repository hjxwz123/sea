// Procedural single-engine floatplane: lofted fuselage, cambered high wing with flaps and ailerons,
// tail surfaces with elevator and rudder, step floats, streamlined struts, three-blade propeller,
// navigation / strobe / beacon lights and a simple cockpit interior. The paint scheme (white with a
// teal and orange cheatline, glass, panel lines, exhaust soot, wet float bottoms...) is evaluated in
// the fragment shader from the rest-pose body coordinates, so it is crisp at any distance.
//
// Body axes: +X right wing, +Y up, -Z forward. Units: metres. The origin is the centre of gravity.
import * as THREE from 'three';
import { toCreasedNormals } from 'three/addons/utils/BufferGeometryUtils.js';
import { patchMaterial } from '../render/materials.js';

// --- small helpers -----------------------------------------------------------------------------------
function curve(points) {
  // monotone piecewise cubic (Fritsch-Carlson) through [x, y] pairs
  const n = points.length;
  const xs = points.map((p) => p[0]), ys = points.map((p) => p[1]);
  const d = [], m = new Array(n);
  for (let i = 0; i < n - 1; i++) d.push((ys[i + 1] - ys[i]) / (xs[i + 1] - xs[i]));
  m[0] = d[0]; m[n - 1] = d[n - 2];
  for (let i = 1; i < n - 1; i++) m[i] = d[i - 1] * d[i] <= 0 ? 0 : (d[i - 1] + d[i]) / 2;
  for (let i = 0; i < n - 1; i++) {
    if (d[i] === 0) { m[i] = m[i + 1] = 0; continue; }
    const a = m[i] / d[i], b = m[i + 1] / d[i], s = a * a + b * b;
    if (s > 9) { const t = 3 / Math.sqrt(s); m[i] = t * a * d[i]; m[i + 1] = t * b * d[i]; }
  }
  return (x) => {
    if (x <= xs[0]) return ys[0];
    if (x >= xs[n - 1]) return ys[n - 1];
    let i = 0;
    while (x > xs[i + 1]) i++;
    const h = xs[i + 1] - xs[i], t = (x - xs[i]) / h;
    const t2 = t * t, t3 = t2 * t;
    return (2 * t3 - 3 * t2 + 1) * ys[i] + (t3 - 2 * t2 + t) * h * m[i] + (-2 * t3 + 3 * t2) * ys[i + 1] + (t3 - t2) * h * m[i + 1];
  };
}

const v3 = (x, y, z) => new THREE.Vector3(x, y, z);

class Mesher {
  constructor() { this.pos = []; this.body = []; this.part = []; this.idx = []; }
  get count() { return this.pos.length / 3; }
  vert(p, part, body) {
    this.pos.push(p.x, p.y, p.z);
    const b = body || p;
    this.body.push(b.x, b.y, b.z);
    this.part.push(part);
    return this.count - 1;
  }
  // rings: arrays of Vector3 (equal length, closed loops). Orientation is fixed automatically so the
  // faces point away from the loft axis.
  loft(rings, part, { capStart = false, capEnd = false, bodyOffset = null } = {}) {
    const M = rings[0].length, R = rings.length;
    const base = this.count;
    for (const ring of rings) for (const p of ring) this.vert(p, part, bodyOffset ? p.clone().add(bodyOffset) : null);
    // orientation test on the widest ring
    let flip = false;
    {
      const k = Math.floor(R / 2) - (R > 2 ? 0 : 0);
      const i0 = Math.min(k, R - 2);
      const ring = rings[i0], next = rings[i0 + 1];
      const c = new THREE.Vector3();
      ring.forEach((p) => c.add(p)); c.multiplyScalar(1 / M);
      let votes = 0;
      for (let j = 0; j < M; j += Math.max(1, Math.floor(M / 8))) {
        const a = ring[j], b = ring[(j + 1) % M], cc = next[j];
        const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(cc, a));
        const out = new THREE.Vector3().subVectors(a, c);
        votes += n.dot(out) >= 0 ? 1 : -1;
      }
      flip = votes < 0;
    }
    for (let i = 0; i < R - 1; i++) for (let j = 0; j < M; j++) {
      const a = base + i * M + j, b = base + i * M + ((j + 1) % M), c = base + (i + 1) * M + j, d = base + (i + 1) * M + ((j + 1) % M);
      if (!flip) this.idx.push(a, b, c, b, d, c); else this.idx.push(a, c, b, b, c, d);
    }
    if (capStart) this.cap(rings[0], rings[1], part, bodyOffset);
    if (capEnd) this.cap(rings[R - 1], rings[R - 2], part, bodyOffset);
  }
  // fan cap facing away from `inner` (the neighbouring ring)
  cap(ring, inner, part, bodyOffset) {
    const c = new THREE.Vector3(), ci2 = new THREE.Vector3();
    ring.forEach((p) => c.add(p)); c.multiplyScalar(1 / ring.length);
    inner.forEach((p) => ci2.add(p)); ci2.multiplyScalar(1 / inner.length);
    const outward = new THREE.Vector3().subVectors(c, ci2);
    const ci = this.vert(c, part, bodyOffset ? c.clone().add(bodyOffset) : null);
    const s = this.count;
    for (const p of ring) this.vert(p, part, bodyOffset ? p.clone().add(bodyOffset) : null);
    const M = ring.length;
    const n = new THREE.Vector3().subVectors(ring[0], c).cross(new THREE.Vector3().subVectors(ring[1 % M], c));
    const rev = n.dot(outward) < 0;
    for (let j = 0; j < M; j++) {
      const a = s + j, b = s + ((j + 1) % M);
      if (rev) this.idx.push(ci, b, a); else this.idx.push(ci, a, b);
    }
  }
  // tube along a straight segment with an elliptical (streamlined) section whose long axis lies as close
  // as possible to `flow`
  strut(a, b, w, t, part, flow = v3(0, 0, 1), segs = 10) {
    const dir = new THREE.Vector3().subVectors(b, a).normalize();
    let ax = flow.clone().sub(dir.clone().multiplyScalar(flow.dot(dir)));
    if (ax.lengthSq() < 1e-6) ax = new THREE.Vector3(1, 0, 0).cross(dir);
    ax.normalize();
    const ay = new THREE.Vector3().crossVectors(dir, ax).normalize();
    const ring = (p) => {
      const r = [];
      for (let k = 0; k < segs; k++) {
        const th = (k / segs) * Math.PI * 2;
        // teardrop-ish: blunt front, finer tail
        const cx = Math.cos(th), sx = Math.sin(th);
        const lw = cx > 0 ? w * 0.42 : w * 0.58;
        r.push(p.clone().addScaledVector(ax, cx * lw).addScaledVector(ay, sx * t * 0.5));
      }
      return r;
    };
    this.loft([ring(a), ring(b)], part, { capStart: true, capEnd: true });
  }
  lathe(profile, axisOrigin, part, segs = 24) {
    // profile: [[z, r], ...] along -Z axis from axisOrigin (z relative)
    const rings = profile.map(([z, r]) => {
      const ring = [];
      for (let k = 0; k < segs; k++) {
        const th = (k / segs) * Math.PI * 2;
        ring.push(v3(axisOrigin.x + Math.cos(th) * Math.max(r, 1e-4), axisOrigin.y + Math.sin(th) * Math.max(r, 1e-4), axisOrigin.z + z));
      }
      return ring;
    });
    this.loft(rings, part, { capStart: profile[0][1] > 1e-3, capEnd: profile[profile.length - 1][1] > 1e-3 });
  }
  box(min, max, part) {
    const x0 = min.x, y0 = min.y, z0 = min.z, x1 = max.x, y1 = max.y, z1 = max.z;
    const ring = (z) => [v3(x0, y0, z), v3(x1, y0, z), v3(x1, y1, z), v3(x0, y1, z)];
    this.loft([ring(z0), ring(z1)], part, { capStart: true, capEnd: true });
  }
  geometry(crease = 40) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('aBody', new THREE.Float32BufferAttribute(this.body, 3));
    g.setAttribute('aPart', new THREE.Float32BufferAttribute(this.part, 1));
    g.setIndex(this.idx);
    const out = toCreasedNormals(g, (crease * Math.PI) / 180);
    out.computeBoundingSphere();
    return out;
  }
}

// --- airfoils --------------------------------------------------------------------------------------
// NACA 4-digit style section. Returns a closed loop of [c, t] (chord fraction, thickness/chord) points
// from c1 back around to c1, covering the chord interval [c0, c1]. A partial section that starts behind
// the leading edge (a control surface) gets a rounded nose.
function airfoilLoop(c0, c1, tc, camber, n = 9) {
  const yt = (x) => 5 * tc * (0.2969 * Math.sqrt(Math.max(x, 0)) - 0.126 * x - 0.3516 * x * x + 0.2843 * x ** 3 - 0.1036 * x ** 4) + 0.0015;
  const p = 0.4;
  const yc = (x) => (camber <= 0 ? 0 : x < p ? (camber / (p * p)) * (2 * p * x - x * x) : (camber / ((1 - p) ** 2)) * (1 - 2 * p + 2 * p * x - x * x));
  const xs = [];
  for (let i = 0; i <= n; i++) {
    const s = i / n;
    // cosine spacing, dense at the leading edge of a full section
    const u = c0 === 0 ? 0.5 * (1 - Math.cos(s * Math.PI)) : s;
    xs.push(c0 + (c1 - c0) * u);
  }
  const upper = xs.map((x) => [x, yc(x) + yt(x)]);
  const lower = xs.map((x) => [x, yc(x) - yt(x)]);
  const loop = [];
  for (let i = upper.length - 1; i >= 0; i--) loop.push(upper[i]); // trailing edge -> leading edge (top)
  if (c0 > 0) {
    // rounded nose of a control surface
    const x = c0, h = yt(x), m = yc(x);
    for (let k = 1; k < 4; k++) {
      const a = Math.PI / 2 + (k / 4) * Math.PI;
      loop.push([x + Math.cos(a) * h * 0.9, m + Math.sin(a) * h]);
    }
  }
  for (let i = c0 === 0 ? 1 : 0; i < lower.length; i++) loop.push(lower[i]); // leading edge -> trailing edge (bottom)
  return loop;
}

// Builds a lifting surface between spanwise stations. place(s) returns { le: Vector3, chord, chordDir,
// normalDir } for a span position s; sections come from airfoilLoop.
function surfaceRings(stations, place, c0, c1, tc, camber, tipRound = null) {
  return stations.map((s) => {
    const st = place(s);
    let t = tc, ch = st.chord, le = st.le.clone();
    if (tipRound) {
      const k = tipRound(s); // 0..1 shrink near the tip
      t *= 1 - 0.75 * k;
      const shrink = ch * 0.45 * k;
      le.addScaledVector(st.chordDir, shrink * 0.25);
      ch -= shrink;
    }
    return airfoilLoop(c0, c1, t, camber).map(([c, y]) => le.clone().addScaledVector(st.chordDir, c * ch).addScaledVector(st.normalDir, y * ch));
  });
}

// --- the airframe ------------------------------------------------------------------------------------
const FUS = {
  w: curve([[-4.68, 0.34], [-4.55, 0.48], [-4.3, 0.58], [-3.8, 0.63], [-3.3, 0.66], [-2.5, 0.68], [0.4, 0.68], [1.2, 0.6], [2.5, 0.42], [3.8, 0.22], [4.7, 0.11], [5.05, 0.06]]),
  top: curve([[-4.68, 0.32], [-4.55, 0.45], [-4.3, 0.55], [-3.8, 0.6], [-3.3, 0.62], [-3.2, 0.66], [-3.0, 0.8], [-2.8, 0.95], [-2.6, 1.07], [-2.45, 1.13], [-2.2, 1.17], [0.3, 1.17], [0.9, 1.13], [2.0, 0.98], [3.5, 0.84], [4.6, 0.76], [5.05, 0.72]]),
  bot: curve([[-4.68, -0.18], [-4.55, -0.32], [-4.3, -0.44], [-3.8, -0.52], [-3.3, -0.58], [-2.5, -0.62], [0.4, -0.62], [1.2, -0.54], [2.5, -0.28], [3.8, 0.1], [4.7, 0.38], [5.05, 0.46]]),
  n: curve([[-4.68, 2.0], [-3.3, 2.3], [-2.5, 2.9], [0.4, 2.9], [2.5, 2.5], [5.05, 2.1]]),
};
const FUS_STATIONS = [-4.68, -4.62, -4.55, -4.45, -4.3, -4.1, -3.8, -3.5, -3.3, -3.22, -3.1, -2.95, -2.8, -2.65, -2.5, -2.3, -2.0, -1.6, -1.1, -0.5, 0.0, 0.4, 0.8, 1.2, 1.7, 2.2, 2.8, 3.4, 4.0, 4.5, 4.85, 5.05];

function fuselageRing(z, M = 40, inset = 0) {
  const w = FUS.w(z) - inset, top = FUS.top(z) - inset, bot = FUS.bot(z) + inset, n = FUS.n(z);
  const yc = (top + bot) / 2, h = (top - bot) / 2;
  const ring = [];
  for (let k = 0; k < M; k++) {
    const th = (k / M) * Math.PI * 2;
    const c = Math.cos(th), s = Math.sin(th);
    let x = w * Math.sign(c) * Math.pow(Math.abs(c), 2 / n);
    const y = yc + h * Math.sign(s) * Math.pow(Math.abs(s), 2 / n);
    x *= 1 - 0.1 * Math.max(0, s) ** 2; // tumblehome: the cabin narrows toward the roof
    ring.push(v3(x, y, z));
  }
  return ring;
}

// float hull section
const FLT = {
  hw: curve([[-4.95, 0.05], [-4.85, 0.14], [-4.7, 0.22], [-4.45, 0.28], [-4.1, 0.31], [-3.6, 0.33], [0.1, 0.33], [1.0, 0.32], [1.8, 0.27], [2.4, 0.19], [2.75, 0.1]]),
  deck: curve([[-4.95, -2.12], [-4.7, -1.98], [-4.1, -1.92], [-3.0, -1.9], [0.5, -1.9], [2.0, -1.92], [2.75, -1.98]]),
  keel: curve([[-4.95, -2.12], [-4.85, -2.21], [-4.7, -2.31], [-4.45, -2.41], [-4.1, -2.49], [-3.6, -2.54], [-3.0, -2.55], [0.1, -2.55]]),
  keelAft: curve([[0.15, -2.47], [0.8, -2.42], [1.5, -2.35], [2.1, -2.26], [2.75, -2.12]]),
};
const FLT_STATIONS = [-4.95, -4.88, -4.8, -4.7, -4.58, -4.45, -4.28, -4.1, -3.85, -3.6, -3.0, -2.0, -1.0, 0.0, 0.1, 0.15, 0.5, 0.8, 1.2, 1.5, 1.8, 2.1, 2.4, 2.6, 2.75];
function floatRing(z, cx) {
  const hw = FLT.hw(z), deck = FLT.deck(z);
  const keel = z <= 0.1 ? FLT.keel(z) : FLT.keelAft(z);
  const chine = Math.min(keel + 0.11, deck - 0.05);
  const side = [
    [0, deck], [0.6 * hw, deck], [0.9 * hw, deck - 0.018], [hw, deck - 0.06], [hw, chine + 0.05], [0.96 * hw, chine], [0.5 * hw, keel + 0.055 * (hw / 0.33)], [0, keel],
  ];
  const ring = [];
  for (let i = 0; i < side.length; i++) ring.push(v3(cx + side[i][0], side[i][1], z));
  for (let i = side.length - 2; i >= 1; i--) ring.push(v3(cx - side[i][0], side[i][1], z));
  return ring;
}

export const PART = { FUSELAGE: 0, WING: 1, TAIL: 2, FLOAT: 3, STRUT: 4, BLADE: 5, SPINNER: 6, DARK: 7, NAV_RED: 8, NAV_GREEN: 9, NAV_WHITE: 10, BEACON: 11, LANDING: 12, INTERIOR: 13, PANEL: 14, RUBBER: 15 };

// wing planform
const WING = {
  half: 7.3,
  le: (x) => v3(x, 1.25 + Math.max(0, Math.abs(x) - 0.7) * Math.tan((1.5 * Math.PI) / 180), -2.42 + Math.abs(x) * 0.012),
  chord: (x) => 1.68 - Math.abs(x) * 0.03,
  inc: (2.5 * Math.PI) / 180,
};
function wingPlace(x) {
  const inc = WING.inc;
  return { le: WING.le(x), chord: WING.chord(x), chordDir: v3(0, -Math.sin(inc), Math.cos(inc)), normalDir: v3(0, Math.cos(inc), Math.sin(inc)) };
}
const HSTAB = { half: 2.75, y: 0.76 };
function hstabPlace(x) {
  const a = Math.abs(x) / HSTAB.half;
  return { le: v3(x, HSTAB.y, 4.02 + a * 0.42), chord: 1.15 - a * 0.4, chordDir: v3(0, 0, 1), normalDir: v3(0, 1, 0) };
}
function finPlace(y) {
  const a = (y - 0.8) / (2.55 - 0.8);
  return { le: v3(0, y, 3.72 + a * 0.85), chord: 1.48 - a * 0.7, chordDir: v3(0, 0, 1), normalDir: v3(1, 0, 0) };
}

// hinge helpers: a control surface mesh lives in its own frame (origin on the hinge line)
function hingeFrame(p0, p1) {
  const origin = p0.clone().add(p1).multiplyScalar(0.5);
  const axis = new THREE.Vector3().subVectors(p1, p0).normalize();
  return { origin, axis };
}

function buildAirframe() {
  const body = new Mesher();
  // fuselage
  body.loft(FUS_STATIONS.map((z) => fuselageRing(z)), PART.FUSELAGE, { capStart: true, capEnd: true });
  // cowling air intake lips (dark rings inside the front of the cowl)
  body.lathe([[-0.02, 0.27], [0.0, 0.33], [0.04, 0.34]], v3(0, 0.08, -4.66), PART.DARK, 24);
  // exhaust stacks (right side, under the cowling)
  body.strut(v3(0.6, -0.32, -3.55), v3(0.7, -0.42, -3.2), 0.09, 0.09, PART.DARK, v3(0, 0, 1), 10);
  body.strut(v3(-0.6, -0.32, -3.55), v3(-0.66, -0.4, -3.3), 0.08, 0.08, PART.DARK, v3(0, 0, 1), 10);
  // oil cooler scoop under the cowl
  body.box(v3(-0.18, -0.6, -4.25), v3(0.18, -0.5, -3.75), PART.DARK);
  // antenna on the roof, pitot under the left wing
  body.strut(v3(0, 1.17, -0.6), v3(0, 1.62, -0.15), 0.05, 0.012, PART.DARK, v3(0, 0, 1), 6);
  body.strut(v3(-4.6, 1.22, -2.1), v3(-4.6, 1.22, -2.75), 0.022, 0.022, PART.DARK, v3(0, 1, 0), 6);
  // door handle / step on the floats' struts are implied by paint; boarding step:
  body.box(v3(-0.85, -0.95, -2.2), v3(-0.62, -0.92, -1.85), PART.STRUT);

  // main wing (fixed parts): centre + outer panels with full chord, control-surface spans with 0.745 chord
  const tip = (x) => THREE.MathUtils.smoothstep(Math.abs(x), 6.95, 7.3);
  const seg = (xs, c1, tipRound = null) => body.loft(surfaceRings(xs, wingPlace, 0, c1, 0.14, 0.03, tipRound), PART.WING, { capStart: true, capEnd: true });
  seg([-0.78, -0.3, 0.3, 0.78], 1.0);
  for (const sgn of [-1, 1]) {
    const S = (a) => a.map((v) => v * sgn);
    seg(S([0.78, 1.6, 2.4, 3.18]), 0.745);
    seg(S([3.18, 4.0, 5.0, 6.0, 6.74]), 0.745);
    seg(S([6.74, 6.95, 7.1, 7.2, 7.27, 7.3]), 1.0, tip);
    // wing struts: fuselage lower longeron to the wing at ~35% span
    body.strut(v3(sgn * 0.64, -0.38, -1.78), v3(sgn * 3.15, 1.23, -1.92), 0.11, 0.035, PART.STRUT, v3(0, 0, 1), 10);
    body.strut(v3(sgn * 1.9, 0.44, -1.84), v3(sgn * 1.95, 1.24, -1.4), 0.05, 0.02, PART.STRUT, v3(0, 0, 1), 8); // jury strut
    // nav light housings on the wing tips
    const tipLe = WING.le(sgn * 7.28);
    body.lathe([[0, 0.0], [0.03, 0.045], [0.09, 0.05], [0.13, 0.0]], v3(tipLe.x + sgn * 0.02, tipLe.y + 0.02, tipLe.z + 0.32), sgn < 0 ? PART.NAV_RED : PART.NAV_GREEN, 10);
  }
  // landing light lens in the left wing leading edge
  body.lathe([[0, 0.0], [0.005, 0.07], [0.02, 0.075]], v3(-2.6, 1.26, -2.41), PART.LANDING, 12);
  // horizontal stabiliser (fixed part, 0..0.6 chord) and the vertical fin
  body.loft(surfaceRings([-2.75, -2.55, -1.8, -0.9, 0, 0.9, 1.8, 2.55, 2.75], hstabPlace, 0, 0.6, 0.1, 0, (x) => THREE.MathUtils.smoothstep(Math.abs(x), 2.45, 2.75)), PART.TAIL, { capStart: true, capEnd: true });
  body.loft(surfaceRings([0.72, 1.2, 1.7, 2.2, 2.45, 2.55], finPlace, 0, 0.62, 0.1, 0, (y) => THREE.MathUtils.smoothstep(y, 2.3, 2.55)), PART.TAIL, { capStart: true, capEnd: true });
  // dorsal fillet in front of the fin
  {
    const r0 = [v3(0, 0.96, 2.3), v3(0.035, 0.96, 3.0), v3(0, 0.96, 3.9), v3(-0.035, 0.96, 3.0)];
    const r1 = [v3(0, 1.3, 3.66), v3(0.02, 1.3, 3.8), v3(0, 1.3, 4.0), v3(-0.02, 1.3, 3.8)];
    body.loft([r0, r1], PART.TAIL, { capEnd: true });
  }
  // beacon on top of the fin, tail navigation light
  body.lathe([[0, 0.0], [0.02, 0.04], [0.09, 0.04], [0.11, 0.0]], v3(0, 2.56, 4.62), PART.BEACON, 10);
  body.lathe([[0, 0.0], [0.02, 0.03], [0.06, 0.0]], v3(0, 0.66, 5.08), PART.NAV_WHITE, 8);

  // floats, struts and spreader bars
  for (const sx of [-1, 1]) {
    const cx = sx * 1.35;
    body.loft(FLT_STATIONS.map((z) => floatRing(z, cx)), PART.FLOAT, { capStart: true, capEnd: true });
    // water rudder at the stern
    body.box(v3(cx - 0.012, -2.3, 2.72), v3(cx + 0.012, -2.0, 3.0), PART.DARK);
    // float struts: front and rear legs plus a diagonal
    body.strut(v3(cx, -1.9, -2.85), v3(sx * 0.5, -0.6, -2.72), 0.1, 0.04, PART.STRUT);
    body.strut(v3(cx, -1.9, -0.32), v3(sx * 0.5, -0.6, -0.42), 0.1, 0.04, PART.STRUT);
    body.strut(v3(cx, -1.9, -2.7), v3(sx * 0.52, -0.6, -0.55), 0.07, 0.03, PART.STRUT);
    // cleats on the deck
    body.box(v3(cx - 0.03, -1.9, -4.2), v3(cx + 0.03, -1.86, -4.05), PART.DARK);
    body.box(v3(cx - 0.03, -1.9, 2.2), v3(cx + 0.03, -1.86, 2.35), PART.DARK);
  }
  body.strut(v3(-1.35, -1.88, -2.78), v3(1.35, -1.88, -2.78), 0.09, 0.035, PART.STRUT);
  body.strut(v3(-1.35, -1.88, -0.36), v3(1.35, -1.88, -0.36), 0.09, 0.035, PART.STRUT);
  // bracing wires between the front struts
  body.strut(v3(-1.3, -1.86, -2.8), v3(0.45, -0.66, -2.72), 0.012, 0.012, PART.DARK, v3(0, 0, 1), 4);
  body.strut(v3(1.3, -1.86, -2.8), v3(-0.45, -0.66, -2.72), 0.012, 0.012, PART.DARK, v3(0, 0, 1), 4);

  return body.geometry(38);
}

// control surfaces: geometry in hinge-local coordinates, rest-pose body coordinates kept for the paint
function buildSurface(rings, frame, part) {
  const m = new Mesher();
  const off = frame.origin.clone();
  const local = rings.map((r) => r.map((p) => p.clone().sub(off)));
  m.loft(local, part, { capStart: true, capEnd: true, bodyOffset: off });
  return m.geometry(38);
}

function buildControlSurfaces() {
  const out = {};
  const hingeOnWing = (x) => {
    const st = wingPlace(x);
    return st.le.clone().addScaledVector(st.chordDir, 0.75 * st.chord);
  };
  for (const [name, x0, x1] of [['aileronL', -6.72, -3.2], ['aileronR', 3.2, 6.72], ['flapL', -3.16, -0.8], ['flapR', 0.8, 3.16]]) {
    const xs = [];
    for (let i = 0; i <= 4; i++) xs.push(x0 + ((x1 - x0) * i) / 4);
    const rings = surfaceRings(xs, wingPlace, 0.752, 1.0, 0.14, 0.03);
    const frame = hingeFrame(hingeOnWing(x0), hingeOnWing(x1));
    out[name] = { geo: buildSurface(rings, frame, PART.WING), frame };
  }
  {
    const hinge = (x) => { const st = hstabPlace(x); return st.le.clone().addScaledVector(st.chordDir, 0.6 * st.chord); };
    const rings = surfaceRings([-2.7, -1.8, -0.9, -0.08, 0.08, 0.9, 1.8, 2.7], hstabPlace, 0.605, 1.0, 0.1, 0);
    const frame = hingeFrame(hinge(-2.7), hinge(2.7));
    out.elevator = { geo: buildSurface(rings, frame, PART.TAIL), frame };
  }
  {
    const hinge = (y) => { const st = finPlace(y); return st.le.clone().addScaledVector(st.chordDir, 0.62 * st.chord); };
    const rings = surfaceRings([0.84, 1.3, 1.8, 2.25, 2.48], finPlace, 0.625, 1.0, 0.1, 0);
    const frame = hingeFrame(hinge(0.84), hinge(2.48));
    out.rudder = { geo: buildSurface(rings, frame, PART.TAIL), frame };
  }
  return out;
}

function buildPropeller() {
  const m = new Mesher();
  const hub = v3(0, 0, 0);
  // spinner
  m.lathe([[0.02, 0.245], [-0.08, 0.24], [-0.2, 0.2], [-0.32, 0.13], [-0.42, 0.055], [-0.47, 0.0]], hub, PART.SPINNER, 28);
  // three blades
  const R = 1.32;
  for (let b = 0; b < 3; b++) {
    const rot = (b / 3) * Math.PI * 2;
    const rings = [];
    for (const r of [0.16, 0.24, 0.35, 0.5, 0.7, 0.9, 1.08, 1.2, 1.27, 1.31, R]) {
      const k = r / R;
      const chord = (0.13 + 0.17 * Math.sin(Math.min(1, k * 1.25) * Math.PI) * 0.75) * (r > 1.2 ? 1 - ((r - 1.2) / 0.12) ** 2 * 0.65 : 1);
      const thick = 0.045 * (1 - k) + 0.012;
      const twist = Math.atan(1.9 / (2 * Math.PI * Math.max(r, 0.25)));
      const ring = [];
      const N = 10;
      for (let i = 0; i < N; i++) {
        const th = (i / N) * Math.PI * 2;
        const c = Math.cos(th) * chord * 0.5, t = Math.sin(th) * thick * 0.5 * (Math.cos(th) > 0 ? 0.7 : 1);
        // blade section in the plane of rotation: chord along the tangent, tilted by the twist angle
        const tx = c * Math.cos(twist), tz = c * Math.sin(twist) + t;
        const ang = rot;
        const rx = Math.cos(ang), ry = Math.sin(ang);
        ring.push(v3(rx * r - ry * tx, ry * r + rx * tx, -0.12 + tz));
      }
      rings.push(ring);
    }
    m.loft(rings, PART.BLADE, { capStart: false, capEnd: true });
  }
  return m.geometry(50);
}

function buildInterior() {
  // cabin shell (seen from inside, windows are cut out in the shader)
  const shell = new Mesher();
  const zs = FUS_STATIONS.filter((z) => z >= -3.3 && z <= 0.9);
  shell.loft(zs.map((z) => fuselageRing(z, 40, 0.035)), PART.INTERIOR, { capStart: false, capEnd: true });
  const m = new Mesher();
  // instrument panel + glare shield
  m.box(v3(-0.6, 0.18, -3.12), v3(0.6, 0.58, -2.98), PART.INTERIOR);
  m.box(v3(-0.62, 0.58, -3.2), v3(0.62, 0.63, -2.9), PART.RUBBER);
  // centre console and control yokes
  m.box(v3(-0.1, -0.4, -2.98), v3(0.1, 0.2, -2.7), PART.INTERIOR);
  for (const x of [-0.34, 0.34]) {
    m.strut(v3(x, 0.32, -2.98), v3(x, 0.32, -2.7), 0.045, 0.045, PART.DARK, v3(0, 1, 0), 8);
    m.strut(v3(x - 0.13, 0.36, -2.7), v3(x + 0.13, 0.36, -2.7), 0.035, 0.03, PART.RUBBER, v3(0, 1, 0), 8);
    m.strut(v3(x - 0.13, 0.36, -2.7), v3(x - 0.13, 0.26, -2.7), 0.035, 0.03, PART.RUBBER, v3(0, 0, 1), 8);
    m.strut(v3(x + 0.13, 0.36, -2.7), v3(x + 0.13, 0.26, -2.7), 0.035, 0.03, PART.RUBBER, v3(0, 0, 1), 8);
    // seats
    m.box(v3(x - 0.22, -0.3, -1.95), v3(x + 0.22, -0.18, -1.45), PART.RUBBER);
    m.box(v3(x - 0.22, -0.2, -1.5), v3(x + 0.22, 0.55, -1.38), PART.RUBBER);
  }
  // instrument panel face (separate mesh for the live instrument texture)
  const face = new THREE.PlaneGeometry(1.16, 0.38);
  face.translate(0, 0.38, -2.975);
  return { shell: shell.geometry(60), furniture: m.geometry(40), face };
}

// --- paint -------------------------------------------------------------------------------------------
const PAINT_PARS = /* glsl */ `
varying vec3 vB;
varying float vPart;
uniform float uNav;
uniform float uStrobe;
uniform float uBeacon;
uniform float uLanding;
uniform float uInterior;
float pRough = 0.35, pMetal = 0.0, pClear = 1.0;
vec3 pEmis = vec3(0.0);
float sdRect(vec2 p, vec2 lo, vec2 hi, float r) {
  vec2 c = (lo + hi) * 0.5, h = (hi - lo) * 0.5 - r;
  vec2 q = abs(p - c) - h;
  return length(max(q, 0.0)) + min(max(q.x, q.y), 0.0) - r;
}
float aaStep(float d) { float fw = max(fwidth(d), 1e-4); return 1.0 - smoothstep(-fw, fw, d); }
float lineAt(float v, float at, float w) { float fw = max(fwidth(v), 1e-4) * 0.75; return 1.0 - smoothstep(w - fw, w + fw, abs(v - at)); }
// windows: 1 inside the glass, (signed distance in d)
float windowMask(vec3 b, out float dist) {
  float side = abs(b.x);
  vec2 p = vec2(b.z, b.y);
  float d = 10.0;
  // windscreen (sloped front, wraps around the front corners)
  float ws = sdRect(p, vec2(-3.24, 0.67), vec2(-2.5, 1.12), 0.05);
  d = min(d, ws);
  if (side > 0.42) {
    d = min(d, sdRect(p, vec2(-2.42, 0.3), vec2(-1.58, 1.05), 0.08));
    d = min(d, sdRect(p, vec2(-1.42, 0.34), vec2(-0.55, 1.0), 0.08));
    d = min(d, sdRect(p, vec2(-0.4, 0.38), vec2(0.42, 0.97), 0.1));
  }
  // centre post of the windscreen
  if (ws < 0.0 && abs(b.x) < 0.022 && side < 0.6) d = max(d, 0.02 - abs(b.x));
  dist = d;
  return aaStep(d);
}
`;

const PAINT_MAP = /* glsl */ `
{
  vec3 b = vB;
  int part = int(vPart + 0.5);
  vec3 white = vec3(0.8, 0.79, 0.76);
  vec3 teal = vec3(0.006, 0.105, 0.13);
  vec3 orange = vec3(0.78, 0.2, 0.035);
  vec3 col = white;
  pRough = 0.3; pMetal = 0.0; pClear = 1.0;
  float panel = 0.0;
  if (part == 0) {
    // --- fuselage
    float yc = 0.08 + 0.1 * smoothstep(-1.0, 5.0, b.z);
    float band = aaStep(abs(b.y - yc) - 0.085);
    float pin = aaStep(abs(b.y - (yc - 0.125)) - 0.017);
    col = mix(col, teal, band);
    col = mix(col, orange, pin);
    // cowling: teal with an orange nose ring, black anti-glare panel on top
    float cowl = aaStep(b.z + 3.27);
    col = mix(col, teal, cowl);
    col = mix(col, orange, aaStep(b.z + 4.42) * aaStep(-(b.z + 4.62)));
    float glare = cowl * aaStep(-(b.z + 3.95)) * aaStep(0.3 - abs(b.x)) * aaStep(-(b.y - 0.5));
    col = mix(col, vec3(0.015), glare);
    pRough = mix(pRough, 0.75, glare);
    // light grey belly
    col = mix(col, vec3(0.5, 0.51, 0.5), aaStep(b.y + 0.47) * (1.0 - cowl));
    // panel lines (stations, the door, a longeron line on the tail cone)
    for (int i = 0; i < 7; i++) {
      float zs = i == 0 ? -3.3 : i == 1 ? -2.48 : i == 2 ? -1.5 : i == 3 ? 0.55 : i == 4 ? 1.8 : i == 5 ? 3.0 : 4.15;
      panel = max(panel, lineAt(b.z, zs, 0.006));
    }
    float door = sdRect(vec2(b.z, b.y), vec2(-2.46, -0.36), vec2(-1.52, 1.1), 0.06);
    if (abs(b.x) > 0.4) panel = max(panel, lineAt(door, 0.0, 0.006));
    panel = max(panel, lineAt(b.y, -0.3, 0.005) * step(0.6, b.z));
    // handle
    if (b.x < -0.4) col = mix(col, vec3(0.05), aaStep(sdRect(vec2(b.z, b.y), vec2(-1.72, 0.13), vec2(-1.6, 0.16), 0.01)));
    // exhaust soot on the right side and dirt along the belly
    float soot = smoothstep(0.35, 0.6, b.x) * smoothstep(-3.4, -3.0, b.z) * (1.0 - smoothstep(-3.0, 1.2, b.z)) * smoothstep(-0.65, -0.35, b.y) * (1.0 - smoothstep(-0.25, 0.25, b.y));
    col *= 1.0 - 0.6 * soot;
    pRough = mix(pRough, 0.7, soot);
    col *= 1.0 - 0.18 * smoothstep(-0.35, -0.62, b.y);
  } else if (part == 1) {
    // --- wing: white with teal tips and an orange pinstripe
    float ax = abs(b.x);
    col = mix(col, teal, aaStep(6.52 - ax));
    col = mix(col, orange, aaStep(abs(ax - 6.43) - 0.035));
    for (int i = 1; i < 11; i++) panel = max(panel, lineAt(ax, 0.62 * float(i), 0.004));
    panel *= step(0.78, ax);
  } else if (part == 2) {
    // --- tail: teal fin with an orange band, stabiliser tips
    bool fin = abs(b.x) < 0.3 && b.y > 0.82;
    if (fin) {
      col = teal;
      col = mix(col, orange, aaStep(abs(b.y - 1.62) - 0.06));
    } else {
      col = mix(col, teal, aaStep(2.3 - abs(b.x)));
    }
  } else if (part == 3) {
    // --- floats: aluminium, wet and stained below the waterline, inspection hatches on the deck
    col = vec3(0.56, 0.57, 0.58);
    pMetal = 0.85; pRough = 0.42; pClear = 0.0;
    float wet = smoothstep(-2.22, -2.32, b.y);
    col = mix(col, vec3(0.16, 0.18, 0.16), wet * 0.8);
    pRough = mix(pRough, 0.25, wet);
    float fx = abs(b.x) - 1.35;
    for (int i = 0; i < 5; i++) {
      float hz = -3.6 + float(i) * 1.25;
      float h = length(vec2(fx, b.z - hz)) - 0.085;
      col = mix(col, col * 0.45, lineAt(h, 0.0, 0.008) * step(-1.95, b.y));
    }
    // a teal stripe along the float sides
    col = mix(col, teal, aaStep(abs(b.y + 2.02) - 0.03) * step(0.3, abs(fx)));
  } else if (part == 4) {
    col = vec3(0.7, 0.7, 0.68);
    pRough = 0.38;
  } else if (part == 5) {
    // --- propeller blades: black, yellow tips
    float r = length(b.xy);
    col = vec3(0.015);
    pRough = 0.55; pClear = 0.3;
    col = mix(col, vec3(0.85, 0.55, 0.01), aaStep(1.22 - r));
  } else if (part == 6) {
    col = vec3(0.92, 0.93, 0.95);
    pMetal = 1.0; pRough = 0.16; pClear = 0.0;
  } else if (part == 7) {
    col = vec3(0.05, 0.042, 0.038);
    pMetal = 0.6; pRough = 0.55; pClear = 0.0;
  } else if (part >= 8 && part <= 12) {
    col = vec3(0.04);
    pRough = 0.08; pClear = 1.0;
    if (part == 8) pEmis = vec3(1.0, 0.04, 0.02) * (60.0 * uNav + 400.0 * uStrobe);
    if (part == 9) pEmis = vec3(0.05, 1.0, 0.25) * (60.0 * uNav + 400.0 * uStrobe);
    if (part == 10) pEmis = vec3(1.0, 0.95, 0.85) * (45.0 * uNav + 300.0 * uStrobe);
    if (part == 11) pEmis = vec3(1.0, 0.05, 0.02) * 140.0 * uBeacon;
    if (part == 12) pEmis = vec3(1.0, 0.94, 0.85) * 120.0 * uLanding;
  } else if (part == 13) {
    col = vec3(0.075, 0.07, 0.065);
    pRough = 0.92; pClear = 0.0;
  } else if (part == 15) {
    col = vec3(0.02);
    pRough = 0.8; pClear = 0.0;
  }
  // glass
  if (part == 0 || part == 13) {
    float wd;
    float win = windowMask(b, wd);
    if (part == 13) {
      if (win > 0.5) discard;
    } else {
      // rubber frame around the glass
      col = mix(col, vec3(0.02), lineAt(wd, 0.0, 0.012));
      col = mix(col, vec3(0.012, 0.016, 0.02), win);
      pRough = mix(pRough, 0.04, win);
      pClear = mix(pClear, 0.0, win);
    }
  }
  col *= 1.0 - 0.45 * panel;
  diffuseColor.rgb = col;
}
`;

export class SeaplaneModel {
  constructor(env) {
    this.group = new THREE.Group();
    this.group.name = 'seaplane';
    this.uniforms = {
      uNav: { value: 1 },
      uStrobe: { value: 0 },
      uBeacon: { value: 0 },
      uLanding: { value: 0 },
      uInterior: { value: 0 },
    };
    const mat = new THREE.MeshPhysicalMaterial({ color: 0xffffff, roughness: 0.3, metalness: 0, clearcoat: 0.7, clearcoatRoughness: 0.12 });
    patchMaterial(mat, env, {
      key: 'seaplane',
      uniforms: this.uniforms,
      onCompile: (shader) => {
        shader.vertexShader = shader.vertexShader
          .replace('#include <common>', '#include <common>\nattribute vec3 aBody;\nattribute float aPart;\nvarying vec3 vB;\nvarying float vPart;')
          .replace('#include <begin_vertex>', '#include <begin_vertex>\nvB = aBody;\nvPart = aPart;');
        shader.fragmentShader = shader.fragmentShader
          .replace('#include <common>', '#include <common>\n' + PAINT_PARS)
          .replace('#include <map_fragment>', PAINT_MAP)
          .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = pRough;')
          .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = pMetal;')
          .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = pEmis;')
          .replace('#include <lights_physical_fragment>', '#include <lights_physical_fragment>\n#ifdef USE_CLEARCOAT\n  material.clearcoat *= pClear;\n#endif');
      },
    });
    this.material = mat;
    // the cabin shell is seen from inside: same shader, back faces
    const interiorMat = mat.clone();
    interiorMat.defines = { ...mat.defines };
    interiorMat.side = THREE.BackSide;
    interiorMat.onBeforeCompile = mat.onBeforeCompile;
    interiorMat.customProgramCacheKey = () => 'seaplane-in';
    this.interiorMat = interiorMat;

    const mesh = (geo, m = mat) => {
      const o = new THREE.Mesh(geo, m);
      o.castShadow = true;
      o.receiveShadow = true;
      return o;
    };
    this.body = mesh(buildAirframe());
    this.group.add(this.body);

    this.surfaces = {};
    const cs = buildControlSurfaces();
    for (const [name, { geo, frame }] of Object.entries(cs)) {
      const pivot = new THREE.Group();
      pivot.position.copy(frame.origin);
      const o = mesh(geo);
      pivot.add(o);
      this.group.add(pivot);
      this.surfaces[name] = { pivot, axis: frame.axis.clone() };
    }

    // propeller
    this.prop = new THREE.Group();
    this.prop.position.set(0, 0.08, -4.72);
    this.blades = mesh(buildPropeller());
    this.prop.add(this.blades);
    this.group.add(this.prop);
    this.propAngle = 0;

    // cockpit interior (shown in the cockpit view)
    const inside = buildInterior();
    this.interior = new THREE.Group();
    const shell = new THREE.Mesh(inside.shell, interiorMat);
    shell.receiveShadow = true;
    this.interior.add(shell);
    const furniture = new THREE.Mesh(inside.furniture, mat);
    furniture.receiveShadow = true;
    this.interior.add(furniture);
    this.panelCanvas = document.createElement('canvas');
    this.panelCanvas.width = 768; this.panelCanvas.height = 256;
    this.panelTex = new THREE.CanvasTexture(this.panelCanvas);
    this.panelTex.colorSpace = THREE.SRGBColorSpace;
    this.panelTex.anisotropy = 4;
    const faceMat = new THREE.MeshStandardMaterial({ map: this.panelTex, roughness: 0.55, metalness: 0, emissiveMap: this.panelTex, emissive: new THREE.Color(0.25, 0.25, 0.25) });
    patchMaterial(faceMat, env, { key: 'seaplane-panel' });
    this.panelFace = new THREE.Mesh(inside.face, faceMat);
    this.interior.add(this.panelFace);
    this.interior.visible = false;
    this.group.add(this.interior);
    this._panelT = 0;
    this._q = new THREE.Quaternion();
  }

  setInterior(on) {
    this.interior.visible = on;
    this.uniforms.uInterior.value = on ? 1 : 0;
  }

  // state: { elevator, aileron, rudder, flaps (0..1), rpm (0..1), engineOn, dt, time, night }
  animate(s) {
    const S = this.surfaces;
    const rot = (name, ang) => { const e = S[name]; e.pivot.quaternion.setFromAxisAngle(e.axis, ang); };
    // positive aileron command = roll right: right aileron up, left aileron down
    // hinge axes all point to +X (or up for the rudder); a positive angle moves the trailing edge
    // down (or to the right for the rudder)
    rot('aileronL', s.aileron * 0.33);
    rot('aileronR', -s.aileron * 0.33);
    rot('flapL', s.flaps * 0.6);
    rot('flapR', s.flaps * 0.6);
    rot('elevator', -s.elevator * 0.42);
    rot('rudder', s.rudder * 0.4);
    // propeller: visibly turning blades at low rpm, motion blurred disc (drawn by the effects) above
    const rpm = s.rpm;
    const omega = rpm > 0.001 ? (6 + rpm * 210) : 0;
    this.propAngle = (this.propAngle + omega * s.dt) % (Math.PI * 2);
    this.prop.rotation.z = this.propAngle;
    this.blades.visible = rpm < 0.12;
    // lights
    const t = s.time;
    const strobe = (t % 1.3) < 0.06 || ((t % 1.3) > 0.16 && (t % 1.3) < 0.2) ? 1 : 0;
    this.uniforms.uStrobe.value = s.engineOn ? strobe : 0;
    this.uniforms.uBeacon.value = s.engineOn ? Math.max(0, Math.sin(t * 5.2)) ** 6 : 0;
    this.uniforms.uNav.value = s.engineOn ? 1 : 0.0;
    this.uniforms.uLanding.value = s.landingLight ? 1 : 0;
  }

  // live instruments for the cockpit view
  drawPanel(tel, rpm, time) {
    if (!this.interior.visible) return;
    if (time - this._panelT < 1 / 15) return;
    this._panelT = time;
    const c = this.panelCanvas.getContext('2d');
    const W = c.canvas.width, H = c.canvas.height;
    c.fillStyle = '#16181a';
    c.fillRect(0, 0, W, H);
    const gauge = (cx, cy, r, draw) => {
      c.save();
      c.translate(cx, cy);
      c.fillStyle = '#050607';
      c.beginPath(); c.arc(0, 0, r, 0, Math.PI * 2); c.fill();
      c.strokeStyle = '#3a3d40'; c.lineWidth = 4; c.stroke();
      draw(r);
      c.restore();
    };
    const ticks = (r, n, a0, a1) => {
      c.strokeStyle = '#d9d4c8'; c.lineWidth = 2;
      for (let i = 0; i <= n; i++) {
        const a = a0 + ((a1 - a0) * i) / n;
        c.beginPath(); c.moveTo(Math.cos(a) * r * 0.78, Math.sin(a) * r * 0.78); c.lineTo(Math.cos(a) * r * 0.92, Math.sin(a) * r * 0.92); c.stroke();
      }
    };
    const needle = (r, a, col = '#f2efe6') => {
      c.strokeStyle = col; c.lineWidth = 4; c.lineCap = 'round';
      c.beginPath(); c.moveTo(0, 0); c.lineTo(Math.cos(a) * r * 0.8, Math.sin(a) * r * 0.8); c.stroke();
    };
    const label = (txt, y) => { c.fillStyle = '#9a968c'; c.font = '600 15px Inter, sans-serif'; c.textAlign = 'center'; c.fillText(txt, 0, y); };
    const r = 92, y = 128;
    // airspeed (km/h)
    gauge(110, y, r, (R) => {
      const a0 = -Math.PI * 0.75, a1 = Math.PI * 0.75;
      // green arc
      c.strokeStyle = '#2f8f4e'; c.lineWidth = 7; c.beginPath(); c.arc(0, 0, R * 0.86, -Math.PI / 2 + a0 + (a1 - a0) * 0.3, -Math.PI / 2 + a0 + (a1 - a0) * 0.8); c.stroke();
      ticks(R, 12, -Math.PI / 2 + a0, -Math.PI / 2 + a1);
      needle(R, -Math.PI / 2 + a0 + (a1 - a0) * Math.min(1, tel.ias * 3.6 / 300));
      label('KM/H', 40);
    });
    // attitude
    gauge(300, y, r, (R) => {
      c.save();
      c.beginPath(); c.arc(0, 0, R * 0.9, 0, Math.PI * 2); c.clip();
      c.rotate(-tel.bank);
      const py = tel.pitch * 180 / Math.PI * 2.2;
      c.fillStyle = '#2f6fa8'; c.fillRect(-R * 2, -R * 2 + py, R * 4, R * 2);
      c.fillStyle = '#7a5530'; c.fillRect(-R * 2, py, R * 4, R * 2);
      c.strokeStyle = '#fff'; c.lineWidth = 2;
      c.beginPath(); c.moveTo(-R, py); c.lineTo(R, py); c.stroke();
      for (const p of [-20, -10, 10, 20]) { c.beginPath(); c.moveTo(-18, py - p * 2.2); c.lineTo(18, py - p * 2.2); c.stroke(); }
      c.restore();
      c.strokeStyle = '#f2b13a'; c.lineWidth = 5;
      c.beginPath(); c.moveTo(-46, 0); c.lineTo(-14, 0); c.lineTo(0, 10); c.lineTo(14, 0); c.lineTo(46, 0); c.stroke();
    });
    // altimeter (m)
    gauge(490, y, r, (R) => {
      ticks(R, 10, -Math.PI / 2, Math.PI * 1.5 - 0.0001);
      const alt = Math.max(0, tel.alt);
      needle(R, -Math.PI / 2 + ((alt % 1000) / 1000) * Math.PI * 2);
      c.strokeStyle = '#d9d4c8'; c.lineWidth = 6; c.beginPath(); c.moveTo(0, 0);
      const a2 = -Math.PI / 2 + ((alt % 10000) / 10000) * Math.PI * 2; c.lineTo(Math.cos(a2) * R * 0.45, Math.sin(a2) * R * 0.45); c.stroke();
      label(`${Math.round(alt)} M`, 44);
    });
    // tachometer
    gauge(670, y, r * 0.85, (R) => {
      const a0 = -Math.PI * 0.75, a1 = Math.PI * 0.75;
      ticks(R, 8, -Math.PI / 2 + a0, -Math.PI / 2 + a1);
      needle(R, -Math.PI / 2 + a0 + (a1 - a0) * rpm, '#f2b13a');
      label('RPM', 36);
    });
    this.panelTex.needsUpdate = true;
  }

  // walkable float decks (for stepping onto the parked aircraft): local test
  static floatDeckAt(lx, lz) {
    for (const cx of [-1.35, 1.35]) {
      if (Math.abs(lx - cx) < 0.3 && lz > -4.5 && lz < 2.5) return FLT.deck(lz);
    }
    return -Infinity;
  }
}

// geometry builders (exposed for headless checks)
export const _builders = { buildAirframe, buildControlSurfaces, buildPropeller, buildInterior };
