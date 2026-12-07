import { app } from 'electron';
import path from 'path';
import fs from 'fs';
import axios from 'axios';

export const DEFAULT_BUILTIN_MODEL = 'qwen2.5-1.5b-instruct-q4_k_m.gguf';

export function getBuiltinModelsDir(): string {
  const safeModelsDir = path.join(app.getPath('userData'), 'models');
  if (!fs.existsSync(safeModelsDir)) {
    fs.mkdirSync(safeModelsDir, { recursive: true });
  }

  try {
    const appData = app.getPath('appData');
    const oldAppDataModelsDir = path.join(appData, 'A.R.C', 'models');
    if (fs.existsSync(oldAppDataModelsDir) && fs.lstatSync(oldAppDataModelsDir).isDirectory() && oldAppDataModelsDir !== safeModelsDir) {
      const files = fs.readdirSync(oldAppDataModelsDir).filter((f) => f.endsWith('.gguf'));
      for (const file of files) {
        const oldFile = path.join(oldAppDataModelsDir, file);
        const newFile = path.join(safeModelsDir, file);
        if (!fs.existsSync(newFile) && fs.existsSync(oldFile)) {
          console.log(`[BuiltIn-LLM] Migrating GGUF model file into portable directory: from ${oldFile} to ${newFile}...`);
          fs.renameSync(oldFile, newFile);
        }
      }
    }
  } catch (migErr) {
    console.warn(`[BuiltIn-LLM] Auto-migration of old model files warning:`, migErr);
  }

  return safeModelsDir;
}

export function sanitizeBuiltinModelName(modelName?: string): string {
  const raw = (modelName || DEFAULT_BUILTIN_MODEL).trim();
  const baseName = path.basename(raw);
  if (!baseName.endsWith('.gguf')) {
    return DEFAULT_BUILTIN_MODEL;
  }
  return baseName.replace(/[^a-zA-Z0-9_\-\.]/g, '');
}

export function getBuiltinModelMinSizeBytes(targetModel: string, defaultSmallBytes = 350 * 1024 * 1024): number {
  if (targetModel.includes('1.5b') || targetModel.includes('1.7b') || targetModel.includes('1.8b') || targetModel.includes('1_5b') || targetModel.includes('1_8b')) {
    return 900 * 1024 * 1024;
  }
  if (targetModel.includes('2.6b') || targetModel.includes('2_6b') || targetModel.includes('lfm')) {
    return 1400 * 1024 * 1024;
  }
  if (targetModel.includes('3b') || targetModel.includes('2.5-3b')) {
    return 1900 * 1024 * 1024;
  }
  return defaultSmallBytes;
}

export function getBuiltinModelEstimatedSizeBytes(modelName?: string): number {
  const targetModel = sanitizeBuiltinModelName(modelName);
  if (targetModel.includes('0.5b') || targetModel.includes('0_5b')) return 390 * 1024 * 1024;
  if (targetModel.includes('1.7b') || targetModel.includes('lfm3')) return 1100 * 1024 * 1024;
  if (targetModel.includes('1.5b') || targetModel.includes('1_5b')) return 980 * 1024 * 1024;
  if (targetModel.includes('1.8b') || targetModel.includes('1_8b')) return 1150 * 1024 * 1024;
  if (targetModel.includes('2.6b') || targetModel.includes('2_6b') || targetModel.includes('lfm')) return 1450 * 1024 * 1024;
  if (targetModel.includes('3b') || targetModel.includes('2.5-3b')) return 2100 * 1024 * 1024;
  if (targetModel.includes('7b')) return 4500 * 1024 * 1024;
  return 1400 * 1024 * 1024;
}

