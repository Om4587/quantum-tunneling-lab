/**
 * Live measurements. Each frame the GPU sends back sums over the grid; this turns
 * them into probabilities, spectra and fits, next to the exact values.
 */
import { HBAR, speed } from './physics/units.js';
import { fitPeriod } from './verify.js';

const ENERGIES = 180;

export class Analysis {
  constructor(experiment, setup, solver) {
    this.kind = experiment.kind;
    this.setup = setup;
    this.solver = solver;
    this.reset();
  }

  reset() {
    this.t = [];
    this.series = { left: [], inside: [], right: [] };
    this.lost = [0, 0, 0, 0];
    this.now = null;
    this.last = null;
    this.fit = null;
    this.beamRate = null;
    this.paths = null;
    this.spectrum = null;
    this.fitAt = 0;
    const s = this.setup;
    if (this.kind === 'flat' && !s.beam && !s.angle) {
      const top = Math.max(1.9 * s.energy, 1.25 * s.reference, s.energy + 3.2 * (s.photon || 0));
      this.spectrum = { E: Float64Array.from({ length: ENERGIES }, (_, i) => top * (i + 0.5) / ENERGIES),
        re: new Float64Array(ENERGIES), im: new Float64Array(ENERGIES), incoming: null, top, strongest: 0, settled: false };
      const [nx] = this.solver.n, h = this.solver.h[0];
      this.probe = Math.min(nx - 2, Math.round((s.wall + 0.35 - this.solver.origin[0]) / h));
    }
  }

  /** m: unpacked sums, t: simulated time they belong to. */
  push(m, t) {
    const prev = this.last;
    if (prev && Math.abs(t - prev.t) < 1e-12) return;
    if (prev) {
      // What left the box since last time is known exactly from the total; the absorber's
      // rates say through which side it went.
      const gone = Math.max(0, prev.m.total - m.total), rate = m.loss.map((v, k) => v + prev.m.loss[k]);
      const all = rate[0] + rate[1] + rate[2] + rate[3];
      // So little escapes from the atom that rounding would show in the total: use the rates alone.
      if (this.kind === 'laser') rate.forEach((r, k) => { this.lost[k] += 0.5 * r * (t - prev.t); });
      else if (all > 0) rate.forEach((r, k) => { this.lost[k] += gone * r / all; });
      this._probe(m, t, prev);
    } else if (this.spectrum) this._incoming(m);
    this.last = { m, t };
    const p = this._probabilities(m);
    this.now = { t, m, ...p };
    // Keep at most ~900 points: when full, thin the older half.
    this.t.push(t);
    this.series.left.push(p.left);
    this.series.inside.push(p.inside);
    this.series.right.push(p.right);
    if (this.t.length > 1400) {
      const keep = (a) => a.filter((_, i) => i > 700 || i % 2 === 0);
      this.t = keep(this.t);
      for (const k in this.series) this.series[k] = keep(this.series[k]);
    }
    if (t - this.fitAt > 0 && this.t.length % 20 === 0) this._fit();
  }

  _probabilities(m) {
    const p = m.inside, a = this.lost;
    switch (this.kind) {
      case 'decay': return { left: p[0], inside: 0, right: 1 - p[0] };
      case 'laser': return { left: p[0], inside: 0, right: p[1] + a[1] };
      case 'pair': {
        const apart = p[1] + p[2] + a[1] + a[2], together = p[0] + p[3] + a[0] + a[3];
        return { left: together, inside: 0, right: apart };
      }
      default: {
        if (this.setup.beam) {
          // Steady beam: transmitted current over incoming current.
          const out = m.loss[2] / (this.setup.beamWave.flux / this.solver.volume);
          this.beamRate = out;
          return { left: Math.max(0, 1 - out), inside: p[1], right: out };
        }
        return { left: p[0] + a[0], inside: p[1] + a[1], right: p[2] + a[2] };
      }
    }
  }

