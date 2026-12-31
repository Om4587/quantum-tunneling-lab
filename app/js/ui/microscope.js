/** Workspace: build structures from single atoms and see the electron waves they trap. */
import { h, number, toast, save, clamp } from './dom.js';
import { icon } from './icons.js';
import { slider, segmented, toggle } from './controls.js';
import { Chart, INK, valueAt } from './chart.js';
import { Corral, MOST_ATOMS } from '../gpu/corral.js';
import { SurfaceView } from '../gpu/surface.js';
import { Lines } from '../gpu/lines.js';
import { Pool } from '../pool.js';
import { SHAPES, SURFACE, snap, densityAt, circleLevels, waveNumberAt } from '../physics/corral.js';
import { project } from '../gpu/camera.js';

const VIEW = 21;                     // nm across the picture
const WORLD = 0.86;                  // half width of the surface in world units
const GOLD = [1.0, 0.72, 0.26];

const sketch = (atoms, size) => `<svg viewBox="-12 -12 24 24" width="44" height="28" aria-hidden="true">${atoms.map(([x, y]) => `<circle cx="${(x * 9 / size).toFixed(2)}" cy="${(y * 9 / size).toFixed(2)}" r="0.9" fill="currentColor"/>`).join('')}</svg>`;

export class Microscope {
  static async create(lab) {
    const m = new Microscope(lab);
    m.corral = await Corral.create(lab.gpu);
    m.surface = await SurfaceView.create(lab.gpu, lab.stage, { view: m.corral.view, size: [1024, 1024] });
    m.lines = await Lines.create(lab.gpu, lab.stage, 64);
    m._build();
    return m;
  }

  constructor(lab) {
    this.lab = lab;
    this.state = { shape: 'circle', n: 48, size: 7.13, voltage: 0.01, dark: 1, waves: false, relief: 1, distance: 0.6, snap: true };
    this.atoms = [];
    this.tip = [0, 0];
    this.tool = 'move';
    this.grabbed = -1;
    this.clock = 0;
    this.pool = new Pool(new URL('../physics/worker.js', import.meta.url));
    this.pose = { yaw: -0.35, pitch: 0.62, distance: 2.75, target: [0, -0.02, 0] };
    this._pointer();
  }

  get energy() { return this.state.voltage; }

  // ------------------------------------------------------------- interface

