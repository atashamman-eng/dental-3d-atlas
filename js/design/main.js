/* ==========================================================================
   Design CAD Main Entry Point — Exocad Step-by-Step Dynamic Wizard
   Shows ONLY the steps required by the Page 1 Case Order (Crown / Bridge /
   Inlay / Implant) with <- Back and Next -> sequential flow
   ========================================================================== */

import {
  DESIGN_STATE,
  showHintBanner
} from './core/state.js';
import { syncAllCadSliders } from './core/params.js';
import {
  requestRender,
  resizeViewport,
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
} from './modules/axis.js?v=60';
import {
  renderCrownBottomsPreview,
  bindCrownBottomsControls
} from './modules/crown_bottoms.js';
import {
  getActiveCrownMesh,
  clearAllCrownMeshes,
  placeLibraryToothForActiveUnit,
  attachCrownGizmoToActiveUnit,
  detachCrownGizmo,
  refreshAllCrownMaterials,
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
  bindOcclusionAndSlicerControls
} from './modules/occlusion.js';
import {
  refreshExportQcSummary,
  bindExportControls
} from './modules/exporter.js';
import { runIcpScanbodyRegistration } from './modules/scanbody_icp.js';
import { buildInlayUnitGeometry, bindInlayTabControls } from './modules/inlay.js';
import { buildCrownShaderMaterial } from './core/materials.js';
import { restorationsRoot } from './core/camera.js';
import * as THREE from 'three';

// Telegram WebApp Bootstrap
const tg = window.Telegram?.WebApp;
if (tg) {
  tg.ready();
  tg.expand();
  if (typeof tg.disableVerticalSwipes === 'function') tg.disableVerticalSwipes();
  if (tg.setHeaderColor) tg.setHeaderColor('#08090f');
  if (tg.setBackgroundColor) tg.setBackgroundColor('#08090f');
}

// Ensure default adaptHeight & wizard step exist on state
DESIGN_STATE.params.adaptHeight = DESIGN_STATE.params.adaptHeight || 2.0;
DESIGN_STATE.currentWizardStep = 'margin';

// =========================================================================
// Dynamic Exocad Wizard Step Sequences (Strictly Filtered by Page 1 Order!)
// =========================================================================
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

  if (backBtn) backBtn.disabled = activeStepIdx === 0;
  if (nextBtn) {
    const isLast = activeStepIdx >= activeSteps.length - 1;
    nextBtn.textContent = isLast ? '💾 Export STL' : 'Next →';
  }
  if (labelEl) {
    labelEl.textContent = `${activeStepIdx + 1} / ${activeSteps.length} • ${step.label.replace(/^\d+\.\s*/, '')}`;
  }
}

async function activateWizardStepByIndex(idx) {
  const clamped = Math.max(0, Math.min(activeSteps.length - 1, idx));
  const step = activeSteps[clamped];

  // Guard: steps after Margin require at least 3 margin points
  if (step.id !== 'margin') {
    saveCurrentMarginEntry();
    const hasMargin = MARGIN_STATE.controlPoints.length >= 3 || MARGIN_STATE.savedMargins.size > 0;
    if (!hasMargin) {
      showHintBanner('⚠️ First trace a closed margin line on the tooth (Step 1).', true, 3000);
      return;
    }
    // Auto-close margin cleanly when leaving Step 1
    if (!MARGIN_STATE.isClosed && MARGIN_STATE.controlPoints.length >= 3) {
      MARGIN_STATE.isClosed = true;
      saveCurrentMarginEntry();
      syncUnitChipsAndLabels();
    }
    document.getElementById('margin-dpad-panel')?.classList.remove('visible');
  }

  activeStepIdx = clamped;
  DESIGN_STATE.currentWizardStep = step.id;

  // Toggle tab highlight & pane visibility
  document.querySelectorAll('#wizard-steps-bar .step-tab').forEach((b, i) => {
    b.classList.toggle('active', i === activeStepIdx);
  });
  document.querySelectorAll('#cad-dock .tab-pane').forEach(p => {
    p.classList.toggle('active', p.id === `step-pane-${step.id}`);
  });
  document.getElementById('cad-dock')?.classList.remove('collapsed');
  updateWizardFooterUI();

  // Turn off transient tools from previous step
  if (step.id !== 'sculpt' && DESIGN_STATE.massBrushActive) {
    setMassBrushActive(false);
  }
  if (step.id !== 'anatomy') {
    detachCrownGizmo();
  }
  if (step.id !== 'axis' && step.id !== 'bottoms') {
    clearAxisAndBottomsVisuals();
  }

  // Execute step-specific entry behavior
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
    showHintBanner('🟩 <b>Green:</b> No Cement Gap (Margin Seal) • 🟨 <b>Yellow:</b> Cement Gap', true, 3400);
  } else if (step.id === 'anatomy') {
    if (!getActiveCrownMesh()) {
      await placeLibraryToothForActiveUnit();
    } else {
      attachCrownGizmoToActiveUnit();
    }
  } else if (step.id === 'sculpt') {
    setMassBrushActive(true);
  } else if (step.id === 'export') {
    refreshExportQcSummary();
  }

  syncAimUI();
  requestRender();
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
    rebuildWizardStepsBar();
    resizeViewport();
    if (getPrepMesh()) {
      fitCameraToActiveScene();
      activateWizardStepByIndex(activeStepIdx);
    }
    syncAimUI();
  } else {
    detachCrownGizmo();
    updateOrderCardsUI();
    syncAimUI();
  }
}

// =========================================================================
// Global Shell & Secondary Mode Controls
// =========================================================================
function bindNavigationAndWizardFooter() {
  document.querySelectorAll('.fnav-btn[data-go]').forEach(btn => {
    btn.addEventListener('click', () => goToScreen(btn.dataset.go));
  });
  document.getElementById('fnav-params')?.addEventListener('click', () => openBottomSheet('params'));

  document.getElementById('btn-cad-to-order')?.addEventListener('click', () => goToScreen('order'));
  document.getElementById('btn-cad-to-scans')?.addEventListener('click', () => goToScreen('scans'));
  document.getElementById('btn-cad-color')?.addEventListener('click', () => openBottomSheet('color'));
  document.getElementById('btn-fit-scene')?.addEventListener('click', fitCameraToActiveScene);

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

  // Implant Step ICP button (only visible when Page 1 Order = Implant)
  document.getElementById('btn-icp-scanbody-match')?.addEventListener('click', () => {
    runIcpScanbodyRegistration();
  });

  // Inlay Step Build button (only visible when Page 1 Order = Inlay)
  const rebuildInlayOnly = () => {
    const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi || 46;
    const entry = MARGIN_STATE.savedMargins.get(fdi);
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
      clearAllMargins();
      clearAxisAndBottomsVisuals();
      clearAllCrownMeshes();
      activeStepIdx = 0;
      rebuildWizardStepsBar();
    }
  });

  initMarginModule({
    onMarginLocked: () => {
      // Auto-advance from Step 1 (Margin) -> Step 2 (Axis) just like Exocad Wizard!
      const nextIdx = activeSteps.findIndex(s => s.id === 'axis');
      if (nextIdx !== -1) activateWizardStepByIndex(nextIdx);
      else if (activeStepIdx < activeSteps.length - 1) activateWizardStepByIndex(activeStepIdx + 1);
    },
    onMarginUpdated: () => {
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
  requestRender();
}

bootDesignApp();
