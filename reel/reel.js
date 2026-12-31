/**
 * "How it was built": a vertical film, 1080 x 1920 at 60 frames per second.
 * Every moving wave in it is the real engine, stepped frame by frame; every number
 * and early picture comes from the actual work.
 */
import { Gpu } from '../app/js/gpu/device.js';
import { Stage } from '../app/js/gpu/stage.js';
import { Camera } from '../app/js/gpu/camera.js';
import { Engine } from '../app/js/engine.js';
import { Corral } from '../app/js/gpu/corral.js';
import { SurfaceView } from '../app/js/gpu/surface.js';
import { EXPERIMENTS, defaults } from '../app/js/physics/experiments.js';
import { SHAPES, snap } from '../app/js/physics/corral.js';
import { Mp4 } from '../app/js/mp4.js';
import { compose } from './music.js';

export const W = 1080, H = 1920, FPS = 60;
const INK = '#eef1f8', SOFT = '#a9b2c5', FAINT = '#6f7990', BLUE = '#4aa3ff', ROSE = '#ff5d7e', GOLD = '#ffc04d', GREEN = '#46d694', PAGE = '#06070a';
const DISPLAY = '"Segoe UI Variable Display", "Segoe UI", sans-serif', TEXT = '"Segoe UI Variable Text", "Segoe UI", sans-serif', CODE = '"Cascadia Mono", Consolas, monospace';

const clamp = (x, a = 0, b = 1) => Math.min(b, Math.max(a, x));
const span = (t, a, b) => clamp((t - a) / (b - a));
const out = (x) => (x >= 1 ? 1 : 1 - 2 ** (-10 * x));                       // quick start, soft landing
const smooth = (x) => x * x * (3 - 2 * x);
const spring = (x) => (x <= 0 ? 0 : x >= 1 ? 1 : 1 - Math.exp(-6.5 * x) * Math.cos(9 * x));
const mix = (a, b, t) => a + (b - a) * t;
const pulse = (t) => Math.exp(-7 * ((t % 0.5) / 0.5));                      // decays after every beat

// ------------------------------------------------------------------ stage

export class Film {
  static async create(canvas, facts) {
    const f = new Film();
    f.canvas = canvas;
    canvas.width = W;
    canvas.height = H;
    f.g = canvas.getContext('2d', { alpha: false });
    f.facts = facts;
    f.gl = document.createElement('canvas');
    f.gpu = await Gpu.open();
    f.stage = await Stage.create(f.gpu, f.gl);
    f.stage.resize(W, H);
    f.camera = new Camera();
    f.engine = await Engine.create(f.gpu, f.stage, f.camera);
    f.engine.look.frame = true;
    f.corral = await Corral.create(f.gpu);
    f.metal = await SurfaceView.create(f.gpu, f.stage, { view: f.corral.view, size: [1024, 1024] });
    f.images = {};
    await Promise.all(facts.images.map(async (name) => { const i = new Image(); i.src = `assets/${name}.jpg`; await i.decode(); f.images[name] = i; }));
    f.code = (await (await fetch('../app/js/gpu/fft.js')).text()).split('\n').slice(76, 260);
    f.icon = new Image();
    f.icon.src = facts.icon;
    await f.icon.decode();
    f.scenes = scenes(f);
    f.length = f.scenes[f.scenes.length - 1].end;
    return f;
  }

  /** Load an experiment and run it up to a starting moment. */
  async load(id, dims, { from = 0, values = {}, look = {}, paths = false } = {}) {
    const x = EXPERIMENTS.find((e) => e.id === id), e = this.engine;
    e.paths.on = paths;
    await e.load(x, dims, { ...defaults(x, dims), ...values });
    Object.assign(e.look, look);
    e.refreshLines();
    this.stage.fade = 1;
    const dt = e.setup.dt;
    for (let left = Math.round((from - e.solver.time) / dt); left > 0;) { const n = Math.min(left, paths ? 4 : 24); e._draw(n); left -= n; await this.gpu.queue.onSubmittedWorkDone(); }
    await new Promise((r) => setTimeout(r, 30));
  }

