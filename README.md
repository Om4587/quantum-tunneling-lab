# Quantum Tunneling Lab

## Download

**[Download Quantum Tunneling Lab for Windows](https://github.com/Om4587/quantum-tunneling-lab/releases/latest/download/Quantum.Tunneling.Lab.exe)** (one file, no installation)

- [Theory booklet in simple words (PDF)](https://github.com/Om4587/quantum-tunneling-lab/releases/latest/download/Through.the.Wall.-.quantum.tunneling.in.simple.words.pdf)
- [How it was built (video)](https://github.com/Om4587/quantum-tunneling-lab/releases/latest/download/How.it.was.built.reel.mp4)

The program is not digitally signed, so Windows may show "Windows protected your PC". Choose *More info*, then *Run anyway*.
The very first start can take up to half a minute.

A Windows program that solves the Schrödinger equation live on the graphics card and shows electrons
tunneling through barriers, out of nuclei, off microscope tips and out of atoms.

**Run it:** double-click `dist\Quantum Tunneling Lab.exe`. It is one file, needs no installation and
never uses the network. It needs Windows 11 (or Windows 10 with Microsoft Edge WebView2) and a
graphics card from roughly the last eight years.

## What is inside

| Workspace | What it does |
|---|---|
| Simulate | Nine experiments, in 2-D or 3-D, with live measurements next to exact results |
| Exact theory | Transmission of any barrier shape, resonances, currents, half-lives of real nuclei |
| Atom microscope | Quantum corrals: move single iron atoms on copper and watch the electron waves |

Press `?` in the program for the keys and `Ctrl K` to find anything.

The booklet `dist\Through the Wall - quantum tunneling in simple words.pdf` explains every theory in the lab
in plain language, with drawings calculated by the lab's own code.

## How it works

- `app/js/gpu/solver.js` advances the wave: potential kick, exact kinetic step, potential kick. The
  kinetic step splits exactly by axis, so `fft.js` writes one fused program per axis (transform,
  phase, transform back) that touches memory once.
- `app/js/physics/` holds the independent double-precision theory it is compared with, the nine
  experiments, and the multiple-scattering model of the corral.
- `app/js/gpu/volume.js` and `surface.js` draw the picture; `trails.js` moves the quantum
  trajectories.
- `host/Program.cs` is the window. It starts the engine with `--force_high_performance_gpu`, because
  otherwise laptops with two graphics cards run it on the slow one.

## Build and test

```powershell
powershell -ExecutionPolicy Bypass -File tools\build.ps1   # makes dist\Quantum Tunneling Lab.exe
python tests\run_physics.py                                 # simulation and theory against exact results
python tests\run_app.py                                     # every control, with real clicks and drags
python tests\run_program.py                                 # the finished program: Save windows, full screen
python tools\make_reel.py film                              # the "how it was built" film, into dist\
python tools\make_book.py pictures                          # the booklet's photographs, into book\pictures\
python tools\make_book.py pdf                               # the booklet, into dist\ (checks its own numbers and layout)
```

Building needs only the C# compiler that is part of Windows. The tests need Python 3 and Microsoft Edge.

## Known limits

- One particle at a time, except in "Two electrons". No spin, no relativity.
- The nucleus in "Alpha decay" has a lowered wall so that it decays while you watch. Real half-lives
  are under Exact theory, Radioactive nuclei.
- A narrow resonance can sit about 10 meV off its exact energy on the standard grid.
- The microscope tip has no exact solution to compare with; the flat-surface value is shown for scale.

`host/lib` contains Microsoft's WebView2 components (see `WebView2-LICENSE.txt`).
