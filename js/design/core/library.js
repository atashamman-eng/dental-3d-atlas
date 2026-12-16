import * as THREE from 'three';
import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DESIGN_STATE, FALLBACK_MANIFEST, getActiveLibrary } from './state.js';
import { buildTopologyFromIndexedFloat64 } from '../../scan/cad/math_mesh.js';
import { extractLargestOrderedBoundaryLoop } from '../../scan/cad/sdf_mc.js';
import { prepareRealLibraryCrownShell } from '../../scan/cad/crown_engine.js';

const gltfLoader = new GLTFLoader();
const toothDataCache = new Map();

export async function loadToothManifest() {
  try {
    const res = await fetch(`./libraries/teeth/manifest.json?v=${Date.now()}`);
    if (res.ok) {
      const data = await res.json();
      if (data && Array.isArray(data.libraries) && data.libraries.length > 0) {
        DESIGN_STATE.manifest = data;
        if (!data.libraries.some(l => l.id === DESIGN_STATE.selectedLibId)) {
          DESIGN_STATE.selectedLibId = data.libraries[0].id;
        }
      }
    }
  } catch (err) {
    console.warn('Using fallback manifest:', err);
    DESIGN_STATE.manifest = FALLBACK_MANIFEST;
  }
  return DESIGN_STATE.manifest;
}

export function resolveToothUrl(fdi, restorationType = 'crown') {
  const lib = getActiveLibrary();
  const available = new Set(lib.teeth || []);
  let resolvedFdi = Number(fdi) || 16;
  let note = '';

  if (!available.has(resolvedFdi)) {
    if (resolvedFdi === 38 && available.has(37)) { resolvedFdi = 37; note = ' (#37 shape)'; }
    else if (resolvedFdi === 48 && available.has(47)) { resolvedFdi = 47; note = ' (#47 shape)'; }
    else if (available.size > 0) {
      resolvedFdi = Array.from(available)[0];
      note = ` (#${resolvedFdi} shape)`;
    }
  }

  if (restorationType === 'pontic' && Array.isArray(lib.pontics) && lib.pontics.includes(resolvedFdi)) {
    return { url: `${lib.path}/pontics/tooth-${resolvedFdi}.glb`, resolvedFdi, note };
  }
  return { url: `${lib.path}/tooth-${resolvedFdi}.glb`, resolvedFdi, note };
}

function fetchGlbFirstGeometry(url) {
  return new Promise((resolve, reject) => {
    gltfLoader.load(
      url,
      (gltf) => {
        let bestGeo = null;
        gltf.scene.updateMatrixWorld(true);
        gltf.scene.traverse((child) => {
          if (child.isMesh && child.geometry?.attributes?.position) {
            if (!bestGeo || child.geometry.attributes.position.count > bestGeo.attributes.position.count) {
              bestGeo = child.geometry.clone();
              bestGeo.applyMatrix4(child.matrixWorld);
            }
          }
        });
        if (!bestGeo) reject(new Error('Empty GLB mesh'));
        else resolve(bestGeo);
      },
      undefined,
      reject
    );
  });
}

function prepareCrownOnlyLibraryShell(rawGeo, fdi, libId) {
  const geo = rawGeo.clone();
  if (libId === 'dannydesigner_5') geo.rotateX(-Math.PI / 2);

  geo.computeBoundingBox();
  const box = geo.boundingBox;
  const center = box.getCenter(new THREE.Vector3());
  const size = box.getSize(new THREE.Vector3());
  const isUpper = (Number(fdi) || 16) < 30;

  const posAttr = geo.attributes.position;
  const idxAttr = geo.index;
  const weldMap = new Map();
  const rawToW = new Int32Array(posAttr.count).fill(-1);
  const wCoords = [];
  const scaleNorm = Math.max(size.x, size.y, size.z) || 1.0;
  const invQ = 4000.0 / scaleNorm;

  function getW(i) {
    let w = rawToW[i];
    if (w !== -1) return w;
    const x = posAttr.getX(i) - center.x;
    const yRaw = posAttr.getY(i) - center.y;
    const y = isUpper ? -yRaw : yRaw;
    const z = posAttr.getZ(i) - center.z;
    const key = `${Math.round(x * invQ)},${Math.round(y * invQ)},${Math.round(z * invQ)}`;
    w = weldMap.get(key);
    if (w === undefined) {
      w = wCoords.length / 3;
      weldMap.set(key, w);
      wCoords.push(x, y, z);
    }
    rawToW[i] = w;
    return w;
  }

  const yCut = (-size.y * 0.5) + size.y * 0.12;
  const triCount = idxAttr ? Math.floor(idxAttr.count / 3) : Math.floor(posAttr.count / 3);
  const keptTris = [];

  for (let t = 0; t < triCount; t++) {
    const o0 = idxAttr ? idxAttr.getX(t * 3) : t * 3;
    const o1 = idxAttr ? idxAttr.getX(t * 3 + 1) : t * 3 + 1;
    const o2 = idxAttr ? idxAttr.getX(t * 3 + 2) : t * 3 + 2;
    const a = getW(o0), b = getW(o1), c = getW(o2);
    if (a === b || b === c || c === a) continue;
    if (wCoords[a * 3 + 1] >= yCut && wCoords[b * 3 + 1] >= yCut && wCoords[c * 3 + 1] >= yCut) {
      if (isUpper) keptTris.push(a, c, b);
      else keptTris.push(a, b, c);
    }
  }
  if (keptTris.length < 48) return null;

  const remap = new Map();
  const cPos = [];
  const cIdx = [];
  function mapV(v) {
    let id = remap.get(v);
    if (id !== undefined) return id;
    id = cPos.length / 3;
    remap.set(v, id);
    cPos.push(wCoords[v * 3], wCoords[v * 3 + 1], wCoords[v * 3 + 2]);
    return id;
  }
  for (let i = 0; i < keptTris.length; i++) cIdx.push(mapV(keptTris[i]));

  const topo = buildTopologyFromIndexedFloat64(new Float64Array(cPos), new Uint32Array(cIdx), 1.0);
  const rimLoop = extractLargestOrderedBoundaryLoop(
    topo,
    new THREE.Vector3(0, yCut, 0),
    new THREE.Vector3(1, 0, 0),
    new THREE.Vector3(0, 0, 1)
  );
  if (rimLoop.length < 10) return null;

  let rimR = 0, rimY = 0, maxY = -Infinity;
  for (let i = 0; i < rimLoop.length; i++) {
    const v3 = rimLoop[i] * 3;
    rimR += Math.hypot(topo.positions[v3], topo.positions[v3 + 2]);
    rimY += topo.positions[v3 + 1];
  }
  rimR /= rimLoop.length;
  rimY /= rimLoop.length;
  for (let i = 0; i < topo.nV; i++) {
    if (topo.positions[i * 3 + 1] > maxY) maxY = topo.positions[i * 3 + 1];
  }

  geo.dispose();
  return { topo, rimLoop, rimRadius: Math.max(1e-4, rimR), rimY, crownHeight: Math.max(1e-4, maxY - rimY) };
}

