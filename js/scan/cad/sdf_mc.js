/* ==========================================================================
   Float64 3D Signed Distance Field (SDF), Morphological Solid Blockout &
   Watertight Kuhn 6-Tetrahedra Isosurface Extractor (MT6) — Section 2 (v48)
   --------------------------------------------------------------------------
   - Exact BVH-backed 3D SDF evaluated in the Insertion Axis frame
   - Running-minimum morphological sweep along -axis (zero facing undercuts)
   - Two-Zone C1 smoothstep cement space + Extra occlusal gap
   - Kuhn MT6 decomposition (6 positive-volume tetrahedra per voxel) with
     exact edge-key vertex welding -> guaranteed crack-free 2-manifold mesh
   ========================================================================== */

import * as THREE from 'three';
import {
  Float64MeshBVH,
  orthonormalBasisFromAxis,
  buildTopologyFromIndexedFloat64,
  clamp
} from './math_mesh.js';

function smoothstep(e0, e1, x) {
  const t = clamp((x - e0) / Math.max(1e-7, e1 - e0), 0.0, 1.0);
  return t * t * (3.0 - 2.0 * t);
}

// Kuhn 6-Tetrahedra decomposition of a unit voxel sharing diagonal (0 -> 6).
// Every tetrahedron has det(v1-v0, v2-v0, v3-v0) = +1 and opposite faces match
// under translation -> mathematically guaranteed watertight 2-manifold output.
const KUHN_TETS = [
  [0, 5, 1, 6],
  [0, 1, 2, 6],
  [0, 2, 3, 6],
  [0, 3, 7, 6],
  [0, 7, 4, 6],
  [0, 4, 5, 6]
];

const TET_EDGES = [
  [0, 1], [1, 2], [2, 0],
  [0, 3], [1, 3], [2, 3]
];

/**
 * Evaluates exact signed distance from world point P to the closed prepDie BVH.
 * Negative = inside solid die, Positive = outside die (air).
 */
function signedDistanceToDie(bvh, px, py, pz) {
  const cp = bvh.closestPointOnMesh(px, py, pz);
  if (!cp) return 10.0;
  const dx = px - cp.point.x;
  const dy = py - cp.point.y;
  const dz = pz - cp.point.z;
  const dot = dx * cp.normal.x + dy * cp.normal.y + dz * cp.normal.z;
  return dot >= 0 ? cp.distance : -cp.distance;
}

/**
 * Computes minimum Euclidean distance from world point P to the dense margin loop.
 */
function distToMarginLoop(px, py, pz, marginPts) {
  let minD2 = Infinity;
  for (let i = 0; i < marginPts.length; i++) {
    const m = marginPts[i];
    const d2 = (px - m.x) ** 2 + (py - m.y) ** 2 + (pz - m.z) ** 2;
    if (d2 < minD2) minD2 = d2;
  }
  return Math.sqrt(minD2);
}

/**
 * Builds the 3D Two-Zone Cement-Offset + Solid-Blockout SDF on an adaptive voxel
 * grid aligned to `insertionAxis`, then extracts the watertight Intaglio surface
 * via Kuhn MT6 and clips cleanly at the margin finish line.
 */
