/* ==========================================================================
   Inlay & Onlay Module — Cavity Intaglio, G1 Occlusal Patch, Class II Box
   & Cusp Coverage Hood with Clinical Thickness Warning
   ========================================================================== */

import { DESIGN_STATE } from '../core/state.js';
import { getMaterialPreset } from '../core/materials.js';
import { bindParamSlider } from '../core/params.js';
import { camera } from '../core/camera.js';
import { MARGIN_STATE } from './margin.js';
import { buildInlayOnlayGeometry } from '../../scan/bridge_inlay.js';

export function buildInlayUnitGeometry(unit) {
  const p = DESIGN_STATE.params;
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
  const matPreset = getMaterialPreset(DESIGN_STATE.materialId);

  return buildInlayOnlayGeometry({
    fdi: unit.fdi,
    controlPoints: unit.controlPoints,
    insertionAxis: DESIGN_STATE.customInsertionAxis || unit.insertionAxis,
    cameraPos: camera.position,
    cavityDepthMm: p.cavityDepthMm,
    cementGapMm: p.cementGap,
    occlusalG1Smooth: p.inlayG1Smooth,
    proximalBoxMm: p.proximalBoxMm,
    cuspCoverageEnabled: p.cuspCoverageEnabled,
    cuspThicknessMm: p.cuspThicknessMm,
    minRequiredCuspMm: matPreset.minCuspMm || 0.70,
    mmScale: mm,
    baseColorHex: matPreset.color
  });
}

export function bindInlayTabControls(onRebuild) {
  bindParamSlider('slider-cavity-depth', 'val-cavity-depth', DESIGN_STATE.params, 'cavityDepthMm', 'mm', onRebuild);
  bindParamSlider('slider-inlay-g1', 'val-inlay-g1', DESIGN_STATE.params, 'inlayG1Smooth', '', onRebuild);
  bindParamSlider('slider-prox-box', 'val-prox-box', DESIGN_STATE.params, 'proximalBoxMm', 'mm', onRebuild);
  bindParamSlider('slider-cusp-thick', 'val-cusp-thick', DESIGN_STATE.params, 'cuspThicknessMm', 'mm', onRebuild);

  const btnCusp = document.getElementById('btn-toggle-cusp-coverage');
  btnCusp?.addEventListener('click', () => {
    DESIGN_STATE.params.cuspCoverageEnabled = !DESIGN_STATE.params.cuspCoverageEnabled;
    btnCusp.classList.toggle('active', DESIGN_STATE.params.cuspCoverageEnabled);
    btnCusp.textContent = DESIGN_STATE.params.cuspCoverageEnabled
      ? '🛡️ Onlay Cusp Cap: ON'
      : '🧩 Inlay Only (Tap for Onlay Cusp Cap)';
    onRebuild();
  });
}
