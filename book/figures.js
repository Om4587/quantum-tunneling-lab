/**
 * The drawings in the booklet. Every curve is calculated with the lab's own theory code
 * or its small one-dimensional twin (oneline.js); nothing is sketched by hand unless its
 * caption says so. Blue moves on or gets through, red comes back, amber is energy,
 * violet is the wall.
 */
import { KIN_ELECTRON, kinElectron, waveNumber, speed, HBAR } from '../app/js/physics/units.js';
import { sample, transmission, wkb, times, wave, resonances } from '../app/js/physics/scatter.js';
import { boundStates } from '../app/js/physics/bound.js';
import { EXPERIMENTS, defaults } from '../app/js/physics/experiments.js';
import { BARRIERS, NUCLEI, halfLife, fitRadius, currentAt, defaultsOf, potentialOf } from '../app/js/physics/shapes.js';
import { SHAPES, snap, densityAt } from '../app/js/physics/corral.js';
import { Line } from './oneline.js';

const INK = '#171b26', SOFT = '#4f586c', FAINT = '#838ca1', GRID = '#e4e8f0', THROUGH = '#1c6dd0', BACK = '#c4314f', ENERGY = '#b87400', WALL = '#6a6fb0';
const kin = KIN_ELECTRON;

// ------------------------------------------------------------ drawing kit

const f1 = (v) => (Math.abs(v) < 0.05 ? '0' : v.toFixed(1));
const d = (pts) => 'M' + pts.map(([x, y]) => `${f1(x)} ${f1(y)}`).join('L');
const line = (pts, colour, width = 1.6, more = '') => `<path d="${d(pts)}" fill="none" stroke="${colour}" stroke-width="${width}" stroke-linejoin="round" stroke-linecap="round" ${more}/>`;
const area = (pts, base, fill, more = '') => `<path d="${d([[pts[0][0], base], ...pts, [pts[pts.length - 1][0], base]])}Z" fill="${fill}" ${more}/>`;
const rule = (x1, y1, x2, y2, colour = GRID, width = 1, more = '') => `<path d="M${f1(x1)} ${f1(y1)}L${f1(x2)} ${f1(y2)}" stroke="${colour}" stroke-width="${width}" ${more}/>`;
const rect = (x, y, w, h, fill, more = '') => `<rect x="${f1(x)}" y="${f1(y)}" width="${f1(w)}" height="${f1(h)}" fill="${fill}" ${more}/>`;
const dot = (x, y, r, fill, more = '') => `<circle cx="${f1(x)}" cy="${f1(y)}" r="${r}" fill="${fill}" ${more}/>`;
/** Text; size in px, anchor s, m or e, bold for weight 600. Lines are split at "|". */
const say = (x, y, words, { size = 11.4, colour = SOFT, anchor = 's', bold = false, gap = 1.28, more = '' } = {}) => words.split('|').map((w, i) =>
  `<text x="${f1(x)}" y="${f1(y + i * size * gap)}" font-size="${size}" fill="${colour}" text-anchor="${{ s: 'start', m: 'middle', e: 'end' }[anchor]}" ${bold ? 'font-weight="600"' : ''} ${more}>${w}</text>`).join('');
const map = (a, b, p, q) => (v) => p + (v - a) / (b - a) * (q - p);
const span = (a, b, n) => Array.from({ length: n + 1 }, (_, i) => a + (b - a) * i / n);
/** Arrow from one point to another. */
const arrow = (x1, y1, x2, y2, colour = SOFT, width = 1.4, head = 5) => {
  const a = Math.atan2(y2 - y1, x2 - x1), p = (s) => [x2 - head * 1.5 * Math.cos(a + s * 0.42), y2 - head * 1.5 * Math.sin(a + s * 0.42)];
  return rule(x1, y1, x2 - head * Math.cos(a), y2 - head * Math.sin(a), colour, width) + `<path d="${d([[x2, y2], p(1), p(-1)])}Z" fill="${colour}"/>`;
};
/** A measure: line with small end marks. */
const measure = (x1, x2, y, colour = SOFT) => rule(x1, y, x2, y, colour, 1.1) + rule(x1, y - 4, x1, y + 4, colour, 1.1) + rule(x2, y - 4, x2, y + 4, colour, 1.1);
/** Axis along the bottom with ticks. */
const below = (x, y, ticks, title, right, fmt = String) => ticks.map((t) => say(x(t), y + 14, fmt(t), { size: 10.4, colour: FAINT, anchor: 'm' })).join('') + rule(x(ticks[0]), y, right, y, '#c3c9d6') + (title ? say(right, y + 29, title, { size: 10.8, anchor: 'e' }) : '');
const beside = (x, y, ticks, right, fmt = String) => ticks.map((t) => rule(x, y(t), right, y(t)) + say(x - 6, y(t) + 3.6, fmt(t), { size: 10.4, colour: FAINT, anchor: 'e' })).join('');
const setup = (id, dims, change = {}) => { const x = EXPERIMENTS.find((e) => e.id === id); return x.setup({ ...defaults(x, dims), ...change }, dims, 'standard'); };
const flatWall = (V0, w) => sample((x) => (Math.abs(x) < w / 2 ? V0 : 0), -w / 2, w / 2, 500);

/** Mix two colours given as #rrggbb. */
const mix = (a, b, t) => '#' + [1, 3, 5].map((i) => Math.round(parseInt(a.slice(i, i + 2), 16) * (1 - t) + parseInt(b.slice(i, i + 2), 16) * t).toString(16).padStart(2, '0')).join('');
/** Repeatable dice. */
const dice = (seed) => () => { seed = (seed * 48271) % 2147483647; return seed / 2147483647; };

// ------------------------------------------------- one run, used three times

let run = null;
/** An electron with 4 eV meets the lab's wall: densities, paths and the final wave. */
function meeting() {
  if (run) return run;
  const V = (x) => 5.5 * (0.5 * Math.tanh((x + 0.1) / 0.02) - 0.5 * Math.tanh((x - 0.1) / 0.02));
  const s = new Line({ n: 4096, L: 60, kin, dt: 0.003, V }).packet(-3.2, 0.7, 4), rows = [], count = 48, at = s.shares(count), paths = at.map((x) => [[0, x]]);
  const k0 = waveNumber(4, kin);
  const note = () => {
    const rho = s.density(), j = rho.map((_, i) => (i && i < s.n - 1 ? (s.re[i] * (s.im[i + 1] - s.im[i - 1]) - s.im[i] * (s.re[i + 1] - s.re[i - 1])) / (2 * s.h) : 0));
    const m = 14, pts = [];
    for (let i = 1200; i < 2896; i += 4) { let a = 0, b = 1e-9; for (let q = i - m; q <= i + m; q++) { a += j[q]; b += rho[q]; } pts.push([s.x[i], rho[i], a / b / k0]); }
    rows.push({ t: s.t, pts });
  };
  let old = at.map((x) => s.flow(x));
  for (let i = 1; i <= 2200; i++) {
    s.step();
    at.forEach((x, p) => { const guess = x + old[p] * s.dt, v = 0.5 * (old[p] + s.flow(guess)); at[p] = x + Math.max(-12, Math.min(12, v)) * s.dt; old[p] = s.flow(at[p]); if (i % 12 === 0) paths[p].push([s.t, at[p]]); });
    if (i % 125 === 0) note();
    if (i === 1720) run = { wigner: s.wigner(span(-5.4, 5.4, 540), span(17, -17, 240), 5) };
  }
  return Object.assign(run, { rows, paths, through: s.chance(0, 30) });
}

// -------------------------------------------------------------- the drawings

