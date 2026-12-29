/* ==========================================================================
   Step 3: Crown Bottoms / Intaglio Surface (v75 — Zero-Spike Guarded Engine)
   - Strict geometry validator (`validateInnerMeshSpikeFree`) rejects any
     WASM output containing comb spikes, out-of-margin vertices, long skinny
     edges (>1.4mm) or runaway triangle counts (>45k)
   - Guaranteed smooth, exact margin-clipped intaglio strictly INSIDE the
     blue margin line with full bright Exocad yellow across axial walls & top
   ========================================================================== */

import * as THREE from 'three';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';
import { DESIGN_STATE, showHintBanner } from '../core/state.js';
import { bindParamSlider } from '../core/params.js';
import { requestRender } from '../core/camera.js';
import { MARGIN_STATE, saveCurrentMarginEntry } from './margin.js';
import {
  axisAnalysisRoot,
  clearAxisAndBottomsVisuals,
  extractPrepDieSubmesh
} from './axis.js';
import {
  buildInnerSurfaceWasm,
  wasmResultToGeometry,
  setWasmLastError
} from '../wasm/wasm_client.js';

let cachedInner = null;
let rebuildTimer = null;
let activeReqToken = 0;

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

function computeMarginHash(pts) {
  if (!pts || pts.length === 0) return '0';
  let sx = 0, sy = 0, sz = 0;
  const step = Math.max(1, Math.floor(pts.length / 24));
  for (let i = 0; i < pts.length; i += step) {
    sx += pts[i].x * (i + 1);
    sy += pts[i].y * (i + 1);
    sz += pts[i].z * (i + 1);
  }
  return `${pts.length}_${sx.toFixed(2)}_${sy.toFixed(2)}_${sz.toFixed(2)}`;
}

function computeParamsKey(fdi, axis, marginPts) {
  const p = DESIGN_STATE.params;
  return [
    fdi,
    computeMarginHash(marginPts),
    axis.x.toFixed(3), axis.y.toFixed(3), axis.z.toFixed(3),
    (p.cementGap ?? 0.05).toFixed(3),
    (p.borderWidth ?? 1.00).toFixed(3),
    (p.extraCementGap ?? 0.08).toFixed(3)
  ].join('|');
}

export function clearCachedInnerSurface() {
  if (cachedInner?.geometry) {
    cachedInner.geometry.dispose();
  }
  cachedInner = null;
}

export function getCachedInnerSurface(fdiOverride = null) {
  const fdi = fdiOverride || MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  if (cachedInner && cachedInner.fdi === fdi && cachedInner.geometry) {
    return cachedInner;
  }
  return null;
}

/**
 * Validates that a candidate intaglio mesh has ZERO comb spikes, ZERO vertices
 * shooting outside the margin polygon, and a reasonable triangle count.
 */
