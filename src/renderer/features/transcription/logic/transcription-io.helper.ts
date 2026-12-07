import { isTranscriptionCancelledError } from './transcription-pure.helper';

export const WHISPER_UPLOAD_CHUNK_SIZE_BYTES = 10 * 1024 * 1024; // 10 MB chunks
export const WHISPER_UPLOAD_UI_YIELD_MS = 10;

export interface WhisperChunkedTransport {
  sendAudioChunk: (
    sessionId: string,
    chunk: ArrayBuffer,
    offset: number,
    totalSize: number
  ) => Promise<{ success?: boolean; error?: string } | any>;
  transcribeWhisperChunked: (
    modelName: string,
    sessionId: string,
    device?: string
  ) => Promise<{ success: boolean; result?: any; error?: string }>;
}

export interface ChunkedWhisperTransportParams {
  samples: Float32Array;
  modelId: string;
  device: string;
  transport: WhisperChunkedTransport;
  shouldAbort: () => boolean;
  onPhaseChange?: (phase: 'uploading_chunks' | 'local_inference') => void;
  onGpuFallback?: (errorMsg: string) => void;
  onLog?: (level: 'LOG' | 'WARN' | 'ERR', message: string, detail?: unknown) => void;
  createSessionId?: () => string;
  yieldMs?: number;
}

export interface WhisperTransportResult {
  success: boolean;
  cancelled?: boolean;
  result?: any;
  error?: string;
  usedCpuFallback?: boolean;
}

export function appendBoundedDebugLog(logs: string[], level: string, args: unknown[], maxEntries = 200): void {
  const msg = args
    .map((a) => {
      if (a instanceof Error) return a.message;
      if (typeof a === 'object') return JSON.stringify(a);
      return String(a);
    })
    .join(' ');
  const time = new Date().toLocaleTimeString('ru-RU', { hour12: false });
  logs.push(`[${time}] [${level}] ${msg}`);
  if (logs.length > maxEntries) {
    logs.shift();
  }
}

export function isSupportedMediaFile(file: File): boolean {
  return Boolean(file && (file.type.startsWith('audio/') || file.type.startsWith('video/')));
}

export async function prepareLocalAudioSamples(file: File): Promise<Float32Array> {
  const arrayBuffer = await file.arrayBuffer();
  const AudioCtxCtor =
    window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
  const audioCtx = new AudioCtxCtor();

  try {
    const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
    const targetSampleRate = 16000;
    const offlineCtx = new OfflineAudioContext(1, audioBuffer.duration * targetSampleRate, targetSampleRate);

    const bufferSource = offlineCtx.createBufferSource();
    bufferSource.buffer = audioBuffer;
    bufferSource.connect(offlineCtx.destination);
    bufferSource.start();

    const resampledBuffer = await offlineCtx.startRendering();
    return resampledBuffer.getChannelData(0);
  } finally {
    await audioCtx.close().catch(() => {});
  }
}

export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.readAsDataURL(file);
    reader.onload = () => {
      const result = reader.result as string;
      const base64 = result.split(',')[1];
      resolve(base64);
    };
    reader.onerror = (error) => reject(error);
  });
}

export function inferAudioMimeType(file: File): string {
  if (file.type) return file.type;
  const ext = file.name.split('.').pop()?.toLowerCase();
  if (ext === 'mp3') return 'audio/mp3';
  if (ext === 'wav') return 'audio/wav';
  if (ext === 'm4a') return 'audio/m4a';
  if (ext === 'ogg') return 'audio/ogg';
  return 'audio/mp3';
}

