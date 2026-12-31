/**
 * A small one-dimensional version of the lab's engine, used for the drawings in the
 * booklet: the same split steps, the same absorbing edge, in double precision.
 */
import { HBAR } from '../app/js/physics/units.js';

/** In-place Fourier transform of a power-of-two length; sign -1 forward, +1 backward (unscaled). */
function fourier(re, im, sign) {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) { [re[i], re[j]] = [re[j], re[i]]; [im[i], im[j]] = [im[j], im[i]]; }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const a = sign * 2 * Math.PI / len, half = len >> 1;
    for (let k = 0; k < half; k++) {
      const c = Math.cos(a * k), s = Math.sin(a * k);
      for (let i = k; i < n; i += len) {
        const j = i + half, xr = re[j] * c - im[j] * s, xi = re[j] * s + im[j] * c;
        re[j] = re[i] - xr; im[j] = im[i] - xi;
        re[i] += xr; im[i] += xi;
      }
    }
  }
}

/** Manolopoulos' reflection-free absorber, as in the lab. */
export function swallow(depth, thickness, kin) {
  if (depth <= 0) return 0;
  const c = 2.62206, kmin = c / (0.4 * thickness), z = Math.min(c * depth / thickness, c - 0.02);
  return kin * kmin * kmin * (0.112449 * z - 0.00828735 * z ** 3 + 4 / (c - z) ** 2 - 4 / (c + z) ** 2);
}

export class Line {
  /** V(x) in the experiment's energy unit; wobble(t) multiplies it; layer: absorber thickness (0 = hard edge). */
  constructor({ n = 4096, L, kin, dt, V = () => 0, wobble = null, layer = 0 }) {
    Object.assign(this, { n, L, kin, dt, wobble, layer, h: L / n, t: 0, x: Float64Array.from({ length: n }, (_, i) => (i - n / 2 + 0.5) * L / n) });
    this.V = this.x.map(V);
    this.W = this.x.map((x) => (layer ? swallow(Math.abs(x) - (L / 2 - layer), layer, kin) : 0));
    this.k = Float64Array.from({ length: n }, (_, i) => 2 * Math.PI / L * (i < n / 2 ? i : i - n));
    this.re = new Float64Array(n);
    this.im = new Float64Array(n);
    this.turnC = this.k.map((k) => Math.cos(kin * k * k * dt / HBAR) / n);
    this.turnS = this.k.map((k) => -Math.sin(kin * k * k * dt / HBAR) / n);
  }

  /** A Gaussian packet: centre, standard deviation of |ψ|², energy. */
  packet(x0, sigma, E) {
    const k0 = Math.sqrt(E / this.kin), a = (2 * Math.PI * sigma * sigma) ** -0.25;
    this.x.forEach((x, i) => { const g = a * Math.exp(-(((x - x0) / (2 * sigma)) ** 2)); this.re[i] = g * Math.cos(k0 * (x - x0)); this.im[i] = g * Math.sin(k0 * (x - x0)); });
    this.t = 0;
    return this;
  }

  _kick(share) {
    const s = this.wobble ? this.wobble(this.t) : 1, q = share * this.dt / HBAR;
    for (let i = 0; i < this.n; i++) {
      const a = -this.V[i] * s * q, d = Math.exp(-this.W[i] * q), c = Math.cos(a) * d, e = Math.sin(a) * d, r = this.re[i];
      this.re[i] = r * c - this.im[i] * e;
      this.im[i] = r * e + this.im[i] * c;
    }
  }

  step(count = 1) {
    for (let m = 0; m < count; m++) {
      this._kick(0.5);
      fourier(this.re, this.im, -1);
      for (let i = 0; i < this.n; i++) { const r = this.re[i], c = this.turnC[i], s = this.turnS[i]; this.re[i] = r * c - this.im[i] * s; this.im[i] = r * s + this.im[i] * c; }
      fourier(this.re, this.im, 1);
      this.t += this.dt;
      this._kick(0.5);
    }
    return this;
  }

  until(t) { return this.step(Math.max(0, Math.round((t - this.t) / this.dt))); }
  density() { return this.re.map((r, i) => r * r + this.im[i] * this.im[i]); }
  chance(a, b) { let s = 0; for (let i = 0; i < this.n; i++) if (this.x[i] >= a && this.x[i] < b) s += (this.re[i] ** 2 + this.im[i] ** 2) * this.h; return s; }

  /** Speed of the probability flow at x (de Broglie and Bohm), from the turn of the phase between neighbours. */
  flow(x) {
    const q = (x - this.x[0]) / this.h, i = Math.min(this.n - 3, Math.max(1, Math.floor(q))), f = q - i;
    const at = (j) => { const a = j - 1, b = j + 1; return Math.atan2(this.re[a] * this.im[b] - this.im[a] * this.re[b], this.re[a] * this.re[b] + this.im[a] * this.im[b]) / (2 * this.h); };
    return 2 * this.kin / HBAR * ((1 - f) * at(i) + f * at(i + 1));
  }

  /** Places that cut the present |ψ|² into equal shares. */
  shares(count) {
    const d = this.density(), out = [];
    let sum = 0;
    const total = d.reduce((a, b) => a + b, 0);
    for (let i = 0; i < this.n && out.length < count; i++) { const before = sum; sum += d[i] / total; while (out.length < count && sum >= (out.length + 0.5) / count) out.push(this.x[i] + ((out.length + 0.5) / count - before) / (d[i] / total) * this.h - this.h / 2); }
    return out;
  }

  /** Wigner's map W(x, p/ħ) on a grid, rows from high to low momentum. */
  wigner(xs, ks, reach) {
    const wave = (x) => { const q = (x - this.x[0]) / this.h, i = Math.floor(q), f = q - i; return i < 0 || i >= this.n - 1 ? [0, 0] : [this.re[i] * (1 - f) + this.re[i + 1] * f, this.im[i] * (1 - f) + this.im[i + 1] * f]; };
    const h = 2 * this.h, m = Math.ceil(reach / h), pairs = xs.map((x) => Array.from({ length: m + 1 }, (_, j) => { const [ar, ai] = wave(x + j * h), [br, bi] = wave(x - j * h), t = 0.5 + 0.5 * Math.cos(Math.PI * j / (m + 1)); return [(br * ar + bi * ai) * t, (bi * ar - br * ai) * t]; }));
    return ks.map((k) => pairs.map((c) => { let s = 0.5 * c[0][0]; for (let j = 1; j <= m; j++) s += c[j][0] * Math.cos(2 * k * j * h) - c[j][1] * Math.sin(2 * k * j * h); return 2 * s * h / Math.PI; }));
  }
}
