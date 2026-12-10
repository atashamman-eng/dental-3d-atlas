/* ==========================================================================
   Exocad & DQ-Kernel Margin Detection, Geodesic Surface Curve, Validation,
   Fibonacci Axis & BVH Ray-Cast Undercut/Blockout Controller (Section 1 v47)
   ========================================================================== */

import * as THREE from 'three';
import { scene, camera, renderer, controls, requestRender } from './viewer.js';
import {
  extractWeldedFloat64Mesh,
  Float64MeshBVH,
  computeMeyerDesbrunCurvatures
} from './cad/math_mesh.js';
import {
  proposeMarginLoop,
  snapPointToSurfaceOrRidge,
  traceGeodesicMarginPolyline,
  validateMarginLine,
  suggestInsertionAxis,
  runUndercutScanAndBlockout,
  extractCertifiedClosedPrepDie
} from './cad/margin_engine.js';

const UPPER_RIGHT_FDI = [18, 17, 16, 15, 14, 13, 12, 11];
const UPPER_LEFT_FDI = [21, 22, 23, 24, 25, 26, 27, 28];
const LOWER_RIGHT_FDI = [48, 47, 46, 45, 44, 43, 42, 41];
const LOWER_LEFT_FDI = [31, 32, 33, 34, 35, 36, 37, 38];

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

const marginGroup = new THREE.Group();
marginGroup.name = 'ExocadMarginGroup';
scene.add(marginGroup);

const axisAnalysisGroup = new THREE.Group();
axisAnalysisGroup.name = 'ExocadAxisUndercutGroup';
scene.add(axisAnalysisGroup);

const handleGeo = new THREE.SphereGeometry(0.30, 14, 14);
const matHandleNormal = new THREE.MeshBasicMaterial({ color: 0x00e676 });
const matHandleFirst = new THREE.MeshBasicMaterial({ color: 0x00e5ff });
const matHandleActive = new THREE.MeshBasicMaterial({ color: 0xffaa00 });
const matHandleLocked = new THREE.MeshBasicMaterial({ color: 0x00d2ff });

const matTubeEditing = new THREE.MeshLambertMaterial({ color: 0x00f57a, emissive: 0x005522 });
const matTubeWarn = new THREE.MeshLambertMaterial({ color: 0xffb300, emissive: 0x553300 });
const matTubeFail = new THREE.MeshLambertMaterial({ color: 0xff2a4b, emissive: 0x660015 });
const matTubeLocked = new THREE.MeshLambertMaterial({ color: 0x00d2ff, emissive: 0x004466 });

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
  opacity: 0.50,
  side: THREE.DoubleSide,
  depthWrite: false
});

const NUDGE_STEPS = [
  { label: '50 (0.5)', mm: 0.50 },
  { label: '20 (0.2)', mm: 0.20 },
  { label: '5 (0.05)', mm: 0.05 }
];

export const MARGIN_STATE = {
  mode: 'manual',
  selectedFdi: null,
  desiredPointCount: 8,
  awaitingSeedTap: false,
  awaitingNextManualTap: false,
  mobileAimEnabled: false,
  isSubgingival: false,
  isClosed: false,
  isLocked: false,
  targetMesh: null,
  mmScale: 1.0,
  toothFrame: null,
  roiCache: null,            // { count, pos, norm, submesh, bvh, curvatures }
  denseMarginPolyline: [],   // True on-surface geodesic margin vertices
  marginValidation: null,    // Full validateMarginLine report
  insertionAxis: null,       // Optimal Fibonacci Insertion Axis (THREE.Vector3)
  undercutAreaMm2: 0,
  undercutMaxDepthMm: 0,
  prepDie: null,             // Certified Closed Watertight Float64 Prep Die
  showUndercutOverlay: false,
  controlPoints: [],
  controlNormals: [],
  handleMeshes: [],
  splineMesh: null,
  activePointIdx: 0,
  stepTierIdx: 1,
  savedMargins: new Map()
};

const fdiPanelEl = document.getElementById('fdi-panel');
const dpadPanelEl = document.getElementById('margin-dpad-panel');
const drawnMarginsBarEl = document.getElementById('drawn-margins-bar');
const marginHintEl = document.getElementById('margin-hint-banner');
const dpadTitleEl = document.getElementById('dpad-title');
const btnStepToggle = document.getElementById('dpad-step');
const btnLockMargin = document.getElementById('btn-lock-margin');
const btnCloseLoop = document.getElementById('btn-close-loop');
const btnMarginTool = document.getElementById('btn-margin-tool');
const btnMobileAim = document.getElementById('btn-mobile-aim');
const aimOverlayEl = document.getElementById('aim-crosshair-overlay');
const btnConfirmAim = document.getElementById('btn-confirm-aim');
const btnModeManual = document.getElementById('btn-mode-manual');
const btnModeAuto = document.getElementById('btn-mode-auto');
const autoPtCountBarEl = document.getElementById('auto-pt-count-bar');
const btnToggleUndercut = document.getElementById('btn-toggle-undercut');

let getActiveScanMeshFn = () => null;
let onOpenCallback = () => {};
let onMarginLockedForCrownCallback = () => {};
let onMarginUpdatedLiveCallback = () => {};
let getCrownAimStatusFn = () => ({ active: false, label: '' });
let onCrownAimConfirmFn = () => false;
let hintTimer = null;

function showHintBanner(text, visible = true, autoHideMs = 3800) {
  if (!marginHintEl) return;
  if (hintTimer) clearTimeout(hintTimer);
  marginHintEl.innerHTML = text;
  marginHintEl.classList.toggle('visible', visible);
  if (visible && autoHideMs > 0) {
    hintTimer = setTimeout(() => marginHintEl.classList.remove('visible'), autoHideMs);
  }
}

export function initMarginModule(
  getActiveMeshCallback,
  onPanelOpenCallback,
  onLockCrownCallback,
  onMarginEditedCallback,
  crownAimStatusCallback,
  crownAimConfirmCallback
) {
  getActiveScanMeshFn = getActiveMeshCallback;
  onOpenCallback = onPanelOpenCallback;
  if (onLockCrownCallback) onMarginLockedForCrownCallback = onLockCrownCallback;
  if (onMarginEditedCallback) onMarginUpdatedLiveCallback = onMarginEditedCallback;
  if (crownAimStatusCallback) getCrownAimStatusFn = crownAimStatusCallback;
  if (crownAimConfirmCallback) onCrownAimConfirmFn = crownAimConfirmCallback;

  buildFdiArchGrid('fdi-upper-right', UPPER_RIGHT_FDI);
  buildFdiArchGrid('fdi-upper-left', UPPER_LEFT_FDI);
  buildFdiArchGrid('fdi-lower-right', LOWER_RIGHT_FDI);
  buildFdiArchGrid('fdi-lower-left', LOWER_LEFT_FDI);

  bindCanvasPointerInteractions();
  bindDpadAndAimControls();
}

function buildFdiArchGrid(containerId, fdiList) {
  const container = document.getElementById(containerId);
  if (!container) return;
  container.innerHTML = '';
  fdiList.forEach(fdi => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'fdi-tooth-btn';
    btn.setAttribute('data-fdi', String(fdi));
    btn.textContent = String(fdi);
    btn.addEventListener('click', () => selectFdiToothForMargin(fdi));
    container.appendChild(btn);
  });
}

function clearAxisAndUndercutVisuals() {
  while (axisAnalysisGroup.children.length > 0) {
    const child = axisAnalysisGroup.children[0];
    axisAnalysisGroup.remove(child);
    if (child.geometry) child.geometry.dispose();
  }
}

