// Skips expensive instance re-culling when neither the camera nor the data changed noticeably.
import * as THREE from 'three';

export class UpdateGate {
  constructor(moveEps = 0.25, angleEpsDeg = 0.6) {
    this.pos = new THREE.Vector3(1e9, 1e9, 1e9);
    this.dir = new THREE.Vector3();
    this.moveEps2 = moveEps * moveEps;
    this.cosEps = Math.cos((angleEpsDeg * Math.PI) / 180);
    this.version = -1;
    this.fov = 0;
    this.aspect = 0;
    this._d = new THREE.Vector3();
  }

  // returns true when an update is required
  check(camera, camWorld, version) {
    camera.getWorldDirection(this._d);
    const moved = this.pos.distanceToSquared(camWorld) > this.moveEps2;
    const turned = this._d.dot(this.dir) < this.cosEps;
    const changed = version !== this.version || camera.fov !== this.fov || camera.aspect !== this.aspect;
    if (!moved && !turned && !changed) return false;
    this.pos.copy(camWorld);
    this.dir.copy(this._d);
    this.version = version;
    this.fov = camera.fov;
    this.aspect = camera.aspect;
    return true;
  }
}
