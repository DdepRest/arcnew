import * as THREE from 'three';
import { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import { RenderPass } from 'three/examples/jsm/postprocessing/RenderPass.js';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import { ShaderPass } from 'three/examples/jsm/postprocessing/ShaderPass.js';
import { OutputPass } from 'three/examples/jsm/postprocessing/OutputPass.js';
import { FXAAShader } from 'three/examples/jsm/shaders/FXAAShader.js';
import type { GraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import {
  resolveSupportedMsaaForFormat,
  type GpuCapabilities,
} from './reactor-gpu-capabilities';
import {
  ColorGradingVignetteShader,
  GTAO_DENOISE_CONFIG,
  mapBaseBloomStrength,
  mapBloomRadius,
  mapBloomThreshold,
  resolveAutoDprCap,
  resolveEffectiveFxaa,
  resolveGtaoPassSettings,
} from './reactor-postfx-shaders';
import { resolveComposerPassLabels } from './reactor-runtime-profiler-metrics';

export interface ReactorPostFxAntialiasingState {
  renderTarget1Samples: number; renderTarget2Samples: number;
  renderTarget1TextureType: number; renderTarget2TextureType: number; fxaaPassEnabled: boolean;
}

export interface ReactorPostFxMemoryInfo {
  composerWidth: number; composerHeight: number; composerSamples: number; composerIsHalfFloat: boolean;
  gtaoEnabled: boolean; gtaoWidth: number; gtaoHeight: number;
  bloomEnabled: boolean; bloomWidth: number; bloomHeight: number; bokehAllocated: boolean;
}

export interface ReactorPostFX {
  composer: EffectComposer; bloomPass: UnrealBloomPass; colorGradePass?: ShaderPass;
  gtaoPass: GTAOPass | null; readonly bokehPass: BokehPass | null;
  applyGraphicsConfig: (config: GraphicsConfig, caps?: GpuCapabilities | null) => void;
  setAdaptiveRenderScale: (scale: number | null) => void;
  setAdaptiveOverrides: (overrides: {
    renderScale?: number | null; disableAo?: boolean;
    bloomResolutionScale?: number | null; gtaoResolutionScale?: number | null;
  }) => void;
  setHeadroomConfirmed?: (confirmed: boolean) => void;
  updateSize: (width: number, height: number) => void;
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

  let adaptiveRenderScale: number | null = null;
  let adaptiveDisableAo = false;
  let adaptiveBloomScale: number | null = null;
  let adaptiveGtaoScale: number | null = null;
  let headroomConfirmed = false;
  let effectiveDpr = 1.0;

  const resolveBufferType = (cfg: GraphicsConfig, caps: GpuCapabilities): THREE.TextureDataType => {
    if (cfg.colorBufferPrecision === 'halfFloat' && caps.supportsHalfFloatColorBuffer) {
      return THREE.HalfFloatType;
    }
    return THREE.UnsignedByteType;
  };

  const resolveSamples = (cfg: GraphicsConfig, caps: GpuCapabilities): number =>
    resolveSupportedMsaaForFormat(cfg.msaaSamples, cfg.colorBufferPrecision, caps);

  const computeEffectiveDpr = (cfg: GraphicsConfig, caps: GpuCapabilities): number => {
    const winDpr = typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1;
    const baseDpr = cfg.targetDpr === 'auto' ? resolveAutoDprCap(winDpr, caps, headroomConfirmed) : cfg.targetDpr;
    const scale = adaptiveRenderScale !== null ? adaptiveRenderScale : cfg.renderScale;
    const maxCap = caps.isSoftwareGl ? 1.0 : 1.5;
    return Math.max(0.65, Math.min(maxCap, baseDpr * scale));
  };

  const computeBloomScale = (cfg: GraphicsConfig): number => {
    if (adaptiveBloomScale !== null) return Math.max(0.25, Math.min(1.0, adaptiveBloomScale));
    return Math.max(0.25, Math.min(1.0, cfg.bloomResolutionScale || 0.5));
  };

  const computeGtaoScale = (): number => {
    if (adaptiveGtaoScale !== null) return Math.max(0.25, Math.min(0.5, adaptiveGtaoScale));
    return 0.5;
  };

  effectiveDpr = computeEffectiveDpr(activeConfig, activeCaps);
  const initialSamples = resolveSamples(activeConfig, activeCaps);
  const initialBufferType = resolveBufferType(activeConfig, activeCaps);

  renderer.outputColorSpace = THREE.SRGBColorSpace;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 1.06;
  renderer.setPixelRatio(effectiveDpr);

  const initialRt = new THREE.WebGLRenderTarget(
    Math.max(1, Math.round(currentWidth * effectiveDpr)),
    Math.max(1, Math.round(currentHeight * effectiveDpr)),
    { type: initialBufferType, samples: initialSamples }
  );

  const composer = new EffectComposer(renderer, initialRt);
  if (composer.renderTarget1) composer.renderTarget1.samples = initialSamples;
  if (composer.renderTarget2) composer.renderTarget2.samples = initialSamples;
  composer.setPixelRatio(effectiveDpr);
  composer.setSize(currentWidth, currentHeight);

  // 1. Scene RenderPass (linear HDR, transparent background preserved)
  const renderPass = new RenderPass(scene, camera);
  renderPass.clearColor = new THREE.Color(0x000000);
  renderPass.clearAlpha = 0;
  composer.addPass(renderPass);

  // 2. GTAOPass (half-res or adaptive scale, hardware HalfFloat GPUs only)
  let gtaoPass: GTAOPass | null = null;
  if (activeCaps.supportsHalfFloatColorBuffer && !activeCaps.isSoftwareGl) {
    try {
      const gScale = computeGtaoScale();
      const aoW = Math.max(1, Math.round(currentWidth * effectiveDpr * gScale));
      const aoH = Math.max(1, Math.round(currentHeight * effectiveDpr * gScale));
      gtaoPass = new GTAOPass(scene, camera, aoW, aoH);
      gtaoPass.output = GTAOPass.OUTPUT.Default;
      const initGtao = resolveGtaoPassSettings(activeConfig.aoMode === 'gtao');
      gtaoPass.updateGtaoMaterial(initGtao.gtaoMaterial);
      gtaoPass.updatePdMaterial({ ...GTAO_DENOISE_CONFIG });
      gtaoPass.blendIntensity = initGtao.blendIntensity;
      gtaoPass.enabled = false;
      composer.addPass(gtaoPass);
    } catch (err) {
      console.warn('[ReactorPostFX] GTAOPass unavailable, continuing without AO:', err);
      gtaoPass = null;
    }
  }

  // 3. Lazy BokehPass (allocated ONLY when dofEnabled is true on hardware WebGL2, zero memory when disabled)
  let bokehPass: BokehPass | null = null;
  let bokehFailed = false;

  // 4. Calibrated UnrealBloomPass (honors actual config strength/radius/threshold/scale)
  const initBloomScale = computeBloomScale(activeConfig);
  const bloomPass = new UnrealBloomPass(
    new THREE.Vector2(
      Math.max(1, Math.round(currentWidth * effectiveDpr * initBloomScale)),
      Math.max(1, Math.round(currentHeight * effectiveDpr * initBloomScale))
    ),
    mapBaseBloomStrength(activeConfig.bloomStrength),
    mapBloomRadius(activeConfig.bloomRadius),
    mapBloomThreshold(activeConfig.bloomThreshold)
  );
  bloomPass.enabled = activeConfig.bloomEnabled;
  composer.addPass(bloomPass);

  // 5. Subtle Color Grading & Optical Vignette (linear HDR space, alpha-preserving)
  const colorGradePass = new ShaderPass(ColorGradingVignetteShader);
  colorGradePass.enabled = activeConfig.colorGrading || activeConfig.vignetteStrength > 0.001;
  composer.addPass(colorGradePass);

  // 6. Single OutputPass (ACES Filmic Tone Mapping + Linear -> sRGB encoding)
  const outputPass = new OutputPass();
  composer.addPass(outputPass);

  // 7. Conditional FXAA Pass (placed AFTER OutputPass in sRGB space; honors resolveEffectiveFxaa)
  const fxaaPass = new ShaderPass(FXAAShader);
  fxaaPass.enabled = resolveEffectiveFxaa(activeConfig.fxaaEnabled, initialSamples);
  composer.addPass(fxaaPass);

  const ensureBokehPass = (): BokehPass | null => {
    if (bokehPass || bokehFailed || activeCaps.isSoftwareGl) return bokehPass;
    try {
      const created = new BokehPass(scene, camera, { focus: 41.2, aperture: 0.00012, maxblur: 0.003 });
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
  let lastBloomW = Math.max(1, Math.round(currentWidth * effectiveDpr * initBloomScale));
  let lastBloomH = Math.max(1, Math.round(currentHeight * effectiveDpr * initBloomScale));
  let lastGtaoW = Math.max(1, Math.round(currentWidth * effectiveDpr * 0.5));
  let lastGtaoH = Math.max(1, Math.round(currentHeight * effectiveDpr * 0.5));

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
    }
  };

  const syncTargetsAndPasses = (forceResize = false) => {
    const targetSamples = resolveSamples(activeConfig, activeCaps);
    const targetType = resolveBufferType(activeConfig, activeCaps);
    effectiveDpr = computeEffectiveDpr(activeConfig, activeCaps);
    const bScale = computeBloomScale(activeConfig);
    const gScale = computeGtaoScale();

    const rt1 = composer.renderTarget1;
    const rt2 = composer.renderTarget2;
    let targetRebuilt = false;

    if (rt1 && (rt1.samples !== targetSamples || rt1.texture.type !== targetType)) {
      rt1.samples = targetSamples;
      rt1.texture.type = targetType;
      rt1.dispose();
      targetRebuilt = true;
    }
    if (rt2 && (rt2.samples !== targetSamples || rt2.texture.type !== targetType)) {
      rt2.samples = targetSamples;
      rt2.texture.type = targetType;
      rt2.dispose();
      targetRebuilt = true;
    }

    if (gtaoPass) {
      const aoActive = !adaptiveDisableAo && !activeCaps.isSoftwareGl && activeConfig.aoMode !== 'off';
      gtaoPass.enabled = aoActive;
      const gtaoKey = aoActive ? activeConfig.aoMode : 'off';
      if (aoActive && gtaoKey !== lastGtaoModeKey) {
        const gtaoSettings = resolveGtaoPassSettings(activeConfig.aoMode === 'gtao');
        gtaoPass.blendIntensity = gtaoSettings.blendIntensity;
        gtaoPass.updateGtaoMaterial(gtaoSettings.gtaoMaterial);
        gtaoPass.updatePdMaterial({ ...GTAO_DENOISE_CONFIG });
      }
      lastGtaoModeKey = gtaoKey;
    }

    const wantBokeh = Boolean(activeConfig.dofEnabled) && !activeCaps.isSoftwareGl;
    if (wantBokeh) {
      const bp = ensureBokehPass();
      if (bp) bp.enabled = true;
    } else if (bokehPass) {
      bokehPass.enabled = false;
    }

    bloomPass.enabled = activeConfig.bloomEnabled;
    bloomPass.strength = mapBaseBloomStrength(activeConfig.bloomStrength);
    bloomPass.radius = mapBloomRadius(activeConfig.bloomRadius);
    bloomPass.threshold = mapBloomThreshold(activeConfig.bloomThreshold);

    const wantGrading = activeConfig.colorGrading;
    const vig = Math.max(0, Math.min(0.35, activeConfig.vignetteStrength));
    colorGradePass.enabled = wantGrading || vig > 0.001;
    if (colorGradePass.uniforms) {
      colorGradePass.uniforms.uContrast.value = wantGrading ? 1.045 : 1.0;
      colorGradePass.uniforms.uSaturation.value = wantGrading ? 1.05 : 1.0;
      colorGradePass.uniforms.uVignette.value = vig;
    }

    fxaaPass.enabled = resolveEffectiveFxaa(activeConfig.fxaaEnabled, targetSamples);

    const layoutKey = `${currentWidth}x${currentHeight}@${effectiveDpr.toFixed(4)}:${targetSamples}:${targetType}:${bScale.toFixed(3)}:${gScale.toFixed(3)}:${bokehPass ? 1 : 0}`;
    if (forceResize || targetRebuilt || layoutKey !== lastLayoutKey) {
      lastLayoutKey = layoutKey;
      renderer.setPixelRatio(effectiveDpr);
      composer.setPixelRatio(effectiveDpr);
      renderer.setSize(currentWidth, currentHeight, false);
      composer.setSize(currentWidth, currentHeight);
      syncPassResolutions(effectiveDpr, bScale, gScale);
    }
  };

  syncTargetsAndPasses(true);

  const applyGraphicsConfig = (config: GraphicsConfig, caps?: GpuCapabilities | null) => {
    activeConfig = config;
    if (caps) activeCaps = caps;
    syncTargetsAndPasses();
  };

  const setAdaptiveRenderScale = (scale: number | null) => {
    if (adaptiveRenderScale === scale) return;
    adaptiveRenderScale = scale;
    syncTargetsAndPasses();
  };

  const setAdaptiveOverrides = (overrides: {
    renderScale?: number | null;
    disableAo?: boolean;
    bloomResolutionScale?: number | null;
    gtaoResolutionScale?: number | null;
  }) => {
    let changed = false;
    if (overrides.renderScale !== undefined && overrides.renderScale !== adaptiveRenderScale) {
      adaptiveRenderScale = overrides.renderScale;
      changed = true;
    }
    if (overrides.disableAo !== undefined && overrides.disableAo !== adaptiveDisableAo) {
      adaptiveDisableAo = overrides.disableAo;
      changed = true;
    }
    if (overrides.bloomResolutionScale !== undefined && overrides.bloomResolutionScale !== adaptiveBloomScale) {
      adaptiveBloomScale = overrides.bloomResolutionScale;
      changed = true;
    }
    if (overrides.gtaoResolutionScale !== undefined && overrides.gtaoResolutionScale !== adaptiveGtaoScale) {
      adaptiveGtaoScale = overrides.gtaoResolutionScale;
      changed = true;
    }
    if (changed) syncTargetsAndPasses();
  };

  const setHeadroomConfirmed = (confirmed: boolean) => {
    if (headroomConfirmed === confirmed) return;
    headroomConfirmed = confirmed;
    if (activeConfig.targetDpr === 'auto') syncTargetsAndPasses();
  };

  const updateSize = (w: number, h: number) => {
    const nextW = Math.max(1, w);
    const nextH = Math.max(1, h);
    if (nextW === currentWidth && nextH === currentHeight) return;
    currentWidth = nextW;
    currentHeight = nextH;
    camera.aspect = currentWidth / currentHeight;
    camera.updateProjectionMatrix();
    syncTargetsAndPasses(true);
  };

  const dispose = () => {
    try { composer.dispose(); } catch {}
    try { gtaoPass?.dispose(); } catch {}
    try { bokehPass?.dispose(); } catch {}
    try { bloomPass.dispose(); } catch {}
    try { colorGradePass.dispose(); } catch {}
    try { outputPass.dispose(); } catch {}
    try { fxaaPass.dispose(); } catch {}
  };

  return {
    composer, bloomPass, colorGradePass, gtaoPass,
    get bokehPass() { return bokehPass; },
    applyGraphicsConfig, setAdaptiveRenderScale, setAdaptiveOverrides, setHeadroomConfirmed, updateSize,
    getEffectiveDpr: () => effectiveDpr,
    getEffectiveRenderScale: () => (adaptiveRenderScale !== null ? adaptiveRenderScale : activeConfig.renderScale),
    getAntialiasingState: () => ({
      renderTarget1Samples: Number(composer.renderTarget1?.samples ?? 0),
      renderTarget2Samples: Number(composer.renderTarget2?.samples ?? 0),
      renderTarget1TextureType: Number(composer.renderTarget1?.texture?.type ?? THREE.UnsignedByteType),
      renderTarget2TextureType: Number(composer.renderTarget2?.texture?.type ?? THREE.UnsignedByteType),
      fxaaPassEnabled: Boolean(fxaaPass?.enabled),
    }),
    getMemoryTargetInfo: () => ({
      composerWidth: Math.max(1, Math.round(currentWidth * effectiveDpr)),
      composerHeight: Math.max(1, Math.round(currentHeight * effectiveDpr)),
      composerSamples: Number(composer.renderTarget1?.samples ?? 0),
      composerIsHalfFloat: composer.renderTarget1?.texture?.type === THREE.HalfFloatType,
      gtaoEnabled: Boolean(gtaoPass?.enabled), gtaoWidth: lastGtaoW, gtaoHeight: lastGtaoH,
      bloomEnabled: Boolean(bloomPass.enabled), bloomWidth: lastBloomW, bloomHeight: lastBloomH,
      bokehAllocated: bokehPass !== null,
    }),
    getEnabledPassLabels: () => {
      const passes = composer.passes || [];
      return resolveComposerPassLabels(passes).filter((_, i) => Boolean(passes[i]?.enabled));
    },
    dispose,
  };
}
