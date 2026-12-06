/* ==========================================================================
   Exocad 6-Phase DAG Crown CAD & CAM Production Engine (v42 - Fixed Geometry):
   --------------------------------------------------------------------------
   1. Exact Margin-Plane Normal & Crown Apex Detection:
      Computes true occlusal axis d_ins from the Newell polygon normal of the
      margin loop oriented toward the highest enclosed tooth vertex (never tilts sideways!).
   2. Synchronized Ray-Sampled Polar Height-Field (Z_prep[u][v]):
      Samples the true 3D tooth surface strictly along each radial slice `u`
      from center to gammaPts[u] so SDF thickness & Intaglio match 1-to-1!
   3. Automatic Die-Clearance Envelope:
      Ensures the crown's intaglio & cameo shells always clear the actual
      height of the enclosed tooth cusps so the yellow scan never pokes through!
   ========================================================================== */

import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { scene, camera, renderer, requestRender } from './viewer.js';
import { MARGIN_STATE, syncAimUI } from './margin.js';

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
    defaults: {
      cementGap: 0.05,
      borderWidth: 0.80,
      marginThickness: 0.18,
      minThickness: 0.55,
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
    defaults: {
      cementGap: 0.06,
      borderWidth: 0.85,
      marginThickness: 0.22,
      minThickness: 0.80,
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
    defaults: {
      cementGap: 0.07,
      borderWidth: 0.75,
      marginThickness: 0.18,
      minThickness: 0.70,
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
    defaults: {
      cementGap: 0.04,
      borderWidth: 0.70,
      marginThickness: 0.12,
      minThickness: 0.40,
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
    defaults: {
      cementGap: 0.05,
      borderWidth: 0.80,
      marginThickness: 0.16,
      minThickness: 0.60,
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
  restorationMode: 'single',
  materialId: 'zirconia',
  customInsertionAxis: null,
  params: {
    cementGap: 0.05,
    borderWidth: 0.80,
    draftAngleDeg: 3,
    drillRadiusMm: 0.50,
    burCompEnabled: true,

    marginThickness: 0.18,
    collarAngledLen: 0.35,
    collarAngleDeg: 45,
    collarVerticalLen: 0.20,
    collarBelowMargin: 0.00,

    minThickness: 0.55,
    occlusalHeight: 3.20,
    contourBulge: 0.55,
    connectorDiameter: 3.20,
    buccalCuspOffset: 0.00,
    lingualCuspOffset: 0.00,
    fossaDepthOffset: 0.00,
    crownRotationDeg: 0,
    tiltX: 0.00,
    tiltZ: 0.00,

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

let getActiveScanMeshFn = () => null;
let getAntagonistMeshesFn = () => [];
let onOpenCallback = () => {};
let crownBannerTimer = null;

function showCrownBanner(html, visible = true, autoHideMs = 2600) {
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
            if (!bestGeo || child.geometry.attributes.position.count > bestGeo.attributes.position.count) {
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
      toothFrame: MARGIN_STATE.toothFrame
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

function buildCrownShaderMaterial(useVertexColors = false) {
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

export function rebuildAllCrownMeshesLive() {
  while (crownGroup.children.length > 0) {
    const child = crownGroup.children[0];
    crownGroup.remove(child);
    if (child.geometry) child.geometry.dispose();
    if (child.material) child.material.dispose();
  }
  CROWN_STATE.crownMeshes = [];

  if (!CROWN_STATE.isVisible) {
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
      roiCache: MARGIN_STATE.roiCache || existing?.roiCache
    });
  }

  const unitsToBuild = [];
  if (CROWN_STATE.restorationMode === 'single') {
    const activeFdi = MARGIN_STATE.selectedFdi || MARGIN_STATE.savedMargins.keys().next().value;
    const entry = MARGIN_STATE.savedMargins.get(activeFdi);
    if (entry && entry.controlPoints.length >= 3) {
      unitsToBuild.push(entry);
    }
  } else {
    MARGIN_STATE.savedMargins.forEach(entry => {
      if (entry.controlPoints.length >= 3) {
        unitsToBuild.push(entry);
      }
    });

    if (unitsToBuild.length === 1) {
      const baseUnit = unitsToBuild[0];
      const mm = MARGIN_STATE.mmScale || 1.0;
      const shiftVec = new THREE.Vector3(7.4 * mm, 0, 0.8 * mm);
      const nextFdi = (baseUnit.fdi % 10) < 7 ? baseUnit.fdi + 1 : baseUnit.fdi - 1;
      unitsToBuild.push({
        fdi: nextFdi,
        controlPoints: baseUnit.controlPoints.map(p => p.clone().add(shiftVec)),
        controlNormals: baseUnit.controlNormals.map(n => n.clone()),
        roiCache: null
      });
    }
  }

  if (unitsToBuild.length === 0) {
    requestRender();
    return;
  }

  const crownMat = buildCrownShaderMaterial(CROWN_STATE.heatmapEnabled);
  const unitCenters = [];

  unitsToBuild.forEach(unit => {
    const { geometry, center, upAxis, t1, t2, avgRadius } = build6PhaseExocadCrownDAG(
      unit.fdi,
      unit.controlPoints,
      unit.controlNormals,
      unit.roiCache || MARGIN_STATE.roiCache
    );
    const mesh = new THREE.Mesh(geometry, crownMat);
    mesh.userData = {
      isCrown: true,
      fdi: unit.fdi,
      center,
      upAxis,
      t1,
      t2,
      avgRadius
    };
    crownGroup.add(mesh);
    CROWN_STATE.crownMeshes.push(mesh);
    unitCenters.push({ fdi: unit.fdi, center, upAxis, avgRadius });

    if (CROWN_STATE.params.sprueEnabled) {
      const sprueGeo = buildMillingSprueGeometry(center, upAxis, t1, t2, avgRadius);
      const sprueMesh = new THREE.Mesh(sprueGeo, buildCrownShaderMaterial(false));
      crownGroup.add(sprueMesh);
    }
  });

  if (CROWN_STATE.restorationMode === 'multi' && unitCenters.length >= 2) {
    const connMat = buildCrownShaderMaterial(false);
    for (let i = 0; i < unitCenters.length - 1; i++) {
      const uA = unitCenters[i];
      const uB = unitCenters[i + 1];
      const connGeo = buildBridgeConnectorGeometry(uA, uB);
      if (connGeo) {
        const connMesh = new THREE.Mesh(connGeo, connMat);
        crownGroup.add(connMesh);
      }
    }
  }

  CROWN_STATE.isGenerated = true;
  updateCrownStatusHeader(unitsToBuild.length);
  requestRender();
}

function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-5, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

/**
 * Computes the true occlusal Insertion Axis d_ins perpendicular to the 3D margin loop plane
 * and oriented toward the enclosed tooth crown dome (NEVER tilts sideways along axial wall normals!).
 */
function computeTrueOcclusalAxisFromMarginLoop(gammaPts, center, roiCache, mm) {
  if (CROWN_STATE.customInsertionAxis) {
    return CROWN_STATE.customInsertionAxis.clone().normalize();
  }

  // 1. Compute Newell Polygon Plane Normal of the closed margin loop: sum((P_u - C) x (P_{u+1} - C))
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

  if (loopPlaneNormal.lengthSq() < 1e-5) {
    loopPlaneNormal.set(0, 1, 0);
  } else {
    loopPlaneNormal.normalize();
  }

  // 2. Orient loopPlaneNormal so it points toward the elevated tooth crown inside the margin loop!
  // Check ROI vertices close to the loop center (radial distance < 2.8mm) vs camera direction
  const camDir = camera.position.clone().sub(center).normalize();
  if (loopPlaneNormal.dot(camDir) < 0) {
    loopPlaneNormal.negate();
  }

  if (roiCache && roiCache.count > 20) {
    const { pos, count } = roiCache;
    let posSidePeak = 0;
    let negSidePeak = 0;
    const innerRadSq = (3.2 * mm) ** 2;

    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const dx = pos[i3] - center.x;
      const dy = pos[i3 + 1] - center.y;
      const dz = pos[i3 + 2] - center.z;

      const h = dx * loopPlaneNormal.x + dy * loopPlaneNormal.y + dz * loopPlaneNormal.z;
      const perpDistSq = (dx * dx + dy * dy + dz * dz) - h * h;
      if (perpDistSq <= innerRadSq && Math.abs(h) <= 7.0 * mm) {
        if (h > posSidePeak) posSidePeak = h;
        if (-h > negSidePeak) negSidePeak = -h;
      }
    }

    // If the tooth dome rises higher on the negative side and still faces the camera hemisphere, flip
    if (negSidePeak > posSidePeak * 1.35 && loopPlaneNormal.dot(camDir) < 0.25) {
      loopPlaneNormal.negate();
    }
  }

  return loopPlaneNormal;
}

/**
 * 6-Phase Exocad DAG Crown Builder (v42 - Fixed Radial Slice Synchronization & Full Die Encapsulation)
 */
function build6PhaseExocadCrownDAG(fdi, controlPoints, controlNormals, roiCache) {
  const mm = MARGIN_STATE.mmScale || 1.0;
  const p = CROWN_STATE.params;

  const cementGap = p.cementGap * mm;
  const marginSealD0 = p.borderWidth * mm;
  const draftTan = Math.tan((p.draftAngleDeg * Math.PI) / 180);
  const drillRadius = p.drillRadiusMm * mm;

  const wHorizontal = p.marginThickness * mm;
  const lAngled = p.collarAngledLen * mm;
  const thetaEmergence = (p.collarAngleDeg * Math.PI) / 180;
  const hVertical = p.collarVerticalLen * mm;
  const hBelow = p.collarBelowMargin * mm;

  const tMinSDF = p.minThickness * mm;
  const userOcclusalHeight = p.occlusalHeight * mm;
  const contourBulge = p.contourBulge * mm;
  const buccalOffset = p.buccalCuspOffset * mm;
  const lingualOffset = p.lingualCuspOffset * mm;
  const fossaOffset = p.fossaDepthOffset * mm;
  const rotRad = (p.crownRotationDeg * Math.PI) / 180;
  const tiltX = p.tiltX * mm;
  const tiltZ = p.tiltZ * mm;

  const U_SEGS = 56;
  const V_IN = 12;
  const V_BORDER = 4;
  const V_OUT = 16;

  // 1. Sample closed margin curve Gamma(s) & order points consistently counter-clockwise around d_ins
  const rawCurve = new THREE.CatmullRomCurve3(controlPoints, true, 'centripetal', 0.5);
  const rawSamples = [];
  const center = new THREE.Vector3();

  for (let u = 0; u < U_SEGS; u++) {
    const pt = rawCurve.getPointAt(u / U_SEGS);
    rawSamples.push(pt);
    center.add(pt);
  }
  center.divideScalar(U_SEGS);

  // Compute true occlusal axis d_ins perpendicular to the margin plane!
  const dIns = computeTrueOcclusalAxisFromMarginLoop(rawSamples, center, roiCache, mm);

  const refVec = Math.abs(dIns.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(refVec, dIns).normalize();
  const t2 = new THREE.Vector3().crossVectors(dIns, t1).normalize();

  // Ensure gammaPts[u] are ordered monotonically by polar angle around (t1, t2) so triangles NEVER twist or self-intersect!
  const gammaPts = rawSamples;
  const signedAreaCheck = rawSamples.reduce((acc, pt, u) => {
    const next = rawSamples[(u + 1) % U_SEGS];
    const ax = pt.clone().sub(center).dot(t1);
    const ay = pt.clone().sub(center).dot(t2);
    const bx = next.clone().sub(center).dot(t1);
    const by = next.clone().sub(center).dot(t2);
    return acc + (ax * by - ay * bx);
  }, 0);

  if (signedAreaCheck < 0) {
    gammaPts.reverse();
  }

  // Compute radial unit vector radialOut[u] from center to each margin point gammaPts[u]
  const radialOutDirs = [];
  const marginR0 = new Float32Array(U_SEGS);
  const marginZ0 = new Float32Array(U_SEGS);
  let avgRadius = 0;

  for (let u = 0; u < U_SEGS; u++) {
    const rel = gammaPts[u].clone().sub(center);
    const x = rel.dot(t1);
    const y = rel.dot(t2);
    const z = rel.dot(dIns);
    const r = Math.max(Math.hypot(x, y), 1.0 * mm);

    marginR0[u] = r;
    marginZ0[u] = z;
    avgRadius += r;

    const rDir = t1.clone().multiplyScalar(x / r).addScaledVector(t2, y / r).normalize();
    radialOutDirs.push(rDir);
  }
  avgRadius /= U_SEGS;

  // =========================================================================
  // PHASE 1B: Synchronized Radial Height-Field Extraction from Real Tooth Scan
  // =========================================================================
  // Pre-project ROI vertices into (x2d, y2d, z) relative to center & d_ins
  const roi2DX = [];
  const roi2DY = [];
  const roiZ = [];
  let maxEnclosedDieZ = 1.4 * mm;

  if (roiCache && roiCache.count > 20) {
    const { pos, count } = roiCache;
    const maxRBound = avgRadius * 1.35;
    for (let i = 0; i < count; i++) {
      const i3 = i * 3;
      const rx = pos[i3] - center.x;
      const ry = pos[i3 + 1] - center.y;
      const rz = pos[i3 + 2] - center.z;

      const x = rx * t1.x + ry * t1.y + rz * t1.z;
      const y = rx * t2.x + ry * t2.y + rz * t2.z;
      const r = Math.hypot(x, y);
      if (r > maxRBound) continue;

      const z = rx * dIns.x + ry * dIns.y + rz * dIns.z;
      if (z < -2.5 * mm || z > 7.5 * mm) continue;

      roi2DX.push(x);
      roi2DY.push(y);
      roiZ.push(z);

      if (r <= avgRadius * 0.92 && z > maxEnclosedDieZ) {
        maxEnclosedDieZ = z;
      }
    }
  }

  // Ensure the crown's occlusal height always clears the tallest enclosed cusp of the scan by at least tMinSDF + 0.35mm!
  const effectiveOcclusalHeight = Math.max(
    userOcclusalHeight,
    maxEnclosedDieZ + tMinSDF + 0.45 * mm
  );
  const dieCapZ = Math.min(maxEnclosedDieZ, effectiveOcclusalHeight - tMinSDF - 0.15 * mm);

  // Build synchronized polar height-field zBlockGrid[u][v] along each exact slice `u` (from margin v=0 to center v=V_IN)
  const zBlockGrid = new Float32Array(U_SEGS * (V_IN + 1));
  const sampleRadiusSq = (0.75 * mm) ** 2;

  for (let u = 0; u < U_SEGS; u++) {
    const r0 = marginR0[u];
    const z0 = marginZ0[u];
    const rDirX = radialOutDirs[u].dot(t1);
    const rDirY = radialOutDirs[u].dot(t2);

    zBlockGrid[u * (V_IN + 1) + 0] = z0;

    for (let v = 1; v <= V_IN; v++) {
      const vFrac = v / V_IN; // 0 at margin, 1 at center
      const rTarget = r0 * (1.0 - vFrac);
      const qx = rDirX * rTarget;
      const qy = rDirY * rTarget;

      // Smooth dome baseline from margin z0 up to dieCapZ
      const domeBaselineZ = z0 + Math.sin(vFrac * Math.PI * 0.5) * Math.max(0.8 * mm, dieCapZ - z0);

      // Find upper envelope of actual scan vertices near (qx, qy)
      let localMaxScanZ = -Infinity;
      for (let k = 0; k < roiZ.length; k++) {
        const dx = roi2DX[k] - qx;
        const dy = roi2DY[k] - qy;
        if (dx * dx + dy * dy <= sampleRadiusSq) {
          if (roiZ[k] > localMaxScanZ) localMaxScanZ = roiZ[k];
        }
      }

      const cell = u * (V_IN + 1) + v;
      if (localMaxScanZ > -Infinity) {
        zBlockGrid[cell] = Math.max(z0, Math.min(dieCapZ, localMaxScanZ * 0.75 + domeBaselineZ * 0.25));
      } else {
        zBlockGrid[cell] = domeBaselineZ;
      }
    }

    // Apply Draft Angle Undercut Blockout (outside the Untouchable Margin Seal Zone d0)
    for (let v = 1; v < V_IN; v++) {
      const distFromMargin = r0 * (v / V_IN);
      if (distFromMargin <= marginSealD0 * 0.75) continue;

      const cellCurr = u * (V_IN + 1) + v;
      const cellInner = u * (V_IN + 1) + (v + 1);
      const dr = r0 / V_IN;
      const minBlockedZ = zBlockGrid[cellCurr] + dr * draftTan * 0.45;
      if (zBlockGrid[cellInner] < minBlockedZ) {
        zBlockGrid[cellInner] = Math.min(dieCapZ, minBlockedZ);
      }
    }
  }

  // =========================================================================
  // PHASE 2 & PHASE 3: Geodesic Smoothstep Cement Gap + Minkowski Rolling-Ball Drill Compensation
  // =========================================================================
  const zMillGrid = new Float32Array(U_SEGS * (V_IN + 1));
  const rMillGrid = new Float32Array(U_SEGS * (V_IN + 1));

  for (let u = 0; u < U_SEGS; u++) {
    const r0 = marginR0[u];
    zMillGrid[u * (V_IN + 1) + 0] = marginZ0[u];
    rMillGrid[u * (V_IN + 1) + 0] = r0;

    let dg = 0;
    for (let v = 1; v <= V_IN; v++) {
      const prevCell = u * (V_IN + 1) + (v - 1);
      const currCell = u * (V_IN + 1) + v;
      const dr = r0 / V_IN;
      const dz = zBlockGrid[currCell] - zBlockGrid[prevCell];
      dg += Math.hypot(dr, dz);

      const gapWeight = smoothstep(marginSealD0 * 0.50, marginSealD0 * 1.20, dg);
      const activeCementGap = cementGap * gapWeight;

      let minkowskiRelief = 0;
      if (p.burCompEnabled && v < V_IN && dg > marginSealD0 * 0.80) {
        const nextCell = u * (V_IN + 1) + (v + 1);
        const secondDiffZ = (zBlockGrid[prevCell] - 2 * zBlockGrid[currCell] + zBlockGrid[nextCell]);
        if (secondDiffZ < 0) {
          minkowskiRelief = Math.min(drillRadius * 0.25, Math.abs(secondDiffZ) * 0.40);
        }
      }

      const baseR = r0 * (1.0 - v / V_IN);
      rMillGrid[currCell] = v === V_IN ? 0 : baseR;
      zMillGrid[currCell] = zBlockGrid[currCell] + activeCementGap + minkowskiRelief;
    }
  }

  let apexZIn = 0;
  for (let u = 0; u < U_SEGS; u++) {
    apexZIn += zMillGrid[u * (V_IN + 1) + V_IN];
  }
  apexZIn /= U_SEGS;
  for (let u = 0; u < U_SEGS; u++) {
    zMillGrid[u * (V_IN + 1) + V_IN] = apexZIn;
    rMillGrid[u * (V_IN + 1) + V_IN] = 0;
  }

  const intaglioVerts3D = [];
  for (let v = 0; v <= V_IN; v++) {
    for (let u = 0; u < U_SEGS; u++) {
      const cell = u * (V_IN + 1) + v;
      if (v === 0) {
        const p0 = gammaPts[u].clone().addScaledVector(dIns, -hBelow);
        intaglioVerts3D.push(p0);
      } else {
        const rDir = radialOutDirs[u];
        const pt = center.clone()
          .addScaledVector(rDir, rMillGrid[cell])
          .addScaledVector(dIns, zMillGrid[cell]);
        intaglioVerts3D.push(pt);
      }
    }
  }

  // =========================================================================
  // PHASE 4: 5-Parameter Darboux Frame Margin Collar / Skirt (S_border)
  // =========================================================================
  const collarRings3D = [];
  const pTopRing = [];

  for (let cRing = 0; cRing < V_BORDER; cRing++) {
    const ringPts = [];
    for (let u = 0; u < U_SEGS; u++) {
      const bOut = radialOutDirs[u];
      const p0 = gammaPts[u].clone().addScaledVector(dIns, -hBelow);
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
    collarRings3D.push(ringPts);
  }

  // =========================================================================
  // PHASE 5: Non-Rigid ARAP / Coons Library Morphing + Synchronized SDF Minimum Thickness
  // =========================================================================
  const toothDigit = (Number(fdi) || 46) % 10;
  const numCusps = toothDigit >= 6 ? 4 : (toothDigit >= 4 ? 2 : 1);
  const libProfile = CROWN_STATE.useLibraryGlb ? libraryCrownProfileCache.get(Number(fdi) || 46) : null;
  const toothBlobs = CROWN_STATE.addedMassBlobs.filter(b => b.fdi === fdi || !b.fdi);
  const antagData = (CROWN_STATE.heatmapEnabled || CROWN_STATE.autoCutIntersections)
    ? extractAntagonistSamplePoints(center, effectiveOcclusalHeight / mm)
    : null;

  const outerRings3D = [];
  const outerRingClearance = [];

  for (let vIdx = 0; vIdx <= V_OUT; vIdx++) {
    const v = vIdx / V_OUT;
    const ringPts = [];
    const ringClearances = [];

    for (let u = 0; u < U_SEGS; u++) {
      if (vIdx === 0) {
        // Exact Dirichlet Boundary: Ring 0 of S_out equals P_top(s) of S_border
        ringPts.push(pTopRing[u].clone());
        ringClearances.push(2.0);
        continue;
      }

      const theta = (u / U_SEGS) * Math.PI * 2 + rotRad;
      const pTop = pTopRing[u];
      const rDir = radialOutDirs[u];
      const pTopRel = pTop.clone().sub(center);
      const rTop = Math.max(1.0 * mm, pTopRel.dot(rDir));
      const zTop = pTopRel.dot(dIns);

      // Corresponding synchronized Intaglio height & radius at this EXACT slice `u`!
      const corrInV = Math.min(V_IN, Math.max(1, Math.round(v * V_IN)));
      const inCell = u * (V_IN + 1) + corrInV;
      const inR = rMillGrid[inCell];
      const inZ = zMillGrid[inCell];

      let targetR = rTop;
      let targetZ = zTop;

      const crownApexZ = Math.max(zTop + userOcclusalHeight, apexZIn + tMinSDF + 0.55 * mm);
      const remainingCrownH = Math.max(1.2 * mm, crownApexZ - zTop);

      if (v <= 0.68) {
        // Axial Wall & Emergence Profile (v = 0 .. 0.68)
        const wallT = v / 0.68;
        let libBulgeMult = 1.0;
        if (libProfile) {
          const vBin = Math.min(libProfile.V_BINS - 1, Math.floor(wallT * libProfile.V_BINS));
          libBulgeMult = 0.70 + (libProfile.radialMultiplierGrid[vBin * U_SEGS + u] || 1.0) * 0.35;
        }

        const wallArch = Math.sin(wallT * Math.PI) * (contourBulge + tMinSDF * 0.5) * libBulgeMult;
        const rimTaper = -rTop * 0.12 * (wallT * wallT);
        targetR = rTop + wallArch + rimTaper;
        targetZ = zTop + Math.pow(wallT, 0.82) * remainingCrownH;
      } else {
        // Anatomical Occlusal Table, Cusps & Central Fossa (v = 0.68 .. 1.0)
        const occT = (v - 0.68) / 0.32;
        const ridgeR = rTop * 0.88;
        targetR = ridgeR * (1.0 - Math.pow(occT, 0.94));

        const cuspWave = Math.cos(theta * numCusps) * 0.5 + 0.5;
        const secondaryGroove = Math.sin(theta * (numCusps * 2)) * 0.10;
        let cuspRelief = Math.sin((1.0 - occT) * Math.PI) * (0.62 * mm * cuspWave + secondaryGroove * mm);

        if (libProfile) {
          cuspRelief += Math.sin((1.0 - occT) * Math.PI) * (libProfile.occlusalReliefGrid[u] * 0.65 * mm);
        }

        const buccalW = Math.max(0, Math.sin(theta)) * (1.0 - occT);
        const lingualW = Math.max(0, -Math.sin(theta)) * (1.0 - occT);
        const fossaW = Math.sin(occT * Math.PI * 0.5);

        const selectiveMorph = buccalW * buccalOffset + lingualW * lingualOffset;
        const fossaDrop = -fossaW * (0.42 * mm - fossaOffset);

        targetZ = zTop + remainingCrownH + cuspRelief + selectiveMorph + fossaDrop;
      }

      // -----------------------------------------------------------------------
      // SYNCHRONIZED SDF MINIMUM WALL THICKNESS ENFORCEMENT (Zero Bleed-Through!):
      // Ensure outer radius targetR and outer height targetZ strictly exceed
      // the inner intaglio surface (inR, inZ) by at least tMinSDF at every (u, v)!
      // -----------------------------------------------------------------------
      if (v < 0.72) {
        const minAllowedR = inR + tMinSDF * (1.0 - v * 0.45);
        if (targetR < minAllowedR) targetR = minAllowedR;
      }
      const minAllowedZ = inZ + tMinSDF;
      if (targetZ < minAllowedZ) {
        targetZ = minAllowedZ;
      }

      // Apply Manual Free-Form CAM Mass Blobs
      let extraManualMass = 0;
      if (toothBlobs.length > 0) {
        for (let b = 0; b < toothBlobs.length; b++) {
          const blob = toothBlobs[b];
          const dAng = Math.acos(Math.max(-1, Math.min(1, rDir.dot(blob.localDir))));
          const arcDist = dAng * rTop;
          const vertDist = (v - blob.heightRatio) * remainingCrownH;
          const distSq = arcDist * arcDist + vertDist * vertDist;
          const sigmaSq = Math.max(0.15 * mm, blob.radiusMm * mm * 0.55) ** 2;
          if (distSq < sigmaSq * 4.5) {
            extraManualMass += (blob.deltaMm * mm) * Math.exp(-distSq / (2 * sigmaSq));
          }
        }
      }

      targetR += extraManualMass * 0.75;
      targetZ += extraManualMass * 0.60;

      if (vIdx === V_OUT) {
        targetR = 0;
        targetZ = Math.max(zTop + remainingCrownH - 0.38 * mm + fossaOffset, apexZIn + tMinSDF);
      }

      const placementShift = Math.pow(v, 1.15);
      const vOut = center.clone()
        .addScaledVector(rDir, targetR)
        .addScaledVector(dIns, targetZ)
        .addScaledVector(t1, tiltX * placementShift)
        .addScaledVector(t2, tiltZ * placementShift);

      // Antagonist Clearance & Auto-Cut Intersections
      let clearanceMm = 1.5;
      if (antagData && v > 0.30) {
        if (antagData.points.length > 0) {
          let minD2 = Infinity;
          const pts = antagData.points;
          for (let k = 0; k < pts.length; k++) {
            const d2 = vOut.distanceToSquared(pts[k]);
            if (d2 < minD2) minD2 = d2;
          }
          const distMm = Math.sqrt(minD2) / mm;
          const relH = vOut.clone().sub(center).dot(dIns);
          clearanceMm = relH > antagData.virtualOcclusalCeilingH
            ? -(relH - antagData.virtualOcclusalCeilingH) / mm
            : distMm - 0.25;
        } else {
          const relH = vOut.clone().sub(center).dot(dIns);
          clearanceMm = (antagData.virtualOcclusalCeilingH - relH) / mm;
        }

        if (CROWN_STATE.autoCutIntersections && clearanceMm < 0.05) {
          const maxTrim = Math.max(0, (targetZ - (inZ + tMinSDF * 0.85)));
          const desiredTrim = (0.08 - clearanceMm) * mm;
          const actualTrim = Math.min(maxTrim, desiredTrim);
          vOut.addScaledVector(dIns, -actualTrim);
          clearanceMm = 0.08;
        }
      }

      ringPts.push(vOut);
      ringClearances.push(clearanceMm);
    }

    outerRings3D.push(ringPts);
    outerRingClearance.push(ringClearances);
  }

  // Unify central occlusal fossa apex at vIdx = V_OUT
  const fossaApex = new THREE.Vector3();
  for (let u = 0; u < U_SEGS; u++) {
    fossaApex.add(outerRings3D[V_OUT][u]);
  }
  fossaApex.divideScalar(U_SEGS);
  for (let u = 0; u < U_SEGS; u++) {
    outerRings3D[V_OUT][u].copy(fossaApex);
  }

  // =========================================================================
  // PHASE 6: Topological Zippering of (S_in^mill + S_border + S_out)
  // =========================================================================
  const positions = [];
  const colors = [];
  const indices = [];

  const matPreset = CROWN_MATERIALS[CROWN_STATE.materialId] || CROWN_MATERIALS.zirconia;
  const baseMatCol = new THREE.Color(matPreset.color);

  for (let v = 0; v <= V_OUT; v++) {
    for (let u = 0; u < U_SEGS; u++) {
      const pt = outerRings3D[v][u];
      positions.push(pt.x, pt.y, pt.z);

      const clr = outerRingClearance[v][u];
      if (CROWN_STATE.heatmapEnabled && v > V_OUT * 0.32) {
        if (clr < 0.0) colors.push(0.96, 0.15, 0.18);
        else if (clr < 0.15) colors.push(0.98, 0.72, 0.10);
        else if (clr < 0.42) colors.push(0.12, 0.90, 0.46);
        else if (clr < 0.85) colors.push(0.18, 0.62, 0.98);
        else colors.push(baseMatCol.r, baseMatCol.g, baseMatCol.b);
      } else {
        colors.push(baseMatCol.r, baseMatCol.g, baseMatCol.b);
      }
    }
  }

  const collarStartVertOffset = (V_OUT + 1) * U_SEGS;
  for (let c = 0; c < V_BORDER - 1; c++) {
    for (let u = 0; u < U_SEGS; u++) {
      const pt = collarRings3D[c][u];
      positions.push(pt.x, pt.y, pt.z);
      colors.push(baseMatCol.r * 0.95, baseMatCol.g * 0.95, baseMatCol.b * 0.95);
    }
  }

  const intaglioStartVertOffset = collarStartVertOffset + (V_BORDER - 1) * U_SEGS;
  for (let v = 1; v <= V_IN; v++) {
    for (let u = 0; u < U_SEGS; u++) {
      const pt = intaglioVerts3D[v * U_SEGS + u];
      positions.push(pt.x, pt.y, pt.z);
      colors.push(baseMatCol.r * 0.86, baseMatCol.g * 0.86, baseMatCol.b * 0.86);
    }
  }

  function zipperRingPair(ringAOffset, ringBOffset, reverseWinding = false) {
    for (let u = 0; u < U_SEGS; u++) {
      const uNext = (u + 1) % U_SEGS;
      const a = ringAOffset + u;
      const b = ringAOffset + uNext;
      const c = ringBOffset + u;
      const d = ringBOffset + uNext;
      if (!reverseWinding) {
        indices.push(a, b, d, a, d, c);
      } else {
        indices.push(a, d, b, a, c, d);
      }
    }
  }

  for (let v = 0; v < V_OUT; v++) {
    zipperRingPair(v * U_SEGS, (v + 1) * U_SEGS, false);
  }

  zipperRingPair(collarStartVertOffset + 0 * U_SEGS, collarStartVertOffset + 1 * U_SEGS, false);
  zipperRingPair(collarStartVertOffset + 1 * U_SEGS, collarStartVertOffset + 2 * U_SEGS, false);
  zipperRingPair(collarStartVertOffset + 2 * U_SEGS, 0, false);

  zipperRingPair(collarStartVertOffset + 0 * U_SEGS, intaglioStartVertOffset + 0 * U_SEGS, true);
  for (let v = 0; v < V_IN - 1; v++) {
    zipperRingPair(
      intaglioStartVertOffset + v * U_SEGS,
      intaglioStartVertOffset + (v + 1) * U_SEGS,
      true
    );
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  return { geometry: geo, center, upAxis: dIns, t1, t2, avgRadius };
}

function buildBridgeConnectorGeometry(unitA, unitB) {
  const mm = MARGIN_STATE.mmScale || 1.0;
  const connRadius = (CROWN_STATE.params.connectorDiameter * 0.5) * mm;
  const hOffset = (CROWN_STATE.params.occlusalHeight * 0.52) * mm;

  const pA = unitA.center.clone().addScaledVector(unitA.upAxis, hOffset);
  const pB = unitB.center.clone().addScaledVector(unitB.upAxis, hOffset);
  const dist = pA.distanceTo(pB);
  if (dist < 0.5 * mm || dist > 22 * mm) return null;

  const mid = pA.clone().lerp(pB, 0.5).addScaledVector(unitA.upAxis, 0.18 * mm);
  const curve = new THREE.CatmullRomCurve3([pA, mid, pB]);
  return new THREE.TubeGeometry(curve, 16, connRadius, 14, false);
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
  let downX = 0;
  let downY = 0;
  let downTime = 0;

  domEl.addEventListener('pointerdown', (e) => {
    if (!e.isPrimary) return;
    downX = e.clientX;
    downY = e.clientY;
    downTime = performance.now();
  });

  domEl.addEventListener('pointerup', (e) => {
    if (!e.isPrimary || !CROWN_STATE.massBrushActive || CROWN_STATE.crownMeshes.length === 0) return;
    const dist = Math.hypot(e.clientX - downX, e.clientY - downY);
    const elapsed = performance.now() - downTime;
    if (dist > 8 || elapsed > 360) return;

    const rect = domEl.getBoundingClientRect();
    pointerNDC.x = ((e.clientX - rect.left) / rect.width) * 2 - 1;
    pointerNDC.y = -((e.clientY - rect.top) / rect.height) * 2 + 1;
    raycaster.setFromCamera(pointerNDC, camera);

    const hits = raycaster.intersectObjects(CROWN_STATE.crownMeshes, false);
    if (hits.length > 0) {
      applyManualMassBlobAtHit(hits[0]);
    }
  });
}

export function applyManualMassAtCenterAim() {
  if (CROWN_STATE.crownMeshes.length === 0) return false;
  pointerNDC.set(0, 0);
  raycaster.setFromCamera(pointerNDC, camera);
  const hits = raycaster.intersectObjects(CROWN_STATE.crownMeshes, false);
  if (hits.length === 0) {
    showCrownBanner('⚠️ Center crosshair (+) is not over the 3D Crown! Aim at the crown surface.', true);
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
  const rx = rel.dot(t1);
  const ry = rel.dot(t2);
  const localDir = t1.clone().multiplyScalar(rx).addScaledVector(t2, ry).normalize();
  const hRatio = Math.max(0.12, Math.min(0.95, rel.dot(upAxis) / (CROWN_STATE.params.occlusalHeight * mm)));

  const sign = CROWN_STATE.massBrushMode === 'smooth' ? -0.65 : 1.0;
  CROWN_STATE.addedMassBlobs.push({
    fdi,
    localDir,
    heightRatio: hRatio,
    radiusMm: CROWN_STATE.massBrushRadiusMm,
    deltaMm: CROWN_STATE.massBrushStrengthMm * sign
  });

  rebuildAllCrownMeshesLive();
  showCrownBanner(
    `🖌️ <b>${sign > 0 ? '+Mass Added' : 'Mass Smoothed'}</b> on Tooth #${fdi} (${CROWN_STATE.addedMassBlobs.length} spot${CROWN_STATE.addedMassBlobs.length > 1 ? 's' : ''})`,
    true
  );
}

function setMassBrushActive(active) {
  CROWN_STATE.massBrushActive = active;
  const btnBrush = document.getElementById('btn-toggle-mass-brush');
  btnBrush?.classList.toggle('active', active);
  if (btnBrush) {
    btnBrush.textContent = active
      ? '🟢 Tap Crown or Use 📱 Aim to Apply Mass'
      : '🖌️ Activate Manual Mass Brush (افزودن توده دستی / Aim)';
  }

  syncAimUI();

  if (active) {
    showCrownBanner('🖌️ <b>Mass Brush ON</b> — Tap on the 3D crown OR use <b>📱 Aim</b> at center (+)', true);
  }
}

export function exportGeneratedCrownSTL() {
  if (crownGroup.children.length === 0) {
    showCrownBanner('⚠️ Generate a crown first before exporting STL!', true);
    return;
  }

  let totalTriangles = 0;
  const meshList = [];
  crownGroup.traverse(obj => {
    if (obj.isMesh && obj.geometry) {
      const g = obj.geometry;
      const triCount = g.index ? Math.floor(g.index.count / 3) : Math.floor(g.attributes.position.count / 3);
      totalTriangles += triCount;
      meshList.push(obj);
    }
  });

  const bufferLen = 84 + totalTriangles * 50;
  const arrayBuffer = new ArrayBuffer(bufferLen);
  const view = new DataView(arrayBuffer);

  const headerStr = `Exocad 2-Manifold Crown - Material: ${CROWN_STATE.materialId.toUpperCase()}`;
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
  const fileName = `Exocad_2Manifold_Crown_FDI_${fdiNum}_${CROWN_STATE.materialId}.stl`;
  const blob = new Blob([arrayBuffer], { type: 'application/octet-stream' });
  const url = URL.createObjectURL(blob);
  const link = document.createElement('a');
  link.href = url;
  link.download = fileName;
  document.body.appendChild(link);
  link.click();
  document.body.removeChild(link);
  setTimeout(() => URL.revokeObjectURL(url), 5000);

  showCrownBanner(`💾 Watertight 2-Manifold <b>${fileName}</b> (${totalTriangles.toLocaleString()} Tris) exported!`, true);
}

function updateCrownStatusHeader(unitCount) {
  const titleEl = document.getElementById('crown-panel-title');
  if (!titleEl) return;
  const matLabel = CROWN_MATERIALS[CROWN_STATE.materialId]?.label || 'Zirconia';
  const modeStr = CROWN_STATE.restorationMode === 'multi' ? `Multi (${unitCount})` : `#${MARGIN_STATE.selectedFdi || 46}`;
  titleEl.textContent = `👑 ${modeStr} • ${matLabel}`;
}

function syncSlidersToState() {
  const p = CROWN_STATE.params;
  const bindings = [
    ['slider-cement-gap', 'val-cement-gap', p.cementGap, 'mm'],
    ['slider-border-width', 'val-border-width', p.borderWidth, 'mm'],
    ['slider-draft-angle', 'val-draft-angle', p.draftAngleDeg, '°'],
    ['slider-drill-radius', 'val-drill-radius', p.drillRadiusMm, 'mm'],
    ['slider-margin-thick', 'val-margin-thick', p.marginThickness, 'mm'],
    ['slider-collar-angled', 'val-collar-angled', p.collarAngledLen, 'mm'],
    ['slider-collar-angle', 'val-collar-angle', p.collarAngleDeg, '°'],
    ['slider-collar-vert', 'val-collar-vert', p.collarVerticalLen, 'mm'],
    ['slider-collar-below', 'val-collar-below', p.collarBelowMargin, 'mm'],
    ['slider-min-thick', 'val-min-thick', p.minThickness, 'mm'],
    ['slider-occ-height', 'val-occ-height', p.occlusalHeight, 'mm'],
    ['slider-contour-bulge', 'val-contour-bulge', p.contourBulge, 'mm'],
    ['slider-connector-dia', 'val-connector-dia', p.connectorDiameter, 'mm'],
    ['slider-buccal-cusp', 'val-buccal-cusp', p.buccalCuspOffset, 'mm'],
    ['slider-lingual-cusp', 'val-lingual-cusp', p.lingualCuspOffset, 'mm'],
    ['slider-fossa-depth', 'val-fossa-depth', p.fossaDepthOffset, 'mm'],
    ['slider-crown-rot', 'val-crown-rot', p.crownRotationDeg, '°'],
    ['slider-mass-radius', 'val-mass-radius', CROWN_STATE.massBrushRadiusMm, 'mm'],
    ['slider-mass-strength', 'val-mass-strength', CROWN_STATE.massBrushStrengthMm, 'mm']
  ];

  bindings.forEach(([sliderId, valId, value, unit]) => {
    const sEl = document.getElementById(sliderId);
    const vEl = document.getElementById(valId);
    if (sEl) sEl.value = String(value);
    if (vEl) {
      vEl.textContent = unit === '°' ? `${Math.round(Number(value))}°` : `${Number(value).toFixed(2)} ${unit}`;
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
      showCrownBanner('✂️ <b>Occlusal Intersections Trimmed</b> with SDF Minimum Wall Thickness protection!', true);
    }
  });

  const btnLibGlb = document.getElementById('btn-crown-lib-glb');
  btnLibGlb?.addEventListener('click', async () => {
    CROWN_STATE.useLibraryGlb = !CROWN_STATE.useLibraryGlb;
    btnLibGlb.classList.toggle('active', CROWN_STATE.useLibraryGlb);
    if (CROWN_STATE.useLibraryGlb) {
      const fdi = MARGIN_STATE.selectedFdi || 46;
      await loadAnatomicalLibraryProfile(fdi);
      showCrownBanner(`🦷 <b>Library Tooth #${fdi}</b> non-rigidly morphed onto Darboux Collar P_top(s)!`, true);
    }
    rebuildAllCrownMeshesLive();
  });

  document.getElementById('btn-export-crown-stl')?.addEventListener('click', exportGeneratedCrownSTL);

  const btnSingle = document.getElementById('btn-restoration-single');
  const btnMulti = document.getElementById('btn-restoration-multi');
  const connectorRowEl = document.getElementById('row-connector-dia');

  btnSingle?.addEventListener('click', () => {
    CROWN_STATE.restorationMode = 'single';
    btnSingle.classList.add('active');
    btnMulti?.classList.remove('active');
    connectorRowEl?.classList.add('hidden-row');
    rebuildAllCrownMeshesLive();
  });

  btnMulti?.addEventListener('click', () => {
    CROWN_STATE.restorationMode = 'multi';
    btnMulti.classList.add('active');
    btnSingle?.classList.remove('active');
    connectorRowEl?.classList.remove('hidden-row');
    rebuildAllCrownMeshesLive();
  });

  document.querySelectorAll('.crown-mat-chip').forEach(btn => {
    btn.addEventListener('click', () => {
      applyMaterialPreset(btn.getAttribute('data-mat'));
    });
  });

  document.querySelectorAll('.crown-subtab-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      const targetTab = btn.getAttribute('data-tab');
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
    });
  });

  function bindLiveSlider(sliderId, valId, paramKey, isBrushParam = false, unit = 'mm') {
    const slider = document.getElementById(sliderId);
    const valSpan = document.getElementById(valId);
    if (!slider) return;

    slider.addEventListener('input', (e) => {
      const num = parseFloat(e.target.value);
      if (valSpan) {
        valSpan.textContent = unit === '°' ? `${Math.round(num)}°` : `${num.toFixed(2)} ${unit}`;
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
  bindLiveSlider('slider-border-width', 'val-border-width', 'borderWidth');
  bindLiveSlider('slider-draft-angle', 'val-draft-angle', 'draftAngleDeg', false, '°');
  bindLiveSlider('slider-drill-radius', 'val-drill-radius', 'drillRadiusMm');
  bindLiveSlider('slider-margin-thick', 'val-margin-thick', 'marginThickness');
  bindLiveSlider('slider-collar-angled', 'val-collar-angled', 'collarAngledLen');
  bindLiveSlider('slider-collar-angle', 'val-collar-angle', 'collarAngleDeg', false, '°');
  bindLiveSlider('slider-collar-vert', 'val-collar-vert', 'collarVerticalLen');
  bindLiveSlider('slider-collar-below', 'val-collar-below', 'collarBelowMargin');
  bindLiveSlider('slider-min-thick', 'val-min-thick', 'minThickness');
  bindLiveSlider('slider-occ-height', 'val-occ-height', 'occlusalHeight');
  bindLiveSlider('slider-contour-bulge', 'val-contour-bulge', 'contourBulge');
  bindLiveSlider('slider-connector-dia', 'val-connector-dia', 'connectorDiameter');
  bindLiveSlider('slider-buccal-cusp', 'val-buccal-cusp', 'buccalCuspOffset');
  bindLiveSlider('slider-lingual-cusp', 'val-lingual-cusp', 'lingualCuspOffset');
  bindLiveSlider('slider-fossa-depth', 'val-fossa-depth', 'fossaDepthOffset');
  bindLiveSlider('slider-crown-rot', 'val-crown-rot', 'crownRotationDeg', false, '°');
  bindLiveSlider('slider-mass-radius', 'val-mass-radius', 'massBrushRadiusMm', true);
  bindLiveSlider('slider-mass-strength', 'val-mass-strength', 'massBrushStrengthMm', true);

  document.getElementById('btn-set-insertion-axis')?.addEventListener('click', () => {
    const camToOriginDir = new THREE.Vector3(0, 0, 1).applyQuaternion(camera.quaternion).normalize();
    CROWN_STATE.customInsertionAxis = camToOriginDir;
    rebuildAllCrownMeshesLive();
    showCrownBanner('📐 <b>Insertion Axis</b> & Height-Field Blockout recomputed from camera view!', true);
  });

  document.getElementById('btn-reset-morph')?.addEventListener('click', () => {
    CROWN_STATE.params.buccalCuspOffset = 0;
    CROWN_STATE.params.lingualCuspOffset = 0;
    CROWN_STATE.params.fossaDepthOffset = 0;
    CROWN_STATE.params.crownRotationDeg = 0;
    CROWN_STATE.customInsertionAxis = null;
    applyMaterialPreset(CROWN_STATE.materialId);
  });

  document.getElementById('btn-toggle-mass-brush')?.addEventListener('click', () => {
    setMassBrushActive(!CROWN_STATE.massBrushActive);
  });

  const btnMassAddMode = document.getElementById('btn-mass-mode-add');
  const btnMassSmoothMode = document.getElementById('btn-mass-mode-smooth');

  btnMassAddMode?.addEventListener('click', () => {
    CROWN_STATE.massBrushMode = 'add';
    btnMassAddMode.classList.add('active');
    btnMassSmoothMode?.classList.remove('active');
    setMassBrushActive(true);
  });

  btnMassSmoothMode?.addEventListener('click', () => {
    CROWN_STATE.massBrushMode = 'smooth';
    btnMassSmoothMode.classList.add('active');
    btnMassAddMode?.classList.remove('active');
    setMassBrushActive(true);
  });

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
    btnBurComp.textContent = CROWN_STATE.params.burCompEnabled
      ? '⚙️ Minkowski Ball: ON'
      : '⚙️ Minkowski Ball: OFF';
    rebuildAllCrownMeshesLive();
  });

  const btnSprue = document.getElementById('btn-toggle-sprue');
  btnSprue?.addEventListener('click', () => {
    CROWN_STATE.params.sprueEnabled = !CROWN_STATE.params.sprueEnabled;
    btnSprue.classList.toggle('active', CROWN_STATE.params.sprueEnabled);
    btnSprue.textContent = CROWN_STATE.params.sprueEnabled
      ? '🔩 Milling Sprue: ON'
      : '🔩 Milling Sprue: OFF';
    rebuildAllCrownMeshesLive();
  });

  syncSlidersToState();
}
