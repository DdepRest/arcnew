<template>
  <div class="h-full w-full relative overflow-hidden bg-[var(--arc-well)] text-white select-none">
    <!-- Deep Space Background -->
    <SpaceBackground :coreCenter="coreCenter" />
    
    <!-- Core Awakening Visual Effects Overlay -->
    <AwakeningOverlay :isAwakening="isAwakening" />

    <!-- Widescreen full-bleed Three.js Canvas Layer -->
    <ReactorCore 
      :state="uiStore.reactorState" 
      :coreCenter="coreCenter" 
      :coreScale="coreScaleProps"
      class="absolute inset-0 z-0 pointer-events-none" 
    />
    
    <!-- Visual Overlays -->
    <div class="terminal-overlay" style="z-index: 0;"></div>
    <div
      v-if="!isEcoActive && settingsStore.graphicsPreset !== 'Eco'"
      class="noise-overlay"
      style="z-index: 1;"
    ></div>

    <!-- Invisible click target for Core interactions when projection is active -->
    <div 
      v-if="isCanvasActive"
      class="absolute rounded-full pointer-events-auto cursor-default z-30"
      :style="coreStyle"
      @click="handleCoreClick"
    ></div>

    <!-- TabBar Position Top -->
    <div 
      v-if="settingsStore.tabBarPosition === 'top' && !isCanvasActive"
      class="absolute z-40 transition duration-500"
      :style="{
        top: 'var(--arc-shell-top, 38px)',
        left: 'var(--arc-safe-left, 0px)',
        right: 'var(--arc-safe-right, 0px)'
      }"
    >
      <TabBar />
    </div>

    <!-- Non-Core Global Navigation (strictly one surface active by breakpoint) -->
    <GlobalNavRail v-if="isCanvasActive" />
    <MobileNavBar v-if="isCanvasActive" />

    <!-- Atmospheric Backdrop to close projection on click outside (Veil 0.22 + Ring Earth, without blur) -->
    <div 
      v-if="isCanvasActive" 
      class="absolute inset-0 z-20 pointer-events-auto cursor-default transition-opacity duration-300"
      :style="{
        backgroundColor: 'var(--arc-veil)',
        background: 'var(--arc-veil-ring)'
      }"
      @click="closeProjection"
    ></div>

    <!-- Active Holographic Projection Panel -->
    <HolographicProjectionPanel 
      :isCanvasActive="isCanvasActive"
      :tabBarPosition="settingsStore.tabBarPosition"
      :activeTab="uiStore.activeTab"
      :localizations="localizations"
      :projectionTitle="projectionTitle"
      :filteredFiles="filteredFiles"
      v-model:fileSearch="fileSearch"
      :isUnhandledTab="isUnhandledTab"
      :isCameraActive="isCameraActive"
      :videoPlayer="videoPlayer"
      :showAudioPrompt="showAudioPrompt"
      @closeProjection="closeProjection"
      @selectFile="selectedFile = $event"
      @triggerAction="triggerWorkspaceAction"
      @initializeCamera="initializeCamera"
      @stopCamera="stopCamera"
    />

    <!-- Center Anchor Bottom (Unified Command Matte Dock — independent from workspace keyboard inset) -->
    <div 
      :inert="isCanvasActive || undefined"
      data-testid="arc-core-dock"
      class="absolute left-1/2 -translate-x-1/2 w-[780px] max-w-[calc(100%-24px-var(--arc-safe-left,0px)-var(--arc-safe-right,0px))] sm:max-w-[calc(100%-48px-var(--arc-safe-left,0px)-var(--arc-safe-right,0px))] transition-all duration-500 translate-y-0 flex flex-col items-center gap-1"
      :style="{ bottom: 'calc(20px + var(--arc-safe-bottom, 0px))' }"
      :class="isCanvasActive ? 'pointer-events-none invisible opacity-0 translate-y-10 scale-95 -z-10' : 'pointer-events-auto visible scale-100 opacity-100 z-30'"
    >
      <VoiceQuickPanel />
      
      <!-- Command Center Dock: Unified Single Container -->
      <div 
        id="arc-dock-container"
        data-arc-dock-container="true"
        class="w-full max-w-2xl sm:max-w-3xl rounded-[22px] border border-white/[0.06] hover:border-white/10 flex flex-col z-50 transition-all duration-200 overflow-hidden"
        :class="isCanvasActive ? 'pointer-events-none invisible' : 'pointer-events-auto visible'"
        :style="{
          backgroundColor: isEcoActive ? 'var(--arc-block)' : 'rgba(10, 10, 10, 0.76)',
          boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.06), 0 20px 48px rgba(0, 0, 0, 0.90)',
          backdropFilter: isEcoActive ? 'none' : 'blur(10px)',
          WebkitBackdropFilter: isEcoActive ? 'none' : 'blur(10px)'
        }"
      >
        <!-- Row 1: TabBar (when bottom tab bar active and expanded on Core) -->
        <div 
          v-if="settingsStore.tabBarPosition === 'bottom' && !isCanvasActive && isWorkspacesExpanded" 
          class="w-full border-b border-[var(--arc-divider)] bg-transparent shrink-0 animate-fade-in"
        >
          <TabBar class="!bg-transparent !border-none !h-10" />
        </div>

        <!-- Row 2: Voice & Command Input (BottomBar) -->
        <div class="w-full flex justify-center bg-transparent">
          <BottomBar 
            :is-workspaces-expanded="isWorkspacesExpanded" 
            @toggle-workspaces="isWorkspacesExpanded = !isWorkspacesExpanded" 
          />
        </div>
      </div>
    </div>

    <!-- Neural Lyrics Panel -->
    <NeuralLyricsOverlay 
      v-if="!isCanvasActive"
      :lyrics="uiStore.musicLyrics"
      :musicState="uiStore.musicState"
      :visibleLyrics="visibleLyrics"
    />

    <!-- Unified System Widgets Overlay -->
    <WidgetsLayer
      :isCanvasActive="isCanvasActive"
      :topBannerBottomOffset="topBannerBottomOffset"
    />

    <!-- Unified Core Top Banner Stack (AudioActivationBanner + GPU Validation Banner) -->
    <div
      ref="bannerStackRef"
      data-testid="core-top-banner-stack"
      class="absolute left-1/2 -translate-x-1/2 z-50 w-[560px] flex flex-col items-center gap-2 pointer-events-none"
      :class="bannerStackWidthClass"
      :style="{
        top: `calc(var(--arc-shell-top, 38px) + ${stackBaseTopPx}px)`
      }"
    >
      <AudioActivationBanner
        variant="core"
        :show="showAudioPrompt && !isCanvasActive"
      />
      <UnifiedGpuDiagBanner
        :isCanvasActive="isCanvasActive"
        :tabBarPosition="settingsStore.tabBarPosition"
      />
    </div>

    <!-- Spotlight Search Overlay -->
    <SpotlightSearch />

    <!-- Custom Toast System (Matte Dark) with WAI-ARIA Live Region -->
    <div 
      class="fixed z-[999] max-w-sm pointer-events-none"
      :class="isCanvasActive ? 'left-4 right-4 sm:right-auto lg:left-[calc(72px+var(--arc-safe-left,0px))]' : 'left-6 right-6 sm:right-auto'"
      :style="{
        bottom: isCanvasActive && mobileWorkspace
          ? 'calc(var(--arc-ws-bottom, var(--arc-safe-bottom, 0px)) + 12px)'
          : 'calc(var(--arc-shell-bottom, var(--arc-safe-bottom, 0px)) + 24px)'
      }"
      role="region" 
      aria-label="Системные уведомления"
    >
      <TransitionGroup 
        name="toast-fade" 
        tag="div" 
        class="flex flex-col-reverse gap-2"
        aria-live="polite"
        aria-atomic="true"
      >
        <div 
          v-for="toast in toasts" 
          :key="toast.id"
          role="status"
          class="pointer-events-auto flex items-center gap-3 px-4 py-3 rounded-xl border shadow-[0_12px_36px_rgba(0,0,0,0.8)] transition duration-300 transform bg-[#0E0E0E]"
          :class="[
            toast.type === 'success' ? 'border-[var(--status-ok)]/40 text-[var(--status-ok)]' :
            toast.type === 'error' ? 'border-[var(--status-err)]/50 text-[var(--status-err)]' :
            'border-white/[0.08] text-[var(--arc-text-primary)]'
          ]"
        >
          <div class="w-2 h-2 rounded-full shrink-0"
               :class="[
                 toast.type === 'success' ? 'bg-[var(--status-ok)]' :
                 toast.type === 'error' ? 'bg-[var(--status-err)]' :
                 'bg-[var(--arc-text-hint)]'
               ]"></div>
          <span class="text-xs font-mono tracking-wider uppercase font-semibold">{{ toast.message }}</span>
        </div>
      </TransitionGroup>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, onUnmounted } from 'vue';
