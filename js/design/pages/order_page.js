/* ==========================================================================
   Page 1 (Case Order, 32-Tooth FDI Chart, 2x2 Cards) & Sleek Bottom Sheets
   ========================================================================== */

import {
  UPPER_ORDER,
  LOWER_ORDER,
  RESTORATION_META,
  CROWN_MATERIALS,
  DESIGN_STATE,
  getActiveLibrary,
  getOrderedBridgePairs,
  autoDetectBridges,
  showToast
} from '../core/state.js';

const sheetBackdrop = document.getElementById('sheet-backdrop');
const SHEET_TITLES = {
  restoration: '👑 Restoration Brush & Bridges',
  material: '💎 Select Clinical Material',
  library: '🦷 Select Tooth Anatomy Library',
  params: '⚙️ Clinical Intaglio & Wall Params',
  color: '🎨 Scan Model Colors'
};

let callbacks = {
  onGoToScreen: () => {},
  onOrderChanged: () => {},
  onParamsChanged: () => {},
  onScanColorChanged: () => {}
};

export function initOrderPage(cbs = {}) {
  callbacks = { ...callbacks, ...cbs };
  buildOdontogram();
  bindOrderEvents();
  bindBottomSheets();
  syncParamSlidersUI();
  updateOrderCardsUI();
}

export function openBottomSheet(name) {
  const titleEl = document.getElementById('sheet-title');
  if (titleEl) titleEl.textContent = SHEET_TITLES[name] || 'Settings';

  document.querySelectorAll('.sheet-view').forEach(v => v.classList.remove('active'));
  const view = document.getElementById(`sheet-${name}`);
  if (view) view.classList.add('active');

  if (name === 'restoration') renderRestorationSheet();
  else if (name === 'material') renderMaterialSheet();
  else if (name === 'library') renderLibrarySheet();
  else if (name === 'params') syncParamSlidersUI();
  else if (name === 'color') syncColorSheetUI();

  sheetBackdrop?.classList.add('open');
}

export function closeBottomSheet() {
  sheetBackdrop?.classList.remove('open');
}

export function populateLibraryDropdown() {
  const sel = document.getElementById('select-library');
  if (!sel) return;
  const libs = DESIGN_STATE.manifest?.libraries || [];
  sel.innerHTML = '';
  libs.forEach(lib => {
    const opt = document.createElement('option');
    opt.value = lib.id;
    opt.textContent = `${lib.name} (${(lib.teeth || []).length})`;
    sel.appendChild(opt);
  });
  sel.value = DESIGN_STATE.selectedLibId;
}

function buildOdontogram() {
  const renderRow = (containerId, fdiList) => {
    const row = document.getElementById(containerId);
    if (!row) return;
    row.innerHTML = '';
    fdiList.forEach((fdi, idx) => {
      if (idx === 8) {
        const mid = document.createElement('div');
        mid.className = 'midline';
        row.appendChild(mid);
      }
      const cell = document.createElement('button');
      cell.type = 'button';
      cell.className = 'tooth-cell';
      cell.dataset.fdi = String(fdi);
      updateToothCellDOM(cell, fdi);

      cell.addEventListener('click', () => {
        if (DESIGN_STATE.paletteBrush === 'none') {
          delete DESIGN_STATE.orderTeeth[fdi];
        } else if (DESIGN_STATE.orderTeeth[fdi] === DESIGN_STATE.paletteBrush) {
          delete DESIGN_STATE.orderTeeth[fdi];
        } else {
          DESIGN_STATE.orderTeeth[fdi] = DESIGN_STATE.paletteBrush;
          DESIGN_STATE.activeFdi = fdi;
        }
        updateToothCellDOM(cell, fdi);
        autoDetectBridges();
        syncRestorationModeFromOrder();
        updateOrderCardsUI();
        callbacks.onOrderChanged();
      });

      row.appendChild(cell);
    });
  };

  renderRow('upper-arch-row', UPPER_ORDER);
  renderRow('lower-arch-row', LOWER_ORDER);
  autoDetectBridges();
  updateOrderCardsUI();
}