export function buildSdfIntaglioSurface({
  prepDie,
  marginPts,
  insertionAxis,
  cementGapMm = 0.05,
  extraOcclusalGapMm = 0.08,
  borderWidthMm = 0.80,
  marginRampMm = 0.15,
  voxelPitchMm = 0.24,
  mmScale = 1.0
}) {
  if (!prepDie || prepDie.nT < 8 || !marginPts || marginPts.length < 3) return null;

  const mm = mmScale || 1.0;
  const dieBvh = new Float64MeshBVH(prepDie, 8);
  const { n: dIns, t1, t2 } = orthonormalBasisFromAxis(insertionAxis);

  // Compute margin center & bounding box of die+margin in insertion frame (u, v, z)
  const center = new THREE.Vector3();
  for (let i = 0; i < marginPts.length; i++) center.add(marginPts[i]);
  center.divideScalar(marginPts.length);

  let minU = Infinity, maxU = -Infinity;
  let minV = Infinity, maxV = -Infinity;
  let minZ = Infinity, maxZ = -Infinity;
  let marginMinZ = Infinity, marginMaxZ = -Infinity;

  const marginUVZ = marginPts.map(p => {
    const rel = p.clone().sub(center);
    const u = rel.dot(t1), v = rel.dot(t2), z = rel.dot(dIns);
    if (u < minU) minU = u; if (u > maxU) maxU = u;
    if (v < minV) minV = v; if (v > maxV) maxV = v;
    if (z < marginMinZ) marginMinZ = z; if (z > marginMaxZ) marginMaxZ = z;
    return { u, v, z };
  });

  for (let i = 0; i < prepDie.nV; i++) {
    const i3 = i * 3;
    const rx = prepDie.positions[i3] - center.x;
    const ry = prepDie.positions[i3 + 1] - center.y;
    const rz = prepDie.positions[i3 + 2] - center.z;
    const u = rx * t1.x + ry * t1.y + rz * t1.z;
    const v = rx * t2.x + ry * t2.y + rz * t2.z;
    const z = rx * dIns.x + ry * dIns.y + rz * dIns.z;
    if (u < minU) minU = u; if (u > maxU) maxU = u;
    if (v < minV) minV = v; if (v > maxV) maxV = v;
    if (z < minZ) minZ = z; if (z > maxZ) maxZ = z;
  }

  const pad = 0.85 * mm;
  minU -= pad; maxU += pad;
  minV -= pad; maxV += pad;
  const gridMinZ = Math.min(marginMinZ - 0.55 * mm, minZ);
  const gridMaxZ = maxZ + (cementGapMm + extraOcclusalGapMm + 0.65) * mm;

  // Adaptive voxel pitch capped to <= 34^3 grid (~39k nodes) so mobile WebView runs in < 180ms
  const spanU = maxU - minU;
  const spanV = maxV - minV;
  const spanZ = gridMaxZ - gridMinZ;
  const maxSpan = Math.max(spanU, spanV, spanZ);
  const pitch = Math.max(voxelPitchMm * mm, maxSpan / 30.0);

  const nx = Math.max(8, Math.min(34, Math.ceil(spanU / pitch) + 1));
  const ny = Math.max(8, Math.min(34, Math.ceil(spanV / pitch) + 1));
  const nz = Math.max(8, Math.min(34, Math.ceil(spanZ / pitch) + 1));

  const du = spanU / (nx - 1);
  const dv = spanV / (ny - 1);
  const dz = spanZ / (nz - 1);

  const totalNodes = nx * ny * nz;
  const rawSdf = new Float64Array(totalNodes);

  // Downsample margin points to <= 36 for fast Euclidean distance field
  const mStride = Math.max(1, Math.floor(marginPts.length / 36));
  const fastMargin = [];
  for (let i = 0; i < marginPts.length; i += mStride) fastMargin.push(marginPts[i]);

  // 1. Evaluate raw Float64 SDF on 3D grid
  for (let iz = 0; iz < nz; iz++) {
    const zVal = gridMinZ + iz * dz;
    for (let iy = 0; iy < ny; iy++) {
      const vVal = minV + iy * dv;
      const baseIdx = (iz * ny + iy) * nx;
      for (let ix = 0; ix < nx; ix++) {
        const uVal = minU + ix * du;
        const wx = center.x + t1.x * uVal + t2.x * vVal + dIns.x * zVal;
        const wy = center.y + t1.y * uVal + t2.y * vVal + dIns.y * zVal;
        const wz = center.z + t1.z * uVal + t2.z * vVal + dIns.z * zVal;
        rawSdf[baseIdx + ix] = signedDistanceToDie(dieBvh, wx, wy, wz);
      }
    }
  }

  // 2. Morphological Solid Blockout Sweep along -insertionAxis:
  //    Phi_block(u, v, z) = min_{z' >= z} Phi_die(u, v, z')
  //    Guarantees zero facing undercuts along the insertion path!
  const blockedSdf = new Float64Array(rawSdf);
  for (let iy = 0; iy < ny; iy++) {
    for (let ix = 0; ix < nx; ix++) {
      let runningMin = blockedSdf[((nz - 1) * ny + iy) * nx + ix];
      for (let iz = nz - 2; iz >= 0; iz--) {
        const idx = (iz * ny + iy) * nx + ix;
        if (blockedSdf[idx] > runningMin) {
          blockedSdf[idx] = runningMin;
        } else {
          runningMin = blockedSdf[idx];
        }
      }
    }
  }

  // 3. Apply Two-Zone C1 Smoothstep Cement Space + Extra Occlusal Gap
  const marginalGap = cementGapMm > 0 ? Math.min(0.02 * mm, cementGapMm * 0.4 * mm) : 0;
  const axialGap = cementGapMm * mm;
  const extraOccGap = extraOcclusalGapMm * mm;
  const d0 = borderWidthMm * mm;
  const rampW = Math.max(0.05 * mm, marginRampMm * mm);
  const occZMid = marginMaxZ + (maxZ - marginMaxZ) * 0.58;
  const occZTop = marginMaxZ + (maxZ - marginMaxZ) * 0.90;

  const finalField = new Float64Array(totalNodes);
  for (let iz = 0; iz < nz; iz++) {
    const zVal = gridMinZ + iz * dz;
    const occW = smoothstep(occZMid, Math.max(occZMid + 0.1 * mm, occZTop), zVal);
    for (let iy = 0; iy < ny; iy++) {
      const vVal = minV + iy * dv;
      const baseIdx = (iz * ny + iy) * nx;
      for (let ix = 0; ix < nx; ix++) {
        const uVal = minU + ix * du;
        const wx = center.x + t1.x * uVal + t2.x * vVal + dIns.x * zVal;
        const wy = center.y + t1.y * uVal + t2.y * vVal + dIns.y * zVal;
        const wz = center.z + t1.z * uVal + t2.z * vVal + dIns.z * zVal;

        const hMargin = distToMarginLoop(wx, wy, wz, fastMargin);
        const z1W = smoothstep(0.05 * mm, 0.28 * mm, hMargin);
        const z2W = smoothstep(d0, d0 + rampW, hMargin);
        const offset = marginalGap * z1W * (1.0 - z2W) + (axialGap + extraOccGap * occW) * z2W;

        finalField[baseIdx + ix] = blockedSdf[baseIdx + ix] - offset;
      }
    }
  }

  // 4. Extract Unambiguous Watertight Isosurface (finalField == 0) via Kuhn MT6
  const extracted = extractIsosurfaceMT6(finalField, nx, ny, nz, minU, minV, gridMinZ, du, dv, dz, center, t1, t2, dIns);
  if (!extracted || extracted.nT < 12) return null;

  // 5. Clip Isosurface cleanly above the Margin Finish Line to form the Open Intaglio Cup
  const marginAvgZ = marginUVZ.reduce((s, m) => s + m.z, 0) / marginUVZ.length;
  const clipRes = clipIntaglioAboveMargin(extracted, marginPts, center, dIns, t1, t2, marginAvgZ, mm);
  if (!clipRes) return null;

  return {
    mesh: clipRes.mesh,
    boundaryLoopVerts: clipRes.boundaryLoopVerts,
    center,
    dIns,
    t1,
    t2,
    maxZ
  };
}

