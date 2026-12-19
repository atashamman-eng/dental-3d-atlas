/* ==========================================================================
   Step 6: Occlusal & Proximal Contacts Engine (v65)
   Inspired by OccluView `occluview-contact` + DentCraft `contacts.rs`:
   - Perceptual Oklab Clinical & Articulating-Paper (Carbon) Heatmaps
   - Contact Cluster Counter & Penetration Stats
   - Smooth C¹ Proximal Contact Adaptation (-0.02mm against Neighbours)
   - Occlusal Auto-Cut Relief + Interactive Touch Wall-Thickness Probe
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE, getActiveClipPlanes, showHintBanner } from '../core/state.js';
import { buildCrownShaderMaterial } from '../core/materials.js';
import { bindParamSlider } from '../core/params.js';
import {
  scene,
  camera,
  renderer,
  restorationsRoot,
  requestRender
} from '../core/camera.js';
import { getAntagonistMeshes, updateScanClipping } from '../core/loader.js';
import { getActiveCrownMesh } from './crown.js';
import {
  getDetectedNeighbours,
  extractMesialDistalNeighbours
} from './neighbours.js';

const probeRaycaster = new THREE.Raycaster();
const probeNDC = new THREE.Vector2();
const probeVisualGroup = new THREE.Group();
probeVisualGroup.name = 'WallProbeMarkers';
scene.add(probeVisualGroup);

let activeHeatmapLaw = 'clinical'; // 'clinical' | 'paper'

// =========================================================================
// Perceptual Oklab Color Interpolation (OccluView `oklab.rs` + `law.rs`)
// =========================================================================
function srgbToLinear(c) {
  return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
}
function linearToSrgb(c) {
  const clamped = Math.max(0, Math.min(1, c));
  return clamped <= 0.0031308 ? 12.92 * clamped : 1.055 * (clamped ** (1 / 2.4)) - 0.055;
}
function rgbToOklab(r, g, b) {
  const lr = srgbToLinear(r), lg = srgbToLinear(g), lb = srgbToLinear(b);
  const l = Math.cbrt(0.4122214708 * lr + 0.5363325363 * lg + 0.0514459929 * lb);
  const m = Math.cbrt(0.2119034982 * lr + 0.6806995451 * lg + 0.1073969566 * lb);
  const s = Math.cbrt(0.0883024619 * lr + 0.2817188376 * lg + 0.6299787005 * lb);
  return [
    0.2104542553 * l + 0.7936177850 * m - 0.0040720468 * s,
    1.9779984951 * l - 2.4285922050 * m + 0.4505937099 * s,
    0.0259040371 * l + 0.7827717662 * m - 0.8086757660 * s
  ];
}
function oklabToRgb(L, a, b) {
  const l = (L + 0.3963377774 * a + 0.2158037573 * b) ** 3;
  const m = (L - 0.1055613458 * a - 0.0638541728 * b) ** 3;
  const s = (L - 0.0894841775 * a - 1.2914855480 * b) ** 3;
  return [
    linearToSrgb(+4.0767416621 * l - 3.3077115913 * m + 0.2309699292 * s),
    linearToSrgb(-1.2684380046 * l + 2.6097574011 * m - 0.3413193965 * s),
    linearToSrgb(-0.0041960863 * l - 0.7034186147 * m + 1.7076147010 * s)
  ];
}

// Clinical ramp stops (mm -> sRGB) matching OccluView CLINICAL standard
const CLINICAL_STOPS = [
  { d: -0.35, lab: rgbToOklab(0.55, 0.04, 0.16) }, // Deep Crimson heavy interference
  { d: -0.06, lab: rgbToOklab(0.94, 0.16, 0.16) }, // Vivid Red penetration
  { d:  0.00, lab: rgbToOklab(0.98, 0.80, 0.12) }, // Yellow zero contact
  { d:  0.03, lab: rgbToOklab(0.18, 0.80, 0.42) }, // Clinical Green ideal contact
  { d:  0.20, lab: rgbToOklab(0.32, 0.66, 0.96) }, // Cool Blue light clearance
  { d:  0.65, lab: rgbToOklab(0.95, 0.85, 0.42) }  // Exocad Yellow no contact
];

// Articulating Paper (Carbon Paper) stops matching OccluView TIGHTNESS mode
const PAPER_STOPS = [
  { d: -0.25, lab: rgbToOklab(0.12, 0.18, 0.72) }, // Deep Blue heavy carbon mark
  { d: -0.04, lab: rgbToOklab(0.18, 0.44, 0.96) }, // Bright Blue contact mark
  { d:  0.015, lab: rgbToOklab(0.55, 0.76, 0.98) }, // Faint ink halo
  { d:  0.05, lab: rgbToOklab(0.95, 0.85, 0.42) }  // Clean Exocad Yellow enamel
];

function sampleOklabRamp(signedDistMm, law) {
  const stops = law === 'paper' ? PAPER_STOPS : CLINICAL_STOPS;
  if (signedDistMm <= stops[0].d) {
    return oklabToRgb(stops[0].lab[0], stops[0].lab[1], stops[0].lab[2]);
  }
  const last = stops[stops.length - 1];
  if (signedDistMm >= last.d) {
    return oklabToRgb(last.lab[0], last.lab[1], last.lab[2]);
  }
  for (let i = 0; i < stops.length - 1; i++) {
    const s0 = stops[i], s1 = stops[i + 1];
    if (signedDistMm >= s0.d && signedDistMm <= s1.d) {
      const t = (signedDistMm - s0.d) / Math.max(1e-6, s1.d - s0.d);
      return oklabToRgb(
        s0.lab[0] + (s1.lab[0] - s0.lab[0]) * t,
        s0.lab[1] + (s1.lab[1] - s0.lab[1]) * t,
        s0.lab[2] + (s1.lab[2] - s0.lab[2]) * t
      );
    }
  }
  return [0.95, 0.85, 0.42];
}

// =========================================================================
// Spatial Hash Builders (Antagonist & Neighbours)
// =========================================================================
function buildSpatialHashFromPoints(points, cellSize = 1.6) {
  const grid = new Map();
  for (let i = 0; i < points.length; i++) {
    const p = points[i];
    const key = `${Math.floor(p.x / cellSize)},${Math.floor(p.y / cellSize)},${Math.floor(p.z / cellSize)}`;
    if (!grid.has(key)) grid.set(key, []);
    grid.get(key).push(p);
  }
  return { grid, cellSize };
}

function buildAntagonistSpatialGrid(cellSize = 1.8) {
  const antags = getAntagonistMeshes();
  if (!antags || antags.length === 0) return null;

  const pts = [];
  const v = new THREE.Vector3();
  const antagBox = new THREE.Box3();

  antags.forEach(mesh => {
    if (!mesh?.geometry?.attributes?.position) return;
    mesh.updateMatrixWorld(true);
    antagBox.expandByObject(mesh);
    const pos = mesh.geometry.attributes.position;
    const step = pos.count > 45000 ? Math.ceil(pos.count / 45000) : 1;
    for (let i = 0; i < pos.count; i += step) {
      v.fromBufferAttribute(pos, i).applyMatrix4(mesh.matrixWorld);
      pts.push(v.clone());
    }
  });

  if (pts.length === 0) return null;
  const { grid } = buildSpatialHashFromPoints(pts, cellSize);
  return { grid, cellSize, center: antagBox.getCenter(new THREE.Vector3()) };
}

function queryNearestInGrid(spatial, pt) {
  const { grid, cellSize } = spatial;
  const gx = Math.floor(pt.x / cellSize);
  const gy = Math.floor(pt.y / cellSize);
  const gz = Math.floor(pt.z / cellSize);
  let bestSq = Infinity;
  let bestPt = null;

  for (let dx = -1; dx <= 1; dx++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dz = -1; dz <= 1; dz++) {
        const bucket = grid.get(`${gx + dx},${gy + dy},${gz + dz}`);
        if (!bucket) continue;
        for (let k = 0; k < bucket.length; k++) {
          const dSq = pt.distanceToSquared(bucket[k]);
          if (dSq < bestSq) {
            bestSq = dSq;
            bestPt = bucket[k];
          }
        }
      }
    }
  }
  return { dist: Math.sqrt(bestSq), point: bestPt };
}

/**
 * Counts distinct 3D occlusal contact islands (OccluView `cluster_radius = 2.8mm`).
 */
