/**
 * Runs one experiment: owns the solver, the picture and the measurements, and
 * decides how many time steps fit in each frame.
 */
import { WaveSolver, readRows, MAX_STEPS } from './gpu/solver.js';
import { Readback } from './gpu/device.js';
import { Pack } from './gpu/pack.js';
import { VolumeView } from './gpu/volume.js';
import { SurfaceView, SAMPLES } from './gpu/surface.js';
import { Trails } from './gpu/trails.js';
import { Lines, boxEdges } from './gpu/lines.js';
import { Analysis } from './analysis.js';
import { EXPERIMENTS, defaults } from './physics/experiments.js';
import { HBAR } from './physics/units.js';

const GLASS = [0.42, 0.52, 0.98], FRAME_BLUE = [0.35, 0.45, 0.70];

/** How each experiment is lit and framed; every number can be changed in the View panel. */
const LOOKS = {
  3: { bright: 15, floor: 0.04, crest: 0.7, opacity: 14, cut: 0, hills: 0, height: 0.17 },
  2: { bright: 1.25, floor: 0.05, crest: 0.6, opacity: 0, cut: 0, hills: 0, height: 0.17 },
};
const POSES = {
  3: { yaw: -0.42, pitch: 0.22, distance: 3.35, target: [0, -0.03, 0] },
  2: { yaw: -0.42, pitch: 0.46, distance: 2.85, target: [0, -0.02, 0] },
};

export class Engine {
  static async create(gpu, stage, camera) {
    const e = new Engine(gpu, stage, camera);
    e.lines = await Lines.create(gpu, stage);
    return e;
  }

  constructor(gpu, stage, camera) {
    Object.assign(this, { gpu, stage, camera });
    this.playing = true;
    this.loop = true;
    this.rate = 1;                 // playback speed chosen by the user
    this.direction = 1;            // -1 runs time backwards
    this.look = { ...LOOKS[3], mode: 0, hills: 0, height: 0.17, cut: 0, wave: true, walls: true, frame: true };
    this.paths = { on: false, strength: 0.5 };
    this.quality = 'standard';
    this.budget = 4;               // time steps the GPU can afford per frame
    this.share = 13;               // milliseconds of GPU time to use per frame
    this.done = 0;                 // fraction of a step owed from the last frame
    this.stepsNow = 0;
    this.busy = false;
    this.frameMs = 16;
    this.onMeasure = null;
    this.onRestart = null;
    this.generation = 0;
  }

  get time() { return this.solver?.time ?? 0; }
  get dims() { return this.solver?.dims ?? 3; }

  // ---------------------------------------------------------------- loading

  /** Open an experiment, or rebuild the current one. Only one load runs at a time. */
  async load(experiment, dims, values = defaults(experiment, dims)) {
    const mine = ++this.generation;
    this.busy = true;
    try {
      const setup = experiment.setup(values, dims, this.quality);
      const key = JSON.stringify([setup.n, setup.box, setup.kin]);
      const fresh = this.experiment !== experiment || this.key !== key;
      if (fresh) {
        const h = setup.box.map((b, a) => (setup.n[a] > 1 ? b / setup.n[a] : 1));
        const solver = await WaveSolver.create(this.gpu, { n: setup.n, h, kin: setup.kin, hbar: HBAR });
        await solver.setExperiment(experiment.code);
        const pack = await Pack.create(this.gpu, solver);
        const flat = solver.dims === 2;
        const view = flat
          ? await SurfaceView.create(this.gpu, this.stage, { view: pack.view, size: [setup.n[0], setup.n[2]], solver })
          : await VolumeView.create(this.gpu, this.stage, solver, pack);
        const trails = this.paths.on ? await this._makeTrails(solver, pack) : null;
        if (mine !== this.generation) {          // something newer was asked for meanwhile
          [solver, pack, view, trails].forEach((x) => x?.destroy());
          return false;
        }
        this._drop();
        Object.assign(this, { solver, pack, view, trails, key });
        if (this.gpu.timer) this.gpu.timer.each = {};
        this.sinceTidy = 0;
        this.readback = new Readback(this.gpu, setup.n[0] * 48);
        this.tallyback = new Readback(this.gpu, 32, 2);
        const other = this.experiment !== experiment || this.lastDims !== dims;
        if (other) {
          this.budget = Math.max(1, Math.min(MAX_STEPS, Math.round(0.9e9 / 60 / solver.cells)));
          Object.assign(this.look, LOOKS[solver.dims], setup.floor ? { floor: setup.floor } : {}, experiment.look?.[dims] ?? {});
          this.camera.pose({ ...POSES[solver.dims], ...(experiment.pose?.[dims] ?? {}) });
        }
        this.lastDims = dims;
      }
      this.experiment = experiment;
      this.values = values;
      this._apply(setup);
      await this.restart(mine);
      return true;
    } finally {
      if (mine === this.generation) this.busy = false;
    }
  }

