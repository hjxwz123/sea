// Head-up display for the seaplane (2D canvas overlay): mouse-aim reticle, nose boresight, flight path
// marker, speed and altitude tapes, vertical speed, radio altitude, throttle / flaps / rpm, waypoint
// marker and warnings (stall, terrain, overspeed, cloud base).
import * as THREE from 'three';

const _v = new THREE.Vector3(), _d = new THREE.Vector3();

export class FlightHUD {
  constructor(canvas) {
    this.c = canvas;
    this.ctx = canvas.getContext('2d');
    this.dpr = 1;
    this.visible = false;
    this.resize();
    window.addEventListener('resize', () => this.resize());
    this.t = 0;
  }

  resize() {
    this.dpr = Math.min(2, window.devicePixelRatio || 1);
    this.w = window.innerWidth; this.h = window.innerHeight;
    this.c.width = Math.round(this.w * this.dpr);
    this.c.height = Math.round(this.h * this.dpr);
  }

  show(on) {
    if (on === this.visible) return;
    this.visible = on;
    this.c.classList.toggle('hidden', !on);
  }

  _proj(camera, x, y, z) {
    _v.set(x, y, z).project(camera);
    if (_v.z > 1 || _v.z < -1) {
      // behind the camera (or beyond the far plane): report direction only
      return null;
    }
    return { x: (_v.x * 0.5 + 0.5) * this.w, y: (-_v.y * 0.5 + 0.5) * this.h };
  }

  // in front of the camera?
  _front(camera, x, y, z) {
    _d.set(x, y, z).sub(camera.position);
    const f = camera.getWorldDirection(_v);
    return _d.dot(f) > 0;
  }

