// Hand-built landmarks: the fisherman's jetty (where the seaplane is moored) and the lighthouse on the
// bluff with its keeper's cottage and a sweeping beam after dark. All geometry is procedural; the
// timber and paint are shaded procedurally too (grain, sun bleaching, wet / algae line, grime streaks).
import * as THREE from 'three';
import { patchMaterial } from '../render/materials.js';
import { JETTY, jettyToWorld, worldToJetty, jettyDeckHeight, LIGHTHOUSE } from '../world/sites.js';
import { mulberry32 } from '../world/noise.js';

const WOOD_PARS = /* glsl */ `
uniform vec3 uGrainAxis;
uniform float uWoodKind;
varying vec3 vWPos;
`;
const WOOD_MAP = /* glsl */ `
{
  vec3 wp = vWPos + uOriginW;
  vec3 ax = normalize(uGrainAxis);
  float along = dot(wp, ax);
  vec3 perpA = normalize(cross(ax, vec3(0.0, 1.0, 0.0)) + vec3(1e-3));
  float across = dot(wp, perpA) + wp.y * 0.7;
  // long fibres and growth rings, cracks, knots
  float fib = vnoise(vec2(along * 2.2, across * 55.0)) * 0.6 + vnoise(vec2(along * 0.6, across * 14.0)) * 0.4;
  float crack = smoothstep(0.86, 0.95, vnoise(vec2(along * 0.9, across * 90.0)));
  float knot = smoothstep(0.82, 0.9, vnoise(wp.xz * 1.7 + wp.y * 0.5));
  vec3 bleached = vec3(0.47, 0.43, 0.37);
  vec3 dark = vec3(0.2, 0.16, 0.12);
  vec3 c = mix(dark, bleached, 0.35 + 0.55 * fib);
  c *= 1.0 - 0.5 * crack - 0.25 * knot;
  diffuseColor.rgb *= c * 1.6;
  // wet, darker timber close to the water, green algae and barnacles at the tide line and below
  float y = vFogWorldPos.y;
  float wet = 1.0 - smoothstep(0.1, 0.9, y + 0.15 * sin(along * 0.7));
  diffuseColor.rgb *= mix(1.0, 0.55, wet);
  float algae = (1.0 - smoothstep(-0.1, 0.35, y)) * smoothstep(-1.6, -0.3, y);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.05, 0.075, 0.03), algae * 0.75);
  float barn = smoothstep(0.55, 0.75, vnoise(wp.xz * 9.0 + wp.y * 11.0)) * (1.0 - smoothstep(-0.2, 0.2, y));
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.32, 0.31, 0.28), barn * 0.7);
  roughnessW = mix(0.88, 0.45, wet * 0.8);
}
`;