function countContactClusters(contactPoints, clusterRadius = 2.8) {
  const rSq = clusterRadius * clusterRadius;
  const centers = [];
  for (let i = 0; i < contactPoints.length; i++) {
    const pt = contactPoints[i];
    let merged = false;
    for (let j = 0; j < centers.length; j++) {
      if (pt.distanceToSquared(centers[j]) <= rSq) {
        merged = true;
        break;
      }
    }
    if (!merged) centers.push(pt);
  }
  return centers.length;
}

/**
 * Computes Oklab Occlusal Contact Map (Clinical or Carbon Paper) and optionally
 * performs smooth Auto-Cut relief of penetrating occlusal contacts.
 */
export function runOcclusalContactMap(autoCut = false, lawOverride = null, silent = false) {
  const mesh = getActiveCrownMesh();
  if (!mesh) {
    if (!silent) showHintBanner('⚠️ Place a crown in Step 4 (Anatomy) first!', true, 2400);
    return false;
  }

  const spatial = buildAntagonistSpatialGrid(1.8);
  if (!spatial) {
    if (!silent) showHintBanner('⚠️ Load an Antagonist jaw scan for occlusal contacts!', true, 2800);
    return false;
  }

  const nextLaw = lawOverride || activeHeatmapLaw;

  // Toggle OFF if user taps the same heatmap button again
  if (!autoCut && DESIGN_STATE.heatmapEnabled && nextLaw === activeHeatmapLaw && !silent) {
    DESIGN_STATE.heatmapEnabled = false;
    document.getElementById('btn-toggle-heatmap')?.classList.remove('active');
    document.getElementById('btn-heatmap-paper')?.classList.remove('active');
    mesh.material?.dispose();
    mesh.material = buildCrownShaderMaterial(DESIGN_STATE, false);
    requestRender();
    showHintBanner('🌡 Occlusal Contact Map OFF', true, 1500);
    return true;
  }

  activeHeatmapLaw = nextLaw;
  mesh.updateMatrixWorld(true);
  const worldMat = mesh.matrixWorld.clone();
  const invMat = worldMat.clone().invert();
  const geo = mesh.geometry;
  const pos = geo.attributes.position;

  if (autoCut) {
    if (!mesh.userData.undoStack) mesh.userData.undoStack = [];
    mesh.userData.undoStack.push(new Float32Array(pos.array));
  }

  const mm = DESIGN_STATE.mmScale || 1.0;
  const unitCenter = new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3());
  const antagDir = spatial.center.clone().sub(unitCenter);
  const antagAbove = antagDir.y >= 0;
  const cutClearance = Math.max(0.0, -(DESIGN_STATE.params.booleanCutOffset || 0.0)) * mm;

  const colors = new Float32Array(pos.count * 3);
  const v = new THREE.Vector3();
  const contactPts = [];
  let heavyPenetrations = 0;
  let maxPenetrationMm = 0;

  for (let i = 0; i < pos.count; i++) {
    v.fromBufferAttribute(pos, i).applyMatrix4(worldMat);
    const { dist, point } = queryNearestInGrid(spatial, v);
    let signedDistMm = dist / mm;

    if (point) {
      const penetrating = antagAbove ? (v.y > point.y) : (v.y < point.y);
      if (penetrating && dist < 2.2 * mm) {
        signedDistMm = -(dist / mm);
        heavyPenetrations++;
        if (-signedDistMm > maxPenetrationMm) maxPenetrationMm = -signedDistMm;

        if (autoCut) {
          v.y = antagAbove ? (point.y - cutClearance) : (point.y + cutClearance);
          v.applyMatrix4(invMat);
          pos.setXYZ(i, v.x, v.y, v.z);
          signedDistMm = cutClearance / mm;
        }
      }
      if (signedDistMm <= 0.04) {
        contactPts.push(v.clone());
      }
    }

    const [r, g, b] = sampleOklabRamp(signedDistMm, activeHeatmapLaw);
    colors[i * 3] = r;
    colors[i * 3 + 1] = g;
    colors[i * 3 + 2] = b;
  }

  if (autoCut) {
    pos.needsUpdate = true;
    geo.computeVertexNormals();
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  DESIGN_STATE.heatmapEnabled = true;
  document.getElementById('btn-toggle-heatmap')?.classList.toggle('active', activeHeatmapLaw === 'clinical');
  document.getElementById('btn-heatmap-paper')?.classList.toggle('active', activeHeatmapLaw === 'paper');

  mesh.material?.dispose();
  mesh.material = buildCrownShaderMaterial(DESIGN_STATE, true);
  requestRender();

  const clusters = countContactClusters(contactPts, 2.8 * mm);
  const statsEl = document.getElementById('contacts-stats-line');
  if (statsEl) {
    statsEl.textContent = autoCut
      ? `✂️ Cut ${heavyPenetrations} pts • ${clusters} contact(s)`
      : `🎯 ${clusters} contact zone(s) • Max Pen: ${maxPenetrationMm.toFixed(2)}mm`;
  }

  if (!silent) {
    showHintBanner(
      autoCut
        ? `✂️ <b>Auto-Cut Relieved ${heavyPenetrations} points</b> (${clusters} occlusal contacts)`
        : (activeHeatmapLaw === 'paper'
          ? `🧻 <b>Carbon Paper Active</b> — ${clusters} contact mark(s)`
          : `🔥 <b>Clinical Oklab Map</b> — ${clusters} contact(s), Max ${maxPenetrationMm.toFixed(2)}mm`),
      true,
      3000
    );
  }
  return true;
}

