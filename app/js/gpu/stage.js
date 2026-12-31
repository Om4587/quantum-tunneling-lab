/**
 * The photographic side of the picture: a high-dynamic-range image, lens bloom,
 * filmic tone curve, vignette and dithering. Views draw into `stage.hdr`.
 */

/** Uniforms every view shares, and the helpers that use them. */
export const FRAME = /* wgsl */`
struct Frame {
  viewProj: mat4x4f,
  eye: vec4f,       // w: seconds since start
  right: vec4f,     // camera axes, scaled so that ray = right*x + up*y - back; w: frame number
  up: vec4f,
  back: vec4f,
  size: vec4f,      // target width, height, 1/width, 1/height
  box: vec4f,       // half size of the simulated box in world units, w: world length of one cell
  look: vec4f,      // brightness, faintest visible density, wave-crest contrast, opacity
  mode: vec4f,      // colour mode, reference momentum per cell, surface height, energy level
  scale: vec4f,     // potential iso-level, solid side (+1 high, -1 low), world units per length unit, energy to height
  cut: vec4f,       // visible part of the box along z: from, to; floor glow, detector brightness
  extra: vec4f,     // detector x, grid spacing, wave height mode, surface material
}
@group(0) @binding(0) var<uniform> frame: Frame;

fn rayThrough(uv: vec2f) -> vec3f {
  let p = vec2f(uv.x * 2.0 - 1.0, 1.0 - uv.y * 2.0);
  return normalize(frame.right.xyz * p.x + frame.up.xyz * p.y - frame.back.xyz);
}
// Low-discrepancy noise that averages out over a few frames.
fn ditherNoise(pixel: vec2f, n: f32) -> f32 {
  return fract(52.9829189 * fract(dot(pixel + 5.588238 * n, vec2f(0.06711056, 0.00583715))));
}
// A photographer's studio: dark room, one long overhead softbox, one cool strip, faint horizon.
fn studio(d: vec3f) -> vec3f {
  let overhead = smoothstep(0.55, 0.95, d.y) * (1.0 - smoothstep(0.30, 0.75, abs(d.x + 0.15)));
  let strip = smoothstep(0.86, 0.97, dot(d, normalize(vec3f(0.75, 0.35, 0.55))));
  let back = smoothstep(0.80, 0.98, dot(d, normalize(vec3f(-0.8, 0.25, -0.5))));
  let horizon = exp(-18.0 * d.y * d.y) * 0.05;
  return vec3f(0.90, 0.95, 1.0) * (1.5 * overhead + horizon) + vec3f(0.35, 0.62, 1.0) * 1.1 * strip
    + vec3f(1.0, 0.62, 0.35) * 0.45 * back + vec3f(0.010, 0.013, 0.020) * (1.0 + 1.5 * max(d.y, 0.0));
}
// Density to visible strength: linear for bright parts, logarithmic for faint ones.
fn reveal(rho: f32) -> f32 {
  let floorLevel = frame.look.y;
  return min(log2(1.0 + rho / floorLevel) / log2(1.0 + 1.0 / floorLevel), 1.15);
}
fn hue(turn: f32) -> vec3f {      // smooth colour wheel, even in brightness
  let a = 6.2831853 * turn;
  return max(vec3f(0.52) + 0.50 * vec3f(cos(a), cos(a - 2.25), cos(a + 2.05)), vec3f(0.0));
}
fn heat(x: f32) -> vec3f {        // dark violet, magenta, orange, pale yellow
  let t = clamp(x, 0.0, 1.0);
  return mix(mix(vec3f(0.16, 0.05, 0.55), vec3f(0.95, 0.12, 0.42), smoothstep(0.0, 0.45, t)),
             mix(vec3f(1.0, 0.45, 0.10), vec3f(1.0, 0.92, 0.62), smoothstep(0.55, 1.0, t)), smoothstep(0.35, 0.65, t));
}
const FORWARD = vec3f(0.05, 0.50, 1.00);
const STANDING = vec3f(0.55, 0.42, 1.00);
const BACKWARD = vec3f(1.00, 0.16, 0.24);
// Colour of the wave. extra is the flow direction (-1..1) or sin(phase), see pack().
fn waveColour(strength: f32, cosPhase: f32, extra: f32) -> vec3f {
  if (frame.mode.x < 0.5) {
    return select(mix(STANDING, BACKWARD, smoothstep(0.0, 0.7, -extra)),
                  mix(STANDING, FORWARD, smoothstep(0.0, 0.7, extra)), extra > 0.0);
  }
  if (frame.mode.x < 1.5) { return hue(atan2(extra, cosPhase) / 6.2831853); }
  return heat(strength);
}
`;