  /** Advance the wave and paint it over the whole frame. */
  wave(steps, pose, { shade = 0, offset = [0, 0] } = {}) {
    this.camera.offset = offset;
    this.camera.pose(pose, true);
    this.engine._draw(steps);
    this.g.drawImage(this.gl, 0, 0, W, H);
    if (shade) this.dim(shade);
  }

  dim(a) { this.g.fillStyle = `rgba(4,5,8,${a})`; this.g.fillRect(0, 0, W, H); }

  text(s, x, y, size, { colour = INK, weight = 600, align = 'left', font = DISPLAY, alpha = 1, spacing = size > 60 ? -size * 0.018 : 0, shadow = 0 } = {}) {
    const { g } = this;
    if (alpha <= 0) return;
    g.save();
    g.globalAlpha *= alpha;
    g.font = `${weight} ${size}px ${font}`;
    g.letterSpacing = `${spacing}px`;
    g.textAlign = align;
    g.textBaseline = 'alphabetic';
    if (shadow) { g.shadowColor = 'rgba(0,0,0,0.9)'; g.shadowBlur = shadow; }
    g.fillStyle = colour;
    g.fillText(s, x, y);
    g.restore();
  }

  /** Lines that rise into place one after another; t is seconds since they start. */
  rise(lines, x, y, size, t, { gap = 1.12, stagger = 0.11, leave = 1e9, ...style } = {}) {
    const { g } = this;
    lines.forEach((s, i) => {
      const p = out(span(t, i * stagger, i * stagger + 0.6)), q = smooth(span(t, leave, leave + 0.25));
      if (p <= 0 || q >= 1) return;
      const base = y + i * size * gap;
      g.save();
      g.beginPath();
      g.rect(0, base - size * 1.05, W, size * 1.36);
      g.clip();
      this.text(s, x, base + (1 - p) * size * 1.15 - q * size * 0.5, size, { alpha: 1 - q, shadow: 26, ...style, colour: Array.isArray(style.colour) ? style.colour[i] : style.colour });
      g.restore();
    });
  }

  panel(x, y, w, h, { r = 26, fill = 'rgba(15,18,26,0.92)', stroke = 'rgba(255,255,255,0.10)' } = {}) {
    const { g } = this;
    g.beginPath();
    g.roundRect(x, y, w, h, r);
    if (fill) { g.fillStyle = fill; g.fill(); }
    if (stroke) { g.strokeStyle = stroke; g.lineWidth = 2; g.stroke(); }
  }

  backdrop(t, tint = '18,40,86') {
    const { g } = this;
    g.fillStyle = PAGE;
    g.fillRect(0, 0, W, H);
    const r = g.createRadialGradient(W * (0.5 + 0.18 * Math.sin(t * 0.5)), H * 0.36, 60, W / 2, H * 0.42, 1250);
    r.addColorStop(0, `rgba(${tint},${0.62 + 0.16 * pulse(t)})`);
    r.addColorStop(1, `rgba(${tint},0)`);
    g.fillStyle = r;
    g.fillRect(0, 0, W, H);
    g.strokeStyle = 'rgba(140,165,220,0.055)';
    g.lineWidth = 2;
    const move = (t * 26) % 120;
    for (let x = -120 + move; x < W + 120; x += 120) { g.beginPath(); g.moveTo(x, 0); g.lineTo(x, H); g.stroke(); }
    for (let y = -120 + move; y < H + 120; y += 120) { g.beginPath(); g.moveTo(0, y); g.lineTo(W, y); g.stroke(); }
  }

  /** Step heading with its number, and the progress bars along the top. */
  heading(n, lines, t) {
    const k = out(span(t, 0, 0.5));
    this.text(String(n).padStart(2, '0'), 72 - 40 * (1 - k), 262, 46, { colour: GOLD, weight: 700, alpha: k, font: CODE, spacing: 0, shadow: 18 });
    this.rise(lines, 72, 366, 96, t - 0.04, {});
  }

  bars(time) {
    const steps = this.scenes.filter((s) => s.step), { g } = this, gap = 10, w = (W - 144 - gap * (steps.length - 1)) / steps.length;
    if (time < steps[0].start) return;
    steps.forEach((s, i) => {
      const x = 72 + i * (w + gap);
      g.fillStyle = 'rgba(255,255,255,0.20)';
      g.beginPath(); g.roundRect(x, 118, w, 7, 4); g.fill();
      const p = span(time, s.start, s.chapterEnd ?? s.end);
      if (p > 0) { g.fillStyle = INK; g.beginPath(); g.roundRect(x, 118, Math.max(7, w * p), 7, 4); g.fill(); }
    });
  }

