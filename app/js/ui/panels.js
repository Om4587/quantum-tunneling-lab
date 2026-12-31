/**
 * The analysis dock and the results list: what to plot and what to report for
 * each kind of experiment.
 */
import { Chart, INK, valueAt } from './chart.js';
import { h, number, percent, power } from './dom.js';
import { UNITS, HBAR, speed, KIN_ELECTRON } from '../physics/units.js';
import { boundStates } from '../physics/bound.js';
import { resolve } from '../physics/experiments.js';
import { PhaseSpace, MomentumMap } from '../gpu/maps.js';

const line = (f, a, b, n = 240) => Array.from({ length: n + 1 }, (_, i) => { const x = a + (b - a) * i / n; return [x, f(x)]; });
const card = (title, unit, body) => h('section.card', h('header', h('h3', title, unit ? h('small', `  ${unit}`) : null)), body);

export class Dock {
  constructor(root, simulate) {
    this.root = root;
    this.app = simulate;
    this.log = {};                    // finished runs, per experiment, for charts that collect them
    this.tab = 'main';
  }

  get engine() { return this.app.engine; }

  /** Build charts for the experiment now loaded. */
  build() {
    this.clear();
    const { setup, experiment } = this.engine, u = UNITS[experiment.units];
    this.units = u;
    this.landscape = new Chart({ x: { label: `Position (${u.length})`, range: [-1, 1] }, y: { range: [0, 1] }, tip: (x) => this._landscapeTip(x), released: () => { this._static(); this.update(true); } });
    this.history = new Chart({ x: { label: `Time (${u.time})`, range: [0, 1] }, y: { range: [0, 1], percent: true }, tip: (t) => this._historyTip(t) });
    this.third = new Chart({ x: { label: '', range: [0, 1] }, y: { range: [0, 1] }, tip: (x) => this._thirdTip(x) });
    const kind = experiment.kind, first = {
      laser: 'The laser’s electric field', pair: 'What each electron meets', paint: 'Profile along the box',
    }[kind] ?? 'Energy landscape';
    const second = { decay: 'Still inside the nucleus', wells: 'In the right-hand well', pair: 'Which way out', laser: 'Electron set free', paint: 'Which side is it on' }[kind] ?? 'Where the electron is';
    const third = { flat: setup.photon ? 'Energy on arrival' : 'Transmission against energy', decay: 'Lifetime against energy', wells: 'Swing time against ridge height',
      pair: 'Two-particle interference', gap: 'Current against distance', laser: 'Where it flies', paint: 'Directions of travel' }[kind];
    const brief = { flat: setup.photon ? 'Arrival energy' : 'Transmission', gap: 'Current', wells: 'Swing time', pair: 'Interference', decay: 'Lifetime' }[kind] ?? third;
    this.tabs = [['main', third]];
    if (['flat', 'gap', 'wells'].includes(kind) && !setup.beam) this.tabs.push(['phase', 'Phase space']);
    if (this.engine.dims === 2 && ['flat', 'gap', 'pair', 'decay'].includes(kind)) this.tabs.push(['momentum', 'Momentum']);
    if (['laser', 'paint'].includes(kind)) this.tabs = [['momentum', third]];
    if (this.tabs.length > 2) this.tabs[0][1] = brief;      // three tabs need short names
    if (!this.tabs.some(([t]) => t === this.tab)) this.tab = this.tabs[0][0];
    this.mapCanvas = h('canvas.map');
    this.mapNote = h('p.mapnote');
    this.thirdBody = h('div.plotwrap');
    const buttons = this.tabs.map(([id, text]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(id === this.tab), onclick: () => this.show(id) }, text));
    const tablist = h('div.tabs', { role: 'tablist' }, ...buttons);
    this.tabButtons = buttons;
    this.root.replaceChildren(
      card(first, kind === 'laser' ? 'V/nm' : setup.V ? u.energy : '', this.landscape.root), card(second, '', this.history.root),
      h('section.card', h('header', this.tabs.length > 1 ? tablist : h('h3', this.tabs[0][1])), this.thirdBody));
    this.show(this.tab);
    this._static();
  }

  clear() {
    this.map?.destroy();
    this.map = null;
    this.mapKind = null;
  }

  async show(id) {
    this.tab = id;
    this.tabButtons.forEach((b, i) => b.setAttribute('aria-selected', String(this.tabs[i][0] === id)));
    this.clear();
    if (id === 'main') { this.thirdBody.replaceChildren(this.third.root); return; }
    this.mapCanvas = h('canvas.map');
    this.thirdBody.replaceChildren(this.mapCanvas, this.mapNote);
    this.mapNote.textContent = id === 'phase' ? 'Across: position. Up: momentum. Red is negative probability, which only a quantum state can have.' : '';
    const { gpu, solver } = this.engine, Type = id === 'phase' ? PhaseSpace : MomentumMap, canvas = this.mapCanvas;
    const map = await Type.create(gpu, canvas, solver);
    if (this.tab !== id || solver !== this.engine.solver || canvas !== this.mapCanvas) { map.destroy(); return; }
    this.map = map;
    this.mapKind = id;
    this.mapDirty = true;
  }

  // -------------------------------------------------------- unchanging parts

  _static() {
    const { setup, experiment } = this.engine, kind = experiment.kind, v = this.engine.values, half = setup.box[0] / 2;
    const top = Math.max(1.32 * setup.reference, 1.75 * setup.energy);
    this.potential = null;
    if (kind === 'laser') {
      const T = setup.duration, a = Math.max(...line((t) => Math.hypot(...setup.field(t)), 0, T).map((p) => p[1]));
      this.fields = [line((t) => setup.field(t)[0], 0, T, 400), line((t) => setup.field(t)[2], 0, T, 400)];
      this.landscape.options.x = { label: `Time (${this.units.time})`, range: [0, T] };
      this.landscape.options.y = { range: [-1.15 * a, 1.15 * a] };
    } else if (setup.V) {
      const reach = kind === 'gap' ? 1.6 : kind === 'flat' ? Math.min(half - setup.layer, Math.max(3 * setup.wall + 1.2, 3.2)) : half;
      const low = Math.min(0, ...line(setup.V, -reach, reach, 80).map((p) => p[1])), base = kind === 'gap' ? Math.min(low, 0) - 0.04 * top : low < -0.02 * top ? low * 1.1 : 0;
      if (!this.landscape.dragging) {
        this.landscape.options.x = { label: `Position (${this.units.length})`, range: [-reach, reach] };
        this.landscape.options.y = { label: '', range: [base, kind === 'wells' ? 2.1 * v.B : top * 1.02] };
      }
      this.potential = line(setup.V, -reach, reach, 900);
    } else {
      this.landscape.options.x = { label: `Position (${this.units.length})`, range: [-half, half] };
      this.landscape.options.y = { range: [0, 1], hidden: true };
    }
    this.landscape.handles = this._handles(v, top);
    const T = Number.isFinite(setup.duration) ? setup.duration : kind === 'wells' ? 2.2 * setup.exact.period : 3 * this.engine.pace;
    this.span = T;
    this.history.options.x.range = [0, T];
    this.history.options.y = kind === 'decay' ? { range: [0.05, 1.15], log: true, percent: true }
      : kind === 'laser' ? { range: [0, 0.05], percent: false } : { range: [0, 1.04], percent: true };
    this._thirdStatic(kind, v);
  }

  /** Grab the energy line or the barrier in the first chart to change them. */
  _handles(v, top) {
    const { setup, experiment } = this.engine, set = (c) => this.app.apply(c), limit = (id, x) => { const p = resolve(experiment.params.find((q) => q.id === id), this.engine.dims); return Math.min(p.max, Math.max(p.min, x)); };
    const kind = experiment.kind, list = [];
    if (['flat', 'decay', 'pair', 'gap'].includes(kind)) list.push({ axis: 'y', at: setup.energy, title: 'Drag to change the energy', drag: (y) => set({ E: limit('E', y) }) });
    if (kind === 'flat' || kind === 'pair') {
      const edge = kind === 'pair' ? v.d / 2 : setup.wall;
      list.push({ axis: 'y', at: v.V0, title: 'Drag to change the barrier height', within: (x) => Math.abs(x) < edge * 1.6 + 0.05, drag: (y) => set({ V0: limit('V0', y) }) });
      for (const s of [-1, 1]) {
        list.push({ axis: 'x', at: s * edge, title: 'Drag to change the barrier width', within: (x, y) => y < v.V0,
          drag: (x) => { const n = v.count ?? 1, w = Math.abs(x) * 2; set({ d: limit('d', n > 1 ? (w - (n - 1) * v.well) / n : w) }); } });
      }
    }
    if (kind === 'decay') list.push({ axis: 'y', at: v.B, title: 'Drag to change the barrier', drag: (y) => set({ B: limit('B', y) }) });
    if (kind === 'wells') list.push({ axis: 'y', at: v.B, title: 'Drag to change the ridge', within: (x) => Math.abs(x) < v.a * 0.5, drag: (y) => set({ B: limit('B', y) }) });
    return list.filter((q) => q.axis === 'x' || q.at < top * 1.05 || kind === 'wells');
  }

  _thirdStatic(kind, v) {
    const { setup, experiment } = this.engine, x = setup.exact, c = this.third;
    this.theory = null;
    const token = this.token = {};
    if (kind === 'flat' && !setup.photon) {
      const hi = Math.max(1.35 * setup.reference, 1.6 * setup.energy), exact = line(x.at, hi * 0.004, hi, 420), rough = line(x.wkbAt, hi * 0.004, hi, 160);
      const low = Math.max(1e-9, Math.min(1e-2, 10 ** Math.floor(Math.log10(Math.max(1e-9, exact[Math.floor(exact.length * 0.12)][1])))));
      c.options.x = { label: `Energy (${this.units.energy})`, range: [0, hi] };
      c.options.y = { range: [low, 1.6], log: true, percent: true };
      this.theory = { exact, rough: rough.filter(([e]) => e < setup.reference) };
    } else if (kind === 'flat') {
      const hi = this.engine.analysis.spectrum?.top ?? 2 * setup.energy;
      c.options.x = { label: `Energy (${this.units.energy})`, range: [0, hi] };
      c.options.y = { range: [0, 1.1], hidden: true };
    } else if (kind === 'decay') {
      const curve = [];
      const at = (E) => { let a = 0; const b = v.B * v.R / E, m = 300; for (let i = 0; i < m; i++) { const r = v.R + (i + 0.5) * (b - v.R) / m; a += Math.sqrt(Math.max(v.B * v.R / r - E, 0) / setup.kin) * (b - v.R) / m; } return Math.exp(2 * a) / Math.sqrt(E); };
      const fix = x.lifetime / at(v.E);
      for (let i = 0; i <= 160; i++) { const E = 4 + (Math.min(12, v.B * 0.985) - 4) * i / 160; curve.push([E, fix * at(E)]); }
      c.options.x = { label: `Particle energy (${this.units.energy})`, range: [4, Math.min(12, v.B)] };
      c.options.y = { range: [10 ** Math.floor(Math.log10(curve[160][1])), 10 ** Math.ceil(Math.log10(curve[0][1]))], log: true };
      this.theory = { curve };
    } else if (kind === 'gap') {
      const curve = [], setupAt = (gap) => experiment.setup({ ...v, gap }, this.engine.dims, 'draft').exact.packet;
      for (let i = 0; i <= 26; i++) { const g = 0.06 + 0.44 * i / 26; curve.push([g, setupAt(g)]); }
      c.options.x = { label: `Gap (${this.units.length})`, range: [0.05, 0.5] };
      c.options.y = { range: [1e-6, 1], log: true, percent: true };
      this.theory = { curve };
    } else if (kind === 'pair') {
      const T = x.packet, sign = { Fermions: 1, Bosons: -1, Distinguishable: 0 };
      const curve = (s) => line((lag) => T * T + (1 - T) ** 2 + 2 * T * (1 - T) * s * Math.exp(-lag * lag / (4 * setup.sigma ** 2)), -3, 3, 160);
      c.options.x = { label: 'Delay of the second electron (nm)', range: [-3, 3] };
      c.options.y = { range: [0, 1.08], percent: true };
      this.theory = { fermions: curve(sign.Fermions), bosons: curve(sign.Bosons), classical: curve(0) };
    } else if (kind === 'wells') {
      c.options.x = { label: 'Ridge height (meV)', range: [4, 14] };
      c.options.y = { range: [1, 1000], log: true };
      this.theory = { curve: [] };
      const half = setup.box[0] / 2;
      const work = (B) => {                    // a few levels per idle slice, so dragging stays smooth
        if (token !== this.token || B > 14) return;
        const V = (q) => Math.min(B * (q * q / (v.a * v.a) - 1) ** 2, 12 * B), [g, u] = boundStates(V, -half, half, setup.kin, 2, 1200);
        this.theory.curve.push([B, 2 * Math.PI * HBAR / (u.E - g.E)]);
        setTimeout(() => work(B + 0.5), 12);
      };
      work(4);
    }
  }

  // ------------------------------------------------------------ live parts

  /** Refresh all charts from the latest measurement. */
  update(force = false) {
    const a = this.engine.analysis;
    if (!a?.now || (!force && document.hidden)) return;
    this._landscape(a);
    this._history(a);
    if (this.tab === 'main') this._third(a);
  }

  _landscape(a) {
    const { setup, experiment, solver } = this.engine, kind = experiment.kind, c = this.landscape, y = c.options.y.range;
    if (kind === 'laser') {
      c.set({ series: [
        { points: this.fields[0], colour: INK.energy, label: 'sideways', labelAt: 0.3, name: 'field x' },
        { points: this.fields[1], colour: INK.through, label: 'up', labelAt: 0.62, name: 'field y' }],
        marks: [{ x: Math.min(a.now.t, setup.duration), dash: [], colour: INK.ink2 }] });
      return;
    }
    const range = c.options.x.range, x0 = solver.origin[0], dx = solver.h[0], every = Math.max(1, Math.floor((range[1] - range[0]) / dx / 460));
    let peak = 0;
    for (const d of a.now.m.density) peak = Math.max(peak, d);
    this.densityPeak = Math.max(peak, (this.densityPeak && this.densityFor === a ? this.densityPeak : 0) * 0.985);
    this.densityFor = a;
    const base = setup.V ? setup.energy : 0, tall = (setup.V ? 0.34 : 0.9) * (y[1] - y[0]) / Math.max(this.densityPeak, 1e-30), density = [];
    for (let i = 0; i < a.now.m.density.length; i += every) {
      const x = x0 + i * dx;
      if (x >= range[0] && x <= range[1]) density.push([x, base + a.now.m.density[i] * tall]);
    }
    const series = [];
    if (this.potential) series.push({ points: this.potential, colour: INK.wall, width: 1.5, fill: 'rgba(143,155,255,0.13)', name: 'potential', base: y[0] });
    series.push({ points: density, colour: INK.through, width: 1.8, fill: 'rgba(47,143,239,0.24)', base, name: 'probability density' });
    const u = this.units.energy, marks = [];
    if (kind === 'wells') setup.levels.slice(0, 2).forEach((E, i) => marks.push({ y: E, colour: INK.energy, dash: i ? [2, 3] : [], label: i ? undefined : `levels ${number(setup.levels[0])} and ${number(setup.levels[1])} ${u}`, side: 'left' }));
    else if (setup.V) marks.push({ y: setup.energy, colour: INK.energy, dash: [], width: 1.4, label: `energy ${number(setup.energy)} ${u}`, side: 'left', below: true });
    c.set({ series, marks });
  }

  _landscapeTip(x) {
    const { setup, experiment } = this.engine, a = this.engine.analysis;
    if (!a?.now) return null;
    if (experiment.kind === 'laser') { const f = setup.field(x); return [['sideways', `${number(f[0])} V/nm`, INK.energy], ['up', `${number(f[2])} V/nm`, INK.through]]; }
    const i = Math.round((x - this.engine.solver.origin[0]) / this.engine.solver.h[0]), rows = [['position', `${number(x)} ${this.units.length}`]];
    if (setup.V) rows.push(['potential', `${number(setup.V(x))} ${this.units.energy}`, INK.wall]);
    rows.push(['chance here', percent(a.now.m.density[i] ?? 0) + ' per cell', INK.through]);
    return rows;
  }

  _history(a) {
    const { setup, experiment } = this.engine, kind = experiment.kind, c = this.history, t = a.t, s = a.series;
    const zip = (y) => t.map((q, i) => [q, y[i]]);
    // A run without an end keeps scrolling its time axis.
    if (a.now.t > c.options.x.range[1]) c.options.x.range = [0, a.now.t * 1.25];
    const T = c.options.x.range[1];
    if (kind === 'decay') {
      const L = setup.exact.lifetime, at0 = a.fit?.at0 ?? 1;
      c.options.y.range[0] = Math.min(0.05, 10 ** Math.floor(Math.log10(Math.max(1e-6, Math.exp(-T / L)))));
      c.set({ series: [{ points: line((q) => at0 * Math.exp(-q / L), 0, T, 60), colour: INK.ink2, dash: [5, 5], width: 1.4, label: 'exact theory', labelAt: 0.82, labelDy: -12, name: 'exact' },
        { points: zip(s.left), colour: INK.through, label: 'simulation', name: 'inside' }] });
    } else if (kind === 'wells') {
      const x = setup.exact, w = 2 * Math.PI / x.period;
      c.set({ series: [{ points: line((q) => 0.5 * x.swing * (1 - Math.cos(w * q)), 0, T, 240), colour: INK.ink2, dash: [5, 5], width: 1.4, name: 'exact without repulsion' },
        { points: zip(s.right), colour: INK.through, name: 'right well' }], marks: [] });
    } else if (kind === 'pair') {
      c.set({ series: [{ points: zip(s.right), colour: INK.through, label: 'opposite sides', name: 'opposite sides' }, { points: zip(s.left), colour: INK.back, label: 'same side', name: 'same side' }],
        marks: [{ y: 0.5, label: 'coin toss', side: 'left', colour: INK.ink3 }] });
    } else if (kind === 'laser') {
      const top = Math.max(0.01, ...s.right) * 1.25;
      c.options.y.range = [0, top];
      c.options.y.percent = top > 0.08;
      c.set({ series: [{ points: zip(s.right), colour: INK.through, name: 'freed fraction' }] });
    } else {
      const through = kind === 'paint' ? 'right half' : 'through', back = kind === 'paint' ? 'left half' : 'in front', series = [];
      const exact = setup.beam ? setup.exact.plane : kind === 'flat' && !setup.photon ? this._exact() : undefined;
      series.push({ points: zip(s.left), colour: INK.back, label: back, name: back }, { points: zip(s.right), colour: INK.through, label: through, name: through });
      if (kind === 'flat' && !setup.beam) series.push({ points: zip(s.inside), colour: INK.wall, width: 1.3, name: 'inside barrier' });
      c.set({ series, marks: exact === undefined ? [] : [{ y: exact, label: `exact ${percent(exact)}`, side: 'right', colour: INK.ink2, dash: [5, 5] }] });
    }
  }

  _exact() {
    const { setup } = this.engine;
    if (this.exactFor !== setup) { this.exactFor = setup; this.exactValue = setup.exact.packet; }
    return this.exactValue;
  }

  _historyTip(t) {
    const a = this.engine.analysis;
    if (!a) return null;
    const rows = [['time', `${number(t)} ${this.units.time}`]];
    for (const s of this.history.series) { const y = valueAt(s.points, t); if (y !== null) rows.push([s.label ?? s.name, percent(y), s.colour]); }
    return rows;
  }

  _third(a) {
    const { setup, experiment } = this.engine, kind = experiment.kind, c = this.third, v = this.engine.values, series = [], marks = [];
    if (!this.theory && kind !== 'flat') return;
    if (kind === 'flat') {
      const m = a.measuredSpectrum();
      if (setup.photon) {
        if (m) {
          const top = Math.max(...m.through.map((p) => p[1]), 1e-9), base = Math.max(...m.incoming.map((p) => p[1]));
          series.push({ points: m.incoming.map(([x, y]) => [x, y / base * 0.98]), colour: INK.energy, width: 1.2, fill: 'rgba(194,145,26,0.12)', label: 'arriving', labelAt: 0.56, name: 'arriving' },
            { points: m.through.map(([x, y]) => [x, y / top * 0.98]), colour: INK.through, fill: 'rgba(47,143,239,0.18)', name: 'transmitted' });
        }
        for (let n = -3; n <= 4; n++) { const E = setup.energy + n * setup.photon; if (E > 0 && E < c.options.x.range[1]) marks.push({ x: E, colour: n ? INK.ink3 : INK.energy, label: n === 0 ? 'E' : Math.abs(n) === 1 ? `${n > 0 ? '+' : '−'}1 photon` : `${n > 0 ? '+' : '−'}${Math.abs(n)}`, at: 0 }); }
        c.set({ series, marks, note: m ? '' : 'Needs a pulse arriving straight on' });
        return;
      }
      series.push({ points: this.theory.rough, colour: INK.ink3, dash: [2, 4], width: 1.4, label: 'rule of thumb', labelAt: 0.4, labelAlign: 'left', labelDy: 12, name: 'WKB' },
        { points: this.theory.exact, colour: INK.ink2, width: 1.6, label: 'exact', labelAt: 0.97, name: 'exact' });
      if (m) {
        const lo = c.options.y.range[0], span = Math.log10(1 / lo);
        series.unshift({ points: m.incoming.map(([x, y]) => [x, lo * 10 ** (0.4 * span * y)]), width: 0, colour: INK.energy, fill: 'rgba(194,145,26,0.16)', name: 'energies in the packet' });
        if (m.settled) series.push({ points: m.points.filter((_, i) => i % 2 === 0), dots: true, colour: INK.through, name: 'measured' });
      }
      marks.push({ x: setup.energy, colour: INK.energy, dash: [], label: undefined });
      if (setup.beam) series.push({ points: [[setup.energy, a.now.right]], dots: true, size: 4, colour: INK.through, name: 'measured' });
    } else if (kind === 'decay') {
      series.push({ points: this.theory.curve, colour: INK.ink2, width: 1.6, label: 'Gamow’s law', labelAt: 0.35, labelAlign: 'left', name: 'theory' });
      if (a.fit) series.push({ points: [[v.E, a.fit.lifetime]], dots: true, size: 4, colour: INK.through, label: 'measured', labelDx: 10, labelAlign: 'left', name: 'measured' });
      marks.push({ x: v.E, colour: INK.energy, dash: [] });
    } else if (kind === 'gap') {
      const runs = this.log[experiment.id] ?? [];
      series.push({ points: this.theory.curve, colour: INK.ink2, width: 1.6, label: 'flat surfaces, exact', labelAt: 0.55, labelAlign: 'left', name: 'one-dimensional theory' },
        { points: a.now.t > 0.7 * setup.duration ? [...runs, [v.gap, a.now.right]] : runs, dots: true, size: 3.4, colour: INK.through, name: 'simulated tip' });
      marks.push({ x: v.gap, colour: INK.energy, dash: [] });
    } else if (kind === 'pair') {
      const key = v.kind === 'Fermions' ? 'fermions' : v.kind === 'Bosons' ? 'bosons' : 'classical';
      series.push({ points: this.theory.fermions, colour: INK.ink2, width: key === 'fermions' ? 2 : 1, label: 'fermions', labelAt: 0.62, name: 'fermions', alpha: key === 'fermions' ? 1 : 0.55 },
        { points: this.theory.classical, colour: INK.ink3, dash: [4, 4], width: 1.2, label: 'classical', labelAt: 0.05, labelAlign: 'left', name: 'classical' },
        { points: this.theory.bosons, colour: INK.ink2, width: key === 'bosons' ? 2 : 1, label: 'bosons', labelAt: 0.62, labelDy: 10, name: 'bosons', alpha: key === 'bosons' ? 1 : 0.55 });
      const done = a.now.t > 0.55 * setup.duration, runs = (this.log[experiment.id] ?? []).slice();
      series.push({ points: done ? [...runs, [v.lag, a.now.right]] : runs, dots: true, size: 3.6, colour: INK.through, name: 'measured' });
      marks.push({ x: v.lag, colour: INK.energy, dash: [] });
    } else if (kind === 'wells') {
      const pts = this.theory.curve, top = pts.length ? Math.max(...pts.map((p) => p[1])) : 100;
      c.options.y.range = [1, 10 ** Math.ceil(Math.log10(Math.max(top, 11)))];
      series.push({ points: pts, colour: INK.ink2, width: 1.6, label: 'exact', labelAt: 0.5, labelAlign: 'left', name: 'exact period' });
      if (a.fit) series.push({ points: [[v.B, a.fit.period]], dots: true, size: 4, colour: INK.through, label: 'measured', labelDx: 10, labelAlign: 'left', name: 'measured' });
      marks.push({ x: v.B, colour: INK.energy, dash: [] });
    }
    c.set({ series, marks, note: '' });
  }

  _thirdTip(x) {
    const rows = [], { experiment } = this.engine, kind = experiment.kind, u = this.units;
    rows.push([{ flat: 'energy', decay: 'energy', gap: 'gap', pair: 'delay', wells: 'ridge' }[kind] ?? 'x', `${number(x)} ${{ gap: u.length, pair: u.length }[kind] ?? u.energy}`]);
    for (const s of this.third.series) {
      if (s.dots || s.width === 0) continue;
      const y = valueAt(s.points, x);
      if (y === null) continue;
      rows.push([s.name, kind === 'decay' || kind === 'wells' ? `${number(y)} ${u.time}` : this.engine.setup.photon ? number(y) : percent(y), s.colour]);
    }
    return rows;
  }

  /** Redraw the phase-space or momentum map; called a few times a second. */
  drawMap() {
    if (!this.map || this.engine.busy) return;
    const box = this.mapCanvas.getBoundingClientRect(), d = Math.min(window.devicePixelRatio || 1, 1.5);
    const w = Math.max(16, Math.round(box.width * d)), t = Math.max(16, Math.round(box.height * d));
    if (this.mapCanvas.width !== w || this.mapCanvas.height !== t) { this.mapCanvas.width = w; this.mapCanvas.height = t; }
    const { setup, solver, experiment, analysis } = this.engine;
    if (this.mapKind === 'phase') {
      const half = setup.box[0] / 2 - (setup.layer ?? 0) * 0.6;
      if (this.normFor !== analysis) {
        this.normFor = analysis;
        this.phaseNorm = analysis.last.m.re.reduce((s, r, i) => s + r * r + analysis.last.m.im[i] ** 2, 0) * solver.h[0];
      }
      const p = experiment.kind === 'wells' ? 0.16 : 1.5 * setup.k0;
      this.map.draw({ x0: -half, x1: half, p, gain: 0.75 / Math.max(this.phaseNorm, 1e-30), wall: experiment.kind === 'wells' ? 0 : setup.wall ?? 0 });
    } else {
      const laser = experiment.kind === 'laser', k = laser ? setup.exact.drift : setup.k0;
      // Brightness: the probability shared out over the wave numbers it is likely to fill.
      const freed = laser ? Math.max(analysis?.now?.right ?? 0, 1e-6) : 1, cellsPerK = setup.box[0] * setup.box[2] / (4 * Math.PI ** 2);
      const filled = cellsPerK * (laser ? 0.45 * k * k : 2.2 / (setup.sigma ?? 1) ** 2);
      this.map.draw({ span: laser ? 1.9 * k : 1.7 * k, ring: k, hole: laser ? setup.wall : 0, gain: 0.5 * filled / (freed * solver.cells) });
      this.mapNote.textContent = laser ? 'Speed and direction of the freed electron. Dashed ring: the speed the laser alone would give.' : 'Speed and direction of travel. Dashed ring: the launch speed.';
    }
  }

  /** Remember a finished run for the charts that collect them. */
  finish() {
    const { experiment, values: v, analysis: a } = this.engine;
    if (!a?.now) return;
    const x = { gap: v.gap, pair: v.lag }[experiment.kind];
    if (x === undefined) return;
    const runs = (this.log[experiment.id] ??= []).filter((p) => Math.abs(p[0] - x) > 1e-3);
    runs.push([x, a.now.right]);
    this.log[experiment.id] = runs.slice(-30);
  }
}

