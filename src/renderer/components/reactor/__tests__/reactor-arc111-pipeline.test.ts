import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { attachArcGtaoAdapter } from '../modules/reactor-postfx-gtao';
import { attachGtaoScissorController } from '../modules/reactor-postfx-scissor';
import { ArcLinearBloomPass } from '../modules/reactor-postfx-bloom';

function createMockRenderer(initialTarget: THREE.WebGLRenderTarget | null = null) {
  let currentTarget = initialTarget;
  const clearColor = new THREE.Color(0.2, 0.3, 0.4);
  let clearAlpha = 0.75;
  return {
    autoClear: true,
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
    render: vi.fn(),
  } as unknown as THREE.WebGLRenderer;
}

function createFakeGtaoPass(width = 320, height = 180) {
  const scene = new THREE.Scene();
  const excluded = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  excluded.userData.excludeFromGtao = true;
  excluded.visible = true;
  scene.add(excluded);

  const normalRt = new THREE.WebGLRenderTarget(width, height, {
    type: THREE.HalfFloatType,
    minFilter: THREE.NearestFilter,
    magFilter: THREE.NearestFilter,
  });
  const gtaoRt = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType });
  const pdRt = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType });

  const gtaoMaterial = new THREE.ShaderMaterial({ blending: THREE.NoBlending });
  const pdMaterial = new THREE.ShaderMaterial({
    uniforms: { tDiffuse: { value: gtaoRt.texture } },
    blending: THREE.NormalBlending,
  });
  const blendMaterial = new THREE.ShaderMaterial({
    uniforms: {
      intensity: { value: 1.0 },
      tDiffuse: { value: null },
    },
    blending: THREE.CustomBlending,
  });
  const copyMaterial = new THREE.ShaderMaterial();

  const origGtaoDispose = vi.spyOn(gtaoRt, 'dispose');
  const origPdDispose = vi.spyOn(pdRt, 'dispose');
  const gtaoMatDispose = vi.spyOn(gtaoMaterial, 'dispose');
  const blendMatDispose = vi.spyOn(blendMaterial, 'dispose');
  const normalDispose = vi.spyOn(normalRt, 'dispose');

  const renderSpy = vi.fn();
  const renderPassSpy = vi.fn();
  const overrideSpy = vi.fn();
  const restoreSpy = vi.fn();

  const pass = {
    scene,
    output: GTAOPass.OUTPUT.Default as number,
    needsSwap: true,
    renderToScreen: false,
    blendIntensity: 0.42,
    normalRenderTarget: normalRt,
    gtaoRenderTarget: gtaoRt,
    pdRenderTarget: pdRt,
    gtaoMaterial,
    pdMaterial,
    blendMaterial,
    copyMaterial,
    get gtaoMap() {
      return this.pdRenderTarget.texture;
    },
    setSize(w: number, h: number) {
      this.gtaoRenderTarget.setSize(w, h);
      this.normalRenderTarget.setSize(w, h);
      this.pdRenderTarget.setSize(w, h);
    },
    overrideVisibility: overrideSpy,
    restoreVisibility: restoreSpy,
    renderPass: renderPassSpy,
    render: renderSpy,
    dispose() {
      // Mirrors stock Three.js r174 GTAOPass.dispose(): omits gtaoMaterial & blendMaterial.
      this.normalRenderTarget.dispose();
      this.gtaoRenderTarget.dispose();
      this.pdRenderTarget.dispose();
      this.pdMaterial.dispose();
      this.copyMaterial.dispose();
    },
  };

  return {
    pass: pass as unknown as GTAOPass,
    raw: pass,
    scene,
    excluded,
    normalRt,
    gtaoRt,
    pdRt,
    gtaoMaterial,
    pdMaterial,
    blendMaterial,
    origGtaoDispose,
    origPdDispose,
    gtaoMatDispose,
    blendMatDispose,
    normalDispose,
    renderSpy,
    renderPassSpy,
  };
}

