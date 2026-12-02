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
 * Physically removes any stray red/pulp/box artifact sitting in the empty oral cavity
 * center (origin 0,0,0) or any oversized bounding-box mesh in the jaw view.
 */
function purgeCenterRedCubeArtifacts(jawGroup) {
  if (!jawGroup) return;
  jawGroup.updateMatrixWorld(true);

  const toRemove = [];
  jawGroup.traverse(c => {
    if (!c.isMesh) return;
    const tType = c.userData.tissueType;

    // Check any internal/red mesh or untagged box mesh
    if (tType === 'pulp' || tType === 'vessel_upper' || tType === 'vessel_lower' || /pulp|chamber|canal|box|cube/i.test(c.name || '')) {
      const box = new THREE.Box3().setFromObject(c);
      if (box.isEmpty()) return;

      const center = box.getCenter(new THREE.Vector3());
      const size = box.getSize(new THREE.Vector3());

      // 1. No real tooth pulp sits inside the empty central oral cavity (|x| < 0.75 and |z| < 0.55)
      // (Anterior incisors sit forward at z > 0.95; molars sit laterally at |x| > 1.15)
      const isInEmptyMouthCenter = (Math.abs(center.x) < 0.78 && center.z < 0.65 && center.z > -0.95);

      // 2. No single tooth pulp chamber or canal is wider than 0.65 units in X or Z
      const isOversizedCube = (tType === 'pulp' && (size.x > 0.65 || size.z > 0.65));

      if (isInEmptyMouthCenter || isOversizedCube) {
        c.visible = false;
        c.userData.excludedSleeve = true;
        toRemove.push(c);
      }
    }
  });

  toRemove.forEach(m => {
    if (m.parent) m.parent.remove(m);
  });
}

/**
 * Computes the exact target world position for a tooth FDI inside the Full Jaw.
 */
function getJawTargetChamberTransform(code, singleChamberBox, singleFullPulpBox) {
  const manifestData = APP_STATE.manifestData;
  const isUpper = code < 30;

  if (manifestData) {
    const chamberBounds = manifestData.meshes?.[`pulp-chamber-${code}`]?.bounds;
    if (chamberBounds && !singleChamberBox.isEmpty()) {
      const minB = new THREE.Vector3(...chamberBounds[0]);
      const maxB = new THREE.Vector3(...chamberBounds[1]);
      const targetCenter = minB.clone().add(maxB).multiplyScalar(0.5);

      const targetSize = maxB.clone().sub(minB);
      const sourceSize = singleChamberBox.getSize(new THREE.Vector3());
      let scaleRatio = 1.0;
      if (sourceSize.y > 1e-4 && targetSize.y > 1e-4) {
        scaleRatio = THREE.MathUtils.clamp(targetSize.y / sourceSize.y, 0.65, 1.25);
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
      const targetCenter = cervicalVec.clone().addScaledVector(axisVec, 0.20);
      const refBox = !singleChamberBox.isEmpty() ? singleChamberBox : singleFullPulpBox;
      return {
        sourceRefCenter: refBox.getCenter(new THREE.Vector3()),
        targetCenter,
        scaleRatio: 1.0
      };
    }
  }

  // Fallback to computed 3D FDI tooth anchor if manifest entry was missing
  const anchor = APP_STATE.fdiToothAnchors?.[code];
  if (anchor) {
    const refBox = !singleChamberBox.isEmpty() ? singleChamberBox : singleFullPulpBox;
    return {
      sourceRefCenter: refBox.getCenter(new THREE.Vector3()),
      targetCenter: anchor.clone(),
      scaleRatio: 1.0
    };
  }

  return null;
}

/**
 * Clones the exact 3D Pulp Chamber, Root Canals, and Bridges from a single-tooth GLB,
 * translates them to the tooth's true dental-arch socket, and discards any mesh that
 * would land in the center of the mouth (0,0,0).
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
      const b = new THREE.Box3().setFromObject(c);
      const s = b.getSize(new THREE.Vector3());
      // Skip any corrupted oversized bounding-box mesh inside the tooth GLB
      if (s.x > 0.65 || s.z > 0.65) return;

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

  // Strict guard: never place any tooth pulp inside the empty central oral cavity (0,0,0)
  if (Math.abs(targetCenter.x) < 0.75 && targetCenter.z < 0.65) {
    return;
  }

  // Check if the single-tooth GLB is already in world jaw coordinates or centered at local (0,0,0)
  const isCenteredAtOrigin = sourceRefCenter.distanceTo(targetCenter) > 0.25;

  const exactMeshes = [];
  sourcePulpMeshes.forEach((c, idx) => {
    const clonedGeo = c.geometry.clone();
    clonedGeo.applyMatrix4(c.matrixWorld);

    if (isCenteredAtOrigin) {
      clonedGeo.translate(-sourceRefCenter.x, -sourceRefCenter.y, -sourceRefCenter.z);
      if (Math.abs(scaleRatio - 1.0) > 0.02) {
        clonedGeo.scale(scaleRatio, scaleRatio, scaleRatio);
      }
      clonedGeo.translate(targetCenter.x, targetCenter.y, targetCenter.z);
    }

    clonedGeo.computeBoundingBox();
    clonedGeo.computeBoundingSphere();

    // Final safety check on transformed geometry position
    const finalCenter = clonedGeo.boundingBox.getCenter(new THREE.Vector3());
    if (Math.abs(finalCenter.x) < 0.75 && finalCenter.z < 0.65) {
      return;
    }

    const clonedMesh = new THREE.Mesh(clonedGeo);
    clonedMesh.name = `exact-jaw-pulp-${code}-${idx}`;
    clonedMesh.userData.tissueType = 'pulp';
    clonedMesh.userData.fdi = code;
    clonedMesh.userData.isUpperArch = (code < 30);
    clonedMesh.frustumCulled = false;
    exactMeshes.push(clonedMesh);
  });

  if (exactMeshes.length === 0) return;

  const slot = nerveGroup.getObjectByName(`JawToothPulpSlot_${code}`);
  if (slot) {
    while (slot.children.length > 0) {
      slot.remove(slot.children[0]);
    }
    exactMeshes.forEach(m => slot.add(m));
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
 * Loads all 32 single-tooth pulp chambers and root canals into the Full Jaw model
 * while showing a clear progress loading indicator, then purges any center artifact.
 */
async function loadAllExactToothPulpsWithIndicator(jawGroup) {
  if (isStreamingJawPulps || !jawGroup) return;
  isStreamingJawPulps = true;

  let loadedCount = 0;
  const totalTeeth = ALL_FDI_LIST.length;
  const batchSize = 8;

  for (let i = 0; i < totalTeeth; i += batchSize) {
    const batch = ALL_FDI_LIST.slice(i, i + batchSize);
    setLoaderStatus(`⏳ Loading 3D Dental Pulps & Root Canals (${loadedCount} / ${totalTeeth})...`, true);

    await Promise.all(
      batch.map(async (fdi) => {
        try {
          await ensureSingleToothLoaded(fdi);
        } catch (e) {
          // Fallback remains in place if a file fails
        } finally {
          loadedCount++;
        }
      })
    );
  }

  purgeCenterRedCubeArtifacts(jawGroup);
}

async function ensureJawBundleLoaded() {
  if (APP_STATE.cachedJawGroup) {
    purgeCenterRedCubeArtifacts(APP_STATE.cachedJawGroup);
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

  // Load all 32 exact tooth pulps with a loading indicator & remove any center red cube
  await loadAllExactToothPulpsWithIndicator(jawGroup);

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
    purgeCenterRedCubeArtifacts(jawGroup);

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
