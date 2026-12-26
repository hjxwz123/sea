// Full screen world map: shaded topography rendered by the workers (progressively, in strips), the
// player and the seaplane, discovered places, a waypoint and fast travel.
import { LANDMARKS } from '../world/sites.js';
import { fmtDist } from './FlightHUD.js';

const $ = (id) => document.getElementById(id);

export class MapView {
  constructor({ pool, world, getState, onWaypoint, onTravel, onClose, isDiscovered }) {
    this.pool = pool;
    this.world = world;
    this.getState = getState;       // () => { x, z, heading, plane: { x, z, heading, piloted }, waypoint }
    this.onWaypoint = onWaypoint;   // (wp | null) => void
    this.onTravel = onTravel;       // (x, z) => void
    this.onClose = onClose;
    this.isDiscovered = isDiscovered;
    this.el = $('map');
    this.canvas = $('mapcanvas');
    this.ctx = this.canvas.getContext('2d');
    this.open = false;
    this.cx = 0; this.cz = 0;
    this.mpp = 12;                  // metres per CSS pixel
    this.img = null;                // { canvas, x0, z0, mpp }
    this.pending = null;
    this.gen = 0;
    this.hover = null;
    this._bind();
  }

  _bind() {
    const c = this.canvas;
    let drag = null;
    c.addEventListener('pointerdown', (e) => {
      drag = { x: e.clientX, y: e.clientY, cx: this.cx, cz: this.cz, moved: false };
      c.setPointerCapture(e.pointerId);
    });
    c.addEventListener('pointermove', (e) => {
      const r = c.getBoundingClientRect();
      this.hover = { x: e.clientX - r.left, y: e.clientY - r.top };
      if (drag) {
        const dx = e.clientX - drag.x, dy = e.clientY - drag.y;
        if (Math.abs(dx) + Math.abs(dy) > 4) drag.moved = true;
        if (drag.moved) {
          c.classList.add('dragging');
          this.cx = drag.cx - dx * this.mpp;
          this.cz = drag.cz - dy * this.mpp;
          this._schedule();
        }
      }
      this._cursorInfo();
    });
    c.addEventListener('pointerup', (e) => {
      c.classList.remove('dragging');
      if (drag && !drag.moved) {
        const r = c.getBoundingClientRect();
        const [x, z] = this._toWorld(e.clientX - r.left, e.clientY - r.top);
        // clicking near a place selects it
        let best = null, bd = 18 * this.mpp;
        for (const L of LANDMARKS) {
          if (!this.isDiscovered(L.id)) continue;
          const d = Math.hypot(L.x - x, L.z - z);
          if (d < bd) { bd = d; best = L; }
        }
        if (best) this.onWaypoint({ x: best.x, z: best.z, name: best.name });
        else this.onWaypoint({ x, z, name: '' });
        this._side();
      }
      drag = null;
    });
    c.addEventListener('pointerleave', () => { this.hover = null; this._cursorInfo(); });
    c.addEventListener('wheel', (e) => {
      e.preventDefault();
      const r = c.getBoundingClientRect();
      this._zoomAt(e.deltaY < 0 ? 1 / 1.25 : 1.25, e.clientX - r.left, e.clientY - r.top);
    }, { passive: false });
    $('map-zin').addEventListener('click', () => this._zoomAt(1 / 1.6));
    $('map-zout').addEventListener('click', () => this._zoomAt(1.6));
    $('map-me').addEventListener('click', () => { const s = this.getState(); this.cx = s.x; this.cz = s.z; this._schedule(); });
    $('map-close').addEventListener('click', () => this.onClose());
    $('map-clear').addEventListener('click', () => { this.onWaypoint(null); this._side(); });
    $('map-travel').addEventListener('click', () => {
      const wp = this.getState().waypoint;
      if (wp) this.onTravel(wp.x, wp.z);
    });
    window.addEventListener('resize', () => { if (this.open) { this._size(); this._schedule(); } });
  }