export const FULLSCREEN = /* wgsl */`
struct Screen { @builtin(position) at: vec4f, @location(0) uv: vec2f }
@vertex fn fullscreen(@builtin(vertex_index) i: u32) -> Screen {
  let p = vec2f(f32((i << 1u) & 2u), f32(i & 2u));
  return Screen(vec4f(p * 2.0 - 1.0, 0.0, 1.0), vec2f(p.x, 1.0 - p.y));
}
`;

const HDR = 'rgba16float';
const DEPTH = 'depth32float';
const LEVELS = 6;

export class Stage {
  static async create(gpu, canvas) {
    const s = new Stage(gpu, canvas);
    await s._build();
    return s;
  }

  constructor(gpu, canvas) {
    this.gpu = gpu;
    this.canvas = canvas;
    this.format = navigator.gpu.getPreferredCanvasFormat();
    this.context = canvas.getContext('webgpu');
    this.context.configure({ device: gpu.device, format: this.format, alphaMode: 'opaque',
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.COPY_SRC });
    this.frame = gpu.uniform('frame', 256);
    this.post = gpu.uniform('post', 32);
    this.width = this.height = 0;
    this.frameNumber = 0;
    this.bloom = 0.32;
    this.exposure = 1;
    this.fade = 1;
    this.start = performance.now();
    this.smooth = gpu.device.createSampler({ magFilter: 'linear', minFilter: 'linear', mipmapFilter: 'linear' });
  }

