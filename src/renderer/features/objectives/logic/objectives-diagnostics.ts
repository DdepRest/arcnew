export type DiagnosticsFeedStatus = 'idle' | 'loading' | 'ready' | 'empty' | 'error';

export interface ObjectiveCoherenceData {
  coherenceIndex: number | null;
  epCount: number | null;
  xpCount: number | null;
  spCount: number | null;
  stabilityDrift: number | null;
  explorationFreedom: boolean | null;
  suppressionSensitivity: string | null;
}

export interface ObjectiveEntropyState {
  entropy: number | null;
  state: string | null;
  autoApprove: boolean | null;
  systemMode: string | null;
  rateThrottleFactor: number | null;
  coherenceIndex: number | null;
  coherenceData: ObjectiveCoherenceData | null;
}

export interface RollbackImpactPreview {
  preflightStatus?: 'available' | 'unavailable';
  actionCount?: number;
  decisionCount?: number;
  actionTypes?: string[];
  filesystemImpact?: string;
  failurePolicy?: string;
}

export function createEmptyEntropyState(): ObjectiveEntropyState {
  return {
    entropy: null,
    state: null,
    autoApprove: null,
    systemMode: null,
    rateThrottleFactor: null,
    coherenceIndex: null,
    coherenceData: null
  };
}

export function finiteOrNull(val: unknown): number | null {
  return typeof val === 'number' && Number.isFinite(val) ? val : null;
}

export function normalizeEntropyState(raw: unknown): ObjectiveEntropyState | null {
  if (!raw || typeof raw !== 'object') return null;
  const src = raw as Record<string, any>;
  const rawCoherence = src.coherenceData && typeof src.coherenceData === 'object'
    ? (src.coherenceData as Record<string, any>)
    : null;
  return {
    entropy: finiteOrNull(src.entropy),
    state: typeof src.state === 'string' && src.state.trim() ? src.state : null,
    autoApprove: typeof src.autoApprove === 'boolean' ? src.autoApprove : null,
    systemMode: typeof src.systemMode === 'string' && src.systemMode.trim() ? src.systemMode : null,
    rateThrottleFactor: finiteOrNull(src.rateThrottleFactor),
    coherenceIndex: finiteOrNull(src.coherenceIndex ?? rawCoherence?.coherenceIndex),
    coherenceData: rawCoherence
      ? {
          coherenceIndex: finiteOrNull(rawCoherence.coherenceIndex),
          epCount: finiteOrNull(rawCoherence.epCount),
          xpCount: finiteOrNull(rawCoherence.xpCount),
          spCount: finiteOrNull(rawCoherence.spCount),
          stabilityDrift: finiteOrNull(rawCoherence.stabilityDrift),
          explorationFreedom: typeof rawCoherence.explorationFreedom === 'boolean'
            ? rawCoherence.explorationFreedom
            : null,
          suppressionSensitivity: typeof rawCoherence.suppressionSensitivity === 'string' && rawCoherence.suppressionSensitivity.trim()
            ? rawCoherence.suppressionSensitivity
            : null
        }
      : null
  };
}

export function resolveArrayFeedStatus(items: unknown): DiagnosticsFeedStatus {
  if (!Array.isArray(items)) return 'error';
  return items.length > 0 ? 'ready' : 'empty';
}

export function createInFlightGuard() {
  let activePromise: Promise<void> | null = null;

  return {
    isInFlight(): boolean {
      return activePromise !== null;
    },
    run(task: () => Promise<void>): Promise<void> {
      if (activePromise) return activePromise;
      const promise = task().finally(() => {
        if (activePromise === promise) {
          activePromise = null;
        }
      });
      activePromise = promise;
      return promise;
    }
  };
}

export function requiresRollbackAcknowledgment(impactPreview?: RollbackImpactPreview | null): boolean {
  return !impactPreview || impactPreview.preflightStatus !== 'available';
}

export function canConfirmRollback(
  impactPreview: RollbackImpactPreview | null | undefined,
  acknowledgedUnavailablePreflight: boolean,
  isRollingBack: boolean
): boolean {
  if (isRollingBack) return false;
  if (requiresRollbackAcknowledgment(impactPreview)) {
    return acknowledgedUnavailablePreflight;
  }
  return true;
}

export interface DiagnosticsFeedResult<T> {
  status: DiagnosticsFeedStatus;
  error: string | null;
  data: T;
}

export async function fetchArrayFeed(
  fetcher: (() => Promise<unknown>) | undefined,
  missingMessage: string,
  invalidMessage: string,
  fallbackError: string
): Promise<DiagnosticsFeedResult<any[]>> {
  if (!fetcher) {
    return { status: 'error', error: missingMessage, data: [] };
  }
  try {
    const raw = await fetcher();
    const status = resolveArrayFeedStatus(raw);
    return {
      status,
      error: status === 'error' ? invalidMessage : null,
      data: Array.isArray(raw) ? raw : []
    };
  } catch (err: any) {
    return {
      status: 'error',
      error: err?.message || fallbackError,
      data: []
    };
  }
}

export async function fetchEntropyFeed(
  fetcher: (() => Promise<unknown>) | undefined
): Promise<DiagnosticsFeedResult<ObjectiveEntropyState>> {
  if (!fetcher) {
    return { status: 'error', error: 'Метод objectiveGetEntropyState недоступен.', data: createEmptyEntropyState() };
  }
  try {
    const normalized = normalizeEntropyState(await fetcher());
    if (normalized) {
      return {
        status: normalized.entropy !== null || normalized.state !== null ? 'ready' : 'empty',
        error: null,
        data: normalized
      };
    }
    return { status: 'empty', error: null, data: createEmptyEntropyState() };
  } catch (err: any) {
    return {
      status: 'error',
      error: err?.message || 'Ошибка чтения состояния энтропии.',
      data: createEmptyEntropyState()
    };
  }
}

export function hasPopulatedDiagnosticsData<T>(data: T): boolean {
  if (Array.isArray(data)) return data.length > 0;
  if (data && typeof data === 'object') {
    const ent = data as Record<string, unknown>;
    return (
      ent.entropy !== null ||
      ent.state !== null ||
      ent.autoApprove !== null ||
      ent.systemMode !== null ||
      ent.coherenceIndex !== null ||
      ent.coherenceData !== null
    );
  }
  return false;
}

export function applyRefreshFeedResult<T>(
  prevStatus: DiagnosticsFeedStatus,
  prevData: T,
  result: DiagnosticsFeedResult<T>
): DiagnosticsFeedResult<T> {
  if (result.status === 'error') {
    const keepPrevious =
      prevStatus === 'ready' ||
      (prevStatus === 'error' && hasPopulatedDiagnosticsData(prevData));
    return {
      status: 'error',
      error: result.error,
      data: keepPrevious ? prevData : result.data
    };
  }
  return result;
}

export interface DiagnosticsStatusState {
  status: DiagnosticsFeedStatus;
  error: string | null;
}

export function markRefreshFailure(err: unknown, fallback = 'Ошибка загрузки данных целей.'): DiagnosticsStatusState {
  const message = (err as any)?.message || fallback;
  return { status: 'error', error: String(message) };
}
