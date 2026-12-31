/**
 * Two-dimensional view: the wave as a lit, glossy surface, with the potential as glass
 * walls standing in it. The same renderer draws the microscope's metal surface.
 */
import { FRAME, FULLSCREEN, HDR, DEPTH } from './stage.js';
import { ROOM } from './volume.js';

export const SAMPLES = 4;       // multisampling

export const COMMON = /* wgsl */`
@group(0) @binding(1) var field: texture_2d<f32>;
@group(0) @binding(2) var smooth_: sampler;

fn fieldAt(uv: vec2f) -> vec4f { return textureSampleLevel(field, smooth_, uv, 0.0); }
// Height of the wave surface above its rest plane.
fn heightOf(s: vec4f) -> f32 {
  if (frame.extra.w > 0.5) { return s.x * frame.mode.z; }            // microscope: a plain relief
  let g = reveal(s.x);
  if (frame.extra.z < 0.5) { return frame.mode.z * pow(g, 0.8) * s.y; }   // ripples: real part of the wave
  return frame.mode.z * g;                                           // hills: probability density
}
// The potential, measured from the wave's own energy so that a wall higher than the
// particle's energy stands above the surface.
fn wallHeight(v: f32) -> f32 {
  return clamp((v * frame.scale.y - frame.mode.w) * frame.scale.w, -0.6, 0.62);
}
fn place(uv: vec2f, y: f32) -> vec3f { return vec3f((uv.x * 2.0 - 1.0) * frame.box.x, y, (uv.y * 2.0 - 1.0) * frame.box.z); }
struct Out { @builtin(position) at: vec4f, @location(0) world: vec3f, @location(1) uv: vec2f }
`;

const WATER = /* wgsl */`
@vertex fn sheet(@location(0) uv: vec2f) -> Out {
  let p = place(uv, heightOf(fieldAt(uv)));
  return Out(frame.viewProj * vec4f(p, 1.0), p, uv);
}
fn ruler(x: f32, spacing: f32) -> f32 {
  let w = fwidth(x) * 1.1; let d = abs(fract(x / spacing + 0.5) - 0.5) * spacing;
  return (1.0 - smoothstep(0.3 * w, w, d)) * clamp(0.35 * spacing / w - 0.4, 0.0, 1.0);
}
@fragment fn water(o: Out) -> @location(0) vec4f {
  let s = fieldAt(o.uv);
  let e = 1.0 / vec2f(textureDimensions(field));
  let dx = heightOf(fieldAt(o.uv + vec2f(e.x, 0.0))) - heightOf(fieldAt(o.uv - vec2f(e.x, 0.0)));
  let dz = heightOf(fieldAt(o.uv + vec2f(0.0, e.y))) - heightOf(fieldAt(o.uv - vec2f(0.0, e.y)));
  let n = normalize(vec3f(-dx / (4.0 * e.x * frame.box.x), 1.0, -dz / (4.0 * e.y * frame.box.z)));
  let view = normalize(frame.eye.xyz - o.world);
  let facing = clamp(dot(n, view), 0.0, 1.0);
  let mirror = studio(reflect(-view, n));
  let lamp = normalize(vec3f(-0.45, 0.80, 0.40));
  if (frame.extra.w > 0.5) { return vec4f(metal(s, n, view, mirror, lamp), 1.0); }

  let fresnel = 0.03 + 0.97 * pow(1.0 - facing, 5.0);
  let g = reveal(s.x);
  let crest = pow(0.5 + 0.5 * s.y, 1.0 + 2.5 * frame.look.z);
  let colour = waveColour(g, s.y, s.z);
  let lit = 0.45 + 0.75 * clamp(dot(n, lamp), 0.0, 1.0);
  var c = vec3f(0.0045, 0.0060, 0.0095) * (0.6 + lit);
  let rule = max(ruler(o.world.x, frame.extra.y), ruler(o.world.z, frame.extra.y));
  c += vec3f(0.10, 0.17, 0.28) * 0.16 * rule * (1.0 - g);
  let e1 = g * g * mix(1.0, 0.10 + 1.9 * crest, smoothstep(0.0, 0.4, frame.look.z));
  c += mix(colour, vec3f(1.0), 0.28 * smoothstep(0.6, 1.0, g) * crest) * e1 * lit * frame.look.x;
  c += mirror * fresnel * 1.4 * (0.22 + 0.78 * smoothstep(0.0, 0.12, g)) * (1.0 - 0.9 * pow(facing, 6.0)) + colour * mirror * 0.12 * g;
  // Fade out towards the rim so the sheet has no hard edge.
  let rim = min(min(o.uv.x, 1.0 - o.uv.x) * frame.box.x, min(o.uv.y, 1.0 - o.uv.y) * frame.box.z) * 2.0;
  return vec4f(c, 0.25 + 0.75 * smoothstep(0.0, 0.05, rim));
}
// Brushed metal lit by the studio; colour follows the electron density.
fn metal(s: vec4f, n: vec3f, view: vec3f, mirror: vec3f, lamp: vec3f) -> vec3f {
  let t = clamp(s.y, 0.0, 1.0);
  let low = vec3f(0.010, 0.030, 0.075); let mid = vec3f(0.42, 0.115, 0.040); let high = vec3f(1.00, 0.60, 0.26);
  let base = mix(mix(low, mid, smoothstep(0.12, 0.52, t)), high, smoothstep(0.50, 0.95, t));
  let facing = clamp(dot(n, view), 0.0, 1.0);
  let half = normalize(view + lamp);
  let shine = pow(clamp(dot(n, half), 0.0, 1.0), 48.0);
  let diffuse = 0.10 + 1.05 * pow(clamp(dot(n, lamp) * 0.5 + 0.5, 0.0, 1.0), 2.5);
  let tint = mix(base * 1.6 + 0.02, vec3f(1.0), pow(1.0 - facing, 5.0));
  let shade = 1.0 - 0.55 * s.z;                          // ambient occlusion baked with the relief
  return (base * diffuse * 1.35 + tint * mirror * 0.75 + tint * shine * 0.85) * shade + s.w * vec3f(0.30, 0.75, 1.0);
}
`;

