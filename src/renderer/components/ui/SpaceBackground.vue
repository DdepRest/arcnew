<template>
  <div class="space-background" :class="stageTierClass" :style="stageCenterStyle">
    <!-- Recessed Chamber Depth Well (full-viewport radial layer centered at coreCenter) -->
    <div class="space-chamber-depth absolute inset-0 pointer-events-none"></div>

    <!-- Restrained Accent Ambient Spill (bounded ellipse, scaled by settingsStore.reactorPower) -->
    <div
      class="space-accent-spill absolute inset-0 pointer-events-none"
      :style="{ opacity: spillOpacity }"
    ></div>

    <!-- Subtle Lower Grounding Falloff (non-Eco only, anchors Reactor above bottom dock) -->
    <div
      v-if="!isEcoStage"
      class="space-lower-grounding absolute inset-0 pointer-events-none"
      :style="{ opacity: spillOpacity }"
    ></div>

    <!-- Adaptive Elliptically Masked Micro-Grid (mask applied strictly on full-viewport inset:0 wrapper) -->
    <div class="space-grid-mask absolute inset-0 overflow-hidden pointer-events-none">
      <div v-if="!isEcoStage" class="space-grid-fine absolute inset-[-50%] transform-gpu"></div>
      <div class="space-grid-major absolute inset-[-50%] transform-gpu"></div>
    </div>

    <!-- Quiet Peripheral Rail & Dock Continuity Bridge (non-Eco only) -->
    <div v-if="!isEcoStage" class="space-rail-bridge absolute inset-0 pointer-events-none"></div>

    <!-- Edge Vignette (full-viewport falloff to var(--arc-well)) -->
    <div class="space-vignette absolute inset-0 pointer-events-none"></div>

    <!-- Optional Legacy 2D Data Stream Canvas (disabled by default to prevent dual-canvas compositor bottleneck over WebGL Reactor) -->
    <canvas
      v-if="enableLegacy2dStreams"
      ref="canvas"
      class="absolute inset-0 w-full h-full opacity-60 pointer-events-none"
    ></canvas>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted, watch, nextTick } from 'vue';
import { useSettingsStore } from '../../features/settings/stores/settings.store';
import { useUIStore } from '../../stores/ui.store';
import { useEcoStore } from '../../stores/eco.store';
import { getActiveDiagnosticFlags } from '../../features/settings/composables/useRenderBottleneckDiag';

const props = defineProps<{
  coreCenter?: { x: number; y: number };
}>();

const canvas = ref<HTMLCanvasElement | null>(null);
const settingsStore = useSettingsStore();
const uiStore = useUIStore();
const ecoStore = useEcoStore();

const MAX_POWER_SPILL_MULTIPLIER = 1.15;

const isEcoStage = computed(() => {
  return Boolean(ecoStore.isEcoActive) || settingsStore.graphicsPreset === 'Eco';
});

const stageTierClass = computed(() => {
  if (isEcoStage.value) return 'stage-tier-eco';
  if (settingsStore.graphicsPreset === 'Cinematic' || settingsStore.graphicsPreset === 'Ultra') {
    return 'stage-tier-cinematic';
  }
  return 'stage-tier-balanced';
});

const stageCenterStyle = computed<Record<string, string>>(() => {
  const cx = props.coreCenter?.x;
  const cy = props.coreCenter?.y;
  return {
    '--stage-cx': typeof cx === 'number' && Number.isFinite(cx) ? `${cx}px` : '50%',
    '--stage-cy': typeof cy === 'number' && Number.isFinite(cy) ? `${cy}px` : '47%',
  };
});

// Matches reactor-state-driver.ts shutdown threshold (reactorPower <= 0.001) without contract changes
const spillOpacity = computed(() => {
  const power = Number(settingsStore.reactorPower);
  if (!Number.isFinite(power) || power <= 0.001) return 0;
  return Math.min(MAX_POWER_SPILL_MULTIPLIER, Math.max(0, power)) / MAX_POWER_SPILL_MULTIPLIER;
});

