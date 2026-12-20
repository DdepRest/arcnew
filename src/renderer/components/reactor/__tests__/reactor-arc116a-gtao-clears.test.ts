import { describe, expect, it, vi } from 'vitest';
import * as THREE from 'three';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { attachArcGtaoAdapter } from '../modules/reactor-postfx-gtao';
import { attachGtaoScissorController } from '../modules/reactor-postfx-scissor';

interface ClearCallRecord {
  target: THREE.WebGLRenderTarget | null;
  color: boolean;
  depth: boolean;
  stencil: boolean;
  scissorTest: boolean;
  scissor: [number, number, number, number];
}

function createTrackingRenderer(initialTarget: THREE.WebGLRenderTarget | null = null) {
  let currentTarget = initialTarget;
  const clearColor = new THREE.Color(0.15, 0.25, 0.35);
  let clearAlpha = 0.6;
  const records: ClearCallRecord[] = [];
  let throwOnClear = false;

  const renderer = {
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
    clear: vi.fn((color = true, depth = true, stencil = true) => {
      const s = currentTarget?.scissor;
      records.push({
        target: currentTarget,
        color,
        depth,
        stencil,
        scissorTest: currentTarget ? currentTarget.scissorTest : false,
        scissor: s ? [s.x, s.y, s.z, s.w] : [0, 0, 0, 0],
      });
      if (throwOnClear) throw new Error('clear boom');
    }),
    render: vi.fn(),
  } as unknown as THREE.WebGLRenderer;

  return {
    renderer,
    records,
    setThrowOnClear: (v: boolean) => { throwOnClear = v; },
    getClearColorHex: () => clearColor.getHex(),
    getClearAlphaValue: () => clearAlpha,
  };
}

function createPerspectiveCamera() {
  const cam = new THREE.PerspectiveCamera(40, 16 / 9, 0.1, 100);
  cam.position.set(0, 0, 30);
  cam.lookAt(0, 0, 0);
  cam.updateProjectionMatrix();
  cam.updateMatrixWorld();
  return cam;
}

function createScissorPass(width = 800, height = 450) {
  const scene = new THREE.Scene();
  const excluded = new THREE.Mesh(new THREE.BoxGeometry(), new THREE.MeshBasicMaterial());
  excluded.userData.excludeFromGtao = true;
  excluded.visible = true;
  scene.add(excluded);

  const normalRt = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType });
  const gtaoRt = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType });
  const pdRt = new THREE.WebGLRenderTarget(width, height, { type: THREE.HalfFloatType });

  normalRt.scissorTest = true; normalRt.scissor.set(1, 2, 30, 40);
  gtaoRt.scissorTest = false; gtaoRt.scissor.set(3, 4, 50, 60);
  pdRt.scissorTest = true; pdRt.scissor.set(5, 6, 70, 80);

  const pass = {
    scene,
    normalRenderTarget: normalRt,
    gtaoRenderTarget: gtaoRt,
    pdRenderTarget: pdRt,
    overrideVisibility: vi.fn(),
    restoreVisibility: vi.fn(),
    render: vi.fn(),
  };

  return {
    pass: pass as unknown as GTAOPass,
    raw: pass,
    scene,
    excluded,
    normalRt,
    gtaoRt,
    pdRt,
    disposeTargets: () => { normalRt.dispose(); gtaoRt.dispose(); pdRt.dispose(); },
  };
}

