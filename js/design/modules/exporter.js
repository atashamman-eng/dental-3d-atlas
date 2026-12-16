/* ==========================================================================
   CAD Exporter Module — Watertight Binary .STL, .GLB & Case Order .JSON
   ========================================================================== */

import * as THREE from 'three';
import { GLTFExporter } from 'three/addons/exporters/GLTFExporter.js';
import { DESIGN_STATE, showHintBanner, showToast } from '../core/state.js';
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
  const tagMap = {
    single: 'Crown',
    multi: DESIGN_STATE.params.frameworkCutbackEnabled ? 'Bridge_Framework' : 'Bridge',
    inlay: DESIGN_STATE.params.cuspCoverageEnabled ? 'Onlay' : 'Inlay',
    implant: DESIGN_STATE.implantSubType === 'custom_abutment' ? 'Implant_Abutment' : 'Implant_ScrewCrown'
  };
  return `${safeCase}_${tagMap[DESIGN_STATE.restorationMode] || 'Crown'}_FDI_${fdiNum}_${DESIGN_STATE.materialId}`;
}

/**
 * Exports all generated restoration meshes inside `restorationsRoot` as a single
 * precision Binary STL file with computed facet normals.
 */
export function exportRestorationSTL() {
  if (restorationsRoot.children.length === 0) {
    showHintBanner('⚠️ Build a restoration first before exporting STL!', true, 2600);
    return;
  }

  let totalTriangles = 0;
  const meshList = [];
  restorationsRoot.updateMatrixWorld(true);
  restorationsRoot.traverse(obj => {
    if (obj.isMesh && obj.geometry?.attributes?.position) {
      const g = obj.geometry;
      totalTriangles += g.index
        ? Math.floor(g.index.count / 3)
        : Math.floor(g.attributes.position.count / 3);
      meshList.push(obj);
    }
  });

  if (totalTriangles === 0) {
    showToast('⚠️ No triangles to export.');
    return;
  }

  const arrayBuffer = new ArrayBuffer(84 + totalTriangles * 50);
  const view = new DataView(arrayBuffer);

  const headerStr = `DentalCAD ${DESIGN_STATE.restorationMode.toUpperCase()} - ${DESIGN_STATE.materialId.toUpperCase()}`;
  for (let i = 0; i < 80; i++) {
    view.setUint8(i, i < headerStr.length ? headerStr.charCodeAt(i) : 0);
  }
  view.setUint32(80, totalTriangles, true);

  let offset = 84;
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const cb = new THREE.Vector3();
  const ab = new THREE.Vector3();

  meshList.forEach(mesh => {
    const g = mesh.geometry;
    const pos = g.attributes.position;
    const idx = g.index;
    const matWorld = mesh.matrixWorld;
    const count = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);

    for (let t = 0; t < count; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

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

  const qcTag = DESIGN_STATE.lastQcReport?.watertight ? '✅ Watertight 2-Manifold' : '⚠️ Check QC';
  showHintBanner(`💾 <b>${filename}</b> (${totalTriangles.toLocaleString()} Tris • ${qcTag})`, true, 3600);
}

/**
 * Exports all generated restoration meshes as a binary GLB file.
 */
export function exportRestorationGLB() {
  if (restorationsRoot.children.length === 0) {
    showHintBanner('⚠️ Build a restoration first before exporting GLB!', true, 2600);
    return;
  }

  const expGroup = new THREE.Group();
  restorationsRoot.updateMatrixWorld(true);
  restorationsRoot.traverse(obj => {
    if (obj.isMesh && obj.geometry) {
      const clonedGeo = obj.geometry.clone();
      clonedGeo.applyMatrix4(obj.matrixWorld);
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
    (err) => {
      console.error('GLB export error:', err);
      showToast('❌ GLB export failed');
    },
    { binary: true }
  );
}

/**
 * Exports full case order metadata, FDI units, bridge links, parameters & QC summary as JSON.
 */
export function exportCaseJSON() {
  const payload = {
    caseName: DESIGN_STATE.caseName,
    timestamp: new Date().toISOString(),
    restorationMode: DESIGN_STATE.restorationMode,
    materialId: DESIGN_STATE.materialId,
    libraryId: DESIGN_STATE.selectedLibId,
    orderTeeth: DESIGN_STATE.orderTeeth,
    bridgeLinks: Array.from(DESIGN_STATE.bridgeLinks),
    parameters: DESIGN_STATE.params,
    qc: DESIGN_STATE.lastQcReport,
    connectorQC: DESIGN_STATE.lastConnectorInfo
      ? {
          areaMm2: DESIGN_STATE.lastConnectorInfo.areaMm2,
          requiredAreaMm2: DESIGN_STATE.lastConnectorInfo.requiredAreaMm2,
          passed: DESIGN_STATE.lastConnectorInfo.passed
        }
      : null
  };

  const filename = `${buildSafeBaseFilename()}_Order.json`;
  triggerBlobDownload(new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' }), filename);
  showToast(`🧾 Exported ${filename}`);
}

export function bindExportControls() {
  document.getElementById('btn-export-quick')?.addEventListener('click', exportRestorationSTL);
  document.getElementById('btn-export-stl-all')?.addEventListener('click', exportRestorationSTL);
  document.getElementById('btn-export-glb')?.addEventListener('click', exportRestorationGLB);
  document.getElementById('btn-export-json')?.addEventListener('click', exportCaseJSON);
}
