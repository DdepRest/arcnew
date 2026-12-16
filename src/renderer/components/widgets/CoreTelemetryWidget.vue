<template>
  <ArcHudWidget :status="coreStatus" :status-title="coreStatusTitle">
    <div class="flex flex-col gap-2 py-0.5 select-none font-mono">
      <!-- Top Row: Hero FPS Metric & Live Frame Timing / Uptime -->
      <div class="flex items-center justify-between gap-2">
        <div class="flex flex-col">
          <div class="flex items-baseline gap-1.5">
            <span class="text-[26px] font-semibold leading-none text-white tracking-tight">
              {{ fpsValue !== null ? Math.round(fpsValue) : '—' }}
            </span>
            <span class="text-[11px] text-[var(--arc-text-hint)] leading-none"> fps</span>
          </div>
          <div class="flex items-center gap-1.5 mt-1.5">
            <span
              class="w-1.5 h-1.5 rounded-full shrink-0"
              :style="{ backgroundColor: 'var(--status-' + coreStatus + ')' }"
            ></span>
            <span class="text-[10px] text-[var(--arc-text-hint)] uppercase tracking-wider font-sans">
              {{ coreStatusTitle }}
            </span>
          </div>
        </div>

        <div class="flex flex-col items-end justify-center">
          <div class="flex items-baseline gap-1 text-[var(--arc-text-hint)]">
            <span class="text-[10px] uppercase tracking-wider">КАДР</span>
            <span class="text-[13px] font-semibold text-white font-mono">{{ frameTimeValue }}</span>
            <span class="text-[10px] text-[var(--arc-text-hint)]">ms</span>
          </div>
          <span class="text-[10px] text-[var(--arc-text-hint)] font-mono mt-1 tracking-tight">
            {{ uptimeFormatted }}
          </span>
        </div>
      </div>

      <!-- Monitoring Channels: 4-Channel Sparklines in 2x2 Grid (CPU, RAM, GPU, LLM) -->
      <div class="w-full grid grid-cols-2 gap-1.5 pt-2 border-t border-[var(--arc-hairline)]">
        <!-- CPU Channel -->
        <div class="flex flex-col gap-1 p-1.5 rounded-lg bg-[var(--arc-plane)] border border-[var(--arc-hairline)]">
          <div class="flex items-center justify-between px-0.5">
            <span class="text-[10px] uppercase text-[var(--arc-text-hint)] font-semibold">CPU</span>
            <div class="flex items-baseline gap-1">
              <span v-if="cpuTemp !== null" class="text-[10px] text-[var(--arc-text-hint)]">{{ cpuTemp }}°</span>
              <span class="text-[12px] font-semibold text-white leading-none">
                {{ cpuPercent !== null ? `${Math.round(cpuPercent)}%` : '—' }}
              </span>
            </div>
          </div>
          <div class="relative w-full h-5 overflow-hidden rounded">
            <svg class="w-full h-full overflow-visible" viewBox="0 0 100 20" preserveAspectRatio="none">
              <defs>
                <linearGradient id="cpu-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.25" />
                  <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.0" />
                </linearGradient>
              </defs>
              <line x1="0" y1="10" x2="100" y2="10" stroke="rgba(255,255,255,0.05)" stroke-dasharray="2,2" stroke-width="1" />
              <path v-if="cpuPath.area" :d="cpuPath.area" fill="url(#cpu-grad)" />
              <path v-if="cpuPath.line" :d="cpuPath.line" fill="none" stroke="var(--accent)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
              <circle v-if="cpuPath.lastPoint" :cx="cpuPath.lastPoint.x" :cy="cpuPath.lastPoint.y" r="2" fill="var(--accent)" />
            </svg>
          </div>
        </div>

        <!-- RAM Channel -->
        <div class="flex flex-col gap-1 p-1.5 rounded-lg bg-[var(--arc-plane)] border border-[var(--arc-hairline)]">
          <div class="flex items-center justify-between px-0.5">
            <span class="text-[10px] uppercase text-[var(--arc-text-hint)] font-semibold">RAM</span>
            <div class="flex items-baseline gap-1">
              <span class="text-[10px] text-[var(--arc-text-hint)]">{{ ramDetail }}</span>
              <span class="text-[12px] font-semibold text-white leading-none">
                {{ ramPercent !== null ? `${Math.round(ramPercent)}%` : '—' }}
              </span>
            </div>
          </div>
          <div class="relative w-full h-5 overflow-hidden rounded">
            <svg class="w-full h-full overflow-visible" viewBox="0 0 100 20" preserveAspectRatio="none">
              <defs>
                <linearGradient id="ram-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="var(--arc-text-primary)" stop-opacity="0.20" />
                  <stop offset="100%" stop-color="var(--arc-text-primary)" stop-opacity="0.0" />
                </linearGradient>
              </defs>
              <line x1="0" y1="10" x2="100" y2="10" stroke="rgba(255,255,255,0.05)" stroke-dasharray="2,2" stroke-width="1" />
              <path v-if="ramPath.area" :d="ramPath.area" fill="url(#ram-grad)" />
              <path v-if="ramPath.line" :d="ramPath.line" fill="none" stroke="var(--arc-text-primary)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
              <circle v-if="ramPath.lastPoint" :cx="ramPath.lastPoint.x" :cy="ramPath.lastPoint.y" r="2" fill="var(--arc-text-primary)" />
            </svg>
          </div>
        </div>

        <!-- GPU / VRAM Channel -->
        <div class="flex flex-col gap-1 p-1.5 rounded-lg bg-[var(--arc-plane)] border border-[var(--arc-hairline)]">
          <div class="flex items-center justify-between px-0.5">
            <span class="text-[10px] uppercase text-[var(--arc-text-hint)] font-semibold">GPU</span>
            <div class="flex items-baseline gap-1">
              <span v-if="gpuTemp !== null" class="text-[10px] text-[var(--arc-text-hint)]">{{ gpuTemp }}°</span>
              <span class="text-[12px] font-semibold text-white leading-none">
                {{ gpuPercent !== null ? `${Math.round(gpuPercent)}%` : '—' }}
              </span>
            </div>
          </div>
          <div class="relative w-full h-5 overflow-hidden rounded">
            <svg class="w-full h-full overflow-visible" viewBox="0 0 100 20" preserveAspectRatio="none">
              <defs>
                <linearGradient id="gpu-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="var(--status-ok)" stop-opacity="0.20" />
                  <stop offset="100%" stop-color="var(--status-ok)" stop-opacity="0.0" />
                </linearGradient>
              </defs>
              <line x1="0" y1="10" x2="100" y2="10" stroke="rgba(255,255,255,0.05)" stroke-dasharray="2,2" stroke-width="1" />
              <path v-if="gpuPath.area" :d="gpuPath.area" fill="url(#gpu-grad)" />
              <path v-if="gpuPath.line" :d="gpuPath.line" fill="none" stroke="var(--status-ok)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
              <circle v-if="gpuPath.lastPoint" :cx="gpuPath.lastPoint.x" :cy="gpuPath.lastPoint.y" r="2" fill="var(--status-ok)" />
            </svg>
          </div>
        </div>

        <!-- Local Model Latency Channel -->
        <div class="flex flex-col gap-1 p-1.5 rounded-lg bg-[var(--arc-plane)] border border-[var(--arc-hairline)]">
          <div class="flex items-center justify-between px-0.5">
            <span class="text-[10px] uppercase text-[var(--arc-text-hint)] font-semibold">LLM</span>
            <div class="flex items-baseline gap-1">
              <span class="text-[12px] font-semibold text-white leading-none">
                {{ ttftValue !== null ? `${ttftValue}ms` : '—' }}
              </span>
            </div>
          </div>
          <div class="relative w-full h-5 overflow-hidden rounded">
            <svg class="w-full h-full overflow-visible" viewBox="0 0 100 20" preserveAspectRatio="none">
              <defs>
                <linearGradient id="llm-grad" x1="0" y1="0" x2="0" y2="1">
                  <stop offset="0%" stop-color="var(--accent)" stop-opacity="0.30" />
                  <stop offset="100%" stop-color="var(--accent)" stop-opacity="0.0" />
                </linearGradient>
              </defs>
              <line x1="0" y1="10" x2="100" y2="10" stroke="rgba(255,255,255,0.05)" stroke-dasharray="2,2" stroke-width="1" />
              <path v-if="latencyPath.area" :d="latencyPath.area" fill="url(#llm-grad)" />
              <path v-if="latencyPath.line" :d="latencyPath.line" fill="none" stroke="var(--accent)" stroke-width="1.5" stroke-linecap="round" stroke-linejoin="round" />
              <circle v-if="latencyPath.lastPoint" :cx="latencyPath.lastPoint.x" :cy="latencyPath.lastPoint.y" r="2" fill="var(--accent)" />
            </svg>
          </div>
        </div>
      </div>

      <!-- Technical Local Model Telemetry Readouts Bar: Clean 2x2 Grid -->
      <div class="w-full grid grid-cols-2 gap-x-3 gap-y-1 px-2.5 py-1.5 rounded-lg bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-[10px] font-mono text-[var(--arc-text-hint)]">
        <div class="flex items-center justify-between">
          <span class="uppercase tracking-wider">TTFT:</span>
          <span class="text-white font-semibold tabular-nums">{{ ttftValue !== null ? `${ttftValue} ms` : '—' }}</span>
        </div>
        <div class="flex items-center justify-between">
          <span class="uppercase tracking-wider">ПОТОК:</span>
          <span class="text-white font-semibold tabular-nums">{{ tokensPerSecValue !== null ? `${tokensPerSecValue} t/s` : '—' }}</span>
        </div>
        <div class="flex items-center justify-between">
          <span class="uppercase tracking-wider">СРЕДН:</span>
          <span class="text-white font-semibold tabular-nums">{{ avgDurationValue !== null ? `${avgDurationValue} ms` : '—' }}</span>
        </div>
        <div class="flex items-center justify-between">
          <span class="uppercase tracking-wider">VRAM:</span>
          <span class="text-white font-semibold tabular-nums">{{ vramDetail }}</span>
        </div>
      </div>
    </div>
  </ArcHudWidget>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import ArcHudWidget from './ArcHudWidget.vue';
