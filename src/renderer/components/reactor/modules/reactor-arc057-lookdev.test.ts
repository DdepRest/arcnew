import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import {
  clearStaticTextureCache,
  createArcCenterLogoTexture,
  createCoreThermalTexture,
  createHotCoreTexture,
  createOuterEnvelopeTexture,
  createPlasmaEnergyTexture,
} from '../reactorTextures';
import { ReactorTextureRegistry } from './reactor-texture-registry';
import { createReactorMaterials } from './reactor-materials';
import { createReactorLighting } from './reactor-lighting';
import { buildReactorGeometry } from './reactor-geometry';
import {
  APERTURE_MECHANICAL_BOUNDS,
  computeAlertApertureTarget,
  computeReactorViewportTransform,
  createReactorStateDriver,
  mapApertureToMechanicalScale,
} from './reactor-state-driver';
import { DEFAULT_REACTOR_CAMERA } from './reactor-stage1-diagnostics';
import { STATE_SIGNATURES } from './reactor-signatures';
import {
  applyThemeToMaterials,
  clearThemeTextureCache,
  getThemeTextures,
} from './reactor-theme';
import {
  CORE_PLASMA_SHADER_CONFIG,
  evaluateCoreThermalHeat,
  evaluateThermalRampRgb,
  evaluateTriangularCoreRadius,
} from './reactor-core-plasma-shaders';
import {
  ColorGradingVignetteShader,
  GTAO_DENOISE_CONFIG,
  evaluatePoissonDenoiseWeight,
  getPoissonDenoiseLuminance,
  resolveAutoDprCap,
  resolveEffectiveFxaa,
  resolveGtaoPassSettings,
} from './reactor-postfx-shaders';
import { createReactorPostFX } from './reactor-postfx';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import { GRAPHICS_PRESETS, type GraphicsConfig } from '../../../features/settings/logic/graphics-presets';

type RecordedPathCmd =
  | { type: 'moveTo'; x: number; y: number }
  | { type: 'lineTo'; x: number; y: number }
  | { type: 'arc'; x: number; y: number; r: number; startAngle: number; endAngle: number; counterclockwise?: boolean };

function ensureCanvas2dMock() {
  const makeCtx = (canvasObj: {
    width: number;
    height: number;
    __imageData?: Uint8ClampedArray;
    __gradientStops?: Array<{ offset: number; color: string }>;
    __radialGradients?: Array<{ cx: number; cy: number; r0: number; r1: number; stops: Array<{ offset: number; color: string }> }>;
    __linearGradients?: Array<{ x0: number; y0: number; x1: number; y1: number; stops: Array<{ offset: number; color: string }> }>;
    __strokes?: Array<{ lineWidth: number; lineCap: string; lineJoin: string; miterLimit: number; strokeStyle: any; commands: RecordedPathCmd[] }>;
    __fills?: Array<{ fillStyle: any; commands: RecordedPathCmd[] }>;
    __arcs?: Array<{ x: number; y: number; r: number; startAngle: number; endAngle: number }>;
  }) => {
    let activeFillStyle: any = null;
    let activeStrokeStyle: any = null;
    let activeLineWidth = 1;
    let activeLineCap = 'butt';
    let activeLineJoin = 'miter';
    let activeMiterLimit = 10;
    let currentPath: RecordedPathCmd[] = [];
    canvasObj.__radialGradients = [];
    canvasObj.__linearGradients = [];
    canvasObj.__strokes = [];
    canvasObj.__fills = [];
    canvasObj.__arcs = [];
    const parseCssRgba = (color: string): [number, number, number, number] => {
      const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
      if (m) {
        return [
          Math.round(Number(m[1])),
          Math.round(Number(m[2])),
          Math.round(Number(m[3])),
          m[4] !== undefined ? Math.round(Number(m[4]) * 255) : 255,
        ];
      }
      if (color.startsWith('#') && color.length === 7) {
        const hex = parseInt(color.slice(1), 16);
        return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255, 255];
      }
      return [0, 0, 0, 255];
    };
    const base: Record<string, any> = {
      createImageData: (cw: number, ch: number) => ({
        width: cw,
        height: ch,
        data: new Uint8ClampedArray(cw * ch * 4),
      }),
      putImageData: (img: { data: Uint8ClampedArray }) => {
        canvasObj.__imageData = img.data;
      },
      createRadialGradient: (_x0: number, _y0: number, r0: number, x1: number, y1: number, r1: number) => {
        const stops: Array<{ offset: number; color: string }> = [];
        const g = {
          __isRadialGrad: true,
          cx: x1,
          cy: y1,
          r0,
          radius: Math.max(1, r1),
          stops,
          addColorStop: (offset: number, color: string) => {
            stops.push({ offset, color });
            canvasObj.__gradientStops = stops;
          },
        };
        canvasObj.__radialGradients!.push({ cx: x1, cy: y1, r0, r1, stops });
        return g;
      },
      fillRect: (_x: number, _y: number, w: number, h: number) => {
        if (activeFillStyle && activeFillStyle.__isRadialGrad && activeFillStyle.stops.length > 0) {
          const data = new Uint8ClampedArray(w * h * 4);
          const parsed = activeFillStyle.stops
            .slice()
            .sort((a: any, b: any) => a.offset - b.offset)
            .map((s: any) => ({ offset: s.offset, rgba: parseCssRgba(s.color) }));
          for (let py = 0; py < h; py++) {
            for (let px = 0; px < w; px++) {
              const dist = Math.hypot(px + 0.5 - activeFillStyle.cx, py + 0.5 - activeFillStyle.cy);
              const t = Math.max(0, Math.min(1, dist / activeFillStyle.radius));
              let lo = parsed[0];
              let hi = parsed[parsed.length - 1];
              for (let i = 0; i < parsed.length - 1; i++) {
                if (t >= parsed[i].offset && t <= parsed[i + 1].offset) {
                  lo = parsed[i];
                  hi = parsed[i + 1];
                  break;
                }
              }
              const span = Math.max(1e-6, hi.offset - lo.offset);
              const u = Math.max(0, Math.min(1, (t - lo.offset) / span));
              const idx = (py * w + px) * 4;
              data[idx] = Math.round(lo.rgba[0] + (hi.rgba[0] - lo.rgba[0]) * u);
              data[idx + 1] = Math.round(lo.rgba[1] + (hi.rgba[1] - lo.rgba[1]) * u);
              data[idx + 2] = Math.round(lo.rgba[2] + (hi.rgba[2] - lo.rgba[2]) * u);
              data[idx + 3] = Math.round(lo.rgba[3] + (hi.rgba[3] - lo.rgba[3]) * u);
            }
          }
          canvasObj.__imageData = data;
        }
      },
      createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
        const stops: Array<{ offset: number; color: string }> = [];
        const lg = {
          __isLinearGrad: true,
          x0,
          y0,
          x1,
          y1,
          stops,
          addColorStop: (offset: number, color: string) => {
            stops.push({ offset, color });
          },
        };
        canvasObj.__linearGradients!.push({ x0, y0, x1, y1, stops });
        return lg;
      },
      beginPath: () => {
        currentPath = [];
      },
      moveTo: (x: number, y: number) => {
        currentPath.push({ type: 'moveTo', x, y });
      },
      lineTo: (x: number, y: number) => {
        currentPath.push({ type: 'lineTo', x, y });
      },
      arc: (x: number, y: number, r: number, startAngle: number, endAngle: number, counterclockwise?: boolean) => {
        canvasObj.__arcs!.push({ x, y, r, startAngle, endAngle });
        currentPath.push({ type: 'arc', x, y, r, startAngle, endAngle, counterclockwise });
      },
      stroke: () => {
        canvasObj.__strokes!.push({
          lineWidth: activeLineWidth,
          lineCap: activeLineCap,
          lineJoin: activeLineJoin,
          miterLimit: activeMiterLimit,
          strokeStyle: activeStrokeStyle,
          commands: currentPath.map((c) => ({ ...c })),
        });
      },
      fill: () => {
        canvasObj.__fills!.push({
          fillStyle: activeFillStyle,
          commands: currentPath.map((c) => ({ ...c })),
        });
      },
      measureText: () => ({ width: 40 }),
      canvas: canvasObj,
    };
    return new Proxy(base, {
      set(target, prop, value) {
        if (prop === 'fillStyle') activeFillStyle = value;
        if (prop === 'strokeStyle') activeStrokeStyle = value;
        if (prop === 'lineWidth') activeLineWidth = Number(value);
        if (prop === 'lineCap') activeLineCap = String(value);
        if (prop === 'lineJoin') activeLineJoin = String(value);
        if (prop === 'miterLimit') activeMiterLimit = Number(value);
        target[prop as string] = value;
        return true;
      },
      get(target, prop) {
        if (prop in target) return target[prop as string];
        return () => {};
      },
    });
  };

  if (typeof globalThis.document === 'undefined') {
    (globalThis as any).document = {
      createElement: (tag: string) => {
        if (tag === 'canvas') {
          return {
            width: 256,
            height: 256,
            getContext() {
              return makeCtx(this);
            },
          };
        }
        return {};
      },
    };
    return;
  }

  if (typeof HTMLCanvasElement !== 'undefined') {
    const proto = HTMLCanvasElement.prototype as any;
    proto.__arcMocked = true;
    proto.getContext = function () {
      return makeCtx(this);
    };
  }
}

