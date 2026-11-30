/* ==========================================================================
   Anatomical Tissue Definitions, Realistic Colors & Dissection Presets
   ========================================================================== */

export const ANATOMICAL_TISSUES = {
  gums: {
    name: 'Gingiva (Gums / لثه‌ها)',
    desc: 'Healthy vascularized gum mucosa (Pink • Default ON)',
    color: '#FF6B9D',
    visible: true,
    isInternal: false
  },
  enamel: {
    name: 'Teeth (Crowns & Roots / دندان‌ها)',
    desc: 'Dental enamel crowns & root dentin structure (Default ON)',
    color: '#FAF8F0',
    visible: true,
    isInternal: false
  },
  maxilla: {
    name: 'Upper Jaw Bone (Maxilla Only / فک بالا)',
    desc: 'Strictly maxillary alveolar bone (White)',
    color: '#FFFFFF',
    visible: false,
    isInternal: false
  },
  mandible: {
    name: 'Lower Jaw Bone (Mandible / فک پایین)',
    desc: 'Mandibular body, ramus & lower alveolar sockets (White)',
    color: '#FFFFFF',
    visible: false,
    isInternal: false
  },
  nerve_upper: {
    name: 'Upper Jaw Nerves (اعصاب فک بالا)',
    desc: 'Superior alveolar & maxillary nerve branches (Yellow)',
    color: '#FFD600',
    visible: false,
    isInternal: true
  },
  nerve_lower: {
    name: 'Lower Jaw Nerves (اعصاب فک پایین)',
    desc: 'Inferior alveolar, mandibular & mental nerves (Yellow)',
    color: '#FFC400',
    visible: false,
    isInternal: true
  },
  pulp: {
    name: 'Dental Nerves & Pulp (اعصاب دندان‌ها)',
    desc: 'Internal tooth pulp chambers & root canal nerves (Red)',
    color: '#FF1744',
    visible: true,
    isInternal: true
  },
  vessel_upper: {
    name: 'Upper Jaw Blood Vessels (رگ‌های فک بالا)',
    desc: 'Superior alveolar & maxillary arteries and veins',
    color: '#E91E63',
    visible: false,
    isInternal: true
  },
  vessel_lower: {
    name: 'Lower Jaw Blood Vessels (رگ‌های فک پایین)',
    desc: 'Inferior alveolar & mandibular arteries and veins',
    color: '#2979FF',
    visible: false,
    isInternal: true
  },
  skull: {
    name: 'Full Skull & Cranial Bones (کل جمجمه)',
    desc: 'Complete cranium, nasal, zygomatic & masticatory context',
    color: '#EAECEF',
    visible: false,
    isInternal: false
  }
};

// Aliases for internal or legacy references
Object.defineProperties(ANATOMICAL_TISSUES, {
  dentin: {
    get() { return { name: 'Dentin', visible: ANATOMICAL_TISSUES.enamel.visible, color: '#EAD7B7' }; },
    enumerable: false
  },
  nerve: {
    get() { return ANATOMICAL_TISSUES.nerve_upper; },
    enumerable: false
  },
  artery: {
    get() { return ANATOMICAL_TISSUES.vessel_upper; },
    enumerable: false
  },
  vein: {
    get() { return ANATOMICAL_TISSUES.vessel_lower; },
    enumerable: false
  },
  muscle: {
    get() { return ANATOMICAL_TISSUES.skull; },
    enumerable: false
  }
});

export function applyDissectionPreset(level, appState) {
  if (level === 0) {
    ANATOMICAL_TISSUES.gums.visible = true;
    ANATOMICAL_TISSUES.enamel.visible = true;
    ANATOMICAL_TISSUES.pulp.visible = true;
    ANATOMICAL_TISSUES.maxilla.visible = false;
    ANATOMICAL_TISSUES.mandible.visible = false;
    ANATOMICAL_TISSUES.nerve_upper.visible = false;
    ANATOMICAL_TISSUES.nerve_lower.visible = false;
    ANATOMICAL_TISSUES.vessel_upper.visible = false;
    ANATOMICAL_TISSUES.vessel_lower.visible = false;
    ANATOMICAL_TISSUES.skull.visible = false;
    appState.isGhostMode = false;
  } else if (level === 1) {
    ANATOMICAL_TISSUES.gums.visible = true;
    ANATOMICAL_TISSUES.enamel.visible = true;
    ANATOMICAL_TISSUES.pulp.visible = true;
    ANATOMICAL_TISSUES.maxilla.visible = true;
    ANATOMICAL_TISSUES.mandible.visible = true;
    ANATOMICAL_TISSUES.nerve_upper.visible = false;
    ANATOMICAL_TISSUES.nerve_lower.visible = false;
    ANATOMICAL_TISSUES.vessel_upper.visible = false;
    ANATOMICAL_TISSUES.vessel_lower.visible = false;
    ANATOMICAL_TISSUES.skull.visible = false;
    appState.isGhostMode = false;
  } else if (level === 2) {
    ANATOMICAL_TISSUES.gums.visible = false;
    ANATOMICAL_TISSUES.enamel.visible = true;
    ANATOMICAL_TISSUES.pulp.visible = true;
    ANATOMICAL_TISSUES.maxilla.visible = true;
    ANATOMICAL_TISSUES.mandible.visible = true;
    ANATOMICAL_TISSUES.nerve_upper.visible = true;
    ANATOMICAL_TISSUES.nerve_lower.visible = true;
    ANATOMICAL_TISSUES.vessel_upper.visible = true;
    ANATOMICAL_TISSUES.vessel_lower.visible = true;
    ANATOMICAL_TISSUES.skull.visible = false;
    appState.isGhostMode = true;
  } else if (level === 3) {
    Object.values(ANATOMICAL_TISSUES).forEach(t => { if (t) t.visible = true; });
    appState.isGhostMode = false;
  }
}
