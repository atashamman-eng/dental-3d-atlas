/* ==========================================================================
   Geometric Adjacent Tooth Detector & Jaw Orientation Engine (v65)
   Inspired by DentCraft `contacts_step.rs` + `orient.rs`:
   Extracts Mesial & Distal neighbour crowns strictly outside the grown
   margin loop (+0.8mm) to auto-compute exact crown width, height & angle.
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE } from '../core/state.js';
import { axisAnalysisRoot, requestRender } from '../core/camera.js';
import { getPrepMesh } from '../core/loader.js';
import { MARGIN_STATE } from './margin.js';

const detectedCache = new Map(); // fdi -> NeighbourAnalysisResult

function pointInPolygon2D(px, py, poly2D) {
  let inside = false;
  for (let i = 0, j = poly2D.length - 1; i < poly2D.length; j = i++) {
    const xi = poly2D[i][0], yi = poly2D[i][1];
    const xj = poly2D[j][0], yj = poly2D[j][1];
    if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

function percentileSorted(arr, p) {
  if (!arr || arr.length === 0) return 0;
  const idx = Math.max(0, Math.min(arr.length - 1, Math.floor((arr.length - 1) * p)));
  return arr[idx];
}

/**
 * Solves 2x2 symmetric covariance matrix eigenvectors to get the local
 * Mesio-Distal arch tangent along which the two adjacent teeth lie.
 */
function principal2DAxis(samplesUV) {
  if (samplesUV.length < 6) return [1, 0];
  let mx = 0, my = 0;
  for (let i = 0; i < samplesUV.length; i++) {
    mx += samplesUV[i][0];
    my += samplesUV[i][1];
  }
  mx /= samplesUV.length;
  my /= samplesUV.length;

  let cxx = 0, cxy = 0, cyy = 0;
  for (let i = 0; i < samplesUV.length; i++) {
    const dx = samplesUV[i][0] - mx;
    const dy = samplesUV[i][1] - my;
    cxx += dx * dx;
    cxy += dx * dy;
    cyy += dy * dy;
  }

  const angle = 0.5 * Math.atan2(2 * cxy, cxx - cyy);
  return [Math.cos(angle), Math.sin(angle)];
}

export function getDetectedNeighbours(fdi) {
  const key = fdi || MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  return key ? (detectedCache.get(key) || null) : null;
}

export function clearNeighbourCache() {
  detectedCache.clear();
}

/**
 * Extracts Mesial and Distal adjacent teeth directly from the Prep jaw scan
 * around the traced margin line, computing:
 * - `mdDir` (unit mesio-distal vector along the arch)
 * - `blDir` (unit buccal/facial outward vector)
 * - `gapWidthMm` (interproximal span between adjacent tooth contact walls)
 * - `blWidthMm` (bucco-lingual width matched to neighbours)
 * - `occlusalTopMm` (incisal/occlusal height of adjacent teeth above margin)
 * - `centerOffsetMD` (exact shift along MD to center crown between neighbours)
 * - `mesialPoints` & `distalPoints` (for proximal contact adaptation!)
 */