import BottomBar from '../components/panels/BottomBar.vue';
import VoiceQuickPanel from '../components/voice/VoiceQuickPanel.vue';
import ReactorCore from '../components/reactor/ReactorCore.vue';
import SpaceBackground from '../components/ui/SpaceBackground.vue';
import TabBar from '../components/ui/TabBar.vue';
import GlobalNavRail from '../components/navigation/GlobalNavRail.vue';
import MobileNavBar from '../components/navigation/MobileNavBar.vue';
import SpotlightSearch from '../components/ui/SpotlightSearch.vue';

import AwakeningOverlay from './components/AwakeningOverlay.vue';
import HolographicProjectionPanel from './components/HolographicProjectionPanel.vue';
import NeuralLyricsOverlay from './components/NeuralLyricsOverlay.vue';
import UnifiedGpuDiagBanner from './components/UnifiedGpuDiagBanner.vue';
import AudioActivationBanner from '../components/ui/AudioActivationBanner.vue';
import WidgetsLayer from '../components/widgets/WidgetsLayer.vue';

import { useCommandCenter } from './composables/useCommandCenter';
import { useEcoStore } from '../stores/eco.store';
import { registerSingleton } from '../utils/arcGhostDetector';
import { useViewportContract } from '../composables/useViewportContract';

