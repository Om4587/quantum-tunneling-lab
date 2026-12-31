/**
 * The soundtrack, composed and played by code: 120 beats per minute, A minor,
 * kick, bass, arpeggio and pads, with hits that land on the cuts of the film.
 */
const BEAT = 0.5, BAR = 2;
const hz = (n) => 440 * 2 ** ((n - 69) / 12);         // MIDI note to frequency
// Am, F, C, G: bass note and a wide voicing for pad and arpeggio.
const CHORDS = [[33, [57, 60, 64, 69, 72, 76]], [29, [57, 60, 65, 69, 72, 77]], [36, [55, 60, 64, 67, 72, 76]], [31, [55, 59, 62, 67, 71, 74]]];

export async function compose(length, { drops, hits, ticks, rate = 48000 }) {
  const c = new OfflineAudioContext(2, Math.ceil(length * rate), rate), end = length;
  // ---- buses
  const master = c.createGain(), glue = c.createDynamicsCompressor(), limit = c.createDynamicsCompressor();
  Object.entries({ threshold: -16, knee: 8, ratio: 3.2, attack: 0.006, release: 0.16 }).forEach(([k, v]) => { glue[k].value = v; });
  Object.entries({ threshold: -2.5, knee: 0, ratio: 20, attack: 0.001, release: 0.05 }).forEach(([k, v]) => { limit[k].value = v; });
  master.gain.value = 0.92;
  master.gain.setValueAtTime(0.92, end - 1.4);
  master.gain.linearRampToValueAtTime(0, end - 0.02);
  master.connect(glue).connect(limit).connect(c.destination);
  const drums = c.createGain(), music = c.createGain(), duck = c.createGain();
  drums.gain.value = 0.95;
  // The melody steps forward whenever the drums rest.
  music.gain.value = 1.2;
  [[drops[0], 1], [drops[1], 1.3], [drops[2], 1], [drops[3], 1.25]].forEach(([t, v]) => music.gain.setTargetAtTime(v, t - 0.03, 0.05));
  drums.connect(master);
  duck.connect(music).connect(master);
  // A synthetic hall for depth.
  const hall = c.createConvolver(), ir = c.createBuffer(2, rate * 2.6, rate), wet = c.createGain();
  let seed = 11;
  const noise = () => { seed = (seed * 16807) % 2147483647; return seed / 1073741823.5 - 1; };
  for (let ch = 0; ch < 2; ch++) { const d = ir.getChannelData(ch); for (let i = 0; i < d.length; i++) d[i] = noise() * (1 - i / d.length) ** 3.2; }
  hall.buffer = ir;
  wet.gain.value = 0.26;
  hall.connect(wet).connect(master);
  const send = c.createGain();
  send.connect(hall);
  const hiss = c.createBuffer(1, rate * 3, rate);
  { const d = hiss.getChannelData(0); for (let i = 0; i < d.length; i++) d[i] = noise(); }

  const env = (g, t, peak, attack, decay) => { g.gain.setValueAtTime(0.0001, t); g.gain.exponentialRampToValueAtTime(peak, t + attack); g.gain.exponentialRampToValueAtTime(0.0001, t + attack + decay); };
  const tone = (type, f, t, dur, peak, { attack = 0.004, cutoff, sweep, q = 0.8, to = duck, wetness = 0, pan = 0, detune = 0 } = {}) => {
    const o = c.createOscillator(), g = c.createGain(), p = c.createStereoPanner();
    o.type = type; o.frequency.value = f; o.detune.value = detune; p.pan.value = pan;
    env(g, t, peak, attack, dur);
    let last = o;
    if (cutoff) { const b = c.createBiquadFilter(); b.type = 'lowpass'; b.Q.value = q; b.frequency.setValueAtTime(cutoff, t); if (sweep) b.frequency.exponentialRampToValueAtTime(sweep, t + dur); last.connect(b); last = b; }
    last.connect(g).connect(p).connect(to);
    if (wetness) { const w = c.createGain(); w.gain.value = wetness; p.connect(w).connect(send); }
    o.start(t); o.stop(t + attack + dur + 0.05);
    return o;
  };
  const burst = (t, dur, peak, { type = 'highpass', f = 7000, f2, q = 0.7, to = drums, wetness = 0, attack = 0.002 } = {}) => {
    const s = c.createBufferSource(), b = c.createBiquadFilter(), g = c.createGain();
    s.buffer = hiss; b.type = type; b.Q.value = q;
    b.frequency.setValueAtTime(f, t);
    if (f2) b.frequency.exponentialRampToValueAtTime(f2, t + attack + dur);
    env(g, t, peak, attack, dur);
    s.connect(b).connect(g).connect(to);
    if (wetness) { const w = c.createGain(); w.gain.value = wetness; g.connect(w).connect(send); }
    s.start(t, (t * 0.37) % 1.5); s.stop(t + attack + dur + 0.05);
  };
  const kick = (t, power = 1) => {
    const o = c.createOscillator(), g = c.createGain();
    o.frequency.setValueAtTime(165, t);
    o.frequency.exponentialRampToValueAtTime(46, t + 0.09);
    env(g, t, 0.95 * power, 0.002, 0.34);
    o.connect(g).connect(drums);
    o.start(t); o.stop(t + 0.5);
    burst(t, 0.012, 0.25 * power, { f: 2500 });
    duck.gain.setValueAtTime(0.34, t);                       // the music breathes with the kick
    duck.gain.linearRampToValueAtTime(1, t + 0.27);
  };
  const impact = (t, power = 1) => {
    tone('sine', 62, t, 1.7, 0.75 * power, { to: drums }).frequency.exponentialRampToValueAtTime(27, t + 1.3);
    burst(t, 1.5, 0.30 * power, { type: 'lowpass', f: 5200, f2: 240, wetness: 0.8 });
  };
  const riser = (t0, t1) => burst(t0, 0.02, 0.23, { type: 'bandpass', f: 380, f2: 7400, q: 1.1, attack: t1 - t0, wetness: 0.4 });

  const [drop1, breakdown, drop2, outro] = drops, inside = (t, a, b) => t >= a - 1e-6 && t < b - 1e-6;
  const groove = (t) => inside(t, drop1, breakdown) || inside(t, drop2, outro);
  for (let bar = 0; bar * BAR < end; bar++) {
    const t0 = bar * BAR, [root, notes] = CHORDS[bar % 4], full = groove(t0), late = t0 >= drop2;
    // Pad: slow detuned saws, opening up as the film goes on.
    if (t0 < end - 1) {
      const open = 420 + 1500 * Math.min(1, t0 / 26);
      notes.slice(0, 4).forEach((n, i) => { for (const d of [-7, 7]) tone('sawtooth', hz(n), t0, BAR * 1.02, 0.075, { attack: 0.35, cutoff: open, detune: d, pan: (i - 1.5) * 0.56 + d * 0.02, wetness: 0.5 }); });
    }
    for (let s = 0; s < 16; s++) {
      const t = t0 + s * BEAT / 4;
      if (t >= end - 0.6) break;
      if (s % 4 === 0 && full) kick(t);
      if (s % 8 === 0 && !full && t < drop1) kick(t, 0.55);
      if (full && (s === 4 || s === 12)) { burst(t, 0.15, 0.62, { type: 'bandpass', f: 1900, q: 0.8, wetness: 0.35 }); burst(t + 0.011, 0.1, 0.4, { f: 4200 }); }
      if (full && s % 4 === 2) burst(t, 0.055, 0.36, { f: 8800 });
      if (full && late && s % 2 === 1) burst(t, 0.022, 0.16, { f: 10500 });
      // Bass on the off-beats, an octave jump at the end of the bar.
      if (full && s % 2 === 0 && s % 4 !== 0) tone('sawtooth', hz(root + (s === 14 ? 12 : 0)), t, 0.2, 0.19, { cutoff: 1100, sweep: 170, q: 2.4 });
      if (full && s % 4 === 0) tone('sine', hz(root), t, 0.4, 0.24);
      // Arpeggio.
      if (t >= 2 || s % 4 === 0) {
        const n = notes[[0, 2, 4, 3, 5, 4, 2, 3][(s + bar) % 8]] + (late && s % 8 === 6 ? 12 : 0), level = (full ? (late ? 0.2 : 0.27) : 0.16) * (s % 4 === 0 ? 1.25 : 0.85);
        tone('square', hz(n + 12), t, 0.16, level, { cutoff: full ? 5200 : 2600, sweep: 700, q: 2.2, pan: s % 2 ? 0.45 : -0.45, wetness: 0.55 });
        tone('triangle', hz(n + 12), t + BEAT * 0.75, 0.14, level * 0.34, { pan: s % 2 ? -0.6 : 0.6, wetness: 0.7 });
      }
    }
  }
  // A tune for the last stretch: MIDI note, start and length in beats, four bars long.
  const tune = [[76, 0, 1.5], [74, 1.5, 0.5], [72, 2, 1], [76, 3, 1], [77, 4, 1.5], [76, 5.5, 0.5], [72, 6, 2], [79, 8, 1.5], [76, 9.5, 0.5], [74, 10, 1], [72, 11, 1], [74, 12, 2], [71, 14, 1], [74, 15, 1]];
  for (let t0 = drop2; t0 < outro; t0 += 4 * BAR) for (const [n, at, beats] of tune) {
    const t = t0 + at * BEAT, dur = beats * BEAT;
    if (t >= outro - 0.01) break;
    for (const [type, detune, pan, level] of [['sawtooth', -6, -0.35, 0.2], ['sawtooth', 6, 0.35, 0.2], ['triangle', 0, 0, 0.24]]) tone(type, hz(n), t, dur * 1.1, level, { attack: 0.018, cutoff: 4600, sweep: 1700, q: 0.9, detune, pan, wetness: 0.6 });
  }
  for (const t of [drop1, drop2]) { riser(t - 1.9, t - 0.02); impact(t); }
  impact(outro, 0.9);
  hits.forEach((t) => { burst(t - 0.16, 0.2, 0.13, { type: 'bandpass', f: 900, f2: 4200, q: 0.9, attack: 0.15, wetness: 0.4 }); });
  ticks.forEach(([t, n]) => tone('sine', hz(81 + n), t, 0.11, 0.13, { to: drums, wetness: 0.5 }));
  notesOut(CHORDS[0][1]);
  function notesOut(notes) { notes.forEach((n, i) => tone('triangle', hz(n + 12), outro + i * 0.07, 2.4, 0.07, { wetness: 0.9, pan: (i - 2.5) * 0.25 })); }
  return c.startRendering();
}
