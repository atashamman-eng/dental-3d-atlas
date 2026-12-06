/* ==========================================================================
   Main DentalCAD Coordinator: Color, 4-Tier Quality, Margin & Full Crown CAD (v40)
   ========================================================================== */

import * as THREE from 'three';
import { STLLoader } from 'three/addons/loaders/STLLoader.js';
import {
  scene,
  renderer,
  requestRender,
  fitCameraToMeshes,
  setQualityPreset
} from './viewer.js';
import {
  EXOCAD_COLORS,
  getDefaultColorIdForIndex,
  getRoleTitle,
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
import {
  initMarginModule,
  toggleFdiSelectorPanel,
  closeMarginPanels,
  clearMarginLine
} from './margin.js';
import {
  CROWN_STATE,
  initCrownModule,
  isCrownPanelOpen,
  toggleCrownPanel,
  closeCrownPanel,
  clearGeneratedCrowns,
  rebuildAllCrownMeshesLive,
  applyManualMassAtCenterAim
} from './crown.js';

if (window.Telegram && window.Telegram.WebApp) {
  const tg = window.Telegram.WebApp;
  tg.ready();
  tg.expand();
  if (typeof tg.disableVerticalSwipes === 'function') {
    tg.disableVerticalSwipes();
  }
}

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
const topExoDotEl = document.getElementById('top-exo-dot');
const modelSwitcherEl = document.getElementById('model-switcher');

const colorPanelEl = document.getElementById('color-panel');
const qualityPanelEl = document.getElementById('quality-panel');
const btnColorPanel = document.getElementById('btn-color-panel');
const btnQualityPanel = document.getElementById('btn-quality-panel');
const btnMarginTool = document.getElementById('btn-margin-tool');
const btnCrownTool = document.getElementById('btn-crown-tool');

export const CAD_STATE = {
  rawModelsList: [],
  loadedScans: [],
  activeScanIndex: 0,
  qualityId: 'medium',
  appendMode: false
};

function setLoader(msg, show = true) {
  loaderEl.textContent = msg;
  loaderEl.style.display = show ? 'block' : 'none';
}

function getActiveScanMesh() {
  if (CAD_STATE.loadedScans.length === 0) return null;
  const idx = CAD_STATE.activeScanIndex === -1 ? 0 : CAD_STATE.activeScanIndex;
  return CAD_STATE.loadedScans[idx]?.mesh || null;
}

/**
 * Returns opposing / antagonist jaw meshes for real-time Occlusal Contact Heatmap & Auto-Cut
 */
function getAntagonistMeshes() {
  if (CAD_STATE.loadedScans.length <= 1) return [];
  const activeIdx = CAD_STATE.activeScanIndex === -1 ? 0 : CAD_STATE.activeScanIndex;
  return CAD_STATE.loadedScans
    .filter((_, idx) => idx !== activeIdx)
    .map(item => item.mesh);
}

function closePopovers() {
  colorPanelEl?.classList.remove('visible');
  qualityPanelEl?.classList.remove('visible');
  btnColorPanel?.classList.remove('active');
  btnQualityPanel?.classList.remove('active');
  closeMarginPanels();
}

function togglePopover(panelEl, btnEl) {
  const isAlreadyOpen = panelEl.classList.contains('visible');
  closePopovers();
  closeCrownPanel();
  if (!isAlreadyOpen) {
    panelEl.classList.add('visible');
    btnEl.classList.add('active');
  }
}

renderer.domElement.addEventListener('pointerdown', closePopovers);

function syncColorPopoverHighlight(activeColorId) {
  document.querySelectorAll('.color-opt-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-color') === activeColorId);
  });
}

function updateBannerColorUI(colorId, roleText) {
  const palette = EXOCAD_COLORS[colorId] || EXOCAD_COLORS.gold;
  scanFilenameEl.style.color = palette.hex;
  scanRolePillEl.textContent = roleText;
  scanRolePillEl.style.color = palette.hex;
  scanRolePillEl.style.borderColor = palette.hex;
  if (topExoDotEl) {
    topExoDotEl.style.background = palette.hex;
  }
  syncColorPopoverHighlight(colorId);
}

