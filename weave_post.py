#!/usr/bin/env python3
"""Weave post-processor for PrusaSlicer — constant-thickness weave toolpaths
for clay printing, after the WeaveSlicer algorithm by Camila Friedman-Gerlicz
and Leah Buechley (Hand and Machine Lab, UNM; CHI 2024; MIT license).

This is a line-for-line port of the web app's core (js/gcode.js, js/weave.js,
js/geometry.js in this repository) and is kept output-identical to it; the
comparison is enforced by test/compare_ports.sh. If you change the algorithm,
change both and re-run that test.

Use as a PrusaSlicer post-processing script (Print Settings -> Output options
-> Post-processing scripts). PrusaSlicer appends the G-code path as the last
argument and expects the file to be modified in place:

  macOS/Linux:  /usr/bin/env python3 /path/to/weave_post.py --wall-width 3 --wavelength 3
  Windows:      C:\\Python312\\python.exe C:\\path\\to\\weave_post.py --wall-width 3

Slice with 1 perimeter, 0% infill, 0 top layers, spiral vase OFF.
Standalone use:  weave_post.py --output out.gcode in.gcode
"""

import argparse
import math
import re
import sys

# ---------------------------------------------------------------- geometry --
# Port of js/geometry.js. Points are (x, y) tuples; loops do not repeat the
# first point at the end.


def polyline_length_2d(pts, closed=False):
    L = 0.0
    for i in range(1, len(pts)):
        L += math.hypot(pts[i - 1][0] - pts[i][0], pts[i - 1][1] - pts[i][1])
    if closed and len(pts) > 1:
        L += math.hypot(pts[-1][0] - pts[0][0], pts[-1][1] - pts[0][1])
    return L


def centroid(pts):
    x = 0.0
    y = 0.0
    for p in pts:
        x += p[0]
        y += p[1]
    return (x / len(pts), y / len(pts))


def signed_area(pts):
    a = 0.0
    n = len(pts)
    for i in range(n):
        p = pts[i]
        q = pts[(i + 1) % n]
        a += p[0] * q[1] - q[0] * p[1]
    return a / 2


def cumulative_lengths(pts):
    cum = [0.0] * len(pts)
    for i in range(1, len(pts)):
        cum[i] = cum[i - 1] + math.hypot(pts[i - 1][0] - pts[i][0], pts[i - 1][1] - pts[i][1])
    total = cum[-1] + math.hypot(pts[-1][0] - pts[0][0], pts[-1][1] - pts[0][1])
    return cum, total


def point_at_arc_length(pts, cum, total, s):
    s = math.fmod(math.fmod(s, total) + total, total)
    lo = 0
    hi = len(pts) - 1
    while lo < hi:
        mid = (lo + hi + 1) >> 1
        if cum[mid] <= s:
            lo = mid
        else:
            hi = mid - 1
    i = lo
    j = (i + 1) % len(pts)
    seg_len = (total if j == 0 else cum[j]) - cum[i]
    t = (s - cum[i]) / seg_len if seg_len > 1e-12 else 0.0
    return (pts[i][0] + (pts[j][0] - pts[i][0]) * t,
            pts[i][1] + (pts[j][1] - pts[i][1]) * t)


def resample_closed(pts, n, s0=0.0):
    cum, total = cumulative_lengths(pts)
    return [point_at_arc_length(pts, cum, total, s0 + (k * total) / n) for k in range(n)]


def seam_start_arc_length(pts, seam_angle):
    c = centroid(pts)
    dx = math.cos(seam_angle)
    dy = math.sin(seam_angle)
    cum, _total = cumulative_lengths(pts)
    best = -math.inf
    best_s = 0.0
    for i, p in enumerate(pts):
        vx = p[0] - c[0]
        vy = p[1] - c[1]
        norm = math.hypot(vx, vy)
        if norm < 1e-9:
            continue
        dot = (vx * dx + vy * dy) / norm
        if dot > best:
            best = dot
            best_s = cum[i]
    return best_s


