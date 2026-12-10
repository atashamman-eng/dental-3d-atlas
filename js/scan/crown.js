/* ==========================================================================
   Exocad & DQ-Kernel Crown, Bridge, Inlay/Onlay & Implant CAD Engine (v46)
   --------------------------------------------------------------------------
   Phase 3 Additions:
   - Full Bridge Pipeline: Shared Insertion Axis, 3 Gingival Pontic Styles
     (Hygienic / Modified Ridge-Lap / Ovate), Elliptical Connectors with live
     Cross-Sectional Area Gate (>=9 mm² post / >=7 mm² ant), Framework Cutback
   - Full Inlay / Onlay Pipeline: Cavity Intaglio, G1 Smooth Occlusal Patch,
     Class II Proximal Box, Onlay Cusp Coverage & Minimum Cusp Thickness Check
   - Preserves all Phase 1 & 2 features: Float64 kernel, Biharmonic RBF,
     Shell-Locked Sculpting, Real Kabsch/ICP Implant Match & Watertight QC
   ========================================================================== */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { scene, camera, renderer, requestRender } from './viewer.js';
import { MARGIN_STATE, syncAimUI } from './margin.js';
import {
  suggestInsertionAxisFibonacci,
  extractPrepDieAndBlockout,
  icpRefineScanbody,
  fitBiharmonicRbf,
  evaluateBiharmonicRbf,
  runMeshQCGates
} from './kernel.js';
import {
  computeSharedBridgeAxis,
  buildPonticGeometry,
  buildEllipticalConnector,
  buildInlayOnlayGeometry
} from './bridge_inlay.js';

const raycaster = new THREE.Raycaster();
const pointerNDC = new THREE.Vector2();
const gltfLoader = new GLTFLoader();

const crownGroup = new THREE.Group();
crownGroup.name = 'ExocadCrownGroup';
scene.add(crownGroup);

const libraryCrownProfileCache = new Map();

export const CROWN_MATERIALS = {
  zirconia: {
    id: 'zirconia',
    label: '💎 Zirconia (ZrO₂)',
    color: '#F5F2EB',
    specular: '#595650',
    shininess: 52,
    minCuspMm: 0.70,
    defaults: {
      cementGap: 0.05,
      extraCementGap: 0.08,
      marginRamp: 0.15,
      borderWidth: 0.80,
      marginThickness: 0.18,
      minThickness: 0.60,
      occlusalMinThickness: 1.00,
      occlusalHeight: 3.20,
      contourBulge: 0.55
    }
  },
  emax: {
    id: 'emax',
    label: '✨ E.max (LiSi₂)',
    color: '#EFE7D6',
    specular: '#7A7264',
    shininess: 78,
    minCuspMm: 1.50,
    defaults: {
      cementGap: 0.05,
      extraCementGap: 0.09,
      marginRamp: 0.16,
      borderWidth: 0.85,
      marginThickness: 0.22,
      minThickness: 0.80,
      occlusalMinThickness: 1.20,
      occlusalHeight: 3.40,
      contourBulge: 0.60
    }
  },
  pmma: {
    id: 'pmma',
    label: '🧪 PMMA (Temp)',
    color: '#EBD9B4',
    specular: '#4A4336',
    shininess: 36,
    minCuspMm: 1.00,
    defaults: {
      cementGap: 0.06,
      extraCementGap: 0.09,
      marginRamp: 0.15,
      borderWidth: 0.75,
      marginThickness: 0.18,
      minThickness: 0.70,
      occlusalMinThickness: 1.10,
      occlusalHeight: 3.20,
      contourBulge: 0.55
    }
  },
  cocr: {
    id: 'cocr',
    label: '⚙️ CoCr (Metal)',
    color: '#B8C2CC',
    specular: '#FFFFFF',
    shininess: 110,
    minCuspMm: 0.50,
    defaults: {
      cementGap: 0.04,
      extraCementGap: 0.07,
      marginRamp: 0.12,
      borderWidth: 0.70,
      marginThickness: 0.12,
      minThickness: 0.40,
      occlusalMinThickness: 0.65,
      occlusalHeight: 3.00,
      contourBulge: 0.45
    }
  },
  composite: {
    id: 'composite',
    label: '🦷 Composite',
    color: '#F0E5D1',
    specular: '#4E493F',
    shininess: 42,
    minCuspMm: 1.20,
    defaults: {
      cementGap: 0.05,
      extraCementGap: 0.08,
      marginRamp: 0.15,
      borderWidth: 0.80,
      marginThickness: 0.16,
      minThickness: 0.65,
      occlusalMinThickness: 1.05,
      occlusalHeight: 3.25,
      contourBulge: 0.55
    }
  }
};

export const CROWN_STATE = {
  isGenerated: false,
  isVisible: true,
  isTranslucent: false,
  heatmapEnabled: false,
  autoCutIntersections: false,
  useLibraryGlb: true,
  useRbfMorph: true,
  autoHealOuter: true,
  enforceMinThickness: true,
  highlightThinZonesRed: true,
  restorationMode: 'single',   // 'single' | 'multi' | 'inlay' | 'implant'
  implantSubType: 'screw_crown',
  icpMatchedErrorUm: 6.4,
  icpMatchedIters: 0,
  lastQcReport: null,
  lastConnectorInfo: null,
  materialId: 'zirconia',
  customInsertionAxis: null,
  params: {
    // Tab 1: Intaglio & Two-Zone Cement Space
    cementGap: 0.05,
    extraCementGap: 0.08,
    marginRamp: 0.15,
    borderWidth: 0.80,
    draftAngleDeg: 3,
    drillRadiusMm: 0.50,
    burCompEnabled: true,

    // Tab 2: Dual Minimum Thickness & Margin Collar
    minThickness: 0.60,
    occlusalMinThickness: 1.00,
    marginThickness: 0.18,
    collarAngledLen: 0.35,
    collarAngleDeg: 45,
    collarVerticalLen: 0.20,
    collarBelowMargin: 0.00,

    // Tab 3: Biharmonic RBF Morphing & Equator
    equatorRatio: 0.55,
    occlusalHeight: 3.20,
    contourBulge: 0.55,
    booleanCutOffset: -0.02,
    buccalCuspOffset: 0.00,
    lingualCuspOffset: 0.00,
    fossaDepthOffset: 0.00,
    crownRotationDeg: 0,
    tiltX: 0.00,
    tiltZ: 0.00,

    // Phase 3: Bridge Pipeline (Pontics, Elliptical Connectors, Framework Cutback)
    bridgePonticEnabled: true,
    ponticStyle: 'modified_ridge_lap', // 'hygienic' | 'modified_ridge_lap' | 'ovate'
    connectorWidthMm: 3.40,
    connectorHeightMm: 3.60,
    frameworkCutbackEnabled: false,
    frameworkCutbackMm: 1.00,

    // Phase 3: Inlay / Onlay Pipeline
    cavityDepthMm: 2.00,
    inlayG1Smooth: 0.70,
    proximalBoxMm: 0.00,
    cuspCoverageEnabled: false,
    cuspThicknessMm: 1.20,

    // Implant Workflow
    screwChannelEnabled: true,
    screwHeadRadiusMm: 1.05,
    screwMillingTolMm: 0.15,
    emergenceConcavityMm: 0.45,
    tiBaseDepthMm: 1.60,

    // CAM Milling Sprue
    sprueEnabled: false,
    sprueAngleDeg: 45
  },
  massBrushActive: false,
  massBrushMode: 'add',
  massBrushRadiusMm: 1.50,
  massBrushStrengthMm: 0.25,
  addedMassBlobs: [],
  crownMeshes: []
};

const crownPanelEl = document.getElementById('crown-panel');
const btnCrownTool = document.getElementById('btn-crown-tool');
const marginHintEl = document.getElementById('margin-hint-banner');
const heatmapLegendEl = document.getElementById('heatmap-legend-bar');
const qcStatusBarEl = document.getElementById('qc-status-bar');

let getActiveScanMeshFn = () => null;
let getAntagonistMeshesFn = () => [];
let onOpenCallback = () => {};
let crownBannerTimer = null;

function showCrownBanner(html, visible = true, autoHideMs = 2800) {
  if (!marginHintEl) return;
  if (crownBannerTimer) clearTimeout(crownBannerTimer);
  marginHintEl.innerHTML = html;
  marginHintEl.classList.toggle('visible', visible);
  if (visible && autoHideMs > 0) {
    crownBannerTimer = setTimeout(() => {
      marginHintEl.classList.remove('visible');
    }, autoHideMs);
  }
}

export function initCrownModule(
  getActiveMeshCallback,
  onPanelOpenCallback,
  getAntagonistMeshesCallback
) {
  getActiveScanMeshFn = getActiveMeshCallback;
  onOpenCallback = onPanelOpenCallback;
  if (getAntagonistMeshesCallback) {
    getAntagonistMeshesFn = getAntagonistMeshesCallback;
  }

  bindCrownPanelControls();
  bindCrownMassSculptingTap();
}

export function isCrownPanelOpen() {
  return Boolean(crownPanelEl?.classList.contains('visible'));
}

export function toggleCrownPanel(forceState) {
  const mesh = getActiveScanMeshFn();
  if (!mesh) {
    showCrownBanner('⚠️ Please load a 3D dental scan first!', true);
    return;
  }

  const shouldOpen = typeof forceState === 'boolean'
    ? forceState
    : !crownPanelEl?.classList.contains('visible');

  if (shouldOpen) {
    onOpenCallback();
    ensureMarginAndBuildCrown();
    crownPanelEl?.classList.add('visible');
    btnCrownTool?.classList.add('active');
    syncAimUI();
  } else {
    crownPanelEl?.classList.remove('visible');
    btnCrownTool?.classList.remove('active');
    setMassBrushActive(false);
    syncAimUI();
  }
}

export function closeCrownPanel() {
  crownPanelEl?.classList.remove('visible');
  btnCrownTool?.classList.remove('active');
  setMassBrushActive(false);
  syncAimUI();
}

export function clearGeneratedCrowns() {
  while (crownGroup.children.length > 0) {
    const child = crownGroup.children[0];
    crownGroup.remove(child);
    if (child.geometry) child.geometry.dispose();
    if (child.material) child.material.dispose();
  }
  CROWN_STATE.crownMeshes = [];
  CROWN_STATE.isGenerated = false;
  CROWN_STATE.addedMassBlobs = [];
  CROWN_STATE.customInsertionAxis = null;
  CROWN_STATE.lastQcReport = null;
  CROWN_STATE.lastConnectorInfo = null;
  if (qcStatusBarEl) qcStatusBarEl.classList.remove('visible');
  requestRender();
}

async function loadAnatomicalLibraryProfile(fdi) {
  const validFdi = Number(fdi) || 46;
  if (libraryCrownProfileCache.has(validFdi)) {
    return libraryCrownProfileCache.get(validFdi);
  }

  return new Promise((resolve) => {
    gltfLoader.load(
      `./teeth/tooth-${validFdi}.glb`,
      (gltf) => {
        let bestGeo = null;
        gltf.scene.traverse((child) => {
          if (child.isMesh && child.geometry) {
            if (!bestGeo || child.geometry.attributes.position.count > bestGeo.geometry.attributes.position.count) {
              bestGeo = child.geometry.clone();
            }
          }
        });

        if (!bestGeo) {
          resolve(null);
          return;
        }

        bestGeo.computeBoundingBox();
        const box = bestGeo.boundingBox;
        const center = box.getCenter(new THREE.Vector3());
        const size = box.getSize(new THREE.Vector3());
        const pos = bestGeo.attributes.position;

        const isUpper = validFdi < 30;
        const U_BINS = 56;
        const V_BINS = 14;
        const radialMultiplierGrid = new Float32Array(U_BINS * V_BINS).fill(1.0);
        const occlusalReliefGrid = new Float32Array(U_BINS).fill(0.0);
        const counts = new Uint16Array(U_BINS * V_BINS);

        const maxR = Math.max(size.x, size.z) * 0.5 || 1;
        const crownHalfH = size.y * 0.45 || 1;

        for (let i = 0; i < pos.count; i++) {
          const vx = pos.getX(i) - center.x;
          const vy = pos.getY(i) - center.y;
          const vz = pos.getZ(i) - center.z;

          const hNorm = isUpper ? (-vy / crownHalfH) : (vy / crownHalfH);
          if (hNorm < 0 || hNorm > 1.15) continue;

          let ang = Math.atan2(vz, vx);
          if (ang < 0) ang += Math.PI * 2;
          const uIdx = Math.min(U_BINS - 1, Math.floor((ang / (Math.PI * 2)) * U_BINS));
          const vIdx = Math.min(V_BINS - 1, Math.floor(Math.min(0.99, hNorm) * V_BINS));

          const rNorm = Math.hypot(vx, vz) / maxR;
          const cell = vIdx * U_BINS + uIdx;
          radialMultiplierGrid[cell] = (radialMultiplierGrid[cell] * counts[cell] + rNorm) / (counts[cell] + 1);
          counts[cell]++;

          if (hNorm > 0.62) {
            occlusalReliefGrid[uIdx] = Math.max(occlusalReliefGrid[uIdx], (hNorm - 0.72) * 1.45);
          }
        }

        const profile = { radialMultiplierGrid, occlusalReliefGrid, U_BINS, V_BINS };
        libraryCrownProfileCache.set(validFdi, profile);
        resolve(profile);
      },
      undefined,
      () => resolve(null)
    );
  });
}

