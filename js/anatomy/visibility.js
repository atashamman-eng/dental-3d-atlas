/* ==========================================================================
   Jaw Region Visibility Filter (Full / Upper / Lower) & Material Applicator
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';
import { ANATOMICAL_TISSUES } from '../data/tissues.js';
import { createAnatomicalMaterial } from './materials.js';

/**
 * Filters mesh visibility flags (userData.jawVisible) based on the active jaw mode:
 * 'full' = Complete Maxilla & Mandible
 * 'upper' = Maxilla, Upper Teeth (11-28), Upper Gingiva & Superior Neurovascular branches
 * 'lower' = Mandible, Lower Teeth (31-48), Lower Gingiva & Inferior Neurovascular branches
 */
export function applyJawRegionFilter(rootObj, mode) {
  if (!rootObj) return;
  rootObj.updateMatrixWorld(true);

  const fullBox = new THREE.Box3();
  rootObj.traverse(c => {
    if (c.isMesh && !c.userData.excludedSkull) {
      fullBox.expandByObject(c);
    }
  });

  const jawHeight = Math.max(fullBox.max.y - fullBox.min.y, 1);
  const margin = jawHeight * 0.04;
  const midY = APP_STATE.occlusalPlaneY;

  rootObj.traverse(child => {
    // Crucial: Never hide parent Group/Scene nodes
    if (!child.isMesh) {
      child.visible = true;
      return;
    }

    if (child.userData.excludedSkull || child.userData.tissueType === 'excluded') {
      child.visible = false;
      child.userData.jawVisible = false;
      return;
    }

    if (mode === 'full') {
      child.userData.jawVisible = true;
      return;
    }

    const tType = child.userData.tissueType;
    const fdi = child.userData.fdi;
    const mBox = new THREE.Box3().setFromObject(child);
    const mCenterY = mBox.getCenter(new THREE.Vector3()).y;

    // Keep nerves, arteries, and veins visible if any portion reaches the active jaw
    if (tType === 'nerve' || tType === 'artery' || tType === 'vein') {
      if (mode === 'upper') {
        child.userData.jawVisible = (mBox.max.y >= midY - margin);
      } else {
        child.userData.jawVisible = (mBox.min.y <= midY + margin);
      }
      return;
    }

    if (mode === 'upper') {
      if (tType === 'maxilla' || (fdi && fdi < 30)) {
        child.userData.jawVisible = true;
      } else if (tType === 'mandible' || (fdi && fdi >= 30)) {
        child.userData.jawVisible = false;
      } else {
        child.userData.jawVisible = (mCenterY >= midY - margin * 0.5);
      }
    } else if (mode === 'lower') {
      if (tType === 'mandible' || (fdi && fdi >= 30)) {
        child.userData.jawVisible = true;
      } else if (tType === 'maxilla' || (fdi && fdi < 30)) {
        child.userData.jawVisible = false;
      } else {
        child.userData.jawVisible = (mCenterY <= midY + margin * 0.5);
      }
    }
  });
}

/**
 * Applies physical materials, Legend layer checkboxes, X-Ray mode,
 * and active clipping planes to all meshes in the current 3D scene root.
 */
export function applyMaterialsAndVisibility(onAfterUpdate) {
  const rootObj = APP_STATE.currentRoot;
  if (!rootObj) return;

  rootObj.traverse(child => {
    if (!child.isMesh) {
      child.visible = true;
      return;
    }

    if (child.userData.excludedSkull || child.userData.tissueType === 'excluded') {
      child.visible = false;
      return;
    }

    const tType = child.userData.tissueType || 'maxilla';
    const cfg = ANATOMICAL_TISSUES[tType] || ANATOMICAL_TISSUES.maxilla;
    const allowedByJawMode = child.userData.jawVisible !== false;

    child.visible = Boolean(allowedByJawMode && cfg.visible);
    if (!child.visible) return;

    const hasUV = Boolean(
      child.geometry &&
      child.geometry.attributes &&
      child.geometry.attributes.uv
    );

    const isSelectedHighlight = Boolean(
      APP_STATE.selectedJawFdi &&
      APP_STATE.currentViewMode !== 'tooth' &&
      child.userData.fdi === APP_STATE.selectedJawFdi
    );

    child.material = createAnatomicalMaterial(tType, cfg, isSelectedHighlight, hasUV);
  });

  if (typeof onAfterUpdate === 'function') {
    onAfterUpdate();
  }
}
