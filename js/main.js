/* ==========================================================================
   Main Application Coordinator: Scene Bootstrapping, View Switching & Events
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from './data/config.js';
import { ANATOMICAL_TISSUES } from './data/tissues.js';
import { ALL_FDI_LIST } from './data/teeth-db.js';
import { scene, renderer, clearCurrentModel, setRendererQuality } from './core/scene.js';
import { camera, controls, fitCameraToObject, initResizeHandler } from './core/camera.js';
import { setLoaderStatus, fetchManifest, loadSingleGLB } from './core/loader.js';
import {
  classifyJawMesh,
  classifySingleToothMeshes,
  buildProceduralDentalNerves
} from './anatomy/classifier.js';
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

if (window.Telegram && window.Telegram.WebApp) {
  window.Telegram.WebApp.ready();
  window.Telegram.WebApp.expand();
}

const viewTitleEl = document.getElementById('view-title');
let isStreamingJawPulps = false;
const injectedJawPulpFdis = new Set();

function updateBottomNavActiveState(activeId) {
  ['btn-full', 'btn-upper', 'btn-lower', 'btn-teeth'].forEach(id => {
    const btn = document.getElementById(id);
    if (btn) {
      btn.classList.toggle('active', id === activeId);
    }
  });
}

/**
 * Injects the exact 3D Pulp Chamber, Root Canals, and Bridges from a single-tooth GLB
 * into the Full Jaw model while keeping the full-length apical root canal connections
 * so no root canal in the jaw ever looks cut off or incomplete.
 */
function injectSingleToothPulpIntoJaw(singleToothRoot, fdi, jawGroup) {
  if (!singleToothRoot || !jawGroup) return;
  const code = Number(fdi);
  if (injectedJawPulpFdis.has(code)) return;

  const nerveGroup = jawGroup.getObjectByName('ProceduralDentalNervesGroup');
  if (!nerveGroup) return;

  singleToothRoot.updateMatrixWorld(true);

  const exactMeshes = [];
  singleToothRoot.traverse(c => {
    if (c.isMesh && c.userData.tissueType === 'pulp' && !c.userData.excludedSleeve) {
      const clonedGeo = c.geometry.clone();
      clonedGeo.applyMatrix4(c.matrixWorld);
      clonedGeo.computeBoundingBox();
      clonedGeo.computeBoundingSphere();

      const clonedMesh = new THREE.Mesh(clonedGeo);
      clonedMesh.name = `exact-jaw-pulp-${code}-${exactMeshes.length}`;
      clonedMesh.userData.tissueType = 'pulp';
      clonedMesh.userData.fdi = code;
      clonedMesh.userData.isUpperArch = (code < 30);
      clonedMesh.frustumCulled = false;
      exactMeshes.push(clonedMesh);
    }
  });

  if (exactMeshes.length === 0) return;

  const slot = nerveGroup.getObjectByName(`JawToothPulpSlot_${code}`);
  if (slot) {
    // Remove only the procedural boxy chamber placeholder; keep the procedural full-length
    // tapered root canal core inside the slot so the root canal reaches 100% to the yellow nerve apex!
    const oldChambers = slot.children.filter(ch => ch.name && ch.name.startsWith('dental-pulp-chamber-'));
    oldChambers.forEach(ch => slot.remove(ch));
    exactMeshes.forEach(m => slot.add(m));
  } else {
    exactMeshes.forEach(m => nerveGroup.add(m));
  }

  injectedJawPulpFdis.add(code);
}

async function ensureSingleToothLoaded(code) {
  let toothGroup = APP_STATE.cachedTeeth[code];
  if (!toothGroup) {
    await fetchManifest();
    const loadedTooth = await loadSingleGLB(`teeth/tooth-${code}.glb`);
    loadedTooth.updateMatrixWorld(true);
    classifySingleToothMeshes(loadedTooth, code);

    toothGroup = new THREE.Group();
    toothGroup.name = `Tooth_${code}_Group`;
    toothGroup.add(loadedTooth);
    APP_STATE.cachedTeeth[code] = toothGroup;
  }

  if (APP_STATE.cachedJawGroup) {
    injectSingleToothPulpIntoJaw(toothGroup, code, APP_STATE.cachedJawGroup);
  }

  return toothGroup;
}

async function streamExactToothPulpsIntoJaw(jawGroup) {
  if (isStreamingJawPulps || !jawGroup) return;
  isStreamingJawPulps = true;

  const batchSize = 4;
  for (let i = 0; i < ALL_FDI_LIST.length; i += batchSize) {
    const batch = ALL_FDI_LIST.slice(i, i + batchSize);
    await Promise.all(
      batch.map(async (fdi) => {
        try {
          await ensureSingleToothLoaded(fdi);
        } catch (e) {
          // Keep procedural fallback if single GLB fails
        }
      })
    );

    if (APP_STATE.currentRoot === jawGroup) {
      applyJawRegionFilter(jawGroup, APP_STATE.currentViewMode);
      prepareExplodeOrigins(jawGroup);
      applyMaterialsAndVisibility();
      if (APP_STATE.explodeFactor > 0) {
        applyExplodeTransform();
      }
    }

    await new Promise(r => setTimeout(r, 40));
  }
}

async function ensureJawBundleLoaded() {
  if (APP_STATE.cachedJawGroup) {
    return APP_STATE.cachedJawGroup;
  }

  setLoaderStatus('⏳ Loading 3D Jaws, Gingiva & Teeth (core.glb)...', true);
  const manifestData = await fetchManifest();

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

  try {
    const proceduralNerves = buildProceduralDentalNerves(manifestData);
    jawGroup.add(proceduralNerves);
  } catch (nerveErr) {
    console.warn('Procedural dental nerves could not be generated:', nerveErr);
  }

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
  streamExactToothPulpsIntoJaw(jawGroup);

  return jawGroup;
}

