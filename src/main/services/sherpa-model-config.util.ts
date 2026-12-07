import * as fs from 'fs';
import * as path from 'path';
import { MODEL_SUPPLY_CHAIN_MANIFESTS } from './model-supply-chain.manifest';
import { computeFileSha256Sync } from './model-integrity.util';
import {
  DownloadCancelledError,
  type ActiveDownloadTask,
  type SherpaProgressEvent
} from './sherpa-download-task.helper';

export interface SherpaFileSpec {
  name: string;
  url: string;
  size: number;
  sha256: string;
}

export interface SherpaModelConfigEntry {
  manifestId: string;
  repo: string;
  sourceUrl: string;
  revision: string;
  licenseUrl: string;
  locale: string;
  engineCompatibility: string[];
  files: SherpaFileSpec[];
}

function toConfigEntry(manifestIdKey: string): SherpaModelConfigEntry {
  const m = MODEL_SUPPLY_CHAIN_MANIFESTS[manifestIdKey];
  return {
    manifestId: m.manifestId,
    repo: m.source,
    sourceUrl: m.sourceUrl,
    revision: m.revision,
    licenseUrl: m.licenseUrl,
    locale: m.locale,
    engineCompatibility: [...m.engineCompatibility],
    files: m.files.map((f) => ({ name: f.name, url: f.url, size: f.size, sha256: f.sha256 }))
  };
}

export const SHERPA_MODELS_CONFIG: Record<string, SherpaModelConfigEntry> = {
  'silero-vad': toConfigEntry('silero-vad'),
  'gigaam-ctc': toConfigEntry('gigaam-ctc'),
  'zipformer-ru': toConfigEntry('zipformer-ru'),
  'whisper-small': toConfigEntry('whisper-small')
};

export function normalizeSherpaModelId(modelId: string): string {
  if (modelId === 'gigaam') return 'gigaam-ctc';
  if (modelId === 'sherpa-zipformer-ru' || modelId === 'sherpa-ru-archive.tar.bz2') return 'zipformer-ru';
  if (modelId === 'sherpa-whisper-turbo') return 'whisper-base';
  return modelId;
}

export function createSafeSherpaEmitter(
  task: ActiveDownloadTask,
  onProgress: (data: SherpaProgressEvent) => void
): (ev: SherpaProgressEvent) => void {
  let terminalSent = false;
  return (ev: SherpaProgressEvent) => {
    if (terminalSent) return;
    if (task.controller.signal.aborted && ev.status !== 'cancelled') return;
    if (ev.status === 'cancelled' || ev.status === 'completed' || ev.status === 'error') {
      terminalSent = true;
    }
    onProgress(ev);
  };
}

export function partitionExistingVerifiedFiles(params: {
  modelId: string;
  modelDir: string;
  resolvedSpecs: SherpaFileSpec[];
  totalSize: number;
  signal: AbortSignal;
  emit: (ev: SherpaProgressEvent) => void;
}): {
  overallLoaded: number;
  filesToDownload: SherpaFileSpec[];
  verifiedFileDigests: Record<string, { size: number; sha256: string }>;
} {
  const { modelId, modelDir, resolvedSpecs, totalSize, signal, emit } = params;
  let overallLoaded = 0;
  const filesToDownload: SherpaFileSpec[] = [];
  const verifiedFileDigests: Record<string, { size: number; sha256: string }> = {};

  for (const fileSpec of resolvedSpecs) {
    if (signal.aborted) throw new DownloadCancelledError();
    const filePath = path.join(modelDir, fileSpec.name);
    let upToDate = false;
    if (fs.existsSync(filePath)) {
      try {
        const stats = fs.statSync(filePath);
        if (stats && stats.size > 0 && (fileSpec.size <= 0 || stats.size === fileSpec.size)) {
          const diskSha = computeFileSha256Sync(filePath, true);
          if (diskSha && diskSha.toLowerCase() === fileSpec.sha256.toLowerCase()) {
            overallLoaded += stats.size;
            upToDate = true;
            verifiedFileDigests[fileSpec.name] = { size: stats.size, sha256: diskSha };
            const pct = Math.min(99, Math.round((overallLoaded / totalSize) * 100));
            emit({ modelId, percent: pct, status: 'downloading', bytes_done: overallLoaded, total_bytes: totalSize });
          }
        }
      } catch {}
    }
    if (!upToDate) filesToDownload.push(fileSpec);
  }

  return { overallLoaded, filesToDownload, verifiedFileDigests };
}
