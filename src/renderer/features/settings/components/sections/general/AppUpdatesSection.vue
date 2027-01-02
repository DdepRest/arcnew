<template>
  <component :is="embedded ? 'div' : 'section'" :id="embedded ? undefined : 'section-app-updates'" :class="embedded ? '' : 'scroll-mt-14 flex flex-col gap-5 sm:gap-6 text-[var(--arc-text-primary)]'">
    <SettingsSectionHeader
      v-if="!embedded"
      variant="workspace"
      categoryLabel="Общие · Подсистема 08"
      title="Обновления системы"
      description="Автоматическое обновление ядра A.R.C. из GitHub Releases (DdepRest/arcnew) без затрагивания базы data, Python и голосовых моделей."
      :statusLabel="headerStatus.label"
      :statusTone="headerStatus.tone"
      blockCountText="1 функциональная группа"
      :compactOnMobile="true"
      :icon="RefreshCw"
    >
      <template #summary>
        <SettingsSummaryStrip :items="summaryItems" />
      </template>
    </SettingsSectionHeader>

    <component :is="embedded ? SettingsBlock : SettingsGroup" v-bind="groupBind">
      <SettingsBlock v-if="!embedded">
        <SettingsRow
          id="general.app.updates"
          layout="adaptive"
          label="Автообновление A.R.C."
          :description="rowDescription"
          data-search="обновление версия релиз github update changelog check автообновление"
        >
          <button
            type="button"
            :disabled="isBusy"
            @click="checkUpdates"
            class="min-h-[44px] sm:min-h-[36px] px-4 py-1.5 rounded-[10px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] hover:border-[rgba(var(--accent-rgb),0.4)] transition-all duration-200 flex items-center gap-2 cursor-pointer disabled:opacity-50 shrink-0"
          >
            <RefreshCw class="w-3.5 h-3.5 text-[var(--accent)]" :class="{ 'animate-spin': state.phase === 'checking' || state.phase === 'verifying' }" />
            <span>{{ checkButtonLabel }}</span>
          </button>
        </SettingsRow>
        <template #footer>
          <CrossLink
            tab="updates"
            sectionId="section-updates-latest"
            label="Открыть вкладку Обновления → История релизов"
            description="Подробная хронология всех сборок и чеклист физ-тестирования"
          />
        </template>
      </SettingsBlock>

      <SettingsRow
        v-else
        id="updates.app.check"
        layout="adaptive"
        data-setting-id="updates.app.check"
        label="Автообновление A.R.C."
        :description="rowDescription"
        data-search="обновление версия релиз github update changelog check general.app.updates проверить обновления автообновление"
      >
        <button
          type="button"
          :disabled="isBusy"
          @click="checkUpdates"
          class="min-h-[44px] sm:min-h-[36px] px-4 py-1.5 rounded-[10px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] hover:border-[rgba(var(--accent-rgb),0.4)] transition-all duration-200 flex items-center gap-2 cursor-pointer disabled:opacity-50 shrink-0"
        >
          <RefreshCw class="w-3.5 h-3.5 text-[var(--accent)]" :class="{ 'animate-spin': state.phase === 'checking' || state.phase === 'verifying' }" />
          <span>{{ checkButtonLabel }}</span>
        </button>
      </SettingsRow>

      <!-- Up to date -->
      <div v-if="state.phase === 'up-to-date'" class="mx-4 sm:mx-5 mb-4 p-3 rounded-[10px] bg-[var(--arc-well)] border border-[var(--status-ok)]/40 flex items-center gap-2.5 text-xs font-mono text-[var(--status-ok)]">
        <CheckCircle2 class="w-4 h-4 shrink-0" />
        <span>Установлена последняя версия (v{{ state.currentVersion }}). Обновлений не требуется.</span>
      </div>

      <!-- Error -->
      <div v-else-if="state.phase === 'error'" class="mx-4 sm:mx-5 mb-4 p-3 rounded-[10px] bg-[var(--arc-well)] border border-[var(--status-err)]/40 flex flex-wrap items-center justify-between gap-2.5 text-xs font-mono text-[var(--status-err)]">
        <div class="flex items-center gap-2.5 min-w-0">
          <AlertCircle class="w-4 h-4 shrink-0" />
          <span class="break-words">{{ state.error || 'Не удалось проверить обновления (проверьте сеть).' }}</span>
        </div>
        <button
          v-if="state.latestVersion && state.canAutoInstall"
          type="button"
          @click="startDownload"
          class="min-h-[34px] px-3 py-1 rounded-[8px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] cursor-pointer shrink-0"
        >
          Повторить загрузку
        </button>
      </div>

      <!-- Downloading -->
      <div v-else-if="state.phase === 'downloading'" class="mx-4 sm:mx-5 mb-4 p-4 rounded-[12px] bg-[var(--arc-well)] border border-[var(--status-warn)]/40 flex flex-col gap-3">
        <div class="flex items-center justify-between gap-3">
          <div class="flex items-center gap-2 text-xs font-mono font-semibold text-[var(--status-warn)]">
            <Download class="w-4 h-4 shrink-0 animate-pulse" />
            <span>Загрузка v{{ state.latestVersion }} в фоне... {{ progressPercent }}%</span>
          </div>
          <button
            type="button"
            @click="cancelDownload"
            class="min-h-[34px] px-3 py-1 rounded-[8px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <X class="w-3.5 h-3.5" />
            <span>Отменить</span>
          </button>
        </div>
        <div
          class="w-full h-1.5 rounded-full bg-[var(--arc-plane)] border border-[var(--arc-hairline)] overflow-hidden"
          role="progressbar"
          :aria-valuenow="progressPercent"
          aria-valuemin="0"
          aria-valuemax="100"
        >
          <div
            class="h-full bg-[var(--accent)] transition-all duration-200"
            :style="{ width: `${progressPercent}%` }"
          ></div>
        </div>
        <div class="flex flex-wrap items-center justify-between gap-2 text-xs font-mono text-[var(--arc-text-muted)]">
          <span>{{ downloadBytesLabel }}</span>
          <span v-if="speedLabel">{{ speedLabel }}</span>
        </div>
      </div>

      <!-- Verifying -->
      <div v-else-if="state.phase === 'verifying'" class="mx-4 sm:mx-5 mb-4 p-3 rounded-[10px] bg-[var(--arc-well)] border border-[var(--status-warn)]/40 flex items-center gap-2.5 text-xs font-mono text-[var(--status-warn)]">
        <ShieldCheck class="w-4 h-4 shrink-0 animate-pulse" />
        <span>Проверка целостности (SHA / PE) пакета v{{ state.latestVersion }}...</span>
      </div>

      <!-- Ready / Installing -->
      <div v-else-if="state.phase === 'ready' || state.phase === 'installing'" class="mx-4 sm:mx-5 mb-4 p-4 rounded-[12px] bg-[var(--arc-well)] border border-[var(--status-ok)]/40 flex flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-2 text-xs font-mono font-semibold text-[var(--status-ok)]">
            <ShieldCheck class="w-4 h-4 shrink-0" />
            <span>
              {{ state.phase === 'installing'
                ? `Запуск установщика v${state.latestVersion}...`
                : `v${state.latestVersion} скачана и проверена (${verificationLabel})` }}
            </span>
          </div>
          <button
            type="button"
            :disabled="state.phase === 'installing'"
            @click="installNow"
            class="min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 rounded-[8px] bg-[var(--accent)] text-[var(--arc-frame)] font-sans font-semibold text-xs flex items-center gap-1.5 hover:opacity-90 transition cursor-pointer disabled:opacity-60 shrink-0"
          >
            <RotateCw class="w-3.5 h-3.5" :class="{ 'animate-spin': state.phase === 'installing' }" />
            <span>{{ state.phase === 'installing' ? 'Перезапуск...' : 'Перезапустить и обновить' }}</span>
          </button>
        </div>
        <div class="text-xs font-mono text-[var(--arc-text-muted)]">
          База data, Python-окружение и голосовые модели Silero/Sherpa не будут затронуты.
        </div>
        <div v-if="state.changelog" class="flex flex-col gap-1.5">
          <span class="text-xs font-mono text-[var(--arc-text-secondary)]">Журнал изменений:</span>
          <pre class="text-xs font-mono whitespace-pre-wrap text-[var(--arc-text-secondary)] max-h-48 overflow-y-auto arc-scroll bg-[var(--arc-plane)] p-3 rounded-[8px] border border-[var(--arc-hairline)]">{{ state.changelog }}</pre>
        </div>
      </div>

      <!-- Available (not yet downloaded) -->
      <div v-else-if="state.phase === 'available'" class="mx-4 sm:mx-5 mb-4 p-4 rounded-[12px] bg-[var(--arc-well)] border border-[rgba(var(--accent-rgb),0.35)] flex flex-col gap-3">
        <div class="flex flex-wrap items-center justify-between gap-3">
          <div class="flex items-center gap-2 text-xs font-mono font-semibold text-[var(--accent)]">
            <Download class="w-4 h-4 shrink-0" />
            <span>Доступна новая версия: v{{ state.latestVersion }}</span>
          </div>
          <div class="flex flex-wrap items-center gap-2">
            <button
              v-if="state.canAutoInstall && state.isPackaged"
              type="button"
              @click="startDownload"
              class="min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 rounded-[8px] bg-[var(--accent)] text-[var(--arc-frame)] font-sans font-semibold text-xs flex items-center gap-1.5 hover:opacity-90 transition cursor-pointer shrink-0"
            >
              <Download class="w-3.5 h-3.5" />
              <span>Скачать в фоне</span>
            </button>
            <a
              v-if="safeReleaseUrl"
              :href="safeReleaseUrl"
              target="_blank"
              rel="noopener noreferrer"
              class="min-h-[44px] sm:min-h-[36px] px-3.5 py-1.5 rounded-[8px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-[var(--arc-text-primary)] font-sans font-medium text-xs flex items-center gap-1.5 hover:bg-[var(--arc-hover)] transition cursor-pointer no-underline shrink-0"
            >
              <span>Открыть релиз</span>
              <ExternalLink class="w-3.5 h-3.5" />
            </a>
          </div>
        </div>
        <div v-if="!state.isPackaged" class="text-xs font-mono text-[var(--arc-text-muted)]">
          Запущена dev-сборка: автоустановка отключена, чтобы не перезаписать исходники. Скачайте Setup .exe из релиза.
        </div>
        <div v-else-if="!state.canAutoInstall" class="text-xs font-mono text-[var(--status-warn)]">
          Автоустановка недоступна: в релизе нет Setup .exe или манифеста контрольных сумм (SHA256SUMS.txt / latest.yml).
        </div>
        <div v-if="state.changelog" class="flex flex-col gap-1.5">
          <span class="text-xs font-mono text-[var(--arc-text-secondary)]">Журнал изменений:</span>
          <pre class="text-xs font-mono whitespace-pre-wrap text-[var(--arc-text-secondary)] max-h-48 overflow-y-auto arc-scroll bg-[var(--arc-plane)] p-3 rounded-[8px] border border-[var(--arc-hairline)]">{{ state.changelog }}</pre>
        </div>
      </div>
    </component>
  </component>
