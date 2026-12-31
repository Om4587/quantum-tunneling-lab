/**
 * Three-dimensional view: the wave as glowing mist, solids as glass, on a dark
 * polished floor that reflects both.
 */
import { FRAME, FULLSCREEN, HDR } from './stage.js';

export const ROOM = /* wgsl */`
@group(0) @binding(1) var<storage, read> cols: array<vec4f>;

fn floorLight(p: vec2f) -> f32 {              // light the wave casts on the floor below it
  let half = frame.box.xz;
  let q = (p / half * 0.5 + 0.5) * vec2f(f32(NX), f32(NZ)) - 0.5;
  var sum = 0.0; var weight = 0.0;
  for (var j = -2; j <= 2; j++) { for (var i = -2; i <= 2; i++) {
    let o = vec2f(f32(i), f32(j)); let w = exp(-0.28 * dot(o, o));
    let c = vec2i(round(q + o * f32(NX) / 90.0));
    weight += w;
    if (all(c >= vec2i(0)) && c.x < i32(NX) && c.y < i32(NZ)) { sum += w * cols[3 * (c.x + i32(NX) * c.y)].x; }
  } }
  return sum / weight;
}
fn line(x: f32, spacing: f32, width: f32) -> f32 {
  let d = abs(fract(x / spacing + 0.5) - 0.5) * spacing;
  return 1.0 - smoothstep(0.35 * width, width, d);
}
@fragment fn room(s: Screen) -> @location(0) vec4f {
  let d = rayThrough(s.uv);
  let eye = frame.eye.xyz;
  var c = mix(vec3f(0.0030, 0.0036, 0.0058), vec3f(0.0125, 0.0165, 0.0270), exp(-9.0 * d.y * d.y));
  c *= 0.55 + 0.45 * smoothstep(-0.6, 0.4, d.y);
  let level = -frame.box.y - 0.045;
  if (d.y < -1e-4 && eye.y > level) {
    let t = (level - eye.y) / d.y;
    let p = eye + d * t;
    let far = length(p.xz);
    let haze = exp(-0.10 * far * far);
    let pixel = t * frame.size.w * 1.4 / max(-d.y, 0.08);
    let g = frame.extra.y;
    let fine = max(line(p.x, g, pixel), line(p.z, g, pixel)) * clamp(0.6 * g / pixel - 0.6, 0.0, 1.0);
    let bold = max(line(p.x, 5.0 * g, 1.3 * pixel), line(p.z, 5.0 * g, 1.3 * pixel));
    let base = vec3f(0.0055, 0.0068, 0.0100);
    c = mix(c, base, haze);
    c += haze * vec3f(0.20, 0.30, 0.46) * (0.030 * fine + 0.066 * bold);
    let under = floorLight(p.xz) * frame.cut.z;
    c += vec3f(0.16, 0.42, 0.85) * reveal(min(under, 4.0)) * 0.10 * haze;
  }
  return vec4f(c, 1.0);
}`;

