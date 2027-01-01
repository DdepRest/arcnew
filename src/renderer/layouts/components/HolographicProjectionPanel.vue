<template>
  <Transition name="projection">
    <div 
      v-if="isCanvasActive" 
      data-testid="arc-projection-host"
      class="arc-projection-host absolute z-30 pointer-events-none flex items-center justify-center p-0"
    >
      <!-- Outer Container: Fullscreen edge-to-edge workspace for all tabs -->
      <div 
        class="relative flex flex-col pointer-events-auto overflow-hidden transition-all duration-300 w-full h-full max-w-none max-h-none rounded-none bg-[var(--arc-plane)]"
        :style="{
          width: '100%',
          height: '100%',
          backgroundColor: 'var(--arc-plane)',
          borderTop: '1px solid var(--arc-hairline)',
          borderRadius: '0px',
          boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.06)'
        }"
        @click.stop
      >
        <!-- Inner Reading Plane (Opaque plane: var(--arc-plane) #0A0A0A, flush inside frame) -->
        <div 
          class="w-full h-full flex flex-col relative z-10 overflow-hidden bg-[var(--arc-plane)]"
        >
          <AudioActivationBanner variant="workspace" :show="showAudioPrompt" />
          <!-- Mounting Container for Workspace Tabs -->
          <div class="flex-1 min-h-0 overflow-hidden relative z-10 h-full flex flex-col bg-transparent">
            <Transition name="tab-crossfade" mode="out-in">
              <KeepAlive :max="8">
                <component
                  :is="currentTabComponent"
                  :key="activeTab"
                  :active-tab="activeTab"
                  :filtered-files="filteredFiles"
                  :file-search="fileSearch"
                  :localizations="localizations"
                  :is-camera-active="isCameraActive"
                  :video-player="videoPlayer"
                  @update:file-search="emit('update:fileSearch', $event)"
                  @select-file="emit('selectFile', $event)"
                  @trigger-action="emit('triggerAction', $event)"
                  @initialize-camera="emit('initializeCamera')"
                  @stop-camera="emit('stopCamera')"
                  class="w-full h-full min-h-0 bg-transparent"
                />
              </KeepAlive>
            </Transition>
          </div>
        </div>
      </div>
    </div>
  </Transition>
</template>

<script setup lang="ts">
import { ref, computed, defineAsyncComponent, onMounted, onUnmounted } from 'vue';
import { registerSingleton } from '../../utils/arcGhostDetector';

let unregisterSingleton: (() => void) | null = null;

onMounted(() => {
  unregisterSingleton = registerSingleton('HolographicProjectionPanel');
});

onUnmounted(() => {
  if (unregisterSingleton) {
    unregisterSingleton();
    unregisterSingleton = null;
  }
});

if (import.meta.hot) {
  import.meta.hot.dispose(() => {
    if (unregisterSingleton) {
      unregisterSingleton();
      unregisterSingleton = null;
    }
  });
}

import FallbackTabView from '../../components/ui/FallbackTabView.vue';
import FilesTabView from '../../features/files/components/FilesTabView.vue';
import VisionTabView from '../../features/vision/components/VisionTabView.vue';
import AudioActivationBanner from '../../components/ui/AudioActivationBanner.vue';

function defineResilientAsyncView(loader: () => Promise<any>) {
  return defineAsyncComponent({
    loader,
    errorComponent: FallbackTabView,
    onError(error, retry, fail, attempts) {
      if (attempts <= 3) {
        setTimeout(() => retry(), 250 * attempts);
      } else {
        fail();
      }
    }
  });
}

const ChatView = defineResilientAsyncView(() => import('../../features/chat/components/ChatView.vue'));
const CommandsView = defineResilientAsyncView(() => import('../../features/commands/components/CommandsView.vue'));
const ModulesView = defineResilientAsyncView(() => import('../../features/modules/components/ModulesView.vue'));
const MemoryView = defineResilientAsyncView(() => import('../../features/memory/components/MemoryView.vue'));
const SettingsPanel = defineResilientAsyncView(() => import('../../features/settings/components/SettingsPanel.vue'));
const TasksView = defineResilientAsyncView(() => import('../../features/tasks/components/TasksView.vue'));
const ObjectivesView = defineResilientAsyncView(() => import('../../features/objectives/components/ObjectivesView.vue'));
const TranscriptionView = defineResilientAsyncView(() => import('../../features/transcription/components/TranscriptionView.vue'));
const QaWorkspaceView = defineResilientAsyncView(() => import('../../features/qa/components/QaWorkspaceView.vue'));
const UpdatesHistorySection = defineResilientAsyncView(() => import('../../features/settings/components/UpdatesHistorySection.vue'));

const props = withDefaults(defineProps<{
  isCanvasActive: boolean;
  tabBarPosition: string;
  activeTab: string;
  localizations: any;
  projectionTitle: string;
  filteredFiles: string[];
  fileSearch: string;
  isUnhandledTab: boolean;
  isCameraActive: boolean;
  videoPlayer?: any;
  showAudioPrompt?: boolean;
}>(), {
  showAudioPrompt: false
});

const emit = defineEmits<{
  (e: 'closeProjection'): void;
  (e: 'update:fileSearch', val: string): void;
  (e: 'selectFile', file: string): void;
  (e: 'triggerAction', msg: string): void;
  (e: 'initializeCamera'): void;
  (e: 'stopCamera'): void;
}>();

const currentTabComponent = computed(() => {
  switch (props.activeTab) {
    case 'chat': return ChatView;
    case 'commands': return CommandsView;
    case 'modules': return ModulesView;
    case 'memory': return MemoryView;
    case 'settings': return SettingsPanel;
    case 'tasks': return TasksView;
    case 'objectives': return ObjectivesView;
    case 'transcription': return TranscriptionView;
    case 'files': return FilesTabView;
    case 'vision': return VisionTabView;
    case 'qa': return QaWorkspaceView;
    case 'updates': return UpdatesHistorySection;
    default: return FallbackTabView;
  }
});
</script>

<style scoped>
.arc-projection-host {
  top: var(--arc-ws-top, 38px);
  bottom: var(--arc-ws-bottom, 0px);
  left: var(--arc-shell-left, 0px);
  right: var(--arc-shell-right, 0px);
}

@media (min-width: 1024px) {
  .arc-projection-host {
    left: calc(var(--arc-shell-left, 0px) + var(--arc-desktop-rail-w, 56px));
  }
}

.projection-enter-active,
.projection-leave-active {
  transition: opacity 300ms cubic-bezier(0.16, 1, 0.3, 1), 
              transform 300ms cubic-bezier(0.16, 1, 0.3, 1);
}
.projection-enter-from,
.projection-leave-to {
  opacity: 0;
  transform: translateY(10px) scale(0.985);
}
.projection-enter-to,
.projection-leave-from {
  opacity: 1;
  transform: translateY(0) scale(1);
}

.tab-crossfade-enter-active,
.tab-crossfade-leave-active {
  transition: opacity 200ms cubic-bezier(0.16, 1, 0.3, 1), transform 200ms cubic-bezier(0.16, 1, 0.3, 1);
}
.tab-crossfade-enter-from {
  opacity: 0;
  transform: translateY(6px);
}
.tab-crossfade-leave-to {
  opacity: 0;
  transform: translateY(-6px);
}

@keyframes bracket-breathe {
  0% {
    opacity: 0.70;
  }
  100% {
    opacity: 1;
  }
}

.arc-bracket-breath {
  animation: bracket-breathe 2400ms ease-in-out infinite alternate;
}
</style>
