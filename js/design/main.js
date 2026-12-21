/* ==========================================================================
   Design CAD Main Entry Point — Exocad Step-by-Step Dynamic Wizard (v67)
   Free-by-Default Placement + Live Margin Lock + Auto-Seal on Next -> Sculpt
   ========================================================================== */

import * as THREE from 'three';
import {
  DESIGN_STATE,
  showHintBanner,
  showToast,
  setLoading
} from './core/state.js';
import { buildCrownShaderMaterial } from './core/materials.js';
import { syncAllCadSliders } from './core/params.js';
import {
  camera,
  controls,
  scansRoot,
  marginRoot,
  axisAnalysisRoot,
  restorationsRoot,
  requestRender,
  resizeViewport,
  fitCameraToActiveScene,
  fitCameraToMeshes
} from './core/camera.js';
import { loadToothManifest } from './core/library.js';
import {
  getPrepMesh,
  setScanOpacity,
  updateScanMaterials
} from './core/loader.js';
import {
  initOrderPage,
  openBottomSheet,
  closeBottomSheet,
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
  armMarginIfEmpty,
  syncUnitChipsAndLabels,
  syncAimUI,
  clearAllMargins,
  saveCurrentMarginEntry
} from './modules/margin.js';
import {
  clearAxisAndBottomsVisuals,
  computeInsertionAxisForActiveUnit,
  renderAxisAndUndercutPreview,
  bindAxisStepControls
} from './modules/axis.js';
import { clearNeighbourCache } from './modules/neighbours.js';
import {
  renderCrownBottomsPreview,
  bindCrownBottomsControls
} from './modules/crown_bottoms.js';
import {
  getActiveCrownMesh,
  clearAllCrownMeshes,
  ensureUnmergedOuterShell,
  placeLibraryToothForActiveUnit,
  adaptActiveCrownToMargin,
  enforceMinimumCrownThickness,
  attachCrownGizmoToActiveUnit,
  detachCrownGizmo,
  mergeHollowCrownWithIntaglio,
  refreshAllCrownMaterials,
  syncLiveMarginLockUI,
  bindCrownAnatomyControls
} from './modules/crown.js';
import {
  initSculptModule,
  setMassBrushActive,
  getSculptAimStatus,
  applyManualMassAtCenterAim
} from './modules/sculpt.js';
import {
  applyClippingPlane,
  runOcclusalContactMap,
  adaptProximalContactsToNeighbours,
  setWallProbeActive,
  clearWallProbeVisuals,
  bindOcclusionAndSlicerControls
} from './modules/occlusion.js';
import {
  refreshExportQcSummary,
  bindExportControls
} from './modules/exporter.js';
import { runIcpScanbodyRegistration } from './modules/scanbody_icp.js';
import { buildInlayUnitGeometry, bindInlayTabControls } from './modules/inlay.js';

// Telegram WebApp Bootstrap
const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
  if (typeof tg.disableVerticalSwipes === 'function') tg.disableVerticalSwipes();
  if (tg.setHeaderColor) tg.setHeaderColor('#08090f');
  if (tg.setBackgroundColor) tg.setBackgroundColor('#08090f');
}

DESIGN_STATE.params.adaptHeight = DESIGN_STATE.params.adaptHeight || 2.2;
DESIGN_STATE.currentWizardStep = 'margin';
DESIGN_STATE.soloCrownActive = false;
DESIGN_STATE.wallProbeActive = false;

const WIZARD_FLOWS = {
  single: [
    { id: 'margin',   label: '1. Margin' },
    { id: 'axis',     label: '2. Axis' },
    { id: 'bottoms',  label: '3. Bottoms' },
    { id: 'anatomy',  label: '4. Anatomy' },
    { id: 'sculpt',   label: '5. Sculpt' },
    { id: 'contacts', label: '6. Contacts' },
    { id: 'export',   label: '7. Export' }
  ],
  multi: [
    { id: 'margin',   label: '1. Margin' },
    { id: 'axis',     label: '2. Axis' },
    { id: 'bottoms',  label: '3. Bottoms' },
    { id: 'anatomy',  label: '4. Anatomy' },
    { id: 'bridge',   label: '5. Bridge' },
    { id: 'sculpt',   label: '6. Sculpt' },
    { id: 'contacts', label: '7. Contacts' },
    { id: 'export',   label: '8. Export' }
  ],
  inlay: [
    { id: 'margin',   label: '1. Margin' },
    { id: 'axis',     label: '2. Axis' },
    { id: 'inlay',    label: '3. Inlay' },
    { id: 'sculpt',   label: '4. Sculpt' },
    { id: 'contacts', label: '5. Contacts' },
    { id: 'export',   label: '6. Export' }
  ],
  implant: [
    { id: 'margin',   label: '1. Margin' },
    { id: 'implant',  label: '2. Implant' },
    { id: 'anatomy',  label: '3. Anatomy' },
    { id: 'sculpt',   label: '4. Sculpt' },
    { id: 'contacts', label: '5. Contacts' },
    { id: 'export',   label: '6. Export' }
  ]
};

