export type GraphicsPreset = 'Eco' | 'Balanced' | 'HighFidelity' | 'Cinematic' | 'Ultra';

export type GraphicsAoMode = 'off' | 'light' | 'gtao';
export type GraphicsShadowQuality = 'off' | 'contact' | 'soft1024' | 'soft2048';
export type GraphicsPmremQuality = 'eco' | 'standard' | 'high';
export type GraphicsLightTier = 'eco' | 'standard' | 'full';
export type GraphicsTextureResolution = 256 | 512 | 1024 | 2048;

export interface GraphicsConfig {
  // 1. Anti-Aliasing & Resolution Scaling
  msaaSamples: 0 | 2 | 4 | 8 | 16;
  fxaaEnabled: boolean;
  targetDpr: 1.0 | 1.15 | 1.25 | 'auto';
  renderScale: 0.75 | 0.85 | 0.95 | 1.0 | 1.15 | 1.25;

  // 2. PBR Textures & Studio Environment
  textureResolution: GraphicsTextureResolution;
  anisotropy: 1 | 2 | 4 | 8 | 16;
  trilinearFiltering: boolean;
  pmremQuality: GraphicsPmremQuality;
  envMapIntensity: number; // 50..150 (%)

  // 3. Post-Processing, Shadows & Lighting
  bloomEnabled: boolean;
  bloomStrength: number; // 50..150 (%)
  bloomRadius: number; // 0.2..0.8
  bloomThreshold: number; // 0.35..0.85
  bloomResolutionScale: 0.35 | 0.5 | 0.65 | 0.8 | 1.0;
  aoMode: GraphicsAoMode;
  shadowQuality: GraphicsShadowQuality;
  volumetricRays: boolean;
  colorGrading: boolean;
  vignetteStrength: number; // 0..0.35
  dofEnabled: boolean; // False in permanent presets; enabled only in Showcase override
  colorBufferPrecision: 'halfFloat' | 'unsignedByte';
  dynamicPointLights: GraphicsLightTier;

  // 4. Shaders, Physics & Particles
  glslPlasmaShader: boolean;
  sphericalHarmonics: boolean;
  springPhysics: boolean;
  shockwavesEnabled: boolean;
  spatialAudioBands: boolean;
  particleDensity: 0 | 25 | 50 | 60 | 100;
}

export const GRAPHICS_STORAGE_KEYS = {
  presetV10: 'arc_graphics_preset_v10',
  configV10: 'arc_graphics_config_v10',
  userSelectedV10: 'arc_graphics_user_selected_v10',
  legacyConfigV9: 'arc_graphics_config_v9',
} as const;

export const GRAPHICS_PRESET_ORDER: readonly GraphicsPreset[] = [
  'Eco',
  'Balanced',
  'HighFidelity',
  'Cinematic',
  'Ultra',
] as const;

