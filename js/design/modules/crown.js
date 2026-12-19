/* ==========================================================================
   Step 4 & Step 7 Core (v65.1): Neighbour-Guided Placement (Lowest-Margin
   Anchor), Winding-Safe Mirror, Pre-Merge Outer Shell Snapshot (Safe Re-Merge
   & Re-Thicken), Taubin Margin Adapt & Largest-Loop Polar-Zipper Hollow Merge
   ========================================================================== */

import * as THREE from 'three';
import { TransformControls } from 'three/addons/controls/TransformControls.js';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import {
  DESIGN_STATE,
  getActiveLibrary,
  showHintBanner,
  showToast
} from '../core/state.js';
import { buildCrownShaderMaterial } from '../core/materials.js';
import { resolveToothUrl } from '../core/library.js';
import {
  scene,
  camera,
  renderer,
  controls,
  restorationsRoot,
  requestRender
} from '../core/camera.js';
import { MARGIN_STATE, saveCurrentMarginEntry } from './margin.js';
import { buildCrownBottomsSurfaceData } from './crown_bottoms.js';
import {
  extractMesialDistalNeighbours,
  flashNeighbourPreview
} from './neighbours.js';

const gltfLoader = new GLTFLoader();
const FDI_TARGET_MM = { 1: 8.6, 2: 6.8, 3: 7.8, 4: 7.2, 5: 7.0, 6: 10.6, 7: 9.8, 8: 8.8 };

const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.setSize(0.78);
gizmo.addEventListener('dragging-changed', (e) => {
  controls.enabled = !e.value;
});
gizmo.addEventListener('change', () => requestRender());
scene.add(gizmo);

let currentGizmoMode = 'translate';
const unitCrownMeshes = new Map(); // fdi -> THREE.Mesh

export function buildVertexAdjacency(geometry) {
  const pos = geometry.attributes?.position;
  const idx = geometry.index;
  if (!pos || !idx) return null;

  const nV = pos.count;
  const sets = Array.from({ length: nV }, () => new Set());
  const arr = idx.array;

  for (let i = 0; i < arr.length; i += 3) {
    const a = arr[i], b = arr[i + 1], c = arr[i + 2];
    sets[a].add(b); sets[a].add(c);
    sets[b].add(a); sets[b].add(c);
    sets[c].add(a); sets[c].add(b);
  }
  return sets.map(s => Uint32Array.from(s));
}

function taubinSmoothMasked(posAttr, neighbors, weights, passes = 3) {
  if (!neighbors || !posAttr) return;
  const nV = posAttr.count;
  const steps = [0.15, -0.17];

  for (let pass = 0; pass < passes; pass++) {
    for (const factor of steps) {
      const snap = new Float32Array(posAttr.array);
      for (let i = 0; i < nV; i++) {
        const w = weights[i];
        if (w <= 1e-4) continue;
        const nbrs = neighbors[i];
        if (!nbrs || nbrs.length === 0) continue;

        let ax = 0, ay = 0, az = 0;
        for (let k = 0; k < nbrs.length; k++) {
          const j3 = nbrs[k] * 3;
          ax += snap[j3];
          ay += snap[j3 + 1];
          az += snap[j3 + 2];
        }
        ax /= nbrs.length;
        ay /= nbrs.length;
        az /= nbrs.length;

        const i3 = i * 3;
        const s = factor * w;
        posAttr.setXYZ(
          i,
          snap[i3] + (ax - snap[i3]) * s,
          snap[i3 + 1] + (ay - snap[i3 + 1]) * s,
          snap[i3 + 2] + (az - snap[i3 + 2]) * s
        );
      }
    }
  }
}

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-5, e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Restores the clean outer shell if the crown was previously hollow-merged.
 * Prevents double-intaglio stacking or corrupting the inner cavity when the user
 * goes back to Adapt, Sculpt, Enforce Min Thickness, or Re-Merge.
 */
export function ensureUnmergedOuterShell(mesh) {
  if (!mesh || !mesh.userData?.hollowMerged || !mesh.userData?.preMergeOuterGeo) return false;

  mesh.geometry?.dispose();
  mesh.geometry = mesh.userData.preMergeOuterGeo.clone();
  const tr = mesh.userData.preMergeTransform;
  if (tr) {
    mesh.position.copy(tr.pos);
    mesh.quaternion.copy(tr.quat);
    mesh.scale.copy(tr.scale);
  }
  mesh.geometry.computeVertexNormals();
  mesh.geometry.computeBoundingBox();
  mesh.userData.neighbors = buildVertexAdjacency(mesh.geometry);
  mesh.userData.hollowMerged = false;
  return true;
}

export function detachCrownGizmo() {
  gizmo.detach();
  requestRender();
}

export function attachCrownGizmoToActiveUnit() {
  const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  const mesh = fdi ? unitCrownMeshes.get(fdi) : null;
  if (!mesh || currentGizmoMode === 'off' || DESIGN_STATE.massBrushActive) {
    gizmo.detach();
  } else {
    gizmo.setMode(currentGizmoMode);
    gizmo.attach(mesh);
  }
  requestRender();
}

export function getActiveCrownMesh() {
  const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  return (fdi ? unitCrownMeshes.get(fdi) : null) || DESIGN_STATE.crownMeshes[0] || null;
}

