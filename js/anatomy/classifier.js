/* ==========================================================================
   Scientific Classifier, Full-Length Root Canals & Seamless Canal-to-Pulp Fusion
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
 * Extracts all root apex foramen entries ([key, Vector3]) and their centroid
 * for a tooth from manifest.json landmarks and canal mesh bounds.
 */
function getToothForaminaEntries(fdi, toothData, manifestData, isUpper) {
  const lm = toothData?.landmarks || {};
  const entries = Object.entries(lm)
    .filter(([k]) => k.startsWith('apical-foramen'))
    .map(([k, pt]) => [k, new THREE.Vector3(...pt)]);

  if (entries.length === 0 && lm.apex) {
    entries.push(['apical-foramen-single', new THREE.Vector3(...lm.apex)]);
  }

  // Also check manifestData.meshes for any canal-*-fdi bounds not covered
  if (manifestData?.meshes) {
    const suffixRegex = new RegExp(`^canal-(.+)-${fdi}$`, 'i');
    Object.entries(manifestData.meshes).forEach(([mKey, mMeta]) => {
      const match = mKey.match(suffixRegex);
      if (match && mMeta?.bounds) {
        const suffix = match[1];
        const expectedKey = `apical-foramen-${suffix}`;
        if (!entries.some(([k]) => k === expectedKey)) {
          const minB = new THREE.Vector3(...mMeta.bounds[0]);
          const maxB = new THREE.Vector3(...mMeta.bounds[1]);
          const apexPt = new THREE.Vector3(
            (minB.x + maxB.x) * 0.5,
            isUpper ? maxB.y : minB.y,
            (minB.z + maxB.z) * 0.5
          );
          entries.push([expectedKey, apexPt]);
        }
      }
    });
  }

  if (entries.length === 0) {
    const fallbackOrigin = lm['cervical-line'] || toothData?.frame?.origin;
    if (fallbackOrigin) {
      entries.push([
        'apical-foramen-single',
        new THREE.Vector3(...fallbackOrigin).add(new THREE.Vector3(0, isUpper ? 1.05 : -1.05, 0))
      ]);
    }
  }

  if (entries.length === 0) {
    return { entries: [], foramina: [], apexCenter: null };
  }

  const foramina = entries.map(([, vec]) => vec);
  const apexCenter = new THREE.Vector3();
  foramina.forEach(f => apexCenter.add(f));
  apexCenter.divideScalar(foramina.length);

  return { entries, foramina, apexCenter };
}

/**
 * Builds:
 * 1. Complete Upper Jaw Superior Alveolar Nerve Plexus (PSA, MSA, ASA)
 * 2. Complete Lower Jaw Inferior Alveolar Nerve Trunk (Mandibular Canal)
 * 3. Full-length, complete Root Canals and Compact Boxy Pulp Chambers for all 32 teeth
 */