  _makeTrails(solver, pack) {
    const flat = solver.dims === 2;
    return Trails.create(this.gpu, this.stage, solver, { count: flat ? 1600 : 3500, length: 40, samples: flat ? SAMPLES : 1, surface: flat ? pack.view : null });
  }

  /** Turn trajectories on or off; they are built the first time they are wanted. */
  async showPaths(on) {
    this.paths.on = on;
    if (!on || !this.solver) return;
    if (!this.trails) {
      const { solver, pack } = this, trails = await this._makeTrails(solver, pack);
      if (solver !== this.solver) { trails.destroy(); return; }
      this.trails = trails;
    }
    await this.restart();
  }

  /** Compile the other experiments in the background, one at a time. */
  async warm() {
    for (const x of EXPERIMENTS) for (const dims of x.dims) {
      if (x === this.experiment && dims === this.lastDims) continue;
      const s = x.setup(defaults(x, dims), dims, 'standard'), h = s.box.map((b, a) => (s.n[a] > 1 ? b / s.n[a] : 1));
      await WaveSolver.warm(this.gpu, { n: s.n, h, kin: s.kin, hbar: HBAR }, x.code);
      await new Promise((done) => setTimeout(done, 60));
    }
  }

  _drop() {
    [this.solver, this.pack, this.view, this.trails, this.readback, this.tallyback].forEach((x) => x?.destroy());
  }

  /** New control values. Changes that keep the grid take effect at once and restart the wave. */
  async set(changes) {
    return this.load(this.experiment, this.lastDims, { ...this.values, ...changes });
  }

  _apply(setup) {
    const { solver } = this;
    this.setup = setup;
    solver.setTimeStep(setup.dt);
    solver.setParams(setup.P);
    if (setup.table) solver.setTable(setup.table);
    solver.rebuildPotential();
    // World units: a long box is 2 wide; a square or cubic one is shrunk to stay in frame.
    const square = setup.box[2] > 0.9 * setup.box[0];
    this.scale = 2 / setup.box[0] * (square ? (solver.dims === 2 ? 0.72 : 0.66) : 1);
    this.half = setup.box.map((b, a) => (solver.n[a] > 1 ? b * this.scale / 2 : 0.35));
    solver.drive = this._drive(setup);
    this._outline();
  }

  _drive(setup) {
    const extra = {};
    if (setup.nonlinear) extra.nonlinear = setup.nonlinear / this.solver.volume;
    if (!setup.wobble && !setup.field && !setup.beamWave && !setup.nonlinear) return null;
    return (t) => {
      const d = { ...extra };
      if (setup.wobble) d.scale = setup.wobble(t);
      if (setup.field) d.field = setup.field(t);
      if (setup.beamWave) {
        const b = setup.beamWave, u = Math.min(Math.max(t / b.ramp, 0), 1);
        d.beam = { amp: b.amp * u * u * (3 - 2 * u), k: b.k, phase: setup.energy * t / HBAR, waist: b.waist, focus: b.focus };
      }
      return d;
    };
  }

  /** Box, barrier edges and floor reflections as thin lines. */
  _outline() {
    const { setup, half, scale } = this, list = [];
    if (this.dims === 3) {
      list.push(...boxEdges(half.map((v) => -v), half, { colour: FRAME_BLUE, strength: 0.11, width: 1 }));
      for (const [a, b] of setup.boxes ?? []) {
        if (!this.look.walls) break;
        const strength = Math.min(0.8, 0.15 + 0.12 * setup.reference);
        list.push(...boxEdges([a * scale, -half[1], -half[2]], [b * scale, half[1], half[2]], { colour: GLASS, strength, width: 1.3 }));
        const drop = -2 * half[1] - 0.09;               // mirror image in the floor
        list.push(...boxEdges([a * scale, drop - half[1], -half[2]], [b * scale, drop + half[1], half[2]], { colour: GLASS, strength: strength * 0.09, width: 1.3 }));
      }
    } else {
      list.push(...boxEdges([-half[0], 0, -half[2]], [half[0], 0, half[2]], { colour: FRAME_BLUE, strength: 0.3, width: 1 }));
    }
    this.lines.set(this.look.frame ? list : list.filter((l) => l.colour !== FRAME_BLUE));
  }

  // ---------------------------------------------------------------- running

