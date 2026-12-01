/* ==========================================================================
   Fast Anatomical Classifier, Instant Pulp Softener & Canal-to-Pulp Fusion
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
 * Computes normals ONLY if missing so 900k-triangle core.glb never freezes mobile CPUs
 */
export function ensureMeshNormals(mesh) {
  const geo = mesh.geometry;
  if (!geo || !geo.attributes || !geo.attributes.position) return;
  if (geo.attributes.normal) return;
  geo.computeVertexNormals();
}

/**
 * Fast single-pass Crown (White) vs. Root (Warm Dentin) vertex coloring
 */
function applyCrownRootVertexColors(mesh, fdi, midY) {
  const geo = mesh.geometry;
  if (!geo || !geo.attributes || !geo.attributes.position) return;
  if (geo.attributes.color) return;

  const posAttr = geo.attributes.position;
  const count = posAttr.count;
  if (!geo.boundingBox) geo.computeBoundingBox();
  const bbox = geo.boundingBox;

  const isUpper = fdi ? (fdi < 30) : (((bbox.min.y + bbox.max.y) * 0.5) >= midY);
  let cervicalY = isUpper
    ? (bbox.min.y + (bbox.max.y - bbox.min.y) * 0.42)
    : (bbox.min.y + (bbox.max.y - bbox.min.y) * 0.58);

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
  const invSpan = 1.0 / 0.28;

  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const vy = posAttr.getY(i);
    const signedDist = isUpper ? (vy - cervicalY) : (cervicalY - vy);
    let t = (signedDist + 0.14) * invSpan;
    if (t < 0) t = 0;
    else if (t > 1) t = 1;

    colors[i * 3] = crownR + (rootR - crownR) * t;
    colors[i * 3 + 1] = crownG + (rootG - crownG) * t;
    colors[i * 3 + 2] = crownB + (rootB - crownB) * t;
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

  const geo = mesh.geometry;
  if (geo && !geo.boundingBox) geo.computeBoundingBox();
  const centerY = geo?.boundingBox
    ? ((geo.boundingBox.min.y + geo.boundingBox.max.y) * 0.5)
    : midY;

  if (sourceFile === 'context') {
    mesh.userData.isUpperArch = (centerY >= midY);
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

    const isUpperNeuro = /maxillary|superior|infraorbital|palatine|nasopalatine|pterygoid[-_]plexus|trigeminal/.test(tag)
      || (!/inferior|mandibular|mental|incisive|lingual|mylohyoid|facial|carotid|jugular|retromandibular/.test(tag) && centerY >= midY);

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
    mesh.userData.isUpperArch = (centerY >= midY);
    return 'gums';
  }

  if (fdi || /tooth[-_][1-4][1-8]|enamel/.test(tag)) {
    if (mesh.userData.isUpperArch === undefined) {
      mesh.userData.isUpperArch = (centerY >= midY);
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

  const isUpperFallback = centerY >= midY;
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

export function buildProceduralDentalNerves(manifestData) {
  const nerveGroup = new THREE.Group();
  nerveGroup.name = 'ProceduralDentalNervesGroup';

  if (!manifestData || !manifestData.teeth) {
    return nerveGroup;
  }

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
      nerveGroup.add(createCurvedTubeMesh(mainArchPoints, 0.044, 44, 8, 'nerve_upper', true));

      if (plexusNodes.length >= 5) {
        const premolarTarget = plexusNodes[3].plexusPt.clone().lerp(plexusNodes[4].plexusPt, 0.5);
        const msaMid = cfg.msaOrigin.clone().lerp(premolarTarget, 0.5);
        msaMid.x += cfg.signX * 0.24;
        msaMid.z += 0.18;
        nerveGroup.add(createCurvedTubeMesh([cfg.trunkOrigin, cfg.msaOrigin, msaMid, premolarTarget], 0.036, 18, 8, 'nerve_upper', true));
      }

      if (plexusNodes.length >= 7) {
        const canineNode = plexusNodes[5].plexusPt;
        const incisorNode = plexusNodes[7].plexusPt;
        const asaMid1 = cfg.asaOrigin.clone().lerp(canineNode, 0.5);
        asaMid1.x += cfg.signX * 0.18;
        asaMid1.z += 0.22;
        nerveGroup.add(createCurvedTubeMesh([cfg.asaOrigin, asaMid1, canineNode, incisorNode], 0.038, 20, 8, 'nerve_upper', true));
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

          nerveGroup.add(createCurvedTubeMesh([plexusPt, c1, c2, foramenVec], 0.028, 10, 6, 'nerve_upper', true, fdi));
        });
      });
    }
  });

  const sharedSphereGeo = new THREE.SphereGeometry(1, 14, 12);

  Object.entries(manifestData.teeth).forEach(([fdiStr, toothData]) => {
    const fdi = parseInt(fdiStr, 10);
    const lm = toothData.landmarks;
    if (!lm) return;

    const isUpper = fdi < 30;
    const toothNumberInQuad = fdi % 10;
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

    const chamberMesh = new THREE.Mesh(sharedSphereGeo);
    chamberMesh.position.copy(chamberCenter);
    chamberMesh.quaternion.setFromUnitVectors(new THREE.Vector3(0, 1, 0), axisVec);

    if (toothNumberInQuad >= 6) {
      chamberMesh.scale.set(0.145, 0.17, 0.145);
    } else if (toothNumberInQuad >= 4) {
      chamberMesh.scale.set(0.105, 0.175, 0.115);
    } else {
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
          14,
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
 * Ultra-fast (0.1ms) single-pass analytical L_inf -> L_2 ellipsoidal softener.
 * Converts the sharp rectangular pulp-chamber cube into a smooth, rounded
 * anatomical pulp cushion with analytical seam-free normals (zero CPU lag).
 */
function softenPulpChamberGeometry(chamberMesh, isUpper) {
  const geo = chamberMesh?.geometry;
  const posAttr = geo?.attributes?.position;
  if (!posAttr || posAttr.count === 0) return;

  if (!geo.boundingBox) geo.computeBoundingBox();
  const bbox = geo.boundingBox;

  const cx = (bbox.min.x + bbox.max.x) * 0.5;
  const cy = (bbox.min.y + bbox.max.y) * 0.5;
  const cz = (bbox.min.z + bbox.max.z) * 0.5;

  const hx = Math.max((bbox.max.x - bbox.min.x) * 0.5, 1e-4);
  const hy = Math.max((bbox.max.y - bbox.min.y) * 0.5, 1e-4);
  const hz = Math.max((bbox.max.z - bbox.min.z) * 0.5, 1e-4);

  const count = posAttr.count;
  const newPos = new Float32Array(count * 3);
  const newNorm = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const nx = (posAttr.getX(i) - cx) / hx;
    const ny = (posAttr.getY(i) - cy) / hy;
    const nz = (posAttr.getZ(i) - cz) / hz;

    // Map cube surface (L_infinity norm) smoothly onto an ellipsoid surface (L_2 norm)
    const m3 = Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz));
    const r3 = Math.hypot(nx, ny, nz);
    const sphereFactor = r3 > 1e-5 ? (m3 / r3) : 1.0;
    const blend = 0.82 * sphereFactor + 0.18;

    // Slight anatomical taper toward the occlusal crown side
    const crownSign = isUpper ? -ny : ny;
    const taperXZ = 1.0 - 0.10 * Math.max(0, crownSign);

    const sx = nx * blend * taperXZ;
    const sy = ny * blend;
    const sz = nz * blend * taperXZ;

    newPos[i * 3] = cx + sx * hx;
    newPos[i * 3 + 1] = cy + sy * hy;
    newPos[i * 3 + 2] = cz + sz * hz;

    // Analytical ellipsoid normal: 100% smooth shading without hard cube edges
    const gx = sx / hx;
    const gy = sy / hy;
    const gz = sz / hz;
    const gLen = Math.hypot(gx, gy, gz) || 1.0;

    newNorm[i * 3] = gx / gLen;
    newNorm[i * 3 + 1] = gy / gLen;
    newNorm[i * 3 + 2] = gz / gLen;
  }

  geo.setAttribute('position', new THREE.BufferAttribute(newPos, 3));
  geo.setAttribute('normal', new THREE.BufferAttribute(newNorm, 3));
  geo.computeBoundingBox();
  geo.computeBoundingSphere();
}

