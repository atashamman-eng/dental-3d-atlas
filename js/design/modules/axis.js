/* ==========================================================================
   Step 2: Insertion Axis, Undercut Heatmap & Virtual Wax Blockout Module
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE, showHintBanner } from '../core/state.js';
import { bindParamSlider } from '../core/params.js';
import {
  camera,
  controls,
  axisAnalysisRoot,
  requestRender
} from '../core/camera.js';
import { MARGIN_STATE, saveCurrentMarginEntry } from './margin.js';
import {
  suggestInsertionAxis,
  runUndercutScanAndBlockout,
  extractCertifiedClosedPrepDie
} from '../../scan/cad/margin_engine.js';

const matUndercutOverlay = new THREE.MeshBasicMaterial({
  color: 0xff2a4b,
  transparent: true,
  opacity: 0.74,
  side: THREE.DoubleSide,
  depthWrite: false
});

const matBlockoutWax = new THREE.MeshPhongMaterial({
  color: 0x9b59b6,
  emissive: 0x3b185f,
  transparent: true,
  opacity: 0.48,
  side: THREE.DoubleSide,
  depthWrite: false
});

let showUndercutFlag = false;

export function clearAxisAndBottomsVisuals() {
  while (axisAnalysisRoot.children.length > 0) {
    const child = axisAnalysisRoot.children[0];
    axisAnalysisRoot.remove(child);
    if (child.geometry) child.geometry.dispose();
  }
  requestRender();
}

export function getActiveUnitMarginContext() {
  const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi || 16;
  const entry = MARGIN_STATE.savedMargins.get(fdi);
  const pts = entry?.controlPoints?.length >= 3 ? entry.controlPoints : MARGIN_STATE.controlPoints;
  const poly = entry?.denseMarginPolyline?.length >= 6
    ? entry.denseMarginPolyline
    : (MARGIN_STATE.denseMarginPolyline.length >= 6 ? MARGIN_STATE.denseMarginPolyline : pts);
  const roi = entry?.roiCache || MARGIN_STATE.roiCache;
  return { fdi, entry, pts, poly, roi };
}

function updateAxisBadges(tiltDeg, ucAreaMm2) {
  const tiltEl = document.getElementById('axis-tilt-badge');
  const ucEl = document.getElementById('undercut-area-badge');
  if (tiltEl) tiltEl.textContent = `${Number(tiltDeg || 0).toFixed(1)}°`;
  if (ucEl) ucEl.textContent = `${Number(ucAreaMm2 || 0).toFixed(2)} mm²`;
}

export function computeInsertionAxisForActiveUnit(showBanner = true) {
  const { pts, poly, roi } = getActiveUnitMarginContext();
  if (!pts || pts.length < 3 || !roi?.submesh) {
    if (showBanner) showHintBanner('⚠️ Trace and close a margin line first (Step 1).', true, 2600);
    return null;
  }

  const camUpHint = camera.position.clone().sub(poly[0]).normalize();
  const draftDeg = DESIGN_STATE.params.draftAngleDeg || 3.0;
  const axisResult = suggestInsertionAxis(roi.submesh, roi.bvh, poly, camUpHint, draftDeg);

  MARGIN_STATE.insertionAxis = axisResult.axis.clone();
  DESIGN_STATE.customInsertionAxis = axisResult.axis.clone();

  const ucResult = runUndercutScanAndBlockout(roi.submesh, roi.bvh, poly, axisResult.axis, draftDeg);
  MARGIN_STATE.undercutAreaMm2 = ucResult.undercutAreaMm2;
  MARGIN_STATE.undercutMaxDepthMm = ucResult.maxDepthMm;

  const closedDie = extractCertifiedClosedPrepDie(roi.submesh, poly, axisResult.axis);
  if (closedDie) MARGIN_STATE.prepDie = closedDie;

  saveCurrentMarginEntry();
  updateAxisBadges(axisResult.tiltDeg, ucResult.undercutAreaMm2);

  if (showBanner) {
    showHintBanner(
      `📐 <b>Insertion Axis Set</b> (Tilt ${axisResult.tiltDeg.toFixed(1)}°) • Undercut: <b>${ucResult.undercutAreaMm2.toFixed(2)} mm²</b>`,
      true,
      3600
    );
  }
  return { axisResult, ucResult, closedDie };
}

export function renderAxisAndUndercutPreview(forceShowUndercut = null) {
  if (typeof forceShowUndercut === 'boolean') {
    showUndercutFlag = forceShowUndercut;
    document.getElementById('btn-toggle-undercut')?.classList.toggle('active', showUndercutFlag);
  }

  clearAxisAndBottomsVisuals();

  const { pts, poly, roi } = getActiveUnitMarginContext();
  if (!pts || pts.length < 3) return;

  const center = new THREE.Vector3();
  poly.forEach(p => center.add(p));
  center.divideScalar(poly.length);

  const axis = (DESIGN_STATE.customInsertionAxis || MARGIN_STATE.insertionAxis || new THREE.Vector3(0, 1, 0)).clone().normalize();
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;

  // Green insertion pin above the prepared die
  const origin = center.clone().addScaledVector(axis, 2.2 * mm);
  axisAnalysisRoot.add(new THREE.ArrowHelper(axis, origin, 6.8 * mm, 0x22c55e, 1.5 * mm, 0.9 * mm));

  if (showUndercutFlag && roi?.submesh) {
    const draftDeg = DESIGN_STATE.params.draftAngleDeg || 3.0;
    const ucResult = runUndercutScanAndBlockout(roi.submesh, roi.bvh, poly, axis, draftDeg);
    updateAxisBadges(0, ucResult.undercutAreaMm2);

    if (ucResult.undercutPositions.length >= 9) {
      const uGeo = new THREE.BufferGeometry();
      uGeo.setAttribute('position', new THREE.BufferAttribute(ucResult.undercutPositions, 3));
      uGeo.computeVertexNormals();
      axisAnalysisRoot.add(new THREE.Mesh(uGeo, matUndercutOverlay));
    }

    if (ucResult.blockoutPositions.length >= 9) {
      const bGeo = new THREE.BufferGeometry();
      bGeo.setAttribute('position', new THREE.BufferAttribute(ucResult.blockoutPositions, 3));
      bGeo.computeVertexNormals();
      axisAnalysisRoot.add(new THREE.Mesh(bGeo, matBlockoutWax));
    }
  }

  requestRender();
}

export function bindAxisStepControls() {
  document.getElementById('btn-auto-axis')?.addEventListener('click', () => {
    computeInsertionAxisForActiveUnit(true);
    renderAxisAndUndercutPreview();
  });

  document.getElementById('btn-axis-from-view')?.addEventListener('click', () => {
    const viewDir = camera.position.clone().sub(controls.target).normalize();
    MARGIN_STATE.insertionAxis = viewDir.clone();
    DESIGN_STATE.customInsertionAxis = viewDir.clone();
    saveCurrentMarginEntry();
    renderAxisAndUndercutPreview();
    showHintBanner('👁️ <b>Insertion Axis locked to current view direction!</b>', true, 2600);
  });

  document.getElementById('btn-toggle-undercut')?.addEventListener('click', () => {
    renderAxisAndUndercutPreview(!showUndercutFlag);
  });

  bindParamSlider('slider-draft-angle', 'val-draft-angle', DESIGN_STATE.params, 'draftAngleDeg', '°', () => {
    if (showUndercutFlag) renderAxisAndUndercutPreview(true);
  });
}
