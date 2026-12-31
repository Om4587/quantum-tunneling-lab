/**
 * Two research views of the same wave, each drawn into its own small canvas:
 * phase space (Wigner function) and momentum space (two-dimensional spectrum).
 */
import { FULLSCREEN } from './stage.js';
import { COMPLEX, frequencyOrder, lineTable, linePass, signedBin } from './fft.js';

function surface(gpu, canvas) {
  const context = canvas.getContext('webgpu'), format = navigator.gpu.getPreferredCanvasFormat();
  context.configure({ device: gpu.device, format, alphaMode: 'opaque' });
  return { context, format };
}

const PAINT = /* wgsl */`
fn toDisplay(c: vec3f) -> vec3f { return pow(clamp(c, vec3f(0.0), vec3f(1.0)), vec3f(1.0 / 2.2)); }
`;

/**
 * Wigner function of the forward-moving wave:
 *   W(x, p) = 1/π ∫ ψ*(x+s) ψ(x-s) exp(2ips) ds
 * Blue where it is positive, red where it is negative, which no classical particle allows.
 */
export class PhaseSpace {
  static async create(gpu, canvas, solver) {
    const w = new PhaseSpace();
    Object.assign(w, { gpu, canvas, solver }, surface(gpu, canvas));
    w.uniform = gpu.uniform('wigner', 32);
    const module = await gpu.module('wigner', FULLSCREEN + COMPLEX + PAINT + solver.constants() + /* wgsl */`
struct View { x0: f32, x1: f32, p: f32, gain: f32, stride: f32, wall: f32, energy: f32, unused: f32 }
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> rows: array<vec4f>;
fn wave(i: i32) -> vec2f { return select(vec2f(0.0), rows[3 * i].yz, i >= 0 && i < i32(NX)); }
@fragment fn draw(s: Screen) -> @location(0) vec4f {
  let x = mix(view.x0, view.x1, s.uv.x); let p = (1.0 - 2.0 * s.uv.y) * view.p;
  let q = (x - ORIGIN.x) / H.x; let i = i32(floor(q)); let f = q - floor(q);
  let ds = view.stride * H.x;
  let turn = vec2f(cos(2.0 * p * ds), sin(2.0 * p * ds));
  var phase = vec2f(1.0, 0.0);
  let mid = mix(wave(i), wave(i + 1), f);
  var sum = 0.5 * dot(mid, mid);
  let step = i32(view.stride);
  for (var j = 1; j < 200; j++) {             // ψ*(x+s)ψ(x-s) is Hermitian in s: twice the real part
    phase = cmul(phase, turn);
    let a = mix(wave(i + j * step), wave(i + j * step + 1), f);
    let b = mix(wave(i - j * step), wave(i - j * step + 1), f);
    let taper = 0.5 + 0.5 * cos(3.14159265 * f32(j) / 200.0);
    sum += taper * dot(cmulc(b, a), vec2f(phase.x, -phase.y));
  }
  let w = 2.0 * sum * ds * view.gain;
  let m = pow(abs(w), 0.62);
  var c = select(mix(vec3f(0.0022, 0.0028, 0.0048), vec3f(0.80, 0.10, 0.20), m), mix(vec3f(0.0022, 0.0028, 0.0048), vec3f(0.05, 0.42, 0.95), min(m, 1.0)), w > 0.0);
  c = mix(c, vec3f(0.92, 0.97, 1.0), smoothstep(0.75, 1.5, m) * 0.85);
  c += vec3f(0.035) * (1.0 - smoothstep(0.0, 1.5, abs(s.uv.y - 0.5) / max(fwidth(s.uv.y), 1e-6)));      // p = 0
  c += vec3f(0.16, 0.18, 0.30) * (1.0 - smoothstep(view.wall, view.wall + (view.x1 - view.x0) * 0.003, abs(x))) * 0.55;
  return vec4f(toDisplay(c), 1.0);
}`);
    w.pipeline = await gpu.device.createRenderPipelineAsync({ label: 'wigner', layout: 'auto', vertex: { module, entryPoint: 'fullscreen' },
      fragment: { module, entryPoint: 'draw', targets: [{ format: w.format }] } });
    w.group = gpu.bind(w.pipeline, 0, [w.uniform, solver.rows]);
    return w;
  }

