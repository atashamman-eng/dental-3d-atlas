/* ==========================================================================
   Step 7: Rust/WASM Structural QC Gates, Solo View & 1:1 mm Export (v69)
   - Runs real DentCraft Rust/WASM `qc_check_mesh` (Watertight, Manifold,
     Consistent Orientation, Open Loops, Signed Volume mm³ & Min Thickness)
   - Auto-merges hollow watertight solid before STL/GLB export if needed
   - Exports exact 1:1 millimeter binary STL, GLB & Lab Order JSON w/ QC report
   ========================================================================== */

import * as THREE from 'three';
import { STLExporter } from 'three/addons/exporters/STLExporter.js';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import {
  DESIGN_STATE,
  getActiveLibrary,
  showHintBanner,
  showToast
} from '../core/state.js';
import {
  scene,
  restorationsRoot,
  axisAnalysisRoot,
  requestRender
} from '../core/camera.js';
import { getPrepMesh, getAntagonistMeshes } from '../core/loader.js';
import { MARGIN_STATE } from './margin.js';
import {
  getActiveCrownMesh,
  getAllCrownMeshes,
  enforceMinimumCrownThickness,
  mergeHollowCrownWithIntaglio,
  detachCrownGizmo
} from './crown.js';
import {
  qcCheckMeshWasm,
  getWasmRuntimeMode
} from '../wasm/wasm_client.js';

let isSoloMode = false;
let lastQcReport = null; // { fdi, pass, is_closed, is_oriented, non_manifold_edges, open_boundary_loops, signed_volume_mm3, triangles, ... }
let qcReqSeq = 0;

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  a.rel = 'noopener';
  document.body.appendChild(a);
  a.click();
  setTimeout(() => {
    a.remove();
    URL.revokeObjectURL(url);
  }, 1500);
}

function getSafeCaseName() {
  const raw = document.getElementById('db-case-name')?.value || DESIGN_STATE.caseName || 'Case_001';
  return raw.trim().replace(/[^\w\-]+/g, '_') || 'Case_001';
}

function countTotalTriangles(meshes) {
  let total = 0;
  for (let i = 0; i < meshes.length; i++) {
    const geo = meshes[i]?.geometry;
    if (!geo) continue;
    total += geo.index
      ? Math.floor(geo.index.count / 3)
      : Math.floor((geo.attributes?.position?.count || 0) / 3);
  }
  return total;
}

/**
 * Runs exact Rust/WASM structural QC gates on the active crown mesh and updates
 * both the top `#qc-status-bar` and Step 7 `#export-qc-summary`.
 */
export async function runExportQCCheck(showBanner = false) {
  const mesh = getActiveCrownMesh();
  if (!mesh) {
    lastQcReport = null;
    updateExportQCSummary();
    return null;
  }

  const token = ++qcReqSeq;
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;

  try {
    const qc = await qcCheckMeshWasm(mesh, mm);
    if (token !== qcReqSeq) return lastQcReport;

    if (qc?.ok) {
      lastQcReport = {
        ...qc,
        fdi: mesh.userData?.fdi || MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi,
        wasmSolid: Boolean(mesh.userData?.wasmSolidReady),
        minThicknessMm: Number.isFinite(mesh.userData?.wasmMeta?.min_thickness)
          ? Number(mesh.userData.wasmMeta.min_thickness)
          : null
      };
      updateExportQCSummary();

      if (showBanner) {
        if (lastQcReport.pass) {
          showHintBanner(
            `✅ <b>QC PASS (Watertight &amp; Manifold)</b> — Vol ${lastQcReport.signed_volume_mm3.toFixed(1)} mm³ • ${lastQcReport.triangles.toLocaleString()} tris`,
            true,
            3400
          );
        } else {
          showHintBanner(
            `⚠️ <b>QC Warning:</b> Open loops: ${lastQcReport.open_boundary_loops}, Non-manifold: ${lastQcReport.non_manifold_edges} — tap <b>Merge Hollow</b>`,
            true,
            3600
          );
        }
      }
      return lastQcReport;
    }
  } catch (err) {
    console.warn('[QC WASM] Check failed:', err);
  }

  updateExportQCSummary();
  return null;
}

