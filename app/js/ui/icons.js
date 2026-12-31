/** Line icons on a 24-unit grid, and a small sketch for each experiment. */
const wrap = (body, size = 18, box = 24) =>
  `<svg viewBox="0 0 ${box} ${box}" width="${size}" height="${size}" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

const PATHS = {
  play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>',
  pause: '<path d="M9 6v12M15 6v12" stroke-width="2.6"/>',
  restart: '<path d="M4.5 12a7.5 7.5 0 1 0 2.3-5.4"/><path d="M4.5 4.5v4h4"/>',
  step: '<path d="M7 6v12l8.5-6z" fill="currentColor"/><path d="M18 6v12" stroke-width="2.2"/>',
  reverse: '<path d="M16 5.5v13L5.5 12z"/><path d="M19.5 8v8"/>',
  loop: '<path d="M17 3.5 20 6.5l-3 3"/><path d="M20 6.5H8a4 4 0 0 0-4 4v1M7 20.5l-3-3 3-3"/><path d="M4 17.5h12a4 4 0 0 0 4-4v-1"/>',
  search: '<circle cx="11" cy="11" r="6"/><path d="m20 20-4.5-4.5"/>',
  camera: '<path d="M4 8.5A1.5 1.5 0 0 1 5.5 7H8l1.5-2h5L16 7h2.5A1.5 1.5 0 0 1 20 8.5v9a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 17.5z"/><circle cx="12" cy="13" r="3.4"/>',
  record: '<circle cx="12" cy="12" r="8"/><circle cx="12" cy="12" r="3.6" fill="currentColor"/>',
  stop: '<rect x="7" y="7" width="10" height="10" rx="1.5" fill="currentColor"/>',
  expand: '<path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/>',
  help: '<circle cx="12" cy="12" r="8.5"/><path d="M9.7 9.4a2.4 2.4 0 1 1 3.4 2.6c-.8.4-1.1.9-1.1 1.8"/><path d="M12 16.8v.1" stroke-width="2.2"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  close: '<path d="m6 6 12 12M18 6 6 18"/>',
  data: '<path d="M12 4v11m0 0 4-4m-4 4-4-4M5 19.5h14"/>',
  cube: '<path d="m12 3.5 7.5 4.2v8.6L12 20.5l-7.5-4.2V7.7z"/><path d="m4.5 7.7 7.5 4.3 7.5-4.3M12 12v8.5"/>',
  front: '<rect x="4.5" y="6.5" width="15" height="11" rx="1"/>',
  top: '<path d="M3.5 14.5 9 8h11.5L15 14.5z"/>',
  spin: '<path d="M20 12c0 2.2-3.6 4-8 4s-8-1.8-8-4 3.6-4 8-4c1.7 0 3.3.3 4.6.7"/><path d="m14 6 3 2.8-3.4 2"/>',
  paths: '<path d="M3 17c4 0 4-9 9-9s5 6 9 6"/><path d="M3 12c4 0 5-6 9-6" opacity=".6"/><circle cx="21" cy="14" r="1.2" fill="currentColor"/>',
  brush: '<path d="M14.5 5.5 18.5 9.5 10 18H6v-4z"/>',
  hand: '<path d="M8 12V6.5a1.5 1.5 0 0 1 3 0V11m0-5.5a1.5 1.5 0 0 1 3 0V11m0-3.500a1.500 1.500 0 0 1 3 0V14c0 3.500-2 6-5.500 6S7 18.500 5.500 15.500L4.300 13a1.500 1.500 0 0 1 2.700-1.300L8 13"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  add: '<path d="M12 5v14M5 12h14"/>',
  trash: '<path d="M5 7h14M10 7V5h4v2M7 7l1 12.500h8L17 7"/>',
  link: '<path d="M9 7h8v8M17 7 7 17"/>',
};
export const icon = (name, size) => wrap(PATHS[name], size);

/** The mark: a wave that shrinks through a wall and carries on. */
export const MARK = `<svg viewBox="0 0 32 32" width="26" height="26" fill="none" aria-hidden="true">
<rect x="13.500" y="4" width="5" height="24" rx="1.200" fill="#8f9bff" fill-opacity=".22" stroke="#aab3ff" stroke-width="1.100"/>
<path d="M2 16c1.300-7 3-7 4.300 0s3 7 4.300 0c1-5 2.200-5 3.200 0" stroke="#4ea6ff" stroke-width="2.100" stroke-linecap="round"/>
<path d="M18.500 16c.9-2.600 1.900-2.600 2.800 0s1.900 2.600 2.800 0 1.900-2.600 2.800 0 1.700 2.200 2.600.4" stroke="#f0b94a" stroke-width="2" stroke-linecap="round"/></svg>`;

const sketch = (body) => `<svg viewBox="0 0 44 28" width="44" height="28" fill="none" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;
const wall = 'stroke="var(--glass)" fill="var(--glass)" fill-opacity=".18" stroke-width="1.100"';
const wave = 'stroke="var(--through)" stroke-width="1.500"', back = 'stroke="var(--back)" stroke-width="1.500"', gold = 'stroke="var(--energy)" stroke-width="1.500"';
export const SKETCH = {
  barrier: sketch(`<rect x="20" y="4" width="4.500" height="20" rx=".8" ${wall}/><path d="M2 14c2-8 4-8 6 0s4 8 6 0 3.500-7 5.500-1" ${wave}/><path d="M25 14c1.500-3 3-3 4.500 0s3 3 4.500 0 3-3 4.500 0 2.500 2 3.500 0" ${wave} opacity=".75"/>`),
  resonant: sketch(`<rect x="14" y="4" width="3" height="20" rx=".6" ${wall}/><rect x="27" y="4" width="3" height="20" rx=".6" ${wall}/><path d="M18 14c1.500-9 3-9 4.500 0s3 9 4.500 0" ${gold}/><path d="M2 14c1.500-4 3-4 4.500 0s3 4 4.500 0 1.500-3 2.500-1M31 14c1.500-4 3-4 4.500 0s3 4 4.500 0 1-2 1.500-1" ${wave}/>`),
  shaken: sketch(`<rect x="20" y="8" width="4.500" height="16" rx=".8" ${wall}/><path d="M22.200 5V2m-2 1.500L22.200 1.500l2 2M22.200 27v-1" stroke="var(--glass)" stroke-width="1.200"/><path d="M2 16c2-7 4-7 6 0s4 7 6 0 3.500-6 5.500-1" ${wave}/><path d="M26 16c1-5 2-5 3 0s2 5 3 0M34.500 16c1-3 2-3 3 0s2 3 3 0" ${gold}/>`),
  tip: sketch(`<path d="M3 7h13c4 0 7 4 8.500 7-1.500 3-4.500 7-8.500 7H3" ${wall}/><path d="M30 4c-1.500 1.600-1.500 3.400 0 5s1.500 3.400 0 5-1.500 3.400 0 5 1.500 3.400 0 5h11V4z" ${wall}/><path d="M5 14c1.500-4 3-4 4.500 0s3 4 4.500 0 3-4 4.500 0" ${wave}/><path d="M25.500 14h3" ${gold} stroke-dasharray=".1 2.200"/>`),
  alpha: sketch(`<circle cx="22" cy="14" r="5" ${wall}/><circle cx="22" cy="14" r="2" fill="var(--energy)"/><path d="M29.700 8.500a9.400 9.400 0 0 1 0 11M14.300 8.500a9.400 9.400 0 0 0 0 11" ${wave}/><path d="M34 5.500a14.500 14.500 0 0 1 0 17M10 5.500a14.500 14.500 0 0 0 0 17" ${wave} opacity=".55"/>`),
  atto: sketch(`<circle cx="22" cy="14" r="1.800" fill="var(--energy)"/><path d="M22 14c3-1 5 1 4.500 4s-5 5-9 3-5.500-8-2-12 11-5 15.500-1 5 9 2.500 13" ${wave}/>`),
  wells: sketch(`<path d="M3 3c1 14 4 20 9 20 5.500 0 5-13 10-13s4.500 13 10 13c5 0 8-6 9-20" stroke="var(--glass)" stroke-width="1.300"/><circle cx="12" cy="18.500" r="3" fill="var(--through)" fill-opacity=".8"/><circle cx="32" cy="18.500" r="3" ${wave} stroke-dasharray="1.500 2"/><path d="M16 6.500c4-3 8-3 12 0" ${gold}/><path d="m26.300 4.300 2 2.300-3 .5" ${gold}/>`),
  pair: sketch(`<rect x="20" y="4" width="4" height="20" rx=".8" ${wall}/><circle cx="8" cy="14" r="3.300" fill="var(--through)"/><circle cx="36" cy="14" r="3.300" fill="var(--back)"/><path d="M12.500 14h4m-1.500-1.800 1.800 1.800-1.800 1.800" ${wave}/><path d="M31.500 14h-4m1.500-1.800L27.200 14l1.800 1.800" ${back}/>`),
  sandbox: sketch(`<path d="M6 22c5-13 10 5 15-6s8-9 15-9" stroke="var(--glass)" stroke-width="4" stroke-opacity=".35"/><path d="M6 22c5-13 10 5 15-6s8-9 15-9" stroke="var(--glass)" stroke-width="1.200"/><path d="m33 11 5-6 2.500 2-5 6-3 1z" ${gold}/>`),
};
