/** Workspace: exact transmission through any barrier, resonances, currents and real nuclei. */
import { h, number, percent, save, toast, power } from './dom.js';
import { slider, segmented } from './controls.js';
import { Chart, INK, valueAt } from './chart.js';
import { HeatMap, ROWS, SLICES } from '../gpu/heat.js';
import { BARRIERS, NODES, NUCLEI, defaultsOf, potentialOf, kinOf, halfLife, fitRadius, sayTime } from '../physics/shapes.js';
import { scatter, transmission, wkb, wave, resonances, times } from '../physics/scatter.js';
import { HBAR } from '../physics/units.js';
import { Pool } from '../pool.js';

const line = (f, a, b, n) => Array.from({ length: n + 1 }, (_, i) => { const x = a + (b - a) * i / n; return [x, f(x)]; });

export class Spectrum {
  constructor(lab) {
    this.lab = lab;
    this.id = 'pair';
    this.values = Object.fromEntries(Object.keys(BARRIERS).map((id) => [id, defaultsOf(id)]));
    this.pool = new Pool(new URL('../physics/worker.js', import.meta.url));
    this.phase = 0;
    this.nucleus = NUCLEI[1];
    this._build();
  }

  get v() { return this.values[this.id]; }
  get shape() { return BARRIERS[this.id]; }

  // ------------------------------------------------------------- interface

  _build() {
    this.items = [...Object.entries(BARRIERS).map(([id, b]) => [id, b.name, b.note]), ['nuclei', 'Radioactive nuclei', 'Real half-lives from tunneling']].map(([id, name, note]) =>
      h('button.item', { type: 'button', 'data-id': id, onclick: () => this.pick(id) }, h('span.text', h('b', name), h('small', note))));
    this.controls = h('div.controls');
    this.landscape = new Chart({ x: { label: 'Position (nm)', range: [-1, 1] }, y: { range: [0, 8] }, tip: (x) => this._where(x), pad: { left: 46 }, released: () => this.compute() });
    this.curve = new Chart({ x: { label: 'Energy (eV)', range: [0, 8] }, y: { range: [1e-6, 1.6], log: true, percent: true }, tip: (E) => this._read(E), pick: (E) => this._pickEnergy(E) });
    this.map = h('canvas.map');
    this.mapTip = h('div.tip');
    this.axis = segmented({ options: [['d', 'Width']], value: 'd' }, () => {});
    this.mapBox = h('div.plotwrap', h('div.plot', this.map, this.mapTip), this.mapFoot = h('div.mapfoot'));
    this.side = new Chart({ x: { label: 'Voltage (V)', range: [0, 5] }, y: { range: [0, 1] }, tip: (x) => this._sideTip(x), pick: (x) => this._pickSide(x), pad: { left: 50 } });
    this.sideTitle = h('h3', '');
    this.hero = h('div.hero');
    this.table = h('dl.results');
    this.levels = h('div.levels');
    this.mapTitle = h('header', h('h3', 'Transmission map'), this.axisBox = h('div'));
    this.send = h('button.chip', { type: 'button', onclick: () => this._simulate() }, 'Simulate this barrier');
    const root = this.root = this.lab.shell.root.querySelector('#space');
    root.replaceChildren(
      h('nav.rail', h('h2', 'Barriers'), h('div.items', ...this.items)),
      h('div.bench', h('section.card.wide', h('header', this.title = h('h3', ''), this.hint = h('span.hint', '')), this.landscape.root),
        this.curveCard = h('section.card', h('header', this.curveTitle = h('h3', 'Transmission against energy')), this.curve.root),
        this.mapCard = h('section.card', this.mapTitle, this.mapBox)),
      h('aside.inspector', this.hero, this.table, this.levels, this.sendBox = h('div.tries', this.send), this.controlsTitle = h('h2', 'Controls'), this.controls, h('section.card.side', h('header', this.sideTitle), this.side.root)));
    this.map.addEventListener('pointerdown', (e) => { this.sweeping = true; this.map.setPointerCapture(e.pointerId); this._mapPick(e, true); });
    this.map.addEventListener('pointermove', (e) => this._mapPick(e, this.sweeping));
    this.map.addEventListener('pointerup', () => { this.sweeping = false; });
    this.map.addEventListener('pointerleave', () => { this.mapTip.className = 'tip'; });
    this.pick(this.id);
  }

