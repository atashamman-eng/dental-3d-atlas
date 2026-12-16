/* ==========================================================================
   Bridge Module — Shared Insertion Axis, 3-Style Pontics, Elliptical Connectors
   & Porcelain Framework Cutback
   ========================================================================== */

import * as THREE from 'three';
import { DESIGN_STATE } from '../core/state.js';
import { getMaterialPreset } from '../core/materials.js';
import { bindParamSlider } from '../core/params.js';
import { camera } from '../core/camera.js';
import { MARGIN_STATE } from './margin.js';
import { buildCrownUnitGeometry } from './crown.js';
import {
  computeSharedBridgeAxis,
  buildPonticGeometry,
  buildEllipticalConnector
} from '../../scan/bridge_inlay.js';

/**
 * Collects abutment units for bridge construction; if only 1 abutment margin is
 * traced so far, synthesizes the opposing abutment along the span so the user
 * can preview & tune pontic/connector parameters immediately.
 */
export function resolveBridgeAbutmentUnits() {
  const p = DESIGN_STATE.params;
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
  const units = [];

  MARGIN_STATE.savedMargins.forEach(entry => {
    if (entry.controlPoints && entry.controlPoints.length >= 3) {
      units.push(entry);
    }
  });

  if (units.length === 1) {
    const baseUnit = units[0];
    const spanOffset = (p.bridgePonticEnabled ? 14.4 : 7.4) * mm;
    const shiftVec = new THREE.Vector3(spanOffset, 0, 0.6 * mm);
    const stepFdi = p.bridgePonticEnabled ? 2 : 1;
    const nextFdi = (baseUnit.fdi % 10) <= 6 ? baseUnit.fdi + stepFdi : baseUnit.fdi - stepFdi;
    units.push({
      fdi: nextFdi,
      controlPoints: baseUnit.controlPoints.map(pt => pt.clone().add(shiftVec)),
      controlNormals: baseUnit.controlNormals.map(n => n.clone()),
      roiCache: null,
      prepDie: null,
      insertionAxis: baseUnit.insertionAxis
    });
  }

  return units;
}

/**
 * Full multi-unit bridge assembly:
 *  1. Shared insertion axis across all abutments
 *  2. Retainer crowns (with optional porcelain cutback)
 *  3. Intervening anatomical pontics (Hygienic / Modified Ridge-Lap / Ovate)
 *  4. Elliptical lofted connectors with cross-sectional area QC check
 */
export async function buildBridgeAssembly({ units, antagData, crownMaterial }) {
  const p = DESIGN_STATE.params;
  const mm = MARGIN_STATE.mmScale || DESIGN_STATE.mmScale || 1.0;
  const matPreset = getMaterialPreset(DESIGN_STATE.materialId);
  const cutbackMm = p.frameworkCutbackEnabled ? p.frameworkCutbackMm : 0;

  const camUp = camera.position.clone().sub(units[0].controlPoints[0]).normalize();
  const sharedAxis = DESIGN_STATE.customInsertionAxis || computeSharedBridgeAxis(units, camUp);

  const builtRetainers = [];
  const bridgeMeshes = [];
  let totalThinVerts = 0;

  for (let i = 0; i < units.length; i++) {
    const unit = units[i];
    const built = await buildCrownUnitGeometry(unit, {
      forcedAxis: sharedAxis,
      frameworkCutbackMm: cutbackMm,
      antagData,
      isImplantMode: false
    });
    builtRetainers.push({ unit, built });
    totalThinVerts += built.thinVertexCount || 0;
  }

  // Construct ordered chain (Abutment -> Pontic -> Abutment ...)
  const bridgeChain = [];
  for (let i = 0; i < builtRetainers.length; i++) {
    const { unit, built } = builtRetainers[i];
    bridgeChain.push({
      fdi: unit.fdi,
      center: built.center,
      upAxis: built.upAxis,
      avgRadius: built.avgRadius,
      isPontic: false
    });

    if (i < builtRetainers.length - 1 && p.bridgePonticEnabled) {
      const uA = built;
      const uB = builtRetainers[i + 1].built;
      const dist = uA.center.distanceTo(uB.center);

      if (dist > 9.0 * mm) {
        const midCenter = uA.center.clone().lerp(uB.center, 0.5);
        const spanDir = uB.center.clone().sub(uA.center).normalize();
        const avgR = (uA.avgRadius + uB.avgRadius) * 0.5;
        const ponticRMD = Math.min(avgR * 1.05, Math.max(2.6 * mm, (dist - uA.avgRadius - uB.avgRadius) * 0.54));

        const ponticGeo = buildPonticGeometry({
          center: midCenter,
          upAxis: sharedAxis,
          spanDir,
          mesioDistalRadius: ponticRMD,
          buccoLingualRadius: avgR * 0.96,
          occlusalHeight: p.occlusalHeight * mm,
          ponticStyle: p.ponticStyle,
          cutbackMm,
          mmScale: mm,
          baseColorHex: matPreset.color
        });
        const ponticMesh = new THREE.Mesh(ponticGeo, crownMaterial);
        ponticMesh.name = `BridgePontic_${unit.fdi}_${builtRetainers[i + 1].unit.fdi}`;
        bridgeMeshes.push(ponticMesh);

        bridgeChain.push({
          fdi: Math.round((unit.fdi + builtRetainers[i + 1].unit.fdi) * 0.5),
          center: midCenter,
          upAxis: sharedAxis,
          avgRadius: ponticRMD,
          isPontic: true
        });
      }
    }
  }

  // Build Elliptical Connectors & track minimum cross-sectional area QC
  let worstConnectorInfo = null;
  for (let i = 0; i < bridgeChain.length - 1; i++) {
    const connRes = buildEllipticalConnector({
      unitA: bridgeChain[i],
      unitB: bridgeChain[i + 1],
      widthMm: p.connectorWidthMm,
      heightMm: p.connectorHeightMm,
      occlusalHeightMm: p.occlusalHeight - cutbackMm * 0.5,
      mmScale: mm,
      baseColorHex: matPreset.color
    });
    if (connRes.geometry) {
      const connMesh = new THREE.Mesh(connRes.geometry, crownMaterial);
      connMesh.name = `BridgeConnector_${bridgeChain[i].fdi}_${bridgeChain[i + 1].fdi}`;
      bridgeMeshes.push(connMesh);
    }
    if (!worstConnectorInfo || connRes.areaMm2 < worstConnectorInfo.areaMm2) {
      worstConnectorInfo = connRes;
    }
  }

  updateBridgeAreaBadge(worstConnectorInfo);

  return {
    builtRetainers,
    extraMeshes: bridgeMeshes,
    worstConnectorInfo,
    totalThinVerts
  };
}

