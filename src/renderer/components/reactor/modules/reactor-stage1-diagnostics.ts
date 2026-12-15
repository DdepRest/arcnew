import * as THREE from 'three';
import type { ReactorMaterials } from './reactor-materials';
import type { ReactorLighting } from './reactor-lighting';
import type { ReactorPostFX } from './reactor-postfx';
import type { ReactorTextureRegistry } from './reactor-texture-registry';
import type { ReactorRuntimeProfiler } from './reactor-runtime-profiler';
import {
  createStage1IsolationHelper,
  type Stage1DiagnosticMode,
  type Stage1IsolationHelper,
} from './reactor-neutral-only-diagnostic';
import { captureStage1FrameSnapshot, collectStage1SceneStats } from './reactor-diagnostics-snapshot';
import type { Stage1CapturedFrameSnapshot, Stage1ManualOverrideSnapshot, Stage1RestorationResult, Stage1SceneStats, Stage1ViewPreset } from './reactor-diagnostics-types';

export type { Stage1DiagnosticMode, Stage1ViewPreset };

export const DEFAULT_REACTOR_CAMERA = {
  fov: 24,
  position: [2.2, 1.6, 41.2] as const,
  target: [0, 0, 0.05] as const,
};

export interface Stage1DiagnosticsDeps {
  scene: THREE.Scene; camera: THREE.PerspectiveCamera; renderer: THREE.WebGLRenderer;
  materials: ReactorMaterials; lighting: ReactorLighting; postfx: ReactorPostFX;
  textureRegistry: ReactorTextureRegistry; profiler?: ReactorRuntimeProfiler | null;
  onRenderLeaseChange?: (active: boolean) => void;
}

export interface Stage1DiagnosticsController {
  applyPreRenderOverrides: () => boolean; applyPostUpdateAndRender: () => boolean;
  isRenderLeaseActive: () => boolean; acquireValidationRenderGate: () => () => void; releaseValidationRenderGate: () => void;
  getOverrideSnapshot: () => Stage1ManualOverrideSnapshot;
  enterValidationSession: () => Stage1ManualOverrideSnapshot;
  applyValidationStageMode: (mode: Stage1DiagnosticMode, grayscale: boolean) => void;
  captureValidationSnapshot: () => Stage1CapturedFrameSnapshot;
  exitValidationSession: (snapshot: Stage1ManualOverrideSnapshot) => Stage1RestorationResult;
  isValidationIsolationActive: () => boolean; isLazyIsolationHelperAllocated: () => boolean;
  setViewPreset: (preset: Stage1ViewPreset) => Stage1ViewPreset;
  setBloomOverride: (enabled: boolean | null) => boolean | null;
  setNeutralStudioMode: (enabled: boolean, showSwatches?: boolean) => { neutralStudioEnabled: boolean; swatchesVisible: boolean };
  setDiagnosticMode: (mode: Stage1DiagnosticMode) => Stage1DiagnosticMode; getDiagnosticMode: () => Stage1DiagnosticMode;
  setNeutralOnlyLightingMode: (enabled: boolean) => boolean;
  setGrayscaleMode: (enabled: boolean) => boolean; isGrayscaleMode: () => boolean;
  getSceneStats: () => Stage1SceneStats; resetOverrides: () => void; dispose: () => void;
}

const VALID_DIAGNOSTIC_MODES = new Set<Stage1DiagnosticMode>(['production', 'neutral-combined', 'neutral-direct-only', 'pmrem-only']);

