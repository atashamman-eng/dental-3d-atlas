/* ==========================================================================
   Float64 Dental CAD Geometry Kernel (v44)
   --------------------------------------------------------------------------
   Inspired by DQ Dental CAD (Zoltán Dul, Apache-2.0) — adapted into pure
   ES-Module Float64 JavaScript for mobile/WebView real-time performance.

   Modules included:
   1. ROI Submesh Extraction & Welded Half-Edge/CSR Adjacency Graph
   2. Discrete Curvature (Mean H, Gaussian K, Principal k1/k2)
   3. Curvature-Ridge (k2) Margin Loop Proposal + Noise Component Filtering
   4. Multi-Source Dijkstra ROI + Coarse-to-Fine Fibonacci Insertion Axis
   5. Undercut Detection & Virtual Wax Blockout Preview
   6. Certified Prep Die Extraction from Open Full-Arch Scans
   7. Exact Kabsch SVD + ICP Registration (Implant Scanbody Match < 10 µm)
   8. Float64 Dense LU Solver + Biharmonic RBF (phi(r) = r) Morphing Core
   9. Basic Watertight / Manifold / Margin-Fit QC Diagnostics
   ========================================================================== */

import * as THREE from 'three';

export const KERNEL_VERSION = '0.45.0-js-v44';
export const MARGIN_MIN_RIDGE_COMPONENT_SIZE = 6;

/* --------------------------------------------------------------------------
   1. ROI SUBMESH EXTRACTION & CSR TOPOLOGY GRAPH (Float64)
   -------------------------------------------------------------------------- */

/**
 * Extracts a topologically welded Float64 submesh within `radiusMm` of `seedPoint`
 * from a Three.js BufferGeometry mesh (handles both indexed and unindexed STLs).
 */
export function extractRoiSubmesh(mesh, seedPoint, radiusMm, mmScale = 1.0) {
  mesh.updateMatrixWorld(true);
  const geo = mesh.geometry;
  const posAttr = geo?.attributes?.position;
  if (!posAttr || posAttr.count < 3) return null;

  const rWorld = radiusMm * mmScale;
  const rSq = rWorld * rWorld;

  const invWorld = mesh.matrixWorld.clone().invert();
  const localSeed = seedPoint.clone().applyMatrix4(invWorld);
  const sx = localSeed.x, sy = localSeed.y, sz = localSeed.z;

  const rawPos = posAttr.array;
  const totalVerts = posAttr.count;
  const inRadius = new Uint8Array(totalVerts);

  let rawInsideCount = 0;
  for (let i = 0; i < totalVerts; i++) {
    const i3 = i * 3;
    const dx = rawPos[i3] - sx;
    const dy = rawPos[i3 + 1] - sy;
    const dz = rawPos[i3 + 2] - sz;
    if (dx * dx + dy * dy + dz * dz <= rSq) {
      inRadius[i] = 1;
      rawInsideCount++;
    }
  }
  if (rawInsideCount < 12) return null;

  // Spatial quantization welding (0.5 µm grid) guarantees connected adjacency even on raw STLs
  const weldMap = new Map();
  const rawToWelded = new Int32Array(totalVerts).fill(-1);
  const weldedCoords = [];
  const vTemp = new THREE.Vector3();

  function getOrCreateWelded(origIdx) {
    let wIdx = rawToWelded[origIdx];
    if (wIdx !== -1) return wIdx;

    const i3 = origIdx * 3;
    vTemp.set(rawPos[i3], rawPos[i3 + 1], rawPos[i3 + 2]).applyMatrix4(mesh.matrixWorld);
    const qx = Math.round(vTemp.x * 2000);
    const qy = Math.round(vTemp.y * 2000);
    const qz = Math.round(vTemp.z * 2000);
    const key = `${qx},${qy},${qz}`;

    wIdx = weldMap.get(key);
    if (wIdx === undefined) {
      wIdx = weldedCoords.length / 3;
      weldMap.set(key, wIdx);
      weldedCoords.push(vTemp.x, vTemp.y, vTemp.z);
    }
    rawToWelded[origIdx] = wIdx;
    return wIdx;
  }

  const indexAttr = geo.index;
  const triTotal = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(totalVerts / 3);
  const roiTris = [];

  for (let t = 0; t < triTotal; t++) {
    const o0 = indexAttr ? indexAttr.getX(t * 3) : t * 3;
    const o1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
    const o2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;
    if (!inRadius[o0] || !inRadius[o1] || !inRadius[o2]) continue;

    const a = getOrCreateWelded(o0);
    const b = getOrCreateWelded(o1);
    const c = getOrCreateWelded(o2);
    if (a === b || b === c || c === a) continue;
    roiTris.push(a, b, c);
  }

  const nV = weldedCoords.length / 3;
  const nT = roiTris.length / 3;
  if (nV < 12 || nT < 8) return null;

  const positions = new Float64Array(weldedCoords);
  const indices = new Uint32Array(roiTris);
  const normals = new Float64Array(nV * 3);
  const faceNormals = new Float64Array(nT * 3);
  const faceAreas = new Float64Array(nT);

  // Build CSR vertex-to-face & vertex-to-vertex adjacency + area-weighted Float64 normals
  const vTriCounts = new Uint32Array(nV);
  for (let t = 0; t < nT; t++) {
    const a = indices[t * 3];
    const b = indices[t * 3 + 1];
    const c = indices[t * 3 + 2];
    vTriCounts[a]++;
    vTriCounts[b]++;
    vTriCounts[c]++;

    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const abx = positions[b * 3] - ax, aby = positions[b * 3 + 1] - ay, abz = positions[b * 3 + 2] - az;
    const acx = positions[c * 3] - ax, acy = positions[c * 3 + 1] - ay, acz = positions[c * 3 + 2] - az;

    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz);

    faceAreas[t] = 0.5 * len;
    if (len > 1e-12) {
      faceNormals[t * 3] = nx / len;
      faceNormals[t * 3 + 1] = ny / len;
      faceNormals[t * 3 + 2] = nz / len;

      normals[a * 3] += nx; normals[a * 3 + 1] += ny; normals[a * 3 + 2] += nz;
      normals[b * 3] += nx; normals[b * 3 + 1] += ny; normals[b * 3 + 2] += nz;
      normals[c * 3] += nx; normals[c * 3 + 1] += ny; normals[c * 3 + 2] += nz;
    }
  }

  for (let i = 0; i < nV; i++) {
    const i3 = i * 3;
    const len = Math.hypot(normals[i3], normals[i3 + 1], normals[i3 + 2]);
    if (len > 1e-12) {
      normals[i3] /= len;
      normals[i3 + 1] /= len;
      normals[i3 + 2] /= len;
    } else {
      normals[i3 + 1] = 1.0;
    }
  }

  // CSR Vertex -> Triangles
  const vTrisOffset = new Uint32Array(nV + 1);
  for (let i = 0; i < nV; i++) vTrisOffset[i + 1] = vTrisOffset[i] + vTriCounts[i];
  const vTris = new Uint32Array(vTrisOffset[nV]);
  const vTriCursor = new Uint32Array(nV);

  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 3; k++) {
      const v = indices[t * 3 + k];
      vTris[vTrisOffset[v] + vTriCursor[v]++] = t;
    }
  }

  // CSR Vertex -> Unique Neighbors + Boundary Flag
  const adjSets = Array.from({ length: nV }, () => new Set());
  const edgeUseCount = new Map();
  const isBoundary = new Uint8Array(nV);

  for (let t = 0; t < nT; t++) {
    const tri = [indices[t * 3], indices[t * 3 + 1], indices[t * 3 + 2]];
    for (let k = 0; k < 3; k++) {
      const u = tri[k];
      const v = tri[(k + 1) % 3];
      adjSets[u].add(v);
      adjSets[v].add(u);
      const lo = u < v ? u : v;
      const hi = u < v ? v : u;
      const eKey = lo * 1048576 + hi;
      edgeUseCount.set(eKey, (edgeUseCount.get(eKey) || 0) + 1);
    }
  }

  edgeUseCount.forEach((cnt, eKey) => {
    if (cnt === 1) {
      const hi = eKey % 1048576;
      const lo = (eKey - hi) / 1048576;
      if (lo >= 0 && lo < nV) isBoundary[lo] = 1;
      if (hi >= 0 && hi < nV) isBoundary[hi] = 1;
    }
  });

  const adjOffset = new Uint32Array(nV + 1);
  for (let i = 0; i < nV; i++) adjOffset[i + 1] = adjOffset[i] + adjSets[i].size;
  const adjVerts = new Uint32Array(adjOffset[nV]);
  let ptr = 0;
  for (let i = 0; i < nV; i++) {
    for (const nb of adjSets[i]) adjVerts[ptr++] = nb;
  }

  return {
    nV,
    nT,
    positions,
    normals,
    indices,
    faceNormals,
    faceAreas,
    vTrisOffset,
    vTris,
    adjOffset,
    adjVerts,
    isBoundary,
    mmScale
  };
}

