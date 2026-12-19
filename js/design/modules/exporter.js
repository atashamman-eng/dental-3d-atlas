/* ==========================================================================
   Step 7: Final QC Summary & Winding-Safe Manufacturing Exporter (v65.1)
   ========================================================================== */

import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { DESIGN_STATE, getActiveLibrary, showHintBanner, showToast } from '../core/state.js';
import { getMaterialPreset } from '../core/materials.js';
import { restorationsRoot } from '../core/camera.js';
import { MARGIN_STATE } from './margin.js';

const gltfExporter = new GLTFExporter();

function triggerBlobDownload(blob, filename) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = filename;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 4000);
}

function buildSafeBaseFilename() {
  const safeCase = (DESIGN_STATE.caseName || 'DentalCAD').replace(/[^a-zA-Z0-9_-]/g, '_');
  const fdiNum = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi || 16;
  return `${safeCase}_FDI_${fdiNum}_${DESIGN_STATE.materialId}`;
}

export function refreshExportQcSummary() {
  const el = document.getElementById('export-qc-summary');
  if (!el) return;

  let tris = 0;
  let meshCount = 0;
  let adaptedCount = 0;
  let thickCount = 0;
  let hollowCount = 0;

  restorationsRoot.traverse(obj => {
    if (obj.isMesh && obj.geometry?.attributes?.position) {
      meshCount++;
      const g = obj.geometry;
      tris += g.index ? Math.floor(g.index.count / 3) : Math.floor(g.attributes.position.count / 3);
      if (obj.userData?.adapted) adaptedCount++;
      if (obj.userData?.thicknessChecked) thickCount++;
      if (obj.userData?.hollowMerged) hollowCount++;
    }
  });

  if (meshCount === 0) {
    el.innerHTML = '⚠️ No restoration placed yet. Go back to <b>Anatomy</b> step to place and adapt your tooth.';
    return;
  }

  const mat = getMaterialPreset(DESIGN_STATE.materialId);
  const lib = getActiveLibrary();
  const badges = [
    adaptedCount > 0 ? '✅ Margin' : '⚠️ Margin',
    thickCount > 0 ? '🛡️ Min Thick' : '○ Thick',
    hollowCount > 0 ? '✨ Hollow Merged' : '○ Solid Shell'
  ].join(' • ');

  el.innerHTML =
    `<b>Units Ready:</b> ${meshCount} mesh(es) • <b>${tris.toLocaleString()} Triangles</b><br/>` +
    `<b>QC Checks:</b> ${badges}<br/>` +
    `<b>Material:</b> ${mat.name} (Gap ${Math.round(DESIGN_STATE.params.cementGap * 1000)}µm • Seal ${DESIGN_STATE.params.borderWidth.toFixed(2)}mm • ${lib.name.split('(')[0].trim()})`;
}

