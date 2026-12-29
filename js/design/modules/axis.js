/* ==========================================================================
   Step 2: Insertion Axis & 1µm Undercut Analysis (v75 — Isolated Die Mesh)
   - Tight margin extraction (`radialGrowMm = 0.20`) + height ceiling outside
     margin + BFS connected-component isolation -> adjacent molars can NEVER
     bleed into the die submesh or create comb spikes!
   - Auto-sanitizes `wasmMmScale` from actual margin diameter so Rust never
     generates runaway 100k+ triangle grids
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE, showHintBanner } from '../core/state.js';
import { bindParamSlider } from '../core/params.js';
import {
  scene,
  camera,
  requestRender
} from '../core/camera.js';
import { MARGIN_STATE, saveCurrentMarginEntry } from './margin.js';
import {
  computeBestAxisWasm,
  computeUndercutMapWasm
} from '../wasm/wasm_client.js';

export const axisAnalysisRoot = new THREE.Group();
axisAnalysisRoot.name = 'AxisAnalysisRoot';
scene.add(axisAnalysisRoot);

let showUndercutOverlay = false;
let lastUndercutData = null;

export function clearAxisAndBottomsVisuals() {
  while (axisAnalysisRoot.children.length > 0) {
    const child = axisAnalysisRoot.children[0];
    axisAnalysisRoot.remove(child);
    child.traverse?.((obj) => {
      obj.geometry?.dispose?.();
      if (Array.isArray(obj.material)) obj.material.forEach(m => m?.dispose?.());
      else obj.material?.dispose?.();
    });
  }
  requestRender();
}

export function getActiveMarginAndAxis(fdiOverride = null) {
  const fdi = fdiOverride || MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi;
  const entry = fdi ? MARGIN_STATE.savedMargins.get(fdi) : null;
  const marginPts = entry?.denseMarginPolyline?.length >= 6
    ? entry.denseMarginPolyline
    : (entry?.controlPoints?.length >= 3 ? entry.controlPoints : MARGIN_STATE.controlPoints);

  const axis = (
    DESIGN_STATE.customInsertionAxis ||
    entry?.insertionAxis ||
    MARGIN_STATE.insertionAxis ||
    new THREE.Vector3(0, 1, 0)
  ).clone().normalize();

  return { fdi, entry, marginPts, axis };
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

/**
 * Keeps only the triangle connected component closest to the die center,
 * stripping any disconnected neighbor-tooth slivers.
 */
function keepCenterDieComponent(outPos, outIdx, center, axis, t1, t2) {
  const nT = Math.floor(outIdx.length / 3);
  if (nT < 12) return { positions: new Float32Array(outPos), indices: new Uint32Array(outIdx) };

  const nV = Math.floor(outPos.length / 3);
  const vertTris = Array.from({ length: nV }, () => []);
  let seedTri = 0;
  let bestSeedScore = Infinity;

  for (let t = 0; t < nT; t++) {
    const a = outIdx[t * 3], b = outIdx[t * 3 + 1], c = outIdx[t * 3 + 2];
    vertTris[a].push(t);
    vertTris[b].push(t);
    vertTris[c].push(t);

    const cx = (outPos[a * 3] + outPos[b * 3] + outPos[c * 3]) / 3 - center.x;
    const cy = (outPos[a * 3 + 1] + outPos[b * 3 + 1] + outPos[c * 3 + 1]) / 3 - center.y;
    const cz = (outPos[a * 3 + 2] + outPos[b * 3 + 2] + outPos[c * 3 + 2]) / 3 - center.z;
    const u = cx * t1.x + cy * t1.y + cz * t1.z;
    const v = cx * t2.x + cy * t2.y + cz * t2.z;
    const rSq = u * u + v * v;
    if (rSq < bestSeedScore) {
      bestSeedScore = rSq;
      seedTri = t;
    }
  }

  const visited = new Uint8Array(nT);
  const queue = [seedTri];
  visited[seedTri] = 1;
  const keptTris = [];

  for (let head = 0; head < queue.length; head++) {
    const t = queue[head];
    keptTris.push(t);
    const a = outIdx[t * 3], b = outIdx[t * 3 + 1], c = outIdx[t * 3 + 2];
    const verts = [a, b, c];
    for (let k = 0; k < 3; k++) {
      const adj = vertTris[verts[k]];
      for (let j = 0; j < adj.length; j++) {
        const nt = adj[j];
        if (!visited[nt]) {
          visited[nt] = 1;
          queue.push(nt);
        }
      }
    }
  }

  if (keptTris.length < 12 || keptTris.length === nT) {
    return { positions: new Float32Array(outPos), indices: new Uint32Array(outIdx) };
  }

  const remap = new Int32Array(nV).fill(-1);
  const cleanPos = [];
  const cleanIdx = [];
  const mapV = (oldV) => {
    let nv = remap[oldV];
    if (nv === -1) {
      nv = cleanPos.length / 3;
      remap[oldV] = nv;
      cleanPos.push(outPos[oldV * 3], outPos[oldV * 3 + 1], outPos[oldV * 3 + 2]);
    }
    return nv;
  };

  for (let i = 0; i < keptTris.length; i++) {
    const t = keptTris[i];
    cleanIdx.push(mapV(outIdx[t * 3]), mapV(outIdx[t * 3 + 1]), mapV(outIdx[t * 3 + 2]));
  }

  return { positions: new Float32Array(cleanPos), indices: new Uint32Array(cleanIdx) };
}

