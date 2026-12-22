/* ==========================================================================
   Step 3: Crown Bottoms / Intaglio Surface (v70 — Rust/WASM CDT Engine)
   - Imports `axisAnalysisRoot` directly from `./axis.js`
   - Geometric margin-point hash in cache key (D-Pad nudges & ±0.05mm shifts
     immediately invalidate cache and rebuild exact CDT Intaglio!)
   - Exocad Green (Margin Seal) + Yellow (Cement Gap) + Gold (Extra Occ Gap)
   ========================================================================== */

import * as THREE from 'three';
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
  wasmResultToGeometry
} from '../wasm/wasm_client.js';

let cachedInner = null;
let rebuildTimer = null;
let activeReqToken = 0;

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

function buildExocadIntaglioColors(scalarsF32, sealGap, cementGap, extraOccGap) {
  const nV = scalarsF32.length;
  const colors = new Float32Array(nV * 3);

  const green = [0.15, 0.84, 0.42];
  const yellow = [0.98, 0.80, 0.12];
  const amber = [0.98, 0.54, 0.12];

  const denom1 = Math.max(0.005, cementGap - sealGap);
  const denom2 = Math.max(0.005, extraOccGap);

  for (let i = 0; i < nV; i++) {
    const g = scalarsF32[i];
    let r, gr, b;
    if (g <= sealGap + 0.003) {
      [r, gr, b] = green;
    } else if (g <= cementGap + 0.003 || extraOccGap <= 0.004) {
      const t = Math.max(0, Math.min(1, (g - sealGap) / denom1));
      r = green[0] + (yellow[0] - green[0]) * t;
      gr = green[1] + (yellow[1] - green[1]) * t;
      b = green[2] + (yellow[2] - green[2]) * t;
    } else {
      const t = Math.max(0, Math.min(1, (g - cementGap) / denom2));
      r = yellow[0] + (amber[0] - yellow[0]) * t;
      gr = yellow[1] + (amber[1] - yellow[1]) * t;
      b = yellow[2] + (amber[2] - yellow[2]) * t;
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
    roughness: 0.42,
    metalness: 0.04,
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

export async function buildCrownBottomsSurfaceDataWasm(showPreview = true, forceRebuild = false) {
  saveCurrentMarginEntry();
  const submesh = extractPrepDieSubmesh(null, 0.65);
  if (!submesh) return null;

  const p = DESIGN_STATE.params;
  const cementGap = Math.max(0.0, Number(p.cementGap ?? 0.05));
  const sealGap = 0.0;
  const marginSealWidth = Math.max(0.15, Number(p.borderWidth ?? 1.00));
  const transitionWidth = 0.45;
  const extraOcclusalGap = Math.max(0.0, Number(p.extraCementGap ?? 0.08));

  const key = computeParamsKey(submesh.fdi, submesh.axis, submesh.marginPts);
  if (!forceRebuild && cachedInner && cachedInner.key === key && cachedInner.wasmReady) {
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
    let res = await buildInnerSurfaceWasm({
      submesh,
      marginPts: submesh.marginPts,
      axis: submesh.axis,
      cementGap,
      sealGap,
      marginSealWidth,
      transitionWidth,
      extraOcclusalGap,
      gridStep: 0.045,
      allowMarginUndercut: true,
      mmScale: submesh.mm
    });

    if (myToken !== activeReqToken) return cachedInner;

    if (!res?.ok) {
      res = await buildInnerSurfaceWasm({
        submesh,
        marginPts: submesh.marginPts,
        axis: submesh.axis,
        cementGap,
        sealGap,
        marginSealWidth,
        transitionWidth,
        extraOcclusalGap,
        gridStep: 0.065,
        allowMarginUndercut: true,
        mmScale: submesh.mm
      });
    }

    if (res?.ok && res.positionsF32.length >= 9 && res.indices.length >= 3) {
      const geo = wasmResultToGeometry(res, submesh.mm);
      if (cachedInner?.geometry) cachedInner.geometry.dispose();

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
        minDieH: submesh.minDieH,
        maxDieH: submesh.maxDieH,
        meta: res.meta || {},
        wasmReady: true
      };

      if (showPreview && DESIGN_STATE.currentWizardStep === 'bottoms') {
        displayIntaglioPreviewMesh(geo, res.scalarsF32, sealGap, cementGap, extraOcclusalGap);
      }
      return cachedInner;
    } else if (res?.error) {
      console.warn('[InnerSurface WASM] Returned error:', res.error);
    }
  } catch (err) {
    console.warn('[InnerSurface WASM] Falling back to JS intaglio:', err);
  }

  return buildCrownBottomsSurfaceDataFallbackJs(submesh, showPreview, sealGap, cementGap, marginSealWidth, extraOcclusalGap);
}

function buildCrownBottomsSurfaceDataFallbackJs(submesh, showPreview, sealGap, cementGap, marginSealWidth, extraOcclusalGap) {
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(new Float32Array(submesh.positions), 3));
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(submesh.indices), 1));
  geo.computeVertexNormals();

  const pos = geo.attributes.position;
  const norm = geo.attributes.normal;
  const scalars = new Float32Array(pos.count);
  const dieSpan = Math.max(1.5 * submesh.mm, submesh.maxDieH - submesh.minDieH);
  const v = new THREE.Vector3();
  const n = new THREE.Vector3();

  for (let i = 0; i < pos.count; i++) {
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
  geo.computeVertexNormals();
  geo.computeBoundingBox();

  if (cachedInner?.geometry) cachedInner.geometry.dispose();
  cachedInner = {
    fdi: submesh.fdi,
    key: 'js_fallback',
    geometry: geo,
    scalarsF32: scalars,
    boundaryIndices: [],
    axis: submesh.axis.clone(),
    center: submesh.center.clone(),
    t1: submesh.t1.clone(),
    t2: submesh.t2.clone(),
    mm: submesh.mm,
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

  const submesh = extractPrepDieSubmesh(fdi, 0.65);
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
  }, 110);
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
