/* ==========================================================================
   DentCraft Rust/WASM Async Client Bridge (v74 — Anti-Hang Timeout & Guard)
   - Adds strict per-op timeouts so mobile WebView OOM/hangs NEVER freeze
     Step 3 (Bottoms) or Step 7 (Merge Hollow / Sub-margin Cut)
   - Automatically terminates wedged workers & falls back cleanly to JS
   - Exposes `setWasmLastError` for real-time QC diagnostics
   ========================================================================== */

import * as THREE from 'three';

let worker = null;
let directEngine = null;
let bootPromise = null;
let runtimeMode = 'uninitialized'; // 'worker' | 'direct' | 'failed'
let lastWasmError = '';
let reqSeq = 1;
const pending = new Map();

function packDirectMeshResult(res) {
  const ok = Boolean(res.ok);
  const error = res.error || '';
  let meta = {};
  try {
    meta = JSON.parse(res.meta_json || '{}');
  } catch (_) {}

  let positionsF32 = new Float32Array(0);
  let indices = new Uint32Array(0);
  let scalarsF32 = new Float32Array(0);
  let boundary = new Uint32Array(0);

  if (ok) {
    positionsF32 = res.positions_f32();
    indices = res.indices();
    scalarsF32 = res.scalars_f32();
    boundary = res.boundary();
  }
  res.free();
  return { ok, error, meta, positionsF32, indices, scalarsF32, boundary };
}

function abortWorker(reason) {
  lastWasmError = reason;
  if (worker) {
    try { worker.terminate(); } catch (_) {}
    worker = null;
  }
  pending.forEach((slot) => {
    clearTimeout(slot.timer);
    slot.reject(new Error(reason));
  });
  pending.clear();
  runtimeMode = 'failed';
}

function sendWorkerRaw(op, payload, transfers = [], timeoutMs = 10000) {
  return new Promise((resolve, reject) => {
    if (!worker) {
      reject(new Error('WASM worker not active'));
      return;
    }
    const id = reqSeq++;
    const timer = setTimeout(() => {
      if (!pending.has(id)) return;
      pending.delete(id);
      abortWorker(`WASM timeout on ${op} (${Math.round(timeoutMs / 1000)}s) — switched to JS`);
      reject(new Error(`WASM timeout on ${op}`));
    }, timeoutMs);

    pending.set(id, { resolve, reject, timer });
    try {
      worker.postMessage({ id, op, payload }, transfers);
    } catch (postErr) {
      clearTimeout(timer);
      pending.delete(id);
      reject(postErr);
    }
  });
}

async function bootWorkerWithTimeout(timeoutMs = 3500) {
  const w = new Worker(new URL('./wasm_worker.js?v=74', import.meta.url), { type: 'module' });
  w.onmessage = (event) => {
    const { id, ok, data, error } = event.data || {};
    const slot = pending.get(id);
    if (!slot) return;
    clearTimeout(slot.timer);
    pending.delete(id);
    if (ok) slot.resolve(data);
    else slot.reject(new Error(error || 'WASM worker error'));
  };
  w.onerror = (err) => {
    abortWorker(err?.message || 'WASM worker crashed');
  };

  worker = w;
  await sendWorkerRaw('ping', {}, [], timeoutMs);
  runtimeMode = 'worker';
  lastWasmError = '';
  return true;
}

async function bootDirectFallback() {
  if (worker) {
    try { worker.terminate(); } catch (_) {}
    worker = null;
  }
  const mod = await import('./dentcraft_wasm.js?v=74');
  await mod.default();
  directEngine = new mod.DentCraftEngine();
  runtimeMode = 'direct';
  lastWasmError = '';
  return true;
}