  /** Paint the film at a moment in time. */
  async frame(time) {
    const s = this.scenes.find((q) => time < q.end) ?? this.scenes[this.scenes.length - 1], t = time - s.start;
    if (this.current !== s) { this.current = s; if (s.prepare) await s.prepare(); }
    this.g.globalAlpha = 1;
    this.g.setTransform(1, 0, 0, 1, 0, 0);
    await s.draw(t, time);
    this.bars(time);
    // A short flash of light on every cut between chapters.
    if (s.flash !== false && t < 0.18 && time > 0.5) { this.g.fillStyle = `rgba(200,220,255,${0.32 * (1 - t / 0.18)})`; this.g.fillRect(0, 0, W, H); }
  }
}

// ------------------------------------------------------------------ scenes

function scenes(f) {
  const { g, engine: e, facts } = f, list = [];
  let clock = 0;
  const scene = (seconds, o) => { list.push({ start: clock, end: clock += seconds, ...o }); };

  // --- the hook
  scene(4, {
    prepare: () => f.load('barrier', 3, { from: 0.25, look: { bright: 17 } }),
    draw(t) {
      const p = smooth(span(t, 0, 4));
      f.wave(4, { yaw: mix(-0.52, -0.74, p), pitch: 0.25, distance: mix(4.5, 3.9, p), target: [mix(-0.12, 0.12, p), 0, 0] }, { offset: [0, -0.16] });
      f.rise(['This electron can’t', 'climb the wall.'], 72, 1430, 104, t - 0.15, { leave: 1.75 });
      f.rise(['1 time in 4,', 'it gets through', 'anyway.'], 72, 1390, 104, t - 2.05, { colour: [GOLD, INK, INK] });
    },
  });
  scene(2, {
    flash: true,
    draw(t) {
      f.wave(3, { yaw: -0.74 - t * 0.05, pitch: 0.25, distance: 3.9 - t * 0.12, target: [0.12, 0, 0] }, { shade: 0.72, offset: [0, -0.16] });
      f.rise(['You asked for a', 'quantum', 'tunneling lab.'], 72, 760, 118, t);
      f.rise(['Here’s how I built it.'], 72, 1180, 62, t - 0.5, { colour: BLUE });
    },
  });

  // --- 1
  scene(3, {
    step: 1,
    draw(t, time) {
      f.backdrop(time);
      f.heading(1, ['Check the', 'computer'], t);
      const rows = [['the chip apps get by default', facts.slow, ROSE, 0.45], ['the RTX 3050, switched on', facts.fast, BLUE, 0.95]];
      rows.forEach(([name, v, colour, at], i) => {
        const p = out(span(t, at, at + 0.9)), y = 830 + i * 270;
        f.text(name, 72, y, 42, { colour: SOFT, font: TEXT, weight: 500, alpha: p });
        g.fillStyle = 'rgba(255,255,255,0.07)'; g.beginPath(); g.roundRect(72, y + 30, W - 144, 104, 18); g.fill();
        g.fillStyle = colour; g.beginPath(); g.roundRect(72, y + 30, Math.max(36, (W - 144) * v / facts.fast * p), 104, 18); g.fill();
        f.text(`${Math.round(v * p)} GB/s`, 104, y + 100, 54, { weight: 700, colour: PAGE, alpha: p, spacing: 0 });
      });
      const k = spring(span(t, 1.5, 2.2));
      g.save(); g.translate(72, 1530); g.scale(0.6 + 0.4 * k, 0.6 + 0.4 * k);
      f.text('3× faster', 0, 0, 150, { colour: GOLD, weight: 700, alpha: clamp(k * 1.5) });
      g.restore();
      f.text('with one hidden switch', 78, 1600, 44, { colour: SOFT, font: TEXT, weight: 500, alpha: span(t, 1.75, 2.1) });
    },
  });

  // --- 2
  scene(4, {
    step: 2,
    draw(t, time) {
      f.backdrop(time);
      // Real source code of the engine, scrolling behind the equation.
      g.save();
      g.beginPath(); g.rect(0, 640, W, 900); g.clip();
      const top = 660 - t * 205;
      f.code.forEach((s, i) => {
        const y = top + i * 41;
        if (y < 600 || y > 1580) return;
        const note = /^\s*(\/\/|\*|\/\*)/.test(s), word = /^\s*(const|let|for|return|case|function|export|class|if)\b/.test(s);
        const edge = Math.min(span(y, 640, 790), 1 - span(y, 1380, 1540));
        f.text(s.slice(0, 78), 72, y, 27, { font: CODE, weight: 400, spacing: 0, colour: note ? '#5f7696' : word ? '#9cc4ff' : '#c9d2e4', alpha: 0.78 * edge });
      });
      g.restore();
      f.heading(2, ['Write the', 'quantum engine'], t);
      const k = out(span(t, 0.35, 1));
      f.panel(54, 1000 + 40 * (1 - k), W - 108, 214, { fill: `rgba(9,12,18,${0.95 * k})`, stroke: `rgba(120,170,255,${0.34 * k})` });
      f.text('iħ ∂ψ/∂t  =  −(ħ²/2m) ∇²ψ  +  Vψ', W / 2, 1100 + 40 * (1 - k), 58, { align: 'center', font: '"Cambria Math", Cambria, serif', weight: 400, spacing: 0, alpha: k });
      f.text('Schrödinger’s equation, solved on the graphics card', W / 2, 1170 + 40 * (1 - k), 33, { align: 'center', font: TEXT, weight: 500, colour: SOFT, alpha: k });
      const n = out(span(t, 1.1, 2.6));
      f.text(`${(facts.rate * n).toFixed(1)} billion`, 72, 1690, 150, { colour: BLUE, weight: 700, alpha: span(t, 1.1, 1.3), shadow: 30 });
      f.text('grid cells every second', 78, 1762, 46, { font: TEXT, weight: 500, colour: SOFT, alpha: span(t, 1.3, 1.6) });
    },
  });

  // --- 3
  scene(4, {
    step: 3,
    draw(t, time) {
      f.backdrop(time, '12,58,52');
      f.heading(3, ['Test it against', 'exact theory'], t);
      f.text('simulated', 738, 640, 32, { font: TEXT, weight: 500, colour: FAINT, align: 'right', alpha: span(t, 0.3, 0.6) });
      f.text('exact', 930, 640, 32, { font: TEXT, weight: 500, colour: FAINT, align: 'right', alpha: span(t, 0.3, 0.6) });
      facts.tests.forEach(([name, got, want], i) => {
        const p = out(span(t, 0.5 + i * 0.25, 0.95 + i * 0.25)), y = 726 + i * 112;
        if (p <= 0) return;
        g.globalAlpha = p;
        f.panel(54, y - 62, W - 108, 94, { r: 18, fill: 'rgba(14,18,25,0.86)', stroke: 'rgba(255,255,255,0.07)' });
        f.text(name, 88 - 30 * (1 - p), y, 37, { font: TEXT, weight: 600 });
        f.text(got, 738, y, 37, { font: TEXT, weight: 600, colour: BLUE, align: 'right', spacing: 0 });
        f.text(want, 930, y, 37, { font: TEXT, weight: 500, colour: SOFT, align: 'right', spacing: 0 });
        const k = spring(span(t, 0.62 + i * 0.25, 1.15 + i * 0.25));
        g.strokeStyle = GREEN; g.lineWidth = 7; g.lineCap = g.lineJoin = 'round';
        g.beginPath(); g.moveTo(962, y - 14); g.lineTo(962 + 13 * clamp(k * 2), y - 14 + 13 * clamp(k * 2)); if (k > 0.5) g.lineTo(975 + 27 * clamp(k * 2 - 1), y - 1 - 30 * clamp(k * 2 - 1)); g.stroke();
        g.globalAlpha = 1;
      });
      const k = spring(span(t, 2.65, 3.3));
      f.text(`${facts.physics} of ${facts.physics} pass`, 72, 1700, 118, { colour: GREEN, weight: 700, alpha: clamp(k * 1.6) });
    },
  });

  // --- 4
  scene(4.5, {
    step: 4,
    draw(t, time) {
      f.backdrop(time, '84,20,38');
      f.heading(4, ['Find the bugs'], t);
      const each = 1.5, i = Math.min(2, Math.floor(t / each)), u = t - i * each, p = out(span(u, 0, 0.45)), fixed = spring(span(u, 0.72, 1.15));
      const [title, why, shot, wrong, right] = facts.bugs[i];
      g.save();
      g.translate(W / 2 + 190 * (1 - p), 1010);
      g.rotate((1 - p) * 0.09 - 0.012 + 0.012 * p);
      g.globalAlpha = clamp(p * 1.4);
      f.panel(-486, -430, 972, 900, { r: 34, fill: '#10141d', stroke: fixed > 0.4 ? 'rgba(70,214,148,0.75)' : 'rgba(255,93,126,0.65)' });
      if (shot) {
        const im = f.images[shot];
        g.save(); g.beginPath(); g.roundRect(-452, -396, 904, 500, 22); g.clip();
        const z = 1.02 + 0.05 * u; g.drawImage(im, -452 * z, -396 - 10 * z, 904 * z, 904 * z * im.height / im.width);
        g.restore();
      } else {
        f.text(wrong, 0, -190, 170, { align: 'center', weight: 700, colour: fixed > 0.4 ? FAINT : ROSE });
        if (fixed > 0.4) { g.strokeStyle = ROSE; g.lineWidth = 9; g.beginPath(); g.moveTo(-250, -245); g.lineTo(-250 + 500 * clamp(fixed), -245); g.stroke(); }
        f.text(right, 0, 30, 170, { align: 'center', weight: 700, colour: GREEN, alpha: clamp(fixed * 1.3) });
      }
      f.text(title, -446, 210, 56, { weight: 650 });
      why.forEach((line, n) => f.text(line, -446, 282 + n * 52, 38, { font: TEXT, weight: 500, colour: SOFT }));
      g.save(); g.translate(330, 418); g.scale(Math.max(0.01, fixed), Math.max(0.01, fixed)); g.rotate(-0.06);
      f.panel(-108, -50, 216, 88, { r: 16, fill: GREEN, stroke: null });
      f.text('fixed', 0, 12, 52, { align: 'center', colour: PAGE, weight: 700 });
      g.restore();
      g.restore();
    },
  });

  // --- 5: early attempts, one per beat, then the real thing
  scene(3, {
    step: 5,
    draw(t, time) {
      f.backdrop(time);
      const n = facts.looks.length, each = 3 / n, i = Math.min(n - 1, Math.floor(t / each)), u = t - i * each;
      for (let k = Math.max(0, i - 2); k <= i; k++) {
        const im = f.images[facts.looks[k]], p = k === i ? out(span(u, 0, 0.3)) : 1, age = i - k, w = 1000 - age * 64, h = w * im.height / im.width;
        g.save();
        g.globalAlpha = p * (1 - age * 0.34);
        g.translate(W / 2, 1010 - age * 84 + (1 - p) * 260);
        g.beginPath(); g.roundRect(-w / 2, -h / 2, w, h, 26); g.clip();
        g.drawImage(im, -w / 2, -h / 2, w, h);
        if (age) { g.fillStyle = 'rgba(4,5,8,0.42)'; g.fillRect(-w / 2, -h / 2, w, h); }
        g.restore();
      }
      f.heading(5, ['Make it', 'beautiful'], t);
      f.text(`attempt ${i + 1}`, W / 2, 1440, 62, { align: 'center', colour: GOLD, weight: 650 });
    },
  });
  scene(3.5, {
    prepare: () => f.load('barrier', 2, { from: 1.9, paths: true, look: { bright: 1.35 } }),
    draw(t) {
      f.wave(4, { yaw: -0.72 - 0.05 * t, pitch: 0.42, distance: 3.75 - 0.2 * t, target: [0.02, 0, 0] }, { offset: [0, -0.06] });
      f.rise(['Final.'], 72, 366, 112, t - 0.05, { colour: GOLD });
      f.rise(['Each strand is one possible path.', 'Gold ones made it through.'], 72, 1610, 50, t - 0.35, { font: TEXT, weight: 550, colour: [INK, GOLD], gap: 1.3 });
    },
  });

  // --- 6: six of the nine, on the beat
  const clips = [
    ['Attoclock', 'Does tunneling take time?', 'atto', 2, { from: 3.05, steps: 13, pose: { yaw: -0.5, pitch: 0.82, distance: 4.0 }, spin: -0.12 }],
    ['Resonance', 'Two walls let more through than one', 'resonant', 2, { from: 11, steps: 30, pose: { yaw: -0.86, pitch: 0.46, distance: 4.3 }, spin: -0.07, look: { bright: 3.4, floor: 0.025, height: 0.2 } }],
    ['Alpha decay', 'Why uranium is radioactive', 'alpha', 2, { from: 3.4, steps: 13, pose: { yaw: -0.5, pitch: 0.72, distance: 4.1 }, spin: 0.12 }],
    ['Two electrons', 'Identical particles avoid each other', 'pair', 2, { from: 1.3, steps: 9, pose: { yaw: -0.785, pitch: 0.74, distance: 4.6 }, spin: 0.08 }],
    ['Microscope tip', 'How we see single atoms', 'tip', 3, { from: 1.35, steps: 5, pose: { yaw: -0.66, pitch: 0.24, distance: 4.5, target: [0.02, 0, 0] }, spin: 0.07 }],
    ['Double well', 'The heartbeat of a quantum bit', 'wells', 3, { from: 0.4, steps: 44, pose: { yaw: -0.5, pitch: 0.2, distance: 5.6 }, spin: 0.14, look: { bright: 13 } }],
  ];
  clips.forEach(([name, line, id, dims, o], i) => scene(1.5, {
    step: i === 0 ? 6 : undefined, group: 6,
    prepare: () => f.load(id, dims, { from: o.from, look: o.look }),
    draw(t) {
      f.wave(o.steps, { ...o.pose, target: o.pose.target ?? [0, 0, 0], yaw: o.pose.yaw + o.spin * t, distance: o.pose.distance * (1 - 0.035 * t) }, { offset: [0, -0.02] });
      if (i === 0) f.heading(6, ['Nine', 'experiments'], t);
      f.rise([name], 72, 1560, 108, t, {});
      f.rise([line], 72, 1636, 48, t - 0.1, { font: TEXT, weight: 550, colour: SOFT });
    },
  }));

  // --- 7
  scene(4, {
    step: 7,
    prepare() { f.atoms = SHAPES.circle.make(48, 7.13).map(snap); },
    async draw(t) {
      // The ring closes atom by atom, then the electrons ripple out from the tip.
      const n = Math.round(48 * out(span(t, 0.05, 1.5))), waves = t > 2.35, enc = f.gpu.device.createCommandEncoder(), R = 0.86;
      if (n !== f.ring || waves !== f.rippling) {
        f.ring = n; f.rippling = waves;
        f.corral.update({ atoms: f.atoms.slice(0, n), energy: 0.01, dark: 1, tip: [0, 0], waves });
      }
      f.corral.encode(enc, { view: 21, tip: [0, 0], waves, clock: t * 5, relief: 0.034, bump: 0.1, grabbed: -1, glow: 0 });
      f.camera.offset = [0, -0.02];
      f.camera.pose({ yaw: -0.6 + 0.22 * t, pitch: mix(0.95, 0.58, smooth(span(t, 0, 2.6))), distance: mix(4.4, 3.45, smooth(span(t, 0, 4))), target: [0, 0, 0] }, true);
      f.stage.fade = 1;
      f.stage.begin(f.camera, { box: [R, 0.16, R, 2 * R / 1024], look: [1, 0.05, 0, 0], mode: [0, 0, 1, 0], scale: [0.5, 1, 1, 0], cut: [0, 0, 0, 0], extra: [0, R / 10.5, 0, 1] });
      f.metal.draw(enc, { walls: false });
      f.stage.finish(enc);
      f.gpu.submit(enc);
      g.drawImage(f.gl, 0, 0, W, H);
      f.heading(7, ['Move single', 'atoms'], t);
      f.rise([waves ? 'Electron waves, trapped by 48 atoms' : `${n} iron atoms on copper`], 72, 1660, 52, waves ? t - 2.35 : t - 0.2, { font: TEXT, weight: 550 });
    },
  });

  // --- 8
  scene(4, {
    step: 8,
    draw(t, time) {
      f.backdrop(time);
      const shots = facts.screens, each = 4 / shots.length, i = Math.min(shots.length - 1, Math.floor(t / each)), u = t - i * each;
      const shot = (k, at, alpha) => {                     // one screenshot, zooming towards its point of interest
        const [name, , fx, fy, zoom] = shots[k], im = f.images[name], z = smooth(span(at, 0.3, each)), w = 1000 * mix(1, zoom, z), h = w * im.height / im.width;
        const boxH = mix(1000 * im.height / im.width, 860, z), cx = 540 - (mix(0.5, fx, z) - 0.5) * (w - 1000), cy = 1000 - (mix(0.5, fy, z) - 0.5) * Math.max(0, h - boxH);
        g.save();
        g.globalAlpha = alpha;
        g.beginPath(); g.roundRect(40, 1000 - boxH / 2, 1000, boxH, 26);
        g.save(); g.clip(); g.drawImage(im, cx - w / 2, cy - h / 2, w, h); g.restore();
        g.strokeStyle = 'rgba(255,255,255,0.16)'; g.lineWidth = 2; g.stroke();
        g.restore();
      };
      const p = smooth(span(u, 0, 0.22));
      if (i && p < 1) shot(i - 1, each, 1);
      shot(i, u, p);
      f.heading(8, ['Build a real', 'laboratory'], t);
      f.rise([shots[i][1]], 72, 1600, 54, u, { font: TEXT, weight: 600 });
    },
  });

  // --- 9
  scene(3, {
    step: 9,
    draw(t, time) {
      f.backdrop(time, '12,58,52');
      f.heading(9, ['Press every', 'button'], t);
      const n = facts.app, done = Math.round(n * smooth(span(t, 0.3, 2.1))), cols = 12, size = 66, step = 78, x0 = (W - cols * step + step - size) / 2;
      for (let i = 0; i < n; i++) {
        const x = x0 + (i % cols) * step, y = 640 + Math.floor(i / cols) * step, on = i < done, fresh = clamp(1 - (done - i) / 7);
        g.fillStyle = on ? GREEN : 'rgba(255,255,255,0.07)';
        g.globalAlpha = on ? 0.62 + 0.38 * fresh : 1;
        g.beginPath(); g.roundRect(x - 5 * fresh * on, y - 5 * fresh * on, size + 10 * fresh * on, size + 10 * fresh * on, 14); g.fill();
      }
      g.globalAlpha = 1;
      f.text(String(done), 72, 1640, 210, { colour: GREEN, weight: 700, spacing: -6 });
      f.text('hands-on checks, real clicks and drags', 78, 1716, 46, { font: TEXT, weight: 550, colour: SOFT });
    },
  });

  // --- 10
  scene(4.5, {
    step: 10,
    prepare: () => f.load('barrier', 3, { from: 0.1, look: { bright: 15 } }),
    draw(t) {
      f.wave(4, { yaw: -0.7 - 0.06 * t, pitch: 0.25, distance: 4.4, target: [0, 0, 0] }, { shade: 0.74, offset: [0, 0.42] });
      f.heading(10, ['Pack it into', 'one file'], t);
      const k = spring(span(t, 0.4, 1.2)), s = 330 * k, fade = 1 - smooth(span(t, 4.05, 4.45));
      g.save(); g.shadowColor = 'rgba(74,163,255,0.55)'; g.shadowBlur = 90 + 30 * pulse(t);
      if (s > 1) g.drawImage(f.icon, W / 2 - s / 2, 800 - s / 2, s, s);
      g.restore();
      f.text('Quantum Tunneling Lab', W / 2, 1100, 82, { align: 'center', weight: 700, alpha: out(span(t, 0.8, 1.4)), shadow: 30 });
      f.text(`one program, ${facts.size}, nothing to install`, W / 2, 1172, 44, { align: 'center', font: TEXT, weight: 550, colour: SOFT, alpha: out(span(t, 1.05, 1.6)), shadow: 20 });
      const p = out(span(t, 1.7, 2.3));
      g.save(); g.globalAlpha = p; g.translate(W / 2, 1376 + 40 * (1 - p));
      f.panel(-330, -72, 660, 128, { r: 64, fill: INK, stroke: null });
      f.text('It’s on your Desktop', 0, 14, 52, { align: 'center', colour: PAGE, weight: 700, spacing: -0.5 });
      g.restore();
      if (fade < 1) f.dim(1 - fade);
    },
  });
  // Later clips of chapter 6 count towards its progress bar.
  const six = list.filter((s) => s.group === 6);
  six[0].chapterEnd = six[six.length - 1].end;
  const five = list.findIndex((s) => s.step === 5);
  list[five].chapterEnd = list[five + 1].end;
  return list;
}

