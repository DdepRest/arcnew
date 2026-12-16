import { GRAPHICS_PRESET_META, type GraphicsPreset } from './graphics-presets';
import { nearestRankPercentile } from '../../../components/reactor/modules/reactor-runtime-profiler-metrics';

export type DiagnosticStageMode = 'auto' | 1 | 2 | 3 | 4;
export type BenchmarkTabMode = 'presets' | 'subsystems';
export type BenchmarkedPresetId = GraphicsPreset;

export interface StageMeasurement {
  stage: 1 | 2 | 3 | 4;
  name: string;
  configSummary: string;
  avgFps: number | null;
  minFps: number | null;
  frameTimeMs: number | null;
  p95FrameTimeMs: number | null;
  p99FrameTimeMs: number | null;
  threeUpdateTimeMs: number | null;
  cpuUpdateMs?: number | null;
  cpuSubmitMs?: number | null;
  gpuTimeMs?: number | null;
  drawCalls: number | null;
  particleCount: number | null;
  cpuPercent: number | null;
  gpuPercent: number | null;
  samplesCount: number;
  twoDLinesEnabled: boolean;
  perimeterPointLightsVisible: boolean;
  particleTierMode: 'legacy-88' | '3tier-204';
}

export interface PresetMeasurement {
  preset: BenchmarkedPresetId;
  labelRu: string;
  configSummary: string;
  avgFps: number | null;
  minFps: number | null;
  frameTimeMs: number | null;
  p95FrameTimeMs: number | null;
  p99FrameTimeMs: number | null;
  threeUpdateTimeMs: number | null;
  cpuUpdateMs?: number | null;
  cpuSubmitMs?: number | null;
  gpuTimeMs?: number | null;
  drawCalls: number | null;
  particleCount: number | null;
  cpuPercent: number | null;
  gpuPercent: number | null;
  samplesCount: number;
}

export interface DiagnosticSweepDeltas {
  fps2vs1: number | null;
  ms2vs1: number | null;
  fps3vs2: number | null;
  ms3vs2: number | null;
  fps4vs3: number | null;
  ms4vs3: number | null;
}

export interface DiagnosticSweepReport {
  timestamp: string;
  benchmarkMode: BenchmarkTabMode;
  activeMode: DiagnosticStageMode;
  activePreset: GraphicsPreset;
  recommendedPreset: BenchmarkedPresetId | null;
  presetVerdict: string;
  presets: Record<BenchmarkedPresetId, PresetMeasurement>;
  stages: Record<1 | 2 | 3 | 4, StageMeasurement>;
  deltas: DiagnosticSweepDeltas;
  bottleneckVerdict: string;
  appliedProfile: {
    legacy2dStreams: boolean;
    perimeterPointLights: boolean;
    threeTierParticles: boolean;
    summary: string;
  };
}

export interface RawSample {
  fps: number | null;
  frameTime: number | null;
  threeUpdateTime: number | null;
  drawCalls: number | null;
  particleCount: number | null;
  cpu: number | null;
  gpu: number | null;
  cpuUpdateMs?: number | null;
  cpuSubmitMs?: number | null;
  gpuTimeMs?: number | null;
  frameTimeP95?: number | null;
  frameTimeP99?: number | null;
}

