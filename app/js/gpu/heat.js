/**
 * Transmission map: exact transmission for every pixel, energy across and one
 * property of the barrier upwards. Each pixel multiplies 256 transfer matrices.
 */
import { FULLSCREEN } from './stage.js';

const SLICES = 256;
export const ROWS = 192;

export class HeatMap {
  static async create(gpu, canvas) {
    const m = new HeatMap();
    m.gpu = gpu;
    m.canvas = canvas;
    m.context = canvas.getContext('webgpu');
    m.format = navigator.gpu.getPreferredCanvasFormat();
    m.context.configure({ device: gpu.device, format: m.format, alphaMode: 'opaque' });
    m.uniform = gpu.uniform('heat', 32);
    m.slices = gpu.storage('slices', ROWS * (SLICES + 4) * 4);
    const module = await gpu.module('heat', FULLSCREEN + /* wgsl */`
struct View { low: f32, high: f32, decades: f32, x: f32, y: f32, width: f32, height: f32, unused: f32 }
@group(0) @binding(0) var<uniform> view: View;
@group(0) @binding(1) var<storage, read> data: array<f32>;       // per row: dx, right-hand level, kin, -, V...
fn logT(row: u32, E: f32) -> f32 {
  let o = row * ${SLICES + 4}u; let dx = data[o]; let kin = data[o + 2u];
  let above = E - data[o + 1u];
  if (above <= 0.0) { return -99.0; }
  var a = 1.0; var b = 0.0; var c = 0.0; var d = 1.0; var grown = 0.0;
  for (var i = 0u; i < ${SLICES}u; i++) {
    let k2 = (E - data[o + 4u + i]) / kin; let z = k2 * dx * dx;
    var co: f32; var si: f32;
    if (abs(z) < 1e-3) { co = 1.0 - 0.5 * z; si = dx * (1.0 - z / 6.0); }
    else if (z > 0.0) { let k = sqrt(k2); co = cos(k * dx); si = sin(k * dx) / k; }
    else { let q = sqrt(-k2); co = cosh(q * dx); si = sinh(q * dx) / q; }
    let t = -k2 * si;
    let a2 = co * a + si * c; let b2 = co * b + si * d;
    c = t * a + co * c; d = t * b + co * d; a = a2; b = b2;
    if ((i & 15u) == 15u) {                                        // keep the numbers in range
      let s = max(max(abs(a), abs(b)), max(abs(c), abs(d))); a /= s; b /= s; c /= s; d /= s; grown += log(s);
    }
  }
  let k = sqrt(E / kin); let q = sqrt(above / kin);
  let x = k * q * b - c; let y = k * d + q * a;
  return (log(4.0 * k * q / (x * x + y * y)) - 2.0 * grown) / 2.302585;
}
fn paint(t: f32) -> vec3f {               // one hue from near black to white
  let a = vec3f(0.028, 0.036, 0.055); let b = vec3f(0.05, 0.20, 0.46); let c = vec3f(0.16, 0.56, 0.93); let d = vec3f(0.94, 0.98, 1.0);
  return select(select(mix(c, d, (t - 0.72) / 0.28), mix(b, c, (t - 0.36) / 0.36), t < 0.72), mix(a, b, t / 0.36), t < 0.36);
}
@fragment fn draw(s: Screen) -> @location(0) vec4f {
  let E = mix(view.low, view.high, s.uv.x);
  let r = clamp((1.0 - s.uv.y) * ${ROWS}.0 - 0.5, 0.0, ${ROWS - 1}.0); let i = u32(floor(r));
  let v = mix(logT(i, E), logT(min(i + 1u, ${ROWS - 1}u), E), fract(r));
  var c = paint(clamp(1.0 + v / view.decades, 0.0, 1.0));
  let line = min(abs(s.uv.x - view.x) * view.width, abs(1.0 - s.uv.y - view.y) * view.height);
  c = mix(c, vec3f(0.95, 0.72, 0.25), (1.0 - smoothstep(0.4, 1.3, line)) * 0.85);
  return vec4f(c, 1.0);
}`);
    m.pipeline = await gpu.device.createRenderPipelineAsync({ label: 'heat', layout: 'auto', vertex: { module, entryPoint: 'fullscreen' },
      fragment: { module, entryPoint: 'draw', targets: [{ format: m.format }] } });
    m.group = gpu.bind(m.pipeline, 0, [m.uniform, m.slices]);
    return m;
  }

  /** potentials: one sampled potential per row (bottom to top), with its kin. */
  load(potentials) {
    const d = new Float32Array(ROWS * (SLICES + 4));
    potentials.forEach(({ pot, kin }, r) => {
      const o = r * (SLICES + 4);
      d[o] = pot.dx;
      d[o + 1] = pot.right;
      d[o + 2] = kin;
      d.set(pot.v, o + 4);
    });
    this.gpu.write(this.slices, d);
  }

  draw({ low, high, decades, x, y }) {
    const c = this.canvas, r = c.getBoundingClientRect(), q = Math.min(window.devicePixelRatio || 1, 2), w = Math.max(8, Math.round(r.width * q)), h = Math.max(8, Math.round(r.height * q));
    if (c.width !== w || c.height !== h) { c.width = w; c.height = h; }
    this.gpu.write(this.uniform, new Float32Array([low, high, decades, x, y, w, h, 0]));
    const e = this.gpu.device.createCommandEncoder();
    const p = e.beginRenderPass({ colorAttachments: [{ view: this.context.getCurrentTexture().createView(), loadOp: 'clear', storeOp: 'store' }] });
    p.setPipeline(this.pipeline);
    p.setBindGroup(0, this.group);
    p.draw(3);
    p.end();
    this.gpu.submit(e);
  }
}

export { SLICES };
