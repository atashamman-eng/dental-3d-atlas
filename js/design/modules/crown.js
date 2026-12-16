/* ==========================================================================
   Crown CAD Engine — Real 3D SDF+MT6+GLB Biharmonic RBF & Kernel Fallback
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE } from '../core/state.js';
import { getMaterialPreset } from '../core/materials.js';
import { bindParamSlider } from '../core/params.js';
import { loadLibraryToothData } from '../core/library.js';
import { camera } from '../core/camera.js';
import { MARGIN_STATE } from './margin.js';
import {
  extractPrepDieAndBlockout,
  fitBiharmonicRbf,
  evaluateBiharmonicRbf
} from '../../scan/kernel.js';
import { buildRealSdfAndGlbCrown } from '../../scan/cad/crown_engine.js';
import { extractCertifiedClosedPrepDie } from '../../scan/cad/margin_engine.js';

export function smoothstep(edge0, edge1, x) {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-5, edge1 - edge0)));
  return t * t * (3 - 2 * t);
}

export function computeShellLockWeight(v) {
  return smoothstep(0.14, 0.28, v);
}

export function resolveOcclusalAxis(gammaPts, center, unit, forcedAxis) {
  if (forcedAxis) return forcedAxis.clone().normalize();
  if (DESIGN_STATE.customInsertionAxis) return DESIGN_STATE.customInsertionAxis.clone().normalize();
  if (unit.insertionAxis) return unit.insertionAxis.clone().normalize();

  const loopPlaneNormal = new THREE.Vector3();
  const U = gammaPts.length;
  const vA = new THREE.Vector3();
  const vB = new THREE.Vector3();
  const crossTemp = new THREE.Vector3();

  for (let u = 0; u < U; u++) {
    vA.subVectors(gammaPts[u], center);
    vB.subVectors(gammaPts[(u + 1) % U], center);
    crossTemp.crossVectors(vA, vB);
    loopPlaneNormal.add(crossTemp);
  }
  if (loopPlaneNormal.lengthSq() < 1e-6) loopPlaneNormal.set(0, 1, 0);
  else loopPlaneNormal.normalize();

  const camDir = camera.position.clone().sub(center).normalize();
  if (loopPlaneNormal.dot(camDir) < 0) loopPlaneNormal.negate();
  return loopPlaneNormal;
}

/**
 * Primary Crown Builder: tries the real 3D SDF+MT6+GLB engine first when enabled
 * and a certified closed Prep Die exists; seamlessly falls back to the coupled
 * Float64 RBF kernel crown builder for implant/cutback/synthetic cases.
 */
export async function buildCrownUnitGeometry(unit, {
  forcedAxis = null,
  frameworkCutbackMm = 0,
  antagData = null,
  isImplantMode = false
} = {}) {
  const fdi = Number(unit.fdi) || 16;
  const rtype = DESIGN_STATE.orderTeeth[fdi] || 'crown';
  const matPreset = getMaterialPreset(DESIGN_STATE.materialId);
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;

  // Load real `.glb` tooth anatomy from active manifest library (DannyDesigner 5 / IDDA)
  const libEntry = await loadLibraryToothData(fdi, rtype);
  const statusEl = document.getElementById('lib-tooth-status');
  if (statusEl) {
    statusEl.textContent = libEntry ? `${libEntry.sourceTag}` : 'Parametric';
  }

  // Attempt Real Section-2 SDF + MT6 + .GLB Biharmonic RBF Solid for single/bridge retainers
  const canUseSdfGlb = DESIGN_STATE.useSdfGlbEngine
    && !isImplantMode
    && frameworkCutbackMm <= 0.001
    && Boolean(libEntry?.preparedShell);

  if (canUseSdfGlb) {
    let prepDie = unit.prepDie || MARGIN_STATE.prepDie;
    const roiSub = (unit.roiCache || MARGIN_STATE.roiCache)?.submesh;
    const polyline = unit.denseMarginPolyline?.length >= 6
      ? unit.denseMarginPolyline
      : unit.controlPoints;

    if (!prepDie && roiSub && polyline.length >= 3) {
      const center = new THREE.Vector3();
      polyline.forEach(pt => center.add(pt));
      center.divideScalar(polyline.length);
      const axis = resolveOcclusalAxis(polyline, center, unit, forcedAxis);
      prepDie = extractCertifiedClosedPrepDie(roiSub, polyline, axis);
      if (prepDie) unit.prepDie = prepDie;
    }

    if (prepDie && prepDie.nT >= 8) {
      const axis = forcedAxis || DESIGN_STATE.customInsertionAxis || unit.insertionAxis || prepDie.axis || new THREE.Vector3(0, 1, 0);
      const toothBlobs = DESIGN_STATE.addedMassBlobs.filter(b => b.fdi === fdi || !b.fdi);
      const sdfResult = buildRealSdfAndGlbCrown({
        fdi,
        prepDie,
        marginPts: polyline,
        insertionAxis: axis,
        preparedLibShell: libEntry.preparedShell,
        params: DESIGN_STATE.params,
        sculptBlobs: toothBlobs,
        antagData,
        flags: {
          useRbfMorph: DESIGN_STATE.useRbfMorph,
          enforceMinThickness: DESIGN_STATE.enforceMinThickness,
          highlightThinZonesRed: DESIGN_STATE.highlightThinZonesRed,
          heatmapEnabled: DESIGN_STATE.heatmapEnabled,
          autoCutIntersections: DESIGN_STATE.autoCutIntersections
        },
        materialColorHex: matPreset.color,
        mmScale: mm
      });

      if (sdfResult && sdfResult.geometry) {
        if (statusEl) statusEl.textContent = `${libEntry.sourceTag} • SDF+GLB`;
        return sdfResult;
      }
    }
  }

  // Fallback / Implant / Cutback: Full Float64 Coupled Crown & Implant Builder
  return buildKernelCoupledCrownOrImplant(unit, {
    forcedAxis,
    frameworkCutbackMm,
    antagData,
    isImplantMode,
    polarProfile: libEntry?.polarProfile || null
  });
}

