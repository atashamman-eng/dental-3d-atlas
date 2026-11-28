/* ==========================================================================
   Core 3D Scene, WebGL Renderer & Clinical Studio Lighting Setup
   ========================================================================== */

import * as THREE from 'three';
import { RoomEnvironment } from 'three/addons/environments/RoomEnvironment.js';
import { RENDER_CONFIG, APP_STATE } from '../data/config.js';

const container = document.getElementById('canvas-container');

export const scene = new THREE.Scene();
scene.background = new THREE.Color(RENDER_CONFIG.bgColor);

export const renderer = new THREE.WebGLRenderer({
  antialias: true,
  powerPreference: 'high-performance'
});

renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, RENDER_CONFIG.maxPixelRatio));
renderer.localClippingEnabled = true;
renderer.toneMapping = THREE.ACESFilmicToneMapping;
renderer.toneMappingExposure = RENDER_CONFIG.toneMappingExposure;

if (container) {
  container.appendChild(renderer.domElement);
}

// Studio Environment Map for Wet Gingiva & Enamel Specular Reflections
try {
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  const envTexture = pmremGenerator.fromScene(new RoomEnvironment(), 0.04).texture;
  scene.environment = envTexture;
  pmremGenerator.dispose();
} catch (err) {
  console.warn('RoomEnvironment fallback to standard lighting:', err);
}

// Multi-Point Clinical Dental Lighting
const ambientLight = new THREE.AmbientLight(0xffffff, 0.72);
scene.add(ambientLight);

const keyLight = new THREE.DirectionalLight(0xfffcf5, 1.35);
keyLight.position.set(28, 45, 55);
scene.add(keyLight);

const fillLight = new THREE.DirectionalLight(0x99ccff, 0.68);
fillLight.position.set(-35, -30, -35);
scene.add(fillLight);

const mucosaRimLight = new THREE.DirectionalLight(0xffd6e0, 0.55);
mucosaRimLight.position.set(0, 35, -50);
scene.add(mucosaRimLight);

/**
 * Removes the currently active 3D model root from the scene
 */
export function clearCurrentModel() {
  if (APP_STATE.currentRoot) {
    scene.remove(APP_STATE.currentRoot);
    APP_STATE.currentRoot = null;
  }
}
