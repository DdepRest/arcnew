import { ref, computed } from 'vue';
import { useUIStore } from '../../../stores/ui.store';
import { useSystemStore } from '../../../stores/system.store';
import { useSettingsStore } from '../stores/settings.store';
import { GRAPHICS_PRESET_ORDER, type GraphicsPreset } from '../logic/graphics-presets';
import {
  getDiagnosticLockOwner,
  releaseDiagnosticExecutionLock,
  tryAcquireDiagnosticExecutionLock,
} from '../logic/diagnostic-execution-lock';
import {
  chooseRecommendedPreset,
  createInitialPresets,
  createInitialStages,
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
  applyPresetBufferToRecord,
  applyStageBufferToRecord,
  buildBenchmarkReport,
  captureGraphicsRestoreSnapshot,
  captureStageConfigFlags,
  clonePresetsRecord,
  cloneStagesRecord,
  computePresetCoverage,
  computeStageCoverage,
  createInitialCoverage,
  formatSafeBenchmarkError,
  loadInitialBenchmarkData,
  normalizeIncomingFrameSample,
  persistBenchmarkReport,
  readStorageSafely,
  restoreGraphicsSnapshot,
  restoreStageConfigFlags,
  restoreStorageKeySafely,
  startSweepProgressTimer,
  type ActiveDiagnosticFlags,
  type BenchmarkRunCoverage,
  type BenchmarkRunOutcome,
  type RawBottleneckFrameSample,
} from './render-benchmark-staging';

export type {
  DiagnosticStageMode, BenchmarkTabMode, BenchmarkedPresetId, StageMeasurement, PresetMeasurement,
  DiagnosticSweepReport, BenchmarkRunOutcome, BenchmarkRunCoverage, ActiveDiagnosticFlags, RawBottleneckFrameSample,
};

const STORAGE_KEY = 'arc_render_diag_report_v5';
const benchmarkTab = ref<BenchmarkTabMode>('presets');
const activeStage = ref<DiagnosticStageMode>('auto');
const isSweepRunning = ref(false);
const sweepCurrentStage = ref<1 | 2 | 3 | 4 | null>(null);
const sweepCurrentPreset = ref<BenchmarkedPresetId | null>(null);
const sweepProgressPercent = ref(0);
const sweepRemainingSec = ref(0);
const optimalPerimeterLights = ref(false);
const lastRunOutcome = ref<BenchmarkRunOutcome>('idle');
const lastRunError = ref<string | null>(null);
const lastRunCoverage = ref<BenchmarkRunCoverage | null>(null);

const rawSampleListeners = new Set<(sample: RawBottleneckFrameSample) => void>();
const stageSampleBuffers: Record<1 | 2 | 3 | 4, RawSample[]> = { 1: [], 2: [], 3: [], 4: [] };
let activeSweepStepSamples: RawSample[] = [];
let activeSweepRawFrameCount = 0;
let stageEnteredAt = 0;
let presetEnteredAt = 0;

const initialData = loadInitialBenchmarkData(STORAGE_KEY);
const stagesState = ref<Record<1 | 2 | 3 | 4, StageMeasurement>>(initialData.stages);
const presetsState = ref<Record<BenchmarkedPresetId, PresetMeasurement>>(initialData.presets);
const lastUpdatedIso = ref<string>(new Date().toISOString());

export function registerBottleneckRawSampleListener(listener: (sample: RawBottleneckFrameSample) => void): () => void {
  rawSampleListeners.add(listener);
  let removed = false;
  return () => { if (!removed) { removed = true; rawSampleListeners.delete(listener); } };
}

export function getRegisteredBottleneckRawSampleListenerCount(): number {
  return rawSampleListeners.size;
}

