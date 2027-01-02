import { app, BrowserWindow } from 'electron';
import axios, { type AxiosResponse } from 'axios';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawn } from 'child_process';
import type { Readable } from 'stream';
import {
  ARC_GITHUB_RELEASES_API_URL,
  ARC_MAX_INSTALLER_BYTES,
  ARC_MAX_MANIFEST_BYTES,
  ARC_MIN_INSTALLER_BYTES,
  isAllowedGitHubUrl,
  sanitizeUpdateStateForRenderer,
  type AutoUpdateState,
  type GitHubReleasePayload
} from '../../shared/config/updater';

export interface AutoUpdaterDeps {
  getVersion: () => string;
  isPackaged: () => boolean;
  getUserDataDir: () => string;
  getInstallDir: () => string;
  fetchRelease: () => Promise<GitHubReleasePayload>;
  fetchManifest: (url: string) => Promise<string>;
  downloadToFile: (
    url: string,
    destPath: string,
    signal: AbortSignal,
    onProgress: (downloadedBytes: number, totalBytes: number, bytesPerSecond: number) => void
  ) => Promise<number>;
  spawnInstaller: (exePath: string, args: string[]) => Promise<void>;
  quitApp: () => void;
  broadcastState: (state: AutoUpdateState) => void;
  notifyReadyToast: (version: string) => void;
  minInstallerBytes: number;
  platform: NodeJS.Platform;
}

export const ARC_INSTALLER_SPAWN_TIMEOUT_MS = 10000;

/**
 * Spawns the installer detached without a shell and resolves ONLY after Node emits
 * `spawn` with a valid PID. Synchronous throws, `error` events (ENOENT/EACCES/EPERM),
 * and spawn confirmation timeouts reject cleanly without throwing uncaught exceptions.
 */
export function spawnInstallerDetached(
  exePath: string,
  args: string[],
  timeoutMs = ARC_INSTALLER_SPAWN_TIMEOUT_MS
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let child: ReturnType<typeof spawn> | null = null;

    const finish = (err?: Error) => {
      if (settled) return;
      settled = true;
      if (timer) {
        clearTimeout(timer);
        timer = null;
      }
      if (err) {
        reject(err);
      } else {
        child?.unref();
        resolve();
      }
    };

    try {
      child = spawn(exePath, args, {
        detached: true,
        stdio: 'ignore',
        shell: false,
        windowsHide: false
      });
    } catch (err) {
      finish(err instanceof Error ? err : new Error(String(err)));
      return;
    }

    // Keep an error listener attached permanently so late async errors never crash the app.
    child.on('error', (err) => {
      if (!settled) {
        finish(err instanceof Error ? err : new Error(String(err)));
      } else {
        console.warn(`[AutoUpdater] Installer child error after spawn: ${err instanceof Error ? err.message : String(err)}`);
      }
    });

    child.once('spawn', () => {
      if (typeof child?.pid !== 'number' || child.pid <= 0) {
        finish(new Error('Установщик не получил идентификатор процесса (PID).'));
        return;
      }
      finish();
    });

    timer = setTimeout(() => {
      finish(new Error('Истекло время ожидания подтверждения запуска установщика.'));
    }, timeoutMs);
    timer.unref?.();
  });
}

export function validateRedirectUrl(options: { href?: string; protocol?: string; hostname?: string }): void {
  const candidate =
    typeof options.href === 'string' && options.href
      ? options.href
      : `${options.protocol || ''}//${options.hostname || ''}/`;
  if (!isAllowedGitHubUrl(candidate)) {
    throw new Error(`Blocked redirect to untrusted host: ${candidate}`);
  }
}

export async function computeFileDigest(
  filePath: string,
  algorithm: 'sha256' | 'sha512',
  encoding: 'hex' | 'base64'
): Promise<string> {
  return await new Promise<string>((resolve, reject) => {
    const hash = crypto.createHash(algorithm);
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest(encoding)));
    stream.on('error', reject);
  });
}

export function hasWindowsPeMzHeader(filePath: string): boolean {
  let fd: number | null = null;
  try {
    fd = fs.openSync(filePath, 'r');
    const buf = Buffer.alloc(2);
    const bytesRead = fs.readSync(fd, buf, 0, 2, 0);
    return bytesRead === 2 && buf[0] === 0x4d && buf[1] === 0x5a;
  } catch {
    return false;
  } finally {
    if (fd !== null) {
      try { fs.closeSync(fd); } catch {}
    }
  }
}

