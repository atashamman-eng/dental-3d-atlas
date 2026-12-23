/* ==========================================================================
   3D Dental CAD Designer — Main Wizard Orchestrator (v71 — Touch/Orbit Fix)
   - Disables Telegram vertical swipes & enforces `touch-action: none` on the
     3D canvas so mobile 1-finger left/right rotation never gets hijacked
   - Auto-recovers OrbitControls state on `pointercancel` / window blur
   - Full Exocad 7-Step Wizard + One-Tap `⚡ Auto Crown` Rust/WASM Pipeline
   ========================================================================== */

import * as THREE from 'three';
import {
  DESIGN_STATE,
  showHintBanner,
  showToast
} from './core/state.js';
import * as CameraMod from './core/camera.js';
import * as LibraryMod from './core/library.js';
import * as LoaderMod from './core/loader.js';
import * as OrderPageMod from './pages/order_page.js';
import * as ScansPageMod from './pages/scans_page.js';
import * as MarginMod from './modules/margin.js';
import * as BridgeMod from './modules/bridge.js';
import * as InlayMod from './modules/inlay.js';
import * as ImplantMod from './modules/implant.js';

import {
  clearAxisAndBottomsVisuals,
  computeInsertionAxisForActiveUnit,
  renderAxisAndUndercutPreview,
  bindAxisStepControls
} from './modules/axis.js';
import {
  buildCrownBottomsSurfaceDataWasm,
  renderCrownBottomsPreview,
  clearCachedInnerSurface,
  bindCrownBottomsControls
} from './modules/crown_bottoms.js';
import { clearNeighbourCache } from './modules/neighbours.js';
import {
  getActiveCrownMesh,
  placeLibraryToothForActiveUnit,
  fitActiveCrownToNeighbourGap,
  attachCrownGizmoToActiveUnit,
  detachCrownGizmo,
  mergeHollowCrownWithIntaglio,
  bindCrownAnatomyControls
} from './modules/crown.js';
import {
  initSculptModule,
  setMassBrushActive,
  applyManualMassAtCenterAim,
  getSculptAimStatus
} from './modules/sculpt.js';
import {
  adaptContactsWithRustWasm,
  setWallProbeActive,
  bindOcclusionAndSlicerControls
} from './modules/occlusion.js';
import {
  bindExportControls,
  updateExportQCSummary,
  runExportQCCheck,
  exportAllRestorationsSTL,
  toggleSoloCrownView
} from './modules/exporter.js';
import { initDentCraftWasm } from './wasm/wasm_client.js';

const { MARGIN_STATE } = MarginMod;

let wizardSteps = [];
let autoCrownBusy = false;

function invokeFirst(mod, names, ...args) {
  if (!mod) return undefined;
  for (let i = 0; i < names.length; i++) {
    const fn = mod[names[i]];
    if (typeof fn === 'function') return fn(...args);
  }
  return undefined;
}

function enforceMobileTouchCameraSafety() {
  const container = document.getElementById('canvas-container');
  if (container) container.style.touchAction = 'none';

  const domEl = CameraMod.renderer?.domElement;
  if (domEl) {
    domEl.style.touchAction = 'none';
    domEl.style.userSelect = 'none';
    domEl.style.webkitUserSelect = 'none';
  }

  const ctrl = CameraMod.controls;
  if (ctrl) {
    ctrl.enabled = true;
    ctrl.enableRotate = true;
    ctrl.enableZoom = true;
    ctrl.enablePan = true;
    if (ctrl.touches) {
      ctrl.touches.ONE = THREE.TOUCH.ROTATE;
      ctrl.touches.TWO = THREE.TOUCH.DOLLY_PAN;
    }
  }
}

function setLoadingMask(visible, text = 'Processing...') {
  const mask = document.getElementById('loading-mask');
  const txt = document.getElementById('loading-text');
  if (txt) txt.textContent = text;
  if (mask) {
    mask.classList.toggle('active', Boolean(visible));
    mask.classList.toggle('show', Boolean(visible));
    mask.style.display = visible ? 'flex' : 'none';
  }
}