  _zoomAt(f, sx, sy) {
    const r = this.canvas.getBoundingClientRect();
    if (sx === undefined) { sx = r.width / 2; sy = r.height / 2; }
    const [wx, wz] = this._toWorld(sx, sy);
    const mpp = Math.min(220, Math.max(0.6, this.mpp * f));
    // keep the point under the cursor fixed
    this.cx = wx - (sx - r.width / 2) * mpp;
    this.cz = wz - (sy - r.height / 2) * mpp;
    this.mpp = mpp;
    this._schedule();
  }

  _toWorld(sx, sy) {
    const r = this.canvas.getBoundingClientRect();
    return [this.cx + (sx - r.width / 2) * this.mpp, this.cz + (sy - r.height / 2) * this.mpp];
  }

  _toScreen(x, z) {
    const r = this._rect;
    return [r.width / 2 + (x - this.cx) / this.mpp, r.height / 2 + (z - this.cz) / this.mpp];
  }

  _size() {
    const r = this.canvas.getBoundingClientRect();
    this._rect = r;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    this.dpr = dpr;
    this.canvas.width = Math.max(2, Math.round(r.width * dpr));
    this.canvas.height = Math.max(2, Math.round(r.height * dpr));
  }

  show() {
    this.open = true;
    this.el.classList.remove('hidden');
    const s = this.getState();
    this.cx = s.x; this.cz = s.z;
    if (!this._shownOnce) { this.mpp = 9; this._shownOnce = true; }
    requestAnimationFrame(() => { this._size(); this._schedule(true); this._side(); });
  }

  hide() {
    this.open = false;
    this.el.classList.add('hidden');
  }

  _schedule(now = false) {
    clearTimeout(this._timer);
    this._timer = setTimeout(() => this._render(), now ? 0 : 140);
  }

  // request a new map image for the current view (preview first, then full resolution)
  _render() {
    if (!this.open) return;
    const r = this._rect || this.canvas.getBoundingClientRect();
    const gen = ++this.gen;
    const margin = 1.15;
    const viewW = r.width * this.mpp * margin, viewH = r.height * this.mpp * margin;
    const x0 = this.cx - viewW / 2, z0 = this.cz - viewH / 2;
    const contour = this.mpp > 25 ? 100 : this.mpp > 6 ? 50 : 10;
    const passes = [Math.max(64, Math.round(r.width / 6)), Math.min(900, Math.round(r.width * 0.85))];
    const run = (pi) => {
      if (pi >= passes.length || gen !== this.gen) return;
      const W = passes[pi];
      const mpp = viewW / W;
      const H = Math.max(2, Math.round(viewH / mpp));
      const cv = document.createElement('canvas');
      cv.width = W; cv.height = H;
      const cctx = cv.getContext('2d');
      const strips = pi === 0 ? 1 : 6;
      const rows = Math.ceil(H / strips);
      let done = 0;
      for (let k = 0; k < strips; k++) {
        const r0 = k * rows, r1 = Math.min(H, r0 + rows);
        if (r0 >= r1) { done++; continue; }
        const job = this.pool.run({ kind: 'map', x0, z0, mpp, W, r0, r1, contour }, () => -1e12 + k);
        job.promise.then((res) => {
          if (gen !== this.gen) return;
          const data = new ImageData(new Uint8ClampedArray(res.data.buffer), W, res.r1 - res.r0);
          cctx.putImageData(data, 0, res.r0);
          done++;
          // show the full resolution image as soon as it is complete
          if (done === strips) {
            this.img = { canvas: cv, x0, z0, mpp, W, H };
            run(pi + 1);
          }
        }).catch(() => {});
      }
    };
    run(0);
  }

  _cursorInfo() {
    const el = $('map-cursor');
    if (!this.hover) { el.textContent = '—'; return; }
    const [x, z] = this._toWorld(this.hover.x, this.hover.y);
    const h = this.world.height(x, z);
    const s = this.getState();
    const d = Math.hypot(x - s.x, z - s.z);
    el.textContent = `${h >= 0 ? `${Math.round(h)} m above sea` : `${Math.round(-h)} m deep`} · ${fmtDist(d)} away`;
  }

