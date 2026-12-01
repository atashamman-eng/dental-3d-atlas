/* ==========================================================================
   Cached Anatomical Materials & High-FPS X-Ray Shader Pipeline
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';

export const clippingPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1000);

const materialCache = new Map();

/**
 * Returns a cached, GPU-optimized material for each anatomical tissue
 * to avoid per-frame/per-click shader recompilation and X-Ray lag.
 */
export function createAnatomicalMaterial(tType, cfg, isSelectedHighlight, hasVertexColors) {
  const isGhost = Boolean(APP_STATE.isGhostMode);
  const isSection = Boolean(APP_STATE.isSectionActive);
  const cacheKey = `${tType}|g:${isGhost}|s:${isSection}|h:${Boolean(isSelectedHighlight)}|vc:${Boolean(hasVertexColors)}`;

  if (materialCache.has(cacheKey)) {
    return materialCache.get(cacheKey);
  }

  const activePlanes = isSection ? [clippingPlane] : [];
  const renderSide = isSection ? THREE.DoubleSide : THREE.FrontSide;
  const isInternal = Boolean(cfg && cfg.isInternal);

  // Fast X-Ray Mode: Use lightweight single-pass Lambert shaders to eliminate mobile GPU lag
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

  // Normal Solid Render Mode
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
  } else if (tType === 'dentin') {
    mat = new THREE.MeshStandardMaterial({
      color: new THREE.Color('#E2BE78'),
      emissive: new THREE.Color('#5C4314'),
      emissiveIntensity: 0.12,
      roughness: 0.36,
      metalness: 0.02,
      side: renderSide,
      clippingPlanes: activePlanes
    });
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
