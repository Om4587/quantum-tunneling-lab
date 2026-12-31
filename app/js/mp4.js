/**
 * Writes MP4 files: H.264 pictures from the graphics card's own encoder, optional AAC
 * sound, and a proper index, so every player can show the length and seek.
 */

const text = (s) => [...s].map((c) => c.charCodeAt(0));
const u16 = (v) => [(v >> 8) & 255, v & 255];
const u32 = (v) => [(v >>> 24) & 255, (v >>> 16) & 255, (v >>> 8) & 255, v & 255];
const zeros = (n) => new Array(n).fill(0);

/** One box: size, four-letter name, contents (numbers, arrays or byte arrays). */
function box(name, ...parts) {
  const bytes = parts.map((p) => (p instanceof Uint8Array ? p : Uint8Array.from(p))), size = 8 + bytes.reduce((s, b) => s + b.length, 0), out = new Uint8Array(size);
  out.set([...u32(size), ...text(name)]);
  let at = 8;
  for (const b of bytes) { out.set(b, at); at += b.length; }
  return out;
}
const full = (name, version, flags, ...parts) => box(name, [version, (flags >> 16) & 255, (flags >> 8) & 255, flags & 255], ...parts);
/** A table of 32-bit numbers with its row count in front. */
function table(name, rows, width) {
  const d = new Uint8Array(4 + rows.length * 4), v = new DataView(d.buffer);
  v.setUint32(0, rows.length / width);
  rows.forEach((r, i) => v.setUint32(4 + 4 * i, r));
  return full(name, 0, 0, d);
}
const MATRIX = [...u32(0x10000), ...zeros(12), ...u32(0x10000), ...zeros(12), ...u32(0x40000000)];

class Track {
  constructor(id, scale) { Object.assign(this, { id, scale, sizes: [], times: [], keys: [], offsets: [], config: null, end: 0 }); }
  get length() { return this.end - (this.times[0] ?? 0); }

  durations() {
    const out = [];
    for (let i = 0; i < this.times.length; i++) out.push(Math.max(1, (this.times[i + 1] ?? this.end) - this.times[i]));
    return out;
  }

  sampleTables(entry) {
    const runs = [];                                       // equal durations are stored once
    for (const d of this.durations()) { if (runs.length && runs[runs.length - 1][1] === d) runs[runs.length - 1][0]++; else runs.push([1, d]); }
    const sizes = new Uint8Array(8 + 4 * this.sizes.length), v = new DataView(sizes.buffer);
    v.setUint32(4, this.sizes.length);
    this.sizes.forEach((s, i) => v.setUint32(8 + 4 * i, s));
    return box('stbl', full('stsd', 0, 0, u32(1), entry), table('stts', runs.flat(), 2), ...(this.keys.length ? [table('stss', this.keys, 1)] : []),
      table('stsc', [1, 1, 1], 3), full('stsz', 0, 0, sizes), table('stco', this.offsets, 1));
  }
}

export class Mp4 {
  constructor() {
    this.video = new Track(1, 90000);
    this.parts = [];
    this.at = 0;
  }

  _add(track, chunk, duration) {
    const data = new Uint8Array(chunk.byteLength);
    chunk.copyTo(data);
    const t = Math.round(chunk.timestamp * track.scale / 1e6);
    track.times.push(t);
    track.sizes.push(data.length);
    track.offsets.push(this.at);
    track.end = t + Math.max(1, Math.round(duration * track.scale / 1e6));
    this.parts.push(data);
    this.at += data.length;
  }

  addVideo(chunk, meta, duration = chunk.duration || 1e6 / 60) {
    if (meta?.decoderConfig?.description) {
      const d = meta.decoderConfig;
      this.video.config = new Uint8Array(d.description instanceof ArrayBuffer ? d.description : d.description.buffer.slice(d.description.byteOffset, d.description.byteOffset + d.description.byteLength));
      this.width = d.codedWidth;
      this.height = d.codedHeight;
    }
    if (chunk.type === 'key') this.video.keys.push(this.video.sizes.length + 1);
    this._add(this.video, chunk, duration);
  }

  addAudio(chunk, meta) {
    if (meta?.decoderConfig) {
      const d = meta.decoderConfig;
      this.audio ??= new Track(2, d.sampleRate);
      this.channels = d.numberOfChannels;
      if (d.description) this.audio.config = new Uint8Array(d.description instanceof ArrayBuffer ? d.description : d.description.buffer);
    }
    this._add(this.audio, chunk, chunk.duration);
  }

