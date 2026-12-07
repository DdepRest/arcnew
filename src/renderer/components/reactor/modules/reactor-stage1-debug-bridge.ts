import type {
  ReactorStage1DebugBridge,
  Stage1AutomationController,
  Stage1CapturedFrameSnapshot,
  Stage1ManualOverrideSnapshot,
  Stage1RestorationResult,
  Stage1SceneStats,
  Stage1ViewPreset,
} from './reactor-diagnostics-types';
import type { Stage1DiagnosticMode } from './reactor-neutral-only-diagnostic';
import {
  getStage1AutomationController,
  registerStage1AutomationController,
} from './reactor-stage1-diagnostics-registry';

export interface Stage1DebugBridgeInternalHooks {
  acquireValidationRenderGate: () => () => void;
  releaseValidationRenderGate: () => void;
  isRenderLeaseActive: () => boolean;
  getOverrideSnapshot: () => Stage1ManualOverrideSnapshot;
  enterValidationSession: () => Stage1ManualOverrideSnapshot;
  applyValidationStageMode: (mode: Stage1DiagnosticMode, grayscale: boolean) => void;
  captureValidationSnapshot: () => Stage1CapturedFrameSnapshot;
  exitValidationSession: (snapshot: Stage1ManualOverrideSnapshot) => Stage1RestorationResult;
  setViewPreset: (preset: Stage1ViewPreset) => Stage1ViewPreset;
  setBloomOverride: (enabled: boolean | null) => boolean | null;
  setNeutralStudioMode: (
    enabled: boolean,
    showSwatches?: boolean
  ) => { neutralStudioEnabled: boolean; swatchesVisible: boolean };
  setDiagnosticMode: (mode: Stage1DiagnosticMode) => Stage1DiagnosticMode;
  getDiagnosticMode: () => Stage1DiagnosticMode;
  setNeutralOnlyLightingMode: (enabled: boolean) => boolean;
  setGrayscaleMode: (enabled: boolean) => boolean;
  isGrayscaleMode: () => boolean;
  getSceneStats: () => Stage1SceneStats;
  resetOverrides: () => void;
}

/**
 * DEV-only Stage 1 automation controller & `window.__reactorStage1Debug` attachment.
 * Loaded exclusively via DEV-guarded dynamic import so Rollup/Vite eliminates it from Production bundles.
 */
export function attachStage1DevDebugBridge(
  hooks: Stage1DebugBridgeInternalHooks
): () => void {
  const automationController: Stage1AutomationController = {
    acquireRenderLease: () => hooks.acquireValidationRenderGate(),
    releaseRenderLease: () => hooks.releaseValidationRenderGate(),
    isRenderLeaseActive: () => hooks.isRenderLeaseActive(),
    getOverrideSnapshot: () => hooks.getOverrideSnapshot(),
    beginAutomatedRun: () => hooks.enterValidationSession(),
    applyAutomatedStageMode: (mode: Stage1DiagnosticMode, grayscale: boolean) =>
      hooks.applyValidationStageMode(mode, grayscale),
    captureStageSnapshot: () => hooks.captureValidationSnapshot(),
    restoreAutomatedRun: (snapshot: Stage1ManualOverrideSnapshot) =>
      hooks.exitValidationSession(snapshot),
  };

  const unregisterAutomation = registerStage1AutomationController(automationController);

  if (typeof window !== 'undefined') {
    const publicDebugBridge: ReactorStage1DebugBridge = {
      setView: (preset: Stage1ViewPreset) => hooks.setViewPreset(preset),
      setBloomOverride: (enabled: boolean | null) => hooks.setBloomOverride(enabled),
      setNeutralStudioMode: (enabled: boolean, showSwatches = true) =>
        hooks.setNeutralStudioMode(enabled, showSwatches),
      setDiagnosticMode: (mode: Stage1DiagnosticMode) => hooks.setDiagnosticMode(mode),
      getDiagnosticMode: () => hooks.getDiagnosticMode(),
      setNeutralOnlyLightingMode: (enabled: boolean) => hooks.setNeutralOnlyLightingMode(enabled),
      setGrayscaleMode: (enabled: boolean) => hooks.setGrayscaleMode(enabled),
      isGrayscaleMode: () => hooks.isGrayscaleMode(),
      getSceneStats: () => hooks.getSceneStats(),
      reset: () => hooks.resetOverrides(),
    };
    (window as any).__reactorStage1Debug = publicDebugBridge;
  }

  return () => {
    unregisterAutomation();
    if (getStage1AutomationController() === automationController) {
      registerStage1AutomationController(null);
    }
    if (typeof window !== 'undefined') {
      delete (window as any).__reactorStage1Debug;
    }
  };
}
