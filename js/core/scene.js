/* ==========================================================================
   Three.js Scene, Adaptive Quality WebGLRenderer & Studio Lighting Setup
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
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 1.15));
renderer.localClippingEnabled = true;
renderer.shadowMap.enabled = false;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = 1.08;
renderer.outputColorSpace = THREE.SRGBColorSpace;

if (canvasContainer) {
  canvasContainer.appendChild(renderer.domElement);
}

/**
 * Dynamically switches renderer pixel ratio:
 * - High quality (up to 2.5x Retina) for Single Tooth inspection
 * - Optimized quality (1.15x) for 900k-triangle Full/Upper/Lower Jaw views
 */
export function setRendererQuality(isHighQuality) {
  const nativeRatio = window.devicePixelRatio || 1;
  const targetRatio = isHighQuality
    ? Math.min(nativeRatio, 2.5)
    : Math.min(nativeRatio, 1.15);

  if (renderer.getPixelRatio() !== targetRatio) {
    renderer.setPixelRatio(targetRatio);
    renderer.setSize(window.innerWidth, window.innerHeight);
  }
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

export function clearCurrentModel() {
  if (APP_STATE.currentRoot) {
    scene.remove(APP_STATE.currentRoot);
    APP_STATE.currentRoot = null;
  }
}