export const GRAPHICS_PRESETS: Record<GraphicsPreset, GraphicsConfig> = {
  Eco: {
    msaaSamples: 0,
    fxaaEnabled: true,
    targetDpr: 1.0,
    renderScale: 0.85,
    textureResolution: 512,
    anisotropy: 2,
    trilinearFiltering: false,
    pmremQuality: 'eco',
    envMapIntensity: 85,
    bloomEnabled: true,
    bloomStrength: 80,
    bloomRadius: 0.35,
    bloomThreshold: 0.62,
    bloomResolutionScale: 0.35,
    aoMode: 'off',
    shadowQuality: 'off',
    volumetricRays: false,
    colorGrading: false,
    vignetteStrength: 0,
    dofEnabled: false,
    colorBufferPrecision: 'unsignedByte',
    dynamicPointLights: 'eco',
    glslPlasmaShader: false,
    sphericalHarmonics: false,
    springPhysics: true,
    shockwavesEnabled: false,
    spatialAudioBands: true,
    particleDensity: 25,
  },
  Balanced: {
    msaaSamples: 2,
    fxaaEnabled: false,
    targetDpr: 'auto',
    renderScale: 1.0,
    textureResolution: 1024,
    anisotropy: 8,
    trilinearFiltering: true,
    pmremQuality: 'standard',
    envMapIntensity: 105,
    bloomEnabled: true,
    bloomStrength: 100,
    bloomRadius: 0.44,
    bloomThreshold: 0.56,
    bloomResolutionScale: 0.5,
    aoMode: 'light',
    shadowQuality: 'contact',
    volumetricRays: false,
    colorGrading: true,
    vignetteStrength: 0.12,
    dofEnabled: false,
    colorBufferPrecision: 'halfFloat',
    dynamicPointLights: 'standard',
    glslPlasmaShader: true,
    sphericalHarmonics: false,
    springPhysics: true,
    shockwavesEnabled: true,
    spatialAudioBands: true,
    particleDensity: 60,
  },
  HighFidelity: {
    msaaSamples: 4,
    fxaaEnabled: false,
    targetDpr: 1.15,
    renderScale: 1.0,
    textureResolution: 1024,
    anisotropy: 8,
    trilinearFiltering: true,
    pmremQuality: 'high',
    envMapIntensity: 115,
    bloomEnabled: true,
    bloomStrength: 108,
    bloomRadius: 0.48,
    bloomThreshold: 0.54,
    bloomResolutionScale: 0.65,
    aoMode: 'gtao',
    shadowQuality: 'soft1024',
    volumetricRays: true,
    colorGrading: true,
    vignetteStrength: 0.15,
    dofEnabled: false,
    colorBufferPrecision: 'halfFloat',
    dynamicPointLights: 'standard',
    glslPlasmaShader: true,
    sphericalHarmonics: true,
    springPhysics: true,
    shockwavesEnabled: true,
    spatialAudioBands: true,
    particleDensity: 100,
  },
  Cinematic: {
    msaaSamples: 8,
    fxaaEnabled: false,
    targetDpr: 1.25,
    renderScale: 1.0,
    textureResolution: 2048,
    anisotropy: 16,
    trilinearFiltering: true,
    pmremQuality: 'high',
    envMapIntensity: 122,
    bloomEnabled: true,
    bloomStrength: 116,
    bloomRadius: 0.52,
    bloomThreshold: 0.52,
    bloomResolutionScale: 0.8,
    aoMode: 'gtao',
    shadowQuality: 'soft1024',
    volumetricRays: true,
    colorGrading: true,
    vignetteStrength: 0.18,
    dofEnabled: false,
    colorBufferPrecision: 'halfFloat',
    dynamicPointLights: 'full',
    glslPlasmaShader: true,
    sphericalHarmonics: true,
    springPhysics: true,
    shockwavesEnabled: true,
    spatialAudioBands: true,
    particleDensity: 100,
  },
  Ultra: {
    msaaSamples: 16,
    fxaaEnabled: false,
    targetDpr: 'auto',
    renderScale: 1.15,
    textureResolution: 2048,
    anisotropy: 16,
    trilinearFiltering: true,
    pmremQuality: 'high',
    envMapIntensity: 128,
    bloomEnabled: true,
    bloomStrength: 124,
    bloomRadius: 0.56,
    bloomThreshold: 0.5,
    bloomResolutionScale: 1.0,
    aoMode: 'gtao',
    shadowQuality: 'soft2048',
    volumetricRays: true,
    colorGrading: true,
    vignetteStrength: 0.2,
    dofEnabled: false,
    colorBufferPrecision: 'halfFloat',
    dynamicPointLights: 'full',
    glslPlasmaShader: true,
    sphericalHarmonics: true,
    springPhysics: true,
    shockwavesEnabled: true,
    spatialAudioBands: true,
    particleDensity: 100,
  },
};

/**
 * Exact pre-ARC-067 v10 factory preset definitions for Eco, Balanced, and Cinematic.
 * Used during storage load to upgrade unmodified old v10/v9 factory configs to the new ARC-067 defaults
 * while preserving user-modified configurations untouched.
 */
export const LEGACY_V10_FACTORY_PRESETS: Readonly<Record<'Eco' | 'Balanced' | 'Cinematic', GraphicsConfig>> = {
  Eco: { ...GRAPHICS_PRESETS.Eco, envMapIntensity: 75, bloomStrength: 75 },
  Balanced: { ...GRAPHICS_PRESETS.Balanced, envMapIntensity: 100, bloomRadius: 0.45 },
  Cinematic: {
    ...GRAPHICS_PRESETS.Cinematic,
    msaaSamples: 4,
    fxaaEnabled: true,
    textureResolution: 1024,
    envMapIntensity: 120,
    bloomStrength: 115,
    bloomRadius: 0.55,
    bloomResolutionScale: 0.65,
  },
};