export function extractMesialDistalNeighbours(fdiOverride = null) {
  const prepMesh = getPrepMesh();
  const fdi = fdiOverride || MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  if (!prepMesh || !fdi) return null;

  const entry = MARGIN_STATE.savedMargins.get(fdi);
  const marginPts = entry?.denseMarginPolyline?.length >= 6
    ? entry.denseMarginPolyline
    : (entry?.controlPoints?.length >= 3 ? entry.controlPoints : MARGIN_STATE.controlPoints);

  if (!marginPts || marginPts.length < 3) return null;

  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
  const axis = (DESIGN_STATE.customInsertionAxis || entry?.insertionAxis || MARGIN_STATE.insertionAxis || new THREE.Vector3(0, 1, 0)).clone().normalize();

  const marginCenter = new THREE.Vector3();
  marginPts.forEach(p => marginCenter.add(p));
  marginCenter.divideScalar(marginPts.length);

  // Temporary orthonormal frame orthogonal to insertion axis
  const ref = Math.abs(axis.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, axis).normalize();
  const t2 = new THREE.Vector3().crossVectors(axis, t1).normalize();

  // Compute margin 2D polygon and grow it outward by +0.80 mm (DentCraft MARGIN_GROW_MM)
  let rMarginMax = 0;
  const poly2D = [];
  const grownPoly2D = [];
  const growWorld = 0.80 * mm;

  for (let i = 0; i < marginPts.length; i++) {
    const rel = marginPts[i].clone().sub(marginCenter);
    const u = rel.dot(t1);
    const v = rel.dot(t2);
    const r = Math.hypot(u, v) || 1e-4;
    if (r > rMarginMax) rMarginMax = r;
    poly2D.push([u, v]);
    const scale = (r + growWorld) / r;
    grownPoly2D.push([u * scale, v * scale]);
  }

  // Pass 1: Collect candidate neighbouring crown vertices from Prep scan
  prepMesh.updateMatrixWorld(true);
  const posAttr = prepMesh.geometry.attributes.position;
  const worldMat = prepMesh.matrixWorld;
  const scanBox = new THREE.Box3().setFromObject(prepMesh);
  const scanCenter = scanBox.getCenter(new THREE.Vector3());

  const step = posAttr.count > 65000 ? Math.ceil(posAttr.count / 65000) : 1;
  const searchRadius = rMarginMax + 8.5 * mm;
  const searchRadiusSq = searchRadius * searchRadius;
  const belowCutoff = -0.80 * mm; // DentCraft BELOW_MARGIN_MM

  const candidates = [];
  const ringUV = [];
  const p = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i += step) {
    p.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
    const rx = p.x - marginCenter.x;
    const ry = p.y - marginCenter.y;
    const rz = p.z - marginCenter.z;
    const dSq = rx * rx + ry * ry + rz * rz;
    if (dSq > searchRadiusSq) continue;

    const h = rx * axis.x + ry * axis.y + rz * axis.z;
    if (h < belowCutoff || h > 13.5 * mm) continue;

    const u = rx * t1.x + ry * t1.y + rz * t1.z;
    const v = rx * t2.x + ry * t2.y + rz * t2.z;
    if (pointInPolygon2D(u, v, grownPoly2D)) continue;

    candidates.push({ pt: p.clone(), u, v, h });
    if (h > 0.6 * mm) {
      ringUV.push([u, v]);
    }
  }

  // Determine Mesio-Distal tangent via PCA on elevated neighbour crown points
  const pcaSource = ringUV.length >= 16 ? ringUV : poly2D;
  const [eU, eV] = principal2DAxis(pcaSource);
  const mdDir = t1.clone().multiplyScalar(eU).addScaledVector(t2, eV).normalize();
  const blDir = new THREE.Vector3().crossVectors(axis, mdDir).normalize();

  // Orient blDir outward (Buccal / Facial) relative to the jaw arch center
  const archOut = marginCenter.clone().sub(scanCenter);
  archOut.addScaledVector(axis, -archOut.dot(axis));
  if (archOut.lengthSq() > 1e-4 && blDir.dot(archOut) < 0) {
    blDir.negate();
    mdDir.negate();
  }

  // Measure margin's own MD and BL spans in this aligned frame
  let mMinMD = Infinity, mMaxMD = -Infinity, mMinBL = Infinity, mMaxBL = -Infinity;
  for (let i = 0; i < marginPts.length; i++) {
    const rel = marginPts[i].clone().sub(marginCenter);
    const lon = rel.dot(mdDir);
    const lat = rel.dot(blDir);
    if (lon < mMinMD) mMinMD = lon;
    if (lon > mMaxMD) mMaxMD = lon;
    if (lat < mMinBL) mMinBL = lat;
    if (lat > mMaxBL) mMaxBL = lat;
  }
  const marginMD = Math.max(3.5 * mm, mMaxMD - mMinMD);
  const marginBL = Math.max(3.5 * mm, mMaxBL - mMinBL);

  // Pass 2: Band-filter candidates into Side A (+) and Side B (-) neighbour teeth
  const halfBL = marginBL * 0.5 + 1.6 * mm;
  const maxLon = marginMD * 0.5 + 5.2 * mm;
  const minLonWall = marginMD * 0.38;

  const sidePosPts = [];
  const sideNegPts = [];
  const posLonVals = [];
  const negLonVals = [];
  const occHVals = [];
  const latVals = [];

  for (let i = 0; i < candidates.length; i++) {
    const c = candidates[i];
    const rel = c.pt.clone().sub(marginCenter);
    const lon = rel.dot(mdDir);
    const lat = rel.dot(blDir);

    if (Math.abs(lat) > halfBL) continue;
    if (Math.abs(lon) > maxLon || Math.abs(lon) < minLonWall) continue;

    if (lon > 0) {
      sidePosPts.push(c.pt);
      if (c.h > 0.8 * mm) posLonVals.push(lon);
    } else {
      sideNegPts.push(c.pt);
      if (c.h > 0.8 * mm) negLonVals.push(lon);
    }

    if (c.h > 0.8 * mm) {
      occHVals.push(c.h);
      latVals.push(lat);
    }
  }

  posLonVals.sort((a, b) => a - b);
  negLonVals.sort((a, b) => a - b);
  occHVals.sort((a, b) => a - b);
  latVals.sort((a, b) => a - b);

  const hasPos = posLonVals.length >= 12;
  const hasNeg = negLonVals.length >= 12;
  const neighbourCount = (hasPos ? 1 : 0) + (hasNeg ? 1 : 0);

  // Interproximal contact walls (5th percentile on + side, 95th percentile on - side)
  let posWall = hasPos ? percentileSorted(posLonVals, 0.05) : marginMD * 0.56;
  let negWall = hasNeg ? percentileSorted(negLonVals, 0.95) : -marginMD * 0.56;

  // Mirror single-sided gap cleanly if terminal tooth (only 1 neighbour present)
  if (hasPos && !hasNeg) negWall = -Math.max(marginMD * 0.52, posWall);
  if (hasNeg && !hasPos) posWall = Math.max(marginMD * 0.52, -negWall);

  let gapWidthWorld = posWall - negWall;
  // Clinical sanity bounds relative to prep margin span
  gapWidthWorld = Math.max(marginMD * 1.04, Math.min(marginMD * 1.62, gapWidthWorld));

  const centerOffsetMD = (hasPos && hasNeg)
    ? Math.max(-1.6 * mm, Math.min(1.6 * mm, (posWall + negWall) * 0.5))
    : 0;

  let blWidthWorld = marginBL * 1.10;
  if (latVals.length >= 24) {
    const nbrBL = percentileSorted(latVals, 0.92) - percentileSorted(latVals, 0.08);
    if (nbrBL > marginBL * 0.85 && nbrBL < marginBL * 1.65) {
      blWidthWorld = marginBL * 0.45 + nbrBL * 0.55;
    }
  }

  let occlusalTopWorld = Math.max(marginMD * 0.82, 5.8 * mm);
  if (occHVals.length >= 20) {
    const nbrTop = percentileSorted(occHVals, 0.93);
    if (nbrTop > 2.8 * mm && nbrTop < 12.5 * mm) {
      occlusalTopWorld = nbrTop;
    }
  }

  const result = {
    fdi,
    mm,
    marginCenter,
    axis,
    mdDir,
    blDir,
    neighbourCount,
    hasPos,
    hasNeg,
    gapWidthMm: gapWidthWorld / mm,
    blWidthMm: blWidthWorld / mm,
    occlusalTopMm: occlusalTopWorld / mm,
    centerOffsetMD,
    mesialPoints: sidePosPts,
    distalPoints: sideNegPts,
    allNeighbourPoints: sidePosPts.concat(sideNegPts)
  };

  detectedCache.set(fdi, result);
  updateNeighbourBadgeUI(result);
  return result;
}

