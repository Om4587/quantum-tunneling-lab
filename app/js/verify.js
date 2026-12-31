/**
 * Self-checks: the engine against exact results. The same list runs in the
 * automated tests and behind the "Verify" button in the app.
 *
 * Each check returns { got, want, unit } and passes when |got - want| <= tolerance.
 */
import { WaveSolver, readRows } from './gpu/solver.js';
import { HBAR, KIN_ELECTRON, kinElectron, speed } from './physics/units.js';
import { sample, transmission, packetTransmission, resonances, times } from './physics/scatter.js';
import { boundStates, radialDecay, radialGround } from './physics/bound.js';

const NOTHING = /* wgsl */`
fn potential(r: vec3f) -> f32 { return 0.0; }
fn absorber(r: vec3f) -> f32 { return 0.0; }
fn region(r: vec3f) -> u32 { return select(0u, 2u, r.x > 0.0); }
`;
/** Gaussian packet: P[0] = centre, P[1] = momentum, P[2] = widths (standard deviation of |ψ|²). */
const PACKET = /* wgsl */`
fn initial(r: vec3f) -> vec2f {
  let d = (r - P[0].xyz) / P[2].xyz;
  let a = dot(P[1].xyz, r - P[0].xyz);
  return exp(-0.25 * dot(d, d)) * vec2f(cos(a), sin(a));
}
`;

async function run(gpu, o) {
  const s = await WaveSolver.create(gpu, { hbar: HBAR, kin: KIN_ELECTRON, ...o });
  await s.setExperiment(o.code);
  s.setTimeStep(o.dt);
  s.setParams(o.params);
  if (o.table) s.setTable(o.table);
  s.rebuildPotential();
  s.reset();
  return s;
}

async function advance(gpu, s, steps, watch) {
  const chunk = 40;
  for (let done = 0; done < steps; done += chunk) {
    const e = gpu.device.createCommandEncoder();
    s.advance(e, Math.min(chunk, steps - done));
    s.measure(e);
    gpu.submit(e);
    if (watch) watch(readRows(await gpu.read(s.rows), s.n[0]), s.time);
    else if (done % 400 === 0) await gpu.queue.onSubmittedWorkDone();
  }
  return readRows(await gpu.read(s.rows), s.n[0]);
}

const pad = (v) => [...v, 0, 0, 0, 0].slice(0, 4);

/** Free packet: compare every cell with the exact spreading solution. Returns 1 - overlap². */
export async function freeFidelity(gpu, n, steps = 300) {
  const h = n.map(() => 0.05), kin = KIN_ELECTRON;
  const L = n.map((m, a) => m * h[a]);
  const active = n.map((m) => m > 1);
  const width = L.map((l, a) => (active[a] ? l * 0.075 : 1));
  const start = L.map((l, a) => (active[a] ? -0.08 * l : 0));
  // Long enough to spread by a few per cent, short enough to stay clear of the walls.
  const time = 0.35 * Math.min(...width.filter((_, a) => active[a])) ** 2 * HBAR / kin, dt = time / steps;
  const k = L.map((l, a) => (active[a] ? Math.min(0.16 * l / (2 * kin * time / HBAR), 0.6 * Math.PI / h[a]) : 0));
  const s = await run(gpu, { n, h, dt, kin, code: NOTHING + PACKET, params: [...pad(start), ...pad(k), ...pad(width)] });
  await advance(gpu, s, steps);
  const psi = await gpu.read(s.psi);
  let re = 0, im = 0, norm = 0, exact = 0;
  // Exact 1-D factor: exp(-(x - x0 - vt)²/(4σ²(1+iτ)) + ik(x - x0) - iEt)/sqrt(1+iτ), τ = ħt/2mσ².
  const axis = n.map((m, a) => {
    const out = new Float64Array(2 * m);
    if (!active[a]) { out[0] = 1; return out; }
    const tau = kin * time / HBAR / width[a] ** 2, v = 2 * kin * k[a] / HBAR, den = 1 + tau * tau;
    for (let i = 0; i < m; i++) {
      const x = s.origin[a] + i * h[a] - start[a], d = x - v * time, g = d * d / (4 * width[a] ** 2);
      const size = Math.exp(-g / den), ph = g * tau / den + k[a] * x - kin * k[a] ** 2 * time / HBAR - 0.5 * Math.atan(tau);
      out[2 * i] = size * Math.cos(ph);
      out[2 * i + 1] = size * Math.sin(ph);
    }
    return out;
  });
  for (let z = 0, i = 0; z < n[2]; z++) for (let y = 0; y < n[1]; y++) {
    const ar = axis[2][2 * z] * axis[1][2 * y] - axis[2][2 * z + 1] * axis[1][2 * y + 1];
    const ai = axis[2][2 * z] * axis[1][2 * y + 1] + axis[2][2 * z + 1] * axis[1][2 * y];
    for (let x = 0; x < n[0]; x++, i++) {
      const er = ar * axis[0][2 * x] - ai * axis[0][2 * x + 1], ei = ar * axis[0][2 * x + 1] + ai * axis[0][2 * x];
      const pr = psi[2 * i], pi = psi[2 * i + 1];
      re += er * pr + ei * pi;
      im += er * pi - ei * pr;
      norm += pr * pr + pi * pi;
      exact += er * er + ei * ei;
    }
  }
  s.destroy();
  return { infidelity: 1 - (re * re + im * im) / (norm * exact), norm };
}

