/** Bound and quasi-bound states on fine one-dimensional grids, in double precision. */
import { HBAR } from './units.js';

/** Number of eigenvalues below x of a symmetric tridiagonal matrix (Sturm sequence). */
function countBelow(d, e, x) {
  let count = 0, q = d[0] - x;
  if (q < 0) count++;
  for (let i = 1; i < d.length; i++) {
    if (Math.abs(q) < 1e-300) q = 1e-300;
    q = d[i] - x - e[i - 1] * e[i - 1] / q;
    if (q < 0) count++;
  }
  return count;
}

/** Lowest `count` eigenpairs of a symmetric tridiagonal matrix: bisection, then inverse iteration. */
export function lowestStates(d, e, count) {
  const n = d.length;
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < n; i++) {
    const r = Math.abs(e[i - 1] || 0) + Math.abs(e[i] || 0);
    lo = Math.min(lo, d[i] - r);
    hi = Math.max(hi, d[i] + r);
  }
  const out = [];
  for (let s = 0; s < count; s++) {
    let a = lo, b = hi;
    for (let i = 0; i < 200 && b - a > 1e-15 * (Math.abs(a) + Math.abs(b)); i++) {
      const m = 0.5 * (a + b);
      if (countBelow(d, e, m) > s) b = m; else a = m;
    }
    const E = 0.5 * (a + b);
    out.push({ E, v: inverseIteration(d, e, E + 1e-11 * Math.max(Math.abs(E), hi * 1e-6), out.map((o) => o.v)) });
  }
  return out;
}

function inverseIteration(d, e, shift, others) {
  const n = d.length, v = new Float64Array(n);
  for (let i = 0; i < n; i++) v[i] = 1 + 0.3 * Math.sin(12.9898 * (i + 1));
  const c = new Float64Array(n), y = new Float64Array(n);
  for (let pass = 0; pass < 4; pass++) {
    let p = d[0] - shift || 1e-300;
    y[0] = v[0] / p;
    for (let i = 1; i < n; i++) {
      c[i - 1] = e[i - 1] / p;
      p = d[i] - shift - e[i - 1] * c[i - 1] || 1e-300;
      y[i] = (v[i] - e[i - 1] * y[i - 1]) / p;
    }
    v[n - 1] = y[n - 1];
    for (let i = n - 2; i >= 0; i--) v[i] = y[i] - c[i] * v[i + 1];
    for (const o of others) {
      let dot = 0;
      for (let i = 0; i < n; i++) dot += o[i] * v[i];
      for (let i = 0; i < n; i++) v[i] -= dot * o[i];
    }
    let norm = 0;
    for (let i = 0; i < n; i++) norm += v[i] * v[i];
    norm = 1 / Math.sqrt(norm);
    for (let i = 0; i < n; i++) v[i] *= norm;
  }
  if (v[v.findIndex((x) => Math.abs(x) > 1e-3 / Math.sqrt(n))] < 0) for (let i = 0; i < n; i++) v[i] = -v[i];
  return v;
}

/** Eigenstates of V(x) on [x0, x1] with hard walls; ψ normalised so that sum ψ² dx = 1. */
export function boundStates(V, x0, x1, kin, count, n = 3000) {
  const dx = (x1 - x0) / (n + 1), d = new Float64Array(n), e = new Float64Array(n - 1).fill(-kin / dx ** 2);
  for (let i = 0; i < n; i++) d[i] = V(x0 + (i + 1) * dx) + 2 * kin / dx ** 2;
  return lowestStates(d, e, count).map(({ E, v }) => ({ E, psi: v.map((q) => q / Math.sqrt(dx)), x0: x0 + dx, dx }));
}

/**
 * Ground state of a central potential V(r) in 2 or 3 dimensions with a wall at rmax.
 * Returns the wavefunction R(r) sampled at r = (i + 1/2) dr.
 */
