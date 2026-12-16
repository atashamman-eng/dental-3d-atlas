/* ==========================================================================
   Clinical CAD Parameters Store, Material Defaults & Slider Sync Helpers
   ========================================================================== */

import { getMaterialPreset } from './materials.js';

export function createDefaultParams() {
  return {
    // Intaglio & Two-Zone Cement Space
    cementGap: 0.05,
    extraCementGap: 0.08,
    marginRamp: 0.15,
    borderWidth: 0.80,
    draftAngleDeg: 3,
    drillRadiusMm: 0.50,
    burCompEnabled: true,

    // Dual Minimum Thickness & Darboux Collar
    minThickness: 0.60,
    occlusalMinThickness: 1.00,
    marginThickness: 0.18,
    collarAngledLen: 0.35,
    collarAngleDeg: 45,
    collarVerticalLen: 0.20,
    collarBelowMargin: 0.00,

    // Anatomy & Biharmonic RBF Morphing
    equatorRatio: 0.55,
    occlusalHeight: 3.20,
    contourBulge: 0.55,
    booleanCutOffset: -0.02,
    buccalCuspOffset: 0.00,
    lingualCuspOffset: 0.00,
    fossaDepthOffset: 0.00,
    crownRotationDeg: 0,

    // Bridge Pipeline
    bridgePonticEnabled: true,
    ponticStyle: 'modified_ridge_lap', // 'hygienic' | 'modified_ridge_lap' | 'ovate'
    connectorWidthMm: 3.40,
    connectorHeightMm: 3.60,
    frameworkCutbackEnabled: false,
    frameworkCutbackMm: 1.00,

    // Inlay / Onlay Pipeline
    cavityDepthMm: 2.00,
    inlayG1Smooth: 0.70,
    proximalBoxMm: 0.00,
    cuspCoverageEnabled: false,
    cuspThicknessMm: 1.20,

    // Implant Pipeline
    screwChannelEnabled: true,
    screwHeadRadiusMm: 1.05,
    screwMillingTolMm: 0.15,
    emergenceConcavityMm: 0.45,
    tiBaseDepthMm: 1.60,

    // CAM Milling Sprue
    sprueEnabled: false,
    sprueAngleDeg: 45
  };
}

export function applyMaterialDefaultsToState(state, matId) {
  const preset = getMaterialPreset(matId);
  state.materialId = preset.id;
  Object.assign(state.params, preset.defaults);
  return preset;
}

export function formatParamValue(val, unit = 'mm') {
  const num = Number(val);
  if (unit === '°') return `${Math.round(num)}°`;
  if (unit === '') return num.toFixed(2);
  return `${num.toFixed(2)} ${unit}`;
}

/**
 * Helper to bind any range slider in the CAD dock cleanly to DESIGN_STATE.params
 */
export function bindParamSlider(sliderId, valId, targetObj, key, unit = 'mm', onChange = null) {
  const slider = document.getElementById(sliderId);
  const valEl = document.getElementById(valId);
  if (!slider) return;

  // Initialize display from current state
  if (targetObj[key] !== undefined) {
    slider.value = String(targetObj[key]);
    if (valEl) valEl.textContent = formatParamValue(targetObj[key], unit);
  }

  slider.addEventListener('input', (e) => {
    const num = parseFloat(e.target.value);
    targetObj[key] = num;
    if (valEl) valEl.textContent = formatParamValue(num, unit);
    if (typeof onChange === 'function') onChange(num);
  });
}

export function syncAllCadSliders(state) {
  const p = state.params;
  const rows = [
    ['slider-cement-gap', 'val-cement-gap', p.cementGap, 'mm'],
    ['slider-extra-cement-gap', 'val-extra-cement-gap', p.extraCementGap, 'mm'],
    ['slider-border-width', 'val-border-width', p.borderWidth, 'mm'],
    ['slider-draft-angle', 'val-draft-angle', p.draftAngleDeg, '°'],
    ['slider-min-thick', 'val-min-thick', p.minThickness, 'mm'],
    ['slider-occ-min-thick', 'val-occ-min-thick', p.occlusalMinThickness, 'mm'],
    ['slider-margin-thick', 'val-margin-thick', p.marginThickness, 'mm'],
    ['slider-collar-angle', 'val-collar-angle', p.collarAngleDeg, '°'],
    ['slider-occ-height', 'val-occ-height', p.occlusalHeight, 'mm'],
    ['slider-contour-bulge', 'val-contour-bulge', p.contourBulge, 'mm'],
    ['slider-buccal-cusp', 'val-buccal-cusp', p.buccalCuspOffset, 'mm'],
    ['slider-crown-rot', 'val-crown-rot', p.crownRotationDeg, '°'],
    ['slider-conn-width', 'val-conn-width', p.connectorWidthMm, 'mm'],
    ['slider-conn-height', 'val-conn-height', p.connectorHeightMm, 'mm'],
    ['slider-cutback-depth', 'val-cutback-depth', p.frameworkCutbackMm, 'mm'],
    ['slider-cavity-depth', 'val-cavity-depth', p.cavityDepthMm, 'mm'],
    ['slider-inlay-g1', 'val-inlay-g1', p.inlayG1Smooth, ''],
    ['slider-prox-box', 'val-prox-box', p.proximalBoxMm, 'mm'],
    ['slider-cusp-thick', 'val-cusp-thick', p.cuspThicknessMm, 'mm'],
    ['slider-screw-radius', 'val-screw-radius', p.screwHeadRadiusMm, 'mm'],
    ['slider-screw-tol', 'val-screw-tol', p.screwMillingTolMm, 'mm'],
    ['slider-emergence-concavity', 'val-emergence-concavity', p.emergenceConcavityMm, 'mm'],
    ['slider-tibase-depth', 'val-tibase-depth', p.tiBaseDepthMm, 'mm'],
    ['slider-boolean-offset', 'val-boolean-offset', p.booleanCutOffset, 'mm'],
    ['slider-mass-radius', 'val-mass-radius', state.massBrushRadiusMm, 'mm'],
    ['slider-mass-strength', 'val-mass-strength', state.massBrushStrengthMm, 'mm']
  ];

  rows.forEach(([sId, vId, val, unit]) => {
    const s = document.getElementById(sId);
    const v = document.getElementById(vId);
    if (s) s.value = String(val);
    if (v) v.textContent = formatParamValue(val, unit);
  });
}