export function getActiveDiagnosticFlags(): ActiveDiagnosticFlags {
  const mode = activeStage.value;
  if (mode === 1) return { overrideActive: true, stage: 1, enable2dStreams: true, enablePerimeterPointLights: true, useLegacyParticleBudget: true };
  if (mode === 2) return { overrideActive: true, stage: 2, enable2dStreams: false, enablePerimeterPointLights: true, useLegacyParticleBudget: true };
  if (mode === 3) return { overrideActive: true, stage: 3, enable2dStreams: false, enablePerimeterPointLights: false, useLegacyParticleBudget: true };
  if (mode === 4) return { overrideActive: true, stage: 4, enable2dStreams: false, enablePerimeterPointLights: false, useLegacyParticleBudget: false };
  return { overrideActive: false, stage: 'auto', enable2dStreams: false, enablePerimeterPointLights: optimalPerimeterLights.value, useLegacyParticleBudget: false };
}

function finalizeStageBuffer(stageId: 1 | 2 | 3 | 4, shouldPersist = false) {
  const buf = stageSampleBuffers[stageId];
  if (!buf || buf.length === 0) return;
  stagesState.value = { ...stagesState.value, [stageId]: { ...stagesState.value[stageId], ...summarizeBottleneckBuffer(buf) } };
  lastUpdatedIso.value = new Date().toISOString();
  if (shouldPersist) persistBenchmarkReport(STORAGE_KEY, buildCurrentReport());
}

export function recordDiagnosticFrameSample(sample: Parameters<typeof normalizeIncomingFrameSample>[0]) {
  const { raw, cpuLoad, gpuLoad } = normalizeIncomingFrameSample(sample);
  if (rawSampleListeners.size > 0) {
    const rawTap: RawBottleneckFrameSample = {
      fps: sample.fps, frameTime: sample.frameTime, threeUpdateTime: sample.threeUpdateTime,
      drawCalls: sample.drawCalls, particleCount: sample.particleCount, cpuLoad, gpuLoad,
      cpuUpdateMs: sample.cpuUpdateMs ?? null, cpuSubmitMs: sample.cpuSubmitMs ?? null,
      gpuTimeMs: sample.gpuTimeMs ?? null, frameTimeP95: sample.frameTimeP95 ?? null, frameTimeP99: sample.frameTimeP99 ?? null,
    };
    for (const listener of [...rawSampleListeners]) { try { listener(rawTap); } catch {} }
  }
  if (getDiagnosticLockOwner() === 'unified-gpu-diag') return;
  if (isSweepRunning.value) {
    const isPresetStep = Boolean(sweepCurrentPreset.value);
    if (!isPresetStep && activeStage.value === 'auto') return;
    activeSweepRawFrameCount += 1;
    if (performance.now() - (isPresetStep ? presetEnteredAt : stageEnteredAt) >= 750) {
      activeSweepStepSamples.push(raw);
      if (activeSweepStepSamples.length > 40) activeSweepStepSamples.shift();
    }
    return;
  }
  const mode = activeStage.value;
  if (mode === 'auto' || performance.now() - stageEnteredAt < 750) return;
  stageSampleBuffers[mode].push(raw);
  if (stageSampleBuffers[mode].length > 40) stageSampleBuffers[mode].shift();
  finalizeStageBuffer(mode, false);
}

export function getActiveBottleneckStage(): DiagnosticStageMode { return activeStage.value; }

export function setBottleneckStageInternal(stage: DiagnosticStageMode): void {
  if (activeStage.value !== 'auto' && activeStage.value !== stage) finalizeStageBuffer(activeStage.value, true);
  activeStage.value = stage;
  stageEnteredAt = performance.now();
  if (stage !== 'auto') stageSampleBuffers[stage] = [];
}

export function setDiagnosticStage(stage: DiagnosticStageMode) {
  if (getDiagnosticLockOwner() !== null) return;
  setBottleneckStageInternal(stage);
}