  _stepSize() {
    this.solver.setTimeStep(this.setup.dt * this.direction);
  }

  /** Back to the starting wave, with fresh measurements. */
  async restart(token = this.generation) {
    const { solver, gpu, setup } = this;
    this.busy = true;
    this.direction = 1;
    this._stepSize();
    solver.reset({ empty: !!setup.beam });
    const e = gpu.device.createCommandEncoder();
    solver.measure(e);
    gpu.submit(e);
    const first = readRows(await gpu.read(solver.rows), solver.n[0]);
    if (token !== this.generation || solver !== this.solver) return;
    this.analysis = new Analysis(this.experiment, setup, solver);
    this.analysis.push(first, 0);
    // Brightness is judged against the current peak, but never below this floor.
    const beamPeak = setup.beam ? setup.beamWave.amp ** 2 * 1.6 : 0;
    this.peak = Math.max(first.peak, beamPeak, 1e-12);
    this.firstPeak = this.peak;
    this.trails?.reset(this._pathOptions());
    this.accumulated = 0;
    this.fadeIn = 0;
    this.finished = false;
    this.busy = false;
    this.onRestart?.();
  }

  _pathOptions() {
    const { setup, solver } = this, v = 2 * setup.kin * setup.k0 / HBAR;
    const beam = setup.beam ? { rate: 0.02, x: -setup.box[0] / 2 + setup.layer * 1.05, sigma: setup.beamWave.waist / 2, z: 0 } : null;
    return { wall: setup.radial ? 1e9 : setup.wall ?? 0, speed: Math.max(v, 1e-3), world: this.scale, peak: this.peak, beam,
      edge: 1 - 0.4 * (setup.layer ?? 0) / (setup.box[0] / 2) };
  }

  /** Simulated time per second of real time at normal speed. */
  get pace() {
    const s = this.setup;
    if (Number.isFinite(s.duration)) return s.duration / (this.experiment.seconds ?? 9);
    return s.exact.period ? s.exact.period / 5 : (s.box[0] / 2 - s.start) / (2 * s.kin * s.k0 / HBAR) / 7;
  }

  /** One displayed frame; dt is the real time since the last one, in seconds. */
  frame(dt) {
    const { gpu, stage, solver, setup } = this;
    if (this.busy || !solver || gpu.pending > 2) return false;
    this.camera.update(dt);
    // Decide how many steps to take: what the chosen speed asks for, if the GPU can afford it.
    let steps = 0;
    if (this.playing && !this.finished) {
      this.done += this.pace * this.rate * Math.min(dt, 0.05) / setup.dt;
      steps = Math.min(Math.floor(this.done), Math.floor(this.budget), MAX_STEPS);
      this.done = Math.min(this.done - steps, 1);
    }
    if (this.single) { steps = this.single; this.single = 0; }
    this._draw(steps);
    this.stepsNow = steps;

    if (this.playing && this.direction < 0 && solver.time <= 0) { this.playing = false; this.onStop?.(); }
    if (this.playing && this.direction > 0 && solver.time > setup.duration) {
      if (this.loop) this.leaving = true; else { this.finished = true; this.playing = false; this.onStop?.(); }
    }
    this.fadeIn = Math.min(1, (this.fadeIn ?? 1) + dt * 4);
    if (this.leaving) {
      this.fadeOut = (this.fadeOut ?? 1) - dt * 3;
      if (this.fadeOut <= 0) { this.leaving = false; this.fadeOut = 1; this.restart(); }
    }
    stage.fade = Math.min(this.fadeIn, this.fadeOut ?? 1);
    return true;
  }

  _uniforms() {
    const { look, setup, solver, half, scale, peak } = this, cell = solver.h[0] * scale;
    const flat = solver.dims === 2;
    const cut = look.cut > 0 ? half[2] * (1 - 2 * look.cut) : half[2];
    // Height of one energy unit in the 2-D view: walls clearly visible, never absurd.
    const tall = 0.42 / Math.max(setup.reference, 1.2 * setup.energy, 1e-6);
    return {
      box: [...half, cell], look: [look.bright, look.floor, look.crest, look.opacity],
      mode: [look.mode, 0, look.height * (flat ? 1 : 0), setup.energy],
      scale: flat ? [setup.iso, setup.reference, scale, tall] : [setup.iso, setup.invert ? -1 : 1, scale, 0],
      cut: [-half[2], cut, flat ? 0.6 / peak : 1 / (peak * 0.16 * solver.n[1]), 1],
      // In 3-D, waves that never meet a side absorber fade out softly at the side faces.
      extra: [!flat && setup.boxes ? 1 : 0, this._ruler() * scale, look.hills, 0],
    };
  }

