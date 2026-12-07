import type { LlamaModel, LlamaChatSession } from 'node-llama-cpp';
import { computeTokenDiff, tokenizeWordsApprox } from './kv-prefill.utils';
import { sanitizeBuiltinModelName } from './builtin-llm-models.util';
import { mapBuiltinDialogHistory, stripBuiltinFormatTags } from './builtin-llm-text.util';

export interface BuiltinPrefillHost {
  isGenerating: boolean;
  isLoaded: boolean;
  currentModelName: string;
  model: LlamaModel | null;
  session: LlamaChatSession | null;
  prefillActive: boolean;
  prefillUserTokens: number[];
  prefillBaseHistoryTokenIndex: number;
  prefillUserStartTokenIndex: number;
  lastSyncedHistorySignature: string;
  activePrefillAbortController: AbortController | null;
  isModelDownloaded(modelName?: string): Promise<boolean>;
  initialize(modelName?: string, settings?: any): Promise<boolean>;
  resetIdleTimer(settings?: any): void;
}

export function syncBuiltinSessionHistory(host: BuiltinPrefillHost, mappedHistory: any[]): void {
  if (!host.session) return;
  const targetSig = JSON.stringify(mappedHistory);

  if (host.prefillActive && host.lastSyncedHistorySignature === targetSig) {
    (host.session as any)._canUseContextWindowForCompletion = true;
    return;
  }

  let targetHistory = mappedHistory;
  if (typeof (host.session as any).getChatHistory === 'function') {
    try {
      const existing = (host.session as any).getChatHistory();
      if (Array.isArray(existing)) {
        const systemItems = existing.filter((m: any) => m?.type === 'system');
        if (systemItems.length > 0) {
          targetHistory = [...systemItems, ...mappedHistory];
        }
      }
    } catch {}
  }

  host.session.setChatHistory(targetHistory as any);
  host.lastSyncedHistorySignature = targetSig;
}

