/* ==========================================================================
   Step 3: Exocad "Crown Bottoms" Module — Z-Fight-Free Green Margin Seal Band
   ("No cement gap"), Elevated Yellow Cement Space & Real Intaglio Shell Data
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE } from '../core/state.js';
import { bindParamSlider } from '../core/params.js';
import { axisAnalysisRoot, requestRender } from '../core/camera.js';
import { MARGIN_STATE } from './margin.js';
import { clearAxisAndBottomsVisuals, getActiveUnitMarginContext } from './axis.js';
import { extractCertifiedClosedPrepDie } from '../../scan/cad/margin_engine.js';

const matCrownBottoms = new THREE.MeshPhongMaterial({
  color: 0xffffff,
  vertexColors: true,
  specular: new THREE.Color('#2a2a24'),
  shininess: 26,
  side: THREE.DoubleSide,
  polygonOffset: true,
  polygonOffsetFactor: -4,
  polygonOffsetUnits: -4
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

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-5, e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Builds both the visual Exocad "Crown Bottoms" surface and the clinical
 * Intaglio (inner seating surface) geometry for the active tooth unit.
 * - Green Zone (`<= borderWidth` mm from margin): No cement gap (margin seal)
 * - Yellow Zone (`> borderWidth` mm from margin): Cement gap + extra occlusal gap
 */
