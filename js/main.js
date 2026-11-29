/* ==========================================================================
   Main Application Coordinator: Scene Bootstrapping, View Switching & Events
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from './data/config.js';
import { ANATOMICAL_TISSUES } from './data/tissues.js';
import { scene, renderer, clearCurrentModel } from './core/scene.js';
import { camera, controls, fitCameraToObject, initResizeHandler } from './core/camera.js';
import { setLoaderStatus, fetchManifest, loadSingleGLB } from './core/loader.js';
import { classifyJawMesh, classifySingleToothMeshes } from './anatomy/classifier.js';
import { applyJawRegionFilter, applyMaterialsAndVisibility } from './anatomy/visibility.js';
import {
  updateClippingPlanePosition,
  toggleSectionPanel,
  setSectionAxis,
  flipSectionPlane,
  updateSectionSlider,
  resetSectionTool
} from './tools/section.js';
import {
  prepareExplodeOrigins,
  applyExplodeTransform,
  updateExplodeSlider,
  toggleExplodePanel,
  resetExplodeTool
} from './tools/explode.js';
import {
  setFdiBadgeClickHandler,
  computeFdiAnchors,
  updateFdiLabelsProjection,
  toggleFdiLabels
} from './tools/fdi-labels.js';
import {
  showClinicalToothBanner,
  hideClinicalToothBanner,
  initRaycasterPicker
} from './tools/picker.js';
import {
  syncLegendUI,
  buildLegendList,
  setDissectLevel,
  showAllLayers,
  toggleGhostMode,
  closeAllDrawers,
  toggleLegendDrawer,
  toggleTeethDrawer,
  highlightActiveToothChip,
  buildTeethQuadrantGrids
} from './ui/panels.js';

// Initialize Telegram Mini-App viewport if running inside Telegram
if (window.Telegram && window.Telegram.WebApp) {
  window.Telegram.WebApp.ready();
  window.Telegram.WebApp.expand();
}

const viewTitleEl = document.getElementById('view-title');

/**
 * Updates the active visual state of the 4 bottom navigation buttons
 */
function updateBottomNavActiveState(activeId) {
  ['btn-full', 'btn-upper', 'btn-lower', 'btn-teeth'].forEach(id => {
    const btn = document.getElementById(id);
    if (btn) {
      btn.classList.toggle('active', id === activeId);
    }
  });
}

/**
 * Loads and caches the primary Jaw & Neurovascular 3D bundle (core.glb + neurovascular.glb)
 */
async function ensureJawBundleLoaded() {
  if (APP_STATE.cachedJawGroup) {
    return APP_STATE.cachedJawGroup;
  }

  setLoaderStatus('⏳ Loading 3D Jaws, Gingiva & Teeth (core.glb)...', true);
  await fetchManifest();

  const coreScene = await loadSingleGLB('core.glb');
  coreScene.updateMatrixWorld(true);

  const coreBox = new THREE.Box3().setFromObject(coreScene);
  const midY = coreBox.getCenter(new THREE.Vector3()).y;
  APP_STATE.occlusalPlaneY = midY;

  coreScene.traverse(c => {
    if (c.isMesh) {
      c.userData.tissueType = classifyJawMesh(c, 'core', midY);
    }
  });

  computeFdiAnchors(coreScene, midY);

  const jawGroup = new THREE.Group();
  jawGroup.name = 'DentalJawRootGroup';
  jawGroup.add(coreScene);

  // Load Alveolar Nerves, Arteries & Veins (neurovascular.glb)
  try {
    setLoaderStatus('⏳ Loading Alveolar Nerves & Vessels (neurovascular.glb)...', true);
    const neuroScene = await loadSingleGLB('neurovascular.glb');
    neuroScene.updateMatrixWorld(true);

    neuroScene.traverse(c => {
      if (c.isMesh) {
        c.userData.tissueType = classifyJawMesh(c, 'neurovascular', midY);
      }
    });

    jawGroup.add(neuroScene);
  } catch (neuroErr) {
    console.warn('Neurovascular bundle could not be loaded:', neuroErr);
  }

  APP_STATE.cachedJawGroup = jawGroup;
  return jawGroup;
}

/**
 * Switches between 'full' (Full Jaw), 'upper' (Maxilla), and 'lower' (Mandible)
 */