export async function initDentCraftWasm() {
  if (runtimeMode === 'worker' || runtimeMode === 'direct') return true;
  if (runtimeMode === 'failed') return false;
  if (bootPromise) return bootPromise;

  bootPromise = (async () => {
    try {
      await bootWorkerWithTimeout();
      return true;
    } catch (workerErr) {
      console.warn('[DentCraft WASM] Worker unavailable, trying main-thread WASM:', workerErr?.message || workerErr);
      try {
        await bootDirectFallback();
        return true;
      } catch (directErr) {
        lastWasmError = directErr?.message || String(directErr);
        console.error('[DentCraft WASM] Direct WASM init failed:', directErr);
        runtimeMode = 'failed';
        return false;
      }
    }
  })();

  return bootPromise;
}

export function getWasmRuntimeMode() {
  return runtimeMode;
}

export function getWasmLastError() {
  return lastWasmError;
}

export function setWasmLastError(msg) {
  lastWasmError = msg ? String(msg) : '';
}

async function runOp(op, payload, transfers = [], timeoutMs = 10000) {
  const ready = await initDentCraftWasm();
  if (!ready) return { ok: false, error: lastWasmError || 'DentCraft WASM unavailable' };

  if (runtimeMode === 'worker' && worker) {
    return sendWorkerRaw(op, payload, transfers, timeoutMs);
  }

  const eng = directEngine;
  if (!eng) return { ok: false, error: 'DentCraft WASM engine not ready' };

  switch (op) {
    case 'clear':
      eng.clear();
      return { ok: true };
    case 'orient_jaw':
      return JSON.parse(eng.orient_jaw(payload.positions, payload.indices));
    case 'compute_best_axis':
      return JSON.parse(
        eng.compute_best_axis(
          payload.positions, payload.indices, payload.regionTris,
          payload.marginPts, payload.initialAxis, payload.maxTiltDeg, payload.minUndercutDepth
        )
      );
    case 'compute_undercut_map':
      return JSON.parse(
        eng.compute_undercut_map(
          payload.positions, payload.indices, payload.regionTris,
          payload.marginPts, payload.axis, payload.minUndercutDepth
        )
      );
    case 'build_inner_surface':
      return packDirectMeshResult(
        eng.build_inner_surface(
          payload.positions, payload.indices, payload.regionTris, payload.marginPts, payload.axis,
          payload.cementGap, payload.sealGap, payload.marginSealWidth, payload.transitionWidth,
          payload.extraOcclusalGap, payload.gridStep, payload.allowMarginUndercut
        )
      );
    case 'build_crown_from_world_outer':
      return packDirectMeshResult(
        eng.build_crown_from_world_outer(
          payload.outerPositions, payload.outerIndices, payload.mesialHint,
          payload.marginThickness, payload.minWall, payload.minOcclusal, payload.thicknessRamp
        )
      );
    case 'adapt_contacts':
      return packDirectMeshResult(
        eng.adapt_contacts(
          payload.mesialPos, payload.mesialIdx, payload.distalPos, payload.distalIdx,
          payload.antagPos, payload.antagIdx,
          payload.proximalContact, payload.occlusalClearance, payload.influenceRadius, payload.maxMove
        )
      );
    case 'signed_distance_map':
      return eng.signed_distance_map(payload.otherPos, payload.otherIdx);
    case 'qc_check_mesh':
      return JSON.parse(eng.qc_check_mesh(payload.positions, payload.indices));
    default:
      throw new Error(`Unsupported WASM op: ${op}`);
  }
}

export function submeshToWasmBuffers(submesh, mmScale = 1.0) {
  const inv = 1.0 / (mmScale || 1.0);
  const posLen = submesh.positions.length;
  const positions = new Float64Array(posLen);
  for (let i = 0; i < posLen; i++) positions[i] = submesh.positions[i] * inv;

  const indices = submesh.indices instanceof Uint32Array
    ? new Uint32Array(submesh.indices)
    : Uint32Array.from(submesh.indices);

  const nT = Math.floor(indices.length / 3);
  const regionTris = new Uint32Array(nT);
  for (let t = 0; t < nT; t++) regionTris[t] = t;

  return { positions, indices, regionTris };
}

