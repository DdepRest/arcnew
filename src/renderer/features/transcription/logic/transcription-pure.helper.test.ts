import { describe, it, expect } from 'vitest';
import {
  createInitialTranscriptionModels,
  getTranscriptionDeviceInfo,
  resolveDefaultDeviceFromGpuName,
  computeTranscriptionTimeEstimate,
  computeInitialRemainingSeconds,
  getTranscriptionProcessStepText,
  formatBytes,
  formatTime,
  countTranscriptWords,
  filterTranscriptSegments,
  parseTimelineFromText,
  mapWhisperChunksToSegments,
  deduplicateStreamingChunks,
  isTranscriptionCancelledError,
  buildTranscriptTxtContent,
  parseMultimodalConfigResponse,
  createInitialLocalModelStatusMap,
  finalizePendingLocalModels,
  applyLocalModelCheckResult,
  applyLocalModelCheckError,
  resolveTranscriptionReadinessStatus
} from './transcription-pure.helper';

describe('transcription-pure.helper', () => {
  it('createInitialTranscriptionModels returns 4 models with dynamic cloud model id', () => {
    const models = createInitialTranscriptionModels('gemini-2.5-pro');
    expect(models).toHaveLength(4);
    expect(models.map((m) => m.id)).toEqual([
      'Xenova/whisper-tiny',
      'Xenova/whisper-base',
      'Xenova/whisper-small',
      'gemini-2.5-pro'
    ]);
    expect(models[3].isCloud).toBe(true);
  });

  it('resolveDefaultDeviceFromGpuName selects cuda for NVIDIA, dml for AMD/Intel/Apple, and cpu for fallback', () => {
    expect(resolveDefaultDeviceFromGpuName('NVIDIA GeForce RTX 4080')).toEqual({
      gpuName: 'NVIDIA GeForce RTX 4080',
      device: 'cuda'
    });
    expect(resolveDefaultDeviceFromGpuName('AMD Radeon RX 7900 XTX')).toEqual({
      gpuName: 'AMD Radeon RX 7900 XTX',
      device: 'dml'
    });
    expect(resolveDefaultDeviceFromGpuName('Microsoft Basic Render Driver')).toEqual({
      gpuName: 'Microsoft Basic Render Driver',
      device: 'cpu'
    });
    expect(resolveDefaultDeviceFromGpuName('')).toEqual({
      gpuName: 'ЛОКАЛЬНЫЙ ЦП (CPU)',
      device: 'cpu'
    });
  });

  it('getTranscriptionDeviceInfo returns matching metadata for cpu, dml, and cuda', () => {
    expect(getTranscriptionDeviceInfo('cpu', 'RTX 4070').title).toContain('ЦП');
    expect(getTranscriptionDeviceInfo('dml', 'RTX 4070').title).toContain('DIRECTML');
    expect(getTranscriptionDeviceInfo('cuda', 'RTX 4070').title).toContain('NVIDIA CUDA');
  });

  it('keeps computeTranscriptionTimeEstimate and computeInitialRemainingSeconds as distinct formulas', () => {
    // 1. Pre-start estimate: uses cloud + GPU/CPU speedFactor
    expect(
      computeTranscriptionTimeEstimate({
        hasFile: false,
        audioDurationSec: 120,
        isCloudSelected: false,
        selectedDevice: 'cpu',
        selectedModelId: 'Xenova/whisper-small'
      })
    ).toBe('0 с.');

    expect(
      computeTranscriptionTimeEstimate({
        hasFile: true,
        audioDurationSec: 100,
        isCloudSelected: true,
        selectedDevice: 'cpu',
        selectedModelId: 'gemini-2.5-flash'
      })
    ).toBe('до 3-5 секунд');

    // Local whisper-small on CPU: speedFactor = 1.0 -> round(100 * 1.1 * 1.0) = 110 секунд
    expect(
      computeTranscriptionTimeEstimate({
        hasFile: true,
        audioDurationSec: 100,
        isCloudSelected: false,
        selectedDevice: 'cpu',
        selectedModelId: 'Xenova/whisper-small'
      })
    ).toBe('~110 секунд');

    // Local whisper-small on DML: speedFactor = 0.35 -> round(100 * 1.1 * 0.35) = 39 секунд
    expect(
      computeTranscriptionTimeEstimate({
        hasFile: true,
        audioDurationSec: 100,
        isCloudSelected: false,
        selectedDevice: 'dml',
        selectedModelId: 'Xenova/whisper-small'
      })
    ).toBe('~39 секунд');

    // 2. Runtime countdown initial value: depends ONLY on modelId and audioDurationSec
    expect(computeInitialRemainingSeconds('gemini-2.5-flash', 100)).toBe(5);
    expect(computeInitialRemainingSeconds('Xenova/whisper-tiny', 100)).toBe(15);
    expect(computeInitialRemainingSeconds('Xenova/whisper-base', 100)).toBe(35);
    expect(computeInitialRemainingSeconds('Xenova/whisper-small', 100)).toBe(110);
  });

  it('formats bytes, time, processStepText, and word count accurately', () => {
    expect(formatBytes(0)).toBe('0 B');
    expect(formatBytes(1048576)).toBe('1 MB');
    expect(formatTime(0)).toBe('0:00');
    expect(formatTime(125)).toBe('2:05');
    expect(countTranscriptWords('')).toBe(0);
    expect(countTranscriptWords('  Привет   мир  A.R.C. ')).toBe(3);
    expect(getTranscriptionProcessStepText('decoding')).toContain('ДЕКОДИРОВАНИЕ');
    expect(getTranscriptionProcessStepText('idle')).toBe('ОБРАБОТКА...');
  });

  it('parses timeline from text with [MM:SS - MM:SS]: markers and falls back to sentence splitting', () => {
    const parsed = parseTimelineFromText('[00:05 - 01:10]: Первая фраза\n[01:10 - 02:00]: Вторая фраза', 120);
    expect(parsed).toEqual([
      { startSec: 5, endSec: 70, text: 'Первая фраза' },
      { startSec: 70, endSec: 120, text: 'Вторая фраза' }
    ]);

    const fallback = parseTimelineFromText('Первое предложение. Второе предложение.', 40);
    expect(fallback).toEqual([
      { startSec: 0, endSec: 20, text: 'Первое предложение.' },
      { startSec: 20, endSec: 40, text: 'Второе предложение.' }
    ]);
  });

  it('maps Whisper chunks and deduplicates streaming chunks within 1.0s window', () => {
    const mapped = mapWhisperChunksToSegments([
      { timestamp: [0, 4.2], text: 'Первый фрагмент' },
      { timestamp: [4.2, null], text: 'Второй фрагмент' }
    ]);
    expect(mapped).toEqual([
      { startSec: 0, endSec: 4.2, text: 'Первый фрагмент' },
      { startSec: 4.2, endSec: 0, text: 'Второй фрагмент' }
    ]);

    const initial = [{ startSec: 10, endSec: 12, text: 'Привет мир' }];
    const updated = deduplicateStreamingChunks(initial, [
      { timestamp: [10.4, 13], text: 'Привет мир' }, // duplicate within 1.0s -> skipped
      { timestamp: [15.0, 18.0], text: 'Следующий сегмент' }
    ]);
    expect(updated).toEqual([
      { startSec: 10, endSec: 12, text: 'Привет мир' },
      { startSec: 15, endSec: 18, text: 'Следующий сегмент' }
    ]);
  });

  it('detects cancelled errors and builds pure TXT export content without calling Date internally', () => {
    expect(isTranscriptionCancelledError('Operation cancelled by user')).toBe(true);
    expect(isTranscriptionCancelledError('Отмена операции')).toBe(true);
    expect(isTranscriptionCancelledError('CUDA out of memory')).toBe(false);

    const txt = buildTranscriptTxtContent({
      fileName: 'sample.wav',
      modelId: 'Xenova/whisper-small',
      createdAtFormatted: '04.12.2026, 12:00:00',
      durationFormatted: '1:30',
      segments: [{ startSec: 0, endSec: 5, text: 'Тестовая строка' }]
    });
    expect(txt).toContain('=== РАСШИФРОВКА АУДИОФАЙЛА: sample.wav ===');
    expect(txt).toContain('Модель обработки: Xenova/whisper-small');
    expect(txt).toContain('Дата создания: 04.12.2026, 12:00:00');
    expect(txt).toContain('[0:00 - 0:05]: Тестовая строка');

    expect(filterTranscriptSegments([{ startSec: 0, endSec: 5, text: 'Альфа Бета' }], 'бета')).toHaveLength(1);
  });

  it('parseMultimodalConfigResponse strictly validates non-empty string model and boolean hasKey', () => {
    expect(parseMultimodalConfigResponse({ model: 'gemini-2.5-pro', hasKey: true })).toEqual({
      status: 'ready',
      model: 'gemini-2.5-pro',
      hasKey: true
    });
    expect(parseMultimodalConfigResponse({ model: 'gemini-2.5-flash', hasKey: false })).toEqual({
      status: 'missing_key',
      model: 'gemini-2.5-flash',
      hasKey: false
    });
    for (const invalid of [
      undefined,
      null,
      'bad',
      {},
      { model: '', hasKey: false },
      { model: '   ', hasKey: true },
      { model: 123, hasKey: true },
      { model: 'gemini-2.5-flash' },
      { model: 'gemini-2.5-flash', hasKey: undefined },
      { model: 'gemini-2.5-flash', hasKey: null },
      { model: 'gemini-2.5-flash', hasKey: 'true' },
      { model: 'gemini-2.5-flash', hasKey: 1 },
      { model: 'gemini-2.5-flash', hasKey: 0 }
    ]) {
      expect(parseMultimodalConfigResponse(invalid)).toEqual({ status: 'unknown' });
    }
  });

  it('creates initial checking map only for local models and keeps finalizePendingLocalModels consistent on both maps', () => {
    const models = createInitialTranscriptionModels('gemini-2.5-flash');
    expect(createInitialLocalModelStatusMap(models)).toEqual({
      'Xenova/whisper-tiny': 'checking',
      'Xenova/whisper-base': 'checking',
      'Xenova/whisper-small': 'checking'
    });

    // statusMap confirms downloaded while downloadedMap is false/undefined -> both synchronize to downloaded/true
    const fromStatus = finalizePendingLocalModels(
      { 'Xenova/whisper-tiny': 'downloaded', 'Xenova/whisper-base': 'downloaded', 'Xenova/whisper-small': 'checking' },
      { 'gemini-2.5-flash': true, 'Xenova/whisper-tiny': false },
      models
    );
    expect(fromStatus.statusMap).toEqual({
      'Xenova/whisper-tiny': 'downloaded',
      'Xenova/whisper-base': 'downloaded',
      'Xenova/whisper-small': 'unknown'
    });
    expect(fromStatus.downloadedMap).toEqual({
      'gemini-2.5-flash': true,
      'Xenova/whisper-tiny': true,
      'Xenova/whisper-base': true
    });

    // downloadedMap confirms true while statusMap is checking/missing/unknown -> both synchronize to downloaded/true
    const fromDownloaded = finalizePendingLocalModels(
      { 'Xenova/whisper-tiny': 'checking', 'Xenova/whisper-base': 'missing', 'Xenova/whisper-small': 'unknown' },
      { 'gemini-2.5-flash': true, 'Xenova/whisper-tiny': true, 'Xenova/whisper-base': false, 'Xenova/whisper-small': false },
      models
    );
    expect(fromDownloaded.statusMap).toEqual({
      'Xenova/whisper-tiny': 'downloaded',
      'Xenova/whisper-base': 'missing',
      'Xenova/whisper-small': 'unknown'
    });
    expect(fromDownloaded.downloadedMap).toEqual({
      'gemini-2.5-flash': true,
      'Xenova/whisper-tiny': true,
      'Xenova/whisper-base': false,
      'Xenova/whisper-small': false
    });
  });

  it('guards both maps against reverse races in applyLocalModelCheckResult and applyLocalModelCheckError', () => {
    const id = 'Xenova/whisper-small';
    expect(applyLocalModelCheckResult({ [id]: 'checking' }, { [id]: false }, id, true)).toEqual({
      statusMap: { [id]: 'downloaded' },
      downloadedMap: { [id]: true }
    });
    expect(applyLocalModelCheckResult({ [id]: 'checking' }, { [id]: false }, id, false)).toEqual({
      statusMap: { [id]: 'missing' },
      downloadedMap: { [id]: false }
    });
    expect(applyLocalModelCheckResult({ [id]: 'checking' }, { [id]: false }, id, undefined)).toEqual({
      statusMap: { [id]: 'unknown' },
      downloadedMap: { [id]: false }
    });

    // Late false/non-boolean/error cannot downgrade either confirmed map
    expect(applyLocalModelCheckResult({ [id]: 'downloaded' }, { [id]: false }, id, false)).toEqual({
      statusMap: { [id]: 'downloaded' },
      downloadedMap: { [id]: true }
    });
    expect(applyLocalModelCheckResult({ [id]: 'checking' }, { [id]: true }, id, false)).toEqual({
      statusMap: { [id]: 'downloaded' },
      downloadedMap: { [id]: true }
    });
    expect(applyLocalModelCheckResult({ [id]: 'downloaded' }, { [id]: true }, id, 'invalid')).toEqual({
      statusMap: { [id]: 'downloaded' },
      downloadedMap: { [id]: true }
    });
    expect(applyLocalModelCheckError({ [id]: 'downloaded' }, { [id]: false }, id)).toEqual({
      statusMap: { [id]: 'downloaded' },
      downloadedMap: { [id]: true }
    });
    expect(applyLocalModelCheckError({ [id]: 'checking' }, { [id]: true }, id)).toEqual({
      statusMap: { [id]: 'downloaded' },
      downloadedMap: { [id]: true }
    });
    expect(applyLocalModelCheckError({ [id]: 'checking' }, { [id]: false }, id)).toEqual({
      statusMap: { [id]: 'unknown' },
      downloadedMap: { [id]: false }
    });
  });

  it('resolveTranscriptionReadinessStatus enforces all statuses, tones, pulse, priorities, and mode independence', () => {
    // Priorities 1 & 2 override everything
    expect(resolveTranscriptionReadinessStatus({
      isDownloading: true, isProcessing: true, isCloudSelected: true, localModelStatus: 'missing', multimodalConfigStatus: 'missing_key'
    })).toEqual({ label: 'ЗАГРУЗКА МОДЕЛИ', tone: 'warn', pulse: true });

    expect(resolveTranscriptionReadinessStatus({
      isDownloading: false, isProcessing: true, isCloudSelected: false, localModelStatus: 'unknown', multimodalConfigStatus: 'unknown'
    })).toEqual({ label: 'ОБРАБОТКА ПОТОКА', tone: 'warn', pulse: true });

    // Local mode ignores multimodalConfigStatus
    for (const cloud of ['checking', 'missing_key', 'unknown', 'ready'] as const) {
      expect(resolveTranscriptionReadinessStatus({
        isDownloading: false, isProcessing: false, isCloudSelected: false, localModelStatus: 'checking', multimodalConfigStatus: cloud
      })).toEqual({ label: 'ПРОВЕРКА МОДЕЛИ', tone: 'warn', pulse: true });
      expect(resolveTranscriptionReadinessStatus({
        isDownloading: false, isProcessing: false, isCloudSelected: false, localModelStatus: 'missing', multimodalConfigStatus: cloud
      })).toEqual({ label: 'МОДЕЛЬ НЕ СКАЧАНА', tone: 'warn', pulse: false });
      expect(resolveTranscriptionReadinessStatus({
        isDownloading: false, isProcessing: false, isCloudSelected: false, localModelStatus: 'unknown', multimodalConfigStatus: cloud
      })).toEqual({ label: 'СТАТУС МОДЕЛИ НЕИЗВЕСТЕН', tone: 'off', pulse: false });
      expect(resolveTranscriptionReadinessStatus({
        isDownloading: false, isProcessing: false, isCloudSelected: false, localModelStatus: 'downloaded', multimodalConfigStatus: cloud
      })).toEqual({ label: 'ГОТОВ К РАБОТЕ', tone: 'ok', pulse: false });
    }

    // Cloud mode ignores localModelStatus
    for (const local of ['checking', 'missing', 'unknown', 'downloaded'] as const) {
      expect(resolveTranscriptionReadinessStatus({
        isDownloading: false, isProcessing: false, isCloudSelected: true, localModelStatus: local, multimodalConfigStatus: 'checking'
      })).toEqual({ label: 'ПРОВЕРКА ДОСТУПНОСТИ', tone: 'warn', pulse: true });
      expect(resolveTranscriptionReadinessStatus({
        isDownloading: false, isProcessing: false, isCloudSelected: true, localModelStatus: local, multimodalConfigStatus: 'missing_key'
      })).toEqual({ label: 'API-КЛЮЧ НЕДОСТУПЕН', tone: 'err', pulse: false });
      expect(resolveTranscriptionReadinessStatus({
        isDownloading: false, isProcessing: false, isCloudSelected: true, localModelStatus: local, multimodalConfigStatus: 'unknown'
      })).toEqual({ label: 'СТАТУС НЕИЗВЕСТЕН', tone: 'off', pulse: false });
      expect(resolveTranscriptionReadinessStatus({
        isDownloading: false, isProcessing: false, isCloudSelected: true, localModelStatus: local, multimodalConfigStatus: 'ready'
      })).toEqual({ label: 'ГОТОВ К РАБОТЕ', tone: 'ok', pulse: false });
    }
  });
});