function clearSceneMeshesOnly() {
  clearMarginLine();
  clearGeneratedCrowns();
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
    const primaryColor = CAD_STATE.loadedScans[0]?.colorId || 'gold';
    updateBannerColorUI(primaryColor, 'All Jaws');
  } else {
    const current = CAD_STATE.loadedScans[index];
    if (current) {
      const s = current.sizeVec;
      const prefix = CAD_STATE.loadedScans.length > 1 ? `[${index + 1}/${CAD_STATE.loadedScans.length}] ` : '';
      scanFilenameEl.textContent = `${prefix}${current.name}`;
      scanMetricsEl.textContent =
        `${current.triangles.toLocaleString()} Tris • ${s.x.toFixed(1)} × ${s.y.toFixed(1)} × ${s.z.toFixed(1)} mm`;
      updateBannerColorUI(current.colorId, current.roleTitle);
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
    btn.title = `${item.name} (${item.roleTitle})`;

    const palette = EXOCAD_COLORS[item.colorId] || EXOCAD_COLORS.gold;
    const dot = document.createElement('span');
    dot.className = 'swatch-dot';
    dot.style.background = palette.hex;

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

  CAD_STATE.rawModelsList.forEach((rawItem, idx) => {
    if (!rawItem.colorId) {
      rawItem.colorId = getDefaultColorIdForIndex(idx);
    }
    const geoClone = rawItem.geometry.clone();
    geoClone.translate(-sharedCenter.x, -sharedCenter.y, -sharedCenter.z);
    if (needsZUpRotation) {
      geoClone.rotateX(-Math.PI / 2);
    }
    geoClone.computeBoundingBox();

    const mat = buildScanMaterial(rawItem.colorId, CAD_STATE.qualityId);
    const mesh = new THREE.Mesh(geoClone, mat);
    mesh.visible = false;
    scene.add(mesh);

    const sizeVec = geoClone.boundingBox.getSize(new THREE.Vector3());
    const triangles = geoClone.index
      ? Math.floor(geoClone.index.count / 3)
      : Math.floor(geoClone.attributes.position.count / 3);

    CAD_STATE.loadedScans.push({
      name: rawItem.name,
      mesh,
      triangles,
      sizeVec,
      roleTitle: getRoleTitle(idx),
      colorId: rawItem.colorId
    });
  });

  buildNumericSwitcherUI();
  selectScanByIndex(targetIndex);
}

function applyColorToActiveScan(colorId) {
  if (CAD_STATE.loadedScans.length === 0) return;

  const indicesToUpdate = CAD_STATE.activeScanIndex === -1
    ? CAD_STATE.loadedScans.map((_, i) => i)
    : [CAD_STATE.activeScanIndex];

  indicesToUpdate.forEach(idx => {
    const item = CAD_STATE.loadedScans[idx];
    if (!item) return;
    item.colorId = colorId;
    if (CAD_STATE.rawModelsList[idx]) {
      CAD_STATE.rawModelsList[idx].colorId = colorId;
    }
    if (item.mesh.material) item.mesh.material.dispose();
    item.mesh.material = buildScanMaterial(colorId, CAD_STATE.qualityId);

    const btnDot = modelSwitcherEl.querySelector(`.num-btn[data-idx="${idx}"] .swatch-dot`);
    if (btnDot && EXOCAD_COLORS[colorId]) {
      btnDot.style.background = EXOCAD_COLORS[colorId].hex;
    }
  });

  const roleText = CAD_STATE.activeScanIndex === -1
    ? 'All Jaws'
    : (CAD_STATE.loadedScans[CAD_STATE.activeScanIndex]?.roleTitle || 'Master Jaw');
  updateBannerColorUI(colorId, roleText);
  requestRender();
}

function applyQualityTier(qualityId) {
  CAD_STATE.qualityId = qualityId;
  setQualityPreset(qualityId);

  document.querySelectorAll('.quality-opt-btn').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-quality') === qualityId);
  });

  CAD_STATE.loadedScans.forEach(item => {
    if (item.mesh.material) item.mesh.material.dispose();
    item.mesh.material = buildScanMaterial(item.colorId, qualityId);
  });

  requestRender();
}