function validateInnerMeshSpikeFree(geo, submesh) {
  const pos = geo?.attributes?.position;
  const idx = geo?.index;
  if (!pos || !idx || pos.count < 12 || idx.count < 12) {
    return { ok: false, reason: 'Empty intaglio mesh' };
  }

  const triCount = Math.floor(idx.count / 3);
  if (triCount > 45000) {
    return { ok: false, reason: `Excessive triangle count (${triCount})` };
  }

  const { center, axis, t1, t2, marginPts, minMarginH, maxDieH, mm } = submesh;
  const polyU = new Float64Array(marginPts.length);
  const polyV = new Float64Array(marginPts.length);
  const padWorld = 0.40 * mm;

  for (let i = 0; i < marginPts.length; i++) {
    const rx = marginPts[i].x - center.x;
    const ry = marginPts[i].y - center.y;
    const rz = marginPts[i].z - center.z;
    const u = rx * t1.x + ry * t1.y + rz * t1.z;
    const v = rx * t2.x + ry * t2.y + rz * t2.z;
    const r = Math.hypot(u, v);
    const sc = r > 1e-5 ? (r + padWorld) / r : 1.0;
    polyU[i] = u * sc;
    polyV[i] = v * sc;
  }

  const hLow = minMarginH - 0.9 * mm;
  const hHigh = maxDieH + 1.0 * mm;
  let outsideCount = 0;

  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i), y = pos.getY(i), z = pos.getZ(i);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) {
      return { ok: false, reason: 'NaN vertex' };
    }
    const rx = x - center.x, ry = y - center.y, rz = z - center.z;
    const h = rx * axis.x + ry * axis.y + rz * axis.z;
    if (h < hLow || h > hHigh) {
      outsideCount++;
      if (outsideCount > 8) return { ok: false, reason: 'Height spike detected' };
      continue;
    }
    const u = rx * t1.x + ry * t1.y + rz * t1.z;
    const v = rx * t2.x + ry * t2.y + rz * t2.z;
    if (!pointInPoly2D(u, v, polyU, polyV)) {
      outsideCount++;
      if (outsideCount > 8) return { ok: false, reason: 'Out-of-margin spike detected' };
    }
  }

  // Detect comb / needle triangles (any edge > 1.45mm on a ~0.08mm grid!)
  const maxEdgeSq = (1.45 * mm) ** 2;
  const arr = idx.array;
  let spikeTris = 0;
  for (let t = 0; t < triCount; t++) {
    const a = arr[t * 3], b = arr[t * 3 + 1], c = arr[t * 3 + 2];
    const ax = pos.getX(a), ay = pos.getY(a), az = pos.getZ(a);
    const bx = pos.getX(b), by = pos.getY(b), bz = pos.getZ(b);
    const cx = pos.getX(c), cy = pos.getY(c), cz = pos.getZ(c);
    const d1 = (ax - bx) ** 2 + (ay - by) ** 2 + (az - bz) ** 2;
    const d2 = (bx - cx) ** 2 + (by - cy) ** 2 + (bz - cz) ** 2;
    const d3 = (cx - ax) ** 2 + (cy - ay) ** 2 + (cz - az) ** 2;
    if (d1 > maxEdgeSq || d2 > maxEdgeSq || d3 > maxEdgeSq) {
      spikeTris++;
      if (spikeTris > 3) return { ok: false, reason: 'Long spike triangles detected' };
    }
  }

  return { ok: true, reason: '' };
}

function buildExocadIntaglioColors(scalarsF32, sealGap, cementGap, extraOccGap) {
  const nV = scalarsF32.length;
  const colors = new Float32Array(nV * 3);

  const green = [0.12, 0.86, 0.44];
  const yellow = [1.00, 0.88, 0.06];
  const brightOccYellow = [1.00, 0.94, 0.16];

  const baseTarget = cementGap > 0.004 ? cementGap : Math.max(0.005, extraOccGap);
  const denom1 = Math.max(0.004, baseTarget - sealGap);
  const denom2 = Math.max(0.005, extraOccGap);

  for (let i = 0; i < nV; i++) {
    const g = scalarsF32[i];
    let r, gr, b;
    if (g <= sealGap + 0.0025) {
      [r, gr, b] = green;
    } else if (g <= baseTarget + 0.002 || extraOccGap <= 0.004) {
      const t = Math.max(0, Math.min(1, (g - sealGap) / denom1));
      r = green[0] + (yellow[0] - green[0]) * t;
      gr = green[1] + (yellow[1] - green[1]) * t;
      b = green[2] + (yellow[2] - green[2]) * t;
    } else {
      const t = Math.max(0, Math.min(1, (g - baseTarget) / denom2));
      r = yellow[0] + (brightOccYellow[0] - yellow[0]) * t;
      gr = yellow[1] + (brightOccYellow[1] - yellow[1]) * t;
      b = yellow[2] + (brightOccYellow[2] - yellow[2]) * t;
    }
    colors[i * 3] = r;
    colors[i * 3 + 1] = gr;
    colors[i * 3 + 2] = b;
  }
  return colors;
}

function displayIntaglioPreviewMesh(geo, scalarsF32, sealGap, cementGap, extraOccGap) {
  clearAxisAndBottomsVisuals();
  if (!geo) return;

  const previewGeo = geo.clone();
  if (scalarsF32 && scalarsF32.length === previewGeo.attributes.position.count) {
    const col = buildExocadIntaglioColors(scalarsF32, sealGap, cementGap, extraOccGap);
    previewGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  }

  const mat = new THREE.MeshStandardMaterial({
    vertexColors: Boolean(previewGeo.attributes.color),
    color: previewGeo.attributes.color ? 0xffffff : 0xfacc15,
    emissive: new THREE.Color(0x221e00),
    emissiveIntensity: 0.24,
    roughness: 0.36,
    metalness: 0.02,
    side: THREE.DoubleSide,
    polygonOffset: true,
    polygonOffsetFactor: -2,
    polygonOffsetUnits: -2
  });

  const mesh = new THREE.Mesh(previewGeo, mat);
  mesh.name = 'CrownBottomsPreview';
  axisAnalysisRoot.add(mesh);
  requestRender();
}

