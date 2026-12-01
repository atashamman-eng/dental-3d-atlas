/* ==========================================================================
   Scientific Classifier, Compact Boxy Pulp & Exact Single-Tooth-to-Jaw Sync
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

export function ensureMeshNormals(mesh) {
  const geo = mesh.geometry;
  if (!geo || !geo.attributes || !geo.attributes.position) return;
  if (geo.attributes.normal) return;
  geo.computeVertexNormals();
}

/**
 * Paints scientific Enamel Crown (#FAF8F0) vs. Root Dentin/Cementum (#E6CF9E)
 * onto combined tooth meshes in core.glb using anatomical CEJ landmarks.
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

  // Scientific Enamel (#FAF8F0) -> Scientific Root Dentin/Cementum (#E6CF9E)
  const crownR = 0.98, crownG = 0.97, crownB = 0.94;
  const rootR = 0.90, rootG = 0.81, rootB = 0.62;
  const invSpan = 1.0 / 0.24;

  const colors = new Float32Array(count * 3);
  for (let i = 0; i < count; i++) {
    const vy = posAttr.getY(i);
    const signedDist = isUpper ? (vy - cervicalY) : (cervicalY - vy);
    let t = (signedDist + 0.12) * invSpan;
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

function createSeamlessTaperedTubeGeometry(curve, tubularSegments, radialSegments, startRadius, midRadius, endRadius) {
  const frames = curve.computeFrenetFrames(tubularSegments, false);
  const numRings = tubularSegments + 1;
  const ringVerts = radialSegments + 1;
  const positions = new Float32Array(numRings * ringVerts * 3);
  const indices = [];

  const pt = new THREE.Vector3();
  const normal = new THREE.Vector3();
  const binormal = new THREE.Vector3();

  for (let i = 0; i < numRings; i++) {
    const u = i / tubularSegments;
    curve.getPointAt(u, pt);

    let r;
    if (u <= 0.45) {
      r = THREE.MathUtils.lerp(startRadius, midRadius, u / 0.45);
    } else {
      r = THREE.MathUtils.lerp(midRadius, endRadius, (u - 0.45) / 0.55);
    }

    const N = frames.normals[i];
    const B = frames.binormals[i];

    for (let j = 0; j <= radialSegments; j++) {
      const v = (j / radialSegments) * Math.PI * 2;
      const cos = Math.cos(v);
      const sin = Math.sin(v);

      normal.copy(N).multiplyScalar(cos);
      binormal.copy(B).multiplyScalar(sin);
      normal.add(binormal).multiplyScalar(r).add(pt);

      const idx = (i * ringVerts + j) * 3;
      positions[idx] = normal.x;
      positions[idx + 1] = normal.y;
      positions[idx + 2] = normal.z;
    }
  }

  for (let i = 0; i < tubularSegments; i++) {
    for (let j = 0; j < radialSegments; j++) {
      const a = i * ringVerts + j;
      const b = (i + 1) * ringVerts + j;
      const c = (i + 1) * ringVerts + (j + 1);
      const d = i * ringVerts + (j + 1);

      indices.push(a, b, d);
      indices.push(b, c, d);
    }
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/**
 * Builds Full Jaw Alveolar Nerve Plexus + Compact, Small, Boxy-Anatomical
 * Pulp Chambers & Slender Canals (which are then upgraded 1:1 with the exact
 * single-tooth 3D pulp & canal meshes in the background).
 */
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
      nerveGroup.add(createCurvedTubeMesh(mainArchPoints, 0.040, 44, 8, 'nerve_upper', true));

      if (plexusNodes.length >= 5) {
        const premolarTarget = plexusNodes[3].plexusPt.clone().lerp(plexusNodes[4].plexusPt, 0.5);
        const msaMid = cfg.msaOrigin.clone().lerp(premolarTarget, 0.5);
        msaMid.x += cfg.signX * 0.24;
        msaMid.z += 0.18;
        nerveGroup.add(createCurvedTubeMesh([cfg.trunkOrigin, cfg.msaOrigin, msaMid, premolarTarget], 0.032, 18, 8, 'nerve_upper', true));
      }

      if (plexusNodes.length >= 7) {
        const canineNode = plexusNodes[5].plexusPt;
        const incisorNode = plexusNodes[7].plexusPt;
        const asaMid1 = cfg.asaOrigin.clone().lerp(canineNode, 0.5);
        asaMid1.x += cfg.signX * 0.18;
        asaMid1.z += 0.22;
        nerveGroup.add(createCurvedTubeMesh([cfg.asaOrigin, asaMid1, canineNode, incisorNode], 0.034, 20, 8, 'nerve_upper', true));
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
            .addScaledVector(buccal, 0.11)
            .addScaledVector(mesial, (rIdx % 2 === 0 ? 1 : -1) * 0.06);
          const c2 = plexusPt.clone().lerp(foramenVec, 0.72)
            .addScaledVector(buccal, -0.03);

          nerveGroup.add(createCurvedTubeMesh([plexusPt, c1, c2, foramenVec], 0.022, 10, 6, 'nerve_upper', true, fdi));
        });
      });
    }
  });

  // Compact boxy-with-soft-edges unit geometry (matches Single-Tooth boxy pulp chambers)
  const sharedBoxyPulpGeo = new THREE.BoxGeometry(1, 1, 1, 6, 6, 6);
  const bPos = sharedBoxyPulpGeo.attributes.position;
  for (let i = 0; i < bPos.count; i++) {
    const x = bPos.getX(i) * 2;
    const y = bPos.getY(i) * 2;
    const z = bPos.getZ(i) * 2;
    const m3 = Math.max(Math.abs(x), Math.abs(y), Math.abs(z));
    const p6 = Math.pow(Math.pow(Math.abs(x), 6) + Math.pow(Math.abs(y), 6) + Math.pow(Math.abs(z), 6), 1 / 6);
    const bevel = p6 > 1e-6 ? THREE.MathUtils.lerp(1.0, m3 / p6, 0.45) : 1.0;
    bPos.setXYZ(i, x * bevel * 0.5, y * bevel * 0.5, z * bevel * 0.5);
  }
  sharedBoxyPulpGeo.computeVertexNormals();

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

    const foraminaEntries = Object.entries(lm)
      .filter(([k]) => k.startsWith('apical-foramen'));

    if (foraminaEntries.length === 0 && apex) {
      foraminaEntries.push(['apical-foramen-single', apex]);
    }

    // Lower jaw yellow feeder branches (part of nerve_lower, always kept)
    if (!isUpper) {
      foraminaEntries.forEach(([, pt], rIdx) => {
        const foramenVec = new THREE.Vector3(...pt);
        const trunkPt = new THREE.Vector3(
          foramenVec.x * 1.04,
          foramenVec.y - 0.38,
          foramenVec.z - 0.14
        );
        const mid1 = trunkPt.clone().lerp(foramenVec, 0.38)
          .addScaledVector(buccal, 0.08)
          .addScaledVector(mesial, (rIdx % 2 === 0 ? 1 : -1) * 0.05);
        const mid2 = trunkPt.clone().lerp(foramenVec, 0.74)
          .addScaledVector(buccal, -0.03);

        nerveGroup.add(createCurvedTubeMesh([trunkPt, mid1, mid2, foramenVec], 0.022, 10, 6, 'nerve_lower', false, fdi));
      });
    }

    // Subgroup for this tooth's red pulp & root canals (gets replaced 1:1 by exact tooth-XX.glb pulp meshes!)
    const toothPulpSlot = new THREE.Group();
    toothPulpSlot.name = `JawToothPulpSlot_${fdi}`;
    toothPulpSlot.userData.fdi = fdi;

    const chamberBounds = manifestData.meshes?.[`pulp-chamber-${fdi}`]?.bounds;
    let chamberCenter = cervicalVec.clone().addScaledVector(axisVec, 0.20);
    let chamberSize = new THREE.Vector3(
      toothNumberInQuad >= 6 ? 0.24 : (toothNumberInQuad >= 4 ? 0.16 : 0.12),
      0.24,
      toothNumberInQuad >= 6 ? 0.24 : (toothNumberInQuad >= 4 ? 0.18 : 0.12)
    );

    if (chamberBounds) {
      const minB = new THREE.Vector3(...chamberBounds[0]);
      const maxB = new THREE.Vector3(...chamberBounds[1]);
      chamberCenter = minB.clone().add(maxB).multiplyScalar(0.5);
      chamberSize = maxB.clone().sub(minB);
    }

    // Compact, small boxy-rounded pulp chamber (0.72x scale — never bulky!)
    const chamberMesh = new THREE.Mesh(sharedBoxyPulpGeo);
    chamberMesh.position.copy(chamberCenter);
    chamberMesh.scale.set(
      Math.clamp ? THREE.MathUtils.clamp(chamberSize.x * 0.72, 0.10, 0.25) : Math.max(chamberSize.x * 0.72, 0.10),
      THREE.MathUtils.clamp(chamberSize.y * 0.74, 0.12, 0.26),
      THREE.MathUtils.clamp(chamberSize.z * 0.72, 0.10, 0.25)
    );
    chamberMesh.name = `dental-pulp-chamber-${fdi}`;
    chamberMesh.userData.tissueType = 'pulp';
    chamberMesh.userData.fdi = fdi;
    chamberMesh.userData.isUpperArch = isUpper;
    chamberMesh.frustumCulled = false;
    toothPulpSlot.add(chamberMesh);

    foraminaEntries.forEach(([key, pt], rIdx) => {
      const rawForamenVec = new THREE.Vector3(...pt);
      // Retract apex slightly toward cervical line so it never pokes out of root tip
      const foramenVec = rawForamenVec.clone().lerp(cervicalVec, 0.07);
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

      let midCanalPt = foramenVec.clone().lerp(cervicalVec, 0.46)
        .addScaledVector(radialDir, foraminaEntries.length > 1 ? 0.08 : 0.04)
        .addScaledVector(mesial, (rIdx % 2 === 0 ? -1 : 1) * 0.025);

      if (canalBounds) {
        const cMin = new THREE.Vector3(...canalBounds[0]);
        const cMax = new THREE.Vector3(...canalBounds[1]);
        const cMid = cMin.clone().add(cMax).multiplyScalar(0.5);
        midCanalPt.lerp(cMid, 0.70);
      }

      const orificePt = cervicalVec.clone().lerp(chamberCenter, 0.48)
        .addScaledVector(radialDir, foraminaEntries.length > 1 ? 0.045 : 0.01);

      const canalCurve = new THREE.CatmullRomCurve3(
        [foramenVec, midCanalPt, orificePt, chamberCenter],
        false,
        'centripetal',
        0.5
      );

      // Slender single-tooth-matched canal radii
      const canalGeo = createSeamlessTaperedTubeGeometry(canalCurve, 14, 8, 0.011, 0.024, 0.035);
      const canalMesh = new THREE.Mesh(canalGeo);
      canalMesh.name = `dental-tapered-canal-${fdi}-${rIdx}`;
      canalMesh.userData.tissueType = 'pulp';
      canalMesh.userData.fdi = fdi;
      canalMesh.userData.isUpperArch = isUpper;
      canalMesh.frustumCulled = false;
      toothPulpSlot.add(canalMesh);
    });

    nerveGroup.add(toothPulpSlot);
  });

  return nerveGroup;
}

