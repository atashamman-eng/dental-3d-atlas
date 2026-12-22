/* ==========================================================================
   Step 4 & Step 7 Core (v69 — Rust/WASM Solid Assembly + DQ Smart Placement)
   - Manual Mode: 1:1 Real Library Size, Independent MD/BL/OC Sliders (Free),
     Gizmo, Flips & Live Margin Lock (True Sub-Margin Trim + 4-Ring Loft)
   - Smart Fit Gap / Auto Placement: Healthy Neighbour Peak Elevation Solver
     (filters adjacent prepared stumps, applies FDI offsets & Curve of Spee
     tilt, respects antagonist ceiling & occlusal min-thickness floor)
   - Watertight Merge (`mergeHollowCrownWithIntaglio`): Uses DentCraft Rust/WASM
     `build_crown` (0.08mm mitred collar + unfold_band + 0.1mm thicken +
     edge-face crossings check + polar watertight stitch) with JS fallback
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
import {
  buildCrownBottomsSurfaceData,
  buildCrownBottomsSurfaceDataWasm
} from './crown_bottoms.js';
import {
  extractMesialDistalNeighbours,
  getDetectedNeighbours,
  flashNeighbourPreview
} from './neighbours.js';
import {
  buildCrownSolidWasm,
  wasmResultToGeometry
} from '../wasm/wasm_client.js';

const gltfLoader = new GLTFLoader();
const FDI_TARGET_MM = { 1: 8.6, 2: 6.7, 3: 7.7, 4: 7.1, 5: 6.9, 6: 10.6, 7: 9.6, 8: 8.7 };

let currentGizmoMode = 'translate';
let lockAspectRatio = false; // FREE by default so Width, Thick & Height scale independently
let isGizmoDragging = false;
let liveLockRafPending = false;
const unitCrownMeshes = new Map(); // fdi -> THREE.Mesh
const marginSampleCache = new Map(); // fdi -> PolarMarginTable

const gizmo = new TransformControls(camera, renderer.domElement);
gizmo.setSize(0.78);
gizmo.addEventListener('dragging-changed', (e) => {
  isGizmoDragging = Boolean(e.value);
  controls.enabled = !e.value;
  if (!isGizmoDragging) {
    const m = getActiveCrownMesh();
    if (m?.userData?.liveMarginLock) {
      applyLiveMarginLockToMesh(m, true, false);
    }
  }
});
gizmo.addEventListener('change', () => {
  syncSizePanelFromMesh();
  const m = getActiveCrownMesh();
  if (m?.userData?.liveMarginLock && isGizmoDragging && !liveLockRafPending) {
    liveLockRafPending = true;
    requestAnimationFrame(() => {
      liveLockRafPending = false;
      const cur = getActiveCrownMesh();
      if (cur?.userData?.liveMarginLock) {
        applyLiveMarginLockToMesh(cur, true, true);
      }
    });
  }
  requestRender();
});
scene.add(gizmo);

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

function taubinSmoothMasked(posAttr, neighbors, weights, passes = 2) {
  if (!neighbors || !posAttr) return;
  const nV = posAttr.count;
  const steps = [0.15, -0.16];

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

function alignLibraryToothOcclusalUp(geo, libId, fdi) {
  geo.computeBoundingBox();
  const c0 = geo.boundingBox.getCenter(new THREE.Vector3());
  geo.translate(-c0.x, -c0.y, -c0.z);

  const pos = geo.attributes.position;
  const idx = geo.index;
  let alignedByCervix = false;

  if (pos && idx && idx.count >= 9) {
    const edgeCount = new Map();
    const arr = idx.array;
    const addE = (u, v) => {
      const k = u < v ? `${u}_${v}` : `${v}_${u}`;
      edgeCount.set(k, (edgeCount.get(k) || 0) + 1);
    };
    for (let i = 0; i < arr.length; i += 3) {
      addE(arr[i], arr[i + 1]);
      addE(arr[i + 1], arr[i + 2]);
      addE(arr[i + 2], arr[i]);
    }

    const bVerts = new Set();
    edgeCount.forEach((cnt, key) => {
      if (cnt === 1) {
        const [u, v] = key.split('_').map(Number);
        bVerts.add(u);
        bVerts.add(v);
      }
    });

    if (bVerts.size >= 6) {
      const cervixCenter = new THREE.Vector3();
      bVerts.forEach(vi => {
        cervixCenter.x += pos.getX(vi);
        cervixCenter.y += pos.getY(vi);
        cervixCenter.z += pos.getZ(vi);
      });
      cervixCenter.divideScalar(bVerts.size);

      const meshCenter = new THREE.Vector3();
      for (let i = 0; i < pos.count; i++) {
        meshCenter.x += pos.getX(i);
        meshCenter.y += pos.getY(i);
        meshCenter.z += pos.getZ(i);
      }
      meshCenter.divideScalar(pos.count);

      const upDir = meshCenter.sub(cervixCenter);
      if (upDir.lengthSq() > 1e-4) {
        upDir.normalize();
        const q = new THREE.Quaternion().setFromUnitVectors(upDir, new THREE.Vector3(0, 1, 0));
        geo.applyQuaternion(q);
        alignedByCervix = true;
      }
    }
  }

  if (!alignedByCervix && libId === 'dannydesigner_5') {
    const isUpper = Number(fdi) < 30;
    geo.rotateX(isUpper ? Math.PI / 2 : -Math.PI / 2);
  }

  if (pos && pos.count >= 12) {
    let cxx = 0, cxz = 0, czz = 0;
    for (let i = 0; i < pos.count; i++) {
      const x = pos.getX(i), z = pos.getZ(i);
      cxx += x * x;
      cxz += x * z;
      czz += z * z;
    }
    const pcaAngle = 0.5 * Math.atan2(2 * cxz, cxx - czz);
    if (Math.abs(pcaAngle) > 0.08 && Math.abs(pcaAngle) < Math.PI * 0.48) {
      geo.rotateY(pcaAngle);
    }
  }

  geo.computeBoundingBox();
  const c1 = geo.boundingBox.getCenter(new THREE.Vector3());
  geo.translate(-c1.x, -geo.boundingBox.min.y, -c1.z);
  geo.computeBoundingBox();
  geo.computeVertexNormals();
}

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
  mesh.userData.wasmSolidReady = false;
  syncSizePanelFromMesh();
  return true;
}

/**
 * Replaces the active crown mesh geometry with a watertight world-space mesh
 * returned from DentCraft Rust/WASM (`build_crown` or `adapt_contacts`).
 */
export function applyWasmSolidToCrownMesh(mesh, wasmRes, mmScale = 1.0) {
  if (!mesh || !wasmRes?.ok || !wasmRes.positionsF32?.length) return false;

  const geo = wasmResultToGeometry(wasmRes, mmScale);
  detachCrownGizmo();
  mesh.geometry?.dispose();
  mesh.geometry = geo;
  mesh.position.set(0, 0, 0);
  mesh.quaternion.identity();
  mesh.scale.set(1, 1, 1);

  mesh.userData.neighbors = buildVertexAdjacency(geo);
  mesh.userData.hollowMerged = true;
  mesh.userData.wasmSolidReady = true;
  mesh.userData.wasmMeta = { ...(mesh.userData.wasmMeta || {}), ...(wasmRes.meta || {}) };
  mesh.userData.liveMarginLock = false;
  mesh.userData.adapted = true;
  mesh.userData.thicknessChecked = true;

  const useVC = Boolean(mesh.geometry.attributes.color) && DESIGN_STATE.heatmapEnabled;
  mesh.material?.dispose();
  mesh.material = buildCrownShaderMaterial(DESIGN_STATE, useVC);

  syncLiveMarginLockUI();
  requestRender();
  return true;
}

