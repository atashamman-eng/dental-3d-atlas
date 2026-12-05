/* ==========================================================================
   Exocad Computational Geometry Margin Engine:
   1. Local ROI Subgraph & Taubin Non-Shrinking Smoothing (lambda=0.5, mu=-0.53)
   2. Discrete Mean Curvature (H), Dihedral Crease Angle & Supra/Subgingival Polarity
   3. One-Point Bidirectional Geodesic Dijkstra Search (P0 -> P_meet Closed Loop)
   4. Active Contour (Snake) Relaxation & Live-Wire Segment Snapping
   5. Mobile Crosshair Aim Mode + Direct Finger/Mouse Drag + 50/20/5 D-Pad Nudge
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

// 3-Tier Nudge Steps requested by user: 50 (0.50mm), 20 (0.20mm), 5 (0.05mm)
const NUDGE_STEPS = [
  { label: '50 (0.5)', mm: 0.50 },
  { label: '20 (0.2)', mm: 0.20 },
  { label: '5 (0.05)', mm: 0.05 }
];

export const MARGIN_STATE = {
  selectedFdi: null,
  awaitingSeedTap: false,
  mobileAimEnabled: false,
  isSubgingival: false,   // false = Supragingival (Convex Ridge), true = Subgingival (Concave Sulcus)
  isLocked: false,
  targetMesh: null,
  mmScale: 1.0,           // Auto-calibrated unit scale based on scan bounding box
  roiGraph: null,         // Cached local tooth graph G = (V, E, W) for real-time Live-Wire editing
  controlPoints: [],      // 8 THREE.Vector3 control points in world space
  controlNormals: [],     // 8 THREE.Vector3 normals
  controlRoiIndices: [],  // 8 vertex indices in roiGraph
  denseLoopPoints: [],    // Geodesic Live-Wire polyline points connecting the 8 control points
  handleMeshes: [],
  splineMesh: null,
  activePointIdx: 0,
  stepTierIdx: 1          // Default: index 1 -> '20 (0.2)'
};

// Fast Binary Min-Heap for O(E log V) Geodesic Dijkstra
class MinHeap {
  constructor() {
    this.nodes = [];
  }
  push(vertex, cost) {
    this.nodes.push({ vertex, cost });
    this._bubbleUp(this.nodes.length - 1);
  }
  pop() {
    if (this.nodes.length === 0) return null;
    const top = this.nodes[0];
    const bottom = this.nodes.pop();
    if (this.nodes.length > 0) {
      this.nodes[0] = bottom;
      this._sinkDown(0);
    }
    return top;
  }
  get size() {
    return this.nodes.length;
  }
  _bubbleUp(idx) {
    while (idx > 0) {
      const parent = (idx - 1) >> 1;
      if (this.nodes[idx].cost >= this.nodes[parent].cost) break;
      const tmp = this.nodes[idx];
      this.nodes[idx] = this.nodes[parent];
      this.nodes[parent] = tmp;
      idx = parent;
    }
  }
  _sinkDown(idx) {
    const len = this.nodes.length;
    while (true) {
      const left = (idx << 1) + 1;
      const right = left + 1;
      let smallest = idx;
      if (left < len && this.nodes[left].cost < this.nodes[smallest].cost) smallest = left;
      if (right < len && this.nodes[right].cost < this.nodes[smallest].cost) smallest = right;
      if (smallest === idx) break;
      const tmp = this.nodes[idx];
      this.nodes[idx] = this.nodes[smallest];
      this.nodes[smallest] = tmp;
      idx = smallest;
    }
  }
}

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
    if (MARGIN_STATE.awaitingSeedTap) {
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
    MARGIN_STATE.selectedFdi = 36;
    MARGIN_STATE.awaitingSeedTap = true;
    showHintBanner(
      '📱 <b>Mobile Aim Active (FDI #36)</b> — Pan/Zoom the margin edge under the center crosshair (+) and tap <b>🎯 Set Seed Point</b>',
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
    ? 'Align the margin edge under the center crosshair (+) and tap <b>🎯 Set Seed Point</b> (or tap directly on the tooth).'
    : 'Tap/Click a single point (P₀) on the tooth margin edge (or tap <b>📱 Aim</b> at top for precision crosshair).';

  showHintBanner(`🦷 <b>Tooth #${fdi}</b> selected — ${aimNote}`, true);
}

/**
 * Calibrates millimeter scale factor from mesh bounding box so STLs in mm, cm, or normalized units work identically
 */
function computeMeshMmScale(mesh) {
  if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
  const size = mesh.geometry.boundingBox.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 60;
  // A dental arch or quadrant scan is typically 25..95 mm across
  if (maxDim >= 18 && maxDim <= 180) return 1.0;
  return maxDim / 65.0;
}

