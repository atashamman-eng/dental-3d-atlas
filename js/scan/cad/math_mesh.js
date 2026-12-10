/* ==========================================================================
   Float64 Geometry Kernel — Welded Half-Edge/CSR Mesh, Exact BVH,
   Meyer-Desbrun Curvature, Weingarten Ridge Tensor & Geodesic Dijkstra
   (Section 1 — v47)
   ========================================================================== */

import * as THREE from 'three';

export const CAD_KERNEL_VERSION = '1.0.0-sec1-v47';
export const GOLDEN_ANGLE_RAD = Math.PI * (3.0 - Math.sqrt(5.0));

/* --------------------------------------------------------------------------
   1. DETERMINISTIC MATH HELPERS & LINEAR ALGEBRA (Float64)
   -------------------------------------------------------------------------- */

export function clamp(x, lo, hi) {
  return x < lo ? lo : (x > hi ? hi : x);
}

export function orthonormalBasisFromAxis(axis) {
  const n = axis.clone().normalize();
  const ref = Math.abs(n.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, n).normalize();
  const t2 = new THREE.Vector3().crossVectors(n, t1).normalize();
  return { n, t1, t2 };
}

/**
 * Exact 3x3 linear solve (Gaussian elimination with partial pivoting, Float64).
 */
export function solve3x3(A, b) {
  const m = [
    [A[0], A[1], A[2], b[0]],
    [A[3], A[4], A[5], b[1]],
    [A[6], A[7], A[8], b[2]]
  ];
  for (let col = 0; col < 3; col++) {
    let piv = col;
    let maxV = Math.abs(m[col][col]);
    for (let r = col + 1; r < 3; r++) {
      const v = Math.abs(m[r][col]);
      if (v > maxV) { maxV = v; piv = r; }
    }
    if (maxV < 1e-13) return null;
    if (piv !== col) {
      const tmp = m[col]; m[col] = m[piv]; m[piv] = tmp;
    }
    const pVal = m[col][col];
    for (let r = col + 1; r < 3; r++) {
      const f = m[r][col] / pVal;
      for (let k = col; k < 4; k++) m[r][k] -= f * m[col][k];
    }
  }
  const x2 = m[2][3] / m[2][2];
  const x1 = (m[1][3] - m[1][2] * x2) / m[1][1];
  const x0 = (m[0][3] - m[0][1] * x1 - m[0][2] * x2) / m[0][0];
  return [x0, x1, x2];
}

/* --------------------------------------------------------------------------
   2. WELDED FLOAT64 SUBMESH EXTRACTION & CSR TOPOLOGY GRAPH
   -------------------------------------------------------------------------- */

/**
 * Extracts a topologically welded Float64 submesh within `radiusMm` of `seedPoint`
 * (or the full mesh if `radiusMm <= 0`) with angle-weighted vertex normals,
 * CSR vertex-face & vertex-vertex adjacency, boundary detection, and edge degree.
 */
