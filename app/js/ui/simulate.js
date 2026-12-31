/** The main workspace: experiments, 3-D view, controls, live results. */
import { h, $, toast, number, clamp, save } from './dom.js';
import { icon, SKETCH } from './icons.js';
import { slider, segmented, toggle } from './controls.js';
import { Dock, results } from './panels.js';
import { EXPERIMENTS, CANVAS, defaults, resolve } from '../physics/experiments.js';
import { UNITS } from '../physics/units.js';
import { project } from '../gpu/camera.js';
import { TABLE } from '../gpu/solver.js';

const QUALITY = [['draft', 'Draft'], ['standard', 'Standard'], ['high', 'High'], ['ultra', 'Ultra']];
const COLOURS = [[0, 'Direction', 'Blue moves on, red comes back'], [1, 'Phase', 'Colour wheel of the wave’s phase'], [2, 'Density', 'Only how likely the electron is there']];

export class Simulate {
  constructor(shell, engine) {
    Object.assign(this, { shell, engine, canvas: shell.canvas });
    this.values = {};                 // remembered settings, per experiment and dimension
    this.dimsFor = {};
    this.tool = 'paint';
    this.paint = new Float32Array(CANVAS[0] * CANVAS[1]);
    this._shapes('slits');
    this.dock = new Dock(shell.dock, this);
    engine.onMeasure = () => { this.fresh = true; };
    engine.onRestart = () => { engine.clock = null; this.fresh = true; };
    engine.onStop = () => this._transport();
    engine.onTrouble = (m) => toast(m, 'warn');
    this._rail();
    this._hud();
    this._pointer();
  }

  get experiment() { return this.engine.experiment; }

  /** Leaving and entering the workspace: the panels are shared, so park their contents. */
  hide() {
    const { shell, engine } = this;
    this.off = true;
    this.parked = ['rail', 'hud', 'dock', 'inspector'].map((name) => [shell[name], [...shell[name].childNodes]]);
    this.pose = { ...engine.camera.goal };
    engine.camera.spin = 0;
  }

  show() {
    this.off = false;
    this.parked?.forEach(([place, nodes]) => place.replaceChildren(...nodes));
    this.setSpin(false);
    this.engine.camera.offset = [0, -0.075];
    if (this.pose) this.engine.camera.pose(this.pose);
    this.fresh = true;
  }

  // ------------------------------------------------------------- selecting

  async select(id, dims) {
    const x = EXPERIMENTS.find((e) => e.id === id);
    dims = x.dims.includes(dims) ? dims : this.dimsFor[id] ?? x.dims[0];
    this.dimsFor[id] = dims;
    this.chosen = id;
    this._markRail();
    this.shell.root.classList.add('loading');
    const key = id + dims, v = this.values[key] ??= defaults(x, dims);
    try {
      this._table(x);
      if (!(await this.engine.load(x, dims, v))) return;
      this.engine.playing = true;
      this._rebuild();
      localStorage.setItem('qtl.last', JSON.stringify([id, dims]));
    } catch (e) {
      console.error(e);
      toast('This experiment could not start: ' + e.message.split('\n')[0], 'bad');
    } finally {
      this.shell.root.classList.remove('loading');
    }
  }

  /** The drawing canvas lives in the shader table, so it is attached before setup runs. */
  _table(x) {
    if (x.kind !== 'paint' || x.wrapped) return;
    const original = x.setup;
    x.setup = (...a) => ({ ...original(...a), table: this.paint });
    x.wrapped = true;
  }

