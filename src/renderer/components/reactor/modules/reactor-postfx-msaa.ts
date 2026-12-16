import * as THREE from 'three';
import { FullScreenQuad, Pass } from 'three/examples/jsm/postprocessing/Pass.js';
import { CopyShader } from 'three/examples/jsm/shaders/CopyShader.js';

export interface Arc098PipelineFlags {
  singleResolveMsaa: boolean;
  fusedPostFxOutput: boolean;
  gtaoViewportScissor: boolean;
}

const DEFAULT_ARC098_PIPELINE_FLAGS: Readonly<Arc098PipelineFlags> = {
  singleResolveMsaa: true,
  fusedPostFxOutput: true,
  gtaoViewportScissor: true,
};

export const ARC098_PIPELINE_FLAGS: Arc098PipelineFlags = {
  ...DEFAULT_ARC098_PIPELINE_FLAGS,
};

export function getArc098PipelineFlags(): Arc098PipelineFlags {
  return { ...ARC098_PIPELINE_FLAGS };
}

export function setArc098PipelineFlags(patch: Partial<Arc098PipelineFlags>): Arc098PipelineFlags {
  if (typeof patch.singleResolveMsaa === 'boolean') {
    ARC098_PIPELINE_FLAGS.singleResolveMsaa = patch.singleResolveMsaa;
  }
  if (typeof patch.fusedPostFxOutput === 'boolean') {
    ARC098_PIPELINE_FLAGS.fusedPostFxOutput = patch.fusedPostFxOutput;
  }
  if (typeof patch.gtaoViewportScissor === 'boolean') {
    ARC098_PIPELINE_FLAGS.gtaoViewportScissor = patch.gtaoViewportScissor;
  }
  return getArc098PipelineFlags();
}

export function resetArc098PipelineFlags(): Arc098PipelineFlags {
  ARC098_PIPELINE_FLAGS.singleResolveMsaa = DEFAULT_ARC098_PIPELINE_FLAGS.singleResolveMsaa;
  ARC098_PIPELINE_FLAGS.fusedPostFxOutput = DEFAULT_ARC098_PIPELINE_FLAGS.fusedPostFxOutput;
  ARC098_PIPELINE_FLAGS.gtaoViewportScissor = DEFAULT_ARC098_PIPELINE_FLAGS.gtaoViewportScissor;
  return getArc098PipelineFlags();
}

/**
 * Single-Resolve MSAA scene pass built exclusively on the public Three.js r174 API.
 *
 * Contract:
 * - `needsSwap = false`: writes scene output directly into EffectComposer's `readBuffer`.
 * - When `effectiveSamples > 0` and not rendering directly to screen, renders the 3D scene
 *   into a dedicated multisampled `sceneMsaaTarget` (`depthBuffer: true`, `stencilBuffer: false`).
 *   Three.js r174 `WebGLRenderer` resolves `sceneMsaaTarget` into `sceneMsaaTarget.texture`
 *   as `renderer.render(scene, camera)` completes, after which a `NoBlending` FullScreenQuad
 *   transfers the resolved HDR texture into the 0-sample `readBuffer` without double clearing.
 * - When `effectiveSamples === 0` or `renderToScreen === true`, renders directly without
 *   allocating or copying through a dedicated MSAA target.
 */
export class ArcMsaaScenePass extends Pass {
  public readonly name = 'ArcMsaaScenePass';
  public scene: THREE.Scene;
  public camera: THREE.Camera;
  public overrideMaterial: THREE.Material | null = null;
  public clearColor: THREE.Color | null = null;
  public clearAlpha: number | null = null;
  public clearDepth = false;

  private sceneMsaaTarget: THREE.WebGLRenderTarget | null = null;
  private emergencyFallbackTarget: THREE.WebGLRenderTarget | null = null;
  private emergencyDepthFallbackActive = false;
  private targetWidth: number;
  private targetHeight: number;
  private effectiveSamples: number;
  private colorType: THREE.TextureDataType;
  private copyMaterial: THREE.ShaderMaterial | null = null;
  private fsQuad: FullScreenQuad | null = null;
  private readonly oldClearColor = new THREE.Color();
  private disposed = false;

  constructor(
    scene: THREE.Scene,
    camera: THREE.Camera,
    width: number,
    height: number,
    effectiveSamples: number,
    colorType: THREE.TextureDataType,
    clearColor: THREE.Color | null = null,
    clearAlpha: number | null = null
  ) {
    super();
    this.scene = scene;
    this.camera = camera;
    this.clearColor = clearColor;
    this.clearAlpha = clearAlpha;
    this.clear = true;
    this.clearDepth = false;
    this.needsSwap = false;

    this.targetWidth = Math.max(1, Math.round(width));
    this.targetHeight = Math.max(1, Math.round(height));
    this.effectiveSamples = Math.max(0, Math.round(effectiveSamples));
    this.colorType = colorType;

    this.ensureMsaaResources();
  }

