/* ==========================================================================
   Design CAD Main Entry Point — 3-Screen Flow & Modular Engine Coordinator
   ========================================================================== */

import * as THREE from 'three';
import {
  DESIGN_STATE,
  showHintBanner,
  showToast
} from './core/state.js';
import { buildCrownShaderMaterial } from './core/materials.js';
import { syncAllCadSliders } from './core/params.js';
import {
  restorationsRoot,
  requestRender,
  resizeViewport,
  setQualityPreset,
  fitCameraToActiveScene
} from './core/camera.js';
import { loadToothManifest } from './core/library.js';
import {
  getPrepMesh,
  updateScanMaterials
} from './core/loader.js';
import {
  initOrderPage,
  openBottomSheet,
  populateLibraryDropdown,
  updateOrderCardsUI
} from './pages/order_page.js';
import {
  initScansPage,
  renderScanPageSummary
} from './pages/scans_page.js';
import {
  MARGIN_STATE,
  initMarginModule,
  syncUnitChipsAndLabels,
  syncAimUI,
  clearAllMargins,
  saveCurrentMarginEntry
} from './modules/margin.js';
import {
  buildCrownUnitGeometry,
  bindCrownTabControls
} from './modules/crown.js';
import {
  resolveBridgeAbutmentUnits,
  buildBridgeAssembly,
  bindBridgeTabControls
} from './modules/bridge.js';
import {
  buildInlayUnitGeometry,
  bindInlayTabControls
} from './modules/inlay.js';
import {
  buildImplantUnitGeometry,
  bindImplantTabControls
} from './modules/implant.js';
import {
  initSculptModule,
  setMassBrushActive,
  getSculptAimStatus,
  applyManualMassAtCenterAim,
  buildMillingSprueGeometry
} from './modules/sculpt.js';
import {
  extractAntagonistSamplePoints,
  updateQcStatusBar,
  applyClippingPlane,
  bindOcclusionAndSlicerControls
} from './modules/occlusion.js';
import { bindExportControls } from './modules/exporter.js';
import { runMeshQCGates } from '../scan/kernel.js';

// =========================================================================
// Telegram WebApp Bootstrap (Lock vertical swipe so 3D touch never conflicts)
// =========================================================================
const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
  if (typeof tg.disableVerticalSwipes === 'function') tg.disableVerticalSwipes();
  if (tg.setHeaderColor) tg.setHeaderColor('#08090f');
  if (tg.setBackgroundColor) tg.setBackgroundColor('#08090f');
}

// =========================================================================
// Screen Navigation (Page 1: Order <-> Page 2: Scans <-> Page 3: 3D CAD)
// =========================================================================
function goToScreen(target) {
  const caseInput = document.getElementById('db-case-name');
  if (caseInput) DESIGN_STATE.caseName = caseInput.value.trim() || 'DentalCAD_Case';

  DESIGN_STATE.currentScreen = target;
  document.querySelectorAll('.screen').forEach(s => s.classList.remove('active'));
  document.getElementById(`screen-${target}`)?.classList.add('active');

  const fnav = document.getElementById('floating-nav');
  fnav?.classList.toggle('hidden', target === 'cad');
  document.querySelectorAll('.fnav-btn[data-go]').forEach(b => {
    b.classList.toggle('active', b.dataset.go === target);
  });

  if (target === 'scans') {
    renderScanPageSummary();
  } else if (target === 'cad') {
    syncUnitChipsAndLabels();
    syncSpecialSubpaneUI();
    syncAimUI();
    resizeViewport();
    if (getPrepMesh()) fitCameraToActiveScene();
  } else {
    updateOrderCardsUI();
    syncAimUI();
  }
}

// =========================================================================
// Dock Tabs & Mode Switching (Single / Bridge / Inlay / Implant)
// =========================================================================
function activateDockTab(tabId) {
  document.querySelectorAll('.step-tab').forEach(b => {
    b.classList.toggle('active', b.dataset.tab === tabId);
  });
  document.querySelectorAll('.tab-pane').forEach(p => {
    p.classList.toggle('active', p.id === tabId);
  });
  document.getElementById('cad-dock')?.classList.remove('collapsed');

  if (tabId !== 'tab-sculpt' && DESIGN_STATE.massBrushActive) {
    setMassBrushActive(false);
  }
  syncAimUI();
}