const PAINT_PARS = /* glsl */ `
varying vec3 vLocalP;
uniform float uLamp;
uniform float uKind;
`;
// lighthouse + cottage paint (local coordinates: y up from the tower base)
const PAINT_MAP = /* glsl */ `
{
  vec3 p = vLocalP;
  int kind = int(uKind + 0.5);
  vec3 white = vec3(0.78, 0.77, 0.73);
  vec3 red = vec3(0.42, 0.035, 0.025);
  vec3 c = white;
  float rough = 0.72;
  float metal = 0.0;
  vec3 emis = vec3(0.0);
  float ang = atan(p.z, p.x);
  if (kind == 0) {
    // tower: two red bands, door, small windows, rain streaks and salt grime
    c = mix(c, red, step(14.0, p.y) * step(p.y, 16.2));
    c = mix(c, red, step(18.0, p.y));
    float door = step(abs(ang - 1.5708), 0.24) * step(p.y, 2.3) * step(-0.02, p.y);
    c = mix(c, vec3(0.06, 0.05, 0.045), door);
    for (int i = 0; i < 3; i++) {
      float wy = 5.5 + float(i) * 4.4;
      float wa = 1.5708 + (float(i) - 1.0) * 1.2;
      float win = step(abs(ang - wa), 0.07) * step(abs(p.y - wy), 0.45);
      c = mix(c, vec3(0.02, 0.025, 0.03), win);
    }
    float streak = vnoise(vec2(ang * 30.0, p.y * 0.35)) * (1.0 - smoothstep(0.0, 18.0, p.y) * 0.4);
    c *= 1.0 - 0.18 * smoothstep(0.45, 0.85, streak);
    c *= 1.0 - 0.22 * (1.0 - smoothstep(0.0, 2.5, p.y));
  } else if (kind == 1) {
    // gallery, railing, dome: dark red painted iron
    c = vec3(0.12, 0.02, 0.015);
    rough = 0.45; metal = 0.3;
  } else if (kind == 2) {
    // lantern glass: dark reflective, glowing warm when the lamp is lit; thin vertical mullions
    float mull = smoothstep(0.035, 0.0, abs(fract(ang * 8.0 / 6.28318) - 0.5) - 0.465);
    c = mix(vec3(0.02, 0.025, 0.03), vec3(0.05), mull);
    rough = mix(0.05, 0.5, mull);
    emis = vec3(1.0, 0.82, 0.55) * uLamp * 80.0 * (1.0 - mull);
  } else if (kind == 3) {
    // keeper's cottage: whitewash, dark door and windows
    c = vec3(0.74, 0.72, 0.66);
    rough = 0.85;
    float win = step(abs(p.y - 1.55), 0.45) * step(abs(fract((p.x + p.z) * 0.42) - 0.5), 0.12);
    c = mix(c, vec3(0.02, 0.025, 0.03), win * step(0.5, abs(p.x) + abs(p.z)));
    c *= 1.0 - 0.25 * (1.0 - smoothstep(0.0, 0.8, p.y));
  } else if (kind == 4) {
    // terracotta roof tiles
    float rows = abs(fract(p.y * 5.0) - 0.5);
    c = vec3(0.3, 0.075, 0.035) * (0.8 + 0.25 * vnoise(p.xz * 3.0)) * (1.0 - 0.35 * smoothstep(0.4, 0.5, rows));
    rough = 0.7;
  } else if (kind == 5) {
    // jetty lamp
    c = vec3(0.05);
    emis = vec3(1.0, 0.75, 0.45) * uLamp * 30.0 * step(3.0, p.y);
    rough = 0.5; metal = 0.5;
  } else if (kind == 6) {
    c = vec3(0.015); rough = 0.9; // rubber tyres
  }
  diffuseColor.rgb = c;
  roughnessP = rough;
  metalnessP = metal;
  emissiveP = emis;
}
`;

function makeWoodMaterial(env, origin, axis) {
  const uniforms = { uGrainAxis: { value: axis.clone() }, uOriginW: { value: origin } };
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.85, metalness: 0 });
  patchMaterial(m, env, {
    key: 'wood', uniforms,
    onCompile: (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vWPos;')
        .replace('#include <fog_vertex>', '#include <fog_vertex>\nvWPos = wPosV.xyz;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + WOOD_PARS + '\nuniform vec3 uOriginW;\nfloat roughnessW = 0.85;')
        .replace('#include <map_fragment>', '#include <map_fragment>\n' + WOOD_MAP)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughnessW;');
    },
  });
  return m;
}

function makePaintMaterial(env, kind, lampU) {
  const uniforms = { uLamp: lampU, uKind: { value: kind } };
  const m = new THREE.MeshStandardMaterial({ color: 0xffffff, roughness: 0.7, metalness: 0 });
  patchMaterial(m, env, {
    key: 'paint-' + kind, uniforms,
    onCompile: (shader) => {
      shader.vertexShader = shader.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vLocalP;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvLocalP = position;');
      shader.fragmentShader = shader.fragmentShader
        .replace('#include <common>', '#include <common>\n' + PAINT_PARS + '\nfloat roughnessP = 0.7, metalnessP = 0.0; vec3 emissiveP = vec3(0.0);')
        .replace('#include <map_fragment>', PAINT_MAP)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = roughnessP;')
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = metalnessP;')
        .replace('#include <emissivemap_fragment>', 'totalEmissiveRadiance = emissiveP;');
    },
  });
  return m;
}