// =========================================================================
// Screen Navigation & Bottom Sheets
// =========================================================================
function goToScreen(screenName) {
  DESIGN_STATE.currentScreen = screenName;

  ['order', 'scans', 'cad'].forEach((id) => {
    document.getElementById(`screen-${id}`)?.classList.toggle('active', id === screenName);
  });

  const fnav = document.getElementById('floating-nav');
  if (fnav) fnav.style.display = screenName === 'cad' ? 'none' : '';

  document.querySelectorAll('.fnav-btn[data-go]').forEach((btn) => {
    btn.classList.toggle('active', btn.dataset.go === screenName);
  });

  if (screenName === 'scans') {
    invokeFirst(ScansPageMod, ['refreshScansPage', 'updateScansSummary', 'syncScansPageUI']);
  } else if (screenName === 'cad') {
    ensureActiveFdiSelected();
    renderCadUnitChips();
    rebuildWizardSteps();
    setWizardStep(DESIGN_STATE.currentWizardStep || 'margin');
    enforceMobileTouchCameraSafety();
    setTimeout(() => {
      window.dispatchEvent(new Event('resize'));
      invokeFirst(CameraMod, ['resizeRenderer', 'handleResize', 'requestRender']);
    }, 60);
  }
}

function openBottomSheet(sheetKey) {
  const backdrop = document.getElementById('sheet-backdrop');
  if (!backdrop) return;

  const titles = {
    restoration: '👑 Restoration & Bridge',
    material: '💎 Clinical Material',
    library: '🦷 Tooth Library',
    params: '⚙️ Clinical Parameters',
    color: '🎨 Scan & Model Colors',
    layers: '👁 Layers & Antagonist'
  };
  const titleEl = document.getElementById('sheet-title');
  if (titleEl && titles[sheetKey]) titleEl.textContent = titles[sheetKey];

  document.querySelectorAll('.sheet-view').forEach((v) => {
    const isTarget = v.id === `sheet-${sheetKey}`;
    v.classList.toggle('active', isTarget);
    v.style.display = isTarget ? 'block' : 'none';
  });

  backdrop.classList.add('active', 'open');
  backdrop.style.display = 'flex';
  if (sheetKey === 'layers') syncLayersSheetUI();
}

function closeBottomSheet() {
  const backdrop = document.getElementById('sheet-backdrop');
  if (!backdrop) return;
  backdrop.classList.remove('active', 'open');
  backdrop.style.display = '';
}

// =========================================================================
// Active FDI Unit Chips & Dynamic Exocad Wizard Steps
// =========================================================================
function ensureActiveFdiSelected() {
  const keys = Object.keys(DESIGN_STATE.orderTeeth || {});
  if (keys.length === 0) return null;
  if (!DESIGN_STATE.activeFdi || !DESIGN_STATE.orderTeeth[DESIGN_STATE.activeFdi]) {
    DESIGN_STATE.activeFdi = keys[0];
  }
  if (!MARGIN_STATE.selectedFdi || !DESIGN_STATE.orderTeeth[MARGIN_STATE.selectedFdi]) {
    MARGIN_STATE.selectedFdi = DESIGN_STATE.activeFdi;
  }
  const lbl = document.getElementById('margin-unit-label');
  if (lbl) lbl.textContent = `#${DESIGN_STATE.activeFdi} (${(DESIGN_STATE.orderTeeth[DESIGN_STATE.activeFdi] || 'crown').toUpperCase()})`;
  return DESIGN_STATE.activeFdi;
}

function renderCadUnitChips() {
  const container = document.getElementById('unit-chips-container');
  if (!container) return;

  const entries = Object.entries(DESIGN_STATE.orderTeeth || {});
  container.innerHTML = '';

  const shortTag = { crown: 'CRN', pontic: 'PON', bridge: 'BRG', inlay: 'INL', onlay: 'ONL', veneer: 'VEN', coping: 'COP', implant: 'IMP' };

  entries.forEach(([fdi, rtype]) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `unit-chip ${String(DESIGN_STATE.activeFdi) === String(fdi) ? 'active' : ''}`;
    const hasMargin = MARGIN_STATE.savedMargins?.get(fdi)?.controlPoints?.length >= 3;
    btn.innerHTML = `<span class="dot"></span> #${fdi} ${shortTag[rtype] || 'CRN'} ${hasMargin ? '🔒' : ''}`;
    btn.addEventListener('click', () => {
      invokeFirst(MarginMod, ['saveCurrentMarginEntry']);
      DESIGN_STATE.activeFdi = fdi;
      MARGIN_STATE.selectedFdi = fdi;
      invokeFirst(MarginMod, ['loadMarginEntryForUnit', 'selectMarginUnit', 'switchMarginUnit'], fdi);
      renderCadUnitChips();
      rebuildWizardSteps();
      if (DESIGN_STATE.currentWizardStep === 'anatomy') attachCrownGizmoToActiveUnit();
      else if (DESIGN_STATE.currentWizardStep === 'axis') renderAxisAndUndercutPreview();
      else if (DESIGN_STATE.currentWizardStep === 'bottoms') renderCrownBottomsPreview();
      updateExportQCSummary();
    });
    container.appendChild(btn);
  });
}