/**
 * Runs the full Section 1 Axis + BVH Undercut/Blockout + Certified Closed Prep Die pipeline.
 */
export function runFibonacciInsertionAxisAndDieExtraction(showVisuals = true) {
  if (MARGIN_STATE.controlPoints.length < 3) {
    showHintBanner('⚠️ Place at least 3 margin points before computing Insertion Axis.', true, 2400);
    return null;
  }

  const roi = MARGIN_STATE.roiCache;
  if (!roi?.submesh) return null;

  const polyline = MARGIN_STATE.denseMarginPolyline.length >= 6
    ? MARGIN_STATE.denseMarginPolyline
    : MARGIN_STATE.controlPoints;

  const camUpHint = camera.position.clone().sub(polyline[0]).normalize();
  const axisResult = suggestInsertionAxis(roi.submesh, roi.bvh, polyline, camUpHint, 2.0);

  MARGIN_STATE.insertionAxis = axisResult.axis.clone();
  const ucResult = runUndercutScanAndBlockout(roi.submesh, roi.bvh, polyline, axisResult.axis, 2.0);
  MARGIN_STATE.undercutAreaMm2 = ucResult.undercutAreaMm2;
  MARGIN_STATE.undercutMaxDepthMm = ucResult.maxDepthMm;

  const closedDie = extractCertifiedClosedPrepDie(roi.submesh, polyline, axisResult.axis);
  if (closedDie) {
    MARGIN_STATE.prepDie = closedDie;
  }

  if (showVisuals) {
    MARGIN_STATE.showUndercutOverlay = true;
    btnToggleUndercut?.classList.add('active');
    renderAxisAndUndercutVisuals(axisResult, ucResult);
    const dieTag = closedDie?.isCertifiedWatertight ? '✅ Closed Die' : 'Die Ready';
    showHintBanner(
      `📐 <b>Axis Tilt ${axisResult.tiltDeg.toFixed(1)}°</b> • Undercut: <b>${ucResult.undercutAreaMm2.toFixed(2)} mm²</b> (Depth ${ucResult.maxDepthMm.toFixed(2)}mm) • ${dieTag}`,
      true,
      4200
    );
  } else if (MARGIN_STATE.showUndercutOverlay) {
    renderAxisAndUndercutVisuals(axisResult, ucResult);
  }

  syncTopDrawnMarginsBar();
  onMarginUpdatedLiveCallback();
  return { axisResult, ucResult, closedDie };
}

function renderAxisAndUndercutVisuals(axisResult, ucResult) {
  clearAxisAndUndercutVisuals();
  if (!MARGIN_STATE.showUndercutOverlay || !axisResult) {
    requestRender();
    return;
  }

  const mm = MARGIN_STATE.mmScale || 1.0;
  const origin = axisResult.center.clone().addScaledVector(axisResult.axis, 1.0 * mm);
  const arrow = new THREE.ArrowHelper(axisResult.axis, origin, 7.2 * mm, 0x00e5ff, 1.5 * mm, 0.85 * mm);
  axisAnalysisGroup.add(arrow);

  if (ucResult && ucResult.undercutPositions.length >= 9) {
    const uGeo = new THREE.BufferGeometry();
    uGeo.setAttribute('position', new THREE.BufferAttribute(ucResult.undercutPositions, 3));
    uGeo.computeVertexNormals();
    axisAnalysisGroup.add(new THREE.Mesh(uGeo, matUndercutOverlay));
  }

  if (ucResult && ucResult.blockoutPositions.length >= 9) {
    const bGeo = new THREE.BufferGeometry();
    bGeo.setAttribute('position', new THREE.BufferAttribute(ucResult.blockoutPositions, 3));
    bGeo.computeVertexNormals();
    axisAnalysisGroup.add(new THREE.Mesh(bGeo, matBlockoutWax));
  }

  requestRender();
}

function syncTopDrawnMarginsBar() {
  if (!drawnMarginsBarEl) return;

  if (MARGIN_STATE.selectedFdi && MARGIN_STATE.controlPoints.length > 0) {
    MARGIN_STATE.savedMargins.set(MARGIN_STATE.selectedFdi, {
      fdi: MARGIN_STATE.selectedFdi,
      controlPoints: MARGIN_STATE.controlPoints.map(p => p.clone()),
      controlNormals: MARGIN_STATE.controlNormals.map(n => n.clone()),
      denseMarginPolyline: MARGIN_STATE.denseMarginPolyline.map(p => p.clone()),
      marginValidation: MARGIN_STATE.marginValidation,
      isClosed: MARGIN_STATE.isClosed,
      isLocked: MARGIN_STATE.isLocked,
      roiCache: MARGIN_STATE.roiCache,
      toothFrame: MARGIN_STATE.toothFrame,
      insertionAxis: MARGIN_STATE.insertionAxis ? MARGIN_STATE.insertionAxis.clone() : null,
      undercutAreaMm2: MARGIN_STATE.undercutAreaMm2 || 0,
      undercutMaxDepthMm: MARGIN_STATE.undercutMaxDepthMm || 0,
      prepDie: MARGIN_STATE.prepDie || null
    });
  }

  drawnMarginsBarEl.innerHTML = '';
  if (MARGIN_STATE.savedMargins.size === 0) {
    drawnMarginsBarEl.classList.remove('visible');
    return;
  }

  MARGIN_STATE.savedMargins.forEach((entry, fdi) => {
    const chip = document.createElement('div');
    chip.className = 'margin-tooth-chip' + (fdi === MARGIN_STATE.selectedFdi ? ' active' : '');

    let statusIcon = entry.isLocked ? '👑' : (entry.isClosed ? '✅' : '✏️');
    if (entry.isClosed && entry.marginValidation && !entry.marginValidation.passed) statusIcon = '🔴';

    const labelSpan = document.createElement('span');
    labelSpan.textContent = `🦷 #${fdi} (${entry.controlPoints.length} Pts ${statusIcon})`;
    labelSpan.addEventListener('click', () => switchToSavedToothMargin(fdi));

    const delBtn = document.createElement('button');
    delBtn.type = 'button';
    delBtn.className = 'chip-del-btn';
    delBtn.title = `Delete Margin for Tooth #${fdi}`;
    delBtn.textContent = '🗑️';
    delBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      deleteMarginByFdi(fdi);
    });

    chip.appendChild(labelSpan);
    chip.appendChild(delBtn);
    drawnMarginsBarEl.appendChild(chip);
  });

  drawnMarginsBarEl.classList.add('visible');
}

function switchToSavedToothMargin(fdi) {
  const entry = MARGIN_STATE.savedMargins.get(fdi);
  if (!entry) return;

  MARGIN_STATE.selectedFdi = fdi;
  MARGIN_STATE.controlPoints = entry.controlPoints.map(p => p.clone());
  MARGIN_STATE.controlNormals = entry.controlNormals.map(n => n.clone());
  MARGIN_STATE.denseMarginPolyline = (entry.denseMarginPolyline || []).map(p => p.clone());
  MARGIN_STATE.marginValidation = entry.marginValidation || null;
  MARGIN_STATE.isClosed = entry.isClosed;
  MARGIN_STATE.isLocked = entry.isLocked;
  MARGIN_STATE.roiCache = entry.roiCache;
  MARGIN_STATE.toothFrame = entry.toothFrame;
  MARGIN_STATE.insertionAxis = entry.insertionAxis ? entry.insertionAxis.clone() : null;
  MARGIN_STATE.undercutAreaMm2 = entry.undercutAreaMm2 || 0;
  MARGIN_STATE.undercutMaxDepthMm = entry.undercutMaxDepthMm || 0;
  MARGIN_STATE.prepDie = entry.prepDie || null;
  MARGIN_STATE.awaitingSeedTap = false;
  MARGIN_STATE.awaitingNextManualTap = false;
  MARGIN_STATE.activePointIdx = MARGIN_STATE.controlPoints.length - 1;

  clearAxisAndUndercutVisuals();
  rebuildMargin3DObjects();
  updateDpadHeaderUI();
  dpadPanelEl?.classList.add('visible');
  onMarginUpdatedLiveCallback();
}

