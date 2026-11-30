/* ==========================================================================
   Physically-Based Anatomical Materials: Natural Pink Gums, Pure White Bone
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';

export const clippingPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1000);

function createGingivaStippleNormalMap() {
  const size = 256;
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');
  const imgData = ctx.createImageData(size, size);
  const data = imgData.data;

  const heights = new Float32Array(size * size);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const n1 = Math.sin(x * 0.35) * Math.cos(y * 0.35);
      const n2 = Math.sin((x + y) * 0.75) * 0.5;
      const rand = (Math.random() - 0.5) * 0.65;
      heights[y * size + x] = (n1 + n2 + rand) * 0.5;
    }
  }

  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const left = heights[y * size + ((x - 1 + size) % size)];
      const right = heights[y * size + ((x + 1) % size)];
      const up = heights[((y - 1 + size) % size) * size + x];
      const down = heights[((y + 1) % size) * size + x];

      const dx = (left - right) * 0.45;
      const dy = (up - down) * 0.45;
      const dz = 1.0;
      const len = Math.hypot(dx, dy, dz);

      const idx = (y * size + x) * 4;
      data[idx] = Math.floor(((dx / len) * 0.5 + 0.5) * 255);
      data[idx + 1] = Math.floor(((dy / len) * 0.5 + 0.5) * 255);
      data[idx + 2] = Math.floor(((dz / len) * 0.5 + 0.5) * 255);
      data[idx + 3] = 255;
    }
  }

  ctx.putImageData(imgData, 0, 0);

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(14, 14);
  return texture;
}

const gingivaNormalMap = createGingivaStippleNormalMap();

export function createAnatomicalMaterial(tType, cfg, isSelectedHighlight, hasUV) {
  const activePlanes = APP_STATE.isSectionActive ? [clippingPlane] : [];
  let mat;

  if (tType === 'gums') {
    // Natural Healthy Pink Gingiva
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#FF758F'),
      roughness: 0.3,
      metalness: 0.01,
      clearcoat: 0.7,
      clearcoatRoughness: 0.15,
      sheen: 0.5,
      sheenColor: new THREE.Color('#ffb3c6'),
      envMapIntensity: 1.2,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
    if (hasUV) {
      mat.normalMap = gingivaNormalMap;
      mat.normalScale = new THREE.Vector2(0.14, 0.14);
    }
  } else if (tType === 'enamel') {
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(cfg ? cfg.color : '#FAF8F0'),
      roughness: 0.14,
      metalness: 0.02,
      clearcoat: 0.92,
      clearcoatRoughness: 0.08,
      reflectivity: 0.95,
      envMapIntensity: 1.35,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
    if (isSelectedHighlight) {
      mat.emissive.setHex(0x1f6feb);
      mat.emissiveIntensity = 0.45;
    }
  } else if (tType === 'dentin') {
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#EAD7B7'),
      roughness: 0.35,
      metalness: 0.02,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
  } else if (tType === 'pulp') {
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#FF1744'),
      emissive: new THREE.Color('#D50000'),
      emissiveIntensity: APP_STATE.isGhostMode ? 0.55 : 0.28,
      roughness: 0.22,
      metalness: 0.05,
      clearcoat: 0.7,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
  } else if (tType === 'nerve_upper' || tType === 'nerve_lower') {
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(cfg ? cfg.color : '#FFD600'),
      emissive: new THREE.Color('#FFA000'),
      emissiveIntensity: APP_STATE.isGhostMode ? 0.45 : 0.22,
      roughness: 0.24,
      metalness: 0.05,
      clearcoat: 0.6,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
  } else if (tType === 'vessel_upper' || tType === 'vessel_lower') {
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(cfg ? cfg.color : '#E91E63'),
      emissive: new THREE.Color(cfg ? cfg.color : '#E91E63'),
      emissiveIntensity: APP_STATE.isGhostMode ? 0.38 : 0.15,
      roughness: 0.26,
      metalness: 0.05,
      clearcoat: 0.65,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
  } else {
    // Pure White for Bones & Skull
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color('#FFFFFF'),
      roughness: 0.46,
      metalness: 0.01,
      clearcoat: 0.15,
      clearcoatRoughness: 0.35,
      envMapIntensity: 1.0,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
    if (isSelectedHighlight) {
      mat.emissive.setHex(0x1f6feb);
      mat.emissiveIntensity = 0.45;
    }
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