function rebuildWizardSteps() {
  const teethTypes = Object.values(DESIGN_STATE.orderTeeth || {});
  const activeType = DESIGN_STATE.orderTeeth?.[DESIGN_STATE.activeFdi] || 'crown';

  const hasBridge = teethTypes.includes('pontic') || teethTypes.includes('bridge') || teethTypes.length >= 3;
  const hasInlay = activeType === 'inlay' || activeType === 'onlay';
  const hasImplant = activeType === 'implant';

  const steps = [
    { id: 'margin', label: 'Margin' },
    { id: 'axis', label: 'Axis' },
    { id: 'bottoms', label: 'Bottoms' },
    { id: 'anatomy', label: 'Anatomy' }
  ];
  if (hasBridge) steps.push({ id: 'bridge', label: 'Bridge' });
  if (hasInlay) steps.push({ id: 'inlay', label: 'Inlay' });
  if (hasImplant) steps.push({ id: 'implant', label: 'Implant' });
  steps.push(
    { id: 'sculpt', label: 'Sculpt' },
    { id: 'contacts', label: 'Contacts' },
    { id: 'export', label: 'Export' }
  );

  wizardSteps = steps;
  const bar = document.getElementById('wizard-steps-bar');
  if (!bar) return;
  bar.innerHTML = '';

  steps.forEach((st, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = `step-tab ${DESIGN_STATE.currentWizardStep === st.id ? 'active' : ''}`;
    btn.dataset.step = st.id;
    btn.textContent = `${idx + 1}. ${st.label}`;
    btn.addEventListener('click', () => setWizardStep(st.id));
    bar.appendChild(btn);
  });
}

function setWizardStep(stepId) {
  if (!wizardSteps.length) rebuildWizardSteps();
  const idx = wizardSteps.findIndex((s) => s.id === stepId);
  const safeStep = idx >= 0 ? wizardSteps[idx] : wizardSteps[0];
  if (!safeStep) return;

  const prevStep = DESIGN_STATE.currentWizardStep;
  if (prevStep === 'anatomy' && safeStep.id !== 'anatomy') detachCrownGizmo();
  if (prevStep === 'sculpt' && safeStep.id !== 'sculpt') setMassBrushActive(false);
  if (prevStep === 'contacts' && safeStep.id !== 'contacts') setWallProbeActive(false);
  if ((prevStep === 'axis' || prevStep === 'bottoms') && safeStep.id !== 'axis' && safeStep.id !== 'bottoms') {
    clearAxisAndBottomsVisuals();
  }

  DESIGN_STATE.currentWizardStep = safeStep.id;

  document.querySelectorAll('#cad-dock .tab-pane').forEach((pane) => {
    pane.classList.toggle('active', pane.id === `step-pane-${safeStep.id}`);
  });
  document.querySelectorAll('#wizard-steps-bar .step-tab').forEach((btn) => {
    const isAct = btn.dataset.step === safeStep.id;
    btn.classList.toggle('active', isAct);
    if (isAct) btn.scrollIntoView({ behavior: 'smooth', inline: 'center', block: 'nearest' });
  });

  const stepNum = Math.max(1, wizardSteps.findIndex((s) => s.id === safeStep.id) + 1);
  const indEl = document.getElementById('wiz-step-indicator');
  if (indEl) indEl.textContent = `${stepNum} / ${wizardSteps.length} • ${safeStep.label}`;
  const fillEl = document.getElementById('wiz-progress-fill');
  if (fillEl) fillEl.style.width = `${Math.round((stepNum / wizardSteps.length) * 100)}%`;

  const backBtn = document.getElementById('btn-wiz-back');
  if (backBtn) backBtn.disabled = stepNum <= 1;

  const nextBtn = document.getElementById('btn-wiz-next');
  if (nextBtn) {
    const isLast = stepNum >= wizardSteps.length;
    nextBtn.textContent = isLast ? '💾 Export STL' : 'Next →';
    nextBtn.classList.toggle('success', isLast);
    nextBtn.classList.toggle('primary', !isLast);
  }

  if (safeStep.id === 'axis') {
    renderAxisAndUndercutPreview();
  } else if (safeStep.id === 'bottoms') {
    renderCrownBottomsPreview();
  } else if (safeStep.id === 'anatomy') {
    const cur = getActiveCrownMesh();
    if (!cur) placeLibraryToothForActiveUnit(true).then(() => updateExportQCSummary());
    else attachCrownGizmoToActiveUnit();
  } else if (safeStep.id === 'contacts') {
    const badge = document.getElementById('contacts-antag-badge');
    const hasAntag = Boolean(DESIGN_STATE.antagMesh || (LoaderMod.getAntagonistMeshes?.()?.length > 0));
    if (badge) badge.textContent = hasAntag ? 'Antag Loaded' : 'Optional';
  } else if (safeStep.id === 'export') {
    updateExportQCSummary();
    runExportQCCheck(false);
  }

  enforceMobileTouchCameraSafety();
  invokeFirst(MarginMod, ['syncAimUI']);
  CameraMod.requestRender?.();
}