</template>

<script setup lang="ts">
import { ref, computed, onMounted, onUnmounted } from 'vue';
import { RefreshCw, Download, ExternalLink, CheckCircle2, AlertCircle, ShieldCheck, RotateCw, X } from 'lucide-vue-next';
import SettingsSectionHeader from '../../SettingsSectionHeader.vue';
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import SettingsSummaryStrip, { type SummaryStripItem } from '../../primitives/SettingsSummaryStrip.vue';
import CrossLink from '../../primitives/CrossLink.vue';
import {
  createInitialUpdateState,
  formatUpdateBytes,
  isAllowedGitHubUrl,
  type AutoUpdateState
} from '../../../../../../shared/config/updater';

const props = withDefaults(defineProps<{
  embedded?: boolean;
}>(), {
  embedded: false
});

const state = ref<AutoUpdateState>(createInitialUpdateState('1.0.12', false));
let unsubscribe: (() => void) | null = null;

const progressPercent = computed(() => Math.max(0, Math.min(100, Math.round(state.value.percent || 0))));
const isBusy = computed(() =>
  state.value.phase === 'checking' ||
  state.value.phase === 'downloading' ||
  state.value.phase === 'verifying' ||
  state.value.phase === 'installing'
);

const safeReleaseUrl = computed(() =>
  isAllowedGitHubUrl(state.value.releaseUrl) ? state.value.releaseUrl : ''
);

