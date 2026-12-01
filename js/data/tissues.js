/* ==========================================================================
   Anatomical Tissue Definitions, Scientific Histology Colors & Presets
   ========================================================================== */

export const ANATOMICAL_TISSUES = {
  gums: {
    name: 'Gingiva (Gums / لثه‌ها)',
    desc: 'Healthy vascularized coral-pink mucosa (Default ON)',
    color: '#F47B96',
    visible: true,
    isInternal: false
  },
  enamel: {
    name: 'Teeth (Enamel & Root Dentin / دندان‌ها)',
    desc: 'Pearly white enamel crowns (#FAF8F0) & warm yellowish-ivory roots (#E6CF9E)',
    color: '#FAF8F0',
    visible: true,
    isInternal: false
  },
  maxilla: {
    name: 'Upper Jaw Bone (Maxilla / استخوان فک بالا)',
    desc: 'Cortical maxillary alveolar bone (Scientific Bone Buff #EAE3D2)',
    color: '#EAE3D2',
    visible: false,
    isInternal: false
  },
  mandible: {
    name: 'Lower Jaw Bone (Mandible / استخوان فک پایین)',
    desc: 'Cortical mandibular bone & alveolar sockets (#EAE3D2)',
    color: '#EAE3D2',
    visible: false,
    isInternal: false
  },
  nerve_upper: {
    name: 'Upper Jaw Nerves (اعصاب فک بالا)',
    desc: 'Superior alveolar & maxillary nerve plexus (Yellow)',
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
    name: 'Dental Pulp & Canals (پالپ و عصب دندان‌ها)',
    desc: 'Internal pulp chambers & root canal nerves (Crimson Red)',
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
    name: 'Full Skull & Cranial Bones (استخوان جمجمه)',
    desc: 'Complete cranium, zygomatic & nasal bone context (#E4DDD0)',
    color: '#E4DDD0',
    visible: false,
    isInternal: false
  }
};

Object.defineProperties(ANATOMICAL_TISSUES, {
  dentin: {
    get() { return { name: 'Dentin & Cementum', visible: ANATOMICAL_TISSUES.enamel.visible, color: '#E6CF9E' }; },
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
