import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { ArcMsaaScenePass } from '../modules/reactor-postfx-msaa';
import { attachArcGtaoAdapter } from '../modules/reactor-postfx-gtao';
import {
  areGtaoFuseTargetsCompatible,
  createFusedMsaaGtaoBlendMaterial,
  shouldDeferMsaaCopyToGtao,
} from '../modules/reactor-postfx-gtao-blend';

function createMockRenderer(initialTarget: THREE.WebGLRenderTarget | null = null) {
  let currentTarget = initialTarget;
  const clearColor = new THREE.Color(0.1, 0.2, 0.3);
  let clearAlpha = 0.8;
  return {
    autoClear: true,
    autoClearColor: true,
    autoClearDepth: true,
    autoClearStencil: false,
    getRenderTarget: vi.fn(() => currentTarget),
    setRenderTarget: vi.fn((rt: THREE.WebGLRenderTarget | null) => {
      currentTarget = rt;
    }),
    getClearColor: vi.fn((out: THREE.Color) => out.copy(clearColor)),
    setClearColor: vi.fn((c: THREE.ColorRepresentation, a?: number) => {
      clearColor.set(c);
      if (typeof a === 'number') clearAlpha = a;
    }),
    getClearAlpha: vi.fn(() => clearAlpha),
    setClearAlpha: vi.fn((a: number) => {
      clearAlpha = a;
    }),
    clear: vi.fn(),
    clearDepth: vi.fn(),
    render: vi.fn(),
  } as unknown as THREE.WebGLRenderer;
}

function createFakeAdapterPass(width = 320, height = 180) {
  const scene = new THREE.Scene();
  const normalRt = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType });
  const gtaoRt = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType });
  const pdRt = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType });
  const gtaoMaterial = new THREE.ShaderMaterial({ blending: THREE.NoBlending });
  const pdMaterial = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: gtaoRt.texture } },
    blending: THREE.NormalBlending,
  });
  const blendMaterial = new THREE.ShaderMaterial({
    uniforms: { intensity: { value: 1 }, tDiffuse: { value: null } },
    blending: THREE.CustomBlending,
  });
  const copyMaterial = new THREE.ShaderMaterial();
  const renderPassSpy = vi.fn();
  const renderSpy = vi.fn();
  const pass = {
    scene,
    output: GTAOPass.OUTPUT.Default as number,
    needsSwap: true,
    renderToScreen: false,
    blendIntensity: 0.72,
    normalRenderTarget: normalRt,
    gtaoRenderTarget: gtaoRt,
    pdRenderTarget: pdRt,
    gtaoMaterial,
    pdMaterial,
    blendMaterial,
    copyMaterial,
    overrideVisibility: vi.fn(),
    restoreVisibility: vi.fn(),
    renderPass: renderPassSpy,
    render: renderSpy,
    dispose() {
      this.normalRenderTarget.dispose();
      this.gtaoRenderTarget.dispose();
      this.pdRenderTarget.dispose();
      this.pdMaterial.dispose();
      this.copyMaterial.dispose();
    },
  };
  return { pass: pass as unknown as GTAOPass, raw: pass, gtaoRt, pdRt, blendMaterial, renderPassSpy, renderSpy };
}