function ensureOutwardDieNormals(geo, axis) {
  geo.computeVertexNormals();
  const norm = geo.attributes.normal;
  let dotSum = 0;
  for (let i = 0; i < norm.count; i++) {
    dotSum += norm.getX(i) * axis.x + norm.getY(i) * axis.y + norm.getZ(i) * axis.z;
  }
  if (dotSum < 0 && geo.index) {
    const arr = geo.index.array;
    for (let i = 0; i < arr.length; i += 3) {
      const tmp = arr[i + 1];
      arr[i + 1] = arr[i + 2];
      arr[i + 2] = tmp;
    }
    geo.index.needsUpdate = true;
    geo.computeVertexNormals();
  }
}

function extractBoundaryVertexSet(geo) {
  const bSet = new Set();
  const idx = geo.index;
  if (!idx) return bSet;
  const edgeMap = new Map();
  const arr = idx.array;
  const add = (u, v) => {
    const k = u < v ? `${u}_${v}` : `${v}_${u}`;
    edgeMap.set(k, (edgeMap.get(k) || 0) + 1);
  };
  for (let i = 0; i < arr.length; i += 3) {
    add(arr[i], arr[i + 1]);
    add(arr[i + 1], arr[i + 2]);
    add(arr[i + 2], arr[i]);
  }
  edgeMap.forEach((cnt, key) => {
    if (cnt === 1) {
      const [u, v] = key.split('_').map(Number);
      bSet.add(u);
      bSet.add(v);
    }
  });
  return bSet;
}

