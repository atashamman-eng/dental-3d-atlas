/* ==========================================================================
   Main DentalCAD Coordinator: Multi-Scan Switcher (1, 2, 3...) & CAD State
   ========================================================================== */

import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import { scene, requestRender, fitCameraToMeshes } from './viewer.js';
import {
  SHADER_MODES,
  getRoleConfig,
  buildScanMaterial
} from './materials.js';
import {
  SUPPORTED_MESH_EXTS,
  optimizeDentalGeometry,
  parseBufferByExtension,
  extractModelsFromZipBytes,
  readFileAsArrayBuffer,
  buildSampleArchGeometry
} from './parsers.js';

if (window.Telegram && window.Telegram.WebApp) {
  const tg = window.Telegram.WebApp;
  tg.ready();
  tg.expand();
  if (typeof tg.disableVerticalSwipes === 'function') {
    tg.disableVerticalSwipes();
  }
}

// Show filename hint if opened from Telegram bot button
const urlParams = new URLSearchParams(window.location.search);
const hintedFile = urlParams.get('file');
if (hintedFile) {
  const descEl = document.getElementById('upload-desc');
  if (descEl) {
    descEl.innerHTML = `File <b>${hintedFile}</b> ready.<br/>Tap below to load it from your device storage with zero upload time:`;
  }
}

const loaderEl = document.getElementById('loader');
const uploadOverlay = document.getElementById('upload-overlay');
const fileInputSingle = document.getElementById('file-input-single');
const fileInputMulti = document.getElementById('file-input-multi');
const infoCard = document.getElementById('info-card');
const scanFilenameEl = document.getElementById('scan-filename');
const scanMetricsEl = document.getElementById('scan-metrics');
const scanRolePillEl = document.getElementById('scan-role-pill');
const modelSwitcherEl = document.getElementById('model-switcher');
const shaderModeBtn = document.getElementById('btn-shader-mode');

// Central CAD State (Ready for future margin.js, cad-params.js & crown.js modules)
export const CAD_STATE = {
  rawModelsList: [], // [{ name, geometry }]
  loadedScans: [],   // [{ name, mesh, triangles, sizeVec, role }]
  activeScanIndex: 0,
  shaderModeIndex: 0,
  appendMode: false
};

function setLoader(msg, show = true) {
  loaderEl.textContent = msg;
  loaderEl.style.display = show ? 'block' : 'none';
}

function clearSceneMeshesOnly() {
  CAD_STATE.loadedScans.forEach(item => {
    scene.remove(item.mesh);
    if (item.mesh.geometry) item.mesh.geometry.dispose();
    if (item.mesh.material) item.mesh.material.dispose();
  });
  CAD_STATE.loadedScans = [];
  modelSwitcherEl.innerHTML = '';
  modelSwitcherEl.classList.remove('visible');
}

export function selectScanByIndex(index) {
  if (CAD_STATE.loadedScans.length === 0) return;
  CAD_STATE.activeScanIndex = index;

  CAD_STATE.loadedScans.forEach((item, idx) => {
    item.mesh.visible = (index === -1) || (idx === index);
  });

  modelSwitcherEl.querySelectorAll('.num-btn[data-idx]').forEach(btn => {
    const btnIdx = Number(btn.getAttribute('data-idx'));
    btn.classList.toggle('active', btnIdx === index);
  });

  if (index === -1) {
    const totalTris = CAD_STATE.loadedScans.reduce((acc, s) => acc + s.triangles, 0);
    scanFilenameEl.textContent = `Occlusion View (${CAD_STATE.loadedScans.length} Scans)`;
    scanMetricsEl.textContent = `${totalTris.toLocaleString()} Total Triangles`;
    scanRolePillEl.textContent = 'All Jaws';
    scanRolePillEl.style.color = '#c28df5';
  } else {
    const current = CAD_STATE.loadedScans[index];
    if (current) {
      const s = current.sizeVec;
      const prefix = CAD_STATE.loadedScans.length > 1 ? `[${index + 1}/${CAD_STATE.loadedScans.length}] ` : '';
      scanFilenameEl.textContent = `${prefix}${current.name}`;
      scanMetricsEl.textContent =
        `${current.triangles.toLocaleString()} Tris • ${s.x.toFixed(1)} × ${s.y.toFixed(1)} × ${s.z.toFixed(1)} mm`;
      scanRolePillEl.textContent = current.role.roleName;
      scanRolePillEl.style.color = current.role.swatchHex;
    }
  }

  infoCard.classList.add('visible');
  uploadOverlay.classList.add('hidden');
  fitCameraToMeshes(CAD_STATE.loadedScans.map(s => s.mesh));
}

