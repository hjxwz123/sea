// The flyable seaplane: physics + model + controls + cameras + water effects.
//
// Controls (while piloting)
//   mouse            aim: the aircraft flies toward the reticle (banks, pulls and coordinates itself)
//   W / S            throttle up / down (mouse wheel too)
//   A / D            roll left / right (overrides the aim)
//   arrow keys       pitch / rudder
//   F                flaps (up / take-off / landing)
//   C                camera: chase, cockpit, cinematic
//   right mouse      look around
//   Space            level off (re-centres the aim on the horizon ahead)
//   L                landing light
//   E                step out (on the water or after landing)
//   R                reset to the last safe position
import * as THREE from 'three';
import { FlightModel, aimControls } from './FlightModel.js';
import { SeaplaneModel } from './SeaplaneModel.js';
import { swellAt } from '../water/waves.js';

const PROP_DISC_VERT = /* glsl */ `
varying vec2 vP;
void main() { vP = position.xy; gl_Position = projectionMatrix * modelViewMatrix * vec4(position, 1.0); }`;
const PROP_DISC_FRAG = /* glsl */ `
uniform float uAlpha;
uniform float uSpin;
uniform vec3 uLight;
varying vec2 vP;
void main() {
  float r = length(vP);
  if (r > 1.335 || r < 0.2) discard;
  float ang = atan(vP.y, vP.x);
  float ghost = pow(0.5 + 0.5 * cos(3.0 * (ang - uSpin)), 8.0);
  float body = (0.055 + 0.07 * ghost) * smoothstep(0.2, 0.32, r) * (1.0 - smoothstep(1.24, 1.32, r));
  float tip = smoothstep(1.215, 1.235, r) * (1.0 - smoothstep(1.305, 1.335, r));
  vec3 col = mix(vec3(0.012), vec3(0.85, 0.55, 0.02), tip) * uLight;
  float a = (body + tip * 0.32 * (0.6 + 0.4 * ghost)) * uAlpha;
  gl_FragColor = vec4(col * a, a);
}`;

const _v = new THREE.Vector3(), _v2 = new THREE.Vector3(), _q = new THREE.Quaternion(), _e = new THREE.Euler(0, 0, 0, 'YXZ');
const _m = new THREE.Matrix4();
const _ZERO = new THREE.Vector3(0, 0, 0), _UP = new THREE.Vector3(0, 1, 0);
const _wave = [0, 0];

