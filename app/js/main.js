/** Starts the lab: opens the GPU, builds the window, runs the frame loop. */
import { Gpu } from './gpu/device.js';
import { Stage } from './gpu/stage.js';
import { Camera } from './gpu/camera.js';
import { Engine } from './engine.js';
import { Simulate } from './ui/simulate.js';
import { EXPERIMENTS } from './physics/experiments.js';
import { h, $, toast, save } from './ui/dom.js';
import { icon, MARK } from './ui/icons.js';
import { Palette } from './ui/palette.js';
import { openHelp, openChecks } from './ui/dialogs.js';
import { Recorder } from './mp4.js';

const shell = {
  root: $('#app'), bar: $('.bar'), rail: $('.rail'), stage: $('.stage'), canvas: $('#view'), hud: $('.hud'),
  dock: $('.dock'), inspector: $('.inspector'), status: $('.status'),
};
const lab = window.lab = { shell, spaces: {} };

const SPACES = [['simulate', 'Simulate', 'Watch the wave tunnel'], ['spectrum', 'Exact theory', 'Transmission of any barrier'], ['microscope', 'Atom microscope', 'Build a quantum corral']];

function header() {
  const tool = (name, title, onclick, id) => h('button.tool', { type: 'button', title, 'aria-label': title, onclick, html: icon(name), id });
  shell.tabs = SPACES.map(([id, text, title]) => h('button', { type: 'button', role: 'tab', title, 'data-space': id, 'aria-selected': 'false', onclick: () => go(id) }, text));
  shell.bar.replaceChildren(
    h('div.brand', { html: MARK }, h('span', 'Quantum Tunneling Lab')),
    h('nav.spaces', { role: 'tablist', 'aria-label': 'Workspaces' }, ...shell.tabs),
    h('div.tools', h('button.search', { type: 'button', onclick: () => lab.palette.open() }, h('span', { html: icon('search', 15) }), 'Find anything', h('kbd', 'Ctrl K')),
      tool('data', 'Export the numbers (Ctrl E)', () => exportData()), tool('camera', 'Save a 4K picture (Ctrl S)', () => picture()),
      tool('record', 'Record a video (Ctrl R)', () => record(), 'record'), tool('expand', 'Picture only (F)', () => cinema()), tool('help', 'Help (?)', () => openHelp(lab))));
}

/** Switch workspace. Spaces other than the simulator are built on first use. */
async function go(id) {
  if (lab.space === id) return;
  const make = {
    spectrum: async () => new (await import('./ui/spectrum.js')).Spectrum(lab),
    microscope: async () => (await import('./ui/microscope.js')).Microscope.create(lab),
  }[id];
  shell.tabs.forEach((t) => t.setAttribute('aria-selected', String(t.dataset.space === id)));
  lab.spaces[lab.space]?.hide?.();
  shell.canvas.style.cursor = '';
  const was = lab.space;
  lab.space = id;
  shell.root.dataset.space = id;
  try {
    if (!lab.spaces[id]) {
      shell.root.classList.add('loading');
      lab.spaces[id] = await make();
    }
    if (lab.space === id) lab.spaces[id].show?.();
  } catch (e) {
    console.error(e);
    toast('That workspace could not open: ' + e.message.split('\n')[0], 'bad');
    if (was) go(was);
  } finally { shell.root.classList.remove('loading'); }
}

// ------------------------------------------------------------ frame loop

let last = performance.now(), lastDrawn = last;
function loop(now) {
  requestAnimationFrame(loop);
  if (now - last < 1000 / 80) return;             // fast screens: every other refresh
  const dt = (now - last) / 1000;
  last = now;
  resize();
  const space = lab.spaces[lab.space];
  if (!space?.frame) return;
  let drawn = false;
  try { drawn = space.frame(Math.min(dt, 0.1), now); } catch (e) { fail(e); }
  if (drawn) {
    if (lab.recorder) lab.recorder.add(now);
    if (lab.space === 'simulate') lab.engine.tune(now - lastDrawn);
    lab.frames = (lab.frames ?? 0) + 1;
    lastDrawn = now;
  }
  status(now);
}

function resize() {
  if (lab.frozen) return;
  const c = shell.canvas, d = Math.min(window.devicePixelRatio || 1, 2);
  if (c.clientWidth > 0) lab.stage.resize(c.clientWidth * d, c.clientHeight * d);
}