  show() { this.off = false; if (!this.heat) HeatMap.create(this.lab.gpu, this.map).then((m) => { this.heat = m; this._loadMap(); }); }
  hide() { this.off = true; }

  pick(id) {
    this.items.forEach((b) => b.setAttribute('aria-current', String(b.dataset.id === id)));
    this.nuclei = id === 'nuclei';
    this.mapCard.hidden = this.sendBox.hidden = this.nuclei;
    this.curveCard.classList.toggle('wide', this.nuclei);
    if (this.nuclei) { this._nuclei(); return; }
    this.id = id;
    const b = this.shape;
    this.axisId = b.second[0];
    this.axis = segmented({ options: b.second.map((s) => [s, b.params.find((p) => p.id === s).label]), value: this.axisId }, (a) => { this.axisId = a; this._loadMap(); });
    this.axisBox.replaceChildren(this.axis);
    this.sliders = Object.fromEntries(b.params.map((p) => [p.id, slider({ ...p, value: this.v[p.id], initial: p.value }, (x) => { this.v[p.id] = x; this.compute(p.id === 'E'); })]));
    this.controls.replaceChildren(...Object.values(this.sliders));
    this.sendBox.hidden = this.send.hidden = !['wall', 'pair'].includes(id);
    this.controlsTitle.textContent = 'Controls';
    this.title.textContent = 'Potential and electron wave, eV';
    this.curveTitle.textContent = 'Transmission against energy';
    this.hint.textContent = b.nodes ? 'Drag the points or the energy line' : 'Drag the energy line';
    this.compute();
  }

  // ------------------------------------------------------------ calculation

  /** Recompute; when only the energy changed, the slow curves can stay. */
  compute(energyOnly = false) {
    if (this.nuclei) return;
    const v = this.v, b = this.shape, kin = kinOf(v), pot = potentialOf(this.id, v);
    this.pot = pot;
    const highest = Math.max(...pot.v, 0.05), top = Math.max(1.35 * highest, 1.15 * v.E, 0.2), reach = Math.max(1.1, 0.55 * (pot.x1 - pot.x0)), mid = (pot.x0 + pot.x1) / 2;
    // Extend the picture into the leads, where the wave is free.
    const span = (pot.x1 - pot.x0) / 2 + reach * (this.id === 'hump' ? 0.25 : 1), x0 = mid - span, x1 = mid + span;
    if (!this.landscape.dragging) this.view = { x0, x1, low: Math.min(0, pot.right) - 0.09 * top, high: top };
    this.now = scatter(pot, v.E, kin);
    this.wkbNow = wkb(pot, v.E, kin);
    this.waveNow = wave(pot, v.E, kin);
    if (!energyOnly) {
      const hi = Math.max(1.5 * highest, 0.3), exact = line((E) => transmission(pot, Math.max(E, hi * 1e-3), kin), 0, hi, 700);
      const least = Math.min(...exact.slice(56).map((p) => p[1]));
      const low = Math.min(1e-2, Math.max(1e-24, 10 ** Math.floor(Math.log10(Math.max(1e-24, least)))));
      this.exact = exact;
      this.curveRange = [0, hi];
      this.floor = low;
      this.rough = line((E) => wkb(pot, Math.max(E, 1e-4), kin), 0, hi, 220).filter(([E]) => E < highest);
      const found = resonances(pot, 0.004 * highest, 0.995 * highest, kin, { grid: 1400, most: 6 }).filter((r) => r.gamma < 0.35 * r.E);
      this.found = ['pair', 'own'].includes(this.id) ? found : [];
      this._loadMap();
      this._current();
    }
    const t = times(pot, v.E, kin);
    this._report(t, kin);
    this._draw();
    void b;
  }