export function radialGround(V, rmax, kin, dims, n = 4000) {
  const dr = rmax / n, p = dims - 1;
  const d = new Float64Array(n), e = new Float64Array(n - 1);
  const w = (r) => r ** p;
  for (let i = 0; i < n; i++) {
    const r = (i + 0.5) * dr;
    d[i] = V(r) + kin / dr ** 2 * (w(i * dr) + w((i + 1) * dr)) / w(r);
    if (i < n - 1) e[i] = -kin / dr ** 2 * w((i + 1) * dr) / Math.sqrt(w(r) * w(r + dr));
  }
  const [{ E, v }] = lowestStates(d, e, 1);
  return { E, R: v.map((q, i) => q / Math.sqrt(w((i + 0.5) * dr) * dr)), dr };
}

/**
 * Decay of a state trapped behind a spherical barrier, from first principles: the
 * complex energy E - iΓ/2 of the outgoing solution, with the absorbing layer W(r)
 * standing in for infinite space exactly as it does in the simulation.
 */
export function radialDecay(V, W, rmax, kin, dims, guess, n = 20000) {
  const h = rmax / n;
  const shape = dims === 2 ? -0.25 : 0;                // from removing the first derivative
  // Numerov outward from r = 0 for u = r^((d-1)/2) R at complex E; returns u(rmax).
  const shoot = (Er, Ei) => {
    const g = (i) => {
      const r = i * h;
      return [(Er - V(r)) / kin - shape / (r * r), (Ei + W(r)) / kin];
    };
// The potential is flat near the centre, where the regular solution is a Bessel
    // function (2-D) or sine (3-D) of complex argument; start from its series.
    const regular = (i) => {
      const r = i * h, zr = -((Er - V(0)) / kin) * r * r, zi = -(Ei / kin) * r * r;
      let sr = 1, si = 0, pr = 1, pi = 0;
      for (let m = 1; m < 30; m++) {
        const c = dims === 2 ? 1 / (4 * m * m) : 1 / ((2 * m) * (2 * m + 1));
        [pr, pi] = [(pr * zr - pi * zi) * c, (pr * zi + pi * zr) * c];
        sr += pr; si += pi;
      }
      const f = dims === 2 ? Math.sqrt(r) : r;
      return [sr * f, si * f];
    };
    const first = Math.max(2, Math.round(n / 400));
    let [u0r, u0i] = regular(first), [u1r, u1i] = regular(first + 1);
    let [g0r, g0i] = g(first), [g1r, g1i] = g(first + 1);
    const q = h * h / 12;
    for (let i = first + 2; i <= n; i++) {
      const [g2r, g2i] = g(i);
      const ar = 2 * (1 - 5 * q * g1r), ai = -10 * q * g1i, br = 1 + q * g0r, bi = q * g0i;
      const nr = ar * u1r - ai * u1i - br * u0r + bi * u0i, ni = ar * u1i + ai * u1r - br * u0i - bi * u0r;
      const cr = 1 + q * g2r, ci = q * g2i, m = cr * cr + ci * ci;
      let u2r = (nr * cr + ni * ci) / m, u2i = (ni * cr - nr * ci) / m;
      const big = Math.abs(u2r) + Math.abs(u2i);
      if (big > 1e200) { u2r /= big; u2i /= big; u1r /= big; u1i /= big; }
      u0r = u1r; u0i = u1i; u1r = u2r; u1i = u2i;
      g0r = g1r; g0i = g1i; g1r = g2r; g1i = g2i;
    }
    return [u1r, u1i];
  };
  let ar = guess, ai = -1e-4 * Math.abs(guess), br = guess * 1.0005, bi = -5e-4 * Math.abs(guess);
  let [far, fai] = shoot(ar, ai), [fbr, fbi] = shoot(br, bi);
  for (let i = 0; i < 40; i++) {
    const dr = fbr - far, di = fbi - fai, m = dr * dr + di * di;
    if (!(m > 0)) break;
    const er = br - ar, ei = bi - ai;
    const qr = fbr * er - fbi * ei, qi = fbr * ei + fbi * er;
    const sr = (qr * dr + qi * di) / m, si = (qi * dr - qr * di) / m;
    ar = br; ai = bi; far = fbr; fai = fbi;
    br -= sr; bi -= si;
    if (Math.hypot(sr, si) < 1e-11 * Math.abs(guess)) break;
    [fbr, fbi] = shoot(br, bi);
  }
  const gamma = -2 * bi;
  return { E: br, gamma, lifetime: HBAR / gamma };
}
