/* ==========================================================================
   Full Margin Detection, Geodesic Surface Path, Validation, Fibonacci
   Insertion Axis, BVH Ray-Cast Undercut/Blockout & Closed Prep Die Engine
   (Section 1 — v47)
   --------------------------------------------------------------------------
   Exact Float64 implementation covering:
   1. proposeMarginLoop (Noise Component Filter >= 6, Bidirectional Crest Walk
      with 3-Step Lookahead & EMA Tangent, Curvature-Adaptive Simplification,
      Per-Segment Confidence)
   2. traceGeodesicMarginLoop (Curvature-Weighted Geodesic on Mesh Triangles)
   3. validateMarginLine (Self-Intersection Ericson Exact, Off-Surface BVH,
      Sharp-Curvature Smoothness Threshold)
   4. suggestInsertionAxis (Dijkstra Margin ROI + Coarse-to-Fine Fibonacci
      Hemisphere minimizing BVH Ray-Cast Undercut Area & Depth)
   5. undercutScan & blockoutPreview (True Horizon Depth via sampleDepthAlongAxis)
   6. extractPrepDie (Certified Closed Watertight 2-Manifold Die from Open Scan)
   ========================================================================== */

import * as THREE from 'three';
import {
  GOLDEN_ANGLE_RAD,
  clamp,
  orthonormalBasisFromAxis,
  multiSourceGeodesicDijkstra,
  shortestGeodesicVertexPath,
  findNearestVertexIndex,
  buildTopologyFromIndexedFloat64
} from './math_mesh.js';

/* --------------------------------------------------------------------------
   CLINICAL & ALGORITHMIC CONSTANTS (DQ Dental CAD Margin/Axis Spec)
   -------------------------------------------------------------------------- */
export const MARGIN_SEARCH_RADIUS_MM = 2.6;
export const MARGIN_WALK_RADIUS_MM = 11.5;
export const MARGIN_MIN_RIDGE_STRENGTH = 0.35;       // mm^-1
export const MARGIN_MIN_RIDGE_COMPONENT_SIZE = 6;    // drops isolated noise blobs < 6 verts
export const MARGIN_CLOSURE_TOLERANCE_MM = 1.35;
export const MARGIN_MIN_DIRECTION_SCORE = 0.15;
export const MARGIN_TANGENT_EMA_WEIGHT = 0.35;
export const MARGIN_LOOKAHEAD_STEPS = 3;
export const MARGIN_MAX_WALK_STEPS = 360;
export const MARGIN_ANCHOR_ANGLE_BUDGET_RAD = 0.28;  // ~16 deg turn budget per anchor
export const MARGIN_ANCHOR_MAX_SPACING_MM = 2.2;

export const MARGIN_SELF_INTERSECTION_TOLERANCE_MM = 0.08;
export const MARGIN_OFF_SURFACE_TOLERANCE_MM = 0.06;
export const MARGIN_SMOOTHNESS_CURVATURE_THRESHOLD_MM_INV = 2.5;
export const MARGIN_VALIDATE_MIN_ANCHOR_COUNT = 3;

export const AXIS_DEFAULT_ROI_RADIUS_MM = 6.5;
export const AXIS_COARSE_SAMPLE_COUNT = 64;
export const AXIS_REFINE_SAMPLE_COUNT = 36;

/* --------------------------------------------------------------------------
   1. NOISE COMPONENT FILTERING & BIDIRECTIONAL CREST WALK (proposeMarginLoop)
   -------------------------------------------------------------------------- */

/**
 * Filters isolated tiny curvature-noise clusters (< MARGIN_MIN_RIDGE_COMPONENT_SIZE)
 * inside the geodesic-bounded vertex region around `seedVertex`.
 */
function buildFilteredRidgeMask(mesh, curvatures, seedVertex, maxWalkWorld) {
  const { nV, adjOffset, adjVerts, isBoundary } = mesh;
  const { ridgeStrength } = curvatures;

  const { dist } = multiSourceGeodesicDijkstra(mesh, [seedVertex], maxWalkWorld);
  const inRegion = new Uint8Array(nV);
  const regionRidges = [];
  for (let i = 0; i < nV; i++) {
    if (dist[i] <= maxWalkWorld && !isBoundary[i]) {
      inRegion[i] = 1;
      regionRidges.push(ridgeStrength[i]);
    }
  }

  regionRidges.sort((a, b) => a - b);
  const q70 = regionRidges.length > 20 ? regionRidges[Math.floor(regionRidges.length * 0.70)] : MARGIN_MIN_RIDGE_STRENGTH;
  const threshold = Math.max(MARGIN_MIN_RIDGE_STRENGTH, q70);

  const rawCand = new Uint8Array(nV);
  for (let i = 0; i < nV; i++) {
    if (inRegion[i] && ridgeStrength[i] >= threshold) rawCand[i] = 1;
  }

  // BFS Connected Components -> retain only components with size >= MARGIN_MIN_RIDGE_COMPONENT_SIZE
  const visited = new Uint8Array(nV);
  const validMask = new Uint8Array(nV);
  const queue = [];

  for (let i = 0; i < nV; i++) {
    if (!rawCand[i] || visited[i]) continue;
    const comp = [];
    queue.length = 0;
    queue.push(i);
    visited[i] = 1;
    let h = 0;
    while (h < queue.length) {
      const u = queue[h++];
      comp.push(u);
      for (let e = adjOffset[u]; e < adjOffset[u + 1]; e++) {
        const nb = adjVerts[e];
        if (rawCand[nb] && !visited[nb]) {
          visited[nb] = 1;
          queue.push(nb);
        }
      }
    }
    if (comp.length >= MARGIN_MIN_RIDGE_COMPONENT_SIZE) {
      for (let k = 0; k < comp.length; k++) validMask[comp[k]] = 1;
    }
  }

  return { inRegion, validMask, threshold, geodesicDist: dist };
}

/**
 * Finds the best ridge start vertex within MARGIN_SEARCH_RADIUS_MM of the user seed.
 */
function findRidgeStart(mesh, curvatures, seedPoint, validMask, inRegion) {
  const { nV, positions, isBoundary, mmScale } = mesh;
  const { ridgeStrength } = curvatures;
  const searchR = MARGIN_SEARCH_RADIUS_MM * (mmScale || 1.0);
  const searchR2 = searchR * searchR;

  let bestV = -1;
  let bestScore = -Infinity;
  let fallbackNearest = -1;
  let fallbackD2 = Infinity;

  for (let i = 0; i < nV; i++) {
    if (!inRegion[i] || isBoundary[i]) continue;
    const i3 = i * 3;
    const d2 = (positions[i3] - seedPoint.x) ** 2 + (positions[i3 + 1] - seedPoint.y) ** 2 + (positions[i3 + 2] - seedPoint.z) ** 2;
    if (d2 < fallbackD2) { fallbackD2 = d2; fallbackNearest = i; }
    if (d2 <= searchR2 && validMask[i]) {
      const dMm = Math.sqrt(d2) / (mmScale || 1.0);
      const sc = Math.min(4.0, ridgeStrength[i]) * 1.35 - dMm * 1.15;
      if (sc > bestScore) { bestScore = sc; bestV = i; }
    }
  }

  return bestV !== -1 ? bestV : fallbackNearest;
}

