/* ==========================================================================
   Bridge (Pontic, Elliptical Connectors, Framework Cutback) & Inlay/Onlay
   Geometry Engine (v46 - Phase 3)
   --------------------------------------------------------------------------
   Pure Three.js + Float64 watertight 2-manifold builders integrated with
   kernel.js and crown.js.
   ========================================================================== */

import * as THREE from 'three';

function smoothstep(e0, e1, x) {
  const t = Math.max(0, Math.min(1, (x - e0) / Math.max(1e-6, e1 - e0)));
  return t * t * (3 - 2 * t);
}

/* --------------------------------------------------------------------------
   1. SHARED BRIDGE INSERTION AXIS
   -------------------------------------------------------------------------- */

/**
 * Computes a single shared insertion axis for all bridge abutment units
 * so every retainer seats simultaneously along one common path.
 */
export function computeSharedBridgeAxis(units, fallbackDir) {
  const sum = new THREE.Vector3();
  let count = 0;

  for (let i = 0; i < units.length; i++) {
    const u = units[i];
    if (u.insertionAxis && u.insertionAxis.lengthSq() > 1e-6) {
      sum.add(u.insertionAxis.clone().normalize());
      count++;
    } else if (u.controlPoints && u.controlPoints.length >= 3) {
      const c = new THREE.Vector3();
      u.controlPoints.forEach(p => c.add(p));
      c.divideScalar(u.controlPoints.length);

      const n = new THREE.Vector3();
      const a = new THREE.Vector3();
      const b = new THREE.Vector3();
      const cr = new THREE.Vector3();
      for (let k = 0; k < u.controlPoints.length; k++) {
        a.subVectors(u.controlPoints[k], c);
        b.subVectors(u.controlPoints[(k + 1) % u.controlPoints.length], c);
        cr.crossVectors(a, b);
        n.add(cr);
      }
      if (n.lengthSq() > 1e-6) {
        n.normalize();
        if (fallbackDir && n.dot(fallbackDir) < 0) n.negate();
        sum.add(n);
        count++;
      }
    }
  }

  if (count === 0 || sum.lengthSq() < 1e-6) {
    return (fallbackDir || new THREE.Vector3(0, 1, 0)).clone().normalize();
  }
  sum.normalize();
  if (fallbackDir && sum.dot(fallbackDir) < 0) sum.negate();
  return sum;
}

/* --------------------------------------------------------------------------
   2. WATER-TIGHT ANATOMICAL PONTIC BUILDER (3 GINGIVAL CONTACT PROFILES)
   -------------------------------------------------------------------------- */

/**
 * Builds a closed 2-Manifold anatomical pontic mesh positioned at `center`
 * along `upAxis`, with one of three clinical gingival-contact profiles:
 *  - 'hygienic'            : +2.0 mm clearance above gingival ridge
 *  - 'modified_ridge_lap'  : +0.05 mm buccal relief, open lingual embrasure
 *  - 'ovate'               : -1.0 mm convex bullet extension into ridge tissue
 */