let activeSteps = WIZARD_FLOWS.single;
let activeStepIdx = 0;
let soloCrownActive = false;
let lastPrepMeshRef = null;
let antagUserEnabled = true;

// =========================================================================
// DentCraft `auto_hidden_arch`: Auto-hide Antagonist when looking from behind
// =========================================================================
const _tmpPrepBox = new THREE.Box3();
const _tmpAntagBox = new THREE.Box3();
const _tmpPrepC = new THREE.Vector3();
const _tmpAntagC = new THREE.Vector3();
const _tmpAxis = new THREE.Vector3();
const _tmpCamDir = new THREE.Vector3();

function updateSmartAntagonistBackHide() {
  const prep = DESIGN_STATE.prepMesh;
  const antag = DESIGN_STATE.antagMesh;
  if (!prep || !antag || soloCrownActive || !scansRoot.visible) return;
  if (!antagUserEnabled || DESIGN_STATE.antagOpacity <= 0.01) {
    antag.visible = false;
    return;
  }

  const stepId = DESIGN_STATE.currentWizardStep;
  if (stepId === 'margin' || stepId === 'axis' || stepId === 'bottoms') {
    _tmpPrepBox.setFromObject(prep).getCenter(_tmpPrepC);
    _tmpAntagBox.setFromObject(antag).getCenter(_tmpAntagC);
    _tmpAxis.subVectors(_tmpAntagC, _tmpPrepC);
    if (_tmpAxis.lengthSq() > 1.0) {
      _tmpAxis.normalize();
      _tmpCamDir.subVectors(camera.position, _tmpPrepC).normalize();
      antag.visible = _tmpCamDir.dot(_tmpAxis) <= 0.52;
      return;
    }
  }
  antag.visible = true;
}

controls.addEventListener('change', () => {
  updateSmartAntagonistBackHide();
});

// =========================================================================
// One-Click Auto Crown Pipeline
// =========================================================================
async function runOneClickAutoCrown() {
  saveCurrentMarginEntry();
  const hasMargin = MARGIN_STATE.controlPoints.length >= 3 || MARGIN_STATE.savedMargins.size > 0;
  if (!hasMargin) {
    showHintBanner('⚠️ Trace at least 3 margin points first, then tap ⚡ Auto Crown!', true, 3000);
    return;
  }

  if (soloCrownActive) setSoloCrownMode(false);

  if (!MARGIN_STATE.isClosed && MARGIN_STATE.controlPoints.length >= 3) {
    MARGIN_STATE.isClosed = true;
    MARGIN_STATE.isLocked = true;
    saveCurrentMarginEntry();
    syncUnitChipsAndLabels();
  }
  document.getElementById('margin-dpad-panel')?.classList.remove('visible');

  setLoading(true, '⚡ Auto Crown: Computing Axis & Neighbours...');
  await new Promise(r => setTimeout(r, 40));

  try {
    computeInsertionAxisForActiveUnit(false);

    setLoading(true, '⚡ Auto Crown: Placing 1:1 Anatomy...');
    const mesh = await placeLibraryToothForActiveUnit(false);
    if (!mesh) {
      setLoading(false);
      return;
    }

    setLoading(true, '⚡ Auto Crown: Locking Cervical Margin...');
    await new Promise(r => setTimeout(r, 30));
    adaptActiveCrownToMargin(true);

    setLoading(true, '⚡ Auto Crown: Adjusting Contacts & Thickness...');
    await new Promise(r => setTimeout(r, 30));
    adaptProximalContactsToNeighbours(true);
    if (DESIGN_STATE.antagMesh) {
      runOcclusalContactMap(true, 'clinical', true);
      DESIGN_STATE.heatmapEnabled = false;
      document.getElementById('btn-toggle-heatmap')?.classList.remove('active');
      document.getElementById('btn-heatmap-paper')?.classList.remove('active');
    }

    enforceMinimumCrownThickness(false);

    setLoading(true, '⚡ Auto Crown: Merging Watertight Hollow Crown...');
    await new Promise(r => setTimeout(r, 30));
    mergeHollowCrownWithIntaglio(false);

    const exportIdx = activeSteps.findIndex(s => s.id === 'export');
    if (exportIdx !== -1) {
      await activateWizardStepByIndex(exportIdx);
    }
    refreshExportQcSummary();
    setLoading(false);
    showHintBanner('⚡ <b>Auto Crown Complete!</b> Tap <b>👑 Solo View</b> to inspect inside or <b>← Back</b> to Sculpt.', true, 4200);
  } catch (err) {
    setLoading(false);
    showHintBanner(`⚠️ Auto Crown stopped: ${err?.message || err}`, true, 3500);
  }
}

