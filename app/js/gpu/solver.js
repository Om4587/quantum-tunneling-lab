/**
 * Time-dependent Schrödinger equation on the GPU, in two or three dimensions.
 *
 *   i hbar dψ/dt = [ -kin ∇² + V(r) s(t) + F(t)·r + g|ψ|² - i W(r) ] ψ
 *
 * Second-order symmetric splitting: half a potential kick, one exact kinetic step
 * (see fft.js), half a kick. Consecutive half kicks merge into full ones. W is an
 * absorbing layer that swallows waves leaving the box without reflecting them.
 *
 * ψ is stored so that the sum of |ψ|² over all cells is the total probability.
 */
import { planLine, lineTable, linePass, COMPLEX } from './fft.js';

const STEP_STRIDE = 256;        // bytes between entries of the per-step uniform buffer
export const MAX_STEPS = 128;   // per frame
export const TABLE = 1 << 17;   // floats in the lookup table an experiment may use

const STEP = /* wgsl */`
struct Step {
  amount: f32, scale: f32, nonlinear: f32, imaginary: f32,
  field: vec3f, beamAmp: f32,
  beamK: vec3f, beamPhase: f32,
  beamWaist: f32, beamFocus: f32, beamPower: f32, unused: f32,
}
`;

/** Shared by every experiment: smooth edges and the absorbing layer. */
export const TOOLBOX = /* wgsl */`
// Smooth step from 0 to 1 over a width w (kept in range: tanh overflows on some GPUs).
fn edge(u: f32, w: f32) -> f32 { return 0.5 + 0.5 * tanh(clamp(u / w, -20.0, 20.0)); }
fn slab(x: f32, centre: f32, width: f32, w: f32) -> f32 {
  return edge(x - centre + 0.5 * width, w) - edge(x - centre - 0.5 * width, w);
}
// Manolopoulos' reflection-free absorber (J. Chem. Phys. 117, 9552, 2002).
// depth runs from 0 at the inner edge to thickness at the wall; reflects under 1 %
// for every wave shorter than about one thickness.
fn absorb(depth: f32, thickness: f32) -> f32 {
  if (depth <= 0.0 || thickness <= 0.0) { return 0.0; }
  const c = 2.62206;
  let kmin = c / (0.4 * thickness);
  let z = min(c * depth / thickness, c - 0.02);
  let shape = 0.112449 * z - 0.00828735 * z * z * z + 4.0 / ((c - z) * (c - z)) - 4.0 / ((c + z) * (c + z));
  return KIN * kmin * kmin * shape;
}
fn rotated(r: vec2f, a: f32) -> vec2f { let c = cos(a); let s = sin(a); return vec2f(c*r.x - s*r.y, s*r.x + c*r.y); }
`;

export class WaveSolver {
  /**
   * @param {object} o  n: [nx, ny, nz] cells (ny = 1 for two dimensions), h: spacing,
   *                    kin: hbar²/2m, hbar
   */
  static async create(gpu, o) {
    const s = new WaveSolver(gpu, o);
    await s._build();
    return s;
  }

  /** Compile an experiment's programs without running it, so that opening it later is instant. */
  static async warm(gpu, o, code) {
    const s = new WaveSolver(gpu, o);
    s.dry = true;
    await s._compileLines();
    await s.setExperiment(code);
  }

  constructor(gpu, { n, h, kin, hbar }) {
    this.gpu = gpu;
    this.n = n;
    this.h = h;
    this.kin = kin;
    this.hbar = hbar;
    this.cells = n[0] * n[1] * n[2];
    this.dims = n[1] > 1 ? 3 : 2;
    this.origin = n.map((m, a) => (m > 1 ? -(m / 2 - 0.5) * h[a] : 0));
    this.volume = h.reduce((v, x, a) => v * (n[a] > 1 ? x : 1), 1);
    this.time = 0;
    this.dt = 0;
    this.imaginary = false;
    this.drive = null;           // (t) => {scale, field, nonlinear, beam}
    this.owned = [];
  }

  get axes() { return [0, 1, 2].filter((a) => this.n[a] > 1); }

