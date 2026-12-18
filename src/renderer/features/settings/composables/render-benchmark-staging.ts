import {
  GRAPHICS_PRESET_ORDER,
  GRAPHICS_STORAGE_KEYS,
  cloneGraphicsConfig,
  type GraphicsConfig,
  type GraphicsPreset,
} from '../logic/graphics-presets';

export interface ActiveDiagnosticFlags {
  overrideActive: boolean;
  stage: 'auto' | 1 | 2 | 3 | 4;
  enable2dStreams: boolean;
  enablePerimeterPointLights: boolean;
  useLegacyParticleBudget: boolean;
}

export interface RawBottleneckFrameSample {
  fps: number | null;
  frameTime: number | null;
  threeUpdateTime: number | null;
  drawCalls: number | null;
  particleCount: number | null;
  cpuLoad: number | null;
  gpuLoad: number | null;
  cpuUpdateMs?: number | null;
  cpuSubmitMs?: number | null;
  gpuTimeMs?: number | null;
  frameTimeP95?: number | null;
  frameTimeP99?: number | null;
}
import {
  chooseRecommendedPreset,
  computeBottleneckDeltas,
  createInitialPresets,
  createInitialStages,
  resolveVerdictAndOptimalProfile,
  summarizeBottleneckBuffer,
  type BenchmarkTabMode,
  type BenchmarkedPresetId,
  type DiagnosticStageMode,
  type DiagnosticSweepReport,
  type PresetMeasurement,
  type RawSample,
  type StageMeasurement,
} from '../logic/render-bottleneck-helpers';
import {
  cloneAdaptiveRuntimeState,
  type AdaptiveRuntimeState,
  type DiagnosticStoreRestorationPayload,
  type LegacyGraphicsQuality,
  type GraphicsRenderScale,
} from '../stores/settings.store';

export type BenchmarkRunOutcome = 'idle' | 'completed_with_samples' | 'completed_empty' | 'failed';

export interface BenchmarkRunCoverage {
  mode: BenchmarkTabMode;
  measuredCount: number;
  totalCount: number;
  label: string;
  isComplete: boolean;
  rawFrameCount: number;
}

export interface BenchmarkGraphicsRestoreSnapshot {
  storePayload: DiagnosticStoreRestorationPayload | null;
  presetRaw: string | null;
  configRaw: string | null;
  userSelectedRaw: string | null;
}

export interface SettingsStoreGraphicsSliceLike {
  graphicsPreset: GraphicsPreset;
  graphicsConfig?: GraphicsConfig;
  hasUserSelectedGraphicsPreset?: boolean;
  graphicsQuality?: LegacyGraphicsQuality;
  renderScale?: GraphicsRenderScale;
  adaptiveRuntimeState?: AdaptiveRuntimeState;
  showcaseActive?: boolean;
  showcaseRemainingSec?: number;
  showcasePreviousTab?: any;
  applyGraphicsPreset: (preset: GraphicsPreset) => void;
  restoreDiagnosticStateSnapshot?: (payload: DiagnosticStoreRestorationPayload) => void;
}

export function loadInitialBenchmarkData(storageKey: string): {
  stages: Record<1 | 2 | 3 | 4, StageMeasurement>;
  presets: Record<BenchmarkedPresetId, PresetMeasurement>;
} {
  const defaultStages = createInitialStages();
  const defaultPresets = createInitialPresets();
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(storageKey);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          stages: parsed?.stages?.[1] ? parsed.stages : defaultStages,
          presets: parsed?.presets?.Eco ? { ...defaultPresets, ...parsed.presets } : defaultPresets,
        };
      }
    }
  } catch {
    // Ignore invalid stored report JSON
  }
  return { stages: defaultStages, presets: defaultPresets };
}

export function buildBenchmarkReport(params: {
  timestamp: string;
  benchmarkMode: BenchmarkTabMode;
  activeMode: DiagnosticStageMode;
  activePreset: GraphicsPreset;
  stages: Record<1 | 2 | 3 | 4, StageMeasurement>;
  presets: Record<BenchmarkedPresetId, PresetMeasurement>;
}): { report: DiagnosticSweepReport; keepAllLights: boolean } {
  const deltas = computeBottleneckDeltas(params.stages);
  const verdict = resolveVerdictAndOptimalProfile(params.stages);
  const { recommendedPreset, presetVerdict } = chooseRecommendedPreset(params.presets);
  return {
    keepAllLights: verdict.keepAllLights,
    report: {
      timestamp: params.timestamp,
      benchmarkMode: params.benchmarkMode,
      activeMode: params.activeMode,
      activePreset: params.activePreset,
      recommendedPreset,
      presetVerdict,
      presets: params.presets,
      stages: params.stages,
      deltas,
      bottleneckVerdict: verdict.bottleneckVerdict,
      appliedProfile: verdict.appliedProfile,
    },
  };
}

export function persistBenchmarkReport(storageKey: string, report: DiagnosticSweepReport): void {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(storageKey, JSON.stringify(report));
    }
  } catch {
    // Ignore storage quota errors
  }
}