function updateToothCellDOM(cell, fdi) {
  const rtype = DESIGN_STATE.orderTeeth[fdi];
  if (rtype && RESTORATION_META[rtype]) {
    cell.dataset.type = rtype;
    cell.innerHTML = `<span>${fdi}</span><span class="tag">${RESTORATION_META[rtype].short}</span>`;
  } else {
    delete cell.dataset.type;
    cell.innerHTML = `<span>${fdi}</span><span class="tag" style="opacity:0.22;">•</span>`;
  }
}

function syncRestorationModeFromOrder() {
  const types = Object.values(DESIGN_STATE.orderTeeth);
  if (DESIGN_STATE.bridgeLinks.size > 0 || types.includes('pontic')) {
    DESIGN_STATE.restorationMode = 'multi';
  } else if (types.includes('implant')) {
    DESIGN_STATE.restorationMode = 'implant';
  } else if (types.includes('inlay')) {
    DESIGN_STATE.restorationMode = 'inlay';
  } else {
    DESIGN_STATE.restorationMode = 'single';
  }
}

export function updateOrderCardsUI() {
  const entries = Object.entries(DESIGN_STATE.orderTeeth);
  const count = entries.length;
  const lib = getActiveLibrary();
  const mat = CROWN_MATERIALS[DESIGN_STATE.materialId] || CROWN_MATERIALS.zirconia;
  const brushMeta = RESTORATION_META[DESIGN_STATE.paletteBrush] || RESTORATION_META.crown;
  const p = DESIGN_STATE.params;

  const unitsEl = document.getElementById('badge-units-count');
  if (unitsEl) unitsEl.textContent = `${count} Unit${count === 1 ? '' : 's'}`;

  const libShortEl = document.getElementById('badge-lib-short');
  if (libShortEl) libShortEl.textContent = lib.name.split('(')[0].trim().slice(0, 12);

  const brushDot = document.getElementById('fdi-brush-dot');
  if (brushDot) brushDot.style.background = brushMeta.color;
  const brushTxt = document.getElementById('fdi-brush-text');
  if (brushTxt) brushTxt.textContent = `${brushMeta.short} ▾`;

  const summaryEl = document.getElementById('fdi-selection-summary');
  if (summaryEl) {
    if (count === 0) {
      summaryEl.innerHTML = 'No teeth selected — tap any FDI tooth above';
    } else {
      const preview = entries.slice(0, 5).map(([f, t]) => `#${f} (${RESTORATION_META[t].short})`).join(', ');
      const extra = count > 5 ? ` +${count - 5}` : '';
      const brTag = DESIGN_STATE.bridgeLinks.size > 0 ? ` • 🌉 ${DESIGN_STATE.bridgeLinks.size} conn` : '';
      summaryEl.innerHTML = `Selected: <b>${preview}${extra}</b>${brTag}`;
    }
  }

  const bRest = document.getElementById('card-badge-rest');
  const sRest = document.getElementById('card-sub-rest');
  if (bRest) bRest.textContent = DESIGN_STATE.bridgeLinks.size > 0 ? 'Bridge' : brushMeta.short;
  if (sRest) sRest.textContent = `Brush: ${brushMeta.label.split(' ')[0]} • ${DESIGN_STATE.bridgeLinks.size} bridge link(s)`;

  const bMat = document.getElementById('card-badge-mat');
  const sMat = document.getElementById('card-sub-mat');
  if (bMat) bMat.textContent = `${p.minThickness.toFixed(2)}mm`;
  if (sMat) sMat.textContent = `${mat.name} • ${Math.round(p.cementGap * 1000)}µm gap`;

  const bLib = document.getElementById('card-badge-lib');
  const sLib = document.getElementById('card-sub-lib');
  if (bLib) bLib.textContent = `${(lib.teeth || []).length} GLB`;
  if (sLib) sLib.textContent = lib.name;

  const bPar = document.getElementById('card-badge-params');
  const sPar = document.getElementById('card-sub-params');
  if (bPar) bPar.textContent = `${Math.round(p.cementGap * 1000)}µm`;
  if (sPar) sPar.textContent = `Gap ${p.cementGap.toFixed(2)} • Wall ${p.minThickness.toFixed(2)} • Occ ${p.occlusalMinThickness.toFixed(2)}`;
}