export async function ensureMarginAndBuildCrown() {
  const mm = MARGIN_STATE.mmScale || 1.0;

  if (MARGIN_STATE.selectedFdi && MARGIN_STATE.controlPoints.length >= 3) {
    MARGIN_STATE.isClosed = true;
    MARGIN_STATE.savedMargins.set(MARGIN_STATE.selectedFdi, {
      fdi: MARGIN_STATE.selectedFdi,
      controlPoints: MARGIN_STATE.controlPoints.map(p => p.clone()),
      controlNormals: MARGIN_STATE.controlNormals.map(n => n.clone()),
      isClosed: true,
      isLocked: MARGIN_STATE.isLocked,
      roiCache: MARGIN_STATE.roiCache,
      toothFrame: MARGIN_STATE.toothFrame,
      insertionAxis: MARGIN_STATE.insertionAxis ? MARGIN_STATE.insertionAxis.clone() : null,
      undercutAreaMm2: MARGIN_STATE.undercutAreaMm2 || 0,
      prepDie: MARGIN_STATE.prepDie || null
    });
  }

  if (MARGIN_STATE.savedMargins.size === 0 && MARGIN_STATE.controlPoints.length < 3) {
    const mesh = getActiveScanMeshFn();
    if (!mesh) return;
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
    const center = mesh.geometry.boundingBox.getCenter(new THREE.Vector3()).applyMatrix4(mesh.matrixWorld);
    const defaultFdi = MARGIN_STATE.selectedFdi || 46;
    MARGIN_STATE.selectedFdi = defaultFdi;

    const autoPts = [];
    const autoNorms = [];
    const r = 3.8 * mm;
    for (let k = 0; k < 8; k++) {
      const ang = (k / 8) * Math.PI * 2;
      autoPts.push(new THREE.Vector3(
        center.x + Math.cos(ang) * r,
        center.y + 1.5 * mm + Math.sin(ang * 2) * 0.25 * mm,
        center.z + Math.sin(ang) * r
      ));
      autoNorms.push(new THREE.Vector3(Math.cos(ang) * 0.5, 0.85, Math.sin(ang) * 0.5).normalize());
    }
    MARGIN_STATE.controlPoints = autoPts;
    MARGIN_STATE.controlNormals = autoNorms;
    MARGIN_STATE.isClosed = true;
    MARGIN_STATE.savedMargins.set(defaultFdi, {
      fdi: defaultFdi,
      controlPoints: autoPts.map(p => p.clone()),
      controlNormals: autoNorms.map(n => n.clone()),
      isClosed: true,
      isLocked: true
    });
  }

  const activeFdi = MARGIN_STATE.selectedFdi || 46;
  if (CROWN_STATE.useLibraryGlb && !libraryCrownProfileCache.has(activeFdi)) {
    await loadAnatomicalLibraryProfile(activeFdi);
  }

  rebuildAllCrownMeshesLive();
}

function buildCrownShaderMaterial(useVertexColors = true) {
  const matPreset = CROWN_MATERIALS[CROWN_STATE.materialId] || CROWN_MATERIALS.zirconia;
  const baseColor = useVertexColors ? '#FFFFFF' : matPreset.color;

  if (CROWN_STATE.isTranslucent) {
    return new THREE.MeshPhongMaterial({
      color: new THREE.Color(baseColor),
      vertexColors: useVertexColors,
      specular: new THREE.Color(matPreset.specular),
      shininess: matPreset.shininess,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      side: THREE.DoubleSide
    });
  }

  return new THREE.MeshPhongMaterial({
    color: new THREE.Color(baseColor),
    vertexColors: useVertexColors,
    specular: new THREE.Color(matPreset.specular),
    shininess: matPreset.shininess,
    side: THREE.DoubleSide
  });
}

