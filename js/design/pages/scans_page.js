/* ==========================================================================
   Page 2 UI Controller (Scan Selection Cards, Opacity Sliders & Navigation)
   ========================================================================== */

import { DESIGN_STATE, getActiveLibrary } from '../core/state.js';
import { getMaterialPreset } from '../core/materials.js';
import {
  loadScanFiles,
  generateClinicalDemoPrep,
  setScanOpacity,
  updateScanMaterials,
  updateScanClipping,
  getPrepMesh,
  getAntagonistMeshes
} from '../core/loader.js';

export {
  getPrepMesh,
  getAntagonistMeshes,
  updateScanMaterials,
  updateScanClipping,
  generateClinicalDemoPrep
};

let callbacks = {
  onGoToScreen: () => {},
  onScansLoaded: () => {}
};

export function initScansPage(cbs = {}) {
  callbacks = { ...callbacks, ...cbs };
  bindScanPageEvents();
}

export function renderScanPageSummary() {
  const nameEl = document.getElementById('scan-page-case-name');
  if (nameEl) nameEl.textContent = DESIGN_STATE.caseName;

  const box = document.getElementById('scan-page-chips');
  if (box) {
    box.innerHTML = '';
    const addChip = (txt) => {
      const s = document.createElement('span');
      s.className = 'sum-chip';
      s.textContent = txt;
      box.appendChild(s);
    };
    const fdis = Object.keys(DESIGN_STATE.orderTeeth);
    addChip(`FDI: ${fdis.slice(0, 4).join(', ')}${fdis.length > 4 ? '…' : ''}`);
    addChip(getMaterialPreset(DESIGN_STATE.materialId).name.split(' ')[0]);
    addChip(getActiveLibrary().name.split('(')[0].trim());
  }

  updateScanCardsStatus();
}

export function updateScanCardsStatus() {
  const prepCard = document.getElementById('card-prep-scan');
  const prepSt = document.getElementById('prep-scan-status');
  if (prepCard && prepSt) {
    const loaded = Boolean(DESIGN_STATE.prepMesh);
    prepCard.classList.toggle('loaded', loaded);
    prepSt.classList.toggle('ok', loaded);
    prepSt.textContent = loaded ? (DESIGN_STATE.prepLabel.slice(0, 18) || 'Loaded') : 'Not Loaded';
  }

  const antagCard = document.getElementById('card-antag-scan');
  const antagSt = document.getElementById('antag-scan-status');
  if (antagCard && antagSt) {
    const loaded = Boolean(DESIGN_STATE.antagMesh);
    antagCard.classList.toggle('loaded', loaded);
    antagSt.classList.toggle('ok', loaded);
    antagSt.textContent = loaded ? (DESIGN_STATE.antagLabel.slice(0, 18) || 'Loaded') : 'Optional';
  }
}

function handleAfterScanLoaded() {
  updateScanCardsStatus();
  callbacks.onScansLoaded();
}

function bindScanPageEvents() {
  const inPrepSingle = document.getElementById('input-prep-single');
  const inPrepMulti = document.getElementById('input-prep-multi');
  const inAntag = document.getElementById('input-antag-file');

  document.getElementById('btn-pick-prep-single')?.addEventListener('click', () => {
    if (inPrepSingle) { inPrepSingle.value = ''; inPrepSingle.click(); }
  });
  document.getElementById('btn-pick-prep-multi')?.addEventListener('click', () => {
    if (inPrepMulti) { inPrepMulti.value = ''; inPrepMulti.click(); }
  });
  document.getElementById('btn-pick-antag')?.addEventListener('click', () => {
    if (inAntag) { inAntag.value = ''; inAntag.click(); }
  });

  inPrepSingle?.addEventListener('change', (e) => {
    if (e.target.files?.length) loadScanFiles(e.target.files, false, handleAfterScanLoaded);
    e.target.value = '';
  });
  inPrepMulti?.addEventListener('change', (e) => {
    if (e.target.files?.length) loadScanFiles(e.target.files, false, handleAfterScanLoaded);
    e.target.value = '';
  });
  inAntag?.addEventListener('change', (e) => {
    if (e.target.files?.length) loadScanFiles(e.target.files, true, handleAfterScanLoaded);
    e.target.value = '';
  });

  document.getElementById('btn-gen-demo-page2')?.addEventListener('click', () => {
    generateClinicalDemoPrep(handleAfterScanLoaded);
    callbacks.onGoToScreen('cad');
  });

  document.getElementById('btn-back-to-order')?.addEventListener('click', () => callbacks.onGoToScreen('order'));
  document.getElementById('btn-enter-3d-cad')?.addEventListener('click', () => callbacks.onGoToScreen('cad'));

  document.getElementById('op-prep')?.addEventListener('input', (e) => {
    const v = Number(e.target.value);
    const valEl = document.getElementById('op-prep-val');
    if (valEl) valEl.textContent = `${v}%`;
    setScanOpacity(false, v / 100);
  });

  document.getElementById('op-antag')?.addEventListener('input', (e) => {
    const v = Number(e.target.value);
    const valEl = document.getElementById('op-antag-val');
    if (valEl) valEl.textContent = `${v}%`;
    setScanOpacity(true, v / 100);
  });
}
