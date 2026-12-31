/** Runs slices of a long calculation on another processor core. */
import { densityAt } from './corral.js';
import { currentAt } from './shapes.js';

const JOBS = {
  spectrum: ({ atoms, dark, x, y, energies }) => energies.map((E) => densityAt(atoms, E, dark, x, y)),
  current: ({ id, v, fermi, volts }) => volts.map((U) => currentAt(id, v, U, fermi)),
};
onmessage = ({ data: { id, job, input } }) => postMessage({ id, result: JOBS[job](input) });