function buildCurrentReport(): DiagnosticSweepReport {
  const settingsStore = useSettingsStore();
  const built = buildBenchmarkReport({
    timestamp: lastUpdatedIso.value, benchmarkMode: benchmarkTab.value, activeMode: activeStage.value,
    activePreset: settingsStore.graphicsPreset, stages: stagesState.value, presets: presetsState.value,
  });
  optimalPerimeterLights.value = built.keepAllLights;
  return built.report;
}

export async function runPresetBenchmark(): Promise<DiagnosticSweepReport> {
  if (isSweepRunning.value || !tryAcquireDiagnosticExecutionLock('preset-benchmark')) return buildCurrentReport();
  const uiStore = useUIStore();
  const settingsStore = useSettingsStore();
  const prevTab = uiStore.activeTab;
  const prevPresets = clonePresetsRecord(presetsState.value);
  const prevStages = cloneStagesRecord(stagesState.value);
  const prevLastUpdatedIso = lastUpdatedIso.value;
  const prevStorageRaw = readStorageSafely(STORAGE_KEY);
  const prevGraphics = captureGraphicsRestoreSnapshot(settingsStore);
  const fallbackPreset: GraphicsPreset = settingsStore.graphicsPreset;

  let stagingPresets = createInitialPresets();
  benchmarkTab.value = 'presets';
  activeStage.value = 'auto';
  lastRunOutcome.value = 'idle';
  lastRunError.value = null;
  lastRunCoverage.value = createInitialCoverage('presets');
  activeSweepStepSamples = [];
  activeSweepRawFrameCount = 0;
  isSweepRunning.value = true;
  sweepProgressPercent.value = 0;
  sweepRemainingSec.value = 16;

  if (uiStore.activeTab !== 'core') uiStore.activeTab = 'core';
  uiStore.showToast('Тест 5 профилей графики: Eco → Balanced → High Fidelity → Cinematic → Ultra (16 с)...', 'info', 4200);

  const presetOrder: BenchmarkedPresetId[] = [...GRAPHICS_PRESET_ORDER];
  const stepMs = 3200;
  const timerId = startSweepProgressTimer(presetOrder.length * stepMs, sweepProgressPercent, sweepRemainingSec);

  try {
    for (const presetId of presetOrder) {
      sweepCurrentPreset.value = presetId;
      activeSweepStepSamples = [];
      settingsStore.applyGraphicsPreset(presetId);
      presetEnteredAt = performance.now();
      await new Promise((resolve) => setTimeout(resolve, stepMs));
      stagingPresets = applyPresetBufferToRecord(stagingPresets, presetId, activeSweepStepSamples);
      activeSweepStepSamples = [];
    }
    sweepCurrentPreset.value = null;
    const coverage = computePresetCoverage(stagingPresets, activeSweepRawFrameCount);
    lastRunCoverage.value = coverage;

    if (activeSweepRawFrameCount === 0) {
      restoreGraphicsSnapshot(settingsStore, prevGraphics, fallbackPreset);
      lastRunOutcome.value = 'completed_empty';
      uiStore.showToast('Замеры кадров не получены — прежние результаты сохранены.', 'warning', 5000);
      return buildCurrentReport();
    }

    presetsState.value = clonePresetsRecord(stagingPresets);
    lastUpdatedIso.value = new Date().toISOString();
    const { recommendedPreset } = chooseRecommendedPreset(presetsState.value);
    if (coverage.isComplete && recommendedPreset) settingsStore.applyGraphicsPreset(recommendedPreset);
    else restoreGraphicsSnapshot(settingsStore, prevGraphics, fallbackPreset);

    const finalReport = buildCurrentReport();
    persistBenchmarkReport(STORAGE_KEY, finalReport);
    lastRunOutcome.value = 'completed_with_samples';
    if (coverage.isComplete && finalReport.recommendedPreset) {
      const bestStats = finalReport.presets[finalReport.recommendedPreset];
      uiStore.showToast(`Выбран пресет «${bestStats.labelRu}»: ${bestStats.avgFps ?? '—'} FPS (${bestStats.frameTimeMs ?? '—'} ms)`, 'success', 5500);
    } else {
      uiStore.showToast(`Неполный прогон (${coverage.label}): профиль графики не изменён.`, 'warning', 5000);
    }
    return finalReport;
  } catch (err) {
    lastRunCoverage.value = computePresetCoverage(stagingPresets, activeSweepRawFrameCount);
    presetsState.value = prevPresets;
    stagesState.value = prevStages;
    lastUpdatedIso.value = prevLastUpdatedIso;
    restoreStorageKeySafely(STORAGE_KEY, prevStorageRaw);
    restoreGraphicsSnapshot(settingsStore, prevGraphics, fallbackPreset);
    lastRunOutcome.value = 'failed';
    lastRunError.value = formatSafeBenchmarkError(err);
    throw err;
  } finally {
    globalThis.clearInterval(timerId);
    sweepCurrentPreset.value = null;
    activeSweepStepSamples = [];
    activeStage.value = 'auto';
    sweepProgressPercent.value = 100;
    sweepRemainingSec.value = 0;
    isSweepRunning.value = false;
    releaseDiagnosticExecutionLock('preset-benchmark');
    if (prevTab !== 'core') uiStore.activeTab = prevTab;
  }
}

