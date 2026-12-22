/* ==========================================================================
   Proximal Neighbour Detection + Smart Peak Elevation Solver (v69)
   Combines:
   - Our FDI directional-cylindrical arch search
   - DentCraft `inside_grown` (+0.8mm) die-exclusion & TriMesh extraction
     for Rust `contacts.rs` C1 KernelTree contact adaptation
   - DQ Dental CAD facing-normal filter (`minFacingCos`) + healthy neighbour
     occlusal peak averaging (filters out adjacent prepared stumps < maxDieH+0.85mm
     and applies clinical FDI anterior aesthetic offsets!)
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE } from '../core/state.js';
import { scene, requestRender } from '../core/camera.js';
import { getPrepMesh } from '../core/loader.js';
import { MARGIN_STATE } from './margin.js';

const neighbourCache = new Map(); // fdi -> NeighbourData
let previewGroup = null;
let previewTimer = null;

export function clearNeighbourCache() {
  neighbourCache.clear();
  clearNeighbourPreview();
}

export function getDetectedNeighbours(fdiOverride = null) {
  const fdi = fdiOverride || MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  return fdi ? neighbourCache.get(fdi) || null : null;
}

function clearNeighbourPreview() {
  if (previewTimer) {
    clearTimeout(previewTimer);
    previewTimer = null;
  }
  if (previewGroup) {
    scene.remove(previewGroup);
    previewGroup.traverse((c) => {
      c.geometry?.dispose?.();
      c.material?.dispose?.();
    });
    previewGroup = null;
    requestRender();
  }
}

function pointInPoly2D(px, py, polyU, polyV) {
  let inside = false;
  const n = polyU.length;
  for (let i = 0, j = n - 1; i < n; j = i++) {
    const xi = polyU[i], yi = polyV[i];
    const xj = polyU[j], yj = polyV[j];
    const intersect = ((yi > py) !== (yj > py)) &&
      (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

function percentileSorted(arr, pct) {
  if (!arr || arr.length === 0) return null;
  const sorted = Float64Array.from(arr).sort();
  const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor((sorted.length - 1) * pct)));
  return sorted[idx];
}

/**
 * Estimates whole-arch orientation (arch front & right vector) from the jaw scan,
 * then resolves anatomical facial (BL) and mesial-distal (MD) unit directions
 * from the tooth's FDI quadrant & position.
 */
function resolveArchFdiDirections(prepMesh, marginCenter, axis, fdi) {
  const ref = Math.abs(axis.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, axis).normalize();
  const t2 = new THREE.Vector3().crossVectors(axis, t1).normalize();

  // Compute full-arch centroid in the occlusal plane (horseshoe center lies lingual to every tooth!)
  prepMesh.updateMatrixWorld(true);
  const pos = prepMesh.geometry.attributes.position;
  const step = Math.max(1, Math.floor(pos.count / 4500));
  const v = new THREE.Vector3();
  const archCenter = new THREE.Vector3();
  let nSamples = 0;

  for (let i = 0; i < pos.count; i += step) {
    v.fromBufferAttribute(pos, i).applyMatrix4(prepMesh.matrixWorld);
    archCenter.add(v);
    nSamples++;
  }
  if (nSamples > 0) archCenter.divideScalar(nSamples);

  // Vector from arch center -> tooth points outward (facial / buccal) on any horseshoe arch!
  let blDir = marginCenter.clone().sub(archCenter);
  blDir.addScaledVector(axis, -blDir.dot(axis));

  if (blDir.lengthSq() > 4.0) {
    blDir.normalize();
  } else {
    // Fallback for single-die / quadrant scans where archCenter ≈ marginCenter
    blDir.copy(t2);
  }

  let mdDir = new THREE.Vector3().crossVectors(axis, blDir).normalize();

  // Ensure consistent mesial sign from FDI quadrant:
  // Upper Right (1x) & Lower Left (3x) vs Upper Left (2x) & Lower Right (4x)
  const num = Number(fdi) || 16;
  const quad = Math.floor(num / 10);
  const isRightSide = quad === 1 || quad === 4;
  if (!isRightSide) mdDir.negate();

  // Re-orthogonalize cleanly
  blDir.crossVectors(mdDir, axis).normalize();
  return { mdDir, blDir };
}

