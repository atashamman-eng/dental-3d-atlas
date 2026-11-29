/* ==========================================================================
   3D Cross-Section Clipping Tool (X / Y / Z Axes & Plane Inversion)
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';
import { clippingPlane } from '../anatomy/materials.js';
import { applyMaterialsAndVisibility } from '../anatomy/visibility.js';

/**
 * Recalculates the 3D clipping plane normal and constant based on
 * the active model's bounding box, selected axis, flip state, and percentage.
 */
export function updateClippingPlanePosition() {
  const rootObj = APP_STATE.currentRoot;
  if (!rootObj) return;

  const box = new THREE.Box3();
  rootObj.traverse(c => {
    if (c.isMesh && !c.userData.excludedSkull) {
      box.expandByObject(c);
    }
  });
  if (box.isEmpty()) return;

  const min = box.min;
  const max = box.max;
  const margin = 0.05 * Math.max(max.x - min.x, max.y - min.y, max.z - min.z);
  const t = APP_STATE.sectionPercent / 100.0;
  const flip = APP_STATE.sectionFlip;

  const normal = new THREE.Vector3();
  let constant = 0;

  if (APP_STATE.sectionAxis === 'x') {
    normal.set(-1 * flip, 0, 0);
    const pos = (min.x - margin) + ((max.x - min.x) + 2 * margin) * t;
    constant = pos * flip;
  } else if (APP_STATE.sectionAxis === 'y') {
    normal.set(0, -1 * flip, 0);
    const pos = (min.y - margin) + ((max.y - min.y) + 2 * margin) * t;
    constant = pos * flip;
  } else {
    normal.set(0, 0, -1 * flip);
    const pos = (min.z - margin) + ((max.z - min.z) + 2 * margin) * t;
    constant = pos * flip;
  }

  clippingPlane.normal.copy(normal);
  clippingPlane.constant = constant;
}

/**
 * Toggles the Cross-Section slider panel open/closed
 */
export function toggleSectionPanel(onUpdate) {
  const explodePanel = document.getElementById('explode-panel');
  const explodeBtn = document.getElementById('btn-explode');
  if (explodePanel) explodePanel.classList.remove('open');
  if (explodeBtn) explodeBtn.classList.remove('active');

  const panel = document.getElementById('section-panel');
  const btn = document.getElementById('btn-section');
  if (!panel || !btn) return;

  const isOpen = panel.classList.toggle('open');
  btn.classList.toggle('active', isOpen);

  if (isOpen && APP_STATE.sectionPercent === 100) {
    APP_STATE.sectionPercent = 65;
    const slider = document.getElementById('section-slider');
    const title = document.getElementById('section-title');
    if (slider) slider.value = '65';
    if (title) title.textContent = '✂️ Cross-Section (65%)';
  }

  APP_STATE.isSectionActive = isOpen && (APP_STATE.sectionPercent < 99.5);
  updateClippingPlanePosition();
  applyMaterialsAndVisibility(onUpdate);
}

/**
 * Switches the active clipping axis ('x', 'y', or 'z')
 */
export function setSectionAxis(axis, onUpdate) {
  APP_STATE.sectionAxis = axis;
  ['x', 'y', 'z'].forEach(a => {
    const el = document.getElementById(`ax-${a}`);
    if (el) el.classList.toggle('active', a === axis);
  });

  if (APP_STATE.sectionPercent === 100) {
    APP_STATE.sectionPercent = 65;
    const slider = document.getElementById('section-slider');
    const title = document.getElementById('section-title');
    if (slider) slider.value = '65';
    if (title) title.textContent = '✂️ Cross-Section (65%)';
  }

  APP_STATE.isSectionActive = APP_STATE.sectionPercent < 99.5;
  updateClippingPlanePosition();
  applyMaterialsAndVisibility(onUpdate);
}

/**
 * Inverts the clipping plane direction (Flip)
 */
export function flipSectionPlane() {
  APP_STATE.sectionFlip *= -1;
  const flipBtn = document.getElementById('ax-flip');
  if (flipBtn) {
    flipBtn.classList.toggle('active', APP_STATE.sectionFlip < 0);
  }
  updateClippingPlanePosition();
}

/**
 * Updates the section depth percentage from the range slider (0 - 100)
 */
export function updateSectionSlider(val, onUpdate) {
  APP_STATE.sectionPercent = parseFloat(val) || 0;
  const title = document.getElementById('section-title');
  if (title) {
    title.textContent = `✂️ Cross-Section (${Math.round(APP_STATE.sectionPercent)}%)`;
  }

  APP_STATE.isSectionActive = APP_STATE.sectionPercent < 99.5;
  updateClippingPlanePosition();
  applyMaterialsAndVisibility(onUpdate);
}

/**
 * Resets the cross-section tool back to 100% (disabled)
 */
export function resetSectionTool() {
  APP_STATE.isSectionActive = false;
  APP_STATE.sectionPercent = 100;
  APP_STATE.sectionAxis = 'y';
  APP_STATE.sectionFlip = 1;

  const slider = document.getElementById('section-slider');
  const title = document.getElementById('section-title');
  const panel = document.getElementById('section-panel');
  const btn = document.getElementById('btn-section');
  const flipBtn = document.getElementById('ax-flip');

  if (slider) slider.value = '100';
  if (title) title.textContent = '✂️ Cross-Section (100%)';
  if (panel) panel.classList.remove('open');
  if (btn) btn.classList.remove('active');
  if (flipBtn) flipBtn.classList.remove('active');

  ['x', 'y', 'z'].forEach(a => {
    const el = document.getElementById(`ax-${a}`);
    if (el) el.classList.toggle('active', a === 'y');
  });

  updateClippingPlanePosition();
}