/**
 * Single-direction lookahead ridge walker (`MARGIN_LOOKAHEAD_STEPS = 3`, EMA tangent).
 */
function walkRidgeBranch(mesh, curvatures, startV, initTangent, upAxis, validMask, inRegion, blockedSet, targetMeetSet) {
  const { positions, adjOffset, adjVerts, isBoundary, mmScale } = mesh;
  const { ridgeStrength } = curvatures;
  const mm = mmScale || 1.0;
  const closureTol = MARGIN_CLOSURE_TOLERANCE_MM * mm;
  const startElev = positions[startV * 3] * upAxis.x + positions[startV * 3 + 1] * upAxis.y + positions[startV * 3 + 2] * upAxis.z;

  const path = [startV];
  const localVisited = new Set([startV]);
  let curr = startV;
  const emaTan = initTangent.clone().normalize();
  let closedTarget = -1;

  function evaluateLookahead(node, depth, curTan, seen) {
    if (depth === 0) return { score: 0, firstStep: -1 };
    const n3 = node * 3;
    const nx = positions[n3], ny = positions[n3 + 1], nz = positions[n3 + 2];
    let bestScore = -Infinity;
    let bestFirst = -1;

    for (let e = adjOffset[node]; e < adjOffset[node + 1]; e++) {
      const nb = adjVerts[e];
      if (!inRegion[nb] || isBoundary[nb] || seen.has(nb) || blockedSet.has(nb)) continue;
      const b3 = nb * 3;
      const dx = positions[b3] - nx, dy = positions[b3 + 1] - ny, dz = positions[b3 + 2] - nz;
      const len = Math.hypot(dx, dy, dz);
      if (len < 1e-9) continue;
      const dirX = dx / len, dirY = dy / len, dirZ = dz / len;
      const dirDot = dirX * curTan.x + dirY * curTan.y + dirZ * curTan.z;
      if (dirDot < MARGIN_MIN_DIRECTION_SCORE) continue;

      const elev = positions[b3] * upAxis.x + positions[b3 + 1] * upAxis.y + positions[b3 + 2] * upAxis.z;
      const elevPen = Math.abs(elev - startElev) / mm * 0.42;
      const rTerm = Math.min(4.0, ridgeStrength[nb]) * (validMask[nb] ? 1.55 : 0.65);
      const stepScore = rTerm + dirDot * 2.1 - elevPen;

      seen.add(nb);
      const nextTan = new THREE.Vector3(
        curTan.x * (1 - MARGIN_TANGENT_EMA_WEIGHT) + dirX * MARGIN_TANGENT_EMA_WEIGHT,
        curTan.y * (1 - MARGIN_TANGENT_EMA_WEIGHT) + dirY * MARGIN_TANGENT_EMA_WEIGHT,
        curTan.z * (1 - MARGIN_TANGENT_EMA_WEIGHT) + dirZ * MARGIN_TANGENT_EMA_WEIGHT
      ).normalize();
      const fut = evaluateLookahead(nb, depth - 1, nextTan, seen);
      seen.delete(nb);

      const total = stepScore + 0.72 * (fut.score > -1e8 ? fut.score : 0);
      if (total > bestScore) {
        bestScore = total;
        bestFirst = nb;
      }
    }
    return { score: bestScore, firstStep: bestFirst };
  }

  for (let step = 0; step < MARGIN_MAX_WALK_STEPS; step++) {
    const res = evaluateLookahead(curr, MARGIN_LOOKAHEAD_STEPS, emaTan, localVisited);
    if (res.firstStep === -1) break;

    const nextV = res.firstStep;
    const c3 = curr * 3, n3 = nextV * 3;
    const stepVec = new THREE.Vector3(
      positions[n3] - positions[c3],
      positions[n3 + 1] - positions[c3 + 1],
      positions[n3 + 2] - positions[c3 + 2]
    ).normalize();

    emaTan.multiplyScalar(1 - MARGIN_TANGENT_EMA_WEIGHT)
      .addScaledVector(stepVec, MARGIN_TANGENT_EMA_WEIGHT)
      .normalize();

    path.push(nextV);
    localVisited.add(nextV);
    curr = nextV;

    // Check closure back to start (self-loop) or meeting opposite branch
    if (path.length >= 16) {
      const distStart = Math.hypot(
        positions[n3] - positions[startV * 3],
        positions[n3 + 1] - positions[startV * 3 + 1],
        positions[n3 + 2] - positions[startV * 3 + 2]
      );
      if (distStart <= closureTol) {
        closedTarget = startV;
        break;
      }
      if (targetMeetSet && targetMeetSet.size > 0) {
        for (const tv of targetMeetSet) {
          const dT = Math.hypot(
            positions[n3] - positions[tv * 3],
            positions[n3 + 1] - positions[tv * 3 + 1],
            positions[n3 + 2] - positions[tv * 3 + 2]
          );
          if (dT <= closureTol) {
            closedTarget = tv;
            break;
          }
        }
        if (closedTarget !== -1) break;
      }
    }
  }

  return { path, closedTarget };
}

/**
 * Circular Viterbi fallback on the exact Meyer-Desbrun k2 ridge field
 * when a tooth preparation has a broken/unprepared gingival collar.
 */