  _build() {
    const s = this.state, shell = this.lab.shell;
    this.items = Object.entries(SHAPES).map(([id, q]) => h('button.item', { type: 'button', 'data-id': id, onclick: () => this.arrange(id) },
      h('span.sketch', { html: sketch(q.make(Math.min(q.n, 40), q.size), q.size * 1.05) }), h('span.text', h('b', q.name), h('small', `${q.n} iron atoms`))));
    this.rail = [h('h2', 'Arrangements'), h('div.items', ...this.items)];

    const round = (name, title, onclick) => h('button.round', { type: 'button', title, 'aria-label': title, onclick, html: icon(name) });
    this.labels = h('div.labels');
    this.tipLabel = h('span.wall');
    this.labels.append(this.tipLabel);
    this.hero = h('div.hero', h('strong', ''), h('span', ''));
    this.modes = segmented({ options: [[false, 'Density', 'What the microscope sees'], [true, 'Waves from the tip', 'Electrons injected at the tip, spreading and bouncing']], value: false }, (w) => { s.waves = w; this.refresh(); });
    this.tools = segmented({ options: [['move', 'Move atoms'], ['add', 'Add'], ['remove', 'Remove'], ['look', 'Look around']], value: 'move' }, (t) => { this.tool = t; });
    this.hud = [this.labels, h('div.corner.left', h('div.title', h('h1', 'Atom microscope'), h('p', 'Iron atoms on copper, seen through tunneling electrons')), this.tools, this.hero),
      h('div.corner.right', this.modes, h('div.cluster', round('spin', 'Turn slowly (O)', () => { const c = this.lab.camera; c.spin = c.spin ? 0 : 0.16; }),
        round('cube', 'Angled view', () => this.look(this.pose)), round('front', 'Low view', () => this.look({ ...this.pose, pitch: 0.2 })), round('top', 'From above', () => this.look({ yaw: 0, pitch: 1.5, distance: 2.6 }))))];

    this.controls = {
      size: slider({ label: 'Radius', min: 2.5, max: 9, value: s.size, unit: 'nm', role: 'barrier', step: 0.01 }, (v) => { s.size = v; this.arrange(s.shape, true); }),
      n: slider({ label: 'Atoms', min: 2, max: 96, value: s.n, digits: 0, step: 1, role: 'barrier' }, (v) => { s.n = Math.round(v); this.arrange(s.shape, true); }),
      voltage: slider({ label: 'Voltage (electron energy)', min: -0.4, max: 0.6, value: s.voltage, digits: 3, unit: 'V', role: 'energy', step: 0.001 }, (v) => { s.voltage = v; this.refresh(); }),
      dark: slider({ label: 'Waves swallowed by atoms', min: 0, max: 1, value: s.dark }, (v) => { s.dark = v; this.refresh(); }),
      distance: slider({ label: 'Tip height', min: 0.3, max: 1.2, value: s.distance, unit: 'nm', digits: 2 }, (v) => { s.distance = v; this._readout(); }),
      relief: slider({ label: 'Relief', min: 0, max: 2.5, value: s.relief }, (v) => { s.relief = v; }),
    };
    this.table = h('dl.results');
    this.inspector = [
      h('p.about', 'Electrons on a copper surface behave like waves on a pond. Ring them in with iron atoms and they form standing waves. IBM built the first of these quantum corrals in 1993, atom by atom, with 48 atoms and a radius of 7.13 nm. Drag any atom and the waves rearrange at once.'),
      h('div.tries', h('button.chip', { type: 'button', onclick: () => { this.arrange('circle'); this.controls.voltage.set(s.voltage = 0.01); this.refresh(); } }, 'The 1993 corral'), h('button.chip', { type: 'button', onclick: () => this._mirage() }, 'Ellipse: tip at one focus'),
        h('button.chip', { type: 'button', onclick: () => this._gap() }, 'Open a gate'), h('button.chip', { type: 'button', onclick: () => { this.atoms = []; this.refresh(); } }, 'Clear')),
      h('h2', 'Controls'), h('div.controls', ...Object.values(this.controls), toggle({ label: 'Snap to the copper crystal', value: true }, (v) => { s.snap = v; })),
      h('h2', 'At the tip'), this.table];

    this.spectrum = new Chart({ x: { label: 'Voltage (V)', range: [-0.44, 0.6] }, y: { range: [0, 3] }, pick: (E) => { this.controls.voltage.set(s.voltage = clamp(E, -0.4, 0.6)); this.refresh(); },
      tip: (E) => { const y = valueAt(this.spectrum.series[0]?.points, E); return y === null ? null : [['voltage', `${number(E)} V`], ['density', `${number(y)} × copper`, INK.through]]; } });
    this.cut = new Chart({ x: { label: 'Position (nm)', range: [-VIEW / 2, VIEW / 2] }, y: { range: [0, 2.4] }, tip: (x) => { const y = valueAt(this.cut.series[0]?.points, x); return y === null ? null : [['position', `${number(x)} nm`], ['density', `${number(y)} × copper`, INK.through]]; } });
    this.current = new Chart({ x: { label: 'Tip height (nm)', range: [0.3, 1.2] }, y: { range: [1e-6, 1e3], log: true }, tip: (x) => [['height', `${number(x)} nm`], ['current', `${number(this._current(x))} nA`, INK.through]],
      pick: (x) => { this.controls.distance.set(s.distance = clamp(x, 0.3, 1.2)); this._readout(); } });
    const card = (title, unit, chart) => h('section.card', h('header', h('h3', title, h('small', `  ${unit}`))), chart.root);
    this.dock = [card('Spectrum at the tip', 'click to set the voltage', this.spectrum), card('Cut through the tip', 'density', this.cut), card('Tunnel current', 'nA', this.current)];
    this.arrange('circle');
    void shell;
  }

