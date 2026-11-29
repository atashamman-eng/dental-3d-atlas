/* ==========================================================================
   GLB Asset Loader (Draco + Meshopt), CDN Failover & Manifest Indexer
   ========================================================================== */

import { GLTFLoader } from 'three/addons/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/addons/loaders/DRACOLoader.js';
import { MeshoptDecoder } from 'three/addons/libs/meshopt_decoder.module.js';
import { MODEL_SOURCES, DRACO_DECODER_PATH, APP_STATE } from '../data/config.js';

const loaderEl = document.getElementById('loader');

const gltfLoader = new GLTFLoader();
const dracoLoader = new DRACOLoader();
dracoLoader.setDecoderPath(DRACO_DECODER_PATH);
gltfLoader.setDRACOLoader(dracoLoader);
gltfLoader.setMeshoptDecoder(MeshoptDecoder);

/**
 * Updates or hides the central loading/diagnostic status box
 */
export function setLoaderStatus(message, visible = true) {
  if (!loaderEl) return;
  if (message) {
    loaderEl.textContent = message;
  }
  loaderEl.classList.toggle('hidden', !visible);
  loaderEl.style.display = visible ? 'block' : 'none';
}

/**
 * Recursively indexes manifest.json entries by mesh/node ID
 */
function indexManifestEntries(obj) {
  if (!obj || typeof obj !== 'object') return;
  if (Array.isArray(obj)) {
    obj.forEach(item => indexManifestEntries(item));
    return;
  }

  const id = obj.id || obj.mesh || obj.name || obj.node || obj.key;
  if (typeof id === 'string') {
    APP_STATE.manifestMap[id.toLowerCase()] = obj;
  }

  Object.entries(obj).forEach(([k, v]) => {
    if (v && typeof v === 'object') {
      if (!v.id && !v.name) v.id = k;
      APP_STATE.manifestMap[k.toLowerCase()] = v;
      indexManifestEntries(v);
    }
  });
}

/**
 * Fetches manifest.json from the fastest available CDN source
 */
export async function fetchManifest() {
  if (Object.keys(APP_STATE.manifestMap).length > 0) {
    return APP_STATE.manifestMap;
  }

  for (const base of MODEL_SOURCES) {
    try {
      const response = await fetch(`${base}/manifest.json`);
      if (response.ok) {
        const data = await response.json();
        APP_STATE.preferredBase = base;
        indexManifestEntries(data);
        return APP_STATE.manifestMap;
      }
    } catch (err) {
      // Continue to next fallback source
    }
  }
  return APP_STATE.manifestMap;
}

/**
 * Promisified single-URL GLTF loader
 */
function loadFromUrl(url) {
  return new Promise((resolve, reject) => {
    gltfLoader.load(
      url,
      gltf => resolve(gltf.scene),
      undefined,
      err => reject(err)
    );
  });
}

/**
 * Loads a relative GLB path (e.g., 'core.glb' or 'teeth/tooth-11.glb')
 * with automatic CDN failover and source caching.
 */
export async function loadSingleGLB(relativePath) {
  const sources = APP_STATE.preferredBase
    ? [APP_STATE.preferredBase, ...MODEL_SOURCES.filter(s => s !== APP_STATE.preferredBase)]
    : MODEL_SOURCES;

  let lastError = null;
  for (const base of sources) {
    try {
      const sceneObj = await loadFromUrl(`${base}/${relativePath}`);
      APP_STATE.preferredBase = base;
      return sceneObj;
    } catch (err) {
      lastError = err;
    }
  }

  throw lastError || new Error(`Failed to load ${relativePath} from all sources.`);
}
