/* ==========================================================================
   DentCraft-Grade Jaw Arch Orientation (`orient.rs`) & Neighbour Extractor
   (`contacts_step.rs`) — v66
   1. Horseshoe Symmetry `estimateJawArchFrame`: finds true Anterior (+forward)
      vs open Posterior gap, then applies FDI Quadrant rules (`template_x_hint`)
      so Facial/Lingual & Mesial/Distal directions never flip randomly.
   2. Exact Segment-Distance `inside_grown` (+0.8mm) neighbour band extraction
      for Proximal Contact adaptation & optional "Fit to Gap" sizing.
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

/**
 * Exact DentCraft `inside_grown`: true if point (px, py) lies inside `poly2D`
 * OR within `growDist` of any edge segment of `poly2D`.
 */
function insideGrownPolygon2D(px, py, poly2D, growDist) {
  if (pointInPolygon2D(px, py, poly2D)) return true;
  const gSq = growDist * growDist;
  const N = poly2D.length;
  for (let i = 0; i < N; i++) {
    const j = (i + 1) % N;
    const ax = poly2D[i][0], ay = poly2D[i][1];
    const bx = poly2D[j][0], by = poly2D[j][1];
    const abx = bx - ax, aby = by - ay;
    const lenSq = abx * abx + aby * aby;
    let t = 0;
    if (lenSq > 1e-10) {
      t = Math.max(0, Math.min(1, ((px - ax) * abx + (py - ay) * aby) / lenSq));
    }
    const dx = px - (ax + abx * t);
    const dy = py - (ay + aby * t);
    if (dx * dx + dy * dy <= gSq) return true;
  }
  return false;
}

function percentileSorted(arr, p) {
  if (!arr || arr.length === 0) return 0;
  const idx = Math.max(0, Math.min(arr.length - 1, Math.floor((arr.length - 1) * p)));
  return arr[idx];
}

/**
 * DentCraft `orient.rs -> arch_front`:
 * Projects the jaw scan onto the plane orthogonal to `axis`, tests 36 symmetry
 * directions to locate the horseshoe arch axis where the anterior incisor end
 * is closed near midline (`|v|` small) and the posterior molar end is open
 * (`|v|` wide & split left/right).
 */
