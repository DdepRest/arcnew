<script lang="ts">
import type { AdaptiveTransitionCaptureHandle } from '../reactor/modules/reactor-adaptive-transition-capture';
import { buildFullAdaptiveCaptureMarkdown } from './adaptive-capture-report';

export type AdaptiveCaptureStatusTone = 'neutral' | 'ok' | 'warn' | 'err';
export type RequiredCaptureHandle = Pick<AdaptiveTransitionCaptureHandle, 'start' | 'stop' | 'isActive' | 'toMarkdown' | 'getReport'>;
export interface AdaptiveCapturePanelState {
  available: boolean;
  isCapturing: boolean;
  reportMarkdown: string;
  statusMessage: string;
  statusTone: AdaptiveCaptureStatusTone;
  showManualSelectHint: boolean;
}
export interface TextareaLike {
  focus?: () => void;
  select?: () => void;
  setSelectionRange?: (start: number, end: number) => void;
}
export interface ClipboardLike {
  writeText?: (text: string) => Promise<void>;
}

export const ARC137_UNAVAILABLE_MESSAGE =
  'API ARC-137 недоступен: возможно, ARC-137 не интегрирован в текущую сборку или Core ещё не смонтирован.';
export const ARC137_MANUAL_COPY_MESSAGE =
  'Не удалось скопировать через буфер обмена. Текст выделен — удерживайте палец на поле отчёта и выберите «Копировать».';

export function createInitialCapturePanelState(): AdaptiveCapturePanelState {
  return {
    available: false,
    isCapturing: false,
    reportMarkdown: '',
    statusMessage: '',
    statusTone: 'neutral',
    showManualSelectHint: false,
  };
}

const formatErr = (err: unknown): string => (err instanceof Error && err.message ? err.message : String(err));

const setState = (
  state: AdaptiveCapturePanelState,
  msg: string,
  tone: AdaptiveCaptureStatusTone,
  available?: boolean,
  isCapturing?: boolean,
): void => {
  if (available !== undefined) state.available = available;
  if (isCapturing !== undefined) state.isCapturing = isCapturing;
  state.statusMessage = msg;
  state.statusTone = tone;
};

export function resolveGlobalCaptureHandle(): RequiredCaptureHandle | null {
  try {
    if (typeof globalThis === 'undefined') return null;
    const candidate = (globalThis as Record<string, unknown>).__ARC_ADAPTIVE_CAPTURE__;
    if (!candidate || typeof candidate !== 'object') return null;
    const obj = candidate as Record<string, unknown>;
    const ok =
      typeof obj.start === 'function' &&
      typeof obj.stop === 'function' &&
      typeof obj.isActive === 'function' &&
      typeof obj.toMarkdown === 'function' &&
      typeof obj.getReport === 'function';
    return ok ? (candidate as RequiredCaptureHandle) : null;
  } catch {
    return null;
  }
}

export function refreshCaptureState(state: AdaptiveCapturePanelState, keepMessage = false): boolean {
  const handle = resolveGlobalCaptureHandle();
  if (!handle) {
    setState(state, ARC137_UNAVAILABLE_MESSAGE, 'warn', false, false);
    return false;
  }
  try {
    const active = handle.isActive();
    if (typeof active !== 'boolean') {
      setState(state, 'Некорректный ответ isActive() от ARC-137.', 'err', false, false);
      return false;
    }
    state.available = true;
    state.isCapturing = active;
    if (!keepMessage) {
      setState(state, active ? 'Захват активен.' : 'API доступен. Захват неактивен.', active ? 'ok' : 'neutral');
    }
    return true;
  } catch (err) {
    setState(state, `Ошибка чтения статуса ARC-137: ${formatErr(err)}`, 'err', false, false);
    return false;
  }
}

export function startCaptureAction(state: AdaptiveCapturePanelState): void {
  const handle = resolveGlobalCaptureHandle();
  if (!handle) return setState(state, ARC137_UNAVAILABLE_MESSAGE, 'warn', false, false);
  try {
    const res = handle.start();
    if (res?.started === true) setState(state, 'Захват ARC-137 запущен.', 'ok');
    else if (res?.started === false && res.reason === 'already_active') setState(state, 'Захват уже активен.', 'warn');
    else if (res?.started === false && res.reason === 'runtime_not_ready') setState(state, 'Рантайм Core ещё не готов к запуску захвата.', 'warn');
    else setState(state, 'Неожиданный ответ start() от ARC-137.', 'err');
  } catch (err) {
    setState(state, `Ошибка запуска захвата: ${formatErr(err)}`, 'err');
  }
  refreshCaptureState(state, true);
}

