import * as fs from 'fs';
import * as path from 'path';
import {
  ARC_UPDATE_CHECK_INTERVAL_MS,
  ARC_UPDATE_STARTUP_DELAY_MS,
  buildNsisUpdateArgs,
  createInitialUpdateState,
  isAllowedGitHubUrl,
  isSafeAssetFilename,
  normalizeVersion,
  parseLatestYmlSha512,
  parseSha256SumsForAsset,
  sanitizeUpdateStateForRenderer,
  selectReleaseAssets,
  semverGt,
  type AutoUpdateState,
  type AutoUpdateVerificationMethod,
  type GitHubReleaseAsset,
  type UpdateActionResponse,
  type UpdateCheckResponse
} from '../../shared/config/updater';
import { sanitizeError } from '../../shared/utils/log-sanitizer';
import {
  computeFileDigest,
  createDefaultAutoUpdaterDeps,
  hasWindowsPeMzHeader,
  type AutoUpdaterDeps
} from './auto-updater-io.util';

export type { AutoUpdaterDeps };

interface VerifiedHashSpec {
  method: Exclude<AutoUpdateVerificationMethod, 'none'>;
  algorithm: 'sha256' | 'sha512';
  encoding: 'hex' | 'base64';
  expected: string;
}

export class AutoUpdaterService {
  private readonly deps: AutoUpdaterDeps;
  private state: AutoUpdateState;
  private startupTimer: ReturnType<typeof setTimeout> | null = null;
  private periodicTimer: ReturnType<typeof setInterval> | null = null;
  private abortController: AbortController | null = null;
  private activeInstallerAsset: GitHubReleaseAsset | null = null;
  private activeSha256Asset: GitHubReleaseAsset | null = null;
  private activeLatestYmlAsset: GitHubReleaseAsset | null = null;
  private verifiedHashSpec: VerifiedHashSpec | null = null;
  private cachedFilePath = '';
  private readyToastSentForVersion = '';
  private checkInFlight: Promise<UpdateCheckResponse> | null = null;

  constructor(deps?: Partial<AutoUpdaterDeps>) {
    this.deps = { ...createDefaultAutoUpdaterDeps(), ...(deps || {}) };
    this.state = createInitialUpdateState(this.deps.getVersion(), this.deps.isPackaged());
  }

  public getState(): AutoUpdateState {
    return sanitizeUpdateStateForRenderer(this.state);
  }

  private setState(patch: Partial<AutoUpdateState>): void {
    this.state = {
      ...this.state,
      ...patch,
      currentVersion: normalizeVersion(this.deps.getVersion()) || this.state.currentVersion,
      isPackaged: this.deps.isPackaged()
    };
    this.deps.broadcastState(this.state);
  }

  private getUpdatesDir(): string {
    return path.resolve(this.deps.getUserDataDir(), 'updates');
  }

  private resolveConfinedFile(filename: string): string {
    if (!isSafeAssetFilename(filename)) throw new Error(`Unsafe update filename: ${filename}`);
    const baseDir = this.getUpdatesDir();
    const resolved = path.resolve(baseDir, filename);
    if (!resolved.startsWith(baseDir + path.sep)) throw new Error('Resolved update file escaped updates directory');
    return resolved;
  }

  public startScheduler(): void {
    if (this.startupTimer || this.periodicTimer || !this.deps.isPackaged()) return;
    this.startupTimer = setTimeout(() => {
      this.startupTimer = null;
      void this.checkForUpdates({ autoDownload: true });
    }, ARC_UPDATE_STARTUP_DELAY_MS);
    this.startupTimer.unref?.();
    this.periodicTimer = setInterval(() => {
      void this.checkForUpdates({ autoDownload: true });
    }, ARC_UPDATE_CHECK_INTERVAL_MS);
    this.periodicTimer.unref?.();
  }

  public stopScheduler(): void {
    if (this.startupTimer) { clearTimeout(this.startupTimer); this.startupTimer = null; }
    if (this.periodicTimer) { clearInterval(this.periodicTimer); this.periodicTimer = null; }
  }