  _report(t, kin) {
    const v = this.v, T = this.now.T, odds = 1 / Math.max(T, 1e-300);
    this.hero.replaceChildren(h('strong', T < 1e-4 ? number(T) : percent(T)), h('span', 'chance of getting through'), h('em', T < 0.01 ? `about 1 in ${number(odds, 2)}` : ''));
    const L = this.pot.x1 - this.pot.x0;
    const rows = [['Rule of thumb (WKB)', this.wkbNow < 1e-4 ? number(this.wkbNow) : percent(this.wkbNow), T > 0 ? `${number(this.wkbNow / T, 2)} × the exact value` : ''], ['Bounces back', percent(this.now.R)],
      ['Time spent inside', `${number(t.dwell)} fs`, `free flight ${number(t.free)}`], ['Delay of the peak', `${number(t.group)} fs`, t.group < t.free && t.group > 0 ? 'faster than free flight, yet carries no signal' : ''],
      ['Wavelength outside', `${number(2 * Math.PI / Math.sqrt(v.E / kin))} nm`]];
    this.table.replaceChildren(...rows.flatMap(([a, b, c]) => [h('dt', a), h('dd', h('b', b), c ? h('small', c) : null)]));
    this.levels.replaceChildren(...(this.found.length ? [h('h2', 'Trapped levels'), h('table.checks', h('thead', h('tr', h('th', 'Energy'), h('th.num', 'Width'), h('th.num', 'Lasts'))),
      h('tbody', ...this.found.map((r) => h('tr', h('td', h('button.link', { type: 'button', title: 'Set the energy to this level', onclick: () => this._pickEnergy(r.E, true) }, `${number(r.E, 5)} eV`)), h('td.num', `${number(r.gamma)} eV`), h('td.num', `${number(HBAR / r.gamma)} fs`)))))] : []));
    void L;
  }

  _draw() {
    const v = this.v, { x0, x1, low, high } = this.view, f = (x) => (x < this.pot.x0 ? 0 : x > this.pot.x1 ? this.pot.right : this.shape.V(v, x));
    this.outline = line(f, x0, x1, 900);
    this.landscape.options.x = { label: 'Position (nm)', range: [x0, x1] };
    this.landscape.options.y.range = [low, high];
    const set = (E) => { this.v.E = Math.min(this.shape.params[0].max, Math.max(0.02, E)); this.sliders.E.set(this.v.E); this.compute(true); };
    this.landscape.handles = [{ axis: 'y', at: v.E, title: 'Drag to change the energy', within: this.shape.nodes ? (x) => x < this.pot.x0 || x > this.pot.x1 : undefined, drag: set }];
    if (this.shape.nodes) {
      for (let i = 1; i < NODES - 1; i++) {
        const x = (i / (NODES - 1) - 0.5) * v.w;
        this.landscape.handles.push({ axis: 'y', at: v.nodes[i], title: 'Drag to shape the barrier', within: (q) => Math.abs(q - x) < 0.5 * v.w / (NODES - 1), drag: (y) => { v.nodes[i] = Math.min(12, Math.max(0, y)); this.compute(); } });
      }
    }
    const marks = [{ x: v.E, colour: INK.energy, dash: [] }];
    this.found.forEach((r) => marks.push({ x: r.E, colour: INK.ink3, label: this.found.length < 5 ? `${number(r.E)}` : undefined, at: 0.86 }));
    this.curve.set({ x: { label: 'Energy (eV)', range: this.curveRange }, y: { range: [this.floor, 1.8], log: true, percent: true }, marks, note: '',
      series: [{ points: this.rough, colour: INK.ink3, dash: [2, 4], width: 1.4, label: 'rule of thumb', labelAt: 0.55, labelDy: 14, name: 'WKB' }, { points: this.exact, colour: INK.through, width: 1.8, name: 'exact' },
        { points: [[v.E, Math.max(this.now.T, this.floor)]], dots: true, size: 4, colour: INK.energy, name: 'now' }] });
    this._wave();
    this._drawMap();
  }