function fallbackCircularRidgeDP(mesh, curvatures, seedPoint, upAxis, nominalRadiusMm, validMask) {
  const { nV, positions, isBoundary, mmScale } = mesh;
  const { ridgeStrength } = curvatures;
  const mm = mmScale || 1.0;
  const nomR = nominalRadiusMm * mm;
  const { n: up, t1, t2 } = orthonormalBasisFromAxis(upAxis);

  // Climb to crown summit
  let sx = seedPoint.x, sy = seedPoint.y, sz = seedPoint.z;
  const climbR2 = (nomR * 1.15) ** 2;
  for (let it = 0; it < 4; it++) {
    const ch = sx * up.x + sy * up.y + sz * up.z;
    let ax = 0, ay = 0, az = 0, sw = 0;
    for (let i = 0; i < nV; i++) {
      const i3 = i * 3;
      const dx = positions[i3] - sx, dy = positions[i3 + 1] - sy, dz = positions[i3 + 2] - sz;
      if (dx * dx + dy * dy + dz * dz > climbR2) continue;
      const dh = (positions[i3] * up.x + positions[i3 + 1] * up.y + positions[i3 + 2] * up.z) - ch;
      if (dh > -0.15 * mm) {
        const w = (dh + 0.25 * mm) ** 2;
        ax += positions[i3] * w; ay += positions[i3 + 1] * w; az += positions[i3 + 2] * w; sw += w;
      }
    }
    if (sw > 1e-12) { sx = ax / sw; sy = ay / sw; sz = az / sw; }
  }

  const M = 48;
  const sectorStep = (2.0 * Math.PI) / M;
  const sectors = Array.from({ length: M }, () => []);
  const seedRel = new THREE.Vector3(seedPoint.x - sx, seedPoint.y - sy, seedPoint.z - sz);
  const baseH = Math.min(-0.65 * mm, seedRel.dot(up));

  for (let i = 0; i < nV; i++) {
    if (isBoundary[i]) continue;
    const i3 = i * 3;
    const rx = positions[i3] - sx, ry = positions[i3 + 1] - sy, rz = positions[i3 + 2] - sz;
    const x2 = rx * t1.x + ry * t1.y + rz * t1.z;
    const y2 = rx * t2.x + ry * t2.y + rz * t2.z;
    const r = Math.hypot(x2, y2);
    const h = rx * up.x + ry * up.y + rz * up.z;
    if (r < nomR * 0.50 || r > nomR * 1.65) continue;
    if (h > -0.35 * mm || h < baseH - 2.6 * mm) continue;

    let ang = Math.atan2(y2, x2);
    if (ang < 0) ang += 2.0 * Math.PI;
    const sIdx = Math.min(M - 1, Math.floor(ang / sectorStep));
    const uScore = Math.min(4.0, ridgeStrength[i]) * (validMask[i] ? 1.85 : 0.75) - Math.abs(h - baseH) / mm * 0.7 - Math.abs(r - nomR) / mm * 0.5;
    sectors[sIdx].push({ v: i, uScore, h });
  }

  for (let s = 0; s < M; s++) {
    sectors[s].sort((a, b) => b.uScore - a.uScore);
    if (sectors[s].length > 10) sectors[s].length = 10;
    if (sectors[s].length === 0) {
      const fb = s > 0 && sectors[s - 1].length > 0 ? sectors[s - 1][0] : { v: 0, uScore: 0, h: baseH };
      sectors[s].push(fb);
    }
  }

  const dpC = sectors.map(arr => new Float64Array(arr.length).fill(Infinity));
  const dpP = sectors.map(arr => new Int32Array(arr.length).fill(0));
  for (let j = 0; j < sectors[0].length; j++) dpC[0][j] = -sectors[0][j].uScore;

  for (let s = 1; s < M; s++) {
    for (let j = 0; j < sectors[s].length; j++) {
      const vj = sectors[s][j].v, j3 = vj * 3;
      let bestC = Infinity, bestP = 0;
      for (let p = 0; p < sectors[s - 1].length; p++) {
        const vp = sectors[s - 1][p].v, p3 = vp * 3;
        const dMm = Math.hypot(positions[j3] - positions[p3], positions[j3 + 1] - positions[p3 + 1], positions[j3 + 2] - positions[p3 + 2]) / mm;
        const dhMm = Math.abs(sectors[s][j].h - sectors[s - 1][p].h) / mm;
        const c = dpC[s - 1][p] + dMm * 1.45 + dhMm * 2.0 - sectors[s][j].uScore * 0.85;
        if (c < bestC) { bestC = c; bestP = p; }
      }
      dpC[s][j] = bestC;
      dpP[s][j] = bestP;
    }
  }

  let bestEnd = 0, bestEndC = Infinity;
  for (let j = 0; j < sectors[M - 1].length; j++) {
    if (dpC[M - 1][j] < bestEndC) { bestEndC = dpC[M - 1][j]; bestEnd = j; }
  }
  const loopVerts = new Array(M);
  let cur = bestEnd;
  for (let s = M - 1; s >= 0; s--) {
    loopVerts[s] = sectors[s][cur].v;
    cur = dpP[s][cur];
  }
  return loopVerts;
}

/**
 * Curvature-adaptive anchor simplification (DQ Dental CAD `simplifyRidgeLoopIndices`):
 * Places anchors whenever accumulated turning angle exceeds `angleBudgetRad` OR
 * arc length exceeds `maxSpacingMm`, then optionally resamples to `desiredPoints`.
 */
export function simplifyRidgeLoopIndices(mesh, loopVerts, desiredPoints = 0) {
  const { positions, mmScale } = mesh;
  const mm = mmScale || 1.0;
  const M = loopVerts.length;
  if (M <= 4) return loopVerts.slice();

  const pts = loopVerts.map(v => new THREE.Vector3(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]));

  // Compute cumulative curvature+arc budget around loop
  const cumBudget = new Float64Array(M + 1);
  for (let i = 0; i < M; i++) {
    const pPrev = pts[(i - 1 + M) % M];
    const pCurr = pts[i];
    const pNext = pts[(i + 1) % M];
    const e1 = pCurr.clone().sub(pPrev);
    const e2 = pNext.clone().sub(pCurr);
    const segMm = e2.length() / mm;
    let turnRad = 0;
    if (e1.lengthSq() > 1e-12 && e2.lengthSq() > 1e-12) {
      turnRad = Math.acos(clamp(e1.normalize().dot(e2.normalize()), -1.0, 1.0));
    }
    cumBudget[i + 1] = cumBudget[i] + (turnRad / MARGIN_ANCHOR_ANGLE_BUDGET_RAD) + (segMm / MARGIN_ANCHOR_MAX_SPACING_MM);
  }

  const totalBudget = cumBudget[M];
  const targetN = desiredPoints > 0
    ? clamp(desiredPoints, 4, 24)
    : clamp(Math.round(totalBudget), 6, 18);

  const anchors = [];
  for (let k = 0; k < targetN; k++) {
    const targetB = (k / targetN) * totalBudget;
    let idx = 0;
    while (idx < M - 1 && cumBudget[idx + 1] < targetB) idx++;
    if (anchors.length === 0 || anchors[anchors.length - 1] !== loopVerts[idx]) {
      anchors.push(loopVerts[idx]);
    }
  }
  return anchors;
}

/**
 * Full `proposeMarginLoop` algorithm:
 * 1. Geodesic bounded region + connected-component ridge noise filter (>= 6 verts)
 * 2. Bidirectional lookahead crest walk along Weingarten ridge tangent
 * 3. Geodesic bridge closure + fallback to circular k2 Viterbi if scan crest is broken
 * 4. Curvature-adaptive anchor simplification + per-segment confidence [0..1]
 */