export function threeMeshToWasmBuffers(mesh, mmScale = 1.0) {
  mesh.updateMatrixWorld(true);
  const geo = mesh.geometry;
  const posAttr = geo.attributes.position;
  const inv = 1.0 / (mmScale || 1.0);
  const worldMat = mesh.matrixWorld;
  const detNeg = worldMat.determinant() < 0;

  const positions = new Float64Array(posAttr.count * 3);
  const v = new THREE.Vector3();
  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(worldMat);
    positions[i * 3] = v.x * inv;
    positions[i * 3 + 1] = v.y * inv;
    positions[i * 3 + 2] = v.z * inv;
  }

  let indices;
  if (geo.index) {
    const src = geo.index.array;
    indices = new Uint32Array(src.length);
    if (detNeg) {
      for (let i = 0; i < src.length; i += 3) {
        indices[i] = src[i];
        indices[i + 1] = src[i + 2];
        indices[i + 2] = src[i + 1];
      }
    } else {
      indices.set(src);
    }
  } else {
    const n = posAttr.count;
    indices = new Uint32Array(n);
    if (detNeg) {
      for (let i = 0; i < n; i += 3) {
        indices[i] = i;
        indices[i + 1] = i + 2;
        indices[i + 2] = i + 1;
      }
    } else {
      for (let i = 0; i < n; i++) indices[i] = i;
    }
  }
  return { positions, indices };
}

export function pointsToF64Mm(points, mmScale = 1.0) {
  const inv = 1.0 / (mmScale || 1.0);
  let len = points?.length || 0;
  // Strip duplicate closing vertex (prevents zero-length edge in Rust spade CDT)
  if (len > 3) {
    const a = points[0];
    const b = points[len - 1];
    if (Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z) < 1e-4) {
      len -= 1;
    }
  }
  const out = new Float64Array(len * 3);
  for (let i = 0; i < len; i++) {
    out[i * 3] = points[i].x * inv;
    out[i * 3 + 1] = points[i].y * inv;
    out[i * 3 + 2] = points[i].z * inv;
  }
  return out;
}

export function vec3ToF64(v) {
  if (!v) return new Float64Array(0);
  return new Float64Array([v.x, v.y, v.z]);
}

export function scalePositionsInPlace(f32Arr, mmScale = 1.0) {
  if (Math.abs(mmScale - 1.0) <= 1e-4) return f32Arr;
  for (let i = 0; i < f32Arr.length; i++) f32Arr[i] *= mmScale;
  return f32Arr;
}

export function wasmResultToGeometry(res, mmScale = 1.0) {
  const pos = scalePositionsInPlace(new Float32Array(res.positionsF32), mmScale);
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  geo.setIndex(new THREE.BufferAttribute(new Uint32Array(res.indices), 1));
  geo.computeVertexNormals();
  geo.computeBoundingBox();
  return geo;
}

export async function clearWasmEngine() {
  if (runtimeMode === 'worker' || runtimeMode === 'direct') {
    await runOp('clear', {}, [], 3000);
  }
}

export async function orientJawWasm(mesh, mmScale = 1.0) {
  const { positions, indices } = threeMeshToWasmBuffers(mesh, mmScale);
  return runOp('orient_jaw', { positions, indices }, [positions.buffer, indices.buffer], 6000);
}

export async function computeBestAxisWasm({
  submesh, marginPts, initialAxis, maxTiltDeg = 35, minUndercutDepth = 0.03, mmScale = 1.0
}) {
  const { positions, indices, regionTris } = submeshToWasmBuffers(submesh, mmScale);
  const marginBuf = pointsToF64Mm(marginPts, mmScale);
  const initBuf = vec3ToF64(initialAxis);
  return runOp(
    'compute_best_axis',
    { positions, indices, regionTris, marginPts: marginBuf, initialAxis: initBuf, maxTiltDeg, minUndercutDepth },
    [positions.buffer, indices.buffer, regionTris.buffer, marginBuf.buffer, initBuf.buffer],
    9000
  );
}