export function syncLiveMarginLockUI() {
  const btn = document.getElementById('btn-live-margin-lock');
  if (!btn) return;
  const mesh = getActiveCrownMesh();
  const locked = Boolean(mesh?.userData?.liveMarginLock);
  btn.classList.toggle('active', locked);
  btn.classList.toggle('success', locked);
  btn.textContent = locked ? '🔒 Margin Locked' : '🔓 Lock Margin';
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
  syncSizePanelFromMesh();
  syncLiveMarginLockUI();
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
  marginSampleCache.clear();
  unitCrownMeshes.forEach((mesh) => {
    restorationsRoot.remove(mesh);
    mesh.userData?.freeOuterGeo?.dispose();
    mesh.userData?.preMergeOuterGeo?.dispose();
    mesh.geometry?.dispose();
    mesh.material?.dispose();
  });
  unitCrownMeshes.clear();
  DESIGN_STATE.crownMeshes = [];
  DESIGN_STATE.isGenerated = false;
  syncLiveMarginLockUI();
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
  geo.computeBoundingBox();
  geo.translate(0, -geo.boundingBox.min.y, 0);
  geo.computeBoundingBox();
  geo.computeVertexNormals();
  return geo;
}

function withCleanAnatomyGeometry(mesh, mutateFn) {
  if (!mesh?.geometry) return;
  const wasMerged = ensureUnmergedOuterShell(mesh);
  const wasLiveLocked = Boolean(mesh.userData.liveMarginLock);

  if (!mesh.userData.freeOuterGeo) {
    mesh.userData.freeOuterGeo = mesh.geometry.clone();
  }

  mutateFn(mesh.userData.freeOuterGeo);
  mesh.userData.basePositions = new Float32Array(mesh.userData.freeOuterGeo.attributes.position.array);

  if (wasLiveLocked) {
    applyLiveMarginLockToMesh(mesh, true, false);
  } else {
    mesh.geometry?.dispose();
    mesh.geometry = mesh.userData.freeOuterGeo.clone();
    mesh.userData.neighbors = buildVertexAdjacency(mesh.geometry);
    mesh.userData.adapted = false;
    mesh.userData.trimmedToMargin = false;
  }

  if (wasMerged) {
    mergeHollowCrownWithIntaglio(false);
  }
  syncSizePanelFromMesh();
  requestRender();
}

function flipCrownUpDownInPlace(mesh) {
  withCleanAnatomyGeometry(mesh, (geo) => {
    geo.computeBoundingBox();
    const c = geo.boundingBox.getCenter(new THREE.Vector3());
    geo.translate(-c.x, -c.y, -c.z);
    geo.rotateX(Math.PI);
    geo.computeBoundingBox();
    geo.translate(0, -geo.boundingBox.min.y, 0);
    geo.computeBoundingBox();
    geo.computeVertexNormals();
  });
}

function flipCrownFrontBackInPlace(mesh) {
  if (!mesh) return;
  mesh.rotateY(Math.PI);
  if (mesh.userData?.liveMarginLock) {
    applyLiveMarginLockToMesh(mesh, true, false);
  }
  requestRender();
}

function mirrorMeshGeometrySafe(mesh) {
  withCleanAnatomyGeometry(mesh, (geo) => {
    const pos = geo.attributes.position;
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
  });
}

// =========================================================================
// Independent Millimeter Sizing Panel (Width MD, Thick BL, Height OC)
// =========================================================================
export function syncSizePanelFromMesh() {
  const mesh = getActiveCrownMesh();
  if (!mesh?.userData?.realSizeMm || mesh.userData.hollowMerged) return;

  const base = mesh.userData.realSizeMm;
  const curMD = base.x * Math.abs(mesh.scale.x);
  const curOC = base.y * Math.abs(mesh.scale.y);
  const curBL = base.z * Math.abs(mesh.scale.z);

  const setPair = (sliderId, numId, valMm) => {
    const sl = document.getElementById(sliderId);
    const num = document.getElementById(numId);
    const clamped = Math.max(3.0, Math.min(18.0, valMm));
    if (sl) sl.value = clamped.toFixed(1);
    if (num && document.activeElement !== num) num.value = clamped.toFixed(1);
  };

  setPair('size-md-slider', 'size-md-mm', curMD);
  setPair('size-bl-slider', 'size-bl-mm', curBL);
  setPair('size-oc-slider', 'size-oc-mm', curOC);
}

function applyAxisSizeMm(axisKey, targetMm, fastMode = false) {
  const mesh = getActiveCrownMesh();
  if (!mesh?.userData?.realSizeMm) return;
  if (mesh.userData.hollowMerged) ensureUnmergedOuterShell(mesh);

  const val = Math.max(3.0, Math.min(18.0, Number(targetMm) || 8.0));
  const base = mesh.userData.realSizeMm;
  const baseAxisVal = Math.max(0.5, base[axisKey]);
  const newScale = Math.max(0.40, Math.min(2.40, val / baseAxisVal));

  if (lockAspectRatio) {
    const prevAxisScale = Math.max(0.05, Math.abs(mesh.scale[axisKey]));
    const ratio = newScale / prevAxisScale;
    mesh.scale.x = Math.max(0.40, Math.min(2.40, mesh.scale.x * ratio));
    mesh.scale.y = Math.max(0.40, Math.min(2.40, mesh.scale.y * ratio));
    mesh.scale.z = Math.max(0.40, Math.min(2.40, mesh.scale.z * ratio));
  } else {
    mesh.scale[axisKey] = newScale;
  }

  if (mesh.userData?.liveMarginLock) {
    applyLiveMarginLockToMesh(mesh, true, fastMode);
  }

  syncSizePanelFromMesh();
  requestRender();
}

function applyUniformPercentStep(multiplier) {
  const mesh = getActiveCrownMesh();
  if (!mesh) return;
  if (mesh.userData.hollowMerged) ensureUnmergedOuterShell(mesh);

  mesh.scale.x = Math.max(0.40, Math.min(2.40, mesh.scale.x * multiplier));
  mesh.scale.y = Math.max(0.40, Math.min(2.40, mesh.scale.y * multiplier));
  mesh.scale.z = Math.max(0.40, Math.min(2.40, mesh.scale.z * multiplier));
  if (mesh.userData?.liveMarginLock) {
    applyLiveMarginLockToMesh(mesh, true, false);
  }
  syncSizePanelFromMesh();
  requestRender();
}

function resetCrownToReal1to1Size() {
  const mesh = getActiveCrownMesh();
  if (!mesh) return;
  if (mesh.userData.hollowMerged) ensureUnmergedOuterShell(mesh);

  mesh.scale.set(1, 1, 1);
  if (mesh.userData?.liveMarginLock) {
    applyLiveMarginLockToMesh(mesh, true, false);
  }
  syncSizePanelFromMesh();
  requestRender();
  showToast('📐 Reset to 1:1 Real Library Size');
}

