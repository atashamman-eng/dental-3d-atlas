/* ==========================================================================
   Anatomical Tissue Definitions, Realistic Colors & Dissection Presets
   ========================================================================== */

export const ANATOMICAL_TISSUES = {
  enamel: {
    name: 'Dental Enamel (Crowns)',
    desc: 'Hard mineralized outer tooth crown (Pearlescent Ivory)',
    color: '#F7F5EE',
    visible: true,
    isInternal: false
  },
  dentin: {
    name: 'Dentin & Root Cementum',
    desc: 'Internal tooth body & root structure (Warm Dentin Yellow)',
    color: '#E0C494',
    visible: true,
    isInternal: false
  },
  pulp: {
    name: 'Pulp Chamber & Root Canals',
    desc: 'Inner dental pulp & root canal system (Crimson Red)',
    color: '#D91E36',
    visible: true,
    isInternal: true
  },
  gums: {
    name: 'Gingiva (Gum Mucosa)',
    desc: 'High-detail vascularized periodontal gum tissue (Coral Pink)',
    color: '#D96B7E',
    visible: true,
    isInternal: false
  },
  maxilla: {
    name: 'Maxilla (Upper Jaw Bone)',
    desc: 'Upper alveolar arch & palatine bone (Upper Bone Ivory)',
    color: '#E2D7C5',
    visible: true,
    isInternal: false
  },
  mandible: {
    name: 'Mandible (Lower Jaw Bone)',
    desc: 'Lower mandibular body, ramus & sockets (Lower Bone Ivory)',
    color: '#D5C8B4',
    visible: true,
    isInternal: false
  },
  nerve: {
    name: 'Alveolar & Dental Nerves',
    desc: 'Trigeminal, superior & inferior alveolar nerves (Atlas Yellow)',
    color: '#F5C518',
    visible: true,
    isInternal: true
  },
  artery: {
    name: 'Maxillary & Alveolar Arteries',
    desc: 'Oxygenated arterial blood supply to jaws (Arterial Red)',
    color: '#E62E2D',
    visible: true,
    isInternal: true
  },
  vein: {
    name: 'Alveolar Veins & Plexus',
    desc: 'Venous drainage & pterygoid plexus (Venous Blue)',
    color: '#2B72D6',
    visible: true,
    isInternal: true
  },
  muscle: {
    name: 'Jaw Muscles (Masticatory)',
    desc: 'Masseter, pterygoid, temporalis & TMJ disc (Muscle Red-Brown)',
    color: '#B5483A',
    visible: true,
    isInternal: false
  }
};

/**
 * Applies one of the 4 clinical dissection depth presets:
 * 0 = Full Jaw, 1 = No Gums, 2 = Roots & Nerves (No Bone), 3 = Pulp & Nerves (X-Ray)
 */
export function applyDissectionPreset(level, appState) {
  ANATOMICAL_TISSUES.enamel.visible = true;
  ANATOMICAL_TISSUES.dentin.visible = true;
  ANATOMICAL_TISSUES.pulp.visible = true;
  ANATOMICAL_TISSUES.nerve.visible = true;
  ANATOMICAL_TISSUES.artery.visible = true;
  ANATOMICAL_TISSUES.vein.visible = true;

  ANATOMICAL_TISSUES.muscle.visible = (level === 0);
  ANATOMICAL_TISSUES.gums.visible = (level === 0);
  ANATOMICAL_TISSUES.maxilla.visible = (level <= 1);
  ANATOMICAL_TISSUES.mandible.visible = (level <= 1);

  if (level === 3) {
    appState.isGhostMode = true;
  } else if (level === 0) {
    appState.isGhostMode = false;
  }
}
