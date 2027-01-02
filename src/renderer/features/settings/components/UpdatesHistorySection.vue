<template>
  <div
    ref="scrollContainer"
    class="settings-scroll-container flex-1 min-h-0 h-full overflow-y-auto arc-scroll bg-transparent text-[var(--arc-text-primary)] px-3 sm:px-6 md:pl-10 md:pr-8 lg:pl-12 lg:pr-10 pt-5 sm:pt-7 pb-24 select-none"
    @scroll="onScroll"
  >
    <div :class="getSectionMaxWidthClass(currentSectionId)" class="w-full mx-auto flex flex-col gap-5 sm:gap-6 pb-12">
      <SettingsSectionHeader
        variant="workspace"
        :categoryLabel="isEn ? 'Updates' : 'Обновления'"
        :title="isTimeline
          ? (isEn ? 'Release History' : 'История изменений')
          : (isEn ? 'A.R.C. Updates' : 'Обновления A.R.C.')"
        :description="isTimeline
          ? (isEn ? 'Filterable changelog of releases, voice updates, and stability fixes.' : 'Список изменений по версиям: голос, интерфейс и исправления стабильности.')
          : (isEn ? 'Installed version, update check, and release checklist.' : 'Установленная версия, проверка обновлений и проверочный чеклист.')"
        :statusLabel="headerStatus.label"
        :statusTone="headerStatus.tone"
        :blockCountText="isTimeline ? (isEn ? `${filteredReleases.length} releases` : `${filteredReleases.length} версий`) : (isEn ? 'Current build' : 'Текущая версия')"
        :compactOnMobile="true"
        :icon="Sparkles"
      >
        <template #actions>
          <div class="flex flex-wrap items-center gap-2 shrink-0">
            <a
              v-if="!isTimeline"
              href="/arc-system-tests.html"
              target="_blank"
              rel="noopener noreferrer"
              class="min-h-[44px] sm:min-h-[36px] flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] bg-[var(--arc-rail)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] transition cursor-pointer no-underline"
              :title="isEn ? 'Open verification checklist' : 'Открыть проверочный чеклист'"
            >
              <ClipboardList class="w-3.5 h-3.5 text-[var(--status-ok)]" />
              <span>{{ isEn ? 'Verification Checklist' : 'Проверочный чеклист' }}</span>
            </a>

            <button
              v-if="isTimeline"
              type="button"
              @click="copyLatestReleaseNotes"
              class="min-h-[44px] sm:min-h-[36px] flex items-center gap-1.5 px-3 py-1.5 rounded-[10px] bg-[var(--arc-rail)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] text-xs font-sans font-medium text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] transition cursor-pointer"
              :title="isEn ? 'Copy release notes' : 'Скопировать описание релиза'"
            >
              <Check v-if="copied" class="w-3.5 h-3.5 text-[var(--status-ok)]" />
              <Copy v-else class="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{{ copied ? (isEn ? 'Copied' : 'Скопировано') : (isEn ? 'Copy Log' : 'Копировать') }}</span>
            </button>
          </div>
        </template>
        <template v-if="!isTimeline" #summary>
          <SettingsSummaryStrip :items="summaryItems" />
        </template>
      </SettingsSectionHeader>

      <!-- Page 1: Current Build Status -->
      <section v-if="currentSectionId === 'section-updates-latest'" id="section-updates-latest" class="scroll-mt-14 flex flex-col gap-6">
        <SettingsGroup
          indexLabel="01"
          :title="isEn ? 'Installed Version' : 'Установленная версия'"
          :description="isEn ? 'Current version info and active voice models' : 'Сведения о текущей версии и используемых голосовых моделях'"
          :badgeText="`v${CURRENT_ARC_VERSION}`"
        >
          <div class="rounded-[12px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] p-3.5 sm:p-4 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-2.5 sm:gap-3 text-xs font-mono text-[var(--arc-text-muted)]">
            <div class="flex flex-col items-start sm:flex-row sm:flex-wrap sm:items-center gap-2">
              <StatusBadge :status="statusBadgeTone" :label="presentation.statusText" />
              <span class="hidden sm:inline" aria-hidden="true">·</span>
              <div class="flex flex-wrap items-center gap-x-2 gap-y-1">
                <span>{{ isEn ? 'Releases logged:' : 'Версий в журнале:' }} {{ ARC_RELEASES.length }}</span>
                <span aria-hidden="true">·</span>
                <span>{{ isEn ? 'Total changes:' : 'Всего изменений:' }} {{ totalChangesCount }}</span>
              </div>
            </div>
            <div class="flex flex-wrap items-center gap-x-2 gap-y-1 pt-2 lg:pt-0 border-t border-[var(--arc-divider)] lg:border-t-0">
              <span>STT: GigaAM CTC 220M</span>
              <span aria-hidden="true">·</span>
              <span>TTS: Silero v5.6</span>
            </div>
          </div>

          <AppUpdatesSection embedded />
        </SettingsGroup>
      </section>

      <!-- Page 2: Filter & Timeline -->
      <section v-else-if="currentSectionId === 'section-updates-timeline'" id="section-updates-timeline" class="scroll-mt-14">
        <SettingsGroup
          indexLabel="02"
          :title="isEn ? 'Changelog' : 'Хронология релизов'"
          :description="isEn ? 'Filter releases by category or keyword' : 'Поиск и фильтр изменений по подсистемам'"
          :badgeText="`${filteredReleases.length} / ${ARC_RELEASES.length}`"
        >
          <div class="flex flex-col gap-4">
            <div class="flex flex-col sm:flex-row sm:items-center justify-between gap-3 bg-[var(--arc-block)] border border-[var(--arc-hairline)] rounded-[12px] p-3">
              <div class="flex flex-wrap items-center gap-1 bg-[var(--arc-rail)] p-1 rounded-[10px] border border-[var(--arc-hairline)]">
                <button
                  v-for="tab in UPDATE_FILTER_OPTIONS"
                  :key="tab.id"
                  type="button"
                  @click="activeFilter = tab.id"
                  class="min-h-[44px] sm:min-h-[34px] px-3 py-1.5 rounded-[8px] text-xs font-sans font-medium transition cursor-pointer"
                  :class="activeFilter === tab.id
                    ? 'bg-[var(--arc-selected)] text-[var(--arc-text-primary)] font-semibold border border-[var(--arc-hairline)]'
                    : 'text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] border border-transparent'"
                >
                  {{ isEn ? tab.labelEn : tab.labelRu }}
                </button>
              </div>

              <div class="relative w-full sm:w-64">
                <input
                  v-model="filterQuery"
                  type="text"
                  :placeholder="isEn ? 'Filter by version or module...' : 'Поиск по версии или узлу...'"
                  class="w-full bg-[var(--arc-input)] border border-[var(--arc-hairline)] focus:border-[var(--accent)] rounded-[10px] pl-8 pr-7 py-1.5 text-xs font-mono text-[var(--arc-text-primary)] placeholder:text-[var(--arc-text-muted)] outline-none transition"
                />
                <Search class="w-3.5 h-3.5 text-[var(--arc-text-muted)] absolute left-2.5 top-1/2 -translate-y-1/2" />
                <button
                  v-if="filterQuery"
                  type="button"
                  @click="filterQuery = ''"
                  class="absolute right-2 top-1/2 -translate-y-1/2 text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] cursor-pointer"
                >
                  <X class="w-3.5 h-3.5" />
                </button>
              </div>
            </div>

            <div
              v-if="filteredReleases.length === 0"
              class="rounded-[12px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] p-8 text-center flex flex-col items-center gap-2"
            >
              <span class="text-sm font-sans text-[var(--arc-text-primary)]">
                {{ isEn ? 'No matching release entries found' : 'Записи в журнале обновлений не найдены' }}
              </span>
              <span class="text-xs font-mono text-[var(--arc-text-muted)]">
                {{ isEn ? 'Try clearing the search filter or selecting All categories.' : 'Попробуйте сбросить поисковый запрос или выбрать категорию «Все».' }}
              </span>
            </div>

            <div
              v-for="rel in filteredReleases"
              :key="rel.version"
              class="rounded-[12px] bg-[var(--arc-block)] border border-[var(--arc-hairline)] overflow-hidden transition"
            >
              <div
                @click="toggleExpand(rel.version)"
                class="p-5 flex items-start justify-between gap-4 cursor-pointer hover:bg-[var(--arc-hover)] transition border-b border-[var(--arc-divider)]"
              >
                <div class="flex flex-col gap-1.5 min-w-0">
                  <div class="flex flex-wrap items-center gap-2 text-xs font-mono text-[var(--arc-text-muted)]">
                    <span class="text-[var(--accent)] font-semibold">v{{ rel.version }}</span>
                    <span aria-hidden="true">·</span>
                    <span>{{ isEn ? rel.dateEn : rel.dateRu }}</span>
                    <span aria-hidden="true">·</span>
                    <span>build {{ rel.buildHash }}</span>
                    <template v-if="rel.version === CURRENT_ARC_VERSION">
                      <span aria-hidden="true">·</span>
                      <StatusBadge status="ok" :label="isEn ? 'INSTALLED' : 'УСТАНОВЛЕНО'" />
                    </template>
                  </div>

                  <h3 class="text-base font-sans font-semibold text-[var(--arc-text-primary)]">
                    {{ isEn ? rel.titleEn : rel.titleRu }}
                  </h3>

                  <p class="text-xs font-sans text-[var(--arc-text-secondary)] leading-relaxed">
                    {{ isEn ? rel.summaryEn : rel.summaryRu }}
                  </p>
                </div>

                <button
                  type="button"
                  class="min-h-[44px] min-w-[44px] sm:min-h-[34px] sm:min-w-[34px] flex items-center justify-center p-1.5 rounded-[8px] bg-[var(--arc-rail)] border border-[var(--arc-hairline)] text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] shrink-0 mt-1 cursor-pointer"
                  :aria-label="expandedVersions[rel.version] ? 'Collapse' : 'Expand'"
                >
                  <ChevronDown
                    class="w-4 h-4 transition-transform duration-200"
                    :class="expandedVersions[rel.version] ? 'rotate-180 text-[var(--accent)]' : ''"
                  />
                </button>
              </div>

              <div v-if="expandedVersions[rel.version]" class="p-5 flex flex-col gap-4 bg-[var(--arc-plane)]">
                <div class="rounded-[12px] bg-[var(--arc-rail)] border border-[var(--arc-hairline)] p-4 flex flex-col gap-2">
                  <div class="text-xs font-mono text-[var(--arc-text-muted)]">
                    {{ isEn ? 'Key Highlights' : 'Ключевые изменения релиза' }}
                  </div>
                  <ul class="flex flex-col gap-1.5">
                    <li
                      v-for="(hl, idx) in (isEn ? rel.highlightsEn : rel.highlightsRu)"
                      :key="idx"
                      class="flex items-start gap-2.5 text-xs font-sans text-[var(--arc-text-primary)]"
                    >
                      <span class="w-1.5 h-1.5 rounded-full bg-[var(--accent)] mt-1.5 shrink-0"></span>
                      <span>{{ hl }}</span>
                    </li>
                  </ul>
                </div>

                <div class="flex flex-col divide-y divide-[var(--arc-divider)] border border-[var(--arc-hairline)] rounded-[12px] bg-[var(--arc-block)]">
                  <div
                    v-for="item in rel.filteredChanges"
                    :key="item.id"
                    class="p-3.5 flex flex-col gap-1"
                  >
                    <div class="flex flex-wrap items-center gap-2 text-xs font-mono">
                      <span class="w-1.5 h-1.5 rounded-full shrink-0" :class="CHANGE_TYPE_META[item.type].dotClass"></span>
                      <span :class="CHANGE_TYPE_META[item.type].textClass">{{ isEn ? CHANGE_TYPE_META[item.type].labelEn : CHANGE_TYPE_META[item.type].labelRu }}</span>
                      <span class="text-[var(--arc-text-muted)]" aria-hidden="true">·</span>
                      <span class="text-[var(--arc-text-muted)]">{{ item.subsystem }}</span>
                    </div>
                    <div class="text-xs font-sans font-semibold text-[var(--arc-text-primary)]">
                      {{ isEn ? item.titleEn : item.titleRu }}
                    </div>
                    <div class="text-xs font-sans text-[var(--arc-text-secondary)] leading-relaxed">
                      {{ isEn ? item.detailsEn : item.detailsRu }}
                    </div>
                  </div>
                </div>
              </div>
            </div>
          </div>
        </SettingsGroup>
      </section>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, nextTick, onMounted, onUnmounted } from 'vue';
