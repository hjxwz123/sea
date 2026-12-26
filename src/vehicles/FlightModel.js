// Six-degree-of-freedom flight model of a single-engine floatplane (bush plane on amphibious-style floats).
//
//  * aerodynamics from classic stability derivatives (lift curve with a smooth stall, induced drag,
//    sideslip, roll / pitch / yaw damping, dihedral effect, weathercock stability, adverse yaw)
//  * propeller thrust limited by power and static thrust, engine spool lag, slipstream over the tail
//    (gives the elevator and rudder some authority while taxiing)
//  * floats: per-segment buoyancy on the real (shared) ocean swell, planing resistance with the
//    characteristic "hump", keel side force and water rudders
//  * ground contact: spring/damper with friction (beaching), and crash detection
//
// Body axes: +X right wing, +Y up, -Z forward (nose). Angular velocity is stored in body axes.
import * as THREE from 'three';

const G = 9.81, RHO0 = 1.225, RHO_W = 1025;

export const SPEC = {
  mass: 2000,
  // moments of inertia about the body axes (kg m^2)
  Ipitch: 5600, Iyaw: 8800, Iroll: 4800,
  S: 24.0, b: 14.6, c: 1.65,
  power: 345e3, staticThrust: 11500, propEff: 0.8, propDisc: 5.47,
  CL0: 0.26, CLa: 5.0, CLmax: 1.45, CLmaxFlaps: 0.5, CLflaps: 0.3, CLq: 3.8, CLde: 0.3,
  CD0: 0.043, k: 0.048, CDflaps: 0.04,
  CYb: -0.5, CYdr: 0.16,
  Clb: -0.1, Clp: -0.52, Clr: 0.1, Clda: 0.26,
  Cm0: 0.03, Cma: -1.15, Cmq: -17, Cmde: 1.15, CmFlaps: -0.04,
  Cnb: 0.09, Cnr: -0.17, Cnp: -0.03, Cndr: 0.08, Cnda: -0.012,
  maxE: 0.42, maxA: 0.33, maxR: 0.4,
  ceilingStart: 1330, ceilingEnd: 1500,
};

// Contact points in body coordinates. Float keel segments (type 0) carry buoyancy and planing loads;
// structure points (type 1: wing tips, nose, tail, belly) only touch on a mishap.
const FLOAT_X = 1.35;
const KEEL = [[-4.45, -2.3], [-3.15, -2.52], [-1.85, -2.55], [-0.55, -2.55], [0.75, -2.45], [2.1, -2.26]];
export const CONTACTS = [];
for (const sx of [-1, 1]) {
  for (const [z, y] of KEEL) CONTACTS.push({ p: new THREE.Vector3(sx * FLOAT_X, y, z), type: 0, area: 0.64 * 1.3, hmax: 0.6, stern: z > 1.5 });
}
for (const [x, y, z] of [[-7.3, 1.3, -1.5], [7.3, 1.3, -1.5], [0, 0.25, -5.15], [0, 0.42, 5.05], [0, 2.55, 5.2], [0, -0.62, -1.2], [-2.7, 0.75, 4.7], [2.7, 0.75, 4.7]]) {
  CONTACTS.push({ p: new THREE.Vector3(x, y, z), type: 1, area: 0.25, hmax: 0.3, stern: false });
}

const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);
const smoothstep = (e0, e1, x) => { const t = clamp((x - e0) / (e1 - e0), 0, 1); return t * t * (3 - 2 * t); };
const approach = (v, target, maxDelta) => (Math.abs(target - v) <= maxDelta ? target : v + Math.sign(target - v) * maxDelta);

const _qInv = new THREE.Quaternion(), _dq = new THREE.Quaternion();
const _right = new THREE.Vector3(), _up = new THREE.Vector3(), _fwd = new THREE.Vector3();
const _rel = new THREE.Vector3(), _vb = new THREE.Vector3(), _vdir = new THREE.Vector3();
const _lift = new THREE.Vector3(), _side = new THREE.Vector3(), _F = new THREE.Vector3(), _Fc = new THREE.Vector3();
const _tauW = new THREE.Vector3(), _tauB = new THREE.Vector3(), _omegaW = new THREE.Vector3();
const _rw = new THREE.Vector3(), _pw = new THREE.Vector3(), _vi = new THREE.Vector3(), _fi = new THREE.Vector3(), _tmp = new THREE.Vector3();
const _axis = new THREE.Vector3(), _local = new THREE.Vector3();
const _wave = [0, 0];