export function createInitialCoverage(mode: BenchmarkTabMode): BenchmarkRunCoverage {
  const totalCount = mode === 'presets' ? GRAPHICS_PRESET_ORDER.length : 4;
  return { mode, measuredCount: 0, totalCount, label: `0/${totalCount}`, isComplete: false, rawFrameCount: 0 };
}

export function computePresetCoverage(
  presets: Record<BenchmarkedPresetId, PresetMeasurement>,
  rawFrameCount: number
): BenchmarkRunCoverage {
  const totalCount = GRAPHICS_PRESET_ORDER.length;
  const measuredCount = GRAPHICS_PRESET_ORDER.filter((id) => {
    const item = presets[id];
    return Boolean(item && item.samplesCount > 0 && item.avgFps !== null && item.minFps !== null);
  }).length;
  return { mode: 'presets', measuredCount, totalCount, label: `${measuredCount}/${totalCount}`, isComplete: measuredCount === totalCount, rawFrameCount };
}

export function computeStageCoverage(
  stages: Record<1 | 2 | 3 | 4, StageMeasurement>,
  rawFrameCount: number
): BenchmarkRunCoverage {
  const totalCount = 4;
  const measuredCount = ([1, 2, 3, 4] as const).filter((id) => {
    const item = stages[id];
    return Boolean(item && item.samplesCount > 0 && item.avgFps !== null);
  }).length;
  return { mode: 'subsystems', measuredCount, totalCount, label: `${measuredCount}/${totalCount}`, isComplete: measuredCount === totalCount, rawFrameCount };
}

export function cloneStagesRecord(stages: Record<1 | 2 | 3 | 4, StageMeasurement>): Record<1 | 2 | 3 | 4, StageMeasurement> {
  const base = createInitialStages();
  return { 1: { ...base[1], ...stages[1] }, 2: { ...base[2], ...stages[2] }, 3: { ...base[3], ...stages[3] }, 4: { ...base[4], ...stages[4] } };
}

export function clonePresetsRecord(presets: Record<BenchmarkedPresetId, PresetMeasurement>): Record<BenchmarkedPresetId, PresetMeasurement> {
  const base = createInitialPresets();
  return { Eco: { ...base.Eco, ...presets.Eco }, Balanced: { ...base.Balanced, ...presets.Balanced }, HighFidelity: { ...base.HighFidelity, ...presets.HighFidelity }, Cinematic: { ...base.Cinematic, ...presets.Cinematic }, Ultra: { ...base.Ultra, ...presets.Ultra } };
}

export function applyPresetBufferToRecord(
  target: Record<BenchmarkedPresetId, PresetMeasurement>,
  presetId: BenchmarkedPresetId,
  buf: RawSample[]
): Record<BenchmarkedPresetId, PresetMeasurement> {
  if (!buf || buf.length === 0) return target;
  return { ...target, [presetId]: { ...target[presetId], ...summarizeBottleneckBuffer(buf) } };
}

export function applyStageBufferToRecord(
  target: Record<1 | 2 | 3 | 4, StageMeasurement>,
  stageId: 1 | 2 | 3 | 4,
  buf: RawSample[]
): Record<1 | 2 | 3 | 4, StageMeasurement> {
  if (!buf || buf.length === 0) return target;
  return { ...target, [stageId]: { ...target[stageId], ...summarizeBottleneckBuffer(buf) } };
}

export function readStorageSafely(key: string): string | null {
  try {
    return typeof localStorage !== 'undefined' ? localStorage.getItem(key) : null;
  } catch {
    return null;
  }
}

