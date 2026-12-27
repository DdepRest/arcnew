<template>
  <ArcModal
    :show="show"
    title="ПРОТОКОЛ АТОМАРНОГО ОТКАТА // ATOMIC ROLLBACK"
    subtitle="Пошаговый откат действий и решений цели"
    max-width="max-w-xl"
    :close-on-backdrop="!isRollingBack"
    @close="handleClose"
  >
    <template #title-prefix>
      <ShieldAlert class="w-4 h-4 text-[var(--status-err)]" />
    </template>

    <div class="flex flex-col gap-4 text-sm select-none">
      <div class="bg-[var(--arc-block)] border border-[var(--arc-hairline)] rounded-xl p-4 flex flex-col gap-1.5">
        <span class="text-xs font-mono text-[var(--arc-text-hint)] uppercase tracking-widest">ЦЕЛЕВОЙ ОБЪЕКТ ОТКАТА</span>
        <div class="text-sm font-sans font-medium text-[var(--arc-text-primary)] leading-snug">{{ objectiveTitle }}</div>
        <div class="text-xs font-mono text-[var(--arc-text-hint)] mt-0.5">ID: {{ objectiveId }}</div>
      </div>

      <div class="border border-[var(--status-err)]/30 bg-[var(--arc-block)] rounded-xl p-4 flex gap-3 text-xs leading-relaxed">
        <AlertTriangle class="w-5 h-5 text-[var(--status-err)] shrink-0 mt-0.5" />
        <div class="flex flex-col gap-1">
          <span class="font-semibold text-[var(--status-err)]">Внимание: деструктивная операция</span>
          <p v-if="hasAvailablePreflight" class="text-[var(--arc-text-secondary)]">
            Движок выполнит обратные инструкции действий (<span class="font-mono font-semibold">Actions</span>) в песочнице цели и обновит статус решений (<span class="font-mono font-semibold">Decisions</span>) и цели на <span class="font-mono">ROLLED_BACK</span>.
          </p>
          <p v-else class="text-[var(--arc-text-secondary)]">
            Движок попытается выполнить обратные инструкции (<span class="font-mono font-semibold">RESTORE / RENAME_BACK / DELETE</span>) только для действий с сохранённой инверсией внутри песочницы цели. Действия без инверсии или при отсутствии резервных копий будут пропущены либо завершатся ошибкой, однако цель и связанные решения всё равно будут помечены как <span class="font-mono">ROLLED_BACK</span>.
          </p>
        </div>
      </div>

      <div class="bg-[var(--arc-block)] border border-[var(--arc-hairline)] rounded-xl p-4 flex flex-col gap-2 text-xs">
        <span class="font-mono text-[var(--arc-text-hint)] uppercase tracking-widest">Предпросмотр влияния</span>
        <template v-if="hasAvailablePreflight && impactPreview">
          <div class="grid grid-cols-2 gap-2 font-mono text-[var(--arc-text-secondary)]">
            <div>Действия: <span class="text-[var(--arc-text-primary)]">{{ impactPreview.actionCount ?? '—' }}</span></div>
            <div>Решения: <span class="text-[var(--arc-text-primary)]">{{ impactPreview.decisionCount ?? '—' }}</span></div>
          </div>
          <div v-if="impactPreview.actionTypes?.length" class="text-[var(--arc-text-secondary)]">
            Типы: <span class="font-mono text-[var(--arc-text-primary)]">{{ impactPreview.actionTypes.join(', ') }}</span>
          </div>
          <div v-if="impactPreview.filesystemImpact" class="text-[var(--arc-text-secondary)]">
            Файловая система: <span class="text-[var(--arc-text-primary)]">{{ impactPreview.filesystemImpact }}</span>
          </div>
          <div v-if="impactPreview.failurePolicy" class="text-[var(--arc-text-secondary)]">
            Политика ошибок: <span class="text-[var(--arc-text-primary)]">{{ impactPreview.failurePolicy }}</span>
          </div>
        </template>
        <p v-else class="text-[var(--arc-text-secondary)] leading-relaxed">
          Предпросмотр недоступен: движок не предоставляет перечень затрагиваемых действий, решений, резервных копий и файлов до запуска отката. Восстановление файлов не гарантируется для действий без инверсии или без доступного файла резервной копии.
        </p>

        <label
          v-if="needsAck && !isRollingBack && !resultSummary"
          class="mt-1 pt-2.5 border-t border-[var(--arc-divider)] flex items-start gap-2.5 cursor-pointer text-[var(--arc-text-primary)]"
        >
          <input
            v-model="acknowledgedUnavailablePreflight"
            type="checkbox"
            class="mt-0.5 accent-[var(--status-err)] cursor-pointer shrink-0"
          />
          <span class="leading-snug">
            Подтверждаю, что предпросмотр влияния недоступен и полный откат файлов не гарантирован.
          </span>
        </label>
      </div>

      <div v-if="isRollingBack" class="p-4 border border-[var(--status-err)]/40 bg-[var(--arc-block)] rounded-xl flex flex-col gap-3">
        <div class="flex justify-between items-center text-xs font-mono">
          <div class="flex items-center gap-2 text-[var(--status-err)] font-semibold">
            <span class="w-2 h-2 rounded-full bg-[var(--status-err)] animate-ping"></span>
            <span>Выполняется откат...</span>
          </div>
          <span v-if="progress" class="text-[var(--status-err)] font-semibold">{{ progress.current }} / {{ progress.total }}</span>
        </div>
        <div class="w-full bg-[var(--arc-plane)] border border-[var(--arc-hairline)] rounded-full h-1.5 overflow-hidden">
          <div class="bg-[var(--status-err)] h-full rounded-full transition-all duration-300 ease-out" :style="{ width: progress ? `${(progress.current / Math.max(1, progress.total)) * 100}%` : '40%' }"></div>
        </div>
        <div v-if="progress?.text" class="text-xs font-mono text-[var(--arc-text-hint)] truncate">{{ progress.text }}</div>
      </div>

      <div v-if="resultSummary" class="border rounded-xl p-4 flex flex-col gap-2" :class="resultSummary.success ? 'border-[var(--status-ok)]/40 bg-[var(--arc-block)] text-[var(--status-ok)]' : 'border-[var(--status-err)]/40 bg-[var(--arc-block)] text-[var(--status-err)]'">
        <div class="font-semibold flex items-center gap-2">
          <span>{{ resultSummary.success ? '✓ Откат успешно завершен' : '⚠ Откат завершен с ошибками' }}</span>
        </div>
        <p class="text-xs leading-relaxed text-[var(--arc-text-secondary)]">{{ resultSummary.message }}</p>
      </div>
    </div>

    <template #footer>
      <div class="flex items-center justify-end gap-3 w-full">
        <ArcButton v-if="!isRollingBack && !resultSummary" @click="handleClose" variant="secondary" size="sm">Отмена</ArcButton>
        <ArcButton v-if="!isRollingBack && !resultSummary" :disabled="!confirmAllowed" @click="handleConfirm" variant="danger" size="sm">
          <template #icon><RotateCcw class="w-3.5 h-3.5" /></template>
          Подтвердить откат цели
        </ArcButton>
        <ArcButton v-if="resultSummary" @click="handleClose" variant="primary" size="sm">Закрыть</ArcButton>
      </div>
    </template>
  </ArcModal>
