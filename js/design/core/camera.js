import * as THREE from 'three';
import { OrbitControls } from 'three/addons/controls/OrbitControls.js';
import { DESIGN_STATE } from './state.js';

const container = document.getElementById('canvas-container');
const DEVICE_DPR = window.devicePixelRatio || 1;

export const QUALITY_PRESETS = {
  low:    { id: 'low',    idleRatio: Math.min(DEVICE_DPR, 0.72), interactRatio: Math.min(DEVICE_DPR, 0.55) },
  fast:   { id: 'fast',   idleRatio: Math.min(DEVICE_DPR, 0.96), interactRatio: Math.min(DEVICE_DPR, 0.75) },
  medium: { id: 'medium', idleRatio: Math.min(DEVICE_DPR, 1.38), interactRatio: Math.min(DEVICE_DPR, 0.98) },
  high:   { id: 'high',   idleRatio: Math.min(DEVICE_DPR, 2.15), interactRatio: Math.min(DEVICE_DPR, 1.35) }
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
renderer.outputColorSpace = THREE.SRGBColorSpace;
renderer.toneMapping = THREE.LinearToneMapping;
renderer.toneMappingExposure = 1.06;
renderer.localClippingEnabled = true;

if (container) container.appendChild(renderer.domElement);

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
  if (activePointers.size === 0) setInteractiveResolution(false);
};
window.addEventListener('pointerup', handlePointerRelease, true);
window.addEventListener('pointercancel', handlePointerRelease, true);

export const camera = new THREE.PerspectiveCamera(38, window.innerWidth / Math.max(window.innerHeight, 1), 0.05, 2500);
camera.position.set(0, 22, 72);

scene.add(new THREE.AmbientLight(0xffffff, 0.56));
const headlampKey = new THREE.DirectionalLight(0xfffdf8, 1.32);
headlampKey.position.set(18, 24, 34);
camera.add(headlampKey);

const headlampFill = new THREE.DirectionalLight(0xd6e4ff, 0.54);
headlampFill.position.set(-24, -14, 22);
camera.add(headlampFill);
scene.add(camera);

export const scansRoot = new THREE.Group();
export const marginRoot = new THREE.Group();
export const axisAnalysisRoot = new THREE.Group();
export const restorationsRoot = new THREE.Group();
scene.add(scansRoot, marginRoot, axisAnalysisRoot, restorationsRoot);

export const controls = new OrbitControls(camera, domEl);
controls.enableDamping = true;
controls.dampingFactor = 0.14;
controls.rotateSpeed = 0.90;
controls.zoomSpeed = 1.15;
controls.panSpeed = 0.85;
controls.screenSpacePanning = true;
controls.touches = { ONE: THREE.TOUCH.ROTATE, TWO: THREE.TOUCH.DOLLY_PAN };

let renderRequested = false;
let hiResTimeout = null;
let isLowResMode = false;

function setInteractiveResolution(isInteracting) {
  if (hiResTimeout) { clearTimeout(hiResTimeout); hiResTimeout = null; }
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
  DESIGN_STATE.qualityId = preset.id;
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

export function resizeViewport() {
  const w = window.innerWidth;
  const h = Math.max(window.innerHeight, 1);
  camera.aspect = w / h;
  camera.updateProjectionMatrix();
  renderer.setSize(w, h);
  requestRender();
}
window.addEventListener('resize', resizeViewport);

export function fitCameraToMeshes(meshes) {
  const box = new THREE.Box3();
  meshes.forEach(m => { if (m && m.visible) box.expandByObject(m); });
  if (box.isEmpty()) return;

  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 1;
  const aspect = window.innerWidth / Math.max(window.innerHeight, 1);
  const dist = maxDim * 1.56 * (aspect < 0.75 ? 1.24 : 1.0);

  const prevDamp = controls.enableDamping;
  controls.enableDamping = false;
  controls.target.copy(center);
  camera.position.set(center.x, center.y + maxDim * 0.25, center.z + dist);
  camera.near = Math.max(maxDim / 450, 0.02);
  camera.far = Math.max(maxDim * 80, 1200);
  camera.updateProjectionMatrix();
  controls.minDistance = Math.max(0.2, maxDim * 0.08);
  controls.maxDistance = Math.max(300, maxDim * 12);
  controls.update();
  controls.enableDamping = prevDamp;

  const clipSlider = document.getElementById('clip-pos');
  if (clipSlider) {
    const r = Math.max(12, Math.ceil(maxDim * 0.75));
    clipSlider.min = String(-r);
    clipSlider.max = String(r);
  }
  requestRender();
}

export function fitCameraToActiveScene() {
  const targets = [];
  if (DESIGN_STATE.prepMesh && DESIGN_STATE.prepMesh.visible) targets.push(DESIGN_STATE.prepMesh);
  if (DESIGN_STATE.antagMesh && DESIGN_STATE.antagMesh.visible) targets.push(DESIGN_STATE.antagMesh);
  if (targets.length === 0 && restorationsRoot.children.length > 0) targets.push(restorationsRoot);

  if (targets.length > 0) {
    fitCameraToMeshes(targets);
  } else {
    controls.target.set(0, 0, 0);
    camera.position.set(0, 22, 62);
    controls.update();
    requestRender();
  }
}