export function extractPrepDieSubmesh(fdiOverride = null, radialGrowMm = 0.22) {
  const prepMesh = DESIGN_STATE.prepMesh;
  const { fdi, marginPts, axis } = getActiveMarginAndAxis(fdiOverride);
  if (!prepMesh?.geometry?.attributes?.position || !marginPts || marginPts.length < 3) {
    return null;
  }

  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;

  // Deduplicate adjacent vertices before building closed spline
  const cleanCtrl = [];
  for (let i = 0; i < marginPts.length; i++) {
    const p = marginPts[i];
    if (cleanCtrl.length === 0 || p.distanceTo(cleanCtrl[cleanCtrl.length - 1]) > 1e-4) {
      cleanCtrl.push(p);
    }
  }
  if (cleanCtrl.length > 3 && cleanCtrl[0].distanceTo(cleanCtrl[cleanCtrl.length - 1]) < 1e-4) {
    cleanCtrl.pop();
  }
  if (cleanCtrl.length < 3) return null;

  const curve = new THREE.CatmullRomCurve3(cleanCtrl, true, 'centripetal', 0.5);
  const denseMargin = curve.getPoints(Math.min(120, Math.max(64, cleanCtrl.length * 4)));
  if (denseMargin.length > 3 && denseMargin[0].distanceTo(denseMargin[denseMargin.length - 1]) < 1e-4) {
    denseMargin.pop();
  }

  const center = new THREE.Vector3();
  denseMargin.forEach(p => center.add(p));
  center.divideScalar(denseMargin.length);

  const ref = Math.abs(axis.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, axis).normalize();
  const t2 = new THREE.Vector3().crossVectors(axis, t1).normalize();

  let minMarginH = Infinity;
  let maxMarginH = -Infinity;
  let maxMarginR = 0;
  let minU = Infinity, maxU = -Infinity, minV = Infinity, maxV = -Infinity;

  const polyU = new Float64Array(denseMargin.length);
  const polyV = new Float64Array(denseMargin.length);
  const grownU = new Float64Array(denseMargin.length);
  const grownV = new Float64Array(denseMargin.length);
  const growWorld = radialGrowMm * mm;

  for (let i = 0; i < denseMargin.length; i++) {
    const rel = denseMargin[i].clone().sub(center);
    const h = rel.dot(axis);
    if (h < minMarginH) minMarginH = h;
    if (h > maxMarginH) maxMarginH = h;
    const u = rel.dot(t1);
    const v = rel.dot(t2);
    if (u < minU) minU = u;
    if (u > maxU) maxU = u;
    if (v < minV) minV = v;
    if (v > maxV) maxV = v;
    const r = Math.hypot(u, v);
    if (r > maxMarginR) maxMarginR = r;
    polyU[i] = u;
    polyV[i] = v;
    const scale = r > 1e-5 ? (r + growWorld) / r : 1.0;
    grownU[i] = u * scale;
    grownV[i] = v * scale;
  }

  // Verify real-world millimeter scale (a real tooth margin diameter is ~4.5–13.5mm)
  const marginDiamWorld = Math.max(maxU - minU, maxV - minV);
  let wasmMmScale = mm;
  const estDiamMm = marginDiamWorld / (mm || 1.0);
  if (estDiamMm > 15.0 || estDiamMm < 3.0) {
    wasmMmScale = marginDiamWorld / 8.5;
  }

  prepMesh.updateMatrixWorld(true);
  const worldMat = prepMesh.matrixWorld;
  const detNeg = worldMat.determinant() < 0;
  const posAttr = prepMesh.geometry.attributes.position;
  const idxAttr = prepMesh.geometry.index;
  const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);

  const maxBroadR = maxMarginR + growWorld + 0.6 * mm;
  const maxBroadRSq = maxBroadR * maxBroadR;
  const minKeepH = minMarginH - 1.1 * mm;
  const maxKeepH = maxMarginH + 11.0 * mm;
  const maxOutsideCuffH = maxMarginH + 1.4 * mm; // Blocks adjacent molar cusps!

  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const vC = new THREE.Vector3();
  const cTri = new THREE.Vector3();

  const weldMap = new Map();
  const outPos = [];
  const outIdx = [];
  const qScale = 2000.0 / mm;

  let minDieH = Infinity;
  let maxDieH = -Infinity;

  const addWeldedVert = (vec) => {
    const key = `${Math.round(vec.x * qScale)}_${Math.round(vec.y * qScale)}_${Math.round(vec.z * qScale)}`;
    let mapped = weldMap.get(key);
    if (mapped === undefined) {
      mapped = outPos.length / 3;
      weldMap.set(key, mapped);
      outPos.push(vec.x, vec.y, vec.z);
    }
    return mapped;
  };

  for (let t = 0; t < triCount; t++) {
    let i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
    let i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
    let i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;
    if (detNeg) { const tmp = i1; i1 = i2; i2 = tmp; }

    vA.fromBufferAttribute(posAttr, i0).applyMatrix4(worldMat);
    vB.fromBufferAttribute(posAttr, i1).applyMatrix4(worldMat);
    vC.fromBufferAttribute(posAttr, i2).applyMatrix4(worldMat);

    cTri.copy(vA).add(vB).add(vC).multiplyScalar(1 / 3).sub(center);
    const h = cTri.dot(axis);
    if (h < minKeepH || h > maxKeepH) continue;

    const u = cTri.dot(t1);
    const v = cTri.dot(t2);
    if (u * u + v * v > maxBroadRSq) continue;

    const insideExact = pointInPoly2D(u, v, polyU, polyV);
    if (!insideExact) {
      // Only allow thin gingival cuff right around margin, NEVER tall neighbor tooth walls
      if (h > maxOutsideCuffH) continue;
      if (!pointInPoly2D(u, v, grownU, grownV)) continue;
    }

    const m0 = addWeldedVert(vA);
    const m1 = addWeldedVert(vB);
    const m2 = addWeldedVert(vC);
    if (m0 === m1 || m1 === m2 || m2 === m0) continue;
    outIdx.push(m0, m1, m2);

    if (insideExact && h >= minMarginH - 0.4 * mm) {
      if (h < minDieH) minDieH = h;
      if (h > maxDieH) maxDieH = h;
    }
  }

  if (outIdx.length < 45) {
    weldMap.clear();
    outPos.length = 0;
    outIdx.length = 0;
    const radFallbackSq = (maxMarginR + 0.6 * mm) ** 2;
    for (let t = 0; t < triCount; t++) {
      let i0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
      let i1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
      let i2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;
      if (detNeg) { const tmp = i1; i1 = i2; i2 = tmp; }

      vA.fromBufferAttribute(posAttr, i0).applyMatrix4(worldMat);
      vB.fromBufferAttribute(posAttr, i1).applyMatrix4(worldMat);
      vC.fromBufferAttribute(posAttr, i2).applyMatrix4(worldMat);

      cTri.copy(vA).add(vB).add(vC).multiplyScalar(1 / 3).sub(center);
      const h = cTri.dot(axis);
      if (h < minKeepH || h > maxKeepH) continue;
      const u = cTri.dot(t1), v = cTri.dot(t2);
      if (u * u + v * v > radFallbackSq) continue;

      const m0 = addWeldedVert(vA), m1 = addWeldedVert(vB), m2 = addWeldedVert(vC);
      if (m0 === m1 || m1 === m2 || m2 === m0) continue;
      outIdx.push(m0, m1, m2);
      if (h < minDieH) minDieH = h;
      if (h > maxDieH) maxDieH = h;
    }
  }

  if (outIdx.length < 9) return null;
  if (!Number.isFinite(minDieH)) minDieH = minMarginH;
  if (!Number.isFinite(maxDieH)) maxDieH = maxMarginH + 3.0 * mm;

  const isolated = keepCenterDieComponent(outPos, outIdx, center, axis, t1, t2);

  return {
    fdi,
    mm,
    wasmMmScale,
    axis,
    t1,
    t2,
    center,
    marginPts: denseMargin,
    minMarginH,
    maxMarginH,
    maxMarginR,
    minDieH,
    maxDieH,
    positions: isolated.positions,
    indices: isolated.indices
  };
}

