export interface TranscriptSegment {
  startSec: number;
  endSec: number;
  text: string;
}

export interface ModelItem {
  id: string;
  name: string;
  badge: string;
  badgeClass: string;
  size: string;
  isCloud: boolean;
  description: string;
}

export type TranscriptionProcessStep = 'idle' | 'decoding' | 'uploading' | 'transcribing';

export interface DeviceInfoCard {
  title: string;
  activeDeviceName: string;
  speedMultiplier: string;
  memoryUsage: string;
  engine: string;
  badgeText: string;
  badgeClass: string;
  description: string;
  iconColor: string;
}

export interface TimeEstimateInput {
  hasFile: boolean;
  audioDurationSec: number;
  isCloudSelected: boolean;
  selectedDevice: string;
  selectedModelId: string;
}

export interface BuildTranscriptTxtParams {
  fileName: string;
  modelId: string;
  createdAtFormatted: string;
  durationFormatted: string;
  segments: readonly TranscriptSegment[];
}

export function createInitialTranscriptionModels(cloudGeminiModelId: string = 'gemini-2.5-flash'): ModelItem[] {
  return [
    {
      id: 'Xenova/whisper-tiny',
      name: 'Whisper Tiny (Local)',
      badge: 'СЛАБАЯ ТОЧНОСТЬ // WORST',
      badgeClass: 'text-[var(--status-err)] border border-[var(--arc-hairline)]',
      size: '~75 MB',
      isCloud: false,
      description:
        'Самая маленькая локальная модель. Моментальное скачивание и сверхбыстрый запуск, но допускает много грамматических и смысловых ошибок на русском языке.'
    },
    {
      id: 'Xenova/whisper-base',
      name: 'Whisper Base (Local)',
      badge: 'СЛЕДУЮЩИЙ УРОВЕНЬ // MEDIUM',
      badgeClass: 'text-[var(--status-warn)] border border-[var(--arc-hairline)]',
      size: '~140 MB',
      isCloud: false,
      description:
        'Сбалансированное локальное решение. Средняя точность распознавания русского языка, умеренное потребление процессорных ресурсов при обработке.'
    },
    {
      id: 'Xenova/whisper-small',
      name: 'Whisper Small (Local)',
      badge: 'ХОРОШАЯ ТОЧНОСТЬ // GOOD',
      badgeClass: 'text-[var(--accent)] border border-[var(--arc-hairline)]',
      size: '~460 MB',
      isCloud: false,
      description:
        'Лучшая локальная модель. Очень высокая точность и понимание сложных русских фраз, но требует больше времени на первоначальное скачивание и мощный процессор.'
    },
    {
      id: cloudGeminiModelId,
      name: 'Gemini Flash (Cloud)',
      badge: 'НЕПРЕВЗОЙДЕННО // THE BEST',
      badgeClass: 'text-[var(--status-ok)] border border-[var(--arc-hairline)] font-bold',
      size: '0 MB',
      isCloud: true,
      description:
        'Самая точная и продвинутая нейросеть. Моментальный анализ аудио любого формата за секунды, идеальная пунктуация и выделение говорящих без нагрузки на ваш компьютер.'
    }
  ];
}

export function getTranscriptionDeviceInfo(selectedDevice: string, gpuName: string): DeviceInfoCard {
  if (selectedDevice === 'cuda') {
    return {
      title: 'УСКОРИТЕЛЬ: NVIDIA CUDA (TENSOR CORES)',
      activeDeviceName: gpuName && !gpuName.includes('ЦП') ? gpuName : 'NVIDIA GPU (CUDA Driver Active)',
      speedMultiplier: '30x – 50x ускорение',
      memoryUsage: 'VRAM ~1.2 - 2.5 GB',
      engine: 'ONNX Runtime (CUDA Execution Provider)',
      badgeText: 'МАКСИМАЛЬНАЯ СКОРОСТЬ',
      badgeClass: 'text-[var(--status-ok)] border border-[var(--arc-hairline)]',
      description:
        'Используются аппаратные тензорные ядра NVIDIA GPU. Инференс модели выполняется с минимальной задержкой в фоновом GPU-потоке.',
      iconColor: 'text-[var(--status-ok)]'
    };
  }
  if (selectedDevice === 'dml') {
    return {
      title: 'УСКОРИТЕЛЬ: DIRECTML (DIRECTX 12 GPU)',
      activeDeviceName: gpuName && !gpuName.includes('ЦП') ? gpuName : 'Универсальный GPU (DirectML)',
      speedMultiplier: '15x – 30x ускорение',
      memoryUsage: 'Shared VRAM ~1.0 - 2.0 GB',
      engine: 'ONNX Runtime (DirectML Execution Provider)',
      badgeText: 'УНИВЕРСАЛЬНЫЙ GPU',
      badgeClass: 'text-[var(--accent)] border border-[var(--arc-hairline)]',
      description:
        'Ускорение через кросс-платформенный API DirectML (DirectX 12). Совместимо с видеокартами AMD Radeon, Intel Arc / Iris, Apple Silicon и NVIDIA.',
      iconColor: 'text-[var(--accent)]'
    };
  }
  return {
    title: 'УСКОРИТЕЛЬ: ЦП (WASM / CPU RUNTIME)',
    activeDeviceName: 'Центральный процессор (Multi-threaded WebAssembly)',
    speedMultiplier: '1x – 3x (Базовая скорость)',
    memoryUsage: 'RAM ~400 MB - 1.1 GB',
    engine: 'ONNX Runtime Web (WASM / SIMD execution)',
    badgeText: 'МАКСИМАЛЬНАЯ СОВМЕСТИМОСТЬ',
    badgeClass: 'text-[var(--status-warn)] border border-[var(--arc-hairline)]',
    description:
      'Инференс выполняется силами стандартного процессора (CPU) через SIMD-ускоренный WebAssembly. Не требует наличия дискретной видеокарты и специализированных драйверов.',
    iconColor: 'text-[var(--status-warn)]'
  };
}