export async function switchJawView(mode = 'full') {
  try {
    closeAllDrawers();
    APP_STATE.currentViewMode = mode;
    APP_STATE.activeFdiTooth = null;
    APP_STATE.selectedJawFdi = null;
    hideClinicalToothBanner();
    highlightActiveToothChip(null);

    const navMap = { full: 'btn-full', upper: 'btn-upper', lower: 'btn-lower' };
    updateBottomNavActiveState(navMap[mode] || 'btn-full');

    const titleMap = {
      full: '💀 Full Jaw & Nerves',
      upper: '⬆️ Upper Jaw (Maxilla)',
      lower: '⬇️ Lower Jaw (Mandible)'
    };
    if (viewTitleEl) {
      viewTitleEl.textContent = titleMap[mode] || titleMap.full;
    }

    const jawGroup = await ensureJawBundleLoaded();

    clearCurrentModel();
    APP_STATE.currentRoot = jawGroup;
    scene.add(jawGroup);

    applyJawRegionFilter(jawGroup, mode);
    prepareExplodeOrigins(jawGroup);
    updateClippingPlanePosition();
    applyMaterialsAndVisibility(updateFdiLabelsProjection);
    applyExplodeTransform(updateFdiLabelsProjection);
    fitCameraToObject(jawGroup, updateFdiLabelsProjection);

    setLoaderStatus('', false);
  } catch (err) {
    console.error('Error loading jaw view:', err);
    setLoaderStatus(`❌ Error loading 3D Jaw Model: ${err.message || err}`, true);
  }
}

/**
 * Loads and displays the high-detail 3D internal anatomy of a single tooth (FDI 11–48)
 */
export async function inspectSingleTooth(fdi) {
  const code = Number(fdi);
  if (!code) return;

  try {
    closeAllDrawers();
    APP_STATE.currentViewMode = 'tooth';
    APP_STATE.activeFdiTooth = code;
    APP_STATE.selectedJawFdi = code;

    updateBottomNavActiveState('btn-teeth');
    highlightActiveToothChip(code);
    updateFdiLabelsProjection();

    if (viewTitleEl) {
      viewTitleEl.textContent = `🦷 Tooth ${code} (3D Internals)`;
    }

    let toothGroup = APP_STATE.cachedTeeth[code];
    if (!toothGroup) {
      setLoaderStatus(`⏳ Loading Tooth ${code} 3D Internals (Enamel, Dentin & Pulp)...`, true);
      await fetchManifest();
      const loadedTooth = await loadSingleGLB(`teeth/tooth-${code}.glb`);
      loadedTooth.updateMatrixWorld(true);
      classifySingleToothMeshes(loadedTooth, code);

      toothGroup = new THREE.Group();
      toothGroup.name = `Tooth_${code}_Group`;
      toothGroup.add(loadedTooth);
      APP_STATE.cachedTeeth[code] = toothGroup;
    }

    clearCurrentModel();
    APP_STATE.currentRoot = toothGroup;
    scene.add(toothGroup);

    // Ensure Enamel, Dentin & Pulp are visible when inspecting a single tooth
    ANATOMICAL_TISSUES.enamel.visible = true;
    ANATOMICAL_TISSUES.dentin.visible = true;
    ANATOMICAL_TISSUES.pulp.visible = true;
    syncLegendUI();

    toothGroup.traverse(c => {
      if (c.isMesh) c.userData.jawVisible = true;
    });

    prepareExplodeOrigins(toothGroup);
    updateClippingPlanePosition();
    applyMaterialsAndVisibility();
    applyExplodeTransform();
    fitCameraToObject(toothGroup);

    showClinicalToothBanner(code, true);
    setLoaderStatus('', false);
  } catch (err) {
    console.error(`Error loading tooth ${code}:`, err);
    setLoaderStatus(`❌ Could not load Tooth ${code}: ${err.message || err}`, true);
  }
}

/**
 * Loads and toggles Masticatory Jaw Muscles (context.glb) with skull bones filtered out
 */
async function toggleJawMuscles() {
  const btn = document.getElementById('btn-muscles');

  try {
    if (APP_STATE.currentViewMode === 'tooth') {
      await switchJawView('full');
    }

    const jawGroup = await ensureJawBundleLoaded();

    if (!APP_STATE.areMusclesLoaded) {
      setLoaderStatus('⏳ Loading Masticatory Jaw Muscles (context.glb)...', true);
      const contextScene = await loadSingleGLB('context.glb');
      contextScene.updateMatrixWorld(true);

      contextScene.traverse(c => {
        if (c.isMesh) {
          c.userData.tissueType = classifyJawMesh(c, 'context', APP_STATE.occlusalPlaneY);
        }
      });

      APP_STATE.cachedMuscleGroup = contextScene;
      APP_STATE.areMusclesLoaded = true;
      jawGroup.add(contextScene);

      ANATOMICAL_TISSUES.muscle.visible = true;
      if (btn) btn.classList.add('active');

      applyJawRegionFilter(jawGroup, APP_STATE.currentViewMode);
      prepareExplodeOrigins(jawGroup);
      setLoaderStatus('', false);
    } else {
      ANATOMICAL_TISSUES.muscle.visible = !ANATOMICAL_TISSUES.muscle.visible;
      if (btn) {
        btn.classList.toggle('active', ANATOMICAL_TISSUES.muscle.visible);
      }
    }

    syncLegendUI();
    applyMaterialsAndVisibility(updateFdiLabelsProjection);
    applyExplodeTransform(updateFdiLabelsProjection);
  } catch (err) {
    console.error('Error loading jaw muscles:', err);
    setLoaderStatus(`❌ Could not load Jaw Muscles: ${err.message || err}`, true);
    setTimeout(() => setLoaderStatus('', false), 2500);
  }
}