export async function switchJawView(mode = 'full') {
  try {
    closeAllDrawers();
    setRendererQuality(false);
    APP_STATE.currentViewMode = mode;
    APP_STATE.activeFdiTooth = null;
    APP_STATE.selectedJawFdi = null;
    hideClinicalToothBanner();
    highlightActiveToothChip(null);

    const navMap = { full: 'btn-full', upper: 'btn-upper', lower: 'btn-lower' };
    updateBottomNavActiveState(navMap[mode] || 'btn-full');

    const titleMap = {
      full: '💀 Full Jaw, Gums & Teeth',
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

export async function inspectSingleTooth(fdi) {
  const code = Number(fdi);
  if (!code) return;

  try {
    closeAllDrawers();
    setRendererQuality(true);
    APP_STATE.currentViewMode = 'tooth';
    APP_STATE.activeFdiTooth = code;
    APP_STATE.selectedJawFdi = code;

    updateBottomNavActiveState('btn-teeth');
    highlightActiveToothChip(code);
    updateFdiLabelsProjection();

    if (viewTitleEl) {
      viewTitleEl.textContent = `🦷 Tooth ${code} (3-Layer Internals)`;
    }

    if (!APP_STATE.cachedTeeth[code]) {
      setLoaderStatus(`⏳ Loading Tooth ${code} 3D Internals (Enamel, Dentin & Pulp)...`, true);
    }
    const toothGroup = await ensureSingleToothLoaded(code);

    clearCurrentModel();
    APP_STATE.currentRoot = toothGroup;
    scene.add(toothGroup);

    ANATOMICAL_TISSUES.enamel.visible = true;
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

async function toggleFullSkullContext() {
  const btn = document.getElementById('btn-muscles');

  try {
    if (APP_STATE.currentViewMode === 'tooth') {
      await switchJawView('full');
    }

    const jawGroup = await ensureJawBundleLoaded();

    if (!APP_STATE.areMusclesLoaded) {
      setLoaderStatus('⏳ Loading Full Skull & Cranial Context (context.glb)...', true);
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

      ANATOMICAL_TISSUES.skull.visible = true;
      if (btn) btn.classList.add('active');

      applyJawRegionFilter(jawGroup, APP_STATE.currentViewMode);
      prepareExplodeOrigins(jawGroup);
      setLoaderStatus('', false);
    } else {
      ANATOMICAL_TISSUES.skull.visible = !ANATOMICAL_TISSUES.skull.visible;
      if (btn) {
        btn.classList.toggle('active', ANATOMICAL_TISSUES.skull.visible);
      }
    }

    syncLegendUI();
    applyMaterialsAndVisibility(updateFdiLabelsProjection);
    applyExplodeTransform(updateFdiLabelsProjection);
  } catch (err) {
    console.error('Error loading full skull:', err);
    setLoaderStatus(`❌ Could not load Skull: ${err.message || err}`, true);
    setTimeout(() => setLoaderStatus('', false), 2500);
  }
}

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

function bindUIEvents() {
  document.getElementById('legend-toggle')?.addEventListener('click', toggleLegendDrawer);
  document.getElementById('ghost-toggle')?.addEventListener('click', toggleGhostMode);
  document.getElementById('fdi-toggle')?.addEventListener('click', () => {
    toggleFdiLabels(() => switchJawView('full'));
  });

  document.getElementById('btn-section')?.addEventListener('click', () => {
    toggleSectionPanel(updateFdiLabelsProjection);
  });
  document.getElementById('btn-explode')?.addEventListener('click', toggleExplodePanel);
  document.getElementById('btn-muscles')?.addEventListener('click', toggleFullSkullContext);
  document.getElementById('btn-reset')?.addEventListener('click', resetCurrentView);

  ['x', 'y', 'z'].forEach(axis => {
    document.getElementById(`ax-${axis}`)?.addEventListener('click', () => {
      setSectionAxis(axis, updateFdiLabelsProjection);
    });
  });
  document.getElementById('ax-flip')?.addEventListener('click', flipSectionPlane);
  document.getElementById('section-slider')?.addEventListener('input', (e) => {
    updateSectionSlider(e.target.value, updateFdiLabelsProjection);
  });

  document.getElementById('explode-slider')?.addEventListener('input', (e) => {
    updateExplodeSlider(e.target.value, updateFdiLabelsProjection);
  });

  document.getElementById('btn-show-all')?.addEventListener('click', showAllLayers);
  document.querySelectorAll('.dissect-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const level = Number(btn.getAttribute('data-dissect') || 0);
      setDissectLevel(level);
    });
  });

  document.getElementById('btn-close-teeth')?.addEventListener('click', () => {
    toggleTeethDrawer(false);
  });

  document.getElementById('btn-full')?.addEventListener('click', () => switchJawView('full'));
  document.getElementById('btn-upper')?.addEventListener('click', () => switchJawView('upper'));
  document.getElementById('btn-lower')?.addEventListener('click', () => switchJawView('lower'));
  document.getElementById('btn-teeth')?.addEventListener('click', () => toggleTeethDrawer());
}

function animate() {
  requestAnimationFrame(animate);
  controls.update();
  updateFdiLabelsProjection();
  renderer.render(scene, camera);
}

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