let trouble = 0;
function fail(e) {
  console.error(e);
  if (++trouble === 3) toast('Something went wrong while drawing: ' + e.message.split('\n')[0], 'bad');
}

let statusAt = 0;
function status(now) {
  if (now - statusAt < 500) return;
  const fps = (lab.frames ?? 0) * 1000 / (now - statusAt);
  lab.frames = 0;
  statusAt = now;
  const e = lab.engine, t = lab.gpu.timer?.ms ?? {}, parts = [h('span', h('i.led'), lab.gpuName)];
  if (lab.space === 'simulate' && e.solver) {
    const rate = e.stepsNow * fps * e.solver.cells;
    lab.rate = rate;
    parts.push(h('span', `${e.solver.n.filter((m) => m > 1).join(' × ')} grid`), h('span', h('b', (rate / 1e9).toFixed(2)), ' billion cells/s'), h('span', `${e.stepsNow} step${e.stepsNow === 1 ? '' : 's'} per frame`));
  }
  parts.push(h('span', h('b', Math.round(fps)), ' fps'));
  const busy = (t.steps ?? 0) + (t.measure ?? 0) + (t.picture ?? 0);
  if (busy && lab.space === 'simulate') parts.push(h('span', `GPU ${busy.toFixed(1)} ms`));
  const total = lab.engine.analysis?.now?.m.total;
  parts.push(h('span.gap'), h('button.link', { type: 'button', onclick: () => openChecks(lab) }, lab.checked ? `${lab.checked} physics checks passed` : 'Check the physics'));
  if (lab.space === 'simulate' && total !== undefined && !lab.engine.setup.beam) parts.splice(-2, 0, h('span', { title: 'Probability still in the box plus what left through the edges' }, `probability ${(lab.engine.analysis.now.left + lab.engine.analysis.now.inside + lab.engine.analysis.now.right).toFixed(4)}`));
  shell.status.replaceChildren(...parts);
}

// ------------------------------------------------------- pictures and video

/** The date and time on the user's clock, for file names. */
const stamp = () => { const d = new Date(); return new Date(d - d.getTimezoneOffset() * 60000).toISOString().slice(0, 19).replace(/[T:]/g, '-'); };
const nameOf = () => (lab.space === 'simulate' ? lab.engine.experiment.id : lab.space);

/** Render one frame at 3840 pixels wide and save it. */
async function picture() {
  if (lab.frozen) return;                                   // the previous picture is still being made
  if (lab.space === 'spectrum') { lab.spaces.spectrum.picture(); return; }
  const { stage, engine } = lab, c = shell.canvas, k = 3840 / c.clientWidth;
  lab.frozen = true;
  try {
    stage.resize(3840, Math.round(c.clientHeight * k));
    const draw = () => (lab.space === 'simulate' ? engine._draw(0) : lab.spaces[lab.space].draw());
    for (let i = 0; i < 5; i++) { draw(); await lab.gpu.queue.onSubmittedWorkDone(); }
    draw();
    const blob = await new Promise((done) => c.toBlob(done, 'image/png'));
    save(`tunneling-${nameOf()}-${stamp()}.png`, blob);
  } finally { lab.frozen = false; }
}

/** Start or stop recording the picture as an MP4 video. */
async function record() {
  const button = $('#record'), r = lab.recorder;
  if (lab.space === 'spectrum' && !r) { toast('Video records the 3-D picture: open Simulate or the microscope.'); return; }
  if (r) {
    lab.recorder = null;
    button.innerHTML = icon('record');
    button.classList.remove('live');
    try { save(`tunneling-${nameOf()}-${stamp()}.mp4`, await r.finish()); } catch (e) { console.error(e); toast('The video could not be saved: ' + e.message, 'bad'); }
    return;
  }
  try { lab.recorder = await Recorder.create(shell.canvas); } catch (e) { toast('This computer cannot record video: ' + e.message, 'bad'); return; }
  button.innerHTML = icon('stop');
  button.classList.add('live');
  toast('Recording the picture. Press again to stop and save.');
}

function exportData() {
  const s = lab.spaces[lab.space];
  if (s?.exportData) s.exportData();
}

