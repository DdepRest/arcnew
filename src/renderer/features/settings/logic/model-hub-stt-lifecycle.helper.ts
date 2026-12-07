import {
  isSttVerificationCancellable,
  normalizeValidSttQuantId
} from './model-hub-state.helper';

export interface SttDownloadProgressRecord {
  downloading: boolean;
  percent: number;
  error?: string;
}

export interface SttLifecycleStateContext {
  sttDownloadState: Record<string, SttDownloadProgressRecord>;
  verifyingIds: Set<string>;
  cancelledIds: Set<string>;
  quantErrorMap: Record<string, string>;
  downloadState: Record<string, { downloaded: boolean }>;
  sttOpTokenMap: Record<string, number>;
  allocateSttOpToken: () => number;
  setDownloadActionError: (msg: string) => void;
  syncQuantSnapshot: (id: string) => void;
  onCompleted: () => void;
}

export interface GlobalSttCancelSnapshot {
  capturedPiniaSttId: string | null;
  capturedSttCandidates: Set<string>;
  capturedSttTokens: Record<string, number>;
}

export function handleSttDownloadProgressEvent(
  ctx: SttLifecycleStateContext,
  data: any
): void {
  const targetId = normalizeValidSttQuantId(data?.modelId);
  if (!targetId) return;

  const status = data?.status;
  if (
    status !== 'downloading' &&
    status !== 'verifying' &&
    status !== 'completed' &&
    status !== 'cancelled' &&
    status !== 'error'
  ) {
    return;
  }

  const prevPercent = ctx.sttDownloadState[targetId]?.percent ?? 0;
  const nextPercent = Number.isFinite(data.percent) ? data.percent : prevPercent;

  if (status === 'downloading') {
    if (!ctx.sttDownloadState[targetId]?.downloading || !ctx.sttOpTokenMap[targetId]) {
      ctx.sttOpTokenMap[targetId] = ctx.allocateSttOpToken();
    }
    ctx.sttDownloadState[targetId] = {
      downloading: true,
      percent: Number.isFinite(data.percent) ? data.percent : 0,
      error: undefined
    };
    ctx.verifyingIds.delete(targetId);
    ctx.cancelledIds.delete(targetId);
    delete ctx.quantErrorMap[targetId];
  } else if (status === 'verifying') {
    if (!ctx.sttOpTokenMap[targetId]) {
      ctx.sttOpTokenMap[targetId] = ctx.allocateSttOpToken();
    }
    ctx.sttDownloadState[targetId] = {
      downloading: false,
      percent: nextPercent,
      error: undefined
    };
    ctx.verifyingIds.add(targetId);
    ctx.cancelledIds.delete(targetId);
    delete ctx.quantErrorMap[targetId];
  } else if (status === 'completed') {
    ctx.sttOpTokenMap[targetId] = 0;
    ctx.sttDownloadState[targetId] = {
      downloading: false,
      percent: 100,
      error: undefined
    };
    ctx.verifyingIds.delete(targetId);
    ctx.cancelledIds.delete(targetId);
    delete ctx.quantErrorMap[targetId];
    ctx.downloadState[targetId] = { downloaded: true };
    ctx.onCompleted();
  } else if (status === 'cancelled') {
    ctx.sttOpTokenMap[targetId] = 0;
    ctx.sttDownloadState[targetId] = {
      downloading: false,
      percent: 0,
      error: undefined
    };
    ctx.verifyingIds.delete(targetId);
    ctx.cancelledIds.add(targetId);
    delete ctx.quantErrorMap[targetId];
  } else if (status === 'error') {
    ctx.sttOpTokenMap[targetId] = 0;
    const errMsg = data.error || 'Ошибка скачивания STT модели';
    ctx.sttDownloadState[targetId] = {
      downloading: false,
      percent: nextPercent,
      error: data.error || 'Ошибка скачивания STT'
    };
    ctx.verifyingIds.delete(targetId);
    ctx.cancelledIds.delete(targetId);
    ctx.quantErrorMap[targetId] = errMsg;
    ctx.setDownloadActionError(errMsg);
  }

  ctx.syncQuantSnapshot(targetId);
}

export function applyConfirmedSttCancelState(
  ctx: Pick<
    SttLifecycleStateContext,
    | 'sttDownloadState'
    | 'verifyingIds'
    | 'cancelledIds'
    | 'quantErrorMap'
    | 'downloadState'
    | 'sttOpTokenMap'
    | 'syncQuantSnapshot'
  >,
  id: string,
  allowIdlePiniaTarget = false,
  expectedToken?: number
): void {
  if (expectedToken !== undefined && (ctx.sttOpTokenMap[id] ?? 0) !== expectedToken) return;

  if (ctx.sttDownloadState[id]?.downloading === true) {
    ctx.sttOpTokenMap[id] = 0;
    ctx.sttDownloadState[id] = { downloading: false, percent: 0 };
    ctx.cancelledIds.add(id);
    delete ctx.quantErrorMap[id];
    ctx.syncQuantSnapshot(id);
  } else if (ctx.verifyingIds.has(id) && isSttVerificationCancellable(id)) {
    ctx.sttOpTokenMap[id] = 0;
    ctx.verifyingIds.delete(id);
    ctx.sttDownloadState[id] = { downloading: false, percent: 0 };
    ctx.cancelledIds.add(id);
    delete ctx.quantErrorMap[id];
    ctx.syncQuantSnapshot(id);
  } else if (
    allowIdlePiniaTarget &&
    !ctx.verifyingIds.has(id) &&
    !ctx.downloadState[id]?.downloaded &&
    !ctx.quantErrorMap[id]
  ) {
    ctx.sttOpTokenMap[id] = 0;
    ctx.sttDownloadState[id] = { downloading: false, percent: 0 };
    ctx.cancelledIds.add(id);
    ctx.syncQuantSnapshot(id);
  }
}

export function captureGlobalSttCancelSnapshot(
  ctx: Pick<SttLifecycleStateContext, 'sttDownloadState' | 'verifyingIds' | 'sttOpTokenMap'>,
  piniaSlot: { isDownloading: boolean; taskType: string | null; currentFilename: string }
): GlobalSttCancelSnapshot {
  const capturedActiveSttIds = Object.keys(ctx.sttDownloadState).filter(
    (k) => ctx.sttDownloadState[k]?.downloading
  );
  const capturedCancellableVerifyingIds = Array.from(ctx.verifyingIds).filter((id) =>
    isSttVerificationCancellable(id)
  );
  const capturedPiniaSttId =
    piniaSlot.isDownloading && piniaSlot.taskType === 'stt-download'
      ? normalizeValidSttQuantId(piniaSlot.currentFilename)
      : null;

  const capturedSttCandidates = new Set<string>([
    ...capturedActiveSttIds,
    ...capturedCancellableVerifyingIds,
    ...(capturedPiniaSttId ? [capturedPiniaSttId] : [])
  ]);

  const capturedSttTokens: Record<string, number> = {};
  for (const id of capturedSttCandidates) {
    capturedSttTokens[id] = ctx.sttOpTokenMap[id] ?? 0;
  }

  return {
    capturedPiniaSttId,
    capturedSttCandidates,
    capturedSttTokens
  };
}