def outward_normals(pts, ccw):
    n = len(pts)
    out = [None] * n
    for i in range(n):
        prev = pts[(i - 1 + n) % n]
        nxt = pts[(i + 1) % n]
        tx = nxt[0] - prev[0]
        ty = nxt[1] - prev[1]
        norm = math.hypot(tx, ty)
        if norm < 1e-12:
            out[i] = (0.0, 0.0)
            continue
        tx /= norm
        ty /= norm
        out[i] = (ty, -tx) if ccw else (-ty, tx)
    return out


class SegmentGrid:
    """Uniform spatial hash over a closed polyline's segments.

    Returns exactly the same closest point as a brute-force scan (the JS
    implementation): the ring search only stops once no unvisited cell can
    contain a nearer segment. Only the query order differs, which can matter
    solely on exact float-distance ties between distinct points — a
    measure-zero coincidence.
    """

    def __init__(self, pts, cell=4.0):
        self.cell = cell
        n = len(pts)
        self.segs = []
        self.cells = {}
        for i in range(n):
            a = pts[i]
            b = pts[(i + 1) % n]
            idx = len(self.segs)
            self.segs.append((a[0], a[1], b[0], b[1]))
            i0 = int(math.floor(min(a[0], b[0]) / cell))
            i1 = int(math.floor(max(a[0], b[0]) / cell))
            j0 = int(math.floor(min(a[1], b[1]) / cell))
            j1 = int(math.floor(max(a[1], b[1]) / cell))
            for ci in range(i0, i1 + 1):
                for cj in range(j0, j1 + 1):
                    self.cells.setdefault((ci, cj), []).append(idx)
        xs = [p[0] for p in pts]
        ys = [p[1] for p in pts]
        self.max_ring = int(max(max(xs) - min(xs), max(ys) - min(ys)) / cell) + 2

    def closest(self, px, py):
        cell = self.cell
        ci = int(math.floor(px / cell))
        cj = int(math.floor(py / cell))
        best_d2 = math.inf
        bx = by = 0.0
        r = 0
        while True:
            if r == 0:
                ring = [(ci, cj)]
            else:
                ring = []
                for k in range(-r, r + 1):
                    ring.append((ci + k, cj - r))
                    ring.append((ci + k, cj + r))
                for k in range(-r + 1, r):
                    ring.append((ci - r, cj + k))
                    ring.append((ci + r, cj + k))
            for key in ring:
                bucket = self.cells.get(key)
                if not bucket:
                    continue
                for si in bucket:
                    ax, ay, bx2, by2 = self.segs[si]
                    abx = bx2 - ax
                    aby = by2 - ay
                    len2 = abx * abx + aby * aby
                    t = 0.0
                    if len2 > 1e-12:
                        t = ((px - ax) * abx + (py - ay) * aby) / len2
                        if t < 0.0:
                            t = 0.0
                        elif t > 1.0:
                            t = 1.0
                    qx = ax + abx * t
                    qy = ay + aby * t
                    dx = px - qx
                    dy = py - qy
                    d2 = dx * dx + dy * dy
                    if d2 < best_d2:
                        best_d2 = d2
                        bx = qx
                        by = qy
            # cells in ring r+1 are at least r*cell away from p
            if best_d2 < math.inf and r * cell > math.sqrt(best_d2):
                break
            r += 1
            if r > self.max_ring and best_d2 < math.inf:
                break
        return bx, by, math.sqrt(best_d2)


# ------------------------------------------------------------------ parser --
# Port of js/gcode.js. PrusaSlicer labels steep perimeter segments
# ";TYPE:Overhang perimeter"; for the single-perimeter workflow these belong
# to the same loop as the external perimeter, so both count and a switch
# between them must not break the extrusion chain.

EXT_PERIMETER_RE = re.compile(r'external perimeter|overhang perimeter', re.I)
WORD_RE = re.compile(r'([A-Za-z])\s*(-?\d*\.?\d+)')
CMD_RE = re.compile(r'^([GMT]\d+)', re.I)


def parse_words(line):
    semi = line.find(';')
    body = (line[:semi] if semi >= 0 else line).strip()
    if not body:
        return None
    words = {}
    for m in WORD_RE.finditer(body):
        words[m.group(1).upper()] = float(m.group(2))
    cmd = CMD_RE.match(body)
    return (cmd.group(1).upper() if cmd else None), words


