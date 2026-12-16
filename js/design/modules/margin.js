/* ==========================================================================
   Margin Controller — Float64 κ₂ Auto Ridge, Smooth BVH-Projected Spline,
   Sleek Thin Margin Line, Reliable Lock, Mobile Aim & D-Pad Micro-Editor
   ========================================================================== */

import * as THREE from 'three';
import {
  DESIGN_STATE,
  RESTORATION_META,
  showHintBanner
} from '../core/state.js';
import {
  camera,
  renderer,
  controls,
  marginRoot,
  axisAnalysisRoot,
  requestRender
} from '../core/camera.js';
import { getPrepMesh } from '../core/loader.js';
import {
  extractWeldedFloat64Mesh,
  Float64MeshBVH,
  computeMeyerDesbrunCurvatures
} from '../../scan/cad/math_mesh.js';
import {
  proposeMarginLoop,
  snapPointToSurfaceOrRidge,
  validateMarginLine,
  suggestInsertionAxis,
  runUndercutScanAndBlockout,
  extractCertifiedClosedPrepDie
} from '../../scan/cad/margin_engine.js';

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

// Sleek, crisp CAD handle & thin margin tube styling
const handleGeo = new THREE.SphereGeometry(0.15, 16, 16);
const matHandleNormal = new THREE.MeshBasicMaterial({ color: 0x00e676 });
const matHandleFirst = new THREE.MeshBasicMaterial({ color: 0x00e5ff });
const matHandleActive = new THREE.MeshBasicMaterial({ color: 0xffaa00 });
const matHandleLocked = new THREE.MeshBasicMaterial({ color: 0x00d2ff });

const matTubeEditing = new THREE.MeshBasicMaterial({ color: 0x00f57a });
const matTubeWarn = new THREE.MeshBasicMaterial({ color: 0xffb300 });
const matTubeFail = new THREE.MeshBasicMaterial({ color: 0xff2a4b });
const matTubeLocked = new THREE.MeshBasicMaterial({ color: 0x00d2ff });