// ----------------------------------------------------------------- filming

/** Render the whole film to an MP4 blob; progress(fraction) is called as it goes. */
export async function film(movie, progress = () => {}, { from = 0, to = movie.length, bitrate = 9e6 } = {}) {
  const at = (step) => movie.scenes.find((s) => s.step === step).start, tests = at(3), spent = movie.spent = { music: 0, draw: 0, gpu: 0, encode: 0 };
  let mark = performance.now();
  const lap = (name) => { const now = performance.now(); spent[name] += now - mark; mark = now; };
  const music = compose(movie.length, {                                       // plays on its own thread beside the pictures
    drops: [4, at(5) + 0.5, at(6), at(10)],          // all on even seconds, where the bars start
    hits: movie.scenes.slice(2).map((s) => s.start),
    ticks: movie.facts.tests.map((_, i) => [tests + 0.62 + i * 0.25, [0, 3, 7, 10, 12, 15, 19][i % 7]]),
  });
  const mp4 = new Mp4(), voice = [], pictures = [];
  let failure = null;
  const video = new VideoEncoder({
    error: (e) => { failure = e; },
    output: (chunk, meta) => pictures.push([chunk, meta]),
  });
  video.configure({ codec: 'avc1.640033', width: W, height: H, bitrate, framerate: FPS, latencyMode: 'quality', hardwareAcceleration: 'prefer-hardware', avc: { format: 'avc' } });
  const frames = Math.round((to - from) * FPS);
  for (let i = 0; i < frames; i++) {
    lap('encode');
    await movie.frame(from + i / FPS);
    lap('draw');
    await movie.gpu.queue.onSubmittedWorkDone();
    lap('gpu');
    const picture = new VideoFrame(movie.canvas, { timestamp: Math.round(i / FPS * 1e6), duration: Math.round(1e6 / FPS) });
    video.encode(picture, { keyFrame: i % 120 === 0 });
    picture.close();
    while (video.encodeQueueSize > 4) await new Promise((r) => setTimeout(r, 2));
    if (failure) throw failure;
    if (i % 15 === 0) progress(i / frames);
  }
  await video.flush();
  lap('encode');
  const sound = await music;
  lap('music');
  const audio = new AudioEncoder({ output: (chunk, meta) => voice.push([chunk, meta]), error: (e) => { failure = e; } });
  audio.configure({ codec: 'mp4a.40.2', sampleRate: sound.sampleRate, numberOfChannels: 2, bitrate: 192000 });
  const left = sound.getChannelData(0), right = sound.getChannelData(1), first = Math.round(from * sound.sampleRate), last = Math.round(to * sound.sampleRate);
  for (let i = first; i < last; i += 1024) {
    const n = Math.min(1024, last - i), data = new Float32Array(2 * n);
    data.set(left.subarray(i, i + n), 0);
    data.set(right.subarray(i, i + n), n);
    const a = new AudioData({ format: 'f32-planar', sampleRate: sound.sampleRate, numberOfFrames: n, numberOfChannels: 2, timestamp: Math.round((i - first) / sound.sampleRate * 1e6), data });
    audio.encode(a);
    a.close();
  }
  await audio.flush();
  if (failure) throw failure;
  let heard = 0;
  for (const [chunk, meta] of pictures) {                                     // keep each sound beside its picture
    while (heard < voice.length && voice[heard][0].timestamp <= chunk.timestamp) mp4.addAudio(...voice[heard++]);
    mp4.addVideo(chunk, meta, 1e6 / FPS);
  }
  while (heard < voice.length) mp4.addAudio(...voice[heard++]);
  progress(1);
  return mp4.finish();
}
