<template>
  <section id="section-graphics" class="scroll-mt-14 flex flex-col gap-6 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Система"
      title="Графика и 3D-Ядро"
      description="Профили качества 3D-сцены, режим демонстрации Showcase и тонкая настройка эффектов рендеринга."
      :statusLabel="headerStatusLabel"
      statusTone="accent"
      blockCountText="Профили · Расширенные"
      :compactOnMobile="true"
      :icon="Layers"
    >
      <template #summary>
        <SettingsSummaryStrip :items="summaryItems" />
      </template>
    </SettingsSectionHeader>

    <div class="flex flex-col gap-5 sm:gap-6">
      <SettingsGroup
        indexLabel="01"
        title="Профили качества и Showcase"
        description="Выберите постоянный профиль работы или запустите временную демонстрацию максимального качества"
        :badgeText="presetBadgeText"
      >
        <GraphicsPresetBanner />
      </SettingsGroup>

      <SettingsDisclosure
        id="graphics-advanced-disclosure"
        title="Расширенные параметры рендеринга"
        description="Сглаживание, чёткость текстур, отражения, тени, свечение и плотность частиц."
        :modified="store.isGraphicsModified"
        testId="graphics-advanced-disclosure"
      >
        <fieldset :disabled="isDiagLocked" class="p-3 sm:p-5 flex flex-col gap-4 sm:gap-5 disabled:opacity-60">
          <SettingsBlock title="Сглаживание, разрешение и адаптивность" subtitle="MSAA, FXAA, DPR, масштаб буфера и защита 60 FPS">
            <SettingsRow id="system.gfx.adaptive" data-setting-id="system.gfx.adaptive" label="Адаптивное управление производительностью" description="Автоматически снижает нагрузку при просадке ниже 55 FPS и возвращает качество при стабильных 60 FPS." data-search="адаптивное качество авто fps adaptive performance фиксированное">
              <ArcToggle v-model="store.autoAdjustGraphics" />
            </SettingsRow>
            <SettingsRow id="system.gfx.msaa" layout="adaptive" label="Аппаратное сглаживание (WebGL2 MSAA)" :description="msaaRowDescription" data-search="msaa сглаживание антиалиасинг мультисэмплинг 2x 4x 8x 16x">
              <div class="inline-flex flex-wrap gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]">
                <button
                  v-for="opt in msaaOptions"
                  :key="opt.value"
                  type="button"
                  :disabled="isDiagLocked || !isMsaaTierSelectable(opt.value)"
                  :title="msaaTierTitle(opt.value)"
                  @click="!isDiagLocked && isMsaaTierSelectable(opt.value) && store.updateGraphicsParam('msaaSamples', opt.value)"
                  class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer disabled:opacity-40 disabled:cursor-not-allowed"
                  :class="btnClass(cfg.msaaSamples === opt.value)"
                >
                  {{ opt.label }}
                </button>
              </div>
            </SettingsRow>
            <SettingsRow id="system.gfx.fxaa" label="Экранное пост-сглаживание (FXAA)" description="Проход сглаживания высококонтрастных кромок после OutputPass в пространстве sRGB." data-search="fxaa пост сглаживание шейдер блики контуры">
              <ArcToggle :modelValue="cfg.fxaaEnabled" @update:modelValue="(val: boolean) => !isDiagLocked && store.updateGraphicsParam('fxaaEnabled', val)" />
            </SettingsRow>
            <SettingsRow id="system.gfx.dpr" layout="adaptive" label="Плотность пикселей (Target DPR)" description="Базовая плотность пикселей WebGL-буфера для чёткости тонких колец и логотипа." data-search="dpr плотность пикселей четкость разрешение">
              <div class="inline-flex flex-wrap gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]">
                <button v-for="opt in dprOptions" :key="String(opt.value)" type="button" :disabled="isDiagLocked" @click="store.updateGraphicsParam('targetDpr', opt.value)" class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer" :class="btnClass(cfg.targetDpr === opt.value)">{{ opt.label }}</button>
              </div>
            </SettingsRow>
            <SettingsRow id="system.gfx.render_scale" layout="adaptive" label="Масштаб внутреннего рендера (Render Scale)" description="Множитель разрешения буфера рендера (75% — экономия fillrate, 125% — суперсэмплинг)." data-search="render scale масштаб рендера разрешение 75 85 95 100 115 125">
              <div class="inline-flex flex-wrap gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]">
                <button v-for="scale in renderScaleOptions" :key="scale" type="button" :disabled="isDiagLocked" @click="store.updateGraphicsParam('renderScale', scale)" class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer" :class="btnClass(cfg.renderScale === scale)">{{ Math.round(scale * 100) }}%</button>
              </div>
            </SettingsRow>
          </SettingsBlock>

          <SettingsBlock title="PBR-материалы, текстуры и студийный PMREM" subtitle="Разрешение процедурных карт, фильтрация и студийная карта отражений">
            <SettingsRow id="system.gfx.tex_res" layout="adaptive" label="Разрешение PBR-карт материалов" description="Детализация поверхностей титана, карбона и керамики." termTitle="PBR Resolution" data-search="текстуры pbr разрешение 256 512 1024 2048 normal roughness">
              <div class="inline-flex flex-wrap max-w-full gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]">
                <button v-for="res in texResOptions" :key="res" type="button" :disabled="isDiagLocked" @click="store.updateGraphicsParam('textureResolution', res)" class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer" :class="btnClass(cfg.textureResolution === res)">{{ res }}</button>
              </div>
            </SettingsRow>
            <SettingsRow id="system.gfx.anisotropy" layout="adaptive" label="Анизотропная фильтрация" description="Чёткость логотипа A.R.C. и металлических граней под острыми углами." termTitle="Anisotropic Filtering" data-search="анизотропная фильтрация текстур декали логотип 1x 4x 8x 16x">
              <div class="inline-flex flex-wrap max-w-full gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]">
                <button v-for="aniso in ([1, 2, 4, 8, 16] as const)" :key="aniso" type="button" :disabled="isDiagLocked" @click="store.updateGraphicsParam('anisotropy', aniso)" class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer" :class="btnClass(cfg.anisotropy === aniso)">{{ aniso }}x</button>
              </div>
            </SettingsRow>
            <SettingsRow id="system.gfx.trilinear" label="Трилинейная фильтрация мипмапов" description="Плавная фильтрация без ряби при вращении деталей." data-search="трилинейная фильтрация мипмапы trilinear mipmaps">
              <ArcToggle :modelValue="cfg.trilinearFiltering" @update:modelValue="(val: boolean) => !isDiagLocked && store.updateGraphicsParam('trilinearFiltering', val)" />
            </SettingsRow>
            <SettingsRow id="system.gfx.pmrem" layout="adaptive" label="Качество отражений окружения" description="Детализация мягких бликов на металле и стекле." termTitle="PMREM" data-search="pmrem отражения софтбокс окружение environment">
              <div class="inline-flex flex-wrap max-w-full gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]">
                <button v-for="opt in pmremOptions" :key="opt.value" type="button" :disabled="isDiagLocked" @click="store.updateGraphicsParam('pmremQuality', opt.value)" class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer" :class="btnClass(cfg.pmremQuality === opt.value)">{{ opt.label }}</button>
              </div>
            </SettingsRow>
            <SettingsRow id="system.gfx.env_intensity" layout="adaptive" label="Яркость металлических отражений" description="Интенсивность бликов на корпусе и кромках." data-search="интенсивность отражений envmap блеск металл">
              <div class="w-full sm:w-52 shrink-0">
                <ArcSlider :model-value="cfg.envMapIntensity" :min="50" :max="150" :step="5" unit="%" :disabled="isDiagLocked" :show-value="true" @update:model-value="(val: number) => !isDiagLocked && store.updateGraphicsParam('envMapIntensity', val)" />
              </div>
            </SettingsRow>
          </SettingsBlock>

          <SettingsBlock title="Освещение, тени, GTAO и пост-обработка" subtitle="Ambient Occlusion, мягкие тени, калиброванный Bloom и цветокоррекция">
            <SettingsRow id="system.gfx.ao" layout="adaptive" label="Контактное затенение" description="Мягкое затенение стыков и углублений корпуса." termTitle="Ambient Occlusion / GTAO" data-search="ao gtao ssao затенение стыки глубина">
              <div class="inline-flex flex-wrap max-w-full gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]">
                <button v-for="opt in aoOptions" :key="opt.value" type="button" :disabled="isDiagLocked" @click="store.updateGraphicsParam('aoMode', opt.value)" class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer" :class="btnClass(cfg.aoMode === opt.value)">{{ opt.label }}</button>
              </div>
            </SettingsRow>
            <SettingsRow id="system.gfx.shadows" layout="adaptive" label="Тени студийного Key-света (Shadow Map)" description="Контролируемые мягкие PCF-тени только от главного источника для читаемого рельефа." data-search="тени shadows pcf shadow map key light">
              <div class="inline-flex flex-wrap gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]">
                <button v-for="opt in shadowOptions" :key="opt.value" type="button" :disabled="isDiagLocked" @click="store.updateGraphicsParam('shadowQuality', opt.value)" class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer" :class="btnClass(cfg.shadowQuality === opt.value)">{{ opt.label }}</button>
              </div>
            </SettingsRow>
            <SettingsRow id="system.gfx.bloom" label="Оптическое свечение (Unreal Bloom Pass)" description="Калиброванный ореол вокруг плазменных трубок без засветки корпуса и логотипа." data-search="unreal bloom свечение неон ореол пост обработка">
              <ArcToggle :modelValue="cfg.bloomEnabled" @update:modelValue="(val: boolean) => !isDiagLocked && store.updateGraphicsParam('bloomEnabled', val)" />
            </SettingsRow>
            <SettingsRow id="system.gfx.bloom_strength" layout="adaptive" label="Сила и радиус свечения" description="Интенсивность и ширина ореола вокруг плазмы." termTitle="Bloom Strength / Radius" data-search="сила радиус свечения bloom strength radius">
              <div class="flex flex-col sm:flex-row gap-3 w-full sm:w-auto">
                <div class="w-full sm:w-44"><ArcSlider :model-value="cfg.bloomStrength" :min="50" :max="150" :step="5" unit="%" :disabled="isDiagLocked || !cfg.bloomEnabled" :show-value="true" @update:model-value="(val: number) => !isDiagLocked && store.updateGraphicsParam('bloomStrength', val)" /></div>
                <div class="w-full sm:w-44"><ArcSlider :model-value="cfg.bloomRadius" :min="0.2" :max="0.8" :step="0.05" :disabled="isDiagLocked || !cfg.bloomEnabled" :show-value="true" :format-value="(val: number) => val.toFixed(2)" @update:model-value="(val: number) => !isDiagLocked && store.updateGraphicsParam('bloomRadius', val)" /></div>
              </div>
            </SettingsRow>
            <SettingsRow id="system.gfx.bloom_threshold" layout="adaptive" label="Порог отсечения свечения" description="Более высокий порог подсвечивает только центр ядра, оставляя корпус чистым." termTitle="Bloom Threshold" data-search="порог bloom threshold засветка">
              <div class="w-full sm:w-52 shrink-0">
                <ArcSlider :model-value="cfg.bloomThreshold" :min="0.35" :max="0.85" :step="0.02" :disabled="isDiagLocked || !cfg.bloomEnabled" :show-value="true" :format-value="(val: number) => val.toFixed(2)" @update:model-value="(val: number) => !isDiagLocked && store.updateGraphicsParam('bloomThreshold', val)" />
              </div>
            </SettingsRow>
            <SettingsRow id="system.gfx.volumetric" layout="adaptive" label="Объёмные лучи и цветокоррекция" description="Тонкие лучи за корпусом реактора, мягкий контраст и виньетка." data-search="лучи volumetric цветокоррекция color grading виньетка">
              <div class="flex flex-wrap items-center gap-4">
                <label class="inline-flex items-center gap-2 text-xs text-[var(--arc-text-secondary)]">
                  <span>Лучи</span>
                  <ArcToggle :modelValue="cfg.volumetricRays" @update:modelValue="(val: boolean) => !isDiagLocked && store.updateGraphicsParam('volumetricRays', val)" />
                </label>
                <label class="inline-flex items-center gap-2 text-xs text-[var(--arc-text-secondary)]">
                  <span>Грейдинг</span>
                  <ArcToggle :modelValue="cfg.colorGrading" @update:modelValue="(val: boolean) => !isDiagLocked && store.updateGraphicsParam('colorGrading', val)" />
                </label>
              </div>
            </SettingsRow>
            <SettingsRow id="system.gfx.color_buffer" layout="adaptive" label="Точность цветового буфера" description="16-bit HDR убирает полосы в тёмных градиентах (при поддержке GPU)." termTitle="HDR Framebuffer" data-search="halffloat hdr глубина цвета 16 bit 8 bit буфер">
              <div class="inline-flex flex-wrap max-w-full gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]">
                <button v-for="opt in bufferOptions" :key="opt.value" type="button" :disabled="isDiagLocked" @click="store.updateGraphicsParam('colorBufferPrecision', opt.value)" class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer" :class="btnClass(cfg.colorBufferPrecision === opt.value)">{{ opt.label }}</button>
              </div>
            </SettingsRow>
            <SettingsRow id="system.gfx.point_lights" layout="adaptive" label="Динамическое освещение" description="Количество динамических источников света ядра и периметра." data-search="точечный свет point lights освещение контур">
              <div class="inline-flex flex-wrap max-w-full gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]">
                <button v-for="opt in lightOptions" :key="opt.value" type="button" :disabled="isDiagLocked" @click="store.updateGraphicsParam('dynamicPointLights', opt.value)" class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer" :class="btnClass(cfg.dynamicPointLights === opt.value)">{{ opt.label }}</button>
              </div>
            </SettingsRow>
          </SettingsBlock>

          <SettingsBlock title="Шейдеры, физика и частицы" subtitle="GLSL-плазма, гармоники, пружинная инерция и энергетическое поле">
            <SettingsRow id="system.gfx.glsl_plasma" layout="adaptive" label="GLSL-шейдер плазмы и сферические гармоники" description="Детализированный шейдер вихря и микро-колебания кристаллической решётки." data-search="glsl шейдер плазма френель гармоники">
              <div class="flex flex-wrap items-center gap-4">
                <label class="inline-flex items-center gap-2 text-xs text-[var(--arc-text-secondary)]">
                  <span>Плазма</span>
                  <ArcToggle :modelValue="cfg.glslPlasmaShader" @update:modelValue="(val: boolean) => !isDiagLocked && store.updateGraphicsParam('glslPlasmaShader', val)" />
                </label>
                <label class="inline-flex items-center gap-2 text-xs text-[var(--arc-text-secondary)]">
                  <span>Гармоники</span>
                  <ArcToggle :modelValue="cfg.sphericalHarmonics" @update:modelValue="(val: boolean) => !isDiagLocked && store.updateGraphicsParam('sphericalHarmonics', val)" />
                </label>
              </div>
            </SettingsRow>
            <SettingsRow id="system.gfx.spring_physics" layout="adaptive" label="Инерция колец, импульсы и 3-полосный аудио-спектр" description="Пружинно-демпферная динамика диафрагмы, ударные волны и аудио-реакция 3 сторон." data-search="пружинная физика ударные волны shockwaves аудио спектр">
              <div class="flex flex-wrap items-center gap-4">
                <label class="inline-flex items-center gap-2 text-xs text-[var(--arc-text-secondary)]">
                  <span>Инерция</span>
                  <ArcToggle :modelValue="cfg.springPhysics" @update:modelValue="(val: boolean) => !isDiagLocked && store.updateGraphicsParam('springPhysics', val)" />
                </label>
                <label class="inline-flex items-center gap-2 text-xs text-[var(--arc-text-secondary)]">
                  <span>Импульсы</span>
                  <ArcToggle :modelValue="cfg.shockwavesEnabled" @update:modelValue="(val: boolean) => !isDiagLocked && store.updateGraphicsParam('shockwavesEnabled', val)" />
                </label>
                <label class="inline-flex items-center gap-2 text-xs text-[var(--arc-text-secondary)]">
                  <span>Аудио 3-band</span>
                  <ArcToggle :modelValue="cfg.spatialAudioBands" @update:modelValue="(val: boolean) => !isDiagLocked && store.updateGraphicsParam('spatialAudioBands', val)" />
                </label>
              </div>
            </SettingsRow>
            <SettingsRow id="system.gfx.particles" layout="adaptive" label="Плотность частиц, искр и квантовой пыли" description="Доля активных частиц вокруг реактора (0% — отключено, 100% — полный объём)." data-search="плотность частиц искры пыль particles">
              <div class="inline-flex flex-wrap gap-1 bg-[var(--arc-input)] p-1 rounded-[12px] border border-[var(--arc-hairline)]">
                <button v-for="opt in particleOptions" :key="opt.value" type="button" :disabled="isDiagLocked" @click="store.updateGraphicsParam('particleDensity', opt.value)" class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-[8px] text-xs font-mono transition cursor-pointer" :class="btnClass(cfg.particleDensity === opt.value)">{{ opt.label }}</button>
              </div>
            </SettingsRow>
          </SettingsBlock>
        </fieldset>
      </SettingsDisclosure>
    </div>
  </section>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { useSettingsStore } from '../../../stores/settings.store';