def parse_gcode(text):
    lines = re.split(r'\r?\n', text)
    segments = []
    layers = []

    st = {
        'x': 0.0, 'y': 0.0, 'z': 0.0, 'eReg': 0.0, 'absE': True,
        'type': '', 'feed': 0.0, 'travelFeed': 0.0, 'layerIdx': -1,
        'lastTravelLine': -1, 'rawStart': 0, 'chain': None,
    }

    def ensure_layer():
        if st['layerIdx'] < 0:
            st['layerIdx'] = 0
            layers.append({'z': st['z'], 'index': 0, 'loops': []})

    def close_chain(end_line):
        c = st['chain']
        if c is None:
            return
        st['chain'] = None
        pts = c['points']
        close_gap = math.hypot(pts[0][0] - pts[-1][0], pts[0][1] - pts[-1][1])
        xy_len = polyline_length_2d(pts, False)
        qualified = (len(pts) >= 8 and xy_len > 5.0 and
                     close_gap < max(1.5, xy_len * 0.02) and c['eTotal'] > 0)
        if not qualified:
            return
        segments.append({'kind': 'raw', 'start': st['rawStart'], 'end': c['firstLine'] - 1})
        points = pts[:]
        if len(points) > 2 and math.hypot(points[0][0] - points[-1][0],
                                          points[0][1] - points[-1][1]) < 1e-6:
            points.pop()
        loop = {
            'kind': 'loop', 'start': c['firstLine'], 'end': end_line,
            'travelLine': c['travelLine'], 'points': points, 'z': c['z'],
            'layerIdx': c['layerIdx'], 'eTotal': c['eTotal'], 'xyLen': xy_len,
            'eRegStart': c['eRegStart'], 'eRegEnd': st['eReg'],
            'feed': c['feed'] or st['feed'],
            'travelFeed': c['travelFeed'] or st['travelFeed'],
        }
        segments.append(loop)
        layers[c['layerIdx']]['loops'].append(loop)
        st['rawStart'] = end_line + 1

    for i, line in enumerate(lines):
        trimmed = line.strip()

        if trimmed.startswith(';'):
            if trimmed.startswith(';TYPE:'):
                new_type = trimmed[6:].strip()
                if not (EXT_PERIMETER_RE.search(st['type']) and EXT_PERIMETER_RE.search(new_type)):
                    close_chain(i - 1)
                st['type'] = new_type
            elif trimmed.startswith(';LAYER_CHANGE'):
                close_chain(i - 1)
                st['layerIdx'] += 1
                layers.append({'z': None, 'index': st['layerIdx'], 'loops': []})
            elif trimmed.startswith(';Z:') and st['layerIdx'] >= 0 and layers[st['layerIdx']]['z'] is None:
                layers[st['layerIdx']]['z'] = float(trimmed[3:])
            continue

        parsed = parse_words(line)
        if not parsed or not parsed[0]:
            continue
        cmd, words = parsed

        if cmd == 'M82':
            st['absE'] = True
            continue
        if cmd == 'M83':
            st['absE'] = False
            continue
        if cmd == 'G92':
            if 'E' in words:
                st['eReg'] = words['E']
            close_chain(i - 1)
            continue
        if cmd not in ('G0', 'G1'):
            if cmd.startswith('G') or cmd.startswith('T'):
                close_chain(i - 1)
            continue

        has_xy = 'X' in words or 'Y' in words
        delta_e = 0.0
        if 'E' in words:
            delta_e = words['E'] - st['eReg'] if st['absE'] else words['E']
            st['eReg'] = words['E'] if st['absE'] else st['eReg'] + words['E']
        nx = words.get('X', st['x'])
        ny = words.get('Y', st['y'])
        nz = words.get('Z', st['z'])

        is_extruding_xy = has_xy and delta_e > 0

        if is_extruding_xy and EXT_PERIMETER_RE.search(st['type']):
            ensure_layer()
            if st['chain'] is None:
                st['chain'] = {
                    'firstLine': i, 'travelLine': st['lastTravelLine'],
                    'points': [(st['x'], st['y'])], 'z': nz,
                    'layerIdx': st['layerIdx'], 'eTotal': 0.0,
                    'eRegStart': st['eReg'] - delta_e,
                    'feed': words.get('F', st['feed']),
                    'travelFeed': st['travelFeed'],
                }
            st['chain']['points'].append((nx, ny))
            st['chain']['eTotal'] += delta_e
            if 'F' in words:
                st['chain']['feed'] = words['F']
                st['feed'] = words['F']
        else:
            close_chain(i - 1)
            if has_xy and delta_e <= 0:
                st['lastTravelLine'] = i
                if 'F' in words:
                    st['travelFeed'] = words['F']
            if is_extruding_xy and 'F' in words:
                st['feed'] = words['F']

        st['x'] = nx
        st['y'] = ny
        st['z'] = nz

    close_chain(len(lines) - 1)
    segments.append({'kind': 'raw', 'start': st['rawStart'], 'end': len(lines) - 1})

    for layer in layers:
        if layer['z'] is None and layer['loops']:
            layer['z'] = layer['loops'][0]['z']

    return {'lines': lines, 'segments': segments, 'layers': layers, 'absE': st['absE']}