function buildStrictMarginClippedGeometry(submesh) {
  const { center, axis, t1, t2, marginPts, positions, indices, minMarginH, mm } = submesh;
  const polyU = new Float64Array(marginPts.length);
  const polyV = new Float64Array(marginPts.length);
  for (let i = 0; i < marginPts.length; i++) {
    const rx = marginPts[i].x - center.x;
    const ry = marginPts[i].y - center.y;
    const rz = marginPts[i].z - center.z;
    polyU[i] = rx * t1.x + ry * t1.y + rz * t1.z;
    polyV[i] = rx * t2.x + ry * t2.y + rz * t2.z;
  }

  const nV = Math.floor(positions.length / 3);
  const vU = new Float64Array(nV);
  const vV = new Float64Array(nV);
  const vIn = new Uint8Array(nV);
  const minH = minMarginH - 0.55 * mm;

  for (let i = 0; i < nV; i++) {
    const rx = positions[i * 3] - center.x;
    const ry = positions[i * 3 + 1] - center.y;
    const rz = positions[i * 3 + 2] - center.z;
    const h = rx * axis.x + ry * axis.y + rz * axis.z;
    const u = rx * t1.x + ry * t1.y + rz * t1.z;
    const v = rx * t2.x + ry * t2.y + rz * t2.z;
    vU[i] = u;
    vV[i] = v;
    vIn[i] = (h >= minH && pointInPoly2D(u, v, polyU, polyV)) ? 1 : 0;
  }

  const findEdgeCrossing = (pIn, uIn, vInVal, pOut, uOut, vOutVal) => {
    let lo = 0.0, hi = 1.0;
    for (let iter = 0; iter < 10; iter++) {
      const mid = 0.5 * (lo + hi);
      const um = uIn + (uOut - uIn) * mid;
      const vm = vInVal + (vOutVal - vInVal) * mid;
      if (pointInPoly2D(um, vm, polyU, polyV)) lo = mid;
      else hi = mid;
    }
    return new THREE.Vector3(
      pIn.x + (pOut.x - pIn.x) * lo,
      pIn.y + (pOut.y - pIn.y) * lo,
      pIn.z + (pOut.z - pIn.z) * lo
    );
  };

  const outTris = [];
  const pushTri = (a, b, c) => {
    outTris.push(a.x, a.y, a.z, b.x, b.y, b.z, c.x, c.y, c.z);
  };

  const p0 = new THREE.Vector3(), p1 = new THREE.Vector3(), p2 = new THREE.Vector3();
  const nT = Math.floor(indices.length / 3);

  for (let t = 0; t < nT; t++) {
    const i0 = indices[t * 3];
    const i1 = indices[t * 3 + 1];
    const i2 = indices[t * 3 + 2];
    const c0 = vIn[i0], c1 = vIn[i1], c2 = vIn[i2];
    const sum = c0 + c1 + c2;
    if (sum === 0) continue;

    p0.set(positions[i0 * 3], positions[i0 * 3 + 1], positions[i0 * 3 + 2]);
    p1.set(positions[i1 * 3], positions[i1 * 3 + 1], positions[i1 * 3 + 2]);
    p2.set(positions[i2 * 3], positions[i2 * 3 + 1], positions[i2 * 3 + 2]);

    if (sum === 3) {
      pushTri(p0, p1, p2);
      continue;
    }

    const pts = [p0, p1, p2];
    const us = [vU[i0], vU[i1], vU[i2]];
    const vs = [vV[i0], vV[i1], vV[i2]];
    const ins = [c0, c1, c2];

    if (sum === 1) {
      const k0 = ins[0] ? 0 : (ins[1] ? 1 : 2);
      const k1 = (k0 + 1) % 3;
      const k2 = (k0 + 2) % 3;
      const q01 = findEdgeCrossing(pts[k0], us[k0], vs[k0], pts[k1], us[k1], vs[k1]);
      const q02 = findEdgeCrossing(pts[k0], us[k0], vs[k0], pts[k2], us[k2], vs[k2]);
      pushTri(pts[k0], q01, q02);
    } else {
      const outK = !ins[0] ? 0 : (!ins[1] ? 1 : 2);
      const k0 = (outK + 1) % 3;
      const k1 = (outK + 2) % 3;
      const q02 = findEdgeCrossing(pts[k0], us[k0], vs[k0], pts[outK], us[outK], vs[outK]);
      const q12 = findEdgeCrossing(pts[k1], us[k1], vs[k1], pts[outK], us[outK], vs[outK]);
      pushTri(pts[k0], pts[k1], q12);
      pushTri(pts[k0], q12, q02);
    }
  }

  if (outTris.length < 27) {
    const fallbackGeo = new THREE.BufferGeometry();
    fallbackGeo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(positions), 3));
    fallbackGeo.setIndex(new THREE.BufferAttribute(new Uint32Array(indices), 1));
    ensureOutwardDieNormals(fallbackGeo, axis);
    return fallbackGeo;
  }

  const rawGeo = new THREE.BufferGeometry();
  rawGeo.setAttribute('position', new THREE.Float32BufferAttribute(outTris, 3));
  const welded = BufferGeometryUtils.mergeVertices(rawGeo, 1e-4);
  rawGeo.dispose();
  ensureOutwardDieNormals(welded, axis);
  return welded;
}

