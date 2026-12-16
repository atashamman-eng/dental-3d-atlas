/* ==========================================================================
   Step 3: Exocad "Crown Bottoms" Module — Exact Polygon-Clipped Green Margin
   Seal Band ("No cement gap") & Yellow Internal Cement Space Visualization
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE } from '../core/state.js';
import { bindParamSlider } from '../core/params.js';
import { axisAnalysisRoot, requestRender } from '../core/camera.js';
import { MARGIN_STATE } from './margin.js';
import { clearAxisAndBottomsVisuals, getActiveUnitMarginContext } from './axis.js?v=60';
import { extractCertifiedClosedPrepDie } from '../../scan/cad/margin_engine.js';

const matCrownBottoms = new THREE.MeshLambertMaterial({
  color: 0xffffff,
  vertexColors: true,
  transparent: true,
  opacity: 0.86,
  side: THREE.DoubleSide,
  depthWrite: false
});

function pointInPolygon2D(px, py, poly2D) {
  let inside = false;
  for (let i = 0, j = poly2D.length - 1; i < poly2D.length; j = i++) {
    const xi = poly2D[i][0], yi = poly2D[i][1];
    const xj = poly2D[j][0], yj = poly2D[j][1];
    if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Renders the Exocad Crown Bottoms preview strictly INSIDE the closed margin loop:
 *  - Bright Green collar (`borderWidth` mm): No Cement Gap / Margin Seal zone
 *  - Warm Yellow body/occlusal (`cementGap` mm): Internal Cement Space zone
 *  - Green Insertion Axis pin on top of the die
 */
export function renderCrownBottomsPreview() {
  clearAxisAndBottomsVisuals();

  const { pts, poly, roi } = getActiveUnitMarginContext();
  if (!pts || pts.length < 3 || !roi?.submesh) return;

  const center = new THREE.Vector3();
  poly.forEach(p => center.add(p));
  center.divideScalar(poly.length);

  const axis = (DESIGN_STATE.customInsertionAxis || MARGIN_STATE.insertionAxis || new THREE.Vector3(0, 1, 0)).clone().normalize();
  const ref = Math.abs(axis.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, axis).normalize();
  const t2 = new THREE.Vector3().crossVectors(axis, t1).normalize();
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;

  if (!MARGIN_STATE.prepDie) {
    const die = extractCertifiedClosedPrepDie(roi.submesh, poly, axis);
    if (die) MARGIN_STATE.prepDie = die;
  }

  // Build 2D margin polygon so adjacent teeth outside the margin are NEVER painted
  const poly2D = poly.map(p => {
    const rel = p.clone().sub(center);
    return [rel.dot(t1), rel.dot(t2)];
  });

  // Green Insertion Pin rising from occlusal surface
  const pinOrigin = center.clone().addScaledVector(axis, 2.5 * mm);
  axisAnalysisRoot.add(new THREE.ArrowHelper(axis, pinOrigin, 6.0 * mm, 0x22c55e, 1.35 * mm, 0.8 * mm));

  const sub = roi.submesh;
  const sealBandMm = DESIGN_STATE.params.borderWidth || 0.80;
  const positions = [];
  const colors = [];
  const greenCol = new THREE.Color(0x34d399);
  const yellowCol = new THREE.Color(0xeab308);

  function distToMarginMm(vx, vy, vz) {
    let minD2 = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const mp = poly[i];
      const d2 = (vx - mp.x) ** 2 + (vy - mp.y) ** 2 + (vz - mp.z) ** 2;
      if (d2 < minD2) minD2 = d2;
    }
    return Math.sqrt(minD2) / mm;
  }

  for (let t = 0; t < sub.nT; t++) {
    const a = sub.indices[t * 3];
    const b = sub.indices[t * 3 + 1];
    const c = sub.indices[t * 3 + 2];

    const cx = (sub.positions[a * 3] + sub.positions[b * 3] + sub.positions[c * 3]) / 3 - center.x;
    const cy = (sub.positions[a * 3 + 1] + sub.positions[b * 3 + 1] + sub.positions[c * 3 + 1]) / 3 - center.y;
    const cz = (sub.positions[a * 3 + 2] + sub.positions[b * 3 + 2] + sub.positions[c * 3 + 2]) / 3 - center.z;

    const h = cx * axis.x + cy * axis.y + cz * axis.z;
    if (h < -0.35 * mm) continue;

    const px = cx * t1.x + cy * t1.y + cz * t1.z;
    const py = cx * t2.x + cy * t2.y + cz * t2.z;
    if (!pointInPolygon2D(px, py, poly2D)) continue;

    const verts = [a, b, c];
    for (let k = 0; k < 3; k++) {
      const vi = verts[k];
      const v3 = vi * 3;
      const vx = sub.positions[v3], vy = sub.positions[v3 + 1], vz = sub.positions[v3 + 2];
      positions.push(
        vx + sub.normals[v3] * 0.035 * mm,
        vy + sub.normals[v3 + 1] * 0.035 * mm,
        vz + sub.normals[v3 + 2] * 0.035 * mm
      );

      const dMm = distToMarginMm(vx, vy, vz);
      const col = dMm <= sealBandMm ? greenCol : yellowCol;
      colors.push(col.r, col.g, col.b);
    }
  }

  if (positions.length >= 9) {
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
    geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
    geo.computeVertexNormals();
    axisAnalysisRoot.add(new THREE.Mesh(geo, matCrownBottoms));
  }

  requestRender();
}