export const FIGURES = {
  /** The story page: a ball and a wave meet the same hill. */
  ball() {
    const W = 658, H = 176, V = (x) => 6.4 / Math.cosh(1.7627 * x / 0.26) ** 2, E = 4, y = map(0, 7.2, 146, 18), out = [];
    const panel = (x0) => map(-1.75, 1.75, x0, x0 + 312);
    for (const x0 of [0, 346]) {
      const x = panel(x0), hill = span(-1.75, 1.75, 160).map((q) => [x(q), y(V(q))]);
      out.push(area(hill, 146, 'rgba(106,111,176,0.20)'), line(hill, WALL, 1.4));
    }
    const a = panel(0), turn = -0.26 / 1.7627 * Math.acosh(Math.sqrt(6.4 / E));
    out.push(rule(a(-1.75), y(E), a(1.75), y(E), ENERGY, 1.1, 'stroke-dasharray="3 4"'), dot(a(turn) - 8.4, y(E) - 1, 8.5, INK), dot(a(-1.45), y(0) - 8.5, 8.5, INK, 'opacity="0.25"'), dot(a(-0.8), y(0) - 10, 8.5, INK, 'opacity="0.45"'));
    out.push(arrow(a(-0.42), y(E) + 4, a(-0.75), y(0) - 27, BACK, 1.8), say(a(1.75), y(E) - 7, 'its energy', { colour: '#8a5700', size: 10.8, anchor: 'e' }));
    const b = panel(346), pot = sample(V, -1.75, 1.75, 2400), w = wave(pot, E, kin), best = Math.atan2(w.im[1000], w.re[1000]);
    const pts = Array.from(w.re, (r, i) => [b(-1.75 + 3.5 * i / 2400), y(E) - 25 * (r * Math.cos(best) + w.im[i] * Math.sin(best))]).filter((_, i) => i % 6 === 0), cut = pts.findIndex((p) => p[0] > b(0.1));
    out.push(line(pts.slice(0, cut + 1), THROUGH, 2), line(pts.slice(cut), THROUGH, 2));
    out.push(say(0, 170, 'A ball rolls up, stops and comes back.', { colour: INK, size: 12 }), say(346, 170, 'A wave fades inside the hill. A little comes out behind it.', { colour: INK, size: 12 }));
    return [W, H, out];
  },

  /** Chapter 1: waves of electrons, to scale with atoms. */
  waves() {
    const W = 658, H = 222, px = 100, x0 = 112, x1 = x0 + 4 * px, out = [];
    [[1, 'slow'], [4, ''], [10, 'fast']].forEach(([E, note], i) => {
      const y = 24 + i * 58, l = 2 * Math.PI / waveNumber(E, kin);
      out.push(say(0, y + 1, `${E} eV`, { size: 15, bold: true, colour: INK }), say(0, y + 17, `${(Math.round(speed(waveNumber(E, kin), kin) * 100) * 10).toLocaleString('en-US')} km/s`, { size: 10.8 }));
      out.push(line(span(0, 4, 500).map((q) => [x0 + q * px, y - 16 * Math.sin(2 * Math.PI * q / l)]), THROUGH, 2));
      out.push(measure(x0 + l * px * 0.25, x0 + l * px * 1.25, y + 25, SOFT), say(x1 + 18, y + 4, `wavelength ${l.toFixed(2)} nm`, { size: 12, colour: INK }));
    });
    const r = 0.2556 * px / 2;
    for (let i = 0; x0 + r * (2 * i + 2) <= x1 + 2; i++) out.push(dot(x0 + r * (2 * i + 1), 200, (r - 0.7).toFixed(2), 'rgba(184,116,0,0.20)', `stroke="${ENERGY}" stroke-width="1"`));
    out.push(say(x1 + 18, 197, 'copper atoms,|at the same scale', { size: 12, colour: INK }));
    return [W, H, out];
  },

  /** Chapter 2: single hits build up the wave. */
  dots() {
    const W = 431, H = 236, x0 = 74, roll = dice(4711), p = (x) => Math.exp(-x * x / 2 / 0.3 ** 2) * Math.cos(Math.PI * x / 0.24) ** 2, X = map(-1, 1, x0, W), out = [];
    const curve = span(-1, 1, 320).map((x) => [X(x), 62 - 50 * p(x)]);
    out.push(area(curve, 62, 'rgba(28,109,208,0.14)'), line(curve, THROUGH, 1.8), say(0, 44, 'the wave,|squared', { colour: '#14559f' }));
    [[25, 74, 2.6], [250, 130, 2.1], [2500, 186, 1.45]].forEach(([count, y, size]) => {
      let path = '';
      for (let n = 0; n < count;) { const x = 2 * roll() - 1; if (roll() < p(x)) { path += `M${f1(X(x))} ${f1(y + 4 + 40 * roll())}h0`; n++; } }
      out.push(rect(x0, y, W - x0, 48, '#f3f5fa', 'rx="4"'), `<path d="${path}" stroke="${INK}" stroke-width="${size}" stroke-linecap="round"/>`, say(0, y + 22, `${count.toLocaleString('en-US')}|electrons`, { colour: INK }));
    });
    return [W, H, out];
  },

  /** Chapter 2, margin: clock hands add up or cancel. */
  hands() {
    const W = 197, H = 186, r = 17, out = [];
    const clock = (x, y, a, size = 1, colour = THROUGH) => dot(x, y, r, '#fff', 'stroke="#c3c9d6"') + (size ? arrow(x, y, x + r * 0.86 * size * Math.cos(a), y - r * 0.86 * size * Math.sin(a), colour, 2, 4.5) : dot(x, y, 2.4, INK));
    out.push(say(0, 12, 'Same direction: they add', { colour: INK }), clock(18, 54, 1.0), say(45, 59, '+', { size: 16, anchor: 'm' }), clock(72, 54, 1.0), say(100, 59, '=', { size: 16, anchor: 'm' }));
    out.push(dot(148, 54, 33, '#fff', 'stroke="#c3c9d6"'), arrow(148, 54, 148 + 29 * Math.cos(1), 54 - 29 * Math.sin(1), THROUGH, 2.4, 5.5));
    out.push(say(0, 118, 'Opposite: they cancel', { colour: INK }), clock(18, 148, 1.0), say(45, 153, '+', { size: 16, anchor: 'm' }), clock(72, 148, 1.0 + Math.PI, 1, BACK), say(100, 153, '=', { size: 16, anchor: 'm' }), clock(148, 148, 0, 0));
    return [W, H, out];
  },

  /** Chapter 3: a short and a long packet, at the start and later, and their energies. */
  packets() {
    const W = 658, H = 226, k0 = waveNumber(4, kin), out = [], cols = [92, 292, 496];
    ['at the start', '2 femtoseconds later', 'energies inside it'].forEach((t, i) => out.push(say(cols[i], 12, t, { colour: INK, size: 12 })));
    [[0.25, 'Short|packet'], [0.8, 'Long|packet']].forEach(([s, name], r) => {
      const y = 72 + r * 94;
      out.push(say(0, y - 6, name, { size: 13, bold: true, colour: INK }));
      [0, 2].forEach((t, c) => {
        const tau = kin * t / HBAR / s ** 2, X = map(-2.6, 2.6, cols[c], cols[c] + 176), top = 44 * Math.sqrt(0.25 / s) ** 0.5, g = (q) => (1 + tau * tau) ** -0.25 * Math.exp(-q * q / (4 * s * s * (1 + tau * tau)));
        const xs = span(-2.6, 2.6, 420), phase = (q) => k0 * q + tau * q * q / (4 * s * s * (1 + tau * tau));
        out.push(area(xs.map((q) => [X(q), y - top * g(q)]), y, 'rgba(28,109,208,0.12)'), area(xs.map((q) => [X(q), y + top * g(q)]), y, 'rgba(28,109,208,0.12)'), line(xs.map((q) => [X(q), y - top * g(q) * Math.cos(phase(q))]), THROUGH, 1.5));
      });
      const E = map(0, 10, cols[2], W - 4), sk = 1 / (2 * s), rho = (e) => { const k = waveNumber(e, kin); return Math.exp(-((k - k0) ** 2) / (2 * sk * sk)) / k * k0; };
      const pts = span(0.15, 10, 240).map((e) => [E(e), y + 34 - 62 * rho(e) * (s < 0.5 ? 0.72 : 1)]);
      out.push(area(pts, y + 34, 'rgba(184,116,0,0.16)'), line(pts, ENERGY, 1.6), rule(cols[2], y + 34, W, y + 34, '#c3c9d6'));
      [0, 4, 8].forEach((e) => out.push(say(E(e), y + 48, r ? `${e}${e === 8 ? ' eV' : ''}` : '', { size: 10.4, colour: FAINT, anchor: 'm' })));
    });
    return [W, H, out];
  },

  /** Chapter 4: ripples grow longer on the hill. */
  hill() {
    const W = 431, H = 182, E = 4, top = 2.7, V = (x) => top * (0.5 * Math.tanh((x) / 0.35) - 0.5 * Math.tanh((x - 3.1) / 0.35)), X = map(-2.6, 5.7, 0, W), y = map(0, 4, 160, 74), out = [];
    const ground = span(-2.6, 5.7, 200).map((q) => [X(q), y(V(q))]), w = wave(sample(V, -2.6, 5.7, 4000), E, kin);
    out.push(area(ground, 178, 'rgba(106,111,176,0.20)'), line(ground, WALL, 1.4), rule(0, y(E), W, y(E), ENERGY, 1.1, 'stroke-dasharray="3 4"'));
    out.push(line(Array.from(w.re, (r, i) => [X(-2.6 + 8.3 * i / 4000), y(E) - 24 * r]).filter((_, i) => i % 8 === 0), THROUGH, 2));
    out.push(say(0, 14, 'short ripples:|much movement', { size: 11, colour: INK }), say(X(1.55), 14, 'long ripples:|less is left for movement', { size: 11, colour: INK, anchor: 'm' }), say(X(1.55), y(top) + 22, 'the hill', { colour: '#474c8d', anchor: 'm' }));
    return [W, H, out];
  },

  /** Chapter 5: the standing wave at a wall 0.3 nm thick. */
  barrier() {
    const W = 658, H = 236, E = 4, V0 = 5.5, w = 0.3, X = map(-2.1, 2.1, 0, W), mid = 118, pot = sample((x) => (Math.abs(x) < w / 2 ? V0 : 0), -2.1, 2.1, 4200), q = wave(pot, E, kin), out = [];
    out.push(rect(X(-w / 2), 30, X(w / 2) - X(-w / 2), 172, 'rgba(106,111,176,0.22)', `stroke="${WALL}" stroke-width="1.2"`), rule(0, mid, W, mid, GRID));
    const at = (angle) => Array.from(q.re, (r, i) => [X(-2.1 + 4.2 * i / 4200), mid - 33 * (r * Math.cos(angle) + q.im[i] * Math.sin(angle))]).filter((_, i) => i % 7 === 0), i0 = 1950, best = Math.atan2(q.im[i0], q.re[i0]);
    [0.7, 1.4, 2.1, 2.8].forEach((a) => out.push(line(at(best + a), THROUGH, 0.9, 'opacity="0.28"')));
    out.push(line(at(best), THROUGH, 2.4));
    const l = 2 * Math.PI / waveNumber(E, kin);
    out.push(measure(X(-1.62), X(-1.62 + l), 206), say(X(-1.62 + l / 2), 223, 'one wavelength', { size: 11, anchor: 'm' }), measure(X(0.62), X(0.62 + l), 206), say(X(0.62 + l / 2), 223, 'the same wavelength', { size: 11, anchor: 'm' }));
    out.push(say(X(-1.3), 16, 'the wave comes in and bounces back', { size: 12, colour: INK, anchor: 'm' }), say(X(0), 16, 'it fades', { size: 12, colour: INK, anchor: 'm' }), say(X(1.15), 78, 'a smaller wave goes on', { size: 12, colour: INK, anchor: 'm' }));
    return [W, H, out];
  },

  /** Chapter 5: the meeting, moment by moment. */
  ridges() {
    const W = 431, H = 290, wide = 392, X = map(-5, 5, 0, wide), rows = meeting().rows.filter((_, i) => i >= 1 && i <= 13), out = [`<defs>`], body = [];
    rows.forEach(({ t, pts }, r) => {
      const y = 60 + r * 18.4, inside = pts.filter((p) => p[0] > -5 && p[0] < 5), stops = [];
      for (let i = 0; i < inside.length; i += 6) { const c = Math.max(0, Math.min(1, 0.5 + 0.75 * inside[i][2])); stops.push(`<stop offset="${((inside[i][0] + 5) / 10).toFixed(3)}" stop-color="${mix(BACK, THROUGH, c)}"/>`); }
      out.push(`<linearGradient id="r${r}" gradientUnits="userSpaceOnUse" x1="0" x2="${wide}" y1="0" y2="0">${stops.join('')}</linearGradient>`);
      const curve = inside.map(([x, rho]) => [X(x), y - 54 * rho]);
      body.push(area(curve, y, '#fff'), area(curve, y, `url(#r${r})`, 'opacity="0.2"'), line(curve, `url(#r${r})`, 1.5));
      if (r % 3 === 0) body.push(say(W, y + 3, `${t.toFixed(1)} fs`, { size: 10.8, anchor: 'e' }));
    });
    out.push('</defs>', rect(X(-0.1), 14, X(0.1) - X(-0.1), H - 14, 'rgba(106,111,176,0.24)'), ...body);
    return [W, H, out];
  },

  /** Chapter 5: what changes the chance, for the lab's starting wall. */
  chances() {
    const W = 431, H = 150, chance = (o) => setup('barrier', 3, o).exact.packet, out = [], X = map(0, 0.7, 176, 392);
    [['the lab’s starting wall', {}], ['wall half as thick', { d: 0.1 }], ['wall twice as thick', { d: 0.4 }], ['wall 1 eV higher', { V0: 6.5 }], ['particle twice as heavy', { mass: 2 }]].forEach(([name, o], i) => {
      const T = chance(o), y = 4 + i * 29;
      out.push(say(168, y + 15, name, { size: 12, colour: INK, anchor: 'e', bold: !i }), rect(176, y, X(T) - 176, 21, i ? 'rgba(28,109,208,0.42)' : THROUGH, 'rx="3"'), say(X(T) + 7, y + 15, `${(100 * T).toFixed(1)} %`, { size: 12.4, colour: INK, bold: true }));
    });
    return [W, H, out];
  },

  /** Chapter 6: a bumpy hill cut into slices. */
  slices() {
    const W = 431, H = 154, V = bumpy, E = 3.4, X = map(-0.95, 1.35, 0, W), y = map(0, 6.4, 150, 20), out = [], n = 28;
    for (let i = 0; i < n; i++) { const a = -0.95 + 2.3 * i / n, b = a + 2.3 / n, v = V((a + b) / 2); if (v > 0.05) out.push(rect(X(a) + 0.6, y(v), X(b) - X(a) - 1.2, 150 - y(v), 'rgba(106,111,176,0.26)')); }
    out.push(line(span(-0.95, 1.35, 200).map((x) => [X(x), y(V(x))]), WALL, 1.3), rule(0, 150, W, 150, '#c3c9d6'), rule(0, y(E), W, y(E), ENERGY, 1.1, 'stroke-dasharray="3 4"'));
    const w = wave(sample(V, -0.95, 1.35, 2300), E, kin), best = Math.atan2(w.im[700], w.re[700]);
    out.push(line(Array.from(w.re, (r, i) => [X(-0.95 + 2.3 * i / 2300), y(E) - 21 * (r * Math.cos(best) + w.im[i] * Math.sin(best))]).filter((_, i) => i % 5 === 0), THROUGH, 2));
    out.push(say(W, y(E) - 8, 'energy', { colour: '#8a5700', size: 10.8, anchor: 'e' }), say(X(0.2), 16, 'each slice is a flat step', { colour: INK, size: 11.4 }));
    return [W, H, out];
  },

  /** Chapter 6: exact chance and rule of thumb for the same hill. */
  rough() {
    const W = 431, H = 172, pot = sample(bumpy, -1.2, 1.6, 1200), X = map(0, 9, 44, W - 4), top = 8, y = (T) => map(0, -5, top, 137)(Math.log10(Math.max(T, 1e-5))), out = [];
    out.push(beside(44, y, [1, 0.1, 0.01, 1e-3, 1e-4], W - 4, (t) => ({ 1: '100 %', 0.1: '10 %', 0.01: '1 %' }[t] ?? (t > 5e-4 ? '0.1 %' : '0.01 %'))), below(X, 137, [0, 2, 4, 6, 8], 'energy of the electron (eV)', W - 4));
    const E = span(0.25, 9, 260), keep = (g) => E.map((e) => [X(e), y(g(e))]).filter((p) => p[1] < 136.5);
    out.push(line(keep((e) => wkb(pot, e, kin)), FAINT, 1.8, 'stroke-dasharray="2 5"'), line(keep((e) => transmission(pot, e, kin)), THROUGH, 2.2));
    out.push(say(X(2.5), y(0.012), 'exact', { colour: '#14559f', bold: true, size: 12 }), say(X(2.75), y(1.1e-4), 'rule of thumb', { size: 12 }));
    return [W, H, out];
  },

  /** Chapter 7: the delay stops growing. */
  delay() {
    const W = 431, H = 236, X = map(0, 1.2, 40, W - 4), y = map(0, 0.8, 192, 28), out = [beside(40, y, [0, 0.2, 0.4, 0.6, 0.8], W - 4, (t) => t.toFixed(1)), below(X, 192, [0, 0.2, 0.4, 0.6, 0.8, 1, 1.2], 'thickness of the wall (nm)', W - 4)];
    const rows = span(0.01, 1.2, 60).map((w) => [w, times(flatWall(5.5, w), 4, kin)]);
    out.push(line(rows.filter(([, t]) => t.free < 0.8).map(([w, t]) => [X(w), y(t.free)]), FAINT, 1.8, 'stroke-dasharray="5 4"'), line(rows.map(([w, t]) => [X(w), y(t.group)]), THROUGH, 2.3), line(rows.map(([w, t]) => [X(w), y(t.dwell)]), WALL, 2.3));
    out.push(say(X(0.6), y(0.62), 'same distance|without a wall', { anchor: 'e' }), say(X(1.19), y(0.3), 'delay of the peak', { anchor: 'e', colour: '#14559f', bold: true }), say(X(1.19), y(0.14), 'time spent inside', { anchor: 'e', colour: '#474c8d', bold: true }), say(0, 10, 'femtoseconds', { size: 10.8 }));
    return [W, H, out];
  },

  /** Chapter 8: one wall and two walls. */
  twowalls() {
    const W = 658, H = 212, s = setup('resonant', 2), one = setup('resonant', 2, { count: 1 }), X = map(0, 7, 46, W - 4), y = map(0, 1, 168, 26), out = [beside(46, y, [0, 0.5, 1], W - 4, (t) => `${100 * t} %`), below(X, 168, [0, 1, 2, 3, 4, 5, 6, 7], 'energy of the electron (eV)', W - 4)];
    const E = span(0.05, 7, 420), two = E.map((e) => [X(e), y(s.exact.at(e))]);
    out.push(area(two, 168, 'rgba(28,109,208,0.10)'), line(E.map((e) => [X(e), y(one.exact.at(e))]), FAINT, 1.8, 'stroke-dasharray="5 4"'), line(two, THROUGH, 2.3));
    [[0.8, 1.7], [4, 6]].forEach(([from, to], i) => { const e = E.filter((q) => q > from && q < to).reduce((a, b) => (s.exact.at(b) > s.exact.at(a) ? b : a)); out.push(dot(X(e), y(1), 3.4, ENERGY), say(X(e) + (i ? 0 : 9), i ? 15 : 22, `${e.toFixed(1)} eV: ${i ? 'two half waves fit' : 'one half wave fits in the gap'}`, { colour: INK, size: 11.8, anchor: i ? 'm' : 's' })); });
    out.push(say(X(2.12), y(0.17), 'two walls', { colour: '#14559f', bold: true, size: 12 }), say(X(2.7), y(0.475), 'one wall', { size: 12, anchor: 'e' }));
    return [W, H, out];
  },

  /** Chapter 8, margin: six walls. */
  band() {
    const W = 197, H = 128, s = setup('resonant', 2, { count: 6 }), X = map(0.7, 1.9, 2, W - 2), y = map(0, 1, 98, 8), pts = span(0.7, 1.9, 700).map((e) => [X(e), y(s.exact.at(e))]);
    return [W, H, [area(pts, 98, 'rgba(28,109,208,0.10)'), line(pts, THROUGH, 1.5), below(X, 98, [0.8, 1.2, 1.6], '', W - 2), say(W, 125, 'energy (eV)', { size: 10.4, anchor: 'e' })]];
  },

  /** Chapter 9: energies behind the shaken wall. */
  sidebands() {
    const W = 658, H = 214, v = { V0: 6.5, d: 0.18, E: 4, photon: 1.6, swing: 0.55 }, edge = 0.02;
    const V = (x) => v.V0 * (0.5 * Math.tanh((x + v.d / 2) / edge) - 0.5 * Math.tanh((x - v.d / 2) / edge)), out = [];
    const s = new Line({ n: 4096, L: 90, kin, dt: 0.0045, V, wobble: (t) => 1 + v.swing * Math.cos(v.photon * t / HBAR) }).packet(-11, 2.4, v.E);
    s.until(23);
    const spectrum = (from, to) => span(0.12, 9.4, 460).map((e) => { const k = waveNumber(e, kin); let a = 0, b = 0; for (let i = 0; i < s.n; i += 2) { const x = s.x[i]; if (x < from || x > to) continue; const c = Math.cos(k * x), z = Math.sin(k * x); a += s.re[i] * c + s.im[i] * z; b += s.im[i] * c - s.re[i] * z; } return [e, (a * a + b * b) / k]; });
    const p = spectrum(0.8, 44), best = Math.max(...p.map((q) => q[1])), X = map(0, 9.4, 0, W), y = (q) => 172 - 150 * Math.sqrt(q / best), pts = p.map(([e, q]) => [X(e), y(q)]);
    out.push(below(X, 172, [0, 1, 2, 3, 4, 5, 6, 7, 8, 9], 'energy behind the wall (eV)', W), area(pts, 172, 'rgba(28,109,208,0.14)'), line(pts, THROUGH, 2));
    const peak = (e) => Math.max(...p.filter((q) => Math.abs(q[0] - e) < 0.3).map((q) => q[1]));
    [[0, 'unchanged'], [1, '+ 1 packet'], [2, '+ 2 packets'], [3, '+ 3'], [-1, '− 1 packet'], [-2, '− 2']].forEach(([m, name]) => { const e = v.E + m * v.photon, h = y(peak(e)); out.push(say(X(e) + (m === 0 ? 14 : 0), h - (m === 0 ? -4 : 20), name, { colour: INK, size: 12, anchor: m === 0 ? 's' : 'm', bold: m === 0 }), say(X(e) + (m === 0 ? 14 : 0), h - (m === 0 ? -20 : 6), `${e.toFixed(1)} eV`, { size: 11, anchor: m === 0 ? 's' : 'm' })); });
    return [W, H, out];
  },

  /** Chapter 10: the wall around uranium-238. */
  nucleus() {
    const W = 658, H = 236, n = NUCLEI.find((q) => q.name === 'Uranium-238'), { R, b } = halfLife(n, fitRadius().r0), V = (r) => n.Q * b / r, X = map(-78, 78, 0, W), y = map(0, 30, 190, 22), out = [];
    const right = span(R, 78, 160).map((r) => [X(r), y(V(r))]), left = right.map(([, h], i) => [X(-(R + (78 - R) * i / 160)), h]).reverse();
    for (const side of [left, right]) out.push(area(side, 190, 'rgba(106,111,176,0.22)'), line(side, WALL, 1.5));
    out.push(line([[X(-R), y(V(R))], [X(-R), 206]], WALL, 1.5), line([[X(R), y(V(R))], [X(R), 206]], WALL, 1.5), rule(X(-R), 206, X(R), 206, WALL, 1.5), rule(0, 190, X(-R), 190, '#c3c9d6'), rule(X(R), 190, W, 190, '#c3c9d6'));
    out.push(line([[X(-R) + 3, y(n.Q)], [X(R) - 3, y(n.Q)]], ENERGY, 2.2), line([[X(R), y(n.Q)], [X(b), y(n.Q)]], ENERGY, 1.4, 'stroke-dasharray="2 5"'), arrow(X(b), y(n.Q), W - 2, y(n.Q), ENERGY, 2));
    out.push(dot(X(0), y(n.Q) - 7, 6, ENERGY), say(X(0), y(n.Q) - 20, 'alpha particle', { size: 11, colour: INK, anchor: 'm' }), say(X(R) + 12, 34, `the wall is ${V(R).toFixed(0)} MeV high here`, { size: 12, colour: INK }));
    out.push(measure(X(R), X(b), 206, SOFT), say(X((R + b) / 2), 224, `it must tunnel through ${(b - R).toFixed(0)} femtometers`, { size: 12, colour: INK, anchor: 'm' }), say(W, y(n.Q) - 9, 'free', { size: 12, colour: INK, anchor: 'e' }), say(X(23), y(n.Q) - 6, `energy ${n.Q.toFixed(1)} MeV`, { size: 11, colour: '#8a5700', anchor: 'm' }));
    return [W, H, out];
  },

  /** Chapter 10: seventeen nuclei, measured and predicted. */
  halflives() {
    const W = 431, H = 268, fit = fitRadius(), X = map(3.9, 9.2, 92, W - 6), y = map(-8, 19, 224, 8), out = [];
    [[-6, 'a microsecond'], [0, 'a second'], [4.94, 'a day'], [7.5, 'a year'], [13.5, 'a million years'], [17.16, 'age of the Earth']].forEach(([l, name]) => out.push(rule(92, y(l), W, y(l)), say(86, y(l) + 3.6, name, { size: 10.6, colour: SOFT, anchor: 'e' })));
    out.push(below(X, 224, [4, 5, 6, 7, 8, 9], 'energy of the alpha particle (MeV)', W, (t) => String(t)));
    NUCLEI.forEach((n) => { const m = Math.log10(n.half), t = Math.log10(halfLife(n, fit.r0).seconds); out.push(rule(X(n.Q), y(m), X(n.Q), y(t), '#aab2c4', 1), dot(X(n.Q), y(t), 3.6, '#fff', `stroke="${SOFT}" stroke-width="1.3"`), dot(X(n.Q), y(m), 3.8, THROUGH)); });
    const name = (who, dx, dy, anchor = 's') => { const n = NUCLEI.find((q) => q.name === who); out.push(say(X(n.Q) + dx, y(Math.log10(n.half)) + dy, who.toLowerCase().replace(/^./, (c) => c.toUpperCase()), { size: 10.8, colour: INK, anchor })); };
    name('Uranium-238', 8, -4); name('Uranium-235', 9, 6); name('Radium-226', -9, 5, 'e'); name('Polonium-210', -8, 0, 'e'); name('Radon-222', 0, 19); name('Polonium-212', -9, 4, 'e');
    out.push(dot(X(7.35), y(17.4), 3.8, THROUGH), say(X(7.35) + 9, y(17.4) + 4, 'measured'), dot(X(7.35), y(15.4), 3.6, '#fff', `stroke="${SOFT}" stroke-width="1.3"`), say(X(7.35) + 9, y(15.4) + 4, 'from the formula'));
    return [W, H, out];
  },

  /** Chapter on alpha decay: half are gone after each half-life. */
  halving() {
    const W = 658, H = 128, out = [], roll = dice(93), rank = Array.from({ length: 64 }, (_, i) => [roll(), i]).sort((a, b) => a[0] - b[0]).map((q) => q[1]);
    [64, 32, 16, 8, 4].forEach((left, c) => {
      const x0 = c * 136, alive = new Set(rank.slice(0, left));
      for (let i = 0; i < 64; i++) out.push(dot(x0 + 6 + (i % 8) * 13.4, 7 + Math.floor(i / 8) * 11.6, 4.2, alive.has(i) ? THROUGH : '#e3e7ef'));
      out.push(say(x0 + 53, 106, `${left} left`, { size: 12.4, colour: INK, bold: true, anchor: 'm' }), say(x0 + 53, 121, ['at the start', 'after 1 half-life', 'after 2', 'after 3', 'after 4'][c], { size: 11, anchor: 'm' }));
    });
    return [W, H, out];
  },

  /** Chapter on current: why it falls. The level is that of the open gap, moved down by half the voltage. */
  fits() {
    const W = 658, H = 152, v = defaultsOf('pair'), out = [], [level] = resonances(sample((x) => BARRIERS.pair.V(v, x), -0.5, 0.5, 1500), 0.1, 6, kin), a = v.well / 2, b = a + v.d;
    [[1.8, 'At 1.8 volts it fits'], [3, 'At 3 volts it has sunk too low']].forEach(([U, title], i) => {
      const x0 = i * 346, X = map(-0.85, 0.85, x0, x0 + 312), y = map(-3.4, 8.2, 150, 20), E = level.E - U / 2;
      const V = (x) => (x < -b ? 0 : x > b ? -U : -U * (x + b) / (2 * b)) + (Math.abs(x) > a && Math.abs(x) < b ? v.V0 : 0), pts = [-0.85, -b, -b, -a, -a, a, a, b, b, 0.85].map((x, k) => [X(x), y(V(x + (k % 2 ? -1 : 1) * 1e-6))]);
      out.push(area(pts, 150, 'rgba(106,111,176,0.20)'), line(pts, WALL, 1.5), rect(X(-0.85), y(0.6), X(-b) - X(-0.85), y(0) - y(0.6), 'rgba(184,116,0,0.55)'));
      out.push(rule(X(-a), y(E), X(a), y(E), THROUGH, 2.6), say(x0, 12, title, { size: 12.4, bold: true, colour: INK }));
      if (i === 0) out.push(arrow(X(-b) - 2, y(0.3), X(-a) + 5, y(0.3), ENERGY, 2), arrow(X(a) + 2, y(0.3), X(0.8), y(0.3), THROUGH, 2)); else out.push(arrow(X(-b) - 40, y(0.3) - 12, X(-b) - 2, y(0.3) - 12, ENERGY, 2), arrow(X(-b) - 2, y(0.3) - 22, X(-b) - 40, y(0.3) - 22, BACK, 2));
    });
    return [W, H, out];
  },

  /** Chapter 11: the needle at four heights. */
  needle() {
    const W = 431, H = 162, out = [], drop = Math.exp(-0.2 * Math.sqrt(4.5 / kin));
    [0, 1, 2, 3].forEach((i) => {
      const x = 52 + i * 109, y = 70 - i * 11, now = 100 * drop ** i;
      out.push(`<path d="M${x - 17} ${y - 44}C${x - 12} ${y - 22} ${x - 6} ${y - 8} ${x} ${y}C${x + 6} ${y - 8} ${x + 12} ${y - 22} ${x + 17} ${y - 44}Z" fill="rgba(106,111,176,0.30)" stroke="${WALL}" stroke-width="1.2"/>`);
      for (let a = -2; a <= 2; a++) out.push(dot(x + a * 17, 114, 8.2, 'rgba(184,116,0,0.20)', `stroke="${ENERGY}" stroke-width="1"`));
      out.push(rule(x, y + 3, x, 104, THROUGH, Math.max(0.5, 7 * drop ** (i * 0.55)), 'stroke-linecap="round"'));
      out.push(say(x, 141, now >= 10 ? now.toFixed(0) : now >= 1 ? now.toFixed(1) : now.toFixed(2), { size: 17, bold: true, colour: '#14559f', anchor: 'm' }), say(x, 158, i ? `${(0.1 * i).toFixed(1)} nm higher` : 'current at the start', { size: 11, anchor: 'm' }));
    });
    return [W, H, out];
  },

  /** Chapter 12: a field tilts the wall at a metal surface. */
  tilt() {
    const W = 658, H = 250, X = map(-0.35, 1.7, 0, W), y = map(-3, 5, 242, 12), out = [];
    out.push(rect(0, y(0), X(0), 242 - y(0), 'rgba(106,111,176,0.26)'), rule(0, y(0), W, y(0), ENERGY, 1.2, 'stroke-dasharray="3 4"'));
    [[0.0001, FAINT], [4, WALL], [10, THROUGH]].forEach(([F, colour], i) => {
      const pts = span(0.0005, 1.7, 500).map((x) => [x, Math.max(-4, x < 0.12 ? Math.max(-4, 4.5 - F * x - 0.36 / x) : 4.5 - F * x - 0.36 / x)]).filter((q) => q[1] > -3).map(([a, b]) => [X(a), y(b)]);
      if (i) { const f = pts.filter((q) => q[1] < y(0)); out.push(area(f, y(0), i === 1 ? 'rgba(106,111,176,0.13)' : 'rgba(28,109,208,0.16)')); }
      out.push(line(pts, colour, 2.1));
    });
    out.push(say(X(1.69), y(4.62), 'no field: a wall without end', { anchor: 'e' }), say(X(1.12), y(1.05), '4 V per nm', { colour: '#474c8d', bold: true }), say(X(0.63), y(-1.6), '10 V per nm', { colour: '#14559f', bold: true }), say(6, y(0) + 20, 'metal', { colour: INK }), say(W, y(0) - 6, 'energy of the electron', { colour: '#8a5700', size: 10.8, anchor: 'e' }));
    return [W, H, out];
  },

  /** Chapter 12: current through two walls. */
  falling() {
    const W = 431, H = 158, v = defaultsOf('pair'), volts = span(0, 4, 40), amps = volts.map((U) => currentAt('pair', v, U, 0.6) / 1e8), X = map(0, 4, 30, W - 4), y = map(0, 6, 116, 8), pts = volts.map((U, i) => [X(U), y(amps[i])]);
    return [W, H, [beside(30, y, [0, 2, 4, 6], W - 4), below(X, 116, [0, 1, 2, 3, 4], 'voltage (V)', W - 4), area(pts, 116, 'rgba(28,109,208,0.10)'), line(pts, THROUGH, 2.3), say(X(0.98), y(2.6), 'current grows', { anchor: 'e', colour: INK }), say(X(2.45), y(3), 'more voltage,|less current', { colour: INK }), say(X(4), y(5.6), 'current, in 100 million amperes per cm²', { size: 10.4, colour: FAINT, anchor: 'e' })]];
  },

  /** Chapter 13: reading the hand. The three angles are the lab's own results. */
  dial() {
    const W = 431, H = 154, cx = 7, cy = 106, R = 346, out = [], at = (deg, r = R) => { const a = deg * Math.PI / 180; return [cx + r * Math.cos(a), cy - r * Math.sin(a)]; };
    out.push(line(span(-3, 14, 80).map((a) => at(a)), '#c3c9d6', 1.3));
    for (let a = -3; a <= 14; a++) { const [x1, y1] = at(a, R - (a % 4 ? 4 : 9)), [x2, y2] = at(a); out.push(rule(x1, y1, x2, y2, a % 4 ? '#c3c9d6' : SOFT, 1)); if (a % 4 === 0) { const [x, y] = at(a, R + 8); out.push(say(x, y + 4, `${a}°`, { size: 11, colour: INK }), say(x + 27, y + 4, a ? `${Math.round(a * 7.41)} as` : '', { size: 10.4, colour: FAINT })); } }
    for (const [deg, colour, width] of [[0, FAINT, 1.4], [1.3, WALL, 2.4], [8.5, THROUGH, 3]]) { const [x, y] = at(deg, R - 14); out.push(arrow(cx, cy, x, y, colour, width, deg ? 7 : 4.5)); }
    out.push(dot(cx, cy, 5, INK));
    out.push(say(52, 40, '8.5° with the atom’s|long-range pull', { colour: '#14559f', bold: true, size: 11.8 }), say(52, cy + 22, '1.3° with the long-range pull switched off', { colour: '#474c8d', bold: true, size: 11.8 }), say(52, cy + 39, 'gray: where the hand would point with no delay at all', { size: 11 }));
    return [W, H, out];
  },

  /** Chapter 14: two special waves and what they add up to. */
  twowaves() {
    const W = 658, H = 176, s = setup('wells', 3), B = 6, a = 36, half = 62, V = (x) => B * (x * x / (a * a) - 1) ** 2, [g, u] = boundStates(V, -2.15 * a, 2.15 * a, 1000 * KIN_ELECTRON / 0.067, 2), out = [];
    const at = (q, x) => { const i = Math.round((x - q.x0) / q.dx); return q.psi[Math.max(0, Math.min(q.psi.length - 1, i))]; }, sign = Math.sign(at(g, -a) * at(u, -a)), top = Math.max(...g.psi);
    const names = [['in step', (x) => at(g, x)], ['against each other', (x) => sign * at(u, x)], ['added: all on the left', (x) => (at(g, x) + sign * at(u, x)) / Math.SQRT2], ['half a swing later: right', (x) => (at(g, x) - sign * at(u, x)) / Math.SQRT2]];
    names.forEach(([name, psi], i) => {
      const x0 = [0, 172, 344, 516][i], X = map(-half, half, x0, x0 + 142), y = map(0, 14, 134, 24), mid = 92, colour = i < 2 ? ENERGY : THROUGH;
      const hill = span(-half, half, 120).map((x) => [X(x), y(Math.min(14, V(x)))]);
      out.push(area(hill, 134, 'rgba(106,111,176,0.17)'), line(hill, WALL, 1.1));
      const curve = span(-half, half, 160).map((x) => [X(x), mid - 34 * psi(x) / top]);
      out.push(area(curve, mid, i < 2 ? 'rgba(184,116,0,0.16)' : 'rgba(28,109,208,0.16)'), line(curve, colour, 2.1), say(x0 + 71, 156, name, { size: 11.8, colour: INK, anchor: 'm' }));
      if (i < 3) out.push(say(x0 + 157, 96, ['+', '=', '→'][i], { size: 20, colour: INK, anchor: 'm' }));
    });
    return [W, H, out];
  },

  /** Chapter 14: the swing in time, level and tilted. */
  swing() {
    const W = 431, H = 168, X = map(0, 42, 40, W - 4), y = map(0, 1, 128, 10), a = setup('wells', 3).exact, b = setup('wells', 3, { tilt: 0.5 }).exact, out = [beside(40, y, [0, 0.5, 1], W - 4, (t) => `${100 * t} %`), below(X, 128, [0, 10, 20, 30, 40], 'time (picoseconds)', W - 4)];
    const curve = (e) => span(0, 42, 300).map((t) => [X(t), y(e.swing * Math.sin(Math.PI * t / e.period) ** 2)]);
    out.push(line(curve(b), WALL, 2.1), line(curve(a), THROUGH, 2.3), say(X(14.2), y(0.86), 'level hollows', { colour: '#14559f', bold: true }), say(X(19.4), y(0.2), 'tilted', { colour: '#474c8d', bold: true, anchor: 'm' }));
    return [W, H, out];
  },

  /** Chapter 15: the four ways. A sketch. */
  ways() {
    const W = 658, H = 128, out = [], A = THROUGH, B = ENERGY;
    const one = (x0, name, a, b) => {
      const m = x0 + 66;
      out.push(rect(m - 3, 8, 6, 74, 'rgba(106,111,176,0.40)', 'rx="2"'));
      const go = (from, passes, y, colour) => { const s = from, end = passes ? -s : s; out.push(dot(m + s * 56, y, 5, colour), rule(m + s * 50, y, m + (passes ? -s * 40 : s * 8), y, colour, 1.8)); out.push(passes ? arrow(m - s * 36, y, m - s * 54, y, colour, 1.8) : rule(m + s * 8, y, m + s * 8, y + 12, colour, 1.8) + arrow(m + s * 8, y + 12, m + s * 52, y + 12, colour, 1.8)); return end; };
      go(-1, a, 24, A); go(1, b, 58, B);
      out.push(say(m, 104, name, { size: 11.8, colour: INK, anchor: 'm' }));
    };
    one(0, 'both go through', true, true); one(164, 'both bounce', false, false); one(352, 'only blue goes through', true, false); one(516, 'only amber goes through', false, true);
    out.push(say(148, 124, 'opposite sides', { size: 12, bold: true, colour: '#14559f', anchor: 'm' }), say(500, 124, 'same side', { size: 12, bold: true, colour: '#a3243f', anchor: 'm' }), rule(324, 6, 324, 122, GRID));
    return [W, H, out];
  },

  /** Chapter 15: the lab's results. */
  shares() {
    const W = 431, H = 118, out = [say(118, 11, 'opposite sides', { colour: '#14559f', bold: true }), say(W, 11, 'same side', { colour: '#a3243f', bold: true, anchor: 'e' })], X = map(0, 100, 118, W);
    [['electrons', 99.4], ['different particles', 50], ['light (bosons)', 0.6]].forEach(([name, p], i) => {
      const y = 22 + i * 33;
      out.push(say(110, y + 16, name, { size: 12, colour: INK, anchor: 'e' }), rect(118, y, Math.max(2, X(p) - 119), 23, THROUGH, 'rx="2"'), rect(X(p) + 1, y, W - X(p) - 1, 23, BACK, 'rx="2"'));
      if (p > 10) out.push(say(X(p) - 9, y + 16, `${p.toFixed(1)} %`, { colour: '#fff', bold: true, anchor: 'e', size: 12 }));
      if (p < 90) out.push(say(X(p) + 11, y + 16, `${(100 - p).toFixed(1)} %`, { colour: '#fff', bold: true, size: 12 }));
    });
    return [W, H, out];
  },

  /** Chapter 16: a cut through the ring of 48 atoms. */
  cut() {
    const W = 431, H = 186, atoms = SHAPES.circle.make(48, 7.13).map(snap), X = map(-10, 10, 28, W - 4), y = map(0, 3, 146, 12), pts = span(-10, 10, 260).map((x) => [x, densityAt(atoms, 0.01, 1, x, 0.02)]).map(([a, b]) => [X(a), y(Math.min(b, 3))]);
    const out = [beside(28, y, [0, 1, 2, 3], W - 4), below(X, 146, [-10, -5, 0, 5, 10], 'distance from the center (nm)', W - 4, (t) => String(t).replace('-', '−')), area(pts, 146, 'rgba(184,116,0,0.14)'), line(pts, ENERGY, 2.1)];
    for (const s of [-1, 1]) out.push(rule(X(7.13 * s), 20, X(7.13 * s), 146, WALL, 1.2, 'stroke-dasharray="3 3"'));
    out.push(say(X(7.4), 24, 'atom', { colour: '#474c8d' }), say(X(-7.4), 24, 'atom', { colour: '#474c8d', anchor: 'e' }));
    return [W, H, out];
  },

  /** Chapter 17: 48 paths of the same electron. */
  trails() {
    const W = 431, H = 318, { paths } = meeting(), X = map(-5, 5, 0, W), y = map(0, 6.6, 26, H - 6), out = [rect(X(-0.1), 14, X(0.1) - X(-0.1), H - 14, 'rgba(106,111,176,0.28)')];
    const through = paths.filter((p) => p[p.length - 1][1] > 0), back = paths.filter((p) => p[p.length - 1][1] <= 0);
    const draw = (list, colour, w) => list.map((p) => line(p.filter((q) => Math.abs(q[1]) <= 5).map(([t, x]) => [X(x), y(t)]), colour, w)).join('');
    out.push(draw(back, BACK, 1, 'opacity="0.6"'), draw(through, ENERGY, 1.5));
    out.push(say(X(-3.2), 11, 'all start here', { colour: INK, anchor: 'm' }), say(X(0.35), y(6.1), `${through.length} of ${paths.length}|get through`, { colour: '#8a5700', bold: true, size: 12 }), say(X(-4.95), y(2.75), `${back.length} turn back`, { colour: '#a3243f', bold: true, size: 12 }), arrow(W - 6, 26, W - 6, 78, SOFT), say(W - 14, 56, 'time', { anchor: 'e' }));
    return [W, H, out];
  },

  /** Chapter 18: place and speed on one map. */
  wigner() {
    const W = 658, H = 262, m = meeting().wigner, w = m[0].length, h = m.length, top = Math.max(...m.map((r) => Math.max(...r.map(Math.abs)))), c = Object.assign(document.createElement('canvas'), { width: w, height: h }), g = c.getContext('2d'), im = g.createImageData(w, h);
    const rgb = (s) => [1, 3, 5].map((i) => parseInt(s.slice(i, i + 2), 16)), up = rgb(THROUGH), down = rgb(BACK);
    m.forEach((row, r) => row.forEach((q, i) => { const a = Math.min(1, Math.abs(q) / top * 1.3) ** 0.55, t = q > 0 ? up : down, o = 4 * (r * w + i); for (let k = 0; k < 3; k++) im.data[o + k] = 255 + (t[k] - 255) * a; im.data[o + 3] = 255; }));
    g.putImageData(im, 0, 0);
    const X = map(-5.4, 5.4, 58, W), y = map(17, -17, 0, 236), out = [`<image href="${c.toDataURL('image/png')}" x="58" y="0" width="${W - 58}" height="236" preserveAspectRatio="none"/>`, rect(58, 0, W - 58, 236, 'none', 'stroke="#d5dae5"')];
    out.push(rule(58, y(0), W, y(0), '#aab2c4', 1), rect(X(-0.1), 0, X(0.1) - X(-0.1), 236, 'rgba(106,111,176,0.30)'), say(50, 46, 'moves|right', { anchor: 'e', colour: INK }), say(50, y(0) + 4, 'at rest', { anchor: 'e' }), say(50, 184, 'moves|left', { anchor: 'e', colour: INK }));
    out.push(say(X(3.4), 24, 'got through', { colour: '#14559f', bold: true, size: 12.4, anchor: 'm' }), say(X(-3), 229, 'bounced back', { colour: '#14559f', bold: true, size: 12.4, anchor: 'm' }), say(X(2.35), y(0) + 22, 'stripes: blue is above zero,|red is below zero', { colour: INK, size: 12 }));
    out.push(say(X(-5.4), 252, 'left of the wall', { size: 11 }), say(X(0), 252, 'the wall', { size: 11, anchor: 'm', colour: '#474c8d' }), say(W, 252, 'right of the wall', { size: 11, anchor: 'e' }));
    return [W, H, out];
  },

  /** Chapter 19: a packet is a sum of pure waves. */
  chord() {
    const W = 431, H = 228, X = map(-3, 3, 0, W), k0 = 9, out = [], sum = new Float64Array(601), xs = span(-3, 3, 600), waves = [-3, -2, -1, 0, 1, 2, 3].map((m) => [k0 + m * 1.05, Math.exp(-m * m / 4.5)]);
    waves.forEach(([k, a], i) => { const y = 11 + i * 19; xs.forEach((x, j) => { sum[j] += a * Math.cos(k * x); }); out.push(line(xs.map((x) => [X(x), y - 9 * a * Math.cos(k * x)]), ENERGY, 1.2)); });
    const top = Math.max(...sum), y = 192;
    out.push(rule(0, 151, W, 151, '#c3c9d6'), line(xs.map((x, j) => [X(x), y - 32 * sum[j] / top]), THROUGH, 2.1), say(0, 168, 'added together:', { colour: INK }));
    return [W, H, out];
  },

  /** Chapter 19, margin: one step. A sketch. */
  loop() {
    const W = 197, H = 226, out = [], box = (y, a, b, colour, tint) => out.push(rect(8, y, 176, 44, tint, 'rx="8"'), say(96, y + 19, a, { size: 12.2, colour: INK, anchor: 'm', bold: true }), say(96, y + 35, b, { size: 10.8, anchor: 'm' }));
    box(4, 'half a hill turn', 'point by point', WALL, 'rgba(106,111,176,0.20)'); box(72, 'a full movement turn', 'pure wave by pure wave', ENERGY, 'rgba(184,116,0,0.17)'); box(140, 'half a hill turn', 'point by point', WALL, 'rgba(106,111,176,0.20)');
    out.push(arrow(96, 50, 96, 70), arrow(96, 118, 96, 138), arrow(96, 186, 96, 204), say(96, 220, 'next step', { size: 11, anchor: 'm' }));
    return [W, H, out];
  },

  /** Chapter 20: a hard edge and a soft one. */
  edges() {
    const W = 658, H = 214, out = [], times = [3, 6.2, 9.6], layer = 3;
    ['the wave arrives', 'it meets the edge', 'afterwards'].forEach((t, i) => out.push(say(104 + i * 190, 12, t, { size: 12, colour: INK })));
    [['Hard|edge', { layer: 0, V: (x) => (x > 11.7 || x < -11.7 ? 400 : 0) }], ['Soft|edge', { layer }]].forEach(([name, o], r) => {
      const s = new Line({ n: 2048, L: 24, kin, dt: 0.002, ...o }).packet(3.4, 0.7, 4), y = 98 + r * 96;
      out.push(say(0, y - 42, name, { size: 13, bold: true, colour: INK }));
      times.forEach((t, c) => {
        s.until(t);
        const x0 = 104 + c * 190, X = map(2, 12, x0, x0 + 170), rho = s.density(), pts = [];
        for (let i = 0; i < s.n; i += 3) if (s.x[i] >= 2) pts.push([X(s.x[i]), y - Math.min(74, 104 * rho[i])]);
        if (r) for (let q = 0; q < 12; q++) out.push(rect(X(12 - layer + layer * q / 12), y - 70, (X(12) - X(9)) / 12 + 0.3, 70, `rgba(106,111,176,${(0.03 + 0.36 * (q / 12) ** 2).toFixed(3)})`)); else out.push(rect(X(11.7), y - 70, X(12) - X(11.7), 70, WALL));
        const colour = !r && c === 2 ? BACK : THROUGH;
        out.push(area(pts, y, !r && c === 2 ? 'rgba(196,49,79,0.16)' : 'rgba(28,109,208,0.16)'), line(pts, colour, 1.7), rule(x0, y, x0 + 170, y, '#c3c9d6'));
      });
    });
    out.push(say(104 + 380 + 6, 128, '', {}), say(104 + 380 + 60, 166, 'gone, without a splash', { size: 11.4, colour: INK, anchor: 'm' }));
    return [W, H, out];
  },
};