/**
 * DentCraft-inspired Proximal Contact Adaptation (`contacts.rs -> adapt_to_neighbours`):
 * Uses smooth C¹ radial kernels (`radius = 1.6mm`, `maxShift = 0.85mm`) to gently
 * push or relieve the mesial & distal crown walls to a clinical -0.02mm light
 * contact against detected neighbour teeth while locking the cervical margin.
 */
export function adaptProximalContactsToNeighbours(silent = false) {
  const mesh = getActiveCrownMesh();
  if (!mesh) {
    if (!silent) showHintBanner('⚠️ Place a crown in Step 4 first!', true, 2200);
    return false;
  }

  let nbr = getDetectedNeighbours();
  if (!nbr) nbr = extractMesialDistalNeighbours();
  if (!nbr || nbr.allNeighbourPoints.length < 12) {
    if (!silent) showHintBanner('ℹ️ No adjacent neighbour teeth detected around this die.', true, 2600);
    return false;
  }

  const mm = nbr.mm || 1.0;
  const spatial = buildSpatialHashFromPoints(nbr.allNeighbourPoints, 1.8 * mm);

  mesh.updateMatrixWorld(true);
  const worldMat = mesh.matrixWorld.clone();
  const invWorldMat = worldMat.clone().invert();
  const normMat = new THREE.Matrix3().getNormalMatrix(worldMat);

  const posAttr = mesh.geometry.attributes.position;
  const normAttr = mesh.geometry.attributes.normal;

  if (!mesh.userData.undoStack) mesh.userData.undoStack = [];
  mesh.userData.undoStack.push(new Float32Array(posAttr.array));

  const targetTightnessMm = -0.02; // Clinical floss-snap contact
  const maxGrowMm = 0.75;
  const maxCutMm = 0.85;
  const kernelRadiusMm = 1.65;

  const vW = new THREE.Vector3();
  const nW = new THREE.Vector3();
  const toNbr = new THREE.Vector3();
  const kernels = []; // { center: Vector3, delta: Vector3 }

  // Pass 1: Sample proximal wall vertices facing Mesial or Distal neighbours
  for (let i = 0; i < posAttr.count; i++) {
    vW.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
    const hMm = vW.clone().sub(nbr.marginCenter).dot(nbr.axis) / mm;
    if (hMm < 1.35) continue; // Keep cervical margin collar locked

    nW.fromBufferAttribute(normAttr, i).applyMatrix3(normMat).normalize();
    const mdAlign = Math.abs(nW.dot(nbr.mdDir));
    if (mdAlign < 0.42) continue; // Only proximal contact surfaces

    const { dist, point } = queryNearestInGrid(spatial, vW);
    if (!point) continue;

    toNbr.subVectors(point, vW);
    const signedGapMm = (toNbr.dot(nW) >= 0 ? dist : -dist) / mm;

    // Only adapt within proximity band [-1.2mm interference .. +1.2mm small open gap]
    if (signedGapMm < -1.2 || signedGapMm > 1.2) continue;

    let shiftMm = signedGapMm - targetTightnessMm;
    if (Math.abs(shiftMm) < 0.03) continue;

    shiftMm = Math.max(-maxCutMm, Math.min(maxGrowMm, shiftMm));
    kernels.push({
      center: vW.clone(),
      delta: nW.clone().multiplyScalar(shiftMm * mm)
    });
  }

  if (kernels.length === 0) {
    if (!silent) showHintBanner('✅ Proximal contacts already within clinical tolerance!', true, 2400);
    return true;
  }

  // Subsample kernels for fast smooth C¹ blending on mobile
  const stride = Math.max(1, Math.floor(kernels.length / 90));
  const sampled = [];
  for (let k = 0; k < kernels.length; k += stride) sampled.push(kernels[k]);

  const rWorld = kernelRadiusMm * mm;
  const rWorldSq = rWorld * rWorld;
  const accDelta = new THREE.Vector3();

  // Pass 2: Apply C¹ cubic kernel displacement across proximal wall
  for (let i = 0; i < posAttr.count; i++) {
    vW.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
    const hMm = vW.clone().sub(nbr.marginCenter).dot(nbr.axis) / mm;
    if (hMm < 1.0) continue;

    const marginFade = Math.min(1.0, (hMm - 1.0) / 1.0);
    accDelta.set(0, 0, 0);
    let wSum = 0;

    for (let k = 0; k < sampled.length; k++) {
      const ker = sampled[k];
      const dSq = vW.distanceToSquared(ker.center);
      if (dSq >= rWorldSq) continue;
      const t = 1.0 - Math.sqrt(dSq) / rWorld;
      const w = t * t * (3.0 - 2.0 * t);
      accDelta.addScaledVector(ker.delta, w);
      wSum += w;
    }

    if (wSum > 1e-4) {
      // Normalized weighted average prevents kernel stacking overshoot
      accDelta.divideScalar(Math.max(1.0, wSum));
      const len = accDelta.length();
      const maxLim = maxCutMm * mm;
      if (len > maxLim) accDelta.multiplyScalar(maxLim / len);

      vW.addScaledVector(accDelta, marginFade * 0.85);
      vW.applyMatrix4(invWorldMat);
      posAttr.setXYZ(i, vW.x, vW.y, vW.z);
    }
  }

  posAttr.needsUpdate = true;
  mesh.geometry.computeVertexNormals();
  requestRender();

  const statsEl = document.getElementById('contacts-stats-line');
  if (statsEl) statsEl.textContent = `🤝 Proximal adapted (${sampled.length} zones • -0.02mm)`;
  if (!silent) {
    showHintBanner(`🤝 <b>Proximal Contacts Adapted</b> to ${nbr.neighbourCount} neighbour(s) (-0.02mm floss contact)`, true, 3000);
  }
  return true;
}

