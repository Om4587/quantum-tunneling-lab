/**
 * A small chart: crisp lines on a dark surface, direct labels, a crosshair that
 * reads out values, and draggable handles for charts that double as controls.
 */
import { h, number } from './dom.js';

export const INK = {
  ink: '#e8ebf2', ink2: '#9aa3b5', ink3: '#667085', grid: 'rgba(255,255,255,0.055)', axis: 'rgba(255,255,255,0.16)',
  through: '#2f8fef', back: '#db3c60', energy: '#c2911a', wall: '#a3a9c9', surface: '#0c0e13',
};
const FONT = '11px "Segoe UI Variable Text", "Segoe UI", sans-serif';

function ticks(a, b, count) {
  const raw = (b - a) / Math.max(1, count), p = 10 ** Math.floor(Math.log10(raw)), m = raw / p;
  const step = (m < 1.5 ? 1 : m < 3.5 ? 2 : m < 7.5 ? 5 : 10) * p, out = [];
  for (let v = Math.ceil(a / step - 1e-9) * step; v <= b + 1e-9 * step; v += step) out.push(Math.abs(v) < step * 1e-6 ? 0 : v);
  return { list: out, digits: Math.max(0, -Math.floor(Math.log10(step) + 1e-9)) };
}
const SUP = '⁰¹²³⁴⁵⁶⁷⁸⁹';
const decade = (n) => '10' + (n < 0 ? '⁻' : '') + [...String(Math.abs(n))].map((c) => SUP[c]).join('');

export class Chart {
  /**
   * options: x: { label, range }, y: { label, range, log, percent }, tip(x) -> [[label, text, colour]…]
   */
  constructor(options = {}) {
    this.options = options;
    this.canvas = h('canvas');
    this.tip = h('div.tip');
    this.root = h('div.plot', this.canvas, this.tip);
    this.g = this.canvas.getContext('2d');
    this.series = [];
    this.handles = [];
    this.pad = { left: 44, right: 14, top: 10, bottom: 30, ...options.pad };
    this.hover = null;
    this.width = this.height = 0;
    new ResizeObserver(() => { this._size(); this.draw(); }).observe(this.root);
    this.canvas.addEventListener('pointermove', (e) => this._move(e));
    this.canvas.addEventListener('pointerdown', (e) => this._down(e));
    // While something is dragged the scales must hold still; owners rescale on release.
    const release = () => { if (this.dragging) { this.dragging = null; this.options.released?.(); } };
    this.canvas.addEventListener('pointerup', release);
    this.canvas.addEventListener('pointercancel', release);
    this.canvas.addEventListener('pointerleave', () => { if (!this.dragging) { this.hover = null; this.tip.className = 'tip'; this.draw(); } });
  }

  _size() {
    const r = this.root.getBoundingClientRect(), d = window.devicePixelRatio || 1;
    this.width = Math.max(40, r.width);
    this.height = Math.max(40, r.height);
    this.canvas.width = Math.round(this.width * d);
    this.canvas.height = Math.round(this.height * d);
    this.ratio = d;
  }

  get inner() {
    const { left, right, top, bottom } = this.pad;
    return { x: left, y: top, w: this.width - left - right, h: this.height - top - bottom };
  }

  // ---- scales
  px(x) { const { x: a, w } = this.inner, [lo, hi] = this.options.x.range; return a + (x - lo) / (hi - lo) * w; }
  ix(p) { const { x: a, w } = this.inner, [lo, hi] = this.options.x.range; return lo + (p - a) / w * (hi - lo); }
  py(y) {
    const { y: a, h: n } = this.inner, { range: [lo, hi], log } = this.options.y;
    if (log) return a + n - (Math.log10(Math.max(y, 1e-300)) - Math.log10(lo)) / (Math.log10(hi) - Math.log10(lo)) * n;
    return a + n - (y - lo) / (hi - lo) * n;
  }
  iy(p) { const { y: a, h: n } = this.inner, [lo, hi] = this.options.y.range; return lo + (a + n - p) / n * (hi - lo); }