const WALL = /* wgsl */`
const GLASS = vec3f(0.42, 0.52, 0.98);
@vertex fn wallSheet(@location(0) uv: vec2f) -> Out {
  let p = place(uv, wallHeight(fieldAt(uv).w));
  return Out(frame.viewProj * vec4f(p, 1.0), p, uv);
}
@fragment fn wall(o: Out, @builtin(front_facing) front: bool) -> @location(0) vec4f {
  let v = fieldAt(o.uv).w;
  if (abs(v) < 0.03) { discard; }
  let e = 1.0 / vec2f(textureDimensions(field));
  let dx = wallHeight(fieldAt(o.uv + vec2f(e.x, 0.0)).w) - wallHeight(fieldAt(o.uv - vec2f(e.x, 0.0)).w);
  let dz = wallHeight(fieldAt(o.uv + vec2f(0.0, e.y)).w) - wallHeight(fieldAt(o.uv - vec2f(0.0, e.y)).w);
  var n = normalize(vec3f(-dx / (4.0 * e.x * frame.box.x), 1.0, -dz / (4.0 * e.y * frame.box.z)));
  let view = normalize(frame.eye.xyz - o.world);
  if (dot(n, view) < 0.0) { n = -n; }
  let c = clamp(dot(n, view), 0.0, 1.0);
  let fresnel = 0.05 + 0.95 * pow(1.0 - c, 5.0);
  let rim = pow(1.0 - c, 2.0);
  let sheen = studio(reflect(-view, n));
  let soft = smoothstep(0.03, 0.25, abs(v));
  let glow = fresnel * sheen * 1.5 + GLASS * (0.030 + 0.30 * rim) + GLASS * 0.10 * clamp(n.y, 0.0, 1.0) * smoothstep(0.7, 1.0, abs(v));
  return vec4f(glow * soft, (0.10 + 0.40 * fresnel) * soft);       // premultiplied
}
`;

export class SurfaceView {
  static async create(gpu, stage, source) {
    const v = new SurfaceView(gpu, stage, source);
    await v._build();
    return v;
  }

  /** source: { view: texture view, size: [w, h], solver } ; solver only for the floor light. */
  constructor(gpu, stage, source) {
    Object.assign(this, { gpu, stage, source });
    const [w, h] = source.size;
    this.mesh = this._grid(Math.min(w, 1024), Math.min(h, 512 * Math.ceil(2 * Math.min(w, 1024) / w) / 2));
  }