export function deleteMarginByFdi(fdi) {
  MARGIN_STATE.savedMargins.delete(fdi);

  if (MARGIN_STATE.selectedFdi === fdi) {
    MARGIN_STATE.controlPoints = [];
    MARGIN_STATE.controlNormals = [];
    MARGIN_STATE.denseMarginPolyline = [];
    MARGIN_STATE.marginValidation = null;
    MARGIN_STATE.isClosed = false;
    MARGIN_STATE.isLocked = false;
    MARGIN_STATE.insertionAxis = null;
    MARGIN_STATE.prepDie = null;
    MARGIN_STATE.awaitingSeedTap = false;
    MARGIN_STATE.awaitingNextManualTap = false;
    clearAxisAndUndercutVisuals();

    if (MARGIN_STATE.savedMargins.size > 0) {
      switchToSavedToothMargin(MARGIN_STATE.savedMargins.keys().next().value);
    } else {
      MARGIN_STATE.selectedFdi = null;
      rebuildMargin3DObjects();
      dpadPanelEl?.classList.remove('visible');
      btnMarginTool?.classList.remove('active');
    }
  }

  syncTopDrawnMarginsBar();
  syncAimUI();
  onMarginUpdatedLiveCallback();
  showHintBanner(`🗑️ Margin for <b>Tooth #${fdi}</b> deleted.`, true, 2000);
}

export function toggleFdiSelectorPanel(forceState) {
  const mesh = getActiveScanMeshFn();
  if (!mesh) {
    showHintBanner('⚠️ Please load a 3D dental scan first!', true, 2200);
    return;
  }

  const shouldOpen = typeof forceState === 'boolean'
    ? forceState
    : !fdiPanelEl.classList.contains('visible');

  if (shouldOpen) {
    onOpenCallback();
    dpadPanelEl?.classList.remove('visible');
    fdiPanelEl?.classList.add('visible');
    btnMarginTool?.classList.add('active');
  } else {
    fdiPanelEl?.classList.remove('visible');
    if (!dpadPanelEl?.classList.contains('visible') && !MARGIN_STATE.awaitingSeedTap) {
      btnMarginTool?.classList.remove('active');
    }
  }
}

export function closeMarginPanels() {
  fdiPanelEl?.classList.remove('visible');
}

function setMarginDrawingMode(newMode) {
  MARGIN_STATE.mode = newMode === 'auto' ? 'auto' : 'manual';
  btnModeManual?.classList.toggle('active', MARGIN_STATE.mode === 'manual');
  btnModeAuto?.classList.toggle('active', MARGIN_STATE.mode === 'auto');
  autoPtCountBarEl?.classList.toggle('hidden-bar', MARGIN_STATE.mode !== 'auto');
}

export function syncAimUI() {
  btnMobileAim?.classList.toggle('active', MARGIN_STATE.mobileAimEnabled);
  aimOverlayEl?.classList.toggle('visible', MARGIN_STATE.mobileAimEnabled);

  const crownAim = getCrownAimStatusFn();
  const showConfirmBtn = MARGIN_STATE.mobileAimEnabled && (
    crownAim.active ||
    MARGIN_STATE.awaitingSeedTap ||
    (MARGIN_STATE.controlPoints.length > 0 && !MARGIN_STATE.isLocked)
  );
  btnConfirmAim?.classList.toggle('visible', showConfirmBtn);

  if (btnConfirmAim) {
    if (crownAim.active) {
      btnConfirmAim.textContent = crownAim.label;
    } else if (MARGIN_STATE.awaitingSeedTap || MARGIN_STATE.controlPoints.length === 0) {
      btnConfirmAim.textContent = MARGIN_STATE.mode === 'auto' ? '🎯 Auto κ₂ Margin' : '🎯 Place Point 1';
    } else if (MARGIN_STATE.mode === 'manual' && !MARGIN_STATE.isClosed) {
      btnConfirmAim.textContent = `➕ Place Pt ${MARGIN_STATE.controlPoints.length + 1} (Tap Pt 1 to Close)`;
    } else {
      btnConfirmAim.textContent = `🎯 Move Pt ${MARGIN_STATE.activePointIdx + 1} Here`;
    }
  }
}

export function toggleMobileAimMode(forceState) {
  MARGIN_STATE.mobileAimEnabled = typeof forceState === 'boolean'
    ? forceState
    : !MARGIN_STATE.mobileAimEnabled;

  const crownAim = getCrownAimStatusFn();
  if (MARGIN_STATE.mobileAimEnabled && !crownAim.active && !MARGIN_STATE.selectedFdi && MARGIN_STATE.controlPoints.length === 0) {
    MARGIN_STATE.selectedFdi = 48;
    MARGIN_STATE.awaitingSeedTap = true;
    showHintBanner('📱 <b>Aim Active (#48)</b> — Aim center (+) at margin edge & tap <b>🎯 Place Point 1</b>', true);
  }
  syncAimUI();
}

function selectFdiToothForMargin(fdi) {
  MARGIN_STATE.selectedFdi = fdi;
  MARGIN_STATE.isLocked = false;
  MARGIN_STATE.isClosed = false;
  MARGIN_STATE.insertionAxis = null;
  MARGIN_STATE.prepDie = null;
  MARGIN_STATE.denseMarginPolyline = [];
  MARGIN_STATE.marginValidation = null;
  MARGIN_STATE.controlPoints = [];
  MARGIN_STATE.controlNormals = [];
  clearAxisAndUndercutVisuals();

  document.querySelectorAll('.fdi-tooth-btn').forEach(b => {
    b.classList.toggle('active', Number(b.getAttribute('data-fdi')) === fdi);
  });

  fdiPanelEl?.classList.remove('visible');
  MARGIN_STATE.awaitingSeedTap = true;
  MARGIN_STATE.awaitingNextManualTap = false;
  btnMarginTool?.classList.add('active');
  rebuildMargin3DObjects();
  syncAimUI();

  if (MARGIN_STATE.mode === 'manual') {
    showHintBanner(`✏️ <b>Tooth #${fdi}</b> — Tap finish line for <b>Pt 1</b> (Geodesic + κ₂ Snap). Tap cyan <b>Pt 1</b> to close!`, true);
  } else {
    showHintBanner(`🤖 <b>Tooth #${fdi} (Auto κ₂ Crest Walk)</b> — Tap finish line to trace ${MARGIN_STATE.desiredPointCount} geodesic anchors`, true);
  }
}

function computeMeshMmScale(mesh) {
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const size = mesh.geometry.boundingBox.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 60;
  if (maxDim >= 18 && maxDim <= 180) return 1.0;
  return maxDim / 65.0;
}

/**
 * Extracts Float64 welded ROI mesh, builds exact Float64MeshBVH, computes
 * Meyer-Desbrun Mixed-Area Curvatures + Weingarten Ridge Tensor, and provides
 * backward-compatible compact Float32 views (`pos`, `norm`, `count`).
 */
