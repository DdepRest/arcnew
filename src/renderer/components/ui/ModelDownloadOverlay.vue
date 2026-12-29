<script setup lang="ts">
import ArcModal from './ArcModal.vue';
import { ESCAPE_PRIORITY } from '../../composables/useEscapeLayer';
import { useModelDownloadStore } from '../../features/modelDownload/stores/modelDownload.store';

const downloadStore = useModelDownloadStore();

const formatBytes = (bytes: number) => {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(2)) + ' ' + sizes[i];
};
</script>

<template>
  <!-- 1. Fallback Consent Modal -->
  <ArcModal
    :show="downloadStore.isConsentOpen"
    title="Загрузка автономной модели"
    :subtitle="downloadStore.consentReason"
    max-width="max-w-md"
    z-index-class="z-[100001]"
    :escape-priority="ESCAPE_PRIORITY.MODAL_CRITICAL"
    :close-on-backdrop="false"
    @close="downloadStore.rejectConsent()"
  >
    <template #title-prefix>
      <svg class="w-5 h-5 shrink-0 text-[var(--accent)]" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path stroke-linecap="round" stroke-linejoin="round" stroke-width="2" d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z" />
      </svg>
    </template>

    <div
      class="bg-[var(--arc-input)] border border-[var(--arc-hairline)] rounded-[12px] p-3.5 text-xs text-[var(--arc-text-secondary)] space-y-2 font-mono select-text"
      :style="{ boxShadow: 'inset 0 2px 6px rgba(0, 0, 0, 0.7)' }"
    >
      <div class="flex justify-between items-center">
        <span class="text-[var(--arc-text-muted)]">Модель:</span>
        <span class="text-[var(--arc-text-primary)] font-semibold truncate max-w-[220px]">{{ downloadStore.consentModelName }}</span>
      </div>
      <div class="flex justify-between items-center">
        <span class="text-[var(--arc-text-muted)]">Размер:</span>
        <span class="text-[var(--arc-text-primary)] tabular-nums">~{{ formatBytes(downloadStore.consentSizeBytes) }}</span>
      </div>
      <div class="flex justify-between items-center">
        <span class="text-[var(--arc-text-muted)]">Авто-отмена через:</span>
        <span class="text-[var(--accent)] font-semibold tabular-nums">{{ downloadStore.consentTimeoutSeconds }} сек</span>
      </div>
    </div>

    <template #footer>
      <button
        id="btn-reject-fallback-consent"
        type="button"
        @click="downloadStore.rejectConsent()"
        class="px-4 py-2 rounded-[10px] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] text-xs font-medium transition cursor-pointer active:scale-95"
        :style="{ backgroundImage: 'var(--arc-sheen)' }"
      >
        Отклонить
      </button>
      <button
        id="btn-approve-fallback-consent"
        type="button"
        @click="downloadStore.approveConsent()"
        class="px-5 py-2 rounded-[10px] bg-[var(--accent)] text-white font-semibold text-xs transition cursor-pointer shadow-[0_0_16px_rgba(var(--accent-rgb),0.3)] active:scale-95"
      >
        Скачать и продолжить
      </button>
    </template>
  </ArcModal>
</template>
