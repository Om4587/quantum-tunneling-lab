/** Tests of the double-precision theory (against closed formulas) and of the GPU engine (against that theory). */
import { Gpu } from '../app/js/gpu/device.js';
import { CHECKS, runCheck, freeFidelity } from '../app/js/verify.js';
import { HBAR, KIN_ELECTRON as KIN } from '../app/js/physics/units.js';
import { sample, scatter, transmission, wkb, times, resonances, wave } from '../app/js/physics/scatter.js';
import { boundStates, radialGround, radialDecay } from '../app/js/physics/bound.js';
import { bessel0, densityAt, scatteringMatrix, strength, waveNumberAt, circleLevels, snap, SHAPES, SURFACE } from '../app/js/physics/corral.js';
import { BARRIERS, NUCLEI, currentAt, defaultsOf, fitRadius, halfLife, potentialOf } from '../app/js/physics/shapes.js';
import { Corral } from '../app/js/gpu/corral.js';
import { EXPERIMENTS, defaults } from '../app/js/physics/experiments.js';
import { Trails } from '../app/js/gpu/trails.js';
import { WaveSolver, readRows } from '../app/js/gpu/solver.js';
import { Analysis } from '../app/js/analysis.js';

const results = [];
const near = (name, got, want, tol) => results.push({ name, got, want, tol, pass: Math.abs(got - want) <= tol });

