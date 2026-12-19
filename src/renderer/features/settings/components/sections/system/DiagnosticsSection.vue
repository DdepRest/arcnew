<template>
  <section id="section-diagnostics" class="scroll-mt-14 flex flex-col gap-6 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Система · Подсистема 03"
      title="Диагностика и логи"
      description="Единый центр диагностики рендера и GPU с тремя сценариями (изоляция узких мест, проверка окружения, бенчмарк профилей), живой телеметрией и выгрузкой логов."
      :statusLabel="headerStatus.label"
      :statusTone="headerStatus.tone"
      blockCountText="3 функциональные группы"
      :icon="Activity"
    >
      <template #summary>
        <SettingsSummaryStrip :items="summaryItems" />
      </template>
    </SettingsSectionHeader>

    <div class="flex flex-col gap-7">
      <SettingsGroup
        indexLabel="01"
        title="Диагностика рендера и GPU"
        description="Одна кнопка запускает все проверки по очереди и сохраняет единый HTML-отчёт со скриншотами."
        :badgeText="centerBadgeText"
      >
        <SettingsBlock
          title="Полная диагностика"
          subtitle="Один запуск — общий отчёт"
        >
          <FullDiagnosticsCard />

          <details
            :open="isAdvancedOpen"
            data-testid="advanced-diagnostics-disclosure"
            class="group mx-4 mt-2 mb-3 rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-well)] overflow-hidden"
            @toggle="isAdvancedOpen = ($event.target as HTMLDetailsElement).open"
          >
            <summary class="flex items-center justify-between px-3.5 py-2.5 text-xs font-mono text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] cursor-pointer select-none">
              <span>Отдельные проверки (для разработчиков)</span>
              <span class="transition-transform duration-200 group-open:rotate-180">▼</span>
            </summary>

            <div class="pt-2 border-t border-[var(--arc-divider)] bg-[var(--arc-plane)]">
              <DiagnosticScenarioSelector
                :scenarios="DIAGNOSTIC_SCENARIOS"
                :activeScenario="activeScenario"
                :disabled="isScenarioSelectorDisabled"
                @select="handleSelectScenario"
              />

              <div
                v-if="activeScenarioConfig"
                class="mx-4 mb-1 rounded-[10px] border border-[var(--arc-hairline)] bg-[var(--arc-well)] px-3.5 py-2.5 flex flex-col gap-1"
              >
                <div class="text-xs text-[var(--arc-text-secondary)] leading-relaxed">
                  {{ activeScenarioConfig.description }}
                </div>
                <div class="text-xs font-mono text-[var(--arc-text-muted)]">
                  {{ activeScenarioConfig.durationHint }} · {{ activeScenarioConfig.limitationsNote }}
                </div>
              </div>

              <div
                id="diag-panel-bottleneck-isolation"
                role="tabpanel"
                aria-labelledby="diag-tab-bottleneck-isolation"
                v-show="activeScenario === 'bottleneck-isolation'"
              >
                <MaliBottleneckIsolationCard />
              </div>

              <div
                id="diag-panel-gpu-environment"
                role="tabpanel"
                aria-labelledby="diag-tab-gpu-environment"
                v-show="activeScenario === 'gpu-environment'"
              >
                <UnifiedGpuDiagnosticsCard />
              </div>

              <div
                id="diag-panel-render-benchmark"
                role="tabpanel"
                aria-labelledby="diag-tab-render-benchmark"
                v-show="activeScenario === 'render-benchmark'"
              >
                <DiagnosticsRenderBenchmarkGroup
                  :isDiagLocked="isDiagLocked"
                  :benchmarkTab="benchmarkTab"
                  :activeStage="activeStage"
                  :isSweepRunning="isSweepRunning"
                  :sweepCurrentStage="sweepCurrentStage"
                  :sweepCurrentPreset="sweepCurrentPreset"
                  :sweepProgressPercent="sweepProgressPercent"
                  :sweepRemainingSec="sweepRemainingSec"
                  :report="report"
                  :lastRunOutcome="lastRunOutcome"
                  :lastRunError="lastRunError"
                  :lastRunCoverage="lastRunCoverage"
                  :setDiagnosticStage="setDiagnosticStage"
                  :runDiagnosticSweep="runDiagnosticSweep"
                  :runPresetBenchmark="runPresetBenchmark"
                  @update:benchmarkTab="benchmarkTab = $event"
                />
              </div>
            </div>
          </details>
        </SettingsBlock>
      </SettingsGroup>

      <SettingsGroup
        indexLabel="02"
        title="Мониторинг вычислительных ресурсов"
        description="Живая телеметрия нагрузки процессора, оперативной памяти и процесса приложения"
        :badgeText="hasLiveMetrics ? `CPU ${cpuPercent !== null ? `${cpuPercent}%` : '—'} · RAM ${ramPercent !== null ? `${ramPercent}%` : '—'}` : 'Ожидание замера'"
      >
        <SettingsBlock title="Текущее состояние системы" subtitle="Живая телеметрия ресурсов">
          <SettingsRow
            id="system.diag.status"
            label="Текущее состояние"
            description="Актуальная нагрузка вычислительного контура и потребление оперативной памяти."
            :tech="telemetryTechText"
            data-search="текущее состояние системы cpu ram память нагрузка процесс rss"
          >
            <div class="flex flex-wrap items-center gap-2 shrink-0 font-mono text-xs tabular-nums">
              <span class="px-2.5 py-1 rounded-[8px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-[var(--arc-text-primary)]">CPU {{ cpuPercent !== null ? `${cpuPercent}%` : '—' }}</span>
              <span class="px-2.5 py-1 rounded-[8px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-[var(--arc-text-primary)]">RAM {{ ramPercent !== null ? `${ramPercent}%` : '—' }}</span>
              <span class="px-2.5 py-1 rounded-[8px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-[var(--arc-text-secondary)]">RSS {{ processRssText }}</span>
            </div>
          </SettingsRow>
          <SettingsRow
            id="system.diag.db_engine"
            label="Движок базы данных"
            description="Фактический режим хранения, персистентность и поддержка транзакций."
            :tech="dbDiagTech"
            data-search="движок базы данных sqlite json degraded safe mode acid rollback ограничения"
          >
            <span class="px-2.5 py-1 rounded-[8px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-xs font-mono shrink-0" :class="dbDiagToneClass">
              {{ dbDiagBadge }}
            </span>
          </SettingsRow>
          <SettingsRow
            id="system.diag.build_meta"
            label="Версия и сборка артефакта"
            description="Идентификатор установленной версии A.R.C. и коммита сборки для трассируемости диагностики."
            :tech="buildMetaTech"
            data-search="версия сборка commit sha build metadata артефакт диагностика"
          >
            <span class="px-2.5 py-1 rounded-[8px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-xs font-mono tabular-nums shrink-0 text-[var(--arc-text-primary)]">
              {{ buildIdentityText }}
            </span>
          </SettingsRow>
        </SettingsBlock>
      </SettingsGroup>

      <SettingsGroup
        indexLabel="03"
        title="Инженерный экспорт и отладочные логи"
        description="Выгрузка диагностических слепков, системных журналов и консольной телеметрии FPS"
        :badgeText="store.logFpsToConsole ? 'FPS Лог Вкл' : 'Штатный режим'"
      >
        <SettingsBlock title="Журнал и Отчёт об ошибках" subtitle="Инженерный экспорт">
          <SettingsRow id="system.diag.copy_report" label="Выгрузка диагностического отчёта" description="Формирует технический отчёт о конфигурации, статусах моделей и ошибках для разработчиков." data-search="выгрузка диагностического отчета report copy diagnostics логи ошибки техподдержка">
            <button type="button" @click="handleCopyReport" class="px-4 py-1.5 rounded-[10px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-xs font-mono font-medium text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition-all duration-200 flex items-center gap-1.5 cursor-pointer">
              <FileText class="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{{ isCopied ? '✓ Скопировано' : 'Скопировать отчёт' }}</span>
            </button>
          </SettingsRow>

          <SettingsRow id="system.diag.export_logs" label="Экспорт логов в файл" description="Сохранить файл логов на рабочий стол." data-search="экспорт логов в файл logs export diagnostics log скачать логи">
            <button type="button" @click="exportPerformanceLogs" class="px-4 py-1.5 rounded-[10px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-xs font-mono font-medium text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition-all duration-200 cursor-pointer">
              Скачать arc-diagnostics.log
            </button>
          </SettingsRow>

          <SettingsRow id="system.diag.export_json" label="Экспорт полного отчёта (JSON)" description="Сохранить файл системной диагностики (ОС, GPU, БД, планировщик) через системный диалог." data-search="экспорт диагностики json диагностический отчет system:export-diagnostics">
            <button type="button" :disabled="isExportingDiag" @click="handleExportDiagnostics" class="px-4 py-1.5 rounded-[10px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)] text-xs font-mono font-medium text-[var(--arc-text-primary)] hover:bg-[var(--arc-hover)] transition-all duration-200 flex items-center gap-1.5 cursor-pointer disabled:opacity-50">
              <Download class="w-3.5 h-3.5 text-[var(--accent)]" />
              <span>{{ isExportingDiag ? 'Экспорт...' : 'Скачать отчёт JSON' }}</span>
            </button>
          </SettingsRow>

          <SettingsRow id="system.diag.fps_log" label="Логирование FPS в консоль разработчика" description="Выводить замеры производительности в DevTools раз в 5 секунд." data-search="логирование fps в консоль разработчика devtools fps log console замеры">
            <ArcToggle v-model="store.logFpsToConsole" />
          </SettingsRow>
        </SettingsBlock>
      </SettingsGroup>

      <component :is="devDiagComp" v-if="devDiagComp" />
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted, defineAsyncComponent, type Component } from 'vue';
import { useSettingsStore } from '../../../stores/settings.store';
import { useSystemStore } from '../../../../../stores/system.store';
import { usePerformanceTest } from '../../../composables/usePerformanceTest';
import { useRenderBottleneckDiag } from '../../../composables/useRenderBottleneckDiag';
import { activeDiagnosticLockOwner } from '../../../logic/diagnostic-execution-lock';
import FullDiagnosticsCard from './FullDiagnosticsCard.vue';
import DiagnosticScenarioSelector from './DiagnosticScenarioSelector.vue';
import UnifiedGpuDiagnosticsCard from './UnifiedGpuDiagnosticsCard.vue';
import MaliBottleneckIsolationCard from './MaliBottleneckIsolationCard.vue';
import DiagnosticsRenderBenchmarkGroup from './DiagnosticsRenderBenchmarkGroup.vue';
import {
  DIAGNOSTIC_SCENARIOS,
  isUserDiagnosticScenarioLocked,
  mapLockOwnerToScenario,
  resolveActiveDiagnosticScenario,
  resolveScenarioForSearchTarget,
  selectedScenario,
  type DiagnosticScenarioId,
} from './diagnostic-center.config';
import SettingsSectionHeader from '../../SettingsSectionHeader.vue';
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsSummaryStrip, { type SummaryStripItem } from '../../primitives/SettingsSummaryStrip.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import ArcToggle from '../../../../../components/ui/ArcToggle.vue';
import { Activity, FileText, Download } from 'lucide-vue-next';
import { buildDbStoragePresentation, type DbEngineStatusInfo } from './storage-db-presentation';
import { formatBuildIdentity, getRuntimeBuildMetadata, UNKNOWN_BUILD_COMMIT } from '../../../../../../shared/config/build-metadata';