export function resolveDefaultDeviceFromGpuName(gpu?: string | null): { device: string; gpuName: string } {
  if (gpu && typeof gpu === 'string' && gpu.trim().length > 0) {
    const gpuLower = gpu.toLowerCase();
    if (gpuLower.includes('nvidia') || gpuLower.includes('geforce') || gpuLower.includes('rtx') || gpuLower.includes('gtx')) {
      return { device: 'cuda', gpuName: gpu };
    }
    if (
      gpuLower.includes('amd') ||
      gpuLower.includes('radeon') ||
      gpuLower.includes('intel') ||
      gpuLower.includes('apple') ||
      gpuLower.includes('directml')
    ) {
      return { device: 'dml', gpuName: gpu };
    }
    return { device: 'cpu', gpuName: gpu };
  }
  return { device: 'cpu', gpuName: 'ЛОКАЛЬНЫЙ ЦП (CPU)' };
}

export function computeTranscriptionTimeEstimate(input: TimeEstimateInput): string {
  if (!input.hasFile) return '0 с.';
  const dur = input.audioDurationSec || 30;
  if (input.isCloudSelected) {
    return 'до 3-5 секунд';
  }
  let speedFactor = 1.0;
  if (input.selectedDevice === 'cuda') {
    speedFactor = 0.2;
  } else if (input.selectedDevice === 'dml') {
    speedFactor = 0.35;
  }
  if (input.selectedModelId === 'Xenova/whisper-tiny') {
    return `~${Math.max(1, Math.round(dur * 0.15 * speedFactor))} секунд`;
  }
  if (input.selectedModelId === 'Xenova/whisper-base') {
    return `~${Math.max(2, Math.round(dur * 0.35 * speedFactor))} секунд`;
  }
  if (input.selectedModelId === 'Xenova/whisper-small') {
    return `~${Math.max(3, Math.round(dur * 1.1 * speedFactor))} секунд`;
  }
  return 'рассчитывается...';
}

export function computeInitialRemainingSeconds(selectedModelId: string, audioDurationSec: number): number {
  if (selectedModelId === 'Xenova/whisper-tiny') {
    return Math.round(audioDurationSec * 0.15);
  }
  if (selectedModelId === 'Xenova/whisper-base') {
    return Math.round(audioDurationSec * 0.35);
  }
  if (selectedModelId === 'Xenova/whisper-small') {
    return Math.round(audioDurationSec * 1.1);
  }
  return 5;
}

export function getTranscriptionProcessStepText(step: TranscriptionProcessStep): string {
  switch (step) {
    case 'decoding':
      return 'ДЕКОДИРОВАНИЕ И ФИЛЬТРАЦИЯ АУДИОЧАСТОТ В PCM...';
    case 'uploading':
      return 'ПОДГОТОВКА И ОТПРАВКА ДАННЫХ ИИ...';
    case 'transcribing':
      return 'НЕЙРОННЫЙ СЕМАНТИЧЕСКИЙ АНАЛИЗ И СИНХРОНИЗАЦИЯ ТАЙМЛАЙНА...';
    default:
      return 'ОБРАБОТКА...';
  }
}

export function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return parseFloat((bytes / Math.pow(k, i)).toFixed(1)) + ' ' + sizes[i];
}

export function formatTime(seconds: number): string {
  if (!seconds || isNaN(seconds)) return '0:00';
  const mins = Math.floor(seconds / 60);
  const secs = Math.floor(seconds % 60);
  return `${mins}:${secs < 10 ? '0' : ''}${secs}`;
}