/**
 * Estimates the antagonist occlusal ceiling directly above the prepared die
 * (when opposing scan is loaded) so DQ Smart Placement never overshoots.
 */
function measureAntagonistCeilingH(marginCenter, axis, mm) {
  const antag = DESIGN_STATE.antagMesh;
  if (!antag?.geometry?.attributes?.position) return null;

  antag.updateMatrixWorld(true);
  const pos = antag.geometry.attributes.position;
  const step = pos.count > 40000 ? Math.ceil(pos.count / 40000) : 1;
  const v = new THREE.Vector3();
  const rel = new THREE.Vector3();
  const rLimSq = (3.8 * mm) ** 2;
  let minCeilingH = Infinity;
  let hits = 0;

  for (let i = 0; i < pos.count; i += step) {
    v.fromBufferAttribute(pos, i).applyMatrix4(antag.matrixWorld);
    rel.subVectors(v, marginCenter);
    const h = rel.dot(axis);
    if (h <= 0.5 * mm || h > 16.0 * mm) continue;
    const radSq = rel.lengthSq() - h * h;
    if (radSq <= rLimSq) {
      if (h < minCeilingH) minCeilingH = h;
      hits++;
    }
  }
  return hits >= 5 && Number.isFinite(minCeilingH) ? minCeilingH : null;
}

/**
 * DQ-Inspired Smart Placement + Healthy Neighbour Peak Elevation Solver:
 * - Scales MD width cleanly into interproximal gap (+0.08mm light contact target)
 * - Sets occlusal elevation to the average of adjacent healthy tooth peaks
 *   (excluding adjacent prepared stumps < maxDieH + 0.85mm + FDI aesthetic offset)
 * - Respects antagonist ceiling (if opposing scan loaded) & min occlusal thickness floor
 * - Applies gentle Curve-of-Spee MD tilt when both healthy neighbours exist
 */
export function fitActiveCrownToNeighbourGap(showFlash = true) {
  const mesh = getActiveCrownMesh();
  if (!mesh?.userData?.realSizeMm) {
    showHintBanner('⚠️ Place a library tooth first!', true, 2200);
    return false;
  }
  if (mesh.userData.hollowMerged) ensureUnmergedOuterShell(mesh);

  const fdi = mesh.userData.fdi || MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  let nbr = getDetectedNeighbours(fdi);
  if (!nbr) nbr = extractMesialDistalNeighbours(fdi);
  if (!nbr) {
    showHintBanner('ℹ️ No neighbours detected — keeping 1:1 Real Library Size.', true, 2400);
    return false;
  }

  if (showFlash) flashNeighbourPreview(nbr, 2000);

  const base = mesh.userData.realSizeMm;
  const mm = nbr.mm || 1.0;
  const clampScale = (s) => Math.max(0.72, Math.min(1.32, s));

  // Resolve target occlusal top height: healthy neighbour peak average vs antagonist ceiling
  let targetTopH = nbr.smartTargetTopH;
  const antagCeilH = measureAntagonistCeilingH(nbr.marginCenter, nbr.axis, mm);
  const minOccThickMm = Math.max(0.95, Number(DESIGN_STATE.params.occlusalMinThickness ?? 1.00));
  const safetyFloorH = nbr.maxDieH + minOccThickMm * mm;

  if (antagCeilH !== null && antagCeilH > safetyFloorH) {
    // Let antagonist cap excessive height while allowing +0.15mm for Rust C1 occlusal relief
    targetTopH = Math.min(targetTopH, antagCeilH + 0.15 * mm);
  }
  targetTopH = Math.max(safetyFloorH, targetTopH);

  const baseSeatH = nbr.minMarginH - 0.05 * mm;
  const targetMD = nbr.gapWidthMm + 0.08;
  const targetBL = nbr.blWidthMm;
  const targetH = Math.max(4.4, (targetTopH - baseSeatH) / mm);

  const sX = clampScale(targetMD / Math.max(1.0, base.x));
  const sZ = clampScale(targetBL / Math.max(1.0, base.z));
  const sY = clampScale(targetH / Math.max(1.0, base.y));

  if (lockAspectRatio) {
    const avgS = clampScale((sX + sY + sZ) / 3);
    mesh.scale.set(avgS, avgS, avgS);
  } else {
    mesh.scale.set(sX, sY, sZ);
  }

  // Re-center horizontally in the interproximal gap
  const clampedOffset = Math.max(-2.2 * mm, Math.min(2.2 * mm, nbr.centerOffsetMD || 0));
  const placePos = nbr.marginCenter.clone()
    .addScaledVector(nbr.axis, baseSeatH)
    .addScaledVector(nbr.mdDir, clampedOffset);
  mesh.position.copy(placePos);

  // Align occlusal tilt gently with the line joining both healthy neighbour peaks
  if (nbr.healthyCount === 2 && Math.abs(nbr.mdTiltRad) > 0.015) {
    const baseQuat = mesh.userData.basePlacementQuat;
    if (baseQuat) {
      const tiltQ = new THREE.Quaternion().setFromAxisAngle(nbr.blDir, nbr.mdTiltRad * 0.75);
      mesh.quaternion.copy(baseQuat).premultiply(tiltQ);
    }
  }

  if (mesh.userData?.liveMarginLock) {
    applyLiveMarginLockToMesh(mesh, true, false);
  }

  syncSizePanelFromMesh();
  requestRender();

  const srcTag = nbr.heightSource === 'both_peaks'
    ? '2 Peaks Avg'
    : (nbr.heightSource === 'mesial_peak' || nbr.heightSource === 'distal_peak' ? '1 Healthy Peak' : 'Die +2mm');

  if (showFlash) {
    showHintBanner(
      `🧭 <b>Smart Fitted (${srcTag})</b> — MD ${(base.x * mesh.scale.x).toFixed(1)}mm • H ${(base.y * mesh.scale.y).toFixed(1)}mm`,
      true,
      3000
    );
  }
  return true;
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

  alignLibraryToothOcclusalUp(geo, lib.id, fdi);

  geo.computeBoundingBox();
  const rawSize = geo.boundingBox.getSize(new THREE.Vector3());
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;

  const maxSpan = Math.max(rawSize.x, rawSize.y, rawSize.z, 1e-4);
  if (maxSpan < 2.5 || maxSpan > 28.0) {
    const wheelerMD = FDI_TARGET_MM[Number(fdi) % 10] || 8.5;
    const unitFix = (wheelerMD * mm) / Math.max(0.001, rawSize.x);
    geo.scale(unitFix, unitFix, unitFix);
  } else if (Math.abs(mm - 1.0) > 0.02) {
    geo.scale(mm, mm, mm);
  }

  geo.computeBoundingBox();
  geo.translate(0, -geo.boundingBox.min.y, 0);
  geo.computeBoundingBox();
  geo.computeVertexNormals();

  const realSizeWorld = geo.boundingBox.getSize(new THREE.Vector3());
  const realSizeMm = new THREE.Vector3(
    realSizeWorld.x / mm,
    realSizeWorld.y / mm,
    realSizeWorld.z / mm
  );

  const nbr = extractMesialDistalNeighbours(fdi);
  if (nbr && showNeighbourFlash) flashNeighbourPreview(nbr, 1800);

  const mCenter = new THREE.Vector3();
  marginPts.forEach(p => mCenter.add(p));
  mCenter.divideScalar(marginPts.length);

  const yAxis = (nbr?.axis || DESIGN_STATE.customInsertionAxis || entry?.insertionAxis || MARGIN_STATE.insertionAxis || new THREE.Vector3(0, 1, 0)).clone().normalize();
  let zAxis = nbr?.blDir ? nbr.blDir.clone().normalize() : new THREE.Vector3(0, 0, 1);
  if (Math.abs(zAxis.dot(yAxis)) > 0.92) zAxis.set(1, 0, 0);
  let xAxis = new THREE.Vector3().crossVectors(yAxis, zAxis).normalize();
  zAxis.crossVectors(xAxis, yAxis).normalize();

  let minMarginH = 0;
  for (let i = 0; i < marginPts.length; i++) {
    const h = marginPts[i].clone().sub(mCenter).dot(yAxis);
    if (h < minMarginH) minMarginH = h;
  }

  const basisMat = new THREE.Matrix4().makeBasis(xAxis, yAxis, zAxis);
  const quat = new THREE.Quaternion().setFromRotationMatrix(basisMat);

  const oldMesh = unitCrownMeshes.get(fdi);
  if (oldMesh) {
    if (gizmo.object === oldMesh) gizmo.detach();
    restorationsRoot.remove(oldMesh);
    oldMesh.userData?.freeOuterGeo?.dispose();
    oldMesh.userData?.preMergeOuterGeo?.dispose();
    oldMesh.geometry?.dispose();
    oldMesh.material?.dispose();
  }

  const mat = buildCrownShaderMaterial(DESIGN_STATE, false);
  const mesh = new THREE.Mesh(geo, mat);

  const placePos = mCenter.clone().addScaledVector(yAxis, minMarginH - 0.05 * mm);
  mesh.position.copy(placePos);
  mesh.quaternion.copy(quat);
  mesh.scale.set(1, 1, 1);

  const initialCopy = new Float32Array(geo.attributes.position.array);
  mesh.name = `Restoration_${fdi}_${rtype}`;
  mesh.userData = {
    isCrown: true,
    fdi,
    center: mCenter.clone(),
    upAxis: yAxis.clone(),
    mesialDir: xAxis.clone(),
    basePlacementQuat: quat.clone(),
    realSizeMm,
    basePositions: initialCopy,
    adaptedBasePositions: null,
    freeOuterGeo: geo.clone(),
    neighbors: buildVertexAdjacency(geo),
    undoStack: [],
    liveMarginLock: false,
    adapted: false,
    trimmedToMargin: false,
    thicknessChecked: false,
    hollowMerged: false,
    wasmSolidReady: false,
    wasmMeta: null,
    preMergeOuterGeo: null,
    preMergeTransform: null
  };

  restorationsRoot.add(mesh);
  unitCrownMeshes.set(fdi, mesh);
  DESIGN_STATE.crownMeshes = Array.from(unitCrownMeshes.values());
  DESIGN_STATE.isGenerated = true;

  attachCrownGizmoToActiveUnit();
  syncSizePanelFromMesh();
  syncLiveMarginLockUI();
  requestRender();

  if (showNeighbourFlash) {
    showHintBanner(
      `🦷 <b>Placed #${fdi} (Free • ${realSizeMm.x.toFixed(1)}×${realSizeMm.y.toFixed(1)}mm)</b> — Position freely or tap <b>🧭 Fit Gap</b>`,
      true,
      3400
    );
  }
  return mesh;
}