describe('ARC-111: GTAO Adapter', () => {
  it('1. renders in-place to readBuffer with updated blend uniforms and needsSwap=false', () => {
    const f = createFakeGtaoPass(400, 200);
    const renderer = createMockRenderer(new THREE.WebGLRenderTarget(800, 400));
    const readBuffer = new THREE.WebGLRenderTarget(800, 400, { type: THREE.HalfFloatType });
    const writeBuffer = new THREE.WebGLRenderTarget(800, 400, { type: THREE.HalfFloatType });

    const adapter = attachArcGtaoAdapter(f.pass);
    expect(adapter.isSupported).toBe(true);
    expect(adapter.mode).toBe('in-place');
    expect(f.raw.gtaoRenderTarget).not.toBe(f.gtaoRt);
    expect(f.raw.pdRenderTarget).not.toBe(f.pdRt);
    expect(f.raw.gtaoRenderTarget.depthBuffer).toBe(false);
    expect(f.raw.gtaoRenderTarget.stencilBuffer).toBe(false);
    expect(f.raw.pdRenderTarget.depthBuffer).toBe(false);
    expect(f.raw.pdRenderTarget.stencilBuffer).toBe(false);
    expect(f.pdMaterial.uniforms.tDiffuse.value).toBe(f.raw.gtaoRenderTarget.texture);
    expect(f.pdMaterial.blending).toBe(THREE.NoBlending);
    expect(f.origGtaoDispose).toHaveBeenCalledTimes(1);
    expect(f.origPdDispose).toHaveBeenCalledTimes(1);

    let capturedOutputDuringOrigRender: number | undefined;
    f.renderSpy.mockImplementation(() => {
      capturedOutputDuringOrigRender = f.raw.output;
      renderer.autoClear = false;
      renderer.setRenderTarget(f.raw.pdRenderTarget);
      renderer.setClearColor(0xff0000, 0.1);
    });

    f.raw.blendIntensity = 0.63;
    f.pass.render(renderer, writeBuffer, readBuffer, 0.016, false);

    expect(capturedOutputDuringOrigRender).toBe(GTAOPass.OUTPUT.Off);
    expect(f.blendMaterial.uniforms.intensity.value).toBe(0.63);
    expect(f.blendMaterial.uniforms.tDiffuse.value).toBe(f.raw.pdRenderTarget.texture);
    expect(f.renderPassSpy).toHaveBeenCalledTimes(1);
    expect(f.renderPassSpy).toHaveBeenCalledWith(renderer, f.blendMaterial, readBuffer);
    expect(f.raw.needsSwap).toBe(false);
    expect(f.raw.output).toBe(GTAOPass.OUTPUT.Default);
    expect(renderer.autoClear).toBe(true);
    expect(renderer.getClearAlpha()).toBeCloseTo(0.75);

    adapter.dispose();
    f.pass.dispose();
    readBuffer.dispose();
    writeBuffer.dispose();
  });

  it('2 & 3. delegates renderToScreen=true and debug outputs with needsSwap=true, then resumes in-place', () => {
    const f = createFakeGtaoPass();
    const renderer = createMockRenderer();
    const readBuffer = new THREE.WebGLRenderTarget(640, 360);
    const writeBuffer = new THREE.WebGLRenderTarget(640, 360);
    const adapter = attachArcGtaoAdapter(f.pass);

    // Screen output
    f.raw.renderToScreen = true;
    f.raw.output = GTAOPass.OUTPUT.Default;
    f.pass.render(renderer, writeBuffer, readBuffer, 0.016, false);
    expect(f.renderSpy).toHaveBeenCalledTimes(1);
    expect(f.renderPassSpy).not.toHaveBeenCalled();
    expect(f.raw.output).toBe(GTAOPass.OUTPUT.Default);
    expect(f.raw.needsSwap).toBe(true);

    // All debug modes
    f.raw.renderToScreen = false;
    for (const mode of [
      GTAOPass.OUTPUT.AO,
      GTAOPass.OUTPUT.Normal,
      GTAOPass.OUTPUT.Depth,
      GTAOPass.OUTPUT.Diffuse,
      GTAOPass.OUTPUT.Denoise,
    ]) {
      f.renderSpy.mockClear();
      f.renderPassSpy.mockClear();
      f.raw.output = mode;
      f.pass.render(renderer, writeBuffer, readBuffer, 0.016, false);
      expect(f.renderSpy).toHaveBeenCalledTimes(1);
      expect(f.renderPassSpy).not.toHaveBeenCalled();
      expect(f.raw.output).toBe(mode);
      expect(f.raw.needsSwap).toBe(true);
    }

    // Resume offscreen Default -> in-place
    f.renderSpy.mockClear();
    f.raw.output = GTAOPass.OUTPUT.Default;
    f.raw.renderToScreen = false;
    f.pass.render(renderer, writeBuffer, readBuffer, 0.016, false);
    expect(f.renderPassSpy).toHaveBeenCalledTimes(1);
    expect(f.renderPassSpy).toHaveBeenCalledWith(renderer, f.blendMaterial, readBuffer);
    expect(f.raw.needsSwap).toBe(false);

    adapter.dispose();
    f.pass.dispose();
    readBuffer.dispose();
    writeBuffer.dispose();
  });

  it('4. rolls back cleanly when first or second replacement target allocation fails', () => {
    for (const failOn of [1, 2] as const) {
      const f = createFakeGtaoPass();
      let calls = 0;
      const created: THREE.WebGLRenderTarget[] = [];
      const createdDisposes: ReturnType<typeof vi.spyOn>[] = [];
      const origTex = f.pdMaterial.uniforms.tDiffuse.value;
      const origBlending = f.pdMaterial.blending;

      const adapter = attachArcGtaoAdapter(f.pass, {
        createRenderTarget: (w, h, opts) => {
          calls += 1;
          if (calls === failOn) throw new Error(`alloc fail ${failOn}`);
          const rt = new THREE.WebGLRenderTarget(w, h, opts);
          created.push(rt);
          createdDisposes.push(vi.spyOn(rt, 'dispose'));
          return rt;
        },
      });

      expect(adapter.isSupported).toBe(false);
      expect(adapter.mode).toBe('fallback-default');
      expect(f.raw.gtaoRenderTarget).toBe(f.gtaoRt);
      expect(f.raw.pdRenderTarget).toBe(f.pdRt);
      expect(f.pdMaterial.uniforms.tDiffuse.value).toBe(origTex);
      expect(f.pdMaterial.blending).toBe(origBlending);
      expect(f.raw.output).toBe(GTAOPass.OUTPUT.Default);
      expect(f.raw.needsSwap).toBe(true);
      expect(f.origGtaoDispose).not.toHaveBeenCalled();
      expect(f.origPdDispose).not.toHaveBeenCalled();
      for (const spy of createdDisposes) expect(spy).toHaveBeenCalledTimes(1);

      // Duty A stays active in fallback mode
      adapter.dispose();
      adapter.dispose();
      expect(f.gtaoMatDispose).toHaveBeenCalledTimes(1);
      expect(f.blendMatDispose).toHaveBeenCalledTimes(1);
      f.pass.dispose();
    }
  });

  it('5. rolls back all four fields when committing references throws', () => {
    const f = createFakeGtaoPass();
    const origTex = f.pdMaterial.uniforms.tDiffuse.value;
    const origBlending = f.pdMaterial.blending;
    const created: THREE.WebGLRenderTarget[] = [];
    const createdDisposes: ReturnType<typeof vi.spyOn>[] = [];

    let backedPdRt: THREE.WebGLRenderTarget = f.pdRt;
    let throwOnPdSet = true;
    Object.defineProperty(f.raw, 'pdRenderTarget', {
      configurable: true,
      enumerable: true,
      get: () => backedPdRt,
      set: (val: THREE.WebGLRenderTarget) => {
        if (throwOnPdSet && val !== f.pdRt) {
          throwOnPdSet = false;
          throw new Error('commit setter boom');
        }
        backedPdRt = val;
      },
    });

    const adapter = attachArcGtaoAdapter(f.pass, {
      createRenderTarget: (w, h, opts) => {
        const rt = new THREE.WebGLRenderTarget(w, h, opts);
        created.push(rt);
        createdDisposes.push(vi.spyOn(rt, 'dispose'));
        return rt;
      },
    });

    expect(adapter.isSupported).toBe(false);
    expect(f.raw.gtaoRenderTarget).toBe(f.gtaoRt);
    expect(f.raw.pdRenderTarget).toBe(f.pdRt);
    expect(f.pdMaterial.uniforms.tDiffuse.value).toBe(origTex);
    expect(f.pdMaterial.blending).toBe(origBlending);
    expect(f.origGtaoDispose).not.toHaveBeenCalled();
    expect(f.origPdDispose).not.toHaveBeenCalled();
    expect(created).toHaveLength(2);
    for (const spy of createdDisposes) expect(spy).toHaveBeenCalledTimes(1);

    adapter.dispose();
    f.pass.dispose();
  });

  it('6. keeps adapter active when post-commit disposal of original targets throws', () => {
    const f = createFakeGtaoPass();
    f.origGtaoDispose.mockImplementation(() => {
      throw new Error('old gtao dispose boom');
    });
    f.origPdDispose.mockImplementation(() => {
      throw new Error('old pd dispose boom');
    });
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

    const adapter = attachArcGtaoAdapter(f.pass);
    expect(adapter.isSupported).toBe(true);
    expect(adapter.mode).toBe('in-place');
    expect(f.raw.gtaoRenderTarget).not.toBe(f.gtaoRt);
    expect(f.raw.pdRenderTarget).not.toBe(f.pdRt);
    expect(f.pdMaterial.uniforms.tDiffuse.value).toBe(f.raw.gtaoRenderTarget.texture);
    expect(warnSpy).toHaveBeenCalled();

    warnSpy.mockRestore();
    adapter.dispose();
    f.pass.dispose();
  });

  it('7. deduplicates and disposes extra materials exactly once in active and fallback modes', () => {
    const f = createFakeGtaoPass();
    // Same object referenced by both slots -> deduplicated to 1 dispose call
    (f.raw as unknown as { blendMaterial: THREE.ShaderMaterial }).blendMaterial = f.gtaoMaterial;
    const missingInternal = {
      gtaoMaterial: f.gtaoMaterial,
      blendMaterial: f.gtaoMaterial,
    } as unknown as GTAOPass;

    const fallbackAdapter = attachArcGtaoAdapter(missingInternal);
    expect(fallbackAdapter.isSupported).toBe(false);
    fallbackAdapter.dispose();
    fallbackAdapter.dispose();
    expect(f.gtaoMatDispose).toHaveBeenCalledTimes(1);

    f.gtaoMatDispose.mockClear();
    const f2 = createFakeGtaoPass();
    const activeAdapter = attachArcGtaoAdapter(f2.pass);
    expect(activeAdapter.isSupported).toBe(true);
    activeAdapter.dispose();
    activeAdapter.dispose();
    expect(f2.gtaoMatDispose).toHaveBeenCalledTimes(1);
    expect(f2.blendMatDispose).toHaveBeenCalledTimes(1);
    f2.pass.dispose();
  });

  it('8. restores output, renderTarget, autoClear, clearColor, and clearAlpha when render throws', () => {
    const f = createFakeGtaoPass();
    const initialRt = new THREE.WebGLRenderTarget(16, 16);
    const renderer = createMockRenderer(initialRt);
    const readBuffer = new THREE.WebGLRenderTarget(640, 360);
    const writeBuffer = new THREE.WebGLRenderTarget(640, 360);
    const adapter = attachArcGtaoAdapter(f.pass);

    const savedColor = new THREE.Color();
    renderer.getClearColor(savedColor);

    f.renderSpy.mockImplementationOnce(() => {
      renderer.autoClear = false;
      renderer.setRenderTarget(f.raw.normalRenderTarget);
      renderer.setClearColor(0x00ff00, 0.2);
      throw new Error('inner render throw');
    });

    expect(() => f.pass.render(renderer, writeBuffer, readBuffer, 0.016, false)).toThrow('inner render throw');
    expect(f.raw.output).toBe(GTAOPass.OUTPUT.Default);
    expect(renderer.getRenderTarget()).toBe(initialRt);
    expect(renderer.autoClear).toBe(true);
    expect(renderer.getClearAlpha()).toBeCloseTo(0.75);
    const restoredColor = new THREE.Color();
    renderer.getClearColor(restoredColor);
    expect(restoredColor.r).toBeCloseTo(savedColor.r);
    expect(restoredColor.g).toBeCloseTo(savedColor.g);
    expect(restoredColor.b).toBeCloseTo(savedColor.b);

    f.renderSpy.mockImplementationOnce(() => {});
    f.renderPassSpy.mockImplementationOnce(() => {
      renderer.autoClear = false;
      renderer.setRenderTarget(writeBuffer);
      renderer.setClearColor(0x112233, 0.05);
      throw new Error('blend renderPass throw');
    });

    expect(() => f.pass.render(renderer, writeBuffer, readBuffer, 0.016, false)).toThrow('blend renderPass throw');
    expect(f.raw.output).toBe(GTAOPass.OUTPUT.Default);
    expect(renderer.getRenderTarget()).toBe(initialRt);
    expect(renderer.autoClear).toBe(true);
    expect(renderer.getClearAlpha()).toBeCloseTo(0.75);

    adapter.dispose();
    f.pass.dispose();
    initialRt.dispose();
    readBuffer.dispose();
    writeBuffer.dispose();
  });

  it('9 & 10. supports setSize()/gtaoMap on replacement targets and LIFO scissor->adapter->pass lifecycle', () => {
    const f = createFakeGtaoPass(320, 180);
    const renderer = createMockRenderer();
    const readBuffer = new THREE.WebGLRenderTarget(640, 360);
    const writeBuffer = new THREE.WebGLRenderTarget(640, 360);

    const adapter = attachArcGtaoAdapter(f.pass);
    const scissor = attachGtaoScissorController(f.pass);

    f.pass.setSize(640, 360);
    expect(f.raw.gtaoRenderTarget.width).toBe(640);
    expect(f.raw.gtaoRenderTarget.height).toBe(360);
    expect(f.raw.pdRenderTarget.width).toBe(640);
    expect(f.raw.pdRenderTarget.height).toBe(360);
    expect(f.pass.gtaoMap).toBe(f.raw.pdRenderTarget.texture);
    // WebGLRenderTarget.setSize() calls dispose() internally on resize; reset before checking LIFO disposal.
    f.normalDispose.mockClear();

    f.renderSpy.mockImplementation(() => {
      f.pass.overrideVisibility();
      expect(f.excluded.visible).toBe(false);
      throw new Error('wrapped throw');
    });
    expect(() => f.pass.render(renderer, writeBuffer, readBuffer, 0.016, false)).toThrow('wrapped throw');
    expect(f.excluded.visible).toBe(true);

    // LIFO disposal order: scissor -> adapter -> pass
    const gtaoRepDispose = vi.spyOn(f.raw.gtaoRenderTarget, 'dispose');
    const pdRepDispose = vi.spyOn(f.raw.pdRenderTarget, 'dispose');
    scissor.dispose();
    expect(f.raw.gtaoRenderTarget.scissorTest).toBe(false);
    expect(f.raw.pdRenderTarget.scissorTest).toBe(false);
    adapter.dispose();
    expect(f.gtaoMatDispose).toHaveBeenCalledTimes(1);
    expect(f.blendMatDispose).toHaveBeenCalledTimes(1);
    expect(gtaoRepDispose).not.toHaveBeenCalled();
    expect(pdRepDispose).not.toHaveBeenCalled();
    expect(f.normalDispose).not.toHaveBeenCalled();
    expect(f.pass.render).toBe(f.renderSpy);
    f.pass.dispose();
    expect(f.normalDispose).toHaveBeenCalledTimes(1);
    expect(gtaoRepDispose).toHaveBeenCalledTimes(1);
    expect(pdRepDispose).toHaveBeenCalledTimes(1);

    readBuffer.dispose();
    writeBuffer.dispose();
  });
});