export function updateExportQCSummary() {
  const meshes = getAllCrownMeshes();
  const active = getActiveCrownMesh();
  const summaryEl = document.getElementById('export-qc-summary');
  const qcBarEl = document.getElementById('qc-status-bar');

  const fdi = active?.userData?.fdi || MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  const hasMargin = Boolean(
    (fdi && MARGIN_STATE.savedMargins.get(fdi)?.controlPoints?.length >= 3) ||
    MARGIN_STATE.controlPoints?.length >= 3
  );
  const isThickOk = Boolean(active?.userData?.thicknessChecked);
  const isHollow = Boolean(active?.userData?.hollowMerged);
  const qcMatches = Boolean(lastQcReport && lastQcReport.fdi === fdi && active);
  const isWatertight = qcMatches ? Boolean(lastQcReport.is_closed && lastQcReport.open_boundary_loops === 0) : false;
  const isManifold = qcMatches ? Boolean(lastQcReport.non_manifold_edges === 0 && lastQcReport.is_oriented) : false;

  const minThickVal = qcMatches && lastQcReport.minThicknessMm !== null
    ? ` (${lastQcReport.minThicknessMm.toFixed(2)}mm)`
    : '';

  if (qcBarEl) {
    const engineMode = getWasmRuntimeMode();
    const engineTag = engineMode === 'worker' || engineMode === 'direct' ? '🦀 WASM' : 'JS';
    const wtBadge = isHollow
      ? (qcMatches ? (isWatertight && isManifold ? '✅ Watertight' : '⚠️ Check Shell') : '⏳ QC')
      : '○ Hollow';
    qcBarEl.innerHTML =
      `<span>${hasMargin ? '✅' : '○'} Margin</span>` +
      `<span>${isThickOk ? '✅' : '○'} Thick${minThickVal}</span>` +
      `<span>${wtBadge}</span>` +
      `<span style="opacity:0.85;">${engineTag}</span>`;
  }

  if (!summaryEl) return;

  if (meshes.length === 0) {
    summaryEl.innerHTML = 'No restorations built yet — place a tooth in <b>Step 4 (Anatomy)</b> and tap <b>Merge Hollow</b>.';
    return;
  }

  const tris = countTotalTriangles(meshes);
  const lib = getActiveLibrary();
  const gapUm = Math.round((Number(DESIGN_STATE.params?.cementGap ?? 0.05)) * 1000);
  const sealMm = Number(DESIGN_STATE.params?.borderWidth ?? 1.00).toFixed(2);
  const matName = DESIGN_STATE.materialName || DESIGN_STATE.selectedMaterial || 'Zirconia Multilayer';

  const solidBadge = isHollow
    ? (qcMatches
      ? (lastQcReport.pass
        ? `✅ Watertight (${lastQcReport.signed_volume_mm3.toFixed(0)}mm³)`
        : `⚠️ Open(${lastQcReport.open_boundary_loops})/NM(${lastQcReport.non_manifold_edges})`)
      : '✅ Solid Shell')
    : '○ Solid Shell';

  const engineSuffix = active?.userData?.wasmSolidReady ? ' • 🦀 Rust/WASM' : '';

  summaryEl.innerHTML =
    `<div><b>Units Ready:</b> ${meshes.length} mesh(es) • ${tris.toLocaleString()} Triangles${engineSuffix}</div>` +
    `<div><b>QC Checks:</b> ${hasMargin ? '✅' : '○'} Margin • ${isThickOk ? '✅' : '○'} Thick${minThickVal} • ${solidBadge}</div>` +
    `<div><b>Material:</b> ${matName} (Gap ${gapUm}µm • Seal ${sealMm}mm • ${lib?.name?.split('(')[0]?.trim() || 'Library'})</div>`;
}

/**
 * Toggles Solo Restoration inspection mode (hides Prep, Antagonist & margin guides
 * so the designer can inspect the intaglio cavity and emergence collar from underneath).
 */