const matUndercutOverlay = new THREE.MeshBasicMaterial({
  color: 0xff2a4b,
  transparent: true,
  opacity: 0.72,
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

const NUDGE_STEPS = [
  { label: '50\n0.5mm', mm: 0.50 },
  { label: '20\n0.2mm', mm: 0.20 },
  { label: '5\n0.05mm', mm: 0.05 }
];

export const MARGIN_STATE = {
  mode: 'manual',            // 'manual' | 'auto'
  selectedFdi: 16,
  desiredPointCount: 8,
  awaitingSeedTap: false,
  awaitingNextManualTap: false,
  mobileAimEnabled: false,
  isClosed: false,
  isLocked: false,
  targetMesh: null,
  mmScale: 1.0,
  roiCache: null,            // { count, pos, norm, submesh, bvh, curvatures }
  denseMarginPolyline: [],   // Smooth BVH-projected surface polyline (for Die & SDF)
  marginValidation: null,
  insertionAxis: null,
  undercutAreaMm2: 0,
  undercutMaxDepthMm: 0,
  prepDie: null,
  showUndercutOverlay: false,
  controlPoints: [],
  controlNormals: [],
  handleMeshes: [],
  splineMesh: null,
  activePointIdx: 0,
  stepTierIdx: 1,
  savedMargins: new Map()
};

let callbacks = {
  onMarginLocked: () => {},
  onMarginUpdated: () => {},
  getSculptAimStatus: () => ({ active: false, label: '' }),
  onSculptAimConfirm: () => false
};

const dpadPanelEl = document.getElementById('margin-dpad-panel');
const dpadTitleEl = document.getElementById('dpad-title');
const btnStepToggle = document.getElementById('dpad-step');
const btnLockMargin = document.getElementById('btn-lock-margin');
const btnCloseLoop = document.getElementById('btn-close-loop');
const btnMobileAim = document.getElementById('btn-mobile-aim');
const aimOverlayEl = document.getElementById('aim-crosshair-overlay');
const btnConfirmAim = document.getElementById('btn-confirm-aim');
const btnModeManual = document.getElementById('btn-mode-manual');
const btnModeAuto = document.getElementById('btn-mode-auto');
const autoPtCountBarEl = document.getElementById('auto-pt-count-bar');
const btnToggleUndercut = document.getElementById('btn-toggle-undercut');
const btnToggleUndercutDpad = document.getElementById('btn-toggle-undercut-dpad');

export function initMarginModule(cbs = {}) {
  callbacks = { ...callbacks, ...cbs };
  bindCanvasPointerInteractions();
  bindMarginAndDpadControls();
  syncUnitChipsAndLabels();
}

function computeMeshMmScale(mesh) {
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const size = mesh.geometry.boundingBox.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 60;
  if (maxDim >= 18 && maxDim <= 180) return 1.0;
  return maxDim / 65.0;
}

function clearAxisAndUndercutVisuals() {
  while (axisAnalysisRoot.children.length > 0) {
    const child = axisAnalysisRoot.children[0];
    axisAnalysisRoot.remove(child);
    if (child.geometry) child.geometry.dispose();
  }
}

/**
 * Generates a butter-smooth, non-stair-stepped margin curve directly hugged
 * onto the 3D scan surface via Float64MeshBVH projection + tangential smoothing.
 * Also returns a uniformly spaced polyline (~0.42 mm step) so geometric
 * self-intersection validation never false-triggers on micro-triangles.
 */
function buildSmoothSurfaceMarginCurve(controlPts, controlNorms, isClosed, roi, mm) {
  const curve = new THREE.CatmullRomCurve3(controlPts, isClosed, 'centripetal', 0.5);
  const approxLenWorld = Math.max(0.5 * mm, curve.getLength());
  const approxLenMm = approxLenWorld / (mm || 1.0);

  // High-res smooth curve for visual rendering
  const renderCount = Math.min(180, Math.max(40, controlPts.length * 10));
  const rawPts = isClosed ? curve.getSpacedPoints(renderCount).slice(0, renderCount) : curve.getSpacedPoints(renderCount);
  const bvh = roi?.bvh || null;

  let smoothPts = rawPts.map(p => p.clone());
  let smoothNorms = rawPts.map((_, i) => {
    const nIdx = Math.min(controlNorms.length - 1, Math.floor((i / Math.max(1, rawPts.length)) * controlNorms.length));
    return (controlNorms[nIdx] || new THREE.Vector3(0, 1, 0)).clone().normalize();
  });

  if (bvh) {
    // 2 lightweight smooth + exact BVH surface projection passes
    for (let pass = 0; pass < 2; pass++) {
      for (let i = 0; i < smoothPts.length; i++) {
        const cp = bvh.closestPointOnMesh(smoothPts[i].x, smoothPts[i].y, smoothPts[i].z);
        if (cp) {
          smoothPts[i].copy(cp.point);
          smoothNorms[i].copy(cp.normal).normalize();
        }
      }
      if (pass === 0 && smoothPts.length >= 4) {
        const nextPts = smoothPts.map(p => p.clone());
        for (let i = 0; i < smoothPts.length; i++) {
          if (!isClosed && (i === 0 || i === smoothPts.length - 1)) continue;
          const prev = smoothPts[(i - 1 + smoothPts.length) % smoothPts.length];
          const next = smoothPts[(i + 1) % smoothPts.length];
          nextPts[i].set(
            smoothPts[i].x * 0.55 + (prev.x + next.x) * 0.225,
            smoothPts[i].y * 0.55 + (prev.y + next.y) * 0.225,
            smoothPts[i].z * 0.55 + (prev.z + next.z) * 0.225
          );
        }
        smoothPts = nextPts;
      }
    }
  }

  // Uniform ~0.42mm resampled surface polyline for clean validation & Prep Die extraction
  const smoothCurve = new THREE.CatmullRomCurve3(smoothPts, isClosed, 'centripetal', 0.5);
  const valCount = Math.max(12, Math.min(64, Math.round(approxLenMm / 0.42)));
  const valPts = isClosed
    ? smoothCurve.getSpacedPoints(valCount).slice(0, valCount)
    : smoothCurve.getSpacedPoints(valCount);

  if (bvh) {
    for (let i = 0; i < valPts.length; i++) {
      const cp = bvh.closestPointOnMesh(valPts[i].x, valPts[i].y, valPts[i].z);
      if (cp) valPts[i].copy(cp.point);
    }
  }

  return {
    renderPoints: smoothPts,
    renderNormals: smoothNorms,
    validationPoints: valPts
  };
}

export function saveCurrentMarginEntry() {
  if (!MARGIN_STATE.selectedFdi || MARGIN_STATE.controlPoints.length === 0) return;
  MARGIN_STATE.savedMargins.set(MARGIN_STATE.selectedFdi, {
    fdi: MARGIN_STATE.selectedFdi,
    controlPoints: MARGIN_STATE.controlPoints.map(p => p.clone()),
    controlNormals: MARGIN_STATE.controlNormals.map(n => n.clone()),
    denseMarginPolyline: MARGIN_STATE.denseMarginPolyline.map(p => p.clone()),
    marginValidation: MARGIN_STATE.marginValidation,
    isClosed: MARGIN_STATE.isClosed,
    isLocked: MARGIN_STATE.isLocked,
    roiCache: MARGIN_STATE.roiCache,
    insertionAxis: MARGIN_STATE.insertionAxis ? MARGIN_STATE.insertionAxis.clone() : null,
    undercutAreaMm2: MARGIN_STATE.undercutAreaMm2 || 0,
    undercutMaxDepthMm: MARGIN_STATE.undercutMaxDepthMm || 0,
    prepDie: MARGIN_STATE.prepDie || null
  });
}

function announceSeedPrompt(fdi) {
  if (MARGIN_STATE.mode === 'manual') {
    showHintBanner(`✏️ <b>Tooth #${fdi} (Manual)</b> — Tap finish line for <b>Pt 1</b>, place points around tooth, then tap cyan <b>Pt 1</b> to close.`, true, 4200);
  } else {
    showHintBanner(`🤖 <b>Tooth #${fdi} (Auto κ₂ Ridge)</b> — Tap <b>1 seed point</b> on the tooth finish line to auto-trace ${MARGIN_STATE.desiredPointCount} anchors.`, true, 4200);
  }
}

export function armMarginIfEmpty() {
  const prep = getPrepMesh();
  if (!prep) return;
  const fdi = DESIGN_STATE.activeFdi || Object.keys(DESIGN_STATE.orderTeeth).map(Number)[0] || 16;
  MARGIN_STATE.selectedFdi = fdi;
  const saved = MARGIN_STATE.savedMargins.get(fdi);
  if ((!saved || saved.controlPoints.length === 0) && MARGIN_STATE.controlPoints.length === 0) {
    MARGIN_STATE.awaitingSeedTap = true;
    MARGIN_STATE.isClosed = false;
    MARGIN_STATE.isLocked = false;
    syncUnitChipsAndLabels();
    syncAimUI();
    announceSeedPrompt(fdi);
  }
}

export function selectUnitForMargin(fdi, autoStartPick = false) {
  const numFdi = Number(fdi) || 16;
  saveCurrentMarginEntry();

  DESIGN_STATE.activeFdi = numFdi;
  MARGIN_STATE.selectedFdi = numFdi;
  clearAxisAndUndercutVisuals();
  MARGIN_STATE.showUndercutOverlay = false;
  btnToggleUndercut?.classList.remove('active');
  btnToggleUndercutDpad?.classList.remove('active');

  const entry = MARGIN_STATE.savedMargins.get(numFdi);
  if (entry && entry.controlPoints.length > 0 && !autoStartPick) {
    MARGIN_STATE.controlPoints = entry.controlPoints.map(p => p.clone());
    MARGIN_STATE.controlNormals = entry.controlNormals.map(n => n.clone());
    MARGIN_STATE.denseMarginPolyline = (entry.denseMarginPolyline || []).map(p => p.clone());
    MARGIN_STATE.marginValidation = entry.marginValidation || null;
    MARGIN_STATE.isClosed = entry.isClosed;
    MARGIN_STATE.isLocked = entry.isLocked;
    MARGIN_STATE.roiCache = entry.roiCache;
    MARGIN_STATE.insertionAxis = entry.insertionAxis ? entry.insertionAxis.clone() : null;
    MARGIN_STATE.undercutAreaMm2 = entry.undercutAreaMm2 || 0;
    MARGIN_STATE.undercutMaxDepthMm = entry.undercutMaxDepthMm || 0;
    MARGIN_STATE.prepDie = entry.prepDie || null;
    MARGIN_STATE.awaitingSeedTap = false;
    MARGIN_STATE.awaitingNextManualTap = false;
    MARGIN_STATE.activePointIdx = Math.max(0, MARGIN_STATE.controlPoints.length - 1);
    rebuildMargin3DObjects(false);
    if (!MARGIN_STATE.isLocked) dpadPanelEl?.classList.add('visible');
  } else {
    MARGIN_STATE.controlPoints = [];
    MARGIN_STATE.controlNormals = [];
    MARGIN_STATE.denseMarginPolyline = [];
    MARGIN_STATE.marginValidation = null;
    MARGIN_STATE.isClosed = false;
    MARGIN_STATE.isLocked = false;
    MARGIN_STATE.insertionAxis = null;
    MARGIN_STATE.prepDie = null;
    MARGIN_STATE.activePointIdx = 0;
    MARGIN_STATE.awaitingSeedTap = Boolean(getPrepMesh());
    MARGIN_STATE.awaitingNextManualTap = false;
    dpadPanelEl?.classList.remove('visible');
    rebuildMargin3DObjects(false);
  }

  updateDpadHeaderUI();
  syncUnitChipsAndLabels();
  syncAimUI();

  if (MARGIN_STATE.awaitingSeedTap) {
    announceSeedPrompt(numFdi);
  }
}

export function startMarginPickForActiveUnit() {
  const mesh = getPrepMesh();
  if (!mesh) {
    showHintBanner('⚠️ Please load a 3D Prep Scan or Demo first!', true, 2400);
    return;
  }
  const fdi = DESIGN_STATE.activeFdi || Object.keys(DESIGN_STATE.orderTeeth).map(Number)[0] || 16;
  MARGIN_STATE.savedMargins.delete(fdi);
  selectUnitForMargin(fdi, true);
}

export function syncUnitChipsAndLabels() {
  const fdis = Object.keys(DESIGN_STATE.orderTeeth).map(Number);
  if (fdis.length === 0) {
    DESIGN_STATE.orderTeeth[16] = 'crown';
    fdis.push(16);
  }
  if (!DESIGN_STATE.orderTeeth[DESIGN_STATE.activeFdi]) {
    DESIGN_STATE.activeFdi = fdis[0];
  }
  MARGIN_STATE.selectedFdi = DESIGN_STATE.activeFdi;

  const container = document.getElementById('unit-chips-container');
  if (container) {
    container.innerHTML = '';
    fdis.forEach(fdi => {
      const rtype = DESIGN_STATE.orderTeeth[fdi] || 'crown';
      const meta = RESTORATION_META[rtype] || RESTORATION_META.crown;
      const saved = MARGIN_STATE.savedMargins.get(fdi);
      let badge = '';
      if (saved?.isLocked) badge = ' 👑';
      else if (saved?.isClosed) badge = saved.marginValidation?.passed === false ? ' ⚠️' : ' ✅';
      else if (saved?.controlPoints?.length) badge = ` (${saved.controlPoints.length})`;

      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = `unit-chip ${fdi === DESIGN_STATE.activeFdi ? 'active' : ''}`;
      chip.innerHTML = `<span class="dot" style="background:${meta.color}"></span>#${fdi} ${meta.short}${badge}`;
      chip.addEventListener('click', () => selectUnitForMargin(fdi, false));
      container.appendChild(chip);
    });
  }

  const activeFdi = DESIGN_STATE.activeFdi;
  const activeMeta = RESTORATION_META[DESIGN_STATE.orderTeeth[activeFdi] || 'crown'] || RESTORATION_META.crown;
  const labelEl = document.getElementById('margin-unit-label');
  if (labelEl) labelEl.textContent = `#${activeFdi} ${activeMeta.short}`;

  const valEl = document.getElementById('margin-val-badge');
  if (valEl) {
    const cnt = MARGIN_STATE.controlPoints.length;
    if (cnt === 0) {
      valEl.textContent = MARGIN_STATE.mode === 'auto'
        ? 'Tap 1 seed point on tooth'
        : 'Tap finish line for Pt 1';
    } else if (MARGIN_STATE.isLocked) {
      valEl.textContent = `🔒 Locked (${cnt} Pts)`;
    } else if (MARGIN_STATE.isClosed && MARGIN_STATE.marginValidation) {
      const v = MARGIN_STATE.marginValidation;
      valEl.textContent = v.passed
        ? `✅ ${cnt} Pts • ${v.perimeterMm.toFixed(1)}mm`
        : `⚠️ ${v.hardFailures.join(', ')}`;
    } else {
      valEl.textContent = `${cnt} Pts (${MARGIN_STATE.isClosed ? 'Closed' : 'Tap Pt 1 to Close'})`;
    }
  }
}

export function syncAimUI() {
  btnMobileAim?.classList.toggle('active', MARGIN_STATE.mobileAimEnabled);
  aimOverlayEl?.classList.toggle('visible', MARGIN_STATE.mobileAimEnabled && DESIGN_STATE.currentScreen === 'cad');

  const sculptAim = callbacks.getSculptAimStatus();
  const showConfirm = DESIGN_STATE.currentScreen === 'cad' && MARGIN_STATE.mobileAimEnabled && (
    sculptAim.active ||
    MARGIN_STATE.awaitingSeedTap ||
    (MARGIN_STATE.controlPoints.length > 0 && !MARGIN_STATE.isLocked)
  );
  btnConfirmAim?.classList.toggle('visible', showConfirm);

  if (btnConfirmAim) {
    if (sculptAim.active) {
      btnConfirmAim.textContent = sculptAim.label;
    } else if (MARGIN_STATE.awaitingSeedTap || MARGIN_STATE.controlPoints.length === 0) {
      btnConfirmAim.textContent = MARGIN_STATE.mode === 'auto' ? '🎯 Auto κ₂ Seed Here' : '🎯 Place Point 1';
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

  const sculptAim = callbacks.getSculptAimStatus();
  if (MARGIN_STATE.mobileAimEnabled && !sculptAim.active && MARGIN_STATE.controlPoints.length === 0) {
    MARGIN_STATE.awaitingSeedTap = true;
    showHintBanner(`📱 <b>Aim Active (#${MARGIN_STATE.selectedFdi})</b> — Align (+) on finish line & tap <b>🎯</b>`, true);
  }
  syncAimUI();
}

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
  const axisResult = suggestInsertionAxis(roi.submesh, roi.bvh, polyline, camUpHint, DESIGN_STATE.params.draftAngleDeg || 2.0);

  MARGIN_STATE.insertionAxis = axisResult.axis.clone();
  const ucResult = runUndercutScanAndBlockout(roi.submesh, roi.bvh, polyline, axisResult.axis, DESIGN_STATE.params.draftAngleDeg || 2.0);
  MARGIN_STATE.undercutAreaMm2 = ucResult.undercutAreaMm2;
  MARGIN_STATE.undercutMaxDepthMm = ucResult.maxDepthMm;

  const closedDie = extractCertifiedClosedPrepDie(roi.submesh, polyline, axisResult.axis);
  if (closedDie) MARGIN_STATE.prepDie = closedDie;

  if (showVisuals) {
    MARGIN_STATE.showUndercutOverlay = true;
    btnToggleUndercut?.classList.add('active');
    btnToggleUndercutDpad?.classList.add('active');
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

  saveCurrentMarginEntry();
  syncUnitChipsAndLabels();
  callbacks.onMarginUpdated();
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
  axisAnalysisRoot.add(arrow);

  if (ucResult && ucResult.undercutPositions.length >= 9) {
    const uGeo = new THREE.BufferGeometry();
    uGeo.setAttribute('position', new THREE.BufferAttribute(ucResult.undercutPositions, 3));
    uGeo.computeVertexNormals();
    axisAnalysisRoot.add(new THREE.Mesh(uGeo, matUndercutOverlay));
  }

  if (ucResult && ucResult.blockoutPositions.length >= 9) {
    const bGeo = new THREE.BufferGeometry();
    bGeo.setAttribute('position', new THREE.BufferAttribute(ucResult.blockoutPositions, 3));
    bGeo.computeVertexNormals();
    axisAnalysisRoot.add(new THREE.Mesh(bGeo, matBlockoutWax));
  }

  requestRender();
}

function buildFullFloat64RoiAroundPoint(mesh, hitPoint, radiusMm = 11.5) {
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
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

  MARGIN_STATE.roiCache = { count: o, pos: pos32, norm: norm32, submesh, bvh, curvatures };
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
  return snapPointToSurfaceOrRidge(roi.submesh, roi.bvh, roi.curvatures, candidatePt, useRidgeMagnet, 0.36);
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

function handleFirstToothPointHit(targetMesh, hitInfo) {
  MARGIN_STATE.awaitingSeedTap = false;
  MARGIN_STATE.targetMesh = targetMesh;
  MARGIN_STATE.mmScale = computeMeshMmScale(targetMesh);
  DESIGN_STATE.mmScale = MARGIN_STATE.mmScale;

  const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
  const hitPoint = hitInfo.point.clone();
  const hitNormal = hitInfo.face
    ? hitInfo.face.normal.clone().applyMatrix3(normalMatrix).normalize()
    : new THREE.Vector3(0, 1, 0);

  const fdiDigit = (MARGIN_STATE.selectedFdi || 16) % 10;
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
      : `⚠️ Check loop`;
    const confPct = Math.round((proposed.meanConfidence || 0.7) * 100);
    showHintBanner(`🤖 <b>κ₂ Crest Walk (${proposed.controlPoints.length} Pts, ${confPct}% conf)</b> • ${valBadge}`, true, 4200);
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
      `✅ <b>Pt 1 placed${magnet.snappedToRidge ? ' (κ₂ Snapped)' : ''}!</b> Tap next points around tooth, then tap cyan <b>Pt 1</b> to close.`,
      true,
      3800
    );
  }

  saveCurrentMarginEntry();
  syncUnitChipsAndLabels();
  syncAimUI();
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
  saveCurrentMarginEntry();
  syncUnitChipsAndLabels();
  syncAimUI();
  callbacks.onMarginUpdated();

  const val = MARGIN_STATE.marginValidation;
  const valStr = val?.passed
    ? `✅ Smooth & Valid (${val.perimeterMm.toFixed(1)}mm • ${val.maxOffSurfaceUm.toFixed(0)}µm)`
    : `⚠️ Check loop (${(val?.hardFailures || []).join(', ')})`;
  showHintBanner(`🔗 <b>Margin Closed</b> • ${valStr} • Tap <b>✅ Lock & Build</b>`, true, 3800);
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
    MARGIN_STATE.awaitingSeedTap = Boolean(getPrepMesh());
    MARGIN_STATE.awaitingNextManualTap = false;
    clearAxisAndUndercutVisuals();
    rebuildMargin3DObjects(false);
    dpadPanelEl?.classList.remove('visible');
  }
  syncUnitChipsAndLabels();
  syncAimUI();
  callbacks.onMarginUpdated();
  showHintBanner(`🗑 Margin for <b>#${fdi}</b> cleared. Tap finish line to start again.`, true, 2400);
}

export function clearAllMargins() {
  MARGIN_STATE.savedMargins.clear();
  MARGIN_STATE.controlPoints = [];
  MARGIN_STATE.controlNormals = [];
  MARGIN_STATE.denseMarginPolyline = [];
  MARGIN_STATE.marginValidation = null;
  MARGIN_STATE.roiCache = null;
  MARGIN_STATE.insertionAxis = null;
  MARGIN_STATE.prepDie = null;
  MARGIN_STATE.isClosed = false;
  MARGIN_STATE.isLocked = false;
  MARGIN_STATE.awaitingSeedTap = false;
  MARGIN_STATE.awaitingNextManualTap = false;
  MARGIN_STATE.showUndercutOverlay = false;
  clearAxisAndUndercutVisuals();
  rebuildMargin3DObjects(false);
  dpadPanelEl?.classList.remove('visible');
  syncUnitChipsAndLabels();
  syncAimUI();
}

export function rebuildMargin3DObjects(runSurfaceSnapAndValidate = true) {
  while (marginRoot.children.length > 0) {
    const child = marginRoot.children[0];
    marginRoot.remove(child);
    if (child.geometry && child.geometry !== handleGeo) child.geometry.dispose();
  }
  MARGIN_STATE.handleMeshes = [];
  MARGIN_STATE.splineMesh = null;

  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;

  // Render other saved teeth margins (sleek thin cyan line)
  MARGIN_STATE.savedMargins.forEach((entry, fdi) => {
    if (fdi === MARGIN_STATE.selectedFdi) return;
    const ptsToDraw = entry.controlPoints?.length >= 2 ? entry.controlPoints : [];
    if (ptsToDraw.length >= 2) {
      const smooth = buildSmoothSurfaceMarginCurve(ptsToDraw, entry.controlNormals || [], entry.isClosed, entry.roiCache, mm);
      const elevated = smooth.renderPoints.map((p, i) =>
        p.clone().addScaledVector(smooth.renderNormals[i] || new THREE.Vector3(0, 1, 0), 0.045 * mm)
      );
      const curve = new THREE.CatmullRomCurve3(elevated, entry.isClosed, 'centripetal', 0.5);
      const tubeGeo = new THREE.TubeGeometry(curve, Math.min(200, Math.max(48, elevated.length)), 0.044 * mm, 8, entry.isClosed);
      marginRoot.add(new THREE.Mesh(tubeGeo, matTubeLocked));
    }
  });

  const pts = MARGIN_STATE.controlPoints;
  const norms = MARGIN_STATE.controlNormals;
  if (pts.length === 0) { requestRender(); return; }

  // Sleek control point handles
  pts.forEach((pt, idx) => {
    const isSelected = !MARGIN_STATE.isLocked && idx === MARGIN_STATE.activePointIdx;
    const isFirstTarget = !MARGIN_STATE.isClosed && idx === 0 && pts.length >= 3;
    const mat = MARGIN_STATE.isLocked
      ? matHandleLocked
      : (isFirstTarget ? matHandleFirst : (isSelected ? matHandleActive : matHandleNormal));

    const sphere = new THREE.Mesh(handleGeo, mat);
    const outVec = (norms[idx] || new THREE.Vector3(0, 1, 0)).clone().normalize();
    sphere.position.copy(pt).addScaledVector(outVec, 0.055 * mm);
    sphere.scale.setScalar((isFirstTarget ? 1.45 : (isSelected ? 1.32 : 0.95)) * mm);
    sphere.userData.pointIndex = idx;
    marginRoot.add(sphere);
    MARGIN_STATE.handleMeshes.push(sphere);
  });

  if (pts.length >= 2) {
    const roi = MARGIN_STATE.roiCache;
    let drawPts = pts;
    let drawNorms = norms;

    if (runSurfaceSnapAndValidate) {
      const smooth = buildSmoothSurfaceMarginCurve(pts, norms, MARGIN_STATE.isClosed, roi, mm);
      drawPts = smooth.renderPoints;
      drawNorms = smooth.renderNormals;
      MARGIN_STATE.denseMarginPolyline = smooth.validationPoints;

      if (MARGIN_STATE.isClosed && roi?.bvh) {
        MARGIN_STATE.marginValidation = validateMarginLine(smooth.validationPoints, true, roi.bvh, mm);
      } else {
        MARGIN_STATE.marginValidation = null;
      }
    }

    const elevated = drawPts.map((p, i) => {
      const n = (drawNorms[i] || norms[0] || new THREE.Vector3(0, 1, 0)).clone().normalize();
      return p.clone().addScaledVector(n, 0.045 * mm);
    });

    const curve = new THREE.CatmullRomCurve3(elevated, MARGIN_STATE.isClosed, 'centripetal', 0.5);
    const tubeSegs = Math.min(220, Math.max(64, pts.length * 14));
    const tubeGeo = new THREE.TubeGeometry(curve, tubeSegs, 0.048 * mm, 10, MARGIN_STATE.isClosed);

    let tubeMat = matTubeEditing;
    if (MARGIN_STATE.isLocked) tubeMat = matTubeLocked;
    else if (MARGIN_STATE.marginValidation?.hardFailures?.includes('self_intersection')) tubeMat = matTubeFail;
    else if (MARGIN_STATE.marginValidation?.classification === 'warn') tubeMat = matTubeWarn;

    const tubeMesh = new THREE.Mesh(tubeGeo, tubeMat);
    marginRoot.add(tubeMesh);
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
    m.scale.setScalar((isFirstTarget ? 1.45 : (isSelected ? 1.32 : 0.95)) * mm);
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
  saveCurrentMarginEntry();
  syncUnitChipsAndLabels();
  callbacks.onMarginUpdated();
}

function updateDpadHeaderUI() {
  if (!dpadTitleEl) return;
  const fdiLabel = MARGIN_STATE.selectedFdi ? `#${MARGIN_STATE.selectedFdi}` : 'Tooth';
  const totalPts = MARGIN_STATE.controlPoints.length;
  const valMark = MARGIN_STATE.marginValidation
    ? (MARGIN_STATE.marginValidation.passed ? ' ✅' : ' ⚠️')
    : '';
  dpadTitleEl.textContent = `🦷 ${fdiLabel} • Pt ${MARGIN_STATE.activePointIdx + 1}/${totalPts}${valMark}`;

  if (btnCloseLoop) {
    btnCloseLoop.classList.toggle('visible', totalPts >= 3 && !MARGIN_STATE.isLocked);
    btnCloseLoop.textContent = MARGIN_STATE.isClosed ? '🔓 Open' : '🔗 Close';
  }
  if (btnLockMargin) {
    btnLockMargin.textContent = MARGIN_STATE.isLocked ? '🔓 Unlock' : '✅ Lock & Build';
    btnLockMargin.classList.toggle('locked', MARGIN_STATE.isLocked);
  }
}

function confirmCenterCrosshairPoint() {
  const sculptAim = callbacks.getSculptAimStatus();
  if (sculptAim.active) { callbacks.onSculptAimConfirm(); return; }

  const targetMesh = MARGIN_STATE.targetMesh || getPrepMesh();
  if (!targetMesh) {
    showHintBanner('⚠️ Please load a 3D Prep Scan first!', true, 2200);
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
    saveCurrentMarginEntry();
    syncUnitChipsAndLabels();
    syncAimUI();
  } else if (!MARGIN_STATE.isLocked) {
    const idx = MARGIN_STATE.activePointIdx;
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
    const wn = hits[0].face ? hits[0].face.normal.clone().applyMatrix3(normalMatrix).normalize() : new THREE.Vector3(0, 1, 0);
    const snapped = snap3DPointToCachedRoi(hits[0].point, wn, true);
    MARGIN_STATE.controlPoints[idx].copy(snapped.point);
    MARGIN_STATE.controlNormals[idx].copy(snapped.normal);
    rebuildMargin3DObjects(true);
    saveCurrentMarginEntry();
    syncUnitChipsAndLabels();
    callbacks.onMarginUpdated();
  }
}

function addControlPointAfterActive() {
  if (MARGIN_STATE.isLocked) return;
  const targetMesh = MARGIN_STATE.targetMesh || getPrepMesh();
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
        saveCurrentMarginEntry();
        syncUnitChipsAndLabels();
        syncAimUI();
        return;
      }
    }

    const stepDir = MARGIN_STATE.controlPoints.length >= 2
      ? lastPt.clone().sub(MARGIN_STATE.controlPoints[lastIdx - 1]).normalize()
      : new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).normalize();

    const snapped = snap3DPointToCachedRoi(lastPt.clone().addScaledVector(stepDir, 1.15 * mm), lastNorm, true);
    MARGIN_STATE.controlPoints.push(snapped.point);
    MARGIN_STATE.controlNormals.push(snapped.normal);
    MARGIN_STATE.activePointIdx = MARGIN_STATE.controlPoints.length - 1;
    MARGIN_STATE.awaitingNextManualTap = true;

    rebuildMargin3DObjects(true);
    updateDpadHeaderUI();
    saveCurrentMarginEntry();
    syncUnitChipsAndLabels();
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
    saveCurrentMarginEntry();
    syncUnitChipsAndLabels();
    callbacks.onMarginUpdated();
  }
}

