/* ==========================================================================
   3D Floating FDI Tooth Number Anchors & Real-Time Screen Projection
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';
import { ANATOMICAL_TISSUES } from '../data/tissues.js';
import { ALL_FDI_LIST, TOOTH_CLINICAL_DB, isUpperFdi } from '../data/teeth-db.js';
import { camera } from '../core/camera.js';

const fdiOverlay = document.getElementById('fdi-overlay');
let onToothBadgeClick = null;

/**
 * Registers the callback invoked when a user taps a floating 3D FDI badge
 */
export function setFdiBadgeClickHandler(handler) {
  onToothBadgeClick = handler;
}

/**
 * Creates the 32 floating DOM badge elements inside #fdi-overlay
 */
function buildFdiBadgeElements() {
  if (!fdiOverlay) return;
  fdiOverlay.innerHTML = '';
  APP_STATE.fdiBadgeElements = {};

  ALL_FDI_LIST.forEach(fdi => {
    const pin = document.createElement('div');
    pin.className = 'fdi-pin';
    pin.textContent = String(fdi);
    pin.style.display = 'none';

    pin.addEventListener('click', (e) => {
      e.stopPropagation();
      if (typeof onToothBadgeClick === 'function') {
        onToothBadgeClick(fdi);
      }
    });

    fdiOverlay.appendChild(pin);
    APP_STATE.fdiBadgeElements[fdi] = pin;
  });
}

/**
 * Computes 3D world anchor coordinates for all 32 permanent teeth crowns
 * from core.glb geometry with angular arch sorting and parametric fallbacks.
 */
export function computeFdiAnchors(coreGroup, midY) {
  if (!coreGroup) return;
  APP_STATE.fdiToothAnchors = {};

  const upperToothMeshes = [];
  const lowerToothMeshes = [];

  coreGroup.traverse(c => {
    if (!c.isMesh || c.userData.excludedSkull) return;
    const tType = c.userData.tissueType;

    if (tType === 'enamel' || tType === 'dentin' || c.userData.fdi) {
      const b = new THREE.Box3().setFromObject(c);
      const center = b.getCenter(new THREE.Vector3());

      if (c.userData.fdi && TOOTH_CLINICAL_DB[c.userData.fdi]) {
        if (!APP_STATE.fdiToothAnchors[c.userData.fdi]) {
          APP_STATE.fdiToothAnchors[c.userData.fdi] = center.clone();
        } else {
          APP_STATE.fdiToothAnchors[c.userData.fdi].lerp(center, 0.5);
        }
      }

      if (center.y >= midY) {
        upperToothMeshes.push({ mesh: c, center, box: b });
      } else {
        lowerToothMeshes.push({ mesh: c, center, box: b });
      }
    }
  });

  const coreBox = new THREE.Box3().setFromObject(coreGroup);
  const archCenter = coreBox.getCenter(new THREE.Vector3());
  const archSize = coreBox.getSize(new THREE.Vector3());
  const backZ = coreBox.min.z + archSize.z * 0.15;

  // Angular arch distribution for upper teeth if explicit FDI tags were partial
  const existingUpperCount = Object.keys(APP_STATE.fdiToothAnchors).filter(k => Number(k) < 30).length;
  if (upperToothMeshes.length >= 14 && existingUpperCount < 10) {
    const sortedUpper = [...upperToothMeshes].sort((a, b) => {
      const angA = Math.atan2(a.center.x - archCenter.x, a.center.z - backZ);
      const angB = Math.atan2(b.center.x - archCenter.x, b.center.z - backZ);
      return angA - angB;
    });
    const upperFdis = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28];
    for (let i = 0; i < sortedUpper.length; i++) {
      const idx = Math.min(15, Math.floor((i / sortedUpper.length) * 16));
      const fdi = upperFdis[idx];
      sortedUpper[i].mesh.userData.fdi = fdi;
      if (!APP_STATE.fdiToothAnchors[fdi]) {
        APP_STATE.fdiToothAnchors[fdi] = sortedUpper[i].center.clone();
      }
    }
  }

  // Angular arch distribution for lower teeth if explicit FDI tags were partial
  const existingLowerCount = Object.keys(APP_STATE.fdiToothAnchors).filter(k => Number(k) > 30).length;
  if (lowerToothMeshes.length >= 14 && existingLowerCount < 10) {
    const sortedLower = [...lowerToothMeshes].sort((a, b) => {
      const angA = Math.atan2(a.center.x - archCenter.x, a.center.z - backZ);
      const angB = Math.atan2(b.center.x - archCenter.x, b.center.z - backZ);
      return angB - angA;
    });
    const lowerFdis = [38, 37, 36, 35, 34, 33, 32, 31, 41, 42, 43, 44, 45, 46, 47, 48];
    for (let i = 0; i < sortedLower.length; i++) {
      const idx = Math.min(15, Math.floor((i / sortedLower.length) * 16));
      const fdi = lowerFdis[idx];
      sortedLower[i].mesh.userData.fdi = fdi;
      if (!APP_STATE.fdiToothAnchors[fdi]) {
        APP_STATE.fdiToothAnchors[fdi] = sortedLower[i].center.clone();
      }
    }
  }

  // Parametric Dental Arch Fallback for any remaining unanchored tooth codes
  const rx = archSize.x * 0.34;
  const rz = archSize.z * 0.36;
  const upperY = midY + archSize.y * 0.07;
  const lowerY = midY - archSize.y * 0.07;
  const archFrontZ = archCenter.z + rz * 0.85;
  const archBaseZ = archCenter.z - rz * 0.25;

  const upperOrder = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28];
  upperOrder.forEach((fdi, i) => {
    if (!APP_STATE.fdiToothAnchors[fdi]) {
      const t = (i / 15) * 2 - 1;
      const angle = t * (Math.PI * 0.44);
      const x = archCenter.x + Math.sin(angle) * rx;
      const z = archBaseZ + Math.cos(angle) * (archFrontZ - archBaseZ);
      APP_STATE.fdiToothAnchors[fdi] = new THREE.Vector3(x, upperY, z);
    }
  });

  const lowerOrder = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38];
  lowerOrder.forEach((fdi, i) => {
    if (!APP_STATE.fdiToothAnchors[fdi]) {
      const t = (i / 15) * 2 - 1;
      const angle = t * (Math.PI * 0.42);
      const x = archCenter.x + Math.sin(angle) * (rx * 0.94);
      const z = archBaseZ + Math.cos(angle) * (archFrontZ - archBaseZ) * 0.95;
      APP_STATE.fdiToothAnchors[fdi] = new THREE.Vector3(x, lowerY, z);
    }
  });

  buildFdiBadgeElements();
}