/* --------------------------------------------------------------------------
   2. DISCRETE CURVATURE (Mean H, Gaussian K, Principal k1 / k2)
   -------------------------------------------------------------------------- */

export function computeVertexCurvatures(roi) {
  const { nV, nT, positions, normals, indices, faceAreas, isBoundary, adjOffset, adjVerts } = roi;

  const vertexArea = new Float64Array(nV);
  const angleSum = new Float64Array(nV);
  const lapX = new Float64Array(nV);
  const lapY = new Float64Array(nV);
  const lapZ = new Float64Array(nV);

  function safeCot(ux, uy, uz, vx, vy, vz) {
    const dot = ux * vx + uy * vy + uz * vz;
    const cx = uy * vz - uz * vy;
    const cy = uz * vx - ux * vz;
    const cz = ux * vy - uy * vx;
    const crossLen = Math.hypot(cx, cy, cz);
    if (crossLen < 1e-12) return 0;
    const c = dot / crossLen;
    return c > 40 ? 40 : (c < -40 ? -40 : c);
  }

  function safeAngle(ux, uy, uz, vx, vy, vz) {
    const lu = Math.hypot(ux, uy, uz);
    const lv = Math.hypot(vx, vy, vz);
    if (lu < 1e-12 || lv < 1e-12) return 0;
    const cosA = Math.max(-1, Math.min(1, (ux * vx + uy * vy + uz * vz) / (lu * lv)));
    return Math.acos(cosA);
  }

  for (let t = 0; t < nT; t++) {
    const a = indices[t * 3];
    const b = indices[t * 3 + 1];
    const c = indices[t * 3 + 2];

    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const bx = positions[b * 3], by = positions[b * 3 + 1], bz = positions[b * 3 + 2];
    const cx = positions[c * 3], cy = positions[c * 3 + 1], cz = positions[c * 3 + 2];

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const bcx = cx - bx, bcy = cy - by, bcz = cz - bz;

    const thirdArea = faceAreas[t] / 3.0;
    vertexArea[a] += thirdArea;
    vertexArea[b] += thirdArea;
    vertexArea[c] += thirdArea;

    angleSum[a] += safeAngle(abx, aby, abz, acx, acy, acz);
    angleSum[b] += safeAngle(-abx, -aby, -abz, bcx, bcy, bcz);
    angleSum[c] += safeAngle(-acx, -acy, -acz, -bcx, -bcy, -bcz);

    const cotA = safeCot(abx, aby, abz, acx, acy, acz);
    const cotB = safeCot(-abx, -aby, -abz, bcx, bcy, bcz);
    const cotC = safeCot(-acx, -acy, -acz, -bcx, -bcy, -bcz);

    // Edge (b, c) weighted by cotA
    lapX[b] += cotA * (cx - bx); lapY[b] += cotA * (cy - by); lapZ[b] += cotA * (cz - bz);
    lapX[c] += cotA * (bx - cx); lapY[c] += cotA * (by - cy); lapZ[c] += cotA * (bz - cz);

    // Edge (a, c) weighted by cotB
    lapX[a] += cotB * (cx - ax); lapY[a] += cotB * (cy - ay); lapZ[a] += cotB * (cz - az);
    lapX[c] += cotB * (ax - cx); lapY[c] += cotB * (ay - cy); lapZ[c] += cotB * (az - cz);

    // Edge (a, b) weighted by cotC
    lapX[a] += cotC * (bx - ax); lapY[a] += cotC * (by - ay); lapZ[a] += cotC * (bz - az);
    lapX[b] += cotC * (ax - bx); lapY[b] += cotC * (ay - by); lapZ[b] += cotC * (az - bz);
  }

  const meanH = new Float64Array(nV);
  const gaussK = new Float64Array(nV);
  const k1 = new Float64Array(nV);
  const k2 = new Float64Array(nV);
  const rawRidge = new Float64Array(nV);

  for (let i = 0; i < nV; i++) {
    const area = vertexArea[i];
    if (isBoundary[i] || area < 1e-10) continue;

    const lx = lapX[i] / (2.0 * area);
    const ly = lapY[i] / (2.0 * area);
    const lz = lapZ[i] / (2.0 * area);

    const nx = normals[i * 3], ny = normals[i * 3 + 1], nz = normals[i * 3 + 2];
    const dotN = -(lx * nx + ly * ny + lz * nz);
    const magH = 0.5 * Math.hypot(lx, ly, lz);
    const H = Math.max(-8.0, Math.min(8.0, dotN >= 0 ? magH : -magH));
    const K = Math.max(-25.0, Math.min(25.0, (2.0 * Math.PI - angleSum[i]) / area));

    const disc = Math.sqrt(Math.max(0.0, H * H - K));
    const p1 = H + disc;
    const p2 = H - disc;

    meanH[i] = H;
    gaussK[i] = K;
    k1[i] = p1;
    k2[i] = p2;

    // Dental finish lines are strong principal curvature crests (sharp chamfer/shoulder k2 or k1)
    rawRidge[i] = Math.abs(p2) * 0.72 + Math.abs(p1) * 0.28;
  }

  // 1-ring smoothing pass suppresses micro-triangulation noise on real intraoral scans
  const ridgeScore = new Float64Array(nV);
  for (let i = 0; i < nV; i++) {
    if (isBoundary[i]) continue;
    let sum = rawRidge[i] * 2.0;
    let w = 2.0;
    const start = adjOffset[i];
    const end = adjOffset[i + 1];
    for (let e = start; e < end; e++) {
      sum += rawRidge[adjVerts[e]];
      w += 1.0;
    }
    ridgeScore[i] = sum / w;
  }

  return { meanH, gaussK, k1, k2, ridgeScore };
}

/* --------------------------------------------------------------------------
   3. CURVATURE-RIDGE (k2) MARGIN LOOP PROPOSAL & COMPONENT FILTERING
   -------------------------------------------------------------------------- */

/**
 * Filters isolated tiny curvature-noise clusters (< MARGIN_MIN_RIDGE_COMPONENT_SIZE)
 * exactly as in DQ Dental CAD v0.5.0, then traces a guaranteed-closed k2 finish-line
 * loop via circular dynamic programming and curvature-adaptive anchor simplification.
 */
