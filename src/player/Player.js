// First person controller: pointer-lock mouse look, walking with gravity on terrain and boulders
// (climb onto rocks, blocked by steep faces), palm trunk collisions, swimming at the surface and a free
// fly mode for exploring the wider world.
import * as THREE from 'three';

const EYE = 1.62, EYE_CROUCH = 0.95, STEP = 0.55;

export class Player {
  constructor({ domElement, terrain, rocks, palms, trees, waterLevel = 0, extraGround = null, extraColliders = null }) {
    this.dom = domElement;
    this.terrain = terrain;
    this.rocks = rocks;
    this.palms = palms;
    this.trees = trees;
    this.waterLevel = waterLevel;
    this.extraGround = extraGround;         // (x, z) => height of walkable structures, or -Infinity
    this.extraColliders = extraColliders;   // () => [x, z, r, ...]
    this.onStep = null;                     // (x, z) => void, called on every footstep
    this.surfaceKind = 'ground';            // 'ground' | 'rock' | 'structure' (what the feet stand on)
    this.pos = new THREE.Vector3();      // feet position (world space)
    this.vel = new THREE.Vector3();
    this.yaw = 0;
    this.pitch = 0;
    this.mode = 'walk';                  // walk | swim | fly
    this.fly = false;
    this.onGround = false;
    this.crouch = false;
    this.eye = EYE;
    this.bob = 0;
    this.keys = new Set();
    this.locked = false;
    this.flySpeed = 22;
    this.sensitivity = 0.0021;
    this.smoothGround = null;
    this.enabled = true;
    this.onToggleFly = null;

    document.addEventListener('keydown', (e) => {
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
      if (!this.enabled) return;
      this.keys.add(e.code);
      if (e.code === 'KeyF' && this.locked && !e.repeat) { this.toggleFly(); }
      if (e.code === 'KeyC' && !this.fly && !e.repeat) this.crouch = !this.crouch;
      if (e.code === 'Space') e.preventDefault();
    });
    document.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());
    document.addEventListener('mousemove', (e) => {
      if (!this.locked || !this.enabled) return;
      this.yaw -= e.movementX * this.sensitivity;
      this.pitch -= e.movementY * this.sensitivity;
      this.pitch = Math.max(-1.52, Math.min(1.52, this.pitch));
    });
    document.addEventListener('wheel', (e) => {
      if (!this.fly || !this.locked || !this.enabled) return;
      this.flySpeed = Math.max(4, Math.min(400, this.flySpeed * (e.deltaY > 0 ? 0.85 : 1.18)));
    }, { passive: true });
    document.addEventListener('pointerlockchange', () => {
      this.locked = document.pointerLockElement === this.dom;
      if (!this.locked) this.keys.clear();
    });
  }

  lock() {
    const p = this.dom.requestPointerLock && this.dom.requestPointerLock({ unadjustedMovement: true });
    if (p && p.catch) p.catch(() => this.dom.requestPointerLock());
  }

  toggleFly() {
    this.fly = !this.fly;
    this.vel.set(0, 0, 0);
    if (this.onToggleFly) this.onToggleFly(this.fly);
  }

  groundAt(x, z) {
    const t = this.terrain.heightAt(x, z);
    const r = this.rocks.heightAt(x, z);
    let g = t, kind = 'ground';
    if (r > g) { g = r; kind = 'rock'; }
    if (this.extraGround) {
      const s = this.extraGround(x, z);
      if (s > g - 0.05 && s > -1e8) { g = Math.max(g, s); kind = 'structure'; }
    }
    this._kind = kind;
    return g;
  }

  teleport(x, z, yaw = this.yaw) {
    const g = this.groundAt(x, z);
    // stand on the ground when wading, float at the surface in deep water
    const deep = this.waterLevel - g > 1.25;
    this.pos.set(x, deep ? this.waterLevel - EYE + 0.32 : g, z);
    this.vel.set(0, 0, 0);
    this.yaw = yaw;
    this.smoothGround = null;
  }

  update(dt) {
    dt = Math.min(dt, 0.05);
    const k = this.keys;
    const fwd = (k.has('KeyW') || k.has('ArrowUp') ? 1 : 0) - (k.has('KeyS') || k.has('ArrowDown') ? 1 : 0);
    const strafe = (k.has('KeyD') || k.has('ArrowRight') ? 1 : 0) - (k.has('KeyA') || k.has('ArrowLeft') ? 1 : 0);
    const run = k.has('ShiftLeft') || k.has('ShiftRight');
    const sin = Math.sin(this.yaw), cos = Math.cos(this.yaw);

    if (this.fly) {
      this.mode = 'fly';
      const cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
      const dir = new THREE.Vector3(-sin * cp, sp, -cos * cp);
      const right = new THREE.Vector3(cos, 0, -sin);
      const v = new THREE.Vector3().addScaledVector(dir, fwd).addScaledVector(right, strafe);
      if (k.has('Space')) v.y += 1;
      if (k.has('KeyC') || k.has('ControlLeft')) v.y -= 1;
      if (v.lengthSq() > 0) v.normalize();
      const speed = this.flySpeed * (run ? 4 : 1);
      this.vel.lerp(v.multiplyScalar(speed), 1 - Math.exp(-dt * 4));
      this.pos.addScaledVector(this.vel, dt);
      const g = this.groundAt(this.pos.x, this.pos.z);
      this.pos.y = Math.max(this.pos.y, Math.max(g, this.waterLevel) + 0.4 - EYE + 0.5);
      this.pos.y = Math.min(this.pos.y, 1300);
      this.eye = THREE.MathUtils.lerp(this.eye, EYE, 1 - Math.exp(-dt * 8));
      return;
    }

    // --- walking / swimming ---
    const ground = this.groundAt(this.pos.x, this.pos.z);
    const depth = this.waterLevel - ground;
    const swimming = depth > 1.25 && this.pos.y < this.waterLevel - 1.0;
    this.mode = swimming ? 'swim' : 'walk';
    let speed = swimming ? (run ? 2.6 : 1.4) : this.crouch ? 1.4 : run ? 6.5 : 3.0;
    if (!swimming && depth > 0.35) speed *= THREE.MathUtils.lerp(1, 0.55, Math.min(1, (depth - 0.35) / 0.8)); // wading
    const wish = new THREE.Vector3(-sin * fwd + cos * strafe, 0, -cos * fwd - sin * strafe);
    if (wish.lengthSq() > 1) wish.normalize();
    wish.multiplyScalar(speed);
    const accel = this.onGround || swimming ? 10 : 2.5;
    this.vel.x += (wish.x - this.vel.x) * (1 - Math.exp(-dt * accel));
    this.vel.z += (wish.z - this.vel.z) * (1 - Math.exp(-dt * accel));

    // horizontal move with step / wall test
    const tryMove = (dx, dz) => {
      const nx = this.pos.x + dx, nz = this.pos.z + dz;
      const g = this.groundAt(nx, nz);
      const rise = g - this.pos.y;
      const dist = Math.hypot(dx, dz) || 1e-6;
      if (rise > STEP && rise / dist > 1.4 && !swimming) return false;
      if (swimming && g > this.waterLevel - 0.2 && rise > STEP) return false;
      this.pos.x = nx; this.pos.z = nz;
      return true;
    };
    const mx = this.vel.x * dt, mz = this.vel.z * dt;
    if (!tryMove(mx, mz)) {
      if (!tryMove(mx, 0)) this.vel.x = 0;
      if (!tryMove(0, mz)) this.vel.z = 0;
    }
    // palm and tree trunks, structures
    let near = this.trees ? this.palms.near.concat(this.trees.near) : this.palms.near;
    if (this.extraColliders) near = near.concat(this.extraColliders());
    for (let i = 0; i < near.length; i += 3) {
      const dx = this.pos.x - near[i], dz = this.pos.z - near[i + 1];
      const r = near[i + 2] + 0.3;
      const d2 = dx * dx + dz * dz;
      if (d2 < r * r && d2 > 1e-8) {
        const d = Math.sqrt(d2);
        this.pos.x = near[i] + (dx / d) * r;
        this.pos.z = near[i + 1] + (dz / d) * r;
      }
    }

    const g2 = this.groundAt(this.pos.x, this.pos.z);
    this.surfaceKind = this._kind;
    if (swimming) {
      // float with the head above water
      const target = this.waterLevel - EYE + 0.32 + Math.sin(performance.now() * 0.0016) * 0.05;
      this.vel.y = (target - this.pos.y) * 3;
      if (k.has('Space')) this.vel.y += 0.6;
      this.pos.y += this.vel.y * dt;
      this.pos.y = Math.max(this.pos.y, g2);
      this.onGround = false;
    } else {
      this.vel.y -= 19 * dt;
      if (this.onGround && k.has('Space')) { this.vel.y = 5.6; this.onGround = false; }
      this.pos.y += this.vel.y * dt;
      if (this.pos.y <= g2) {
        // snap up small steps smoothly
        this.pos.y = g2;
        this.vel.y = 0;
        this.onGround = true;
      } else if (this.onGround && this.pos.y - g2 < 0.35 && this.vel.y <= 0) {
        this.pos.y = g2; // stick to the ground when walking downhill
        this.vel.y = 0;
      } else {
        this.onGround = false;
      }
    }
    // eye height, crouch, head bob
    const target = this.crouch ? EYE_CROUCH : EYE;
    this.eye = THREE.MathUtils.lerp(this.eye, target, 1 - Math.exp(-dt * 10));
    const hs = Math.hypot(this.vel.x, this.vel.z);
    const prevStep = Math.floor(this.bob * 2 / Math.PI);
    if ((this.onGround || swimming) && hs > 0.3) this.bob += dt * hs * (swimming ? 1.2 : 2.1); else this.bob *= 0.9;
    if (Math.floor(this.bob * 2 / Math.PI) !== prevStep && hs > 0.5 && this.onStep) this.onStep(this.pos.x, this.pos.z, swimming);
  }

  // camera position (world space) with smoothing of sudden ground changes (stepping onto rocks)
  eyePosition(out, dt) {
    if (this.smoothGround === null || this.fly) this.smoothGround = this.pos.y;
    else this.smoothGround += (this.pos.y - this.smoothGround) * (1 - Math.exp(-dt * 14));
    const bobY = Math.sin(this.bob * 2) * 0.028 * (this.fly ? 0 : 1);
    out.set(this.pos.x, (this.fly ? this.pos.y : this.smoothGround) + this.eye + bobY, this.pos.z);
    return out;
  }
}