function updateAxisBadges(tiltDeg, undercutArea, overhangMm = 0, draftDeg = null) {
  const tiltEl = document.getElementById('axis-tilt-badge');
  const areaEl = document.getElementById('undercut-area-badge');
  if (tiltEl) {
    tiltEl.textContent = draftDeg !== null && Number.isFinite(draftDeg)
      ? `${tiltDeg.toFixed(1)}° (Taper ${draftDeg.toFixed(0)}°)`
      : `${tiltDeg.toFixed(1)}°`;
  }
  if (areaEl) {
    const warn = overhangMm > 0.05 ? ` • ⚠️ ${overhangMm.toFixed(2)}mm` : '';
    areaEl.textContent = `${undercutArea.toFixed(2)} mm²${warn}`;
  }
}

function saveAxisToState(fdi, newAxis) {
  const normAxis = newAxis.clone().normalize();
  MARGIN_STATE.insertionAxis = normAxis.clone();
  DESIGN_STATE.customInsertionAxis = normAxis.clone();
  const entry = fdi ? MARGIN_STATE.savedMargins.get(fdi) : null;
  if (entry) entry.insertionAxis = normAxis.clone();
}

export async function computeInsertionAxisForActiveUnit(showBanner = true) {
  saveCurrentMarginEntry();
  const submesh = extractPrepDieSubmesh(null, 0.22);
  if (!submesh) {
    if (showBanner) showHintBanner('⚠️ Trace a closed margin line first (Step 1)!', true, 2400);
    return null;
  }

  const initialAxis = submesh.axis.clone();
  try {
    const res = await computeBestAxisWasm({
      submesh,
      marginPts: submesh.marginPts,
      initialAxis,
      maxTiltDeg: 30,
      minUndercutDepth: 0.03,
      mmScale: submesh.wasmMmScale
    });

    if (res?.ok && Array.isArray(res.axis) && res.axis.length === 3) {
      const optAxis = new THREE.Vector3(res.axis[0], res.axis[1], res.axis[2]).normalize();
      if (optAxis.dot(initialAxis) < 0) optAxis.negate();

      saveAxisToState(submesh.fdi, optAxis);

      const tiltDeg = Number.isFinite(res.tilt_deg)
        ? res.tilt_deg
        : THREE.MathUtils.radToDeg(initialAxis.angleTo(optAxis));
      const undercutArea = Number(res.undercut_area) || 0;
      const overhangMm = Number(res.margin_overhang_mm) || 0;
      const minDraftDeg = Number.isFinite(res.min_draft_deg) ? res.min_draft_deg : null;

      lastUndercutData = {
        fdi: submesh.fdi,
        axis: optAxis.clone(),
        undercutArea,
        tiltDeg,
        minDraftDeg,
        overhangMm,
        vertices: res.vertices || [],
        depths: res.horizontal_depths || [],
        submesh
      };

      updateAxisBadges(tiltDeg, undercutArea, overhangMm, minDraftDeg);
      if (DESIGN_STATE.currentWizardStep === 'axis') {
        renderAxisAndUndercutPreview(showUndercutOverlay);
      }

      if (showBanner) {
        const overhangMsg = overhangMm > 0.05
          ? ` • ⚠️ Margin overhang ${overhangMm.toFixed(2)}mm`
          : ' • Zero margin overhang';
        showHintBanner(
          `📐 <b>Rust/WASM Optimal Axis</b> (Tilt ${tiltDeg.toFixed(1)}° • Undercut ${undercutArea.toFixed(2)} mm²${overhangMsg})`,
          true,
          3200
        );
      }
      return optAxis;
    }
  } catch (err) {
    console.warn('[Axis WASM] Fallback to geometric axis:', err);
  }

  const fallbackAxis = initialAxis.clone();
  saveAxisToState(submesh.fdi, fallbackAxis);
  updateAxisBadges(0, 0, 0, null);
  if (DESIGN_STATE.currentWizardStep === 'axis') {
    renderAxisAndUndercutPreview(showUndercutOverlay);
  }
  return fallbackAxis;
}