  /** series: { points: [[x, y]…], colour, width, dash, fill, base, dots, label, labelAt } */
  set({ series, x, y, handles, marks, note }) {
    if (series) this.series = series.filter(Boolean);
    if (x) Object.assign(this.options.x, x);
    if (y) Object.assign(this.options.y, y);
    if (handles) this.handles = handles;
    if (marks) this.marks = marks;
    if (note !== undefined) this.note = note;
    this.draw();
  }

  draw() {
    if (!this.ratio) { this._size(); if (!this.root.isConnected) return; }
    const { g, width, height, ratio } = this, box = this.inner;
    if (box.w < 20 || box.h < 20) return;
    g.setTransform(ratio, 0, 0, ratio, 0, 0);
    g.clearRect(0, 0, width, height);
    g.font = FONT;
    g.lineCap = g.lineJoin = 'round';
    this._axes(box);
    g.save();
    g.beginPath();
    g.rect(box.x, box.y - 6, box.w + 1, box.h + 7);
    g.clip();
    for (const s of this.series) this._line(s, box);
    for (const m of this.marks ?? []) this._mark(m, box);
    g.restore();
    this._labels(box);
    this._crosshair(box);
    if (this.note) {
      g.fillStyle = INK.ink3;
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(this.note, box.x + box.w / 2, box.y + box.h / 2);
    }
  }

  _axes(box) {
    const { g } = this, { x, y } = this.options;
    g.lineWidth = 1;
    g.textBaseline = 'middle';
    g.textAlign = 'right';
    if (y.log) {
      const lo = Math.ceil(Math.log10(y.range[0]) - 1e-9), hi = Math.floor(Math.log10(y.range[1]) + 1e-9);
      const every = Math.max(1, Math.ceil((hi - lo) / Math.max(2, box.h / 26)));
      for (let n = hi; n >= lo; n -= every) this._gridY(10 ** n, y.percent && n >= -4 ? `${+(10 ** (n + 2)).toPrecision(1)}%` : decade(n), box);
    } else if (!y.hidden) {
      const t = ticks(...y.range, box.h / 32);
      for (const v of t.list) this._gridY(v, y.percent ? `${Math.round(v * 100)}%` : v.toFixed(t.digits), box);
    }
    g.textAlign = 'center';
    g.textBaseline = 'top';
    const t = ticks(...x.range, box.w / 62);
    for (const v of t.list) {
      const p = Math.round(this.px(v)) + 0.5;
      g.strokeStyle = INK.axis;
      g.beginPath();
      g.moveTo(p, box.y + box.h);
      g.lineTo(p, box.y + box.h + 3);
      g.stroke();
      g.fillStyle = INK.ink3;
      g.fillText(v.toFixed(t.digits), p, box.y + box.h + 5);
    }
    g.strokeStyle = INK.axis;
    g.beginPath();
    g.moveTo(box.x, Math.round(box.y + box.h) + 0.5);
    g.lineTo(box.x + box.w, Math.round(box.y + box.h) + 0.5);
    g.stroke();
    if (x.label) {
      g.fillStyle = INK.ink3;
      g.textAlign = 'right';
      g.textBaseline = 'bottom';
      g.fillText(x.label, box.x + box.w, this.height - 1);
    }
  }

  _gridY(v, label, box) {
    const { g } = this, p = Math.round(this.py(v)) + 0.5;
    if (p < box.y - 2 || p > box.y + box.h + 1) return;
    g.strokeStyle = INK.grid;
    g.beginPath();
    g.moveTo(box.x, p);
    g.lineTo(box.x + box.w, p);
    g.stroke();
    g.fillStyle = INK.ink3;
    g.fillText(label, box.x - 7, p);
  }

