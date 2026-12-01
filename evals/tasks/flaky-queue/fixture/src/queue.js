import { Emitter } from './emitter.js';

/**
 * Promise task queue with a concurrency limit.
 *
 *   const q = new TaskQueue({ concurrency: 2 });
 *   const result = await q.add(() => fetchSomething());
 *   await q.onIdle();               // resolves once nothing is queued or running
 *   const all = await q.map(items, fn); // results in input order
 *
 * A task that throws/rejects rejects only its own `add()` promise; the queue keeps going.
 */
export class TaskQueue {
  constructor({ concurrency = 1 } = {}) {
    if (!Number.isInteger(concurrency) || concurrency < 1) throw new RangeError('concurrency must be a positive integer');
    this.concurrency = concurrency;
    this.pending = [];
    this.running = 0;
    this.events = new Emitter();
  }

  get size() {
    return this.pending.length;
  }

  add(fn) {
    return new Promise((resolve, reject) => {
      this.pending.push({ fn, resolve, reject });
      this.#drain();
    });
  }

  async map(items, fn) {
    const results = [];
    await Promise.all(items.map((item, i) => this.add(() => fn(item, i)).then((r) => results.push(r))));
    return results;
  }

  onIdle() {
    if (this.pending.length === 0 && this.running === 0) return Promise.resolve();
    return new Promise((resolve) => this.events.once('idle', resolve));
  }

  #drain() {
    while (this.running < this.concurrency && this.pending.length > 0) {
      const job = this.pending.shift();
      this.#run(job);
    }
  }

  async #run(job) {
    this.running++;
    try {
      const value = await job.fn();
      this.running--;
      job.resolve(value);
    } catch (err) {
      job.reject(err);
    }
    if (this.pending.length === 0) this.events.emit('idle');
    this.#drain();
  }
}