import { useSettingsStore } from '../stores/settings.store';
import { useSettingsNav, resolveTabAndSection } from '../composables/useSettingsNav';
import SettingsSectionHeader from './SettingsSectionHeader.vue';
import SettingsGroup from './primitives/SettingsGroup.vue';
import SettingsSummaryStrip from './primitives/SettingsSummaryStrip.vue';
import StatusBadge from './primitives/StatusBadge.vue';
import AppUpdatesSection from './sections/general/AppUpdatesSection.vue';
import { ARC_RELEASES, CURRENT_ARC_VERSION, CURRENT_ARC_BUILD } from '../config/releases.registry';
import { getSectionMaxWidthClass } from '../config/settings-layout.registry';
import {
  UPDATE_FILTER_OPTIONS,
  CHANGE_TYPE_META,
  getUpdatesPresentation,
  filterReleaseEntries,
  mapAutoUpdatePhaseToCheckState,
  type UpdatesFilterId,
  type UpdateCheckState
} from '../logic/updates-status';
import type { AutoUpdateState } from '../../../../shared/config/updater';
import { Copy, Check, Search, X, ChevronDown, ClipboardList, Sparkles } from 'lucide-vue-next';

const VALID_SECTIONS = ['section-updates-latest', 'section-updates-timeline'] as const;

