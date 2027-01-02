import type { ArcReleaseEntry, ChangeType } from '../config/releases.registry';
import type { AutoUpdatePhase } from '../../../../shared/config/updater';

export interface UpdatesSummaryItem {
  label: string;
  value: string;
  valueKind?: 'prose' | 'metric' | 'code';
  detail?: string;
  tone?: 'default' | 'ok' | 'warn' | 'err' | 'accent' | 'off';
}

export type UpdatesFilterId = 'all' | ChangeType;
export type UpdateCheckState =
  | 'idle'
  | 'checking'
  | 'up-to-date'
  | 'update-available'
  | 'downloading'
  | 'verifying'
  | 'ready'
  | 'installing'
  | 'error'
  | 'no-ipc';

export function mapAutoUpdatePhaseToCheckState(phase: AutoUpdatePhase): UpdateCheckState {
  switch (phase) {
    case 'checking': return 'checking';
    case 'up-to-date': return 'up-to-date';
    case 'available': return 'update-available';
    case 'downloading': return 'downloading';
    case 'verifying': return 'verifying';
    case 'ready': return 'ready';
    case 'installing': return 'installing';
    case 'error': return 'error';
    default: return 'idle';
  }
}

export const UPDATE_FILTER_OPTIONS: { id: UpdatesFilterId; labelRu: string; labelEn: string }[] = [
  { id: 'all', labelRu: 'Все', labelEn: 'All' },
  { id: 'feature', labelRu: 'Новое', labelEn: 'New' },
  { id: 'improvement', labelRu: 'Улучшения', labelEn: 'Improvements' },
  { id: 'fix', labelRu: 'Исправления', labelEn: 'Fixes' }
];

export const CHANGE_TYPE_META: Record<ChangeType, { labelRu: string; labelEn: string; dotClass: string; textClass: string }> = {
  feature: { labelRu: 'НОВОЕ', labelEn: 'NEW', dotClass: 'bg-[var(--accent)]', textClass: 'text-[var(--accent)]' },
  improvement: { labelRu: 'УЛУЧШЕНИЕ', labelEn: 'IMPROVED', dotClass: 'bg-[var(--status-ok)]', textClass: 'text-[var(--status-ok)]' },
  fix: { labelRu: 'ИСПРАВЛЕНИЕ', labelEn: 'FIXED', dotClass: 'bg-[var(--status-warn)]', textClass: 'text-[var(--status-warn)]' }
};