export function getAllCrownMeshes() {
  return Array.from(unitCrownMeshes.values());
}

export function clearAllCrownMeshes() {
  detachCrownGizmo();
  unitCrownMeshes.forEach((mesh) => {
    restorationsRoot.remove(mesh);
    mesh.userData?.preMergeOuterGeo?.dispose();
    mesh.geometry?.dispose();
    mesh.material?.dispose();
  });
  unitCrownMeshes.clear();
  DESIGN_STATE.crownMeshes = [];
  DESIGN_STATE.isGenerated = false;
  requestRender();
}

function fetchWeldedGlbGeometry(url) {
  return new Promise((resolve, reject) => {
    gltfLoader.load(
      url,
      (gltf) => {
        const geos = [];
        gltf.scene.updateMatrixWorld(true);
        gltf.scene.traverse((c) => {
          if (c.isMesh && c.geometry?.attributes?.position) {
            const g = c.geometry.clone();
            g.applyMatrix4(c.matrixWorld);
            const clean = g.index ? g.toNonIndexed() : g;
            for (const key of Object.keys(clean.attributes)) {
              if (key !== 'position') clean.deleteAttribute(key);
            }
            geos.push(clean);
          }
        });
        if (geos.length === 0) {
          reject(new Error('Empty GLB mesh'));
          return;
        }
        const merged = geos.length === 1 ? geos[0] : BufferGeometryUtils.mergeGeometries(geos, false);
        const welded = BufferGeometryUtils.mergeVertices(merged, 1e-4);
        merged.dispose();
        welded.computeVertexNormals();
        resolve(welded);
      },
      undefined,
      reject
    );
  });
}

function createProceduralFallbackCrown(fdi) {
  const digit = (Number(fdi) || 16) % 10;
  const width = FDI_TARGET_MM[digit] || 9.0;
  const raw = new THREE.SphereGeometry(width * 0.5, 44, 34);
  const nonIdx = raw.toNonIndexed();
  for (const key of Object.keys(nonIdx.attributes)) {
    if (key !== 'position') nonIdx.deleteAttribute(key);
  }
  const geo = BufferGeometryUtils.mergeVertices(nonIdx, 1e-4);
  raw.dispose();
  nonIdx.dispose();

  const p = geo.attributes.position;
  for (let i = 0; i < p.count; i++) {
    let x = p.getX(i), y = p.getY(i), z = p.getZ(i);
    if (y > 0) {
      const cusp = digit >= 6
        ? Math.cos(x * 0.65) * Math.cos(z * 0.65) * 0.85
        : (digit >= 4 ? Math.abs(Math.sin(z * 0.5)) * 0.65 : 0.22);
      y = y * 0.92 + cusp;
    } else {
      const factor = 1.0 - Math.min(0.26, Math.abs(y) / (width * 1.4));
      x *= factor;
      z *= factor;
    }
    p.setXYZ(i, x, y, z * 0.92);
  }
  geo.computeVertexNormals();
  return geo;
}

/**
 * Mirrors geometry vertices along local X and flips triangle winding so
 * scale remains strictly (+1, +1, +1) and normals/STL export never invert.
 */
function mirrorMeshGeometrySafe(mesh) {
  if (!mesh?.geometry?.attributes?.position) return;
  const wasMerged = ensureUnmergedOuterShell(mesh);
  const geo = mesh.geometry;
  const pos = geo.attributes.position;

  if (!mesh.userData.undoStack) mesh.userData.undoStack = [];
  mesh.userData.undoStack.push(new Float32Array(pos.array));

  for (let i = 0; i < pos.count; i++) {
    pos.setX(i, -pos.getX(i));
  }
  pos.needsUpdate = true;

  if (geo.index) {
    const idx = geo.index.array;
    for (let i = 0; i < idx.length; i += 3) {
      const tmp = idx[i + 1];
      idx[i + 1] = idx[i + 2];
      idx[i + 2] = tmp;
    }
    geo.index.needsUpdate = true;
  } else {
    for (let i = 0; i < pos.count; i += 3) {
      const x1 = pos.getX(i + 1), y1 = pos.getY(i + 1), z1 = pos.getZ(i + 1);
      pos.setXYZ(i + 1, pos.getX(i + 2), pos.getY(i + 2), pos.getZ(i + 2));
      pos.setXYZ(i + 2, x1, y1, z1);
    }
    pos.needsUpdate = true;
  }

  geo.computeVertexNormals();
  geo.computeBoundingBox();
  mesh.userData.basePositions = new Float32Array(pos.array);
  if (wasMerged) mergeHollowCrownWithIntaglio();
  requestRender();
}

