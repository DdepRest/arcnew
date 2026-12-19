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
import { useSettingsStore } from '../stores/settings.store';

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
    expect(src).toContain('data-testid="export-full-diagnostics-json-btn"');
    expect(src).toContain('data-testid="switch-to-ultra-btn"');
    expect(src).toContain("settingsStore.applyGraphicsPreset('Ultra')");
  });
});