export function estimateJawArchFrame(prepMesh, axis, fdi, marginCenter) {
  const ref = Math.abs(axis.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, axis).normalize();
  const t2 = new THREE.Vector3().crossVectors(axis, t1).normalize();

  prepMesh.updateMatrixWorld(true);
  const posAttr = prepMesh.geometry.attributes.position;
  const worldMat = prepMesh.matrixWorld;
  const stride = Math.max(1, Math.floor(posAttr.count / 4500));

  const pts2D = [];
  const p = new THREE.Vector3();
  let sumU = 0, sumV = 0;

  for (let i = 0; i < posAttr.count; i += stride) {
    p.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
    const u = p.dot(t1);
    const v = p.dot(t2);
    pts2D.push([u, v]);
    sumU += u;
    sumV += v;
  }

  const N = pts2D.length;
  if (N < 30) {
    return {
      forward: t2.clone(),
      right: t1.clone(),
      facialDir: t2.clone(),
      mdDir: t1.clone(),
      confidence: 0
    };
  }

  const cU = sumU / N;
  const cV = sumV / N;
  for (let i = 0; i < N; i++) {
    pts2D[i][0] -= cU;
    pts2D[i][1] -= cV;
  }

  // Test 36 horseshoe forward directions around 360°
  let bestScore = -Infinity;
  let bestAngle = 0;

  for (let k = 0; k < 36; k++) {
    const ang = (k * Math.PI * 2) / 36;
    const ca = Math.cos(ang), sa = Math.sin(ang);

    let minLon = Infinity, maxLon = -Infinity;
    for (let i = 0; i < N; i++) {
      const lon = pts2D[i][0] * ca + pts2D[i][1] * sa;
      if (lon < minLon) minLon = lon;
      if (lon > maxLon) maxLon = lon;
    }
    const span = maxLon - minLon;
    if (span < 1e-3) continue;

    const frontCut = maxLon - span * 0.24;
    const backCut = minLon + span * 0.28;

    let frontAbsLat = 0, frontCnt = 0;
    let backAbsLat = 0, backCnt = 0;
    let backCenterCnt = 0;
    let symDiff = 0;
    let leftCnt = 0, rightCnt = 0;

    for (let i = 0; i < N; i++) {
      const lon = pts2D[i][0] * ca + pts2D[i][1] * sa;
      const lat = -pts2D[i][0] * sa + pts2D[i][1] * ca;
      const aLat = Math.abs(lat);
      if (lat >= 0) rightCnt++; else leftCnt++;

      if (lon >= frontCut) {
        frontAbsLat += aLat;
        frontCnt++;
      } else if (lon <= backCut) {
        backAbsLat += aLat;
        backCnt++;
        if (aLat < span * 0.14) backCenterCnt++;
      }
      symDiff += lat;
    }

    if (frontCnt < 10 || backCnt < 10) continue;
    const frontMeanLat = frontAbsLat / frontCnt;
    const backMeanLat = backAbsLat / backCnt;
    const balance = 1.0 - Math.abs(leftCnt - rightCnt) / N;
    const backOpenBonus = 1.0 - (backCenterCnt / backCnt);
    const symmetryPenalty = Math.abs(symDiff / N) / (span * 0.5);

    // Closed narrow front (small frontMeanLat) + wide open back (large backMeanLat)
    const score = ((backMeanLat - frontMeanLat) / span) * 2.2 + backOpenBonus * 0.9 + balance * 0.6 - symmetryPenalty * 0.8;
    if (score > bestScore) {
      bestScore = score;
      bestAngle = ang;
    }
  }

  let forward = t1.clone().multiplyScalar(Math.cos(bestAngle)).addScaledVector(t2, Math.sin(bestAngle)).normalize();
  let right = new THREE.Vector3().crossVectors(forward, axis).normalize();

  // For full-arch scans verify forward points outward for anterior teeth (11..13, 21..23, 31..33, 41..43)
  const quad = Math.floor((Number(fdi) || 16) / 10);
  const posDigit = (Number(fdi) || 16) % 10;
  const isRightSide = (quad === 1 || quad === 4);

  // If this is a partial / single-quadrant scan, verify outward facial direction via margin offset from scan center
  const scanCenterWorld = t1.clone().multiplyScalar(cU).addScaledVector(t2, cV);
  const relMargin = marginCenter.clone().sub(scanCenterWorld);
  relMargin.addScaledVector(axis, -relMargin.dot(axis));

  if (bestScore < 0.35 && relMargin.lengthSq() > 4.0) {
    // Small partial scan fallback: point facial outward from arch interior
    const outHint = relMargin.clone().normalize();
    if (posDigit <= 2 && forward.dot(outHint) < 0) {
      forward.negate();
      right.negate();
    }
  }

  // DentCraft `anatomy_step.rs -> template_x_hint` FDI Quadrant Orientation Rules
  // Compute facial (buccal/labial) unit vector and mesio-distal tangent for this tooth
  const cheekOut = isRightSide ? right.clone() : right.clone().negate();
  let facialDir;

  if (posDigit <= 2) {
    // Central & Lateral Incisors: facial faces straight forward (+forward)
    facialDir = forward.clone();
  } else if (posDigit === 3) {
    // Canine: 45° corner of the arch
    facialDir = forward.clone().add(cheekOut).normalize();
  } else {
    // Premolars & Molars: buccal faces outward toward cheek
    facialDir = cheekOut.clone();
  }

  // Right-handed local MD tangent orthogonal to axis & facialDir
  const mdDir = new THREE.Vector3().crossVectors(axis, facialDir).normalize();

  return {
    forward,
    right,
    facialDir,
    mdDir,
    confidence: Math.max(0, Math.min(1, bestScore))
  };
}

export function getDetectedNeighbours(fdi) {
  const key = fdi || MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  return key ? (detectedCache.get(key) || null) : null;
}

export function clearNeighbourCache() {
  detectedCache.clear();
}