export function extractWeldedFloat64Mesh(threeMesh, seedPoint, radiusMm, mmScale = 1.0) {
  threeMesh.updateMatrixWorld(true);
  const geo = threeMesh.geometry;
  const posAttr = geo?.attributes?.position;
  if (!posAttr || posAttr.count < 3) return null;

  const rawPos = posAttr.array;
  const totalVerts = posAttr.count;
  const useRadius = radiusMm > 0 && seedPoint;
  const inRadius = useRadius ? new Uint8Array(totalVerts) : null;

  if (useRadius) {
    const rWorld = radiusMm * mmScale;
    const rSq = rWorld * rWorld;
    const invWorld = threeMesh.matrixWorld.clone().invert();
    const localSeed = seedPoint.clone().applyMatrix4(invWorld);
    const sx = localSeed.x, sy = localSeed.y, sz = localSeed.z;

    let insideCount = 0;
    for (let i = 0; i < totalVerts; i++) {
      const i3 = i * 3;
      const dx = rawPos[i3] - sx;
      const dy = rawPos[i3 + 1] - sy;
      const dz = rawPos[i3 + 2] - sz;
      if (dx * dx + dy * dy + dz * dz <= rSq) {
        inRadius[i] = 1;
        insideCount++;
      }
    }
    if (insideCount < 12) return null;
  }

  // Spatial quantization welding at 0.1 µm (1e-4 mm) to weld unindexed STL triangles cleanly
  const weldInv = 10000.0 / (mmScale || 1.0);
  const weldMap = new Map();
  const rawToWelded = new Int32Array(totalVerts).fill(-1);
  const weldedCoords = [];
  const vTemp = new THREE.Vector3();

  function getOrCreateWelded(origIdx) {
    let wIdx = rawToWelded[origIdx];
    if (wIdx !== -1) return wIdx;
    const i3 = origIdx * 3;
    vTemp.set(rawPos[i3], rawPos[i3 + 1], rawPos[i3 + 2]).applyMatrix4(threeMesh.matrixWorld);
    const qx = Math.round(vTemp.x * weldInv);
    const qy = Math.round(vTemp.y * weldInv);
    const qz = Math.round(vTemp.z * weldInv);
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
  const triList = [];

  for (let t = 0; t < triTotal; t++) {
    const o0 = indexAttr ? indexAttr.getX(t * 3) : t * 3;
    const o1 = indexAttr ? indexAttr.getX(t * 3 + 1) : t * 3 + 1;
    const o2 = indexAttr ? indexAttr.getX(t * 3 + 2) : t * 3 + 2;
    if (useRadius && (!inRadius[o0] || !inRadius[o1] || !inRadius[o2])) continue;

    const a = getOrCreateWelded(o0);
    const b = getOrCreateWelded(o1);
    const c = getOrCreateWelded(o2);
    if (a === b || b === c || c === a) continue;
    triList.push(a, b, c);
  }

  const nV = weldedCoords.length / 3;
  const nT = triList.length / 3;
  if (nV < 12 || nT < 8) return null;

  return buildTopologyFromIndexedFloat64(new Float64Array(weldedCoords), new Uint32Array(triList), mmScale);
}

/**
 * Builds full CSR adjacency, angle-weighted Float64 normals, face normals/areas,
 * and boundary/non-manifold flags from Float64 positions + Uint32 indices.
 */
export function buildTopologyFromIndexedFloat64(positions, indices, mmScale = 1.0) {
  const nV = positions.length / 3;
  const nT = indices.length / 3;
  const normals = new Float64Array(nV * 3);
  const faceNormals = new Float64Array(nT * 3);
  const faceAreas = new Float64Array(nT);
  const vTriCounts = new Uint32Array(nV);

  function cornerAngle(ux, uy, uz, vx, vy, vz) {
    const lu = Math.hypot(ux, uy, uz);
    const lv = Math.hypot(vx, vy, vz);
    if (lu < 1e-13 || lv < 1e-13) return 0;
    return Math.acos(clamp((ux * vx + uy * vy + uz * vz) / (lu * lv), -1.0, 1.0));
  }

  for (let t = 0; t < nT; t++) {
    const a = indices[t * 3];
    const b = indices[t * 3 + 1];
    const c = indices[t * 3 + 2];
    vTriCounts[a]++; vTriCounts[b]++; vTriCounts[c]++;

    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const bx = positions[b * 3], by = positions[b * 3 + 1], bz = positions[b * 3 + 2];
    const cx = positions[c * 3], cy = positions[c * 3 + 1], cz = positions[c * 3 + 2];

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const bcx = cx - bx, bcy = cy - by, bcz = cz - bz;

    const nx = aby * acz - abz * acy;
    const ny = abz * acx - abx * acz;
    const nz = abx * acy - aby * acx;
    const len = Math.hypot(nx, ny, nz);
    faceAreas[t] = 0.5 * len;

    if (len > 1e-13) {
      const fnx = nx / len, fny = ny / len, fnz = nz / len;
      faceNormals[t * 3] = fnx;
      faceNormals[t * 3 + 1] = fny;
      faceNormals[t * 3 + 2] = fnz;

      // Angle-weighted vertex normals (Thürmer & Wüthrich) — accurate on uneven scan triangles
      const angA = cornerAngle(abx, aby, abz, acx, acy, acz);
      const angB = cornerAngle(-abx, -aby, -abz, bcx, bcy, bcz);
      const angC = cornerAngle(-acx, -acy, -acz, -bcx, -bcy, -bcz);

      normals[a * 3] += fnx * angA; normals[a * 3 + 1] += fny * angA; normals[a * 3 + 2] += fnz * angA;
      normals[b * 3] += fnx * angB; normals[b * 3 + 1] += fny * angB; normals[b * 3 + 2] += fnz * angB;
      normals[c * 3] += fnx * angC; normals[c * 3 + 1] += fny * angC; normals[c * 3 + 2] += fnz * angC;
    }
  }

  for (let i = 0; i < nV; i++) {
    const i3 = i * 3;
    const l = Math.hypot(normals[i3], normals[i3 + 1], normals[i3 + 2]);
    if (l > 1e-13) {
      normals[i3] /= l; normals[i3 + 1] /= l; normals[i3 + 2] /= l;
    } else {
      normals[i3 + 1] = 1.0;
    }
  }

  // CSR Vertex -> Faces
  const vTrisOffset = new Uint32Array(nV + 1);
  for (let i = 0; i < nV; i++) vTrisOffset[i + 1] = vTrisOffset[i] + vTriCounts[i];
  const vTris = new Uint32Array(vTrisOffset[nV]);
  const vTriCur = new Uint32Array(nV);
  for (let t = 0; t < nT; t++) {
    for (let k = 0; k < 3; k++) {
      const v = indices[t * 3 + k];
      vTris[vTrisOffset[v] + vTriCur[v]++] = t;
    }
  }

  // CSR Vertex -> Unique 1-Ring Neighbors + Edge Degree (Boundary & Non-Manifold check)
  const adjSets = Array.from({ length: nV }, () => new Set());
  const edgeUseCount = new Map();
  const isBoundary = new Uint8Array(nV);
  let openEdgeCount = 0;
  let nonManifoldEdgeCount = 0;

  for (let t = 0; t < nT; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    const pairs = [[a, b], [b, c], [c, a]];
    for (let k = 0; k < 3; k++) {
      const u = pairs[k][0], v = pairs[k][1];
      adjSets[u].add(v);
      adjSets[v].add(u);
      const lo = u < v ? u : v;
      const hi = u < v ? v : u;
      const eKey = lo * 4294967296 + hi;
      edgeUseCount.set(eKey, (edgeUseCount.get(eKey) || 0) + 1);
    }
  }

  edgeUseCount.forEach((cnt, eKey) => {
    if (cnt === 1) {
      openEdgeCount++;
      const hi = eKey % 4294967296;
      const lo = (eKey - hi) / 4294967296;
      if (lo >= 0 && lo < nV) isBoundary[lo] = 1;
      if (hi >= 0 && hi < nV) isBoundary[hi] = 1;
    } else if (cnt > 2) {
      nonManifoldEdgeCount++;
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
    openEdgeCount,
    nonManifoldEdgeCount,
    mmScale
  };
}

/* --------------------------------------------------------------------------
   3. EXACT FLOAT64 BVH (Ray-Triangle Möller–Trumbore & Closest Point on Mesh)
   -------------------------------------------------------------------------- */

export class Float64MeshBVH {
  constructor(mesh, leafSize = 8) {
    this.mesh = mesh;
    this.leafSize = leafSize;
    this.nT = mesh.nT;
    this.triOrder = new Uint32Array(this.nT);
    this.triBounds = new Float64Array(this.nT * 6);
    this.triCentroids = new Float64Array(this.nT * 3);

    const pos = mesh.positions;
    const idx = mesh.indices;

    for (let t = 0; t < this.nT; t++) {
      this.triOrder[t] = t;
      const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
      const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
      const bx = pos[b], by = pos[b + 1], bz = pos[b + 2];
      const cx = pos[c], cy = pos[c + 1], cz = pos[c + 2];

      const t6 = t * 6;
      this.triBounds[t6]     = Math.min(ax, bx, cx);
      this.triBounds[t6 + 1] = Math.min(ay, by, cy);
      this.triBounds[t6 + 2] = Math.min(az, bz, cz);
      this.triBounds[t6 + 3] = Math.max(ax, bx, cx);
      this.triBounds[t6 + 4] = Math.max(ay, by, cy);
      this.triBounds[t6 + 5] = Math.max(az, bz, cz);

      const t3 = t * 3;
      this.triCentroids[t3]     = (ax + bx + cx) / 3.0;
      this.triCentroids[t3 + 1] = (ay + by + cy) / 3.0;
      this.triCentroids[t3 + 2] = (az + bz + cz) / 3.0;
    }

    this.nodes = [];
    if (this.nT > 0) {
      this._buildNode(0, this.nT);
    }
  }

  _buildNode(start, end) {
    const nodeIdx = this.nodes.length;
    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
    let cMinX = Infinity, cMinY = Infinity, cMinZ = Infinity;
    let cMaxX = -Infinity, cMaxY = -Infinity, cMaxZ = -Infinity;

    for (let i = start; i < end; i++) {
      const t = this.triOrder[i];
      const t6 = t * 6;
      if (this.triBounds[t6] < minX) minX = this.triBounds[t6];
      if (this.triBounds[t6 + 1] < minY) minY = this.triBounds[t6 + 1];
      if (this.triBounds[t6 + 2] < minZ) minZ = this.triBounds[t6 + 2];
      if (this.triBounds[t6 + 3] > maxX) maxX = this.triBounds[t6 + 3];
      if (this.triBounds[t6 + 4] > maxY) maxY = this.triBounds[t6 + 4];
      if (this.triBounds[t6 + 5] > maxZ) maxZ = this.triBounds[t6 + 5];

      const t3 = t * 3;
      const cx = this.triCentroids[t3], cy = this.triCentroids[t3 + 1], cz = this.triCentroids[t3 + 2];
      if (cx < cMinX) cMinX = cx; if (cx > cMaxX) cMaxX = cx;
      if (cy < cMinY) cMinY = cy; if (cy > cMaxY) cMaxY = cy;
      if (cz < cMinZ) cMinZ = cz; if (cz > cMaxZ) cMaxZ = cz;
    }

    const node = { minX, minY, minZ, maxX, maxY, maxZ, left: -1, right: -1, start, end };
    this.nodes.push(node);

    const count = end - start;
    if (count <= this.leafSize) return nodeIdx;

    const ex = cMaxX - cMinX, ey = cMaxY - cMinY, ez = cMaxZ - cMinZ;
    let axis = 0;
    let mid = 0.5 * (cMinX + cMaxX);
    if (ey >= ex && ey >= ez) { axis = 1; mid = 0.5 * (cMinY + cMaxY); }
    else if (ez >= ex && ez >= ey) { axis = 2; mid = 0.5 * (cMinZ + cMaxZ); }

    let i = start;
    let j = end - 1;
    while (i <= j) {
      if (this.triCentroids[this.triOrder[i] * 3 + axis] < mid) {
        i++;
      } else {
        const tmp = this.triOrder[i];
        this.triOrder[i] = this.triOrder[j];
        this.triOrder[j] = tmp;
        j--;
      }
    }

    let split = i;
    if (split <= start || split >= end) split = (start + end) >> 1;

    node.left = this._buildNode(start, split);
    node.right = this._buildNode(split, end);
    return nodeIdx;
  }

  /**
   * Exact Ray-AABB slab test (Float64).
   */
  _rayHitsBox(node, ox, oy, oz, invDx, invDy, invDz, tMin, tMax) {
    let t1 = (node.minX - ox) * invDx;
    let t2 = (node.maxX - ox) * invDx;
    let tNear = t1 < t2 ? t1 : t2;
    let tFar = t1 > t2 ? t1 : t2;

    t1 = (node.minY - oy) * invDy;
    t2 = (node.maxY - oy) * invDy;
    tNear = Math.max(tNear, t1 < t2 ? t1 : t2);
    tFar = Math.min(tFar, t1 > t2 ? t1 : t2);

    t1 = (node.minZ - oz) * invDz;
    t2 = (node.maxZ - oz) * invDz;
    tNear = Math.max(tNear, t1 < t2 ? t1 : t2);
    tFar = Math.min(tFar, t1 > t2 ? t1 : t2);

    return tFar >= Math.max(tNear, tMin) && tNear <= tMax;
  }

  /**
   * Möller–Trumbore exact Float64 ray-triangle intersection.
   */
  _rayTriangleT(t, ox, oy, oz, dx, dy, dz, tMin, tMax) {
    const pos = this.mesh.positions;
    const idx = this.mesh.indices;
    const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
    const ax = pos[a], ay = pos[a + 1], az = pos[a + 2];
    const e1x = pos[b] - ax, e1y = pos[b + 1] - ay, e1z = pos[b + 2] - az;
    const e2x = pos[c] - ax, e2y = pos[c + 1] - ay, e2z = pos[c + 2] - az;

    const hx = dy * e2z - dz * e2y;
    const hy = dz * e2x - dx * e2z;
    const hz = dx * e2y - dy * e2x;
    const det = e1x * hx + e1y * hy + e1z * hz;
    if (Math.abs(det) < 1e-13) return -1;

    const invDet = 1.0 / det;
    const sx = ox - ax, sy = oy - ay, sz = oz - az;
    const u = invDet * (sx * hx + sy * hy + sz * hz);
    if (u < -1e-9 || u > 1.0 + 1e-9) return -1;

    const qx = sy * e1z - sz * e1y;
    const qy = sz * e1x - sx * e1z;
    const qz = sx * e1y - sy * e1x;
    const v = invDet * (dx * qx + dy * qy + dz * qz);
    if (v < -1e-9 || u + v > 1.0 + 1e-9) return -1;

    const dist = invDet * (e2x * qx + e2y * qy + e2z * qz);
    return (dist >= tMin && dist <= tMax) ? dist : -1;
  }

  /**
   * Finds the FARTHEST intersection along ray (ox,oy,oz) + t*(dx,dy,dz) for t in [tMin, tMax].
   * Used by `sampleDepthAlongAxis` to measure true geometric undercut overhang depth to the horizon!
   */
  raycastFarthestT(ox, oy, oz, dx, dy, dz, tMin = 1e-4, tMax = 25.0) {
    if (this.nodes.length === 0) return -1;
    const invDx = Math.abs(dx) > 1e-15 ? 1.0 / dx : (dx >= 0 ? 1e15 : -1e15);
    const invDy = Math.abs(dy) > 1e-15 ? 1.0 / dy : (dy >= 0 ? 1e15 : -1e15);
    const invDz = Math.abs(dz) > 1e-15 ? 1.0 / dz : (dz >= 0 ? 1e15 : -1e15);

    let maxHitT = -1;
    const stack = [0];
    while (stack.length > 0) {
      const node = this.nodes[stack.pop()];
      if (!this._rayHitsBox(node, ox, oy, oz, invDx, invDy, invDz, tMin, tMax)) continue;

      if (node.left === -1) {
        for (let i = node.start; i < node.end; i++) {
          const hitT = this._rayTriangleT(this.triOrder[i], ox, oy, oz, dx, dy, dz, tMin, tMax);
          if (hitT > maxHitT) maxHitT = hitT;
        }
      } else {
        stack.push(node.left, node.right);
      }
    }
    return maxHitT;
  }

  /**
   * Exact closest point on any triangle of the mesh (Ericson Voronoi regions, Float64).
   */
  closestPointOnMesh(px, py, pz) {
    if (this.nodes.length === 0) return null;
    let bestDistSq = Infinity;
    let bestX = px, bestY = py, bestZ = pz;
    let bestTri = -1;

    const pos = this.mesh.positions;
    const idx = this.mesh.indices;

    function boxDistSq(node) {
      let d2 = 0;
      if (px < node.minX) d2 += (node.minX - px) ** 2;
      else if (px > node.maxX) d2 += (px - node.maxX) ** 2;
      if (py < node.minY) d2 += (node.minY - py) ** 2;
      else if (py > node.maxY) d2 += (py - node.maxY) ** 2;
      if (pz < node.minZ) d2 += (node.minZ - pz) ** 2;
      else if (pz > node.maxZ) d2 += (pz - node.maxZ) ** 2;
      return d2;
    }

    const stack = [0];
    while (stack.length > 0) {
      const node = this.nodes[stack.pop()];
      if (boxDistSq(node) >= bestDistSq) continue;

      if (node.left === -1) {
        for (let i = node.start; i < node.end; i++) {
          const t = this.triOrder[i];
          const a = idx[t * 3] * 3, b = idx[t * 3 + 1] * 3, c = idx[t * 3 + 2] * 3;
          const cp = closestPointOnTriangleFloat64(
            px, py, pz,
            pos[a], pos[a + 1], pos[a + 2],
            pos[b], pos[b + 1], pos[b + 2],
            pos[c], pos[c + 1], pos[c + 2]
          );
          const d2 = (cp[0] - px) ** 2 + (cp[1] - py) ** 2 + (cp[2] - pz) ** 2;
          if (d2 < bestDistSq) {
            bestDistSq = d2;
            bestX = cp[0]; bestY = cp[1]; bestZ = cp[2];
            bestTri = t;
          }
        }
      } else {
        const dL = boxDistSq(this.nodes[node.left]);
        const dR = boxDistSq(this.nodes[node.right]);
        if (dL < dR) {
          if (dR < bestDistSq) stack.push(node.right);
          if (dL < bestDistSq) stack.push(node.left);
        } else {
          if (dL < bestDistSq) stack.push(node.left);
          if (dR < bestDistSq) stack.push(node.right);
        }
      }
    }

    const fn3 = bestTri >= 0 ? bestTri * 3 : -1;
    const normal = fn3 >= 0
      ? new THREE.Vector3(this.mesh.faceNormals[fn3], this.mesh.faceNormals[fn3 + 1], this.mesh.faceNormals[fn3 + 2])
      : new THREE.Vector3(0, 1, 0);

    return {
      point: new THREE.Vector3(bestX, bestY, bestZ),
      normal,
      distance: Math.sqrt(bestDistSq),
      triIndex: bestTri
    };
  }
}

/**
 * Christer Ericson exact closest point on triangle ABC to query point P (Float64).
 */
export function closestPointOnTriangleFloat64(px, py, pz, ax, ay, az, bx, by, bz, cx, cy, cz) {
  const abx = bx - ax, aby = by - ay, abz = bz - az;
  const acx = cx - ax, acy = cy - ay, acz = cz - az;
  const apx = px - ax, apy = py - ay, apz = pz - az;

  const d1 = abx * apx + aby * apy + abz * apz;
  const d2 = acx * apx + acy * apy + acz * apz;
  if (d1 <= 0 && d2 <= 0) return [ax, ay, az];

  const bpx = px - bx, bpy = py - by, bpz = pz - bz;
  const d3 = abx * bpx + aby * bpy + abz * bpz;
  const d4 = acx * bpx + acy * bpy + acz * bpz;
  if (d3 >= 0 && d4 <= d3) return [bx, by, bz];

  const vc = d1 * d4 - d3 * d2;
  if (vc <= 0 && d1 >= 0 && d3 <= 0) {
    const v = d1 / (d1 - d3);
    return [ax + v * abx, ay + v * aby, az + v * abz];
  }

  const cpx = px - cx, cpy = py - cy, cpz = pz - cz;
  const d5 = abx * cpx + aby * cpy + abz * cpz;
  const d6 = acx * cpx + acy * cpy + acz * cpz;
  if (d6 >= 0 && d5 <= d6) return [cx, cy, cz];

  const vb = d5 * d2 - d1 * d6;
  if (vb <= 0 && d2 >= 0 && d6 <= 0) {
    const w = d2 / (d2 - d6);
    return [ax + w * acx, ay + w * acy, az + w * acz];
  }

  const va = d3 * d6 - d5 * d4;
  if (va <= 0 && (d4 - d3) >= 0 && (d5 - d6) >= 0) {
    const w = (d4 - d3) / ((d4 - d3) + (d5 - d6));
    return [bx + w * (cx - bx), by + w * (cy - by), bz + w * (cz - bz)];
  }

  const denom = 1.0 / (va + vb + vc);
  const v = vb * denom;
  const w = vc * denom;
  return [ax + abx * v + acx * w, ay + aby * v + acy * w, az + abz * v + acz * w];
}

/* --------------------------------------------------------------------------
   4. MEYER-DESBRUN MIXED-AREA CURVATURE & WEINGARTEN RIDGE TENSOR
   -------------------------------------------------------------------------- */

/**
 * Computes:
 *  - Mixed Voronoi Area A_mixed(v_i)
 *  - Cotangent Laplace-Beltrami Mean Curvature H(v_i)
 *  - Gauss-Bonnet Gaussian Curvature K(v_i)
 *  - Principal Curvatures k1, k2 (mm^-1)
 *  - Weingarten Ridge Tangent Vector ridgeTangent[3*i..3*i+2] (unit tangent along finish line)
 *  - Smoothed Ridge Strength ridgeStrength[i] (mm^-1)
 */
export function computeMeyerDesbrunCurvatures(mesh) {
  const { nV, nT, positions, normals, indices, faceAreas, isBoundary, adjOffset, adjVerts } = mesh;
  const mmInv = 1.0 / (mesh.mmScale || 1.0);

  const mixedArea = new Float64Array(nV);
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
    if (crossLen < 1e-13) return 0;
    return clamp(dot / crossLen, -50.0, 50.0);
  }

  function safeAngle(ux, uy, uz, vx, vy, vz) {
    const lu = Math.hypot(ux, uy, uz);
    const lv = Math.hypot(vx, vy, vz);
    if (lu < 1e-13 || lv < 1e-13) return 0;
    return Math.acos(clamp((ux * vx + uy * vy + uz * vz) / (lu * lv), -1.0, 1.0));
  }

  for (let t = 0; t < nT; t++) {
    const a = indices[t * 3], b = indices[t * 3 + 1], c = indices[t * 3 + 2];
    const ax = positions[a * 3], ay = positions[a * 3 + 1], az = positions[a * 3 + 2];
    const bx = positions[b * 3], by = positions[b * 3 + 1], bz = positions[b * 3 + 2];
    const cx = positions[c * 3], cy = positions[c * 3 + 1], cz = positions[c * 3 + 2];

    const abx = bx - ax, aby = by - ay, abz = bz - az;
    const acx = cx - ax, acy = cy - ay, acz = cz - az;
    const bcx = cx - bx, bcy = cy - by, bcz = cz - bz;

    const angA = safeAngle(abx, aby, abz, acx, acy, acz);
    const angB = safeAngle(-abx, -aby, -abz, bcx, bcy, bcz);
    const angC = safeAngle(-acx, -acy, -acz, -bcx, -bcy, -bcz);

    angleSum[a] += angA;
    angleSum[b] += angB;
    angleSum[c] += angC;

    const cotA = safeCot(abx, aby, abz, acx, acy, acz);
    const cotB = safeCot(-abx, -aby, -abz, bcx, bcy, bcz);
    const cotC = safeCot(-acx, -acy, -acz, -bcx, -bcy, -bcz);

    // Meyer-Desbrun Mixed Voronoi Area per corner
    const areaT = faceAreas[t];
    const HALF_PI = Math.PI * 0.5;
    if (angA > HALF_PI) {
      mixedArea[a] += 0.5 * areaT;
      mixedArea[b] += 0.25 * areaT;
      mixedArea[c] += 0.25 * areaT;
    } else if (angB > HALF_PI) {
      mixedArea[a] += 0.25 * areaT;
      mixedArea[b] += 0.5 * areaT;
      mixedArea[c] += 0.25 * areaT;
    } else if (angC > HALF_PI) {
      mixedArea[a] += 0.25 * areaT;
      mixedArea[b] += 0.25 * areaT;
      mixedArea[c] += 0.5 * areaT;
    } else {
      const ab2 = abx * abx + aby * aby + abz * abz;
      const ac2 = acx * acx + acy * acy + acz * acz;
      const bc2 = bcx * bcx + bcy * bcy + bcz * bcz;
      mixedArea[a] += 0.125 * (ab2 * cotC + ac2 * cotB);
      mixedArea[b] += 0.125 * (ab2 * cotC + bc2 * cotA);
      mixedArea[c] += 0.125 * (ac2 * cotB + bc2 * cotA);
    }

    // Cotangent Laplacian accumulation
    lapX[b] += cotA * (cx - bx); lapY[b] += cotA * (cy - by); lapZ[b] += cotA * (cz - bz);
    lapX[c] += cotA * (bx - cx); lapY[c] += cotA * (by - cy); lapZ[c] += cotA * (bz - cz);

    lapX[a] += cotB * (cx - ax); lapY[a] += cotB * (cy - ay); lapZ[a] += cotB * (cz - az);
    lapX[c] += cotB * (ax - cx); lapY[c] += cotB * (ay - cy); lapZ[c] += cotB * (az - cz);

    lapX[a] += cotC * (bx - ax); lapY[a] += cotC * (by - ay); lapZ[a] += cotC * (bz - az);
    lapX[b] += cotC * (ax - bx); lapY[b] += cotC * (ay - by); lapZ[b] += cotC * (az - bz);
  }

  const meanH = new Float64Array(nV);
  const gaussK = new Float64Array(nV);
  const k1 = new Float64Array(nV);
  const k2 = new Float64Array(nV);
  const rawRidge = new Float64Array(nV);
  const ridgeTangent = new Float64Array(nV * 3);

  for (let i = 0; i < nV; i++) {
    const area = mixedArea[i];
    if (isBoundary[i] || area < 1e-11) continue;

    const lx = lapX[i] / (2.0 * area);
    const ly = lapY[i] / (2.0 * area);
    const lz = lapZ[i] / (2.0 * area);

    const i3 = i * 3;
    const nx = normals[i3], ny = normals[i3 + 1], nz = normals[i3 + 2];
    const dotN = -(lx * nx + ly * ny + lz * nz);
    const magH = 0.5 * Math.hypot(lx, ly, lz);
    // Normalize curvature to mm^-1
    const H = clamp((dotN >= 0 ? magH : -magH) / mmInv, -12.0, 12.0);
    const K = clamp(((2.0 * Math.PI - angleSum[i]) / area) / (mmInv * mmInv), -60.0, 60.0);

    const disc = Math.sqrt(Math.max(0.0, H * H - K));
    const p1 = H + disc;
    const p2 = H - disc;

    meanH[i] = H;
    gaussK[i] = K;
    k1[i] = p1;
    k2[i] = p2;

    // Finish lines (chamfer/shoulder margins) maximize principal crest |k2| (and |k1| on sharp convex edges)
    rawRidge[i] = Math.max(Math.abs(p2), Math.abs(p1) * 0.85);

    // Local Weingarten quadratic surface fit z(u,v) = 0.5*(a*u^2 + 2*b*u*v + c*v^2)
    // Eigenvector of minimum |eigenvalue| points ALONG the margin finish line!
    let e1x, e1y, e1z;
    if (Math.abs(ny) < 0.85) { e1x = nz; e1y = 0; e1z = -nx; }
    else { e1x = 0; e1y = -nz; e1z = ny; }
    const l1 = Math.hypot(e1x, e1y, e1z) || 1.0;
    e1x /= l1; e1y /= l1; e1z /= l1;
    const e2x = ny * e1z - nz * e1y;
    const e2y = nz * e1x - nx * e1z;
    const e2z = nx * e1y - ny * e1x;

    // Normal equations M^T M * [a, b, c]^T = M^T (2*z)
    let m00 = 1e-10, m01 = 0, m02 = 0, m11 = 1e-10, m12 = 0, m22 = 1e-10;
    let r0 = 0, r1 = 0, r2 = 0;
    const px = positions[i3], py = positions[i3 + 1], pz = positions[i3 + 2];

    for (let e = adjOffset[i]; e < adjOffset[i + 1]; e++) {
      const nb3 = adjVerts[e] * 3;
      const dx = positions[nb3] - px;
      const dy = positions[nb3 + 1] - py;
      const dz = positions[nb3 + 2] - pz;
      const u = dx * e1x + dy * e1y + dz * e1z;
      const v = dx * e2x + dy * e2y + dz * e2z;
      const z2 = 2.0 * (dx * nx + dy * ny + dz * nz);
      const q0 = u * u, q1 = 2.0 * u * v, q2 = v * v;

      m00 += q0 * q0; m01 += q0 * q1; m02 += q0 * q2;
      m11 += q1 * q1; m12 += q1 * q2; m22 += q2 * q2;
      r0 += q0 * z2; r1 += q1 * z2; r2 += q2 * z2;
    }

    const coef = solve3x3([m00, m01, m02, m01, m11, m12, m02, m12, m22], [r0, r1, r2]);
    if (coef) {
      const [a, b, c] = coef;
      // 2x2 symmetric shape operator [[a, b], [b, c]] eigenvalues & ridge-direction eigenvector
      const trace = a + c;
      const diff = a - c;
      const rad = Math.hypot(diff, 2.0 * b);
      const lam1 = 0.5 * (trace + rad);
      const lam2 = 0.5 * (trace - rad);
      // Principal direction of SMALLER |lambda| follows the ridge crest longitudinally
      const targetLam = Math.abs(lam1) <= Math.abs(lam2) ? lam1 : lam2;
      let vx = b, vy = targetLam - a;
      if (Math.hypot(vx, vy) < 1e-12) { vx = targetLam - c; vy = b; }
      const vl = Math.hypot(vx, vy);
      if (vl > 1e-12) {
        vx /= vl; vy /= vl;
        ridgeTangent[i3]     = vx * e1x + vy * e2x;
        ridgeTangent[i3 + 1] = vx * e1y + vy * e2y;
        ridgeTangent[i3 + 2] = vx * e1z + vy * e2z;
      } else {
        ridgeTangent[i3] = e1x; ridgeTangent[i3 + 1] = e1y; ridgeTangent[i3 + 2] = e1z;
      }
    } else {
      ridgeTangent[i3] = e1x; ridgeTangent[i3 + 1] = e1y; ridgeTangent[i3 + 2] = e1z;
    }
  }

  // Area-weighted 1-ring smoothing pass suppresses scan triangulation jitter while keeping crests sharp
  const ridgeStrength = new Float64Array(nV);
  for (let i = 0; i < nV; i++) {
    if (isBoundary[i]) continue;
    let sum = rawRidge[i] * 2.5;
    let w = 2.5;
    for (let e = adjOffset[i]; e < adjOffset[i + 1]; e++) {
      const nb = adjVerts[e];
      sum += rawRidge[nb];
      w += 1.0;
    }
    ridgeStrength[i] = sum / w;
  }

  return { mixedArea, meanH, gaussK, k1, k2, ridgeStrength, ridgeTangent };
}

/* --------------------------------------------------------------------------
   5. DETERMINISTIC BINARY-HEAP GEODESIC DIJKSTRA ON MESH GRAPH
   -------------------------------------------------------------------------- */

export class MinHeap {
  constructor() {
    this.keys = [];
    this.vals = [];
  }
  get size() { return this.keys.length; }
  push(key, val) {
    let i = this.keys.length;
    this.keys.push(key);
    this.vals.push(val);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.vals[p] < this.vals[i] || (this.vals[p] === this.vals[i] && this.keys[p] < this.keys[i])) break;
      [this.keys[p], this.keys[i]] = [this.keys[i], this.keys[p]];
      [this.vals[p], this.vals[i]] = [this.vals[i], this.vals[p]];
      i = p;
    }
  }
  pop() {
    const topK = this.keys[0], topV = this.vals[0];
    const lastK = this.keys.pop(), lastV = this.vals.pop();
    if (this.keys.length > 0) {
      this.keys[0] = lastK; this.vals[0] = lastV;
      let i = 0;
      const n = this.keys.length;
      while (true) {
        let l = i * 2 + 1, r = l + 1, s = i;
        if (l < n && (this.vals[l] < this.vals[s] || (this.vals[l] === this.vals[s] && this.keys[l] < this.keys[s]))) s = l;
        if (r < n && (this.vals[r] < this.vals[s] || (this.vals[r] === this.vals[s] && this.keys[r] < this.keys[s]))) s = r;
        if (s === i) break;
        [this.keys[i], this.keys[s]] = [this.keys[s], this.keys[i]];
        [this.vals[i], this.vals[s]] = [this.vals[s], this.vals[i]];
        i = s;
      }
    }
    return [topK, topV];
  }
}