function syncColorSheetUI() {
  const prepIn = document.getElementById('input-prep-color');
  const antagIn = document.getElementById('input-antag-color');
  if (prepIn) prepIn.value = DESIGN_STATE.prepColorHex;
  if (antagIn) antagIn.value = DESIGN_STATE.antagColorHex;

  document.querySelectorAll('#sheet-color [data-exocolor]').forEach(btn => {
    const isMatch = btn.dataset.exocolor.toLowerCase() === (DESIGN_STATE.prepColorHex || '').toLowerCase();
    btn.classList.toggle('active', isMatch && DESIGN_STATE.overrideScanVertexColors);
  });
}

function renderRestorationSheet() {
  const list = document.getElementById('restoration-options-list');
  if (list) {
    list.innerHTML = '';
    Object.entries(RESTORATION_META).forEach(([key, meta]) => {
      const row = document.createElement('button');
      row.type = 'button';
      row.className = `option-row ${DESIGN_STATE.paletteBrush === key ? 'active' : ''}`;
      row.innerHTML = `
        <div class="option-row-left">
          <span class="dot" style="width:12px;height:12px;background:${meta.color}"></span>
          <div>
            <strong>${meta.label}</strong>
            <small>${meta.desc}</small>
          </div>
        </div>
        <span class="check-pill">${DESIGN_STATE.paletteBrush === key ? 'Active' : meta.short}</span>
      `;
      row.addEventListener('click', () => {
        DESIGN_STATE.paletteBrush = key;
        updateOrderCardsUI();
        closeBottomSheet();
      });
      list.appendChild(row);
    });
  }

  const bridgeBox = document.getElementById('sheet-bridge-list');
  if (!bridgeBox) return;
  const pairs = getOrderedBridgePairs();
  if (pairs.length === 0) {
    bridgeBox.innerHTML = 'Select 2+ adjacent teeth on the FDI chart (e.g. 14–15–16) to toggle bridge connectors.';
    return;
  }
  bridgeBox.innerHTML = '';
  pairs.forEach(([a, b]) => {
    const key = `${a}-${b}`;
    const linked = DESIGN_STATE.bridgeLinks.has(key);
    const item = document.createElement('div');
    item.className = 'bridge-item';
    item.innerHTML = `
      <span><b>#${a}</b> (${RESTORATION_META[DESIGN_STATE.orderTeeth[a]].short}) ↔ <b>#${b}</b> (${RESTORATION_META[DESIGN_STATE.orderTeeth[b]].short})</span>
      <button type="button" class="btn sm ${linked ? 'violet' : ''}" style="width:auto;padding:5px 10px;">
        ${linked ? '🔗 Linked' : '⛓ Split'}
      </button>
    `;
    item.querySelector('button').addEventListener('click', () => {
      if (DESIGN_STATE.bridgeLinks.has(key)) DESIGN_STATE.bridgeLinks.delete(key);
      else DESIGN_STATE.bridgeLinks.add(key);
      syncRestorationModeFromOrder();
      renderRestorationSheet();
      updateOrderCardsUI();
      callbacks.onOrderChanged();
    });
    bridgeBox.appendChild(item);
  });
}

function renderMaterialSheet() {
  const list = document.getElementById('material-options-list');
  if (!list) return;
  list.innerHTML = '';
  Object.entries(CROWN_MATERIALS).forEach(([key, mat]) => {
    const active = DESIGN_STATE.materialId === key;
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `option-row ${active ? 'active' : ''}`;
    row.innerHTML = `
      <div class="option-row-left">
        <span class="dot" style="width:14px;height:14px;background:${mat.color};border:1px solid rgba(255,255,255,0.4);"></span>
        <div>
          <strong>${mat.name}</strong>
          <small>${mat.desc} • Min ${mat.defaults.minThickness.toFixed(2)}mm • Gap ${Math.round(mat.defaults.cementGap * 1000)}µm</small>
        </div>
      </div>
      <span class="check-pill">${active ? 'Selected' : 'Select'}</span>
    `;
    row.addEventListener('click', () => {
      DESIGN_STATE.materialId = key;
      Object.assign(DESIGN_STATE.params, mat.defaults);
      syncParamSlidersUI();
      updateOrderCardsUI();
      callbacks.onParamsChanged();
      closeBottomSheet();
      showToast(`💎 Material: ${mat.name}`);
    });
    list.appendChild(row);
  });
}