withDefaults(defineProps<{
  showAudioPrompt?: boolean;
}>(), {
  showAudioPrompt: false
});

const ecoStore = useEcoStore();
const isEcoActive = computed(() => Boolean(ecoStore.isEcoActive));
const { mobileWorkspace, syncCanvasState } = useViewportContract();

const isWorkspacesExpanded = ref(false);
const bannerStackRef = ref<HTMLElement | null>(null);
const bannerStackHeight = ref(0);

let unregister: (() => void) | null = null;
let bannerResizeObserver: ResizeObserver | null = null;

function syncBannerStackHeight(entryHeight?: number): void {
  const raw = typeof entryHeight === 'number'
    ? entryHeight
    : (bannerStackRef.value ? bannerStackRef.value.getBoundingClientRect().height : 0);
  const next = Math.max(0, Math.ceil(raw));
  if (next !== bannerStackHeight.value) bannerStackHeight.value = next;
}

function disconnectBannerObserver(): void {
  if (bannerResizeObserver) {
    bannerResizeObserver.disconnect();
    bannerResizeObserver = null;
  }
}

onMounted(() => {
  unregister = registerSingleton('CommandCenter');
  syncBannerStackHeight();
  if (bannerStackRef.value && typeof ResizeObserver !== 'undefined') {
    bannerResizeObserver = new ResizeObserver((entries) => {
      const entry = entries[0];
      const blockSize = entry?.borderBoxSize?.[0]?.blockSize ?? entry?.contentRect?.height;
      syncBannerStackHeight(blockSize);
    });
    try {
      bannerResizeObserver.observe(bannerStackRef.value, { box: 'border-box' });
    } catch {
      bannerResizeObserver.observe(bannerStackRef.value);
    }
  }
});

onUnmounted(() => {
  disconnectBannerObserver();
  if (unregister) {
    unregister();
    unregister = null;
  }
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    disconnectBannerObserver();
    if (unregister) {
      unregister();
      unregister = null;
    }
  });
}

const {
  uiStore,
  settingsStore,
  isAwakening,
  toasts,
  localizations,
  isCanvasActive,
  visibleLyrics,
  coreCenter,
  coreScaleProps,
  coreStyle,
  projectionTitle,
  isUnhandledTab,
  closeProjection,
  handleCoreClick,
  formatTime,
  toggleMusic,
  nextTrack,
  prevTrack,
  seekTrack,
  toggleShuffle,
  toggleRepeat,
  toggleLike,
  toggleMute,
  handleVolumeInput,
  fileSearch,
  selectedFile,
  filteredFiles,
  triggerWorkspaceAction,
  isCameraActive,
  videoPlayer,
  initializeCamera,
  stopCamera
} = useCommandCenter();

const stackBaseTopPx = computed(() => (settingsStore.tabBarPosition === 'top' ? 56 : 16));
const topBannerBottomOffset = computed(() =>
  bannerStackHeight.value > 0 ? stackBaseTopPx.value + bannerStackHeight.value + 10 : 0
);
const isAnyDesktopDockExpanded = computed(
  () => !settingsStore.leftDockCollapsed || !settingsStore.rightDockCollapsed
);
const bannerStackWidthClass = computed(() =>
  isAnyDesktopDockExpanded.value
    ? 'max-w-[calc(100%-24px-var(--arc-safe-left,0px)-var(--arc-safe-right,0px))] lg:max-w-[calc(100%-684px-var(--arc-safe-left,0px)-var(--arc-safe-right,0px))]'
    : 'max-w-[calc(100%-24px-var(--arc-safe-left,0px)-var(--arc-safe-right,0px))]'
);

watch(
  isCanvasActive,
  (active) => {
    syncCanvasState(Boolean(active));
  },
  { immediate: true }
);
</script>

<style scoped>
/* Toast animations */
.toast-fade-enter-active, .toast-fade-leave-active {
  transition: all 0.4s cubic-bezier(0.16, 1, 0.3, 1);
}
.toast-fade-enter-from {
  opacity: 0;
  transform: translateY(12px) scale(0.95);
}
.toast-fade-leave-to {
  opacity: 0;
  transform: translateY(12px) scale(0.95);
}
</style>
