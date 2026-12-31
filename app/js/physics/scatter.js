/**
 * Exact one-dimensional scattering in double precision.
 *
 * The potential is cut into thin slices; inside each the Schrödinger equation is
 * solved exactly and (ψ, ψ') is carried across by a real 2x2 matrix. The product
 * gives transmission, reflection, phases and the wave itself for any barrier shape.
 */
import { HBAR } from './units.js';

/** Sample a potential function at slice midpoints. */
export function sample(V, x0, x1, count) {
  const dx = (x1 - x0) / count, v = new Float64Array(count);
  for (let i = 0; i < count; i++) v[i] = V(x0 + (i + 0.5) * dx);
  return { v, dx, x0, x1, left: V(x0 - 1e-9 * (x1 - x0)), right: V(x1 + 1e-9 * (x1 - x0)) };
}

/** One slice: advances (ψ, ψ') by dx where k² = (E - V)/kin. */
function slice(k2, dx, out) {
  const z = k2 * dx * dx;
  let c, s;                                  // cos(k dx), sin(k dx)/k
  if (Math.abs(z) < 1e-4) {
    c = 1 - z / 2 * (1 - z / 12);
    s = dx * (1 - z / 6 * (1 - z / 20));
  } else if (z > 0) {
    const k = Math.sqrt(k2);
    c = Math.cos(k * dx);
    s = Math.sin(k * dx) / k;
  } else {
    const q = Math.sqrt(-k2);
    c = Math.cosh(q * dx);
    s = Math.sinh(q * dx) / q;
  }
  out[0] = c; out[1] = s; out[2] = -k2 * s;  // [[c, s], [-k² s, c]]
}

/** Transfer matrix [m11, m12, m21, m22] across the whole potential. */
export function transfer(pot, E, kin) {
  let a = 1, b = 0, c = 0, d = 1;
  const m = [0, 0, 0], { v, dx } = pot;
  for (let i = 0; i < v.length; i++) {
    slice((E - v[i]) / kin, dx, m);
    const a2 = m[0] * a + m[1] * c, b2 = m[0] * b + m[1] * d;
    c = m[2] * a + m[0] * c;
    d = m[2] * b + m[0] * d;
    a = a2; b = b2;
  }
  return [a, b, c, d];
}

/**
 * Amplitudes for a wave arriving from the left. t is measured at the right face,
 * r at the left face, so their phases describe the region itself.
 */
export function scatter(pot, E, kin) {
  const kl = Math.sqrt(Math.max(E - pot.left, 0) / kin), kr = Math.sqrt(Math.max(E - pot.right, 0) / kin);
  if (kl === 0) return { T: 0, R: 1, tr: 0, ti: 0, rr: -1, ri: 0, k: 0, q: kr };
  const [a, b, c, d] = transfer(pot, E, kin);
  const x = kl * kr * b - c, y = kl * d + kr * a, norm = x * x + y * y;   // denominator x + iy
  const tr = 2 * kl * y / norm, ti = 2 * kl * x / norm;                   // t = 2ik / (x + iy)
  const p = kl * kr * b + c, q = kl * d - kr * a;                         // r = (p + iq) / (x + iy)
  const rr = (p * x + q * y) / norm, ri = (q * x - p * y) / norm;
  return { T: kr / kl * (tr * tr + ti * ti), R: rr * rr + ri * ri, tr, ti, rr, ri, k: kl, q: kr };
}

export const transmission = (pot, E, kin) => scatter(pot, E, kin).T;

/** Semiclassical estimate exp(-2∫κ dx); 1 where the particle can pass classically. */
export function wkb(pot, E, kin) {
  let action = 0;
  for (const v of pot.v) if (v > E) action += Math.sqrt((v - E) / kin);
  return Math.exp(-2 * action * pot.dx);
}