const downloadBytesLabel = computed(() => {
  const got = formatUpdateBytes(state.value.downloadedBytes);
  return state.value.totalBytes > 0 ? `${got} / ${formatUpdateBytes(state.value.totalBytes)}` : got;
});

const speedLabel = computed(() =>
  state.value.bytesPerSecond > 0 ? `${formatUpdateBytes(state.value.bytesPerSecond)}/с` : ''
);

const verificationLabel = computed(() => {
  if (state.value.verificationMethod === 'sha256') return 'SHA-256 + PE';
  if (state.value.verificationMethod === 'sha512') return 'SHA-512 + PE';
  return 'проверено';
});

const checkButtonLabel = computed(() => {
  if (state.value.phase === 'checking') return 'Проверка...';
  if (state.value.phase === 'downloading') return `Загрузка ${progressPercent.value}%`;
  if (state.value.phase === 'verifying') return 'Проверка хэша...';
  if (state.value.phase === 'installing') return 'Установка...';
  return 'Проверить обновления';
});

const rowDescription = computed(() => {
  const base = `Установлена v${state.value.currentVersion} · Канал DdepRest/arcnew`;
  return state.value.isPackaged ? `${base} · автопроверка и фоновая загрузка` : `${base} · dev-режим (только проверка)`;
});