  /** Change settings; rapid changes are merged so the newest always wins. */
  async apply(changes) {
    this.waiting = { ...this.waiting, ...changes };
    if (this.applying) return;
    this.applying = true;
    try {
      while (this.waiting) {
        const c = this.waiting;
        this.waiting = null;
        const grid = this.engine.key;
        await this.engine.set(c);
        Object.assign(this.values[this.experiment.id + this.engine.lastDims], c);
        this.engine.playing = true;
        for (const [id, s] of Object.entries(this.sliders)) s.set(this.engine.values[id]);
        if (grid !== this.engine.key || 'source' in c) this.dock.build(); else this.dock._static();
        this._labels();
      }
    } catch (e) {
      console.error(e);
      toast(e.message.split('\n')[0], 'bad');
    } finally { this.applying = false; }
  }

  _rebuild() {
    const x = this.experiment;
    this.title.replaceChildren(h('h1', x.name), h('p', x.short));
    this.dimsPicker.replaceChildren();
    if (x.dims.length > 1) {
      this.dimsPicker.append(segmented({ options: [[3, '3-D'], [2, '2-D']], value: this.engine.dims }, (d) => this.select(x.id, d)));
    }
    this._inspector();
    this.dock.build();
    this._transport();
    this._labels();
    this.colours.set(this.engine.look.mode);
    this.cutter.hidden = this.engine.dims !== 3;
    this.toolPicker.hidden = x.kind !== 'paint';
    this.canvas.classList.toggle('painting', x.kind === 'paint' && this.tool === 'paint');
  }

  // ----------------------------------------------------------------- rail

  _rail() {
    this.items = EXPERIMENTS.map((x, i) => h('button.item', { type: 'button', 'data-id': x.id, title: `${x.name} (${i + 1})`, onclick: () => this.select(x.id) },
      h('span.sketch', { html: SKETCH[x.id] }), h('span.text', h('b', x.name), h('small', x.short))));
    this.shell.rail.replaceChildren(h('h2', 'Experiments'), h('div.items', ...this.items));
  }

  _markRail() { this.items.forEach((b) => b.setAttribute('aria-current', String(b.dataset.id === this.chosen))); }

  // ------------------------------------------------------- over the picture

  _hud() {
    const e = this.engine, button = (name, title, onclick, extra = {}) => h('button.round', { type: 'button', title, 'aria-label': title, onclick, html: icon(name), ...extra });
    this.title = h('div.title');
    this.hero = h('div.hero', { 'aria-live': 'off' });
    this.dimsPicker = h('div.dims');
    this.colours = segmented({ options: COLOURS, value: 0 }, (m) => { e.look.mode = m; });
    this.pathButton = button('paths', 'Show quantum trajectories (T)', () => this.setPaths(!e.paths.on), { 'aria-pressed': 'false' });
    this.spinButton = button('spin', 'Turn slowly (O)', () => this.setSpin(!e.camera.spin), { 'aria-pressed': 'false' });
    this.toolPicker = segmented({ options: [['paint', 'Paint'], ['look', 'Look around']], value: 'paint' }, (t) => { this.tool = t; this.canvas.classList.toggle('painting', t === 'paint'); });
    this.playButton = button('pause', 'Pause (Space)', () => this.togglePlay());
    this.playButton.classList.add('main');
    this.reverseButton = button('reverse', 'Run time backwards (B)', () => this.reverse());
    this.loopButton = button('loop', 'Start again when finished', () => { e.loop = !e.loop; this._transport(); }, { 'aria-pressed': 'true' });
    this.clock = h('output.clock', h('b', '0.00'), h('span', 'fs'));
    this.speed = slider({ label: 'Speed', min: 0.1, max: 4, value: 1, log: true, digits: 2, unit: '×' }, (r) => { e.rate = r; });
    this.speed.classList.add('speed');
    this.labels = h('div.labels', { 'aria-hidden': 'true' });
    this.cutter = slider({ label: 'Cut open', min: 0, max: 0.95, value: 0, digits: 2 }, (c) => { e.look.cut = c; });
    this.cutter.classList.add('cutter');
    this.shell.hud.replaceChildren(
      this.labels,
      h('div.corner.left', this.title, this.dimsPicker, this.toolPicker, this.hero),
      h('div.corner.right', this.colours, h('div.cluster', this.pathButton, this.spinButton,
        button('cube', 'Angled view (A)', () => this.view('angled')), button('front', 'Side view (S)', () => this.view('side')), button('top', 'View from above (D)', () => this.view('top')))),
      h('div.transport', button('restart', 'Start again (R)', () => this.restart()), this.reverseButton, this.playButton,
        button('step', 'One step (.)', () => { e.playing = false; e.single = 1; this._transport(); }), this.loopButton, this.clock, this.speed));
  }

