<template>
  <div
    data-testid="arc-app-root"
    class="relative w-full overflow-hidden bg-black"
    :style="{ height: 'var(--arc-shell-h, 100vh)' }"
  >
    <TitleBar />
    <main
      class="absolute inset-0 flex selection:bg-[var(--accent)] selection:text-white transition-opacity duration-1000"
      :class="isAppReady ? 'opacity-100 pointer-events-auto' : 'opacity-0 pointer-events-none'"
    >
      <CommandCenter />
      <MacroEditorView />
      <ModelDownloadOverlay />
      <DownloadNotificationDock />
      <SyncToast />
      <ReactorTerminalOverlay />
    </main>

    <FirstRunWizardModal v-if="wizardOpen" />

    <div
      v-if="isAppReady && !wizardOpen && !audioManager.isUnlocked.value"
      class="absolute right-6 z-30 flex flex-col items-end pointer-events-auto"
      :style="{ bottom: 'calc(64px + var(--arc-shell-bottom, 0px))' }"
      @click="audioManager.resume()"
    >
      <div
        class="bg-[var(--arc-popover)] border border-[var(--arc-hairline)] rounded-[16px] p-4 cursor-pointer hover:bg-[var(--arc-hover)] transition-colors shadow-2xl group flex items-center gap-3"
        :style="{ backgroundImage: 'var(--arc-sheen)' }"
      >
        <div class="w-10 h-10 rounded-full bg-[var(--arc-block)] border border-[var(--arc-hairline)] flex items-center justify-center group-hover:scale-110 transition-transform">
          <svg v-if="(settingsStore as any).audioActivationMode === 'click'" class="w-5 h-5 text-[var(--status-ok)]" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5 19h4l5 5V0L9 5H5v14z" /></svg>
          <svg v-else class="w-5 h-5 text-[var(--accent)]" fill="none" viewBox="0 0 24 24" stroke="currentColor"><path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" /></svg>
        </div>
        <div class="flex flex-col">
          <span v-if="(settingsStore as any).audioActivationMode === 'click'" class="text-[var(--arc-text-primary)] text-sm font-medium">Включить звук</span>
          <span v-else class="text-[var(--arc-text-primary)] text-sm font-medium">Скажите 'АРК'</span>
          <span v-if="(settingsStore as any).audioActivationMode === 'click'" class="text-[var(--arc-text-muted)] text-xs tracking-wider uppercase font-mono">Кликните для разблокировки</span>
          <span v-else class="text-[var(--arc-text-muted)] text-xs tracking-wider uppercase font-mono">Для активации аудио</span>
        </div>
      </div>
    </div>

    <div
      class="absolute inset-0 flex flex-col items-center justify-center bg-black transition-opacity duration-1000 z-[9999]"
      :class="isAppReady ? 'opacity-0 pointer-events-none' : 'opacity-100'"
    >
      <div class="flex flex-col items-center max-w-lg text-center px-4">
        <div class="relative w-24 h-24 mb-8">
          <div class="absolute inset-0 border-t-2 border-[var(--accent)] rounded-full animate-spin"></div>
          <div class="absolute inset-2 border-r-2 border-white/30 rounded-full animate-[spin_2s_reverse_infinite]"></div>
          <div class="absolute inset-4 border-l-2 border-white/10 rounded-full animate-[spin_3s_linear_infinite]"></div>
          <div class="absolute inset-0 flex items-center justify-center text-white font-mono text-xl font-bold tracking-widest">
            ARC
          </div>
        </div>
        <h1 class="text-white text-2xl font-mono tracking-widest uppercase mb-4 opacity-80">Инициализация систем</h1>
        <div class="w-full h-1 bg-[var(--arc-block)] rounded-full overflow-hidden mb-4 relative">
          <div class="absolute top-0 bottom-0 left-0 bg-[var(--accent)] w-1/3 animate-[pulse_2s_ease-in-out_infinite] rounded-full shadow-[0_0_10px_var(--accent)]"></div>
        </div>
        <p class="text-[var(--arc-text-muted)] font-mono text-xs max-w-md h-12 overflow-hidden flex flex-col justify-end">
          <span v-for="(msg, i) in loadingMessages" :key="i" class="block animate-[fade-in_0.3s_ease-out]" :style="{ opacity: 1 - ((loadingMessages.length - 1 - i) * 0.3) }">
            {{ msg }}
          </span>
        </p>
      </div>
    </div>

    <div v-if="showOllamaDialog" class="fixed inset-0 arc-glass-veil flex items-center justify-center z-[100000] font-sans">
      <div
        class="border border-[var(--arc-hairline)] rounded-[20px] w-full max-w-md p-6 overflow-hidden shadow-2xl bg-[var(--arc-popover)]"
        :style="{
          background: 'linear-gradient(180deg, #161616 0%, #0E0E0E 100%)',
          boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 24px 64px rgba(0, 0, 0, 0.85)'
        }"
      >
        <h3 class="font-bold text-lg text-[var(--arc-text-primary)] mb-2">Отсутствует модель Ollama</h3>
        <p class="text-sm text-[var(--arc-text-secondary)] mb-6">LLM-модель {{ ollamaModelName }} не найдена. Скачать её сейчас?</p>
        <div class="flex justify-end gap-3">
          <button @click="showOllamaDialog = false" class="px-4 py-2 rounded-[10px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] text-xs font-medium cursor-pointer">Позже</button>
          <button @click="downloadOllamaModel" class="px-4 py-2 rounded-[10px] bg-[var(--accent)] text-white text-xs font-semibold cursor-pointer shadow-[0_0_16px_rgba(var(--accent-rgb),0.3)]">Скачать</button>
        </div>
      </div>
    </div>

    <ApprovalDialog />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { audioManager } from './composables/useAudioManager';