/**
 * Handles both:
 * 1. Direct finger / mouse dragging of any of the 8 green/orange control point spheres on the tooth surface
 * 2. Quick tap / click on the tooth to place the initial seed point P0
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

  // Capture-phase listener so touching a control sphere locks camera rotation and drags the sphere smoothly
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
          controls.enabled = false; // Freeze camera orbit while dragging control point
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

      // Update fast preview spline while finger is moving
      rebuildMargin3DObjects(false);
    }
  }, true);

  const finishDragOrTap = (e) => {
    if (draggingHandleIdx !== -1) {
      const movedIdx = draggingHandleIdx;
      draggingHandleIdx = -1;
      controls.enabled = true;
      // Snap moved control point to ROI graph & recompute Live-Wire geodesic neighbors
      updateControlPointOnGraphAndLiveWire(movedIdx);
      return;
    }

    if (!e.isPrimary) return;
    const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
    const elapsed = performance.now() - downTime;
    if (dist > 8 || elapsed > 360) return;

    updatePointerNDC(e.clientX, e.clientY);

    // Check tap on control sphere when locked/unlocked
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

    // Direct tap/click on tooth to trigger 1-Point Bidirectional Geodesic Margin Detection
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

/**
 * Shoots a ray from the exact center of the screen (NDC 0, 0) for Mobile Aim Mode
 */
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
    showHintBanner('⚠️ Crosshair (+) is not over the tooth! Pan/Zoom the tooth under the center dot.', true);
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
    updateControlPointOnGraphAndLiveWire(idx);
  }
}

function executeSeedHitMarginDetection(targetMesh, hitInfo) {
  MARGIN_STATE.awaitingSeedTap = false;
  MARGIN_STATE.targetMesh = targetMesh;
  MARGIN_STATE.mmScale = computeMeshMmScale(targetMesh);

  handleGeo.scale(1, 1, 1); // Reset scale
  buildGeodesicMarginFromSeed(targetMesh, hitInfo);
  syncAimUI();
}

/* ==========================================================================
   COMPUTATIONAL GEOMETRY PIPELINE (Exocad Core):
   Step 1: Local ROI Subgraph Extraction & Taubin Non-Shrinking Smoothing
   Step 2: Discrete Mean Curvature (H) & Dihedral Crease Feature Extraction
   Step 3: One-Point Bidirectional Dijkstra Geodesic Loop Search
   Step 4: Active Contour (Snake) Relaxation & Live-Wire Segment Routing
   ========================================================================== */