export class FlightModel {
  constructor(spec = SPEC) {
    this.spec = spec;
    this.pos = new THREE.Vector3();
    this.vel = new THREE.Vector3();
    this.quat = new THREE.Quaternion();
    this.omega = new THREE.Vector3();
    this.wind = new THREE.Vector3();
    this.engine = 0;           // actual power setting (spools toward the throttle)
    this.flaps = 0;            // actual flap extension 0..1
    this.surf = { e: 0, a: 0, r: 0 }; // actual control surface positions (-1..1)
    this.crashed = false;
    this.crashReason = '';
    // per-frame contact environment
    this.cGround = new Float64Array(CONTACTS.length).fill(-1e9);
    this.cBed = new Float64Array(CONTACTS.length).fill(-1e9);
    this.contactsActive = false;
    // telemetry
    this.t = {
      alpha: 0, beta: 0, tas: 0, ias: 0, vs: 0, agl: 1e9, gload: 1, stall: 0, aStall: 0.2,
      onWater: false, onGround: false, wetFloats: 0, planing: 0, waterSpeed: 0, thrust: 0, rho: RHO0,
      heading: 0, pitch: 0, bank: 0, ceiling: 1, groundY: -1e9, surfaceY: 0,
    };
    this.events = []; // { type: 'touchdown' | 'splash', speed }
    this._wasWet = false;
  }

  reset({ x, y, z, yaw = 0, pitch = 0, speed = 0, engine = 0 }) {
    this.pos.set(x, y, z);
    this.quat.setFromEuler(new THREE.Euler(pitch, yaw, 0, 'YXZ'));
    _fwd.set(0, 0, -1).applyQuaternion(this.quat);
    this.vel.copy(_fwd).multiplyScalar(speed);
    this.omega.set(0, 0, 0);
    this.engine = engine;
    this.flaps = speed < 45 ? 0.5 : 0;
    this.surf.e = this.surf.a = this.surf.r = 0;
    this.crashed = false;
    this.crashReason = '';
    this.events.length = 0;
    this._wasWet = false;
  }

  /**
   * Queries the terrain once per frame for every contact point (cheap enough, and the plane moves
   * well under a metre per frame when it is anywhere near the ground).
   * env.ground(x, z): highest solid surface (terrain, boulders, structures); env.bed(x, z): sea bed.
   */
  prepare(env) {
    const under = env.ground(this.pos.x, this.pos.z);
    const bed = env.bed(this.pos.x, this.pos.z);
    const surface = Math.max(under, bed < 0 ? 0 : -1e9);
    this.t.groundY = under;
    this.t.surfaceY = surface;
    this.t.agl = this.pos.y - Math.max(under, bed < 0 ? 0 : under) - 2.4;
    this.contactsActive = this.t.agl < 60;
    if (!this.contactsActive) return;
    for (let i = 0; i < CONTACTS.length; i++) {
      _pw.copy(CONTACTS[i].p).applyQuaternion(this.quat).add(this.pos);
      this.cGround[i] = env.ground(_pw.x, _pw.z);
      this.cBed[i] = env.bed(_pw.x, _pw.z);
    }
  }

  // controls: { elevator, aileron, rudder (-1..1, + = nose up / roll right / yaw right), throttle 0..1, flaps 0..1 }
  step(dt, controls, env) {
    if (this.crashed) return;
    this._dt = dt;
    this.prepare(env);
    const n = Math.max(1, Math.ceil(dt / (1 / 120)));
    const h = dt / n;
    for (let i = 0; i < n && !this.crashed; i++) this._substep(h, controls, env);
    this._telemetry();
  }

