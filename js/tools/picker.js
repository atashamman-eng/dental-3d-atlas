/* ==========================================================================
   FDI 32-Tooth Clinical Endodontic Database (All 4 Quadrants Ordered 1 -> 8)
   ========================================================================== */

export const QUADRANT_TEETH = {
  q1: [11, 12, 13, 14, 15, 16, 17, 18],
  q2: [21, 22, 23, 24, 25, 26, 27, 28],
  q3: [31, 32, 33, 34, 35, 36, 37, 38],
  q4: [41, 42, 43, 44, 45, 46, 47, 48]
};

export const FDI_QUADRANTS = QUADRANT_TEETH;
export const TEETH_QUADRANTS = QUADRANT_TEETH;
export const QUADRANTS = QUADRANT_TEETH;
export const QUADRANT_LISTS = QUADRANT_TEETH;

export const ALL_FDI_LIST = [
  11, 12, 13, 14, 15, 16, 17, 18,
  21, 22, 23, 24, 25, 26, 27, 28,
  31, 32, 33, 34, 35, 36, 37, 38,
  41, 42, 43, 44, 45, 46, 47, 48
];

export const ALL_FDI_TEETH = ALL_FDI_LIST;
export const ALL_FDI_CODES = ALL_FDI_LIST;
export const FDI_LIST = ALL_FDI_LIST;
export const FDI_NUMBERS = ALL_FDI_LIST;

export const UPPER_FDI_LIST = [11, 12, 13, 14, 15, 16, 17, 18, 21, 22, 23, 24, 25, 26, 27, 28];
export const LOWER_FDI_LIST = [31, 32, 33, 34, 35, 36, 37, 38, 41, 42, 43, 44, 45, 46, 47, 48];