describe('ARC-057 — Plasma Look Development, Material Separation & Render Calibration', () => {
  beforeEach(() => {
    ensureCanvas2dMock();
    clearStaticTextureCache();
    clearThemeTextureCache();
  });

  afterEach(() => {
    clearStaticTextureCache();
    clearThemeTextureCache();
  });

  it('1. replaces #include <emissivemap_fragment> once, samples outerEnvelopeMap in Balanced/Cinematic, and unbinds plasmaVortexMat.emissiveMap cleanly', () => {
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    const expectedEnvTex = createOuterEnvelopeTexture(256);
    const expectedThermalTex = createCoreThermalTexture(512);

    for (const preset of [GRAPHICS_PRESETS.Balanced, GRAPHICS_PRESETS.Cinematic]) {
      mats.applyGraphicsConfig(preset, null);

      // plasmaOuterEnvelopeMat keeps outerEnvelopeMap bound and samples it via USE_EMISSIVEMAP / vEmissiveMapUv
      expect(mats.plasmaOuterEnvelopeMat.emissiveMap).toBe(expectedEnvTex);
      // plasmaVortexMat intentionally unbinds emissiveMap in Balanced/Cinematic (radial falloff via vColor, filaments via map)
      expect(mats.plasmaVortexMat.emissiveMap).toBeNull();

      for (const mat of [
        mats.singularityCoreEmissiveMat,
        mats.plasmaOuterEnvelopeMat,
        mats.plasmaVortexMat,
      ]) {
        const stub = {
          vertexShader: THREE.ShaderLib.standard.vertexShader,
          fragmentShader: THREE.ShaderLib.standard.fragmentShader,
          uniforms: {},
        } as any;
        mat.onBeforeCompile(stub, {} as any);

        // Single-pass replacement guarantees Three.js emissiveMap chunk does NOT execute before custom logic
        expect(stub.fragmentShader).not.toContain('#include <emissivemap_fragment>');
        // Raw map UV sampling under #ifdef USE_MAP replaces crushed diffuseColor turbulence
        expect(stub.fragmentShader).toContain('#ifdef USE_MAP');
        expect(stub.fragmentShader).toContain('texture2D(map, vMapUv)');
        expect(stub.fragmentShader).not.toContain('dot(diffuseColor.rgb');

        if (mat === mats.plasmaOuterEnvelopeMat) {
          expect(stub.fragmentShader).toContain('#ifdef USE_EMISSIVEMAP');
          expect(stub.fragmentShader).toContain('vEmissiveMapUv');
          expect(stub.fragmentShader).toContain('texture2D(emissiveMap, arcEnvUv)');
          expect(stub.fragmentShader).toContain('pow(max(arcEnvMapSample.r');
          // Preserve Three.js r174 hardware sRGB decoding without manual double-decode
          expect(stub.fragmentShader).not.toContain('sRGBTransferEOTF');
        }
      }
    }

    // Eco restores pure static fallback with untouched ShaderLib fragment & valid emissiveMaps
    mats.applyGraphicsConfig(GRAPHICS_PRESETS.Eco, null);
    expect(mats.plasmaOuterEnvelopeMat.emissiveMap).toBe(expectedEnvTex);
    expect(mats.plasmaVortexMat.emissiveMap).toBe(expectedThermalTex);
    const envEcoStub = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {},
    } as any;
    mats.plasmaOuterEnvelopeMat.onBeforeCompile(envEcoStub, {} as any);
    expect(envEcoStub.fragmentShader).toBe(THREE.ShaderLib.standard.fragmentShader);
    expect(mats.plasmaOuterEnvelopeMat.customProgramCacheKey()).toContain('eco-static');

    mats.dispose();
    registry.disposeAll();
  });

  it('2. validates isolated 4-stop thermal ramp progression, outer-envelope UV alignment, and theme synchronization', () => {
    // Isolated emission chromaticity ramp only (does NOT simulate full GPU framebuffer or Bloom)
    const crimsonHue: [number, number, number] = [1.0, 0.013, 0.027];
    const outer = evaluateThermalRampRgb(0.05, crimsonHue);
    const midOrange = evaluateThermalRampRgb(0.45, crimsonHue);
    const innerAmber = evaluateThermalRampRgb(0.75, crimsonHue);
    const hotCore = evaluateThermalRampRgb(0.98, crimsonHue);

    // Monotonic warming from dark crimson boundary -> saturated red/orange -> fiery amber -> warm ivory center
    expect(outer[0]).toBeGreaterThan(0.40);
    expect(outer[0]).toBeLessThan(0.55);
    expect(midOrange[0]).toBeGreaterThan(outer[0] * 1.9);
    expect(midOrange[1]).toBeGreaterThan(outer[1] * 4);
    expect(innerAmber[1]).toBeGreaterThan(midOrange[1]);
    expect(hotCore[1]).toBeGreaterThan(innerAmber[1]);
    expect(hotCore[2]).toBeGreaterThan(innerAmber[2]);

    // Deterministic static texture cache & color space for outer envelope
    const env1 = createOuterEnvelopeTexture(256);
    const env2 = createOuterEnvelopeTexture(256);
    expect(env1).toBe(env2);
    expect(env1.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(env1.wrapS).toBe(THREE.ClampToEdgeWrapping);
    expect(env1.wrapT).toBe(THREE.ClampToEdgeWrapping);

    // Validate transformed outer-envelope UV range (geometry r_uv = 0.342..0.449) against actual texture pixels
    const envData = (env1.image as any).__imageData as Uint8ClampedArray;
    const sampleRedAtUv = (u: number, v: number): number => {
      const cx = Math.max(0, Math.min(255, Math.floor(Math.max(0.01, Math.min(0.99, u)) * 256)));
      const cy = Math.max(0, Math.min(255, Math.floor(Math.max(0.01, Math.min(0.99, v)) * 256)));
      return envData[(cy * 256 + cx) * 4];
    };
    const scale = CORE_PLASMA_SHADER_CONFIG.outerEnvelopeUvScale;
    const innerRed = sampleRedAtUv(0.5 + 0.342 * scale, 0.5);
    const midRed = sampleRedAtUv(0.5 + 0.395 * scale, 0.5);
    const outerRed = sampleRedAtUv(0.5 + 0.449 * scale, 0.5);
    // Transformed UV band lands directly on the bright annular profile without clamping to dark edges
    expect(innerRed).toBeGreaterThan(200);
    expect(midRed).toBeGreaterThan(190);
    expect(outerRed).toBeGreaterThan(160);
    // Verify unaligned 1.4x scale would have pushed mid/outer geometry past texture edge into black
    expect(sampleRedAtUv(0.5 + 0.449 * 1.4, 0.5)).toBeLessThan(15);

    // Core thermal map remains visibly luminous at r = 0.22/0.54 (main body sample outside hot core r = 0.145)
    const thermal = createCoreThermalTexture(256);
    const thermalData = (thermal.image as any).__imageData as Uint8ClampedArray;
    const r022UvOffset = Math.round((0.22 / 0.54) * 0.46 * 256);
    const bodyIdx = (128 * 256 + (128 + r022UvOffset)) * 4;
    expect(thermalData[bodyIdx]).toBeGreaterThan(220);
    expect(thermalData[bodyIdx + 1]).toBeGreaterThan(80);

    // Runtime theme synchronization updates plasmaOuterEnvelopeMat.map while preserving outerEnvelopeMap
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    const initialRedMap = mats.plasmaOuterEnvelopeMat.map;
    const initialEnvEmissive = mats.plasmaOuterEnvelopeMat.emissiveMap;
    expect(initialEnvEmissive).toBe(env1);

    applyThemeToMaterials('blue', mats);
    const bluePlasmaMap = getThemeTextures('blue').plasmaMap;
    expect(mats.plasmaOuterEnvelopeMat.map).toBe(bluePlasmaMap);
    expect(mats.plasmaOuterEnvelopeMat.map).not.toBe(initialRedMap);
    expect(mats.plasmaOuterEnvelopeMat.map).toBe(mats.singularityCoreEmissiveMat.map);
    expect(mats.plasmaOuterEnvelopeMat.map).toBe(mats.plasmaVortexMat.map);
    expect(mats.plasmaOuterEnvelopeMat.emissiveMap).toBe(initialEnvEmissive);

    applyThemeToMaterials('green', mats);
    const greenPlasmaMap = getThemeTextures('green').plasmaMap;
    expect(mats.plasmaOuterEnvelopeMat.map).toBe(greenPlasmaMap);
    expect(mats.plasmaOuterEnvelopeMat.map).not.toBe(bluePlasmaMap);
    expect(mats.plasmaOuterEnvelopeMat.emissiveMap).toBe(initialEnvEmissive);

    mats.dispose();
    registry.disposeAll();
  });

  it('3. enforces independent plasmaOuterEnvelopeMat lifecycle, Cinematic central shader emission contract, OFF/Power=0 blackout, and disposal separation', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(24, 16 / 9, 0.5, 500);
    camera.position.set(2.2, 1.6, 41.2);
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    const lighting = createReactorLighting(scene, 0xff1e2e);
    const geometry = buildReactorGeometry(scene, mats, lighting, 'high');

    let activeState = 'idle';
    let activePower = 1.0;
    const activeConfig: GraphicsConfig = { ...GRAPHICS_PRESETS.Balanced };

    const driver = createReactorStateDriver({
      scene,
      camera,
      renderer: { getContext: () => ({ isContextLost: () => false }) } as any,
      materials: mats,
      lighting,
      geometry,
      particles: {
        sparks: null,
        dustParticles: null,
        containmentLattice: null,
        dataNodes: null,
        nebulaMat: null,
        nebulaMesh: null,
      } as any,
      postfx: {
        composer: { render: () => {} },
        bloomPass: { enabled: true, strength: 0.2, radius: 0.22, threshold: 0.58 },
      } as any,
      getSettingsStore: () => ({
        reactorColorTheme: 'red',
        graphicsQuality: 'Medium',
        graphicsConfig: activeConfig,
        reactorPower: activePower,
        reactorSpeed: 1.0,
      }),
      getSystemStore: () => ({ cpuUsage: 15, ramUsage: 30 }),
      getUIStore: () => ({}),
      getReactorState: () => activeState,
      getIntensity: () => 1.0,
      getAudioTargets: () => ({
        bassTarget: 0,
        midTarget: 0,
        trebleTarget: 0,
        currentAudioTarget: 0,
      }),
      getCoreCenter: () => ({ x: 640, y: 360 }),
      getCoreScale: () => 1.0,
      getEffectiveConfig: () => activeConfig,
    });

    const outerEnv = scene.getObjectByName('arc-plasma-outer-envelope') as THREE.Mesh;
    const contField = scene.getObjectByName('arc-plasma-containment-field') as THREE.Mesh;
    const hotCore = scene.getObjectByName('arc-plasma-white-core') as THREE.Mesh;

    // Assigned synchronously before first rendered frame & independent from plasmaVortexMat
    expect(outerEnv.material).toBe(mats.plasmaOuterEnvelopeMat);
    expect(contField.material).toBe(mats.plasmaVortexMat);
    expect(outerEnv.material).not.toBe(contField.material);

    // Confirm geometry constraint: white hot core max radius < 0.18, so r = 0.22 is outside hot core
    scene.updateMatrixWorld(true);
    const pos = hotCore.geometry.getAttribute('position');
    const v = new THREE.Vector3();
    let hotMaxR = 0;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(hotCore.matrixWorld);
      hotMaxR = Math.max(hotMaxR, Math.hypot(v.x, v.y));
    }
    expect(hotMaxR).toBeLessThan(0.22);

    // Filtering propagates to outerEnvelopeMap across applyGraphicsConfig
    const envTexRef = mats.plasmaOuterEnvelopeMat.emissiveMap!;
    expect(envTexRef).toBe(createOuterEnvelopeTexture(256));
    mats.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, { maxAnisotropy: 8 } as any);
    expect(envTexRef.anisotropy).toBe(Math.min(GRAPHICS_PRESETS.Cinematic.anisotropy, 8));
    expect(envTexRef.minFilter).toBe(THREE.LinearMipmapLinearFilter);

    // Central plasma shader emission contract under active Cinematic mode
    // (verified before driver.updateFrame mutates uEmissiveGain for Balanced runtime updates)
    expect(mats.singularityCoreEmissiveMat.customProgramCacheKey()).toBe(
      `arc-plasma-body-cinematic-${CORE_PLASMA_SHADER_CONFIG.cacheVersion}`
    );
    const coreShaderStub = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {} as Record<string, { value: unknown }>,
    } as any;
    mats.singularityCoreEmissiveMat.onBeforeCompile(coreShaderStub, {} as any);
    expect(coreShaderStub.uniforms.uEmissiveGain).toBeDefined();
    expect(coreShaderStub.uniforms.uEmissiveGain.value).toBeCloseTo(
      CORE_PLASMA_SHADER_CONFIG.bodyGain.cinematic,
      4
    );
    expect(coreShaderStub.fragmentShader).toContain('uniform float uEmissiveGain;');
    expect(coreShaderStub.fragmentShader).toContain(
      'float arcEnergy = mix(0.46, uEmissiveGain, smoothstep(0.08, 0.84, arcHeat))'
    );
    expect(coreShaderStub.fragmentShader).toContain(
      'totalEmissiveRadiance = arcRamp * arcDrive * arcEnergy;'
    );

    // Warm up idle frames: verify independent envelope lifecycle & positive CPU-side central emission drive
    for (let i = 0; i < 20; i++) driver.updateFrame(0.032);
    expect(outerEnv.visible).toBe(true);
    expect(mats.plasmaOuterEnvelopeMat.opacity).toBeGreaterThan(0.35);
    expect(mats.plasmaOuterEnvelopeMat.emissiveIntensity).toBeGreaterThan(0.8);
    expect(mats.plasmaVortexMat.opacity).toBeLessThan(mats.plasmaOuterEnvelopeMat.opacity);
    expect(mats.singularityCoreEmissiveMat.emissiveIntensity).toBeGreaterThan(0);

    // Complete OFF blackout & clean restoration
    activeState = 'off';
    for (let i = 0; i < 80; i++) driver.updateFrame(0.05);
    expect(outerEnv.visible).toBe(false);
    expect(mats.plasmaOuterEnvelopeMat.opacity).toBe(0);
    expect(mats.plasmaOuterEnvelopeMat.emissiveIntensity).toBe(0);

    activeState = 'idle';
    for (let i = 0; i < 40; i++) driver.updateFrame(0.05);
    expect(outerEnv.visible).toBe(true);
    expect(mats.plasmaOuterEnvelopeMat.opacity).toBeGreaterThan(0.3);
    expect(mats.plasmaOuterEnvelopeMat.emissiveIntensity).toBeGreaterThan(0.7);

    // Zero power blackout
    activePower = 0.0;
    for (let i = 0; i < 80; i++) driver.updateFrame(0.05);
    expect(outerEnv.visible).toBe(false);
    expect(mats.plasmaOuterEnvelopeMat.opacity).toBe(0);
    expect(mats.plasmaOuterEnvelopeMat.emissiveIntensity).toBe(0);

    // Strict disposal ownership: mats.dispose() disposes plasmaOuterEnvelopeMat once, never cached textures
    let envMatDisposed = 0;
    const origMatDispose = mats.plasmaOuterEnvelopeMat.dispose.bind(mats.plasmaOuterEnvelopeMat);
    mats.plasmaOuterEnvelopeMat.dispose = () => {
      envMatDisposed++;
      origMatDispose();
    };
    let envTexDisposed = 0;
    const origTexDispose = envTexRef.dispose.bind(envTexRef);
    envTexRef.dispose = () => {
      envTexDisposed++;
      origTexDispose();
    };

    mats.dispose();
    expect(envMatDisposed).toBe(1);
    expect(envTexDisposed).toBe(0);

    clearStaticTextureCache();
    expect(envTexDisposed).toBe(1);
    registry.disposeAll();
  });

  it('4. validates exact Three.js r174 PoissonDenoiseShader depth/normal/luma weights, FXAA-vs-MSAA4x, DPR 1.25 default cap, and preserved contrast curve', () => {
    expect(GTAO_DENOISE_CONFIG).toEqual({
      lumaPhi: 10,
      depthPhi: 2,
      normalPhi: 4.5,
      radius: 3,
      samples: 8,
    });

    // Under Three.js r174 linear-clamped depthSimilarity = max(1 - depthDiff / depthPhi, 0):
    // 1) depthDiff = 1.5 distinguishes depthPhi=2 (0.25) from depthPhi=3 (0.50)
    const wDepth15Phi2 = evaluatePoissonDenoiseWeight({ depthDiff: 1.5, normalDot: 1.0, depthPhi: 2 });
    const wDepth15Phi3 = evaluatePoissonDenoiseWeight({ depthDiff: 1.5, normalDot: 1.0, depthPhi: 3 });
    expect(wDepth15Phi2).toBeCloseTo(0.25, 6);
    expect(wDepth15Phi3).toBeCloseTo(0.50, 6);
    expect(wDepth15Phi2).toBeLessThan(wDepth15Phi3);

    // 2) depthDiff = 2.4 crosses depthPhi=2 cutoff (0.0 rejected) while depthPhi=3 still leaks 0.20
    const wDepth24Phi2 = evaluatePoissonDenoiseWeight({ depthDiff: 2.4, normalDot: 1.0, depthPhi: 2 });
    const wDepth24Phi3 = evaluatePoissonDenoiseWeight({ depthDiff: 2.4, normalDot: 1.0, depthPhi: 3 });
    expect(wDepth24Phi2).toBe(0);
    expect(wDepth24Phi3).toBeCloseTo(0.20, 6);

    // 3) depthDiff >= 3.0 clamps both cleanly to 0
    expect(evaluatePoissonDenoiseWeight({ depthDiff: 4.0, normalDot: 1.0, depthPhi: 2 })).toBe(0);
    expect(evaluatePoissonDenoiseWeight({ depthDiff: 4.0, normalDot: 1.0, depthPhi: 3 })).toBe(0);

    // 4) Normal similarity pow(max(dot, 0), normalPhi): 60-degree bevel (dot = 0.5)
    const wNormal45 = evaluatePoissonDenoiseWeight({ depthDiff: 0, normalDot: 0.5, normalPhi: 4.5 });
    const wNormal30 = evaluatePoissonDenoiseWeight({ depthDiff: 0, normalDot: 0.5, normalPhi: 3.0 });
    expect(wNormal45).toBeCloseTo(Math.pow(0.5, 4.5), 6);
    expect(wNormal30).toBeCloseTo(0.125, 6);
    expect(wNormal45).toBeLessThan(wNormal30);

    // 5) Luminance similarity max(1 - lumaDiff / lumaPhi, 0) using exact 0.2125/0.7154/0.0721 weights
    expect(getPoissonDenoiseLuminance([1, 1, 1])).toBeCloseTo(1.0, 6);
    const wLuma5 = evaluatePoissonDenoiseWeight({ depthDiff: 0, normalDot: 1.0, lumaDiff: 5.0, lumaPhi: 10 });
    const wLuma10 = evaluatePoissonDenoiseWeight({ depthDiff: 0, normalDot: 1.0, lumaDiff: 10.0, lumaPhi: 10 });
    expect(wLuma5).toBeCloseTo(0.5, 6);
    expect(wLuma10).toBe(0);

    const balancedGtao = resolveGtaoPassSettings(false);
    const cinematicGtao = resolveGtaoPassSettings(true);
    expect(balancedGtao).toEqual({
      blendIntensity: 0.36,
      gtaoMaterial: {
        radius: 0.38,
        distanceExponent: 1.6,
        thickness: 1.15,
        scale: 1.0,
        samples: 8,
        distanceFallOff: 0.9,
      },
    });
    expect(cinematicGtao).toEqual({
      blendIntensity: 0.42,
      gtaoMaterial: {
        radius: 0.46,
        distanceExponent: 1.6,
        thickness: 1.15,
        scale: 1.0,
        samples: 14,
        distanceFallOff: 0.9,
      },
    });
    expect(balancedGtao.blendIntensity).toBeLessThan(cinematicGtao.blendIntensity);

    // Honor explicit fxaaEnabled overrides across MSAA tiers (factory MSAA >= 2x presets default fxaaEnabled to false)
    expect(resolveEffectiveFxaa(true, 4)).toBe(true);
    expect(resolveEffectiveFxaa(true, 2)).toBe(true);
    expect(resolveEffectiveFxaa(true, 0)).toBe(true);
    expect(resolveEffectiveFxaa(false, 0)).toBe(false);

    // Performance-safe DPR cap: default strictly <= 1.25; integrated GPUs stay <= 1.25 even if headroom flag set
    const discreteCaps: GpuCapabilities = {
      isWebGL2: true,
      maxTextureSize: 8192,
      maxAnisotropy: 16,
      maxSamples: 4,
      supportsHalfFloatColorBuffer: true,
      supportsDisjointTimerQuery: true,
      supportsShadows: true,
      vendor: 'NVIDIA Corporation',
      rendererName: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)',
      isSoftwareGl: false,
    };
    const igpuCaps: GpuCapabilities = {
      ...discreteCaps,
      vendor: 'Intel',
      rendererName: 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11)',
    };
    expect(resolveAutoDprCap(2.0, discreteCaps, false)).toBe(1.25);
    expect(resolveAutoDprCap(2.0, igpuCaps, false)).toBe(1.25);
    expect(resolveAutoDprCap(2.0, igpuCaps, true)).toBe(1.25);
    expect(resolveAutoDprCap(2.0, discreteCaps, true)).toBe(1.5);

    // Existing contrast curve is preserved unchanged pending live GPU A/B captures
    expect(ColorGradingVignetteShader.fragmentShader).toContain(
      '(col - vec3(0.02)) * uContrast + vec3(0.02)'
    );
  });

  it('5. ARC-058: preserves STATE_SIGNATURES apertureOpen contract, bounds XY aperture scaling on real scene-graph geometry, and guarantees 3D Z-clearance and unobstructed core', () => {
    // 1. Verify canonical STATE_SIGNATURES[state].apertureOpen values and monotonic mapping
    expect(STATE_SIGNATURES.idle.apertureOpen).toBe(0.4);
    expect(STATE_SIGNATURES.listening.apertureOpen).toBe(0.85);
    expect(STATE_SIGNATURES.processing.apertureOpen).toBe(1.0);
    expect(STATE_SIGNATURES.speaking.apertureOpen).toBe(1.3);
    expect(STATE_SIGNATURES.alert.apertureOpen).toBe(0.55);
    expect(STATE_SIGNATURES.error.apertureOpen).toBe(0.18);

    const idleScale = mapApertureToMechanicalScale(STATE_SIGNATURES.idle.apertureOpen);
    const listeningScale = mapApertureToMechanicalScale(STATE_SIGNATURES.listening.apertureOpen);
    const processingScale = mapApertureToMechanicalScale(STATE_SIGNATURES.processing.apertureOpen);
    const speakingScale = mapApertureToMechanicalScale(STATE_SIGNATURES.speaking.apertureOpen);

    expect(idleScale).toBeCloseTo(0.978, 4);
    expect(listeningScale).toBeGreaterThan(idleScale);
    expect(processingScale).toBeGreaterThan(listeningScale);
    expect(speakingScale).toBeGreaterThan(processingScale);
    expect(mapApertureToMechanicalScale(-10)).toBe(APERTURE_MECHANICAL_BOUNDS.minScale);
    expect(mapApertureToMechanicalScale(10)).toBe(APERTURE_MECHANICAL_BOUNDS.maxScale);
    expect(mapApertureToMechanicalScale(Number.NaN)).toBeCloseTo(0.978, 4);

    // 2. Verify deterministic time-stepped alert/error malfunction oscillation (no per-frame random noise)
    const alertT0 = computeAlertApertureTarget(0.01, STATE_SIGNATURES.alert.pulseRate, 0.2, false);
    const alertT0Repeat = computeAlertApertureTarget(0.01, STATE_SIGNATURES.alert.pulseRate, 0.2, false);
    expect(alertT0).toBe(alertT0Repeat);
    // Holds stable across adjacent 60fps frames within the same malfunction window
    expect(computeAlertApertureTarget(0.016, STATE_SIGNATURES.alert.pulseRate, 0.2, false)).toBe(alertT0);
    // Alternates between 1.2 and 0.7 across a full 6 Hz cycle
    const sampledTargets = new Set<number>();
    for (let step = 0; step < 24; step++) {
      sampledTargets.add(
        computeAlertApertureTarget(step * 0.015, STATE_SIGNATURES.alert.pulseRate, 0.2, false)
      );
    }
    expect(sampledTargets.has(1.2)).toBe(true);
    expect(sampledTargets.has(0.7)).toBe(true);
    // Respects prefersReducedMotion
    expect(computeAlertApertureTarget(0.05, STATE_SIGNATURES.alert.pulseRate, 0.2, true)).toBe(0.2);

    // 3. Build actual project scene graph via buildReactorGeometry and test live 3D/2D transforms
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(24, 16 / 9, 0.5, 500);
    camera.position.set(0, 0, 41.2);
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    const lighting = createReactorLighting(scene, 0xff1e2e);
    const geometry = buildReactorGeometry(scene, mats, lighting, 'high');

    let activeState = 'idle';
    let trebleLevel = 0.0;
    const activeConfig: GraphicsConfig = { ...GRAPHICS_PRESETS.Balanced, springPhysics: true };

    const driver = createReactorStateDriver({
      scene,
      camera,
      renderer: { getContext: () => ({ isContextLost: () => false }) } as any,
      materials: mats,
      lighting,
      geometry,
      particles: {
        sparks: null,
        dustParticles: null,
        containmentLattice: null,
        dataNodes: null,
        nebulaMat: null,
        nebulaMesh: null,
      } as any,
      postfx: {
        composer: { render: () => {} },
        bloomPass: { enabled: true, strength: 0.2, radius: 0.22, threshold: 0.58 },
      } as any,
      getSettingsStore: () => ({
        reactorColorTheme: 'red',
        graphicsQuality: 'Medium',
        graphicsConfig: activeConfig,
        reactorPower: 1.0,
        reactorSpeed: 1.0,
      }),
      getSystemStore: () => ({ cpuUsage: 15, ramUsage: 30 }),
      getUIStore: () => ({}),
      getReactorState: () => activeState,
      getIntensity: () => 1.0,
      getAudioTargets: () => ({
        bassTarget: 0,
        midTarget: 0,
        trebleTarget: trebleLevel,
        currentAudioTarget: trebleLevel,
      }),
      getCoreCenter: () => ({ x: 640, y: 360 }),
      getCoreScale: () => 1.0,
      getEffectiveConfig: () => activeConfig,
    });

    const apertureRim = scene.getObjectByName('arc-aperture-inner-rim') as THREE.Mesh;
    const shutterBlades = scene.getObjectByName('arc-iris-shutter-blades') as THREE.Mesh;
    const wireTriangle = scene.getObjectByName('arc-inner-wire-triangle') as THREE.Mesh;
    const whiteCore = scene.getObjectByName('arc-plasma-white-core') as THREE.Mesh;
    const mainBody = scene.getObjectByName('arc-triangular-core-mesh') as THREE.Mesh;
    const irisCopperActuator = apertureRim.children.find(
      (c) => c !== shutterBlades && c instanceof THREE.Mesh
    ) as THREE.Mesh;

    expect(apertureRim).toBeTruthy();
    expect(shutterBlades).toBeTruthy();
    expect(irisCopperActuator).toBeTruthy();
    expect(wireTriangle).toBeTruthy();

    // Helper to extract local Chamber-XY triangles of the entire opaque aperture assembly
    const chamberRoot = scene.getObjectByName('arc-central-chamber-root') as THREE.Group;
    const getApertureMinRadiusAndPointOcclusion = () => {
      scene.updateMatrixWorld(true);
      const invChamber = chamberRoot.matrixWorld.clone().invert();
      const meshes = [apertureRim, shutterBlades, irisCopperActuator];
      const tris: Array<[number, number, number, number, number, number]> = [];
      let minRadius = Infinity;
      const v = new THREE.Vector3();

      for (const m of meshes) {
        const matToChamber = invChamber.clone().multiply(m.matrixWorld);
        const pos = m.geometry.getAttribute('position');
        const idx = m.geometry.getIndex();
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(matToChamber);
          minRadius = Math.min(minRadius, Math.hypot(v.x, v.y));
        }
        const triCount = idx ? idx.count / 3 : pos.count / 3;
        for (let t = 0; t < triCount; t++) {
          const i0 = idx ? idx.getX(t * 3) : t * 3;
          const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
          const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
          v.fromBufferAttribute(pos, i0).applyMatrix4(matToChamber);
          const x0 = v.x, y0 = v.y;
          v.fromBufferAttribute(pos, i1).applyMatrix4(matToChamber);
          const x1 = v.x, y1 = v.y;
          v.fromBufferAttribute(pos, i2).applyMatrix4(matToChamber);
          const x2 = v.x, y2 = v.y;
          const area2 = Math.abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0));
          if (area2 > 1e-6) {
            tris.push([x0, y0, x1, y1, x2, y2]);
          }
        }
      }

      const isPointOccluded = (px: number, py: number): boolean => {
        for (let i = 0; i < tris.length; i++) {
          const [x0, y0, x1, y1, x2, y2] = tris[i];
          const d1 = (px - x1) * (y0 - y1) - (x0 - x1) * (py - y1);
          const d2 = (px - x2) * (y1 - y2) - (x1 - x2) * (py - y2);
          const d3 = (px - x0) * (y2 - y0) - (x2 - x0) * (py - y0);
          const hasNeg = d1 < -1e-6 || d2 < -1e-6 || d3 < -1e-6;
          const hasPos = d1 > 1e-6 || d2 > 1e-6 || d3 > 1e-6;
          if (!(hasNeg && hasPos)) return true;
        }
        return false;
      };

      return { minRadius, isPointOccluded };
    };

    // Measure whiteCore max radius and mainBody flat-edge apothem in chamber coordinates
    scene.updateMatrixWorld(true);
    const invChamberInit = chamberRoot.matrixWorld.clone().invert();
    const whiteToChamber = invChamberInit.clone().multiply(whiteCore.matrixWorld);
    const whitePos = whiteCore.geometry.getAttribute('position');
    const tmpV = new THREE.Vector3();
    let whiteCoreMaxR = 0;
    for (let i = 0; i < whitePos.count; i++) {
      tmpV.fromBufferAttribute(whitePos, i).applyMatrix4(whiteToChamber);
      whiteCoreMaxR = Math.max(whiteCoreMaxR, Math.hypot(tmpV.x, tmpV.y));
    }

    const statesToVerify = ['idle', 'listening', 'processing', 'speaking', 'alert', 'error'];
    for (const st of statesToVerify) {
      activeState = st;
      trebleLevel = st === 'speaking' ? 0.9 : 0.2;
      for (let f = 0; f < 30; f++) {
        driver.updateFrame(f % 7 === 0 ? 0.08 : 0.016);
        expect(apertureRim.scale.x).toBeGreaterThanOrEqual(APERTURE_MECHANICAL_BOUNDS.minScale);
        expect(apertureRim.scale.x).toBeLessThanOrEqual(APERTURE_MECHANICAL_BOUNDS.maxScale);
        expect(apertureRim.scale.y).toBe(apertureRim.scale.x);
        // Z scale is locked to 1.0 so irisCopperActuator never collides with arc-inner-wire-triangle
        expect(apertureRim.scale.z).toBe(1.0);
      }

      scene.updateMatrixWorld(true);
      const invChamber = chamberRoot.matrixWorld.clone().invert();
      const actuatorBox = new THREE.Box3().setFromObject(irisCopperActuator).applyMatrix4(invChamber);
      const wireBox = new THREE.Box3().setFromObject(wireTriangle).applyMatrix4(invChamber);
      const bodyBox = new THREE.Box3().setFromObject(mainBody).applyMatrix4(invChamber);
      // 3D Z-order clearance: actuator back face (-0.094) stays strictly in front of wire front face (-0.105)
      expect(actuatorBox.min.z).toBeGreaterThan(wireBox.max.z);
      expect(wireBox.min.z).toBeGreaterThan(bodyBox.max.z);

      const { minRadius, isPointOccluded } = getApertureMinRadiusAndPointOcclusion();
      // Minimum world radius of the entire opaque iris assembly clears both white-hot core and mainBody flat-edge apothem (0.2799)
      expect(minRadius).toBeGreaterThan(whiteCoreMaxR);
      expect(minRadius).toBeGreaterThan(0.2799);

      // Verify 0 occluded points across the entire white-hot core and the inscribed flat-edge circle (r <= 0.275) of mainBody
      for (const rTest of [0.0, 0.08, 0.14, 0.20, 0.275]) {
        for (let a = 0; a < 12; a++) {
          const ang = (a * Math.PI * 2) / 12;
          expect(isPointOccluded(Math.cos(ang) * rTest, Math.sin(ang) * rTest)).toBe(false);
        }
      }
    }

    // Also verify non-spring execution path (springPhysics: false)
    activeConfig.springPhysics = false;
    activeState = 'idle';
    trebleLevel = 0.0;
    for (let f = 0; f < 30; f++) driver.updateFrame(0.032);
    expect(apertureRim.scale.x).toBeGreaterThanOrEqual(APERTURE_MECHANICAL_BOUNDS.minScale);
    expect(apertureRim.scale.x).toBeLessThanOrEqual(APERTURE_MECHANICAL_BOUNDS.maxScale);
    expect(apertureRim.scale.z).toBe(1.0);

    mats.dispose();
    registry.disposeAll();
  });

  it('6. ARC-058: validates triangular distance metric rhoTri, monotonic thermal control points, shared plasmaEnergyMap alpha safety, and untouched createHotCoreTexture', () => {
    // 1. Triangular distance metric control points
    expect(evaluateTriangularCoreRadius(0, 0)).toBeCloseTo(0.0, 6);
    // Mid-apothem points -> 0.5
    expect(evaluateTriangularCoreRadius(0, 0.25)).toBeCloseTo(0.5, 5);
    expect(evaluateTriangularCoreRadius(0, -0.5)).toBeCloseTo(0.5, 5);
    expect(evaluateTriangularCoreRadius(0.21650635, -0.125)).toBeCloseTo(0.5, 5);
    // All 3 flat-edge midpoints -> 1.0
    expect(evaluateTriangularCoreRadius(0, 0.5)).toBeCloseTo(1.0, 5);
    expect(evaluateTriangularCoreRadius(0.4330127, -0.25)).toBeCloseTo(1.0, 5);
    expect(evaluateTriangularCoreRadius(-0.4330127, -0.25)).toBeCloseTo(1.0, 5);
    // All 3 triangle vertices (-90°, +30°, +150°) -> 1.0
    expect(evaluateTriangularCoreRadius(0, -1.0)).toBeCloseTo(1.0, 5);
    expect(evaluateTriangularCoreRadius(0.8660254, 0.5)).toBeCloseTo(1.0, 5);
    expect(evaluateTriangularCoreRadius(-0.8660254, 0.5)).toBeCloseTo(1.0, 5);

    // 2. Thermal heat control points map monotonically into the 3 distinct thermal zones
    const heatCenter = evaluateCoreThermalHeat(0.0, 0.95, 0.46, 1.0);
    const heatMid = evaluateCoreThermalHeat(0.5, 0.45, 0.46, 1.0);
    const heatEdge = evaluateCoreThermalHeat(1.0, 0.25, 0.46, 1.0);
    expect(heatCenter).toBeGreaterThan(0.76);
    expect(heatMid).toBeGreaterThanOrEqual(0.42);
    expect(heatMid).toBeLessThanOrEqual(0.76);
    expect(heatEdge).toBeLessThan(0.42);
    expect(heatCenter).toBeGreaterThan(heatMid);
    expect(heatMid).toBeGreaterThan(heatEdge);

    // 3. Shared plasmaEnergyMap preserves radial alpha graduation while maintaining a safe outer floor (>= 0.56)
    const plasmaTex = createPlasmaEnergyTexture(256, 0xff1e2e);
    const plasmaData = (plasmaTex.image as any).__imageData as Uint8ClampedArray;
    expect(plasmaData).toBeTruthy();
    const centerIdx = (128 * 256 + 128) * 4;
    const edgeIdx = (128 * 256 + 255) * 4;
    const cornerIdx = 0;
    // Radial alpha graduation is preserved for Eco additive materials (center alpha > outer alpha)
    expect(plasmaData[centerIdx + 3]).toBeGreaterThan(plasmaData[edgeIdx + 3]);
    // Outer edge & corner alpha stay >= ~0.55 (140/255) with non-black RGB floor
    expect(plasmaData[edgeIdx + 3]).toBeGreaterThanOrEqual(140);
    expect(plasmaData[cornerIdx + 3]).toBeGreaterThanOrEqual(140);
    expect(plasmaData[cornerIdx]).toBeGreaterThanOrEqual(16);

    // 4. createHotCoreTexture() remains untouched: center alpha === 255, outer perimeter alpha === 0
    const hotTex = createHotCoreTexture(256);
    const hotData = (hotTex.image as any).__imageData as Uint8ClampedArray;
    expect(hotData[(128 * 256 + 128) * 4 + 3]).toBe(255);
    expect(hotData[3]).toBe(0);
    expect(hotData[(128 * 256 + 255) * 4 + 3]).toBe(0);

    // 5. createOuterEnvelopeTexture() flat-edge UV sample (r_uv = 0.171 * 0.80) is raised
    const envTex = createOuterEnvelopeTexture(256);
    const envData = (envTex.image as any).__imageData as Uint8ClampedArray;
    const flatEdgeY = Math.floor((0.5 + 0.171 * CORE_PLASMA_SHADER_CONFIG.outerEnvelopeUvScale) * 256);
    expect(envData[(flatEdgeY * 256 + 128) * 4]).toBeGreaterThan(175);

    // 6. Per-material shader alpha contracts & surface roughness/metalness calibration
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    expect(mats.singularityCoreEmissiveMat.roughness).toBeCloseTo(0.54, 4);
    expect(mats.singularityCoreEmissiveMat.metalness).toBeCloseTo(0.08, 4);

    mats.applyGraphicsConfig(GRAPHICS_PRESETS.Balanced, null);
    const bodyStub = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {},
    } as any;
    mats.singularityCoreEmissiveMat.onBeforeCompile(bodyStub, {} as any);
    expect(bodyStub.fragmentShader).toContain('diffuseColor.a = opacity;');
    expect(bodyStub.fragmentShader).toContain('float rhoTri = clamp(');
    expect(bodyStub.fragmentShader).not.toContain('length(vArcCoreLocal) * 0.84');

    const envStub = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {},
    } as any;
    mats.plasmaOuterEnvelopeMat.onBeforeCompile(envStub, {} as any);
    expect(envStub.fragmentShader).toContain('diffuseColor.a = opacity * clamp(0.65 + 0.35 * arcEnvMask, 0.0, 1.0);');

    const vortexStub = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {},
    } as any;
    mats.plasmaVortexMat.onBeforeCompile(vortexStub, {} as any);
    expect(vortexStub.fragmentShader).toContain('diffuseColor.a = opacity * clamp(0.32 + 0.68 * arcFilamentStep, 0.0, 1.0);');

    mats.dispose();
    registry.disposeAll();
  });

  it('7. ARC-059: separates Eco and Balanced/Cinematic hot-core calibration, prevents double thermal darkening, and enforces local A/R/C glyph contrast', () => {
    // 1. Eco vs Balanced/Cinematic Hot-Core Calibration within immutable r = 0.145 geometry
    expect(CORE_PLASMA_SHADER_CONFIG.cacheVersion).toBe('v5');
    expect(CORE_PLASMA_SHADER_CONFIG.hotCoreGain.balanced).toBeCloseTo(0.94, 4);
    expect(CORE_PLASMA_SHADER_CONFIG.hotCoreGain.cinematic).toBeCloseTo(1.06, 4);
    expect(CORE_PLASMA_SHADER_CONFIG.hotCoreGain.balanced).toBeLessThan(
      CORE_PLASMA_SHADER_CONFIG.hotCoreGain.cinematic
    );
    expect(CORE_PLASMA_SHADER_CONFIG.hotCoreGain.cinematic).toBeLessThan(1.45);

    // Eco mechanism: createHotCoreTexture(256) compacts visible luminous footprint inside r = 0.145
    const hotTex = createHotCoreTexture(256);
    const hotData = (hotTex.image as any).__imageData as Uint8ClampedArray;
    // Center peak (128, 128) retains alpha === 255
    expect(hotData[(128 * 256 + 128) * 4 + 3]).toBe(255);
    // Mid-radius (effR = 0.45 along +X: x = 128 + round(0.45 * 128) = 186, y = 128) has reduced alpha (< 135)
    const midHotIdx = (128 * 256 + 186) * 4;
    expect(hotData[midHotIdx + 3]).toBeLessThan(135);
    expect(hotData[midHotIdx + 3]).toBeGreaterThan(70);
    // Reaches zero alpha by effR >= 0.84 (x = 128 + round(0.86 * 128) = 238, y = 128) and corners
    expect(hotData[(128 * 256 + 238) * 4 + 3]).toBe(0);
    expect(hotData[3]).toBe(0);

    // Procedural mechanism: Balanced & Cinematic apply per-tier uHotGain via mix(0.76, uHotGain, ...), while Eco uses NOOP
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    expect(mats.singularityPointMat.opacity).toBeCloseTo(0.86, 4);

    mats.applyGraphicsConfig(GRAPHICS_PRESETS.Eco, null);
    const ecoHotStub = {
      vertexShader: THREE.ShaderLib.basic.vertexShader,
      fragmentShader: THREE.ShaderLib.basic.fragmentShader,
      uniforms: {},
    } as any;
    mats.singularityPointMat.onBeforeCompile(ecoHotStub, {} as any);
    expect(ecoHotStub.fragmentShader).toBe(THREE.ShaderLib.basic.fragmentShader);

    for (const [preset, expectedGain] of [
      [GRAPHICS_PRESETS.Balanced, 0.94],
      [GRAPHICS_PRESETS.Cinematic, 1.06],
    ] as const) {
      mats.applyGraphicsConfig(preset, null);
      const procHotStub = {
        vertexShader: THREE.ShaderLib.basic.vertexShader,
        fragmentShader: THREE.ShaderLib.basic.fragmentShader,
        uniforms: {},
      } as any;
      mats.singularityPointMat.onBeforeCompile(procHotStub, {} as any);
      expect(procHotStub.fragmentShader).toContain('mix(0.76, uHotGain, smoothstep(0.22, 0.88, arcHotLuma))');
      expect(procHotStub.uniforms.uHotGain.value).toBeCloseTo(expectedGain, 4);
    }

    // 2. Coupled 3-Zone Thermal Separation (Deterministic Local-Space -> Shader UV -> CanvasTexture Sampling)
    clearStaticTextureCache();
    const texSize = 256;
    const thermalTex = createCoreThermalTexture(texSize);
    expect(thermalTex.flipY).toBe(true);
    const thermalData = (thermalTex.image as any).__imageData as Uint8ClampedArray;
    const crimsonHue: [number, number, number] = [1.0, 0.013, 0.027];

    const sampleThermalAtLocalPoint = (localX: number, localY: number) => {
      const rhoTri = evaluateTriangularCoreRadius(localX, localY);
      const u = Math.max(0.01, Math.min(0.99, 0.5 + localX * 0.46));
      const v = Math.max(0.01, Math.min(0.99, 0.5 + localY * 0.46));
      const normY = thermalTex.flipY ? 1.0 - v : v;
      const px = Math.min(texSize - 1, Math.max(0, Math.floor(u * texSize)));
      const py = Math.min(texSize - 1, Math.max(0, Math.floor(normY * texSize)));
      const idx = (py * texSize + px) * 4;
      const r = thermalData[idx];
      const g = thermalData[idx + 1];
      const b = thermalData[idx + 2];
      const mapHeat = Math.max(
        0,
        Math.min(1, (r / 255) * 0.36 + (g / 255) * 0.44 + (b / 255) * 0.20)
      );
      const coupledHeat = evaluateCoreThermalHeat(rhoTri, mapHeat, 0.46, 1.0);
      const rampRgb = evaluateThermalRampRgb(coupledHeat, crimsonHue);
      return { localX, localY, rhoTri, u, v, px, py, r, g, b, mapHeat, coupledHeat, rampRgb };
    };

    const centerSample = sampleThermalAtLocalPoint(0, 0);
    const edgeMidpointSamples = [
      sampleThermalAtLocalPoint(0, 0.5),
      sampleThermalAtLocalPoint(0.4330127, -0.25),
      sampleThermalAtLocalPoint(-0.4330127, -0.25),
    ];
    const vertexSamples = [
      sampleThermalAtLocalPoint(0, -1),
      sampleThermalAtLocalPoint(0.8660254, 0.5),
      sampleThermalAtLocalPoint(-0.8660254, 0.5),
    ];

    // Center (0, 0): warm ivory (moderated blue <= 190, not pure-white 230) and strong coupled core heat
    expect(centerSample.rhoTri).toBeCloseTo(0.0, 5);
    expect(centerSample.r).toBe(255);
    expect(centerSample.b).toBeLessThanOrEqual(190);
    expect(centerSample.mapHeat).toBeGreaterThan(0.88);
    expect(centerSample.coupledHeat).toBeGreaterThan(0.88);

    // Three edge midpoints: rhoTri === 1.0 on triangular perimeter; UV at radial 0.5 samples saturated red/orange transition band
    for (const edgeSample of edgeMidpointSamples) {
      expect(edgeSample.rhoTri).toBeCloseTo(1.0, 5);
      expect(edgeSample.r).toBeGreaterThanOrEqual(245);
      expect(edgeSample.g).toBeGreaterThanOrEqual(100);
      expect(edgeSample.b).toBeLessThanOrEqual(75);
      expect(edgeSample.mapHeat).toBeGreaterThanOrEqual(0.55);
      expect(edgeSample.mapHeat).toBeLessThanOrEqual(0.70);
      expect(edgeSample.coupledHeat).toBeGreaterThanOrEqual(0.21);
      expect(edgeSample.coupledHeat).toBeLessThanOrEqual(0.25);
      expect(edgeSample.coupledHeat).toBeLessThan(centerSample.coupledHeat);

      const transitionRamp = evaluateThermalRampRgb(edgeSample.mapHeat, crimsonHue);
      expect(transitionRamp[0]).toBeGreaterThan(0.95);
      expect(transitionRamp[0] / Math.max(0.01, transitionRamp[2])).toBeGreaterThan(6.5);
      expect(edgeSample.rampRgb[0] / Math.max(0.01, edgeSample.rampRgb[2])).toBeGreaterThan(6.5);
    }

    // Three vertices: rhoTri === 1.0 at triangle corners; UV at radial 1.0 samples dark crimson outer boundary
    for (const vertexSample of vertexSamples) {
      expect(vertexSample.rhoTri).toBeCloseTo(1.0, 5);
      expect(vertexSample.r).toBeLessThan(145);
      expect(vertexSample.g).toBeLessThan(20);
      expect(vertexSample.b).toBeLessThan(20);
      expect(vertexSample.mapHeat).toBeLessThan(0.06);
      expect(vertexSample.coupledHeat).toBeLessThan(0.12);
      for (const edgeSample of edgeMidpointSamples) {
        expect(vertexSample.coupledHeat).toBeLessThan(edgeSample.coupledHeat);
      }
    }

    // 3. ARC-093: Recessed Engraved Horizontal A.R.C. Wordmark in Open Crown Channel (1024x320 / 1.16x0.3625, 16:5 aspect ratio)
    // Note: This analytical test validates the Canvas path geometry, 3D mounting/clearances, camera visibility,
    // and PBR material model; live GPU Bloom thresholds and ACES/sRGB framebuffer pixels require Windows GPU review.
    clearStaticTextureCache();
    const logoTex1024 = createArcCenterLogoTexture();
    const logoCanvas1024 = logoTex1024.image as any;
    expect(logoCanvas1024.width).toBe(1024);
    expect(logoCanvas1024.height).toBe(320);
    expect(logoCanvas1024.width / logoCanvas1024.height).toBeCloseTo(16 / 5, 5);
    // Same size returns cached instance
    expect(createArcCenterLogoTexture(1024)).toBe(logoTex1024);
    let disposed1024 = 0;
    const origDispose1024 = logoTex1024.dispose.bind(logoTex1024);
    logoTex1024.dispose = () => {
      disposed1024++;
      origDispose1024();
    };
    // Requesting a different size disposes previous cached texture and creates a new 2048x640 texture
    const logoTex2048 = createArcCenterLogoTexture(2048);
    expect(disposed1024).toBe(1);
    expect(logoTex2048).not.toBe(logoTex1024);
    const logoCanvas2048 = logoTex2048.image as any;
    expect(logoCanvas2048.width).toBe(2048);
    expect(logoCanvas2048.height).toBe(640);
    expect(logoCanvas2048.width / logoCanvas2048.height).toBeCloseTo(16 / 5, 5);

    type StrokeBBox = { minX: number; maxX: number; minY: number; maxY: number };
    const mergeBBox = (a: StrokeBBox, b: StrokeBBox): StrokeBBox => ({
      minX: Math.min(a.minX, b.minX),
      maxX: Math.max(a.maxX, b.maxX),
      minY: Math.min(a.minY, b.minY),
      maxY: Math.max(a.maxY, b.maxY),
    });

    // Exact Canvas 2D stroke bounding box respecting butt caps, miter joins (with miterLimit), and circular arcs
    const computeCanvasStrokeBBox = (stroke: {
      lineWidth: number;
      lineCap: string;
      lineJoin: string;
      miterLimit: number;
      commands: RecordedPathCmd[];
    }): StrokeBBox => {
      const hw = stroke.lineWidth * 0.5;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      const includePt = (x: number, y: number) => {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      };
      const addMiterJoin = (
        vx: number,
        vy: number,
        u1: { x: number; y: number },
        u2: { x: number; y: number }
      ) => {
        if (stroke.lineJoin !== 'miter') return;
        const cross = u1.x * u2.y - u1.y * u2.x;
        if (Math.abs(cross) <= 1e-6) return;
        const out1 = cross > 0 ? { x: u1.y, y: -u1.x } : { x: -u1.y, y: u1.x };
        const out2 = cross > 0 ? { x: u2.y, y: -u2.x } : { x: -u2.y, y: u2.x };
        const bx = out1.x + out2.x;
        const by = out1.y + out2.y;
        const bLen = Math.hypot(bx, by);
        if (bLen <= 1e-6) return;
        const mx = bx / bLen;
        const my = by / bLen;
        const cosAlpha = out1.x * mx + out1.y * my;
        if (cosAlpha > 1e-6 && 1 / cosAlpha <= stroke.miterLimit) {
          const miterDist = hw / cosAlpha;
          includePt(vx + mx * miterDist, vy + my * miterDist);
        }
      };

      let curX = 0;
      let curY = 0;
      let hasCurrent = false;
      let prevEndDir: { x: number; y: number } | null = null;

      for (const cmd of stroke.commands) {
        if (cmd.type === 'moveTo') {
          curX = cmd.x;
          curY = cmd.y;
          hasCurrent = true;
          prevEndDir = null;
        } else if (cmd.type === 'lineTo') {
          if (!hasCurrent) {
            curX = cmd.x;
            curY = cmd.y;
            hasCurrent = true;
            continue;
          }
          const dx = cmd.x - curX;
          const dy = cmd.y - curY;
          const len = Math.hypot(dx, dy);
          if (len > 1e-8) {
            const u = { x: dx / len, y: dy / len };
            const nx = -u.y * hw;
            const ny = u.x * hw;
            // Butt cap endpoints: perpendicular offset only, zero tangent inflation
            includePt(curX + nx, curY + ny);
            includePt(curX - nx, curY - ny);
            includePt(cmd.x + nx, cmd.y + ny);
            includePt(cmd.x - nx, cmd.y - ny);
            if (prevEndDir) {
              addMiterJoin(curX, curY, prevEndDir, u);
            }
            prevEndDir = u;
          }
          curX = cmd.x;
          curY = cmd.y;
        } else if (cmd.type === 'arc') {
          const ccw = Boolean(cmd.counterclockwise);
          const innerR = Math.max(0, cmd.r - hw);
          const outerR = cmd.r + hw;
          for (const a of [cmd.startAngle, cmd.endAngle]) {
            const ca = Math.cos(a);
            const sa = Math.sin(a);
            includePt(cmd.x + innerR * ca, cmd.y + innerR * sa);
            includePt(cmd.x + outerR * ca, cmd.y + outerR * sa);
          }
          const twoPi = Math.PI * 2;
          const normAngle = (a: number) => ((a % twoPi) + twoPi) % twoPi;
          const startNorm = normAngle(cmd.startAngle);
          const endNorm = normAngle(cmd.endAngle);
          const sweep = ccw
            ? (startNorm >= endNorm ? startNorm - endNorm : startNorm + twoPi - endNorm)
            : (endNorm >= startNorm ? endNorm - startNorm : endNorm + twoPi - startNorm);
          for (let k = 0; k < 4; k++) {
            const cardinal = k * (Math.PI / 2);
            const delta = ccw
              ? normAngle(startNorm - cardinal)
              : normAngle(cardinal - startNorm);
            if (delta <= sweep + 1e-9) {
              const cc = Math.cos(cardinal);
              const cs = Math.sin(cardinal);
              includePt(cmd.x + innerR * cc, cmd.y + innerR * cs);
              includePt(cmd.x + outerR * cc, cmd.y + outerR * cs);
            }
          }
          const startTan = ccw
            ? { x: Math.sin(cmd.startAngle), y: -Math.cos(cmd.startAngle) }
            : { x: -Math.sin(cmd.startAngle), y: Math.cos(cmd.startAngle) };
          if (prevEndDir) {
            addMiterJoin(
              cmd.x + cmd.r * Math.cos(cmd.startAngle),
              cmd.y + cmd.r * Math.sin(cmd.startAngle),
              prevEndDir,
              startTan
            );
          }
          curX = cmd.x + cmd.r * Math.cos(cmd.endAngle);
          curY = cmd.y + cmd.r * Math.sin(cmd.endAngle);
          hasCurrent = true;
          prevEndDir = ccw
            ? { x: Math.sin(cmd.endAngle), y: -Math.cos(cmd.endAngle) }
            : { x: -Math.sin(cmd.endAngle), y: Math.cos(cmd.endAngle) };
        }
      }

      return { minX, maxX, minY, maxY };
    };

    const verifyWordmarkCanvas = (logoCanvas: any, expectedWidth: number, expectedHeight: number) => {
      const scale = expectedWidth / 1024;
      expect(logoCanvas.width).toBe(expectedWidth);
      expect(logoCanvas.height).toBe(expectedHeight);

      // 100% transparent background: no radial shadow cushions, no linear gradients, and no opaque background fills
      expect(logoCanvas.__radialGradients.length).toBe(0);
      expect(logoCanvas.__linearGradients.length).toBe(0);
      expect(logoCanvas.__fills.length).toBe(0);

      const expectedLayers = [
        { name: 'groove', style: 'rgba(4, 6, 9, 0.94)', strokeWidth: 32.0 * scale, dotRadius: 11.2 * scale },
        { name: 'catchlight', style: 'rgba(196, 204, 216, 0.52)', strokeWidth: 20.0 * scale, dotRadius: 8.2 * scale },
        { name: 'face', style: 'rgba(168, 178, 192, 0.88)', strokeWidth: 23.0 * scale, dotRadius: 9.0 * scale },
      ] as const;

      expect(logoCanvas.__strokes.length).toBe(24);

      let overallBox: StrokeBBox = {
        minX: Infinity,
        maxX: -Infinity,
        minY: Infinity,
        maxY: -Infinity,
      };

      expectedLayers.forEach((layer, layerIdx) => {
        // Preserve strict three-layer drawing order: groove (0..7) -> catchlight (8..15) -> face (16..23)
        const layerStrokes = logoCanvas.__strokes.slice(layerIdx * 8, (layerIdx + 1) * 8);
        expect(layerStrokes.length, `${layer.name} stroke count`).toBe(8);
        for (const s of layerStrokes) {
          expect(s.strokeStyle).toBe(layer.style);
          expect(s.lineCap).toBe('butt');
          expect(s.lineJoin).toBe('miter');
          expect(s.miterLimit).toBe(6);
        }

        const [aLegs, aCrossbar, rStemBowl, rLeg, cArcStroke, dot1, dot2, dot3] = layerStrokes;
        const primaryStrokes = layerStrokes.filter((s: any) => Math.abs(s.lineWidth - layer.strokeWidth) < 1e-6);
        expect(primaryStrokes.length, `${layer.name} primary glyph stroke count`).toBe(4);
        expect(aLegs.lineWidth).toBeCloseTo(layer.strokeWidth, 5);
        expect(rStemBowl.lineWidth).toBeCloseTo(layer.strokeWidth, 5);
        expect(rLeg.lineWidth).toBeCloseTo(layer.strokeWidth, 5);
        expect(cArcStroke.lineWidth).toBeCloseTo(layer.strokeWidth, 5);

        // Crossbar width = strokeWidth * 0.80
        expect(aCrossbar.lineWidth).toBeCloseTo(layer.strokeWidth * 0.80, 5);

        // Dot width = dotRadius * 2 and horizontal segment length = dotRadius
        for (const dotStroke of [dot1, dot2, dot3]) {
          expect(dotStroke.lineWidth).toBeCloseTo(layer.dotRadius * 2, 5);
          expect(dotStroke.commands.length).toBe(2);
          const [dStart, dEnd] = dotStroke.commands;
          expect(dStart.type).toBe('moveTo');
          expect(dEnd.type).toBe('lineTo');
          expect(Math.abs(dEnd.x - dStart.x)).toBeCloseTo(layer.dotRadius, 5);
          expect(dEnd.y).toBeCloseTo(dStart.y, 5);
        }

        // A geometry checks from actual recorded Canvas path commands
        expect(aLegs.commands.map((c: RecordedPathCmd) => c.type)).toEqual(['moveTo', 'lineTo', 'lineTo']);
        expect(aCrossbar.commands.map((c: RecordedPathCmd) => c.type)).toEqual(['moveTo', 'lineTo']);
        const aLeftFoot = aLegs.commands[0];
        const aApex = aLegs.commands[1];
        const aRightFoot = aLegs.commands[2];
        const aBarLeft = aCrossbar.commands[0];
        const aBarRight = aCrossbar.commands[1];

        const aHalfBase = aApex.x - aLeftFoot.x;
        const aTotalHeight = aLeftFoot.y - aApex.y;
        const aLegLen = Math.hypot(aHalfBase, aTotalHeight);
        const aSinTheta = aHalfBase / aLegLen;
        const aCosTheta = aTotalHeight / aLegLen;
        const aHalfStroke = aLegs.lineWidth * 0.5;
        const aHorizLegHalf = aHalfStroke / aCosTheta;
        const aMiterTipY = aApex.y - aHalfStroke / aSinTheta;
        const aInnerApexY = aApex.y + aHalfStroke / aSinTheta;
        const aBarTopY = aBarLeft.y - aCrossbar.lineWidth * 0.5;
        const aBarBottomY = aBarLeft.y + aCrossbar.lineWidth * 0.5;

        // Miter apex stays strictly inside canvas with >= 6 * scale edge margin
        expect(aMiterTipY, `${layer.name} A miter apex Y`).toBeGreaterThanOrEqual(6 * scale);
        // Open upper triangular counter of A
        expect(aBarTopY - aInnerApexY, `${layer.name} A upper counter height`).toBeGreaterThan(25 * scale);
        const tAtBarTop = (aBarTopY - aApex.y) / aTotalHeight;
        const aUpperCounterWidth = 2 * (aHalfBase * tAtBarTop - aHorizLegHalf);
        expect(aUpperCounterWidth, `${layer.name} A upper counter width`).toBeGreaterThan(20 * scale);
        // Crossbar joins legs cleanly without protruding outside outer leg edges
        const tAtBarCenter = (aBarLeft.y - aApex.y) / aTotalHeight;
        const aLegCenterHalfAtBar = aHalfBase * tAtBarCenter;
        const aBarHalfSpan = (aBarRight.x - aBarLeft.x) * 0.5;
        expect(aBarHalfSpan).toBeGreaterThan(aLegCenterHalfAtBar - aHorizLegHalf);
        expect(aBarHalfSpan).toBeLessThan(aLegCenterHalfAtBar + aHorizLegHalf);
        // Open lower section of A below crossbar
        expect(aLeftFoot.y - aBarBottomY, `${layer.name} A lower opening height`).toBeGreaterThan(25 * scale);
        expect((aRightFoot.x - aLeftFoot.x) - 2 * aHorizLegHalf, `${layer.name} A lower opening width`).toBeGreaterThan(60 * scale);

        // R geometry checks from actual recorded Canvas path commands
        expect(rStemBowl.commands.map((c: RecordedPathCmd) => c.type)).toEqual(['moveTo', 'lineTo', 'lineTo', 'arc', 'lineTo']);
        expect(rLeg.commands.map((c: RecordedPathCmd) => c.type)).toEqual(['moveTo', 'lineTo']);
        const rStemTop = rStemBowl.commands[1];
        const rBowlArc = rStemBowl.commands[3];
        const rLegStart = rLeg.commands[0];
        const rLegEnd = rLeg.commands[1];
        const rHalfStroke = rStemBowl.lineWidth * 0.5;
        expect(2 * rBowlArc.r - rStemBowl.lineWidth, `${layer.name} R bowl vertical counter`).toBeGreaterThan(25 * scale);
        expect(
          (rBowlArc.x + rBowlArc.r - rHalfStroke) - (rStemTop.x + rHalfStroke),
          `${layer.name} R bowl horizontal counter`
        ).toBeGreaterThan(40 * scale);
        expect(
          (rLegStart.x - rLeg.lineWidth * 0.5) - (rStemTop.x + rHalfStroke),
          `${layer.name} R stem-to-leg separation`
        ).toBeGreaterThan(20 * scale);
        expect(rLegEnd.x).toBeGreaterThan(rLegStart.x);
        expect(rLegEnd.y).toBeGreaterThan(rLegStart.y);

        // C geometry checks from actual recorded Canvas path commands
        expect(cArcStroke.commands.map((c: RecordedPathCmd) => c.type)).toEqual(['arc']);
        const cArc = cArcStroke.commands[0];
        expect(cArc.r - cArcStroke.lineWidth * 0.5, `${layer.name} C interior radius`).toBeGreaterThan(35 * scale);
        const cMouthVerticalGap = 2 * cArc.r * Math.sin(cArc.startAngle) - cArcStroke.lineWidth * Math.cos(cArc.startAngle);
        expect(cMouthVerticalGap, `${layer.name} C right-side opening`).toBeGreaterThan(50 * scale);

        // Exact Canvas stroke bounding boxes (butt caps + miter joins) for all 6 wordmark elements
        const elementBoxes: Array<{ label: string; box: StrokeBBox }> = [
          { label: 'A', box: mergeBBox(computeCanvasStrokeBBox(aLegs), computeCanvasStrokeBBox(aCrossbar)) },
          { label: 'dot1', box: computeCanvasStrokeBBox(dot1) },
          { label: 'R', box: mergeBBox(computeCanvasStrokeBBox(rStemBowl), computeCanvasStrokeBBox(rLeg)) },
          { label: 'dot2', box: computeCanvasStrokeBBox(dot2) },
          { label: 'C', box: computeCanvasStrokeBBox(cArcStroke) },
          { label: 'dot3', box: computeCanvasStrokeBBox(dot3) },
        ];

        // Minimum edge margin >= 6 * scale on all four sides across all 6 elements (zero clipping)
        const minEdgeMargin = 6 * scale;
        for (const el of elementBoxes) {
          expect(el.box.minX, `${layer.name} ${el.label} left margin`).toBeGreaterThanOrEqual(minEdgeMargin);
          expect(logoCanvas.width - el.box.maxX, `${layer.name} ${el.label} right margin`).toBeGreaterThanOrEqual(minEdgeMargin);
          expect(el.box.minY, `${layer.name} ${el.label} top margin`).toBeGreaterThanOrEqual(minEdgeMargin);
          expect(logoCanvas.height - el.box.maxY, `${layer.name} ${el.label} bottom margin`).toBeGreaterThanOrEqual(minEdgeMargin);
          overallBox = mergeBBox(overallBox, el.box);
        }

        // Strictly ordered with zero inter-glyph intersections and >= 30 * scale horizontal clearance
        for (let i = 0; i < elementBoxes.length - 1; i++) {
          const leftEl = elementBoxes[i];
          const rightEl = elementBoxes[i + 1];
          expect(
            rightEl.box.minX - leftEl.box.maxX,
            `${layer.name} gap ${leftEl.label} -> ${rightEl.label}`
          ).toBeGreaterThanOrEqual(30 * scale);
        }
      });

      // ARC-093 overall engraving footprint: 80-84% canvas width and 78-82% canvas height
      const occupiedWidthRatio = (overallBox.maxX - overallBox.minX) / logoCanvas.width;
      const occupiedHeightRatio = (overallBox.maxY - overallBox.minY) / logoCanvas.height;
      expect(occupiedWidthRatio, `${expectedWidth}x${expectedHeight} width footprint ratio`).toBeGreaterThanOrEqual(0.80);
      expect(occupiedWidthRatio, `${expectedWidth}x${expectedHeight} width footprint ratio`).toBeLessThanOrEqual(0.84);
      expect(occupiedHeightRatio, `${expectedWidth}x${expectedHeight} height footprint ratio`).toBeGreaterThanOrEqual(0.78);
      expect(occupiedHeightRatio, `${expectedWidth}x${expectedHeight} height footprint ratio`).toBeLessThanOrEqual(0.82);

      return { overallBox, occupiedWidthRatio, occupiedHeightRatio };
    };

    const metrics1024 = verifyWordmarkCanvas(logoCanvas1024, 1024, 320);
    const metrics2048 = verifyWordmarkCanvas(logoCanvas2048, 2048, 640);

    // Proportional consistency between 1024x320 and 2048x640 instances
    expect(metrics2048.occupiedWidthRatio).toBeCloseTo(metrics1024.occupiedWidthRatio, 5);
    expect(metrics2048.occupiedHeightRatio).toBeCloseTo(metrics1024.occupiedHeightRatio, 5);
    expect(metrics2048.overallBox.minX).toBeCloseTo(metrics1024.overallBox.minX * 2, 4);
    expect(metrics2048.overallBox.maxX).toBeCloseTo(metrics1024.overallBox.maxX * 2, 4);
    expect(metrics2048.overallBox.minY).toBeCloseTo(metrics1024.overallBox.minY * 2, 4);
    expect(metrics2048.overallBox.maxY).toBeCloseTo(metrics1024.overallBox.maxY * 2, 4);

    // Verify arcCenterLogoMat is non-emissive MeshStandardMaterial with DoubleSide, NormalBlending, and calibrated ARC-090 response
    expect(mats.arcCenterLogoMat).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(mats.arcCenterLogoMat.side).toBe(THREE.DoubleSide);
    expect(mats.arcCenterLogoMat.blending).toBe(THREE.NormalBlending);
    expect(mats.arcCenterLogoMat.color.getHex()).toBe(0xffffff);
    expect(mats.arcCenterLogoMat.opacity).toBeCloseTo(0.82, 4);
    expect(mats.arcCenterLogoMat.roughness).toBeCloseTo(0.56, 4);
    expect(mats.arcCenterLogoMat.metalness).toBeCloseTo(0.16, 4);
    expect(mats.arcCenterLogoMat.envMapIntensity).toBeCloseTo(0.58, 4);
    expect(mats.arcCenterLogoMat.emissive.getHex()).toBe(0x000000);
    expect(mats.arcCenterLogoMat.emissiveIntensity).toBe(0);
    expect(mats.arcCenterLogoMat.depthWrite).toBe(false);
    expect(mats.arcCenterLogoMat.polygonOffset).toBe(true);
    expect(mats.arcCenterLogoMat.polygonOffsetFactor).toBe(-2);
    expect(mats.arcCenterLogoMat.polygonOffsetUnits).toBe(-2);

    // Verify assembled ARC-093 recessed crown engraving channel, removed nameplate, C-shaped crown bezel, support, clearances & screen-space size
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(DEFAULT_REACTOR_CAMERA.fov, 16 / 9, 0.5, 500);
    camera.position.set(...DEFAULT_REACTOR_CAMERA.position);
    camera.lookAt(...DEFAULT_REACTOR_CAMERA.target);
    const lighting = createReactorLighting(scene, 0xff1e2e);
    const geometry = buildReactorGeometry(scene, mats, lighting, 'high');
    scene.updateMatrixWorld(true);

    const chamberRoot = scene.getObjectByName('arc-central-chamber-root') as THREE.Group;
    const hudMesh = scene.getObjectByName('arc-central-hud-mesh') as THREE.Mesh;
    const hudGroup = scene.getObjectByName('arc-central-letters-logo') as THREE.Group;
    const mergedRingMesh = scene.getObjectByName('arc-merged-chamber-ringFrameMat') as THREE.Mesh;
    const mergedTitaniumMesh = scene.getObjectByName('arc-merged-chamber-brushedTitanium') as THREE.Mesh;
    const mergedAnodizedMesh = scene.getObjectByName('arc-merged-chamber-anodizedBlack') as THREE.Mesh;
    const mergedCopperMesh = scene.getObjectByName('arc-merged-chamber-copperWinding') as THREE.Mesh;
    const glassMesh = scene.getObjectByName('arc-chamber-optic-glass') as THREE.Mesh;
    const edge0TubeMesh = scene.getObjectByName('arc-inner-plasma-tube-0') as THREE.Mesh;

    expect(chamberRoot).toBeTruthy();
    expect(hudMesh).toBeTruthy();
    expect(hudGroup).toBeTruthy();
    expect(mergedRingMesh).toBeTruthy();
    expect(mergedTitaniumMesh).toBeTruthy();
    expect(mergedAnodizedMesh).toBeTruthy();
    expect(mergedCopperMesh).toBeTruthy();
    expect(glassMesh).toBeTruthy();
    expect(edge0TubeMesh).toBeTruthy();

    // 3A. Logo plane dimensions, aspect ratio, local & chamber-root placement
    const hudGeoParams = (hudMesh.geometry as THREE.PlaneGeometry).parameters;
    expect(hudGeoParams.width).toBeCloseTo(1.16, 4);
    expect(hudGeoParams.height).toBeCloseTo(0.3625, 4);
    expect(hudGeoParams.width / hudGeoParams.height).toBeCloseTo(16 / 5, 5);
    expect(hudMesh.position.x).toBeCloseTo(0, 4);
    expect(hudMesh.position.y).toBeCloseTo(1.070, 4);
    expect(hudMesh.position.z).toBeCloseTo(-0.072, 4);
    expect(hudGroup.position.z).toBeCloseTo(0.38, 4);
    expect(hudMesh.renderOrder).toBe(7);

    const invChamber = chamberRoot.matrixWorld.clone().invert();
    const hudWorldPos = new THREE.Vector3();
    hudMesh.getWorldPosition(hudWorldPos);
    const hudChamberPos = hudWorldPos.clone().applyMatrix4(invChamber);
    expect(hudChamberPos.x).toBeCloseTo(0, 4);
    expect(hudChamberPos.y).toBeCloseTo(1.070, 4);
    expect(hudChamberPos.z).toBeCloseTo(0.3080, 4);

    const planeMinX = hudChamberPos.x - hudGeoParams.width * 0.5;
    const planeMaxX = hudChamberPos.x + hudGeoParams.width * 0.5;
    const planeMinY = hudChamberPos.y - hudGeoParams.height * 0.5;
    const planeMaxY = hudChamberPos.y + hudGeoParams.height * 0.5;
    expect(planeMinX).toBeCloseTo(-0.58, 4);
    expect(planeMaxX).toBeCloseTo(0.58, 4);
    expect(planeMinY).toBeCloseTo(0.88875, 5);
    expect(planeMaxY).toBeCloseTo(1.25125, 5);

    // Helper to extract transformed triangles of a mesh in chamberRoot space
    type ChamberTri = {
      a: THREE.Vector3;
      b: THREE.Vector3;
      c: THREE.Vector3;
      normal: THREE.Vector3;
      center: THREE.Vector3;
    };
    const extractChamberTriangles = (mesh: THREE.Mesh): ChamberTri[] => {
      const matToChamber = invChamber.clone().multiply(mesh.matrixWorld);
      const pos = mesh.geometry.getAttribute('position');
      const idx = mesh.geometry.getIndex();
      const triCount = idx ? idx.count / 3 : pos.count / 3;
      const tris: ChamberTri[] = [];
      const ab = new THREE.Vector3();
      const ac = new THREE.Vector3();
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        const a = new THREE.Vector3().fromBufferAttribute(pos, i0).applyMatrix4(matToChamber);
        const b = new THREE.Vector3().fromBufferAttribute(pos, i1).applyMatrix4(matToChamber);
        const c = new THREE.Vector3().fromBufferAttribute(pos, i2).applyMatrix4(matToChamber);
        ab.subVectors(b, a);
        ac.subVectors(c, a);
        const normal = new THREE.Vector3().crossVectors(ab, ac);
        if (normal.lengthSq() <= 1e-12) continue;
        normal.normalize();
        const center = new THREE.Vector3().addVectors(a, b).add(c).multiplyScalar(1 / 3);
        tris.push({ a, b, c, normal, center });
      }
      return tris;
    };
    const computeBoxFromTris = (tris: ChamberTri[]): THREE.Box3 => {
      const box = new THREE.Box3();
      for (const tri of tris) {
        box.expandByPoint(tri.a);
        box.expandByPoint(tri.b);
        box.expandByPoint(tri.c);
      }
      return box;
    };

    // 3B. Verify removed ARC-092 crown nameplate and open C-shaped titanium crown bezel
    const ringTris = extractChamberTriangles(mergedRingMesh);
    const removedNameplateTris = ringTris.filter(
      (tri) =>
        Math.abs(tri.center.x) < 0.735 &&
        tri.center.y > 0.84 &&
        tri.center.y < 1.36 &&
        tri.center.z > 0.25
    );
    expect(removedNameplateTris.length).toBe(0);

    const titaniumTris = extractChamberTriangles(mergedTitaniumMesh);
    const crownBezelTris = titaniumTris.filter((tri) => Math.hypot(tri.center.x, tri.center.y) < 2.6);
    expect(crownBezelTris.length).toBeGreaterThan(50);
    const crownBezelBox = computeBoxFromTris(crownBezelTris);
    expect(crownBezelBox.min.x).toBeCloseTo(-2.0905, 2);
    expect(crownBezelBox.max.x).toBeCloseTo(2.0905, 2);
    expect(crownBezelBox.min.y).toBeCloseTo(-2.4139, 2);
    expect(crownBezelBox.max.y).toBeCloseTo(1.2140, 2);
    expect(crownBezelBox.min.z).toBeCloseTo(0.2360, 3);
    expect(crownBezelBox.max.z).toBeCloseTo(0.3840, 3);

    // Central recessed engraving channel must have ZERO titanium front-face triangles
    const centralChannelTitaniumTris = crownBezelTris.filter(
      (tri) =>
        Math.abs(tri.center.x) < 0.82 &&
        tri.center.y > 0.94 &&
        tri.center.y < 1.19 &&
        tri.center.z > 0.35
    );
    expect(centralChannelTitaniumTris.length).toBe(0);

    // Left and right upper crown titanium legs remain intact beyond |x| > 0.83
    const upperLeftTitaniumTris = crownBezelTris.filter(
      (tri) => tri.center.x < -0.83 && tri.center.y > 0.91 && tri.center.z > 0.35
    );
    const upperRightTitaniumTris = crownBezelTris.filter(
      (tri) => tri.center.x > 0.83 && tri.center.y > 0.91 && tri.center.z > 0.35
    );
    expect(upperLeftTitaniumTris.length).toBeGreaterThan(0);
    expect(upperRightTitaniumTris.length).toBeGreaterThan(0);

    // Verify strictly positive-Z front face normals on C-shaped crownBezelMesh (10-vertex polygon cap = 8 flat front tris, zero inverted)
    const crownFrontPosZ = crownBezelTris.filter((tri) => tri.center.z > 0.382 && tri.normal.z > 0.999);
    const crownFrontNegZ = crownBezelTris.filter((tri) => tri.center.z > 0.380 && tri.normal.z < -0.5);
    expect(crownFrontPosZ.length).toBe(8);
    expect(crownFrontNegZ.length).toBe(0);

    // 3C. Deterministic 33x17 (561-point) logo plane support raycast against exposed anodized mainBarrelMesh front face
    const raycaster = new THREE.Raycaster();
    const negZDir = new THREE.Vector3(0, 0, -1).transformDirection(chamberRoot.matrixWorld).normalize();
    const supportCols = 33;
    const supportRows = 17;
    let supportedPoints = 0;
    let unsupportedPoints = 0;
    const planeSampleWorldPoints: THREE.Vector3[] = [];
    const worldToChamberNormal = new THREE.Matrix3().getNormalMatrix(invChamber);
    for (let r = 0; r < supportRows; r++) {
      const v = r / (supportRows - 1);
      const localY = (v - 0.5) * hudGeoParams.height;
      for (let c = 0; c < supportCols; c++) {
        const u = c / (supportCols - 1);
        const localX = (u - 0.5) * hudGeoParams.width;
        const ptWorld = new THREE.Vector3(localX, localY, 0).applyMatrix4(hudMesh.matrixWorld);
        planeSampleWorldPoints.push(ptWorld);
        raycaster.set(ptWorld, negZDir);
        const hits = raycaster.intersectObject(mergedAnodizedMesh, false);
        if (hits.length === 0 || !hits[0].face) {
          unsupportedPoints++;
        } else {
          const hitChamber = hits[0].point.clone().applyMatrix4(invChamber);
          const hitNormalWorld = hits[0].face.normal.clone().transformDirection(mergedAnodizedMesh.matrixWorld);
          const hitNormalChamber = hitNormalWorld.applyMatrix3(worldToChamberNormal).normalize();
          const isFlatMainBarrel =
            Math.abs(hitChamber.z - 0.3040) < 0.001 &&
            hitNormalChamber.z > 0.999 &&
            Math.abs(hits[0].distance - 0.0040) < 0.001;
          if (isFlatMainBarrel) supportedPoints++;
          else unsupportedPoints++;
        }
      }
    }
    expect(planeSampleWorldPoints.length).toBe(561);
    expect(supportedPoints).toBe(561);
    expect(unsupportedPoints).toBe(0);

    // Exact 17x9 (153-point) raycast check: zero titanium bezel geometry overlaps the recessed logo plane footprint
    let channelTitaniumHits = 0;
    for (let r = 0; r < 9; r++) {
      const localY = (r / 8 - 0.5) * hudGeoParams.height;
      for (let c = 0; c < 17; c++) {
        const localX = (c / 16 - 0.5) * hudGeoParams.width;
        const probeFrontWorld = new THREE.Vector3(localX, localY, 0.14).applyMatrix4(hudMesh.matrixWorld);
        raycaster.set(probeFrontWorld, negZDir);
        if (raycaster.intersectObject(mergedTitaniumMesh, false).length > 0) channelTitaniumHits++;
      }
    }
    expect(channelTitaniumHits).toBe(0);

    // 3D. Crown bezel end concealment inside edge0-yoke-L/R & neighbor clearance checks on transformed scene geometry
    const yokeLTris = ringTris.filter(
      (tri) => tri.center.x < -0.735 && tri.center.x > -1.08 && tri.center.y > 0.78 && tri.center.y < 1.47 && tri.center.z > 0.20
    );
    const yokeRTris = ringTris.filter(
      (tri) => tri.center.x > 0.735 && tri.center.x < 1.08 && tri.center.y > 0.78 && tri.center.y < 1.47 && tri.center.z > 0.20
    );
    const clip12Tris = ringTris.filter(
      (tri) => Math.abs(tri.center.x) > 1.12 && Math.abs(tri.center.x) < 1.60 && tri.center.y > 0.55 && tri.center.y < 1.00 && tri.center.z > 0.30
    );
    const copperTris = extractChamberTriangles(mergedCopperMesh);
    const edge0StrapTris = copperTris.filter(
      (tri) => Math.abs(tri.center.x) > 0.80 && Math.abs(tri.center.x) < 1.00 && tri.center.y > 0.85 && tri.center.y < 1.40 && tri.center.z > 0.40
    );
    expect(yokeLTris.length).toBeGreaterThan(20);
    expect(yokeRTris.length).toBeGreaterThan(20);
    expect(clip12Tris.length).toBeGreaterThan(20);
    expect(edge0StrapTris.length).toBeGreaterThan(10);

    const yokeLBox = computeBoxFromTris(yokeLTris);
    const yokeRBox = computeBoxFromTris(yokeRTris);
    const strapRBox = computeBoxFromTris(edge0StrapTris.filter((t) => t.center.x > 0));
    const clipRBox = computeBoxFromTris(clip12Tris.filter((t) => t.center.x > 0));
    const glassBox = computeBoxFromTris(extractChamberTriangles(glassMesh));
    const edge0TubeBox = computeBoxFromTris(extractChamberTriangles(edge0TubeMesh));

    // Verify both C-shaped crown bezel ends (|x| = 0.836..0.884, y = 0.916..1.214, z = 0.236..0.384) terminate inside edge0-yoke-L/R
    expect(yokeLBox.min.y).toBeLessThan(0.916);
    expect(yokeLBox.max.y).toBeGreaterThan(1.214);
    expect(yokeLBox.min.z).toBeLessThan(0.236);
    expect(yokeLBox.max.z).toBeGreaterThan(0.384);
    expect(yokeRBox.min.y).toBeLessThan(0.916);
    expect(yokeRBox.max.y).toBeGreaterThan(1.214);
    expect(yokeRBox.min.z).toBeLessThan(0.236);
    expect(yokeRBox.max.z).toBeGreaterThan(0.384);

    const posXDir = new THREE.Vector3(1, 0, 0).transformDirection(chamberRoot.matrixWorld).normalize();
    const negXDir = new THREE.Vector3(-1, 0, 0).transformDirection(chamberRoot.matrixWorld).normalize();
    for (let s = 0; s <= 12; s++) {
      const ySlice = 0.92 + (s / 12) * (1.21 - 0.92);
      // Right yoke inner and outer walls at bezel front z = 0.38
      const rInnerOrigin = new THREE.Vector3(0, ySlice, 0.38).applyMatrix4(chamberRoot.matrixWorld);
      raycaster.set(rInnerOrigin, posXDir);
      const rInnerHits = raycaster.intersectObject(mergedRingMesh, false);
      expect(rInnerHits.length, `yokeR inner hit at y=${ySlice.toFixed(2)}`).toBeGreaterThan(0);
      const yokeRInnerX = rInnerHits[0].point.clone().applyMatrix4(invChamber).x;
      expect(yokeRInnerX).toBeLessThan(0.78);

      const rOuterOrigin = new THREE.Vector3(1.4, ySlice, 0.38).applyMatrix4(chamberRoot.matrixWorld);
      raycaster.set(rOuterOrigin, negXDir);
      const rOuterHits = raycaster.intersectObject(mergedRingMesh, false);
      expect(rOuterHits.length, `yokeR outer hit at y=${ySlice.toFixed(2)}`).toBeGreaterThan(0);
      const yokeROuterX = rOuterHits[0].point.clone().applyMatrix4(invChamber).x;
      expect(yokeROuterX).toBeGreaterThan(1.02);

      // Left yoke inner and outer walls at bezel front z = 0.38
      const lInnerOrigin = new THREE.Vector3(0, ySlice, 0.38).applyMatrix4(chamberRoot.matrixWorld);
      raycaster.set(lInnerOrigin, negXDir);
      const lInnerHits = raycaster.intersectObject(mergedRingMesh, false);
      expect(lInnerHits.length, `yokeL inner hit at y=${ySlice.toFixed(2)}`).toBeGreaterThan(0);
      const yokeLInnerX = lInnerHits[0].point.clone().applyMatrix4(invChamber).x;
      expect(yokeLInnerX).toBeGreaterThan(-0.78);

      const lOuterOrigin = new THREE.Vector3(-1.4, ySlice, 0.38).applyMatrix4(chamberRoot.matrixWorld);
      raycaster.set(lOuterOrigin, posXDir);
      const lOuterHits = raycaster.intersectObject(mergedRingMesh, false);
      expect(lOuterHits.length, `yokeL outer hit at y=${ySlice.toFixed(2)}`).toBeGreaterThan(0);
      const yokeLOuterX = lOuterHits[0].point.clone().applyMatrix4(invChamber).x;
      expect(yokeLOuterX).toBeLessThan(-1.02);
    }

    // Logo plane clearances to flanking yokes, copper straps, glassWindow, clip-1/2, edge0-tube, plasma, and arc-trench-0
    expect(planeMinX - yokeLBox.max.x).toBeGreaterThanOrEqual(0.15);
    expect(yokeRBox.min.x - planeMaxX).toBeGreaterThanOrEqual(0.15);
    expect(hudChamberPos.z).toBeLessThan(yokeRBox.max.z - 0.15);
    expect(strapRBox.min.x - planeMaxX).toBeGreaterThanOrEqual(0.25);
    expect(planeMinY - glassBox.max.y).toBeGreaterThanOrEqual(0.04);
    expect(clipRBox.min.x - planeMaxX).toBeGreaterThanOrEqual(0.55);
    expect(0.3040 - edge0TubeBox.max.z).toBeGreaterThan(0.001);
    expect(hudChamberPos.z - edge0TubeBox.max.z).toBeGreaterThan(0.005);
    expect(planeMinY).toBeGreaterThan(0.78);

    let upperTrenchMinY = Infinity;
    scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.name.startsWith('arc-merged-trenches-')) return;
      const tris = extractChamberTriangles(obj);
      for (const tri of tris) {
        for (const p of [tri.a, tri.b, tri.c]) {
          if (p.y > 1.35 && Math.abs(p.x) < 1.5) {
            upperTrenchMinY = Math.min(upperTrenchMinY, p.y);
          }
        }
      }
    });
    expect(upperTrenchMinY - planeMaxY).toBeGreaterThanOrEqual(0.65);

    // 3E. Camera occlusion check from DEFAULT_REACTOR_CAMERA across all 561 plane samples & visible glyph corners
    // Verified both in default root transform and under the runtime 1280x720 computeReactorViewportTransform()
    const opaqueOccluders: THREE.Mesh[] = [];
    scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || obj === hudMesh || !obj.visible) return;
      const matsArr = Array.isArray(obj.material) ? obj.material : [obj.material];
      const hasOpaque = matsArr.some((m) => m && !m.transparent);
      if (hasOpaque) opaqueOccluders.push(obj);
    });
    const camOrigin = new THREE.Vector3(...DEFAULT_REACTOR_CAMERA.position);
    const glyphLocalLeft = (metrics1024.overallBox.minX / 1024 - 0.5) * hudGeoParams.width;
    const glyphLocalRight = (metrics1024.overallBox.maxX / 1024 - 0.5) * hudGeoParams.width;
    const glyphLocalTop = (0.5 - metrics1024.overallBox.minY / 320) * hudGeoParams.height;
    const glyphLocalBottom = (0.5 - metrics1024.overallBox.maxY / 320) * hudGeoParams.height;
    const visibleGlyphLocalCorners = [
      new THREE.Vector3(glyphLocalLeft, glyphLocalBottom, 0),
      new THREE.Vector3(glyphLocalRight, glyphLocalBottom, 0),
      new THREE.Vector3(glyphLocalLeft, glyphLocalTop, 0),
      new THREE.Vector3(glyphLocalRight, glyphLocalTop, 0),
    ];
    const checkCameraOcclusions = (cols: number, rows: number): number => {
      const occluderBoxes = opaqueOccluders.map((mesh) => {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        return {
          mesh,
          box: mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld),
        };
      });
      const targets: THREE.Vector3[] = [];
      for (let r = 0; r < rows; r++) {
        const v = r / (rows - 1);
        const localY = (v - 0.5) * hudGeoParams.height;
        for (let c = 0; c < cols; c++) {
          const u = c / (cols - 1);
          const localX = (u - 0.5) * hudGeoParams.width;
          targets.push(new THREE.Vector3(localX, localY, 0).applyMatrix4(hudMesh.matrixWorld));
        }
      }
      for (const corner of visibleGlyphLocalCorners) {
        targets.push(corner.clone().applyMatrix4(hudMesh.matrixWorld));
      }
      let occluded = 0;
      const rayDir = new THREE.Vector3();
      for (const targetPt of targets) {
        rayDir.subVectors(targetPt, camOrigin);
        const targetDist = rayDir.length();
        rayDir.divideScalar(targetDist);
        raycaster.set(camOrigin, rayDir);
        raycaster.far = targetDist - 1e-4;
        let hitFound = false;
        for (const { mesh, box } of occluderBoxes) {
          if (!raycaster.ray.intersectsBox(box)) continue;
          if (raycaster.intersectObject(mesh, false).length > 0) {
            hitFound = true;
            break;
          }
        }
        if (hitFound) occluded++;
      }
      raycaster.far = Infinity;
      return occluded;
    };

    expect(checkCameraOcclusions(supportCols, supportRows)).toBe(0);

    const tf720Vis = computeReactorViewportTransform({
      winW: 1280,
      winH: 720,
      camZ: DEFAULT_REACTOR_CAMERA.position[2],
      fov: DEFAULT_REACTOR_CAMERA.fov,
      aspect: 1280 / 720,
      centerProp: { x: 640, y: 720 * 0.47 },
      scaleProp: 1.0,
    });
    const savedReactorPos = geometry.reactorGroup.position.clone();
    const savedReactorScale = geometry.reactorGroup.scale.clone();
    geometry.reactorGroup.position.set(tf720Vis.x, tf720Vis.y, 0);
    geometry.reactorGroup.scale.setScalar(tf720Vis.scale);
    scene.updateMatrixWorld(true);
    expect(checkCameraOcclusions(11, 5)).toBe(0);
    geometry.reactorGroup.position.copy(savedReactorPos);
    geometry.reactorGroup.scale.copy(savedReactorScale);
    scene.updateMatrixWorld(true);

    // 3F. Physical glyph scale and real screen-space projection via computeReactorViewportTransform()
    const visiblePhysicalWidth = glyphLocalRight - glyphLocalLeft;
    const visiblePhysicalHeight = glyphLocalTop - glyphLocalBottom;
    expect(visiblePhysicalWidth).toBeCloseTo(0.9572, 2);
    expect(visiblePhysicalHeight).toBeCloseTo(0.2847, 2);

    const projectVisibleGlyphPixels = (winW: number, winH: number) => {
      const projCam = new THREE.PerspectiveCamera(DEFAULT_REACTOR_CAMERA.fov, winW / winH, 0.5, 500);
      projCam.position.set(...DEFAULT_REACTOR_CAMERA.position);
      projCam.lookAt(...DEFAULT_REACTOR_CAMERA.target);
      projCam.updateMatrixWorld(true);
      projCam.updateProjectionMatrix();

      const tf = computeReactorViewportTransform({
        winW,
        winH,
        camZ: DEFAULT_REACTOR_CAMERA.position[2],
        fov: DEFAULT_REACTOR_CAMERA.fov,
        aspect: winW / winH,
        centerProp: { x: winW / 2, y: winH * 0.47 },
        scaleProp: 1.0,
      });
      const prevPos = geometry.reactorGroup.position.clone();
      const prevScale = geometry.reactorGroup.scale.clone();
      geometry.reactorGroup.position.set(tf.x, tf.y, 0);
      geometry.reactorGroup.scale.setScalar(tf.scale);
      scene.updateMatrixWorld(true);

      let minPxX = Infinity;
      let maxPxX = -Infinity;
      let minPxY = Infinity;
      let maxPxY = -Infinity;
      for (const corner of visibleGlyphLocalCorners) {
        const ndc = corner.clone().applyMatrix4(hudMesh.matrixWorld).project(projCam);
        const pxX = (ndc.x + 1) * 0.5 * winW;
        const pxY = (1 - ndc.y) * 0.5 * winH;
        minPxX = Math.min(minPxX, pxX);
        maxPxX = Math.max(maxPxX, pxX);
        minPxY = Math.min(minPxY, pxY);
        maxPxY = Math.max(maxPxY, pxY);
      }

      geometry.reactorGroup.position.copy(prevPos);
      geometry.reactorGroup.scale.copy(prevScale);
      scene.updateMatrixWorld(true);
      return { scale: tf.scale, widthPx: maxPxX - minPxX, heightPx: maxPxY - minPxY };
    };

    const proj720 = projectVisibleGlyphPixels(1280, 720);
    expect(proj720.scale).toBeCloseTo(1.10, 2);
    expect(proj720.heightPx).toBeGreaterThanOrEqual(12.0);
    expect(proj720.heightPx).toBeLessThanOrEqual(14.0);
    expect(proj720.widthPx).toBeGreaterThan(42.0);
    expect(proj720.widthPx).toBeLessThan(45.5);

    const proj1080 = projectVisibleGlyphPixels(1920, 1080);
    expect(proj1080.scale).toBeCloseTo(1.10, 2);
    expect(proj1080.heightPx).toBeGreaterThan(18.5);
    expect(proj1080.heightPx).toBeLessThan(20.5);
    expect(proj1080.widthPx).toBeGreaterThan(63.0);
    expect(proj1080.widthPx).toBeLessThan(67.5);

    const proj800 = projectVisibleGlyphPixels(1280, 800);
    expect(proj800.scale).toBeCloseTo(1.10, 2);
    expect(proj800.heightPx).toBeGreaterThan(13.5);
    expect(proj800.heightPx).toBeLessThan(15.5);
    expect(proj800.widthPx).toBeGreaterThan(46.5);
    expect(proj800.widthPx).toBeLessThan(50.5);

    let activeState = 'idle';
    let activePower = 1.0;
    const activeConfig: GraphicsConfig = { ...GRAPHICS_PRESETS.Balanced };

    const driver = createReactorStateDriver({
      scene,
      camera,
      renderer: { getContext: () => ({ isContextLost: () => false }) } as any,
      materials: mats,
      lighting,
      geometry,
      particles: {
        sparks: null,
        dustParticles: null,
        containmentLattice: null,
        dataNodes: null,
        nebulaMat: null,
        nebulaMesh: null,
      } as any,
      postfx: {
        composer: { render: () => {} },
        bloomPass: { enabled: true, strength: 0.2, radius: 0.22, threshold: 0.58 },
      } as any,
      getSettingsStore: () => ({
        reactorColorTheme: 'red',
        graphicsQuality: 'Medium',
        graphicsConfig: activeConfig,
        reactorPower: activePower,
        reactorSpeed: 1.0,
      }),
      getSystemStore: () => ({ cpuUsage: 15, ramUsage: 30 }),
      getUIStore: () => ({}),
      getReactorState: () => activeState,
      getIntensity: () => 1.0,
      getAudioTargets: () => ({ bassTarget: 0, midTarget: 0, trebleTarget: 0, currentAudioTarget: 0 }),
      getCoreCenter: () => ({ x: 640, y: 360 }),
      getCoreScale: () => 1.0,
      getEffectiveConfig: () => activeConfig,
    });

    for (let i = 0; i < 20; i++) driver.updateFrame(0.032);
    const activeLogoOpacity = mats.arcCenterLogoMat.opacity;
    expect(activeLogoOpacity).toBeGreaterThan(0);
    expect(activeLogoOpacity).toBeLessThanOrEqual(0.96);

    activeState = 'off';
    for (let i = 0; i < 8; i++) driver.updateFrame(0.05);
    const midOffOpacity = mats.arcCenterLogoMat.opacity;
    expect(midOffOpacity).toBeLessThan(activeLogoOpacity);
    expect(midOffOpacity).toBeGreaterThan(0);

    for (let i = 0; i < 80; i++) driver.updateFrame(0.05);
    expect(mats.arcCenterLogoMat.opacity).toBe(0);

    activeState = 'idle';
    activePower = 0;
    for (let i = 0; i < 80; i++) driver.updateFrame(0.05);
    expect(mats.arcCenterLogoMat.opacity).toBe(0);

    mats.dispose();
    registry.disposeAll();
  });

  it('8. ARC-060: enforces symmetric EffectComposer MSAA render targets, disposal on samples/type changes, and consistent multi-frame RenderPass readBuffer', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(24, 16 / 9, 0.5, 500);
    const caps: GpuCapabilities = {
      isWebGL2: true,
      maxTextureSize: 8192,
      maxAnisotropy: 16,
      maxSamples: 4,
      supportsHalfFloatColorBuffer: true,
      supportsDisjointTimerQuery: true,
      supportsShadows: true,
      vendor: 'NVIDIA Corporation',
      rendererName: 'ANGLE (NVIDIA GeForce RTX 4070)',
      isSoftwareGl: false,
    };

    let currentDpr = 1;
    const mockRenderer = {
      toneMapping: THREE.NoToneMapping,
      toneMappingExposure: 1.0,
      getPixelRatio: () => currentDpr,
      setPixelRatio: (dpr: number) => {
        currentDpr = dpr;
      },
      getSize: (v: THREE.Vector2) => v.set(1280, 720),
      setSize: () => {},
      getDrawingBufferSize: (v: THREE.Vector2) => v.set(1280 * currentDpr, 720 * currentDpr),
      capabilities: { isWebGL2: true, maxSamples: 4 },
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      clear: () => {},
      render: () => {},
    } as unknown as THREE.WebGLRenderer;

    const postfx = createReactorPostFX(scene, camera, mockRenderer, 1280, 720, GRAPHICS_PRESETS.Balanced, caps);
    const rt1 = postfx.composer.renderTarget1;
    const rt2 = postfx.composer.renderTarget2;

    // Initial MSAA symmetry
    expect(rt1.samples).toBe(2);
    expect(rt2.samples).toBe(2);
    expect(rt1.samples).toBe(rt2.samples);

    let rt1Disposed = 0;
    let rt2Disposed = 0;
    const origRt1Dispose = rt1.dispose.bind(rt1);
    const origRt2Dispose = rt2.dispose.bind(rt2);
    rt1.dispose = () => {
      rt1Disposed++;
      origRt1Dispose();
    };
    rt2.dispose = () => {
      rt2Disposed++;
      origRt2Dispose();
    };

    // Eco (0) -> Balanced (2) -> Cinematic (4) -> Eco (0) transitions synchronize & dispose both targets identically
    postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Eco, caps);
    expect(rt1.samples).toBe(0);
    expect(rt2.samples).toBe(0);
    expect(rt1Disposed).toBeGreaterThanOrEqual(1);
    expect(rt2Disposed).toBe(rt1Disposed);

    const afterEcoDisposed = rt1Disposed;
    postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Balanced, caps);
    expect(rt1.samples).toBe(2);
    expect(rt2.samples).toBe(2);
    expect(rt1Disposed).toBeGreaterThan(afterEcoDisposed);
    expect(rt2Disposed).toBe(rt1Disposed);

    const afterBalancedDisposed = rt1Disposed;
    postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, caps);
    expect(rt1.samples).toBe(4);
    expect(rt2.samples).toBe(4);
    expect(rt1Disposed).toBeGreaterThan(afterBalancedDisposed);
    expect(rt2Disposed).toBe(rt1Disposed);

    // Cinematic (4x) -> Eco (0x)
    const afterCinematicDisposed = rt1Disposed;
    postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Eco, caps);
    expect(rt1.samples).toBe(0);
    expect(rt2.samples).toBe(0);
    expect(rt1Disposed).toBeGreaterThan(afterCinematicDisposed);
    expect(rt2Disposed).toBe(rt1Disposed);

    // Same-resolution samples change (Cinematic at 2x -> Cinematic at 4x) disposes both targets once via explicit syncTargetsAndPasses check
    postfx.applyGraphicsConfig({ ...GRAPHICS_PRESETS.Cinematic, msaaSamples: 2 }, caps);
    const beforeSameResSamplesChange = rt1Disposed;
    postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, caps);
    expect(rt1.samples).toBe(4);
    expect(rt2.samples).toBe(4);
    expect(rt1Disposed).toBe(beforeSameResSamplesChange + 1);
    expect(rt2Disposed).toBe(beforeSameResSamplesChange + 1);

    // Same-resolution texture.type transition (HalfFloat -> UnsignedByte) disposes both targets once
    const beforeTypeChangeDisposed = rt1Disposed;
    const noHdrCaps: GpuCapabilities = { ...caps, supportsHalfFloatColorBuffer: false };
    postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, noHdrCaps);
    expect(rt1.texture.type).toBe(THREE.UnsignedByteType);
    expect(rt2.texture.type).toBe(THREE.UnsignedByteType);
    expect(rt1Disposed).toBe(beforeTypeChangeDisposed + 1);
    expect(rt2Disposed).toBe(beforeTypeChangeDisposed + 1);

    // Verify 4+ consecutive composer.render() frames under active GTAO (odd number of swap passes) and without GTAO
    const renderPass = postfx.composer.passes[0];
    const recordedReadBufferSamples: number[] = [];
    renderPass.render = (_renderer: any, _writeBuffer: any, readBuffer: THREE.WebGLRenderTarget) => {
      recordedReadBufferSamples.push(readBuffer.samples);
    };
    for (let i = 1; i < postfx.composer.passes.length; i++) {
      postfx.composer.passes[i].render = () => {};
    }

    // Active GTAO in Cinematic (targetSamples = 4, needsSwap = true on GTAO, ColorGrade, Output)
    postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, caps);
    recordedReadBufferSamples.length = 0;
    for (let frame = 0; frame < 6; frame++) {
      postfx.composer.render(0.016);
    }
    expect(recordedReadBufferSamples).toEqual([4, 4, 4, 4, 4, 4]);

    // Without GTAO (Balanced with aoMode: 'off', targetSamples = 2)
    postfx.applyGraphicsConfig({ ...GRAPHICS_PRESETS.Balanced, aoMode: 'off' }, caps);
    recordedReadBufferSamples.length = 0;
    for (let frame = 0; frame < 6; frame++) {
      postfx.composer.render(0.016);
    }
    expect(recordedReadBufferSamples).toEqual([2, 2, 2, 2, 2, 2]);

    postfx.dispose();
  });
});