function buildGeodesicMarginFromSeed(mesh, hitInfo) {
  mesh.updateMatrixWorld(true);
  const geo = mesh.geometry;
  const posAttr = geo.attributes.position;
  const indexAttr = geo.index;
  const mm = MARGIN_STATE.mmScale;

  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const seedPoint = hitInfo.point.clone();
  const seedNormal = hitInfo.face
    ? hitInfo.face.normal.clone().applyMatrix3(normalMatrix).normalize()
    : new THREE.Vector3(0, 1, 0);

  // Determine nominal tooth radius from FDI number (Molar ~4.0mm, Premolar ~3.2mm, Anterior ~2.8mm)
  const fdiDigit = MARGIN_STATE.selectedFdi ? (MARGIN_STATE.selectedFdi % 10) : 6;
  const nominalRadius = ((fdiDigit >= 6) ? 3.9 : (fdiDigit >= 4 ? 3.15 : 2.75)) * mm;

  // Estimate tooth die interior axis C_tooth:
  // If user clicked on the axial/margin wall (|seedNormal.y| < 0.82), the tooth center lies
  // inward opposite to the horizontal component of seedNormal!
  const horizNorm = new THREE.Vector3(seedNormal.x, 0, seedNormal.z);
  let estCenter = seedPoint.clone();
  if (horizNorm.lengthSq() > 0.06) {
    horizNorm.normalize();
    estCenter.addScaledVector(horizNorm, -nominalRadius * 0.85);
  }

  // Extract ROI vertices & triangles within search radius around estCenter and seedPoint
  const roiRadius = nominalRadius * 2.55;
  const roiRadiusSq = roiRadius * roiRadius;

  const globalToLocal = new Int32Array(posAttr.count).fill(-1);
  const roiPositions = []; // Flat [x, y, z, ...] in world space
  const vTemp = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i++) {
    vTemp.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
    if (vTemp.distanceToSquared(estCenter) <= roiRadiusSq || vTemp.distanceToSquared(seedPoint) <= roiRadiusSq) {
      const localIdx = roiPositions.length / 3;
      globalToLocal[i] = localIdx;
      roiPositions.push(vTemp.x, vTemp.y, vTemp.z);
    }
  }

  const numVerts = roiPositions.length / 3;
  if (numVerts < 30) {
    return;
  }

  // Collect ROI triangles
  const roiFaces = [];
  const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(posAttr.count / 3);
  for (let f = 0; f < triCount; f++) {
    const i0 = indexAttr ? indexAttr.getX(f * 3) : f * 3;
    const i1 = indexAttr ? indexAttr.getX(f * 3 + 1) : f * 3 + 1;
    const i2 = indexAttr ? indexAttr.getX(f * 3 + 2) : f * 3 + 2;
    const a = globalToLocal[i0];
    const b = globalToLocal[i1];
    const c = globalToLocal[i2];
    if (a !== -1 && b !== -1 && c !== -1) {
      roiFaces.push(a, b, c);
    }
  }

  // Build 1-ring vertex adjacency & edge->faces map
  const vNeighbors = Array.from({ length: numVerts }, () => []);
  const edgeFacesMap = new Map();

  function addNeighbor(u, v) {
    if (!vNeighbors[u].includes(v)) vNeighbors[u].push(v);
  }

  const numFaces = roiFaces.length / 3;
  for (let f = 0; f < numFaces; f++) {
    const a = roiFaces[f * 3];
    const b = roiFaces[f * 3 + 1];
    const c = roiFaces[f * 3 + 2];
    addNeighbor(a, b); addNeighbor(b, a);
    addNeighbor(b, c); addNeighbor(c, b);
    addNeighbor(c, a); addNeighbor(a, c);

    const pairs = [[a, b, c], [b, c, a], [c, a, b]];
    for (const [u, v, opp] of pairs) {
      const key = u < v ? `${u}_${v}` : `${v}_${u}`;
      let list = edgeFacesMap.get(key);
      if (!list) {
        list = [];
        edgeFacesMap.set(key, list);
      }
      list.push({ f, opp });
    }
  }

  // Step 1B: Taubin Non-Shrinking Smoothing (Equation 1: lambda = 0.50, mu = -0.53)
  let smoothPos = new Float32Array(roiPositions);
  const tempPos = new Float32Array(roiPositions.length);

  function laplacianStep(src, dst, factor) {
    for (let i = 0; i < numVerts; i++) {
      const nbrs = vNeighbors[i];
      const i3 = i * 3;
      if (nbrs.length === 0) {
        dst[i3] = src[i3]; dst[i3 + 1] = src[i3 + 1]; dst[i3 + 2] = src[i3 + 2];
        continue;
      }
      let sx = 0, sy = 0, sz = 0;
      for (let k = 0; k < nbrs.length; k++) {
        const j3 = nbrs[k] * 3;
        sx += src[j3] - src[i3];
        sy += src[j3 + 1] - src[i3 + 1];
        sz += src[j3 + 2] - src[i3 + 2];
      }
      const invN = factor / nbrs.length;
      dst[i3]     = src[i3]     + sx * invN;
      dst[i3 + 1] = src[i3 + 1] + sy * invN;
      dst[i3 + 2] = src[i3 + 2] + sz * invN;
    }
  }

  // 2 passes of Taubin filter (low-pass + compensating unshrink)
  for (let pass = 0; pass < 2; pass++) {
    laplacianStep(smoothPos, tempPos, 0.50);
    laplacianStep(tempPos, smoothPos, -0.53);
  }

  // Step 2: Compute Face Normals, Vertex Normals & Discrete Mean Curvature H(v_i)
  const faceNormals = new Float32Array(numFaces * 3);
  const vertNormals = new Float32Array(numVerts * 3);

  for (let f = 0; f < numFaces; f++) {
    const a3 = roiFaces[f * 3] * 3;
    const b3 = roiFaces[f * 3 + 1] * 3;
    const c3 = roiFaces[f * 3 + 2] * 3;

    const e1x = smoothPos[b3] - smoothPos[a3];
    const e1y = smoothPos[b3 + 1] - smoothPos[a3 + 1];
    const e1z = smoothPos[b3 + 2] - smoothPos[a3 + 2];

    const e2x = smoothPos[c3] - smoothPos[a3];
    const e2y = smoothPos[c3 + 1] - smoothPos[a3 + 1];
    const e2z = smoothPos[c3 + 2] - smoothPos[a3 + 2];

    let nx = e1y * e2z - e1z * e2y;
    let ny = e1z * e2x - e1x * e2z;
    let nz = e1x * e2y - e1y * e2x;

    vertNormals[a3] += nx; vertNormals[a3 + 1] += ny; vertNormals[a3 + 2] += nz;
    vertNormals[b3] += nx; vertNormals[b3 + 1] += ny; vertNormals[b3 + 2] += nz;
    vertNormals[c3] += nx; vertNormals[c3 + 1] += ny; vertNormals[c3 + 2] += nz;

    const len = Math.hypot(nx, ny, nz) || 1;
    faceNormals[f * 3]     = nx / len;
    faceNormals[f * 3 + 1] = ny / len;
    faceNormals[f * 3 + 2] = nz / len;
  }

  for (let i = 0; i < numVerts; i++) {
    const i3 = i * 3;
    const len = Math.hypot(vertNormals[i3], vertNormals[i3 + 1], vertNormals[i3 + 2]) || 1;
    vertNormals[i3]     /= len;
    vertNormals[i3 + 1] /= len;
    vertNormals[i3 + 2] /= len;
  }

  // Discrete Mean Curvature H(v_i) & Normal Variation
  const meanCurvature = new Float32Array(numVerts);
  const absCurvature = new Float32Array(numVerts);

  for (let i = 0; i < numVerts; i++) {
    const nbrs = vNeighbors[i];
    if (nbrs.length === 0) continue;
    const i3 = i * 3;
    const xi = smoothPos[i3], yi = smoothPos[i3 + 1], zi = smoothPos[i3 + 2];
    const nxi = vertNormals[i3], nyi = vertNormals[i3 + 1], nzi = vertNormals[i3 + 2];

    let lx = 0, ly = 0, lz = 0;
    let normDiffSum = 0;

    for (let k = 0; k < nbrs.length; k++) {
      const j = nbrs[k];
      const j3 = j * 3;
      lx += (xi - smoothPos[j3]);
      ly += (yi - smoothPos[j3 + 1]);
      lz += (zi - smoothPos[j3 + 2]);

      const dotN = Math.max(-1, Math.min(1,
        nxi * vertNormals[j3] + nyi * vertNormals[j3 + 1] + nzi * vertNormals[j3 + 2]
      ));
      normDiffSum += (1.0 - dotN);
    }

    lx /= nbrs.length; ly /= nbrs.length; lz /= nbrs.length;
    const lapMag = Math.hypot(lx, ly, lz) / (mm || 1);
    const sign = (lx * nxi + ly * nyi + lz * nzi) >= 0 ? 1 : -1;

    // Signed H: Positive = Convex Ridge (Supragingival), Negative = Concave Valley (Subgingival)
    meanCurvature[i] = sign * lapMag;
    absCurvature[i] = lapMag * 1.6 + (normDiffSum / nbrs.length) * 2.4;
  }

  // Find exact Seed Vertex v_seed closest to user's click/aim point P0
  let seedVertex = 0;
  let minSeedDist = Infinity;
  for (let i = 0; i < numVerts; i++) {
    const i3 = i * 3;
    const dx = roiPositions[i3] - seedPoint.x;
    const dy = roiPositions[i3 + 1] - seedPoint.y;
    const dz = roiPositions[i3 + 2] - seedPoint.z;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq < minSeedDist) {
      minSeedDist = dSq;
      seedVertex = i;
    }
  }

  // Refine Tooth Crown Center C_tooth around which the closed loop wraps:
  // If user clicked directly on the occlusal center (|seedNormal.y| > 0.85), C_tooth is at seedPoint,
  // and we auto-snap seedVertex out to the sharpest margin ridge at radius ~nominalRadius!
  let crownCenter = estCenter.clone();
  if (Math.abs(seedNormal.y) > 0.85) {
    crownCenter.copy(seedPoint);
    // Find best high-curvature margin vertex at nominalRadius from occlusal tap
    let bestRimVert = seedVertex;
    let bestRimScore = -Infinity;
    for (let i = 0; i < numVerts; i++) {
      const i3 = i * 3;
      const r = Math.hypot(roiPositions[i3] - crownCenter.x, roiPositions[i3 + 2] - crownCenter.z);
      if (r < nominalRadius * 0.55 || r > nominalRadius * 1.45) continue;
      const score = absCurvature[i] * 3.0 - Math.abs(r - nominalRadius) / mm;
      if (score > bestRimScore) {
        bestRimScore = score;
        bestRimVert = i;
      }
    }
    seedVertex = bestRimVert;
  } else {
    // Refine crownCenter using elevated crown vertices inward from seedVertex
    const s3 = seedVertex * 3;
    const seedY = roiPositions[s3 + 1];
    let cx = 0, cz = 0, count = 0;
    for (let i = 0; i < numVerts; i++) {
      const i3 = i * 3;
      const d = Math.hypot(roiPositions[i3] - estCenter.x, roiPositions[i3 + 2] - estCenter.z);
      if (d <= nominalRadius * 0.95 && Math.abs(roiPositions[i3 + 1] - seedY) <= nominalRadius * 1.4) {
        cx += roiPositions[i3];
        cz += roiPositions[i3 + 2];
        count++;
      }
    }
    if (count > 10) {
      crownCenter.x = (cx / count) * 0.65 + estCenter.x * 0.35;
      crownCenter.z = (cz / count) * 0.65 + estCenter.z * 0.35;
    }
  }

  const s3 = seedVertex * 3;
  const seedPosVec = new THREE.Vector3(roiPositions[s3], roiPositions[s3 + 1], roiPositions[s3 + 2]);
  const seedRadius = Math.max(
    Math.hypot(seedPosVec.x - crownCenter.x, seedPosVec.z - crownCenter.z),
    nominalRadius * 0.65
  );
  const seedAngle = Math.atan2(seedPosVec.z - crownCenter.z, seedPosVec.x - crownCenter.x);

  // Compute each vertex's relative polar angle theta_i in [-PI, +PI] around crownCenter (with seedVertex at theta = 0)
  const vertTheta = new Float32Array(numVerts);
  const vertRadius = new Float32Array(numVerts);
  for (let i = 0; i < numVerts; i++) {
    const i3 = i * 3;
    const dx = roiPositions[i3] - crownCenter.x;
    const dz = roiPositions[i3 + 2] - crownCenter.z;
    vertRadius[i] = Math.hypot(dx, dz);
    let ang = Math.atan2(dz, dx) - seedAngle;
    while (ang > Math.PI) ang -= Math.PI * 2;
    while (ang < -Math.PI) ang += Math.PI * 2;
    vertTheta[i] = ang;
  }

  // Cache ROI Graph in MARGIN_STATE for instant Live-Wire editing and Supra/Subgingival toggling
  MARGIN_STATE.roiGraph = {
    numVerts,
    roiPositions,
    smoothPos,
    vertNormals,
    vNeighbors,
    meanCurvature,
    absCurvature,
    vertTheta,
    vertRadius,
    seedVertex,
    seedY: seedPosVec.y,
    seedRadius,
    crownCenter,
    mm
  };

  runBidirectionalDijkstraAndExtract8Points();
}

