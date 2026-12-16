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

export type { DiagnosticStageMode, BenchmarkTabMode, BenchmarkedPresetId, StageMeasurement, PresetMeasurement, DiagnosticSweepReport };

export interface ActiveDiagnosticFlags {
  overrideActive: boolean;
  stage: DiagnosticStageMode;
  enable2dStreams: boolean;
  enablePerimeterPointLights: boolean;
  useLegacyParticleBudget: boolean;
}

const STORAGE_KEY = 'arc_render_diag_report_v5';
const benchmarkTab = ref<BenchmarkTabMode>('presets');
const activeStage = ref<DiagnosticStageMode>('auto');
const isSweepRunning = ref(false);
const sweepCurrentStage = ref<1 | 2 | 3 | 4 | null>(null);
const sweepCurrentPreset = ref<BenchmarkedPresetId | null>(null);
const sweepProgressPercent = ref(0);
const sweepRemainingSec = ref(0);
const optimalPerimeterLights = ref(false);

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

const rawSampleListeners = new Set<(sample: RawBottleneckFrameSample) => void>();

export function registerBottleneckRawSampleListener(
  listener: (sample: RawBottleneckFrameSample) => void
): () => void {
  rawSampleListeners.add(listener);
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    rawSampleListeners.delete(listener);
  };
}

export function getRegisteredBottleneckRawSampleListenerCount(): number {
  return rawSampleListeners.size;
}

const stageSampleBuffers: Record<1 | 2 | 3 | 4, RawSample[]> = { 1: [], 2: [], 3: [], 4: [] };
const presetSampleBuffers: Record<BenchmarkedPresetId, RawSample[]> = {
  Eco: [],
  Balanced: [],
  HighFidelity: [],
  Cinematic: [],
  Ultra: [],
};
let stageEnteredAt = 0;
let presetEnteredAt = 0;

function loadInitialData() {
  const defaultStages = createInitialStages();
  const defaultPresets = createInitialPresets();
  try {
    if (typeof localStorage !== 'undefined') {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        return {
          stages: parsed?.stages?.[1] ? parsed.stages : defaultStages,
          presets: parsed?.presets?.Eco ? { ...defaultPresets, ...parsed.presets } : defaultPresets,
        };
      }
    }
  } catch {}
  return { stages: defaultStages, presets: defaultPresets };
}

const initialData = loadInitialData();
const stagesState = ref<Record<1 | 2 | 3 | 4, StageMeasurement>>(initialData.stages);
const presetsState = ref<Record<BenchmarkedPresetId, PresetMeasurement>>(initialData.presets);
const lastUpdatedIso = ref<string>(new Date().toISOString());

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
  if (shouldPersist) persistReport();
}

function finalizePresetBuffer(presetId: BenchmarkedPresetId, shouldPersist = false) {
  const buf = presetSampleBuffers[presetId];
  if (!buf || buf.length === 0) return;
  const summary = summarizeBottleneckBuffer(buf);
  presetsState.value = { ...presetsState.value, [presetId]: { ...presetsState.value[presetId], ...summary } };
  lastUpdatedIso.value = new Date().toISOString();
  if (shouldPersist) persistReport();
}

