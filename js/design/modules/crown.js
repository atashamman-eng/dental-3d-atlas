/* ==========================================================================
   Step 4 & Step 7 Core (v74 — Guaranteed Sub-Margin Cut + Arc-Length Stitch)
   - Always trims sub-gingival skirt along the scalloped blue margin line
     BEFORE solid assembly (both Rust/WASM and JS fallback paths)
   - Uses normalized arc-length rim zippering (zero collar twist)
   - Anti-spike thickness check using DIE outward normals (immune to molar
     occlusal fissures)
   - Includes legacy compatibility exports (`buildCrownUnitGeometry`, etc.)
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
  wasmResultToGeometry,
  setWasmLastError
} from '../wasm/wasm_client.js';

const gltfLoader = new GLTFLoader();
const FDI_TARGET_MM = { 1: 8.6, 2: 6.7, 3: 7.7, 4: 7.1, 5: 6.9, 6: 10.6, 7: 9.6, 8: 8.7 };

let currentGizmoMode = 'translate';
let lockAspectRatio = false;
let isGizmoDragging = false;
let liveLockRafPending = false;
const unitCrownMeshes = new Map();
const marginSampleCache = new Map();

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
  const steps = [0.18, -0.19];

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

  let targetTopH = nbr.smartTargetTopH;
  const antagCeilH = measureAntagonistCeilingH(nbr.marginCenter, nbr.axis, mm);
  const minOccThickMm = Math.max(0.95, Number(DESIGN_STATE.params.occlusalMinThickness ?? 1.00));
  const safetyFloorH = nbr.maxDieH + minOccThickMm * mm;

  if (antagCeilH !== null && antagCeilH > safetyFloorH) {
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

  const clampedOffset = Math.max(-2.2 * mm, Math.min(2.2 * mm, nbr.centerOffsetMD || 0));
  const placePos = nbr.marginCenter.clone()
    .addScaledVector(nbr.axis, baseSeatH)
    .addScaledVector(nbr.mdDir, clampedOffset);
  mesh.position.copy(placePos);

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
// Live Margin Lock: Interactive Sub-Margin Trimming + Topological Rim Walk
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
  if (rawSamples.length > 3 && rawSamples[0].distanceTo(rawSamples[rawSamples.length - 1]) < 1e-4) {
    rawSamples.pop();
  }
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
  let bestOrdered = [];

  for (const start of bAdj.keys()) {
    if (visited.has(start)) continue;
    const walk = [start];
    visited.add(start);
    let cur = start;
    let prev = -1;

    for (let guard = 0; guard < 10000; guard++) {
      const nbrs = bAdj.get(cur) || [];
      let nxt = -1;
      for (let k = 0; k < nbrs.length; k++) {
        if (nbrs[k] !== prev && !visited.has(nbrs[k])) {
          nxt = nbrs[k];
          break;
        }
      }
      if (nxt === -1) break;
      visited.add(nxt);
      walk.push(nxt);
      prev = cur;
      cur = nxt;
    }

    if (walk.length > bestOrdered.length) bestOrdered = walk;
  }

  if (bestOrdered.length < 3) return [];

  const rim = bestOrdered.map((vi) => {
    const x = positionsArr[vi * 3];
    const y = positionsArr[vi * 3 + 1];
    const z = positionsArr[vi * 3 + 2];
    const rx = x - center.x, ry = y - center.y, rz = z - center.z;
    const u = rx * t1.x + ry * t1.y + rz * t1.z;
    const v = rx * t2.x + ry * t2.y + rz * t2.z;
    return { pt: new THREE.Vector3(x, y, z), u, v, angle: Math.atan2(v, u) };
  });

  let signedArea2 = 0;
  for (let i = 0; i < rim.length; i++) {
    const a = rim[i];
    const b = rim[(i + 1) % rim.length];
    signedArea2 += a.u * b.v - b.u * a.v;
  }
  if (signedArea2 < 0) rim.reverse();

  let minIdx = 0;
  let minAng = Infinity;
  for (let i = 0; i < rim.length; i++) {
    if (rim[i].angle < minAng) {
      minAng = rim[i].angle;
      minIdx = i;
    }
  }
  return rim.slice(minIdx).concat(rim.slice(0, minIdx));
}

function sampleClosedRimAtAngle(rim, theta) {
  const N = rim.length;
  let bestIdx = 0;
  let bestDiff = Infinity;
  for (let i = 0; i < N; i++) {
    let d = Math.abs(rim[i].angle - theta);
    if (d > Math.PI) d = Math.PI * 2 - d;
    if (d < bestDiff) {
      bestDiff = d;
      bestIdx = i;
    }
  }
  const nxt = (bestIdx + 1) % N;
  const prv = (bestIdx - 1 + N) % N;
  const dN = Math.abs(rim[nxt].angle - theta);
  const dP = Math.abs(rim[prv].angle - theta);
  const other = dN <= dP ? rim[nxt] : rim[prv];
  const w = Math.min(0.5, bestDiff / Math.max(1e-5, bestDiff + Math.min(dN, dP)));
  return rim[bestIdx].pt.clone().lerp(other.pt, w);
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

  // Preserve sculpt edits if present; otherwise slice from clean `freeOuterGeo`
  const hasSculptEdits = Boolean(mesh.userData.undoStack?.length > 0);
  const srcGeo = hasSculptEdits ? mesh.geometry : mesh.userData.freeOuterGeo;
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

  // Align rings[0] start to closest vertex of topRim[0] and zip by arc-length
  let bestR = 0, bestRSq = Infinity;
  for (let k = 0; k < N_LOFT; k++) {
    const dSq = topRim[0].pt.distanceToSquared(rings[0][k]);
    if (dSq < bestRSq) { bestRSq = dSq; bestR = k; }
  }
  const alignedR0 = rings[0].slice(bestR).concat(rings[0].slice(0, bestR));
  const topPts = topRim.map(r => r.pt);
  const arcTop = computeNormArcLengths(topPts);
  const arcR0 = computeNormArcLengths(alignedR0);

  const nT = topPts.length;
  let ti = 0, ri = 0;
  for (let step = 0; step < nT + N_LOFT; step++) {
    const tCur = topPts[ti % nT];
    const tNext = topPts[(ti + 1) % nT];
    const rCur = alignedR0[ri % N_LOFT];
    const rNext = alignedR0[(ri + 1) % N_LOFT];

    if (ti < nT && (ri >= N_LOFT || arcTop[ti + 1] <= arcR0[ri + 1])) {
      pushOutwardLoftTri(tCur, tNext, rCur);
      ti++;
    } else if (ri < N_LOFT) {
      pushOutwardLoftTri(tCur, rNext, rCur);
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

/**
 * Safe Anti-Spike Wall Thickness Enforcer:
 * Measures signed distance against the DIE's outward surface normal
 * (`toCrown.dot(dieNormal)`) — immune to molar grooves & concave fissures!
 */
