import { ref, readonly, type Ref } from 'vue';

export type DiagnosticLockOwner =
  | 'arc065'
  | 'preset-benchmark'
  | 'bottleneck-sweep'
  | 'unified-gpu-diag'
  | 'mali-isolation-diag'
  | 'lighting-isolation-diag';

let currentLockOwner: DiagnosticLockOwner | null = null;
const lockOwnerRef = ref<DiagnosticLockOwner | null>(null);

export const activeDiagnosticLockOwner: Readonly<Ref<DiagnosticLockOwner | null>> =
  readonly(lockOwnerRef);

/**
 * Attempts to acquire the shared diagnostic execution lock.
 * Returns true if the lock was free and is now owned by `owner`.
 * Returns false if any owner (including the same owner) already holds the lock.
 */
export function tryAcquireDiagnosticExecutionLock(
  owner: DiagnosticLockOwner
): boolean {
  if (currentLockOwner !== null) {
    return false;
  }
  currentLockOwner = owner;
  lockOwnerRef.value = owner;
  return true;
}

/**
 * Releases the shared diagnostic execution lock if currently held by `owner`.
 * Idempotent and ignores release attempts from non-owners.
 */
export function releaseDiagnosticExecutionLock(
  owner: DiagnosticLockOwner
): void {
  if (currentLockOwner === owner) {
    currentLockOwner = null;
    lockOwnerRef.value = null;
  }
}

/**
 * Returns the current owner of the diagnostic execution lock, or null if unlocked.
 */
export function getDiagnosticLockOwner(): DiagnosticLockOwner | null {
  return currentLockOwner;
}

/**
 * Returns true when the active lock owner requires transient graphics isolation
 * (blocking user-triggered store mutations and sync watcher persistence while allowing
 * programmatic restoration via restoreDiagnosticStateSnapshot).
 */
export function isTransientGraphicsLockOwner(
  owner: DiagnosticLockOwner | null = getDiagnosticLockOwner()
): boolean {
  return (
    owner === 'unified-gpu-diag' ||
    owner === 'mali-isolation-diag' ||
    owner === 'lighting-isolation-diag'
  );
}