export function proposeMarginLoop(mesh, curvatures, seedPoint, upAxisHint, nominalRadiusMm, desiredPoints = 8) {
  const { positions, normals, mmScale } = mesh;
  const { ridgeStrength, ridgeTangent } = curvatures;
  const mm = mmScale || 1.0;

  const seedV = findNearestVertexIndex(mesh, seedPoint);
  const { inRegion, validMask, threshold } = buildFilteredRidgeMask(mesh, curvatures, seedV, MARGIN_WALK_RADIUS_MM * mm);
  const startV = findRidgeStart(mesh, curvatures, seedPoint, validMask, inRegion);

  const s3 = startV * 3;
  const initTan = new THREE.Vector3(ridgeTangent[s3], ridgeTangent[s3 + 1], ridgeTangent[s3 + 2]);
  if (initTan.lengthSq() < 1e-8) {
    initTan.copy(orthonormalBasisFromAxis(upAxisHint).t1);
  } else {
    initTan.normalize();
  }

  // Forward crest walk
  const fwd = walkRidgeBranch(mesh, curvatures, startV, initTan, upAxisHint, validMask, inRegion, new Set(), null);

  let denseLoopVerts = null;
  let method = 'bidirectional_crest_walk';

  if (fwd.closedTarget === startV && fwd.path.length >= 18) {
    // Self-closed single loop: bridge final gap geodesically
    const bridge = shortestGeodesicVertexPath(mesh, fwd.path[fwd.path.length - 1], startV, ridgeStrength, 0.75);
    denseLoopVerts = fwd.path.concat(bridge.slice(1, -1));
  } else {
    // Backward crest walk in opposite Weingarten tangent direction
    const fwdTailSet = new Set(fwd.path.slice(Math.max(4, Math.floor(fwd.path.length * 0.45))));
    const fwdEarlyBlocked = new Set(fwd.path.slice(1, Math.min(fwd.path.length, 6)));
    const bwd = walkRidgeBranch(mesh, curvatures, startV, initTan.clone().negate(), upAxisHint, validMask, inRegion, fwdEarlyBlocked, fwdTailSet);

    if (bwd.closedTarget !== -1 && (fwd.path.length + bwd.path.length) >= 18) {
      const meetIdxInFwd = fwd.path.indexOf(bwd.closedTarget);
      const fwdTrim = meetIdxInFwd > 0 ? fwd.path.slice(0, meetIdxInFwd + 1) : fwd.path;
      const bridge = shortestGeodesicVertexPath(mesh, bwd.path[bwd.path.length - 1], fwdTrim[fwdTrim.length - 1], ridgeStrength, 0.75);
      const bwdRev = bwd.path.slice(1).reverse();
      denseLoopVerts = bwdRev.concat(fwdTrim, bridge.slice(1, -1));
    }
  }

  // Validate loop encloses a realistic tooth perimeter (>= 10 mm); otherwise fallback to k2 circular DP
  if (denseLoopVerts && denseLoopVerts.length >= 12) {
    let perimMm = 0;
    for (let i = 0; i < denseLoopVerts.length; i++) {
      const a3 = denseLoopVerts[i] * 3, b3 = denseLoopVerts[(i + 1) % denseLoopVerts.length] * 3;
      perimMm += Math.hypot(positions[a3] - positions[b3], positions[a3 + 1] - positions[b3 + 1], positions[a3 + 2] - positions[b3 + 2]) / mm;
    }
    if (perimMm < 10.0) denseLoopVerts = null;
  } else {
    denseLoopVerts = null;
  }

  if (!denseLoopVerts) {
    method = 'k2_circular_dp';
    denseLoopVerts = fallbackCircularRidgeDP(mesh, curvatures, seedPoint, upAxisHint, nominalRadiusMm, validMask);
  }

  // Simplify to curvature-adaptive control anchors
  const anchorVerts = simplifyRidgeLoopIndices(mesh, denseLoopVerts, desiredPoints);
  const controlPoints = [];
  const controlNormals = [];
  for (let i = 0; i < anchorVerts.length; i++) {
    const v3 = anchorVerts[i] * 3;
    controlPoints.push(new THREE.Vector3(positions[v3], positions[v3 + 1], positions[v3 + 2]));
    controlNormals.push(new THREE.Vector3(normals[v3], normals[v3 + 1], normals[v3 + 2]));
  }

  // Compute per-segment confidence [0..1] from actual Meyer-Desbrun ridge strength along the geodesic span
  const segmentConfidences = [];
  let meanConfidence = 0;
  for (let i = 0; i < anchorVerts.length; i++) {
    const vA = anchorVerts[i];
    const vB = anchorVerts[(i + 1) % anchorVerts.length];
    const segPath = shortestGeodesicVertexPath(mesh, vA, vB, ridgeStrength, 0.75, 1200);
    let rSum = 0;
    for (let k = 0; k < segPath.length; k++) rSum += ridgeStrength[segPath[k]];
    const avgR = rSum / Math.max(1, segPath.length);
    const conf = clamp(avgR / Math.max(0.6, threshold * 1.45), 0.12, 1.0);
    segmentConfidences.push(conf);
    meanConfidence += conf;
  }
  meanConfidence /= Math.max(1, segmentConfidences.length);

  return {
    controlPoints,
    controlNormals,
    anchorVerts,
    denseLoopVerts,
    segmentConfidences,
    meanConfidence,
    method
  };
}

/**
 * Local magnetic snap onto the highest-k2 ridge vertex within `snapRadiusMm`,
 * falling back to exact BVH closest point on mesh surface.
 */
