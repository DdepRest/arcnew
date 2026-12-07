import path from 'path';
import fs from 'fs';
import axios from 'axios';
import { pipeline } from 'stream/promises';
import { Transform } from 'stream';
import type { DownloadProgressCallback, DownloadState } from '../built-in-llm.types';
import {
  getBuiltinModelMinSizeBytes,
  getBuiltinModelUrls,
  getBuiltinModelsDir,
  resolveBuiltinDirectUrl,
  sanitizeBuiltinModelName,
  waitForBuiltinFileUnlock,
} from './builtin-llm-models.util';

export interface VoicePauseControls {
  isVoiceBusy: () => boolean;
  waitIfVoiceBusy: () => Promise<void>;
}

export class BuiltinLlmDownloader {
  private activeDownloadAbortController: AbortController | null = null;
  private currentDownloadState: DownloadState | null = null;
  private modelAvailabilityCache = new Map<string, { exists: boolean; lastChecked: number }>();

  public clearModelCache(modelName?: string): void {
    if (modelName) {
      this.modelAvailabilityCache.delete(sanitizeBuiltinModelName(modelName));
    } else {
      this.modelAvailabilityCache.clear();
    }
  }

  public getActiveDownloadState(): DownloadState | null {
    return this.currentDownloadState;
  }

  public async isModelDownloaded(modelName?: string): Promise<boolean> {
    const targetModel = sanitizeBuiltinModelName(modelName);
    const now = Date.now();
    const cached = this.modelAvailabilityCache.get(targetModel);
    if (cached && now - cached.lastChecked < 10000) {
      return cached.exists;
    }

    const modelPath = path.join(getBuiltinModelsDir(), targetModel);
    if (!fs.existsSync(modelPath)) {
      this.modelAvailabilityCache.set(targetModel, { exists: false, lastChecked: now });
      return false;
    }
    try {
      const stats = fs.statSync(modelPath);
      const minSize = getBuiltinModelMinSizeBytes(targetModel, 350 * 1024 * 1024);
      const isValid = stats.size >= minSize;
      if (!isValid) {
        if (!cached || cached.exists) {
          console.warn(`[BuiltIn-LLM] Model file exists at ${modelPath} but is incomplete: ${stats.size} bytes (minimum required: ${minSize} bytes).`);
        }
      } else if (!cached || !cached.exists) {
        console.log(`[BuiltIn-LLM] Model file verified at ${modelPath}: ${(stats.size / (1024 * 1024)).toFixed(1)} MB.`);
      }
      this.modelAvailabilityCache.set(targetModel, { exists: isValid, lastChecked: now });
      return isValid;
    } catch (e: any) {
      console.error(`[BuiltIn-LLM] Error checking model size at ${modelPath}: ${e.message}`);
      this.modelAvailabilityCache.set(targetModel, { exists: false, lastChecked: now });
      return false;
    }
  }

  public cancelDownload(): void {
    if (this.activeDownloadAbortController) {
      console.log('[BuiltIn-LLM] Explicitly canceling active download via user request.');
      try {
        this.activeDownloadAbortController.abort();
      } catch (e) {
        console.warn('Ignored abort error in cancelDownload:', e);
      }
      this.activeDownloadAbortController = null;
    }
  }