// --- lighthouse beam (effects pass) -------------------------------------------------------------------
const BEAM_VERT = /* glsl */ `
varying vec3 vW;
void main() {
  vec4 w = modelMatrix * vec4(position, 1.0);
  vW = w.xyz;
  gl_Position = projectionMatrix * viewMatrix * w;
}`;
// Volumetric light shaft: for each pixel, the closest approach between the view ray and the beam axis
// gives the in-scattered light (Gaussian profile, spreading and fading with distance from the lamp).
const BEAM_FRAG = /* glsl */ `
uniform float uIntensity;
uniform float uLen;
uniform vec3 uApex;
uniform vec3 uAxis;
uniform float uSpread;
varying vec3 vW;
void main() {
  vec3 ro = cameraPosition;
  vec3 rd = normalize(vW - ro);
  vec3 w0 = ro - uApex;
  float b = dot(rd, uAxis), d = dot(rd, w0), e = dot(uAxis, w0);
  float den = max(1.0 - b * b, 1e-4);
  float t = max((b * e - d) / den, 0.0);
  float s = max(dot(w0 + rd * t, uAxis), 0.0);
  vec3 q = w0 + rd * t - uAxis * s;
  float R = 0.3 + s * uSpread;
  float dist = length(q);
  float prof = exp(-dist * dist / (R * R) * 2.2);
  // density falls with the spreading cone, the path through it grows at grazing angles
  float path = 1.0 / sqrt(den);
  float fall = exp(-s / uLen * 4.0) * smoothstep(0.0, 6.0, s);
  float a = prof * fall * min(path, 6.0) * uIntensity / (1.0 + s * 0.02);
  gl_FragColor = vec4(vec3(1.0, 0.86, 0.62) * a, 0.0);
}`;

export class Structures {
  constructor({ env, scene, fxScene, world }) {
    this.env = env;
    this.world = world;
    this.scene = scene;
    this.origin = new THREE.Vector3();
    this.originW = new THREE.Vector3();
    this.group = new THREE.Group();
    this.group.name = 'structures';
    scene.add(this.group);
    this.lampU = { value: 0 };
    this.near = [];           // [x, z, r] colliders close to the player
    this.colliders = [];      // all colliders
    this._buildJetty();
    this._buildLighthouse();
    this._buildBeam(fxScene);
    this.setOrigin(new THREE.Vector3());
  }

