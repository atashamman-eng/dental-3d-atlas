/* ==========================================================================
   UI Drawers, Anatomical Legend Builder, Dissection Bar & FDI Tooth Grid
   ========================================================================== */

import { APP_STATE } from '../data/config.js';
import { ANATOMICAL_TISSUES, applyDissectionPreset } from '../data/tissues.js';
import { FDI_QUADRANTS } from '../data/teeth-db.js';
import { applyMaterialsAndVisibility } from '../anatomy/visibility.js';
import { updateFdiLabelsProjection } from '../tools/fdi-labels.js';

const legendDrawer = document.getElementById('legend-drawer');
const legendToggleBtn = document.getElementById('legend-toggle');
const legendListEl = document.getElementById('legend-list');
const teethDrawer = document.getElementById('teeth-drawer');
const ghostToggleBtn = document.getElementById('ghost-toggle');

/**
 * Syncs Legend checkboxes and X-Ray button state with current APP_STATE & ANATOMICAL_TISSUES
 */
export function syncLegendUI() {
  document.querySelectorAll('.vis-check').forEach(chk => {
    const key = chk.getAttribute('data-tissue');
    if (key && ANATOMICAL_TISSUES[key]) {
      chk.checked = ANATOMICAL_TISSUES[key].visible;
    }
  });

  if (ghostToggleBtn) {
    ghostToggleBtn.classList.toggle('active-red', APP_STATE.isGhostMode);
  }
}

/**
 * Dynamically builds the anatomical tissue color legend and visibility toggles
 */
export function buildLegendList() {
  if (!legendListEl) return;
  legendListEl.innerHTML = '';

  Object.entries(ANATOMICAL_TISSUES).forEach(([key, cfg]) => {
    const item = document.createElement('div');
    item.className = 'legend-item';

    item.innerHTML = `
      <div class="legend-left">
        <span class="color-swatch" style="background:${cfg.color};"></span>
        <div class="legend-info">
          <span class="legend-name">${cfg.name}</span>
          <span class="legend-desc">${cfg.desc}</span>
        </div>
      </div>
      <input type="checkbox" class="vis-check" data-tissue="${key}" ${cfg.visible ? 'checked' : ''} />
    `;

    const checkbox = item.querySelector('.vis-check');
    checkbox.addEventListener('change', (e) => {
      ANATOMICAL_TISSUES[key].visible = e.target.checked;
      applyMaterialsAndVisibility(updateFdiLabelsProjection);
    });

    legendListEl.appendChild(item);
  });
}

/**
 * Applies one of the 4 dissection depth presets and refreshes the 3D scene
 */
export function setDissectLevel(level) {
  applyDissectionPreset(level, APP_STATE);

  document.querySelectorAll('.dissect-btn').forEach(btn => {
    const btnLevel = Number(btn.getAttribute('data-dissect'));
    btn.classList.toggle('active', btnLevel === level);
  });

  syncLegendUI();
  applyMaterialsAndVisibility(updateFdiLabelsProjection);
}

/**
 * Restores visibility of all 10 anatomical tissues
 */
export function showAllLayers() {
  Object.values(ANATOMICAL_TISSUES).forEach(t => {
    t.visible = true;
  });

  document.querySelectorAll('.dissect-btn').forEach((btn, idx) => {
    btn.classList.toggle('active', idx === 0);
  });

  syncLegendUI();
  applyMaterialsAndVisibility(updateFdiLabelsProjection);
}

/**
 * Toggles X-Ray (Ghost) mode to reveal internal pulp chambers, root canals & nerves
 */
export function toggleGhostMode() {
  APP_STATE.isGhostMode = !APP_STATE.isGhostMode;
  syncLegendUI();
  applyMaterialsAndVisibility(updateFdiLabelsProjection);
}

/**
 * Closes both pull-up drawers (Legend & FDI Teeth Selector)
 */
export function closeAllDrawers() {
  if (legendDrawer) legendDrawer.classList.remove('open');
  if (legendToggleBtn) legendToggleBtn.classList.remove('active-blue');
  if (teethDrawer) teethDrawer.classList.remove('open');
}

/**
 * Toggles the Anatomical Legend & Dissection drawer open/closed
 */
export function toggleLegendDrawer() {
  if (!legendDrawer) return;
  if (teethDrawer) teethDrawer.classList.remove('open');

  const isOpen = legendDrawer.classList.toggle('open');
  if (legendToggleBtn) {
    legendToggleBtn.classList.toggle('active-blue', isOpen);
  }
}

/**
 * Toggles the FDI Individual Tooth Selector drawer open/closed
 */
export function toggleTeethDrawer(forceOpen) {
  if (!teethDrawer) return;
  if (legendDrawer) legendDrawer.classList.remove('open');
  if (legendToggleBtn) legendToggleBtn.classList.remove('active-blue');

  const isOpen = typeof forceOpen === 'boolean'
    ? forceOpen
    : !teethDrawer.classList.contains('open');

  teethDrawer.classList.toggle('open', isOpen);
}

/**
 * Highlights the currently selected FDI tooth chip inside the teeth drawer
 */
export function highlightActiveToothChip(fdi) {
  document.querySelectorAll('.tooth-chip').forEach(chip => {
    const chipFdi = Number(chip.getAttribute('data-fdi'));
    chip.classList.toggle('active', chipFdi === Number(fdi));
  });
}

/**
 * Populates the 4 FDI quadrant grids (Q1: 18-11, Q2: 21-28, Q3: 31-38, Q4: 48-41)
 */
export function buildTeethQuadrantGrids(onSelectTooth) {
  Object.entries(FDI_QUADRANTS).forEach(([quadKey, list]) => {
    const gridEl = document.getElementById(`${quadKey}-grid`);
    if (!gridEl) return;
    gridEl.innerHTML = '';

    list.forEach(fdi => {
      const chip = document.createElement('button');
      chip.type = 'button';
      chip.className = 'tooth-chip';
      chip.textContent = String(fdi);
      chip.setAttribute('data-fdi', String(fdi));

      chip.addEventListener('click', () => {
        if (typeof onSelectTooth === 'function') {
          onSelectTooth(fdi);
        }
      });

      gridEl.appendChild(chip);
    });
  });
}