export class Aircraft {
  constructor({ env, scene, fxScene, world, terrain, rocks, structures, spray, domElement }) {
    this.env = env;
    this.world = world;
    this.terrain = terrain;
    this.rocks = rocks;
    this.structures = structures;
    this.spray = spray;
    this.dom = domElement;
    this.model = new SeaplaneModel(env);
    scene.add(this.model.group);
    this.fm = new FlightModel();
    this.origin = new THREE.Vector3();

    // prop disc (effects pass)
    this.discMat = new THREE.ShaderMaterial({
      vertexShader: PROP_DISC_VERT, fragmentShader: PROP_DISC_FRAG,
      uniforms: { uAlpha: { value: 0 }, uSpin: { value: 0 }, uLight: { value: new THREE.Color(1, 1, 1) } },
      transparent: true, depthWrite: false, side: THREE.DoubleSide,
      blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneMinusSrcAlphaFactor,
    });
    this.disc = new THREE.Mesh(new THREE.CircleGeometry(1.34, 64), this.discMat);
    this.disc.matrixAutoUpdate = false;
    this.disc.frustumCulled = false;
    this.disc.renderOrder = 5;
    fxScene.add(this.disc);

    // state
    this.piloted = false;
    this.camMode = 'chase';          // chase | cockpit | orbit
    this.aimYaw = 0; this.aimPitch = 0;
    this.aimDir = new THREE.Vector3(0, 0, -1);
    this.freeYaw = 0; this.freePitch = 0; this.freeLook = false;
    this.throttle = 0;
    this.flapStep = 0;               // 0, 1 (take-off), 2 (landing)
    this.engineOn = false;
    this.landingLight = false;
    this.controls = { elevator: 0, aileron: 0, rudder: 0, throttle: 0, flaps: 0 };
    this.ap = { elevator: 0, aileron: 0, rudder: 0 };
    this.keys = new Set();
    this.mouseSens = 0.0019;
    this.camPos = new THREE.Vector3();
    this.camQuat = new THREE.Quaternion();
    this.camReady = false;
    this.orbitAngle = 0;
    this.time = 0;
    this.wake = [];                  // { x, z, t, s }
    this._wakeT = 0;
    this.lastSafe = null;
    this._safeT = 0;
    this.crashTimer = 0;
    this.mooring = null;
    this.moored = false;
    this.onEvent = null;             // (type, data) => void
    this.rpm = 0;                    // displayed engine speed 0..1
    this.hidden = false;

    // input (only while piloting)
    document.addEventListener('keydown', (e) => {
      if (!this.piloted || document.pointerLockElement !== this.dom) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
      this.keys.add(e.code);
      if (e.repeat) return;
      if (e.code === 'KeyF') { this.flapStep = (this.flapStep + 1) % 3; this._emit('flaps', this.flapStep); }
      if (e.code === 'KeyC') { this.camMode = this.camMode === 'chase' ? 'cockpit' : this.camMode === 'cockpit' ? 'orbit' : 'chase'; this.camReady = false; this._emit('camera', this.camMode); }
      if (e.code === 'KeyL') { this.landingLight = !this.landingLight; }
      if (e.code === 'Space') { e.preventDefault(); this.levelOff(); }
      if (e.code === 'KeyR') this.resetToSafe();
    });
    document.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    document.addEventListener('mousemove', (e) => {
      if (!this.piloted || document.pointerLockElement !== this.dom) return;
      if (this.freeLook) {
        this.freeYaw -= e.movementX * this.mouseSens;
        this.freePitch = THREE.MathUtils.clamp(this.freePitch - e.movementY * this.mouseSens, -1.2, 1.2);
      } else {
        this.aimYaw -= e.movementX * this.mouseSens;
        this.aimPitch = THREE.MathUtils.clamp(this.aimPitch - e.movementY * this.mouseSens, -1.35, 1.35);
      }
    });
    document.addEventListener('mousedown', (e) => { if (this.piloted && e.button === 2) this.freeLook = true; });
    document.addEventListener('mouseup', (e) => { if (e.button === 2) this.freeLook = false; });
    document.addEventListener('contextmenu', (e) => { if (this.piloted) e.preventDefault(); });
    document.addEventListener('wheel', (e) => {
      if (!this.piloted || document.pointerLockElement !== this.dom) return;
      this.throttle = THREE.MathUtils.clamp(this.throttle + (e.deltaY < 0 ? 0.05 : -0.05), 0, 1);
    }, { passive: true });
  }

  _emit(type, data) { if (this.onEvent) this.onEvent(type, data); }

  // --- environment for the flight model --------------------------------------------------------------
  get physEnv() {
    if (!this._env) {
      this._env = {
        time: 0,
        ground: (x, z) => {
          let h = this.terrain.heightAt(x, z);
          const r = this.rocks.heightAt(x, z);
          if (r > h) h = r;
          if (this.structures) { const s = this.structures.solidHeightAt(x, z); if (s > h) h = s; }
          return h;
        },
        bed: (x, z) => this.world.height(x, z),
        wave: (x, z, t, depth, out) => swellAt(x, z, t, depth, out),
      };
    }
    return this._env;
  }

  setOrigin(o) { this.origin.copy(o); }