import { GRAPHICS_PRESET_META } from '../../../logic/graphics-presets';
import { activeDiagnosticLockOwner } from '../../../logic/diagnostic-execution-lock';
import SettingsSectionHeader from '../../SettingsSectionHeader.vue';
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsSummaryStrip, { type SummaryStripItem } from '../../primitives/SettingsSummaryStrip.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import SettingsDisclosure from '../../primitives/SettingsDisclosure.vue';
import ArcToggle from '../../../../../components/ui/ArcToggle.vue';
import ArcSlider from '../../../../../components/ui/ArcSlider.vue';
import GraphicsPresetBanner from './GraphicsPresetBanner.vue';
import { Layers } from 'lucide-vue-next';

const store = useSettingsStore();
const cfg = computed(() => store.graphicsConfig);
const isDiagLocked = computed(() => activeDiagnosticLockOwner.value !== null);

const activeMeta = computed(() => GRAPHICS_PRESET_META[store.graphicsPreset] || GRAPHICS_PRESET_META.Balanced);
const presetBadgeText = computed(() => (store.isGraphicsModified ? `${activeMeta.value.code} · Изменён` : activeMeta.value.code));
const headerStatusLabel = computed(() =>
  store.showcaseActive ? 'SHOWCASE АКТИВЕН' : `ПРОФИЛЬ: ${presetBadgeText.value}`
);

