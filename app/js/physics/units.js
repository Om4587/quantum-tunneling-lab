/**
 * Units. hbar has the same numerical value in every system used here, because each
 * pairs its energy and time units so that energy x time stays 1e-15 eV s:
 *   eV with fs (atoms), meV with ps (chips), MeV with 1e-21 s (nuclei).
 */
export const HBAR = 0.6582119569;

const HBARC = 197.3269804;            // eV nm = MeV fm
const ELECTRON = 510998.95;           // mc², eV
export const KIN_ELECTRON = HBARC ** 2 / (2 * ELECTRON);   // hbar²/2m, eV nm²
export const E2 = 1.439964548;        // e²/4πε0, eV nm = MeV fm
const AMU = 931.49410242;             // MeV

export const UNITS = {
  atomic: { energy: 'eV', length: 'nm', time: 'fs' },
  chip: { energy: 'meV', length: 'nm', time: 'ps' },
  nuclear: { energy: 'MeV', length: 'fm', time: 'zs' },
};

/** hbar²/2m for an electron of effective mass m (in electron masses), eV nm². */
export const kinElectron = (m = 1) => KIN_ELECTRON / m;
/** The same in meV nm². */
export const kinChip = (m) => 1000 * KIN_ELECTRON / m;
/** hbar²/2m for a reduced mass in atomic mass units, MeV fm². */
export const kinNuclear = (u) => HBARC ** 2 / (2 * AMU * u);

export const waveNumber = (E, kin) => Math.sqrt(Math.max(E, 0) / kin);
export const speed = (k, kin) => 2 * kin * k / HBAR;

// Atomic units, for the strong-field experiment.
export const AU = { length: 0.0529177211, energy: 27.211386, time: 0.02418884326, field: 514.2206747 };
/** Peak field (eV/nm) of a linearly polarised laser with intensity in W/cm². */
export const laserField = (intensity) => AU.field * Math.sqrt(intensity / 3.50944758e16);
/** Photon energy (eV) at a wavelength in nm. */
export const photonEnergy = (nm) => 1239.841984 / nm;
