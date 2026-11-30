/* ==========================================================================
   Anatomical Mesh Classifier, Procedural 3D Dental Nerves & Skull Separator
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';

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

export function extractStrictFdi(tag) {
  const match = tag.match(/(?:tooth|enamel|dentin|cementum|pdl|pulp|canal)[\w\-]*?[\-_]([1-4][1-8])(?![0-9])/i)
    || tag.match(/(?:^|[\s_\-\/])([1-4][1-8])(?:$|[\s_\-\.\/])/);

  if (match && !/fma[0-9]/.test(tag)) {
    return parseInt(match[1], 10);
  }
  return null;
}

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

  if (sourceFile === 'context') {
    mesh.userData.isUpperArch = (mCenter.y >= midY);
    return 'skull';
  }

  if (sourceFile === 'neurovascular') {
    const isUpperNeuro = /maxillary|superior|infraorbital|palatine|nasopalatine|ophthalmic|pterygoid[-_]plexus|trigeminal/.test(tag)
      || (!/inferior|mandibular|mental|incisive|lingual|mylohyoid|facial|carotid|jugular|retromandibular|glossopharyngeal|vagus|hypoglossal/.test(tag) && mCenter.y >= midY);

    mesh.userData.isUpperArch = isUpperNeuro;

    if (/artery|vein|plexus|carotid|jugular|vascular|vessel/.test(tag)) {
      return isUpperNeuro ? 'vessel_upper' : 'vessel_lower';
    }
    return isUpperNeuro ? 'nerve_upper' : 'nerve_lower';
  }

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

  if (/maxilla[-_](right|left)|maxillary[-_]alveolar[-_]process/.test(tag)) {
    mesh.userData.isUpperArch = true;
    return 'maxilla';
  }

  if (/sinus/.test(tag)) {
    mesh.userData.isUpperArch = true;
    return 'skull';
  }

  if (/mandible|mandibular/.test(tag)) {
    mesh.userData.isUpperArch = false;
    return 'mandible';
  }

  const isUpperFallback = mCenter.y >= midY;
  mesh.userData.isUpperArch = isUpperFallback;
  return isUpperFallback ? 'maxilla' : 'mandible';
}

/**
 * Builds continuous, volumetric 3D Red Dental Nerves and Pulp Chambers
 * for all 32 teeth using manifest.json landmarks.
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

    const foramina = Object.entries(lm)
      .filter(([k]) => k.startsWith('apical-foramen'))
      .map(([, pt]) => new THREE.Vector3(...pt));

    if (foramina.length === 0 && apex) {
      foramina.push(new THREE.Vector3(...apex));
    }

    const horns = Object.entries(lm)
      .filter(([k]) => k.startsWith('pulp-horn'))
      .map(([, pt]) => new THREE.Vector3(...pt));

    const hornCenter = horns.length > 0
      ? horns.reduce((acc, v) => acc.add(v.clone()), new THREE.Vector3()).divideScalar(horns.length)
      : cervicalVec.clone().add(new THREE.Vector3(0, isUpper ? -0.35 : 0.35, 0));

    // Volumetric smooth root canals connecting apex directly to pulp chamber
    foramina.forEach((foramenVec) => {
      const midRoot = foramenVec.clone().lerp(cervicalVec, 0.5);
      const curve = new THREE.CatmullRomCurve3([
        foramenVec,
        midRoot,
        cervicalVec,
        hornCenter
      ]);

      const tubeGeo = new THREE.TubeGeometry(curve, 20, 0.065, 10, false);
      const tubeMesh = new THREE.Mesh(tubeGeo);
      tubeMesh.name = `dental-nerve-canal-${fdi}`;
      tubeMesh.userData.tissueType = 'pulp';
      tubeMesh.userData.fdi = fdi;
      tubeMesh.userData.isUpperArch = isUpper;
      tubeMesh.frustumCulled = false;
      pulpGroup.add(tubeMesh);
    });

    // Central Pulp Chamber volume
    horns.forEach((hornVec) => {
      const hornCurve = new THREE.CatmullRomCurve3([cervicalVec, hornCenter, hornVec]);
      const hornGeo = new THREE.TubeGeometry(hornCurve, 10, 0.058, 10, false);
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