const store = useSettingsStore();
const scrollContainer = ref<HTMLElement | null>(null);
const { activeSection, saveSectionScroll, getSectionScroll } = useSettingsNav();
const isEn = computed(() => store.language === 'EN');

const currentSectionId = computed(() => {
  const resolved = resolveTabAndSection('updates', activeSection.value);
  if (resolved.tab === 'updates' && (VALID_SECTIONS as readonly string[]).includes(resolved.sectionId)) {
    return resolved.sectionId;
  }
  return 'section-updates-latest';
});

const isTimeline = computed(() => currentSectionId.value === 'section-updates-timeline');

const statusBadgeTone = computed<'off' | 'ok' | 'warn' | 'err'>(() => {
  const tone = headerStatus.value.tone;
  if (tone === 'ok' || tone === 'warn' || tone === 'err') return tone;
  return 'off';
});

function onScroll(e: Event) {
  const el = e.currentTarget as HTMLElement | null;
  if (!el) return;
  saveSectionScroll(currentSectionId.value, el.scrollTop);
}

watch(currentSectionId, async (newSec) => {
  await nextTick();
  if (!scrollContainer.value) return;
  if (!store.pendingHighlightId && !store.pendingHighlightQuery) {
    scrollContainer.value.scrollTop = getSectionScroll(newSec);
  }
});