describe('ARC-111: Bloom & Texture Cache Contracts', () => {
  it('11. configures explicit NoBlending/depth off, removes 12 clears, and skips zero-strength Bloom', () => {
    const bloom = new ArcLinearBloomPass(new THREE.Vector2(320, 180), 0, 0.4, 0.5, true);
    const renderer = createMockRenderer();
    const initialRt = new THREE.WebGLRenderTarget(16, 16);
    const readBuffer = new THREE.WebGLRenderTarget(320, 180, { type: THREE.HalfFloatType });
    const writeBuffer = new THREE.WebGLRenderTarget(320, 180, { type: THREE.HalfFloatType });
    renderer.setRenderTarget(initialRt);

    bloom.render(renderer, writeBuffer, readBuffer);
    expect(renderer.render).not.toHaveBeenCalled();
    expect(renderer.clear).not.toHaveBeenCalled();
    expect(renderer.getRenderTarget()).toBe(initialRt);
    expect(renderer.autoClear).toBe(true);

    const highPass = Reflect.get(bloom, 'materialHighPassFilter') as THREE.ShaderMaterial;
    const composite = Reflect.get(bloom, 'compositeMaterial') as THREE.ShaderMaterial;
    const blurMats = Reflect.get(bloom, 'separableBlurMaterials') as THREE.ShaderMaterial[];
    const copyMat = Reflect.get(bloom, 'materialCopy') as THREE.ShaderMaterial;

    for (const mat of [highPass, composite, ...blurMats]) {
      expect(mat.blending).toBe(THREE.NoBlending);
      expect(mat.depthTest).toBe(false);
      expect(mat.depthWrite).toBe(false);
    }
    expect(copyMat.blending).toBe(THREE.AdditiveBlending);

    bloom.strength = 0.25;
    bloom.render(renderer, writeBuffer, readBuffer);
    expect(renderer.clear).not.toHaveBeenCalled();
    expect(renderer.getRenderTarget()).toBe(initialRt);

    bloom.dispose();
    initialRt.dispose();
    readBuffer.dispose();
    writeBuffer.dispose();
  });

  it('12. removes the 9 cache-hit needsUpdate flags while preserving the 3 creation-time flags', () => {
    const themeSrc = readFileSync(
      resolve(process.cwd(), 'src/renderer/components/reactor/modules/reactor-theme.ts'),
      'utf8'
    );
    const texturesSrc = readFileSync(
      resolve(process.cwd(), 'src/renderer/components/reactor/reactorTextures.ts'),
      'utf8'
    );

    expect(themeSrc).not.toContain('cached.plasmaMap.needsUpdate = true');
    expect(themeSrc).not.toContain('cached.glowMap.needsUpdate = true');
    expect((themeSrc.match(/needsUpdate = true/g) ?? []).length).toBe(3);

    expect(texturesSrc).not.toContain('cachedBrushedMetal.needsUpdate = true');
    expect(texturesSrc).not.toContain('cachedCarbonFiber.needsUpdate = true');
    expect(texturesSrc).not.toContain('cachedCoreThermal.needsUpdate = true');
    expect(texturesSrc).not.toContain('cachedHotCore.needsUpdate = true');
    expect(texturesSrc).not.toContain('cachedOuterEnvelope.needsUpdate = true');
    expect(texturesSrc).not.toContain('cachedHoloReticle.needsUpdate = true');
    expect(texturesSrc).not.toContain('cachedTriangularReticle.needsUpdate = true');
    expect((texturesSrc.match(/needsUpdate = true/g) ?? []).length).toBe(3);
  });
});