  /** WGSL every program shares: grid constants as literals, so the compiler can fold them. */
  constants() {
    const [nx, ny, nz] = this.n;
    const f = (x) => { const t = x.toPrecision(9); return /[.e]/.test(t) ? t : t + '.0'; };
    return `const NX = ${nx}u; const NY = ${ny}u; const NZ = ${nz}u; const CELLS = ${this.cells}u;
const H = vec3f(${this.h.map(f).join(', ')});
const ORIGIN = vec3f(${this.origin.map(f).join(', ')});
const KIN = ${f(this.kin)}; const HBAR = ${f(this.hbar)};
fn cellAt(x: u32, y: u32, z: u32) -> u32 { return x + NX * (y + NY * z); }
fn position(c: vec3u) -> vec3f { return ORIGIN + vec3f(c) * H; }
`;
  }

  _keep(b) { this.owned.push(b); return b; }

  /** Explicit layout, so a program may ignore bindings it was given. */
  _layout(kinds) {
    const type = { u: 'uniform', r: 'read-only-storage', rw: 'storage' };
    return this.gpu.device.createBindGroupLayout({ entries: kinds.map((k, binding) => ({
      binding, visibility: GPUShaderStage.COMPUTE, buffer: typeof k === 'string' ? { type: type[k] } : k,
    })) });
  }

  /** Compile one program and bind its buffers. */
  async _program(label, code, kinds, buffers) {
    const group = this._layout(kinds);
    const layout = this.gpu.device.createPipelineLayout({ bindGroupLayouts: [group] });
    const pipeline = await this.gpu.compute(label, code, { layout });
    if (this.dry) return { pipeline };
    return {
      pipeline,
      group: this.gpu.device.createBindGroup({ layout: group,
        entries: buffers.map((buffer, binding) => ({ binding, resource: { buffer } })) }),
    };
  }

  /** One fused kinetic program per axis. */
  async _compileLines() {
    this.lineLayout = this._layout([{ type: 'uniform', hasDynamicOffset: true, minBindingSize: 64 }, 'rw', 'r', 'r']);
    const layout = this.gpu.device.createPipelineLayout({ bindGroupLayouts: [this.lineLayout] });
    this.lines = await Promise.all(this.axes.map(async (axis, i, all) => {
      const plan = planLine(this.n[axis], this.gpu.device.limits), role = { first: i === 0, last: i === all.length - 1 };
      return { axis, plan, pipeline: await this.gpu.compute(`line ${'xyz'[axis]}`, this._lineCode(axis, plan, role), { layout }) };
    }));
  }

  async _build() {
    const { gpu, n, cells } = this;
    this.psi = this._keep(gpu.storage('psi', cells * 8));
    this.pot = this._keep(gpu.storage('potential', cells * 8));
    this.params = this._keep(gpu.uniform('experiment', 32 * 16));
    this.table = this._keep(gpu.storage('table', TABLE * 4));
    this.steps = this._keep(gpu.uniform('steps', STEP_STRIDE * (MAX_STEPS + 2)));
    this.cols = this._keep(gpu.storage('columns', n[0] * n[2] * 48));
    this.rows = this._keep(gpu.storage('rows', n[0] * 48));
    this.total = this._keep(gpu.storage('total', 16));

    await this._compileLines();
    for (const l of this.lines) {
      const { axis, plan } = l;
      l.table = this._keep(gpu.storage(`lut ${axis}`, n[axis] * 16));
      l.group = gpu.device.createBindGroup({ layout: this.lineLayout, entries: [
        { binding: 0, resource: { buffer: this.steps, size: 64 } },
        { binding: 1, resource: { buffer: this.psi } },
        { binding: 2, resource: { buffer: this.pot } },
        { binding: 3, resource: { buffer: l.table } },
      ] });
      l.groups = axis === 0 ? [n[1] * n[2] / plan.lines, 1] : [n[0] / plan.lines, axis === 1 ? n[2] : n[1]];
    }
  }

