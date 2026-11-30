/* ==========================================================================
   Jaw Region Visibility Filter (Full / Upper / Lower) & Material Applicator
   ========================================================================== */

import { APP_STATE } from '../data/config.js';
import { ANATOMICAL_TISSUES } from '../data/tissues.js';
import { createAnatomicalMaterial } from './materials.js';

/**
 * Filters mesh visibility flags (userData.jawVisible) based on active jaw mode:
 * 'full'  = Both Upper & Lower Jaws
 * 'upper' = Strictly Upper Jaw (Maxilla, Upper Gums, Upper Teeth 11-28, Upper Nerves & Vessels)
 * 'lower' = Strictly Lower Jaw (Mandible, Lower Gums, Lower Teeth 31-48, Lower Nerves & Vessels)
 */
export function applyJawRegionFilter(rootObj, mode) {
  if (!rootObj) return;

  rootObj.traverse(child => {
    if (!child.isMesh) {
      child.visible = true;
      return;
    }

    if (mode === 'full') {
      child.userData.jawVisible = true;
      return;
    }

    const tType = child.userData.tissueType;
    const isUpper = Boolean(child.userData.isUpperArch);

    if (mode === 'upper') {
      if (tType === 'maxilla' || tType === 'nerve_upper' || tType === 'vessel_upper') {
        child.userData.jawVisible = true;
      } else if (tType === 'mandible' || tType === 'nerve_lower' || tType === 'vessel_lower') {
        child.userData.jawVisible = false;
      } else {
        child.userData.jawVisible = isUpper;
      }
    } else if (mode === 'lower') {
      if (tType === 'mandible' || tType === 'nerve_lower' || tType === 'vessel_lower') {
        child.userData.jawVisible = true;
      } else if (tType === 'maxilla' || tType === 'nerve_upper' || tType === 'vessel_upper') {
        child.userData.jawVisible = false;
      } else {
        child.userData.jawVisible = !isUpper;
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

    const tType = child.userData.tissueType || 'maxilla';
    const cfg = ANATOMICAL_TISSUES[tType] || ANATOMICAL_TISSUES.maxilla;
    const allowedByJawMode = child.userData.jawVisible !== false;

    // Dental Pulp Nerves (Red): visible in single-tooth view, or in Jaw view when
    // Pulp is checked AND (X-Ray mode is ON, or Jaw Nerves are ON, or Section/Explode is active)
    let isTissueVisible = Boolean(cfg && cfg.visible);
    if (tType === 'pulp' && APP_STATE.currentViewMode !== 'tooth') {
      const showInternalNerves = APP_STATE.isGhostMode
        || ANATOMICAL_TISSUES.nerve_upper.visible
        || ANATOMICAL_TISSUES.nerve_lower.visible
        || APP_STATE.isSectionActive
        || (APP_STATE.explodeFactor > 2)
        || !ANATOMICAL_TISSUES.enamel.visible;
      isTissueVisible = Boolean(ANATOMICAL_TISSUES.pulp.visible && showInternalNerves);
    }

    child.visible = Boolean(allowedByJawMode && isTissueVisible);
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

    child.material = createAnatomicalMaterial(
      tType,
      cfg,
      isSelectedHighlight,
      hasUV,
      child.userData.subLayer
    );
  });

  if (typeof onAfterUpdate === 'function') {
    onAfterUpdate();
  }
}
