/* ==========================================================================
   Three.js Scene, High-FPS Mobile WebGLRenderer & Studio Lighting Setup
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';

export const canvasContainer = document.getElementById('canvas-container');

export const scene = new THREE.Scene();
scene.background = new THREE.Color(0x0b0f17);

export const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance',
  alpha: false,
  stencil: false
});

renderer.setSize(window.innerWidth, window.innerHeight);
// Cap pixel ratio at 1.2 to prevent mobile GPU fragment overdraw lag on 900k-triangle X-Ray views
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.2));
renderer.localClippingEnabled = true;
renderer.shadowMap.enabled = false;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.outputColorSpace = THREE.SRGBColorSpace;

if (canvasContainer) {
  canvasContainer.appendChild(renderer.domElement);
}

// Clinical 3-Point Lighting Rig
const ambientLight = new THREE.AmbientLight(0xffffff, 0.85);
scene.add(ambientLight);

const hemiLight = new THREE.HemisphereLight(0xffffff, 0x223046, 0.75);
hemiLight.position.set(0, 25, 0);
scene.add(hemiLight);

export const keyLight = new THREE.DirectionalLight(0xfffcf5, 1.35);
keyLight.position.set(10, 18, 16);
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0xdbe9ff, 0.75);
fillLight.position.set(-14, 6, 12);
scene.add(fillLight);

const rimLight = new THREE.DirectionalLight(0xffffff, 0.55);
rimLight.position.set(0, -12, -15);
scene.add(rimLight);

/**
 * Removes current active 3D root group from the scene before view switch
 */
export function clearCurrentModel() {
  if (APP_STATE.currentRoot) {
    scene.remove(APP_STATE.currentRoot);
    APP_STATE.currentRoot = null;
  }
}