async function handleSelectedFiles(fileList, isAppending = false) {
  if (!fileList || fileList.length === 0) return;
  closePopovers();

  const files = Array.from(fileList);
  setLoader(`⏳ Reading ${files.length} file(s)...`, true);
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
      newlyExtracted.forEach((m, i) => {
        m.colorId = getDefaultColorIdForIndex(prevCount + i);
      });
      CAD_STATE.rawModelsList.push(...newlyExtracted);
      rebuildSceneFromRawModels(prevCount);
    } else {
      newlyExtracted.forEach((m, i) => {
        m.colorId = getDefaultColorIdForIndex(i);
      });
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
  closePopovers();
  setLoader('⏳ Building Exocad Master & Antagonist Jaws...', true);
  setTimeout(() => {
    CAD_STATE.rawModelsList = [
      { name: 'Upper_Master_Jaw_Scan.stl', geometry: buildSampleArchGeometry(true), colorId: 'gold' },
      { name: 'Lower_Antagonist_Jaw_Scan.stl', geometry: buildSampleArchGeometry(false), colorId: 'green' }
    ];
    rebuildSceneFromRawModels(0);
    setLoader('', false);
  }, 40);
}

// Initialize Margin & Crown CAD Modules with shared Mobile Aim (📱 Aim) routing
initMarginModule(
  getActiveScanMesh,
  () => {
    colorPanelEl?.classList.remove('visible');
    qualityPanelEl?.classList.remove('visible');
    btnColorPanel?.classList.remove('active');
    btnQualityPanel?.classList.remove('active');
    closeCrownPanel();
  },
  () => {
    toggleCrownPanel(true);
  },
  () => {
    if (CROWN_STATE.isGenerated) {
      rebuildAllCrownMeshesLive();
    }
  },
  // Crown Aim Status Callback: Tells `margin.js` when `#btn-confirm-aim` should trigger Crown Mass addition
  () => {
    const active = CROWN_STATE.isGenerated && (CROWN_STATE.massBrushActive || isCrownPanelOpen());
    const signStr = CROWN_STATE.massBrushMode === 'smooth' ? '➖ Smooth Crown Mass Here' : '🎯 Add Crown Mass Here (+)';
    return { active, label: signStr };
  },
  // Crown Aim Confirm Callback: Fires ray from center crosshair (0,0) onto 3D crown
  () => applyManualMassAtCenterAim()
);

initCrownModule(
  getActiveScanMesh,
  () => {
    closePopovers();
    document.getElementById('margin-dpad-panel')?.classList.remove('visible');
    btnMarginTool?.classList.remove('active');
  },
  getAntagonistMeshes
);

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

btnMarginTool?.addEventListener('click', () => {
  closeCrownPanel();
  toggleFdiSelectorPanel();
});

btnCrownTool?.addEventListener('click', () => toggleCrownPanel());
btnColorPanel?.addEventListener('click', () => togglePopover(colorPanelEl, btnColorPanel));
btnQualityPanel?.addEventListener('click', () => togglePopover(qualityPanelEl, btnQualityPanel));

document.querySelectorAll('.color-opt-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const colorId = btn.getAttribute('data-color');
    applyColorToActiveScan(colorId);
    closePopovers();
  });
});

document.querySelectorAll('.quality-opt-btn').forEach(btn => {
  btn.addEventListener('click', () => {
    const qualityId = btn.getAttribute('data-quality');
    applyQualityTier(qualityId);
    closePopovers();
  });
});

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

document.getElementById('btn-reset')?.addEventListener('click', () => {
  closePopovers();
  fitCameraToMeshes(CAD_STATE.loadedScans.map(s => s.mesh));
});

requestRender();