export function countTranscriptWords(text: string): number {
  if (!text) return 0;
  return text.split(/\s+/).filter((w) => w.trim().length > 0).length;
}

export function filterTranscriptSegments(segments: readonly TranscriptSegment[], search: string): TranscriptSegment[] {
  if (!search) return [...segments];
  const s = search.toLowerCase();
  return segments.filter((seg) => seg.text.toLowerCase().includes(s));
}

const TIMELINE_LINE_REGEX = /\[\s*(\d+):(\d+)(?:\.(\d+))?\s*(?:-|–)\s*(\d+):(\d+)(?:\.(\d+))?\s*\]:\s*(.*)/i;

export function parseTimelineFromText(rawText: string, audioDurationSec: number): TranscriptSegment[] {
  const segments: TranscriptSegment[] = [];
  const lines = rawText.split('\n');

  for (const line of lines) {
    const match = line.match(TIMELINE_LINE_REGEX);
    if (match) {
      const startMins = parseInt(match[1], 10);
      const startSecs = parseInt(match[2], 10);
      const startMs = match[3] ? parseInt(match[3], 10) / 100 : 0;
      const endMins = parseInt(match[4], 10);
      const endSecs = parseInt(match[5], 10);
      const endMs = match[6] ? parseInt(match[6], 10) / 100 : 0;
      const text = match[7].trim();
      const startSec = startMins * 60 + startSecs + startMs;
      const endSec = endMins * 60 + endSecs + endMs;
      segments.push({ startSec, endSec, text });
    }
  }

  if (segments.length === 0) {
    const textClean = rawText.replace(/\[\s*\d+:\d+.*?\s*\]/g, '').trim();
    const sentences = textClean.split(/(?<=[.!?])\s+/);
    const step = audioDurationSec / Math.max(1, sentences.length);
    sentences.forEach((sentence, idx) => {
      if (sentence.trim()) {
        segments.push({
          startSec: idx * step,
          endSec: (idx + 1) * step,
          text: sentence.trim()
        });
      }
    });
  }

  return segments;
}

export function mapWhisperChunksToSegments(chunks?: any[]): TranscriptSegment[] {
  if (!chunks || !Array.isArray(chunks)) return [];
  return chunks.map((chunk: any) => {
    const start =
      chunk?.timestamp && Array.isArray(chunk.timestamp) && typeof chunk.timestamp[0] === 'number'
        ? chunk.timestamp[0]
        : 0;
    const end =
      chunk?.timestamp && Array.isArray(chunk.timestamp) && typeof chunk.timestamp[1] === 'number'
        ? chunk.timestamp[1]
        : 0;
    return {
      startSec: start,
      endSec: end,
      text: chunk?.text || ''
    };
  });
}

export function deduplicateStreamingChunks(
  existingSegments: readonly TranscriptSegment[],
  chunkBuffer: readonly any[]
): TranscriptSegment[] {
  const result = [...existingSegments];
  for (const chunk of chunkBuffer) {
    const startSec =
      chunk?.timestamp && typeof chunk.timestamp[0] === 'number' ? chunk.timestamp[0] : 0;
    const endSec =
      chunk?.timestamp && typeof chunk.timestamp[1] === 'number' ? chunk.timestamp[1] : startSec || 0;
    const textClean = (chunk?.text || '').trim();
    const recentSegments = result.slice(-20);
    const duplicate = recentSegments.some(
      (s) => s.text === textClean && Math.abs(s.startSec - startSec) < 1.0
    );
    if (!duplicate && textClean) {
      result.push({
        startSec,
        endSec,
        text: textClean
      });
    }
  }
  return result;
}

export function isTranscriptionCancelledError(error: unknown): boolean {
  if (!error) return false;
  const str = String((error as { message?: unknown })?.message ?? error);
  return str.includes('cancelled') || str.includes('Cancel') || str.includes('Отмена');
}

export function buildTranscriptTxtContent(params: BuildTranscriptTxtParams): string {
  let content = `=== РАСШИФРОВКА АУДИОФАЙЛА: ${params.fileName || 'AUDIO'} ===\n`;
  content += `Модель обработки: ${params.modelId}\n`;
  content += `Дата создания: ${params.createdAtFormatted}\n`;
  content += `Длительность: ${params.durationFormatted}\n\n`;

  params.segments.forEach((seg) => {
    content += `[${formatTime(seg.startSec)} - ${formatTime(seg.endSec)}]: ${seg.text}\n`;
  });

  return content;
}

export type MultimodalConfigStatus = 'checking' | 'ready' | 'missing_key' | 'unknown';
export type LocalModelStatus = 'checking' | 'downloaded' | 'missing' | 'unknown';
export type MultimodalConfigParseResult =
  | { status: 'ready'; model: string; hasKey: true }
  | { status: 'missing_key'; model: string; hasKey: false }
  | { status: 'unknown' };