/** The bumpy hill of chapter 6 (eV, nm). */
function bumpy(x) { return 6 * Math.exp(-(((x + 0.1) / 0.26) ** 2)) + 3 * Math.exp(-(((x - 0.62) / 0.24) ** 2)); }

/** Numbers that the text quotes, calculated afresh: [value, how it is written]. */
export function facts() {
  const pc = (v, n = 1) => `${(100 * v).toFixed(n)} %`, wall = (o) => pc(setup('barrier', 3, o).exact.packet), res = setup('resonant', 2), [l] = res.exact.levels, w = setup('wells', 3).exact, U = halfLife(NUCLEI.find((n) => n.name === 'Uranium-238'), fitRadius().r0);
  const k4 = waveNumber(4, kin), thick = times(flatWall(5.5, 1.2), 4, kin);
  return {
    'wavelength-4eV': `${(2 * Math.PI / k4).toFixed(2)} nanometers`, 'speed-4eV': `${(Math.round(speed(k4, kin) * 100) * 10).toLocaleString('en-US')} kilometers`,
    'wall-start': wall({}), 'wall-half': wall({ d: 0.1 }), 'wall-double': wall({ d: 0.4 }), 'wall-high': wall({ V0: 6.5 }), 'wall-mass': wall({ mass: 2 }),
    'delay-max': `${thick.group.toFixed(2)} femtoseconds`, 'one-wall': pc(setup('resonant', 2, { count: 1, E: l.E }).exact.plane, 0), 'resonance-energy': `${l.E.toFixed(2)} eV`, 'resonance-life': `${l.lifetime.toFixed(1)} femtoseconds`,
    'resonance-miss': pc(setup('resonant', 2, { E: 1.8 }).exact.plane, 0), 'resonance-packet': pc(res.exact.packet, 0), 'bands': String(setup('resonant', 2, { count: 6 }).exact.levels.filter((q) => q.E < 2.5).length),
    'uranium-knocks': `${(U.tries / 1e20).toFixed(0)} × 10²⁰`, 'uranium-chance': `${(U.chance / 1e-39).toFixed(1)} × 10⁻³⁹`, 'uranium-years': `${(U.seconds / 3.15576e16).toFixed(0)} billion years`,
    'needle-drop': `1/${(Math.exp(0.2 * Math.sqrt(4.5 / kin))).toFixed(0)}`, 'swing-time': `${w.period.toFixed(0)} picoseconds`, 'swing-tilt': pc(setup('wells', 3, { tilt: 0.5 }).exact.swing, 0), 'swing-high': `${setup('wells', 3, { B: 8 }).exact.period.toFixed(0)} picoseconds`,
    ...Object.fromEntries([[5, 2], [7, 1], [10, 1]].map(([F, n]) => [`field-${F}`, pc(transmission(potentialOf('field', { ...defaultsOf('field'), F }, 1500), 4, kin), n)])),
    'corral-wave': `${(2 * Math.PI / Math.sqrt((0.44 + 0) / (kin / 0.38))).toFixed(0)} nanometers`, 'laser-turn': `${(800 / 299.792458).toFixed(1)} femtoseconds`, 'laser-degree': `${(800 / 299.792458 / 0.36).toFixed(1)} attoseconds`,
    'paths-through': pc(meeting().through, 0), 'proton': `10⁴⁶`, 'mass': kinElectron(1) > 0 ? 'ok' : '',
  };
}

/** Draw every <figure data-fig="name"> on the page. */
export function draw(root) {
  const slow = [];
  for (const box of root.querySelectorAll('[data-fig]')) {
    const t0 = performance.now(), [w, h, parts] = FIGURES[box.dataset.fig]();
    box.insertAdjacentHTML('afterbegin', `<svg viewBox="0 0 ${w} ${h}" width="${w}" height="${h}" role="img" aria-label="${box.dataset.alt ?? ''}">${parts.join('')}</svg>`);
    slow.push([box.dataset.fig, Math.round(performance.now() - t0)]);
  }
  return slow.filter((s) => s[1] > 400);
}