const summaryItems = computed<SummaryStripItem[]>(() => {
  const rt = store.adaptiveRuntimeState;
  const effScale = rt.capabilitiesReady ? rt.effectiveRenderScale : cfg.value.renderScale;
  const effMsaa = rt.capabilitiesReady ? rt.effectiveMsaaSamples : cfg.value.msaaSamples;
  const effFxaa = rt.capabilitiesReady ? rt.effectiveFxaaEnabled : cfg.value.fxaaEnabled;
  const aaVal =
    effMsaa > 0 && effFxaa
      ? `MSAA ${effMsaa}x + FXAA`
      : effMsaa > 0
        ? `MSAA ${effMsaa}x`
        : effFxaa
          ? 'FXAA'
          : 'Выкл';
  return [
    { label: 'Профиль рендера', value: activeMeta.value.code, valueKind: 'code', tone: 'accent', detail: `Масштаб ${Math.round(effScale * 100)}% · Tex ${cfg.value.textureResolution}` },
    { label: 'Сглаживание', value: aaVal, valueKind: effMsaa > 0 || effFxaa ? 'code' : 'prose', tone: effMsaa > 0 || effFxaa ? 'accent' : 'off', detail: rt.capabilitiesReady ? `Запрошено: ${cfg.value.msaaSamples}x` : 'Определение GPU…' },
    { label: 'Освещение и AO', value: cfg.value.aoMode === 'gtao' ? 'GTAO' : cfg.value.aoMode === 'light' ? 'Light AO' : 'AO Выкл', valueKind: cfg.value.aoMode !== 'off' ? 'code' : 'prose', tone: cfg.value.aoMode !== 'off' ? 'default' : 'off', detail: `Тени: ${cfg.value.shadowQuality} · ${cfg.value.colorBufferPrecision === 'halfFloat' ? 'HDR' : '8-bit'}` },
    { label: 'Адаптивность', value: store.autoAdjustGraphics ? (rt.degradationStep > 0 ? `Ступень ${rt.degradationStep}/4` : 'Авто 60 FPS') : 'Фикс.', valueKind: store.autoAdjustGraphics && rt.degradationStep > 0 ? 'metric' : 'prose', tone: store.autoAdjustGraphics ? 'ok' : 'default', detail: `Частицы ${cfg.value.particleDensity}%` },
  ];
});

