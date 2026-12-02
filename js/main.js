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
 * Computes the exact target world bounding box for a given tooth FDI inside the Full Jaw
 * using manifest.json bounds (pulp-chamber-XX or enamel-XX / dentin-XX) so a single-tooth
 * pulp centered at (0,0,0) is translated accurately into its real socket in the jaw.
 */
function getJawTargetChamberTransform(code, singleChamberBox, singleFullPulpBox) {
  const manifestData = APP_STATE.manifestData;
  const isUpper = code < 30;
  let targetCenter = null;
  let scaleRatio = 1.0;

  if (manifestData) {
    const chamberBounds = manifestData.meshes?.[`pulp-chamber-${code}`]?.bounds;
    if (chamberBounds && !singleChamberBox.isEmpty()) {
      const minB = new THREE.Vector3(...chamberBounds[0]);
      const maxB = new THREE.Vector3(...chamberBounds[1]);
      targetCenter = minB.clone().add(maxB).multiplyScalar(0.5);

      const targetSize = maxB.clone().sub(minB);
      const sourceSize = singleChamberBox.getSize(new THREE.Vector3());
      if (sourceSize.y > 1e-4 && targetSize.y > 1e-4) {
        scaleRatio = THREE.MathUtils.clamp(targetSize.y / sourceSize.y, 0.65, 1.35);
      }
      return {
        sourceRefCenter: singleChamberBox.getCenter(new THREE.Vector3()),
        targetCenter,
        scaleRatio
      };
    }

    const tData = manifestData.teeth?.[String(code)];
    const lm = tData?.landmarks;
    const cervical = lm?.['cervical-line'] || tData?.frame?.origin;
    if (cervical) {
      const cervicalVec = new THREE.Vector3(...cervical);
      const axisVec = new THREE.Vector3(...(tData?.frame?.axis || [0, isUpper ? -1 : 1, 0])).normalize();
      targetCenter = cervicalVec.clone().addScaledVector(axisVec, 0.20);
      const refBox = !singleChamberBox.isEmpty() ? singleChamberBox : singleFullPulpBox;
      return {
        sourceRefCenter: refBox.getCenter(new THREE.Vector3()),
        targetCenter,
        scaleRatio: 1.0
      };
    }
  }

  return null;
}

/**
 * Clones the exact 3D Pulp Chamber, Root Canals, and Bridges from a single-tooth GLB,
 * transforms them from local (0,0,0) coordinates to the tooth's true 3D socket in the jaw,
 * and replaces the procedural placeholder slot for that tooth.
 */
function injectSingleToothPulpIntoJaw(singleToothRoot, fdi, jawGroup) {
  if (!singleToothRoot || !jawGroup) return;
  const code = Number(fdi);
  if (injectedJawPulpFdis.has(code)) return;

  const nerveGroup = jawGroup.getObjectByName('ProceduralDentalNervesGroup');
  if (!nerveGroup) return;

  singleToothRoot.updateMatrixWorld(true);

  const singleChamberBox = new THREE.Box3();
  const singleFullPulpBox = new THREE.Box3();
  const sourcePulpMeshes = [];

  singleToothRoot.traverse(c => {
    if (c.isMesh && c.userData.tissueType === 'pulp' && !c.userData.excludedSleeve) {
      sourcePulpMeshes.push(c);
      singleFullPulpBox.expandByObject(c);
      const mName = (c.name || '').toLowerCase();
      if (/chamber/.test(mName) && !/bridge/.test(mName)) {
        singleChamberBox.expandByObject(c);
      }
    }
  });

  if (sourcePulpMeshes.length === 0 || singleFullPulpBox.isEmpty()) return;

  const alignInfo = getJawTargetChamberTransform(code, singleChamberBox, singleFullPulpBox);
  if (!alignInfo || !alignInfo.targetCenter) return;

  const { sourceRefCenter, targetCenter, scaleRatio } = alignInfo;

  // Guard: only inject if targetCenter is a valid non-origin dental arch coordinate
  const needTranslation = sourceRefCenter.distanceTo(targetCenter) > 0.05;

  const exactMeshes = [];
  sourcePulpMeshes.forEach((c, idx) => {
    const clonedGeo = c.geometry.clone();
    clonedGeo.applyMatrix4(c.matrixWorld);

    if (needTranslation) {
      clonedGeo.translate(-sourceRefCenter.x, -sourceRefCenter.y, -sourceRefCenter.z);
      if (Math.abs(scaleRatio - 1.0) > 0.02) {
        clonedGeo.scale(scaleRatio, scaleRatio, scaleRatio);
      }
      clonedGeo.translate(targetCenter.x, targetCenter.y, targetCenter.z);
    }

    clonedGeo.computeBoundingBox();
    clonedGeo.computeBoundingSphere();

    const clonedMesh = new THREE.Mesh(clonedGeo);
    clonedMesh.name = `exact-jaw-pulp-${code}-${idx}`;
    clonedMesh.userData.tissueType = 'pulp';
    clonedMesh.userData.fdi = code;
    clonedMesh.userData.isUpperArch = (code < 30);
    clonedMesh.frustumCulled = false;
    exactMeshes.push(clonedMesh);
  });

  // Replace the procedural placeholder inside JawToothPulpSlot_${code}
  const slot = nerveGroup.getObjectByName(`JawToothPulpSlot_${code}`);
  if (slot) {
    while (slot.children.length > 0) {
      slot.remove(slot.children[0]);
    }
    exactMeshes.forEach(m => slot.add(m));
  } else {
    const toRemove = [];
    nerveGroup.traverse(c => {
      if (c.isMesh && c.userData.fdi === code && c.userData.tissueType === 'pulp') {
        toRemove.push(c);
      }
    });
    toRemove.forEach(c => {
      if (c.parent) c.parent.remove(c);
    });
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

/**
 * Streams all 32 single-tooth pulp chambers and root canals into the Full Jaw model
 */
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
          // Procedural fallback remains if a single tooth GLB fails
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

    await new Promise(r => setTimeout(r, 35));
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