const groupBind = computed(() => props.embedded
  ? {}
  : {
      indexLabel: '01',
      title: 'Версия и дистрибутив',
      description: 'Синхронизация с GitHub Releases (DdepRest/arcnew) и фоновая загрузка обновлений ядра.',
      badgeText: `v${state.value.currentVersion}`
    }
);

const headerStatus = computed(() => {
  switch (state.value.phase) {
    case 'checking': return { label: 'ПРОВЕРКА...', tone: 'warn' as const };
    case 'downloading': return { label: `ЗАГРУЗКА ${progressPercent.value}%`, tone: 'warn' as const };
    case 'verifying': return { label: 'ПРОВЕРКА ХЭША...', tone: 'warn' as const };
    case 'ready': return { label: `ГОТОВО · v${state.value.latestVersion}`, tone: 'ok' as const };
    case 'installing': return { label: 'УСТАНОВКА...', tone: 'warn' as const };
    case 'available': return { label: `ДОСТУПНО v${state.value.latestVersion}`, tone: 'warn' as const };
    case 'up-to-date': return { label: `АКТУАЛЬНО · v${state.value.currentVersion}`, tone: 'ok' as const };
    case 'error': return { label: 'ОШИБКА ОБНОВЛЕНИЯ', tone: 'err' as const };
    default: return { label: `v${state.value.currentVersion}`, tone: 'accent' as const };
  }
});

