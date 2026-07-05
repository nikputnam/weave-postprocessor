// Generate JS reference outputs for the Python-port byte-comparison test
// (test/compare_ports.sh). Configs must match that script exactly.
import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';

import { parseGcode, serializeGcode } from '../js/gcode.js';
import { weave } from '../js/weave.js';

const here = dirname(fileURLToPath(import.meta.url));

const CONFIGS = [
  ['flared_vase.gcode', 'ref_vase.gcode', { wallWidth: 3, wavelength: 3, bottomLayers: 2 }],
  ['flared_vase.gcode', 'ref_vase_tilt.gcode', { wallWidth: 3, wavelength: 3, bottomLayers: 2, maxTiltDeg: 30 }],
  ['flared_vase_prusa.gcode', 'ref_prusa.gcode', { wallWidth: 1.6, wavelength: 2.4, bottomLayers: 2 }],
  ['legs.gcode', 'ref_legs.gcode', { wallWidth: 3, wavelength: 3, mode: 'inside', seamAngleDeg: 45 }],
];

for (const [input, output, opts] of CONFIGS) {
  const parsed = parseGcode(readFileSync(join(here, 'data', input), 'utf8'));
  const res = weave(parsed, opts);
  const text = serializeGcode(parsed, res.replacements);
  writeFileSync(join(here, 'out', output), text.endsWith('\n') ? text : text + '\n');
  console.log(`${output}: ${res.stats.loopsWoven} loops woven`);
}