const MARCH = /* wgsl */`
@group(0) @binding(1) var field: texture_3d<f32>;
@group(0) @binding(2) var blocks: texture_3d<f32>;
@group(0) @binding(3) var smooth_: sampler;

const GLASS = vec3f(0.42, 0.52, 0.98);
struct Light { glow: vec3f, through: f32 }

fn solidAt(v: f32) -> bool { return (v - frame.scale.x) * frame.scale.y > 0.0; }

fn glass(light: ptr<function, Light>, dir: vec3f, normal: vec3f) {
  let n = select(normal, -normal, dot(normal, dir) > 0.0);
  let c = clamp(-dot(n, dir), 0.0, 1.0);
  let fresnel = 0.045 + 0.955 * pow(1.0 - c, 5.0);
  let rim = pow(1.0 - c, 2.2);
  (*light).glow += (*light).through * (fresnel * studio(reflect(dir, n)) * 1.5 + GLASS * (0.022 + 0.26 * rim));
  (*light).through *= 1.0 - (0.07 + 0.38 * fresnel);
}

struct Span { enter: f32, leave: f32, near: vec3f }

fn unzero(d: vec3f) -> vec3f { return select(d, vec3f(1e-6), abs(d) < vec3f(1e-6)); }
fn crossBox(origin: vec3f, dir: vec3f) -> Span {
  let a = (vec3f(-frame.box.xy, frame.cut.x) - origin) / dir;
  let b = (vec3f(frame.box.xy, frame.cut.y) - origin) / dir;
  let n = min(a, b); let f = max(a, b);
  return Span(max(max(n.x, n.y), max(n.z, 0.0)), min(min(f.x, f.y), f.z), n);
}
// How strongly a point glows: density, sharpened into sheets along the wave crests.
fn crestOf(cosPhase: f32) -> f32 { return pow(0.5 + 0.5 * cosPhase, 1.0 + 4.5 * frame.look.z); }
fn glowOf(g: f32, cosPhase: f32) -> f32 { return g * g * mix(1.0, 0.03 + 2.6 * crestOf(cosPhase), smoothstep(0.0, 0.4, frame.look.z)); }
const LAMP = vec3f(-0.52, 0.70, 0.49);

fn trace(start: vec3f, heading: vec3f, noise: f32, coarse: f32, most: i32) -> Light {
  var origin = start;
  var dir = unzero(heading);
  let half = frame.box.xyz; let cell = frame.box.w;
  var span = crossBox(origin, dir);
  let enter = span.enter; let n3 = span.near;
  var leave = span.leave;
  var light = Light(vec3f(0.0), 1.0);
  if (leave <= enter) { return light; }

  let toUv = 0.5 / half;
  let grid = vec3f(textureDimensions(blocks));
  let texel = 1.0 / vec3f(textureDimensions(field));
  let ds = cell * coarse;
  let quiet = frame.look.y * 0.02;

  let first = textureSampleLevel(field, smooth_, (origin + dir * enter) * toUv + 0.5, 0.0);
  var solid = solidAt(first.w);
  var sawn = solid && enter > 0.0;       // came in through the sawn-off end of a solid: do not bend
  if (enter > 0.0) {
    let face = select(select(vec3f(0.0, 0.0, 1.0), vec3f(0.0, 1.0, 0.0), n3.y >= n3.z), vec3f(1.0, 0.0, 0.0), n3.x >= max(n3.y, n3.z));
    if (solid) { glass(&light, dir, face); }
    // A cut through the middle shows the wave as a solid cross-section.
    if (face.z > 0.5 && (frame.cut.x > -half.z + 1e-4 || frame.cut.y < half.z - 1e-4)) {
      let g = reveal(first.x);
      light.glow += waveColour(g, first.y, first.z) * glowOf(g, first.y) * 0.8;
      light.through *= 1.0 - 0.85 * smoothstep(0.02, 0.5, g);
    }
  }
  var lastV = first.w; var lastT = enter;
  var t = enter + ds * noise;
  for (var i = 0; i < most; i++) {
    if (t >= leave || light.through < 0.012) { break; }
    let uv = (origin + dir * t) * toUv + 0.5;
    let home = floor(uv * grid);
    let info = textureLoad(blocks, clamp(vec3i(home), vec3i(0), vec3i(grid) - 1), 0);
    if (info.x < quiet && (info.y >= frame.scale.x || info.z <= frame.scale.x)) {
      // Nothing here: jump to where the ray leaves this block.
      let wall = (select(home, home + 1.0, dir > vec3f(0.0)) / grid - 0.5) / toUv;
      let out = (wall - origin) / dir;
      let next = max(min(out.x, min(out.y, out.z)), t) + 0.03 * cell;
      if (solid) { let w = next - t; light.glow += light.through * GLASS * 0.05 * w; light.through *= exp(-0.9 * w); }
      t = next; lastT = next;
      continue;
    }
    let s = textureSampleLevel(field, smooth_, uv, 0.0);
    if (solidAt(s.w) != solid) {
      let f = clamp((frame.scale.x - lastV) / (s.w - lastV), 0.0, 1.0);
      let q = (origin + dir * mix(lastT, t, f)) * toUv + 0.5;
      let e = texel;
      let n = vec3f(
        textureSampleLevel(field, smooth_, q + vec3f(e.x, 0.0, 0.0), 0.0).w - textureSampleLevel(field, smooth_, q - vec3f(e.x, 0.0, 0.0), 0.0).w,
        textureSampleLevel(field, smooth_, q + vec3f(0.0, e.y, 0.0), 0.0).w - textureSampleLevel(field, smooth_, q - vec3f(0.0, e.y, 0.0), 0.0).w,
        textureSampleLevel(field, smooth_, q + vec3f(0.0, 0.0, e.z), 0.0).w - textureSampleLevel(field, smooth_, q - vec3f(0.0, 0.0, e.z), 0.0).w);
      let normal = normalize(n + vec3f(1e-7, 0.0, 0.0));
      // Bend the ray as glass would (or mirror it, beyond the critical angle), then
      // carry on from the surface.
      let facing = select(normal, -normal, dot(normal, dir) > 0.0);
      var bent = refract(dir, facing, select(1.0 / 1.13, 1.13, solid));
      if (sawn) { bent = dir; sawn = false; }
      origin += dir * mix(lastT, t, f);
      if (dot(bent, bent) > 0.5) {
        glass(&light, dir, normal);
        solid = !solid;
        dir = unzero(normalize(bent));
      } else { dir = unzero(reflect(dir, facing)); }
      span = crossBox(origin, dir);
      leave = span.leave;
      t = 0.9 * ds; lastT = 0.0;
      lastV = select(frame.scale.x - 0.01 * frame.scale.y, frame.scale.x + 0.01 * frame.scale.y, solid);
      continue;
    }
    lastV = s.w; lastT = t;
    if (solid) { light.glow += light.through * GLASS * 0.05 * ds; light.through *= exp(-0.9 * ds); }
    let rim = abs(uv - 0.5) * 2.0;
    let soft = 1.0 - frame.extra.x * smoothstep(0.80, 1.0, max(rim.y, rim.z));
    let g = reveal(s.x * soft * soft);
    if (g > 0.003) {
      let e = glowOf(g, s.y);
      // One extra sample towards the lamp tells which side of a crest is lit, which
      // gives the mist its sculpted look.
      let towards = textureSampleLevel(field, smooth_, uv + LAMP * 2.2 * cell * toUv, 0.0);
      let e2 = glowOf(reveal(towards.x), towards.y);
      let lit = 0.42 + 1.25 * smoothstep(-0.75, 0.75, (e - e2) / (e + e2 + 0.02));
      let colour = waveColour(g, s.y, s.z);
      let core = mix(colour, vec3f(1.0), 0.30 * smoothstep(0.55, 1.0, g) * lit);
      light.glow += light.through * core * (e * lit * frame.look.x * ds);
      light.through *= exp(-g * mix(1.0, 0.10 + 2.0 * crestOf(s.y), smoothstep(0.0, 0.4, frame.look.z)) * frame.look.w * ds);
    }
    t += ds;
  }
  return light;
}

@fragment fn march(s: Screen) -> @location(0) vec4f {
  let dir = rayThrough(s.uv);
  let eye = frame.eye.xyz;
  let noise = ditherNoise(s.at.xy, frame.right.w % 64.0);
  var light = trace(eye, dir, noise, 0.85, 700);
  // The floor mirrors the scene, more strongly at a glancing angle.
  let level = -frame.box.y - 0.045;
  if (dir.y < -1e-3 && eye.y > level && light.through > 0.02) {
    let p = eye + dir * ((level - eye.y) / dir.y);
    let haze = exp(-0.10 * dot(p.xz, p.xz));
    let shine = (0.10 + 0.55 * pow(1.0 + dir.y, 4.0)) * haze;
    if (shine > 0.01) {
      let mirror = trace(p, vec3f(dir.x, -dir.y, dir.z), noise, 2.6, 160);
      light.glow += light.through * shine * mirror.glow;
    }
  }
  return vec4f(light.glow, 1.0 - light.through);
}`;

