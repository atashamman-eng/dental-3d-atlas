/* ==========================================================================
   Anatomical Classifier, Curved Superior/Inferior Dental Plexus & Root Canals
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
 * Rebuilds vertex normals only when missing or flat on bone/gingiva meshes
 */
export function ensureMeshNormals(mesh, forceRebuild = false) {
  const geo = mesh.geometry;
  if (!geo || !geo.attributes || !geo.attributes.position) return;
  if (geo.attributes.normal && !forceRebuild) return;

  const posAttr = geo.attributes.position;
  const count = posAttr.count;

  if (posAttr.isInterleavedBufferAttribute) {
    const floatPos = new Float32Array(count * 3);
    for (let i = 0; i < count; i++) {
      floatPos[i * 3] = posAttr.getX(i);
      floatPos[i * 3 + 1] = posAttr.getY(i);
      floatPos[i * 3 + 2] = posAttr.getZ(i);
    }
    geo.setAttribute('position', new THREE.BufferAttribute(floatPos, 3));
  }

  geo.computeVertexNormals();
}

/**
 * Paints smooth Crown (Pearly White Enamel) vs. Root (Warm Ivory Dentin)
 * vertex colors onto combined tooth meshes in core.glb.
 */
function applyCrownRootVertexColors(mesh, fdi, midY) {
  const geo = mesh.geometry;
  if (!geo || !geo.attributes || !geo.attributes.position) return;

  const posAttr = geo.attributes.position;
  const count = posAttr.count;
  const mBox = new THREE.Box3().setFromObject(mesh);
  const isUpper = fdi ? (fdi < 30) : (mBox.getCenter(new THREE.Vector3()).y >= midY);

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

  const tag = getMeshTag(mesh);
  const fdi = extractStrictFdi(tag);
  if (fdi) {
    mesh.userData.fdi = fdi;
    mesh.userData.isUpperArch = (fdi < 30);
  }

  const mBox = new THREE.Box3().setFromObject(mesh);
  const mCenter = mBox.getCenter(new THREE.Vector3());

  if (sourceFile === 'context') {
    ensureMeshNormals(mesh, false);
    mesh.userData.isUpperArch = (mCenter.y >= midY);
    return 'skull';
  }

  if (sourceFile === 'neurovascular') {
    // Filter out 3-point straight stick schematic non-dental nerves & unbranched schematic upper lines
    if (
      /ophthalmic|facial[-_](nerve|temporal|zygomatic|buccal|marginal|cervical)|glossopharyngeal|vagus|hypoglossal|mandibular[-_]canal/.test(tag) ||
      /(anterior|middle|posterior)[-_]superior[-_]alveolar[-_]nerve|greater[-_]palatine[-_]nerve|nasopalatine[-_]nerve/.test(tag)
    ) {
      mesh.userData.excludedSleeve = true;
      mesh.visible = false;
      return 'excluded';
    }

    ensureMeshNormals(mesh, false);

    const isUpperNeuro = /maxillary|superior|infraorbital|palatine|nasopalatine|pterygoid[-_]plexus|trigeminal/.test(tag)
      || (!/inferior|mandibular|mental|incisive|lingual|mylohyoid|facial|carotid|jugular|retromandibular/.test(tag) && mCenter.y >= midY);

    mesh.userData.isUpperArch = isUpperNeuro;

    if (/artery|vein|plexus|carotid|jugular|vascular|vessel/.test(tag)) {
      return isUpperNeuro ? 'vessel_upper' : 'vessel_lower';
    }
    return isUpperNeuro ? 'nerve_upper' : 'nerve_lower';
  }

  if (/gingiva[-_]upper/.test(tag)) {
    ensureMeshNormals(mesh, true);
    mesh.userData.isUpperArch = true;
    return 'gums';
  }
  if (/gingiva[-_]lower/.test(tag)) {
    ensureMeshNormals(mesh, true);
    mesh.userData.isUpperArch = false;
    return 'gums';
  }
  if (/gingiva|gum|mucosa/.test(tag)) {
    ensureMeshNormals(mesh, true);
    mesh.userData.isUpperArch = (mCenter.y >= midY);
    return 'gums';
  }

  if (fdi || /tooth[-_][1-4][1-8]|enamel/.test(tag)) {
    ensureMeshNormals(mesh, true);
    if (mesh.userData.isUpperArch === undefined) {
      mesh.userData.isUpperArch = (mCenter.y >= midY);
    }
    applyCrownRootVertexColors(mesh, fdi, midY);
    return 'enamel';
  }

  if (/maxilla[-_](right|left)|maxillary[-_]alveolar[-_]process/.test(tag)) {
    ensureMeshNormals(mesh, true);
    mesh.userData.isUpperArch = true;
    return 'maxilla';
  }

  if (/sinus/.test(tag)) {
    ensureMeshNormals(mesh, false);
    mesh.userData.isUpperArch = true;
    return 'skull';
  }

  if (/mandible|mandibular/.test(tag)) {
    ensureMeshNormals(mesh, true);
    mesh.userData.isUpperArch = false;
    return 'mandible';
  }

  ensureMeshNormals(mesh, true);
  const isUpperFallback = mCenter.y >= midY;
  mesh.userData.isUpperArch = isUpperFallback;
  return isUpperFallback ? 'maxilla' : 'mandible';
}