function theory() {
  // Rectangular barrier: textbook formula below and above the top.
  const V0 = 7, d = 0.2, box = sample((x) => (Math.abs(x) < d / 2 ? V0 : 0), -d / 2, d / 2, 400);
  box.left = box.right = 0;
  for (const E of [1, 5, 6.999, 9.5]) {
    const q2 = (V0 - E) / KIN, q = Math.sqrt(Math.abs(q2)), sh = q2 > 0 ? Math.sinh(q * d) : Math.sin(q * d);
    near(`rectangular barrier T(${E} eV)`, transmission(box, E, KIN), 1 / (1 + V0 ** 2 * sh ** 2 / (4 * E * Math.abs(V0 - E))), 1e-9);
  }
  // Eckart / Pöschl-Teller barrier V0 sech²(x/a), exact for a smooth shape.
  const a = 0.15, U = 6, E = 4, sech = sample((x) => U / Math.cosh(x / a) ** 2, -4, 4, 16000);
  const k = Math.sqrt(E / KIN), s = Math.sinh(Math.PI * k * a) ** 2, c = Math.cosh(Math.PI / 2 * Math.sqrt(4 * U * a * a / KIN - 1)) ** 2;
  near('sech² barrier T(4 eV)', transmission(sech, E, KIN), s / (s + c), 1e-6);
  // Unitarity and step potential.
  const w = scatter(sech, E, KIN);
  near('T + R = 1', w.T + w.R, 1, 1e-10);
  const step = sample((x) => (x > 0 ? -3 : 0), -0.5, 0.5, 1000), k1 = Math.sqrt(2 / KIN), k2 = Math.sqrt(5 / KIN);
  near('potential step', transmission(step, 2, KIN), 4 * k1 * k2 / (k1 + k2) ** 2, 1e-9);
  // WKB tends to the exact exponent for a thick barrier.
  const thick = sample(() => 5, 0, 2, 2000);
  thick.left = thick.right = 0;
  near('thick-barrier exponent', Math.log(transmission(thick, 1, KIN)) / Math.log(wkb(thick, 1, KIN)), 1, 0.03);
  // Dwell time: Buttiker's closed form for a rectangular barrier.
  {
    const Eb = 5, kk = Math.sqrt(Eb / KIN), q = Math.sqrt((V0 - Eb) / KIN), k02 = V0 / KIN;
    const top = 2 * q * d * (q * q - kk * kk) + k02 * Math.sinh(2 * q * d);
    const bottom = 4 * kk * kk * q * q + k02 * k02 * Math.sinh(q * d) ** 2;
    const dwell = HBAR / (2 * KIN) * kk / q * top / bottom;
    const fine = sample(() => V0, -d / 2, d / 2, 4000);
    fine.left = fine.right = 0;
    near('dwell time (fs)', times(fine, Eb, KIN).dwell, dwell, 1e-6);
    // Phase time minus dwell time equals the self-interference term -hbar Im(r)/(k dE/dk).
    const wv = scatter(fine, Eb, KIN), tm = times(fine, Eb, KIN);
    const phaseR = wv.ri;   // r measured at the left face
    near('group delay identity (fs)', tm.group - tm.dwell, -HBAR * phaseR / (2 * Eb), 2e-6);
  }
  // Scattering wave: |ψ|² to the right equals T, current is conserved.
  const psi = wave(sech, E, KIN);
  near('wave amplitude', psi.re[16000] ** 2 + psi.im[16000] ** 2, w.T, 1e-9);
  // Resonance of a double barrier: complex pole against the width of the T(E) peak.
  const dbl = sample((x) => (Math.abs(Math.abs(x) - 0.35) < 0.05 ? 12 : 0), -0.4, 0.4, 3200);
  dbl.left = dbl.right = 0;
  const [r] = resonances(dbl, 0.2, 6, KIN);
  let lo = r.E, hi = r.E;
  while (transmission(dbl, lo, KIN) > 0.5) lo -= r.gamma / 400;
  while (transmission(dbl, hi, KIN) > 0.5) hi += r.gamma / 400;
  near('resonance width / half-maximum width', (hi - lo) / r.gamma, 1, 0.05);
  near('resonance peak transmission', r.peak, 1, 1e-3);
  // Bound states: harmonic oscillator, and hydrogen-like ground states in 2-D and 3-D.
  const K = 5, om = 2 * Math.sqrt(K * KIN);
  boundStates((x) => K * x * x, -3, 3, KIN, 3, 6000).forEach((b, i) => near(`oscillator level ${i}`, b.E, om * (i + 0.5), 2e-4));
  near('2-D oscillator ground state', radialGround((q) => K * q * q, 3, KIN, 2).E, om, 1e-4);
  near('3-D oscillator ground state', radialGround((q) => K * q * q, 3, KIN, 3).E, 1.5 * om, 1e-4);
  // Decay through a spherical shell in 3-D: complex pole against a delta-shell closed form is
  // awkward, so check that the rate does not depend on where the absorber sits.
  const edge = (u) => 0.5 + 0.5 * Math.tanh(u / 0.04), shell = (q) => 9 * edge(q - 0.5) * edge(1 - q);
  const cap = (outer, layer) => (q) => { const z = (q - outer + layer) / layer; return z > 0 ? 6 * z ** 3 : 0; };
  const g0 = radialGround((q) => 9 * edge(q - 0.5), 2, KIN, 3).E;
  const one = radialDecay(shell, cap(8, 5), 8, KIN, 3, g0), two = radialDecay(shell, cap(11, 6), 11, KIN, 3, g0, 28000);
  near('decay lifetime independent of box', one.lifetime / two.lifetime, 1, 5e-3);
}

