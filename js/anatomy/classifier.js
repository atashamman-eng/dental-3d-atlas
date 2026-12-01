/* ==========================================================================
   Anatomical Classifier, Rounded Pulp Chambers & Exact Canal-to-Pulp Fusion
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
 * 1. Curved Upper & Lower Jaw Alveolar Nerve Plexus + Root Apex Feeder Branches
 * 2. Smooth, Rounded 3D Pulp Chambers (no '+' sticks!) + Curved Root Canals for all 32 teeth
 */
export function buildProceduralDentalNerves(manifestData) {
  const nerveGroup = new THREE.Group();
  nerveGroup.name = 'ProceduralDentalNervesGroup';

  if (!manifestData || !manifestData.teeth) {
    return nerveGroup;
  }

  // 1. Curved Upper Jaw Superior Alveolar Plexus & Feeder Branches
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
      const mainArchPoints = [
        cfg.trunkOrigin,
        cfg.psaLoop,
        ...plexusNodes.map(n => n.plexusPt)
      ];
      nerveGroup.add(createCurvedTubeMesh(mainArchPoints, 0.044, 52, 8, 'nerve_upper', true));

      if (plexusNodes.length >= 5) {
        const premolarTarget = plexusNodes[3].plexusPt.clone().lerp(plexusNodes[4].plexusPt, 0.5);
        const msaMid = cfg.msaOrigin.clone().lerp(premolarTarget, 0.5);
        msaMid.x += cfg.signX * 0.24;
        msaMid.z += 0.18;
        nerveGroup.add(createCurvedTubeMesh([cfg.trunkOrigin, cfg.msaOrigin, msaMid, premolarTarget], 0.036, 20, 8, 'nerve_upper', true));
      }

      if (plexusNodes.length >= 7) {
        const canineNode = plexusNodes[5].plexusPt;
        const incisorNode = plexusNodes[7].plexusPt;
        const asaMid1 = cfg.asaOrigin.clone().lerp(canineNode, 0.5);
        asaMid1.x += cfg.signX * 0.18;
        asaMid1.z += 0.22;
        nerveGroup.add(createCurvedTubeMesh([cfg.asaOrigin, asaMid1, canineNode, incisorNode], 0.038, 24, 8, 'nerve_upper', true));
      }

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

          nerveGroup.add(createCurvedTubeMesh([plexusPt, c1, c2, foramenVec], 0.028, 12, 6, 'nerve_upper', true, fdi));
        });
      });
    }
  });

  // 2. Build Smooth Rounded Pulp Chambers + Curved Root Canals for all 32 teeth
  const sharedSphereGeo = new THREE.SphereGeometry(1, 16, 14);

  Object.entries(manifestData.teeth).forEach(([fdiStr, toothData]) => {
    const fdi = parseInt(fdiStr, 10);
    const lm = toothData.landmarks;
    if (!lm) return;

    const isUpper = fdi < 30;
    const toothNumberInQuad = fdi % 10; // 1..8
    const cervical = lm['cervical-line'] || toothData.frame?.origin;
    const apex = lm['apex'];
    if (!cervical) return;

    const cervicalVec = new THREE.Vector3(...cervical);
    const axisVec = new THREE.Vector3(...(toothData.frame?.axis || [0, isUpper ? -1 : 1, 0])).normalize();
    const buccal = new THREE.Vector3(...(toothData.frame?.buccal || [0, 0, 1])).normalize();
    const mesial = new THREE.Vector3(...(toothData.frame?.mesial || [1, 0, 0])).normalize();

    const chamberBounds = manifestData.meshes?.[`pulp-chamber-${fdi}`]?.bounds;
    let chamberCenter = cervicalVec.clone().addScaledVector(axisVec, 0.22);

    if (chamberBounds) {
      const minB = new THREE.Vector3(...chamberBounds[0]);
      const maxB = new THREE.Vector3(...chamberBounds[1]);
      chamberCenter = minB.clone().add(maxB).multiplyScalar(0.5);
    }

    // Create a smooth, rounded 3D Pulp Chamber capsule/ellipsoid aligned with the tooth axis (NO '+' sticks!)
    const chamberMesh = new THREE.Mesh(sharedSphereGeo);
    chamberMesh.position.copy(chamberCenter);
    chamberMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axisVec);

    if (toothNumberInQuad >= 6) {
      // Molars: Rounded pillow-shaped pulp chamber
      chamberMesh.scale.set(0.145, 0.17, 0.145);
    } else if (toothNumberInQuad >= 4) {
      // Premolars: Oval rounded pulp chamber
      chamberMesh.scale.set(0.105, 0.175, 0.115);
    } else {
      // Incisors & Canines: Sleek rounded spindle pulp chamber
      chamberMesh.scale.set(0.088, 0.19, 0.088);
    }

    chamberMesh.name = `dental-pulp-chamber-${fdi}`;
    chamberMesh.userData.tissueType = 'pulp';
    chamberMesh.userData.fdi = fdi;
    chamberMesh.userData.isUpperArch = isUpper;
    chamberMesh.frustumCulled = false;
    nerveGroup.add(chamberMesh);

    const foraminaEntries = Object.entries(lm)
      .filter(([k]) => k.startsWith('apical-foramen'));

    if (foraminaEntries.length === 0 && apex) {
      foraminaEntries.push(['apical-foramen-single', apex]);
    }

    // Lower jaw yellow feeder branches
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

        nerveGroup.add(createCurvedTubeMesh([trunkPt, mid1, mid2, foramenVec], 0.028, 10, 6, 'nerve_lower', false, fdi));
      });
    }

    // Curved Red Root Canals smoothly entering the rounded Pulp Chamber
    foraminaEntries.forEach(([key, pt], rIdx) => {
      const foramenVec = new THREE.Vector3(...pt);
      const canalSuffix = key.replace('apical-foramen-', '');
      const canalBounds = manifestData.meshes?.[`canal-${canalSuffix}-${fdi}`]?.bounds;

      const radialDir = foramenVec.clone().sub(cervicalVec);
      radialDir.y = 0;
      const radialLen = radialDir.length();
      if (radialLen > 0.001) {
        radialDir.divideScalar(radialLen);
      } else {
        radialDir.copy(buccal);
      }

      let midCanalPt = foramenVec.clone().lerp(cervicalVec, 0.48)
        .addScaledVector(radialDir, foraminaEntries.length > 1 ? 0.10 : 0.06)
        .addScaledVector(mesial, (rIdx % 2 === 0 ? -1 : 1) * 0.04);

      if (canalBounds) {
        const cMin = new THREE.Vector3(...canalBounds[0]);
        const cMax = new THREE.Vector3(...canalBounds[1]);
        const cMid = cMin.clone().add(cMax).multiplyScalar(0.5);
        midCanalPt.lerp(cMid, 0.55);
      }

      const orificePt = cervicalVec.clone().lerp(chamberCenter, 0.5)
        .addScaledVector(radialDir, foraminaEntries.length > 1 ? 0.05 : 0.015);

      const canalRadius = toothNumberInQuad >= 6 ? 0.048 : 0.054;
      nerveGroup.add(
        createCurvedTubeMesh(
          [foramenVec, midCanalPt, orificePt, chamberCenter],
          canalRadius,
          16,
          8,
          'pulp',
          isUpper,
          fdi
        )
      );
    });
  });

  return nerveGroup;
}