// =========================================================================
// One-Tap `⚡ Auto Crown` Full Rust/WASM + DQ Smart Pipeline
// =========================================================================
async function runFullAutoCrownPipeline() {
  if (autoCrownBusy) return;
  invokeFirst(MarginMod, ['saveCurrentMarginEntry']);

  const fdi = ensureActiveFdiSelected();
  const entry = fdi ? MARGIN_STATE.savedMargins?.get(fdi) : null;
  const marginPts = entry?.controlPoints?.length >= 3 ? entry.controlPoints : MARGIN_STATE.controlPoints;

  if (!marginPts || marginPts.length < 3) {
    showHintBanner('⚠️ First trace & close a margin line in Step 1!', true, 2800);
    return;
  }

  autoCrownBusy = true;
  try {
    setLoadingMask(true, '1/6 • Rust/WASM Optimal Insertion Axis...');
    await computeInsertionAxisForActiveUnit(false);

    setLoadingMask(true, '2/6 • Rust/WASM CDT Intaglio & Blockout...');
    clearCachedInnerSurface();
    await buildCrownBottomsSurfaceDataWasm(false, true);

    setLoadingMask(true, '3/6 • Loading 1:1 Library Tooth & Neighbours...');
    clearNeighbourCache();
    const mesh = await placeLibraryToothForActiveUnit(false);
    if (!mesh) throw new Error('Could not load library tooth');

    setLoadingMask(true, '4/6 • Smart Peak Elevation & Gap Fitting...');
    fitActiveCrownToNeighbourGap(false);

    setLoadingMask(true, '5/6 • Rust/WASM Watertight Solid & Thickness...');
    const merged = await mergeHollowCrownWithIntaglio(false);

    if (merged && mesh.userData?.wasmSolidReady) {
      setLoadingMask(true, '6/6 • Rust/WASM C1 Contacts & QC Verification...');
      await adaptContactsWithRustWasm({ proximal: true, occlusal: true, silent: true });
    }

    setWizardStep('export');
    const qc = await runExportQCCheck(true);
    updateExportQCSummary();

    if (!qc) {
      showHintBanner('⚡ <b>Auto Crown Complete!</b> Inspect in Solo View & Export STL.', true, 3600);
    }
  } catch (err) {
    console.error('[Auto Crown] Error:', err);
    showHintBanner(`⚠️ Auto Crown stopped: ${err?.message || err}`, true, 3400);
  } finally {
    setLoadingMask(false);
    autoCrownBusy = false;
  }
}