  _lineCode(axis, plan, { first, last }) {
    const { n, lines, perLine } = plan;
    const place = [
      'let l = wg.x * LINES + line; let iy = l % NY; let iz = l / NY; let base = NX * l; const stride = 1u;',
      'let ix = wg.x * LINES + line; let iz = wg.y; let base = ix + NX * NY * iz; const stride = NX;',
      'let ix = wg.x * LINES + line; let iy = wg.y; let base = ix + NX * iy; const stride = NX * NY;',
    ][axis];
    const cell = (p) => ['vec3u(' + p + ', iy, iz)', 'vec3u(ix, ' + p + ', iz)', 'vec3u(ix, iy, ' + p + ')'][axis];
    const at = (p) => (axis === 0 ? `base + ${p}` : `base + ${p} * stride`);
    return `${this.constants()}${STEP}${COMPLEX}
const N = ${n}u; const LINES = ${lines}u; const PER_LINE = ${perLine}u;
@group(0) @binding(0) var<uniform> now: Step;
@group(0) @binding(1) var<storage, read_write> psi: array<vec2f>;
@group(0) @binding(2) var<storage, read> pot: array<vec2f>;
@group(0) @binding(3) var<storage, read> lut: array<vec2f>;
var<workgroup> s: array<vec2f, ${n * lines}>;

// A steady incoming Gaussian beam: the absorbing layer relaxes towards it, so the
// layer feeds the beam in and still swallows whatever comes back.
fn beam(r: vec3f) -> vec2f {
  let k = length(now.beamK);
  let along = dot(r - vec3f(now.beamFocus, 0.0, 0.0), now.beamK / k);
  let rel = r - vec3f(now.beamFocus, 0.0, 0.0);
  let across = max(dot(rel, rel) - along * along, 0.0);
  let w2 = now.beamWaist * now.beamWaist;
  let q = vec2f(1.0, 2.0 * along / (k * w2));
  let q2 = dot(q, q);
  let phase = k * along - now.beamPhase + across * q.y / (w2 * q2) - now.beamPower * atan2(q.y, q.x);
  return now.beamAmp * exp(-across / (w2 * q2)) * pow(q2, -0.5 * now.beamPower) * vec2f(cos(phase), sin(phase));
}

fn kick(z: vec2f, i: u32, cell: vec3u) -> vec2f {
  let p = pot[i];
  let r = position(cell);
  let v = p.x * now.scale + dot(now.field, r) + now.nonlinear * dot(z, z);
  if (now.imaginary > 0.5) { return z * exp(-now.amount * v); }
  let a = now.amount * v;
  var turn = vec2f(cos(a), -sin(a));
  turn *= 1.5 - 0.5 * dot(turn, turn);          // keep |turn| = 1 to the last bit
  let keep = exp(-abs(now.amount) * p.y);
  var out = keep * cmul(z, turn);
  if (now.beamAmp > 0.0 && p.y > 0.0 && r.x < 0.0) { out += (1.0 - keep) * beam(r); }
  return out;
}
fn load(i: u32, cell: vec3u) -> vec2f {
  ${first ? 'if (now.amount != 0.0) { return kick(psi[i], i, cell); }' : ''}
  return psi[i];
}
fn save(i: u32, cell: vec3u, z: vec2f) {
  ${last ? 'if (now.amount != 0.0) { psi[i] = kick(z, i, cell); return; }' : ''}
  psi[i] = z;
}

@compute @workgroup_size(${perLine * lines})
fn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lid: u32) {
  let q = lid % PER_LINE;
  let line = lid / PER_LINE;
  let row = line * N;
  ${place}
${linePass(plan, {
    load: (p) => `load(${at(p)}, ${cell(p)})`,
    store: (p, z) => `save(${at(p)}, ${cell(p)}, ${z});`,
    middle: (z, p) => `cmul(${z}, lut[N + ${p}])`,
  })}
}`;
  }

  /** Set the time step (negative runs time backwards) and the kinetic phases that go with it. */
  setTimeStep(dt, imaginary = false) {
    if (dt === this.dt && imaginary === this.imaginary) return;
    const resized = Math.abs(dt) !== Math.abs(this.dt);
    this.dt = dt;
    this.imaginary = imaginary;
    for (const l of this.lines) {
      this.gpu.write(l.table, lineTable(l.plan, this.h[l.axis], this.kin * dt / this.hbar, imaginary));
    }
    if (resized && this.programs && this.numbers) {        // the absorber's strength is limited per step
      this.setParams(this.numbers);
      this.rebuildPotential();
    }
  }

