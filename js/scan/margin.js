/* ==========================================================================
   Exocad Computational Geometry Margin Engine (v36):
   1. Uphill Crown Dome Finder: Climbs from seed point P0 up the axial wall
      to locate the true 3D tooth crown center C_tooth & local occlusal axis U_up.
   2. 360° Polar Cervical Trellis (48 Sectors + Viterbi Dynamic Programming):
      Forces the margin loop to wrap 360° around the cervical neck of the tooth
      and strictly forbids entering the occlusal table (r < 0.58 * R0).
   3. Exterior Surface-Projected Spline: Projects all intermediate curve points
      onto the outer tooth mesh surface so the green line never dives inside the tooth.
   4. Dynamic Control Point Count (6/8/10/12/16) + Add Point (+Pt) & Delete Point (-Pt).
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

const handleGeo = new THREE.SphereGeometry(0.28, 18, 18);
const matHandleNormal = new THREE.MeshBasicMaterial({ color: 0x00e676 });
const matHandleActive = new THREE.MeshBasicMaterial({ color: 0xffaa00 });
const matHandleLocked = new THREE.MeshBasicMaterial({ color: 0x00d2ff });

const matTubeEditing = new THREE.MeshStandardMaterial({
  color: 0x00f57a,
  emissive: 0x005522,
  emissiveIntensity: 0.5,
  roughness: 0.22,
  metalness: 0.1
});

const matTubeLocked = new THREE.MeshStandardMaterial({
  color: 0x00d2ff,
  emissive: 0x004466,
  emissiveIntensity: 0.5,
  roughness: 0.2,
  metalness: 0.15
});

const NUDGE_STEPS = [
  { label: '50 (0.5)', mm: 0.50 },
  { label: '20 (0.2)', mm: 0.20 },
  { label: '5 (0.05)', mm: 0.05 }
];

export const MARGIN_STATE = {
  selectedFdi: null,
  desiredPointCount: 8,   // User-selectable initial control point count (6, 8, 10, 12, 16...)
  awaitingSeedTap: false,
  mobileAimEnabled: false,
  isSubgingival: false,
  isLocked: false,
  targetMesh: null,
  mmScale: 1.0,
  toothFrame: null,       // { center: Vector3, upAxis: Vector3, t1: Vector3, t2: Vector3, radius: number }
  roiData: null,          // Cached local vertices, normals, curvatures & 48-sector loop
  controlPoints: [],      // N THREE.Vector3 control points in world space
  controlNormals: [],     // N THREE.Vector3 normals
  handleMeshes: [],
  splineMesh: null,
  activePointIdx: 0,
  stepTierIdx: 1          // Default: 20 (0.2mm)
};

// DOM Elements
const fdiPanelEl = document.getElementById('fdi-panel');
const dpadPanelEl = document.getElementById('margin-dpad-panel');
const marginHintEl = document.getElementById('margin-hint-banner');
const dpadTitleEl = document.getElementById('dpad-title');
const btnStepToggle = document.getElementById('dpad-step');
const btnPolarityToggle = document.getElementById('btn-curvature-polarity');
const btnLockMargin = document.getElementById('btn-lock-margin');
const btnMarginTool = document.getElementById('btn-margin-tool');
const btnMobileAim = document.getElementById('btn-mobile-aim');
const aimOverlayEl = document.getElementById('aim-crosshair-overlay');
const btnConfirmAim = document.getElementById('btn-confirm-aim');

let getActiveScanMeshFn = () => null;
let onOpenCallback = () => {};

function showHintBanner(text, visible = true) {
  if (!marginHintEl) return;
  marginHintEl.innerHTML = text;
  marginHintEl.classList.toggle('visible', visible);
}

export function initMarginModule(getActiveMeshCallback, onPanelOpenCallback) {
  getActiveScanMeshFn = getActiveMeshCallback;
  onOpenCallback = onPanelOpenCallback;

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

function syncAimUI() {
  btnMobileAim?.classList.toggle('active', MARGIN_STATE.mobileAimEnabled);
  aimOverlayEl?.classList.toggle('visible', MARGIN_STATE.mobileAimEnabled);

  const showConfirmBtn = MARGIN_STATE.mobileAimEnabled && (
    MARGIN_STATE.awaitingSeedTap ||
    (MARGIN_STATE.controlPoints.length > 0 && !MARGIN_STATE.isLocked)
  );
  btnConfirmAim?.classList.toggle('visible', showConfirmBtn);

  if (btnConfirmAim) {
    if (MARGIN_STATE.awaitingSeedTap || MARGIN_STATE.controlPoints.length === 0) {
      btnConfirmAim.textContent = '🎯 Set Seed Point (P₀) Here';
    } else {
      btnConfirmAim.textContent = `🎯 Snap Pt ${MARGIN_STATE.activePointIdx + 1} to Center`;
    }
  }
}

export function toggleMobileAimMode(forceState) {
  MARGIN_STATE.mobileAimEnabled = typeof forceState === 'boolean'
    ? forceState
    : !MARGIN_STATE.mobileAimEnabled;

  if (MARGIN_STATE.mobileAimEnabled && !MARGIN_STATE.selectedFdi && MARGIN_STATE.controlPoints.length === 0) {
    MARGIN_STATE.selectedFdi = 48;
    MARGIN_STATE.awaitingSeedTap = true;
    showHintBanner(
      '📱 <b>Mobile Aim Active</b> — Align the tooth margin edge under the center crosshair (+) and tap <b>🎯 Set Seed Point</b>',
      true
    );
  }
  syncAimUI();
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
  syncAimUI();

  const aimNote = MARGIN_STATE.mobileAimEnabled
    ? 'Align the margin edge under the center crosshair (+) and tap <b>🎯 Set Seed Point</b>.'
    : 'Tap a point (P₀) on the cervical margin edge of the tooth (or use <b>📱 Aim</b>).';

  showHintBanner(
    `🦷 <b>Tooth #${fdi} (${MARGIN_STATE.desiredPointCount} Pts)</b> — ${aimNote}`,
    true
  );
}

function computeMeshMmScale(mesh) {
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const size = mesh.geometry.boundingBox.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 60;
  if (maxDim >= 18 && maxDim <= 180) return 1.0;
  return maxDim / 65.0;
}

/**
 * Handles direct finger/mouse dragging of control spheres + single tap for seed point P0
 */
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
    const targetMesh = MARGIN_STATE.targetMesh || getActiveScanMeshFn();
    if (!targetMesh) return;

    updatePointerNDC(e.clientX, e.clientY);
    const hits = raycaster.intersectObject(targetMesh, false);
    if (hits.length > 0) {
      const hit = hits[0];
      const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
      const worldNormal = hit.face
        ? hit.face.normal.clone().applyMatrix3(normalMatrix).normalize()
        : new THREE.Vector3(0, 1, 0);

      MARGIN_STATE.controlPoints[draggingHandleIdx].copy(hit.point);
      MARGIN_STATE.controlNormals[draggingHandleIdx].copy(worldNormal);
      rebuildMargin3DObjects(false);
    }
  }, true);

  const finishDragOrTap = (e) => {
    if (draggingHandleIdx !== -1) {
      draggingHandleIdx = -1;
      controls.enabled = true;
      rebuildMargin3DObjects(true);
      return;
    }

    if (!e.isPrimary) return;
    const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
    const elapsed = performance.now() - downTime;
    if (dist > 8 || elapsed > 360) return;

    updatePointerNDC(e.clientX, e.clientY);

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

    if (MARGIN_STATE.awaitingSeedTap) {
      const targetMesh = getActiveScanMeshFn();
      if (!targetMesh) return;
      const hits = raycaster.intersectObject(targetMesh, false);
      if (hits.length > 0) {
        executeSeedHitMarginDetection(targetMesh, hits[0]);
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

function confirmCenterCrosshairPoint() {
  const targetMesh = MARGIN_STATE.targetMesh || getActiveScanMeshFn();
  if (!targetMesh) {
    showHintBanner('⚠️ Please load a 3D dental scan first!', true);
    return;
  }

  pointerNDC.set(0, 0);
  raycaster.setFromCamera(pointerNDC, camera);
  const hits = raycaster.intersectObject(targetMesh, false);

  if (hits.length === 0) {
    showHintBanner('⚠️ Crosshair (+) is not over the scan! Pan/Zoom the tooth under the center dot.', true);
    setTimeout(() => showHintBanner('', false), 2500);
    return;
  }

  if (MARGIN_STATE.awaitingSeedTap || MARGIN_STATE.controlPoints.length === 0) {
    executeSeedHitMarginDetection(targetMesh, hits[0]);
  } else if (!MARGIN_STATE.isLocked) {
    const idx = MARGIN_STATE.activePointIdx;
    const normalMatrix = new THREE.Matrix3().getNormalMatrix(targetMesh.matrixWorld);
    const worldNormal = hits[0].face
      ? hits[0].face.normal.clone().applyMatrix3(normalMatrix).normalize()
      : new THREE.Vector3(0, 1, 0);

    MARGIN_STATE.controlPoints[idx].copy(hits[0].point);
    MARGIN_STATE.controlNormals[idx].copy(worldNormal);
    rebuildMargin3DObjects(true);
  }
}

function executeSeedHitMarginDetection(targetMesh, hitInfo) {
  MARGIN_STATE.awaitingSeedTap = false;
  MARGIN_STATE.targetMesh = targetMesh;
  MARGIN_STATE.mmScale = computeMeshMmScale(targetMesh);

  buildCervicalPerimeterMarginFromSeed(targetMesh, hitInfo);
  syncAimUI();
}

/* ==========================================================================
   360° CERVICAL PERIMETER MARGIN DETECTOR (Never climbs onto occlusal table!):
   1. Determines local occlusal axis U_up & orthonormal horizontal plane (T1, T2).
   2. Climbs uphill from seed point P0 to find the true 3D tooth crown center C_tooth.
   3. Builds a 48-sector 360° Polar Cervical Trellis around C_tooth that strictly
      excludes the occlusal cap (r < 0.58 * R0) and follows the cervical groove.
   ========================================================================== */

function buildCervicalPerimeterMarginFromSeed(mesh, hitInfo) {
  mesh.updateMatrixWorld(true);
  const geo = mesh.geometry;
  const posAttr = geo.attributes.position;
  const normAttr = geo.attributes.normal;
  const mm = MARGIN_STATE.mmScale;

  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const seedPoint = hitInfo.point.clone();
  const seedNormal = hitInfo.face
    ? hitInfo.face.normal.clone().applyMatrix3(normalMatrix).normalize()
    : new THREE.Vector3(0, 1, 0);

  // Nominal radius based on FDI tooth type (Molars ~4.1mm, Premolars ~3.25mm, Anteriors ~2.8mm)
  const fdiDigit = MARGIN_STATE.selectedFdi ? (MARGIN_STATE.selectedFdi % 10) : 6;
  const nominalRadius = ((fdiDigit >= 6) ? 4.1 : (fdiDigit >= 4 ? 3.25 : 2.8)) * mm;

  // 1. Gather vertices within 9.5mm of seedPoint P0
  const searchRadius = nominalRadius * 2.45;
  const searchRadiusSq = searchRadius * searchRadius;

  const roiVerts = [];
  const roiNorms = [];
  const vTemp = new THREE.Vector3();
  const nTemp = new THREE.Vector3();

  const camDirFromSeed = camera.position.clone().sub(seedPoint).normalize();
  const avgPatchNormal = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i++) {
    vTemp.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
    const dSq = vTemp.distanceToSquared(seedPoint);
    if (dSq <= searchRadiusSq) {
      roiVerts.push(vTemp.clone());
      if (normAttr) {
        nTemp.fromBufferAttribute(normAttr, i).applyMatrix3(normalMatrix).normalize();
      } else {
        nTemp.copy(seedNormal);
      }
      roiNorms.push(nTemp.clone());
      if (dSq <= (nominalRadius * 1.4) ** 2) {
        avgPatchNormal.add(nTemp);
      }
    }
  }

  if (roiVerts.length < 30) return;

  // 2. Establish true occlusal "Up" axis U_up of the tooth (oriented toward the camera/exterior)
  if (avgPatchNormal.lengthSq() < 1e-4) {
    avgPatchNormal.copy(seedNormal);
  } else {
    avgPatchNormal.normalize();
  }
  if (avgPatchNormal.dot(camDirFromSeed) < 0) {
    avgPatchNormal.negate();
  }
  // Blend patch normal with camera view axis so looking down at the arch always defines a clean occlusal axis
  const upAxis = avgPatchNormal.clone().multiplyScalar(0.65).addScaledVector(camDirFromSeed, 0.35).normalize();

  // Build orthonormal tangent basis (t1, t2) perpendicular to upAxis
  const refVec = Math.abs(upAxis.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(refVec, upAxis).normalize();
  const t2 = new THREE.Vector3().crossVectors(upAxis, t1).normalize();

  // 3. Uphill Crown Dome Finder: Find the direction from margin point P0 toward the elevated tooth crown center!
  // Since P0 is on the cervical margin (collar of the tooth), the tooth crown rises UPWARD (h > 0) along upAxis
  // on one side of P0!
  let uphillDir2D = new THREE.Vector2(0, 0);
  for (let i = 0; i < roiVerts.length; i++) {
    const rel = roiVerts[i].clone().sub(seedPoint);
    const h = rel.dot(upAxis);
    const x2d = rel.dot(t1);
    const y2d = rel.dot(t2);
    const r2d = Math.hypot(x2d, y2d);

    // Vertices that are 0.8..5.2mm away and elevated (+0.35mm to +5.0mm above P0) belong to the tooth crown dome!
    if (r2d >= 0.6 * mm && r2d <= nominalRadius * 1.45 && h > 0.30 * mm && h < nominalRadius * 1.6) {
      const weight = (h * h) * Math.exp(-(r2d * r2d) / (2 * (nominalRadius * 0.85) ** 2));
      uphillDir2D.x += (x2d / r2d) * weight;
      uphillDir2D.y += (y2d / r2d) * weight;
    }
  }

  // Fallback if user tapped directly on top of the flat occlusal center instead of the margin edge
  let tappedOnMarginEdge = true;
  if (uphillDir2D.lengthSq() < 1e-6) {
    // Use inward horizontal component of seedNormal
    const nx = -seedNormal.dot(t1);
    const ny = -seedNormal.dot(t2);
    if (Math.hypot(nx, ny) > 0.15) {
      uphillDir2D.set(nx, ny).normalize();
    } else {
      tappedOnMarginEdge = false;
    }
  } else {
    uphillDir2D.normalize();
  }

  // Initial crown center C_tooth sits nominalRadius inward along uphillDir2D from P0
  const crownCenter = seedPoint.clone();
  if (tappedOnMarginEdge) {
    crownCenter
      .addScaledVector(t1, uphillDir2D.x * nominalRadius * 0.92)
      .addScaledVector(t2, uphillDir2D.y * nominalRadius * 0.92);

    // Refine crownCenter to the height-weighted 2D centroid of the crown dome around this initial center
    let sumX = 0, sumY = 0, sumW = 0;
    for (let i = 0; i < roiVerts.length; i++) {
      const relC = roiVerts[i].clone().sub(crownCenter);
      const cx = relC.dot(t1);
      const cy = relC.dot(t2);
      const distC = Math.hypot(cx, cy);
      const hFromSeed = roiVerts[i].clone().sub(seedPoint).dot(upAxis);

      if (distC <= nominalRadius * 0.85 && hFromSeed > 0.25 * mm) {
        const w = (hFromSeed + 0.5 * mm) ** 2;
        sumX += cx * w;
        sumY += cy * w;
        sumW += w;
      }
    }
    if (sumW > 0) {
      crownCenter
        .addScaledVector(t1, (sumX / sumW) * 0.65)
        .addScaledVector(t2, (sumY / sumW) * 0.65);
    }
  }

  // Keep crownCenter's reference height at seedPoint's cervical plane
  const centerHeightOffset = crownCenter.clone().sub(seedPoint).dot(upAxis);
  crownCenter.addScaledVector(upAxis, -centerHeightOffset);

  // Measure actual radial distance R0 from crownCenter to seedPoint P0 in the (t1, t2) plane
  const seedRel = seedPoint.clone().sub(crownCenter);
  const seedX = seedRel.dot(t1);
  const seedY2D = seedRel.dot(t2);
  let R0 = Math.hypot(seedX, seedY2D);

  if (R0 < nominalRadius * 0.55) {
    R0 = nominalRadius;
  }
  const seedAngle = Math.atan2(seedY2D, seedX);

  MARGIN_STATE.toothFrame = {
    center: crownCenter.clone(),
    upAxis: upAxis.clone(),
    t1: t1.clone(),
    t2: t2.clone(),
    radius: R0,
    seedAngle
  };

  // Cache local cylindrical coordinates (r, theta, h) for every ROI vertex around crownCenter
  const vertR = new Float32Array(roiVerts.length);
  const vertTheta = new Float32Array(roiVerts.length);
  const vertH = new Float32Array(roiVerts.length);
  const vertCreaseScore = new Float32Array(roiVerts.length);

  for (let i = 0; i < roiVerts.length; i++) {
    const rel = roiVerts[i].clone().sub(crownCenter);
    const x = rel.dot(t1);
    const y = rel.dot(t2);
    const h = rel.dot(upAxis);
    const r = Math.hypot(x, y);

    let ang = Math.atan2(y, x) - seedAngle;
    while (ang < 0) ang += Math.PI * 2;
    while (ang >= Math.PI * 2) ang -= Math.PI * 2;

    vertR[i] = r;
    vertTheta[i] = ang; // [0, 2*PI) around the tooth perimeter starting at P0 (ang = 0)
    vertH[i] = h;

    // Margin Crease Feature Score:
    // At the cervical margin, the surface normal has a strong radial outward component AND transitions
    // toward the gingival shelf (unlike the flat top of the tooth where n . upAxis ~ 1.0)
    const n = roiNorms[i];
    const radialUnitX = r > 1e-4 ? x / r : 1;
    const radialUnitY = r > 1e-4 ? y / r : 0;
    const nRadial = n.dot(t1) * radialUnitX + n.dot(t2) * radialUnitY;
    const nUp = n.dot(upAxis);

    // Penalize flat occlusal top (nUp > 0.85), reward cervical collar inflection
    const collarInflection = (1.0 - Math.abs(nUp - 0.42)) * 1.6 + Math.max(0, nRadial) * 1.8;
    vertCreaseScore[i] = collarInflection;
  }

  MARGIN_STATE.roiData = {
    roiVerts,
    roiNorms,
    vertR,
    vertTheta,
    vertH,
    vertCreaseScore,
    seedPoint: seedPoint.clone(),
    seedNormal: seedNormal.clone()
  };

  solve360CervicalTrellisAndSamplePoints();
}

/**
 * Solves a 48-Sector 360° Polar Viterbi Trellis around C_tooth starting and ending at P0.
 * Strictly forbids entering the occlusal interior (r < 0.62 * R0) so the margin ALWAYS
 * wraps around the outside neck of the tooth (دور تا دور دندان).
 */
function solve360CervicalTrellisAndSamplePoints() {
  const roi = MARGIN_STATE.roiData;
  const frame = MARGIN_STATE.toothFrame;
  if (!roi || !frame) return;

  const { roiVerts, roiNorms, vertR, vertTheta, vertH, vertCreaseScore, seedPoint, seedNormal } = roi;
  const { center, upAxis, t1, t2, radius: R0, seedAngle } = frame;
  const mm = MARGIN_STATE.mmScale;

  const NUM_SECTORS = 48;
  const sectorStep = (Math.PI * 2) / NUM_SECTORS;
  const minCervicalR = R0 * 0.62; // HARD GUARD: Never enter the occlusal table interior!
  const maxCervicalR = R0 * 1.52;
  const maxCervicalH = 1.45 * mm; // HARD GUARD: Never climb onto high occlusal cusps!
  const minCervicalH = -2.60 * mm;

  // Group candidate cervical vertices into each of the 48 polar sectors around the tooth
  const sectors = Array.from({ length: NUM_SECTORS }, () => []);

  // Sector 0 is pinned to the user's exact Seed Point P0
  sectors[0].push({
    pos: seedPoint.clone(),
    norm: seedNormal.clone(),
    r: R0,
    h: 0,
    vertexCost: 0
  });

  for (let s = 1; s < NUM_SECTORS; s++) {
    const targetAng = s * sectorStep;
    const candidates = [];

    for (let i = 0; i < roiVerts.length; i++) {
      const r = vertR[i];
      const h = vertH[i];
      if (r < minCervicalR || r > maxCervicalR) continue;
      if (h < minCervicalH || h > maxCervicalH) continue;

      let dAng = Math.abs(vertTheta[i] - targetAng);
      if (dAng > Math.PI) dAng = Math.PI * 2 - dAng;
      if (dAng > sectorStep * 0.85) continue;

      // Subgingival prefers slightly lower sulcus height (h ~ -0.35mm), Supragingival prefers ledge (h ~ 0mm)
      const targetH = MARGIN_STATE.isSubgingival ? -0.35 * mm : 0.0;
      const hPenalty = ((h - targetH) / mm) ** 2;
      const rPenalty = ((r - R0) / (R0 * 0.45)) ** 2;
      const creaseBonus = vertCreaseScore[i];

      const vertexCost = hPenalty * 1.35 + rPenalty * 1.15 - creaseBonus * 0.95;
      candidates.push({
        pos: roiVerts[i],
        norm: roiNorms[i],
        r,
        h,
        vertexCost
      });
    }

    // Keep top 18 lowest-cost candidates in this sector for ultra-fast Viterbi DP
    if (candidates.length > 18) {
      candidates.sort((a, b) => a.vertexCost - b.vertexCost);
      candidates.length = 18;
    } else if (candidates.length === 0) {
      // Fallback point on the tooth perimeter at angle targetAng snapped to mesh
      const worldAng = seedAngle + targetAng;
      const dir2DX = Math.cos(worldAng);
      const dir2DY = Math.sin(worldAng);
      const fallbackPos = center.clone()
        .addScaledVector(t1, dir2DX * R0)
        .addScaledVector(t2, dir2DY * R0);
      const radialOut = t1.clone().multiplyScalar(dir2DX).addScaledVector(t2, dir2DY).normalize();
      const snapped = snapPointToToothPerimeter(fallbackPos, radialOut);
      candidates.push({
        pos: snapped.point,
        norm: snapped.normal,
        r: R0,
        h: 0,
        vertexCost: 0.5
      });
    }

    sectors[s] = candidates;
  }

  // Viterbi Dynamic Programming from Sector 0 -> 1 -> ... -> 47 -> back to Sector 0 (P0)
  const dpCost = sectors.map(sec => new Float32Array(sec.length).fill(Infinity));
  const dpParent = sectors.map(sec => new Int32Array(sec.length).fill(-1));
  dpCost[0][0] = 0;

  for (let s = 1; s < NUM_SECTORS; s++) {
    const prevSec = sectors[s - 1];
    const currSec = sectors[s];

    for (let j = 0; j < currSec.length; j++) {
      const cNode = currSec[j];
      let bestPrevIdx = 0;
      let bestCost = Infinity;

      for (let i = 0; i < prevSec.length; i++) {
        const pNode = prevSec[i];
        const d3Sq = cNode.pos.distanceToSquared(pNode.pos) / (mm * mm);
        const dhSq = ((cNode.h - pNode.h) / mm) ** 2;
        const drSq = ((cNode.r - pNode.r) / mm) ** 2;

        // Smoothness transition cost prevents jagged jumps between adjacent angular slices
        const transCost = d3Sq * 0.9 + dhSq * 2.8 + drSq * 1.6;
        const total = dpCost[s - 1][i] + transCost + cNode.vertexCost;
        if (total < bestCost) {
          bestCost = total;
          bestPrevIdx = i;
        }
      }

      dpCost[s][j] = bestCost;
      dpParent[s][j] = bestPrevIdx;
    }
  }

  // Close the loop from Sector 47 back to Sector 0 (P0)
  const lastSec = sectors[NUM_SECTORS - 1];
  let bestLastIdx = 0;
  let bestLoopCost = Infinity;
  for (let i = 0; i < lastSec.length; i++) {
    const lNode = lastSec[i];
    const closeDistSq = lNode.pos.distanceToSquared(seedPoint) / (mm * mm);
    const closeDhSq = (lNode.h / mm) ** 2;
    const total = dpCost[NUM_SECTORS - 1][i] + closeDistSq * 1.2 + closeDhSq * 2.8;
    if (total < bestLoopCost) {
      bestLoopCost = total;
      bestLastIdx = i;
    }
  }

  // Backtrack to extract the 48-sector closed cervical loop
  const rawLoop = new Array(NUM_SECTORS);
  let currIdx = bestLastIdx;
  for (let s = NUM_SECTORS - 1; s >= 0; s--) {
    rawLoop[s] = {
      pos: sectors[s][currIdx].pos.clone(),
      norm: sectors[s][currIdx].norm.clone()
    };
    currIdx = dpParent[s][currIdx];
    if (currIdx < 0) currIdx = 0;
  }

  // Apply 3 passes of Active Contour (Snake) cyclic smoothing (keeping Sector 0 = P0 pinned)
  // and re-snap every sector vertex onto the outer mesh surface
  for (let pass = 0; pass < 3; pass++) {
    const nextPositions = rawLoop.map(item => item.pos.clone());
    for (let s = 1; s < NUM_SECTORS; s++) {
      const prev = rawLoop[(s + NUM_SECTORS - 1) % NUM_SECTORS].pos;
      const curr = rawLoop[s].pos;
      const next = rawLoop[(s + 1) % NUM_SECTORS].pos;
      nextPositions[s].set(
        curr.x * 0.50 + (prev.x + next.x) * 0.25,
        curr.y * 0.50 + (prev.y + next.y) * 0.25,
        curr.z * 0.50 + (prev.z + next.z) * 0.25
      );
    }
    for (let s = 1; s < NUM_SECTORS; s++) {
      const rel = nextPositions[s].clone().sub(center);
      const radialOut = t1.clone().multiplyScalar(rel.dot(t1)).addScaledVector(t2, rel.dot(t2)).normalize();
      const snapped = snapPointToToothPerimeter(nextPositions[s], radialOut);
      rawLoop[s].pos.copy(snapped.point);
      rawLoop[s].norm.copy(snapped.normal);
    }
  }

  roi.cervicalLoop48 = rawLoop;
  sampleControlPointsFromCervicalLoop(MARGIN_STATE.desiredPointCount);
}

/**
 * Samples `count` equidistant control points around the 360° cervical loop
 */
function sampleControlPointsFromCervicalLoop(count) {
  const roi = MARGIN_STATE.roiData;
  if (!roi || !roi.cervicalLoop48) return;

  const loop = roi.cervicalLoop48;
  const M = loop.length;

  const controlPts = [];
  const controlNorms = [];

  for (let k = 0; k < count; k++) {
    const exactFloatIdx = (k / count) * M;
    const idx0 = Math.floor(exactFloatIdx) % M;
    const idx1 = (idx0 + 1) % M;
    const frac = exactFloatIdx - Math.floor(exactFloatIdx);

    const pt = loop[idx0].pos.clone().lerp(loop[idx1].pos, frac);
    const norm = loop[idx0].norm.clone().lerp(loop[idx1].norm, frac).normalize();

    if (k > 0 && MARGIN_STATE.toothFrame) {
      const { center, t1, t2 } = MARGIN_STATE.toothFrame;
      const rel = pt.clone().sub(center);
      const radialOut = t1.clone().multiplyScalar(rel.dot(t1)).addScaledVector(t2, rel.dot(t2)).normalize();
      const snapped = snapPointToToothPerimeter(pt, radialOut);
      controlPts.push(snapped.point);
      controlNorms.push(snapped.normal);
    } else {
      controlPts.push(pt);
      controlNorms.push(norm);
    }
  }

  MARGIN_STATE.controlPoints = controlPts;
  MARGIN_STATE.controlNormals = controlNorms;
  MARGIN_STATE.activePointIdx = 0;
  MARGIN_STATE.isLocked = false;

  rebuildMargin3DObjects(true);
  updateDpadHeaderUI();
  showHintBanner('', false);
  dpadPanelEl?.classList.add('visible');
}

/**
 * Resamples the existing user-edited margin curve to a new point count `newCount`
 */
export function setMarginPointCount(newCount) {
  const clampedCount = Math.max(4, Math.min(24, Number(newCount) || 8));
  MARGIN_STATE.desiredPointCount = clampedCount;

  document.querySelectorAll('.pt-preset-btn').forEach(btn => {
    btn.classList.toggle('active', Number(btn.getAttribute('data-ptcount')) === clampedCount);
  });

  if (MARGIN_STATE.controlPoints.length >= 3 && !MARGIN_STATE.isLocked) {
    // Resample directly from the current closed spline curve so user edits are preserved!
    const currentCurve = new THREE.CatmullRomCurve3(MARGIN_STATE.controlPoints, true, 'centripetal', 0.5);
    const newPts = [];
    const newNorms = [];

    for (let k = 0; k < clampedCount; k++) {
      const u = k / clampedCount;
      const pt = currentCurve.getPointAt(u);
      const snapped = snapPointToMeshSurface(pt, MARGIN_STATE.controlNormals[0] || new THREE.Vector3(0, 1, 0));
      newPts.push(snapped.point);
      newNorms.push(snapped.normal);
    }

    MARGIN_STATE.controlPoints = newPts;
    MARGIN_STATE.controlNormals = newNorms;
    MARGIN_STATE.activePointIdx = 0;
    rebuildMargin3DObjects(true);
    updateDpadHeaderUI();
  }
}

/**
 * Inserts a new control point right after the currently active point (`➕ Add Pt`)
 */
export function addControlPointAfterActive() {
  if (MARGIN_STATE.isLocked || MARGIN_STATE.controlPoints.length < 3) return;

  const N = MARGIN_STATE.controlPoints.length;
  const idx = MARGIN_STATE.activePointIdx;
  const nextIdx = (idx + 1) % N;

  // Use the Catmull-Rom curve midpoint between Pt[idx] and Pt[nextIdx] and snap it onto the tooth surface
  const curve = new THREE.CatmullRomCurve3(MARGIN_STATE.controlPoints, true, 'centripetal', 0.5);
  const midU = ((idx + 0.5) / N) % 1.0;
  const candidateMid = curve.getPointAt(midU);
  const avgNorm = MARGIN_STATE.controlNormals[idx].clone()
    .add(MARGIN_STATE.controlNormals[nextIdx])
    .normalize();

  const snapped = snapPointToMeshSurface(candidateMid, avgNorm);

  MARGIN_STATE.controlPoints.splice(idx + 1, 0, snapped.point);
  MARGIN_STATE.controlNormals.splice(idx + 1, 0, snapped.normal);
  MARGIN_STATE.desiredPointCount = MARGIN_STATE.controlPoints.length;

  setActiveControlPoint(idx + 1);
  rebuildMargin3DObjects(true);
}

/**
 * Deletes the currently selected control point (`🗑️ Del Pt`)
 */
export function deleteActiveControlPoint() {
  if (MARGIN_STATE.isLocked) return;
  const N = MARGIN_STATE.controlPoints.length;
  if (N <= 3) {
    showHintBanner('⚠️ A closed margin loop requires at least 3 points!', true);
    setTimeout(() => showHintBanner('', false), 2000);
    return;
  }

  const idx = MARGIN_STATE.activePointIdx;
  MARGIN_STATE.controlPoints.splice(idx, 1);
  MARGIN_STATE.controlNormals.splice(idx, 1);
  MARGIN_STATE.desiredPointCount = MARGIN_STATE.controlPoints.length;

  const nextActive = idx >= MARGIN_STATE.controlPoints.length ? 0 : idx;
  setActiveControlPoint(nextActive);
  rebuildMargin3DObjects(true);
}

/**
 * Raycasts from outside the tooth perimeter radially inward toward C_tooth
 * so points always snap to the OUTER axial/cervical wall and never get buried inside the mesh.
 */
function snapPointToToothPerimeter(candidatePoint, radialOutDir) {
  const mesh = MARGIN_STATE.targetMesh || getActiveScanMeshFn();
  if (!mesh) {
    return { point: candidatePoint.clone(), normal: radialOutDir.clone() };
  }

  const mm = MARGIN_STATE.mmScale || 1.0;
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const outDir = radialOutDir.clone().normalize();

  // Cast ray from 3.5mm outside the tooth wall radially inward
  const rayOrigin = candidatePoint.clone().addScaledVector(outDir, 3.5 * mm);
  raycaster.set(rayOrigin, outDir.clone().negate());
  let hits = raycaster.intersectObject(mesh, false);

  if (hits.length === 0) {
    return snapPointToMeshSurface(candidatePoint, outDir);
  }

  let bestHit = hits[0];
  let minD = bestHit.point.distanceToSquared(candidatePoint);
  for (let i = 1; i < hits.length; i++) {
    const d = hits[i].point.distanceToSquared(candidatePoint);
    if (d < minD) {
      minD = d;
      bestHit = hits[i];
    }
  }

  const worldNormal = bestHit.face
    ? bestHit.face.normal.clone().applyMatrix3(normalMatrix).normalize()
    : outDir;

  return {
    point: bestHit.point.clone(),
    normal: worldNormal
  };
}

function snapPointToMeshSurface(candidatePoint, hintNormal) {
  const mesh = MARGIN_STATE.targetMesh || getActiveScanMeshFn();
  if (!mesh) {
    return { point: candidatePoint.clone(), normal: hintNormal.clone() };
  }

  const mm = MARGIN_STATE.mmScale || 1.0;
  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);

  // 1. If toothFrame exists, try radial outward-to-inward raycast first so point stays on outer wall
  if (MARGIN_STATE.toothFrame) {
    const { center, t1, t2 } = MARGIN_STATE.toothFrame;
    const rel = candidatePoint.clone().sub(center);
    const rx = rel.dot(t1);
    const ry = rel.dot(t2);
    if (Math.hypot(rx, ry) > 0.5 * mm) {
      const radialOut = t1.clone().multiplyScalar(rx).addScaledVector(t2, ry).normalize();
      const rayOriginRad = candidatePoint.clone().addScaledVector(radialOut, 3.2 * mm);
      raycaster.set(rayOriginRad, radialOut.clone().negate());
      const rHits = raycaster.intersectObject(mesh, false);
      if (rHits.length > 0 && rHits[0].point.distanceToSquared(candidatePoint) <= (2.5 * mm) ** 2) {
        const wn = rHits[0].face
          ? rHits[0].face.normal.clone().applyMatrix3(normalMatrix).normalize()
          : radialOut;
        return { point: rHits[0].point.clone(), normal: wn };
      }
    }
  }

  // 2. Camera view raycast
  const camForward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
  const rayOriginCam = candidatePoint.clone().addScaledVector(camForward, -7.0 * mm);
  raycaster.set(rayOriginCam, camForward);
  let hits = raycaster.intersectObject(mesh, false);

  if (hits.length === 0 && hintNormal && hintNormal.lengthSq() > 0.01) {
    const nDir = hintNormal.clone().normalize();
    const rayOriginNorm = candidatePoint.clone().addScaledVector(nDir, 4.5 * mm);
    raycaster.set(rayOriginNorm, nDir.clone().negate());
    hits = raycaster.intersectObject(mesh, false);
  }

  if (hits.length > 0) {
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

    return { point: closestHit.point.clone(), normal: worldNormal };
  }

  return { point: candidatePoint.clone(), normal: hintNormal.clone() };
}

/**
 * Rebuilds the N control spheres and projects all intermediate spline samples
 * onto the EXTERIOR surface of the tooth so the green tube never dives inside the mesh!
 */
export function rebuildMargin3DObjects(snapIntermediateToSurface = true) {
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

  const mm = MARGIN_STATE.mmScale || 1.0;
  const frame = MARGIN_STATE.toothFrame;

  // Compute outward radial push for each control point so handles sit clearly on the outside wall
  function getOutwardOffsetVec(pt, norm) {
    if (frame) {
      const rel = pt.clone().sub(frame.center);
      const radOut = frame.t1.clone()
        .multiplyScalar(rel.dot(frame.t1))
        .addScaledVector(frame.t2, rel.dot(frame.t2));
      if (radOut.lengthSq() > 1e-4) {
        radOut.normalize();
        return radOut.multiplyScalar(0.65).addScaledVector(norm, 0.35).normalize();
      }
    }
    return norm.clone().normalize();
  }

  // 1. Build N Interactive Control Spheres
  pts.forEach((pt, idx) => {
    const isSelected = (!MARGIN_STATE.isLocked && idx === MARGIN_STATE.activePointIdx);
    const mat = MARGIN_STATE.isLocked
      ? matHandleLocked
      : (isSelected ? matHandleActive : matHandleNormal);

    const sphere = new THREE.Mesh(handleGeo, mat);
    const outVec = getOutwardOffsetVec(pt, norms[idx] || new THREE.Vector3(0, 1, 0));
    sphere.position.copy(pt).addScaledVector(outVec, 0.14 * mm);
    sphere.scale.setScalar((isSelected ? 1.42 : 1.0) * mm);
    sphere.userData.pointIndex = idx;
    marginGroup.add(sphere);
    MARGIN_STATE.handleMeshes.push(sphere);
  });

  // 2. Build Exterior-Snapped Closed Spline Tube (prevents curve from going inside convex tooth walls)
  const baseCurve = new THREE.CatmullRomCurve3(pts, true, 'centripetal', 0.5);
  const numSamples = Math.max(pts.length * 6, 48);
  const exteriorCurvePts = [];

  for (let i = 0; i < numSamples; i++) {
    const u = i / numSamples;
    const rawPt = baseCurve.getPointAt(u);

    // Approximate local normal by blending nearest control normals
    const floatIdx = u * pts.length;
    const i0 = Math.floor(floatIdx) % pts.length;
    const i1 = (i0 + 1) % pts.length;
    const frac = floatIdx - Math.floor(floatIdx);
    const blendedNorm = (norms[i0] || new THREE.Vector3(0, 1, 0)).clone()
      .lerp(norms[i1] || new THREE.Vector3(0, 1, 0), frac)
      .normalize();

    const outVec = getOutwardOffsetVec(rawPt, blendedNorm);

    if (snapIntermediateToSurface && i % 2 === 1) {
      const snapped = snapPointToToothPerimeter(rawPt, outVec);
      const snapOut = getOutwardOffsetVec(snapped.point, snapped.normal);
      exteriorCurvePts.push(snapped.point.addScaledVector(snapOut, 0.13 * mm));
    } else {
      exteriorCurvePts.push(rawPt.addScaledVector(outVec, 0.13 * mm));
    }
  }

  const finalCurve = new THREE.CatmullRomCurve3(exteriorCurvePts, true, 'centripetal', 0.5);
  const tubeGeo = new THREE.TubeGeometry(finalCurve, numSamples * 2, 0.115 * mm, 10, true);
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
  const mm = MARGIN_STATE.mmScale || 1.0;

  MARGIN_STATE.handleMeshes.forEach((m, idx) => {
    const isSelected = (!MARGIN_STATE.isLocked && idx === MARGIN_STATE.activePointIdx);
    m.material = MARGIN_STATE.isLocked
      ? matHandleLocked
      : (isSelected ? matHandleActive : matHandleNormal);
    m.scale.setScalar((isSelected ? 1.42 : 1.0) * mm);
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
  const snapped = snapPointToMeshSurface(candidatePt, currentNorm);

  MARGIN_STATE.controlPoints[idx].copy(snapped.point);
  MARGIN_STATE.controlNormals[idx].copy(snapped.normal);

  rebuildMargin3DObjects(true);
}

function updateDpadHeaderUI() {
  if (!dpadTitleEl) return;
  const fdiLabel = MARGIN_STATE.selectedFdi ? `FDI #${MARGIN_STATE.selectedFdi}` : 'Tooth';
  const totalPts = MARGIN_STATE.controlPoints.length || MARGIN_STATE.desiredPointCount;
  const ptLabel = `Pt ${MARGIN_STATE.activePointIdx + 1}/${totalPts}`;
  dpadTitleEl.textContent = `🦷 ${fdiLabel} • ${ptLabel}`;

  if (btnLockMargin) {
    btnLockMargin.textContent = MARGIN_STATE.isLocked ? '🔓 Unlock' : '✅ Lock';
    btnLockMargin.classList.toggle('locked', MARGIN_STATE.isLocked);
  }
}

export function clearMarginLine() {
  MARGIN_STATE.awaitingSeedTap = false;
  MARGIN_STATE.isLocked = false;
  MARGIN_STATE.toothFrame = null;
  MARGIN_STATE.roiData = null;
  MARGIN_STATE.controlPoints = [];
  MARGIN_STATE.controlNormals = [];
  rebuildMargin3DObjects(false);
  showHintBanner('', false);
  dpadPanelEl?.classList.remove('visible');
  fdiPanelEl?.classList.remove('visible');
  btnMarginTool?.classList.remove('active');
  syncAimUI();
}

function bindDpadAndAimControls() {
  btnMobileAim?.addEventListener('click', () => toggleMobileAimMode());
  btnConfirmAim?.addEventListener('click', confirmCenterCrosshairPoint);

  // Initial Point Count Preset Buttons (6, 8, 10, 12, 16)
  document.querySelectorAll('.pt-preset-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const count = Number(btn.getAttribute('data-ptcount')) || 8;
      setMarginPointCount(count);
    });
  });

  // Add Point (+Pt) and Delete Point (-Pt) Buttons
  document.getElementById('btn-add-pt')?.addEventListener('click', addControlPointAfterActive);
  document.getElementById('btn-del-pt')?.addEventListener('click', deleteActiveControlPoint);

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

  btnPolarityToggle?.addEventListener('click', () => {
    MARGIN_STATE.isSubgingival = !MARGIN_STATE.isSubgingival;
    btnPolarityToggle.textContent = MARGIN_STATE.isSubgingival ? '🌊 Sub' : '⛰️ Supra';
    if (MARGIN_STATE.roiData && !MARGIN_STATE.isLocked) {
      solve360CervicalTrellisAndSamplePoints();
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
    syncAimUI();
    showHintBanner(
      `🦷 <b>Tooth #${MARGIN_STATE.selectedFdi} (${MARGIN_STATE.desiredPointCount} Pts)</b> — Tap on the margin edge (or use 📱 Aim) to re-detect`,
      true
    );
  });

  btnLockMargin?.addEventListener('click', () => {
    MARGIN_STATE.isLocked = !MARGIN_STATE.isLocked;
    rebuildMargin3DObjects(true);
    updateDpadHeaderUI();
    syncAimUI();
    if (MARGIN_STATE.isLocked) {
      showHintBanner(
        `✅ <b>Tooth #${MARGIN_STATE.selectedFdi} Margin Locked (${MARGIN_STATE.controlPoints.length} Pts)!</b> Ready for Crown CAD.`,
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