export function getBuiltinModelUrls(targetModel: string): { primary: string; mirror: string } {
  let repoPath = '';
  if (targetModel === 'LFM3-1.7B-Q4_K_M.gguf' || targetModel === 'LFM3-1.7B.gguf' || targetModel.includes('LFM3-1.7B')) {
    repoPath = 'LiquidAI/LFM3-1.7B-GGUF/resolve/main/LFM3-1.7B-Q4_K_M.gguf';
  } else if (targetModel === 'qwen2.5-1.5b-instruct-q4_k_m.gguf' || targetModel === 'qwen2.5-1.5b-instruct.gguf') {
    repoPath = 'Qwen/Qwen2.5-1.5B-Instruct-GGUF/resolve/main/qwen2.5-1.5b-instruct-q4_k_m.gguf';
  } else if (targetModel === 'LFM2.5-2.6B-Q4_K_M.gguf') {
    repoPath = 'LiquidAI/LFM2.5-2.6B-GGUF/resolve/main/LFM2.5-2.6B-Q4_K_M.gguf';
  } else if (targetModel === 'qwen2.5-3b-instruct-q4_k_m.gguf') {
    repoPath = 'Qwen/Qwen2.5-3B-Instruct-GGUF/resolve/main/qwen2.5-3b-instruct-q4_k_m.gguf';
  } else if (targetModel === 'qwen2.5-7b-instruct-q4_k_m.gguf') {
    repoPath = 'Qwen/Qwen2.5-7B-Instruct-GGUF/resolve/main/qwen2.5-7b-instruct-q4_k_m.gguf';
  } else if (targetModel === 'qwen2.5-0.5b-instruct-q4_k_m.gguf') {
    repoPath = 'Qwen/Qwen2.5-0.5B-Instruct-GGUF/resolve/main/qwen2.5-0.5b-instruct-q4_k_m.gguf';
  } else if (targetModel === 'qwen1.5-1.8b-chat-q4_k_m.gguf' || targetModel === 'qwen1_5-1_8b-chat-q4_k_m.gguf') {
    repoPath = 'Qwen/Qwen1.5-1.8B-Chat-GGUF/resolve/main/qwen1_5-1_8b-chat-q4_k_m.gguf';
  } else {
    repoPath = `Qwen/${targetModel.replace('.gguf', '').toUpperCase()}-GGUF/resolve/main/${targetModel}`;
  }

  return {
    primary: `https://huggingface.co/${repoPath}`,
    mirror: `https://hf-mirror.com/${repoPath}`,
  };
}

export async function waitForBuiltinFileUnlock(modelPath: string, maxSeconds: number, logLock = false): Promise<void> {
  let unlockAttempts = 0;
  while (unlockAttempts < maxSeconds) {
    try {
      const fd = fs.openSync(modelPath, 'r');
      fs.closeSync(fd);
      break;
    } catch {
      if (logLock) console.log(`[BuiltIn-LLM] Model file locked by OS, waiting...`);
      await new Promise((r) => setTimeout(r, 1000));
      unlockAttempts++;
    }
  }
}

export async function resolveBuiltinDirectUrl(initialUrl: string): Promise<string> {
  const userAgent = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36';
  let currentUrl = initialUrl;

  for (let redirectDepth = 0; redirectDepth < 5; redirectDepth++) {
    try {
      const response = await axios({
        method: 'head',
        url: currentUrl,
        maxRedirects: 0,
        timeout: 8000,
        validateStatus: (status) => status >= 200 && status < 400,
        headers: { 'User-Agent': userAgent },
      });

      if (response.status >= 300 && response.status < 400 && response.headers.location) {
        currentUrl = new URL(response.headers.location, currentUrl).toString();
      } else {
        break;
      }
    } catch (err: any) {
      if (err.response && err.response.status >= 300 && err.response.status < 400 && err.response.headers.location) {
        currentUrl = new URL(err.response.headers.location, currentUrl).toString();
      } else {
        try {
          const streamRes = await axios({
            method: 'get',
            url: currentUrl,
            responseType: 'stream',
            maxRedirects: 0,
            timeout: 8000,
            validateStatus: (status) => status >= 200 && status < 400,
            headers: { 'User-Agent': userAgent },
          });
          if (streamRes.status >= 300 && streamRes.status < 400 && streamRes.headers.location) {
            currentUrl = new URL(streamRes.headers.location, currentUrl).toString();
          }
          if (streamRes.data && typeof streamRes.data.destroy === 'function') {
            streamRes.data.destroy();
          }
        } catch (streamErr: any) {
          if (streamErr.response && streamErr.response.status >= 300 && streamErr.response.status < 400 && streamErr.response.headers.location) {
            currentUrl = new URL(streamErr.response.headers.location, currentUrl).toString();
          } else {
            console.warn(`[BuiltIn-LLM] Direct URL resolution ended at ${currentUrl}`);
          }
        }
        break;
      }
    }
  }
  return currentUrl;
}