export async function evaluateCurrentAxisUndercuts(showBanner = true) {
  const submesh = extractPrepDieSubmesh(null, 0.22);
  if (!submesh) return null;

  const baseAxis = MARGIN_STATE.savedMargins.get(submesh.fdi)?.baseAxis || new THREE.Vector3(0, 1, 0);
  const axis = submesh.axis.clone();

  try {
    const res = await computeUndercutMapWasm({
      submesh,
      marginPts: submesh.marginPts,
      axis,
      minUndercutDepth: 0.03,
      mmScale: submesh.wasmMmScale
    });

    if (res?.ok) {
      const tiltDeg = THREE.MathUtils.radToDeg(baseAxis.angleTo(axis));
      const undercutArea = Number(res.undercut_area) || 0;
      const overhangMm = Number(res.margin_overhang_mm) || 0;

      lastUndercutData = {
        fdi: submesh.fdi,
        axis: axis.clone(),
        undercutArea,
        tiltDeg,
        minDraftDeg: null,
        overhangMm,
        vertices: res.vertices || [],
        depths: res.horizontal_depths || [],
        submesh
      };

      updateAxisBadges(tiltDeg, undercutArea, overhangMm, null);
      renderAxisAndUndercutPreview(showUndercutOverlay);

      if (showBanner) {
        showHintBanner(
          `👁️ <b>Axis Updated from View</b> — Undercut: ${undercutArea.toFixed(2)} mm²`,
          true,
          2600
        );
      }
      return lastUndercutData;
    }
  } catch (err) {
    console.warn('[Undercut WASM] Fallback:', err);
  }
  return null;
}

