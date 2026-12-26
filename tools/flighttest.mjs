// Headless test of the seaplane flight model: rest on water, take-off run, climb, turns, stall, landing.
// node tools/flighttest.mjs [waves=1]
import * as THREE from 'three';
import { FlightModel, aimControls } from '../src/vehicles/FlightModel.js';
import { swellAt } from '../src/water/waves.js';

const waves = process.argv[2] !== '0';
const env = {
  time: 0,
  ground: (x, z) => -12,          // flat sea bed 12 m down
  bed: (x, z) => -12,
  wave: (x, z, t, depth, out) => (waves ? swellAt(x, z, t, depth, out) : ((out[0] = 0), (out[1] = 0), out)),
};
const fm = new FlightModel();
const deg = 180 / Math.PI;
const ctl = { elevator: 0, aileron: 0, rudder: 0, throttle: 0, flaps: 0 };
const aim = new THREE.Vector3(0, 0, -1);
let t = 0;
const dt = 1 / 60;
function aimFrom(headingDeg, pitchDeg) {
  const h = headingDeg / deg, p = pitchDeg / deg;
  aim.set(Math.sin(h) * Math.cos(p), Math.sin(p), -Math.cos(h) * Math.cos(p));
}
function run(seconds, label, every = 1, fn) {
  const n = Math.round(seconds / dt);
  for (let i = 0; i < n; i++) {
    if (fn) fn(t);
    aimControls(fm, aim, ctl);
    env.time = t;
    fm.step(dt, ctl, env);
    t += dt;
    if (fm.crashed) { console.log(`CRASH at ${t.toFixed(1)}s: ${fm.crashReason}`); return false; }
    if (every && (i + 1) % Math.round(every / dt) === 0) log(label);
  }
  return true;
}
function log(label) {
  const T = fm.t;
  console.log(`${label.padEnd(10)} t=${t.toFixed(1).padStart(5)} pos=(${fm.pos.x.toFixed(0)},${fm.pos.y.toFixed(2)},${fm.pos.z.toFixed(0)}) ias=${(T.ias * 3.6).toFixed(0).padStart(3)}km/h vs=${T.vs.toFixed(1).padStart(5)} hdg=${(T.heading * deg).toFixed(0).padStart(4)} pitch=${(T.pitch * deg).toFixed(1).padStart(5)} bank=${(T.bank * deg).toFixed(0).padStart(4)} aoa=${(T.alpha * deg).toFixed(1).padStart(5)} g=${T.gload.toFixed(2)} wet=${T.wetFloats} plan=${T.planing.toFixed(2)} stall=${T.stall.toFixed(2)} thr=${fm.engine.toFixed(2)} el=${ctl.elevator.toFixed(2)} ai=${ctl.aileron.toFixed(2)} ru=${ctl.rudder.toFixed(2)}`);
}

// 1. at rest on the water
fm.reset({ x: 0, y: 0.3 + 2.3, z: 0, yaw: 0 });
aimFrom(0, 0);
ctl.throttle = 0;
run(8, 'rest', 2);
// 2. take-off: full power, aim a few degrees above the horizon, half flaps
ctl.throttle = 1; ctl.flaps = 0.5;
aimFrom(0, 6);
let liftoff = null;
const x0 = fm.pos.z;
run(45, 'takeoff', 3, () => { if (!liftoff && fm.t.wetFloats === 0 && fm.t.ias > 15) liftoff = { t, dist: Math.abs(fm.pos.z - x0), ias: fm.t.ias * 3.6 }; });
console.log('liftoff', liftoff);
// 3. climb and level off
ctl.flaps = 0;
aimFrom(0, 10);
run(20, 'climb', 4);
aimFrom(0, 0);
ctl.throttle = 0.7;
run(15, 'level', 5);
// 4. 90 degree right turn
aimFrom(90, 0);
run(25, 'turnR', 2.5);
// 5. 180 left
aimFrom(-90, 0);
run(30, 'turnL', 3);
// 6. stall: idle and aim high
ctl.throttle = 0;
aimFrom(-90, 35);
run(14, 'stall', 1.5);
aimFrom(-90, -5);
ctl.throttle = 0.6;
run(12, 'recover', 2);
// 7. descend and land on the water
ctl.throttle = 0.25; ctl.flaps = 1;
aimFrom(-90, -4);
let td = null;
run(120, 'approach', 4, () => {
  const agl = fm.t.agl;
  if (agl < 25) { aimFrom(-90, -1.5); ctl.throttle = 0.18; }
  if (agl < 6) { aimFrom(-90, 1.0); ctl.throttle = 0.0; }
  if (!td && fm.t.wetFloats > 0) td = { t, ias: fm.t.ias * 3.6, vs: fm.vel.y };
  if (td && t > td.t + 20) return;
});
console.log('touchdown', td);
log('final');
