/** Ctrl+K: find and run any experiment, idea or command by typing part of its name. */
import { h } from './dom.js';
import { EXPERIMENTS } from '../physics/experiments.js';

export class Palette {
  constructor(lab) {
    this.lab = lab;
    this.input = h('input', { type: 'text', placeholder: 'Experiment, idea or command', 'aria-label': 'Find anything', spellcheck: false, role: 'combobox', 'aria-expanded': 'true', 'aria-controls': 'found' });
    this.list = h('ul#found', { role: 'listbox' });
    this.dialog = h('dialog.palette', { 'aria-label': 'Find anything' }, this.input, this.list);
    document.body.append(this.dialog);
    this.input.addEventListener('input', () => this._filter());
    this.input.addEventListener('keydown', (e) => {
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') { e.preventDefault(); this._mark(this.at + (e.key === 'ArrowDown' ? 1 : -1)); }
      if (e.key === 'Enter') { e.preventDefault(); this._run(this.found[this.at]); }
    });
    this.dialog.addEventListener('click', (e) => { if (e.target === this.dialog) this.dialog.close(); });
  }

  _commands() {
    const { lab } = this, s = lab.spaces.simulate, list = [];
    const inSimulator = (f) => async () => { await lab.go('simulate'); return f(); };
    for (const x of EXPERIMENTS) {
      list.push({ group: 'Experiment', text: x.name, more: x.short, run: inSimulator(() => s.select(x.id)) });
      for (const t of x.tries) list.push({ group: x.name, text: t.label, run: inSimulator(async () => { await s.select(x.id); await s._try(t); }) });
    }
    list.push(
      { group: 'Go to', text: 'Simulate', run: () => lab.go('simulate') }, { group: 'Go to', text: 'Exact theory', more: 'transmission, resonances, current', run: () => lab.go('spectrum') },
      { group: 'Go to', text: 'Atom microscope', more: 'quantum corral, move atoms', run: () => lab.go('microscope') },
      { group: 'View', text: 'Quantum trajectories on or off', run: inSimulator(() => s.setPaths(!lab.engine.paths.on)) }, { group: 'View', text: 'Turn slowly', run: inSimulator(() => s.setSpin(true)) },
      { group: 'View', text: 'From above', run: inSimulator(() => s.view('top')) }, { group: 'View', text: 'From the side', run: inSimulator(() => s.view('side')) }, { group: 'View', text: 'Angled', run: inSimulator(() => s.view('angled')) },
      { group: 'View', text: 'Picture only', run: () => lab.cinema(true) }, { group: 'Time', text: 'Run backwards', run: inSimulator(() => s.reverse()) }, { group: 'Time', text: 'Start again', run: inSimulator(() => s.restart()) },
      { group: 'Save', text: '4K picture', run: () => lab.picture() }, { group: 'Save', text: 'Video: start or stop', run: () => lab.record() }, { group: 'Save', text: 'Numbers as a table (CSV)', run: () => lab.exportData() },
      { group: 'Help', text: 'Check the physics', more: 'compare with exact results', run: async () => (await import('./dialogs.js')).openChecks(lab) }, { group: 'Help', text: 'Keys and explanations', run: async () => (await import('./dialogs.js')).openHelp(lab) });
    return list;
  }

  open() {
    if (this.dialog.open) return;
    this.all = this._commands();
    this.input.value = '';
    this._filter();
    this.dialog.showModal();
    this.input.focus();
  }

  _filter() {
    const words = this.input.value.toLowerCase().split(/\s+/).filter(Boolean);
    const score = (c) => {
      const t = `${c.text} ${c.group} ${c.more ?? ''}`.toLowerCase();
      if (!words.every((w) => t.includes(w))) return -1;
      return words.reduce((s, w) => s + (c.text.toLowerCase().startsWith(w) ? 3 : c.text.toLowerCase().includes(w) ? 2 : 1), 0) + (c.group === 'Experiment' ? 0.5 : 0);
    };
    this.found = words.length ? this.all.map((c) => [score(c), c]).filter(([q]) => q >= 0).sort((a, b) => b[0] - a[0]).slice(0, 12).map(([, c]) => c)
      : this.all.filter((c) => ['Experiment', 'Go to'].includes(c.group));
    this.list.replaceChildren(...this.found.map((c, i) => h('li', { role: 'option', id: `found-${i}`, onclick: () => this._run(c), onpointermove: () => this._mark(i) },
      h('span', c.text), c.more ? h('small', c.more) : null, h('em', c.group))));
    if (!this.found.length) this.list.replaceChildren(h('li.none', 'Nothing matches. Try “resonance”, “video” or “nucleus”.'));
    this._mark(0);
  }

  _mark(i) {
    if (!this.found.length) return;
    this.at = (i + this.found.length) % this.found.length;
    [...this.list.children].forEach((li, j) => li.setAttribute('aria-selected', String(j === this.at)));
    this.list.children[this.at].scrollIntoView({ block: 'nearest' });
    this.input.setAttribute('aria-activedescendant', `found-${this.at}`);
  }

  _run(c) {
    if (!c) return;
    this.dialog.close();
    c.run();
  }
}