export function createInitialStages(): Record<1 | 2 | 3 | 4, StageMeasurement> {
  return {
    1: { stage: 1, name: 'Замер 1 · Baseline', configSummary: '2D RAF ВКЛ · Полный свет · 88 частиц', avgFps: null, minFps: null, frameTimeMs: null, p95FrameTimeMs: null, p99FrameTimeMs: null, threeUpdateTimeMs: null, cpuUpdateMs: null, cpuSubmitMs: null, gpuTimeMs: null, drawCalls: null, particleCount: null, cpuPercent: null, gpuPercent: null, samplesCount: 0, twoDLinesEnabled: true, perimeterPointLightsVisible: true, particleTierMode: 'legacy-88' },
    2: { stage: 2, name: 'Замер 2 · No-2D-Lines', configSummary: '2D RAF ВЫКЛ · Полный свет · 88 частиц', avgFps: null, minFps: null, frameTimeMs: null, p95FrameTimeMs: null, p99FrameTimeMs: null, threeUpdateTimeMs: null, cpuUpdateMs: null, cpuSubmitMs: null, gpuTimeMs: null, drawCalls: null, particleCount: null, cpuPercent: null, gpuPercent: null, samplesCount: 0, twoDLinesEnabled: false, perimeterPointLightsVisible: true, particleTierMode: 'legacy-88' },
    3: { stage: 3, name: 'Замер 3 · No-PointLight', configSummary: '2D RAF ВЫКЛ · Core Light · 88 частиц', avgFps: null, minFps: null, frameTimeMs: null, p95FrameTimeMs: null, p99FrameTimeMs: null, threeUpdateTimeMs: null, cpuUpdateMs: null, cpuSubmitMs: null, gpuTimeMs: null, drawCalls: null, particleCount: null, cpuPercent: null, gpuPercent: null, samplesCount: 0, twoDLinesEnabled: false, perimeterPointLightsVisible: false, particleTierMode: 'legacy-88' },
    4: { stage: 4, name: 'Замер 4 · Particle-Load', configSummary: '2D RAF ВЫКЛ · Core Light · 204 частицы (3 слоя)', avgFps: null, minFps: null, frameTimeMs: null, p95FrameTimeMs: null, p99FrameTimeMs: null, threeUpdateTimeMs: null, cpuUpdateMs: null, cpuSubmitMs: null, gpuTimeMs: null, drawCalls: null, particleCount: null, cpuPercent: null, gpuPercent: null, samplesCount: 0, twoDLinesEnabled: false, perimeterPointLightsVisible: false, particleTierMode: '3tier-204' },
  };
}

export function createInitialPresets(): Record<BenchmarkedPresetId, PresetMeasurement> {
  const mk = (preset: BenchmarkedPresetId, configSummary: string): PresetMeasurement => ({
    preset,
    labelRu: GRAPHICS_PRESET_META[preset].titleRu,
    configSummary,
    avgFps: null, minFps: null, frameTimeMs: null, p95FrameTimeMs: null, p99FrameTimeMs: null,
    threeUpdateTimeMs: null, cpuUpdateMs: null, cpuSubmitMs: null, gpuTimeMs: null,
    drawCalls: null, particleCount: null, cpuPercent: null, gpuPercent: null, samplesCount: 0,
  });
  return {
    Eco: mk('Eco', 'FXAA · Scale 85% · Tex 512 · AO Выкл · Частицы 25%'),
    Balanced: mk('Balanced', 'MSAA 2x · Scale 100% · Tex 1024 · Light AO · HDR'),
    HighFidelity: mk('HighFidelity', 'MSAA 4x · DPR 1.15x · Tex 1024 · GTAO · Тени 1024'),
    Cinematic: mk('Cinematic', 'MSAA 8x · DPR 1.25x · Tex 2048 · GTAO · Полный свет'),
    Ultra: mk('Ultra', 'MSAA 16x · Scale 115% · Tex 2048 · Тени 2048 · Bloom 1.0x'),
  };
}

const finiteNums = (vals: Array<number | null | undefined>): number[] =>
  vals.filter((v): v is number => typeof v === 'number' && Number.isFinite(v));

