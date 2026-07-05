// UI glue: file loading, parameter panel, preview, export.

import { parseGcode, serializeGcode } from './gcode.js';
import { weave, defaultOptions } from './weave.js';
import { Preview } from './preview.js';

const $ = (id) => document.getElementById(id);

const state = {
  fileName: null,
  parsed: null,
  result: null,
};

const preview = new Preview($('canvas'));

// ---- parameter panel ----

const paramDefs = [
  { id: 'wallWidth', label: 'Wall thickness (mm)', min: 0.5, max: 20, step: 0.1 },
  { id: 'wavelength', label: 'Wavelength (mm)', min: 0.5, max: 30, step: 0.1 },
  { id: 'seamAngleDeg', label: 'Seam angle (°)', min: -180, max: 180, step: 1 },
  { id: 'bottomLayers', label: 'Skip bottom layers', min: 0, max: 50, step: 1 },
  { id: 'maxTiltDeg', label: 'Max oscillation tilt (°)', min: 0, max: 89, step: 1 },
  { id: 'maxWallAngleDeg', label: 'Max wall angle (°)', min: 30, max: 89, step: 1 },
  { id: 'oscQuantum', label: 'Oscillation quantum', min: 1, max: 16, step: 1 },
  { id: 'flowScale', label: 'Flow scale', min: 0.1, max: 3, step: 0.05 },
];

function buildParams() {
  const panel = $('params');
  for (const def of paramDefs) {
    const row = document.createElement('label');
    row.className = 'param';
    row.innerHTML = `<span>${def.label}</span>
      <input type="number" id="${def.id}" min="${def.min}" max="${def.max}"
             step="${def.step}" value="${defaultOptions[def.id]}">`;
    panel.appendChild(row);
  }
  const modeRow = document.createElement('label');
  modeRow.className = 'param';
  modeRow.innerHTML = `<span>Weave placement</span>
    <select id="mode">
      <option value="center" selected>Centered on contour</option>
      <option value="inside">Inside contour</option>
      <option value="outside">Outside contour</option>
    </select>`;
  panel.appendChild(modeRow);

  panel.addEventListener('input', debounce(reprocess, 250));
}

function readOptions() {
  const opts = {};
  for (const def of paramDefs) opts[def.id] = parseFloat($(def.id).value);
  opts.mode = $('mode').value;
  return opts;
}

// ---- processing ----

function loadFile(name, text) {
  state.fileName = name;
  try {
    state.parsed = parseGcode(text);
  } catch (err) {
    setStatus(`Failed to parse: ${err.message}`, true);
    return;
  }
  const nLoops = state.parsed.layers.reduce((s, l) => s + l.loops.length, 0);
  if (nLoops === 0) {
    setStatus(`No external-perimeter loops found in ${name}. ` +
      'Slice with 1 perimeter and verbose G-code (PrusaSlicer default markers required).', true);
    return;
  }
  $('drop-hint').style.display = 'none';
  state.needsViewReset = true;
  reprocess();
}

function reprocess() {
  if (!state.parsed) return;
  const opts = readOptions();
  const t0 = performance.now();
  state.result = weave(state.parsed, opts);
  const ms = performance.now() - t0;
  const s = state.result.stats;

  preview.setData(state.result.preview, opts.maxWallAngleDeg, state.needsViewReset);
  state.needsViewReset = false;
  const maxLayer = Math.max(0, ...state.result.preview.map((l) => l.layerIdx));
  const slider = $('layer-hi');
  slider.max = maxLayer;
  if (parseInt(slider.value, 10) > maxLayer || slider.dataset.untouched !== 'false') {
    slider.value = maxLayer;
  }
  applyLayerRange();

  setStatus(
    `${state.fileName} — ${s.loopsWoven} loops woven, ${s.loopsSkipped} skipped · ` +
    `oscillations ${s.minOscillations}–${s.maxOscillations} · ` +
    `max wall angle ${s.maxWallAngleSeen.toFixed(1)}° · ` +
    `path length ×${(s.lengthAfter / Math.max(1, s.lengthBefore)).toFixed(2)} · ${ms.toFixed(0)} ms`
  );
  $('download').disabled = false;
}

function download() {
  if (!state.result) return;
  const text = serializeGcode(state.parsed, state.result.replacements);
  const blob = new Blob([text], { type: 'text/plain' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = state.fileName.replace(/\.gcode$/i, '') + '_weave.gcode';
  a.click();
  URL.revokeObjectURL(a.href);
}

// ---- wiring ----

function setStatus(msg, isError = false) {
  const el = $('status');
  el.textContent = msg;
  el.classList.toggle('error', isError);
}

function applyLayerRange() {
  preview.setLayerRange(parseInt($('layer-lo').value, 10), parseInt($('layer-hi').value, 10));
}

function debounce(fn, ms) {
  let t;
  return (...args) => { clearTimeout(t); t = setTimeout(() => fn(...args), ms); };
}

buildParams();

$('file-input').addEventListener('change', (ev) => {
  const f = ev.target.files[0];
  if (f) f.text().then((text) => loadFile(f.name, text));
});

const dropZone = document.body;
dropZone.addEventListener('dragover', (ev) => { ev.preventDefault(); });
dropZone.addEventListener('drop', (ev) => {
  ev.preventDefault();
  const f = ev.dataTransfer.files[0];
  if (f) f.text().then((text) => loadFile(f.name, text));
});

$('layer-lo').addEventListener('input', applyLayerRange);
$('layer-hi').addEventListener('input', () => {
  $('layer-hi').dataset.untouched = 'false';
  applyLayerRange();
});
$('show-original').addEventListener('change', (ev) => preview.setShowOriginal(ev.target.checked));
$('download').addEventListener('click', download);

// for debugging / headless tests
window.weaveApp = { state, preview };
