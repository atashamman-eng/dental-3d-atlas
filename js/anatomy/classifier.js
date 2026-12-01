/* ==========================================================================
   Fast Anatomical Classifier, Island-Aware Canal Fusion & Tapered Bridges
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

    const m3 = Math.max(Math.abs(nx), Math.abs(ny), Math.abs(nz));
    const r3 = Math.hypot(nx, ny, nz);
    const sphereFactor = r3 > 1e-5 ? (m3 / r3) : 1.0;
    const blend = 0.82 * sphereFactor + 0.18;

    const crownSign = isUpper ? -ny : ny;
    const taperXZ = 1.0 - 0.10 * Math.max(0, crownSign);

    const sx = nx * blend * taperXZ;
    const sy = ny * blend;
    const sz = nz * blend * taperXZ;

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

/**
 * Splits a canal mesh into connected 3D triangle islands using fast spatial Union-Find.
 * This detects when a canal mesh (such as in teeth 17, 18, 27, 28) was Boolean-split
 * into an upper main canal island and an orphaned lower vertical stub on the pulp roof.
 */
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
      const n0 = vertToNode[i0];
      const n1 = vertToNode[i1];
      const n2 = vertToNode[i2];
      union(n0, n1);
      union(n1, n2);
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
 * Builds a custom variable-radius (tapered) tube geometry along a 3D curve so the
 * bridge matches the exact canal diameter at the joint (no collar step) and flares
 * smoothly as it merges into the pulp chamber.
 */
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
    if (u <= 0.35) {
      r = THREE.MathUtils.lerp(startRadius, midRadius, u / 0.35);
    } else {
      r = THREE.MathUtils.lerp(midRadius, endRadius, (u - 0.35) / 0.65);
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
 * Classifies single-tooth meshes into 3 clean layers (Enamel, Dentin, Pulp),
 * softens the boxy pulp chamber, collapses any orphaned vertical stub islands
 * (in teeth 17, 18, 27, 28), and connects every true root canal island seamlessly
 * into the pulp chamber.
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

  // 2. Process each canal mesh using 3D island decomposition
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
      // Multiple islands inside a single canal mesh (e.g. teeth 17, 18, 27, 28):
      // Keep islands that extend into the root apex half; collapse orphaned coronal vertical stubs
      islands.forEach(isl => {
        const distFromApex = isUpper
          ? (meshMaxY - isl.maxY)
          : (isl.minY - meshMinY);

        if (distFromApex < meshSpanY * 0.42) {
          activeCanalIslands.push(isl);
        } else {
          // Orphaned lower vertical peg sitting on top of the pulp chamber:
          // collapse its vertices inside the pulp chamber center so it never sticks up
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

    if (modifiedCanalGeo) {
      posAttr.needsUpdate = true;
      canalMesh.geometry.computeBoundingBox();
      canalMesh.geometry.computeBoundingSphere();
    }

    // 3. Build a seamless, tapered anatomical bridge for every active canal island
    activeCanalIslands.forEach((isl, islIdx) => {
      const islSpanY = Math.max(isl.maxY - isl.minY, 0.08);
      const coronalY = isUpper ? isl.minY : isl.maxY;

      const tipBand = Math.max(Math.min(islSpanY * 0.11, 0.085), 0.025);
      const neck1Band = Math.max(Math.min(islSpanY * 0.25, 0.19), 0.06);
      const neck2Band = Math.max(Math.min(islSpanY * 0.40, 0.31), 0.11);

      const tipVerts = [];
      const neck1Verts = [];
      const neck2Verts = [];

      for (let k = 0; k < isl.indices.length; k++) {
        const v = worldVerts[isl.indices[k]];
        const dy = Math.abs(v.y - coronalY);
        if (dy <= tipBand) {
          tipVerts.push(v);
        } else if (dy <= neck1Band) {
          neck1Verts.push(v);
        } else if (dy <= neck2Band) {
          neck2Verts.push(v);
        }
      }

      if (tipVerts.length === 0) return;

      const rawTipWorld = new THREE.Vector3();
      tipVerts.forEach(v => rawTipWorld.add(v));
      rawTipWorld.divideScalar(tipVerts.length);

      const neck1World = new THREE.Vector3();
      if (neck1Verts.length > 0) {
        neck1Verts.forEach(v => neck1World.add(v));
        neck1World.divideScalar(neck1Verts.length);
      } else {
        neck1World.copy(rawTipWorld).add(new THREE.Vector3(0, isUpper ? 0.10 : -0.10, 0));
      }

      const neck2World = new THREE.Vector3();
      if (neck2Verts.length > 0) {
        neck2Verts.forEach(v => neck2World.add(v));
        neck2World.divideScalar(neck2Verts.length);
      } else {
        neck2World.copy(neck1World).add(new THREE.Vector3(0, isUpper ? 0.12 : -0.12, 0));
      }

      // Canal incoming tangent direction (from root toward pulp chamber)
      const incomingDir = neck1World.clone().sub(neck2World);
      if (incomingDir.lengthSq() > 1e-6) {
        incomingDir.normalize();
      } else {
        incomingDir.set(0, isUpper ? -1 : 1, 0);
      }

      // Measure true cylindrical radius of the canal at neck1World (above any diagonal bevel cut)
      const sampleForRadius = neck1Verts.length >= 4 ? neck1Verts : tipVerts;
      const sampleCenter = neck1Verts.length >= 4 ? neck1World : rawTipWorld;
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

      // Re-center tipWorld along the cylinder axis if the tip was shaved by a diagonal bevel cut
      const tipDist = Math.max(neck1World.distanceTo(rawTipWorld), 0.04);
      const axisProjectedTip = neck1World.clone().addScaledVector(incomingDir, tipDist);
      const tipWorld = rawTipWorld.clone().lerp(axisProjectedTip, 0.38);

      // Smooth anatomical curve continuing along incomingDir and arcing into the pulp chamber roof
      const distToChamber = tipWorld.distanceTo(chamberCenterWorld);
      const tangentExtension = tipWorld.clone().addScaledVector(
        incomingDir,
        Math.min(distToChamber * 0.34, 0.18)
      );
      const directMid = new THREE.Vector3(
        THREE.MathUtils.lerp(tipWorld.x, chamberCenterWorld.x, 0.45),
        THREE.MathUtils.lerp(tipWorld.y, chamberCenterWorld.y, 0.48),
        THREE.MathUtils.lerp(tipWorld.z, chamberCenterWorld.z, 0.45)
      );
      const furcationEntryWorld = tangentExtension.lerp(directMid, 0.62);

      const deepCoreWorld = new THREE.Vector3(
        THREE.MathUtils.lerp(tipWorld.x, chamberCenterWorld.x, 0.82),
        chamberCenterWorld.y,
        THREE.MathUtils.lerp(tipWorld.z, chamberCenterWorld.z, 0.82)
      );

      // Start inside the intact cylindrical neck (between neck2 and neck1) so the bevel is 100% filled
      const startInsideNeckWorld = neck2World.clone().lerp(neck1World, 0.45);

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
        canalRadius * 0.92,
        canalRadius * 1.03,
        Math.max(canalRadius * 1.28, 0.052)
      );

      const bridgeMesh = new THREE.Mesh(bridgeGeo);
      bridgeMesh.name = `pulp-canal-bridge-${fdi}-${idx}-${islIdx}`;
      bridgeMesh.userData.tissueType = 'pulp';
      bridgeMesh.userData.fdi = fdi;
      bridgeMesh.userData.isUpperArch = isUpper;
      bridgeMesh.frustumCulled = false;

      parentObj.add(bridgeMesh);
    });
  });
}