function buildFullFloat64RoiAroundPoint(mesh, hitPoint, radiusMm = 11.5) {
  const mm = MARGIN_STATE.mmScale || 1.0;
  const submesh = extractWeldedFloat64Mesh(mesh, hitPoint, radiusMm, mm);
  if (!submesh) return null;

  const bvh = new Float64MeshBVH(submesh, 8);
  const curvatures = computeMeyerDesbrunCurvatures(submesh);

  const stride = Math.max(1, Math.floor(submesh.nV / 4200));
  const outCount = Math.ceil(submesh.nV / stride);
  const pos32 = new Float32Array(outCount * 3);
  const norm32 = new Float32Array(outCount * 3);
  let o = 0;
  for (let i = 0; i < submesh.nV && o < outCount; i += stride) {
    pos32[o * 3] = submesh.positions[i * 3];
    pos32[o * 3 + 1] = submesh.positions[i * 3 + 1];
    pos32[o * 3 + 2] = submesh.positions[i * 3 + 2];
    norm32[o * 3] = submesh.normals[i * 3];
    norm32[o * 3 + 1] = submesh.normals[i * 3 + 1];
    norm32[o * 3 + 2] = submesh.normals[i * 3 + 2];
    o++;
  }

  MARGIN_STATE.roiCache = {
    count: o,
    pos: pos32,
    norm: norm32,
    submesh,
    bvh,
    curvatures
  };
  return MARGIN_STATE.roiCache;
}

function snapScreenRayToCachedRoi(rayOrigin, rayDir, fallbackPt, fallbackNorm) {
  const roi = MARGIN_STATE.roiCache;
  if (!roi || roi.count === 0) return { point: fallbackPt.clone(), normal: fallbackNorm.clone() };

  const { pos, norm, count } = roi;
  const ox = rayOrigin.x, oy = rayOrigin.y, oz = rayOrigin.z;
  const dx = rayDir.x, dy = rayDir.y, dz = rayDir.z;
  let bestIdx = -1, bestScore = Infinity;

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    const vx = pos[i3] - ox, vy = pos[i3 + 1] - oy, vz = pos[i3 + 2] - oz;
    const t = vx * dx + vy * dy + vz * dz;
    if (t <= 0) continue;
    const px = vx - t * dx, py = vy - t * dy, pz = vz - t * dz;
    const perpSq = px * px + py * py + pz * pz;
    if (perpSq < bestScore) { bestScore = perpSq; bestIdx = i; }
  }

  if (bestIdx !== -1) {
    const b3 = bestIdx * 3;
    return {
      point: new THREE.Vector3(pos[b3], pos[b3 + 1], pos[b3 + 2]),
      normal: new THREE.Vector3(norm[b3], norm[b3 + 1], norm[b3 + 2])
    };
  }
  return { point: fallbackPt.clone(), normal: fallbackNorm.clone() };
}

function snap3DPointToCachedRoi(candidatePt, hintNormal, useRidgeMagnet = false) {
  const roi = MARGIN_STATE.roiCache;
  if (!roi?.submesh) return { point: candidatePt.clone(), normal: hintNormal.clone(), snappedToRidge: false };
  return snapPointToSurfaceOrRidge(roi.submesh, roi.bvh, roi.curvatures, candidatePt, useRidgeMagnet, 0.38);
}

function isPointNearFirstPoint(candidate3D, clientX, clientY) {
  if (MARGIN_STATE.controlPoints.length < 3 || MARGIN_STATE.isClosed) return false;
  const mm = MARGIN_STATE.mmScale || 1.0;
  const pt1 = MARGIN_STATE.controlPoints[0];

  if (candidate3D && candidate3D.distanceTo(pt1) <= 0.95 * mm) return true;

  if (typeof clientX === 'number' && typeof clientY === 'number') {
    const rect = renderer.domElement.getBoundingClientRect();
    const projected = pt1.clone().project(camera);
    const sx = (projected.x * 0.5 + 0.5) * rect.width + rect.left;
    const sy = (-projected.y * 0.5 + 0.5) * rect.height + rect.top;
    if (Math.hypot(clientX - sx, clientY - sy) <= 24) return true;
  }
  return false;
}

function bindCanvasPointerInteractions() {
  const domEl = renderer.domElement;
  let downX = 0, downY = 0, downTime = 0, draggingHandleIdx = -1;

  function updatePointerNDC(clientX, clientY) {
    const rect = domEl.getBoundingClientRect();
    pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNDC, camera);
  }

  domEl.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    downX = e.clientX; downY = e.clientY; downTime = performance.now();
    draggingHandleIdx = -1;

    if (MARGIN_STATE.handleMeshes.length > 0 && !MARGIN_STATE.awaitingSeedTap && !MARGIN_STATE.isLocked) {
      updatePointerNDC(e.clientX, e.clientY);
      const handleHits = raycaster.intersectObjects(MARGIN_STATE.handleMeshes, false);
      if (handleHits.length > 0) {
        const hitIdx = handleHits[0].object.userData.pointIndex;
        if (typeof hitIdx === 'number') {
          if (!MARGIN_STATE.isClosed && hitIdx === 0 && MARGIN_STATE.controlPoints.length >= 3) {
            closeManualMarginLoop();
            e.stopImmediatePropagation();
            return;
          }
          draggingHandleIdx = hitIdx;
          setActiveControlPoint(hitIdx);
          dpadPanelEl?.classList.add('visible');
          controls.enabled = false;
          e.stopImmediatePropagation();
        }
      }
    }
  }, true);

  window.addEventListener('pointermove', (e) => {
    if (draggingHandleIdx === -1 || MARGIN_STATE.isLocked) return;
    updatePointerNDC(e.clientX, e.clientY);
    const snapped = snapScreenRayToCachedRoi(
      raycaster.ray.origin,
      raycaster.ray.direction,
      MARGIN_STATE.controlPoints[draggingHandleIdx],
      MARGIN_STATE.controlNormals[draggingHandleIdx]
    );
    MARGIN_STATE.controlPoints[draggingHandleIdx].copy(snapped.point);
    MARGIN_STATE.controlNormals[draggingHandleIdx].copy(snapped.normal);
    rebuildMargin3DObjects(false); // fast spline preview during drag
  }, true);

  const finishDragOrTap = (e) => {
    if (draggingHandleIdx !== -1) {
      const draggedIdx = draggingHandleIdx;
      draggingHandleIdx = -1;
      controls.enabled = true;

      const N = MARGIN_STATE.controlPoints.length;
      if (!MARGIN_STATE.isClosed && N >= 3 && draggedIdx === N - 1) {
        if (isPointNearFirstPoint(MARGIN_STATE.controlPoints[draggedIdx], e.clientX, e.clientY)) {
          if (N >= 4) {
            MARGIN_STATE.controlPoints.pop();
            MARGIN_STATE.controlNormals.pop();
            MARGIN_STATE.activePointIdx = 0;
          }
          closeManualMarginLoop();
          return;
        }
      }

      const magnet = snap3DPointToCachedRoi(
        MARGIN_STATE.controlPoints[draggedIdx],
        MARGIN_STATE.controlNormals[draggedIdx],
        true
      );
      MARGIN_STATE.controlPoints[draggedIdx].copy(magnet.point);
      MARGIN_STATE.controlNormals[draggedIdx].copy(magnet.normal);

      rebuildMargin3DObjects(true); // full geodesic re-trace & validation on release
      syncTopDrawnMarginsBar();
      onMarginUpdatedLiveCallback();
      return;
    }

    if (!e.isPrimary) return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 8 || performance.now() - downTime > 360) return;

    if (!MARGIN_STATE.isClosed && MARGIN_STATE.controlPoints.length >= 3) {
      if (isPointNearFirstPoint(null, e.clientX, e.clientY)) {
        closeManualMarginLoop();
        return;
      }
    }

    updatePointerNDC(e.clientX, e.clientY);

    if (MARGIN_STATE.awaitingSeedTap) {
      const targetMesh = getActiveScanMeshFn();
      if (!targetMesh) return;
      const hits = raycaster.intersectObject(targetMesh, false);
      if (hits.length > 0) handleFirstToothPointHit(targetMesh, hits[0]);
      return;
    }

    if (MARGIN_STATE.mode === 'manual' && !MARGIN_STATE.isClosed && !MARGIN_STATE.isLocked && MARGIN_STATE.controlPoints.length >= 1) {
      const targetMesh = MARGIN_STATE.targetMesh || getActiveScanMeshFn();
      if (!targetMesh) return;
      const hits = raycaster.intersectObject(targetMesh, false);
      if (hits.length > 0) {
        if (isPointNearFirstPoint(hits[0].point, e.clientX, e.clientY)) {
          closeManualMarginLoop();
          return;
        }

        const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
        const worldNormal = hits[0].face
          ? hits[0].face.normal.clone().applyMatrix3(normalMatrix).normalize()
          : new THREE.Vector3(0, 1, 0);

        const snapped = snap3DPointToCachedRoi(hits[0].point, worldNormal, true);
        if (MARGIN_STATE.awaitingNextManualTap) {
          const idx = MARGIN_STATE.activePointIdx;
          MARGIN_STATE.controlPoints[idx].copy(snapped.point);
          MARGIN_STATE.controlNormals[idx].copy(snapped.normal);
          MARGIN_STATE.awaitingNextManualTap = false;
        } else {
          MARGIN_STATE.controlPoints.push(snapped.point.clone());
          MARGIN_STATE.controlNormals.push(snapped.normal.clone());
          MARGIN_STATE.activePointIdx = MARGIN_STATE.controlPoints.length - 1;
        }

        rebuildMargin3DObjects(true);
        updateDpadHeaderUI();
        syncTopDrawnMarginsBar();
        syncAimUI();
      }
    }
  };

  window.addEventListener('pointerup', finishDragOrTap, true);
  window.addEventListener('pointercancel', () => {
    if (draggingHandleIdx !== -1) { draggingHandleIdx = -1; controls.enabled = true; }
  }, true);
}