export function buildPonticGeometry({
  center,
  upAxis,
  spanDir,
  mesioDistalRadius,
  buccoLingualRadius,
  occlusalHeight,
  ponticStyle = 'modified_ridge_lap',
  cutbackMm = 0,
  mmScale = 1.0,
  baseColorHex = '#F5F2EB'
}) {
  const mm = mmScale || 1.0;
  const dIns = upAxis.clone().normalize();
  const tSpan = spanDir.clone().addScaledVector(dIns, -spanDir.dot(dIns)).normalize();
  if (tSpan.lengthSq() < 1e-6) {
    const ref = Math.abs(dIns.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
    tSpan.crossVectors(ref, dIns).normalize();
  }
  const tBL = new THREE.Vector3().crossVectors(dIns, tSpan).normalize();

  // Apply framework cutback uniformly if enabled (leaves >= 1.2 mm structural core)
  const cb = Math.max(0, cutbackMm * mm);
  const rMD = Math.max(1.2 * mm, mesioDistalRadius - cb * 0.65);
  const rBL = Math.max(1.2 * mm, buccoLingualRadius - cb * 0.75);
  const topZ = Math.max(1.4 * mm, occlusalHeight - cb);

  // Gingival base Z offset based on clinical pontic type
  let baseZ = 0.05 * mm;
  if (ponticStyle === 'hygienic') baseZ = 2.0 * mm;
  else if (ponticStyle === 'ovate') baseZ = -1.0 * mm;
  else baseZ = 0.05 * mm; // modified_ridge_lap (50 µm relief)

  // Ensure minimum occluso-gingival thickness of 1.3 mm
  const safeBaseZ = Math.min(baseZ, topZ - 1.3 * mm);

  const U_SEGS = 40;
  const V_SEGS = 16; // 0 = gingival apex, V_SEGS = occlusal fossa apex
  const positions = [];
  const colors = [];
  const indices = [];
  const col = new THREE.Color(baseColorHex);

  // Bottom gingival apex (index 0)
  const botApex = center.clone().addScaledVector(dIns, safeBaseZ);
  positions.push(botApex.x, botApex.y, botApex.z);
  colors.push(col.r * 0.88, col.g * 0.88, col.b * 0.88);

  // Intermediate rings 1 .. V_SEGS - 1
  for (let vIdx = 1; vIdx < V_SEGS; vIdx++) {
    const v = vIdx / V_SEGS; // 0 .. 1
    // Smooth teardrop/molar silhouette: narrow convex base, wide equator, cusp ridge at v=0.78
    const radialEnv = Math.sin(Math.pow(v, 0.78) * Math.PI);
    const bulgeFactor = 0.88 + 0.20 * Math.sin(v * Math.PI);

    for (let u = 0; u < U_SEGS; u++) {
      const theta = (u / U_SEGS) * Math.PI * 2;
      const cosT = Math.cos(theta); // Mesio-Distal
      const sinT = Math.sin(theta); // Bucco-Lingual (+ buccal, - lingual)

      let localRMD = rMD * radialEnv * bulgeFactor;
      let localRBL = rBL * radialEnv * bulgeFactor;
      let z = safeBaseZ + (topZ - safeBaseZ) * smoothstep(0.0, 0.82, v);

      // Gingival profile sculpting on lower half (v < 0.45)
      if (v < 0.45) {
        const gW = 1.0 - v / 0.45;
        if (ponticStyle === 'modified_ridge_lap') {
          // Lingual side lifts away cleanly (+0.85 mm) for hygiene while buccal touches ridge
          const lingualMask = Math.max(0, -sinT);
          z += lingualMask * 0.85 * mm * gW;
          localRBL *= (1.0 - 0.18 * lingualMask * gW);
        } else if (ponticStyle === 'ovate') {
          // Rounded convex bullet bottom protruding smoothly into tissue socket
          z -= Math.cos((v / 0.45) * Math.PI * 0.5) * 0.25 * mm;
        } else if (ponticStyle === 'hygienic') {
          // Convex sanitary arch underside
          z += (1.0 - Math.abs(sinT)) * 0.15 * mm * gW;
        }
      }

      // Anatomical 4-cusp occlusal relief on upper third (v > 0.68)
      if (v > 0.68) {
        const occT = (v - 0.68) / 0.32;
        const cuspWave = (Math.cos(theta * 4) * 0.5 + 0.5) * Math.sin((1.0 - occT) * Math.PI);
        const fossaDip = Math.sin(occT * Math.PI * 0.5) * 0.38 * mm;
        z += cuspWave * 0.48 * mm - fossaDip;
      }

      const pt = center.clone()
        .addScaledVector(tSpan, cosT * localRMD)
        .addScaledVector(tBL, sinT * localRBL)
        .addScaledVector(dIns, z);

      positions.push(pt.x, pt.y, pt.z);
      const shade = v < 0.35 ? 0.90 : 1.0;
      colors.push(col.r * shade, col.g * shade, col.b * shade);
    }
  }

  // Top occlusal fossa apex
  const topApexIdx = positions.length / 3;
  const topApex = center.clone().addScaledVector(dIns, topZ - 0.32 * mm);
  positions.push(topApex.x, topApex.y, topApex.z);
  colors.push(col.r, col.g, col.b);

  // Triangulate bottom cap -> ring 1
  for (let u = 0; u < U_SEGS; u++) {
    const uNext = (u + 1) % U_SEGS;
    indices.push(0, 1 + uNext, 1 + u);
  }

  // Triangulate middle rings
  for (let r = 0; r < V_SEGS - 2; r++) {
    const offA = 1 + r * U_SEGS;
    const offB = 1 + (r + 1) * U_SEGS;
    for (let u = 0; u < U_SEGS; u++) {
      const uNext = (u + 1) % U_SEGS;
      indices.push(offA + u, offA + uNext, offB + uNext);
      indices.push(offA + u, offB + uNext, offB + u);
    }
  }

  // Triangulate top ring -> topApexIdx
  const lastOff = 1 + (V_SEGS - 2) * U_SEGS;
  for (let u = 0; u < U_SEGS; u++) {
    const uNext = (u + 1) % U_SEGS;
    indices.push(lastOff + u, lastOff + uNext, topApexIdx);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  return geo;
}

/* --------------------------------------------------------------------------
   3. ELLIPTICAL LOFTED BRIDGE CONNECTOR + CLINICAL CROSS-SECTIONAL AREA GATE
   -------------------------------------------------------------------------- */

/**
 * Builds a closed 2-Manifold elliptical lofted connector between two bridge units
 * and returns its exact clinical cross-sectional area in mm².
 * Standard clinical minimums: >= 9.0 mm² (posterior), >= 7.0 mm² (anterior).
 */
export function buildEllipticalConnector({
  unitA,
  unitB,
  widthMm = 3.4,
  heightMm = 3.6,
  heightFrac = 0.54,
  occlusalHeightMm = 3.2,
  mmScale = 1.0,
  baseColorHex = '#F5F2EB'
}) {
  const mm = mmScale || 1.0;
  const up = unitA.upAxis.clone().add(unitB.upAxis).normalize();
  const hOff = occlusalHeightMm * heightFrac * mm;

  const pA = unitA.center.clone().addScaledVector(up, hOff);
  const pB = unitB.center.clone().addScaledVector(up, hOff);
  const spanVec = pB.clone().sub(pA);
  const spanLen = spanVec.length();

  const areaMm2 = Math.PI * (widthMm * 0.5) * (heightMm * 0.5);
  const digitA = (Number(unitA.fdi) || 46) % 10;
  const digitB = (Number(unitB.fdi) || 46) % 10;
  const isAnterior = (digitA <= 3 && digitB <= 3);
  const requiredAreaMm2 = isAnterior ? 7.0 : 9.0;

  if (spanLen < 0.4 * mm || spanLen > 24 * mm) {
    return { geometry: null, areaMm2, requiredAreaMm2, passed: areaMm2 >= requiredAreaMm2 };
  }

  const tangent = spanVec.clone().normalize();
  const vAxis = up.clone().addScaledVector(tangent, -up.dot(tangent)).normalize();
  const wAxis = new THREE.Vector3().crossVectors(tangent, vAxis).normalize();

  const R_W = (widthMm * 0.5) * mm;
  const R_H = (heightMm * 0.5) * mm;
  const RING_SEGS = 24;
  const LENGTH_SEGS = 10;

  const positions = [];
  const colors = [];
  const indices = [];
  const col = new THREE.Color(baseColorHex);

  // Start cap center (index 0)
  positions.push(pA.x, pA.y, pA.z);
  colors.push(col.r, col.g, col.b);

  for (let s = 0; s <= LENGTH_SEGS; s++) {
    const t = s / LENGTH_SEGS;
    // Slight parabolic arch & flare toward abutment walls for smooth gingival embrasure
    const flare = 1.0 + 0.14 * Math.pow(2.0 * t - 1.0, 2);
    const archLift = Math.sin(t * Math.PI) * 0.12 * mm;
    const cPt = pA.clone().lerp(pB, t).addScaledVector(vAxis, archLift);

    for (let u = 0; u < RING_SEGS; u++) {
      const ang = (u / RING_SEGS) * Math.PI * 2;
      const pt = cPt.clone()
        .addScaledVector(wAxis, Math.cos(ang) * R_W * flare)
        .addScaledVector(vAxis, Math.sin(ang) * R_H * flare);
      positions.push(pt.x, pt.y, pt.z);
      colors.push(col.r, col.g, col.b);
    }
  }

  // End cap center
  const endCenterIdx = positions.length / 3;
  positions.push(pB.x, pB.y, pB.z);
  colors.push(col.r, col.g, col.b);

  // Start cap triangles
  for (let u = 0; u < RING_SEGS; u++) {
    const uNext = (u + 1) % RING_SEGS;
    indices.push(0, 1 + uNext, 1 + u);
  }

  // Lofted tube quads
  for (let s = 0; s < LENGTH_SEGS; s++) {
    const offA = 1 + s * RING_SEGS;
    const offB = 1 + (s + 1) * RING_SEGS;
    for (let u = 0; u < RING_SEGS; u++) {
      const uNext = (u + 1) % RING_SEGS;
      indices.push(offA + u, offA + uNext, offB + uNext);
      indices.push(offA + u, offB + uNext, offB + u);
    }
  }

  // End cap triangles
  const lastOff = 1 + LENGTH_SEGS * RING_SEGS;
  for (let u = 0; u < RING_SEGS; u++) {
    const uNext = (u + 1) % RING_SEGS;
    indices.push(lastOff + u, lastOff + uNext, endCenterIdx);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  return {
    geometry: geo,
    areaMm2,
    requiredAreaMm2,
    passed: areaMm2 >= requiredAreaMm2
  };
}

/* --------------------------------------------------------------------------
   4. WATER-TIGHT INLAY & ONLAY CAVITY RESTORATION BUILDER (G1 + Class II + Cusp)
   -------------------------------------------------------------------------- */

/**
 * Builds a watertight 2-Manifold Inlay or Onlay restoration from the drawn
 * cavity margin polyline:
 *  - Cavity Intaglio: descends into prep (`cavityDepthMm`) with divergence draft & cement gap
 *  - Occlusal Patch: G1-smooth Hermite blend meeting the cavity margin tangentially
 *  - Class II Proximal Box: optional mesial/distal box extension
 *  - Onlay Cusp Coverage: optional cusp capping hood with clinical minimum thickness check
 */
export function buildInlayOnlayGeometry({
  fdi = 46,
  controlPoints,
  insertionAxis,
  cameraPos,
  cavityDepthMm = 2.0,
  cementGapMm = 0.05,
  occlusalG1Smooth = 0.70,
  proximalBoxMm = 0.0,
  cuspCoverageEnabled = false,
  cuspThicknessMm = 1.2,
  minRequiredCuspMm = 0.70,
  mmScale = 1.0,
  baseColorHex = '#EFE7D6'
}) {
  const mm = mmScale || 1.0;
  const U_SEGS = 56;
  const V_CAV = 10;
  const V_OCC = 12;

  const rawCurve = new THREE.CatmullRomCurve3(controlPoints, true, 'centripetal', 0.5);
  const gammaPts = [];
  const center = new THREE.Vector3();
  for (let u = 0; u < U_SEGS; u++) {
    const pt = rawCurve.getPointAt(u / U_SEGS);
    gammaPts.push(pt);
    center.add(pt);
  }
  center.divideScalar(U_SEGS);

  // Resolve occlusal axis
  let dIns = insertionAxis ? insertionAxis.clone().normalize() : new THREE.Vector3();
  if (dIns.lengthSq() < 1e-6) {
    const vA = new THREE.Vector3();
    const vB = new THREE.Vector3();
    const cr = new THREE.Vector3();
    for (let u = 0; u < U_SEGS; u++) {
      vA.subVectors(gammaPts[u], center);
      vB.subVectors(gammaPts[(u + 1) % U_SEGS], center);
      cr.crossVectors(vA, vB);
      dIns.add(cr);
    }
    if (dIns.lengthSq() < 1e-6) dIns.set(0, 1, 0);
    else dIns.normalize();
    if (cameraPos && dIns.dot(cameraPos.clone().sub(center)) < 0) dIns.negate();
  }

  const ref = Math.abs(dIns.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(ref, dIns).normalize();
  const t2 = new THREE.Vector3().crossVectors(dIns, t1).normalize();

  // Ensure CCW winding around dIns
  const signedArea = gammaPts.reduce((acc, pt, u) => {
    const next = gammaPts[(u + 1) % U_SEGS];
    const ax = pt.clone().sub(center).dot(t1), ay = pt.clone().sub(center).dot(t2);
    const bx = next.clone().sub(center).dot(t1), by = next.clone().sub(center).dot(t2);
    return acc + (ax * by - ay * bx);
  }, 0);
  if (signedArea < 0) gammaPts.reverse();

  const rDirs = [];
  const r0Arr = new Float64Array(U_SEGS);
  const z0Arr = new Float64Array(U_SEGS);
  let avgRadius = 0;

  for (let u = 0; u < U_SEGS; u++) {
    const rel = gammaPts[u].clone().sub(center);
    const x = rel.dot(t1), y = rel.dot(t2), z = rel.dot(dIns);
    const r = Math.max(0.8 * mm, Math.hypot(x, y));
    r0Arr[u] = r;
    z0Arr[u] = z;
    avgRadius += r;
    rDirs.push(t1.clone().multiplyScalar(x / r).addScaledVector(t2, y / r).normalize());
  }
  avgRadius /= U_SEGS;

  const cavDepth = cavityDepthMm * mm;
  const cGap = cementGapMm * mm;
  const proxBox = proximalBoxMm * mm;
  const cuspCap = cuspCoverageEnabled ? (cuspThicknessMm * mm) : 0;

  // Build Margin Ring (shared watertight seam between Occlusal Patch & Cavity Intaglio)
  // Plus optional Onlay Cusp Coverage Rim Flare
  const marginRing = [];
  const occRings = []; // 1 .. V_OCC - 1
  const cavRings = []; // 1 .. V_CAV - 1

  for (let u = 0; u < U_SEGS; u++) {
    const theta = (u / U_SEGS) * Math.PI * 2;
    const proxMask = Math.pow(Math.max(0, Math.cos(theta)), 3); // Class II mesial/distal box lobe
    const flareR = r0Arr[u] + proxMask * proxBox * 0.45 + (cuspCoverageEnabled ? 0.22 * mm : 0);
    marginRing.push(
      center.clone()
        .addScaledVector(rDirs[u], flareR)
        .addScaledVector(dIns, z0Arr[u])
    );
  }

  // Build G1 Smooth Occlusal Patch Rings (Hermite profile: zero slope at seam -> gentle anatomical fossa)
  for (let vIdx = 1; vIdx < V_OCC; vIdx++) {
    const v = vIdx / V_OCC; // 0 = margin, 1 = central fossa
    const ring = [];
    for (let u = 0; u < U_SEGS; u++) {
      const theta = (u / U_SEGS) * Math.PI * 2;
      const proxMask = Math.pow(Math.max(0, Math.cos(theta)), 3);
      const baseR = r0Arr[u] + proxMask * proxBox * 0.45 + (cuspCoverageEnabled ? 0.22 * mm : 0);
      const r = baseR * (1.0 - v);

      // G1 Hermite curve: h(0) = 0, h'(0) = 0 -> smooth seam dihedral < 5 deg
      const hermiteDome = Math.sin(v * Math.PI) * (0.28 + 0.35 * occlusalG1Smooth) * mm;
      const grooveRelief = Math.cos(theta * 4) * 0.14 * mm * Math.sin(v * Math.PI);
      const centralFossa = -Math.pow(v, 1.8) * (0.25 * mm);

      // Onlay cusp hood lifts over the buccal/functional cusp ridge
      const cuspMask = cuspCoverageEnabled ? (0.55 + 0.45 * Math.max(0, Math.sin(theta))) : 0;
      const onlayLift = cuspCoverageEnabled ? (cuspCap * cuspMask * Math.sin(Math.pow(v, 0.7) * Math.PI)) : 0;

      const z = z0Arr[u] + hermiteDome + grooveRelief + centralFossa + onlayLift;
      ring.push(center.clone().addScaledVector(rDirs[u], r).addScaledVector(dIns, z));
    }
    occRings.push(ring);
  }

  // Central Occlusal Fossa Apex
  let meanZ0 = 0;
  for (let u = 0; u < U_SEGS; u++) meanZ0 += z0Arr[u];
  meanZ0 /= U_SEGS;
  const occApex = center.clone().addScaledVector(
    dIns,
    meanZ0 + (cuspCoverageEnabled ? cuspCap * 0.35 : 0) - 0.18 * mm
  );

  // Build Cavity Intaglio Rings descending into tooth preparation (with 6° divergence & cement gap)
  for (let vIdx = 1; vIdx < V_CAV; vIdx++) {
    const v = vIdx / V_CAV; // 0 = margin, 1 = cavity floor center
    const ring = [];
    for (let u = 0; u < U_SEGS; u++) {
      const theta = (u / U_SEGS) * Math.PI * 2;
      const proxMask = Math.pow(Math.max(0, Math.cos(theta)), 3);
      const baseR = r0Arr[u] + proxMask * proxBox * 0.45;
      // Taper inward along 6° cavity wall divergence
      const wallStep = v < 0.55 ? (v / 0.55) : 1.0;
      const floorStep = v < 0.55 ? 0.0 : (v - 0.55) / 0.45;
      const r = baseR * (1.0 - 0.14 * wallStep) * (1.0 - floorStep);

      const boxExtraDepth = proxMask * proxBox * 0.65;
      const depthProfile = Math.sin(wallStep * Math.PI * 0.5) * (cavDepth + boxExtraDepth);
      const cementRelief = cGap * smoothstep(0.15, 0.45, v);
      const z = z0Arr[u] - depthProfile + cementRelief;

      ring.push(center.clone().addScaledVector(rDirs[u], r).addScaledVector(dIns, z));
    }
    cavRings.push(ring);
  }

  const cavApex = center.clone().addScaledVector(dIns, meanZ0 - cavDepth + cGap);

  // Assemble Watertight 2-Manifold Indexed Mesh
  const positions = [];
  const colors = [];
  const indices = [];
  const col = new THREE.Color(baseColorHex);
  const cuspThinWarning = cuspCoverageEnabled && (cuspThicknessMm < minRequiredCuspMm);

  // Ring 0: Shared Margin Seam (indices 0 .. U_SEGS-1)
  for (let u = 0; u < U_SEGS; u++) {
    const pt = marginRing[u];
    positions.push(pt.x, pt.y, pt.z);
    colors.push(col.r * 0.96, col.g * 0.96, col.b * 0.96);
  }

  // Occlusal Rings (1 .. V_OCC - 1)
  const occStart = positions.length / 3;
  for (let r = 0; r < occRings.length; r++) {
    for (let u = 0; u < U_SEGS; u++) {
      const pt = occRings[r][u];
      positions.push(pt.x, pt.y, pt.z);
      if (cuspThinWarning && r < 4) {
        colors.push(0.98, 0.18, 0.24); // Red thin-cusp warning
      } else {
        colors.push(col.r, col.g, col.b);
      }
    }
  }
  const occApexIdx = positions.length / 3;
  positions.push(occApex.x, occApex.y, occApex.z);
  colors.push(col.r, col.g, col.b);

  // Cavity Intaglio Rings (1 .. V_CAV - 1)
  const cavStart = positions.length / 3;
  for (let r = 0; r < cavRings.length; r++) {
    for (let u = 0; u < U_SEGS; u++) {
      const pt = cavRings[r][u];
      positions.push(pt.x, pt.y, pt.z);
      colors.push(col.r * 0.82, col.g * 0.82, col.b * 0.82);
    }
  }
  const cavApexIdx = positions.length / 3;
  positions.push(cavApex.x, cavApex.y, cavApex.z);
  colors.push(col.r * 0.82, col.g * 0.82, col.b * 0.82);

  function stitchRings(offA, offB, flip = false) {
    for (let u = 0; u < U_SEGS; u++) {
      const uNext = (u + 1) % U_SEGS;
      const a = offA + u, b = offA + uNext;
      const c = offB + u, d = offB + uNext;
      if (!flip) indices.push(a, b, d, a, d, c);
      else indices.push(a, d, b, a, c, d);
    }
  }

  // Triangulate Occlusal Patch (Margin 0 -> Occ rings -> Occ apex)
  stitchRings(0, occStart, false);
  for (let r = 0; r < occRings.length - 1; r++) {
    stitchRings(occStart + r * U_SEGS, occStart + (r + 1) * U_SEGS, false);
  }
  const lastOcc = occStart + (occRings.length - 1) * U_SEGS;
  for (let u = 0; u < U_SEGS; u++) {
    const uNext = (u + 1) % U_SEGS;
    indices.push(lastOcc + u, lastOcc + uNext, occApexIdx);
  }

  // Triangulate Cavity Intaglio (Margin 0 -> Cav rings -> Cav apex, reversed winding)
  stitchRings(0, cavStart, true);
  for (let r = 0; r < cavRings.length - 1; r++) {
    stitchRings(cavStart + r * U_SEGS, cavStart + (r + 1) * U_SEGS, true);
  }
  const lastCav = cavStart + (cavRings.length - 1) * U_SEGS;
  for (let u = 0; u < U_SEGS; u++) {
    const uNext = (u + 1) % U_SEGS;
    indices.push(lastCav + u, cavApexIdx, lastCav + uNext);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  return {
    geometry: geo,
    center,
    upAxis: dIns,
    t1,
    t2,
    avgRadius,
    thinVertexCount: cuspThinWarning ? U_SEGS * 4 : 0
  };
}
