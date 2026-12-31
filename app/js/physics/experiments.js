/**
 * The experiments. Each one describes its controls and turns their values into a
 * grid, a potential, a starting wave, and the exact results to compare with.
 *
 * setup(v, dims, quality) returns:
 *   n, box, kin, dt          grid, box size, hbar²/2m, time step
 *   P, table                 numbers for the shader (vec4 array, lookup table)
 *   energy, k0               particle energy and wave number, for scales and colours
 *   V(x)                     the potential along the axis, for charts and exact theory
 *   exact                    lazily evaluated reference values
 *   duration                 time after which a looping run starts again
 *   drive(t)                 time dependence, if any
 */
import { HBAR, kinElectron, kinChip, kinNuclear, waveNumber, speed, AU, laserField, photonEnergy, E2 } from './units.js';
import { sample, packetTransmission, transmission, resonances, times, wkb } from './scatter.js';
import { boundStates, radialGround, radialDecay } from './bound.js';
import { TABLE } from '../gpu/solver.js';

const tanhEdge = (u, w) => 0.5 + 0.5 * Math.tanh(u / w);

/** Exact results can be costly, so each getter runs once, when first read. */
function lazy(source) {
  const out = {};
  for (const [name, d] of Object.entries(Object.getOwnPropertyDescriptors(source))) {
    if (!d.get) { out[name] = d.value; continue; }
    let value, known = false;
    Object.defineProperty(out, name, { enumerable: true, get() {
      if (!known) { value = d.get.call(out); known = true; }
      return value;
    } });
  }
  return out;
}
const deg = Math.PI / 180;

/** Slider description. role ties a control to its colour: energy, barrier, wave, or none. */
const slider = (id, label, min, max, value, unit, o = {}) => ({ type: 'slider', id, label, min, max, value, unit, step: (max - min) / 400, digits: 2, ...o });
const choice = (id, label, options, value, o = {}) => ({ type: 'choice', id, label, options, value, ...o });

/** Grid refinement along x, y and z. In 3-D, "high" refines the direction of travel first. */
const GRIDS = {
  2: { draft: [0.5, 1, 0.5], standard: [1, 1, 1], high: [2, 1, 2], ultra: [4, 1, 4] },
  3: { draft: [0.5, 0.5, 0.5], standard: [1, 1, 1], high: [2, 1, 1], ultra: [2, 2, 2] },
};
function scaled(n, dims, quality) {
  const out = n.map((m, a) => (m === 1 ? 1 : Math.min(4096, Math.max(32, m * GRIDS[dims][quality][a]))));
  while (out[0] * out[1] * out[2] > 1 << 25) { if (out[1] > 1) out[1] /= 2; else out[0] /= 2; out[2] /= 2; }
  return out;
}

/** A control as it applies in 2 or 3 dimensions (some ranges depend on the size of the box). */
export function resolve(p, dims) {
  const pick = (q) => (q !== null && typeof q === 'object' && !Array.isArray(q) ? q[dims] : q);
  return p.type === 'slider' ? { ...p, min: pick(p.min), max: pick(p.max), value: pick(p.value) } : p;
}

// ------------------------------------------------------------ flat barriers

/** WGSL for everything whose potential depends on x alone. */
const FLAT = /* wgsl */`
// P[0] start, P[1] momentum, P[2] widths and tilt, P[3] height, width, edge, count,
// P[4] spacing, absorber thickness along x and sideways, half length, P[5] half width, wall.
fn potential(r: vec3f) -> f32 {
  var v = 0.0;
  for (var i = 0.0; i < P[3].w; i += 1.0) { v += slab(r.x, (i - 0.5 * (P[3].w - 1.0)) * P[4].x, P[3].y, P[3].z); }
  return P[3].x * v;
}
fn absorber(r: vec3f) -> f32 {        // sideways only where a slanted packet leaves
  return absorb(abs(r.x) - (P[4].w - P[4].y), P[4].y) + absorb(r.z - (P[5].x - P[4].z), P[4].z);
}
fn initial(r: vec3f) -> vec2f {
  let d = r - P[0].xyz;
  let u = vec3f(rotated(d.xz, -P[2].w), d.y).xzy / P[2].xyz;
  let a = dot(P[1].xyz, d);
  return exp(-0.25 * dot(u, u)) * vec2f(cos(a), sin(a));
}
fn region(r: vec3f) -> u32 { return select(select(1u, 0u, r.x < -P[5].y), 2u, r.x > P[5].y); }
`;