export function snapPointToSurfaceOrRidge(mesh, bvh, curvatures, candidatePt, useRidgeMagnet = true, snapRadiusMm = 0.42) {
  const mm = mesh.mmScale || 1.0;
  if (useRidgeMagnet && curvatures) {
    const { nV, positions, normals, isBoundary } = mesh;
    const { ridgeStrength } = curvatures;
    const maxR = snapRadiusMm * mm;
    const maxR2 = maxR * maxR;
    let bestV = -1, bestScore = -Infinity;

    for (let i = 0; i < nV; i++) {
      if (isBoundary[i]) continue;
      const i3 = i * 3;
      const d2 = (positions[i3] - candidatePt.x) ** 2 + (positions[i3 + 1] - candidatePt.y) ** 2 + (positions[i3 + 2] - candidatePt.z) ** 2;
      if (d2 <= maxR2) {
        const dNorm = Math.sqrt(d2) / Math.max(1e-9, maxR);
        const sc = Math.min(3.8, ridgeStrength[i]) * 1.25 - dNorm * 1.15;
        if (sc > bestScore) { bestScore = sc; bestV = i; }
      }
    }
    if (bestV !== -1 && ridgeStrength[bestV] >= MARGIN_MIN_RIDGE_STRENGTH * 1.2) {
      const b3 = bestV * 3;
      return {
        point: new THREE.Vector3(positions[b3], positions[b3 + 1], positions[b3 + 2]),
        normal: new THREE.Vector3(normals[b3], normals[b3 + 1], normals[b3 + 2]),
        snappedToRidge: true
      };
    }
  }

  if (bvh) {
    const cp = bvh.closestPointOnMesh(candidatePt.x, candidatePt.y, candidatePt.z);
    if (cp) {
      return { point: cp.point, normal: cp.normal, snappedToRidge: false };
    }
  }

  const nv = findNearestVertexIndex(mesh, candidatePt);
  const v3 = nv * 3;
  return {
    point: new THREE.Vector3(mesh.positions[v3], mesh.positions[v3 + 1], mesh.positions[v3 + 2]),
    normal: new THREE.Vector3(mesh.normals[v3], mesh.normals[v3 + 1], mesh.normals[v3 + 2]),
    snappedToRidge: false
  };
}

/* --------------------------------------------------------------------------
   2. ON-SURFACE CURVATURE-WEIGHTED GEODESIC POLYLINE BUILDER
   -------------------------------------------------------------------------- */

/**
 * Traces the true on-surface geodesic margin curve connecting the user's control
 * points directly across mesh triangles (never cuts chords inside the die!).
 */
export function traceGeodesicMarginPolyline(mesh, curvatures, controlPoints, isClosed) {
  if (!mesh || controlPoints.length < 2) {
    return { points: controlPoints.map(p => p.clone()), normals: [], vertexIndices: [], segmentConfidences: [] };
  }

  const { positions, normals } = mesh;
  const ridgeStrength = curvatures?.ridgeStrength || null;
  const anchorVerts = controlPoints.map(p => findNearestVertexIndex(mesh, p));
  const segCount = isClosed ? anchorVerts.length : anchorVerts.length - 1;

  const outVerts = [];
  const segConfs = [];

  for (let s = 0; s < segCount; s++) {
    const vA = anchorVerts[s];
    const vB = anchorVerts[(s + 1) % anchorVerts.length];
    const path = shortestGeodesicVertexPath(mesh, vA, vB, ridgeStrength, 0.70, 1800);

    let rSum = 0;
    for (let k = 0; k < path.length; k++) {
      if (ridgeStrength) rSum += ridgeStrength[path[k]];
      if (s === 0 || k > 0) {
        if (isClosed && s === segCount - 1 && k === path.length - 1) continue;
        outVerts.push(path[k]);
      }
    }
    const avgR = ridgeStrength ? rSum / Math.max(1, path.length) : 0.8;
    segConfs.push(clamp(avgR / 1.2, 0.15, 1.0));
  }

  const outPts = outVerts.map(v => new THREE.Vector3(positions[v * 3], positions[v * 3 + 1], positions[v * 3 + 2]));
  const outNorms = outVerts.map(v => new THREE.Vector3(normals[v * 3], normals[v * 3 + 1], normals[v * 3 + 2]));

  return {
    points: outPts,
    normals: outNorms,
    vertexIndices: outVerts,
    segmentConfidences: segConfs
  };
}

/* --------------------------------------------------------------------------
   3. FULL MARGIN LINE VALIDATION (Self-Intersection, Off-Surface, Curvature)
   -------------------------------------------------------------------------- */

/**
 * Exact 3D Segment-Segment minimum squared distance (Ericson, Section 5.1.9).
 */
function segmentSegmentDistSq(p1, q1, p2, q2) {
  const d1x = q1.x - p1.x, d1y = q1.y - p1.y, d1z = q1.z - p1.z;
  const d2x = q2.x - p2.x, d2y = q2.y - p2.y, d2z = q2.z - p2.z;
  const rx = p1.x - p2.x, ry = p1.y - p2.y, rz = p1.z - p2.z;

  const a = d1x * d1x + d1y * d1y + d1z * d1z;
  const e = d2x * d2x + d2y * d2y + d2z * d2z;
  const f = d2x * rx + d2y * ry + d2z * rz;

  let s = 0, t = 0;
  if (a <= 1e-14 && e <= 1e-14) return rx * rx + ry * ry + rz * rz;
  if (a <= 1e-14) {
    t = clamp(f / e, 0.0, 1.0);
  } else {
    const c = d1x * rx + d1y * ry + d1z * rz;
    if (e <= 1e-14) {
      s = clamp(-c / a, 0.0, 1.0);
    } else {
      const b = d1x * d2x + d1y * d2y + d1z * d2z;
      const denom = a * e - b * b;
      s = denom !== 0 ? clamp((b * f - c * e) / denom, 0.0, 1.0) : 0.0;
      t = (b * s + f) / e;
      if (t < 0.0) {
        t = 0.0;
        s = clamp(-c / a, 0.0, 1.0);
      } else if (t > 1.0) {
        t = 1.0;
        s = clamp((b - c) / a, 0.0, 1.0);
      }
    }
  }

  const dx = rx + d1x * s - d2x * t;
  const dy = ry + d1y * s - d2y * t;
  const dz = rz + d1z * s - d2z * t;
  return dx * dx + dy * dy + dz * dz;
}

/**
 * Validates the closed margin polyline against clinical CAD constraints:
 *  - Hard failures: open loop, < 3 anchors, self-intersection (<= 80 µm), off-surface (> 60 µm)
 *  - Soft warnings: sharp local curvature (> 2.5 mm^-1, milling bur over-cut risk)
 */