  _grid(nx, nz) {
    nx = Math.round(nx); nz = Math.round(nz);
    const points = new Float32Array(nx * nz * 2), index = new Uint32Array((nx - 1) * (nz - 1) * 6);
    for (let z = 0, o = 0; z < nz; z++) for (let x = 0; x < nx; x++, o += 2) {
      points[o] = (x + 0.5) / nx;
      points[o + 1] = (z + 0.5) / nz;
    }
    for (let z = 0, o = 0; z < nz - 1; z++) for (let x = 0; x < nx - 1; x++) {
      const a = z * nx + x;
      index.set([a, a + nx, a + 1, a + 1, a + nx, a + nx + 1], o);
      o += 6;
    }
    return {
      points: this.gpu.buffer('grid points', points.byteLength, GPUBufferUsage.VERTEX, points),
      index: this.gpu.buffer('grid index', index.byteLength, GPUBufferUsage.INDEX, index),
      count: index.length,
    };
  }

  async _build() {
    const { gpu, stage, source } = this;
    const constants = source.solver ? source.solver.constants()
      : 'const NX = 1u; const NZ = 1u;';
    const [room, sheet] = await Promise.all([
      gpu.module('room', constants + FRAME + FULLSCREEN + ROOM),
      gpu.module('surface', FRAME + COMMON + WATER + WALL),
    ]);
    const over = { color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } };
    const blend = { color: { srcFactor: 'src-alpha', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'zero' } };
    const make = (label, module, vertex, fragment, target, depth) => gpu.device.createRenderPipelineAsync({
      label, layout: 'auto',
      vertex: { module, entryPoint: vertex, buffers: vertex === 'fullscreen' ? [] : [{ arrayStride: 8, attributes: [{ format: 'float32x2', offset: 0, shaderLocation: 0 }] }] },
      fragment: { module, entryPoint: fragment, targets: [{ format: HDR, ...target }] },
      primitive: { topology: 'triangle-list' }, multisample: { count: SAMPLES },
      depthStencil: { format: DEPTH, depthWriteEnabled: depth === 'write', depthCompare: depth === 'none' ? 'always' : 'less-equal' },
    });
    [this.room, this.water, this.wall] = await Promise.all([
      make('room', room, 'fullscreen', 'room', {}, 'none'),
      make('water', sheet, 'sheet', 'water', { blend }, 'write'),
      make('walls', sheet, 'wallSheet', 'wall', { blend: over }, 'test'),
    ]);
    this.blank = gpu.storage('no light', 48);
    this.roomGroup = gpu.bind(this.room, 0, [stage.frame, source.solver ? source.solver.cols : this.blank]);
    this.setSource(source.view);
  }

  setSource(view) {
    this.waterGroup = this.gpu.bind(this.water, 0, [this.stage.frame, view, this.stage.smooth]);
    this.wallGroup = this.gpu.bind(this.wall, 0, [this.stage.frame, view, this.stage.smooth]);
  }

  _targets() {
    const { width, height } = this.stage;
    if (this.width === width && this.height === height) return;
    this.width = width;
    this.height = height;
    [this.colour, this.depth].forEach((t) => t?.destroy());
    const make = (format) => this.gpu.device.createTexture({ label: 'surface target', size: [width, height], format, sampleCount: SAMPLES,
      usage: GPUTextureUsage.RENDER_ATTACHMENT });
    this.colour = make(HDR);
    this.depth = make(DEPTH);
  }

  draw(encoder, { overlay, walls = true, timing } = {}) {
    this._targets();
    const p = encoder.beginRenderPass({
      timestampWrites: timing,
      colorAttachments: [{ view: this.colour.createView(), resolveTarget: this.stage.hdrView, loadOp: 'clear', storeOp: 'discard' }],
      depthStencilAttachment: { view: this.depth.createView(), depthClearValue: 1, depthLoadOp: 'clear', depthStoreOp: 'discard' },
    });
    p.setPipeline(this.room);
    p.setBindGroup(0, this.roomGroup);
    p.draw(3);
    p.setVertexBuffer(0, this.mesh.points);
    p.setIndexBuffer(this.mesh.index, 'uint32');
    p.setPipeline(this.water);
    p.setBindGroup(0, this.waterGroup);
    p.drawIndexed(this.mesh.count);
    if (walls) {
      p.setPipeline(this.wall);
      p.setBindGroup(0, this.wallGroup);
      p.drawIndexed(this.mesh.count);
    }
    overlay?.(p);
    p.end();
  }

  destroy() {
    [this.colour, this.depth, this.mesh.points, this.mesh.index, this.blank].forEach((t) => t?.destroy());
  }
}