import { useSystemStore } from '../../stores/system.store';
import { useUIStore } from '../../stores/ui.store';
import { useEcoStore } from '../../stores/eco.store';

const systemStore = useSystemStore();
const uiStore = useUIStore();
const ecoStore = useEcoStore();

const cpuPercent = computed<number | null>(() => systemStore.metrics.cpuLoad ?? uiStore.profilerStats.cpuLoad ?? null);
const ramPercent = computed<number | null>(() => systemStore.metrics.memoryUsage ?? uiStore.profilerStats.ramLoad ?? null);
const gpuPercent = computed<number | null>(() => systemStore.metrics.gpuLoad ?? uiStore.profilerStats.gpuLoad ?? null);
const fpsValue = computed<number | null>(() => uiStore.profilerStats.fps ?? null);

const ttftValue = computed<number | null>(() => systemStore.metrics.modelLatency?.ttftMs ?? null);
const tokensPerSecValue = computed<number | null>(() => systemStore.metrics.modelLatency?.tokensPerSec ?? null);
const avgDurationValue = computed<number | null>(() => systemStore.metrics.modelLatency?.avgDurationMs ?? null);

const cpuTemp = computed<number | null>(() => {
  const m = systemStore.metrics;
  if (typeof m?.cpuTemperature === 'number' && m.cpuTemperature > 0) return Math.round(m.cpuTemperature);
  if (typeof m?.temperature === 'number' && m.temperature > 0) return Math.round(m.temperature);
  return null;
});