function syncSpecialSubpaneUI() {
  const mode = DESIGN_STATE.restorationMode;
  document.getElementById('btn-mode-single')?.classList.toggle('active', mode === 'single');
  document.getElementById('btn-mode-bridge')?.classList.toggle('active', mode === 'multi');
  document.getElementById('btn-mode-inlay')?.classList.toggle('active', mode === 'inlay');
  document.getElementById('btn-mode-implant')?.classList.toggle('active', mode === 'implant');

  const tabBtn = document.getElementById('tab-btn-special');
  if (tabBtn) {
    if (mode === 'inlay') tabBtn.textContent = '3. Inlay';
    else if (mode === 'implant') tabBtn.textContent = '3. Implant';
    else tabBtn.textContent = '3. Bridge';
  }

  document.getElementById('subpane-bridge')?.classList.toggle('hidden-subpane', mode !== 'multi' && mode !== 'single');
  document.getElementById('subpane-inlay')?.classList.toggle('hidden-subpane', mode !== 'inlay');
  document.getElementById('subpane-implant')?.classList.toggle('hidden-subpane', mode !== 'implant');
}

function switchRestorationMode(newMode) {
  DESIGN_STATE.restorationMode = newMode;
  syncSpecialSubpaneUI();
  if (newMode === 'multi' || newMode === 'inlay' || newMode === 'implant') {
    activateDockTab('tab-special');
  }
  if (DESIGN_STATE.isGenerated || MARGIN_STATE.controlPoints.length >= 3) {
    scheduleRebuildRestorations();
  }
}

// =========================================================================
// Clear & Async Race-Safe Restoration Builder
// =========================================================================
function clearRestorationsGroup() {
  while (restorationsRoot.children.length > 0) {
    const child = restorationsRoot.children[0];
    restorationsRoot.remove(child);
    if (child.geometry) child.geometry.dispose();
    if (child.material) child.material.dispose();
  }
  DESIGN_STATE.crownMeshes = [];
}

function ensureAtLeastOneMarginExists() {
  saveCurrentMarginEntry();
  if (MARGIN_STATE.savedMargins.size > 0) return true;

  const prep = getPrepMesh();
  if (!prep) {
    showHintBanner('⚠️ Load a 3D Prep Scan (or Demo) first!', true, 2600);
    return false;
  }

  // Synthesize an automatic centered ring if user hits Build before tracing margin
  const mm = DESIGN_STATE.mmScale || 1.0;
  if (!prep.geometry.boundingBox) prep.geometry.computeBoundingBox();
  const center = prep.geometry.boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(prep.matrixWorld);
  const fdi = DESIGN_STATE.activeFdi || 16;
  const r = 4.1 * mm;
  const pts = [];
  const norms = [];
  for (let k = 0; k < 12; k++) {
    const a = (k / 12) * Math.PI * 2;
    pts.push(new THREE.Vector3(center.x + Math.cos(a) * r, center.y + 0.85 * mm, center.z + Math.sin(a) * r));
    norms.push(new THREE.Vector3(Math.cos(a) * 0.5, 0.86, Math.sin(a) * 0.5).normalize());
  }

  MARGIN_STATE.selectedFdi = fdi;
  MARGIN_STATE.controlPoints = pts;
  MARGIN_STATE.controlNormals = norms;
  MARGIN_STATE.isClosed = true;
  saveCurrentMarginEntry();
  syncUnitChipsAndLabels();
  return true;
}

let rebuildToken = 0;
let rebuildDebounceTimer = null;

function scheduleRebuildRestorations(immediate = false) {
  if (rebuildDebounceTimer) {
    clearTimeout(rebuildDebounceTimer);
    rebuildDebounceTimer = null;
  }
  if (immediate) {
    rebuildAllRestorationsLive();
  } else {
    rebuildDebounceTimer = setTimeout(() => {
      rebuildDebounceTimer = null;
      rebuildAllRestorationsLive();
    }, 35);
  }
}

