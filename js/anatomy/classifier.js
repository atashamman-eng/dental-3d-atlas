/* ==========================================================================
   Anatomical Classifier, Normal Rebuilder, Crown/Root Vertex Coloring & Pulp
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

/**
 * Rebuilds clean Float32 vertex normals so Gums, Maxilla, Mandible & Teeth
 * receive full 3D lighting instead of rendering as flat grey/dark silhouettes.
 */
export function ensureMeshNormals(mesh) {
  const geo = mesh.geometry;
  if (!geo || !geo.attributes || !geo.attributes.position) return;

  const posAttr = geo.attributes.position;
  const count = posAttr.count;

  if (posAttr.isInterleavedBufferAttribute || !(posAttr.array instanceof Float32Array)) {
    const floatPos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      floatPos[i * 3] = posAttr.getX(i);
      floatPos[i * 3 + 1] = posAttr.getY(i);
      floatPos[i * 3 + 2] = posAttr.getZ(i);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(floatPos, 3));
  }

  geo.deleteAttribute('normal');
  geo.computeVertexNormals();
}

/**
 * Paints smooth Crown (Pearly White Enamel) vs. Root (Warm Ivory Dentin)
 * vertex colors onto combined tooth meshes in core.glb using manifest CEJ data.
 */
function applyCrownRootVertexColors(mesh, fdi, midY) {
  const geo = mesh.geometry;
  if (!geo || !geo.attributes || !geo.attributes.position) return;

  const posAttr = geo.attributes.position;
  const count = posAttr.count;
  const isUpper = fdi ? (fdi < 30) : (new THREE.Box3().setFromObject(mesh).getCenter(new THREE.Vector3()).y >= midY);

  const mBox = new THREE.Box3().setFromObject(mesh);
  let cervicalY = isUpper
    ? (mBox.min.y + (mBox.max.y - mBox.min.y) * 0.42)
    : (mBox.min.y + (mBox.max.y - mBox.min.y) * 0.58);

  const manifestData = APP_STATE.manifestData;
  if (fdi && manifestData) {
    const enamelBounds = manifestData.meshes?.[`enamel-${fdi}`]?.bounds;
    const lmCervical = manifestData.teeth?.[String(fdi)]?.landmarks?.['cervical-line'];
    if (enamelBounds) {
      cervicalY = isUpper ? enamelBounds[1][1] : enamelBounds[0][1];
    } else if (lmCervical) {
      cervicalY = lmCervical[1];
    }
  }

  // Crown: Pearly White (#FFFFFF) | Root: Warm Anatomical Dentin/Cementum (#DFBC7A)
  const crownR = 1.0, crownG = 0.99, crownB = 0.96;
  const rootR = 0.87, rootG = 0.73, rootB = 0.47;
  const transitionHalfWidth = 0.14;

  const colors = new Float32Array(count * 3);
  const worldPos = new THREE.Vector3();

  for (let i = 0; i < count; i++) {
    worldPos.set(posAttr.getX(i), posAttr.getY(i), posAttr.getZ(i));
    mesh.localToWorld(worldPos);

    const signedDist = isUpper
      ? (worldPos.y - cervicalY)
      : (cervicalY - worldPos.y);

    const t = THREE.MathUtils.clamp((signedDist + transitionHalfWidth) / (2 * transitionHalfWidth), 0, 1);

    colors[i * 3] = THREE.MathUtils.lerp(crownR, rootR, t);
    colors[i * 3 + 1] = THREE.MathUtils.lerp(crownG, rootG, t);
    colors[i * 3 + 2] = THREE.MathUtils.lerp(crownB, rootB, t);
  }

  geo.setAttribute('color', new THREE.BufferAttribute(colors, 3));
}

export function classifyJawMesh(mesh, sourceFile, midY) {
  mesh.frustumCulled = false;
  ensureMeshNormals(mesh);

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
    applyCrownRootVertexColors(mesh, fdi, midY);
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
 * Builds complete, volumetric 3D Red Pulp Chambers + Root Canals for all 32 teeth
 * in the Full Jaw view (eliminating the '+' stick artifact).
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
    const chamberBounds = manifestData.meshes?.[`pulp-chamber-${fdi}`]?.bounds;

    let chamberCenter = cervicalVec.clone();
    if (chamberBounds) {
      const minB = new THREE.Vector3(...chamberBounds[0]);
      const maxB = new THREE.Vector3(...chamberBounds[1]);
      chamberCenter = minB.clone().add(maxB).multiplyScalar(0.5);
      const sizeB = maxB.clone().sub(minB);

      // Solid sculpted 3D Pulp Chamber body (no '+' sticks)
      const chamberGeo = new THREE.SphereGeometry(0.5, 14, 14);
      chamberGeo.scale(
        Math.max(sizeB.x * 0.85, 0.14),
        Math.max(sizeB.y * 0.92, 0.22),
        Math.max(sizeB.z * 0.85, 0.14)
      );
      const chamberMesh = new THREE.Mesh(chamberGeo);
      chamberMesh.position.copy(chamberCenter);
      chamberMesh.name = `dental-pulp-chamber-${fdi}`;
      chamberMesh.userData.tissueType = 'pulp';
      chamberMesh.userData.fdi = fdi;
      chamberMesh.userData.isUpperArch = isUpper;
      chamberMesh.frustumCulled = false;
      pulpGroup.add(chamberMesh);
    }

    const foramina = Object.entries(lm)
      .filter(([k]) => k.startsWith('apical-foramen'))
      .map(([, pt]) => new THREE.Vector3(...pt));

    if (foramina.length === 0 && apex) {
      foramina.push(new THREE.Vector3(...apex));
    }

    foramina.forEach((foramenVec) => {
      const midRoot = foramenVec.clone().lerp(cervicalVec, 0.52);
      const curve = new THREE.CatmullRomCurve3([
        foramenVec,
        midRoot,
        cervicalVec,
        chamberCenter
      ]);

      const tubeGeo = new THREE.TubeGeometry(curve, 18, 0.062, 10, false);
      const tubeMesh = new THREE.Mesh(tubeGeo);
      tubeMesh.name = `dental-nerve-canal-${fdi}`;
      tubeMesh.userData.tissueType = 'pulp';
      tubeMesh.userData.fdi = fdi;
      tubeMesh.userData.isUpperArch = isUpper;
      tubeMesh.frustumCulled = false;
      pulpGroup.add(tubeMesh);
    });
  });

  return pulpGroup;
}