# ------------------------------------------------------------- serializer --

TRAILING_ZEROS_RE = re.compile(r'\.?0+$')
X_RE = re.compile(r'X-?\d*\.?\d+', re.I)
Y_RE = re.compile(r'Y-?\d*\.?\d+', re.I)


def fmt(v, decimals):
    # mirrors js: v.toFixed(d).replace(/\.?0+$/, m => m.startsWith('.') ? '' : m)
    s = f'{v:.{decimals}f}'
    m = TRAILING_ZEROS_RE.search(s)
    if m and m.group(0).startswith('.'):
        s = s[:m.start()]
    return s


def serialize_gcode(parsed, replacements):
    lines = parsed['lines']
    abs_e = parsed['absE']
    out = []

    travel_map = {}
    for seg in parsed['segments']:
        if seg['kind'] == 'loop' and seg['travelLine'] >= 0 and id(seg) in replacements:
            travel_map[seg['travelLine']] = seg

    for seg in parsed['segments']:
        if seg['kind'] == 'raw':
            for i in range(seg['start'], seg['end'] + 1):
                loop_seg = travel_map.get(i)
                if loop_seg is not None:
                    p0 = replacements[id(loop_seg)]['points'][0]
                    line = X_RE.sub(f'X{fmt(p0[0], 3)}', lines[i], count=1)
                    line = Y_RE.sub(f'Y{fmt(p0[1], 3)}', line, count=1)
                    out.append(line)
                else:
                    out.append(lines[i])
            continue

        rep = replacements.get(id(seg))
        if rep is None:
            for i in range(seg['start'], seg['end'] + 1):
                out.append(lines[i])
            continue

        pts = rep['points']
        out.append(f";WEAVE loop layer {seg['layerIdx']} ({len(pts) - 1} segments)")
        e = seg['eRegStart']
        prev = pts[0]
        if seg['travelLine'] < 0:
            f_part = f" F{fmt(seg['travelFeed'], 0)}" if seg['travelFeed'] else ''
            out.append(f'G1 X{fmt(prev[0], 3)} Y{fmt(prev[1], 3)}{f_part}')
        for k in range(1, len(pts)):
            p = pts[k]
            length = math.hypot(p[0] - prev[0], p[1] - prev[1], p[2] - prev[2])
            de = length * rep['flowPerMm']
            e += de
            cmd = f'G1 X{fmt(p[0], 3)} Y{fmt(p[1], 3)}'
            if rep['emitZ']:
                cmd += f' Z{fmt(p[2], 3)}'
            cmd += f' E{fmt(e, 5)}' if abs_e else f' E{fmt(de, 5)}'
            if k == 1 and seg['feed']:
                cmd += f" F{fmt(seg['feed'], 0)}"
            out.append(cmd)
            prev = p
        if rep['emitZ']:
            out.append(f"G1 Z{fmt(seg['z'], 3)}")
        if abs_e:
            out.append(f"G92 E{fmt(seg['eRegEnd'], 5)} ;WEAVE resync E")

    return '\n'.join(out)


# ------------------------------------------------------------------- weave --
# Port of js/weave.js.