/**
 * Computes dynamic edge cost w(e_ij) according to Equation 5:
 * w(e_ij) = d_ij * [ w1 * exp(-gamma * kappa(v_j)) + w2 * (1 - |n_j . d_ins|_margin) + w3 * bandPenalty ]
 */
function computeEdgeWeight(graph, u, v) {
  const {
    roiPositions,
    vertNormals,
    meanCurvature,
    absCurvature,
    vertRadius,
    seedY,
    seedRadius,
    mm
  } = graph;

  const u3 = u * 3;
  const v3 = v * 3;
  const dx = roiPositions[v3] - roiPositions[u3];
  const dy = roiPositions[v3 + 1] - roiPositions[u3 + 1];
  const dz = roiPositions[v3 + 2] - roiPositions[u3 + 2];
  const dij = Math.hypot(dx, dy, dz) || 1e-4;

  // 1. Curvature Feature Term: Supra (Convex H > 0) vs Sub (Concave H < 0) + overall crease sharpness
  const signedH = meanCurvature[v];
  const polarityH = MARGIN_STATE.isSubgingival ? Math.max(0, -signedH) : Math.max(0, signedH);
  const kappaFeat = polarityH * 2.2 + absCurvature[v] * 1.4;
  const curvatureTerm = 1.6 * Math.exp(-3.2 * kappaFeat);

  // 2. Insertion Axis (d_ins = Y) & Horizontal Tangent Term:
  // Margin line runs horizontally around the tooth neck, so steep vertical climbs (|dy/dij|) are penalized
  const verticalClimbRatio = Math.abs(dy) / dij;
  const ny = Math.abs(vertNormals[v3 + 1]);
  // Margin ledge normals typically have moderate vertical & strong radial components (avoid flat occlusal top ny ~ 1.0)
  const insertionTerm = 0.65 * (verticalClimbRatio * 1.2 + Math.max(0, ny - 0.72) * 2.0);

  // 3. Toroidal Margin Band Constraint (prevents shortcutting across the occlusal table or deep gingiva)
  const rDiff = Math.abs(vertRadius[v] - seedRadius) / Math.max(seedRadius, mm);
  const yDiff = Math.abs(roiPositions[v3 + 1] - seedY) / Math.max(seedRadius * 1.1, mm);
  const bandTerm = 0.85 * (rDiff * rDiff * 1.8 + yDiff * yDiff * 1.2);

  return dij * (0.18 + curvatureTerm + insertionTerm + bandTerm);
}

