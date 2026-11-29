/* ==========================================================================
   Anatomical Layer Separation (Explode View) with Centered Neurovascular Core
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';
import { updateCameraDistanceForExplode } from '../core/camera.js';

/**
 * Computes and caches each mesh's original local position and its
 * world-to-local explosion vector so layers separate cleanly without drifting.
 */
export function prepareExplodeOrigins(rootObj) {
  if (!rootObj) return;
  rootObj.updateMatrixWorld(true);

  const rootBox = new THREE.Box3();
  rootObj.traverse(c => {
    if (c.isMesh && !c.userData.excludedSkull) {
      rootBox.expandByObject(c);
    }
  });
  if (rootBox.isEmpty()) return;

  const rootCenter = rootBox.getCenter(new THREE.Vector3());
  const rootSize = rootBox.getSize(new THREE.Vector3());
  const spanX = Math.max(rootSize.x, 0.001);
  const spanY = Math.max(rootSize.y, 0.001);
  const spanZ = Math.max(rootSize.z, 0.001);

  rootObj.traverse(c => {
    if (!c.isMesh || c.userData.excludedSkull) return;
    c.frustumCulled = false;

    if (!c.userData.origLocalPos) {
      c.userData.origLocalPos = c.position.clone();
    }

    const mBox = new THREE.Box3().setFromObject(c);
    const mCenter = mBox.getCenter(new THREE.Vector3());
    const tType = c.userData.tissueType || 'maxilla';
    const isUpper = mCenter.y >= APP_STATE.occlusalPlaneY;

    const worldDelta = new THREE.Vector3(0, 0, 0);

    if (APP_STATE.currentViewMode === 'tooth') {
      // Single Tooth 3-Part Dissection: Enamel left-up, Dentin centered, Pulp right-forward
      if (tType === 'enamel') {
        worldDelta.set(-spanX * 0.65, spanY * 0.28, 0);
      } else if (tType === 'pulp') {
        worldDelta.set(spanX * 0.65, -spanY * 0.08, spanZ * 0.25);
      } else {
        worldDelta.set(0, 0, 0);
      }
    } else {
      // Full / Upper / Lower Jaw Separation: Nerves & Vessels stay anchored at center
      if (tType === 'nerve' || tType === 'artery' || tType === 'vein' || tType === 'pulp') {
        worldDelta.set(0, 0, 0);
      } else if (tType === 'maxilla') {
        worldDelta.set(0, spanY * 0.26, -spanZ * 0.08);
      } else if (tType === 'mandible') {
        worldDelta.set(0, -spanY * 0.26, -spanZ * 0.08);
      } else if (tType === 'gums') {
        worldDelta.set(0, (isUpper ? 1 : -1) * spanY * 0.16, spanZ * 0.18);
      } else if (tType === 'enamel' || tType === 'dentin') {
        worldDelta.set(0, (isUpper ? 1 : -1) * spanY * 0.07, spanZ * 0.06);
      } else if (tType === 'muscle') {
        const sideSign = mCenter.x >= rootCenter.x ? 1 : -1;
        worldDelta.set(sideSign * spanX * 0.16, 0, -spanZ * 0.1);
      }
    }

    // Convert world displacement vector into the mesh parent's local coordinate space
    const parentQuat = new THREE.Quaternion();
    const parentScale = new THREE.Vector3(1, 1, 1);
    if (c.parent) {
      c.parent.getWorldQuaternion(parentQuat).invert();
      c.parent.getWorldScale(parentScale);
    }

    const safeScale = new THREE.Vector3(
      Math.abs(parentScale.x) > 1e-6 ? parentScale.x : 1,
      Math.abs(parentScale.y) > 1e-6 ? parentScale.y : 1,
      Math.abs(parentScale.z) > 1e-6 ? parentScale.z : 1
    );

    c.userData.localExplodeVec = worldDelta
      .clone()
      .applyQuaternion(parentQuat)
      .divide(safeScale);
  });
}

/**
 * Applies the current explode percentage (0 - 100%) to all meshes in the active model
 */
export function applyExplodeTransform(onUpdate) {
  const rootObj = APP_STATE.currentRoot;
  if (!rootObj) return;

  const t = (APP_STATE.explodeFactor || 0) / 100.0;

  rootObj.traverse(c => {
    if (c.isMesh && c.userData.origLocalPos && c.userData.localExplodeVec) {
      c.position
        .copy(c.userData.origLocalPos)
        .addScaledVector(c.userData.localExplodeVec, t);
    }
  });

  updateCameraDistanceForExplode();

  if (typeof onUpdate === 'function') {
    onUpdate();
  }
}

/**
 * Handles explode slider input updates
 */
export function updateExplodeSlider(val, onUpdate) {
  APP_STATE.explodeFactor = parseFloat(val) || 0;
  const valEl = document.getElementById('explode-val');
  if (valEl) {
    valEl.textContent = `${Math.round(APP_STATE.explodeFactor)}%`;
  }
  applyExplodeTransform(onUpdate);
}

/**
 * Toggles the layer separation slider panel open/closed
 */
export function toggleExplodePanel() {
  const sectionPanel = document.getElementById('section-panel');
  const sectionBtn = document.getElementById('btn-section');
  if (sectionPanel) sectionPanel.classList.remove('open');
  if (sectionBtn) sectionBtn.classList.remove('active');

  const panel = document.getElementById('explode-panel');
  const btn = document.getElementById('btn-explode');
  if (!panel || !btn) return;

  const isOpen = panel.classList.toggle('open');
  btn.classList.toggle('active', isOpen);
}

/**
 * Resets layer separation back to 0%
 */
export function resetExplodeTool(onUpdate) {
  APP_STATE.explodeFactor = 0;

  const slider = document.getElementById('explode-slider');
  const valEl = document.getElementById('explode-val');
  const panel = document.getElementById('explode-panel');
  const btn = document.getElementById('btn-explode');

  if (slider) slider.value = '0';
  if (valEl) valEl.textContent = '0%';
  if (panel) panel.classList.remove('open');
  if (btn) btn.classList.remove('active');

  applyExplodeTransform(onUpdate);
}
