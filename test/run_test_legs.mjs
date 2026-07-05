// Regression test for contour-count transitions (single body splitting into
// two legs): every point must measure its wall angle against the nearest
// reference contour, not one centroid-matched loop. Uses the user-provided
// test/data/legs.gcode (2 loops on layers 0-12, 1 on 13-101, 2 on 102-140).
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { parseGcode } from '../js/gcode.js';
import { weave } from '../js/weave.js';

const here = dirname(fileURLToPath(import.meta.url));
let failures = 0;
const check = (cond, msg) => {
  if (cond) console.log(`  ok: ${msg}`);
  else { console.error(`  FAIL: ${msg}`); failures++; }
};

const parsed = parseGcode(readFileSync(join(here, 'data', 'legs.gcode'), 'utf8'));
const counts = parsed.layers.map((l) => l.loops.length);
check(counts[0] === 2 && counts[13] === 1 && counts[102] === 2,
  `loop-count profile 2/1/2 at layers 0/13/102 (got ${counts[0]}/${counts[13]}/${counts[102]})`);

const res = weave(parsed, { wallWidth: 3, wavelength: 3 });
check(res.stats.loopsWoven === 193, `193 loops woven (got ${res.stats.loopsWoven})`);

// The 1->2 split: layer 101 must NOT hit the max-wall-angle clamp anywhere.
// Before the union fix, ~half its points clamped at 80 deg.
const l101 = res.preview.filter((l) => l.layerIdx === 101);
check(l101.length === 1, 'layer 101 has one woven loop');
const maxDeg = (Math.max(...l101[0].angles) * 180) / Math.PI;
check(maxDeg < 65, `layer 101 max wall angle sane (got ${maxDeg.toFixed(1)}, want < 65)`);

// The 2->1 merge: both leg loops at layer 12 weave, with only a small genuine
// bridge region near the crotch.
const l12 = res.preview.filter((l) => l.layerIdx === 12);
check(l12.length === 2, 'layer 12 weaves both leg loops');
for (const l of l12) {
  const over70 = l.angles.filter((a) => (a * 180) / Math.PI > 70).length;
  check(over70 < l.angles.length * 0.05, `layer-12 loop: bridge region small (${over70}/${l.angles.length} pts > 70 deg)`);
}

console.log(failures === 0 ? '\nLEGS TESTS PASSED' : `\n${failures} FAILURES`);
process.exit(failures ? 1 : 0);