// Active during Diagnostic Stage 1 (Baseline) or when explicitly enabled in graphicsConfig; disabled in Stages 2-4 and Auto
const enableLegacy2dStreams = computed(() => {
  const diag = getActiveDiagnosticFlags();
  if (diag.overrideActive) return diag.enable2dStreams;
  return Boolean((settingsStore.graphicsConfig as any)?.legacy2dBackgroundStreams);
});

let cleanupCanvasLoop: (() => void) | null = null;

function mount2dStreamLoop() {
  if (cleanupCanvasLoop) {
    cleanupCanvasLoop();
    cleanupCanvasLoop = null;
  }
  if (!enableLegacy2dStreams.value || !canvas.value) return;

  const ctx = canvas.value.getContext('2d', { alpha: false, preserveDrawingBuffer: false });
  if (!ctx) return;

  const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
  let width = window.innerWidth;
  let height = window.innerHeight;
  canvas.value.width = width * dpr;
  canvas.value.height = height * dpr;
  ctx.scale(dpr, dpr);
  ctx.fillStyle = '#000000';
  ctx.fillRect(0, 0, width, height);

  const particles: Array<{x: number, y: number, z: number, length: number, speed: number, angle: number, life: number}> = [];
  const pCount = 30;

  for (let i = 0; i < pCount; i++) {
    particles.push(createParticle(width, height));
  }

  function createParticle(w: number, h: number) {
    const angle = (Math.random() > 0.5 ? 1 : -1) * (Math.PI / 4);
    return {
      x: Math.random() * w,
      y: Math.random() * h,
      z: Math.random() * 0.5 + 0.1,
      length: Math.random() * 40 + 10,
      speed: Math.random() * 2 + 0.5,
      angle,
      life: Math.random() * 100
    };
  }

  let raf: number | null = null;
  let lastTime = 0;
  const targetFps = 15;
  let dirtyRect = { x: 0, y: 0, width: canvas.value.width, height: canvas.value.height };

  const checkShouldRun = () => {
    return enableLegacy2dStreams.value &&
           typeof document !== 'undefined' && 
           document.visibilityState === 'visible' && 
           ecoStore.isWindowFocused && 
           !ecoStore.isHidden && 
           ecoStore.currentEcoState !== 'idle';
  };

  const stopAnimation = () => {
    if (raf !== null) {
      cancelAnimationFrame(raf);
      raf = null;
    }
  };

  const disposeAndClear = () => {
    stopAnimation();
    if (ctx) {
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);
      dirtyRect = { x: 0, y: 0, width, height };
    }
  };

  const startAnimation = () => {
    if (raf === null && checkShouldRun()) {
      lastTime = performance.now();
      raf = requestAnimationFrame(draw);
    }
  };

  const draw = (currentTime: number = performance.now()) => {
    if (!checkShouldRun()) {
      stopAnimation();
      return;
    }

    raf = requestAnimationFrame(draw);

    const fps = uiStore.isCanvasActive ? 15 : targetFps;
    const interval = 1000 / fps;
    const elapsed = currentTime - lastTime;
    if (elapsed < interval) return;

    lastTime = currentTime - (elapsed % interval);

    const padding = 2;
    ctx.fillStyle = '#000000';
    ctx.fillRect(
      Math.max(0, dirtyRect.x - padding), 
      Math.max(0, dirtyRect.y - padding), 
      Math.min(width, dirtyRect.width + padding * 2), 
      Math.min(height, dirtyRect.height + padding * 2)
    );
    
    let minX = width, minY = height, maxX = 0, maxY = 0;

    ctx.beginPath();
    ctx.lineWidth = 1;
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.1)';

    particles.forEach((p, idx) => {
      p.x += Math.cos(p.angle) * p.speed * p.z;
      p.y += Math.sin(p.angle) * p.speed * p.z;
      p.life -= 1;
      
      if (p.x > width + p.length || p.x < -p.length || p.y > height + p.length || p.y < -p.length || p.life <= 0) {
        particles[idx] = createParticle(width, height);
      }
      
      const x1 = p.x;
      const y1 = p.y;
      const x2 = p.x - Math.cos(p.angle) * p.length;
      const y2 = p.y - Math.sin(p.angle) * p.length;

      ctx.moveTo(x1, y1);
      ctx.lineTo(x2, y2);

      minX = Math.min(minX, x1, x2);
      minY = Math.min(minY, y1, y2);
      maxX = Math.max(maxX, x1, x2);
      maxY = Math.max(maxY, y1, y2);
    });
    ctx.stroke();

    dirtyRect = {
      x: minX,
      y: minY,
      width: maxX - minX,
      height: maxY - minY
    };
  };

  startAnimation();

  const handleResize = () => {
    if (canvas.value) {
      const dpr = Math.min(window.devicePixelRatio || 1, 1.5);
      width = window.innerWidth;
      height = window.innerHeight;
      canvas.value.width = width * dpr;
      canvas.value.height = height * dpr;
      ctx.scale(dpr, dpr);
      ctx.fillStyle = '#000000';
      ctx.fillRect(0, 0, width, height);
    }
  };

  const handleVisChange = () => {
    if (checkShouldRun()) startAnimation();
    else disposeAndClear();
  };

  window.addEventListener('resize', handleResize);
  window.addEventListener('blur', disposeAndClear);
  window.addEventListener('focus', startAnimation);
  document.addEventListener('visibilitychange', handleVisChange);

  const unwatchEco = watch(() => [ecoStore.currentEcoState, ecoStore.isWindowFocused], () => {
    if (checkShouldRun()) startAnimation();
    else disposeAndClear();
  });

  cleanupCanvasLoop = () => {
    disposeAndClear();
    unwatchEco();
    window.removeEventListener('resize', handleResize);
    window.removeEventListener('blur', disposeAndClear);
    window.removeEventListener('focus', startAnimation);
    document.removeEventListener('visibilitychange', handleVisChange);
  };
}