export async function runBuiltinPrefillPartial(
  host: BuiltinPrefillHost,
  stableText: string,
  history: any[] = [],
  modelName?: string,
  settings?: any
): Promise<{
  evaluated: boolean;
  userTokens: number[];
  deltaTokens: number;
  rollbackTokens: number;
}> {
  if (host.isGenerating) {
    return { evaluated: false, userTokens: [], deltaTokens: 0, rollbackTokens: 0 };
  }

  const cleanInputText = stripBuiltinFormatTags(stableText || '');
  if (!cleanInputText) {
    return { evaluated: false, userTokens: [], deltaTokens: 0, rollbackTokens: 0 };
  }

  const targetModel = sanitizeBuiltinModelName(modelName || settings?.builtinLLMModel || 'LFM2.5-2.6B-Q4_K_M.gguf');
  if (!host.isLoaded || host.currentModelName !== targetModel || !host.session) {
    const exists = await host.isModelDownloaded(targetModel);
    if (!exists) {
      return { evaluated: false, userTokens: [], deltaTokens: 0, rollbackTokens: 0 };
    }
    try {
      const ok = await host.initialize(targetModel, settings);
      if (!ok || !host.session) {
        return { evaluated: false, userTokens: [], deltaTokens: 0, rollbackTokens: 0 };
      }
    } catch {
      return { evaluated: false, userTokens: [], deltaTokens: 0, rollbackTokens: 0 };
    }
  }

  host.resetIdleTimer(settings);

  const mappedHistory = mapBuiltinDialogHistory(history, cleanInputText);
  const historySig = JSON.stringify(mappedHistory);

  if (!host.prefillActive || host.lastSyncedHistorySignature !== historySig) {
    syncBuiltinSessionHistory(host, mappedHistory);
    const seq = (host.session as any)?.sequence;
    host.prefillBaseHistoryTokenIndex = seq?.nextTokenIndex ?? seq?.contextTokens?.length ?? 0;
    host.prefillUserTokens = [];
    host.prefillUserStartTokenIndex = -1;
    host.prefillActive = true;
  }

  const nextTokens: number[] =
    typeof (host.model as any)?.tokenize === 'function'
      ? Array.from((host.model as any).tokenize(cleanInputText)).map((t: any) => Number(t))
      : tokenizeWordsApprox(cleanInputText);

  const diff = computeTokenDiff(host.prefillUserTokens, nextTokens);
  if (diff.isIdentical && host.prefillUserTokens.length > 0) {
    return {
      evaluated: false,
      userTokens: host.prefillUserTokens,
      deltaTokens: 0,
      rollbackTokens: 0,
    };
  }

  const seq = (host.session as any)?.sequence;
  const getSeqLen = () => seq?.nextTokenIndex ?? seq?.contextTokens?.length ?? 0;

  if (diff.rollbackTokenCount > 0 && seq && typeof seq.eraseContextTokenRanges === 'function') {
    const seqLen = getSeqLen();
    const baseStart =
      host.prefillUserStartTokenIndex >= 0
        ? host.prefillUserStartTokenIndex
        : Math.max(0, (seqLen || host.prefillUserTokens.length) - host.prefillUserTokens.length);
    const eraseStart = Math.max(host.prefillBaseHistoryTokenIndex, baseStart + diff.commonPrefixLength);
    const eraseEnd = seqLen || (baseStart + host.prefillUserTokens.length);
    if (eraseEnd > eraseStart) {
      await seq.eraseContextTokenRanges([{ start: eraseStart, end: eraseEnd }]);
    }
  }

  if (host.activePrefillAbortController) {
    try { host.activePrefillAbortController.abort(); } catch {}
  }
  const abortController = new AbortController();
  host.activePrefillAbortController = abortController;

  try {
    if (typeof (host.session as any).preloadPrompt === 'function') {
      await (host.session as any).preloadPrompt(cleanInputText, { signal: abortController.signal });
      (host.session as any)._canUseContextWindowForCompletion = true;
      const seqLenAfter = getSeqLen();
      if (seqLenAfter > 0) {
        host.prefillUserStartTokenIndex = Math.max(host.prefillBaseHistoryTokenIndex, seqLenAfter - nextTokens.length);
      }
    } else if (seq && typeof seq.evaluateWithoutGeneratingNewTokens === 'function') {
      if (host.prefillUserStartTokenIndex < 0) {
        host.prefillUserStartTokenIndex = getSeqLen();
      }
      if (diff.deltaTokens.length > 0) {
        await seq.evaluateWithoutGeneratingNewTokens(diff.deltaTokens);
      }
    }

    host.prefillUserTokens = nextTokens;
    host.prefillActive = true;

    return {
      evaluated: true,
      userTokens: nextTokens,
      deltaTokens: diff.deltaTokens.length,
      rollbackTokens: diff.rollbackTokenCount,
    };
  } catch (err: any) {
    if (!abortController.signal.aborted) {
      console.debug(`[BuiltIn-LLM] Prefill evaluation warning: ${err?.message || err}`);
    }
    return { evaluated: false, userTokens: host.prefillUserTokens, deltaTokens: 0, rollbackTokens: 0 };
  } finally {
    if (host.activePrefillAbortController === abortController) {
      host.activePrefillAbortController = null;
    }
  }
}

export async function runBuiltinCancelPrefill(host: BuiltinPrefillHost): Promise<void> {
  if (host.activePrefillAbortController) {
    try { host.activePrefillAbortController.abort(); } catch {}
    host.activePrefillAbortController = null;
  }

  if (host.session && typeof (host.session as any)._stopAllPreloadAndPromptCompletions === 'function') {
    try { (host.session as any)._stopAllPreloadAndPromptCompletions(); } catch {}
  }

  if (host.prefillActive && host.session) {
    const seq = (host.session as any)?.sequence;
    if (seq && typeof seq.eraseContextTokenRanges === 'function') {
      const currentEnd = seq.nextTokenIndex ?? seq.contextTokens?.length ?? 0;
      if (currentEnd > host.prefillBaseHistoryTokenIndex) {
        try {
          await seq.eraseContextTokenRanges([{ start: host.prefillBaseHistoryTokenIndex, end: currentEnd }]);
        } catch {}
      }
    }
  }

  host.prefillActive = false;
  host.prefillUserTokens = [];
  host.prefillUserStartTokenIndex = -1;
}
