/**
 * Barrier shapes for the exact-theory workspace, the current they pass, and the
 * decay of real nuclei. Shared by the window and its worker threads.
 */
import { KIN_ELECTRON, E2, kinNuclear, HBAR } from './units.js';
import { sample, transmission } from './scatter.js';

const slider = (id, label, min, max, value, unit, o = {}) => ({ id, label, min, max, value, unit, digits: 2, step: (max - min) / 400, ...o });
const step = (u, w = 0.008) => 0.5 + 0.5 * Math.tanh(u / w);
const energy = (value, max = 12) => slider('E', 'Electron energy', 0.02, max, value, 'eV', { role: 'energy', digits: 3 });
const bias = (max = 5) => slider('U', 'Voltage across it', 0, max, 0, 'V', { role: 'wave' });
/** Linear voltage drop between a and b. */
const drop = (x, a, b, U) => -U * Math.min(1, Math.max(0, (x - a) / (b - a)));

export const NODES = 13;
const START = [0, 0, 1.2, 4.6, 5.4, 3.4, 2.2, 3.1, 5.8, 6.3, 3.0, 0, 0];

/** Pull of the electron's own image in the two metal faces (eV), which rounds off the corners. */
const image = (x, a, b) => -(E2 / 4) * (1 / Math.max(x - a, 1e-4) + 1 / Math.max(b - x, 1e-4));

export const BARRIERS = {
  wall: {
    name: 'Plain wall', note: 'The textbook rectangle', unit: 'eV', length: 'nm',
    params: [energy(4), slider('V0', 'Height', 0.1, 12, 6, 'eV', { role: 'barrier' }), slider('d', 'Width', 0.03, 1.5, 0.3, 'nm', { role: 'barrier', digits: 3 }), bias(), slider('m', 'Particle mass', 0.05, 4, 1, 'mₑ')],
    second: ['d', 'V0', 'U', 'm'], ends: (v) => [-v.d / 2, v.d / 2],
    V: (v, x) => v.V0 * (step(x + v.d / 2) - step(x - v.d / 2)) + drop(x, -v.d / 2, v.d / 2, v.U), current: true,
  },
  pair: {
    name: 'Two walls', note: 'Resonances and oscillators', unit: 'eV', length: 'nm',
    params: [energy(1.2, 8), slider('V0', 'Height', 0.5, 14, 8, 'eV', { role: 'barrier' }), slider('d', 'Width of each', 0.03, 0.4, 0.09, 'nm', { role: 'barrier', digits: 3 }), slider('well', 'Gap between', 0.15, 1.8, 0.42, 'nm', { role: 'barrier', digits: 3 }), bias(), slider('m', 'Particle mass', 0.05, 4, 1, 'mₑ')],
    second: ['well', 'U', 'd', 'V0'], ends: (v) => [-v.well / 2 - v.d, v.well / 2 + v.d],
    V: (v, x) => { const a = v.well / 2, b = a + v.d; return v.V0 * (step(x + b) - step(x + a) + step(x - a) - step(x - b)) + drop(x, -b, b, v.U); }, current: true,
  },
  gap: {
    name: 'Gap between metals', note: 'Scanning microscopes, flash memory', unit: 'eV', length: 'nm',
    params: [energy(4), slider('phi', 'Work function', 1, 6, 4.5, 'eV', { role: 'barrier' }), slider('d', 'Gap', 0.2, 2, 0.6, 'nm', { role: 'barrier', digits: 3 }), slider('U', 'Voltage across it', 0, 8, 1, 'V', { role: 'wave' })],
    second: ['d', 'U', 'phi'], ends: (v) => [-v.d / 2, v.d / 2], fermi: 4,
    V: (v, x) => { const a = -v.d / 2, b = v.d / 2; return (x > a && x < b ? Math.max(0, 4 + v.phi + image(x, a, b)) : 0) + drop(x, a, b, v.U); }, current: true,
  },
  field: {
    name: 'Strong electric field', note: 'Cold cathodes, electron microscopes', unit: 'eV', length: 'nm',
    params: [energy(4), slider('phi', 'Work function', 1.5, 6, 4.5, 'eV', { role: 'barrier' }), slider('F', 'Electric field', 1.5, 20, 7, 'V/nm', { role: 'wave' })],
    second: ['F', 'phi'], ends: (v) => [0, Math.min(6, (v.phi + 4.5) / v.F + 0.3)], fermi: 4,
    // Metal up to x = 0, then the tilted vacuum level rounded off by the image force.
    V: (v, x) => {
      if (x <= 1e-6) return 0;
      const q = Math.min(x, Math.min(6, (v.phi + 4.5) / v.F + 0.3)), level = 4 + v.phi - v.F * q - E2 / 4 / q;
      return q < 0.12 ? Math.max(0, level) : level;
    },
  },
  hump: {
    name: 'Smooth hill', note: 'Chemical reactions', unit: 'eV', length: 'nm',
    params: [energy(0.3, 2), slider('V0', 'Height', 0.05, 2, 0.45, 'eV', { role: 'barrier' }), slider('d', 'Width', 0.02, 0.4, 0.06, 'nm', { role: 'barrier', digits: 3 }), slider('m', 'Particle mass', 1, 3700, 1836, 'mₑ', { digits: 0 })],
    second: ['d', 'm', 'V0'], ends: (v) => [-4 * v.d, 4 * v.d],
    V: (v, x) => v.V0 / Math.cosh(1.7627 * x / v.d) ** 2,
  },
  own: {
    name: 'Shape it yourself', note: 'Drag the thirteen points', unit: 'eV', length: 'nm', nodes: true,
    params: [energy(2.4), slider('w', 'Total width', 0.4, 4, 1.4, 'nm', { role: 'barrier' }), slider('m', 'Particle mass', 0.05, 4, 1, 'mₑ')],
    second: ['w', 'm'], ends: (v) => [-v.w / 2, v.w / 2], start: START,
    V: (v, x) => {
      const q = (x / v.w + 0.5) * (NODES - 1);
      if (q <= 0 || q >= NODES - 1) return 0;
      const i = Math.floor(q), f = q - i, p = v.nodes, a = p[Math.max(0, i - 1)], b = p[i], c = p[i + 1], d = p[Math.min(NODES - 1, i + 2)];
      return Math.max(0, b + 0.5 * f * (c - a + f * (2 * a - 5 * b + 4 * c - d + f * (3 * (b - c) + d - a))));      // smooth curve through the points
    },
  },
};