  public getSceneTargetSamples(): number {
    return this.sceneMsaaTarget ? Number(this.sceneMsaaTarget.samples ?? 0) : 0;
  }

  public getSceneTargetTextureType(): THREE.TextureDataType {
    return this.sceneMsaaTarget ? this.sceneMsaaTarget.texture.type : this.colorType;
  }

  public getSceneMsaaTarget(): THREE.WebGLRenderTarget | null {
    return this.sceneMsaaTarget;
  }

  public isEmergencyDepthFallbackActive(): boolean {
    return this.emergencyDepthFallbackActive;
  }

  private ensureCopyResources(): void {
    if (this.copyMaterial && this.fsQuad) return;
    this.copyMaterial = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.clone(CopyShader.uniforms),
      vertexShader: CopyShader.vertexShader,
      fragmentShader: CopyShader.fragmentShader,
      blending: THREE.NoBlending,
      depthTest: false,
      depthWrite: false,
    });
    this.fsQuad = new FullScreenQuad(this.copyMaterial);
  }

  private disposeMsaaTarget(): void {
    if (this.sceneMsaaTarget) {
      this.sceneMsaaTarget.dispose();
      this.sceneMsaaTarget = null;
    }
  }

  private disposeEmergencyFallbackTarget(): void {
    if (this.emergencyFallbackTarget) {
      this.emergencyFallbackTarget.dispose();
      this.emergencyFallbackTarget = null;
    }
  }

  private ensureEmergencyFallbackTarget(): THREE.WebGLRenderTarget | null {
    if (this.disposed) return null;
    if (this.emergencyFallbackTarget && this.emergencyFallbackTarget.texture.type === this.colorType) {
      return this.emergencyFallbackTarget;
    }
    this.disposeEmergencyFallbackTarget();
    try {
      const rt = new THREE.WebGLRenderTarget(this.targetWidth, this.targetHeight, {
        type: this.colorType,
        samples: 0,
        depthBuffer: true,
        stencilBuffer: false,
      });
      rt.texture.name = 'ArcMsaaScenePass.emergencyDepthFallback';
      this.emergencyFallbackTarget = rt;
      this.ensureCopyResources();
      return rt;
    } catch {
      this.emergencyFallbackTarget = null;
      return null;
    }
  }

  private ensureMsaaResources(): void {
    if (this.disposed) return;
    if (this.effectiveSamples <= 0) {
      this.disposeMsaaTarget();
      return;
    }
    if (
      this.sceneMsaaTarget &&
      this.sceneMsaaTarget.samples === this.effectiveSamples &&
      this.sceneMsaaTarget.texture.type === this.colorType
    ) {
      return;
    }
    this.disposeMsaaTarget();
    try {
      const rt = new THREE.WebGLRenderTarget(this.targetWidth, this.targetHeight, {
        type: this.colorType,
        samples: this.effectiveSamples,
        depthBuffer: true,
        stencilBuffer: false,
      });
      rt.texture.name = 'ArcMsaaScenePass.sceneMsaa';
      this.sceneMsaaTarget = rt;
      this.ensureCopyResources();
    } catch {
      this.sceneMsaaTarget = null;
    }
  }

  public configure(effectiveSamples: number, colorType: THREE.TextureDataType): boolean {
    const nextSamples = Math.max(0, Math.round(effectiveSamples));
    const changed = nextSamples !== this.effectiveSamples || colorType !== this.colorType;
    if (!changed && (nextSamples === 0 || this.sceneMsaaTarget !== null)) {
      return false;
    }
    this.effectiveSamples = nextSamples;
    this.colorType = colorType;
    if (nextSamples > 0) this.disposeEmergencyFallbackTarget();
    this.ensureMsaaResources();
    return changed;
  }

  public handleContextRestored(maxSamples?: number): void {
    if (typeof maxSamples === 'number' && Number.isFinite(maxSamples)) {
      this.effectiveSamples = Math.min(this.effectiveSamples, Math.max(0, Math.round(maxSamples)));
    }
    this.disposeMsaaTarget();
    this.disposeEmergencyFallbackTarget();
    this.emergencyDepthFallbackActive = false;
    this.ensureMsaaResources();
  }

  public override setSize(width: number, height: number): void {
    const nextW = Math.max(1, Math.round(width));
    const nextH = Math.max(1, Math.round(height));
    if (nextW === this.targetWidth && nextH === this.targetHeight) return;
    this.targetWidth = nextW;
    this.targetHeight = nextH;
    if (this.sceneMsaaTarget) {
      this.sceneMsaaTarget.setSize(nextW, nextH);
    }
    if (this.emergencyFallbackTarget) {
      this.emergencyFallbackTarget.setSize(nextW, nextH);
    }
  }

  public override render(
    renderer: THREE.WebGLRenderer,
    _writeBuffer: THREE.WebGLRenderTarget,
    readBuffer: THREE.WebGLRenderTarget
  ): void {
    const oldAutoClear = renderer.autoClear;
    const oldRenderTarget = renderer.getRenderTarget();
    const hasCustomClearColor = this.clearColor !== null;
    const hasCustomClearAlpha = this.clearAlpha !== null;
    const hasOverrideMaterial = this.overrideMaterial !== null;
    let oldClearAlpha = 0;
    let oldOverrideMaterial: THREE.Material | null = null;

    renderer.autoClear = false;

    if (hasOverrideMaterial) {
      oldOverrideMaterial = this.scene.overrideMaterial;
      this.scene.overrideMaterial = this.overrideMaterial;
    }

    if (hasCustomClearColor) {
      renderer.getClearColor(this.oldClearColor);
      renderer.setClearColor(this.clearColor!, renderer.getClearAlpha());
    }

    if (hasCustomClearAlpha) {
      oldClearAlpha = renderer.getClearAlpha();
      renderer.setClearAlpha(this.clearAlpha!);
    }

    try {
      const useDedicatedMsaa =
        this.effectiveSamples > 0 && !this.renderToScreen && this.sceneMsaaTarget !== null;

      if (useDedicatedMsaa) {
        this.emergencyDepthFallbackActive = false;
        this.disposeEmergencyFallbackTarget();
        const msaaTarget = this.sceneMsaaTarget!;
        if (msaaTarget.width !== readBuffer.width || msaaTarget.height !== readBuffer.height) {
          this.targetWidth = Math.max(1, readBuffer.width);
          this.targetHeight = Math.max(1, readBuffer.height);
          msaaTarget.setSize(this.targetWidth, this.targetHeight);
        }

        renderer.setRenderTarget(msaaTarget);
        if (this.clearDepth) {
          renderer.clearDepth();
        }
        if (this.clear) {
          renderer.clear(renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil);
        }

        // Three.js r174 WebGLRenderer resolves msaaTarget into msaaTarget.texture as render() completes.
        renderer.render(this.scene, this.camera);

        this.ensureCopyResources();
        if (this.copyMaterial && this.fsQuad) {
          this.copyMaterial.uniforms.tDiffuse.value = msaaTarget.texture;
          renderer.setRenderTarget(readBuffer);
          // Fullscreen NoBlending quad overwrites readBuffer completely — no redundant destination clear.
          this.fsQuad.render(renderer);
        }
      } else if (!this.renderToScreen && readBuffer.depthBuffer === false) {
        // Emergency copy-back fallback: readBuffer has no depth attachment, so render into a 0-sample depth-enabled target and copy back.
        const fallbackTarget = this.ensureEmergencyFallbackTarget();
        if (fallbackTarget) {
          this.emergencyDepthFallbackActive = true;
          if (fallbackTarget.width !== readBuffer.width || fallbackTarget.height !== readBuffer.height) {
            this.targetWidth = Math.max(1, readBuffer.width);
            this.targetHeight = Math.max(1, readBuffer.height);
            fallbackTarget.setSize(this.targetWidth, this.targetHeight);
          }
          renderer.setRenderTarget(fallbackTarget);
          if (this.clearDepth) renderer.clearDepth();
          if (this.clear) renderer.clear(renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil);
          renderer.render(this.scene, this.camera);

          this.ensureCopyResources();
          if (this.copyMaterial && this.fsQuad) {
            this.copyMaterial.uniforms.tDiffuse.value = fallbackTarget.texture;
            renderer.setRenderTarget(readBuffer);
            this.fsQuad.render(renderer);
          }
        } else {
          this.emergencyDepthFallbackActive = false;
          renderer.setRenderTarget(readBuffer);
          if (this.clearDepth) renderer.clearDepth();
          if (this.clear) renderer.clear(renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil);
          renderer.render(this.scene, this.camera);
        }
      } else {
        this.emergencyDepthFallbackActive = false;
        this.disposeEmergencyFallbackTarget();
        renderer.setRenderTarget(this.renderToScreen ? null : readBuffer);
        if (this.clearDepth) {
          renderer.clearDepth();
        }
        if (this.clear) {
          renderer.clear(renderer.autoClearColor, renderer.autoClearDepth, renderer.autoClearStencil);
        }
        renderer.render(this.scene, this.camera);
      }
    } finally {
      if (hasCustomClearColor) {
        renderer.setClearColor(this.oldClearColor);
      }
      if (hasCustomClearAlpha) {
        renderer.setClearAlpha(oldClearAlpha);
      }
      if (hasOverrideMaterial) {
        this.scene.overrideMaterial = oldOverrideMaterial;
      }
      renderer.autoClear = oldAutoClear;
      renderer.setRenderTarget(oldRenderTarget);
    }
  }

  public override dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.disposeMsaaTarget();
    this.disposeEmergencyFallbackTarget();
    if (this.copyMaterial) {
      this.copyMaterial.dispose();
      this.copyMaterial = null;
    }
    if (this.fsQuad) {
      this.fsQuad.dispose();
      this.fsQuad = null;
    }
  }
}