export function proposeMarginLoopK2(roi, curvatures, seedPoint, upAxisHint, nominalRadiusMm, desiredPoints = 8) {
  const { nV, positions, normals, adjOffset, adjVerts, isBoundary, mmScale } = roi;
  const { ridgeScore } = curvatures;
  const mm = mmScale || 1.0;
  const nomR = nominalRadiusMm * mm;

  // 1. Build local occlusal frame centered at crown summit near seedPoint
  const up = upAxisHint.clone().normalize();
  const ref = Math.abs(up.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, up).normalize();
  const t2 = new THREE.Vector3().crossVectors(up, t1).normalize();

  // Climb to crown dome summit within 1.15 * nomR of seedPoint
  let sx = seedPoint.x, sy = seedPoint.y, sz = seedPoint.z;
  const climbR2 = (nomR * 1.15) ** 2;
  for (let iter = 0; iter < 4; iter++) {
    const currH = sx * up.x + sy * up.y + sz * up.z;
    let ax = 0, ay = 0, az = 0, sw = 0;
    for (let i = 0; i < nV; i++) {
      const i3 = i * 3;
      const dx = positions[i3] - sx, dy = positions[i3 + 1] - sy, dz = positions[i3 + 2] - sz;
      if (dx * dx + dy * dy + dz * dz > climbR2) continue;
      const vh = positions[i3] * up.x + positions[i3 + 1] * up.y + positions[i3 + 2] * up.z;
      const dh = vh - currH;
      if (dh > -0.15 * mm) {
        const w = (dh + 0.25 * mm) ** 2;
        ax += positions[i3] * w;
        ay += positions[i3 + 1] * w;
        az += positions[i3 + 2] * w;
        sw += w;
      }
    }
    if (sw > 1e-12) { sx = ax / sw; sy = ay / sw; sz = az / sw; }
  }
  const summit = new THREE.Vector3(sx, sy, sz);

  // 2. Compute polar coordinates + identify high-k2 ridge candidate vertices
  const vertR = new Float64Array(nV);
  const vertTheta = new Float64Array(nV);
  const vertH = new Float64Array(nV);
  const ridgeValues = [];

  for (let i = 0; i < nV; i++) {
    const i3 = i * 3;
    const rx = positions[i3] - sx;
    const ry = positions[i3 + 1] - sy;
    const rz = positions[i3 + 2] - sz;
    const x2 = rx * t1.x + ry * t1.y + rz * t1.z;
    const y2 = rx * t2.x + ry * t2.y + rz * t2.z;
    vertR[i] = Math.hypot(x2, y2);
    vertTheta[i] = Math.atan2(y2, x2);
    vertH[i] = rx * up.x + ry * up.y + rz * up.z;
    if (!isBoundary[i] && vertR[i] >= nomR * 0.45 && vertR[i] <= nomR * 1.65) {
      ridgeValues.push(ridgeScore[i]);
    }
  }

  ridgeValues.sort((a, b) => a - b);
  const ridgeThreshold = ridgeValues.length > 20
    ? ridgeValues[Math.floor(ridgeValues.length * 0.72)]
    : 0.15;

  // Connected-component noise filter (drops isolated < MARGIN_MIN_RIDGE_COMPONENT_SIZE blobs)
  const isRidgeCandidate = new Uint8Array(nV);
  for (let i = 0; i < nV; i++) {
    if (!isBoundary[i] && ridgeScore[i] >= ridgeThreshold) {
      isRidgeCandidate[i] = 1;
    }
  }

  const visited = new Uint8Array(nV);
  const validRidgeMask = new Uint8Array(nV);
  const queue = [];

  for (let i = 0; i < nV; i++) {
    if (!isRidgeCandidate[i] || visited[i]) continue;
    const comp = [];
    queue.length = 0;
    queue.push(i);
    visited[i] = 1;
    let head = 0;
    while (head < queue.length) {
      const u = queue[head++];
      comp.push(u);
      for (let e = adjOffset[u]; e < adjOffset[u + 1]; e++) {
        const nb = adjVerts[e];
        if (isRidgeCandidate[nb] && !visited[nb]) {
          visited[nb] = 1;
          queue.push(nb);
        }
      }
    }
    if (comp.length >= MARGIN_MIN_RIDGE_COMPONENT_SIZE) {
      for (let k = 0; k < comp.length; k++) validRidgeMask[comp[k]] = 1;
    }
  }

  // 3. Find seed ridge anchor (either near user's cervical tap, or cervical collar below crown tap)
  const tapRel = seedPoint.clone().sub(summit);
  const tapR = Math.hypot(tapRel.dot(t1), tapRel.dot(t2));
  const tapH = tapRel.dot(up);
  const tappedOnMarginEdge = (tapR >= nomR * 0.58 && tapH <= -0.75 * mm);

  let seedIdx = 0;
  let bestSeedScore = -Infinity;
  for (let i = 0; i < nV; i++) {
    if (isBoundary[i]) continue;
    const r = vertR[i];
    const h = vertH[i];
    if (r < nomR * 0.55 || r > nomR * 1.55) continue;
    if (h > -0.55 * mm || h < -nomR * 1.95) continue;

    const ridgeBonus = (validRidgeMask[i] ? 2.4 : 0.6) * Math.min(3.0, ridgeScore[i]);
    if (tappedOnMarginEdge) {
      const i3 = i * 3;
      const distMm = Math.hypot(
        positions[i3] - seedPoint.x,
        positions[i3 + 1] - seedPoint.y,
        positions[i3 + 2] - seedPoint.z
      ) / mm;
      if (distMm > 2.2) continue;
      const sc = ridgeBonus - distMm * 2.2;
      if (sc > bestSeedScore) { bestSeedScore = sc; seedIdx = i; }
    } else {
      const sc = ridgeBonus + (-h / mm) * 0.85 - Math.abs(r - nomR) / mm * 1.1;
      if (sc > bestSeedScore) { bestSeedScore = sc; seedIdx = i; }
    }
  }

  const baseH = vertH[seedIdx];
  const baseR = Math.max(vertR[seedIdx], nomR * 0.72);
  const startTheta = vertTheta[seedIdx];

  // 4. Circular Dynamic Programming (Viterbi Crest Walk) across M = 44 angular sectors
  const M = 44;
  const K_PER_SECTOR = 10;
  const sectorStep = (2.0 * Math.PI) / M;
  const sectors = Array.from({ length: M }, () => []);

  for (let i = 0; i < nV; i++) {
    if (isBoundary[i]) continue;
    const r = vertR[i];
    const h = vertH[i];
    if (r < baseR * 0.58 || r > baseR * 1.55) continue;
    if (h > Math.min(-0.45 * mm, baseH + 1.65 * mm) || h < baseH - 2.4 * mm) continue;

    let dAng = vertTheta[i] - startTheta;
    while (dAng < 0) dAng += 2.0 * Math.PI;
    while (dAng >= 2.0 * Math.PI) dAng -= 2.0 * Math.PI;
    const sIdx = Math.min(M - 1, Math.floor(dAng / sectorStep));

    const ridgeStrength = Math.min(3.5, ridgeScore[i]) * (validRidgeMask[i] ? 1.85 : 0.75);
    const unary = ridgeStrength - Math.abs(h - baseH) / mm * 0.75 - Math.abs(r - baseR) / mm * 0.55;
    sectors[sIdx].push({ v: i, unary });
  }

  // Keep top K candidates per sector; pin sector 0 to seedIdx if tapped directly on margin
  for (let s = 0; s < M; s++) {
    sectors[s].sort((a, b) => b.unary - a.unary);
    if (sectors[s].length > K_PER_SECTOR) sectors[s].length = K_PER_SECTOR;
    if (sectors[s].length === 0) {
      // Fallback to closest previous sector vertex
      const fallbackV = s > 0 && sectors[s - 1].length > 0 ? sectors[s - 1][0].v : seedIdx;
      sectors[s].push({ v: fallbackV, unary: 0 });
    }
  }
  sectors[0] = [{ v: seedIdx, unary: 5.0 }];

  const dpCost = sectors.map(arr => new Float64Array(arr.length).fill(Infinity));
  const dpPrev = sectors.map(arr => new Int32Array(arr.length).fill(0));
  dpCost[0][0] = 0;

  for (let s = 1; s < M; s++) {
    const prevArr = sectors[s - 1];
    const currArr = sectors[s];
    for (let j = 0; j < currArr.length; j++) {
      const vj = currArr[j].v;
      const j3 = vj * 3;
      const xj = positions[j3], yj = positions[j3 + 1], zj = positions[j3 + 2];
      const hj = vertH[vj];

      let bestC = Infinity;
      let bestP = 0;
      for (let p = 0; p < prevArr.length; p++) {
        const vp = prevArr[p].v;
        const p3 = vp * 3;
        const distMm = Math.hypot(xj - positions[p3], yj - positions[p3 + 1], zj - positions[p3 + 2]) / mm;
        const dhMm = Math.abs(hj - vertH[vp]) / mm;
        const edgeCost = distMm * 1.45 + dhMm * 2.1 - currArr[j].unary * 0.85;
        const total = dpCost[s - 1][p] + edgeCost;
        if (total < bestC) {
          bestC = total;
          bestP = p;
        }
      }
      dpCost[s][j] = bestC;
      dpPrev[s][j] = bestP;
    }
  }

  // Close loop back to sector 0 (seedIdx)
  let bestEndIdx = 0;
  let bestLoopCost = Infinity;
  const s03 = seedIdx * 3;
  for (let j = 0; j < sectors[M - 1].length; j++) {
    const vj = sectors[M - 1][j].v;
    const j3 = vj * 3;
    const closeDist = Math.hypot(
      positions[j3] - positions[s03],
      positions[j3 + 1] - positions[s03 + 1],
      positions[j3 + 2] - positions[s03 + 2]
    ) / mm;
    const c = dpCost[M - 1][j] + closeDist * 1.6;
    if (c < bestLoopCost) {
      bestLoopCost = c;
      bestEndIdx = j;
    }
  }

  const loopVerts = new Int32Array(M);
  let cur = bestEndIdx;
  for (let s = M - 1; s >= 0; s--) {
    loopVerts[s] = sectors[s][cur].v;
    cur = dpPrev[s][cur];
  }

  // 5. Curvature-Adaptive Anchor Simplification -> exact `desiredPoints` control handles
  const densePts = [];
  const denseNorms = [];
  for (let s = 0; s < M; s++) {
    const v = loopVerts[s];
    const v3 = v * 3;
    densePts.push(new THREE.Vector3(positions[v3], positions[v3 + 1], positions[v3 + 2]));
    denseNorms.push(new THREE.Vector3(normals[v3], normals[v3 + 1], normals[v3 + 2]));
  }

  // Compute cumulative arc + turning-angle weight so sharper margin bends receive denser control points
  const cumWeight = new Float64Array(M + 1);
  for (let s = 0; s < M; s++) {
    const pPrev = densePts[(s - 1 + M) % M];
    const pCurr = densePts[s];
    const pNext = densePts[(s + 1) % M];
    const d1 = pCurr.clone().sub(pPrev);
    const d2 = pNext.clone().sub(pCurr);
    const segLen = Math.max(1e-4, d2.length());
    let turn = 0;
    if (d1.lengthSq() > 1e-8 && d2.lengthSq() > 1e-8) {
      const cosT = Math.max(-1, Math.min(1, d1.normalize().dot(d2.clone().normalize())));
      turn = Math.acos(cosT);
    }
    cumWeight[s + 1] = cumWeight[s] + segLen + turn * (0.45 * mm);
  }

  const totalW = cumWeight[M] || 1.0;
  const N = Math.max(4, Math.min(24, desiredPoints));
  const controlPoints = [];
  const controlNormals = [];

  for (let k = 0; k < N; k++) {
    const targetW = (k / N) * totalW;
    let idx = 0;
    while (idx < M - 1 && cumWeight[idx + 1] < targetW) idx++;
    controlPoints.push(densePts[idx].clone());
    controlNormals.push(denseNorms[idx].clone());
  }

  return {
    controlPoints,
    controlNormals,
    denseLoopPoints: densePts,
    summit,
    upAxis: up,
    t1,
    t2,
    radius: baseR
  };
}