  /**
   * Install an experiment. `code` is WGSL defining
   *   potential(r) -> f32, absorber(r) -> f32, initial(r) -> vec2f, region(r) -> u32 (0-3)
   * and may read P[0..30] (vec4f) and table[0..TABLE-1].
   */
  async setExperiment(code) {
    const shared = `${this.constants()}${COMPLEX}
@group(0) @binding(0) var<uniform> P: array<vec4f, 32>;      // P[31].x is |dt| / hbar
@group(0) @binding(1) var<storage, read> table: array<f32>;
// Linear lookup of a table section holding count values spaced dx apart, zero outside.
fn lookup(first: u32, count: u32, u: f32) -> f32 {
  if (u < 0.0 || u >= f32(count - 1u)) { return 0.0; }
  let i = u32(u); return mix(table[first + i], table[first + i + 1u], u - f32(i));
}
${TOOLBOX}
${code}
`;
    const given = [this.params, this.table];
    const [potential, initial, columns, rows, sum, scale] = await Promise.all([
      this._program('potential', `${shared}
@group(0) @binding(2) var<storage, read_write> pot: array<vec2f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  let r = position(g);
  // The absorber may remove at most a factor e^-6 in one step: plenty, and still countable.
  pot[cellAt(g.x, g.y, g.z)] = vec2f(potential(r), min(absorber(r), 6.0 / max(P[31].x, 1e-9)));
}`, ['u', 'r', 'rw'], [...given, this.pot]),
      this._program('initial', `${shared}
@group(0) @binding(2) var<storage, read_write> psi: array<vec2f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  psi[cellAt(g.x, g.y, g.z)] = initial(position(g));
}`, ['u', 'r', 'rw'], [...given, this.psi]),
      this._program('columns', `${shared}
@group(0) @binding(2) var<storage, read> psi: array<vec2f>;
@group(0) @binding(3) var<storage, read> pot: array<vec2f>;
@group(0) @binding(4) var<storage, read_write> cols: array<vec4f>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) g: vec3u) {
  var wave = vec4f(0.0); var inside = vec4f(0.0); var lost = vec4f(0.0);
  for (var y = 0u; y < NY; y++) {
    let i = cellAt(g.x, y, g.y);
    let z = psi[i]; let d = dot(z, z);
    let k = min(region(position(vec3u(g.x, y, g.y))), 3u);
    wave = vec4f(wave.xyz + vec3f(d, z), max(wave.w, d));
    inside[k] += d;
    // Probability swallowed per unit time, exact for a finite step (2W/hbar when W dt is small).
    lost[k] += d * 2.0 * sinh(pot[i].y * P[31].x) / max(P[31].x * HBAR, 1e-9);
  }
  let o = 3u * (g.x + NX * g.y);
  cols[o] = wave; cols[o + 1u] = inside; cols[o + 2u] = lost;
}`, ['u', 'r', 'r', 'r', 'rw'], [...given, this.psi, this.pot, this.cols]),
      this._program('rows', `${this.constants()}
@group(0) @binding(0) var<storage, read> cols: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> rows: array<vec4f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  var wave = vec4f(0.0); var inside = vec4f(0.0); var lost = vec4f(0.0);
  for (var z = 0u; z < NZ; z++) {
    let o = 3u * (g.x + NX * z);
    let c = cols[o];
    wave = vec4f(wave.xyz + c.xyz, max(wave.w, c.w));
    inside += cols[o + 1u]; lost += cols[o + 2u];
  }
  rows[3u * g.x] = wave; rows[3u * g.x + 1u] = inside; rows[3u * g.x + 2u] = lost;
}`, ['r', 'rw'], [this.cols, this.rows]),
      this._program('sum', `${this.constants()}
@group(0) @binding(0) var<storage, read> rows: array<vec4f>;
@group(0) @binding(1) var<storage, read_write> total: array<f32>;
@compute @workgroup_size(1) fn main() {
  var t = 0.0; for (var x = 0u; x < NX; x++) { t += rows[3u * x].x; }
  total[0] = t;
}`, ['r', 'rw'], [this.rows, this.total]),
      this._program('scale', `${this.constants()}
@group(0) @binding(0) var<storage, read> total: array<f32>;
@group(0) @binding(1) var<storage, read_write> psi: array<vec2f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  psi[cellAt(g.x, g.y, g.z)] *= inverseSqrt(max(total[0], 1e-30));
}`, ['r', 'rw'], [this.total, this.psi]),
    ]);
    this.programs = { potential, initial, columns, rows, sum, scale };
  }

  _run(pass, name) {
    pass.setPipeline(this.programs[name].pipeline);
    pass.setBindGroup(0, this.programs[name].group);
    const [nx, ny, nz] = this.n;
    const size = {
      potential: [Math.ceil(nx / 64), ny, nz], initial: [Math.ceil(nx / 64), ny, nz], scale: [Math.ceil(nx / 64), ny, nz],
      columns: [Math.ceil(nx / 8), Math.ceil(nz / 8)], rows: [Math.ceil(nx / 64)], sum: [1],
    }[name];
    pass.dispatchWorkgroups(...size);
  }

