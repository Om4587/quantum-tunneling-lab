/** Sliders, segmented choices and switches. Every control reports through one callback. */
import { h, clamp } from './dom.js';

/**
 * Slider with an editable value. Double-click the label to return to the default.
 * onInput(value) fires while dragging; the element has .set(value) for updates from outside.
 */
export function slider({ label, min, max, step, digits = 2, unit = '', role = '', value, initial = value, log = false }, onInput) {
  const toBar = (v) => (log ? Math.log(v / min) / Math.log(max / min) : (v - min) / (max - min));
  const fromBar = (t) => (log ? min * (max / min) ** t : min + t * (max - min));
  const text = (v) => (log && v < 0.01 ? v.toPrecision(1) : v.toFixed(digits));
  const field = h('input.value', { type: 'text', inputMode: 'decimal', spellcheck: false, 'aria-label': `${label} value` });
  const bar = h('input.track', { type: 'range', min: 0, max: 1000, step: 1, 'aria-label': label });
  const name = h('span.name', { title: 'Double-click to reset' }, label);
  const root = h(`div.slider${role ? '.' + role : ''}`, name, h('span.reading', field, unit && h('span.unit', unit)), bar);
  let now = value;
  const paint = () => {
    const t = clamp(toBar(now), 0, 1);
    bar.value = Math.round(t * 1000);
    bar.style.setProperty('--fill', `${t * 100}%`);
    bar.setAttribute('aria-valuetext', `${text(now)} ${unit}`);
    if (document.activeElement !== field) field.value = text(now);
  };
  const change = (v, snap = true) => {
    if (!Number.isFinite(v)) return paint();
    v = clamp(v, min, max);
    if (snap && step && !log) v = clamp(min + Math.round((v - min) / step) * step, min, max);
    v = +v.toPrecision(7);
    if (v === now) return paint();
    now = v;
    paint();
    onInput(v);
  };
  bar.addEventListener('input', () => change(fromBar(bar.value / 1000)));
  bar.addEventListener('keydown', (e) => {
    const way = { ArrowRight: 1, ArrowUp: 1, ArrowLeft: -1, ArrowDown: -1 }[e.key];
    if (!way) return;
    e.preventDefault();
    const unitStep = Math.max(step || 0, 10 ** -digits) * (e.shiftKey ? 10 : 1);
    change(log ? now * 1.06 ** way : now + way * unitStep, false);
  });
  bar.addEventListener('wheel', (e) => {
    if (document.activeElement !== bar) return;      // only once the control has been picked
    e.preventDefault();
    change(fromBar(clamp(toBar(now) - Math.sign(e.deltaY) * 0.01, 0, 1)));
  }, { passive: false });
  field.addEventListener('focus', () => field.select());
  field.addEventListener('change', () => { change(parseFloat(field.value.replace(',', '.')), false); field.value = text(now); });
  field.addEventListener('keydown', (e) => { if (e.key === 'Enter') field.blur(); e.stopPropagation(); });
  name.addEventListener('dblclick', () => change(initial, false));
  root.set = (v) => { if (v !== now && Number.isFinite(v)) { now = v; paint(); } };
  root.get = () => now;
  paint();
  return root;
}

/** A row of mutually exclusive options. options: strings or [value, label, title]. */
export function segmented({ label, options, value }, onPick) {
  const list = options.map((o) => (Array.isArray(o) ? o : [o, o]));
  const buttons = list.map(([v, text, title]) => h('button', {
    type: 'button', role: 'radio', title, 'aria-checked': String(v === value),
    onclick: () => { if (root.get() !== v) { root.set(v); onPick(v); } },
  }, text));
  const group = h('div.segments', { role: 'radiogroup', 'aria-label': label }, ...buttons);
  const root = label ? h('div.field', h('span.name', label), group) : group;
  let now = value;
  group.addEventListener('keydown', (e) => {
    const way = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
    if (!way) return;
    e.preventDefault();
    const i = (list.findIndex(([v]) => v === now) + way + list.length) % list.length;
    buttons[i].focus();
    buttons[i].click();
  });
  root.get = () => now;
  root.set = (v) => {
    now = v;
    buttons.forEach((b, i) => { const on = list[i][0] === v; b.setAttribute('aria-checked', String(on)); b.tabIndex = on ? 0 : -1; });
  };
  root.set(value);
  return root;
}

export function toggle({ label, value, title }, onChange) {
  const box = h('input', { type: 'checkbox', checked: value, role: 'switch' });
  box.addEventListener('change', () => onChange(box.checked));
  const root = h('label.toggle', { title }, h('span.name', label), box, h('span.knob'));
  root.set = (v) => { box.checked = v; };
  return root;
}
