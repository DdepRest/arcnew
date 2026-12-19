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
  });
});