/** Send a packet through a barrier that depends on x only; returns transmitted probability and loss. */
async function throughBarrier(gpu, { barrier, V, n, h, E, sigma, x0, dt, time, kin = KIN_ELECTRON, watch, params = [] }) {
  const k0 = Math.sqrt(E / kin), Lx = n[0] * h[0], layer = 0.12 * Lx;
  const s = await run(gpu, {
    n, h, dt, kin,
    code: PACKET + barrier + /* wgsl */`
fn absorber(r: vec3f) -> f32 { return absorb(abs(r.x) - ${(Lx / 2 - layer).toFixed(6)}, ${layer.toFixed(6)}); }
fn region(r: vec3f) -> u32 { return select(0u, 2u, r.x > 0.0); }`,
    params: [x0, 0, 0, 0, k0, 0, 0, 0, sigma, h[1] * n[1] * 0.13 || 1, h[2] * n[2] * 0.13, 0, ...params],
  });
  let left = 0, right = 0, last = null, t0 = 0;
  const out = await advance(gpu, s, Math.round(time / dt), (m, t) => {
    if (last) {       // trapezoid rule for what the absorbing layers swallowed
      left += 0.5 * (t - t0) * (m.loss[0] + last.loss[0]);
      right += 0.5 * (t - t0) * (m.loss[2] + last.loss[2]);
    }
    last = m; t0 = t;
    if (watch) watch(m, t);
  });
  s.destroy();
  const T = out.inside[2] + right, R = out.inside[0] + left;
  const x1 = Lx / 2 - layer;
  const exact = packetTransmission(sample(V, -x1, x1, 6000), k0, 1 / (2 * sigma), kin);
  return { T, R, sum: T + R, exact, left: out.total };
}

const smoothBarrier = (V0, d, w) => (x) => V0 * 0.5 * (Math.tanh((x + d / 2) / w) - Math.tanh((x - d / 2) / w));
const slabCode = (V0, d, w, centres = [0]) => `fn potential(r: vec3f) -> f32 { return ${centres.map((c) =>
  `${V0.toFixed(6)} * slab(r.x, ${c.toFixed(6)}, ${d.toFixed(6)}, ${w.toFixed(6)})`).join(' + ')}; }`;