/**
 * Watertight 2-Manifold Float64 Coupled Crown & Implant Builder
 * (Two-Zone Cement Space, Darboux Collar, Biharmonic RBF, Shell-Locked Sculpt & Screw Channel).
 */
export function buildKernelCoupledCrownOrImplant(unit, {
  forcedAxis = null,
  frameworkCutbackMm = 0,
  antagData = null,
  isImplantMode = false,
  polarProfile = null
} = {}) {
  const fdi = Number(unit.fdi) || 16;
  const controlPoints = unit.controlPoints;
  const roiCache = unit.roiCache || MARGIN_STATE.roiCache;

  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
  const p = DESIGN_STATE.params;
  const hasScrewHole = isImplantMode && p.screwChannelEnabled;
  const cutback = Math.max(0, frameworkCutbackMm * mm);

  const marginalZoneGap = p.cementGap > 0 ? Math.min(0.02 * mm, p.cementGap * 0.4 * mm) : 0;
  const axialCementGap = p.cementGap * mm;
  const extraOcclusalGap = p.extraCementGap * mm;
  const marginRampWidth = p.marginRamp * mm;
  const marginSealD0 = p.borderWidth * mm;
  const draftTan = Math.tan((p.draftAngleDeg * Math.PI) / 180);
  const drillRadius = p.drillRadiusMm * mm;

  const tMinWall = p.minThickness * mm;
  const tMinOcclusal = p.occlusalMinThickness * mm;
  const wHorizontal = p.marginThickness * mm;
  const lAngled = p.collarAngledLen * mm;
  const thetaEmergence = (p.collarAngleDeg * Math.PI) / 180;
  const hVertical = p.collarVerticalLen * mm;
  const hBelow = p.collarBelowMargin * mm;

  const equatorRatio = Math.max(0.30, Math.min(0.85, p.equatorRatio));
  const rawUserHeight = (DESIGN_STATE.implantSubType === 'custom_abutment' && isImplantMode)
    ? p.occlusalHeight * 0.72 * mm
    : p.occlusalHeight * mm;
  const userOcclusalHeight = Math.max(1.5 * mm, rawUserHeight - cutback * 0.75);
  const contourBulge = Math.max(0.0, p.contourBulge * mm - cutback * 0.55);
  const booleanCutOffset = p.booleanCutOffset * mm;
  const buccalOffset = p.buccalCuspOffset * mm;
  const lingualOffset = p.lingualCuspOffset * mm;
  const fossaOffset = p.fossaDepthOffset * mm;
  const rotRad = (p.crownRotationDeg * Math.PI) / 180;

  const rScrewChannel = hasScrewHole ? (p.screwHeadRadiusMm + p.screwMillingTolMm) * mm : 0;
  const emergenceConcavity = p.emergenceConcavityMm * mm;
  const tiBaseDepth = isImplantMode ? (p.tiBaseDepthMm * mm) : 0;

  const U_SEGS = 56;
  const V_IN = 12;
  const V_BORDER = 4;
  const V_OUT = 16;

  const rawCurve = new THREE.CatmullRomCurve3(controlPoints, true, 'centripetal', 0.5);
  const rawSamples = [];
  const center = new THREE.Vector3();

  for (let u = 0; u < U_SEGS; u++) {
    const pt = rawCurve.getPointAt(u / U_SEGS);
    rawSamples.push(pt);
    center.add(pt);
  }
  center.divideScalar(U_SEGS);

  const dIns = resolveOcclusalAxis(rawSamples, center, unit, forcedAxis);
  const refVec = Math.abs(dIns.y) < 0.85 ? new THREE.Vector3(0, 1, 0) : new THREE.Vector3(1, 0, 0);
  const t1 = new THREE.Vector3().crossVectors(refVec, dIns).normalize();
  const t2 = new THREE.Vector3().crossVectors(dIns, t1).normalize();

  const gammaPts = rawSamples;
  const signedAreaCheck = rawSamples.reduce((acc, pt, u) => {
    const next = rawSamples[(u + 1) % U_SEGS];
    const ax = pt.clone().sub(center).dot(t1);
    const ay = pt.clone().sub(center).dot(t2);
    const bx = next.clone().sub(center).dot(t1);
    const by = next.clone().sub(center).dot(t2);
    return acc + (ax * by - ay * bx);
  }, 0);
  if (signedAreaCheck < 0) gammaPts.reverse();

  const radialOutDirs = [];
  const marginR0 = new Float64Array(U_SEGS);
  const marginZ0 = new Float64Array(U_SEGS);
  let avgRadius = 0;

  for (let u = 0; u < U_SEGS; u++) {
    const rel = gammaPts[u].clone().sub(center);
    const x = rel.dot(t1);
    const y = rel.dot(t2);
    const z = rel.dot(dIns);
    const r = Math.max(Math.hypot(x, y), 1.2 * mm);
    marginR0[u] = r;
    marginZ0[u] = z;
    avgRadius += r;
    radialOutDirs.push(t1.clone().multiplyScalar(x / r).addScaledVector(t2, y / r).normalize());
  }
  avgRadius /= U_SEGS;

  const activeChannelR = hasScrewHole ? Math.min(rScrewChannel, avgRadius * 0.52) : 0;

  let prepDie = unit.prepDie || MARGIN_STATE.prepDie;
  if (!prepDie && roiCache?.submesh && !isImplantMode) {
    const extracted = extractPrepDieAndBlockout(roiCache.submesh, controlPoints, dIns, p.draftAngleDeg);
    if (extracted) prepDie = extracted.prepDie;
  }

  const die2DX = [];
  const die2DY = [];
  const dieZ = [];
  let maxEnclosedDieZ = 1.35 * mm;

  const srcPositions = prepDie?.positions || roiCache?.pos;
  const srcCount = prepDie ? prepDie.nV : (roiCache ? roiCache.count : 0);

  if (srcPositions && srcCount > 12) {
    const maxRBound = avgRadius * 1.32;
    const stride = Math.max(1, Math.floor(srcCount / 3600));
    for (let i = 0; i < srcCount; i += stride) {
      const i3 = i * 3;
      const rx = srcPositions[i3] - center.x;
      const ry = srcPositions[i3 + 1] - center.y;
      const rz = srcPositions[i3 + 2] - center.z;
      const x = rx * t1.x + ry * t1.y + rz * t1.z;
      const y = rx * t2.x + ry * t2.y + rz * t2.z;
      const r = Math.hypot(x, y);
      if (r > maxRBound) continue;
      const z = rx * dIns.x + ry * dIns.y + rz * dIns.z;
      if (z < -2.2 * mm || z > 7.5 * mm) continue;

      die2DX.push(x);
      die2DY.push(y);
      dieZ.push(z);
      if (r <= avgRadius * 0.94 && z > maxEnclosedDieZ) maxEnclosedDieZ = z;
    }
  }

  const effectiveOcclusalHeight = Math.max(
    userOcclusalHeight,
    maxEnclosedDieZ + tMinOcclusal + 0.35 * mm
  );
  const dieCapZ = Math.min(maxEnclosedDieZ, effectiveOcclusalHeight - tMinOcclusal - 0.10 * mm);

  const zBlockGrid = new Float64Array(U_SEGS * (V_IN + 1));
  const sampleRadiusSq = (0.72 * mm) ** 2;

  for (let u = 0; u < U_SEGS; u++) {
    const r0 = marginR0[u];
    const z0 = marginZ0[u];
    const rDirX = radialOutDirs[u].dot(t1);
    const rDirY = radialOutDirs[u].dot(t2);
    zBlockGrid[u * (V_IN + 1) + 0] = z0;

    for (let v = 1; v <= V_IN; v++) {
      const vFrac = v / V_IN;
      const rTarget = hasScrewHole ? r0 - vFrac * (r0 - activeChannelR) : r0 * (1.0 - vFrac);
      const qx = rDirX * rTarget;
      const qy = rDirY * rTarget;

      if (isImplantMode) {
        zBlockGrid[u * (V_IN + 1) + v] = z0 - Math.sin(vFrac * Math.PI * 0.5) * tiBaseDepth;
      } else {
        const domeBaselineZ = z0 + Math.sin(vFrac * Math.PI * 0.5) * Math.max(0.8 * mm, dieCapZ - z0);
        let localMaxScanZ = -Infinity;
        for (let k = 0; k < dieZ.length; k++) {
          const dx = die2DX[k] - qx;
          const dy = die2DY[k] - qy;
          if (dx * dx + dy * dy <= sampleRadiusSq && dieZ[k] > localMaxScanZ) {
            localMaxScanZ = dieZ[k];
          }
        }
        zBlockGrid[u * (V_IN + 1) + v] = localMaxScanZ > -Infinity
          ? Math.max(z0, Math.min(dieCapZ, localMaxScanZ * 0.80 + domeBaselineZ * 0.20))
          : domeBaselineZ;
      }
    }

    if (!isImplantMode) {
      for (let v = 1; v < V_IN; v++) {
        const distFromMargin = r0 * (v / V_IN);
        if (distFromMargin <= marginSealD0 * 0.65) continue;
        const curr = u * (V_IN + 1) + v;
        const inner = u * (V_IN + 1) + (v + 1);
        const dr = r0 / V_IN;
        const draftFloorZ = zBlockGrid[curr] + dr * draftTan * 0.55;
        if (zBlockGrid[inner] < draftFloorZ) {
          zBlockGrid[inner] = Math.min(dieCapZ, draftFloorZ);
        }
      }
    }
  }

  const zMillGrid = new Float64Array(U_SEGS * (V_IN + 1));
  const rMillGrid = new Float64Array(U_SEGS * (V_IN + 1));

  for (let u = 0; u < U_SEGS; u++) {
    const r0 = marginR0[u];
    zMillGrid[u * (V_IN + 1) + 0] = marginZ0[u];
    rMillGrid[u * (V_IN + 1) + 0] = r0;

    let hEuclid = 0;
    for (let v = 1; v <= V_IN; v++) {
      const prev = u * (V_IN + 1) + (v - 1);
      const curr = u * (V_IN + 1) + v;
      const vFrac = v / V_IN;
      const dr = (r0 - activeChannelR) / V_IN;
      const dz = zBlockGrid[curr] - zBlockGrid[prev];
      hEuclid += Math.hypot(dr, dz);

      const zone1W = smoothstep(0.05 * mm, 0.30 * mm, hEuclid);
      const zone2W = smoothstep(marginSealD0, marginSealD0 + Math.max(0.05 * mm, marginRampWidth), hEuclid);
      const baseGap = marginalZoneGap * zone1W * (1.0 - zone2W) + axialCementGap * zone2W;
      const extraOccGap = isImplantMode ? 0 : (extraOcclusalGap * smoothstep(0.62, 0.90, vFrac) * zone2W);

      let burComp = 0;
      if (p.burCompEnabled && v < V_IN && hEuclid > marginSealD0) {
        const next = u * (V_IN + 1) + (v + 1);
        const curv2 = zBlockGrid[prev] - 2 * zBlockGrid[curr] + zBlockGrid[next];
        if (curv2 < 0) burComp = Math.min(drillRadius * 0.28, Math.abs(curv2) * 0.42);
      }

      rMillGrid[curr] = hasScrewHole ? (r0 - vFrac * (r0 - activeChannelR)) : (v === V_IN ? 0 : r0 * (1.0 - vFrac));
      zMillGrid[curr] = zBlockGrid[curr] + baseGap + extraOccGap + burComp;
    }
  }

  let apexZIn = 0;
  for (let u = 0; u < U_SEGS; u++) apexZIn += zMillGrid[u * (V_IN + 1) + V_IN];
  apexZIn /= U_SEGS;
  for (let u = 0; u < U_SEGS; u++) {
    zMillGrid[u * (V_IN + 1) + V_IN] = apexZIn;
    rMillGrid[u * (V_IN + 1) + V_IN] = activeChannelR;
  }

  const intaglioVerts3D = [];
  for (let v = 0; v <= V_IN; v++) {
    for (let u = 0; u < U_SEGS; u++) {
      if (v === 0) {
        intaglioVerts3D.push(gammaPts[u].clone().addScaledVector(dIns, -hBelow));
      } else {
        const cell = u * (V_IN + 1) + v;
        intaglioVerts3D.push(
          center.clone()
            .addScaledVector(radialOutDirs[u], rMillGrid[cell])
            .addScaledVector(dIns, zMillGrid[cell])
        );
      }
    }
  }

  const collarRings3D = [];
  const pTopRing = [];
  for (let cRing = 0; cRing < V_BORDER; cRing++) {
    const ringPts = [];
    const cFrac = cRing / (V_BORDER - 1);
    for (let u = 0; u < U_SEGS; u++) {
      const bOut = radialOutDirs[u];
      const p0 = gammaPts[u].clone().addScaledVector(dIns, -hBelow);

      if (isImplantMode) {
        const sHeight = (lAngled + hVertical + 0.35 * mm) * cFrac;
        const concaveDip = -Math.sin(cFrac * Math.PI) * (emergenceConcavity * 0.55);
        const flareOut = (wHorizontal + lAngled * 0.65) * (cFrac * cFrac) + concaveDip;
        const ptS = p0.clone().addScaledVector(bOut, flareOut).addScaledVector(dIns, sHeight);
        ringPts.push(ptS);
        if (cRing === V_BORDER - 1) pTopRing.push(ptS);
      } else {
        const p1 = p0.clone().addScaledVector(bOut, wHorizontal);
        const p2 = p1.clone()
          .addScaledVector(bOut, lAngled * Math.cos(thetaEmergence))
          .addScaledVector(dIns, lAngled * Math.sin(thetaEmergence));
        const pTop = p2.clone().addScaledVector(dIns, hVertical);

        if (cRing === 0) ringPts.push(p0);
        else if (cRing === 1) ringPts.push(p1);
        else if (cRing === 2) ringPts.push(p2);
        else {
          ringPts.push(pTop);
          pTopRing.push(pTop);
        }
      }
    }
    collarRings3D.push(ringPts);
  }

  const toothDigit = fdi % 10;
  const numCusps = toothDigit >= 6 ? 4 : (toothDigit >= 4 ? 2 : 1);
  const toothBlobs = DESIGN_STATE.addedMassBlobs.filter(b => b.fdi === fdi || !b.fdi);
  const affineLibraryEquatorR = Math.max(avgRadius + wHorizontal, avgRadius + wHorizontal + contourBulge * 0.85 - cutback * 0.40);

  const outerRings3D = [];
  const outerRingMeta = [];

  for (let vIdx = 0; vIdx <= V_OUT; vIdx++) {
    const v = vIdx / V_OUT;
    const ringPts = [];
    const ringMeta = [];
    const occZoneW = smoothstep(0.58, 0.82, v);
    const requiredMinThick = tMinWall * (1.0 - occZoneW) + tMinOcclusal * occZoneW;

    for (let u = 0; u < U_SEGS; u++) {
      const rDir = radialOutDirs[u];
      const pTop = pTopRing[u];
      const pTopRel = pTop.clone().sub(center);
      const rCerv = Math.max(1.0 * mm, pTopRel.dot(rDir));
      const zCerv = pTopRel.dot(dIns);

      const corrInV = Math.min(V_IN, Math.max(1, Math.round(v * V_IN)));
      const inCell = u * (V_IN + 1) + corrInV;
      const inR = rMillGrid[inCell];
      const inZ = zMillGrid[inCell];

      const crownApexZ = Math.max(
        zCerv + userOcclusalHeight,
        isImplantMode ? marginZ0[u] + userOcclusalHeight : apexZIn + tMinOcclusal + 0.45 * mm
      );
      const remainingCrownH = Math.max(1.2 * mm, crownApexZ - zCerv);

      ringMeta.push({ rDir, inR, inZ, requiredMinThick, remainingCrownH, rCerv, zCerv });

      if (vIdx === 0) {
        ringPts.push(pTop.clone());
        continue;
      }

      const theta = (u / U_SEGS) * Math.PI * 2 + rotRad;
      let libBulgeMult = 1.0;
      if (polarProfile) {
        const vBin = Math.min(polarProfile.V_BINS - 1, Math.floor(Math.min(0.99, v) * polarProfile.V_BINS));
        libBulgeMult = 0.72 + (polarProfile.radialMultiplierGrid[vBin * U_SEGS + u] || 1.0) * 0.35;
      }

      let targetR = rCerv;
      let targetZ = zCerv;

      if (v <= 0.68) {
        const wallT = v / 0.68;
        const idealLibraryR = affineLibraryEquatorR * libBulgeMult * (1.0 - 0.12 * wallT * wallT) +
          Math.sin(wallT * Math.PI) * contourBulge;
        const lapWeight = v < equatorRatio ? Math.pow(1.0 - (v / equatorRatio), 1.6) : 0.0;
        const boundaryDeltaR = rCerv - (affineLibraryEquatorR * 0.88);
        targetR = idealLibraryR + boundaryDeltaR * lapWeight;
        targetZ = zCerv + Math.pow(wallT, 0.82) * remainingCrownH;
      } else {
        const occT = (v - 0.68) / 0.32;
        const ridgeR = affineLibraryEquatorR * 0.86 * libBulgeMult;
        const endR = hasScrewHole ? activeChannelR : 0.0;
        targetR = ridgeR * (1.0 - Math.pow(occT, 0.94)) + endR * Math.pow(occT, 0.94);

        const cuspWave = Math.cos(theta * numCusps) * 0.5 + 0.5;
        const secondaryGroove = Math.sin(theta * (numCusps * 2)) * 0.10;
        let cuspRelief = Math.sin((1.0 - occT) * Math.PI) * (0.62 * mm * cuspWave + secondaryGroove * mm);
        if (polarProfile) {
          cuspRelief += Math.sin((1.0 - occT) * Math.PI) * (polarProfile.occlusalReliefGrid[u] * 0.65 * mm);
        }
        if (cutback > 0) cuspRelief *= 0.45;
        const fossaDrop = -Math.sin(occT * Math.PI * 0.5) * 0.42 * mm;
        targetZ = zCerv + remainingCrownH + cuspRelief + fossaDrop;
      }

      if (vIdx === V_OUT) {
        targetR = activeChannelR;
        targetZ = zCerv + remainingCrownH - 0.38 * mm;
      }

      ringPts.push(center.clone().addScaledVector(rDir, targetR).addScaledVector(dIns, targetZ));
    }

    outerRings3D.push(ringPts);
    outerRingMeta.push(ringMeta);
  }

  // Biharmonic RBF Morphing with Locked Cervical Margin
  const hasMorphTargets = Math.abs(buccalOffset) > 1e-4 || Math.abs(lingualOffset) > 1e-4 || Math.abs(fossaOffset) > 1e-4;
  if (DESIGN_STATE.useRbfMorph && hasMorphTargets) {
    const rbfCenters = [];
    const rbfDisps = [];
    for (let k = 0; k < 8; k++) {
      const u = Math.floor((k / 8) * U_SEGS);
      rbfCenters.push(outerRings3D[0][u].clone());
      rbfDisps.push(new THREE.Vector3(0, 0, 0));
    }
    const cuspV = Math.round(V_OUT * 0.75);
    for (let k = 0; k < 8; k++) {
      const u = Math.floor((k / 8) * U_SEGS);
      const theta = (u / U_SEGS) * Math.PI * 2 + rotRad;
      const dz = Math.max(0, Math.sin(theta)) * buccalOffset + Math.max(0, -Math.sin(theta)) * lingualOffset;
      rbfCenters.push(outerRings3D[cuspV][u].clone());
      rbfDisps.push(dIns.clone().multiplyScalar(dz));
    }
    rbfCenters.push(outerRings3D[V_OUT][0].clone());
    rbfDisps.push(dIns.clone().multiplyScalar(fossaOffset));

    const rbfModel = fitBiharmonicRbf(rbfCenters, rbfDisps, 1e-4 * mm);
    if (rbfModel) {
      const maxRbfShift = 2.2 * mm;
      for (let vIdx = 1; vIdx <= V_OUT; vIdx++) {
        const lockW = computeShellLockWeight(vIdx / V_OUT);
        if (lockW <= 0) continue;
        for (let u = 0; u < U_SEGS; u++) {
          const disp = evaluateBiharmonicRbf(rbfModel, outerRings3D[vIdx][u]);
          const mag = disp.length();
          if (mag > maxRbfShift) disp.multiplyScalar(maxRbfShift / mag);
          outerRings3D[vIdx][u].addScaledVector(disp, lockW);
        }
      }
    }
  }

  // Shell-Locked 3-Mode Sculpting
  if (toothBlobs.length > 0) {
    for (let vIdx = 1; vIdx <= V_OUT; vIdx++) {
      const v = vIdx / V_OUT;
      const lockW = computeShellLockWeight(v);
      if (lockW <= 0) continue;

      for (let u = 0; u < U_SEGS; u++) {
        const meta = outerRingMeta[vIdx][u];
        let deltaR = 0, deltaZ = 0;
        for (let b = 0; b < toothBlobs.length; b++) {
          const blob = toothBlobs[b];
          if (blob.mode === 'smooth') continue;
          const dAng = Math.acos(Math.max(-1, Math.min(1, meta.rDir.dot(blob.localDir))));
          const arcDist = dAng * meta.rCerv;
          const vertDist = (v - blob.heightRatio) * meta.remainingCrownH;
          const distSq = arcDist * arcDist + vertDist * vertDist;
          const sigmaSq = Math.max(0.15 * mm, blob.radiusMm * mm * 0.55) ** 2;
          if (distSq < sigmaSq * 4.5) {
            const w = Math.exp(-distSq / (2 * sigmaSq)) * lockW;
            const dMm = blob.deltaMm * mm * w;
            deltaR += dMm * 0.75;
            deltaZ += dMm * 0.60;
          }
        }
        if (Math.abs(deltaR) > 1e-6 || Math.abs(deltaZ) > 1e-6) {
          outerRings3D[vIdx][u].addScaledVector(meta.rDir, deltaR).addScaledVector(dIns, deltaZ);
        }
      }
    }

    const smoothBlobs = toothBlobs.filter(b => b.mode === 'smooth');
    if (smoothBlobs.length > 0) {
      const snapshot = outerRings3D.map(ring => ring.map(pt => pt.clone()));
      for (let vIdx = 2; vIdx < V_OUT; vIdx++) {
        const v = vIdx / V_OUT;
        const lockW = computeShellLockWeight(v);
        if (lockW <= 0) continue;
        for (let u = 0; u < U_SEGS; u++) {
          const meta = outerRingMeta[vIdx][u];
          let smoothAlpha = 0;
          for (let b = 0; b < smoothBlobs.length; b++) {
            const blob = smoothBlobs[b];
            const dAng = Math.acos(Math.max(-1, Math.min(1, meta.rDir.dot(blob.localDir))));
            const arcDist = dAng * meta.rCerv;
            const vertDist = (v - blob.heightRatio) * meta.remainingCrownH;
            const distSq = arcDist * arcDist + vertDist * vertDist;
            const sigmaSq = Math.max(0.20 * mm, blob.radiusMm * mm * 0.60) ** 2;
            if (distSq < sigmaSq * 4.5) {
              smoothAlpha = Math.max(smoothAlpha, Math.exp(-distSq / (2 * sigmaSq)) * 0.55 * lockW);
            }
          }
          if (smoothAlpha > 0.01) {
            const uPrev = (u - 1 + U_SEGS) % U_SEGS;
            const uNext = (u + 1) % U_SEGS;
            const avg = new THREE.Vector3()
              .add(snapshot[vIdx][uPrev])
              .add(snapshot[vIdx][uNext])
              .add(snapshot[vIdx - 1][u])
              .add(snapshot[vIdx + 1][u])
              .multiplyScalar(0.25);
            outerRings3D[vIdx][u].lerp(avg, smoothAlpha);
          }
        }
      }
    }
  }

  if (DESIGN_STATE.autoHealOuter) {
    const snap = outerRings3D.map(ring => ring.map(pt => pt.clone()));
    for (let vIdx = 2; vIdx < V_OUT; vIdx++) {
      const healAlpha = 0.18 * computeShellLockWeight(vIdx / V_OUT);
      for (let u = 0; u < U_SEGS; u++) {
        const uPrev = (u - 1 + U_SEGS) % U_SEGS;
        const uNext = (u + 1) % U_SEGS;
        const avg = new THREE.Vector3()
          .add(snap[vIdx][uPrev])
          .add(snap[vIdx][uNext])
          .add(snap[vIdx - 1][u])
          .add(snap[vIdx + 1][u])
          .multiplyScalar(0.25);
        outerRings3D[vIdx][u].lerp(avg, healAlpha);
      }
    }
  }

  const outerRingClearance = [];
  const outerRingThinWarning = [];
  let thinVertexCount = 0;

  for (let vIdx = 0; vIdx <= V_OUT; vIdx++) {
    const v = vIdx / V_OUT;
    const ringClearances = [];
    const ringThinFlags = [];

    for (let u = 0; u < U_SEGS; u++) {
      const meta = outerRingMeta[vIdx][u];
      const pt = outerRings3D[vIdx][u];

      if (vIdx === 0) {
        ringClearances.push(2.0);
        ringThinFlags.push(false);
        continue;
      }

      const rel = pt.clone().sub(center);
      let curR = rel.dot(meta.rDir);
      let curZ = rel.dot(dIns);

      let clearanceMm = 1.5;
      if (antagData && v > 0.30) {
        if (antagData.points.length > 0) {
          let minD2 = Infinity;
          const pts = antagData.points;
          for (let k = 0; k < pts.length; k++) {
            const d2 = pt.distanceToSquared(pts[k]);
            if (d2 < minD2) minD2 = d2;
          }
          const distMm = Math.sqrt(minD2) / mm;
          clearanceMm = curZ > antagData.virtualOcclusalCeilingH
            ? -(curZ - antagData.virtualOcclusalCeilingH) / mm
            : distMm - 0.25;
        } else {
          clearanceMm = (antagData.virtualOcclusalCeilingH - curZ) / mm;
        }

        if (DESIGN_STATE.autoCutIntersections && (clearanceMm * mm) < booleanCutOffset) {
          const trim = booleanCutOffset - (clearanceMm * mm);
          curZ -= trim;
          pt.addScaledVector(dIns, -trim);
          clearanceMm = booleanCutOffset / mm;
        }
      }

      const radThick = curR - meta.inR;
      const vertThick = curZ - meta.inZ;
      const effThick = v < 0.65
        ? Math.hypot(Math.max(0, radThick), Math.max(0, vertThick * 0.5))
        : vertThick;

      let isThin = !isImplantMode && (effThick < meta.requiredMinThick * 0.96);

      if (!isImplantMode && DESIGN_STATE.enforceMinThickness) {
        let adjusted = false;
        if (v < 0.70) {
          const minR = meta.inR + meta.requiredMinThick * (1.0 - v * 0.40);
          if (curR < minR) {
            pt.addScaledVector(meta.rDir, minR - curR);
            curR = minR;
            adjusted = true;
          }
        }
        const minZ = meta.inZ + meta.requiredMinThick;
        if (curZ < minZ) {
          pt.addScaledVector(dIns, minZ - curZ);
          curZ = minZ;
          adjusted = true;
        }
        if (adjusted) isThin = false;
      } else if (!isImplantMode) {
        if (v < 0.70 && curR < meta.inR + 0.12 * mm) pt.addScaledVector(meta.rDir, (meta.inR + 0.12 * mm) - curR);
        if (curZ < meta.inZ + 0.12 * mm) pt.addScaledVector(dIns, (meta.inZ + 0.12 * mm) - curZ);
      }

      if (hasScrewHole && vIdx === V_OUT) {
        const finalZ = Math.max(curZ, meta.zCerv + meta.remainingCrownH - 0.55 * mm);
        pt.copy(center).addScaledVector(meta.rDir, activeChannelR).addScaledVector(dIns, finalZ);
      }

      if (isThin) thinVertexCount++;
      ringClearances.push(clearanceMm);
      ringThinFlags.push(isThin);
    }

    outerRingClearance.push(ringClearances);
    outerRingThinWarning.push(ringThinFlags);
  }

  const outerApexPt = new THREE.Vector3();
  const intaglioApexPt = center.clone().addScaledVector(dIns, apexZIn);
  if (!hasScrewHole) {
    for (let u = 0; u < U_SEGS; u++) outerApexPt.add(outerRings3D[V_OUT][u]);
    outerApexPt.divideScalar(U_SEGS);
  }

  // Watertight 2-Manifold Zippering
  const positions = [];
  const colors = [];
  const indices = [];
  const matPreset = getMaterialPreset(DESIGN_STATE.materialId);
  const baseMatCol = new THREE.Color(matPreset.color);

  function pushColoredOuterVert(pt, vIdx, isThin, clr) {
    positions.push(pt.x, pt.y, pt.z);
    if (DESIGN_STATE.highlightThinZonesRed && !DESIGN_STATE.enforceMinThickness && isThin) {
      colors.push(0.98, 0.12, 0.20);
    } else if (DESIGN_STATE.heatmapEnabled && vIdx > V_OUT * 0.32) {
      if (clr < 0.0) colors.push(0.96, 0.15, 0.18);
      else if (clr < 0.15) colors.push(0.98, 0.72, 0.10);
      else if (clr < 0.42) colors.push(0.12, 0.90, 0.46);
      else if (clr < 0.85) colors.push(0.18, 0.62, 0.98);
      else colors.push(baseMatCol.r, baseMatCol.g, baseMatCol.b);
    } else {
      colors.push(baseMatCol.r, baseMatCol.g, baseMatCol.b);
    }
  }

  function zipperRingPair(ringAOffset, ringBOffset, reverseWinding = false) {
    for (let u = 0; u < U_SEGS; u++) {
      const uNext = (u + 1) % U_SEGS;
      const a = ringAOffset + u;
      const b = ringAOffset + uNext;
      const c = ringBOffset + u;
      const d = ringBOffset + uNext;
      if (!reverseWinding) indices.push(a, b, d, a, d, c);
      else indices.push(a, d, b, a, c, d);
    }
  }

  const outerRingCount = hasScrewHole ? (V_OUT + 1) : V_OUT;
  for (let v = 0; v < outerRingCount; v++) {
    for (let u = 0; u < U_SEGS; u++) {
      pushColoredOuterVert(outerRings3D[v][u], v, outerRingThinWarning[v][u], outerRingClearance[v][u]);
    }
  }

  let outerApexIdx = -1;
  if (!hasScrewHole) {
    outerApexIdx = positions.length / 3;
    pushColoredOuterVert(outerApexPt, V_OUT, outerRingThinWarning[V_OUT][0], outerRingClearance[V_OUT][0]);
  }

  const collarStartOffset = positions.length / 3;
  for (let c = 0; c < V_BORDER - 1; c++) {
    for (let u = 0; u < U_SEGS; u++) {
      const pt = collarRings3D[c][u];
      positions.push(pt.x, pt.y, pt.z);
      colors.push(baseMatCol.r * 0.95, baseMatCol.g * 0.95, baseMatCol.b * 0.95);
    }
  }

  const intaglioStartOffset = positions.length / 3;
  const intaglioMaxRing = hasScrewHole ? V_IN : (V_IN - 1);
  for (let v = 1; v <= intaglioMaxRing; v++) {
    for (let u = 0; u < U_SEGS; u++) {
      const pt = intaglioVerts3D[v * U_SEGS + u];
      positions.push(pt.x, pt.y, pt.z);
      colors.push(baseMatCol.r * 0.84, baseMatCol.g * 0.84, baseMatCol.b * 0.84);
    }
  }

  let intaglioApexIdx = -1;
  if (!hasScrewHole) {
    intaglioApexIdx = positions.length / 3;
    positions.push(intaglioApexPt.x, intaglioApexPt.y, intaglioApexPt.z);
    colors.push(baseMatCol.r * 0.84, baseMatCol.g * 0.84, baseMatCol.b * 0.84);
  }

  for (let v = 0; v < outerRingCount - 1; v++) zipperRingPair(v * U_SEGS, (v + 1) * U_SEGS, false);
  if (!hasScrewHole) {
    const lastOuterRing = (V_OUT - 1) * U_SEGS;
    for (let u = 0; u < U_SEGS; u++) indices.push(lastOuterRing + u, lastOuterRing + ((u + 1) % U_SEGS), outerApexIdx);
  }

  zipperRingPair(collarStartOffset + 0 * U_SEGS, collarStartOffset + 1 * U_SEGS, false);
  zipperRingPair(collarStartOffset + 1 * U_SEGS, collarStartOffset + 2 * U_SEGS, false);
  zipperRingPair(collarStartOffset + 2 * U_SEGS, 0, false);

  zipperRingPair(collarStartOffset + 0 * U_SEGS, intaglioStartOffset + 0 * U_SEGS, true);
  for (let v = 0; v < intaglioMaxRing - 1; v++) {
    zipperRingPair(intaglioStartOffset + v * U_SEGS, intaglioStartOffset + (v + 1) * U_SEGS, true);
  }
  if (!hasScrewHole) {
    const lastInRing = intaglioStartOffset + (V_IN - 2) * U_SEGS;
    for (let u = 0; u < U_SEGS; u++) indices.push(lastInRing + u, intaglioApexIdx, lastInRing + ((u + 1) % U_SEGS));
  }

  if (hasScrewHole) {
    const CHIMNEY_INNER_RINGS = 3;
    const chimneyStartOffset = positions.length / 3;
    for (let c = 1; c <= CHIMNEY_INNER_RINGS; c++) {
      const t = c / (CHIMNEY_INNER_RINGS + 1);
      for (let u = 0; u < U_SEGS; u++) {
        const wallPt = outerRings3D[V_OUT][u].clone().lerp(intaglioVerts3D[V_IN * U_SEGS + u], t);
        positions.push(wallPt.x, wallPt.y, wallPt.z);
        const shade = 0.60 - 0.18 * Math.sin(t * Math.PI);
        colors.push(baseMatCol.r * shade, baseMatCol.g * shade, baseMatCol.b * shade);
      }
    }
    zipperRingPair(V_OUT * U_SEGS, chimneyStartOffset, false);
    for (let c = 0; c < CHIMNEY_INNER_RINGS - 1; c++) {
      zipperRingPair(chimneyStartOffset + c * U_SEGS, chimneyStartOffset + (c + 1) * U_SEGS, false);
    }
    zipperRingPair(chimneyStartOffset + (CHIMNEY_INNER_RINGS - 1) * U_SEGS, intaglioStartOffset + (V_IN - 1) * U_SEGS, false);
  }

  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position', new THREE.Float32BufferAttribute(positions, 3));
  geo.setAttribute('color', new THREE.Float32BufferAttribute(colors, 3));
  geo.setIndex(indices);
  geo.computeVertexNormals();

  return { geometry: geo, center, upAxis: dIns, t1, t2, avgRadius, thinVertexCount, engineTag: 'RBF-Kernel' };
}

