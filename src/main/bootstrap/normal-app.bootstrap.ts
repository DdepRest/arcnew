import { app, BrowserWindow, shell, protocol, session, powerMonitor, screen } from 'electron';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { normalizePerfConfig } from '../../shared/config/perf-config';
import { attachDisplayFrequencyTracker, setAppliedDisableVsyncAtStartup } from '../services/display-frequency.service';
import { registerIpcHandlers } from '../ipc';
import { macroScheduler } from '../services/macro-scheduler.service';
import { dialogTrashScheduler } from '../services/dialog-trash.service';
import { DatabaseService } from '../services/database';
import { initMemory } from '../services/memory/memory-manager';
import { objectiveEngine } from '../services/objective/ObjectiveEngine';
import { PythonServerService } from '../services/python_server.service';
import { BuiltInLlmService } from '../services/built-in-llm.service';
import { vkWebSocketServer } from '../services/media/vk-websocket-server';
import { sttService } from '../services/stt.service';
import { sherpaDownloaderService } from '../services/sherpa-downloader.service';
import { resolveSherpaModelDir } from '../services/sherpa-paths.util';
import { aiCache } from '../services/ai-cache';
import { cacheService } from '../services/cache.service';
import { StorageManagerService } from '../services/storage-manager.service';
import {
  attachWindowSecurityGuards,
  configureSessionSecurity,
  isDevToolsAllowed,
  resolveTrustedRendererRoot
} from '../services/security/electron-security.util';
import { sanitizeError } from '../../shared/utils/log-sanitizer';
import { ipcLifecycle } from '../../shared/utils/ipc-resilience';
import { logger } from '../utils/logger';
import { resolveAppWindowIconPath } from '../utils/app-icon.util';
import { approvalService } from '../services/approval.service';
import { qaCoordinator } from '../services/qa/qa-coordinator';
import { autoUpdaterService } from '../services/auto-updater.service';

export interface NormalAppBootstrapOptions {
  isQaTarget?: boolean;
  qaTargetRunId?: string;
  strictIsolatedProfileDir?: string;
  mainEntryDir?: string;
}

