export const PERF_CONFIG_SCHEMA_VERSION = 2;

export type TargetFpsOption = 'auto' | '30' | '60' | '120' | '144' | 'unlimited';
export type PerfTargetFps = TargetFpsOption;

export interface PerfConfig {
  schemaVersion: number;
  targetFps: TargetFpsOption;
  disableVsync: boolean;
}

export interface PerfConfigLoadPayload extends PerfConfig {
  appliedDisableVsync?: boolean;
}

export interface NormalizePerfConfigResult {
  config: PerfConfig;
  migratedFromLegacy: boolean;
}

const VALID_TARGET_FPS = new Set<string>(['auto', '30', '60', '120', '144', 'unlimited']);

export function isValidTargetFpsOption(value: unknown): value is TargetFpsOption {
  return typeof value === 'string' && VALID_TARGET_FPS.has(value);
}

/**
 * Single source of truth for performance configuration normalization & one-time legacy migration.
 * Used identically across Main Process startup, IPC load/save, and Renderer settings hydration.
 *
 * Rules:
 * - schemaVersion >= 2: preserve valid targetFps ('auto'|'30'|'60'|'120'|'144'|'unlimited')
 *   and boolean disableVsync verbatim without reinterpretation.
 * - Legacy (missing schemaVersion or < 2): one-time migration stamped schemaVersion = 2:
 *   - 'unlimited', '65', '60', or invalid -> 'auto'
 *   - '30', '120', '144', 'auto' -> preserved
 *   - legacy disableVsync: true -> false (unified across Main, IPC and Renderer)
 */
export function normalizePerfConfig(raw: unknown): NormalizePerfConfigResult {
  const cfg = raw && typeof raw === 'object' ? (raw as Record<string, unknown>) : {};
  const rawVersion = typeof cfg.schemaVersion === 'number' && Number.isFinite(cfg.schemaVersion)
    ? cfg.schemaVersion
    : 0;

  if (rawVersion >= PERF_CONFIG_SCHEMA_VERSION) {
    const targetFps: TargetFpsOption = isValidTargetFpsOption(cfg.targetFps)
      ? cfg.targetFps
      : 'auto';
    const disableVsync = typeof cfg.disableVsync === 'boolean' ? cfg.disableVsync : false;
    return {
      config: {
        schemaVersion: PERF_CONFIG_SCHEMA_VERSION,
        targetFps,
        disableVsync,
      },
      migratedFromLegacy: false,
    };
  }

  let targetFps: TargetFpsOption = 'auto';
  if (
    cfg.targetFps === 'unlimited' ||
    cfg.targetFps === '65' ||
    cfg.targetFps === '60'
  ) {
    targetFps = 'auto';
  } else if (isValidTargetFpsOption(cfg.targetFps)) {
    targetFps = cfg.targetFps;
  }

  // Unified legacy disableVsync rule: reset legacy true -> false once during v1 -> v2 migration
  const disableVsync = false;

  return {
    config: {
      schemaVersion: PERF_CONFIG_SCHEMA_VERSION,
      targetFps,
      disableVsync,
    },
    migratedFromLegacy: true,
  };
}

export function serializePerfConfig(input: {
  targetFps: unknown;
  disableVsync: unknown;
}): PerfConfig {
  const targetFps: TargetFpsOption = isValidTargetFpsOption(input.targetFps)
    ? input.targetFps
    : 'auto';
  const disableVsync = typeof input.disableVsync === 'boolean' ? input.disableVsync : false;
  return {
    schemaVersion: PERF_CONFIG_SCHEMA_VERSION,
    targetFps,
    disableVsync,
  };
}

export function validateDisplayFrequencyHz(value: unknown): number | null {
  if (typeof value !== 'number' || !Number.isFinite(value)) return null;
  const rounded = Math.round(value);
  if (rounded < 24 || rounded > 360) return null;
  return rounded;
}
