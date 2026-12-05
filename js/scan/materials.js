/* ==========================================================================
   Exocad DentalCAD Color Palette (Yellow, Cream, Green, White) & Fast Shaders
   ========================================================================== */

import * as THREE from 'three';

export const EXOCAD_COLORS = {
  gold: {
    id: 'gold',
    label: 'Exocad Yellow',
    hex: '#E2B857',
    specular: '#3b321c'
  },
  cream: {
    id: 'cream',
    label: 'Dental Cream',
    hex: '#E6D7B8',
    specular: '#38332a'
  },
  green: {
    id: 'green',
    label: 'Exocad Green',
    hex: '#58B89C',
    specular: '#1d3b32'
  },
  white: {
    id: 'white',
    label: 'Ceramic White',
    hex: '#F4F4F6',
    specular: '#3d3d42'
  }
};

export const DEFAULT_MODEL_COLOR_ORDER = ['gold', 'green', 'cream', 'white'];

export const ROLE_TITLES = [
  'Master Jaw',
  'Antagonist',
  'Crown / Prep',
  'Auxiliary Scan'
];

export function getDefaultColorIdForIndex(modelIndex) {
  return DEFAULT_MODEL_COLOR_ORDER[modelIndex % DEFAULT_MODEL_COLOR_ORDER.length];
}

export function getRoleTitle(modelIndex) {
  return ROLE_TITLES[modelIndex % ROLE_TITLES.length];
}

/**
 * Builds an opaque, zero-overdraw Exocad material tailored to the selected quality tier:
 * - 'fast': Uses ultra-lightweight MeshLambertMaterial (per-vertex lighting)
 * - 'medium': Balanced MeshPhongMaterial with clinical margin definition
 * - 'high': High-precision MeshPhongMaterial with enhanced cusp/margin specular contrast
 */
export function buildScanMaterial(colorId = 'gold', qualityId = 'medium') {
  const palette = EXOCAD_COLORS[colorId] || EXOCAD_COLORS.gold;

  if (qualityId === 'fast') {
    return new THREE.MeshLambertMaterial({
      color: new THREE.Color(palette.hex),
      side: THREE.DoubleSide
    });
  }

  const shininess = qualityId === 'high' ? 38 : 26;

  return new THREE.MeshPhongMaterial({
    color: new THREE.Color(palette.hex),
    specular: new THREE.Color(palette.specular),
    shininess,
    flatShading: false,
    side: THREE.DoubleSide
  });
}
