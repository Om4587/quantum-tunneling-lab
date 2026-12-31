/**
 * Electrons on a copper surface scattering from single atoms.
 *
 * The surface electrons of Cu(111) form a two-dimensional gas. Each iron atom is a
 * point that scatters circular waves (Heller, Crommie, Lutz and Eigler, Nature 369,
 * 464, 1994). Summing every bounce between every pair of atoms is a linear system;
 * its solution gives the local density of states, which is what a scanning
 * tunneling microscope sees.
 */
import { KIN_ELECTRON } from './units.js';

export const SURFACE = {
  bottom: -0.44,                       // bottom of the surface band, eV from the Fermi level
  kin: KIN_ELECTRON / 0.38,            // hbar²/2m*, eV nm²
  lattice: 0.2556,                     // spacing of copper atoms, nm
  decay: 10.9,                         // 1/nm: the tunnel current falls as exp(-2 decay z)
};

/** Bessel functions J0 and Y0 (rational fits, about 1e-8). */
export function bessel0(x) {
  if (x < 8) {
    const y = x * x;
    const j = (57568490574 + y * (-13362590354 + y * (651619640.7 + y * (-11214424.18 + y * (77392.33017 - y * 184.9052456)))))
      / (57568490411 + y * (1029532985 + y * (9494680.718 + y * (59272.64853 + y * (267.8532712 + y)))));
    const p = (-2957821389 + y * (7062834065 + y * (-512359803.6 + y * (10879881.29 + y * (-86327.92757 + y * 228.4622733)))))
      / (40076544269 + y * (745249964.8 + y * (7189466.438 + y * (47447.2647 + y * (226.1030244 + y)))));
    return [j, p + 0.636619772 * j * Math.log(x)];
  }
  const z = 8 / x, y = z * z, a = x - 0.785398164, s = Math.sqrt(0.636619772 / x);
  const p = 1 + y * (-0.1098628627e-2 + y * (0.2734510407e-4 + y * (-0.2073370639e-5 + y * 0.2093887211e-6)));
  const q = z * (-0.1562499995e-1 + y * (0.1430488765e-3 + y * (-0.6911147651e-5 + y * (0.7621095161e-6 - y * 0.934945152e-7))));
  return [s * (Math.cos(a) * p - Math.sin(a) * q), s * (Math.sin(a) * p + Math.cos(a) * q)];
}

export const waveNumberAt = (E) => Math.sqrt(Math.max(E - SURFACE.bottom, 1e-4) / SURFACE.kin);

/**
 * Scattering strength of one atom, (e^{2iδ} - 1)/2. dark = 1 is a "black dot" that
 * swallows what hits it (iron on copper comes close); dark = 0 only bounces waves.
 */
export const strength = (dark) => -1 + dark / 2;

/** Solve (1 - s H) X = s for the multiple-scattering matrix X (complex, n x n, [re, im] interleaved). */
export function scatteringMatrix(atoms, k, dark, rhs = null) {
  const n = atoms.length, s = strength(dark), A = new Float64Array(2 * n * n);
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const o = 2 * (i * n + j);
    if (i === j) { A[o] = 1; continue; }
    const [a, b] = bessel0(Math.max(0.2, k * Math.hypot(atoms[i][0] - atoms[j][0], atoms[i][1] - atoms[j][1])));
    A[o] = -s * a;
    A[o + 1] = -s * b;
  }
  const m = rhs ? 1 : n, B = new Float64Array(2 * n * m);
  if (rhs) for (let i = 0; i < 2 * n; i++) B[i] = s * rhs[i];
  else for (let i = 0; i < n; i++) B[2 * (i * n + i)] = s;
  // Gaussian elimination with partial pivoting.
  for (let c = 0; c < n; c++) {
    let p = c, best = 0;
    for (let r = c; r < n; r++) { const o = 2 * (r * n + c), v = A[o] ** 2 + A[o + 1] ** 2; if (v > best) { best = v; p = r; } }
    if (p !== c) {
      for (let j = 0; j < 2 * n; j++) { const t = A[2 * c * n + j]; A[2 * c * n + j] = A[2 * p * n + j]; A[2 * p * n + j] = t; }
      for (let j = 0; j < 2 * m; j++) { const t = B[2 * c * m + j]; B[2 * c * m + j] = B[2 * p * m + j]; B[2 * p * m + j] = t; }
    }
    const d = 2 * (c * n + c), dr = A[d], di = A[d + 1], q = 1 / (dr * dr + di * di);
    for (let r = c + 1; r < n; r++) {
      const o = 2 * (r * n + c), fr = (A[o] * dr + A[o + 1] * di) * q, fi = (A[o + 1] * dr - A[o] * di) * q;
      if (fr === 0 && fi === 0) continue;
      for (let j = c + 1; j < n; j++) {
        const u = 2 * (c * n + j), v = 2 * (r * n + j);
        A[v] -= fr * A[u] - fi * A[u + 1];
        A[v + 1] -= fr * A[u + 1] + fi * A[u];
      }
      for (let j = 0; j < m; j++) {
        const u = 2 * (c * m + j), v = 2 * (r * m + j);
        B[v] -= fr * B[u] - fi * B[u + 1];
        B[v + 1] -= fr * B[u + 1] + fi * B[u];
      }
    }
  }
  for (let c = n - 1; c >= 0; c--) {
    const d = 2 * (c * n + c), dr = A[d], di = A[d + 1], q = 1 / (dr * dr + di * di);
    for (let j = 0; j < m; j++) {
      const u = 2 * (c * m + j);
      let br = B[u], bi = B[u + 1];
      for (let i = c + 1; i < n; i++) {
        const o = 2 * (c * n + i), v = 2 * (i * m + j);
        br -= A[o] * B[v] - A[o + 1] * B[v + 1];
        bi -= A[o] * B[v + 1] + A[o + 1] * B[v];
      }
      B[u] = (br * dr + bi * di) * q;
      B[u + 1] = (bi * dr - br * di) * q;
    }
  }
  return B;
}

