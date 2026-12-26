// DOM user interface: loader, intro card, HUD (place, compass, prompts, toasts, hints), the settings
// panel, the crash notice and the controls overlay.
const $ = (id) => document.getElementById(id);

export function formatTime(h) {
  const hh = Math.floor(((h % 24) + 24) % 24);
  const mm = Math.floor((h - Math.floor(h)) * 60);
  return `${String(hh).padStart(2, '0')}:${String(mm).padStart(2, '0')}`;
}

export const WEATHER = {
  golden: { time: 17.42, coverage: 0.6, haze: 0.95 },
  clear: { time: 8.3, coverage: 0.32, haze: 0.8 },
  noon: { time: 12.6, coverage: 0.45, haze: 1.1 },
  overcast: { time: 14.5, coverage: 0.9, haze: 1.8 },
  dusk: { time: 18.55, coverage: 0.5, haze: 1.2 },
  night: { time: 22.5, coverage: 0.35, haze: 0.9 },
};

export class UI {
  constructor() {
    this.loader = $('loader');
    this.bar = $('loadbar');
    this.status = $('loadstatus');
    this.intro = $('intro');
    this.hud = $('hud');
    this.settings = $('settings');
    this.hidden = false;
    this.fpsSmoothed = 60;
    this.handlers = {};
    this.compass = $('compass');
    this.cctx = this.compass.getContext('2d');
    this._promptText = '';
    this._hints = '';
  }

  progress(p, text) {
    this.bar.style.width = `${Math.round(Math.max(0, Math.min(1, p)) * 100)}%`;
    if (text) this.status.textContent = text;
  }

  ready(onStart, onStartFly) {
    this.loader.classList.add('fade');
    setTimeout(() => this.loader.classList.add('hidden'), 1000);
    this.intro.classList.remove('hidden');
    $('start').addEventListener('click', () => onStart());
    $('start-fly').addEventListener('click', () => onStartFly());
  }

  showPlaying() {
    this.intro.classList.add('hidden');
    this.settings.classList.add('hidden');
    $('paused').classList.add('hidden');
    if (!this.hidden) this.hud.classList.remove('hidden');
  }

  showSettings() {
    this.settings.classList.remove('hidden');
    this.hud.classList.add('hidden');
  }

  hideHud() { this.hud.classList.add('hidden'); }

  showPaused(onClick) {
    const el = $('paused');
    el.classList.remove('hidden');
    $('paused-resume').onclick = () => { el.classList.add('hidden'); onClick(); };
  }

  toggleHidden() {
    this.hidden = !this.hidden;
    this.hud.classList.toggle('hidden', this.hidden);
    return this.hidden;
  }