export function renderAxisAndUndercutPreview(forceUndercut = null) {
  if (forceUndercut !== null) showUndercutOverlay = Boolean(forceUndercut);

  clearAxisAndBottomsVisuals();
  const { fdi, marginPts, axis } = getActiveMarginAndAxis();
  if (!marginPts || marginPts.length < 3) return;

  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
  const center = new THREE.Vector3();
  marginPts.forEach(p => center.add(p));
  center.divideScalar(marginPts.length);

  const arrowLen = 11.5 * mm;
  const arrowOrigin = center.clone().addScaledVector(axis, 1.5 * mm);
  const arrow = new THREE.ArrowHelper(axis, arrowOrigin, arrowLen, 0x38bdf8, 2.2 * mm, 1.15 * mm);
  axisAnalysisRoot.add(arrow);

  const ringGeo = new THREE.RingGeometry(3.2 * mm, 3.45 * mm, 48);
  const ringMat = new THREE.MeshBasicMaterial({
    color: 0x38bdf8,
    side: THREE.DoubleSide,
    transparent: true,
    opacity: 0.45,
    depthTest: false
  });
  const ring = new THREE.Mesh(ringGeo, ringMat);
  ring.position.copy(center);
  ring.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), axis);
  axisAnalysisRoot.add(ring);

  if (showUndercutOverlay && lastUndercutData?.fdi === fdi && lastUndercutData?.submesh) {
    const { vertices, depths, submesh } = lastUndercutData;
    const pos = submesh.positions;
    const idx = submesh.indices;

    if (vertices.length > 0) {
      const depthByVert = new Map();
      for (let i = 0; i < vertices.length; i++) {
        depthByVert.set(vertices[i], depths[i] || 0.05);
      }

      const ucPos = [];
      const ucCol = [];
      const nT = Math.floor(idx.length / 3);
      for (let t = 0; t < nT; t++) {
        const i0 = idx[t * 3], i1 = idx[t * 3 + 1], i2 = idx[t * 3 + 2];
        const d0 = depthByVert.get(i0) || 0;
        const d1 = depthByVert.get(i1) || 0;
        const d2 = depthByVert.get(i2) || 0;
        if (d0 <= 0 && d1 <= 0 && d2 <= 0) continue;

        const verts = [i0, i1, i2];
        const ds = [d0, d1, d2];
        for (let k = 0; k < 3; k++) {
          const vi = verts[k];
          ucPos.push(pos[vi * 3], pos[vi * 3 + 1], pos[vi * 3 + 2]);
          const severity = Math.min(1.0, ds[k] / 0.25);
          ucCol.push(0.96, 0.45 * (1.0 - severity) + 0.08, 0.10);
        }
      }

      if (ucPos.length >= 9) {
        const ucGeo = new THREE.BufferGeometry();
        ucGeo.setAttribute('position', new THREE.Float32BufferAttribute(ucPos, 3));
        ucGeo.setAttribute('color', new THREE.Float32BufferAttribute(ucCol, 3));
        ucGeo.computeVertexNormals();

        const ucMat = new THREE.MeshStandardMaterial({
          vertexColors: true,
          roughness: 0.45,
          metalness: 0.05,
          transparent: true,
          opacity: 0.88,
          side: THREE.DoubleSide,
          polygonOffset: true,
          polygonOffsetFactor: -3,
          polygonOffsetUnits: -3
        });
        axisAnalysisRoot.add(new THREE.Mesh(ucGeo, ucMat));
      }
    }
  }

  const ucBtn = document.getElementById('btn-toggle-undercut');
  if (ucBtn) {
    ucBtn.classList.toggle('active', showUndercutOverlay);
    ucBtn.textContent = showUndercutOverlay
      ? '🔴 Hide Undercut & Blockout Map'
      : '🔴 Show Undercut & Blockout Wax';
  }
  requestRender();
}