  // places list + waypoint panel
  _side() {
    const s = this.getState();
    const list = $('map-list');
    list.innerHTML = '';
    let found = 0;
    for (const L of LANDMARKS) {
      const disc = this.isDiscovered(L.id);
      if (disc) found++;
      const li = document.createElement('li');
      li.className = disc ? '' : 'undiscovered';
      const d = Math.hypot(L.x - s.x, L.z - s.z);
      const brg = (Math.atan2(L.x - s.x, -(L.z - s.z)) * 180 / Math.PI + 360) % 360;
      const dir = ['N', 'NE', 'E', 'SE', 'S', 'SW', 'W', 'NW'][Math.round(brg / 45) % 8];
      li.innerHTML = `<span class="ico">${disc ? glyph(L.kind) : '?'}</span><div><div class="nm">${disc ? L.name : 'Undiscovered place'}</div><div class="ds">${fmtDist(d)} ${dir}${disc ? ` · ${L.blurb}` : ''}</div></div>`;
      li.addEventListener('click', () => {
        this.cx = L.x; this.cz = L.z;
        this._schedule();
        this.onWaypoint({ x: L.x, z: L.z, name: disc ? L.name : 'Undiscovered place' });
        this._side();
      });
      list.appendChild(li);
    }
    $('map-count').textContent = `${found} of ${LANDMARKS.length} places discovered`;
    const wp = s.waypoint;
    const box = $('map-wp');
    if (wp) {
      box.classList.remove('hidden');
      const h = this.world.height(wp.x, wp.z);
      $('map-wp-title').textContent = wp.name || 'Waypoint';
      $('map-wp-sub').textContent = `${fmtDist(Math.hypot(wp.x - s.x, wp.z - s.z))} away · ${h > 0.3 ? 'travel on foot' : 'travel by seaplane'}`;
    } else box.classList.add('hidden');
  }

  // per frame while open
  draw(time) {
    if (!this.open) return;
    if (!this._rect) this._size();
    const ctx = this.ctx, r = this._rect, dpr = this.dpr;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.fillStyle = '#0c2238';
    ctx.fillRect(0, 0, r.width, r.height);
    const img = this.img;
    if (img) {
      const [sx, sy] = this._toScreen(img.x0, img.z0);
      const w = img.W * img.mpp / this.mpp, h = img.H * img.mpp / this.mpp;
      ctx.imageSmoothingEnabled = true;
      ctx.imageSmoothingQuality = 'high';
      ctx.drawImage(img.canvas, sx, sy, w, h);
    }
    const s = this.getState();
    // waypoint + line from the player
    if (s.waypoint) {
      const [wx, wy] = this._toScreen(s.waypoint.x, s.waypoint.z);
      const [px, py] = this._toScreen(s.x, s.z);
      ctx.setLineDash([6, 6]);
      ctx.strokeStyle = 'rgba(242,194,123,0.85)'; ctx.lineWidth = 2;
      ctx.beginPath(); ctx.moveTo(px, py); ctx.lineTo(wx, wy); ctx.stroke();
      ctx.setLineDash([]);
      pin(ctx, wx, wy);
    }
    // places
    ctx.font = '600 12px Inter, sans-serif';
    ctx.textAlign = 'left';
    for (const L of LANDMARKS) {
      const [x, y] = this._toScreen(L.x, L.z);
      if (x < -40 || y < -40 || x > r.width + 40 || y > r.height + 40) continue;
      const disc = this.isDiscovered(L.id);
      ctx.beginPath(); ctx.arc(x, y, 11, 0, Math.PI * 2);
      ctx.fillStyle = disc ? '#f2c27b' : 'rgba(20,26,32,0.7)';
      ctx.fill();
      ctx.strokeStyle = disc ? 'rgba(20,16,10,0.6)' : 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = disc ? '#1b1309' : 'rgba(255,255,255,0.7)';
      ctx.textAlign = 'center';
      ctx.font = '700 11px Inter, sans-serif';
      ctx.fillText(disc ? glyph(L.kind) : '?', x, y + 4);
      if (disc) {
        ctx.textAlign = 'left';
        ctx.font = '600 13px Inter, sans-serif';
        ctx.lineWidth = 3; ctx.strokeStyle = 'rgba(0,0,0,0.55)';
        ctx.strokeText(L.name, x + 16, y + 4);
        ctx.fillStyle = '#f7f3ea';
        ctx.fillText(L.name, x + 16, y + 4);
      }
    }
    // the seaplane (when parked)
    if (s.plane && !s.plane.piloted) {
      const [x, y] = this._toScreen(s.plane.x, s.plane.z);
      planeIcon(ctx, x, y, s.plane.heading, '#ffffff');
    }
    // the player
    {
      const [x, y] = this._toScreen(s.x, s.z);
      const pulse = 0.5 + 0.5 * Math.sin(time * 3);
      ctx.beginPath(); ctx.arc(x, y, 14 + pulse * 6, 0, Math.PI * 2);
      ctx.fillStyle = `rgba(111,195,196,${0.18 * (1 - pulse * 0.6)})`; ctx.fill();
      if (s.plane && s.plane.piloted) planeIcon(ctx, x, y, s.heading, '#6fe3d8');
      else {
        ctx.save(); ctx.translate(x, y); ctx.rotate(s.heading);
        ctx.beginPath(); ctx.moveTo(0, -11); ctx.lineTo(7.5, 8); ctx.lineTo(0, 4); ctx.lineTo(-7.5, 8); ctx.closePath();
        ctx.fillStyle = '#6fe3d8'; ctx.fill();
        ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1.5; ctx.stroke();
        ctx.restore();
      }
    }
    // north arrow
    ctx.save(); ctx.translate(r.width - 70, 30);
    ctx.fillStyle = 'rgba(255,255,255,0.85)'; ctx.font = '700 12px Inter, sans-serif'; ctx.textAlign = 'center';
    ctx.fillText('N', 0, -2);
    ctx.beginPath(); ctx.moveTo(0, 2); ctx.lineTo(5, 14); ctx.lineTo(0, 11); ctx.lineTo(-5, 14); ctx.closePath(); ctx.fill();
    ctx.restore();
    // scale bar
    const target = 100 * this.mpp;
    const nice = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000];
    let len = nice[0];
    for (const n of nice) if (n <= target) len = n;
    $('map-scalebar').style.width = `${len / this.mpp}px`;
    $('map-scaletext').textContent = len >= 1000 ? `${len / 1000} km` : `${len} m`;
  }
}