let unsubscribeUpdateStatus: (() => void) | null = null;
const activeFilter = ref<UpdatesFilterId>('all');
const filterQuery = ref('');
const isChecking = ref(false);
const copied = ref(false);
const lastCheckedTime = ref('');
const checkState = ref<UpdateCheckState>('idle');
const latestVersion = ref('');
const updateError = ref('');
const downloadPercent = ref(0);
const expandedVersions = ref<Record<string, boolean>>({ [CURRENT_ARC_VERSION]: true, '1.0.11': true });

const totalChangesCount = computed(() => ARC_RELEASES.reduce((acc, r) => acc + r.changes.length, 0));

const presentation = computed(() => getUpdatesPresentation({
  isEn: isEn.value,
  isChecking: isChecking.value,
  checkState: checkState.value,
  latestVersion: latestVersion.value,
  lastCheckedTime: lastCheckedTime.value,
  updateError: updateError.value,
  currentVersion: CURRENT_ARC_VERSION,
  currentBuild: CURRENT_ARC_BUILD,
  releasesCount: ARC_RELEASES.length,
  totalChangesCount: totalChangesCount.value,
  downloadPercent: downloadPercent.value
}));

const headerStatus = computed(() => presentation.value.headerStatus);
const summaryItems = computed(() => presentation.value.summaryItems);
const filteredReleases = computed(() => filterReleaseEntries(ARC_RELEASES, activeFilter.value, filterQuery.value));