describe('ARC-116B: ArcMsaaScenePass copyTargetToBuffer & Deferred Ownership', () => {
  it('copyTargetToBuffer copies without clear() and restores renderTarget and autoClear on success and throw', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const prevRt = new THREE.WebGLRenderTarget(16, 16);
    const srcRt = new THREE.WebGLRenderTarget(64, 64, { type: THREE.HalfFloatType });
    const dstRt = new THREE.WebGLRenderTarget(64, 64, { type: THREE.HalfFloatType });
    const renderer = createMockRenderer(prevRt);
    const pass = new ArcMsaaScenePass(scene, camera, 64, 64, 4, THREE.HalfFloatType);

    pass.copyTargetToBuffer(renderer, srcRt, dstRt);
    expect(renderer.clear).not.toHaveBeenCalled();
    expect(renderer.render).toHaveBeenCalledTimes(1);
    expect(renderer.getRenderTarget()).toBe(prevRt);
    expect(renderer.autoClear).toBe(true);

    const copyMat = Reflect.get(pass, 'copyMaterial') as THREE.ShaderMaterial;
    expect(copyMat.blending).toBe(THREE.NoBlending);
    expect(copyMat.uniforms.tDiffuse.value).toBe(srcRt.texture);

    vi.mocked(renderer.render).mockImplementationOnce(() => {
      renderer.autoClear = false;
      renderer.setRenderTarget(dstRt);
      throw new Error('copy quad boom');
    });
    expect(() => pass.copyTargetToBuffer(renderer, srcRt, dstRt)).toThrow('copy quad boom');
    expect(renderer.getRenderTarget()).toBe(prevRt);
    expect(renderer.autoClear).toBe(true);

    pass.dispose();
    prevRt.dispose();
    srcRt.dispose();
    dstRt.dispose();
  });

  it('handles normal copy, deferral, throwing predicate, emergency fallback, and deferred lifecycle clears', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera();
    const readBuf = new THREE.WebGLRenderTarget(64, 64, { type: THREE.HalfFloatType, depthBuffer: false });
    const writeBuf = new THREE.WebGLRenderTarget(64, 64, { type: THREE.HalfFloatType });
    const renderer = createMockRenderer();
    const pass = new ArcMsaaScenePass(scene, camera, 64, 64, 4, THREE.HalfFloatType);
    const copySpy = vi.spyOn(pass, 'copyTargetToBuffer');

    // No predicate -> copies normally
    pass.render(renderer, writeBuf, readBuf);
    expect(copySpy).toHaveBeenCalledTimes(1);
    expect(pass.consumeDeferredResolvedTarget()).toBeNull();

    // Predicate false -> copies normally
    copySpy.mockClear();
    pass.setShouldDeferMsaaCopy(() => false);
    pass.render(renderer, writeBuf, readBuf);
    expect(copySpy).toHaveBeenCalledTimes(1);
    expect(pass.consumeDeferredResolvedTarget()).toBeNull();

    // Predicate throws -> fails closed and copies normally
    copySpy.mockClear();
    pass.setShouldDeferMsaaCopy(() => { throw new Error('predicate boom'); });
    pass.render(renderer, writeBuf, readBuf);
    expect(copySpy).toHaveBeenCalledTimes(1);
    expect(pass.consumeDeferredResolvedTarget()).toBeNull();

    // Predicate true -> defers copy, consume returns target once then null
    copySpy.mockClear();
    pass.setShouldDeferMsaaCopy(() => true);
    pass.render(renderer, writeBuf, readBuf);
    expect(copySpy).not.toHaveBeenCalled();
    const target1 = pass.consumeDeferredResolvedTarget();
    expect(target1).toBe(pass.getSceneMsaaTarget());
    expect(pass.consumeDeferredResolvedTarget()).toBeNull();

    // Clears deferred target on next render start, configure, context restore, and dispose
    pass.render(renderer, writeBuf, readBuf);
    pass.configure(2, THREE.HalfFloatType);
    expect(pass.consumeDeferredResolvedTarget()).toBeNull();

    pass.render(renderer, writeBuf, readBuf);
    pass.handleContextRestored(4);
    expect(pass.consumeDeferredResolvedTarget()).toBeNull();

    // Emergency depth fallback (effectiveSamples === 0, readBuffer.depthBuffer === false) never defers
    copySpy.mockClear();
    pass.configure(0, THREE.HalfFloatType);
    pass.render(renderer, writeBuf, readBuf);
    expect(pass.isEmergencyDepthFallbackActive()).toBe(true);
    expect(copySpy).toHaveBeenCalledTimes(1);
    expect(pass.consumeDeferredResolvedTarget()).toBeNull();

    // Cleared on dispose
    pass.configure(4, THREE.HalfFloatType);
    pass.render(renderer, writeBuf, readBuf);
    pass.dispose();
    expect(pass.consumeDeferredResolvedTarget()).toBeNull();

    readBuf.dispose();
    writeBuf.dispose();
  });
});