export function recordDiagnosticFrameSample(sample: {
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
}) {
  const cpuLoad = typeof sample.cpuLoad === 'number' && Number.isFinite(sample.cpuLoad) ? sample.cpuLoad : null;
  const gpuLoad = typeof sample.gpuLoad === 'number' && Number.isFinite(sample.gpuLoad) ? sample.gpuLoad : null;

  if (rawSampleListeners.size > 0) {
    const rawTap: RawBottleneckFrameSample = {
      fps: sample.fps,
      frameTime: sample.frameTime,
      threeUpdateTime: sample.threeUpdateTime,
      drawCalls: sample.drawCalls,
      particleCount: sample.particleCount,
      cpuLoad,
      gpuLoad,
      cpuUpdateMs: sample.cpuUpdateMs ?? null,
      cpuSubmitMs: sample.cpuSubmitMs ?? null,
      gpuTimeMs: sample.gpuTimeMs ?? null,
      frameTimeP95: sample.frameTimeP95 ?? null,
      frameTimeP99: sample.frameTimeP99 ?? null,
    };
    for (const listener of [...rawSampleListeners]) {
      try { listener(rawTap); } catch {}
    }
  }
  if (getDiagnosticLockOwner() === 'unified-gpu-diag') return;
  const raw: RawSample = {
    fps: sample.fps,
    frameTime: sample.frameTime,
    threeUpdateTime: sample.threeUpdateTime,
    drawCalls: sample.drawCalls,
    particleCount: sample.particleCount,
    cpu: cpuLoad,
    gpu: gpuLoad,
    cpuUpdateMs: sample.cpuUpdateMs ?? null,
    cpuSubmitMs: sample.cpuSubmitMs ?? null,
    gpuTimeMs: sample.gpuTimeMs ?? null,
    frameTimeP95: sample.frameTimeP95 ?? null,
    frameTimeP99: sample.frameTimeP99 ?? null,
  };
  if (sweepCurrentPreset.value && performance.now() - presetEnteredAt >= 750) {
    const pBuf = presetSampleBuffers[sweepCurrentPreset.value];
    pBuf.push(raw);
    if (pBuf.length > 40) pBuf.shift();
    finalizePresetBuffer(sweepCurrentPreset.value, false);
    return;
  }
  const mode = activeStage.value;
  if (mode === 'auto' || performance.now() - stageEnteredAt < 750) return;
  const buf = stageSampleBuffers[mode];
  buf.push(raw);
  if (buf.length > 40) buf.shift();
  finalizeStageBuffer(mode, false);
}

export function getActiveBottleneckStage(): DiagnosticStageMode {
  return activeStage.value;
}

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
  const s = stagesState.value;
  const p = presetsState.value;
  const deltas = computeBottleneckDeltas(s);
  const verdict = resolveVerdictAndOptimalProfile(s);
  optimalPerimeterLights.value = verdict.keepAllLights;
  const { recommendedPreset, presetVerdict } = chooseRecommendedPreset(p);
  return {
    timestamp: lastUpdatedIso.value,
    benchmarkMode: benchmarkTab.value,
    activeMode: activeStage.value,
    activePreset: settingsStore.graphicsPreset,
    recommendedPreset,
    presetVerdict,
    presets: p,
    stages: s,
    deltas,
    bottleneckVerdict: verdict.bottleneckVerdict,
    appliedProfile: verdict.appliedProfile,
  };
}

function persistReport() {
  try {
    if (typeof localStorage !== 'undefined') localStorage.setItem(STORAGE_KEY, JSON.stringify(buildCurrentReport()));
  } catch {}
}

export async function runPresetBenchmark(): Promise<DiagnosticSweepReport> {
  if (isSweepRunning.value || !tryAcquireDiagnosticExecutionLock('preset-benchmark')) {
    return buildCurrentReport();
  }
  const uiStore = useUIStore();
  const settingsStore = useSettingsStore();
  const prevTab = uiStore.activeTab;

  benchmarkTab.value = 'presets';
  setDiagnosticStage('auto');
  isSweepRunning.value = true;
  sweepProgressPercent.value = 0;
  sweepRemainingSec.value = 16;

  if (uiStore.activeTab !== 'core') uiStore.activeTab = 'core';
  uiStore.showToast('Тест 5 профилей графики: Eco → Balanced → High Fidelity → Cinematic → Ultra (16 с)...', 'info', 4200);

  const presetOrder: BenchmarkedPresetId[] = [...GRAPHICS_PRESET_ORDER];
  const stepMs = 3200;
  const totalMs = presetOrder.length * stepMs;
  const startWall = performance.now();
  const timerId = window.setInterval(() => {
    const elapsed = performance.now() - startWall;
    sweepProgressPercent.value = Math.min(100, Math.round((elapsed / totalMs) * 100));
    sweepRemainingSec.value = Math.max(0, Math.ceil((totalMs - elapsed) / 1000));
  }, 200);

  persistReport();
  try {
    for (const presetId of presetOrder) {
      sweepCurrentPreset.value = presetId;
      presetSampleBuffers[presetId] = [];
      settingsStore.applyGraphicsPreset(presetId);
      presetEnteredAt = performance.now();
      await new Promise((resolve) => setTimeout(resolve, stepMs));
      finalizePresetBuffer(presetId, true);
    }
  } finally {
    window.clearInterval(timerId);
    sweepCurrentPreset.value = null; sweepProgressPercent.value = 100; sweepRemainingSec.value = 0; isSweepRunning.value = false;
    releaseDiagnosticExecutionLock('preset-benchmark');
    const finalReport = buildCurrentReport();
    if (finalReport.recommendedPreset) settingsStore.applyGraphicsPreset(finalReport.recommendedPreset);
    persistReport();
    if (prevTab !== 'core') uiStore.activeTab = prevTab;
    const bestStats = finalReport.recommendedPreset ? finalReport.presets[finalReport.recommendedPreset] : null;
    if (bestStats) {
      uiStore.showToast(`Выбран пресет «${bestStats.labelRu}»: ${bestStats.avgFps ?? '—'} FPS (${bestStats.frameTimeMs ?? '—'} ms)`, 'success', 5500);
    }
  }
  return buildCurrentReport();
}