/** The scattering wave itself, for unit incoming amplitude, at slice edges. */
export function wave(pot, E, kin) {
  const s = scatter(pot, E, kin), n = pot.v.length;
  const re = new Float64Array(n + 1), im = new Float64Array(n + 1);
  // March back from the right face, where ψ = t and ψ' = i q t: the growing solution is
  // the physical one in this direction, so rounding errors die out.
  let pr = s.tr, pi = s.ti, dr = -s.q * s.ti, di = s.q * s.tr;
  re[n] = pr; im[n] = pi;
  const m = [0, 0, 0];
  for (let i = n - 1; i >= 0; i--) {
    slice((E - pot.v[i]) / kin, pot.dx, m);          // inverse of [[c,s],[t,c]] is [[c,-s],[-t,c]]
    const a = m[0] * pr - m[1] * dr, b = m[0] * pi - m[1] * di;
    dr = -m[2] * pr + m[0] * dr;
    di = -m[2] * pi + m[0] * di;
    pr = a; pi = b;
    re[i] = pr; im[i] = pi;
  }
  return { ...s, re, im };
}

/** Tunnelling times for a region of the sampled potential, in the unit system's time unit. */
export function times(pot, E, kin) {
  const w = wave(pot, E, kin), v = 2 * kin * w.k / HBAR;
  let inside = 0;
  for (let i = 0; i < pot.v.length; i++) {
    const a = w.re[i] ** 2 + w.im[i] ** 2, b = w.re[i + 1] ** 2 + w.im[i + 1] ** 2;
    inside += 0.5 * (a + b);
  }
  const dE = Math.max(1e-6 * E, 1e-9);
  const up = scatter(pot, E + dE, kin), down = scatter(pot, E - dE, kin);
  // Phase difference through the product, so no unwrapping is needed.
  const phase = Math.atan2(up.ti * down.tr - up.tr * down.ti, up.tr * down.tr + up.ti * down.ti);
  return {
    dwell: inside * pot.dx / v,                    // probability inside / incoming current
    group: HBAR * phase / (2 * dE),                // Wigner delay of the transmitted peak
    free: (pot.x1 - pot.x0) / v,                   // same distance without a barrier
  };
}

/** Transmitted fraction of a wave packet whose |φ(k)|² is Gaussian (mean k0, spread sigma). */
export function packetTransmission(pot, k0, sigma, kin, points = 400) {
  let sum = 0, weight = 0;
  for (let i = 0; i <= points; i++) {
    const u = -6 + 12 * i / points, k = k0 + u * sigma, w = Math.exp(-0.5 * u * u);
    weight += w;
    if (k > 0) sum += w * transmission(pot, kin * k * k + pot.left, kin);
  }
  return sum / weight;
}

// ----------------------------------------------------------------- resonances

/** Denominator of t at complex energy; its zeros are the decaying states. */
function pole(pot, Er, Ei, kin) {
  // Complex transfer matrix with entries stored as [re, im] pairs.
  let ar = 1, ai = 0, br = 0, bi = 0, cr = 0, ci = 0, dr = 1, di = 0;
  const { v, dx } = pot;
  for (let i = 0; i < v.length; i++) {
    const kr2 = (Er - v[i]) / kin, ki2 = Ei / kin;
    const zr = kr2 * dx * dx, zi = ki2 * dx * dx;
    // cos√z and sin√z/√z are entire functions of z; slices are thin, so the series is exact to rounding.
    let Cr = 1, Ci = 0, Sr = 1, Si = 0, pr = 1, pi = 0;
    for (let n = 1; n < 14; n++) {
      const q = -1 / ((2 * n - 1) * (2 * n));
      [pr, pi] = [(pr * zr - pi * zi) * q, (pr * zi + pi * zr) * q];
      Cr += pr; Ci += pi;
      Sr += pr / (2 * n + 1); Si += pi / (2 * n + 1);
      if (Math.abs(pr) + Math.abs(pi) < 1e-17) break;
    }
    Sr *= dx; Si *= dx;
    const Tr = -(kr2 * Sr - ki2 * Si), Ti = -(kr2 * Si + ki2 * Sr);
    const a2r = Cr * ar - Ci * ai + Sr * cr - Si * ci, a2i = Cr * ai + Ci * ar + Sr * ci + Si * cr;
    const b2r = Cr * br - Ci * bi + Sr * dr - Si * di, b2i = Cr * bi + Ci * br + Sr * di + Si * dr;
    const c2r = Tr * ar - Ti * ai + Cr * cr - Ci * ci, c2i = Tr * ai + Ti * ar + Cr * ci + Ci * cr;
    const d2r = Tr * br - Ti * bi + Cr * dr - Ci * di, d2i = Tr * bi + Ti * br + Cr * di + Ci * dr;
    ar = a2r; ai = a2i; br = b2r; bi = b2i; cr = c2r; ci = c2i; dr = d2r; di = d2i;
  }
  const [kr, ki] = csqrt((Er - pot.left) / kin, Ei / kin), [qr, qi] = csqrt((Er - pot.right) / kin, Ei / kin);
  const kqr = kr * qr - ki * qi, kqi = kr * qi + ki * qr;
  // k q m12 - m21 + i (k m22 + q m11)
  const sr = kr * dr - ki * di + qr * ar - qi * ai, si = kr * di + ki * dr + qr * ai + qi * ar;
  return [kqr * br - kqi * bi - cr - si, kqr * bi + kqi * br - ci + sr];
}

