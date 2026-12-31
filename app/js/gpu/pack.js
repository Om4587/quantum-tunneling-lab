/**
 * Turns the raw wave into a texture the renderers can sample smoothly:
 *   r  probability density relative to the reference
 *   g  cosine of the phase
 *   b  flow direction (-1..1), or sine of the phase when colouring by phase
 *   a  potential relative to its reference
 */
import { COMPLEX } from './fft.js';

export class Pack {
  static async create(gpu, solver) {
    const p = new Pack(gpu, solver);
    await p._build();
    return p;
  }

  constructor(gpu, solver) {
    this.gpu = gpu;
    this.solver = solver;
    const [nx, ny, nz] = solver.n, deep = ny > 1;
    this.deep = deep;
    this.texture = gpu.device.createTexture({
      label: 'field', dimension: deep ? '3d' : '2d', format: 'rgba16float',
      size: deep ? [nx, ny, nz] : [nx, nz],
      usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING,
    });
    this.view = this.texture.createView();
    this.uniform = gpu.uniform('pack', 32);
    if (deep) {
      this.blockSize = [Math.ceil(nx / 8), Math.ceil(ny / 8), Math.ceil(nz / 8)];
      this.blocks = gpu.device.createTexture({ label: 'blocks', dimension: '3d', format: 'rgba16float', size: this.blockSize,
        usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
      this.blockView = this.blocks.createView();
    }
  }

  async _build() {
    const { gpu, solver, deep } = this;
    const store = deep ? 'texture_storage_3d<rgba16float, write>' : 'texture_storage_2d<rgba16float, write>';
    this.pack = await gpu.compute('pack', `${solver.constants()}${COMPLEX}
struct Pack { gain: f32, potential: f32, mode: f32, kstep: f32, clampV: f32, a: f32, b: f32, c: f32 }
@group(0) @binding(0) var<uniform> pack: Pack;
@group(0) @binding(1) var<storage, read> psi: array<vec2f>;
@group(0) @binding(2) var<storage, read> pot: array<vec2f>;
@group(0) @binding(3) var field: ${store};
fn slope(i: u32, at: u32, n: u32, stride: u32) -> f32 {      // Im(ψ* dψ), central difference
  let a = psi[select(i, i - stride, at > 0u)]; let b = psi[select(i, i + stride, at + 1u < n)];
  return cmulc(b - a, psi[i]).y;
}
@compute @workgroup_size(${deep ? '4, 4, 4' : '8, 8'}) fn main(@builtin(global_invocation_id) id: vec3u) {
  let g = ${deep ? 'id' : 'vec3u(id.x, 0u, id.y)'};
  if (g.x >= NX || g.y >= NY || g.z >= NZ) { return; }
  let i = cellAt(g.x, g.y, g.z);
  let z = psi[i];
  let rho = dot(z, z);
  // Direction in the complex plane, scaled first: squaring a tiny ψ underflows to zero.
  let u = z / max(max(abs(z.x), abs(z.y)), 1e-37);
  let phase = u / max(length(u), 1e-6);
  var extra = phase.y;
  if (pack.mode < 0.5) {
    extra = slope(i, g.x, NX, 1u) / (2.0 * rho * pack.kstep + 1e-30);
  } else if (pack.mode < 1.5) {                              // outward flow, for central problems
    let r = position(g); let q = r / (length(r) + 1e-6);
    let j = q.x * slope(i, g.x, NX, 1u) + q.z * slope(i, g.z, NZ, NX * NY)${deep ? ' + q.y * slope(i, g.y, NY, NX)' : ''};
    extra = j / (2.0 * rho * pack.kstep + 1e-30);
  }
  let v = clamp(pot[i].x * pack.potential, -pack.clampV, pack.clampV);
  textureStore(field, ${deep ? 'g' : 'g.xz'}, vec4f(min(rho * pack.gain, 60000.0), clamp(phase.x, -1.0, 1.0), clamp(extra, -1.0, 1.0), v));
}`);
    this.packGroup = gpu.bind(this.pack, 0, [this.uniform, solver.psi, solver.pot, this.view]);
    if (deep) {
      this.summary = await gpu.compute('blocks', /* wgsl */`
@group(0) @binding(0) var field: texture_3d<f32>;
@group(0) @binding(1) var blocks: texture_storage_3d<rgba16float, write>;
// Largest density and potential range in each block of 8x8x8 cells plus a one-cell rim.
@compute @workgroup_size(4, 4, 4) fn main(@builtin(global_invocation_id) g: vec3u) {
  let n = vec3i(textureDimensions(field));
  let corner = vec3i(g) * 8 - 1;
  if (any(vec3i(g) * 8 >= n)) { return; }
  var top = 0.0; var low = 1e9; var high = -1e9;
  for (var z = 0; z < 10; z++) { for (var y = 0; y < 10; y++) { for (var x = 0; x < 10; x++) {
    let s = textureLoad(field, clamp(corner + vec3i(x, y, z), vec3i(0), n - 1), 0);
    top = max(top, s.x); low = min(low, s.w); high = max(high, s.w);
  } } }
  textureStore(blocks, g, vec4f(top, low, high, 0.0));
}`);
      this.summaryGroup = gpu.bind(this.summary, 0, [this.view, this.blockView]);
    }
  }

  /** gain: 1 / reference density; potential: 1 / reference energy; kstep: sin(k0 dx). */
  encode(encoder, { gain, potential, mode, kstep, clampV = 100 }, timing) {
    this.gpu.write(this.uniform, new Float32Array([gain, potential, mode, kstep, clampV, 0, 0, 0]));
    const [nx, ny, nz] = this.solver.n;
    const p = encoder.beginComputePass({ timestampWrites: timing });
    p.setPipeline(this.pack);
    p.setBindGroup(0, this.packGroup);
    if (this.deep) p.dispatchWorkgroups(nx / 4, ny / 4, nz / 4);
    else p.dispatchWorkgroups(Math.ceil(nx / 8), Math.ceil(nz / 8));
    if (this.deep) {
      p.setPipeline(this.summary);
      p.setBindGroup(0, this.summaryGroup);
      p.dispatchWorkgroups(...this.blockSize.map((b) => Math.ceil(b / 4)));
    }
    p.end();
  }

  destroy() {
    this.texture.destroy();
    this.blocks?.destroy();
    this.uniform.destroy();
  }
}