export async function runDiagnosticSweep(): Promise<DiagnosticSweepReport> {
  if (isSweepRunning.value || !tryAcquireDiagnosticExecutionLock('bottleneck-sweep')) {
    return buildCurrentReport();
  }
  const uiStore = useUIStore();
  const settingsStore = useSettingsStore();
  const prevTab = uiStore.activeTab;

  benchmarkTab.value = 'subsystems';
  isSweepRunning.value = true; sweepProgressPercent.value = 0; sweepRemainingSec.value = 16;
  if (uiStore.activeTab !== 'core') uiStore.activeTab = 'core';
  uiStore.showToast('Изоляция узлов рендера (Замеры 1–4, 16 с)...', 'info', 4200);

  const stageOrder: Array<1 | 2 | 3 | 4> = [1, 2, 3, 4];
  const stageDurationMs = 4000;
  const totalDurationMs = stageOrder.length * stageDurationMs;
  const startWall = performance.now();
  const timerId = window.setInterval(() => {
    const elapsed = performance.now() - startWall;
    sweepProgressPercent.value = Math.min(100, Math.round((elapsed / totalDurationMs) * 100));
    sweepRemainingSec.value = Math.max(0, Math.ceil((totalDurationMs - elapsed) / 1000));
  }, 200);

  persistReport();
  try {
    for (const st of stageOrder) {
      sweepCurrentStage.value = st;
      setBottleneckStageInternal(st);
      await new Promise((resolve) => setTimeout(resolve, stageDurationMs));
      finalizeStageBuffer(st, true);
    }
  } finally {
    window.clearInterval(timerId);
    sweepCurrentStage.value = null; sweepProgressPercent.value = 100; sweepRemainingSec.value = 0;
    setBottleneckStageInternal('auto');
    isSweepRunning.value = false;
    releaseDiagnosticExecutionLock('bottleneck-sweep');
    const finalReport = buildCurrentReport();
    if (settingsStore.graphicsConfig) {
      (settingsStore.graphicsConfig as any).legacy2dBackgroundStreams = finalReport.appliedProfile.legacy2dStreams;
      (settingsStore.graphicsConfig as any).perimeterPointLights = finalReport.appliedProfile.perimeterPointLights;
    }
    persistReport();
    if (prevTab !== 'core') uiStore.activeTab = prevTab;
    uiStore.showToast(`Диагностика узлов завершена: ${finalReport.stages[4].avgFps ?? '—'} FPS (${finalReport.stages[4].frameTimeMs ?? '—'} ms)`, 'success', 5000);
  }
  return buildCurrentReport();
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
    sweepProgressPercent, sweepRemainingSec, report, setDiagnosticStage, runDiagnosticSweep, runPresetBenchmark, systemStore,
  };
}
