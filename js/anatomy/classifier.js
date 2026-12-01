/* ==========================================================================
   Anatomical Classifier, Organic Pulp Chamber Softener & Root-to-Pulp Fusion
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

  const sharedSphereGeo = new THREE.SphereGeometry(1, 16, 14);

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
 * Transforms the raw blocky cube geometry of single-tooth pulp-chamber meshes
 * into a soft, rounded, organic anatomical pulp chamber using ellipsoidal
 * corner-rounding + 6-pass spatial Laplacian smoothing + welded normals.
 */
function softenPulpChamberGeometry(chamberMesh) {
  try {
    if (!chamberMesh || !chamberMesh.geometry) return;
    const geo = chamberMesh.geometry.clone();
    const posAttr = geo.attributes.position;
    if (!posAttr || posAttr.count === 0) return;

    const count = posAttr.count;
    const positions = new Float32Array(count * 3);

    let minX = Infinity, minY = Infinity, minZ = Infinity;
    let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;

    for (let i = 0; i < count; i++) {
      const x = posAttr.getX(i);
      const y = posAttr.getY(i);
      const z = posAttr.getZ(i);
      positions[i * 3] = x;
      positions[i * 3 + 1] = y;
      positions[i * 3 + 2] = z;
      if (x < minX) minX = x;
      if (x > maxX) maxX = x;
      if (y < minY) minY = y;
      if (y > maxY) maxY = y;
      if (z < minZ) minZ = z;
      if (z > maxZ) maxZ = z;
    }

    const cx = (minX + maxX) * 0.5;
    const cy = (minY + maxY) * 0.5;
    const cz = (minZ + maxZ) * 0.5;
    const hx = Math.max((maxX - minX) * 0.5, 1e-4);
    const hy = Math.max((maxY - minY) * 0.5, 1e-4);
    const hz = Math.max((maxZ - minZ) * 0.5, 1e-4);

    // 1. De-cube pass: round off the 90-degree square corners into an organic oval capsule
    for (let i = 0; i < count; i++) {
      const nx = (positions[i * 3] - cx) / hx;
      const ny = (positions[i * 3 + 1] - cy) / hy;
      const nz = (positions[i * 3 + 2] - cz) / hz;

      const chebXZ = Math.max(Math.abs(nx), Math.abs(nz));
      const euclXZ = Math.hypot(nx, nz);
      const roundXZ = euclXZ > 1e-5
        ? THREE.MathUtils.lerp(1.0, chebXZ / euclXZ, 0.85)
        : 1.0;

      const verticalTaper = 1.0 - 0.16 * (ny * ny);
      const domeY = 1.0 - 0.20 * Math.min(chebXZ * chebXZ, 1.0);

      positions[i * 3] = cx + nx * hx * roundXZ * verticalTaper;
      positions[i * 3 + 1] = cy + ny * hy * domeY;
      positions[i * 3 + 2] = cz + nz * hz * roundXZ * verticalTaper;
    }

    // 2. Build spatial hash of unique vertices so even split-seam triangles smooth seamlessly
    const uniqueMap = new Map();
    const vertToUnique = new Int32Array(count);
    let uniqueCoords = [];

    for (let i = 0; i < count; i++) {
      const x = positions[i * 3];
      const y = positions[i * 3 + 1];
      const z = positions[i * 3 + 2];
      const key = `${Math.round(x * 2500)},${Math.round(y * 2500)},${Math.round(z * 2500)}`;
      let uIdx = uniqueMap.get(key);
      if (uIdx === undefined) {
        uIdx = uniqueCoords.length / 3;
        uniqueMap.set(key, uIdx);
        uniqueCoords.push(x, y, z);
      }
      vertToUnique[i] = uIdx;
    }

    const numUnique = uniqueCoords.length / 3;
    let uPos = new Float32Array(uniqueCoords);
    const neighbors = Array.from({ length: numUnique }, () => new Set());

    const indexAttr = geo.index;
    const triCount = indexAttr ? (indexAttr.count / 3) : Math.floor(count / 3);

    for (let t = 0; t < triCount; t++) {
      const i0 = indexAttr ? indexAttr.getX(t * 3) : (t * 3);
      const i1 = indexAttr ? indexAttr.getX(t * 3 + 1) : (t * 3 + 1);
      const i2 = indexAttr ? indexAttr.getX(t * 3 + 2) : (t * 3 + 2);

      const u0 = vertToUnique[i0];
      const u1 = vertToUnique[i1];
      const u2 = vertToUnique[i2];

      if (u0 !== u1) { neighbors[u0].add(u1); neighbors[u1].add(u0); }
      if (u1 !== u2) { neighbors[u1].add(u2); neighbors[u2].add(u1); }
      if (u2 !== u0) { neighbors[u2].add(u0); neighbors[u0].add(u2); }
    }

    // 3. Run 6 passes of Laplacian organic mesh smoothing
    const nextUPos = new Float32Array(uPos.length);
    const lambda = 0.48;

    for (let iter = 0; iter < 6; iter++) {
      for (let u = 0; u < numUnique; u++) {
        const nb = neighbors[u];
        if (nb.size === 0) {
          nextUPos[u * 3] = uPos[u * 3];
          nextUPos[u * 3 + 1] = uPos[u * 3 + 1];
          nextUPos[u * 3 + 2] = uPos[u * 3 + 2];
          continue;
        }
        let sx = 0, sy = 0, sz = 0;
        nb.forEach(nIdx => {
          sx += uPos[nIdx * 3];
          sy += uPos[nIdx * 3 + 1];
          sz += uPos[nIdx * 3 + 2];
        });
        const inv = 1.0 / nb.size;
        nextUPos[u * 3] = THREE.MathUtils.lerp(uPos[u * 3], sx * inv, lambda);
        nextUPos[u * 3 + 1] = THREE.MathUtils.lerp(uPos[u * 3 + 1], sy * inv, lambda);
        nextUPos[u * 3 + 2] = THREE.MathUtils.lerp(uPos[u * 3 + 2], sz * inv, lambda);
      }
      uPos.set(nextUPos);
    }

    for (let i = 0; i < count; i++) {
      const u = vertToUnique[i];
      positions[i * 3] = uPos[u * 3];
      positions[i * 3 + 1] = uPos[u * 3 + 1];
      positions[i * 3 + 2] = uPos[u * 3 + 2];
    }

    geo.setAttribute('position', new THREE.BufferAttribute(positions, 3));

    // 4. Compute welded smooth vertex normals across all shared spatial vertices
    geo.computeVertexNormals();
    const normAttr = geo.attributes.normal;
    if (normAttr) {
      const uNorms = new Float32Array(numUnique * 3);
      for (let i = 0; i < count; i++) {
        const u = vertToUnique[i];
        uNorms[u * 3] += normAttr.getX(i);
        uNorms[u * 3 + 1] += normAttr.getY(i);
        uNorms[u * 3 + 2] += normAttr.getZ(i);
      }
      for (let u = 0; u < numUnique; u++) {
        const len = Math.hypot(uNorms[u * 3], uNorms[u * 3 + 1], uNorms[u * 3 + 2]) || 1;
        uNorms[u * 3] /= len;
        uNorms[u * 3 + 1] /= len;
        uNorms[u * 3 + 2] /= len;
      }
      const smoothNorms = new Float32Array(count * 3);
      for (let i = 0; i < count; i++) {
        const u = vertToUnique[i];
        smoothNorms[i * 3] = uNorms[u * 3];
        smoothNorms[i * 3 + 1] = uNorms[u * 3 + 1];
        smoothNorms[i * 3 + 2] = uNorms[u * 3 + 2];
      }
      geo.setAttribute('normal', new THREE.BufferAttribute(smoothNorms, 3));
    }

    geo.computeBoundingBox();
    geo.computeBoundingSphere();
    chamberMesh.geometry = geo;
  } catch (err) {
    console.warn('Could not soften pulp chamber geometry:', err);
  }
}