/**
 * Classifies single-tooth meshes into 3 clean layers (Enamel, Dentin, Pulp)
 * and builds an exact World-Space vertex-matched bridge from EVERY canal's
 * coronal tip directly into the solid body of the pulp chamber.
 */
export function classifySingleToothMeshes(rootObj, fdi) {
  const isUpper = Number(fdi) < 30;
  let chamberMesh = null;
  const canalMeshes = [];

  rootObj.updateMatrixWorld(true);

  rootObj.traverse(c => {
    if (!c.isMesh) return;
    c.frustumCulled = false;
    ensureMeshNormals(c, true);

    c.userData.fdi = fdi;
    c.userData.isUpperArch = isUpper;
    c.userData.excludedSleeve = false;

    const meshName = (c.name || '').toLowerCase();
    const tag = getMeshTag(c);

    // Check meshName first so shared material names ('pulp') never misclassify canals as chambers
    if (/canal/.test(meshName) || (/canal/.test(tag) && !/chamber/.test(meshName))) {
      c.userData.tissueType = 'pulp';
      canalMeshes.push(c);
    } else if (/pulp|chamber/.test(meshName) || /pulp|chamber/.test(tag)) {
      c.userData.tissueType = 'pulp';
      chamberMesh = c;
    } else if (/enamel/.test(meshName) || /enamel/.test(tag)) {
      c.userData.tissueType = 'enamel';
    } else if (/pdl|cementum/.test(meshName) || /pdl|cementum/.test(tag)) {
      c.userData.tissueType = 'dentin';
      c.userData.excludedSleeve = true;
      c.visible = false;
    } else {
      c.userData.tissueType = 'dentin';
    }
  });

  if (!chamberMesh || canalMeshes.length === 0 || !chamberMesh.parent) {
    return;
  }

  chamberMesh.parent.updateMatrixWorld(true);
  const chamberBox = new THREE.Box3().setFromObject(chamberMesh);
  const chamberCenterWorld = chamberBox.getCenter(new THREE.Vector3());

  canalMeshes.forEach((canalMesh, idx) => {
    const posAttr = canalMesh.geometry?.attributes?.position;
    if (!posAttr || posAttr.count === 0) return;

    // 1. Transform all canal vertices to World Space
    const worldVerts = [];
    let minY = Infinity;
    let maxY = -Infinity;

    for (let i = 0; i < posAttr.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(posAttr, i);
      canalMesh.localToWorld(v);
      worldVerts.push(v);
      if (v.y < minY) minY = v.y;
      if (v.y > maxY) maxY = v.y;
    }

    const canalSpanY = Math.max(maxY - minY, 0.1);
    const coronalY = isUpper ? minY : maxY;
    const tipBand = Math.min(canalSpanY * 0.12, 0.07);
    const upstreamBand = Math.min(canalSpanY * 0.30, 0.22);

    // 2. Find exact 3D center and radius of the canal's coronal tip
    const tipVerts = [];
    const upstreamVerts = [];

    for (let i = 0; i < worldVerts.length; i++) {
      const v = worldVerts[i];
      const distY = Math.abs(v.y - coronalY);
      if (distY <= tipBand) {
        tipVerts.push(v);
      } else if (distY <= upstreamBand) {
        upstreamVerts.push(v);
      }
    }

    if (tipVerts.length === 0) return;

    const tipCenterWorld = new THREE.Vector3();
    tipVerts.forEach(v => tipCenterWorld.add(v));
    tipCenterWorld.divideScalar(tipVerts.length);

    let avgRadius = 0;
    tipVerts.forEach(v => {
      avgRadius += Math.hypot(v.x - tipCenterWorld.x, v.z - tipCenterWorld.z);
    });
    avgRadius = tipVerts.length > 0 ? (avgRadius / tipVerts.length) : 0.045;
    const tubeRadius = THREE.MathUtils.clamp(avgRadius * 1.05, 0.036, 0.068);

    const upstreamCenterWorld = new THREE.Vector3();
    if (upstreamVerts.length > 0) {
      upstreamVerts.forEach(v => upstreamCenterWorld.add(v));
      upstreamCenterWorld.divideScalar(upstreamVerts.length);
    } else {
      upstreamCenterWorld.copy(tipCenterWorld).add(new THREE.Vector3(0, isUpper ? 0.12 : -0.12, 0));
    }

    // 3. Compute target entry points deep inside the solid pulp chamber body directly below/above the canal tip
    const padX = Math.min((chamberBox.max.x - chamberBox.min.x) * 0.22, 0.05);
    const padZ = Math.min((chamberBox.max.z - chamberBox.min.z) * 0.22, 0.05);

    const entryX = THREE.MathUtils.clamp(
      THREE.MathUtils.lerp(tipCenterWorld.x, chamberCenterWorld.x, 0.28),
      chamberBox.min.x + padX,
      chamberBox.max.x - padX
    );
    const entryZ = THREE.MathUtils.clamp(
      THREE.MathUtils.lerp(tipCenterWorld.z, chamberCenterWorld.z, 0.28),
      chamberBox.min.z + padZ,
      chamberBox.max.z - padZ
    );

    const chamberRoofWorld = new THREE.Vector3(
      entryX,
      THREE.MathUtils.lerp(tipCenterWorld.y, chamberCenterWorld.y, 0.55),
      entryZ
    );

    const chamberDeepWorld = new THREE.Vector3(
      THREE.MathUtils.lerp(entryX, chamberCenterWorld.x, 0.55),
      chamberCenterWorld.y,
      THREE.MathUtils.lerp(entryZ, chamberCenterWorld.z, 0.55)
    );

    // Start slightly inside the canal tip so there is zero seam
    const startInsideCanalWorld = upstreamCenterWorld.clone().lerp(tipCenterWorld, 0.65);

    // Convert all World points to chamberMesh.parent Local Space
    const parentObj = chamberMesh.parent;
    const localPts = [
      parentObj.worldToLocal(startInsideCanalWorld.clone()),
      parentObj.worldToLocal(tipCenterWorld.clone()),
      parentObj.worldToLocal(chamberRoofWorld.clone()),
      parentObj.worldToLocal(chamberDeepWorld.clone())
    ];

    const bridgeCurve = new THREE.CatmullRomCurve3(localPts, false, 'centripetal', 0.5);
    const bridgeGeo = new THREE.TubeGeometry(bridgeCurve, 14, tubeRadius, 10, false);
    const bridgeMesh = new THREE.Mesh(bridgeGeo);
    bridgeMesh.name = `pulp-canal-bridge-${fdi}-${idx}`;
    bridgeMesh.userData.tissueType = 'pulp';
    bridgeMesh.userData.fdi = fdi;
    bridgeMesh.userData.isUpperArch = isUpper;
    bridgeMesh.frustumCulled = false;

    parentObj.add(bridgeMesh);
  });
}