export async function placeLibraryToothForActiveUnit(showNeighbourFlash = true) {
  saveCurrentMarginEntry();
  const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  if (!fdi) {
    showHintBanner('⚠️ Please select a tooth on the FDI chart first!', true, 2600);
    return null;
  }

  const rtype = DESIGN_STATE.orderTeeth[fdi] || 'crown';
  const entry = MARGIN_STATE.savedMargins.get(fdi);
  const marginPts = entry?.controlPoints?.length >= 3 ? entry.controlPoints : MARGIN_STATE.controlPoints;

  if (!marginPts || marginPts.length < 3) {
    showHintBanner('⚠️ Trace and close a margin line first (Step 1)!', true, 2600);
    return null;
  }

  const statusEl = document.getElementById('lib-tooth-status');
  if (statusEl) statusEl.textContent = 'Loading GLB...';

  const lib = getActiveLibrary();
  const { url, note } = resolveToothUrl(fdi, rtype);
  let geo = null;

  try {
    geo = await fetchWeldedGlbGeometry(url);
    if (statusEl) statusEl.textContent = `${lib.name.split('(')[0].trim()}${note}`;
  } catch (e1) {
    try {
      geo = await fetchWeldedGlbGeometry(`./teeth/tooth-${fdi}.glb`);
      if (statusEl) statusEl.textContent = 'Legacy GLB';
    } catch (e2) {
      geo = createProceduralFallbackCrown(fdi);
      if (statusEl) statusEl.textContent = 'Fallback Mesh';
    }
  }

  geo.computeBoundingBox();
  const rawCenter = geo.boundingBox.getCenter(new THREE.Vector3());
  geo.translate(-rawCenter.x, -rawCenter.y, -rawCenter.z);

  if (lib.id === 'dannydesigner_5') {
    geo.rotateX(-Math.PI / 2);
  }

  geo.computeBoundingBox();
  const curSize = geo.boundingBox.getSize(new THREE.Vector3());
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;

  const nbr = extractMesialDistalNeighbours(fdi);
  if (nbr && showNeighbourFlash) flashNeighbourPreview(nbr, 2200);

  const mBox = new THREE.Box3().setFromPoints(marginPts);
  const mSize = mBox.getSize(new THREE.Vector3());
  const mCenter = new THREE.Vector3();
  marginPts.forEach(p => mCenter.add(p));
  mCenter.divideScalar(marginPts.length);

  const yAxis = (nbr?.axis || DESIGN_STATE.customInsertionAxis || entry?.insertionAxis || MARGIN_STATE.insertionAxis || new THREE.Vector3(0, 1, 0)).clone().normalize();
  let xAxis = nbr?.mdDir ? nbr.mdDir.clone().normalize() : new THREE.Vector3(1, 0, 0);
  if (Math.abs(xAxis.dot(yAxis)) > 0.92) xAxis.set(0, 0, 1);
  let zAxis = new THREE.Vector3().crossVectors(xAxis, yAxis).normalize();
  xAxis.crossVectors(yAxis, zAxis).normalize();
  if (nbr?.blDir && zAxis.dot(nbr.blDir) < 0) {
    xAxis.negate();
    zAxis.negate();
  }

  // Anchor bottom at lowest scalloped margin point (crucial for anterior teeth like #11)
  let minMarginH = 0;
  for (let i = 0; i < marginPts.length; i++) {
    const h = marginPts[i].clone().sub(mCenter).dot(yAxis);
    if (h < minMarginH) minMarginH = h;
  }

  const targetMD = nbr
    ? Math.max(4.5 * mm, (nbr.gapWidthMm + 0.06) * mm)
    : Math.max(mSize.x, mSize.z, 5.2 * mm) * 1.12;
  const targetBL = nbr
    ? Math.max(4.2 * mm, nbr.blWidthMm * mm)
    : targetMD * (curSize.z / Math.max(0.01, curSize.x));
  const targetH = nbr
    ? Math.max(4.8 * mm, (nbr.occlusalTopMm * mm - minMarginH) + 0.20 * mm)
    : targetMD * (curSize.y / Math.max(0.01, curSize.x));

  const sX = targetMD / Math.max(0.01, curSize.x);
  const sZ = Math.max(sX * 0.72, Math.min(sX * 1.35, targetBL / Math.max(0.01, curSize.z)));
  const sY = Math.max(sX * 0.72, Math.min(sX * 1.48, targetH / Math.max(0.01, curSize.y)));

  geo.scale(sX, sY, sZ);
  geo.computeBoundingBox();
  geo.translate(0, -geo.boundingBox.min.y, 0);
  geo.computeBoundingBox();
  geo.computeVertexNormals();

  const basisMat = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  const quat = new THREE.Quaternion().setFromRotationMatrix(basisMat);

  const oldMesh = unitCrownMeshes.get(fdi);
  if (oldMesh) {
    if (gizmo.object === oldMesh) gizmo.detach();
    restorationsRoot.remove(oldMesh);
    oldMesh.userData?.preMergeOuterGeo?.dispose();
    oldMesh.geometry?.dispose();
    oldMesh.material?.dispose();
  }

  const mat = buildCrownShaderMaterial(DESIGN_STATE, false);
  const mesh = new THREE.Mesh(geo, mat);

  const placePos = mCenter.clone().addScaledVector(yAxis, minMarginH - 0.05 * mm);
  if (nbr && Math.abs(nbr.centerOffsetMD) > 0.01) {
    placePos.addScaledVector(nbr.mdDir, nbr.centerOffsetMD);
  }
  mesh.position.copy(placePos);
  mesh.quaternion.copy(quat);

  mesh.name = `Restoration_${fdi}_${rtype}`;
  mesh.userData = {
    isCrown: true,
    fdi,
    center: mCenter.clone(),
    upAxis: yAxis.clone(),
    basePositions: new Float32Array(geo.attributes.position.array),
    neighbors: buildVertexAdjacency(geo),
    undoStack: [],
    adapted: false,
    thicknessChecked: false,
    hollowMerged: false,
    preMergeOuterGeo: null,
    preMergeTransform: null
  };

  restorationsRoot.add(mesh);
  unitCrownMeshes.set(fdi, mesh);
  DESIGN_STATE.crownMeshes = Array.from(unitCrownMeshes.values());
  DESIGN_STATE.isGenerated = true;

  resetProportionSlidersUI();
  attachCrownGizmoToActiveUnit();
  requestRender();

  const nbrTxt = nbr && nbr.neighbourCount > 0
    ? ` (${nbr.neighbourCount} neighbour${nbr.neighbourCount > 1 ? 's' : ''} • ${nbr.gapWidthMm.toFixed(1)}mm)`
    : '';
  showHintBanner(`🦷 <b>Auto-Placed #${fdi}${nbrTxt}</b> — Fine-tune or tap <b>🧲 Adapt</b>`, true, 3600);
  return mesh;
}

