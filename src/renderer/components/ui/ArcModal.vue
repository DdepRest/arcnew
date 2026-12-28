<template>
  <Teleport to="body">
    <Transition name="modal-fade">
      <div 
        v-if="show" 
        class="fixed inset-0 flex items-center justify-center p-4 md:p-6 arc-modal-backdrop select-none transition duration-300"
        :class="zIndexClass"
        role="dialog"
        aria-modal="true"
        :aria-labelledby="titleId"
        :aria-describedby="subtitle ? subtitleId : undefined"
        @click.self="handleBackdropClick"
        @keydown="handleDialogKeydown"
        tabindex="-1"
      >
        <!-- Modal Box: Tactile Obsidian Instrument Terminal -->
        <div 
          ref="modalBoxRef"
          class="modal-box relative w-full bg-[var(--arc-plane)] border border-[var(--arc-hairline)] rounded-[18px] overflow-hidden flex flex-col max-h-[90vh] transition focus:outline-none"
          :class="maxWidth"
          tabindex="-1"
          :style="{
            boxShadow: 'inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 24px 60px rgba(0, 0, 0, 0.75)'
          }"
        >
          <!-- Subtle Top Accent Glow Line -->
          <div class="h-[1.5px] w-full bg-[image:var(--arc-header-line)] shrink-0"></div>

          <!-- Clean Instrument Header -->
          <div 
            class="px-5 py-4 border-b border-[var(--arc-hairline)] flex items-center justify-between shrink-0 relative z-10 bg-[var(--arc-block)]"
            :style="{ backgroundImage: 'var(--arc-sheen)' }"
          >
            <div class="flex items-center gap-2.5 min-w-0">
              <span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shadow-[0_0_8px_rgba(var(--accent-rgb),0.8)] shrink-0"></span>
              <div class="min-w-0">
                <h3 :id="titleId" class="text-xs md:text-sm font-mono font-semibold text-[var(--arc-text-primary)] tracking-wide flex items-center gap-2">
                  <slot name="title-prefix" />
                  {{ title }}
                </h3>
                <p v-if="subtitle" :id="subtitleId" class="text-xs text-[var(--arc-text-secondary)] font-sans tracking-normal mt-0.5">{{ subtitle }}</p>
              </div>
            </div>
            
            <!-- Clean Close Button -->
            <button 
              ref="closeButtonRef"
              type="button" 
              @click="close"
              aria-label="Закрыть окно"
              class="w-7 h-7 rounded-[8px] bg-[var(--arc-input)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] flex items-center justify-center transition-colors duration-150 focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--accent)] cursor-pointer shrink-0"
              :style="{ boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.05)' }"
            >
              <X class="w-4 h-4" />
            </button>
          </div>

          <!-- Modal Body -->
          <div class="p-5 md:p-6 overflow-y-auto space-y-4 custom-scrollbar relative z-10 font-sans bg-[var(--arc-plane)]">
            <slot />
          </div>

          <!-- Modal Footer (Optional) -->
          <div 
            v-if="$slots.footer" 
            class="px-5 py-3.5 border-t border-[var(--arc-hairline)] bg-[var(--arc-block)] flex items-center justify-end gap-2.5 shrink-0 relative z-10"
            :style="{ boxShadow: 'inset 0 1px 0 rgba(255,255,255,0.04)' }"
          >
            <slot name="footer" />
          </div>
        </div>
      </div>
    </Transition>
  </Teleport>
</template>

