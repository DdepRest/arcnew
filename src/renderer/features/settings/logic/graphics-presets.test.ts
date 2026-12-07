import { describe, it, expect, vi } from 'vitest';
import {
  GRAPHICS_PRESETS,
  GRAPHICS_PRESET_ORDER,
  LEGACY_V10_FACTORY_PRESETS,
  SHOWCASE_CONFIG_OVERRIDE,
  cloneGraphicsConfig,
  isPresetModified,
  mapLegacyPresetName,
  detectClosestPreset,
  loadAndMigrateGraphicsStorage,
  presetToLegacyQuality,
  legacyQualityToPreset,
  GRAPHICS_STORAGE_KEYS,
  type GraphicsPreset,
} from './graphics-presets';
import {
  sanitizeConfigForCapabilities,
  queryFormatSupportedMsaaTiers,
  resolveSupportedMsaaForFormat,
  type GpuCapabilities,
} from '../../../components/reactor/modules/reactor-gpu-capabilities';
import {
  resolveEffectiveFxaa,
  mapBloomRadius,
  mapBloomThreshold,
  mapBaseBloomStrength,
} from '../../../components/reactor/modules/reactor-postfx-shaders';
import {
  buildOverridesForDegradationStep,
  createGraphicsQualityManager,
} from '../../../components/reactor/modules/reactor-quality-manager';
import * as THREE from 'three';

function createMockStorage(initial: Record<string, string> = {}): Storage {
  const map: Record<string, string> = { ...initial };
  return {
    get length() {
      return Object.keys(map).length;
    },
    clear() {
      for (const k of Object.keys(map)) delete map[k];
    },
    getItem(key: string) {
      return key in map ? map[key] : null;
    },
    key(index: number) {
      return Object.keys(map)[index] ?? null;
    },
    removeItem(key: string) {
      delete map[key];
    },
    setItem(key: string, value: string) {
      map[key] = String(value);
    },
  };
}

