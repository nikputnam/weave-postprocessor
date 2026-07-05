# Weave G-code Post-Processor

A browser-based post-processor that turns single-perimeter G-code into
constant-thickness **weave** toolpaths for clay (and other paste) printing,
after the [WeaveSlicer](https://handandmachine.org/index.php/2023/10/22/weaveslicer/)
algorithm by Camila Friedman-Gerlicz and Leah Buechley (Hand and Machine Lab,
UNM — [CHI 2024 paper](https://dl.acm.org/doi/10.1145/3613904.3642622),
[reference implementation](https://github.com/Hand-and-Machine/extruder-turtle-Rhino), MIT).

Unlike the reference implementation, this tool needs no Rhino/Grasshopper —
just a slicer that emits labeled G-code (PrusaSlicer by default) and a web
browser.

## How it works

Each layer's external-perimeter loop is resampled into 4·k equidistant points
(one oscillation = interior, mid, exterior, mid). The local wall angle θ at a
point is the angle from vertical of the vector to the closest point on the
adjacent layer's loop. The zigzag amplitude is `(wall/2)/cos θ`, so the wall
measured perpendicular to the surface stays constant regardless of overhang.
Alternate layers shift phase by half a wavelength so the zigzags cross and
bond — the "weave" that makes steep clay overhangs printable.

**Non-planar extension** (`Max oscillation tilt`): tilts the oscillation plane
about the local contour tangent toward the surface perpendicular, up to the
given angle φ. The amplitude requirement relaxes to `(wall/2)/cos(θ−φ)` and
the path picks up a Z modulation of ±A·sin φ. At full tilt the oscillation is
perpendicular to the wall and the 1/cos amplitude growth disappears entirely.
Experimental — check nozzle clearance before printing steep tilts.

Two interchangeable implementations, verified byte-identical on the test
files (`test/compare_ports.sh`):

- **Web app** (`index.html`) — drag-and-drop, live 3D preview of the weave.
- **Python script** (`weave_post.py`, single file, stdlib only) — runs inside
  PrusaSlicer as a post-processing script, so export produces woven G-code
  directly.

## Usage — web app

1. Slice your model in PrusaSlicer with:
   - **1 perimeter**, **0% infill**, **0 top solid layers**
   - a few bottom solid layers if you want a base (they pass through unmodified)
   - **spiral vase OFF** (the weave replaces it)
   - clay-appropriate layer height / extrusion width for your printer
2. Open `index.html` (serve the directory with any static server, e.g.
   `python3 -m http.server`, or host it anywhere) and drop the `.gcode` file in.
3. Adjust wall thickness, wavelength, seam angle, tilt; inspect the preview
   (color = local wall angle, blue → red).
4. Download the woven G-code.

Extrusion is rescaled per-move so the flow *per millimeter of path* matches the
original slice; the weave's longer path automatically deposits the extra
material that builds the constant-thickness wall.

## Usage — PrusaSlicer post-processing script

Use the web app first to find parameters you like (same names, same defaults),
then bake them into PrusaSlicer: *Print Settings → Output options →
Post-processing scripts*. PrusaSlicer appends the G-code path as the last
argument; the script edits the file in place.

macOS / Linux:

```
/usr/bin/env python3 /path/to/weave_post.py --wall-width 3 --wavelength 3 --bottom-layers 2
```

Windows (point at your python.exe):

```
C:\Python312\python.exe C:\path\to\weave_post.py --wall-width 3 --wavelength 3 --bottom-layers 2
```

Options: `--wall-width`, `--wavelength`, `--mode {center,inside,outside}`,
`--seam-angle`, `--bottom-layers`, `--max-wall-angle`, `--max-tilt`,
`--osc-quantum`, `--flow-scale`. Standalone use (keeps the input untouched):
`python3 weave_post.py --output out.gcode in.gcode`. Requires Python ≥ 3.8,
no packages. Stats are printed to stderr.

## Layout

- `js/geometry.js` — 2D loop utilities (resampling, closest point, normals)
- `js/gcode.js` — PrusaSlicer-flavor parser/serializer (everything not
  positively identified as a replaceable perimeter loop passes through verbatim)
- `js/weave.js` — the algorithm; pure, no DOM — reusable in Node or a future
  Python port
- `js/preview.js`, `js/main.js`, `index.html` — Three.js preview + UI

## Tests

```
python3 test/make_test_gcode.py     # synthetic flared-vase fixture
node test/run_test.mjs              # core algorithm tests
python3 test/make_test_stl.py      # STL for slicing with real PrusaSlicer
<PrusaSlicer> --export-gcode test/data/flared_vase.stl --perimeters 1 \
  --fill-density 0 --top-solid-layers 0 --bottom-solid-layers 2 \
  --layer-height 0.3 --first-layer-height 0.3 --skirts 0 \
  --output test/data/flared_vase_prusa.gcode
node test/run_test_prusa.mjs        # pipeline test against real slicer output
node test/run_test_legs.mjs         # contour-count transition regression
sh test/compare_ports.sh            # Python port byte-identical to JS
python3 test/plot_weave.py          # visual verification plots
```

## Known limitations (v1)

- Wall angles are measured against the union of the adjacent layer's contours,
  so contour-count transitions (a body splitting into legs) work; genuinely
  bridge-like regions (e.g. the crotch of a split) clamp at the max wall angle,
  as in the original.
- Wipe/retraction moves after a woven loop retrace the *original* contour.
- Assumes PrusaSlicer marker comments (`;LAYER_CHANGE`, `;Z:`, `;TYPE:`).