export async function enforceMinimumCrownThickness(showBanner = true) {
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

  intaglio.geometry.computeVertexNormals();
  const inPos = intaglio.geometry.attributes.position;
  const inNorm = intaglio.geometry.attributes.normal;
  const mm = intaglio.mm;
  const axis = intaglio.axis;
  const mCenter = intaglio.center;
  const dieSpanH = Math.max(1.5 * mm, intaglio.maxDieH - intaglio.minDieH);

  const cellSize = 1.4 * mm;
  const grid = new Map();
  const tmpN = new THREE.Vector3();
  const tmpRel = new THREE.Vector3();

  for (let i = 0; i < inPos.count; i++) {
    const x = inPos.getX(i), y = inPos.getY(i), z = inPos.getZ(i);
    tmpN.fromBufferAttribute(inNorm, i).normalize();
    tmpRel.set(x - mCenter.x, y - mCenter.y, z - mCenter.z);
    if (tmpN.dot(tmpRel) < -0.1 && tmpN.dot(axis) < 0.2) tmpN.negate();

    const key = `${Math.floor(x / cellSize)},${Math.floor(y / cellSize)},${Math.floor(z / cellSize)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(x, y, z, tmpN.x, tmpN.y, tmpN.z);
  }

  mesh.updateMatrixWorld(true);
  const worldMat = mesh.matrixWorld.clone();
  const invWorldMat = worldMat.clone().invert();
  const normMat = new THREE.Matrix3().getNormalMatrix(worldMat);

  const posAttr = mesh.geometry.attributes.position;
  if (!mesh.geometry.attributes.normal) mesh.geometry.computeVertexNormals();
  const normAttr = mesh.geometry.attributes.normal;

  mesh.userData.undoStack.push(new Float32Array(posAttr.array));
  if (mesh.userData.undoStack.length > 14) mesh.userData.undoStack.shift();

  const wallMin = Math.max(0.35, DESIGN_STATE.params.minThickness || 0.60);
  const occMin = Math.max(wallMin, DESIGN_STATE.params.occlusalMinThickness || 1.00);

  const vW = new THREE.Vector3();
  const nW = new THREE.Vector3();
  const nearPt = new THREE.Vector3();
  const nearN = new THREE.Vector3();
  const toCrown = new THREE.Vector3();
  const pushDir = new THREE.Vector3();
  const smoothWeights = new Float32Array(posAttr.count);

  let fixedCount = 0;
  let minObservedMm = Infinity;

  for (let i = 0; i < posAttr.count; i++) {
    vW.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
    const relH = vW.clone().sub(mCenter).dot(axis);
    if (relH < intaglio.minDieH + 0.40 * mm) continue;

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
          for (let k = 0; k < bucket.length; k += 6) {
            const dSq = (vW.x - bucket[k]) ** 2 + (vW.y - bucket[k + 1]) ** 2 + (vW.z - bucket[k + 2]) ** 2;
            if (dSq < bestSq) {
              bestSq = dSq;
              nearPt.set(bucket[k], bucket[k + 1], bucket[k + 2]);
              nearN.set(bucket[k + 3], bucket[k + 4], bucket[k + 5]);
              found = true;
            }
          }
        }
      }
    }

    if (!found) continue;
    const distMm = Math.sqrt(bestSq) / mm;
    if (distMm > occMin + 1.5) continue;

    toCrown.subVectors(vW, nearPt);
    const signedDistMm = toCrown.dot(nearN) / mm;
    if (signedDistMm >= 0 && signedDistMm < minObservedMm) minObservedMm = signedDistMm;

    const hFromMarginMm = Math.max(0, (relH - intaglio.minDieH) / mm);
    const marginRamp = smoothstep(0.30, 1.40, hFromMarginMm);
    const occRamp = smoothstep(0.60, 0.90, (relH - intaglio.minDieH) / dieSpanH);
    const requiredMm = 0.08 + marginRamp * ((wallMin + occRamp * (occMin - wallMin)) - 0.08);

    if (signedDistMm < requiredMm) {
      nW.fromBufferAttribute(normAttr, i).applyMatrix3(normMat).normalize();
      if (nW.dot(nearN) > 0.25) {
        pushDir.copy(nearN).multiplyScalar(0.65).addScaledVector(nW, 0.35).normalize();
      } else {
        pushDir.copy(nearN).normalize();
      }

      const neededPushMm = Math.min(1.25, requiredMm - signedDistMm);
      if (neededPushMm > 0.01) {
        vW.addScaledVector(pushDir, neededPushMm * mm);
        vW.applyMatrix4(invWorldMat);
        posAttr.setXYZ(i, vW.x, vW.y, vW.z);
        smoothWeights[i] = Math.min(1.0, neededPushMm / 0.45);
        fixedCount++;
      }
    }
  }

  if (fixedCount > 0) {
    if (!mesh.userData.neighbors && mesh.geometry.index) {
      mesh.userData.neighbors = buildVertexAdjacency(mesh.geometry);
    }
    taubinSmoothMasked(posAttr, mesh.userData.neighbors, smoothWeights, 3);
    posAttr.needsUpdate = true;
    mesh.geometry.computeVertexNormals();
    mesh.geometry.computeBoundingBox();
  }

  intaglio.geometry.dispose();
  mesh.userData.thicknessChecked = true;

  if (wasMerged) {
    await mergeHollowCrownWithIntaglio(false);
  }
  requestRender();

  if (showBanner) {
    showHintBanner(
      fixedCount > 0
        ? `🛡️ <b>Min Thickness Enforced</b> — Smoothly thickened ${fixedCount} thin areas (Wall ≥ ${wallMin.toFixed(2)}mm)`
        : `✅ <b>Wall Thickness OK</b> (Min ${minObservedMm < 50 ? minObservedMm.toFixed(2) : wallMin.toFixed(2)}mm)`,
      true,
      3200
    );
  }
  return { fixedCount, minFoundMm: minObservedMm };
}

function computeNormArcLengths(pts) {
  const n = pts.length;
  const arc = new Float64Array(n + 1);
  let total = 0;
  for (let i = 0; i < n; i++) {
    total += pts[i].distanceTo(pts[(i + 1) % n]);
    arc[i + 1] = total;
  }
  const inv = total > 1e-6 ? 1.0 / total : 1.0 / Math.max(1, n);
  for (let i = 0; i <= n; i++) arc[i] *= inv;
  return arc;
}

function stitchTwoRimsAlignedZipper(outerRim, innerRim, axis) {
  const outTris = [];
  const nO = outerRim.length;
  const nI = innerRim.length;
  if (nO < 3 || nI < 3) return outTris;

  let bestJ = 0;
  let bestSq = Infinity;
  for (let j = 0; j < nI; j++) {
    const dSq = outerRim[0].pt.distanceToSquared(innerRim[j].pt);
    if (dSq < bestSq) {
      bestSq = dSq;
      bestJ = j;
    }
  }
  const alignedInner = innerRim.slice(bestJ).concat(innerRim.slice(0, bestJ));
  const oPts = outerRim.map(r => r.pt);
  const iPts = alignedInner.map(r => r.pt);
  const arcO = computeNormArcLengths(oPts);
  const arcI = computeNormArcLengths(iPts);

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
    const oCur = oPts[i % nO];
    const oNext = oPts[(i + 1) % nO];
    const iCur = iPts[j % nI];
    const iNext = iPts[(j + 1) % nI];

    if (i < nO && (j >= nI || arcO[i + 1] <= arcI[j + 1])) {
      pushOrientedTri(oCur, oNext, iCur);
      i++;
    } else if (j < nI) {
      pushOrientedTri(oCur, iNext, iCur);
      j++;
    }
  }
  return outTris;
}

export async function mergeHollowCrownWithIntaglio(showBanner = true) {
  const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  const mesh = fdi ? unitCrownMeshes.get(fdi) : null;
  if (!mesh) {
    if (showBanner) showHintBanner('⚠️ Place a crown in Step 4 (Anatomy) first!', true, 2400);
    return false;
  }

  ensureUnmergedOuterShell(mesh);

  // Snapshot pre-merge shell so returning to Step 4 restores the free anatomy cleanly
  mesh.userData.preMergeOuterGeo?.dispose();
  mesh.userData.preMergeOuterGeo = mesh.geometry.clone();
  mesh.userData.preMergeTransform = {
    pos: mesh.position.clone(),
    quat: mesh.quaternion.clone(),
    scale: mesh.scale.clone()
  };

  // ALWAYS trim sub-gingival skirt cleanly to the scalloped blue margin line FIRST!
  if (!mesh.userData.trimmedToMargin) {
    applyLiveMarginLockToMesh(mesh, true, false);
  }

  try {
    const innerData = await buildCrownBottomsSurfaceDataWasm(false, false);
    if (innerData?.wasmReady) {
      const mm = innerData.mm || MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
      const p = DESIGN_STATE.params;
      const rtype = DESIGN_STATE.orderTeeth[fdi] || 'crown';
      const marginThick = rtype === 'coping' ? 0.05 : Math.max(0.08, Number(p.marginThickness || 0.16) * 0.5);
      const minWall = Math.max(0.35, Number(p.minThickness || 0.60));
      const minOcc = Math.max(minWall, Number(p.occlusalMinThickness || 1.00));
      const mesialHint = mesh.userData.mesialDir || getDetectedNeighbours(fdi)?.mdDir || new THREE.Vector3(1, 0, 0);

      // Feed the cleanly trimmed single-boundary open cap to Rust/WASM!
      const wasmRes = await buildCrownSolidWasm({
        outerMesh: mesh,
        mesialHint,
        marginThickness: marginThick,
        minWall,
        minOcclusal: minOcc,
        thicknessRamp: 1.5,
        mmScale: mm
      });

      if (wasmRes?.ok) {
        setWasmLastError('');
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
        setWasmLastError(`BuildCrown: ${wasmRes.error}`);
        console.warn('[Crown WASM] Falling back to JS stitcher:', wasmRes.error);
      }
    }
  } catch (err) {
    setWasmLastError(`BuildCrown: ${err?.message || err}`);
    console.warn('[Crown WASM] Exception — using JS stitcher:', err);
  }

  return await mergeHollowCrownFallbackJs(mesh, showBanner);
}

async function mergeHollowCrownFallbackJs(mesh, showBanner) {
  if (!mesh.userData.adapted || !mesh.userData.trimmedToMargin) {
    applyLiveMarginLockToMesh(mesh, true, false);
  }
  if (!mesh.userData.thicknessChecked) {
    await enforceMinimumCrownThickness(false);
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
  if (inIdx) {
    innerRim = extractOrderedLargestBoundaryRim(inPos.array, inIdx.array, mCenter, axis, t1, t2);
  }

  const stitchPositions = stitchTwoRimsAlignedZipper(outerRim, innerRim, axis);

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
      `✨ <b>Hollow Crown Cut &amp; Stitched</b> (${Math.round(stitchPositions.length / 9)} margin collar tris)`,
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

/* ==========================================================================
   Legacy Compatibility Exports (for bridge.js / inlay.js / implant.js)
   ========================================================================== */
export function buildCrownUnitGeometry(arg1 = 16, arg2 = null) {
  let fdi = 16;
  let opts = {};

  if (typeof arg1 === 'object' && arg1 !== null) {
    opts = arg1;
    fdi = Number(opts.fdi || MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi || 16);
  } else {
    fdi = Number(arg1 || MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi || 16);
    if (typeof arg2 === 'object' && arg2 !== null) opts = arg2;
  }

  const geo = createProceduralFallbackCrown(fdi);
  const mm = Number(opts.mmScale || MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0);
  if (Math.abs(mm - 1.0) > 0.02) {
    geo.scale(mm, mm, mm);
  }

  geo.computeBoundingBox();
  const sz = geo.boundingBox.getSize(new THREE.Vector3());
  const sx = opts.widthMm ? (opts.widthMm * mm) / Math.max(0.1, sz.x) : 1;
  const sy = opts.heightMm ? (opts.heightMm * mm) / Math.max(0.1, sz.y) : 1;
  const szScale = opts.depthMm ? (opts.depthMm * mm) / Math.max(0.1, sz.z) : 1;
  if (sx !== 1 || sy !== 1 || szScale !== 1) {
    geo.scale(sx, sy, szScale);
    geo.computeBoundingBox();
    geo.translate(0, -geo.boundingBox.min.y, 0);
  }

  geo.computeVertexNormals();
  geo.computeBoundingBox();
  return geo;
}

export function getCrownMeshForUnit(fdi) {
  return (fdi ? unitCrownMeshes.get(String(fdi)) || unitCrownMeshes.get(Number(fdi)) : null) || getActiveCrownMesh();
}

export const generateCrownForActiveUnit = placeLibraryToothForActiveUnit;