// =========================================================================
// Wizard Step Bar & Footer Navigation
// =========================================================================
function rebuildWizardStepsBar() {
  const mode = DESIGN_STATE.restorationMode || 'single';
  activeSteps = WIZARD_FLOWS[mode] || WIZARD_FLOWS.single;
  if (activeStepIdx >= activeSteps.length) activeStepIdx = 0;

  const bar = document.getElementById('wizard-steps-bar');
  if (!bar) return;
  bar.innerHTML = '';

  activeSteps.forEach((step, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `step-tab ${idx === activeStepIdx ? 'active' : ''}`;
    btn.dataset.step = step.id;
    btn.textContent = step.label;
    btn.addEventListener('click', () => activateWizardStepByIndex(idx));
    bar.appendChild(btn);
  });

  updateWizardFooterUI();
}

function updateWizardFooterUI() {
  const step = activeSteps[activeStepIdx] || activeSteps[0];
  const backBtn = document.getElementById('btn-wiz-back');
  const nextBtn = document.getElementById('btn-wiz-next');
  const labelEl = document.getElementById('wiz-step-indicator');
  const fillEl = document.getElementById('wiz-progress-fill');

  if (backBtn) backBtn.disabled = activeStepIdx === 0;
  if (nextBtn) {
    const isLast = activeStepIdx >= activeSteps.length - 1;
    nextBtn.textContent = isLast ? '💾 Export STL' : 'Next →';
    nextBtn.classList.toggle('export-ready', isLast);
    nextBtn.classList.toggle('primary', !isLast);
  }
  if (labelEl) {
    labelEl.textContent = `${activeStepIdx + 1} / ${activeSteps.length} • ${step.label.replace(/^\d+\.\s*/, '')}`;
  }
  if (fillEl) {
    const pct = Math.round(((activeStepIdx + 1) / Math.max(1, activeSteps.length)) * 100);
    fillEl.style.width = `${pct}%`;
  }
}

// =========================================================================
// Layers Visibility, Synced Antagonist Sliders & Solo Crown Mode
// =========================================================================
function syncAntagOpacityControls(pct) {
  const s1 = document.getElementById('op-antag');
  const v1 = document.getElementById('op-antag-val');
  const s2 = document.getElementById('layer-op-antag');
  const v2 = document.getElementById('val-layer-op-antag');
  if (s1) s1.value = String(pct);
  if (v1) v1.textContent = `${pct}%`;
  if (s2) s2.value = String(pct);
  if (v2) v2.textContent = `${pct}%`;
}