function handleFirstToothPointHit(targetMesh, hitInfo) {
  MARGIN_STATE.awaitingSeedTap = false;
  MARGIN_STATE.targetMesh = targetMesh;
  MARGIN_STATE.mmScale = computeMeshMmScale(targetMesh);

  const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
  const hitPoint = hitInfo.point.clone();
  const hitNormal = hitInfo.face
    ? hitInfo.face.normal.clone().applyMatrix3(normalMatrix).normalize()
    : new THREE.Vector3(0, 1, 0);

  const fdiDigit = MARGIN_STATE.selectedFdi ? (MARGIN_STATE.selectedFdi % 10) : 6;
  const nominalRadiusMm = fdiDigit >= 6 ? 4.15 : (fdiDigit >= 4 ? 3.25 : 2.8);

  const roiCache = buildFullFloat64RoiAroundPoint(targetMesh, hitPoint, nominalRadiusMm * 2.75);

  if (MARGIN_STATE.mode === 'auto' && roiCache?.submesh && roiCache?.curvatures) {
    const camDirFromTap = camera.position.clone().sub(hitPoint).normalize();
    const upHint = hitNormal.clone().multiplyScalar(0.55).addScaledVector(camDirFromTap, 0.45).normalize();

    const proposed = proposeMarginLoop(
      roiCache.submesh,
      roiCache.curvatures,
      hitPoint,
      upHint,
      nominalRadiusMm,
      MARGIN_STATE.desiredPointCount
    );

    MARGIN_STATE.controlPoints = proposed.controlPoints;
    MARGIN_STATE.controlNormals = proposed.controlNormals;
    MARGIN_STATE.activePointIdx = 0;
    MARGIN_STATE.isClosed = true;
    MARGIN_STATE.isLocked = false;

    rebuildMargin3DObjects(true);
    updateDpadHeaderUI();
    dpadPanelEl?.classList.add('visible');

    runFibonacciInsertionAxisAndDieExtraction(false);

    const val = MARGIN_STATE.marginValidation;
    const valBadge = val?.passed
      ? `✅ Valid (${val.perimeterMm.toFixed(1)}mm • Fit ${val.maxOffSurfaceUm.toFixed(0)}µm)`
      : `⚠️ Check: ${(val?.hardFailures || []).join(', ')}`;
    const confPct = Math.round((proposed.meanConfidence || 0.7) * 100);
    showHintBanner(
      `🤖 <b>κ₂ Crest Walk (${proposed.controlPoints.length} Pts, ${confPct}% conf)</b> • ${valBadge}`,
      true,
      4400
    );
  } else {
    const magnet = snap3DPointToCachedRoi(hitPoint, hitNormal, true);
    MARGIN_STATE.controlPoints = [magnet.point];
    MARGIN_STATE.controlNormals = [magnet.normal];
    MARGIN_STATE.activePointIdx = 0;
    MARGIN_STATE.isClosed = false;
    MARGIN_STATE.isLocked = false;

    rebuildMargin3DObjects(true);
    updateDpadHeaderUI();
    dpadPanelEl?.classList.add('visible');
    showHintBanner(
      `✅ <b>Pt 1 placed${magnet.snappedToRidge ? ' (κ₂ Ridge Snapped)' : ' (BVH Surface Snapped)'}!</b> Tap next points around tooth.`,
      true
    );
  }

  syncTopDrawnMarginsBar();
  syncAimUI();
}

function confirmCenterCrosshairPoint() {
  const crownAim = getCrownAimStatusFn();
  if (crownAim.active) { onCrownAimConfirmFn(); return; }

  const targetMesh = MARGIN_STATE.targetMesh || getActiveScanMeshFn();
  if (!targetMesh) {
    showHintBanner('⚠️ Please load a 3D dental scan first!', true, 2200);
    return;
  }

  pointerNDC.set(0, 0);
  raycaster.setFromCamera(pointerNDC, camera);
  const hits = raycaster.intersectObject(targetMesh, false);
  if (hits.length === 0) {
    showHintBanner('⚠️ Crosshair (+) is not over the scan!', true, 2200);
    return;
  }

  if (MARGIN_STATE.awaitingSeedTap || MARGIN_STATE.controlPoints.length === 0) {
    handleFirstToothPointHit(targetMesh, hits[0]);
  } else if (MARGIN_STATE.mode === 'manual' && !MARGIN_STATE.isClosed && !MARGIN_STATE.isLocked) {
    if (isPointNearFirstPoint(hits[0].point)) { closeManualMarginLoop(); return; }
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
    const wn = hits[0].face ? hits[0].face.normal.clone().applyMatrix3(normalMatrix).normalize() : new THREE.Vector3(0, 1, 0);
    const snapped = snap3DPointToCachedRoi(hits[0].point, wn, true);
    MARGIN_STATE.controlPoints.push(snapped.point.clone());
    MARGIN_STATE.controlNormals.push(snapped.normal.clone());
    MARGIN_STATE.activePointIdx = MARGIN_STATE.controlPoints.length - 1;
    MARGIN_STATE.awaitingNextManualTap = false;
    rebuildMargin3DObjects(true);
    updateDpadHeaderUI();
    syncTopDrawnMarginsBar();
    syncAimUI();
  } else if (!MARGIN_STATE.isLocked) {
    const idx = MARGIN_STATE.activePointIdx;
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
    const wn = hits[0].face ? hits[0].face.normal.clone().applyMatrix3(normalMatrix).normalize() : new THREE.Vector3(0, 1, 0);
    const snapped = snap3DPointToCachedRoi(hits[0].point, wn, true);
    MARGIN_STATE.controlPoints[idx].copy(snapped.point);
    MARGIN_STATE.controlNormals[idx].copy(snapped.normal);
    rebuildMargin3DObjects(true);
    syncTopDrawnMarginsBar();
    onMarginUpdatedLiveCallback();
  }
}

