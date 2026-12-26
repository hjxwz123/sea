// Small job queue over a pool of module workers. Jobs carry a priority callback that is re-evaluated
// whenever a worker becomes free, so the closest terrain is always generated first.
export class WorkerPool {
  constructor(count) {
    this.workers = [];
    this.queue = [];
    this.pending = new Map();
    this.nextId = 1;
    this.maxPerWorker = 2;
    for (let i = 0; i < count; i++) {
      const w = new Worker(new URL('./terrain.worker.js', import.meta.url), { type: 'module' });
      w.busy = 0;
      w.onmessage = (e) => this._onMessage(w, e.data);
      w.onerror = (e) => console.error('worker error', e.message || e);
      this.workers.push(w);
    }
  }

  get busy() { return this.queue.length + this.pending.size; }

  // returns a job handle: { promise, cancel() }
  run(msg, priority = () => 0) {
    const id = this.nextId++;
    let resolve, reject;
    const promise = new Promise((res, rej) => { resolve = res; reject = rej; });
    const job = { id, msg: { ...msg, id }, priority, resolve, reject, cancelled: false };
    this.queue.push(job);
    this._pump();
    return {
      promise,
      // a job still waiting in the queue is dropped and its promise rejected (so callers can keep
      // their bookkeeping straight); a job already running in a worker completes normally
      cancel: () => {
        if (job.cancelled) return;
        job.cancelled = true;
        const i = this.queue.indexOf(job);
        if (i >= 0) {
          this.queue.splice(i, 1);
          const err = new Error('cancelled');
          err.cancelled = true;
          job.reject(err);
        }
      },
    };
  }

  _pump() {
    if (!this.queue.length) return;
    let free = this.workers.filter((w) => w.busy < this.maxPerWorker);
    if (!free.length) return;
    // drop cancelled, sort by priority (lower = sooner)
    this.queue = this.queue.filter((j) => !j.cancelled);
    for (const j of this.queue) j._p = j.priority();
    this.queue.sort((a, b) => a._p - b._p);
    while (this.queue.length && free.length) {
      free.sort((a, b) => a.busy - b.busy);
      const w = free[0];
      const job = this.queue.shift();
      w.busy++;
      this.pending.set(job.id, job);
      w.postMessage(job.msg);
      free = this.workers.filter((x) => x.busy < this.maxPerWorker);
    }
  }

  _onMessage(w, data) {
    w.busy--;
    const job = this.pending.get(data.id);
    this.pending.delete(data.id);
    if (job) {
      if (data.ok) job.resolve(data);
      else job.reject(new Error(data.error));
    }
    this._pump();
  }
}
