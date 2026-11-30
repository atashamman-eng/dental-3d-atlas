/* ==========================================================================
   Anatomical Layer Separation (Explode View) — Clean 3-Tier Division (Enamel, Dentin, Nerve)
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';
import { updateCameraDistanceForExplode } from '../core/camera.js';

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

  const rootSize = rootBox.getSize(new THREE.Vector3());
  const spanX = Math.max(rootSize.x, 0.001);
  const spanY = Math.max(rootSize.y, 0.001);
  const spanZ = Math.max(rootSize.z, 0.001);
  const midY = APP_STATE.occlusalPlaneY;

  rootObj.traverse(c => {
    if (!c.isMesh) return;
    c.frustumCulled = false;

    if (!c.userData.origLocalPos) {
      c.userData.origLocalPos = c.position.clone();
    }

    const mBox = new THREE.Box3().setFromObject(c);
    const mCenter = mBox.getCenter(new THREE.Vector3());
    const tType = c.userData.tissueType || 'maxilla';
    const isUpper = c.userData.isUpperArch !== undefined
      ? c.userData.isUpperArch
      : (mCenter.y >= midY);
    const dirY = isUpper ? 1 : -1;

    const worldDelta = new THREE.Vector3(0, 0, 0);

    if (APP_STATE.currentViewMode === 'tooth') {
      // Clean 3-Tier Single Tooth Separation: Enamel (Left), Dentin/Root (Center/Fixed), Pulp/Nerve (Right)
      if (tType === 'enamel') {
        worldDelta.set(-spanX * 1.2, spanY * 0.3, 0);
      } else if (tType === 'pulp') {
        worldDelta.set(spanX * 1.2, 0, spanZ * 0.4);
      } else {
        // Dentin core stays anchored in the middle
        worldDelta.set(0, 0, 0);
      }
    } else {
      // Jaw Mode
      if (tType === 'nerve_upper' || tType === 'nerve_lower' || tType === 'pulp') {
        worldDelta.set(0, dirY * spanY * 0.04, 0);
      } else if (tType === 'vessel_upper' || tType === 'vessel_lower') {
        worldDelta.set(0, dirY * spanY * 0.08, -spanZ * 0.14);
      } else if (tType === 'enamel') {
        worldDelta.set(0, dirY * spanY * 0.3, spanZ * 0.5);
      } else if (tType === 'gums') {
        worldDelta.set(0, dirY * spanY * 0.45, spanZ * 0.9);
      } else if (tType === 'maxilla') {
        worldDelta.set(0, spanY * 0.7, -spanZ * 0.6);
      } else if (tType === 'mandible') {
        worldDelta.set(0, -spanY * 0.7, -spanZ * 0.6);
      } else if (tType === 'skull') {
        worldDelta.set(0, spanY * 0.95, -spanZ * 1.05);
      }
    }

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

export function applyExplodeTransform(onAfterUpdate) {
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

  if (typeof onAfterUpdate === 'function') {
    onAfterUpdate();
  }
}

export function updateExplodeSlider(val, onAfterUpdate) {
  APP_STATE.explodeFactor = parseFloat(val) || 0;
  const valEl = document.getElementById('explode-val');
  if (valEl) {
    valEl.textContent = `${Math.round(APP_STATE.explodeFactor)}%`;
  }
  applyExplodeTransform(onAfterUpdate);
}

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

export function resetExplodeTool(onAfterUpdate) {
  APP_STATE.explodeFactor = 0;

  const slider = document.getElementById('explode-slider');
  const valEl = document.getElementById('explode-val');
  const panel = document.getElementById('explode-panel');
  const btn = document.getElementById('btn-explode');

  if (slider) slider.value = '0';
  if (valEl) valEl.textContent = '0%';
  if (panel) panel.classList.remove('open');
  if (btn) btn.classList.remove('active');

  applyExplodeTransform(onAfterUpdate);
}
