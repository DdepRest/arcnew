import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import fs from 'fs';
import path from 'path';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent, h, watch } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import { createPinia, setActivePinia } from 'pinia';
import { useUIStore } from '../../../../../stores/ui.store';
import { useSettingsStore } from '../../../stores/settings.store';
import { GRAPHICS_STORAGE_KEYS } from '../../../logic/graphics-presets';
import {
  getDiagnosticLockOwner,
  releaseDiagnosticExecutionLock,
  tryAcquireDiagnosticExecutionLock,
  activeDiagnosticLockOwner,
  type DiagnosticLockOwner,
} from '../../../logic/diagnostic-execution-lock';
import {
  recordDiagnosticFrameSample,
  registerBottleneckRawSampleListener,
  resetBenchmarkRunStateForTests,
  runDiagnosticSweep,
  runPresetBenchmark,
  useRenderBottleneckDiag,
} from '../../../composables/useRenderBottleneckDiag';
import { searchSettingsInRegistry } from '../../../composables/useSettingsSearch';
import {
  DIAGNOSTIC_SCENARIOS,
  buildBenchmarkExportPayload,
  hasSavedBenchmarkDataForMode,
  isUserDiagnosticScenarioLocked,
  mapLockOwnerToScenario,
  resetSelectedDiagnosticScenarioForTests,
  resolveActiveDiagnosticScenario,
  resolveBenchmarkDisplayState,
  resolveBenchmarkGroupViewModel,
  resolveBenchmarkVerdictPresentation,
  resolveSavedReportCoverage,
  resolveScenarioForSearchTarget,
  selectedScenario,
} from './diagnostic-center.config';

function compileSfcTemplate(relPath: string) {
  const fullPath = path.resolve(__dirname, relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const { descriptor, errors } = parseSfc(src, { filename: fullPath });
  expect(errors).toEqual([]);
  const compiled = compileTemplate({
    source: descriptor.template!.content,
    filename: fullPath,
    id: fullPath,
    compilerOptions: {
      mode: 'function',
      isTS: true,
      expressionPlugins: ['typescript'],
    },
  });
  expect(compiled.errors).toEqual([]);
  const transpiled = ts.transpileModule(compiled.code, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.None,
    },
  });
  return new Function('Vue', transpiled.outputText)(VueRuntime);
}

function readLocalSource(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, relPath), 'utf8');
}

const PassThrough = defineComponent({
  props: ['title', 'subtitle', 'indexLabel', 'badgeText', 'description', 'label', 'tech', 'statusLabel', 'statusTone', 'items'],
  setup(_props, { slots }) {
    return () => h('div', [slots.summary?.(), slots.default?.()]);
  },
});