export function summarizeBottleneckBuffer(buf: RawSample[]) {
  const fpsVals = finiteNums(buf.map((x) => x.fps));
  const frameVals = finiteNums(buf.map((x) => x.frameTime));
  const threeVals = finiteNums(buf.map((x) => x.threeUpdateTime));
  const cpuUpdVals = finiteNums(buf.map((x) => x.cpuUpdateMs));
  const cpuSubVals = finiteNums(buf.map((x) => x.cpuSubmitMs));
  const gpuVals = finiteNums(buf.map((x) => x.gpuTimeMs));
  const drawVals = finiteNums(buf.map((x) => x.drawCalls));
  const partVals = finiteNums(buf.map((x) => x.particleCount));
  const cpuLoadVals = finiteNums(buf.map((x) => x.cpu));
  const gpuLoadVals = finiteNums(buf.map((x) => x.gpu));

  const avgFps = fpsVals.length > 0 ? Math.round(fpsVals.reduce((a, b) => a + b, 0) / fpsVals.length) : null;
  const minFps = fpsVals.length > 0 ? Math.round(Math.min(...fpsVals)) : null;
  const frameTimeMs = frameVals.length > 0 ? Number((frameVals.reduce((a, b) => a + b, 0) / frameVals.length).toFixed(1)) : null;

  const sortedMs = [...frameVals].sort((a, b) => a - b);
  const lastP95 = buf[buf.length - 1]?.frameTimeP95;
  const lastP99 = buf[buf.length - 1]?.frameTimeP99;
  const p95Raw = typeof lastP95 === 'number' && Number.isFinite(lastP95) ? lastP95 : nearestRankPercentile(sortedMs, 0.95, 120);
  const p99Raw = typeof lastP99 === 'number' && Number.isFinite(lastP99) ? lastP99 : nearestRankPercentile(sortedMs, 0.99, 300);

  return {
    avgFps,
    minFps,
    frameTimeMs,
    p95FrameTimeMs: p95Raw !== null ? Number(p95Raw.toFixed(1)) : null,
    p99FrameTimeMs: p99Raw !== null ? Number(p99Raw.toFixed(1)) : null,
    threeUpdateTimeMs: threeVals.length > 0 ? Number((threeVals.reduce((a, b) => a + b, 0) / threeVals.length).toFixed(1)) : null,
    cpuUpdateMs: cpuUpdVals.length > 0 ? Number((cpuUpdVals.reduce((a, b) => a + b, 0) / cpuUpdVals.length).toFixed(2)) : null,
    cpuSubmitMs: cpuSubVals.length > 0 ? Number((cpuSubVals.reduce((a, b) => a + b, 0) / cpuSubVals.length).toFixed(2)) : null,
    gpuTimeMs: gpuVals.length > 0 ? Number((gpuVals.reduce((a, b) => a + b, 0) / gpuVals.length).toFixed(2)) : null,
    drawCalls: drawVals.length > 0 ? Math.round(drawVals[drawVals.length - 1]) : null,
    particleCount: partVals.length > 0 ? Math.round(partVals[partVals.length - 1]) : null,
    cpuPercent: cpuLoadVals.length > 0 ? Math.round(cpuLoadVals.reduce((a, b) => a + b, 0) / cpuLoadVals.length) : null,
    gpuPercent: gpuLoadVals.length > 0 ? Math.round(gpuLoadVals.reduce((a, b) => a + b, 0) / gpuLoadVals.length) : null,
    samplesCount: buf.length,
  };
}

const diffInt = (a: number | null, b: number | null): number | null =>
  a !== null && b !== null ? Math.round(a - b) : null;
const diffMs = (a: number | null, b: number | null): number | null =>
  a !== null && b !== null ? Number((a - b).toFixed(1)) : null;

export function computeBottleneckDeltas(s: Record<1 | 2 | 3 | 4, StageMeasurement>): DiagnosticSweepDeltas {
  return {
    fps2vs1: diffInt(s[2].avgFps, s[1].avgFps),
    ms2vs1: diffMs(s[2].frameTimeMs, s[1].frameTimeMs),
    fps3vs2: diffInt(s[3].avgFps, s[2].avgFps),
    ms3vs2: diffMs(s[3].frameTimeMs, s[2].frameTimeMs),
    fps4vs3: diffInt(s[4].avgFps, s[3].avgFps),
    ms4vs3: diffMs(s[4].frameTimeMs, s[3].frameTimeMs),
  };
}