function defaultBroadcastState(state: AutoUpdateState): void {
  const safePayload = sanitizeUpdateStateForRenderer(state);
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) win.webContents.send('app:update-status', safePayload);
    }
  } catch {}
}

function defaultNotifyReadyToast(version: string): void {
  try {
    for (const win of BrowserWindow.getAllWindows()) {
      if (!win.isDestroyed()) {
        win.webContents.send('ui:show-toast', {
          message: `Обновление A.R.C. v${version} загружено и проверено. Нажмите «Перезапустить» в Настройки → Обновления.`,
          type: 'info',
          duration: 10000
        });
      }
    }
  } catch {}
}

export function createDefaultAutoUpdaterDeps(): AutoUpdaterDeps {
  return {
    getVersion: () => (app && typeof app.getVersion === 'function' ? app.getVersion() : '0.0.0'),
    isPackaged: () => Boolean(app && app.isPackaged),
    getUserDataDir: () => (app && typeof app.getPath === 'function' ? app.getPath('userData') : os.tmpdir()),
    getInstallDir: () => path.dirname(process.execPath),
    fetchRelease: async () => {
      const response = await axios.get<GitHubReleasePayload>(ARC_GITHUB_RELEASES_API_URL, {
        headers: { 'User-Agent': 'ARC-Desktop-App', Accept: 'application/vnd.github+json' },
        timeout: 8000,
        maxRedirects: 3,
        beforeRedirect: validateRedirectUrl
      });
      return response.data;
    },
    fetchManifest: async (url: string) => {
      if (!isAllowedGitHubUrl(url)) throw new Error('Blocked untrusted manifest URL');
      const response = await axios.get<string>(url, {
        headers: { 'User-Agent': 'ARC-Desktop-App' },
        responseType: 'text',
        transformResponse: [(data) => data],
        timeout: 10000,
        maxContentLength: ARC_MAX_MANIFEST_BYTES,
        maxRedirects: 5,
        beforeRedirect: validateRedirectUrl
      });
      return typeof response.data === 'string' ? response.data : String(response.data ?? '');
    },
    downloadToFile: async (url, destPath, signal, onProgress) => {
      if (!isAllowedGitHubUrl(url)) throw new Error('Blocked untrusted installer download URL');
      const response: AxiosResponse<Readable> = await axios.get(url, {
        headers: { 'User-Agent': 'ARC-Desktop-App' },
        responseType: 'stream',
        timeout: 30000,
        maxContentLength: ARC_MAX_INSTALLER_BYTES,
        maxRedirects: 5,
        signal,
        beforeRedirect: validateRedirectUrl
      });

      const totalHeader = Number(response.headers['content-length'] ?? 0);
      const totalBytes = Number.isFinite(totalHeader) && totalHeader > 0 ? totalHeader : 0;
      const startedAt = Date.now();
      let downloadedBytes = 0;
      let lastEmitAt = 0;

      await new Promise<void>((resolve, reject) => {
        const writer = fs.createWriteStream(destPath);
        const cleanupStream = (err?: Error) => {
          writer.destroy();
          if (err) reject(err);
        };
        signal.addEventListener('abort', () => cleanupStream(new Error('Update download canceled')), { once: true });
        response.data.on('data', (chunk: Buffer) => {
          downloadedBytes += chunk.length;
          if (downloadedBytes > ARC_MAX_INSTALLER_BYTES) {
            response.data.destroy();
            cleanupStream(new Error('Installer exceeded maximum allowed size'));
            return;
          }
          const now = Date.now();
          if (now - lastEmitAt >= 200) {
            lastEmitAt = now;
            const elapsedSec = Math.max((now - startedAt) / 1000, 0.1);
            onProgress(downloadedBytes, totalBytes, Math.round(downloadedBytes / elapsedSec));
          }
        });
        response.data.on('error', (err: Error) => cleanupStream(err));
        writer.on('error', (err: Error) => cleanupStream(err));
        writer.on('finish', () => {
          const elapsedSec = Math.max((Date.now() - startedAt) / 1000, 0.1);
          onProgress(downloadedBytes, totalBytes || downloadedBytes, Math.round(downloadedBytes / elapsedSec));
          resolve();
        });
        response.data.pipe(writer);
      });

      return downloadedBytes;
    },
    spawnInstaller: (exePath: string, args: string[]) => spawnInstallerDetached(exePath, args),
    quitApp: () => { if (app && typeof app.quit === 'function') app.quit(); },
    broadcastState: defaultBroadcastState,
    notifyReadyToast: defaultNotifyReadyToast,
    minInstallerBytes: ARC_MIN_INSTALLER_BYTES,
    platform: process.platform
  };
}