/**
 * Multi-source geodesic Dijkstra returning shortest distances (and optional predecessors)
 * up to `maxDistWorld` along the mesh edge graph.
 */
export function multiSourceGeodesicDijkstra(mesh, seedVertexIndices, maxDistWorld = Infinity, ridgeWeightLambda = 0, ridgeStrength = null) {
  const { nV, positions, adjOffset, adjVerts } = mesh;
  const dist = new Float64Array(nV).fill(Infinity);
  const prev = new Int32Array(nV).fill(-1);
  const heap = new MinHeap();

  for (let i = 0; i < seedVertexIndices.length; i++) {
    const v = seedVertexIndices[i];
    if (v >= 0 && v < nV && dist[v] > 0) {
      dist[v] = 0;
      heap.push(v, 0);
    }
  }

  while (heap.size > 0) {
    const [u, du] = heap.pop();
    if (du > dist[u] || du > maxDistWorld) continue;
    const u3 = u * 3;
    const ux = positions[u3], uy = positions[u3 + 1], uz = positions[u3 + 2];

    for (let e = adjOffset[u]; e < adjOffset[u + 1]; e++) {
      const nb = adjVerts[e];
      const n3 = nb * 3;
      const edgeLen = Math.hypot(positions[n3] - ux, positions[n3 + 1] - uy, positions[n3 + 2] - uz);
      let cost = edgeLen;
      if (ridgeWeightLambda > 0 && ridgeStrength) {
        const rAttr = Math.min(4.0, 0.5 * (ridgeStrength[u] + ridgeStrength[nb]));
        cost = edgeLen / (1.0 + ridgeWeightLambda * rAttr);
      }
      const nd = du + cost;
      if (nd < dist[nb] && nd <= maxDistWorld) {
        dist[nb] = nd;
        prev[nb] = u;
        heap.push(nb, nd);
      }
    }
  }

  return { dist, prev };
}

