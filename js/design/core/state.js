/* ==========================================================================
   Centralized Design Application State, Order Topology & UI Utilities
   ========================================================================== */

import * as THREE from 'three';
import { CROWN_MATERIALS } from './materials.js';
import { createDefaultParams } from './params.js';

export { CROWN_MATERIALS };

export const UPPER_ORDER = [18, 17, 16, 15, 14, 13, 12, 11, 21, 22, 23, 24, 25, 26, 27, 28];
export const LOWER_ORDER = [48, 47, 46, 45, 44, 43, 42, 41, 31, 32, 33, 34, 35, 36, 37, 38];

export const RESTORATION_META = {
  crown:   { label: 'Anatomic Crown',   short: 'CRN', color: '#f59e0b', desc: 'Full-contour anatomical crown' },
  pontic:  { label: 'Bridge Pontic',    short: 'PNT', color: '#a855f7', desc: 'Missing tooth unit linked to abutments' },
  coping:  { label: 'Coping / Core',    short: 'COP', color: '#06b6d4', desc: 'Thin coping substructure for layering' },
  veneer:  { label: 'Aesthetic Veneer', short: 'VNR', color: '#ec4899', desc: 'Anterior facial aesthetic veneer' },
  inlay:   { label: 'Inlay / Onlay',    short: 'INL', color: '#10b981', desc: 'Intracoronal cavity / cusp cap' },
  implant: { label: 'Implant Crown',    short: 'IMP', color: '#3b82f6', desc: 'Screw or cement-retained implant unit' },
  none:    { label: 'Eraser (Remove)',  short: 'CLR', color: '#64748b', desc: 'Tap teeth on FDI chart to remove' }
};

export const FALLBACK_MANIFEST = {
  version: '1.0',
  libraries: [
    {
      id: 'dannydesigner_5',
      name: 'DannyDesigner 5 (Natural)',
      path: './libraries/teeth/dannydesigner_5',
      teeth: [
        11, 12, 13, 14, 15, 16, 17, 18,
        21, 22, 23, 24, 25, 26, 27, 28,
        31, 32, 33, 34, 35, 36, 37,
        41, 42, 43, 44, 45, 46, 47
      ],
      pontics: []
    }
  ]
};

export const DESIGN_STATE = {
  // Navigation & Case Order (Starts clean — user chooses teeth on FDI chart)
  currentScreen: 'order',        // 'order' | 'scans' | 'cad'
  currentWizardStep: 'margin',
  caseName: 'Case_001',
  paletteBrush: 'crown',
  orderTeeth: {},
  bridgeLinks: new Set(),
  activeFdi: null,

  // Library & Material
  manifest: FALLBACK_MANIFEST,
  selectedLibId: 'dannydesigner_5',
  materialId: 'zirconia',

  // Scan Colors & Layer Opacity
  prepColorHex: '#E2B857',
  antagColorHex: '#58B89C',
  overrideScanVertexColors: false,
  qualityId: 'medium',
  wireframe: false,
  prepOpacity: 1.0,
  antagOpacity: 0.55,
  prepMesh: null,
  prepLabel: '',
  prepHasVertexColors: false,
  antagMesh: null,
  antagLabel: '',
  antagHasVertexColors: false,
  scanCenterOffset: new THREE.Vector3(),
  scanNeedsZUp: false,
  mmScale: 1.0,

  // Cross-Section Clipping Plane
  clipAxis: 'off',               // 'off' | 'x' | 'y' | 'z'
  clipFlip: 1,
  clipPos: 0,
  clipPlane: new THREE.Plane(new THREE.Vector3(-1, 0, 0), 0),

  // Restoration Engine State
  restorationMode: 'single',     // 'single' | 'multi' | 'inlay' | 'implant'
  implantSubType: 'screw_crown', // 'screw_crown' | 'custom_abutment'
  useSdfGlbEngine: true,
  isGenerated: false,
  isVisible: true,
  isTranslucent: false,
  heatmapEnabled: false,
  autoCutIntersections: false,
  useRbfMorph: true,
  autoHealOuter: true,
  enforceMinThickness: true,
  highlightThinZonesRed: true,
  customInsertionAxis: null,
  icpMatchedErrorUm: 6.4,
  icpMatchedIters: 0,
  lastQcReport: null,
  lastConnectorInfo: null,

  // Clinical Parameters
  params: createDefaultParams(),

  // Free-Form Sculpting
  massBrushActive: false,
  massBrushMode: 'add',          // 'add' | 'remove' | 'smooth'
  massBrushRadiusMm: 1.80,
  massBrushStrengthMm: 0.20,
  addedMassBlobs: [],
  crownMeshes: []
};

export function getActiveLibrary() {
  const libs = DESIGN_STATE.manifest?.libraries || FALLBACK_MANIFEST.libraries;
  return libs.find(l => l.id === DESIGN_STATE.selectedLibId) || libs[0];
}

export function getOrderedBridgePairs() {
  const pairs = [];
  for (const arch of [UPPER_ORDER, LOWER_ORDER]) {
    for (let i = 0; i < arch.length - 1; i++) {
      const a = arch[i];
      const b = arch[i + 1];
      if (DESIGN_STATE.orderTeeth[a] && DESIGN_STATE.orderTeeth[b]) {
        pairs.push([a, b]);
      }
    }
  }
  return pairs;
}

export function autoDetectBridges() {
  const validPairs = getOrderedBridgePairs();
  const validKeys = new Set(validPairs.map(([a, b]) => `${a}-${b}`));
  for (const k of Array.from(DESIGN_STATE.bridgeLinks)) {
    if (!validKeys.has(k)) DESIGN_STATE.bridgeLinks.delete(k);
  }
  for (const [a, b] of validPairs) {
    const key = `${a}-${b}`;
    if (DESIGN_STATE.orderTeeth[a] === 'pontic' || DESIGN_STATE.orderTeeth[b] === 'pontic') {
      DESIGN_STATE.bridgeLinks.add(key);
    }
  }
}

export function getActiveClipPlanes() {
  return DESIGN_STATE.clipAxis === 'off' ? [] : [DESIGN_STATE.clipPlane];
}

let toastTimer = null;
export function showToast(msg, duration = 2600) {
  const el = document.getElementById('toast');
  if (!el) return;
  el.textContent = msg;
  el.classList.add('show');
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => el.classList.remove('show'), duration);
}

let hintBannerTimer = null;
export function showHintBanner(html, visible = true, autoHideMs = 3600) {
  const el = document.getElementById('margin-hint-banner');
  if (!el) return;
  if (hintBannerTimer) clearTimeout(hintBannerTimer);
  el.innerHTML = html;
  el.classList.toggle('visible', visible);
  if (visible && autoHideMs > 0) {
    hintBannerTimer = setTimeout(() => el.classList.remove('visible'), autoHideMs);
  }
}

export function setLoading(show, text = 'Loading 3D Scan...') {
  const txtEl = document.getElementById('loading-text');
  const maskEl = document.getElementById('loading-mask');
  if (txtEl) txtEl.textContent = text;
  if (maskEl) maskEl.classList.toggle('show', show);
}