export function bindCrownBottomsControls({ onParamsChanged } = {}) {
  const onChange = () => {
    if (DESIGN_STATE.currentWizardStep === 'bottoms') {
      renderCrownBottomsPreview();
    }
    if (typeof onParamsChanged === 'function') onParamsChanged();
  };

  bindParamSlider('slider-cement-gap', 'val-cement-gap', DESIGN_STATE.params, 'cementGap', 'mm', onChange);
  bindParamSlider('slider-extra-cement-gap', 'val-extra-cement-gap', DESIGN_STATE.params, 'extraCementGap', 'mm', onChange);
  bindParamSlider('slider-border-width', 'val-border-width', DESIGN_STATE.params, 'borderWidth', 'mm', onChange);
  bindParamSlider('slider-min-thick', 'val-min-thick', DESIGN_STATE.params, 'minThickness', 'mm', onChange);
  bindParamSlider('slider-occ-min-thick', 'val-occ-min-thick', DESIGN_STATE.params, 'occlusalMinThickness', 'mm', onChange);

  // Also keep Page 1 Bottom Sheet sliders synced with Step 3 Crown Bottoms
  bindParamSlider('sheet-cement-gap', 'val-sheet-cement-gap', DESIGN_STATE.params, 'cementGap', 'mm', () => {
    const el = document.getElementById('slider-cement-gap');
    const vEl = document.getElementById('val-cement-gap');
    if (el) el.value = String(DESIGN_STATE.params.cementGap);
    if (vEl) vEl.textContent = `${DESIGN_STATE.params.cementGap.toFixed(2)} mm`;
    onChange();
  });
  bindParamSlider('sheet-border-width', 'val-sheet-border-width', DESIGN_STATE.params, 'borderWidth', 'mm', () => {
    const el = document.getElementById('slider-border-width');
    const vEl = document.getElementById('val-border-width');
    if (el) el.value = String(DESIGN_STATE.params.borderWidth);
    if (vEl) vEl.textContent = `${DESIGN_STATE.params.borderWidth.toFixed(2)} mm`;
    onChange();
  });
  bindParamSlider('sheet-min-thick', 'val-sheet-min-thick', DESIGN_STATE.params, 'minThickness', 'mm', () => {
    const el = document.getElementById('slider-min-thick');
    const vEl = document.getElementById('val-min-thick');
    if (el) el.value = String(DESIGN_STATE.params.minThickness);
    if (vEl) vEl.textContent = `${DESIGN_STATE.params.minThickness.toFixed(2)} mm`;
    onChange();
  });
}