export const TOOTH_CLINICAL_DB = {
  // Quadrant 1: Maxillary Right (11 - 18)
  11: { name: 'Maxillary Right Central Incisor', roots: '1 Root', canals: '1 Canal', length: '23.5 mm', avgLength: '23.5 mm', len: '23.5 mm' },
  12: { name: 'Maxillary Right Lateral Incisor', roots: '1 Root', canals: '1 Canal', length: '22.0 mm', avgLength: '22.0 mm', len: '22.0 mm' },
  13: { name: 'Maxillary Right Canine', roots: '1 Root', canals: '1 Canal', length: '26.5 mm', avgLength: '26.5 mm', len: '26.5 mm' },
  14: { name: 'Maxillary Right 1st Premolar', roots: '2 Roots (Buccal/Palatal)', canals: '2 Canals', length: '21.0 mm', avgLength: '21.0 mm', len: '21.0 mm' },
  15: { name: 'Maxillary Right 2nd Premolar', roots: '1 Root', canals: '1–2 Canals', length: '21.5 mm', avgLength: '21.5 mm', len: '21.5 mm' },
  16: { name: 'Maxillary Right 1st Molar', roots: '3 Roots (MB/DB/P)', canals: '3–4 Canals (MB2)', length: '21.0 mm', avgLength: '21.0 mm', len: '21.0 mm' },
  17: { name: 'Maxillary Right 2nd Molar', roots: '3 Roots (MB/DB/P)', canals: '3–4 Canals', length: '20.0 mm', avgLength: '20.0 mm', len: '20.0 mm' },
  18: { name: 'Maxillary Right 3rd Molar', roots: '1–3 Roots (Fused)', canals: '1–4 Canals', length: '17.5 mm', avgLength: '17.5 mm', len: '17.5 mm' },

  // Quadrant 2: Maxillary Left (21 - 28)
  21: { name: 'Maxillary Left Central Incisor', roots: '1 Root', canals: '1 Canal', length: '23.5 mm', avgLength: '23.5 mm', len: '23.5 mm' },
  22: { name: 'Maxillary Left Lateral Incisor', roots: '1 Root', canals: '1 Canal', length: '22.0 mm', avgLength: '22.0 mm', len: '22.0 mm' },
  23: { name: 'Maxillary Left Canine', roots: '1 Root', canals: '1 Canal', length: '26.5 mm', avgLength: '26.5 mm', len: '26.5 mm' },
  24: { name: 'Maxillary Left 1st Premolar', roots: '2 Roots (Buccal/Palatal)', canals: '2 Canals', length: '21.0 mm', avgLength: '21.0 mm', len: '21.0 mm' },
  25: { name: 'Maxillary Left 2nd Premolar', roots: '1 Root', canals: '1–2 Canals', length: '21.5 mm', avgLength: '21.5 mm', len: '21.5 mm' },
  26: { name: 'Maxillary Left 1st Molar', roots: '3 Roots (MB/DB/P)', canals: '3–4 Canals (MB2)', length: '21.0 mm', avgLength: '21.0 mm', len: '21.0 mm' },
  27: { name: 'Maxillary Left 2nd Molar', roots: '3 Roots (MB/DB/P)', canals: '3–4 Canals', length: '20.0 mm', avgLength: '20.0 mm', len: '20.0 mm' },
  28: { name: 'Maxillary Left 3rd Molar', roots: '1–3 Roots (Fused)', canals: '1–4 Canals', length: '17.5 mm', avgLength: '17.5 mm', len: '17.5 mm' },

  // Quadrant 3: Mandibular Left (31 - 38)
  31: { name: 'Mandibular Left Central Incisor', roots: '1 Root', canals: '1–2 Canals', length: '21.0 mm', avgLength: '21.0 mm', len: '21.0 mm' },
  32: { name: 'Mandibular Left Lateral Incisor', roots: '1 Root', canals: '1–2 Canals', length: '22.0 mm', avgLength: '22.0 mm', len: '22.0 mm' },
  33: { name: 'Mandibular Left Canine', roots: '1 Root', canals: '1 Canal', length: '25.5 mm', avgLength: '25.5 mm', len: '25.5 mm' },
  34: { name: 'Mandibular Left 1st Premolar', roots: '1 Root', canals: '1–2 Canals', length: '21.5 mm', avgLength: '21.5 mm', len: '21.5 mm' },
  35: { name: 'Mandibular Left 2nd Premolar', roots: '1 Root', canals: '1 Canal', length: '22.0 mm', avgLength: '22.0 mm', len: '22.0 mm' },
  36: { name: 'Mandibular Left 1st Molar', roots: '2 Roots (Mesial/Distal)', canals: '3–4 Canals', length: '21.0 mm', avgLength: '21.0 mm', len: '21.0 mm' },
  37: { name: 'Mandibular Left 2nd Molar', roots: '2 Roots (Mesial/Distal)', canals: '3 Canals', length: '20.0 mm', avgLength: '20.0 mm', len: '20.0 mm' },
  38: { name: 'Mandibular Left 3rd Molar', roots: '1–2 Roots', canals: '1–3 Canals', length: '18.0 mm', avgLength: '18.0 mm', len: '18.0 mm' },

  // Quadrant 4: Mandibular Right (41 - 48)
  41: { name: 'Mandibular Right Central Incisor', roots: '1 Root', canals: '1–2 Canals', length: '21.0 mm', avgLength: '21.0 mm', len: '21.0 mm' },
  42: { name: 'Mandibular Right Lateral Incisor', roots: '1 Root', canals: '1–2 Canals', length: '22.0 mm', avgLength: '22.0 mm', len: '22.0 mm' },
  43: { name: 'Mandibular Right Canine', roots: '1 Root', canals: '1 Canal', length: '25.5 mm', avgLength: '25.5 mm', len: '25.5 mm' },
  44: { name: 'Mandibular Right 1st Premolar', roots: '1 Root', canals: '1–2 Canals', length: '21.5 mm', avgLength: '21.5 mm', len: '21.5 mm' },
  45: { name: 'Mandibular Right 2nd Premolar', roots: '1 Root', canals: '1 Canal', length: '22.0 mm', avgLength: '22.0 mm', len: '22.0 mm' },
  46: { name: 'Mandibular Right 1st Molar', roots: '2 Roots (Mesial/Distal)', canals: '3–4 Canals', length: '21.0 mm', avgLength: '21.0 mm', len: '21.0 mm' },
  47: { name: 'Mandibular Right 2nd Molar', roots: '2 Roots (Mesial/Distal)', canals: '3 Canals', length: '20.0 mm', avgLength: '20.0 mm', len: '20.0 mm' },
  48: { name: 'Mandibular Right 3rd Molar', roots: '1–2 Roots', canals: '1–3 Canals', length: '18.0 mm', avgLength: '18.0 mm', len: '18.0 mm' }
};

export const TEETH_DB = TOOTH_CLINICAL_DB;
export const TEETH_CLINICAL_DB = TOOTH_CLINICAL_DB;
export const FDI_TEETH_DB = TOOTH_CLINICAL_DB;
export const TOOTH_DB = TOOTH_CLINICAL_DB;
export const CLINICAL_TOOTH_DB = TOOTH_CLINICAL_DB;

export function getToothClinicalData(fdi) {
  const code = Number(fdi);
  return TOOTH_CLINICAL_DB[code] || {
    name: `Tooth ${code}`,
    roots: 'Standard Root Anatomy',
    canals: 'Standard Canal System',
    length: '21.0 mm',
    avgLength: '21.0 mm',
    len: '21.0 mm'
  };
}

export const getToothInfo = getToothClinicalData;
export const getToothMeta = getToothClinicalData;
export const getToothData = getToothClinicalData;

export default TOOTH_CLINICAL_DB;