export interface TranscriptionReadinessInput {
  isProcessing: boolean; isDownloading: boolean; isCloudSelected: boolean;
  localModelStatus: LocalModelStatus; multimodalConfigStatus: MultimodalConfigStatus;
}
export interface TranscriptionReadinessStatus { label: string; tone: 'ok' | 'warn' | 'err' | 'off'; pulse: boolean; }

export function parseMultimodalConfigResponse(info: unknown): MultimodalConfigParseResult {
  if (typeof info !== 'object' || info === null) return { status: 'unknown' };
  const { model, hasKey } = info as { model?: unknown; hasKey?: unknown };
  if (typeof model !== 'string' || !model.trim() || typeof hasKey !== 'boolean') return { status: 'unknown' };
  return hasKey ? { status: 'ready', model, hasKey: true } : { status: 'missing_key', model, hasKey: false };
}

export function createInitialLocalModelStatusMap(models: readonly ModelItem[]): Record<string, LocalModelStatus> {
  return Object.fromEntries(models.filter((m) => !m.isCloud).map((m) => [m.id, 'checking' as const]));
}

export function finalizePendingLocalModels(
  statusMap: Record<string, LocalModelStatus>, downloadedMap: Record<string, boolean>, models: readonly ModelItem[]
): { statusMap: Record<string, LocalModelStatus>; downloadedMap: Record<string, boolean> } {
  const statusOut = { ...statusMap }; const downloadedOut = { ...downloadedMap };
  for (const m of models) if (!m.isCloud) {
    if (statusOut[m.id] === 'downloaded' || downloadedOut[m.id] === true) { statusOut[m.id] = 'downloaded'; downloadedOut[m.id] = true; }
    else if (statusOut[m.id] === 'checking') statusOut[m.id] = 'unknown';
  }
  return { statusMap: statusOut, downloadedMap: downloadedOut };
}

export function applyLocalModelCheckResult(
  statusMap: Record<string, LocalModelStatus>, downloadedMap: Record<string, boolean>, modelId: string, downloaded: unknown
) {
  if (statusMap[modelId] === 'downloaded' || downloadedMap[modelId] === true) {
    return { statusMap: { ...statusMap, [modelId]: 'downloaded' as const }, downloadedMap: { ...downloadedMap, [modelId]: true } };
  }
  if (typeof downloaded !== 'boolean') return { statusMap: { ...statusMap, [modelId]: 'unknown' as const }, downloadedMap };
  return { statusMap: { ...statusMap, [modelId]: downloaded ? ('downloaded' as const) : ('missing' as const) }, downloadedMap: { ...downloadedMap, [modelId]: downloaded } };
}

export function applyLocalModelCheckError(statusMap: Record<string, LocalModelStatus>, downloadedMap: Record<string, boolean>, modelId: string) {
  if (statusMap[modelId] === 'downloaded' || downloadedMap[modelId] === true) return { statusMap: { ...statusMap, [modelId]: 'downloaded' as const }, downloadedMap: { ...downloadedMap, [modelId]: true } };
  return { statusMap: { ...statusMap, [modelId]: 'unknown' as const }, downloadedMap };
}

export function resolveTranscriptionReadinessStatus(input: TranscriptionReadinessInput): TranscriptionReadinessStatus {
  if (input.isDownloading) return { label: 'ЗАГРУЗКА МОДЕЛИ', tone: 'warn', pulse: true };
  if (input.isProcessing) return { label: 'ОБРАБОТКА ПОТОКА', tone: 'warn', pulse: true };
  if (!input.isCloudSelected) {
    if (input.localModelStatus === 'checking') return { label: 'ПРОВЕРКА МОДЕЛИ', tone: 'warn', pulse: true };
    if (input.localModelStatus === 'missing') return { label: 'МОДЕЛЬ НЕ СКАЧАНА', tone: 'warn', pulse: false };
    if (input.localModelStatus === 'unknown') return { label: 'СТАТУС МОДЕЛИ НЕИЗВЕСТЕН', tone: 'off', pulse: false };
    return { label: 'ГОТОВ К РАБОТЕ', tone: 'ok', pulse: false };
  }
  if (input.multimodalConfigStatus === 'checking') return { label: 'ПРОВЕРКА ДОСТУПНОСТИ', tone: 'warn', pulse: true };
  if (input.multimodalConfigStatus === 'missing_key') return { label: 'API-КЛЮЧ НЕДОСТУПЕН', tone: 'err', pulse: false };
  if (input.multimodalConfigStatus === 'unknown') return { label: 'СТАТУС НЕИЗВЕСТЕН', tone: 'off', pulse: false };
  return { label: 'ГОТОВ К РАБОТЕ', tone: 'ok', pulse: false };
}
