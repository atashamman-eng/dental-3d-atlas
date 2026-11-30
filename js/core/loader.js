/* ==========================================================================
   GLB Asset Loader (Draco + Meshopt), CDN Failover & Full Manifest Indexer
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
 * Indexes manifest.json meshes and teeth metadata into APP_STATE
 */
function indexManifestData(data) {
  if (!data || typeof data !== 'object') return;
  APP_STATE.manifestData = data;

  if (data.meshes && typeof data.meshes === 'object') {
    Object.entries(data.meshes).forEach(([meshKey, meta]) => {
      const cleanKey = meshKey.toLowerCase();
      APP_STATE.manifestMap[cleanKey] = { id: meshKey, ...meta };
      // Also index with underscore variant (e.g., tooth_11)
      APP_STATE.manifestMap[cleanKey.replace(/-/g, '_')] = { id: meshKey, ...meta };
    });
  }
}

/**
 * Fetches manifest.json from the fastest available CDN source
 */
export async function fetchManifest() {
  if (APP_STATE.manifestData && Object.keys(APP_STATE.manifestMap).length > 0) {
    return APP_STATE.manifestData;
  }

  for (const base of MODEL_SOURCES) {
    try {
      const response = await fetch(`${base}/manifest.json`);
      if (response.ok) {
        const data = await response.json();
        APP_STATE.preferredBase = base;
        indexManifestData(data);
        return data;
      }
    } catch (err) {
      // Continue to next fallback source
    }
  }
  return null;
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