  /** Energy content of the incoming packet, from the wave at t = 0. */
  _incoming(m) {
    const { E } = this.spectrum, { kin } = this.solver, h = this.solver.h[0], x0 = this.solver.origin[0];
    this.spectrum.incoming = E.map((e) => {
      const k = Math.sqrt(e / kin);
      let re = 0, im = 0;
      for (let i = 0; i < m.re.length; i++) {
        const c = Math.cos(k * (x0 + i * h)), s = Math.sin(k * (x0 + i * h));
        re += m.re[i] * c + m.im[i] * s;
        im += m.im[i] * c - m.re[i] * s;
      }
      return (re * re + im * im) * h * h / speed(k, kin) ** 2;
    });
  }

  /** Accumulate the time-to-energy transform of the wave just behind the barrier. */
  _probe(m, t, prev) {
    const s = this.spectrum;
    if (!s) return;
    const j = this.probe, half = 0.5 * (t - prev.t);
    const ar = m.re[j], ai = m.im[j], br = prev.m.re[j], bi = prev.m.im[j];
    // The transform is complete once the wave has gone past the probe.
    const strength = ar * ar + ai * ai;
    s.strongest = Math.max(s.strongest, strength);
    s.settled = strength < 0.004 * s.strongest && m.density[j] < 1e-3 * Math.max(...m.density, 1e-30) + 1e-5;
    for (let i = 0; i < ENERGIES; i++) {
      const w = s.E[i] / HBAR, c1 = Math.cos(w * t), s1 = Math.sin(w * t), c0 = Math.cos(w * prev.t), s0 = Math.sin(w * prev.t);
      s.re[i] += half * (ar * c1 - ai * s1 + br * c0 - bi * s0);
      s.im[i] += half * (ar * s1 + ai * c1 + br * s0 + bi * c0);
    }
  }

  /** Measured transmission at each energy the packet contains enough of. */
  measuredSpectrum() {
    const s = this.spectrum;
    if (!s || !s.incoming) return null;
    const top = Math.max(...s.incoming.map((v, i) => v * speed(Math.sqrt(s.E[i] / this.solver.kin), this.solver.kin)));
    const points = [], incoming = [], through = [];
    s.E.forEach((E, i) => {
      const v = speed(Math.sqrt(E / this.solver.kin), this.solver.kin), power = s.re[i] ** 2 + s.im[i] ** 2;
      incoming.push([E, s.incoming[i] * v / top]);
      through.push([E, power * v / top]);
      if (s.incoming[i] * v > 0.02 * top) points.push([E, power / s.incoming[i]]);
    });
    return { points, incoming, through, settled: s.settled };
  }

  _fit() {
    const s = this.setup;
    if (this.kind === 'decay' && this.now.t > 0.5 * s.exact.lifetime) {
      const start = 0.3 * s.exact.lifetime, pts = [];
      this.t.forEach((t, i) => { if (t > start && this.series.left[i] > 1e-6) pts.push([t, Math.log(this.series.left[i])]); });
      if (pts.length > 20) {
        const n = pts.length, mx = pts.reduce((a, p) => a + p[0], 0) / n, my = pts.reduce((a, p) => a + p[1], 0) / n;
        let a = 0, b = 0;
        for (const [x, y] of pts) { a += (x - mx) * (y - my); b += (x - mx) ** 2; }
        const slope = a / b;
        this.fit = { lifetime: -1 / slope, at0: Math.exp(my - slope * mx) };
      }
    } else if (this.kind === 'wells' && this.now.t > 0.9 * s.exact.period) {
      const stride = Math.max(1, Math.floor(this.t.length / 220)), pts = [];
      for (let i = 0; i < this.t.length; i += stride) pts.push([this.t[i], this.series.right[i]]);
      this.fit = { period: fitPeriod(pts, 0.55 * s.exact.period, 1.6 * s.exact.period) };
    }
  }

  /** Fraction of trajectories past the wall, from the GPU tally. */
  setPaths(tally, count) {
    const through = tally[1] + 0, back = tally[0] + tally[2], gone = tally[3];
    this.paths = { through: (through + gone) / count, back, count };
  }
}