// =========================================================================
// Layers, Opacity & Scan Colors Controls
// =========================================================================
function setMeshOpacity(mesh, pct) {
  if (!mesh) return;
  const op = Math.max(0, Math.min(1, pct / 100));
  mesh.visible = op > 0.02;
  mesh.traverse?.((c) => {
    if (c.isMesh && c.material) {
      const mats = Array.isArray(c.material) ? c.material : [c.material];
      mats.forEach((m) => {
        m.transparent = op < 0.99;
        m.opacity = op;
        m.depthWrite = op >= 0.98;
        m.needsUpdate = true;
      });
    }
  });
  CameraMod.requestRender?.();
}

function setAntagonistVisible(visible) {
  const antags = LoaderMod.getAntagonistMeshes?.() || (DESIGN_STATE.antagMesh ? [DESIGN_STATE.antagMesh] : []);
  antags.forEach((m) => { if (m) m.visible = visible; });
  if (DESIGN_STATE.antagMesh) DESIGN_STATE.antagMesh.visible = visible;
  syncLayersSheetUI();
  CameraMod.requestRender?.();
}

function syncLayersSheetUI() {
  const prep = DESIGN_STATE.prepMesh;
  const antags = LoaderMod.getAntagonistMeshes?.() || (DESIGN_STATE.antagMesh ? [DESIGN_STATE.antagMesh] : []);
  const hasAntag = antags.length > 0;
  const antagVis = hasAntag && antags.some((m) => m.visible);

  const bPrep = document.getElementById('layer-toggle-prep');
  if (bPrep) {
    const on = Boolean(prep?.visible);
    bPrep.classList.toggle('active', on);
    bPrep.textContent = on ? '🦷 Prep Scan: ON' : '🦷 Prep Scan: OFF';
  }
  const bAntag = document.getElementById('layer-toggle-antag');
  if (bAntag) {
    bAntag.classList.toggle('active', antagVis);
    bAntag.textContent = antagVis ? '🔗 Antagonist: ON' : '🔗 Antagonist: OFF';
  }
  const statusEl = document.getElementById('layer-antag-status');
  if (statusEl) statusEl.textContent = hasAntag ? 'Loaded' : 'Not Loaded';

  const bCrown = document.getElementById('layer-toggle-crown');
  if (bCrown && CameraMod.restorationsRoot) {
    const on = CameraMod.restorationsRoot.visible;
    bCrown.classList.toggle('active', on);
    bCrown.textContent = on ? '👑 Restoration: ON' : '👑 Restoration: OFF';
  }
}

function tintScanMesh(mesh, hexColor) {
  if (!mesh) return;
  const col = new THREE.Color(hexColor);
  mesh.traverse?.((c) => {
    if (c.isMesh && c.material) {
      const mats = Array.isArray(c.material) ? c.material : [c.material];
      mats.forEach((m) => {
        m.vertexColors = false;
        m.color.copy(col);
        m.needsUpdate = true;
      });
    }
  });
  CameraMod.requestRender?.();
}