/** Runtime-only temporary Showcase configuration override (never persisted to localStorage). */
export const SHOWCASE_CONFIG_OVERRIDE: Readonly<GraphicsConfig> = Object.freeze({
  msaaSamples: 16,
  fxaaEnabled: false,
  targetDpr: 'auto',
  renderScale: 1.15,
  textureResolution: 2048,
  anisotropy: 16,
  trilinearFiltering: true,
  pmremQuality: 'high',
  envMapIntensity: 135,
  bloomEnabled: true,
  bloomStrength: 130,
  bloomRadius: 0.6,
  bloomThreshold: 0.48,
  bloomResolutionScale: 1.0,
  aoMode: 'gtao',
  shadowQuality: 'soft2048',
  volumetricRays: true,
  colorGrading: true,
  vignetteStrength: 0.22,
  dofEnabled: true,
  colorBufferPrecision: 'halfFloat',
  dynamicPointLights: 'full',
  glslPlasmaShader: true,
  sphericalHarmonics: true,
  springPhysics: true,
  shockwavesEnabled: true,
  spatialAudioBands: true,
  particleDensity: 100,
});

export interface GraphicsPresetMetadata {
  id: GraphicsPreset;
  code: string;
  titleRu: string;
  purposeRu: string;
  visualHighlightsRu: string;
  performanceLevelRu: string;
  specsRu: string;
  level: 1 | 2 | 3 | 4 | 5;
}

export const GRAPHICS_PRESET_META: Record<GraphicsPreset, GraphicsPresetMetadata> = {
  Eco: {
    id: 'Eco',
    code: 'ECO',
    titleRu: 'Экономичный',
    purposeRu: 'Ноутбуки, встроенная графика, тихий фоновый режим',
    visualHighlightsRu: 'Чистый промышленный PBR-контур, студийный свет, чёткий логотип A.R.C. без тяжёлых проходов',
    performanceLevelRu: 'Минимальная нагрузка · 60 FPS приоритет',
    specsRu: 'FXAA · Scale 85% · Tex 512 · AO Выкл · Тени Выкл',
    level: 1,
  },
  Balanced: {
    id: 'Balanced',
    code: 'BALANCED',
    titleRu: 'Сбалансированный',
    purposeRu: 'Основной повседневный режим для постоянной работы помощника',
    visualHighlightsRu: 'Полный PBR-набор, студийный PMREM, MSAA 2x, 16-bit HDR, лёгкий AO и контактная глубина',
    performanceLevelRu: 'Оптимальный баланс · Стабильные 60 FPS',
    specsRu: 'MSAA 2x · Scale 100% · Tex 1024 · Light AO · HDR',
    level: 2,
  },
  HighFidelity: {
    id: 'HighFidelity',
    code: 'HIGH FIDELITY',
    titleRu: 'Высокая чёткость',
    purposeRu: 'Современные GPU среднего и высокого класса с акцентом на детализацию металла',
    visualHighlightsRu: 'HD PMREM, мягкие тени 1024, GTAO, объёмные лучи, MSAA 4x и сфокусированный HDR-контур',
    performanceLevelRu: 'Повышенная нагрузка · Дискретные GPU',
    specsRu: 'MSAA 4x · DPR 1.15x · Tex 1024 · GTAO · Тени 1024',
    level: 3,
  },
  Cinematic: {
    id: 'Cinematic',
    code: 'CINEMATIC',
    titleRu: 'Кинематографичный',
    purposeRu: 'Производительные дискретные GPU, глубокий красный свет и текстуры 2K',
    visualHighlightsRu: 'Текстуры 2048, анизотропия 16x, MSAA 8x, полный контур красных источников и мягкие тени 1024',
    performanceLevelRu: 'Высокая нагрузка · Мощные дискретные GPU',
    specsRu: 'MSAA 8x · DPR 1.25x · Tex 2048 · GTAO · Полный свет',
    level: 4,
  },
  Ultra: {
    id: 'Ultra',
    code: 'ULTRA',
    titleRu: 'Ультра-эталон',
    purposeRu: 'Флагманские GPU, максимальное постоянное качество без ограничений',
    visualHighlightsRu: 'MSAA 16x (с авто-адаптацией под GPU), суперсэмплинг 115%, тени 2048, Bloom 100% и 2K PBR',
    performanceLevelRu: 'Максимальная постоянная нагрузка · Энтузиаст GPU',
    specsRu: 'MSAA 16x · Scale 115% · Tex 2048 · Тени 2048 · Bloom 1.0x',
    level: 5,
  },
};

