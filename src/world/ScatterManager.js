// Streams scatter tiles (boulders, palms, understory) around the player from the worker pool.
import { TILE } from './scatter.js';

export class ScatterManager {
  constructor({ pool, quality, rocks, palms, vegetation, trees }) {
    this.pool = pool;
    this.radius = quality.scatterRadius;
    this.detailRadius = quality.detailRadius;
    this.rocks = rocks;
    this.palms = palms;
    this.vegetation = vegetation;
    this.trees = trees;
    this.tiles = new Map(); // key -> { detail, pending, job }
    this.cam = { x: 0, z: 0 };
    this.lastKey = '';
    this.pendingCount = 0;
  }

  get settled() { return this.pendingCount === 0; }

  update(camWorld) {
    this.cam.x = camWorld.x; this.cam.z = camWorld.z;
    const ctx = Math.floor(camWorld.x / TILE), ctz = Math.floor(camWorld.z / TILE);
    const key = `${ctx}:${ctz}`;
    if (key === this.lastKey && this.pendingCount > 0) return;
    this.lastKey = key;
    const R = this.radius, n = Math.ceil(R / TILE) + 1;
    const want = new Set();
    for (let dz = -n; dz <= n; dz++) for (let dx = -n; dx <= n; dx++) {
      const tx = ctx + dx, tz = ctz + dz;
      const cx = (tx + 0.5) * TILE, cz = (tz + 0.5) * TILE;
      const d = Math.hypot(cx - camWorld.x, cz - camWorld.z) - TILE * 0.71;
      if (d > R) continue;
      const k = `${tx}:${tz}`;
      want.add(k);
      const detail = d < this.detailRadius;
      const t = this.tiles.get(k);
      if (!t || (detail && !t.detail && !t.pendingDetail)) this._request(tx, tz, k, detail, t);
    }
    for (const [k, t] of this.tiles) {
      if (want.has(k)) continue;
      const [tx, tz] = k.split(':').map(Number);
      const d = Math.hypot((tx + 0.5) * TILE - camWorld.x, (tz + 0.5) * TILE - camWorld.z) - TILE * 0.71;
      if (d < R * 1.15) continue;
      if (t.job) t.job.cancel();
      this.rocks.removeTile(k);
      this.palms.removeTile(k);
      if (this.trees) this.trees.removeTile(k);
      if (this.vegetation) this.vegetation.removePlantTile(k);
      this.tiles.delete(k);
    }
  }

  _request(tx, tz, k, detail, existing) {
    const t = existing || { detail: false, pendingDetail: false };
    if (detail) t.pendingDetail = true;
    this.tiles.set(k, t);
    this.pendingCount++;
    const cx = (tx + 0.5) * TILE, cz = (tz + 0.5) * TILE;
    const job = this.pool.run({ kind: 'scatter', tx, tz, detail }, () => Math.hypot(cx - this.cam.x, cz - this.cam.z) * 0.8);
    t.job = job;
    job.promise.then((r) => {
      this.pendingCount--;
      if (this.tiles.get(k) !== t) return;
      t.job = null;
      if (detail) { t.detail = true; t.pendingDetail = false; }
      this.rocks.addTile(k, r.rocks);
      this.palms.addTile(k, r.palms);
      if (this.trees) this.trees.addTile(k, r.trees);
      if (this.vegetation && detail) this.vegetation.addPlantTile(k, r.plants);
    }).catch((e) => { this.pendingCount--; if (!e.cancelled) console.error(e); });
  }
}