/**
 * Extracts and clones the EXACT 3D Pulp Chamber, Root Canals, and Bridges from a
 * processed single-tooth model (teeth/tooth-XX.glb) and injects them 1:1 into
 * the Full Jaw's ProceduralDentalNervesGroup so the Jaw View displays the exact
 * same root canals and boxy pulp chambers as the Single Tooth View!
 */
export function injectSingleToothPulpIntoJaw(singleToothRoot, fdi, jawGroup) {
  if (!singleToothRoot || !jawGroup) return;
  const code = Number(fdi);
  const nerveGroup = jawGroup.getObjectByName('ProceduralDentalNervesGroup');
  if (!nerveGroup) return;

  const slot = nerveGroup.getObjectByName(`JawToothPulpSlot_${code}`);
  if (!slot || slot.userData.isExactSingleToothPulp) return;

  singleToothRoot.updateMatrixWorld(true);

  // Measure full tooth bounding box in single-tooth GLB vs core.glb tooth mesh for exact alignment
  const singleToothBox = new THREE.Box3();
  singleToothRoot.traverse(c => {
    if (c.isMesh && !c.userData.excludedSleeve) {
      singleToothBox.expandByObject(c);
    }
  });

  const coreToothBox = new THREE.Box3();
  jawGroup.traverse(c => {
    if (c.isMesh && c.userData.fdi === code && c.userData.tissueType === 'enamel') {
      coreToothBox.expandByObject(c);
    }
  });

  const offset = new THREE.Vector3(0, 0, 0);
  if (!singleToothBox.isEmpty() && !coreToothBox.isEmpty()) {
    const sCenter = singleToothBox.getCenter(new THREE.Vector3());
    const cCenter = coreToothBox.getCenter(new THREE.Vector3());
    if (sCenter.distanceTo(cCenter) > 0.005) {
      offset.subVectors(cCenter, sCenter);
    }
  }

  const exactMeshes = [];
  singleToothRoot.traverse(c => {
    if (c.isMesh && c.userData.tissueType === 'pulp' && !c.userData.excludedSleeve) {
      const clonedGeo = c.geometry.clone();
      clonedGeo.applyMatrix4(c.matrixWorld);
      if (offset.lengthSq() > 1e-6) {
        clonedGeo.translate(offset.x, offset.y, offset.z);
      }
      clonedGeo.computeBoundingBox();
      clonedGeo.computeBoundingSphere();

      const clonedMesh = new THREE.Mesh(clonedGeo);
      clonedMesh.name = `exact-jaw-${c.name || code}`;
      clonedMesh.userData.tissueType = 'pulp';
      clonedMesh.userData.fdi = code;
      clonedMesh.userData.isUpperArch = (code < 30);
      clonedMesh.frustumCulled = false;
      exactMeshes.push(clonedMesh);
    }
  });

  if (exactMeshes.length === 0) return;

  // Replace procedural placeholder in slot with the exact 3D single-tooth pulp & canals
  while (slot.children.length > 0) {
    const oldChild = slot.children[0];
    slot.remove(oldChild);
  }

  exactMeshes.forEach(m => slot.add(m));
  slot.userData.isExactSingleToothPulp = true;
}

