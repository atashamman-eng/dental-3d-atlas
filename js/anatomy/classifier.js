/* ==========================================================================
   Anatomical Mesh Classifier, FDI Extractor & Skull Vault Filter
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';

/**
 * Combines mesh name, parent hierarchy names, material names, and manifest metadata
 * into a single lowercase searchable tag string.
 */
export function getMeshTag(mesh) {
  const matName = Array.isArray(mesh.material)
    ? mesh.material.map(m => m?.name || '').join(' ')
    : (mesh.material?.name || '');

  let p = mesh.parent;
  let parentNames = '';
  let manifestMeta = '';

  while (p) {
    if (p.name) {
      parentNames += ' ' + p.name;
      const entry = APP_STATE.manifestMap[p.name.toLowerCase()];
      if (entry) {
        manifestMeta += ' ' + JSON.stringify(entry);
      }
    }
    p = p.parent;
  }

  const selfEntry = APP_STATE.manifestMap[(mesh.name || '').toLowerCase()];
  if (selfEntry) {
    manifestMeta += ' ' + JSON.stringify(selfEntry);
  }

  return `${mesh.name || ''} ${parentNames} ${matName} ${manifestMeta}`.toLowerCase();
}

/**
 * Extracts a valid FDI tooth number (11-18, 21-28, 31-38, 41-48)
 * while ignoring FMA anatomical ontology IDs (e.g., fma53120).
 */
export function extractStrictFdi(tag) {
  const explicitMatch = tag.match(/(?:tooth|fdi|t)[\s_\-]*([1-4][1-8])(?![0-9])/i);
  if (explicitMatch) {
    return parseInt(explicitMatch[1], 10);
  }

  const standaloneMatch = tag.match(/(?:^|[\s_\-\/])([1-4][1-8])(?:$|[\s_\-\.\/])/);
  if (standaloneMatch && !/fma[0-9]/.test(tag)) {
    return parseInt(standaloneMatch[1], 10);
  }

  return null;
}

/**
 * Excludes non-jaw cranial/skull bones ONLY when loading context.glb,
 * ensuring core.glb (Maxilla, Mandible, Gums, Teeth) is never filtered out.
 */
function isExcludedContextSkullBone(tag, sourceFile, meshColor) {
  if (sourceFile !== 'context') return false;

  if (/muscle|masseter|temporalis|pterygoid|masticat|disc|tmj|capsule|ligament|articular|buccinator|mylohyoid|digastric/.test(tag)) {
    return false;
  }

  if (/skull|cranium|calvaria|frontal|parietal|occipital|sphenoid|ethmoid|lacrimal|vomer|nasal|zygoma|temporal_bone|hyoid|vertebra|cervical|bone/.test(tag)) {
    return true;
  }

  if (meshColor) {
    const isReddishMuscle = (meshColor.r > meshColor.b * 1.15) && (meshColor.r > meshColor.g * 1.10);
    if (!isReddishMuscle) return true;
  }

  return false;
}

/**
 * Classifies a mesh from core.glb, neurovascular.glb, or context.glb
 * into one of the 10 realistic anatomical tissue categories.
 */