/** Shared by the flat-barrier experiments. `shape` gives the grid and packet for each dimension. */
function flat(v, dims, quality, shape) {
  const s = shape[dims], n = scaled(s.n, dims, quality), kin = kinElectron(v.mass ?? 1);
  const h = s.box.map((b, a) => (n[a] > 1 ? b / n[a] : 1));
  const count = v.count ?? 1, spacing = (v.well ?? 0) + v.d;
  const edge = Math.max(0.018, 0.7 * h[0]), wall = ((count - 1) * spacing + v.d) / 2;
  const angle = (v.angle ?? 0) * deg, k0 = waveNumber(v.E, kin), layer = s.layer, side = angle ? s.side : 0;
  // The packet must start clear of both the barrier and the absorbing edge.
  const room = s.box[0] / 2 - layer, sigma = Math.min(v.sigma, (room - wall) / 5.6);
  const x0 = -Math.min(Math.max(s.start, wall + 3 * sigma), room - 2.6 * sigma);
  const V = (x) => {
    let sum = 0;
    for (let i = 0; i < count; i++) {
      const q = x - (i - (count - 1) / 2) * spacing;
      sum += tanhEdge(q + v.d / 2, edge) - tanhEdge(q - v.d / 2, edge);
    }
    return v.V0 * sum;
  };
  const half = s.box[0] / 2, inner = half - layer;
  const pot = sample(V, -inner, inner, 5000), near = sample(V, -wall - 5 * edge, wall + 5 * edge, 3000);
  const kx = k0 * Math.cos(angle);
  const spread = Math.hypot(Math.cos(angle) / (2 * sigma), Math.sin(angle) / (2 * s.across));
  const vx = speed(kx, kin), slow = speed(Math.max(0.35 * k0, kx - 2 * spread), kin);
  const beam = v.source === 'Beam';
  const rate = 2 * kin / HBAR;
  return {
    n, box: s.box, kin, dt: Math.min(s.dt, 0.028 * HBAR / Math.max(v.E, 0.6 * v.V0, 1)), energy: v.E, k0, V, potential: pot,
    reference: Math.max(v.V0, 0.5), iso: 0.5, wall, angle, sigma, spread, kx, start: x0, layer, beam,
    P: [x0, 0, x0 * Math.tan(angle), 0, kx, 0, k0 * Math.sin(angle), 0, sigma, s.across, s.across, angle,
      v.V0, v.d, edge, count, spacing, layer, side, half, s.box[2] / 2, wall],
    boxes: Array.from({ length: count }, (_, i) => { const c = (i - (count - 1) / 2) * spacing; return [c - v.d / 2, c + v.d / 2]; }),
    duration: beam ? Infinity : (-x0 + half) / slow,
    beamWave: beam && {
      k: [kx, 0, k0 * Math.sin(angle)], waist: s.across * 2.6, focus: 0, ramp: 1.2 * sigma / vx, amp: 1,
      // Incoming probability per unit time for unit amplitude: speed x cross-section.
      flux: rate * kx * (dims === 3 ? Math.PI * (s.across * 2.6) ** 2 / 2 : Math.sqrt(Math.PI / 2) * s.across * 2.6),
    },
    exact: lazy({
      get packet() { return packetTransmission(pot, kx, spread, kin); },
      get plane() { return transmission(near, kin * kx * kx, kin); },
      get wkb() { return wkb(near, kin * kx * kx, kin); },
      get times() { return times(near, kin * kx * kx, kin); },
      get levels() { return count > 1 ? resonances(near, 0.02 * v.V0, 0.98 * v.V0, kin) : []; },
      at: (E) => transmission(near, E, kin), wkbAt: (E) => wkb(near, E, kin), near,
    }),
  };
}

const barrier = {
  id: 'barrier', name: 'Single barrier', short: 'The textbook case, solved live', dims: [3, 2], units: 'atomic', kind: 'flat',
  about: 'An electron meets a wall it does not have the energy to climb. Classically it always bounces back. Its wave does not stop at the wall, it fades inside it, and what is left on the far side is the chance of finding the electron there.',
  params: [
    slider('E', 'Electron energy', 0.5, 10, 4, 'eV', { role: 'energy' }),
    slider('V0', 'Barrier height', 0, 14, 5.5, 'eV', { role: 'barrier' }),
    slider('d', 'Barrier width', 0.04, 0.8, 0.2, 'nm', { role: 'barrier', digits: 3 }),
    slider('sigma', 'Packet length', 0.25, { 2: 1, 3: 0.48 }, { 2: 0.7, 3: 0.42 }, 'nm', { role: 'wave' }),
    slider('angle', 'Angle of arrival', 0, 40, 0, '°', { digits: 0 }),
    slider('mass', 'Particle mass', 0.5, 3, 1, 'mₑ'),
    choice('source', 'Source', ['Pulse', 'Beam'], 'Pulse'),
  ],
  tries: [
    { label: 'Half the width', set: (v) => ({ d: v.d / 2 }) },
    { label: 'Double the mass', set: () => ({ mass: 2 }) },
    { label: 'Energy just above the wall', set: (v) => ({ E: v.V0 * 1.08 }) },
    { label: 'Steady beam', set: () => ({ source: 'Beam' }) },
  ],
  setup: (v, dims, q) => flat(v, dims, q, {
    3: { n: [256, 128, 128], box: [7.2, 3.6, 3.6], across: 0.45, start: 1.75, layer: 0.8, side: 0.4, dt: 0.0035 },
    2: { n: [1024, 1, 512], box: [14.4, 1, 7.2], across: 0.75, start: 3.2, layer: 1.2, side: 0.8, dt: 0.0035 },
  }),
  code: FLAT,
};