export function addControlPointAfterActive() {
  if (MARGIN_STATE.isLocked) return;
  const targetMesh = MARGIN_STATE.targetMesh || getActiveScanMeshFn();
  if (!targetMesh) return;
  if (MARGIN_STATE.controlPoints.length === 0) { confirmCenterCrosshairPoint(); return; }

  const mm = MARGIN_STATE.mmScale || 1.0;

  if (!MARGIN_STATE.isClosed) {
    const lastIdx = MARGIN_STATE.controlPoints.length - 1;
    const lastPt = MARGIN_STATE.controlPoints[lastIdx];
    const lastNorm = MARGIN_STATE.controlNormals[lastIdx] || new THREE.Vector3(0, 1, 0);

    if (MARGIN_STATE.mobileAimEnabled) {
      pointerNDC.set(0, 0);
      raycaster.setFromCamera(pointerNDC, camera);
      const aimHits = raycaster.intersectObject(targetMesh, false);
      if (aimHits.length > 0 && aimHits[0].point.distanceTo(lastPt) > 0.35 * mm) {
        if (isPointNearFirstPoint(aimHits[0].point)) { closeManualMarginLoop(); return; }
        const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
        const wn = aimHits[0].face ? aimHits[0].face.normal.clone().applyMatrix3(normalMatrix).normalize() : lastNorm.clone();
        const snapped = snap3DPointToCachedRoi(aimHits[0].point, wn, true);
        MARGIN_STATE.controlPoints.push(snapped.point.clone());
        MARGIN_STATE.controlNormals.push(snapped.normal.clone());
        MARGIN_STATE.activePointIdx = MARGIN_STATE.controlPoints.length - 1;
        MARGIN_STATE.awaitingNextManualTap = false;
        rebuildMargin3DObjects(true);
        updateDpadHeaderUI();
        syncTopDrawnMarginsBar();
        syncAimUI();
        return;
      }
    }

    let stepDir = new THREE.Vector3();
    if (MARGIN_STATE.controlPoints.length >= 2) {
      stepDir.subVectors(lastPt, MARGIN_STATE.controlPoints[lastIdx - 1]).normalize();
    } else {
      stepDir.set(1, 0, 0).applyQuaternion(camera.quaternion).normalize();
    }

    const snapped = snap3DPointToCachedRoi(lastPt.clone().addScaledVector(stepDir, 1.15 * mm), lastNorm, true);
    MARGIN_STATE.controlPoints.push(snapped.point);
    MARGIN_STATE.controlNormals.push(snapped.normal);
    MARGIN_STATE.activePointIdx = MARGIN_STATE.controlPoints.length - 1;
    MARGIN_STATE.awaitingNextManualTap = true;

    rebuildMargin3DObjects(true);
    updateDpadHeaderUI();
    syncTopDrawnMarginsBar();
    syncAimUI();
  } else {
    const N = MARGIN_STATE.controlPoints.length;
    const idx = MARGIN_STATE.activePointIdx;
    const nextIdx = (idx + 1) % N;
    const midPt = MARGIN_STATE.controlPoints[idx].clone().lerp(MARGIN_STATE.controlPoints[nextIdx], 0.5);
    const avgNorm = MARGIN_STATE.controlNormals[idx].clone().add(MARGIN_STATE.controlNormals[nextIdx]).normalize();
    const snapped = snap3DPointToCachedRoi(midPt, avgNorm, true);

    MARGIN_STATE.controlPoints.splice(idx + 1, 0, snapped.point);
    MARGIN_STATE.controlNormals.splice(idx + 1, 0, snapped.normal);

    setActiveControlPoint(idx + 1);
    rebuildMargin3DObjects(true);
    syncTopDrawnMarginsBar();
    onMarginUpdatedLiveCallback();
  }
}

export function closeManualMarginLoop() {
  if (MARGIN_STATE.controlPoints.length < 3) {
    showHintBanner('⚠️ Add at least 3 points before closing!', true, 2200);
    return;
  }

  MARGIN_STATE.isClosed = true;
  MARGIN_STATE.awaitingNextManualTap = false;
  rebuildMargin3DObjects(true);
  updateDpadHeaderUI();

  runFibonacciInsertionAxisAndDieExtraction(false);
  syncTopDrawnMarginsBar();
  syncAimUI();
  onMarginUpdatedLiveCallback();

  const val = MARGIN_STATE.marginValidation;
  const valStr = val?.passed
    ? `✅ Geodesic Valid (${val.perimeterMm.toFixed(1)}mm • ${val.maxOffSurfaceUm.toFixed(0)}µm)`
    : `🔴 Validation Failed: ${(val?.hardFailures || []).join(', ')}`;
  showHintBanner(
    `🔗 <b>Margin Closed</b> • ${valStr} • Undercut: ${MARGIN_STATE.undercutAreaMm2.toFixed(2)} mm²`,
    true,
    4000
  );
}

export function deleteActiveControlPoint() {
  if (MARGIN_STATE.isLocked) return;
  const N = MARGIN_STATE.controlPoints.length;
  if (N === 0) return;
  if (MARGIN_STATE.isClosed && N <= 3) MARGIN_STATE.isClosed = false;
  if (N === 1) { deleteMarginByFdi(MARGIN_STATE.selectedFdi); return; }

  const idx = MARGIN_STATE.activePointIdx;
  MARGIN_STATE.controlPoints.splice(idx, 1);
  MARGIN_STATE.controlNormals.splice(idx, 1);

  setActiveControlPoint(idx >= MARGIN_STATE.controlPoints.length ? MARGIN_STATE.controlPoints.length - 1 : idx);
  rebuildMargin3DObjects(true);
  syncTopDrawnMarginsBar();
  onMarginUpdatedLiveCallback();
}

export function setMarginPointCount(newCount) {
  const clampedCount = Math.max(4, Math.min(24, Number(newCount) || 8));
  MARGIN_STATE.desiredPointCount = clampedCount;

  document.querySelectorAll('.pt-preset-btn').forEach(btn => {
    btn.classList.toggle('active', Number(btn.getAttribute('data-ptcount')) === clampedCount);
  });

  if (MARGIN_STATE.isClosed && MARGIN_STATE.controlPoints.length >= 3 && !MARGIN_STATE.isLocked) {
    const srcPts = MARGIN_STATE.denseMarginPolyline.length >= clampedCount
      ? MARGIN_STATE.denseMarginPolyline
      : MARGIN_STATE.controlPoints;
    const curve = new THREE.CatmullRomCurve3(srcPts, true, 'centripetal', 0.5);
    const newPts = [], newNorms = [];
    for (let k = 0; k < clampedCount; k++) {
      const snapped = snap3DPointToCachedRoi(curve.getPointAt(k / clampedCount), MARGIN_STATE.controlNormals[0] || new THREE.Vector3(0, 1, 0), true);
      newPts.push(snapped.point);
      newNorms.push(snapped.normal);
    }
    MARGIN_STATE.controlPoints = newPts;
    MARGIN_STATE.controlNormals = newNorms;
    MARGIN_STATE.activePointIdx = 0;
    rebuildMargin3DObjects(true);
    updateDpadHeaderUI();
    syncTopDrawnMarginsBar();
    onMarginUpdatedLiveCallback();
  }
}