export function updateBridgeAreaBadge(connectorInfo) {
  const el = document.getElementById('bridge-conn-area-badge');
  if (!el) return;
  if (!connectorInfo) {
    const area = Math.PI * (DESIGN_STATE.params.connectorWidthMm * 0.5) * (DESIGN_STATE.params.connectorHeightMm * 0.5);
    const ok = area >= 9.0;
    el.textContent = `${ok ? '🟢' : '🔴'} Area: ${area.toFixed(1)} mm² (Min 9.0 mm²)`;
    return;
  }
  el.textContent = `${connectorInfo.passed ? '🟢' : '🔴'} Area: ${connectorInfo.areaMm2.toFixed(1)} mm² (Min ${connectorInfo.requiredAreaMm2} mm²)`;
}

export function bindBridgeTabControls(onRebuild) {
  document.querySelectorAll('.pontic-style-btn').forEach(btn => {
    btn.addEventListener('click', () => {
      DESIGN_STATE.params.ponticStyle = btn.getAttribute('data-pontic') || 'modified_ridge_lap';
      document.querySelectorAll('.pontic-style-btn').forEach(b => b.classList.toggle('active', b === btn));
      onRebuild();
    });
  });

  const btnPontic = document.getElementById('btn-toggle-bridge-pontic');
  btnPontic?.addEventListener('click', () => {
    DESIGN_STATE.params.bridgePonticEnabled = !DESIGN_STATE.params.bridgePonticEnabled;
    btnPontic.classList.toggle('active', DESIGN_STATE.params.bridgePonticEnabled);
    btnPontic.textContent = DESIGN_STATE.params.bridgePonticEnabled ? '🦷 Pontic: ON' : '🦷 Pontic: OFF (Splint)';
    onRebuild();
  });

  const btnCutback = document.getElementById('btn-toggle-framework-cutback');
  btnCutback?.addEventListener('click', () => {
    DESIGN_STATE.params.frameworkCutbackEnabled = !DESIGN_STATE.params.frameworkCutbackEnabled;
    btnCutback.classList.toggle('active', DESIGN_STATE.params.frameworkCutbackEnabled);
    btnCutback.textContent = DESIGN_STATE.params.frameworkCutbackEnabled ? '✂️ Cutback: ON' : '✂️ Cutback: OFF';
    onRebuild();
  });

  bindParamSlider('slider-conn-width', 'val-conn-width', DESIGN_STATE.params, 'connectorWidthMm', 'mm', onRebuild);
  bindParamSlider('slider-conn-height', 'val-conn-height', DESIGN_STATE.params, 'connectorHeightMm', 'mm', onRebuild);
  bindParamSlider('slider-cutback-depth', 'val-cutback-depth', DESIGN_STATE.params, 'frameworkCutbackMm', 'mm', onRebuild);
}