/**
 * Clinical FDI anterior aesthetic height offset (mm) relative to the line
 * connecting the two adjacent healthy teeth.
 */
function getFdiHeightOffsetMm(fdi) {
  const num = Number(fdi) || 16;
  const quad = Math.floor(num / 10);
  const digit = num % 10;
  const isUpper = quad === 1 || quad === 2;

  if (digit === 2) return isUpper ? -0.55 : -0.10; // Lateral incisor sits slightly shorter than central-canine line
  if (digit === 3) return isUpper ? +0.40 : +0.25; // Canine cusp rises slightly for canine guidance
  if (digit === 1) return isUpper ? +0.15 : 0.0;
  return 0.0; // Premolars & Molars follow the Curve of Spee average cleanly
}

/**
 * Main Neighbour Extractor:
 * 1. Isolates Mesial & Distal neighbour triangle submeshes (`mesialTriMesh`, `distalTriMesh`)
 *    for direct use in DentCraft Rust/WASM `adapt_contacts` (C1 KernelTree + 13-step bisection).
 * 2. Computes facing proximal gap width (DQ Dental CAD `minFacingCos` + 45%-90% contact band).
 * 3. Computes smart occlusal height target by averaging healthy neighbour peaks relative to `maxDieH`
 *    (automatically excluding adjacent prepared stumps!).
 */