/**
 * Classifies single-tooth meshes into 3 clean layers (Enamel, Dentin, Pulp),
 * softens the boxy pulp chamber into an organic form, and fuses all root canals
 * (including 18, 27, 28) seamlessly into the solid core of the pulp chamber.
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

  // 1. Soften the blocky pulp chamber cube into a rounded, organic anatomical structure
  softenPulpChamberGeometry(chamberMesh);
  chamberMesh.updateMatrixWorld(true);

  if (canalMeshes.length === 0 || !chamberMesh.parent) return;

  const parentObj = chamberMesh.parent;
  parentObj.updateMatrixWorld(true);

  // 2. Compute the true solid core centroid of the softened pulp chamber in World Space
  const chamberPosAttr = chamberMesh.geometry.attributes.position;
  const chamberBox = new THREE.Box3().setFromObject(chamberMesh);
  const chamberCoreWorld = new THREE.Vector3();

  if (chamberPosAttr && chamberPosAttr.count > 0) {
    const tmp = new THREE.Vector3();
    for (let i = 0; i < chamberPosAttr.count; i++) {
      tmp.fromBufferAttribute(chamberPosAttr, i);
      chamberMesh.localToWorld(tmp);
      chamberCoreWorld.add(tmp);
    }
    chamberCoreWorld.divideScalar(chamberPosAttr.count);
  } else {
    chamberBox.getCenter(chamberCoreWorld);
  }

  // Add a smooth rounded coronal dome inside the pulp chamber roof so all incoming canals blend organically
  const chSize = chamberBox.getSize(new THREE.Vector3());
  const domeMesh = new THREE.Mesh(new THREE.SphereGeometry(1, 16, 14));
  const domeWorldPos = new THREE.Vector3(
    chamberCoreWorld.x,
    THREE.MathUtils.lerp(chamberCoreWorld.y, isUpper ? chamberBox.max.y : chamberBox.min.y, 0.25),
    chamberCoreWorld.z
  );
  domeMesh.position.copy(parentObj.worldToLocal(domeWorldPos));
  domeMesh.scale.set(
    Math.max(chSize.x * 0.44, 0.12),
    Math.max(chSize.y * 0.38, 0.12),
    Math.max(chSize.z * 0.44, 0.12)
  );
  domeMesh.name = `pulp-chamber-dome-${fdi}`;
  domeMesh.userData.tissueType = 'pulp';
  domeMesh.userData.fdi = fdi;
  domeMesh.userData.isUpperArch = isUpper;
  domeMesh.frustumCulled = false;
  parentObj.add(domeMesh);

  // 3. Trace every root canal from 18% inside its coronal neck directly into chamberCoreWorld
  canalMeshes.forEach((canalMesh, idx) => {
    const posAttr = canalMesh.geometry?.attributes?.position;
    if (!posAttr || posAttr.count === 0) return;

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

    const spanY = Math.max(maxY - minY, 0.1);

    // Slice the canal along Y from its coronal end (0%) up toward its middle (35%)
    const bandTip = [];   // 0% .. 10% from coronal Y end
    const bandNeck = [];  // 10% .. 22% from coronal Y end
    const bandMid = [];   // 22% .. 36% from coronal Y end

    for (let i = 0; i < worldVerts.length; i++) {
      const v = worldVerts[i];
      const normY = isUpper
        ? ((v.y - minY) / spanY)
        : ((maxY - v.y) / spanY);

      if (normY <= 0.10) {
        bandTip.push(v);
      } else if (normY <= 0.22) {
        bandNeck.push(v);
      } else if (normY <= 0.36) {
        bandMid.push(v);
      }
    }

    if (bandTip.length === 0) return;

    // If the coronal tip bends horizontally (like the palatal root of 18, 27, 28),
    // pick the subset of bandTip closest to chamberCoreWorld so we hit the exact mouth of the tube.
    let minDistToCore = Infinity;
    for (let i = 0; i < bandTip.length; i++) {
      const d = bandTip[i].distanceTo(chamberCoreWorld);
      if (d < minDistToCore) minDistToCore = d;
    }

    const mouthVerts = bandTip.filter(v => v.distanceTo(chamberCoreWorld) <= minDistToCore + 0.08);
    const activeTipVerts = mouthVerts.length > 0 ? mouthVerts : bandTip;

    const tipCenterWorld = new THREE.Vector3();
    activeTipVerts.forEach(v => tipCenterWorld.add(v));
    tipCenterWorld.divideScalar(activeTipVerts.length);

    let avgRadius = 0;
    activeTipVerts.forEach(v => {
      avgRadius += v.distanceTo(tipCenterWorld);
    });
    avgRadius = activeTipVerts.length > 0 ? (avgRadius / activeTipVerts.length) : 0.055;
    const bridgeRadius = THREE.MathUtils.clamp(avgRadius * 1.15, 0.052, 0.078);

    const neckCenterWorld = new THREE.Vector3();
    if (bandNeck.length > 0) {
      bandNeck.forEach(v => neckCenterWorld.add(v));
      neckCenterWorld.divideScalar(bandNeck.length);
    } else {
      neckCenterWorld.copy(tipCenterWorld).add(new THREE.Vector3(0, isUpper ? 0.14 : -0.14, 0));
    }

    const midCenterWorld = new THREE.Vector3();
    if (bandMid.length > 0) {
      bandMid.forEach(v => midCenterWorld.add(v));
      midCenterWorld.divideScalar(bandMid.length);
    } else {
      midCenterWorld.copy(neckCenterWorld).add(new THREE.Vector3(0, isUpper ? 0.14 : -0.14, 0));
    }

    // Intermediate control point curving smoothly from the canal mouth into the pulp chamber roof
    const furcationEntryWorld = new THREE.Vector3(
      THREE.MathUtils.lerp(tipCenterWorld.x, chamberCoreWorld.x, 0.48),
      THREE.MathUtils.lerp(tipCenterWorld.y, chamberCoreWorld.y, 0.42),
      THREE.MathUtils.lerp(tipCenterWorld.z, chamberCoreWorld.z, 0.48)
    );

    const localPts = [
      parentObj.worldToLocal(midCenterWorld.clone().lerp(neckCenterWorld, 0.5)),
      parentObj.worldToLocal(neckCenterWorld.clone()),
      parentObj.worldToLocal(tipCenterWorld.clone()),
      parentObj.worldToLocal(furcationEntryWorld.clone()),
      parentObj.worldToLocal(chamberCoreWorld.clone())
    ];

    const bridgeCurve = new THREE.CatmullRomCurve3(localPts, false, 'centripetal', 0.5);
    const bridgeGeo = new THREE.TubeGeometry(bridgeCurve, 18, bridgeRadius, 12, false);
    const bridgeMesh = new THREE.Mesh(bridgeGeo);
    bridgeMesh.name = `pulp-canal-bridge-${fdi}-${idx}`;
    bridgeMesh.userData.tissueType = 'pulp';
    bridgeMesh.userData.fdi = fdi;
    bridgeMesh.userData.isUpperArch = isUpper;
    bridgeMesh.frustumCulled = false;

    parentObj.add(bridgeMesh);
  });
}