const RESOLVE = /* wgsl */`
struct Mix { keep: f32, a: f32, b: f32, c: f32 }
@group(0) @binding(0) var now: texture_2d<f32>;
@group(0) @binding(1) var before: texture_2d<f32>;
@group(0) @binding(2) var<uniform> m: Mix;
// Average with the previous frame, limited to the range of the neighbouring pixels so
// that moving detail never smears.
@fragment fn resolve(s: Screen) -> @location(0) vec4f {
  let p = vec2i(s.at.xy); let top = vec2i(textureDimensions(now)) - 1;
  let c = textureLoad(now, p, 0);
  var lo = c; var hi = c; var sum = vec4f(0.0);
  for (var y = -1; y <= 1; y++) { for (var x = -1; x <= 1; x++) {
    let q = textureLoad(now, clamp(p + vec2i(x, y), vec2i(0), top), 0);
    lo = min(lo, q); hi = max(hi, q); sum += q;
  } }
  let old = clamp(textureLoad(before, p, 0), lo, hi);
  return mix(mix(c, sum / 9.0, 0.25), old, m.keep);
}`;

const LAY = /* wgsl */`
@group(0) @binding(0) var image: texture_2d<f32>;
@group(0) @binding(1) var smooth_: sampler;
@fragment fn lay(s: Screen) -> @location(0) vec4f { return textureSampleLevel(image, smooth_, s.uv, 0.0); }`;

