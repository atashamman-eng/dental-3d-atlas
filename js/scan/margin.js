/* ==========================================================================
   Exocad Margin Line Module: 32-Tooth FDI Selector, 1-Click 8-Point
   Curvature Detector & Surface-Constrained D-Pad Micro-Editor
   ========================================================================== */

import * as THREE from 'three';
import { scene, camera, renderer, requestRender } from './viewer.js';

// Standard 32-Tooth FDI Arch Layout (16 Upper, 16 Lower)
const UPPER_RIGHT_FDI = [18, 17, 16, 15, 14, 13, 12, 11];
const UPPER_LEFT_FDI  = [21, 22, 23, 24, 25, 26, 27, 28];
const LOWER_RIGHT_FDI = [48, 47, 46, 45, 44, 43, 42, 41];
const LOWER_LEFT_FDI  = [31, 32, 33, 34, 35, 36, 37, 38];

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

// Margin Group in 3D Scene
const marginGroup = new THREE.Group();
marginGroup.name = 'ExocadMarginGroup';
scene.add(marginGroup);

// Shared Geometries & Materials for the 8 Control Spheres
const handleGeo = new THREE.SphereGeometry(0.26, 16, 16);
const matHandleNormal = new THREE.MeshBasicMaterial({ color: 0x00e676 });
const matHandleActive = new THREE.MeshBasicMaterial({ color: 0xffaa00 });
const matHandleLocked = new THREE.MeshBasicMaterial({ color: 0x00d2ff });

const matTubeEditing = new THREE.MeshStandardMaterial({
  color: 0x00f57a,
  emissive: 0x005522,
  emissiveIntensity: 0.45,
  roughness: 0.25,
  metalness: 0.1
});

const matTubeLocked = new THREE.MeshStandardMaterial({
  color: 0x00d2ff,
  emissive: 0x004466,
  emissiveIntensity: 0.45,
  roughness: 0.2,
  metalness: 0.15
});

export const MARGIN_STATE = {
  selectedFdi: null,
  awaitingSeedTap: false,
  isLocked: false,
  targetMesh: null,
  controlPoints: [],   // Array of 8 THREE.Vector3 in world space
  controlNormals: [],  // Array of 8 THREE.Vector3 surface normals
  handleMeshes: [],    // Array of 8 Sphere Meshes
  splineMesh: null,    // TubeMesh connecting the 8 points
  activePointIdx: 0,
  nudgeStepMm: 0.22    // Toggles between 0.22mm (Normal) and 0.08mm (Fine)
};

// DOM References
const fdiPanelEl = document.getElementById('fdi-panel');
const dpadPanelEl = document.getElementById('margin-dpad-panel');
const marginHintEl = document.getElementById('margin-hint-banner');
const dpadTitleEl = document.getElementById('dpad-title');
const btnStepToggle = document.getElementById('dpad-step');
const btnLockMargin = document.getElementById('btn-lock-margin');
const btnMarginTool = document.getElementById('btn-margin-tool');

let getActiveScanMeshFn = () => null;
let onOpenCallback = () => {};

function showHintBanner(text, visible = true) {
  if (!marginHintEl) return;
  marginHintEl.innerHTML = text;
  marginHintEl.classList.toggle('visible', visible);
}

/**
 * Builds the 32-tooth FDI Odontogram Grid inside #fdi-panel
 */