function syncLayersUI() {
  const prepVis = Boolean(DESIGN_STATE.prepMesh?.visible) && scansRoot.visible;
  const antagLoaded = Boolean(DESIGN_STATE.antagMesh);
  const antagVis = antagLoaded && antagUserEnabled && DESIGN_STATE.antagOpacity > 0.01 && scansRoot.visible;

  const setToggleBtn = (id, label, on) => {
    const btn = document.getElementById(id);
    if (!btn) return;
    btn.classList.toggle('active', on);
    btn.textContent = `${label}: ${on ? 'ON' : 'OFF'}`;
  };

  setToggleBtn('layer-toggle-prep', '🦷 Prep Scan', prepVis);
  setToggleBtn('layer-toggle-antag', '🔗 Antagonist', antagVis);
  setToggleBtn('layer-toggle-margin', '🟢 Margin Line', marginRoot.visible);
  setToggleBtn('layer-toggle-crown', '👑 Restoration', restorationsRoot.visible);

  const soloBtn1 = document.getElementById('layer-solo-crown');
  const soloBtn2 = document.getElementById('btn-solo-crown');
  [soloBtn1, soloBtn2].forEach(b => {
    if (!b) return;
    b.classList.toggle('active', soloCrownActive);
  });
  if (soloBtn2) soloBtn2.textContent = soloCrownActive ? '🦷 Show Scene' : '👑 Solo View';

  const statusTxt = antagLoaded ? (DESIGN_STATE.antagLabel || 'Loaded') : 'Not Loaded';
  const layerSt = document.getElementById('layer-antag-status');
  const contactSt = document.getElementById('contacts-antag-badge');
  if (layerSt) layerSt.textContent = statusTxt;
  if (contactSt) contactSt.textContent = statusTxt;

  const quickAntag = document.getElementById('btn-toggle-antag-quick');
  if (quickAntag) quickAntag.classList.toggle('active', antagVis);
}

function setSoloCrownMode(enable) {
  const crown = getActiveCrownMesh();
  if (enable && !crown) {
    showHintBanner('⚠️ Place a crown first before entering Solo Crown view!', true, 2400);
    return;
  }

  soloCrownActive = Boolean(enable);
  DESIGN_STATE.soloCrownActive = soloCrownActive;

  if (soloCrownActive) {
    DESIGN_STATE.heatmapEnabled = false;
    document.getElementById('btn-toggle-heatmap')?.classList.remove('active');
    document.getElementById('btn-heatmap-paper')?.classList.remove('active');

    scansRoot.visible = false;
    marginRoot.visible = false;
    axisAnalysisRoot.visible = false;
    restorationsRoot.visible = true;
    detachCrownGizmo();
    clearWallProbeVisuals();
    refreshAllCrownMaterials();
    fitCameraToMeshes([restorationsRoot]);
    showHintBanner('👑 <b>Solo Crown View</b> — Rotate 360° to inspect outer anatomy & hollow intaglio!', true, 3200);
  } else {
    scansRoot.visible = true;
    marginRoot.visible = true;
    axisAnalysisRoot.visible = true;
    restorationsRoot.visible = true;
    updateSmartAntagonistBackHide();
    refreshAllCrownMaterials();
    fitCameraToActiveScene();
  }
  syncLayersUI();
  requestRender();
}

function toggleAntagonistVisibility() {
  if (!DESIGN_STATE.antagMesh) {
    const inAntag = document.getElementById('input-antag-file');
    if (inAntag) { inAntag.value = ''; inAntag.click(); }
    return;
  }
  if (soloCrownActive) setSoloCrownMode(false);
  antagUserEnabled = !(antagUserEnabled && DESIGN_STATE.antagOpacity > 0.01);
  const nextOp = antagUserEnabled ? Math.max(0.55, DESIGN_STATE.antagOpacity || 0.55) : 0;
  setScanOpacity(true, nextOp);
  syncAntagOpacityControls(Math.round(nextOp * 100));
  updateSmartAntagonistBackHide();
  syncLayersUI();
}