  // --- placement ----------------------------------------------------------------------------------------
  // put the aircraft at rest on the water (yaw: heading, nose toward -Z at 0)
  placeOnWater(x, z, yaw) {
    const depth = Math.max(0, -this.world.height(x, z));
    swellAt(x, z, this.waveTime || 0, depth, _wave);
    this.fm.reset({ x, y: _wave[0] + 2.25, z, yaw, speed: 0 });
    this.engineOn = false;
    this.throttle = 0;
    this.flapStep = 0;
    this.aimYaw = yaw; this.aimPitch = 0;
    this.wake.length = 0;
    this.crashTimer = 0;
  }

  placeInAir(x, y, z, yaw, speed = 52) {
    this.fm.reset({ x, y, z, yaw, speed, engine: 0.7 });
    this.engineOn = true;
    this.throttle = 0.7;
    this.flapStep = 0;
    this.aimYaw = yaw; this.aimPitch = 0;
    this.wake.length = 0;
    this.crashTimer = 0;
    this.lastSafe = { x, y, z, yaw, air: true };
  }

  moorAt(m) {
    this.mooring = m;
    this.placeOnWater(m.x, m.z, m.yaw);
    this.moored = true;
  }

  board() {
    this.piloted = true;
    this.moored = false;
    this.engineOn = true;
    this.camMode = this.camMode || 'chase';
    this.camReady = false;
    // aim straight ahead (computed from the attitude: the telemetry may not be updated yet)
    _v.set(0, 0, -1).applyQuaternion(this.fm.quat);
    this.aimYaw = Math.atan2(-_v.x, -_v.z);
    this.aimPitch = 0;
    this.keys.clear();
    if (!this.lastSafe) this.lastSafe = { x: this.fm.pos.x, y: this.fm.pos.y, z: this.fm.pos.z, yaw: this.aimYaw, air: false };
  }

  leave() {
    this.piloted = false;
    this.engineOn = false;
    this.throttle = 0;
    this.freeLook = false;
    this.keys.clear();
    this.model.setInterior(false);
  }

  levelOff() {
    _v.set(0, 0, -1).applyQuaternion(this.fm.quat);
    this.aimYaw = Math.atan2(-_v.x, -_v.z);
    this.aimPitch = 0;
  }

  // an aircraft left without a pilot anywhere but at rest on the water goes back to its mooring
  park() {
    const t = this.fm.t;
    if (this.fm.crashed || !(t.onWater && this.fm.vel.length() < 4)) {
      if (this.mooring) this.moorAt(this.mooring);
    }
  }

  resetToSafe() {
    if (!this.piloted && this.mooring) { this.moorAt(this.mooring); this._emit('reset'); return; }
    const s = this.lastSafe;
    if (!s) return;
    if (s.air) this.placeInAir(s.x, s.y, s.z, s.yaw);
    else { this.placeOnWater(s.x, s.z, s.yaw); this.engineOn = true; }
    this.camReady = false;
    this._emit('reset');
  }

  // world position of the pilot's door (for boarding prompts)
  doorWorld(out) {
    return out.set(-1.0, -0.2, -2.0).applyQuaternion(this.fm.quat).add(this.fm.pos);
  }

  // where the player stands after stepping out: on the left float, next to the door
  exitPoint(out) {
    return out.set(-1.35, -1.9, -2.1).applyQuaternion(this.fm.quat).add(this.fm.pos);
  }

  // walkable float decks (for the player): world height or -Infinity
  heightAt(x, z) {
    if (this.hidden) return -Infinity;
    const p = this.fm.pos;
    const dx = x - p.x, dz = z - p.z;
    if (dx * dx + dz * dz > 64) return -Infinity;
    _q.copy(this.fm.quat).invert();
    _v.set(dx, 0, dz).applyQuaternion(_q);
    // local y at deck level (approximation ignoring pitch/roll for x/z, exact for the height)
    const deck = SeaplaneModel.floatDeckAt(_v.x, _v.z);
    if (deck === -Infinity) return -Infinity;
    _v2.set(_v.x, deck, _v.z).applyQuaternion(this.fm.quat);
    return p.y + _v2.y;
  }

