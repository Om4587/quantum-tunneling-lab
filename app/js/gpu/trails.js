/**
 * Quantum trajectories (de Broglie-Bohm). Thousands of points are scattered according
 * to |ψ|² and then carried along by the probability current, v = (hbar/m) Im(∇ψ/ψ).
 * They stay distributed as |ψ|² for ever, so counting the ones that get through is
 * another way of measuring transmission.
 */
import { FRAME, HDR } from './stage.js';
import { COMMON } from './surface.js';
import { COMPLEX } from './fft.js';

const RANDOM = /* wgsl */`
fn pcg(v: u32) -> u32 { let s = v * 747796405u + 2891336453u; let w = ((s >> ((s >> 28u) + 4u)) ^ s) * 277803737u; return (w >> 22u) ^ w; }
struct Dice { state: u32 }
fn roll(d: ptr<function, Dice>) -> f32 { (*d).state = pcg((*d).state); return f32((*d).state) * 2.3283064e-10; }
`;

export class Trails {
  static async create(gpu, stage, solver, options) {
    const t = new Trails(gpu, stage, solver, options);
    await t._build();
    return t;
  }

  /** surface: field texture view when the paths should ride on the two-dimensional sheet. */
  constructor(gpu, stage, solver, { count = 6000, length = 36, samples = 1, surface = null } = {}) {
    Object.assign(this, { gpu, stage, solver, count, length, samples, surface });
    this.state = gpu.storage('paths', count * 32);
    this.path = gpu.storage('path history', count * length * 16);
    this.uniform = gpu.uniform('paths', 64);
    this.tally = gpu.storage('path tally', 32);
    this.head = 0;
    this.seed = 1;
    this.shown = 1;           // fraction drawn
  }