export function isValidGraphicsPreset(value: unknown): value is GraphicsPreset {
  return value === 'Eco' || value === 'Balanced' || value === 'HighFidelity' || value === 'Cinematic' || value === 'Ultra';
}

export function resolveValidGraphicsPreset(
  value: unknown,
  fallbackConfig?: Partial<GraphicsConfig> | Partial<Record<string, unknown>> | null
): GraphicsPreset {
  if (isValidGraphicsPreset(value)) return value;
  if (typeof value === 'string') {
    const mapped = mapLegacyPresetName(value);
    if (isValidGraphicsPreset(mapped)) return mapped;
    if (mapped === 'Custom' && fallbackConfig && typeof fallbackConfig === 'object') {
      return detectClosestPreset(fallbackConfig);
    }
  }
  if (fallbackConfig && typeof fallbackConfig === 'object') return detectClosestPreset(fallbackConfig);
  return 'Balanced';
}

export function cloneGraphicsConfig(config: GraphicsConfig | null | undefined): GraphicsConfig {
  if (!config || typeof config !== 'object') return { ...GRAPHICS_PRESETS.Balanced };
  return { ...config };
}

export function isSameGraphicsConfig(
  a: GraphicsConfig | null | undefined,
  b: GraphicsConfig | null | undefined
): boolean {
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object') return false;
  const keys = Object.keys(GRAPHICS_PRESETS.Balanced) as Array<keyof GraphicsConfig>;
  return keys.every((k) => {
    const va = a[k];
    const vb = b[k];
    return typeof va === 'number' && typeof vb === 'number' ? Math.abs(va - vb) < 0.001 : va === vb;
  });
}

export function isExactLegacyFactoryConfig(
  preset: GraphicsPreset,
  rawConfig: Partial<Record<string, unknown>> | null | undefined
): boolean {
  if (!rawConfig || typeof rawConfig !== 'object') return false;
  if (preset !== 'Eco' && preset !== 'Balanced' && preset !== 'Cinematic') return false;
  return isSameGraphicsConfig(normalizeGraphicsConfig(rawConfig, preset), LEGACY_V10_FACTORY_PRESETS[preset]);
}

export function isPresetModified(
  preset: GraphicsPreset | string | null | undefined,
  config: GraphicsConfig | null | undefined
): boolean {
  const safePreset = resolveValidGraphicsPreset(preset, config);
  if (!config || typeof config !== 'object') return false;
  return !isSameGraphicsConfig(config, GRAPHICS_PRESETS[safePreset]);
}