const msaaRowDescription = computed(() => {
  const rt = store.adaptiveRuntimeState;
  if (!rt.capabilitiesReady) {
    return 'Определение возможностей GPU… Аппаратные ступени MSAA (2x–16x) станут доступны после инициализации WebGL2.';
  }
  const maxTier = rt.maxMsaaSamples ?? 0;
  return `Мультисэмплинг цвета и глубины во фреймбуфере EffectComposer (поддержка активного формата GPU: до ${maxTier}x, эффективно: ${rt.effectiveMsaaSamples}x).`;
});

function isMsaaTierSelectable(tier: 0 | 2 | 4 | 8 | 16): boolean {
  if (tier === 0) return true;
  const rt = store.adaptiveRuntimeState;
  if (!rt.capabilitiesReady || !Array.isArray(rt.supportedMsaaTiers)) return false;
  return rt.supportedMsaaTiers.includes(tier);
}

function msaaTierTitle(tier: 0 | 2 | 4 | 8 | 16): string {
  if (tier === 0) return 'Отключить аппаратный MSAA';
  const rt = store.adaptiveRuntimeState;
  if (!rt.capabilitiesReady) return 'Определение возможностей GPU…';
  if (!isMsaaTierSelectable(tier)) return `MSAA ${tier}x не поддерживается текущим форматом буфера GPU`;
  return `MSAA ${tier}x`;
}