function surfaceTheory() {
  // Bessel functions against tabulated values.
  near('J0(1)', bessel0(1)[0], 0.7651976866, 1e-7);
  near('Y0(1)', bessel0(1)[1], 0.0882569642, 1e-7);
  near('J0(10)', bessel0(10)[0], -0.2459357645, 1e-7);
  near('Y0(10)', bessel0(10)[1], 0.0556711673, 1e-7);
  // Copper's surface wave at the Fermi level: 2.95 nm measured.
  near('Fermi wavelength on Cu(111) (nm)', 2 * Math.PI / waveNumberAt(0), 2.95, 0.06);
  // One atom: the closed formula 1 + Re(s H²).
  const k = waveNumberAt(0.05), [j, y] = bessel0(k * 2.2);
  near('density beside one atom', densityAt([[0, 0]], 0.05, 0.4, 2.2, 0), 1 + strength(0.4) * (j * j - y * y), 1e-12);
  // Multiple scattering: X must be symmetric and satisfy X = s + s H X.
  const atoms = SHAPES.ellipse.make(20, 5), X = scatteringMatrix(atoms, k, 1), n = atoms.length, s = strength(1);
  let asymmetry = 0, residual = 0;
  for (let i = 0; i < n; i++) for (let q = 0; q < n; q++) {
    asymmetry = Math.max(asymmetry, Math.abs(X[2 * (i * n + q)] - X[2 * (q * n + i)]));
    let re = i === q ? s : 0, im = 0;
    for (let m = 0; m < n; m++) if (m !== i) {
      const [a, b] = bessel0(k * Math.hypot(atoms[i][0] - atoms[m][0], atoms[i][1] - atoms[m][1])), o = 2 * (m * n + q);
      re += s * (a * X[o] - b * X[o + 1]);
      im += s * (a * X[o + 1] + b * X[o]);
    }
    residual = Math.max(residual, Math.hypot(re - X[2 * (i * n + q)], im - X[2 * (i * n + q) + 1]));
  }
  near('scattering matrix is symmetric', asymmetry, 0, 1e-12);
  near('scattering equation holds', residual, 0, 1e-12);
  // The 1993 corral: levels at the centre against a perfectly hard circle.
  const ring = SHAPES.circle.make(48, 7.13).map(snap), hard = circleLevels(7.13).slice(0, 4);
  hard.forEach((E, i) => {
    let best = 0, at = 0;
    for (let e = E - 0.03; e < E + 0.03; e += 0.0004) { const d = e > SURFACE.bottom + 0.001 ? densityAt(ring, e, 1, 0, 0) : 0; if (d > best) { best = d; at = e; } }
    near(`corral level ${i + 1} above the band edge (eV)`, at - SURFACE.bottom, E - SURFACE.bottom, 0.04 * (E - SURFACE.bottom) + 0.002);
  });
  // Current without a barrier has a closed form at low temperature: A/k² (Ef U - U²/2).
  const free = currentAt('wall', { ...defaultsOf('wall'), V0: 1e-9, d: 0.03 }, 0.01, 1, 30), kB = 8.617333e-5;
  near('ballistic current / closed form', free / (120.17 / kB ** 2 * (0.01 - 0.00005)), 1, 0.01);
  // Resonant current falls again beyond its peak (negative resistance).
  const v = { ...defaultsOf('pair'), V0: 10, d: 0.12 }, iv = Array.from({ length: 40 }, (_, i) => currentAt('pair', v, 0.1 + i * 0.1, 0.6));
  const top = iv.indexOf(Math.max(...iv.slice(0, 30)));
  near('double barrier: valley below peak', Math.min(...iv.slice(top, top + 12)) / iv[top] < 0.7 ? 1 : 0, 1, 0);
  // Every shape gives a sane potential and transmission.
  for (const id of Object.keys(BARRIERS)) {
    const w = defaultsOf(id), T = transmission(potentialOf(id, w), w.E, KIN / (w.m ?? 1));
    near(`${id}: transmission is a probability`, T >= 0 && T <= 1 + 1e-9 ? 1 : 0, 1, 0);
  }
  // Seventeen nuclei with one adjusted radius.
  const fit = fitRadius();
  near('nuclear radius constant (fm)', fit.r0, 1.2, 0.12);
  near('half-lives: typical error (powers of ten)', fit.error, 0.6, 0.15);
  near('polonium-212 log half-life', Math.log10(halfLife(NUCLEI[16], fit.r0).seconds), Math.log10(NUCLEI[16].half), 1);
}