function applyLiveUpdateState(next?: AutoUpdateState | null) {
  if (!next || typeof next !== 'object') return;
  checkState.value = mapAutoUpdatePhaseToCheckState(next.phase);
  isChecking.value = next.phase === 'checking';
  latestVersion.value = next.latestVersion || '';
  updateError.value = next.error || '';
  downloadPercent.value = next.percent || 0;
  if (next.lastCheckedAt) {
    const dt = new Date(next.lastCheckedAt);
    lastCheckedTime.value = Number.isNaN(dt.getTime()) ? '' : dt.toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
  }
}

onMounted(async () => {
  if (scrollContainer.value && !store.pendingHighlightId && !store.pendingHighlightQuery) {
    scrollContainer.value.scrollTop = getSectionScroll(currentSectionId.value);
  }
  const api = typeof window !== 'undefined' ? (window as any).api : null;
  if (!api) { checkState.value = 'no-ipc'; return; }
  if (typeof api.onUpdateStatus === 'function') {
    unsubscribeUpdateStatus = api.onUpdateStatus((next: AutoUpdateState) => applyLiveUpdateState(next));
  }
  if (typeof api.getUpdateState === 'function') {
    try { applyLiveUpdateState(await api.getUpdateState()); } catch {}
  }
});

onUnmounted(() => {
  if (unsubscribeUpdateStatus) { unsubscribeUpdateStatus(); unsubscribeUpdateStatus = null; }
});

function toggleExpand(version: string) {
  expandedVersions.value[version] = !expandedVersions.value[version];
}

async function checkForUpdates() {
  if (isChecking.value) return;
  const api = typeof window !== 'undefined' ? (window as any).api : null;
  if (!api || typeof api.checkForUpdates !== 'function') { checkState.value = 'no-ipc'; return; }
  isChecking.value = true;
  updateError.value = '';
  try {
    const res = await api.checkForUpdates();
    if (typeof api.getUpdateState === 'function') { applyLiveUpdateState(await api.getUpdateState()); return; }
    lastCheckedTime.value = new Date().toLocaleTimeString('ru-RU', { hour: '2-digit', minute: '2-digit' });
    checkState.value = res?.success ? (res.hasUpdate ? 'update-available' : 'up-to-date') : 'error';
    if (res?.hasUpdate) latestVersion.value = res.latestVersion || '';
    else if (!res?.success) updateError.value = res?.error || 'Update check failed';
  } catch (err: any) {
    checkState.value = 'error';
    updateError.value = err?.message || 'Update check failed';
  } finally {
    isChecking.value = false;
  }
}

async function copyLatestReleaseNotes() {
  const latest = ARC_RELEASES[0];
  if (!latest) return;
  const lines = [
    `A.R.C. v${latest.version} (build ${latest.buildHash}) — ${latest.titleRu}`,
    latest.summaryRu,
    ...latest.changes.map((c) => `- [${c.subsystem}] ${c.titleRu}: ${c.detailsRu}`)
  ].join('\n');
  try {
    if ((window as any).api?.writeClipboard) {
      await (window as any).api.writeClipboard(lines);
    } else if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(lines);
    }
    copied.value = true;
    setTimeout(() => { copied.value = false; }, 2000);
  } catch {}
}
</script>

