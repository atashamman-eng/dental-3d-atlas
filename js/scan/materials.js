/* ==========================================================================
   Exocad DentalCAD Color Palette & Fast Phong/Lambert Shader Presets
   ========================================================================== */

import * as THREE from 'three';

/**
 * Exocad DentalCAD Standard Model Palette:
 * - Index 0 (Model 1 - Working / Master Jaw): Classic Exocad Golden-Yellow Plaster (#E2B857)
 * - Index 1 (Model 2 - Antagonist Jaw): Exocad Cool Antagonist Plaster (#9CB4C4)
 * - Index 2 (Model 3 - Crown / Bite / Waxup): Ceramic Ivory (#F4EFE6)
 * - Index 3+ (Extra Scans): Soft Mint CAD (#76C7B7)
 */
export const EXOCAD_ROLES = [
  {
    roleName: 'Master Jaw',
    swatchHex: '#E2B857',
    exoColor: '#E2B857',
    stoneColor: '#EAE0D0'
  },
  {
    roleName: 'Antagonist',
    swatchHex: '#9CB4C4',
    exoColor: '#9CB4C4',
    stoneColor: '#D5DCE2'
  },
  {
    roleName: 'Crown / Prep',
    swatchHex: '#F4EFE6',
    exoColor: '#F4EFE6',
    stoneColor: '#F7F4EE'
  },
  {
    roleName: 'Auxiliary Scan',
    swatchHex: '#76C7B7',
    exoColor: '#76C7B7',
    stoneColor: '#C5E0DA'
  }
];

export const SHADER_MODES = [
  { id: 'exocad', label: '🎨 Exocad Gold' },
  { id: 'stone', label: '🪨 Dental Stone' },
  { id: 'ghost', label: '🩸 X-Ray Occlusion' }
];

export function getRoleConfig(modelIndex) {
  return EXOCAD_ROLES[modelIndex % EXOCAD_ROLES.length];
}

/**
 * Uses MeshPhongMaterial instead of heavy MeshPhysicalMaterial:
 * ~3x faster fragment shader execution on mobile WebViews while delivering
 * crisp Exocad specular highlights along cervical margin lines and cusps.
 */
export function buildScanMaterial(geometry, modelIndex = 0, shaderMode = 'exocad') {
  const role = getRoleConfig(modelIndex);
  const hasVertexColors = Boolean(geometry?.attributes?.color);

  if (shaderMode === 'ghost') {
    return new THREE.MeshPhongMaterial({
      color: new THREE.Color(role.exoColor),
      specular: new THREE.Color('#ffffff'),
      shininess: 45,
      transparent: true,
      opacity: 0.55,
      depthWrite: false,
      side: THREE.DoubleSide
    });
  }

  const baseHex = shaderMode === 'stone' ? role.stoneColor : role.exoColor;
  const useVColors = (shaderMode === 'stone' && hasVertexColors);

  return new THREE.MeshPhongMaterial({
    color: new THREE.Color(baseHex),
    vertexColors: useVColors,
    specular: new THREE.Color('#3a3528'),
    shininess: 28,
    flatShading: false,
    side: THREE.DoubleSide
  });
}
