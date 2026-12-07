import { onMounted, onUnmounted, watch, ref, type Ref } from "vue";
import * as THREE from "three";
import { useUIStore } from "../../stores/ui.store";
import { useSettingsStore } from "../../features/settings/stores/settings.store";
import { useEcoStore } from "../../stores/eco.store";
import { useSystemStore } from "../../stores/system.store";
import { getVoiceState } from "../../composables/useVoice";
import { audioManager } from "../../composables/useAudioManager";
import type { ReactorState } from "../../../shared/types/ui";
import { applyThemeToMaterials, themeAccentHex, clearThemeTextureCache } from "./modules/reactor-theme";
import { clearStaticTextureCache } from "./reactorTextures";

import { createReactorMaterials, type ReactorMaterials } from "./modules/reactor-materials";
import { createReactorLighting, type ReactorLighting } from "./modules/reactor-lighting";
import { createReactorParticles, type ReactorParticles } from "./modules/reactor-particles";
import { createReactorPostFX, type ReactorPostFX } from "./modules/reactor-postfx";
import { buildReactorGeometry, type ReactorGeometryResult } from "./modules/reactor-geometry";
import { createReactorStateDriver } from "./modules/reactor-state-driver";
import {
  detectGpuCapabilities,
  sanitizeConfigForCapabilities,
} from "./modules/reactor-gpu-capabilities";
import { ReactorTextureRegistry } from "./modules/reactor-texture-registry";
import {
  createGraphicsQualityManager,
  type GraphicsQualityManager,
  type IntentionalThrottleReason,
} from "./modules/reactor-quality-manager";
import { resolveEffectiveFxaa } from "./modules/reactor-postfx-shaders";
import { getDiagnosticLockOwner } from "../../features/settings/logic/diagnostic-execution-lock";
import { getActiveDiagnosticFlags } from "../../features/settings/composables/useRenderBottleneckDiag";
import {
  attachStage1Diagnostics,
  DEFAULT_REACTOR_CAMERA,
  type Stage1DiagnosticsController,
} from "./modules/reactor-stage1-diagnostics";
import type { ReactorValidationCapturePort, ReactorGpuAuditBridge } from "./modules/reactor-diagnostics-types";
import {
  registerReactorValidationCapturePort,
  registerReactorGpuAuditBridge,
  recordReactorCompletedFrame,
  cancelAllPendingReactorFrameWaiters,
} from "./modules/reactor-stage1-diagnostics-registry";

let qualityWatcherSuppressionCount = 0;

export function acquireQualityWatcherSuppression(): () => void {
  qualityWatcherSuppressionCount += 1;
  let released = false;
  return () => {
    if (released) return;
    released = true;
    qualityWatcherSuppressionCount = Math.max(0, qualityWatcherSuppressionCount - 1);
  };
}

export function isQualityWatcherSuppressed(): boolean {
  return qualityWatcherSuppressionCount > 0;
}

export interface ReactorProps {
  state?: ReactorState;
  intensity?: number;
  coreCenter?: { x: number; y: number };
  coreScale?: number;
}