  // --- per frame ------------------------------------------------------------------------------------
  update(dt, ctx) {
    // ctx: { camWorld, oceanTime, night }
    this.time += dt;
    this.waveTime = ctx.oceanTime;
    const fm = this.fm;
    const env = this.physEnv;
    env.time = ctx.oceanTime;
    const distCam = Math.hypot(fm.pos.x - ctx.camWorld.x, fm.pos.z - ctx.camWorld.z);
    const simulate = this.piloted || distCam < 2500;
    this.hidden = !this.piloted && distCam > 9000;
    this.model.group.visible = !this.hidden;

    // crashed: wait, then put the aircraft back where it was last safe
    if (fm.crashed) {
      this.crashTimer += dt;
      if (this.crashTimer > 3.2) this.resetToSafe();
    } else if (simulate) {
      this._controls(dt);
      fm.step(Math.min(dt, 0.05), this.controls, env);
      // moored: lines hold the aircraft alongside the jetty
      if (this.moored && this.mooring) {
        const m = this.mooring;
        const k = 1 - Math.exp(-dt * 1.5);
        fm.pos.x += (m.x - fm.pos.x) * k;
        fm.pos.z += (m.z - fm.pos.z) * k;
        fm.vel.x *= 1 - k; fm.vel.z *= 1 - k;
        _e.setFromQuaternion(fm.quat, 'YXZ');
        let dy = m.yaw - _e.y;
        dy = Math.atan2(Math.sin(dy), Math.cos(dy));
        _q.setFromAxisAngle(_v.set(0, 1, 0), dy * k);
        fm.quat.premultiply(_q).normalize();
        fm.omega.y *= 1 - k;
      }
      for (const ev of fm.events) this._event(ev);
      fm.events.length = 0;
      this._safePoint(dt);
      this._effects(dt, ctx);
    }
    // engine speed for the visuals and the sound
    const target = this.engineOn ? 0.18 + 0.82 * fm.engine : 0;
    this.rpm += (target - this.rpm) * (1 - Math.exp(-dt * (this.engineOn ? 1.4 : 0.6)));

    // visuals
    const g = this.model.group;
    g.position.set(fm.pos.x - this.origin.x, fm.pos.y, fm.pos.z - this.origin.z);
    g.quaternion.copy(fm.quat);
    g.updateMatrixWorld(true);
    this.model.animate({
      elevator: fm.surf.e, aileron: fm.surf.a, rudder: fm.surf.r, flaps: fm.flaps,
      rpm: this.rpm, engineOn: this.engineOn, dt, time: this.time, landingLight: this.landingLight && this.engineOn,
    });
    // prop disc follows the propeller hub
    _m.makeTranslation(0, 0.08, -4.84);
    this.disc.matrix.multiplyMatrices(g.matrixWorld, _m);
    this.disc.matrixWorld.copy(this.disc.matrix);
    const discA = THREE.MathUtils.smoothstep(this.rpm, 0.06, 0.2);
    this.disc.visible = discA > 0.01 && !this.hidden;
    this.discMat.uniforms.uAlpha.value = discA;
    this.discMat.uniforms.uSpin.value = this.time * (1.3 + this.rpm * 2.5);
    if (ctx.light) this.discMat.uniforms.uLight.value.copy(ctx.light);
    this.model.setInterior(this.piloted && this.camMode === 'cockpit');
    if (this.piloted && this.camMode === 'cockpit') {
      this.model.drawPanel({ ...fm.t, alt: fm.pos.y }, this.rpm, this.time);
    }
  }