export const defaultsOf = (id) => ({ ...Object.fromEntries(BARRIERS[id].params.map((p) => [p.id, p.value])), ...(BARRIERS[id].nodes ? { nodes: [...BARRIERS[id].start] } : {}) });
export const kinOf = (v) => KIN_ELECTRON / (v.m ?? 1);

/** Sampled potential, with flat leads on both sides. */
export function potentialOf(id, v, slices = 900) {
  const b = BARRIERS[id], [x0, x1] = b.ends(v), pad = id === 'field' ? 0.05 : 0.04, f = (x) => b.V(v, x);
  const p = sample(f, x0 - pad, x1 + pad, slices);
  p.left = 0;
  p.right = f(x1 + 5);
  return p;
}

const BOLTZMANN = 8.617333e-5, RICHARDSON = 120.17;      // eV/K, A/(cm² K²)

/** Current density in A/cm² at voltage U (Tsu and Esaki, 1973), room temperature. */
export function currentAt(id, v, U, fermi, kelvin = 300) {
  const pot = potentialOf(id, { ...v, U }, 360), kin = kinOf(v), kT = BOLTZMANN * kelvin, top = fermi + 12 * kT, n = 260;
  const supply = (E) => { const a = (fermi - E) / kT, soft = (q) => (q > 40 ? q : Math.log1p(Math.exp(q))); return soft(a) - soft(a - U / kT); };
  let sum = 0;
  for (let i = 0; i < n; i++) { const E = top * (i + 0.5) / n; sum += transmission(pot, E, kin) * supply(E); }
  return (v.m ?? 1) * RICHARDSON * kelvin / BOLTZMANN * sum * top / n;
}