// =========================================================================
// Live Margin Lock: Interactive Sub-Margin Trimming + 4-Ring Loft (Step 4)
// =========================================================================
function getCachedPolarMarginTable(fdi) {
  const entry = MARGIN_STATE.savedMargins.get(fdi);
  const marginPts = entry?.denseMarginPolyline?.length >= 6
    ? entry.denseMarginPolyline
    : (entry?.controlPoints?.length >= 3 ? entry.controlPoints : MARGIN_STATE.controlPoints);

  if (!marginPts || marginPts.length < 3) return null;

  const axis = (DESIGN_STATE.customInsertionAxis || entry?.insertionAxis || MARGIN_STATE.insertionAxis || new THREE.Vector3(0, 1, 0)).clone().normalize();
  const axisKey = `${axis.x.toFixed(3)},${axis.y.toFixed(3)},${axis.z.toFixed(3)}`;
  const cached = marginSampleCache.get(fdi);
  if (cached && cached.srcRef === marginPts && cached.len === marginPts.length && cached.axisKey === axisKey) {
    return cached;
  }

  const ref = Math.abs(axis.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, axis).normalize();
  const t2 = new THREE.Vector3().crossVectors(axis, t1).normalize();

  const curve = new THREE.CatmullRomCurve3(marginPts, true, 'centripetal', 0.5);
  const rawSamples = curve.getPoints(180);
  const center = new THREE.Vector3();
  rawSamples.forEach(p => center.add(p));
  center.divideScalar(rawSamples.length);

  const sorted = rawSamples.map(sp => {
    const rel = sp.clone().sub(center);
    const u = rel.dot(t1);
    const v = rel.dot(t2);
    const h = rel.dot(axis);
    const radial = rel.clone().addScaledVector(axis, -h);
    if (radial.lengthSq() > 1e-6) radial.normalize();
    else radial.copy(t1);
    return { angle: Math.atan2(v, u), pt: sp, h, radial };
  }).sort((a, b) => a.angle - b.angle);

  const BINS = 360;
  const binPt = new Array(BINS);
  const binH = new Float32Array(BINS);
  const binRad = new Array(BINS);
  const N = sorted.length;

  for (let b = 0; b < BINS; b++) {
    const theta = -Math.PI + ((b + 0.5) / BINS) * Math.PI * 2;
    let hi = 0;
    while (hi < N && sorted[hi].angle < theta) hi++;
    const lo = (hi - 1 + N) % N;
    const hiWrap = hi % N;

    let a0 = sorted[lo].angle;
    let a1 = sorted[hiWrap].angle;
    let tAng = theta;
    if (a1 < a0) a1 += Math.PI * 2;
    if (tAng < a0) tAng += Math.PI * 2;

    const frac = Math.max(0, Math.min(1, (tAng - a0) / Math.max(1e-6, a1 - a0)));
    binPt[b] = sorted[lo].pt.clone().lerp(sorted[hiWrap].pt, frac);
    binH[b] = sorted[lo].h + (sorted[hiWrap].h - sorted[lo].h) * frac;
    binRad[b] = sorted[lo].radial.clone().lerp(sorted[hiWrap].radial, frac).normalize();
  }

  const table = { srcRef: marginPts, len: marginPts.length, axisKey, axis, t1, t2, center, BINS, binPt, binH, binRad };
  marginSampleCache.set(fdi, table);
  return table;
}

function angleToBin(theta, BINS) {
  let u = (theta + Math.PI) / (Math.PI * 2);
  u = u - Math.floor(u);
  return Math.min(BINS - 1, Math.floor(u * BINS));
}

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