  setParams(values) {
    this.numbers = new Float32Array(128);
    this.numbers.set(values);
    this.numbers[124] = Math.abs(this.dt) / this.hbar;
    this.gpu.write(this.params, this.numbers);
  }
  setTable(values) { this.gpu.write(this.table, new Float32Array(values)); }

  rebuildPotential() {
    const e = this.gpu.device.createCommandEncoder();
    const p = e.beginComputePass();
    this._run(p, 'potential');
    p.end();
    this.gpu.submit(e);
  }

  /** Put the initial wave on the grid, normalised to total probability 1 (or empty). */
  reset({ empty = false } = {}) {
    const e = this.gpu.device.createCommandEncoder();
    if (empty) e.clearBuffer(this.psi);
    else {
      const p = e.beginComputePass();
      for (const name of ['initial', 'columns', 'rows', 'sum', 'scale']) this._run(p, name);
      p.end();
    }
    this.gpu.submit(e);
    this.time = 0;
  }

  /** Encode `count` time steps. Returns the simulated time after them. */
  advance(encoder, count, timing) {
    const { dt, hbar, drive } = this;
    const data = new Float32Array((count + 2) * STEP_STRIDE / 4);
    const write = (slot, amount, t) => {
      const d = drive ? drive(t) : {};
      const o = slot * STEP_STRIDE / 4;
      data[o] = amount;
      data[o + 1] = d.scale ?? 1;
      data[o + 2] = d.nonlinear ?? 0;
      data[o + 3] = this.imaginary ? 1 : 0;
      if (d.field) data.set(d.field, o + 4);
      if (d.beam) {
        data[o + 7] = d.beam.amp;
        data.set(d.beam.k, o + 8);
        data[o + 11] = d.beam.phase;
        data[o + 12] = d.beam.waist;
        data[o + 13] = d.beam.focus;
        data[o + 14] = (this.dims - 1) / 2;
      }
    };
    const unit = dt / hbar;
    for (let i = 0; i < count; i++) write(i, i ? unit : unit / 2, this.time + i * dt);
    write(count, unit / 2, this.time + count * dt);      // closing half kick; slot count+1 stays zero
    this.gpu.write(this.steps, data);

    const pass = encoder.beginComputePass({ timestampWrites: timing });
    for (let i = 0; i < count; i++) {
      this.lines.forEach((l, a) => {
        const slot = a === 0 ? i : a === this.lines.length - 1 && i === count - 1 ? count : count + 1;
        pass.setPipeline(l.pipeline);
        pass.setBindGroup(0, l.group, [slot * STEP_STRIDE]);
        pass.dispatchWorkgroups(...l.groups);
      });
    }
    pass.end();
    this.time += count * dt;
    return this.time;
  }

  /** Encode the sums over the grid; results land in `rows` (see readRows). */
  measure(encoder, timing) {
    const p = encoder.beginComputePass({ timestampWrites: timing });
    this._run(p, 'columns');
    this._run(p, 'rows');
    p.end();
  }

  /** Rescale to total probability 1 (after a collapse or an imaginary-time step). */
  normalise(encoder) {
    const p = encoder.beginComputePass();
    for (const name of ['columns', 'rows', 'sum', 'scale']) this._run(p, name);
    p.end();
  }

  destroy() {
    this.owned.forEach((b) => b.destroy());
    this.owned = [];
  }
}

/** Unpack a `rows` readback into totals and profiles along x. */
export function readRows(data, nx) {
  const out = {
    density: new Float64Array(nx), re: new Float64Array(nx), im: new Float64Array(nx),
    total: 0, peak: 0, inside: [0, 0, 0, 0], loss: [0, 0, 0, 0],
  };
  for (let x = 0; x < nx; x++) {
    const o = 12 * x;
    out.density[x] = data[o];
    out.re[x] = data[o + 1];
    out.im[x] = data[o + 2];
    out.total += data[o];
    out.peak = Math.max(out.peak, data[o + 3]);
    for (let k = 0; k < 4; k++) {
      out.inside[k] += data[o + 4 + k];
      out.loss[k] += data[o + 8 + k];
    }
  }
  return out;
}