  draw({ x0, x1, p, gain, wall }) {
    const stride = Math.max(1, Math.round((x1 - x0) / 3.2 / 200 / this.solver.h[0]));
    this.gpu.write(this.uniform, new Float32Array([x0, x1, p, gain, stride, wall, 0, 0]));
    const e = this.gpu.device.createCommandEncoder();
    const pass = e.beginRenderPass({ colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.group);
    pass.draw(3);
    pass.end();
    this.gpu.submit(e);
  }

  destroy() { this.uniform.destroy(); this.context.unconfigure(); }
}

/** Momentum distribution of a two-dimensional wave, optionally leaving out the region near the origin. */
export class MomentumMap {
  static async create(gpu, canvas, solver) {
    const m = new MomentumMap();
    Object.assign(m, { gpu, canvas, solver }, surface(gpu, canvas));
    const [nx, , nz] = solver.n, code = solver.constants() + COMPLEX;
    m.copy = gpu.storage('momentum', solver.cells * 8);
    m.uniform = gpu.uniform('momentum', 32);
    m.mask = await gpu.compute('momentum copy', `${code}
@group(0) @binding(0) var<uniform> hole: vec4f;       // radius to leave out, softness
@group(0) @binding(1) var<storage, read> psi: array<vec2f>;
@group(0) @binding(2) var<storage, read_write> copy: array<vec2f>;
@compute @workgroup_size(64) fn main(@builtin(global_invocation_id) g: vec3u) {
  let i = cellAt(g.x, 0u, g.z); let r = length(position(g));
  copy[i] = psi[i] * select(1.0, smoothstep(hole.x, hole.x + hole.y, r), hole.x > 0.0);
}`);
    m.maskGroup = gpu.bind(m.mask, 0, [m.uniform, solver.psi, m.copy]);
    m.lines = [];
    for (const { axis, plan } of solver.lines) {
      const table = gpu.storage('momentum lut', plan.n * 16, lineTable(plan, 1, 0));
      const place = axis === 0 ? 'let base = NX * (wg.x * LINES + line); const stride = 1u;' : 'let base = wg.x * LINES + line; const stride = NX;';
      const pipeline = await gpu.compute(`momentum ${axis}`, `${code}
const N = ${plan.n}u; const LINES = ${plan.lines}u; const PER_LINE = ${plan.perLine}u;
@group(0) @binding(0) var<storage, read_write> psi: array<vec2f>;
@group(0) @binding(1) var<storage, read> lut: array<vec2f>;
var<workgroup> s: array<vec2f, ${plan.n * plan.lines}>;
@compute @workgroup_size(${plan.perLine * plan.lines}) fn main(@builtin(workgroup_id) wg: vec3u, @builtin(local_invocation_index) lid: u32) {
  let q = lid % PER_LINE; let line = lid / PER_LINE; let row = line * N;
  ${place}
${linePass(plan, { load: (p) => `psi[base + ${p} * stride]`, store: (p, z) => `psi[base + ${p} * stride] = ${z};`, middle: (z) => z, forwardOnly: true })}
}`);
      m.lines.push({ pipeline, table, group: gpu.bind(pipeline, 0, [m.copy, table]), count: (axis === 0 ? nz : nx) / plan.lines, plan, axis });
    }
    // Where each frequency ended up.
    const inverse = (plan) => { const o = frequencyOrder(plan), inv = new Uint32Array(plan.n); o.forEach((f, p) => { inv[f] = p; }); return inv; };
    const [ox, oz] = m.lines.map((l) => inverse(l.plan));
    m.order = [ox, oz];
    m.orderBuffer = gpu.storage('momentum order', (nx + nz) * 4, new Uint32Array([...ox, ...oz]));
    const module = await gpu.module('momentum draw', FULLSCREEN + PAINT + code + /* wgsl */`
struct View { hole: vec4f, span: f32, gain: f32, ringA: f32, ringB: f32 }
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> copy: array<vec2f>;
@group(0) @binding(2) var<storage, read> order: array<u32>;
fn cell(a: i32, b: i32) -> f32 {
  if (abs(a) >= i32(NX) / 2 || abs(b) >= i32(NZ) / 2) { return 0.0; }
  let z = copy[order[(a + i32(NX)) % i32(NX)] + NX * order[i32(NX) + (b + i32(NZ)) % i32(NZ)]];
  return dot(z, z);
}
fn power(k: vec2f) -> f32 {              // smooth between the discrete wave numbers
  let q = k * vec2f(f32(NX) * H.x, f32(NZ) * H.z) / 6.2831853;
  let i = vec2i(floor(q)); let f = smoothstep(vec2f(0.0), vec2f(1.0), fract(q));
  return mix(mix(cell(i.x, i.y), cell(i.x + 1, i.y), f.x), mix(cell(i.x, i.y + 1), cell(i.x + 1, i.y + 1), f.x), f.y);
}
@fragment fn draw(s: Screen) -> @location(0) vec4f {
  let size = vec2f(1.0 / fwidth(s.uv.x), 1.0 / fwidth(s.uv.y));
  let q = (s.uv * 2.0 - 1.0) * vec2f(size.x / min(size.x, size.y), size.y / min(size.x, size.y));
  let k = q * view.span; let e = view.span * 0.7 / min(size.x, size.y);
  let v = 0.25 * (power(k + vec2f(e, e)) + power(k + vec2f(-e, e)) + power(k + vec2f(e, -e)) + power(k + vec2f(-e, -e))) * view.gain;
  let t = clamp(log2(1.0 + v * 60.0) / log2(61.0), 0.0, 1.0);
  var c = mix(vec3f(0.0022, 0.0028, 0.0048), vec3f(0.04, 0.28, 0.85), smoothstep(0.0, 0.45, t));
  c = mix(c, vec3f(0.95, 0.98, 1.0), smoothstep(0.45, 1.0, t));
  let r = length(k); let w = 1.2 * view.span / min(size.x, size.y);
  c += vec3f(0.020, 0.024, 0.034) * (1.0 - smoothstep(0.0, w, min(abs(k.x), abs(k.y))));
  c += vec3f(0.55, 0.40, 0.10) * (1.0 - smoothstep(0.0, 1.6 * w, abs(r - view.ringA))) * step(0.01, view.ringA) * step(0.5, fract(atan2(k.y, k.x) * 9.0));
  return vec4f(toDisplay(c), 1.0);
}`);
    m.pipeline = await gpu.device.createRenderPipelineAsync({ label: 'momentum', layout: 'auto', vertex: { module, entryPoint: 'fullscreen' },
      fragment: { module, entryPoint: 'draw', targets: [{ format: m.format }] } });
    m.group = gpu.bind(m.pipeline, 0, [m.uniform, m.copy, m.orderBuffer]);
    return m;
  }