/**
 * Step 3 & 4: Runs One-Point Bidirectional Geodesic Dijkstra from seedVertex (theta = 0)
 * in Forward (+theta -> +PI) and Backward (-theta -> -PI) wavefronts, joins them at P_meet,
 * applies Active Contour (Snake) smoothing, and extracts 8 control points + Live-Wire path.
 */
function runBidirectionalDijkstraAndExtract8Points() {
  const graph = MARGIN_STATE.roiGraph;
  if (!graph) return;

  const {
    numVerts,
    roiPositions,
    vertNormals,
    vNeighbors,
    vertTheta,
    vertRadius,
    seedVertex,
    seedRadius
  } = graph;

  function runDirectedWavefront(directionSign) {
    const dist = new Float32Array(numVerts).fill(Infinity);
    const parent = new Int32Array(numVerts).fill(-1);
    const heap = new MinHeap();

    dist[seedVertex] = 0;
    heap.push(seedVertex, 0);

    while (heap.size > 0) {
      const top = heap.pop();
      const u = top.vertex;
      if (top.cost > dist[u]) continue;

      const thetaU = vertTheta[u];
      const nbrs = vNeighbors[u];

      for (let k = 0; k < nbrs.length; k++) {
        const v = nbrs[k];
        if (vertRadius[v] < seedRadius * 0.38 || vertRadius[v] > seedRadius * 1.75) continue;

        const thetaV = vertTheta[v];
        let dTheta = thetaV - thetaU;

        // Do not wrap across the +/- PI antipodal seam inside a single wavefront
        if (Math.abs(dTheta) > 1.2) continue;

        // Enforce angular monotonicity near P0 so wavefronts cannot U-turn back to P0
        if (directionSign * dTheta < -0.015) continue;
        if (Math.abs(thetaU) < 0.65 && directionSign * (thetaV * directionSign) < 0) continue;

        const w = computeEdgeWeight(graph, u, v);
        const nextCost = dist[u] + w;
        if (nextCost < dist[v]) {
          dist[v] = nextCost;
          parent[v] = u;
          heap.push(v, nextCost);
        }
      }
    }
    return { dist, parent };
  }

  const fwd = runDirectedWavefront(+1);
  const bwd = runDirectedWavefront(-1);

  // Find meeting point P_meet in the antipodal zone (|theta| >= 2.25 rad) across the +/- PI seam
  let bestFwdMeet = -1;
  let bestBwdMeet = -1;
  let bestTotalCost = Infinity;

  const posAntipodal = [];
  const negAntipodal = [];

  for (let i = 0; i < numVerts; i++) {
    if (vertTheta[i] >= 2.25 && fwd.dist[i] < Infinity) posAntipodal.push(i);
    if (vertTheta[i] <= -2.25 && bwd.dist[i] < Infinity) negAntipodal.push(i);
  }

  // Check direct shared or neighbor vertices across the antipodal meridian
  for (let i = 0; i < posAntipodal.length; i++) {
    const u = posAntipodal[i];
    if (bwd.dist[u] < Infinity) {
      const c = fwd.dist[u] + bwd.dist[u];
      if (c < bestTotalCost) {
        bestTotalCost = c;
        bestFwdMeet = u;
        bestBwdMeet = u;
      }
    }
    const nbrs = vNeighbors[u];
    for (let k = 0; k < nbrs.length; k++) {
      const v = nbrs[k];
      if (vertTheta[v] <= -2.15 && bwd.dist[v] < Infinity) {
        const c = fwd.dist[u] + bwd.dist[v] + computeEdgeWeight(graph, u, v);
        if (c < bestTotalCost) {
          bestTotalCost = c;
          bestFwdMeet = u;
          bestBwdMeet = v;
        }
      }
    }
  }

  let closedLoopIndices = [];

  if (bestFwdMeet !== -1 && bestBwdMeet !== -1) {
    const pathFwd = [];
    let curr = bestFwdMeet;
    while (curr !== -1) {
      pathFwd.push(curr);
      if (curr === seedVertex) break;
      curr = fwd.parent[curr];
    }
    pathFwd.reverse(); // seedVertex -> bestFwdMeet

    const pathBwd = [];
    curr = bestBwdMeet;
    while (curr !== -1 && curr !== seedVertex) {
      pathBwd.push(curr); // bestBwdMeet -> ... -> just before seedVertex
      curr = bwd.parent[curr];
    }

    closedLoopIndices = [...pathFwd, ...pathBwd];
  } else {
    // Fallback if mesh boundary/hole interrupted one side: pick highest-curvature vertices in 8 angular sectors
    closedLoopIndices = buildFallbackSectorIndices(graph);
  }

  // Step 4: Active Contour (Snake on Mesh) Relaxation & Equidistant 8-Point Sampling
  const NUM_CONTROL = 8;
  const controlIndices = [];
  if (closedLoopIndices.length >= NUM_CONTROL) {
    // Compute cumulative arc length along the geodesic loop
    const cumLen = [0];
    for (let i = 1; i < closedLoopIndices.length; i++) {
      const a3 = closedLoopIndices[i - 1] * 3;
      const b3 = closedLoopIndices[i] * 3;
      const seg = Math.hypot(
        roiPositions[b3] - roiPositions[a3],
        roiPositions[b3 + 1] - roiPositions[a3 + 1],
        roiPositions[b3 + 2] - roiPositions[a3 + 2]
      );
      cumLen.push(cumLen[i - 1] + seg);
    }
    const totalLen = cumLen[cumLen.length - 1] || 1;

    controlIndices.push(closedLoopIndices[0]); // Pt 1 is always exact seedVertex (P0)
    for (let k = 1; k < NUM_CONTROL; k++) {
      const targetS = (k / NUM_CONTROL) * totalLen;
      let bestIdx = Math.floor((k / NUM_CONTROL) * closedLoopIndices.length);
      for (let i = 1; i < cumLen.length; i++) {
        if (cumLen[i] >= targetS) {
          bestIdx = i;
          break;
        }
      }
      controlIndices.push(closedLoopIndices[bestIdx]);
    }
  } else {
    controlIndices.push(...buildFallbackSectorIndices(graph));
  }

  MARGIN_STATE.controlRoiIndices = controlIndices;
  MARGIN_STATE.controlPoints = controlIndices.map(vIdx => {
    const i3 = vIdx * 3;
    return new THREE.Vector3(roiPositions[i3], roiPositions[i3 + 1], roiPositions[i3 + 2]);
  });
  MARGIN_STATE.controlNormals = controlIndices.map(vIdx => {
    const i3 = vIdx * 3;
    return new THREE.Vector3(vertNormals[i3], vertNormals[i3 + 1], vertNormals[i3 + 2]);
  });

  // Compute full Live-Wire geodesic chain connecting the 8 control points
  recomputeAllLiveWireSegments();

  MARGIN_STATE.activePointIdx = 0;
  MARGIN_STATE.isLocked = false;
  rebuildMargin3DObjects(true);
  updateDpadHeaderUI();
  showHintBanner('', false);
  dpadPanelEl?.classList.add('visible');
}

