export const KNOWN_CANONICAL_STT_IDS: ReadonlySet<string> = new Set([
  'zipformer-ru',
  'whisper-small',
  'sherpa-en-archive.tar.bz2',
  'Xenova/whisper-base',
  'ggml-medium.bin',
  'gigaam-ctc',
  'silero-vad',
  'Xenova/whisper-tiny',
  'Xenova/whisper-small'
]);

export function normalizeSttQuantId(rawId: string): string {
  if (
    rawId === 'zipformer-ru' ||
    rawId === 'sherpa-zipformer-ru' ||
    rawId === 'sherpa-ru-archive.tar.bz2'
  ) {
    return 'zipformer-ru';
  }
  if (
    rawId === 'sherpa-en-archive.tar.bz2' ||
    rawId === 'sherpa-zipformer-en' ||
    rawId === 'zipformer-en'
  ) {
    return 'sherpa-en-archive.tar.bz2';
  }
  if (rawId === 'whisper-small') return 'whisper-small';
  if (
    rawId === 'Xenova/whisper-base' ||
    rawId === 'whisper-base-ru' ||
    rawId === 'whisper-base' ||
    rawId === 'sherpa-whisper-turbo'
  ) {
    return 'Xenova/whisper-base';
  }
  if (
    rawId === 'ggml-medium.bin' ||
    rawId === 'whisper-medium-ru' ||
    rawId === 'whisper-medium'
  ) {
    return 'ggml-medium.bin';
  }
  if (rawId === 'gigaam-ctc' || rawId === 'gigaam') return 'gigaam-ctc';
  return rawId;
}

export function normalizeValidSttQuantId(rawId: unknown): string | null {
  if (typeof rawId !== 'string') return null;
  const trimmed = rawId.trim();
  if (trimmed.length === 0) return null;
  const normalized = normalizeSttQuantId(trimmed);
  return KNOWN_CANONICAL_STT_IDS.has(normalized) ? normalized : null;
}

export function isIpcCancelConfirmed(res: unknown): boolean {
  if (res === true) return true;
  if (!res || typeof res !== 'object') return false;
  const r = res as { success?: unknown; cancelled?: unknown };
  if (r.cancelled === false || r.success === false) return false;
  return r.success === true || r.cancelled === true;
}