  /** span: largest wave number shown; ring: wave number to mark; hole: radius left out. */
  draw({ span, gain, ring = 0, hole = 0 }) {
    this.gpu.write(this.uniform, new Float32Array([hole, hole * 0.6, 0, 0, span, gain, ring, 0]));
    const e = this.gpu.device.createCommandEncoder(), p = e.beginComputePass();
    p.setPipeline(this.mask);
    p.setBindGroup(0, this.maskGroup);
    p.dispatchWorkgroups(Math.ceil(this.solver.n[0] / 64), 1, this.solver.n[2]);
    for (const l of this.lines) {
      p.setPipeline(l.pipeline);
      p.setBindGroup(0, l.group);
      p.dispatchWorkgroups(l.count);
    }
    p.end();
    const pass = e.beginRenderPass({ colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
    pass.setPipeline(this.pipeline);
    pass.setBindGroup(0, this.group);
    pass.draw(3);
    pass.end();
    this.gpu.submit(e);
  }

  /**
   * Direction in which the freed electrons fly: probability in each of 360 one-degree
   * sectors, for wave numbers between kmin and kmax. Angle 0 is +x, 90 is +z.
   */
  async directions(kmin, kmax) {
    const [nx, , nz] = this.solver.n, [hx, , hz] = this.solver.h, data = await this.gpu.read(this.copy), bins = new Float64Array(360);
    const [ox, oz] = this.order;
    for (let b = 0; b < nz; b++) {
      const kz = 2 * Math.PI * signedBin(b, nz) / (nz * hz);
      if (Math.abs(kz) > kmax) continue;
      for (let a = 0; a < nx; a++) {
        const kx = 2 * Math.PI * signedBin(a, nx) / (nx * hx), k = Math.hypot(kx, kz);
        if (k < kmin || k > kmax) continue;
        const o = 2 * (ox[a] + nx * oz[b]);
        bins[Math.floor(((Math.atan2(kz, kx) * 180 / Math.PI) + 360) % 360)] += data[o] ** 2 + data[o + 1] ** 2;
      }
    }
    return bins;
  }

  destroy() {
    [this.copy, this.uniform, this.orderBuffer, ...this.lines.map((l) => l.table)].forEach((b) => b.destroy());
    this.context.unconfigure();
  }
}