const devDiagComp: Component | null = import.meta.env.DEV
  ? defineAsyncComponent(() => import('./ReactorDiagnosticsPanel.vue'))
  : null;

const store = useSettingsStore();
const systemStore = useSystemStore();
const { copyTestResults, exportPerformanceLogs } = usePerformanceTest();
const {
  benchmarkTab, activeStage, isSweepRunning, sweepCurrentStage, sweepCurrentPreset,
  sweepProgressPercent, sweepRemainingSec, lastRunOutcome, lastRunError, lastRunCoverage,
  report, setDiagnosticStage, runDiagnosticSweep, runPresetBenchmark,
} = useRenderBottleneckDiag();

const isDiagLocked = computed(() => isSweepRunning.value || activeDiagnosticLockOwner.value !== null);
const isScenarioSelectorDisabled = computed(() => isUserDiagnosticScenarioLocked(activeDiagnosticLockOwner.value));
const activeScenario = computed(() => resolveActiveDiagnosticScenario(selectedScenario.value, activeDiagnosticLockOwner.value));
const activeScenarioConfig = computed(() => DIAGNOSTIC_SCENARIOS.find((s) => s.id === activeScenario.value) ?? DIAGNOSTIC_SCENARIOS[0]);

watch(
  activeDiagnosticLockOwner,
  (owner) => {
    const mapped = mapLockOwnerToScenario(owner);
    if (mapped) selectedScenario.value = mapped;
  },
  { flush: 'sync', immediate: true }
);