  async _build() {
    const { gpu } = this;
    const d = gpu.device;
    const bloom = await gpu.module('bloom', FULLSCREEN + /* wgsl */`
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var smooth_: sampler;
fn tap(uv: vec2f, o: vec2f) -> vec3f { return textureSampleLevel(image, smooth_, uv + o, 0.0).rgb; }
// 13-tap downsample: wide enough that small bright dots do not flicker.
fn shrink(uv: vec2f) -> vec3f {
  let t = 1.0 / vec2f(textureDimensions(image));
  var c = 0.125 * tap(uv, vec2f(0.0));
  c += 0.125 * (tap(uv, t * vec2f(-1.0, -1.0)) + tap(uv, t * vec2f(1.0, -1.0)) + tap(uv, t * vec2f(-1.0, 1.0)) + tap(uv, t * vec2f(1.0, 1.0)));
  c += 0.0625 * (tap(uv, t * vec2f(-2.0, 0.0)) + tap(uv, t * vec2f(2.0, 0.0)) + tap(uv, t * vec2f(0.0, -2.0)) + tap(uv, t * vec2f(0.0, 2.0)));
  c += 0.03125 * (tap(uv, t * vec2f(-2.0, -2.0)) + tap(uv, t * vec2f(2.0, -2.0)) + tap(uv, t * vec2f(-2.0, 2.0)) + tap(uv, t * vec2f(2.0, 2.0)));
  return c;
}
@fragment fn first(s: Screen) -> @location(0) vec4f {
  let c = min(shrink(s.uv), vec3f(24.0));
  let l = max(c.r, max(c.g, c.b));
  return vec4f(c * smoothstep(0.35, 1.6, l), 1.0);      // only what is bright blooms
}
@fragment fn down(s: Screen) -> @location(0) vec4f { return vec4f(shrink(s.uv), 1.0); }
@fragment fn up(s: Screen) -> @location(0) vec4f {
  let t = 1.0 / vec2f(textureDimensions(image));
  var c = 4.0 * tap(s.uv, vec2f(0.0));
  c += 2.0 * (tap(s.uv, vec2f(t.x, 0.0)) + tap(s.uv, vec2f(-t.x, 0.0)) + tap(s.uv, vec2f(0.0, t.y)) + tap(s.uv, vec2f(0.0, -t.y)));
  c += tap(s.uv, t) + tap(s.uv, -t) + tap(s.uv, vec2f(t.x, -t.y)) + tap(s.uv, vec2f(-t.x, t.y));
  return vec4f(c / 16.0, 1.0);
}`);
    const pass = (label, entry, format, blend) => d.createRenderPipelineAsync({
      label, layout: 'auto', vertex: { module: bloom, entryPoint: 'fullscreen' },
      fragment: { module: bloom, entryPoint: entry, targets: [{ format, blend }] },
    });
    const plus = { color: { srcFactor: 'one', dstFactor: 'one' }, alpha: { srcFactor: 'one', dstFactor: 'one' } };
    const tone = await gpu.module('tone', FULLSCREEN + /* wgsl */`
struct Post { bloom: f32, exposure: f32, fade: f32, frameNumber: f32, aspect: f32, a: f32, b: f32, c: f32 }
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var glow: texture_2d<f32>;
@group(0) @binding(2) var smooth_: sampler;
@group(0) @binding(3) var<uniform> post: Post;
// Filmic curve (Hill's fit of the ACES reference) in its own wide colour space, so
// bright saturated light rolls off towards white the way film does.
const INPUT = mat3x3f(0.59719, 0.07600, 0.02840, 0.35458, 0.90834, 0.13383, 0.04823, 0.01566, 0.83777);
const OUTPUT = mat3x3f(1.60475, -0.10208, -0.00327, -0.53108, 1.10813, -0.07276, -0.07367, -0.00605, 1.07602);
fn film(c: vec3f) -> vec3f {
  let v = INPUT * c;
  return clamp(OUTPUT * ((v * (v + 0.0245786) - 0.000090537) / (v * (0.983729 * v + 0.4329510) + 0.238081)), vec3f(0.0), vec3f(1.0));
}
fn toDisplay(c: vec3f) -> vec3f {
  return select(1.055 * pow(max(c, vec3f(1e-6)), vec3f(1.0 / 2.4)) - 0.055, 12.92 * c, c <= vec3f(0.0031308));
}
fn hash(p: vec2f) -> f32 { return fract(sin(dot(p, vec2f(12.9898, 78.233))) * 43758.5453); }
@fragment fn develop(s: Screen) -> @location(0) vec4f {
  var c = textureSampleLevel(image, smooth_, s.uv, 0.0).rgb + post.bloom * textureSampleLevel(glow, smooth_, s.uv, 0.0).rgb;
  let q = (s.uv - 0.5) * vec2f(min(post.aspect, 1.8), 1.0);
  c *= 1.0 - 0.55 * smoothstep(0.35, 1.25, length(q));
  c = toDisplay(film(c * post.exposure)) * post.fade;
  // Dither by one display step, so dark gradients do not band.
  let n = hash(s.at.xy + post.frameNumber) + hash(s.at.yx - post.frameNumber) - 1.0;
  return vec4f(c + n / 255.0, 1.0);
}`);
    [this.first, this.down, this.up, this.develop] = await Promise.all([
      pass('bloom first', 'first', 'rgba16float'), pass('bloom down', 'down', 'rgba16float'),
      pass('bloom up', 'up', 'rgba16float', plus),
      d.createRenderPipelineAsync({ label: 'develop', layout: 'auto', vertex: { module: tone, entryPoint: 'fullscreen' },
        fragment: { module: tone, entryPoint: 'develop', targets: [{ format: this.format }] } }),
    ]);
  }