function deleteActiveControlPoint() {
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
  saveCurrentMarginEntry();
  syncUnitChipsAndLabels();
  callbacks.onMarginUpdated();
}

function setMarginPointCount(newCount) {
  const clamped = Math.max(4, Math.min(24, Number(newCount) || 8));
  MARGIN_STATE.desiredPointCount = clamped;

  document.querySelectorAll('.pt-preset-btn').forEach(btn => {
    btn.classList.toggle('active', Number(btn.getAttribute('data-ptcount')) === clamped);
  });

  if (MARGIN_STATE.isClosed && MARGIN_STATE.controlPoints.length >= 3 && !MARGIN_STATE.isLocked) {
    const srcPts = MARGIN_STATE.denseMarginPolyline.length >= clamped
      ? MARGIN_STATE.denseMarginPolyline
      : MARGIN_STATE.controlPoints;
    const curve = new THREE.CatmullRomCurve3(srcPts, true, 'centripetal', 0.5);
    const newPts = [], newNorms = [];
    for (let k = 0; k < clamped; k++) {
      const snapped = snap3DPointToCachedRoi(curve.getPointAt(k / clamped), MARGIN_STATE.controlNormals[0] || new THREE.Vector3(0, 1, 0), true);
      newPts.push(snapped.point);
      newNorms.push(snapped.normal);
    }
    MARGIN_STATE.controlPoints = newPts;
    MARGIN_STATE.controlNormals = newNorms;
    MARGIN_STATE.activePointIdx = 0;
    rebuildMargin3DObjects(true);
    updateDpadHeaderUI();
    saveCurrentMarginEntry();
    syncUnitChipsAndLabels();
    callbacks.onMarginUpdated();
  }
}