import { useSettingsStore } from './features/settings/stores/settings.store';
import { useAppThemeAndEcoWatchers } from './composables/useAppThemeAndEcoWatchers';
import { useAppMusicAndSoundscape } from './composables/useAppMusicAndSoundscape';
import { useAppIpcBootstrap } from './composables/useAppIpcBootstrap';
import CommandCenter from './layouts/CommandCenter.vue';
import MacroEditorView from './features/commands/components/MacroEditorView.vue';
import ModelDownloadOverlay from './components/ui/ModelDownloadOverlay.vue';
import DownloadNotificationDock from './components/ui/DownloadNotificationDock.vue';
import SyncToast from './components/ui/SyncToast.vue';
import ApprovalDialog from './components/security/ApprovalDialog.vue';
import TitleBar from './components/ui/TitleBar.vue';
import ReactorTerminalOverlay from './components/terminal/ReactorTerminalOverlay.vue';
import FirstRunWizardModal from './components/onboarding/FirstRunWizardModal.vue';
import { ESCAPE_PRIORITY, useEscapeLayer } from './composables/useEscapeLayer';
import { useViewportContract } from './composables/useViewportContract';

const settingsStore = useSettingsStore();
const isAppReady = ref(false);
const wizardOpen = computed(() => isAppReady.value && !settingsStore.firstRunCompleted);
const loadingMessages = ref<string[]>(['Система активна...']);
const showOllamaDialog = ref(false);
const ollamaModelName = ref('');

useEscapeLayer({
  priority: ESCAPE_PRIORITY.MODAL_CRITICAL,
  isActive: () => showOllamaDialog.value,
  onEscape: () => {
    showOllamaDialog.value = false;
  },
  label: 'OllamaDialog'
});

useAppThemeAndEcoWatchers();
const { mountMediaListeners, unmountMediaListeners } = useAppMusicAndSoundscape();
const { downloadOllamaModel, mountBootstrap, unmountBootstrap } = useAppIpcBootstrap({
  isAppReady,
  loadingMessages,
  showOllamaDialog,
  ollamaModelName
});

useViewportContract();

onMounted(() => {
  mountBootstrap();
  mountMediaListeners();
});

onUnmounted(() => {
  unmountBootstrap();
  unmountMediaListeners();
});
</script>