const resonant = {
  id: 'resonant', name: 'Resonant tunneling', short: 'Two walls let through more than one', dims: [2, 3], units: 'atomic', kind: 'flat',
  about: 'Two barriers in a row trap a standing wave between them. When the electron’s energy matches that trapped level, reflections cancel and it passes almost freely, although either wall alone would stop most of it. Fast electronic oscillators are built on this.',
  params: [
    slider('E', 'Electron energy', 0.3, 8, 1.2, 'eV', { role: 'energy', digits: 3 }),
    slider('V0', 'Barrier height', 1, 14, 8, 'eV', { role: 'barrier' }),
    slider('d', 'Barrier width', 0.05, 0.3, 0.08, 'nm', { role: 'barrier', digits: 3 }),
    slider('well', 'Gap between barriers', 0.2, 1.4, 0.4, 'nm', { role: 'barrier', digits: 3 }),
    slider('count', 'Number of barriers', 1, 8, 2, '', { step: 1, digits: 0, role: 'barrier' }),
    slider('sigma', 'Packet length', 0.5, { 2: 2.2, 3: 1.18 }, { 2: 1.9, 3: 1.15 }, 'nm', { role: 'wave' }),
    choice('source', 'Source', ['Pulse', 'Beam'], 'Pulse'),
  ],
  tries: [
    { label: 'Tune to the resonance', set: (v, s) => { const l = s.exact.levels; return l.length ? { E: l.reduce((a, b) => (Math.abs(b.E - v.E) < Math.abs(a.E - v.E) ? b : a)).E } : {}; } },
    { label: 'Steady beam: watch it fill', set: () => ({ source: 'Beam' }) },
    { label: 'Miss by 0.6 eV', set: (v) => ({ E: v.E + 0.6 }) },
    { label: 'Six barriers: energy bands', set: () => ({ count: 6, E: 1.2 }) },
  ],
  setup: (v, dims, q) => flat(v, dims, q, {
    2: { n: [2048, 1, 512], box: [28.672, 1, 10.24], across: 1.3, start: 5, layer: 1.7, side: 1, dt: 0.005 },
    // Sideways the wave is broad and smooth, so 64 cells are plenty there.
    3: { n: [512, 64, 64], box: [16.384, 7.68, 7.68], across: 1.05, start: 3.6, layer: 1.3, side: 0.8, dt: 0.007 },
  }),
  code: FLAT,
};

const shaken = {
  id: 'shaken', name: 'Shaken barrier', short: 'Tunneling with borrowed photons', dims: [2, 3], units: 'atomic', kind: 'flat', spectrum: true,
  about: 'The barrier’s height oscillates, as it would under a strong light wave. The electron can now pick up or give away whole photons on its way through, so it comes out with its old energy plus or minus steps of the photon energy.',
  params: [
    slider('E', 'Electron energy', 1, 10, 4, 'eV', { role: 'energy' }),
    slider('V0', 'Mean barrier height', 1, 14, 6.5, 'eV', { role: 'barrier' }),
    slider('d', 'Barrier width', 0.05, 0.5, 0.18, 'nm', { role: 'barrier', digits: 3 }),
    slider('swing', 'Shaking strength', 0, 0.9, 0.55, '', { role: 'barrier' }),
    slider('photon', 'Photon energy', 0.4, 5, 1.6, 'eV', { role: 'wave' }),
    slider('sigma', 'Packet length', 0.5, { 2: 1.9, 3: 0.9 }, { 2: 1.5, 3: 0.85 }, 'nm', { role: 'wave' }),
    choice('source', 'Source', ['Pulse', 'Beam'], 'Pulse'),
  ],
  tries: [
    { label: 'Stop shaking', set: () => ({ swing: 0 }) },
    { label: 'Bigger photons', set: () => ({ photon: 3 }) },
    { label: 'Steady beam', set: () => ({ source: 'Beam' }) },
  ],
  setup: (v, dims, q) => {
    const s = flat(v, dims, q, {
      2: { n: [2048, 1, 512], box: [24.576, 1, 8.192], across: 1.0, start: 4.8, layer: 1.4, side: 0.9, dt: 0.0035 },
      3: { n: [256, 128, 128], box: [12.8, 6.4, 6.4], across: 0.8, start: 2.8, layer: 1.2, side: 0.7, dt: 0.0045 },
    });
    return { ...s, photon: v.photon, wobble: (t) => 1 + v.swing * Math.cos(v.photon * t / HBAR) };
  },
  code: FLAT,
};

// ------------------------------------------------------------ alpha decay

