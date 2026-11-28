/* ==========================================================================
   FDI Tooth Quadrants & Clinical Endodontic Reference Database (Teeth 11–48)
   ========================================================================== */

export const FDI_QUADRANTS = {
  q1: [18, 17, 16, 15, 14, 13, 12, 11],
  q2: [21, 22, 23, 24, 25, 26, 27, 28],
  q3: [31, 32, 33, 34, 35, 36, 37, 38],
  q4: [48, 47, 46, 45, 44, 43, 42, 41]
};

export const ALL_FDI_LIST = [
  ...FDI_QUADRANTS.q1,
  ...FDI_QUADRANTS.q2,
  ...FDI_QUADRANTS.q3,
  ...FDI_QUADRANTS.q4
];

export const TOOTH_CLINICAL_DB = {
  11: { name: 'Maxillary Right Central Incisor', roots: '1 Root', canals: '1 Canal', len: '23.5 mm' },
  12: { name: 'Maxillary Right Lateral Incisor', roots: '1 Root', canals: '1 Canal', len: '22.0 mm' },
  13: { name: 'Maxillary Right Canine', roots: '1 Root', canals: '1 Canal', len: '26.5 mm' },
  14: { name: 'Maxillary Right 1st Premolar', roots: '2 Roots (B/P)', canals: '2 Canals', len: '21.0 mm' },
  15: { name: 'Maxillary Right 2nd Premolar', roots: '1 Root', canals: '1–2 Canals', len: '21.5 mm' },
  16: { name: 'Maxillary Right 1st Molar', roots: '3 Roots (MB/DB/P)', canals: '3–4 Canals (MB2)', len: '21.0 mm' },
  17: { name: 'Maxillary Right 2nd Molar', roots: '3 Roots (MB/DB/P)', canals: '3–4 Canals', len: '20.0 mm' },
  18: { name: 'Maxillary Right 3rd Molar', roots: '1–3 Roots (Fused)', canals: '1–4 Canals', len: '17.5 mm' },

  21: { name: 'Maxillary Left Central Incisor', roots: '1 Root', canals: '1 Canal', len: '23.5 mm' },
  22: { name: 'Maxillary Left Lateral Incisor', roots: '1 Root', canals: '1 Canal', len: '22.0 mm' },
  23: { name: 'Maxillary Left Canine', roots: '1 Root', canals: '1 Canal', len: '26.5 mm' },
  24: { name: 'Maxillary Left 1st Premolar', roots: '2 Roots (B/P)', canals: '2 Canals', len: '21.0 mm' },
  25: { name: 'Maxillary Left 2nd Premolar', roots: '1 Root', canals: '1–2 Canals', len: '21.5 mm' },
  26: { name: 'Maxillary Left 1st Molar', roots: '3 Roots (MB/DB/P)', canals: '3–4 Canals (MB2)', len: '21.0 mm' },
  27: { name: 'Maxillary Left 2nd Molar', roots: '3 Roots (MB/DB/P)', canals: '3–4 Canals', len: '20.0 mm' },
  28: { name: 'Maxillary Left 3rd Molar', roots: '1–3 Roots (Fused)', canals: '1–4 Canals', len: '17.5 mm' },

  31: { name: 'Mandibular Left Central Incisor', roots: '1 Root', canals: '1–2 Canals', len: '21.0 mm' },
  32: { name: 'Mandibular Left Lateral Incisor', roots: '1 Root', canals: '1–2 Canals', len: '22.0 mm' },
  33: { name: 'Mandibular Left Canine', roots: '1 Root', canals: '1 Canal', len: '25.5 mm' },
  34: { name: 'Mandibular Left 1st Premolar', roots: '1 Root', canals: '1–2 Canals', len: '21.5 mm' },
  35: { name: 'Mandibular Left 2nd Premolar', roots: '1 Root', canals: '1 Canal', len: '22.0 mm' },
  36: { name: 'Mandibular Left 1st Molar', roots: '2 Roots (M/D)', canals: '3–4 Canals (MB/ML/D)', len: '21.0 mm' },
  37: { name: 'Mandibular Left 2nd Molar', roots: '2 Roots (M/D)', canals: '3 Canals (or C-Shaped)', len: '20.0 mm' },
  38: { name: 'Mandibular Left 3rd Molar', roots: '1–2 Roots', canals: '2–3 Canals', len: '18.5 mm' },

  41: { name: 'Mandibular Right Central Incisor', roots: '1 Root', canals: '1–2 Canals', len: '21.0 mm' },
  42: { name: 'Mandibular Right Lateral Incisor', roots: '1 Root', canals: '1–2 Canals', len: '22.0 mm' },
  43: { name: 'Mandibular Right Canine', roots: '1 Root', canals: '1 Canal', len: '25.5 mm' },
  44: { name: 'Mandibular Right 1st Premolar', roots: '1 Root', canals: '1–2 Canals', len: '21.5 mm' },
  45: { name: 'Mandibular Right 2nd Premolar', roots: '1 Root', canals: '1 Canal', len: '22.0 mm' },
  46: { name: 'Mandibular Right 1st Molar', roots: '2 Roots (M/D)', canals: '3–4 Canals (MB/ML/D)', len: '21.0 mm' },
  47: { name: 'Mandibular Right 2nd Molar', roots: '2 Roots (M/D)', canals: '3 Canals (or C-Shaped)', len: '20.0 mm' },
  48: { name: 'Mandibular Right 3rd Molar', roots: '1–2 Roots', canals: '2–3 Canals', len: '18.5 mm' }
};

export function isUpperFdi(fdi) {
  const code = Number(fdi);
  return code >= 11 && code <= 28;
}

export function getToothClinicalInfo(fdi) {
  return TOOTH_CLINICAL_DB[Number(fdi)] || null;
}