export function updateNeighbourBadgeUI(res) {
  const el = document.getElementById('neighbours-status-badge');
  if (!el) return;
  if (!res) {
    el.textContent = 'Not detected';
    return;
  }
  if (res.neighbourCount === 2) {
    el.textContent = `2 Found • Gap ${res.gapWidthMm.toFixed(1)}mm • H ${res.occlusalTopMm.toFixed(1)}mm`;
  } else if (res.neighbourCount === 1) {
    el.textContent = `1 Found • Span ${res.gapWidthMm.toFixed(1)}mm`;
  } else {
    el.textContent = `Solo Die • Span ${res.gapWidthMm.toFixed(1)}mm`;
  }
}

/**
 * Briefly highlights the detected Mesial (cyan) and Distal (violet) neighbour
 * surfaces so the technician can visually verify the auto-fit reference.
 */
export function flashNeighbourPreview(result, durationMs = 2400) {
  if (!result || result.allNeighbourPoints.length < 10) return;

  const group = new THREE.Group();
  group.name = 'NeighbourPreviewFlash';

  const makePts = (arr, hex) => {
    if (!arr || arr.length === 0) return null;
    const stride = Math.max(1, Math.floor(arr.length / 600));
    const coords = [];
    for (let i = 0; i < arr.length; i += stride) {
      coords.push(arr[i].x, arr[i].y, arr[i].z);
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(coords, 3));
    return new THREE.Points(g, new THREE.PointsMaterial({ color: hex, size: 0.24 * result.mm, sizeAttenuation: true }));
  };

  const p1 = makePts(result.mesialPoints, 0x38bdf8);
  const p2 = makePts(result.distalPoints, 0xa855f7);
  if (p1) group.add(p1);
  if (p2) group.add(p2);

  axisAnalysisRoot.add(group);
  requestRender();

  setTimeout(() => {
    axisAnalysisRoot.remove(group);
    group.traverse(c => {
      c.geometry?.dispose();
      c.material?.dispose();
    });
    requestRender();
  }, durationMs);
}