const alpha = {
  id: 'alpha', name: 'Alpha decay', short: 'How a nucleus leaks', dims: [3, 2], units: 'nuclear', kind: 'decay',
  look: { 3: { cut: 0.5, bright: 14 }, 2: { bright: 1.3 } }, pose: { 3: { yaw: -0.5, pitch: 0.26, distance: 3.2 }, 2: { yaw: -0.5, pitch: 0.58, distance: 3 } },
  about: 'An alpha particle rattles inside a nucleus, held in by a wall of electric repulsion. Each time it hits the wall there is a small chance it leaks out. This is why uranium is radioactive. The wall here is lowered so that the leak takes 10⁻²⁰ seconds rather than billions of years.',
  params: [
    slider('E', 'Particle energy', 4, 12, 8, 'MeV', { role: 'energy' }),
    slider('B', 'Top of the barrier', 8, 26, 11.2, 'MeV', { role: 'barrier' }),
    slider('R', 'Nuclear radius', 3, 7, 5, 'fm', { role: 'barrier' }),
  ],
  tries: [
    { label: 'Raise the wall by 1 MeV', set: (v) => ({ B: v.B + 1 }) },
    { label: 'More energy, faster leak', set: (v) => ({ E: Math.min(v.E + 1, v.B - 1) }) },
  ],
  setup(v, dims, quality) {
    const kin = kinNuclear(3.93), n = scaled(dims === 3 ? [128, 128, 128] : [512, 1, 512], dims, quality);
    const L = dims === 3 ? 60 : 76, h = L / n[0], w = Math.max(0.35, 0.8 * h), layer = 0.3 * L / 2, outer = L / 2 * 0.985;
    const edge = (r) => tanhEdge(r - v.R, w), coulomb = (r) => v.B * v.R / Math.max(r, 0.6 * v.R);
    // Shift the floor of the well until the trapped level sits at the requested energy.
    let floor = v.E - 1.5, state;
    for (let i = 0; i < 6; i++) {
      state = radialGround((r) => (r < v.R * 1.02 ? floor * (1 - edge(r)) + edge(r) * coulomb(r) : Math.max(v.B * edge(r), v.B * 0.97)), v.R + 7, kin, dims, 2500);
      floor += v.E - state.E;
    }
    const V = (r) => floor * (1 - edge(r)) + edge(r) * coulomb(r);
    const c = 2.62206, W = (r) => {
      const d = r - (outer - layer);
      if (d <= 0) return 0;
      const kmin = c / (0.4 * layer), z = Math.min(c * d / layer, c - 0.02);
      return kin * kmin ** 2 * (0.112449 * z - 0.00828735 * z ** 3 + 4 / (c - z) ** 2 - 4 / (c + z) ** 2);
    };
    const table = new Float32Array(TABLE), rmax = v.R + 7, count = 4096;
    for (let i = 0; i < count; i++) {
      const q = Math.max(rmax * i / (count - 1) / state.dr - 0.5, 0), j = Math.min(Math.floor(q), state.R.length - 2);
      table[i] = state.R[j] + Math.min(q - j, 1) * (state.R[j + 1] - state.R[j]);
    }
    const rim = v.B * v.R / v.E;                       // where the particle is free again
    return {
      n, box: n.map((m) => (m > 1 ? L : 1)), kin, dt: dims === 3 ? 0.004 : 0.003, energy: v.E, k0: waveNumber(v.E, kin), V: (x) => V(Math.abs(x)),
      // Glass marks the forbidden zone, where the wall is higher than the particle's energy.
      reference: v.B, iso: v.E / v.B, wall: rim, radial: true, rim, table, layer, boost: dims === 3 ? 260 : 40, floor: 0.03,
      P: [floor, v.B, v.R, w, outer - layer, layer, rim, (count - 1) / rmax],
      get duration() { return Math.min(2.6 * this.exact.lifetime, 60); },
      exact: lazy({
        get decay() { return radialDecay(V, W, outer, kin, dims, v.E, 9000); },
        get lifetime() { return this.decay.lifetime; },
        // Gamow's estimate: attempts per second times the chance of getting through.
        get gamow() {
          let action = 0;
          const m = 4000, a = v.R, b = rim;
          for (let i = 0; i < m; i++) { const r = a + (i + 0.5) * (b - a) / m; action += Math.sqrt(Math.max(coulomb(r) - v.E, 0) / kin) * (b - a) / m; }
          return 2 * v.R / speed(waveNumber(v.E - floor, kin), kin) * Math.exp(2 * action);
        },
      }),
    };
  },
  code: /* wgsl */`
// P[0] floor, top, radius, edge; P[1] absorber start, thickness, outer turning point, table scale
fn potential(r: vec3f) -> f32 {
  let q = length(r); let s = edge(q - P[0].z, P[0].w);
  return P[0].x * (1.0 - s) + s * P[0].y * P[0].z / max(q, 0.6 * P[0].z);
}
fn absorber(r: vec3f) -> f32 { return absorb(length(r) - P[1].x, P[1].y); }
fn initial(r: vec3f) -> vec2f { return vec2f(lookup(0u, 4096u, length(r) * P[1].w), 0.0); }
fn region(r: vec3f) -> u32 { return select(1u, 0u, length(r) < P[1].z); }
`,
};

// ------------------------------------------------------------ microscope tip