export function useReactor3D(
  container: Ref<HTMLElement | null>,
  reactorWrapperEl: Ref<HTMLElement | null>,
  props: ReactorProps
) {
  const uiStore = useUIStore();
  const settingsStore = useSettingsStore();
  const systemStore = useSystemStore();

  const isWebglContextLost = ref(false);

  let audioPollInterval: number | null = null;

  // Multi-band FFT Frequency Targets
  let bassTarget = 0;
  let midTarget = 0;
  let trebleTarget = 0;
  let currentAudioTarget = 0;
  const reusableAudioTargets = {
    bassTarget: 0,
    midTarget: 0,
    trebleTarget: 0,
    currentAudioTarget: 0,
  };

  let animationFrameId: number | null = null;
  let isPageVisible = !document.hidden;
  let resizeObserver: ResizeObserver | null = null;

  // Scene & Subsystem References
  let scene: THREE.Scene | null = null;
  let camera: THREE.PerspectiveCamera | null = null;
  let renderer: THREE.WebGLRenderer | null = null;
  let onContextLost: ((event: Event) => void) | null = null;
  let onContextRestored: (() => void) | null = null;
  let materials: ReactorMaterials | null = null;
  let lighting: ReactorLighting | null = null;
  let particles: ReactorParticles | null = null;
  let postfx: ReactorPostFX | null = null;
  let geometry: ReactorGeometryResult | null = null;
  let textureRegistry: ReactorTextureRegistry | null = null;
  let qualityManager: GraphicsQualityManager | null = null;
  let stage1Diagnostics: Stage1DiagnosticsController | null = null;
  let unregisterValidationCapturePort: (() => void) | null = null;
  let unregisterGpuAuditBridge: (() => void) | null = null;
  let cleanupDevDebugBridge: (() => void) | null = null;
  let devBridgeInitGeneration = 0;
  let stateDriver: { updateFrame: (delta: number) => boolean; triggerPulse: () => void } | null = null;

  const clock = new THREE.Clock();

  // ==========================================
  // Audio Polling (FFT Multi-Band Decomposition)
  // ==========================================
  const startAudioPolling = () => {
    if (audioPollInterval) return;

    audioPollInterval = window.setInterval(() => {
      if (!settingsStore.isAudioReactive) {
        bassTarget = 0;
        midTarget = 0;
        trebleTarget = 0;
        currentAudioTarget = 0;
        return;
      }

      // Priority 1: Check actual TTS sound playing state regardless of reactorState
      const isTtsActive = audioManager.isTtsPlaying();
      const state = props.state || uiStore.reactorState;
      const isMicActive = !isTtsActive && (
        state === "listening" ||
        uiStore.isListening ||
        (uiStore.conversationCountdown != null && uiStore.conversationCountdown > 0)
      );

      // DIAGNOSTIC LOGGING FOR SOURCE SWITCHING
      const currentSource = isTtsActive ? 'tts' : (isMicActive ? 'mic' : 'idle');
      if ((window as any)._lastAudioSourceState !== currentSource) {
        (window as any)._lastAudioSourceState = currentSource;
        console.log(`[Reactor] Audio source switched to: ${currentSource} (isTtsPlaying=${isTtsActive}, state=${state})`);
      }

      if (isTtsActive) {
        // Active TTS audio element stream analysis
        const bands = audioManager.getFrequencyBands('tts');
        bassTarget = bands.bass;
        midTarget = bands.mid;
        trebleTarget = bands.treble;
        currentAudioTarget = bands.total > 0 ? bands.total : (audioManager.currentVolume?.value || 0);
      } else if (isMicActive) {
        // Active microphone stream analysis
        const micBands = audioManager.getFrequencyBands('mic');
        bassTarget = micBands.bass;
        midTarget = micBands.mid;
        trebleTarget = micBands.treble;
        currentAudioTarget = micBands.total;
      } else {
        bassTarget = 0;
        midTarget = 0;
        trebleTarget = 0;
        currentAudioTarget = 0;
      }
    }, 66);
  };

  const stopAudioPolling = () => {
    if (audioPollInterval) {
      window.clearInterval(audioPollInterval);
      audioPollInterval = null;
    }
    bassTarget = 0;
    midTarget = 0;
    trebleTarget = 0;
    currentAudioTarget = 0;
  };

  // Manual Pulse Trigger
  watch(
    () => uiStore.pulseTrigger,
    () => {
      if (stateDriver) stateDriver.triggerPulse();
    }
  );

  // Color Theme updates
  watch(() => settingsStore.reactorColorTheme, (theme) => {
    if (materials) applyThemeToMaterials(theme, materials);
  }, { immediate: true });

  const syncAdaptiveTelemetry = (activeReason?: string | null) => {
    if (!qualityManager) return;
    const caps = qualityManager.capabilities;
    const effCfg = qualityManager.getEffectiveConfig();
    const useHalfFloatList =
      effCfg.colorBufferPrecision === 'halfFloat' && caps.supportsHalfFloatColorBuffer;
    const supportedTiers = useHalfFloatList
      ? (caps.supportedMsaaTiersHalfFloat ?? [])
      : (caps.supportedMsaaTiersUnsignedByte ?? []);
    const formatMaxMsaa =
      supportedTiers.length > 0 ? supportedTiers[supportedTiers.length - 1] : 0;

    settingsStore.updateAdaptiveRuntimeState({
      capabilitiesReady: true,
      gpuName: caps.rendererName,
      isSoftwareGl: caps.isSoftwareGl,
      gpuTimerSupported: caps.supportsDisjointTimerQuery,
      maxMsaaSamples: formatMaxMsaa,
      supportedMsaaTiers: [...supportedTiers],
      maxAnisotropy: caps.maxAnisotropy,
      maxTextureSize: caps.maxTextureSize,
      supportsHalfFloatColorBuffer: caps.supportsHalfFloatColorBuffer,
      degradationStep: qualityManager.getDegradationStep(),
      effectiveRenderScale: effCfg.renderScale,
      effectiveMsaaSamples: effCfg.msaaSamples,
      effectiveFxaaEnabled: resolveEffectiveFxaa(effCfg.fxaaEnabled, effCfg.msaaSamples),
      ...(activeReason !== undefined ? { activeReason } : {}),
    });
  };

  // Granular Graphics Config & Showcase Override via centralized GraphicsQualityManager
  watch(
    () => settingsStore.graphicsConfig,
    (cfg) => {
      if (qualityWatcherSuppressionCount > 0 || !cfg || !qualityManager) return;
      qualityManager.applyBaseConfig(cfg);
      syncAdaptiveTelemetry(null);
    },
    { deep: true }
  );

  watch(
    () => settingsStore.showcaseActive,
    (active) => {
      if (qualityWatcherSuppressionCount > 0 || !qualityManager) return;
      qualityManager.setShowcaseOverride(active);
      syncAdaptiveTelemetry(null);
    }
  );

  const ecoStore = useEcoStore();

  const shouldRenderReactor = () => {
    const docHidden = typeof document !== "undefined" && (document.hidden || document.visibilityState === "hidden");
    const hasDiagnosticLease = Boolean(stage1Diagnostics?.isRenderLeaseActive());
    const tabAllowsRender = uiStore.activeTab === 'core' || hasDiagnosticLease;
    return !docHidden && tabAllowsRender && ecoStore.currentEcoState !== 'hidden' && !ecoStore.isHidden && !isWebglContextLost.value;
  };

  // Page Visibility, Focus & UI state: Stop animation loop on hidden state or minimized window, resume immediately on return
  const handleVisibilityChange = () => {
    isPageVisible = shouldRenderReactor();
    if (isPageVisible) {
      clock.getDelta(); // reset delta step
      lastFrameTime = performance.now();
      startAudioPolling();
      if (renderer) renderer.setAnimationLoop(null);
      if (animationFrameId === null && renderer && stateDriver) {
        animationFrameId = requestAnimationFrame(animate);
      }
    } else {
      stopAudioPolling();
      if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
      if (renderer) {
        renderer.setAnimationLoop(null);
      }
    }
  };
  if (typeof document !== "undefined") {
    document.addEventListener("visibilitychange", handleVisibilityChange);
  }
  if (typeof window !== "undefined") {
    window.addEventListener("focus", handleVisibilityChange);
  }
  watch(() => uiStore.activeTab, () => {
    handleVisibilityChange();
  });

  watch(
    [() => ecoStore.currentEcoState, () => ecoStore.isHidden],
    () => {
      handleVisibilityChange();
    }
  );

  watch(isWebglContextLost, (lost) => {
    if (lost) {
      stopAudioPolling();
      if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
      if (renderer) {
        renderer.setAnimationLoop(null);
      }
    } else {
      handleVisibilityChange();
    }
  });

  // ==========================================
  // Main Animation Loop
  // ==========================================
  let lastFrameTime = 0;

  const animate = (time: number = 0) => {
    if (!shouldRenderReactor() || !stateDriver) {
      if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
      return;
    }

    animationFrameId = requestAnimationFrame(animate);

    let minInterval = 0;
    if (uiStore.isHighComputeLoad) {
      minInterval = 1000 / 20; // Cap to 20 FPS under high compute load (downloads/LLM generation)
    } else if (ecoStore.currentEcoState === 'idle') {
      minInterval = 1000 / 15;
    } else {
      minInterval = 0; // Target 60 FPS in active state
    }

    if (settingsStore.targetFps && settingsStore.targetFps !== 'unlimited' && settingsStore.targetFps !== 'auto') {
      const parsed = parseInt(settingsStore.targetFps, 10);
      if (!isNaN(parsed) && parsed > 0) {
        minInterval = Math.max(minInterval, 1000 / parsed);
      }
    }

    if (minInterval > 0) {
      const elapsed = time - lastFrameTime;
      if (elapsed < minInterval - 0.5) {
        return;
      }
      lastFrameTime = time - (elapsed % minInterval);
    } else {
      lastFrameTime = time;
    }

    const delta = Math.min(0.1, clock.getDelta());
    const frameRendered = stateDriver !== null && stateDriver.updateFrame(delta) === true;
    if (!frameRendered) {
      return;
    }
    const diagRendered = stage1Diagnostics
      ? stage1Diagnostics.applyPostUpdateAndRender() === true
      : true;
    if (diagRendered) {
      recordReactorCompletedFrame();
      if (import.meta.env?.DEV && typeof window !== "undefined") {
        (window as any).__reactorFrameCount = ((window as any).__reactorFrameCount || 0) + 1;
      }
    }
  };

  // ==========================================
  // Three.js Cleanup
  // ==========================================
  const cleanUpThree = () => {
    if (animationFrameId !== null) {
      cancelAnimationFrame(animationFrameId);
      animationFrameId = null;
    }
    if (resizeObserver) {
      resizeObserver.disconnect();
      resizeObserver = null;
    }

    cancelAllPendingReactorFrameWaiters("Reactor disposed");
    qualityWatcherSuppressionCount = 0;

    devBridgeInitGeneration += 1;
    cleanupDevDebugBridge?.();
    cleanupDevDebugBridge = null;

    unregisterValidationCapturePort?.();
    unregisterValidationCapturePort = null;

    unregisterGpuAuditBridge?.();
    unregisterGpuAuditBridge = null;

    // Single-owner disposal order:
    // 1. QualityManager (Studio PMREM scene.environment)
    // 2. Materials (THREE.Material instances only)
    // 3. Shared Texture Registries & Static Caches (disposed exactly once)
    // 4. Particles & PostFX render targets / passes
    stage1Diagnostics?.dispose();
    stage1Diagnostics = null;

    qualityManager?.dispose();
    qualityManager = null;

    materials?.dispose();
    materials = null;

    textureRegistry?.disposeAll();
    textureRegistry = null;

    clearStaticTextureCache();
    clearThemeTextureCache();

    particles?.dispose();
    particles = null;

    postfx?.dispose();
    postfx = null;

    lighting?.dispose();
    lighting = null;
    geometry = null;
    stateDriver = null;

    if (scene) {
      const disposedGeos = new Set<THREE.BufferGeometry>();
      const disposedMats = new Set<THREE.Material>();
      scene.traverse((object) => {
        const mesh = object as THREE.Mesh;
        if (mesh.geometry && !disposedGeos.has(mesh.geometry)) {
          disposedGeos.add(mesh.geometry);
          mesh.geometry.dispose();
        }
        if (mesh.material) {
          const disposeMatOnly = (m: THREE.Material) => {
            if (!disposedMats.has(m)) {
              disposedMats.add(m);
              m.dispose();
            }
          };
          if (Array.isArray(mesh.material)) mesh.material.forEach(disposeMatOnly);
          else disposeMatOnly(mesh.material);
        }
      });
      scene.clear();
      scene = null;
    }

    if (renderer) {
      if (onContextLost && renderer.domElement) {
        renderer.domElement.removeEventListener("webglcontextlost", onContextLost);
      }
      if (onContextRestored && renderer.domElement) {
        renderer.domElement.removeEventListener("webglcontextrestored", onContextRestored);
      }
      try {
        renderer.dispose();
      } catch {}
      if (renderer.domElement && renderer.domElement.parentElement) {
        renderer.domElement.parentElement.removeChild(renderer.domElement);
      }
      renderer = null;
    }

    if (container.value) {
      container.value.innerHTML = '';
    }
  };

  // ==========================================
  // Three.js Initialization
  // ==========================================
  const initThree = () => {
    if (!container.value) return;

    cleanUpThree();

    const width = Math.max(container.value.clientWidth || window.innerWidth, 300);
    const height = Math.max(container.value.clientHeight || window.innerHeight, 300);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(DEFAULT_REACTOR_CAMERA.fov, width / height, 0.5, 500);
    camera.position.set(...DEFAULT_REACTOR_CAMERA.position);
    camera.lookAt(...DEFAULT_REACTOR_CAMERA.target);

    // antialias: false on default backbuffer because EffectComposer.renderTarget2 owns MSAA
    try {
      renderer = new THREE.WebGLRenderer({
        alpha: true,
        antialias: false,
        powerPreference: "high-performance",
        failIfMajorPerformanceCaveat: false,
      });
    } catch (err: any) {
      console.warn("[Reactor3D] WebGLRenderer creation failed:", err?.message || err);
      isWebglContextLost.value = true;
      return;
    }

    // WebGLRenderer successfully created - ensure fallback rings are hidden
    isWebglContextLost.value = false;
    renderer.debug.checkShaderErrors = false;
    renderer.setSize(width, height, false);
    renderer.outputColorSpace = THREE.SRGBColorSpace;
    renderer.toneMapping = THREE.ACESFilmicToneMapping;
    renderer.toneMappingExposure = 1.06;

    // Step 1: GPU Capability Detection & Telemetry
    const caps = detectGpuCapabilities(renderer);
    const initialSafeConfig = sanitizeConfigForCapabilities(settingsStore.graphicsConfig, caps);

    settingsStore.updateAdaptiveRuntimeState({
      gpuName: caps.rendererName,
      isSoftwareGl: caps.isSoftwareGl,
      gpuTimerSupported: caps.supportsDisjointTimerQuery,
      effectiveRenderScale: initialSafeConfig.renderScale,
    });

    const gpuAuditBridge: ReactorGpuAuditBridge = {
      vendor: caps.vendor,
      renderer: caps.rendererName,
      powerPreference: "high-performance",
      capabilities: caps,
      getEffectiveConfig: () => (qualityManager ? qualityManager.getEffectiveConfig() : null),
      getEffectiveRenderScale: () =>
        qualityManager ? qualityManager.getEffectiveRenderScale() : null,
      getPixelRatio: () => (renderer ? renderer.getPixelRatio() : null),
      getAdaptiveOverrides: () =>
        qualityManager ? qualityManager.getAdaptiveOverrides() : null,
      getWebglState: () => {
        if (isWebglContextLost.value) return "lost";
        const gl = renderer?.getContext?.();
        if (!gl) return "unavailable";
        if (typeof gl.isContextLost === "function" && gl.isContextLost()) return "lost";
        return "available";
      },
      getRuntimeDimensions: () => {
        if (!renderer || !postfx || isWebglContextLost.value) return null;
        const gl = renderer.getContext?.();
        if (!gl || (typeof gl.isContextLost === "function" && gl.isContextLost())) {
          return null;
        }
        const drawingBufferWidth = Number(gl.drawingBufferWidth || 0);
        const drawingBufferHeight = Number(gl.drawingBufferHeight || 0);
        const canvasWidth = Number(
          renderer.domElement?.clientWidth || renderer.domElement?.width || 0
        );
        const canvasHeight = Number(
          renderer.domElement?.clientHeight || renderer.domElement?.height || 0
        );
        const bloomRes = postfx.bloomPass?.resolution;
        const bloomTargetWidth = bloomRes ? Math.round(bloomRes.x) : 0;
        const bloomTargetHeight = bloomRes ? Math.round(bloomRes.y) : 0;
        if (
          drawingBufferWidth <= 0 ||
          drawingBufferHeight <= 0 ||
          canvasWidth <= 0 ||
          canvasHeight <= 0 ||
          bloomTargetWidth <= 0 ||
          bloomTargetHeight <= 0
        ) {
          return null;
        }
        return {
          drawingBufferWidth,
          drawingBufferHeight,
          canvasWidth,
          canvasHeight,
          bloomTargetWidth,
          bloomTargetHeight,
        };
      },
      getInfo: () => ({
        calls: renderer?.info?.render?.calls ?? 0,
        triangles: renderer?.info?.render?.triangles ?? 0,
        points: renderer?.info?.render?.points ?? 0,
        lines: renderer?.info?.render?.lines ?? 0,
        frame: renderer?.info?.render?.frame ?? 0,
        geometries: renderer?.info?.memory?.geometries ?? 0,
        textures: renderer?.info?.memory?.textures ?? 0,
      }),
    };

    unregisterGpuAuditBridge = registerReactorGpuAuditBridge(gpuAuditBridge);

    if (typeof window !== "undefined" && import.meta.env?.DEV) {
      (window as any).__reactorGpuAudit = gpuAuditBridge;
      console.log(
        `[Reactor3D] GPU: ${caps.vendor} | ${caps.rendererName} | WebGL2=${caps.isWebGL2} | HalfFloat=${caps.supportsHalfFloatColorBuffer} | maxSamples=${caps.maxSamples} | swGL=${caps.isSoftwareGl}`
      );
    }

    onContextLost = (event: Event) => {
      event.preventDefault();
      console.warn("[Reactor3D] WebGL context lost handled with preventDefault.");
      isWebglContextLost.value = true;
      cancelAllPendingReactorFrameWaiters("WebGL context lost");
      settingsStore.requestShowcaseStop({ forceSystemStop: true });
      if (animationFrameId !== null) {
        cancelAnimationFrame(animationFrameId);
        animationFrameId = null;
      }
    };
    onContextRestored = () => {
      console.log("[Reactor3D] WebGL context restored.");
      isWebglContextLost.value = false;
      clearStaticTextureCache();
      clearThemeTextureCache();
      initThree();
    };
    renderer.domElement.addEventListener("webglcontextlost", onContextLost, false);
    renderer.domElement.addEventListener("webglcontextrestored", onContextRestored, false);

    if (typeof window !== 'undefined' && import.meta.env?.DEV) {
      (window as any).__simulateWebglLoss = () => {
        isWebglContextLost.value = true;
        if (animationFrameId !== null) {
          cancelAnimationFrame(animationFrameId);
          animationFrameId = null;
        }
        if (renderer) renderer.forceContextLoss();
      };
      (window as any).__simulateWebglRestore = () => {
        isWebglContextLost.value = false;
        clearStaticTextureCache();
        clearThemeTextureCache();
        initThree();
      };
    }

    container.value.appendChild(renderer.domElement);

    // Instantiate Subsystems under ONE Graphics Engine
    textureRegistry = new ReactorTextureRegistry();
    const bootstrapAniso = Math.min(initialSafeConfig.anisotropy, caps.maxAnisotropy);
    const bootstrapBundle = textureRegistry.getBootstrapBundle(
      bootstrapAniso,
      initialSafeConfig.trilinearFiltering
    );

    const initialHex = themeAccentHex(settingsStore.reactorColorTheme);
    materials = createReactorMaterials(settingsStore.reactorColorTheme, bootstrapBundle);
    lighting = createReactorLighting(scene, initialHex);

    geometry = buildReactorGeometry(
      scene,
      materials,
      lighting,
      settingsStore.graphicsQuality
    );

    particles = createReactorParticles(
      scene,
      geometry.reactorGroup,
      materials,
      settingsStore.graphicsQuality
    );

    postfx = createReactorPostFX(
      scene,
      camera,
      renderer,
      width,
      height,
      initialSafeConfig,
      caps
    );

    qualityManager = createGraphicsQualityManager({
      renderer,
      scene,
      materials,
      lighting,
      postfx,
      textureRegistry,
      initialConfig: settingsStore.graphicsConfig,
      capabilities: caps,
    });

    if (settingsStore.showcaseActive) {
      qualityManager.setShowcaseOverride(true);
    }

    syncAdaptiveTelemetry(null);

    stateDriver = createReactorStateDriver({
      scene,
      camera,
      renderer,
      materials,
      lighting,
      particles,
      postfx,
      geometry,
      getEffectiveConfig: () => qualityManager?.getEffectiveConfig() ?? settingsStore.graphicsConfig,
      onFpsSample: ({ fps, threeUpdateTimeMs, nowMs }) => {
        if (!qualityManager) return;
        const isHighComputeLoad = Boolean(uiStore.isHighComputeLoad);
        const isEcoIdleThrottled = ecoStore.currentEcoState === 'idle';
        let expectedTargetFps = 60;
        let intentionalThrottleReason: IntentionalThrottleReason = 'none';

        if (isHighComputeLoad) {
          expectedTargetFps = 20;
          intentionalThrottleReason = 'high_compute_load';
        } else if (isEcoIdleThrottled) {
          expectedTargetFps = 15;
          intentionalThrottleReason = 'eco_idle';
        }

        if (
          settingsStore.targetFps &&
          settingsStore.targetFps !== 'unlimited' &&
          settingsStore.targetFps !== 'auto'
        ) {
          const parsed = parseInt(settingsStore.targetFps, 10);
          if (!Number.isNaN(parsed) && parsed > 0) {
            if (parsed < expectedTargetFps) {
              expectedTargetFps = parsed;
            }
            if (parsed < 58 && intentionalThrottleReason === 'none') {
              intentionalThrottleReason = 'user_target_fps_sub60';
            }
          }
        }

        const isDiagnosticActive =
          getDiagnosticLockOwner() !== null ||
          getActiveDiagnosticFlags().overrideActive === true ||
          Boolean(stage1Diagnostics?.isRenderLeaseActive());

        const res = qualityManager.evaluateAdaptiveFrameSample({
          fps,
          threeUpdateTimeMs,
          nowMs,
          autoAdjustGraphics: Boolean(settingsStore.autoAdjustGraphics),
          isDiagnosticActive,
          isHighComputeLoad,
          isEcoIdleThrottled,
          expectedTargetFps,
          intentionalThrottleReason,
        });

        if (res.changed) {
          syncAdaptiveTelemetry(res.activeReason);
        }
      },
      getReactorState: () => props.state || uiStore.reactorState,
      getVoiceState: () => getVoiceState(),
      getIntensity: () => props.intensity,
      getCoreCenter: () => props.coreCenter,
      getCoreScale: () => props.coreScale,
      getSettingsStore: () => settingsStore,
      getSystemStore: () => systemStore,
      getUIStore: () => uiStore,
      getAudioTargets: () => {
        reusableAudioTargets.bassTarget = bassTarget;
        reusableAudioTargets.midTarget = midTarget;
        reusableAudioTargets.trebleTarget = trebleTarget;
        reusableAudioTargets.currentAudioTarget = currentAudioTarget;
        return reusableAudioTargets;
      },
    });

    stage1Diagnostics = attachStage1Diagnostics({
      scene,
      camera,
      renderer,
      materials,
      lighting,
      postfx,
      textureRegistry,
      onRenderLeaseChange: () => handleVisibilityChange(),
    });

    const activeStage1 = stage1Diagnostics;
    const activeQualityManager = qualityManager;
    const activePostfx = postfx;
    const activeTextureRegistry = textureRegistry;

    if (import.meta.env.DEV) {
      const bridgeGen = ++devBridgeInitGeneration;
      void import("./modules/reactor-stage1-debug-bridge").then(({ attachStage1DevDebugBridge }) => {
        if (bridgeGen !== devBridgeInitGeneration || stage1Diagnostics !== activeStage1) {
          return;
        }
        cleanupDevDebugBridge?.();
        cleanupDevDebugBridge = attachStage1DevDebugBridge(activeStage1);
      });
    }

    const validationCapturePort: ReactorValidationCapturePort = {
      acquireValidationRenderGate: () => activeStage1.acquireValidationRenderGate(),
      isValidationRenderGateActive: () => activeStage1.isRenderLeaseActive(),
      acquireQualityWatcherSuppression: () => acquireQualityWatcherSuppression(),
      isQualityWatcherSuppressed: () => isQualityWatcherSuppressed(),
      setTransientDiagnosticConfig: (cfg) => {
        activeQualityManager.setTransientDiagnosticConfig(cfg);
      },
      getTransientDiagnosticConfig: () => activeQualityManager.getTransientDiagnosticConfig(),
      getQualityManagerSnapshot: () => activeQualityManager.getQualityManagerSnapshot(),
      restoreQualityManagerSnapshot: (snap) => {
        activeQualityManager.restoreQualityManagerSnapshot(snap);
        syncAdaptiveTelemetry(snap.activeReason);
      },
      getEffectiveGraphicsConfig: () => activeQualityManager.getEffectiveConfig(),
      getGpuCapabilities: () => activeQualityManager.capabilities,
      getAntialiasingState: () =>
        activePostfx.getAntialiasingState?.() ?? {
          renderTarget1Samples: 0,
          renderTarget2Samples: 0,
          renderTarget1TextureType: THREE.UnsignedByteType,
          renderTarget2TextureType: THREE.UnsignedByteType,
          fxaaPassEnabled: false,
        },
      getActivePbrTier: () => activeTextureRegistry.getActiveTier(),
      getExpectedPbrTier: (res) => activeTextureRegistry.mapRequestedResolutionToTier(res as any),
      enterValidationSession: () => activeStage1.enterValidationSession(),
      applyValidationStageMode: (mode, grayscale) => activeStage1.applyValidationStageMode(mode, grayscale),
      captureValidationSnapshot: () => activeStage1.captureValidationSnapshot(),
      exitValidationSession: (snap) => activeStage1.exitValidationSession(snap),
      isValidationIsolationActive: () => activeStage1.isValidationIsolationActive(),
      isLazyIsolationHelperAllocated: () => activeStage1.isLazyIsolationHelperAllocated(),
    };

    unregisterValidationCapturePort = registerReactorValidationCapturePort(validationCapturePort);

    // Resize Observer for Stage
    resizeObserver = new ResizeObserver(() => {
      if (!container.value || !postfx) return;
      const w = Math.max(container.value.clientWidth || window.innerWidth, 300);
      const h = Math.max(container.value.clientHeight || window.innerHeight, 300);
      postfx.updateSize(w, h);
    });
    resizeObserver.observe(container.value);

    // Diagnostic Scene Traverse (GHOST TRAP v3.1 Scene Children Snapshot)
    const sceneObjects: Array<{ name: string; type: string; visible: boolean; isReactorGeometry: boolean }> = [];
    scene.traverse((obj) => {
      sceneObjects.push({
        name: obj.name || 'unnamed',
        type: obj.type,
        visible: obj.visible,
        isReactorGeometry: Boolean(obj.name && (obj.name.startsWith('arc-') || obj.name.includes('reactor'))),
      });
    });
    if (typeof globalThis !== 'undefined') {
      (globalThis as any).__ARC_SCENE_OBJECTS__ = sceneObjects;
      (globalThis as any).__getArcSceneTraverse = () => sceneObjects;
    }

    // Start Loop
    clock.start();
    animate();
  };

  // Watchdog: ensures canvas visibility state is always synchronized when context is OK
  let watchdogInterval: any = null;
  const startCanvasWatchdog = () => {
    if (watchdogInterval) return;
    watchdogInterval = setInterval(() => {
      if (!isWebglContextLost.value && renderer?.domElement && container.value) {
        if (!container.value.contains(renderer.domElement)) {
          container.value.appendChild(renderer.domElement);
        }
      }
    }, 2000);
  };

  onMounted(() => {
    handleVisibilityChange();
    initThree();
    startAudioPolling();
    startCanvasWatchdog();
  });

  onUnmounted(() => {
    if (watchdogInterval) {
      clearInterval(watchdogInterval);
      watchdogInterval = null;
    }
    if (typeof document !== "undefined") document.removeEventListener("visibilitychange", handleVisibilityChange);
    if (typeof window !== "undefined") {
      window.removeEventListener("blur", handleVisibilityChange);
      window.removeEventListener("focus", handleVisibilityChange);
    }
    stopAudioPolling();
    cleanUpThree();
  });

  const triggerPulse = () => {
    stateDriver?.triggerPulse();
  };

  if (typeof globalThis !== 'undefined') {
    (globalThis as any).__isWebglContextLost = isWebglContextLost;
    (globalThis as any).__isReactorRafActive = () => animationFrameId !== null;
  }

  return {
    triggerPulse,
    isWebglContextLost,
  };
}