export function triggerTextFileDownload(content: string, originalFileName?: string): void {
  const blob = new Blob([content], { type: 'text/plain;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = `${originalFileName?.split('.')[0] || 'transcript'}_timeline.txt`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

async function uploadBufferInChunks(
  samples: Float32Array,
  sessionId: string,
  transport: WhisperChunkedTransport,
  shouldAbort: () => boolean,
  yieldMs: number
): Promise<boolean> {
  const totalBytes = samples.buffer.byteLength;
  for (let offset = 0; offset < totalBytes; offset += WHISPER_UPLOAD_CHUNK_SIZE_BYTES) {
    if (shouldAbort()) return false;
    const chunk = samples.buffer.slice(offset, offset + WHISPER_UPLOAD_CHUNK_SIZE_BYTES) as ArrayBuffer;
    await transport.sendAudioChunk(sessionId, chunk, offset, totalBytes);
    if (shouldAbort()) return false;
    await new Promise((r) => setTimeout(r, yieldMs));
    if (shouldAbort()) return false;
  }
  return !shouldAbort();
}

export async function executeChunkedWhisperTranscription(
  params: ChunkedWhisperTransportParams
): Promise<WhisperTransportResult> {
  const {
    samples,
    modelId,
    device,
    transport,
    shouldAbort,
    onPhaseChange,
    onGpuFallback,
    onLog,
    createSessionId = () => Date.now().toString(),
    yieldMs = WHISPER_UPLOAD_UI_YIELD_MS
  } = params;

  if (shouldAbort()) {
    return { success: false, cancelled: true, error: 'Transcription cancelled' };
  }

  const totalBytes = samples.buffer.byteLength;
  const primarySessionId = createSessionId();

  let response: { success: boolean; result?: any; error?: string };
  try {
    onLog?.('LOG', `[TranscriptionView] Initiating local Whisper with device: ${device}`);
    onLog?.(
      'LOG',
      `[TranscriptionView] Sending audio to main process in chunks of ${WHISPER_UPLOAD_CHUNK_SIZE_BYTES} bytes. Total size: ${totalBytes} bytes.`
    );
    onPhaseChange?.('uploading_chunks');
    const uploaded = await uploadBufferInChunks(samples, primarySessionId, transport, shouldAbort, yieldMs);
    if (!uploaded || shouldAbort()) {
      return { success: false, cancelled: true, error: 'Transcription cancelled' };
    }

    onPhaseChange?.('local_inference');
    response = await transport.transcribeWhisperChunked(modelId, primarySessionId, device);
  } catch (whisperErr: any) {
    onLog?.('WARN', '[TranscriptionView] Primary Whisper transcription attempt crashed:', whisperErr);
    response = { success: false, error: whisperErr?.message || String(whisperErr) };
  }

  const isCancelled = shouldAbort() || isTranscriptionCancelledError(response?.error);
  if (isCancelled) {
    return {
      success: false,
      cancelled: true,
      error: response?.error || 'Transcription cancelled'
    };
  }

  if (!response.success && device !== 'cpu') {
    const errMsg = response.error || '';
    onGpuFallback?.(errMsg);
    onLog?.('WARN', '[TranscriptionView] GPU run failed. Falling back to CPU...');

    const fallbackSessionId = `${createSessionId()}_fallback`;
    onPhaseChange?.('uploading_chunks');
    const fallbackUploaded = await uploadBufferInChunks(samples, fallbackSessionId, transport, shouldAbort, yieldMs);
    if (!fallbackUploaded || shouldAbort()) {
      return { success: false, cancelled: true, error: 'Transcription cancelled' };
    }

    onPhaseChange?.('local_inference');
    try {
      response = await transport.transcribeWhisperChunked(modelId, fallbackSessionId, 'cpu');
    } catch (cpuErr: any) {
      response = { success: false, error: cpuErr?.message || String(cpuErr) };
    }

    if (shouldAbort() || isTranscriptionCancelledError(response?.error)) {
      return {
        success: false,
        cancelled: true,
        error: response?.error || 'Transcription cancelled',
        usedCpuFallback: true
      };
    }

    return {
      success: Boolean(response.success),
      result: response.result,
      error: response.error,
      usedCpuFallback: true
    };
  }

  return {
    success: Boolean(response.success),
    result: response.result,
    error: response.error,
    usedCpuFallback: false
  };
}
