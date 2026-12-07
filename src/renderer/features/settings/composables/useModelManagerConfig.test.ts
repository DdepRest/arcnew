import { describe, it, expect, beforeEach } from 'vitest';
import { ref, reactive } from 'vue';
import { MODEL_REGISTRY } from '../components/sections/model-hub.registry';
import type { DiskCheckStatus } from '../logic/model-hub-state.helper';
import {
  useModelManagerConfig,
  type ModelDownloadDisplayStore,
  type SttDownloadEntry
} from './useModelManagerConfig';

describe('useModelManagerConfig', () => {
  let downloadStore: ModelDownloadDisplayStore;
  let systemVramGb: ReturnType<typeof ref<number | null>>;
  let useGpuCalc: ReturnType<typeof ref<boolean>>;
  let targetMemoryGb: ReturnType<typeof ref<number | null>>;
  let diskCheckStatus: ReturnType<typeof ref<DiskCheckStatus>>;
  let diskCheckError: ReturnType<typeof ref<string | null>>;
  let sttDownloadState: ReturnType<typeof ref<Record<string, SttDownloadEntry>>>;
  let verifyingIds: ReturnType<typeof ref<Set<string>>>;
  let installedQuantsCount: ReturnType<typeof ref<number>>;

  beforeEach(() => {
    downloadStore = reactive({
      isDownloading: false,
      taskType: null,
      currentFilename: '',
      progressPercent: '0.0',
      isPausedForVoice: false,
      isLlmDownloading: false,
      llmDownloadFilename: '',
      llmProgressPercent: '0.0',
      hasActiveLlmDownload: false,
      activeLlmDownloadFilename: ''
    });
    systemVramGb = ref<number | null>(null);
    useGpuCalc = ref(false);
    targetMemoryGb = ref<number | null>(16);
    diskCheckStatus = ref<DiskCheckStatus>('IDLE');
    diskCheckError = ref<string | null>(null);
    sttDownloadState = ref<Record<string, SttDownloadEntry>>({});
    verifyingIds = ref<Set<string>>(new Set());
    installedQuantsCount = ref(0);
  });

  const createConfig = () =>
    useModelManagerConfig({
      downloadStore,
      systemVramGb,
      useGpuCalc,
      targetMemoryGb,
      diskCheckStatus,
      diskCheckError,
      sttDownloadState,
      verifyingIds,
      installedQuantsCount
    });

  describe('default configuration and filter reset', () => {
    it('initializes with default filter and sorting configuration', () => {
      const config = createConfig();

      expect(config.activeFilter.value).toBe('all');
      expect(config.searchQuery.value).toBe('');
      expect(config.sortBy.value).toBe('quality');
      expect(config.sizeFilter.value).toBe('all');
      expect(config.onlyCompatible.value).toBe(false);
      expect(config.totalModelsCount.value).toBe(MODEL_REGISTRY.length);
      expect(config.filters).toEqual([
        { id: 'all', name: 'Все' },
        { id: 'llm-gguf', name: 'LLM' },
        { id: 'stt-streaming', name: 'STT' },
        { id: 'tts', name: 'TTS' }
      ]);
    });

    it('resetFilters() restores activeFilter, searchQuery, sizeFilter, and onlyCompatible while preserving sortBy', () => {
      const config = createConfig();

      config.activeFilter.value = 'tts';
      config.searchQuery.value = 'silero';
      config.setSortBy('size');
      config.setSizeFilter('<1');
      config.onlyCompatible.value = true;

      expect(config.sortBy.value).toBe('size');

      config.resetFilters();

      expect(config.activeFilter.value).toBe('all');
      expect(config.searchQuery.value).toBe('');
      expect(config.sizeFilter.value).toBe('all');
      expect(config.onlyCompatible.value).toBe(false);
      expect(config.sortBy.value).toBe('size');
    });
  });

  describe('catalog filtering and sorting invariants', () => {
    it('filters models by ModelType category', () => {
      const config = createConfig();

      config.activeFilter.value = 'llm-gguf';
      expect(config.filteredModels.value.length).toBeGreaterThan(0);
      expect(config.filteredModels.value.every(m => m.type === 'llm-gguf')).toBe(true);

      config.activeFilter.value = 'stt-streaming';
      expect(config.filteredModels.value.length).toBeGreaterThan(0);
      expect(config.filteredModels.value.every(m => m.type === 'stt-streaming')).toBe(true);

      config.activeFilter.value = 'tts';
      expect(config.filteredModels.value).toHaveLength(1);
      expect(config.filteredModels.value[0].id).toBe('silero-tts-v5');
    });

    it('performs case-insensitive search against model name and vendor', () => {
      const config = createConfig();

      config.searchQuery.value = 'qWeN';
      expect(config.filteredModels.value.map(m => m.id)).toEqual(['qwen1.5-0.5b']);

      config.searchQuery.value = 'sHeRpA-oNnX';
      expect(config.filteredModels.value.every(m => m.vendor === 'Sherpa-ONNX')).toBe(true);
      expect(config.filteredModels.value).toHaveLength(3);

      config.searchQuery.value = 'non-existent-vendor-xyz';
      expect(config.filteredModels.value).toEqual([]);
    });

    it('applies compatibility filtering only when targetMemoryGb is known and onlyCompatible is true', () => {
      const config = createConfig();

      // Known targetMemoryGb = 1 GB => only models with at least one quant having minRamGb <= 1
      targetMemoryGb.value = 1;
      config.onlyCompatible.value = true;

      const compatibleAt1Gb = config.filteredModels.value;
      expect(compatibleAt1Gb.length).toBeGreaterThan(0);
      expect(compatibleAt1Gb.every(m => m.quants.some(q => q.minRamGb <= 1))).toBe(true);
      expect(compatibleAt1Gb.some(m => m.id === 'llama-3-70b-instruct')).toBe(false);

      // When targetMemoryGb is null, compatibility filtering is not applied even if onlyCompatible is true
      targetMemoryGb.value = null;
      expect(config.filteredModels.value).toHaveLength(MODEL_REGISTRY.length);
    });

    it('applies exact size-filter boundaries based on minimum quantization size', () => {
      const config = createConfig();
      const gbOf = (modelId: string) => {
        const model = MODEL_REGISTRY.find(m => m.id === modelId)!;
        return Math.min(...model.quants.map(q => q.sizeBytes)) / (1024 * 1024 * 1024);
      };

      config.setSizeFilter('<1');
      expect(config.filteredModels.value.every(m => gbOf(m.id) < 1)).toBe(true);
      expect(config.filteredModels.value.some(m => m.id === 'qwen1.5-0.5b')).toBe(true);

      config.setSizeFilter('1-4');
      expect(config.filteredModels.value.every(m => gbOf(m.id) >= 1 && gbOf(m.id) <= 4)).toBe(true);
      expect(config.filteredModels.value.map(m => m.id)).toEqual(['whisper-medium-ru']);

      config.setSizeFilter('4-8');
      expect(config.filteredModels.value.every(m => gbOf(m.id) > 4 && gbOf(m.id) <= 8)).toBe(true);
      expect(config.filteredModels.value.map(m => m.id).sort()).toEqual(
        ['gemma-2-9b-it', 'llama-3-8b-instruct', 'mistral-7b-instruct-v0.3']
      );

      config.setSizeFilter('>8');
      expect(config.filteredModels.value.every(m => gbOf(m.id) > 8)).toBe(true);
      expect(config.filteredModels.value.map(m => m.id)).toEqual(['llama-3-70b-instruct']);
    });

    it('sorts by quality descending, speed descending, and size ascending while preserving stable ordering and never mutating MODEL_REGISTRY', () => {
      const registrySnapshot = MODEL_REGISTRY.map(m => m.id);
      const config = createConfig();

      // Default sortBy: 'quality' (descending by qualityStars, stable for equal stars)
      const qualitySorted = config.filteredModels.value;
      for (let i = 1; i < qualitySorted.length; i++) {
        expect(qualitySorted[i - 1].qualityStars).toBeGreaterThanOrEqual(qualitySorted[i].qualityStars);
      }
      const fiveStarQualityIds = MODEL_REGISTRY.filter(m => m.qualityStars === 5).map(m => m.id);
      expect(qualitySorted.filter(m => m.qualityStars === 5).map(m => m.id)).toEqual(fiveStarQualityIds);

      // sortBy: 'speed' (descending by speedStars, stable for equal stars)
      config.setSortBy('speed');
      const speedSorted = config.filteredModels.value;
      for (let i = 1; i < speedSorted.length; i++) {
        expect(speedSorted[i - 1].speedStars).toBeGreaterThanOrEqual(speedSorted[i].speedStars);
      }
      const fiveStarSpeedIds = MODEL_REGISTRY.filter(m => m.speedStars === 5).map(m => m.id);
      expect(speedSorted.filter(m => m.speedStars === 5).map(m => m.id)).toEqual(fiveStarSpeedIds);

      // sortBy: 'size' (ascending by minimum quantization sizeBytes)
      config.setSortBy('size');
      const sizeSorted = config.filteredModels.value;
      for (let i = 1; i < sizeSorted.length; i++) {
        const prevMin = Math.min(...sizeSorted[i - 1].quants.map(q => q.sizeBytes));
        const currMin = Math.min(...sizeSorted[i].quants.map(q => q.sizeBytes));
        expect(prevMin).toBeLessThanOrEqual(currMin);
      }

      // MODEL_REGISTRY must remain untouched
      expect(MODEL_REGISTRY.map(m => m.id)).toEqual(registrySnapshot);
    });
  });

  describe('download presentation and modelsHeaderStatus priority', () => {
    it('selects the first active STT download, falls back to independent LLM state, and tracks telemetry slot ownership', () => {
      const config = createConfig();

      expect(config.activeSttDownload.value).toBeNull();
      expect(config.activeSttVerification.value).toBeNull();
      expect(config.hasAnyActiveDownload.value).toBe(false);
      expect(config.isActiveDownloadTelemetryOwned.value).toBe(false);
      expect(config.activeDownloadLabel.value).toBe('модель');
      expect(config.activeDownloadPercent.value).toBe('0.0');

      // LLM download active and owning the shared telemetry slot
      downloadStore.isDownloading = true;
      downloadStore.taskType = 'download';
      downloadStore.currentFilename = 'llama-3-8b-instruct-q4_k_m.gguf';
      downloadStore.progressPercent = '42.5';
      downloadStore.isLlmDownloading = true;
      downloadStore.hasActiveLlmDownload = true;
      downloadStore.llmDownloadFilename = 'llama-3-8b-instruct-q4_k_m.gguf';
      downloadStore.activeLlmDownloadFilename = 'llama-3-8b-instruct-q4_k_m.gguf';
      downloadStore.llmProgressPercent = '42.5';

      expect(config.hasAnyActiveDownload.value).toBe(true);
      expect(config.isActiveDownloadTelemetryOwned.value).toBe(true);
      expect(config.activeDownloadLabel.value).toBe('llama-3-8b-instruct-q4_k_m.gguf');
      expect(config.activeDownloadPercent.value).toBe('42.5');

      // STT download active takes precedence for label and rounded percent
      sttDownloadState.value = {
        'idle-stt': { downloading: false, percent: 10 },
        'zipformer-ru': { downloading: true, percent: 67.6 },
        'whisper-small': { downloading: true, percent: 22.1 }
      };

      expect(config.activeSttDownload.value).toEqual({
        id: 'zipformer-ru',
        downloading: true,
        percent: 67.6
      });
      expect(config.activeDownloadLabel.value).toBe('zipformer-ru');
      expect(config.activeDownloadPercent.value).toBe('68');
      // Since downloadStore slot is still owned by LLM ('download'), STT does not own telemetry slot
      expect(config.isActiveDownloadTelemetryOwned.value).toBe(false);

      // When zipformer-ru owns the shared STT slot, isActiveDownloadTelemetryOwned becomes true
      downloadStore.taskType = 'stt-download';
      downloadStore.currentFilename = 'zipformer-ru';
      expect(config.isActiveDownloadTelemetryOwned.value).toBe(true);
    });

    it('exposes activeSttVerification with isCancellable=true only for gigaam-ctc and enforces priority order', () => {
      const config = createConfig();

      // 7. Default (IDLE) -> НЕ ПРОВЕРЕНО
      expect(config.modelsHeaderStatus.value).toEqual({ label: 'НЕ ПРОВЕРЕНО', tone: 'off' });

      // 6. SYNCED -> НА ДИСКЕ: N
      diskCheckStatus.value = 'SYNCED';
      installedQuantsCount.value = 4;
      expect(config.modelsHeaderStatus.value).toEqual({ label: 'НА ДИСКЕ: 4', tone: 'ok' });

      // 5. UNAVAILABLE -> IPC НЕДОСТУПЕН
      diskCheckStatus.value = 'UNAVAILABLE';
      expect(config.modelsHeaderStatus.value).toEqual({ label: 'IPC НЕДОСТУПЕН', tone: 'warn' });

      // 4. ERROR -> ОШИБКА ДИСКА
      diskCheckStatus.value = 'ERROR';
      expect(config.modelsHeaderStatus.value).toEqual({ label: 'ОШИБКА ДИСКА', tone: 'err' });

      // 3. CHECKING -> ПРОВЕРКА ДИСКА
      diskCheckStatus.value = 'CHECKING';
      expect(config.modelsHeaderStatus.value).toEqual({ label: 'ПРОВЕРКА ДИСКА', tone: 'warn' });

      // 2. Active STT verification overrides diskCheckStatus with ПРОВЕРКА SHA-256
      verifyingIds.value = new Set(['zipformer-ru']);
      expect(config.activeSttVerification.value).toEqual({ id: 'zipformer-ru', isCancellable: false });
      expect(config.hasAnyActiveDownload.value).toBe(false);
      expect(config.activeDownloadLabel.value).toBe('zipformer-ru');
      expect(config.activeDownloadPercent.value).toBe('0');
      expect(config.modelsHeaderStatus.value).toEqual({ label: 'ПРОВЕРКА SHA-256', tone: 'warn' });

      verifyingIds.value = new Set(['gigaam-ctc']);
      expect(config.activeSttVerification.value).toEqual({ id: 'gigaam-ctc', isCancellable: true });

      // 1. Active download (LLM or STT) overrides activeSttVerification
      downloadStore.isDownloading = true;
      downloadStore.taskType = 'download';
      downloadStore.hasActiveLlmDownload = true;
      downloadStore.activeLlmDownloadFilename = 'qwen1.5-0.5b-chat-q4_k_m.gguf';
      downloadStore.llmProgressPercent = '55.0';
      downloadStore.progressPercent = '55.0';
      expect(config.modelsHeaderStatus.value).toEqual({ label: 'ЗАГРУЗКА 55.0%', tone: 'warn' });

      // Paused for voice during active download when LLM owns the telemetry slot
      downloadStore.isPausedForVoice = true;
      expect(config.modelsHeaderStatus.value).toEqual({ label: 'ПАУЗА (ГОЛОС)', tone: 'warn' });

      // When a background STT download is displayed while LLM owns the paused telemetry slot,
      // modelsHeaderStatus must reflect the STT download progress rather than LLM's pause state
      sttDownloadState.value = {
        'zipformer-ru': { downloading: true, percent: 33 }
      };
      expect(config.isActiveDownloadTelemetryOwned.value).toBe(false);
      expect(config.modelsHeaderStatus.value).toEqual({ label: 'ЗАГРУЗКА 33%', tone: 'warn' });
    });

    it('prioritizes cancellable verification (gigaam-ctc) when multiple models are in verifyingIds', () => {
      const config = createConfig();

      verifyingIds.value = new Set(['zipformer-ru', 'gigaam-ctc']);
      expect(config.activeSttVerification.value).toEqual({
        id: 'gigaam-ctc',
        isCancellable: true
      });
    });
  });

  describe('diskBannerStyle branches and RAM/VRAM descriptions', () => {
    it('returns exact titles, subtitles, and iconCls for every diskCheckStatus branch', () => {
      const config = createConfig();

      // IDLE (default)
      expect(config.diskBannerStyle.value).toEqual({
        iconCls: 'text-[var(--arc-text-muted)]',
        title: 'Состояние хранилища не проверено',
        subtitle: 'Нажмите «Проверить диск» для сканирования установленных моделей.'
      });

      // CHECKING
      diskCheckStatus.value = 'CHECKING';
      expect(config.diskBannerStyle.value).toEqual({
        iconCls: 'text-[var(--status-warn)]',
        title: 'Проверка каталога моделей...',
        subtitle: 'Сканирование установленных GGUF/STT весов и проверка статуса подсистем.'
      });

      // ERROR with fallback message and custom error message
      diskCheckStatus.value = 'ERROR';
      diskCheckError.value = null;
      expect(config.diskBannerStyle.value).toEqual({
        iconCls: 'text-[var(--status-err)]',
        title: 'Ошибка проверки локального хранилища',
        subtitle: 'Не удалось прочитать файлы моделей на диске.'
      });

      diskCheckError.value = 'Отказано в доступе к каталогу';
      expect(config.diskBannerStyle.value.subtitle).toBe('Отказано в доступе к каталогу');

      // UNAVAILABLE
      diskCheckStatus.value = 'UNAVAILABLE';
      expect(config.diskBannerStyle.value).toEqual({
        iconCls: 'text-[var(--status-warn)]',
        title: 'Локальная проверка недоступна (режим предпросмотра)',
        subtitle: 'Файловая система Electron IPC недоступна в текущем браузерном окружении.'
      });

      // SYNCED with RAM (useGpuCalc = false)
      diskCheckStatus.value = 'SYNCED';
      installedQuantsCount.value = 3;
      targetMemoryGb.value = 16;
      useGpuCalc.value = false;
      systemVramGb.value = 8;
      expect(config.diskBannerStyle.value).toEqual({
        iconCls: 'text-[var(--status-ok)]',
        title: 'Активных загрузок нет · Хранилище синхронизировано',
        subtitle: 'Проверено на диске: 3. Совместимость под 16 ГБ (ОЗУ).'
      });

      // SYNCED with VRAM (useGpuCalc = true and systemVramGb > 0)
      useGpuCalc.value = true;
      targetMemoryGb.value = 8;
      expect(config.diskBannerStyle.value.subtitle).toBe(
        'Проверено на диске: 3. Совместимость под 8 ГБ (VRAM).'
      );

      // SYNCED with unknown memory profile (targetMemoryGb = null)
      targetMemoryGb.value = null;
      expect(config.diskBannerStyle.value.subtitle).toBe(
        'Проверено на диске: 3. Профиль памяти не определён (совместимость помечена как неизвестная).'
      );
    });
  });
});