  _substep(h, c, env) {
    const S = this.spec;
    const q = this.quat, w = this.omega;
    _qInv.copy(q).invert();
    _right.set(1, 0, 0).applyQuaternion(q);
    _up.set(0, 1, 0).applyQuaternion(q);
    _fwd.set(0, 0, -1).applyQuaternion(q);

    // --- actuators
    this.surf.e = approach(this.surf.e, clamp(c.elevator, -1, 1), h * 5);
    this.surf.a = approach(this.surf.a, clamp(c.aileron, -1, 1), h * 6);
    this.surf.r = approach(this.surf.r, clamp(c.rudder, -1, 1), h * 4);
    this.flaps = approach(this.flaps, clamp(c.flaps, 0, 1), h * 0.35);
    this.engine += (clamp(c.throttle, 0, 1) - this.engine) * (1 - Math.exp(-h / 0.75));

    // --- air data
    _rel.copy(this.vel).sub(this.wind);
    const V = _rel.length();
    _vb.copy(_rel).applyQuaternion(_qInv);
    const u = -_vb.z, vSide = _vb.x, wUp = _vb.y;
    const alpha = V > 0.3 ? Math.atan2(-wUp, u) : 0;
    const beta = V > 0.3 ? Math.asin(clamp(vSide / V, -1, 1)) : 0;
    const rho = RHO0 * Math.exp(-Math.max(this.pos.y, 0) / 8500);
    const qd = 0.5 * rho * V * V;
    const Vn = Math.max(V, 10);
    const p = -w.z, qr = w.x, r = -w.y; // roll right, pitch up, yaw right
    const phat = (p * S.b) / (2 * Vn), qhat = (qr * S.c) / (2 * Vn), rhat = (r * S.b) / (2 * Vn);
    const de = this.surf.e * S.maxE, da = this.surf.a * S.maxA, dr = this.surf.r * S.maxR;

    // --- coefficients
    const fl = this.flaps;
    const CLmax = S.CLmax + S.CLmaxFlaps * fl;
    const CL0 = S.CL0 + S.CLflaps * fl;
    const aStall = (CLmax - CL0) / S.CLa;
    const aStallN = (0.8 * S.CLmax + CL0) / S.CLa;
    const sPos = smoothstep(aStall - 0.01, aStall + 0.14, alpha);
    const sNeg = smoothstep(aStallN - 0.01, aStallN + 0.14, -alpha);
    const stall = Math.max(sPos, sNeg);
    const CLlin = clamp(CL0 + S.CLa * alpha, -0.8 * S.CLmax, CLmax);
    const CLfp = 1.05 * Math.sin(2 * alpha);
    const CL = CLlin + (CLfp - CLlin) * stall + S.CLq * qhat + S.CLde * de;
    const sa = Math.sin(alpha);
    const CD = S.CD0 + S.CDflaps * fl + S.k * CL * CL + stall * 1.15 * sa * sa + 0.55 * beta * beta;
    const CY = S.CYb * beta + S.CYdr * dr;

    // --- forces (world)
    _F.set(0, 0, 0);
    if (V > 0.05) {
      _vdir.copy(_rel).multiplyScalar(1 / V);
      _lift.crossVectors(_right, _vdir);
      const ll = _lift.length();
      if (ll > 1e-4) _lift.multiplyScalar(1 / ll); else _lift.copy(_up);
      _side.crossVectors(_vdir, _lift);
      const qS = qd * S.S;
      _F.addScaledVector(_lift, qS * CL).addScaledVector(_vdir, -qS * CD).addScaledVector(_side, qS * CY);
    }
    // thrust (power limited, fading near the cloud base: the service ceiling of this little aircraft)
    const sigma = rho / RHO0;
    const ceiling = 1 - smoothstep(S.ceilingStart, S.ceilingEnd, this.pos.y);
    const Tmax = Math.min(S.staticThrust, (S.propEff * S.power * sigma) / Math.max(u, 1));
    const T = this.engine * Tmax * (0.15 + 0.85 * ceiling);
    _F.addScaledVector(_fwd, T);
    _F.y -= S.mass * G;
    if (ceiling < 1) _F.y -= (1 - ceiling) * S.mass * G * 0.35; // sink in the turbulent air under the cloud deck
    this._thrust = T;

    // --- aerodynamic moments (aero conventions), slipstream boosts the tail surfaces
    const qTail = qd + (0.5 * T) / S.propDisc;
    const alphaM = clamp(alpha, -0.7, 0.7);
    const Cl = S.Clb * beta + S.Clp * phat + S.Clr * rhat + S.Clda * da;
    const Cm = S.Cm0 + S.Cma * alphaM + S.Cmq * qhat + S.CmFlaps * fl;
    const Cn = S.Cnb * beta + S.Cnr * rhat + S.Cnp * phat + S.Cnda * da;
    const Lm = qd * S.S * S.b * Cl;
    const Mm = qd * S.S * S.c * Cm + qTail * S.S * S.c * S.Cmde * de * 0.92;
    const Nm = qd * S.S * S.b * Cn + qTail * S.S * S.b * S.Cndr * dr * 0.9;
    _tauB.set(Mm, -Nm, -Lm);
    // small mechanical damping (keeps a parked aircraft from rocking forever)
    _tauB.x -= w.x * 900; _tauB.y -= w.y * 900; _tauB.z -= w.z * 900;

    // --- contacts
    _tauW.set(0, 0, 0);
    let wet = 0, loadW = 0, onGround = false, planing = 0;
    _omegaW.copy(w).applyQuaternion(q);
    if (this.contactsActive) {
      const t = env.time;
      for (let i = 0; i < CONTACTS.length; i++) {
        const ct = CONTACTS[i];
        _rw.copy(ct.p).applyQuaternion(q);
        _pw.copy(_rw).add(this.pos);
        _vi.crossVectors(_omegaW, _rw).add(this.vel);
        _fi.set(0, 0, 0);
        const bed = this.cBed[i];
        // --- water
        if (bed < -0.05) {
          env.wave(_pw.x, _pw.z, t, -bed, _wave);
          const d = _wave[0] - _pw.y;
          if (d > 0) {
            const dm = Math.min(d, ct.hmax);
            const sub = dm / ct.hmax;
            const vy = _vi.y - _wave[1];
            let Fn = RHO_W * G * ct.area * dm - 1350 * vy * sub * (ct.type === 0 ? 1 : 0.5);
            if (Fn < 0) Fn = 0;
            const ul = _vi.dot(_fwd), vl = _vi.dot(_right);
            const sp = Math.abs(ul);
            if (ct.type === 0) {
              wet++;
              loadW += Fn;
              // planing resistance: rises to the hump, then falls once the floats run on the step
              const mu = 0.028 + 0.12 * Math.exp(-(((sp - 8.5) / 4.5) ** 2)) + 0.02 * smoothstep(0, 3, sp);
              const Fl = -Math.sign(ul) * (Fn * mu * smoothstep(0, 0.8, sp) + 4 * ul * ul * sub);
              // keel side force: firm at taxi speed, limited once planing (directional control is aerodynamic then)
              const latMax = 0.85 - 0.5 * smoothstep(4, 16, sp);
              const Fs = -Fn * clamp(vl * 0.6, -latMax, latMax) - 150 * vl * sub;
              _fi.addScaledVector(_fwd, Fl).addScaledVector(_right, Fs);
              planing += smoothstep(6, 14, sp);
              // water rudders at the float sterns (retracted above taxi speed)
              if (ct.stern) {
                const k = 1 - smoothstep(6, 11, sp);
                _fi.addScaledVector(_right, -this.surf.r * Fn * 0.35 * k * smoothstep(0, 1.5, sp) * Math.sign(ul || 1));
              }
            } else {
              // something other than a float is in the water: heavy drag
              _fi.addScaledVector(_vi, -900 * sub);
              if (_vi.length() > 11) this._crash(i < 14 ? 'A wing tip caught the water' : 'The aircraft nosed into the water');
            }
            _fi.y += Fn;
            if (ct.type === 0 && vy < -6.5) this._crash('Hard landing on the water');
          }
        }
        // --- solid ground
        const g = this.cGround[i];
        if (_pw.y < g) {
          const pen = g - _pw.y;
          let Fn = 140000 * pen - 9000 * _vi.y;
          if (Fn < 0) Fn = 0;
          const vh = Math.hypot(_vi.x, _vi.z);
          const mu = 0.5;
          if (vh > 1e-4) {
            const k = mu * Fn * smoothstep(0, 0.4, vh) / vh;
            _fi.x -= _vi.x * k; _fi.z -= _vi.z * k;
          }
          _fi.y += Fn;
          onGround = true;
          const impact = -_vi.y;
          if (ct.type === 1 && (_vi.length() > 3.5 || pen > 0.4)) this._crash('Collision with the ground');
          else if (ct.type === 0 && (impact > 4.2 || vh > 24)) this._crash(vh > 24 ? 'The floats hit the ground at speed' : 'Hard landing');
        }
        if (_fi.lengthSq() > 0) {
          _F.add(_fi);
          _tmp.crossVectors(_rw, _fi);
          _tauW.add(_tmp);
        }
      }
    }
    if (this.crashed) return;
    // contact torques into body axes
    _tauW.applyQuaternion(_qInv);
    _tauB.add(_tauW);

    // --- integrate (semi-implicit Euler)
    this.vel.addScaledVector(_F, h / S.mass);
    this.pos.addScaledVector(this.vel, h);
    w.x += (_tauB.x / S.Ipitch) * h;
    w.y += (_tauB.y / S.Iyaw) * h;
    w.z += (_tauB.z / S.Iroll) * h;
    const wl = w.length();
    if (wl > 1e-9) {
      _axis.copy(w).multiplyScalar(1 / wl);
      _dq.setFromAxisAngle(_axis, wl * h);
      q.multiply(_dq).normalize();
    }

    // --- bookkeeping for telemetry / effects
    this._alpha = alpha; this._beta = beta; this._V = V; this._rho = rho; this._stall = sPos; this._aStall = aStall;
    this._wet = wet; this._loadW = loadW; this._onGround = onGround; this._planing = wet ? planing / wet : 0;
    // specific force along the body up axis (load factor felt by the pilot)
    _tmp.copy(_F); _tmp.y += S.mass * G;
    this._g = _tmp.dot(_up) / (S.mass * G);
    this._ceiling = ceiling;
    const isWet = wet > 0;
    if (isWet && !this._wasWet) this.events.push({ type: 'touchdown', speed: Math.hypot(this.vel.x, this.vel.z), vs: -this.vel.y });
    this._wasWet = isWet;
  }