/**
 * Compact, anatomical boxy-with-soft-edges Pulp Chamber Refiner.
 * Keeps the pulp chamber compact (0.94x of its natural bounds so it NEVER pokes
 * out of the side of the root) while gently beveling the sharp 90-degree edges.
 */
function refineCompactBoxyPulpChamber(chamberMesh) {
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

  // Keep strictly within 0.94 of original bounds so it never pokes through the root wall
  const safeScale = 0.94;

  const count = posAttr.count;
  const newPos = new Float32Array(count * 3);
  const newNorm = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const nx = (posAttr.getX(i) - cx) / hx;
    const ny = (posAttr.getY(i) - cy) / hy;
    const nz = (posAttr.getZ(i) - cz) / hz;

    // High-order super-ellipsoid (p = 5.5) with 38% blend preserves the boxy anatomical silhouette
    const m3 = Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz));
    const pNorm = Math.pow(
      Math.pow(Math.abs(nx), 5.5) + Math.pow(Math.abs(ny), 5.5) + Math.pow(Math.abs(nz), 5.5),
      1 / 5.5
    );
    const bevelFactor = pNorm > 1e-5 ? THREE.MathUtils.lerp(1.0, m3 / pNorm, 0.38) : 1.0;

    const sx = nx * bevelFactor * safeScale;
    const sy = ny * bevelFactor * safeScale;
    const sz = nz * bevelFactor * safeScale;

    newPos[i * 3] = cx + sx * hx;
    newPos[i * 3 + 1] = cy + sy * hy;
    newPos[i * 3 + 2] = cz + sz * hz;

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

