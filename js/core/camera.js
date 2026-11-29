/* ==========================================================================
   Perspective Camera, OrbitControls & Portrait-Aware Auto-Framing
   ========================================================================== */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { RENDER_CONFIG, APP_STATE } from '../data/config.js';
import { renderer } from './scene.js';

export const camera = new THREE.PerspectiveCamera(
  RENDER_CONFIG.cameraFov,
  window.innerWidth / Math.max(window.innerHeight, 1),
  RENDER_CONFIG.cameraNear,
  RENDER_CONFIG.cameraFar
);
camera.position.set(0, 10, 50);

export const controls = new OrbitControls(camera, renderer.domElement);
controls.enableDamping = true;
controls.dampingFactor = RENDER_CONFIG.dampingFactor;
controls.rotateSpeed = 0.85;
controls.zoomSpeed = 1.1;
controls.panSpeed = 0.8;

/**
 * Automatically frames any 3D jaw or single-tooth object inside the viewport,
 * with extra margin on narrow portrait screens so right/left edges never clip.
 */
export function fitCameraToObject(obj, onAfterFit) {
  if (!obj) return;
  obj.updateMatrixWorld(true);

  const box = new THREE.Box3();
  obj.traverse(c => {
    if (c.isMesh && c.visible && !c.userData.excludedSkull) {
      box.expandByObject(c);
    }
  });

  // Fallback if visibility flags were not applied yet
  if (box.isEmpty()) {
    obj.traverse(c => {
      if (c.isMesh && !c.userData.excludedSkull) {
        box.expandByObject(c);
      }
    });
  }
  if (box.isEmpty()) {
    box.setFromObject(obj);
  }
  if (box.isEmpty()) return;

  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;

  const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
  const portraitBoost = aspect < 0.75 ? (0.82 / Math.max(aspect, 0.4)) : 1.0;
  APP_STATE.baseCameraDistance = maxDim * 1.55 * Math.min(portraitBoost, 1.45);

  controls.target.copy(center);
  camera.position.set(
    center.x,
    center.y + maxDim * 0.1,
    center.z + APP_STATE.baseCameraDistance
  );

  camera.near = Math.max(maxDim / 300, 0.005);
  camera.far = Math.max(maxDim * 300, 500);
  camera.updateProjectionMatrix();
  controls.update();

  if (typeof onAfterFit === 'function') {
    onAfterFit();
  }
}

/**
 * Gently backs the camera out as layers are separated (Explode mode)
 * so outer layers remain inside the screen bounds.
 */
export function updateCameraDistanceForExplode() {
  const t = (APP_STATE.explodeFactor || 0) / 100.0;
  const camDir = camera.position.clone().sub(controls.target);

  if (camDir.lengthSq() > 1e-6 && APP_STATE.baseCameraDistance > 0) {
    camDir.normalize().multiplyScalar(APP_STATE.baseCameraDistance * (1 + 0.35 * t));
    camera.position.copy(controls.target).add(camDir);
    controls.update();
  }
}

/**
 * Registers responsive viewport resizing
 */
export function initResizeHandler(onResizeCallback) {
  window.addEventListener('resize', () => {
    camera.aspect = window.innerWidth / Math.max(window.innerHeight, 1);
    camera.updateProjectionMatrix();
    renderer.setSize(window.innerWidth, window.innerHeight);

    if (typeof onResizeCallback === 'function') {
      onResizeCallback();
    }
  });
}