export function normalizeGraphicsConfig(
  rawInput: Partial<GraphicsConfig> | Partial<Record<string, unknown>> | null | undefined,
  basePreset: GraphicsPreset = 'Balanced'
): GraphicsConfig {
  const safeBasePreset: GraphicsPreset = isValidGraphicsPreset(basePreset) ? basePreset : 'Balanced';
  const base = cloneGraphicsConfig(GRAPHICS_PRESETS[safeBasePreset]);
  if (!rawInput || typeof rawInput !== 'object') return base;
  const raw = rawInput as Partial<Record<string, unknown>>;

  const num = (v: unknown, fallback: number, min: number, max: number): number =>
    typeof v === 'number' && Number.isFinite(v) ? Math.min(max, Math.max(min, v)) : fallback;

  if (raw.msaaSamples === 0 || raw.msaaSamples === 2 || raw.msaaSamples === 4 || raw.msaaSamples === 8 || raw.msaaSamples === 16) {
    base.msaaSamples = raw.msaaSamples;
  } else if (typeof raw.msaaSamples === 'number' && Number.isFinite(raw.msaaSamples)) {
    if (raw.msaaSamples <= 0) base.msaaSamples = 0;
    else if (raw.msaaSamples <= 2) base.msaaSamples = 2;
    else if (raw.msaaSamples <= 4) base.msaaSamples = 4;
    else if (raw.msaaSamples <= 8) base.msaaSamples = 8;
    else base.msaaSamples = 16;
  }

  if (typeof raw.fxaaEnabled === 'boolean') base.fxaaEnabled = raw.fxaaEnabled;

  if (raw.targetDpr === 'auto' || raw.targetDpr === 1.0 || raw.targetDpr === 1.15 || raw.targetDpr === 1.25) {
    base.targetDpr = raw.targetDpr;
  } else if (typeof raw.targetDpr === 'number' && raw.targetDpr > 1.25) {
    base.targetDpr = 1.25;
  }

  if (
    raw.renderScale === 0.75 ||
    raw.renderScale === 0.85 ||
    raw.renderScale === 0.95 ||
    raw.renderScale === 1.0 ||
    raw.renderScale === 1.15 ||
    raw.renderScale === 1.25
  ) {
    base.renderScale = raw.renderScale;
  } else if (typeof raw.renderScale === 'number') {
    if (raw.renderScale <= 0.78) base.renderScale = 0.75;
    else if (raw.renderScale <= 0.9) base.renderScale = 0.85;
    else if (raw.renderScale <= 1.05) base.renderScale = 1.0;
    else if (raw.renderScale <= 1.2) base.renderScale = 1.15;
    else base.renderScale = 1.25;
  }

  if (raw.textureResolution === 256 || raw.textureResolution === 512 || raw.textureResolution === 1024 || raw.textureResolution === 2048) {
    base.textureResolution = raw.textureResolution;
  }

  if (raw.anisotropy === 1 || raw.anisotropy === 2 || raw.anisotropy === 4 || raw.anisotropy === 8 || raw.anisotropy === 16) {
    base.anisotropy = raw.anisotropy;
  }

  if (typeof raw.trilinearFiltering === 'boolean') base.trilinearFiltering = raw.trilinearFiltering;

  if (raw.pmremQuality === 'eco' || raw.pmremQuality === 'standard' || raw.pmremQuality === 'high') {
    base.pmremQuality = raw.pmremQuality;
  } else if (raw.pmremQuality === 'off') {
    base.pmremQuality = 'eco';
  }

  base.envMapIntensity = Math.round(num(raw.envMapIntensity, base.envMapIntensity, 50, 150));

  if (typeof raw.bloomEnabled === 'boolean') base.bloomEnabled = raw.bloomEnabled;
  base.bloomStrength = Math.round(num(raw.bloomStrength, base.bloomStrength, 50, 150));
  base.bloomRadius = Number(num(raw.bloomRadius, base.bloomRadius, 0.2, 0.8).toFixed(2));
  base.bloomThreshold = Number(num(raw.bloomThreshold, base.bloomThreshold, 0.35, 0.85).toFixed(2));

  if (
    raw.bloomResolutionScale === 0.35 ||
    raw.bloomResolutionScale === 0.5 ||
    raw.bloomResolutionScale === 0.65 ||
    raw.bloomResolutionScale === 0.8 ||
    raw.bloomResolutionScale === 1.0
  ) {
    base.bloomResolutionScale = raw.bloomResolutionScale;
  }

  if (raw.aoMode === 'off' || raw.aoMode === 'light' || raw.aoMode === 'gtao') {
    base.aoMode = raw.aoMode;
  }

  if (raw.shadowQuality === 'off' || raw.shadowQuality === 'contact' || raw.shadowQuality === 'soft1024' || raw.shadowQuality === 'soft2048') {
    base.shadowQuality = raw.shadowQuality;
  }

  if (typeof raw.volumetricRays === 'boolean') base.volumetricRays = raw.volumetricRays;
  if (typeof raw.colorGrading === 'boolean') base.colorGrading = raw.colorGrading;
  base.vignetteStrength = Number(num(raw.vignetteStrength, base.vignetteStrength, 0, 0.35).toFixed(2));
  base.dofEnabled = false;

  if (raw.colorBufferPrecision === 'halfFloat' || raw.colorBufferPrecision === 'unsignedByte') {
    base.colorBufferPrecision = raw.colorBufferPrecision;
  }

  if (raw.dynamicPointLights === 'eco' || raw.dynamicPointLights === 'standard' || raw.dynamicPointLights === 'full') {
    base.dynamicPointLights = raw.dynamicPointLights;
  }

  if (typeof raw.glslPlasmaShader === 'boolean') base.glslPlasmaShader = raw.glslPlasmaShader;
  if (typeof raw.sphericalHarmonics === 'boolean') base.sphericalHarmonics = raw.sphericalHarmonics;
  if (typeof raw.springPhysics === 'boolean') base.springPhysics = raw.springPhysics;
  if (typeof raw.shockwavesEnabled === 'boolean') base.shockwavesEnabled = raw.shockwavesEnabled;
  if (typeof raw.spatialAudioBands === 'boolean') base.spatialAudioBands = raw.spatialAudioBands;

  if (raw.particleDensity === 0 || raw.particleDensity === 25 || raw.particleDensity === 50 || raw.particleDensity === 60 || raw.particleDensity === 100) {
    base.particleDensity = raw.particleDensity;
  } else if (typeof raw.particleDensity === 'number') {
    if (raw.particleDensity <= 10) base.particleDensity = 0;
    else if (raw.particleDensity <= 35) base.particleDensity = 25;
    else if (raw.particleDensity <= 55) base.particleDensity = 50;
    else if (raw.particleDensity <= 80) base.particleDensity = 60;
    else base.particleDensity = 100;
  }

  return base;
}