  // --- jetty -------------------------------------------------------------------------------------------
  _buildJetty() {
    const J = JETTY;
    const rnd = mulberry32(77);
    const anchor = jettyToWorld(0, 0);
    this.jettyAnchor = new THREE.Vector3(anchor[0], 0, anchor[1]);
    const yaw = Math.atan2(J.dx, J.dz); // local +Z along the jetty (seaward)
    const g = new THREE.Group();
    g.rotation.y = yaw;
    this.jetty = g;
    this.group.add(g);
    const along = new THREE.Vector3(J.dx, 0, J.dz);
    const across = new THREE.Vector3(-J.dz, 0, J.dx);
    const plankMat = makeWoodMaterial(this.env, this.originW, across);
    const beamMat = makeWoodMaterial(this.env, this.originW, along);
    const pileMat = makeWoodMaterial(this.env, this.originW, new THREE.Vector3(0, 1, 0));
    // local frame helper: (u, v, y) -> local position in g (local x = -v because of the yaw convention)
    const L = (u, v, y) => new THREE.Vector3(-v, y, u);
    const m4 = new THREE.Matrix4(), q = new THREE.Quaternion(), e = new THREE.Euler(), s = new THREE.Vector3(), c = new THREE.Color();

    // planks
    const plankLen = 0.19, gap = 0.022;
    const n = Math.floor((J.u1 - J.u0) / (plankLen + gap));
    const plankGeo = new THREE.BoxGeometry(J.halfWidth * 2, 0.045, plankLen);
    const planks = new THREE.InstancedMesh(plankGeo, plankMat, n);
    for (let i = 0; i < n; i++) {
      const u = J.u0 + (i + 0.5) * (plankLen + gap);
      const h = jettyDeckHeight(u);
      const slope = (jettyDeckHeight(u + 0.1) - jettyDeckHeight(u - 0.1)) / 0.2;
      const missing = i > 40 && rnd() < 0.012; // the odd missing plank
      e.set(-Math.atan(slope) + (rnd() - 0.5) * 0.012, (rnd() - 0.5) * 0.02, (rnd() - 0.5) * 0.015);
      q.setFromEuler(e);
      s.set(1 + (rnd() - 0.5) * 0.03, missing ? 0.0001 : 1, 1);
      m4.compose(L(u, (rnd() - 0.5) * 0.04, h - 0.0225 + (rnd() - 0.5) * 0.008), q, s);
      planks.setMatrixAt(i, m4);
      const k = 0.78 + rnd() * 0.4;
      c.setRGB(k * (0.95 + rnd() * 0.1), k, k * (0.92 + rnd() * 0.1));
      planks.setColorAt(i, c);
    }
    // stringers (two beams under the planks) in 3 m segments
    const beams = [];
    for (let u = J.u0; u < J.u1 - 0.1; u += 3) {
      const u1 = Math.min(J.u1, u + 3);
      const um = (u + u1) / 2;
      const h = jettyDeckHeight(um);
      const slope = (jettyDeckHeight(u1) - jettyDeckHeight(u)) / (u1 - u);
      for (const v of [-0.85, 0.85]) beams.push({ p: L(um, v, h - 0.045 - 0.11), len: u1 - u + 0.05, w: 0.12, h: 0.22, pitch: -Math.atan(slope) });
    }
    // piles + caps
    const piles = [], caps = [];
    let pileIndex = 0;
    for (let u = J.u0 + 4; u <= J.u1 + 0.01; u += 3) {
      const h = jettyDeckHeight(u);
      const end = u > J.u1 - 1;
      for (const v of [-1.12, 1.12]) {
        const [wx, wz] = jettyToWorld(u, v);
        const bed = this.world.height(wx, wz);
        const tall = end || pileIndex % 4 === 0;
        const top = tall ? h + 0.75 + rnd() * 0.15 : h - 0.06;
        const bottom = bed - 1.2;
        piles.push({ u, v, top, bottom, r: end ? 0.17 : 0.13 + rnd() * 0.02, lean: (rnd() - 0.5) * 0.03 });
        if (tall) this.colliders.push([wx, wz, 0.22]);
      }
      caps.push({ p: L(u, 0, h - 0.045 - 0.22 - 0.09), len: 2.75 });
      pileIndex++;
    }
    const pileGeo = new THREE.CylinderGeometry(1, 1, 1, 12, 1);
    const pileMesh = new THREE.InstancedMesh(pileGeo, pileMat, piles.length);
    piles.forEach((p, i) => {
      const len = p.top - p.bottom;
      e.set(p.lean, 0, p.lean * 0.5);
      q.setFromEuler(e);
      m4.compose(L(p.u, p.v, (p.top + p.bottom) / 2), q, s.set(p.r, len, p.r));
      pileMesh.setMatrixAt(i, m4);
      const k = 0.8 + rnd() * 0.3;
      pileMesh.setColorAt(i, c.setRGB(k, k * 0.97, k * 0.93));
    });
    const boxGeo = new THREE.BoxGeometry(1, 1, 1);
    const beamMesh = new THREE.InstancedMesh(boxGeo, beamMat, beams.length + caps.length);
    let bi = 0;
    for (const b of beams) {
      e.set(b.pitch, 0, 0); q.setFromEuler(e);
      m4.compose(b.p, q, s.set(b.w, b.h, b.len));
      beamMesh.setMatrixAt(bi, m4);
      beamMesh.setColorAt(bi++, c.setRGB(0.85, 0.82, 0.78));
    }
    for (const b of caps) {
      q.identity();
      m4.compose(b.p, q, s.set(b.len, 0.18, 0.2));
      beamMesh.setMatrixAt(bi, m4);
      beamMesh.setColorAt(bi++, c.setRGB(0.8, 0.77, 0.72));
    }
    for (const m of [planks, pileMesh, beamMesh]) {
      m.castShadow = true; m.receiveShadow = true;
      m.frustumCulled = false;
      g.add(m);
    }
    // rubber tyre fenders on the mooring side, the lamp post at the end
    const tyreMat = makePaintMaterial(this.env, 6, this.lampU);
    const tyreGeo = new THREE.TorusGeometry(0.3, 0.11, 8, 18);
    const tyres = new THREE.InstancedMesh(tyreGeo, tyreMat, 4);
    [43, 47, 51, 55].forEach((u, i) => {
      e.set(0, Math.PI / 2, (rnd() - 0.5) * 0.2); q.setFromEuler(e);
      m4.compose(L(u, 1.27, J.deck - 0.55), q, s.set(1, 1, 1));
      tyres.setMatrixAt(i, m4);
    });
    tyres.castShadow = true; tyres.receiveShadow = true;
    g.add(tyres);
    const lampMat = makePaintMaterial(this.env, 5, this.lampU);
    const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.05, 0.06, 3.4, 10).translate(0, 1.7, 0), lampMat);
    const lantern = new THREE.Mesh(new THREE.BoxGeometry(0.28, 0.4, 0.28).translate(0, 3.45, 0), lampMat);
    const hood = new THREE.Mesh(new THREE.ConeGeometry(0.26, 0.2, 4).rotateY(Math.PI / 4).translate(0, 3.75, 0), lampMat);
    const lampGroup = new THREE.Group();
    lampGroup.add(pole, lantern, hood);
    lampGroup.position.copy(L(J.u1 - 0.6, -0.95, J.deck));
    lampGroup.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    g.add(lampGroup);
    {
      const [lx, lz] = jettyToWorld(J.u1 - 0.6, -0.95);
      this.colliders.push([lx, lz, 0.18]);
    }
  }

  // --- lighthouse ---------------------------------------------------------------------------------------
  _buildLighthouse() {
    const LH = LIGHTHOUSE;
    // ground under the footprint
    let minH = Infinity, maxH = -Infinity;
    for (let a = 0; a < 16; a++) for (const r of [0, 2, 3.6]) {
      const h = this.world.height(LH.x + Math.cos(a / 16 * 6.283) * r, LH.z + Math.sin(a / 16 * 6.283) * r);
      minH = Math.min(minH, h); maxH = Math.max(maxH, h);
    }
    const base = maxH + 0.35;
    this.lhBase = base;
    const g = new THREE.Group();
    this.lighthouse = g;
    this.lhAnchor = new THREE.Vector3(LH.x, 0, LH.z);
    this.group.add(g);
    const towerMat = makePaintMaterial(this.env, 0, this.lampU);
    const ironMat = makePaintMaterial(this.env, 1, this.lampU);
    const glassMat = makePaintMaterial(this.env, 2, this.lampU);
    const H = 20;
    // plinth
    const plinth = new THREE.Mesh(new THREE.CylinderGeometry(3.5, 3.7, base - minH + 1.5, 24, 1).translate(0, (base + minH - 1.5) / 2 - base, 0), towerMat);
    // tower: gently curved taper (lathe)
    const prof = [];
    for (let i = 0; i <= 16; i++) {
      const t = i / 16;
      prof.push(new THREE.Vector2(2.55 - 0.85 * t - 0.12 * Math.sin(t * Math.PI), t * H));
    }
    const tower = new THREE.Mesh(new THREE.LatheGeometry(prof, 40), towerMat);
    // gallery deck + railing
    const deck = new THREE.Mesh(new THREE.CylinderGeometry(2.45, 2.3, 0.28, 32).translate(0, H + 0.14, 0), ironMat);
    const railGroup = new THREE.Group();
    const postGeo = new THREE.CylinderGeometry(0.025, 0.025, 1.0, 6);
    for (let i = 0; i < 28; i++) {
      const a = (i / 28) * Math.PI * 2;
      const p = new THREE.Mesh(postGeo, ironMat);
      p.position.set(Math.cos(a) * 2.35, H + 0.78, Math.sin(a) * 2.35);
      railGroup.add(p);
    }
    const rail = new THREE.Mesh(new THREE.TorusGeometry(2.35, 0.035, 6, 48).rotateX(Math.PI / 2).translate(0, H + 1.27, 0), ironMat);
    const rail2 = new THREE.Mesh(new THREE.TorusGeometry(2.35, 0.02, 6, 48).rotateX(Math.PI / 2).translate(0, H + 0.8, 0), ironMat);
    // lantern room
    const wall = new THREE.Mesh(new THREE.CylinderGeometry(1.35, 1.35, 0.6, 24).translate(0, H + 0.58, 0), ironMat);
    const glass = new THREE.Mesh(new THREE.CylinderGeometry(1.3, 1.3, 2.2, 24, 1, true).translate(0, H + 1.98, 0), glassMat);
    const dome = new THREE.Mesh(new THREE.SphereGeometry(1.45, 24, 10, 0, Math.PI * 2, 0, Math.PI / 2).translate(0, H + 3.08, 0), ironMat);
    const vent = new THREE.Mesh(new THREE.SphereGeometry(0.22, 12, 8).translate(0, H + 4.6, 0), ironMat);
    const rod = new THREE.Mesh(new THREE.CylinderGeometry(0.02, 0.02, 1.2, 6).translate(0, H + 5.2, 0), ironMat);
    g.add(plinth, tower, deck, railGroup, rail, rail2, wall, glass, dome, vent, rod);
    // keeper's cottage
    const houseMat = makePaintMaterial(this.env, 3, this.lampU);
    const roofMat = makePaintMaterial(this.env, 4, this.lampU);
    const hx = 9, hz = -3, hw = 4.2, hd = 6.0, hh = 3.0;
    const hGround = this.world.height(LH.x + hx, LH.z + hz);
    const house = new THREE.Mesh(new THREE.BoxGeometry(hw, hh + 2, hd).translate(0, (hh + 2) / 2 - 2, 0), houseMat);
    house.position.set(hx, hGround - base + 0.25, hz);
    house.rotation.y = 0.35;
    const roofShape = new THREE.Shape();
    roofShape.moveTo(-hw / 2 - 0.35, 0); roofShape.lineTo(0, 1.7); roofShape.lineTo(hw / 2 + 0.35, 0); roofShape.lineTo(-hw / 2 - 0.35, 0);
    const roof = new THREE.Mesh(new THREE.ExtrudeGeometry(roofShape, { depth: hd + 0.5, bevelEnabled: false }).translate(0, hh, -(hd + 0.5) / 2), roofMat);
    house.add(roof);
    g.add(house);
    g.traverse((o) => { if (o.isMesh) { o.castShadow = true; o.receiveShadow = true; } });
    glass.castShadow = false;
    g.position.y = base;
    // colliders: tower and cottage
    this.colliders.push([LH.x, LH.z, 2.75]);
    const cs = Math.cos(0.35), sn = Math.sin(0.35);
    for (const dz of [-2, 0, 2]) {
      this.colliders.push([LH.x + hx + sn * dz, LH.z + hz + cs * dz, 2.4]);
    }
    this.lampPos = new THREE.Vector3(LH.x, base + H + 1.9, LH.z);
  }

  _buildBeam(fxScene) {
    // two opposed beams; each is a (generous) cone mesh whose back faces run the shaft shader
    const len = 1200, spread = 0.045;
    const geo = new THREE.CylinderGeometry(len * spread * 3 + 2, 2.5, len, 20, 1, true);
    geo.rotateX(Math.PI / 2); // along +z
    geo.translate(0, 0, len / 2);
    this.beams = new THREE.Group();
    this.beamMats = [];
    for (const a of [0, Math.PI]) {
      const mat = new THREE.ShaderMaterial({
        vertexShader: BEAM_VERT, fragmentShader: BEAM_FRAG,
        uniforms: {
          uIntensity: { value: 0 }, uLen: { value: len }, uApex: { value: new THREE.Vector3() },
          uAxis: { value: new THREE.Vector3(0, 0, 1) }, uSpread: { value: spread },
        },
        transparent: true, depthWrite: false, side: THREE.BackSide,
        blending: THREE.CustomBlending, blendSrc: THREE.OneFactor, blendDst: THREE.OneFactor,
      });
      const m = new THREE.Mesh(geo, mat);
      m.rotation.y = a;
      m.frustumCulled = false;
      this.beams.add(m);
      this.beamMats.push(mat);
    }
    fxScene.add(this.beams);
  }

  setOrigin(o) {
    this.origin.copy(o);
    this.originW.copy(o);
    this.jetty.position.set(this.jettyAnchor.x - o.x, 0, this.jettyAnchor.z - o.z);
    this.lighthouse.position.set(this.lhAnchor.x - o.x, this.lhBase, this.lhAnchor.z - o.z);
    this.beams.position.set(this.lampPos.x - o.x, this.lampPos.y, this.lampPos.z - o.z);
  }

  update(dt, time, sunY, camWorld) {
    // lamps come on at dusk
    const lamp = 1 - THREE.MathUtils.smoothstep(sunY, -0.04, 0.06);
    this.lampU.value = lamp;
    this.beams.rotation.y = time * 0.75;
    this.beams.children.forEach((m) => { m.rotation.x = -0.025; });
    this.beams.updateMatrixWorld(true);
    this.beams.children.forEach((m, i) => {
      const u = this.beamMats[i].uniforms;
      u.uApex.value.setFromMatrixPosition(m.matrixWorld);
      u.uAxis.value.set(0, 0, 1).transformDirection(m.matrixWorld);
      u.uIntensity.value = lamp * 2.4;
    });
    this.beams.visible = lamp > 0.01;
    // colliders near the player
    const near = this.near;
    near.length = 0;
    for (const c of this.colliders) {
      const dx = c[0] - camWorld.x, dz = c[1] - camWorld.z;
      if (dx * dx + dz * dz < 900) near.push(c[0], c[1], c[2]);
    }
  }

  // walkable surfaces for the player (jetty deck, lighthouse plinth)
  heightAt(x, z) {
    const [u, v] = worldToJetty(x, z);
    let h = -Infinity;
    if (u >= JETTY.u0 && u <= JETTY.u1 && Math.abs(v) <= JETTY.halfWidth + 0.05) h = jettyDeckHeight(u);
    const dx = x - LIGHTHOUSE.x, dz = z - LIGHTHOUSE.z;
    if (dx * dx + dz * dz < 3.65 * 3.65) h = Math.max(h, this.lhBase);
    return h;
  }

  // solid obstacles for the aircraft (the jetty is a block from the sea bed to the deck)
  solidHeightAt(x, z) {
    const [u, v] = worldToJetty(x, z);
    if (u >= JETTY.u0 && u <= JETTY.u1 + 0.3 && Math.abs(v) <= JETTY.halfWidth + 0.2) return jettyDeckHeight(u);
    const dx = x - LIGHTHOUSE.x, dz = z - LIGHTHOUSE.z;
    if (dx * dx + dz * dz < 2.6 * 2.6) return this.lhBase + 24.5;
    return -Infinity;
  }
}