/**
 * Projects 3D tooth crown coordinates onto 2D screen coordinates every frame
 * when FDI labels are active.
 */
export function updateFdiLabelsProjection() {
  const badges = APP_STATE.fdiBadgeElements;
  if (!APP_STATE.isFdiLabelsActive || APP_STATE.currentViewMode === 'tooth' || !APP_STATE.currentRoot) {
    Object.values(badges).forEach(el => {
      if (el) el.style.display = 'none';
    });
    return;
  }

  const w = window.innerWidth;
  const h = window.innerHeight;
  const rootBox = new THREE.Box3().setFromObject(APP_STATE.currentRoot);
  const spanY = Math.max(rootBox.getSize(new THREE.Vector3()).y, 1);
  const spanZ = Math.max(rootBox.getSize(new THREE.Vector3()).z, 1);
  const t = (APP_STATE.explodeFactor || 0) / 100.0;

  ALL_FDI_LIST.forEach(fdi => {
    const pin = badges[fdi];
    const baseAnchor = APP_STATE.fdiToothAnchors[fdi];
    if (!pin || !baseAnchor) return;

    const isUpper = isUpperFdi(fdi);
    if (APP_STATE.currentViewMode === 'upper' && !isUpper) {
      pin.style.display = 'none';
      return;
    }
    if (APP_STATE.currentViewMode === 'lower' && isUpper) {
      pin.style.display = 'none';
      return;
    }
    if (!ANATOMICAL_TISSUES.enamel.visible && !ANATOMICAL_TISSUES.dentin.visible) {
      pin.style.display = 'none';
      return;
    }

    const worldPos = baseAnchor.clone();
    if (t > 0) {
      worldPos.y += (isUpper ? 1 : -1) * spanY * 0.07 * t;
      worldPos.z += spanZ * 0.06 * t;
    }

    const projected = worldPos.project(camera);
    if (projected.z > 1 || projected.z < -1) {
      pin.style.display = 'none';
      return;
    }

    const sx = (projected.x * 0.5 + 0.5) * w;
    const sy = (-projected.y * 0.5 + 0.5) * h;

    if (sx < 16 || sx > w - 16 || sy < 48 || sy > h - 85) {
      pin.style.display = 'none';
      return;
    }

    pin.style.display = 'block';
    pin.style.left = `${sx}px`;
    pin.style.top = `${sy}px`;
    pin.classList.toggle('selected', APP_STATE.selectedJawFdi === fdi);
  });
}

/**
 * Toggles floating 3D FDI tooth numbers on/off
 */
export function toggleFdiLabels(onSwitchToFullJaw) {
  APP_STATE.isFdiLabelsActive = !APP_STATE.isFdiLabelsActive;
  const btn = document.getElementById('fdi-toggle');
  if (btn) {
    btn.classList.toggle('active-green', APP_STATE.isFdiLabelsActive);
  }

  if (APP_STATE.isFdiLabelsActive && APP_STATE.currentViewMode === 'tooth') {
    if (typeof onSwitchToFullJaw === 'function') {
      onSwitchToFullJaw();
      return;
    }
  }

  updateFdiLabelsProjection();
}