// =========================================================================
// OccluView-Style Interactive Wall-Thickness Probe (`measure.rs`)
// =========================================================================
export function clearWallProbeVisuals() {
  while (probeVisualGroup.children.length > 0) {
    const c = probeVisualGroup.children[0];
    probeVisualGroup.remove(c);
    c.geometry?.dispose();
    c.material?.dispose();
  }
  requestRender();
}

export function setWallProbeActive(active) {
  DESIGN_STATE.wallProbeActive = Boolean(active);
  const btn = document.getElementById('btn-wall-probe');
  btn?.classList.toggle('active', DESIGN_STATE.wallProbeActive);
  if (!DESIGN_STATE.wallProbeActive) {
    clearWallProbeVisuals();
  } else {
    showHintBanner('📏 <b>Wall Probe ON</b> — Tap any spot on the crown to measure exact wall thickness!', true, 3200);
  }
}

function runWallProbeAtClientPos(clientX, clientY) {
  const mesh = getActiveCrownMesh();
  if (!mesh) return;

  const rect = renderer.domElement.getBoundingClientRect();
  probeNDC.x = ((clientX - rect.left) / rect.width) * 2 - 1;
  probeNDC.y = -((clientY - rect.top) / rect.height) * 2 + 1;
  probeRaycaster.setFromCamera(probeNDC, camera);

  const hits = probeRaycaster.intersectObject(mesh, false);
  if (hits.length === 0) return;

  const entry = hits[0].point.clone();
  const normMat = new THREE.Matrix3().getNormalMatrix(mesh.matrixWorld);
  const outNorm = hits[0].face
    ? hits[0].face.normal.clone().applyMatrix3(normMat).normalize()
    : new THREE.Vector3(0, 1, 0);
  const inDir = outNorm.clone().negate();
  const mm = DESIGN_STATE.mmScale || 1.0;

  probeRaycaster.set(entry.clone().addScaledVector(inDir, 0.04 * mm), inDir);
  probeRaycaster.near = 0.02 * mm;
  probeRaycaster.far = 14.0 * mm;

  // Check distance to inner crown wall (if hollow merged) or prep die underneath
  const targets = [mesh];
  if (DESIGN_STATE.prepMesh && DESIGN_STATE.prepMesh.visible) targets.push(DESIGN_STATE.prepMesh);
  const backHits = probeRaycaster.intersectObjects(targets, false);

  clearWallProbeVisuals();
  const dotGeo = new THREE.SphereGeometry(0.18 * mm, 14, 14);

  if (backHits.length > 0) {
    const exit = backHits[0].point.clone();
    const thickMm = entry.distanceTo(exit) / mm;
    const minReq = DESIGN_STATE.params.minThickness || 0.60;
    const colHex = thickMm < minReq ? 0xef4444 : (thickMm < minReq + 0.25 ? 0xf59e0b : 0x22c55e);

    const m1 = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: colHex }));
    m1.position.copy(entry);
    const m2 = new THREE.Mesh(dotGeo.clone(), new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
    m2.position.copy(exit);
    const lineGeo = new THREE.BufferGeometry().setFromPoints([entry, exit]);
    const line = new THREE.Line(lineGeo, new THREE.LineBasicMaterial({ color: colHex }));

    probeVisualGroup.add(m1, m2, line);
    requestRender();

    const badge = thickMm < minReq ? '🔴 THIN' : '🟢 SAFE';
    const statsEl = document.getElementById('contacts-stats-line');
    if (statsEl) statsEl.textContent = `📏 Wall: ${thickMm.toFixed(2)} mm (${badge})`;
    showHintBanner(`📏 <b>Wall Thickness: ${thickMm.toFixed(2)} mm</b> ${badge} (Min ${minReq.toFixed(2)} mm)`, true, 3600);
  } else {
    const m1 = new THREE.Mesh(dotGeo, new THREE.MeshBasicMaterial({ color: 0x38bdf8 }));
    m1.position.copy(entry);
    probeVisualGroup.add(m1);
    requestRender();
    showHintBanner('📏 No inner wall hit here — run <b>Merge Hollow</b> or enable Prep scan.', true, 2600);
  }
}