function buildFallbackSectorIndices(graph) {
  const { numVerts, vertTheta, vertRadius, absCurvature, seedVertex, seedRadius } = graph;
  const result = [seedVertex];
  for (let k = 1; k < 8; k++) {
    let targetAng = (k / 8) * Math.PI * 2;
    if (targetAng > Math.PI) targetAng -= Math.PI * 2;
    let bestV = seedVertex;
    let bestScore = -Infinity;
    for (let i = 0; i < numVerts; i++) {
      let dAng = Math.abs(vertTheta[i] - targetAng);
      if (dAng > Math.PI) dAng = Math.PI * 2 - dAng;
      if (dAng > 0.38) continue;
      const rDiff = Math.abs(vertRadius[i] - seedRadius);
      const score = absCurvature[i] * 2.5 - rDiff * 1.2;
      if (score > bestScore) {
        bestScore = score;
        bestV = i;
      }
    }
    result.push(bestV);
  }
  return result;
}

/**
 * Live-Wire (Intelligent Scissors) Shortest Geodesic Path between two control vertices (uStart -> vGoal)
 * on the curvature-weighted ROI mesh graph.
 */
function findLiveWireSegmentBetweenVertices(graph, uStart, vGoal) {
  if (uStart === vGoal) return [uStart];
  const { numVerts, roiPositions, vNeighbors } = graph;

  const g3 = vGoal * 3;
  const gx = roiPositions[g3], gy = roiPositions[g3 + 1], gz = roiPositions[g3 + 2];

  const s3 = uStart * 3;
  const maxCorridorRadiusSq = Math.pow(
    Math.hypot(gx - roiPositions[s3], gy - roiPositions[s3 + 1], gz - roiPositions[s3 + 2]) * 1.65 + 2.5 * graph.mm,
    2
  );
  const midX = 0.5 * (gx + roiPositions[s3]);
  const midY = 0.5 * (gy + roiPositions[s3 + 1]);
  const midZ = 0.5 * (gz + roiPositions[s3 + 2]);

  const dist = new Float32Array(numVerts).fill(Infinity);
  const parent = new Int32Array(numVerts).fill(-1);
  const heap = new MinHeap();

  dist[uStart] = 0;
  heap.push(uStart, 0);

  while (heap.size > 0) {
    const top = heap.pop();
    const u = top.vertex;
    if (u === vGoal) break;
    if (top.cost > dist[u]) continue;

    const nbrs = vNeighbors[u];
    for (let k = 0; k < nbrs.length; k++) {
      const v = nbrs[k];
      const v3 = v * 3;
      const dxM = roiPositions[v3] - midX;
      const dyM = roiPositions[v3 + 1] - midY;
      const dzM = roiPositions[v3 + 2] - midZ;
      if (dxM * dxM + dyM * dyM + dzM * dzM > maxCorridorRadiusSq) continue;

      const w = computeEdgeWeight(graph, u, v);
      const nextCost = dist[u] + w;
      if (nextCost < dist[v]) {
        dist[v] = nextCost;
        parent[v] = u;
        // A* heuristic scaled by minimum possible weight (0.15)
        const h = Math.hypot(gx - roiPositions[v3], gy - roiPositions[v3 + 1], gz - roiPositions[v3 + 2]) * 0.15;
        heap.push(v, nextCost + h);
      }
    }
  }

  if (parent[vGoal] === -1) {
    return [uStart, vGoal];
  }

  const seg = [];
  let curr = vGoal;
  while (curr !== -1) {
    seg.push(curr);
    if (curr === uStart) break;
    curr = parent[curr];
  }
  return seg.reverse();
}