export function detectClosestPreset(
  raw: Partial<GraphicsConfig> | Partial<Record<string, unknown>> | null | undefined
): GraphicsPreset {
  if (!raw || typeof raw !== 'object') return 'Balanced';
  const candidate = normalizeGraphicsConfig(raw, 'Balanced');
  const candidateScore = estimateGpuLoadScore(candidate).percent;

  let best: GraphicsPreset = 'Balanced';
  let bestDist = Number.POSITIVE_INFINITY;

  for (const preset of GRAPHICS_PRESET_ORDER) {
    const presetScore = estimateGpuLoadScore(GRAPHICS_PRESETS[preset]).percent;
    const dist = Math.abs(candidateScore - presetScore);
    if (dist < bestDist) {
      bestDist = dist;
      best = preset;
    }
  }
  return best;
}

export function mapLegacyPresetName(legacyName: string | null | undefined): GraphicsPreset | 'Custom' | null {
  if (!legacyName) return null;
  switch (legacyName) {
    case 'Eco':
    case 'Low':
      return 'Eco';
    case 'Balanced':
    case 'Medium':
      return 'Balanced';
    case 'HighFidelity':
    case 'High Fidelity':
    case 'High':
      return 'HighFidelity';
    case 'Cinematic':
    case 'Ultra':
      return 'Cinematic';
    case 'UltraPlus':
      return 'Ultra';
    case 'Custom':
      return 'Custom';
    default:
      return null;
  }
}

export interface MigratedGraphicsState {
  preset: GraphicsPreset;
  config: GraphicsConfig;
  userSelected: boolean;
  migratedFromLegacy: boolean;
}