/**
 * Helper to create a smooth curved tube mesh
 */
function createCurvedTubeMesh(points, radius, tubularSegments, radialSegments, tissueType, isUpper, fdi = null) {
  const curve = new THREE.CatmullRomCurve3(points, false, 'centripetal', 0.5);
  const geo = new THREE.TubeGeometry(curve, tubularSegments, radius, radialSegments, false);
  const mesh = new THREE.Mesh(geo);
  mesh.userData.tissueType = tissueType;
  mesh.userData.isUpperArch = isUpper;
  if (fdi) mesh.userData.fdi = fdi;
  mesh.frustumCulled = false;
  return mesh;
}

/**
 * Builds:
 * 1. Organically curved Upper Jaw Superior Alveolar Nerve Plexus (PSA, MSA, ASA)
 *    + Curved yellow dental branches entering every upper tooth root apex (11-18, 21-28).
 * 2. Curved Lower Jaw yellow dental branches entering every lower tooth root apex (31-38, 41-48).
 * 3. Anatomically curved Red Root Canals + Pulp Horns inside all 32 teeth (no straight sticks or balls).
 */
export function buildProceduralDentalNerves(manifestData) {
  const nerveGroup = new THREE.Group();
  nerveGroup.name = 'ProceduralDentalNervesGroup';

  if (!manifestData || !manifestData.teeth) {
    return nerveGroup;
  }

  // 1. Build Curved Upper Jaw Superior Alveolar Nerve Plexus & Root Feeder Branches
  const upperSides = [
    {
      side: 'right',
      fdis: [18, 17, 16, 15, 14, 13, 12, 11],
      trunkOrigin: new THREE.Vector3(-2.097, 4.959, -1.998),
      psaLoop: new THREE.Vector3(-2.65, 3.72, -2.52),
      msaOrigin: new THREE.Vector3(-2.78, 4.18, -0.55),
      asaOrigin: new THREE.Vector3(-2.55, 3.32, 1.08),
      signX: -1
    },
    {
      side: 'left',
      fdis: [28, 27, 26, 25, 24, 23, 22, 21],
      trunkOrigin: new THREE.Vector3(1.964, 4.953, -1.995),
      psaLoop: new THREE.Vector3(2.52, 3.72, -2.52),
      msaOrigin: new THREE.Vector3(2.65, 4.18, -0.55),
      asaOrigin: new THREE.Vector3(2.42, 3.32, 1.08),
      signX: 1
    }
  ];

  upperSides.forEach(cfg => {
    const plexusNodes = [];

    cfg.fdis.forEach((fdi, idx) => {
      const tData = manifestData.teeth[String(fdi)];
      const apex = tData?.landmarks?.apex;
      if (!apex) return;

      const apexVec = new THREE.Vector3(...apex);
      const waveY = 0.52 + Math.sin(idx * 0.85) * 0.08;
      const plexusPt = new THREE.Vector3(
        apexVec.x + cfg.signX * 0.14,
        apexVec.y + waveY,
        apexVec.z + 0.06
      );
      plexusNodes.push({ fdi, tData, apexVec, plexusPt });
    });

    if (plexusNodes.length > 0) {
      // Main curved Superior Dental Plexus Arch (PSA + Plexus)
      const mainArchPoints = [
        cfg.trunkOrigin,
        cfg.psaLoop,
        ...plexusNodes.map(n => n.plexusPt)
      ];
      nerveGroup.add(createCurvedTubeMesh(mainArchPoints, 0.044, 56, 8, 'nerve_upper', true));

      // Curved Middle Superior Alveolar (MSA) branch into premolar plexus
      if (plexusNodes.length >= 5) {
        const premolarTarget = plexusNodes[3].plexusPt.clone().lerp(plexusNodes[4].plexusPt, 0.5);
        const msaMid = cfg.msaOrigin.clone().lerp(premolarTarget, 0.5);
        msaMid.x += cfg.signX * 0.24;
        msaMid.z += 0.18;
        nerveGroup.add(createCurvedTubeMesh([cfg.trunkOrigin, cfg.msaOrigin, msaMid, premolarTarget], 0.036, 24, 8, 'nerve_upper', true));
      }

      // Curved Anterior Superior Alveolar (ASA) branch into canine/incisor plexus
      if (plexusNodes.length >= 7) {
        const canineNode = plexusNodes[5].plexusPt;
        const incisorNode = plexusNodes[7].plexusPt;
        const asaMid1 = cfg.asaOrigin.clone().lerp(canineNode, 0.5);
        asaMid1.x += cfg.signX * 0.18;
        asaMid1.z += 0.22;
        nerveGroup.add(createCurvedTubeMesh([cfg.asaOrigin, asaMid1, canineNode, incisorNode], 0.038, 28, 8, 'nerve_upper', true));
      }

      // Individual S-curved yellow feeder branches from the plexus into every upper tooth root apex
      plexusNodes.forEach(({ fdi, tData, plexusPt }) => {
        const lm = tData.landmarks || {};
        const buccal = new THREE.Vector3(...(tData.frame?.buccal || [cfg.signX, 0, 0]));
        const mesial = new THREE.Vector3(...(tData.frame?.mesial || [0, 0, 1]));

        const foramina = Object.entries(lm)
          .filter(([k]) => k.startsWith('apical-foramen'))
          .map(([, pt]) => new THREE.Vector3(...pt));

        if (foramina.length === 0 && lm.apex) {
          foramina.push(new THREE.Vector3(...lm.apex));
        }

        foramina.forEach((foramenVec, rIdx) => {
          const c1 = plexusPt.clone().lerp(foramenVec, 0.35)
            .addScaledVector(buccal, 0.12)
            .addScaledVector(mesial, (rIdx % 2 === 0 ? 1 : -1) * 0.07);
          const c2 = plexusPt.clone().lerp(foramenVec, 0.72)
            .addScaledVector(buccal, -0.04);

          nerveGroup.add(createCurvedTubeMesh([plexusPt, c1, c2, foramenVec], 0.028, 14, 6, 'nerve_upper', true, fdi));
        });
      });
    }
  });

  // 2. Build Curved Lower Jaw Root Feeder Branches + 3. Curved Red Internal Dental Canals & Pulp Horns
  Object.entries(manifestData.teeth).forEach(([fdiStr, toothData]) => {
    const fdi = parseInt(fdiStr, 10);
    const lm = toothData.landmarks;
    if (!lm) return;

    const isUpper = fdi < 30;
    const cervical = lm['cervical-line'] || toothData.frame?.origin;
    const apex = lm['apex'];
    if (!cervical) return;

    const cervicalVec = new THREE.Vector3(...cervical);
    const buccal = new THREE.Vector3(...(toothData.frame?.buccal || [0, 0, 1])).normalize();
    const mesial = new THREE.Vector3(...(toothData.frame?.mesial || [1, 0, 0])).normalize();

    const chamberBounds = manifestData.meshes?.[`pulp-chamber-${fdi}`]?.bounds;
    let chamberCenter = cervicalVec.clone().add(new THREE.Vector3(0, isUpper ? -0.25 : 0.25, 0));

    if (chamberBounds) {
      const minB = new THREE.Vector3(...chamberBounds[0]);
      const maxB = new THREE.Vector3(...chamberBounds[1]);
      chamberCenter = minB.clone().add(maxB).multiplyScalar(0.5);
    }

    const foraminaEntries = Object.entries(lm)
      .filter(([k]) => k.startsWith('apical-foramen'));

    if (foraminaEntries.length === 0 && apex) {
      foraminaEntries.push(['apical-foramen-single', apex]);
    }

    const horns = Object.entries(lm)
      .filter(([k]) => k.startsWith('pulp-horn'))
      .map(([, pt]) => new THREE.Vector3(...pt));

    // For lower teeth (31-48), add S-curved yellow feeder branches rising from the mandibular canal into each root apex
    if (!isUpper) {
      foraminaEntries.forEach(([, pt], rIdx) => {
        const foramenVec = new THREE.Vector3(...pt);
        const trunkPt = new THREE.Vector3(
          foramenVec.x * 1.04,
          foramenVec.y - 0.38,
          foramenVec.z - 0.14
        );
        const mid1 = trunkPt.clone().lerp(foramenVec, 0.38)
          .addScaledVector(buccal, 0.09)
          .addScaledVector(mesial, (rIdx % 2 === 0 ? 1 : -1) * 0.06);
        const mid2 = trunkPt.clone().lerp(foramenVec, 0.74)
          .addScaledVector(buccal, -0.04);

        nerveGroup.add(createCurvedTubeMesh([trunkPt, mid1, mid2, foramenVec], 0.028, 12, 6, 'nerve_lower', false, fdi));
      });
    }

    // Build organically curved Red Root Canals inside each tooth (from apical foramen to pulp chamber)
    foraminaEntries.forEach(([key, pt], rIdx) => {
      const foramenVec = new THREE.Vector3(...pt);
      const canalSuffix = key.replace('apical-foramen-', '');
      const canalBounds = manifestData.meshes?.[`canal-${canalSuffix}-${fdi}`]?.bounds;

      // Natural anatomical curve control points
      const radialDir = foramenVec.clone().sub(cervicalVec);
      radialDir.y = 0;
      const radialLen = radialDir.length();
      if (radialLen > 0.001) {
        radialDir.divideScalar(radialLen);
      } else {
        radialDir.copy(buccal);
      }

      let midCanalPt = foramenVec.clone().lerp(cervicalVec, 0.48)
        .addScaledVector(radialDir, foraminaEntries.length > 1 ? 0.11 : 0.08)
        .addScaledVector(mesial, (rIdx % 2 === 0 ? -1 : 1) * 0.05);

      if (canalBounds) {
        const cMin = new THREE.Vector3(...canalBounds[0]);
        const cMax = new THREE.Vector3(...canalBounds[1]);
        const cMid = cMin.clone().add(cMax).multiplyScalar(0.5);
        midCanalPt.lerp(cMid, 0.55);
        midCanalPt.addScaledVector(buccal, 0.06);
      }

      const orificePt = cervicalVec.clone().lerp(chamberCenter, 0.45)
        .addScaledVector(radialDir, foraminaEntries.length > 1 ? 0.07 : 0.02);

      nerveGroup.add(
        createCurvedTubeMesh(
          [foramenVec, midCanalPt, orificePt, chamberCenter],
          0.046,
          18,
          8,
          'pulp',
          isUpper,
          fdi
        )
      );
    });

    // Build curved Pulp Chamber & Pulp Horns inside the crown (no spherical lollipop balls)
    if (horns.length > 0) {
      horns.forEach((hornVec, hIdx) => {
        const midHorn = chamberCenter.clone().lerp(hornVec, 0.5)
          .addScaledVector(buccal, (hIdx % 2 === 0 ? 1 : -1) * 0.03);
        nerveGroup.add(
          createCurvedTubeMesh(
            [cervicalVec, chamberCenter, midHorn, hornVec],
            0.052,
            10,
            8,
            'pulp',
            isUpper,
            fdi
          )
        );
      });
    } else {
      const crownTip = chamberCenter.clone().add(new THREE.Vector3(0, isUpper ? -0.22 : 0.22, 0));
      nerveGroup.add(
        createCurvedTubeMesh([cervicalVec, chamberCenter, crownTip], 0.055, 8, 8, 'pulp', isUpper, fdi)
      );
    }
  });

  return nerveGroup;
}

