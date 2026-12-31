/**
 * Writes the GPU programs that move the wave.
 *
 * Kinetic energy is a sum over axes, so exp(-i T dt) splits exactly into one
 * factor per axis. Each factor becomes a single fused program: read a bundle of
 * grid lines, Fourier transform them in on-chip memory, multiply by the kinetic
 * phase, transform back, write. Memory is touched once per axis per step.
 *
 * The forward transform leaves frequencies in digit-reversed order and the
 * inverse starts from that order, so nothing is ever reshuffled: the kinetic
 * phases are simply stored in the same shuffled order.
 */

/** How each length is factored. `points` is what one GPU thread holds in registers. */
const PLANS = {
  16: [[16], 16], 32: [[8, 4], 8], 64: [[8, 8], 8], 128: [[16, 8], 16], 256: [[16, 16], 16],
  512: [[8, 8, 8], 8], 1024: [[16, 8, 8], 16], 2048: [[16, 16, 8], 16], 4096: [[16, 16, 16], 16],
};

export function planLine(n, limits) {
  if (!PLANS[n]) throw new Error(`No transform for ${n} points`);
  const [radices, points] = PLANS[n];
  const perLine = n / points;
  const byMemory = Math.floor(limits.maxComputeWorkgroupStorageSize / (8 * n));
  const byThreads = Math.floor(limits.maxComputeInvocationsPerWorkgroup / perLine);
  let lines = 1;                      // a power of two, so bundles tile the grid
  while (lines * 2 <= Math.min(byMemory, byThreads, 8)) lines *= 2;
  return { n, radices, points, perLine, lines };
}

/** Frequency index stored at each position after the forward transform. */
export function frequencyOrder(plan) {
  const order = new Uint32Array(plan.n);
  for (let pos = 0; pos < plan.n; pos++) {
    let rest = pos, block = plan.n, weight = 1, f = 0;
    for (const r of plan.radices) {
      block /= r;
      f += Math.floor(rest / block) * weight;
      rest %= block;
      weight *= r;
    }
    order[pos] = f;
  }
  return order;
}

/** Signed frequency for FFT bin f of an n-point transform. */
export const signedBin = (f, n) => (f < n / 2 ? f : f - n);

/** Lookup table for one axis: n twiddle factors, then n kinetic phases (inverse scaling folded in). */
export function lineTable(plan, spacing, phasePerK2, imaginaryTime = false) {
  const { n } = plan;
  const out = new Float32Array(4 * n);
  for (let i = 0; i < n; i++) {
    out[2 * i] = Math.cos(2 * Math.PI * i / n);
    out[2 * i + 1] = -Math.sin(2 * Math.PI * i / n);
  }
  const order = frequencyOrder(plan);
  for (let pos = 0; pos < n; pos++) {
    const k = 2 * Math.PI * signedBin(order[pos], n) / (n * spacing);
    const a = phasePerK2 * k * k;
    out[2 * (n + pos)] = (imaginaryTime ? Math.exp(-a) : Math.cos(a)) / n;
    out[2 * (n + pos) + 1] = imaginaryTime ? 0 : -Math.sin(a) / n;
  }
  return out;
}

// ---------------------------------------------------------------- butterflies

class Emitter {
  constructor() { this.lines = []; this.count = 0; }
  let(expression) {
    const name = `t${this.count++}`;
    this.lines.push(`  let ${name} = ${expression};`);
    return name;
  }
  add(line) { this.lines.push('  ' + line); }
}

/**
 * z * exp(i*angle) for a constant angle, using the cheapest form.
 * Constants such as sqrt(1/2) do not fit in 32 bits; always rounding them the same
 * way would leak about 1e-7 of the probability per step. So each is split into the
 * 32-bit value plus the remainder, and fma adds both before rounding once.
 */
function rotate(e, z, turns) {
  const eighth = ((Math.round(turns * 8) % 8) + 8) % 8;
  if (Math.abs(turns * 8 - Math.round(turns * 8)) < 1e-9) {
    switch (eighth) {
      case 0: return z;
      case 1: return e.let(`root_half(vec2f(${z}.x - ${z}.y, ${z}.x + ${z}.y))`);
      case 2: return e.let(`vec2f(-${z}.y, ${z}.x)`);
      case 3: return e.let(`-root_half(vec2f(${z}.x + ${z}.y, ${z}.y - ${z}.x))`);
      case 4: return e.let(`-${z}`);
      case 5: return e.let(`root_half(vec2f(${z}.y - ${z}.x, -${z}.x - ${z}.y))`);
      case 6: return e.let(`vec2f(${z}.y, -${z}.x)`);
      default: return e.let(`root_half(vec2f(${z}.x + ${z}.y, ${z}.y - ${z}.x))`);
    }
  }
  const [c, cl] = split(Math.cos(2 * Math.PI * turns)), [s, sl] = split(Math.sin(2 * Math.PI * turns));
  return e.let(`turn_by(${z}, ${c}, ${cl}, ${s}, ${sl})`);
}