function renderLibrarySheet() {
  const list = document.getElementById('library-options-list');
  if (!list) return;
  list.innerHTML = '';
  const libs = DESIGN_STATE.manifest?.libraries || [];
  libs.forEach(lib => {
    const active = DESIGN_STATE.selectedLibId === lib.id;
    const count = (lib.teeth || []).length;
    const pontics = (lib.pontics || []).length;
    const row = document.createElement('button');
    row.type = 'button';
    row.className = `option-row ${active ? 'active' : ''}`;
    row.innerHTML = `
      <div class="option-row-left">
        <span style="font-size:20px;">🦷</span>
        <div>
          <strong>${lib.name}</strong>
          <small>${count} anatomical teeth${pontics ? ` + ${pontics} pontics` : ''} • Optimized GLB</small>
        </div>
      </div>
      <span class="check-pill">${active ? 'Active' : 'Use'}</span>
    `;
    row.addEventListener('click', () => {
      DESIGN_STATE.selectedLibId = lib.id;
      populateLibraryDropdown();
      updateOrderCardsUI();
      callbacks.onParamsChanged();
      closeBottomSheet();
      showToast(`🦷 Library: ${lib.name}`);
    });
    list.appendChild(row);
  });
}

export function syncParamSlidersUI() {
  const p = DESIGN_STATE.params;
  const pairs = [
    ['slider-cement-gap', 'val-cement-gap', p.cementGap, 'mm'],
    ['slider-extra-cement-gap', 'val-extra-cement-gap', p.extraCementGap, 'mm'],
    ['slider-border-width', 'val-border-width', p.borderWidth, 'mm'],
    ['slider-draft-angle', 'val-draft-angle', p.draftAngleDeg, '°'],
    ['slider-min-thick', 'val-min-thick', p.minThickness, 'mm'],
    ['slider-occ-min-thick', 'val-occ-min-thick', p.occlusalMinThickness, 'mm'],
    ['slider-margin-thick', 'val-margin-thick', p.marginThickness, 'mm'],
    ['slider-collar-angle', 'val-collar-angle', p.collarAngleDeg, '°']
  ];
  pairs.forEach(([sId, vId, val, unit]) => {
    const s = document.getElementById(sId);
    const v = document.getElementById(vId);
    if (s) s.value = String(val);
    if (v) v.textContent = unit === '°' ? `${Math.round(val)}°` : `${Number(val).toFixed(2)} ${unit}`;
  });
}

function bindOrderEvents() {
  document.querySelectorAll('.mode-pill[data-preset]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('.mode-pill').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      const p = btn.dataset.preset;
      if (p === 'single') {
        DESIGN_STATE.orderTeeth = { 16: 'crown' };
        DESIGN_STATE.bridgeLinks.clear();
        DESIGN_STATE.paletteBrush = 'crown';
        DESIGN_STATE.activeFdi = 16;
        DESIGN_STATE.restorationMode = 'single';
      } else if (p === 'bridge') {
        DESIGN_STATE.orderTeeth = { 14: 'crown', 15: 'pontic', 16: 'crown' };
        DESIGN_STATE.bridgeLinks = new Set(['15-14', '16-15']);
        DESIGN_STATE.paletteBrush = 'pontic';
        DESIGN_STATE.activeFdi = 16;
        DESIGN_STATE.restorationMode = 'multi';
      } else if (p === 'inlay') {
        DESIGN_STATE.orderTeeth = { 46: 'inlay' };
        DESIGN_STATE.bridgeLinks.clear();
        DESIGN_STATE.paletteBrush = 'inlay';
        DESIGN_STATE.activeFdi = 46;
        DESIGN_STATE.restorationMode = 'inlay';
      } else if (p === 'veneer') {
        DESIGN_STATE.orderTeeth = { 11: 'veneer', 21: 'veneer' };
        DESIGN_STATE.bridgeLinks.clear();
        DESIGN_STATE.paletteBrush = 'veneer';
        DESIGN_STATE.activeFdi = 11;
        DESIGN_STATE.restorationMode = 'single';
      } else if (p === 'implant') {
        DESIGN_STATE.orderTeeth = { 36: 'implant' };
        DESIGN_STATE.bridgeLinks.clear();
        DESIGN_STATE.paletteBrush = 'implant';
        DESIGN_STATE.activeFdi = 36;
        DESIGN_STATE.restorationMode = 'implant';
      }
      buildOdontogram();
      callbacks.onOrderChanged();
    });
  });

  document.getElementById('btn-clear-all-teeth')?.addEventListener('click', () => {
    DESIGN_STATE.orderTeeth = {};
    DESIGN_STATE.bridgeLinks.clear();
    buildOdontogram();
    callbacks.onOrderChanged();
  });

  document.getElementById('db-case-name')?.addEventListener('input', (e) => {
    DESIGN_STATE.caseName = e.target.value.trim() || 'DentalCAD_Case';
  });

  document.querySelectorAll('[data-open-sheet]').forEach(card => {
    card.addEventListener('click', () => openBottomSheet(card.dataset.openSheet));
  });

  document.getElementById('btn-fdi-brush-badge')?.addEventListener('click', () => openBottomSheet('restoration'));
  document.getElementById('btn-next-to-scans')?.addEventListener('click', () => callbacks.onGoToScreen('scans'));
}