function bindGlobalUiControls() {
  // Recover OrbitControls if a mobile gesture is cancelled or app loses focus
  const recoverControls = () => {
    if (CameraMod.controls && !DESIGN_STATE.massBrushActive) {
      CameraMod.controls.enabled = true;
      CameraMod.controls.enableRotate = true;
    }
  };
  window.addEventListener('pointercancel', recoverControls, { passive: true });
  window.addEventListener('blur', recoverControls);

  document.querySelectorAll('.fnav-btn[data-go]').forEach((btn) => {
    btn.addEventListener('click', () => goToScreen(btn.dataset.go));
  });
  document.getElementById('btn-next-to-scans')?.addEventListener('click', () => goToScreen('scans'));
  document.getElementById('btn-back-to-order')?.addEventListener('click', () => goToScreen('order'));
  document.getElementById('btn-enter-3d-cad')?.addEventListener('click', () => goToScreen('cad'));
  document.getElementById('btn-cad-to-order')?.addEventListener('click', () => goToScreen('order'));
  document.getElementById('btn-cad-to-scans')?.addEventListener('click', () => goToScreen('scans'));

  document.querySelectorAll('[data-open-sheet]').forEach((btn) => {
    btn.addEventListener('click', () => openBottomSheet(btn.dataset.openSheet));
  });
  document.getElementById('fnav-params')?.addEventListener('click', () => openBottomSheet('params'));
  document.getElementById('btn-cad-layers')?.addEventListener('click', () => openBottomSheet('layers'));
  document.getElementById('btn-cad-color')?.addEventListener('click', () => openBottomSheet('color'));
  document.getElementById('btn-close-sheet')?.addEventListener('click', closeBottomSheet);
  document.getElementById('btn-sheet-params-done')?.addEventListener('click', () => {
    closeBottomSheet();
    showToast('✅ Clinical parameters saved');
  });
  document.getElementById('sheet-backdrop')?.addEventListener('click', (e) => {
    if (e.target === e.currentTarget) closeBottomSheet();
  });

  document.getElementById('btn-fit-scene')?.addEventListener('click', () => {
    invokeFirst(CameraMod, ['fitCameraToScene', 'fitSceneToView', 'resetCameraView', 'frameObject'], DESIGN_STATE.prepMesh || CameraMod.restorationsRoot);
  });
  document.getElementById('btn-collapse-dock')?.addEventListener('click', () => {
    document.getElementById('cad-dock')?.classList.toggle('collapsed');
  });

  document.getElementById('btn-wiz-back')?.addEventListener('click', () => {
    const idx = wizardSteps.findIndex((s) => s.id === DESIGN_STATE.currentWizardStep);
    if (idx > 0) setWizardStep(wizardSteps[idx - 1].id);
  });
  document.getElementById('btn-wiz-next')?.addEventListener('click', () => {
    const idx = wizardSteps.findIndex((s) => s.id === DESIGN_STATE.currentWizardStep);
    if (idx >= 0 && idx < wizardSteps.length - 1) {
      setWizardStep(wizardSteps[idx + 1].id);
    } else {
      exportAllRestorationsSTL();
    }
  });

  document.getElementById('btn-auto-crown-quick')?.addEventListener('click', () => {
    runFullAutoCrownPipeline();
  });

  document.getElementById('op-prep')?.addEventListener('input', (e) => {
    const v = parseInt(e.target.value, 10);
    const lbl = document.getElementById('op-prep-val');
    if (lbl) lbl.textContent = `${v}%`;
    setMeshOpacity(DESIGN_STATE.prepMesh, v);
  });

  const handleAntagOpacity = (v) => {
    ['op-antag', 'layer-op-antag'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.value = String(v);
    });
    ['op-antag-val', 'val-layer-op-antag'].forEach((id) => {
      const el = document.getElementById(id);
      if (el) el.textContent = `${v}%`;
    });
    const antags = LoaderMod.getAntagonistMeshes?.() || (DESIGN_STATE.antagMesh ? [DESIGN_STATE.antagMesh] : []);
    antags.forEach((m) => setMeshOpacity(m, v));
  };
  document.getElementById('op-antag')?.addEventListener('input', (e) => handleAntagOpacity(parseInt(e.target.value, 10)));
  document.getElementById('layer-op-antag')?.addEventListener('input', (e) => handleAntagOpacity(parseInt(e.target.value, 10)));

  document.getElementById('layer-toggle-prep')?.addEventListener('click', () => {
    if (DESIGN_STATE.prepMesh) {
      DESIGN_STATE.prepMesh.visible = !DESIGN_STATE.prepMesh.visible;
      syncLayersSheetUI();
      CameraMod.requestRender?.();
    }
  });

  const toggleAntag = () => {
    const antags = LoaderMod.getAntagonistMeshes?.() || (DESIGN_STATE.antagMesh ? [DESIGN_STATE.antagMesh] : []);
    if (antags.length === 0) {
      document.getElementById('input-antag-file')?.click();
      return;
    }
    const currentlyVisible = antags.some((m) => m.visible);
    setAntagonistVisible(!currentlyVisible);
  };
  document.getElementById('layer-toggle-antag')?.addEventListener('click', toggleAntag);
  document.getElementById('btn-toggle-antag-quick')?.addEventListener('click', toggleAntag);
  document.getElementById('btn-contacts-toggle-antag')?.addEventListener('click', toggleAntag);

  const pickAntag = () => document.getElementById('input-antag-file')?.click();
  document.getElementById('btn-contacts-load-antag')?.addEventListener('click', pickAntag);
  document.getElementById('layer-btn-load-antag')?.addEventListener('click', pickAntag);

  document.getElementById('layer-toggle-crown')?.addEventListener('click', () => {
    if (CameraMod.restorationsRoot) {
      CameraMod.restorationsRoot.visible = !CameraMod.restorationsRoot.visible;
      syncLayersSheetUI();
      CameraMod.requestRender?.();
    }
  });

  document.getElementById('layer-toggle-margin')?.addEventListener('click', (e) => {
    const btn = e.currentTarget;
    const next = !btn.classList.contains('active');
    btn.classList.toggle('active', next);
    btn.textContent = next ? '🟢 Margin Line: ON' : '🟢 Margin Line: OFF';
    invokeFirst(MarginMod, ['setMarginVisibility', 'toggleMarginVisibility'], next);
    CameraMod.requestRender?.();
  });

  document.querySelectorAll('[data-exocolor]').forEach((btn) => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('[data-exocolor]').forEach((b) => b.classList.remove('active'));
      btn.classList.add('active');
      const hex = btn.dataset.exocolor;
      tintScanMesh(DESIGN_STATE.prepMesh, hex);
      const inp = document.getElementById('input-prep-color');
      if (inp) inp.value = hex;
    });
  });
  document.getElementById('input-prep-color')?.addEventListener('input', (e) => tintScanMesh(DESIGN_STATE.prepMesh, e.target.value));
  document.getElementById('input-antag-color')?.addEventListener('input', (e) => {
    const antags = LoaderMod.getAntagonistMeshes?.() || (DESIGN_STATE.antagMesh ? [DESIGN_STATE.antagMesh] : []);
    antags.forEach((m) => tintScanMesh(m, e.target.value));
  });
  document.getElementById('btn-scan-color-natural')?.addEventListener('click', () => {
    invokeFirst(LoaderMod, ['restoreOriginalScanColors', 'restoreNaturalColors']);
    showToast('🎨 Restored original scan colors');
  });

  document.getElementById('btn-confirm-aim')?.addEventListener('click', (e) => {
    if (getSculptAimStatus().active) {
      applyManualMassAtCenterAim();
      e.stopImmediatePropagation();
    }
  }, true);
}