function csqrt(x, y) {
  const m = Math.hypot(x, y), r = Math.sqrt(Math.max((m + x) / 2, 0));
  return r > 0 ? [r, y / (2 * r)] : [0, Math.sqrt(m)];
}

/** Polish a resonance guess to a complex pole E - iΓ/2 with the secant method. */
export function refineResonance(pot, E, width, kin) {
  let ar = E, ai = -width / 2, br = E + width * 0.05, bi = -width * 0.55;
  let [far, fai] = pole(pot, ar, ai, kin), [fbr, fbi] = pole(pot, br, bi, kin);
  for (let n = 0; n < 60; n++) {
    const dr = fbr - far, di = fbi - fai, m = dr * dr + di * di;
    if (m === 0) break;
    const er = br - ar, ei = bi - ai;
    const qr = (fbr * er - fbi * ei), qi = (fbr * ei + fbi * er);
    const sr = (qr * dr + qi * di) / m, si = (qi * dr - qr * di) / m;
    ar = br; ai = bi; far = fbr; fai = fbi;
    br -= sr; bi -= si;
    [fbr, fbi] = pole(pot, br, bi, kin);
    if (Math.hypot(sr, si) < 1e-13 * Math.abs(E)) break;
  }
  const gamma = -2 * bi;
  return gamma > 0 && Math.abs(br - E) < Math.max(20 * width, 0.05 * Math.abs(E))
    ? { E: br, gamma, lifetime: HBAR / gamma } : null;
}

/** Quasi-bound states between Emin and Emax: energies, widths and lifetimes. */
export function resonances(pot, Emin, Emax, kin, { grid = 1500, most = 8 } = {}) {
  // Look for peaks of ln T; very narrow ones are found by repeatedly zooming in.
  const f = (E) => Math.log(transmission(pot, E, kin) + 1e-300);
  const es = [], ts = [];
  for (let i = 0; i <= grid; i++) { es.push(Emin + (Emax - Emin) * i / grid); ts.push(f(es[i])); }
  const found = [];
  for (let i = 1; i < grid && found.length < most; i++) {
    if (!(ts[i] > ts[i - 1] && ts[i] >= ts[i + 1])) continue;
    let a = es[i - 1], c = es[i + 1];
    for (let n = 0; n < 90 && c - a > 1e-14 * Math.abs(c); n++) {      // golden-section search
      const g = 0.381966 * (c - a), l = a + g, r = c - g;
      if (f(l) > f(r)) c = r; else a = l;
    }
    const E = 0.5 * (a + c), top = f(E);
    let w = (Emax - Emin) * 1e-12;
    while (w < Emax - Emin && f(E + w) > top - Math.LN2 && f(E - w) > top - Math.LN2) w *= 1.5;
    const r = refineResonance(pot, E, 2 * w, kin);
    if (r && !found.some((q) => Math.abs(q.E - r.E) < 0.2 * r.gamma)) found.push({ ...r, peak: Math.exp(top) });
  }
  return found;
}