export function getUpdatesPresentation(params: {
  isEn: boolean;
  isChecking: boolean;
  checkState: UpdateCheckState;
  latestVersion: string;
  lastCheckedTime: string;
  updateError: string;
  currentVersion: string;
  currentBuild: string;
  releasesCount: number;
  totalChangesCount: number;
  downloadPercent?: number;
}) {
  const {
    isEn,
    isChecking,
    checkState,
    latestVersion,
    lastCheckedTime,
    updateError,
    currentVersion,
    currentBuild,
    releasesCount,
    totalChangesCount,
    downloadPercent = 0
  } = params;

  const pct = Math.max(0, Math.min(100, Math.round(downloadPercent)));
  const activeChecking = isChecking || checkState === 'checking';

  const headerStatus = activeChecking
    ? { label: isEn ? 'CHECKING...' : 'ПРОВЕРКА...', tone: 'warn' as const }
    : checkState === 'ready'
      ? { label: isEn ? `READY · v${latestVersion}` : `ГОТОВО · v${latestVersion}`, tone: 'ok' as const }
      : checkState === 'installing'
        ? { label: isEn ? 'INSTALLING...' : 'УСТАНОВКА...', tone: 'warn' as const }
        : checkState === 'downloading'
          ? { label: isEn ? `DOWNLOADING ${pct}%` : `ЗАГРУЗКА ${pct}%`, tone: 'warn' as const }
          : checkState === 'verifying'
            ? { label: isEn ? 'VERIFYING...' : 'ПРОВЕРКА ХЭША...', tone: 'warn' as const }
            : checkState === 'update-available'
              ? { label: `v${latestVersion} AVAILABLE`, tone: 'warn' as const }
              : checkState === 'up-to-date'
                ? { label: isEn ? `UP TO DATE · v${currentVersion}` : `АКТУАЛЬНО · v${currentVersion}`, tone: 'ok' as const }
                : checkState === 'error'
                  ? { label: isEn ? 'CHECK FAILED' : 'ОШИБКА ОБНОВЛЕНИЯ', tone: 'err' as const }
                  : checkState === 'no-ipc'
                    ? { label: isEn ? 'NO IPC' : 'БЕЗ IPC', tone: 'off' as const }
                    : { label: `v${currentVersion} · BUILD ${currentBuild}`, tone: 'accent' as const };

  const statusText = activeChecking
    ? (isEn ? 'Checking GitHub Releases...' : 'Запрос к GitHub Releases...')
    : checkState === 'ready'
      ? (isEn ? `v${latestVersion} verified · Ready to restart` : `v${latestVersion} проверена · Готово к перезапуску`)
      : checkState === 'installing'
        ? (isEn ? `Launching installer for v${latestVersion}...` : `Запуск установщика v${latestVersion}...`)
        : checkState === 'downloading'
          ? (isEn ? `Downloading v${latestVersion} (${pct}%)` : `Загрузка v${latestVersion} в фоне (${pct}%)`)
          : checkState === 'verifying'
            ? (isEn ? `Verifying SHA integrity for v${latestVersion}...` : `Проверка контрольной суммы v${latestVersion}...`)
            : checkState === 'up-to-date'
              ? (isEn ? `Up to date (checked at ${lastCheckedTime || '—'})` : `Установлена актуальная версия (${lastCheckedTime || '—'})`)
              : checkState === 'update-available'
                ? (isEn ? `Update v${latestVersion} available` : `Доступна новая версия v${latestVersion}`)
                : checkState === 'error'
                  ? (updateError || (isEn ? 'Update check failed' : 'Ошибка проверки обновлений'))
                  : checkState === 'no-ipc'
                    ? (isEn ? 'Update IPC unavailable in browser preview' : 'Канал обновлений недоступен (нет IPC)')
                    : (isEn ? 'Auto-check enabled · DdepRest/arcnew' : 'Автопроверка активна · DdepRest/arcnew');

  const dotClass = checkState === 'up-to-date' || checkState === 'ready'
    ? 'bg-[var(--status-ok)]'
    : checkState === 'error'
      ? 'bg-[var(--status-err)]'
      : activeChecking || checkState === 'update-available' || checkState === 'downloading' || checkState === 'verifying' || checkState === 'installing'
        ? 'bg-[var(--status-warn)]'
        : 'bg-[var(--arc-text-muted)]';

  const textClass = checkState === 'up-to-date' || checkState === 'ready'
    ? 'text-[var(--status-ok)]'
    : checkState === 'error'
      ? 'text-[var(--status-err)]'
      : activeChecking || checkState === 'update-available' || checkState === 'downloading' || checkState === 'verifying' || checkState === 'installing'
        ? 'text-[var(--status-warn)]'
        : 'text-[var(--arc-text-secondary)]';

  const stateValue = activeChecking
    ? (isEn ? 'Checking' : 'Проверка')
    : checkState === 'ready'
      ? (isEn ? 'Ready' : 'Готово')
      : checkState === 'installing'
        ? (isEn ? 'Installing' : 'Установка')
        : checkState === 'downloading'
          ? `${pct}%`
          : checkState === 'verifying'
            ? (isEn ? 'Verifying' : 'Проверка SHA')
            : checkState === 'up-to-date'
              ? (isEn ? 'Up to date' : 'Актуально')
              : checkState === 'update-available'
                ? `v${latestVersion}`
                : checkState === 'error'
                  ? (isEn ? 'Error' : 'Ошибка')
                  : checkState === 'no-ipc'
                    ? (isEn ? 'No IPC' : 'Без IPC')
                    : (isEn ? 'Auto' : 'Авто');

  const stateTone: UpdatesSummaryItem['tone'] = activeChecking
    ? 'warn'
    : checkState === 'up-to-date' || checkState === 'ready'
      ? 'ok'
      : checkState === 'update-available' || checkState === 'downloading' || checkState === 'verifying' || checkState === 'installing'
        ? 'warn'
        : checkState === 'error'
          ? 'err'
          : 'off';

  const summaryItems: UpdatesSummaryItem[] = [
    { label: isEn ? 'Active Version' : 'Активная сборка', value: `v${currentVersion}`, valueKind: 'code', tone: 'accent', detail: `Build ${currentBuild}` },
    { label: isEn ? 'Update Status' : 'Статус обновлений', value: stateValue, valueKind: checkState === 'update-available' || checkState === 'downloading' ? 'code' : 'prose', tone: stateTone, detail: 'DdepRest/arcnew · Auto' },
    { label: isEn ? 'Releases Logged' : 'Версий в журнале', value: String(releasesCount), valueKind: 'metric', tone: 'default', detail: `${totalChangesCount} изменений` },
    { label: isEn ? 'Release Spec' : 'Эталон релиза', value: 'Silero v5.6', valueKind: 'code', tone: 'default', detail: 'GigaAM CTC 220M' }
  ];

  return { headerStatus, statusText, dotClass, textClass, summaryItems };
}

export function filterReleaseEntries(releases: ArcReleaseEntry[], activeFilter: UpdatesFilterId, query: string) {
  const q = query.trim().toLowerCase();
  return releases
    .map((rel) => ({
      ...rel,
      filteredChanges: rel.changes.filter((ch) => {
        if (activeFilter !== 'all' && ch.type !== activeFilter) return false;
        if (!q) return true;
        return (
          rel.version.toLowerCase().includes(q) ||
          rel.buildHash.toLowerCase().includes(q) ||
          ch.subsystem.toLowerCase().includes(q) ||
          ch.titleRu.toLowerCase().includes(q) ||
          ch.titleEn.toLowerCase().includes(q) ||
          ch.detailsRu.toLowerCase().includes(q) ||
          ch.detailsEn.toLowerCase().includes(q)
        );
      })
    }))
    .filter((rel) => rel.filteredChanges.length > 0);
}