  bindSettings(state, on) {
    const bindRange = (id, valId, get, set, fmt) => {
      const el = $(id), val = $(valId);
      el.value = get();
      val.textContent = fmt(get());
      el.addEventListener('input', () => { set(parseFloat(el.value)); val.textContent = fmt(parseFloat(el.value)); });
      return () => { el.value = get(); val.textContent = fmt(get()); };
    };
    this.refreshers = [
      bindRange('set-time', 'val-time', () => state.sky.params.timeOfDay, (v) => { state.sky.params.timeOfDay = v; }, formatTime),
      bindRange('set-clouds', 'val-clouds', () => state.sky.params.coverage, (v) => { state.sky.params.coverage = v; }, (v) => `${Math.round(v * 100)}%`),
      bindRange('set-haze', 'val-haze', () => state.sky.params.mieScale, (v) => { state.sky.params.mieScale = v; }, (v) => v.toFixed(1)),
      bindRange('set-exposure', 'val-exposure', () => state.pipeline.grade.exposureBias, (v) => { state.pipeline.grade.exposureBias = v; }, (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)} EV`),
      bindRange('set-fov', 'val-fov', () => state.baseFov, (v) => { state.baseFov = v; }, (v) => `${Math.round(v)}°`),
      bindRange('set-sens', 'val-sens', () => state.sensitivity, (v) => { state.sensitivity = v; on.sensitivity(v); }, (v) => `${v.toFixed(2)}×`),
    ];
    const q = $('set-quality');
    q.value = state.presetName;
    q.addEventListener('change', () => on.quality(q.value));
    const wsel = $('set-weather');
    wsel.addEventListener('change', () => {
      const w = WEATHER[wsel.value];
      if (w) {
        state.sky.params.timeOfDay = w.time;
        state.sky.params.coverage = w.coverage;
        state.sky.params.mieScale = w.haze;
        this.refreshSettings();
      }
      wsel.value = '';
    });
    const tl = $('set-timelapse');
    tl.checked = state.timeLapse;
    tl.addEventListener('change', () => { state.timeLapse = tl.checked; });
    this._tl = tl;
    const snd = $('set-sound');
    snd.addEventListener('change', () => on.sound(snd.checked));
    $('resume').addEventListener('click', () => on.resume());
    $('btn-spawn').addEventListener('click', () => on.spawn());
    $('btn-jetty').addEventListener('click', () => on.jetty());
    $('btn-random').addEventListener('click', () => on.random());
    $('btn-help').addEventListener('click', () => on.help());
    this._state = state;
  }

  refreshSettings() {
    (this.refreshers || []).forEach((f) => f());
    if (this._tl) this._tl.checked = this._state.timeLapse;
  }

  hudUpdate({ fps, time, mode, place, x, z, discovered, total }) {
    this.fpsSmoothed += (fps - this.fpsSmoothed) * 0.08;
    if (!this._t || performance.now() - this._t > 250) {
      this._t = performance.now();
      $('hud-fps').textContent = `${Math.round(this.fpsSmoothed)} fps`;
      $('hud-time').textContent = formatTime(time);
      $('hud-mode').textContent = mode;
      $('hud-place').textContent = place;
      $('hud-coords').textContent = `${x.toFixed(0)} m, ${z.toFixed(0)} m`;
      $('hud-disc').textContent = total ? ` · ${discovered}/${total} places` : '';
    }
  }

  hints(html) {
    if (html === this._hints) return;
    this._hints = html;
    $('hud-hints').innerHTML = html;
  }

  prompt(key, text) {
    const el = $('prompt');
    if (!text) { if (this._promptText) { el.classList.add('hidden'); this._promptText = ''; } return; }
    if (text !== this._promptText) {
      this._promptText = text;
      $('prompt-key').textContent = key;
      $('prompt-text').textContent = text;
      el.classList.remove('hidden');
    }
  }

  zoomHint(text) {
    const el = $('zoomhint');
    if (!text) { el.classList.add('hidden'); return; }
    el.textContent = text;
    el.classList.remove('hidden');
  }

  toast({ kicker = '', title = '', body = '', small = false, duration = 4200 }) {
    const host = $('toasts');
    const el = document.createElement('div');
    el.className = 'toast' + (small ? ' small' : '');
    el.innerHTML = `${kicker ? `<div class="t-kicker">${kicker}</div>` : ''}<div class="t-title">${title}</div>${body ? `<div class="t-body">${body}</div>` : ''}`;
    host.appendChild(el);
    while (host.children.length > 3) host.firstChild.remove();
    setTimeout(() => { el.classList.add('out'); setTimeout(() => el.remove(), 650); }, duration);
  }

  crash(show, title, text) {
    const el = $('crash');
    if (!show) { el.classList.add('hidden'); return; }
    $('crash-title').textContent = title || 'Crashed';
    $('crash-text').textContent = text || '';
    el.classList.remove('hidden');
  }

  help(show) { $('help').classList.toggle('hidden', !show); }

  // compass tape: heading in radians (clockwise from north), markers: [{ bearing, label, color, dist }]
  drawCompass(heading, markers) {
    const c = this.compass;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    const w = c.clientWidth, h = c.clientHeight;
    if (!w) return;
    if (c.width !== Math.round(w * dpr)) { c.width = Math.round(w * dpr); c.height = Math.round(h * dpr); }
    const ctx = this.cctx;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const span = Math.PI * 0.75; // visible arc
    const pxPerRad = w / span;
    const hdg = heading;
    // fade at the ends
    const grad = ctx.createLinearGradient(0, 0, w, 0);
    grad.addColorStop(0, 'rgba(255,255,255,0)');
    grad.addColorStop(0.15, 'rgba(255,255,255,1)');
    grad.addColorStop(0.85, 'rgba(255,255,255,1)');
    grad.addColorStop(1, 'rgba(255,255,255,0)');
    ctx.save();
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 4;
    ctx.strokeStyle = 'rgba(248,246,240,0.55)';
    ctx.fillStyle = 'rgba(248,246,240,0.9)';
    ctx.textAlign = 'center';
    const names = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'];
    for (let d = 0; d < 360; d += 5) {
      const a = (d * Math.PI) / 180;
      let rel = a - hdg;
      rel = Math.atan2(Math.sin(rel), Math.cos(rel));
      if (Math.abs(rel) > span / 2) continue;
      const x = w / 2 + rel * pxPerRad;
      const fade = 1 - Math.pow(Math.abs(rel) / (span / 2), 3);
      ctx.globalAlpha = fade;
      const card = d % 45 === 0;
      ctx.lineWidth = card ? 1.6 : 1;
      ctx.beginPath(); ctx.moveTo(x, 6); ctx.lineTo(x, card ? 15 : d % 15 === 0 ? 12 : 9); ctx.stroke();
      if (card) {
        ctx.font = d % 90 === 0 ? '600 13px Inter, sans-serif' : '500 11px Inter, sans-serif';
        ctx.fillStyle = d === 0 ? '#f2c27b' : 'rgba(248,246,240,0.92)';
        ctx.fillText(names[d / 45], x, 30);
      } else if (d % 15 === 0) {
        ctx.font = '500 9px Inter, sans-serif';
        ctx.fillStyle = 'rgba(248,246,240,0.5)';
        ctx.fillText(String(d), x, 27);
      }
    }
    ctx.globalAlpha = 1;
    // markers
    for (const m of markers) {
      let rel = m.bearing - hdg;
      rel = Math.atan2(Math.sin(rel), Math.cos(rel));
      const clamped = Math.max(-span / 2 + 0.05, Math.min(span / 2 - 0.05, rel));
      const x = w / 2 + clamped * pxPerRad;
      ctx.fillStyle = m.color;
      ctx.globalAlpha = Math.abs(rel) > span / 2 ? 0.6 : 1;
      ctx.beginPath();
      ctx.moveTo(x, 40); ctx.lineTo(x - 5, 33); ctx.lineTo(x + 5, 33); ctx.closePath(); ctx.fill();
      if (m.label && Math.abs(rel) < span / 2) {
        ctx.font = '600 10px Inter, sans-serif';
        ctx.fillText(m.label, x, 52);
      }
    }
    ctx.globalAlpha = 1;
    // centre index
    ctx.strokeStyle = '#f2c27b';
    ctx.lineWidth = 2;
    ctx.beginPath(); ctx.moveTo(w / 2, 2); ctx.lineTo(w / 2, 17); ctx.stroke();
    ctx.restore();
    // edge fade mask
    ctx.globalCompositeOperation = 'destination-in';
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, w, h);
    ctx.globalCompositeOperation = 'source-over';
  }

  error(msg) {
    const el = $('error');
    el.textContent = msg;
    el.classList.remove('hidden');
  }
}