export function adaptActiveCrownToMargin() {
  const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  const mesh = fdi ? unitCrownMeshes.get(fdi) : null;
  if (!mesh) {
    showHintBanner('⚠️ Place a library tooth first!', true, 2200);
    return false;
  }

  ensureUnmergedOuterShell(mesh);

  const entry = MARGIN_STATE.savedMargins.get(fdi);
  const marginPts = entry?.denseMarginPolyline?.length >= 6
    ? entry.denseMarginPolyline
    : (entry?.controlPoints?.length >= 3 ? entry.controlPoints : MARGIN_STATE.controlPoints);

  if (!marginPts || marginPts.length < 3) {
    showHintBanner('⚠️ No closed margin line found for this tooth.', true, 2200);
    return false;
  }

  const posAttr = mesh.geometry.attributes.position;
  mesh.userData.undoStack.push(new Float32Array(posAttr.array));
  if (mesh.userData.undoStack.length > 14) mesh.userData.undoStack.shift();

  mesh.updateMatrixWorld(true);
  const worldMat = mesh.matrixWorld.clone();
  const invWorldMat = worldMat.clone().invert();

  const curve = new THREE.CatmullRomCurve3(marginPts, true, 'centripetal', 0.5);
  const marginSamples = curve.getPoints(180);
  const axis = (DESIGN_STATE.customInsertionAxis || entry?.insertionAxis || MARGIN_STATE.insertionAxis || new THREE.Vector3(0, 1, 0)).clone().normalize();
  const marginCenter = new THREE.Vector3();
  marginSamples.forEach(p => marginCenter.add(p));
  marginCenter.divideScalar(marginSamples.length);

  const worldVerts = [];
  let minH = Infinity;
  let maxH = -Infinity;
  const v = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
    const h = v.clone().sub(marginCenter).dot(axis);
    if (h < minH) minH = h;
    if (h > maxH) maxH = h;
    worldVerts.push({ pos: v.clone(), h });
  }

  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
  const blendBand = Math.max(1.4 * mm, (DESIGN_STATE.params.adaptHeight || 2.1) * mm);
  const crownHeight = Math.max(2.0 * mm, maxH - minH);
  const cervicalThreshold = minH + Math.min(blendBand, crownHeight * 0.44);
  const rtype = DESIGN_STATE.orderTeeth[fdi] || 'crown';
  const marginLipOut = (rtype === 'coping' ? 0.05 : Math.max(0.08, (DESIGN_STATE.params.marginThickness || 0.16) * 0.5)) * mm;
  const taubinWeights = new Float32Array(posAttr.count);

  for (let i = 0; i < worldVerts.length; i++) {
    const w = worldVerts[i];
    if (w.h <= cervicalThreshold) {
      const t = Math.max(0, Math.min(1, (cervicalThreshold - w.h) / Math.max(0.01, cervicalThreshold - minH)));
      const weight = 0.5 - 0.5 * Math.cos(t * Math.PI);

      let bestDistSq = Infinity;
      let closest = marginSamples[0];
      for (let j = 0; j < marginSamples.length; j++) {
        const dSq = w.pos.distanceToSquared(marginSamples[j]);
        if (dSq < bestDistSq) {
          bestDistSq = dSq;
          closest = marginSamples[j];
        }
      }

      const radial = closest.clone().sub(marginCenter);
      radial.addScaledVector(axis, -radial.dot(axis));
      if (radial.lengthSq() > 1e-6) radial.normalize();

      const targetPt = closest.clone().addScaledVector(radial, marginLipOut);
      if (t > 0.76) {
        const snapT = (t - 0.76) / 0.24;
        w.pos.lerp(targetPt, Math.min(1, weight * 0.88 + snapT * 0.12));
        taubinWeights[i] = (1 - snapT) * 0.35;
      } else {
        const blendedTarget = targetPt.clone().addScaledVector(axis, w.h - closest.clone().sub(marginCenter).dot(axis));
        w.pos.lerp(blendedTarget, weight * 0.82);
        taubinWeights[i] = Math.sin(t * Math.PI) * 0.90;
      }

      w.pos.applyMatrix4(invWorldMat);
      posAttr.setXYZ(i, w.pos.x, w.pos.y, w.pos.z);
    }
  }

  if (!mesh.userData.neighbors && mesh.geometry.index) {
    mesh.userData.neighbors = buildVertexAdjacency(mesh.geometry);
  }
  taubinSmoothMasked(posAttr, mesh.userData.neighbors, taubinWeights, 3);

  posAttr.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
  mesh.geometry.computeBoundingBox();
  mesh.userData.adapted = true;

  requestRender();
  showHintBanner(`🧲 <b>Adapted #${fdi} to Margin</b> (0.08mm lip + Taubin smooth)`, true, 2800);
  return true;
}

