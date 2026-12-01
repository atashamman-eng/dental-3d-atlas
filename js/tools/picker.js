/* ==========================================================================
   3D Raycaster Picker & Clinical Metadata Banner Tool
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';
import { camera } from '../core/camera.js';
import { TOOTH_CLINICAL_DB, getToothClinicalData } from '../data/teeth-db.js';
import { applyMaterialsAndVisibility } from '../anatomy/visibility.js';
import { updateFdiLabelsProjection } from './fdi-labels.js';

const raycaster = new THREE.Raycaster();
const mouse = new THREE.Vector2();

let infoCardEl = null;
let infoTitleEl = null;
let infoMetaEl = null;
let infoActionBtn = null;
let currentPickedFdi = null;

export function initRaycasterPicker(onInspectToothCallback) {
  infoCardEl = document.getElementById('info-card');
  infoTitleEl = document.getElementById('info-title');
  infoMetaEl = document.getElementById('info-meta');
  infoActionBtn = document.getElementById('info-action-btn');

  if (infoActionBtn) {
    infoActionBtn.addEventListener('click', () => {
      if (currentPickedFdi && typeof onInspectToothCallback === 'function') {
        onInspectToothCallback(currentPickedFdi);
      }
    });
  }

  window.addEventListener('pointerdown', (event) => {
    if (event.target.closest('.top-bar, .tool-strip, .slider-panel, .drawer, nav, button, .info-card, .fdi-pin')) {
      return;
    }

    mouse.x = (event.clientX / window.innerWidth) * 2 - 1;
    mouse.y = -(event.clientY / window.innerHeight) * 2 + 1;

    raycaster.setFromCamera(mouse, camera);
    const rootObj = APP_STATE.currentRoot;
    if (!rootObj) return;

    const intersects = raycaster.intersectObject(rootObj, true);
    if (intersects.length > 0) {
      let targetMesh = null;
      for (let i = 0; i < intersects.length; i++) {
        if (intersects[i].object.isMesh && intersects[i].object.visible) {
          targetMesh = intersects[i].object;
          break;
        }
      }

      if (targetMesh && targetMesh.userData) {
        const fdi = targetMesh.userData.fdi;
        if (fdi && TOOTH_CLINICAL_DB[fdi]) {
          currentPickedFdi = fdi;
          APP_STATE.selectedJawFdi = fdi;
          showClinicalToothBanner(fdi, APP_STATE.currentViewMode === 'tooth');
          if (APP_STATE.currentViewMode !== 'tooth') {
            applyMaterialsAndVisibility(updateFdiLabelsProjection);
          }
        }
      }
    }
  });
}

export function showClinicalToothBanner(fdi, isInternalView = false) {
  if (!infoCardEl || !infoTitleEl || !infoMetaEl) return;
  const code = Number(fdi);
  currentPickedFdi = code;

  const data = getToothClinicalData(code);
  infoTitleEl.textContent = `Tooth ${code} • ${data.name}`;
  infoMetaEl.textContent = `${data.roots || '1 Root'} • ${data.canals || '1 Canal'} • Avg Length: ${data.length || '21.0 mm'}`;

  if (infoActionBtn) {
    infoActionBtn.style.display = isInternalView ? 'none' : 'inline-flex';
  }

  infoCardEl.classList.add('visible');
}

export function hideClinicalToothBanner() {
  if (infoCardEl) {
    infoCardEl.classList.remove('visible');
  }
  currentPickedFdi = null;
}