export function stopCaptureAction(state: AdaptiveCapturePanelState): void {
  const handle = resolveGlobalCaptureHandle();
  if (!handle) return setState(state, ARC137_UNAVAILABLE_MESSAGE, 'warn', false, false);
  try {
    const res = handle.stop('manual');
    if (res?.stopped === true) setState(state, 'Захват остановлен. Нажмите «Сформировать Markdown» для отчёта.', 'ok');
    else if (res?.stopped === false && res.reason === 'not_active') setState(state, 'Захват уже неактивен.', 'warn');
    else setState(state, 'Неожиданный ответ stop() от ARC-137.', 'err');
  } catch (err) {
    setState(state, `Ошибка остановки захвата: ${formatErr(err)}`, 'err');
  }
  refreshCaptureState(state, true);
}

const isNonNegInt = (v: unknown): v is number => typeof v === 'number' && Number.isInteger(v) && v >= 0;

export function generateMarkdownAction(state: AdaptiveCapturePanelState): void {
  const handle = resolveGlobalCaptureHandle();
  if (!handle) return setState(state, ARC137_UNAVAILABLE_MESSAGE, 'warn', false, false);
  try {
    const markdown = handle.toMarkdown();
    if (typeof markdown !== 'string') return setState(state, 'Ошибка: toMarkdown() вернул некорректное значение.', 'err');
    const report = handle.getReport();
    if (
      !report || typeof report !== 'object' || !Array.isArray(report.samples) ||
      !isNonNegInt(report.sampleCount) || !isNonNegInt(report.droppedSamples)
    ) {
      return setState(state, 'Ошибка: getReport() вернул некорректный отчёт.', 'err');
    }
    state.reportMarkdown = buildFullAdaptiveCaptureMarkdown(markdown, report);
    state.showManualSelectHint = false;
    setState(state, 'Markdown-отчёт сформирован.', 'ok');
    refreshCaptureState(state, true);
  } catch (err) {
    setState(state, `Ошибка формирования отчёта: ${formatErr(err)}`, 'err');
  }
}

export function selectTextareaContents(el: TextareaLike | null, textLength: number): boolean {
  if (!el) return false;
  let selected = false;
  try {
    if (typeof el.focus === 'function') el.focus();
    if (typeof el.select === 'function') {
      el.select();
      selected = true;
    }
    if (typeof el.setSelectionRange === 'function') {
      el.setSelectionRange(0, textLength);
      selected = true;
    }
  } catch {
    return false;
  }
  return selected;
}

export async function copyReportAction(
  state: AdaptiveCapturePanelState,
  textareaEl: TextareaLike | null,
  clipboardApi?: ClipboardLike | null,
): Promise<boolean> {
  if (!state.reportMarkdown) {
    state.showManualSelectHint = false;
    setState(state, 'Сначала сформируйте Markdown-отчёт.', 'warn');
    return false;
  }
  const clipboard =
    clipboardApi !== undefined
      ? clipboardApi
      : typeof navigator !== 'undefined'
        ? (navigator.clipboard as ClipboardLike | undefined) ?? null
        : null;
  if (clipboard && typeof clipboard.writeText === 'function') {
    try {
      await clipboard.writeText(state.reportMarkdown);
      state.showManualSelectHint = false;
      setState(state, 'Отчёт скопирован в буфер обмена.', 'ok');
      return true;
    } catch {
      // Fallback to manual selection below.
    }
  }
  selectTextareaContents(textareaEl, state.reportMarkdown.length);
  state.showManualSelectHint = true;
  setState(state, ARC137_MANUAL_COPY_MESSAGE, 'warn');
  return false;
}
</script>

<script setup lang="ts">
import { computed, onMounted, reactive, ref } from 'vue';

const state = reactive<AdaptiveCapturePanelState>(createInitialCapturePanelState());
const reportTextarea = ref<HTMLTextAreaElement | null>(null);
const statusToneClass = computed(() =>
  state.statusTone === 'ok' ? 'text-[var(--status-ok)]'
    : state.statusTone === 'warn' ? 'text-[var(--status-warn)]'
      : state.statusTone === 'err' ? 'text-[var(--status-err)]'
        : 'text-[var(--arc-text-secondary)]',
);

onMounted(() => { refreshCaptureState(state); });
const onRefresh = () => { refreshCaptureState(state); };
const onStart = () => { startCaptureAction(state); };
const onStop = () => { stopCaptureAction(state); };
const onGenerate = () => { generateMarkdownAction(state); };
const onCopy = () => { void copyReportAction(state, reportTextarea.value); };
</script>