  /** The electron's wave at this instant, drawn around its energy line. */
  _wave() {
    if (!this.waveNow) return;
    const w = this.waveNow, { x0, x1, low, high } = this.view, p = this.pot, n = 700, re = [], up = [], down = [], c = Math.cos(this.phase), s = Math.sin(this.phase);
    const size = 0.13 * (high - low), E = this.v.E;
    for (let i = 0; i <= n; i++) {
      const x = x0 + (x1 - x0) * i / n;
      let a, b;
      if (x < p.x0) { const q = w.k * (x - p.x0), cc = Math.cos(q), ss = Math.sin(q); a = cc + w.rr * cc + w.ri * ss; b = ss + w.ri * cc - w.rr * ss; }
      else if (x > p.x1) { const q = w.q * (x - p.x1), cc = Math.cos(q), ss = Math.sin(q); a = w.tr * cc - w.ti * ss; b = w.tr * ss + w.ti * cc; }
      else { const q = (x - p.x0) / p.dx, j = Math.min(w.re.length - 2, Math.floor(q)), f = q - j; a = w.re[j] + f * (w.re[j + 1] - w.re[j]); b = w.im[j] + f * (w.im[j + 1] - w.im[j]); }
      // Compress strong resonant waves so that they stay in the picture.
      const m = Math.hypot(a, b), squeeze = m > 1e-9 ? 2 * Math.tanh(m / 2) / m : 1;
      re.push([x, E + size * squeeze * (a * c + b * s)]);
      up.push([x, E + size * squeeze * m]);
      down.push([x, E - size * squeeze * m]);
    }
    const nodes = this.shape.nodes ? [{ points: this.v.nodes.slice(1, -1).map((y, i) => [((i + 1) / (NODES - 1) - 0.5) * this.v.w, y]), dots: true, size: 4.5, colour: INK.wall, name: 'handles' }] : [];
    this.landscape.set({ marks: [{ y: E, colour: INK.energy, dash: [], width: 1.2, label: `energy ${number(E)} eV`, side: 'left', below: true }],
      series: [{ points: this.outline, colour: INK.wall, width: 1.6, fill: 'rgba(143,155,255,0.13)', base: low, name: 'potential' }, { points: up, colour: INK.through, width: 1, alpha: 0.35, name: 'envelope' }, { points: down, colour: INK.through, width: 1, alpha: 0.35, name: 'envelope' },
        { points: re, colour: INK.through, width: 2, name: 'wave' }, ...nodes] });
  }

  _where(x) {
    if (this.nuclei) return [['distance', `${number(x)} fm`]];
    const y = valueAt(this.outline, x);
    return y === null ? null : [['position', `${number(x)} nm`], ['potential', `${number(y)} eV`, INK.wall]];
  }

  _read(E) {
    if (this.nuclei) return null;
    const y = valueAt(this.exact, E);
    return y === null ? null : [['energy', `${number(E)} eV`], ['exact', y < 1e-4 ? number(y) : percent(y), INK.through], ['rule of thumb', (() => { const r = valueAt(this.rough, E); return r === null ? 'over the top' : r < 1e-4 ? number(r) : percent(r); })(), INK.ink3]];
  }

  _pickEnergy(E, precise = false) {
    if (this.nuclei) return;
    // Clicking near a narrow resonance means that resonance.
    const near = precise ? null : this.found.find((r) => Math.abs(r.E - E) < 0.012 * (this.curveRange[1] - this.curveRange[0]));
    this.v.E = Math.min(this.shape.params[0].max, Math.max(0.02, near ? near.E : E));
    this.sliders.E.set(this.v.E);
    this.compute(true);
  }

  // -------------------------------------------------------------------- map

  _loadMap() {
    if (!this.heat || this.nuclei) return;
    const p = this.shape.params.find((q) => q.id === this.axisId);
    this.axisRange = [p.min, p.max];
    this.heat.load(Array.from({ length: ROWS }, (_, r) => { const v = { ...this.v, [p.id]: p.min + (p.max - p.min) * (r + 0.5) / ROWS }; return { pot: potentialOf(this.id, v, SLICES), kin: kinOf(v) }; }));
    this._drawMap();
  }

  _drawMap() {
    if (!this.heat || this.nuclei || this.off) return;
    const [a, b] = this.axisRange, p = this.shape.params.find((q) => q.id === this.axisId), [low, high] = this.curveRange, decades = Math.min(12, Math.max(3, -Math.log10(this.floor)));
    this.heat.draw({ low: Math.max(low, high * 0.004), high, decades, x: (this.v.E - low) / (high - low), y: (this.v[this.axisId] - a) / (b - a) });
    this.mapFoot.replaceChildren(h('span', `Up: ${p.label.toLowerCase()} ${number(a, 2)} to ${number(b, 3)} ${p.unit}. Across: energy, as on the left.`), h('i.ramp'), h('span', `${power(-Math.round(decades))} to 100%`));
  }