/**
 * Traces the exact curvature-weighted geodesic path on the mesh surface between two vertices.
 */
export function shortestGeodesicVertexPath(mesh, startV, endV, ridgeStrength = null, ridgeLambda = 0.65, maxSteps = 2000) {
  if (startV === endV) return [startV];
  const { nV, positions, adjOffset, adjVerts } = mesh;
  const dist = new Float64Array(nV).fill(Infinity);
  const prev = new Int32Array(nV).fill(-1);
  const heap = new MinHeap();

  dist[startV] = 0;
  heap.push(startV, 0);

  const ex = positions[endV * 3], ey = positions[endV * 3 + 1], ez = positions[endV * 3 + 2];
  let expanded = 0;

  while (heap.size > 0 && expanded++ < maxSteps) {
    const [u] = heap.pop();
    if (u === endV) break;
    const du = dist[u];
    const u3 = u * 3;
    const ux = positions[u3], uy = positions[u3 + 1], uz = positions[u3 + 2];

    for (let e = adjOffset[u]; e < adjOffset[u + 1]; e++) {
      const nb = adjVerts[e];
      const n3 = nb * 3;
      const edgeLen = Math.hypot(positions[n3] - ux, positions[n3 + 1] - uy, positions[n3 + 2] - uz);
      let cost = edgeLen;
      if (ridgeLambda > 0 && ridgeStrength) {
        const rAttr = Math.min(4.0, 0.5 * (ridgeStrength[u] + ridgeStrength[nb]));
        cost = edgeLen / (1.0 + ridgeLambda * rAttr);
      }
      const nd = du + cost;
      if (nd < dist[nb]) {
        dist[nb] = nd;
        prev[nb] = u;
        // A* admissible heuristic (scaled by worst-case denominator 1 / (1 + 4*ridgeLambda))
        const h = Math.hypot(positions[n3] - ex, positions[n3 + 1] - ey, positions[n3 + 2] - ez) / (1.0 + 4.0 * ridgeLambda);
        heap.push(nb, nd + h);
      }
    }
  }

  if (prev[endV] === -1) return [startV, endV];
  const path = [];
  let cur = endV;
  while (cur !== -1) {
    path.push(cur);
    if (cur === startV) break;
    cur = prev[cur];
  }
  path.reverse();
  return path;
}

export function findNearestVertexIndex(mesh, pt) {
  const { nV, positions } = mesh;
  const px = pt.x, py = pt.y, pz = pt.z;
  let bestV = 0;
  let bestD2 = Infinity;
  for (let i = 0; i < nV; i++) {
    const i3 = i * 3;
    const d2 = (positions[i3] - px) ** 2 + (positions[i3 + 1] - py) ** 2 + (positions[i3 + 2] - pz) ** 2;
    if (d2 < bestD2) { bestD2 = d2; bestV = i; }
  }
  return bestV;
}