export function restoreStorageKeySafely(key: string, value: string | null): void {
  try {
    if (typeof localStorage === 'undefined') return;
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {}
}

export function captureGraphicsRestoreSnapshot(settingsStore: SettingsStoreGraphicsSliceLike): BenchmarkGraphicsRestoreSnapshot {
  let storePayload: DiagnosticStoreRestorationPayload | null = null;
  try {
    if (settingsStore.graphicsConfig && settingsStore.adaptiveRuntimeState) {
      storePayload = {
        graphicsPreset: settingsStore.graphicsPreset,
        graphicsConfig: cloneGraphicsConfig(settingsStore.graphicsConfig),
        hasUserSelectedGraphicsPreset: Boolean(settingsStore.hasUserSelectedGraphicsPreset),
        graphicsQuality: settingsStore.graphicsQuality ?? 'Medium',
        renderScale: settingsStore.renderScale ?? settingsStore.graphicsConfig.renderScale,
        adaptiveRuntimeState: cloneAdaptiveRuntimeState(settingsStore.adaptiveRuntimeState),
        showcaseActive: Boolean(settingsStore.showcaseActive),
        showcaseRemainingSec: Number(settingsStore.showcaseRemainingSec ?? 0),
        showcasePreviousTab: settingsStore.showcasePreviousTab ?? null,
      };
    }
  } catch {
    storePayload = null;
  }
  return {
    storePayload,
    presetRaw: readStorageSafely(GRAPHICS_STORAGE_KEYS.presetV10),
    configRaw: readStorageSafely(GRAPHICS_STORAGE_KEYS.configV10),
    userSelectedRaw: readStorageSafely(GRAPHICS_STORAGE_KEYS.userSelectedV10),
  };
}

export function restoreGraphicsSnapshot(
  settingsStore: SettingsStoreGraphicsSliceLike,
  snapshot: BenchmarkGraphicsRestoreSnapshot,
  fallbackPreset: GraphicsPreset
): void {
  try {
    if (snapshot.storePayload && typeof settingsStore.restoreDiagnosticStateSnapshot === 'function') {
      settingsStore.restoreDiagnosticStateSnapshot(snapshot.storePayload);
    } else if (typeof settingsStore.applyGraphicsPreset === 'function') {
      settingsStore.applyGraphicsPreset(snapshot.storePayload?.graphicsPreset ?? fallbackPreset);
    }
  } catch {}
  restoreStorageKeySafely(GRAPHICS_STORAGE_KEYS.presetV10, snapshot.presetRaw);
  restoreStorageKeySafely(GRAPHICS_STORAGE_KEYS.configV10, snapshot.configRaw);
  restoreStorageKeySafely(GRAPHICS_STORAGE_KEYS.userSelectedV10, snapshot.userSelectedRaw);
}

export function startSweepProgressTimer(
  totalMs: number,
  progressRef: { value: number },
  remainingSecRef: { value: number }
): ReturnType<typeof globalThis.setInterval> {
  const startWall = performance.now();
  return globalThis.setInterval(() => {
    const elapsed = performance.now() - startWall;
    progressRef.value = Math.min(100, Math.round((elapsed / totalMs) * 100));
    remainingSecRef.value = Math.max(0, Math.ceil((totalMs - elapsed) / 1000));
  }, 200);
}

export interface StageConfigFlagsSnapshot {
  cfgObj: Record<string, unknown> | undefined;
  hadLegacyProp: boolean;
  prevLegacyProp: unknown;
  hadLightsProp: boolean;
  prevLightsProp: unknown;
}

export function captureStageConfigFlags(settingsStore: SettingsStoreGraphicsSliceLike): StageConfigFlagsSnapshot {
  const cfgObj = settingsStore.graphicsConfig as unknown as Record<string, unknown> | undefined;
  return {
    cfgObj,
    hadLegacyProp: Boolean(cfgObj && 'legacy2dBackgroundStreams' in cfgObj),
    prevLegacyProp: cfgObj?.legacy2dBackgroundStreams,
    hadLightsProp: Boolean(cfgObj && 'perimeterPointLights' in cfgObj),
    prevLightsProp: cfgObj?.perimeterPointLights,
  };
}

export function restoreStageConfigFlags(snap: StageConfigFlagsSnapshot): void {
  if (!snap.cfgObj) return;
  if (snap.hadLegacyProp) snap.cfgObj.legacy2dBackgroundStreams = snap.prevLegacyProp;
  else delete snap.cfgObj.legacy2dBackgroundStreams;
  if (snap.hadLightsProp) snap.cfgObj.perimeterPointLights = snap.prevLightsProp;
  else delete snap.cfgObj.perimeterPointLights;
}

export function normalizeIncomingFrameSample(sample: {
  fps: number | null;
  frameTime: number | null;
  threeUpdateTime: number | null;
  drawCalls: number | null;
  particleCount: number | null;
  cpuLoad?: number | null;
  gpuLoad?: number | null;
  cpuUpdateMs?: number | null;
  cpuSubmitMs?: number | null;
  gpuTimeMs?: number | null;
  frameTimeP95?: number | null;
  frameTimeP99?: number | null;
}): { raw: RawSample; cpuLoad: number | null; gpuLoad: number | null } {
  const cpuLoad = typeof sample.cpuLoad === 'number' && Number.isFinite(sample.cpuLoad) ? sample.cpuLoad : null;
  const gpuLoad = typeof sample.gpuLoad === 'number' && Number.isFinite(sample.gpuLoad) ? sample.gpuLoad : null;
  return {
    cpuLoad,
    gpuLoad,
    raw: {
      fps: sample.fps, frameTime: sample.frameTime, threeUpdateTime: sample.threeUpdateTime,
      drawCalls: sample.drawCalls, particleCount: sample.particleCount, cpu: cpuLoad, gpu: gpuLoad,
      cpuUpdateMs: sample.cpuUpdateMs ?? null, cpuSubmitMs: sample.cpuSubmitMs ?? null,
      gpuTimeMs: sample.gpuTimeMs ?? null, frameTimeP95: sample.frameTimeP95 ?? null, frameTimeP99: sample.frameTimeP99 ?? null,
    },
  };
}

export function formatSafeBenchmarkError(err: unknown): string {
  const raw = err instanceof Error ? err.message : typeof err === 'string' ? err : 'Неизвестный сбой прогона';
  const cleaned = raw.replace(/\s+/g, ' ').replace(/[A-Za-z]:\\[^\s]+|\/[^\s]+\/[^\s]+/g, '[path]').trim();
  if (!cleaned) return 'Неизвестный сбой прогона';
  return cleaned.length > 180 ? `${cleaned.slice(0, 177)}...` : cleaned;
}
