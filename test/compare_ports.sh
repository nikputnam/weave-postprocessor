#!/bin/sh
# Verify weave_post.py produces byte-identical output to the JS implementation.
# Configs here must match test/make_reference.mjs.
set -e
cd "$(dirname "$0")/.."

node test/make_reference.mjs

run () {
  out="test/out/py_$2"
  shift 2
  python3 weave_post.py --output "$out" "$@"
}

run vase       ref_vase.gcode       --wall-width 3 --wavelength 3 --bottom-layers 2 test/data/flared_vase.gcode
run vase_tilt  ref_vase_tilt.gcode  --wall-width 3 --wavelength 3 --bottom-layers 2 --max-tilt 30 test/data/flared_vase.gcode
run prusa      ref_prusa.gcode      --wall-width 1.6 --wavelength 2.4 --bottom-layers 2 test/data/flared_vase_prusa.gcode
run legs       ref_legs.gcode       --wall-width 3 --wavelength 3 --mode inside --seam-angle 45 test/data/legs.gcode

fail=0
for name in ref_vase.gcode ref_vase_tilt.gcode ref_prusa.gcode ref_legs.gcode; do
  if cmp -s "test/out/$name" "test/out/py_$name"; then
    echo "  ok: $name byte-identical"
  else
    echo "  FAIL: $name differs:"
    diff "test/out/$name" "test/out/py_$name" | head -8
    fail=1
  fi
done

if [ "$fail" = 0 ]; then echo "PORTS MATCH"; else echo "PORTS DIFFER"; exit 1; fi
