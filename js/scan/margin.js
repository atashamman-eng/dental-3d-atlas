/* ==========================================================================
   Exocad Dual-Mode Margin Engine (v41):
   1. Snap-to-Close on Point 1: Tapping Point 1, dragging the last point onto
      Point 1, or aiming at Point 1 immediately closes the margin loop!
   2. Unobstructed Mobile Aim: Compact collapsible bottom D-Pad dock never
      covers the center screen crosshair (+).
   ========================================================================== */

import * as THREE from 'three';
import { scene, camera, renderer, controls, requestRender } from './viewer.js';

const UPPER_RIGHT_FDI = [18, 17, 16, 15, 14, 13, 12, 11];
const UPPER_LEFT_FDI  = [21, 22, 23, 24, 25, 26, 27, 28];
const LOWER_RIGHT_FDI = [48, 47, 46, 45, 44, 43, 42, 41];
const LOWER_LEFT_FDI  = [31, 32, 33, 34, 35, 36, 37, 38];

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

const marginGroup = new THREE.Group();
marginGroup.name = 'ExocadMarginGroup';
scene.add(marginGroup);

const handleGeo = new THREE.SphereGeometry(0.30, 14, 14);
const matHandleNormal = new THREE.MeshBasicMaterial({ color: 0x00e676 });
const matHandleFirst  = new THREE.MeshBasicMaterial({ color: 0x00e5ff }); // Bright Cyan Target for Pt 1
const matHandleActive = new THREE.MeshBasicMaterial({ color: 0xffaa00 });
const matHandleLocked = new THREE.MeshBasicMaterial({ color: 0x00d2ff });

const matTubeEditing = new THREE.MeshLambertMaterial({
  color: 0x00f57a,
  emissive: 0x005522
});