export function validateMarginLine(polylinePts, isClosed, bvh, mmScale = 1.0) {
  const mm = mmScale || 1.0;
  const N = polylinePts.length;
  const hardFailures = [];
  const selfIntersections = [];
  const smoothnessWarnings = [];

  if (!isClosed) hardFailures.push('open_loop');
  if (N < MARGIN_VALIDATE_MIN_ANCHOR_COUNT) hardFailures.push('too_few_points');

  // 1. Exact Segment-Segment Self-Intersection Scan (non-adjacent pairs, skipping 1-hop neighbors)
  const tolSq = (MARGIN_SELF_INTERSECTION_TOLERANCE_MM * mm) ** 2;
  const segN = isClosed ? N : Math.max(0, N - 1);
  for (let i = 0; i < segN; i++) {
    const p1 = polylinePts[i];
    const q1 = polylinePts[(i + 1) % N];
    for (let j = i + 2; j < segN; j++) {
      if (isClosed && i === 0 && j === segN - 1) continue;
      const p2 = polylinePts[j];
      const q2 = polylinePts[(j + 1) % N];
      // Fast AABB reject
      const maxX1 = Math.max(p1.x, q1.x) + MARGIN_SELF_INTERSECTION_TOLERANCE_MM * mm;
      const minX1 = Math.min(p1.x, q1.x) - MARGIN_SELF_INTERSECTION_TOLERANCE_MM * mm;
      if (Math.min(p2.x, q2.x) > maxX1 || Math.max(p2.x, q2.x) < minX1) continue;

      const d2 = segmentSegmentDistSq(p1, q1, p2, q2);
      if (d2 <= tolSq) {
        selfIntersections.push({ segA: i, segB: j, distanceMm: Math.sqrt(d2) / mm });
      }
    }
  }
  if (selfIntersections.length > 0) hardFailures.push('self_intersection');

  // 2. Exact On-Surface Verification via BVH
  let maxOffSurfaceMm = 0;
  if (bvh) {
    for (let i = 0; i < N; i++) {
      const p = polylinePts[i];
      const cp = bvh.closestPointOnMesh(p.x, p.y, p.z);
      if (cp) {
        const dMm = cp.distance / mm;
        if (dMm > maxOffSurfaceMm) maxOffSurfaceMm = dMm;
      }
    }
    if (maxOffSurfaceMm > MARGIN_OFF_SURFACE_TOLERANCE_MM) {
      hardFailures.push('off_surface');
    }
  }

  // 3. Discrete Polyline Curvature Check (milling bur radius smoothness)
  let maxCurvatureMmInv = 0;
  if (N >= 4) {
    for (let i = 0; i < N; i++) {
      if (!isClosed && (i === 0 || i === N - 1)) continue;
      const pPrev = polylinePts[(i - 1 + N) % N];
      const pCurr = polylinePts[i];
      const pNext = polylinePts[(i + 1) % N];
      const e1 = pCurr.clone().sub(pPrev);
      const e2 = pNext.clone().sub(pCurr);
      const l1 = e1.length() / mm, l2 = e2.length() / mm;
      if (l1 < 1e-4 || l2 < 1e-4) continue;
      const cosT = clamp(e1.normalize().dot(e2.normalize()), -1.0, 1.0);
      const turn = Math.acos(cosT);
      const kMmInv = (2.0 * Math.sin(turn * 0.5)) / (0.5 * (l1 + l2));
      if (kMmInv > maxCurvatureMmInv) maxCurvatureMmInv = kMmInv;
      if (kMmInv > MARGIN_SMOOTHNESS_CURVATURE_THRESHOLD_MM_INV) {
        smoothnessWarnings.push({ index: i, curvatureMmInv: kMmInv });
      }
    }
  }

  // Perimeter calculation
  let perimeterMm = 0;
  for (let i = 0; i < segN; i++) {
    perimeterMm += polylinePts[i].distanceTo(polylinePts[(i + 1) % N]) / mm;
  }

  return {
    passed: hardFailures.length === 0,
    classification: hardFailures.length > 0 ? 'fail' : (smoothnessWarnings.length > 0 ? 'warn' : 'pass'),
    hardFailures,
    selfIntersections,
    maxOffSurfaceUm: maxOffSurfaceMm * 1000.0,
    maxCurvatureMmInv,
    smoothnessWarnings,
    perimeterMm
  };
}

/* --------------------------------------------------------------------------
   4. FIBONACCI INSERTION AXIS + EXACT BVH RAY-CAST UNDERCUT & BLOCKOUT
   -------------------------------------------------------------------------- */

export function computeMarginLoopFrame(marginPts, upHint) {
  const center = new THREE.Vector3();
  for (let i = 0; i < marginPts.length; i++) center.add(marginPts[i]);
  center.divideScalar(Math.max(1, marginPts.length));

  const n = new THREE.Vector3();
  const a = new THREE.Vector3(), b = new THREE.Vector3(), cr = new THREE.Vector3();
  for (let i = 0; i < marginPts.length; i++) {
    a.subVectors(marginPts[i], center);
    b.subVectors(marginPts[(i + 1) % marginPts.length], center);
    cr.crossVectors(a, b);
    n.add(cr);
  }
  if (n.lengthSq() < 1e-10) n.copy(upHint || new THREE.Vector3(0, 1, 0)).normalize();
  else n.normalize();
  if (upHint && n.dot(upHint) < 0) n.negate();

  const { t1, t2 } = orthonormalBasisFromAxis(n);
  return { center, normal: n, t1, t2 };
}

export function fibonacciCapDirections(poleAxis, halfAngleRad, count) {
  const { n, t1, t2 } = orthonormalBasisFromAxis(poleAxis);
  const dirs = [n.clone()];
  const minCos = Math.cos(halfAngleRad);
  const denom = Math.max(1, count - 1);

  for (let k = 1; k < count; k++) {
    const cosT = 1.0 - ((k - 0.5) / denom) * (1.0 - minCos);
    const sinT = Math.sqrt(Math.max(0.0, 1.0 - cosT * cosT));
    const phi = k * GOLDEN_ANGLE_RAD;
    dirs.push(
      n.clone().multiplyScalar(cosT)
        .addScaledVector(t1, sinT * Math.cos(phi))
        .addScaledVector(t2, sinT * Math.sin(phi))
        .normalize()
    );
  }
  return dirs;
}

function pointInPolygon2D(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    if (((yi > py) !== (yj > py)) && (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-14) + xi)) {
      inside = !inside;
    }
  }
  return inside;
}

/**
 * Extracts triangles belonging to the prepared die inside the margin loop
 * (geodesically bounded by Dijkstra ball around the margin loop).
 */
export function extractMarginRegionTriangles(mesh, marginPts, frame) {
  const { nT, positions, indices, mmScale } = mesh;
  const mm = mmScale || 1.0;
  const seedVerts = marginPts.map(p => findNearestVertexIndex(mesh, p));
  const { dist } = multiSourceGeodesicDijkstra(mesh, seedVerts, AXIS_DEFAULT_ROI_RADIUS_MM * mm);

  const { center, normal, t1, t2 } = frame;
  const poly2D = marginPts.map(p => {
    const rel = p.clone().sub(center);
    return [rel.dot(t1), rel.dot(t2)];
  });

  const triIndices = [];
  for (let t = 0; t < nT; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    if (!Number.isFinite(dist[a]) && !Number.isFinite(dist[b]) && !Number.isFinite(dist[c])) continue;
    const cx = (positions[a * 3] + positions[b * 3] + positions[c * 3]) / 3.0 - center.x;
    const cy = (positions[a * 3 + 1] + positions[b * 3 + 1] + positions[c * 3 + 1]) / 3.0 - center.y;
    const cz = (positions[a * 3 + 2] + positions[b * 3 + 2] + positions[c * 3 + 2]) / 3.0 - center.z;
    const h = cx * normal.x + cy * normal.y + cz * normal.z;
    if (h < -0.45 * mm) continue;
    if (pointInPolygon2D(cx * t1.x + cy * t1.y + cz * t1.z, cx * t2.x + cy * t2.y + cz * t2.z, poly2D)) {
      triIndices.push(t);
    }
  }
  return triIndices;
}

