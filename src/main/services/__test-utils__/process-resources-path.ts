export interface IsolatedProcessResourcesPathHandle {
  /** Sets the isolated process.resourcesPath value for the active test */
  set(value: string | undefined): void;
  /** Gets the current isolated process.resourcesPath value */
  get(): string | undefined;
  /** Unconditionally restores the original globalThis.process reference */
  restore(): void;
}

/**
 * Replaces globalThis.process with a prototype-delegating Object.create(realProcess)
 * wrapper that defines its own configurable/enumerable resourcesPath accessor.
 *
 * Safe under Windows Electron ABI 132 (ELECTRON_RUN_AS_NODE=1), where Electron's C++
 * bindings define realProcess.resourcesPath with { writable: false }.
 */
export function useIsolatedProcessResourcesPath(
  initialValue?: string | undefined
): IsolatedProcessResourcesPathHandle {
  const realProcess = globalThis.process;
  const originalValue = (realProcess as NodeJS.Process & { resourcesPath?: string }).resourcesPath;
  let currentValue: string | undefined =
    arguments.length > 0 ? initialValue : originalValue;
  let restored = false;

  const isolatedProcess = Object.create(realProcess, {
    resourcesPath: {
      get(): string | undefined {
        return currentValue;
      },
      set(nextValue: string | undefined): void {
        currentValue = nextValue;
      },
      enumerable: true,
      configurable: true,
    },
  }) as NodeJS.Process & { resourcesPath?: string };

  globalThis.process = isolatedProcess;

  return {
    set(value: string | undefined): void {
      currentValue = value;
    },
    get(): string | undefined {
      return currentValue;
    },
    restore(): void {
      if (!restored) {
        restored = true;
        globalThis.process = realProcess;
      }
    },
  };
}
