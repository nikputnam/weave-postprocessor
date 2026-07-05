// Validate the pipeline against real PrusaSlicer CLI output.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { parseGcode, serializeGcode } from '../js/gcode.js';
import { weave } from '../js/weave.js';

const here = dirname(fileURLToPath(import.meta.url));
let failures = 0;
const check = (cond, msg) => {
  if (cond) console.log(`  ok: ${msg}`);
  else { console.error(`  FAIL: ${msg}`); failures++; }
};

const text = readFileSync(join(here, 'data', 'flared_vase_prusa.gcode'), 'utf8');
const t0 = Date.now();
const parsed = parseGcode(text);
console.log(`parsed ${parsed.lines.length} lines in ${Date.now() - t0} ms`);

const loopLayers = parsed.layers.filter((l) => l.loops.length > 0);
console.log(`layers: ${parsed.layers.length}, layers with loops: ${loopLayers.length}, absE: ${parsed.absE}`);
check(parsed.layers.length >= 260 && parsed.layers.length <= 270, `~267 layers at 0.3mm (got ${parsed.layers.length})`);
check(loopLayers.length === parsed.layers.length, 'every layer yields exactly one external perimeter loop');
check(loopLayers.every((l) => l.loops.length === 1), 'no layer has more than one loop');

// loop circumference sanity at mid-height
const mid = loopLayers[Math.floor(loopLayers.length / 2)];
const rMid = 30 + (Math.tan(Math.PI / 3) / 160) * mid.z * mid.z;
check(Math.abs(mid.loops[0].xyLen - 2 * Math.PI * rMid) < 4,
  `mid-layer circumference ~2*pi*r (got ${mid.loops[0].xyLen.toFixed(1)}, want ${(2 * Math.PI * rMid).toFixed(1)})`);

const t1 = Date.now();
const res = weave(parsed, { wallWidth: 1.6, wavelength: 2.4, bottomLayers: 2, oscQuantum: 8 });
console.log(`weave in ${Date.now() - t1} ms:`, JSON.stringify(res.stats));
check(res.stats.loopsWoven >= 260, `nearly all loops woven (got ${res.stats.loopsWoven})`);
check(res.stats.maxWallAngleSeen > 55 && res.stats.maxWallAngleSeen <= 62,
  `max wall angle ~60 deg (got ${res.stats.maxWallAngleSeen.toFixed(1)})`);

const t2 = Date.now();
const out = serializeGcode(parsed, res.replacements);
console.log(`serialize in ${Date.now() - t2} ms`);
const reparsed = parseGcode(out);
const reLoops = reparsed.layers.filter((l) => l.loops.length > 0);
check(reLoops.length === loopLayers.length, `round-trip preserves layer count (${reLoops.length})`);
check(out.match(/G92 E/g).length >= res.stats.loopsWoven, 'absolute-E resync after each woven loop');

// E monotonicity between resyncs: reparse found positive extrusion loops
check(reparsed.layers[100].loops[0].eTotal > 0, 'reparsed woven loop extrudes');

writeFileSync(join(here, 'out', 'flared_vase_prusa_woven.gcode'), out);
console.log(failures === 0 ? '\nPRUSA GCODE TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures ? 1 : 0);