/**
 * True geometric undercut depth along `axis` via BVH ray-casting (`sampleDepthAlongAxis`):
 * Fires a ray from vertex `p` in direction `+axis` and measures exact distance to the
 * farthest overhanging horizon on the scan mesh.
 */
export function sampleDepthAlongAxis(bvh, px, py, pz, axis, mmScale = 1.0) {
  const mm = mmScale || 1.0;
  const hitT = bvh.raycastFarthestT(px, py, pz, axis.x, axis.y, axis.z, 0.015 * mm, 14.0 * mm);
  return hitT > 0 ? hitT : 0.0;
}

/**
 * Full BVH-backed Undercut Scan & Virtual Wax Blockout Preview (`blockoutPreview`).
 */
export function runUndercutScanAndBlockout(mesh, bvh, marginPts, axis, draftAngleDeg = 2.0) {
  const frame = computeMarginLoopFrame(marginPts, axis);
  const regionTris = extractMarginRegionTriangles(mesh, marginPts, frame);
  const { positions, normals, indices, faceNormals, faceAreas, mmScale } = mesh;
  const mm = mmScale || 1.0;
  const mm2Inv = 1.0 / (mm * mm);
  const sinDraft = Math.sin((draftAngleDeg * Math.PI) / 180.0);

  const undercutPos = [];
  const blockoutPos = [];
  const vertDepthCache = new Map();
  let undercutAreaMm2 = 0;
  let maxDepthMm = 0;
  let undercutTriCount = 0;

  for (let k = 0; k < regionTris.length; k++) {
    const t = regionTris[k];
    const dot = faceNormals[t * 3] * axis.x + faceNormals[t * 3 + 1] * axis.y + faceNormals[t * 3 + 2] * axis.z;
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];

    // Check both draft-angle overhang AND ray-cast shadow occlusion at triangle centroid
    let isUndercut = dot < -sinDraft;
    if (!isUndercut && bvh) {
      const cx = (positions[a * 3] + positions[b * 3] + positions[c * 3]) / 3.0;
      const cy = (positions[a * 3 + 1] + positions[b * 3 + 1] + positions[c * 3 + 1]) / 3.0;
      const cz = (positions[a * 3 + 2] + positions[b * 3 + 2] + positions[c * 3 + 2]) / 3.0;
      if (sampleDepthAlongAxis(bvh, cx, cy, cz, axis, mm) > 0.025 * mm) {
        isUndercut = true;
      }
    }

    if (!isUndercut) continue;

    undercutTriCount++;
    undercutAreaMm2 += faceAreas[t] * mm2Inv;

    const triV = [a, b, c];
    for (let m = 0; m < 3; m++) {
      const vi = triV[m];
      const v3 = vi * 3;
      const vx = positions[v3], vy = positions[v3 + 1], vz = positions[v3 + 2];

      // Red undercut triangle (0.03 mm normal offset to prevent Z-fighting)
      undercutPos.push(
        vx + normals[v3] * 0.03 * mm,
        vy + normals[v3 + 1] * 0.03 * mm,
        vz + normals[v3 + 2] * 0.03 * mm
      );

      // Virtual wax blockout: exact `original + axis * depth` via `sampleDepthAlongAxis`
      let depth = vertDepthCache.get(vi);
      if (depth === undefined) {
        depth = bvh ? sampleDepthAlongAxis(bvh, vx, vy, vz, axis, mm) : 0;
        if (depth <= 0.01 * mm) depth = 0.08 * mm;
        vertDepthCache.set(vi, depth);
      }
      const dMm = depth / mm;
      if (dMm > maxDepthMm) maxDepthMm = dMm;

      blockoutPos.push(
        vx + axis.x * depth,
        vy + axis.y * depth,
        vz + axis.z * depth
      );
    }
  }

  return {
    undercutAreaMm2,
    maxDepthMm,
    undercutTriCount,
    undercutPositions: new Float32Array(undercutPos),
    blockoutPositions: new Float32Array(blockoutPos),
    regionTris,
    frame
  };
}

/**
 * Coarse-to-fine deterministic Fibonacci-hemisphere insertion axis search:
 * Minimizes undercut area & overhang severity inside the Dijkstra margin ROI.
 */
