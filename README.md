# G-code Lens

[![tests](https://github.com/IIINouRIII/gcode-lens/actions/workflows/tests.yml/badge.svg)](https://github.com/IIINouRIII/gcode-lens/actions/workflows/tests.yml)
[![license: MIT](https://img.shields.io/badge/license-MIT-blue.svg)](LICENSE)

**Read a G-code file like a slicer report, in your browser.** Drop a file and
see every layer, the print time, the filament, the toolpath size and what each
feature costs. Scrub through the print and watch walls, infill, support, skirt
and bridges separate by colour.

No install. No account. No upload — the file is parsed on your computer.

![G-code Lens window: a 50-layer sample cube at layer 50, amber walls, blue infill, a 13m 24s estimate and 1.07 m of filament](docs/screenshot.png)

**[Open the app →](https://iiinouriii.github.io/gcode-lens/)** · a built-in
50-layer sample works without a file.

## Why

A G-code file is the last thing a slicer makes and the first thing a printer
runs. It holds the real path, the real time and the real material — but it is
usually read as a wall of text. G-code Lens turns that text into the report a
slicer shows, with the actual toolpath behind it. It is useful before a print,
when a print failed, and when a colleague sends you a file with no notes.

## What it reports

| Value | Meaning |
| --- | --- |
| Print time | A kinematic estimate from feedrate, distance and acceleration |
| Slicer time | The time the slicer wrote in a comment, when it exists |
| Filament | Metres, cm³ and grams at the file's diameter and density |
| Layers | Layer count, median layer height and Z range |
| Toolpath size | X × Y × Z extent of the print moves |
| Feature share | Path length per feature: outer wall, inner wall, infill, solid, support, skirt, bridge |
| Temperatures | Highest nozzle and bed temperature in the M104/M109/M140/M190 commands |
| Generator | The slicer named in the header, and the Marlin/Klipper flavor |

The viewer draws all layers up to the selected one, then repaints the current
layer at full strength. Travel moves are optional. Drag to pan, wheel to zoom,
double-click to reset. Click a bar in the layer chart to jump to that layer.

Exports: a full JSON report, a per-layer CSV, a copied text summary.

## How the time estimate works

Every move has a length, a feedrate and an acceleration. The model carries the
speed from the end of one move into the next, accelerates up to the feedrate,
and takes the shorter of the acceleration and cruise profiles:

```text
v1 = min(vmax, sqrt(v0² + 2·a·d))
t  = (v1 − v0) / a                         if v1 < vmax
t  = (vmax − v0) / a + (d − vmax²/2a) / vmax   otherwise
```

It has no look-ahead, so a file with many tiny segments reads a little slower
than the firmware. That is why the slicer time is shown next to it. Arc moves
(G2/G3 with I/J) are subdivided into 5° chords; the chord error at typical
radii is below 0.01 mm.

## How the parser works

- One pass over the text, line by line, with a modal state for G90/G91, M82/M83,
  G92 and the current feedrate.
- Layers come from `;LAYER:` (Cura), `;LAYER_CHANGE` + `;Z:` (PrusaSlicer,
  Orca, Bambu) or a Z change with XY movement when there are no markers.
- Features come from `;TYPE:` and `;FEATURE:` comments and are mapped to eight
  canonical groups. PrusaSlicer, Cura, Orca, Bambu and Simplify3D names are
  recognised.
- Filament is the sum of positive extruder movement. Retractions add to a debt;
  the next positive E movement repays the debt before it counts as printed
  material, so a retract/unretract pair adds nothing to the filament total.
- Metadata: slicer time, filament used, diameter, density, generator, flavor,
  nozzle and bed temperature.

## Files

| File | Role |
| --- | --- |
| `docs/app.js` | Parser, geometry, time model, CSV and JSON. No DOM. |
| `docs/ui.js` | Viewer, layer chart, controls, exports |
| `docs/index.html` | The page and its styles |
| `docs/sample-cube.gcode` | A generated 50-layer, 30 mm box with walls, infill, a bridge and a skirt |
| `tools/make-sample.mjs` | Rebuilds the sample deterministically |
| `tests/app.test.mjs` | 16 Node tests |
| `docs/tests.html` | 9 browser tests, including a real page load |

There is no build step and no dependency.

## Run it

Open `docs/index.html` in a browser. For the built-in sample, serve the folder:

```bash
python -m http.server 8790 --bind 127.0.0.1 --directory docs
# open http://127.0.0.1:8790/
# tests: http://127.0.0.1:8790/tests.html
```

## Test it

```bash
node --test tests/app.test.mjs
```

The 16 Node tests cover absolute and relative moves, relative extrusion, G92,
layer markers, Z-change layers, feature classification, arc length, retraction
debt, the time profile, duration parsing, CSV, the public report and the shipped
sample. The browser page runs the same parser and a page-level smoke test.

GitHub Actions runs the Node suite and checks that the sample generator still
produces the committed file.

## Limits

- It reads G-code, not a `.3mf` or a slicer project. Thumbnails and objects
  inside a 3MF are not read.
- The time is an estimate, not firmware. Junction deviation, pressure advance,
  input shaping, retraction speed and firmware look-ahead are not modelled.
- G2/G3 arcs with an R word are drawn as a straight chord; I/J arcs are exact
  to the chord tolerance.
- Units are millimetres. A G20 switch raises a warning and is not converted.
- Files are capped at 80 MB. Parsing is synchronous, so a very large file blocks
  the page for a moment.
- The viewer is a top view. It does not simulate the extruder or the printed
  surface.

## License

MIT.