DEFAULT_OPTIONS = {
    'wallWidth': 3.0,
    'wavelength': 3.0,
    'mode': 'center',
    'seamAngleDeg': 0.0,
    'oscQuantum': 8,
    'bottomLayers': 0,
    'maxWallAngleDeg': 80.0,
    'maxTiltDeg': 0.0,
    'flowScale': 1.0,
}


def weave(parsed, user_options=None):
    opts = dict(DEFAULT_OPTIONS)
    if user_options:
        opts.update(user_options)
    seam_angle = opts['seamAngleDeg'] * math.pi / 180
    max_wall_angle = opts['maxWallAngleDeg'] * math.pi / 180
    max_tilt = opts['maxTiltDeg'] * math.pi / 180
    half_wall = opts['wallWidth'] / 2

    replacements = {}
    stats = {
        'layersTotal': len(parsed['layers']), 'loopsWoven': 0, 'loopsSkipped': 0,
        'minOscillations': math.inf, 'maxOscillations': 0, 'maxWallAngleSeen': 0.0,
        'lengthBefore': 0.0, 'lengthAfter': 0.0,
    }

    layers = [l for l in parsed['layers'] if l['loops']]
    layers.sort(key=lambda l: l['z'] if l['z'] is not None else 0.0)

    grid_cache = {}

    def grids_for(layer):
        key = id(layer)
        if key not in grid_cache:
            grid_cache[key] = [SegmentGrid(lp['points']) for lp in layer['loops']]
        return grid_cache[key]

    for li, layer in enumerate(layers):
        if layer['index'] < opts['bottomLayers']:
            stats['loopsSkipped'] += len(layer['loops'])
            continue

        if li + 1 < len(layers):
            ref_layer = layers[li + 1]
        elif li > 0:
            ref_layer = layers[li - 1]
        else:
            ref_layer = None
        if ref_layer is None:
            stats['loopsSkipped'] += len(layer['loops'])
            continue
        ref_above = ref_layer['z'] > layer['z']

        for loop in layer['loops']:
            rep = weave_one_loop(loop, ref_layer['loops'], grids_for(ref_layer),
                                 ref_above, layer['index'], opts,
                                 seam_angle, max_wall_angle, max_tilt, half_wall)
            if rep is None:
                stats['loopsSkipped'] += 1
                continue
            replacements[id(loop)] = {
                'points': rep['points'],
                'flowPerMm': (loop['eTotal'] / loop['xyLen']) * opts['flowScale'],
                'emitZ': max_tilt > 0,
            }
            stats['loopsWoven'] += 1
            stats['minOscillations'] = min(stats['minOscillations'], rep['oscillations'])
            stats['maxOscillations'] = max(stats['maxOscillations'], rep['oscillations'])
            stats['maxWallAngleSeen'] = max(stats['maxWallAngleSeen'], rep['maxAngle'])
            stats['lengthBefore'] += loop['xyLen']
            stats['lengthAfter'] += rep['length']

    if not math.isfinite(stats['minOscillations']):
        stats['minOscillations'] = 0
    return {'replacements': replacements, 'stats': stats, 'options': opts}


def weave_one_loop(loop, ref_loops, ref_grids, ref_above, layer_index, opts,
                   seam_angle, max_wall_angle, max_tilt, half_wall):
    L = loop['xyLen']

    point_spacing = opts['wavelength'] / 4
    n = math.floor(L / point_spacing)
    quantum = max(1, opts['oscQuantum']) * 4
    n -= n % quantum
    if n < 16:
        if L / 16 < 0.2:
            return None
        n = 16

    s0 = seam_start_arc_length(loop['points'], seam_angle)
    pts = resample_closed(loop['points'], n, s0)
    ccw = signed_area(loop['points']) > 0
    normals = outward_normals(pts, ccw)

    dz = abs((ref_loops[0]['z'] or 0.0) - (loop['z'] or 0.0)) or 1e-6
    phase = 2 if layer_index % 2 == 0 else 0

    woven = [None] * (n + 1)
    max_angle = 0.0
    mode = opts['mode']
    loop_z = loop['z']

    for j in range(n):
        px, py = pts[j]
        nx, ny = normals[j]

        # closest point on any of the reference layer's contours (union)
        best = None
        for grid in ref_grids:
            cp = grid.closest(px, py)
            if best is None or cp[2] < best[2]:
                best = cp
        cpx, cpy, cdist = best

        theta = math.atan2(cdist, dz)
        if theta > max_wall_angle:
            theta = max_wall_angle
        if theta > max_angle:
            max_angle = theta

        lean = 1 if (cpx - px) * nx + (cpy - py) * ny >= 0 else -1
        if not ref_above:
            lean = -lean

        tilt = min(theta, max_tilt)
        A = half_wall / math.cos(theta - tilt)

        center = -A if mode == 'inside' else A if mode == 'outside' else 0.0
        role = (j + phase) % 4
        off = center + (-A if role == 0 else A if role == 2 else 0.0)

        woven[j] = (px + nx * off * math.cos(tilt),
                    py + ny * off * math.cos(tilt),
                    loop_z - off * lean * math.sin(tilt))

    woven[n] = woven[0]

    length = 0.0
    for j in range(1, n + 1):
        a = woven[j - 1]
        b = woven[j]
        length += math.hypot(b[0] - a[0], b[1] - a[1], b[2] - a[2])

    return {
        'points': woven,
        'oscillations': n // 4,
        'maxAngle': max_angle * 180 / math.pi,
        'length': length,
    }