/**
 * Local magnetic snap onto the k2 curvature ridge within `snapRadiusMm` (for manual point placement/nudge).
 */
export function magneticSnapToRidge(roi, curvatures, candidatePt, fallbackNorm, snapRadiusMm = 0.42) {
  if (!roi || !curvatures) {
    return { point: candidatePt.clone(), normal: fallbackNorm.clone(), snappedToRidge: false };
  }
  const { nV, positions, normals, isBoundary, mmScale } = roi;
  const { ridgeScore } = curvatures;
  const mm = mmScale || 1.0;
  const maxR = snapRadiusMm * mm;
  const maxRSq = maxR * maxR;

  const cx = candidatePt.x, cy = candidatePt.y, cz = candidatePt.z;
  let nearestIdx = -1;
  let nearestDSq = Infinity;
  let bestRidgeIdx = -1;
  let bestRidgeScore = -Infinity;

  for (let i = 0; i < nV; i++) {
    const i3 = i * 3;
    const dx = positions[i3] - cx;
    const dy = positions[i3 + 1] - cy;
    const dz = positions[i3 + 2] - cz;
    const dSq = dx * dx + dy * dy + dz * dz;
    if (dSq < nearestDSq) {
      nearestDSq = dSq;
      nearestIdx = i;
    }
    if (dSq <= maxRSq && !isBoundary[i]) {
      const distNorm = Math.sqrt(dSq) / Math.max(1e-6, maxR);
      const score = Math.min(3.5, ridgeScore[i]) * 1.2 - distNorm * 1.1;
      if (score > bestRidgeScore) {
        bestRidgeScore = score;
        bestRidgeIdx = i;
      }
    }
  }

  const chosen = (bestRidgeIdx !== -1 && ridgeScore[bestRidgeIdx] > 0.45) ? bestRidgeIdx : nearestIdx;
  if (chosen === -1) {
    return { point: candidatePt.clone(), normal: fallbackNorm.clone(), snappedToRidge: false };
  }

  const c3 = chosen * 3;
  return {
    point: new THREE.Vector3(positions[c3], positions[c3 + 1], positions[c3 + 2]),
    normal: new THREE.Vector3(normals[c3], normals[c3 + 1], normals[c3 + 2]),
    snappedToRidge: chosen === bestRidgeIdx
  };
}

/* --------------------------------------------------------------------------
   4. MULTI-SOURCE DIJKSTRA ROI & FIBONACCI INSERTION AXIS OPTIMIZER
   -------------------------------------------------------------------------- */

function computeMarginPlaneNormal(marginPts, fallbackDir) {
  const center = new THREE.Vector3();
  for (let i = 0; i < marginPts.length; i++) center.add(marginPts[i]);
  center.divideScalar(Math.max(1, marginPts.length));

  const n = new THREE.Vector3();
  const a = new THREE.Vector3();
  const b = new THREE.Vector3();
  const cr = new THREE.Vector3();
  for (let i = 0; i < marginPts.length; i++) {
    a.subVectors(marginPts[i], center);
    b.subVectors(marginPts[(i + 1) % marginPts.length], center);
    cr.crossVectors(a, b);
    n.add(cr);
  }
  if (n.lengthSq() < 1e-8) {
    n.copy(fallbackDir || new THREE.Vector3(0, 1, 0)).normalize();
  } else {
    n.normalize();
  }
  if (fallbackDir && n.dot(fallbackDir) < 0) n.negate();
  return { center, normal: n };
}