  _line(s, box) {
    const { g } = this, pts = s.points;
    if (!pts || !pts.length) return;
    g.globalAlpha = s.alpha ?? 1;
    if (s.dots) {
      const r = s.size ?? 2.6;
      for (const [x, y] of pts) {
        const p = this.px(x), q = this.py(y);
        g.fillStyle = INK.surface;
        g.beginPath();
        g.arc(p, q, r + 1.4, 0, 7);
        g.fill();
        g.fillStyle = s.colour;
        g.beginPath();
        g.arc(p, q, r, 0, 7);
        g.fill();
      }
      g.globalAlpha = 1;
      return;
    }
    g.beginPath();
    let pen = false;
    for (const [x, y] of pts) {
      if (!Number.isFinite(y)) { pen = false; continue; }
      const p = this.px(x), q = this.py(y);
      if (pen) g.lineTo(p, q); else g.moveTo(p, q);
      pen = true;
    }
    if (s.fill) {
      const base = s.base === undefined ? box.y + box.h : this.py(s.base);
      const shape = new Path2D();
      shape.moveTo(this.px(pts[0][0]), base);
      for (const [x, y] of pts) shape.lineTo(this.px(x), this.py(y));
      shape.lineTo(this.px(pts[pts.length - 1][0]), base);
      g.fillStyle = s.fill;
      g.fill(shape);
    }
    if (s.width !== 0) {
      g.strokeStyle = s.colour;
      g.lineWidth = s.width ?? 2;
      g.setLineDash(s.dash ?? []);
      g.stroke();
      g.setLineDash([]);
    }
    g.globalAlpha = 1;
  }

  /** Vertical or horizontal reference lines with a label. */
  _mark(m, box) {
    const { g } = this;
    g.strokeStyle = m.colour ?? INK.ink3;
    g.lineWidth = m.width ?? 1;
    g.setLineDash(m.dash ?? [4, 4]);
    g.beginPath();
    if (m.x !== undefined) { const p = this.px(m.x); g.moveTo(p, box.y); g.lineTo(p, box.y + box.h); }
    else { const p = this.py(m.y); g.moveTo(m.from !== undefined ? this.px(m.from) : box.x, p); g.lineTo(m.to !== undefined ? this.px(m.to) : box.x + box.w, p); }
    g.stroke();
    g.setLineDash([]);
  }

  /** Text beside lines, nudged apart so that labels never overlap. */
  _labels(box) {
    const { g } = this, list = [];
    for (const s of this.series) {
      if (!s.label || !s.points?.length) continue;
      const at = s.labelAt === undefined ? s.points.length - 1 : Math.round(s.labelAt * (s.points.length - 1));
      const [x, y] = s.points[at];
      list.push({ text: s.label, x: this.px(x) + (s.labelDx ?? -6), y: this.py(y) + (s.labelDy ?? -13), align: s.labelAlign ?? 'right', dot: s.colour });
    }
    for (const m of this.marks ?? []) {
      if (!m.label) continue;
      if (m.x !== undefined) list.push({ text: m.label, x: this.px(m.x) + 5, y: box.y + (m.at ?? 0) * box.h + 7, align: 'left', dot: m.colour });
      else list.push({ text: m.label, x: m.side === 'left' ? box.x + 6 : box.x + box.w - 4, y: this.py(m.y) + (m.below ? 10 : -9), align: m.side === 'left' ? 'left' : 'right', dot: m.colour });
    }
    g.textBaseline = 'middle';
    const placed = [];
    list.sort((a, b) => a.y - b.y);
    for (const l of list) {
      const w = g.measureText(l.text).width + 12;
      let left = l.align === 'right' ? l.x - w : l.x;
      left = Math.min(Math.max(left, box.x + 2), box.x + box.w - w);
      let y = Math.min(Math.max(l.y, box.y + 6), box.y + box.h - 7);
      for (const p of placed) if (left < p.right && left + w > p.left && Math.abs(y - p.y) < 14) y = p.y + 14;
      placed.push({ left, right: left + w, y });
      g.fillStyle = 'rgba(12,14,19,0.9)';
      g.fillRect(left - 3, y - 7, w + 5, 14);
      g.fillStyle = l.dot;
      g.beginPath();
      g.arc(left + 3, y, 2.6, 0, 7);
      g.fill();
      g.fillStyle = INK.ink2;
      g.textAlign = 'left';
      g.fillText(l.text, left + 10, y + 0.5);
    }
  }

