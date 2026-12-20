/* ==========================================================================
   Step 3: Exocad "Crown Bottoms" Module (v66)
   - Scallop-Aware Height Filtering (uses local 3D margin height, never a
     flat horizontal cut — fills deep anterior buccal scallops 100%)
   - Flush Margin-Edge Collar Stitching (bridges die patch directly onto
     exact 3D margin polyline so ZERO gap remains between green seal & line)
   - True 3D Geodesic Dijkstra Distance seeded strictly on exact margin loop
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE } from '../core/state.js';
import { bindParamSlider } from '../core/params.js';
import { axisAnalysisRoot, requestRender } from '../core/camera.js';
import { MARGIN_STATE } from './margin.js';
import { clearAxisAndBottomsVisuals, getActiveUnitMarginContext } from './axis.js';
import { extractCertifiedClosedPrepDie } from '../../scan/cad/margin_engine.js';

const matCrownBottoms = new THREE.MeshPhongMaterial({
  color: 0xffffff,
  vertexColors: true,
  specular: new THREE.Color('#2a2a24'),
  shininess: 26,
  side: THREE.DoubleSide,
  polygonOffset: true,
  polygonOffsetFactor: -4,
  polygonOffsetUnits: -4
});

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

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-5, e1 - e0)));
  return t * t * (3 - 2 * t);
}

class MinHeap {
  constructor() { this.items = []; }
  push(node, dist) {
    const a = this.items;
    a.push({ node, dist });
    let i = a.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (a[p].dist <= a[i].dist) break;
      const tmp = a[p]; a[p] = a[i]; a[i] = tmp;
      i = p;
    }
  }
  pop() {
    const a = this.items;
    if (a.length === 0) return null;
    const top = a[0];
    const last = a.pop();
    if (a.length > 0) {
      a[0] = last;
      let i = 0;
      const n = a.length;
      while (true) {
        let s = i;
        const l = i * 2 + 1, r = l + 1;
        if (l < n && a[l].dist < a[s].dist) s = l;
        if (r < n && a[r].dist < a[s].dist) s = r;
        if (s === i) break;
        const tmp = a[i]; a[i] = a[s]; a[s] = tmp;
        i = s;
      }
    }
    return top;
  }
  get size() { return this.items.length; }
}

function computeGeodesicMarginDistancesMm(positions, indices, seedVerts, mm) {
  const nV = positions.length / 3;
  const adj = Array.from({ length: nV }, () => []);

  const addEdge = (u, v) => {
    const u3 = u * 3, v3 = v * 3;
    const len = Math.hypot(
      positions[u3] - positions[v3],
      positions[u3 + 1] - positions[v3 + 1],
      positions[u3 + 2] - positions[v3 + 2]
    ) / (mm || 1.0);
    adj[u].push({ to: v, w: len });
    adj[v].push({ to: u, w: len });
  };

  for (let i = 0; i < indices.length; i += 3) {
    const a = indices[i], b = indices[i + 1], c = indices[i + 2];
    addEdge(a, b);
    addEdge(b, c);
    addEdge(c, a);
  }

  const dist = new Float32Array(nV).fill(Infinity);
  const heap = new MinHeap();
  for (let i = 0; i < seedVerts.length; i++) {
    const sv = seedVerts[i];
    dist[sv] = 0;
    heap.push(sv, 0);
  }

  while (heap.size > 0) {
    const cur = heap.pop();
    if (cur.dist > dist[cur.node] + 1e-6) continue;
    const nbrs = adj[cur.node];
    for (let k = 0; k < nbrs.length; k++) {
      const e = nbrs[k];
      const nd = cur.dist + e.w;
      if (nd < dist[e.to]) {
        dist[e.to] = nd;
        heap.push(e.to, nd);
      }
    }
  }
  return dist;
}

function findLargestBoundaryLoopVertices(indices) {
  const edgeCounts = new Map();
  const add = (u, v) => {
    const key = u < v ? `${u}_${v}` : `${v}_${u}`;
    edgeCounts.set(key, (edgeCounts.get(key) || 0) + 1);
  };
  for (let i = 0; i < indices.length; i += 3) {
    add(indices[i], indices[i + 1]);
    add(indices[i + 1], indices[i + 2]);
    add(indices[i + 2], indices[i]);
  }

  const bAdj = new Map();
  edgeCounts.forEach((cnt, key) => {
    if (cnt === 1) {
      const [u, v] = key.split('_').map(Number);
      if (!bAdj.has(u)) bAdj.set(u, []);
      if (!bAdj.has(v)) bAdj.set(v, []);
      bAdj.get(u).push(v);
      bAdj.get(v).push(u);
    }
  });

  const visited = new Set();
  let bestComp = [];
  for (const start of bAdj.keys()) {
    if (visited.has(start)) continue;
    const comp = [];
    const queue = [start];
    visited.add(start);
    while (queue.length > 0) {
      const cur = queue.pop();
      comp.push(cur);
      const nbrs = bAdj.get(cur) || [];
      for (let k = 0; k < nbrs.length; k++) {
        if (!visited.has(nbrs[k])) {
          visited.add(nbrs[k]);
          queue.push(nbrs[k]);
        }
      }
    }
    if (comp.length > bestComp.length) bestComp = comp;
  }
  return bestComp;
}

/**
 * Returns the interpolated 3D margin height (along `axis`) at the closest 2D
 * projection on the margin polygon so scalloped buccal/lingual curves are
 * preserved down to the exact finish line.
 */