export function initMarginModule(getActiveMeshCallback, onPanelOpenCallback) {
  getActiveScanMeshFn = getActiveMeshCallback;
  onOpenCallback = onPanelOpenCallback;

  buildFdiArchGrid('fdi-upper-right', UPPER_RIGHT_FDI);
  buildFdiArchGrid('fdi-upper-left', UPPER_LEFT_FDI);
  buildFdiArchGrid('fdi-lower-right', LOWER_RIGHT_FDI);
  buildFdiArchGrid('fdi-lower-left', LOWER_LEFT_FDI);

  bindCanvasTapDetection();
  bindDpadControls();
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

export function toggleFdiSelectorPanel(forceState) {
  const mesh = getActiveScanMeshFn();
  if (!mesh) {
    showHintBanner('⚠️ Please load a 3D dental scan first!', true);
    setTimeout(() => showHintBanner('', false), 2400);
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

function selectFdiToothForMargin(fdi) {
  MARGIN_STATE.selectedFdi = fdi;
  MARGIN_STATE.isLocked = false;

  document.querySelectorAll('.fdi-tooth-btn').forEach(b => {
    b.classList.toggle('active', Number(b.getAttribute('data-fdi')) === fdi);
  });

  fdiPanelEl?.classList.remove('visible');
  MARGIN_STATE.awaitingSeedTap = true;
  btnMarginTool?.classList.add('active');

  showHintBanner(
    `🦷 <b>Tooth #${fdi}</b> selected — Tap directly on the tooth in the 3D scan to auto-detect its 8-point margin`,
    true
  );
}

/**
 * Distinguishes a quick single-finger tap on the 3D canvas from camera rotation/zoom
 */
function bindCanvasTapDetection() {
  const domEl = renderer.domElement;
  let downX = 0;
  let downY = 0;
  let downTime = 0;

  domEl.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    downX = e.clientX;
    downY = e.clientY;
    downTime = performance.now();
  });

  domEl.addEventListener('pointerup', (e) => {
    if (!e.isPrimary) return;
    const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
    const elapsed = performance.now() - downTime;

    if (dist > 7 || elapsed > 340) return;

    const rect = domEl.getBoundingClientRect();
    pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNDC, camera);

    // 1. Check if user tapped one of the existing 8 control point spheres
    if (MARGIN_STATE.handleMeshes.length > 0 && !MARGIN_STATE.awaitingSeedTap) {
      const handleHits = raycaster.intersectObjects(MARGIN_STATE.handleMeshes, false);
      if (handleHits.length > 0) {
        const hitIdx = handleHits[0].object.userData.pointIndex;
        if (typeof hitIdx === 'number') {
          setActiveControlPoint(hitIdx);
          dpadPanelEl?.classList.add('visible');
          return;
        }
      }
    }

    // 2. If awaiting seed tap on tooth, run 1-click 8-point radial curvature detection
    if (MARGIN_STATE.awaitingSeedTap) {
      const targetMesh = getActiveScanMeshFn();
      if (!targetMesh) return;

      const hits = raycaster.intersectObject(targetMesh, false);
      if (hits.length > 0) {
        MARGIN_STATE.awaitingSeedTap = false;
        MARGIN_STATE.targetMesh = targetMesh;
        generateEightPointMarginFromHit(targetMesh, hits[0]);
      }
    }
  });
}

/**
 * 1-Click Radial Curvature & Cervical Ledge Detector (Exocad-style 8-Point Loop)
 */