function buildPolarProfileFromShell(shell) {
  if (!shell?.topo) return null;
  const { topo, rimY, rimRadius, crownHeight } = shell;
  const U_BINS = 56, V_BINS = 14;
  const radialMultiplierGrid = new Float32Array(U_BINS * V_BINS).fill(1.0);
  const occlusalReliefGrid = new Float32Array(U_BINS).fill(0.0);
  const counts = new Uint16Array(U_BINS * V_BINS);

  for (let i = 0; i < topo.nV; i++) {
    const vx = topo.positions[i * 3];
    const vy = topo.positions[i * 3 + 1] - rimY;
    const vz = topo.positions[i * 3 + 2];
    const hNorm = vy / Math.max(1e-4, crownHeight);
    if (hNorm < 0 || hNorm > 1.15) continue;

    let ang = Math.atan2(vz, vx);
    if (ang < 0) ang += Math.PI * 2;
    const uIdx = Math.min(U_BINS - 1, Math.floor((ang / (Math.PI * 2)) * U_BINS));
    const vIdx = Math.min(V_BINS - 1, Math.floor(Math.min(0.99, hNorm) * V_BINS));

    const rNorm = Math.hypot(vx, vz) / Math.max(1e-4, rimRadius);
    const cell = vIdx * U_BINS + uIdx;
    radialMultiplierGrid[cell] = (radialMultiplierGrid[cell] * counts[cell] + rNorm) / (counts[cell] + 1);
    counts[cell]++;

    if (hNorm > 0.62) occlusalReliefGrid[uIdx] = Math.max(occlusalReliefGrid[uIdx], (hNorm - 0.72) * 1.45);
  }
  return { radialMultiplierGrid, occlusalReliefGrid, U_BINS, V_BINS };
}

export async function loadLibraryToothData(fdi, restorationType = 'crown') {
  const lib = getActiveLibrary();
  const key = `${lib.id}:${fdi}:${restorationType}`;
  if (toothDataCache.has(key)) return toothDataCache.get(key);

  const { url, resolvedFdi, note } = resolveToothUrl(fdi, restorationType);
  let rawGeo = null;
  let preparedShell = null;
  let sourceTag = '';

  try {
    rawGeo = await fetchGlbFirstGeometry(url);
    preparedShell = prepareCrownOnlyLibraryShell(rawGeo, resolvedFdi, lib.id);
    sourceTag = `${lib.name.split('(')[0].trim()}${note}`;
  } catch (err1) {
    try {
      rawGeo = await fetchGlbFirstGeometry(`./teeth/tooth-${Number(fdi) || 46}.glb`);
      preparedShell = prepareRealLibraryCrownShell(rawGeo, fdi);
      sourceTag = 'Atlas Tooth GLB';
    } catch (err2) {
      return null;
    }
  } finally {
    if (rawGeo) rawGeo.dispose();
  }

  if (!preparedShell) return null;
  const entry = { preparedShell, polarProfile: buildPolarProfileFromShell(preparedShell), sourceTag };
  toothDataCache.set(key, entry);
  return entry;
}

export function clearLibraryCache() {
  toothDataCache.clear();
}