function generateFibonacciConeDirections(centerAxis, maxAngleRad, count) {
  const dirs = [centerAxis.clone().normalize()];
  const ref = Math.abs(centerAxis.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const u1 = new THREE.Vector3().crossVectors(ref, centerAxis).normalize();
  const u2 = new THREE.Vector3().crossVectors(centerAxis, u1).normalize();

  const goldenAngle = Math.PI * (3.0 - Math.sqrt(5.0));
  const minCos = Math.cos(maxAngleRad);

  for (let i = 1; i < count; i++) {
    const frac = i / Math.max(1, count - 1);
    const cosTheta = 1.0 - frac * (1.0 - minCos);
    const sinTheta = Math.sqrt(Math.max(0.0, 1.0 - cosTheta * cosTheta));
    const phi = i * goldenAngle;

    const d = centerAxis.clone()
      .multiplyScalar(cosTheta)
      .addScaledVector(u1, sinTheta * Math.cos(phi))
      .addScaledVector(u2, sinTheta * Math.sin(phi))
      .normalize();
    dirs.push(d);
  }
  return dirs;
}

/**
 * Multi-source Dijkstra geodesic distance from the margin loop vertices.
 */
function computeDijkstraDistanceFromMargin(roi, marginPts, maxDistMm = 7.0) {
  const { nV, positions, adjOffset, adjVerts, mmScale } = roi;
  const maxDist = maxDistMm * (mmScale || 1.0);
  const dist = new Float64Array(nV).fill(Infinity);

  // Min-heap (binary heap) for deterministic fast Dijkstra
  const heapV = [];
  const heapD = [];
  function push(v, d) {
    let idx = heapV.length;
    heapV.push(v);
    heapD.push(d);
    while (idx > 0) {
      const p = (idx - 1) >> 1;
      if (heapD[p] <= heapD[idx]) break;
      [heapV[p], heapV[idx]] = [heapV[idx], heapV[p]];
      [heapD[p], heapD[idx]] = [heapD[idx], heapD[p]];
      idx = p;
    }
  }
  function pop() {
    const topV = heapV[0];
    const topD = heapD[0];
    const lastV = heapV.pop();
    const lastD = heapD.pop();
    if (heapV.length > 0) {
      heapV[0] = lastV;
      heapD[0] = lastD;
      let i = 0;
      const len = heapV.length;
      while (true) {
        let l = i * 2 + 1, r = l + 1, sm = i;
        if (l < len && heapD[l] < heapD[sm]) sm = l;
        if (r < len && heapD[r] < heapD[sm]) sm = r;
        if (sm === i) break;
        [heapV[i], heapV[sm]] = [heapV[sm], heapV[i]];
        [heapD[i], heapD[sm]] = [heapD[sm], heapD[i]];
        i = sm;
      }
    }
    return [topV, topD];
  }

  // Seed nearest mesh vertex for every margin control point
  for (let m = 0; m < marginPts.length; m++) {
    const mp = marginPts[m];
    let bestV = 0;
    let bestD2 = Infinity;
    for (let i = 0; i < nV; i++) {
      const i3 = i * 3;
      const d2 = (positions[i3] - mp.x) ** 2 + (positions[i3 + 1] - mp.y) ** 2 + (positions[i3 + 2] - mp.z) ** 2;
      if (d2 < bestD2) { bestD2 = d2; bestV = i; }
    }
    if (dist[bestV] > 0) {
      dist[bestV] = 0;
      push(bestV, 0);
    }
  }

  while (heapV.length > 0) {
    const [u, du] = pop();
    if (du > dist[u] || du > maxDist) continue;
    const u3 = u * 3;
    const ux = positions[u3], uy = positions[u3 + 1], uz = positions[u3 + 2];

    for (let e = adjOffset[u]; e < adjOffset[u + 1]; e++) {
      const nb = adjVerts[e];
      const n3 = nb * 3;
      const w = Math.hypot(positions[n3] - ux, positions[n3 + 1] - uy, positions[n3 + 2] - uz);
      const nd = du + w;
      if (nd < dist[nb] && nd <= maxDist) {
        dist[nb] = nd;
        push(nb, nd);
      }
    }
  }

  return dist;
}

/**
 * Coarse-to-fine deterministic Fibonacci-hemisphere search minimizing undercut area
 * inside the Dijkstra prep ROI around the margin loop (DQ Dental CAD Phase 3 Task 9).
 */
export function suggestInsertionAxisFibonacci(roi, marginPts, cameraUpHint, draftAngleDeg = 2.0) {
  const { center, normal: baseNormal } = computeMarginPlaneNormal(marginPts, cameraUpHint);
  if (!roi || marginPts.length < 3) {
    return { axis: baseNormal, center, undercutAreaMm2: 0, tiltDeg: 0 };
  }

  const { nT, positions, indices, faceNormals, faceAreas, mmScale } = roi;
  const mm = mmScale || 1.0;
  const mm2Inv = 1.0 / (mm * mm);
  const sinDraft = Math.sin((draftAngleDeg * Math.PI) / 180);

  // Extract enclosed prep triangles within Dijkstra ball of the margin loop
  const dijkDist = computeDijkstraDistanceFromMargin(roi, marginPts, 6.5);
  const ref = Math.abs(baseNormal.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, baseNormal).normalize();
  const t2 = new THREE.Vector3().crossVectors(baseNormal, t1).normalize();
  const poly2D = marginPts.map(p => {
    const rel = p.clone().sub(center);
    return [rel.dot(t1), rel.dot(t2)];
  });

  const prepTriIndices = [];
  for (let t = 0; t < nT; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    if (!Number.isFinite(dijkDist[a]) && !Number.isFinite(dijkDist[b]) && !Number.isFinite(dijkDist[c])) continue;

    const cx = (positions[a * 3] + positions[b * 3] + positions[c * 3]) / 3 - center.x;
    const cy = (positions[a * 3 + 1] + positions[b * 3 + 1] + positions[c * 3 + 1]) / 3 - center.y;
    const cz = (positions[a * 3 + 2] + positions[b * 3 + 2] + positions[c * 3 + 2]) / 3 - center.z;

    const h = cx * baseNormal.x + cy * baseNormal.y + cz * baseNormal.z;
    if (h < -0.35 * mm) continue;

    const px = cx * t1.x + cy * t1.y + cz * t1.z;
    const py = cx * t2.x + cy * t2.y + cz * t2.z;
    if (pointInPolygon2D(px, py, poly2D)) {
      prepTriIndices.push(t);
    }
  }

  if (prepTriIndices.length < 8) {
    return { axis: baseNormal, center, undercutAreaMm2: 0, tiltDeg: 0 };
  }

  function scoreAxis(dir) {
    const dx = dir.x, dy = dir.y, dz = dir.z;
    let undercutArea = 0;
    let weightedPenalty = 0;
    for (let k = 0; k < prepTriIndices.length; k++) {
      const t = prepTriIndices[k];
      const dot = faceNormals[t * 3] * dx + faceNormals[t * 3 + 1] * dy + faceNormals[t * 3 + 2] * dz;
      if (dot < -sinDraft) {
        const areaMm2 = faceAreas[t] * mm2Inv;
        undercutArea += areaMm2;
        weightedPenalty += areaMm2 * (-dot);
      }
    }
    // Gentle deterministic tie-break toward margin plane normal (0.02 weight)
    const tiltPenalty = (1.0 - Math.max(-1, Math.min(1, dir.dot(baseNormal)))) * 0.08;
    return { objective: weightedPenalty + tiltPenalty, undercutAreaMm2: undercutArea };
  }

  // Stage 1: Coarse Fibonacci hemisphere search (64 directions, 32° half-cone)
  const coarseDirs = generateFibonacciConeDirections(baseNormal, (32 * Math.PI) / 180, 64);
  let bestDir = baseNormal.clone();
  let bestScore = scoreAxis(bestDir);

  for (let i = 0; i < coarseDirs.length; i++) {
    const sc = scoreAxis(coarseDirs[i]);
    if (sc.objective < bestScore.objective - 1e-9) {
      bestScore = sc;
      bestDir = coarseDirs[i];
    }
  }

  // Stage 2: Fine Fibonacci refinement (36 directions, 7° half-cone around coarse winner)
  const fineDirs = generateFibonacciConeDirections(bestDir, (7 * Math.PI) / 180, 36);
  for (let i = 0; i < fineDirs.length; i++) {
    const sc = scoreAxis(fineDirs[i]);
    if (sc.objective < bestScore.objective - 1e-9) {
      bestScore = sc;
      bestDir = fineDirs[i];
    }
  }

  const tiltDeg = (Math.acos(Math.max(-1, Math.min(1, bestDir.dot(baseNormal)))) * 180) / Math.PI;
  return {
    axis: bestDir.normalize(),
    center,
    undercutAreaMm2: bestScore.undercutAreaMm2,
    tiltDeg
  };
}

/* --------------------------------------------------------------------------
   5. UNDERCUT HEATMAP & VIRTUAL WAX BLOCKOUT PREVIEW + 6. PREP DIE EXTRACTION
   -------------------------------------------------------------------------- */

function pointInPolygon2D(px, py, poly) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const xi = poly[i][0], yi = poly[i][1];
    const xj = poly[j][0], yj = poly[j][1];
    const intersect = ((yi > py) !== (yj > py)) &&
      (px < ((xj - xi) * (py - yi)) / ((yj - yi) || 1e-12) + xi);
    if (intersect) inside = !inside;
  }
  return inside;
}