export function enforceMinimumCrownThickness(showBanner = true) {
  const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  const mesh = fdi ? unitCrownMeshes.get(fdi) : null;
  if (!mesh) {
    if (showBanner) showHintBanner('⚠️ Place a crown first!', true, 2200);
    return { fixedCount: 0, minFoundMm: 0 };
  }

  // Safely unwrap if already hollow-merged so we ONLY thicken the outer wall
  const wasMerged = ensureUnmergedOuterShell(mesh);

  const intaglio = buildCrownBottomsSurfaceData(false);
  if (!intaglio?.geometry) {
    if (showBanner) showHintBanner('⚠️ No prepared die intaglio found.', true, 2200);
    return { fixedCount: 0, minFoundMm: 0 };
  }

  const inPos = intaglio.geometry.attributes.position;
  const cellSize = 1.2 * intaglio.mm;
  const grid = new Map();
  for (let i = 0; i < inPos.count; i++) {
    const x = inPos.getX(i), y = inPos.getY(i), z = inPos.getZ(i);
    const key = `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)},${Math.floor(z / cellSize)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(x, y, z);
  }

  mesh.updateMatrixWorld(true);
  const worldMat = mesh.matrixWorld.clone();
  const invWorldMat = worldMat.clone().invert();
  const normMat = new THREE.Matrix3().getNormalMatrix(worldMat);

  const posAttr = mesh.geometry.attributes.position;
  const normAttr = mesh.geometry.attributes.normal;
  mesh.userData.undoStack.push(new Float32Array(posAttr.array));
  if (mesh.userData.undoStack.length > 14) mesh.userData.undoStack.shift();

  const mm = intaglio.mm;
  const axis = intaglio.axis;
  const mCenter = intaglio.center;
  const dieSpanH = Math.max(1.5 * mm, intaglio.maxDieH - intaglio.minDieH);

  const wallMin = Math.max(0.35, DESIGN_STATE.params.minThickness || 0.60);
  const occMin = Math.max(wallMin, DESIGN_STATE.params.occlusalMinThickness || 1.00);

  const vW = new THREE.Vector3();
  const nW = new THREE.Vector3();
  const nearPt = new THREE.Vector3();
  const pushDir = new THREE.Vector3();
  const smoothWeights = new Float32Array(posAttr.count);

  let fixedCount = 0;
  let minObservedMm = Infinity;

  for (let i = 0; i < posAttr.count; i++) {
    vW.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
    const relH = vW.clone().sub(mCenter).dot(axis);
    if (relH < intaglio.minDieH + 0.35 * mm) continue;

    const gx = Math.floor(vW.x / cellSize);
    const gy = Math.floor(vW.y / cellSize);
    const gz = Math.floor(vW.z / cellSize);

    let bestSq = Infinity;
    let found = false;

    for (let dx = -1; dx <= 1; dx++) {
      for (let dy = -1; dy <= 1; dy++) {
        for (let dz = -1; dz <= 1; dz++) {
          const bucket = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
          if (!bucket) continue;
          for (let k = 0; k < bucket.length; k += 3) {
            const dSq = (vW.x - bucket[k]) ** 2 + (vW.y - bucket[k + 1]) ** 2 + (vW.z - bucket[k + 2]) ** 2;
            if (dSq < bestSq) {
              bestSq = dSq;
              nearPt.set(bucket[k], bucket[k + 1], bucket[k + 2]);
              found = true;
            }
          }
        }
      }
    }

    if (!found) continue;
    const distMm = Math.sqrt(bestSq) / mm;
    if (distMm < minObservedMm) minObservedMm = distMm;

    const hFromMarginMm = Math.max(0, (relH - intaglio.minDieH) / mm);
    const marginRamp = smoothstep(0.25, 1.35, hFromMarginMm);
    const occRamp = smoothstep(0.60, 0.90, (relH - intaglio.minDieH) / dieSpanH);
    const requiredMm = 0.08 + marginRamp * ((wallMin + occRamp * (occMin - wallMin)) - 0.08);

    nW.fromBufferAttribute(normAttr, i).applyMatrix3(normMat).normalize();
    pushDir.subVectors(vW, nearPt);
    const isInsideDie = pushDir.dot(nW) < 0;

    if (isInsideDie || distMm < requiredMm) {
      const targetDir = (pushDir.lengthSq() > 1e-6 && !isInsideDie)
        ? pushDir.normalize().multiplyScalar(0.55).addScaledVector(nW, 0.45).normalize()
        : nW.clone();
      const neededPushMm = isInsideDie ? (distMm + requiredMm) : (requiredMm - distMm);
      vW.addScaledVector(targetDir, Math.min(2.2, neededPushMm) * mm);
      vW.applyMatrix4(invWorldMat);
      posAttr.setXYZ(i, vW.x, vW.y, vW.z);
      smoothWeights[i] = 0.85;
      fixedCount++;
    }
  }

  if (fixedCount > 0) {
    if (!mesh.userData.neighbors && mesh.geometry.index) {
      mesh.userData.neighbors = buildVertexAdjacency(mesh.geometry);
    }
    taubinSmoothMasked(posAttr, mesh.userData.neighbors, smoothWeights, 2);
    posAttr.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    mesh.geometry.computeBoundingBox();
  }

  intaglio.geometry.dispose();
  mesh.userData.thicknessChecked = true;

  // If it was already merged, cleanly re-merge the thickened outer shell
  if (wasMerged) {
    mergeHollowCrownWithIntaglio(false);
  }
  requestRender();

  if (showBanner) {
    showHintBanner(
      fixedCount > 0
        ? `🛡️ <b>Min Thickness Enforced</b> — Thickened ${fixedCount} thin areas (Wall ≥ ${wallMin.toFixed(2)}mm, Occ ≥ ${occMin.toFixed(2)}mm)`
        : `✅ <b>Wall Thickness OK</b> (Min ${minObservedMm < 50 ? minObservedMm.toFixed(2) : wallMin.toFixed(2)}mm)`,
      true,
      3200
    );
  }
  return { fixedCount, minFoundMm: minObservedMm };
}

/**
 * Extracts angularly ordered vertices of the LARGEST boundary loop around `center`.
 */
function extractOrderedLargestBoundaryRim(positionsArr, indicesArr, center, axis, t1, t2) {
  if (!indicesArr || indicesArr.length < 3) return [];
  const edgeMap = new Map();
  const add = (u, v) => {
    const key = u < v ? `${u}_${v}` : `${v}_${u}`;
    edgeMap.set(key, (edgeMap.get(key) || 0) + 1);
  };
  for (let i = 0; i < indicesArr.length; i += 3) {
    add(indicesArr[i], indicesArr[i + 1]);
    add(indicesArr[i + 1], indicesArr[i + 2]);
    add(indicesArr[i + 2], indicesArr[i]);
  }

  const bAdj = new Map();
  edgeMap.forEach((cnt, key) => {
    if (cnt === 1) {
      const [u, v] = key.split('_').map(Number);
      if (!bAdj.has(u)) bAdj.set(u, []);
      if (!bAdj.has(v)) bAdj.set(v, []);
      bAdj.get(u).push(v);
      bAdj.get(v).push(u);
    }
  });

  const visited = new Set();
  let bestComp = [];
  for (const start of bAdj.keys()) {
    if (visited.has(start)) continue;
    const comp = [];
    const queue = [start];
    visited.add(start);
    while (queue.length > 0) {
      const cur = queue.pop();
      comp.push(cur);
      const nbrs = bAdj.get(cur) || [];
      for (let k = 0; k < nbrs.length; k++) {
        if (!visited.has(nbrs[k])) {
          visited.add(nbrs[k]);
          queue.push(nbrs[k]);
        }
      }
    }
    if (comp.length > bestComp.length) bestComp = comp;
  }

  const rim = [];
  for (let k = 0; k < bestComp.length; k++) {
    const vi = bestComp[k];
    const x = positionsArr[vi * 3];
    const y = positionsArr[vi * 3 + 1];
    const z = positionsArr[vi * 3 + 2];
    const rx = x - center.x, ry = y - center.y, rz = z - center.z;
    const u = rx * t1.x + ry * t1.y + rz * t1.z;
    const v = rx * t2.x + ry * t2.y + rz * t2.z;
    rim.push({ pt: new THREE.Vector3(x, y, z), angle: Math.atan2(v, u) });
  }

  rim.sort((a, b) => a.angle - b.angle);
  return rim;
}

function stitchTwoRimsPolarZipper(outerRim, innerRim, axis) {
  const outTris = [];
  const nO = outerRim.length;
  const nI = innerRim.length;
  if (nO < 3 || nI < 3) return outTris;

  const pushOrientedTri = (a, b, c) => {
    const e1 = new THREE.Vector3().subVectors(b, a);
    const e2 = new THREE.Vector3().subVectors(c, a);
    const fn = new THREE.Vector3().crossVectors(e1, e2);
    if (fn.dot(axis) > 0) {
      outTris.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
    } else {
      outTris.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    }
  };

  let i = 0, j = 0;
  const totalSteps = nO + nI;
  for (let step = 0; step < totalSteps; step++) {
    const oCur = outerRim[i % nO];
    const oNext = outerRim[(i + 1) % nO];
    const iCur = innerRim[j % nI];
    const iNext = innerRim[(j + 1) % nI];

    const angO = i + 1 < nO ? oNext.angle : oNext.angle + Math.PI * 2;
    const angI = j + 1 < nI ? iNext.angle : iNext.angle + Math.PI * 2;

    if (i < nO && (j >= nI || angO <= angI)) {
      pushOrientedTri(oCur.pt, oNext.pt, iCur.pt);
      i++;
    } else if (j < nI) {
      pushOrientedTri(oCur.pt, iNext.pt, iCur.pt);
      j++;
    }
  }
  return outTris;
}

export function mergeHollowCrownWithIntaglio(showBanner = true) {
  const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  const mesh = fdi ? unitCrownMeshes.get(fdi) : null;
  if (!mesh) {
    if (showBanner) showHintBanner('⚠️ Place a crown in Step 4 (Anatomy) first!', true, 2400);
    return false;
  }

  // If already merged, cleanly restore outer shell first so re-merging never duplicates intaglio
  ensureUnmergedOuterShell(mesh);

  if (!mesh.userData.adapted) {
    adaptActiveCrownToMargin();
  }
  if (!mesh.userData.thicknessChecked) {
    enforceMinimumCrownThickness(false);
  }

  const intaglioData = buildCrownBottomsSurfaceData(false);
  if (!intaglioData?.geometry) {
    if (showBanner) showHintBanner('⚠️ Could not extract prepared die intaglio — check margin loop.', true, 2600);
    return false;
  }

  // Save outer shell snapshot before replacing geometry with hollow merged shell
  mesh.userData.preMergeOuterGeo?.dispose();
  mesh.userData.preMergeOuterGeo = mesh.geometry.clone();
  mesh.userData.preMergeTransform = {
    pos: mesh.position.clone(),
    quat: mesh.quaternion.clone(),
    scale: mesh.scale.clone()
  };

  mesh.updateMatrixWorld(true);
  const worldMat = mesh.matrixWorld.clone();
  const detNeg = worldMat.determinant() < 0;
  const { axis, center: mCenter, t1, t2, mm } = intaglioData;

  const outerGeoWorld = mesh.geometry.clone();
  outerGeoWorld.applyMatrix4(worldMat);

  // Guard winding if any negative scale ever occurred
  if (detNeg && outerGeoWorld.index) {
    const arr = outerGeoWorld.index.array;
    for (let k = 0; k < arr.length; k += 3) {
      const tmp = arr[k + 1]; arr[k + 1] = arr[k + 2]; arr[k + 2] = tmp;
    }
  }
  outerGeoWorld.computeVertexNormals();

  const oPos = outerGeoWorld.attributes.position;
  const oIdx = outerGeoWorld.index;
  const triCount = oIdx ? Math.floor(oIdx.count / 3) : Math.floor(oPos.count / 3);

  let minH = Infinity;
  const vH = new Float32Array(oPos.count);
  const vTmp = new THREE.Vector3();
  for (let i = 0; i < oPos.count; i++) {
    vTmp.fromBufferAttribute(oPos, i);
    const h = vTmp.clone().sub(mCenter).dot(axis);
    vH[i] = h;
    if (h < minH) minH = h;
  }

  const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fNorm = new THREE.Vector3();
  const keptOuterPositions = [];
  const capCutoffH = minH + 0.72 * mm;

  for (let t = 0; t < triCount; t++) {
    const i0 = oIdx ? oIdx.getX(t * 3) : t * 3;
    const i1 = oIdx ? oIdx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = oIdx ? oIdx.getX(t * 3 + 2) : t * 3 + 2;

    vA.fromBufferAttribute(oPos, i0);
    vB.fromBufferAttribute(oPos, i1);
    vC.fromBufferAttribute(oPos, i2);

    e1.subVectors(vB, vA);
    e2.subVectors(vC, vA);
    fNorm.crossVectors(e1, e2).normalize();

    const avgH = (vH[i0] + vH[i1] + vH[i2]) / 3;
    if (fNorm.dot(axis) < -0.28 && avgH < capCutoffH) continue;

    keptOuterPositions.push(vA.x, vA.y, vA.z, vB.x, vB.y, vB.z, vC.x, vC.y, vC.z);
  }

  let outerRim = [];
  if (keptOuterPositions.length >= 9) {
    const openOuterRaw = new THREE.BufferGeometry();
    openOuterRaw.setAttribute('position', new THREE.Float32BufferAttribute(keptOuterPositions, 3));
    const openOuterWelded = BufferGeometryUtils.mergeVertices(openOuterRaw, 1e-4);
    openOuterRaw.dispose();
    if (openOuterWelded.index) {
      outerRim = extractOrderedLargestBoundaryRim(
        openOuterWelded.attributes.position.array,
        openOuterWelded.index.array,
        mCenter, axis, t1, t2
      );
    }
    openOuterWelded.dispose();
  }

  const inGeo = intaglioData.geometry;
  const inPos = inGeo.attributes.position;
  const inIdx = inGeo.index;
  const inTriCount = inIdx ? Math.floor(inIdx.count / 3) : Math.floor(inPos.count / 3);
  const keptInnerPositions = [];

  for (let t = 0; t < inTriCount; t++) {
    const i0 = inIdx ? inIdx.getX(t * 3) : t * 3;
    const i1 = inIdx ? inIdx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = inIdx ? inIdx.getX(t * 3 + 2) : t * 3 + 2;
    keptInnerPositions.push(
      inPos.getX(i0), inPos.getY(i0), inPos.getZ(i0),
      inPos.getX(i2), inPos.getY(i2), inPos.getZ(i2),
      inPos.getX(i1), inPos.getY(i1), inPos.getZ(i1)
    );
  }

  const innerRim = inIdx
    ? extractOrderedLargestBoundaryRim(inPos.array, inIdx.array, mCenter, axis, t1, t2)
    : [];

  const stitchPositions = stitchTwoRimsPolarZipper(outerRim, innerRim, axis);

  const combined = new Float32Array(keptOuterPositions.length + keptInnerPositions.length + stitchPositions.length);
  combined.set(keptOuterPositions, 0);
  combined.set(keptInnerPositions, keptOuterPositions.length);
  combined.set(stitchPositions, keptOuterPositions.length + keptInnerPositions.length);

  const rawMerged = new THREE.BufferGeometry();
  rawMerged.setAttribute('position', new THREE.BufferAttribute(combined, 3));
  const weldedMerged = BufferGeometryUtils.mergeVertices(rawMerged, 1e-4);
  rawMerged.dispose();
  outerGeoWorld.dispose();
  inGeo.dispose();
  weldedMerged.computeVertexNormals();
  weldedMerged.computeBoundingBox();

  detachCrownGizmo();
  mesh.geometry?.dispose();
  mesh.geometry = weldedMerged;
  mesh.position.set(0, 0, 0);
  mesh.quaternion.identity();
  mesh.scale.set(1, 1, 1);
  mesh.userData.neighbors = buildVertexAdjacency(weldedMerged);
  mesh.userData.hollowMerged = true;
  mesh.userData.adapted = true;

  mesh.material?.dispose();
  mesh.material = buildCrownShaderMaterial(DESIGN_STATE, false);

  requestRender();
  if (showBanner) {
    showHintBanner(
      `✨ <b>Watertight Hollow Crown Merged!</b> (${Math.round(stitchPositions.length / 9)} margin collar tris)`,
      true,
      3600
    );
  }
  return true;
}

export function refreshAllCrownMaterials() {
  unitCrownMeshes.forEach((mesh) => {
    const hasColors = Boolean(mesh.geometry?.attributes?.color);
    const useVC = hasColors && DESIGN_STATE.heatmapEnabled;
    mesh.material?.dispose();
    mesh.material = buildCrownShaderMaterial(DESIGN_STATE, useVC);
  });
  requestRender();
}

function resetProportionSlidersUI() {
  const pairs = [
    ['scale-md', 'val-scale-md'],
    ['scale-bl', 'val-scale-bl'],
    ['scale-oc', 'val-scale-oc']
  ];
  pairs.forEach(([sId, vId]) => {
    const s = document.getElementById(sId);
    const v = document.getElementById(vId);
    if (s) s.value = '1.00';
    if (v) v.textContent = '1.00×';
  });
}

export function bindCrownAnatomyControls({ onCrownChanged } = {}) {
  document.getElementById('select-library')?.addEventListener('change', (e) => {
    DESIGN_STATE.selectedLibId = e.target.value;
    placeLibraryToothForActiveUnit(true).then(() => {
      if (typeof onCrownChanged === 'function') onCrownChanged();
    });
  });

  document.getElementById('btn-place-tooth')?.addEventListener('click', () => {
    placeLibraryToothForActiveUnit(true).then(() => {
      if (typeof onCrownChanged === 'function') onCrownChanged();
    });
  });

  document.getElementById('btn-detect-neighbours')?.addEventListener('click', () => {
    placeLibraryToothForActiveUnit(true).then(() => {
      if (typeof onCrownChanged === 'function') onCrownChanged();
    });
  });

  document.querySelectorAll('#step-pane-anatomy [data-gizmo]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#step-pane-anatomy [data-gizmo]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentGizmoMode = btn.dataset.gizmo || 'translate';
      attachCrownGizmoToActiveUnit();
    });
  });

  document.getElementById('btn-rot-x90')?.addEventListener('click', () => {
    const m = getActiveCrownMesh();
    if (m) { m.rotateX(Math.PI / 2); requestRender(); showToast('↻ Rotated X +90°'); }
  });

  document.getElementById('btn-rot-z180')?.addEventListener('click', () => {
    const m = getActiveCrownMesh();
    if (m) { m.rotateZ(Math.PI); requestRender(); showToast('⇅ Flipped 180°'); }
  });

  document.getElementById('btn-mirror-tooth')?.addEventListener('click', () => {
    const m = getActiveCrownMesh();
    if (m) { mirrorMeshGeometrySafe(m); showToast('⇄ Mirrored Mesial / Distal (Winding Safe)'); }
  });

  document.getElementById('btn-adapt-margin')?.addEventListener('click', () => {
    adaptActiveCrownToMargin();
    if (typeof onCrownChanged === 'function') onCrownChanged();
  });

  const btnGhost = document.getElementById('btn-crown-ghost');
  btnGhost?.addEventListener('click', () => {
    DESIGN_STATE.isTranslucent = !DESIGN_STATE.isTranslucent;
    btnGhost.classList.toggle('active', DESIGN_STATE.isTranslucent);
    refreshAllCrownMaterials();
  });

  const bindScale = (sId, vId, axisKey) => {
    document.getElementById(sId)?.addEventListener('input', (e) => {
      const val = parseFloat(e.target.value);
      const vEl = document.getElementById(vId);
      if (vEl) vEl.textContent = `${val.toFixed(2)}×`;
      const m = getActiveCrownMesh();
      if (m) {
        m.scale[axisKey] = val;
        requestRender();
      }
    });
  };
  bindScale('scale-md', 'val-scale-md', 'x');
  bindScale('scale-oc', 'val-scale-oc', 'y');
  bindScale('scale-bl', 'val-scale-bl', 'z');
}