export function buildProceduralDentalNerves(manifestData) {
  const nerveGroup = new THREE.Group();
  nerveGroup.name = 'ProceduralDentalNervesGroup';

  if (!manifestData || !manifestData.teeth) {
    return nerveGroup;
  }

  // 1. UPPER JAW: Complete Superior Alveolar Nerve Plexus (18..11 & 28..21)
  const upperSides = [
    {
      side: 'right',
      fdis: [18, 17, 16, 15, 14, 13, 12, 11],
      trunkOrigin: new THREE.Vector3(-2.10, 4.85, -1.95),
      psaControl: new THREE.Vector3(-2.62, 3.35, -2.15),
      msaOrigin: new THREE.Vector3(-2.55, 3.85, -0.65),
      asaOrigin: new THREE.Vector3(-2.20, 3.65, 0.85),
      signX: -1
    },
    {
      side: 'left',
      fdis: [28, 27, 26, 25, 24, 23, 22, 21],
      trunkOrigin: new THREE.Vector3(1.98, 4.85, -1.95),
      psaControl: new THREE.Vector3(2.50, 3.35, -2.15),
      msaOrigin: new THREE.Vector3(2.45, 3.85, -0.65),
      asaOrigin: new THREE.Vector3(2.10, 3.65, 0.85),
      signX: 1
    }
  ];

  const upperFrontPlexusNodes = [];

  upperSides.forEach(cfg => {
    const plexusNodes = [];

    cfg.fdis.forEach((fdi, idx) => {
      const tData = manifestData.teeth[String(fdi)];
      if (!tData) return;

      const { foramina, apexCenter } = getToothForaminaEntries(fdi, tData, manifestData, true);
      if (!apexCenter) return;

      const waveY = 0.38 + Math.sin(idx * 0.75) * 0.05;
      const plexusPt = new THREE.Vector3(
        apexCenter.x + cfg.signX * 0.10,
        apexCenter.y + waveY,
        apexCenter.z + 0.05
      );
      plexusNodes.push({ fdi, tData, foramina, apexCenter, plexusPt });
    });

    if (plexusNodes.length > 0) {
      upperFrontPlexusNodes.push(plexusNodes[plexusNodes.length - 1].plexusPt);

      const mainArchPoints = [
        cfg.trunkOrigin,
        cfg.psaControl,
        ...plexusNodes.map(n => n.plexusPt)
      ];
      nerveGroup.add(createCurvedTubeMesh(mainArchPoints, 0.038, 52, 8, 'nerve_upper', true));

      if (plexusNodes.length >= 5) {
        const premolarTarget = plexusNodes[3].plexusPt.clone().lerp(plexusNodes[4].plexusPt, 0.5);
        const msaMid = cfg.msaOrigin.clone().lerp(premolarTarget, 0.52);
        msaMid.x += cfg.signX * 0.22;
        msaMid.z += 0.14;
        nerveGroup.add(
          createCurvedTubeMesh([cfg.trunkOrigin, cfg.msaOrigin, msaMid, premolarTarget], 0.032, 22, 8, 'nerve_upper', true)
        );
      }

      if (plexusNodes.length >= 7) {
        const canineNode = plexusNodes[5].plexusPt;
        const lateralNode = plexusNodes[6].plexusPt;
        const centralNode = plexusNodes[7].plexusPt;
        const asaMid = cfg.asaOrigin.clone().lerp(canineNode, 0.5);
        asaMid.x += cfg.signX * 0.16;
        asaMid.z += 0.20;
        nerveGroup.add(
          createCurvedTubeMesh(
            [cfg.trunkOrigin, cfg.asaOrigin, asaMid, canineNode, lateralNode, centralNode],
            0.034,
            28,
            8,
            'nerve_upper',
            true
          )
        );
      }

      plexusNodes.forEach(({ fdi, tData, foramina, plexusPt }) => {
        const buccal = new THREE.Vector3(...(tData.frame?.buccal || [cfg.signX, 0, 0])).normalize();
        const mesial = new THREE.Vector3(...(tData.frame?.mesial || [0, 0, 1])).normalize();

        foramina.forEach((foramenVec, rIdx) => {
          const c1 = plexusPt.clone().lerp(foramenVec, 0.36)
            .addScaledVector(buccal, 0.08)
            .addScaledVector(mesial, (rIdx % 2 === 0 ? 1 : -1) * 0.04);
          const c2 = plexusPt.clone().lerp(foramenVec, 0.72)
            .addScaledVector(buccal, -0.02);

          nerveGroup.add(
            createCurvedTubeMesh([plexusPt, c1, c2, foramenVec], 0.024, 12, 6, 'nerve_upper', true, fdi)
          );
        });
      });
    }
  });

  if (upperFrontPlexusNodes.length === 2) {
    const midPt = upperFrontPlexusNodes[0].clone().lerp(upperFrontPlexusNodes[1], 0.5);
    midPt.y += 0.05;
    midPt.z += 0.06;
    nerveGroup.add(
      createCurvedTubeMesh(
        [upperFrontPlexusNodes[0], midPt, upperFrontPlexusNodes[1]],
        0.030,
        14,
        8,
        'nerve_upper',
        true
      )
    );
  }

  // 2. LOWER JAW: Continuous Inferior Alveolar Nerve Trunk + Root Feeders
  const lowerSides = [
    {
      side: 'right',
      fdis: [48, 47, 46, 45, 44, 43, 42, 41],
      ramusEntry: new THREE.Vector3(-3.35, 0.15, -2.55),
      angleTurn: new THREE.Vector3(-2.95, -1.45, -1.95),
      signX: -1
    },
    {
      side: 'left',
      fdis: [38, 37, 36, 35, 34, 33, 32, 31],
      ramusEntry: new THREE.Vector3(3.25, 0.15, -2.55),
      angleTurn: new THREE.Vector3(2.85, -1.45, -1.95),
      signX: 1
    }
  ];

  const lowerFrontCanalNodes = [];

  lowerSides.forEach(cfg => {
    const canalNodes = [];

    cfg.fdis.forEach((fdi, idx) => {
      const tData = manifestData.teeth[String(fdi)];
      if (!tData) return;

      const { foramina, apexCenter } = getToothForaminaEntries(fdi, tData, manifestData, false);
      if (!apexCenter) return;

      const depthBelowApex = 0.34 + Math.sin(idx * 0.65) * 0.04;
      const canalPt = new THREE.Vector3(
        apexCenter.x + cfg.signX * 0.06,
        apexCenter.y - depthBelowApex,
        apexCenter.z - 0.06
      );
      canalNodes.push({ fdi, tData, foramina, apexCenter, canalPt });
    });

    if (canalNodes.length > 0) {
      lowerFrontCanalNodes.push(canalNodes[canalNodes.length - 1].canalPt);

      const mandibularTrunkPts = [
        cfg.ramusEntry,
        cfg.angleTurn,
        ...canalNodes.map(n => n.canalPt)
      ];
      nerveGroup.add(createCurvedTubeMesh(mandibularTrunkPts, 0.042, 52, 8, 'nerve_lower', false));

      canalNodes.forEach(({ fdi, tData, foramina, canalPt }) => {
        const buccal = new THREE.Vector3(...(tData.frame?.buccal || [cfg.signX, 0, 1])).normalize();
        const mesial = new THREE.Vector3(...(tData.frame?.mesial || [1, 0, 0])).normalize();

        foramina.forEach((foramenVec, rIdx) => {
          const mid1 = canalPt.clone().lerp(foramenVec, 0.38)
            .addScaledVector(buccal, 0.06)
            .addScaledVector(mesial, (rIdx % 2 === 0 ? 1 : -1) * 0.04);
          const mid2 = canalPt.clone().lerp(foramenVec, 0.74)
            .addScaledVector(buccal, -0.02);

          nerveGroup.add(
            createCurvedTubeMesh([canalPt, mid1, mid2, foramenVec], 0.024, 10, 6, 'nerve_lower', false, fdi)
          );
        });
      });
    }
  });

  if (lowerFrontCanalNodes.length === 2) {
    const midLowerPt = lowerFrontCanalNodes[0].clone().lerp(lowerFrontCanalNodes[1], 0.5);
    midLowerPt.y -= 0.03;
    midLowerPt.z += 0.05;
    nerveGroup.add(
      createCurvedTubeMesh(
        [lowerFrontCanalNodes[0], midLowerPt, lowerFrontCanalNodes[1]],
        0.032,
        14,
        8,
        'nerve_lower',
        false
      )
    );
  }

  // 3. INTERNAL DENTAL PULP CHAMBERS & FULL-LENGTH ROOT CANALS IN JAW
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
    if (!cervical) return;

    const cervicalVec = new THREE.Vector3(...cervical);
    const axisVec = new THREE.Vector3(...(toothData.frame?.axis || [0, isUpper ? -1 : 1, 0])).normalize();
    const buccal = new THREE.Vector3(...(toothData.frame?.buccal || [0, 0, 1])).normalize();
    const mesial = new THREE.Vector3(...(toothData.frame?.mesial || [1, 0, 0])).normalize();

    const { entries: foraminaEntries } = getToothForaminaEntries(fdi, toothData, manifestData, isUpper);

    const toothPulpSlot = new THREE.Group();
    toothPulpSlot.name = `JawToothPulpSlot_${fdi}`;
    toothPulpSlot.userData.fdi = fdi;

    const chamberBounds = manifestData.meshes?.[`pulp-chamber-${fdi}`]?.bounds;
    let chamberCenter = cervicalVec.clone().addScaledVector(axisVec, 0.20);
    let chamberSize = new THREE.Vector3(
      toothNumberInQuad >= 6 ? 0.24 : (toothNumberInQuad >= 4 ? 0.16 : 0.12),
      0.24,
      toothNumberInQuad >= 6 ? 0.24 : (toothNumberInQuad >= 4 ? 0.17 : 0.12)
    );

    if (chamberBounds) {
      const minB = new THREE.Vector3(...chamberBounds[0]);
      const maxB = new THREE.Vector3(...chamberBounds[1]);
      chamberCenter = minB.clone().add(maxB).multiplyScalar(0.5);
      chamberSize = maxB.clone().sub(minB);
    }

    const chamberMesh = new THREE.Mesh(sharedBoxyPulpGeo);
    chamberMesh.position.copy(chamberCenter);
    chamberMesh.scale.set(
      THREE.MathUtils.clamp(chamberSize.x * 0.88, 0.11, 0.26),
      THREE.MathUtils.clamp(chamberSize.y * 0.90, 0.13, 0.28),
      THREE.MathUtils.clamp(chamberSize.z * 0.88, 0.11, 0.26)
    );
    chamberMesh.name = `dental-pulp-chamber-${fdi}`;
    chamberMesh.userData.tissueType = 'pulp';
    chamberMesh.userData.fdi = fdi;
    chamberMesh.userData.isUpperArch = isUpper;
    chamberMesh.frustumCulled = false;
    toothPulpSlot.add(chamberMesh);

    // Full-length root canals starting directly at foramenVec (0% retraction!) through canalBounds into chamberCenter
    foraminaEntries.forEach(([key, foramenVec], rIdx) => {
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
        .addScaledVector(radialDir, foraminaEntries.length > 1 ? 0.09 : 0.04)
        .addScaledVector(mesial, (rIdx % 2 === 0 ? -1 : 1) * 0.03);

      if (canalBounds) {
        const cMin = new THREE.Vector3(...canalBounds[0]);
        const cMax = new THREE.Vector3(...canalBounds[1]);
        const cMid = cMin.clone().add(cMax).multiplyScalar(0.5);
        midCanalPt.lerp(cMid, 0.72);
      }

      const orificePt = cervicalVec.clone().lerp(chamberCenter, 0.45)
        .addScaledVector(radialDir, foraminaEntries.length > 1 ? 0.055 : 0.015);

      const canalCurve = new THREE.CatmullRomCurve3(
        [foramenVec.clone(), midCanalPt, orificePt, chamberCenter.clone()],
        false,
        'centripetal',
        0.5
      );

      const startR = 0.022;
      const midR = toothNumberInQuad >= 6 ? 0.038 : 0.042;
      const endR = toothNumberInQuad >= 6 ? 0.052 : 0.056;

      const canalGeo = createSeamlessTaperedTubeGeometry(canalCurve, 18, 10, startR, midR, endR);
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
 * Refines the pulp chamber into a full-cavity boxy cushion with softly beveled corners.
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

  const fillScale = 1.02;
  const count = posAttr.count;
  const newPos = new Float32Array(count * 3);
  const newNorm = new Float32Array(count * 3);

  for (let i = 0; i < count; i++) {
    const nx = (posAttr.getX(i) - cx) / hx;
    const ny = (posAttr.getY(i) - cy) / hy;
    const nz = (posAttr.getZ(i) - cz) / hz;

    const m3 = Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz));
    const pNorm = Math.pow(
      Math.pow(Math.abs(nx), 5.0) + Math.pow(Math.abs(ny), 5.0) + Math.pow(Math.abs(nz), 5.0),
      1 / 5.0
    );
    const bevelFactor = pNorm > 1e-5 ? THREE.MathUtils.lerp(1.0, m3 / pNorm, 0.42) : 1.0;

    const sx = nx * bevelFactor * fillScale;
    const sy = ny * bevelFactor * fillScale;
    const sz = nz * bevelFactor * fillScale;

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
 * Classifies single-tooth meshes, preserves 100% of every root canal's full length
 * from root apex to coronal opening, and connects the coronal end of every root canal
 * seamlessly into the pulp chamber without any protruding barbs or gaps.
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
      c.userData.tissueType = 'dentin';
      c.userData.excludedSleeve = true;
      c.visible = false;
    } else {
      c.userData.tissueType = 'dentin';
    }
  });

  if (!chamberMesh) return;

  refineCompactBoxyPulpChamber(chamberMesh);

  if (canalMeshes.length === 0 || !chamberMesh.parent) return;

  const parentObj = chamberMesh.parent;
  parentObj.updateMatrixWorld(true);

  const chamberBox = new THREE.Box3().setFromObject(chamberMesh);
  const chamberCenterWorld = chamberBox.getCenter(new THREE.Vector3());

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
        const islSpan = isl.maxY - isl.minY;
        const distFromApex = isUpper
          ? (meshMaxY - isl.maxY)
          : (isl.minY - meshMinY);

        // Collapse ONLY tiny disconnected coronal roof pegs (never real root canals!)
        if (distFromApex > meshSpanY * 0.55 && islSpan < meshSpanY * 0.35) {
          isl.indices.forEach(vIdx => {
            posAttr.setXYZ(
              vIdx,
              chamberCenterInCanalLocal.x,
              chamberCenterInCanalLocal.y,
              chamberCenterInCanalLocal.z
            );
          });
          modifiedCanalGeo = true;
        } else {
          activeCanalIslands.push(isl);
        }
      });

      if (activeCanalIslands.length === 0) {
        activeCanalIslands.push(islands[0]);
      }
    }

    // For EVERY active canal island, keep 100% of its root length and connect its coronal end to the pulp chamber
    activeCanalIslands.forEach((isl, islIdx) => {
      const islSpanY = Math.max(isl.maxY - isl.minY, 0.08);
      const coronalY = isUpper ? isl.minY : isl.maxY;
      const apicalY = isUpper ? isl.maxY : isl.minY;

      const tipBand = Math.max(Math.min(islSpanY * 0.10, 0.08), 0.025);
      const neck1Band = Math.max(Math.min(islSpanY * 0.24, 0.19), 0.06);
      const neck2Band = Math.max(Math.min(islSpanY * 0.38, 0.31), 0.11);
      const apexTipBand = Math.max(islSpanY * 0.06, 0.03);

      const tipVerts = [];
      const neck1Verts = [];
      const neck2Verts = [];
      const apexTipVerts = [];

      for (let k = 0; k < isl.indices.length; k++) {
        const vIdx = isl.indices[k];
        const v = worldVerts[vIdx];
        const dyCoronal = Math.abs(v.y - coronalY);
        const dyApical = Math.abs(v.y - apicalY);

        if (dyApical <= apexTipBand) {
          apexTipVerts.push({ vIdx, v, dyApical });
        }

        if (dyCoronal <= tipBand) {
          tipVerts.push({ vIdx, v, dyCoronal });
        } else if (dyCoronal <= neck1Band) {
          neck1Verts.push(v);
        } else if (dyCoronal <= neck2Band) {
          neck2Verts.push(v);
        }
      }

      // Gently taper only the extreme 6% apical tip radially around its own tip centroid
      // (preserving 100% of the canal's length all the way to the root apex!)
      if (apexTipVerts.length >= 2) {
        const apexCentroid = new THREE.Vector3();
        apexTipVerts.forEach(a => apexCentroid.add(a.v));
        apexCentroid.divideScalar(apexTipVerts.length);

        apexTipVerts.forEach(({ vIdx, v, dyApical }) => {
          const uTip = 1.0 - (dyApical / Math.max(apexTipBand, 1e-4));
          v.x = THREE.MathUtils.lerp(v.x, apexCentroid.x, uTip * 0.35);
          v.z = THREE.MathUtils.lerp(v.z, apexCentroid.z, uTip * 0.35);
          const localV = canalMesh.worldToLocal(v.clone());
          posAttr.setXYZ(vIdx, localV.x, localV.y, localV.z);
          modifiedCanalGeo = true;
        });
      }

      if (tipVerts.length === 0) return;

      const tipWorld = new THREE.Vector3();
      tipVerts.forEach(t => tipWorld.add(t.v));
      tipWorld.divideScalar(tipVerts.length);

      const neck1World = new THREE.Vector3();
      if (neck1Verts.length > 0) {
        neck1Verts.forEach(v => neck1World.add(v));
        neck1World.divideScalar(neck1Verts.length);
      } else {
        neck1World.copy(tipWorld).add(new THREE.Vector3(0, isUpper ? 0.10 : -0.10, 0));
      }

      const neck2World = new THREE.Vector3();
      if (neck2Verts.length > 0) {
        neck2Verts.forEach(v => neck2World.add(v));
        neck2World.divideScalar(neck2Verts.length);
      } else {
        neck2World.copy(neck1World).add(new THREE.Vector3(0, isUpper ? 0.12 : -0.12, 0));
      }

      const incomingDir = tipWorld.clone().sub(neck1World);
      if (incomingDir.lengthSq() > 1e-6) {
        incomingDir.normalize();
      } else {
        incomingDir.set(0, isUpper ? -1 : 1, 0);
      }

      // Measure canal radius at neck1World
      const sampleForRadius = neck1Verts.length >= 4 ? neck1Verts : tipVerts.map(t => t.v);
      const sampleCenter = neck1Verts.length >= 4 ? neck1World : tipWorld;
      let sumRadius = 0;
      const diff = new THREE.Vector3();

      sampleForRadius.forEach(v => {
        diff.copy(v).sub(sampleCenter);
        const along = diff.dot(incomingDir);
        const perpSq = Math.max(0, diff.lengthSq() - along * along);
        sumRadius += Math.sqrt(perpSq);
      });

      const measuredRadius = sampleForRadius.length > 0
        ? (sumRadius / sampleForRadius.length)
        : 0.038;
      const canalRadius = THREE.MathUtils.clamp(measuredRadius, 0.030, 0.052);

      // Radially clamp any sticking-out coronal bevel lip strictly inside the cylinder of the bridge
      // (preserving the full 3D cylinder thickness without collapsing vertices to a 1D line!)
      const maxLipRadius = canalRadius * 0.90;
      tipVerts.forEach(({ vIdx, v, dyCoronal }) => {
        const u = 1.0 - (dyCoronal / Math.max(tipBand, 1e-4));
        const axisPt = neck1World.clone().lerp(tipWorld, u);
        const radialVec = v.clone().sub(axisPt);
        radialVec.y = 0;
        const rLen = radialVec.length();
        if (rLen > maxLipRadius) {
          radialVec.multiplyScalar(maxLipRadius / rLen);
          v.x = axisPt.x + radialVec.x;
          v.z = axisPt.z + radialVec.z;
          const localV = canalMesh.worldToLocal(v.clone());
          posAttr.setXYZ(vIdx, localV.x, localV.y, localV.z);
          modifiedCanalGeo = true;
        }
      });

      // Route bridge directly through neck1World -> tipWorld -> furcationEntryWorld -> chamberCenterWorld
      const startInsideNeckWorld = neck2World.clone().lerp(neck1World, 0.45);

      const furcationEntryWorld = new THREE.Vector3(
        THREE.MathUtils.lerp(tipWorld.x, chamberCenterWorld.x, 0.48),
        THREE.MathUtils.lerp(tipWorld.y, chamberCenterWorld.y, 0.52),
        THREE.MathUtils.lerp(tipWorld.z, chamberCenterWorld.z, 0.48)
      );

      const deepCoreWorld = new THREE.Vector3(
        THREE.MathUtils.lerp(tipWorld.x, chamberCenterWorld.x, 0.85),
        chamberCenterWorld.y,
        THREE.MathUtils.lerp(tipWorld.z, chamberCenterWorld.z, 0.85)
      );

      const localPts = [
        parentObj.worldToLocal(startInsideNeckWorld),
        parentObj.worldToLocal(neck1World.clone()),
        parentObj.worldToLocal(tipWorld.clone()),
        parentObj.worldToLocal(furcationEntryWorld),
        parentObj.worldToLocal(deepCoreWorld)
      ];

      const bridgeCurve = new THREE.CatmullRomCurve3(localPts, false, 'centripetal', 0.5);
      const bridgeGeo = createSeamlessTaperedTubeGeometry(
        bridgeCurve,
        18,
        12,
        canalRadius * 1.02,
        canalRadius * 1.14,
        Math.max(canalRadius * 1.36, 0.056)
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