function glyph(kind) {
  return { shore: '◆', jetty: '⚓', bay: '≈', lighthouse: '✦', island: '▲', ridge: '⌒', peak: '▲' }[kind] || '•';
}

function pin(ctx, x, y) {
  ctx.save();
  ctx.translate(x, y);
  ctx.beginPath();
  ctx.moveTo(0, 0);
  ctx.bezierCurveTo(-10, -12, -9, -24, 0, -24);
  ctx.bezierCurveTo(9, -24, 10, -12, 0, 0);
  ctx.fillStyle = '#f2c27b'; ctx.fill();
  ctx.strokeStyle = 'rgba(30,20,8,0.7)'; ctx.lineWidth = 1.5; ctx.stroke();
  ctx.beginPath(); ctx.arc(0, -16, 3.5, 0, Math.PI * 2); ctx.fillStyle = '#1b1309'; ctx.fill();
  ctx.restore();
}

function planeIcon(ctx, x, y, heading, color) {
  ctx.save();
  ctx.translate(x, y);
  ctx.rotate(heading);
  ctx.beginPath();
  // fuselage, wings, tail (pointing up = north at heading 0)
  ctx.moveTo(0, -11); ctx.lineTo(1.6, -6); ctx.lineTo(11, -3); ctx.lineTo(11, -0.5); ctx.lineTo(1.6, -1); ctx.lineTo(1.2, 6);
  ctx.lineTo(4.5, 8.5); ctx.lineTo(4.5, 10); ctx.lineTo(0, 9); ctx.lineTo(-4.5, 10); ctx.lineTo(-4.5, 8.5); ctx.lineTo(-1.2, 6);
  ctx.lineTo(-1.6, -1); ctx.lineTo(-11, -0.5); ctx.lineTo(-11, -3); ctx.lineTo(-1.6, -6); ctx.closePath();
  ctx.fillStyle = color; ctx.fill();
  ctx.strokeStyle = 'rgba(0,0,0,0.6)'; ctx.lineWidth = 1.2; ctx.stroke();
  ctx.restore();
}