  show() {
    const { shell, camera } = this.lab;
    this.off = false;
    shell.rail.replaceChildren(...this.rail);
    shell.hud.replaceChildren(...this.hud);
    shell.inspector.replaceChildren(...this.inspector);
    shell.dock.replaceChildren(...this.dock);
    camera.spin = 0;
    camera.offset = [-0.1, -0.05];         // leave room for the captions on the left
    camera.pose(this.pose);
    this.refresh();
  }

  hide() { this.off = true; this.lab.camera.spin = 0; }
  look(pose) { this.lab.camera.spin = 0; this.lab.camera.pose(pose); }

  // ----------------------------------------------------------------- atoms

  arrange(id, keep = false) {
    const s = this.state, q = SHAPES[id];
    s.shape = id;
    if (!keep) { s.n = q.n; s.size = q.size; }
    this.atoms = q.make(s.n, s.size).map((p) => (s.snap ? snap(p) : p));
    this.controls.size.set(s.size);
    this.controls.n.set(s.n);
    this.controls.n.hidden = id === 'pair';
    this.items.forEach((b) => b.setAttribute('aria-current', String(b.dataset.id === id)));
    if (!keep) this.tip = [0, 0];
    this.refresh();
  }

  _mirage() {
    this.arrange('ellipse');
    this.tip = [-0.5 * this.state.size, 0];
    this.modes.set(this.state.waves = true);
    this.refresh();
  }

  _gap() {
    if (!this.atoms.length) return;
    // Take away the atoms nearest to the right-hand side.
    const order = [...this.atoms].sort((a, b) => Math.hypot(a[0] - this.state.size, a[1]) - Math.hypot(b[0] - this.state.size, b[1]));
    const gone = new Set(order.slice(0, Math.max(1, Math.round(this.atoms.length / 10))));
    this.atoms = this.atoms.filter((a) => !gone.has(a));
    this.refresh();
  }

  /** Recompute the image now, and the slower charts once things settle. */
  refresh() {
    const s = this.state;
    this.corral.update({ atoms: this.atoms, energy: this.energy, dark: s.dark, tip: this.tip, waves: s.waves });
    this._readout();
    clearTimeout(this.later);
    this.later = setTimeout(() => this._charts(), this.grabbed >= 0 ? 90 : 25);
  }

  _current(z) {
    // 1 nA at 0.6 nm over bare copper at 10 mV sets the scale.
    const here = this.here ?? 1, volts = Math.max(Math.abs(this.state.voltage), 0.002);
    return here * volts / 0.01 * Math.exp(-2 * SURFACE.decay * (z - 0.6));
  }

  _readout() {
    const s = this.state;
    this.here = densityAt(this.atoms, this.energy, s.dark, ...this.tip);
    const now = this._current(s.distance), wavelength = 2 * Math.PI / waveNumberAt(this.energy);
    this.hero.firstChild.textContent = `${number(now)} nA`;
    this.hero.lastChild.textContent = 'tunnels between tip and surface';
    const rows = [['Electron density here', `${number(this.here)} ×`, 'compared with bare copper'], ['Tip position', `${number(this.tip[0], 2)}, ${number(this.tip[1], 2)} nm`], ['0.1 nm closer', `${number(Math.exp(0.2 * SURFACE.decay))} × the current`],
      ['Wavelength', `${number(wavelength)} nm`], ['Atoms', String(this.atoms.length)]];
    this.table.replaceChildren(...rows.flatMap(([a, b, c]) => [h('dt', a), h('dd', h('b', b), c ? h('small', c) : null)]));
    this.current.set({ series: [{ points: Array.from({ length: 40 }, (_, i) => { const z = 0.3 + 0.9 * i / 39; return [z, this._current(z)]; }), colour: INK.through, name: 'current' }, { points: [[s.distance, now]], dots: true, size: 4, colour: INK.energy, name: 'now' }],
      y: { range: [1e-6, Math.max(1e3, 10 ** Math.ceil(Math.log10(this._current(0.3))))] } });
  }