function extractCanalIslands(canalMesh) {
  const geo = canalMesh.geometry;
  const posAttr = geo?.attributes?.position;
  if (!posAttr || posAttr.count === 0) return { worldVerts: [], islands: [] };

  const count = posAttr.count;
  const worldVerts = new Array(count);
  const spatialMap = new Map();
  const vertToNode = new Int32Array(count);
  let nodeCount = 0;

  for (let i = 0; i < count; i++) {
    const v = new THREE.Vector3().fromBufferAttribute(posAttr, i);
    canalMesh.localToWorld(v);
    worldVerts[i] = v;

    const key = `${Math.round(v.x * 500)},${Math.round(v.y * 500)},${Math.round(v.z * 500)}`;
    let nodeIdx = spatialMap.get(key);
    if (nodeIdx === undefined) {
      nodeIdx = nodeCount++;
      spatialMap.set(key, nodeIdx);
    }
    vertToNode[i] = nodeIdx;
  }

  const parent = new Int32Array(nodeCount);
  for (let i = 0; i < nodeCount; i++) parent[i] = i;

  function find(x) {
    let root = x;
    while (parent[root] !== root) root = parent[root];
    let curr = x;
    while (curr !== root) {
      const nxt = parent[curr];
      parent[curr] = root;
      curr = nxt;
    }
    return root;
  }

  function union(a, b) {
    const ra = find(a);
    const rb = find(b);
    if (ra !== rb) parent[rb] = ra;
  }

  const indexAttr = geo.index;
  const triCount = indexAttr ? Math.floor(indexAttr.count / 3) : Math.floor(count / 3);

  for (let t = 0; t < triCount; t++) {
    const i0 = indexAttr ? indexAttr.getX(t * 3) : (t * 3);
    const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : (t * 3 + 1);
    const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : (t * 3 + 2);
    if (i0 < count && i1 < count && i2 < count) {
      union(vertToNode[i0], vertToNode[i1]);
      union(vertToNode[i1], vertToNode[i2]);
    }
  }

  const islandMap = new Map();
  for (let i = 0; i < count; i++) {
    const root = find(vertToNode[i]);
    let island = islandMap.get(root);
    if (!island) {
      island = { indices: [], minY: Infinity, maxY: -Infinity };
      islandMap.set(root, island);
    }
    island.indices.push(i);
    const vy = worldVerts[i].y;
    if (vy < island.minY) island.minY = vy;
    if (vy > island.maxY) island.maxY = vy;
  }

  return {
    worldVerts,
    islands: Array.from(islandMap.values()).filter(isl => isl.indices.length >= 6)
  };
}