/**
 * Recomputes the closed Live-Wire geodesic curve passing through all 8 control points
 * and relaxes it with 2 passes of Active Contour (Snake) smoothing on the surface normals.
 */
function recomputeAllLiveWireSegments() {
  const graph = MARGIN_STATE.roiGraph;
  const ctrlIndices = MARGIN_STATE.controlRoiIndices;
  if (!graph || ctrlIndices.length < 3) {
    MARGIN_STATE.denseLoopPoints = [...MARGIN_STATE.controlPoints];
    return;
  }

  const { roiPositions, vertNormals } = graph;
  const fullVertexChain = [];
  const N = ctrlIndices.length;

  for (let k = 0; k < N; k++) {
    const u = ctrlIndices[k];
    const v = ctrlIndices[(k + 1) % N];
    const seg = findLiveWireSegmentBetweenVertices(graph, u, v);
    for (let i = 0; i < seg.length - 1; i++) {
      fullVertexChain.push(seg[i]);
    }
  }

  // Convert vertex chain to 3D points slightly offset along surface normals
  let loopPts = fullVertexChain.map(vIdx => {
    const i3 = vIdx * 3;
    const nx = vertNormals[i3], ny = vertNormals[i3 + 1], nz = vertNormals[i3 + 2];
    const offset = 0.07 * graph.mm;
    return new THREE.Vector3(
      roiPositions[i3] + nx * offset,
      roiPositions[i3 + 1] + ny * offset,
      roiPositions[i3 + 2] + nz * offset
    );
  });

  // Active Contour (Snake) Elastic Smoothing while pinning the 8 exact Control Point positions
  const pinnedSet = new Set(ctrlIndices);
  for (let iter = 0; iter < 2; iter++) {
    const nextPts = loopPts.map(p => p.clone());
    const M = loopPts.length;
    for (let i = 0; i < M; i++) {
      if (pinnedSet.has(fullVertexChain[i])) continue;
      const prev = loopPts[(i + M - 1) % M];
      const curr = loopPts[i];
      const next = loopPts[(i + 1) % M];
      nextPts[i].set(
        curr.x * 0.55 + (prev.x + next.x) * 0.225,
        curr.y * 0.55 + (prev.y + next.y) * 0.225,
        curr.z * 0.55 + (prev.z + next.z) * 0.225
      );
    }
    loopPts = nextPts;
  }

  MARGIN_STATE.denseLoopPoints = loopPts;
}

/**
 * When user drags or nudges control point `idx`, finds its nearest vertex in roiGraph
 * and updates the Live-Wire geodesic path to its neighbors `idx-1` and `idx+1`.
 */
function updateControlPointOnGraphAndLiveWire(idx) {
  const graph = MARGIN_STATE.roiGraph;
  if (graph && MARGIN_STATE.controlPoints[idx]) {
    const pt = MARGIN_STATE.controlPoints[idx];
    const { numVerts, roiPositions, vertNormals } = graph;
    let bestV = MARGIN_STATE.controlRoiIndices[idx] || 0;
    let minD = Infinity;

    for (let i = 0; i < numVerts; i++) {
      const i3 = i * 3;
      const dx = roiPositions[i3] - pt.x;
      const dy = roiPositions[i3 + 1] - pt.y;
      const dz = roiPositions[i3 + 2] - pt.z;
      const dSq = dx * dx + dy * dy + dz * dz;
      if (dSq < minD) {
        minD = dSq;
        bestV = i;
      }
    }

    MARGIN_STATE.controlRoiIndices[idx] = bestV;
    const b3 = bestV * 3;
    MARGIN_STATE.controlPoints[idx].set(roiPositions[b3], roiPositions[b3 + 1], roiPositions[b3 + 2]);
    MARGIN_STATE.controlNormals[idx].set(vertNormals[b3], vertNormals[b3 + 1], vertNormals[b3 + 2]);
    recomputeAllLiveWireSegments();
  }
  rebuildMargin3DObjects(true);
}

