/** Help, and the panel that checks the engine against exact results on this computer. */
import { h, number } from './dom.js';
import { icon } from './icons.js';
import { CHECKS, runCheck } from '../verify.js';

function dialog(title, ...body) {
  const d = h('dialog.sheet', { 'aria-label': title }, h('header', h('h2', title), h('button.round', { type: 'button', title: 'Close (Esc)', 'aria-label': 'Close', html: icon('close'), onclick: () => d.close() })), ...body);
  d.addEventListener('close', () => d.remove());
  d.addEventListener('click', (e) => { if (e.target === d) d.close(); });
  document.body.append(d);
  d.showModal();
  return d;
}

const EQUATION = `<math display="block"><mi>i</mi><mi>ℏ</mi><mfrac><mrow><mo>∂</mo><mi>ψ</mi></mrow><mrow><mo>∂</mo><mi>t</mi></mrow></mfrac><mo>=</mo>
<mo>−</mo><mfrac><msup><mi>ℏ</mi><mn>2</mn></msup><mrow><mn>2</mn><mi>m</mi></mrow></mfrac><msup><mo>∇</mo><mn>2</mn></msup><mi>ψ</mi><mo>+</mo><mi>V</mi><mo stretchy="false">(</mo><mi>r</mi><mo>,</mo><mi>t</mi><mo stretchy="false">)</mo><mi>ψ</mi></math>`;

export function openHelp(lab) {
  const keys = [['1 – 9', 'Choose an experiment'], ['Space', 'Pause or play'], ['R', 'Start again'], ['B', 'Run time backwards'], ['.', 'One step'], ['T', 'Quantum trajectories'], ['O', 'Turn slowly'],
    ['A  S  D', 'Angled, side, from above'], ['F', 'Picture only'], ['Ctrl K', 'Find anything'], ['Ctrl S', 'Save a 4K picture'], ['Ctrl R', 'Record a video'], ['Ctrl E', 'Export the numbers']];
  dialog('Help',
    h('div.columns',
      h('section', h('h3', 'What you are looking at'),
        h('p', 'The glowing shape is the electron’s wave. Where it is bright, the electron is likely to be found. Blue parts are moving on, red parts are coming back. Glass marks places where the wall is higher than the electron’s energy.'),
        h('p', 'Nothing is animated by hand. The graphics card solves Schrödinger’s equation for millions of points, many times per frame:'), h('div.equation', { html: EQUATION }),
        h('p', 'Next to it, a separate exact method works out what should happen. When both agree you see a tick.'),
        h('h3', 'Moving around'), h('p', 'Drag to turn, right-drag to shift, scroll to zoom, double-click to go back. In the first chart you can drag the energy line and the barrier itself.')),
      h('section', h('h3', 'Keys'), h('dl.keys', ...keys.flatMap(([k, t]) => [h('dt', ...k.split('  ').map((q) => h('kbd', q))), h('dd', t)])),
        h('h3', 'Limits worth knowing'), h('p', 'Single electrons only, apart from the two-electron experiment. No spin and no relativity. The nucleus uses a lowered wall, and the real lifetimes are in Exact theory. Edges absorb the wave, so nothing returns from outside the box.'))));
  void lab;
}

export function openChecks(lab) {
  const rows = CHECKS.map((c) => {
    const state = h('td.state', '–'), got = h('td.num', ''), want = h('td.num', ''), off = h('td.num', '');
    return { c, state, got, want, off, tr: h('tr', state, h('td', h('b', c.name), h('small', c.how)), got, want, off) };
  });
  const summary = h('p.summary', 'Each check runs a real simulation on your graphics card and compares it with a result known exactly.');
  const again = h('button.primary', { type: 'button', onclick: () => run() }, 'Run the checks');
  dialog('Check the physics', summary, h('table.checks', h('thead', h('tr', h('th', ''), h('th', 'Check'), h('th.num', 'Simulated'), h('th.num', 'Exact'), h('th.num', 'Off by'))), h('tbody', ...rows.map((r) => r.tr))), h('footer', again));
  const run = async () => {
    const e = lab.engine, playing = e.playing;
    again.disabled = true;
    e.playing = false;
    let passed = 0;
    for (const r of rows) { r.state.innerHTML = '–'; r.state.className = 'state'; r.got.textContent = r.want.textContent = r.off.textContent = ''; }
    for (const r of rows) {
      if (!r.tr.isConnected) break;
      r.state.className = 'state busy';
      r.state.textContent = '';
      try {
        const q = await runCheck(lab.gpu, r.c);
        const unit = q.unit ? ' ' + q.unit : '';
        r.got.textContent = number(q.got, 5) + unit;
        r.want.textContent = number(q.want, 5) + unit;
        r.off.textContent = r.c.relative ? `${number(100 * q.error, 2)} %` : number(q.error, 2);
        r.state.className = `state ${q.pass ? 'good' : 'bad'}`;
        r.state.innerHTML = icon(q.pass ? 'check' : 'close', 15);
        passed += q.pass;
      } catch (error) {
        console.error(error);
        r.state.className = 'state bad';
        r.state.innerHTML = icon('close', 15);
        r.got.textContent = 'could not run';
      }
    }
    summary.textContent = passed === rows.length ? `All ${passed} checks agree with exact theory on this computer.` : `${passed} of ${rows.length} checks agree.`;
    lab.checked = passed === rows.length ? passed : 0;
    localStorage.setItem('qtl.checked', String(lab.checked));
    again.disabled = false;
    again.textContent = 'Run again';
    e.playing = playing;
  };
  run();
}
