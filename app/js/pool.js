/** A pool of workers, one per processor thread (leaving two for the window itself). */
export class Pool {
  constructor(url, size = Math.max(2, (navigator.hardwareConcurrency || 4) - 2)) {
    this.workers = Array.from({ length: size }, () => {
      const w = new Worker(url, { type: 'module' });
      w.onmessage = ({ data }) => { this.waiting.get(data.id)?.(data.result); this.waiting.delete(data.id); };
      return w;
    });
    this.waiting = new Map();
    this.next = 0;
  }

  run(worker, job, input) {
    const id = this.next++;
    return new Promise((done) => { this.waiting.set(id, done); this.workers[worker % this.workers.length].postMessage({ id, job, input }); });
  }

  /** Split a list over all workers (dealt out like cards, so the load is even) and reassemble. */
  async map(job, list, input) {
    const n = this.workers.length, hands = Array.from({ length: n }, (_, w) => list.filter((_v, i) => i % n === w));
    const parts = await Promise.all(hands.map((h, w) => (h.length ? this.run(w, job, input(h)) : [])));
    return list.map((_, i) => parts[i % n][Math.floor(i / n)]);
  }
}