  public async checkForUpdates(options?: { autoDownload?: boolean }): Promise<UpdateCheckResponse> {
    if (this.state.phase === 'downloading' || this.state.phase === 'verifying' || this.state.phase === 'installing') {
      return {
        success: true,
        hasUpdate: true,
        currentVersion: this.state.currentVersion,
        latestVersion: this.state.latestVersion,
        changelog: this.state.changelog,
        downloadUrl: this.state.releaseUrl
      };
    }
    if (this.checkInFlight) return this.checkInFlight;

    const shouldAutoDownload = Boolean(options?.autoDownload) && this.deps.isPackaged();

    this.checkInFlight = (async (): Promise<UpdateCheckResponse> => {
      const currentVersion = normalizeVersion(this.deps.getVersion());
      this.setState({ phase: 'checking', error: '', bytesPerSecond: 0 });
      try {
        const release = await this.deps.fetchRelease();
        const latestVersion = normalizeVersion(release?.tag_name);
        const hasUpdate = latestVersion ? semverGt(latestVersion, currentVersion) : false;
        const changelog = typeof release?.body === 'string' ? release.body : '';
        const releaseUrl = isAllowedGitHubUrl(release?.html_url) ? String(release.html_url) : '';
        const lastCheckedAt = new Date().toISOString();

        if (!hasUpdate) {
          this.activeInstallerAsset = null;
          this.activeSha256Asset = null;
          this.activeLatestYmlAsset = null;
          this.setState({
            phase: 'up-to-date',
            latestVersion: latestVersion || currentVersion,
            changelog: '',
            releaseUrl,
            assetName: '',
            downloadedBytes: 0,
            totalBytes: 0,
            percent: 0,
            lastCheckedAt,
            canAutoInstall: false,
            verificationMethod: 'none',
            downloadedFilePath: ''
          });
          return { success: true, hasUpdate: false, currentVersion, latestVersion: latestVersion || currentVersion, changelog, downloadUrl: releaseUrl };
        }

        const { installer, sha256Sums, latestYml } = selectReleaseAssets(release);
        this.activeInstallerAsset = installer;
        this.activeSha256Asset = sha256Sums;
        this.activeLatestYmlAsset = latestYml;
        const canAutoDownload = Boolean(this.deps.isPackaged() && this.deps.platform === 'win32' && installer && (sha256Sums || latestYml));

        if (this.state.latestVersion === latestVersion && this.cachedFilePath && this.verifiedHashSpec && fs.existsSync(this.cachedFilePath)) {
          this.setState({ phase: 'ready', changelog, releaseUrl, lastCheckedAt, canAutoInstall: canAutoDownload });
        } else {
          this.setState({
            phase: 'available',
            latestVersion,
            changelog,
            releaseUrl,
            assetName: installer?.name || '',
            totalBytes: installer?.size || 0,
            downloadedBytes: 0,
            percent: 0,
            lastCheckedAt,
            canAutoInstall: false,
            verificationMethod: sha256Sums ? 'sha256' : latestYml ? 'sha512' : 'none',
            downloadedFilePath: ''
          });
          if (shouldAutoDownload && canAutoDownload) void this.downloadUpdate();
        }
        return { success: true, hasUpdate: true, currentVersion, latestVersion, changelog, downloadUrl: releaseUrl };
      } catch (err) {
        const message = sanitizeError(err) || 'Network error or rate limit exceeded';
        this.setState({ phase: 'error', lastCheckedAt: new Date().toISOString(), error: 'Network error or rate limit exceeded' });
        console.warn(`[AutoUpdater] Check failed: ${message}`);
        return { success: false, error: 'Network error or rate limit exceeded' };
      } finally {
        this.checkInFlight = null;
      }
    })();

    return this.checkInFlight;
  }

  private async resolveHashSpec(assetName: string): Promise<VerifiedHashSpec | null> {
    if (this.activeSha256Asset) {
      const text = await this.deps.fetchManifest(this.activeSha256Asset.browser_download_url);
      const expected = parseSha256SumsForAsset(text, assetName);
      if (expected) return { method: 'sha256', algorithm: 'sha256', encoding: 'hex', expected };
    }
    if (this.activeLatestYmlAsset) {
      const text = await this.deps.fetchManifest(this.activeLatestYmlAsset.browser_download_url);
      const expected = parseLatestYmlSha512(text, assetName);
      if (expected) return { method: 'sha512', algorithm: 'sha512', encoding: 'base64', expected };
    }
    return null;
  }

  private async verifyDigest(filePath: string, spec: VerifiedHashSpec): Promise<boolean> {
    const actual = await computeFileDigest(filePath, spec.algorithm, spec.encoding);
    return spec.encoding === 'hex' ? actual.toLowerCase() === spec.expected.toLowerCase() : actual === spec.expected;
  }