export function buildCrownBottomsSurfaceData(forVisualPreview = true) {
  const { pts, poly, roi } = getActiveUnitMarginContext();
  if (!pts || pts.length < 3 || !roi?.submesh) return null;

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

  const poly2D = poly.map(p => {
    const rel = p.clone().sub(center);
    return [rel.dot(t1), rel.dot(t2)];
  });

  const sub = roi.submesh;
  const p = DESIGN_STATE.params;
  const sealBandMm = Math.max(0.15, p.borderWidth || 1.00);
  const cementGapMm = Math.max(0.0, p.cementGap || 0.05);
  const extraOccMm = Math.max(0.0, p.extraCementGap || 0.08);

  // Measure die height range inside margin for occlusal ramp calculation
  let minDieH = Infinity;
  let maxDieH = -Infinity;
  const insideVerts = new Uint8Array(sub.nV);

  for (let i = 0; i < sub.nV; i++) {
    const i3 = i * 3;
    const rx = sub.positions[i3] - center.x;
    const ry = sub.positions[i3 + 1] - center.y;
    const rz = sub.positions[i3 + 2] - center.z;
    const h = rx * axis.x + ry * axis.y + rz * axis.z;
    if (h < -0.45 * mm) continue;
    const px = rx * t1.x + ry * t1.y + rz * t1.z;
    const py = rx * t2.x + ry * t2.y + rz * t2.z;
    if (pointInPolygon2D(px, py, poly2D)) {
      insideVerts[i] = 1;
      if (h < minDieH) minDieH = h;
      if (h > maxDieH) maxDieH = h;
    }
  }
  const dieSpanH = Math.max(1.0 * mm, maxDieH - minDieH);

  // Remap kept triangles into a clean welded indexed BufferGeometry
  const vertRemap = new Int32Array(sub.nV).fill(-1);
  const positions = [];
  const colors = [];
  const indices = [];

  const greenCol = new THREE.Color(0x52c79a); // Exocad soft mint-green margin seal
  const yellowCol = new THREE.Color(0xdcb848); // Exocad warm gold-yellow cement gap
  const tmpCol = new THREE.Color();

  function distToMarginMm(vx, vy, vz) {
    let minD2 = Infinity;
    for (let i = 0; i < poly.length; i++) {
      const mp = poly[i];
      const d2 = (vx - mp.x) ** 2 + (vy - mp.y) ** 2 + (vz - mp.z) ** 2;
      if (d2 < minD2) minD2 = d2;
    }
    return Math.sqrt(minD2) / mm;
  }

  function mapVertex(vi) {
    let outIdx = vertRemap[vi];
    if (outIdx !== -1) return outIdx;

    outIdx = positions.length / 3;
    vertRemap[vi] = outIdx;

    const v3 = vi * 3;
    const vx = sub.positions[v3];
    const vy = sub.positions[v3 + 1];
    const vz = sub.positions[v3 + 2];

    let nx = sub.normals[v3];
    let ny = sub.normals[v3 + 1];
    let nz = sub.normals[v3 + 2];
    const nLen = Math.hypot(nx, ny, nz) || 1.0;
    nx /= nLen; ny /= nLen; nz /= nLen;

    // Ensure normal faces outward from die center so offset never sinks into the scan
    const rx = vx - center.x, ry = vy - center.y, rz = vz - center.z;
    if (nx * rx + ny * ry + nz * rz < 0 && nx * axis.x + ny * axis.y + nz * axis.z < 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }

    const dMm = distToMarginMm(vx, vy, vz);
    const hNorm = Math.max(0, Math.min(1, ((rx * axis.x + ry * axis.y + rz * axis.z) - minDieH) / dieSpanH));

    // Smooth transition across seal border (zero gap in green band -> full gap in yellow band)
    const gapWeight = smoothstep(sealBandMm * 0.85, sealBandMm * 1.15, dMm);
    const occWeight = smoothstep(0.62, 0.90, hNorm);
    const clinicalGapMm = gapWeight * (cementGapMm + occWeight * extraOccMm);

    // Visual preview gets a tiny crisp lift above the prep surface to eliminate all Z-fighting
    const liftMm = forVisualPreview
      ? (0.065 + gapWeight * Math.max(0.06, clinicalGapMm * 1.1))
      : clinicalGapMm;

    positions.push(
      vx + nx * liftMm * mm,
      vy + ny * liftMm * mm,
      vz + nz * liftMm * mm
    );

    tmpCol.copy(greenCol).lerp(yellowCol, gapWeight);
    colors.push(tmpCol.r, tmpCol.g, tmpCol.b);
    return outIdx;
  }

  for (let t = 0; t < sub.nT; t++) {
    const a = sub.indices[t * 3];
    const b = sub.indices[t * 3 + 1];
    const c = sub.indices[t * 3 + 2];
    if (!insideVerts[a] && !insideVerts[b] && !insideVerts[c]) continue;

    const cx = (sub.positions[a * 3] + sub.positions[b * 3] + sub.positions[c * 3]) / 3 - center.x;
    const cy = (sub.positions[a * 3 + 1] + sub.positions[b * 3 + 1] + sub.positions[c * 3 + 1]) / 3 - center.y;
    const cz = (sub.positions[a * 3 + 2] + sub.positions[b * 3 + 2] + sub.positions[c * 3 + 2]) / 3 - center.z;
    const h = cx * axis.x + cy * axis.y + cz * axis.z;
    if (h < -0.35 * mm) continue;

    const px = cx * t1.x + cy * t1.y + cz * t1.z;
    const py = cx * t2.x + cy * t2.y + cz * t2.z;
    if (!pointInPolygon2D(px, py, poly2D)) continue;

    indices.push(mapVertex(a), mapVertex(b), mapVertex(c));
  }

  if (indices.length < 9) return null;

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  return {
    geometry: geo,
    center,
    axis,
    maxDieH,
    mm,
    marginPolyline: poly
  };
}

/**
 * Renders the Exocad Crown Bottoms visual shell + green insertion pin on top of the die.
 */
export function renderCrownBottomsPreview() {
  clearAxisAndBottomsVisuals();

  const data = buildCrownBottomsSurfaceData(true);
  if (!data) return;

  // Green Insertion Pin sitting right on top of the occlusal surface of the die
  const pinOrigin = data.center.clone().addScaledVector(data.axis, Math.max(1.8 * data.mm, data.maxDieH + 0.1 * data.mm));
  axisAnalysisRoot.add(new THREE.ArrowHelper(data.axis, pinOrigin, 4.8 * data.mm, 0x22c55e, 1.2 * data.mm, 0.72 * data.mm));

  const mesh = new THREE.Mesh(data.geometry, matCrownBottoms);
  mesh.name = 'CrownBottomsPreview';
  mesh.renderOrder = 5;
  axisAnalysisRoot.add(mesh);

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

  // Sync Page 1 Bottom Sheet sliders with Step 3 Crown Bottoms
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