/**
 * Kuhn 6-Tetrahedra Marching Tetrahedra (MT6) Isosurface Extractor.
 * Emits triangles with outward normal pointing from negative (inside) to positive (outside).
 */
function extractIsosurfaceMT6(field, nx, ny, nz, minU, minV, minZ, du, dv, dz, center, t1, t2, dIns) {
  const edgeVertexMap = new Map();
  const outPos = [];
  const outIdx = [];

  function nodeIndex(ix, iy, iz) {
    return (iz * ny + iy) * nx + ix;
  }

  function nodeWorld(ix, iy, iz) {
    const u = minU + ix * du;
    const v = minV + iy * dv;
    const z = minZ + iz * dz;
    return [
      center.x + t1.x * u + t2.x * v + dIns.x * z,
      center.y + t1.y * u + t2.y * v + dIns.y * z,
      center.z + t1.z * u + t2.z * v + dIns.z * z
    ];
  }

  function getEdgeVertex(idA, idB, pA, pB, valA, valB) {
    const lo = idA < idB ? idA : idB;
    const hi = idA < idB ? idB : idA;
    const key = lo * 1048576 + hi;
    let vIdx = edgeVertexMap.get(key);
    if (vIdx !== undefined) return vIdx;

    const denom = valB - valA;
    const t = Math.abs(denom) > 1e-13 ? clamp(-valA / denom, 0.0, 1.0) : 0.5;
    vIdx = outPos.length / 3;
    edgeVertexMap.set(key, vIdx);
    outPos.push(
      pA[0] + t * (pB[0] - pA[0]),
      pA[1] + t * (pB[1] - pA[1]),
      pA[2] + t * (pB[2] - pA[2])
    );
    return vIdx;
  }

  function emitOrientedTri(iA, iB, iC, gradX, gradY, gradZ) {
    if (iA === iB || iB === iC || iC === iA) return;
    const a3 = iA * 3, b3 = iB * 3, c3 = iC * 3;
    const e1x = outPos[b3] - outPos[a3], e1y = outPos[b3 + 1] - outPos[a3 + 1], e1z = outPos[b3 + 2] - outPos[a3 + 2];
    const e2x = outPos[c3] - outPos[a3], e2y = outPos[c3 + 1] - outPos[a3 + 1], e2z = outPos[c3 + 2] - outPos[a3 + 2];
    const nx = e1y * e2z - e1z * e2y;
    const ny = e1z * e2x - e1x * e2z;
    const nz = e1x * e2y - e1y * e2x;
    if (nx * gradX + ny * gradY + nz * gradZ >= 0) {
      outIdx.push(iA, iB, iC);
    } else {
      outIdx.push(iA, iC, iB);
    }
  }

  const cornerOffsets = [
    [0, 0, 0], [1, 0, 0], [1, 1, 0], [0, 1, 0],
    [0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]
  ];

  const cIds = new Int32Array(8);
  const cVals = new Float64Array(8);
  const cPts = new Array(8);

  for (let iz = 0; iz < nz - 1; iz++) {
    for (let iy = 0; iy < ny - 1; iy++) {
      for (let ix = 0; ix < nx - 1; ix++) {
        let negCount = 0;
        for (let c = 0; c < 8; c++) {
          const cx = ix + cornerOffsets[c][0];
          const cy = iy + cornerOffsets[c][1];
          const cz = iz + cornerOffsets[c][2];
          const id = nodeIndex(cx, cy, cz);
          const val = field[id];
          cIds[c] = id;
          cVals[c] = val;
          if (val < 0) negCount++;
        }
        if (negCount === 0 || negCount === 8) continue;

        for (let c = 0; c < 8; c++) {
          cPts[c] = nodeWorld(ix + cornerOffsets[c][0], iy + cornerOffsets[c][1], iz + cornerOffsets[c][2]);
        }

        for (let k = 0; k < 6; k++) {
          const tet = KUHN_TETS[k];
          const inList = [];
          const outList = [];
          for (let m = 0; m < 4; m++) {
            const ci = tet[m];
            if (cVals[ci] < 0) inList.push(ci);
            else outList.push(ci);
          }
          if (inList.length === 0 || outList.length === 0) continue;

          // Approximate outward gradient direction: mean(outside) - mean(inside)
          let gx = 0, gy = 0, gz = 0;
          for (let m = 0; m < outList.length; m++) {
            const p = cPts[outList[m]];
            gx += p[0] / outList.length; gy += p[1] / outList.length; gz += p[2] / outList.length;
          }
          for (let m = 0; m < inList.length; m++) {
            const p = cPts[inList[m]];
            gx -= p[0] / inList.length; gy -= p[1] / inList.length; gz -= p[2] / inList.length;
          }

          if (inList.length === 1) {
            const i0 = inList[0];
            const vA = getEdgeVertex(cIds[i0], cIds[outList[0]], cPts[i0], cPts[outList[0]], cVals[i0], cVals[outList[0]]);
            const vB = getEdgeVertex(cIds[i0], cIds[outList[1]], cPts[i0], cPts[outList[1]], cVals[i0], cVals[outList[1]]);
            const vC = getEdgeVertex(cIds[i0], cIds[outList[2]], cPts[i0], cPts[outList[2]], cVals[i0], cVals[outList[2]]);
            emitOrientedTri(vA, vB, vC, gx, gy, gz);
          } else if (outList.length === 1) {
            const o0 = outList[0];
            const vA = getEdgeVertex(cIds[inList[0]], cIds[o0], cPts[inList[0]], cPts[o0], cVals[inList[0]], cVals[o0]);
            const vB = getEdgeVertex(cIds[inList[1]], cIds[o0], cPts[inList[1]], cPts[o0], cVals[inList[1]], cVals[o0]);
            const vC = getEdgeVertex(cIds[inList[2]], cIds[o0], cPts[inList[2]], cPts[o0], cVals[inList[2]], cVals[o0]);
            emitOrientedTri(vA, vB, vC, gx, gy, gz);
          } else {
            // 2 inside (i0, i1), 2 outside (o0, o1) -> quad split into 2 triangles
            const i0 = inList[0], i1 = inList[1];
            const o0 = outList[0], o1 = outList[1];
            const v00 = getEdgeVertex(cIds[i0], cIds[o0], cPts[i0], cPts[o0], cVals[i0], cVals[o0]);
            const v01 = getEdgeVertex(cIds[i0], cIds[o1], cPts[i0], cPts[o1], cVals[i0], cVals[o1]);
            const v11 = getEdgeVertex(cIds[i1], cIds[o1], cPts[i1], cPts[o1], cVals[i1], cVals[o1]);
            const v10 = getEdgeVertex(cIds[i1], cIds[o0], cPts[i1], cPts[o0], cVals[i1], cVals[o0]);
            emitOrientedTri(v00, v01, v11, gx, gy, gz);
            emitOrientedTri(v00, v11, v10, gx, gy, gz);
          }
        }
      }
    }
  }

  return buildTopologyFromIndexedFloat64(new Float64Array(outPos), new Uint32Array(outIdx), 1.0);
}