  public async downloadUpdate(): Promise<UpdateActionResponse> {
    if (!this.deps.isPackaged()) {
      return { success: false, state: this.getState(), error: 'Автоматическая установка доступна только в установленной версии A.R.C.' };
    }
    if (this.state.phase === 'downloading' || this.state.phase === 'verifying') return { success: true, state: this.getState() };
    if (!this.activeInstallerAsset) {
      return { success: false, state: this.getState(), error: 'Установщик ARC-Setup-*-x64.exe не найден в последнем релизе GitHub.' };
    }

    const asset = this.activeInstallerAsset;
    let partPath = '';
    let finalPath = '';
    try {
      finalPath = this.resolveConfinedFile(asset.name);
      partPath = this.resolveConfinedFile(`${asset.name}.part`);
      fs.mkdirSync(this.getUpdatesDir(), { recursive: true });
    } catch (err) {
      this.setState({ phase: 'error', error: sanitizeError(err) || 'Не удалось создать каталог обновлений.' });
      return { success: false, state: this.getState(), error: this.state.error };
    }

    const controller = new AbortController();
    this.abortController = controller;
    this.setState({ phase: 'downloading', error: '', downloadedBytes: 0, totalBytes: asset.size || 0, percent: 0, bytesPerSecond: 0 });

    try {
      const hashSpec = await this.resolveHashSpec(asset.name);
      if (!hashSpec) throw new Error('В релизе отсутствует контрольная сумма SHA-256/SHA-512 для безопасной автоустановки.');
      const downloadedBytes = await this.deps.downloadToFile(asset.browser_download_url, partPath, controller.signal, (done, total, speed) => {
        const percent = total > 0 ? Math.min(100, Math.round((done / total) * 100)) : 0;
        this.setState({ phase: 'downloading', downloadedBytes: done, totalBytes: total, percent, bytesPerSecond: speed });
      });
      if (downloadedBytes < this.deps.minInstallerBytes) throw new Error('Загруженный файл установщика повреждён или слишком мал.');
      this.setState({ phase: 'verifying', percent: 100, bytesPerSecond: 0 });
      if (!hasWindowsPeMzHeader(partPath)) throw new Error('Загруженный файл не является корректным Windows PE установщиком.');
      if (!(await this.verifyDigest(partPath, hashSpec))) {
        throw new Error(`Контрольная сумма ${hashSpec.method.toUpperCase()} не совпала. Установка заблокирована.`);
      }
      if (fs.existsSync(finalPath)) fs.unlinkSync(finalPath);
      fs.renameSync(partPath, finalPath);
      this.cachedFilePath = finalPath;
      this.verifiedHashSpec = hashSpec;
      this.setState({
        phase: 'ready', downloadedBytes, totalBytes: downloadedBytes, percent: 100, bytesPerSecond: 0,
        canAutoInstall: true, verificationMethod: hashSpec.method, downloadedFilePath: asset.name, error: ''
      });
      if (this.readyToastSentForVersion !== this.state.latestVersion) {
        this.readyToastSentForVersion = this.state.latestVersion;
        this.deps.notifyReadyToast(this.state.latestVersion);
      }
      return { success: true, state: this.getState() };
    } catch (err) {
      try { if (partPath && fs.existsSync(partPath)) fs.unlinkSync(partPath); } catch {}
      if (controller.signal.aborted) {
        this.setState({ phase: 'available', downloadedBytes: 0, percent: 0, bytesPerSecond: 0, error: '' });
        return { success: false, state: this.getState(), error: 'canceled' };
      }
      const message = err instanceof Error ? err.message : sanitizeError(err) || 'Не удалось загрузить обновление.';
      this.setState({ phase: 'error', bytesPerSecond: 0, canAutoInstall: false, error: message });
      console.warn(`[AutoUpdater] Download failed: ${message}`);
      return { success: false, state: this.getState(), error: message };
    } finally {
      if (this.abortController === controller) this.abortController = null;
    }
  }

  public cancelDownload(): UpdateActionResponse {
    if (this.abortController) { this.abortController.abort(); this.abortController = null; }
    return { success: true, state: this.getState() };
  }

  public async installUpdateNow(): Promise<UpdateActionResponse> {
    if (!this.deps.isPackaged()) {
      return { success: false, state: this.getState(), error: 'Автоустановка доступна только в установленной версии A.R.C.' };
    }
    if (this.state.phase === 'installing') {
      return { success: false, state: this.getState(), error: 'Запуск установщика уже выполняется.' };
    }
    if (this.state.phase !== 'ready' || !this.cachedFilePath || !this.verifiedHashSpec) {
      return { success: false, state: this.getState(), error: 'Проверенный установщик ещё не готов к запуску.' };
    }
    let resolved = '';
    try {
      const updatesDir = this.getUpdatesDir();
      resolved = path.resolve(this.cachedFilePath);
      if (!resolved.startsWith(updatesDir + path.sep) || !fs.existsSync(resolved)) {
        throw new Error('Файл обновления не найден в защищённом каталоге.');
      }
      if (!hasWindowsPeMzHeader(resolved)) throw new Error('Проверка заголовка Windows PE не пройдена.');
      if (!(await this.verifyDigest(resolved, this.verifiedHashSpec))) {
        throw new Error('Файл обновления был изменён. Повторите загрузку.');
      }
    } catch (err) {
      const message = err instanceof Error ? err.message : sanitizeError(err) || 'Не удалось проверить установщик.';
      this.setState({ phase: 'error', canAutoInstall: false, error: message });
      return { success: false, state: this.getState(), error: message };
    }

    this.setState({ phase: 'installing', error: '' });
    try {
      // Only quit A.R.C. after the OS confirms installer process creation with a valid PID.
      await this.deps.spawnInstaller(resolved, buildNsisUpdateArgs(this.deps.getInstallDir(), true));
      this.deps.quitApp();
      return { success: true, state: this.getState() };
    } catch (err) {
      const rawMsg = err instanceof Error ? err.message : sanitizeError(err) || 'Не удалось запустить установщик.';
      const message = `Не удалось запустить установщик: ${rawMsg}`;
      this.setState({ phase: 'error', canAutoInstall: true, error: message });
      console.warn(`[AutoUpdater] Installer spawn failed: ${sanitizeError(err)}`);
      return { success: false, state: this.getState(), error: message };
    }
  }
}

export const autoUpdaterService = new AutoUpdaterService();