  async setPaths(on) {
    this.pathButton.setAttribute('aria-pressed', String(on));
    this.pathToggle?.set(on);
    await this.engine.showPaths(on);
  }

  setSpin(on) {
    this.engine.camera.spin = on ? 0.16 : 0;
    this.spinButton.setAttribute('aria-pressed', String(on));
  }

  view(name) {
    const flat = this.engine.dims === 2, square = this.engine.half[2] > 0.6, far = this.engine.camera.goal.distance;
    this.setSpin(false);
    this.engine.camera.pose({
      angled: { yaw: -0.42, pitch: flat ? 0.5 : 0.22, distance: flat ? 2.85 : 3.3, target: [0, -0.02, 0] },
      side: { yaw: 0, pitch: flat ? 0.18 : 0.02, distance: Math.max(3, far), target: [0, 0, 0] },
      top: { yaw: 0, pitch: 1.5, distance: square ? 2.9 : 2.6, target: [0, 0, 0] },
    }[name]);
  }

  togglePlay() {
    const e = this.engine;
    if (e.finished) { this.restart(); return; }
    e.playing = !e.playing;
    this._transport();
  }

  async restart() {
    this.engine.finished = false;
    await this.engine.restart();
    this.engine.playing = true;
    this._transport();
  }

  reverse() {
    const e = this.engine;
    if (e.setup.beam || e.setup.wobble || e.setup.field) { toast('Time reversal needs a wave that is left alone: try a pulse without shaking.'); return; }
    e.reverse();
    if (e.direction < 0) toast('Time is running backwards. What already left the box cannot return.');
    this._transport();
  }

  _transport() {
    const e = this.engine, on = e.playing;
    this.playButton.innerHTML = icon(on ? 'pause' : 'play', 20);
    this.playButton.title = on ? 'Pause (Space)' : 'Play (Space)';
    this.playButton.setAttribute('aria-label', this.playButton.title);
    this.loopButton.setAttribute('aria-pressed', String(e.loop));
    this.reverseButton.setAttribute('aria-pressed', String(e.direction < 0));
  }

  /** Captions pinned to points in the scene. */
  _labels() {
    const { setup, half, scale, experiment, values: v, dims } = this.engine, list = [], u = UNITS[experiment.units];
    const tall = 0.42 / Math.max(setup.reference, 1.2 * setup.energy), wallTop = dims === 3 ? half[1] + 0.04 : clamp((v.V0 - setup.energy) * tall, 0, 0.62) + 0.05;
    const front = dims === 3 ? -half[1] - 0.03 : 0;
    switch (experiment.kind) {
      case 'flat': list.push([[0, wallTop, -half[2]], setup.photon ? 'shaking barrier' : v.count > 1 ? `${v.count} barriers, ${number(v.V0)} ${u.energy}` : `barrier ${number(v.V0)} ${u.energy}`, 'wall']); break;
      case 'gap': list.push([[-half[0] * 0.72, dims === 3 ? 0.27 : 0.1, 0], 'tip'], [[half[0] * 0.6, half[1] * (dims === 3 ? 1 : 0.3) + 0.04, 0], 'surface']); break;
      case 'decay': list.push([[0, dims === 3 ? -setup.rim * scale - 0.03 : 0.2, 0], 'nucleus', 'wall']); break;
      case 'laser': list.push([[0, 0.2, 0], 'atom']); break;
      case 'wells': list.push([[-v.a * scale, dims === 3 ? 0.42 : 0.3, 0], 'left well'], [[v.a * scale, dims === 3 ? 0.42 : 0.3, 0], 'right well']); break;
      case 'pair': list.push([[0, 0, half[2] + 0.07], 'electron 1: left ↔ right'], [[-half[0] - 0.05, 0, 0], 'electron 2: left ↔ right'],
        [[half[0] * 0.72, 0, half[2] * 0.72], 'both right', 'faint'], [[-half[0] * 0.72, 0, -half[2] * 0.72], 'both left', 'faint']); break;
      default:
    }
    const ruler = this.engine._ruler();
    if (experiment.kind !== 'pair') list.push([[half[0] - ruler * scale / 2, front - 0.03, half[2] + 0.05], `${number(ruler, 1)} ${u.length}`, 'ruler']);
    this.pins = list.map(([p, text, kind]) => ({ p, e: h(`span${kind ? '.' + kind : ''}`, text) }));
    this.labels.replaceChildren(...this.pins.map((q) => q.e));
  }