export function bootstrapNormalApp(options?: NormalAppBootstrapOptions): void {
  const isQaTarget = Boolean(options?.isQaTarget);
  if (!isQaTarget && options?.mainEntryDir) {
    qaCoordinator.setMainEntryPath(path.join(options.mainEntryDir, 'index.js'));
  }
  const strictProfileDir = options?.strictIsolatedProfileDir;
  let mainWindow: BrowserWindow | null = null;

  if (!isQaTarget) {
    const gotTheLock = app.requestSingleInstanceLock();
    if (!gotTheLock) {
      console.log('[SingleInstance] Another instance of A.R.C. is already running. Quitting duplicate...');
      app.quit();
      return;
    }
    app.on('second-instance', () => {
      if (mainWindow) {
        if (mainWindow.isMinimized()) mainWindow.restore();
        mainWindow.focus();
      }
    });
    StorageManagerService.initPortablePaths();
  }

  let appliedDisableVsyncSetting = false;
  if (!isQaTarget) {
    const getPerfConfigPath = () => {
      try {
        return path.join(app.getPath('userData'), 'arc-performance-settings.json');
      } catch {
        return path.join(os.homedir(), '.arc-performance-settings.json');
      }
    };
    try {
      const configPath = getPerfConfigPath();
      if (fs.existsSync(configPath)) {
        const raw = JSON.parse(fs.readFileSync(configPath, 'utf-8'));
        const normalized = normalizePerfConfig(raw);
        appliedDisableVsyncSetting = normalized.config.disableVsync;
        if (normalized.migratedFromLegacy) {
          try {
            fs.writeFileSync(configPath, JSON.stringify(normalized.config, null, 2), 'utf-8');
          } catch (writeErr) {
            console.warn('[FPS Config] Best-effort legacy v2 write-back failed:', writeErr);
          }
        }
      }
    } catch (e) {
      console.warn('[FPS Config] Pre-ready config load failed:', e);
    }
  }
  setAppliedDisableVsyncAtStartup(appliedDisableVsyncSetting);

  app.commandLine.appendSwitch('disable-background-timer-throttling');
  app.commandLine.appendSwitch('disable-renderer-backgrounding');
  app.commandLine.appendSwitch('disable-backgrounding-occluded-windows');
  app.commandLine.appendSwitch('disable-features', 'CalculateNativeWinOcclusion');
  app.commandLine.appendSwitch('force_high_performance_gpu');

  if (process.platform === 'win32' && !isQaTarget) {
    app.setAppUserModelId('com.arc.cognitive');
  }
  if (appliedDisableVsyncSetting) {
    app.commandLine.appendSwitch('disable-frame-rate-limit');
    app.commandLine.appendSwitch('disable-gpu-vsync');
  }

  const createWindow = () => {
    const isDev = Boolean(process.env.ELECTRON_RENDERER_URL);
    const mainDir = options?.mainEntryDir
      ? path.resolve(options.mainEntryDir)
      : path.resolve(__dirname);
    const trustedFileRoot = resolveTrustedRendererRoot(mainDir);
    const allowDevTools = isDevToolsAllowed({
      isDev,
      isPackaged: app.isPackaged,
      nodeEnv: process.env.NODE_ENV,
      argv: process.argv,
      env: process.env
    });
    const appIconPath = resolveAppWindowIconPath({
      isPackaged: app.isPackaged,
      resourcesPath: process.resourcesPath,
      mainDir
    });

    mainWindow = new BrowserWindow({
      width: 1280,
      height: 800,
      show: false,
      backgroundColor: '#000000',
      icon: appIconPath,
      frame: false,
      titleBarStyle: 'hidden',
      webPreferences: {
        preload: path.join(mainDir, '../preload/index.js'),
        nodeIntegration: false,
        contextIsolation: true,
        sandbox: true,
        webSecurity: true,
        webviewTag: false,
        devTools: allowDevTools,
        backgroundThrottling: false,
        offscreen: false,
        webgl: true,
        experimentalFeatures: false,
        // @ts-ignore
        hardwareAcceleration: true
      }
    });
    approvalService.setTrustedWindow(mainWindow, trustedFileRoot);

    mainWindow.on('blur', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('window:focus-changed', false);
    });
    mainWindow.on('focus', () => {
      if (mainWindow && !mainWindow.isDestroyed()) mainWindow.webContents.send('window:focus-changed', true);
    });
    attachDisplayFrequencyTracker(mainWindow, screen, { registerGlobal: true });
    mainWindow.on('page-title-updated', (e) => e.preventDefault());
    mainWindow.setMenu(null);

    mainWindow.once('ready-to-show', () => {
      const win = mainWindow;
      if (!win || win.isDestroyed()) return;
      win.show();
      win.focus();
      win.webContents.send('app:modules-loaded');

      const dbHealth = DatabaseService.getHealthStatus();
      if ((dbHealth.mode === 'DB_SAFE_MODE' || dbHealth.mode === 'RECOVERED_FROM_CORRUPTION') && dbHealth.userNotice) {
        win.webContents.send('ui:show-toast', {
          message: dbHealth.userNotice,
          type: dbHealth.isSafeMode ? 'error' : 'info',
          duration: dbHealth.isSafeMode ? 15000 : 9000
        });
      }

      if (isQaTarget) return;

      PythonServerService.start(win, { allowProvisioning: false }).catch((err) => {
        console.error(`[TTS Startup] Error in background startup: ${sanitizeError(err)}`);
      });
      const whisperRes = resolveSherpaModelDir('whisper-small');
      const zipformerRes = resolveSherpaModelDir('zipformer-ru');
      const gigaRes = resolveSherpaModelDir('gigaam-ctc');
      if (whisperRes.isComplete || zipformerRes.isComplete || gigaRes.isComplete) {
        console.log('[STT] Installed model verified, initializing STT service...');
        sttService.initializeModels().catch(() => {});
      } else {
        console.log('[STT] Startup check: no STT models installed yet; awaiting user consent/setup.');
      }
    });

    attachWindowSecurityGuards(mainWindow, {
      isDev,
      rendererUrl: process.env.ELECTRON_RENDERER_URL,
      trustedFileRoot,
      allowDevTools,
      openExternal: (url) => shell.openExternal(url),
      onBlockedNavigation: (blockedUrl) => {
        console.warn(`[Security] Blocked untrusted navigation attempt: ${sanitizeError(blockedUrl)}`);
      }
    });

    mainWindow.webContents.on('did-fail-load', (_event, errorCode, errorDescription, validatedURL) => {
      console.error(`[Renderer LOAD ERROR] Code ${errorCode}: ${errorDescription} on URL: ${validatedURL}`);
    });
    mainWindow.webContents.on('console-message', (_event, level, message, line, sourceId) => {
      const tag = level === 3 ? 'ERROR' : level === 2 ? 'WARN' : 'INFO';
      if (level >= 2 || process.env.NODE_ENV !== 'production' || process.argv.includes('--debug')) {
        console.log(`[Renderer ${tag}] ${message} (${path.basename(sourceId || '')}:${line})`);
      }
    });

    if (process.env.ELECTRON_RENDERER_URL) {
      const url = process.env.ELECTRON_RENDERER_URL.replace('localhost', '127.0.0.1');
      mainWindow.loadURL(url);
      if (allowDevTools) mainWindow.webContents.openDevTools();
    } else {
      const indexPath = path.join(mainDir, '../renderer/index.html');
      mainWindow.loadFile(indexPath).catch((err) => {
        console.error(`[Main] CRITICAL: Failed to load ${indexPath}:`, err);
      });
    }
  };

  app.whenReady().then(async () => {
    const mainDir = options?.mainEntryDir
      ? path.resolve(options.mainEntryDir)
      : path.resolve(__dirname);
    if (!isQaTarget) {
      if (process.env.NODE_ENV !== 'production' || process.argv.includes('--reset-cache')) {
        try {
          aiCache.clear();
          cacheService.clear();
          console.log('[Startup] AI & Audio caches cleared for testing/dev mode.');
        } catch (e) {
          console.warn('[Startup] Failed to clear caches:', e);
        }
      } else {
        console.log('[Startup] Using existing caches (production mode).');
      }
    }

    configureSessionSecurity(session.defaultSession, {
      isDev: Boolean(process.env.ELECTRON_RENDERER_URL),
      rendererUrl: process.env.ELECTRON_RENDERER_URL,
      trustedFileRoot: resolveTrustedRendererRoot(mainDir)
    });

    protocol.registerStringProtocol('csp', (request, callback) => {
      if (request.url.includes('violations')) {
        const logPath = path.join(app.getPath('userData'), 'csp-violations.log');
        const timestamp = new Date().toISOString();
        let body = '';
        if (request.uploadData && request.uploadData.length > 0) {
          body = request.uploadData.map((d) => (d.bytes ? d.bytes.toString('utf-8') : '')).join('');
        }
        fs.appendFileSync(logPath, `[${timestamp}] CSP Violation:\n${body}\n\n`, 'utf8');
      }
      callback('');
    });

    createWindow();

    try {
      logger.enableDiskLogging(path.join(app.getPath('userData'), 'logs'));
    } catch {}

    if (isQaTarget) {
      try {
        DatabaseService.init({ strictIsolatedProfileDir: strictProfileDir });
      } catch (err) {
        console.error(`[QA Target] Strict DB isolation failed: ${sanitizeError(err)}`);
        app.exit(42);
        return;
      }
      initMemory();
      registerIpcHandlers();
      return;
    }

    DatabaseService.init();
    initMemory();
    registerIpcHandlers();
    macroScheduler.start();
    dialogTrashScheduler.start();
    powerMonitor.on('resume', () => macroScheduler.checkNow());
    powerMonitor.on('unlock-screen', () => macroScheduler.checkNow());
    vkWebSocketServer.start();
    autoUpdaterService.startScheduler();

    setTimeout(() => {
      (async () => {
        try {
          app.getGPUInfo('basic').then((gpuInfo: any) => {
            const device = gpuInfo?.gpuDevice?.[0];
            const vendor = device?.vendorId ? `Vendor: ${device.vendorId}` : '';
            const deviceId = device?.deviceId ? `Device: ${device.deviceId}` : '';
            const driver = device?.driverVendor || gpuInfo?.auxAttributes?.glRenderer || 'Integrated GPU';
            console.log(`[GPU Info] ${[driver, vendor, deviceId].filter(Boolean).join(' | ')}`);
          }).catch(() => {});
        } catch {}
        try {
          const objectives = objectiveEngine.getAllObjectives();
          const systemTitle = 'Transform A.R.C. into Objective-driven OS';
          if (!objectives.some((o) => o.title === systemTitle)) {
            objectiveEngine.createObjective(
              systemTitle,
              'Transition A.R.C. from a flat list of Decisions into a multi-layered, cybernetic Objective-First operating system.',
              'SYSTEM_AUTO',
              999
            );
          }
        } catch (err) {
          console.error(`Failed to seed system objective: ${sanitizeError(err)}`);
        }
      })();
    }, 1200);

    app.on('activate', () => {
      if (BrowserWindow.getAllWindows().length === 0) createWindow();
    });
  });

  app.on('window-all-closed', () => {
    if (!isQaTarget) {
      sttService.shutdown();
      void sherpaDownloaderService.cancelAllDownloads().catch(() => {});
      PythonServerService.stop();
    }
    if (process.platform !== 'darwin') app.quit();
  });

  let isQuitting = false;
  app.on('before-quit', (e) => {
    if (!isQaTarget) {
      macroScheduler.stop();
      dialogTrashScheduler.stop();
      autoUpdaterService.stopScheduler();
    }
    if (isQuitting) return;
    e.preventDefault();
    isQuitting = true;
    if (!isQaTarget) {
      qaCoordinator.disconnectClientOnly();
      sttService.shutdown();
      PythonServerService.stop();
    }
    const shutdownTasks: Promise<unknown>[] = [
      ipcLifecycle.gracefulShutdown(BrowserWindow.getAllWindows(), 3000)
    ];
    if (!isQaTarget) {
      shutdownTasks.push(
        sherpaDownloaderService.cancelAllDownloads(),
        BuiltInLlmService.getInstance().disposeAll()
      );
    }
    Promise.race([
      Promise.allSettled(shutdownTasks),
      new Promise((resolve) => setTimeout(resolve, 5000))
    ]).finally(() => {
      logger.flush();
      DatabaseService.close();
      app.quit();
    });
  });
}