function generateEightPointMarginFromHit(mesh, hitInfo) {
  mesh.updateMatrixWorld(true);
  const geo = mesh.geometry;
  const posAttr = geo.attributes.position;
  const normAttr = geo.attributes.normal;

  const hitPoint = hitInfo.point.clone();

  // Determine occlusal axis based on selected FDI arch (Upper jaw crowns point -Y or +Y depending on scan orientation)
  // Estimate local tooth centroid & principal crown axis from vertices within 5.0 mm of tapped point
  const localVerts = [];
  const localNorms = [];
  const vTemp = new THREE.Vector3();
  const nTemp = new THREE.Vector3();
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);

  const searchRadius = 5.4;
  const searchRadiusSq = searchRadius * searchRadius;

  for (let i = 0; i < posAttr.count; i++) {
    vTemp.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
    if (vTemp.distanceToSquared(hitPoint) <= searchRadiusSq) {
      localVerts.push(vTemp.clone());
      if (normAttr) {
        nTemp.fromBufferAttribute(normAttr, i).applyMatrix3(normalMatrix).normalize();
      } else {
        nTemp.set(0, 1, 0);
      }
      localNorms.push(nTemp.clone());
    }
  }

  // Compute local tooth center in XZ and occlusal peak in Y
  const centroid = new THREE.Vector3();
  if (localVerts.length > 24) {
    localVerts.forEach(v => centroid.add(v));
    centroid.divideScalar(localVerts.length);
  } else {
    centroid.copy(hitPoint);
  }

  // Blend centroid X/Z with hitPoint X/Z so off-center taps still center well on the crown die
  const crownCenter = new THREE.Vector3(
    centroid.x * 0.65 + hitPoint.x * 0.35,
    centroid.y,
    centroid.z * 0.65 + hitPoint.z * 0.35
  );

  // Determine tooth size radius from FDI type (Molars ~4.2mm, Premolars ~3.2mm, Incisors/Canines ~2.9mm)
  const fdiDigit = MARGIN_STATE.selectedFdi ? (MARGIN_STATE.selectedFdi % 10) : 6;
  const nominalRadius = (fdiDigit >= 6) ? 3.8 : (fdiDigit >= 4 ? 3.1 : 2.7);
  const minR = nominalRadius * 0.52;
  const maxR = nominalRadius * 1.45;

  const detectedPoints = [];
  const detectedNormals = [];
  const NUM_POINTS = 8;

  for (let k = 0; k < NUM_POINTS; k++) {
    const angle = (k / NUM_POINTS) * Math.PI * 2;
    const dirX = Math.cos(angle);
    const dirZ = Math.sin(angle);

    let bestVertex = null;
    let bestNormal = null;
    let bestScore = -1e9;

    // Search vertices in this 45-degree angular wedge for maximum cervical curvature inflection
    for (let i = 0; i < localVerts.length; i++) {
      const v = localVerts[i];
      const dx = v.x - crownCenter.x;
      const dz = v.z - crownCenter.z;
      const r = Math.hypot(dx, dz);
      if (r < minR || r > maxR) continue;

      const vAngle = Math.atan2(dz, dx);
      let angleDiff = Math.abs(vAngle - angle);
      if (angleDiff > Math.PI) angleDiff = Math.PI * 2 - angleDiff;
      if (angleDiff > 0.36) continue; // Within +/- ~20 degrees of ray

      const n = localNorms[i];
      // Radial alignment of normal (axial wall normals point radially outward)
      const radialDot = (n.x * dirX + n.z * dirZ);
      // Cervical chamfer/margin ledge has strong mix of outward radial normal + vertical inflection
      const inflectionScore = Math.abs(n.y) * 1.4 + radialDot * 1.8;
      // Prefer radius near the outer perimeter ledge of the tooth preparation
      const radiusScore = -Math.abs(r - nominalRadius) * 0.85;
      // Keep vertical height coherent around the cervical third of the local patch
      const heightOffset = v.y - crownCenter.y;
      const heightScore = -Math.abs(heightOffset) * 0.45;

      const totalScore = inflectionScore + radiusScore + heightScore;
      if (totalScore > bestScore) {
        bestScore = totalScore;
        bestVertex = v;
        bestNormal = n;
      }
    }

    if (bestVertex) {
      detectedPoints.push(bestVertex.clone());
      detectedNormals.push(bestNormal.clone());
    } else {
      // Fallback: raycast radially inward/vertically onto the mesh at nominalRadius
      const fallbackPos = new THREE.Vector3(
        crownCenter.x + dirX * nominalRadius,
        hitPoint.y,
        crownCenter.z + dirZ * nominalRadius
      );
      const snapped = snapPointToMeshSurface(fallbackPos, hitInfo.face?.normal || new THREE.Vector3(0, 1, 0));
      detectedPoints.push(snapped.point);
      detectedNormals.push(snapped.normal);
    }
  }

  // Smooth extreme vertical jumps between adjacent 8 points & re-snap to exact triangle surface
  for (let k = 0; k < NUM_POINTS; k++) {
    const prevY = detectedPoints[(k + NUM_POINTS - 1) % NUM_POINTS].y;
    const nextY = detectedPoints[(k + 1) % NUM_POINTS].y;
    const avgNeighborY = 0.5 * (prevY + nextY);
    detectedPoints[k].y = detectedPoints[k].y * 0.65 + avgNeighborY * 0.35;

    const snapped = snapPointToMeshSurface(detectedPoints[k], detectedNormals[k]);
    detectedPoints[k].copy(snapped.point);
    detectedNormals[k].copy(snapped.normal);
  }

  MARGIN_STATE.controlPoints = detectedPoints;
  MARGIN_STATE.controlNormals = detectedNormals;
  MARGIN_STATE.activePointIdx = 0;
  MARGIN_STATE.isLocked = false;

  rebuildMargin3DObjects();
  updateDpadHeaderUI();
  showHintBanner('', false);
  dpadPanelEl?.classList.add('visible');
}

/**
 * Projects any candidate 3D point onto the nearest triangle of the active tooth scan mesh
 */