function localMarginHeightAt2D(px, py, poly2D, polyH) {
  const N = poly2D.length;
  let bestD2 = Infinity;
  let bestH = 0;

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
    const cx = ax + abx * t;
    const cy = ay + aby * t;
    const d2 = (px - cx) ** 2 + (py - cy) ** 2;
    if (d2 < bestD2) {
      bestD2 = d2;
      bestH = polyH[i] + (polyH[j] - polyH[i]) * t;
    }
  }
  return { h: bestH, dist2D: Math.sqrt(bestD2) };
}

/**
 * Builds the exact Crown Bottoms / Intaglio surface flush to the 3D margin loop:
 * 1. Keeps all die triangles inside the margin polygon down to the LOCAL scalloped
 *    margin height (never clips anterior scallops with a flat plane).
 * 2. Adds exact 3D margin loop vertices and polar-zippers the die boundary directly
 *    to the margin curve so there is ZERO unpainted gap near the finish line.
 * 3. Runs 3D geodesic Dijkstra from the exact margin loop for the Green Seal Band
 *    and Yellow Cement Space.
 */
export function buildCrownBottomsSurfaceData(forVisualPreview = true) {
  const { pts, poly, roi } = getActiveUnitMarginContext();
  if (!pts || pts.length < 3 || !roi?.submesh) return null;

  const center = new THREE.Vector3();
  poly.forEach(p => center.add(p));
  center.divideScalar(poly.length);

  const axis = (DESIGN_STATE.customInsertionAxis || MARGIN_STATE.insertionAxis || new THREE.Vector3(0, 1, 0)).clone().normalize();
  const ref = Math.abs(axis.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, axis).normalize();
  const t2 = new THREE.Vector3().crossVectors(axis, t1).normalize();
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;

  if (!MARGIN_STATE.prepDie) {
    const die = extractCertifiedClosedPrepDie(roi.submesh, poly, axis);
    if (die) MARGIN_STATE.prepDie = die;
  }

  // 2D margin polygon + exact per-vertex margin height along axis
  const poly2D = [];
  const polyH = [];
  let minMarginH = Infinity;
  for (let i = 0; i < poly.length; i++) {
    const rel = poly[i].clone().sub(center);
    poly2D.push([rel.dot(t1), rel.dot(t2)]);
    const h = rel.dot(axis);
    polyH.push(h);
    if (h < minMarginH) minMarginH = h;
  }

  const sub = roi.submesh;
  const insideVerts = new Uint8Array(sub.nV);
  let minDieH = minMarginH;
  let maxDieH = -Infinity;

  for (let i = 0; i < sub.nV; i++) {
    const i3 = i * 3;
    const rx = sub.positions[i3] - center.x;
    const ry = sub.positions[i3 + 1] - center.y;
    const rz = sub.positions[i3 + 2] - center.z;
    const h = rx * axis.x + ry * axis.y + rz * axis.z;
    if (h < minMarginH - 1.2 * mm) continue;

    const px = rx * t1.x + ry * t1.y + rz * t1.z;
    const py = rx * t2.x + ry * t2.y + rz * t2.z;
    if (!pointInPolygon2D(px, py, poly2D)) continue;

    const localM = localMarginHeightAt2D(px, py, poly2D, polyH);
    // Keep everything down to the exact scalloped finish line (with 0.35mm safety tolerance)
    if (h >= localM.h - 0.35 * mm) {
      insideVerts[i] = 1;
      if (h < minDieH) minDieH = h;
      if (h > maxDieH) maxDieH = h;
    }
  }
  const dieSpanH = Math.max(1.0 * mm, maxDieH - minDieH);

  const vertRemap = new Int32Array(sub.nV).fill(-1);
  const rawPositions = [];
  const rawNormals = [];
  const indices = [];

  function mapRawVertex(vi) {
    let outIdx = vertRemap[vi];
    if (outIdx !== -1) return outIdx;
    outIdx = rawPositions.length / 3;
    vertRemap[vi] = outIdx;

    const v3 = vi * 3;
    const vx = sub.positions[v3], vy = sub.positions[v3 + 1], vz = sub.positions[v3 + 2];
    let nx = sub.normals[v3], ny = sub.normals[v3 + 1], nz = sub.normals[v3 + 2];
    const nLen = Math.hypot(nx, ny, nz) || 1.0;
    nx /= nLen; ny /= nLen; nz /= nLen;

    const rx = vx - center.x, ry = vy - center.y, rz = vz - center.z;
    if (nx * rx + ny * ry + nz * rz < 0 && nx * axis.x + ny * axis.y + nz * axis.z < 0) {
      nx = -nx; ny = -ny; nz = -nz;
    }

    rawPositions.push(vx, vy, vz);
    rawNormals.push(nx, ny, nz);
    return outIdx;
  }

  for (let t = 0; t < sub.nT; t++) {
    const a = sub.indices[t * 3];
    const b = sub.indices[t * 3 + 1];
    const c = sub.indices[t * 3 + 2];
    if (!insideVerts[a] && !insideVerts[b] && !insideVerts[c]) continue;

    const cx = (sub.positions[a * 3] + sub.positions[b * 3] + sub.positions[c * 3]) / 3 - center.x;
    const cy = (sub.positions[a * 3 + 1] + sub.positions[b * 3 + 1] + sub.positions[c * 3 + 1]) / 3 - center.y;
    const cz = (sub.positions[a * 3 + 2] + sub.positions[b * 3 + 2] + sub.positions[c * 3 + 2]) / 3 - center.z;
    const ch = cx * axis.x + cy * axis.y + cz * axis.z;
    const px = cx * t1.x + cy * t1.y + cz * t1.z;
    const py = cx * t2.x + cy * t2.y + cz * t2.z;

    if (!pointInPolygon2D(px, py, poly2D)) continue;
    const localM = localMarginHeightAt2D(px, py, poly2D, polyH);
    if (ch < localM.h - 0.35 * mm) continue;

    indices.push(mapRawVertex(a), mapRawVertex(b), mapRawVertex(c));
  }

  if (indices.length < 9) return null;

  // Find jagged outer boundary of extracted die patch and bridge it FLUSH onto exact 3D margin loop
  const dieBoundaryVerts = findLargestBoundaryLoopVertices(indices);
  const marginVertIndices = [];

  for (let i = 0; i < poly.length; i++) {
    const mp = poly[i];
    const outIdx = rawPositions.length / 3;
    rawPositions.push(mp.x, mp.y, mp.z);

    // Query exact surface normal on scan BVH (fallback to outward radial + up)
    let nx = 0, ny = 0, nz = 0;
    const cp = roi.bvh ? roi.bvh.closestPointOnMesh(mp.x, mp.y, mp.z) : null;
    if (cp && cp.normal) {
      nx = cp.normal.x; ny = cp.normal.y; nz = cp.normal.z;
    } else {
      const rad = mp.clone().sub(center);
      rad.addScaledVector(axis, -rad.dot(axis));
      rad.normalize().multiplyScalar(0.75).addScaledVector(axis, 0.65).normalize();
      nx = rad.x; ny = rad.y; nz = rad.z;
    }
    const nLen = Math.hypot(nx, ny, nz) || 1.0;
    rawNormals.push(nx / nLen, ny / nLen, nz / nLen);
    marginVertIndices.push(outIdx);
  }

  // Polar-zipper collar from die patch outer rim -> exact 3D margin loop
  if (dieBoundaryVerts.length >= 3 && marginVertIndices.length >= 3) {
    const dieRim = dieBoundaryVerts.map(vi => {
      const rx = rawPositions[vi * 3] - center.x;
      const ry = rawPositions[vi * 3 + 1] - center.y;
      const rz = rawPositions[vi * 3 + 2] - center.z;
      return { vi, angle: Math.atan2(rx * t2.x + ry * t2.y + rz * t2.z, rx * t1.x + ry * t1.y + rz * t1.z) };
    }).sort((a, b) => a.angle - b.angle);

    const marginRim = marginVertIndices.map(vi => {
      const rx = rawPositions[vi * 3] - center.x;
      const ry = rawPositions[vi * 3 + 1] - center.y;
      const rz = rawPositions[vi * 3 + 2] - center.z;
      return { vi, angle: Math.atan2(rx * t2.x + ry * t2.y + rz * t2.z, rx * t1.x + ry * t1.y + rz * t1.z) };
    }).sort((a, b) => a.angle - b.angle);

    const vA = new THREE.Vector3(), vB = new THREE.Vector3(), vC = new THREE.Vector3();
    const e1 = new THREE.Vector3(), e2 = new THREE.Vector3(), fn = new THREE.Vector3(), hint = new THREE.Vector3();

    const pushOutwardTri = (ia, ib, ic) => {
      if (ia === ib || ib === ic || ic === ia) return;
      vA.set(rawPositions[ia * 3], rawPositions[ia * 3 + 1], rawPositions[ia * 3 + 2]);
      vB.set(rawPositions[ib * 3], rawPositions[ib * 3 + 1], rawPositions[ib * 3 + 2]);
      vC.set(rawPositions[ic * 3], rawPositions[ic * 3 + 1], rawPositions[ic * 3 + 2]);
      e1.subVectors(vB, vA);
      e2.subVectors(vC, vA);
      fn.crossVectors(e1, e2);
      if (fn.lengthSq() < 1e-10) return;

      hint.set(
        rawNormals[ia * 3] + rawNormals[ib * 3] + rawNormals[ic * 3],
        rawNormals[ia * 3 + 1] + rawNormals[ib * 3 + 1] + rawNormals[ic * 3 + 1],
        rawNormals[ia * 3 + 2] + rawNormals[ib * 3 + 2] + rawNormals[ic * 3 + 2]
      );
      if (fn.dot(hint) < 0) indices.push(ia, ic, ib);
      else indices.push(ia, ib, ic);
    };

    const nD = dieRim.length;
    const nM = marginRim.length;
    let i = 0, j = 0;
    for (let step = 0; step < nD + nM; step++) {
      const dCur = dieRim[i % nD];
      const dNext = dieRim[(i + 1) % nD];
      const mCur = marginRim[j % nM];
      const mNext = marginRim[(j + 1) % nM];

      const angD = i + 1 < nD ? dNext.angle : dNext.angle + Math.PI * 2;
      const angM = j + 1 < nM ? mNext.angle : mNext.angle + Math.PI * 2;

      if (i < nD && (j >= nM || angD <= angM)) {
        pushOutwardTri(dCur.vi, dNext.vi, mCur.vi);
        i++;
      } else if (j < nM) {
        pushOutwardTri(dCur.vi, mNext.vi, mCur.vi);
        j++;
      }
    }
  }

  // Seed 3D Geodesic Dijkstra strictly from the exact 3D margin vertices!
  const geoDistMm = computeGeodesicMarginDistancesMm(rawPositions, indices, marginVertIndices, mm);

  const p = DESIGN_STATE.params;
  const sealBandMm = Math.max(0.15, p.borderWidth || 1.00);
  const rampMm = 0.45;
  const cementGapMm = Math.max(0.0, p.cementGap || 0.05);
  const extraOccMm = Math.max(0.0, p.extraCementGap || 0.08);

  const nV = rawPositions.length / 3;
  const positions = new Float32Array(rawPositions.length);
  const colors = new Float32Array(rawPositions.length);

  const greenCol = new THREE.Color(0x52c79a);
  const yellowCol = new THREE.Color(0xdcb848);
  const tmpCol = new THREE.Color();

  for (let i = 0; i < nV; i++) {
    const i3 = i * 3;
    const vx = rawPositions[i3], vy = rawPositions[i3 + 1], vz = rawPositions[i3 + 2];
    const nx = rawNormals[i3], ny = rawNormals[i3 + 1], nz = rawNormals[i3 + 2];

    const rx = vx - center.x, ry = vy - center.y, rz = vz - center.z;
    const hNorm = Math.max(0, Math.min(1, ((rx * axis.x + ry * axis.y + rz * axis.z) - minDieH) / dieSpanH));

    let dMm = geoDistMm[i];
    if (!Number.isFinite(dMm)) {
      let minD2 = Infinity;
      for (let m = 0; m < poly.length; m++) {
        const mp = poly[m];
        const d2 = (vx - mp.x) ** 2 + (vy - mp.y) ** 2 + (vz - mp.z) ** 2;
        if (d2 < minD2) minD2 = d2;
      }
      dMm = Math.sqrt(minD2) / mm;
    }

    const gapWeight = smoothstep(sealBandMm - rampMm * 0.30, sealBandMm + rampMm * 0.70, dMm);
    const occWeight = smoothstep(0.62, 0.90, hNorm);
    const clinicalGapMm = gapWeight * (cementGapMm + occWeight * extraOccMm);

    // Exact margin vertices stay pinned tightly at 0 clinical gap (tiny visual lift only in preview)
    const liftMm = forVisualPreview
      ? (0.045 + gapWeight * Math.max(0.06, clinicalGapMm * 1.15))
      : clinicalGapMm;

    positions[i3] = vx + nx * liftMm * mm;
    positions[i3 + 1] = vy + ny * liftMm * mm;
    positions[i3 + 2] = vz + nz * liftMm * mm;

    tmpCol.copy(greenCol).lerp(yellowCol, gapWeight);
    colors[i3] = tmpCol.r;
    colors[i3 + 1] = tmpCol.g;
    colors[i3 + 2] = tmpCol.b;
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  return {
    geometry: geo,
    boundaryIndices: marginVertIndices,
    center,
    axis,
    t1,
    t2,
    minDieH,
    maxDieH,
    mm,
    marginPolyline: poly
  };
}

export function renderCrownBottomsPreview() {
  clearAxisAndBottomsVisuals();

  const data = buildCrownBottomsSurfaceData(true);
  if (!data) return;

  const pinOrigin = data.center.clone().addScaledVector(data.axis, Math.max(1.8 * data.mm, data.maxDieH + 0.1 * data.mm));
  axisAnalysisRoot.add(new THREE.ArrowHelper(data.axis, pinOrigin, 4.8 * data.mm, 0x22c55e, 1.2 * data.mm, 0.72 * data.mm));

  const mesh = new THREE.Mesh(data.geometry, matCrownBottoms);
  mesh.name = 'CrownBottomsPreview';
  mesh.renderOrder = 5;
  axisAnalysisRoot.add(mesh);

  requestRender();
}

export function bindCrownBottomsControls({ onParamsChanged } = {}) {
  const onChange = () => {
    if (DESIGN_STATE.currentWizardStep === 'bottoms') {
      renderCrownBottomsPreview();
    }
    if (typeof onParamsChanged === 'function') onParamsChanged();
  };

  bindParamSlider('slider-cement-gap', 'val-cement-gap', DESIGN_STATE.params, 'cementGap', 'mm', onChange);
  bindParamSlider('slider-extra-cement-gap', 'val-extra-cement-gap', DESIGN_STATE.params, 'extraCementGap', 'mm', onChange);
  bindParamSlider('slider-border-width', 'val-border-width', DESIGN_STATE.params, 'borderWidth', 'mm', onChange);
  bindParamSlider('slider-min-thick', 'val-min-thick', DESIGN_STATE.params, 'minThickness', 'mm', onChange);
  bindParamSlider('slider-occ-min-thick', 'val-occ-min-thick', DESIGN_STATE.params, 'occlusalMinThickness', 'mm', onChange);

  bindParamSlider('sheet-cement-gap', 'val-sheet-cement-gap', DESIGN_STATE.params, 'cementGap', 'mm', () => {
    const el = document.getElementById('slider-cement-gap');
    const vEl = document.getElementById('val-cement-gap');
    if (el) el.value = String(DESIGN_STATE.params.cementGap);
    if (vEl) vEl.textContent = `${DESIGN_STATE.params.cementGap.toFixed(2)} mm`;
    onChange();
  });
  bindParamSlider('sheet-border-width', 'val-sheet-border-width', DESIGN_STATE.params, 'borderWidth', 'mm', () => {
    const el = document.getElementById('slider-border-width');
    const vEl = document.getElementById('val-sheet-border-width');
    if (el) el.value = String(DESIGN_STATE.params.borderWidth);
    if (vEl) vEl.textContent = `${DESIGN_STATE.params.borderWidth.toFixed(2)} mm`;
    onChange();
  });
  bindParamSlider('sheet-min-thick', 'val-sheet-min-thick', DESIGN_STATE.params, 'minThickness', 'mm', () => {
    const el = document.getElementById('slider-min-thick');
    const vEl = document.getElementById('val-min-thick');
    if (el) el.value = String(DESIGN_STATE.params.minThickness);
    if (vEl) vEl.textContent = `${DESIGN_STATE.params.minThickness.toFixed(2)} mm`;
    onChange();
  });
}
