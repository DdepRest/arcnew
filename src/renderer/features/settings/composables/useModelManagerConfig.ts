import { ref, computed, type Ref, type ComputedRef } from 'vue';
import { MODEL_REGISTRY, type CuratedModel, type ModelType } from '../components/sections/model-hub.registry';
import { getQuantCompatibility, isSttVerificationCancellable, type DiskCheckStatus } from '../logic/model-hub-state.helper';

export type ModelSortBy = 'quality' | 'speed' | 'size';
export type ModelSizeFilter = 'all' | '<1' | '1-4' | '4-8' | '>8';
export type HeaderStatusTone = 'warn' | 'err' | 'ok' | 'off';

export interface ModelFilterTab {
  readonly id: ModelType | 'all';
  readonly name: string;
}

export interface SttDownloadEntry {
  downloading: boolean;
  percent: number;
  error?: string;
}

export interface ActiveSttDownload extends SttDownloadEntry {
  id: string;
}

export interface ActiveSttVerification {
  id: string;
  isCancellable: boolean;
}

export interface ModelDownloadDisplayStore {
  isDownloading: boolean;
  taskType: 'download' | 'loading' | 'stt-download' | null;
  currentFilename: string;
  progressPercent: string;
  isPausedForVoice: boolean;
  isLlmDownloading?: boolean;
  llmDownloadFilename?: string;
  llmProgressPercent?: string;
  hasActiveLlmDownload?: boolean;
  activeLlmDownloadFilename?: string;
}

export interface ModelsHeaderStatus {
  label: string;
  tone: HeaderStatusTone;
}

export interface DiskBannerStyle {
  iconCls: string;
  title: string;
  subtitle: string;
}

export interface UseModelManagerConfigOptions {
  downloadStore: ModelDownloadDisplayStore;
  systemVramGb: Ref<number | null>;
  useGpuCalc: Ref<boolean>;
  targetMemoryGb: ComputedRef<number | null> | Ref<number | null>;
  diskCheckStatus: Ref<DiskCheckStatus>;
  diskCheckError: Ref<string | null>;
  sttDownloadState: Ref<Record<string, SttDownloadEntry>>;
  verifyingIds: Ref<Set<string>>;
  installedQuantsCount: ComputedRef<number> | Ref<number>;
}

export interface UseModelManagerConfigReturn {
  activeFilter: Ref<ModelType | 'all'>;
  searchQuery: Ref<string>;
  sortBy: Ref<ModelSortBy>;
  sizeFilter: Ref<ModelSizeFilter>;
  onlyCompatible: Ref<boolean>;
  filters: readonly ModelFilterTab[];
  setSortBy: (val: string) => void;
  setSizeFilter: (val: string) => void;
  resetFilters: () => void;
  totalModelsCount: ComputedRef<number>;
  filteredModels: ComputedRef<CuratedModel[]>;
  activeSttDownload: ComputedRef<ActiveSttDownload | null>;
  activeSttVerification: ComputedRef<ActiveSttVerification | null>;
  hasAnyActiveDownload: ComputedRef<boolean>;
  isActiveDownloadTelemetryOwned: ComputedRef<boolean>;
  activeDownloadLabel: ComputedRef<string>;
  activeDownloadPercent: ComputedRef<string>;
  modelsHeaderStatus: ComputedRef<ModelsHeaderStatus>;
  diskBannerStyle: ComputedRef<DiskBannerStyle>;
}