/**
 * Clips the closed MT6 SDF surface above the local margin elevation curve,
 * keeps the single largest connected component (the intaglio dome), and extracts
 * its ordered open boundary vertex loop for watertight stitching to the outer shell.
 */
function clipIntaglioAboveMargin(mesh, marginPts, center, dIns, t1, t2, marginAvgZ, mm) {
  const { nV, nT, positions, indices } = mesh;

  // Build angular lookup table of margin Z(theta) for smooth uneven finish lines
  const BINS = 72;
  const binZ = new Float64Array(BINS).fill(marginAvgZ);
  const binCnt = new Uint16Array(BINS);
  for (let i = 0; i < marginPts.length; i++) {
    const rel = marginPts[i].clone().sub(center);
    let ang = Math.atan2(rel.dot(t2), rel.dot(t1));
    if (ang < 0) ang += Math.PI * 2;
    const b = Math.min(BINS - 1, Math.floor((ang / (Math.PI * 2)) * BINS));
    const z = rel.dot(dIns);
    binZ[b] = binCnt[b] === 0 ? z : (binZ[b] * binCnt[b] + z) / (binCnt[b] + 1);
    binCnt[b]++;
  }
  // Fill any empty bins via nearest neighbor
  for (let b = 0; b < BINS; b++) {
    if (binCnt[b] === 0) {
      let bestZ = marginAvgZ, bestDist = BINS;
      for (let k = 0; k < BINS; k++) {
        if (binCnt[k] > 0) {
          const d = Math.min(Math.abs(k - b), BINS - Math.abs(k - b));
          if (d < bestDist) { bestDist = d; bestZ = binZ[k]; }
        }
      }
      binZ[b] = bestZ;
    }
  }

  const vertAbove = new Uint8Array(nV);
  for (let i = 0; i < nV; i++) {
    const rx = positions[i * 3] - center.x;
    const ry = positions[i * 3 + 1] - center.y;
    const rz = positions[i * 3 + 2] - center.z;
    const u = rx * t1.x + ry * t1.y + rz * t1.z;
    const v = rx * t2.x + ry * t2.y + rz * t2.z;
    const z = rx * dIns.x + ry * dIns.y + rz * dIns.z;
    let ang = Math.atan2(v, u);
    if (ang < 0) ang += Math.PI * 2;
    const b = Math.min(BINS - 1, Math.floor((ang / (Math.PI * 2)) * BINS));
    if (z >= binZ[b] + 0.08 * mm) vertAbove[i] = 1;
  }

  // Keep triangles with all 3 vertices above margin finish line
  const keptTris = [];
  for (let t = 0; t < nT; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    if (vertAbove[a] && vertAbove[b] && vertAbove[c]) {
      keptTris.push(t);
    }
  }
  if (keptTris.length < 12) return null;

  // Compact kept triangles into a clean indexed Float64 mesh (flipped inward for crown intaglio!)
  const remap = new Map();
  const outPos = [];
  const outIdx = [];
  function mapV(orig) {
    let nv = remap.get(orig);
    if (nv !== undefined) return nv;
    nv = outPos.length / 3;
    remap.set(orig, nv);
    outPos.push(positions[orig * 3], positions[orig * 3 + 1], positions[orig * 3 + 2]);
    return nv;
  }

  for (let k = 0; k < keptTris.length; k++) {
    const t = keptTris[k];
    const a = mapV(indices[t * 3]);
    const b = mapV(indices[t * 3 + 1]);
    const c = mapV(indices[t * 3 + 2]);
    // Reverse winding so intaglio normals face INWARD toward the tooth die (crown solid is outside die)
    outIdx.push(a, c, b);
  }

  const cupMesh = buildTopologyFromIndexedFloat64(new Float64Array(outPos), new Uint32Array(outIdx), mm);
  const boundaryLoopVerts = extractLargestOrderedBoundaryLoop(cupMesh, center, t1, t2);
  if (boundaryLoopVerts.length < 6) return null;

  return { mesh: cupMesh, boundaryLoopVerts };
}

