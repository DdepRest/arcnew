import type { TabName } from '../../../shared/types/ui';
import { NAVIGATION_ITEMS } from '../../config/navigation.registry';

export interface TitleBarMetricsInput {
  cpuLoad?: number | null;
  memoryUsage?: number | null;
  memoryUsedMb?: number | null;
  memoryTotalMb?: number | null;
  gpuLoad?: number | null;
}

export interface TitleBarMetricsView {
  cpuLoadText: string;
  ramUsageText: string;
  ramUsedGb: string;
  ramTotalGb: string;
  hasGpuLoad: boolean;
  gpuLoadText: string | null;
  title: string;
}

export interface TitleBarBreadcrumbSegment {
  id: string;
  label: string;
  isCurrent: boolean;
}

function isFiniteNumber(value: unknown): value is number {
  return typeof value === 'number' && Number.isFinite(value);
}

/**
 * Formats hardware telemetry for TitleBar honestly:
 * GPU metric is exposed strictly when a real finite numeric gpuLoad is present
 * (never emits a placeholder or fake 0% when gpuLoad is null/undefined).
 */
export function formatTitleBarMetrics(metrics?: TitleBarMetricsInput | null): TitleBarMetricsView {
  const cpuLoadText = isFiniteNumber(metrics?.cpuLoad) ? `${Math.round(metrics!.cpuLoad!)} %` : '—';
  const ramUsageText = isFiniteNumber(metrics?.memoryUsage) ? `${Math.round(metrics!.memoryUsage!)} %` : '—';
  const ramUsedGb =
    isFiniteNumber(metrics?.memoryUsedMb) && metrics!.memoryUsedMb! > 0
      ? (metrics!.memoryUsedMb! / 1024).toFixed(1)
      : '—';
  const ramTotalGb =
    isFiniteNumber(metrics?.memoryTotalMb) && metrics!.memoryTotalMb! > 0
      ? (metrics!.memoryTotalMb! / 1024).toFixed(1)
      : '—';
  const hasGpuLoad = isFiniteNumber(metrics?.gpuLoad);
  const gpuLoadText = hasGpuLoad ? `${Math.round(metrics!.gpuLoad!)} %` : null;
  const gpuTitle = hasGpuLoad ? ` | GPU: ${gpuLoadText}` : '';

  return {
    cpuLoadText,
    ramUsageText,
    ramUsedGb,
    ramTotalGb,
    hasGpuLoad,
    gpuLoadText,
    title: `CPU: ${cpuLoadText} | RAM: ${ramUsedGb}/${ramTotalGb} GB (${ramUsageText})${gpuTitle}`
  };
}

/**
 * Builds non-Core breadcrumb segments for the 38px TitleBar.
 * Returns an empty list on Core so the Core TitleBar remains untouched.
 */
export function buildTitleBarBreadcrumbs(params: {
  activeTab: TabName;
  isEn: boolean;
  settingsCategoryLabel?: string | null;
  settingsSectionLabel?: string | null;
}): TitleBarBreadcrumbSegment[] {
  const { activeTab, isEn, settingsCategoryLabel, settingsSectionLabel } = params;

  if (activeTab === 'core') {
    return [];
  }

  if (activeTab === 'settings') {
    const raw: Array<{ id: string; label: string }> = [
      { id: 'settings', label: isEn ? 'Settings' : 'Настройки' }
    ];
    if (settingsCategoryLabel && settingsCategoryLabel.trim()) {
      raw.push({ id: 'settings-category', label: settingsCategoryLabel.trim() });
    }
    if (settingsSectionLabel && settingsSectionLabel.trim()) {
      raw.push({ id: 'settings-section', label: settingsSectionLabel.trim() });
    }
    return raw.map((seg, idx) => ({
      ...seg,
      isCurrent: idx === raw.length - 1
    }));
  }

  if (activeTab === 'updates') {
    return [
      { id: 'settings', label: isEn ? 'Settings' : 'Настройки', isCurrent: false },
      {
        id: 'updates',
        label: isEn ? NAVIGATION_ITEMS.updates.labelEn : NAVIGATION_ITEMS.updates.labelRu,
        isCurrent: true
      }
    ];
  }

  const def = NAVIGATION_ITEMS[activeTab];
  const label = def ? (isEn ? def.labelEn : def.labelRu) : activeTab;
  return [{ id: activeTab, label, isCurrent: true }];
}