export const CHECKS = [
  {
    name: 'Free wave spreads exactly', group: 'Wave engine',
    how: 'Overlap of a 3-D packet with the textbook solution after 300 steps',
    tolerance: 2e-5,
    run: async (gpu) => ({ got: 1 - (await freeFidelity(gpu, [128, 64, 64])).infidelity, want: 1 }),
  },
  {
    name: 'Probability is conserved', group: 'Wave engine',
    how: 'Total probability after 4,000 steps in a closed box',
    tolerance: 5e-4,
    run: async (gpu) => ({ got: (await freeFidelity(gpu, [256, 1, 128], 4000)).norm, want: 1 }),
  },
  {
    name: 'Tunneling through a barrier', group: 'Tunneling',
    how: '5 eV electron, 7 eV barrier 0.2 nm wide, 2-D wave against the exact 1-D theory',
    tolerance: 0.002,
    run: async (gpu) => {
      const V = smoothBarrier(7, 0.2, 0.02);
      const r = await throughBarrier(gpu, { barrier: slabCode(7, 0.2, 0.02), V, n: [1024, 1, 64], h: [0.025, 1, 0.05],
        E: 5, sigma: 0.8, x0: -5, dt: 0.002, time: 9 });
      return { got: r.T, want: r.exact, extra: r };
    },
  },
  {
    name: 'The same barrier in 3-D', group: 'Tunneling',
    how: '256 x 64 x 64 cells, the grid the 3-D view uses',
    tolerance: 0.003,
    run: async (gpu) => {
      const V = smoothBarrier(7, 0.2, 0.035);
      const r = await throughBarrier(gpu, { barrier: slabCode(7, 0.2, 0.035), V, n: [256, 64, 64], h: [0.05, 0.05, 0.05],
        E: 5, sigma: 0.6, x0: -2.7, dt: 0.005, time: 7 });
      return { got: r.T, want: r.exact, extra: r };
    },
  },
  {
    name: 'Resonant double barrier', group: 'Tunneling',
    how: 'Packet tuned to a quasi-bound level of two 10 eV barriers',
    tolerance: 0.004,
    run: async (gpu) => {
      const w = 0.02, V = (x) => smoothBarrier(10, 0.1, w)(x + 0.3) + smoothBarrier(10, 0.1, w)(x - 0.3);
      const [level] = resonances(sample(V, -1, 1, 3000), 0.5, 9, KIN_ELECTRON);
      const r = await throughBarrier(gpu, { barrier: slabCode(10, 0.1, w, [-0.3, 0.3]), V, n: [2048, 1, 64], h: [0.025, 1, 0.05],
        E: level.E, sigma: 2, x0: -10, dt: 0.002, time: 40 });
      return { got: r.T, want: r.exact, extra: { ...r, level } };
    },
  },
  {
    name: 'Decay of a trapped particle', group: 'Decay',
    how: 'Leak rate from a spherical well, against the complex-energy (Gamow) solution',
    tolerance: 0.02, relative: true,
    run: async (gpu) => decayCheck(gpu),
  },
  {
    name: 'Double-well oscillation', group: 'Decay',
    how: 'Beat period between two wells, against the exact level splitting',
    tolerance: 0.01, relative: true,
    run: async (gpu) => wellCheck(gpu),
  },
];

async function decayCheck(gpu) {
  const n = [256, 1, 256], h = [0.05, 1, 0.05], R = 0.5, top = 3, rim = 0.7, w = 0.04, depth = 0;
  const edge = (u) => 0.5 + 0.5 * Math.tanh(u / w);
  const V = (r) => (depth + (top - depth) * edge(r - R)) * edge(rim - r);
  const outer = 6.2, layer = 2, c = 2.62206, kin = KIN_ELECTRON;
  const W = (r) => {
    const d = r - (outer - layer);
    if (d <= 0) return 0;
    const kmin = c / (0.4 * layer), z = Math.min(c * d / layer, c - 0.02);
    return kin * kmin ** 2 * (0.112449 * z - 0.00828735 * z ** 3 + 4 / (c - z) ** 2 - 4 / (c + z) ** 2);
  };
  const start = radialGround((r) => depth + (top - depth) * edge(r - R), 2, kin, 2);
  const exact = radialDecay(V, W, outer, kin, 2, start.E);
  const f = (x) => x.toFixed(6);
  const s = await run(gpu, { n, h, dt: 0.003, kin, table: resample(start, 2, 4096), params: [], code: `
fn potential(r: vec3f) -> f32 { let q = length(r); return ${f(top)} * edge(q - ${f(R)}, ${f(w)}) * edge(${f(rim)} - q, ${f(w)}); }
fn absorber(r: vec3f) -> f32 { return absorb(length(r) - ${f(outer - layer)}, ${f(layer)}); }
fn region(r: vec3f) -> u32 { return select(1u, 0u, length(r) < ${f(rim)}); }
fn initial(r: vec3f) -> vec2f { return vec2f(lookup(0u, 4096u, length(r) * ${f(4095 / 2)}), 0.0); }` });
  const log = [];
  await advance(gpu, s, Math.round(1.8 * exact.lifetime / 0.003), (m, t) => log.push([t, Math.log(m.inside[0])]));
  s.destroy();
  const late = log.filter(([t]) => t > 0.6 * exact.lifetime);
  return { got: -1 / slope(late), want: exact.lifetime, unit: 'fs', extra: { exact, start: start.E } };
}

