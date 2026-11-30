/* ==========================================================================
   Anatomical Mesh Classifier, Procedural 3D Dental Nerves & Skull Separator
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';

/**
 * Combines mesh name, parent hierarchy names, and manifest ID
 * into a single lowercase searchable identifier.
 */
export function getMeshTag(mesh) {
  const names = [mesh.name || ''];
  let p = mesh.parent;

  while (p) {
    if (p.name) names.push(p.name);
    p = p.parent;
  }

  if (!Array.isArray(mesh.material) && mesh.material?.name) {
    names.push(mesh.material.name);
  }

  return names.join(' ').toLowerCase();
}

/**
 * Extracts a valid FDI tooth number (11-18, 21-28, 31-38, 41-48)
 */
export function extractStrictFdi(tag) {
  const match = tag.match(/(?:tooth|enamel|dentin|cementum|pdl|pulp|canal)[\w\-]*?[\-_]([1-4][1-8])(?![0-9])/i)
    || tag.match(/(?:^|[\s_\-\/])([1-4][1-8])(?:$|[\s_\-\.\/])/);

  if (match && !/fma[0-9]/.test(tag)) {
    return parseInt(match[1], 10);
  }
  return null;
}

/**
 * Classifies meshes from core.glb, neurovascular.glb, and context.glb
 * into the exact anatomical layers requested in the Legend panel.
 */
export function classifyJawMesh(mesh, sourceFile, midY) {
  mesh.frustumCulled = false;
  const tag = getMeshTag(mesh);

  const fdi = extractStrictFdi(tag);
  if (fdi) {
    mesh.userData.fdi = fdi;
    mesh.userData.isUpperArch = (fdi < 30);
  }

  const mBox = new THREE.Box3().setFromObject(mesh);
  const mCenter = mBox.getCenter(new THREE.Vector3());

  // 1. context.glb -> Full Skull, Nasal/Facial Bones & Masticatory Context
  if (sourceFile === 'context') {
    mesh.userData.isUpperArch = (mCenter.y >= midY);
    return 'skull';
  }

  // 2. neurovascular.glb -> Upper/Lower Nerves (Yellow) & Upper/Lower Vessels
  if (sourceFile === 'neurovascular') {
    const isUpperNeuro = /maxillary|superior|infraorbital|palatine|nasopalatine|ophthalmic|pterygoid[-_]plexus|trigeminal/.test(tag)
      || (!/inferior|mandibular|mental|incisive|lingual|mylohyoid|facial|carotid|jugular|retromandibular|glossopharyngeal|vagus|hypoglossal/.test(tag) && mCenter.y >= midY);

    mesh.userData.isUpperArch = isUpperNeuro;

    if (/artery|vein|plexus|carotid|jugular|vascular|vessel/.test(tag)) {
      return isUpperNeuro ? 'vessel_upper' : 'vessel_lower';
    }
    return isUpperNeuro ? 'nerve_upper' : 'nerve_lower';
  }

  // 3. core.glb -> Gingiva, 32 Teeth, Strictly Maxilla, Strictly Mandible
  if (/gingiva[-_]upper/.test(tag)) {
    mesh.userData.isUpperArch = true;
    return 'gums';
  }
  if (/gingiva[-_]lower/.test(tag)) {
    mesh.userData.isUpperArch = false;
    return 'gums';
  }
  if (/gingiva|gum|mucosa/.test(tag)) {
    mesh.userData.isUpperArch = (mCenter.y >= midY);
    return 'gums';
  }

  if (fdi || /tooth[-_][1-4][1-8]|enamel/.test(tag)) {
    if (mesh.userData.isUpperArch === undefined) {
      mesh.userData.isUpperArch = (mCenter.y >= midY);
    }
    return 'enamel';
  }

  // Strictly Upper Jaw Bone (Maxilla & Maxillary Alveolar Process ONLY — exclude sinuses/skull)
  if (/maxilla[-_](right|left)|maxillary[-_]alveolar[-_]process/.test(tag)) {
    mesh.userData.isUpperArch = true;
    return 'maxilla';
  }

  // Maxillary sinuses belong to the full cranial/skull context so they don't clutter pure Maxilla bone
  if (/sinus/.test(tag)) {
    mesh.userData.isUpperArch = true;
    return 'skull';
  }

  // Strictly Lower Jaw Bone (Mandible body, alveolar process & condyles)
  if (/mandible|mandibular/.test(tag)) {
    mesh.userData.isUpperArch = false;
    return 'mandible';
  }

  const isUpperFallback = mCenter.y >= midY;
  mesh.userData.isUpperArch = isUpperFallback;
  return isUpperFallback ? 'maxilla' : 'mandible';
}