  _mapPick(e, apply) {
    const r = this.map.getBoundingClientRect(), x = Math.min(1, Math.max(0, (e.clientX - r.left) / r.width)), y = Math.min(1, Math.max(0, 1 - (e.clientY - r.top) / r.height));
    const [low, high] = this.curveRange, E = low + (high - low) * x, [a, b] = this.axisRange, q = a + (b - a) * y, p = this.shape.params.find((s) => s.id === this.axisId), v = { ...this.v, [p.id]: q };
    const T = transmission(potentialOf(this.id, v, 400), Math.max(E, 0.01), kinOf(v));
    this.mapTip.replaceChildren(...[['energy', `${number(E)} eV`], [p.label.toLowerCase(), `${number(q)} ${p.unit}`], ['transmission', T < 1e-4 ? number(T) : percent(T)]].map(([k, t]) => h('div', h('span', k), h('b', t))));
    this.mapTip.className = 'tip show';
    const left = e.clientX - r.left, up = e.clientY - r.top;
    this.mapTip.style.left = `${left > r.width - 170 ? left - this.mapTip.offsetWidth - 12 : left + 14}px`;
    this.mapTip.style.top = `${Math.max(2, up - 60)}px`;
    if (!apply) return;
    Object.assign(this.v, { E: Math.max(0.02, E), [p.id]: q });
    this.sliders.E.set(this.v.E);
    this.sliders[p.id].set(q);
    this.compute();
  }

  // ---------------------------------------------------------------- current

  /** Current through the barrier against voltage, spread over all processor cores. */
  async _current() {
    const token = this.token = {}, b = this.shape, v = { ...this.v }, fermi = b.fermi ?? Math.min(2, Math.max(0.3, 0.6 * v.V0 / (this.id === 'pair' ? 8 : 2)));
    if (this.id === 'field') {
      // Fowler-Nordheim plot: ln of the transmission at the Fermi level against 1/field is a straight line.
      this.sideTitle.textContent = 'Fowler–Nordheim plot';
      const pts = line((q) => transmission(potentialOf('field', { ...v, F: 1 / q }), 4, kinOf(v)), 1 / 20, 1 / 2, 60);
      this.side.options.pick = undefined;
      this.side.set({ x: { label: '1 / field (nm/V)', range: [0.05, 0.5] }, y: { range: [10 ** Math.floor(Math.log10(Math.max(pts[60][1], 1e-60))), 1], log: true, percent: false }, marks: [{ x: 1 / v.F, colour: INK.energy, dash: [] }], note: '',
        series: [{ points: pts, colour: INK.through, name: 'transmission at 4 eV' }] });
      return;
    }
    if (!b.current) {
      this.sideTitle.textContent = this.id === 'hump' ? 'Tunneling against mass' : 'Transmission, linear scale';
      if (this.id === 'hump') {
        const pts = Array.from({ length: 90 }, (_, i) => { const m = 10 ** (3.6 * i / 89); return [m, transmission(potentialOf('hump', { ...v, m }), v.E, kinOf({ m }))]; });
        const lg = pts.map(([m, t]) => [Math.log10(m), t]);
        this.side.set({ x: { label: 'log₁₀ of the mass (1 = electron, 1836 = proton)', range: [0, 3.6] }, y: { range: [Math.max(1e-30, 10 ** Math.floor(Math.log10(Math.max(1e-30, lg[89][1])))), 1.5], log: true, percent: false }, series: [{ points: lg, colour: INK.through, name: 'transmission' }],
          marks: [{ x: Math.log10(v.m), colour: INK.energy, dash: [] }, { x: Math.log10(1836), colour: INK.ink3, label: 'proton', at: 0.1 }], note: '' });
      } else this.side.set({ x: { label: 'Energy (eV)', range: this.curveRange }, y: { range: [0, 1.05], log: false, percent: true }, series: [{ points: this.exact, colour: INK.through, name: 'exact' }], marks: [{ x: v.E, colour: INK.energy, dash: [] }], note: '' });
      return;
    }
    this.sideTitle.textContent = 'Current against voltage';
    const p = b.params.find((q) => q.id === 'U'), volts = Array.from({ length: 84 }, (_, i) => p.max * (i + 0.5) / 84);
    clearTimeout(this.waiting);
    await new Promise((done) => { this.waiting = setTimeout(done, 60); });
    const amps = await this.pool.map('current', volts, (list) => ({ id: this.id, v, fermi, volts: list }));
    if (token !== this.token) return;
    const top = Math.max(...amps, 1e-30), unit = 10 ** (3 * Math.floor(Math.log10(top) / 3));
    this.iv = { volts, amps };
    this.side.set({ x: { label: 'Voltage (V)', range: [0, p.max] }, y: { range: [0, 1.12 * top / unit], log: false, percent: false }, marks: [{ x: v.U, colour: INK.energy, dash: [] }], note: '', series: [{ points: volts.map((U, i) => [U, amps[i] / unit]), colour: INK.through, name: 'current' }] });
    this.ivUnit = `${unit === 1 ? '' : power(Math.round(Math.log10(unit))) + ' '}A/cm²`;
    this.sideTitle.replaceChildren('Current against voltage', h('small', `  ${this.ivUnit}`));
  }