export async function runDiagnosticSweep(): Promise<DiagnosticSweepReport> {
  if (isSweepRunning.value || !tryAcquireDiagnosticExecutionLock('bottleneck-sweep')) return buildCurrentReport();
  const uiStore = useUIStore();
  const settingsStore = useSettingsStore();
  const prevTab = uiStore.activeTab;
  const prevStages = cloneStagesRecord(stagesState.value);
  const prevPresets = clonePresetsRecord(presetsState.value);
  const prevLastUpdatedIso = lastUpdatedIso.value;
  const prevStorageRaw = readStorageSafely(STORAGE_KEY);
  const prevOptimalPerimeterLights = optimalPerimeterLights.value;
  const stageFlagsSnap = captureStageConfigFlags(settingsStore);

  let stagingStages = createInitialStages();
  benchmarkTab.value = 'subsystems';
  lastRunOutcome.value = 'idle';
  lastRunError.value = null;
  lastRunCoverage.value = createInitialCoverage('subsystems');
  activeSweepStepSamples = [];
  activeSweepRawFrameCount = 0;
  isSweepRunning.value = true;
  sweepProgressPercent.value = 0;
  sweepRemainingSec.value = 16;

  if (uiStore.activeTab !== 'core') uiStore.activeTab = 'core';
  uiStore.showToast('Изоляция узлов рендера (Замеры 1–4, 16 с)...', 'info', 4200);

  const stageOrder: Array<1 | 2 | 3 | 4> = [1, 2, 3, 4];
  const stageDurationMs = 4000;
  const timerId = startSweepProgressTimer(stageOrder.length * stageDurationMs, sweepProgressPercent, sweepRemainingSec);

  try {
    for (const st of stageOrder) {
      sweepCurrentStage.value = st;
      activeStage.value = st;
      stageEnteredAt = performance.now();
      activeSweepStepSamples = [];
      await new Promise((resolve) => setTimeout(resolve, stageDurationMs));
      stagingStages = applyStageBufferToRecord(stagingStages, st, activeSweepStepSamples);
      activeSweepStepSamples = [];
    }
    sweepCurrentStage.value = null;
    activeStage.value = 'auto';
    const coverage = computeStageCoverage(stagingStages, activeSweepRawFrameCount);
    lastRunCoverage.value = coverage;

    if (activeSweepRawFrameCount === 0) {
      lastRunOutcome.value = 'completed_empty';
      uiStore.showToast('Замеры узлов не получены — прежние результаты сохранены.', 'warning', 5000);
      return buildCurrentReport();
    }

    stagesState.value = cloneStagesRecord(stagingStages);
    lastUpdatedIso.value = new Date().toISOString();
    const finalReport = buildCurrentReport();
    if (coverage.isComplete && settingsStore.graphicsConfig) {
      (settingsStore.graphicsConfig as any).legacy2dBackgroundStreams = finalReport.appliedProfile.legacy2dStreams;
      (settingsStore.graphicsConfig as any).perimeterPointLights = finalReport.appliedProfile.perimeterPointLights;
    } else {
      optimalPerimeterLights.value = prevOptimalPerimeterLights;
    }
    persistBenchmarkReport(STORAGE_KEY, finalReport);
    lastRunOutcome.value = 'completed_with_samples';
    if (coverage.isComplete) {
      uiStore.showToast(`Диагностика узлов завершена: ${finalReport.stages[4].avgFps ?? '—'} FPS (${finalReport.stages[4].frameTimeMs ?? '—'} ms)`, 'success', 5000);
    } else {
      uiStore.showToast(`Неполный прогон узлов (${coverage.label}): профиль рендера не изменён.`, 'warning', 5000);
    }
    return finalReport;
  } catch (err) {
    lastRunCoverage.value = computeStageCoverage(stagingStages, activeSweepRawFrameCount);
    stagesState.value = prevStages;
    presetsState.value = prevPresets;
    lastUpdatedIso.value = prevLastUpdatedIso;
    optimalPerimeterLights.value = prevOptimalPerimeterLights;
    restoreStageConfigFlags(stageFlagsSnap);
    restoreStorageKeySafely(STORAGE_KEY, prevStorageRaw);
    lastRunOutcome.value = 'failed';
    lastRunError.value = formatSafeBenchmarkError(err);
    throw err;
  } finally {
    globalThis.clearInterval(timerId);
    sweepCurrentStage.value = null;
    activeSweepStepSamples = [];
    activeStage.value = 'auto';
    sweepProgressPercent.value = 100;
    sweepRemainingSec.value = 0;
    isSweepRunning.value = false;
    releaseDiagnosticExecutionLock('bottleneck-sweep');
    if (prevTab !== 'core') uiStore.activeTab = prevTab;
  }
}