export function suggestInsertionAxis(mesh, bvh, marginPts, cameraUpHint, draftAngleDeg = 2.0) {
  const frame = computeMarginLoopFrame(marginPts, cameraUpHint);
  const regionTris = extractMarginRegionTriangles(mesh, marginPts, frame);
  if (regionTris.length < 6) {
    return { axis: frame.normal, center: frame.center, undercutAreaMm2: 0, tiltDeg: 0 };
  }

  const { faceNormals, faceAreas, positions, indices, mmScale } = mesh;
  const mm = mmScale || 1.0;
  const mm2Inv = 1.0 / (mm * mm);
  const sinDraft = Math.sin((draftAngleDeg * Math.PI) / 180.0);

  // Sample subset of region triangles for fast BVH shadow verification on top candidates
  const shadowStride = Math.max(1, Math.floor(regionTris.length / 180));

  function scoreDirection(dir, includeRayCheck = false) {
    const dx = dir.x, dy = dir.y, dz = dir.z;
    let undercutArea = 0;
    let objective = 0;
    for (let k = 0; k < regionTris.length; k++) {
      const t = regionTris[k];
      const dot = faceNormals[t * 3] * dx + faceNormals[t * 3 + 1] * dy + faceNormals[t * 3 + 2] * dz;
      const areaMm2 = faceAreas[t] * mm2Inv;
      if (dot < -sinDraft) {
        undercutArea += areaMm2;
        objective += areaMm2 * (-dot + 0.25);
      } else if (includeRayCheck && bvh && (k % shadowStride === 0)) {
        const a = indices[t * 3] * 3, b = indices[t * 3 + 1] * 3, c = indices[t * 3 + 2] * 3;
        const cx = (positions[a] + positions[b] + positions[c]) / 3.0;
        const cy = (positions[a + 1] + positions[b + 1] + positions[c + 1]) / 3.0;
        const cz = (positions[a + 2] + positions[b + 2] + positions[c + 2]) / 3.0;
        const d = sampleDepthAlongAxis(bvh, cx, cy, cz, dir, mm);
        if (d > 0.03 * mm) {
          undercutArea += areaMm2 * shadowStride;
          objective += areaMm2 * shadowStride * (0.4 + d / mm);
        }
      }
    }
    // Deterministic lowest-tilt tie-breaker toward margin-plane normal
    const tiltPenalty = (1.0 - clamp(dir.dot(frame.normal), -1.0, 1.0)) * 0.06;
    return { objective: objective + tiltPenalty, undercutAreaMm2: undercutArea };
  }

  // Stage 1: Coarse Fibonacci Cap (64 directions, 36° half-cone)
  const coarseDirs = fibonacciCapDirections(frame.normal, (36 * Math.PI) / 180, AXIS_COARSE_SAMPLE_COUNT);
  let bestDir = frame.normal.clone();
  let bestSc = scoreDirection(bestDir, false);

  for (let i = 0; i < coarseDirs.length; i++) {
    const sc = scoreDirection(coarseDirs[i], false);
    if (sc.objective < bestSc.objective - 1e-10) {
      bestSc = sc;
      bestDir = coarseDirs[i];
    }
  }

  // Stage 2: Fine Fibonacci Cap (36 directions, 8° half-cone) with BVH ray-shadow verification
  const fineDirs = fibonacciCapDirections(bestDir, (8 * Math.PI) / 180, AXIS_REFINE_SAMPLE_COUNT);
  bestSc = scoreDirection(bestDir, true);
  for (let i = 0; i < fineDirs.length; i++) {
    const sc = scoreDirection(fineDirs[i], true);
    if (sc.objective < bestSc.objective - 1e-10) {
      bestSc = sc;
      bestDir = fineDirs[i];
    }
  }

  const tiltDeg = (Math.acos(clamp(bestDir.dot(frame.normal), -1.0, 1.0)) * 180.0) / Math.PI;
  return {
    axis: bestDir.normalize(),
    center: frame.center,
    undercutAreaMm2: bestSc.undercutAreaMm2,
    tiltDeg
  };
}

/* --------------------------------------------------------------------------
   5. CERTIFIED CLOSED PREP DIE EXTRACTION FROM OPEN FULL-ARCH SCAN
   -------------------------------------------------------------------------- */

/**
 * Cuts a watertight, closed Float64 Prep Die solid from an open full-arch scan:
 *  - Preserves verbatim scan triangles enclosed by the margin loop
 *  - Extrudes a synthetic skirt down along `-axis` (depth 2.5 mm) from the open
 *    boundary loop of the kept surface and seals the base with a fan cap.
 * Ready for Section 2's 3D SDF + Marching Cubes Intaglio engine!
 */
export function extractCertifiedClosedPrepDie(mesh, marginPts, axis) {
  const frame = computeMarginLoopFrame(marginPts, axis);
  const dIns = axis.clone().normalize();
  const { t1, t2 } = orthonormalBasisFromAxis(dIns);
  const regionTris = extractMarginRegionTriangles(mesh, marginPts, frame);
  if (regionTris.length < 8) return null;

  const { positions, indices, mmScale } = mesh;
  const mm = mmScale || 1.0;

  const remap = new Map();
  const outPos = [];
  const outIdx = [];
  const directedEdges = new Map(); // "u_v" -> count

  function getV(orig) {
    let id = remap.get(orig);
    if (id !== undefined) return id;
    id = outPos.length / 3;
    remap.set(orig, id);
    outPos.push(positions[orig * 3], positions[orig * 3 + 1], positions[orig * 3 + 2]);
    return id;
  }

  let minZ = Infinity, maxZ = -Infinity;
  for (let k = 0; k < regionTris.length; k++) {
    const t = regionTris[k];
    const a = getV(indices[t * 3]);
    const b = getV(indices[t * 3 + 1]);
    const c = getV(indices[t * 3 + 2]);
    outIdx.push(a, b, c);

    const verts = [a, b, c];
    for (let m = 0; m < 3; m++) {
      const u = verts[m], v = verts[(m + 1) % 3];
      const revKey = `${v}_${u}`;
      if (directedEdges.has(revKey)) {
        directedEdges.delete(revKey);
      } else {
        directedEdges.set(`${u}_${v}`, [u, v]);
      }
      const p3 = u * 3;
      const z = (outPos[p3] - frame.center.x) * dIns.x + (outPos[p3 + 1] - frame.center.y) * dIns.y + (outPos[p3 + 2] - frame.center.z) * dIns.z;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }
  }

  // Seal every open boundary edge with a skirt down to `baseZ = minZ - 2.5 mm` + bottom cap vertex
  const baseZ = (Number.isFinite(minZ) ? minZ : 0) - 2.5 * mm;
  const baseCenter = frame.center.clone().addScaledVector(dIns, baseZ);
  const baseCenterIdx = outPos.length / 3;
  outPos.push(baseCenter.x, baseCenter.y, baseCenter.z);

  const skirtMap = new Map(); // topVertIdx -> bottomVertIdx
  function getSkirtBottom(topV) {
    let botV = skirtMap.get(topV);
    if (botV !== undefined) return botV;
    const t3 = topV * 3;
    const curZ = (outPos[t3] - frame.center.x) * dIns.x + (outPos[t3 + 1] - frame.center.y) * dIns.y + (outPos[t3 + 2] - frame.center.z) * dIns.z;
    const drop = curZ - baseZ;
    botV = outPos.length / 3;
    skirtMap.set(topV, botV);
    outPos.push(
      outPos[t3] - dIns.x * drop,
      outPos[t3 + 1] - dIns.y * drop,
      outPos[t3 + 2] - dIns.z * drop
    );
    return botV;
  }

  // Each unmatched directed edge (u -> v) on the surface boundary gets an outward skirt quad + base fan triangle
  directedEdges.forEach(([u, v]) => {
    const bu = getSkirtBottom(u);
    const bv = getSkirtBottom(v);
    // Reverse edge orientation (v -> u) to maintain consistent outward manifold winding
    outIdx.push(v, u, bu);
    outIdx.push(v, bu, bv);
    outIdx.push(bv, bu, baseCenterIdx);
  });

  const dieTopo = buildTopologyFromIndexedFloat64(new Float64Array(outPos), new Uint32Array(outIdx), mm);
  return {
    ...dieTopo,
    center: frame.center.clone(),
    axis: dIns,
    t1,
    t2,
    minZ: Number.isFinite(minZ) ? minZ : 0,
    maxZ: Number.isFinite(maxZ) ? maxZ : 2.5 * mm,
    baseZ,
    isCertifiedWatertight: dieTopo.openEdgeCount === 0 && dieTopo.nonManifoldEdgeCount === 0
  };
}