  /** Match the canvas's pixel size; returns true when the targets were recreated. */
  resize(width, height) {
    width = Math.max(16, Math.round(width));
    height = Math.max(16, Math.round(height));
    if (width === this.width && height === this.height) return false;
    this.width = this.canvas.width = width;
    this.height = this.canvas.height = height;
    [this.hdr, this.depth, this.glow].forEach((t) => t?.destroy());
    const d = this.gpu.device, usage = GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING;
    this.hdr = d.createTexture({ label: 'hdr', size: [width, height], format: HDR, usage });
    this.depth = d.createTexture({ label: 'depth', size: [width, height], format: DEPTH, usage });
    this.glow = d.createTexture({ label: 'glow', size: [width >> 1, height >> 1], format: HDR, usage, mipLevelCount: LEVELS });
    this.hdrView = this.hdr.createView();
    this.depthView = this.depth.createView();
    const level = (i) => this.glow.createView({ baseMipLevel: i, mipLevelCount: 1 });
    this.levels = Array.from({ length: LEVELS }, (_, i) => level(i));
    const bind = (p, view) => this.gpu.bind(p, 0, [view, this.smooth]);
    this.binds = {
      first: bind(this.first, this.hdrView),
      down: this.levels.slice(0, -1).map((v) => bind(this.down, v)),
      up: this.levels.slice(1).map((v) => bind(this.up, v)),
      develop: this.gpu.bind(this.develop, 0, [this.hdrView, this.levels[0], this.smooth, this.post]),
    };
    return true;
  }

  /** Upload the shared uniforms for this frame. `view` holds the numbers named in struct Frame. */
  begin(camera, view, width = this.width, height = this.height) {
    this.frameNumber++;
    const m = camera.matrices(this.width / this.height), u = new Float32Array(64);
    u.set(m.viewProj, 0);
    const right = m.right.map((v) => v * m.tanX), up = m.up.map((v) => v * m.tanY);
    // An off-centre lens tilts every ray by the same amount.
    const back = m.back.map((v, i) => v - right[i] * m.offset[0] - up[i] * m.offset[1]);
    u.set([...m.eye, (performance.now() - this.start) / 1000], 16);
    u.set([...right, this.frameNumber % 4096], 20);
    u.set([...up, 0], 24);
    u.set([...back, 0], 28);
    u.set([width, height, 1 / width, 1 / height], 32);
    ['box', 'look', 'mode', 'scale', 'cut', 'extra'].forEach((name, i) => view[name] && u.set(view[name], 36 + 4 * i));
    this.gpu.write(this.frame, u);
    this.gpu.write(this.post, new Float32Array([this.bloom, this.exposure, this.fade, this.frameNumber % 1024, this.width / this.height, 0, 0, 0]));
    this.matrices = m;
    return m;
  }

  /** Bloom and tone-map the finished HDR picture onto the canvas (or another target). */
  finish(encoder, target = this.context.getCurrentTexture().createView(), timing) {
    const draw = (view, pipeline, group, loadOp = 'clear') => {
      const p = encoder.beginRenderPass({ colorAttachments: [{ view, loadOp, storeOp: 'store' }] });
      p.setPipeline(pipeline);
      p.setBindGroup(0, group);
      p.draw(3);
      p.end();
    };
    draw(this.levels[0], this.first, this.binds.first);
    for (let i = 1; i < LEVELS; i++) draw(this.levels[i], this.down, this.binds.down[i - 1]);
    for (let i = LEVELS - 2; i >= 0; i--) draw(this.levels[i], this.up, this.binds.up[i], 'load');
    const p = encoder.beginRenderPass({ timestampWrites: timing, colorAttachments: [{ view: target, loadOp: 'clear', storeOp: 'store' }] });
    p.setPipeline(this.develop);
    p.setBindGroup(0, this.binds.develop);
    p.draw(3);
    p.end();
  }
}

export { HDR, DEPTH };
