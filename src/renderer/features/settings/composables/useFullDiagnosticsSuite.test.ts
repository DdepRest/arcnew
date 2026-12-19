import { describe, it, expect, vi, beforeEach } from 'vitest';
import { createPinia, setActivePinia } from 'pinia';
import fs from 'fs';
import path from 'path';

const mocks = vi.hoisted(() => ({
  order: [] as string[],
  runMali: vi.fn(),
  cancelMali: vi.fn(),
  runLighting: vi.fn(),
  cancelLighting: vi.fn(),
  runUnified: vi.fn(),
  cancelUnified: vi.fn(),
}));

vi.mock('./useMaliBottleneckIsolation', () => ({
  runMaliBottleneckIsolation: mocks.runMali,
  cancelMaliBottleneckIsolation: mocks.cancelMali,
}));
vi.mock('./useLightingIsolationDiag', () => ({
  runLightingIsolationDiag: mocks.runLighting,
  cancelLightingIsolationDiag: mocks.cancelLighting,
}));
vi.mock('./useUnifiedGpuDiagnostics', () => ({
  runUnifiedGpuDiagnostics: mocks.runUnified,
  cancelUnifiedGpuDiagnostics: mocks.cancelUnified,
}));

import {
  FULL_DIAGNOSTICS_SCHEMA_VERSION,
  cancelFullDiagnosticsSuite,
  runFullDiagnosticsSuite,
} from './useFullDiagnosticsSuite';
import {
  countCapturedScreenshots,
  renderFullDiagnosticsHtmlReport,
  sanitizeFullDiagnosticsHtmlFilename,
} from '../logic/full-diagnostics-html-report';
import { useSettingsStore } from '../stores/settings.store';

const VALID_1X1_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=';