export function classifyJawMesh(mesh, sourceFile, midY) {
  mesh.frustumCulled = false;

  const tag = getMeshTag(mesh);
  const col = (!Array.isArray(mesh.material) && mesh.material?.color) ? mesh.material.color : null;

  if (isExcludedContextSkullBone(tag, sourceFile, col)) {
    mesh.userData.excludedSkull = true;
    return 'excluded';
  }

  const fdi = extractStrictFdi(tag);
  if (fdi) {
    mesh.userData.fdi = fdi;
  }

  const mBox = new THREE.Box3().setFromObject(mesh);
  const mCenter = mBox.getCenter(new THREE.Vector3());

  if (sourceFile === 'context') {
    return 'muscle';
  }

  if (sourceFile === 'neurovascular') {
    if (/vein|venous|plexus|jugular|retromandibular/.test(tag)) return 'vein';
    if (/artery|arterial|carotid|aorta|vessel|vascular/.test(tag)) return 'artery';
    if (/nerve|neuro|alveolar|lingual|trigeminal|palatine|mental|buccal|infraorbital/.test(tag)) return 'nerve';

    if (col) {
      if (col.b > col.r * 1.15 && col.b > col.g * 1.08) return 'vein';
      if (col.r > 0.55 && col.g > 0.45 && col.b < 0.38) return 'nerve';
      if (col.r > col.g * 1.3 && col.r > col.b * 1.3) return 'artery';
    }
    return 'nerve';
  }

  if (/pulp|canal|chamber/.test(tag)) return 'pulp';
  if (/nerve|neuro/.test(tag)) return 'nerve';
  if (/artery|arterial/.test(tag)) return 'artery';
  if (/vein|venous/.test(tag)) return 'vein';
  if (/muscle|masseter|temporalis|pterygoid|tmj|disc|capsule|ligament/.test(tag)) return 'muscle';
  if (/gingiva|gum|mucosa|periodont|soft|tissue/.test(tag)) return 'gums';
  if (/dentin|cementum|root/.test(tag) && !/canal/.test(tag)) return 'dentin';
  if (fdi || /enamel|tooth|teeth|crown|incisor|canine|premolar|molar|dentition/.test(tag)) return 'enamel';

  if (col) {
    if (col.r > col.g * 1.18 && col.r > col.b * 1.12 && col.g < 0.72) return 'gums';
    if (col.r > 0.88 && col.g > 0.86 && col.b > 0.82) return 'enamel';
  }

  if (/mandib|lower|inferior|mental/.test(tag)) return 'mandible';
  if (/maxilla|upper|palat|superior/.test(tag)) return 'maxilla';

  return (mCenter.y >= midY) ? 'maxilla' : 'mandible';
}

/**
 * Classifies internal meshes of an individual tooth (teeth/tooth-XX.glb)
 * into Enamel, Dentin, and Pulp Chamber / Root Canals.
 */
export function classifySingleToothMeshes(rootObj, fdi) {
  const meshes = [];
  rootObj.traverse(c => {
    if (c.isMesh) {
      c.frustumCulled = false;
      c.userData.fdi = fdi;
      meshes.push(c);
    }
  });

  if (meshes.length === 0) return;

  const totalBox = new THREE.Box3().setFromObject(rootObj);
  const totalSize = totalBox.getSize(new THREE.Vector3());
  const totalHeight = Math.max(totalSize.y, 0.001);

  const stats = meshes.map(m => {
    const b = new THREE.Box3().setFromObject(m);
    const s = b.getSize(new THREE.Vector3());
    return {
      mesh: m,
      tag: getMeshTag(m),
      vol: s.x * s.y * s.z,
      heightRatio: s.y / totalHeight
    };
  }).sort((a, b) => a.vol - b.vol);

  stats.forEach((st, idx) => {
    if (/pulp|nerve|canal|chamber|inner/.test(st.tag)) {
      st.mesh.userData.tissueType = 'pulp';
    } else if (/dentin|cementum|root/.test(st.tag)) {
      st.mesh.userData.tissueType = 'dentin';
    } else if (/enamel|crown|shell|outer/.test(st.tag)) {
      st.mesh.userData.tissueType = 'enamel';
    } else if (stats.length >= 3) {
      if (idx === 0) {
        st.mesh.userData.tissueType = 'pulp';
      } else if (st.heightRatio < 0.68) {
        st.mesh.userData.tissueType = 'enamel';
      } else {
        st.mesh.userData.tissueType = 'dentin';
      }
    } else if (stats.length === 2) {
      st.mesh.userData.tissueType = (idx === 0) ? 'pulp' : 'enamel';
    } else {
      st.mesh.userData.tissueType = 'enamel';
    }
  });
}