function sampleClosedRimAtAngle(rim, theta) {
  const N = rim.length;
  let lo = 0, hi = N - 1;
  if (theta <= rim[0].angle || theta >= rim[N - 1].angle) {
    const a0 = rim[N - 1].angle;
    const a1 = rim[0].angle + Math.PI * 2;
    const tA = theta < a0 ? theta + Math.PI * 2 : theta;
    const frac = Math.max(0, Math.min(1, (tA - a0) / Math.max(1e-6, a1 - a0)));
    return rim[N - 1].pt.clone().lerp(rim[0].pt, frac);
  }
  while (lo + 1 < hi) {
    const mid = (lo + hi) >> 1;
    if (rim[mid].angle <= theta) lo = mid;
    else hi = mid;
  }
  const frac = Math.max(0, Math.min(1, (theta - rim[lo].angle) / Math.max(1e-6, rim[hi].angle - rim[lo].angle)));
  return rim[lo].pt.clone().lerp(rim[hi].pt, frac);
}

export function applyLiveMarginLockToMesh(mesh, silent = true, fastMode = false) {
  if (!mesh?.geometry?.attributes?.position) return false;

  const fdi = mesh.userData.fdi || MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  const tbl = getCachedPolarMarginTable(fdi);
  if (!tbl) {
    if (!silent) showHintBanner('⚠️ No closed margin line found for this tooth.', true, 2200);
    return false;
  }

  if (!mesh.userData.freeOuterGeo) {
    mesh.userData.freeOuterGeo = mesh.geometry.clone();
  }

  mesh.updateMatrixWorld(true);
  const worldMat = mesh.matrixWorld.clone();
  const invWorldMat = worldMat.clone().invert();
  const detNeg = worldMat.determinant() < 0;

  const srcGeo = mesh.userData.freeOuterGeo;
  const sPos = srcGeo.attributes.position;
  const sIdx = srcGeo.index;
  const nV = sPos.count;
  const triCount = sIdx ? Math.floor(sIdx.count / 3) : Math.floor(nV / 3);

  const { axis, t1, t2, center: mCenter, BINS, binPt, binH, binRad } = tbl;
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;

  const wPos = new Array(nV);
  const vH = new Float32Array(nV);
  const vBin = new Int32Array(nV);
  let minCrownH = Infinity, maxCrownH = -Infinity;

  for (let i = 0; i < nV; i++) {
    const p = new THREE.Vector3().fromBufferAttribute(sPos, i).applyMatrix4(worldMat);
    wPos[i] = p;
    const rx = p.x - mCenter.x, ry = p.y - mCenter.y, rz = p.z - mCenter.z;
    const h = rx * axis.x + ry * axis.y + rz * axis.z;
    vH[i] = h;
    if (h < minCrownH) minCrownH = h;
    if (h > maxCrownH) maxCrownH = h;

    const u = rx * t1.x + ry * t1.y + rz * t1.z;
    const v = rx * t2.x + ry * t2.y + rz * t2.z;
    vBin[i] = angleToBin(Math.atan2(v, u), BINS);
  }

  const crownSpan = Math.max(2.0 * mm, maxCrownH - minCrownH);
  const emergenceBand = Math.max(0.55 * mm, Math.min(1.25 * mm, crownSpan * 0.20));
  const maxAllowedCutH = maxCrownH - Math.max(1.5 * mm, crownSpan * 0.35);

  const fVal = new Float32Array(nV);
  for (let i = 0; i < nV; i++) {
    const cutH = Math.min(maxAllowedCutH, binH[vBin[i]] + emergenceBand);
    fVal[i] = vH[i] - cutH;
  }

  const keptTris = [];
  const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3();
  const capCutoffH = minCrownH + 0.55 * mm;

  const pushTri = (a, b, c) => {
    keptTris.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  };

  for (let t = 0; t < triCount; t++) {
    let i0 = sIdx ? sIdx.getX(t * 3) : t * 3;
    let i1 = sIdx ? sIdx.getX(t * 3 + 1) : t * 3 + 1;
    let i2 = sIdx ? sIdx.getX(t * 3 + 2) : t * 3 + 2;
    if (detNeg) { const tmp = i1; i1 = i2; i2 = tmp; }

    const p0 = wPos[i0], p1 = wPos[i1], p2 = wPos[i2];
    const f0 = fVal[i0], f1 = fVal[i1], f2 = fVal[i2];

    if (f0 < 0 && f1 < 0 && f2 < 0) continue;

    const avgH = (vH[i0] + vH[i1] + vH[i2]) / 3;
    if (avgH < capCutoffH) {
      e1.subVectors(p1, p0);
      e2.subVectors(p2, p0);
      fn.crossVectors(e1, e2);
      const len = fn.length();
      if (len > 1e-8 && (fn.dot(axis) / len) < -0.35) continue;
    }

    if (f0 >= 0 && f1 >= 0 && f2 >= 0) {
      pushTri(p0, p1, p2);
      continue;
    }

    const pts = [p0, p1, p2];
    const fs = [f0, f1, f2];
    const insideIdx = [];
    for (let k = 0; k < 3; k++) if (fs[k] >= 0) insideIdx.push(k);

    if (insideIdx.length === 1) {
      const k0 = insideIdx[0];
      const k1 = (k0 + 1) % 3;
      const k2 = (k0 + 2) % 3;
      const a = pts[k0], b = pts[k1], c = pts[k2];
      const t01 = fs[k0] / Math.max(1e-9, fs[k0] - fs[k1]);
      const t02 = fs[k0] / Math.max(1e-9, fs[k0] - fs[k2]);
      pushTri(a, a.clone().lerp(b, t01), a.clone().lerp(c, t02));
    } else if (insideIdx.length === 2) {
      const outK = fs[0] < 0 ? 0 : (fs[1] < 0 ? 1 : 2);
      const k0 = (outK + 1) % 3;
      const k1 = (outK + 2) % 3;
      const a = pts[k0], b = pts[k1], c = pts[outK];
      const t12 = fs[k1] / Math.max(1e-9, fs[k1] - fs[outK]);
      const t02 = fs[k0] / Math.max(1e-9, fs[k0] - fs[outK]);
      const q12 = b.clone().lerp(c, t12);
      const q02 = a.clone().lerp(c, t02);
      pushTri(a, b, q12);
      pushTri(a, q12, q02);
    }
  }

  if (keptTris.length < 45) {
    if (!silent) showHintBanner('⚠️ Crown is positioned too far below margin — lift it slightly.', true, 2600);
    return false;
  }

  const upperRaw = new THREE.BufferGeometry();
  upperRaw.setAttribute('position', new THREE.Float32BufferAttribute(keptTris, 3));
  const upperWelded = BufferGeometryUtils.mergeVertices(upperRaw, 1e-4);
  upperRaw.dispose();

  const topRim = upperWelded.index
    ? extractOrderedLargestBoundaryRim(upperWelded.attributes.position.array, upperWelded.index.array, mCenter, axis, t1, t2)
    : [];
  upperWelded.dispose();

  if (topRim.length < 6) return false;

  const rtype = DESIGN_STATE.orderTeeth[fdi] || 'crown';
  const marginLipOut = (rtype === 'coping' ? 0.05 : Math.max(0.08, (DESIGN_STATE.params.marginThickness || 0.16) * 0.5)) * mm;

  const N_LOFT = fastMode ? 72 : 128;
  const RINGS = fastMode ? 3 : 4;

  const topCtrl = new Array(N_LOFT);
  const botCtrl = new Array(N_LOFT);
  const radCtrl = new Array(N_LOFT);

  for (let k = 0; k < N_LOFT; k++) {
    const theta = -Math.PI + (k / N_LOFT) * Math.PI * 2;
    topCtrl[k] = sampleClosedRimAtAngle(topRim, theta);
    const bIdx = angleToBin(theta, BINS);
    radCtrl[k] = binRad[bIdx];
    botCtrl[k] = binPt[bIdx].clone().addScaledVector(binRad[bIdx], marginLipOut);
  }

  let smoothTop = topCtrl.map(p => p.clone());
  for (let pass = 0; pass < 2; pass++) {
    const next = new Array(N_LOFT);
    for (let k = 0; k < N_LOFT; k++) {
      const prev = smoothTop[(k - 1 + N_LOFT) % N_LOFT];
      const curr = smoothTop[k];
      const nxt = smoothTop[(k + 1) % N_LOFT];
      next[k] = curr.clone().multiplyScalar(0.50).addScaledVector(prev, 0.25).addScaledVector(nxt, 0.25);
    }
    smoothTop = next;
  }

  const rings = [];
  for (let r = 1; r <= RINGS; r++) {
    const s = r / RINGS;
    const easeH = 0.5 - 0.5 * Math.cos(s * Math.PI);
    const bellyMm = 0.035 * Math.sin(s * Math.PI) * mm;
    const ringPts = new Array(N_LOFT);

    for (let k = 0; k < N_LOFT; k++) {
      const pTop = r === 1 ? topCtrl[k] : smoothTop[k];
      const pBot = botCtrl[k];

      const relTop = pTop.clone().sub(mCenter);
      const relBot = pBot.clone().sub(mCenter);
      const hTop = relTop.dot(axis);
      const hBot = relBot.dot(axis);
      const hCur = hTop + (hBot - hTop) * s;

      const radTop = relTop.addScaledVector(axis, -hTop);
      const radBot = relBot.addScaledVector(axis, -hBot);
      const radCur = radTop.lerp(radBot, easeH);

      ringPts[k] = mCenter.clone()
        .add(radCur)
        .addScaledVector(axis, hCur)
        .addScaledVector(radCtrl[k], bellyMm);
    }
    rings.push(ringPts);
  }

  const loftTris = [];
  const triCenter = new THREE.Vector3(), outDir = new THREE.Vector3();
  const pushOutwardLoftTri = (a, b, c) => {
    e1.subVectors(b, a);
    e2.subVectors(c, a);
    fn.crossVectors(e1, e2);
    if (fn.lengthSq() < 1e-12) return;
    triCenter.copy(a).add(b).add(c).multiplyScalar(1 / 3);
    outDir.subVectors(triCenter, mCenter);
    outDir.addScaledVector(axis, -outDir.dot(axis));
    if (fn.dot(outDir) < 0) {
      loftTris.push(a.x, a.y, a.z, c.x, c.y, c.z, b.x, b.y, b.z);
    } else {
      loftTris.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
    }
  };

  const ring1Ang = rings[0].map((pt, k) => ({
    pt,
    angle: -Math.PI + (k / N_LOFT) * Math.PI * 2
  }));
  const nT = topRim.length;
  let ti = 0, ri = 0;
  for (let step = 0; step < nT + N_LOFT; step++) {
    const tCur = topRim[ti % nT];
    const tNext = topRim[(ti + 1) % nT];
    const rCur = ring1Ang[ri % N_LOFT];
    const rNext = ring1Ang[(ri + 1) % N_LOFT];

    const angT = ti + 1 < nT ? tNext.angle : tNext.angle + Math.PI * 2;
    const angR = ri + 1 < N_LOFT ? rNext.angle : rNext.angle + Math.PI * 2;

    if (ti < nT && (ri >= N_LOFT || angT <= angR)) {
      pushOutwardLoftTri(tCur.pt, tNext.pt, rCur.pt);
      ti++;
    } else if (ri < N_LOFT) {
      pushOutwardLoftTri(tCur.pt, rNext.pt, rCur.pt);
      ri++;
    }
  }

  for (let r = 0; r < rings.length - 1; r++) {
    const upper = rings[r];
    const lower = rings[r + 1];
    for (let k = 0; k < N_LOFT; k++) {
      const kNext = (k + 1) % N_LOFT;
      pushOutwardLoftTri(upper[k], lower[k], lower[kNext]);
      pushOutwardLoftTri(upper[k], lower[kNext], upper[kNext]);
    }
  }

  const totalFloats = keptTris.length + loftTris.length;
  const localArr = new Float32Array(totalFloats);
  const tmpV = new THREE.Vector3();

  for (let i = 0; i < keptTris.length; i += 3) {
    tmpV.set(keptTris[i], keptTris[i + 1], keptTris[i + 2]).applyMatrix4(invWorldMat);
    localArr[i] = tmpV.x; localArr[i + 1] = tmpV.y; localArr[i + 2] = tmpV.z;
  }
  const off = keptTris.length;
  for (let i = 0; i < loftTris.length; i += 3) {
    tmpV.set(loftTris[i], loftTris[i + 1], loftTris[i + 2]).applyMatrix4(invWorldMat);
    localArr[off + i] = tmpV.x; localArr[off + i + 1] = tmpV.y; localArr[off + i + 2] = tmpV.z;
  }

  const rawGeo = new THREE.BufferGeometry();
  rawGeo.setAttribute('position', new THREE.BufferAttribute(localArr, 3));
  const weldedGeo = BufferGeometryUtils.mergeVertices(rawGeo, 1e-4);
  rawGeo.dispose();

  const nbrs = buildVertexAdjacency(weldedGeo);
  if (!fastMode && nbrs) {
    const wPosAttr = weldedGeo.attributes.position;
    const seamWeights = new Float32Array(wPosAttr.count);
    for (let i = 0; i < wPosAttr.count; i++) {
      tmpV.fromBufferAttribute(wPosAttr, i).applyMatrix4(worldMat);
      const rx = tmpV.x - mCenter.x, ry = tmpV.y - mCenter.y, rz = tmpV.z - mCenter.z;
      const h = rx * axis.x + ry * axis.y + rz * axis.z;
      const b = angleToBin(Math.atan2(rx * t2.x + ry * t2.y + rz * t2.z, rx * t1.x + ry * t1.y + rz * t1.z), BINS);
      const hAboveMargin = (h - binH[b]) / mm;
      if (hAboveMargin > 0.25 && hAboveMargin < (emergenceBand / mm) + 0.45) {
        const mid = (emergenceBand / mm) * 0.75;
        const d = Math.abs(hAboveMargin - mid) / Math.max(0.4, mid);
        seamWeights[i] = Math.max(0, 1.0 - d) * 0.55;
      }
    }
    taubinSmoothMasked(wPosAttr, nbrs, seamWeights, 2);
  }

  weldedGeo.computeVertexNormals();
  weldedGeo.computeBoundingBox();

  mesh.geometry?.dispose();
  mesh.geometry = weldedGeo;
  mesh.userData.neighbors = nbrs;
  mesh.userData.adaptedBasePositions = new Float32Array(weldedGeo.attributes.position.array);
  mesh.userData.undoStack = [];
  mesh.userData.adapted = true;
  mesh.userData.trimmedToMargin = true;
  mesh.userData.thicknessChecked = false;
  mesh.userData.wasmSolidReady = false;

  requestRender();
  return true;
}

