/* ==========================================================================
   3D Dental Scan Loader (.STL / .PLY / .OBJ / 3Shape .DCM / .GLB / .ZIP)
   & Single-Mesh Welded Clinical Demo Prep Generator
   ========================================================================== */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import {
  SUPPORTED_MESH_EXTS,
  optimizeDentalGeometry,
  parseBufferByExtension,
  extractModelsFromZipBytes,
  readFileAsArrayBuffer
} from '../../scan/parsers.js';
import {
  DESIGN_STATE,
  getActiveClipPlanes,
  showToast,
  setLoading
} from './state.js';
import { buildAdaptiveScanMaterial } from './materials.js';
import {
  scansRoot,
  requestRender,
  fitCameraToActiveScene
} from './camera.js';

const gltfLoader = new GLTFLoader();

export function getPrepMesh() {
  return DESIGN_STATE.prepMesh;
}

export function getAntagonistMeshes() {
  return DESIGN_STATE.antagMesh ? [DESIGN_STATE.antagMesh] : [];
}

export function updateScanMaterials() {
  if (DESIGN_STATE.prepMesh) {
    DESIGN_STATE.prepMesh.material?.dispose();
    DESIGN_STATE.prepMesh.material = buildAdaptiveScanMaterial(DESIGN_STATE, false, DESIGN_STATE.prepHasVertexColors);
    DESIGN_STATE.prepMesh.visible = DESIGN_STATE.prepOpacity > 0.01;
  }
  if (DESIGN_STATE.antagMesh) {
    DESIGN_STATE.antagMesh.material?.dispose();
    DESIGN_STATE.antagMesh.material = buildAdaptiveScanMaterial(DESIGN_STATE, true, DESIGN_STATE.antagHasVertexColors);
    DESIGN_STATE.antagMesh.visible = DESIGN_STATE.antagOpacity > 0.01;
  }
  requestRender();
}

export function setScanOpacity(isAntagonist, val01) {
  if (isAntagonist) DESIGN_STATE.antagOpacity = val01;
  else DESIGN_STATE.prepOpacity = val01;
  updateScanMaterials();
}

export function updateScanClipping() {
  const planes = getActiveClipPlanes();
  [DESIGN_STATE.prepMesh, DESIGN_STATE.antagMesh].forEach(m => {
    if (m && m.material) {
      m.material.clippingPlanes = planes;
      m.material.needsUpdate = true;
    }
  });
  requestRender();
}

function parseGlbBuffer(arrayBuffer) {
  return new Promise((resolve, reject) => {
    gltfLoader.parse(arrayBuffer, '', (gltf) => {
      const geos = [];
      gltf.scene.updateMatrixWorld(true);
      gltf.scene.traverse(c => {
        if (c.isMesh && c.geometry?.attributes?.position) {
          const g = c.geometry.clone();
          g.applyMatrix4(c.matrixWorld);
          geos.push(g);
        }
      });
      if (geos.length === 0) {
        reject(new Error('No 3D mesh found inside GLB'));
        return;
      }
      const clean = geos.map(g => {
        const ni = g.index ? g.toNonIndexed() : g;
        if (ni.attributes.uv) ni.deleteAttribute('uv');
        return ni;
      });
      const merged = clean.length === 1 ? clean[0] : BufferGeometryUtils.mergeGeometries(clean, false);
      resolve(optimizeDentalGeometry(merged));
    }, reject);
  });
}

function normalizePlyColorsIfUint8(geo) {
  const col = geo.attributes?.color;
  if (col && col.array instanceof Uint8Array) {
    const floats = new Float32Array(col.count * 3);
    for (let i = 0; i < col.count * 3; i++) floats[i] = col.array[i] / 255;
    geo.setAttribute('color', new THREE.BufferAttribute(floats, 3));
  }
  return geo;
}

function computeMmScaleFromGeometry(geo) {
  if (!geo.boundingBox) geo.computeBoundingBox();
  const size = geo.boundingBox.getSize(new THREE.Vector3());
  const maxDim = Math.max(size.x, size.y, size.z) || 60;
  if (maxDim >= 18 && maxDim <= 180) return 1.0;
  return maxDim / 65.0;
}

