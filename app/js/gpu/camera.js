/** Orbit camera with smooth motion, plus the small amount of matrix algebra it needs. */

export const add = (a, b, s = 1) => [a[0] + s * b[0], a[1] + s * b[1], a[2] + s * b[2]];
export const dot = (a, b) => a[0] * b[0] + a[1] * b[1] + a[2] * b[2];
export const cross = (a, b) => [a[1] * b[2] - a[2] * b[1], a[2] * b[0] - a[0] * b[2], a[0] * b[1] - a[1] * b[0]];
export const unit = (a) => { const l = Math.hypot(...a) || 1; return [a[0] / l, a[1] / l, a[2] / l]; };

/** Column-major 4x4 product. */
export function multiply(a, b) {
  const o = new Float32Array(16);
  for (let c = 0; c < 4; c++) for (let r = 0; r < 4; r++) {
    o[4 * c + r] = a[r] * b[4 * c] + a[4 + r] * b[4 * c + 1] + a[8 + r] * b[4 * c + 2] + a[12 + r] * b[4 * c + 3];
  }
  return o;
}

/** Apply a 4x4 matrix to a point; returns [x, y, z, w]. */
export function project(m, p) {
  const o = [0, 0, 0, 0];
  for (let r = 0; r < 4; r++) o[r] = m[r] * p[0] + m[4 + r] * p[1] + m[8 + r] * p[2] + m[12 + r];
  return o;
}

export class Camera {
  constructor() {
    this.fov = 32 * Math.PI / 180;
    this.goal = { yaw: -0.55, pitch: 0.32, distance: 4.2, target: [0, 0, 0] };
    this.now = structuredClone(this.goal);
    this.spin = 0;               // radians per second of automatic orbit
    this.moving = false;
    this.offset = [0, 0];        // shifts the picture, in half-widths, to clear side panels
  }

  /** Jump or glide to a pose. */
  pose({ yaw, pitch, distance, target }, instant = false) {
    const g = this.goal;
    if (yaw !== undefined) {     // take the short way round
      const turn = yaw - g.yaw;
      g.yaw += turn - 2 * Math.PI * Math.round(turn / (2 * Math.PI));
    }
    if (pitch !== undefined) g.pitch = pitch;
    if (distance !== undefined) g.distance = distance;
    if (target) g.target = [...target];
    if (instant) this.now = structuredClone(g);
  }

  orbit(dx, dy) {
    this.goal.yaw -= dx * 0.0055;
    this.goal.pitch = Math.min(1.5, Math.max(-0.35, this.goal.pitch + dy * 0.0055));
  }

  pan(dx, dy, height) {
    const s = 2 * this.goal.distance * Math.tan(this.fov / 2) / height;
    const { right, up } = this.axes(this.goal);
    this.goal.target = add(add(this.goal.target, right, -dx * s), up, dy * s)
      .map((v) => Math.min(1.5, Math.max(-1.5, v)));
  }

  zoom(notches) {
    this.goal.distance = Math.min(14, Math.max(0.9, this.goal.distance * Math.exp(notches * 0.12)));
  }

  axes({ yaw, pitch }) {
    const back = [Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), Math.cos(yaw) * Math.cos(pitch)];
    const right = [Math.cos(yaw), 0, -Math.sin(yaw)];
    return { back, right, up: cross(back, right) };
  }

  /** Advance the easing; dt in seconds. */
  update(dt) {
    if (this.spin) this.goal.yaw += this.spin * dt;
    const s = 1 - Math.exp(-dt * 11), n = this.now, g = this.goal;
    const before = [n.yaw, n.pitch, n.distance, ...n.target];
    n.yaw += (g.yaw - n.yaw) * s;
    n.pitch += (g.pitch - n.pitch) * s;
    n.distance += (g.distance - n.distance) * s;
    n.target = n.target.map((v, i) => v + (g.target[i] - v) * s);
    const after = [n.yaw, n.pitch, n.distance, ...n.target];
    this.moving = after.some((v, i) => Math.abs(v - before[i]) > 2e-4);
  }

  /** View-projection (reversed-Z free, WebGPU depth 0..1), its ray basis and the eye position. */
  matrices(aspect) {
    const { back, right, up } = this.axes(this.now);
    const eye = add(this.now.target, back, this.now.distance);
    const view = new Float32Array([
      right[0], up[0], back[0], 0, right[1], up[1], back[1], 0, right[2], up[2], back[2], 0,
      -dot(right, eye), -dot(up, eye), -dot(back, eye), 1]);
    const f = 1 / Math.tan(this.fov / 2), near = 0.05, far = 60;
    const lens = new Float32Array([
      f / aspect, 0, 0, 0, 0, f, 0, 0, this.offset[0], this.offset[1], far / (near - far), -1, 0, 0, near * far / (near - far), 0]);
    return { viewProj: multiply(lens, view), eye, right, up, back, tanX: aspect / f, tanY: 1 / f, offset: this.offset };
  }
}