/**
 * Resets Sectioning, Layer Separation, X-Ray mode, and re-frames the active 3D model
 */
function resetCurrentView() {
  closeAllDrawers();
  resetSectionTool();
  resetExplodeTool(updateFdiLabelsProjection);

  APP_STATE.isGhostMode = false;
  showAllLayers();

  if (APP_STATE.currentViewMode !== 'tooth') {
    APP_STATE.selectedJawFdi = null;
    hideClinicalToothBanner();
  }

  if (APP_STATE.currentRoot) {
    applyMaterialsAndVisibility(updateFdiLabelsProjection);
    fitCameraToObject(APP_STATE.currentRoot, updateFdiLabelsProjection);
  }
}

/**
 * Binds all UI buttons, drawers, and sliders to their corresponding module actions
 */
function bindUIEvents() {
  // Top Bar Controls
  document.getElementById('legend-toggle')?.addEventListener('click', toggleLegendDrawer);
  document.getElementById('ghost-toggle')?.addEventListener('click', toggleGhostMode);
  document.getElementById('fdi-toggle')?.addEventListener('click', () => {
    toggleFdiLabels(() => switchJawView('full'));
  });

  // Secondary Tool Strip
  document.getElementById('btn-section')?.addEventListener('click', () => {
    toggleSectionPanel(updateFdiLabelsProjection);
  });
  document.getElementById('btn-explode')?.addEventListener('click', toggleExplodePanel);
  document.getElementById('btn-muscles')?.addEventListener('click', toggleJawMuscles);
  document.getElementById('btn-reset')?.addEventListener('click', resetCurrentView);

  // Cross-Section Axis & Slider Controls
  ['x', 'y', 'z'].forEach(axis => {
    document.getElementById(`ax-${axis}`)?.addEventListener('click', () => {
      setSectionAxis(axis, updateFdiLabelsProjection);
    });
  });
  document.getElementById('ax-flip')?.addEventListener('click', flipSectionPlane);
  document.getElementById('section-slider')?.addEventListener('input', (e) => {
    updateSectionSlider(e.target.value, updateFdiLabelsProjection);
  });

  // Layer Separation (Explode) Slider
  document.getElementById('explode-slider')?.addEventListener('input', (e) => {
    updateExplodeSlider(e.target.value, updateFdiLabelsProjection);
  });

  // Legend Drawer & Dissection Depth Presets
  document.getElementById('btn-show-all')?.addEventListener('click', showAllLayers);
  document.querySelectorAll('.dissect-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const level = Number(btn.getAttribute('data-dissect') || 0);
      setDissectLevel(level);
    });
  });

  // FDI Teeth Selector Drawer
  document.getElementById('btn-close-teeth')?.addEventListener('click', () => {
    toggleTeethDrawer(false);
  });

  // Primary Bottom Navigation
  document.getElementById('btn-full')?.addEventListener('click', () => switchJawView('full'));
  document.getElementById('btn-upper')?.addEventListener('click', () => switchJawView('upper'));
  document.getElementById('btn-lower')?.addEventListener('click', () => switchJawView('lower'));
  document.getElementById('btn-teeth')?.addEventListener('click', () => toggleTeethDrawer());
}

/**
 * Main WebGL Render Loop
 */
function animate() {
  requestAnimationFrame(animate);
  controls.update();
  updateFdiLabelsProjection();
  renderer.render(scene, camera);
}

/**
 * Bootstraps the 3D Dental Anatomy Application
 */
function initApp() {
  buildLegendList();
  buildTeethQuadrantGrids(inspectSingleTooth);
  setFdiBadgeClickHandler(inspectSingleTooth);
  initRaycasterPicker(inspectSingleTooth);
  initResizeHandler(updateFdiLabelsProjection);
  bindUIEvents();

  animate();
  switchJawView('full');
}

initApp();
