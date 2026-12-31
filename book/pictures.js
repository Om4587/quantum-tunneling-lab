/** The photographs in the booklet: moments of the real simulation, rendered at print size. */
import { Gpu } from '../app/js/gpu/device.js';
import { Stage } from '../app/js/gpu/stage.js';
import { Camera, project } from '../app/js/gpu/camera.js';
import { Engine } from '../app/js/engine.js';
import { Corral } from '../app/js/gpu/corral.js';
import { SurfaceView } from '../app/js/gpu/surface.js';
import { EXPERIMENTS, CANVAS, defaults } from '../app/js/physics/experiments.js';
import { TABLE } from '../app/js/gpu/solver.js';
import { SHAPES, snap } from '../app/js/physics/corral.js';

const WIDE = [1740, 680], HALF = [1740, 560], TALL = [860, 860], THIRD = [760, 560];
const pairLook = { pitch: 0.95, yaw: -0.785, distance: 3.35 };

/** name: experiment, dimensions, time to stop at, camera, look. */
export const SHOTS = {
  cover: { id: 'barrier', dims: 3, at: 2.75, size: [1860, 2631], look: { bright: 21 }, pose: { yaw: -0.6, pitch: 0.21, distance: 3.75, target: [-0.02, 0, 0] }, offset: [0, 0.24] },
  slits: { id: 'sandbox', dims: 2, at: 6.0, size: WIDE, values: { sigma: 0.75 }, look: { bright: 2.6, height: 0.2, floor: 0.03 }, pose: { yaw: -0.24, pitch: 0.66, distance: 1.9, target: [0.06, 0, 0.02] } },

  tip: { id: 'tip', dims: 3, at: 2.6, size: HALF, pose: { yaw: -0.5, pitch: 0.17, distance: 1.9, target: [0.02, 0, 0] } },
  atto: { id: 'atto', dims: 2, at: 4.35, size: HALF, pose: { yaw: -0.42, pitch: 0.78, distance: 1.3, target: [-0.13, 0, -0.02] } },
  wells1: { id: 'wells', dims: 3, at: 0.05, size: THIRD, look: { bright: 11 }, pose: { yaw: -0.42, pitch: 0.16, distance: 3.6, target: [0, 0, 0] } },
  wells2: { id: 'wells', dims: 3, at: 4.77, size: THIRD, look: { bright: 11 }, pose: { yaw: -0.42, pitch: 0.16, distance: 3.6, target: [0, 0, 0] } },
  wells3: { id: 'wells', dims: 3, at: 9.55, size: THIRD, look: { bright: 11 }, pose: { yaw: -0.42, pitch: 0.16, distance: 3.6, target: [0, 0, 0] } },
  fermions: { id: 'pair', dims: 2, at: 5.6, size: TALL, values: { kind: 'Fermions' }, look: { bright: 1.8 }, pose: pairLook },
  bosons: { id: 'pair', dims: 2, at: 5.6, size: TALL, values: { kind: 'Bosons' }, look: { bright: 1.8 }, pose: pairLook },

  corral: { corral: 'circle', size: WIDE, pose: { yaw: -0.5, pitch: 0.56, distance: 1.95, target: [0, -0.03, 0.05] } },
  mirage: { corral: 'ellipse', tip: [-3.565, 0], waves: true, size: WIDE, pose: { yaw: -1.02, pitch: 0.62, distance: 1.85, target: [0.02, -0.03, 0.02] } },
};

/** The two slits the lab opens with. */
function slits() {
  const [w, t] = CANVAS, p = new Float32Array(TABLE), mid = t / 2;
  const bar = (x, y0, y1) => { for (let y = y0; y < y1; y++) for (let i = 0; i < 5; i++) p[Math.round(x - 2.5) + i + w * y] = 1; };
  bar(w * 0.52, 0, mid - 34); bar(w * 0.52, mid - 16, mid + 16); bar(w * 0.52, mid + 34, t);
  return p;
}

export class Photographer {
  static async create(canvas) {
    const p = new Photographer();
    p.canvas = canvas;
    p.gpu = await Gpu.open();
    p.stage = await Stage.create(p.gpu, canvas);
    p.camera = new Camera();
    p.engine = await Engine.create(p.gpu, p.stage, p.camera);
    return p;
  }

  async take(name, change = {}) {
    const s = { ...SHOTS[name], ...change }, { engine: e, stage, camera, gpu } = this;
    stage.resize(...s.size);
    camera.offset = s.offset ?? [0, 0];
    camera.pose(s.pose, true);
    stage.fade = 1;
    if (s.corral) await this._corral(s); else {
      const x = EXPERIMENTS.find((q) => q.id === s.id);
      e.paths.on = !!s.paths;
      await e.load(x, s.dims, { ...defaults(x, s.dims), ...s.values });
      if (x.kind === 'paint') { e.solver.setTable(slits()); e.solver.rebuildPotential(); await e.restart(); }
      Object.assign(e.look, s.look);
      e.refreshLines();
      camera.pose(s.pose, true);
      if (e.view.scale !== undefined) e.view.scale = 1;
      for (let left = Math.round(s.at / e.setup.dt); left > 0;) {
        const n = Math.min(left, s.paths ? 4 : 32);
        e._draw(n);
        left -= n;
        await gpu.queue.onSubmittedWorkDone();
        await new Promise((r) => setTimeout(r));
      }
      for (let i = 0; i < 24; i++) { e._draw(0); await gpu.queue.onSubmittedWorkDone(); }
      e._draw(0);
    }
    // Copy at once: the canvas gives its picture away when this task ends.
    const flat = Object.assign(document.createElement('canvas'), { width: s.size[0], height: s.size[1] });
    flat.getContext('2d', { alpha: false }).drawImage(this.canvas, 0, 0);
    const blob = await new Promise((r) => flat.toBlob(r, 'image/jpeg', 0.92)), bytes = new Uint8Array(await blob.arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768));
    return btoa(text);
  }

  async _corral({ corral: shape, tip = [0, 0], waves = false }) {
    const { gpu, stage, camera } = this, R = 0.86;
    this.corral ??= await Corral.create(gpu, 1024);
    this.metal ??= await SurfaceView.create(gpu, stage, { view: this.corral.view, size: [1024, 1024] });
    this.corral.update({ atoms: SHAPES[shape].make(SHAPES[shape].n, SHAPES[shape].size).map(snap), energy: 0.01, dark: 1, tip, waves });
    for (let i = 0; i < 24; i++) {
      if (i) await gpu.queue.onSubmittedWorkDone();
      const e = gpu.device.createCommandEncoder();
      this.corral.encode(e, { view: 21, tip, waves, clock: 0, relief: 0.032, bump: 0.095, grabbed: -1, glow: 0 });
      const m = stage.begin(camera, { box: [R, 0.16, R, 2 * R / 1024], look: [1, 0.05, 0, 0], mode: [0, 0, 1, 0], scale: [0.5, 1, 1, 0], cut: [0, 0, 0, 0], extra: [0, R / 10.5, 0, 1] });
      // Where the needle and its mirror point are in the picture, in percent (for the labels).
      this.spots = [-1, 1].map((s) => { const [x, y, , w] = project(m.viewProj, [s * Math.abs(tip[0]) * R / 10.5, 0.03, 0]); return [Math.round(50 + 50 * x / w), Math.round(50 - 50 * y / w)]; });
      this.metal.draw(e, { walls: false });
      stage.finish(e);
      gpu.submit(e);
    }
  }
}
