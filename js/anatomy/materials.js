/* ==========================================================================
   Scientific Histological Materials: Enamel, Root Dentin, Cortical Bone & Gums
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

  // 1. SINGLE TOOTH VIEW: High-Precision Physical Shaders
  if (isToothMode) {
    let toothMat;

    if (tType === 'enamel') {
      // Scientific Dental Enamel (96% mineral hydroxyapatite: translucent pearly off-white #FAF8F0)
      toothMat = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#FAF8F0'),
        emissive: new THREE.Color('#EAE6D8'),
        emissiveIntensity: isGhost ? 0.12 : 0.05,
        roughness: 0.13,
        metalness: 0.02,
        clearcoat: 0.94,
        clearcoatRoughness: 0.07,
        reflectivity: 0.95,
        side: THREE.DoubleSide,
        clippingPlanes: activePlanes,
        clipShadows: true
      });
    } else if (tType === 'dentin') {
      // Scientific Root Dentin & Cementum (70% mineral, 20% Type-I collagen: warm yellowish-ivory #E6CF9E)
      toothMat = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#E6CF9E'),
        emissive: new THREE.Color('#4A3814'),
        emissiveIntensity: isGhost ? 0.12 : 0.08,
        roughness: 0.34,
        metalness: 0.01,
        clearcoat: 0.28,
        clearcoatRoughness: 0.22,
        side: THREE.DoubleSide,
        clippingPlanes: activePlanes,
        clipShadows: true
      });
    } else {
      // Vivid Crimson Pulp Chamber & Root Canals
      toothMat = new THREE.MeshPhysicalMaterial({
        color: new THREE.Color('#FF1744'),
        emissive: new THREE.Color('#C50000'),
        emissiveIntensity: isGhost ? 0.48 : 0.28,
        roughness: 0.22,
        metalness: 0.05,
        clearcoat: 0.65,
        side: THREE.DoubleSide,
        clippingPlanes: activePlanes,
        clipShadows: true
      });
    }

    if (isGhost && tType !== 'pulp') {
      toothMat.transparent = true;
      toothMat.opacity = 0.20;
      toothMat.depthWrite = false;
    }

    materialCache.set(cacheKey, toothMat);
    return toothMat;
  }

  // 2. JAW VIEW (Full / Upper / Lower): Fast Lightweight X-Ray Mode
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
        color: new THREE.Color(tType === 'gums' ? '#F47B96' : '#EAE3D2'),
        transparent: true,
        opacity: 0.14,
        depthWrite: false,
        side: THREE.FrontSide,
        clippingPlanes: activePlanes
      });
    }

    materialCache.set(cacheKey, xrayMat);
    return xrayMat;
  }

  // 3. JAW VIEW: Normal Solid Render Mode (Scientific Histological Colors)
  let mat;

  if (tType === 'gums') {
    // Healthy Vascularized Coral-Pink Gingiva
    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#F47B96'),
      emissive: new THREE.Color('#D84B6E'),
      emissiveIntensity: 0.14,
      roughness: 0.32,
      metalness: 0.02,
      side: renderSide,
      clippingPlanes: activePlanes
    });
  } else if (tType === 'enamel') {
    // Pearly White Crown (#FAF8F0) + Scientific Yellowish-Ivory Root (#E6CF9E) via Vertex Colors
    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FFFFFF'),
      vertexColors: Boolean(hasVertexColors),
      roughness: 0.17,
      metalness: 0.03,
      side: renderSide,
      clippingPlanes: activePlanes
    });
    if (isSelectedHighlight) {
      mat.emissive.setHex(0x1f6feb);
      mat.emissiveIntensity = 0.45;
    }
  } else if (tType === 'dentin') {
    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#E6CF9E'),
      emissive: new THREE.Color('#3D2E10'),
      emissiveIntensity: 0.08,
      roughness: 0.34,
      metalness: 0.01,
      side: renderSide,
      clippingPlanes: activePlanes
    });
  } else if (tType === 'pulp') {
    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#FF1744'),
      emissive: new THREE.Color('#C50000'),
      emissiveIntensity: 0.30,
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
    // Scientific Cortical Alveolar Bone & Cranium (Matte Limestone Bone Buff #EAE3D2)
    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#EAE3D2'),
      emissive: new THREE.Color('#3A3428'),
      emissiveIntensity: 0.10,
      roughness: 0.50,
      metalness: 0.01,
      side: renderSide,
      clippingPlanes: activePlanes
    });
  }

  materialCache.set(cacheKey, mat);
  return mat;
}