export async function computeUndercutMapWasm({
  submesh, marginPts, axis, minUndercutDepth = 0.03, mmScale = 1.0
}) {
  const { positions, indices, regionTris } = submeshToWasmBuffers(submesh, mmScale);
  const marginBuf = pointsToF64Mm(marginPts, mmScale);
  const axisBuf = vec3ToF64(axis);
  return runOp(
    'compute_undercut_map',
    { positions, indices, regionTris, marginPts: marginBuf, axis: axisBuf, minUndercutDepth },
    [positions.buffer, indices.buffer, regionTris.buffer, marginBuf.buffer, axisBuf.buffer],
    7000
  );
}

export async function buildInnerSurfaceWasm({
  submesh, marginPts, axis, cementGap = 0.05, sealGap = 0.0, marginSealWidth = 0.80,
  transitionWidth = 0.50, extraOcclusalGap = 0.08, gridStep = 0.08, allowMarginUndercut = true, mmScale = 1.0
}) {
  const { positions, indices, regionTris } = submeshToWasmBuffers(submesh, mmScale);
  const marginBuf = pointsToF64Mm(marginPts, mmScale);
  const axisBuf = vec3ToF64(axis);
  return runOp(
    'build_inner_surface',
    {
      positions, indices, regionTris, marginPts: marginBuf, axis: axisBuf,
      cementGap, sealGap, marginSealWidth, transitionWidth, extraOcclusalGap, gridStep, allowMarginUndercut
    },
    [positions.buffer, indices.buffer, regionTris.buffer, marginBuf.buffer, axisBuf.buffer],
    12000
  );
}

export async function buildCrownSolidWasm({
  outerMesh, mesialHint, marginThickness = 0.08, minWall = 0.60, minOcclusal = 1.00, thicknessRamp = 1.5, mmScale = 1.0
}) {
  const { positions: outerPositions, indices: outerIndices } = threeMeshToWasmBuffers(outerMesh, mmScale);
  const hintBuf = vec3ToF64(mesialHint);
  return runOp(
    'build_crown_from_world_outer',
    { outerPositions, outerIndices, mesialHint: hintBuf, marginThickness, minWall, minOcclusal, thicknessRamp },
    [outerPositions.buffer, outerIndices.buffer, hintBuf.buffer],
    14000
  );
}

export async function adaptContactsWasm({
  mesialTriMesh, distalTriMesh, antagMesh, proximalContact = -0.02,
  occlusalClearance = 0.0, influenceRadius = 1.5, maxMove = 1.0, mmScale = 1.0
}) {
  const inv = 1.0 / (mmScale || 1.0);
  const packRawTriMesh = (tm) => {
    if (!tm || !tm.positions || !tm.indices || tm.indices.length < 3) {
      return { pos: new Float64Array(0), idx: new Uint32Array(0) };
    }
    const pos = new Float64Array(tm.positions.length);
    for (let i = 0; i < tm.positions.length; i++) pos[i] = tm.positions[i] * inv;
    const idx = new Uint32Array(tm.indices);
    return { pos, idx };
  };

  const m = packRawTriMesh(mesialTriMesh);
  const d = packRawTriMesh(distalTriMesh);
  const a = antagMesh
    ? threeMeshToWasmBuffers(antagMesh, mmScale)
    : { positions: new Float64Array(0), indices: new Uint32Array(0) };

  const transfers = [m.pos.buffer, m.idx.buffer, d.pos.buffer, d.idx.buffer, a.positions.buffer, a.indices.buffer]
    .filter((b) => b.byteLength > 0);

  return runOp(
    'adapt_contacts',
    {
      mesialPos: m.pos, mesialIdx: m.idx, distalPos: d.pos, distalIdx: d.idx,
      antagPos: a.positions, antagIdx: a.indices,
      proximalContact, occlusalClearance, influenceRadius, maxMove
    },
    transfers,
    12000
  );
}

export async function qcCheckMeshWasm(mesh, mmScale = 1.0) {
  const { positions, indices } = threeMeshToWasmBuffers(mesh, mmScale);
  return runOp('qc_check_mesh', { positions, indices }, [positions.buffer, indices.buffer], 6000);
}