watch(enableLegacy2dStreams, async (enabled) => {
  if (enabled) {
    await nextTick();
    mount2dStreamLoop();
  } else if (cleanupCanvasLoop) {
    cleanupCanvasLoop();
    cleanupCanvasLoop = null;
  }
});

onMounted(() => {
  if (enableLegacy2dStreams.value) {
    mount2dStreamLoop();
  }
});

onUnmounted(() => {
  if (cleanupCanvasLoop) {
    cleanupCanvasLoop();
    cleanupCanvasLoop = null;
  }
});
</script>

<style scoped>
.space-background {
  position: absolute; inset: 0; z-index: 0;
  background-color: var(--arc-well);
  pointer-events: none; overflow: hidden;
  --chamber-rx: min(56vw, 58vh); --chamber-ry: min(54vh, 660px);
  --grid-rx: min(46vw, 44vh); --grid-ry: min(41vh, 520px);
  --spill-rx: min(48vw, 46vh); --spill-ry: min(44vh, 560px);
  --chamber-core: color-mix(in srgb, var(--arc-block) 72%, var(--arc-plane));
  /* Peak alphas scaled by 1.15 so default reactorPower = 1.0 yields exact 0.038 / 0.060 / 0.080 */
  --spill-peak: 0.069; --spill-mid: 0.028; --ground-peak: 0.0253;
  --grid-fine-alpha: 0.038; --grid-major-alpha: 0.072;
  --grid-mask-0: 0.95; --grid-mask-52: 0.68; --grid-mask-84: 0.24;
  --vignette-start: 52%; --vignette-opacity: 0.86;
}