const summaryItems = computed<SummaryStripItem[]>(() => [
  { label: 'Текущая версия', value: `v${state.value.currentVersion}`, valueKind: 'code', detail: state.value.isPackaged ? 'Установленная сборка' : 'Dev-окружение', tone: 'accent' },
  { label: 'Канал релизов', value: 'GitHub Releases', valueKind: 'prose', detail: 'DdepRest/arcnew', tone: 'default' },
  {
    label: 'Статус',
    value: checkButtonLabel.value === 'Проверить обновления'
      ? (state.value.phase === 'up-to-date' ? 'Актуально' : state.value.phase === 'ready' ? `Готово v${state.value.latestVersion}` : state.value.phase === 'available' ? `Доступна v${state.value.latestVersion}` : state.value.phase === 'error' ? 'Сбой' : 'Ожидание')
      : checkButtonLabel.value,
    valueKind: 'prose',
    detail: state.value.phase === 'ready' ? 'Нажмите Перезапустить' : 'Автопроверка раз в час',
    tone: state.value.phase === 'up-to-date' || state.value.phase === 'ready' ? 'ok' : state.value.phase === 'error' ? 'err' : isBusy.value || state.value.phase === 'available' ? 'warn' : 'off'
  },
  { label: 'Данные и модели', value: 'Защищены', valueKind: 'prose', detail: 'data / Python / Silero сохраняются', tone: 'ok' }
]);

function applyState(next?: AutoUpdateState | null) {
  if (next && typeof next === 'object') {
    state.value = next;
  }
}

onMounted(async () => {
  const api = window.api;
  if (api?.getAppVersion) {
    try {
      const ver = await api.getAppVersion();
      if (ver) state.value.currentVersion = ver;
    } catch {}
  }
  if (api?.onUpdateStatus) {
    unsubscribe = api.onUpdateStatus((next) => applyState(next));
  }
  if (api?.getUpdateState) {
    try {
      applyState(await api.getUpdateState());
    } catch {}
  }
});

onUnmounted(() => {
  if (unsubscribe) {
    unsubscribe();
    unsubscribe = null;
  }
});

async function checkUpdates() {
  if (isBusy.value) return;
  const api = window.api;
  if (!api?.checkForUpdates) {
    state.value = { ...state.value, phase: 'error', error: 'Канал проверки обновлений недоступен в текущей среде.' };
    return;
  }
  state.value = { ...state.value, phase: 'checking', error: '' };
  try {
    const res = await api.checkForUpdates();
    if (api.getUpdateState) {
      applyState(await api.getUpdateState());
    } else if (res && res.success) {
      if (res.currentVersion) state.value.currentVersion = res.currentVersion;
      if (res.hasUpdate) {
        state.value = { ...state.value, phase: 'available', latestVersion: res.latestVersion || '', changelog: res.changelog || '', releaseUrl: res.downloadUrl || '' };
      } else {
        state.value = { ...state.value, phase: 'up-to-date' };
      }
    } else {
      state.value = { ...state.value, phase: 'error', error: res?.error || 'Не удалось проверить обновления (проверьте сеть).' };
    }
  } catch (err: any) {
    state.value = { ...state.value, phase: 'error', error: err?.message || 'Не удалось проверить обновления (проверьте сеть).' };
  }
}

async function startDownload() {
  const api = window.api;
  if (!api?.downloadUpdate) return;
  try {
    const res = await api.downloadUpdate();
    if (res?.state) applyState(res.state);
  } catch (err: any) {
    state.value = { ...state.value, phase: 'error', error: err?.message || 'Ошибка запуска загрузки.' };
  }
}

async function cancelDownload() {
  const api = window.api;
  if (!api?.cancelUpdateDownload) return;
  try {
    const res = await api.cancelUpdateDownload();
    if (res?.state) applyState(res.state);
  } catch {}
}

async function installNow() {
  const api = window.api;
  if (!api?.installUpdateNow) return;
  try {
    const res = await api.installUpdateNow();
    if (res?.state) applyState(res.state);
  } catch (err: any) {
    state.value = { ...state.value, phase: 'error', error: err?.message || 'Не удалось запустить установщик.' };
  }
}
</script>