const gpuTemp = computed<number | null>(() => {
  const m = systemStore.metrics;
  return typeof m?.gpuTemperature === 'number' && m.gpuTemperature > 0 ? Math.round(m.gpuTemperature) : null;
});

const frameTimeValue = computed(() => {
  const ft = uiStore.profilerStats.frameTime;
  return typeof ft === 'number' && ft > 0 ? ft.toFixed(1) : '—';
});

const uptimeFormatted = computed(() => {
  const s = systemStore.metrics.uptime;
  if (typeof s !== 'number' || !Number.isFinite(s) || s < 0) return 'аптайм —';
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  if (h > 0) return `аптайм ${h}ч ${m}м`;
  if (m > 0) return `аптайм ${m}м`;
  return 'аптайм <1м';
});

const ramDetail = computed(() => {
  const m = systemStore.metrics;
  return typeof m?.memoryUsedMb === 'number' && m.memoryUsedMb > 0 ? `${(m.memoryUsedMb / 1024).toFixed(1)}G` : '—';
});

const vramDetail = computed(() => {
  const m = systemStore.metrics;
  if (typeof m?.vramUsedMb === 'number' && m.vramUsedMb >= 0 && typeof m?.vramTotalMb === 'number' && m.vramTotalMb > 0) {
    return `${(m.vramUsedMb / 1024).toFixed(1)}G/${(m.vramTotalMb / 1024).toFixed(1)}G`;
  }
  return '—';
});

