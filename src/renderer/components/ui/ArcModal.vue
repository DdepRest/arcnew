<template>
  <Teleport to="body">
    <Transition name="modal-fade">
      <div 
        v-if="show" 
        class="fixed inset-0 z-[50000] flex items-center justify-center p-4 md:p-6 arc-glass-veil select-none transition duration-300"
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
import { ESCAPE_PRIORITY, useEscapeLayer } from '../../composables/useEscapeLayer';
import {
  resolveDialogTabFocusTarget,
  restorePreviousFocus
} from '../security/approval-dialog.helpers';

let openModalCount = 0;
let savedBodyOverflow = '';

function lockBodyScroll() {
  if (typeof document === 'undefined' || !document.body) return;
  if (openModalCount === 0) {
    savedBodyOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
  }
  openModalCount++;
}

function unlockBodyScroll() {
  if (typeof document === 'undefined' || !document.body) return;
  if (openModalCount <= 0) return;
  openModalCount--;
  if (openModalCount === 0) {
    document.body.style.overflow = savedBodyOverflow;
  }
}

const props = withDefaults(defineProps<{
  show: boolean;
  title: string;
  subtitle?: string;
  maxWidth?: string;
  closeOnBackdrop?: boolean;
}>(), {
  maxWidth: 'max-w-2xl',
  closeOnBackdrop: true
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

const close = () => {
  emit('close');
};

const handleBackdropClick = () => {
  if (props.closeOnBackdrop) {
    close();
  }
};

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
  if (focusables.length === 0) {
    e.preventDefault();
    modalBoxRef.value.focus();
    return;
  }
  const nextFocus = resolveDialogTabFocusTarget(focusables, document.activeElement, e.shiftKey);
  if (nextFocus) {
    e.preventDefault();
    nextFocus.focus();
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
    lockBodyScroll();
    hasScrollLock = true;
  }
  nextTick(() => {
    const focusables = getFocusableElements();
    const target = focusables.find((el) => el !== closeButtonRef.value) || closeButtonRef.value || modalBoxRef.value;
    target?.focus();
  });
}

function onClose() {
  if (hasScrollLock) {
    unlockBodyScroll();
    hasScrollLock = false;
  }
  const target = previouslyFocusedElement;
  previouslyFocusedElement = null;
  nextTick(() => {
    restorePreviousFocus(target);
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
  if (hasScrollLock) {
    unlockBodyScroll();
    hasScrollLock = false;
  }
  if (previouslyFocusedElement) {
    restorePreviousFocus(previouslyFocusedElement);
    previouslyFocusedElement = null;
  }
});

useEscapeLayer({
  priority: ESCAPE_PRIORITY.OVERLAY,
  isActive: () => props.show,
  onEscape: () => {
    close();
  },
  label: 'ArcModal'
});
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