export function extractMesialDistalNeighbours(fdiOverride = null) {
  const prepMesh = getPrepMesh() || DESIGN_STATE.prepMesh;
  const fdi = fdiOverride || MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  const entry = fdi ? MARGIN_STATE.savedMargins.get(fdi) : null;
  const marginPts = entry?.denseMarginPolyline?.length >= 6
    ? entry.denseMarginPolyline
    : (entry?.controlPoints?.length >= 3 ? entry.controlPoints : MARGIN_STATE.controlPoints);

  if (!prepMesh?.geometry?.attributes?.position || !marginPts || marginPts.length < 3) {
    return null;
  }

  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
  const axis = (
    DESIGN_STATE.customInsertionAxis ||
    entry?.insertionAxis ||
    MARGIN_STATE.insertionAxis ||
    new THREE.Vector3(0, 1, 0)
  ).clone().normalize();

  const curve = new THREE.CatmullRomCurve3(marginPts, true, 'centripetal', 0.5);
  const denseMargin = curve.getPoints(96);

  const marginCenter = new THREE.Vector3();
  denseMargin.forEach(p => marginCenter.add(p));
  marginCenter.divideScalar(denseMargin.length);

  const { mdDir, blDir } = resolveArchFdiDirections(prepMesh, marginCenter, axis, fdi);

  // Compute margin bounding extents in (mdDir, blDir, axis)
  let minMarginH = Infinity, maxMarginH = -Infinity;
  let minMarginMD = Infinity, maxMarginMD = -Infinity;
  let minMarginBL = Infinity, maxMarginBL = -Infinity;

  const polyU = new Float64Array(denseMargin.length);
  const polyV = new Float64Array(denseMargin.length);
  const grownU = new Float64Array(denseMargin.length);
  const grownV = new Float64Array(denseMargin.length);
  const growWorld = 0.80 * mm; // DentCraft `MARGIN_GROW_MM`

  for (let i = 0; i < denseMargin.length; i++) {
    const rel = denseMargin[i].clone().sub(marginCenter);
    const md = rel.dot(mdDir);
    const bl = rel.dot(blDir);
    const h = rel.dot(axis);

    if (h < minMarginH) minMarginH = h;
    if (h > maxMarginH) maxMarginH = h;
    if (md < minMarginMD) minMarginMD = md;
    if (md > maxMarginMD) maxMarginMD = md;
    if (bl < minMarginBL) minMarginBL = bl;
    if (bl > maxMarginBL) maxMarginBL = bl;

    polyU[i] = md;
    polyV[i] = bl;
    const r = Math.hypot(md, bl);
    const sc = r > 1e-5 ? (r + growWorld) / r : 1.0;
    grownU[i] = md * sc;
    grownV[i] = bl * sc;
  }

  const blHalfSpan = Math.max(2.5 * mm, (maxMarginBL - minMarginBL) * 0.5);
  const blCorridorHalf = blHalfSpan + 1.8 * mm;
  const mdMaxReach = Math.max(Math.abs(minMarginMD), Math.abs(maxMarginMD)) + 7.2 * mm;
  const minNbrH = maxMarginH - 1.2 * mm;
  const maxNbrH = maxMarginH + 14.0 * mm;

  prepMesh.updateMatrixWorld(true);
  const worldMat = prepMesh.matrixWorld;
  const detNeg = worldMat.determinant() < 0;
  const posAttr = prepMesh.geometry.attributes.position;
  const idxAttr = prepMesh.geometry.index;
  const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const cTri = new THREE.Vector3();
  const e1 = new THREE.Vector3();
  const e2 = new THREE.Vector3();
  const fNorm = new THREE.Vector3();

  // Submesh builders for Mesial (+md) and Distal (-md)
  const makeSubmeshBuilder = () => ({ remap: new Map(), pos: [], idx: [] });
  const mBuild = makeSubmeshBuilder();
  const dBuild = makeSubmeshBuilder();

  const addTriToBuilder = (b, i0, i1, i2, p0, p1, p2) => {
    const addV = (orig, p) => {
      let id = b.remap.get(orig);
      if (id === undefined) {
        id = b.pos.length / 3;
        b.remap.set(orig, id);
        b.pos.push(p.x, p.y, p.z);
      }
      return id;
    };
    b.idx.push(addV(i0, p0), addV(i1, p1), addV(i2, p2));
  };

  let maxDieH = maxMarginH;
  const mesialAllH = [];
  const distalAllH = [];
  const mesialFacingMD = [];
  const distalFacingMD = [];
  const nbrBLValues = [];
  const allNeighbourPoints = [];

  for (let t = 0; t < triCount; t++) {
    let i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
    let i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
    let i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;
    if (detNeg) { const tmp = i1; i1 = i2; i2 = tmp; }

    vA.fromBufferAttribute(posAttr, i0).applyMatrix4(worldMat);
    vB.fromBufferAttribute(posAttr, i1).applyMatrix4(worldMat);
    vC.fromBufferAttribute(posAttr, i2).applyMatrix4(worldMat);

    cTri.copy(vA).add(vB).add(vC).multiplyScalar(1 / 3);
    const rel = cTri.clone().sub(marginCenter);
    const md = rel.dot(mdDir);
    const bl = rel.dot(blDir);
    const h = rel.dot(axis);

    if (Math.abs(md) > mdMaxReach || Math.abs(bl) > blCorridorHalf) continue;
    if (h < minMarginH - 1.5 * mm || h > maxNbrH) continue;

    // Track exact stump peak elevation (`maxDieH`) inside the un-grown margin polygon
    if (h >= minMarginH - 0.4 * mm && pointInPoly2D(md, bl, polyU, polyV)) {
      if (h > maxDieH) maxDieH = h;
      continue;
    }

    // Exclude die cuff (+0.80mm) and deep gingiva
    if (h < minNbrH) continue;
    if (pointInPoly2D(md, bl, grownU, grownV)) continue;

    e1.subVectors(vB, vA);
    e2.subVectors(vC, vA);
    fNorm.crossVectors(e1, e2);
    const len = fNorm.length();
    if (len < 1e-9) continue;
    fNorm.divideScalar(len);

    const isMesialSide = md >= 0;
    const distFromMarginEdge = isMesialSide ? (md - maxMarginMD) : (minMarginMD - md);
    if (distFromMarginEdge < 0.35 * mm || distFromMarginEdge > 6.8 * mm) continue;

    // DQ Dental CAD facing-normal filter: keep triangles facing the prep OR occlusal cusps
    const facingCos = isMesialSide ? -fNorm.dot(mdDir) : fNorm.dot(mdDir);
    const upCos = fNorm.dot(axis);
    if (facingCos < 0.06 && upCos < 0.30) continue;

    if (isMesialSide) {
      addTriToBuilder(mBuild, i0, i1, i2, vA, vB, vC);
      mesialAllH.push(h);
      if (facingCos >= 0.15) mesialFacingMD.push(md);
    } else {
      addTriToBuilder(dBuild, i0, i1, i2, vA, vB, vC);
      distalAllH.push(h);
      if (facingCos >= 0.15) distalFacingMD.push(md);
    }

    nbrBLValues.push(bl);
    if (allNeighbourPoints.length < 4000) {
      allNeighbourPoints.push(cTri.clone());
    }
  }

  // Evaluate each side's occlusal peak (97th percentile = immune to scan noise spikes)
  const hasMesialMesh = mBuild.idx.length >= 24;
  const hasDistalMesh = dBuild.idx.length >= 24;

  const mesialPeakH = hasMesialMesh ? percentileSorted(mesialAllH, 0.97) : null;
  const distalPeakH = hasDistalMesh ? percentileSorted(distalAllH, 0.97) : null;

  // Clinical Stump Filter: an adjacent prepared die is typically near or below `maxDieH + 0.85mm`
  const healthyThresholdH = maxDieH + 0.85 * mm;
  const mesialHealthy = mesialPeakH !== null && mesialPeakH >= healthyThresholdH;
  const distalHealthy = distalPeakH !== null && distalPeakH >= healthyThresholdH;

  // Compute Smart Target Occlusal Elevation (average of healthy neighbour peaks + FDI aesthetic offset)
  const fdiOffsetMm = getFdiHeightOffsetMm(fdi);
  const minOccThickMm = Math.max(0.95, Number(DESIGN_STATE.params.occlusalMinThickness ?? 1.00));
  const safetyFloorH = maxDieH + minOccThickMm * mm;

  let rawTargetTopH;
  let heightSource = 'die_fallback';
  if (mesialHealthy && distalHealthy) {
    rawTargetTopH = 0.5 * (mesialPeakH + distalPeakH) + fdiOffsetMm * mm;
    heightSource = 'both_peaks';
  } else if (mesialHealthy) {
    rawTargetTopH = mesialPeakH + fdiOffsetMm * mm;
    heightSource = 'mesial_peak';
  } else if (distalHealthy) {
    rawTargetTopH = distalPeakH + fdiOffsetMm * mm;
    heightSource = 'distal_peak';
  } else {
    rawTargetTopH = maxDieH + 2.0 * mm;
  }

  const smartTargetTopH = Math.max(safetyFloorH, rawTargetTopH);
  const smartTargetTopMm = smartTargetTopH / mm;

  // Compute Mesial-Distal gap width & horizontal center offset (10th percentile of facing walls)
  const mesialWallMD = mesialFacingMD.length >= 8
    ? percentileSorted(mesialFacingMD, 0.12)
    : (hasMesialMesh ? maxMarginMD + 2.2 * mm : null);
  const distalWallMD = distalFacingMD.length >= 8
    ? percentileSorted(distalFacingMD, 0.88)
    : (hasDistalMesh ? minMarginMD - 2.2 * mm : null);

  let gapWidthWorld = (maxMarginMD - minMarginMD) + 1.8 * mm;
  let centerOffsetMD = 0;
  if (mesialWallMD !== null && distalWallMD !== null && mesialWallMD > distalWallMD + 2.5 * mm) {
    gapWidthWorld = mesialWallMD - distalWallMD;
    centerOffsetMD = 0.5 * (mesialWallMD + distalWallMD);
  } else if (mesialWallMD !== null) {
    gapWidthWorld = Math.max(gapWidthWorld, 2.0 * Math.abs(mesialWallMD));
  } else if (distalWallMD !== null) {
    gapWidthWorld = Math.max(gapWidthWorld, 2.0 * Math.abs(distalWallMD));
  }

  // Estimate bucco-lingual arch width from neighbours (clamped safely)
  let blWidthMm = (maxMarginBL - minMarginBL) / mm + 1.4;
  if (nbrBLValues.length >= 20) {
    const p10 = percentileSorted(nbrBLValues, 0.08);
    const p90 = percentileSorted(nbrBLValues, 0.92);
    const estBL = (p90 - p10) / mm;
    if (estBL >= 4.5 && estBL <= 13.5) {
      blWidthMm = estBL;
    }
  }

  // Optional gentle MD tilt vector along the line connecting both healthy neighbour peaks
  let mdTiltRad = 0;
  if (mesialHealthy && distalHealthy && mesialWallMD !== null && distalWallMD !== null) {
    const spanMD = Math.max(4.0 * mm, (mesialWallMD - distalWallMD) + 3.0 * mm);
    mdTiltRad = Math.max(-0.22, Math.min(0.22, Math.atan2(mesialPeakH - distalPeakH, spanMD)));
  }

  const neighbourCount = (hasMesialMesh ? 1 : 0) + (hasDistalMesh ? 1 : 0);
  const healthyCount = (mesialHealthy ? 1 : 0) + (distalHealthy ? 1 : 0);

  const result = {
    fdi,
    mm,
    axis,
    mdDir,
    blDir,
    marginCenter,
    minMarginH,
    maxMarginH,
    maxDieH,
    gapWidthMm: Math.max(4.5, Math.min(14.0, gapWidthWorld / mm)),
    blWidthMm: Math.max(4.5, Math.min(13.5, blWidthMm)),
    occlusalTopMm: smartTargetTopMm,
    smartTargetTopH,
    smartTargetTopMm,
    heightSource,
    mdTiltRad,
    centerOffsetMD,
    neighbourCount,
    healthyCount,
    mesialHealthy,
    distalHealthy,
    mesialPeakH,
    distalPeakH,
    mesialTriMesh: hasMesialMesh
      ? { positions: new Float32Array(mBuild.pos), indices: new Uint32Array(mBuild.idx) }
      : null,
    distalTriMesh: hasDistalMesh
      ? { positions: new Float32Array(dBuild.pos), indices: new Uint32Array(dBuild.idx) }
      : null,
    allNeighbourPoints
  };

  neighbourCache.set(fdi, result);

  const badge = document.getElementById('neighbours-status-badge');
  if (badge) {
    if (neighbourCount > 0) {
      const tag = healthyCount === 2 ? '2 Healthy' : (healthyCount === 1 ? '1 Healthy' : `${neighbourCount} Found`);
      badge.textContent = `${tag} • Gap ${result.gapWidthMm.toFixed(1)}mm`;
    } else {
      badge.textContent = 'None (1:1 Mode)';
    }
  }

  return result;
}