export class VolumeView {
  static async create(gpu, stage, solver, pack) {
    const v = new VolumeView(gpu, stage, solver, pack);
    await v._build();
    return v;
  }

  constructor(gpu, stage, solver, pack) {
    Object.assign(this, { gpu, stage, solver, pack });
    this.scale = 1;                      // resolution of the mist relative to the screen
    this.mix = gpu.uniform('mix', 16);
    this.flip = 0;
  }

  async _build() {
    const { gpu, stage, solver, pack } = this;
    const make = async (label, code, entry, format = HDR, blend) => {
      const module = await gpu.module(label, code);
      return gpu.device.createRenderPipelineAsync({ label, layout: 'auto', vertex: { module, entryPoint: 'fullscreen' },
        fragment: { module, entryPoint: entry, targets: [{ format, blend }] } });
    };
    [this.room, this.march, this.resolve, this.lay] = await Promise.all([
      make('room', solver.constants() + FRAME + FULLSCREEN + ROOM, 'room'),
      make('march', FRAME + FULLSCREEN + MARCH, 'march'),
      make('resolve', FULLSCREEN + RESOLVE, 'resolve'),
      make('lay', FULLSCREEN + LAY, 'lay', HDR, {
        color: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' }, alpha: { srcFactor: 'one', dstFactor: 'one-minus-src-alpha' } }),
    ]);
    this.roomGroup = gpu.bind(this.room, 0, [stage.frame, solver.cols]);
    this.marchGroup = gpu.bind(this.march, 0, [stage.frame, pack.view, pack.blockView, stage.smooth]);
  }

  _targets() {
    const w = Math.max(8, Math.round(this.stage.width * this.scale)), h = Math.max(8, Math.round(this.stage.height * this.scale));
    if (this.size && this.size[0] === w && this.size[1] === h) return;
    this.size = [w, h];
    this.images?.forEach((t) => t.destroy());
    this.images = [0, 1, 2].map((i) => this.gpu.device.createTexture({ label: `mist ${i}`, size: [w, h], format: HDR,
      usage: GPUTextureUsage.RENDER_ATTACHMENT | GPUTextureUsage.TEXTURE_BINDING }));
    this.views = this.images.map((t) => t.createView());
    const [now, a, b] = this.views;
    this.resolveGroups = [this.gpu.bind(this.resolve, 0, [now, b, this.mix]), this.gpu.bind(this.resolve, 0, [now, a, this.mix])];
    this.layGroups = [this.gpu.bind(this.lay, 0, [a, this.stage.smooth]), this.gpu.bind(this.lay, 0, [b, this.stage.smooth])];
    this.fresh = true;
  }

  /** Draw into stage.hdr; `overlay(pass)` may add lines and points before bloom. */
  draw(encoder, { overlay, keep = 0.6, timing } = {}) {
    this._targets();
    this.gpu.write(this.mix, new Float32Array([this.fresh ? 0 : keep, 0, 0, 0]));
    this.fresh = false;
    this.flip ^= 1;
    const screen = (view, pipeline, group, timestampWrites) => {
      const p = encoder.beginRenderPass({ timestampWrites, colorAttachments: [{ view, loadOp: 'clear', storeOp: 'store' }] });
      p.setPipeline(pipeline);
      p.setBindGroup(0, group);
      p.draw(3);
      p.end();
    };
    screen(this.views[0], this.march, this.marchGroup, timing);
    screen(this.views[1 + this.flip], this.resolve, this.resolveGroups[this.flip]);
    const p = encoder.beginRenderPass({
      colorAttachments: [{ view: this.stage.hdrView, loadOp: 'clear', storeOp: 'store' }],
      depthStencilAttachment: undefined,
    });
    p.setPipeline(this.room);
    p.setBindGroup(0, this.roomGroup);
    p.draw(3);
    p.setPipeline(this.lay);
    p.setBindGroup(0, this.layGroups[this.flip]);
    p.draw(3);
    overlay?.(p);
    p.end();
  }

  destroy() {
    this.images?.forEach((t) => t.destroy());
    this.mix.destroy();
  }
}