  _pickSide(x) {
    if (this.nuclei || !this.shape.current) return;
    this.v.U = x;
    this.sliders.U.set(x);
    this.compute();
  }

  _sideTip(x) {
    const y = valueAt(this.side.series[0]?.points, x);
    if (y === null || y === undefined || this.nuclei) return null;
    return this.shape.current ? [['voltage', `${number(x)} V`], ['current', `${number(y)} ${this.ivUnit ?? ''}`, INK.through]] : [[this.id === 'field' ? 'field' : 'x', this.id === 'field' ? `${number(1 / x)} V/nm` : number(x)], ['transmission', number(y), INK.through]];
  }

  async _simulate() {
    const v = this.v, s = this.lab.spaces.simulate;
    await this.lab.go('simulate');
    if (this.id === 'wall') { await s.select('barrier'); await s.apply({ E: v.E, V0: v.V0, d: Math.min(0.8, v.d), mass: Math.min(3, Math.max(0.5, v.m)), angle: 0, source: 'Pulse' }); }
    else { await s.select('resonant'); await s.apply({ E: v.E, V0: v.V0, d: Math.min(0.3, Math.max(0.05, v.d)), well: Math.min(1.4, Math.max(0.2, v.well)), count: 2, source: 'Pulse' }); }
    if (v.U) toast('The simulation runs without the voltage.');
  }

  // ----------------------------------------------------------------- nuclei