describe('useFullDiagnosticsSuite', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    mocks.order.length = 0;
    vi.clearAllMocks();
  });

  it('runs all 3 diagnostics sequentially and combines them into one arc-full-diag-v1 report', async () => {
    const store = useSettingsStore();
    store.applyGraphicsPreset('Ultra');

    mocks.runMali.mockImplementation(async () => {
      mocks.order.push('mali');
      return { schemaVersion: 'arc-100-v1', runState: 'completed', abortReason: null };
    });
    mocks.runLighting.mockImplementation(async () => {
      mocks.order.push('lighting');
      return { schemaVersion: 'arc-107-v1', runState: 'completed', abortReason: null };
    });
    mocks.runUnified.mockImplementation(async () => {
      mocks.order.push('gpu');
      return { schemaVersion: 'arc-068-v1', runState: 'completed', overallStatus: 'PASS', phases: [] };
    });

    const report = await runFullDiagnosticsSuite({ autoExportJson: false });
    expect(mocks.order).toEqual(['mali', 'lighting', 'gpu']);
    expect(report).not.toBeNull();
    expect(report!.schemaVersion).toBe(FULL_DIAGNOSTICS_SCHEMA_VERSION);
    expect(report!.runState).toBe('completed');
    expect(report!.savedPresetAtStart).toBe('Ultra');
    expect(report!.stages.bottleneckIsolation.status).toBe('completed');
    expect(report!.stages.lightingIsolation.status).toBe('completed');
    expect(report!.stages.gpuEnvironment.status).toBe('completed');
    expect(report!.stages.bottleneckIsolation.report?.schemaVersion).toBe('arc-100-v1');
    expect(report!.stages.lightingIsolation.report?.schemaVersion).toBe('arc-107-v1');
    expect(report!.stages.gpuEnvironment.report?.schemaVersion).toBe('arc-068-v1');
  });

  it('continues to stage 3 even when lighting preflight fails on non-Ultra profile', async () => {
    const store = useSettingsStore();
    store.applyGraphicsPreset('Eco');

    mocks.runMali.mockResolvedValue({ runState: 'completed', abortReason: null });
    mocks.runLighting.mockResolvedValue({
      runState: 'failed',
      abortReason: 'Preflight refused: dynamicPointLights must be full',
    });
    mocks.runUnified.mockResolvedValue({ runState: 'completed', overallStatus: 'PASS', phases: [] });

    const report = await runFullDiagnosticsSuite({ autoExportJson: false });
    expect(report!.runState).toBe('completed');
    expect(report!.stages.lightingIsolation.status).toBe('failed');
    expect(report!.stages.lightingIsolation.error).toContain('dynamicPointLights');
    expect(report!.stages.gpuEnvironment.status).toBe('completed');
  });

  it('stops subsequent stages immediately when cancelled during stage 1', async () => {
    mocks.runMali.mockImplementation(async () => {
      cancelFullDiagnosticsSuite();
      return { runState: 'cancelled', abortReason: 'Cancelled by user (full suite)' };
    });

    const report = await runFullDiagnosticsSuite({ autoExportJson: false });
    expect(mocks.cancelMali).toHaveBeenCalledTimes(1);
    expect(mocks.runLighting).not.toHaveBeenCalled();
    expect(mocks.runUnified).not.toHaveBeenCalled();
    expect(report!.runState).toBe('cancelled');
    expect(report!.stages.lightingIsolation.status).toBe('SKIPPED');
    expect(report!.stages.gpuEnvironment.status).toBe('SKIPPED');
  });

  it('keeps FullDiagnosticsCard.vue compliant with DiagnosticsSection layout and test ids', () => {
    const cardPath = path.resolve(__dirname, '../components/sections/system/FullDiagnosticsCard.vue');
    const src = fs.readFileSync(cardPath, 'utf8');
    expect(src).not.toContain('<SettingsGroup');
    expect(src).toContain('data-testid="full-diagnostics-card"');
    expect(src).toContain('data-testid="run-full-diagnostics-btn"');
    expect(src).toContain('data-testid="cancel-full-diagnostics-btn"');
    expect(src).toContain('data-testid="export-full-diagnostics-html-btn"');
    expect(src).toContain('data-testid="export-full-diagnostics-json-btn"');
    expect(src).toContain('data-testid="full-diagnostics-screenshots-grid"');
    expect(src).toContain('autoExportHtml: true');
    expect(src).toContain('data-testid="switch-to-ultra-btn"');
    expect(src).toContain("settingsStore.applyGraphicsPreset('Ultra')");
  });

  it('renders self-contained HTML report with CSP, XSS escaping, and validated PNG screenshots', () => {
    const report: any = {
      schemaVersion: FULL_DIAGNOSTICS_SCHEMA_VERSION,
      reportId: 'arc-full-diag-12345',
      generatedAtIso: '2026-12-19T00:00:00.000Z',
      totalDurationMs: 42000,
      runState: 'completed',
      savedPresetAtStart: 'Ultra',
      savedDynamicPointLightsAtStart: 'full',
      buildMeta: { version: '1.0.12', commit: 'abc1234', commitSource: 'git' },
      stages: {
        bottleneckIsolation: {
          status: 'completed',
          durationMs: 10000,
          error: null,
          report: {
            outcomeStatus: 'completed',
            totalDurationMs: 10000,
            restorationStatus: 'PASS',
            abortReason: null,
            environment: { gpuRenderer: 'Mali-G57 <script>alert(1)</script>', gpuTimerSupported: false },
            screeningResults: [
              {
                variantId: 'V1',
                label: 'Shadows off',
                status: 'MEASURED',
                skipReason: null,
                pairedBaselineP50Ms: 66.5,
                variantP50Ms: 64.0,
                deltaMedianMs: 2.5,
                deltaPercent: 3.76,
                fpsBeforeMedian: 15.04,
                fpsAfterMedian: 15.62,
              },
            ],
          },
        },
        lightingIsolation: {
          status: 'completed',
          durationMs: 12000,
          error: null,
          report: {
            outcomeStatus: 'no_significant_lighting_bottleneck_confirmed',
            restorationStatus: 'PASS',
            abortReason: null,
            inventorySummary: {
              totalLightsExpected: 21,
              studioLightCount: 5,
              dynamicLightCount: 16,
              groups: { trenchRectLights: { totalCount: 3, enabledCount: 0 } },
            },
            steps: [{ stepId: 'B0', p50FrameMs: 66.5, fpsMedian: 15.04 }],
            screeningResults: [
              {
                lightingVariantId: 'L1',
                label: 'Trench RectAreaLights',
                lightType: 'RectAreaLight',
                lightCount: 3,
                status: 'SKIPPED',
                skipReason: 'rect_area_unavailable',
                pairedBaselineP50Ms: null,
                variantP50Ms: null,
                deltaMedianMs: null,
                deltaPercent: null,
              },
            ],
            radiometricControlResults: [],
            coupledControlResult: null,
            restorationSteps: [{ stepId: 'R1', titleRu: 'Restore lights', status: 'PASS', detail: 'ok', errors: [] }],
            restorationErrors: [],
          },
        },
        gpuEnvironment: {
          status: 'completed',
          durationMs: 20000,
          error: null,
          report: {
            overallStatus: 'WARN',
            restorationStatus: 'PASS',
            advisoryRecommendedPreset: 'Eco',
            advisoryRecommendationReason: 'Advisory only',
            gpuCapabilities: {
              vendor: 'ARM',
              rendererName: 'Mali-G57 MC2',
              isWebGL2: true,
              isSoftwareGl: false,
              maxSamples: 4,
              supportsDisjointTimerQuery: false,
            },
            presetBenchmarks: [],
            aaVerifications: [],
            warnings: ['MSAA clamped'],
            restorationSteps: [],
            restorationErrors: [],
            lightingStages: [
              {
                index: 1,
                stageId: 'production-full',
                labelRu: 'Полный свет',
                status: 'PASS',
                diagnosticMode: 'off',
                grayscaleEnabled: false,
                activePbrTier: 'high',
                configDriftDetected: false,
                drawingBufferWidth: 1280,
                drawingBufferHeight: 720,
                hasSceneEnvironment: true,
                bloomPassEnabled: true,
                bloomPassStrength: 0.24,
                reason: null,
                screenshotDataUrl: VALID_1X1_PNG,
                pbrAudit: [],
              },
              {
                index: 2,
                stageId: 'bad-uri',
                labelRu: 'Плохой кадр',
                status: 'WARN',
                diagnosticMode: 'off',
                grayscaleEnabled: false,
                activePbrTier: 'high',
                configDriftDetected: false,
                drawingBufferWidth: null,
                drawingBufferHeight: null,
                hasSceneEnvironment: true,
                bloomPassEnabled: false,
                bloomPassStrength: 0,
                reason: 'invalid test uri',
                screenshotDataUrl: 'javascript:alert(1)',
                pbrAudit: [],
              },
            ],
          },
        },
      },
    };

    expect(countCapturedScreenshots(report)).toBe(1);
    expect(sanitizeFullDiagnosticsHtmlFilename('../evil/report')).toBe('evil-report.html');
    const html = renderFullDiagnosticsHtmlReport(report);
    expect(html).toContain('Content-Security-Policy');
    expect(html).toContain("script-src 'none'");
    expect(html).toContain(VALID_1X1_PNG);
    expect(html).not.toContain('javascript:alert(1)');
    expect(html).not.toContain('<script>alert(1)</script>');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(html).toContain('rect_area_unavailable');
    expect(html).toContain('trenchRectLights: <code>0/3</code>');
    expect(html).toContain('Скриншоты Реактора (1 / 2)');
    const l1RowMatch = html.match(/<tr data-variant-id="L1">[\s\S]*?<\/tr>/);
    expect(l1RowMatch).not.toBeNull();
    expect(l1RowMatch![0]).toContain('role_unknown / Роль не определена');
    expect(l1RowMatch![0]).toContain('>skipped<');
  });

  it('ARC-114 HTML renders all 12 verdicts, role_unknown, control_only, Stage 2 details, independent counters, drift %, IQR/samples, and escapes XSS', () => {
    const extractRow = (html: string, id: string): string => {
      const m = html.match(new RegExp(`<tr data-variant-id="${id}">[\\s\\S]*?<\\/tr>`));
      expect(m, `expected HTML row for ${id}`).not.toBeNull();
      return m![0];
    };

    const makeRow = (id: string, overrides: Record<string, unknown>) => ({
      lightingVariantId: id,
      label: `Group ${id}`,
      targetGroupId: 'trenchLights',
      lightType: 'PointLight',
      lightCount: 3,
      role: 'performance_ofat',
      isCoupled: false,
      coupledFactorNote: null,
      status: 'MEASURED',
      skipReason: null,
      baselinePreStepId: 'B0',
      variantStepId: id,
      baselinePostStepId: 'B1',
      baselinePreP50Ms: 66.5,
      baselinePostP50Ms: 66.5,
      pairedBaselineP50Ms: 66.5,
      variantP50Ms: 50.0,
      deltaMedianMs: 16.5,
      deltaPercent: 24.81,
      fpsBeforeMedian: 15.04,
      fpsAfterMedian: 20.0,
      deltaFps: 4.96,
      pairSpreadMs: 0.4,
      noiseFloorMs: 16.6,
      significanceThresholdMs: 24.9,
      baselineDriftRatio: 0.02,
      measurementReliable: true,
      unreliableReasons: [],
      significantCandidate: false,
      cpuUpdateDeltaMs: null,
      cpuSubmitDeltaMs: null,
      unaccountedGapChangeMs: null,
      drawCallsDelta: null,
      ...overrides,
    });

    const report: any = {
      schemaVersion: FULL_DIAGNOSTICS_SCHEMA_VERSION,
      reportId: 'arc-full-diag-arc114',
      generatedAtIso: '2026-12-19T10:00:00.000Z',
      totalDurationMs: 10000,
      runState: 'completed',
      savedPresetAtStart: 'Ultra',
      savedDynamicPointLightsAtStart: 'full',
      buildMeta: { version: '1.0.12', commit: 'abc1234', commitSource: 'git' },
      stages: {
        bottleneckIsolation: { status: 'SKIPPED', durationMs: 0, error: null, report: null },
        gpuEnvironment: { status: 'SKIPPED', durationMs: 0, error: null, report: null },
        lightingIsolation: {
          status: 'completed',
          durationMs: 10000,
          error: null,
          report: {
            outcomeStatus: 'completed_with_confirmed_lighting_bottleneck',
            restorationStatus: 'PASS',
            abortReason: null,
            inventorySummary: null,
            steps: [
              { stepId: 'B0', p50FrameMs: 66.5, fpsMedian: 15.04, iqrFrameMs: 16.6, sampleCount: 42 },
              { stepId: 'B1', p50FrameMs: 66.5, fpsMedian: 15.04, iqrFrameMs: 8.3, sampleCount: 39 },
            ],
            screeningResults: [
              makeRow('V_SKIP', { status: 'SKIPPED', skipReason: 'rect_area_unavailable' }),
              makeRow('V_ABORT', { status: 'ABORTED', skipReason: 'cancelled_mid_step' }),
              makeRow('V_UNREL', {
                status: 'UNRELIABLE',
                measurementReliable: false,
                baselineDriftRatio: 0.182,
                unreliableReasons: ['baseline_drift (18.2% > 15%)', '<script>alert(1)</script>'],
              }),
              makeRow('V_REL_UNK', { measurementReliable: undefined }),
              makeRow('V_NO_DELTA_NULL_T', { deltaMedianMs: null, significantCandidate: true }),
              makeRow('V_NO_DELTA_NULL_F', { deltaMedianMs: null, significantCandidate: false }),
              makeRow('V_NO_DELTA_NAN_T', { deltaMedianMs: Number.NaN, significantCandidate: true }),
              makeRow('V_NO_DELTA_NAN_F', { deltaMedianMs: Number.NaN, significantCandidate: false }),
              makeRow('V_VERDICT_MISS', { deltaMedianMs: 10, significantCandidate: undefined }),
              makeRow('V_CAND_1', { deltaMedianMs: 30, significanceThresholdMs: 20, significantCandidate: true }),
              makeRow('V_CAND_2', { deltaMedianMs: 28, significanceThresholdMs: 20, significantCandidate: true }),
              makeRow('V_CAND_3', { deltaMedianMs: 26, significanceThresholdMs: 20, significantCandidate: true }),
              makeRow('V_CAND_4', { deltaMedianMs: 25, significanceThresholdMs: 20, significantCandidate: true }),
              makeRow('V_NON_POS', { deltaMedianMs: 0, significantCandidate: true }),
              makeRow('V_NO_THR', { deltaMedianMs: 16.6, significanceThresholdMs: null, significantCandidate: false }),
              makeRow('V_NO_SPEED', { deltaMedianMs: -2.5, significantCandidate: false }),
              makeRow('V_BELOW', { deltaMedianMs: 16.6, significanceThresholdMs: 24.9, significantCandidate: false }),
              makeRow('V_BELOW_EQ', { deltaMedianMs: 24.9, significanceThresholdMs: 24.9, significantCandidate: false }),
              makeRow('V_NOT_SEL', { deltaMedianMs: 30, significanceThresholdMs: 20, significantCandidate: false }),
              makeRow('V_ROLE_MISS', { role: undefined, deltaMedianMs: 30, significantCandidate: true }),
              makeRow('V_ROLE_BAD', { role: 'mystery_role', deltaMedianMs: 30, significantCandidate: true }),
              makeRow('V_ROLE_SKIP', { role: undefined, status: 'SKIPPED', skipReason: 'missing_role_skip' }),
              makeRow('V_ROLE_ABORT', { role: 'unknown_role', status: 'ABORTED', skipReason: 'missing_role_abort' }),
            ],
            radiometricControlResults: [
              makeRow('L9', { role: 'radiometric_control', label: 'Studio Eco', deltaMedianMs: 20, significantCandidate: true }),
            ],
            coupledControlResult: makeRow('L_ALL_PERIPH', {
              role: 'coupled_control',
              label: 'All Peripheral',
              deltaMedianMs: 33,
              significantCandidate: true,
            }),
            // Deliberately mismatched with screeningPassedCount (4) to prove it is never used.
            confirmatoryCandidates: ['WRONG_SOURCE_ONLY'],
            confirmatoryResults: [
              {
                lightingVariantId: 'V_CAND_1',
                label: 'Group V_CAND_1',
                role: 'performance_ofat',
                reverseOrderIndex: 1,
                screeningDeltaMedianMs: 30,
                screeningDeltaPercent: 45,
                confirmatoryBaselinePreP50Ms: 66.5,
                confirmatoryBaselinePostP50Ms: 66.5,
                confirmatoryPairedBaselineP50Ms: 66.5,
                confirmatoryVariantP50Ms: 36.5,
                confirmatoryDeltaMedianMs: 30,
                confirmatoryDeltaPercent: 45.11,
                confirmatoryNoiseFloorMs: 8.3,
                confirmatorySignificanceThresholdMs: 12.45,
                confirmatoryBaselineDriftRatio: 0.042,
                measurementReliable: true,
                unreliableReasons: [],
                effectConfirmed: true,
                confirmationReason: 'Confirmed cleanly',
              },
              {
                lightingVariantId: 'V_CAND_2',
                label: 'Group V_CAND_2',
                role: 'performance_ofat',
                reverseOrderIndex: 2,
                screeningDeltaMedianMs: 28,
                screeningDeltaPercent: 42,
                confirmatoryBaselinePreP50Ms: 66.5,
                confirmatoryBaselinePostP50Ms: 66.5,
                confirmatoryPairedBaselineP50Ms: 66.5,
                confirmatoryVariantP50Ms: 52.0,
                confirmatoryDeltaMedianMs: 14.5,
                confirmatoryDeltaPercent: 21.8,
                confirmatoryNoiseFloorMs: 16.6,
                confirmatorySignificanceThresholdMs: 24.9,
                confirmatoryBaselineDriftRatio: 0.182,
                measurementReliable: false,
                unreliableReasons: ['<script>alert(1)</script>'],
                effectConfirmed: false,
                confirmationReason: 'Failed <script>alert(1)</script> threshold',
              },
              {
                lightingVariantId: 'V_CAND_3',
                label: 'Group V_CAND_3',
                role: 'performance_ofat',
                reverseOrderIndex: 3,
                screeningDeltaMedianMs: 26,
                screeningDeltaPercent: 39,
                confirmatoryBaselinePreP50Ms: 66.5,
                confirmatoryBaselinePostP50Ms: 66.5,
                confirmatoryPairedBaselineP50Ms: 66.5,
                confirmatoryVariantP50Ms: 66.0,
                confirmatoryDeltaMedianMs: 0.5,
                confirmatoryDeltaPercent: 0.75,
                confirmatoryNoiseFloorMs: 8.3,
                confirmatorySignificanceThresholdMs: 12.45,
                confirmatoryBaselineDriftRatio: 0.01,
                measurementReliable: true,
                unreliableReasons: [],
                effectConfirmed: false,
                confirmationReason: 'Below confirmatory threshold',
              },
            ],
            rankedConfirmedLightingGroups: [
              {
                rank: 1,
                lightingVariantId: 'V_CAND_1',
                label: 'Group V_CAND_1',
                targetGroupId: 'trenchLights',
                lightType: 'PointLight',
                lightCount: 3,
                screeningDeltaMedianMs: 30,
                screeningDeltaPercent: 45,
                confirmatoryDeltaMedianMs: 30,
                confirmatoryDeltaPercent: 45.11,
                averagedConfirmedDeltaMs: 30,
                cpuUpdateDeltaMs: null,
                cpuSubmitDeltaMs: null,
                unaccountedGapChangeMs: null,
                drawCallsDelta: null,
              },
            ],
            restorationSteps: [],
            restorationErrors: [],
            warnings: [],
          },
        },
      },
    };

    const html = renderFullDiagnosticsHtmlReport(report);

    expect(extractRow(html, 'V_SKIP')).toContain('>skipped<');
    expect(extractRow(html, 'V_SKIP')).toContain('rect_area_unavailable');
    expect(extractRow(html, 'V_ABORT')).toContain('>aborted<');

    const unrelRow = extractRow(html, 'V_UNREL');
    expect(unrelRow).toContain('>unreliable<');
    expect(unrelRow).toContain('baseline_drift (18.2% &gt; 15%)');
    expect(unrelRow).toContain('18.2%');
    expect(unrelRow).not.toContain('0.182%');
    expect(unrelRow).toContain('&lt;script&gt;alert(1)&lt;/script&gt;');
    expect(unrelRow).not.toContain('<script>alert(1)</script>');

    expect(extractRow(html, 'V_REL_UNK')).toContain('>reliability_unknown<');
    for (const id of ['V_NO_DELTA_NULL_T', 'V_NO_DELTA_NULL_F', 'V_NO_DELTA_NAN_T', 'V_NO_DELTA_NAN_F']) {
      const r = extractRow(html, id);
      expect(r).toContain('>no_delta_data<');
      expect(r).not.toContain('non_positive_delta');
      expect(r).not.toContain('below_threshold');
    }
    expect(extractRow(html, 'V_VERDICT_MISS')).toContain('>verdict_data_missing<');
    expect(extractRow(html, 'V_CAND_1')).toContain('>candidate<');
    expect(extractRow(html, 'V_NON_POS')).toContain('>non_positive_delta<');
    expect(extractRow(html, 'V_NON_POS')).not.toContain('no_speedup');

    const noThrRow = extractRow(html, 'V_NO_THR');
    expect(noThrRow).toContain('>no_threshold_data<');
    expect(noThrRow).not.toContain('below_threshold');

    const noSpeedRow = extractRow(html, 'V_NO_SPEED');
    expect(noSpeedRow).toContain('>no_speedup<');
    expect(noSpeedRow).not.toContain('non_positive_delta');

    const belowRow = extractRow(html, 'V_BELOW');
    expect(belowRow).toContain('>below_threshold<');
    expect(belowRow).toContain('bPre(IQR=16.60 ms, n=42)');
    expect(belowRow).toContain('bPost(IQR=8.30 ms, n=39)');
    expect(extractRow(html, 'V_BELOW_EQ')).toContain('>below_threshold<');
    expect(extractRow(html, 'V_NOT_SEL')).toContain('>not_selected<');

    expect(extractRow(html, 'V_ROLE_MISS')).toContain('role_unknown / Роль не определена');
    expect(extractRow(html, 'V_ROLE_MISS')).toContain('>role_unknown<');
    expect(extractRow(html, 'V_ROLE_BAD')).toContain('role_unknown / Роль не определена');
    expect(extractRow(html, 'V_ROLE_BAD')).toContain('>role_unknown<');
    expect(extractRow(html, 'V_ROLE_SKIP')).toContain('role_unknown / Роль не определена');
    expect(extractRow(html, 'V_ROLE_SKIP')).toContain('>skipped<');
    expect(extractRow(html, 'V_ROLE_ABORT')).toContain('role_unknown / Роль не определена');
    expect(extractRow(html, 'V_ROLE_ABORT')).toContain('>aborted<');

    expect(extractRow(html, 'L9')).toContain('control_only (excluded)');
    expect(extractRow(html, 'L_ALL_PERIPH')).toContain('control_only (excluded)');

    // Independent counters (4 passed screening, 3 Stage 2 results, 1 confirmed)
    expect(html).toContain('Прошли скрининг (<code>performance_ofat</code>): <strong>4</strong>');
    expect(html).toContain('Получили результат Stage 2: <strong>3</strong> (V_CAND_1, V_CAND_2, V_CAND_3)');
    expect(html).toContain('Подтверждены: <strong>1</strong>');
    expect(html).toContain('Лимит отбора Stage 2: <code>3</code>');
    expect(html).not.toContain('WRONG_SOURCE_ONLY');

    // Stage 2 XSS escaping & drift %
    expect(html).toContain('Failed &lt;script&gt;alert(1)&lt;/script&gt; threshold');
    expect(html).toContain('4.2%');
    expect(html).toContain('Обратное подтверждение ARC-107 (Stage 2)');
    expect(html).toContain('Рейтинг подтверждённых групп');
  });

  it('ARC-114 HTML handles both empty Stage 2 message branches and missing historical collections', () => {
    const baseSuite = (lightingReport: Record<string, unknown>): any => ({
      schemaVersion: FULL_DIAGNOSTICS_SCHEMA_VERSION,
      reportId: 'arc-full-diag-empty',
      generatedAtIso: '2026-12-19T10:00:00.000Z',
      totalDurationMs: 1000,
      runState: 'completed',
      savedPresetAtStart: 'Ultra',
      savedDynamicPointLightsAtStart: 'full',
      buildMeta: { version: '1.0.12', commit: 'abc1234', commitSource: 'git' },
      stages: {
        bottleneckIsolation: { status: 'SKIPPED', durationMs: 0, error: null, report: null },
        gpuEnvironment: { status: 'SKIPPED', durationMs: 0, error: null, report: null },
        lightingIsolation: { status: 'completed', durationMs: 1000, error: null, report: lightingReport },
      },
    });

    const missingHtml = renderFullDiagnosticsHtmlReport(
      baseSuite({
        outcomeStatus: 'no_significant_lighting_bottleneck_confirmed',
        restorationStatus: 'PASS',
        abortReason: null,
        inventorySummary: null,
        // Intentionally omit steps, screeningResults, radiometricControlResults,
        // confirmatoryCandidates, confirmatoryResults, rankedConfirmedLightingGroups,
        // warnings, restorationSteps, restorationErrors
      })
    );
    expect(missingHtml).toContain(
      'Stage 2 не требовался (прошли скрининг: 0, получили результат Stage 2: 0, подтверждены: 0)'
    );
    expect(missingHtml).toContain('Подтверждённых групп: 0');

    const interruptedHtml = renderFullDiagnosticsHtmlReport(
      baseSuite({
        outcomeStatus: 'aborted_or_failed',
        restorationStatus: 'PASS',
        abortReason: 'interrupted',
        inventorySummary: null,
        screeningResults: [
          {
            lightingVariantId: 'L2',
            label: 'Trench PointLights',
            role: 'performance_ofat',
            status: 'MEASURED',
            measurementReliable: true,
            significantCandidate: true,
            deltaMedianMs: 25,
            significanceThresholdMs: 12,
          },
        ],
        confirmatoryResults: [],
      })
    );
    expect(interruptedHtml).toContain(
      'Нет завершённых результатов Stage 2 (прошли скрининг: 1, получили результат Stage 2: 0, подтверждены: 0)'
    );
    expect(interruptedHtml).not.toContain('Stage 2 не требовался');
    expect(interruptedHtml).not.toContain('не запускался');
  });
});