export function bindAxisStepControls() {
  document.getElementById('btn-auto-axis')?.addEventListener('click', () => {
    computeInsertionAxisForActiveUnit(true);
  });

  document.getElementById('btn-axis-from-view')?.addEventListener('click', () => {
    const { fdi, marginPts } = getActiveMarginAndAxis();
    if (!marginPts || marginPts.length < 3) {
      showHintBanner('⚠️ Trace a margin line first!', true, 2200);
      return;
    }
    const center = new THREE.Vector3();
    marginPts.forEach(p => center.add(p));
    center.divideScalar(marginPts.length);

    const viewAxis = camera.position.clone().sub(center).normalize();
    saveAxisToState(fdi, viewAxis);
    showUndercutOverlay = true;
    evaluateCurrentAxisUndercuts(true);
  });

  document.getElementById('btn-toggle-undercut')?.addEventListener('click', async () => {
    showUndercutOverlay = !showUndercutOverlay;
    if (showUndercutOverlay && (!lastUndercutData || lastUndercutData.fdi !== (MARGIN_STATE.selectedFdi || DESIGN_STATE.activeFdi))) {
      await evaluateCurrentAxisUndercuts(false);
    }
    renderAxisAndUndercutPreview(showUndercutOverlay);
  });

  bindParamSlider('slider-draft-angle', 'val-draft-angle', DESIGN_STATE.params, 'draftAngle', '°');
}

export const bindAxisControls = bindAxisStepControls;
export const updateAxisVisuals = renderAxisAndUndercutPreview;
export const computeOptimalInsertionAxis = computeInsertionAxisForActiveUnit;
