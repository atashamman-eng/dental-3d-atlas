/* ==========================================================================
   Anatomical Materials: Lifelike Pink Gums, White Crowns, Warm Roots & Bones
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';

export const clippingPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1000);

export function createAnatomicalMaterial(tType, cfg, isSelectedHighlight, hasVertexColors) {
  const activePlanes = APP_STATE.isSectionActive ? [clippingPlane] : [];
  let mat;

  if (tType === 'gums') {
    // Bright, Healthy Rose-Pink Gingiva (with soft self-illumination so it never turns dark red)
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#FF85A2'),
      emissive: new THREE.Color('#FF4D79'),
      emissiveIntensity: 0.18,
      roughness: 0.32,
      metalness: 0.01,
      clearcoat: 0.55,
      clearcoatRoughness: 0.18,
      sheen: 0.45,
      sheenColor: new THREE.Color('#FFB8C9'),
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
  } else if (tType === 'enamel') {
    // Pearly White Crown + Warm Ivory Root (via Vertex Colors in Jaw View)
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#FFFFFF'),
      vertexColors: Boolean(hasVertexColors),
      roughness: 0.15,
      metalness: 0.02,
      clearcoat: 0.88,
      clearcoatRoughness: 0.08,
      reflectivity: 0.95,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
    if (isSelectedHighlight) {
      mat.emissive.setHex(0x1f6feb);
      mat.emissiveIntensity = 0.45;
    }
  } else if (tType === 'dentin') {
    // Warm Anatomical Root Dentin (Single-Tooth Center Core)
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#E2BE78'),
      emissive: new THREE.Color('#5C4314'),
      emissiveIntensity: 0.12,
      roughness: 0.34,
      metalness: 0.01,
      clearcoat: 0.25,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
  } else if (tType === 'pulp') {
    // Vivid Crimson Dental Pulp & Root Canals
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#FF1744'),
      emissive: new THREE.Color('#D50000'),
      emissiveIntensity: APP_STATE.isGhostMode ? 0.55 : 0.30,
      roughness: 0.22,
      metalness: 0.05,
      clearcoat: 0.65,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
  } else if (tType === 'nerve_upper' || tType === 'nerve_lower') {
    // Bright Yellow Jaw Nerves
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(cfg ? cfg.color : '#FFD600'),
      emissive: new THREE.Color('#FFA000'),
      emissiveIntensity: APP_STATE.isGhostMode ? 0.45 : 0.24,
      roughness: 0.24,
      metalness: 0.05,
      clearcoat: 0.6,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
  } else if (tType === 'vessel_upper' || tType === 'vessel_lower') {
    // Blood Vessels
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(cfg ? cfg.color : '#E91E63'),
      emissive: new THREE.Color(cfg ? cfg.color : '#E91E63'),
      emissiveIntensity: APP_STATE.isGhostMode ? 0.38 : 0.18,
      roughness: 0.26,
      metalness: 0.05,
      clearcoat: 0.65,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
  } else {
    // Sculpted 3D White Jaw Bones (Maxilla, Mandible & Skull)
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#FFFDF9'),
      emissive: new THREE.Color('#E8E4DC'),
      emissiveIntensity: 0.12,
      roughness: 0.42,
      metalness: 0.01,
      clearcoat: 0.18,
      clearcoatRoughness: 0.32,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
  }

  if (APP_STATE.isGhostMode) {
    if (cfg && cfg.isInternal) {
      mat.transparent = false;
      mat.opacity = 1.0;
      mat.depthWrite = true;
    } else {
      mat.transparent = true;
      mat.opacity = 0.16;
      mat.depthWrite = false;
    }
  } else {
    mat.transparent = false;
    mat.opacity = 1.0;
    mat.depthWrite = true;
  }

  return mat;
}