const tip = {
  id: 'tip', name: 'Microscope tip', short: 'How we see single atoms', dims: [3, 2], units: 'atomic', kind: 'gap',
  look: { 3: { bright: 9, crest: 0.8 }, 2: { bright: 0.9 } },
  about: 'A metal needle hangs a fraction of a nanometre above a surface. Electrons cannot fly across the empty gap, but they tunnel, and the current falls about tenfold for every extra tenth of a nanometre. Scanning tunneling microscopes feel single atoms this way.',
  params: [
    slider('gap', 'Gap', 0.06, 0.5, 0.16, 'nm', { role: 'barrier', digits: 3 }),
    slider('phi', 'Work function', 1.5, 6, 4.5, 'eV', { role: 'barrier' }),
    slider('E', 'Electron energy', 2, 7, 4, 'eV', { role: 'energy' }),
    slider('bias', 'Voltage', 0, 3, 0.5, 'V', { role: 'energy' }),
    slider('apex', 'Tip sharpness (radius)', 0.1, 0.8, 0.3, 'nm'),
    slider('shift', 'Tip position', -0.3, 0.3, 0, 'nm', { digits: 3 }),
  ],
  tries: [
    { label: '0.1 nm further away', set: (v) => ({ gap: v.gap + 0.1 }) },
    { label: 'Hover between two atoms', set: () => ({ shift: 0.15 }) },
    { label: 'Blunt tip', set: () => ({ apex: 0.8 }) },
  ],
  setup(v, dims, quality) {
    const kin = kinElectron(1), n = scaled(dims === 3 ? [256, 128, 128] : [1024, 1, 512], dims, quality);
    const box = dims === 3 ? [7.2, 3.6, 3.6] : [9.6, 1, 4.8], h = box[0] / n[0], k0 = waveNumber(v.E, kin);
    const w = Math.max(0.02, 0.75 * h), top = v.E + v.phi, layer = 0.75, x0 = dims === 3 ? -1.9 : -2.6, shank = 0.72;
    const V = (x) => {
      const a = tanhEdge(-v.gap / 2 - x, w), b = tanhEdge(x - v.gap / 2 + 0.05, w);
      const drop = v.bias * Math.min(Math.max((x + v.gap / 2) / v.gap, 0), 1);
      return (1 - a - b) * (top - drop) - b * v.bias;
    };
    const near = sample(V, -0.8, 0.8, 4000), kappa = Math.sqrt(v.phi / kin);
    return {
      n, box, kin, dt: 0.0032, energy: v.E, k0, V, potential: near, reference: top, iso: 0.5 * v.E / top + 0.25, invert: true,
      wall: v.gap / 2, boost: 30, floor: 0.03, layer, sigma: 0.36, start: x0,
      P: [x0, 0, 0, v.gap, k0, w, top, v.bias, 0.36, shank * 0.42, shank, v.apex, box[0] / 2, layer, box[2] / 2, 0.45, v.shift, 0.3, 0.05, 0],
      duration: (box[0] / 2 - x0 + 1.5) / speed(k0, kin),
      exact: lazy({
        get packet() { return packetTransmission(near, k0, 1 / 0.72, kin); },
        perTenth: Math.exp(2 * kappa * 0.1), near, at: (E) => transmission(near, E, kin), wkbAt: (E) => wkb(near, E, kin), levels: [],
      }),
    };
  },
  code: /* wgsl */`
// P[0] start x, -, -, gap; P[1] k0, edge, vacuum level, bias; P[2] length, width, shank, apex radius;
// P[3] half length, absorber, half width, side absorber; P[4] tip shift, atom spacing, atom height
fn metalTip(r: vec3f) -> f32 {
  let back = -0.5 * P[0].w - r.x;                           // distance behind the apex
  let across = length(r.yz - vec2f(0.0, P[4].x));
  let radius = min(P[2].z, sqrt(max(2.0 * P[2].w * max(back, 0.0) + 0.02 * back * back, 0.0)));
  return edge(back, P[1].y) * edge(radius - across, P[1].y);
}
fn metalSample(r: vec3f) -> f32 {
  let a = 6.2831853 / P[4].y;
  let atoms = P[4].z * (0.5 + 0.5 * cos(a * r.z)) * (0.5 + 0.5 * cos(a * r.y));   // a square lattice of bumps
  return edge(r.x - 0.5 * P[0].w + atoms, P[1].y);
}
fn potential(r: vec3f) -> f32 {
  let a = metalTip(r); let b = metalSample(r);
  let drop = P[1].w * clamp((r.x + 0.5 * P[0].w) / P[0].w, 0.0, 1.0);
  return max(1.0 - a - b, 0.0) * (P[1].z - drop) - b * P[1].w;
}
fn absorber(r: vec3f) -> f32 {
  let side = select(0.0, 1.0, r.x > 0.5 * P[0].w);
  return absorb(abs(r.x) - (P[3].x - P[3].y), P[3].y)
    + side * (absorb(abs(r.z) - (P[3].z - P[3].w), P[3].w) + absorb(abs(r.y) - (P[3].z - P[3].w), P[3].w));
}
fn initial(r: vec3f) -> vec2f {
  let u = vec3f(r.x - P[0].x, r.y, r.z - P[4].x) / vec3f(P[2].x, P[2].y, P[2].y);
  let a = P[1].x * r.x;
  return exp(-0.25 * dot(u, u)) * vec2f(cos(a), sin(a));
}
fn region(r: vec3f) -> u32 { return select(select(1u, 0u, r.x < -0.5 * P[0].w), 2u, r.x > 0.5 * P[0].w); }
`,
};

// ------------------------------------------------------------ attoclock