describe('ARC-116B: shouldDeferMsaaCopyToGtao Predicate', () => {
  it('enforces all adjacency, mode, sample, callback, and screen-output rules without stale renderToScreen', () => {
    const msaa = { enabled: true, getSceneTargetSamples: () => 4 };
    const disabledBetween = { enabled: false };
    const enabledBetween = { enabled: true };
    const gtao = { enabled: true, output: GTAOPass.OUTPUT.Default, renderToScreen: true }; // stale true!
    const outputPass = { enabled: true };
    const adapter = { mode: 'in-place' };

    const base = {
      composerPasses: [msaa, disabledBetween, gtao, outputPass],
      composerRenderToScreen: true,
      msaaPass: msaa,
      gtaoPass: gtao,
      gtaoAdapter: adapter,
      hasDeferredCallbacks: true,
    };

    // Valid even though gtao.renderToScreen held stale true from previous frame
    expect(shouldDeferMsaaCopyToGtao(base)).toBe(true);
    expect(shouldDeferMsaaCopyToGtao({ ...base, gtaoPass: { ...gtao, enabled: false } })).toBe(false);
    expect(shouldDeferMsaaCopyToGtao({ ...base, gtaoAdapter: { mode: 'fallback-default' } })).toBe(false);
    expect(shouldDeferMsaaCopyToGtao({ ...base, gtaoPass: { ...gtao, output: GTAOPass.OUTPUT.AO } })).toBe(false);
    expect(shouldDeferMsaaCopyToGtao({ ...base, composerPasses: [msaa, enabledBetween, gtao, outputPass] })).toBe(false);
    expect(shouldDeferMsaaCopyToGtao({ ...base, msaaPass: { getSceneTargetSamples: () => 0 } })).toBe(false);
    expect(shouldDeferMsaaCopyToGtao({ ...base, hasDeferredCallbacks: false })).toBe(false);
    // When GTAO is the last enabled pass with composerRenderToScreen = true -> false
    expect(shouldDeferMsaaCopyToGtao({ ...base, composerPasses: [msaa, gtao, { enabled: false }] })).toBe(false);
    // When composerRenderToScreen = false -> allowed even without pass after GTAO
    expect(shouldDeferMsaaCopyToGtao({ ...base, composerPasses: [msaa, gtao], composerRenderToScreen: false })).toBe(true);
  });
});

