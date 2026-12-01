/* ==========================================================================
   3D Raycaster Picker & Clinical Metadata Banner Tool
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';
import { camera, scene } from '../core/scene.js';
import { TOOTH_CLINICAL_DB, getToothClinicalData } from '../data/teeth-db.js';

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
    // Ignore clicks on HUD overlays or buttons
    if (event.target.closest('.top-bar, .tool-strip, .slider-panel, .drawer, nav, button')) {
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
        if (fdi) {
          currentPickedFdi = fdi;
          APP_STATE.selectedJawFdi = fdi;
          showClinicalToothBanner(fdi, false);
          if (APP_STATE.currentViewMode !== 'tooth') {
            // Trigger redraw to highlight selected tooth in jaw view
            import('../anatomy/visibility.js').then(m => m.applyMaterialsAndVisibility());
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
  const archName = code < 30 ? 'Maxillary' : 'Mandibular';
  const sideName = (code % 10 <= 4) ? 'Right' : 'Left';

  infoTitleEl.textContent = `Tooth ${code} • ${archName} ${sideName}`;
  infoMetaEl.textContent = `${data.roots || '1 Root'} • ${data.canals || '1 Canal'} • Length: ${data.length || '21.0 mm'}`;

  if (infoActionBtn) {
    infoActionBtn.style.display = isInternalView ? 'none' : 'inline-flex';
    infoActionBtn.textContent = isInternalView ? 'Viewing Internals' : '🔍 3D Internals';
  }

  infoCardEl.classList.add('visible');
}

export function hideClinicalToothBanner() {
  if (infoCardEl) {
    infoCardEl.classList.remove('visible');
  }
  currentPickedFdi = null;
}