function bindBottomSheets() {
  sheetBackdrop?.addEventListener('click', (e) => {
    if (e.target === sheetBackdrop) closeBottomSheet();
  });
  document.getElementById('btn-close-sheet')?.addEventListener('click', closeBottomSheet);
  document.getElementById('btn-sheet-params-done')?.addEventListener('click', () => {
    updateOrderCardsUI();
    callbacks.onParamsChanged();
    closeBottomSheet();
    showToast('✅ Clinical parameters saved');
  });

  const bindParamSlider = (sId, vId, key, unit = 'mm') => {
    const s = document.getElementById(sId);
    const v = document.getElementById(vId);
    if (!s) return;
    s.addEventListener('input', (e) => {
      const num = parseFloat(e.target.value);
      DESIGN_STATE.params[key] = num;
      if (v) v.textContent = unit === '°' ? `${Math.round(num)}°` : `${num.toFixed(2)} ${unit}`;
      updateOrderCardsUI();
      callbacks.onParamsChanged();
    });
  };

  bindParamSlider('slider-cement-gap', 'val-cement-gap', 'cementGap');
  bindParamSlider('slider-extra-cement-gap', 'val-extra-cement-gap', 'extraCementGap');
  bindParamSlider('slider-border-width', 'val-border-width', 'borderWidth');
  bindParamSlider('slider-draft-angle', 'val-draft-angle', 'draftAngleDeg', '°');
  bindParamSlider('slider-min-thick', 'val-min-thick', 'minThickness');
  bindParamSlider('slider-occ-min-thick', 'val-occ-min-thick', 'occlusalMinThickness');
  bindParamSlider('slider-margin-thick', 'val-margin-thick', 'marginThickness');
  bindParamSlider('slider-collar-angle', 'val-collar-angle', 'collarAngleDeg', '°');

  // Sheet 5: Scan Colors (Exocad Swatches + Per-Jaw Color Pickers + Natural PLY)
  document.querySelectorAll('#sheet-color [data-exocolor]').forEach(btn => {
    btn.addEventListener('click', () => {
      const hex = btn.dataset.exocolor;
      DESIGN_STATE.prepColorHex = hex;
      DESIGN_STATE.overrideScanVertexColors = true;
      syncColorSheetUI();
      callbacks.onScanColorChanged();
    });
  });

  document.getElementById('input-prep-color')?.addEventListener('input', (e) => {
    DESIGN_STATE.prepColorHex = e.target.value;
    DESIGN_STATE.overrideScanVertexColors = true;
    syncColorSheetUI();
    callbacks.onScanColorChanged();
  });

  document.getElementById('input-antag-color')?.addEventListener('input', (e) => {
    DESIGN_STATE.antagColorHex = e.target.value;
    DESIGN_STATE.overrideScanVertexColors = true;
    callbacks.onScanColorChanged();
  });

  document.getElementById('btn-scan-color-natural')?.addEventListener('click', () => {
    DESIGN_STATE.overrideScanVertexColors = false;
    syncColorSheetUI();
    callbacks.onScanColorChanged();
    showToast('🎨 Restored original scan colors');
  });
}