describe('ARC-116B: Target Compatibility & Fused GTAO Adapter', () => {
  it('validates dimensions, type, format, and colorSpace in areGtaoFuseTargetsCompatible', () => {
    const base = () => new THREE.WebGLRenderTarget(128, 72, { type: THREE.HalfFloatType, format: THREE.RGBAFormat });
    const a = base();
    const b = base();
    expect(areGtaoFuseTargetsCompatible(a, b)).toBe(true);

    b.setSize(64, 72);
    expect(areGtaoFuseTargetsCompatible(a, b)).toBe(false);
    b.setSize(128, 72);

    b.texture.type = THREE.UnsignedByteType;
    expect(areGtaoFuseTargetsCompatible(a, b)).toBe(false);
    b.texture.type = THREE.HalfFloatType;

    b.texture.format = THREE.RGBFormat as THREE.PixelFormat;
    expect(areGtaoFuseTargetsCompatible(a, b)).toBe(false);
    b.texture.format = THREE.RGBAFormat;

    b.texture.colorSpace = THREE.SRGBColorSpace;
    expect(areGtaoFuseTargetsCompatible(a, b)).toBe(false);

    a.dispose();
    b.dispose();
  });

  it('uses fused NoBlending material with approved formula, flushes on incompatibility/stock/error, and disposes once', () => {
    const f = createFakeAdapterPass(128, 72);
    const renderer = createMockRenderer();
    const readBuffer = new THREE.WebGLRenderTarget(128, 72, { type: THREE.HalfFloatType });
    const writeBuffer = new THREE.WebGLRenderTarget(128, 72, { type: THREE.HalfFloatType });
    const deferredRt = new THREE.WebGLRenderTarget(128, 72, { type: THREE.HalfFloatType });

    let pending: THREE.WebGLRenderTarget | null = deferredRt;
    const consumeSpy = vi.fn(() => { const r = pending; pending = null; return r; });
    const flushSpy = vi.fn();
    const fusedMat = createFusedMsaaGtaoBlendMaterial();
    expect(fusedMat.blending).toBe(THREE.NoBlending);
    expect(fusedMat.depthTest).toBe(false);
    expect(fusedMat.depthWrite).toBe(false);
    expect(fusedMat.transparent).toBe(false);
    expect(fusedMat.fragmentShader).toContain('mix(vec3(1.0), aoTexel.rgb, intensity)');
    expect(fusedMat.fragmentShader).toContain('sceneTexel.rgb * aoFactor');
    expect(fusedMat.fragmentShader).toContain('sceneTexel.a * aoTexel.a');
    const fusedDisposeSpy = vi.spyOn(fusedMat, 'dispose');

    const origRenderPass = f.renderPassSpy;
    const adapter = attachArcGtaoAdapter(f.pass, {
      consumeDeferredSceneTarget: consumeSpy,
      flushDeferredSceneTarget: flushSpy,
      createFusedBlendMaterial: () => fusedMat,
    });

    // Compatible deferred scene -> fused material used, no flush
    f.pass.render(renderer, writeBuffer, readBuffer, 0.016, false);
    expect(consumeSpy).toHaveBeenCalledTimes(1);
    expect(flushSpy).not.toHaveBeenCalled();
    expect(fusedMat.uniforms.tScene.value).toBe(deferredRt.texture);
    expect(fusedMat.uniforms.tDiffuse.value).toBe(f.raw.pdRenderTarget.texture);
    expect(fusedMat.uniforms.intensity.value).toBe(0.72);
    expect(origRenderPass).toHaveBeenCalledWith(renderer, fusedMat, readBuffer);

    // No deferred scene -> stock blendMaterial
    origRenderPass.mockClear();
    f.pass.render(renderer, writeBuffer, readBuffer, 0.016, false);
    expect(origRenderPass).toHaveBeenCalledWith(renderer, f.blendMaterial, readBuffer);

    // Incompatible deferred scene -> flush + stock blendMaterial
    origRenderPass.mockClear();
    const mismatchRt = new THREE.WebGLRenderTarget(64, 72, { type: THREE.HalfFloatType });
    pending = mismatchRt;
    f.pass.render(renderer, writeBuffer, readBuffer, 0.016, false);
    expect(flushSpy).toHaveBeenCalledWith(renderer, mismatchRt, readBuffer);
    expect(origRenderPass).toHaveBeenCalledWith(renderer, f.blendMaterial, readBuffer);

    // Diagnostic output / renderToScreen with deferred scene -> flush before origRender
    flushSpy.mockClear();
    pending = deferredRt;
    f.raw.output = GTAOPass.OUTPUT.Normal;
    f.renderSpy.mockImplementationOnce(() => {
      expect(flushSpy).toHaveBeenCalledWith(renderer, deferredRt, readBuffer);
    });
    f.pass.render(renderer, writeBuffer, readBuffer, 0.016, false);
    expect(flushSpy).toHaveBeenCalledTimes(1);

    // Exception during render clears pending & resets suppression flag
    f.raw.output = GTAOPass.OUTPUT.Default;
    pending = deferredRt;
    f.renderSpy.mockImplementationOnce(() => { throw new Error('inner boom'); });
    expect(() => f.pass.render(renderer, writeBuffer, readBuffer, 0.016, false)).toThrow('inner boom');
    expect(pending).toBeNull();
    expect(renderer.autoClear).toBe(true);
    origRenderPass.mockClear();
    f.pass.renderPass(renderer, f.raw.gtaoMaterial, f.raw.gtaoRenderTarget, 0xffffff, 1.0);
    expect(origRenderPass).toHaveBeenCalledWith(renderer, f.raw.gtaoMaterial, f.raw.gtaoRenderTarget, 0xffffff, 1.0);

    // dispose() disposes fused material once and restores original renderPass/render
    adapter.dispose();
    adapter.dispose();
    expect(fusedDisposeSpy).toHaveBeenCalledTimes(1);
    expect(f.raw.renderPass).toBe(origRenderPass);
    expect(f.raw.render).toBe(f.renderSpy);

    f.pass.dispose();
    readBuffer.dispose();
    writeBuffer.dispose();
    deferredRt.dispose();
    mismatchRt.dispose();
  });

  it('falls back to flush + stock blend when fused material creation throws, and ignores single callback', () => {
    const f = createFakeAdapterPass(128, 72);
    const renderer = createMockRenderer();
    const readBuffer = new THREE.WebGLRenderTarget(128, 72, { type: THREE.HalfFloatType });
    const writeBuffer = new THREE.WebGLRenderTarget(128, 72, { type: THREE.HalfFloatType });
    const deferredRt = new THREE.WebGLRenderTarget(128, 72, { type: THREE.HalfFloatType });
    const flushSpy = vi.fn();
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    let pending: THREE.WebGLRenderTarget | null = deferredRt;
    const adapter = attachArcGtaoAdapter(f.pass, {
      consumeDeferredSceneTarget: () => { const r = pending; pending = null; return r; },
      flushDeferredSceneTarget: flushSpy,
      createFusedBlendMaterial: () => { throw new Error('compile fail'); },
    });

    f.pass.render(renderer, writeBuffer, readBuffer, 0.016, false);
    expect(flushSpy).toHaveBeenCalledWith(renderer, deferredRt, readBuffer);
    expect(f.renderPassSpy).toHaveBeenCalledWith(renderer, f.blendMaterial, readBuffer);

    adapter.dispose();
    warnSpy.mockRestore();

    // Missing flush callback -> atomic pair rejected, consume never called
    const f2 = createFakeAdapterPass(128, 72);
    const consumeOnly = vi.fn(() => deferredRt);
    const adapter2 = attachArcGtaoAdapter(f2.pass, { consumeDeferredSceneTarget: consumeOnly });
    f2.pass.render(renderer, writeBuffer, readBuffer, 0.016, false);
    expect(consumeOnly).not.toHaveBeenCalled();

    adapter2.dispose();
    f.pass.dispose();
    f2.pass.dispose();
    readBuffer.dispose();
    writeBuffer.dispose();
    deferredRt.dispose();
  });
});
