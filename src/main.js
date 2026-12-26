// Hainan Coast — an infinite, photorealistic open-world coastline in Three.js.
import * as THREE from 'three';
import { SunLight } from 'three/addons/lights/SunLight.js';
import { PRESETS, pickPreset } from './config.js';
import { Sky } from './sky/Sky.js';
import { Pipeline } from './render/Pipeline.js';
import { installShaderChunks } from './render/materials.js';
import { FullscreenPass, makePassMaterial } from './render/fullscreen.js';
import { loadMaterialArray, loadMaterialSet } from './render/textures.js';
import { createWorld } from './world/worldgen.js';
import { WorkerPool } from './world/WorkerPool.js';
import { Terrain } from './world/Terrain.js';
import { ScatterManager } from './world/ScatterManager.js';
import { Ocean } from './water/Ocean.js';
import { swellAt } from './water/waves.js';
import { Rocks } from './objects/Rocks.js';
import { Palms } from './objects/Palms.js';
import { Vegetation } from './objects/Vegetation.js';
import { Trees } from './objects/Trees.js';
import { Life } from './objects/Life.js';
import { Structures } from './objects/Structures.js';
import { Spray } from './fx/Spray.js';
import { Aircraft } from './vehicles/Aircraft.js';
import { Player } from './player/Player.js';
import { UI } from './ui/UI.js';
import { FlightHUD, fmtDist } from './ui/FlightHUD.js';
import { MapView } from './ui/MapView.js';
import { PhotoMode } from './ui/PhotoMode.js';
import { Ambience } from './audio/Ambience.js';
import { smoothstep } from './world/noise.js';
import { LANDMARKS, MOORING, jettyToWorld, JETTY } from './world/sites.js';

const params = new URLSearchParams(location.search);
const TEST = params.has('test');
const SPAWN = { x: 0.1, z: 0.45, yaw: 0.0, pitch: -0.03 };
const $ = (id) => document.getElementById(id);