export function mountScanMesh(rawGeometry, isAntagonist, label) {
  const geo = normalizePlyColorsIfUint8(rawGeometry);
  geo.computeBoundingBox();
  const bb = geo.boundingBox;
  const center = bb.getCenter(new THREE.Vector3());
  const size = bb.getSize(new THREE.Vector3());

  if (!isAntagonist) {
    DESIGN_STATE.scanCenterOffset.copy(center);
    DESIGN_STATE.scanNeedsZUp = (size.z < size.y * 0.7 && size.y > size.x * 0.6);

    geo.translate(-center.x, -center.y, -center.z);
    if (DESIGN_STATE.scanNeedsZUp) geo.rotateX(-Math.PI / 2);
    geo.computeBoundingBox();

    if (DESIGN_STATE.prepMesh) {
      scansRoot.remove(DESIGN_STATE.prepMesh);
      DESIGN_STATE.prepMesh.geometry?.dispose();
      DESIGN_STATE.prepMesh.material?.dispose();
    }

    DESIGN_STATE.prepHasVertexColors = Boolean(geo.attributes.color);
    DESIGN_STATE.mmScale = computeMmScaleFromGeometry(geo);

    const mesh = new THREE.Mesh(geo, buildAdaptiveScanMaterial(DESIGN_STATE, false, DESIGN_STATE.prepHasVertexColors));
    mesh.name = 'PrepScanMesh';
    mesh.visible = DESIGN_STATE.prepOpacity > 0.01;
    scansRoot.add(mesh);

    DESIGN_STATE.prepMesh = mesh;
    DESIGN_STATE.prepLabel = label;
    fitCameraToActiveScene();
    showToast(`✅ Prep scan ready: ${label}`);
  } else {
    const off = DESIGN_STATE.prepMesh ? DESIGN_STATE.scanCenterOffset : center;
    geo.translate(-off.x, -off.y, -off.z);
    if (DESIGN_STATE.prepMesh && DESIGN_STATE.scanNeedsZUp) geo.rotateX(-Math.PI / 2);
    geo.computeBoundingBox();

    if (DESIGN_STATE.antagMesh) {
      scansRoot.remove(DESIGN_STATE.antagMesh);
      DESIGN_STATE.antagMesh.geometry?.dispose();
      DESIGN_STATE.antagMesh.material?.dispose();
    }

    DESIGN_STATE.antagHasVertexColors = Boolean(geo.attributes.color);
    const mesh = new THREE.Mesh(geo, buildAdaptiveScanMaterial(DESIGN_STATE, true, DESIGN_STATE.antagHasVertexColors));
    mesh.name = 'AntagonistScanMesh';
    mesh.visible = DESIGN_STATE.antagOpacity > 0.01;
    scansRoot.add(mesh);

    DESIGN_STATE.antagMesh = mesh;
    DESIGN_STATE.antagLabel = label;
    requestRender();
    showToast(`✅ Antagonist ready: ${label}`);
  }
}

export async function loadScanFiles(fileList, forceAntagonist = false, onLoaded = null) {
  if (!fileList || fileList.length === 0) return false;
  const files = Array.from(fileList);
  setLoading(true, `Reading ${files.length} scan file(s)...`);
  await new Promise(r => setTimeout(r, 25));

  try {
    const extracted = [];

    for (const file of files) {
      const buffer = await readFileAsArrayBuffer(file);
      const bytes = new Uint8Array(buffer);
      const ext = (file.name.split('.').pop() || '').toLowerCase();
      const isZipHeader = bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4B;

      if (ext === 'zip' || (isZipHeader && ext !== 'dcm')) {
        setLoading(true, `Extracting ZIP: ${file.name}...`);
        await new Promise(r => setTimeout(r, 20));
        extracted.push(...extractModelsFromZipBytes(bytes));
      } else if (ext === 'glb' || ext === 'gltf') {
        setLoading(true, `Loading ${file.name}...`);
        const geo = await parseGlbBuffer(buffer);
        extracted.push({ name: file.name, geometry: geo });
      } else if (SUPPORTED_MESH_EXTS.includes(ext)) {
        setLoading(true, `Optimizing ${file.name}...`);
        await new Promise(r => setTimeout(r, 20));
        const geo = parseBufferByExtension(buffer, ext);
        extracted.push({ name: file.name, geometry: geo });
      } else {
        const geo = parseBufferByExtension(buffer, 'stl');
        extracted.push({ name: file.name, geometry: geo });
      }
    }

    if (extracted.length === 0) {
      throw new Error('No valid 3D dental models (.STL, .PLY, .OBJ, .DCM, .GLB) found.');
    }

    if (forceAntagonist) {
      mountScanMesh(extracted[0].geometry, true, extracted[0].name);
    } else if (extracted.length === 1) {
      mountScanMesh(extracted[0].geometry, false, extracted[0].name);
    } else {
      let antagIdx = extracted.findIndex(p => /(antag|oppos|lower|mandib|uk\b)/i.test(p.name));
      let prepIdx = extracted.findIndex((_, i) => i !== antagIdx);
      if (antagIdx === -1) { prepIdx = 0; antagIdx = 1; }
      mountScanMesh(extracted[prepIdx].geometry, false, extracted[prepIdx].name);
      mountScanMesh(extracted[antagIdx].geometry, true, extracted[antagIdx].name);
    }

    if (typeof onLoaded === 'function') onLoaded();
    return true;
  } catch (err) {
    console.error(err);
    showToast(`❌ ${err.message}`, 3800);
    return false;
  } finally {
    setLoading(false);
  }
}

/**
 * Generates a single unified, welded clinical Demo Prep mesh (gingiva + chamfer molar die + adjacents)
 * so Float64MeshBVH, Auto κ₂ Ridge Margin Detection & 3D SDF Intaglio work identically to real scans.
 */