function snapPointToMeshSurface(candidatePoint, hintNormal) {
  const mesh = MARGIN_STATE.targetMesh || getActiveScanMeshFn();
  if (!mesh) {
    return { point: candidatePoint.clone(), normal: hintNormal.clone() };
  }

  const normalMatrix = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const camForward = new THREE.Vector3(0, 0, -1).applyQuaternion(camera.quaternion).normalize();
  const rayOriginCam = candidatePoint.clone().addScaledVector(camForward, -8.0 * MARGIN_STATE.mmScale);
  raycaster.set(rayOriginCam, camForward);
  let hits = raycaster.intersectObject(mesh, false);

  if (hits.length === 0 && hintNormal && hintNormal.lengthSq() > 0.01) {
    const nDir = hintNormal.clone().normalize();
    const rayOriginNorm = candidatePoint.clone().addScaledVector(nDir, 5.0 * MARGIN_STATE.mmScale);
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

export function rebuildMargin3DObjects(useDenseLiveWire = true) {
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

  // 1. Build 8 Interactive Control Spheres
  pts.forEach((pt, idx) => {
    const isSelected = (!MARGIN_STATE.isLocked && idx === MARGIN_STATE.activePointIdx);
    const mat = MARGIN_STATE.isLocked
      ? matHandleLocked
      : (isSelected ? matHandleActive : matHandleNormal);

    const sphere = new THREE.Mesh(handleGeo, mat);
    const normalOffset = (norms[idx] || new THREE.Vector3(0, 1, 0)).clone().multiplyScalar(0.07 * mm);
    sphere.position.copy(pt).add(normalOffset);
    sphere.scale.setScalar((isSelected ? 1.42 : 1.0) * mm);
    sphere.userData.pointIndex = idx;
    marginGroup.add(sphere);
    MARGIN_STATE.handleMeshes.push(sphere);
  });

  // 2. Build Closed Spline Tube along the Geodesic Live-Wire path (or fast 8-pt preview during active drag)
  const curveSourcePts = (useDenseLiveWire && MARGIN_STATE.denseLoopPoints.length >= 8)
    ? MARGIN_STATE.denseLoopPoints
    : pts.map((pt, idx) => {
        const n = norms[idx] || new THREE.Vector3(0, 1, 0);
        return pt.clone().addScaledVector(n, 0.08 * mm);
      });

  const curve = new THREE.CatmullRomCurve3(curveSourcePts, true, 'centripetal', 0.5);
  const tubularSegments = Math.min(Math.max(curveSourcePts.length * 2, 72), 160);
  const tubeGeo = new THREE.TubeGeometry(curve, tubularSegments, 0.11 * mm, 10, true);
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

/**
 * Nudges the active control point by 50 (0.50mm), 20 (0.20mm), or 5 (0.05mm)
 * in camera-aligned screen directions, snaps to the mesh surface, and updates the Live-Wire path.
 */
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

  updateControlPointOnGraphAndLiveWire(idx);
}

function updateDpadHeaderUI() {
  if (!dpadTitleEl) return;
  const fdiLabel = MARGIN_STATE.selectedFdi ? `FDI #${MARGIN_STATE.selectedFdi}` : 'Tooth';
  const ptLabel = `Pt ${MARGIN_STATE.activePointIdx + 1}/${MARGIN_STATE.controlPoints.length || 8}`;
  dpadTitleEl.textContent = `🦷 ${fdiLabel} • ${ptLabel}`;

  if (btnLockMargin) {
    btnLockMargin.textContent = MARGIN_STATE.isLocked ? '🔓 Unlock' : '✅ Lock';
    btnLockMargin.classList.toggle('locked', MARGIN_STATE.isLocked);
  }
}

export function clearMarginLine() {
  MARGIN_STATE.awaitingSeedTap = false;
  MARGIN_STATE.isLocked = false;
  MARGIN_STATE.roiGraph = null;
  MARGIN_STATE.controlPoints = [];
  MARGIN_STATE.controlNormals = [];
  MARGIN_STATE.controlRoiIndices = [];
  MARGIN_STATE.denseLoopPoints = [];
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

  // Cycle Nudge Step between 50 (0.5mm), 20 (0.2mm), and 5 (0.05mm)
  btnStepToggle?.addEventListener('click', () => {
    MARGIN_STATE.stepTierIdx = (MARGIN_STATE.stepTierIdx + 1) % NUDGE_STEPS.length;
    btnStepToggle.textContent = NUDGE_STEPS[MARGIN_STATE.stepTierIdx].label;
  });

  // Toggle Supragingival (Convex Ridge) vs Subgingival (Concave Sulcus) Curvature Polarity
  btnPolarityToggle?.addEventListener('click', () => {
    MARGIN_STATE.isSubgingival = !MARGIN_STATE.isSubgingival;
    btnPolarityToggle.textContent = MARGIN_STATE.isSubgingival ? '🌊 Sub' : '⛰️ Supra';
    if (MARGIN_STATE.roiGraph && !MARGIN_STATE.isLocked) {
      runBidirectionalDijkstraAndExtract8Points();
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
      `🦷 <b>Tooth #${MARGIN_STATE.selectedFdi}</b> — Tap on the margin edge (or use 📱 Aim) to re-detect the geodesic margin`,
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