function snapPointToMeshSurface(candidatePoint, hintNormal) {
  const mesh = MARGIN_STATE.targetMesh || getActiveScanMeshFn();
  if (!mesh) {
    return { point: candidatePoint.clone(), normal: hintNormal.clone() };
  }

  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);

  // 1. Cast ray along camera view direction through candidatePoint
  const camForward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
  const rayOriginCam = candidatePoint.clone().addScaledVector(camForward, -6.0);
  raycaster.set(rayOriginCam, camForward);
  let hits = raycaster.intersectObject(mesh, false);

  // 2. Fallback: Cast ray along local surface normal
  if (hits.length === 0 && hintNormal && hintNormal.lengthSq() > 0.01) {
    const nDir = hintNormal.clone().normalize();
    const rayOriginNorm = candidatePoint.clone().addScaledVector(nDir, 4.0);
    raycaster.set(rayOriginNorm, nDir.clone().negate());
    hits = raycaster.intersectObject(mesh, false);
  }

  // 3. Fallback: Vertical occlusal raycast
  if (hits.length === 0) {
    const rayOriginTop = candidatePoint.clone().add(new THREE.Vector3(0, 8.0, 0));
    raycaster.set(rayOriginTop, new THREE.Vector3(0, -1, 0));
    hits = raycaster.intersectObject(mesh, false);
  }

  if (hits.length > 0) {
    // Pick the hit closest to candidatePoint
    let closestHit = hits[0];
    let minDist = closestHit.point.distanceToSquared(candidatePoint);
    for (let i = 1; i < hits.length; i++) {
      const d = hits[i].point.distanceToSquared(candidatePoint);
      if (d < minDist) {
        minDist = d;
        closestHit = hits[i];
      }
    }

    const worldNormal = closestHit.face
      ? closestHit.face.normal.clone().applyMatrix3(normalMatrix).normalize()
      : (hintNormal ? hintNormal.clone() : new THREE.Vector3(0, 1, 0));

    return {
      point: closestHit.point.clone(),
      normal: worldNormal
    };
  }

  return { point: candidatePoint.clone(), normal: hintNormal.clone() };
}

/**
 * Rebuilds the 8 control sphere handles and the closed neon-green Catmull-Rom spline tube
 */
export function rebuildMargin3DObjects() {
  // Clear old objects from marginGroup
  while (marginGroup.children.length > 0) {
    const child = marginGroup.children[0];
    marginGroup.remove(child);
    if (child.geometry && child.geometry !== handleGeo) {
      child.geometry.dispose();
    }
  }
  MARGIN_STATE.handleMeshes = [];
  MARGIN_STATE.splineMesh = null;

  const pts = MARGIN_STATE.controlPoints;
  const norms = MARGIN_STATE.controlNormals;
  if (pts.length < 3) {
    requestRender();
    return;
  }

  // 1. Build 8 Control Spheres
  pts.forEach((pt, idx) => {
    const isSelected = (!MARGIN_STATE.isLocked && idx === MARGIN_STATE.activePointIdx);
    const mat = MARGIN_STATE.isLocked
      ? matHandleLocked
      : (isSelected ? matHandleActive : matHandleNormal);

    const sphere = new THREE.Mesh(handleGeo, mat);
    const normalOffset = (norms[idx] || new THREE.Vector3(0, 1, 0)).clone().multiplyScalar(0.06);
    sphere.position.copy(pt).add(normalOffset);
    sphere.scale.setScalar(isSelected ? 1.38 : 1.0);
    sphere.userData.pointIndex = idx;
    marginGroup.add(sphere);
    MARGIN_STATE.handleMeshes.push(sphere);
  });

  // 2. Build Closed Catmull-Rom Spline Tube slightly offset along surface normals so it never clips inside the tooth
  const elevatedPts = pts.map((pt, idx) => {
    const n = norms[idx] || new THREE.Vector3(0, 1, 0);
    return pt.clone().addScaledVector(n, 0.08);
  });

  const curve = new THREE.CatmullRomCurve3(elevatedPts, true, 'centripetal', 0.5);
  const tubeGeo = new THREE.TubeGeometry(curve, 72, 0.11, 10, true);
  const tubeMesh = new THREE.Mesh(
    tubeGeo,
    MARGIN_STATE.isLocked ? matTubeLocked : matTubeEditing
  );
  marginGroup.add(tubeMesh);
  MARGIN_STATE.splineMesh = tubeMesh;

  requestRender();
}

function setActiveControlPoint(index) {
  const count = MARGIN_STATE.controlPoints.length;
  if (count === 0) return;
  MARGIN_STATE.activePointIdx = ((index % count) + count) % count;

  MARGIN_STATE.handleMeshes.forEach((m, idx) => {
    const isSelected = (!MARGIN_STATE.isLocked && idx === MARGIN_STATE.activePointIdx);
    m.material = MARGIN_STATE.isLocked
      ? matHandleLocked
      : (isSelected ? matHandleActive : matHandleNormal);
    m.scale.setScalar(isSelected ? 1.38 : 1.0);
  });

  updateDpadHeaderUI();
  requestRender();
}