export function loadAndMigrateGraphicsStorage(storage?: Pick<Storage, 'getItem' | 'setItem'> | null): MigratedGraphicsState {
  const ls = storage ?? (typeof localStorage !== 'undefined' ? localStorage : null);
  const fallback: MigratedGraphicsState = {
    preset: 'Balanced',
    config: cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced),
    userSelected: false,
    migratedFromLegacy: false,
  };

  if (!ls) return fallback;

  try {
    const v10PresetRaw = ls.getItem(GRAPHICS_STORAGE_KEYS.presetV10);
    const v10ConfigRaw = ls.getItem(GRAPHICS_STORAGE_KEYS.configV10);
    const v10UserSelected = ls.getItem(GRAPHICS_STORAGE_KEYS.userSelectedV10) === 'true';

    if (isValidGraphicsPreset(v10PresetRaw)) {
      let config = cloneGraphicsConfig(GRAPHICS_PRESETS[v10PresetRaw]);
      if (v10ConfigRaw) {
        try {
          const parsedV10 = JSON.parse(v10ConfigRaw);
          if (parsedV10 && typeof parsedV10 === 'object') {
            if (isExactLegacyFactoryConfig(v10PresetRaw, parsedV10)) {
              config = cloneGraphicsConfig(GRAPHICS_PRESETS[v10PresetRaw]);
              try {
                ls.setItem(GRAPHICS_STORAGE_KEYS.configV10, JSON.stringify(config));
              } catch {
                // Ignore storage write error during factory preset refresh
              }
            } else {
              config = normalizeGraphicsConfig(parsedV10, v10PresetRaw);
            }
          }
        } catch {
          config = cloneGraphicsConfig(GRAPHICS_PRESETS[v10PresetRaw]);
        }
      }
      return { preset: v10PresetRaw, config, userSelected: v10UserSelected, migratedFromLegacy: false };
    }

    const legacyPresetRaw =
      ls.getItem('arc_graphics_preset_v9') ||
      ls.getItem('arc_graphics_preset_v8') ||
      ls.getItem('arc_graphics_preset_v7') ||
      ls.getItem('arc_graphics_preset_v6') ||
      ls.getItem('arc_graphics_preset_v5') ||
      ls.getItem('arc_graphics_preset_v4') ||
      ls.getItem('arc_graphics_preset_v3') ||
      ls.getItem('arc_graphics_preset_v2') ||
      ls.getItem('arc_graphics_preset_v1');

    const legacyConfigRaw = ls.getItem(GRAPHICS_STORAGE_KEYS.legacyConfigV9);
    let parsedLegacyConfig: Partial<Record<string, unknown>> | null = null;
    if (legacyConfigRaw) {
      try {
        const parsed = JSON.parse(legacyConfigRaw);
        if (parsed && typeof parsed === 'object') parsedLegacyConfig = parsed;
      } catch {
        parsedLegacyConfig = null;
      }
    }

    const mapped = mapLegacyPresetName(legacyPresetRaw);
    let targetPreset: GraphicsPreset = 'Balanced';
    let targetConfig: GraphicsConfig = cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced);
    let migratedFromLegacy = false;
    let userSelected = false;

    if (isValidGraphicsPreset(mapped)) {
      targetPreset = mapped;
      targetConfig = parsedLegacyConfig
        ? isExactLegacyFactoryConfig(mapped, parsedLegacyConfig)
          ? cloneGraphicsConfig(GRAPHICS_PRESETS[mapped])
          : normalizeGraphicsConfig(parsedLegacyConfig, mapped)
        : cloneGraphicsConfig(GRAPHICS_PRESETS[mapped]);
      migratedFromLegacy = true;
      userSelected = true;
    } else if (mapped === 'Custom' || parsedLegacyConfig) {
      targetPreset = detectClosestPreset(parsedLegacyConfig);
      targetConfig = parsedLegacyConfig
        ? normalizeGraphicsConfig(parsedLegacyConfig, targetPreset)
        : cloneGraphicsConfig(GRAPHICS_PRESETS[targetPreset]);
      migratedFromLegacy = true;
      userSelected = true;
    } else if (legacyPresetRaw !== null || legacyConfigRaw !== null) {
      targetPreset = 'Balanced';
      targetConfig = cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced);
      migratedFromLegacy = true;
      userSelected = false;
    }

    if (migratedFromLegacy) {
      try {
        ls.setItem(GRAPHICS_STORAGE_KEYS.presetV10, targetPreset);
        ls.setItem(GRAPHICS_STORAGE_KEYS.configV10, JSON.stringify(targetConfig));
        ls.setItem(GRAPHICS_STORAGE_KEYS.userSelectedV10, String(userSelected));
        if (!isValidGraphicsPreset(ls.getItem(GRAPHICS_STORAGE_KEYS.presetV10))) return fallback;
      } catch {
        // Storage write failed; keep in-memory migrated result
      }
    }

    return { preset: targetPreset, config: targetConfig, userSelected, migratedFromLegacy };
  } catch {
    return fallback;
  }
}

