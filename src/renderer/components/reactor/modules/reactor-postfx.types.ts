import type * as THREE from 'three';
import type { EffectComposer } from 'three/examples/jsm/postprocessing/EffectComposer.js';
import type { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import type { UnrealBloomPass } from 'three/examples/jsm/postprocessing/UnrealBloomPass.js';
import type { BokehPass } from 'three/examples/jsm/postprocessing/BokehPass.js';
import type { GraphicsConfig } from '../../../features/settings/logic/graphics-presets';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import type { ColorGradePassLike } from './reactor-postfx-shaders';
import type { ArcLinearBloomPass } from './reactor-postfx-bloom';

export interface ReactorPostFxAntialiasingState {
  renderTarget1Samples: number;
  renderTarget2Samples: number;
  renderTarget1TextureType: number;
  renderTarget2TextureType: number;
  fxaaPassEnabled: boolean;
  sceneTargetSamples?: number;
  requestedMsaaSamples?: number;
  runtimeEffectiveMsaa?: number;
  singleResolveMsaa?: boolean;
}

export interface ReactorPostFxMemoryInfo {
  composerWidth: number;
  composerHeight: number;
  composerSamples: number;
  composerIsHalfFloat: boolean;
  singleResolveMsaa?: boolean;
  sceneMsaaWidth: number;
  sceneMsaaHeight: number;
  sceneMsaaSamples: number;
  emergencyDepthFallbackActive: boolean;
  gtaoEnabled: boolean;
  gtaoWidth: number;
  gtaoHeight: number;
  bloomEnabled: boolean;
  bloomWidth: number;
  bloomHeight: number;
  bokehAllocated: boolean;
}

export type ReactorBloomPassLike = UnrealBloomPass | ArcLinearBloomPass;

export interface ReactorPostFX {
  composer: EffectComposer;
  bloomPass: ReactorBloomPassLike;
  colorGradePass?: ColorGradePassLike;
  readonly gtaoPass: GTAOPass | null;
  readonly bokehPass: BokehPass | null;
  applyGraphicsConfig: (
    config: GraphicsConfig,
    caps?: GpuCapabilities | null,
    options?: { requestedMsaaSamples?: number }
  ) => void;
  setAdaptiveRenderScale: (scale: number | null) => void;
  setAdaptiveOverrides: (overrides: {
    renderScale?: number | null;
    disableAo?: boolean;
    bloomResolutionScale?: number | null;
    gtaoResolutionScale?: number | null;
  }) => void;
  setHeadroomConfirmed?: (confirmed: boolean) => void;
  updateSize: (width: number, height: number) => void;
  updateGtaoScissor?: (centerWorld: THREE.Vector3, boundingRadiusWorld: number) => void;
  handleContextRestored?: (caps?: GpuCapabilities | null) => void;
  getEffectiveDpr: () => number;
  getEffectiveRenderScale: () => number;
  getAntialiasingState?: () => ReactorPostFxAntialiasingState;
  getMemoryTargetInfo?: () => ReactorPostFxMemoryInfo;
  getEnabledPassLabels?: () => string[];
  dispose: () => void;
}
