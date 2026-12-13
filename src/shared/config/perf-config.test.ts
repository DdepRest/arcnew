import { describe, it, expect } from 'vitest';
import {
  PERF_CONFIG_SCHEMA_VERSION,
  normalizePerfConfig,
  serializePerfConfig,
  validateDisplayFrequencyHz,
  isValidTargetFpsOption,
} from './perf-config';

describe('perf-config (ARC-097 schema v2 & migration)', () => {
  it('migrates legacy (<2) configs once and stamps schemaVersion = 2', () => {
    const legacyUnlimited = normalizePerfConfig({ targetFps: 'unlimited', disableVsync: true });
    expect(legacyUnlimited.migratedFromLegacy).toBe(true);
    expect(legacyUnlimited.config).toEqual({
      schemaVersion: PERF_CONFIG_SCHEMA_VERSION,
      targetFps: 'auto',
      disableVsync: false,
    });

    const legacy65 = normalizePerfConfig({ targetFps: '65', disableVsync: true });
    expect(legacy65.migratedFromLegacy).toBe(true);
    expect(legacy65.config.targetFps).toBe('auto');
    expect(legacy65.config.disableVsync).toBe(false);

    const legacy60 = normalizePerfConfig({ schemaVersion: 1, targetFps: '60', disableVsync: true });
    expect(legacy60.migratedFromLegacy).toBe(true);
    expect(legacy60.config.targetFps).toBe('auto');
    expect(legacy60.config.disableVsync).toBe(false);

    const legacy144 = normalizePerfConfig({ targetFps: '144', disableVsync: true });
    expect(legacy144.migratedFromLegacy).toBe(true);
    expect(legacy144.config.targetFps).toBe('144');
    expect(legacy144.config.disableVsync).toBe(false);
  });

  it('preserves v2 configs verbatim including unlimited, 60, and disableVsync = true', () => {
    for (const targetFps of ['auto', '30', '60', '120', '144', 'unlimited'] as const) {
      const res = normalizePerfConfig({
        schemaVersion: 2,
        targetFps,
        disableVsync: true,
      });
      expect(res.migratedFromLegacy).toBe(false);
      expect(res.config).toEqual({
        schemaVersion: 2,
        targetFps,
        disableVsync: true,
      });
    }
  });

  it('falls back safely on invalid or missing inputs', () => {
    expect(normalizePerfConfig(null).config).toEqual({
      schemaVersion: 2,
      targetFps: 'auto',
      disableVsync: false,
    });
    expect(normalizePerfConfig({ schemaVersion: 2, targetFps: '999', disableVsync: 'yes' }).config).toEqual({
      schemaVersion: 2,
      targetFps: 'auto',
      disableVsync: false,
    });
    expect(isValidTargetFpsOption('120')).toBe(true);
    expect(isValidTargetFpsOption('65')).toBe(false);
  });

  it('serializes with schemaVersion = 2 and preserves explicit options', () => {
    expect(serializePerfConfig({ targetFps: 'unlimited', disableVsync: true })).toEqual({
      schemaVersion: 2,
      targetFps: 'unlimited',
      disableVsync: true,
    });
    expect(serializePerfConfig({ targetFps: 'invalid', disableVsync: 1 })).toEqual({
      schemaVersion: 2,
      targetFps: 'auto',
      disableVsync: false,
    });
  });

  it('validates display frequency bounds [24..360] Hz', () => {
    expect(validateDisplayFrequencyHz(59.94)).toBe(60);
    expect(validateDisplayFrequencyHz(143.98)).toBe(144);
    expect(validateDisplayFrequencyHz(24)).toBe(24);
    expect(validateDisplayFrequencyHz(360)).toBe(360);
    expect(validateDisplayFrequencyHz(0)).toBeNull();
    expect(validateDisplayFrequencyHz(-60)).toBeNull();
    expect(validateDisplayFrequencyHz(23)).toBeNull();
    expect(validateDisplayFrequencyHz(361)).toBeNull();
    expect(validateDisplayFrequencyHz(Number.NaN)).toBeNull();
    expect(validateDisplayFrequencyHz(null)).toBeNull();
    expect(validateDisplayFrequencyHz('144')).toBeNull();
  });
});