/**
 * Classifies single-tooth meshes into 3 clean layers:
 * 1. Enamel (Pearly White Crown)
 * 2. Dentin & Cementum (Scientific Yellowish-Ivory Root & Core — keeping Cementum visible so roots have full thickness)
 * 3. Pulp (Compact boxy pulp chamber + retracted apical tips + barb-free canal bridges)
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
    } else if (/pdl/.test(meshName) || /pdl/.test(tag)) {
      // Hide only outer periodontal ligament (PDL); keep Cementum visible as part of Dentin root!
      c.userData.tissueType = 'dentin';
      c.userData.excludedSleeve = true;
      c.visible = false;
    } else {
      c.userData.tissueType = 'dentin';
    }
  });

  if (!chamberMesh) return;

  // 1. Refine pulp chamber: keep its compact boxy shape while gently softening sharp 90-deg edges
  refineCompactBoxyPulpChamber(chamberMesh);

  if (canalMeshes.length === 0 || !chamberMesh.parent) return;

  const parentObj = chamberMesh.parent;
  parentObj.updateMatrixWorld(true);

  const chamberBox = new THREE.Box3().setFromObject(chamberMesh);
  const chamberCenterWorld = chamberBox.getCenter(new THREE.Vector3());

  // 2. Process each canal mesh: retract apical tips inside root, eliminate sideways barbs, and bridge to pulp
  canalMeshes.forEach((canalMesh, idx) => {
    const posAttr = canalMesh.geometry?.attributes?.position;
    if (!posAttr || posAttr.count === 0) return;

    const { worldVerts, islands } = extractCanalIslands(canalMesh);
    if (islands.length === 0) return;

    let meshMinY = Infinity;
    let meshMaxY = -Infinity;
    islands.forEach(isl => {
      if (isl.minY < meshMinY) meshMinY = isl.minY;
      if (isl.maxY > meshMaxY) meshMaxY = isl.maxY;
    });
    const meshSpanY = Math.max(meshMaxY - meshMinY, 0.1);

    let modifiedCanalGeo = false;
    const chamberCenterInCanalLocal = canalMesh.worldToLocal(chamberCenterWorld.clone());
    const activeCanalIslands = [];

    if (islands.length === 1) {
      activeCanalIslands.push(islands[0]);
    } else {
      islands.forEach(isl => {
        const distFromApex = isUpper
          ? (meshMaxY - isl.maxY)
          : (isl.minY - meshMinY);

        if (distFromApex < meshSpanY * 0.42) {
          activeCanalIslands.push(isl);
        } else {
          isl.indices.forEach(vIdx => {
            posAttr.setXYZ(
              vIdx,
              chamberCenterInCanalLocal.x,
              chamberCenterInCanalLocal.y,
              chamberCenterInCanalLocal.z
            );
          });
          modifiedCanalGeo = true;
        }
      });

      if (activeCanalIslands.length === 0) {
        activeCanalIslands.push(islands[0]);
      }
    }

    activeCanalIslands.forEach((isl, islIdx) => {
      const islSpanY = Math.max(isl.maxY - isl.minY, 0.08);
      const coronalY = isUpper ? isl.minY : isl.maxY;
      const apicalY = isUpper ? isl.maxY : isl.minY;

      // Any vertex in the coronal 27% (below neck1Band) is pulled inside the smooth bridge
      const lowerBarbBand = Math.max(Math.min(islSpanY * 0.27, 0.22), 0.07);
      const neck1Band = Math.max(Math.min(islSpanY * 0.34, 0.28), 0.10);
      const neck2Band = Math.max(Math.min(islSpanY * 0.48, 0.40), 0.16);
      const apicalRetractBand = Math.max(islSpanY * 0.22, 0.12);

      const lowerBarbVerts = [];
      const neck1Verts = [];
      const neck2Verts = [];
      const apicalVerts = [];
      const subApicalVerts = [];

      for (let k = 0; k < isl.indices.length; k++) {
        const vIdx = isl.indices[k];
        const v = worldVerts[vIdx];
        const dyCoronal = Math.abs(v.y - coronalY);
        const dyApical = Math.abs(v.y - apicalY);

        if (dyApical <= apicalRetractBand) {
          apicalVerts.push({ vIdx, v, dyApical });
        } else if (dyApical <= apicalRetractBand * 1.6) {
          subApicalVerts.push(v);
        }

        if (dyCoronal <= lowerBarbBand) {
          lowerBarbVerts.push({ vIdx, v, dyCoronal });
        } else if (dyCoronal <= neck1Band) {
          neck1Verts.push(v);
        } else if (dyCoronal <= neck2Band) {
          neck2Verts.push(v);
        }
      }

      // A. Retract and taper the apical 22% of the canal inward so red tips NEVER poke out of the root apex
      if (apicalVerts.length > 0) {
        const subApexCenter = new THREE.Vector3();
        if (subApicalVerts.length > 0) {
          subApicalVerts.forEach(v => subApexCenter.add(v));
          subApexCenter.divideScalar(subApicalVerts.length);
        } else {
          subApexCenter.copy(chamberCenterWorld);
        }

        apicalVerts.forEach(({ vIdx, v, dyApical }) => {
          // uApex = 1 at very tip, 0 at boundary of apicalRetractBand
          const uApex = 1.0 - (dyApical / Math.max(apicalRetractBand, 1e-4));
          // Pull tip inward toward subApexCenter and shrink radius at the apex
          const pullFactor = uApex * 0.38;
          v.lerp(subApexCenter, pullFactor);
          const localV = canalMesh.worldToLocal(v.clone());
          posAttr.setXYZ(vIdx, localV.x, localV.y, localV.z);
          modifiedCanalGeo = true;
        });
      }

      if (lowerBarbVerts.length === 0 && neck1Verts.length === 0) return;

      const neck1World = new THREE.Vector3();
      if (neck1Verts.length > 0) {
        neck1Verts.forEach(v => neck1World.add(v));
        neck1World.divideScalar(neck1Verts.length);
      } else {
        lowerBarbVerts.forEach(h => neck1World.add(h.v));
        neck1World.divideScalar(lowerBarbVerts.length);
      }

      const neck2World = new THREE.Vector3();
      if (neck2Verts.length > 0) {
        neck2Verts.forEach(v => neck2World.add(v));
        neck2World.divideScalar(neck2Verts.length);
      } else {
        neck2World.copy(neck1World).add(new THREE.Vector3(0, isUpper ? 0.14 : -0.14, 0));
      }

      const incomingDir = neck1World.clone().sub(neck2World);
      if (incomingDir.lengthSq() > 1e-6) {
        incomingDir.normalize();
      } else {
        incomingDir.set(0, isUpper ? -1 : 1, 0);
      }

      const sampleForRadius = neck1Verts.length >= 4 ? neck1Verts : lowerBarbVerts.map(h => h.v);
      let sumRadius = 0;
      const diff = new THREE.Vector3();

      sampleForRadius.forEach(v => {
        diff.copy(v).sub(neck1World);
        const along = diff.dot(incomingDir);
        const perpSq = Math.max(0, diff.lengthSq() - along * along);
        sumRadius += Math.sqrt(perpSq);
      });

      const measuredRadius = sampleForRadius.length > 0
        ? (sumRadius / sampleForRadius.length)
        : 0.034;
      const canalRadius = THREE.MathUtils.clamp(measuredRadius, 0.026, 0.044);

      const startInsideNeckWorld = neck2World.clone().lerp(neck1World, 0.50);

      const midBridgeWorld = new THREE.Vector3(
        THREE.MathUtils.lerp(neck1World.x, chamberCenterWorld.x, 0.35),
        THREE.MathUtils.lerp(neck1World.y, chamberCenterWorld.y, 0.42),
        THREE.MathUtils.lerp(neck1World.z, chamberCenterWorld.z, 0.35)
      );

      const furcationEntryWorld = new THREE.Vector3(
        THREE.MathUtils.lerp(neck1World.x, chamberCenterWorld.x, 0.65),
        THREE.MathUtils.lerp(neck1World.y, chamberCenterWorld.y, 0.75),
        THREE.MathUtils.lerp(neck1World.z, chamberCenterWorld.z, 0.65)
      );

      const deepCoreWorld = new THREE.Vector3(
        THREE.MathUtils.lerp(neck1World.x, chamberCenterWorld.x, 0.88),
        chamberCenterWorld.y,
        THREE.MathUtils.lerp(neck1World.z, chamberCenterWorld.z, 0.88)
      );

      // B. Collapse ALL canal vertices below neck1Band (0%..27%) onto the bridge curve centerline
      // so no horizontal L-bend or thorn (like in Tooth 27) can ever poke out to the side!
      lowerBarbVerts.forEach(({ vIdx, dyCoronal }) => {
        const uBarb = 1.0 - (dyCoronal / Math.max(lowerBarbBand, 1e-4));
        const targetWorld = neck1World.clone().lerp(midBridgeWorld, uBarb * 0.90);
        const targetLocal = canalMesh.worldToLocal(targetWorld);
        posAttr.setXYZ(vIdx, targetLocal.x, targetLocal.y, targetLocal.z);
        modifiedCanalGeo = true;
      });

      const localPts = [
        parentObj.worldToLocal(startInsideNeckWorld),
        parentObj.worldToLocal(neck1World.clone()),
        parentObj.worldToLocal(midBridgeWorld),
        parentObj.worldToLocal(furcationEntryWorld),
        parentObj.worldToLocal(deepCoreWorld)
      ];

      const bridgeCurve = new THREE.CatmullRomCurve3(localPts, false, 'centripetal', 0.5);
      const bridgeGeo = createSeamlessTaperedTubeGeometry(
        bridgeCurve,
        16,
        10,
        canalRadius * 0.94,
        canalRadius * 1.00,
        canalRadius * 1.15
      );

      const bridgeMesh = new THREE.Mesh(bridgeGeo);
      bridgeMesh.name = `pulp-canal-bridge-${fdi}-${idx}-${islIdx}`;
      bridgeMesh.userData.tissueType = 'pulp';
      bridgeMesh.userData.fdi = fdi;
      bridgeMesh.userData.isUpperArch = isUpper;
      bridgeMesh.frustumCulled = false;

      parentObj.add(bridgeMesh);
    });

    if (modifiedCanalGeo) {
      posAttr.needsUpdate = true;
      canalMesh.geometry.computeVertexNormals();
      canalMesh.geometry.computeBoundingBox();
      canalMesh.geometry.computeBoundingSphere();
    }
  });
}