async function main() {
  installShaderChunks();
  const ui = new UI();
  const presetName = TEST && !params.get('q') ? 'test' : pickPreset();
  const quality = { ...PRESETS[presetName] };

  const canvas = $('c');
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas, antialias: false, alpha: false, depth: false, stencil: false,
      powerPreference: 'high-performance', reversedDepthBuffer: true,
    });
  } catch (e) {
    ui.error('WebGL 2 is required to run this experience. Please use a recent desktop browser with hardware acceleration enabled.');
    return;
  }
  renderer.setPixelRatio(1);
  renderer.toneMapping = THREE.NoToneMapping;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFShadowMap;
  renderer.autoClear = false;
  renderer.info.autoReset = false;

  const camera = new THREE.PerspectiveCamera(TEST ? 62 : 64, 16 / 9, 0.08, 60000);
  camera.rotation.order = 'YXZ';
  const origin = new THREE.Vector3();
  const scene = new THREE.Scene();
  scene.fog = new THREE.Fog(0xffffff, 1, 2);
  const fxScene = new THREE.Scene();

  ui.progress(0.04, 'Forming clouds…');
  await nextFrame();
  const sky = new Sky(renderer, quality);
  if (params.get('t')) sky.params.timeOfDay = parseFloat(params.get('t'));
  if (params.get('cov')) sky.params.coverage = parseFloat(params.get('cov'));
  sky.updateSun(true);
  sky.worldOffset = origin;
  scene.add(sky.background);
  const env = sky.envUniforms;

  const sun = new SunLight(0xffffff, 1);
  sun.castShadow = true;
  sun.shadow.mapSize.set(quality.shadowMapSize, quality.shadowMapSize);
  sun.shadow.camera.far = quality.shadowDistance;
  sun.shadow.bias = -0.0003;
  sun.shadow.normalBias = 0.035;
  sun.shadow.radius = 2;
  scene.add(sun);

  ui.progress(0.1, 'Loading photoscanned materials…');
  let loaded = 0;
  const tick = () => { loaded++; ui.progress(0.1 + loaded * 0.06, 'Loading photoscanned materials…'); };
  const [terrainTex, granite, graniteBrown, bark] = await Promise.all([
    loadMaterialArray(['sand', 'ripples', 'wetsand', 'grass', 'lushgrass', 'cliff', 'laterite'], 'terrain', 1024).then((r) => { tick(); return r; }),
    loadMaterialSet('granite', 'rock').then((r) => { tick(); return r; }),
    loadMaterialSet('granite_brown', 'rock').then((r) => { tick(); return r; }),
    loadMaterialSet('bark', 'palm').then((r) => { tick(); return r; }),
  ]);

  ui.progress(0.36, 'Sculpting granite boulders…');
  await nextFrame();
  const world = createWorld();
  const workers = Math.max(2, Math.min(4, (navigator.hardwareConcurrency || 4) - 1));
  const pool = new WorkerPool(workers);
  const terrain = new Terrain({ world, pool, quality, env, textures: terrainTex, scene });
  const rocks = new Rocks({ quality, env, textures: { granite, graniteBrown }, scene });
  ui.progress(0.42, 'Growing coconut palms…');
  await nextFrame();
  const palms = new Palms({ quality, env, textures: { bark }, scene });
  const trees = new Trees({ quality, env, textures: { bark }, scene });
  const life = new Life({ env, scene, world });
  const vegetation = new Vegetation({ quality, env, scene, pool });
  const plantsPromise = vegetation.loadPlants(env).catch((e) => console.warn('plants failed', e));
  const scatter = new ScatterManager({ pool, quality, rocks, palms, vegetation, trees });

  const pipeline = new Pipeline(renderer, quality);
  let ocean = null;
  function resize() {
    const w = window.innerWidth, h = window.innerHeight;
    renderer.setSize(w, h, false);
    camera.aspect = w / h;
    camera.updateProjectionMatrix();
    pipeline.setSize(w * quality.renderScale, h * quality.renderScale);
    if (ocean) ocean.setTargets(pipeline.sceneTexture, pipeline.depthTexture, pipeline.width, pipeline.height);
  }
  window.addEventListener('resize', resize);
  resize();
  ocean = new Ocean({ renderer, quality, env, sceneColor: pipeline.sceneTexture, sceneDepth: pipeline.depthTexture, reversed: pipeline.reversed });
  ocean.setTargets(pipeline.sceneTexture, pipeline.depthTexture, pipeline.width, pipeline.height);

  ui.progress(0.45, 'Building the jetty and the lighthouse…');
  await nextFrame();
  const spray = new Spray({ env, pipeline });
  fxScene.add(spray.mesh);
  const structures = new Structures({ env, scene, fxScene, world });
  const aircraft = new Aircraft({ env, scene, fxScene, world, terrain, rocks, structures, spray, domElement: canvas });
  aircraft.moorAt(MOORING);

  const player = new Player({
    domElement: canvas, terrain, rocks, palms, trees, waterLevel: 0,
    extraGround: (x, z) => Math.max(structures.heightAt(x, z), aircraft.heightAt(x, z)),
    extraColliders: () => structures.near,
  });
  const ambience = new Ambience();
  const flightHUD = new FlightHUD($('flighthud'));

  const state = {
    sky, pipeline, camera, presetName, timeLapse: false, playing: false, started: false,
    mode: 'walk',          // walk | plane
    overlay: null,         // null | map | photo | help
    waypoint: null,
    baseFov: TEST ? 62 : 64,
    sensitivity: 1,
    zoom: false,
    exitArmed: 0,
  };
  try { const s = parseFloat(localStorage.getItem('hainan.sens')); if (s > 0) state.sensitivity = s; } catch (e) { /* storage unavailable */ }

  // --- discoveries ---------------------------------------------------------------------------------
  let discovered = new Set();
  try { discovered = new Set(JSON.parse(localStorage.getItem('hainan.discovered') || '[]')); } catch (e) { /* storage unavailable */ }
  if (TEST) discovered = new Set(LANDMARKS.map((l) => l.id));
  const saveDiscovered = () => { try { localStorage.setItem('hainan.discovered', JSON.stringify([...discovered])); } catch (e) { /* ignore */ } };
  function discover(L, quiet = false) {
    if (discovered.has(L.id)) return;
    discovered.add(L.id);
    saveDiscovered();
    if (quiet) return;
    ui.toast({ kicker: 'New place discovered', title: L.name, body: L.blurb, duration: 5200 });
    ambience.chime();
  }

  // --- floating origin -----------------------------------------------------------------------------
  function setOrigin(x, z) {
    const dx = x - origin.x, dz = z - origin.z;
    origin.set(x, 0, z);
    terrain.setOrigin(origin);
    rocks.setOrigin(origin);
    palms.setOrigin(origin);
    trees.setOrigin(origin);
    life.setOrigin(origin);
    vegetation.setOrigin(origin);
    structures.setOrigin(origin);
    aircraft.setOrigin(origin);
    ocean.applyOrigin(origin);
    const r = env.uCloudShadowRect.value;
    r.x -= dx; r.y -= dz;
  }
  setOrigin(0, 0);

  // --- camera placement ----------------------------------------------------------------------------
  const eye = new THREE.Vector3();
  let camOverride = null;
  if (params.get('cam')) {
    const [x, y, z, yw, pt] = params.get('cam').split(',').map(Number);
    camOverride = { x, y, z, yaw: (yw || 0) * Math.PI / 180, pitch: (pt || 0) * Math.PI / 180 };
  }
  player.yaw = SPAWN.yaw;
  player.pitch = SPAWN.pitch;
  const _w = [0, 0];
  // lowest height a camera may take at (x, z): above the terrain and the waves
  const camGround = (x, z) => {
    const t = terrain.heightAt(x, z);
    if (t < 0.2) {
      swellAt(x, z, ocean.time, Math.max(0, -t), _w);
      return Math.max(t, _w[0] + 0.25);
    }
    return t;
  };

  function placeCamera(dt) {
    if (camOverride) {
      eye.set(camOverride.x, camOverride.y, camOverride.z);
      camera.rotation.set(camOverride.pitch, camOverride.yaw, 0);
    } else if (state.overlay === 'photo') {
      photo.pose(eye, camera.quaternion);
    } else if (state.mode === 'plane') {
      aircraft.cameraPose(eye, camera.quaternion, dt, camGround);
    } else {
      player.eyePosition(eye, dt);
      camera.rotation.set(player.pitch, player.yaw, 0);
    }
    if (Math.abs(eye.x - origin.x) > 2048 || Math.abs(eye.z - origin.z) > 2048) {
      setOrigin(Math.round(eye.x / 1024) * 1024, Math.round(eye.z / 1024) * 1024);
    }
    camera.position.set(eye.x - origin.x, eye.y, eye.z - origin.z);
    camera.updateMatrixWorld();
  }

  // --- initial world generation around the spawn ---------------------------------------------
  ui.progress(0.48, 'Shaping the coastline…');
  const genStart = performance.now();
  let spawned = false;
  while (true) {
    if (!spawned && rocks.tiles.size > 0) {
      player.teleport(SPAWN.x, SPAWN.z, SPAWN.yaw);
      spawned = true;
    }
    if (!spawned) player.pos.set(SPAWN.x, 0, SPAWN.z);
    placeCamera(0.016);
    terrain.update(eye);
    scatter.update(eye);
    rocks.update(camera, eye);
    ocean.updateDepthMap(pool, eye, origin);
    vegetation.update(camera, eye, 0, 0.016);
    const ready = terrain.settled && terrain.selected.length > 0 && scatter.settled && ocean.depthWorld && rocks.tiles.size > 0;
    if (ready) break;
    await new Promise((r) => setTimeout(r, 40));
    const p = Math.min(1, (performance.now() - genStart) / 25000);
    ui.progress(0.48 + p * 0.38, terrain.settled ? 'Placing boulders and palms…' : 'Shaping the coastline…');
  }
  player.teleport(SPAWN.x, SPAWN.z, SPAWN.yaw);
  player.pitch = SPAWN.pitch;
  await plantsPromise;

  ui.progress(0.9, 'Baking the sky…');
  await nextFrame();
  placeCamera(0.016);
  sky.renderFull(camera);
  scene.environment = sky.environment;
  ui.progress(0.95, 'Compiling shaders…');
  await nextFrame();
  try { renderer.compile(scene, camera); renderer.compile(fxScene, camera); } catch (e) { /* ignore */ }

  // --- pointer lock & overlays -------------------------------------------------------------------
  function lock() {
    const p = canvas.requestPointerLock && canvas.requestPointerLock({ unadjustedMovement: true });
    if (p && p.catch) {
      p.catch(() => {
        const p2 = canvas.requestPointerLock();
        if (p2 && p2.catch) p2.catch(() => ui.showPaused(lock));
      });
    }
  }
  function unlock() { if (document.pointerLockElement) document.exitPointerLock(); }

  const photo = new PhotoMode({ canvas, camera, pipeline, sky, renderer, onExit: () => exitPhoto() });
  const mapView = new MapView({
    pool, world,
    isDiscovered: (id) => discovered.has(id),
    getState: () => ({
      x: eye.x, z: eye.z, heading: camHeading(),
      plane: { x: aircraft.fm.pos.x, z: aircraft.fm.pos.z, heading: aircraft.fm.t.heading, piloted: state.mode === 'plane' },
      waypoint: state.waypoint,
    }),
    onWaypoint: (wp) => { state.waypoint = wp; },
    onTravel: (x, z) => { travelTo(x, z); closeMap(); },
    onClose: () => closeMap(),
  });

  function openOverlay(name) {
    state.overlay = name;
    player.keys.clear();
    aircraft.keys.clear();
    unlock();
    ui.hideHud();
    flightHUD.show(false);
  }
  function closeOverlay() {
    state.overlay = null;
    if (state.playing) { ui.showPlaying(); lock(); }
  }
  function openMap() { openOverlay('map'); mapView.show(); }
  function closeMap() { mapView.hide(); closeOverlay(); }
  function openHelp() { openOverlay('help'); ui.help(true); }
  function closeHelp() { ui.help(false); closeOverlay(); }
  function enterPhoto() {
    openOverlay('photo');
    photo.enter(eye, camera.quaternion);
    // full resolution while composing a photo
    drs.scale = drs.max; quality.renderScale = drs.max; resize();
  }
  function exitPhoto() { photo.exit(); closeOverlay(); }
  $('help-close').addEventListener('click', () => closeHelp());

  // --- the seaplane ----------------------------------------------------------------------------------
  const _v = new THREE.Vector3();
  let firstFlight = true;
  function boardPlane() {
    state.mode = 'plane';
    player.enabled = false;
    player.keys.clear();
    player.fly = false;
    state.zoom = false;
    aircraft.board();
    ui.prompt(null);
    if (firstFlight) {
      firstFlight = false;
      ui.toast({ kicker: 'Seaplane', title: 'Ready to fly', body: 'W / scroll: throttle · mouse: steer · F: flaps · C: camera · ? for all controls', duration: 6500 });
    }
  }
  function exitPlane() {
    aircraft.leave();
    const p = aircraft.exitPoint(_v);
    player.teleport(p.x, p.z, -aircraft.fm.t.heading + Math.PI / 2);
    player.pitch = -0.05;
    player.fly = false;
    player.enabled = true;
    state.mode = 'walk';
    flightHUD.show(false);
    ambience.setVehicle({ active: false, rpm: 0, airspeed: 0, waterSpeed: 0, inside: false });
  }
  // leave the aircraft without stepping out next to it (teleports): it returns to its mooring
  function leavePlaneAnywhere() {
    aircraft.leave();
    aircraft.park();
    state.mode = 'walk';
    player.enabled = true;
    player.fly = false;
    flightHUD.show(false);
    ui.crash(false);
    ambience.setVehicle({ active: false, rpm: 0, airspeed: 0, waterSpeed: 0, inside: false });
  }
  function returnToJetty() {
    if (state.mode === 'plane') aircraft.leave();
    aircraft.moorAt(MOORING);
    const [x, z] = jettyToWorld(46, -0.2);
    player.teleport(x, z, MOORING.yaw + 0.4);
    player.pitch = -0.08;
    player.enabled = true;
    player.fly = false;
    state.mode = 'walk';
    flightHUD.show(false);
    ambience.setVehicle({ active: false, rpm: 0, airspeed: 0, waterSpeed: 0, inside: false });
  }
  // flight mode from anywhere: board the aircraft if it's close, otherwise bring it here
  function flightMode() {
    if (state.mode === 'plane') return;
    const px = player.pos.x, pz = player.pos.z;
    const fp = aircraft.fm.pos;
    if (!aircraft.fm.crashed && Math.hypot(fp.x - px, fp.z - pz) < 120) { boardPlane(); return; }
    // open water nearby: start on the water, nose toward deeper water
    let best = null;
    for (let r = 25; r <= 300 && !best; r += 25) {
      for (let a = 0; a < 16; a++) {
        const ang = player.yaw + (a / 16) * Math.PI * 2;
        const x = px - Math.sin(ang) * r, z = pz - Math.cos(ang) * r;
        if (-world.height(x, z) < 2.6) continue;
        let ok = true;
        for (const d of [-14, 14]) for (const e of [-14, 14]) if (-world.height(x + d, z + e) < 1.6) ok = false;
        if (ok) { best = { x, z }; break; }
      }
    }
    if (best) {
      let bestYaw = player.yaw, bestDepth = -1;
      for (let a = 0; a < 16; a++) {
        const yw = (a / 16) * Math.PI * 2;
        let depth = 0;
        for (const d of [80, 160, 260]) depth += Math.min(30, -world.height(best.x - Math.sin(yw) * d, best.z - Math.cos(yw) * d));
        if (depth > bestDepth) { bestDepth = depth; bestYaw = yw; }
      }
      aircraft.placeOnWater(best.x, best.z, bestYaw);
      aircraft.moored = false;
      aircraft.engineOn = true;
      boardPlane();
      aircraft.throttle = 0;
      ui.toast({ small: true, title: 'The seaplane is on the water — throttle up with W', duration: 4000 });
      return;
    }
    // otherwise start in the air
    const yaw = player.yaw;
    const fx = -Math.sin(yaw), fz = -Math.cos(yaw);
    const x = px + fx * 60, z = pz + fz * 60;
    let gmax = 0;
    for (let d = 0; d <= 3000; d += 150) for (const o of [-300, 0, 300]) gmax = Math.max(gmax, world.height(x + fx * d - fz * o, z + fz * d + fx * o));
    aircraft.placeInAir(x, Math.min(1250, gmax + 170), z, yaw, 52);
    aircraft.moored = false;
    boardPlane();
  }
  aircraft.onEvent = (type, ev) => {
    if (type === 'crash' && state.mode === 'plane') {
      ui.crash(true, 'Crashed', `${ev.reason}. Returning to the last safe position…`);
      ambience.crash();
    } else if (type === 'reset') {
      ui.crash(false);
    } else if (type === 'touchdown' && state.mode === 'plane') {
      ambience.splash(Math.min(2, ev.speed / 15));
      if (ev.speed > 15 && ev.vs < 4) {
        const k = ev.vs < 1.0 ? 'Smooth landing' : ev.vs < 2.5 ? 'Good landing' : 'Firm landing';
        ui.toast({ small: true, title: `${k} · ${Math.round(ev.speed * 3.6)} km/h, ${ev.vs.toFixed(1)} m/s`, duration: 3000 });
      }
    } else if (type === 'camera') {
      ui.toast({ small: true, title: { chase: 'Chase camera', cockpit: 'Cockpit', orbit: 'Cinematic camera' }[ev], duration: 1500 });
    } else if (type === 'flaps') {
      ambience.click();
    }
  };

  // --- travel ----------------------------------------------------------------------------------------
  function travelTo(x, z) {
    const h = world.height(x, z);
    if (h > 0.3) {
      if (state.mode === 'plane') leavePlaneAnywhere();
      player.teleport(x, z, player.yaw);
      player.fly = false;
      ui.toast({ small: true, title: 'Travelled on foot', duration: 2500 });
    } else {
      // over water: arrive by seaplane
      let yaw = 0, bestDepth = -1;
      for (let a = 0; a < 16; a++) {
        const yw = (a / 16) * Math.PI * 2;
        const d = -world.height(x - Math.sin(yw) * 150, z - Math.cos(yw) * 150);
        if (d > bestDepth) { bestDepth = d; yaw = yw; }
      }
      if (-h > 2.2) aircraft.placeOnWater(x, z, yaw);
      else aircraft.placeInAir(x, 160, z, yaw, 50);
      aircraft.moored = false;
      if (state.mode !== 'plane') boardPlane();
      ui.toast({ small: true, title: 'Travelled by seaplane', duration: 2500 });
    }
    state.waypoint = null;
  }

  // --- settings ------------------------------------------------------------------------------------
  ui.bindSettings(state, {
    quality: (name) => {
      try { localStorage.setItem('hainan.quality', name); } catch (e) { /* storage unavailable */ }
      const u = new URL(location.href);
      u.searchParams.set('q', name);
      location.href = u.toString();
    },
    sound: (on) => ambience.setEnabled(on),
    sensitivity: (v) => { try { localStorage.setItem('hainan.sens', String(v)); } catch (e) { /* ignore */ } },
    resume: () => lock(),
    spawn: () => {
      if (state.mode === 'plane') leavePlaneAnywhere();
      player.teleport(SPAWN.x, SPAWN.z, SPAWN.yaw); player.pitch = SPAWN.pitch; player.fly = false; lock();
    },
    jetty: () => { returnToJetty(); lock(); },
    help: () => { ui.settings.classList.add('hidden'); openHelp(); },
    random: () => {
      if (state.mode === 'plane') leavePlaneAnywhere();
      for (let i = 0; i < 400; i++) {
        const a = Math.random() * Math.PI * 2, d = 2000 + Math.random() * 20000;
        const x = eye.x + Math.cos(a) * d, z = eye.z + Math.sin(a) * d;
        const s = world.sample(x, z, {});
        if (s.c > 15 && s.c < 90 && s.h > 0.8 && s.h < 5) {
          const gx = world.continent(x + 10, z) - world.continent(x - 10, z);
          const gz = world.continent(x, z + 10) - world.continent(x, z - 10);
          const yaw = Math.atan2(gx, gz);
          player.teleport(x, z, yaw);
          player.fly = false;
          break;
        }
      }
      lock();
    },
  });
  document.addEventListener('pointerlockchange', () => {
    const locked = document.pointerLockElement === canvas;
    if (locked) {
      if (!state.overlay) { state.playing = true; ui.showPlaying(); }
    } else if (state.playing && !state.overlay) {
      ui.refreshSettings();
      ui.showSettings();
      flightHUD.show(false);
    }
  });

  document.addEventListener('keydown', (e) => {
    if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
    const k = e.code;
    if (k === 'Escape') {
      if (state.overlay === 'map') closeMap();
      else if (state.overlay === 'help') closeHelp();
      else if (state.overlay === 'photo') exitPhoto();
      return;
    }
    if (e.repeat || !state.started) return;
    if (k === 'KeyM') { if (state.overlay === 'map') closeMap(); else if (!state.overlay) openMap(); return; }
    if (k === 'KeyP') { if (state.overlay === 'photo') exitPhoto(); else if (!state.overlay) enterPhoto(); return; }
    if (k === 'Slash' || e.key === '?') { if (state.overlay === 'help') closeHelp(); else if (!state.overlay) openHelp(); return; }
    if (state.overlay || !document.pointerLockElement) return;
    if (k === 'KeyH') { const hidden = ui.toggleHidden(); flightHUD.show(!hidden && state.mode === 'plane'); }
    if (k === 'KeyT') state.timeLapse = !state.timeLapse;
    if (k === 'BracketLeft') sky.params.timeOfDay = (sky.params.timeOfDay - 0.25 + 24) % 24;
    if (k === 'BracketRight') sky.params.timeOfDay = (sky.params.timeOfDay + 0.25) % 24;
    if (k === 'KeyG') flightMode();
    if (k === 'KeyE') interact();
  });
  // binoculars (right mouse) while walking
  document.addEventListener('mousedown', (e) => { if (e.button === 2 && state.mode === 'walk' && document.pointerLockElement === canvas) state.zoom = true; });
  document.addEventListener('mouseup', (e) => { if (e.button === 2) state.zoom = false; });
  document.addEventListener('contextmenu', (e) => { if (document.pointerLockElement === canvas) e.preventDefault(); });

  function nearPlane() {
    if (aircraft.fm.crashed || aircraft.hidden) return false;
    const d = aircraft.doorWorld(_v);
    const dd = Math.hypot(d.x - player.pos.x, d.z - player.pos.z);
    const dc = Math.hypot(aircraft.fm.pos.x - player.pos.x, aircraft.fm.pos.z - player.pos.z);
    return (dd < 4.5 || dc < 6.5) && Math.abs(player.pos.y - d.y) < 4;
  }
  function interact() {
    if (state.mode === 'walk') {
      if (nearPlane()) boardPlane();
      return;
    }
    const fm = aircraft.fm;
    if (fm.canExit) { exitPlane(); return; }
    if (fm.t.onWater) { ui.toast({ small: true, title: 'Slow down to step out', duration: 2000 }); return; }
    const now = performance.now();
    if (now - state.exitArmed < 3000) { returnToJetty(); state.exitArmed = 0; return; }
    state.exitArmed = now;
    ui.toast({ small: true, title: 'Land on the water to step out — press E again to return to the jetty', duration: 3000 });
  }

  // footsteps
  player.onStep = (x, z, swimming) => {
    if (state.mode !== 'walk' || player.fly) return;
    let surface = 'sand';
    const ground = terrain.heightAt(x, z);
    if (swimming || (player.pos.y < 0.12 && ground < 0.05)) surface = 'water';
    else if (player.surfaceKind === 'structure') surface = 'wood';
    else if (player.surfaceKind === 'rock') surface = 'rock';
    else if (world.continent(x, z) > 75) surface = 'grass';
    ambience.footstep(surface);
  };

  const camHeading = () => {
    camera.getWorldDirection(_v);
    return Math.atan2(_v.x, -_v.z);
  };
  const placeName = () => {
    let best = null, bd = Infinity;
    for (const L of LANDMARKS) {
      if (!discovered.has(L.id)) continue;
      const d = Math.hypot(L.x - eye.x, L.z - eye.z);
      if (d < L.radius && d < bd) { bd = d; best = L; }
    }
    const s = world.sample(eye.x, eye.z, {});
    const above = eye.y - Math.max(s.h, 0);
    const prefix = state.mode === 'plane' && above > 30 ? 'Over ' : '';
    if (best) return prefix + best.name;
    if (above > 150) return state.mode === 'plane' ? (s.c < -60 ? 'Over the open sea' : 'Over the island') : 'Above the island';
    if (s.c < -60) return 'Open sea';
    if (s.c < 25 && s.rocky > 0.45) return 'Granite shore';
    if (s.c < 25) return 'Shoreline';
    if (s.c < 140) return s.rocky > 0.6 ? 'Boulder beach' : 'Coconut beach';
    if (s.h > 250) return 'Mountain ridge';
    if (s.forest > 0.5) return 'Tropical woodland';
    return 'Coastal hills';
  };

  const startPlaying = () => {
    lock();
    ambience.start();
    state.playing = true;
    state.started = true;
    ui.showPlaying();
    const shore = LANDMARKS.find((l) => l.id === 'shore');
    setTimeout(() => discover(shore), 1200);
  };
  ui.ready(startPlaying, () => {
    returnToJetty();
    startPlaying();
    boardPlane();
  });

  // --- main loop -----------------------------------------------------------------------------
  // dynamic resolution: keep the frame rate smooth on slower GPUs
  const drs = { scale: quality.renderScale, max: quality.renderScale, acc: 0, n: 0, low: 0, high: 0 };
  function adaptResolution(dt) {
    if (TEST || !state.playing || state.overlay === 'photo') return;
    drs.acc += dt; drs.n++;
    if (drs.acc < 1) return;
    const fps = drs.n / drs.acc;
    drs.acc = 0; drs.n = 0;
    drs.low = fps < 28 ? drs.low + 1 : 0;
    drs.high = fps > 52 ? drs.high + 1 : 0;
    let next = drs.scale;
    if (drs.low >= 2) { next = Math.max(0.5, drs.scale - 0.1); drs.low = 0; }
    else if (drs.high >= 4) { next = Math.min(drs.max, drs.scale + 0.05); drs.high = 0; }
    if (Math.abs(next - drs.scale) > 1e-3) {
      drs.scale = next;
      quality.renderScale = next;
      resize();
    }
  }

  // field of view: binoculars, a touch wider at speed in the air
  function updateFov(dt) {
    if (state.overlay === 'photo' || camOverride) return;
    let target = state.baseFov;
    if (state.mode === 'walk' && state.zoom) target = 16;
    if (state.mode === 'plane' && aircraft.camMode !== 'cockpit') target += Math.min(7, Math.max(0, aircraft.fm.t.tas - 20) * 0.11);
    const k = 1 - Math.exp(-dt * (state.zoom ? 9 : 5));
    const fov = camera.fov + (target - camera.fov) * k;
    if (Math.abs(fov - camera.fov) > 1e-3) { camera.fov = fov; camera.updateProjectionMatrix(); }
    player.sensitivity = 0.0021 * state.sensitivity * (camera.fov / state.baseFov);
    aircraft.mouseSens = 0.0019 * state.sensitivity;
    ui.zoomHint(state.mode === 'walk' && state.zoom ? `× ${(Math.tan(state.baseFov * Math.PI / 360) / Math.tan(camera.fov * Math.PI / 360)).toFixed(1)}` : null);
  }

  // flight warnings (terrain look-ahead is sampled a few times per second)
  let terrainWarn = 0, terrainT = 0;
  function flightWarnings(dt) {
    const fm = aircraft.fm, t = fm.t;
    const out = [];
    if (fm.crashed) return out;
    const sp = fm.vel.length();
    terrainT += dt;
    if (terrainT > 0.25) {
      terrainT = 0;
      terrainWarn = 0;
      if (!t.onWater && sp > 20) {
        for (const s of [2, 4, 6]) {
          const x = fm.pos.x + fm.vel.x * s, z = fm.pos.z + fm.vel.z * s, y = fm.pos.y + fm.vel.y * s;
          const h = world.height(x, z);
          // over water only a steep, fast descent is a hazard (a gentle one is a landing)
          if (h < 0) { if (fm.vel.y < -6 && y - 2.5 < 8) { terrainWarn = s; break; } continue; }
          if (y - 2.5 < h + 8) { terrainWarn = s; break; }
        }
      }
    }
    if (!t.onWater && t.ias > 8 && (t.stall > 0.05 || t.alpha > t.aStall - 0.03)) out.push({ text: 'STALL', level: 'red' });
    if (terrainWarn && t.agl > 3) out.push({ text: t.vs < -2 ? 'PULL UP' : 'TERRAIN AHEAD', level: 'red' });
    if (t.ias * 3.6 > 300) out.push({ text: 'OVERSPEED', level: 'amber' });
    if (fm.pos.y > 1290) out.push({ text: 'CLOUD BASE — DESCEND', level: 'amber' });
    if (t.onWater) {
      if (sp < 2.5 && aircraft.throttle < 0.15) out.push({ text: 'W or scroll: throttle up · aim above the horizon to take off', level: 'hint' });
      else if (sp > 8 && sp < 26) out.push({ text: `${Math.round(t.ias * 3.6)} km/h — lift off from about 100 km/h`, level: 'hint' });
    } else if (t.agl < 60 && t.vs < -0.5 && t.ias < 50 && aircraft.flapStep === 0 && t.surfaceY <= 0.01) {
      out.push({ text: 'Landing? F: flaps · slow down · shallow descent', level: 'hint' });
    }
    return out;
  }

  const timer = new THREE.Timer();
  let frame = 0;
  let maxFrames = parseInt(params.get('frames') || '0', 10);
  const debugPano = params.get('pano');
  let panoPass = null;
  let discT = 0;
  const _lightCol = new THREE.Color();
  const test = { hold: false };
  function loop() {
    requestAnimationFrame(loop);
    timer.update();
    renderer.info.reset();
    const rdt = Math.min(timer.getDelta(), 0.1);
    if (TEST && test.hold) {
      // world streaming continues while the test harness waits for the next shot
      terrain.update(eye); scatter.update(eye); rocks.update(camera, eye);
      ocean.updateDepthMap(pool, eye, origin);
      return;
    }
    // the world stands still in photo mode, on the map, in the controls overlay and in the settings
    const paused = state.overlay !== null || (state.started && !document.pointerLockElement);
    const dt = paused ? 0 : rdt;
    frame++;
    if (state.timeLapse && !paused) sky.params.timeOfDay = (sky.params.timeOfDay + dt * (24 / 300)) % 24;
    adaptResolution(rdt);
    if (state.mode === 'walk' && state.playing && player.locked && !state.overlay && player.enabled) player.update(dt);
    _lightCol.copy(sky.sunIlluminance).multiplyScalar(0.06).add(sky.ambientColor);
    aircraft.update(dt, { camWorld: eye, oceanTime: ocean.time, light: _lightCol });
    if (state.overlay === 'photo') photo.update(rdt, camGround);
    updateFov(rdt);
    placeCamera(rdt);

    terrain.update(eye);
    scatter.update(eye);
    rocks.update(camera, eye);
    palms.update(camera, eye, sky.time);
    trees.update(camera, eye, sky.time);
    life.update(dt, eye, sky.time);
    vegetation.update(camera, eye, sky.time, dt);
    ocean.updateDepthMap(pool, eye, origin);
    sky.update(dt, camera, frame);
    ocean.update(dt, camera);
    structures.update(dt, sky.time, sky.sunDir.y, eye);
    spray.update(dt, origin, 0);
    spray.setFrame(camera, pipeline, sky.ambientColor);
    ocean.setWake(aircraft.wake, aircraft.time);
    sun.position.copy(sky.lightDir);
    sun.color.copy(sky.sunIlluminance);
    sun.intensity = 1;
    pipeline.night = sky.nightFactor;
    scene.environment = sky.environment;

    if (debugPano) {
      if (!panoPass) {
        panoPass = new FullscreenPass(makePassMaterial(`
          uniform samplerCube uCube; varying vec2 vUv;
          void main(){ float lon = (vUv.x - 0.5) * 6.2831853; float lat = (vUv.y - 0.5) * 3.14159265;
            vec3 d = vec3(sin(lon) * cos(lat), sin(lat), -cos(lon) * cos(lat));
            vec3 c = texture(uCube, d).rgb * 0.35; c = c / (1.0 + c);
            gl_FragColor = vec4(pow(c, vec3(1.0/2.2)), 1.0); }`, { uCube: { value: null } }));
      }
      panoPass.material.uniforms.uCube.value = sky.skyTexture;
      panoPass.render(renderer, null);
    } else {
      pipeline.render(scene, camera, ocean.scene, rdt, sky.time, sky.sunDir, sky, fxScene);
    }
    if (photo.captureRequested) photo.captureNow();

    // ambience, HUD, discoveries
    const s = world.sample(eye.x, eye.z, {});
    const coast = 1 - smoothstep(10, 220, Math.abs(s.c));
    ambience.update(dt, coast, eye.y, ocean.time);
    const fm = aircraft.fm;
    if (state.mode === 'plane') {
      ambience.setVehicle({ active: true, rpm: aircraft.engineOn ? aircraft.rpm : 0, airspeed: fm.t.tas, waterSpeed: fm.t.waterSpeed, inside: aircraft.camMode === 'cockpit' });
    }
    discT += rdt;
    if (discT > 0.5 && state.started) {
      discT = 0;
      for (const L of LANDMARKS) {
        if (discovered.has(L.id)) continue;
        const d = Math.hypot(L.x - eye.x, L.z - eye.z);
        if (d < L.radius && eye.y - Math.max(0, world.height(L.x, L.z)) < 900) discover(L);
      }
      if (state.waypoint) {
        const d = Math.hypot(state.waypoint.x - eye.x, state.waypoint.z - eye.z);
        if (d < (state.mode === 'plane' ? 350 : 60)) {
          ui.toast({ small: true, title: `Arrived${state.waypoint.name ? ` · ${state.waypoint.name}` : ''}`, duration: 2600 });
          ambience.click();
          state.waypoint = null;
        }
      }
    }
    if (state.overlay === 'map') mapView.draw(performance.now() / 1000);
    if (state.playing && !state.overlay) {
      const plane = state.mode === 'plane';
      ui.hudUpdate({
        fps: 1 / Math.max(rdt, 1e-4), time: sky.params.timeOfDay,
        mode: plane ? (fm.t.onWater ? 'Seaplane · on the water' : `Seaplane · ${aircraft.camMode === 'cockpit' ? 'cockpit' : 'flying'}`) : player.fly ? 'Free camera' : player.mode === 'swim' ? 'Swimming' : player.crouch ? 'Crouching' : 'Walking',
        place: placeName(), x: eye.x, z: eye.z, discovered: discovered.size, total: LANDMARKS.length,
      });
      // compass markers: waypoint, the seaplane, nearby discovered places
      const markers = [];
      const brg = (x, z) => Math.atan2(x - eye.x, -(z - eye.z));
      if (state.waypoint) markers.push({ bearing: brg(state.waypoint.x, state.waypoint.z), label: fmtDist(Math.hypot(state.waypoint.x - eye.x, state.waypoint.z - eye.z)), color: '#f2c27b' });
      if (!plane && !aircraft.hidden) {
        const d = Math.hypot(fm.pos.x - eye.x, fm.pos.z - eye.z);
        if (d > 25) markers.push({ bearing: brg(fm.pos.x, fm.pos.z), label: `✈ ${fmtDist(d)}`, color: '#ffffff' });
      }
      for (const L of LANDMARKS) {
        if (!discovered.has(L.id)) continue;
        const d = Math.hypot(L.x - eye.x, L.z - eye.z);
        if (d > L.radius && d < 7000) markers.push({ bearing: brg(L.x, L.z), label: '', color: 'rgba(242,194,123,0.45)' });
      }
      if (!ui.hidden) ui.drawCompass(camHeading(), markers);
      // prompts and hints
      if (!plane && nearPlane() && !player.fly) ui.prompt('E', 'Board the seaplane');
      else if (plane && fm.canExit) ui.prompt('E', 'Step out');
      else ui.prompt(null);
      ui.hints(plane
        ? '<span><kbd>W</kbd><kbd>S</kbd>throttle</span><span><kbd>F</kbd>flaps</span><span><kbd>C</kbd>camera</span><span><kbd>M</kbd>map</span><span><kbd>?</kbd>controls</span>'
        : '<span><kbd>G</kbd>fly</span><span><kbd>M</kbd>map</span><span><kbd>P</kbd>photo</span><span><kbd>?</kbd>controls</span>');
      flightHUD.show(plane && !ui.hidden);
      if (plane) flightHUD.draw({ camera, aircraft, origin, waypoint: state.waypoint, dt: rdt, warnings: flightWarnings(rdt) });
    }
    if (maxFrames && frame >= maxFrames) {
      window.__done = true;
      const hb = new Uint16Array(4);
      renderer.readRenderTargetPixels(pipeline.expRT[pipeline.expIndex], 0, 0, 1, 1, hb);
      window.__exposure = THREE.DataUtils.fromHalfFloat(hb[0]);
      window.__stats = { exposure: window.__exposure, rocks: rocks.count, palms: palms.count, trees: trees.count, chunks: terrain.selected.length, calls: renderer.info.render.calls, tris: renderer.info.render.triangles };
      if (TEST) test.hold = true;
    }
  }
  if (TEST) {
    $('intro').classList.add('hidden');
    window.__app = {
      player, terrain, rocks, palms, trees, sky, world, eye, pipeline, aircraft, structures, spray, ocean, camera, state,
      // move the view (cam: [x, y, z, yawDeg, pitchDeg]); options: t (time of day), cov (clouds)
      view(o = {}) {
        if (o.cam) camOverride = { x: o.cam[0], y: o.cam[1], z: o.cam[2], yaw: (o.cam[3] || 0) * Math.PI / 180, pitch: (o.cam[4] || 0) * Math.PI / 180 };
        if (o.t !== undefined) sky.params.timeOfDay = o.t;
        if (o.cov !== undefined) sky.params.coverage = o.cov;
        if (o.plane) {
          // { x, y, z, yaw, speed, cam: 'chase'|'cockpit'|'orbit', water: bool, throttle }
          camOverride = null;
          const p = o.plane;
          if (p.water) aircraft.placeOnWater(p.x, p.z, p.yaw); else aircraft.placeInAir(p.x, p.y, p.z, p.yaw, p.speed || 50);
          aircraft.moored = false;
          boardPlane();
          aircraft.camMode = p.cam || 'chase';
          aircraft.camReady = false;
          if (p.throttle !== undefined) aircraft.throttle = p.throttle;
          if (p.aimPitch !== undefined) aircraft.aimPitch = p.aimPitch;
          if (p.aimYaw !== undefined) aircraft.aimYaw = p.aimYaw;
        } else if (o.walk) {
          camOverride = null;
          if (state.mode === 'plane') exitPlane();
          player.teleport(o.walk[0], o.walk[1], (o.walk[2] || 0) * Math.PI / 180);
          player.pitch = (o.walk[3] || 0) * Math.PI / 180;
        }
        state.playing = true;
        placeCamera(0.016);
        sky.renderFull(camera);
        pipeline.firstFrame = true;
      },
      settled() { return terrain.settled && scatter.settled; },
      ui, mapView,
      showHud() { ui.showPlaying(); state.started = true; },
      openMap() { state.started = true; openMap(); },
      enterPhoto() { state.started = true; enterPhoto(); },
      openHelp() { state.started = true; openHelp(); },
      run(n) { window.__done = false; maxFrames = frame + n; test.hold = false; },
    };
  }
  loop();
}

function nextFrame() { return new Promise((r) => requestAnimationFrame(() => r())); }

main().catch((e) => {
  console.error(e);
  const el = document.getElementById('error');
  el.textContent = 'Failed to start: ' + (e && e.message ? e.message : e);
  el.classList.remove('hidden');
});
