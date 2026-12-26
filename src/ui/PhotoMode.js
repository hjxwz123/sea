// Photo mode: time stops, the camera is free (within a radius around where photo mode started),
// with focal length, roll, physically based depth of field, exposure, filters, time of day and a
// PNG capture of the rendered frame.
import * as THREE from 'three';
import { formatTime } from './UI.js';

const $ = (id) => document.getElementById(id);
const FILTERS = {
  natural: { sat: 1.2, con: 1.42, tint: [1, 1, 1], mono: 0, fade: 0 },
  vivid: { sat: 1.45, con: 1.55, tint: [1, 1, 1.01], mono: 0, fade: 0 },
  warm: { sat: 1.25, con: 1.42, tint: [1.08, 1.0, 0.85], mono: 0, fade: 0 },
  cool: { sat: 1.08, con: 1.4, tint: [0.9, 0.98, 1.1], mono: 0, fade: 0 },
  film: { sat: 0.92, con: 1.22, tint: [1.04, 1.0, 0.93], mono: 0, fade: 0.09 },
  mono: { sat: 1.0, con: 1.62, tint: [1, 1, 1], mono: 1, fade: 0 },
};

const fovFromFocal = (f) => (2 * Math.atan(12 / f) * 180) / Math.PI; // full frame, vertical
const focalFromFov = (fov) => 12 / Math.tan((fov * Math.PI) / 360);

export class PhotoMode {
  constructor({ canvas, camera, pipeline, sky, renderer, onExit }) {
    this.canvas = canvas;
    this.camera = camera;
    this.pipeline = pipeline;
    this.sky = sky;
    this.renderer = renderer;
    this.onExit = onExit;
    this.active = false;
    this.pos = new THREE.Vector3();
    this.anchor = new THREE.Vector3();
    this.yaw = 0; this.pitch = 0; this.roll = 0;
    this.keys = new Set();
    this.captureRequested = false;
    this.panelHidden = false;
    this._bind();
  }

  _bind() {
    let drag = null;
    this.canvas.addEventListener('pointerdown', (e) => {
      if (!this.active) return;
      drag = { x: e.clientX, y: e.clientY };
      this.canvas.setPointerCapture(e.pointerId);
    });
    this.canvas.addEventListener('pointermove', (e) => {
      if (!this.active || !drag) return;
      const k = 0.0032 * (this.camera.fov / 60);
      this.yaw -= (e.clientX - drag.x) * k;
      this.pitch = THREE.MathUtils.clamp(this.pitch - (e.clientY - drag.y) * k, -1.5, 1.5);
      drag.x = e.clientX; drag.y = e.clientY;
    });
    this.canvas.addEventListener('pointerup', () => { drag = null; });
    this.canvas.addEventListener('wheel', (e) => {
      if (!this.active) return;
      e.preventDefault();
      const f = THREE.MathUtils.clamp(focalFromFov(this.camera.fov) * (e.deltaY < 0 ? 1.08 : 1 / 1.08), 12, 200);
      this._setFocal(f);
      this._refresh();
    }, { passive: false });
    document.addEventListener('keydown', (e) => {
      if (!this.active) return;
      if (e.target && (e.target.tagName === 'INPUT' || e.target.tagName === 'SELECT')) return;
      this.keys.add(e.code);
      if (e.code === 'KeyH') this._togglePanel();
    });
    document.addEventListener('keyup', (e) => this.keys.delete(e.code));
    window.addEventListener('blur', () => this.keys.clear());

    const range = (id, fn) => $(id).addEventListener('input', (e) => { fn(parseFloat(e.target.value)); this._refresh(); });
    range('p-focal', (v) => this._setFocal(v));
    range('p-roll', (v) => { this.roll = (v * Math.PI) / 180; });
    range('p-focus', (v) => { this.pipeline.dof.focus = v < 0.02 ? -1 : 0.5 * Math.pow(2, v * 10); });
    range('p-aperture', (v) => { this.pipeline.dof.fStop = 1.4 * Math.pow(2, v * 4); });
    range('p-exposure', (v) => { this.pipeline.grade.exposureBias = v; });
    range('p-vignette', (v) => { this.pipeline.grade.vignette = v; });
    range('p-time', (v) => { this.sky.params.timeOfDay = v; });
    range('p-clouds', (v) => { this.sky.params.coverage = v; });
    $('p-dof').addEventListener('change', (e) => { this.pipeline.dof.enabled = e.target.checked; this._refresh(); });
    $('p-filter').addEventListener('change', (e) => { this._applyFilter(e.target.value); });
    $('photo-capture').addEventListener('click', () => { this.captureRequested = true; });
    $('photo-exit').addEventListener('click', () => this.onExit());
    $('photo-hide').addEventListener('click', () => this._togglePanel());
  }

  _togglePanel() {
    this.panelHidden = !this.panelHidden;
    $('photo-panel').classList.toggle('hidden-panel', this.panelHidden);
  }

  _setFocal(f) {
    this.camera.fov = fovFromFocal(f);
    this.camera.updateProjectionMatrix();
  }

  _applyFilter(name) {
    const f = FILTERS[name] || FILTERS.natural;
    const g = this.pipeline.grade;
    g.saturation = f.sat;
    g.contrast = f.con;
    this.pipeline.filter.tint.setRGB(f.tint[0], f.tint[1], f.tint[2]);
    this.pipeline.filter.mono = f.mono;
    this.pipeline.filter.fade = f.fade;
  }

