/* ==========================================================================
   Physically-Based Anatomical Materials, Gingiva Micro-Texture & X-Ray Shader
   ========================================================================== */

import * as THREE from 'three';
import { APP_STATE } from '../data/config.js';

export const clippingPlane = new THREE.Plane(new THREE.Vector3(0, -1, 0), 1000);

/**
 * Generates a procedural high-resolution gingival stippling normal map
 * to simulate realistic orange-peel oral mucosa micro-texture.
 */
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

/**
 * Builds a realistic MeshPhysicalMaterial tailored to the specific anatomical tissue,
 * active cross-section plane, selection highlight, and X-Ray transparency mode.
 */
export function createAnatomicalMaterial(tType, cfg, isSelectedHighlight, hasUV) {
  const activePlanes = APP_STATE.isSectionActive ? [clippingPlane] : [];
  let mat;

  if (tType === 'gums') {
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(cfg.color),
      roughness: 0.26,
      metalness: 0.01,
      clearcoat: 0.85,
      clearcoatRoughness: 0.14,
      sheen: 0.68,
      sheenRoughness: 0.30,
      sheenColor: new THREE.Color('#ffa3be'),
      envMapIntensity: 1.25,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
    if (hasUV) {
      mat.normalMap = gingivaNormalMap;
      mat.normalScale = new THREE.Vector2(0.16, 0.16);
    }
  } else if (tType === 'enamel') {
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(cfg.color),
      roughness: 0.14,
      metalness: 0.02,
      clearcoat: 0.9,
      clearcoatRoughness: 0.1,
      reflectivity: 0.95,
      sheen: 0.25,
      sheenColor: new THREE.Color('#ffffff'),
      envMapIntensity: 1.3,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
    if (isSelectedHighlight) {
      mat.emissive.setHex(0x1f5faa);
    }
  } else if (tType === 'nerve' || tType === 'artery' || tType === 'vein' || tType === 'pulp') {
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(cfg.color),
      roughness: 0.25,
      metalness: 0.05,
      clearcoat: 0.6,
      clearcoatRoughness: 0.2,
      envMapIntensity: 1.15,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
  } else {
    mat = new THREE.MeshPhysicalMaterial({
      color: new THREE.Color(cfg.color),
      roughness: tType === 'muscle' ? 0.42 : 0.5,
      metalness: 0.02,
      clearcoat: tType === 'muscle' ? 0.35 : 0.12,
      clearcoatRoughness: 0.35,
      sheen: tType === 'muscle' ? 0.35 : 0.0,
      sheenColor: new THREE.Color('#ff7b72'),
      envMapIntensity: 1.0,
      side: THREE.DoubleSide,
      clippingPlanes: activePlanes,
      clipShadows: true
    });
    if (isSelectedHighlight) {
      mat.emissive.setHex(0x1f5faa);
    }
  }

  // Apply X-Ray (Ghost) Mode or Normal Opacity
  if (APP_STATE.isGhostMode) {
    if (cfg.isInternal) {
      mat.emissive.set(cfg.color);
      mat.emissiveIntensity = 0.42;
      mat.transparent = false;
      mat.opacity = 1.0;
      mat.depthWrite = true;
    } else {
      mat.transparent = true;
      mat.opacity = 0.15;
      mat.depthWrite = false;
    }
  } else {
    if (tType === 'enamel' && APP_STATE.currentViewMode === 'tooth') {
      mat.transparent = true;
      mat.opacity = 0.94;
    } else {
      mat.transparent = false;
      mat.opacity = 1.0;
    }
    mat.depthWrite = true;
  }

  return mat;
}
