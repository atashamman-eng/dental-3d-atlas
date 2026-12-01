/* ==========================================================================
   Adaptive Anatomical Materials: Ultra-High Quality for Teeth, Fast for Jaw
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';

export const clippingPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1000);

const materialCache = new Map();

export function createAnatomicalMaterial(tType, cfg, isSelectedHighlight, hasVertexColors) {
  const isGhost = Boolean(APP_STATE.isGhostMode);
  const isSection = Boolean(APP_STATE.isSectionActive);
  const isToothMode = (APP_STATE.currentViewMode === 'tooth');

  const cacheKey = `${tType}|tm:${isToothMode}|g:${isGhost}|s:${isSection}|h:${Boolean(isSelectedHighlight)}|vc:${Boolean(hasVertexColors)}`;
  if (materialCache.has(cacheKey)) {
    return materialCache.get(cacheKey);
  }

  const activePlanes = isSection ? [clippingPlane] : [];
  const isInternal = Boolean(cfg && cfg.isInternal);

  // 1. SINGLE TOOTH VIEW: Ultra-High Quality MeshPhysicalMaterial (Full Clearcoat & Glass X-Ray)
  if (isToothMode) {
    let toothMat;

    if (tType === 'enamel') {
      toothMat = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#FAF8F0'),
        roughness: 0.12,
        metalness: 0.02,
        clearcoat: 0.95,
        clearcoatRoughness: 0.06,
        reflectivity: 0.95,
        side: THREE.DoubleSide,
        clippingPlanes: activePlanes,
        clipShadows: true
      });
    } else if (tType === 'dentin') {
      toothMat = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#E2BE78'),
        emissive: new THREE.Color('#5C4314'),
        emissiveIntensity: 0.12,
        roughness: 0.32,
        metalness: 0.01,
        clearcoat: 0.35,
        side: THREE.DoubleSide,
        clippingPlanes: activePlanes,
        clipShadows: true
      });
    } else {
      // Vivid Crimson Pulp & Canals
      toothMat = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#FF1744'),
        emissive: new THREE.Color('#D50000'),
        emissiveIntensity: isGhost ? 0.52 : 0.30,
        roughness: 0.2,
        metalness: 0.05,
        clearcoat: 0.75,
        side: THREE.DoubleSide,
        clippingPlanes: activePlanes,
        clipShadows: true
      });
    }

    if (isGhost && tType !== 'pulp') {
      toothMat.transparent = true;
      toothMat.opacity = 0.18;
      toothMat.depthWrite = false;
    }

    materialCache.set(cacheKey, toothMat);
    return toothMat;
  }

  // 2. JAW VIEW (Full / Upper / Lower): Fast X-Ray Mode to eliminate lag
  const renderSide = isSection ? THREE.DoubleSide : THREE.FrontSide;

  if (isGhost) {
    let xrayMat;
    if (isInternal) {
      let colorHex = cfg ? cfg.color : '#FFD600';
      let emissiveHex = '#FFA000';
      if (tType === 'pulp') {
        colorHex = '#FF1744';
        emissiveHex = '#D50000';
      } else if (tType === 'vessel_upper' || tType === 'vessel_lower') {
        emissiveHex = colorHex;
      }

      xrayMat = new THREE.MeshLambertMaterial({
        color: new THREE.Color(colorHex),
        emissive: new THREE.Color(emissiveHex),
        emissiveIntensity: 0.45,
        side: renderSide,
        clippingPlanes: activePlanes
      });
    } else {
      xrayMat = new THREE.MeshLambertMaterial({
        color: new THREE.Color(tType === 'gums' ? '#FF85A2' : '#E8F0F8'),
        transparent: true,
        opacity: 0.13,
        depthWrite: false,
        side: THREE.FrontSide,
        clippingPlanes: activePlanes
      });
    }

    materialCache.set(cacheKey, xrayMat);
    return xrayMat;
  }

  // 3. JAW VIEW: Normal Solid Render Mode
  let mat;

  if (tType === 'gums') {
    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FF85A2'),
      emissive: new THREE.Color('#FF4D79'),
      emissiveIntensity: 0.16,
      roughness: 0.32,
      metalness: 0.02,
      side: renderSide,
      clippingPlanes: activePlanes
    });
  } else if (tType === 'enamel') {
    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FFFFFF'),
      vertexColors: Boolean(hasVertexColors),
      roughness: 0.16,
      metalness: 0.04,
      side: renderSide,
      clippingPlanes: activePlanes
    });
    if (isSelectedHighlight) {
      mat.emissive.setHex(0x1f6feb);
      mat.emissiveIntensity = 0.45;
    }
  } else if (tType === 'pulp') {
    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FF1744'),
      emissive: new THREE.Color('#D50000'),
      emissiveIntensity: 0.32,
      roughness: 0.25,
      metalness: 0.05,
      side: renderSide,
      clippingPlanes: activePlanes
    });
  } else if (tType === 'nerve_upper' || tType === 'nerve_lower') {
    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(cfg ? cfg.color : '#FFD600'),
      emissive: new THREE.Color('#FFA000'),
      emissiveIntensity: 0.25,
      roughness: 0.28,
      metalness: 0.05,
      side: renderSide,
      clippingPlanes: activePlanes
    });
  } else if (tType === 'vessel_upper' || tType === 'vessel_lower') {
    const vCol = cfg ? cfg.color : '#E91E63';
    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color(vCol),
      emissive: new THREE.Color(vCol),
      emissiveIntensity: 0.18,
      roughness: 0.3,
      metalness: 0.05,
      side: renderSide,
      clippingPlanes: activePlanes
    });
  } else {
    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FFFDF9'),
      emissive: new THREE.Color('#E8E4DC'),
      emissiveIntensity: 0.12,
      roughness: 0.44,
      metalness: 0.01,
      side: renderSide,
      clippingPlanes: activePlanes
    });
  }

  materialCache.set(cacheKey, mat);
  return mat;
}