describe('A.R.C. 5-Preset Graphics System & ARC-067 Integrity', () => {
  it('1. exposes strictly 5 permanent presets (Eco, Balanced, HighFidelity, Cinematic, Ultra) and temporary Showcase override', () => {
    expect(GRAPHICS_PRESET_ORDER).toEqual(['Eco', 'Balanced', 'HighFidelity', 'Cinematic', 'Ultra']);
    expect(Object.keys(GRAPHICS_PRESETS).sort()).toEqual([
      'Balanced',
      'Cinematic',
      'Eco',
      'HighFidelity',
      'Ultra',
    ]);

    for (const preset of GRAPHICS_PRESET_ORDER) {
      expect(GRAPHICS_PRESETS[preset].dofEnabled).toBe(false);
    }
    expect(GRAPHICS_PRESETS.Ultra.msaaSamples).toBe(16);
    expect(SHOWCASE_CONFIG_OVERRIDE.msaaSamples).toBe(16);
    expect(SHOWCASE_CONFIG_OVERRIDE.dofEnabled).toBe(true);
    expect(Object.isFrozen(SHOWCASE_CONFIG_OVERRIDE)).toBe(true);
  });

  it('2. deterministically maps legacy preset names into 5 permanent presets', () => {
    expect(mapLegacyPresetName('Low')).toBe('Eco');
    expect(mapLegacyPresetName('Medium')).toBe('Balanced');
    expect(mapLegacyPresetName('High')).toBe('HighFidelity');
    expect(mapLegacyPresetName('High Fidelity')).toBe('HighFidelity');
    expect(mapLegacyPresetName('HighFidelity')).toBe('HighFidelity');
    expect(mapLegacyPresetName('Ultra')).toBe('Cinematic');
    expect(mapLegacyPresetName('UltraPlus')).toBe('Ultra');
    expect(mapLegacyPresetName('Custom')).toBe('Custom');
    expect(mapLegacyPresetName('Showcase')).toBeNull();
    expect(mapLegacyPresetName('garbage')).toBeNull();
  });

  it('3. migrates v9 storage deterministically to v10 and upgrades exact pre-ARC-067 v10 factory configs while preserving custom edits', () => {
    const cases: Array<[string, GraphicsPreset]> = [
      ['Low', 'Eco'],
      ['Medium', 'Balanced'],
      ['High', 'HighFidelity'],
      ['Ultra', 'Cinematic'],
      ['UltraPlus', 'Ultra'],
    ];

    for (const [legacy, expected] of cases) {
      const storage = createMockStorage({
        arc_graphics_preset_v9: legacy,
      });
      const loaded = loadAndMigrateGraphicsStorage(storage);
      expect(loaded.migratedFromLegacy).toBe(true);
      expect(loaded.preset).toBe(expected);
      expect(loaded.userSelected).toBe(true);
      expect(storage.getItem(GRAPHICS_STORAGE_KEYS.presetV10)).toBe(expected);
      expect(storage.getItem(GRAPHICS_STORAGE_KEYS.configV10)).toBeTruthy();

      const reloaded = loadAndMigrateGraphicsStorage(storage);
      expect(reloaded.migratedFromLegacy).toBe(false);
      expect(reloaded.preset).toBe(expected);
    }

    // Unmodified pre-ARC-067 v10 factory Balanced/Cinematic configs auto-upgrade to ARC-067 defaults
    const oldV10Storage = createMockStorage({
      [GRAPHICS_STORAGE_KEYS.presetV10]: 'Cinematic',
      [GRAPHICS_STORAGE_KEYS.configV10]: JSON.stringify(LEGACY_V10_FACTORY_PRESETS.Cinematic),
      [GRAPHICS_STORAGE_KEYS.userSelectedV10]: '1',
    });
    const upgradedV10 = loadAndMigrateGraphicsStorage(oldV10Storage);
    expect(upgradedV10.preset).toBe('Cinematic');
    expect(upgradedV10.config).toEqual(GRAPHICS_PRESETS.Cinematic);

    // Custom-modified v10 config is preserved intact
    const customV10 = { ...LEGACY_V10_FACTORY_PRESETS.Balanced, bloomStrength: 135 };
    const customV10Storage = createMockStorage({
      [GRAPHICS_STORAGE_KEYS.presetV10]: 'Balanced',
      [GRAPHICS_STORAGE_KEYS.configV10]: JSON.stringify(customV10),
    });
    const loadedCustomV10 = loadAndMigrateGraphicsStorage(customV10Storage);
    expect(loadedCustomV10.preset).toBe('Balanced');
    expect(loadedCustomV10.config.bloomStrength).toBe(135);
  });

  it('4. maps legacy Custom v9 config to nearest permanent preset and preserves custom normalized fields', () => {
    const lowCustomStorage = createMockStorage({
      arc_graphics_preset_v9: 'Custom',
      [GRAPHICS_STORAGE_KEYS.legacyConfigV9]: JSON.stringify({
        msaaSamples: 0,
        fxaaEnabled: false,
        targetDpr: 1.0,
        renderScale: 0.85,
        textureResolution: 256,
        pmremQuality: 'eco',
        aoMode: 'off',
        shadowQuality: 'off',
        bloomEnabled: false,
        colorBufferPrecision: 'unsignedByte',
        particleDensity: 25,
        dynamicPointLights: 'eco',
      }),
    });
    const lowMigrated = loadAndMigrateGraphicsStorage(lowCustomStorage);
    expect(lowMigrated.preset).toBe('Eco');
    expect(lowMigrated.migratedFromLegacy).toBe(true);

    const highCustomStorage = createMockStorage({
      arc_graphics_preset_v9: 'Custom',
      [GRAPHICS_STORAGE_KEYS.legacyConfigV9]: JSON.stringify({
        msaaSamples: 4,
        fxaaEnabled: true,
        targetDpr: 1.25,
        renderScale: 1.0,
        textureResolution: 1024,
        pmremQuality: 'high',
        aoMode: 'gtao',
        shadowQuality: 'soft1024',
        volumetricRays: true,
        bloomEnabled: true,
        bloomStrength: 132,
        particleDensity: 100,
        dynamicPointLights: 'full',
      }),
    });
    const highMigrated = loadAndMigrateGraphicsStorage(highCustomStorage);
    expect(['HighFidelity', 'Cinematic', 'Ultra']).toContain(highMigrated.preset);
    expect(highMigrated.config.bloomStrength).toBe(132);

    const corruptedStorage = createMockStorage({
      arc_graphics_preset_v9: 'NotARealPreset',
      [GRAPHICS_STORAGE_KEYS.legacyConfigV9]: '{broken-json',
    });
    const corruptedResult = loadAndMigrateGraphicsStorage(corruptedStorage);
    expect(corruptedResult.preset).toBe('Balanced');
    expect(corruptedResult.config).toEqual(GRAPHICS_PRESETS.Balanced);
  });

  it('5. detects manual parameter modifications and converts 5-preset enum to legacy Low/Medium/High quality bridges', () => {
    const balanced = cloneGraphicsConfig(GRAPHICS_PRESETS.Balanced);
    expect(isPresetModified('Balanced', balanced)).toBe(false);

    balanced.bloomStrength = 135;
    expect(isPresetModified('Balanced', balanced)).toBe(true);
    expect(detectClosestPreset(balanced as unknown as Record<string, unknown>)).toBe('Balanced');

    expect(presetToLegacyQuality('Eco', GRAPHICS_PRESETS.Eco)).toBe('Low');
    expect(presetToLegacyQuality('Balanced', GRAPHICS_PRESETS.Balanced)).toBe('Medium');
    expect(presetToLegacyQuality('HighFidelity', GRAPHICS_PRESETS.HighFidelity)).toBe('High');
    expect(presetToLegacyQuality('Cinematic', GRAPHICS_PRESETS.Cinematic)).toBe('High');
    expect(presetToLegacyQuality('Ultra', GRAPHICS_PRESETS.Ultra)).toBe('High');

    expect(legacyQualityToPreset('Low')).toBe('Eco');
    expect(legacyQualityToPreset('Medium')).toBe('Balanced');
    expect(legacyQualityToPreset('High')).toBe('HighFidelity');
  });

  it('6. queries format-specific MSAA strictly from getInternalformatParameter intersection without global maxSamples gating and honors manual FXAA', () => {
    const COLOR_FMT = 0x881a; // gl.RGBA16F
    const DEPTH_FMT = 0x81a6; // gl.DEPTH_COMPONENT24

    // 6a. Direct queryFormatSupportedMsaaTiers() test where global max-samples is 0 but format queries return [2, 4]
    const mockGlMaxZero = {
      RENDERBUFFER: 0x8d41,
      SAMPLES: 0x80a9,
      getInternalformatParameter: vi.fn((_target: number, internalFormat: number) => {
        if (internalFormat === COLOR_FMT || internalFormat === DEPTH_FMT) {
          return new Int32Array([4, 2]);
        }
        return new Int32Array(0);
      }),
    } as unknown as WebGL2RenderingContext;
    expect(queryFormatSupportedMsaaTiers(mockGlMaxZero, COLOR_FMT, DEPTH_FMT, 0, false)).toEqual([2, 4]);

    // 6b. Color/depth intersection test: color supports [2, 4, 8], depth supports [2, 4] -> [2, 4]
    const mockGlIntersection = {
      RENDERBUFFER: 0x8d41,
      SAMPLES: 0x80a9,
      getInternalformatParameter: vi.fn((_target: number, internalFormat: number) => {
        if (internalFormat === COLOR_FMT) return new Int32Array([8, 4, 2]);
        if (internalFormat === DEPTH_FMT) return new Int32Array([4, 2]);
        return new Int32Array(0);
      }),
    } as unknown as WebGL2RenderingContext;
    expect(queryFormatSupportedMsaaTiers(mockGlIntersection, COLOR_FMT, DEPTH_FMT, 0, false)).toEqual([2, 4]);

    // 6c. Empty results, missing API, and thrown getInternalformatParameter() calls return []
    const mockGlEmpty = {
      RENDERBUFFER: 0x8d41,
      SAMPLES: 0x80a9,
      getInternalformatParameter: vi.fn(() => new Int32Array(0)),
    } as unknown as WebGL2RenderingContext;
    expect(queryFormatSupportedMsaaTiers(mockGlEmpty, COLOR_FMT, DEPTH_FMT, 16, false)).toEqual([]);

    const mockGlThrows = {
      RENDERBUFFER: 0x8d41,
      SAMPLES: 0x80a9,
      getInternalformatParameter: vi.fn(() => {
        throw new Error('GL_INVALID_ENUM');
      }),
    } as unknown as WebGL2RenderingContext;
    expect(queryFormatSupportedMsaaTiers(mockGlThrows, COLOR_FMT, DEPTH_FMT, 16, false)).toEqual([]);
    expect(queryFormatSupportedMsaaTiers(null, COLOR_FMT, DEPTH_FMT, 16, false)).toEqual([]);

    // 6d. Resolver uses explicit format lists even when caps.maxSamples === 0
    const capsHalfFloat8xEvenIfMaxSamplesZero: GpuCapabilities = {
      isWebGL2: true,
      maxTextureSize: 8192,
      maxAnisotropy: 16,
      maxSamples: 0,
      supportedMsaaTiersHalfFloat: [0, 2, 4, 8],
      supportedMsaaTiersUnsignedByte: [0, 2, 4, 8, 16],
      supportsHalfFloatColorBuffer: true,
      supportsDisjointTimerQuery: true,
      supportsShadows: true,
      vendor: 'NVIDIA',
      rendererName: 'NVIDIA GeForce RTX 4080',
      isSoftwareGl: false,
    };

    expect(
      resolveSupportedMsaaForFormat(16, 'halfFloat', capsHalfFloat8xEvenIfMaxSamplesZero)
    ).toBe(8);
    expect(
      resolveSupportedMsaaForFormat(16, 'unsignedByte', capsHalfFloat8xEvenIfMaxSamplesZero)
    ).toBe(16);

    const sanitizedUltra = sanitizeConfigForCapabilities(
      GRAPHICS_PRESETS.Ultra,
      capsHalfFloat8xEvenIfMaxSamplesZero
    );
    expect(sanitizedUltra.msaaSamples).toBe(8);

    // Conservative fallback when format-specific lists are absent: only uses maxSamples for the default format
    const legacyCapsNoLists: GpuCapabilities = {
      isWebGL2: true,
      maxTextureSize: 8192,
      maxAnisotropy: 8,
      maxSamples: 4,
      supportsHalfFloatColorBuffer: true,
      supportsDisjointTimerQuery: false,
      supportsShadows: true,
      vendor: 'AMD',
      rendererName: 'Radeon RX',
      isSoftwareGl: false,
    };
    expect(resolveSupportedMsaaForFormat(4, 'halfFloat', legacyCapsNoLists)).toBe(4);
    expect(resolveSupportedMsaaForFormat(4, 'unsignedByte', legacyCapsNoLists)).toBe(0);

    // FXAA honors manual fxaaEnabled across MSAA 0x..16x
    for (const msaa of [0, 2, 4, 8, 16]) {
      expect(resolveEffectiveFxaa(true, msaa)).toBe(true);
      expect(resolveEffectiveFxaa(false, msaa)).toBe(false);
    }

    // Single-owner Bloom mapping helpers
    expect(mapBloomRadius(0.2)).toBeCloseTo(0.12, 4);
    expect(mapBloomRadius(0.32)).toBeCloseTo(0.152, 4);
    expect(mapBloomThreshold(0.68)).toBeCloseTo(0.68, 4);
    expect(mapBaseBloomStrength(82)).toBeCloseTo(0.1968, 4);
  });

  it('7. runs 4-step adaptive degradation, preserves Showcase Bloom/DOF, and pauses on diagnostic locks or intentional frame caps', () => {
    const highEndCaps: GpuCapabilities = {
      isWebGL2: true,
      maxTextureSize: 16384,
      maxAnisotropy: 16,
      maxSamples: 8,
      supportedMsaaTiersHalfFloat: [0, 2, 4, 8, 16],
      supportedMsaaTiersUnsignedByte: [0, 2, 4, 8, 16],
      supportsHalfFloatColorBuffer: true,
      supportsDisjointTimerQuery: true,
      supportsShadows: true,
      vendor: 'NVIDIA',
      rendererName: 'RTX 4090',
      isSoftwareGl: false,
    };

    const compileSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'compileEquirectangularShader')
      .mockImplementation(() => {});
    const fromSceneSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'fromScene')
      .mockImplementation(() => new THREE.WebGLRenderTarget(16, 16));
    const pmremDisposeSpy = vi
      .spyOn(THREE.PMREMGenerator.prototype, 'dispose')
      .mockImplementation(() => {});

    const qm = createGraphicsQualityManager({
      renderer: { compile: vi.fn() } as any,
      scene: new THREE.Scene(),
      materials: { applyPbrBundle: vi.fn(), applyGraphicsConfig: vi.fn() } as any,
      lighting: { applyGraphicsConfig: vi.fn() } as any,
      postfx: { applyGraphicsConfig: vi.fn(), setAdaptiveOverrides: vi.fn() } as any,
      textureRegistry: {
        mapRequestedResolutionToTier: (r: number) => r,
        requestTier: vi.fn(),
        updateFiltering: vi.fn(),
      } as any,
      initialConfig: GRAPHICS_PRESETS.Ultra,
      capabilities: highEndCaps,
    });

    // Showcase mode preserves its full config (DOF enabled, 16x MSAA, full Bloom) without self-sabotage
    qm.setShowcaseOverride(true);
    expect(qm.getEffectiveConfig().dofEnabled).toBe(true);
    expect(qm.getEffectiveConfig().msaaSamples).toBe(16);
    expect(qm.getEffectiveConfig().bloomStrength).toBe(SHOWCASE_CONFIG_OVERRIDE.bloomStrength);
    qm.setShowcaseOverride(false);

    // Intentional frame cap / diagnostic active pauses adaptive degradation and resets streaks
    expect(
      qm.evaluateAdaptiveFrameSample({
        fps: 25,
        threeUpdateTimeMs: 14,
        nowMs: 10000,
        autoAdjustGraphics: true,
        isDiagnosticActive: false,
        isHighComputeLoad: false,
        isEcoIdleThrottled: true,
        expectedTargetFps: 30,
        intentionalThrottleReason: 'eco_idle',
      }).changed
    ).toBe(false);
    expect(qm.getDegradationStep()).toBe(0);

    // Verify 4-step degradation ladder overrides and live evaluation across steps 1..4
    let simNow = 10000;
    for (let step = 1; step <= 4; step++) {
      for (let tick = 0; tick < 8; tick++) {
        simNow += 250;
        qm.evaluateAdaptiveFrameSample({
          fps: 45,
          threeUpdateTimeMs: 18,
          nowMs: simNow,
          autoAdjustGraphics: true,
          isDiagnosticActive: false,
          isHighComputeLoad: false,
          isEcoIdleThrottled: false,
          expectedTargetFps: 60,
          intentionalThrottleReason: 'none',
        });
      }
      expect(qm.getDegradationStep()).toBe(step);
      simNow += 3000; // advance past cooldown
    }

    // Step 1..3 keep renderScale >= 0.85, Step 4 emergency floor reaches 0.75 renderScale and 0x MSAA + FXAA
    expect(
      buildOverridesForDegradationStep(2, GRAPHICS_PRESETS.Balanced, highEndCaps).renderScale
    ).toBeGreaterThanOrEqual(0.85);
    expect(qm.getEffectiveConfig().renderScale).toBe(0.75);
    expect(qm.getEffectiveConfig().msaaSamples).toBe(0);
    expect(qm.getEffectiveConfig().fxaaEnabled).toBe(true);
    expect(qm.getEffectiveConfig().aoMode).toBe('off');
    expect(qm.getEffectiveConfig().volumetricRays).toBe(false);

    qm.dispose();
    compileSpy.mockRestore();
    fromSceneSpy.mockRestore();
    pmremDisposeSpy.mockRestore();
  });
});