/**
 * Classifies single-tooth meshes (teeth/tooth-XX.glb) into 3 clean layers:
 * Enamel, Dentin, and Pulp (without adding any protruding bridge cylinders).
 */
export function classifySingleToothMeshes(rootObj, fdi) {
  const isUpper = Number(fdi) < 30;
  let chamberMesh = null;
  const canalMeshes = [];

  rootObj.traverse(c => {
    if (!c.isMesh) return;
    c.frustumCulled = false;
    ensureMeshNormals(c, true);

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
      c.userData.tissueType = 'dentin';
      c.userData.excludedSleeve = true;
      c.visible = false;
    } else {
      c.userData.tissueType = 'dentin';
    }
  });

  // For multi-rooted teeth ONLY (2+ canals), connect the pulp chamber to each canal orifice
  // strictly inside the tooth's world bounding box (never for single-canal teeth like Tooth 22).
  if (chamberMesh && canalMeshes.length >= 2 && chamberMesh.parent) {
    chamberMesh.parent.updateMatrixWorld(true);
    const chamberBox = new THREE.Box3().setFromObject(chamberMesh);
    const chamberCenterWorld = chamberBox.getCenter(new THREE.Vector3());

    canalMeshes.forEach((canalMesh, idx) => {
      const cBox = new THREE.Box3().setFromObject(canalMesh);
      const cCenter = cBox.getCenter(new THREE.Vector3());

      // Orifice point is at the coronal end of the canal bounding box closest to the pulp chamber
      const orificeWorld = new THREE.Vector3(
        THREE.MathUtils.lerp(cCenter.x, chamberCenterWorld.x, 0.25),
        isUpper ? (cBox.min.y + 0.05) : (cBox.max.y - 0.05),
        THREE.MathUtils.lerp(cCenter.z, chamberCenterWorld.z, 0.25)
      );

      // Safety check: only bridge if distance is strictly within the internal chamber (< 0.55 cm)
      if (chamberCenterWorld.distanceTo(orificeWorld) < 0.55) {
        const pLocal1 = chamberMesh.parent.worldToLocal(chamberCenterWorld.clone());
        const pLocal2 = chamberMesh.parent.worldToLocal(orificeWorld.clone());
        const midLocal = pLocal1.clone().lerp(pLocal2, 0.5);

        const curve = new THREE.CatmullRomCurve3([pLocal1, midLocal, pLocal2]);
        const bridgeGeo = new THREE.TubeGeometry(curve, 8, 0.068, 8, false);
        const bridgeMesh = new THREE.Mesh(bridgeGeo);
        bridgeMesh.name = `pulp-furcation-join-${fdi}-${idx}`;
        bridgeMesh.userData.tissueType = 'pulp';
        bridgeMesh.userData.fdi = fdi;
        bridgeMesh.userData.isUpperArch = isUpper;
        bridgeMesh.frustumCulled = false;

        chamberMesh.parent.add(bridgeMesh);
      }
    });
  }
}