async function activateWizardStepByIndex(idx) {
  const clamped = Math.max(0, Math.min(activeSteps.length - 1, idx));
  const step = activeSteps[clamped];

  if (step.id !== 'margin') {
    saveCurrentMarginEntry();
    const hasMargin = MARGIN_STATE.controlPoints.length >= 3 || MARGIN_STATE.savedMargins.size > 0;
    if (!hasMargin) {
      showHintBanner('⚠️ First trace a closed margin line on the tooth (Step 1).', true, 3000);
      return;
    }
    if (!MARGIN_STATE.isClosed && MARGIN_STATE.controlPoints.length >= 3) {
      MARGIN_STATE.isClosed = true;
      saveCurrentMarginEntry();
      syncUnitChipsAndLabels();
    }
    document.getElementById('margin-dpad-panel')?.classList.remove('visible');
  }

  if (step.id !== 'export' && soloCrownActive) {
    setSoloCrownMode(false);
  }
  if (step.id !== 'contacts' && DESIGN_STATE.wallProbeActive) {
    setWallProbeActive(false);
  }

  activeStepIdx = clamped;
  DESIGN_STATE.currentWizardStep = step.id;

  document.querySelectorAll('#wizard-steps-bar .step-tab').forEach((b, i) => {
    b.classList.toggle('active', i === activeStepIdx);
  });
  document.querySelectorAll('#cad-dock .tab-pane').forEach(p => {
    p.classList.toggle('active', p.id === `step-pane-${step.id}`);
  });
  document.getElementById('cad-dock')?.classList.remove('collapsed');
  updateWizardFooterUI();

  if (step.id !== 'sculpt' && DESIGN_STATE.massBrushActive) {
    setMassBrushActive(false);
  }
  if (step.id !== 'anatomy') {
    detachCrownGizmo();
  }
  if (step.id !== 'axis' && step.id !== 'bottoms') {
    clearAxisAndBottomsVisuals();
  }

  if (step.id === 'export' && DESIGN_STATE.heatmapEnabled) {
    DESIGN_STATE.heatmapEnabled = false;
    document.getElementById('btn-toggle-heatmap')?.classList.remove('active');
    document.getElementById('btn-heatmap-paper')?.classList.remove('active');
  }

  if (step.id === 'margin') {
    armMarginIfEmpty();
  } else if (step.id === 'axis') {
    if (!MARGIN_STATE.insertionAxis) {
      computeInsertionAxisForActiveUnit(true);
    }
    renderAxisAndUndercutPreview(false);
  } else if (step.id === 'bottoms') {
    if (!MARGIN_STATE.insertionAxis) {
      computeInsertionAxisForActiveUnit(false);
    }
    renderCrownBottomsPreview();
    showHintBanner('🟩 <b>Green:</b> No Cement Gap (Margin Seal) • 🟨 <b>Yellow:</b> Cement Gap', true, 3200);
  } else if (step.id === 'anatomy') {
    const existing = getActiveCrownMesh();
    if (!existing) {
      await placeLibraryToothForActiveUnit(true);
    } else {
      if (existing.userData?.hollowMerged) {
        ensureUnmergedOuterShell(existing);
        showHintBanner('🔓 Unmerged outer shell for repositioning — re-merge in Step 7', true, 2600);
      }
      attachCrownGizmoToActiveUnit();
    }
    syncLiveMarginLockUI();
  } else if (step.id === 'sculpt') {
    const existing = getActiveCrownMesh();
    if (existing) {
      if (existing.userData?.hollowMerged) {
        ensureUnmergedOuterShell(existing);
        showHintBanner('🔓 Unmerged outer shell for sculpting — re-merge in Step 7', true, 2600);
      }
      // Exocad transition: if user did not lock margin yet in Step 4, auto-seal it before sculpting
      if (!existing.userData.adapted) {
        adaptActiveCrownToMargin(true);
        showHintBanner('🧲 Margin sealed automatically for Free-Form Sculpting', true, 2400);
      }
      // Pause live-lock listener so sculpt strokes aren't overwritten if returning to Step 4
      existing.userData.liveMarginLock = false;
    }
    setMassBrushActive(true);
  } else if (step.id === 'contacts') {
    syncLayersUI();
  } else if (step.id === 'export') {
    refreshExportQcSummary();
  }

  updateSmartAntagonistBackHide();
  refreshAllCrownMaterials();
  syncLayersUI();
  syncAimUI();
  requestRender();
}

// =========================================================================
// Screen Navigation (Page 1: Order <-> Page 2: Scans <-> Page 3: 3D CAD)
// =========================================================================
function goToScreen(target) {
  if (target !== 'order' && Object.keys(DESIGN_STATE.orderTeeth).length === 0) {
    showToast('⚠️ Select at least one tooth on the FDI chart first!', 2800);
    return;
  }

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
    rebuildWizardStepsBar();
    resizeViewport();
    if (getPrepMesh()) {
      fitCameraToActiveScene();
      activateWizardStepByIndex(activeStepIdx);
    }
    syncLayersUI();
    syncAimUI();
  } else {
    detachCrownGizmo();
    updateOrderCardsUI();
    syncAimUI();
  }
}

