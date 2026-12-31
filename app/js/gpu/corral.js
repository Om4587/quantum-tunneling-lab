/** Computes the microscope image: electron density and relief over the whole surface. */
import { scatteringMatrix, launchedFrom, waveNumberAt, SURFACE } from '../physics/corral.js';

export const MOST_ATOMS = 160;

const SHARED = /* wgsl */`
struct Scene {
  view: f32, k: f32, count: f32, clock: f32,           // field of view (nm), wave number, atoms, phase
  tip: vec2f, waves: f32, relief: f32,                 // tip (nm), 1 = animated waves, wave relief
  bump: f32, spread: f32, grabbed: f32, glow: f32,     // atom height and width, index in hand, tip light
}
@group(0) @binding(0) var<uniform> scene: Scene;
@group(0) @binding(1) var<storage, read> atoms: array<vec2f>;
fn place(id: vec2u, size: vec2u) -> vec2f { return ((vec2f(id) + 0.5) / vec2f(size) - 0.5) * scene.view; }
`;

const BESSEL = /* wgsl */`
fn hankel(x: f32) -> vec2f {                 // J0 + i Y0
  if (x < 8.0) {
    let y = x * x;
    let j = (57568490574.0 + y * (-13362590354.0 + y * (651619640.7 + y * (-11214424.18 + y * (77392.33017 - y * 184.9052456)))))
      / (57568490411.0 + y * (1029532985.0 + y * (9494680.718 + y * (59272.64853 + y * (267.8532712 + y)))));
    let p = (-2957821389.0 + y * (7062834065.0 + y * (-512359803.6 + y * (10879881.29 + y * (-86327.92757 + y * 228.4622733)))))
      / (40076544269.0 + y * (745249964.8 + y * (7189466.438 + y * (47447.2647 + y * (226.1030244 + y)))));
    return vec2f(j, p + 0.636619772 * j * log(x));
  }
  let z = 8.0 / x; let y = z * z; let a = x - 0.785398164; let s = sqrt(0.636619772 / x);
  let p = 1.0 + y * (-0.1098628627e-2 + y * (0.2734510407e-4 - y * 0.2073370639e-5));
  let q = z * (-0.1562499995e-1 + y * (0.1430488765e-3 - y * 0.6911147651e-5));
  return s * vec2f(cos(a) * p - sin(a) * q, sin(a) * p + cos(a) * q);
}
fn cmul(a: vec2f, b: vec2f) -> vec2f { return vec2f(a.x*b.x - a.y*b.y, a.x*b.y + a.y*b.x); }
`;