export function lockOrUnlockCurrentMargin() {
  if (MARGIN_STATE.controlPoints.length < 3) {
    showHintBanner('⚠️ Place at least 3 margin points before locking!', true, 2400);
    return;
  }

  MARGIN_STATE.isClosed = true;
  rebuildMargin3DObjects(true);

  MARGIN_STATE.isLocked = !MARGIN_STATE.isLocked;
  if (MARGIN_STATE.isLocked) {
    runFibonacciInsertionAxisAndDieExtraction(false);
    MARGIN_STATE.showUndercutOverlay = false;
    btnToggleUndercut?.classList.remove('active');
    btnToggleUndercutDpad?.classList.remove('active');
    clearAxisAndUndercutVisuals();
  }

  rebuildMargin3DObjects(true);
  updateDpadHeaderUI();
  saveCurrentMarginEntry();
  syncUnitChipsAndLabels();
  syncAimUI();

  if (MARGIN_STATE.isLocked) {
    dpadPanelEl?.classList.remove('visible');
    callbacks.onMarginLocked();
  } else {
    dpadPanelEl?.classList.add('visible');
    showHintBanner('🔓 Margin unlocked for editing', true, 2000);
  }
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
    if (!e.isPrimary || DESIGN_STATE.currentScreen !== 'cad') return;
    downX = e.clientX; downY = e.clientY; downTime = performance.now();
    draggingHandleIdx = -1;

    if (MARGIN_STATE.handleMeshes.length > 0 && !MARGIN_STATE.awaitingSeedTap && !MARGIN_STATE.isLocked) {
      updatePointerNDC(e.clientX, e.clientY);
      const hits = raycaster.intersectObjects(MARGIN_STATE.handleMeshes, false);
      if (hits.length > 0) {
        const hitIdx = hits[0].object.userData.pointIndex;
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
    rebuildMargin3DObjects(false);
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

      rebuildMargin3DObjects(true);
      saveCurrentMarginEntry();
      syncUnitChipsAndLabels();
      callbacks.onMarginUpdated();
      return;
    }

    if (!e.isPrimary || DESIGN_STATE.currentScreen !== 'cad') return;
    if (DESIGN_STATE.massBrushActive) return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 8 || performance.now() - downTime > 360) return;
    if (e.target && e.target !== domEl) return;

    if (!MARGIN_STATE.isClosed && MARGIN_STATE.controlPoints.length >= 3) {
      if (isPointNearFirstPoint(null, e.clientX, e.clientY)) {
        closeManualMarginLoop();
        return;
      }
    }

    updatePointerNDC(e.clientX, e.clientY);

    if (MARGIN_STATE.awaitingSeedTap || MARGIN_STATE.controlPoints.length === 0) {
      const targetMesh = getPrepMesh();
      if (!targetMesh) return;
      const hits = raycaster.intersectObject(targetMesh, false);
      if (hits.length > 0) handleFirstToothPointHit(targetMesh, hits[0]);
      return;
    }

    if (MARGIN_STATE.mode === 'manual' && !MARGIN_STATE.isClosed && !MARGIN_STATE.isLocked && MARGIN_STATE.controlPoints.length >= 1) {
      const targetMesh = MARGIN_STATE.targetMesh || getPrepMesh();
      if (!targetMesh) return;
      const hits = raycaster.intersectObject(targetMesh, false);
      if (hits.length > 0) {
        if (isPointNearFirstPoint(hits[0].point, e.clientX, e.clientY)) {
          closeManualMarginLoop();
          return;
        }

        const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
        const wn = hits[0].face ? hits[0].face.normal.clone().applyMatrix3(normalMatrix).normalize() : new THREE.Vector3(0, 1, 0);
        const snapped = snap3DPointToCachedRoi(hits[0].point, wn, true);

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
        saveCurrentMarginEntry();
        syncUnitChipsAndLabels();
        syncAimUI();
      }
    }
  };

  window.addEventListener('pointerup', finishDragOrTap, true);
  window.addEventListener('pointercancel', () => {
    if (draggingHandleIdx !== -1) { draggingHandleIdx = -1; controls.enabled = true; }
  }, true);
}