export function exportRestorationSTL() {
  if (restorationsRoot.children.length === 0) {
    showHintBanner('⚠️ Place a restoration before exporting STL!', true, 2400);
    return;
  }

  let totalTriangles = 0;
  const meshList = [];
  restorationsRoot.updateMatrixWorld(true);
  restorationsRoot.traverse(obj => {
    if (obj.isMesh && obj.geometry?.attributes?.position) {
      const g = obj.geometry;
      totalTriangles += g.index ? Math.floor(g.index.count / 3) : Math.floor(g.attributes.position.count / 3);
      meshList.push(obj);
    }
  });

  const arrayBuffer = new ArrayBuffer(84 + totalTriangles * 50);
  const view = new DataView(arrayBuffer);

  const headerStr = `DentalCAD ${DESIGN_STATE.materialId.toUpperCase()} - ${DESIGN_STATE.caseName}`;
  for (let i = 0; i < 80; i++) view.setUint8(i, i < headerStr.length ? headerStr.charCodeAt(i) : 0);
  view.setUint32(80, totalTriangles, true);

  let offset = 84;
  const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
  const cb = new THREE.Vector3(), ab = new THREE.Vector3();

  meshList.forEach(mesh => {
    const g = mesh.geometry;
    const pos = g.attributes.position;
    const idx = g.index;
    const matWorld = mesh.matrixWorld;
    const flipWinding = matWorld.determinant() < 0;
    const count = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);

    for (let t = 0; t < count; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + (flipWinding ? 2 : 1)) : t * 3 + (flipWinding ? 2 : 1);
      const i2 = idx ? idx.getX(t * 3 + (flipWinding ? 1 : 2)) : t * 3 + (flipWinding ? 1 : 2);

      vA.fromBufferAttribute(pos, i0).applyMatrix4(matWorld);
      vB.fromBufferAttribute(pos, i1).applyMatrix4(matWorld);
      vC.fromBufferAttribute(pos, i2).applyMatrix4(matWorld);

      cb.subVectors(vC, vB);
      ab.subVectors(vA, vB);
      cb.cross(ab).normalize();

      view.setFloat32(offset, cb.x, true); offset += 4;
      view.setFloat32(offset, cb.y, true); offset += 4;
      view.setFloat32(offset, cb.z, true); offset += 4;

      view.setFloat32(offset, vA.x, true); offset += 4;
      view.setFloat32(offset, vA.y, true); offset += 4;
      view.setFloat32(offset, vA.z, true); offset += 4;

      view.setFloat32(offset, vB.x, true); offset += 4;
      view.setFloat32(offset, vB.y, true); offset += 4;
      view.setFloat32(offset, vB.z, true); offset += 4;

      view.setFloat32(offset, vC.x, true); offset += 4;
      view.setFloat32(offset, vC.y, true); offset += 4;
      view.setFloat32(offset, vC.z, true); offset += 4;

      view.setUint16(offset, 0, true); offset += 2;
    }
  });

  const filename = `${buildSafeBaseFilename()}.stl`;
  triggerBlobDownload(new Blob([arrayBuffer], { type: 'application/octet-stream' }), filename);
  showHintBanner(`💾 <b>${filename}</b> (${totalTriangles.toLocaleString()} Tris) exported!`, true, 3400);
}

export function exportRestorationGLB() {
  if (restorationsRoot.children.length === 0) {
    showHintBanner('⚠️ Place a restoration before exporting GLB!', true, 2400);
    return;
  }

  const expGroup = new THREE.Group();
  restorationsRoot.updateMatrixWorld(true);
  restorationsRoot.traverse(obj => {
    if (obj.isMesh && obj.geometry) {
      const clonedGeo = obj.geometry.clone();
      clonedGeo.applyMatrix4(obj.matrixWorld);
      if (obj.matrixWorld.determinant() < 0 && clonedGeo.index) {
        const arr = clonedGeo.index.array;
        for (let i = 0; i < arr.length; i += 3) {
          const tmp = arr[i + 1]; arr[i + 1] = arr[i + 2]; arr[i + 2] = tmp;
        }
      }
      expGroup.add(new THREE.Mesh(clonedGeo, new THREE.MeshStandardMaterial()));
    }
  });

  gltfExporter.parse(
    expGroup,
    (result) => {
      const filename = `${buildSafeBaseFilename()}.glb`;
      triggerBlobDownload(new Blob([result], { type: 'model/gltf-binary' }), filename);
      showToast(`📦 Exported ${filename}`);
    },
    () => showToast('❌ GLB export failed'),
    { binary: true }
  );
}

export function exportCaseJSON() {
  const payload = {
    caseName: DESIGN_STATE.caseName,
    timestamp: new Date().toISOString(),
    restorationMode: DESIGN_STATE.restorationMode,
    materialId: DESIGN_STATE.materialId,
    libraryId: DESIGN_STATE.selectedLibId,
    orderTeeth: DESIGN_STATE.orderTeeth,
    bridgeLinks: Array.from(DESIGN_STATE.bridgeLinks),
    parameters: DESIGN_STATE.params
  };

  const filename = `${buildSafeBaseFilename()}_Order.json`;
  triggerBlobDownload(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), filename);
  showToast(`🧾 Exported ${filename}`);
}

export function bindExportControls() {
  document.getElementById('btn-export-stl-all')?.addEventListener('click', exportRestorationSTL);
  document.getElementById('btn-export-glb')?.addEventListener('click', exportRestorationGLB);
  document.getElementById('btn-export-json')?.addEventListener('click', exportCaseJSON);
}