function buildNumericSwitcherUI() {
  modelSwitcherEl.innerHTML = '';
  if (CAD_STATE.loadedScans.length <= 1) {
    modelSwitcherEl.classList.remove('visible');
    return;
  }

  CAD_STATE.loadedScans.forEach((item, idx) => {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'num-btn' + (idx === CAD_STATE.activeScanIndex ? ' active' : '');
    btn.setAttribute('data-idx', String(idx));
    btn.title = `${item.name} (${item.role.roleName})`;

    const dot = document.createElement('span');
    dot.className = 'swatch-dot';
    dot.style.background = item.role.swatchHex;

    const label = document.createElement('span');
    label.textContent = String(idx + 1);

    btn.appendChild(dot);
    btn.appendChild(label);
    btn.addEventListener('click', () => selectScanByIndex(idx));
    modelSwitcherEl.appendChild(btn);
  });

  const allBtn = document.createElement('button');
  allBtn.type = 'button';
  allBtn.className = 'num-btn';
  allBtn.setAttribute('data-idx', '-1');
  allBtn.textContent = 'All';
  allBtn.title = 'Show Upper & Lower Jaws together in Occlusion';
  allBtn.addEventListener('click', () => selectScanByIndex(-1));
  modelSwitcherEl.appendChild(allBtn);

  const addMoreBtn = document.createElement('button');
  addMoreBtn.type = 'button';
  addMoreBtn.className = 'num-btn add-btn';
  addMoreBtn.textContent = '➕';
  addMoreBtn.title = 'Add another scan file';
  addMoreBtn.addEventListener('click', () => {
    CAD_STATE.appendMode = true;
    fileInputSingle.click();
  });
  modelSwitcherEl.appendChild(addMoreBtn);

  modelSwitcherEl.classList.add('visible');
}

function rebuildSceneFromRawModels(targetIndex = 0) {
  clearSceneMeshesOnly();

  const combinedBox = new THREE.Box3();
  CAD_STATE.rawModelsList.forEach(({ geometry }) => {
    if (!geometry.boundingBox) geometry.computeBoundingBox();
    if (geometry.boundingBox) {
      combinedBox.union(geometry.boundingBox);
    }
  });

  const sharedCenter = combinedBox.isEmpty()
    ? new THREE.Vector3()
    : combinedBox.getCenter(new THREE.Vector3());
  const combinedSize = combinedBox.isEmpty()
    ? new THREE.Vector3(1, 1, 1)
    : combinedBox.getSize(new THREE.Vector3());
  const needsZUpRotation = (combinedSize.z < combinedSize.y * 0.7 && combinedSize.y > combinedSize.x * 0.6);

  const currentShaderId = SHADER_MODES[CAD_STATE.shaderModeIndex].id;

  CAD_STATE.rawModelsList.forEach(({ name, geometry }, idx) => {
    const geoClone = geometry.clone();
    geoClone.translate(-sharedCenter.x, -sharedCenter.y, -sharedCenter.z);
    if (needsZUpRotation) {
      geoClone.rotateX(-Math.PI / 2);
    }
    geoClone.computeBoundingBox();

    const role = getRoleConfig(idx);
    const mat = buildScanMaterial(geoClone, idx, currentShaderId);
    const mesh = new THREE.Mesh(geoClone, mat);
    mesh.visible = false;
    scene.add(mesh);

    const sizeVec = geoClone.boundingBox.getSize(new THREE.Vector3());
    const triangles = geoClone.index
      ? Math.floor(geoClone.index.count / 3)
      : Math.floor(geoClone.attributes.position.count / 3);

    CAD_STATE.loadedScans.push({
      name,
      mesh,
      triangles,
      sizeVec,
      role
    });
  });

  buildNumericSwitcherUI();
  selectScanByIndex(targetIndex);
}