// ---------------------------------------------------------------- results

const row = (label, value, note, role) => ({ label, value, note, role });

/** Headline number and supporting rows for the current experiment. */
export function results(engine, exact) {
  const { setup, experiment, values: v, analysis: a } = engine, n = a?.now, u = UNITS[experiment.units], x = setup.exact, rows = [];
  if (!n) return { rows };
  const k = setup.k0, kin = setup.kin, agree = (got, want, within) => (Math.abs(got - want) <= within ? 'match' : undefined);
  let hero;
  switch (experiment.kind) {
    case 'flat': {
      const settled = setup.beam ? n.t > 0.6 * (setup.box[0] / speed(setup.kx, kin)) * 2 : n.inside < 0.003 && n.t > 0.5 * setup.duration;
      hero = { label: setup.beam ? 'of the beam gets through' : 'chance of getting through', value: percent(n.right),
        exact: setup.photon ? undefined : percent(exact), state: settled && !setup.photon ? agree(n.right, exact, Math.max(0.004, 0.02 * exact)) : undefined };
      if (!setup.beam) rows.push(row('Bounced back', percent(n.left), '', 'back'), row('Inside the barrier now', percent(n.inside)));
      if (setup.photon) rows.push(row('Without shaking', percent(exact), 'exact'));
      rows.push(row('Rule of thumb (WKB)', percent(setup.exact.wkb)));
      const l = x.levels?.[0];
      if (l) rows.push(row('Trapped level', `${number(l.E, 4)} ${u.energy}`, `holds for ${number(l.lifetime)} ${u.time}`, 'energy'));
      const t = x.times;
      rows.push(row('Time spent in the barrier', `${number(t.dwell)} ${u.time}`, `free flight ${number(t.free)}`), row('Delay of the peak', `${number(t.group)} ${u.time}`));
      rows.push(row('Wavelength', `${number(2 * Math.PI / k)} ${u.length}`), row('Speed', `${number(speed(k, kin) * 1000)} km/s`));
      break;
    }
    case 'gap':
      hero = { label: 'crosses the gap', value: percent(n.right) };
      rows.push(row('Flat surfaces, exact', percent(exact), 'for comparison'), row('Drop per 0.1 nm', `${number(x.perTenth)}×`, 'from the work function'), row('Bounced back', percent(n.left), '', 'back'), row('Wavelength', `${number(2 * Math.PI / k)} ${u.length}`));
      break;
    case 'decay':
      hero = { label: 'still inside', value: percent(n.left) };
      rows.push(row('Lifetime, measured', a.fit ? `${number(a.fit.lifetime, 4)} ${u.time}` : 'measuring…', '', 'through'), row('Lifetime, exact', `${number(x.lifetime, 4)} ${u.time}`, a.fit ? agree(a.fit.lifetime, x.lifetime, 0.03 * x.lifetime) && 'match' : ''),
        row('Gamow’s 1928 estimate', `${number(x.gamow)} ${u.time}`), row('Half-life', `${number(x.lifetime * Math.LN2)} ${u.time}`, `1 zs = ${power(-21)} s`), row('Wall crossed', `${number(setup.rim - v.R)} ${u.length}`, 'too high to climb', 'wall'));
      break;
    case 'laser': {
      hero = { label: 'of the electron set free', value: percent(n.right) };
      rows.push(row('Bound by', `${number(setup.binding)} eV`), row('One degree of angle', `${number(x.attosecondsPerDegree)} as`, `1 as = ${power(-18)} s`));
      if (engine.clock) rows.push(row('Clock hand points to', `${engine.clock.angle.toFixed(1)}°`, `= ${number(Math.abs(engine.clock.angle) * x.attosecondsPerDegree)} as`, 'through'));
      else rows.push(row('Clock hand points to', v.eps < 0.6 ? 'needs a turning field' : 'read after the pulse'));
      rows.push(row('With no pull at all', '0°', 'if tunneling takes no time'));
      break;
    }
    case 'wells':
      hero = { label: 'in the right-hand well', value: percent(n.right) };
      rows.push(row('Swing time, measured', a.fit ? `${number(a.fit.period, 4)} ${u.time}` : 'measuring…', '', 'through'), row('Swing time, exact', `${number(x.period, 4)} ${u.time}`, v.g ? 'without repulsion' : a.fit ? agree(a.fit.period, x.period, 0.02 * x.period) && 'match' : ''),
        row('Level splitting', `${number(x.split)} ${u.energy}`, '', 'energy'), row('Energy below the ridge', `${number(v.B - setup.energy)} ${u.energy}`));
      break;
    case 'pair': {
      hero = { label: 'leave on opposite sides', value: percent(n.right) };
      rows.push(row('Leave together', percent(n.left), '', 'back'), row('Two coins would give', percent(exact ** 2 + (1 - exact) ** 2)), row('One electron gets through', percent(exact), 'exact'));
      break;
    }
    default:
      hero = { label: 'in the right half', value: percent(n.right) };
      rows.push(row('In the left half', percent(n.left), '', 'back'), row('Wavelength', `${number(2 * Math.PI / k)} ${u.length}`), row('Speed', `${number(speed(k, kin) * 1000)} km/s`));
  }
  if (engine.paths.on && a.paths && ['flat', 'gap', 'paint'].includes(experiment.kind) && !setup.beam) rows.splice(1, 0, row('Paths that got through', percent(a.paths.through), `of ${a.paths.count.toLocaleString('en-US')}`, 'energy'));
  return { hero, rows };
}

export { KIN_ELECTRON };