export function applyClippingPlane() {
  const s = DESIGN_STATE.clipFlip;
  const pos = DESIGN_STATE.clipPos;

  if (DESIGN_STATE.clipAxis === 'x') DESIGN_STATE.clipPlane.set(new THREE.Vector3(-s, 0, 0), pos * s);
  else if (DESIGN_STATE.clipAxis === 'y') DESIGN_STATE.clipPlane.set(new THREE.Vector3(0, -s, 0), pos * s);
  else if (DESIGN_STATE.clipAxis === 'z') DESIGN_STATE.clipPlane.set(new THREE.Vector3(0, 0, -s), pos * s);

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

export function bindOcclusionAndSlicerControls() {
  document.getElementById('btn-toggle-heatmap')?.addEventListener('click', () => runOcclusalContactMap(false, 'clinical'));
  document.getElementById('btn-heatmap-paper')?.addEventListener('click', () => runOcclusalContactMap(false, 'paper'));
  document.getElementById('btn-adapt-proximal')?.addEventListener('click', () => adaptProximalContactsToNeighbours(false));
  document.getElementById('btn-auto-cut-occl')?.addEventListener('click', () => runOcclusalContactMap(true, activeHeatmapLaw));
  document.getElementById('btn-wall-probe')?.addEventListener('click', () => setWallProbeActive(!DESIGN_STATE.wallProbeActive));

  bindParamSlider('slider-boolean-offset', 'val-boolean-offset', DESIGN_STATE.params, 'booleanCutOffset', 'mm');

  // Tap-to-probe listener on 3D canvas
  const domEl = renderer.domElement;
  let px = 0, py = 0, pt = 0;
  domEl.addEventListener('pointerdown', (e) => {
    px = e.clientX; py = e.clientY; pt = performance.now();
  });
  domEl.addEventListener('pointerup', (e) => {
    if (!DESIGN_STATE.wallProbeActive || DESIGN_STATE.currentWizardStep !== 'contacts') return;
    if (Math.hypot(e.clientX - px, e.clientY - py) > 8 || performance.now() - pt > 350) return;
    runWallProbeAtClientPos(e.clientX, e.clientY);
  });

  document.querySelectorAll('#step-pane-contacts [data-clip]').forEach(btn => {
    btn.addEventListener('click', () => {
      document.querySelectorAll('#step-pane-contacts [data-clip]').forEach(b => b.classList.remove('active'));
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
    showHintBanner('⇄ Flipped cross-section side', true, 1600);
  });
}