export function presetToLegacyQuality(
  preset: GraphicsPreset,
  config: GraphicsConfig | null | undefined
): 'Low' | 'Medium' | 'High' {
  const safePreset = resolveValidGraphicsPreset(preset);
  if (safePreset === 'Eco') return 'Low';
  if (safePreset === 'HighFidelity' || safePreset === 'Cinematic' || safePreset === 'Ultra') return 'High';
  if (config && (config.aoMode === 'gtao' || config.msaaSamples >= 4)) return 'High';
  return 'Medium';
}

export function legacyQualityToPreset(quality: 'Low' | 'Medium' | 'High'): GraphicsPreset {
  if (quality === 'Low') return 'Eco';
  if (quality === 'High') return 'HighFidelity';
  return 'Balanced';
}

export function estimateGpuLoadScore(configInput: GraphicsConfig | null | undefined): {
  percent: number;
  labelRu: string;
  labelEn: string;
  tier: 'low' | 'moderate' | 'high' | 'extreme';
} {
  const config = configInput && typeof configInput === 'object' ? configInput : GRAPHICS_PRESETS.Balanced;
  let score = 10;

  if (config.msaaSamples === 2) score += 6;
  else if (config.msaaSamples === 4) score += 11;
  else if (config.msaaSamples === 8) score += 16;
  else if (config.msaaSamples === 16) score += 21;

  if (config.fxaaEnabled) score += 3;

  const dprNum = config.targetDpr === 'auto' ? 1.15 : config.targetDpr;
  const effectiveScale = dprNum * config.renderScale;
  score += Math.round(Math.min(22, Math.max(0, (effectiveScale - 0.8) * 24)));

  if (config.textureResolution >= 2048) score += 8;
  else if (config.textureResolution >= 1024) score += 4;
  else if (config.textureResolution >= 512) score += 2;

  if (config.anisotropy >= 16) score += 4;
  else if (config.anisotropy >= 8) score += 2;
  else if (config.anisotropy >= 4) score += 1;

  if (config.trilinearFiltering) score += 2;

  if (config.pmremQuality === 'standard') score += 3;
  else if (config.pmremQuality === 'high') score += 6;

  if (config.aoMode === 'light') score += 5;
  else if (config.aoMode === 'gtao') score += 11;

  if (config.shadowQuality === 'contact') score += 3;
  else if (config.shadowQuality === 'soft1024') score += 8;
  else if (config.shadowQuality === 'soft2048') score += 13;

  if (config.bloomEnabled) {
    score += 4;
    if (config.bloomResolutionScale >= 1.0) score += 5;
    else if (config.bloomResolutionScale >= 0.8) score += 3;
    else if (config.bloomResolutionScale >= 0.65) score += 2;
  }

  if (config.volumetricRays) score += 4;
  if (config.colorGrading) score += 2;
  if (config.dofEnabled) score += 8;
  if (config.colorBufferPrecision === 'halfFloat') score += 3;

  if (config.dynamicPointLights === 'standard') score += 3;
  else if (config.dynamicPointLights === 'full') score += 6;

  if (config.glslPlasmaShader) score += 3;
  if (config.sphericalHarmonics) score += 2;
  if (config.particleDensity >= 100) score += 4;
  else if (config.particleDensity >= 60) score += 2;
  else if (config.particleDensity >= 25) score += 1;

  const percent = Math.min(100, Math.max(12, score));
  if (percent <= 32) return { percent, labelRu: 'Низкая · Экономичный контур', labelEn: 'Low · Eco Profile', tier: 'low' };
  if (percent <= 60) return { percent, labelRu: 'Умеренная · Повседневный баланс', labelEn: 'Moderate · Balanced', tier: 'moderate' };
  if (percent <= 86) return { percent, labelRu: 'Высокая · Кинематографичный рендер', labelEn: 'High · Cinematic', tier: 'high' };
  return { percent, labelRu: 'Максимальная · Ультра / Витрина', labelEn: 'Maximum · Ultra / Showcase', tier: 'extreme' };
}