function createAdapterPass(width = 320, height = 180) {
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
  const renderOverrideSpy = vi.fn();
  const renderSpy = vi.fn();

  const pass = {
    scene,
    output: GTAOPass.OUTPUT.Default as number,
    needsSwap: true,
    renderToScreen: false,
    blendIntensity: 0.5,
    normalRenderTarget: normalRt,
    gtaoRenderTarget: gtaoRt,
    pdRenderTarget: pdRt,
    gtaoMaterial,
    pdMaterial,
    blendMaterial,
    copyMaterial,
    overrideVisibility: vi.fn(),
    restoreVisibility: vi.fn(),
    renderOverride: renderOverrideSpy,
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

  return {
    pass: pass as unknown as GTAOPass,
    raw: pass,
    normalRt,
    gtaoRt,
    pdRt,
    gtaoMaterial,
    pdMaterial,
    blendMaterial,
    copyMaterial,
    renderPassSpy,
    renderOverrideSpy,
    renderSpy,
  };
}

describe('ARC-116A: GTAO Scissor Controller Clear Hygiene', () => {
  it('handles initial full clear, monotonic expansion skip, shrink->expand, and shift->expand', () => {
    const f = createScissorPass(800, 450);
    const cam = createPerspectiveCamera();
    const tr = createTrackingRenderer();
    const ctrl = attachGtaoScissorController(f.pass);

    // 1. Initial activation -> full un-scissored clear on all 3 targets (normal color+depth, gtao/pd color-only)
    const r1Ref = ctrl.updateProjection(cam, new THREE.Vector3(0, 0, 0), 3.0, tr.renderer, true, 16);
    const r1 = ctrl.getLastRect();
    expect(r1.active).toBe(true);
    expect(tr.records).toHaveLength(3);
    expect(tr.records[0]).toMatchObject({ target: f.normalRt, color: true, depth: true, stencil: false, scissorTest: false });
    expect(tr.records[1]).toMatchObject({ target: f.gtaoRt, color: true, depth: false, stencil: false, scissorTest: false });
    expect(tr.records[2]).toMatchObject({ target: f.pdRt, color: true, depth: false, stencil: false, scissorTest: false });

    // 2. Monotonic expansion (rBig ⊇ r1) -> skip clear & reuse outputRect reference
    tr.records.length = 0;
    const rBigRef = ctrl.updateProjection(cam, new THREE.Vector3(0, 0, 0), 5.0, tr.renderer, true, 16);
    expect(rBigRef).toBe(r1Ref);
    expect(tr.records).toHaveLength(0);
    const rBig = ctrl.getLastRect();
    expect(rBig.width).toBeGreaterThan(r1.width);

    // 3. Shrink -> partial clear strictly of previous rBig
    tr.records.length = 0;
    ctrl.updateProjection(cam, new THREE.Vector3(0, 0, 0), 2.0, tr.renderer, true, 16);
    const rSmall = ctrl.getLastRect();
    expect(tr.records).toHaveLength(3);
    for (const rec of tr.records) {
      expect(rec.scissorTest).toBe(true);
      expect(rec.scissor).toEqual([rBig.x, rBig.y, rBig.width, rBig.height]);
    }

    // 4. Expand after shrink (rExpanded ⊇ rSmall) -> skip clear
    tr.records.length = 0;
    ctrl.updateProjection(cam, new THREE.Vector3(0, 0, 0), 3.5, tr.renderer, true, 16);
    expect(tr.records).toHaveLength(0);
    const rBeforeShift = ctrl.getLastRect();

    // 5. Shift -> partial clear strictly of rBeforeShift
    tr.records.length = 0;
    ctrl.updateProjection(cam, new THREE.Vector3(5, 0, 0), 2.5, tr.renderer, true, 16);
    const rShifted = ctrl.getLastRect();
    expect(tr.records).toHaveLength(3);
    for (const rec of tr.records) {
      expect(rec.scissorTest).toBe(true);
      expect(rec.scissor).toEqual([rBeforeShift.x, rBeforeShift.y, rBeforeShift.width, rBeforeShift.height]);
    }

    // 6. Expand after shift -> skip clear
    tr.records.length = 0;
    ctrl.updateProjection(cam, new THREE.Vector3(5, 0, 0), 3.5, tr.renderer, true, 16);
    expect(tr.records).toHaveLength(0);
    expect(rShifted.active).toBe(true);

    // getLastRect() returns an isolated copy (mutating it cannot alter controller state)
    const snapshot = ctrl.getLastRect();
    snapshot.x = -999;
    expect(ctrl.getLastRect().x).not.toBe(-999);

    ctrl.dispose();
    f.disposeTargets();
  });

  it('forces full clear on resize, invalidateBounds(), and inactive->active transition', () => {
    const f = createScissorPass(800, 450);
    const cam = createPerspectiveCamera();
    const tr = createTrackingRenderer();
    const ctrl = attachGtaoScissorController(f.pass);

    ctrl.updateProjection(cam, new THREE.Vector3(0, 0, 0), 3.0, tr.renderer, true, 16);
    expect(tr.records).toHaveLength(3);

    // Resize -> full clear
    tr.records.length = 0;
    f.normalRt.setSize(640, 360);
    f.gtaoRt.setSize(640, 360);
    f.pdRt.setSize(640, 360);
    ctrl.updateProjection(cam, new THREE.Vector3(0, 0, 0), 3.0, tr.renderer, true, 16);
    expect(tr.records).toHaveLength(3);
    for (const rec of tr.records) expect(rec.scissorTest).toBe(false);

    // invalidateBounds() without renderer -> full clear on next active update
    tr.records.length = 0;
    ctrl.invalidateBounds();
    ctrl.updateProjection(cam, new THREE.Vector3(0, 0, 0), 3.0, tr.renderer, true, 16);
    expect(tr.records).toHaveLength(3);
    for (const rec of tr.records) expect(rec.scissorTest).toBe(false);

    // invalidateBounds(renderer) -> immediate full clear, no duplicate clear on next contained update
    tr.records.length = 0;
    ctrl.invalidateBounds(tr.renderer);
    expect(tr.records).toHaveLength(3);
    for (const rec of tr.records) expect(rec.scissorTest).toBe(false);
    tr.records.length = 0;
    ctrl.updateProjection(cam, new THREE.Vector3(0, 0, 0), 3.0, tr.renderer, true, 16);
    expect(tr.records).toHaveLength(0);

    // Active -> inactive -> active forces full clear
    tr.records.length = 0;
    ctrl.updateProjection(cam, new THREE.Vector3(0, 0, 0), 3.0, tr.renderer, false, 16);
    expect(tr.records).toHaveLength(0);
    ctrl.updateProjection(cam, new THREE.Vector3(0, 0, 0), 3.0, tr.renderer, true, 16);
    expect(tr.records).toHaveLength(3);
    for (const rec of tr.records) expect(rec.scissorTest).toBe(false);

    ctrl.dispose();
    f.disposeTargets();
  });

  it('restores all 3 targets scissor/scissorTest and renderer state when clear() throws', () => {
    const f = createScissorPass(800, 450);
    const cam = createPerspectiveCamera();
    const initialRt = new THREE.WebGLRenderTarget(16, 16);
    const tr = createTrackingRenderer(initialRt);
    const initialHex = tr.getClearColorHex();
    const ctrl = attachGtaoScissorController(f.pass);

    tr.setThrowOnClear(true);
    expect(() => ctrl.updateProjection(cam, new THREE.Vector3(0, 0, 0), 3.0, tr.renderer, true, 16)).toThrow('clear boom');

    expect(f.normalRt.scissorTest).toBe(true);
    expect([f.normalRt.scissor.x, f.normalRt.scissor.y, f.normalRt.scissor.z, f.normalRt.scissor.w]).toEqual([1, 2, 30, 40]);
    expect(f.gtaoRt.scissorTest).toBe(false);
    expect([f.gtaoRt.scissor.x, f.gtaoRt.scissor.y, f.gtaoRt.scissor.z, f.gtaoRt.scissor.w]).toEqual([3, 4, 50, 60]);
    expect(f.pdRt.scissorTest).toBe(true);
    expect([f.pdRt.scissor.x, f.pdRt.scissor.y, f.pdRt.scissor.z, f.pdRt.scissor.w]).toEqual([5, 6, 70, 80]);
    expect(tr.renderer.getRenderTarget()).toBe(initialRt);
    expect(tr.renderer.autoClear).toBe(true);
    expect(tr.getClearColorHex()).toBe(initialHex);
    expect(tr.getClearAlphaValue()).toBeCloseTo(0.6);

    // forceFullClear remained true after the failure
    tr.setThrowOnClear(false);
    tr.records.length = 0;
    ctrl.updateProjection(cam, new THREE.Vector3(0, 0, 0), 3.0, tr.renderer, true, 16);
    expect(tr.records).toHaveLength(3);
    for (const rec of tr.records) expect(rec.scissorTest).toBe(false);

    // isDescendantOfScene check remains active in overrideVisibility
    f.scene.remove(f.excluded);
    f.pass.overrideVisibility();
    expect(f.excluded.visible).toBe(true);

    ctrl.dispose();
    initialRt.dispose();
    f.disposeTargets();
  });
});

describe('ARC-116A: GTAO Adapter Intermediate Clear Suppression', () => {
  it('suppresses only exact gtao/pd NoBlending pairs in-place and preserves normal/unmatched/stock paths', () => {
    const f = createAdapterPass();
    const tr = createTrackingRenderer();
    const readBuffer = new THREE.WebGLRenderTarget(640, 360);
    const writeBuffer = new THREE.WebGLRenderTarget(640, 360);
    const origRenderPass = f.renderPassSpy;
    const adapter = attachArcGtaoAdapter(f.pass);
    expect(adapter.mode).toBe('in-place');

    f.renderSpy.mockImplementation(() => {
      f.raw.renderOverride(tr.renderer, f.gtaoMaterial, f.raw.normalRenderTarget, 0x7777ff, 1.0);
      f.pass.renderPass(tr.renderer, f.gtaoMaterial, f.raw.gtaoRenderTarget, 0xffffff, 1.0);
      f.pass.renderPass(tr.renderer, f.pdMaterial, f.raw.pdRenderTarget, 0xffffff, 1.0);
      // Unmatched pairs must preserve clear args
      f.pass.renderPass(tr.renderer, f.gtaoMaterial, f.raw.pdRenderTarget, 0x111111, 0.4);
      f.pass.renderPass(tr.renderer, f.copyMaterial, writeBuffer, 0x222222, 0.8);
    });

    f.pass.render(tr.renderer, writeBuffer, readBuffer, 0.016, false);
    expect(f.renderOverrideSpy).toHaveBeenCalledWith(tr.renderer, f.gtaoMaterial, f.raw.normalRenderTarget, 0x7777ff, 1.0);
    expect(origRenderPass).toHaveBeenCalledWith(tr.renderer, f.gtaoMaterial, f.raw.gtaoRenderTarget, undefined, undefined);
    expect(origRenderPass).toHaveBeenCalledWith(tr.renderer, f.pdMaterial, f.raw.pdRenderTarget, undefined, undefined);
    expect(origRenderPass).toHaveBeenCalledWith(tr.renderer, f.gtaoMaterial, f.raw.pdRenderTarget, 0x111111, 0.4);
    expect(origRenderPass).toHaveBeenCalledWith(tr.renderer, f.copyMaterial, writeBuffer, 0x222222, 0.8);
    expect(origRenderPass).toHaveBeenCalledWith(tr.renderer, f.blendMaterial, readBuffer);

    // If either material is not NoBlending, suppression must not occur
    origRenderPass.mockClear();
    f.gtaoMaterial.blending = THREE.NormalBlending;
    f.pass.render(tr.renderer, writeBuffer, readBuffer, 0.016, false);
    expect(origRenderPass).toHaveBeenCalledWith(tr.renderer, f.gtaoMaterial, f.raw.gtaoRenderTarget, 0xffffff, 1.0);
    expect(origRenderPass).toHaveBeenCalledWith(tr.renderer, f.pdMaterial, f.raw.pdRenderTarget, 0xffffff, 1.0);
    f.gtaoMaterial.blending = THREE.NoBlending;

    // renderToScreen and diagnostic outputs preserve original clear args
    for (const cfg of [
      { renderToScreen: true, output: GTAOPass.OUTPUT.Default },
      { renderToScreen: false, output: GTAOPass.OUTPUT.AO },
      { renderToScreen: false, output: GTAOPass.OUTPUT.Normal },
      { renderToScreen: false, output: GTAOPass.OUTPUT.Depth },
      { renderToScreen: false, output: GTAOPass.OUTPUT.Denoise },
      { renderToScreen: false, output: GTAOPass.OUTPUT.Diffuse },
    ]) {
      origRenderPass.mockClear();
      f.raw.renderToScreen = cfg.renderToScreen;
      f.raw.output = cfg.output;
      f.pass.render(tr.renderer, writeBuffer, readBuffer, 0.016, false);
      expect(origRenderPass).toHaveBeenCalledWith(tr.renderer, f.gtaoMaterial, f.raw.gtaoRenderTarget, 0xffffff, 1.0);
      expect(origRenderPass).toHaveBeenCalledWith(tr.renderer, f.pdMaterial, f.raw.pdRenderTarget, 0xffffff, 1.0);
    }

    // Throwing during render resets suppression flag for subsequent direct renderPass calls
    f.raw.renderToScreen = false;
    f.raw.output = GTAOPass.OUTPUT.Default;
    f.renderSpy.mockImplementationOnce(() => { throw new Error('mid-render throw'); });
    expect(() => f.pass.render(tr.renderer, writeBuffer, readBuffer, 0.016, false)).toThrow('mid-render throw');
    origRenderPass.mockClear();
    f.pass.renderPass(tr.renderer, f.gtaoMaterial, f.raw.gtaoRenderTarget, 0xffffff, 1.0);
    expect(origRenderPass).toHaveBeenCalledWith(tr.renderer, f.gtaoMaterial, f.raw.gtaoRenderTarget, 0xffffff, 1.0);

    // dispose restores original renderPass
    adapter.dispose();
    expect(f.raw.renderPass).toBe(origRenderPass);
    f.pass.dispose();
    readBuffer.dispose();
    writeBuffer.dispose();
  });

  it('restores original renderPass on setup failure and keeps fallback-default untouched', () => {
    const f = createAdapterPass();
    const origRenderPass = f.renderPassSpy;
    let backedRenderPass = origRenderPass;
    let throwOnSet = true;
    Object.defineProperty(f.raw, 'renderPass', {
      configurable: true,
      enumerable: true,
      get: () => backedRenderPass,
      set: (fn: typeof origRenderPass) => {
        if (throwOnSet && fn !== origRenderPass) {
          throwOnSet = false;
          throw new Error('renderPass setter boom');
        }
        backedRenderPass = fn;
      },
    });

    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const adapter = attachArcGtaoAdapter(f.pass);
    expect(adapter.mode).toBe('fallback-default');
    expect(f.raw.renderPass).toBe(origRenderPass);
    expect(f.raw.gtaoRenderTarget).toBe(f.gtaoRt);
    expect(f.raw.pdRenderTarget).toBe(f.pdRt);
    expect(f.raw.output).toBe(GTAOPass.OUTPUT.Default);
    expect(f.raw.needsSwap).toBe(true);

    warnSpy.mockRestore();
    adapter.dispose();
    f.pass.dispose();
  });
});