export function toggleSoloCrownView(forceState = null) {
  isSoloMode = forceState !== null ? Boolean(forceState) : !isSoloMode;

  const prep = getPrepMesh() || DESIGN_STATE.prepMesh;
  if (prep) prep.visible = !isSoloMode;

  const antags = getAntagonistMeshes() || [];
  antags.forEach(m => { if (m) m.visible = !isSoloMode; });
  if (DESIGN_STATE.antagMesh) DESIGN_STATE.antagMesh.visible = !isSoloMode;

  if (axisAnalysisRoot) axisAnalysisRoot.visible = !isSoloMode;

  // Hide margin lines / helper groups while keeping lights & restorationsRoot visible
  scene.children.forEach((child) => {
    if (!child || child === restorationsRoot || child.isLight || child.isCamera) return;
    if (child.name && /margin|guide|probe|neighbour|preview/i.test(child.name)) {
      child.visible = !isSoloMode;
    }
  });

  if (isSoloMode) {
    detachCrownGizmo();
  }

  const btnStep7 = document.getElementById('btn-solo-crown');
  if (btnStep7) {
    btnStep7.classList.toggle('active', isSoloMode);
    btnStep7.textContent = isSoloMode ? '🦷 Show Scene' : '👑 Solo View';
  }
  const btnLayer = document.getElementById('layer-solo-crown');
  if (btnLayer) {
    btnLayer.classList.toggle('active', isSoloMode);
    btnLayer.textContent = isSoloMode
      ? '🦷 Show All Scans & Margin'
      : '👑 Solo Restoration (Hide All Scans)';
  }

  requestRender();
  return isSoloMode;
}

function buildNormalizedExportGroup(meshes) {
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
  const inv = 1.0 / (mm || 1.0);
  const group = new THREE.Group();
  const disposables = [];

  for (let i = 0; i < meshes.length; i++) {
    const src = meshes[i];
    if (!src?.geometry?.attributes?.position) continue;
    src.updateMatrixWorld(true);

    const g = src.geometry.clone();
    g.applyMatrix4(src.matrixWorld);
    if (Math.abs(inv - 1.0) > 1e-4) {
      g.scale(inv, inv, inv);
    }
    if (g.attributes.color) g.deleteAttribute('color');
    g.computeVertexNormals();

    const mat = new THREE.MeshStandardMaterial({ color: 0xf4f1ea, roughness: 0.35 });
    const clone = new THREE.Mesh(g, mat);
    clone.name = src.name || `Restoration_${i + 1}`;
    group.add(clone);
    disposables.push(g, mat);
  }

  return {
    group,
    dispose: () => disposables.forEach(d => d?.dispose?.())
  };
}

export async function exportAllRestorationsSTL() {
  const meshes = getAllCrownMeshes();
  if (meshes.length === 0) {
    showHintBanner('⚠️ No crown built yet — design a crown first!', true, 2400);
    return false;
  }

  const active = getActiveCrownMesh();
  if (active && !active.userData?.hollowMerged) {
    showHintBanner('⏳ Merging watertight hollow crown (Rust/WASM) before STL export...', true, 2500);
    await mergeHollowCrownWithIntaglio(false);
  }

  const qc = await runExportQCCheck(false);
  const { group, dispose } = buildNormalizedExportGroup(getAllCrownMeshes());

  try {
    const exporter = new STLExporter();
    const binary = exporter.parse(group, { binary: true });
    const blob = new Blob([binary], { type: 'application/octet-stream' });
    const fdi = active?.userData?.fdi || 'ALL';
    const fname = `${getSafeCaseName()}_#${fdi}_Crown.stl`;
    triggerBlobDownload(blob, fname);

    if (qc?.ok && !qc.pass) {
      showHintBanner(
        `💾 Exported <b>${fname}</b> (⚠️ Open loops: ${qc.open_boundary_loops}, NM: ${qc.non_manifold_edges})`,
        true,
        4000
      );
    } else {
      const volTxt = qc?.ok ? ` • Watertight ${qc.signed_volume_mm3.toFixed(1)}mm³` : '';
      showToast(`💾 Exported ${fname}${volTxt}`);
    }
    return true;
  } catch (err) {
    console.error('[Export STL] Error:', err);
    showHintBanner(`❌ STL Export failed: ${err?.message || err}`, true, 3200);
    return false;
  } finally {
    dispose();
  }
}