<template>
  <div class="flex flex-col gap-3 p-3 min-w-0 flex-1 overflow-y-auto overflow-x-hidden font-mono text-xs">
    <div class="bg-[var(--arc-block)] border border-[var(--arc-hairline)] rounded-[12px] p-3 flex flex-col gap-2 min-w-0">
      <div class="flex flex-wrap items-center justify-between gap-2 min-w-0">
        <div class="flex flex-wrap items-center gap-2 min-w-0">
          <span
            class="w-2 h-2 rounded-full shrink-0"
            :class="state.isCapturing ? 'bg-[var(--accent)]' : state.available ? 'bg-[var(--status-ok)]' : 'bg-[var(--arc-text-muted)]'"
          />
          <span class="text-[var(--arc-text-primary)] font-bold">
            {{ state.available ? 'ARC-137 доступен' : 'ARC-137 недоступен' }}
          </span>
          <span class="text-[var(--arc-text-muted)]">
            {{ state.isCapturing ? 'Захват активен' : 'Захват неактивен' }}
          </span>
        </div>
        <button
          type="button"
          @click="onRefresh"
          class="min-h-[44px] px-3 rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-plane)] text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition-colors cursor-pointer shrink-0"
        >Обновить</button>
      </div>
      <p v-if="!state.available" class="text-[var(--status-warn)] leading-relaxed break-words">{{ ARC137_UNAVAILABLE_MESSAGE }}</p>
    </div>

    <div class="bg-[var(--arc-plane)] border border-[var(--arc-divider)] rounded-[10px] px-3 py-2 text-[var(--arc-text-secondary)] leading-relaxed break-words">
      Отчёт захвата хранится в памяти. Экспортируйте его до выхода из Core, потому что handle и буферы удаляются при финальном размонтировании рантайма.
    </div>

    <div class="grid grid-cols-1 min-[360px]:grid-cols-2 gap-2 min-w-0">
      <button type="button" @click="onStart" :disabled="!state.available || state.isCapturing"
        class="min-h-[44px] px-3 rounded-[10px] border border-[var(--accent)] bg-[var(--arc-selected)] text-[var(--arc-text-primary)] font-medium hover:bg-[var(--arc-hover)] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed break-words">Старт захвата</button>
      <button type="button" @click="onStop" :disabled="!state.available || !state.isCapturing"
        class="min-h-[44px] px-3 rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] text-[var(--arc-text-primary)] font-medium hover:bg-[var(--arc-hover)] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed break-words">Стоп захвата</button>
      <button type="button" @click="onGenerate" :disabled="!state.available"
        class="min-h-[44px] px-3 rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] text-[var(--arc-text-primary)] font-medium hover:bg-[var(--arc-hover)] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed break-words">Сформировать Markdown</button>
      <button type="button" @click="onCopy" :disabled="!state.reportMarkdown"
        class="min-h-[44px] px-3 rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-block)] text-[var(--arc-text-primary)] font-medium hover:bg-[var(--arc-hover)] transition-colors cursor-pointer disabled:opacity-45 disabled:cursor-not-allowed break-words">Копировать отчёт</button>
    </div>

    <div v-if="state.statusMessage" class="bg-[var(--arc-block)] border border-[var(--arc-hairline)] rounded-[10px] px-3 py-2 leading-relaxed break-words" :class="statusToneClass">
      {{ state.statusMessage }}
    </div>

    <div class="flex flex-col gap-1.5 min-w-0">
      <div class="flex items-center justify-between gap-2 text-[var(--arc-text-muted)]">
        <span>Markdown-отчёт</span>
        <span class="tabular-nums">{{ state.reportMarkdown.length }} симв.</span>
      </div>
      <textarea
        ref="reportTextarea"
        :value="state.reportMarkdown"
        readonly
        rows="10"
        spellcheck="false"
        autocomplete="off"
        autocorrect="off"
        autocapitalize="off"
        aria-label="Markdown-отчёт ARC-137"
        placeholder="Нажмите «Сформировать Markdown», чтобы получить полный отчёт захвата."
        class="w-full min-w-0 min-h-[180px] rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-input)] p-2.5 font-mono text-xs text-[var(--arc-text-primary)] leading-relaxed whitespace-pre overflow-auto select-text resize-y focus:outline-none focus:border-[var(--accent)]"
      />
      <p v-if="state.showManualSelectHint" class="text-[var(--status-warn)] leading-relaxed break-words">
        Ручное копирование: удерживайте палец на выделенном тексте в поле выше и выберите «Копировать».
      </p>
    </div>
  </div>
</template>
