/** Tiny helpers for building the interface and formatting numbers. */

/** Create an element: h('button.primary', { onclick }, 'Text', child). */
export function h(spec, props = {}, ...children) {
  if (props instanceof Node || typeof props !== 'object' || props === null || Array.isArray(props)) {
    children.unshift(props);
    props = {};
  }
  const [head, ...classes] = spec.split('.'), [tag, id] = head.split('#');
  const e = document.createElement(tag || 'div');
  if (id) e.id = id;
  if (classes.length) e.className = classes.join(' ');
  for (const [k, v] of Object.entries(props)) {
    if (v === undefined || v === null || v === false) continue;
    if (k.startsWith('on')) e.addEventListener(k.slice(2), v);
    else if (k === 'html') e.innerHTML = v;
    else if (k === 'style' && typeof v === 'object') Object.entries(v).forEach(([a, b]) => e.style.setProperty(a, b));
    else if (k in e && !k.startsWith('aria') && k !== 'list' && k !== 'role') e[k] = v;
    else e.setAttribute(k, v === true ? '' : v);
  }
  e.append(...children.flat().filter((c) => c !== null && c !== undefined && c !== false));
  return e;
}

export const $ = (s, root = document) => root.querySelector(s);

const SUPER = { '-': '⁻', 0: '⁰', 1: '¹', 2: '²', 3: '³', 4: '⁴', 5: '⁵', 6: '⁶', 7: '⁷', 8: '⁸', 9: '⁹' };
export const power = (n) => '10' + [...String(n)].map((c) => SUPER[c]).join('');

/** A number with sensible precision: 3 significant figures, powers of ten when very large or small. */
export function number(x, figures = 3) {
  if (x === null || x === undefined || Number.isNaN(x)) return '–';
  if (!Number.isFinite(x)) return '∞';
  if (x === 0) return '0';
  const a = Math.abs(x), e = Math.floor(Math.log10(a));
  if (e < -3 || e >= 6) {
    const m = x / 10 ** e;
    return `${m.toFixed(figures - 1)} × ${power(e)}`;
  }
  const d = Math.max(0, figures - 1 - e), text = x.toFixed(Math.min(d, 6));
  return a >= 10000 ? Number(text).toLocaleString('en-US') : text;
}

export function percent(p) {
  if (p === null || p === undefined || Number.isNaN(p)) return '–';
  const v = Math.max(0, p) * 100;
  if (v === 0) return '0 %';
  if (v >= 99.95) return '100 %';
  if (v >= 10) return `${v.toFixed(1)} %`;
  if (v >= 0.01) return `${v.toPrecision(v >= 1 ? 3 : 2)} %`;
  return `${number(v, 2)} %`;
}

let toastTimer;
export function toast(message, kind = '') {
  let box = $('#toast');
  if (!box) document.body.append(box = h('div#toast', { role: 'status', 'aria-live': 'polite' }));
  box.textContent = message;
  box.className = `show ${kind}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { box.className = ''; }, 3600);
}

/** Save data through a normal download; the desktop shell turns it into a Save dialog. */
export function save(name, data, type) {
  const blob = data instanceof Blob ? data : new Blob([data], { type });
  const a = h('a', { href: URL.createObjectURL(blob), download: name });
  document.body.append(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(a.href), 60000);
}

export const clamp = (x, a, b) => Math.min(b, Math.max(a, x));