/** A double as a 32-bit value and the remainder, both as WGSL literals. */
function split(x) {
  const hi = Math.fround(x), text = (v) => { const t = v.toPrecision(12); return /[.e]/.test(t) ? t : t + '.0'; };
  return [text(hi), text(x - hi)];
}
/** Straight-line DFT of radix 2, 4, 8 or 16. sign -1 is forward. */
function dft(e, x, sign) {
  switch (x.length) {
    case 1: return x;
    case 2: return [e.let(`${x[0]} + ${x[1]}`), e.let(`${x[0]} - ${x[1]}`)];
    case 4: {
      const a = e.let(`${x[0]} + ${x[2]}`), b = e.let(`${x[0]} - ${x[2]}`);
      const c = e.let(`${x[1]} + ${x[3]}`), d = rotate(e, e.let(`${x[1]} - ${x[3]}`), sign / 4);
      return [e.let(`${a} + ${c}`), e.let(`${b} + ${d}`), e.let(`${a} - ${c}`), e.let(`${b} - ${d}`)];
    }
    case 8: {
      const even = dft(e, [x[0], x[2], x[4], x[6]], sign), odd = dft(e, [x[1], x[3], x[5], x[7]], sign);
      const w = odd.map((o, k) => rotate(e, o, sign * k / 8));
      return [...even.map((a, k) => e.let(`${a} + ${w[k]}`)), ...even.map((a, k) => e.let(`${a} - ${w[k]}`))];
    }
    case 16: {
      const cols = [0, 1, 2, 3].map((b) => dft(e, [x[b], x[b + 4], x[b + 8], x[b + 12]], sign)
        .map((z, k) => rotate(e, z, sign * b * k / 16)));
      const out = new Array(16);
      for (let k1 = 0; k1 < 4; k1++) {
        dft(e, cols.map((c) => c[k1]), sign).forEach((z, k2) => { out[k1 + 4 * k2] = z; });
      }
      return out;
    }
    default: throw new Error(`radix ${x.length}`);
  }
}

/**
 * WGSL statements for one fused line pass, to be placed in a compute entry point
 * that defines `q` (thread within the line) and `row` (where this line starts in s[]).
 *   load(pos) / store(pos, value)  WGSL expressions for the grid
 *   middle(value, pos)             what to do with each frequency
 * With `forwardOnly` the pass stops after the forward transform and stores
 * frequencies at their shuffled positions.
 */
export function linePass(plan, { load, store, middle, forwardOnly = false }) {
  const { n, radices, points, perLine } = plan;
  const e = new Emitter();
  const stages = radices.length;
  const block = [n];
  for (const r of radices) block.push(block[block.length - 1] / r);

  /** Names of the grid positions one thread owns in stage s, grouped by butterfly. */
  const places = (s) => {
    const r = radices[s], M = block[s + 1], L = block[s], groups = [];
    for (let h = 0; h < points / r; h++) {
      const c = h ? `(q + ${h * perLine}u)` : 'q';
      const j = M === 1 ? '0u' : M >= n / r ? c : `(${c} % ${M}u)`;
      const start = M >= n / r ? c : M === 1 ? `${c} * ${L}u` : `(${c} / ${M}u) * ${L}u + ${c} % ${M}u`;
      const jName = `j${s}_${h}`, pName = `p${s}_${h}`;
      groups.push({ j: jName, at: (k) => (k ? `(${pName} + ${k * M}u)` : pName), jExpr: j, pExpr: start });
    }
    return groups;
  };
  const where = radices.map((_, s) => places(s));
  where.forEach((groups) => groups.forEach((g) => {
    e.add(`let ${g.j} = ${g.jExpr};`);
    e.add(`let ${g.j.replace('j', 'p')} = ${g.pExpr};`);
  }));

  const twiddle = (s, z, g, k, sign) => {
    if (k === 0 || block[s + 1] === 1) return z;
    const w = `lut[${g.j} * ${k * (n / block[s])}u]`;   // the index stays below n
    return e.let(sign < 0 ? `cmul(${z}, ${w})` : `cmulc(${z}, ${w})`);
  };
  const exchange = (from, to, regs) => {
    where[from].forEach((g, h) => regs[h].forEach((z, k) => e.add(`s[row + ${g.at(k)}] = ${z};`)));
    e.add('workgroupBarrier();');
    return where[to].map((g) => Array.from({ length: radices[to] }, (_, k) => e.let(`s[row + ${g.at(k)}]`)));
  };

  // Forward: largest blocks first.
  let regs = where[0].map((g) => Array.from({ length: radices[0] }, (_, k) => e.let(load(g.at(k)))));
  for (let s = 0; s < stages; s++) {
    regs = regs.map((x, h) => dft(e, x, -1).map((z, k) => twiddle(s, z, where[s][h], k, -1)));
    if (s < stages - 1) regs = exchange(s, s + 1, regs);
  }
  const last = where[stages - 1];
  regs = regs.map((x, h) => x.map((z, k) => e.let(middle(z, last[h].at(k)))));
  if (forwardOnly) {
    regs.forEach((x, h) => x.forEach((z, k) => e.add(store(last[h].at(k), z))));
    return e.lines.join('\n');
  }
  // Inverse: the mirror image.
  for (let s = stages - 1; s >= 0; s--) {
    regs = regs.map((x, h) => dft(e, x.map((z, k) => twiddle(s, z, where[s][h], k, 1)), 1));
    if (s > 0) regs = exchange(s, s - 1, regs);
  }
  regs.forEach((x, h) => x.forEach((z, k) => e.add(store(where[0][h].at(k), z))));
  return e.lines.join('\n');
}

export const COMPLEX = /* wgsl */`
fn cmul(a: vec2f, b: vec2f) -> vec2f { return vec2f(a.x*b.x - a.y*b.y, a.x*b.y + a.y*b.x); }
fn cmulc(a: vec2f, b: vec2f) -> vec2f { return vec2f(a.x*b.x + a.y*b.y, a.y*b.x - a.x*b.y); }
fn root_half(z: vec2f) -> vec2f { return fma(z, vec2f(0.707106769085), z * 1.21016171498e-8); }
fn turn_by(z: vec2f, c: f32, cl: f32, s: f32, sl: f32) -> vec2f {
  let w = vec2f(-z.y, z.x);
  return fma(z, vec2f(c), fma(w, vec2f(s), z * cl + w * sl));
}
`;
