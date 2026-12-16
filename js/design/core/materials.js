/* ==========================================================================
   Clinical Restoration Materials, Exocad Scan Colors & Shader Builders
   ========================================================================== */

import * as THREE from 'three';
import { EXOCAD_COLORS } from '../../scan/materials.js';

export { EXOCAD_COLORS };

export const CROWN_MATERIALS = {
  zirconia: {
    id: 'zirconia',
    label: '💎 Zirconia (ZrO₂)',
    name: 'Zirconia Multilayer',
    desc: 'High-strength posterior & multi-unit bridges',
    color: '#F5F2EB',
    specular: '#595650',
    shininess: 52,
    minCuspMm: 0.70,
    defaults: {
      cementGap: 0.05,
      extraCementGap: 0.08,
      marginRamp: 0.15,
      borderWidth: 0.80,
      marginThickness: 0.18,
      minThickness: 0.60,
      occlusalMinThickness: 1.00,
      occlusalHeight: 3.20,
      contourBulge: 0.55
    }
  },
  emax: {
    id: 'emax',
    label: '✨ E.max (LiSi₂)',
    name: 'Lithium Disilicate E.max',
    desc: 'Superior translucency for anterior & inlays',
    color: '#EFE7D6',
    specular: '#7A7264',
    shininess: 78,
    minCuspMm: 1.50,
    defaults: {
      cementGap: 0.05,
      extraCementGap: 0.09,
      marginRamp: 0.16,
      borderWidth: 0.85,
      marginThickness: 0.22,
      minThickness: 0.80,
      occlusalMinThickness: 1.20,
      occlusalHeight: 3.40,
      contourBulge: 0.60
    }
  },
  pmma: {
    id: 'pmma',
    label: '🧪 PMMA (Temp)',
    name: 'PMMA Provisional',
    desc: 'Temporary crowns & long-span diagnostic bridges',
    color: '#EBD9B4',
    specular: '#4A4336',
    shininess: 36,
    minCuspMm: 1.00,
    defaults: {
      cementGap: 0.06,
      extraCementGap: 0.09,
      marginRamp: 0.15,
      borderWidth: 0.75,
      marginThickness: 0.18,
      minThickness: 0.70,
      occlusalMinThickness: 1.10,
      occlusalHeight: 3.20,
      contourBulge: 0.55
    }
  },
  cocr: {
    id: 'cocr',
    label: '⚙️ CoCr (Metal)',
    name: 'Cr-Co Metal Alloy',
    desc: 'Thin-wall copings & porcelain-fused frameworks',
    color: '#B8C2CC',
    specular: '#FFFFFF',
    shininess: 110,
    minCuspMm: 0.50,
    defaults: {
      cementGap: 0.04,
      extraCementGap: 0.07,
      marginRamp: 0.12,
      borderWidth: 0.70,
      marginThickness: 0.12,
      minThickness: 0.40,
      occlusalMinThickness: 0.65,
      occlusalHeight: 3.00,
      contourBulge: 0.45
    }
  },
  composite: {
    id: 'composite',
    label: '🦷 Composite',
    name: 'Hybrid Ceramic / Composite',
    desc: 'Resilient chairside inlays, onlays & veneers',
    color: '#F0E5D1',
    specular: '#4E493F',
    shininess: 42,
    minCuspMm: 1.20,
    defaults: {
      cementGap: 0.05,
      extraCementGap: 0.08,
      marginRamp: 0.15,
      borderWidth: 0.80,
      marginThickness: 0.16,
      minThickness: 0.65,
      occlusalMinThickness: 1.05,
      occlusalHeight: 3.25,
      contourBulge: 0.55
    }
  }
};

export function getMaterialPreset(materialId) {
  return CROWN_MATERIALS[materialId] || CROWN_MATERIALS.zirconia;
}

export function buildCrownShaderMaterial(state, useVertexColors = true) {
  const matPreset = getMaterialPreset(state.materialId);
  const baseColor = useVertexColors ? '#FFFFFF' : matPreset.color;
  const planes = state.clipAxis === 'off' ? [] : [state.clipPlane];

  if (state.isTranslucent) {
    return new THREE.MeshPhongMaterial({
      color: new THREE.Color(baseColor),
      vertexColors: useVertexColors,
      specular: new THREE.Color(matPreset.specular),
      shininess: matPreset.shininess,
      transparent: true,
      opacity: 0.62,
      depthWrite: false,
      wireframe: state.wireframe,
      side: THREE.DoubleSide,
      clippingPlanes: planes
    });
  }

  return new THREE.MeshPhongMaterial({
    color: new THREE.Color(baseColor),
    vertexColors: useVertexColors,
    specular: new THREE.Color(matPreset.specular),
    shininess: matPreset.shininess,
    wireframe: state.wireframe,
    side: THREE.DoubleSide,
    clippingPlanes: planes
  });
}

/**
 * Builds the scan material with Exocad swatches, custom per-jaw color picker,
 * or original .PLY vertex colors.
 */
export function buildAdaptiveScanMaterial(state, isAntagonist, hasVertexColors) {
  const planes = state.clipAxis === 'off' ? [] : [state.clipPlane];
  const opacity = isAntagonist ? state.antagOpacity : state.prepOpacity;
  const transparent = opacity < 0.99;

  if (hasVertexColors && !state.overrideScanVertexColors) {
    return new THREE.MeshStandardMaterial({
      color: 0xffffff,
      vertexColors: true,
      roughness: 0.44,
      metalness: 0.04,
      side: THREE.DoubleSide,
      wireframe: state.wireframe,
      transparent,
      opacity,
      clippingPlanes: planes
    });
  }

  const hex = isAntagonist ? (state.antagColorHex || '#58B89C') : (state.prepColorHex || '#E2B857');
  return new THREE.MeshPhongMaterial({
    color: new THREE.Color(hex),
    specular: new THREE.Color('#3b3424'),
    shininess: 28,
    flatShading: false,
    side: THREE.DoubleSide,
    wireframe: state.wireframe,
    transparent,
    opacity,
    clippingPlanes: planes
  });
}