  /** Spacing of the floor grid, in length units: 1, 2 or 5 times a power of ten. */
  _ruler() {
    const raw = this.setup.box[0] / 12, p = 10 ** Math.floor(Math.log10(raw)), m = raw / p;
    return (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p;
  }

  _draw(steps, target) {
    const { gpu, stage, solver, view, pack, setup, look } = this;
    const e = gpu.device.createCommandEncoder(), timer = gpu.timer;
    if (steps > 0) {
      solver.advance(e, steps, timer?.span('steps'));
      // A closed system loses about 1e-7 of its probability per step to rounding; put it back.
      if (!setup.layer && (this.sinceTidy += steps) > 3000) { this.sinceTidy = 0; solver.normalise(e); }
      if (this.paths.on && this.trails) this.trails.advance(e, steps * solver.dt, this._pathOptions());
    }
    let deliver = null, tally = null;
    if (steps > 0) {
      solver.measure(e, timer?.span('measure'));
      deliver = this.readback.capture(e, solver.rows);
      if (this.paths.on && this.trails && stage.frameNumber % 8 === 0) tally = this.tallyback.capture(e, this.trails.tally);
    }
    this.matrices = stage.begin(this.camera, this._uniforms());
    pack.encode(e, {
      gain: (setup.boost ?? 1) / this.peak, potential: 1 / setup.reference, clampV: setup.clampV ?? 40,
      mode: look.mode === 1 ? 2 : setup.radial ? 1 : 0, kstep: Math.max(1e-4, Math.sin(Math.min(setup.k0 * solver.h[0], 1.2))),
    }, timer?.span('picture'));
    const flat = solver.dims === 2;
    view.draw(e, {
      timing: timer?.span('picture'), walls: look.walls, keep: this.camera.moving || steps ? 0.45 : 0.85,
      overlay: (p) => {
        this.lines.draw(p, flat);
        // In 3-D thousands of strands overlap along each line of sight, so each is fainter.
        if (this.paths.on && this.trails) this.trails.draw(p, { strength: this.paths.strength * (flat ? 0.75 : 0.18), lift: 0.004, width: flat ? 1.1 : 0.9 });
      },
    });
    stage.finish(e, target, timer?.span('picture'));
    const time = solver.time, analysis = this.analysis, read = timer?.finish(e, { steps });
    gpu.submit(e);
    read?.();
    deliver?.((data) => {
      if (analysis !== this.analysis || this.direction < 0) return;
      const m = readRows(data, solver.n[0]);
      if (!Number.isFinite(m.total)) { this.onTrouble?.('The wave became unstable and was restarted.'); this.restart(); return; }
      analysis.push(m, time);
      const want = Math.max(m.peak, this.firstPeak * (setup.beam ? 0.4 : 0.02));
      this.peak += (want - this.peak) * (want > this.peak ? 0.35 : 0.06);
      this.onMeasure?.(analysis);
    });
    tally?.((data) => { if (analysis === this.analysis) analysis.setPaths(new Uint32Array(data.buffer), this.trails.count); });
  }

  /**
   * Keep the picture smooth. Measured GPU times say how many steps fit in a frame;
   * if frames still come late, something else needs the GPU, so ask for less of it.
   */
  tune(frameMs) {
    if (this.busy) return;
    this.frameMs = this.frameMs * 0.94 + Math.min(frameMs, 100) * 0.06;
    if (this.frameMs > 19.5) this.share = Math.max(6, this.share * 0.995);
    else if (this.frameMs < 17.2) this.share = Math.min(13, this.share * 1.004);
    const { ms, each } = this.gpu.timer ?? { ms: {}, each: {} };
    if (each.steps) {
      const picture = (ms.picture ?? 0) + (ms.measure ?? 0);
      this.budget += (Math.min(MAX_STEPS, Math.max(1, (this.share - picture) / each.steps)) - this.budget) * 0.15;
      if (this.view.scale !== undefined) {
        if (picture > 0.62 * this.share) this.view.scale = Math.max(0.5, this.view.scale - 0.005);
        else if (picture < 0.42 * this.share) this.view.scale = Math.min(1, this.view.scale + 0.003);
      }
    } else if (this.frameMs > 19.5) this.budget = Math.max(1, this.budget * 0.985);
    else if (this.stepsNow >= Math.floor(this.budget)) this.budget = Math.min(MAX_STEPS, this.budget * 1.01 + 0.01);
  }

  reverse() {
    this.direction *= -1;
    this._stepSize();
    this.leaving = false;
    this.finished = false;
    this.playing = true;
  }

  refreshLines() { this._outline(); }
}