  public async downloadModel(
    modelName: string,
    onProgress: DownloadProgressCallback,
    force: boolean,
    voiceControls: VoicePauseControls,
    checkDownloaded: (target: string) => Promise<boolean>
  ): Promise<void> {
    const targetModel = sanitizeBuiltinModelName(modelName);
    this.clearModelCache(targetModel);
    const modelPath = path.join(getBuiltinModelsDir(), targetModel);
    const tempPath = `${modelPath}.tmp`;

    if (this.activeDownloadAbortController) {
      console.log(`[BuiltIn-LLM] Aborting ongoing download to start download for ${targetModel}...`);
      try {
        this.activeDownloadAbortController.abort();
      } catch (e) { console.warn('Ignored error in catch', e); }
      this.activeDownloadAbortController = null;
    }

    if (force) {
      console.log(`[BuiltIn-LLM] Force re-download requested for ${targetModel}. Unlinking existing files...`);
      try { if (fs.existsSync(modelPath)) fs.unlinkSync(modelPath); } catch (e: any) { console.warn(`[BuiltIn-LLM] Failed to delete existing model file: ${e.message}`); }
      try { if (fs.existsSync(tempPath)) fs.unlinkSync(tempPath); } catch (e: any) { console.warn(`[BuiltIn-LLM] Failed to delete existing temp file: ${e.message}`); }
    } else if (await checkDownloaded(targetModel)) {
      const stats = fs.statSync(modelPath);
      onProgress(stats.size, stats.size, targetModel);
      return;
    }

    const { primary, mirror } = getBuiltinModelUrls(targetModel);
    const sources = [primary, mirror];
    console.log(`[BuiltIn-LLM] Starting download process for ${targetModel}. Sources: primary=${primary}, mirror=${mirror}`);

    const MAX_ATTEMPTS = 5;
    let attempt = 0;
    let lastError: Error | null = null;
    this.currentDownloadState = { modelName: targetModel, bytesDone: 0, totalBytes: 0, isDownloading: true };

    while (attempt < MAX_ATTEMPTS) {
      attempt++;
      const currentUrl = sources[(attempt - 1) % sources.length];

      let existingBytes = 0;
      if (fs.existsSync(tempPath)) {
        try { existingBytes = fs.statSync(tempPath).size; } catch { existingBytes = 0; }
      }

      console.log(`[BuiltIn-LLM] Download attempt ${attempt}/${MAX_ATTEMPTS} from ${currentUrl} (Resume offset: ${existingBytes} bytes)...`);
      const abortController = new AbortController();
      this.activeDownloadAbortController = abortController;

      try {
        const directUrl = await resolveBuiltinDirectUrl(currentUrl);
        console.log(`[BuiltIn-LLM] Resolved direct CDN URL: ${directUrl}`);

        const reqHeaders: Record<string, string> = {
          'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36',
        };
        if (existingBytes > 0) reqHeaders['Range'] = `bytes=${existingBytes}-`;

        const response = await axios({
          method: 'get',
          url: directUrl,
          responseType: 'stream',
          maxRedirects: 5,
          decompress: false,
          signal: abortController.signal,
          headers: reqHeaders,
          timeout: 600000,
          validateStatus: (status) => status === 200 || status === 206,
        });

        let isPartial = response.status === 206;
        let totalBytes = 0;
        let startOffset = isPartial ? existingBytes : 0;

        if (isPartial && response.headers['content-range']) {
          const rangeMatch = String(response.headers['content-range']).match(/bytes (\d+)-/);
          if (rangeMatch && parseInt(rangeMatch[1], 10) !== existingBytes) {
            console.warn(`[BuiltIn-LLM] Server returned range starting at ${rangeMatch[1]} instead of ${existingBytes}. Resetting temp file.`);
            try { fs.unlinkSync(tempPath); } catch (e) { console.warn('Ignored error in catch', e); }
            startOffset = 0;
            isPartial = false;
          }
          const match = String(response.headers['content-range']).match(/\/(\d+)$/);
          if (match) totalBytes = parseInt(match[1], 10);
        }

        if (!totalBytes && response.headers['content-length']) {
          const cl = parseInt(String(response.headers['content-length']), 10);
          totalBytes = isPartial ? existingBytes + cl : cl;
        }

        if (!isPartial && existingBytes > 0 && startOffset > 0) {
          console.warn(`[BuiltIn-LLM] Server returned 200 OK instead of 206 Partial Content. Resetting temp file.`);
          try { fs.unlinkSync(tempPath); } catch (e) { console.warn('Ignored error in catch', e); }
          startOffset = 0;
        }

        let downloadedBytes = startOffset;
        let lastChunkTime = Date.now();
        let lastProgressEmitTime = 0;
        let lastLoggedPct = -1;
        let lastHeartbeatTime = Date.now();

        if (this.currentDownloadState) {
          this.currentDownloadState.bytesDone = downloadedBytes;
          this.currentDownloadState.totalBytes = totalBytes;
        }

        let stallCheckInterval: NodeJS.Timeout | null = setInterval(() => {
          if (Date.now() - lastChunkTime >= 30000) {
            console.warn(`[BuiltIn-LLM] Stall detected: No download progress for 30s on ${currentUrl}. Aborting attempt to retry...`);
            if (stallCheckInterval) {
              clearInterval(stallCheckInterval);
              stallCheckInterval = null;
            }
            try { abortController.abort(); } catch (e) { console.warn('Ignored abort error', e); }
          }
        }, 5000);

        const stateRef = this;
        const progressTransform = new Transform({
          async transform(chunk, _encoding, callback) {
            if (voiceControls.isVoiceBusy()) {
              await voiceControls.waitIfVoiceBusy();
            }
            downloadedBytes += chunk.length;
            const now = Date.now();
            lastChunkTime = now;

            if (stateRef.currentDownloadState) {
              stateRef.currentDownloadState.bytesDone = downloadedBytes;
              stateRef.currentDownloadState.totalBytes = totalBytes;
            }

            if (now - lastProgressEmitTime >= 1000 || (totalBytes > 0 && downloadedBytes >= totalBytes)) {
              lastProgressEmitTime = now;
              onProgress(downloadedBytes, totalBytes > 0 ? totalBytes : 0, targetModel);
            }

            const curPct = totalBytes > 0 ? Math.floor((downloadedBytes / totalBytes) * 100) : 0;
            const isHeartbeat = now - lastHeartbeatTime >= 10000;
            if (curPct !== lastLoggedPct || isHeartbeat) {
              lastLoggedPct = curPct;
              lastHeartbeatTime = now;
              const mbDone = (downloadedBytes / (1024 * 1024)).toFixed(1);
              const mbTotal = totalBytes > 0 ? (totalBytes / (1024 * 1024)).toFixed(1) : '?';
              console.log(`[BuiltIn-LLM Progress] ${targetModel}: ${curPct}% (${mbDone}/${mbTotal} MB)`);
            }

            callback(null, chunk);
          },
        });

        const writer = fs.createWriteStream(tempPath, { flags: isPartial ? 'a' : 'w' });

        try {
          await pipeline(response.data, progressTransform, writer);
        } catch (pipeErr) {
          try { abortController.abort(); } catch (e) { console.warn('Ignored error in catch', e); }
          if (response.data && typeof response.data.destroy === 'function') {
            try { response.data.destroy(); } catch (e) { console.warn('Ignored error in catch', e); }
          }
          if (writer && typeof writer.destroy === 'function') {
            try { writer.destroy(); } catch (e) { console.warn('Ignored error in catch', e); }
          }
          throw pipeErr;
        } finally {
          if (stallCheckInterval) {
            clearInterval(stallCheckInterval);
            stallCheckInterval = null;
          }
        }

        const minSize = getBuiltinModelMinSizeBytes(targetModel, 370 * 1024 * 1024);
        const finalTempSize = fs.existsSync(tempPath) ? fs.statSync(tempPath).size : 0;
        const isCompleteByTotal = totalBytes > 0 && finalTempSize >= totalBytes;
        const isCompleteByMin = finalTempSize >= minSize;

        if (isCompleteByTotal || (totalBytes === 0 && isCompleteByMin)) {
          if (fs.existsSync(modelPath)) {
            try { fs.unlinkSync(modelPath); } catch (e) { console.warn('Ignored error in catch', e); }
          }
          fs.renameSync(tempPath, modelPath);
          this.clearModelCache(targetModel);
          console.log(`[BuiltIn-LLM] Model download complete: ${modelPath} (${(finalTempSize / (1024 * 1024)).toFixed(1)} MB)`);
          onProgress(finalTempSize, finalTempSize, targetModel);

          await waitForBuiltinFileUnlock(modelPath, 30, false);
          this.activeDownloadAbortController = null;
          this.currentDownloadState = null;
          return;
        } else if (totalBytes > 0 && finalTempSize < totalBytes) {
          console.warn(`[BuiltIn-LLM] Download interrupted (${finalTempSize}/${totalBytes} bytes). Will resume on next attempt...`);
          throw new Error('Incomplete download');
        }
      } catch (err: any) {
        if (err.name === 'AbortError' || err.message?.includes('aborted') || axios.isCancel(err) || abortController.signal.aborted) {
          console.log(`[BuiltIn-LLM] Download process for ${targetModel} was explicitly aborted.`);
          this.activeDownloadAbortController = null;
          this.currentDownloadState = null;
          return;
        }
        console.warn(`[BuiltIn-LLM] Download attempt ${attempt}/${MAX_ATTEMPTS} failed for URL: ${currentUrl}`);
        console.warn(`[BuiltIn-LLM] Error details: ${err.message || err}`);
        if (err.response) console.warn(`[BuiltIn-LLM] Response status: ${err.response.status}`);
        else if (err.request) console.warn(`[BuiltIn-LLM] No response received. Request might have timed out or failed to connect.`);
        lastError = err;

        if (attempt < MAX_ATTEMPTS) {
          const backoffDelay = Math.min(2000 * Math.pow(2, attempt - 1), 32000);
          console.log(`[BuiltIn-LLM] Waiting ${backoffDelay}ms before retry attempt ${attempt + 1}...`);
          await new Promise((res) => setTimeout(res, backoffDelay));
        }
      }
    }

    this.activeDownloadAbortController = null;
    this.currentDownloadState = null;
    throw new Error(`Failed to download model ${targetModel} after ${MAX_ATTEMPTS} attempts: ${lastError?.message || 'Download failed'}`);
  }
}
