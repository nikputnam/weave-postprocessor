// G-code parser / serializer for perimeter post-processing.
//
// Targets PrusaSlicer-flavored output (";LAYER_CHANGE", ";Z:", ";TYPE:External
// perimeter" markers), which PrusaSlicer emits by default. The file is split
// into an ordered list of segments: {kind:'raw', lines} passed through
// verbatim, and {kind:'loop', ...} — a closed external-perimeter extrusion
// chain eligible for replacement. Everything the parser does not positively
// identify as a replaceable loop stays byte-identical in the output.

import { dist2D, polylineLength2D } from './geometry.js';

// PrusaSlicer labels steep perimeter segments ";TYPE:Overhang perimeter"; for
// the single-perimeter workflow these are part of the same loop as the
// external perimeter, so both count and a switch between them must not break
// the extrusion chain.
const EXT_PERIMETER_RE = /external perimeter|overhang perimeter/i;

function parseWords(line) {
  // Strip comment, split into letter/value words.
  const semi = line.indexOf(';');
  const body = (semi >= 0 ? line.slice(0, semi) : line).trim();
  if (!body) return null;
  const words = {};
  for (const m of body.matchAll(/([A-Za-z])\s*(-?\d*\.?\d+)/g)) {
    words[m[1].toUpperCase()] = parseFloat(m[2]);
  }
  const cmd = body.match(/^([GMT]\d+)/i);
  return { cmd: cmd ? cmd[1].toUpperCase() : null, words };
}

export function parseGcode(text) {
  const lines = text.split(/\r?\n/);
  const segments = [];
  const layers = []; // {z, index, loops: [loopSegment,...]}

  // machine state
  let x = 0, y = 0, z = 0;
  let eReg = 0;          // raw E register value (resets on G92)
  let absE = true;       // M82/M83
  let type = '';         // current ;TYPE:
  let feed = 0;          // last F on an extruding move
  let travelFeed = 0;    // last F on a travel move
  let layerIdx = -1;
  let lastTravelLine = -1; // index of most recent XY travel move line

  let rawStart = 0;      // first line index of the pending raw block
  let chain = null;      // open extrusion chain being accumulated

  const ensureLayer = () => {
    if (layerIdx < 0) { layerIdx = 0; layers.push({ z, index: 0, loops: [] }); }
  };

  const closeChain = (endLine) => {
    if (!chain) return;
    const c = chain;
    chain = null;
    const closeGap = dist2D(c.points[0], c.points[c.points.length - 1]);
    const xyLen = polylineLength2D(c.points, false);
    const qualified =
      c.points.length >= 8 &&
      xyLen > 5.0 &&
      closeGap < Math.max(1.5, xyLen * 0.02) &&
      c.eTotal > 0;
    if (!qualified) return; // leave the chain inside the surrounding raw block

    // Emit the preceding raw block, then the loop segment.
    segments.push({ kind: 'raw', start: rawStart, end: c.firstLine - 1 });
    const points = c.points.slice();
    // Drop the duplicated closing point so loops are stored open-form.
    if (points.length > 2 && dist2D(points[0], points[points.length - 1]) < 1e-6) points.pop();
    const loop = {
      kind: 'loop',
      start: c.firstLine,
      end: endLine,
      travelLine: c.travelLine, // may be -1
      points,
      z: c.z,
      layerIdx: c.layerIdx,
      eTotal: c.eTotal,
      xyLen,
      eRegStart: c.eRegStart,
      eRegEnd: eReg,
      feed: c.feed || feed,
      travelFeed: c.travelFeed || travelFeed,
    };
    segments.push(loop);
    layers[c.layerIdx].loops.push(loop);
    rawStart = endLine + 1;
  };

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i];
    const trimmed = line.trim();

    if (trimmed.startsWith(';')) {
      if (trimmed.startsWith(';TYPE:')) {
        const newType = trimmed.slice(6).trim();
        if (!(EXT_PERIMETER_RE.test(type) && EXT_PERIMETER_RE.test(newType))) {
          closeChain(i - 1);
        }
        type = newType;
      } else if (trimmed.startsWith(';LAYER_CHANGE')) {
        closeChain(i - 1);
        layerIdx++;
        layers.push({ z: null, index: layerIdx, loops: [] });
      } else if (trimmed.startsWith(';Z:') && layerIdx >= 0 && layers[layerIdx].z == null) {
        layers[layerIdx].z = parseFloat(trimmed.slice(3));
      }
      continue;
    }

    const parsed = parseWords(line);
    if (!parsed || !parsed.cmd) continue;
    const { cmd, words } = parsed;

    if (cmd === 'M82') { absE = true; continue; }
    if (cmd === 'M83') { absE = false; continue; }
    if (cmd === 'G92') { if ('E' in words) eReg = words.E; closeChain(i - 1); continue; }
    if (cmd !== 'G0' && cmd !== 'G1') {
      if (cmd.startsWith('G') || cmd.startsWith('T')) closeChain(i - 1);
      continue;
    }

    // G0/G1 move
    const hasXY = 'X' in words || 'Y' in words;
    let deltaE = 0;
    if ('E' in words) {
      deltaE = absE ? words.E - eReg : words.E;
      eReg = absE ? words.E : eReg + words.E;
    }
    const nx = 'X' in words ? words.X : x;
    const ny = 'Y' in words ? words.Y : y;
    const nz = 'Z' in words ? words.Z : z;

    const isExtrudingXY = hasXY && deltaE > 0;

    if (isExtrudingXY && EXT_PERIMETER_RE.test(type)) {
      ensureLayer();
      if (!chain) {
        chain = {
          firstLine: i,
          travelLine: lastTravelLine,
          points: [{ x, y }],
          z: nz,
          layerIdx,
          eTotal: 0,
          eRegStart: eReg - deltaE,
          feed: words.F || feed,
          travelFeed,
        };
      }
      chain.points.push({ x: nx, y: ny });
      chain.eTotal += deltaE;
      if ('F' in words) { chain.feed = words.F; feed = words.F; }
    } else {
      // travel, retraction, z-move, other extrusion type -> chain ends
      closeChain(i - 1);
      if (hasXY && deltaE <= 0) {
        lastTravelLine = i;
        if ('F' in words) travelFeed = words.F;
      }
      if (isExtrudingXY && 'F' in words) feed = words.F;
    }

    x = nx; y = ny; z = nz;
  }
  closeChain(lines.length - 1);
  segments.push({ kind: 'raw', start: rawStart, end: lines.length - 1 });

  // Fill any missing layer z from its loops.
  for (const layer of layers) {
    if (layer.z == null && layer.loops.length) layer.z = layer.loops[0].z;
  }

  return { lines, segments, layers, absE };
}