export function toggleLiveMarginLockForActiveUnit() {
  const mesh = getActiveCrownMesh();
  if (!mesh) {
    showHintBanner('⚠️ Place a library tooth first!', true, 2200);
    return false;
  }

  ensureUnmergedOuterShell(mesh);

  const nextLock = !Boolean(mesh.userData.liveMarginLock);
  mesh.userData.liveMarginLock = nextLock;

  if (nextLock) {
    const ok = applyLiveMarginLockToMesh(mesh, false, false);
    if (!ok) {
      mesh.userData.liveMarginLock = false;
    } else {
      showHintBanner('🔒 <b>Margin Locked & Trimmed!</b> Sub-gingival skirt cut & emergence profile sealed.', true, 3200);
    }
  } else {
    if (mesh.userData.freeOuterGeo) {
      mesh.geometry?.dispose();
      mesh.geometry = mesh.userData.freeOuterGeo.clone();
      mesh.geometry.computeVertexNormals();
      mesh.geometry.computeBoundingBox();
      mesh.userData.neighbors = buildVertexAdjacency(mesh.geometry);
    }
    mesh.userData.adapted = false;
    mesh.userData.trimmedToMargin = false;
    mesh.userData.adaptedBasePositions = null;
    requestRender();
    showHintBanner('🔓 <b>Margin Unlocked</b> — Full library tooth restored for free positioning.', true, 2400);
  }

  syncLiveMarginLockUI();
  return mesh.userData.liveMarginLock;
}