const atto = {
  id: 'atto', name: 'Attoclock', short: 'Is tunneling instantaneous?', dims: [2], units: 'atomic', kind: 'laser',
  look: { 2: { bright: 2.2, height: 0.12, crest: 0.45 } }, pose: { 2: { yaw: -0.5, pitch: 0.68, distance: 3.05 } },
  about: 'A laser pulse whose electric field turns like a clock hand bends the atom’s grip until the electron tunnels out. The direction it flies off records when it left, to a few billionths of a billionth of a second. Switch off the atom’s long-range pull and the hand points almost to zero: tunneling takes no measurable time.',
  params: [
    slider('I', 'Laser intensity', 0.4, 4, 2.4, '10¹⁴ W/cm²', { role: 'energy' }),
    slider('lambda', 'Wavelength', 400, 1000, 800, 'nm', { digits: 0, role: 'wave' }),
    slider('eps', 'Rotation of the field', 0, 1, 1, '', { role: 'wave' }),
    slider('cycles', 'Pulse length', 1, 4, 2, 'cycles', { digits: 1 }),
    choice('core', 'Pull of the atom', ['Long range', 'Short range'], 'Long range'),
  ],
  tries: [
    { label: 'Switch off the long-range pull', set: () => ({ core: 'Short range' }) },
    { label: 'Straight-line laser', set: () => ({ eps: 0 }) },
    { label: 'Longer pulse', set: () => ({ cycles: 3.5 }) },
  ],
  setup(v, dims, quality) {
    const a0 = AU.length, kin = kinElectron(1), m = 1024 * (quality === 'draft' ? 0.5 : quality === 'ultra' ? 2 : 1);
    const L = 460 * a0, n = [m, 1, m], h = L / m;
    // Soft-core atom: 1/sqrt(r² + 0.64) binds its 2-D electron by 13.6 eV, like hydrogen.
    // The short-range version is screened (Yukawa) and deepened to the same binding.
    const soft = 0.64, short = v.core === 'Short range';
    const well = (Z) => (r) => { const q = r / a0; return -AU.energy * Z * Math.exp(short ? -q : 0) / Math.sqrt(q * q + soft); };
    let Z = short ? 1.9 : 1, state;
    for (let i = 0; i < (short ? 9 : 1); i++) {
      state = radialGround(well(Z), 40 * a0, kin, 2, 4000);
      if (short) Z *= 1 + 0.55 * (AU.energy / 2 + state.E) / (AU.energy / 2);
    }
    const V = well(Z), table = new Float32Array(TABLE), rmax = 40 * a0, count = 8192;
    for (let i = 0; i < count; i++) {
      const q = Math.max(rmax * i / (count - 1) / state.dr - 0.5, 0), j = Math.min(Math.floor(q), state.R.length - 2);
      table[i] = state.R[j] + Math.min(q - j, 1) * (state.R[j + 1] - state.R[j]);
    }
    const omega = photonEnergy(v.lambda) / HBAR, F0 = laserField(v.I * 1e14) / Math.sqrt(1 + v.eps ** 2);
    const T = v.cycles * 2 * Math.PI / omega, half = T / 2, A0 = F0 / omega;      // A in eV fs/nm
    // E = -dA/dt with a cos² envelope; the field points along x at the peak (t = 0).
    const envelope = (t) => (Math.abs(t) < half ? Math.cos(Math.PI * t / T) ** 2 : 0);
    const dEnvelope = (t) => (Math.abs(t) < half ? -Math.PI / T * Math.sin(2 * Math.PI * t / T) : 0);
    const field = (clock) => {
      const t = clock - half - 0.05, g = envelope(t), dg = dEnvelope(t), c = Math.cos(omega * t), s = Math.sin(omega * t);
      return [A0 * (g * omega * c + dg * s), 0, v.eps * A0 * (g * omega * s - dg * c)];
    };
    const outer = L / 2 * 0.985, layer = 0.11 * L;
    return {
      n, box: [L, 1, L], kin, dt: 0.05 * AU.time, energy: -state.E, k0: A0 / HBAR, V: (x) => Math.max(V(Math.abs(x)), -40),
      reference: 34, iso: -0.5, wall: 20 * a0, radial: true, table, boost: 2500, floor: 0.03, layer, binding: -state.E, omega, pulse: T,
      P: [Z * AU.energy, soft * a0 * a0, a0, short ? 1 : 0, outer - layer, layer, 20 * a0, (count - 1) / rmax],
      field, duration: T * 1.75,
      exact: { attosecondsPerDegree: 1e3 * deg / omega, drift: A0 / HBAR },
    };
  },
  code: /* wgsl */`
// P[0] strength x length, softening², Bohr radius, screened?; P[1] absorber start, thickness, inner radius, table scale
fn potential(r: vec3f) -> f32 {
  let q = length(r);
  return -P[0].x * exp(-P[0].w * q / P[0].z) / sqrt(q * q + P[0].y) * P[0].z;
}
fn absorber(r: vec3f) -> f32 { return absorb(length(r) - P[1].x, P[1].y); }
fn initial(r: vec3f) -> vec2f { return vec2f(lookup(0u, 8192u, length(r) * P[1].w), 0.0); }
fn region(r: vec3f) -> u32 { return select(1u, 0u, length(r) < P[1].z); }
`,
};

// ------------------------------------------------------------ double well

const wells = {
  id: 'wells', name: 'Double well', short: 'A quantum bit, tunneling to and fro', dims: [3, 2], units: 'chip', kind: 'wells',
  look: { 3: { crest: 0, bright: 7 }, 2: { crest: 0, hills: 1, height: 0.26 } },
  about: 'An electron on a chip sits in one of two hollows. It has too little energy to cross the ridge, yet it drifts over to the other side, back again, and so on for ever. This slow swing is the heartbeat of a charge qubit.',
  params: [
    slider('B', 'Ridge height', 4, 14, 6, 'meV', { role: 'barrier' }),
    slider('a', 'Half the distance', 26, 50, 36, 'nm', { role: 'barrier', digits: 1 }),
    slider('tilt', 'Tilt between the wells', -1, 1, 0, 'meV', { role: 'energy' }),
    slider('g', 'Self-repulsion', 0, 3, 0, 'meV', { role: 'wave' }),
  ],
  tries: [
    { label: 'Tilt: the swing stalls', set: () => ({ tilt: 0.5 }) },
    { label: 'Raise the ridge', set: (v) => ({ B: v.B + 2 }) },
    { label: 'Repulsion: trapped by itself', set: (v, s) => ({ g: Math.min(3, 2.6 * s.exact.split) }) },
  ],
  setup(v, dims, quality) {
    const kin = kinChip(0.067), n = scaled(dims === 3 ? [128, 64, 64] : [512, 1, 256], dims, quality);
    const half = 2.15 * v.a, box = dims === 3 ? [2 * half, half, half] : [2 * half, 1, half];
    const V = (x) => Math.min(v.B * (x * x / (v.a * v.a) - 1) ** 2, 12 * v.B) + v.tilt * x / (2 * v.a);
    const states = boundStates(V, -half, half, kin, 3), [g, u] = states;
    // Start in the left well: the combination of the two lowest states that is most to the left.
    const at = (s, x) => { const q = (x - s.x0) / s.dx, i = Math.floor(q); return i < 0 || i >= s.psi.length - 1 ? 0 : s.psi[i] + (q - i) * (s.psi[i + 1] - s.psi[i]); };
    const left = boundStates((x) => (x < 0 ? Math.min(v.B * (x * x / (v.a * v.a) - 1) ** 2, 12 * v.B) : v.B), -half, half, kin, 1)[0];
    let cg = 0, cu = 0;
    for (let i = 0; i < g.psi.length; i++) { cg += g.psi[i] * left.psi[i] * g.dx; cu += u.psi[i] * left.psi[i] * g.dx; }
    const norm = Math.hypot(cg, cu), table = new Float32Array(TABLE), count = 4096;
    for (let i = 0; i < count; i++) { const x = -half + 2 * half * i / (count - 1); table[i] = (cg * at(g, x) + cu * at(u, x)) / norm; }
    // Sideways confinement: a parabola whose level spacing matches a well's.
    const spacing = Math.sqrt(8 * v.B * 2 * kin) / v.a, K = spacing ** 2 / (4 * kin);
    const period = 2 * Math.PI * HBAR / (u.E - g.E), waist2 = 2 * kin / spacing;
    // Contact energy of the state filling one well, so that g is the shift it feels there.
    let fourth = 0;
    for (let i = 0; i < count; i++) fourth += table[i] ** 4 * 2 * half / (count - 1);
    const sideways = (1 / Math.sqrt(2 * Math.PI * waist2)) ** (dims - 1);
    return {
      n, box, kin, dt: 0.02 * HBAR / Math.max(v.B / 6, 1.4) / 4, energy: 0.5 * (g.E + u.E), k0: 0.06, V,
      reference: 2 * v.B, iso: 0.46, invert: true, wall: 0, table, levels: states.map((s) => s.E),
      P: [v.B, v.a, v.tilt, K, half, (count - 1) / (2 * half), waist2, 0],
      nonlinear: v.g / (fourth * sideways), duration: Infinity,
      exact: { period, split: u.E - g.E, swing: 4 * (cg * cu / norm ** 2) ** 2 },
    };
  },
  code: /* wgsl */`
// P[0] ridge, half distance, tilt, sideways stiffness; P[1] half length, table scale, squared width
fn potential(r: vec3f) -> f32 {
  let q = r.x * r.x / (P[0].y * P[0].y) - 1.0;
  return min(P[0].x * q * q, 12.0 * P[0].x) + P[0].z * r.x / (2.0 * P[0].y) + min(P[0].w * dot(r.yz, r.yz), 14.0 * P[0].x);
}
fn absorber(r: vec3f) -> f32 { return 0.0; }
fn initial(r: vec3f) -> vec2f {
  return vec2f(lookup(0u, 4096u, (r.x + P[1].x) * P[1].y) * exp(-0.5 * dot(r.yz, r.yz) / P[1].z), 0.0);
}
fn region(r: vec3f) -> u32 { return select(0u, 2u, r.x > 0.0); }
`,
};

