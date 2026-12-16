/* ==========================================================================
   Step 6: Occlusal Contacts Heatmap, Boolean Auto-Cut & Cross-Section Slicer
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE, getActiveClipPlanes, showHintBanner } from '../core/state.js';
import { buildCrownShaderMaterial } from '../core/materials.js';
import { bindParamSlider } from '../core/params.js';
import { restorationsRoot, requestRender } from '../core/camera.js';
import { getAntagonistMeshes, updateScanClipping } from '../core/loader.js';
import { getActiveCrownMesh } from './crown.js';

function buildAntagonistSpatialGrid(cellSize = 1.8) {
  const antags = getAntagonistMeshes();
  if (!antags || antags.length === 0) return null;

  const grid = new Map();
  const v = new THREE.Vector3();
  const antagBox = new THREE.Box3();

  antags.forEach(mesh => {
    if (!mesh?.geometry?.attributes?.position) return;
    mesh.updateMatrixWorld(true);
    antagBox.expandByObject(mesh);
    const pos = mesh.geometry.attributes.position;
    const step = pos.count > 45000 ? Math.ceil(pos.count / 45000) : 1;
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      const key = `${Math.floor(v.x / cellSize)},${Math.floor(v.y / cellSize)},${Math.floor(v.z / cellSize)}`;
      if (!grid.has(key)) grid.set(key, []);
      grid.get(key).push(v.clone());
    }
  });

  return { grid, cellSize, center: antagBox.getCenter(new THREE.Vector3()) };
}

function queryNearestAntag(spatial, pt) {
  const { grid, cellSize } = spatial;
  const gx = Math.floor(pt.x / cellSize);
  const gy = Math.floor(pt.y / cellSize);
  const gz = Math.floor(pt.z / cellSize);
  let bestSq = Infinity;
  let bestPt = null;

  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const dSq = pt.distanceToSquared(bucket[k]);
          if (dSq < bestSq) {
            bestSq = dSq;
            bestPt = bucket[k];
          }
        }
      }
    }
  }
  return { dist: Math.sqrt(bestSq), point: bestPt };
}

/**
 * Computes real 3D occlusal clearance heatmap on the active library crown mesh
 * and optionally performs one-tap Auto-Cut relief of penetrating contacts.
 */
export function runOcclusalContactMap(autoCut = false) {
  const mesh = getActiveCrownMesh();
  if (!mesh) {
    showHintBanner('⚠️ Place a crown in Step 4 (Anatomy) first!', true, 2400);
    return;
  }

  const spatial = buildAntagonistSpatialGrid(1.8);
  if (!spatial) {
    showHintBanner('⚠️ Load an Antagonist jaw scan (Page 2) for occlusal contacts!', true, 2800);
    return;
  }

  if (!autoCut && DESIGN_STATE.heatmapEnabled) {
    DESIGN_STATE.heatmapEnabled = false;
    document.getElementById('btn-toggle-heatmap')?.classList.remove('active');
    mesh.material?.dispose();
    mesh.material = buildCrownShaderMaterial(DESIGN_STATE, false);
    requestRender();
    showHintBanner('🌡 Occlusal Heatmap OFF', true, 1600);
    return;
  }

  mesh.updateMatrixWorld(true);
  const worldMat = mesh.matrixWorld.clone();
  const invMat = worldMat.clone().invert();
  const geo = mesh.geometry;
  const pos = geo.attributes.position;

  if (autoCut) {
    if (!mesh.userData.undoStack) mesh.userData.undoStack = [];
    mesh.userData.undoStack.push(new Float32Array(pos.array));
  }

  const unitCenter = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
  const antagAbove = spatial.center.y >= unitCenter.y;
  const cutClearance = Math.max(0.0, -DESIGN_STATE.params.booleanCutOffset || 0.04);

  const colors = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  const c = new THREE.Color();
  let heavyContacts = 0;

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(worldMat);
    const { dist, point } = queryNearestAntag(spatial, v);
    let signedDist = dist;

    if (point) {
      const penetrating = antagAbove ? (v.y > point.y) : (v.y < point.y);
      if (penetrating && dist < 2.0) {
        signedDist = -dist;
        heavyContacts++;
        if (autoCut) {
          v.y = antagAbove ? (point.y - cutClearance) : (point.y + cutClearance);
          v.applyMatrix4(invMat);
          pos.setXYZ(i, v.x, v.y, v.z);
          signedDist = cutClearance;
        }
      }
    }

    if (signedDist <= 0.05) c.setHex(0xef4444);
    else if (signedDist <= 0.25) c.setHex(0xf59e0b);
    else if (signedDist <= 0.60) c.setHex(0x22c55e);
    else c.setHex(0x3b82f6);

    colors[i * 3] = c.r;
    colors[i * 3 + 1] = c.g;
    colors[i * 3 + 2] = c.b;
  }

  if (autoCut) {
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  DESIGN_STATE.heatmapEnabled = true;
  document.getElementById('btn-toggle-heatmap')?.classList.add('active');
  mesh.material?.dispose();
  mesh.material = buildCrownShaderMaterial(DESIGN_STATE, true);
  requestRender();

  showHintBanner(
    autoCut
      ? `✂️ <b>Auto-Cut Relieved ${heavyContacts} contact points</b>`
      : `🔥 <b>Heatmap Active</b> (${heavyContacts} heavy occlusal contacts)`,
    true,
    3000
  );
}

export function applyClippingPlane() {
  const s = DESIGN_STATE.clipFlip;
  const pos = DESIGN_STATE.clipPos;

  if (DESIGN_STATE.clipAxis === 'x') DESIGN_STATE.clipPlane.set(new THREE.Vector3(-s, 0, 0), pos * s);
  else if (DESIGN_STATE.clipAxis === 'y') DESIGN_STATE.clipPlane.set(new THREE.Vector3(0, -s, 0), pos * s);
  else if (DESIGN_STATE.clipAxis === 'z') DESIGN_STATE.clipPlane.set(new THREE.Vector3(0, 0, -s), pos * s);

  const planes = getActiveClipPlanes();
  restorationsRoot.traverse(c => {
    if (c.isMesh && c.material) {
      c.material.clippingPlanes = planes;
      c.material.needsUpdate = true;
    }
  });
  updateScanClipping();
  requestRender();
}

export function bindOcclusionAndSlicerControls() {
  document.getElementById('btn-toggle-heatmap')?.addEventListener('click', () => runOcclusalContactMap(false));
  document.getElementById('btn-auto-cut-occl')?.addEventListener('click', () => runOcclusalContactMap(true));
  bindParamSlider('slider-boolean-offset', 'val-boolean-offset', DESIGN_STATE.params, 'booleanCutOffset', 'mm');

  document.querySelectorAll('#step-pane-contacts [data-clip]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#step-pane-contacts [data-clip]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      DESIGN_STATE.clipAxis = btn.dataset.clip || 'off';
      applyClippingPlane();
    });
  });

  document.getElementById('clip-pos')?.addEventListener('input', (e) => {
    DESIGN_STATE.clipPos = parseFloat(e.target.value);
    const valEl = document.getElementById('val-clip-pos');
    if (valEl) valEl.textContent = `${DESIGN_STATE.clipPos.toFixed(1)} mm`;
    if (DESIGN_STATE.clipAxis !== 'off') applyClippingPlane();
  });

  document.getElementById('btn-flip-clip')?.addEventListener('click', () => {
    DESIGN_STATE.clipFlip *= -1;
    if (DESIGN_STATE.clipAxis !== 'off') applyClippingPlane();
    showHintBanner('⇄ Flipped cross-section side', true, 1600);
  });
}