/**
 * Extracts the enclosed Prep Die submesh from the open full-arch scan AND builds
 * red undercut triangle geometry + virtual-wax blockout preview geometry along `axis`.
 */
export function extractPrepDieAndBlockout(roi, marginPts, axis, draftAngleDeg = 2.0) {
  if (!roi || marginPts.length < 3) return null;

  const { center } = computeMarginPlaneNormal(marginPts, axis);
  const dIns = axis.clone().normalize();
  const ref = Math.abs(dIns.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, dIns).normalize();
  const t2 = new THREE.Vector3().crossVectors(dIns, t1).normalize();

  const poly2D = marginPts.map(p => {
    const rel = p.clone().sub(center);
    return [rel.dot(t1), rel.dot(t2)];
  });

  const { nV, nT, positions, normals, indices, faceNormals, faceAreas, mmScale } = roi;
  const mm = mmScale || 1.0;
  const sinDraft = Math.sin((draftAngleDeg * Math.PI) / 180);

  // Pre-project all ROI vertices into (x, y, z) in insertion frame
  const vx2 = new Float64Array(nV);
  const vy2 = new Float64Array(nV);
  const vz = new Float64Array(nV);
  const insideMask = new Uint8Array(nV);

  let maxDieZ = -Infinity;
  let minDieZ = Infinity;

  for (let i = 0; i < nV; i++) {
    const rx = positions[i * 3] - center.x;
    const ry = positions[i * 3 + 1] - center.y;
    const rz = positions[i * 3 + 2] - center.z;
    const x = rx * t1.x + ry * t1.y + rz * t1.z;
    const y = rx * t2.x + ry * t2.y + rz * t2.z;
    const z = rx * dIns.x + ry * dIns.y + rz * dIns.z;
    vx2[i] = x; vy2[i] = y; vz[i] = z;

    if (z >= -0.65 * mm && pointInPolygon2D(x, y, poly2D)) {
      insideMask[i] = 1;
      if (z > maxDieZ) maxDieZ = z;
      if (z < minDieZ) minDieZ = z;
    }
  }

  // Build spatial horizon height grid (0.25mm cells) for virtual-wax blockout depth along `dIns`
  const horizonGrid = new Map();
  const cellRes = 0.25 * mm;
  for (let i = 0; i < nV; i++) {
    if (!insideMask[i]) continue;
    const gx = Math.round(vx2[i] / cellRes);
    const gy = Math.round(vy2[i] / cellRes);
    const key = `${gx},${gy}`;
    const prevZ = horizonGrid.get(key);
    if (prevZ === undefined || vz[i] > prevZ) horizonGrid.set(key, vz[i]);
  }

  const dieRemap = new Int32Array(nV).fill(-1);
  const diePos = [];
  const dieNorm = [];
  const dieIndices = [];
  const undercutPos = [];
  const blockoutPos = [];
  let undercutAreaMm2 = 0;
  const mm2Inv = 1.0 / (mm * mm);

  function addDieVert(origIdx) {
    let idx = dieRemap[origIdx];
    if (idx !== -1) return idx;
    idx = diePos.length / 3;
    dieRemap[origIdx] = idx;
    diePos.push(positions[origIdx * 3], positions[origIdx * 3 + 1], positions[origIdx * 3 + 2]);
    dieNorm.push(normals[origIdx * 3], normals[origIdx * 3 + 1], normals[origIdx * 3 + 2]);
    return idx;
  }

  for (let t = 0; t < nT; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    if (!insideMask[a] && !insideMask[b] && !insideMask[c]) continue;
    if ((insideMask[a] + insideMask[b] + insideMask[c]) < 2) continue;

    dieIndices.push(addDieVert(a), addDieVert(b), addDieVert(c));

    const dot = faceNormals[t * 3] * dIns.x + faceNormals[t * 3 + 1] * dIns.y + faceNormals[t * 3 + 2] * dIns.z;
    if (dot < -sinDraft) {
      undercutAreaMm2 += faceAreas[t] * mm2Inv;
      const triVerts = [a, b, c];
      for (let k = 0; k < 3; k++) {
        const vi = triVerts[k];
        const v3 = vi * 3;
        // Slightly offset along normal so red undercut overlay avoids Z-fighting
        undercutPos.push(
          positions[v3] + normals[v3] * 0.04 * mm,
          positions[v3 + 1] + normals[v3 + 1] * 0.04 * mm,
          positions[v3 + 2] + normals[v3 + 2] * 0.04 * mm
        );

        // Virtual Wax Blockout: project vertex upward along insertion axis to overhanging horizon
        const gx = Math.round(vx2[vi] / cellRes);
        const gy = Math.round(vy2[vi] / cellRes);
        const horizonZ = horizonGrid.get(`${gx},${gy}`);
        const lift = horizonZ !== undefined ? Math.max(0.08 * mm, horizonZ - vz[vi]) : 0.12 * mm;
        blockoutPos.push(
          positions[v3] + dIns.x * lift,
          positions[v3 + 1] + dIns.y * lift,
          positions[v3 + 2] + dIns.z * lift
        );
      }
    }
  }

  return {
    prepDie: {
      nV: diePos.length / 3,
      nT: dieIndices.length / 3,
      positions: new Float64Array(diePos),
      normals: new Float64Array(dieNorm),
      indices: new Uint32Array(dieIndices),
      center,
      axis: dIns,
      t1,
      t2,
      minZ: Number.isFinite(minDieZ) ? minDieZ : 0,
      maxZ: Number.isFinite(maxDieZ) ? maxDieZ : 2.0 * mm
    },
    undercutAreaMm2,
    undercutPositions: new Float32Array(undercutPos),
    blockoutPositions: new Float32Array(blockoutPos)
  };
}

/* --------------------------------------------------------------------------
   7. EXACT KABSCH RIGID ALIGNMENT & ICP REFINEMENT (Implant Scanbody Match)
   -------------------------------------------------------------------------- */