  draw({ camera, aircraft, origin, waypoint, dt, warnings }) {
    if (!this.visible) return;
    this.t += dt;
    const ctx = this.ctx, w = this.w, h = this.h;
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    ctx.clearRect(0, 0, w, h);
    const fm = aircraft.fm, t = fm.t;
    const ox = origin.x, oz = origin.z;
    const px = fm.pos.x - ox, py = fm.pos.y, pz = fm.pos.z - oz;
    const cockpit = aircraft.camMode === 'cockpit';
    ctx.lineCap = 'round';
    ctx.lineJoin = 'round';
    ctx.shadowColor = 'rgba(0,0,0,0.5)';
    ctx.shadowBlur = 4;
    const white = 'rgba(248,246,240,0.92)';
    const dim = 'rgba(248,246,240,0.55)';
    const amber = '#f2c27b';
    const red = '#ff5b4f';

    // --- aim reticle (where the pilot wants to go)
    const ad = aircraft.aimDir;
    if (this._front(camera, camera.position.x + ad.x * 1000, camera.position.y + ad.y * 1000, camera.position.z + ad.z * 1000)) {
      const a = this._proj(camera, camera.position.x + ad.x * 1500, camera.position.y + ad.y * 1500, camera.position.z + ad.z * 1500);
      if (a) {
        ctx.strokeStyle = amber; ctx.lineWidth = 1.8;
        ctx.beginPath(); ctx.arc(a.x, a.y, 13, 0, Math.PI * 2); ctx.stroke();
        for (const [dx, dy] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
          ctx.beginPath(); ctx.moveTo(a.x + dx * 17, a.y + dy * 17); ctx.lineTo(a.x + dx * 23, a.y + dy * 23); ctx.stroke();
        }
      }
    }
    // --- nose boresight
    _d.set(0, 0, -1).applyQuaternion(fm.quat);
    if (this._front(camera, px + _d.x * 1500, py + _d.y * 1500, pz + _d.z * 1500)) {
      const b = this._proj(camera, px + _d.x * 1500, py + _d.y * 1500, pz + _d.z * 1500);
      if (b) {
        ctx.strokeStyle = white; ctx.lineWidth = 1.6;
        ctx.beginPath(); ctx.moveTo(b.x - 9, b.y); ctx.lineTo(b.x + 9, b.y); ctx.moveTo(b.x, b.y - 9); ctx.lineTo(b.x, b.y + 9); ctx.stroke();
        ctx.beginPath(); ctx.arc(b.x, b.y, 4, 0, Math.PI * 2); ctx.stroke();
      }
    }
    // --- flight path marker (where the aircraft is actually going)
    const sp = fm.vel.length();
    if (sp > 12 && !t.onWater) {
      _d.copy(fm.vel).multiplyScalar(1 / sp);
      if (this._front(camera, px + _d.x * 1500, py + _d.y * 1500, pz + _d.z * 1500)) {
        const f = this._proj(camera, px + _d.x * 1500, py + _d.y * 1500, pz + _d.z * 1500);
        if (f) {
          ctx.strokeStyle = 'rgba(160,240,200,0.9)'; ctx.lineWidth = 1.6;
          ctx.beginPath(); ctx.arc(f.x, f.y, 6, 0, Math.PI * 2); ctx.stroke();
          ctx.beginPath(); ctx.moveTo(f.x - 16, f.y); ctx.lineTo(f.x - 6, f.y); ctx.moveTo(f.x + 6, f.y); ctx.lineTo(f.x + 16, f.y); ctx.moveTo(f.x, f.y - 6); ctx.lineTo(f.x, f.y - 12); ctx.stroke();
        }
      }
    }

    // --- tapes
    const cx = w / 2, cy = h * 0.52;
    const gap = Math.min(330, w * 0.26);
    const tapeH = Math.min(260, h * 0.34);
    const ias = t.ias * 3.6;
    this._tape(cx - gap, cy, tapeH, ias, 10, 50, 'left', `${Math.round(ias)}`, 'KM/H', white, dim, ias < 100 && !t.onWater ? amber : null);
    const alt = fm.pos.y;
    this._tape(cx + gap, cy, tapeH, alt, 10, 50, 'right', `${Math.round(alt)}`, 'M', white, dim, null);
    // vertical speed & radio altitude & g
    ctx.font = '600 12px Inter, sans-serif';
    ctx.fillStyle = white;
    ctx.textAlign = 'left';
    const vs = t.vs;
    ctx.fillText(`${vs >= 0 ? '▲' : '▼'} ${Math.abs(vs).toFixed(1)} m/s`, cx + gap + 14, cy + tapeH / 2 + 22);
    if (t.agl < 300) {
      ctx.fillStyle = t.agl < 30 ? amber : dim;
      ctx.fillText(`RA ${Math.max(0, t.agl).toFixed(0)} m`, cx + gap + 14, cy + tapeH / 2 + 40);
    }
    ctx.textAlign = 'right';
    ctx.fillStyle = dim;
    ctx.fillText(`G ${t.gload.toFixed(1)}`, cx - gap - 14, cy + tapeH / 2 + 22);
    ctx.fillText(`AOA ${(t.alpha * 57.3).toFixed(0)}°`, cx - gap - 14, cy + tapeH / 2 + 40);

    // --- bottom: throttle, flaps, rpm
    const by = h - 62;
    const bw = 180;
    ctx.textAlign = 'center';
    ctx.fillStyle = dim;
    ctx.font = '600 11px Inter, sans-serif';
    ctx.fillText('THROTTLE', cx, by - 10);
    ctx.strokeStyle = 'rgba(255,255,255,0.35)'; ctx.lineWidth = 1;
    ctx.strokeRect(cx - bw / 2, by, bw, 8);
    ctx.fillStyle = aircraft.engineOn ? white : dim;
    ctx.shadowBlur = 0;
    ctx.fillRect(cx - bw / 2 + 1, by + 1, (bw - 2) * aircraft.throttle, 6);
    ctx.shadowBlur = 4;
    ctx.font = '600 12px Inter, sans-serif';
    ctx.fillStyle = white;
    ctx.textAlign = 'left';
    ctx.fillText(`${Math.round(aircraft.throttle * 100)}%`, cx + bw / 2 + 10, by + 8);
    ctx.textAlign = 'right';
    ctx.fillText(`${Math.round(600 + aircraft.rpm * 1800)} RPM`, cx - bw / 2 - 10, by + 8);
    ctx.textAlign = 'center';
    ctx.fillStyle = dim;
    const flapNames = ['FLAPS UP', 'FLAPS TAKE-OFF', 'FLAPS LANDING'];
    ctx.fillText(`${flapNames[aircraft.flapStep]}${aircraft.landingLight ? '  ·  LIGHT ON' : ''}${cockpit ? '' : ''}`, cx, by + 28);

    // --- waypoint
    if (waypoint) {
      const wy = Math.max(waypoint.y ?? 0, 0) + 2;
      const wx = waypoint.x - ox, wz = waypoint.z - oz;
      const dist = Math.hypot(waypoint.x - fm.pos.x, waypoint.z - fm.pos.z);
      let p = this._front(camera, wx, wy, wz) ? this._proj(camera, wx, wy, wz) : null;
      ctx.strokeStyle = amber; ctx.fillStyle = amber; ctx.lineWidth = 1.8;
      if (p && p.x > 20 && p.x < w - 20 && p.y > 20 && p.y < h - 20) {
        ctx.beginPath(); ctx.moveTo(p.x, p.y - 9); ctx.lineTo(p.x + 7, p.y); ctx.lineTo(p.x, p.y + 9); ctx.lineTo(p.x - 7, p.y); ctx.closePath(); ctx.stroke();
        ctx.font = '600 11px Inter, sans-serif'; ctx.textAlign = 'center';
        ctx.fillText(`${waypoint.name || 'WAYPOINT'}  ${fmtDist(dist)}`, p.x, p.y - 16);
      } else {
        // off screen: arrow on the edge pointing toward it
        _d.set(wx, wy, wz).sub(camera.position);
        const right = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 0);
        const up = new THREE.Vector3().setFromMatrixColumn(camera.matrixWorld, 1);
        const ang = Math.atan2(_d.dot(up), _d.dot(right));
        const r = Math.min(w, h) * 0.36;
        const ex = cx + Math.cos(ang) * r, ey = cy - Math.sin(ang) * r;
        ctx.save(); ctx.translate(ex, ey); ctx.rotate(-ang);
        ctx.beginPath(); ctx.moveTo(10, 0); ctx.lineTo(-6, -7); ctx.lineTo(-3, 0); ctx.lineTo(-6, 7); ctx.closePath(); ctx.fill();
        ctx.restore();
        ctx.font = '600 11px Inter, sans-serif'; ctx.textAlign = 'center';
        ctx.fillText(fmtDist(dist), ex, ey + 22);
      }
    }