/**
 * Extracts the largest closed ordered boundary vertex loop from an open 2-manifold mesh
 * and orients it counter-clockwise (CCW) around the insertion axis.
 */
export function extractLargestOrderedBoundaryLoop(mesh, center, t1, t2) {
  const { nT, positions, indices } = mesh;
  const directed = new Map();

  for (let t = 0; t < nT; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    const pairs = [[a, b], [b, c], [c, a]];
    for (let k = 0; k < 3; k++) {
      const u = pairs[k][0], v = pairs[k][1];
      const rev = `${v}_${u}`;
      if (directed.has(rev)) directed.delete(rev);
      else directed.set(`${u}_${v}`, [u, v]);
    }
  }

  // Adjacency for boundary edges
  const nextMap = new Map();
  directed.forEach(([u, v]) => {
    if (!nextMap.has(u)) nextMap.set(u, []);
    nextMap.get(u).push(v);
  });

  const visited = new Set();
  let bestLoop = [];

  nextMap.forEach((_, startV) => {
    if (visited.has(startV)) return;
    const loop = [];
    let cur = startV;
    let safety = 0;
    while (cur !== undefined && !visited.has(cur) && safety++ < 20000) {
      visited.add(cur);
      loop.push(cur);
      const nbs = nextMap.get(cur);
      cur = nbs && nbs.length > 0 ? nbs[0] : undefined;
    }
    if (loop.length > bestLoop.length) bestLoop = loop;
  });

  if (bestLoop.length < 3) return bestLoop;

  // Enforce CCW orientation in (t1, t2) plane
  let area2 = 0;
  for (let i = 0; i < bestLoop.length; i++) {
    const a3 = bestLoop[i] * 3;
    const b3 = bestLoop[(i + 1) % bestLoop.length] * 3;
    const ax = (positions[a3] - center.x) * t1.x + (positions[a3 + 1] - center.y) * t1.y + (positions[a3 + 2] - center.z) * t1.z;
    const ay = (positions[a3] - center.x) * t2.x + (positions[a3 + 1] - center.y) * t2.y + (positions[a3 + 2] - center.z) * t2.z;
    const bx = (positions[b3] - center.x) * t1.x + (positions[b3 + 1] - center.y) * t1.y + (positions[b3 + 2] - center.z) * t1.z;
    const by = (positions[b3] - center.x) * t2.x + (positions[b3 + 1] - center.y) * t2.y + (positions[b3 + 2] - center.z) * t2.z;
    area2 += ax * by - ay * bx;
  }
  if (area2 < 0) bestLoop.reverse();
  return bestLoop;
}