<script setup lang="ts">
import { ref, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { X } from 'lucide-vue-next';
import { ESCAPE_PRIORITY, registerEscapeLayer } from '../../composables/useEscapeLayer';
import {
  createModalScrollLock,
  resolveInitialModalFocus,
  restoreModalFocusSafely,
  trapModalTabFocus
} from './arc-modal.helpers';

const sharedScrollLock = createModalScrollLock();

const props = withDefaults(defineProps<{
  show: boolean;
  title: string;
  subtitle?: string;
  maxWidth?: string;
  closeOnBackdrop?: boolean;
  zIndexClass?: string;
  escapePriority?: number;
}>(), {
  maxWidth: 'max-w-2xl',
  closeOnBackdrop: true,
  zIndexClass: 'z-[50000]',
  escapePriority: ESCAPE_PRIORITY.OVERLAY
});

const emit = defineEmits<{
  (e: 'close'): void;
}>();

const instanceId = typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
  ? crypto.randomUUID().slice(0, 8)
  : Math.random().toString(36).slice(2, 10);
const titleId = `arc-modal-title-${instanceId}`;
const subtitleId = `arc-modal-subtitle-${instanceId}`;

const modalBoxRef = ref<HTMLElement | null>(null);
const closeButtonRef = ref<HTMLButtonElement | null>(null);
let previouslyFocusedElement: HTMLElement | null = null;
let hasScrollLock = false;
let unregisterEscape: (() => void) | null = null;

const close = () => {
  emit('close');
};

const handleBackdropClick = () => {
  if (props.closeOnBackdrop) {
    close();
  }
};

function releaseEscapeLayer() {
  if (unregisterEscape) {
    unregisterEscape();
    unregisterEscape = null;
  }
}

function getFocusableElements(): HTMLElement[] {
  if (!modalBoxRef.value) return [];
  return Array.from(
    modalBoxRef.value.querySelectorAll<HTMLElement>(
      'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])'
    )
  ).filter((el) => el.offsetParent !== null || el === document.activeElement);
}

function handleDialogKeydown(e: KeyboardEvent) {
  if (e.key !== 'Tab' || !modalBoxRef.value) return;
  const focusables = getFocusableElements();
  const result = trapModalTabFocus(
    focusables,
    document.activeElement as HTMLElement | null,
    modalBoxRef.value,
    e.shiftKey
  );
  if (result.handled) {
    e.preventDefault();
  }
}

function onOpen() {
  if (typeof document !== 'undefined') {
    const active = document.activeElement;
    if (active instanceof HTMLElement && !modalBoxRef.value?.contains(active)) {
      previouslyFocusedElement = active;
    }
  }
  if (!hasScrollLock) {
    sharedScrollLock.lock();
    hasScrollLock = true;
  }
  releaseEscapeLayer();
  unregisterEscape = registerEscapeLayer({
    priority: props.escapePriority,
    isActive: () => props.show,
    onEscape: () => {
      close();
    },
    label: 'ArcModal'
  });
  nextTick(() => {
    const focusables = getFocusableElements();
    const target = resolveInitialModalFocus(focusables, closeButtonRef.value, modalBoxRef.value);
    target?.focus();
  });
}

function onClose() {
  releaseEscapeLayer();
  if (hasScrollLock) {
    sharedScrollLock.unlock();
    hasScrollLock = false;
  }
  const target = previouslyFocusedElement;
  previouslyFocusedElement = null;
  nextTick(() => {
    restoreModalFocusSafely(target);
  });
}

watch(
  () => props.show,
  (open, wasOpen) => {
    if (open && !wasOpen) {
      onOpen();
    } else if (!open && wasOpen) {
      onClose();
    }
  }
);

onMounted(() => {
  if (props.show) {
    onOpen();
  }
});

onUnmounted(() => {
  releaseEscapeLayer();
  if (hasScrollLock) {
    sharedScrollLock.unlock();
    hasScrollLock = false;
  }
  if (previouslyFocusedElement) {
    restoreModalFocusSafely(previouslyFocusedElement);
    previouslyFocusedElement = null;
  }
});

if (import.meta.hot) {
  import.meta.hot.dispose(releaseEscapeLayer);
}
</script>

<style scoped>
.modal-fade-enter-active,
.modal-fade-leave-active {
  transition: opacity 0.25s cubic-bezier(0.16, 1, 0.3, 1);
}

.modal-fade-enter-active .modal-box,
.modal-fade-leave-active .modal-box {
  transition: transform 0.25s cubic-bezier(0.16, 1, 0.3, 1), opacity 0.25s ease;
}

.modal-fade-enter-from,
.modal-fade-leave-to {
  opacity: 0;
}

.modal-fade-enter-from .modal-box,
.modal-fade-leave-to .modal-box {
  opacity: 0;
  transform: scale(0.95) translateY(6px);
}
</style>