    // --- warnings (upper centre) and hints (above the throttle)
    const lines = warnings.filter((wn) => wn.level !== 'hint');
    const hints = warnings.filter((wn) => wn.level === 'hint');
    ctx.textAlign = 'center';
    ctx.font = '500 14px Inter, sans-serif';
    ctx.fillStyle = 'rgba(248,246,240,0.9)';
    hints.forEach((wn, i) => ctx.fillText(wn.text, cx, h - 112 - i * 22));
    if (lines.length) {
      ctx.textAlign = 'center';
      let y = h * 0.2;
      for (const wn of lines) {
        const pulse = wn.level === 'red' ? 0.55 + 0.45 * Math.abs(Math.sin(this.t * 6)) : 1;
        ctx.globalAlpha = pulse;
        ctx.font = wn.level === 'hint' ? '500 14px Inter, sans-serif' : '700 18px Inter, sans-serif';
        ctx.fillStyle = wn.level === 'red' ? red : wn.level === 'amber' ? amber : white;
        if (wn.level !== 'hint') {
          const tw = ctx.measureText(wn.text).width;
          ctx.strokeStyle = ctx.fillStyle; ctx.lineWidth = 1.5;
          ctx.strokeRect(cx - tw / 2 - 12, y - 19, tw + 24, 28);
        }
        ctx.fillText(wn.text, cx, y);
        y += 38;
        ctx.globalAlpha = 1;
      }
    }
  }

  _tape(x, y, H, value, minor, major, side, label, unit, white, dim, warn) {
    const ctx = this.ctx;
    const pxPer = H / (minor * 12); // 12 minor ticks visible
    ctx.save();
    ctx.beginPath();
    ctx.rect(x - 60, y - H / 2, 120, H);
    ctx.clip();
    ctx.strokeStyle = dim; ctx.fillStyle = dim; ctx.lineWidth = 1.2;
    ctx.font = '500 11px Inter, sans-serif';
    ctx.textAlign = side === 'left' ? 'right' : 'left';
    const start = Math.floor((value - minor * 7) / minor) * minor;
    for (let v = start; v <= value + minor * 7; v += minor) {
      const yy = y - (v - value) * pxPer;
      const isMajor = Math.abs(v % major) < 1e-6;
      const len = isMajor ? 12 : 6;
      const dir = side === 'left' ? -1 : 1;
      ctx.beginPath(); ctx.moveTo(x, yy); ctx.lineTo(x + dir * len, yy); ctx.stroke();
      if (isMajor && Math.abs(yy - y) > 20) ctx.fillText(String(v), x + dir * 16, yy + 4);
    }
    ctx.restore();
    // spine
    ctx.strokeStyle = 'rgba(255,255,255,0.3)'; ctx.lineWidth = 1;
    ctx.beginPath(); ctx.moveTo(x, y - H / 2); ctx.lineTo(x, y + H / 2); ctx.stroke();
    // value box
    const bw = 64, bh = 28;
    const bx = side === 'left' ? x - bw - 8 : x + 8;
    ctx.fillStyle = 'rgba(8,10,12,0.7)';
    ctx.shadowBlur = 0;
    ctx.fillRect(bx, y - bh / 2, bw, bh);
    ctx.shadowBlur = 4;
    ctx.strokeStyle = warn || white; ctx.lineWidth = 1.4;
    ctx.strokeRect(bx, y - bh / 2, bw, bh);
    ctx.fillStyle = warn || white;
    ctx.font = '700 16px Inter, sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText(label, bx + bw / 2, y + 6);
    ctx.font = '600 10px Inter, sans-serif';
    ctx.fillStyle = 'rgba(248,246,240,0.55)';
    ctx.fillText(unit, bx + bw / 2, y + bh / 2 + 13);
  }
}

export function fmtDist(m) {
  if (m < 950) return `${Math.round(m / 10) * 10} m`;
  return `${(m / 1000).toFixed(m < 9500 ? 1 : 0)} km`;
}
