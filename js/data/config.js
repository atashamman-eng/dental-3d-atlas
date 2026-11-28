/* ==========================================================================
   Configuration Constants, CDN Sources & Centralized Application State
   ========================================================================== */

export const MODEL_SOURCES = [
  'https://cdn.jsdelivr.net/gh/Yoosseph/dental-scope@main/public/models',
  'https://dental-scope.com/models',
  './models',
  'https://raw.githubusercontent.com/Yoosseph/dental-scope/main/public/models'
];

export const DRACO_DECODER_PATH = 'https://www.gstatic.com/draco/versioned/decoders/1.5.6/';

export const RENDER_CONFIG = {
  bgColor: 0x0b0f17,
  cameraFov: 42,
  cameraNear: 0.01,
  cameraFar: 2000,
  maxPixelRatio: 2,
  dampingFactor: 0.06,
  toneMappingExposure: 1.08
};

export const APP_STATE = {
  preferredBase: null,
  currentViewMode: 'full', // 'full' | 'upper' | 'lower' | 'tooth'
  activeFdiTooth: null,
  selectedJawFdi: null,

  isGhostMode: false,
  isFdiLabelsActive: false,
  areMusclesLoaded: false,

  occlusalPlaneY: 0,
  baseCameraDistance: 50,

  isSectionActive: false,
  sectionAxis: 'y', // 'x' | 'y' | 'z'
  sectionFlip: 1,
  sectionPercent: 100,

  explodeFactor: 0,

  currentRoot: null,
  cachedJawGroup: null,
  cachedMuscleGroup: null,
  cachedTeeth: {},
  manifestMap: {},
  fdiToothAnchors: {},
  fdiBadgeElements: {}
};
