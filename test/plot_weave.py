#!/usr/bin/env python3
"""Render the weave test output for visual inspection:
1) top view of two adjacent layers (weave crossing),
2) vertical cross-section through the wall (planar vs tilted oscillation),
3) 3D overview of a band of layers."""

import json
import math
import os

import matplotlib
matplotlib.use("Agg")
import matplotlib.pyplot as plt

here = os.path.dirname(__file__)
CX, CY = 110.0, 110.0


def load(name):
    with open(os.path.join(here, "out", name)) as f:
        return json.load(f)["layers"]


planar = load("preview_planar.json")
tilt = load("preview_tilt.json")

fig = plt.figure(figsize=(16, 10))

# --- 1. top view of two adjacent high-overhang layers ---
ax = fig.add_subplot(2, 2, 1)
for l, color in [(planar[70], "tab:blue"), (planar[71], "tab:red")]:
    xs = [p["x"] for p in l["woven"]]
    ys = [p["y"] for p in l["woven"]]
    ax.plot(xs, ys, color=color, lw=0.7, label=f"layer {l['layerIdx']} z={l['z']:.0f}")
ax.set_aspect("equal")
ax.legend()
ax.set_title("Top view: adjacent layers (weave crossing)")

# zoomed
ax = fig.add_subplot(2, 2, 2)
for l, color in [(planar[70], "tab:blue"), (planar[71], "tab:red")]:
    xs = [p["x"] for p in l["woven"]]
    ys = [p["y"] for p in l["woven"]]
    ax.plot(xs, ys, color=color, lw=1.2, marker=".", ms=2)
ax.set_aspect("equal")
ax.set_xlim(CX + 60, CX + 95)
ax.set_ylim(CY - 14, CY + 14)
ax.set_title("Zoom near seam (seam angle 0 = +X)")

# --- 2. vertical cross-section: points near the +X ray, r vs z ---
def cross_section(layers, ax, title):
    for l in layers:
        rs, zs = [], []
        for p in l["woven"]:
            ang = math.atan2(p["y"] - CY, p["x"] - CX)
            if abs(ang) < 0.06:  # narrow wedge around +X
                rs.append(math.hypot(p["x"] - CX, p["y"] - CY))
                zs.append(p["z"])
        ax.plot(rs, zs, ".", ms=2)
    ax.set_xlabel("r (mm)")
    ax.set_ylabel("z (mm)")
    ax.set_title(title)
    ax.set_aspect("equal")

ax = fig.add_subplot(2, 2, 3)
cross_section(planar, ax, "Wall cross-section, planar (all layers)")
ax = fig.add_subplot(2, 2, 4)
cross_section(tilt, ax, "Wall cross-section, maxTilt=30 (note z spread)")

plt.tight_layout()
out1 = os.path.join(here, "out", "weave_check.png")
plt.savefig(out1, dpi=110)
print("wrote", out1)

# --- 3. 3D overview of top band ---
fig = plt.figure(figsize=(12, 9))
ax = fig.add_subplot(projection="3d")
for l in planar[64:78:2]:
    xs = [p["x"] for p in l["woven"]]
    ys = [p["y"] for p in l["woven"]]
    zs = [p["z"] for p in l["woven"]]
    ax.plot(xs, ys, zs, lw=0.6)
ax.set_title("3D: top band of woven layers (planar)")
out2 = os.path.join(here, "out", "weave_3d.png")
plt.savefig(out2, dpi=110)
print("wrote", out2)