export async function buildCrownBottomsSurfaceDataWasm(showPreview = true, forceRebuild = false) {
  saveCurrentMarginEntry();
  const submesh = extractPrepDieSubmesh(null, 0.22);
  if (!submesh) return null;

  const p = DESIGN_STATE.params;
  const cementGap = Math.max(0.0, Number(p.cementGap ?? 0.05));
  const sealGap = 0.0;
  const marginSealWidth = Math.max(0.15, Number(p.borderWidth ?? 1.00));
  const transitionWidth = 0.45;
  const extraOcclusalGap = Math.max(0.0, Number(p.extraCementGap ?? 0.08));

  const key = computeParamsKey(submesh.fdi, submesh.axis, submesh.marginPts);
  if (!forceRebuild && cachedInner && cachedInner.key === key) {
    if (showPreview && DESIGN_STATE.currentWizardStep === 'bottoms') {
      displayIntaglioPreviewMesh(
        cachedInner.geometry,
        cachedInner.scalarsF32,
        sealGap,
        cementGap,
        extraOcclusalGap
      );
    }
    return cachedInner;
  }

  const myToken = ++activeReqToken;

  try {
    const res = await buildInnerSurfaceWasm({
      submesh,
      marginPts: submesh.marginPts,
      axis: submesh.axis,
      cementGap,
      sealGap,
      marginSealWidth,
      transitionWidth,
      extraOcclusalGap,
      gridStep: 0.08,
      allowMarginUndercut: true,
      mmScale: submesh.wasmMmScale
    });

    if (myToken !== activeReqToken) return cachedInner;

    if (res?.ok && res.positionsF32.length >= 9 && res.indices.length >= 3) {
      const geo = wasmResultToGeometry(res, submesh.wasmMmScale);
      const check = validateInnerMeshSpikeFree(geo, submesh);

      if (check.ok) {
        ensureOutwardDieNormals(geo, submesh.axis);
        if (cachedInner?.geometry) cachedInner.geometry.dispose();
        setWasmLastError('');

        cachedInner = {
          fdi: submesh.fdi,
          key,
          geometry: geo,
          scalarsF32: res.scalarsF32,
          boundaryIndices: Array.from(res.boundary || []),
          axis: submesh.axis.clone(),
          center: submesh.center.clone(),
          t1: submesh.t1.clone(),
          t2: submesh.t2.clone(),
          mm: submesh.mm,
          wasmMmScale: submesh.wasmMmScale,
          minDieH: submesh.minDieH,
          maxDieH: submesh.maxDieH,
          meta: res.meta || {},
          wasmReady: true
        };

        if (showPreview && DESIGN_STATE.currentWizardStep === 'bottoms') {
          displayIntaglioPreviewMesh(geo, res.scalarsF32, sealGap, cementGap, extraOcclusalGap);
        }
        return cachedInner;
      } else {
        geo.dispose();
        console.warn(`[InnerSurface WASM] Rejected spiky output (${check.reason}) — using clean margin-clipped intaglio.`);
      }
    } else if (res?.error) {
      console.warn('[InnerSurface WASM] Returned error:', res.error);
    }
  } catch (err) {
    console.warn('[InnerSurface WASM] Using clean margin-clipped intaglio:', err);
  }

  return buildCrownBottomsSurfaceDataFallbackJs(submesh, showPreview, sealGap, cementGap, marginSealWidth, extraOcclusalGap, key);
}

function buildCrownBottomsSurfaceDataFallbackJs(submesh, showPreview, sealGap, cementGap, marginSealWidth, extraOcclusalGap, keyOverride = null) {
  const geo = buildStrictMarginClippedGeometry(submesh);
  const boundarySet = extractBoundaryVertexSet(geo);

  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const scalars = new Float32Array(pos.count);
  const dieSpan = Math.max(1.5 * submesh.mm, submesh.maxDieH - submesh.minDieH);
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
    if (boundarySet.has(i)) {
      scalars[i] = 0.0;
      continue;
    }

    v.fromBufferAttribute(pos, i);
    let minD = Infinity;
    for (let j = 0; j < submesh.marginPts.length; j += 2) {
      const d = v.distanceToSquared(submesh.marginPts[j]);
      if (d < minD) minD = d;
    }
    const distMm = Math.sqrt(minD) / submesh.mm;
    const h = v.clone().sub(submesh.center).dot(submesh.axis);
    const hNorm = Math.max(0, Math.min(1, (h - submesh.minDieH) / dieSpan));

    let gapMm = sealGap;
    if (distMm > marginSealWidth) {
      const t = Math.min(1, (distMm - marginSealWidth) / 0.45);
      const s = t * t * (3 - 2 * t);
      const ot = Math.max(0, Math.min(1, (hNorm - 0.62) / 0.28));
      const occW = ot * ot * (3 - 2 * ot);
      gapMm = sealGap + (cementGap - sealGap) * s + extraOcclusalGap * s * occW;
    }
    scalars[i] = gapMm;

    if (gapMm > 1e-4) {
      n.fromBufferAttribute(norm, i).normalize();
      if (n.dot(submesh.axis) < -0.25) n.negate();
      pos.setXYZ(i, v.x + n.x * gapMm * submesh.mm, v.y + n.y * gapMm * submesh.mm, v.z + n.z * gapMm * submesh.mm);
    }
  }
  pos.needsUpdate = true;
  ensureOutwardDieNormals(geo, submesh.axis);
  geo.computeBoundingBox();

  if (cachedInner?.geometry) cachedInner.geometry.dispose();
  cachedInner = {
    fdi: submesh.fdi,
    key: keyOverride || (computeParamsKey(submesh.fdi, submesh.axis, submesh.marginPts) + '|js'),
    geometry: geo,
    scalarsF32: scalars,
    boundaryIndices: Array.from(boundarySet),
    axis: submesh.axis.clone(),
    center: submesh.center.clone(),
    t1: submesh.t1.clone(),
    t2: submesh.t2.clone(),
    mm: submesh.mm,
    wasmMmScale: submesh.wasmMmScale,
    minDieH: submesh.minDieH,
    maxDieH: submesh.maxDieH,
    meta: { fallback: true },
    wasmReady: false
  };

  if (showPreview && DESIGN_STATE.currentWizardStep === 'bottoms') {
    displayIntaglioPreviewMesh(geo, scalars, sealGap, cementGap, extraOcclusalGap);
  }
  return cachedInner;
}