/** Run an experiment the way the app does and hand back its measurements. */
async function play(gpu, id, dims, changes = {}, { until = 1, quality = 'standard', chunk = 12, paths = 0 } = {}) {
  const x = EXPERIMENTS.find((e) => e.id === id), v = { ...defaults(x, dims), ...changes }, s = x.setup(v, dims, quality);
  const h = s.box.map((b, a) => (s.n[a] > 1 ? b / s.n[a] : 1)), w = await WaveSolver.create(gpu, { n: s.n, h, kin: s.kin, hbar: HBAR });
  await w.setExperiment(x.code);
  w.setTimeStep(s.dt);
  w.setParams(s.P);
  if (s.table) w.setTable(s.table);
  w.rebuildPotential();
  if (s.wobble || s.field || s.nonlinear) w.drive = (t) => ({ scale: s.wobble?.(t) ?? 1, field: s.field?.(t), nonlinear: (s.nonlinear ?? 0) / w.volume });
  w.reset();
  const a = new Analysis(x, s, w), look = async () => { const e = gpu.device.createCommandEncoder(); w.measure(e); gpu.submit(e); return readRows(await gpu.read(w.rows), s.n[0]); };
  const first = await look();
  a.push(first, 0);
  let trails = null, options = null;
  if (paths) {
    trails = await Trails.create(gpu, { frame: gpu.uniform('frame', 256) }, w, { count: paths, length: 4 });
    options = { wall: s.wall ?? 0, speed: 2 * s.kin * s.k0 / HBAR, world: 1, peak: first.peak, edge: 0.95 };
    trails.reset(options);
  }
  const end = until * (Number.isFinite(s.duration) ? s.duration : s.exact.period);
  while (w.time < end) {
    const e = gpu.device.createCommandEncoder();
    w.advance(e, chunk);
    if (trails) trails.advance(e, chunk * s.dt, options);
    w.measure(e);
    gpu.submit(e);
    a.push(readRows(await gpu.read(w.rows), s.n[0]), w.time);
  }
  let through = null;
  if (trails) { const t = new Uint32Array((await gpu.read(trails.tally)).buffer); through = (t[1] + t[3]) / paths; trails.destroy(); }
  w.destroy();
  return { ...a.now, setup: s, analysis: a, through };
}