export function useModelManagerConfig(
  options: UseModelManagerConfigOptions
): UseModelManagerConfigReturn {
  const {
    downloadStore,
    systemVramGb,
    useGpuCalc,
    targetMemoryGb,
    diskCheckStatus,
    diskCheckError,
    sttDownloadState,
    verifyingIds,
    installedQuantsCount
  } = options;

  const activeFilter = ref<ModelType | 'all'>('all');
  const searchQuery = ref('');
  const sortBy = ref<ModelSortBy>('quality');
  const sizeFilter = ref<ModelSizeFilter>('all');
  const onlyCompatible = ref(false);

  const setSortBy = (val: string) => {
    sortBy.value = val as ModelSortBy;
  };

  const setSizeFilter = (val: string) => {
    sizeFilter.value = val as ModelSizeFilter;
  };

  const filters = [
    { id: 'all', name: 'Все' },
    { id: 'llm-gguf', name: 'LLM' },
    { id: 'stt-streaming', name: 'STT' },
    { id: 'tts', name: 'TTS' }
  ] as const;

  const resetFilters = () => {
    activeFilter.value = 'all';
    searchQuery.value = '';
    sizeFilter.value = 'all';
    onlyCompatible.value = false;
  };

  const totalModelsCount = computed(() => MODEL_REGISTRY.length);

  const activeSttDownload = computed<ActiveSttDownload | null>(() => {
    const entries = Object.entries(sttDownloadState.value);
    const found = entries.find(([, v]) => v?.downloading);
    return found ? { id: found[0], ...found[1] } : null;
  });

  const activeLlmDownload = computed<{ filename: string; percent: string } | null>(() => {
    const isLlmActive = Boolean(
      downloadStore.hasActiveLlmDownload ??
        downloadStore.isLlmDownloading ??
        (downloadStore.isDownloading &&
          (downloadStore.taskType === 'download' ||
            downloadStore.taskType === null ||
            downloadStore.taskType === undefined))
    );
    if (!isLlmActive) return null;
    const filename =
      downloadStore.activeLlmDownloadFilename ||
      downloadStore.llmDownloadFilename ||
      downloadStore.currentFilename ||
      'модель';
    const percent = downloadStore.llmProgressPercent ?? downloadStore.progressPercent;
    return { filename, percent };
  });

  const activeSttVerification = computed<ActiveSttVerification | null>(() => {
    const ids = Array.from(verifyingIds.value);
    if (ids.length === 0) return null;
    const selectedId = ids.find((id) => isSttVerificationCancellable(id)) ?? ids[0];
    return {
      id: selectedId,
      isCancellable: isSttVerificationCancellable(selectedId)
    };
  });

  const hasAnyActiveDownload = computed(() =>
    Boolean(activeSttDownload.value || activeLlmDownload.value)
  );

  const isActiveDownloadTelemetryOwned = computed(() => {
    if (activeSttDownload.value) {
      return (
        downloadStore.isDownloading &&
        downloadStore.taskType === 'stt-download' &&
        downloadStore.currentFilename === activeSttDownload.value.id
      );
    }
    if (activeLlmDownload.value) {
      return (
        downloadStore.isDownloading &&
        (downloadStore.taskType === 'download' ||
          downloadStore.taskType === null ||
          downloadStore.taskType === undefined) &&
        (!downloadStore.currentFilename ||
          downloadStore.currentFilename === activeLlmDownload.value.filename)
      );
    }
    return false;
  });

  const activeDownloadLabel = computed(() => {
    if (activeSttDownload.value) return activeSttDownload.value.id;
    if (activeLlmDownload.value) return activeLlmDownload.value.filename;
    if (activeSttVerification.value) return activeSttVerification.value.id;
    return downloadStore.currentFilename || 'модель';
  });

  const activeDownloadPercent = computed(() => {
    if (activeSttDownload.value) return String(Math.round(activeSttDownload.value.percent || 0));
    if (activeLlmDownload.value) return activeLlmDownload.value.percent;
    if (activeSttVerification.value) return '0';
    return downloadStore.progressPercent;
  });

  const modelsHeaderStatus = computed<ModelsHeaderStatus>(() => {
    if (hasAnyActiveDownload.value) {
      return {
        label:
          isActiveDownloadTelemetryOwned.value && downloadStore.isPausedForVoice
            ? 'ПАУЗА (ГОЛОС)'
            : `ЗАГРУЗКА ${activeDownloadPercent.value}%`,
        tone: 'warn'
      };
    }
    if (activeSttVerification.value) {
      return {
        label: 'ПРОВЕРКА SHA-256',
        tone: 'warn'
      };
    }
    if (diskCheckStatus.value === 'CHECKING') return { label: 'ПРОВЕРКА ДИСКА', tone: 'warn' };
    if (diskCheckStatus.value === 'ERROR') return { label: 'ОШИБКА ДИСКА', tone: 'err' };
    if (diskCheckStatus.value === 'UNAVAILABLE') return { label: 'IPC НЕДОСТУПЕН', tone: 'warn' };
    if (diskCheckStatus.value === 'SYNCED') return { label: `НА ДИСКЕ: ${installedQuantsCount.value}`, tone: 'ok' };
    return { label: 'НЕ ПРОВЕРЕНО', tone: 'off' };
  });

  const diskBannerStyle = computed<DiskBannerStyle>(() => {
    if (diskCheckStatus.value === 'CHECKING') {
      return {
        iconCls: 'text-[var(--status-warn)]',
        title: 'Проверка каталога моделей...',
        subtitle: 'Сканирование установленных GGUF/STT весов и проверка статуса подсистем.'
      };
    }
    if (diskCheckStatus.value === 'ERROR') {
      return {
        iconCls: 'text-[var(--status-err)]',
        title: 'Ошибка проверки локального хранилища',
        subtitle: diskCheckError.value || 'Не удалось прочитать файлы моделей на диске.'
      };
    }
    if (diskCheckStatus.value === 'UNAVAILABLE') {
      return {
        iconCls: 'text-[var(--status-warn)]',
        title: 'Локальная проверка недоступна (режим предпросмотра)',
        subtitle: 'Файловая система Electron IPC недоступна в текущем браузерном окружении.'
      };
    }
    if (diskCheckStatus.value === 'SYNCED') {
      const memLabel = targetMemoryGb.value !== null
        ? `Совместимость под ${targetMemoryGb.value} ГБ (${useGpuCalc.value && systemVramGb.value ? 'VRAM' : 'ОЗУ'}).`
        : 'Профиль памяти не определён (совместимость помечена как неизвестная).';
      return {
        iconCls: 'text-[var(--status-ok)]',
        title: 'Активных загрузок нет · Хранилище синхронизировано',
        subtitle: `Проверено на диске: ${installedQuantsCount.value}. ${memLabel}`
      };
    }
    return {
      iconCls: 'text-[var(--arc-text-muted)]',
      title: 'Состояние хранилища не проверено',
      subtitle: 'Нажмите «Проверить диск» для сканирования установленных моделей.'
    };
  });

  const filteredModels = computed<CuratedModel[]>(() => {
    let list = MODEL_REGISTRY;
    if (activeFilter.value !== 'all') list = list.filter(m => m.type === activeFilter.value);
    if (searchQuery.value) {
      const q = searchQuery.value.toLowerCase();
      list = list.filter(m => m.name.toLowerCase().includes(q) || m.vendor.toLowerCase().includes(q));
    }
    if (onlyCompatible.value && targetMemoryGb.value !== null) {
      list = list.filter(m => m.quants.some(q => getQuantCompatibility(q.minRamGb, targetMemoryGb.value) === 'COMPATIBLE'));
    }
    if (sizeFilter.value !== 'all') {
      list = list.filter(m => {
        const minSize = Math.min(...m.quants.map(q => q.sizeBytes));
        const gb = minSize / (1024 * 1024 * 1024);
        if (sizeFilter.value === '<1') return gb < 1;
        if (sizeFilter.value === '1-4') return gb >= 1 && gb <= 4;
        if (sizeFilter.value === '4-8') return gb > 4 && gb <= 8;
        if (sizeFilter.value === '>8') return gb > 8;
        return true;
      });
    }
    return [...list].sort((a, b) => {
      if (sortBy.value === 'quality') return b.qualityStars - a.qualityStars;
      if (sortBy.value === 'speed') return b.speedStars - a.speedStars;
      if (sortBy.value === 'size') {
        const minA = Math.min(...a.quants.map(q => q.sizeBytes));
        const minB = Math.min(...b.quants.map(q => q.sizeBytes));
        return minA - minB;
      }
      return 0;
    });
  });

  return {
    activeFilter,
    searchQuery,
    sortBy,
    sizeFilter,
    onlyCompatible,
    filters,
    setSortBy,
    setSizeFilter,
    resetFilters,
    totalModelsCount,
    filteredModels,
    activeSttDownload,
    activeSttVerification,
    hasAnyActiveDownload,
    isActiveDownloadTelemetryOwned,
    activeDownloadLabel,
    activeDownloadPercent,
    modelsHeaderStatus,
    diskBannerStyle
  };
}