/**
 * Briefly highlights extracted Mesial (Cyan) & Distal (Violet) neighbour surfaces
 * so the designer can visually verify neighbour isolation.
 */
export function flashNeighbourPreview(nbr, durationMs = 1800) {
  clearNeighbourPreview();
  if (!nbr || (!nbr.mesialTriMesh && !nbr.distalTriMesh)) return;

  previewGroup = new THREE.Group();
  previewGroup.name = 'NeighbourPreviewFlash';

  const addMesh = (tm, colorHex) => {
    if (!tm || tm.indices.length < 3) return;
    const geo = new THREE.BufferGeometry();
    geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(tm.positions), 3));
    geo.setIndex(new THREE.BufferAttribute(new Uint32Array(tm.indices), 1));
    geo.computeVertexNormals();
    const mat = new THREE.MeshStandardMaterial({
      color: colorHex,
      transparent: true,
      opacity: 0.48,
      roughness: 0.5,
      side: THREE.DoubleSide,
      polygonOffset: true,
      polygonOffsetFactor: -2
    });
    previewGroup.add(new THREE.Mesh(geo, mat));
  };

  addMesh(nbr.mesialTriMesh, 0x38bdf8);
  addMesh(nbr.distalTriMesh, 0xa855f7);

  if (previewGroup.children.length > 0) {
    scene.add(previewGroup);
    requestRender();
    previewTimer = setTimeout(clearNeighbourPreview, durationMs);
  }
}
