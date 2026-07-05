// The WeaveSlicer algorithm as a toolpath transform.
//
// Faithful to the published implementation (Hand and Machine's weave_slicer.py,
// MIT): each layer's perimeter loop is resampled into 4*k equidistant points
// (one oscillation = interior, mid, exterior, mid); the local wall angle at a
// point is the angle from vertical of the vector to the closest point on the
// adjacent layer's loop; the oscillation amplitude is (wall/2)/cos(angle);
// alternate layers shift phase by half a wavelength so the zigzags cross.
//
// Extension over the original: an optional non-planar mode that tilts the
// oscillation plane about the local contour tangent toward the surface
// perpendicular, up to maxTiltDeg. With wall angle t and tilt f=min(t,maxTilt),
// the amplitude requirement relaxes to (wall/2)/cos(t-f) and the displaced
// points pick up a Z component of -/+ A*sin(f).

import {
  signedArea, resampleClosed, seamStartArcLength,
  closestPointOnPolyline, outwardNormals,
} from './geometry.js';

export const defaultOptions = {
  wallWidth: 3.0,        // mm, target wall thickness (weave envelope)
  wavelength: 3.0,       // mm, nominal oscillation wavelength along the contour
  mode: 'center',        // 'center' | 'inside' | 'outside' of the original contour
  seamAngleDeg: 0,       // direction (from loop centroid) that anchors the weave phase
  oscQuantum: 8,         // oscillation count rounds down to a multiple of this
  bottomLayers: 0,       // leave this many initial layers un-woven
  maxWallAngleDeg: 80,   // clamp for amplitude computation (avoids 1/cos blowup)
  maxTiltDeg: 0,         // 0 = planar (original behavior); >0 enables non-planar weave
  flowScale: 1.0,        // extra multiplier on extrusion per mm
};

export function weave(parsed, userOptions = {}) {
  const opts = { ...defaultOptions, ...userOptions };
  const seamAngle = (opts.seamAngleDeg * Math.PI) / 180;
  const maxWallAngle = (opts.maxWallAngleDeg * Math.PI) / 180;
  const maxTilt = (opts.maxTiltDeg * Math.PI) / 180;
  const halfWall = opts.wallWidth / 2;

  const replacements = new Map();
  const preview = []; // per woven loop: {layerIdx, z, original, woven, angles}
  const stats = {
    layersTotal: parsed.layers.length,
    loopsWoven: 0,
    loopsSkipped: 0,
    minOscillations: Infinity,
    maxOscillations: 0,
    maxWallAngleSeen: 0,
    lengthBefore: 0,
    lengthAfter: 0,
  };

  // Only consider layers that actually have loops, ordered by z.
  const layers = parsed.layers.filter((l) => l.loops.length > 0);
  layers.sort((a, b) => (a.z ?? 0) - (b.z ?? 0));

  for (let li = 0; li < layers.length; li++) {
    const layer = layers[li];
    if (layer.index < opts.bottomLayers) { stats.loopsSkipped += layer.loops.length; continue; }

    // Reference layer for angle computation: above if it exists, else below
    // (the original swaps to the layer below for the top layer).
    const refLayer = li + 1 < layers.length ? layers[li + 1] : li > 0 ? layers[li - 1] : null;
    if (!refLayer) { stats.loopsSkipped += layer.loops.length; continue; }
    const refAbove = refLayer.z > layer.z;

    for (const loop of layer.loops) {
      const rep = weaveOneLoop(loop, refLayer.loops, refAbove, layer.index, opts, {
        seamAngle, maxWallAngle, maxTilt, halfWall,
      });
      if (!rep) { stats.loopsSkipped++; continue; }

      replacements.set(loop, {
        points: rep.points,
        flowPerMm: (loop.eTotal / loop.xyLen) * opts.flowScale,
        emitZ: maxTilt > 0,
      });
      preview.push({
        layerIdx: layer.index, z: loop.z,
        original: loop.points, woven: rep.points, angles: rep.angles,
      });
      stats.loopsWoven++;
      stats.minOscillations = Math.min(stats.minOscillations, rep.oscillations);
      stats.maxOscillations = Math.max(stats.maxOscillations, rep.oscillations);
      stats.maxWallAngleSeen = Math.max(stats.maxWallAngleSeen, rep.maxAngle);
      stats.lengthBefore += loop.xyLen;
      stats.lengthAfter += rep.length;
    }
  }
  if (!isFinite(stats.minOscillations)) stats.minOscillations = 0;
  return { replacements, preview, stats, options: opts };
}