async function rebuildAllRestorationsLive() {
  const myToken = ++rebuildToken;

  if (!DESIGN_STATE.isVisible) {
    clearRestorationsGroup();
    updateQcStatusBar(null, 0, null);
    requestRender();
    return;
  }

  if (!ensureAtLeastOneMarginExists()) return;

  const mode = DESIGN_STATE.restorationMode;
  const p = DESIGN_STATE.params;
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;

  const useVertColors = DESIGN_STATE.heatmapEnabled
    || DESIGN_STATE.highlightThinZonesRed
    || mode === 'inlay'
    || mode === 'multi';
  const crownMat = buildCrownShaderMaterial(DESIGN_STATE, useVertColors);

  const builtEntries = [];
  let extraMeshes = [];
  let worstConnectorInfo = null;
  let totalThinVerts = 0;

  try {
    if (mode === 'multi') {
      const units = resolveBridgeAbutmentUnits();
      if (units.length === 0) return;

      const firstCenter = new THREE.Vector3();
      units[0].controlPoints.forEach(pt => firstCenter.add(pt));
      firstCenter.divideScalar(units[0].controlPoints.length);
      const antagData = (DESIGN_STATE.heatmapEnabled || DESIGN_STATE.autoCutIntersections)
        ? extractAntagonistSamplePoints(firstCenter, p.occlusalHeight)
        : null;

      const bridgeRes = await buildBridgeAssembly({ units, antagData, crownMaterial: crownMat });
      if (myToken !== rebuildToken) return;

      builtEntries.push(...bridgeRes.builtRetainers);
      extraMeshes = bridgeRes.extraMeshes;
      worstConnectorInfo = bridgeRes.worstConnectorInfo;
      totalThinVerts = bridgeRes.totalThinVerts;
    } else {
      const activeFdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi || MARGIN_STATE.savedMargins.keys().next().value;
      const unit = MARGIN_STATE.savedMargins.get(activeFdi);
      if (!unit || unit.controlPoints.length < 3) return;

      const uCenter = new THREE.Vector3();
      unit.controlPoints.forEach(pt => uCenter.add(pt));
      uCenter.divideScalar(unit.controlPoints.length);
      const antagData = (DESIGN_STATE.heatmapEnabled || DESIGN_STATE.autoCutIntersections)
        ? extractAntagonistSamplePoints(uCenter, p.occlusalHeight)
        : null;

      let built = null;
      if (mode === 'inlay') {
        built = buildInlayUnitGeometry(unit);
      } else if (mode === 'implant') {
        built = await buildImplantUnitGeometry(unit, antagData);
      } else {
        built = await buildCrownUnitGeometry(unit, { antagData, isImplantMode: false });
      }

      if (myToken !== rebuildToken) return;
      if (built) {
        builtEntries.push({ unit, built });
        totalThinVerts += built.thinVertexCount || 0;
      }
    }
  } catch (err) {
    console.error('Restoration rebuild error:', err);
    showToast(`❌ Build error: ${err.message}`);
    return;
  }

  if (myToken !== rebuildToken || builtEntries.length === 0) return;

  clearRestorationsGroup();

  let primaryQc = null;
  builtEntries.forEach(({ unit, built }, idx) => {
    const mesh = new THREE.Mesh(built.geometry, crownMat);
    mesh.name = `Restoration_${unit.fdi}_${mode}`;
    mesh.userData = {
      isCrown: true,
      fdi: unit.fdi,
      center: built.center,
      upAxis: built.upAxis,
      t1: built.t1,
      t2: built.t2,
      avgRadius: built.avgRadius
    };
    restorationsRoot.add(mesh);
    DESIGN_STATE.crownMeshes.push(mesh);

    if (idx === 0) {
      primaryQc = runMeshQCGates(built.geometry, unit.controlPoints, mm);
    }

    if (p.sprueEnabled) {
      const sprueGeo = buildMillingSprueGeometry(built.center, built.upAxis, built.t1, built.t2, built.avgRadius);
      const sprueMesh = new THREE.Mesh(sprueGeo, buildCrownShaderMaterial(DESIGN_STATE, false));
      sprueMesh.name = `Sprue_${unit.fdi}`;
      restorationsRoot.add(sprueMesh);
    }
  });

  extraMeshes.forEach(m => restorationsRoot.add(m));

  DESIGN_STATE.isGenerated = true;
  DESIGN_STATE.lastQcReport = primaryQc;
  DESIGN_STATE.lastConnectorInfo = worstConnectorInfo;

  applyClippingPlane();
  updateQcStatusBar(primaryQc, totalThinVerts, worstConnectorInfo);
  syncAimUI();
  requestRender();
}