  _track(t, sound) {
    const ms = Math.round(t.length / t.scale * 1000);
    const entry = sound
      ? box('mp4a', zeros(6), u16(1), zeros(8), u16(this.channels), u16(16), zeros(4), u32(t.scale * 65536 >>> 0), this._esds(t.config))
      : box('avc1', zeros(6), u16(1), zeros(16), u16(this.width), u16(this.height), u32(0x480000), u32(0x480000), zeros(4), u16(1), zeros(32), u16(24), [255, 255],
        box('avcC', t.config), box('colr', text('nclx'), u16(1), u16(1), u16(1), [0]));
    return box('trak',
      full('tkhd', 0, 3, zeros(8), u32(t.id), zeros(4), u32(ms), zeros(8), zeros(4), u16(sound ? 0x100 : 0), zeros(2), MATRIX, u32(sound ? 0 : this.width << 16), u32(sound ? 0 : this.height << 16)),
      box('mdia', full('mdhd', 0, 0, zeros(8), u32(t.scale), u32(t.length), u16(0x55c4), u16(0)),
        full('hdlr', 0, 0, zeros(4), text(sound ? 'soun' : 'vide'), zeros(12), text(sound ? 'Sound\0' : 'Video\0')),
        box('minf', sound ? full('smhd', 0, 0, zeros(4)) : full('vmhd', 0, 1, zeros(8)), box('dinf', full('dref', 0, 0, u32(1), full('url ', 0, 1))), t.sampleTables(entry))));
  }

  _esds(config) {
    const c = [...config], inner = [0x04, 13 + 2 + c.length, 0x40, 0x15, 0, 0, 0, ...u32(192000), ...u32(192000), 0x05, c.length, ...c];
    return full('esds', 0, 0, [0x03, 3 + inner.length + 3, ...u16(1), 0, ...inner, 0x06, 1, 2]);
  }

  /** The finished file. The index goes first, so playback can start at once. */
  finish() {
    if (!this.video.sizes.length) throw new Error('no pictures were recorded');
    const head = box('ftyp', text('isom'), u32(512), text('isomiso2avc1mp41')), tracks = [this.video, ...(this.audio ? [this.audio] : [])];
    const ms = Math.max(...tracks.map((t) => Math.round(t.length / t.scale * 1000)));
    const index = () => box('moov', full('mvhd', 0, 0, zeros(8), u32(1000), u32(ms), u32(0x10000), u16(0x100), zeros(10), MATRIX, zeros(24), u32(tracks.length + 1)), ...tracks.map((t, i) => this._track(t, i === 1)));
    const start = head.length + index().length + 8;         // the index has the same size whatever the offsets
    for (const t of tracks) t.offsets = t.offsets.map((o) => o + start);
    const wrapper = new Uint8Array([...u32(this.at + 8), ...text('mdat')]);
    return new Blob([head, index(), wrapper, ...this.parts], { type: 'video/mp4' });
  }
}

/** Records a canvas, frame by frame, on the graphics card's video encoder. */
export class Recorder {
  static async create(canvas, { bitrate = 24e6 } = {}) {
    const width = canvas.width & ~1, height = canvas.height & ~1, r = new Recorder();
    const config = { codec: 'avc1.640033', width, height, bitrate, framerate: 60, latencyMode: 'quality', hardwareAcceleration: 'prefer-hardware', avc: { format: 'avc' } };
    const good = await VideoEncoder.isConfigSupported(config).catch(() => null);
    if (!good?.supported) config.hardwareAcceleration = 'no-preference';
    Object.assign(r, { canvas, width, height, mp4: new Mp4(), frames: 0, start: null, last: -1 });
    r.encoder = new VideoEncoder({ output: (chunk, meta) => r.mp4.addVideo(chunk, meta), error: (e) => { r.failed = e; } });
    r.encoder.configure(config);
    return r;
  }

  /** Add the picture now on the canvas; call right after drawing. */
  add(now = performance.now()) {
    if (this.failed || this.encoder.encodeQueueSize > 6 || this.canvas.width < this.width || this.canvas.height < this.height) return;
    this.start ??= now;
    const timestamp = Math.round((now - this.start) * 1000);
    if (timestamp <= this.last) return;
    this.last = timestamp;
    const frame = new VideoFrame(this.canvas, { timestamp, visibleRect: { x: 0, y: 0, width: this.width, height: this.height } });
    this.encoder.encode(frame, { keyFrame: this.frames++ % 120 === 0 });
    frame.close();
  }

  async finish() {
    await this.encoder.flush();
    this.encoder.close();
    if (this.failed) throw this.failed;
    return this.mp4.finish();
  }
}
