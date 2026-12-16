/* ==========================================================================
   Implant Restoration Module — Screw-Retained Crown, Custom Abutment,
   S-Shape Emergence Profile & Watertight Screw Access Channel
   ========================================================================== */

import { DESIGN_STATE } from '../core/state.js';
import { bindParamSlider } from '../core/params.js';
import { buildCrownUnitGeometry } from './crown.js';
import { runIcpScanbodyRegistration } from './scanbody_icp.js';

export async function buildImplantUnitGeometry(unit, antagData = null) {
  return await buildCrownUnitGeometry(unit, {
    forcedAxis: DESIGN_STATE.customInsertionAxis || unit.insertionAxis || null,
    frameworkCutbackMm: 0,
    antagData,
    isImplantMode: true
  });
}

export function bindImplantTabControls({ onRebuild, onModeSwitch }) {
  document.getElementById('btn-icp-scanbody-match')?.addEventListener('click', () => {
    if (DESIGN_STATE.restorationMode !== 'implant') {
      onModeSwitch('implant');
    }
    runIcpScanbodyRegistration(onRebuild);
  });

  bindParamSlider('slider-screw-radius', 'val-screw-radius', DESIGN_STATE.params, 'screwHeadRadiusMm', 'mm', onRebuild);
  bindParamSlider('slider-screw-tol', 'val-screw-tol', DESIGN_STATE.params, 'screwMillingTolMm', 'mm', onRebuild);
  bindParamSlider('slider-emergence-concavity', 'val-emergence-concavity', DESIGN_STATE.params, 'emergenceConcavityMm', 'mm', onRebuild);
  bindParamSlider('slider-tibase-depth', 'val-tibase-depth', DESIGN_STATE.params, 'tiBaseDepthMm', 'mm', onRebuild);

  const btnScrew = document.getElementById('btn-toggle-screw-channel');
  btnScrew?.addEventListener('click', () => {
    DESIGN_STATE.params.screwChannelEnabled = !DESIGN_STATE.params.screwChannelEnabled;
    btnScrew.classList.toggle('active', DESIGN_STATE.params.screwChannelEnabled);
    btnScrew.textContent = DESIGN_STATE.params.screwChannelEnabled
      ? '🕳️ Screw Hole: ON'
      : '🕳️ Screw Hole: OFF';
    if (DESIGN_STATE.restorationMode !== 'implant') onModeSwitch('implant');
    else onRebuild();
  });

  const btnType = document.getElementById('btn-implant-type-switch');
  btnType?.addEventListener('click', () => {
    DESIGN_STATE.implantSubType = DESIGN_STATE.implantSubType === 'screw_crown'
      ? 'custom_abutment'
      : 'screw_crown';
    btnType.classList.toggle('active', DESIGN_STATE.implantSubType === 'custom_abutment');
    btnType.textContent = DESIGN_STATE.implantSubType === 'screw_crown'
      ? '🔩 Screw Crown'
      : '🔩 Custom Abutment';
    if (DESIGN_STATE.restorationMode !== 'implant') onModeSwitch('implant');
    else onRebuild();
  });
}