  _crash(reason) {
    if (this.crashed) return;
    this.crashed = true;
    this.crashReason = reason;
    this.events.push({ type: 'crash', reason, speed: this.vel.length() });
  }

  _telemetry() {
    const t = this.t;
    t.alpha = this._alpha || 0;
    t.beta = this._beta || 0;
    t.tas = this._V || 0;
    t.rho = this._rho || RHO0;
    t.ias = t.tas * Math.sqrt(t.rho / RHO0);
    t.vs = this.vel.y;
    t.gload = this._g ?? 1;
    t.stall = this._stall || 0;
    t.aStall = this._aStall || 0.2;
    t.onWater = (this._wet || 0) > 0;
    // recently touching the water (the floats skip at take-off/landing speeds)
    t.waterRecent = t.onWater || t.onGround ? 1 : Math.max(0, (t.waterRecent ?? 0) - this._dt * 2.5);
    t.wetFloats = this._wet || 0;
    t.onGround = !!this._onGround;
    t.planing = this._planing || 0;
    t.waterSpeed = t.onWater ? Math.hypot(this.vel.x, this.vel.z) : 0;
    t.thrust = this._thrust || 0;
    t.ceiling = this._ceiling ?? 1;
    _fwd.set(0, 0, -1).applyQuaternion(this.quat);
    _right.set(1, 0, 0).applyQuaternion(this.quat);
    _up.set(0, 1, 0).applyQuaternion(this.quat);
    t.heading = Math.atan2(_fwd.x, -_fwd.z); // 0 = north (-Z), clockwise positive
    t.pitch = Math.asin(clamp(_fwd.y, -1, 1));
    t.bank = Math.atan2(-_right.y, _up.y); // + = right wing down
  }