// =========================================================================
// Global Shell, Layers Sheet & Secondary Controls
// =========================================================================
function bindNavigationAndWizardFooter() {
  document.querySelectorAll('.fnav-btn[data-go]').forEach(btn => {
    btn.addEventListener('click', () => goToScreen(btn.dataset.go));
  });
  document.getElementById('fnav-params')?.addEventListener('click', () => openBottomSheet('params'));

  document.getElementById('btn-cad-to-order')?.addEventListener('click', () => goToScreen('order'));
  document.getElementById('btn-cad-to-scans')?.addEventListener('click', () => goToScreen('scans'));
  document.getElementById('btn-cad-color')?.addEventListener('click', () => openBottomSheet('color'));
  document.getElementById('btn-cad-layers')?.addEventListener('click', () => {
    syncLayersUI();
    openBottomSheet('layers');
    const t = document.getElementById('sheet-title');
    if (t) t.textContent = '👁 Layers & Antagonist Jaw';
  });
  document.getElementById('btn-fit-scene')?.addEventListener('click', () => {
    if (soloCrownActive) fitCameraToMeshes([restorationsRoot]);
    else fitCameraToActiveScene();
  });

  document.getElementById('btn-collapse-dock')?.addEventListener('click', () => {
    const dock = document.getElementById('cad-dock');
    const collapsed = dock?.classList.toggle('collapsed');
    const btn = document.getElementById('btn-collapse-dock');
    if (btn) btn.textContent = collapsed ? '▴' : '▾';
  });

  document.getElementById('btn-wiz-back')?.addEventListener('click', () => {
    if (activeStepIdx > 0) activateWizardStepByIndex(activeStepIdx - 1);
  });

  document.getElementById('btn-wiz-next')?.addEventListener('click', () => {
    if (activeStepIdx < activeSteps.length - 1) {
      activateWizardStepByIndex(activeStepIdx + 1);
    } else {
      document.getElementById('btn-export-stl-all')?.click();
    }
  });

  document.getElementById('btn-auto-crown-quick')?.addEventListener('click', runOneClickAutoCrown);

  document.getElementById('op-antag')?.addEventListener('input', (e) => {
    const v = Number(e.target.value);
    antagUserEnabled = v > 0;
    syncAntagOpacityControls(v);
    updateSmartAntagonistBackHide();
    syncLayersUI();
  });

  document.getElementById('btn-toggle-antag-quick')?.addEventListener('click', toggleAntagonistVisibility);
  document.getElementById('btn-contacts-toggle-antag')?.addEventListener('click', toggleAntagonistVisibility);
  document.getElementById('btn-contacts-load-antag')?.addEventListener('click', () => {
    const inAntag = document.getElementById('input-antag-file');
    if (inAntag) { inAntag.value = ''; inAntag.click(); }
  });

  // Layers Bottom Sheet Controls
  document.getElementById('layer-toggle-prep')?.addEventListener('click', () => {
    if (soloCrownActive) setSoloCrownMode(false);
    if (DESIGN_STATE.prepMesh) {
      DESIGN_STATE.prepMesh.visible = !DESIGN_STATE.prepMesh.visible;
      syncLayersUI();
      requestRender();
    }
  });
  document.getElementById('layer-toggle-antag')?.addEventListener('click', toggleAntagonistVisibility);
  document.getElementById('layer-toggle-margin')?.addEventListener('click', () => {
    marginRoot.visible = !marginRoot.visible;
    syncLayersUI();
    requestRender();
  });
  document.getElementById('layer-toggle-crown')?.addEventListener('click', () => {
    restorationsRoot.visible = !restorationsRoot.visible;
    syncLayersUI();
    requestRender();
  });
  document.getElementById('layer-solo-crown')?.addEventListener('click', () => {
    setSoloCrownMode(!soloCrownActive);
    closeBottomSheet();
  });
  document.getElementById('layer-op-antag')?.addEventListener('input', (e) => {
    const v = Number(e.target.value);
    antagUserEnabled = v > 0;
    setScanOpacity(true, v / 100);
    syncAntagOpacityControls(v);
    updateSmartAntagonistBackHide();
    syncLayersUI();
  });
  document.getElementById('layer-btn-load-antag')?.addEventListener('click', () => {
    closeBottomSheet();
    const inAntag = document.getElementById('input-antag-file');
    if (inAntag) { inAntag.value = ''; inAntag.click(); }
  });

  // Step 7: Enforce Min Thickness, Merge Hollow Crown & Solo Crown Only
  document.getElementById('btn-enforce-thickness')?.addEventListener('click', () => {
    enforceMinimumCrownThickness(true);
    refreshExportQcSummary();
  });
  document.getElementById('btn-merge-hollow')?.addEventListener('click', () => {
    const ok = mergeHollowCrownWithIntaglio(true);
    if (ok) {
      refreshExportQcSummary();
      setSoloCrownMode(true);
    }
  });
  document.getElementById('btn-solo-crown')?.addEventListener('click', () => {
    setSoloCrownMode(!soloCrownActive);
  });

  document.getElementById('btn-icp-scanbody-match')?.addEventListener('click', () => {
    runIcpScanbodyRegistration();
  });

  const rebuildInlayOnly = () => {
    const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
    const entry = fdi ? MARGIN_STATE.savedMargins.get(fdi) : null;
    if (!entry || entry.controlPoints.length < 3) return;
    clearAllCrownMeshes();
    const res = buildInlayUnitGeometry(entry);
    if (res?.geometry) {
      const m = new THREE.Mesh(res.geometry, buildCrownShaderMaterial(DESIGN_STATE, true));
      m.name = `Inlay_${fdi}`;
      restorationsRoot.add(m);
      DESIGN_STATE.crownMeshes = [m];
      DESIGN_STATE.isGenerated = true;
      applyClippingPlane();
      requestRender();
    }
  };
  document.getElementById('btn-build-inlay')?.addEventListener('click', rebuildInlayOnly);
  bindInlayTabControls(rebuildInlayOnly);
}