const matTubeLocked = new THREE.MeshLambertMaterial({
  color: 0x00d2ff,
  emissive: 0x004466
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
  roiCache: null,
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

let getActiveScanMeshFn = () => null;
let onOpenCallback = () => {};
let onMarginLockedForCrownCallback = () => {};
let onMarginUpdatedLiveCallback = () => {};
let getCrownAimStatusFn = () => ({ active: false, label: '' });
let onCrownAimConfirmFn = () => false;
let hintTimer = null;

function showHintBanner(text, visible = true, autoHideMs = 3400) {
  if (!marginHintEl) return;
  if (hintTimer) clearTimeout(hintTimer);
  marginHintEl.innerHTML = text;
  marginHintEl.classList.toggle('visible', visible);
  if (visible && autoHideMs > 0) {
    hintTimer = setTimeout(() => {
      marginHintEl.classList.remove('visible');
    }, autoHideMs);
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

function syncTopDrawnMarginsBar() {
  if (!drawnMarginsBarEl) return;

  if (MARGIN_STATE.selectedFdi && MARGIN_STATE.controlPoints.length > 0) {
    MARGIN_STATE.savedMargins.set(MARGIN_STATE.selectedFdi, {
      fdi: MARGIN_STATE.selectedFdi,
      controlPoints: MARGIN_STATE.controlPoints.map(p => p.clone()),
      controlNormals: MARGIN_STATE.controlNormals.map(n => n.clone()),
      isClosed: MARGIN_STATE.isClosed,
      isLocked: MARGIN_STATE.isLocked,
      roiCache: MARGIN_STATE.roiCache,
      toothFrame: MARGIN_STATE.toothFrame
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

    const statusIcon = entry.isLocked ? '👑' : (entry.isClosed ? '✅' : '✏️');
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
  MARGIN_STATE.isClosed = entry.isClosed;
  MARGIN_STATE.isLocked = entry.isLocked;
  MARGIN_STATE.roiCache = entry.roiCache;
  MARGIN_STATE.toothFrame = entry.toothFrame;
  MARGIN_STATE.awaitingSeedTap = false;
  MARGIN_STATE.awaitingNextManualTap = false;
  MARGIN_STATE.activePointIdx = MARGIN_STATE.controlPoints.length - 1;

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
    MARGIN_STATE.isClosed = false;
    MARGIN_STATE.isLocked = false;
    MARGIN_STATE.awaitingSeedTap = false;
    MARGIN_STATE.awaitingNextManualTap = false;

    if (MARGIN_STATE.savedMargins.size > 0) {
      const nextFdi = MARGIN_STATE.savedMargins.keys().next().value;
      switchToSavedToothMargin(nextFdi);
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
      btnConfirmAim.textContent = MARGIN_STATE.mode === 'auto'
        ? '🎯 Auto-Detect Margin'
        : '🎯 Place Point 1';
    } else if (MARGIN_STATE.mode === 'manual' && !MARGIN_STATE.isClosed) {
      btnConfirmAim.textContent = `➕ Place Pt ${MARGIN_STATE.controlPoints.length + 1} (or Tap Pt 1 to Close)`;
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
  MARGIN_STATE.controlPoints = [];
  MARGIN_STATE.controlNormals = [];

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
    showHintBanner(`✏️ <b>Tooth #${fdi}</b> — Tap on margin for <b>Pt 1</b>, then tap next points. Tap <b>Pt 1</b> to close loop!`, true);
  } else {
    showHintBanner(`🤖 <b>Tooth #${fdi} (Auto)</b> — Tap on tooth to auto-detect ${MARGIN_STATE.desiredPointCount} margin points`, true);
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
 * Extracts and caches local tooth vertices around Point 1 so both Margin Snapping AND
 * the 6-Phase Crown Height-Field Blockout & Intaglio Engine have full access to the true Prep Die mesh!
 */
function buildFastRoiCacheAroundPoint(mesh, hitPoint, hitNormal) {
  mesh.updateMatrixWorld(true);
  const geo = mesh.geometry;
  const posAttr = geo.attributes.position;
  const normAttr = geo.attributes.normal;
  const mm = MARGIN_STATE.mmScale;
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);

  const searchRadius = 11.5 * mm;
  const searchRadiusSq = searchRadius * searchRadius;

  const invWorld = mesh.matrixWorld.clone().invert();
  const localTap = hitPoint.clone().applyMatrix4(invWorld);

  const rawPosArr = posAttr.array;
  const rawNormArr = normAttr ? normAttr.array : null;
  const totalVerts = posAttr.count;

  const candidateIndices = [];
  const ltx = localTap.x, lty = localTap.y, ltz = localTap.z;
  for (let i = 0; i < totalVerts; i++) {
    const i3 = i * 3;
    const dx = rawPosArr[i3] - ltx;
    const dy = rawPosArr[i3 + 1] - lty;
    const dz = rawPosArr[i3 + 2] - ltz;
    if (dx * dx + dy * dy + dz * dz <= searchRadiusSq) {
      candidateIndices.push(i);
    }
  }

  if (candidateIndices.length === 0) return;

  const MAX_ROI_PTS = 4200;
  const stride = Math.max(1, Math.floor(candidateIndices.length / MAX_ROI_PTS));
  const roiCount = Math.ceil(candidateIndices.length / stride);

  const roiPos = new Float32Array(roiCount * 3);
  const roiNorm = new Float32Array(roiCount * 3);
  const vTemp = new THREE.Vector3();
  const nTemp = new THREE.Vector3();

  let outIdx = 0;
  for (let c = 0; c < candidateIndices.length && outIdx < roiCount; c += stride) {
    const vIdx = candidateIndices[c];
    const v3 = vIdx * 3;
    vTemp.set(rawPosArr[v3], rawPosArr[v3 + 1], rawPosArr[v3 + 2]).applyMatrix4(mesh.matrixWorld);
    roiPos[outIdx * 3]     = vTemp.x;
    roiPos[outIdx * 3 + 1] = vTemp.y;
    roiPos[outIdx * 3 + 2] = vTemp.z;

    if (rawNormArr) {
      nTemp.set(rawNormArr[v3], rawNormArr[v3 + 1], rawNormArr[v3 + 2]).applyMatrix3(normalMatrix).normalize();
    } else {
      nTemp.copy(hitNormal);
    }
    roiNorm[outIdx * 3]     = nTemp.x;
    roiNorm[outIdx * 3 + 1] = nTemp.y;
    roiNorm[outIdx * 3 + 2] = nTemp.z;
    outIdx++;
  }

  MARGIN_STATE.roiCache = {
    count: outIdx,
    pos: roiPos,
    norm: roiNorm
  };
}

function snapScreenRayToCachedRoi(rayOrigin, rayDir, fallbackPt, fallbackNorm) {
  const roi = MARGIN_STATE.roiCache;
  if (!roi || roi.count === 0) {
    return { point: fallbackPt.clone(), normal: fallbackNorm.clone() };
  }

  const { pos, norm, count } = roi;
  const ox = rayOrigin.x, oy = rayOrigin.y, oz = rayOrigin.z;
  const dx = rayDir.x, dy = rayDir.y, dz = rayDir.z;

  let bestIdx = -1;
  let bestScore = Infinity;

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    const vx = pos[i3] - ox;
    const vy = pos[i3 + 1] - oy;
    const vz = pos[i3 + 2] - oz;

    const t = vx * dx + vy * dy + vz * dz;
    if (t <= 0) continue;

    const px = vx - t * dx;
    const py = vy - t * dy;
    const pz = vz - t * dz;
    const perpDistSq = px * px + py * py + pz * pz;

    if (perpDistSq < bestScore) {
      bestScore = perpDistSq;
      bestIdx = i;
    }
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

function snap3DPointToCachedRoi(candidatePt, hintNormal) {
  const roi = MARGIN_STATE.roiCache;
  if (!roi || roi.count === 0) {
    return { point: candidatePt.clone(), normal: hintNormal.clone() };
  }

  const { pos, norm, count } = roi;
  const cx = candidatePt.x, cy = candidatePt.y, cz = candidatePt.z;

  let bestIdx = 0;
  let minD = Infinity;

  for (let i = 0; i < count; i++) {
    const i3 = i * 3;
    const dx = pos[i3] - cx;
    const dy = pos[i3 + 1] - cy;
    const dz = pos[i3 + 2] - cz;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq < minD) {
      minD = dSq;
      bestIdx = i;
    }
  }

  const b3 = bestIdx * 3;
  return {
    point: new THREE.Vector3(pos[b3], pos[b3 + 1], pos[b3 + 2]),
    normal: new THREE.Vector3(norm[b3], norm[b3 + 1], norm[b3 + 2])
  };
}

/**
 * Checks if a 3D point or screen click is close to Point 1 (index 0) when >= 3 points exist
 * so clicking OR dragging the last point onto Point 1 immediately connects and closes the loop!
 */
function isPointNearFirstPoint(candidate3D, clientX, clientY) {
  if (MARGIN_STATE.controlPoints.length < 3 || MARGIN_STATE.isClosed) return false;
  const mm = MARGIN_STATE.mmScale || 1.0;
  const pt1 = MARGIN_STATE.controlPoints[0];

  // 1. Check 3D Euclidean proximity (within 0.95 mm of Point 1)
  if (candidate3D && candidate3D.distanceTo(pt1) <= 0.95 * mm) {
    return true;
  }

  // 2. Check 2D Screen-space pixel proximity (within 24px of Point 1's projected sphere on screen)
  if (typeof clientX === 'number' && typeof clientY === 'number') {
    const rect = renderer.domElement.getBoundingClientRect();
    const projected = pt1.clone().project(camera);
    const sx = (projected.x * 0.5 + 0.5) * rect.width + rect.left;
    const sy = (-projected.y * 0.5 + 0.5) * rect.height + rect.top;
    if (Math.hypot(clientX - sx, clientY - sy) <= 24) {
      return true;
    }
  }

  return false;
}

function bindCanvasPointerInteractions() {
  const domEl = renderer.domElement;
  let downX = 0;
  let downY = 0;
  let downTime = 0;
  let draggingHandleIdx = -1;

  function updatePointerNDC(clientX, clientY) {
    const rect = domEl.getBoundingClientRect();
    pointerNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNDC, camera);
  }

  domEl.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    downX = e.clientX;
    downY = e.clientY;
    downTime = performance.now();
    draggingHandleIdx = -1;

    if (MARGIN_STATE.handleMeshes.length > 0 && !MARGIN_STATE.awaitingSeedTap && !MARGIN_STATE.isLocked) {
      updatePointerNDC(e.clientX, e.clientY);
      const handleHits = raycaster.intersectObjects(MARGIN_STATE.handleMeshes, false);
      if (handleHits.length > 0) {
        const hitIdx = handleHits[0].object.userData.pointIndex;
        if (typeof hitIdx === 'number') {
          // If loop is open and user directly clicks Point 1 (index 0) when >= 3 points exist -> Immediately Close Loop!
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
    rebuildMargin3DObjects();
    onMarginUpdatedLiveCallback();
  }, true);

  const finishDragOrTap = (e) => {
    if (draggingHandleIdx !== -1) {
      const draggedIdx = draggingHandleIdx;
      draggingHandleIdx = -1;
      controls.enabled = true;

      // SNAP-TO-CLOSE: If user dragged the last point (index N-1) onto Point 1 (index 0), merge & close loop!
      const N = MARGIN_STATE.controlPoints.length;
      if (!MARGIN_STATE.isClosed && N >= 3 && draggedIdx === N - 1) {
        const lastPt = MARGIN_STATE.controlPoints[draggedIdx];
        if (isPointNearFirstPoint(lastPt, e.clientX, e.clientY)) {
          // If there are >= 4 points and the user dragged the newly added point right onto Pt 1, remove the duplicate overlapping point and close loop
          if (N >= 4) {
            MARGIN_STATE.controlPoints.pop();
            MARGIN_STATE.controlNormals.pop();
            MARGIN_STATE.activePointIdx = 0;
          }
          closeManualMarginLoop();
          return;
        }
      }

      rebuildMargin3DObjects();
      syncTopDrawnMarginsBar();
      onMarginUpdatedLiveCallback();
      return;
    }

    if (!e.isPrimary) return;
    const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
    const elapsed = performance.now() - downTime;
    if (dist > 8 || elapsed > 360) return;

    // If loop is open and >= 3 points exist, tapping within 24px of Point 1 on screen closes the loop immediately!
    if (!MARGIN_STATE.isClosed && MARGIN_STATE.controlPoints.length >= 3) {
      if (isPointNearFirstPoint(null, e.clientX, e.clientY)) {
        closeManualMarginLoop();
        return;
      }
    }

    updatePointerNDC(e.clientX, e.clientY);

    // 1. First tap on tooth (Seed Point / Point 1)
    if (MARGIN_STATE.awaitingSeedTap) {
      const targetMesh = getActiveScanMeshFn();
      if (!targetMesh) return;
      const hits = raycaster.intersectObject(targetMesh, false);
      if (hits.length > 0) {
        handleFirstToothPointHit(targetMesh, hits[0]);
      }
      return;
    }

    // 2. In open manual mode, tapping anywhere on the tooth either places the armed point OR adds the next point sequentially!
    if (MARGIN_STATE.mode === 'manual' && !MARGIN_STATE.isClosed && !MARGIN_STATE.isLocked && MARGIN_STATE.controlPoints.length >= 1) {
      const targetMesh = MARGIN_STATE.targetMesh || getActiveScanMeshFn();
      if (!targetMesh) return;
      const hits = raycaster.intersectObject(targetMesh, false);
      if (hits.length > 0) {
        // Check if tap was right on Point 1 to close loop
        if (isPointNearFirstPoint(hits[0].point, e.clientX, e.clientY)) {
          closeManualMarginLoop();
          return;
        }

        const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
        const worldNormal = hits[0].face
          ? hits[0].face.normal.clone().applyMatrix3(normalMatrix).normalize()
          : new THREE.Vector3(0, 1, 0);

        if (MARGIN_STATE.awaitingNextManualTap) {
          const idx = MARGIN_STATE.activePointIdx;
          MARGIN_STATE.controlPoints[idx].copy(hits[0].point);
          MARGIN_STATE.controlNormals[idx].copy(worldNormal);
          MARGIN_STATE.awaitingNextManualTap = false;
        } else {
          MARGIN_STATE.controlPoints.push(hits[0].point.clone());
          MARGIN_STATE.controlNormals.push(worldNormal);
          MARGIN_STATE.activePointIdx = MARGIN_STATE.controlPoints.length - 1;
        }

        rebuildMargin3DObjects();
        updateDpadHeaderUI();
        syncTopDrawnMarginsBar();
        syncAimUI();
      }
    }
  };

  window.addEventListener('pointerup', finishDragOrTap, true);
  window.addEventListener('pointercancel', () => {
    if (draggingHandleIdx !== -1) {
      draggingHandleIdx = -1;
      controls.enabled = true;
    }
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

  if (MARGIN_STATE.mode === 'auto') {
    buildHybridIsoElevationMargin(targetMesh, hitInfo);
  } else {
    buildFastRoiCacheAroundPoint(targetMesh, hitPoint, hitNormal);
    MARGIN_STATE.controlPoints = [hitPoint];
    MARGIN_STATE.controlNormals = [hitNormal];
    MARGIN_STATE.activePointIdx = 0;
    MARGIN_STATE.isClosed = false;
    MARGIN_STATE.isLocked = false;

    rebuildMargin3DObjects();
    updateDpadHeaderUI();
    dpadPanelEl?.classList.add('visible');
    showHintBanner(`✅ <b>Pt 1 placed!</b> Tap next points on tooth (or use <b>➕ +Pt</b>). Tap <b>Pt 1</b> to close loop!`, true);
  }

  syncTopDrawnMarginsBar();
  syncAimUI();
}

function confirmCenterCrosshairPoint() {
  const crownAim = getCrownAimStatusFn();
  if (crownAim.active) {
    onCrownAimConfirmFn();
    return;
  }

  const targetMesh = MARGIN_STATE.targetMesh || getActiveScanMeshFn();
  if (!targetMesh) {
    showHintBanner('⚠️ Please load a 3D dental scan first!', true, 2200);
    return;
  }

  pointerNDC.set(0, 0);
  raycaster.setFromCamera(pointerNDC, camera);
  const hits = raycaster.intersectObject(targetMesh, false);

  if (hits.length === 0) {
    showHintBanner('⚠️ Crosshair (+) is not over the scan! Pan/Zoom the tooth under the center dot.', true, 2400);
    return;
  }

  if (MARGIN_STATE.awaitingSeedTap || MARGIN_STATE.controlPoints.length === 0) {
    handleFirstToothPointHit(targetMesh, hits[0]);
  } else if (MARGIN_STATE.mode === 'manual' && !MARGIN_STATE.isClosed && !MARGIN_STATE.isLocked) {
    // If user aimed at Point 1 when >= 3 points exist, close the loop!
    if (isPointNearFirstPoint(hits[0].point)) {
      closeManualMarginLoop();
      return;
    }

    const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
    const worldNormal = hits[0].face
      ? hits[0].face.normal.clone().applyMatrix3(normalMatrix).normalize()
      : new THREE.Vector3(0, 1, 0);

    MARGIN_STATE.controlPoints.push(hits[0].point.clone());
    MARGIN_STATE.controlNormals.push(worldNormal);
    MARGIN_STATE.activePointIdx = MARGIN_STATE.controlPoints.length - 1;
    MARGIN_STATE.awaitingNextManualTap = false;

    rebuildMargin3DObjects();
    updateDpadHeaderUI();
    syncTopDrawnMarginsBar();
    syncAimUI();
  } else if (!MARGIN_STATE.isLocked) {
    const idx = MARGIN_STATE.activePointIdx;
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
    const worldNormal = hits[0].face
      ? hits[0].face.normal.clone().applyMatrix3(normalMatrix).normalize()
      : new THREE.Vector3(0, 1, 0);

    MARGIN_STATE.controlPoints[idx].copy(hits[0].point);
    MARGIN_STATE.controlNormals[idx].copy(worldNormal);
    rebuildMargin3DObjects();
    syncTopDrawnMarginsBar();
    onMarginUpdatedLiveCallback();
  }
}

export function addControlPointAfterActive() {
  if (MARGIN_STATE.isLocked) return;

  const targetMesh = MARGIN_STATE.targetMesh || getActiveScanMeshFn();
  if (!targetMesh) return;

  if (MARGIN_STATE.controlPoints.length === 0) {
    confirmCenterCrosshairPoint();
    return;
  }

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
        if (isPointNearFirstPoint(aimHits[0].point)) {
          closeManualMarginLoop();
          return;
        }
        const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
        const wn = aimHits[0].face
          ? aimHits[0].face.normal.clone().applyMatrix3(normalMatrix).normalize()
          : lastNorm.clone();
        MARGIN_STATE.controlPoints.push(aimHits[0].point.clone());
        MARGIN_STATE.controlNormals.push(wn);
        MARGIN_STATE.activePointIdx = MARGIN_STATE.controlPoints.length - 1;
        MARGIN_STATE.awaitingNextManualTap = false;
        rebuildMargin3DObjects();
        updateDpadHeaderUI();
        syncTopDrawnMarginsBar();
        syncAimUI();
        return;
      }
    }

    let stepDir = new THREE.Vector3();
    if (MARGIN_STATE.controlPoints.length >= 2) {
      const prevPt = MARGIN_STATE.controlPoints[lastIdx - 1];
      stepDir.subVectors(lastPt, prevPt).normalize();
    } else {
      stepDir.set(1, 0, 0).applyQuaternion(camera.quaternion).normalize();
    }

    const candidateNext = lastPt.clone().addScaledVector(stepDir, 1.15 * mm);
    const snapped = snap3DPointToCachedRoi(candidateNext, lastNorm);

    MARGIN_STATE.controlPoints.push(snapped.point);
    MARGIN_STATE.controlNormals.push(snapped.normal);
    MARGIN_STATE.activePointIdx = MARGIN_STATE.controlPoints.length - 1;
    MARGIN_STATE.awaitingNextManualTap = true;

    rebuildMargin3DObjects();
    updateDpadHeaderUI();
    syncTopDrawnMarginsBar();
    syncAimUI();

    const ptNum = MARGIN_STATE.controlPoints.length;
    showHintBanner(
      `➕ <b>Pt ${ptNum} added!</b> Drag/nudge it. ${ptNum >= 3 ? 'Click/drag onto cyan <b>Pt 1</b> to close loop!' : ''}`,
      true
    );
  } else {
    const N = MARGIN_STATE.controlPoints.length;
    const idx = MARGIN_STATE.activePointIdx;
    const nextIdx = (idx + 1) % N;

    const curve = new THREE.CatmullRomCurve3(MARGIN_STATE.controlPoints, true, 'centripetal', 0.5);
    const midU = ((idx + 0.5) / N) % 1.0;
    const candidateMid = curve.getPointAt(midU);
    const avgNorm = MARGIN_STATE.controlNormals[idx].clone()
      .add(MARGIN_STATE.controlNormals[nextIdx])
      .normalize();

    const snapped = snap3DPointToCachedRoi(candidateMid, avgNorm);

    MARGIN_STATE.controlPoints.splice(idx + 1, 0, snapped.point);
    MARGIN_STATE.controlNormals.splice(idx + 1, 0, snapped.normal);

    setActiveControlPoint(idx + 1);
    rebuildMargin3DObjects();
    syncTopDrawnMarginsBar();
    onMarginUpdatedLiveCallback();
  }
}

export function closeManualMarginLoop() {
  if (MARGIN_STATE.controlPoints.length < 3) {
    showHintBanner('⚠️ Add at least 3 points before connecting back to Point 1!', true, 2200);
    return;
  }

  MARGIN_STATE.isClosed = true;
  MARGIN_STATE.awaitingNextManualTap = false;
  rebuildMargin3DObjects();
  updateDpadHeaderUI();
  syncTopDrawnMarginsBar();
  syncAimUI();
  onMarginUpdatedLiveCallback();

  showHintBanner(
    `🔗 <b>Margin Connected to Pt 1 (${MARGIN_STATE.controlPoints.length} Pts)!</b> Tap <b>✅ Lock & Crown</b> to build 3D Crown.`,
    true,
    3000
  );
}

export function deleteActiveControlPoint() {
  if (MARGIN_STATE.isLocked) return;
  const N = MARGIN_STATE.controlPoints.length;
  if (N === 0) return;

  if (MARGIN_STATE.isClosed && N <= 3) {
    MARGIN_STATE.isClosed = false;
  }

  if (N === 1) {
    deleteMarginByFdi(MARGIN_STATE.selectedFdi);
    return;
  }

  const idx = MARGIN_STATE.activePointIdx;
  MARGIN_STATE.controlPoints.splice(idx, 1);
  MARGIN_STATE.controlNormals.splice(idx, 1);

  const nextActive = idx >= MARGIN_STATE.controlPoints.length
    ? MARGIN_STATE.controlPoints.length - 1
    : idx;
  setActiveControlPoint(nextActive);
  rebuildMargin3DObjects();
  syncTopDrawnMarginsBar();
  onMarginUpdatedLiveCallback();
}

function buildHybridIsoElevationMargin(mesh, hitInfo) {
  mesh.updateMatrixWorld(true);
  const geo = mesh.geometry;
  const posAttr = geo.attributes.position;
  const normAttr = geo.attributes.normal;
  const mm = MARGIN_STATE.mmScale;

  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const tapPoint = hitInfo.point.clone();
  const tapNormal = hitInfo.face
    ? hitInfo.face.normal.clone().applyMatrix3(normalMatrix).normalize()
    : new THREE.Vector3(0, 1, 0);

  const fdiDigit = MARGIN_STATE.selectedFdi ? (MARGIN_STATE.selectedFdi % 10) : 6;
  const nominalRadius = ((fdiDigit >= 6) ? 4.15 : (fdiDigit >= 4 ? 3.25 : 2.8)) * mm;

  const searchRadius = nominalRadius * 2.65;
  const searchRadiusSq = searchRadius * searchRadius;

  const invWorld = mesh.matrixWorld.clone().invert();
  const localTap = tapPoint.clone().applyMatrix4(invWorld);

  const rawPosArr = posAttr.array;
  const rawNormArr = normAttr ? normAttr.array : null;
  const totalVerts = posAttr.count;

  const candidateIndices = [];
  const ltx = localTap.x, lty = localTap.y, ltz = localTap.z;
  for (let i = 0; i < totalVerts; i++) {
    const i3 = i * 3;
    const dx = rawPosArr[i3] - ltx;
    const dy = rawPosArr[i3 + 1] - lty;
    const dz = rawPosArr[i3 + 2] - ltz;
    if (dx * dx + dy * dy + dz * dz <= searchRadiusSq) {
      candidateIndices.push(i);
    }
  }

  if (candidateIndices.length < 30) return;

  const MAX_ROI_PTS = 3500;
  const stride = Math.max(1, Math.floor(candidateIndices.length / MAX_ROI_PTS));
  const roiCount = Math.ceil(candidateIndices.length / stride);

  const roiPos = new Float32Array(roiCount * 3);
  const roiNorm = new Float32Array(roiCount * 3);
  const vTemp = new THREE.Vector3();
  const nTemp = new THREE.Vector3();

  const camDirFromTap = camera.position.clone().sub(tapPoint).normalize();
  const avgNormal = new THREE.Vector3();

  let outIdx = 0;
  for (let c = 0; c < candidateIndices.length && outIdx < roiCount; c += stride) {
    const vIdx = candidateIndices[c];
    const v3 = vIdx * 3;
    vTemp.set(rawPosArr[v3], rawPosArr[v3 + 1], rawPosArr[v3 + 2]).applyMatrix4(mesh.matrixWorld);
    roiPos[outIdx * 3]     = vTemp.x;
    roiPos[outIdx * 3 + 1] = vTemp.y;
    roiPos[outIdx * 3 + 2] = vTemp.z;

    if (rawNormArr) {
      nTemp.set(rawNormArr[v3], rawNormArr[v3 + 1], rawNormArr[v3 + 2]).applyMatrix3(normalMatrix).normalize();
    } else {
      nTemp.copy(tapNormal);
    }
    roiNorm[outIdx * 3]     = nTemp.x;
    roiNorm[outIdx * 3 + 1] = nTemp.y;
    roiNorm[outIdx * 3 + 2] = nTemp.z;

    avgNormal.add(nTemp);
    outIdx++;
  }

  if (avgNormal.lengthSq() < 1e-4) avgNormal.copy(tapNormal);
  else avgNormal.normalize();
  if (avgNormal.dot(camDirFromTap) < 0) avgNormal.negate();

  const upAxis = avgNormal.clone().multiplyScalar(0.62).addScaledVector(camDirFromTap, 0.38).normalize();
  const refVec = Math.abs(upAxis.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(refVec, upAxis).normalize();
  const t2 = new THREE.Vector3().crossVectors(upAxis, t1).normalize();

  let summitX = tapPoint.x, summitY = tapPoint.y, summitZ = tapPoint.z;
  const climbRadiusSq = (nominalRadius * 1.15) ** 2;

  for (let iter = 0; iter < 4; iter++) {
    const currH = summitX * upAxis.x + summitY * upAxis.y + summitZ * upAxis.z;
    let sumX = 0, sumY = 0, sumZ = 0, sumW = 0;

    for (let i = 0; i < outIdx; i++) {
      const i3 = i * 3;
      const vx = roiPos[i3], vy = roiPos[i3 + 1], vz = roiPos[i3 + 2];
      const dx = vx - summitX, dy = vy - summitY, dz = vz - summitZ;
      if (dx * dx + dy * dy + dz * dz > climbRadiusSq) continue;

      const vh = vx * upAxis.x + vy * upAxis.y + vz * upAxis.z;
      const dh = vh - currH;
      if (dh > -0.15 * mm) {
        const w = Math.max(0.05 * mm, dh + 0.25 * mm) ** 2;
        sumX += vx * w;
        sumY += vy * w;
        sumZ += vz * w;
        sumW += w;
      }
    }
    if (sumW > 0) {
      summitX = sumX / sumW;
      summitY = sumY / sumW;
      summitZ = sumZ / sumW;
    }
  }

  const crownSummit = new THREE.Vector3(summitX, summitY, summitZ);
  const summitH = crownSummit.dot(upAxis);

  const vertR = new Float32Array(outIdx);
  const vertTheta = new Float32Array(outIdx);
  const vertH = new Float32Array(outIdx);
  const vertCrease = new Float32Array(outIdx);

  for (let i = 0; i < outIdx; i++) {
    const i3 = i * 3;
    const rx = roiPos[i3] - crownSummit.x;
    const ry = roiPos[i3 + 1] - crownSummit.y;
    const rz = roiPos[i3 + 2] - crownSummit.z;

    const x2d = rx * t1.x + ry * t1.y + rz * t1.z;
    const y2d = rx * t2.x + ry * t2.y + rz * t2.z;
    const h = rx * upAxis.x + ry * upAxis.y + rz * upAxis.z;
    const r = Math.hypot(x2d, y2d);

    vertR[i] = r;
    vertTheta[i] = Math.atan2(y2d, x2d);
    vertH[i] = h;

    const nx = roiNorm[i3], ny = roiNorm[i3 + 1], nz = roiNorm[i3 + 2];
    const nUp = nx * upAxis.x + ny * upAxis.y + nz * upAxis.z;
    const radUnitX = r > 1e-4 ? x2d / r : 1;
    const radUnitY = r > 1e-4 ? y2d / r : 0;
    const nRad = (nx * t1.x + ny * t1.y + nz * t1.z) * radUnitX +
                 (nx * t2.x + ny * t2.y + nz * t2.z) * radUnitY;

    vertCrease[i] = (1.0 - Math.abs(nUp - 0.38)) * 1.5 + Math.max(0, nRad) * 1.7;
  }

  const tapRel = tapPoint.clone().sub(crownSummit);
  const tapX2D = tapRel.dot(t1);
  const tapY2D = tapRel.dot(t2);
  const tapR = Math.hypot(tapX2D, tapY2D);
  const tapH = tapRel.dot(upAxis);

  let seedIdx = 0;

  if (tapR < nominalRadius * 0.62 || tapH > -0.95 * mm) {
    const prefAngle = tapR > 0.35 * mm ? Math.atan2(tapY2D, tapX2D) : 0;
    let bestScore = -Infinity;

    for (let i = 0; i < outIdx; i++) {
      const r = vertR[i];
      const h = vertH[i];
      if (r < nominalRadius * 0.68 || r > nominalRadius * 1.38) continue;
      if (h > -0.9 * mm || h < -nominalRadius * 1.65) continue;

      let dAng = Math.abs(vertTheta[i] - prefAngle);
      if (dAng > Math.PI) dAng = Math.PI * 2 - dAng;
      if (tapR > 0.35 * mm && dAng > 0.65) continue;

      const lowElevBonus = (-h / mm) * 1.15;
      const rFit = -Math.abs(r - nominalRadius) / mm;
      const score = lowElevBonus + vertCrease[i] * 1.8 + rFit * 1.2 - dAng * 0.6;
      if (score > bestScore) {
        bestScore = score;
        seedIdx = i;
      }
    }
  } else {
    let bestScore = -Infinity;
    const snapRadSq = (0.85 * mm) ** 2;
    for (let i = 0; i < outIdx; i++) {
      const i3 = i * 3;
      const dx = roiPos[i3] - tapPoint.x;
      const dy = roiPos[i3 + 1] - tapPoint.y;
      const dz = roiPos[i3 + 2] - tapPoint.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq > snapRadSq) continue;

      const score = vertCrease[i] * 1.5 - (vertH[i] / mm) * 0.6 - Math.sqrt(dSq) / mm;
      if (score > bestScore) {
        bestScore = score;
        seedIdx = i;
      }
    }
  }

  MARGIN_STATE.roiCache = {
    count: outIdx,
    pos: roiPos,
    norm: roiNorm,
    vertR,
    vertTheta,
    vertH,
    vertCrease,
    seedIdx
  };

  MARGIN_STATE.toothFrame = {
    center: crownSummit.clone(),
    summitH,
    upAxis: upAxis.clone(),
    t1: t1.clone(),
    t2: t2.clone(),
    radius: Math.max(vertR[seedIdx], nominalRadius * 0.78)
  };

  trace1mmIsoElevationChainAndSamplePoints();
}

function trace1mmIsoElevationChainAndSamplePoints() {
  const roi = MARGIN_STATE.roiCache;
  const frame = MARGIN_STATE.toothFrame;
  if (!roi || !frame) return;

  const { count, pos, norm, vertR, vertTheta, vertH, vertCrease, seedIdx } = roi;
  const { radius: R0 } = frame;
  const mm = MARGIN_STATE.mmScale;

  const startTheta = vertTheta[seedIdx];
  const baseH = vertH[seedIdx];
  const baseR = Math.max(vertR[seedIdx], R0 * 0.82);

  const perimeterMm = 2 * Math.PI * (baseR / mm);
  const numSteps = Math.max(20, Math.min(40, Math.round(perimeterMm / 1.0)));
  const stepAngle = (2 * Math.PI) / numSteps;

  const chainIndices = [seedIdx];
  let currH = baseH;
  let currR = baseR;

  const minAllowedR = baseR * 0.65;
  const maxAllowedR = baseR * 1.45;
  const maxAllowedH = Math.min(-0.65 * mm, baseH + 1.15 * mm);

  for (let step = 1; step < numSteps; step++) {
    let targetTheta = startTheta + step * stepAngle;
    while (targetTheta > Math.PI) targetTheta -= 2 * Math.PI;
    while (targetTheta < -Math.PI) targetTheta += 2 * Math.PI;

    const closureBlend = step / numSteps;
    const expectedH = currH * (1 - closureBlend * 0.35) + baseH * (closureBlend * 0.35);
    const expectedR = currR * (1 - closureBlend * 0.30) + baseR * (closureBlend * 0.30);

    let bestNextIdx = -1;
    let bestStepCost = Infinity;

    for (let i = 0; i < count; i++) {
      const r = vertR[i];
      const h = vertH[i];
      if (r < minAllowedR || r > maxAllowedR) continue;
      if (h > maxAllowedH || h < baseH - 2.2 * mm) continue;

      let dTheta = Math.abs(vertTheta[i] - targetTheta);
      if (dTheta > Math.PI) dTheta = 2 * Math.PI - dTheta;
      if (dTheta > stepAngle * 0.90) continue;

      const dhFromPrev = Math.abs(h - expectedH) / mm;
      const dhFromBase = Math.abs(h - baseH) / mm;
      const isoElevCost = dhFromPrev * 2.6 + dhFromBase * 1.1;
      const lowCervicalBonus = (-h / mm) * 0.45 + vertCrease[i] * 0.95;
      const drCost = (Math.abs(r - expectedR) / mm) * 1.35 + (dTheta / stepAngle) * 0.5;

      const totalCost = isoElevCost + drCost - lowCervicalBonus;
      if (totalCost < bestStepCost) {
        bestStepCost = totalCost;
        bestNextIdx = i;
      }
    }

    if (bestNextIdx !== -1) {
      chainIndices.push(bestNextIdx);
      currH = currH * 0.45 + vertH[bestNextIdx] * 0.55;
      currR = currR * 0.45 + vertR[bestNextIdx] * 0.55;
    } else {
      chainIndices.push(chainIndices[chainIndices.length - 1]);
    }
  }

  const chainPts = chainIndices.map(idx => {
    const i3 = idx * 3;
    return new THREE.Vector3(pos[i3], pos[i3 + 1], pos[i3 + 2]);
  });
  const chainNorms = chainIndices.map(idx => {
    const i3 = idx * 3;
    return new THREE.Vector3(norm[i3], norm[i3 + 1], norm[i3 + 2]);
  });

  const M = chainPts.length;
  const N = MARGIN_STATE.desiredPointCount;
  const ctrlPts = [];
  const ctrlNorms = [];

  for (let k = 0; k < N; k++) {
    const idx = Math.floor((k / N) * M) % M;
    ctrlPts.push(chainPts[idx].clone());
    ctrlNorms.push(chainNorms[idx].clone());
  }

  MARGIN_STATE.controlPoints = ctrlPts;
  MARGIN_STATE.controlNormals = ctrlNorms;
  MARGIN_STATE.activePointIdx = 0;
  MARGIN_STATE.isClosed = true;
  MARGIN_STATE.isLocked = false;

  rebuildMargin3DObjects();
  updateDpadHeaderUI();
  showHintBanner('', false);
  dpadPanelEl?.classList.add('visible');
}

export function setMarginPointCount(newCount) {
  const clampedCount = Math.max(4, Math.min(24, Number(newCount) || 8));
  MARGIN_STATE.desiredPointCount = clampedCount;

  document.querySelectorAll('.pt-preset-btn').forEach(btn => {
    btn.classList.toggle('active', Number(btn.getAttribute('data-ptcount')) === clampedCount);
  });

  if (MARGIN_STATE.isClosed && MARGIN_STATE.controlPoints.length >= 3 && !MARGIN_STATE.isLocked) {
    const currentCurve = new THREE.CatmullRomCurve3(MARGIN_STATE.controlPoints, true, 'centripetal', 0.5);
    const newPts = [];
    const newNorms = [];

    for (let k = 0; k < clampedCount; k++) {
      const pt = currentCurve.getPointAt(k / clampedCount);
      const snapped = snap3DPointToCachedRoi(pt, MARGIN_STATE.controlNormals[0] || new THREE.Vector3(0, 1, 0));
      newPts.push(snapped.point);
      newNorms.push(snapped.normal);
    }

    MARGIN_STATE.controlPoints = newPts;
    MARGIN_STATE.controlNormals = newNorms;
    MARGIN_STATE.activePointIdx = 0;
    rebuildMargin3DObjects();
    updateDpadHeaderUI();
    syncTopDrawnMarginsBar();
    onMarginUpdatedLiveCallback();
  }
}

export function rebuildMargin3DObjects() {
  while (marginGroup.children.length > 0) {
    const child = marginGroup.children[0];
    marginGroup.remove(child);
    if (child.geometry && child.geometry !== handleGeo) {
      child.geometry.dispose();
    }
  }
  MARGIN_STATE.handleMeshes = [];
  MARGIN_STATE.splineMesh = null;

  const mm = MARGIN_STATE.mmScale || 1.0;

  MARGIN_STATE.savedMargins.forEach((entry, fdi) => {
    if (fdi === MARGIN_STATE.selectedFdi) return;
    if (entry.controlPoints.length >= 2) {
      const elevated = entry.controlPoints.map((p, i) => {
        const n = (entry.controlNormals[i] || new THREE.Vector3(0, 1, 0)).clone().normalize();
        return p.clone().addScaledVector(n, 0.13 * mm);
      });
      const curve = new THREE.CatmullRomCurve3(elevated, entry.isClosed, 'centripetal', 0.5);
      const tubeGeo = new THREE.TubeGeometry(curve, Math.max(elevated.length * 6, 32), 0.105 * mm, 8, entry.isClosed);
      const tubeMesh = new THREE.Mesh(tubeGeo, matTubeLocked);
      marginGroup.add(tubeMesh);
    }
  });

  const pts = MARGIN_STATE.controlPoints;
  const norms = MARGIN_STATE.controlNormals;
  if (pts.length === 0) {
    requestRender();
    return;
  }

  pts.forEach((pt, idx) => {
    const isSelected = (!MARGIN_STATE.isLocked && idx === MARGIN_STATE.activePointIdx);
    const isFirstPointTarget = (!MARGIN_STATE.isClosed && idx === 0 && pts.length >= 3);

    const mat = MARGIN_STATE.isLocked
      ? matHandleLocked
      : (isFirstPointTarget ? matHandleFirst : (isSelected ? matHandleActive : matHandleNormal));

    const sphere = new THREE.Mesh(handleGeo, mat);
    const outVec = (norms[idx] || new THREE.Vector3(0, 1, 0)).clone().normalize();
    sphere.position.copy(pt).addScaledVector(outVec, 0.14 * mm);
    sphere.scale.setScalar((isFirstPointTarget ? 1.55 : (isSelected ? 1.42 : 1.0)) * mm);
    sphere.userData.pointIndex = idx;
    marginGroup.add(sphere);
    MARGIN_STATE.handleMeshes.push(sphere);
  });

  if (pts.length >= 2) {
    const baseCurve = new THREE.CatmullRomCurve3(pts, MARGIN_STATE.isClosed, 'centripetal', 0.5);
    const numSamples = Math.max(pts.length * 5, 24);
    const exteriorCurvePts = [];

    for (let i = 0; i <= numSamples; i++) {
      if (MARGIN_STATE.isClosed && i === numSamples) break;
      const u = i / numSamples;
      const rawPt = baseCurve.getPointAt(u);
      const snapped = snap3DPointToCachedRoi(rawPt, norms[0] || new THREE.Vector3(0, 1, 0));
      const surfaceAlignedPt = rawPt.lerp(snapped.point, 0.35);
      const outVec = snapped.normal.clone().normalize();
      exteriorCurvePts.push(surfaceAlignedPt.addScaledVector(outVec, 0.14 * mm));
    }

    const finalCurve = new THREE.CatmullRomCurve3(exteriorCurvePts, MARGIN_STATE.isClosed, 'centripetal', 0.5);
    const tubeGeo = new THREE.TubeGeometry(finalCurve, numSamples * 2, 0.115 * mm, 8, MARGIN_STATE.isClosed);
    const tubeMesh = new THREE.Mesh(
      tubeGeo,
      MARGIN_STATE.isLocked ? matTubeLocked : matTubeEditing
    );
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
    const isSelected = (!MARGIN_STATE.isLocked && idx === MARGIN_STATE.activePointIdx);
    const isFirstPointTarget = (!MARGIN_STATE.isClosed && idx === 0 && count >= 3);
    m.material = MARGIN_STATE.isLocked
      ? matHandleLocked
      : (isFirstPointTarget ? matHandleFirst : (isSelected ? matHandleActive : matHandleNormal));
    m.scale.setScalar((isFirstPointTarget ? 1.55 : (isSelected ? 1.42 : 1.0)) * mm);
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

  const moveVec = new THREE.Vector3()
    .addScaledVector(camRight, dxScreen * stepMm)
    .addScaledVector(camUp, dyScreen * stepMm);

  const candidatePt = currentPt.clone().add(moveVec);
  const snapped = snap3DPointToCachedRoi(candidatePt, currentNorm);

  MARGIN_STATE.controlPoints[idx].copy(snapped.point);
  MARGIN_STATE.controlNormals[idx].copy(snapped.normal);

  // If user nudged the last point onto Point 1, auto-close loop!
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

  rebuildMargin3DObjects();
  syncTopDrawnMarginsBar();
  onMarginUpdatedLiveCallback();
}

function updateDpadHeaderUI() {
  if (!dpadTitleEl) return;
  const fdiLabel = MARGIN_STATE.selectedFdi ? `#${MARGIN_STATE.selectedFdi}` : 'Tooth';
  const totalPts = MARGIN_STATE.controlPoints.length;
  const ptLabel = `Pt ${MARGIN_STATE.activePointIdx + 1}/${totalPts}`;
  dpadTitleEl.textContent = `🦷 ${fdiLabel} • ${ptLabel}`;

  if (btnCloseLoop) {
    const showCloseBtn = (totalPts >= 3 && !MARGIN_STATE.isLocked);
    btnCloseLoop.classList.toggle('visible', showCloseBtn);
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
  MARGIN_STATE.controlPoints = [];
  MARGIN_STATE.controlNormals = [];
  MARGIN_STATE.savedMargins.clear();
  rebuildMargin3DObjects();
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
    btn.addEventListener('click', () => {
      const count = Number(btn.getAttribute('data-ptcount')) || 8;
      setMarginPointCount(count);
    });
  });

  document.getElementById('btn-add-pt')?.addEventListener('click', addControlPointAfterActive);
  document.getElementById('btn-del-pt')?.addEventListener('click', deleteActiveControlPoint);
  btnCloseLoop?.addEventListener('click', () => {
    if (MARGIN_STATE.isClosed) {
      MARGIN_STATE.isClosed = false;
      rebuildMargin3DObjects();
      updateDpadHeaderUI();
    } else {
      closeManualMarginLoop();
    }
  });

  // Collapse / Expand D-Pad Dock so user can minimize it to a 1-line bar anytime
  document.getElementById('btn-collapse-dpad')?.addEventListener('click', () => {
    dpadPanelEl?.classList.toggle('minimized');
  });

  document.getElementById('btn-delete-whole-margin')?.addEventListener('click', () => {
    if (MARGIN_STATE.selectedFdi) {
      deleteMarginByFdi(MARGIN_STATE.selectedFdi);
    }
  });

  document.getElementById('btn-close-fdi')?.addEventListener('click', () => {
    fdiPanelEl?.classList.remove('visible');
    if (!dpadPanelEl?.classList.contains('visible')) {
      btnMarginTool?.classList.remove('active');
    }
  });

  document.getElementById('dpad-prev')?.addEventListener('click', () => {
    setActiveControlPoint(MARGIN_STATE.activePointIdx - 1);
  });

  document.getElementById('dpad-next')?.addEventListener('click', () => {
    setActiveControlPoint(MARGIN_STATE.activePointIdx + 1);
  });

  document.getElementById('dpad-up')?.addEventListener('click', () => nudgeActivePoint(0, 1));
  document.getElementById('dpad-down')?.addEventListener('click', () => nudgeActivePoint(0, -1));
  document.getElementById('dpad-left')?.addEventListener('click', () => nudgeActivePoint(-1, 0));
  document.getElementById('dpad-right')?.addEventListener('click', () => nudgeActivePoint(1, 0));

  btnStepToggle?.addEventListener('click', () => {
    MARGIN_STATE.stepTierIdx = (MARGIN_STATE.stepTierIdx + 1) % NUDGE_STEPS.length;
    btnStepToggle.textContent = NUDGE_STEPS[MARGIN_STATE.stepTierIdx].label;
  });

  document.getElementById('btn-repick-margin')?.addEventListener('click', () => {
    if (!MARGIN_STATE.selectedFdi) {
      toggleFdiSelectorPanel(true);
      return;
    }
    selectFdiToothForMargin(MARGIN_STATE.selectedFdi);
  });

  btnLockMargin?.addEventListener('click', () => {
    if (MARGIN_STATE.controlPoints.length < 3) {
      showHintBanner('⚠️ Place at least 3 margin points before locking and building the crown!', true, 2200);
      return;
    }
    MARGIN_STATE.isClosed = true;
    MARGIN_STATE.isLocked = !MARGIN_STATE.isLocked;
    rebuildMargin3DObjects();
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
