/* ==========================================================================
   DentCraft Rust/WASM Dedicated Web Worker (v69)
   Runs bit-exact f64 CAD geometry off the main UI thread so mobile browsers
   and Telegram WebViews stay 60fps during Intaglio, Crown & Contact solving.
   ========================================================================== */

import init, { DentCraftEngine } from './dentcraft_wasm.js';

let engine = null;
let initPromise = null;

async function ensureEngine() {
  if (engine) return engine;
  if (!initPromise) {
    initPromise = init().then(() => {
      engine = new DentCraftEngine();
      return engine;
    });
  }
  return initPromise;
}

function packMeshResult(res) {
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

function collectTransferables(obj) {
  const buffers = [];
  const seen = new Set();
  const add = (typed) => {
    if (typed && typed.buffer && typed.byteLength > 0 && !seen.has(typed.buffer)) {
      seen.add(typed.buffer);
      buffers.push(typed.buffer);
    }
  };
  if (obj instanceof Float32Array || obj instanceof Float64Array || obj instanceof Uint32Array) {
    add(obj);
  } else if (obj && typeof obj === 'object') {
    add(obj.positionsF32);
    add(obj.indices);
    add(obj.scalarsF32);
    add(obj.boundary);
  }
  return buffers;
}

self.onmessage = async (event) => {
  const { id, op, payload } = event.data || {};
  try {
    const eng = await ensureEngine();
    let result;

    switch (op) {
      case 'ping':
        result = { ok: true, mode: 'worker' };
        break;

      case 'clear':
        eng.clear();
        result = { ok: true };
        break;

      case 'orient_jaw':
        result = JSON.parse(eng.orient_jaw(payload.positions, payload.indices));
        break;

      case 'compute_best_axis':
        result = JSON.parse(
          eng.compute_best_axis(
            payload.positions,
            payload.indices,
            payload.regionTris,
            payload.marginPts,
            payload.initialAxis,
            payload.maxTiltDeg,
            payload.minUndercutDepth
          )
        );
        break;

      case 'compute_undercut_map':
        result = JSON.parse(
          eng.compute_undercut_map(
            payload.positions,
            payload.indices,
            payload.regionTris,
            payload.marginPts,
            payload.axis,
            payload.minUndercutDepth
          )
        );
        break;

      case 'build_inner_surface': {
        const raw = eng.build_inner_surface(
          payload.positions,
          payload.indices,
          payload.regionTris,
          payload.marginPts,
          payload.axis,
          payload.cementGap,
          payload.sealGap,
          payload.marginSealWidth,
          payload.transitionWidth,
          payload.extraOcclusalGap,
          payload.gridStep,
          payload.allowMarginUndercut
        );
        result = packMeshResult(raw);
        break;
      }

      case 'build_crown_from_world_outer': {
        const raw = eng.build_crown_from_world_outer(
          payload.outerPositions,
          payload.outerIndices,
          payload.mesialHint,
          payload.marginThickness,
          payload.minWall,
          payload.minOcclusal,
          payload.thicknessRamp
        );
        result = packMeshResult(raw);
        break;
      }

      case 'adapt_contacts': {
        const raw = eng.adapt_contacts(
          payload.mesialPos,
          payload.mesialIdx,
          payload.distalPos,
          payload.distalIdx,
          payload.antagPos,
          payload.antagIdx,
          payload.proximalContact,
          payload.occlusalClearance,
          payload.influenceRadius,
          payload.maxMove
        );
        result = packMeshResult(raw);
        break;
      }

      case 'signed_distance_map':
        result = eng.signed_distance_map(payload.otherPos, payload.otherIdx);
        break;

      case 'qc_check_mesh':
        result = JSON.parse(eng.qc_check_mesh(payload.positions, payload.indices));
        break;

      default:
        throw new Error(`Unknown WASM worker op: ${op}`);
    }

    const transfers = collectTransferables(result);
    self.postMessage({ id, ok: true, data: result }, transfers);
  } catch (err) {
    self.postMessage({ id, ok: false, error: err?.message || String(err) });
  }
};