export function attachStage1Diagnostics(deps: Stage1DiagnosticsDeps): Stage1DiagnosticsController {
  const { scene, camera, renderer, materials, lighting, postfx, textureRegistry } = deps;

  let activeView: Stage1ViewPreset = 'default';
  let bloomOverride: boolean | null = null;
  let neutralStudioEnabled = false;
  let activeDiagnosticMode: Stage1DiagnosticMode = 'production';
  let grayscaleEnabled = false;
  let swatchesVisible = false;
  let validationSessionActive = false;
  const activeRenderGateTokens = new Set<symbol>();
  let diagRenderErrorLogged = false;

  // Lazy Stage1IsolationHelper: never instantiated during attachStage1Diagnostics() or idle production rendering.
  let helper: Stage1IsolationHelper | null = null;

  const getOrCreateHelper = (): Stage1IsolationHelper => {
    if (!helper) helper = createStage1IsolationHelper(scene, lighting, materials, postfx);
    return helper;
  };

  const hasActiveOverride = () =>
    activeView !== 'default' || bloomOverride !== null || neutralStudioEnabled || activeDiagnosticMode !== 'production' || grayscaleEnabled;

  const disposeHelperIfIdle = () => {
    if (!helper || hasActiveOverride() || validationSessionActive) return;
    helper.disposeLegacyStudio();
    helper.restoreIsolation();
    helper.restoreGrayscale();
    helper = null;
  };

  const applyCameraPreset = () => {
    if (activeView === 'default') {
      camera.fov = DEFAULT_REACTOR_CAMERA.fov;
      camera.position.set(...DEFAULT_REACTOR_CAMERA.position);
      camera.lookAt(...DEFAULT_REACTOR_CAMERA.target);
    } else if (activeView === 'front') {
      camera.fov = 24; camera.position.set(0, 0, 41.5); camera.lookAt(0, 0, 0);
    } else if (activeView === 'oblique') {
      camera.fov = 24; camera.position.set(18.5, 11.2, 34.0); camera.lookAt(0, 0, -0.2);
    } else if (activeView === 'chamber') {
      camera.fov = 22; camera.position.set(3.4, 2.5, 15.8); camera.lookAt(0, 0, -0.15);
    } else if (activeView === 'materials') {
      camera.fov = 22; camera.position.set(7.4, 5.8, 16.5); camera.lookAt(3.8, 2.6, -0.15);
    }
    camera.updateProjectionMatrix();
  };

  const renderIsolated = () => {
    if (deps.profiler) deps.profiler.runIsolatedMeasurement(() => postfx.composer.render());
    else postfx.composer.render();
  };

  const applyPreRenderOverrides = (): boolean => {
    if (!hasActiveOverride()) {
      diagRenderErrorLogged = false;
      return true;
    }
    try {
      const gl = renderer && typeof renderer.getContext === 'function' ? renderer.getContext() : null;
      if (gl && typeof gl.isContextLost === 'function' && gl.isContextLost()) return false;
      applyCameraPreset();
      if (neutralStudioEnabled) getOrCreateHelper().applyLegacyStudio(swatchesVisible);
      else if (activeDiagnosticMode !== 'production') getOrCreateHelper().applyIsolation(activeDiagnosticMode);
      if (bloomOverride !== null) {
        postfx.bloomPass.enabled = bloomOverride;
        if (!bloomOverride) postfx.bloomPass.strength = 0;
      }
      if (grayscaleEnabled) getOrCreateHelper().applyGrayscale();
      diagRenderErrorLogged = false;
      return true;
    } catch (err) {
      if (!diagRenderErrorLogged) {
        diagRenderErrorLogged = true;
        console.warn('[A.R.C. Stage1Diagnostics] Diagnostic override apply failed:', err);
      }
      return false;
    }
  };

  const applyPostUpdateAndRender = (): boolean => {
    if (!hasActiveOverride()) {
      diagRenderErrorLogged = false;
      return true;
    }
    if (!applyPreRenderOverrides()) return false;
    try {
      renderIsolated();
      return true;
    } catch (err) {
      if (!diagRenderErrorLogged) {
        diagRenderErrorLogged = true;
        console.warn('[A.R.C. Stage1Diagnostics] Diagnostic override render failed:', err);
      }
      return false;
    }
  };

  const getSceneStats = (): Stage1SceneStats =>
    collectStage1SceneStats({ scene, camera, renderer, materials, lighting, postfx, textureRegistry, profiler: deps.profiler });

  const applyDiagnosticModeInternal = (mode: Stage1DiagnosticMode, renderImmediately: boolean): Stage1DiagnosticMode => {
    const nextMode: Stage1DiagnosticMode = VALID_DIAGNOSTIC_MODES.has(mode) ? mode : 'production';
    if (neutralStudioEnabled) {
      neutralStudioEnabled = false;
      swatchesVisible = false;
      helper?.restoreLegacyStudio();
    }
    if (nextMode !== activeDiagnosticMode) {
      helper?.restoreIsolation();
      activeDiagnosticMode = nextMode;
    }
    if (activeDiagnosticMode !== 'production') getOrCreateHelper().applyIsolation(activeDiagnosticMode);
    else disposeHelperIfIdle();
    lighting.invalidateShadowMap?.(renderer);
    if (renderImmediately) {
      if (hasActiveOverride()) applyPostUpdateAndRender();
      else renderIsolated();
    }
    return activeDiagnosticMode;
  };

  const setDiagnosticMode = (mode: Stage1DiagnosticMode): Stage1DiagnosticMode => {
    if (validationSessionActive) return activeDiagnosticMode;
    return applyDiagnosticModeInternal(mode, true);
  };

  const getDiagnosticMode = (): Stage1DiagnosticMode => activeDiagnosticMode;

  const setNeutralOnlyLightingMode = (enabled: boolean): boolean => {
    if (validationSessionActive) return activeDiagnosticMode === 'neutral-combined';
    setDiagnosticMode(enabled ? 'neutral-combined' : 'production');
    return activeDiagnosticMode === 'neutral-combined';
  };

  const applyGrayscaleInternal = (enabled: boolean, renderImmediately: boolean): boolean => {
    grayscaleEnabled = Boolean(enabled);
    if (grayscaleEnabled) {
      getOrCreateHelper().applyGrayscale();
      if (renderImmediately) applyPostUpdateAndRender();
    } else {
      helper?.restoreGrayscale();
      disposeHelperIfIdle();
      if (renderImmediately) {
        if (hasActiveOverride()) applyPostUpdateAndRender();
        else renderIsolated();
      }
    }
    return grayscaleEnabled;
  };

  const setGrayscaleMode = (enabled: boolean): boolean => {
    if (validationSessionActive) return grayscaleEnabled;
    return applyGrayscaleInternal(enabled, true);
  };

  const isGrayscaleMode = (): boolean => grayscaleEnabled;

  const setViewPreset = (preset: Stage1ViewPreset): Stage1ViewPreset => {
    if (validationSessionActive) return activeView;
    activeView = preset;
    applyCameraPreset();
    applyPostUpdateAndRender();
    return activeView;
  };

  const setBloomOverride = (enabled: boolean | null): boolean | null => {
    if (validationSessionActive) return bloomOverride;
    bloomOverride = enabled;
    applyPostUpdateAndRender();
    return bloomOverride;
  };

  const setNeutralStudioMode = (
    enabled: boolean,
    showSwatches = true
  ): { neutralStudioEnabled: boolean; swatchesVisible: boolean } => {
    if (validationSessionActive) return { neutralStudioEnabled, swatchesVisible };
    if (enabled && activeDiagnosticMode !== 'production') {
      activeDiagnosticMode = 'production';
      helper?.restoreIsolation();
    }
    neutralStudioEnabled = enabled;
    swatchesVisible = showSwatches;
    if (enabled) {
      getOrCreateHelper().applyLegacyStudio(swatchesVisible);
      lighting.invalidateShadowMap?.(renderer);
      applyPostUpdateAndRender();
    } else {
      helper?.restoreLegacyStudio();
      disposeHelperIfIdle();
      lighting.invalidateShadowMap?.(renderer);
      if (hasActiveOverride()) applyPostUpdateAndRender();
      else renderIsolated();
    }
    return { neutralStudioEnabled, swatchesVisible };
  };

  const resetOverrides = (): void => {
    if (validationSessionActive) return;
    activeView = 'default';
    bloomOverride = null;
    neutralStudioEnabled = false;
    activeDiagnosticMode = 'production';
    grayscaleEnabled = false;
    swatchesVisible = false;
    helper?.restoreLegacyStudio();
    helper?.restoreIsolation();
    helper?.restoreGrayscale();
    disposeHelperIfIdle();
    applyCameraPreset();
    lighting.invalidateShadowMap?.(renderer);
    renderIsolated();
  };

  const getOverrideSnapshot = (): Stage1ManualOverrideSnapshot => ({
    activeView,
    bloomOverride,
    neutralStudioEnabled,
    swatchesVisible,
    diagnosticMode: activeDiagnosticMode,
    grayscaleEnabled,
  });

  const exitValidationSession = (snapshot: Stage1ManualOverrideSnapshot): Stage1RestorationResult => {
    const errors: string[] = [];
    validationSessionActive = false;
    try { helper?.restoreLegacyStudio(); } catch (e: any) { errors.push(`Category 1 (Legacy Studio): ${e?.message || String(e)}`); }
    try { helper?.restoreIsolation(); } catch (e: any) { errors.push(`Category 2 (Isolation): ${e?.message || String(e)}`); }
    try { helper?.restoreGrayscale(); } catch (e: any) { errors.push(`Category 3 (Grayscale): ${e?.message || String(e)}`); }

    try {
      activeView = snapshot.activeView;
      bloomOverride = snapshot.bloomOverride;
      neutralStudioEnabled = snapshot.neutralStudioEnabled;
      swatchesVisible = snapshot.swatchesVisible;
      activeDiagnosticMode = snapshot.diagnosticMode;
      grayscaleEnabled = snapshot.grayscaleEnabled;

      applyCameraPreset();
      if (neutralStudioEnabled) getOrCreateHelper().applyLegacyStudio(swatchesVisible);
      else if (activeDiagnosticMode !== 'production') getOrCreateHelper().applyIsolation(activeDiagnosticMode);
      if (bloomOverride !== null) {
        postfx.bloomPass.enabled = bloomOverride;
        if (!bloomOverride) postfx.bloomPass.strength = 0;
      }
      if (grayscaleEnabled) getOrCreateHelper().applyGrayscale();
      disposeHelperIfIdle();
      lighting.invalidateShadowMap?.(renderer);
    } catch (e: any) {
      errors.push(`Category 4 (Manual Overrides): ${e?.message || String(e)}`);
    } finally {
      textureRegistry.setPinnedForSession?.(false);
    }

    try { renderIsolated(); } catch (e: any) { errors.push(`Category 6 (Final Render): ${e?.message || String(e)}`); }
    return { ok: errors.length === 0, errors };
  };

  const enterValidationSession = (): Stage1ManualOverrideSnapshot => {
    const snap = getOverrideSnapshot();
    validationSessionActive = true;
    textureRegistry.setPinnedForSession?.(true);
    try {
      activeView = 'default';
      bloomOverride = null;
      neutralStudioEnabled = false;
      swatchesVisible = false;
      activeDiagnosticMode = 'production';
      grayscaleEnabled = false;
      helper?.restoreLegacyStudio();
      helper?.restoreIsolation();
      helper?.restoreGrayscale();
      applyCameraPreset();
      lighting.invalidateShadowMap?.(renderer);
      return snap;
    } catch (err) {
      exitValidationSession(snap);
      throw err;
    }
  };

  const applyValidationStageMode = (mode: Stage1DiagnosticMode, grayscale: boolean): void => {
    if (!validationSessionActive) return;
    applyDiagnosticModeInternal(mode, false);
    applyGrayscaleInternal(grayscale, false);
  };

  const captureValidationSnapshot = (): Stage1CapturedFrameSnapshot =>
    captureStage1FrameSnapshot(
      { scene, camera, renderer, materials, lighting, postfx, textureRegistry, profiler: deps.profiler },
      { diagnosticMode: activeDiagnosticMode, grayscaleEnabled }
    );

  const releaseValidationRenderGate = (): void => {
    if (activeRenderGateTokens.size === 0) return;
    activeRenderGateTokens.clear();
    deps.onRenderLeaseChange?.(false);
  };

  const acquireValidationRenderGate = (): (() => void) => {
    const wasActive = activeRenderGateTokens.size > 0;
    const token = Symbol('validation-render-gate');
    activeRenderGateTokens.add(token);
    if (!wasActive) deps.onRenderLeaseChange?.(true);
    return () => {
      if (!activeRenderGateTokens.has(token)) return;
      activeRenderGateTokens.delete(token);
      if (activeRenderGateTokens.size === 0) deps.onRenderLeaseChange?.(false);
    };
  };

  const controller: Stage1DiagnosticsController = {
    applyPreRenderOverrides,
    applyPostUpdateAndRender,
    isRenderLeaseActive: () => activeRenderGateTokens.size > 0,
    acquireValidationRenderGate,
    releaseValidationRenderGate,
    getOverrideSnapshot,
    enterValidationSession,
    applyValidationStageMode,
    captureValidationSnapshot,
    exitValidationSession,
    isValidationIsolationActive: () => validationSessionActive || hasActiveOverride(),
    isLazyIsolationHelperAllocated: () => helper !== null,
    setViewPreset, setBloomOverride, setNeutralStudioMode, setDiagnosticMode, getDiagnosticMode,
    setNeutralOnlyLightingMode, setGrayscaleMode, isGrayscaleMode, getSceneStats, resetOverrides,
    dispose: () => {
      if (validationSessionActive) textureRegistry.setPinnedForSession?.(false);
      validationSessionActive = false;
      if (activeRenderGateTokens.size > 0) {
        activeRenderGateTokens.clear();
        deps.onRenderLeaseChange?.(false);
      }
      bloomOverride = null; neutralStudioEnabled = false;
      activeDiagnosticMode = 'production'; grayscaleEnabled = false;
      if (helper) {
        helper.disposeLegacyStudio();
        helper.restoreIsolation();
        helper.restoreGrayscale();
        helper = null;
      }
    },
  };
  return controller;
}