// Closest point on any of the reference layer's loops. Treating the reference
// as the union of its contours matters where the contour count changes (e.g. a
// body splitting into two legs): every point must measure against whichever
// branch is actually above/below it, not a single centroid-matched loop.
function closestOnAnyLoop(refLoops, p) {
  let best = null;
  for (const ref of refLoops) {
    const cp = closestPointOnPolyline(ref.points, p);
    if (!best || cp.dist < best.dist) best = cp;
  }
  return best;
}

function weaveOneLoop(loop, refLoops, refAbove, layerIndex, opts, derived) {
  const { seamAngle, maxWallAngle, maxTilt, halfWall } = derived;
  const L = loop.xyLen;

  // Point count: ~4 points per wavelength, rounded down to a multiple of
  // 4*oscQuantum so adjacent layers (whose circumference differs slightly)
  // usually get the SAME count and the phase shift produces a true weave.
  const pointSpacing = opts.wavelength / 4;
  let n = Math.floor(L / pointSpacing);
  const quantum = Math.max(1, opts.oscQuantum) * 4;
  n -= n % quantum;
  if (n < 16) {
    if (L / 16 < 0.2) return null; // degenerate tiny loop: skip
    n = 16;
  }

  const s0 = seamStartArcLength(loop.points, seamAngle);
  const pts = resampleClosed(loop.points, n, s0);
  const ccw = signedArea(loop.points) > 0;
  const normals = outwardNormals(pts, ccw);

  const dz = Math.abs((refLoops[0].z ?? 0) - (loop.z ?? 0)) || 1e-6;
  const phase = layerIndex % 2 === 0 ? 2 : 0; // half-wavelength shift on even layers

  const wovenPts = new Array(n + 1);
  const angles = new Float64Array(n);
  let maxAngle = 0;

  for (let j = 0; j < n; j++) {
    const p = pts[j];
    const nrm = normals[j];

    // Wall angle from the closest point on the adjacent layer's contours.
    const cp = closestOnAnyLoop(refLoops, p);
    let theta = Math.atan2(cp.dist, dz);
    if (theta > maxWallAngle) theta = maxWallAngle;
    angles[j] = theta;
    if (theta > maxAngle) maxAngle = theta;

    // Lean direction: +1 if the wall moves outward going up.
    let lean = (cp.x - p.x) * nrm.x + (cp.y - p.y) * nrm.y >= 0 ? 1 : -1;
    if (!refAbove) lean = -lean;

    const tilt = Math.min(theta, maxTilt);
    const A = halfWall / Math.cos(theta - tilt);

    // Envelope center offset by mode; oscillation offsets around it.
    const center = opts.mode === 'inside' ? -A : opts.mode === 'outside' ? A : 0;
    const role = (j + phase) % 4; // 0 interior, 1 mid, 2 exterior, 3 mid
    const off = center + (role === 0 ? -A : role === 2 ? A : 0);

    wovenPts[j] = {
      x: p.x + nrm.x * off * Math.cos(tilt),
      y: p.y + nrm.y * off * Math.cos(tilt),
      z: loop.z - off * lean * Math.sin(tilt),
    };
  }
  wovenPts[n] = { ...wovenPts[0] }; // close the loop

  let length = 0;
  for (let j = 1; j <= n; j++) {
    const a = wovenPts[j - 1], b = wovenPts[j];
    length += Math.hypot(b.x - a.x, b.y - a.y, b.z - a.z);
  }

  return {
    points: wovenPts,
    angles: Array.from(angles),
    oscillations: n / 4,
    maxAngle: (maxAngle * 180) / Math.PI,
    length,
  };
}