  _placeLabels() {
    const m = this.engine.matrices;
    if (!m || !this.pins) return;
    const w = this.canvas.clientWidth, t = this.canvas.clientHeight;
    for (const { p, e } of this.pins) {
      const [x, y, , d] = project(m.viewProj, p);
      const show = d > 0.1 && this.engine.look.frame;
      e.style.opacity = show ? '' : '0';
      if (show) e.style.transform = `translate(${((x / d) * 0.5 + 0.5) * w}px, ${(0.5 - (y / d) * 0.5) * t}px) translate(-50%, -100%)`;
    }
  }

  // ------------------------------------------------------------- inspector

  _inspector() {
    const x = this.experiment, e = this.engine, dims = e.dims, start = defaults(x, dims);
    this.sliders = {};
    const controls = x.params.map((q) => resolve(q, dims)).map((p) => {
      const common = { ...p, value: e.values[p.id], initial: start[p.id] };
      const c = p.type === 'choice' ? segmented(common, (v) => this.apply({ [p.id]: v }))
        : slider(common, (v) => { if (p.free) { e.values[p.id] = v; this.values[x.id + dims][p.id] = v; } else this.apply({ [p.id]: v }); });
      this.sliders[p.id] = c;
      return c;
    });
    const tries = h('div.tries', ...x.tries.map((t) => h('button.chip', { type: 'button', onclick: () => this._try(t) }, t.label)));
    this.shown = null;
    this.table = h('dl.results');
    const look = e.look, flat = dims === 2;
    this.pathToggle = toggle({ label: 'Quantum trajectories', value: e.paths.on, title: 'Thousands of paths that flow with the probability' }, (v) => this.setPaths(v));
    const view = h('details.fold', h('summary', 'View'),
      slider({ label: 'Brightness', min: flat ? 0.2 : 2, max: flat ? 5 : 50, value: look.bright, log: true, digits: 1 }, (v) => { look.bright = v; }),
      slider({ label: 'Reveal faint waves', min: 0.0001, max: 1, value: 0.01 / look.floor, log: true, digits: 2 }, (v) => { look.floor = 0.01 / v; }),
      slider({ label: 'Wave crests', min: 0, max: 1, value: look.crest }, (v) => { look.crest = v; }),
      flat ? slider({ label: 'Height', min: 0, max: 0.5, value: look.height }, (v) => { look.height = v; })
        : slider({ label: 'Density of the mist', min: 1, max: 60, value: look.opacity, log: true, digits: 0 }, (v) => { look.opacity = v; }),
      flat && segmented({ label: 'Surface shows', options: [[0, 'Ripples'], [1, 'Probability']], value: look.hills }, (v) => { look.hills = v; }),
      this.cutter, this.pathToggle,
      toggle({ label: 'Walls', value: look.walls }, (v) => { look.walls = v; e.refreshLines(); }),
      toggle({ label: 'Frame and labels', value: look.frame }, (v) => { look.frame = v; e.refreshLines(); }));
    this.cutter.set(look.cut);
    const grid = h('p.hint');
    const quality = segmented({ label: 'Grid', options: QUALITY, value: e.quality }, async (q) => {
      const before = e.quality;
      e.quality = q;
      try { await this.engine.load(x, dims, e.values); this._rebuild(); } catch (error) { e.quality = before; quality.set(before); toast('That grid does not fit in graphics memory.', 'bad'); await this.select(x.id, dims); }
    });
    const n = e.solver.n.filter((m) => m > 1);
    grid.textContent = `${n.join(' × ')} = ${(e.solver.cells / 1e6).toFixed(e.solver.cells < 1e6 ? 2 : 1)} million cells, ${number(e.solver.dt)} ${UNITS[x.units].time} per step`;
    this.shell.inspector.replaceChildren(
      h('p.about', x.about), tries,
      h('h2', 'Controls', h('button.link', { type: 'button', title: 'Back to the starting values', onclick: () => this.apply(start) }, 'Reset')), h('div.controls', ...controls),
      h('h2', 'Measurements'), this.table, view,
      h('details.fold', h('summary', 'Accuracy'), quality, grid));
  }