// =========================================================================
// Boot
// =========================================================================
async function bootDesignApp() {
  bindNavigationAndWizardFooter();

  initOrderPage({
    onGoToScreen: goToScreen,
    onOrderChanged: () => {
      activeStepIdx = 0;
      syncUnitChipsAndLabels();
      rebuildWizardStepsBar();
    },
    onParamsChanged: () => {
      syncAllCadSliders(DESIGN_STATE);
      refreshAllCrownMaterials();
    },
    onScanColorChanged: () => updateScanMaterials()
  });

  initScansPage({
    onGoToScreen: goToScreen,
    onScansLoaded: () => {
      if (DESIGN_STATE.prepMesh !== lastPrepMeshRef) {
        lastPrepMeshRef = DESIGN_STATE.prepMesh;
        clearAllMargins();
        clearNeighbourCache();
        clearAxisAndBottomsVisuals();
        clearAllCrownMeshes();
        clearWallProbeVisuals();
        soloCrownActive = false;
        DESIGN_STATE.soloCrownActive = false;
        scansRoot.visible = true;
        marginRoot.visible = true;
        axisAnalysisRoot.visible = true;
        activeStepIdx = 0;
        rebuildWizardStepsBar();
      }
      if (DESIGN_STATE.antagMesh) {
        antagUserEnabled = true;
        syncAntagOpacityControls(Math.round((DESIGN_STATE.antagOpacity || 0.55) * 100));
      }
      updateSmartAntagonistBackHide();
      syncLayersUI();
    }
  });

  initMarginModule({
    onMarginLocked: () => {
      const nextIdx = activeSteps.findIndex(s => s.id === 'axis');
      if (nextIdx !== -1) activateWizardStepByIndex(nextIdx);
      else if (activeStepIdx < activeSteps.length - 1) activateWizardStepByIndex(activeStepIdx + 1);
    },
    onMarginUpdated: () => {
      clearNeighbourCache();
      if (DESIGN_STATE.currentWizardStep === 'bottoms') renderCrownBottomsPreview();
    },
    getSculptAimStatus,
    onSculptAimConfirm: applyManualMassAtCenterAim
  });

  bindAxisStepControls();
  bindCrownBottomsControls({ onParamsChanged: () => refreshAllCrownMaterials() });
  bindCrownAnatomyControls({ onCrownChanged: () => applyClippingPlane() });
  initSculptModule();
  bindOcclusionAndSlicerControls();
  bindExportControls();

  syncAllCadSliders(DESIGN_STATE);
  rebuildWizardStepsBar();

  await loadToothManifest();
  populateLibraryDropdown();
  updateOrderCardsUI();
  syncLayersUI();
  requestRender();
}

bootDesignApp();