export function generateClinicalDemoPrep(onLoaded = null) {
  const parts = [];

  const ridgeGeo = new THREE.BoxGeometry(34, 6.5, 13, 34, 6, 14);
  const rPos = ridgeGeo.attributes.position;
  for (let i = 0; i < rPos.count; i++) {
    const x = rPos.getX(i), y = rPos.getY(i), z = rPos.getZ(i);
    const archCurve = -0.007 * x * x;
    const topDome = y > 0 ? Math.cos((z / 6.5) * 1.05) * 0.9 : 0;
    rPos.setXYZ(i, x, y - 3.4 + topDome, z + archCurve);
  }
  parts.push(ridgeGeo);

  const dieProfile = [
    new THREE.Vector2(0.01, -0.4),
    new THREE.Vector2(4.65, -0.4),
    new THREE.Vector2(4.70, 0.55),
    new THREE.Vector2(4.55, 0.85), // crisp chamfer margin crest for κ₂ detector
    new THREE.Vector2(3.85, 1.15),
    new THREE.Vector2(3.25, 5.10),
    new THREE.Vector2(2.55, 5.75),
    new THREE.Vector2(0.01, 5.35)
  ];
  const dieGeo = new THREE.LatheGeometry(dieProfile, 64);
  dieGeo.scale(1.06, 1.0, 0.94);
  parts.push(dieGeo);

  [-10.4, 10.4].forEach(xOff => {
    const adjGeo = new THREE.CylinderGeometry(4.1, 3.7, 7.6, 36, 10);
    const p = adjGeo.attributes.position;
    for (let i = 0; i < p.count; i++) {
      const vx = p.getX(i), vy = p.getY(i), vz = p.getZ(i);
      let ny = vy;
      if (vy > 2.4) ny += Math.sin(vx * 0.9) * Math.cos(vz * 0.9) * 0.82;
      p.setXYZ(i, vx * 1.04 + xOff, ny + 3.8, vz * 0.94 - 0.007 * xOff * xOff);
    }
    parts.push(adjGeo);
  });

  const nonIndexedParts = parts.map(g => {
    const ni = g.index ? g.toNonIndexed() : g;
    if (ni.attributes.uv) ni.deleteAttribute('uv');
    if (ni.attributes.normal) ni.deleteAttribute('normal');
    return ni;
  });
  const mergedPrep = optimizeDentalGeometry(BufferGeometryUtils.mergeGeometries(nonIndexedParts, false));
  parts.forEach(g => g.dispose());
  nonIndexedParts.forEach(g => g.dispose());

  const antagGeo = new THREE.BoxGeometry(32, 5.2, 11.5, 32, 6, 12);
  const aPos = antagGeo.attributes.position;
  for (let i = 0; i < aPos.count; i++) {
    const x = aPos.getX(i), y = aPos.getY(i), z = aPos.getZ(i);
    let ny = y;
    if (y < 0) ny -= Math.abs(Math.sin(x * 0.55) * Math.cos(z * 0.55)) * 1.5;
    aPos.setXYZ(i, x, ny + 11.8, z - 0.007 * x * x);
  }
  const cleanAntag = optimizeDentalGeometry(antagGeo);

  DESIGN_STATE.scanCenterOffset.set(0, 0, 0);
  DESIGN_STATE.scanNeedsZUp = false;
  DESIGN_STATE.mmScale = 1.0;

  if (DESIGN_STATE.prepMesh) {
    scansRoot.remove(DESIGN_STATE.prepMesh);
    DESIGN_STATE.prepMesh.geometry?.dispose();
    DESIGN_STATE.prepMesh.material?.dispose();
  }
  if (DESIGN_STATE.antagMesh) {
    scansRoot.remove(DESIGN_STATE.antagMesh);
    DESIGN_STATE.antagMesh.geometry?.dispose();
    DESIGN_STATE.antagMesh.material?.dispose();
  }

  DESIGN_STATE.prepHasVertexColors = false;
  DESIGN_STATE.antagHasVertexColors = false;

  const prepMesh = new THREE.Mesh(mergedPrep, buildAdaptiveScanMaterial(DESIGN_STATE, false, false));
  prepMesh.name = 'PrepScanMesh';
  scansRoot.add(prepMesh);
  DESIGN_STATE.prepMesh = prepMesh;
  DESIGN_STATE.prepLabel = 'Demo_Prep_Die';

  const antagMesh = new THREE.Mesh(cleanAntag, buildAdaptiveScanMaterial(DESIGN_STATE, true, false));
  antagMesh.name = 'AntagonistScanMesh';
  scansRoot.add(antagMesh);
  DESIGN_STATE.antagMesh = antagMesh;
  DESIGN_STATE.antagLabel = 'Demo_Antagonist';

  fitCameraToActiveScene();
  if (typeof onLoaded === 'function') onLoaded();
  showToast('⚡ Demo prepared die + antagonist loaded!');
}