function jacobiEigen3x3(S) {
  // Symmetric 3x3 matrix S (row-major 9-element Float64Array) -> { values[3], vectors (3x3 cols) }
  const A = Float64Array.from(S);
  const V = new Float64Array([1, 0, 0, 0, 1, 0, 0, 0, 1]);

  for (let iter = 0; iter < 24; iter++) {
    let p = 0, q = 1, maxOff = Math.abs(A[1]);
    if (Math.abs(A[2]) > maxOff) { p = 0; q = 2; maxOff = Math.abs(A[2]); }
    if (Math.abs(A[5]) > maxOff) { p = 1; q = 2; maxOff = Math.abs(A[5]); }
    if (maxOff < 1e-13) break;

    const app = A[p * 3 + p], aqq = A[q * 3 + q], apq = A[p * 3 + q];
    const tau = (aqq - app) / (2.0 * apq);
    const t = tau >= 0 ? 1.0 / (tau + Math.sqrt(1.0 + tau * tau)) : -1.0 / (-tau + Math.sqrt(1.0 + tau * tau));
    const c = 1.0 / Math.sqrt(1.0 + t * t);
    const s = t * c;

    A[p * 3 + p] = app - t * apq;
    A[q * 3 + q] = aqq + t * apq;
    A[p * 3 + q] = A[q * 3 + p] = 0;

    for (let r = 0; r < 3; r++) {
      if (r !== p && r !== q) {
        const arp = A[r * 3 + p], arq = A[r * 3 + q];
        A[r * 3 + p] = A[p * 3 + r] = c * arp - s * arq;
        A[r * 3 + q] = A[q * 3 + r] = s * arp + c * arq;
      }
      const vrp = V[r * 3 + p], vrq = V[r * 3 + q];
      V[r * 3 + p] = c * vrp - s * vrq;
      V[r * 3 + q] = s * vrp + c * vrq;
    }
  }
  return { values: [A[0], A[4], A[8]], vectors: V };
}

/**
 * Exact Kabsch optimal rigid transform minimizing sum ||R * src[i] + t - dst[i]||^2.
 */
export function solveKabschRigid(srcPts, dstPts) {
  const n = Math.min(srcPts.length, dstPts.length);
  if (n < 3) {
    return { R: new THREE.Matrix3().identity(), t: new THREE.Vector3(), rmse: 0 };
  }

  let sx = 0, sy = 0, sz = 0, dx = 0, dy = 0, dz = 0;
  for (let i = 0; i < n; i++) {
    sx += srcPts[i].x; sy += srcPts[i].y; sz += srcPts[i].z;
    dx += dstPts[i].x; dy += dstPts[i].y; dz += dstPts[i].z;
  }
  sx /= n; sy /= n; sz /= n;
  dx /= n; dy /= n; dz /= n;

  // Cross-covariance H = sum (p_i - p_bar)(q_i - q_bar)^T
  const H = new Float64Array(9);
  for (let i = 0; i < n; i++) {
    const px = srcPts[i].x - sx, py = srcPts[i].y - sy, pz = srcPts[i].z - sz;
    const qx = dstPts[i].x - dx, qy = dstPts[i].y - dy, qz = dstPts[i].z - dz;
    H[0] += px * qx; H[1] += px * qy; H[2] += px * qz;
    H[3] += py * qx; H[4] += py * qy; H[5] += py * qz;
    H[6] += pz * qx; H[7] += pz * qy; H[8] += pz * qz;
  }

  // Compute S = H^T * H and its eigendecomposition for SVD H = U * Sigma * V^T
  const HtH = new Float64Array(9);
  for (let r = 0; r < 3; r++) {
    for (let c = 0; c < 3; c++) {
      HtH[r * 3 + c] = H[0 * 3 + r] * H[0 * 3 + c] + H[1 * 3 + r] * H[1 * 3 + c] + H[2 * 3 + r] * H[2 * 3 + c];
    }
  }
  const { values, vectors: V } = jacobiEigen3x3(HtH);

  // Order singular values descending
  const order = [0, 1, 2].sort((a, b) => values[b] - values[a]);
  const Vord = new Float64Array(9);
  const Uord = new Float64Array(9);
  const sig = [0, 0, 0];

  for (let col = 0; col < 3; col++) {
    const k = order[col];
    sig[col] = Math.sqrt(Math.max(0, values[k]));
    for (let r = 0; r < 3; r++) Vord[r * 3 + col] = V[r * 3 + k];
    if (sig[col] > 1e-10) {
      for (let r = 0; r < 3; r++) {
        Uord[r * 3 + col] = (H[r * 3 + 0] * Vord[0 * 3 + col] + H[r * 3 + 1] * Vord[1 * 3 + col] + H[r * 3 + 2] * Vord[2 * 3 + col]) / sig[col];
      }
    }
  }

  // Complete orthonormal basis if rank < 3
  if (sig[2] <= 1e-10) {
    Uord[0 * 3 + 2] = Uord[1 * 3 + 0] * Uord[2 * 3 + 1] - Uord[2 * 3 + 0] * Uord[1 * 3 + 1];
    Uord[1 * 3 + 2] = Uord[2 * 3 + 0] * Uord[0 * 3 + 1] - Uord[0 * 3 + 0] * Uord[2 * 3 + 1];
    Uord[2 * 3 + 2] = Uord[0 * 3 + 0] * Uord[1 * 3 + 1] - Uord[1 * 3 + 0] * Uord[0 * 3 + 1];
  }

  // R = V * U^T, ensuring det(R) = +1 (no mirror reflection)
  function mulVUt(flipLast) {
    const R = new Float64Array(9);
    const s2 = flipLast ? -1 : 1;
    for (let r = 0; r < 3; r++) {
      for (let c = 0; c < 3; c++) {
        R[r * 3 + c] =
          Vord[r * 3 + 0] * Uord[c * 3 + 0] +
          Vord[r * 3 + 1] * Uord[c * 3 + 1] +
          s2 * Vord[r * 3 + 2] * Uord[c * 3 + 2];
      }
    }
    return R;
  }

  let R = mulVUt(false);
  const det =
    R[0] * (R[4] * R[8] - R[5] * R[7]) -
    R[1] * (R[3] * R[8] - R[5] * R[6]) +
    R[2] * (R[3] * R[7] - R[4] * R[6]);
  if (det < 0) R = mulVUt(true);

  const Rmat = new THREE.Matrix3().set(
    R[0], R[1], R[2],
    R[3], R[4], R[5],
    R[6], R[7], R[8]
  );

  const tx = dx - (R[0] * sx + R[1] * sy + R[2] * sz);
  const ty = dy - (R[3] * sx + R[4] * sy + R[5] * sz);
  const tz = dz - (R[6] * sx + R[7] * sy + R[8] * sz);
  const tVec = new THREE.Vector3(tx, ty, tz);

  let errSq = 0;
  for (let i = 0; i < n; i++) {
    const p = srcPts[i].clone().applyMatrix3(Rmat).add(tVec);
    errSq += p.distanceToSquared(dstPts[i]);
  }
  return { R: Rmat, t: tVec, rmse: Math.sqrt(errSq / n) };
}

/**
 * Deterministic Iterative Closest Point (ICP) refinement for Implant Scanbody Matching.
 */