async function handleSelectedFiles(fileList, isAppending = false) {
  if (!fileList || fileList.length === 0) return;

  const files = Array.from(fileList);
  setLoader(`⏳ Reading ${files.length} file(s)...`, true);

  // Yield briefly so browser paints the loader box before heavy parsing
  await new Promise(r => setTimeout(r, 25));

  try {
    const newlyExtracted = [];

    for (const file of files) {
      const buffer = await readFileAsArrayBuffer(file);
      const bytes = new Uint8Array(buffer);
      const ext = file.name.split('.').pop().toLowerCase();
      const isZipHeader = (bytes.length > 4 && bytes[0] === 0x50 && bytes[1] === 0x4B);

      if (ext === 'zip' || (isZipHeader && ext !== 'dcm')) {
        setLoader(`⏳ Extracting ${file.name}...`, true);
        await new Promise(r => setTimeout(r, 20));
        const zipModels = extractModelsFromZipBytes(bytes);
        newlyExtracted.push(...zipModels);
      } else if (SUPPORTED_MESH_EXTS.includes(ext)) {
        setLoader(`⏳ Optimizing ${file.name}...`, true);
        await new Promise(r => setTimeout(r, 20));
        const geo = parseBufferByExtension(buffer, ext);
        newlyExtracted.push({ name: file.name, geometry: geo });
      } else {
        try {
          const raw = new STLLoader().parse(buffer);
          if (raw?.attributes?.position?.count >= 3) {
            newlyExtracted.push({ name: file.name, geometry: optimizeDentalGeometry(raw) });
          }
        } catch (_) {}
      }
    }

    if (newlyExtracted.length === 0) {
      throw new Error('No valid 3D dental models (.STL, .PLY, .OBJ, .DCM) found inside the selected file(s).');
    }

    if (isAppending && CAD_STATE.rawModelsList.length > 0) {
      const prevCount = CAD_STATE.rawModelsList.length;
      CAD_STATE.rawModelsList.push(...newlyExtracted);
      rebuildSceneFromRawModels(prevCount);
    } else {
      CAD_STATE.rawModelsList = newlyExtracted;
      rebuildSceneFromRawModels(0);
    }

    setLoader('', false);
  } catch (err) {
    console.error(err);
    setLoader(`❌ ${err.message}`, true);
    setTimeout(() => setLoader('', false), 3500);
  }
}

function loadExocadDemoJaws() {
  setLoader('⏳ Building Exocad Master & Antagonist Jaws...', true);
  setTimeout(() => {
    CAD_STATE.rawModelsList = [
      { name: 'Upper_Master_Jaw_Scan.stl', geometry: buildSampleArchGeometry(true) },
      { name: 'Lower_Antagonist_Jaw_Scan.stl', geometry: buildSampleArchGeometry(false) }
    ];
    rebuildSceneFromRawModels(0);
    setLoader('', false);
  }, 40);
}

function cycleShaderMode() {
  if (CAD_STATE.loadedScans.length === 0) return;
  CAD_STATE.shaderModeIndex = (CAD_STATE.shaderModeIndex + 1) % SHADER_MODES.length;
  const modeCfg = SHADER_MODES[CAD_STATE.shaderModeIndex];
  if (shaderModeBtn) {
    shaderModeBtn.textContent = modeCfg.label;
  }

  CAD_STATE.loadedScans.forEach((item, idx) => {
    if (item.mesh.material) item.mesh.material.dispose();
    item.mesh.material = buildScanMaterial(item.mesh.geometry, idx, modeCfg.id);
  });
  requestRender();
}

// Bind UI Events
document.getElementById('btn-open-file')?.addEventListener('click', () => {
  CAD_STATE.appendMode = false;
  fileInputSingle.click();
});

document.getElementById('btn-pick-single')?.addEventListener('click', () => {
  CAD_STATE.appendMode = false;
  fileInputSingle.click();
});

document.getElementById('btn-add-file')?.addEventListener('click', () => {
  CAD_STATE.appendMode = true;
  fileInputSingle.click();
});

document.getElementById('btn-pick-multi')?.addEventListener('click', () => {
  CAD_STATE.appendMode = false;
  fileInputMulti.click();
});

document.getElementById('btn-load-demo')?.addEventListener('click', loadExocadDemoJaws);
shaderModeBtn?.addEventListener('click', cycleShaderMode);

fileInputSingle?.addEventListener('change', (e) => {
  if (e.target.files?.length > 0) {
    handleSelectedFiles(e.target.files, CAD_STATE.appendMode);
    fileInputSingle.value = '';
  }
});

fileInputMulti?.addEventListener('change', (e) => {
  if (e.target.files?.length > 0) {
    handleSelectedFiles(e.target.files, CAD_STATE.appendMode);
    fileInputMulti.value = '';
  }
});

document.getElementById('btn-rotate-axis')?.addEventListener('click', () => {
  if (CAD_STATE.loadedScans.length === 0) return;
  CAD_STATE.loadedScans.forEach(item => {
    if (item.mesh.visible) {
      item.mesh.geometry.rotateX(Math.PI / 2);
      item.mesh.geometry.computeBoundingBox();
    }
  });
  fitCameraToMeshes(CAD_STATE.loadedScans.map(s => s.mesh));
});

document.getElementById('btn-reset')?.addEventListener('click', () => {
  fitCameraToMeshes(CAD_STATE.loadedScans.map(s => s.mesh));
});

// Trigger initial blank studio render
requestRender();