export async function exportAllRestorationsGLB() {
  const meshes = getAllCrownMeshes();
  if (meshes.length === 0) {
    showHintBanner('⚠️ No crown built yet — design a crown first!', true, 2400);
    return false;
  }

  const active = getActiveCrownMesh();
  if (active && !active.userData?.hollowMerged) {
    await mergeHollowCrownWithIntaglio(false);
    await runExportQCCheck(false);
  }

  const { group, dispose } = buildNormalizedExportGroup(getAllCrownMeshes());
  const exporter = new GLTFExporter();

  return new Promise((resolve) => {
    exporter.parse(
      group,
      (glb) => {
        try {
          const blob = new Blob([glb], { type: 'model/gltf-binary' });
          const fdi = active?.userData?.fdi || 'ALL';
          const fname = `${getSafeCaseName()}_#${fdi}_Crown.glb`;
          triggerBlobDownload(blob, fname);
          showToast(`📦 Exported ${fname}`);
          resolve(true);
        } finally {
          dispose();
        }
      },
      (err) => {
        dispose();
        console.error('[Export GLB] Error:', err);
        showHintBanner(`❌ GLB Export failed: ${err?.message || err}`, true, 3200);
        resolve(false);
      },
      { binary: true }
    );
  });
}

export async function exportLabOrderJSON() {
  const active = getActiveCrownMesh();
  if (active && !lastQcReport) {
    await runExportQCCheck(false);
  }

  const lib = getActiveLibrary();
  const payload = {
    schema: 'DentalCAD.LabOrder.v69',
    exportedAt: new Date().toISOString(),
    caseName: getSafeCaseName(),
    engine: {
      geometryCore: 'DentCraft Rust/WASM (f64 CDT + C1 Kernels)',
      runtimeMode: getWasmRuntimeMode()
    },
    orderTeeth: DESIGN_STATE.orderTeeth || {},
    library: lib ? { id: lib.id, name: lib.name } : null,
    clinicalParams: { ...(DESIGN_STATE.params || {}) },
    qcReport: lastQcReport || null
  };

  const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
  const fname = `${getSafeCaseName()}_LabOrder.json`;
  triggerBlobDownload(blob, fname);
  showToast(`🧾 Exported ${fname}`);
  return true;
}

export function bindExportControls() {
  document.getElementById('btn-enforce-thickness')?.addEventListener('click', async () => {
    enforceMinimumCrownThickness(true);
    await runExportQCCheck(false);
  });

  document.getElementById('btn-merge-hollow')?.addEventListener('click', async () => {
    const ok = await mergeHollowCrownWithIntaglio(true);
    if (ok) {
      await runExportQCCheck(true);
    } else {
      updateExportQCSummary();
    }
  });

  document.getElementById('btn-solo-crown')?.addEventListener('click', () => {
    toggleSoloCrownView();
  });

  document.getElementById('layer-solo-crown')?.addEventListener('click', () => {
    toggleSoloCrownView();
  });

  document.getElementById('btn-export-stl-all')?.addEventListener('click', () => {
    exportAllRestorationsSTL();
  });

  document.getElementById('btn-export-glb')?.addEventListener('click', () => {
    exportAllRestorationsGLB();
  });

  document.getElementById('btn-export-json')?.addEventListener('click', () => {
    exportLabOrderJSON();
  });

  updateExportQCSummary();
}

// Compatibility aliases so existing `main.js` imports never break
export const bindExporterControls = bindExportControls;
export const refreshExportSummary = updateExportQCSummary;
export const updateQCBar = updateExportQCSummary;
export const exportAllSTL = exportAllRestorationsSTL;
export const exportSTL = exportAllRestorationsSTL;
export const exportGLB = exportAllRestorationsGLB;
export const exportOrderJSON = exportLabOrderJSON;
export const setSoloCrownView = toggleSoloCrownView;