export function icpRefineScanbody(sourcePts, targetPts, maxIters = 15, tolMm = 1e-4, mmScale = 1.0) {
  const workSrc = sourcePts.map(p => p.clone());
  let totalR = new THREE.Matrix3().identity();
  let totalT = new THREE.Vector3();
  let prevRmse = Infinity;
  let finalRmse = 0;
  let iter = 0;

  for (iter = 0; iter < maxIters; iter++) {
    const matchedDst = new Array(workSrc.length);
    for (let i = 0; i < workSrc.length; i++) {
      const sp = workSrc[i];
      let bestIdx = 0;
      let bestD2 = Infinity;
      for (let j = 0; j < targetPts.length; j++) {
        const d2 = sp.distanceToSquared(targetPts[j]);
        if (d2 < bestD2) { bestD2 = d2; bestIdx = j; }
      }
      matchedDst[i] = targetPts[bestIdx];
    }

    const step = solveKabschRigid(workSrc, matchedDst);
    for (let i = 0; i < workSrc.length; i++) {
      workSrc[i].applyMatrix3(step.R).add(step.t);
    }

    // Compose transform: x' = step.R * (totalR * x + totalT) + step.t
    totalR = step.R.clone().multiply(totalR);
    totalT.applyMatrix3(step.R).add(step.t);
    finalRmse = step.rmse;

    if (Math.abs(prevRmse - finalRmse) < tolMm * mmScale) break;
    prevRmse = finalRmse;
  }

  const rmseMm = finalRmse / (mmScale || 1.0);
  return {
    R: totalR,
    t: totalT,
    rmseMm,
    rmseUm: rmseMm * 1000.0,
    iterations: iter + 1,
    passedSub10Um: rmseMm * 1000.0 <= 10.0
  };
}

/* --------------------------------------------------------------------------
   8. FLOAT64 DENSE LU SOLVER & BIHARMONIC RBF MORPHING (phi(r) = r)
   -------------------------------------------------------------------------- */

export function solveDenseLU(matrixFlat, rhs, n) {
  const A = Float64Array.from(matrixFlat);
  const b = Float64Array.from(rhs);

  for (let col = 0; col < n; col++) {
    let pivotRow = col;
    let maxAbs = Math.abs(A[col * n + col]);
    for (let r = col + 1; r < n; r++) {
      const v = Math.abs(A[r * n + col]);
      if (v > maxAbs) { maxAbs = v; pivotRow = r; }
    }
    if (maxAbs < 1e-14) return null;

    if (pivotRow !== col) {
      for (let k = col; k < n; k++) {
        const tmp = A[col * n + k];
        A[col * n + k] = A[pivotRow * n + k];
        A[pivotRow * n + k] = tmp;
      }
      const tb = b[col]; b[col] = b[pivotRow]; b[pivotRow] = tb;
    }

    const pivot = A[col * n + col];
    for (let r = col + 1; r < n; r++) {
      const factor = A[r * n + col] / pivot;
      if (factor === 0) continue;
      for (let k = col + 1; k < n; k++) {
        A[r * n + k] -= factor * A[col * n + k];
      }
      b[r] -= factor * b[col];
    }
  }

  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let sum = b[r];
    for (let k = r + 1; k < n; k++) sum -= A[r * n + k] * x[k];
    x[r] = sum / A[r * n + r];
  }
  return x;
}

/**
 * Fits a 3D biharmonic RBF displacement field (phi(r) = r + degree-1 polynomial)
 * matching DQ Dental CAD Phase 4 Task 6 (exact Float64 direct solve).
 */
export function fitBiharmonicRbf(controlPts, displacements, regularization = 1e-5) {
  const N = controlPts.length;
  if (N < 4) return null;
  const dim = N + 4;
  const M = new Float64Array(dim * dim);

  for (let i = 0; i < N; i++) {
    const pi = controlPts[i];
    M[i * dim + i] = regularization;
    for (let j = i + 1; j < N; j++) {
      const pj = controlPts[j];
      const r = Math.hypot(pi.x - pj.x, pi.y - pj.y, pi.z - pj.z);
      M[i * dim + j] = r;
      M[j * dim + i] = r;
    }
    M[i * dim + N] = 1.0; M[N * dim + i] = 1.0;
    M[i * dim + N + 1] = pi.x; M[(N + 1) * dim + i] = pi.x;
    M[i * dim + N + 2] = pi.y; M[(N + 2) * dim + i] = pi.y;
    M[i * dim + N + 3] = pi.z; M[(N + 3) * dim + i] = pi.z;
  }

  const rhsX = new Float64Array(dim);
  const rhsY = new Float64Array(dim);
  const rhsZ = new Float64Array(dim);
  for (let i = 0; i < N; i++) {
    rhsX[i] = displacements[i].x;
    rhsY[i] = displacements[i].y;
    rhsZ[i] = displacements[i].z;
  }

  const solX = solveDenseLU(M, rhsX, dim);
  const solY = solveDenseLU(M, rhsY, dim);
  const solZ = solveDenseLU(M, rhsZ, dim);
  if (!solX || !solY || !solZ) return null;

  return { centers: controlPts, N, solX, solY, solZ };
}

export function evaluateBiharmonicRbf(rbf, pt) {
  const { centers, N, solX, solY, solZ } = rbf;
  let dx = solX[N] + solX[N + 1] * pt.x + solX[N + 2] * pt.y + solX[N + 3] * pt.z;
  let dy = solY[N] + solY[N + 1] * pt.x + solY[N + 2] * pt.y + solY[N + 3] * pt.z;
  let dz = solZ[N] + solZ[N + 1] * pt.x + solZ[N + 2] * pt.y + solZ[N + 3] * pt.z;

  for (let i = 0; i < N; i++) {
    const c = centers[i];
    const r = Math.hypot(pt.x - c.x, pt.y - c.y, pt.z - c.z);
    dx += solX[i] * r;
    dy += solY[i] * r;
    dz += solZ[i] * r;
  }
  return new THREE.Vector3(dx, dy, dz);
}

/* --------------------------------------------------------------------------
   9. MESH QC GATES DIAGNOSTICS (Watertight, Manifold & Margin-Fit Deviation)
   -------------------------------------------------------------------------- */

export function runMeshQCGates(geometry, marginPts, mmScale = 1.0) {
  const pos = geometry?.attributes?.position;
  if (!pos || pos.count < 3) {
    return { watertight: false, manifold: false, openEdges: -1, nonManifoldEdges: -1, marginFitMaxUm: Infinity };
  }

  const idx = geometry.index;
  const nT = idx ? Math.floor(idx.count / 3) : Math.floor(pos.count / 3);
  const edgeCounts = new Map();

  for (let t = 0; t < nT; t++) {
    const a = idx ? idx.getX(t * 3) : t * 3;
    const b = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
    const c = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
    const pairs = [[a, b], [b, c], [c, a]];
    for (let k = 0; k < 3; k++) {
      const lo = Math.min(pairs[k][0], pairs[k][1]);
      const hi = Math.max(pairs[k][0], pairs[k][1]);
      const key = `${lo}_${hi}`;
      edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1);
    }
  }

  let openEdges = 0;
  let nonManifoldEdges = 0;
  edgeCounts.forEach((cnt) => {
    if (cnt === 1) openEdges++;
    else if (cnt > 2) nonManifoldEdges++;
  });

  // Margin-fit max Euclidean deviation (µm)
  let maxMarginDistMm = 0;
  if (marginPts && marginPts.length > 0) {
    const mm = mmScale || 1.0;
    for (let m = 0; m < marginPts.length; m++) {
      const mp = marginPts[m];
      let minD2 = Infinity;
      for (let i = 0; i < pos.count; i++) {
        const dx = pos.getX(i) - mp.x;
        const dy = pos.getY(i) - mp.y;
        const dz = pos.getZ(i) - mp.z;
        const d2 = dx * dx + dy * dy + dz * dz;
        if (d2 < minD2) minD2 = d2;
      }
      const dMm = Math.sqrt(minD2) / mm;
      if (dMm > maxMarginDistMm) maxMarginDistMm = dMm;
    }
  }

  return {
    watertight: openEdges === 0,
    manifold: nonManifoldEdges === 0,
    openEdges,
    nonManifoldEdges,
    marginFitMaxUm: maxMarginDistMm * 1000.0
  };
}