  _controls(dt) {
    const fm = this.fm, c = this.controls, k = this.keys;
    if (!this.piloted) {
      c.elevator = 0; c.aileron = 0; c.rudder = 0; c.throttle = 0; c.flaps = 0;
      return;
    }
    if (k.has('KeyW')) this.throttle = Math.min(1, this.throttle + dt * 0.55);
    if (k.has('KeyS')) this.throttle = Math.max(0, this.throttle - dt * 0.55);
    const roll = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    const pitch = (k.has('ArrowDown') ? 1 : 0) - (k.has('ArrowUp') ? 1 : 0);
    const yaw = (k.has('ArrowRight') ? 1 : 0) - (k.has('ArrowLeft') ? 1 : 0);
    // aim direction from the mouse
    const cp = Math.cos(this.aimPitch);
    this.aimDir.set(-Math.sin(this.aimYaw) * cp, Math.sin(this.aimPitch), -Math.cos(this.aimYaw) * cp);
    aimControls(fm, this.aimDir, this.ap);
    let e = this.ap.elevator, a = this.ap.aileron, r = this.ap.rudder;
    const override = roll !== 0 || pitch !== 0;
    if (roll) a = roll;
    if (pitch) e = pitch;
    if (yaw) r = yaw;
    if (override) {
      // manual flying: the aim follows the nose so the autopilot doesn't fight on release
      const t = fm.t;
      const ty = -t.heading, tp = t.pitch;
      let d = ty - this.aimYaw;
      d = Math.atan2(Math.sin(d), Math.cos(d));
      const kk = 1 - Math.exp(-dt * 6);
      this.aimYaw += d * kk;
      this.aimPitch += (tp - this.aimPitch) * kk;
    }
    c.elevator = e; c.aileron = a; c.rudder = r;
    c.throttle = this.engineOn ? this.throttle : 0;
    // flaps: manual steps, retracted automatically at high speed
    c.flaps = this.flapStep === 0 ? 0 : this.flapStep === 1 ? 0.5 : 1;
    if (fm.t.ias > 46) c.flaps = Math.min(c.flaps, 0.0);
    else if (fm.t.ias > 40) c.flaps = Math.min(c.flaps, 0.5);
  }

  _event(ev) {
    if (ev.type === 'touchdown') {
      const p = this.fm.pos;
      const s = THREE.MathUtils.clamp(ev.speed / 25, 0.25, 1.6);
      if (ev.speed > 2.5 && this.spray) {
        for (const sx of [-1.35, 1.35]) {
          _v.set(sx, -2.4, -0.6).applyQuaternion(this.fm.quat).add(p);
          this.spray.splash(_v.x, _v.y + 0.2, _v.z, s, 26);
        }
      }
      this._emit('touchdown', ev);
    } else if (ev.type === 'crash') {
      const p = this.fm.pos;
      if (this.spray && p.y < 6) for (let i = 0; i < 3; i++) this.spray.splash(p.x + (Math.random() - 0.5) * 6, Math.max(0, p.y - 2), p.z + (Math.random() - 0.5) * 6, 2.2, 60);
      this.crashTimer = 0;
      this._emit('crash', ev);
    }
  }

  _safePoint(dt) {
    if (!this.piloted) return;
    this._safeT += dt;
    if (this._safeT < 1.5) return;
    this._safeT = 0;
    const fm = this.fm, t = fm.t;
    const yaw = -t.heading;
    if (!t.onWater && !t.onGround && t.agl > 80 && t.ias > 30 && Math.abs(t.bank) < 0.8 && Math.abs(t.pitch) < 0.5) {
      this.lastSafe = { x: fm.pos.x, y: fm.pos.y, z: fm.pos.z, yaw, air: true };
    } else if (t.onWater && fm.vel.length() < 8 && Math.abs(t.bank) < 0.3) {
      this.lastSafe = { x: fm.pos.x, y: fm.pos.y, z: fm.pos.z, yaw, air: false };
    }
  }

