import type {
  ReactorGpuAuditBridge,
  ReactorValidationCapturePort,
  Stage1AutomationController,
} from './reactor-diagnostics-types';

let activeAutomationController: Stage1AutomationController | null = null;
let activeValidationCapturePort: ReactorValidationCapturePort | null = null;
let activeGpuAuditBridge: ReactorGpuAuditBridge | null = null;
let completedFrameCount = 0;

interface PendingFrameWaiter {
  targetFrame: number;
  resolve: (completedFrame: number) => void;
  reject: (err: Error) => void;
  cleanup: () => void;
}

const activeFrameWaiters = new Set<PendingFrameWaiter>();

/**
 * Registers the DEV-only Stage1AutomationController instance.
 * Returns an identity-safe unregister closure.
 */
export function registerStage1AutomationController(
  controller: Stage1AutomationController | null
): () => void {
  activeAutomationController = controller;
  return () => {
    if (activeAutomationController === controller) {
      activeAutomationController = null;
    }
  };
}

export function getStage1AutomationController(): Stage1AutomationController | null {
  return activeAutomationController;
}

/**
 * Registers the Production-safe ReactorValidationCapturePort instance.
 * Returns an identity-safe unregister closure.
 */
export function registerReactorValidationCapturePort(
  port: ReactorValidationCapturePort | null
): () => void {
  activeValidationCapturePort = port;
  return () => {
    if (activeValidationCapturePort === port) {
      activeValidationCapturePort = null;
    }
  };
}

export function getReactorValidationCapturePort(): ReactorValidationCapturePort | null {
  return activeValidationCapturePort;
}

/**
 * Registers the module-scoped ReactorGpuAuditBridge instance.
 * Returns an identity-safe unregister closure.
 */
export function registerReactorGpuAuditBridge(
  bridge: ReactorGpuAuditBridge | null
): () => void {
  activeGpuAuditBridge = bridge;
  return () => {
    if (activeGpuAuditBridge === bridge) {
      activeGpuAuditBridge = null;
    }
  };
}

export function getReactorGpuAuditBridge(): ReactorGpuAuditBridge | null {
  return activeGpuAuditBridge;
}

/**
 * Increments the monotonic completed Reactor frame counter.
 * Strict O(1) fast path when no frame waiters are registered.
 */
export function recordReactorCompletedFrame(): void {
  completedFrameCount += 1;
  if (activeFrameWaiters.size === 0) return;

  for (const waiter of Array.from(activeFrameWaiters)) {
    if (completedFrameCount >= waiter.targetFrame) {
      waiter.cleanup();
      waiter.resolve(completedFrameCount);
    }
  }
}

export function getReactorCompletedFrameCount(): number {
  return completedFrameCount;
}

export function getPendingReactorFrameWaiterCount(): number {
  return activeFrameWaiters.size;
}

export class DiagnosticAbortError extends Error {
  constructor(message = 'Diagnostic run cancelled') {
    super(message);
    this.name = 'DiagnosticAbortError';
  }
}

export function isDiagnosticAbortError(err: unknown): err is DiagnosticAbortError {
  return (
    err instanceof DiagnosticAbortError ||
    Boolean(err && typeof err === 'object' && (err as { name?: unknown }).name === 'DiagnosticAbortError')
  );
}

/**
 * Waits until `count` NEW Reactor frames have completed after this call is invoked.
 * Never satisfied by previously completed frames.
 * Rejects immediately with `DiagnosticAbortError` when `signal` is or becomes aborted.
 */
export function waitForCompletedReactorFrames(
  count: number,
  options?: { timeoutMs?: number; signal?: AbortSignal }
): Promise<number> {
  const requiredDelta = Math.max(1, Math.ceil(Number.isFinite(count) ? count : 1));
  const startCount = completedFrameCount;
  const targetFrame = startCount + requiredDelta;
  const timeoutMs = options?.timeoutMs ?? 3000;
  const signal = options?.signal;

  if (signal?.aborted) {
    return Promise.reject(new DiagnosticAbortError('Reactor frame wait aborted'));
  }

  return new Promise<number>((resolve, reject) => {
    let timerId: ReturnType<typeof setTimeout> | null = null;
    let settled = false;

    const onAbort = () => {
      if (settled) return;
      cleanup();
      reject(new DiagnosticAbortError('Reactor frame wait aborted'));
    };

    const cleanup = () => {
      if (settled) return;
      settled = true;
      activeFrameWaiters.delete(waiter);
      if (timerId !== null) {
        clearTimeout(timerId);
        timerId = null;
      }
      if (signal) {
        signal.removeEventListener('abort', onAbort);
      }
    };

    const waiter: PendingFrameWaiter = {
      targetFrame,
      resolve,
      reject,
      cleanup,
    };

    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }

    if (timeoutMs > 0 && Number.isFinite(timeoutMs)) {
      timerId = setTimeout(() => {
        if (settled) return;
        cleanup();
        reject(
          new Error(
            `Timed out waiting for ${requiredDelta} completed Reactor frames after ${timeoutMs} ms`
          )
        );
      }, timeoutMs);
    }

    activeFrameWaiters.add(waiter);
  });
}

/**
 * Rejects and cleans up all pending frame waiters on WebGL context loss or Reactor disposal.
 */
export function cancelAllPendingReactorFrameWaiters(
  reason = 'Reactor instance disposed'
): void {
  if (activeFrameWaiters.size === 0) return;
  for (const waiter of Array.from(activeFrameWaiters)) {
    waiter.cleanup();
    waiter.reject(new Error(reason));
  }
}

export function resetReactorFrameCounterForTests(): void {
  cancelAllPendingReactorFrameWaiters('Reset for tests');
  completedFrameCount = 0;
}
