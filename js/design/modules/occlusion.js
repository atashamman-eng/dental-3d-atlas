/* ==========================================================================
   Occlusion Analysis, Auto-Cut Intersections, Cross-Section Slicer & QC Bar
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE, getActiveClipPlanes, showHintBanner } from '../core/state.js';
import { bindParamSlider } from '../core/params.js';
import { restorationsRoot, requestRender } from '../core/camera.js';
import { getAntagonistMeshes, updateScanClipping } from '../core/loader.js';
import { MARGIN_STATE } from './margin.js';
import { updateBridgeAreaBadge } from './bridge.js';

/**
 * Extracts nearby opposing/antagonist surface points around `crownCenter`
 * for real-time Occlusal Contact Heatmap and Boolean Auto-Cut.
 */
export function extractAntagonistSamplePoints(crownCenter, occlusalHeightMm) {
  const antagonistMeshes = getAntagonistMeshes() || [];
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
  const samplePts = [];
  const searchRadSq = (11.0 * mm) ** 2;
  const vTemp = new THREE.Vector3();

  antagonistMeshes.forEach(m => {
    if (!m || !m.geometry?.attributes?.position) return;
    m.updateMatrixWorld(true);
    const pos = m.geometry.attributes.position;
    const stride = Math.max(1, Math.floor(pos.count / 2400));
    for (let i = 0; i < pos.count; i += stride) {
      vTemp.fromBufferAttribute(pos, i).applyMatrix4(m.matrixWorld);
      if (vTemp.distanceToSquared(crownCenter) <= searchRadSq) {
        samplePts.push(vTemp.clone());
      }
    }
  });

  return {
    points: samplePts,
    virtualOcclusalCeilingH: (occlusalHeightMm + 0.22) * mm
  };
}

/**
 * Updates the live QC Gates status bar above the CAD dock
 * (Watertight, 2-Manifold, Margin Fit µm, Wall Thickness / Connector Area).
 */
export function updateQcStatusBar(qcReport, thinVertexCount = 0, connectorInfo = null) {
  const barEl = document.getElementById('qc-status-bar');
  if (!barEl) return;

  if (!qcReport) {
    barEl.classList.remove('visible');
    return;
  }

  const wtPill = qcReport.watertight
    ? '<span class="qc-pill pass">✅ Watertight</span>'
    : `<span class="qc-pill warn">⚠️ Open(${qcReport.openEdges})</span>`;
  const mfPill = qcReport.manifold
    ? '<span class="qc-pill pass">✅ 2-Manifold</span>'
    : `<span class="qc-pill warn">⚠️ Non-Mf(${qcReport.nonManifoldEdges})</span>`;

  const mgUm = Number.isFinite(qcReport.marginFitMaxUm) ? qcReport.marginFitMaxUm : 0;
  const mgPill = mgUm <= 20.0
    ? `<span class="qc-pill pass">✅ Fit ${mgUm.toFixed(1)}µm</span>`
    : `<span class="qc-pill warn">⚠️ Fit ${mgUm.toFixed(0)}µm</span>`;

  let extraPill = thinVertexCount === 0
    ? '<span class="qc-pill pass">✅ Thick OK</span>'
    : `<span class="qc-pill fail">🔴 Thin(${thinVertexCount})</span>`;

  if (DESIGN_STATE.restorationMode === 'multi' && connectorInfo) {
    extraPill = connectorInfo.passed
      ? `<span class="qc-pill pass">✅ Conn ${connectorInfo.areaMm2.toFixed(1)}mm²</span>`
      : `<span class="qc-pill fail">🔴 Conn ${connectorInfo.areaMm2.toFixed(1)}&lt;${connectorInfo.requiredAreaMm2}mm²</span>`;
  }

  barEl.innerHTML = `${wtPill}${mfPill}${mgPill}${extraPill}`;
  barEl.classList.add('visible');
  updateBridgeAreaBadge(connectorInfo);
}

/**
 * Applies the active X / Y / Z clipping plane across all scans and restorations.
 */
export function applyClippingPlane() {
  const s = DESIGN_STATE.clipFlip;
  const pos = DESIGN_STATE.clipPos;

  if (DESIGN_STATE.clipAxis === 'x') {
    DESIGN_STATE.clipPlane.set(new THREE.Vector3(-s, 0, 0), pos * s);
  } else if (DESIGN_STATE.clipAxis === 'y') {
    DESIGN_STATE.clipPlane.set(new THREE.Vector3(0, -s, 0), pos * s);
  } else if (DESIGN_STATE.clipAxis === 'z') {
    DESIGN_STATE.clipPlane.set(new THREE.Vector3(0, 0, -s), pos * s);
  }

  const planes = getActiveClipPlanes();
  restorationsRoot.traverse(c => {
    if (c.isMesh && c.material) {
      c.material.clippingPlanes = planes;
      c.material.needsUpdate = true;
    }
  });
  updateScanClipping();
  requestRender();
}

export function bindOcclusionAndSlicerControls({ onRebuild }) {
  const btnHeatmap = document.getElementById('btn-toggle-heatmap');
  btnHeatmap?.addEventListener('click', () => {
    DESIGN_STATE.heatmapEnabled = !DESIGN_STATE.heatmapEnabled;
    btnHeatmap.classList.toggle('active', DESIGN_STATE.heatmapEnabled);
    onRebuild();
    showHintBanner(
      DESIGN_STATE.heatmapEnabled ? '🔥 <b>Occlusal Contact Heatmap ON</b>' : '🌡 Occlusal Heatmap OFF',
      true,
      2000
    );
  });

  const btnAutoCut = document.getElementById('btn-auto-cut-occl');
  btnAutoCut?.addEventListener('click', () => {
    DESIGN_STATE.autoCutIntersections = !DESIGN_STATE.autoCutIntersections;
    btnAutoCut.classList.toggle('active', DESIGN_STATE.autoCutIntersections);
    onRebuild();
    showHintBanner(
      DESIGN_STATE.autoCutIntersections
        ? `✂️ <b>Auto-Cut Intersections ON</b> (Clearance: ${DESIGN_STATE.params.booleanCutOffset.toFixed(2)} mm)`
        : '✂️ Auto-Cut Intersections OFF',
      true,
      2600
    );
  });

  bindParamSlider('slider-boolean-offset', 'val-boolean-offset', DESIGN_STATE.params, 'booleanCutOffset', 'mm', onRebuild);

  // Cross-Section Slicer
  document.querySelectorAll('#tab-qc [data-clip]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#tab-qc [data-clip]').forEach(b => b.classList.remove('active'));
      btn.classList.add('active');
      DESIGN_STATE.clipAxis = btn.dataset.clip || 'off';
      applyClippingPlane();
    });
  });

  document.getElementById('clip-pos')?.addEventListener('input', (e) => {
    DESIGN_STATE.clipPos = parseFloat(e.target.value);
    const valEl = document.getElementById('val-clip-pos');
    if (valEl) valEl.textContent = `${DESIGN_STATE.clipPos.toFixed(1)} mm`;
    if (DESIGN_STATE.clipAxis !== 'off') applyClippingPlane();
  });

  document.getElementById('btn-flip-clip')?.addEventListener('click', () => {
    DESIGN_STATE.clipFlip *= -1;
    if (DESIGN_STATE.clipAxis !== 'off') applyClippingPlane();
    showHintBanner('⇄ Flipped slice side', true, 1600);
  });
}