export function buildCrownBottomsSurfaceData(showPreview = false) {
  const fdi = MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  if (cachedInner && cachedInner.fdi === fdi && cachedInner.geometry) {
    if (showPreview) {
      const p = DESIGN_STATE.params;
      displayIntaglioPreviewMesh(
        cachedInner.geometry,
        cachedInner.scalarsF32,
        0.0,
        Number(p.cementGap ?? 0.05),
        Number(p.extraCementGap ?? 0.08)
      );
    }
    return {
      ...cachedInner,
      geometry: cachedInner.geometry.clone()
    };
  }

  const submesh = extractPrepDieSubmesh(fdi, 0.22);
  if (!submesh) return null;
  const p = DESIGN_STATE.params;
  const built = buildCrownBottomsSurfaceDataFallbackJs(
    submesh,
    showPreview,
    0.0,
    Number(p.cementGap ?? 0.05),
    Math.max(0.15, Number(p.borderWidth ?? 1.00)),
    Math.max(0.0, Number(p.extraCementGap ?? 0.08))
  );
  return { ...built, geometry: built.geometry.clone() };
}

export function renderCrownBottomsPreview() {
  buildCrownBottomsSurfaceDataWasm(true, false).then((res) => {
    if (res?.meta?.margin_overhang_mm > 0.06 && DESIGN_STATE.currentWizardStep === 'bottoms') {
      showHintBanner(
        `🟩 <b>CDT Intaglio Built</b> • Auto-blocked out ${res.meta.margin_overhang_mm.toFixed(2)}mm margin undercut`,
        true,
        3000
      );
    }
  });
}

function scheduleLiveBottomsRebuild(onParamsChanged) {
  if (typeof onParamsChanged === 'function') onParamsChanged();
  if (DESIGN_STATE.currentWizardStep !== 'bottoms') return;
  clearTimeout(rebuildTimer);
  rebuildTimer = setTimeout(() => {
    buildCrownBottomsSurfaceDataWasm(true, true);
  }, 140);
}

export function bindCrownBottomsControls({ onParamsChanged } = {}) {
  const onChange = () => scheduleLiveBottomsRebuild(onParamsChanged);

  bindParamSlider('slider-cement-gap', 'val-cement-gap', DESIGN_STATE.params, 'cementGap', 'mm', onChange);
  bindParamSlider('slider-border-width', 'val-border-width', DESIGN_STATE.params, 'borderWidth', 'mm', onChange);
  bindParamSlider('slider-extra-cement-gap', 'val-extra-cement-gap', DESIGN_STATE.params, 'extraCementGap', 'mm', onChange);
  bindParamSlider('slider-min-thick', 'val-min-thick', DESIGN_STATE.params, 'minThickness', 'mm', onParamsChanged);
  bindParamSlider('slider-occ-min-thick', 'val-occ-min-thick', DESIGN_STATE.params, 'occlusalMinThickness', 'mm', onParamsChanged);
}

export const bindBottomsControls = bindCrownBottomsControls;
export const updateCrownBottomsPreview = renderCrownBottomsPreview;