// ------------------------------------------------------------------ nuclei

const YEAR = 3.15576e7, DAY = 86400;
/** Alpha emitters: name, protons, nucleons, energy released (MeV), measured half-life (s). */
export const NUCLEI = [
  ['Thorium-232', 90, 232, 4.082, 1.405e10 * YEAR], ['Uranium-238', 92, 238, 4.270, 4.468e9 * YEAR], ['Uranium-235', 92, 235, 4.678, 7.04e8 * YEAR],
  ['Uranium-234', 92, 234, 4.858, 2.455e5 * YEAR], ['Thorium-230', 90, 230, 4.770, 7.54e4 * YEAR], ['Plutonium-239', 94, 239, 5.245, 2.411e4 * YEAR],
  ['Radium-226', 88, 226, 4.871, 1600 * YEAR], ['Plutonium-238', 94, 238, 5.593, 87.7 * YEAR], ['Polonium-210', 84, 210, 5.407, 138.38 * DAY],
  ['Curium-242', 96, 242, 6.216, 162.8 * DAY], ['Radon-222', 86, 222, 5.590, 3.8235 * DAY], ['Radium-224', 88, 224, 5.789, 3.63 * DAY],
  ['Polonium-218', 84, 218, 6.115, 185.9], ['Radon-220', 86, 220, 6.405, 55.6], ['Polonium-216', 84, 216, 6.906, 0.145],
  ['Polonium-214', 84, 214, 7.833, 1.637e-4], ['Polonium-212', 84, 212, 8.954, 2.99e-7],
].map(([name, Z, A, Q, half]) => ({ name, Z, A, Q, half }));

/** Gamow's tunnelling estimate of a half-life in seconds; r0 sets the nuclear radius. */
export function halfLife({ Z, A, Q }, r0) {
  const kin = kinNuclear(4.0026 * (A - 4) / A), R = r0 * (Math.cbrt(A - 4) + Math.cbrt(4)), b = 2 * (Z - 2) * E2 / Q, x = R / b;
  const action = 2 * b * Math.sqrt(Q / kin) * (Math.acos(Math.sqrt(x)) - Math.sqrt(x * (1 - x)));
  const speed = 2 * Math.sqrt(kin * Q) / HBAR;                       // fm per 1e-21 s
  return { seconds: Math.LN2 * 2 * R / speed * 1e-21 * Math.exp(action), chance: Math.exp(-action), R, b, tries: speed / (2 * R) * 1e21, kin };
}

/** The one adjustable number: the radius constant that fits all the nuclei best. */
export function fitRadius() {
  let best = 1.2, least = Infinity;
  for (let r = 1.1; r < 1.7; r += 0.001) {
    const e = NUCLEI.reduce((s, n) => s + Math.log10(halfLife(n, r).seconds / n.half) ** 2, 0);
    if (e < least) { least = e; best = r; }
  }
  return { r0: best, error: Math.sqrt(least / NUCLEI.length) };
}

export function sayTime(s) {
  const steps = [[1e-6, 1e-9, 'ns'], [1e-3, 1e-6, 'µs'], [1, 1e-3, 'ms'], [60, 1, 's'], [3600, 60, 'min'], [DAY, 3600, 'h'], [YEAR, DAY, 'days'], [1e4 * YEAR, YEAR, 'years'], [1e6 * YEAR, 1e3 * YEAR, 'thousand years'], [1e9 * YEAR, 1e6 * YEAR, 'million years'], [Infinity, 1e9 * YEAR, 'billion years']];
  const [, unit, word] = steps.find(([limit]) => s < limit);
  const v = s / unit;
  return `${v >= 100 ? v.toFixed(0) : v.toPrecision(3)} ${word}`;
}