export function adaptActiveCrownToMargin(silent = false) {
  const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  const mesh = fdi ? unitCrownMeshes.get(fdi) : null;
  if (!mesh) {
    if (!silent) showHintBanner('⚠️ Place a library tooth first!', true, 2200);
    return false;
  }

  ensureUnmergedOuterShell(mesh);
  const ok = applyLiveMarginLockToMesh(mesh, silent, false);
  if (ok && !silent) {
    showHintBanner(`✂️ <b>Sub-Margin Trimmed & Sealed #${fdi}</b> (Smooth Emergence Profile)`, true, 2800);
  }
  return ok;
}

export function enforceMinimumCrownThickness(showBanner = true) {
  const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  const mesh = fdi ? unitCrownMeshes.get(fdi) : null;
  if (!mesh) {
    if (showBanner) showHintBanner('⚠️ Place a crown first!', true, 2200);
    return { fixedCount: 0, minFoundMm: 0 };
  }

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
      smoothWeights[i] = 0.80;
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

/**
 * Watertight Hollow Crown Builder (Async — Rust/WASM Primary, JS Fallback):
 * 1. Ensures exact CDT Intaglio (`InnerSurface`) is built in Rust/WASM memory.
 * 2. Sends the current outer anatomy (preserving any Step 5 sculpt edits, or
 *    using pristine untrimmed library anatomy if unsculpted) to DentCraft Rust
 *    `build_crown_from_world_outer` for mitred 0.08mm collar + cervical trim +
 *    unfold_band + 0.1mm thickening + crossing check + watertight polar stitch.
 * 3. Automatically falls back to our v68 JS trimmer + polar zipper if needed.
 */
export async function mergeHollowCrownWithIntaglio(showBanner = true) {
  const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  const mesh = fdi ? unitCrownMeshes.get(fdi) : null;
  if (!mesh) {
    if (showBanner) showHintBanner('⚠️ Place a crown in Step 4 (Anatomy) first!', true, 2400);
    return false;
  }

  ensureUnmergedOuterShell(mesh);

  // Snapshot pre-merge outer shell so user can always step back to Step 4 / Step 5
  mesh.userData.preMergeOuterGeo?.dispose();
  mesh.userData.preMergeOuterGeo = mesh.geometry.clone();
  mesh.userData.preMergeTransform = {
    pos: mesh.position.clone(),
    quat: mesh.quaternion.clone(),
    scale: mesh.scale.clone()
  };

  // 1) Try Primary DentCraft Rust/WASM Solid Assembly
  try {
    const innerData = await buildCrownBottomsSurfaceDataWasm(false, false);
    if (innerData?.wasmReady) {
      const mm = innerData.mm || MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
      const p = DESIGN_STATE.params;
      const rtype = DESIGN_STATE.orderTeeth[fdi] || 'crown';
      const marginThick = rtype === 'coping' ? 0.05 : Math.max(0.08, Number(p.marginThickness || 0.16) * 0.5);
      const minWall = Math.max(0.35, Number(p.minThickness || 0.60));
      const minOcc = Math.max(minWall, Number(p.occlusalMinThickness || 1.00));

      // If user has NOT sculpted the trimmed mesh, feed pristine untrimmed anatomy
      // so Rust performs its native mitred collar + cervical trim + unfold_band!
      const hasSculptEdits = Boolean(mesh.userData.undoStack?.length > 0);
      let sourceMeshForWasm = mesh;
      let tempMesh = null;

      if (!hasSculptEdits && mesh.userData.freeOuterGeo) {
        tempMesh = new THREE.Mesh(mesh.userData.freeOuterGeo);
        tempMesh.position.copy(mesh.position);
        tempMesh.quaternion.copy(mesh.quaternion);
        tempMesh.scale.copy(mesh.scale);
        tempMesh.updateMatrixWorld(true);
        sourceMeshForWasm = tempMesh;
      }

      const mesialHint = mesh.userData.mesialDir || getDetectedNeighbours(fdi)?.mdDir || new THREE.Vector3(1, 0, 0);
      let wasmRes = await buildCrownSolidWasm({
        outerMesh: sourceMeshForWasm,
        mesialHint,
        marginThickness: marginThick,
        minWall,
        minOcclusal: minOcc,
        thicknessRamp: 1.5,
        mmScale: mm
      });

      // If pristine untrimmed anatomy failed (e.g. non-standard GLB rim), retry with our already-trimmed open shell
      if (!wasmRes?.ok && tempMesh) {
        if (!mesh.userData.trimmedToMargin) adaptActiveCrownToMargin(true);
        wasmRes = await buildCrownSolidWasm({
          outerMesh: mesh,
          mesialHint,
          marginThickness: marginThick,
          minWall,
          minOcclusal: minOcc,
          thicknessRamp: 1.5,
          mmScale: mm
        });
      }

      if (wasmRes?.ok) {
        applyWasmSolidToCrownMesh(mesh, wasmRes, mm);
        if (showBanner) {
          const mt = Number(wasmRes.meta?.min_thickness);
          const mtTxt = Number.isFinite(mt) ? ` • Min Thick ${mt.toFixed(2)}mm` : '';
          const wtTxt = wasmRes.meta?.is_closed ? 'Watertight' : 'Open';
          showHintBanner(
            `✨ <b>Rust/WASM ${wtTxt} Hollow Crown!</b> (${wasmRes.meta?.triangles || 0} tris${mtTxt})`,
            true,
            3800
          );
        }
        return true;
      } else if (wasmRes?.error) {
        console.warn('[Crown WASM] Falling back to JS polar stitcher:', wasmRes.error);
      }
    }
  } catch (err) {
    console.warn('[Crown WASM] Exception — using JS polar stitcher:', err);
  }

  // 2) Seamless JS Fallback (v68 Trimmed Shell + Polar Zipper)
  return mergeHollowCrownFallbackJs(mesh, showBanner);
}

function mergeHollowCrownFallbackJs(mesh, showBanner) {
  if (!mesh.userData.adapted || !mesh.userData.trimmedToMargin) {
    adaptActiveCrownToMargin(true);
  }
  if (!mesh.userData.thicknessChecked) {
    enforceMinimumCrownThickness(false);
  }

  const intaglioData = buildCrownBottomsSurfaceData(false);
  if (!intaglioData?.geometry) {
    if (showBanner) showHintBanner('⚠️ Could not extract prepared die intaglio — check margin loop.', true, 2600);
    return false;
  }

  mesh.updateMatrixWorld(true);
  const worldMat = mesh.matrixWorld.clone();
  const detNeg = worldMat.determinant() < 0;
  const { axis, center: mCenter, t1, t2 } = intaglioData;

  const outerGeoWorld = mesh.geometry.clone();
  outerGeoWorld.applyMatrix4(worldMat);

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

  const keptOuterPositions = [];
  const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();

  for (let t = 0; t < triCount; t++) {
    const i0 = oIdx ? oIdx.getX(t * 3) : t * 3;
    const i1 = oIdx ? oIdx.getX(t * 3 + 1) : t * 3 + 1;
    const i2 = oIdx ? oIdx.getX(t * 3 + 2) : t * 3 + 2;
    vA.fromBufferAttribute(oPos, i0);
    vB.fromBufferAttribute(oPos, i1);
    vC.fromBufferAttribute(oPos, i2);
    keptOuterPositions.push(vA.x, vA.y, vA.z, vB.x, vB.y, vB.z, vC.x, vC.y, vC.z);
  }

  let outerRim = [];
  if (outerGeoWorld.index) {
    outerRim = extractOrderedLargestBoundaryRim(
      outerGeoWorld.attributes.position.array,
      outerGeoWorld.index.array,
      mCenter, axis, t1, t2
    );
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

  let innerRim = [];
  if (intaglioData.boundaryIndices?.length >= 3) {
    innerRim = intaglioData.boundaryIndices.map(vi => {
      const x = inPos.getX(vi), y = inPos.getY(vi), z = inPos.getZ(vi);
      const rx = x - mCenter.x, ry = y - mCenter.y, rz = z - mCenter.z;
      return {
        pt: new THREE.Vector3(x, y, z),
        angle: Math.atan2(rx * t2.x + ry * t2.y + rz * t2.z, rx * t1.x + ry * t1.y + rz * t1.z)
      };
    }).sort((a, b) => a.angle - b.angle);
  } else if (inIdx) {
    innerRim = extractOrderedLargestBoundaryRim(inPos.array, inIdx.array, mCenter, axis, t1, t2);
  }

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
  mesh.userData.wasmSolidReady = false;
  mesh.userData.liveMarginLock = false;
  mesh.userData.adapted = true;

  mesh.material?.dispose();
  mesh.material = buildCrownShaderMaterial(DESIGN_STATE, false);

  syncLiveMarginLockUI();
  requestRender();
  if (showBanner) {
    showHintBanner(
      `✨ <b>Hollow Crown Merged (JS Fallback)</b> (${Math.round(stitchPositions.length / 9)} margin collar tris)`,
      true,
      3400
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

  document.getElementById('btn-fit-gap')?.addEventListener('click', () => {
    fitActiveCrownToNeighbourGap(true);
    if (typeof onCrownChanged === 'function') onCrownChanged();
  });

  document.querySelectorAll('#step-pane-anatomy [data-gizmo]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#step-pane-anatomy [data-gizmo]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      currentGizmoMode = btn.dataset.gizmo || 'translate';
      attachCrownGizmoToActiveUnit();
    });
  });

  document.getElementById('btn-flip-updown')?.addEventListener('click', () => {
    const m = getActiveCrownMesh();
    if (m) { flipCrownUpDownInPlace(m); showToast('↕ Flipped Up / Down (In Place)'); }
  });

  document.getElementById('btn-flip-frontback')?.addEventListener('click', () => {
    const m = getActiveCrownMesh();
    if (m) { flipCrownFrontBackInPlace(m); showToast('🔄 Rotated Front / Back 180°'); }
  });

  document.getElementById('btn-mirror-tooth')?.addEventListener('click', () => {
    const m = getActiveCrownMesh();
    if (m) { mirrorMeshGeometrySafe(m); showToast('⇄ Mirrored Mesial / Distal'); }
  });

  document.getElementById('btn-live-margin-lock')?.addEventListener('click', () => {
    toggleLiveMarginLockForActiveUnit();
    if (typeof onCrownChanged === 'function') onCrownChanged();
  });

  const btnGhost = document.getElementById('btn-crown-ghost');
  btnGhost?.addEventListener('click', () => {
    DESIGN_STATE.isTranslucent = !DESIGN_STATE.isTranslucent;
    btnGhost.classList.toggle('active', DESIGN_STATE.isTranslucent);
    refreshAllCrownMaterials();
  });

  const lockBtn = document.getElementById('btn-lock-ratio');
  if (lockBtn) {
    lockBtn.classList.toggle('active', lockAspectRatio);
    lockBtn.textContent = lockAspectRatio ? '🔗 Locked' : '🔓 Free';
    lockBtn.addEventListener('click', () => {
      lockAspectRatio = !lockAspectRatio;
      lockBtn.classList.toggle('active', lockAspectRatio);
      lockBtn.textContent = lockAspectRatio ? '🔗 Locked' : '🔓 Free';
    });
  }

  document.getElementById('btn-size-minus10')?.addEventListener('click', () => applyUniformPercentStep(0.92));
  document.getElementById('btn-size-real')?.addEventListener('click', resetCrownToReal1to1Size);
  document.getElementById('btn-size-plus10')?.addEventListener('click', () => applyUniformPercentStep(1.08));

  const bindMmControl = (sliderId, numId, axisKey) => {
    const sl = document.getElementById(sliderId);
    sl?.addEventListener('input', (e) => {
      applyAxisSizeMm(axisKey, parseFloat(e.target.value), true);
    });
    sl?.addEventListener('change', (e) => {
      applyAxisSizeMm(axisKey, parseFloat(e.target.value), false);
    });
    document.getElementById(numId)?.addEventListener('change', (e) => {
      applyAxisSizeMm(axisKey, parseFloat(e.target.value), false);
    });
  };

  bindMmControl('size-md-slider', 'size-md-mm', 'x');
  bindMmControl('size-bl-slider', 'size-bl-mm', 'z');
  bindMmControl('size-oc-slider', 'size-oc-mm', 'y');
}