/**
 * Nudges the currently active control point in screen-aligned Up/Down/Left/Right directions
 * and immediately snaps it back onto the 3D tooth mesh surface.
 */
function nudgeActivePoint(dxScreen, dyScreen) {
  if (MARGIN_STATE.isLocked || MARGIN_STATE.controlPoints.length === 0) return;

  const idx = MARGIN_STATE.activePointIdx;
  const currentPt = MARGIN_STATE.controlPoints[idx];
  const currentNorm = MARGIN_STATE.controlNormals[idx] || new THREE.Vector3(0, 1, 0);

  // Compute camera-aligned Right and Up vectors so D-Pad arrows match the user's exact view angle
  const camRight = new THREE.Vector3(1, 0, 0).applyQuaternion(camera.quaternion).normalize();
  const camUp = new THREE.Vector3(0, 1, 0).applyQuaternion(camera.quaternion).normalize();

  const moveVec = new THREE.Vector3()
    .addScaledVector(camRight, dxScreen * MARGIN_STATE.nudgeStepMm)
    .addScaledVector(camUp, dyScreen * MARGIN_STATE.nudgeStepMm);

  const candidatePt = currentPt.clone().add(moveVec);
  const snapped = snapPointToMeshSurface(candidatePt, currentNorm);

  MARGIN_STATE.controlPoints[idx].copy(snapped.point);
  MARGIN_STATE.controlNormals[idx].copy(snapped.normal);

  rebuildMargin3DObjects();
}

function updateDpadHeaderUI() {
  if (!dpadTitleEl) return;
  const fdiLabel = MARGIN_STATE.selectedFdi ? `FDI #${MARGIN_STATE.selectedFdi}` : 'Tooth';
  const ptLabel = `Pt ${MARGIN_STATE.activePointIdx + 1}/${MARGIN_STATE.controlPoints.length || 8}`;
  dpadTitleEl.textContent = `🦷 ${fdiLabel} • ${ptLabel}`;

  if (btnLockMargin) {
    btnLockMargin.textContent = MARGIN_STATE.isLocked ? '🔓 Unlock' : '✅ Lock Margin';
    btnLockMargin.classList.toggle('locked', MARGIN_STATE.isLocked);
  }
}

export function clearMarginLine() {
  MARGIN_STATE.awaitingSeedTap = false;
  MARGIN_STATE.isLocked = false;
  MARGIN_STATE.controlPoints = [];
  MARGIN_STATE.controlNormals = [];
  rebuildMargin3DObjects();
  showHintBanner('', false);
  dpadPanelEl?.classList.remove('visible');
  fdiPanelEl?.classList.remove('visible');
  btnMarginTool?.classList.remove('active');
}

function bindDpadControls() {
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
    if (MARGIN_STATE.nudgeStepMm > 0.15) {
      MARGIN_STATE.nudgeStepMm = 0.08;
      btnStepToggle.textContent = '0.08mm';
    } else {
      MARGIN_STATE.nudgeStepMm = 0.22;
      btnStepToggle.textContent = '0.22mm';
    }
  });

  document.getElementById('btn-repick-margin')?.addEventListener('click', () => {
    if (!MARGIN_STATE.selectedFdi) {
      toggleFdiSelectorPanel(true);
      return;
    }
    MARGIN_STATE.isLocked = false;
    MARGIN_STATE.awaitingSeedTap = true;
    dpadPanelEl?.classList.remove('visible');
    showHintBanner(
      `🦷 <b>Tooth #${MARGIN_STATE.selectedFdi}</b> — Tap on the tooth to re-place the 8 margin points`,
      true
    );
  });

  document.getElementById('btn-change-fdi')?.addEventListener('click', () => {
    dpadPanelEl?.classList.remove('visible');
    toggleFdiSelectorPanel(true);
  });

  btnLockMargin?.addEventListener('click', () => {
    MARGIN_STATE.isLocked = !MARGIN_STATE.isLocked;
    rebuildMargin3DObjects();
    updateDpadHeaderUI();
    if (MARGIN_STATE.isLocked) {
      showHintBanner(
        `✅ <b>Tooth #${MARGIN_STATE.selectedFdi} Margin Locked!</b> Ready for Crown CAD parameters.`,
        true
      );
      setTimeout(() => showHintBanner('', false), 2800);
    }
  });

  document.getElementById('btn-close-dpad')?.addEventListener('click', () => {
    dpadPanelEl?.classList.remove('visible');
    btnMarginTool?.classList.remove('active');
  });
}