/** Outgoing waves from every atom, seen at one point. */
function wavesAt(atoms, k, x, y) {
  const h = new Float64Array(2 * atoms.length);
  atoms.forEach(([ax, ay], i) => { [h[2 * i], h[2 * i + 1]] = bessel0(Math.max(0.25, k * Math.hypot(x - ax, y - ay))); });
  return h;
}

/** Density of states at a point relative to bare copper, at energy E (eV from the Fermi level). */
export function densityAt(atoms, E, dark, x, y) {
  if (!atoms.length) return 1;
  const k = waveNumberAt(E), h = wavesAt(atoms, k, x, y), a = scatteringMatrix(atoms, k, dark, h);
  let re = 1;
  for (let i = 0; i < atoms.length; i++) re += h[2 * i] * a[2 * i] - h[2 * i + 1] * a[2 * i + 1];
  return Math.max(0, re);
}

/** Amplitudes with which each atom re-emits a wave started at the tip. */
export function launchedFrom(atoms, E, dark, x, y) {
  const k = waveNumberAt(E);
  return atoms.length ? scatteringMatrix(atoms, k, dark, wavesAt(atoms, k, x, y)) : new Float64Array(0);
}

const ZEROS = [2.404826, 5.520078, 8.653728, 11.791534, 14.930918];
/** Energies of round standing waves in a circle with perfectly hard walls. */
export const circleLevels = (R) => ZEROS.map((z) => SURFACE.bottom + SURFACE.kin * (z / R) ** 2);

/** Nearest place on the copper crystal where an extra atom can sit. */
export function snap([x, y]) {
  const a = SURFACE.lattice, row = Math.round(y / (a * 0.8660254)), shift = (row & 1) * 0.5;
  return [(Math.round(x / a - shift) + shift) * a, row * a * 0.8660254];
}

const ring = (n, f) => Array.from({ length: n }, (_, i) => f(2 * Math.PI * i / n));
/** Evenly spaced atoms along a closed outline given as a function of angle. */
function along(n, f) {
  const fine = ring(2000, f), length = [0];
  for (let i = 1; i <= fine.length; i++) { const p = fine[i % fine.length], q = fine[i - 1]; length.push(length[i - 1] + Math.hypot(p[0] - q[0], p[1] - q[1])); }
  const total = length[length.length - 1];
  return Array.from({ length: n }, (_, i) => { const d = total * i / n; return fine[Math.max(0, length.findIndex((l) => l >= d)) % fine.length]; });
}

/** Ready-made arrangements. size is the radius in nm, n the number of atoms. */
export const SHAPES = {
  circle: { name: 'Circle', n: 48, size: 7.13, make: (n, R) => ring(n, (a) => [R * Math.cos(a), R * Math.sin(a)]) },
  ellipse: { name: 'Ellipse', n: 36, size: 7.13, make: (n, R) => along(n, (a) => [R * Math.cos(a), R * 0.866 * Math.sin(a)]) },
  stadium: { name: 'Stadium', n: 56, size: 8.2, make: (n, R) => along(n, (a) => { const r = 0.52 * R, l = 0.48 * R, c = Math.cos(a), s = Math.sin(a); return [Math.sign(c) * l * Math.min(1, Math.abs(c) * 2.2) + r * c, r * s]; }) },
  square: { name: 'Square', n: 48, size: 6.2, make: (n, R) => along(n, (a) => { const c = Math.cos(a), s = Math.sin(a), m = Math.max(Math.abs(c), Math.abs(s)); return [R * c / m, R * s / m]; }) },
  triangle: { name: 'Triangle', n: 45, size: 8, make: (n, R) => along(n, (a) => { const w = 2 * Math.PI / 3, b = ((a % w) + w) % w - w / 2, r = R * 0.5 / Math.cos(b); return [r * Math.cos(a + Math.PI / 2 - w / 2), -r * Math.sin(a + Math.PI / 2 - w / 2)]; }) },
  pair: { name: 'Two atoms', n: 2, size: 3, make: (n, R) => [[-R / 2, 0], [R / 2, 0]] },
};