export class Corral {
  static async create(gpu, size = 1024) {
    const c = new Corral();
    const d = gpu.device;
    Object.assign(c, { gpu, size, count: 0 });
    c.scene = gpu.uniform('corral', 48);
    c.atoms = gpu.storage('atoms', MOST_ATOMS * 8);
    c.matrix = gpu.storage('scattering', MOST_ATOMS * MOST_ATOMS * 8);
    c.density = gpu.storage('density', size * size * 4);
    c.image = d.createTexture({ label: 'microscope image', size: [size, size], format: 'rgba16float', usage: GPUTextureUsage.STORAGE_BINDING | GPUTextureUsage.TEXTURE_BINDING });
    c.view = c.image.createView();
    [c.solve, c.compose] = await Promise.all([
      gpu.compute('corral density', SHARED + BESSEL + /* wgsl */`
@group(0) @binding(2) var<storage, read> x: array<vec2f>;      // multiple-scattering matrix, or tip amplitudes
@group(0) @binding(3) var<storage, read_write> density: array<f32>;
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) g: vec3u) {
  let p = place(g.xy, vec2u(${size}u)); let n = u32(scene.count);
  var h: array<vec2f, ${MOST_ATOMS}>;
  for (var i = 0u; i < n; i++) { h[i] = hankel(max(scene.k * distance(p, atoms[i]), 0.35)); }
  if (scene.waves > 0.5) {                                      // wave travelling out from the tip
    var w = hankel(max(scene.k * distance(p, scene.tip), 0.9));
    for (var i = 0u; i < n; i++) { w += cmul(h[i], x[i]); }
    let c = vec2f(cos(scene.clock), sin(scene.clock));
    density[g.x + ${size}u * g.y] = 1.0 + 0.95 * dot(w, c);
    return;
  }
  var sum = 1.0;                                                // 1 + Re Σ h_i X_ij h_j
  for (var i = 0u; i < n; i++) {
    var y = 0.5 * cmul(x[i * n + i], h[i]);                     // X is symmetric: do half
    for (var j = i + 1u; j < n; j++) { y += cmul(x[i * n + j], h[j]); }
    let q = cmul(h[i], y); sum += 2.0 * q.x;
  }
  density[g.x + ${size}u * g.y] = max(sum, 0.02);
}`),
      gpu.compute('corral relief', SHARED + /* wgsl */`
@group(0) @binding(2) var<storage, read> density: array<f32>;
@group(0) @binding(3) var image: texture_storage_2d<rgba16float, write>;
const N = ${size}i;
fn at(p: vec2i) -> f32 { let q = clamp(p, vec2i(0), vec2i(N - 1)); return density[q.x + N * q.y]; }
fn relief(p: vec2i) -> f32 {        // height the tip would follow: log of the density
  let d = at(p);
  return select(log(d), (d - 1.0) * 0.8, scene.waves > 0.5) * scene.relief;
}
@compute @workgroup_size(8, 8) fn main(@builtin(global_invocation_id) g: vec3u) {
  let id = vec2i(g.xy); let p = place(g.xy, vec2u(${size}u));
  var bump = 0.0; var hold = 0.0;
  for (var i = 0u; i < u32(scene.count); i++) {
    let r = distance(p, atoms[i]) / scene.spread;
    let b = exp(-r * r); bump = max(bump, b);
    if (i32(i) == i32(scene.grabbed)) { hold = b; }
  }
  let here = relief(id) * (1.0 - bump) + scene.bump * bump;
  // Hollows gather shadow: compare with the surroundings at two distances.
  var around = 0.0;
  for (var a = 0; a < 8; a++) {
    let t = 0.785398 * f32(a); let o = vec2f(cos(t), sin(t));
    around += relief(id + vec2i(round(o * 5.0))) + relief(id + vec2i(round(o * 13.0)));
  }
  let shade = clamp((around / 16.0 - here) * 9.0, 0.0, 1.0);
  let tone = clamp(mix(0.40 + 0.34 * (at(id) - 1.0), 1.0, bump * 0.96), 0.0, 1.0);
  let near = distance(p, scene.tip) / 0.42;
  textureStore(image, id, vec4f(here, tone, shade, scene.glow * exp(-near * near) + 0.7 * hold));
}`),
    ]);
    c.solveGroup = gpu.bind(c.solve, 0, [c.scene, c.atoms, c.matrix, c.density]);
    c.composeGroup = gpu.bind(c.compose, 0, [c.scene, c.atoms, c.density, c.view]);
    return c;
  }

  /** New arrangement, energy or tip position: solve the scattering problem again. */
  update({ atoms, energy, dark, tip, waves }) {
    this.count = atoms.length;
    this.k = waveNumberAt(energy);
    this.gpu.write(this.atoms, new Float32Array(atoms.flat().concat([0, 0])));
    if (atoms.length) this.gpu.write(this.matrix, new Float32Array(waves ? launchedFrom(atoms, energy, dark, ...tip) : scatteringMatrix(atoms, this.k, dark)));
    this.stale = true;
  }

  /** Encode whatever has to be recomputed for this frame. */
  encode(encoder, { view, tip, waves, clock, relief, bump, grabbed, glow }) {
    this.gpu.write(this.scene, new Float32Array([view, this.k, this.count, clock, ...tip, waves ? 1 : 0, relief, bump, 0.30, grabbed, glow]));
    const p = encoder.beginComputePass(), groups = Math.ceil(this.size / 8);
    if (this.stale || waves) {
      p.setPipeline(this.solve);
      p.setBindGroup(0, this.solveGroup);
      p.dispatchWorkgroups(groups, groups);
      this.stale = false;
    }
    p.setPipeline(this.compose);
    p.setBindGroup(0, this.composeGroup);
    p.dispatchWorkgroups(groups, groups);
    p.end();
  }

  /** Density along a horizontal cut at height y (nm), as [[x, value]…]. */
  async cut(y, view) {
    const n = this.size, row = Math.min(n - 1, Math.max(0, Math.round((y / view + 0.5) * n - 0.5)));
    const d = await this.gpu.read(this.density, Float32Array, n * 4, row * n * 4);
    return Array.from(d, (v, i) => [((i + 0.5) / n - 0.5) * view, v]);
  }

  destroy() { [this.scene, this.atoms, this.matrix, this.density, this.image].forEach((r) => r.destroy()); }
}

export { SURFACE };