# --------------------------------------------------------------------- cli --

def main(argv=None):
    ap = argparse.ArgumentParser(
        description='Weave post-processor for single-perimeter G-code (WeaveSlicer algorithm).')
    ap.add_argument('gcode', help='input .gcode file (modified in place unless --output is given)')
    ap.add_argument('--output', help='write here instead of in place')
    ap.add_argument('--wall-width', type=float, default=3.0, help='target wall thickness, mm (default 3)')
    ap.add_argument('--wavelength', type=float, default=3.0, help='oscillation wavelength, mm (default 3)')
    ap.add_argument('--mode', choices=['center', 'inside', 'outside'], default='center',
                    help='weave placement relative to the contour (default center)')
    ap.add_argument('--seam-angle', type=float, default=0.0, help='weave phase anchor direction, degrees')
    ap.add_argument('--bottom-layers', type=int, default=0, help='leave this many initial layers un-woven')
    ap.add_argument('--max-wall-angle', type=float, default=80.0,
                    help='clamp for the amplitude computation, degrees (default 80)')
    ap.add_argument('--max-tilt', type=float, default=0.0,
                    help='max non-planar oscillation tilt, degrees (0 = planar, default)')
    ap.add_argument('--osc-quantum', type=int, default=8,
                    help='oscillation count rounds down to a multiple of this (default 8)')
    ap.add_argument('--flow-scale', type=float, default=1.0, help='extra multiplier on extrusion per mm')
    args = ap.parse_args(argv)

    with open(args.gcode, encoding='utf-8', errors='replace') as f:
        text = f.read()

    parsed = parse_gcode(text)
    n_loops = sum(len(l['loops']) for l in parsed['layers'])
    if n_loops == 0:
        sys.stderr.write('weave_post: no external-perimeter loops found; '
                         'slice with 1 perimeter and PrusaSlicer G-code markers.\n')
        return 1

    result = weave(parsed, {
        'wallWidth': args.wall_width,
        'wavelength': args.wavelength,
        'mode': args.mode,
        'seamAngleDeg': args.seam_angle,
        'bottomLayers': args.bottom_layers,
        'maxWallAngleDeg': args.max_wall_angle,
        'maxTiltDeg': args.max_tilt,
        'oscQuantum': args.osc_quantum,
        'flowScale': args.flow_scale,
    })
    out_text = serialize_gcode(parsed, result['replacements'])

    out_path = args.output or args.gcode
    with open(out_path, 'w', encoding='utf-8', newline='\n') as f:
        f.write(out_text)
        if not out_text.endswith('\n'):
            f.write('\n')

    s = result['stats']
    sys.stderr.write(
        f"weave_post: {s['loopsWoven']} loops woven, {s['loopsSkipped']} skipped; "
        f"oscillations {s['minOscillations']}-{s['maxOscillations']}; "
        f"max wall angle {s['maxWallAngleSeen']:.1f} deg; "
        f"path length x{s['lengthAfter'] / max(1.0, s['lengthBefore']):.2f}\n")
    return 0


if __name__ == '__main__':
    sys.exit(main())