const isAdvancedOpen = ref(false);

watch(
  [() => store.pendingHighlightId, () => store.pendingHighlightQuery],
  ([targetId, query]) => {
    const resolved = resolveScenarioForSearchTarget(targetId, query);
    if (resolved && !isScenarioSelectorDisabled.value) {
      selectedScenario.value = resolved;
      isAdvancedOpen.value = true;
    }
  },
  { flush: 'sync', immediate: true }
);

function handleSelectScenario(scenarioId: DiagnosticScenarioId): void {
  if (isScenarioSelectorDisabled.value) return;
  selectedScenario.value = scenarioId;
}

const centerBadgeText = computed(() => {
  if (activeDiagnosticLockOwner.value === 'arc065') return 'DEV-тест активен · Выбор свободен';
  if (isDiagLocked.value) return 'Выполняется тест';
  return activeScenarioConfig.value.shortTitle;
});

const isCopied = ref(false);
const cpuPercent = computed<number | null>(() => {
  const v = systemStore.metrics?.cpuLoad;
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;
});
const ramPercent = computed<number | null>(() => {
  const v = systemStore.metrics?.memoryUsage;
  return typeof v === 'number' && Number.isFinite(v) ? Math.round(v) : null;
});
const hasLiveMetrics = computed(() => systemStore.isReady && (cpuPercent.value !== null || ramPercent.value !== null));
const processRssText = computed(() => {
  const usedMb = systemStore.metrics?.memoryUsedMb;
  return typeof usedMb === 'number' && Number.isFinite(usedMb) && usedMb > 0 ? `${(usedMb / 1024).toFixed(1)} ГБ` : 'Н/Д';
});
const telemetryTechText = computed(() =>
  hasLiveMetrics.value
    ? `CPU: ${cpuPercent.value !== null ? `${cpuPercent.value}%` : '—'} · RAM: ${ramPercent.value !== null ? `${ramPercent.value}%` : '—'} · Process RSS: ${processRssText.value}`
    : 'Ожидание живых метрик от systemStore'
);