  _nuclei() {
    const fit = this.fit ??= fitRadius(), n = this.nucleus, r = halfLife(n, fit.r0);
    this.title.textContent = `The wall around ${n.name}, MeV`;
    this.hint.textContent = 'Choose a nucleus in the chart below';
    this.controlsTitle.textContent = 'What it shows';
    this.curveTitle.replaceChildren('Half-life against energy released: 17 nuclei, 24 powers of ten', h('small', '  log₁₀ of seconds'));
    this.sideTitle.textContent = 'Predicted against measured';
    const b = r.b, V = (x) => { const q = Math.abs(x); return q < r.R ? -6 : 2 * (n.Z - 2) * 1.439964548 / q; }, top = 1.1 * V(r.R + 0.01);
    this.landscape.options.x = { label: 'Distance from the centre (fm)', range: [-1.25 * b, 1.25 * b] };
    this.landscape.options.y = { range: [-8, top] };
    this.landscape.handles = [];
    this.landscape.set({ series: [{ points: line(V, -1.25 * b, 1.25 * b, 1400), colour: INK.wall, width: 1.6, fill: 'rgba(143,155,255,0.13)', base: -8, name: 'potential' }],
      marks: [{ y: n.Q, colour: INK.energy, dash: [], label: `alpha particle, ${n.Q} MeV`, side: 'left' }] });
    const log = (s) => Math.log10(s), chart = this.curve, at = (Z) => line((Q) => log(halfLife({ Z, A: Math.round(2.55 * Z), Q }, fit.r0).seconds), 3.9, 9.2, 60);
    chart.options.pick = (Q, y) => { const best = NUCLEI.reduce((a, c) => { const d = Math.hypot((c.Q - Q) / 5.3, (log(c.half) - y) / 27); return d < a[0] ? [d, c] : a; }, [1e9, null])[1]; this.nucleus = best; this._nuclei(); };
    chart.set({ x: { label: 'Energy released (MeV)', range: [3.9, 9.2] }, y: { range: [-8, 19], log: false, percent: false }, note: '',
      series: [{ points: at(84), colour: INK.ink3, width: 1.3, label: 'theory for polonium', labelAt: 0.78, labelAlign: 'left', name: 'Z = 84' }, { points: at(92), colour: INK.ink2, width: 1.3, label: 'theory for uranium', labelAt: 0.16, labelAlign: 'left', name: 'Z = 92' },
        { points: NUCLEI.map((q) => [q.Q, log(q.half)]), dots: true, size: 4, colour: INK.through, name: 'measured' }, { points: [[n.Q, log(n.half)]], dots: true, size: 6, colour: INK.energy, label: n.name, labelAlign: 'left', labelDx: 10, name: 'chosen' }],
      marks: [log(1), log(3600), log(3.156e7), log(3.156e16)].map((y, i) => ({ y, label: ['one second', 'one hour', 'one year', 'a billion years'][i], side: 'right', colour: INK.grid, dash: [2, 5] })) });
    this.side.options.pick = undefined;
    this.side.set({ x: { label: 'log₁₀ measured seconds', range: [-8, 19] }, y: { range: [-8, 19], log: false, percent: false }, note: '',
      series: [{ points: [[-8, -8], [19, 19]], colour: INK.ink3, dash: [4, 4], width: 1.2, name: 'perfect' }, { points: NUCLEI.map((q) => [log(q.half), log(halfLife(q, fit.r0).seconds)]), dots: true, size: 3.2, colour: INK.through, name: 'nuclei' }, { points: [[log(n.half), log(r.seconds)]], dots: true, size: 5, colour: INK.energy, name: n.name }], marks: [] });
    this.hero.replaceChildren(h('strong', sayTime(r.seconds)), h('span', `half-life of ${n.name}, from tunneling alone`), h('em', `measured: ${sayTime(n.half)}`));
    const rows = [['Knocks on the wall', `${number(r.tries)} per second`], ['Chance per knock', number(r.chance)], ['Wall it must cross', `${number(b - r.R)} fm`, `${number(b / r.R, 2)} nuclear radii out`], ['Height of the wall', `${number(V(r.R + 0.01))} MeV`, `particle has ${n.Q}`]];
    this.table.replaceChildren(...rows.flatMap(([a, q, c]) => [h('dt', a), h('dd', h('b', q), c ? h('small', c) : null)]));
    this.levels.replaceChildren();
    this.controls.replaceChildren(h('p.about', `A small change in energy changes the lifetime enormously: twice the energy takes thorium’s 14 billion years to polonium’s third of a microsecond. One formula covers all of it, with a single adjusted number, the nuclear radius (${fit.r0.toFixed(2)} fm × the cube root of the mass). It is off by a factor of ${number(10 ** fit.error, 2)} on average.`));
  }

  // ----------------------------------------------------------- every frame

  frame(dt) {
    if (this.off || this.nuclei) return true;
    this.phase = (this.phase + dt * 3) % (2 * Math.PI);
    this._wave();
    return true;
  }

  picture() { this.landscape.canvas.toBlob((b) => save('tunneling-exact.png', b)); }

  exportData() {
    if (this.nuclei) { save('alpha-decay.csv', ['nucleus,energy_MeV,measured_s,predicted_s', ...NUCLEI.map((n) => [n.name, n.Q, n.half, halfLife(n, this.fit.r0).seconds].join(','))].join('\n'), 'text/csv'); return; }
    save(`${this.id}-transmission.csv`, [`# ${JSON.stringify(this.v)}`, 'energy_eV,transmission', ...this.exact.map((p) => p.join(','))].join('\n'), 'text/csv');
  }
}
