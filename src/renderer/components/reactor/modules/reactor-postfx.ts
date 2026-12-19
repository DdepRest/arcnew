import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js'; import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js'; import { FXAAShader } from 'three/examples/jsm/shaders/FXAAShader.js';
import type { GraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import { resolveSupportedMsaaForFormat, type GpuCapabilities } from './reactor-gpu-capabilities';
import {
  ArcOutputColorGradePass,
  ColorGradingVignetteShader,
  GTAO_DENOISE_CONFIG,
  mapBaseBloomStrength,
  mapBloomRadius,
  mapBloomThreshold,
  resolveAutoDprCap,
  resolveEffectiveFxaa,
  resolveGtaoPassSettings,
  type ColorGradePassLike,
} from './reactor-postfx-shaders';
import { ARC098_PIPELINE_FLAGS, ArcMsaaScenePass } from './reactor-postfx-msaa';
import { ArcLinearBloomPass } from './reactor-postfx-bloom';
import { attachArcGtaoAdapter, type ArcGtaoAdapterResult } from './reactor-postfx-gtao';
import { attachGtaoScissorController, type GtaoScissorController } from './reactor-postfx-scissor';
import { resolveComposerPassLabels } from './reactor-runtime-profiler-metrics';

export interface ReactorPostFxAntialiasingState {
  renderTarget1Samples: number; renderTarget2Samples: number;
  renderTarget1TextureType: number; renderTarget2TextureType: number;
  fxaaPassEnabled: boolean; sceneTargetSamples?: number;
  requestedMsaaSamples?: number; runtimeEffectiveMsaa?: number; singleResolveMsaa?: boolean;
}

export interface ReactorPostFxMemoryInfo {
  composerWidth: number; composerHeight: number; composerSamples: number; composerIsHalfFloat: boolean;
  singleResolveMsaa?: boolean;
  sceneMsaaWidth: number; sceneMsaaHeight: number; sceneMsaaSamples: number;
  emergencyDepthFallbackActive: boolean;
  gtaoEnabled: boolean; gtaoWidth: number; gtaoHeight: number;
  bloomEnabled: boolean; bloomWidth: number; bloomHeight: number; bokehAllocated: boolean;
}

export type ReactorBloomPassLike = UnrealBloomPass | ArcLinearBloomPass;

export interface ReactorPostFX {
  composer: EffectComposer; bloomPass: ReactorBloomPassLike;
  colorGradePass?: ColorGradePassLike; readonly gtaoPass: GTAOPass | null; readonly bokehPass: BokehPass | null;
  applyGraphicsConfig: (config: GraphicsConfig, caps?: GpuCapabilities | null, options?: { requestedMsaaSamples?: number }) => void;
  setAdaptiveRenderScale: (scale: number | null) => void;
  setAdaptiveOverrides: (overrides: { renderScale?: number | null; disableAo?: boolean; bloomResolutionScale?: number | null; gtaoResolutionScale?: number | null }) => void;
  setHeadroomConfirmed?: (confirmed: boolean) => void;
  updateSize: (width: number, height: number) => void;
  updateGtaoScissor?: (centerWorld: THREE.Vector3, boundingRadiusWorld: number) => void;
  handleContextRestored?: (caps?: GpuCapabilities | null) => void;
  getEffectiveDpr: () => number; getEffectiveRenderScale: () => number;
  getAntialiasingState?: () => ReactorPostFxAntialiasingState;
  getMemoryTargetInfo?: () => ReactorPostFxMemoryInfo;
  getEnabledPassLabels?: () => string[];
  dispose: () => void;
}

export function createReactorPostFX(
  scene: THREE.Scene,
  camera: THREE.PerspectiveCamera,
  renderer: THREE.WebGLRenderer,
  width: number,
  height: number,
  initialConfig: GraphicsConfig,
  initialCaps: GpuCapabilities
): ReactorPostFX {
  let currentWidth = Math.max(1, width);
  let currentHeight = Math.max(1, height);
  let activeConfig: GraphicsConfig = initialConfig;
  let activeCaps: GpuCapabilities = initialCaps;
  let requestedMsaaOverride: number | undefined;
  let adaptiveRenderScale: number | null = null;
  let adaptiveDisableAo = false;
  let adaptiveBloomScale: number | null = null;
  let adaptiveGtaoScale: number | null = null;
  let headroomConfirmed = false;
  let effectiveDpr = 1.0;

  const useSingleResolveMsaa = Boolean(ARC098_PIPELINE_FLAGS.singleResolveMsaa);
  const useFusedPostFxOutput = Boolean(ARC098_PIPELINE_FLAGS.fusedPostFxOutput);

  const resolveBufferType = (cfg: GraphicsConfig, caps: GpuCapabilities): THREE.TextureDataType =>
    cfg.colorBufferPrecision === 'halfFloat' && caps.supportsHalfFloatColorBuffer ? THREE.HalfFloatType : THREE.UnsignedByteType;
  const resolveSamples = (cfg: GraphicsConfig, caps: GpuCapabilities): number =>
    resolveSupportedMsaaForFormat(cfg.msaaSamples, cfg.colorBufferPrecision, caps);

  const computeEffectiveDpr = (cfg: GraphicsConfig, caps: GpuCapabilities): number => {
    const winDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const baseDpr = cfg.targetDpr === 'auto' ? resolveAutoDprCap(winDpr, caps, headroomConfirmed) : cfg.targetDpr;
    const scale = adaptiveRenderScale !== null ? adaptiveRenderScale : cfg.renderScale;
    return Math.max(0.65, Math.min(caps.isSoftwareGl ? 1.0 : 1.5, baseDpr * scale));
  };

  const computeBloomScale = (cfg: GraphicsConfig): number =>
    Math.max(0.25, Math.min(1.0, adaptiveBloomScale !== null ? adaptiveBloomScale : cfg.bloomResolutionScale || 0.5));

  const computeGtaoScale = (): number =>
    adaptiveGtaoScale !== null ? Math.max(0.25, Math.min(0.5, adaptiveGtaoScale)) : 0.5;

  effectiveDpr = computeEffectiveDpr(activeConfig, activeCaps);
  let currentEffectiveSamples = resolveSamples(activeConfig, activeCaps);
  const initialBufferType = resolveBufferType(activeConfig, activeCaps);

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.setPixelRatio(effectiveDpr);

  const initPhysW = Math.max(1, Math.round(currentWidth * effectiveDpr));
  const initPhysH = Math.max(1, Math.round(currentHeight * effectiveDpr));

  const initialDepthBuffer = useSingleResolveMsaa ? currentEffectiveSamples === 0 : true;
  const initialRt = useSingleResolveMsaa
    ? new THREE.WebGLRenderTarget(initPhysW, initPhysH, { type: initialBufferType, samples: 0, depthBuffer: initialDepthBuffer, stencilBuffer: false })
    : new THREE.WebGLRenderTarget(initPhysW, initPhysH, { type: initialBufferType, samples: currentEffectiveSamples });

  const composer = new EffectComposer(renderer, initialRt);
  const composerTargetSamples = useSingleResolveMsaa ? 0 : currentEffectiveSamples;
  if (composer.renderTarget1) composer.renderTarget1.samples = composerTargetSamples;
  if (composer.renderTarget2) composer.renderTarget2.samples = composerTargetSamples;
  composer.setPixelRatio(effectiveDpr); composer.setSize(currentWidth, currentHeight);

  let msaaScenePass: ArcMsaaScenePass | null = null;
  if (useSingleResolveMsaa) {
    msaaScenePass = new ArcMsaaScenePass(scene, camera, initPhysW, initPhysH, currentEffectiveSamples, initialBufferType, new THREE.Color(0x000000), 0);
    composer.addPass(msaaScenePass);
  } else {
    const legacyRenderPass = new RenderPass(scene, camera);
    legacyRenderPass.clearColor = new THREE.Color(0x000000); legacyRenderPass.clearAlpha = 0;
    Object.assign(legacyRenderPass, { name: 'RenderPass' });
    composer.addPass(legacyRenderPass);
  }

  let gtaoPass: GTAOPass | null = null; let gtaoFailed = false;
  let gtaoScissor: GtaoScissorController | null = null; let gtaoAdapter: ArcGtaoAdapterResult | null = null;

  let bokehPass: BokehPass | null = null; let bokehFailed = false;
  const initBloomScale = computeBloomScale(activeConfig);
  const initBloomVec = new THREE.Vector2(Math.max(1, Math.round(initPhysW * initBloomScale)), Math.max(1, Math.round(initPhysH * initBloomScale)));
  const bStr = mapBaseBloomStrength(activeConfig.bloomStrength), bRad = mapBloomRadius(activeConfig.bloomRadius), bThr = mapBloomThreshold(activeConfig.bloomThreshold);
  const linearBloomPass = useFusedPostFxOutput ? new ArcLinearBloomPass(initBloomVec, bStr, bRad, bThr, true) : null;
  const bloomPass: ReactorBloomPassLike = linearBloomPass ?? new UnrealBloomPass(initBloomVec, bStr, bRad, bThr);
  if (!linearBloomPass) Object.assign(bloomPass, { name: 'UnrealBloomPass' });
  bloomPass.enabled = activeConfig.bloomEnabled;
  composer.addPass(bloomPass);

  let fusedOutputPass: ArcOutputColorGradePass | null = null;
  let legacyColorGradePass: ShaderPass | null = null;
  let legacyOutputPass: OutputPass | null = null;
  let colorGradePass: ColorGradePassLike;
  if (useFusedPostFxOutput && linearBloomPass) {
    fusedOutputPass = new ArcOutputColorGradePass({
      getBloomTexture: () => linearBloomPass.getBloomTexture(),
      isBloomEnabled: () => linearBloomPass.enabled && linearBloomPass.strength > 0.0001,
    });
    colorGradePass = fusedOutputPass.createColorGradeProxy();
    colorGradePass.enabled = activeConfig.colorGrading || activeConfig.vignetteStrength > 0.001;
    composer.addPass(fusedOutputPass);
  } else {
    legacyColorGradePass = new ShaderPass(ColorGradingVignetteShader);
    Object.assign(legacyColorGradePass, { name: 'ColorGradingVignettePass' });
    legacyColorGradePass.enabled = activeConfig.colorGrading || activeConfig.vignetteStrength > 0.001;
    composer.addPass(legacyColorGradePass);
    colorGradePass = legacyColorGradePass;
    legacyOutputPass = new OutputPass();
    Object.assign(legacyOutputPass, { name: 'OutputPass' });
    composer.addPass(legacyOutputPass);
  }

  const fxaaPass = new ShaderPass(FXAAShader); Object.assign(fxaaPass, { name: 'FXAAPass' });
  fxaaPass.enabled = resolveEffectiveFxaa(activeConfig.fxaaEnabled, currentEffectiveSamples, requestedMsaaOverride ?? activeConfig.msaaSamples); composer.addPass(fxaaPass);

  const ensureGtaoPass = (effW: number, effH: number, gScale: number): GTAOPass | null => {
    if (gtaoPass || gtaoFailed || !activeCaps.supportsHalfFloatColorBuffer || activeCaps.isSoftwareGl) return gtaoPass;
    let created: GTAOPass | null = null; let adapter: ArcGtaoAdapterResult | null = null;
    let scissor: GtaoScissorController | null = null; let inserted = false;
    try {
      created = new GTAOPass(scene, camera, Math.max(1, Math.round(effW * gScale)), Math.max(1, Math.round(effH * gScale)));
      Object.assign(created, { name: 'GTAOPass' }); created.output = GTAOPass.OUTPUT.Default;
      const initGtao = resolveGtaoPassSettings(activeConfig.aoMode === 'gtao');
      created.updateGtaoMaterial(initGtao.gtaoMaterial); created.updatePdMaterial({ ...GTAO_DENOISE_CONFIG });
      created.blendIntensity = initGtao.blendIntensity; created.enabled = false;
      adapter = attachArcGtaoAdapter(created); scissor = attachGtaoScissorController(created);
      const anchorIdx = composer.passes.findIndex((p) => p === msaaScenePass || p?.constructor?.name === 'RenderPass');
      if (anchorIdx >= 0) composer.passes.splice(anchorIdx + 1, 0, created); else composer.passes.unshift(created);
      inserted = true; gtaoAdapter = adapter; gtaoScissor = scissor; gtaoPass = created;
    } catch (err) {
      if (inserted && created) { const idx = composer.passes.indexOf(created); if (idx >= 0) composer.passes.splice(idx, 1); }
      for (const res of [scissor, adapter, created]) { try { res?.dispose(); } catch {} }
      console.warn('[ReactorPostFX] GTAOPass unavailable, continuing without AO:', err);
      gtaoFailed = true; gtaoPass = null; gtaoScissor = null; gtaoAdapter = null;
    }
    return gtaoPass;
  };

  const ensureBokehPass = (): BokehPass | null => {
    if (bokehPass || bokehFailed || activeCaps.isSoftwareGl) return bokehPass;
    try {
      const created = new BokehPass(scene, camera, { focus: 41.2, aperture: 0.00012, maxblur: 0.003 });
      Object.assign(created, { name: 'BokehPass' });
      created.enabled = false;
      const bloomIdx = composer.passes.indexOf(bloomPass);
      if (bloomIdx >= 0) composer.passes.splice(bloomIdx, 0, created);
      else composer.addPass(created);
      bokehPass = created;
    } catch {
      bokehFailed = true;
      bokehPass = null;
    }
    return bokehPass;
  };

  let lastLayoutKey = '';
  let lastGtaoModeKey = '';
  let lastBloomW = Math.max(1, Math.round(initPhysW * initBloomScale));
  let lastBloomH = Math.max(1, Math.round(initPhysH * initBloomScale));
  let lastGtaoW = Math.max(1, Math.round(initPhysW * 0.5));
  let lastGtaoH = Math.max(1, Math.round(initPhysH * 0.5));

  const syncPassResolutions = (dpr: number, bScale: number, gScale: number) => {
    const effW = Math.max(1, Math.round(currentWidth * dpr));
    const effH = Math.max(1, Math.round(currentHeight * dpr));
    if (fxaaPass.material?.uniforms?.resolution) {
      fxaaPass.material.uniforms.resolution.value.set(1 / effW, 1 / effH);
    }
    lastBloomW = Math.max(1, Math.round(effW * bScale));
    lastBloomH = Math.max(1, Math.round(effH * bScale));
    bloomPass.setSize(lastBloomW, lastBloomH);
    if (gtaoPass) {
      lastGtaoW = Math.max(1, Math.round(effW * gScale));
      lastGtaoH = Math.max(1, Math.round(effH * gScale));
      gtaoPass.setSize(lastGtaoW, lastGtaoH);
      gtaoScissor?.invalidateBounds(renderer);
    }
  };

  const syncTargetsAndPasses = (forceResize = false) => {
    const targetSamples = resolveSamples(activeConfig, activeCaps);
    const targetType = resolveBufferType(activeConfig, activeCaps);
    const requestedMsaaSamples = requestedMsaaOverride ?? activeConfig.msaaSamples;
    currentEffectiveSamples = targetSamples;
    effectiveDpr = computeEffectiveDpr(activeConfig, activeCaps);
    const bScale = computeBloomScale(activeConfig);
    const gScale = computeGtaoScale();
    const effW = Math.max(1, Math.round(currentWidth * effectiveDpr));
    const effH = Math.max(1, Math.round(currentHeight * effectiveDpr));

    const rt1 = composer.renderTarget1;
    const rt2 = composer.renderTarget2;
    const desiredComposerSamples = useSingleResolveMsaa ? 0 : targetSamples;
    const desiredDepthBuffer = useSingleResolveMsaa ? targetSamples === 0 : true;
    let targetRebuilt = false;

    if (msaaScenePass && msaaScenePass.configure(targetSamples, targetType)) {
      targetRebuilt = true;
    }
    const rt1Mismatch = Boolean(rt1 && (rt1.samples !== desiredComposerSamples || rt1.texture.type !== targetType || rt1.depthBuffer !== desiredDepthBuffer));
    const rt2Mismatch = Boolean(rt2 && (rt2.samples !== desiredComposerSamples || rt2.texture.type !== targetType || rt2.depthBuffer !== desiredDepthBuffer));
    if (rt1Mismatch || rt2Mismatch) {
      for (const rt of [rt1, rt2]) {
        if (!rt) continue;
        rt.samples = desiredComposerSamples;
        rt.texture.type = targetType;
        rt.depthBuffer = desiredDepthBuffer;
        rt.dispose();
      }
      targetRebuilt = true;
    }

    const aoActive = !adaptiveDisableAo && !activeCaps.isSoftwareGl && activeConfig.aoMode !== 'off';
    const gtaoNewlyCreated = aoActive && gtaoPass === null;
    const activeGtao = aoActive ? ensureGtaoPass(effW, effH, gScale) : gtaoPass;
    if (activeGtao) {
      activeGtao.enabled = aoActive;
      const gtaoKey = aoActive ? activeConfig.aoMode : 'off';
      if (aoActive && (gtaoKey !== lastGtaoModeKey || gtaoNewlyCreated)) {
        const gs = resolveGtaoPassSettings(activeConfig.aoMode === 'gtao');
        activeGtao.blendIntensity = gs.blendIntensity; activeGtao.updateGtaoMaterial(gs.gtaoMaterial); activeGtao.updatePdMaterial({ ...GTAO_DENOISE_CONFIG });
      }
      lastGtaoModeKey = gtaoKey;
      if (gtaoNewlyCreated) targetRebuilt = true;
    }

    const wantBokeh = Boolean(activeConfig.dofEnabled) && !activeCaps.isSoftwareGl;
    if (wantBokeh) { const bp = ensureBokehPass(); if (bp) bp.enabled = true; } else if (bokehPass) bokehPass.enabled = false;

    bloomPass.enabled = activeConfig.bloomEnabled; bloomPass.strength = mapBaseBloomStrength(activeConfig.bloomStrength);
    bloomPass.radius = mapBloomRadius(activeConfig.bloomRadius); bloomPass.threshold = mapBloomThreshold(activeConfig.bloomThreshold);

    const wantGrading = activeConfig.colorGrading;
    const vig = Math.max(0, Math.min(0.35, activeConfig.vignetteStrength));
    colorGradePass.enabled = wantGrading || vig > 0.001;
    if (colorGradePass.uniforms) { colorGradePass.uniforms.uContrast.value = wantGrading ? 1.045 : 1.0; colorGradePass.uniforms.uSaturation.value = wantGrading ? 1.05 : 1.0; colorGradePass.uniforms.uVignette.value = vig; }

    fxaaPass.enabled = resolveEffectiveFxaa(activeConfig.fxaaEnabled, targetSamples, requestedMsaaSamples);

    const layoutKey = `${currentWidth}x${currentHeight}@${effectiveDpr.toFixed(4)}:${targetSamples}:${targetType}:${desiredDepthBuffer ? 1 : 0}:${bScale.toFixed(3)}:${gScale.toFixed(3)}:${gtaoPass ? 1 : 0}:${bokehPass ? 1 : 0}`;
    if (forceResize || targetRebuilt || layoutKey !== lastLayoutKey) {
      lastLayoutKey = layoutKey;
      renderer.setPixelRatio(effectiveDpr); composer.setPixelRatio(effectiveDpr);
      renderer.setSize(currentWidth, currentHeight, false); composer.setSize(currentWidth, currentHeight);
      syncPassResolutions(effectiveDpr, bScale, gScale);
    }
  };

  syncTargetsAndPasses(true);

  const updateGtaoScissor = (centerWorld: THREE.Vector3, boundingRadiusWorld: number) => {
    if (!gtaoPass || !gtaoPass.enabled || !gtaoScissor || !gtaoScissor.isSupported) return;
    gtaoScissor.updateProjection(camera, centerWorld, boundingRadiusWorld, renderer, Boolean(ARC098_PIPELINE_FLAGS.gtaoViewportScissor));
  };

  const handleContextRestored = (caps?: GpuCapabilities | null) => {
    if (caps) activeCaps = caps;
    msaaScenePass?.handleContextRestored(activeCaps.maxSamples);
    gtaoScissor?.invalidateBounds(renderer);
    syncTargetsAndPasses(true);
  };

  const dispose = () => {
    for (const item of [gtaoScissor, gtaoAdapter, msaaScenePass, composer, gtaoPass, bokehPass, bloomPass, fusedOutputPass, legacyColorGradePass, legacyOutputPass, fxaaPass]) {
      try { item?.dispose(); } catch {}
    }
    gtaoScissor = null; gtaoAdapter = null; gtaoPass = null;
  };

  return {
    composer, bloomPass, colorGradePass,
    get gtaoPass() { return gtaoPass; },
    get bokehPass() { return bokehPass; },
    applyGraphicsConfig: (config, caps, options) => {
      activeConfig = config;
      if (caps) activeCaps = caps;
      requestedMsaaOverride = options?.requestedMsaaSamples;
      syncTargetsAndPasses();
    },
    setAdaptiveRenderScale: (scale) => { if (adaptiveRenderScale !== scale) { adaptiveRenderScale = scale; syncTargetsAndPasses(); } },
    setAdaptiveOverrides: (o) => {
      let changed = false;
      if (o.renderScale !== undefined && o.renderScale !== adaptiveRenderScale) { adaptiveRenderScale = o.renderScale; changed = true; }
      if (o.disableAo !== undefined && o.disableAo !== adaptiveDisableAo) { adaptiveDisableAo = o.disableAo; changed = true; }
      if (o.bloomResolutionScale !== undefined && o.bloomResolutionScale !== adaptiveBloomScale) { adaptiveBloomScale = o.bloomResolutionScale; changed = true; }
      if (o.gtaoResolutionScale !== undefined && o.gtaoResolutionScale !== adaptiveGtaoScale) { adaptiveGtaoScale = o.gtaoResolutionScale; changed = true; }
      if (changed) syncTargetsAndPasses();
    },
    setHeadroomConfirmed: (confirmed) => { if (headroomConfirmed !== confirmed) { headroomConfirmed = confirmed; if (activeConfig.targetDpr === 'auto') syncTargetsAndPasses(); } },
    updateSize: (w, h) => {
      const nextW = Math.max(1, w), nextH = Math.max(1, h);
      if (nextW === currentWidth && nextH === currentHeight) return;
      currentWidth = nextW; currentHeight = nextH; camera.aspect = currentWidth / currentHeight; camera.updateProjectionMatrix();
      syncTargetsAndPasses(true);
    },
    updateGtaoScissor, handleContextRestored,
    getEffectiveDpr: () => effectiveDpr,
    getEffectiveRenderScale: () => (adaptiveRenderScale !== null ? adaptiveRenderScale : activeConfig.renderScale),
    getAntialiasingState: () => {
      const rt1Samples = Number(composer.renderTarget1?.samples ?? 0);
      const rt2Samples = Number(composer.renderTarget2?.samples ?? 0);
      return {
        renderTarget1Samples: rt1Samples, renderTarget2Samples: rt2Samples,
        renderTarget1TextureType: Number(composer.renderTarget1?.texture?.type ?? THREE.UnsignedByteType),
        renderTarget2TextureType: Number(composer.renderTarget2?.texture?.type ?? THREE.UnsignedByteType),
        fxaaPassEnabled: Boolean(fxaaPass?.enabled),
        sceneTargetSamples: msaaScenePass ? msaaScenePass.getSceneTargetSamples() : rt1Samples,
        requestedMsaaSamples: requestedMsaaOverride ?? activeConfig.msaaSamples,
        runtimeEffectiveMsaa: currentEffectiveSamples,
        singleResolveMsaa: useSingleResolveMsaa,
      };
    },
    getMemoryTargetInfo: () => {
      const sceneMsaaTarget = msaaScenePass?.getSceneMsaaTarget() ?? null;
      return {
        composerWidth: Math.max(1, Math.round(currentWidth * effectiveDpr)),
        composerHeight: Math.max(1, Math.round(currentHeight * effectiveDpr)),
        composerSamples: msaaScenePass ? msaaScenePass.getSceneTargetSamples() : Number(composer.renderTarget1?.samples ?? 0),
        composerIsHalfFloat: composer.renderTarget1?.texture?.type === THREE.HalfFloatType,
        singleResolveMsaa: useSingleResolveMsaa,
        sceneMsaaWidth: sceneMsaaTarget ? sceneMsaaTarget.width : 0,
        sceneMsaaHeight: sceneMsaaTarget ? sceneMsaaTarget.height : 0,
        sceneMsaaSamples: msaaScenePass ? msaaScenePass.getSceneTargetSamples() : 0,
        emergencyDepthFallbackActive: msaaScenePass?.isEmergencyDepthFallbackActive() ?? false,
        gtaoEnabled: Boolean(gtaoPass?.enabled), gtaoWidth: lastGtaoW, gtaoHeight: lastGtaoH,
        bloomEnabled: Boolean(bloomPass.enabled), bloomWidth: lastBloomW, bloomHeight: lastBloomH,
        bokehAllocated: bokehPass !== null,
      };
    },
    getEnabledPassLabels: () => { const p = composer.passes || []; return resolveComposerPassLabels(p).filter((_, i) => Boolean(p[i]?.enabled)); },
    dispose,
  };
}