const RUNS = {
  corral: async (gpu) => {
    const atoms = SHAPES.circle.make(48, 7.13).map(snap), c = await Corral.create(gpu, 256), view = 21;
    c.update({ atoms, energy: 0.01, dark: 1, tip: [0, 0], waves: false });
    const e = gpu.device.createCommandEncoder();
    c.encode(e, { view, tip: [0, 0], waves: false, clock: 0, relief: 1, bump: 1, grabbed: -1, glow: 0 });
    gpu.submit(e);
    const map = await gpu.read(c.density);
    let worst = 0;
    for (const [i, j] of [[128, 128], [140, 90], [60, 200], [100, 131], [20, 20]]) {
      const x = ((i + 0.5) / 256 - 0.5) * view, y = ((j + 0.5) / 256 - 0.5) * view;
      worst = Math.max(worst, Math.abs(map[i + 256 * j] - densityAt(atoms, 0.01, 1, x, y)));
    }
    c.destroy();
    near('microscope image against double precision', worst, 0, 2e-3);
  },
  paths: async (gpu) => {
    const r = await play(gpu, 'barrier', 2, {}, { until: 0.75, paths: 12000, chunk: 6 });
    near('trajectories through / wave through', r.through / r.right, 1, 0.05);
    near('app measurement against theory', r.right, r.setup.exact.packet, 0.002);
  },
  slanted: async (gpu) => {
    const r = await play(gpu, 'barrier', 2, { angle: 25, V0: 5 }, { until: 0.9 });
    near('slanted arrival against theory', r.right, r.setup.exact.packet, 0.003);
  },
  heavy: async (gpu) => {
    const r = await play(gpu, 'barrier', 2, { mass: 2 }, { until: 0.9 });
    near('double mass against theory', r.right, r.setup.exact.packet, 0.003);
  },
  pair: async (gpu) => {
    const f = await play(gpu, 'pair', 2, {}, { until: 0.8 }), b = await play(gpu, 'pair', 2, { kind: 'Bosons' }, { until: 0.8 }), d = await play(gpu, 'pair', 2, { kind: 'Distinguishable' }, { until: 0.8 });
    near('fermions leave on opposite sides', f.right, 1, 0.02);
    near('bosons leave together', b.left, 1, 0.02);
    near('distinguishable particles toss coins', d.right, 0.5, 0.01);
  },
  resonant: async (gpu) => {
    const r = await play(gpu, 'resonant', 2, {}, { until: 1.25, chunk: 24 }), m = r.analysis.measuredSpectrum();
    near('app resonance against theory', r.right, r.setup.exact.packet, 0.006);
    const E = r.setup.exact.levels[0].E, p = m.points.reduce((a, q) => (Math.abs(q[0] - E) < Math.abs(a[0] - E) ? q : a));
    // On the steep flank of a resonance 0.06 is an energy error of about 10 meV.
    near('measured spectrum on the resonance', p[1], r.setup.exact.at(p[0]), 0.06);
  },
  volume: async (gpu) => {
    const r = await play(gpu, 'barrier', 3, {}, { until: 0.85, chunk: 20 });
    near('3-D view: barrier against theory', r.right, r.setup.exact.packet, 0.003);
  },
  calm: async (gpu) => {
    const r = await play(gpu, 'shaken', 2, { swing: 0 }, { until: 0.9, chunk: 24 });
    near('shaken barrier at rest against theory', r.right, r.setup.exact.packet, 0.003);
  },
  longest: async (gpu) => {          // the least comfortable settings the sliders allow
    const r = await play(gpu, 'barrier', 2, { sigma: 1, d: 0.3, E: 2.5 }, { until: 1.1, chunk: 24 });
    near('longest packet against theory', r.right, r.setup.exact.packet, 0.003);
  },
  wells: async (gpu) => {
    const r = await play(gpu, 'wells', 2, {}, { until: 1.05, chunk: 60 });
    near('app swing time / exact', r.analysis.fit.period / r.setup.exact.period, 1, 0.01);
  },
};

const GRIDS = [[64, 1, 32], [128, 1, 64], [256, 1, 128], [512, 1, 64], [1024, 1, 128], [2048, 1, 64], [64, 128, 32], [128, 64, 256]];

/** Parts can run side by side: "theory", "waves", or the index of one check. */
export async function runPart(part, progress) {
  const step = async (name, work) => {
    const t0 = performance.now();
    progress(name);
    const r = await work();
    return { r, seconds: (performance.now() - t0) / 1000 };
  };
  if (part === 'theory') {
    await step('theory', theory);
    await step('surface, currents, nuclei', surfaceTheory);
    return { gpu: 'not used', results, errors: [] };
  }
  const gpu = await Gpu.open();
  if (part === 'waves') {
    for (const n of GRIDS) {
      const label = n.filter((q) => q > 1).join(' x ');
      const { r, seconds } = await step(label, () => freeFidelity(gpu, n));
      near(`free wave on ${label}: 1 - overlap`, r.infidelity, 0, 3e-5);
      results[results.length - 1].seconds = seconds;
    }
  } else if (RUNS[part]) {
    const { seconds } = await step(part, () => RUNS[part](gpu));
    results[results.length - 1].seconds = seconds;
  } else {
    const c = CHECKS[+part];
    const { r } = await step(c.name, () => runCheck(gpu, c));
    results.push({ name: c.name, got: r.got, want: r.want, tol: c.tolerance, relative: c.relative, pass: r.pass, seconds: r.seconds, extra: r.extra });
  }
  return { gpu: gpu.name, results, errors: gpu.errors };
}
export const PARTS = ['theory', 'waves', ...Object.keys(RUNS), ...CHECKS.map((_, i) => String(i))];