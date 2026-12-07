import { describe, it, expect, beforeEach } from 'vitest';
import {
  applyConfirmedSttCancelState,
  captureGlobalSttCancelSnapshot,
  handleSttDownloadProgressEvent,
  type SttLifecycleStateContext
} from './model-hub-stt-lifecycle.helper';

describe('ARC-077.1 Model Hub STT Lifecycle Helper', () => {
  let ctx: SttLifecycleStateContext;
  let tokenCounter: number;
  let lastActionError: string | null;
  let syncedIds: string[];
  let completedCalls: number;

  beforeEach(() => {
    tokenCounter = 0;
    lastActionError = null;
    syncedIds = [];
    completedCalls = 0;

    ctx = {
      sttDownloadState: {},
      verifyingIds: new Set<string>(),
      cancelledIds: new Set<string>(),
      quantErrorMap: {},
      downloadState: {},
      sttOpTokenMap: {},
      allocateSttOpToken: () => ++tokenCounter,
      setDownloadActionError: (msg) => {
        lastActionError = msg;
      },
      syncQuantSnapshot: (id) => {
        syncedIds.push(id);
      },
      onCompleted: () => {
        completedCalls++;
      }
    };
  });

  it('transitions STT download progress through downloading -> verifying -> completed and allocates tokens', () => {
    const modelId = 'whisper-small';

    handleSttDownloadProgressEvent(ctx, { modelId, status: 'downloading', percent: 35 });
    expect(ctx.sttOpTokenMap[modelId]).toBe(1);
    expect(ctx.sttDownloadState[modelId]).toEqual({ downloading: true, percent: 35, error: undefined });
    expect(ctx.verifyingIds.has(modelId)).toBe(false);

    handleSttDownloadProgressEvent(ctx, { modelId, status: 'verifying', percent: 100 });
    expect(ctx.sttOpTokenMap[modelId]).toBe(1);
    expect(ctx.sttDownloadState[modelId]).toEqual({ downloading: false, percent: 100, error: undefined });
    expect(ctx.verifyingIds.has(modelId)).toBe(true);

    handleSttDownloadProgressEvent(ctx, { modelId, status: 'completed', percent: 100 });
    expect(ctx.sttOpTokenMap[modelId]).toBe(0);
    expect(ctx.verifyingIds.has(modelId)).toBe(false);
    expect(ctx.downloadState[modelId]).toEqual({ downloaded: true });
    expect(completedCalls).toBe(1);
    expect(syncedIds).toEqual([modelId, modelId, modelId]);
  });

  it('handles cancelled and error STT progress events and ignores unknown model IDs', () => {
    const modelId = 'zipformer-ru';

    handleSttDownloadProgressEvent(ctx, { modelId: 'invalid-unknown-stt', status: 'downloading', percent: 10 });
    expect(syncedIds).toHaveLength(0);

    handleSttDownloadProgressEvent(ctx, { modelId: 'sherpa-zipformer-ru', status: 'downloading', percent: 40 });
    handleSttDownloadProgressEvent(ctx, { modelId, status: 'error', error: 'SHA-256 mismatch' });
    expect(ctx.sttOpTokenMap[modelId]).toBe(0);
    expect(ctx.quantErrorMap[modelId]).toBe('SHA-256 mismatch');
    expect(lastActionError).toBe('SHA-256 mismatch');

    handleSttDownloadProgressEvent(ctx, { modelId, status: 'downloading', percent: 10 });
    handleSttDownloadProgressEvent(ctx, { modelId, status: 'cancelled' });
    expect(ctx.cancelledIds.has(modelId)).toBe(true);
    expect(ctx.quantErrorMap[modelId]).toBeUndefined();
  });

  it('rejects applyConfirmedSttCancelState when operation token mismatches and captures global cancel snapshot', () => {
    const modelId = 'whisper-small';
    ctx.sttDownloadState[modelId] = { downloading: true, percent: 60 };
    ctx.sttOpTokenMap[modelId] = 5;

    // Stale token must be ignored
    applyConfirmedSttCancelState(ctx, modelId, false, 4);
    expect(ctx.sttDownloadState[modelId].downloading).toBe(true);
    expect(ctx.cancelledIds.has(modelId)).toBe(false);

    // Snapshot captures active STT and token
    const snapshot = captureGlobalSttCancelSnapshot(ctx, {
      isDownloading: true,
      taskType: 'stt-download',
      currentFilename: modelId
    });
    expect(snapshot.capturedPiniaSttId).toBe(modelId);
    expect(Array.from(snapshot.capturedSttCandidates)).toEqual([modelId]);
    expect(snapshot.capturedSttTokens[modelId]).toBe(5);

    // Matching token cancels cleanly
    applyConfirmedSttCancelState(ctx, modelId, false, 5);
    expect(ctx.sttDownloadState[modelId]).toEqual({ downloading: false, percent: 0 });
    expect(ctx.cancelledIds.has(modelId)).toBe(true);
    expect(ctx.sttOpTokenMap[modelId]).toBe(0);
  });
});