function bindMarginAndDpadControls() {
  btnMobileAim?.addEventListener('click', () => toggleMobileAimMode());
  btnConfirmAim?.addEventListener('click', confirmCenterCrosshairPoint);

  const setMode = (m) => {
    MARGIN_STATE.mode = m === 'auto' ? 'auto' : 'manual';
    btnModeManual?.classList.toggle('active', MARGIN_STATE.mode === 'manual');
    btnModeAuto?.classList.toggle('active', MARGIN_STATE.mode === 'auto');
    autoPtCountBarEl?.classList.toggle('hidden-bar', MARGIN_STATE.mode !== 'auto');

    if (MARGIN_STATE.controlPoints.length === 0 && getPrepMesh()) {
      MARGIN_STATE.awaitingSeedTap = true;
    }
    syncUnitChipsAndLabels();
    syncAimUI();
    announceSeedPrompt(MARGIN_STATE.selectedFdi || 16);
  };

  btnModeManual?.addEventListener('click', () => setMode('manual'));
  btnModeAuto?.addEventListener('click', () => setMode('auto'));

  document.querySelectorAll('.pt-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => setMarginPointCount(Number(btn.getAttribute('data-ptcount')) || 8));
  });

  document.getElementById('btn-start-margin')?.addEventListener('click', startMarginPickForActiveUnit);
  document.getElementById('btn-open-dpad')?.addEventListener('click', () => {
    if (MARGIN_STATE.controlPoints.length === 0) {
      startMarginPickForActiveUnit();
    } else {
      dpadPanelEl?.classList.toggle('visible');
      updateDpadHeaderUI();
    }
  });

  const handleToggleUndercut = () => {
    MARGIN_STATE.showUndercutOverlay = !MARGIN_STATE.showUndercutOverlay;
    btnToggleUndercut?.classList.toggle('active', MARGIN_STATE.showUndercutOverlay);
    btnToggleUndercutDpad?.classList.toggle('active', MARGIN_STATE.showUndercutOverlay);
    if (MARGIN_STATE.showUndercutOverlay) {
      runFibonacciInsertionAxisAndDieExtraction(true);
    } else {
      clearAxisAndUndercutVisuals();
      requestRender();
    }
  };

  document.getElementById('btn-auto-axis')?.addEventListener('click', () => runFibonacciInsertionAxisAndDieExtraction(true));
  document.getElementById('btn-auto-axis-dpad')?.addEventListener('click', () => runFibonacciInsertionAxisAndDieExtraction(true));
  btnToggleUndercut?.addEventListener('click', handleToggleUndercut);
  btnToggleUndercutDpad?.addEventListener('click', handleToggleUndercut);

  document.getElementById('btn-add-pt')?.addEventListener('click', addControlPointAfterActive);
  document.getElementById('btn-del-pt')?.addEventListener('click', deleteActiveControlPoint);
  document.getElementById('btn-lock-margin')?.addEventListener('click', lockOrUnlockCurrentMargin);
  document.getElementById('btn-lock-margin-tab')?.addEventListener('click', lockOrUnlockCurrentMargin);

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
  document.getElementById('btn-close-dpad')?.addEventListener('click', () => dpadPanelEl?.classList.remove('visible'));
  document.getElementById('btn-delete-whole-margin')?.addEventListener('click', () => deleteMarginByFdi(MARGIN_STATE.selectedFdi));
  document.getElementById('btn-repick-margin')?.addEventListener('click', startMarginPickForActiveUnit);

  document.getElementById('dpad-prev')?.addEventListener('click', () => setActiveControlPoint(MARGIN_STATE.activePointIdx - 1));
  document.getElementById('dpad-next')?.addEventListener('click', () => setActiveControlPoint(MARGIN_STATE.activePointIdx + 1));
  document.getElementById('dpad-up')?.addEventListener('click', () => nudgeActivePoint(0, 1));
  document.getElementById('dpad-down')?.addEventListener('click', () => nudgeActivePoint(0, -1));
  document.getElementById('dpad-left')?.addEventListener('click', () => nudgeActivePoint(-1, 0));
  document.getElementById('dpad-right')?.addEventListener('click', () => nudgeActivePoint(1, 0));

  btnStepToggle?.addEventListener('click', () => {
    MARGIN_STATE.stepTierIdx = (MARGIN_STATE.stepTierIdx + 1) % NUDGE_STEPS.length;
    btnStepToggle.innerHTML = NUDGE_STEPS[MARGIN_STATE.stepTierIdx].label.replace('\n', '<br/>');
  });
}