  _effects(dt, ctx) {
    const fm = this.fm, t = fm.t, sp = this.spray;
    if (!sp || this.hidden) return;
    const p = fm.pos, q = fm.quat;
    const speed = Math.hypot(fm.vel.x, fm.vel.z);
    if (t.onWater && speed > 1.2) {
      // bow / chine spray: the hull throws a sheet of water sideways and up
      const rate = Math.min(140, speed * 7);
      const n = Math.floor(rate * dt + Math.random());
      for (let i = 0; i < n; i++) {
        const side = Math.random() < 0.5 ? -1 : 1;
        // spray moves aft along the float as the hull rises onto the step
        const z = THREE.MathUtils.lerp(-3.2, 0.1, t.planing) + (Math.random() - 0.5) * 1.2;
        _v.set(side * (1.35 + 0.34), -2.42, z).applyQuaternion(q).add(p);
        const out = (1.2 + speed * 0.13) * (0.6 + Math.random() * 0.6);
        const sideW = _v2.set(side, 0, 0).applyQuaternion(q);
        sp.emit(_v.x, _v.y + 0.05, _v.z,
          sideW.x * out + fm.vel.x * 0.55, 1.2 + speed * 0.09 * Math.random() + Math.random(), sideW.z * out + fm.vel.z * 0.55,
          { life: 0.6 + Math.random() * 0.7, size0: 0.12, size1: 0.45 + speed * 0.035, alpha: 0.55, kind: 0, drag: 1.4 });
      }
      // rooster tail behind the step when planing fast
      if (t.planing > 0.5 && speed > 12) {
        const m = Math.floor(speed * 1.2 * dt + Math.random());
        for (let i = 0; i < m; i++) {
          const side = Math.random() < 0.5 ? -1.35 : 1.35;
          _v.set(side, -2.45, 0.6 + Math.random() * 1.5).applyQuaternion(q).add(p);
          sp.emit(_v.x, _v.y, _v.z, fm.vel.x * 0.6 + (Math.random() - 0.5), 1.5 + Math.random() * 2.5, fm.vel.z * 0.6 + (Math.random() - 0.5),
            { life: 0.8 + Math.random() * 0.6, size0: 0.2, size1: 0.9 + Math.random() * 0.8, alpha: 0.45, kind: 0, drag: 0.9 });
        }
      }
    }
    // propeller wash blowing mist off the water surface
    // (most visible at high power and low speed; at speed the wash is left behind)
    const washK = fm.engine * (1 - THREE.MathUtils.smoothstep(speed, 3, 12));
    if (this.engineOn && t.agl < 6 && washK > 0.2) {
      const m = Math.floor(washK * 22 * dt + Math.random());
      for (let i = 0; i < m; i++) {
        _v.set((Math.random() - 0.5) * 3.0, -2.3, 0.5 + Math.random() * 3).applyQuaternion(q).add(p);
        const back = _v2.set((Math.random() - 0.5) * 3, 0.4 + Math.random(), 9 + Math.random() * 8).applyQuaternion(q);
        const depth = Math.max(0, -this.world.height(_v.x, _v.z));
        swellAt(_v.x, _v.z, ctx.oceanTime, depth, _wave);
        if (depth > 0.2) sp.emit(_v.x, _wave[0] + 0.15, _v.z, back.x + fm.vel.x * 0.4, back.y, back.z + fm.vel.z * 0.4,
          { life: 0.9 + Math.random() * 0.6, size0: 0.6, size1: 2.2 + Math.random() * 1.2, alpha: 0.06 * washK, kind: 1, drag: 1.4 });
      }
    }
    // wake (consumed by the ocean shader)
    this._wakeT += dt;
    if (t.onWater && speed > 0.8 && this._wakeT > 0.18) {
      this._wakeT = 0;
      this.wake.push({ x: p.x, z: p.z, t: this.time, s: Math.min(1, speed / 9) });
      if (this.wake.length > 40) this.wake.shift();
    } else if (!t.onWater && this.wake.length && this._wakeT > 0.18) {
      // break the trail when airborne
      this._wakeT = 0;
      if (this.wake[this.wake.length - 1].s !== 0) this.wake.push({ x: p.x, z: p.z, t: this.time, s: 0 });
      if (this.wake.length > 40) this.wake.shift();
    }
    while (this.wake.length && this.time - this.wake[0].t > 30) this.wake.shift();
  }

