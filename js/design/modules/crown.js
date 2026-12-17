/* ==========================================================================
   Step 4: Tooth Anatomy Library Placement, 3D Transform Gizmo (Move/Rotate/Scale),
   Proportions (MD/BL/Height) & Smooth Cervical Margin Adaptation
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
    mesh.geometry?.dispose();
    mesh.material?.dispose();
  });
  unitCrownMeshes.clear();
  DESIGN_STATE.crownMeshes = [];
  DESIGN_STATE.isGenerated = false;
  requestRender();
}

function fetchCleanGlbGeometry(url) {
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
            if (g.attributes.uv) g.deleteAttribute('uv');
            geos.push(g.index ? g.toNonIndexed() : g);
          }
        });
        if (geos.length === 0) {
          reject(new Error('Empty GLB mesh'));
          return;
        }
        const merged = geos.length === 1 ? geos[0] : BufferGeometryUtils.mergeGeometries(geos, false);
        merged.computeVertexNormals();
        resolve(merged);
      },
      undefined,
      reject
    );
  });
}

function createProceduralFallbackCrown(fdi) {
  const digit = (Number(fdi) || 16) % 10;
  const width = FDI_TARGET_MM[digit] || 9.0;
  const geo = new THREE.SphereGeometry(width * 0.5, 44, 34);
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

export async function placeLibraryToothForActiveUnit() {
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
    geo = await fetchCleanGlbGeometry(url);
    if (statusEl) statusEl.textContent = `${lib.name.split('(')[0].trim()}${note}`;
  } catch (e1) {
    try {
      geo = await fetchCleanGlbGeometry(`./teeth/tooth-${fdi}.glb`);
      if (statusEl) statusEl.textContent = 'Legacy GLB';
    } catch (e2) {
      geo = createProceduralFallbackCrown(fdi);
      if (statusEl) statusEl.textContent = 'Fallback Mesh';
    }
  }

  geo.computeBoundingBox();
  const center = geo.boundingBox.getCenter(new THREE.Vector3());
  geo.translate(-center.x, -center.y, -center.z);

  if (lib.id === 'dannydesigner_5') {
    geo.rotateX(-Math.PI / 2);
  }

  geo.computeBoundingBox();
  const curSize = geo.boundingBox.getSize(new THREE.Vector3());
  const maxSpan = Math.max(curSize.x, curSize.z, 0.001);

  const mBox = new THREE.Box3().setFromPoints(marginPts);
  const mSize = mBox.getSize(new THREE.Vector3());
  const mCenter = new THREE.Vector3();
  marginPts.forEach(p => mCenter.add(p));
  mCenter.divideScalar(marginPts.length);

  const axis = (DESIGN_STATE.customInsertionAxis || entry?.insertionAxis || MARGIN_STATE.insertionAxis || new THREE.Vector3(0, 1, 0)).clone().normalize();
  const targetWidth = Math.max(mSize.x, mSize.z, 5.2) * 1.12;
  const uniformScale = targetWidth / maxSpan;
  geo.scale(uniformScale, uniformScale, uniformScale);
  geo.computeVertexNormals();

  const oldMesh = unitCrownMeshes.get(fdi);
  if (oldMesh) {
    if (gizmo.object === oldMesh) gizmo.detach();
    restorationsRoot.remove(oldMesh);
    oldMesh.geometry?.dispose();
    oldMesh.material?.dispose();
  }

  const mat = buildCrownShaderMaterial(DESIGN_STATE, false);
  const mesh = new THREE.Mesh(geo, mat);
  mesh.position.copy(mCenter).addScaledVector(axis, targetWidth * 0.42);
  mesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axis);
  mesh.name = `Restoration_${fdi}_${rtype}`;
  mesh.userData = {
    isCrown: true,
    fdi,
    center: mCenter.clone(),
    upAxis: axis.clone(),
    basePositions: new Float32Array(geo.attributes.position.array),
    undoStack: [],
    adapted: false
  };

  restorationsRoot.add(mesh);
  unitCrownMeshes.set(fdi, mesh);
  DESIGN_STATE.crownMeshes = Array.from(unitCrownMeshes.values());
  DESIGN_STATE.isGenerated = true;

  resetProportionSlidersUI();
  attachCrownGizmoToActiveUnit();
  requestRender();
  showHintBanner(`🦷 <b>Placed #${fdi}</b> — Drag gizmo to adjust angle/size, then tap <b>🧲 Adapt to Margin</b>`, true, 3800);
  return mesh;
}

export function adaptActiveCrownToMargin() {
  const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  const mesh = fdi ? unitCrownMeshes.get(fdi) : null;
  if (!mesh) {
    showHintBanner('⚠️ Place a library tooth first!', true, 2200);
    return;
  }

  const entry = MARGIN_STATE.savedMargins.get(fdi);
  const marginPts = entry?.denseMarginPolyline?.length >= 6
    ? entry.denseMarginPolyline
    : (entry?.controlPoints?.length >= 3 ? entry.controlPoints : MARGIN_STATE.controlPoints);

  if (!marginPts || marginPts.length < 3) {
    showHintBanner('⚠️ No closed margin line found for this tooth.', true, 2200);
    return;
  }

  const posAttr = mesh.geometry.attributes.position;
  mesh.userData.undoStack.push(new Float32Array(posAttr.array));
  if (mesh.userData.undoStack.length > 12) mesh.userData.undoStack.shift();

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
  const blendBand = Math.max(1.2 * mm, (DESIGN_STATE.params.adaptHeight || 2.0) * mm);
  const crownHeight = Math.max(2.0 * mm, maxH - minH);
  const cervicalThreshold = minH + Math.min(blendBand, crownHeight * 0.45);
  const rtype = DESIGN_STATE.orderTeeth[fdi] || 'crown';
  const marginOffsetOut = rtype === 'coping' ? 0.0 : (DESIGN_STATE.params.cementGap * 0.5 * mm);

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

      const targetPt = closest.clone().addScaledVector(radial, marginOffsetOut);
      if (t > 0.72) {
        const snapT = (t - 0.72) / 0.28;
        w.pos.lerp(targetPt, Math.min(1, weight * 0.85 + snapT * 0.15));
      } else {
        w.pos.lerp(new THREE.Vector3(targetPt.x, w.pos.y, targetPt.z), weight * 0.78);
      }

      w.pos.applyMatrix4(invWorldMat);
      posAttr.setXYZ(i, w.pos.x, w.pos.y, w.pos.z);
    }
  }

  posAttr.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
  mesh.userData.adapted = true;

  requestRender();
  showHintBanner(`🧲 <b>Adapted #${fdi} to Margin</b> — Cervical seal locked, cusps preserved!`, true, 3200);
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
    placeLibraryToothForActiveUnit().then(() => {
      if (typeof onCrownChanged === 'function') onCrownChanged();
    });
  });

  document.getElementById('btn-place-tooth')?.addEventListener('click', () => {
    placeLibraryToothForActiveUnit().then(() => {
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
    if (m) { m.scale.x *= -1; requestRender(); showToast('⇄ Mirrored Mesial / Distal'); }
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
        m.scale[axisKey] = val * (m.scale[axisKey] < 0 ? -1 : 1);
        requestRender();
      }
    });
  };
  bindScale('scale-md', 'val-scale-md', 'x');
  bindScale('scale-oc', 'val-scale-oc', 'y');
  bindScale('scale-bl', 'val-scale-bl', 'z');
}