const headerStatus = computed(() => {
  if (isDiagLocked.value) return { label: 'ТЕСТ АКТИВЕН', tone: 'warn' as const };
  if (hasLiveMetrics.value) return { label: 'ТЕЛЕМЕТРИЯ АКТИВНА', tone: 'ok' as const };
  return { label: 'ОЖИДАНИЕ ЗАМЕРА', tone: 'off' as const };
});

const summaryItems = computed<SummaryStripItem[]>(() => [
  { label: 'Сценарий центра', value: activeScenarioConfig.value.shortTitle, tone: isDiagLocked.value ? 'warn' : 'default', detail: isDiagLocked.value ? 'Тест активен' : 'Готов к запуску' },
  { label: 'Нагрузка CPU', value: cpuPercent.value !== null ? `${cpuPercent.value}%` : '—', tone: cpuPercent.value === null ? 'off' : cpuPercent.value < 80 ? 'ok' : 'warn', detail: hasLiveMetrics.value ? 'Вычислительный контур' : 'Ожидание замера' },
  { label: 'Память RAM', value: ramPercent.value !== null ? `${ramPercent.value}%` : '—', tone: ramPercent.value === null ? 'off' : ramPercent.value < 85 ? 'ok' : 'warn', detail: `RSS: ${processRssText.value}` },
  { label: 'Логирование FPS', value: store.logFpsToConsole ? 'Включено' : 'Отключено', tone: store.logFpsToConsole ? 'accent' : 'off', detail: 'Консоль DevTools' },
]);

const dbStatus = ref<DbEngineStatusInfo | null>(null);
const dbDiagPres = computed(() => buildDbStoragePresentation(dbStatus.value, Boolean(dbStatus.value?.engine)));
const dbDiagBadge = computed(() => dbDiagPres.value.diagBadge);
const dbDiagToneClass = computed(() => {
  if (!dbStatus.value?.engine) return 'text-[var(--arc-text-muted)]';
  return dbDiagPres.value.safeMode || dbDiagPres.value.degraded ? 'text-[var(--status-warn)]' : 'text-[var(--status-ok)]';
});
const dbDiagTech = computed(() => dbDiagPres.value.diagTech);

const runtimeAppVersion = ref<string | undefined>(undefined);
const buildMeta = computed(() => getRuntimeBuildMetadata(runtimeAppVersion.value));
const buildIdentityText = computed(() => formatBuildIdentity(buildMeta.value));
const buildMetaTech = computed(() =>
  buildMeta.value.commit === UNKNOWN_BUILD_COMMIT
    ? `Версия: v${buildMeta.value.version} · Commit: unknown (локальная сборка без Git SHA)`
    : `Версия: v${buildMeta.value.version} · Commit: ${buildMeta.value.commit} · Источник: ${buildMeta.value.commitSource}`
);

onMounted(() => {
  if (!systemStore.isReady && typeof systemStore.initialize === 'function') systemStore.initialize();
  else if (typeof systemStore.fetchMetricsNow === 'function') systemStore.fetchMetricsNow();
  const api = typeof window !== 'undefined' ? (window as any).api : null;
  if (typeof api?.getDbStatus === 'function') api.getDbStatus().then((res: any) => { dbStatus.value = res || null; }).catch(() => {});
  if (typeof api?.getVersion === 'function') api.getVersion().then((v: any) => { if (typeof v === 'string' && v.trim()) runtimeAppVersion.value = v.trim(); }).catch(() => {});
});

function handleCopyReport() {
  copyTestResults();
  isCopied.value = true;
  setTimeout(() => { isCopied.value = false; }, 2000);
}

const isExportingDiag = ref(false);
async function handleExportDiagnostics() {
  if (isExportingDiag.value || !window.api || typeof (window.api as any).exportDiagnostics !== 'function') return;
  isExportingDiag.value = true;
  try { await (window.api as any).exportDiagnostics(); }
  catch (err) { console.warn('Diagnostics export error:', err); }
  finally { isExportingDiag.value = false; }
}
</script>