  async _try(t) {
    if (t.paint) { this._shapes(t.paint); this.engine.solver.setTable(this.paint); this.engine.solver.rebuildPotential(); await this.restart(); return; }
    await this.apply(t.set(this.engine.values, this.engine.setup));
  }

  _results() {
    const e = this.engine;
    if (!e.analysis?.now || !this.hero) return;
    if (this.exactFor !== e.setup) {
      this.exactFor = e.setup;
      this.exact = e.setup.beam ? e.setup.exact.plane : e.setup.exact.packet;
    }
    const { hero, rows } = results(e, this.exact);
    const key = JSON.stringify([hero, rows]);
    if (key === this.shown) return;
    this.shown = key;
    if (hero) {
      this.hero.replaceChildren(h('strong', { html: hero.value.replace(/10([⁻⁰¹²³⁴⁵⁶⁷⁸⁹]+)/, (_, p) => `10<sup>${[...p].map((c) => ('⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c) < 0 ? '−' : '⁰¹²³⁴⁵⁶⁷⁸⁹'.indexOf(c))).join('')}</sup>`) }), h('span', hero.label),
        hero.exact ? h(`em${hero.state ? '.match' : ''}`, { html: hero.state ? icon('check', 13) : '' }, `${hero.state ? 'exact theory' : 'exact theory says'} ${hero.exact}`) : '');
      this.hero.hidden = false;
    }
    this.table.replaceChildren(...rows.flatMap((r) => [h('dt', r.label), h(`dd${r.role ? '.' + r.role : ''}`, h('b', r.value),
      r.note === 'match' ? h('small.match', { html: icon('check', 12) }, 'agrees') : r.note ? h('small', r.note) : null)]));
  }

  // --------------------------------------------------------------- pointer