  _refresh() {
    const focal = focalFromFov(this.camera.fov);
    $('p-focal').value = focal;
    $('pv-focal').textContent = `${Math.round(focal)} mm`;
    $('p-roll').value = (this.roll * 180) / Math.PI;
    $('pv-roll').textContent = `${((this.roll * 180) / Math.PI).toFixed(1)}°`;
    const d = this.pipeline.dof;
    $('p-dof').checked = d.enabled;
    $('p-focus').value = d.focus <= 0 ? 0 : Math.log2(d.focus / 0.5) / 10;
    $('pv-focus').textContent = d.focus <= 0 ? 'Auto' : d.focus < 10 ? `${d.focus.toFixed(1)} m` : `${Math.round(d.focus)} m`;
    $('p-aperture').value = Math.log2(d.fStop / 1.4) / 4;
    $('pv-aperture').textContent = `f/${d.fStop < 10 ? d.fStop.toFixed(1) : Math.round(d.fStop)}`;
    $('p-exposure').value = this.pipeline.grade.exposureBias;
    $('pv-exposure').textContent = `${this.pipeline.grade.exposureBias > 0 ? '+' : ''}${this.pipeline.grade.exposureBias.toFixed(1)} EV`;
    $('p-vignette').value = this.pipeline.grade.vignette;
    $('pv-vignette').textContent = this.pipeline.grade.vignette.toFixed(2);
    $('p-time').value = this.sky.params.timeOfDay;
    $('pv-time').textContent = formatTime(this.sky.params.timeOfDay);
    $('p-clouds').value = this.sky.params.coverage;
    $('pv-clouds').textContent = `${Math.round(this.sky.params.coverage * 100)}%`;
  }

  enter(camPos, camQuat) {
    this.active = true;
    this.pos.copy(camPos);
    this.anchor.copy(camPos);
    const e = new THREE.Euler().setFromQuaternion(camQuat, 'YXZ');
    this.yaw = e.y; this.pitch = e.x; this.roll = 0;
    const g = this.pipeline.grade;
    this.saved = {
      fov: this.camera.fov, exposureBias: g.exposureBias, vignette: g.vignette, saturation: g.saturation, contrast: g.contrast,
      tint: this.pipeline.filter.tint.clone(), mono: this.pipeline.filter.mono, fade: this.pipeline.filter.fade,
    };
    this.pipeline.dof.enabled = false;
    this.pipeline.dof.focus = -1;
    this.pipeline.dof.fStop = 2.8;
    $('p-filter').value = 'natural';
    this.panelHidden = false;
    $('photo-panel').classList.remove('hidden-panel');
    $('photo').classList.remove('hidden');
    this._refresh();
  }

  exit() {
    this.active = false;
    this.keys.clear();
    $('photo').classList.add('hidden');
    const s = this.saved;
    if (s) {
      this.camera.fov = s.fov;
      this.camera.updateProjectionMatrix();
      const g = this.pipeline.grade;
      g.exposureBias = s.exposureBias; g.vignette = s.vignette; g.saturation = s.saturation; g.contrast = s.contrast;
      this.pipeline.filter.tint.copy(s.tint); this.pipeline.filter.mono = s.mono; this.pipeline.filter.fade = s.fade;
    }
    this.pipeline.dof.enabled = false;
  }

  // free camera, limited to 80 m around where photo mode started (keeps the world streamed in)
  update(dt, groundAt) {
    const k = this.keys;
    const f = (k.has('KeyW') ? 1 : 0) - (k.has('KeyS') ? 1 : 0);
    const s = (k.has('KeyD') ? 1 : 0) - (k.has('KeyA') ? 1 : 0);
    const u = (k.has('Space') || k.has('KeyE') ? 1 : 0) - (k.has('KeyC') || k.has('KeyQ') ? 1 : 0);
    const speed = (k.has('ShiftLeft') || k.has('ShiftRight') ? 12 : 3.5) * dt;
    const sy = Math.sin(this.yaw), cy = Math.cos(this.yaw), cp = Math.cos(this.pitch), sp = Math.sin(this.pitch);
    this.pos.x += (-sy * cp * f + cy * s) * speed;
    this.pos.z += (-cy * cp * f - sy * s) * speed;
    this.pos.y += (sp * f + u) * speed;
    const d = this.pos.clone().sub(this.anchor);
    if (d.length() > 80) this.pos.copy(this.anchor).addScaledVector(d.normalize(), 80);
    const g = groundAt(this.pos.x, this.pos.z);
    if (this.pos.y < g + 0.25) this.pos.y = g + 0.25;
  }

  pose(outPos, outQuat) {
    outPos.copy(this.pos);
    outQuat.setFromEuler(new THREE.Euler(this.pitch, this.yaw, this.roll, 'YXZ'));
  }

  // call right after the frame was rendered (the drawing buffer is still valid in the same task)
  captureNow() {
    this.captureRequested = false;
    const canvas = this.renderer.domElement;
    const flash = $('photo-flash');
    canvas.toBlob((blob) => {
      if (!blob) return;
      const a = document.createElement('a');
      const t = new Date();
      const pad = (n) => String(n).padStart(2, '0');
      a.download = `hainan-coast-${t.getFullYear()}${pad(t.getMonth() + 1)}${pad(t.getDate())}-${pad(t.getHours())}${pad(t.getMinutes())}${pad(t.getSeconds())}.png`;
      a.href = URL.createObjectURL(blob);
      document.body.appendChild(a);
      a.click();
      setTimeout(() => { URL.revokeObjectURL(a.href); a.remove(); }, 2000);
    }, 'image/png');
    flash.classList.remove('on');
    void flash.offsetWidth;
    flash.classList.add('on');
  }
}
