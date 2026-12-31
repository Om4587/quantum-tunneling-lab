/** Smooth, constant-width glowing lines in 3-D: the box, barrier edges, rulers. */
import { FRAME, HDR } from './stage.js';

const CODE = FRAME + /* wgsl */`
struct Line { a: vec4f, b: vec4f, colour: vec4f }     // a.w: width in pixels, b.w: fade-out towards b
@group(0) @binding(1) var<storage, read> lines: array<Line>;
struct Out { @builtin(position) at: vec4f, @location(0) colour: vec4f, @location(1) side: f32, @location(2) half: f32 }

@vertex fn vertex(@builtin(vertex_index) v: u32, @builtin(instance_index) i: u32) -> Out {
  let l = lines[i];
  var p = frame.viewProj * vec4f(l.a.xyz, 1.0); var q = frame.viewProj * vec4f(l.b.xyz, 1.0);
  let near = 0.02;                                    // clip by hand so lines behind the eye behave
  if (p.w < near && q.w < near) { return Out(vec4f(2.0, 2.0, 2.0, 1.0), vec4f(0.0), 0.0, 1.0); }
  if (p.w < near) { p = mix(p, q, (near - p.w) / (q.w - p.w)); }
  if (q.w < near) { q = mix(q, p, (near - q.w) / (p.w - q.w)); }
  let end = f32(v & 1u); let side = f32((v >> 1u) & 1u) * 2.0 - 1.0;
  let sp = p.xy / p.w * frame.size.xy * 0.5; let sq = q.xy / q.w * frame.size.xy * 0.5;
  var along = sq - sp;
  let len = max(length(along), 1e-4); along /= len;
  let half = 0.5 * l.a.w + 1.0;
  let c = mix(p, q, end);
  let shift = (vec2f(-along.y, along.x) * side + along * (end * 2.0 - 1.0) * 0.5) * half * 2.0 * frame.size.zw;
  let fade = mix(1.0, 1.0 - l.b.w, end);
  return Out(vec4f(c.xy + shift * c.w, c.zw), vec4f(l.colour.rgb * l.colour.a * fade, 1.0), side * half, 0.5 * l.a.w);
}
@fragment fn fragment(o: Out) -> @location(0) vec4f {
  let soft = 1.0 - smoothstep(o.half - 0.5, o.half + 0.9, abs(o.side));
  return vec4f(o.colour.rgb * soft, 0.0);
}`;

export class Lines {
  static async create(gpu, stage, capacity = 512) {
    const l = new Lines();
    const module = await gpu.module('lines', CODE);
    l.gpu = gpu;
    l.count = 0;
    l.capacity = capacity;
    l.buffer = gpu.storage('lines', capacity * 48);
    const plus = { srcFactor: 'one', dstFactor: 'one' };
    const make = (depth) => gpu.device.createRenderPipelineAsync({
      label: 'lines', layout: 'auto', vertex: { module, entryPoint: 'vertex' }, primitive: { topology: 'triangle-strip' },
      fragment: { module, entryPoint: 'fragment', targets: [{ format: HDR, blend: { color: plus, alpha: plus } }] },
      ...(depth ? { multisample: { count: 4 }, depthStencil: { format: 'depth32float', depthWriteEnabled: false, depthCompare: 'less-equal' } } : {}),
    });
    [l.flat, l.deep] = await Promise.all([make(false), make(true)]);
    l.groups = [l.flat, l.deep].map((p) => gpu.bind(p, 0, [stage.frame, l.buffer]));
    return l;
  }

  /** list of { a, b, colour: [r, g, b], strength, width, fade } in world units. */
  set(list) {
    list = list.filter((l) => Math.hypot(l.a[0] - l.b[0], l.a[1] - l.b[1], l.a[2] - l.b[2]) > 1e-6);
    this.count = Math.min(list.length, this.capacity);
    const d = new Float32Array(this.count * 12);
    list.slice(0, this.count).forEach((l, i) => {
      d.set([...l.a, l.width ?? 1.2, ...l.b, l.fade ?? 0, ...l.colour, l.strength ?? 1], 12 * i);
    });
    if (this.count) this.gpu.write(this.buffer, d);
  }

  /** onSurface: drawing into the multisampled surface pass, hidden by what is in front. */
  draw(pass, onSurface = false) {
    if (!this.count) return;
    pass.setPipeline(onSurface ? this.deep : this.flat);
    pass.setBindGroup(0, this.groups[+onSurface]);
    pass.draw(4, this.count);
  }
}

/** The twelve edges of a box given two opposite corners. */
export function boxEdges(lo, hi, style) {
  const out = [], corner = (i) => [i & 1 ? hi[0] : lo[0], i & 2 ? hi[1] : lo[1], i & 4 ? hi[2] : lo[2]];
  for (let i = 0; i < 8; i++) for (const bit of [1, 2, 4]) if (!(i & bit)) out.push({ a: corner(i), b: corner(i | bit), ...style });
  return out;
}