  _pointer() {
    const c = this.canvas, cam = this.engine.camera;
    let mode = null, last = [0, 0];
    c.addEventListener('contextmenu', (e) => e.preventDefault());
    c.addEventListener('pointerdown', (e) => {
      if (this.off) return;
      last = [e.clientX, e.clientY];
      const painting = this.experiment?.kind === 'paint' && this.tool === 'paint' && e.button !== 1;
      mode = painting ? (e.button === 2 || e.altKey ? 'erase' : 'paint') : e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
      c.setPointerCapture(e.pointerId);
      c.classList.add('grabbing');
      if (painting) this._stroke(e, mode);
      else this.setSpin(false);
    });
    c.addEventListener('pointermove', (e) => {
      if (!mode) return;
      const dx = e.clientX - last[0], dy = e.clientY - last[1];
      if (mode === 'orbit') cam.orbit(dx, dy);
      else if (mode === 'pan') cam.pan(dx, dy, c.clientHeight);
      else this._stroke(e, mode, last);
      last = [e.clientX, e.clientY];
    });
    const end = () => {
      if (mode === 'paint' || mode === 'erase') this.strokeEnd = performance.now();
      mode = null;
      c.classList.remove('grabbing');
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', end);
    c.addEventListener('wheel', (e) => { if (!this.off) { e.preventDefault(); cam.zoom(clamp(e.deltaY / 100, -3, 3)); } }, { passive: false });
    c.addEventListener('dblclick', () => { if (!this.off && !(this.experiment?.kind === 'paint' && this.tool === 'paint')) this.view('angled'); });
  }

  /** Where a screen point meets the plane of the wave, in canvas cells. */
  _pick(clientX, clientY) {
    const m = this.engine.matrices, r = this.canvas.getBoundingClientRect(), { half } = this.engine;
    const x = ((clientX - r.left) / r.width) * 2 - 1 + m.offset[0], y = 1 - ((clientY - r.top) / r.height) * 2 + m.offset[1];
    const d = [0, 1, 2].map((i) => m.right[i] * m.tanX * x + m.up[i] * m.tanY * y - m.back[i]);
    if (Math.abs(d[1]) < 1e-5) return null;
    const t = -m.eye[1] / d[1];
    if (t < 0) return null;
    const p = [m.eye[0] + t * d[0], m.eye[2] + t * d[2]];
    return [(p[0] / half[0] * 0.5 + 0.5) * CANVAS[0], (p[1] / half[2] * 0.5 + 0.5) * CANVAS[1]];
  }

  _stroke(e, mode, before) {
    const to = this._pick(e.clientX, e.clientY), start = before ? this._pick(...before) : to;
    if (!to || !start) return;
    const radius = this.engine.values.brush / 14.4 * CANVAS[0] / 2, steps = Math.max(1, Math.ceil(Math.hypot(to[0] - start[0], to[1] - start[1]) / Math.max(1, radius * 0.4)));
    for (let i = 0; i <= steps; i++) this._dab(start[0] + (to[0] - start[0]) * i / steps, start[1] + (to[1] - start[1]) * i / steps, radius, mode === 'erase' ? 0 : 1);
    this.painted = true;
  }

  _dab(cx, cy, radius, to) {
    const [w, t] = CANVAS, r = Math.max(0.9, radius);
    for (let y = Math.max(0, Math.floor(cy - r - 2)); y <= Math.min(t - 1, cy + r + 2); y++) {
      for (let x = Math.max(0, Math.floor(cx - r - 2)); x <= Math.min(w - 1, cx + r + 2); x++) {
        const s = clamp(r + 0.5 - Math.hypot(x + 0.5 - cx, y + 0.5 - cy), 0, 1), i = x + w * y;
        this.paint[i] = to ? Math.max(this.paint[i], s) : Math.min(this.paint[i], 1 - s);
      }
    }
  }

  _shapes(name) {
    const [w, t] = CANVAS, p = this.paint, mid = t / 2, bar = (x, y0, y1, thick = 5) => { for (let y = y0; y < y1; y++) for (let i = 0; i < thick; i++) p[Math.round(x - thick / 2) + i + w * y] = 1; };
    p.fill(0);
    if (name === 'slits') { bar(w * 0.52, 0, mid - 34); bar(w * 0.52, mid - 16, mid + 16); bar(w * 0.52, mid + 34, t); }
    if (name === 'ring') for (let a = 0; a < 720; a++) this._dab(w * 0.56 + 46 * Math.cos(a / 720 * 2 * Math.PI), mid + 46 * Math.sin(a / 720 * 2 * Math.PI), 1.6, 1);
    if (name === 'dots') {
      let s = 7;
      const next = () => { s = (s * 16807) % 2147483647; return s / 2147483647; };
      for (let i = 0; i < 90; i++) this._dab(w * (0.42 + 0.42 * next()), t * (0.06 + 0.88 * next()), 3.4, 1);
    }
  }

  // ----------------------------------------------------------- every frame

  frame(dt, now) {
    const e = this.engine;
    if (this.painted && !e.busy && e.solver) {
      this.painted = false;
      e.solver.setTable(this.paint);
      e.solver.rebuildPotential();
    }
    const before = e.time, drawn = e.frame(dt);
    if (drawn) this._placeLabels();
    if (e.leaving && !this.noted) { this.noted = true; this.dock.finish(); }
    if (!e.leaving) this.noted = false;
    if (e.time < before) this._transport();
    if (now - (this.slow ?? 0) > 90 && e.solver) {
      this.slow = now;
      const u = UNITS[e.experiment.units];
      this.clock.firstChild.textContent = number(e.time, e.time < 10 ? 3 : 4);
      this.clock.lastChild.textContent = u.time;
      if (this.fresh) { this.fresh = false; this.dock.update(); this._results(); }
      if (e.stepsNow || this.dock.mapDirty) { this.dock.mapDirty = false; this.dock.drawMap(); }
      this._readClock();
    }
    return drawn;
  }

  /** After a laser pulse, read the attoclock's hand from the momentum map. */
  async _readClock() {
    const e = this.engine, s = e.setup;
    // Read just after the pulse, before the fastest electrons reach the edge.
    if (e.experiment.kind !== 'laser' || e.clock || this.reading || e.time < s.pulse * 1.015 || this.dock.mapKind !== 'momentum' || !this.dock.map) return;
    if (e.values.eps < 0.6) return;
    this.reading = true;
    try {
      const analysis = e.analysis, k = s.exact.drift;
      this.dock.drawMap();
      const bins = await this.dock.map.directions(0.45 * k, 1.9 * k);
      if (analysis !== e.analysis) return;
      e.clock = { angle: clockAngle(bins), bins };
      this.fresh = true;
    } finally { this.reading = false; }
  }

  exportData() {
    const e = this.engine, a = e.analysis;
    if (!a) return;
    const u = UNITS[e.experiment.units], lines = [`# Quantum Tunneling Lab, ${e.experiment.name}`, `# ${JSON.stringify(e.values)}`, `# grid ${e.solver.n.join('x')}, step ${e.solver.dt} ${u.time}`,
      `time_${u.time},left,inside,right`];
    a.t.forEach((t, i) => lines.push([t, a.series.left[i], a.series.inside[i], a.series.right[i]].join(',')));
    save(`${e.experiment.id}-run.csv`, lines.join('\n'), 'text/csv');
  }
}

/**
 * Attoclock reading: angle, in degrees, between the direction in which most of the
 * electron flies and the direction set by the field at its peak (minus the vector
 * potential, which points to -z here). Zero would mean no delay and no pull.
 */
export function clockAngle(bins) {
  // Smooth over a few degrees, take the strongest direction, then the centre of mass around it.
  const n = bins.length, smooth = bins.map((_, i) => { let s = 0; for (let d = -8; d <= 8; d++) s += bins[(i + d + n) % n] * (9 - Math.abs(d)); return s; });
  let top = 0;
  smooth.forEach((v, i) => { if (v > smooth[top]) top = i; });
  let sum = 0, weight = 0;
  for (let d = -35; d <= 35; d++) { const w = smooth[(top + d + n) % n]; if (w > 0.5 * smooth[top]) { sum += d * w; weight += w; } }
  const angle = top + 0.5 + sum / weight;                 // degrees from +x towards +z
  return ((angle - 270 + 540) % 360) - 180;
}

export { TABLE, $ };