const coreStatus = computed<'ok' | 'warn' | 'err'>(() => {
  const fps = fpsValue.value;
  const cpu = cpuPercent.value;
  const ram = ramPercent.value;
  if ((cpu !== null && cpu >= 95) || (ram !== null && ram >= 95) || (fps !== null && fps < 28)) return 'err';
  if ((cpu !== null && cpu >= 80) || (ram !== null && ram >= 80) || (fps !== null && fps < 48)) return 'warn';
  return 'ok';
});

const coreStatusTitle = computed(() => {
  const fps = fpsValue.value;
  if (coreStatus.value === 'err') return fps !== null && fps < 28 ? 'Критическая просадка' : 'Критическая нагрузка';
  if (coreStatus.value === 'warn') return fps !== null && fps < 48 ? 'Просадка кадров' : 'Повышенная нагрузка';
  if (fps === null && cpuPercent.value === null) return 'Ожидание телеметрии';
  return 'Ядро стабильно';
});

const MAX_SAMPLES = 20;
const cpuHistory = ref<number[]>([]);
const ramHistory = ref<number[]>([]);
const gpuHistory = ref<number[]>([]);
const latencyHistory = ref<number[]>([]);

let updateInterval: ReturnType<typeof setInterval> | null = null;

const pushSample = (arrRef: typeof cpuHistory, val: number) => {
  const next = [...arrRef.value, val];
  arrRef.value = next.length > MAX_SAMPLES ? next.slice(next.length - MAX_SAMPLES) : next;
};

const recordSample = () => {
  if (ecoStore.isEcoActive) return;
  if (cpuPercent.value !== null) pushSample(cpuHistory, Math.max(2, Math.min(100, Math.round(cpuPercent.value))));
  if (ramPercent.value !== null) pushSample(ramHistory, Math.max(2, Math.min(100, Math.round(ramPercent.value))));
  if (gpuPercent.value !== null) pushSample(gpuHistory, Math.max(2, Math.min(100, Math.round(gpuPercent.value))));
  if (ttftValue.value !== null) pushSample(latencyHistory, Math.max(5, Math.min(95, Math.round((ttftValue.value / 350) * 100))));
};

onMounted(() => {
  recordSample();
  updateInterval = setInterval(recordSample, 1500);
});

onUnmounted(() => {
  if (updateInterval) { clearInterval(updateInterval); updateInterval = null; }
});

function calculatePath(points: number[], width: number, height: number, pad = 2) {
  if (!points || points.length < 2) {
    return { line: '', area: '', lastPoint: null as { x: number; y: number } | null };
  }
  const len = points.length;
  const usableH = height - pad * 2;
  const coords = points.map((val, idx) => ({
    x: Number(((idx / (len - 1)) * width).toFixed(1)),
    y: Number((height - pad - (Math.max(0, Math.min(100, val)) / 100) * usableH).toFixed(1)),
  }));
  let line = `M ${coords[0].x} ${coords[0].y}`;
  for (let i = 1; i < coords.length; i++) {
    const cx = (coords[i - 1].x + coords[i].x) / 2;
    line += ` C ${cx} ${coords[i - 1].y}, ${cx} ${coords[i].y}, ${coords[i].x} ${coords[i].y}`;
  }
  return { line, area: `${line} L ${width} ${height} L 0 ${height} Z`, lastPoint: coords[coords.length - 1] };
}

const cpuPath = computed(() => calculatePath(cpuHistory.value, 100, 20, 2));
const ramPath = computed(() => calculatePath(ramHistory.value, 100, 20, 2));
const gpuPath = computed(() => calculatePath(gpuHistory.value, 100, 20, 2));
const latencyPath = computed(() => calculatePath(latencyHistory.value, 100, 20, 2));
</script>
