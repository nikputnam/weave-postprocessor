// 2D polyline / closed-loop utilities for toolpath processing.
// Points are plain objects {x, y} (optionally with z, which these helpers ignore
// unless stated otherwise). Loops are arrays of points, NOT repeating the first
// point at the end; "closed" means the segment from last back to first is implied.

export function dist2D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y);
}

export function dist3D(a, b) {
  return Math.hypot(a.x - b.x, a.y - b.y, (a.z || 0) - (b.z || 0));
}

export function polylineLength2D(pts, closed = false) {
  let L = 0;
  for (let i = 1; i < pts.length; i++) L += dist2D(pts[i - 1], pts[i]);
  if (closed && pts.length > 1) L += dist2D(pts[pts.length - 1], pts[0]);
  return L;
}

export function centroid(pts) {
  let x = 0, y = 0;
  for (const p of pts) { x += p.x; y += p.y; }
  return { x: x / pts.length, y: y / pts.length };
}

// Shoelace formula; > 0 means counter-clockwise.
export function signedArea(pts) {
  let a = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i], q = pts[(i + 1) % pts.length];
    a += p.x * q.y - q.x * p.y;
  }
  return a / 2;
}

// Cumulative arc lengths of a closed loop: cum[i] = length from pts[0] to pts[i]
// along the loop; also returns total including the closing segment.
export function cumulativeLengths(pts) {
  const cum = new Float64Array(pts.length);
  for (let i = 1; i < pts.length; i++) cum[i] = cum[i - 1] + dist2D(pts[i - 1], pts[i]);
  const total = cum[pts.length - 1] + dist2D(pts[pts.length - 1], pts[0]);
  return { cum, total };
}

// Point at arc length s (mod total) along a closed loop.
function pointAtArcLength(pts, cum, total, s) {
  s = ((s % total) + total) % total;
  // binary search for the segment containing s
  let lo = 0, hi = pts.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (cum[mid] <= s) lo = mid; else hi = mid - 1;
  }
  const i = lo;
  const j = (i + 1) % pts.length;
  const segLen = (j === 0 ? total : cum[j]) - cum[i];
  const t = segLen > 1e-12 ? (s - cum[i]) / segLen : 0;
  return {
    x: pts[i].x + (pts[j].x - pts[i].x) * t,
    y: pts[i].y + (pts[j].y - pts[i].y) * t,
  };
}

// Resample a closed loop into n equidistant points starting at arc length s0.
export function resampleClosed(pts, n, s0 = 0) {
  const { cum, total } = cumulativeLengths(pts);
  const out = new Array(n);
  for (let k = 0; k < n; k++) {
    out[k] = pointAtArcLength(pts, cum, total, s0 + (k * total) / n);
  }
  return out;
}

// Arc length of the loop point whose direction from the centroid best matches
// the given angle (radians, measured from +X). Used to place the weave seam at
// a stable, layer-independent position so phases align vertically.
export function seamStartArcLength(pts, seamAngle) {
  const c = centroid(pts);
  const dx = Math.cos(seamAngle), dy = Math.sin(seamAngle);
  const { cum } = cumulativeLengths(pts);
  let best = -Infinity, bestS = 0;
  for (let i = 0; i < pts.length; i++) {
    const vx = pts[i].x - c.x, vy = pts[i].y - c.y;
    const norm = Math.hypot(vx, vy);
    if (norm < 1e-9) continue;
    const dot = (vx * dx + vy * dy) / norm;
    if (dot > best) { best = dot; bestS = cum[i]; }
  }
  return bestS;
}

// Closest point on a (closed) polyline to p. Brute force over segments; loops
// in this application are at most a few thousand points, and each query is
// only against the adjacent layer, so this is fast enough.
export function closestPointOnPolyline(pts, p, closed = true) {
  let bestD2 = Infinity, bx = 0, by = 0;
  const n = pts.length;
  const last = closed ? n : n - 1;
  for (let i = 0; i < last; i++) {
    const a = pts[i], b = pts[(i + 1) % n];
    const abx = b.x - a.x, aby = b.y - a.y;
    const len2 = abx * abx + aby * aby;
    let t = 0;
    if (len2 > 1e-12) {
      t = ((p.x - a.x) * abx + (p.y - a.y) * aby) / len2;
      t = Math.max(0, Math.min(1, t));
    }
    const qx = a.x + abx * t, qy = a.y + aby * t;
    const dx = p.x - qx, dy = p.y - qy;
    const d2 = dx * dx + dy * dy;
    if (d2 < bestD2) { bestD2 = d2; bx = qx; by = qy; }
  }
  return { x: bx, y: by, dist: Math.sqrt(bestD2) };
}

// Outward unit normals at each point of a closed resampled loop, from the
// central-difference tangent. `ccw` is the loop orientation (signedArea > 0).
export function outwardNormals(pts, ccw) {
  const n = pts.length;
  const out = new Array(n);
  for (let i = 0; i < n; i++) {
    const prev = pts[(i - 1 + n) % n], next = pts[(i + 1) % n];
    let tx = next.x - prev.x, ty = next.y - prev.y;
    const norm = Math.hypot(tx, ty);
    if (norm < 1e-12) { out[i] = { x: 0, y: 0 }; continue; }
    tx /= norm; ty /= norm;
    // CCW loop: outward is the tangent rotated -90 degrees.
    out[i] = ccw ? { x: ty, y: -tx } : { x: -ty, y: tx };
  }
  return out;
}