const btnClass = (active: boolean) =>
  active
    ? 'bg-[var(--arc-selected)] text-[var(--accent)] border border-[rgba(var(--accent-rgb),0.4)] font-semibold'
    : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent';

const msaaOptions = [
  { value: 0 as const, label: 'Выкл' },
  { value: 2 as const, label: '2x' },
  { value: 4 as const, label: '4x' },
  { value: 8 as const, label: '8x' },
  { value: 16 as const, label: '16x' },
];
const dprOptions = [{ value: 1.0 as const, label: '1.0x' }, { value: 1.15 as const, label: '1.15x' }, { value: 1.25 as const, label: '1.25x' }, { value: 'auto' as const, label: 'Авто' }];
const renderScaleOptions = [0.75, 0.85, 0.95, 1.0, 1.15, 1.25] as const;
const texResOptions = [256, 512, 1024, 2048] as const;
const pmremOptions = [{ value: 'eco' as const, label: 'Эко' }, { value: 'standard' as const, label: 'Стандарт' }, { value: 'high' as const, label: 'Высокий' }];
const aoOptions = [{ value: 'off' as const, label: 'Выкл' }, { value: 'light' as const, label: 'Light' }, { value: 'gtao' as const, label: 'GTAO' }];
const shadowOptions = [{ value: 'off' as const, label: 'Выкл' }, { value: 'contact' as const, label: 'Контактные' }, { value: 'soft1024' as const, label: 'Soft 1024' }, { value: 'soft2048' as const, label: 'Soft 2048' }];
const bufferOptions = [{ value: 'halfFloat' as const, label: '16-bit HDR' }, { value: 'unsignedByte' as const, label: '8-bit' }];
const lightOptions = [{ value: 'eco' as const, label: 'Эко' }, { value: 'standard' as const, label: 'Стандарт' }, { value: 'full' as const, label: 'Полный' }];
const particleOptions = [{ value: 0 as const, label: 'Выкл' }, { value: 25 as const, label: '25%' }, { value: 50 as const, label: '50%' }, { value: 60 as const, label: '60%' }, { value: 100 as const, label: '100%' }];
</script>