async function wellCheck(gpu) {
  const kin = kinElectron(1), a = 0.35, B = 2;         // V = B (x²/a² - 1)², wells at ±a
  const V = (x) => B * (x * x / (a * a) - 1) ** 2;
  const [g, u] = boundStates(V, -1.1, 1.1, kin, 2);
  const table = new Float32Array(4096);                // left-localised state (g - u)/√2
  const at = (s, x) => { const q = (x - s.x0) / s.dx, i = Math.floor(q); return i < 0 || i >= s.psi.length - 1 ? 0 : s.psi[i] + (q - i) * (s.psi[i + 1] - s.psi[i]); };
  const sign = Math.sign(at(g, -a) * at(u, -a));
  for (let i = 0; i < 4096; i++) { const x = -1.1 + 2.2 * i / 4095; table[i] = at(g, x) + sign * at(u, x); }
  const omega = 6, period = 2 * Math.PI * HBAR / (u.E - g.E);
  const s = await run(gpu, { n: [128, 1, 64], h: [0.0175, 1, 0.05], dt: 0.001, kin, table, params: [], code: `
fn potential(r: vec3f) -> f32 { let q = r.x * r.x / ${(a * a).toFixed(6)} - 1.0; return min(${B.toFixed(3)} * q * q, 60.0) + ${omega.toFixed(3)} * r.z * r.z; }
fn absorber(r: vec3f) -> f32 { return 0.0; }
fn region(r: vec3f) -> u32 { return select(0u, 2u, r.x > 0.0); }
fn initial(r: vec3f) -> vec2f { return vec2f(lookup(0u, 4096u, (r.x + 1.1) * ${(4095 / 2.2).toFixed(6)}) * exp(-0.5 * r.z * r.z * ${Math.sqrt(omega / kin).toFixed(6)}), 0.0); }` });
  const log = [];
  await advance(gpu, s, Math.round(1.5 * period / 0.001), (m, t) => log.push([t, m.inside[2]]));
  s.destroy();
  return { got: fitPeriod(log, 0.7 * period, 1.4 * period), want: period, unit: 'fs', extra: { split: u.E - g.E } };
}

/** Period of the sinusoid A + B cos ωt + C sin ωt that best fits the points. */
export function fitPeriod(points, low, high) {
  const misfit = (period) => {
    // Linear least squares for A, B, C by Gram-Schmidt; the residual is what remains.
    const w = 2 * Math.PI / period, n = points.length;
    const basis = [points.map(() => 1), points.map(([t]) => Math.cos(w * t)), points.map(([t]) => Math.sin(w * t))];
    let y = points.map((p) => p[1]);
    const kept = [];
    for (let b of basis) {
      for (const q of kept) { const d = b.reduce((s, v, i) => s + v * q[i], 0); b = b.map((v, i) => v - d * q[i]); }
      const norm = Math.sqrt(b.reduce((s, v) => s + v * v, 0) || 1);
      b = b.map((v) => v / norm);
      kept.push(b);
      const d = y.reduce((s, v, i) => s + v * b[i], 0);
      y = y.map((v, i) => v - d * b[i]);
    }
    return y.reduce((s, v) => s + v * v, 0) / n;
  };
  let a = low, c = high;
  for (let i = 0; i < 60; i++) {
    const l = a + 0.381966 * (c - a), r = c - 0.381966 * (c - a);
    if (misfit(l) < misfit(r)) c = r; else a = l;
  }
  return 0.5 * (a + c);
}

/** Radial wavefunction resampled onto the shader table (count values from 0 to rmax). */
export function resample({ R, dr }, rmax, count) {
  const out = new Float32Array(count);
  for (let i = 0; i < count; i++) {
    const q = Math.max(rmax * i / (count - 1) / dr - 0.5, 0), j = Math.min(Math.floor(q), R.length - 2);
    out[i] = j + 1 < R.length ? R[j] + Math.min(q - j, 1) * (R[j + 1] - R[j]) : 0;
  }
  return out;
}

function slope(points) {
  const n = points.length, mx = points.reduce((s, p) => s + p[0], 0) / n, my = points.reduce((s, p) => s + p[1], 0) / n;
  let a = 0, b = 0;
  for (const [x, y] of points) { a += (x - mx) * (y - my); b += (x - mx) ** 2; }
  return a / b;
}

export async function runCheck(gpu, check) {
  const t0 = performance.now();
  const r = await check.run(gpu);
  const error = Math.abs(r.got - r.want) / (check.relative ? Math.abs(r.want) : 1);
  return { ...r, error, pass: error <= check.tolerance, seconds: (performance.now() - t0) / 1000 };
}