  async _charts() {
    const token = this.token = {}, s = this.state, energies = Array.from({ length: 260 }, (_, i) => -0.435 + 1.035 * i / 259);
    const [y, cut] = await Promise.all([
      this.pool.map('spectrum', energies, (list) => ({ atoms: this.atoms, dark: s.dark, x: this.tip[0], y: this.tip[1], energies: list })),
      s.waves ? null : this.corral.cut(this.tip[1], VIEW)]);
    if (token !== this.token) return;
    const points = energies.map((E, i) => [E, y[i]]), top = Math.max(2.2, ...y) * 1.08;
    const round = s.shape === 'circle' && Math.hypot(...this.tip) < 0.3;
    const marks = [{ x: s.voltage, colour: INK.energy, dash: [] }];
    if (round) circleLevels(s.size).filter((E) => E < 0.6).forEach((E, i) => marks.push({ x: E, colour: INK.ink3, label: i ? undefined : 'levels of a perfect circle', dash: [2, 4] }));
    this.spectrum.set({ series: [{ points, colour: INK.through, name: 'dI/dV' }], marks, y: { range: [0, top] } });
    if (cut) this.cut.set({ series: [{ points: cut.filter((_, i) => i % 2 === 0), colour: INK.through, width: 1.8, name: 'density' }], marks: [{ x: this.tip[0], colour: INK.energy, dash: [] }], y: { range: [0, Math.max(2.4, ...cut.map((p) => Math.min(p[1], 6)))] }, note: '' });
    else this.cut.set({ series: [], marks: [], note: 'Switch to Density to see the cut' });
  }

  // --------------------------------------------------------------- pointer

  _pick(e) {
    const c = this.lab.shell.canvas, m = this.matrices, r = c.getBoundingClientRect();
    if (!m) return null;
    const x = ((e.clientX - r.left) / r.width) * 2 - 1 + m.offset[0], y = 1 - ((e.clientY - r.top) / r.height) * 2 + m.offset[1];
    const d = [0, 1, 2].map((i) => m.right[i] * m.tanX * x + m.up[i] * m.tanY * y - m.back[i]);
    const t = (0.015 - m.eye[1]) / d[1];
    if (!(t > 0)) return null;
    return [(m.eye[0] + t * d[0]) / WORLD * VIEW / 2, (m.eye[2] + t * d[2]) / WORLD * VIEW / 2];
  }

  _nearest(p, within = 0.75) {
    let best = -1, d = within;
    this.atoms.forEach((a, i) => { const q = Math.hypot(a[0] - p[0], a[1] - p[1]); if (q < d) { d = q; best = i; } });
    return best;
  }

  _pointer() {
    const c = this.lab.shell.canvas, cam = this.lab.camera, inside = (p) => p && Math.abs(p[0]) < VIEW / 2 - 0.3 && Math.abs(p[1]) < VIEW / 2 - 0.3;
    let mode = null, last = [0, 0], moved = 0;
    c.addEventListener('pointerdown', (e) => {
      if (this.off) return;
      last = [e.clientX, e.clientY];
      moved = 0;
      const p = this._pick(e), i = p ? this._nearest(p) : -1;
      mode = e.button === 2 || e.shiftKey ? 'pan' : 'orbit';
      if (e.button === 0 && !e.shiftKey && this.tool !== 'look' && inside(p)) {
        if (this.tool === 'move' && i >= 0) { mode = 'atom'; this.grabbed = i; }
        else if (this.tool === 'add') {
          if (this.atoms.length >= MOST_ATOMS) toast(`The microscope can follow ${MOST_ATOMS} atoms.`);
          else if (this._nearest(p, 0.24) < 0) { this.atoms.push(this.state.snap ? snap(p) : p); this.grabbed = this.atoms.length - 1; mode = 'atom'; this.refresh(); }
        } else if (this.tool === 'remove' && i >= 0) { this.atoms.splice(i, 1); mode = null; this.refresh(); }
      }
      if (mode) c.setPointerCapture(e.pointerId);
      if (mode === 'orbit') cam.spin = 0;
    });
    c.addEventListener('pointermove', (e) => {
      if (this.off) return;
      if (!mode) {
        const p = this.tool === 'look' ? null : this._pick(e);
        c.style.cursor = p && this._nearest(p) >= 0 && this.tool !== 'add' ? (this.tool === 'remove' ? 'not-allowed' : 'move') : this.tool === 'add' ? 'crosshair' : '';
        return;
      }
      const dx = e.clientX - last[0], dy = e.clientY - last[1];
      moved += Math.abs(dx) + Math.abs(dy);
      last = [e.clientX, e.clientY];
      if (mode === 'orbit') cam.orbit(dx, dy);
      else if (mode === 'pan') cam.pan(dx, dy, c.clientHeight);
      else {
        const p = this._pick(e);
        if (!inside(p)) return;
        const q = this.state.snap ? snap(p) : p, a = this.atoms[this.grabbed];
        if (!a || (a[0] === q[0] && a[1] === q[1]) || this.atoms.some((b, i) => i !== this.grabbed && Math.hypot(b[0] - q[0], b[1] - q[1]) < 0.24)) return;
        this.atoms[this.grabbed] = q;
        this.refresh();
      }
    });
    const end = (e) => {
      if (this.off) return;
      if (mode === 'orbit' && moved < 4 && this.tool !== 'look') { const p = this._pick(e); if (inside(p)) { this.tip = p; this.refresh(); } }     // a click moves the tip
      if (mode === 'atom') { this.grabbed = -1; this.refresh(); }
      mode = null;
    };
    c.addEventListener('pointerup', end);
    c.addEventListener('pointercancel', () => { mode = null; this.grabbed = -1; });
    c.addEventListener('wheel', (e) => { if (!this.off) cam.zoom(clamp(e.deltaY / 100, -3, 3)); }, { passive: true });
  }