// ------------------------------------------------------------ two electrons

const pair = {
  id: 'pair', name: 'Two electrons', short: 'Identical particles avoid each other', dims: [2], units: 'atomic', kind: 'pair',
  pose: { 2: { yaw: -0.62, pitch: 0.68, distance: 3.1 } },
  about: 'Two electrons hit a half-transparent barrier from opposite sides at the same moment. Each axis is the position of one of them. Being identical fermions, they always leave on opposite sides. Swap the rules to bosons and they always leave together.',
  params: [
    choice('kind', 'Particles', ['Fermions', 'Bosons', 'Distinguishable'], 'Fermions'),
    slider('E', 'Energy of each', 2, 8, 4, 'eV', { role: 'energy' }),
    slider('V0', 'Barrier height', 0, 12, 5.5, 'eV', { role: 'barrier' }),
    slider('d', 'Barrier width', 0.04, 0.4, 0.13, 'nm', { role: 'barrier', digits: 3 }),
    slider('U', 'Electric repulsion', 0, 1, 0, '× real', { role: 'wave' }),
    slider('lag', 'Delay of the second', -2, 2, 0, 'nm', { role: 'wave' }),
  ],
  tries: [
    { label: 'Make the barrier 50:50', set: (v, s) => ({ d: s.exact.balanced }) },
    { label: 'Try bosons', set: () => ({ kind: 'Bosons' }) },
    { label: 'Arrive at different times', set: () => ({ lag: 2 }) },
    { label: 'Turn on repulsion', set: () => ({ U: 0.6 }) },
  ],
  setup(v, dims, quality) {
    const kin = kinElectron(1), m = { draft: 512, standard: 1024, high: 2048, ultra: 2048 }[quality], L = 18, h = L / m;
    const w = Math.max(0.018, 0.7 * h), k0 = waveNumber(v.E, kin), sigma = 0.75, start = 3.1, layer = 1.3;
    const V = (x) => v.V0 * (tanhEdge(x + v.d / 2, w) - tanhEdge(x - v.d / 2, w));
    const T = (d) => { const f = (x) => v.V0 * (tanhEdge(x + d / 2, w) - tanhEdge(x - d / 2, w)); return packetTransmission(sample(f, -1, 1, 1500), k0, 1 / (2 * sigma), kin, 80); };
    const pot = sample(V, -L / 2 + layer, L / 2 - layer, 4000);
    return {
      n: [m, 1, m], box: [L, 1, L], kin, dt: 0.0035, energy: v.E, k0, V, potential: pot, reference: Math.max(v.V0, 0.5), iso: 0.5, wall: 0, layer, clampV: 1,
      sigma, spread: 1 / (2 * sigma), start: -start,
      P: [v.V0, v.d, w, v.U * E2, start, v.lag, k0, sigma, { Fermions: -1, Bosons: 1, Distinguishable: 0 }[v.kind], L / 2, layer, 0.1],
      duration: (start + L / 2 + 1) / speed(k0, kin),
      exact: lazy({
        get packet() { return packetTransmission(pot, k0, 1 / (2 * sigma), kin); },
        get balanced() { let a = 0.01, b = 0.6; for (let i = 0; i < 26; i++) { const c = (a + b) / 2; if (T(c) > 0.5) a = c; else b = c; } return a; },
        near: pot, at: (E) => transmission(pot, E, kin), wkbAt: (E) => wkb(pot, E, kin), levels: [],
      }),
    };
  },
  code: /* wgsl */`
// P[0] height, width, edge, repulsion; P[1] start, lag, k0, length; P[2] symmetry, half box, absorber, softening
fn potential(r: vec3f) -> f32 {
  let gap = r.x - r.z;
  return P[0].x * (slab(r.x, 0.0, P[0].y, P[0].z) + slab(r.z, 0.0, P[0].y, P[0].z)) + P[0].w / sqrt(gap * gap + P[2].w * P[2].w);
}
fn absorber(r: vec3f) -> f32 { return absorb(abs(r.x) - (P[2].y - P[2].z), P[2].z) + absorb(abs(r.z) - (P[2].y - P[2].z), P[2].z); }
fn incoming(a: f32, b: f32) -> vec2f {      // one from the left at a, one from the right at b
  let p = (a + P[1].x) / P[1].w; let q = (b - P[1].x - P[1].y) / P[1].w; let s = P[1].z * (a - b);
  return exp(-0.25 * (p * p + q * q)) * vec2f(cos(s), sin(s));
}
fn initial(r: vec3f) -> vec2f { return incoming(r.x, r.z) + P[2].x * incoming(r.z, r.x); }
fn region(r: vec3f) -> u32 { return select(0u, 1u, r.x > 0.0) + select(0u, 2u, r.z > 0.0); }
`,
};