/**
 * Rebuilds the 3D margin visualization using the true curvature-weighted geodesic
 * surface polyline (`traceGeodesicMarginPolyline`) + live validation color coding.
 */
export function rebuildMargin3DObjects(runGeodesicAndValidate = true) {
  while (marginGroup.children.length > 0) {
    const child = marginGroup.children[0];
    marginGroup.remove(child);
    if (child.geometry && child.geometry !== handleGeo) child.geometry.dispose();
  }
  MARGIN_STATE.handleMeshes = [];
  MARGIN_STATE.splineMesh = null;

  const mm = MARGIN_STATE.mmScale || 1.0;

  // Render other saved teeth margins
  MARGIN_STATE.savedMargins.forEach((entry, fdi) => {
    if (fdi === MARGIN_STATE.selectedFdi) return;
    const ptsToDraw = entry.denseMarginPolyline?.length >= 3 ? entry.denseMarginPolyline : entry.controlPoints;
    if (ptsToDraw.length >= 2) {
      const elevated = ptsToDraw.map((p, i) => {
        const n = (entry.controlNormals?.[i % (entry.controlNormals.length || 1)] || new THREE.Vector3(0, 1, 0)).clone().normalize();
        return p.clone().addScaledVector(n, 0.11 * mm);
      });
      const curve = new THREE.CatmullRomCurve3(elevated, entry.isClosed, 'centripetal', 0.5);
      const tubeGeo = new THREE.TubeGeometry(curve, Math.max(elevated.length * 2, 36), 0.095 * mm, 8, entry.isClosed);
      marginGroup.add(new THREE.Mesh(tubeGeo, matTubeLocked));
    }
  });

  const pts = MARGIN_STATE.controlPoints;
  const norms = MARGIN_STATE.controlNormals;
  if (pts.length === 0) { requestRender(); return; }

  pts.forEach((pt, idx) => {
    const isSelected = !MARGIN_STATE.isLocked && idx === MARGIN_STATE.activePointIdx;
    const isFirstTarget = !MARGIN_STATE.isClosed && idx === 0 && pts.length >= 3;
    const mat = MARGIN_STATE.isLocked
      ? matHandleLocked
      : (isFirstTarget ? matHandleFirst : (isSelected ? matHandleActive : matHandleNormal));

    const sphere = new THREE.Mesh(handleGeo, mat);
    const outVec = (norms[idx] || new THREE.Vector3(0, 1, 0)).clone().normalize();
    sphere.position.copy(pt).addScaledVector(outVec, 0.13 * mm);
    sphere.scale.setScalar((isFirstTarget ? 1.55 : (isSelected ? 1.42 : 1.0)) * mm);
    sphere.userData.pointIndex = idx;
    marginGroup.add(sphere);
    MARGIN_STATE.handleMeshes.push(sphere);
  });

  if (pts.length >= 2) {
    const roi = MARGIN_STATE.roiCache;
    let drawPts = pts;
    let drawNorms = norms;

    if (runGeodesicAndValidate && roi?.submesh) {
      const geoTrace = traceGeodesicMarginPolyline(roi.submesh, roi.curvatures, pts, MARGIN_STATE.isClosed);
      if (geoTrace.points.length >= 2) {
        MARGIN_STATE.denseMarginPolyline = geoTrace.points;
        drawPts = geoTrace.points;
        drawNorms = geoTrace.normals;
      } else {
        MARGIN_STATE.denseMarginPolyline = pts.map(p => p.clone());
      }

      if (MARGIN_STATE.isClosed) {
        MARGIN_STATE.marginValidation = validateMarginLine(MARGIN_STATE.denseMarginPolyline, true, roi.bvh, mm);
      } else {
        MARGIN_STATE.marginValidation = null;
      }
    }

    const elevated = drawPts.map((p, i) => {
      const n = (drawNorms[i] || norms[0] || new THREE.Vector3(0, 1, 0)).clone().normalize();
      return p.clone().addScaledVector(n, 0.11 * mm);
    });

    const curve = new THREE.CatmullRomCurve3(elevated, MARGIN_STATE.isClosed, 'centripetal', 0.5);
    const tubeSegs = Math.min(240, Math.max(elevated.length * 2, 48));
    const tubeGeo = new THREE.TubeGeometry(curve, tubeSegs, 0.105 * mm, 8, MARGIN_STATE.isClosed);

    let tubeMat = matTubeEditing;
    if (MARGIN_STATE.isLocked) tubeMat = matTubeLocked;
    else if (MARGIN_STATE.marginValidation?.classification === 'fail') tubeMat = matTubeFail;
    else if (MARGIN_STATE.marginValidation?.classification === 'warn') tubeMat = matTubeWarn;

    const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
    marginGroup.add(tubeMesh);
    MARGIN_STATE.splineMesh = tubeMesh;
  }

  requestRender();
}

function setActiveControlPoint(index) {
  const count = MARGIN_STATE.controlPoints.length;
  if (count === 0) return;
  MARGIN_STATE.activePointIdx = ((index % count) + count) % count;
  const mm = MARGIN_STATE.mmScale || 1.0;

  MARGIN_STATE.handleMeshes.forEach((m, idx) => {
    const isSelected = !MARGIN_STATE.isLocked && idx === MARGIN_STATE.activePointIdx;
    const isFirstTarget = !MARGIN_STATE.isClosed && idx === 0 && count >= 3;
    m.material = MARGIN_STATE.isLocked
      ? matHandleLocked
      : (isFirstTarget ? matHandleFirst : (isSelected ? matHandleActive : matHandleNormal));
    m.scale.setScalar((isFirstTarget ? 1.55 : (isSelected ? 1.42 : 1.0)) * mm);
  });

  updateDpadHeaderUI();
  syncAimUI();
  requestRender();
}

function nudgeActivePoint(dxScreen, dyScreen) {
  if (MARGIN_STATE.isLocked || MARGIN_STATE.controlPoints.length === 0) return;

  const idx = MARGIN_STATE.activePointIdx;
  const currentPt = MARGIN_STATE.controlPoints[idx];
  const currentNorm = MARGIN_STATE.controlNormals[idx] || new THREE.Vector3(0, 1, 0);
  const stepMm = NUDGE_STEPS[MARGIN_STATE.stepTierIdx].mm * (MARGIN_STATE.mmScale || 1.0);

  const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).normalize();
  const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).normalize();
  const candidatePt = currentPt.clone().addScaledVector(camRight, dxScreen * stepMm).addScaledVector(camUp, dyScreen * stepMm);

  const snapped = snap3DPointToCachedRoi(candidatePt, currentNorm, false);
  MARGIN_STATE.controlPoints[idx].copy(snapped.point);
  MARGIN_STATE.controlNormals[idx].copy(snapped.normal);

  const N = MARGIN_STATE.controlPoints.length;
  if (!MARGIN_STATE.isClosed && N >= 3 && idx === N - 1 && isPointNearFirstPoint(snapped.point)) {
    if (N >= 4) {
      MARGIN_STATE.controlPoints.pop();
      MARGIN_STATE.controlNormals.pop();
      MARGIN_STATE.activePointIdx = 0;
    }
    closeManualMarginLoop();
    return;
  }

  rebuildMargin3DObjects(true);
  syncTopDrawnMarginsBar();
  onMarginUpdatedLiveCallback();
}