  // ----------------------------------------------------------- every frame

  frame(dt) {
    if (this.off || this.lab.gpu.pending > 2) return false;
    this.clock += dt * 3.2;
    this.lab.camera.update(dt);
    this.draw();
    const m = this.matrices, x = this.tip[0] / VIEW * 2 * WORLD, z = this.tip[1] / VIEW * 2 * WORLD, [px, py, , w] = project(m.viewProj, [x, 0.34, z]), c = this.lab.shell.canvas;
    this.tipLabel.textContent = 'tip';
    this.tipLabel.style.transform = `translate(${((px / w) * 0.5 + 0.5) * c.clientWidth}px, ${(0.5 - (py / w) * 0.5) * c.clientHeight}px) translate(-50%, -100%)`;
    return true;
  }

  draw() {
    const { gpu, stage, camera } = this.lab, s = this.state, e = gpu.device.createCommandEncoder();
    const x = this.tip[0] / VIEW * 2 * WORLD, z = this.tip[1] / VIEW * 2 * WORLD, low = 0.02 + 0.10 * (s.distance - 0.3);
    // The needle: a narrow cone drawn as a few lines of light.
    const cone = [];
    for (let i = 0; i < 7; i++) { const a = i * 2 * Math.PI / 7; cone.push({ a: [x, low, z], b: [x + 0.045 * Math.cos(a), low + 0.3, z + 0.045 * Math.sin(a)], colour: GOLD, strength: 0.30, width: 1.1, fade: 0.9 }); }
    cone.push({ a: [x, 0, z], b: [x, low, z], colour: GOLD, strength: 1.6, width: 1.6 });
    this.lines.set(cone);
    this.corral.encode(e, { view: VIEW, tip: this.tip, waves: s.waves, clock: this.clock, relief: 0.032 * s.relief, bump: 0.095, grabbed: this.grabbed, glow: 0.35 });
    stage.fade = 1;
    this.matrices = stage.begin(camera, { box: [WORLD, 0.16, WORLD, 2 * WORLD / 1024], look: [1, 0.05, 0, 0], mode: [0, 0, 1, 0], scale: [0.5, 1, 1, 0], cut: [0, 0, 0, 0], extra: [0, WORLD / 10.5, 0, 1] });
    this.surface.draw(e, { walls: false, timing: gpu.timer?.span('picture'), overlay: (p) => this.lines.draw(p, true) });
    stage.finish(e);
    const read = gpu.timer?.finish(e);
    gpu.submit(e);
    read?.();
  }

  exportData() {
    save('corral.csv', ['# atoms (nm)', 'x,y', ...this.atoms.map((a) => a.join(',')), '# spectrum at the tip', 'voltage_V,density', ...(this.spectrum.series[0]?.points ?? []).map((p) => p.join(','))].join('\n'), 'text/csv');
  }
}