export function bindCrownTabControls({ onRebuild, onModeSwitch, onOpenParams }) {
  document.getElementById('btn-mode-single')?.addEventListener('click', () => onModeSwitch('single'));
  document.getElementById('btn-mode-bridge')?.addEventListener('click', () => onModeSwitch('multi'));
  document.getElementById('btn-mode-inlay')?.addEventListener('click', () => onModeSwitch('inlay'));
  document.getElementById('btn-mode-implant')?.addEventListener('click', () => onModeSwitch('implant'));

  document.getElementById('select-library')?.addEventListener('change', (e) => {
    DESIGN_STATE.selectedLibId = e.target.value;
    onRebuild();
  });

  document.getElementById('btn-build-restoration')?.addEventListener('click', onRebuild);

  const btnSdf = document.getElementById('btn-toggle-sdf-engine');
  btnSdf?.addEventListener('click', () => {
    DESIGN_STATE.useSdfGlbEngine = !DESIGN_STATE.useSdfGlbEngine;
    btnSdf.classList.toggle('active', DESIGN_STATE.useSdfGlbEngine);
    btnSdf.textContent = DESIGN_STATE.useSdfGlbEngine ? '🧬 SDF+GLB' : '🧬 RBF Only';
    onRebuild();
  });

  const btnGhost = document.getElementById('btn-crown-ghost');
  btnGhost?.addEventListener('click', () => {
    DESIGN_STATE.isTranslucent = !DESIGN_STATE.isTranslucent;
    btnGhost.classList.toggle('active', DESIGN_STATE.isTranslucent);
    onRebuild();
  });

  const btnVis = document.getElementById('btn-crown-visibility');
  btnVis?.addEventListener('click', () => {
    DESIGN_STATE.isVisible = !DESIGN_STATE.isVisible;
    btnVis.classList.toggle('active', DESIGN_STATE.isVisible);
    onRebuild();
  });

  const btnMinThick = document.getElementById('btn-enforce-min-thick');
  btnMinThick?.addEventListener('click', () => {
    DESIGN_STATE.enforceMinThickness = !DESIGN_STATE.enforceMinThickness;
    btnMinThick.classList.toggle('active', DESIGN_STATE.enforceMinThickness);
    btnMinThick.textContent = DESIGN_STATE.enforceMinThickness ? '🛡️ Min Thick: ON' : '🛡️ Min Thick: OFF';
    onRebuild();
  });

  const btnThinRed = document.getElementById('btn-show-thin-red');
  btnThinRed?.addEventListener('click', () => {
    DESIGN_STATE.highlightThinZonesRed = !DESIGN_STATE.highlightThinZonesRed;
    btnThinRed.classList.toggle('active', DESIGN_STATE.highlightThinZonesRed);
    btnThinRed.textContent = DESIGN_STATE.highlightThinZonesRed ? '🔴 Thin Red: ON' : '🔴 Thin Red: OFF';
    onRebuild();
  });

  const btnRbf = document.getElementById('btn-toggle-rbf-morph');
  btnRbf?.addEventListener('click', () => {
    DESIGN_STATE.useRbfMorph = !DESIGN_STATE.useRbfMorph;
    btnRbf.classList.toggle('active', DESIGN_STATE.useRbfMorph);
    btnRbf.textContent = DESIGN_STATE.useRbfMorph ? '🧬 RBF Morph: ON' : '🧬 RBF Morph: OFF';
    onRebuild();
  });

  document.getElementById('btn-open-params-cad')?.addEventListener('click', onOpenParams);

  bindParamSlider('slider-occ-height', 'val-occ-height', DESIGN_STATE.params, 'occlusalHeight', 'mm', onRebuild);
  bindParamSlider('slider-contour-bulge', 'val-contour-bulge', DESIGN_STATE.params, 'contourBulge', 'mm', onRebuild);
  bindParamSlider('slider-buccal-cusp', 'val-buccal-cusp', DESIGN_STATE.params, 'buccalCuspOffset', 'mm', onRebuild);
  bindParamSlider('slider-crown-rot', 'val-crown-rot', DESIGN_STATE.params, 'crownRotationDeg', '°', onRebuild);
}