function updateDpadHeaderUI() {
  if (!dpadTitleEl) return;
  const fdiLabel = MARGIN_STATE.selectedFdi ? `#${MARGIN_STATE.selectedFdi}` : 'Tooth';
  const totalPts = MARGIN_STATE.controlPoints.length;
  const valMark = MARGIN_STATE.marginValidation
    ? (MARGIN_STATE.marginValidation.classification === 'pass' ? ' ✅' : (MARGIN_STATE.marginValidation.classification === 'warn' ? ' ⚠️' : ' 🔴'))
    : '';
  dpadTitleEl.textContent = `🦷 ${fdiLabel} • Pt ${MARGIN_STATE.activePointIdx + 1}/${totalPts}${valMark}`;

  if (btnCloseLoop) {
    btnCloseLoop.classList.toggle('visible', totalPts >= 3 && !MARGIN_STATE.isLocked);
    btnCloseLoop.textContent = MARGIN_STATE.isClosed ? '🔓 Open' : '🔗 Close';
  }
  if (btnLockMargin) {
    btnLockMargin.textContent = MARGIN_STATE.isLocked ? '🔓 Unlock' : '✅ Lock & Crown';
    btnLockMargin.classList.toggle('locked', MARGIN_STATE.isLocked);
  }
}

export function clearMarginLine() {
  MARGIN_STATE.awaitingSeedTap = false;
  MARGIN_STATE.awaitingNextManualTap = false;
  MARGIN_STATE.isClosed = false;
  MARGIN_STATE.isLocked = false;
  MARGIN_STATE.toothFrame = null;
  MARGIN_STATE.roiCache = null;
  MARGIN_STATE.denseMarginPolyline = [];
  MARGIN_STATE.marginValidation = null;
  MARGIN_STATE.insertionAxis = null;
  MARGIN_STATE.prepDie = null;
  MARGIN_STATE.undercutAreaMm2 = 0;
  MARGIN_STATE.undercutMaxDepthMm = 0;
  MARGIN_STATE.showUndercutOverlay = false;
  MARGIN_STATE.controlPoints = [];
  MARGIN_STATE.controlNormals = [];
  MARGIN_STATE.savedMargins.clear();
  clearAxisAndUndercutVisuals();
  btnToggleUndercut?.classList.remove('active');
  rebuildMargin3DObjects(false);
  syncTopDrawnMarginsBar();
  showHintBanner('', false);
  dpadPanelEl?.classList.remove('visible');
  fdiPanelEl?.classList.remove('visible');
  btnMarginTool?.classList.remove('active');
  syncAimUI();
}

function bindDpadAndAimControls() {
  btnMobileAim?.addEventListener('click', () => toggleMobileAimMode());
  btnConfirmAim?.addEventListener('click', confirmCenterCrosshairPoint);
  btnModeManual?.addEventListener('click', () => setMarginDrawingMode('manual'));
  btnModeAuto?.addEventListener('click', () => setMarginDrawingMode('auto'));

  document.querySelectorAll('.pt-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => setMarginPointCount(Number(btn.getAttribute('data-ptcount')) || 8));
  });

  document.getElementById('btn-add-pt')?.addEventListener('click', addControlPointAfterActive);
  document.getElementById('btn-del-pt')?.addEventListener('click', deleteActiveControlPoint);
  document.getElementById('btn-auto-axis')?.addEventListener('click', () => runFibonacciInsertionAxisAndDieExtraction(true));

  btnToggleUndercut?.addEventListener('click', () => {
    MARGIN_STATE.showUndercutOverlay = !MARGIN_STATE.showUndercutOverlay;
    btnToggleUndercut.classList.toggle('active', MARGIN_STATE.showUndercutOverlay);
    if (MARGIN_STATE.showUndercutOverlay) {
      runFibonacciInsertionAxisAndDieExtraction(true);
    } else {
      clearAxisAndUndercutVisuals();
      requestRender();
    }
  });

  btnCloseLoop?.addEventListener('click', () => {
    if (MARGIN_STATE.isClosed) {
      MARGIN_STATE.isClosed = false;
      rebuildMargin3DObjects(true);
      updateDpadHeaderUI();
    } else {
      closeManualMarginLoop();
    }
  });

  document.getElementById('btn-collapse-dpad')?.addEventListener('click', () => dpadPanelEl?.classList.toggle('minimized'));
  document.getElementById('btn-delete-whole-margin')?.addEventListener('click', () => {
    if (MARGIN_STATE.selectedFdi) deleteMarginByFdi(MARGIN_STATE.selectedFdi);
  });
  document.getElementById('btn-close-fdi')?.addEventListener('click', () => {
    fdiPanelEl?.classList.remove('visible');
    if (!dpadPanelEl?.classList.contains('visible')) btnMarginTool?.classList.remove('active');
  });

  document.getElementById('dpad-prev')?.addEventListener('click', () => setActiveControlPoint(MARGIN_STATE.activePointIdx - 1));
  document.getElementById('dpad-next')?.addEventListener('click', () => setActiveControlPoint(MARGIN_STATE.activePointIdx + 1));
  document.getElementById('dpad-up')?.addEventListener('click', () => nudgeActivePoint(0, 1));
  document.getElementById('dpad-down')?.addEventListener('click', () => nudgeActivePoint(0, -1));
  document.getElementById('dpad-left')?.addEventListener('click', () => nudgeActivePoint(-1, 0));
  document.getElementById('dpad-right')?.addEventListener('click', () => nudgeActivePoint(1, 0));

  btnStepToggle?.addEventListener('click', () => {
    MARGIN_STATE.stepTierIdx = (MARGIN_STATE.stepTierIdx + 1) % NUDGE_STEPS.length;
    btnStepToggle.textContent = NUDGE_STEPS[MARGIN_STATE.stepTierIdx].label;
  });

  document.getElementById('btn-repick-margin')?.addEventListener('click', () => {
    if (!MARGIN_STATE.selectedFdi) { toggleFdiSelectorPanel(true); return; }
    selectFdiToothForMargin(MARGIN_STATE.selectedFdi);
  });

  btnLockMargin?.addEventListener('click', () => {
    if (MARGIN_STATE.controlPoints.length < 3) {
      showHintBanner('⚠️ Place at least 3 margin points before locking!', true, 2200);
      return;
    }
    MARGIN_STATE.isClosed = true;
    rebuildMargin3DObjects(true);

    if (MARGIN_STATE.marginValidation && !MARGIN_STATE.marginValidation.passed) {
      showHintBanner(`🔴 <b>Fix Margin First:</b> ${MARGIN_STATE.marginValidation.hardFailures.join(', ')} (red loop)`, true, 3600);
      return;
    }

    MARGIN_STATE.isLocked = !MARGIN_STATE.isLocked;
    if (MARGIN_STATE.isLocked) {
      runFibonacciInsertionAxisAndDieExtraction(false);
      MARGIN_STATE.showUndercutOverlay = false;
      btnToggleUndercut?.classList.remove('active');
      clearAxisAndUndercutVisuals();
    }
    rebuildMargin3DObjects(false);
    updateDpadHeaderUI();
    syncTopDrawnMarginsBar();
    syncAimUI();

    if (MARGIN_STATE.isLocked) {
      dpadPanelEl?.classList.remove('visible');
      btnMarginTool?.classList.remove('active');
      onMarginLockedForCrownCallback();
    }
  });

  document.getElementById('btn-close-dpad')?.addEventListener('click', () => {
    dpadPanelEl?.classList.remove('visible');
    btnMarginTool?.classList.remove('active');
  });
}
