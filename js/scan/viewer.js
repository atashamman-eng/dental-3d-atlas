/* ==========================================================================
   Ultra-Lightweight On-Demand 3D CAD Viewport & 4-Tier Quality Controller
   ========================================================================== */

import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';

const container = document.getElementById('canvas-container');
const DEVICE_DPR = window.devicePixelRatio || 1;

export const QUALITY_PRESETS = {
  low: {
    id: 'low',
    idleRatio: Math.min(DEVICE_DPR, 0.68),
    interactRatio: Math.min(DEVICE_DPR, 0.52)
  },
  fast: {
    id: 'fast',
    idleRatio: Math.min(DEVICE_DPR, 0.92),
    interactRatio: Math.min(DEVICE_DPR, 0.72)
  },
  medium: {
    id: 'medium',
    idleRatio: Math.min(DEVICE_DPR, 1.32),
    interactRatio: Math.min(DEVICE_DPR, 0.95)
  },
  high: {
    id: 'high',
    idleRatio: Math.min(DEVICE_DPR, 2.15),
    interactRatio: Math.min(DEVICE_DPR, 1.35)
  }
};

let currentQuality = QUALITY_PRESETS.medium;

export const scene = new THREE.Scene();

export const renderer = new THREE.WebGLRenderer({
  antialias: true,
  alpha: true,
  powerPreference: 'high-performance',
  preserveDrawingBuffer: false
});

renderer.setSize(window.innerWidth, window.innerHeight);
renderer.setPixelRatio(currentQuality.idleRatio);
renderer.toneMapping = THREE.LinearToneMapping;
renderer.toneMappingExposure = 1.05;
container.appendChild(renderer.domElement);

// Multi-Touch Guard for Telegram WebView OrbitControls
const domEl = renderer.domElement;
domEl.style.touchAction = 'none';
const activePointers = new Set();

domEl.addEventListener('pointerdown', (e) => {
  if (activePointers.size >= 2 && !activePointers.has(e.pointerId)) {
    e.stopImmediatePropagation();
    return;
  }
  activePointers.add(e.pointerId);
  setInteractiveResolution(true);
}, true);

const handlePointerRelease = (e) => {
  activePointers.delete(e.pointerId);
  if (activePointers.size === 0) {
    setInteractiveResolution(false);
  }
};
window.addEventListener('pointerup', handlePointerRelease, true);
window.addEventListener('pointercancel', handlePointerRelease, true);

export const camera = new THREE.PerspectiveCamera(
  36,
  window.innerWidth / Math.max(window.innerHeight, 1),
  0.1,
  2000
);
camera.position.set(0, 22, 88);

// Exocad Headlamp Rig attached to camera
scene.add(new THREE.AmbientLight(0xffffff, 0.54));

const headlampKey = new THREE.DirectionalLight(0xfffdf8, 1.35);
headlampKey.position.set(18, 24, 32);
camera.add(headlampKey);

const headlampFill = new THREE.DirectionalLight(0xd6e4ff, 0.52);
headlampFill.position.set(-24, -14, 20);
camera.add(headlampFill);

scene.add(camera);

export const controls = new OrbitControls(camera, domEl);
controls.enableDamping = true;
controls.dampingFactor = 0.14;
controls.rotateSpeed = 0.90;
controls.zoomSpeed = 1.15;
controls.panSpeed = 0.85;

// On-Demand Rendering Loop
let renderRequested = false;
let hiResTimeout = null;
let isLowResMode = false;

function setInteractiveResolution(isInteracting) {
  if (hiResTimeout) {
    clearTimeout(hiResTimeout);
    hiResTimeout = null;
  }

  if (isInteracting) {
    if (!isLowResMode && currentQuality.idleRatio > currentQuality.interactRatio) {
      isLowResMode = true;
      renderer.setPixelRatio(currentQuality.interactRatio);
    }
  } else {
    hiResTimeout = setTimeout(() => {
      if (isLowResMode) {
        isLowResMode = false;
        renderer.setPixelRatio(currentQuality.idleRatio);
        requestRender();
      }
    }, 110);
  }
}

export function setQualityPreset(qualityId) {
  const preset = QUALITY_PRESETS[qualityId] || QUALITY_PRESETS.medium;
  currentQuality = preset;
  isLowResMode = false;
  renderer.setPixelRatio(currentQuality.idleRatio);
  requestRender();
}

function performRenderFrame() {
  renderRequested = false;
  controls.update();
  renderer.render(scene, camera);
}

export function requestRender() {
  if (!renderRequested) {
    renderRequested = true;
    requestAnimationFrame(performRenderFrame);
  }
}

controls.addEventListener('change', requestRender);

window.addEventListener('resize', () => {
  camera.aspect = window.innerWidth / Math.max(window.innerHeight, 1);
  camera.updateProjectionMatrix();
  renderer.setSize(window.innerWidth, window.innerHeight);
  requestRender();
});

export function fitCameraToMeshes(meshes) {
  const box = new THREE.Box3();
  meshes.forEach(m => {
    if (m && m.visible) {
      box.expandByObject(m);
    }
  });
  if (box.isEmpty()) return;

  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;

  const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
  const portraitBoost = aspect < 0.75 ? 1.26 : 1.0;
  const dist = maxDim * 1.58 * portraitBoost;

  controls.target.copy(center);
  camera.position.set(center.x, center.y + maxDim * 0.22, center.z + dist);
  camera.near = Math.max(maxDim / 400, 0.02);
  camera.far = Math.max(maxDim * 80, 1000);
  camera.updateProjectionMatrix();
  controls.update();
  requestRender();
}