// =========================================================================
// Boot Application
// =========================================================================
async function bootDentalCadApp() {
  try {
    window.Telegram?.WebApp?.ready?.();
    window.Telegram?.WebApp?.expand?.();
    window.Telegram?.WebApp?.disableVerticalSwipes?.();
  } catch (_) {}

  initDentCraftWasm().then(() => updateExportQCSummary()).catch(() => {});

  await invokeFirst(LibraryMod, ['initLibraryManifest', 'loadLibraryManifest', 'initToothLibraries']);
  invokeFirst(CameraMod, ['initCamera', 'initThreeScene']);
  invokeFirst(CameraMod, ['startRenderLoop', 'animate']);
  enforceMobileTouchCameraSafety();

  invokeFirst(OrderPageMod, ['initOrderPage', 'bindOrderPage'], {
    onOrderChanged: () => {
      ensureActiveFdiSelected();
      renderCadUnitChips();
      rebuildWizardSteps();
    },
    onNextToScans: () => goToScreen('scans'),
    openSheet: openBottomSheet
  });

  invokeFirst(ScansPageMod, ['initScansPage', 'bindScansPage'], {
    onEnterCad: () => goToScreen('cad'),
    onScansLoaded: () => {
      clearCachedInnerSurface();
      clearNeighbourCache();
      toggleSoloCrownView(false);
      syncLayersSheetUI();
      enforceMobileTouchCameraSafety();
    }
  });

  invokeFirst(MarginMod, ['initMarginModule', 'bindMarginControls'], {
    onMarginChanged: () => {
      clearCachedInnerSurface();
      clearNeighbourCache();
      renderCadUnitChips();
      updateExportQCSummary();
    }
  });

  bindAxisStepControls();
  bindCrownBottomsControls({ onParamsChanged: updateExportQCSummary });
  bindCrownAnatomyControls({ onCrownChanged: updateExportQCSummary });
  invokeFirst(BridgeMod, ['initBridgeModule', 'bindBridgeControls']);
  invokeFirst(InlayMod, ['initInlayModule', 'bindInlayControls']);
  invokeFirst(ImplantMod, ['initImplantModule', 'bindImplantControls']);
  initSculptModule();
  bindOcclusionAndSlicerControls();
  bindExportControls();
  bindGlobalUiControls();

  rebuildWizardSteps();
  updateExportQCSummary();
}

bootDentalCadApp();
