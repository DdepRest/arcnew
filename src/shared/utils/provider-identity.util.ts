export const GEMINI_DRAFT_ID_PREFIX = 'draft:gemini:';
export const LEGACY_GEMINI_DRAFT_ID_PREFIX = 'gemini_draft_';

/**
 * Identifies metadata-only Gemini draft profiles, including legacy `gemini_draft_*` IDs.
 * Draft profiles never own, resolve, write, or delete canonical Gemini credentials.
 */
export function isGeminiDraftProviderId(providerId?: string | null): boolean {
  if (!providerId || typeof providerId !== 'string') return false;
  const normalized = providerId.trim().toLowerCase();
  return (
    normalized.startsWith(GEMINI_DRAFT_ID_PREFIX) ||
    normalized.startsWith(LEGACY_GEMINI_DRAFT_ID_PREFIX)
  );
}

/**
 * Identifies genuine credential-bearing Gemini provider IDs (excluding any draft ID).
 */
export function isCanonicalGeminiProviderId(providerId?: string | null): boolean {
  if (!providerId || typeof providerId !== 'string') return false;
  const normalized = providerId.trim().toLowerCase();
  if (isGeminiDraftProviderId(normalized)) return false;
  return normalized.includes('gemini');
}

/**
 * Builds a collision-free metadata-only Gemini draft ID in the dedicated draft namespace.
 */
export function createGeminiDraftId(stamp: number, existingIds?: Iterable<string>): string {
  const taken = new Set<string>();
  if (existingIds) {
    for (const id of existingIds) {
      taken.add(String(id).trim().toLowerCase());
    }
  }
  const base = `${GEMINI_DRAFT_ID_PREFIX}${stamp}`;
  if (!taken.has(base.toLowerCase())) {
    return base;
  }
  let suffix = 1;
  while (taken.has(`${base}_${suffix}`.toLowerCase())) {
    suffix += 1;
  }
  return `${base}_${suffix}`;
}