/**
 * Builds procedural 3D Red Dental Nerves (Root Canals & Pulp Chambers)
 * for all 32 teeth directly inside the Full Jaw view using manifest.json landmarks.
 */
export function buildProceduralDentalNerves(manifestData) {
  const pulpGroup = new THREE.Group();
  pulpGroup.name = 'ProceduralDentalNervesGroup';

  if (!manifestData || !manifestData.teeth) {
    return pulpGroup;
  }

  Object.entries(manifestData.teeth).forEach(([fdiStr, toothData]) => {
    const fdi = parseInt(fdiStr, 10);
    const lm = toothData.landmarks;
    if (!lm) return;

    const isUpper = fdi < 30;
    const cervical = lm['cervical-line'] || toothData.frame?.origin;
    const apex = lm['apex'];
    if (!cervical) return;

    const cervicalVec = new THREE.Vector3(...cervical);

    // Collect all apical foramina for multi-rooted or single-rooted teeth
    const foramina = Object.entries(lm)
      .filter(([k]) => k.startsWith('apical-foramen'))
      .map(([, pt]) => new THREE.Vector3(...pt));

    if (foramina.length === 0 && apex) {
      foramina.push(new THREE.Vector3(...apex));
    }

    // Collect pulp horns in the crown
    const horns = Object.entries(lm)
      .filter(([k]) => k.startsWith('pulp-horn'))
      .map(([, pt]) => new THREE.Vector3(...pt));

    consthornCenter = horns.length > 0
      ? horns.reduce((acc, v) => acc.add(v.clone()), new THREE.Vector3()).divideScalar(horns.length)
      : cervicalVec.clone().add(new THREE.Vector3(0, isUpper ? -0.35 : 0.35, 0));

    // Create 3D Root Canal tubes from each apical foramen through cervical line to pulp chamber
    foramina.forEach((foramenVec) => {
      const midRoot = foramenVec.clone().lerp(cervicalVec, 0.52);
      const curve = new THREE.CatmullRomCurve3([
        foramenVec,
        midRoot,
        cervicalVec,
        consthornCenter
      ]);

      const tubeGeo = new THREE.TubeGeometry(curve, 16, 0.055, 8, false);
      const tubeMesh = new THREE.Mesh(tubeGeo);
      tubeMesh.name = `dental-nerve-canal-${fdi}`;
      tubeMesh.userData.tissueType = 'pulp';
      tubeMesh.userData.fdi = fdi;
      tubeMesh.userData.isUpperArch = isUpper;
      tubeMesh.frustumCulled = false;
      pulpGroup.add(tubeMesh);
    });

    // Create Pulp Chamber & Pulp Horn extensions inside the crown
    horns.forEach((hornVec) => {
      const hornCurve = new THREE.CatmullRomCurve3([cervicalVec, consthornCenter, hornVec]);
      const hornGeo = new THREE.TubeGeometry(hornCurve, 8, 0.048, 8, false);
      const hornMesh = new THREE.Mesh(hornGeo);
      hornMesh.name = `dental-pulp-horn-${fdi}`;
      hornMesh.userData.tissueType = 'pulp';
      hornMesh.userData.fdi = fdi;
      hornMesh.userData.isUpperArch = isUpper;
      hornMesh.frustumCulled = false;
      pulpGroup.add(hornMesh);
    });
  });

  return pulpGroup;
}

/**
 * Classifies all 7 anatomical sub-layers of an individual tooth (teeth/tooth-XX.glb)
 * and records exact sub-layer tags so Separate (Explode) has zero overlap.
 */
export function classifySingleToothMeshes(rootObj, fdi) {
  rootObj.traverse(c => {
    if (!c.isMesh) return;
    c.frustumCulled = false;
    c.userData.fdi = fdi;
    c.userData.isUpperArch = (Number(fdi) < 30);

    const tag = getMeshTag(c);

    if (/pulp|canal/.test(tag)) {
      c.userData.tissueType = 'pulp';
      c.userData.subLayer = /chamber/.test(tag) ? 'pulp-chamber' : 'root-canal';
    } else if (/enamel/.test(tag)) {
      c.userData.tissueType = 'enamel';
      c.userData.subLayer = 'enamel';
    } else if (/pdl/.test(tag)) {
      c.userData.tissueType = 'dentin';
      c.userData.subLayer = 'pdl';
    } else if (/cementum/.test(tag)) {
      c.userData.tissueType = 'dentin';
      c.userData.subLayer = 'cementum';
    } else if (/radicular/.test(tag)) {
      c.userData.tissueType = 'dentin';
      c.userData.subLayer = 'dentin-radicular';
    } else {
      c.userData.tissueType = 'dentin';
      c.userData.subLayer = 'dentin-coronal';
    }
  });
}
