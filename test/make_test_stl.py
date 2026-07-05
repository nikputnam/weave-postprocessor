#!/usr/bin/env python3
"""Write a solid flared-vase binary STL (surface of revolution, closed top and
bottom) for slicing with a real slicer."""

import math
import os
import struct

R0 = 30.0
HEIGHT = 80.0
SEGS = 120
RINGS = 80
TOP_ANGLE = math.radians(60)
K = math.tan(TOP_ANGLE) / (2 * HEIGHT)


def radius(z):
    return R0 + K * z * z


def ring(z):
    r = radius(z)
    return [(r * math.cos(2 * math.pi * i / SEGS), r * math.sin(2 * math.pi * i / SEGS), z)
            for i in range(SEGS)]


tris = []
rings = [ring(HEIGHT * i / RINGS) for i in range(RINGS + 1)]
for a, b in zip(rings, rings[1:]):
    for i in range(SEGS):
        j = (i + 1) % SEGS
        tris.append((a[i], a[j], b[j]))
        tris.append((a[i], b[j], b[i]))
# bottom fan (normal down: clockwise seen from above)
c0 = (0.0, 0.0, 0.0)
for i in range(SEGS):
    j = (i + 1) % SEGS
    tris.append((c0, rings[0][j], rings[0][i]))
# top fan
c1 = (0.0, 0.0, HEIGHT)
for i in range(SEGS):
    j = (i + 1) % SEGS
    tris.append((c1, rings[-1][i], rings[-1][j]))

path = os.path.join(os.path.dirname(__file__), "data", "flared_vase.stl")
with open(path, "wb") as f:
    f.write(b"\0" * 80)
    f.write(struct.pack("<I", len(tris)))
    for t in tris:
        f.write(struct.pack("<3f", 0, 0, 0))  # normals recomputed by slicer
        for v in t:
            f.write(struct.pack("<3f", *v))
        f.write(struct.pack("<H", 0))
print(f"wrote {path}: {len(tris)} triangles")