  // --- cameras ------------------------------------------------------------------------------------------
  cameraPose(outPos, outQuat, dt, groundAt) {
    const fm = this.fm;
    const p = fm.pos;
    const k = this.camReady ? 1 - Math.exp(-dt * 9) : 1;
    if (this.camMode === 'cockpit') {
      _v.set(-0.32, 0.74, -2.12).applyQuaternion(fm.quat).add(p);
      outPos.copy(_v);
      // head turns toward the aim (limited), rolls with the aircraft
      _q.copy(fm.quat).invert();
      _v2.copy(this.aimDir).applyQuaternion(_q);
      let hy = Math.atan2(-_v2.x, -_v2.z), hp = Math.asin(THREE.MathUtils.clamp(_v2.y, -1, 1));
      hy = THREE.MathUtils.clamp(hy + this.freeYaw, -1.9, 1.9);
      hp = THREE.MathUtils.clamp(hp + this.freePitch, -0.7, 0.9);
      _e.set(hp, hy, 0, 'YXZ');
      _q.setFromEuler(_e);
      outQuat.copy(fm.quat).multiply(_q);
      this.camPos.copy(outPos);
      this.camQuat.copy(outQuat);
      this.camReady = true;
      return;
    }
    let dir;
    if (this.camMode === 'orbit') {
      this.orbitAngle += dt * 0.12;
      const a = this.orbitAngle;
      _v.set(Math.sin(a) * 26, 5 + Math.sin(a * 0.7) * 2.5, Math.cos(a) * 26).add(p);
      dir = _v2.subVectors(p, _v).normalize();
      this.camPos.lerp(_v, this.camReady ? k : 1);
    } else {
      // chase: behind the aircraft along the aim direction, a little above
      if (!this.freeLook) { this.freeYaw *= 1 - Math.min(1, dt * 3); this.freePitch *= 1 - Math.min(1, dt * 3); }
      const yaw = this.aimYaw + this.freeYaw, pitch = THREE.MathUtils.clamp(this.aimPitch * 0.85 + this.freePitch, -1.4, 1.4);
      const cp = Math.cos(pitch);
      dir = _v2.set(-Math.sin(yaw) * cp, Math.sin(pitch), -Math.cos(yaw) * cp);
      const speed = fm.vel.length();
      const dist = 15 + Math.min(speed, 70) * 0.04;
      _v.copy(p).addScaledVector(dir, -dist);
      _v.y += 3.4;
      if (!this.camReady) this.camPos.copy(_v);
      else this.camPos.lerp(_v, k);
    }
    // stay above the ground and the water
    const gy = groundAt(this.camPos.x, this.camPos.z);
    if (this.camPos.y < gy + 0.7) this.camPos.y = gy + 0.7;
    outPos.copy(this.camPos);
    if (this.camMode === 'orbit') dir.subVectors(p, this.camPos).normalize();
    // camera orientation: -Z toward dir
    _m.lookAt(_ZERO, dir, _UP);
    outQuat.setFromRotationMatrix(_m);
    // subtle shake on the water and at high speed
    if (fm.t.onWater && fm.vel.length() > 5) {
      const s = Math.min(1, fm.vel.length() / 30) * 0.004;
      _e.set((Math.random() - 0.5) * s, (Math.random() - 0.5) * s, 0, 'YXZ');
      outQuat.multiply(_q.setFromEuler(_e));
    }
    this.camQuat.copy(outQuat);
    this.camReady = true;
  }
}