export function resetBenchmarkRunStateForTests(): void {
  activeStage.value = 'auto';
  benchmarkTab.value = 'presets';
  isSweepRunning.value = false;
  sweepCurrentStage.value = null;
  sweepCurrentPreset.value = null;
  sweepProgressPercent.value = 0;
  sweepRemainingSec.value = 0;
  optimalPerimeterLights.value = false;
  lastRunOutcome.value = 'idle';
  lastRunError.value = null;
  lastRunCoverage.value = null;
  activeSweepStepSamples = [];
  activeSweepRawFrameCount = 0;
  stagesState.value = createInitialStages();
  presetsState.value = createInitialPresets();
}

if (typeof window !== 'undefined' && import.meta.env?.DEV) {
  (window as any).__arcDiag = {
    setStage: (stage: DiagnosticStageMode) => { setDiagnosticStage(stage); return getActiveDiagnosticFlags(); },
    getStage: () => activeStage.value,
    getActiveFlags: () => getActiveDiagnosticFlags(),
    runSweep: () => runDiagnosticSweep(),
    runPresetSweep: () => runPresetBenchmark(),
    getReport: () => buildCurrentReport(),
  };
}

export function useRenderBottleneckDiag() {
  const systemStore = useSystemStore();
  const report = computed(() => buildCurrentReport());
  return {
    benchmarkTab, activeStage, isSweepRunning, sweepCurrentStage, sweepCurrentPreset,
    sweepProgressPercent, sweepRemainingSec, lastRunOutcome, lastRunError, lastRunCoverage,
    report, setDiagnosticStage, runDiagnosticSweep, runPresetBenchmark, systemStore,
  };
}