// =========================================================================
// Global Shell & Dock Event Wiring
// =========================================================================
function bindGlobalNavigationAndDock() {
  // Floating bottom nav on Pages 1 & 2
  document.querySelectorAll('.fnav-btn[data-go]').forEach(btn => {
    btn.addEventListener('click', () => goToScreen(btn.dataset.go));
  });
  document.getElementById('fnav-params')?.addEventListener('click', () => openBottomSheet('params'));

  // Page 3 Topbar Buttons
  document.getElementById('btn-cad-to-order')?.addEventListener('click', () => goToScreen('order'));
  document.getElementById('btn-cad-to-scans')?.addEventListener('click', () => goToScreen('scans'));
  document.getElementById('btn-cad-viewport')?.addEventListener('click', () => openBottomSheet('viewport'));
  document.getElementById('btn-fit-scene')?.addEventListener('click', fitCameraToActiveScene);

  // Page 3 Workflow Dock Tabs & Collapse
  document.querySelectorAll('.step-tab').forEach(btn => {
    btn.addEventListener('click', () => activateDockTab(btn.dataset.tab));
  });

  document.getElementById('btn-collapse-dock')?.addEventListener('click', () => {
    const dock = document.getElementById('cad-dock');
    const collapsed = dock?.classList.toggle('collapsed');
    const btn = document.getElementById('btn-collapse-dock');
    if (btn) btn.textContent = collapsed ? '▴' : '▾';
  });
}

// =========================================================================
// Application Bootstrap
// =========================================================================
async function bootDesignApp() {
  bindGlobalNavigationAndDock();

  initOrderPage({
    onGoToScreen: goToScreen,
    onOrderChanged: () => {
      syncUnitChipsAndLabels();
      syncSpecialSubpaneUI();
    },
    onParamsChanged: () => {
      syncAllCadSliders(DESIGN_STATE);
      if (DESIGN_STATE.isGenerated) scheduleRebuildRestorations();
    },
    onScanColorChanged: () => updateScanMaterials(),
    onQualityChanged: (qId) => {
      setQualityPreset(qId);
      updateScanMaterials();
    },
    onFitCamera: fitCameraToActiveScene,
    onToggleWireframe: () => {
      updateScanMaterials();
      if (DESIGN_STATE.isGenerated) scheduleRebuildRestorations(true);
    }
  });

  initScansPage({
    onGoToScreen: goToScreen,
    onScansLoaded: () => {
      clearAllMargins();
      clearRestorationsGroup();
      DESIGN_STATE.isGenerated = false;
      updateQcStatusBar(null, 0, null);
    }
  });

  initMarginModule({
    onMarginLocked: () => {
      activateDockTab('tab-design');
      scheduleRebuildRestorations(true);
      showHintBanner('👑 <b>Margin Locked</b> — Building watertight restoration...', true, 2600);
    },
    onMarginUpdated: () => {
      if (DESIGN_STATE.isGenerated) scheduleRebuildRestorations();
    },
    getSculptAimStatus,
    onSculptAimConfirm: applyManualMassAtCenterAim
  });

  bindCrownTabControls({
    onRebuild: () => scheduleRebuildRestorations(),
    onModeSwitch: switchRestorationMode,
    onOpenParams: () => openBottomSheet('params')
  });

  bindBridgeTabControls(() => scheduleRebuildRestorations());
  bindInlayTabControls(() => scheduleRebuildRestorations());
  bindImplantTabControls({
    onRebuild: () => scheduleRebuildRestorations(),
    onModeSwitch: switchRestorationMode
  });

  initSculptModule({
    onRebuild: () => scheduleRebuildRestorations(true)
  });

  bindOcclusionAndSlicerControls({
    onRebuild: () => scheduleRebuildRestorations()
  });

  bindExportControls();

  syncAllCadSliders(DESIGN_STATE);
  syncSpecialSubpaneUI();

  await loadToothManifest();
  populateLibraryDropdown();
  updateOrderCardsUI();
  requestRender();
}

bootDesignApp();
