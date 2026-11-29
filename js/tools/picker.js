/* ==========================================================================
   3D Raycaster Touch/Click Picker & Clinical Tooth Info Banner Controller
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';
import { ANATOMICAL_TISSUES } from '../data/tissues.js';
import { getToothClinicalInfo, isUpperFdi } from '../data/teeth-db.js';
import { renderer } from '../core/scene.js';
import { camera } from '../core/camera.js';
import { clippingPlane } from '../anatomy/materials.js';
import { applyMaterialsAndVisibility } from '../anatomy/visibility.js';
import { updateFdiLabelsProjection } from './fdi-labels.js';

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();

const infoCard = document.getElementById('info-card');
const infoTitle = document.getElementById('info-title');
const infoMeta = document.getElementById('info-meta');
const infoActionBtn = document.getElementById('info-action-btn');
const viewTitle = document.getElementById('view-title');

let onInspectToothCallback = null;

/**
 * Displays the top clinical metadata card for a specific FDI tooth number
 */
export function showClinicalToothBanner(fdi, isSingleToothView = false) {
  const info = getToothClinicalInfo(fdi);
  if (!info || !infoCard) return;

  if (infoTitle) {
    infoTitle.textContent = `Tooth ${fdi} • ${info.name}`;
  }
  if (infoMeta) {
    infoMeta.textContent = `${info.roots} • ${info.canals} • Avg Length: ${info.len}`;
  }
  if (infoActionBtn) {
    infoActionBtn.style.display = isSingleToothView ? 'none' : 'inline-block';
    infoActionBtn.onclick = () => {
      if (typeof onInspectToothCallback === 'function') {
        onInspectToothCallback(fdi);
      }
    };
  }

  infoCard.classList.add('visible');
}

/**
 * Hides the clinical tooth metadata card
 */
export function hideClinicalToothBanner() {
  if (infoCard) {
    infoCard.classList.remove('visible');
  }
}

/**
 * Finds the closest FDI tooth code for a 3D hit point on the dental arch
 * if the mesh itself does not carry an explicit userData.fdi attribute.
 */
function resolveHitFdi(mesh, hitPoint) {
  if (mesh.userData.fdi) {
    return mesh.userData.fdi;
  }

  const tType = mesh.userData.tissueType;
  if (tType !== 'enamel' && tType !== 'dentin') {
    return null;
  }

  const isUpperHit = hitPoint.y >= APP_STATE.occlusalPlaneY;
  let closestFdi = null;
  let minDistSq = Infinity;

  Object.entries(APP_STATE.fdiToothAnchors).forEach(([fdiStr, anchorPos]) => {
    const fdi = Number(fdiStr);
    if (isUpperFdi(fdi) !== isUpperHit) return;

    const dSq = anchorPos.distanceToSquared(hitPoint);
    if (dSq < minDistSq) {
      minDistSq = dSq;
      closestFdi = fdi;
    }
  });

  return closestFdi;
}

/**
 * Initializes pointer tap detection on the WebGL canvas
 */
export function initRaycasterPicker(onInspectSingleTooth) {
  onInspectToothCallback = onInspectSingleTooth;
  const domEl = renderer.domElement;
  if (!domEl) return;

  let downX = 0;
  let downY = 0;
  let downTime = 0;

  domEl.addEventListener('pointerdown', (e) => {
    downX = e.clientX;
    downY = e.clientY;
    downTime = performance.now();
  });

  domEl.addEventListener('pointerup', (e) => {
    const moveDist = Math.hypot(e.clientX - downX, e.clientY - downY);
    const elapsed = performance.now() - downTime;

    // Ignore drag gestures used for OrbitControls rotation or panning
    if (moveDist > 6 || elapsed > 380 || !APP_STATE.currentRoot) {
      return;
    }

    const rect = domEl.getBoundingClientRect();
    pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;

    raycaster.setFromCamera(pointerNDC, camera);

    const pickableMeshes = [];
    APP_STATE.currentRoot.traverse(c => {
      if (c.isMesh && c.visible && !c.userData.excludedSkull) {
        pickableMeshes.push(c);
      }
    });

    const intersects = raycaster.intersectObjects(pickableMeshes, false);

    // Filter out hits that lie on the clipped-away side of an active section plane
    const validHit = intersects.find(hit => {
      if (!APP_STATE.isSectionActive) return true;
      return clippingPlane.distanceToPoint(hit.point) >= -0.001;
    });

    if (!validHit) {
      if (APP_STATE.currentViewMode !== 'tooth' && APP_STATE.selectedJawFdi) {
        APP_STATE.selectedJawFdi = null;
        hideClinicalToothBanner();
        applyMaterialsAndVisibility(updateFdiLabelsProjection);
      }
      return;
    }

    const hitMesh = validHit.object;
    const tType = hitMesh.userData.tissueType || 'maxilla';
    const tissueCfg = ANATOMICAL_TISSUES[tType];

    if (APP_STATE.currentViewMode === 'tooth') {
      if (viewTitle && tissueCfg) {
        viewTitle.textContent = `🦷 Tooth ${APP_STATE.activeFdiTooth} • ${tissueCfg.name}`;
      }
      return;
    }

    const hitFdi = resolveHitFdi(hitMesh, validHit.point);
    if (hitFdi) {
      APP_STATE.selectedJawFdi = hitFdi;
      showClinicalToothBanner(hitFdi, false);
      if (viewTitle) {
        viewTitle.textContent = `🦷 Tooth ${hitFdi} Selected`;
      }
      applyMaterialsAndVisibility(updateFdiLabelsProjection);
    } else {
      APP_STATE.selectedJawFdi = null;
      hideClinicalToothBanner();
      if (viewTitle && tissueCfg) {
        viewTitle.textContent = `🔬 ${tissueCfg.name}`;
      }
      applyMaterialsAndVisibility(updateFdiLabelsProjection);
    }
  });
}