  // true when the aircraft floats (nearly) at rest or rests on the ground: safe to step out
  get canExit() {
    return (this.t.onWater || this.t.onGround) && this.vel.length() < 3.5;
  }
}

// --- autopilot that flies the aircraft toward an aim direction (mouse flight) ------------------------
// Banks toward targets off to the side, pulls through the turn, coordinates with the rudder, and
// keeps the wing below the stall angle. Returns normalised control inputs.
export function aimControls(fm, aim, out = { elevator: 0, aileron: 0, rudder: 0 }) {
  const q = fm.quat;
  _qInv.copy(q).invert();
  _local.copy(aim).applyQuaternion(_qInv);
  const lx = _local.x, ly = _local.y, lz = -_local.z;
  const off = Math.acos(clamp(lz, -1, 1));
  const w = fm.omega;
  const p = -w.z, qr = w.x, r = -w.y;
  const t = fm.t;
  const onWater = t.onWater || t.onGround;
  const surf = t.waterRecent ?? (onWater ? 1 : 0); // smooth "on the water" factor
  const turn = smoothstep(0.03, 0.22, off);         // 0 = target near the nose, 1 = turning toward it

  // --- roll: bank so the target sits above the wing, wings level when the target is near the nose
  // (bank limit: shallow turns close to the surface keep the wing tips out of the water)
  const bankMax = 0.12 + 0.84 * smoothstep(2, 30, t.agl);
  let bankWanted = Math.atan2(lx, Math.max(ly, 0) + 0.18 * (1 - turn) + 0.05);
  bankWanted = clamp(bankWanted * turn, -bankMax, bankMax);
  if (lz < 0) bankWanted = Math.sign(lx || 1) * bankMax; // target behind: hard turn
  let aileron = (bankWanted - t.bank) * 2.0 - p * 0.55;
  if (surf > 0) aileron = aileron * (1 - surf) + (-t.bank * 1.5 - p * 0.5) * surf;

  // --- pitch: angle of the target in the aircraft's vertical plane
  let pitchErr = Math.atan2(ly, Math.max(lz, 0.05));
  // take-off assist: past rotation speed on the water, lift the nose to a climbing attitude when the
  // pilot aims anywhere above the horizon
  if (onWater && t.ias > 24 && aim.y > 0.02) pitchErr = Math.max(pitchErr, 0.17 - t.pitch);
  let elevator = pitchErr * (3.2 + 2.8 * surf) - qr * 0.9;
  // big turns: fly a load factor instead of pointing the nose. Enough lift for a level turn at the
  // current bank (plus a correction toward the aim's elevation), converted into the elevator that
  // trims the wing at the required angle of attack.
  const vl = fm.vel.length();
  const blend = turn * (1 - surf);
  if (blend > 0 && vl > 12) {
    const S = fm.spec;
    const gamma = Math.asin(clamp(fm.vel.y / vl, -1, 1));
    const gAim = Math.asin(clamp(aim.y, -1, 1));
    const cb = Math.max(Math.cos(t.bank), 0.3);
    let n = Math.cos(gamma) / cb + clamp((gAim - gamma) * 5.0, -0.8, 0.8);
    n = clamp(n, 0.3, 2.2);
    const qd = 0.5 * t.rho * vl * vl;
    const fl = fm.flaps;
    const CLneed = (n * S.mass * 9.81) / Math.max(qd * S.S, 1);
    let aNeed = (CLneed - (S.CL0 + S.CLflaps * fl)) / S.CLa;
    aNeed = Math.min(aNeed, t.aStall - 0.03);
    const qTailK = 1 + (0.5 * t.thrust) / S.propDisc / Math.max(qd, 1);
    const de = -(S.Cm0 + S.Cma * aNeed + S.CmFlaps * fl) / (S.Cmde * 0.92 * qTailK);
    const elevTurn = de / S.maxE + (aNeed - t.alpha) * 3.0 - qr * 0.3;
    // roll first, then pull
    const pullGate = 1 - smoothstep(0.08, 0.4, Math.abs(bankWanted - t.bank));
    const elevHold = (-(S.Cm0 + S.Cma * (Math.cos(gamma) * S.mass * 9.81 / Math.max(qd * S.S, 1) - S.CL0 - S.CLflaps * fl) / S.CLa) / (S.Cmde * 0.92 * qTailK)) / S.maxE;
    const eT = elevHold + (elevTurn - elevHold) * pullGate;
    elevator = elevator + (eT - elevator) * blend;
  }
  // g limiter and stall protection
  if (t.gload > 2.0) elevator -= (t.gload - 2.0) * 1.0;
  const margin = t.aStall - t.alpha;
  if (!onWater && elevator > 0) elevator *= smoothstep(-0.02, 0.07, margin);
  if (!onWater && margin < 0) elevator = Math.min(elevator, margin * 4);

  // --- rudder: coordinate the turn (zero sideslip) and help with small heading corrections;
  // on the water it steers through the water rudders (strong at taxi speed, gentle when planing)
  const yawErr = Math.atan2(lx, Math.max(lz, 0.05));
  const waterGain = 3.5 - 2.6 * smoothstep(3, 18, t.waterSpeed);
  const rudder = t.beta * (onWater ? 1.0 : 3.0) + yawErr * (onWater ? waterGain : 0.6 * (1 - turn)) - r * (onWater ? 1.2 : 0.4);

  out.elevator = clamp(elevator, -1, 1);
  out.aileron = clamp(aileron, -1, 1);
  out.rudder = clamp(rudder, -1, 1);
  return out;
}