/** Hide everything but the picture, filling the whole screen. */
function cinema(on = !shell.root.classList.contains('cinema')) {
  if (on === shell.root.classList.contains('cinema')) return;
  if (lab.space === 'spectrum') return;
  shell.root.classList.toggle('cinema', on);
  if (on) {
    document.documentElement.requestFullscreen?.().catch(() => {});
    toast('Press F or Esc to bring the panels back.');
  } else if (document.fullscreenElement) document.exitFullscreen();
}
document.addEventListener('fullscreenchange', () => { if (!document.fullscreenElement) cinema(false); });

Object.assign(lab, { go, picture, record, exportData, cinema });

// --------------------------------------------------------------- keyboard

addEventListener('keydown', (e) => {
  const typing = e.target.matches?.('input[type=text], input:not([type]), textarea');
  if ((e.ctrlKey || e.metaKey) && !e.altKey) {
    const act = { k: () => lab.palette.open(), s: picture, r: record, e: exportData }[e.key.toLowerCase()];
    if (act) { e.preventDefault(); act(); }
    return;
  }
  if (typing || $('dialog[open]')) return;
  const s = lab.spaces.simulate, on = lab.space === 'simulate';
  if (/^[1-9]$/.test(e.key) && on) { s.select(EXPERIMENTS[+e.key - 1].id); return; }
  const act = {
    '?': () => openHelp(lab), f: () => cinema(), Escape: () => cinema(false),
    ...(on ? { ' ': () => s.togglePlay(), r: () => s.restart(), b: () => s.reverse(), t: () => s.setPaths(!lab.engine.paths.on), o: () => s.setSpin(!lab.camera.spin),
      a: () => s.view('angled'), s: () => s.view('side'), d: () => s.view('top'), '.': () => { lab.engine.playing = false; lab.engine.single = 1; s._transport(); } } : {}),
  }[e.key.length === 1 ? e.key.toLowerCase() : e.key];
  if (!act) return;
  if (e.key === ' ' && e.target.matches?.('button, summary, input')) return;
  e.preventDefault();
  act();
});

// ------------------------------------------------------------------ start

async function start() {
  header();
  lab.gpu = await Gpu.open();
  // The desktop shell knows the full names of the cards; pick the one the lab runs on.
  const vendor = lab.gpu.info.vendor || '';
  const card = window.HOST?.gpus?.find((n) => n.toLowerCase().includes(vendor === 'amd' ? 'radeon' : vendor));
  lab.gpuName = (vendor && card) || lab.gpu.name;
  lab.gpu.device.lost.then((info) => {
    if (info.reason === 'destroyed') return;
    toast('The graphics card was reset. Restarting the lab.', 'warn');
    setTimeout(() => location.reload(), 1500);
  });
  lab.stage = await Stage.create(lab.gpu, shell.canvas);
  resize();
  lab.camera = new Camera();
  lab.camera.offset = [0, -0.075];          // lift the scene clear of the playback bar
  lab.engine = await Engine.create(lab.gpu, lab.stage, lab.camera);
  lab.palette = new Palette(lab);
  lab.checked = +localStorage.getItem('qtl.checked') || 0;
  const s = lab.spaces.simulate = new Simulate(shell, lab.engine);
  let first = ['barrier', 3];
  try { const saved = JSON.parse(localStorage.getItem('qtl.last')); if (EXPERIMENTS.some((x) => x.id === saved[0])) first = saved; } catch { /* first visit */ }
  const wanted = new URLSearchParams(location.search).get('open');
  if (wanted) first = [wanted];
  lab.space = 'simulate';
  shell.root.dataset.space = 'simulate';
  shell.tabs[0].setAttribute('aria-selected', 'true');
  await s.select(...first);
  requestAnimationFrame(loop);
  $('#boot').classList.add('gone');
  setTimeout(() => $('#boot').remove(), 900);
  lab.ready = true;
  lab.engine.warm().catch((e) => console.warn('Preparing the other experiments failed: ' + e.message));
}

start().catch((e) => {
  console.error(e);
  const box = $('#boot');
  box.classList.add('failed');
  box.querySelector('p').textContent = `${e.message.split('\n')[0]} The lab needs an up-to-date graphics driver and Microsoft Edge WebView2.`;
});
