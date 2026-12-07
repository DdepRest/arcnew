import { ref, readonly, type Ref } from 'vue';

export type DiagnosticLockOwner =
  | 'arc065'
  | 'preset-benchmark'
  | 'bottleneck-sweep'
  | 'unified-gpu-diag';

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