describe('ARC-102 Unified Diagnostics Center & Atomic Benchmark Staging', () => {
  let storageMap: Record<string, string>;

  beforeEach(() => {
    setActivePinia(createPinia());
    storageMap = {};
    vi.stubGlobal('localStorage', {
      getItem: (k: string) => (k in storageMap ? storageMap[k] : null),
      setItem: (k: string, v: string) => {
        storageMap[k] = String(v);
      },
      removeItem: (k: string) => {
        delete storageMap[k];
      },
      clear: () => {
        storageMap = {};
      },
    });
    for (const owner of ['arc065', 'preset-benchmark', 'bottleneck-sweep', 'unified-gpu-diag', 'mali-isolation-diag'] as DiagnosticLockOwner[]) {
      releaseDiagnosticExecutionLock(owner);
    }
    resetSelectedDiagnosticScenarioForTests();
    resetBenchmarkRunStateForTests();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    for (const owner of ['arc065', 'preset-benchmark', 'bottleneck-sweep', 'unified-gpu-diag', 'mali-isolation-diag'] as DiagnosticLockOwner[]) {
      releaseDiagnosticExecutionLock(owner);
    }
  });

  it('defaults to bottleneck-isolation, never persists selectedScenario to localStorage, and resolves locks accurately', () => {
    expect(selectedScenario.value).toBe('bottleneck-isolation');
    expect(resolveActiveDiagnosticScenario(selectedScenario.value, null)).toBe('bottleneck-isolation');

    selectedScenario.value = 'gpu-environment';
    expect(Object.keys(storageMap)).toHaveLength(0);

    expect(mapLockOwnerToScenario('mali-isolation-diag')).toBe('bottleneck-isolation');
    expect(mapLockOwnerToScenario('unified-gpu-diag')).toBe('gpu-environment');
    expect(mapLockOwnerToScenario('preset-benchmark')).toBe('render-benchmark');
    expect(mapLockOwnerToScenario('bottleneck-sweep')).toBe('render-benchmark');
    expect(mapLockOwnerToScenario('arc065')).toBeNull();

    expect(resolveActiveDiagnosticScenario('gpu-environment', 'arc065')).toBe('gpu-environment');
    expect(isUserDiagnosticScenarioLocked('arc065')).toBe(false);
    expect(isUserDiagnosticScenarioLocked('preset-benchmark')).toBe(true);
    expect(resolveActiveDiagnosticScenario('bottleneck-isolation', 'preset-benchmark')).toBe('render-benchmark');
  });

  it('updates selectedScenario synchronously on flush:sync lock watcher before runner switches uiStore.activeTab to core', () => {
    const uiStore = useUIStore();
    uiStore.activeTab = 'settings';
    const trace: string[] = [];

    const stop = watch(
      activeDiagnosticLockOwner,
      (owner) => {
        const mapped = mapLockOwnerToScenario(owner);
        if (mapped) {
          selectedScenario.value = mapped;
          trace.push(`scenario:${mapped}:tab:${uiStore.activeTab}`);
        }
      },
      { flush: 'sync' }
    );

    expect(tryAcquireDiagnosticExecutionLock('unified-gpu-diag')).toBe(true);
    uiStore.activeTab = 'core';
    trace.push(`tab:${uiStore.activeTab}`);

    expect(selectedScenario.value).toBe('gpu-environment');
    expect(trace).toEqual(['scenario:gpu-environment:tab:settings', 'tab:core']);
    stop();
  });

  it('finds all 3 scenarios in settings-registry.json and prioritizes exact targetId over ambiguous query text', () => {
    const maliSearch = searchSettingsInRegistry('узкие места mali');
    expect(maliSearch.detailedResults.some((r) => r.id === 'system.diag.mali_isolation')).toBe(true);

    const gpuSearch = searchSettingsInRegistry('webgl2 окружение gpu');
    expect(gpuSearch.detailedResults.some((r) => r.id === 'system.diag.gpu_environment')).toBe(true);

    const benchSearch = searchSettingsInRegistry('профили графики бенчмарк');
    expect(benchSearch.detailedResults.some((r) => r.id === 'system.diag.render_stage_mode')).toBe(true);

    // Exact target ID wins even if query contains another scenario keyword
    expect(resolveScenarioForSearchTarget('system.diag.gpu_environment', 'mali benchmark')).toBe('gpu-environment');
    expect(resolveScenarioForSearchTarget('system.diag.mali_isolation', 'eco ultra')).toBe('bottleneck-isolation');
    expect(resolveScenarioForSearchTarget('system.diag.render_stage_mode', 'gpu webgl2')).toBe('render-benchmark');
    // Unrelated group-02 row ID does not switch scenario
    expect(resolveScenarioForSearchTarget('system.diag.status', 'cpu ram')).toBeNull();
    // Free-text query fallback works when targetId equals query or is absent
    expect(resolveScenarioForSearchTarget(null, 'pointlight частицы')).toBe('render-benchmark');
  });

  it('compiles all 5 SFC templates, removes nested SettingsGroups/(Windows) labels, preserves data-testids, and gates DEV ARC-065', async () => {
    const selectorFn = compileSfcTemplate('./DiagnosticScenarioSelector.vue');
    const maliFn = compileSfcTemplate('./MaliBottleneckIsolationCard.vue');
    const gpuFn = compileSfcTemplate('./UnifiedGpuDiagnosticsCard.vue');
    const benchFn = compileSfcTemplate('./DiagnosticsRenderBenchmarkGroup.vue');
    const sectionFn = compileSfcTemplate('./DiagnosticsSection.vue');
    expect(selectorFn).toBeTypeOf('function');
    expect(maliFn).toBeTypeOf('function');
    expect(gpuFn).toBeTypeOf('function');
    expect(benchFn).toBeTypeOf('function');
    expect(sectionFn).toBeTypeOf('function');

    const maliSrc = readLocalSource('./MaliBottleneckIsolationCard.vue');
    const gpuSrc = readLocalSource('./UnifiedGpuDiagnosticsCard.vue');
    const benchSrc = readLocalSource('./DiagnosticsRenderBenchmarkGroup.vue');
    const sectionSrc = readLocalSource('./DiagnosticsSection.vue');

    expect(maliSrc).not.toContain('<SettingsGroup');
    expect(gpuSrc).not.toContain('<SettingsGroup');
    expect(benchSrc).not.toContain('<SettingsGroup');
    expect(gpuSrc).not.toContain('(Windows)');
    expect(benchSrc).not.toContain('window.confirm');

    for (const id of ['mali-isolation-card', 'run-mali-isolation-btn', 'cancel-mali-isolation-btn', 'export-mali-json-btn', 'copy-mali-md-btn']) {
      expect(maliSrc).toContain(`data-testid="${id}"`);
    }
    for (const id of ['unified-gpu-diagnostics-card', 'phase5-lighting-preset-select', 'run-unified-gpu-diag-btn', 'cancel-unified-gpu-diag-btn', 'export-unified-gpu-html-btn']) {
      expect(gpuSrc).toContain(`data-testid="${id}"`);
    }
    expect(sectionSrc).toContain('import.meta.env.DEV');
    expect(sectionSrc).toContain('ReactorDiagnosticsPanel.vue');
    expect(sectionSrc).toContain('v-show="activeScenario === \'bottleneck-isolation\'"');
    expect(sectionSrc).toContain('v-show="activeScenario === \'gpu-environment\'"');
    expect(sectionSrc).toContain('v-show="activeScenario === \'render-benchmark\'"');

    const selectorHtml = await renderToString(
      createSSRApp(
        defineComponent({
          setup: () => ({
            scenarios: DIAGNOSTIC_SCENARIOS,
            activeScenario: 'gpu-environment',
            disabled: false,
            tabRefs: {},
            setTabRef: () => {},
            selectScenario: () => {},
            handleKeydown: () => {},
          }),
          render: selectorFn,
        })
      )
    );
    expect(selectorHtml).toContain('role="tablist"');
    expect(selectorHtml).toContain('aria-label="Сценарии диагностики"');
    expect(selectorHtml).toContain('data-testid="diag-scenario-tab-gpu-environment"');
    expect(selectorHtml).toContain('aria-selected="true"');
    expect(selectorHtml).toContain('tabindex="0"');
    expect(selectorHtml).toContain('tabindex="-1"');

    // Render all key DiagnosticsRenderBenchmarkGroup states cleanly
    const diag = useRenderBottleneckDiag();
    const renderBenchState = async (overrides: Record<string, unknown>) => {
      const tab = (overrides.benchmarkTab as 'presets' | 'subsystems') || 'presets';
      const activeReport = (overrides.report as any) || diag.report.value;
      const savedForMode =
        typeof overrides.hasSavedSamples === 'boolean'
          ? overrides.hasSavedSamples
          : hasSavedBenchmarkDataForMode(activeReport, tab);
      const outcome = (overrides.lastRunOutcome as any) || 'idle';
      const cov = (overrides.lastRunCoverage as any) ?? null;
      const running = Boolean(overrides.isSweepRunning);
      const state = resolveBenchmarkDisplayState(running, outcome, savedForMode, tab, cov);
      const prevBlock = (state === 'failed' || state === 'completed_empty') && savedForMode;
      const detailsVisible = state !== 'running' && (prevBlock || (state !== 'failed' && state !== 'completed_empty'));
      const dispCov =
        state === 'completed_with_samples' && cov?.mode === tab
          ? cov
          : resolveSavedReportCoverage(activeReport, tab);

      return renderToString(
        createSSRApp(
          defineComponent({
            components: { PassThrough },
            setup: () => ({
              isDiagLocked: false,
              store: { graphicsPreset: 'Balanced', applyGraphicsPreset: () => {} },
              benchmarkTab: tab,
              activeStage: 'auto',
              isSweepRunning: running,
              sweepCurrentStage: null,
              sweepCurrentPreset: null,
              sweepProgressPercent: 0,
              sweepRemainingSec: 0,
              report: activeReport,
              lastRunOutcome: outcome,
              lastRunError: null,
              lastRunCoverage: cov,
              displayedCoverage: dispCov,
              hasSavedSamples: savedForMode,
              showPreviousSavedBlock: prevBlock,
              showDetailsDisclosure: detailsVisible,
              presetIds: ['Eco', 'Balanced', 'HighFidelity', 'Cinematic', 'Ultra'],
              stageOptions: [],
              isConfirmationOpen: false,
              isDiagJsonCopied: false,
              modeWarningText: 'Тест ~16 с',
              effectiveErrorText: overrides.lastRunError ?? null,
              displayState: state,
              verdictPresentation: resolveBenchmarkVerdictPresentation(
                activeReport,
                tab,
                state === 'completed_with_samples' && cov?.mode === tab ? cov : dispCov
              ),
              tabBtnClass: () => '',
              switchBenchmarkMode: () => {},
              handleConfirmRun: () => {},
              handleCopyDiagJson: () => {},
              formatDelta: () => '—',
              fmtScalar: () => '—',
              setDiagnosticStage: () => {},
              ...overrides,
            }),
            render: benchFn,
          })
        )
      );
    };

    expect(await renderBenchState({ isConfirmationOpen: true })).toContain('data-testid="benchmark-confirm-box"');

    // running: ONLY progressbar + stage/time; NO verdict card, NO JSON export, NO <details>
    const runningHtml = await renderBenchState({
      isSweepRunning: true,
      sweepCurrentPreset: 'Balanced',
      sweepProgressPercent: 40,
      sweepRemainingSec: 9,
      hasSavedSamples: true,
    });
    expect(runningHtml).toContain('role="progressbar"');
    expect(runningHtml).not.toContain('data-testid="benchmark-verdict-card"');
    expect(runningHtml).not.toContain('data-testid="copy-benchmark-json-btn"');
    expect(runningHtml).not.toContain('Подробная таблица замеров');

    // failed without saved data: error banner + JSON export; NO verdict card, NO <details>
    const failedEmptyHtml = await renderBenchState({
      lastRunOutcome: 'failed',
      lastRunError: 'GPU reset',
      lastRunCoverage: { mode: 'presets', measuredCount: 0, totalCount: 5, label: '0/5', isComplete: false, rawFrameCount: 0 },
      hasSavedSamples: false,
    });
    expect(failedEmptyHtml).toContain('data-testid="benchmark-failed-banner"');
    expect(failedEmptyHtml).toContain('data-testid="copy-benchmark-json-btn"');
    expect(failedEmptyHtml).not.toContain('data-testid="benchmark-verdict-card"');
    expect(failedEmptyHtml).not.toContain('data-testid="benchmark-previous-saved-block"');
    expect(failedEmptyHtml).not.toContain('<details class="group');

    // completed_empty with saved data: empty-run banner + JSON export + explicitly labeled previous report
    const emptyWithSavedHtml = await renderBenchState({
      lastRunOutcome: 'completed_empty',
      lastRunCoverage: { mode: 'presets', measuredCount: 0, totalCount: 5, label: '0/5', isComplete: false, rawFrameCount: 0 },
      hasSavedSamples: true,
    });
    expect(emptyWithSavedHtml).toContain('data-testid="benchmark-empty-run-banner"');
    expect(emptyWithSavedHtml).toContain('data-testid="copy-benchmark-json-btn"');
    expect(emptyWithSavedHtml).toContain('data-testid="benchmark-previous-saved-block"');
    expect(emptyWithSavedHtml).toContain('Сохранённый отчёт предыдущего запуска');
    expect(emptyWithSavedHtml).not.toContain('data-testid="benchmark-verdict-card"');
  });

  it('commits preset benchmark atomically with 5/5 coverage, applies recommendedPreset, updates activePreset, and exports metadata', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
    const uiStore = useUIStore();
    const settingsStore = useSettingsStore();
    uiStore.activeTab = 'settings';
    settingsStore.applyGraphicsPreset('Eco');

    const diag = useRenderBottleneckDiag();
    const rawTapSamples: number[] = [];
    const unsub = registerBottleneckRawSampleListener((s) => {
      if (s.fps !== null) rawTapSamples.push(s.fps);
    });

    const runPromise = runPresetBenchmark();
    // Immediately switches tab and acquires lock without touching saved presets yet
    expect(uiStore.activeTab).toBe('core');
    expect(getDiagnosticLockOwner()).toBe('preset-benchmark');
    expect(diag.report.value.presets.Eco.samplesCount).toBe(0);

    const fpsMap = [60, 60, 58, 42, 30];
    for (let step = 0; step < 5; step++) {
      await vi.advanceTimersByTimeAsync(1000);
      recordDiagnosticFrameSample({
        fps: fpsMap[step],
        frameTime: Number((1000 / fpsMap[step]).toFixed(1)),
        threeUpdateTime: 2.1,
        drawCalls: 45,
        particleCount: 100,
      });
      // Still isolated during run!
      expect(diag.report.value.presets.Eco.samplesCount).toBe(0);
      await vi.advanceTimersByTimeAsync(2200);
    }

    const finalReport = await runPromise;
    unsub();

    expect(rawTapSamples).toHaveLength(5);
    expect(diag.lastRunOutcome.value).toBe('completed_with_samples');
    expect(diag.lastRunCoverage.value).toMatchObject({ mode: 'presets', measuredCount: 5, totalCount: 5, label: '5/5', isComplete: true, rawFrameCount: 5 });
    expect(finalReport.recommendedPreset).toBe('HighFidelity');
    expect(settingsStore.graphicsPreset).toBe('HighFidelity');
    expect(finalReport.activePreset).toBe('HighFidelity');
    expect(JSON.parse(storageMap.arc_render_diag_report_v5).activePreset).toBe('HighFidelity');
    expect(uiStore.activeTab).toBe('settings');
    expect(getDiagnosticLockOwner()).toBeNull();

    const payload = buildBenchmarkExportPayload(finalReport, diag.lastRunOutcome.value, diag.lastRunCoverage.value, diag.lastRunError.value, 'presets');
    expect(payload.exportMetadata.lastRunOutcome).toBe('completed_with_samples');
    expect(payload.exportMetadata.savedMeasurementsFromLastRun).toBe(true);
    expect(payload.exportMetadata.incompleteOrAbortedRun).toBe(false);
    expect(payload.exportMetadata.coverage).toMatchObject({ mode: 'presets', measuredCount: 5, totalCount: 5, label: '5/5', isComplete: true, rawFrameCount: 5 });
    expect('lastRunCoverage' in payload.exportMetadata).toBe(false);
    expect(payload.report.recommendedPreset).toBe('HighFidelity');
  });

  it('sets completed_empty on 0 frames, preserves prior saved data, and restores original graphics config', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
    const uiStore = useUIStore();
    const settingsStore = useSettingsStore();
    uiStore.activeTab = 'settings';
    settingsStore.applyGraphicsPreset('Balanced');
    settingsStore.updateGraphicsParam('bloomStrength', 123);

    // Seed pre-existing successful report in state/localStorage via a complete stage sweep
    const preSweep = runDiagnosticSweep();
    for (let st = 0; st < 4; st++) {
      await vi.advanceTimersByTimeAsync(1000);
      recordDiagnosticFrameSample({ fps: 60, frameTime: 16.5, threeUpdateTime: 1.5, drawCalls: 40, particleCount: 88 });
      await vi.advanceTimersByTimeAsync(3000);
    }
    await preSweep;
    const savedBeforeEmpty = storageMap.arc_render_diag_report_v5;

    // Now run preset benchmark with ZERO frames emitted
    const emptyPresetRun = runPresetBenchmark();
    await vi.advanceTimersByTimeAsync(5 * 3200 + 50);
    await emptyPresetRun;

    const diag = useRenderBottleneckDiag();
    expect(diag.lastRunOutcome.value).toBe('completed_empty');
    expect(diag.lastRunCoverage.value).toMatchObject({ measuredCount: 0, rawFrameCount: 0, isComplete: false });
    expect(storageMap.arc_render_diag_report_v5).toBe(savedBeforeEmpty);
    // Original user graphics preset and custom tweak restored!
    expect(settingsStore.graphicsPreset).toBe('Balanced');
    expect(settingsStore.graphicsConfig.bloomStrength).toBe(123);
    expect(storageMap[GRAPHICS_STORAGE_KEYS.presetV10]).toBe('Balanced');
    expect(uiStore.activeTab).toBe('settings');
  });

  it('handles partial 3/5 and warmup-only 0/5 runs honestly without auto-applying or mixing old measurements', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
    const settingsStore = useSettingsStore();
    settingsStore.applyGraphicsPreset('Balanced');

    // Run 1: full 5/5 benchmark
    const first = runPresetBenchmark();
    for (let step = 0; step < 5; step++) {
      await vi.advanceTimersByTimeAsync(1000);
      recordDiagnosticFrameSample({ fps: 60, frameTime: 16.5, threeUpdateTime: 1.2, drawCalls: 30, particleCount: 60 });
      await vi.advanceTimersByTimeAsync(2200);
    }
    await first;
    expect(settingsStore.graphicsPreset).toBe('Ultra');

    // Run 2: partial 3/5 (only steps 0, 1, 2 get post-warmup samples; steps 3, 4 get none)
    settingsStore.applyGraphicsPreset('Eco');
    const partial = runPresetBenchmark();
    for (let step = 0; step < 5; step++) {
      await vi.advanceTimersByTimeAsync(1000);
      if (step < 3) {
        recordDiagnosticFrameSample({ fps: 55, frameTime: 18.0, threeUpdateTime: 1.4, drawCalls: 30, particleCount: 60 });
      }
      await vi.advanceTimersByTimeAsync(2200);
    }
    const partialReport = await partial;
    const diag = useRenderBottleneckDiag();
    expect(diag.lastRunOutcome.value).toBe('completed_with_samples');
    expect(diag.lastRunCoverage.value).toMatchObject({ measuredCount: 3, totalCount: 5, label: '3/5', isComplete: false, rawFrameCount: 3 });
    // Steps 3 and 4 MUST be null (never mixed with Run 1's Ultra/Cinematic numbers!)
    expect(partialReport.presets.Cinematic.avgFps).toBeNull();
    expect(partialReport.presets.Ultra.avgFps).toBeNull();
    // Graphics preset restored to pre-run Eco, NOT switched to HighFidelity!
    expect(settingsStore.graphicsPreset).toBe('Eco');
    expect(resolveBenchmarkVerdictPresentation(partialReport, 'presets', diag.lastRunCoverage.value).isPartialWarning).toBe(true);

    // Run 3: warmup-only frame (arrives at +200ms < 750ms) => rawFrameCount=1, coverage=0/5 => completed_with_samples
    const warmupOnly = runPresetBenchmark();
    for (let step = 0; step < 5; step++) {
      if (step === 0) {
        await vi.advanceTimersByTimeAsync(200);
        recordDiagnosticFrameSample({ fps: 59, frameTime: 16.9, threeUpdateTime: 1.1, drawCalls: 30, particleCount: 60 });
        await vi.advanceTimersByTimeAsync(3000);
      } else {
        await vi.advanceTimersByTimeAsync(3200);
      }
    }
    const warmupReport = await warmupOnly;
    expect(diag.lastRunOutcome.value).toBe('completed_with_samples');
    expect(diag.lastRunCoverage.value).toMatchObject({ measuredCount: 0, totalCount: 5, label: '0/5', isComplete: false, rawFrameCount: 1 });
    expect(resolveBenchmarkVerdictPresentation(warmupReport, 'presets', diag.lastRunCoverage.value).headline).toContain('0/5');
  });

  it('rolls back staging, storage, and user graphics state on mid-run failure without throwing unhandled rejections or overwriting saved report', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
    const uiStore = useUIStore();
    const settingsStore = useSettingsStore();
    uiStore.activeTab = 'settings';
    settingsStore.applyGraphicsPreset('Balanced');
    settingsStore.updateGraphicsParam('bloomStrength', 111);

    // Seed valid saved report first
    const seed = runPresetBenchmark();
    for (let step = 0; step < 5; step++) {
      await vi.advanceTimersByTimeAsync(1000);
      recordDiagnosticFrameSample({ fps: 48, frameTime: 20.8, threeUpdateTime: 2.0, drawCalls: 40, particleCount: 60 });
      await vi.advanceTimersByTimeAsync(2200);
    }
    await seed;
    settingsStore.applyGraphicsPreset('Balanced');
    settingsStore.updateGraphicsParam('bloomStrength', 111);
    const savedBeforeFail = storageMap.arc_render_diag_report_v5;

    const origApply = settingsStore.applyGraphicsPreset;
    vi.spyOn(settingsStore, 'applyGraphicsPreset').mockImplementation((preset) => {
      if (preset === 'HighFidelity') {
        throw new Error('Synthetic driver crash at C:\\private\\driver.ts');
      }
      origApply(preset);
    });

    const failing = runPresetBenchmark();
    const caughtPromise = failing.catch((err) => err);
    await vi.advanceTimersByTimeAsync(1000);
    recordDiagnosticFrameSample({ fps: 60, frameTime: 16.6, threeUpdateTime: 1.5, drawCalls: 35, particleCount: 60 });
    await vi.advanceTimersByTimeAsync(2200);
    await vi.advanceTimersByTimeAsync(1000);
    recordDiagnosticFrameSample({ fps: 58, frameTime: 17.2, threeUpdateTime: 1.6, drawCalls: 35, particleCount: 60 });
    await vi.advanceTimersByTimeAsync(2200);

    const err = await caughtPromise;
    expect(err).toBeInstanceOf(Error);

    const diag = useRenderBottleneckDiag();
    expect(diag.lastRunOutcome.value).toBe('failed');
    expect(diag.lastRunError.value).toContain('[path]');
    expect(diag.lastRunCoverage.value?.measuredCount).toBe(2);
    expect(storageMap.arc_render_diag_report_v5).toBe(savedBeforeFail);
    expect(diag.report.value.presets.Eco.avgFps).toBe(48);
    expect(settingsStore.graphicsPreset).toBe('Balanced');
    expect(settingsStore.graphicsConfig.bloomStrength).toBe(111);
    expect(getDiagnosticLockOwner()).toBeNull();
    expect(uiStore.activeTab).toBe('settings');
  });

  it('keeps prior outcome untouched on lock conflict and sets activeMode=auto before persisting stage sweep', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
    const diag = useRenderBottleneckDiag();

    // Complete a partial 2/4 stage sweep cleanly
    const partialStages = runDiagnosticSweep();
    for (let st = 0; st < 4; st++) {
      await vi.advanceTimersByTimeAsync(1000);
      if (st < 2) {
        recordDiagnosticFrameSample({ fps: 55, frameTime: 18.0, threeUpdateTime: 1.5, drawCalls: 30, particleCount: 88 });
      }
      await vi.advanceTimersByTimeAsync(3000);
    }
    const partialReport = await partialStages;
    expect(partialReport.activeMode).toBe('auto');
    expect(JSON.parse(storageMap.arc_render_diag_report_v5).activeMode).toBe('auto');
    expect(diag.lastRunCoverage.value?.label).toBe('2/4');
    expect(resolveBenchmarkVerdictPresentation(partialReport, 'subsystems', diag.lastRunCoverage.value).headline).toContain('Недостаточно данных');

    // Lock conflict must NOT wipe lastRunOutcome or lastRunCoverage
    expect(tryAcquireDiagnosticExecutionLock('unified-gpu-diag')).toBe(true);
    await runPresetBenchmark();
    expect(diag.lastRunOutcome.value).toBe('completed_with_samples');
    expect(diag.lastRunCoverage.value?.label).toBe('2/4');
  });

  it('binds benchmark displayState to active tab mode and enforces full JSON export metadata contract across idle/failed/empty', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
    const diag = useRenderBottleneckDiag();

    // 1. Idle export with saved report in presets must compute coverage from saved report (never null)
    const presetRun = runPresetBenchmark();
    for (let step = 0; step < 5; step++) {
      await vi.advanceTimersByTimeAsync(1000);
      recordDiagnosticFrameSample({ fps: 60, frameTime: 16.6, threeUpdateTime: 1.5, drawCalls: 40, particleCount: 80 });
      await vi.advanceTimersByTimeAsync(2200);
    }
    const seededReport = await presetRun;

    // Simulate switching to subsystems when stages have NO saved samples:
    expect(hasSavedBenchmarkDataForMode(seededReport, 'presets')).toBe(true);
    expect(hasSavedBenchmarkDataForMode(seededReport, 'subsystems')).toBe(false);
    expect(
      resolveBenchmarkDisplayState(
        false,
        diag.lastRunOutcome.value,
        hasSavedBenchmarkDataForMode(seededReport, 'subsystems'),
        'subsystems',
        diag.lastRunCoverage.value
      )
    ).toBe('empty');

    // Now seed stages separately, run presets again => subsystems must resolve to 'saved' (NOT 'completed_with_samples')
    const stageRun = runDiagnosticSweep();
    for (let st = 0; st < 4; st++) {
      await vi.advanceTimersByTimeAsync(1000);
      recordDiagnosticFrameSample({ fps: 55, frameTime: 18.0, threeUpdateTime: 1.4, drawCalls: 30, particleCount: 88 });
      await vi.advanceTimersByTimeAsync(3000);
    }
    await stageRun;

    const presetRun2 = runPresetBenchmark();
    for (let step = 0; step < 5; step++) {
      await vi.advanceTimersByTimeAsync(1000);
      recordDiagnosticFrameSample({ fps: 59, frameTime: 16.9, threeUpdateTime: 1.5, drawCalls: 40, particleCount: 80 });
      await vi.advanceTimersByTimeAsync(2200);
    }
    const bothSavedReport = await presetRun2;
    expect(
      resolveBenchmarkDisplayState(
        false,
        'completed_with_samples',
        hasSavedBenchmarkDataForMode(bothSavedReport, 'subsystems'),
        'subsystems',
        { mode: 'presets', measuredCount: 5, totalCount: 5, label: '5/5', isComplete: true, rawFrameCount: 5 }
      )
    ).toBe('saved');

    // 2. JSON export metadata contract across idle / completed_empty / failed
    const idlePayload = buildBenchmarkExportPayload(bothSavedReport, 'idle', null, null, 'presets');
    expect(idlePayload.exportMetadata.savedMeasurementsFromLastRun).toBe(false);
    expect(idlePayload.exportMetadata.incompleteOrAbortedRun).toBe(false);
    expect(idlePayload.exportMetadata.coverage).toMatchObject({
      mode: 'presets',
      measuredCount: 5,
      totalCount: 5,
      label: '5/5',
      isComplete: true,
      rawFrameCount: 5,
    });

    const emptyPayload = buildBenchmarkExportPayload(
      bothSavedReport,
      'completed_empty',
      { mode: 'subsystems', measuredCount: 0, totalCount: 4, label: '0/4', isComplete: false, rawFrameCount: 0 },
      null,
      'subsystems'
    );
    expect(emptyPayload.exportMetadata.savedMeasurementsFromLastRun).toBe(false);
    expect(emptyPayload.exportMetadata.incompleteOrAbortedRun).toBe(false);
    expect(emptyPayload.exportMetadata.coverage.label).toBe('0/4');

    const failedPayload = buildBenchmarkExportPayload(
      bothSavedReport,
      'failed',
      { mode: 'presets', measuredCount: 2, totalCount: 5, label: '2/5', isComplete: false, rawFrameCount: 2 },
      'WebGL context lost',
      'presets'
    );
    expect(failedPayload.exportMetadata.savedMeasurementsFromLastRun).toBe(false);
    expect(failedPayload.exportMetadata.incompleteOrAbortedRun).toBe(true);
    expect(failedPayload.exportMetadata.lastRunError).toBe('WebGL context lost');
    expect(failedPayload.exportMetadata.coverage.label).toBe('2/5');
  });

  it('uses displayedCoverage for verdictPresentation when saved report has raw frames without valid FPS after empty/failed run or mode switch', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'performance', 'Date'] });
    const settingsStore = useSettingsStore();
    settingsStore.applyGraphicsPreset('Balanced');
    const diag = useRenderBottleneckDiag();

    // Seed saved presets report with post-warmup raw frames without valid FPS (samplesCount > 0, avgFps === null)
    const rawOnlyPresetsRun = runPresetBenchmark();
    for (let step = 0; step < 5; step++) {
      if (step === 0) {
        await vi.advanceTimersByTimeAsync(1000);
        recordDiagnosticFrameSample({ fps: null, frameTime: 16.9, threeUpdateTime: 1.1, drawCalls: 30, particleCount: 60 });
        await vi.advanceTimersByTimeAsync(2200);
      } else {
        await vi.advanceTimersByTimeAsync(3200);
      }
    }
    const rawOnlyReport = await rawOnlyPresetsRun;
    expect(rawOnlyReport.presets.Eco.samplesCount).toBe(1);
    expect(rawOnlyReport.presets.Eco.avgFps).toBeNull();

    // Case 1a: subsequent run finishes empty (0 frames) => completed_empty in same mode
    const emptyPresetsRun = runPresetBenchmark();
    await vi.advanceTimersByTimeAsync(5 * 3200 + 50);
    await emptyPresetsRun;
    expect(diag.lastRunOutcome.value).toBe('completed_empty');
    expect(diag.lastRunCoverage.value?.rawFrameCount).toBe(0);

    const afterEmptyVm = resolveBenchmarkGroupViewModel(
      diag.report.value,
      'presets',
      false,
      diag.lastRunOutcome.value,
      diag.lastRunCoverage.value
    );
    expect(afterEmptyVm.displayState).toBe('completed_empty');
    expect(afterEmptyVm.showPreviousSavedBlock).toBe(true);
    expect(afterEmptyVm.displayedCoverage.rawFrameCount).toBe(1);
    expect(afterEmptyVm.verdictPresentation.isPartialWarning).toBe(true);
    expect(afterEmptyVm.verdictPresentation.headline).toBe('Кадры получены без валидных замеров FPS (0/5)');

    // Case 1b: subsequent run fails with 0 frames => failed in same mode
    const afterFailedVm = resolveBenchmarkGroupViewModel(
      rawOnlyReport,
      'presets',
      false,
      'failed',
      { mode: 'presets', measuredCount: 0, totalCount: 5, label: '0/5', isComplete: false, rawFrameCount: 0 }
    );
    expect(afterFailedVm.displayState).toBe('failed');
    expect(afterFailedVm.showPreviousSavedBlock).toBe(true);
    expect(afterFailedVm.displayedCoverage.rawFrameCount).toBe(1);
    expect(afterFailedVm.verdictPresentation.isPartialWarning).toBe(true);
    expect(afterFailedVm.verdictPresentation.headline).toBe('Кадры получены без валидных замеров FPS (0/5)');

    // Case 2: same saved raw-frame report viewed after running & switching from the other mode
    const stagesRun = runDiagnosticSweep();
    for (let st = 0; st < 4; st++) {
      await vi.advanceTimersByTimeAsync(1000);
      recordDiagnosticFrameSample({ fps: 60, frameTime: 16.5, threeUpdateTime: 1.3, drawCalls: 30, particleCount: 70 });
      await vi.advanceTimersByTimeAsync(3000);
    }
    const combinedReport = await stagesRun;
    expect(diag.lastRunCoverage.value?.mode).toBe('subsystems');

    const switchedBackToPresetsVm = resolveBenchmarkGroupViewModel(
      combinedReport,
      'presets',
      false,
      diag.lastRunOutcome.value,
      diag.lastRunCoverage.value
    );
    expect(switchedBackToPresetsVm.displayState).toBe('saved');
    expect(switchedBackToPresetsVm.displayedCoverage).toMatchObject({ mode: 'presets', measuredCount: 0, rawFrameCount: 1 });
    expect(switchedBackToPresetsVm.verdictPresentation.isPartialWarning).toBe(true);
    expect(switchedBackToPresetsVm.verdictPresentation.headline).toBe('Кадры получены без валидных замеров FPS (0/5)');

    // Verify rendered component HTML displays matching previous-saved coverage and raw-frame verdict (not "не выполнялись")
    const benchFn = compileSfcTemplate('./DiagnosticsRenderBenchmarkGroup.vue');
    const html = await renderToString(
      createSSRApp(
        defineComponent({
          setup: () => ({
            isDiagLocked: false,
            store: { graphicsPreset: 'Balanced', applyGraphicsPreset: () => {} },
            benchmarkTab: 'presets',
            activeStage: 'auto',
            isSweepRunning: false,
            sweepCurrentStage: null,
            sweepCurrentPreset: null,
            sweepProgressPercent: 0,
            sweepRemainingSec: 0,
            report: combinedReport,
            lastRunOutcome: 'completed_empty',
            lastRunError: null,
            lastRunCoverage: { mode: 'presets', measuredCount: 0, totalCount: 5, label: '0/5', isComplete: false, rawFrameCount: 0 },
            ...afterEmptyVm,
            presetIds: ['Eco', 'Balanced', 'HighFidelity', 'Cinematic', 'Ultra'],
            stageOptions: [],
            isConfirmationOpen: false,
            isDiagJsonCopied: false,
            effectiveErrorText: null,
            tabBtnClass: () => '',
            switchBenchmarkMode: () => {},
            handleConfirmRun: () => {},
            handleCopyDiagJson: () => {},
            formatDelta: () => '—',
            fmtScalar: () => '—',
            setDiagnosticStage: () => {},
          }),
          render: benchFn,
        })
      )
    );
    expect(html).toContain('data-testid="benchmark-previous-saved-block"');
    expect(html).toContain('кадров: 1');
    expect(html).toContain('Кадры получены без валидных замеров FPS (0/5)');
    expect(html).not.toContain('Замеры профилей графики не выполнялись');

    // Symmetric check for subsystems mode: raw frames without valid FPS after failed/empty run & mode switch
    const rawStagesReport = {
      ...combinedReport,
      stages: {
        ...combinedReport.stages,
        1: { ...combinedReport.stages[1], samplesCount: 2, avgFps: null, minFps: null, frameTimeMs: null },
        2: { ...combinedReport.stages[2], samplesCount: 0, avgFps: null, minFps: null, frameTimeMs: null },
        3: { ...combinedReport.stages[3], samplesCount: 0, avgFps: null, minFps: null, frameTimeMs: null },
        4: { ...combinedReport.stages[4], samplesCount: 0, avgFps: null, minFps: null, frameTimeMs: null },
      },
    };
    const subsystemsAfterEmptyVm = resolveBenchmarkGroupViewModel(
      rawStagesReport,
      'subsystems',
      false,
      'completed_empty',
      { mode: 'subsystems', measuredCount: 0, totalCount: 4, label: '0/4', isComplete: false, rawFrameCount: 0 }
    );
    expect(subsystemsAfterEmptyVm.displayedCoverage.rawFrameCount).toBe(2);
    expect(subsystemsAfterEmptyVm.verdictPresentation.isPartialWarning).toBe(true);
    expect(subsystemsAfterEmptyVm.verdictPresentation.headline).toBe('Кадры получены без валидных замеров этапов (0/4)');

    const subsystemsAfterSwitchVm = resolveBenchmarkGroupViewModel(
      rawStagesReport,
      'subsystems',
      false,
      'completed_with_samples',
      { mode: 'presets', measuredCount: 5, totalCount: 5, label: '5/5', isComplete: true, rawFrameCount: 5 }
    );
    expect(subsystemsAfterSwitchVm.displayState).toBe('saved');
    expect(subsystemsAfterSwitchVm.displayedCoverage.rawFrameCount).toBe(2);
    expect(subsystemsAfterSwitchVm.verdictPresentation.isPartialWarning).toBe(true);
    expect(subsystemsAfterSwitchVm.verdictPresentation.headline).toBe('Кадры получены без валидных замеров этапов (0/4)');
  });

  it('ARC-140 Stage 1: keeps compactOnMobile opt-in and renders FullDiagnosticsCard before telemetry and collapsed advanced disclosure', async () => {
    const headerFn = compileSfcTemplate('../../SettingsSectionHeader.vue');
    const headerSrc = readLocalSource('../../SettingsSectionHeader.vue');
    const sectionSrc = readLocalSource('./DiagnosticsSection.vue');
    const cardSrc = readLocalSource('./FullDiagnosticsCard.vue');

    // compactOnMobile defaults to false
    expect(headerSrc).toContain('compactOnMobile?: boolean');
    expect(headerSrc).toContain('compactOnMobile: false');

    const DummyIcon = defineComponent({ render: () => h('svg', { 'data-icon': 'true' }) });
    const HeaderComp = defineComponent({
      components: { ChevronRight: DummyIcon, ChevronDown: DummyIcon },
      props: [
        'title', 'icon', 'eyebrow', 'categoryLabel', 'description',
        'blockCountText', 'statusLabel', 'statusTone', 'variant',
        'iconColor', 'isCollapsed', 'collapsible', 'compactOnMobile',
      ],
      setup: (p) => ({
        title: p.title,
        icon: p.icon,
        eyebrow: p.eyebrow,
        categoryLabel: p.categoryLabel,
        description: p.description,
        blockCountText: p.blockCountText,
        statusLabel: p.statusLabel,
        statusTone: p.statusTone,
        variant: p.variant,
        iconColor: p.iconColor,
        isCollapsed: p.isCollapsed,
        collapsible: p.collapsible,
        compactOnMobile: p.compactOnMobile,
        statusTextClasses: 'text-[var(--arc-text-muted)]',
        statusDotClasses: 'bg-[var(--arc-text-muted)]',
      }),
      render: headerFn,
    });
    const renderHeader = async (compactOnMobile: boolean) =>
      renderToString(
        createSSRApp(
          defineComponent({
            render: () =>
              h(
                HeaderComp,
                {
                  title: 'Диагностика и логи',
                  icon: DummyIcon,
                  eyebrow: '',
                  categoryLabel: 'Система · Подсистема 03',
                  description: 'Описание секции',
                  blockCountText: '2 функциональные группы',
                  statusLabel: 'ОЖИДАНИЕ ЗАМЕРА',
                  statusTone: 'off',
                  variant: 'workspace',
                  iconColor: '',
                  isCollapsed: false,
                  collapsible: false,
                  compactOnMobile,
                },
                { actions: () => h('button', 'Действие') }
              ),
          })
        )
      );

    // Default (compactOnMobile: false) keeps desktop/mobile rendering unchanged
    const defaultHtml = await renderHeader(false);
    expect(defaultHtml).not.toContain('hidden md:flex');
    expect(defaultHtml).not.toContain('hidden md:block');
    expect(defaultHtml).toContain('Система · Подсистема 03');
    expect(defaultHtml).toContain('Описание секции');
    expect(defaultHtml).toContain('ОЖИДАНИЕ ЗАМЕРА');
    expect(defaultHtml).toContain('Действие');

    // Opt-in compactOnMobile hides eyebrow, icon, and description below md while keeping title, status & actions
    const compactHtml = await renderHeader(true);
    expect(compactHtml).toContain('hidden md:flex');
    expect(compactHtml).toContain('hidden md:block');
    expect(compactHtml).toContain('Диагностика и логи');
    expect(compactHtml).toContain('ОЖИДАНИЕ ЗАМЕРА');
    expect(compactHtml).toContain('Действие');
    expect(compactHtml).toContain('md:text-[23px]');
    expect(compactHtml).toContain('flex-wrap');

    // DiagnosticsSection action-first structure and contracts
    expect(sectionSrc).toContain('compactOnMobile');
    expect(sectionSrc).not.toContain('SettingsSummaryStrip');
    expect(sectionSrc).not.toContain('Одна кнопка запускает все проверки');
    expect(cardSrc).not.toContain('ПОЛНАЯ ДИАГНОСТИКА (HTML СО СКРИНШОТАМИ)');
    expect(cardSrc).not.toContain('Одна кнопка запускает все проверки');
    expect(cardSrc).toContain('data-testid="full-diagnostics-card"');
    expect(cardSrc).toContain('data-testid="run-full-diagnostics-btn"');
    expect(cardSrc).toContain('data-testid="switch-to-ultra-btn"');

    const disclosureSrc = readLocalSource('../../primitives/SettingsDisclosure.vue');
    expect(disclosureSrc).toContain('testId?: string');
    expect(disclosureSrc).toContain(':data-testid="testId"');

    const headerIdx = sectionSrc.indexOf('<SettingsSectionHeader');
    const cardIdx = sectionSrc.indexOf('<FullDiagnosticsCard');
    const telemetryIdx = sectionSrc.indexOf('id="system.diag.status"');
    const disclosureIdx = sectionSrc.indexOf('testId="advanced-diagnostics-disclosure"');
    const disclosureCloseIdx = sectionSrc.indexOf('</SettingsDisclosure>', disclosureIdx);
    const exportIdx = sectionSrc.indexOf('id="system.diag.export_json"');

    expect(headerIdx).toBeGreaterThan(-1);
    expect(cardIdx).toBeGreaterThan(headerIdx);
    expect(telemetryIdx).toBeGreaterThan(cardIdx);
    expect(disclosureIdx).toBeGreaterThan(telemetryIdx);
    expect(disclosureCloseIdx).toBeGreaterThan(disclosureIdx);
    expect(exportIdx).toBeGreaterThan(disclosureCloseIdx);
    expect(cardIdx).toBeLessThan(disclosureIdx);
    const disclosureOpenTagStart = sectionSrc.lastIndexOf('<SettingsDisclosure', disclosureIdx);
    const disclosureOpenTag = sectionSrc.slice(disclosureOpenTagStart, sectionSrc.indexOf('>', disclosureIdx) + 1);
    expect(disclosureOpenTag).not.toMatch(/\bdefault-?open\b/i);
  });
});