/**
 * Bridges any physical gap in single-tooth GLB files between root canals and pulp chamber,
 * and groups the tooth into 3 clean layers:
 * 1. Enamel (White Crown)
 * 2. Dentin (Warm Ivory Root & Core — hiding duplicate PDL/Cementum sleeves)
 * 3. Pulp (Connected Red Pulp Chamber + Root Canals)
 */
export function classifySingleToothMeshes(rootObj, fdi) {
  const isUpper = Number(fdi) < 30;
  let chamberMesh = null;
  const canalMeshes = [];

  rootObj.traverse(c => {
    if (!c.isMesh) return;
    c.frustumCulled = false;
    ensureMeshNormals(c);

    c.userData.fdi = fdi;
    c.userData.isUpperArch = isUpper;
    c.userData.excludedSleeve = false;

    const tag = getMeshTag(c);

    if (/pulp|chamber/.test(tag)) {
      c.userData.tissueType = 'pulp';
      chamberMesh = c;
    } else if (/canal/.test(tag)) {
      c.userData.tissueType = 'pulp';
      canalMeshes.push(c);
    } else if (/enamel/.test(tag)) {
      c.userData.tissueType = 'enamel';
    } else if (/pdl|cementum/.test(tag)) {
      // Hide outer duplicate root sleeves so single-tooth separates into 3 clean parts
      c.userData.tissueType = 'dentin';
      c.userData.excludedSleeve = true;
      c.visible = false;
    } else {
      c.userData.tissueType = 'dentin';
    }
  });

  // Physically fuse root canals to the pulp chamber so they never float apart
  if (chamberMesh && canalMeshes.length > 0 && chamberMesh.parent) {
    const chamberBox = new THREE.Box3().setFromObject(chamberMesh);
    const chamberCenter = chamberBox.getCenter(new THREE.Vector3());
    const chamberSize = chamberBox.getSize(new THREE.Vector3());

    canalMeshes.forEach((canalMesh, idx) => {
      const cBox = new THREE.Box3().setFromObject(canalMesh);
      const posAttr = canalMesh.geometry?.attributes?.position;
      if (!posAttr) return;

      const orificeY = isUpper ? cBox.min.y : cBox.max.y;
      const band = Math.max((cBox.max.y - cBox.min.y) * 0.22, 0.08);
      const orificeCenter = new THREE.Vector3();
      let count = 0;

      for (let i = 0; i < posAttr.count; i++) {
        const vy = posAttr.getY(i);
        if (Math.abs(vy - orificeY) <= band) {
          orificeCenter.add(new THREE.Vector3(posAttr.getX(i), vy, posAttr.getZ(i)));
          count++;
        }
      }

      if (count > 0) {
        orificeCenter.divideScalar(count);
      } else {
        orificeCenter.copy(cBox.getCenter(new THREE.Vector3()));
      }

      const midBridge = new THREE.Vector3(
        THREE.MathUtils.lerp(chamberCenter.x, orificeCenter.x, 0.65),
        THREE.MathUtils.lerp(chamberCenter.y, orificeCenter.y, 0.55),
        THREE.MathUtils.lerp(chamberCenter.z, orificeCenter.z, 0.65)
      );

      const bridgeCurve = new THREE.CatmullRomCurve3([
        chamberCenter,
        midBridge,
        orificeCenter
      ]);

      const radius = Math.max(Math.min(chamberSize.x, chamberSize.z) * 0.24, 0.075);
      const bridgeGeo = new THREE.TubeGeometry(bridgeCurve, 12, radius, 10, false);
      const bridgeMesh = new THREE.Mesh(bridgeGeo);
      bridgeMesh.name = `pulp-canal-bridge-${fdi}-${idx}`;
      bridgeMesh.userData.tissueType = 'pulp';
      bridgeMesh.userData.fdi = fdi;
      bridgeMesh.userData.isUpperArch = isUpper;
      bridgeMesh.frustumCulled = false;

      chamberMesh.parent.add(bridgeMesh);
    });
  }
}