/**
 * Classifies single-tooth meshes into 3 clean layers (Enamel, Dentin, Pulp),
 * softens the boxy pulp chamber in 0.1ms, and fuses every canal (18, 27, 28, etc.)
 * directly from its open coronal mouth into the pulp chamber body.
 */
export function classifySingleToothMeshes(rootObj, fdi) {
  const isUpper = Number(fdi) < 30;
  let chamberMesh = null;
  const canalMeshes = [];

  rootObj.updateMatrixWorld(true);

  rootObj.traverse(c => {
    if (!c.isMesh) return;
    c.frustumCulled = false;
    ensureMeshNormals(c);

    c.userData.fdi = fdi;
    c.userData.isUpperArch = isUpper;
    c.userData.excludedSleeve = false;

    const meshName = (c.name || '').toLowerCase();
    const tag = getMeshTag(c);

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

  if (!chamberMesh) return;

  // 1. Instantly soften the boxy pulp chamber cube into a rounded organic form
  softenPulpChamberGeometry(chamberMesh, isUpper);

  if (canalMeshes.length === 0 || !chamberMesh.parent) return;

  const parentObj = chamberMesh.parent;
  parentObj.updateMatrixWorld(true);

  const chamberBox = new THREE.Box3().setFromObject(chamberMesh);
  const chamberCenterWorld = chamberBox.getCenter(new THREE.Vector3());

  // 2. Connect every canal's coronal mouth directly into the softened pulp chamber
  canalMeshes.forEach((canalMesh, idx) => {
    const posAttr = canalMesh.geometry?.attributes?.position;
    if (!posAttr || posAttr.count === 0) return;

    const count = posAttr.count;
    let minY = Infinity;
    let maxY = -Infinity;

    const tmp = new THREE.Vector3();
    for (let i = 0; i < count; i++) {
      tmp.fromBufferAttribute(posAttr, i);
      canalMesh.localToWorld(tmp);
      if (tmp.y < minY) minY = tmp.y;
      if (tmp.y > maxY) maxY = tmp.y;
    }

    const spanY = Math.max(maxY - minY, 0.1);
    const coronalY = isUpper ? minY : maxY;
    const tipBand = Math.min(spanY * 0.08, 0.055);
    const neckBand = Math.min(spanY * 0.22, 0.16);

    const tipCenterWorld = new THREE.Vector3();
    const neckCenterWorld = new THREE.Vector3();
    let tipCount = 0;
    let neckCount = 0;

    for (let i = 0; i < count; i++) {
      tmp.fromBufferAttribute(posAttr, i);
      canalMesh.localToWorld(tmp);
      const dy = Math.abs(tmp.y - coronalY);
      if (dy <= tipBand) {
        tipCenterWorld.add(tmp);
        tipCount++;
      } else if (dy <= neckBand) {
        neckCenterWorld.add(tmp);
        neckCount++;
      }
    }

    if (tipCount === 0) return;
    tipCenterWorld.divideScalar(tipCount);

    if (neckCount > 0) {
      neckCenterWorld.divideScalar(neckCount);
    } else {
      neckCenterWorld.copy(tipCenterWorld).add(new THREE.Vector3(0, isUpper ? 0.12 : -0.12, 0));
    }

    // Enter the pulp chamber directly below/above the canal tip, then curve to chamber center
    const furcationEntryWorld = new THREE.Vector3(
      THREE.MathUtils.lerp(tipCenterWorld.x, chamberCenterWorld.x, 0.35),
      THREE.MathUtils.lerp(tipCenterWorld.y, chamberCenterWorld.y, 0.52),
      THREE.MathUtils.lerp(tipCenterWorld.z, chamberCenterWorld.z, 0.35)
    );

    const deepCoreWorld = new THREE.Vector3(
      THREE.MathUtils.lerp(tipCenterWorld.x, chamberCenterWorld.x, 0.78),
      chamberCenterWorld.y,
      THREE.MathUtils.lerp(tipCenterWorld.z, chamberCenterWorld.z, 0.78)
    );

    const localPts = [
      parentObj.worldToLocal(neckCenterWorld.clone().lerp(tipCenterWorld, 0.35)),
      parentObj.worldToLocal(tipCenterWorld.clone()),
      parentObj.worldToLocal(furcationEntryWorld.clone()),
      parentObj.worldToLocal(deepCoreWorld.clone())
    ];

    const bridgeCurve = new THREE.CatmullRomCurve3(localPts, false, 'centripetal', 0.5);
    const bridgeGeo = new THREE.TubeGeometry(bridgeCurve, 12, 0.062, 10, false);
    const bridgeMesh = new THREE.Mesh(bridgeGeo);
    bridgeMesh.name = `pulp-canal-bridge-${fdi}-${idx}`;
    bridgeMesh.userData.tissueType = 'pulp';
    bridgeMesh.userData.fdi = fdi;
    bridgeMesh.userData.isUpperArch = isUpper;
    bridgeMesh.frustumCulled = false;

    parentObj.add(bridgeMesh);
  });
}
