// Three.js toolpath preview: original loops in gray, woven paths colored by
// local wall angle (blue = vertical wall, red = steep overhang).

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const COLD = new THREE.Color(0x3b82f6); // blue
const HOT = new THREE.Color(0xef4444);  // red

export class Preview {
  constructor(canvas) {
    this.canvas = canvas;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true });
    this.scene = new THREE.Scene();
    this.scene.background = new THREE.Color(0x14151a);
    this.camera = new THREE.PerspectiveCamera(45, 1, 0.1, 5000);
    this.camera.position.set(180, -180, 160);
    this.camera.up.set(0, 0, 1);
    this.controls = new OrbitControls(this.camera, canvas);
    this.controls.enableDamping = true;

    const grid = new THREE.GridHelper(400, 40, 0x333844, 0x24272e);
    grid.rotation.x = Math.PI / 2;
    this.scene.add(grid);

    this.wovenGroup = new THREE.Group();
    this.originalGroup = new THREE.Group();
    this.scene.add(this.wovenGroup, this.originalGroup);

    this.layerRange = [0, Infinity];
    this.preview = [];
    this._animate();
    new ResizeObserver(() => this._resize()).observe(canvas.parentElement);
    this._resize();
  }

  _resize() {
    const el = this.canvas.parentElement;
    const w = el.clientWidth, h = el.clientHeight;
    if (!w || !h) return;
    this.renderer.setSize(w, h, false);
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
  }

  _animate() {
    requestAnimationFrame(() => this._animate());
    this.controls.update();
    this.renderer.render(this.scene, this.camera);
  }

  // preview: array of {layerIdx, z, original:[{x,y}], woven:[{x,y,z}], angles:[rad]}
  // resetView: recenter the orbit target/offset — only wanted for a new file,
  // not for parameter tweaks on the same model.
  setData(preview, maxAngleDeg = 80, resetView = false) {
    this.preview = preview;
    this.maxAngleRad = (maxAngleDeg * Math.PI) / 180;
    if (resetView || !this.offset) this._center(preview);
    this.rebuild();
  }

  _center(preview) {
    if (!preview.length) return;
    let sx = 0, sy = 0, n = 0, zmax = 0;
    for (const l of preview) {
      for (const p of l.original) { sx += p.x; sy += p.y; n++; }
      zmax = Math.max(zmax, l.z);
    }
    this.offset = { x: sx / n, y: sy / n };
    this.controls.target.set(0, 0, zmax / 2);
  }

  setLayerRange(lo, hi) {
    this.layerRange = [lo, hi];
    this.rebuild();
  }

  setShowOriginal(show) {
    this.originalGroup.visible = show;
  }

  rebuild() {
    disposeGroup(this.wovenGroup);
    disposeGroup(this.originalGroup);
    if (!this.preview.length) return;
    const [lo, hi] = this.layerRange;
    const off = this.offset || { x: 0, y: 0 };

    const wovenPos = [], wovenCol = [];
    const origPos = [];
    const c = new THREE.Color();

    for (const l of this.preview) {
      if (l.layerIdx < lo || l.layerIdx > hi) continue;
      const wp = l.woven;
      for (let i = 1; i < wp.length; i++) {
        wovenPos.push(wp[i - 1].x - off.x, wp[i - 1].y - off.y, wp[i - 1].z,
                      wp[i].x - off.x, wp[i].y - off.y, wp[i].z);
        // color both segment ends by the angle at the earlier resampled point
        const t = Math.min(1, (l.angles[Math.min(i - 1, l.angles.length - 1)] || 0) / this.maxAngleRad);
        c.copy(COLD).lerp(HOT, t);
        wovenCol.push(c.r, c.g, c.b, c.r, c.g, c.b);
      }
      const op = l.original;
      for (let i = 0; i < op.length; i++) {
        const a = op[i], b = op[(i + 1) % op.length];
        origPos.push(a.x - off.x, a.y - off.y, l.z, b.x - off.x, b.y - off.y, l.z);
      }
    }

    const wg = new THREE.BufferGeometry();
    wg.setAttribute('position', new THREE.Float32BufferAttribute(wovenPos, 3));
    wg.setAttribute('color', new THREE.Float32BufferAttribute(wovenCol, 3));
    this.wovenGroup.add(new THREE.LineSegments(wg,
      new THREE.LineBasicMaterial({ vertexColors: true })));

    const og = new THREE.BufferGeometry();
    og.setAttribute('position', new THREE.Float32BufferAttribute(origPos, 3));
    this.originalGroup.add(new THREE.LineSegments(og,
      new THREE.LineBasicMaterial({ color: 0x6b7280, transparent: true, opacity: 0.35 })));
  }
}

function disposeGroup(group) {
  for (const child of [...group.children]) {
    child.geometry?.dispose();
    child.material?.dispose();
    group.remove(child);
  }
}