  // ---- interaction
  _where(e) { const r = this.canvas.getBoundingClientRect(); return [e.clientX - r.left, e.clientY - r.top]; }

  /** handles: { axis: 'x'|'y', at, near(px, py), drag(value), cursor, title } */
  _handleAt(px, py) {
    let best = null, distance = 9;
    for (const q of this.handles) {
      const d = q.axis === 'y' ? Math.abs(py - this.py(q.at)) : Math.abs(px - this.px(q.at));
      if (d < distance && (!q.within || q.within(this.ix(px), this.iy(py)))) { best = q; distance = d; }
    }
    return best;
  }

  _down(e) {
    const [px, py] = this._where(e);
    this.dragging = this._handleAt(px, py);
    if (this.dragging) { this.canvas.setPointerCapture(e.pointerId); e.preventDefault(); }
    else if (this.options.pick) { const b = this.inner; if (px > b.x && px < b.x + b.w) this.options.pick(this.ix(px), this.iy(py)); }
  }

  _move(e) {
    const [px, py] = this._where(e);
    if (this.dragging) {
      this.dragging.drag(this.dragging.axis === 'y' ? this.iy(py) : this.ix(px));
      return;
    }
    const handle = this._handleAt(px, py);
    this.canvas.style.cursor = handle ? (handle.axis === 'y' ? 'ns-resize' : 'ew-resize') : this.options.pick ? 'crosshair' : 'default';
    const b = this.inner;
    this.hover = px >= b.x && px <= b.x + b.w && py > b.y - 6 && py < b.y + b.h + 6 ? this.ix(px) : null;
    const rows = handle?.title ? [[handle.title]] : this.hover !== null && this.options.tip ? this.options.tip(this.hover) : null;
    if (rows?.length) {
      this.tip.replaceChildren(...rows.map(([label, text, colour]) => h('div',
        colour ? h('i', { style: { background: colour } }) : null, h('span', label), text !== undefined ? h('b', text) : null)));
      this.tip.className = 'tip show';
      const w = this.tip.offsetWidth, t = this.tip.offsetHeight;
      this.tip.style.left = `${px + 14 + w > this.width ? px - w - 12 : px + 14}px`;
      this.tip.style.top = `${Math.min(Math.max(py - t - 8, 2), this.height - t - 2)}px`;
    } else this.tip.className = 'tip';
    this.draw();
  }

  _crosshair(box) {
    if (this.hover === null || !this.options.tip) return;
    const { g } = this, p = Math.round(this.px(this.hover)) + 0.5;
    g.strokeStyle = 'rgba(255,255,255,0.22)';
    g.lineWidth = 1;
    g.beginPath();
    g.moveTo(p, box.y);
    g.lineTo(p, box.y + box.h);
    g.stroke();
  }

  /** The plotted numbers as CSV text. */
  csv() {
    const lines = ['series,x,y'];
    for (const s of this.series) for (const [x, y] of s.points ?? []) lines.push(`${JSON.stringify(s.name ?? s.label ?? 'line')},${x},${y}`);
    return lines.join('\n');
  }
}

/** Value of a sorted [[x, y]…] series at x, by linear interpolation. */
export function valueAt(points, x) {
  if (!points?.length || x < points[0][0] || x > points[points.length - 1][0]) return null;
  let a = 0, b = points.length - 1;
  while (b - a > 1) { const m = (a + b) >> 1; if (points[m][0] <= x) a = m; else b = m; }
  const [x0, y0] = points[a], [x1, y1] = points[b];
  return x1 === x0 ? y0 : y0 + (y1 - y0) * (x - x0) / (x1 - x0);
}

export { number };