// ------------------------------------------------------------ draw your own

export const CANVAS = [512, 256];      // cells of the paintable potential

const sandbox = {
  id: 'sandbox', name: 'Draw your own', short: 'Paint walls, fire waves', dims: [2], units: 'atomic', kind: 'paint',
  about: 'Paint any landscape you like and send an electron through it. Drag to raise walls, hold the right button to erase. Walls thinner than about a third of a nanometre leak.',
  params: [
    slider('E', 'Electron energy', 0.5, 10, 4, 'eV', { role: 'energy' }),
    slider('V0', 'Height of painted walls', 0.5, 14, 7, 'eV', { role: 'barrier' }),
    slider('brush', 'Brush size', 0.06, 0.6, 0.14, 'nm', { free: true }),
    slider('aim', 'Aim', -60, 60, 0, '°', { digits: 0, role: 'wave' }),
    slider('sigma', 'Packet length', 0.3, 0.75, 0.6, 'nm', { role: 'wave' }),
  ],
  tries: [
    { label: 'Two slits', paint: 'slits' }, { label: 'Ring', paint: 'ring' },
    { label: 'Random atoms', paint: 'dots' }, { label: 'Clear', paint: 'clear' },
  ],
  setup(v, dims, quality) {
    const kin = kinElectron(1), n = scaled([1024, 1, 512], 2, quality), box = [14.4, 1, 7.2], k0 = waveNumber(v.E, kin);
    const angle = v.aim * deg, x0 = -4;
    return {
      n, box, kin, dt: 0.0032, energy: v.E, k0, V: null, reference: v.V0, iso: 0.5, wall: 0, sigma: v.sigma, start: x0, layer: 1.1, paint: true,
      P: [x0, 0, 0, v.V0, k0 * Math.cos(angle), 0, k0 * Math.sin(angle), angle, v.sigma, 1, 0.6, 0, box[0] / 2, 1.1, box[2] / 2, 0.7],
      duration: 15 / speed(k0, kin), exact: { levels: [] },
    };
  },
  code: /* wgsl */`
// P[0] start, -, -, height; P[1] momentum, angle; P[2] widths; P[3] half length, absorber, half width, absorber
fn painted(c: vec2i) -> f32 {
  let q = clamp(c, vec2i(0), vec2i(${CANVAS[0] - 1}, ${CANVAS[1] - 1}));
  return table[u32(q.x + ${CANVAS[0]} * q.y)];
}
fn potential(r: vec3f) -> f32 {
  let q = vec2f((r.x / P[3].x * 0.5 + 0.5) * ${CANVAS[0]}.0, (r.z / P[3].z * 0.5 + 0.5) * ${CANVAS[1]}.0) - 0.5;
  let i = vec2i(floor(q)); let f = fract(q); let s = f * f * (3.0 - 2.0 * f);
  return P[0].w * mix(mix(painted(i), painted(i + vec2i(1, 0)), s.x), mix(painted(i + vec2i(0, 1)), painted(i + vec2i(1, 1)), s.x), s.y);
}
fn absorber(r: vec3f) -> f32 { return absorb(abs(r.x) - (P[3].x - P[3].y), P[3].y) + absorb(abs(r.z) - (P[3].z - P[3].w), P[3].w); }
fn initial(r: vec3f) -> vec2f {
  let d = r - vec3f(P[0].x, 0.0, P[0].z);
  let u = rotated(d.xz, -P[1].w) / P[2].xz;
  let a = dot(P[1].xyz, d);
  return exp(-0.25 * dot(u, u)) * vec2f(cos(a), sin(a));
}
fn region(r: vec3f) -> u32 { return select(0u, 2u, r.x > 0.0); }
`,
};

export const EXPERIMENTS = [barrier, resonant, shaken, tip, alpha, atto, wells, pair, sandbox];

/** Default control values of an experiment in 2 or 3 dimensions. */
export function defaults(experiment, dims) {
  return Object.fromEntries(experiment.params.map((p) => [p.id, resolve(p, dims).value]));
}