  async _build() {
    const { gpu, solver, stage } = this;
    const flat = solver.n[1] === 1;
    const shared = `${solver.constants()}${COMPLEX}${RANDOM}
const COUNT = ${this.count}u; const LENGTH = ${this.length}u;
struct Move { dt: f32, speed: f32, head: u32, seed: u32, wall: f32, edge: f32, spawn: f32, world: f32, beam: vec4f, more: vec4f }
struct Path { at: vec4f, v: vec4f }     // at.w: 1 alive, 0 gone; v.w: 1 once past the barrier
@group(0) @binding(0) var<uniform> go: Move;
@group(0) @binding(1) var<storage, read> psi: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> paths: array<Path>;
@group(0) @binding(3) var<storage, read_write> trail: array<vec4f>;
@group(0) @binding(4) var<storage, read_write> tally: array<atomic<u32>>;

fn waveAt(q: vec3f) -> vec2f {          // q in cells
  let top = vec3f(f32(NX) - 1.001, ${flat ? '0.0' : 'f32(NY) - 1.001'}, f32(NZ) - 1.001);
  let c = clamp(q, vec3f(0.0), top); let i = vec3u(c); let f = c - vec3f(i);
  let dz = NX * NY; let o = cellAt(i.x, i.y, i.z);
  let a = mix(mix(psi[o], psi[o + 1u], f.x), mix(psi[o + dz], psi[o + dz + 1u], f.x), f.z);
  ${flat ? 'return a;' : `let p = o + NX;
  return mix(a, mix(mix(psi[p], psi[p + 1u], f.x), mix(psi[p + dz], psi[p + dz + 1u], f.x), f.z), f.y);`}
}
// Phase advance between two points either side: exact for plane waves at any wavelength.
fn along(q: vec3f, e: vec3f) -> f32 {
  let z = cmulc(waveAt(q + e), waveAt(q - e));
  return select(0.0, atan2(z.y, z.x), dot(z, z) > 0.0) * 0.5;
}
fn velocity(r: vec3f) -> vec3f {
  let q = (r - ORIGIN) / H;
  return vec3f(along(q, vec3f(1.0, 0.0, 0.0)), ${flat ? '0.0' : 'along(q, vec3f(0.0, 1.0, 0.0))'}, along(q, vec3f(0.0, 0.0, 1.0))) / H * (2.0 * KIN / HBAR);
}
`;
    this.scatter = await gpu.compute('scatter paths', `${shared}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= COUNT) { return; }
  var dice = Dice(pcg(g.x * 7919u + go.seed));
  let size = vec3f(f32(NX), f32(NY), f32(NZ));
  var r = vec3f(0.0); var alive = 0.0;
  for (var k = 0; k < 4000; k++) {                 // rejection sampling of |ψ|²
    let u = vec3f(roll(&dice), roll(&dice), roll(&dice)) * size;
    let c = min(vec3u(u), vec3u(NX, NY, NZ) - 1u);
    let z = psi[cellAt(c.x, c.y, c.z)];
    if (dot(z, z) > roll(&dice) * go.beam.w) { r = ORIGIN + (u - 0.5) * H${flat ? ' * vec3f(1.0, 0.0, 1.0)' : ''}; alive = 1.0; break; }
  }
  if (go.spawn > 0.0) { alive = 0.0; }
  paths[g.x] = Path(vec4f(r, alive), vec4f(velocity(r), select(0.0, 1.0, r.x > go.wall)));
  for (var k = 0u; k < LENGTH; k++) { trail[g.x * LENGTH + k] = vec4f(r * go.world, 0.0); }
}`);
    this.step = await gpu.compute('move paths', `${shared}
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  if (g.x >= COUNT) { return; }
  var p = paths[g.x];
  var dice = Dice(pcg(g.x * 104729u + go.seed));
  if (p.at.w < 0.5 && roll(&dice) < go.spawn) {     // steady beam: new arrivals enter on the left
    let a = 6.2831853 * roll(&dice); let s = go.beam.y * sqrt(-2.0 * log(max(roll(&dice), 1e-7)));
    let r = vec3f(go.beam.x, ${flat ? '0.0' : 's * sin(a)'}, s * cos(a) + go.beam.z);
    p = Path(vec4f(r, 1.0), vec4f(velocity(r), 0.0));
    for (var k = 0u; k < LENGTH; k++) { trail[g.x * LENGTH + k] = vec4f(r * go.world, 0.0); }
  }
  var glow = 0.0;
  if (p.at.w > 0.5) {
    let first = p.v.xyz;                              // Heun's method: average of both ends of the step
    let guess = p.at.xyz + go.dt * first;
    var r = p.at.xyz + 0.5 * go.dt * (first + velocity(guess));
    let lim = go.speed * abs(go.dt) * 8.0;        // near a node the velocity is unbounded
    r = p.at.xyz + clamp(r - p.at.xyz, vec3f(-lim), vec3f(lim));
    let v = velocity(r);
    let passed = select(0.0, 1.0, r.x > go.wall);
    p = Path(vec4f(r, 1.0), vec4f(v, passed));
    atomicAdd(&tally[select(0u, 1u, passed > 0.5)], 1u);
    let far = abs(r) / (abs(ORIGIN) + 1e-6);
    if (max(far.x, max(${flat ? '0.0' : 'far.y'}, far.z)) > go.edge) {
      p.at.w = 0.0;
      atomicAdd(&tally[select(2u, 3u, passed > 0.5)], 1u);
    }
    glow = 1.0 + passed + select(0.0, 2.0, v.x < 0.0 && passed < 0.5);   // 1 forward, 2 through, 3 backward
  }
  paths[g.x] = p;
  trail[g.x * LENGTH + go.head] = vec4f(p.at.xyz * go.world, glow);
}`);
    this.clear = await gpu.compute('clear tally', `
@group(0) @binding(0) var<storage, read_write> tally: array<atomic<u32>>;
@compute @workgroup_size(1) fn main() { atomicStore(&tally[0], 0u); atomicStore(&tally[1], 0u); }`);
    this.groups = {
      scatter: gpu.device.createBindGroup({ layout: this.scatter.getBindGroupLayout(0), entries: [0, 1, 2, 3].map((binding) => ({
        binding, resource: { buffer: [this.uniform, solver.psi, this.state, this.path][binding] } })) }),
      step: gpu.bind(this.step, 0, [this.uniform, solver.psi, this.state, this.path, this.tally]),
      clear: gpu.bind(this.clear, 0, [this.tally]),
    };

    const module = await gpu.module('draw paths', FRAME + (this.surface ? COMMON : '') + /* wgsl */`
const LENGTH = ${this.length}u;
@group(0) @binding(3) var<storage, read> trail: array<vec4f>;
@group(0) @binding(4) var<uniform> ink: vec4f;        // head, strength, width, lift
fn lifted(p: vec3f) -> vec4f {
  ${this.surface ? 'let y = heightOf(fieldAt(p.xz / frame.box.xz * 0.5 + 0.5)) + ink.w;' : 'let y = p.y;'}
  return frame.viewProj * vec4f(p.x, y, p.z, 1.0);
}
struct Streak { @builtin(position) at: vec4f, @location(0) colour: vec3f, @location(1) side: f32, @location(2) half: f32 }
@vertex fn vertex(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> Streak {
  let none = Streak(vec4f(2.0, 2.0, 2.0, 1.0), vec3f(0.0), 0.0, 1.0);
  let path = i / (LENGTH - 1u); let age = i % (LENGTH - 1u);
  let head = u32(ink.x);
  let a = trail[path * LENGTH + (head + LENGTH - age) % LENGTH];
  let b = trail[path * LENGTH + (head + LENGTH - age - 1u) % LENGTH];
  if (a.w < 0.5 || b.w < 0.5) { return none; }
  let p = lifted(a.xyz); let q = lifted(b.xyz);
  if (p.w < 0.03 || q.w < 0.03) { return none; }
  let end = f32(v & 1u); let side = f32((v >> 1u) & 1u) * 2.0 - 1.0;
  var d = (q.xy / q.w - p.xy / p.w) * frame.size.xy * 0.5;
  let len = length(d); d = select(vec2f(1.0, 0.0), d / len, len > 1e-4);
  let old = (f32(age) + end) / f32(LENGTH - 1u);
  let half = 0.5 * ink.z * mix(1.0, 0.35, old) + 0.9;
  let shift = (vec2f(-d.y, d.x) * side + d * (end * 2.0 - 1.0) * 0.4) * half * 2.0 * frame.size.zw;
  let c = mix(p, q, end);
  let colour = select(select(vec3f(0.42, 0.78, 1.0), vec3f(1.0, 0.72, 0.26), a.w > 1.5), vec3f(1.0, 0.36, 0.44), a.w > 2.5);
  let fade = (1.0 - old) * (1.0 - old) + select(0.0, 1.6, age == 0u) * (1.0 - end);
  return Streak(vec4f(c.xy + shift * c.w, c.zw), colour * fade * ink.y, side * half, 0.5 * ink.z * mix(1.0, 0.35, old));
}
@fragment fn fragment(o: Streak) -> @location(0) vec4f {
  return vec4f(o.colour * (1.0 - smoothstep(o.half - 0.4, o.half + 0.8, abs(o.side))), 0.0);
}`);
    const plus = { srcFactor: 'one', dstFactor: 'one' };
    this.draw_ = await gpu.device.createRenderPipelineAsync({
      label: 'draw paths', layout: 'auto', vertex: { module, entryPoint: 'vertex' }, primitive: { topology: 'triangle-strip' },
      fragment: { module, entryPoint: 'fragment', targets: [{ format: HDR, blend: { color: plus, alpha: plus } }] },
      multisample: { count: this.samples },
      ...(this.samples > 1 ? { depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less-equal' } } : {}),
    });
    this.ink = gpu.uniform('ink', 16);
    this.drawGroup = gpu.bind(this.draw_, 0, [stage.frame, this.surface, this.surface && stage.smooth, this.path, this.ink]);
  }

  /** wall: x beyond which a path counts as through; edge: fraction of the box still alive. */
  _uniform(dt, { wall = 0, edge = 0.97, speed = 1, world = 1, peak = 1, beam = null } = {}) {
    const f = new Float32Array(16), u = new Uint32Array(f.buffer);
    f.set([dt, speed], 0);
    u[2] = this.head;
    u[3] = this.seed = (this.seed * 1664525 + 1013904223) >>> 0;
    f.set([wall, edge, beam ? beam.rate : 0, world], 4);
    f.set(beam ? [beam.x, beam.sigma, beam.z ?? 0, peak] : [0, 0, 0, peak], 8);
    this.gpu.write(this.uniform, f);
  }

  /** Scatter the points over the current wave; `peak` is its largest |ψ|² per cell. */
  reset(options) {
    this.head = 0;
    this._uniform(0, options);
    const e = this.gpu.device.createCommandEncoder();
    e.clearBuffer(this.tally);
    const p = e.beginComputePass();
    p.setPipeline(this.scatter);
    p.setBindGroup(0, this.groups.scatter);
    p.dispatchWorkgroups(Math.ceil(this.count / 64));
    p.end();
    this.gpu.submit(e);
  }

  /** Move every point by dt using the wave now in the solver. */
  advance(encoder, dt, options) {
    this.head = (this.head + 1) % this.length;
    this._uniform(dt, options);
    const p = encoder.beginComputePass();
    p.setPipeline(this.clear);
    p.setBindGroup(0, this.groups.clear);
    p.dispatchWorkgroups(1);
    p.setPipeline(this.step);
    p.setBindGroup(0, this.groups.step);
    p.dispatchWorkgroups(Math.ceil(this.count / 64));
    p.end();
  }

  draw(pass, { strength = 1, width = 1.1, lift = 0 } = {}) {
    this.gpu.write(this.ink, new Float32Array([this.head, strength, width, lift]));
    pass.setPipeline(this.draw_);
    pass.setBindGroup(0, this.drawGroup);
    pass.draw(4, Math.round(this.count * this.shown) * (this.length - 1));
  }

  destroy() {
    [this.state, this.path, this.uniform, this.tally, this.ink].forEach((b) => b?.destroy());
  }
}
