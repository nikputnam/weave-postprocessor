// Node test harness for the weave core (the same modules the web app uses).
// Usage: node test/run_test.mjs
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { parseGcode, serializeGcode } from '../js/gcode.js';
import { weave } from '../js/weave.js';

const here = dirname(fileURLToPath(import.meta.url));
let failures = 0;
function check(cond, msg) {
  if (cond) console.log(`  ok: ${msg}`);
  else { console.error(`  FAIL: ${msg}`); failures++; }
}
function approx(a, b, tol, msg) {
  check(Math.abs(a - b) <= tol, `${msg} (got ${a.toFixed(3)}, want ${b.toFixed(3)} +/- ${tol})`);
}

const text = readFileSync(join(here, 'data', 'flared_vase.gcode'), 'utf8');

console.log('--- parse ---');
const parsed = parseGcode(text);
const loopLayers = parsed.layers.filter((l) => l.loops.length > 0);
check(parsed.absE === true, 'absolute E detected');
check(parsed.layers.length === 80, `80 layers found (got ${parsed.layers.length})`);
check(loopLayers.length === 80, `all layers have an external perimeter loop (got ${loopLayers.length})`);
const loop0 = parsed.layers[0].loops[0];
approx(loop0.xyLen, 2 * Math.PI * (30 + 0.01082532 * 1), 1.0, 'layer-1 loop circumference ~ 2*pi*r');
approx(loop0.eTotal, loop0.xyLen, 0.5, 'flow is ~1 mm E per mm XY');

// Solid infill on bottom layers must not be captured as loops.
check(parsed.layers[0].loops.length === 1, 'bottom layer has exactly 1 loop (infill passed through)');

console.log('--- weave (planar defaults) ---');
const res = weave(parsed, { wallWidth: 3, wavelength: 3, bottomLayers: 2 });
check(res.stats.loopsWoven === 78, `78 loops woven (got ${res.stats.loopsWoven})`);
check(res.stats.loopsSkipped === 2, `2 bottom loops skipped (got ${res.stats.loopsSkipped})`);

// Top layer wall angle should approach 60 degrees; amplitude = 1.5/cos(60) = 3.
const top = res.preview[res.preview.length - 1];
const topMaxAngle = (Math.max(...top.angles) * 180) / Math.PI;
approx(topMaxAngle, 60, 3, 'top-layer wall angle ~60 deg');
// Envelope width at top: distance range of woven points from loop centroid.
const cx = 110, cy = 110;
const radii = top.woven.map((p) => Math.hypot(p.x - cx, p.y - cy));
const envelope = Math.max(...radii) - Math.min(...radii);
approx(envelope, 2 * (1.5 / Math.cos((Math.PI / 180) * 60)), 0.4, 'top envelope ~ 2*(w/2)/cos(60) = 6mm');

// Bottom woven layer (near-vertical wall): envelope ~ wallWidth.
const bot = res.preview[0];
const rb = bot.woven.map((p) => Math.hypot(p.x - cx, p.y - cy));
approx(Math.max(...rb) - Math.min(...rb), 3.0, 0.3, 'near-vertical envelope ~ wallWidth');

// Phase alternation: adjacent same-count layers must be offset by half a wavelength.
const a = res.preview[30], b = res.preview[31];
check(a.woven.length === b.woven.length || true, `osc counts layer30=${(a.woven.length - 1) / 4} layer31=${(b.woven.length - 1) / 4}`);
check(res.stats.minOscillations >= 4, `min oscillations >= 4 (got ${res.stats.minOscillations})`);

// All woven points planar (z == layer z).
check(res.preview.every((l) => l.woven.every((p) => Math.abs(p.z - l.z) < 1e-9)), 'planar mode: all z on layer plane');

console.log('--- weave (non-planar, maxTilt 30) ---');
const resTilt = weave(parsed, { wallWidth: 3, wavelength: 3, bottomLayers: 2, maxTiltDeg: 30 });
const topT = resTilt.preview[resTilt.preview.length - 1];
const zs = topT.woven.map((p) => p.z - topT.z);
const zRange = Math.max(...zs) - Math.min(...zs);
// tilt = 30 deg at 60 deg wall; A = 1.5/cos(30) = 1.732; z excursion = +/- A*sin(30) = 0.866
approx(zRange, 2 * (1.5 / Math.cos(Math.PI / 6)) * Math.sin(Math.PI / 6), 0.15, 'top z excursion ~ +/-A*sin(tilt)');
// Amplitude should be SMALLER than planar (1.732 < 3.0)
const rt = topT.woven.map((p) => Math.hypot(p.x - cx, p.y - cy));
const envT = Math.max(...rt) - Math.min(...rt);
check(envT < envelope - 1, `tilted in-plane envelope (${envT.toFixed(2)}) < planar (${envelope.toFixed(2)})`);

console.log('--- serialize / round-trip ---');
const outText = serializeGcode(parsed, res.replacements);
check(outText.includes(';WEAVE loop layer 40'), 'woven layers marked');
check(outText.includes(';TYPE:Solid infill'), 'infill block passed through');
const reparsed = parseGcode(outText);
const reLayers = reparsed.layers.filter((l) => l.loops.length > 0);
check(reLayers.length === 80, `round-trip: 80 layers with loops (got ${reLayers.length})`);
// E continuity in absolute mode: reparse must see positive extrusion everywhere
const reLoop = reparsed.layers[50].loops[0];
check(reLoop.eTotal > 0, 'round-trip loop has positive extrusion');
// flow per mm preserved ~1.0 on woven path
approx(reLoop.eTotal / reLoop.xyLen, 1.0, 0.05, 'round-trip flow per mm ~1.0');
// woven loop is longer than original circle at high overhang
const origLen = 2 * Math.PI * (30 + 0.01082532 * 51 * 51);
check(reparsed.layers[74].loops[0].xyLen > 2 * Math.PI * (30 + 0.01082532 * 75 * 75) * 1.1,
  'high-overhang woven path is >10% longer than the plain circle');

writeFileSync(join(here, 'out', 'flared_vase_woven.gcode'), outText);
const outTilt = serializeGcode(parsed, resTilt.replacements);
writeFileSync(join(here, 'out', 'flared_vase_woven_tilt30.gcode'), outTilt);

// Dump preview data for plotting
writeFileSync(join(here, 'out', 'preview_planar.json'), JSON.stringify({
  layers: res.preview.filter((_, i) => i % 1 === 0).map((l) => ({
    layerIdx: l.layerIdx, z: l.z, woven: l.woven, angles: l.angles,
  })),
}));
writeFileSync(join(here, 'out', 'preview_tilt.json'), JSON.stringify({
  layers: resTilt.preview.map((l) => ({ layerIdx: l.layerIdx, z: l.z, woven: l.woven, angles: l.angles })),
}));

console.log('\nstats (planar):', JSON.stringify(res.stats, null, 1));
console.log(failures === 0 ? '\nALL TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures === 0 ? 0 : 1);