@media (min-width: 768px) {
  .space-background {
    --chamber-rx: max(0px, min(58vh, calc(50% - 280px), 740px));
    --grid-rx: max(0px, min(46vh, calc(50% - 344px), 620px));
    --grid-ry: min(41vh, 560px);
    --spill-rx: max(0px, min(48vh, calc(50% - 336px), 640px));
    --spill-ry: min(44vh, 600px);
  }
}

.stage-tier-eco {
  --spill-peak: 0.0437; --spill-mid: 0.017; --ground-peak: 0;
  --grid-major-alpha: 0.055;
  --grid-mask-0: 0.85; --grid-mask-52: 0.52; --grid-mask-84: 0.16;
  --vignette-start: 48%; --vignette-opacity: 0.88;
}
.stage-tier-cinematic {
  --chamber-core: color-mix(in srgb, var(--arc-block) 84%, var(--arc-plane));
  --spill-peak: 0.092; --spill-mid: 0.038; --ground-peak: 0.0345;
  --grid-fine-alpha: 0.046; --grid-major-alpha: 0.088;
  --grid-mask-0: 1.00; --grid-mask-52: 0.74; --grid-mask-84: 0.28;
  --vignette-start: 56%; --vignette-opacity: 0.84;
}

.space-chamber-depth {
  background: radial-gradient(ellipse var(--chamber-rx) var(--chamber-ry) at var(--stage-cx) var(--stage-cy), var(--chamber-core) 0%, var(--arc-plane) 32%, var(--arc-frame) 64%, var(--arc-well) 100%);
}
.space-accent-spill {
  background: radial-gradient(ellipse var(--spill-rx) var(--spill-ry) at var(--stage-cx) var(--stage-cy), rgba(var(--accent-rgb), var(--spill-peak)) 0%, rgba(var(--accent-rgb), var(--spill-mid)) 42%, transparent 100%);
  transition: opacity 700ms ease;
}
.space-lower-grounding {
  background: radial-gradient(ellipse var(--spill-rx) min(16vh, 140px) at var(--stage-cx) calc(var(--stage-cy) + min(34vh, 320px)), rgba(var(--accent-rgb), var(--ground-peak)) 0%, transparent 100%);
  transition: opacity 700ms ease;
}
.space-grid-mask {
  --grid-mask: radial-gradient(ellipse var(--grid-rx) var(--grid-ry) at var(--stage-cx) var(--stage-cy), rgba(0, 0, 0, var(--grid-mask-0)) 0%, rgba(0, 0, 0, var(--grid-mask-52)) 52%, rgba(0, 0, 0, var(--grid-mask-84)) 84%, transparent 100%);
  mask-image: var(--grid-mask);
  -webkit-mask-image: var(--grid-mask);
}
.space-grid-fine {
  background-image: linear-gradient(rgba(255, 255, 255, var(--grid-fine-alpha)) 1px, transparent 1px), linear-gradient(90deg, rgba(255, 255, 255, var(--grid-fine-alpha)) 1px, transparent 1px);
  background-size: 40px 40px;
}
.space-grid-major {
  background-image: linear-gradient(rgba(255, 255, 255, var(--grid-major-alpha)) 1px, transparent 1px), linear-gradient(90deg, rgba(255, 255, 255, var(--grid-major-alpha)) 1px, transparent 1px);
  background-size: 160px 160px;
}
.space-rail-bridge {
  background:
    linear-gradient(90deg, rgba(255, 255, 255, 0.025) 0px, rgba(255, 255, 255, 0.025) 330px, transparent 380px, transparent calc(100% - 380px), rgba(255, 255, 255, 0.025) calc(100% - 330px), rgba(255, 255, 255, 0.025) 100%),
    radial-gradient(ellipse 700px 180px at 50% 100%, rgba(255, 255, 255, 0.025) 0%, transparent 80%);
}
.space-vignette {
  background: radial-gradient(ellipse 72% 72% at var(--stage-cx) var(--stage-cy), transparent var(--vignette-start), var(--arc-well) 100%);
  opacity: var(--vignette-opacity);
}
</style>