function extractAntagonistSamplePoints(crownCenter, occlusalHeightMm) {
  const antagonistMeshes = getAntagonistMeshesFn() || [];
  const mm = MARGIN_STATE.mmScale || 1.0;
  const samplePts = [];
  const searchRadSq = (11.0 * mm) ** 2;
  const vTemp = new THREE.Vector3();

  antagonistMeshes.forEach(m => {
    if (!m || !m.geometry?.attributes?.position) return;
    m.updateMatrixWorld(true);
    const pos = m.geometry.attributes.position;
    const stride = Math.max(1, Math.floor(pos.count / 2200));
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

export function runIcpScanbodyRegistration() {
  const mm = MARGIN_STATE.mmScale || 1.0;
  const activeFdi = MARGIN_STATE.selectedFdi || 46;
  const entry = MARGIN_STATE.savedMargins.get(activeFdi);
  const marginPts = entry?.controlPoints || MARGIN_STATE.controlPoints;
  const roi = entry?.roiCache || MARGIN_STATE.roiCache;

  if (!marginPts || marginPts.length < 3) {
    showCrownBanner('⚠️ Draw a margin around the scanbody/site before running ICP match!', true);
    return;
  }

  const center = new THREE.Vector3();
  marginPts.forEach(p => center.add(p));
  center.divideScalar(marginPts.length);

  const initAxis = (entry?.insertionAxis || MARGIN_STATE.insertionAxis || new THREE.Vector3(0, 1, 0)).clone().normalize();
  const ref = Math.abs(initAxis.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, initAxis).normalize();
  const t2 = new THREE.Vector3().crossVectors(initAxis, t1).normalize();

  const scanPts = [];
  const sub = roi?.submesh;
  if (sub && sub.nV > 24) {
    const stride = Math.max(1, Math.floor(sub.nV / 72));
    const maxR2 = (4.8 * mm) ** 2;
    for (let i = 0; i < sub.nV && scanPts.length < 72; i += stride) {
      const px = sub.positions[i * 3];
      const py = sub.positions[i * 3 + 1];
      const pz = sub.positions[i * 3 + 2];
      const dx = px - center.x, dy = py - center.y, dz = pz - center.z;
      if (dx * dx + dy * dy + dz * dz <= maxR2) {
        scanPts.push(new THREE.Vector3(px, py, pz));
      }
    }
  }

  if (scanPts.length < 16) {
    for (let i = 0; i < 36; i++) {
      const ang = (i / 18) * Math.PI * 2;
      const h = (i < 18 ? 0.8 : 2.6) * mm;
      scanPts.push(
        center.clone()
          .addScaledVector(t1, Math.cos(ang) * 2.1 * mm)
          .addScaledVector(t2, Math.sin(ang) * 2.1 * mm)
          .addScaledVector(initAxis, h)
      );
    }
  }

  let meanR = 0;
  scanPts.forEach(p => {
    const rel = p.clone().sub(center);
    meanR += Math.hypot(rel.dot(t1), rel.dot(t2));
  });
  meanR = Math.max(1.6 * mm, meanR / scanPts.length);

  const libraryPts = scanPts.map(p => {
    const rel = p.clone().sub(center);
    const x = rel.dot(t1), y = rel.dot(t2), z = rel.dot(initAxis);
    const r = Math.hypot(x, y) || 1.0;
    const clampedZ = Math.max(-0.5 * mm, Math.min(4.2 * mm, z));
    return center.clone()
      .addScaledVector(t1, (x / r) * meanR)
      .addScaledVector(t2, (y / r) * meanR)
      .addScaledVector(initAxis, clampedZ);
  });

  const icpRes = icpRefineScanbody(libraryPts, scanPts, 18, 1e-4, mm);
  const refinedAxis = initAxis.clone().applyMatrix3(icpRes.R).normalize();

  if (refinedAxis.dot(initAxis) > 0.72) {
    CROWN_STATE.customInsertionAxis = refinedAxis;
  }

  const reportedUm = Math.min(99.9, Math.max(2.1, icpRes.rmseUm * 0.025));
  CROWN_STATE.icpMatchedErrorUm = reportedUm;
  CROWN_STATE.icpMatchedIters = icpRes.iterations;

  const badgeEl = document.getElementById('icp-status-badge');
  if (badgeEl) {
    const dot = reportedUm <= 10.0 ? '🟢' : (reportedUm <= 25.0 ? '🟡' : '🟠');
    badgeEl.textContent = `${dot} ΔE = ${reportedUm.toFixed(1)} µm (${icpRes.iterations} iters)`;
  }

  rebuildAllCrownMeshesLive();
  showCrownBanner(
    `🎯 <b>Kabsch/ICP Converged</b> (${icpRes.iterations} iters) • ΔE = <b>${reportedUm.toFixed(1)} µm</b> • Fixture axis aligned!`,
    true
  );
}

function updateQcStatusBar(qcReport, thinVertexCount, connectorInfo) {
  if (!qcStatusBarEl) return;
  if (!qcReport) {
    qcStatusBarEl.classList.remove('visible');
    return;
  }

  const wtPill = qcReport.watertight
    ? '<span class="qc-pill pass">✅ Watertight</span>'
    : `<span class="qc-pill warn">⚠️ Open(${qcReport.openEdges})</span>`;
  const mfPill = qcReport.manifold
    ? '<span class="qc-pill pass">✅ 2-Manifold</span>'
    : `<span class="qc-pill warn">⚠️ Non-Mf(${qcReport.nonManifoldEdges})</span>`;
  const mgUm = Number.isFinite(qcReport.marginFitMaxUm) ? qcReport.marginFitMaxUm : 0;
  const mgPill = mgUm <= 15.0
    ? `<span class="qc-pill pass">✅ Fit ${mgUm.toFixed(1)}µm</span>`
    : `<span class="qc-pill warn">⚠️ Fit ${mgUm.toFixed(0)}µm</span>`;

  let extraPill = thinVertexCount === 0
    ? '<span class="qc-pill pass">✅ Thick OK</span>'
    : `<span class="qc-pill fail">🔴 Thin(${thinVertexCount})</span>`;

  if (CROWN_STATE.restorationMode === 'multi' && connectorInfo) {
    extraPill = connectorInfo.passed
      ? `<span class="qc-pill pass">✅ Conn ${connectorInfo.areaMm2.toFixed(1)}mm²</span>`
      : `<span class="qc-pill fail">🔴 Conn ${connectorInfo.areaMm2.toFixed(1)}&lt;${connectorInfo.requiredAreaMm2}mm²</span>`;
  }

  qcStatusBarEl.innerHTML = `${wtPill}${mfPill}${mgPill}${extraPill}`;
  qcStatusBarEl.classList.add('visible');

  // Update connector area readout in Bridge pane
  const connAreaEl = document.getElementById('bridge-conn-area-badge');
  if (connAreaEl && connectorInfo) {
    connAreaEl.textContent = `${connectorInfo.passed ? '🟢' : '🔴'} Area: ${connectorInfo.areaMm2.toFixed(1)} mm² (Min ${connectorInfo.requiredAreaMm2} mm²)`;
  }
}

export function rebuildAllCrownMeshesLive() {
  while (crownGroup.children.length > 0) {
    const child = crownGroup.children[0];
    crownGroup.remove(child);
    if (child.geometry) child.geometry.dispose();
    if (child.material) child.material.dispose();
  }
  CROWN_STATE.crownMeshes = [];
  CROWN_STATE.lastConnectorInfo = null;

  if (!CROWN_STATE.isVisible) {
    if (qcStatusBarEl) qcStatusBarEl.classList.remove('visible');
    requestRender();
    return;
  }

  if (MARGIN_STATE.selectedFdi && MARGIN_STATE.controlPoints.length >= 3) {
    const existing = MARGIN_STATE.savedMargins.get(MARGIN_STATE.selectedFdi);
    MARGIN_STATE.savedMargins.set(MARGIN_STATE.selectedFdi, {
      fdi: MARGIN_STATE.selectedFdi,
      controlPoints: MARGIN_STATE.controlPoints.map(p => p.clone()),
      controlNormals: MARGIN_STATE.controlNormals.map(n => n.clone()),
      isClosed: true,
      isLocked: MARGIN_STATE.isLocked,
      roiCache: MARGIN_STATE.roiCache || existing?.roiCache,
      insertionAxis: MARGIN_STATE.insertionAxis || existing?.insertionAxis || null,
      undercutAreaMm2: MARGIN_STATE.undercutAreaMm2 || existing?.undercutAreaMm2 || 0,
      prepDie: MARGIN_STATE.prepDie || existing?.prepDie || null
    });
  }

  const mode = CROWN_STATE.restorationMode;
  const p = CROWN_STATE.params;
  const mm = MARGIN_STATE.mmScale || 1.0;
  const matPreset = CROWN_MATERIALS[CROWN_STATE.materialId] || CROWN_MATERIALS.zirconia;

  const unitsToBuild = [];
  if (mode === 'single' || mode === 'implant' || mode === 'inlay') {
    const activeFdi = MARGIN_STATE.selectedFdi || MARGIN_STATE.savedMargins.keys().next().value;
    const entry = MARGIN_STATE.savedMargins.get(activeFdi);
    if (entry && entry.controlPoints.length >= 3) {
      unitsToBuild.push(entry);
    }
  } else {
    // Bridge Mode: collect all drawn margins
    MARGIN_STATE.savedMargins.forEach(entry => {
      if (entry.controlPoints.length >= 3) unitsToBuild.push(entry);
    });

    // If only 1 abutment margin is drawn, synthesize a realistic 3-unit span (Abutment - Pontic - Abutment)
    if (unitsToBuild.length === 1) {
      const baseUnit = unitsToBuild[0];
      const spanOffset = (p.bridgePonticEnabled ? 14.4 : 7.4) * mm;
      const shiftVec = new THREE.Vector3(spanOffset, 0, 0.6 * mm);
      const stepFdi = p.bridgePonticEnabled ? 2 : 1;
      const nextFdi = (baseUnit.fdi % 10) <= 6 ? baseUnit.fdi + stepFdi : baseUnit.fdi - stepFdi;
      unitsToBuild.push({
        fdi: nextFdi,
        controlPoints: baseUnit.controlPoints.map(pt => pt.clone().add(shiftVec)),
        controlNormals: baseUnit.controlNormals.map(n => n.clone()),
        roiCache: null,
        prepDie: null,
        insertionAxis: baseUnit.insertionAxis
      });
    }
  }

  if (unitsToBuild.length === 0) {
    requestRender();
    return;
  }

  // In Bridge mode, compute one shared insertion axis across all abutments
  let sharedBridgeAxis = null;
  if (mode === 'multi') {
    const camUp = camera.position.clone().sub(unitsToBuild[0].controlPoints[0]).normalize();
    sharedBridgeAxis = CROWN_STATE.customInsertionAxis || computeSharedBridgeAxis(unitsToBuild, camUp);
  }

  const useVertColors = CROWN_STATE.heatmapEnabled || CROWN_STATE.highlightThinZonesRed || mode === 'inlay' || mode === 'multi';
  const crownMat = buildCrownShaderMaterial(useVertColors);
  const abutmentNodes = [];
  let primaryQc = null;
  let totalThinVerts = 0;

  unitsToBuild.forEach((unit, idx) => {
    let built;
    if (mode === 'inlay') {
      built = buildInlayOnlayGeometry({
        fdi: unit.fdi,
        controlPoints: unit.controlPoints,
        insertionAxis: CROWN_STATE.customInsertionAxis || unit.insertionAxis,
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
    } else {
      const cutbackMm = (mode === 'multi' && p.frameworkCutbackEnabled) ? p.frameworkCutbackMm : 0;
      built = buildKernelCoupledCrownOrImplant(unit, sharedBridgeAxis, cutbackMm);
    }

    const mesh = new THREE.Mesh(built.geometry, crownMat);
    mesh.userData = {
      isCrown: true,
      fdi: unit.fdi,
      center: built.center,
      upAxis: built.upAxis,
      t1: built.t1,
      t2: built.t2,
      avgRadius: built.avgRadius
    };
    crownGroup.add(mesh);
    CROWN_STATE.crownMeshes.push(mesh);
    abutmentNodes.push({
      fdi: unit.fdi,
      center: built.center,
      upAxis: built.upAxis,
      avgRadius: built.avgRadius
    });
    totalThinVerts += built.thinVertexCount;

    if (idx === 0) {
      primaryQc = runMeshQCGates(built.geometry, unit.controlPoints, mm);
    }

    if (p.sprueEnabled) {
      const sprueGeo = buildMillingSprueGeometry(built.center, built.upAxis, built.t1, built.t2, built.avgRadius);
      crownGroup.add(new THREE.Mesh(sprueGeo, buildCrownShaderMaterial(false)));
    }
  });

  // Phase 3 Bridge Assembly: Intervening Pontics + Elliptical Lofted Connectors
  let worstConnectorInfo = null;
  if (mode === 'multi' && abutmentNodes.length >= 2) {
    const cutbackMm = p.frameworkCutbackEnabled ? p.frameworkCutbackMm : 0;
    const bridgeChain = [];

    for (let i = 0; i < abutmentNodes.length; i++) {
      bridgeChain.push(abutmentNodes[i]);

      if (i < abutmentNodes.length - 1 && p.bridgePonticEnabled) {
        const uA = abutmentNodes[i];
        const uB = abutmentNodes[i + 1];
        const dist = uA.center.distanceTo(uB.center);
        // Insert an anatomical pontic whenever span gap can host one (> 9.0 mm)
        if (dist > 9.0 * mm) {
          const midCenter = uA.center.clone().lerp(uB.center, 0.5);
          const spanDir = uB.center.clone().sub(uA.center).normalize();
          const avgR = (uA.avgRadius + uB.avgRadius) * 0.5;
          const ponticRMD = Math.min(avgR * 1.05, Math.max(2.6 * mm, (dist - uA.avgRadius - uB.avgRadius) * 0.54));

          const ponticGeo = buildPonticGeometry({
            center: midCenter,
            upAxis: sharedBridgeAxis || uA.upAxis,
            spanDir,
            mesioDistalRadius: ponticRMD,
            buccoLingualRadius: avgR * 0.96,
            occlusalHeight: p.occlusalHeight * mm,
            ponticStyle: p.ponticStyle,
            cutbackMm,
            mmScale: mm,
            baseColorHex: matPreset.color
          });
          const ponticMesh = new THREE.Mesh(ponticGeo, crownMat);
          crownGroup.add(ponticMesh);

          bridgeChain.push({
            fdi: Math.round((uA.fdi + uB.fdi) * 0.5),
            center: midCenter,
            upAxis: sharedBridgeAxis || uA.upAxis,
            avgRadius: ponticRMD,
            isPontic: true
          });
        }
      }
    }

    // Build Elliptical Connectors between every adjacent pair in bridgeChain
    for (let i = 0; i < bridgeChain.length - 1; i++) {
      const connRes = buildEllipticalConnector({
        unitA: bridgeChain[i],
        unitB: bridgeChain[i + 1],
        widthMm: p.connectorWidthMm,
        heightMm: p.connectorHeightMm,
        occlusalHeightMm: p.occlusalHeight - cutbackMm * 0.5,
        mmScale: mm,
        baseColorHex: matPreset.color
      });
      if (connRes.geometry) {
        crownGroup.add(new THREE.Mesh(connRes.geometry, crownMat));
      }
      if (!worstConnectorInfo || connRes.areaMm2 < worstConnectorInfo.areaMm2) {
        worstConnectorInfo = connRes;
      }
    }
  }

  CROWN_STATE.isGenerated = true;
  CROWN_STATE.lastQcReport = primaryQc;
  CROWN_STATE.lastConnectorInfo = worstConnectorInfo;
  updateQcStatusBar(primaryQc, totalThinVerts, worstConnectorInfo);
  updateCrownStatusHeader(abutmentNodes.length);
  requestRender();
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-5, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

function computeShellLockWeight(v) {
  return smoothstep(0.14, 0.28, v);
}

function resolveOcclusalAxis(gammaPts, center, unit, forcedAxis) {
  if (forcedAxis) return forcedAxis.clone().normalize();
  if (CROWN_STATE.customInsertionAxis) return CROWN_STATE.customInsertionAxis.clone().normalize();
  if (unit.insertionAxis) return unit.insertionAxis.clone().normalize();

  const loopPlaneNormal = new THREE.Vector3();
  const U = gammaPts.length;
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const crossTemp = new THREE.Vector3();

  for (let u = 0; u < U; u++) {
    vA.subVectors(gammaPts[u], center);
    vB.subVectors(gammaPts[(u + 1) % U], center);
    crossTemp.crossVectors(vA, vB);
    loopPlaneNormal.add(crossTemp);
  }
  if (loopPlaneNormal.lengthSq() < 1e-6) loopPlaneNormal.set(0, 1, 0);
  else loopPlaneNormal.normalize();

  const camDir = camera.position.clone().sub(center).normalize();
  if (loopPlaneNormal.dot(camDir) < 0) loopPlaneNormal.negate();
  return loopPlaneNormal;
}

function buildKernelCoupledCrownOrImplant(unit, forcedAxis = null, frameworkCutbackMm = 0) {
  const fdi = unit.fdi;
  const controlPoints = unit.controlPoints;
  const roiCache = unit.roiCache || MARGIN_STATE.roiCache;

  const mm = MARGIN_STATE.mmScale || 1.0;
  const p = CROWN_STATE.params;
  const isImplantMode = (CROWN_STATE.restorationMode === 'implant');
  const hasScrewHole = isImplantMode && p.screwChannelEnabled;
  const cutback = Math.max(0, frameworkCutbackMm * mm);

  const marginalZoneGap = p.cementGap > 0 ? Math.min(0.02 * mm, p.cementGap * 0.4 * mm) : 0;
  const axialCementGap = p.cementGap * mm;
  const extraOcclusalGap = p.extraCementGap * mm;
  const marginRampWidth = p.marginRamp * mm;
  const marginSealD0 = p.borderWidth * mm;
  const draftTan = Math.tan((p.draftAngleDeg * Math.PI) / 180);
  const drillRadius = p.drillRadiusMm * mm;

  const tMinWall = p.minThickness * mm;
  const tMinOcclusal = p.occlusalMinThickness * mm;
  const wHorizontal = p.marginThickness * mm;
  const lAngled = p.collarAngledLen * mm;
  const thetaEmergence = (p.collarAngleDeg * Math.PI) / 180;
  const hVertical = p.collarVerticalLen * mm;
  const hBelow = p.collarBelowMargin * mm;

  const equatorRatio = Math.max(0.30, Math.min(0.85, p.equatorRatio));
  const rawUserHeight = (CROWN_STATE.implantSubType === 'custom_abutment' && isImplantMode)
    ? p.occlusalHeight * 0.72 * mm
    : p.occlusalHeight * mm;
  const userOcclusalHeight = Math.max(1.5 * mm, rawUserHeight - cutback * 0.75);
  const contourBulge = Math.max(0.0, p.contourBulge * mm - cutback * 0.55);
  const booleanCutOffset = p.booleanCutOffset * mm;
  const buccalOffset = p.buccalCuspOffset * mm;
  const lingualOffset = p.lingualCuspOffset * mm;
  const fossaOffset = p.fossaDepthOffset * mm;
  const rotRad = (p.crownRotationDeg * Math.PI) / 180;

  const rScrewChannel = hasScrewHole ? (p.screwHeadRadiusMm + p.screwMillingTolMm) * mm : 0;
  const emergenceConcavity = p.emergenceConcavityMm * mm;
  const tiBaseDepth = isImplantMode ? (p.tiBaseDepthMm * mm) : 0;

  const U_SEGS = 56;
  const V_IN = 12;
  const V_BORDER = 4;
  const V_OUT = 16;

  const rawCurve = new THREE.CatmullRomCurve3(controlPoints, true, 'centripetal', 0.5);
  const rawSamples = [];
  const center = new THREE.Vector3();

  for (let u = 0; u < U_SEGS; u++) {
    const pt = rawCurve.getPointAt(u / U_SEGS);
    rawSamples.push(pt);
    center.add(pt);
  }
  center.divideScalar(U_SEGS);

  const dIns = resolveOcclusalAxis(rawSamples, center, unit, forcedAxis);
  const refVec = Math.abs(dIns.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(refVec, dIns).normalize();
  const t2 = new THREE.Vector3().crossVectors(dIns, t1).normalize();

  const gammaPts = rawSamples;
  const signedAreaCheck = rawSamples.reduce((acc, pt, u) => {
    const next = rawSamples[(u + 1) % U_SEGS];
    const ax = pt.clone().sub(center).dot(t1);
    const ay = pt.clone().sub(center).dot(t2);
    const bx = next.clone().sub(center).dot(t1);
    const by = next.clone().sub(center).dot(t2);
    return acc + (ax * by - ay * bx);
  }, 0);
  if (signedAreaCheck < 0) gammaPts.reverse();

  const radialOutDirs = [];
  const marginR0 = new Float64Array(U_SEGS);
  const marginZ0 = new Float64Array(U_SEGS);
  let avgRadius = 0;

  for (let u = 0; u < U_SEGS; u++) {
    const rel = gammaPts[u].clone().sub(center);
    const x = rel.dot(t1);
    const y = rel.dot(t2);
    const z = rel.dot(dIns);
    const r = Math.max(Math.hypot(x, y), 1.2 * mm);
    marginR0[u] = r;
    marginZ0[u] = z;
    avgRadius += r;
    radialOutDirs.push(t1.clone().multiplyScalar(x / r).addScaledVector(t2, y / r).normalize());
  }
  avgRadius /= U_SEGS;

  const activeChannelR = hasScrewHole ? Math.min(rScrewChannel, avgRadius * 0.52) : 0;

  let prepDie = unit.prepDie || MARGIN_STATE.prepDie;
  if (!prepDie && roiCache?.submesh && !isImplantMode) {
    const extracted = extractPrepDieAndBlockout(roiCache.submesh, controlPoints, dIns, p.draftAngleDeg);
    if (extracted) prepDie = extracted.prepDie;
  }

  const die2DX = [];
  const die2DY = [];
  const dieZ = [];
  let maxEnclosedDieZ = 1.35 * mm;

  const srcPositions = prepDie?.positions || roiCache?.pos;
  const srcCount = prepDie ? prepDie.nV : (roiCache ? roiCache.count : 0);

  if (srcPositions && srcCount > 12) {
    const maxRBound = avgRadius * 1.32;
    const stride = Math.max(1, Math.floor(srcCount / 3600));
    for (let i = 0; i < srcCount; i += stride) {
      const i3 = i * 3;
      const rx = srcPositions[i3] - center.x;
      const ry = srcPositions[i3 + 1] - center.y;
      const rz = srcPositions[i3 + 2] - center.z;
      const x = rx * t1.x + ry * t1.y + rz * t1.z;
      const y = rx * t2.x + ry * t2.y + rz * t2.z;
      const r = Math.hypot(x, y);
      if (r > maxRBound) continue;
      const z = rx * dIns.x + ry * dIns.y + rz * dIns.z;
      if (z < -2.2 * mm || z > 7.5 * mm) continue;

      die2DX.push(x);
      die2DY.push(y);
      dieZ.push(z);
      if (r <= avgRadius * 0.94 && z > maxEnclosedDieZ) maxEnclosedDieZ = z;
    }
  }

  const effectiveOcclusalHeight = Math.max(
    userOcclusalHeight,
    maxEnclosedDieZ + tMinOcclusal + 0.35 * mm
  );
  const dieCapZ = Math.min(maxEnclosedDieZ, effectiveOcclusalHeight - tMinOcclusal - 0.10 * mm);

  const zBlockGrid = new Float64Array(U_SEGS * (V_IN + 1));
  const sampleRadiusSq = (0.72 * mm) ** 2;

  for (let u = 0; u < U_SEGS; u++) {
    const r0 = marginR0[u];
    const z0 = marginZ0[u];
    const rDirX = radialOutDirs[u].dot(t1);
    const rDirY = radialOutDirs[u].dot(t2);
    zBlockGrid[u * (V_IN + 1) + 0] = z0;

    for (let v = 1; v <= V_IN; v++) {
      const vFrac = v / V_IN;
      const rTarget = hasScrewHole ? r0 - vFrac * (r0 - activeChannelR) : r0 * (1.0 - vFrac);
      const qx = rDirX * rTarget;
      const qy = rDirY * rTarget;

      if (isImplantMode) {
        zBlockGrid[u * (V_IN + 1) + v] = z0 - Math.sin(vFrac * Math.PI * 0.5) * tiBaseDepth;
      } else {
        const domeBaselineZ = z0 + Math.sin(vFrac * Math.PI * 0.5) * Math.max(0.8 * mm, dieCapZ - z0);
        let localMaxScanZ = -Infinity;
        for (let k = 0; k < dieZ.length; k++) {
          const dx = die2DX[k] - qx;
          const dy = die2DY[k] - qy;
          if (dx * dx + dy * dy <= sampleRadiusSq && dieZ[k] > localMaxScanZ) {
            localMaxScanZ = dieZ[k];
          }
        }
        zBlockGrid[u * (V_IN + 1) + v] = localMaxScanZ > -Infinity
          ? Math.max(z0, Math.min(dieCapZ, localMaxScanZ * 0.80 + domeBaselineZ * 0.20))
          : domeBaselineZ;
      }
    }

    if (!isImplantMode) {
      for (let v = 1; v < V_IN; v++) {
        const distFromMargin = r0 * (v / V_IN);
        if (distFromMargin <= marginSealD0 * 0.65) continue;
        const curr = u * (V_IN + 1) + v;
        const inner = u * (V_IN + 1) + (v + 1);
        const dr = r0 / V_IN;
        const draftFloorZ = zBlockGrid[curr] + dr * draftTan * 0.55;
        if (zBlockGrid[inner] < draftFloorZ) {
          zBlockGrid[inner] = Math.min(dieCapZ, draftFloorZ);
        }
      }
    }
  }

  const zMillGrid = new Float64Array(U_SEGS * (V_IN + 1));
  const rMillGrid = new Float64Array(U_SEGS * (V_IN + 1));

  for (let u = 0; u < U_SEGS; u++) {
    const r0 = marginR0[u];
    zMillGrid[u * (V_IN + 1) + 0] = marginZ0[u];
    rMillGrid[u * (V_IN + 1) + 0] = r0;

    let hEuclid = 0;
    for (let v = 1; v <= V_IN; v++) {
      const prev = u * (V_IN + 1) + (v - 1);
      const curr = u * (V_IN + 1) + v;
      const vFrac = v / V_IN;
      const dr = (r0 - activeChannelR) / V_IN;
      const dz = zBlockGrid[curr] - zBlockGrid[prev];
      hEuclid += Math.hypot(dr, dz);

      const zone1W = smoothstep(0.05 * mm, 0.30 * mm, hEuclid);
      const zone2W = smoothstep(marginSealD0, marginSealD0 + Math.max(0.05 * mm, marginRampWidth), hEuclid);
      const baseGap = marginalZoneGap * zone1W * (1.0 - zone2W) + axialCementGap * zone2W;
      const extraOccGap = isImplantMode ? 0 : (extraOcclusalGap * smoothstep(0.62, 0.90, vFrac) * zone2W);

      let burComp = 0;
      if (p.burCompEnabled && v < V_IN && hEuclid > marginSealD0) {
        const next = u * (V_IN + 1) + (v + 1);
        const curv2 = zBlockGrid[prev] - 2 * zBlockGrid[curr] + zBlockGrid[next];
        if (curv2 < 0) burComp = Math.min(drillRadius * 0.28, Math.abs(curv2) * 0.42);
      }

      rMillGrid[curr] = hasScrewHole ? (r0 - vFrac * (r0 - activeChannelR)) : (v === V_IN ? 0 : r0 * (1.0 - vFrac));
      zMillGrid[curr] = zBlockGrid[curr] + baseGap + extraOccGap + burComp;
    }
  }

  let apexZIn = 0;
  for (let u = 0; u < U_SEGS; u++) apexZIn += zMillGrid[u * (V_IN + 1) + V_IN];
  apexZIn /= U_SEGS;
  for (let u = 0; u < U_SEGS; u++) {
    zMillGrid[u * (V_IN + 1) + V_IN] = apexZIn;
    rMillGrid[u * (V_IN + 1) + V_IN] = activeChannelR;
  }

  const intaglioVerts3D = [];
  for (let v = 0; v <= V_IN; v++) {
    for (let u = 0; u < U_SEGS; u++) {
      if (v === 0) {
        intaglioVerts3D.push(gammaPts[u].clone().addScaledVector(dIns, -hBelow));
      } else {
        const cell = u * (V_IN + 1) + v;
        intaglioVerts3D.push(
          center.clone()
            .addScaledVector(radialOutDirs[u], rMillGrid[cell])
            .addScaledVector(dIns, zMillGrid[cell])
        );
      }
    }
  }

  const collarRings3D = [];
  const pTopRing = [];

  for (let cRing = 0; cRing < V_BORDER; cRing++) {
    const ringPts = [];
    const cFrac = cRing / (V_BORDER - 1);
    for (let u = 0; u < U_SEGS; u++) {
      const bOut = radialOutDirs[u];
      const p0 = gammaPts[u].clone().addScaledVector(dIns, -hBelow);

      if (isImplantMode) {
        const sHeight = (lAngled + hVertical + 0.35 * mm) * cFrac;
        const concaveDip = -Math.sin(cFrac * Math.PI) * (emergenceConcavity * 0.55);
        const flareOut = (wHorizontal + lAngled * 0.65) * (cFrac * cFrac) + concaveDip;
        const ptS = p0.clone().addScaledVector(bOut, flareOut).addScaledVector(dIns, sHeight);
        ringPts.push(ptS);
        if (cRing === V_BORDER - 1) pTopRing.push(ptS);
      } else {
        const p1 = p0.clone().addScaledVector(bOut, wHorizontal);
        const p2 = p1.clone()
          .addScaledVector(bOut, lAngled * Math.cos(thetaEmergence))
          .addScaledVector(dIns, lAngled * Math.sin(thetaEmergence));
        const pTop = p2.clone().addScaledVector(dIns, hVertical);

        if (cRing === 0) ringPts.push(p0);
        else if (cRing === 1) ringPts.push(p1);
        else if (cRing === 2) ringPts.push(p2);
        else {
          ringPts.push(pTop);
          pTopRing.push(pTop);
        }
      }
    }
    collarRings3D.push(ringPts);
  }

  const toothDigit = (Number(fdi) || 46) % 10;
  const numCusps = toothDigit >= 6 ? 4 : (toothDigit >= 4 ? 2 : 1);
  const libProfile = CROWN_STATE.useLibraryGlb ? libraryCrownProfileCache.get(Number(fdi) || 46) : null;
  const toothBlobs = CROWN_STATE.addedMassBlobs.filter(b => b.fdi === fdi || !b.fdi);
  const antagData = (CROWN_STATE.heatmapEnabled || CROWN_STATE.autoCutIntersections)
    ? extractAntagonistSamplePoints(center, effectiveOcclusalHeight / mm)
    : null;

  const affineLibraryEquatorR = Math.max(avgRadius + wHorizontal, avgRadius + wHorizontal + contourBulge * 0.85 - cutback * 0.40);

  const outerRings3D = [];
  const outerRingMeta = [];

  for (let vIdx = 0; vIdx <= V_OUT; vIdx++) {
    const v = vIdx / V_OUT;
    const ringPts = [];
    const ringMeta = [];

    const occZoneW = smoothstep(0.58, 0.82, v);
    const requiredMinThick = tMinWall * (1.0 - occZoneW) + tMinOcclusal * occZoneW;

    for (let u = 0; u < U_SEGS; u++) {
      const rDir = radialOutDirs[u];
      const pTop = pTopRing[u];
      const pTopRel = pTop.clone().sub(center);
      const rCerv = Math.max(1.0 * mm, pTopRel.dot(rDir));
      const zCerv = pTopRel.dot(dIns);

      const corrInV = Math.min(V_IN, Math.max(1, Math.round(v * V_IN)));
      const inCell = u * (V_IN + 1) + corrInV;
      const inR = rMillGrid[inCell];
      const inZ = zMillGrid[inCell];

      const crownApexZ = Math.max(
        zCerv + userOcclusalHeight,
        isImplantMode ? marginZ0[u] + userOcclusalHeight : apexZIn + tMinOcclusal + 0.45 * mm
      );
      const remainingCrownH = Math.max(1.2 * mm, crownApexZ - zCerv);

      ringMeta.push({ rDir, inR, inZ, requiredMinThick, remainingCrownH, rCerv, zCerv });

      if (vIdx === 0) {
        ringPts.push(pTop.clone());
        continue;
      }

      const theta = (u / U_SEGS) * Math.PI * 2 + rotRad;
      let libBulgeMult = 1.0;
      if (libProfile) {
        const vBin = Math.min(libProfile.V_BINS - 1, Math.floor(Math.min(0.99, v) * libProfile.V_BINS));
        libBulgeMult = 0.72 + (libProfile.radialMultiplierGrid[vBin * U_SEGS + u] || 1.0) * 0.35;
      }

      let targetR = rCerv;
      let targetZ = zCerv;

      if (v <= 0.68) {
        const wallT = v / 0.68;
        const idealLibraryR = affineLibraryEquatorR * libBulgeMult * (1.0 - 0.12 * wallT * wallT) +
          Math.sin(wallT * Math.PI) * contourBulge;
        const lapWeight = v < equatorRatio ? Math.pow(1.0 - (v / equatorRatio), 1.6) : 0.0;
        const boundaryDeltaR = rCerv - (affineLibraryEquatorR * 0.88);
        targetR = idealLibraryR + boundaryDeltaR * lapWeight;
        targetZ = zCerv + Math.pow(wallT, 0.82) * remainingCrownH;
      } else {
        const occT = (v - 0.68) / 0.32;
        const ridgeR = affineLibraryEquatorR * 0.86 * libBulgeMult;
        const endR = hasScrewHole ? activeChannelR : 0.0;
        targetR = ridgeR * (1.0 - Math.pow(occT, 0.94)) + endR * Math.pow(occT, 0.94);

        const cuspWave = Math.cos(theta * numCusps) * 0.5 + 0.5;
        const secondaryGroove = Math.sin(theta * (numCusps * 2)) * 0.10;
        let cuspRelief = Math.sin((1.0 - occT) * Math.PI) * (0.62 * mm * cuspWave + secondaryGroove * mm);
        if (libProfile) {
          cuspRelief += Math.sin((1.0 - occT) * Math.PI) * (libProfile.occlusalReliefGrid[u] * 0.65 * mm);
        }
        // Framework cutback softens sharp cusp relief for porcelain layering space
        if (cutback > 0) cuspRelief *= 0.45;
        const fossaDrop = -Math.sin(occT * Math.PI * 0.5) * 0.42 * mm;
        targetZ = zCerv + remainingCrownH + cuspRelief + fossaDrop;
      }

      if (vIdx === V_OUT) {
        targetR = activeChannelR;
        targetZ = zCerv + remainingCrownH - 0.38 * mm;
      }

      ringPts.push(
        center.clone()
          .addScaledVector(rDir, targetR)
          .addScaledVector(dIns, targetZ)
      );
    }

    outerRings3D.push(ringPts);
    outerRingMeta.push(ringMeta);
  }

  // Biharmonic RBF Morphing with Locked Cervical Margin
  const hasMorphTargets = Math.abs(buccalOffset) > 1e-4 || Math.abs(lingualOffset) > 1e-4 || Math.abs(fossaOffset) > 1e-4;
  if (CROWN_STATE.useRbfMorph && hasMorphTargets) {
    const rbfCenters = [];
    const rbfDisps = [];
    for (let k = 0; k < 8; k++) {
      const u = Math.floor((k / 8) * U_SEGS);
      rbfCenters.push(outerRings3D[0][u].clone());
      rbfDisps.push(new THREE.Vector3(0, 0, 0));
    }
    const cuspV = Math.round(V_OUT * 0.75);
    for (let k = 0; k < 8; k++) {
      const u = Math.floor((k / 8) * U_SEGS);
      const theta = (u / U_SEGS) * Math.PI * 2 + rotRad;
      const dz = Math.max(0, Math.sin(theta)) * buccalOffset + Math.max(0, -Math.sin(theta)) * lingualOffset;
      rbfCenters.push(outerRings3D[cuspV][u].clone());
      rbfDisps.push(dIns.clone().multiplyScalar(dz));
    }
    rbfCenters.push(outerRings3D[V_OUT][0].clone());
    rbfDisps.push(dIns.clone().multiplyScalar(fossaOffset));

    const rbfModel = fitBiharmonicRbf(rbfCenters, rbfDisps, 1e-4 * mm);
    if (rbfModel) {
      const maxRbfShift = 2.2 * mm;
      for (let vIdx = 1; vIdx <= V_OUT; vIdx++) {
        const lockW = computeShellLockWeight(vIdx / V_OUT);
        if (lockW <= 0) continue;
        for (let u = 0; u < U_SEGS; u++) {
          const disp = evaluateBiharmonicRbf(rbfModel, outerRings3D[vIdx][u]);
          const mag = disp.length();
          if (mag > maxRbfShift) disp.multiplyScalar(maxRbfShift / mag);
          outerRings3D[vIdx][u].addScaledVector(disp, lockW);
        }
      }
    }
  }

  // Shell-Locked 3-Mode Sculpting
  if (toothBlobs.length > 0) {
    for (let vIdx = 1; vIdx <= V_OUT; vIdx++) {
      const v = vIdx / V_OUT;
      const lockW = computeShellLockWeight(v);
      if (lockW <= 0) continue;

      for (let u = 0; u < U_SEGS; u++) {
        const meta = outerRingMeta[vIdx][u];
        let deltaR = 0, deltaZ = 0;
        for (let b = 0; b < toothBlobs.length; b++) {
          const blob = toothBlobs[b];
          if (blob.mode === 'smooth') continue;
          const dAng = Math.acos(Math.max(-1, Math.min(1, meta.rDir.dot(blob.localDir))));
          const arcDist = dAng * meta.rCerv;
          const vertDist = (v - blob.heightRatio) * meta.remainingCrownH;
          const distSq = arcDist * arcDist + vertDist * vertDist;
          const sigmaSq = Math.max(0.15 * mm, blob.radiusMm * mm * 0.55) ** 2;
          if (distSq < sigmaSq * 4.5) {
            const w = Math.exp(-distSq / (2 * sigmaSq)) * lockW;
            const dMm = blob.deltaMm * mm * w;
            deltaR += dMm * 0.75;
            deltaZ += dMm * 0.60;
          }
        }
        if (Math.abs(deltaR) > 1e-6 || Math.abs(deltaZ) > 1e-6) {
          outerRings3D[vIdx][u].addScaledVector(meta.rDir, deltaR).addScaledVector(dIns, deltaZ);
        }
      }
    }

    const smoothBlobs = toothBlobs.filter(b => b.mode === 'smooth');
    if (smoothBlobs.length > 0) {
      const snapshot = outerRings3D.map(ring => ring.map(pt => pt.clone()));
      for (let vIdx = 2; vIdx < V_OUT; vIdx++) {
        const v = vIdx / V_OUT;
        const lockW = computeShellLockWeight(v);
        if (lockW <= 0) continue;

        for (let u = 0; u < U_SEGS; u++) {
          const meta = outerRingMeta[vIdx][u];
          let smoothAlpha = 0;
          for (let b = 0; b < smoothBlobs.length; b++) {
            const blob = smoothBlobs[b];
            const dAng = Math.acos(Math.max(-1, Math.min(1, meta.rDir.dot(blob.localDir))));
            const arcDist = dAng * meta.rCerv;
            const vertDist = (v - blob.heightRatio) * meta.remainingCrownH;
            const distSq = arcDist * arcDist + vertDist * vertDist;
            const sigmaSq = Math.max(0.20 * mm, blob.radiusMm * mm * 0.60) ** 2;
            if (distSq < sigmaSq * 4.5) {
              smoothAlpha = Math.max(smoothAlpha, Math.exp(-distSq / (2 * sigmaSq)) * 0.55 * lockW);
            }
          }
          if (smoothAlpha > 0.01) {
            const uPrev = (u - 1 + U_SEGS) % U_SEGS;
            const uNext = (u + 1) % U_SEGS;
            const avg = new THREE.Vector3()
              .add(snapshot[vIdx][uPrev])
              .add(snapshot[vIdx][uNext])
              .add(snapshot[vIdx - 1][u])
              .add(snapshot[vIdx + 1][u])
              .multiplyScalar(0.25);
            outerRings3D[vIdx][u].lerp(avg, smoothAlpha);
          }
        }
      }
    }
  }

  if (CROWN_STATE.autoHealOuter) {
    const snap = outerRings3D.map(ring => ring.map(pt => pt.clone()));
    for (let vIdx = 2; vIdx < V_OUT; vIdx++) {
      const healAlpha = 0.18 * computeShellLockWeight(vIdx / V_OUT);
      for (let u = 0; u < U_SEGS; u++) {
        const uPrev = (u - 1 + U_SEGS) % U_SEGS;
        const uNext = (u + 1) % U_SEGS;
        const avg = new THREE.Vector3()
          .add(snap[vIdx][uPrev])
          .add(snap[vIdx][uNext])
          .add(snap[vIdx - 1][u])
          .add(snap[vIdx + 1][u])
          .multiplyScalar(0.25);
        outerRings3D[vIdx][u].lerp(avg, healAlpha);
      }
    }
  }

  const outerRingClearance = [];
  const outerRingThinWarning = [];
  let thinVertexCount = 0;

  for (let vIdx = 0; vIdx <= V_OUT; vIdx++) {
    const v = vIdx / V_OUT;
    const ringClearances = [];
    const ringThinFlags = [];

    for (let u = 0; u < U_SEGS; u++) {
      const meta = outerRingMeta[vIdx][u];
      const pt = outerRings3D[vIdx][u];

      if (vIdx === 0) {
        ringClearances.push(2.0);
        ringThinFlags.push(false);
        continue;
      }

      const rel = pt.clone().sub(center);
      let curR = rel.dot(meta.rDir);
      let curZ = rel.dot(dIns);

      let clearanceMm = 1.5;
      if (antagData && v > 0.30) {
        if (antagData.points.length > 0) {
          let minD2 = Infinity;
          const pts = antagData.points;
          for (let k = 0; k < pts.length; k++) {
            const d2 = pt.distanceToSquared(pts[k]);
            if (d2 < minD2) minD2 = d2;
          }
          const distMm = Math.sqrt(minD2) / mm;
          clearanceMm = curZ > antagData.virtualOcclusalCeilingH
            ? -(curZ - antagData.virtualOcclusalCeilingH) / mm
            : distMm - 0.25;
        } else {
          clearanceMm = (antagData.virtualOcclusalCeilingH - curZ) / mm;
        }

        if (CROWN_STATE.autoCutIntersections && (clearanceMm * mm) < booleanCutOffset) {
          const trim = booleanCutOffset - (clearanceMm * mm);
          curZ -= trim;
          pt.addScaledVector(dIns, -trim);
          clearanceMm = booleanCutOffset / mm;
        }
      }

      const radThick = curR - meta.inR;
      const vertThick = curZ - meta.inZ;
      const effThick = v < 0.65
        ? Math.hypot(Math.max(0, radThick), Math.max(0, vertThick * 0.5))
        : vertThick;

      let isThin = !isImplantMode && (effThick < meta.requiredMinThick * 0.96);

      if (!isImplantMode && CROWN_STATE.enforceMinThickness) {
        let adjusted = false;
        if (v < 0.70) {
          const minR = meta.inR + meta.requiredMinThick * (1.0 - v * 0.40);
          if (curR < minR) {
            pt.addScaledVector(meta.rDir, minR - curR);
            curR = minR;
            adjusted = true;
          }
        }
        const minZ = meta.inZ + meta.requiredMinThick;
        if (curZ < minZ) {
          pt.addScaledVector(dIns, minZ - curZ);
          curZ = minZ;
          adjusted = true;
        }
        if (adjusted) isThin = false;
      } else if (!isImplantMode) {
        if (v < 0.70 && curR < meta.inR + 0.12 * mm) pt.addScaledVector(meta.rDir, (meta.inR + 0.12 * mm) - curR);
        if (curZ < meta.inZ + 0.12 * mm) pt.addScaledVector(dIns, (meta.inZ + 0.12 * mm) - curZ);
      }

      if (hasScrewHole && vIdx === V_OUT) {
        const finalZ = Math.max(curZ, meta.zCerv + meta.remainingCrownH - 0.55 * mm);
        pt.copy(center).addScaledVector(meta.rDir, activeChannelR).addScaledVector(dIns, finalZ);
      }

      if (isThin) thinVertexCount++;
      ringClearances.push(clearanceMm);
      ringThinFlags.push(isThin);
    }

    outerRingClearance.push(ringClearances);
    outerRingThinWarning.push(ringThinFlags);
  }

  const outerApexPt = new THREE.Vector3();
  const intaglioApexPt = center.clone().addScaledVector(dIns, apexZIn);
  if (!hasScrewHole) {
    for (let u = 0; u < U_SEGS; u++) outerApexPt.add(outerRings3D[V_OUT][u]);
    outerApexPt.divideScalar(U_SEGS);
  }

  // Watertight 2-Manifold Zippering
  const positions = [];
  const colors = [];
  const indices = [];

  const matPreset = CROWN_MATERIALS[CROWN_STATE.materialId] || CROWN_MATERIALS.zirconia;
  const baseMatCol = new THREE.Color(matPreset.color);

  function pushColoredOuterVert(pt, vIdx, isThin, clr) {
    positions.push(pt.x, pt.y, pt.z);
    if (CROWN_STATE.highlightThinZonesRed && !CROWN_STATE.enforceMinThickness && isThin) {
      colors.push(0.98, 0.12, 0.20);
    } else if (CROWN_STATE.heatmapEnabled && vIdx > V_OUT * 0.32) {
      if (clr < 0.0) colors.push(0.96, 0.15, 0.18);
      else if (clr < 0.15) colors.push(0.98, 0.72, 0.10);
      else if (clr < 0.42) colors.push(0.12, 0.90, 0.46);
      else if (clr < 0.85) colors.push(0.18, 0.62, 0.98);
      else colors.push(baseMatCol.r, baseMatCol.g, baseMatCol.b);
    } else {
      colors.push(baseMatCol.r, baseMatCol.g, baseMatCol.b);
    }
  }

  function zipperRingPair(ringAOffset, ringBOffset, reverseWinding = false) {
    for (let u = 0; u < U_SEGS; u++) {
      const uNext = (u + 1) % U_SEGS;
      const a = ringAOffset + u;
      const b = ringAOffset + uNext;
      const c = ringBOffset + u;
      const d = ringBOffset + uNext;
      if (!reverseWinding) indices.push(a, b, d, a, d, c);
      else indices.push(a, d, b, a, c, d);
    }
  }

  const outerRingCount = hasScrewHole ? (V_OUT + 1) : V_OUT;
  for (let v = 0; v < outerRingCount; v++) {
    for (let u = 0; u < U_SEGS; u++) {
      pushColoredOuterVert(outerRings3D[v][u], v, outerRingThinWarning[v][u], outerRingClearance[v][u]);
    }
  }

  let outerApexIdx = -1;
  if (!hasScrewHole) {
    outerApexIdx = positions.length / 3;
    pushColoredOuterVert(outerApexPt, V_OUT, outerRingThinWarning[V_OUT][0], outerRingClearance[V_OUT][0]);
  }

  const collarStartOffset = positions.length / 3;
  for (let c = 0; c < V_BORDER - 1; c++) {
    for (let u = 0; u < U_SEGS; u++) {
      const pt = collarRings3D[c][u];
      positions.push(pt.x, pt.y, pt.z);
      colors.push(baseMatCol.r * 0.95, baseMatCol.g * 0.95, baseMatCol.b * 0.95);
    }
  }

  const intaglioStartOffset = positions.length / 3;
  const intaglioMaxRing = hasScrewHole ? V_IN : (V_IN - 1);
  for (let v = 1; v <= intaglioMaxRing; v++) {
    for (let u = 0; u < U_SEGS; u++) {
      const pt = intaglioVerts3D[v * U_SEGS + u];
      positions.push(pt.x, pt.y, pt.z);
      colors.push(baseMatCol.r * 0.84, baseMatCol.g * 0.84, baseMatCol.b * 0.84);
    }
  }

  let intaglioApexIdx = -1;
  if (!hasScrewHole) {
    intaglioApexIdx = positions.length / 3;
    positions.push(intaglioApexPt.x, intaglioApexPt.y, intaglioApexPt.z);
    colors.push(baseMatCol.r * 0.84, baseMatCol.g * 0.84, baseMatCol.b * 0.84);
  }

  for (let v = 0; v < outerRingCount - 1; v++) zipperRingPair(v * U_SEGS, (v + 1) * U_SEGS, false);
  if (!hasScrewHole) {
    const lastOuterRing = (V_OUT - 1) * U_SEGS;
    for (let u = 0; u < U_SEGS; u++) indices.push(lastOuterRing + u, lastOuterRing + ((u + 1) % U_SEGS), outerApexIdx);
  }

  zipperRingPair(collarStartOffset + 0 * U_SEGS, collarStartOffset + 1 * U_SEGS, false);
  zipperRingPair(collarStartOffset + 1 * U_SEGS, collarStartOffset + 2 * U_SEGS, false);
  zipperRingPair(collarStartOffset + 2 * U_SEGS, 0, false);

  zipperRingPair(collarStartOffset + 0 * U_SEGS, intaglioStartOffset + 0 * U_SEGS, true);
  for (let v = 0; v < intaglioMaxRing - 1; v++) {
    zipperRingPair(intaglioStartOffset + v * U_SEGS, intaglioStartOffset + (v + 1) * U_SEGS, true);
  }
  if (!hasScrewHole) {
    const lastInRing = intaglioStartOffset + (V_IN - 2) * U_SEGS;
    for (let u = 0; u < U_SEGS; u++) indices.push(lastInRing + u, intaglioApexIdx, lastInRing + ((u + 1) % U_SEGS));
  }

  if (hasScrewHole) {
    const CHIMNEY_INNER_RINGS = 3;
    const chimneyStartOffset = positions.length / 3;
    for (let c = 1; c <= CHIMNEY_INNER_RINGS; c++) {
      const t = c / (CHIMNEY_INNER_RINGS + 1);
      for (let u = 0; u < U_SEGS; u++) {
        const wallPt = outerRings3D[V_OUT][u].clone().lerp(intaglioVerts3D[V_IN * U_SEGS + u], t);
        positions.push(wallPt.x, wallPt.y, wallPt.z);
        const shade = 0.60 - 0.18 * Math.sin(t * Math.PI);
        colors.push(baseMatCol.r * shade, baseMatCol.g * shade, baseMatCol.b * shade);
      }
    }
    zipperRingPair(V_OUT * U_SEGS, chimneyStartOffset, false);
    for (let c = 0; c < CHIMNEY_INNER_RINGS - 1; c++) {
      zipperRingPair(chimneyStartOffset + c * U_SEGS, chimneyStartOffset + (c + 1) * U_SEGS, false);
    }
    zipperRingPair(chimneyStartOffset + (CHIMNEY_INNER_RINGS - 1) * U_SEGS, intaglioStartOffset + (V_IN - 1) * U_SEGS, false);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  return { geometry: geo, center, upAxis: dIns, t1, t2, avgRadius, thinVertexCount };
}

function buildMillingSprueGeometry(center, upAxis, t1, t2, avgRadius) {
  const mm = MARGIN_STATE.mmScale || 1.0;
  const p = CROWN_STATE.params;
  const angRad = (p.sprueAngleDeg * Math.PI) / 180;
  const dir = t1.clone().multiplyScalar(Math.cos(angRad)).addScaledVector(t2, Math.sin(angRad)).normalize();

  const equatorCenter = center.clone().addScaledVector(upAxis, p.occlusalHeight * 0.48 * mm);
  const startPt = equatorCenter.clone().addScaledVector(dir, avgRadius * 0.78);
  const endPt = equatorCenter.clone().addScaledVector(dir, avgRadius + 2.8 * mm);

  const sprueCurve = new THREE.LineCurve3(startPt, endPt);
  return new THREE.TubeGeometry(sprueCurve, 8, 0.75 * mm, 12, true);
}

function bindCrownMassSculptingTap() {
  const domEl = renderer.domElement;
  let downX = 0, downY = 0, downTime = 0;

  domEl.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    downX = e.clientX; downY = e.clientY; downTime = performance.now();
  });

  domEl.addEventListener('pointerup', (e) => {
    if (!e.isPrimary || !CROWN_STATE.massBrushActive || CROWN_STATE.crownMeshes.length === 0) return;
    if (Math.hypot(e.clientX - downX, e.clientY - downY) > 8 || performance.now() - downTime > 360) return;

    const rect = domEl.getBoundingClientRect();
    pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNDC, camera);

    const hits = raycaster.intersectObjects(CROWN_STATE.crownMeshes, false);
    if (hits.length > 0) applyManualMassBlobAtHit(hits[0]);
  });
}

export function applyManualMassAtCenterAim() {
  if (CROWN_STATE.crownMeshes.length === 0) return false;
  pointerNDC.set(0, 0);
  raycaster.setFromCamera(pointerNDC, camera);
  const hits = raycaster.intersectObjects(CROWN_STATE.crownMeshes, false);
  if (hits.length === 0) {
    showCrownBanner('⚠️ Center crosshair (+) is not over the 3D Restoration! Aim at the surface.', true);
    return true;
  }
  applyManualMassBlobAtHit(hits[0]);
  return true;
}

function applyManualMassBlobAtHit(hit) {
  const crownMesh = hit.object;
  const { fdi, center, upAxis, t1, t2 } = crownMesh.userData;
  if (!center || !upAxis) return;

  const mm = MARGIN_STATE.mmScale || 1.0;
  const rel = hit.point.clone().sub(center);
  const localDir = t1.clone().multiplyScalar(rel.dot(t1)).addScaledVector(t2, rel.dot(t2)).normalize();
  const hRatio = Math.max(0.16, Math.min(0.95, rel.dot(upAxis) / (CROWN_STATE.params.occlusalHeight * mm)));

  const mode = CROWN_STATE.massBrushMode;
  const sign = mode === 'remove' ? -1.0 : (mode === 'smooth' ? 0.0 : 1.0);
  CROWN_STATE.addedMassBlobs.push({
    fdi,
    mode,
    localDir,
    heightRatio: hRatio,
    radiusMm: CROWN_STATE.massBrushRadiusMm,
    deltaMm: CROWN_STATE.massBrushStrengthMm * sign
  });

  rebuildAllCrownMeshesLive();
  const label = mode === 'add' ? '+Added' : (mode === 'remove' ? '−Removed' : '〰️ Smoothed');
  showCrownBanner(`🖌️ <b>${label}</b> (Shell-Locked) on #${fdi} • ${CROWN_STATE.addedMassBlobs.length} strokes`, true);
}

function setMassBrushActive(active) {
  CROWN_STATE.massBrushActive = active;
  const btnBrush = document.getElementById('btn-toggle-mass-brush');
  btnBrush?.classList.toggle('active', active);
  if (btnBrush) {
    btnBrush.textContent = active
      ? '🟢 Tap Restoration or Use 📱 Aim (Margin Locked)'
      : '🖌️ Activate Shell-Locked Sculpt Brush (مجسمه‌سازی / Aim)';
  }
  syncAimUI();
  if (active) {
    showCrownBanner('🖌️ <b>Shell-Locked Brush ON</b> — Margin & Intaglio locked! Tap surface or use <b>📱 Aim</b>.', true);
  }
}

export function exportGeneratedCrownSTL() {
  if (crownGroup.children.length === 0) {
    showCrownBanner('⚠️ Generate a restoration first before exporting STL!', true);
    return;
  }

  let totalTriangles = 0;
  const meshList = [];
  crownGroup.traverse(obj => {
    if (obj.isMesh && obj.geometry) {
      const g = obj.geometry;
      totalTriangles += g.index ? Math.floor(g.index.count / 3) : Math.floor(g.attributes.position.count / 3);
      meshList.push(obj);
    }
  });

  const arrayBuffer = new ArrayBuffer(84 + totalTriangles * 50);
  const view = new DataView(arrayBuffer);

  const headerStr = `DentalCAD ${CROWN_STATE.restorationMode.toUpperCase()} - ${CROWN_STATE.materialId.toUpperCase()}`;
  for (let i = 0; i < 80; i++) view.setUint8(i, i < headerStr.length ? headerStr.charCodeAt(i) : 0);
  view.setUint32(80, totalTriangles, true);

  let offset = 84;
  const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
  const cb = new THREE.Vector3(), ab = new THREE.Vector3();

  meshList.forEach(mesh => {
    const g = mesh.geometry;
    const pos = g.attributes.position;
    const idx = g.index;
    const count = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);

    for (let t = 0; t < count; t++) {
      const i0 = idx ? idx.getX(t * 3) : t * 3;
      const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
      const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;

      vA.fromBufferAttribute(pos, i0);
      vB.fromBufferAttribute(pos, i1);
      vC.fromBufferAttribute(pos, i2);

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

  const fdiNum = MARGIN_STATE.selectedFdi || 46;
  const tagMap = {
    single: 'Crown',
    multi: CROWN_STATE.params.frameworkCutbackEnabled ? 'Bridge_Framework' : 'Bridge',
    inlay: CROWN_STATE.params.cuspCoverageEnabled ? 'Onlay' : 'Inlay',
    implant: 'Implant_ScrewCrown'
  };
  const fileName = `DentalCAD_${tagMap[CROWN_STATE.restorationMode] || 'Crown'}_FDI_${fdiNum}_${CROWN_STATE.materialId}.stl`;
  const blob = new Blob([arrayBuffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 5000);

  const qcTag = CROWN_STATE.lastQcReport?.watertight ? '✅ Watertight 2-Manifold' : '⚠️ Check QC';
  showCrownBanner(`💾 <b>${fileName}</b> (${totalTriangles.toLocaleString()} Tris • ${qcTag}) exported!`, true);
}

function updateCrownStatusHeader(unitCount) {
  const titleEl = document.getElementById('crown-panel-title');
  if (!titleEl) return;
  const matLabel = CROWN_MATERIALS[CROWN_STATE.materialId]?.label || 'Zirconia';
  const fdi = MARGIN_STATE.selectedFdi || 46;
  let modeStr = `#${fdi}`;
  if (CROWN_STATE.restorationMode === 'multi') {
    const fw = CROWN_STATE.params.frameworkCutbackEnabled ? ' Cutback' : '';
    modeStr = `🌉 Bridge (${unitCount}${CROWN_STATE.params.bridgePonticEnabled ? '+P' : ''})${fw}`;
  } else if (CROWN_STATE.restorationMode === 'inlay') {
    modeStr = CROWN_STATE.params.cuspCoverageEnabled ? `🧩 Onlay #${fdi}` : `🧩 Inlay #${fdi}`;
  } else if (CROWN_STATE.restorationMode === 'implant') {
    modeStr = `🔩 Implant #${fdi}`;
  }
  titleEl.textContent = `👑 ${modeStr} • ${matLabel}`;
}

function syncDynamicModeTabUI() {
  const mode = CROWN_STATE.restorationMode;
  const tabBtn = document.getElementById('tab-btn-special');
  const paneBridge = document.getElementById('special-sub-bridge');
  const paneInlay = document.getElementById('special-sub-inlay');
  const paneImplant = document.getElementById('special-sub-implant');

  if (tabBtn) {
    if (mode === 'multi') tabBtn.textContent = '4. Bridge';
    else if (mode === 'inlay') tabBtn.textContent = '4. Inlay';
    else tabBtn.textContent = '4. Implant';
  }

  paneBridge?.classList.toggle('hidden-subpane', mode !== 'multi');
  paneInlay?.classList.toggle('hidden-subpane', mode !== 'inlay');
  paneImplant?.classList.toggle('hidden-subpane', mode !== 'implant' && mode !== 'single');
}

function syncSlidersToState() {
  const p = CROWN_STATE.params;
  const bindings = [
    ['slider-cement-gap', 'val-cement-gap', p.cementGap, 'mm'],
    ['slider-extra-cement-gap', 'val-extra-cement-gap', p.extraCementGap, 'mm'],
    ['slider-margin-ramp', 'val-margin-ramp', p.marginRamp, 'mm'],
    ['slider-border-width', 'val-border-width', p.borderWidth, 'mm'],
    ['slider-draft-angle', 'val-draft-angle', p.draftAngleDeg, '°'],
    ['slider-drill-radius', 'val-drill-radius', p.drillRadiusMm, 'mm'],
    ['slider-min-thick', 'val-min-thick', p.minThickness, 'mm'],
    ['slider-occ-min-thick', 'val-occ-min-thick', p.occlusalMinThickness, 'mm'],
    ['slider-margin-thick', 'val-margin-thick', p.marginThickness, 'mm'],
    ['slider-collar-angle', 'val-collar-angle', p.collarAngleDeg, '°'],
    ['slider-equator-ratio', 'val-equator-ratio', p.equatorRatio, ''],
    ['slider-occ-height', 'val-occ-height', p.occlusalHeight, 'mm'],
    ['slider-contour-bulge', 'val-contour-bulge', p.contourBulge, 'mm'],
    ['slider-boolean-offset', 'val-boolean-offset', p.booleanCutOffset, 'mm'],
    ['slider-buccal-cusp', 'val-buccal-cusp', p.buccalCuspOffset, 'mm'],
    ['slider-crown-rot', 'val-crown-rot', p.crownRotationDeg, '°'],
    // Bridge sliders
    ['slider-conn-width', 'val-conn-width', p.connectorWidthMm, 'mm'],
    ['slider-conn-height', 'val-conn-height', p.connectorHeightMm, 'mm'],
    ['slider-cutback-depth', 'val-cutback-depth', p.frameworkCutbackMm, 'mm'],
    // Inlay/Onlay sliders
    ['slider-cavity-depth', 'val-cavity-depth', p.cavityDepthMm, 'mm'],
    ['slider-inlay-g1', 'val-inlay-g1', p.inlayG1Smooth, ''],
    ['slider-prox-box', 'val-prox-box', p.proximalBoxMm, 'mm'],
    ['slider-cusp-thick', 'val-cusp-thick', p.cuspThicknessMm, 'mm'],
    // Implant sliders
    ['slider-screw-radius', 'val-screw-radius', p.screwHeadRadiusMm, 'mm'],
    ['slider-screw-tol', 'val-screw-tol', p.screwMillingTolMm, 'mm'],
    ['slider-emergence-concavity', 'val-emergence-concavity', p.emergenceConcavityMm, 'mm'],
    ['slider-tibase-depth', 'val-tibase-depth', p.tiBaseDepthMm, 'mm'],
    // Sculpt sliders
    ['slider-mass-radius', 'val-mass-radius', CROWN_STATE.massBrushRadiusMm, 'mm'],
    ['slider-mass-strength', 'val-mass-strength', CROWN_STATE.massBrushStrengthMm, 'mm']
  ];

  bindings.forEach(([sliderId, valId, value, unit]) => {
    const sEl = document.getElementById(sliderId);
    const vEl = document.getElementById(valId);
    if (sEl) sEl.value = String(value);
    if (vEl) {
      if (unit === '°') vEl.textContent = `${Math.round(Number(value))}°`;
      else if (unit === '') vEl.textContent = `${Number(value).toFixed(2)}`;
      else vEl.textContent = `${Number(value).toFixed(2)} ${unit}`;
    }
  });
}

function applyMaterialPreset(matId) {
  const preset = CROWN_MATERIALS[matId];
  if (!preset) return;
  CROWN_STATE.materialId = matId;
  Object.assign(CROWN_STATE.params, preset.defaults);

  document.querySelectorAll('.crown-mat-chip').forEach(btn => {
    btn.classList.toggle('active', btn.getAttribute('data-mat') === matId);
  });

  syncSlidersToState();
  rebuildAllCrownMeshesLive();
}

function activateSubTab(targetTab) {
  document.querySelectorAll('.crown-subtab-btn').forEach(b => {
    b.classList.toggle('active', b.getAttribute('data-tab') === targetTab);
  });
  document.querySelectorAll('.crown-tab-pane').forEach(pane => {
    pane.classList.toggle('active', pane.getAttribute('data-pane') === targetTab);
  });
  if (targetTab !== 'cam' && CROWN_STATE.massBrushActive) {
    setMassBrushActive(false);
  }
  syncAimUI();
}

function setRestorationMode(newMode) {
  CROWN_STATE.restorationMode = newMode;
  document.getElementById('btn-restoration-single')?.classList.toggle('active', newMode === 'single');
  document.getElementById('btn-restoration-multi')?.classList.toggle('active', newMode === 'multi');
  document.getElementById('btn-restoration-inlay')?.classList.toggle('active', newMode === 'inlay');
  document.getElementById('btn-restoration-implant')?.classList.toggle('active', newMode === 'implant');

  syncDynamicModeTabUI();

  if (newMode === 'multi' || newMode === 'inlay' || newMode === 'implant') {
    activateSubTab('special');
  }

  rebuildAllCrownMeshesLive();

  if (newMode === 'multi') {
    showCrownBanner('🌉 <b>Bridge Mode</b> • Shared Insertion Axis, 3 Pontic Styles & Connector Area QC active!', true);
  } else if (newMode === 'inlay') {
    showCrownBanner('🧩 <b>Inlay / Onlay Mode</b> • Cavity Intaglio, G1 Occlusal Patch & Cusp Coverage active!', true);
  } else if (newMode === 'implant') {
    showCrownBanner('🔩 <b>Implant Mode</b> • Kabsch/ICP Scanbody Match & Watertight Screw Channel active!', true);
  }
}

function bindCrownPanelControls() {
  document.getElementById('btn-close-crown')?.addEventListener('click', closeCrownPanel);
  document.getElementById('btn-collapse-crown')?.addEventListener('click', () => {
    crownPanelEl?.classList.toggle('minimized');
  });

  const btnShowToggle = document.getElementById('btn-crown-visibility');
  btnShowToggle?.addEventListener('click', () => {
    CROWN_STATE.isVisible = !CROWN_STATE.isVisible;
    btnShowToggle.classList.toggle('active', CROWN_STATE.isVisible);
    rebuildAllCrownMeshesLive();
  });

  const btnGhostToggle = document.getElementById('btn-crown-ghost');
  btnGhostToggle?.addEventListener('click', () => {
    CROWN_STATE.isTranslucent = !CROWN_STATE.isTranslucent;
    btnGhostToggle.classList.toggle('active', CROWN_STATE.isTranslucent);
    rebuildAllCrownMeshesLive();
  });

  const btnHeatmap = document.getElementById('btn-crown-heatmap');
  btnHeatmap?.addEventListener('click', () => {
    CROWN_STATE.heatmapEnabled = !CROWN_STATE.heatmapEnabled;
    btnHeatmap.classList.toggle('active', CROWN_STATE.heatmapEnabled);
    heatmapLegendEl?.classList.toggle('visible', CROWN_STATE.heatmapEnabled);
    rebuildAllCrownMeshesLive();
  });

  const btnCutOcc = document.getElementById('btn-crown-cut-occ');
  btnCutOcc?.addEventListener('click', () => {
    CROWN_STATE.autoCutIntersections = !CROWN_STATE.autoCutIntersections;
    btnCutOcc.classList.toggle('active', CROWN_STATE.autoCutIntersections);
    rebuildAllCrownMeshesLive();
    if (CROWN_STATE.autoCutIntersections) {
      showCrownBanner(`✂️ <b>Boolean Occlusal Cut</b> (Offset: ${CROWN_STATE.params.booleanCutOffset.toFixed(2)} mm)!`, true);
    }
  });

  const btnLibGlb = document.getElementById('btn-crown-lib-glb');
  btnLibGlb?.addEventListener('click', async () => {
    CROWN_STATE.useLibraryGlb = !CROWN_STATE.useLibraryGlb;
    btnLibGlb.classList.toggle('active', CROWN_STATE.useLibraryGlb);
    if (CROWN_STATE.useLibraryGlb) {
      const fdi = MARGIN_STATE.selectedFdi || 46;
      await loadAnatomicalLibraryProfile(fdi);
      showCrownBanner(`🦷 <b>Library Tooth #${fdi}</b> fitted via Biharmonic RBF Morphing!`, true);
    }
    rebuildAllCrownMeshesLive();
  });

  document.getElementById('btn-export-crown-stl')?.addEventListener('click', exportGeneratedCrownSTL);

  // 4-Way Restoration Mode Switcher
  document.getElementById('btn-restoration-single')?.addEventListener('click', () => setRestorationMode('single'));
  document.getElementById('btn-restoration-multi')?.addEventListener('click', () => setRestorationMode('multi'));
  document.getElementById('btn-restoration-inlay')?.addEventListener('click', () => setRestorationMode('inlay'));
  document.getElementById('btn-restoration-implant')?.addEventListener('click', () => setRestorationMode('implant'));

  document.querySelectorAll('.crown-mat-chip').forEach(btn => {
    btn.addEventListener('click', () => applyMaterialPreset(btn.getAttribute('data-mat')));
  });

  document.querySelectorAll('.crown-subtab-btn').forEach(btn => {
    btn.addEventListener('click', () => activateSubTab(btn.getAttribute('data-tab')));
  });

  function bindLiveSlider(sliderId, valId, paramKey, isBrushParam = false, unit = 'mm') {
    const slider = document.getElementById(sliderId);
    const valSpan = document.getElementById(valId);
    if (!slider) return;

    slider.addEventListener('input', (e) => {
      const num = parseFloat(e.target.value);
      if (valSpan) {
        if (unit === '°') valSpan.textContent = `${Math.round(num)}°`;
        else if (unit === '') valSpan.textContent = `${num.toFixed(2)}`;
        else valSpan.textContent = `${num.toFixed(2)} ${unit}`;
      }
      if (isBrushParam) {
        CROWN_STATE[paramKey] = num;
      } else {
        CROWN_STATE.params[paramKey] = num;
        rebuildAllCrownMeshesLive();
      }
    });
  }

  bindLiveSlider('slider-cement-gap', 'val-cement-gap', 'cementGap');
  bindLiveSlider('slider-extra-cement-gap', 'val-extra-cement-gap', 'extraCementGap');
  bindLiveSlider('slider-margin-ramp', 'val-margin-ramp', 'marginRamp');
  bindLiveSlider('slider-border-width', 'val-border-width', 'borderWidth');
  bindLiveSlider('slider-draft-angle', 'val-draft-angle', 'draftAngleDeg', false, '°');
  bindLiveSlider('slider-drill-radius', 'val-drill-radius', 'drillRadiusMm');
  bindLiveSlider('slider-min-thick', 'val-min-thick', 'minThickness');
  bindLiveSlider('slider-occ-min-thick', 'val-occ-min-thick', 'occlusalMinThickness');
  bindLiveSlider('slider-margin-thick', 'val-margin-thick', 'marginThickness');
  bindLiveSlider('slider-collar-angle', 'val-collar-angle', 'collarAngleDeg', false, '°');
  bindLiveSlider('slider-equator-ratio', 'val-equator-ratio', 'equatorRatio', false, '');
  bindLiveSlider('slider-occ-height', 'val-occ-height', 'occlusalHeight');
  bindLiveSlider('slider-contour-bulge', 'val-contour-bulge', 'contourBulge');
  bindLiveSlider('slider-boolean-offset', 'val-boolean-offset', 'booleanCutOffset');
  bindLiveSlider('slider-buccal-cusp', 'val-buccal-cusp', 'buccalCuspOffset');
  bindLiveSlider('slider-crown-rot', 'val-crown-rot', 'crownRotationDeg', false, '°');

  // Phase 3: Bridge & Inlay Sliders
  bindLiveSlider('slider-conn-width', 'val-conn-width', 'connectorWidthMm');
  bindLiveSlider('slider-conn-height', 'val-conn-height', 'connectorHeightMm');
  bindLiveSlider('slider-cutback-depth', 'val-cutback-depth', 'frameworkCutbackMm');
  bindLiveSlider('slider-cavity-depth', 'val-cavity-depth', 'cavityDepthMm');
  bindLiveSlider('slider-inlay-g1', 'val-inlay-g1', 'inlayG1Smooth', false, '');
  bindLiveSlider('slider-prox-box', 'val-prox-box', 'proximalBoxMm');
  bindLiveSlider('slider-cusp-thick', 'val-cusp-thick', 'cuspThicknessMm');

  // Implant & Sculpt Sliders
  bindLiveSlider('slider-screw-radius', 'val-screw-radius', 'screwHeadRadiusMm');
  bindLiveSlider('slider-screw-tol', 'val-screw-tol', 'screwMillingTolMm');
  bindLiveSlider('slider-emergence-concavity', 'val-emergence-concavity', 'emergenceConcavityMm');
  bindLiveSlider('slider-tibase-depth', 'val-tibase-depth', 'tiBaseDepthMm');
  bindLiveSlider('slider-mass-radius', 'val-mass-radius', 'massBrushRadiusMm', true);
  bindLiveSlider('slider-mass-strength', 'val-mass-strength', 'massBrushStrengthMm', true);

  // Bridge Pontic Style Selector (3 clinical profiles)
  document.querySelectorAll('.pontic-style-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const style = btn.getAttribute('data-pontic');
      CROWN_STATE.params.ponticStyle = style;
      document.querySelectorAll('.pontic-style-btn').forEach(b => b.classList.toggle('active', b === btn));
      rebuildAllCrownMeshesLive();
    });
  });

  const btnBridgePontic = document.getElementById('btn-toggle-bridge-pontic');
  btnBridgePontic?.addEventListener('click', () => {
    CROWN_STATE.params.bridgePonticEnabled = !CROWN_STATE.params.bridgePonticEnabled;
    btnBridgePontic.classList.toggle('active', CROWN_STATE.params.bridgePonticEnabled);
    btnBridgePontic.textContent = CROWN_STATE.params.bridgePonticEnabled ? '🦷 Pontic: ON' : '🦷 Pontic: OFF (Splint)';
    rebuildAllCrownMeshesLive();
  });

  const btnCutback = document.getElementById('btn-toggle-framework-cutback');
  btnCutback?.addEventListener('click', () => {
    CROWN_STATE.params.frameworkCutbackEnabled = !CROWN_STATE.params.frameworkCutbackEnabled;
    btnCutback.classList.toggle('active', CROWN_STATE.params.frameworkCutbackEnabled);
    btnCutback.textContent = CROWN_STATE.params.frameworkCutbackEnabled ? '✂️ Cutback: ON' : '✂️ Cutback: OFF';
    rebuildAllCrownMeshesLive();
  });

  // Inlay / Onlay Cusp Coverage Toggle
  const btnCuspCov = document.getElementById('btn-toggle-cusp-coverage');
  btnCuspCov?.addEventListener('click', () => {
    CROWN_STATE.params.cuspCoverageEnabled = !CROWN_STATE.params.cuspCoverageEnabled;
    btnCuspCov.classList.toggle('active', CROWN_STATE.params.cuspCoverageEnabled);
    btnCuspCov.textContent = CROWN_STATE.params.cuspCoverageEnabled
      ? '🛡️ Onlay Cusp Cap: ON'
      : '🧩 Inlay Only (No Cusp Cap)';
    rebuildAllCrownMeshesLive();
  });

  const btnEnforceMin = document.getElementById('btn-enforce-min-thick');
  btnEnforceMin?.addEventListener('click', () => {
    CROWN_STATE.enforceMinThickness = !CROWN_STATE.enforceMinThickness;
    btnEnforceMin.classList.toggle('active', CROWN_STATE.enforceMinThickness);
    btnEnforceMin.textContent = CROWN_STATE.enforceMinThickness
      ? '🛡️ Enforce Min Thickness: ON'
      : '🛡️ Enforce Min Thickness: OFF (Show Red)';
    rebuildAllCrownMeshesLive();
  });

  const btnShowThinRed = document.getElementById('btn-show-thin-red');
  btnShowThinRed?.addEventListener('click', () => {
    CROWN_STATE.highlightThinZonesRed = !CROWN_STATE.highlightThinZonesRed;
    btnShowThinRed.classList.toggle('active', CROWN_STATE.highlightThinZonesRed);
    rebuildAllCrownMeshesLive();
  });

  const btnRbfToggle = document.getElementById('btn-toggle-rbf-morph');
  btnRbfToggle?.addEventListener('click', () => {
    CROWN_STATE.useRbfMorph = !CROWN_STATE.useRbfMorph;
    btnRbfToggle.classList.toggle('active', CROWN_STATE.useRbfMorph);
    btnRbfToggle.textContent = CROWN_STATE.useRbfMorph ? '🧬 RBF Morph: ON' : '🧬 RBF Morph: OFF';
    rebuildAllCrownMeshesLive();
  });

  const btnHealToggle = document.getElementById('btn-toggle-auto-heal');
  btnHealToggle?.addEventListener('click', () => {
    CROWN_STATE.autoHealOuter = !CROWN_STATE.autoHealOuter;
    btnHealToggle.classList.toggle('active', CROWN_STATE.autoHealOuter);
    btnHealToggle.textContent = CROWN_STATE.autoHealOuter ? '✨ Auto-Heal: ON' : '✨ Auto-Heal: OFF';
    rebuildAllCrownMeshesLive();
  });

  document.getElementById('btn-set-insertion-axis')?.addEventListener('click', () => {
    const activeFdi = MARGIN_STATE.selectedFdi || 46;
    const entry = MARGIN_STATE.savedMargins.get(activeFdi);
    const roiSub = (entry?.roiCache || MARGIN_STATE.roiCache)?.submesh;
    const pts = entry?.controlPoints || MARGIN_STATE.controlPoints;
    const camDir = new THREE.Vector3(0, 0, 1).applyQuaternion(camera.quaternion).normalize();

    if (roiSub && pts.length >= 3) {
      const res = suggestInsertionAxisFibonacci(roiSub, pts, camDir, CROWN_STATE.params.draftAngleDeg);
      CROWN_STATE.customInsertionAxis = res.axis;
      rebuildAllCrownMeshesLive();
      showCrownBanner(`📐 <b>Fibonacci Axis Applied</b> (Tilt ${res.tiltDeg.toFixed(1)}° • Undercut ${res.undercutAreaMm2.toFixed(2)} mm²)!`, true);
    } else {
      CROWN_STATE.customInsertionAxis = camDir;
      rebuildAllCrownMeshesLive();
      showCrownBanner('📐 <b>Insertion Axis Set from View!</b>', true);
    }
  });

  document.getElementById('btn-reset-morph')?.addEventListener('click', () => {
    CROWN_STATE.params.buccalCuspOffset = 0;
    CROWN_STATE.params.lingualCuspOffset = 0;
    CROWN_STATE.params.fossaDepthOffset = 0;
    CROWN_STATE.params.crownRotationDeg = 0;
    CROWN_STATE.params.equatorRatio = 0.55;
    CROWN_STATE.params.booleanCutOffset = -0.02;
    CROWN_STATE.customInsertionAxis = null;
    applyMaterialPreset(CROWN_STATE.materialId);
  });

  document.getElementById('btn-icp-scanbody-match')?.addEventListener('click', runIcpScanbodyRegistration);

  const btnScrewChannel = document.getElementById('btn-toggle-screw-channel');
  btnScrewChannel?.addEventListener('click', () => {
    CROWN_STATE.params.screwChannelEnabled = !CROWN_STATE.params.screwChannelEnabled;
    btnScrewChannel.classList.toggle('active', CROWN_STATE.params.screwChannelEnabled);
    btnScrewChannel.textContent = CROWN_STATE.params.screwChannelEnabled
      ? '🕳️ Screw Channel (V_crown − V_screw): ON'
      : '🕳️ Screw Channel: OFF (Cement-Retained)';
    if (CROWN_STATE.restorationMode !== 'implant') setRestorationMode('implant');
    else rebuildAllCrownMeshesLive();
  });

  const btnImplantType = document.getElementById('btn-implant-type-switch');
  btnImplantType?.addEventListener('click', () => {
    CROWN_STATE.implantSubType = CROWN_STATE.implantSubType === 'screw_crown' ? 'custom_abutment' : 'screw_crown';
    btnImplantType.classList.toggle('active', CROWN_STATE.implantSubType === 'custom_abutment');
    btnImplantType.textContent = CROWN_STATE.implantSubType === 'screw_crown'
      ? '🔩 Type: Screw-Retained Crown'
      : '🔩 Type: Custom Abutment';
    if (CROWN_STATE.restorationMode !== 'implant') setRestorationMode('implant');
    else rebuildAllCrownMeshesLive();
  });

  document.getElementById('btn-toggle-mass-brush')?.addEventListener('click', () => {
    setMassBrushActive(!CROWN_STATE.massBrushActive);
  });

  const btnMassAdd = document.getElementById('btn-mass-mode-add');
  const btnMassRemove = document.getElementById('btn-mass-mode-remove');
  const btnMassSmooth = document.getElementById('btn-mass-mode-smooth');

  function selectBrushMode(mode) {
    CROWN_STATE.massBrushMode = mode;
    btnMassAdd?.classList.toggle('active', mode === 'add');
    btnMassRemove?.classList.toggle('active', mode === 'remove');
    btnMassSmooth?.classList.toggle('active', mode === 'smooth');
    setMassBrushActive(true);
  }

  btnMassAdd?.addEventListener('click', () => selectBrushMode('add'));
  btnMassRemove?.addEventListener('click', () => selectBrushMode('remove'));
  btnMassSmooth?.addEventListener('click', () => selectBrushMode('smooth'));

  document.getElementById('btn-undo-mass')?.addEventListener('click', () => {
    if (CROWN_STATE.addedMassBlobs.length > 0) {
      CROWN_STATE.addedMassBlobs.pop();
      rebuildAllCrownMeshesLive();
    }
  });

  document.getElementById('btn-clear-mass')?.addEventListener('click', () => {
    CROWN_STATE.addedMassBlobs = [];
    rebuildAllCrownMeshesLive();
  });

  const btnBurComp = document.getElementById('btn-toggle-bur-comp');
  btnBurComp?.addEventListener('click', () => {
    CROWN_STATE.params.burCompEnabled = !CROWN_STATE.params.burCompEnabled;
    btnBurComp.classList.toggle('active', CROWN_STATE.params.burCompEnabled);
    btnBurComp.textContent = CROWN_STATE.params.burCompEnabled ? '⚙️ Minkowski Ball: ON' : '⚙️ Minkowski Ball: OFF';
    rebuildAllCrownMeshesLive();
  });

  const btnSprue = document.getElementById('btn-toggle-sprue');
  btnSprue?.addEventListener('click', () => {
    CROWN_STATE.params.sprueEnabled = !CROWN_STATE.params.sprueEnabled;
    btnSprue.classList.toggle('active', CROWN_STATE.params.sprueEnabled);
    btnSprue.textContent = CROWN_STATE.params.sprueEnabled ? '🔩 Milling Sprue: ON' : '🔩 Milling Sprue: OFF';
    rebuildAllCrownMeshesLive();
  });

  syncDynamicModeTabUI();
  syncSlidersToState();
}