/**
 * Extracts Mesial & Distal neighbour teeth using the arch-aligned FDI frame and
 * DentCraft's exact segment-distance `inside_grown` (+0.80mm) filter.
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

  // Step 1: Robust whole-arch FDI orientation (does NOT rely on noisy local neighbour PCA!)
  const archFrame = estimateJawArchFrame(prepMesh, axis, fdi, marginCenter);
  const mdDir = archFrame.mdDir.clone().normalize();
  const blDir = archFrame.facialDir.clone().normalize();

  // Measure margin 2D polygon in the aligned (mdDir, blDir) frame
  const poly2D = [];
  let mMinMD = Infinity, mMaxMD = -Infinity, mMinBL = Infinity, mMaxBL = -Infinity;
  let minMarginH = Infinity;

  for (let i = 0; i < marginPts.length; i++) {
    const rel = marginPts[i].clone().sub(marginCenter);
    const lon = rel.dot(mdDir);
    const lat = rel.dot(blDir);
    const h = rel.dot(axis);
    poly2D.push([lon, lat]);
    if (lon < mMinMD) mMinMD = lon;
    if (lon > mMaxMD) mMaxMD = lon;
    if (lat < mMinBL) mMinBL = lat;
    if (lat > mMaxBL) mMaxBL = lat;
    if (h < minMarginH) minMarginH = h;
  }
  const marginMD = Math.max(3.5 * mm, mMaxMD - mMinMD);
  const marginBL = Math.max(3.5 * mm, mMaxBL - mMinBL);

  // Step 2: Band-extract Mesial & Distal neighbour vertices with exact `inside_grown` (+0.8mm)
  prepMesh.updateMatrixWorld(true);
  const posAttr = prepMesh.geometry.attributes.position;
  const worldMat = prepMesh.matrixWorld;
  const step = posAttr.count > 65000 ? Math.ceil(posAttr.count / 65000) : 1;

  const growWorld = 0.80 * mm; // DentCraft MARGIN_GROW_MM
  const belowCutoff = minMarginH - 0.80 * mm; // DentCraft BELOW_MARGIN_MM
  const halfBL = marginBL * 0.5 + 1.4 * mm;
  const maxLon = marginMD * 0.5 + 4.8 * mm;

  const sidePosPts = [];
  const sideNegPts = [];
  const posLonVals = [];
  const negLonVals = [];
  const occHVals = [];
  const latVals = [];
  const p = new THREE.Vector3();

  for (let i = 0; i < posAttr.count; i += step) {
    p.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
    const rx = p.x - marginCenter.x;
    const ry = p.y - marginCenter.y;
    const rz = p.z - marginCenter.z;

    const lon = rx * mdDir.x + ry * mdDir.y + rz * mdDir.z;
    if (Math.abs(lon) > maxLon) continue;

    const lat = rx * blDir.x + ry * blDir.y + rz * blDir.z;
    if (Math.abs(lat) > halfBL) continue;

    const h = rx * axis.x + ry * axis.y + rz * axis.z;
    if (h < belowCutoff || h > 13.5 * mm) continue;

    // Exact segment-distance exclusion of the prepared die & margin collar
    if (insideGrownPolygon2D(lon, lat, poly2D, growWorld)) continue;

    const ptClone = p.clone();
    if (lon > 0) {
      sidePosPts.push(ptClone);
      if (h > minMarginH + 1.4 * mm) posLonVals.push(lon);
    } else {
      sideNegPts.push(ptClone);
      if (h > minMarginH + 1.4 * mm) negLonVals.push(lon);
    }

    if (h > minMarginH + 1.4 * mm) {
      occHVals.push(h);
      latVals.push(lat);
    }
  }

  posLonVals.sort((a, b) => a - b);
  negLonVals.sort((a, b) => a - b);
  occHVals.sort((a, b) => a - b);
  latVals.sort((a, b) => a - b);

  const hasPos = posLonVals.length >= 15;
  const hasNeg = negLonVals.length >= 15;
  const neighbourCount = (hasPos ? 1 : 0) + (hasNeg ? 1 : 0);

  let posWall = hasPos ? percentileSorted(posLonVals, 0.05) : marginMD * 0.56;
  let negWall = hasNeg ? percentileSorted(negLonVals, 0.95) : -marginMD * 0.56;
  if (hasPos && !hasNeg) negWall = -Math.max(marginMD * 0.52, posWall);
  if (hasNeg && !hasPos) posWall = Math.max(marginMD * 0.52, -negWall);

  let gapWidthWorld = posWall - negWall;
  gapWidthWorld = Math.max(marginMD * 1.02, Math.min(marginMD * 1.55, gapWidthWorld));

  const centerOffsetMD = (hasPos && hasNeg)
    ? Math.max(-1.4 * mm, Math.min(1.4 * mm, (posWall + negWall) * 0.5))
    : 0;

  let blWidthWorld = marginBL * 1.08;
  if (latVals.length >= 24) {
    const nbrBL = percentileSorted(latVals, 0.92) - percentileSorted(latVals, 0.08);
    if (nbrBL > marginBL * 0.85 && nbrBL < marginBL * 1.55) {
      blWidthWorld = marginBL * 0.5 + nbrBL * 0.5;
    }
  }

  let occlusalTopWorld = Math.max(marginMD * 0.88, 6.2 * mm);
  if (occHVals.length >= 20) {
    const nbrTop = percentileSorted(occHVals, 0.94);
    if (nbrTop > 3.2 * mm && nbrTop < 12.8 * mm) {
      occlusalTopWorld = nbrTop;
    }
  }

  const result = {
    fdi,
    mm,
    marginCenter,
    minMarginH,
    axis,
    mdDir,
    blDir,
    archConfidence: archFrame.confidence,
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
    el.textContent = 'Ready';
    return;
  }
  if (res.neighbourCount === 2) {
    el.textContent = `2 Found • Gap ${res.gapWidthMm.toFixed(1)}mm`;
  } else if (res.neighbourCount === 1) {
    el.textContent = `1 Found • Span ${res.gapWidthMm.toFixed(1)}mm`;
  } else {
    el.textContent = 'Solo Die (1:1 Real)';
  }
}

export function flashNeighbourPreview(result, durationMs = 2200) {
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