function fmt(v, decimals) {
  return v.toFixed(decimals).replace(/\.?0+$/, (m) => (m.startsWith('.') ? '' : m));
}

// Serialize the file, replacing loops present in `replacements`
// (Map from loop segment object -> {points: [{x,y,z}], flowPerMm, emitZ}).
export function serializeGcode(parsed, replacements) {
  const { lines, segments, absE } = parsed;
  const out = [];

  // travel-move line index -> replaced loop whose entry it is
  const travelMap = new Map();
  for (const seg of segments) {
    if (seg.kind === 'loop' && seg.travelLine >= 0 && replacements.has(seg)) {
      travelMap.set(seg.travelLine, seg);
    }
  }

  for (const seg of segments) {
    if (seg.kind === 'raw') {
      for (let i = seg.start; i <= seg.end; i++) {
        const loopSeg = travelMap.get(i);
        out.push(loopSeg ? retargetTravel(lines[i], replacements.get(loopSeg).points[0]) : lines[i]);
      }
      continue;
    }
    const rep = replacements.get(seg);
    if (!rep) {
      for (let i = seg.start; i <= seg.end; i++) out.push(lines[i]);
      continue;
    }
    const pts = rep.points;
    out.push(`;WEAVE loop layer ${seg.layerIdx} (${pts.length - 1} segments)`);
    let e = seg.eRegStart;
    let prev = pts[0];
    // If the preceding travel wasn't rewritten (no travel line found), move there now.
    if (seg.travelLine < 0) {
      out.push(`G1 X${fmt(prev.x, 3)} Y${fmt(prev.y, 3)}${seg.travelFeed ? ` F${fmt(seg.travelFeed, 0)}` : ''}`);
    }
    for (let k = 1; k < pts.length; k++) {
      const p = pts[k];
      const len = Math.hypot(p.x - prev.x, p.y - prev.y, (p.z ?? seg.z) - (prev.z ?? seg.z));
      const de = len * rep.flowPerMm;
      e += de;
      let cmd = `G1 X${fmt(p.x, 3)} Y${fmt(p.y, 3)}`;
      if (rep.emitZ) cmd += ` Z${fmt(p.z ?? seg.z, 3)}`;
      cmd += absE ? ` E${fmt(e, 5)}` : ` E${fmt(de, 5)}`;
      if (k === 1 && seg.feed) cmd += ` F${fmt(seg.feed, 0)}`;
      out.push(cmd);
      prev = p;
    }
    if (rep.emitZ) out.push(`G1 Z${fmt(seg.z, 3)}`); // return to layer plane
    if (absE) out.push(`G92 E${fmt(seg.eRegEnd, 5)} ;WEAVE resync E`);
  }
  return out.join('\n');
}

// Retarget the travel move leading into a replaced loop to the new weave start.
function retargetTravel(line, p0) {
  return line
    .replace(/X-?\d*\.?\d+/i, `X${fmt(p0.x, 3)}`)
    .replace(/Y-?\d*\.?\d+/i, `Y${fmt(p0.y, 3)}`);
}