export function chooseRecommendedPreset(p: Record<BenchmarkedPresetId, PresetMeasurement>) {
  const ready = (Object.values(p) as PresetMeasurement[]).filter(
    (x) => x.samplesCount > 0 && x.avgFps !== null && x.minFps !== null
  );
  if (ready.length === 0) {
    return { recommendedPreset: null as BenchmarkedPresetId | null, presetVerdict: 'Замеры профилей графики не выполнялись.' };
  }
  const tiers: Array<{ id: BenchmarkedPresetId; minAvg: number; minFloor: number; note: string }> = [
    { id: 'Ultra', minAvg: 57, minFloor: 48, note: 'с максимальным качеством.' },
    { id: 'Cinematic', minAvg: 55, minFloor: 45, note: 'с полным кинематографичным конвейером.' },
    { id: 'HighFidelity', minAvg: 52, minFloor: 42, note: 'высокого качества.' },
    { id: 'Balanced', minAvg: 45, minFloor: 36, note: 'оптимальный повседневный профиль.' },
  ];
  for (const t of tiers) {
    const item = p[t.id];
    if (item && item.avgFps !== null && item.minFps !== null && item.avgFps >= t.minAvg && item.minFps >= t.minFloor) {
      return {
        recommendedPreset: t.id,
        presetVerdict: `Рекомендуемый профиль: «${item.labelRu}» — ${item.avgFps} FPS (${item.frameTimeMs ?? '—'} ms) ${t.note}`,
      };
    }
  }
  const eco = p.Eco;
  if (eco && eco.samplesCount > 0 && eco.avgFps !== null) {
    return {
      recommendedPreset: 'Eco' as BenchmarkedPresetId,
      presetVerdict: `Приоритет плавности для текущей GPU: выбран профиль «${eco.labelRu}» (${eco.avgFps} FPS / ${eco.frameTimeMs ?? '—'} ms).`,
    };
  }
  const best = [...ready].sort((a, b) => (b.avgFps ?? 0) - (a.avgFps ?? 0))[0];
  return {
    recommendedPreset: best.preset,
    presetVerdict: `Лучший измеренный профиль: «${best.labelRu}» (${best.avgFps} FPS / ${best.frameTimeMs ?? '—'} ms).`,
  };
}

export function resolveVerdictAndOptimalProfile(s: Record<1 | 2 | 3 | 4, StageMeasurement>) {
  const d = computeBottleneckDeltas(s);
  const measured = [s[1], s[2], s[3], s[4]].every((st) => st.samplesCount > 0 && st.avgFps !== null);
  if (!measured) {
    return {
      keepAllLights: false,
      bottleneckVerdict: 'Диагностика узлов рендера не выполнялась.',
      appliedProfile: { legacy2dStreams: false, perimeterPointLights: false, threeTierParticles: true, summary: 'Замеры не выполнялись' },
    };
  }
  const keepAllLights = (s[2].avgFps ?? 0) >= 58 && (d.fps3vs2 ?? 0) < 3 && Math.abs(d.ms3vs2 ?? 0) < 1.8;
  const bottleneckVerdict =
    (d.fps2vs1 ?? 0) >= (d.fps3vs2 ?? 0) && (d.fps2vs1 ?? 0) > 0
      ? `Основное узкое место — композитор 2D-canvas (+${d.fps2vs1} FPS / ${d.ms2vs1} ms на Шаге 2); отключение 9 PointLight даёт ещё +${d.fps3vs2} FPS (${d.ms3vs2} ms). Трехслойное поле частиц: ${s[4].avgFps ?? '—'} FPS.`
      : `Вклад разгрузки 9 PointLight: ${d.fps3vs2} FPS (${d.ms3vs2} ms на Шаге 3), отключение 2D RAF: ${d.fps2vs1} FPS. Трехслойное поле частиц: ${s[4].avgFps ?? '—'} FPS.`;
  const summary = keepAllLights
    ? 'Авто-профиль: 2D-canvas ВЫКЛ · Все 12 PointLight ВКЛ · 3 слоя частиц (204 шт.)'
    : 'Авто-профиль: 2D-canvas ВЫКЛ · 9 периферийных PointLight скрыты (visible=false, emissive +0.12) · 3 слоя частиц';
  return {
    keepAllLights,
    bottleneckVerdict,
    appliedProfile: { legacy2dStreams: false, perimeterPointLights: keepAllLights, threeTierParticles: true, summary },
  };
}