</template>

<script setup lang="ts">
import { ref, computed, watch } from 'vue';
import { AlertTriangle, RotateCcw, ShieldAlert } from 'lucide-vue-next';
import ArcModal from '../../../components/ui/ArcModal.vue';
import ArcButton from '../../../components/ui/ArcButton.vue';
import {
  canConfirmRollback,
  requiresRollbackAcknowledgment,
  type RollbackImpactPreview
} from '../logic/objectives-diagnostics';

export type { RollbackImpactPreview };

const props = defineProps<{
  show: boolean;
  objectiveId: string;
  objectiveTitle: string;
  isRollingBack: boolean;
  progress: { current: number; total: number; text: string } | null;
  resultSummary: { success: boolean; message: string } | null;
  impactPreview?: RollbackImpactPreview | null;
}>();

const emit = defineEmits<{
  (e: 'close'): void;
  (e: 'confirm'): void;
}>();

const acknowledgedUnavailablePreflight = ref(false);
const needsAck = computed(() => requiresRollbackAcknowledgment(props.impactPreview));
const hasAvailablePreflight = computed(() => !needsAck.value);
const confirmAllowed = computed(() => canConfirmRollback(props.impactPreview, acknowledgedUnavailablePreflight.value, props.isRollingBack));

watch(
  () => [props.show, props.objectiveId, props.impactPreview?.preflightStatus],
  () => {
    acknowledgedUnavailablePreflight.value = false;
  }
);

const handleClose = () => {
  acknowledgedUnavailablePreflight.value = false;
  emit('close');
};

const handleConfirm = () => {
  if (!confirmAllowed.value) return;
  emit('confirm');
};
</script>
