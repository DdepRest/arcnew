import { ipcMain, app, BrowserWindow } from 'electron';
import { StorageManagerService } from '../services/storage-manager.service';
import { DatabaseService } from '../services/database';
import { secretVault } from '../services/security/secret-vault.service';
import { DiagnosticsService } from '../services/diagnostics.service';
import {
  getAppDataPreservedAssetList,
  normalizeResetOptions
} from '../../shared/config/reset-policy';

import { ARC_GITHUB_RELEASES_API_URL, semverGt } from '../../shared/config/updater';
import { autoUpdaterService } from '../services/auto-updater.service';

export const GITHUB_RELEASES_URL = ARC_GITHUB_RELEASES_API_URL;
export { semverGt };

export function registerAppIpc() {
  ipcMain.handle('window:minimize', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) win.minimize();
  });

  ipcMain.handle('window:maximize', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) {
      if (win.isMaximized()) {
        win.unmaximize();
      } else {
        win.maximize();
      }
    }
  });

  ipcMain.handle('window:close', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) win.close();
  });

  ipcMain.handle('app:quit', () => {
    app.quit();
  });

  let previousBounds = { width: 1280, height: 800 };
  let isMinMode = false;

  ipcMain.handle('app:toggleFocus', () => {
    const win = BrowserWindow.getFocusedWindow();
    if (win) {
      if (isMinMode) {
        if (win.isFullScreen()) win.setFullScreen(false);
        if (win.isMaximized()) win.unmaximize();
        win.setAlwaysOnTop(false);
        win.setAspectRatio(0); // Reset aspect ratio
        win.setBounds(previousBounds);
        win.center();
        isMinMode = false;
      } else {
        if (win.isFullScreen()) win.setFullScreen(false);
        if (win.isMaximized()) win.unmaximize();
        previousBounds = win.getBounds();
        // Calculate the aspect ratio 9:16 on the current display
        const display = require('electron').screen.getPrimaryDisplay();
        const height = Math.min(800, display.workAreaSize.height - 100);
        const width = Math.round(height * (9 / 16));
        win.setSize(width, height, false);
        win.setAspectRatio(9 / 16); // Lock aspect ratio
        win.setAlwaysOnTop(true);
        win.center();
        isMinMode = true;
      }
    }
  });

  ipcMain.handle('app:version', () => {
    return app.getVersion();
  });

  ipcMain.handle('app:check-updates', async () => {
    return await autoUpdaterService.checkForUpdates({ autoDownload: true });
  });

  ipcMain.handle('app:get-update-state', () => {
    return autoUpdaterService.getState();
  });

  ipcMain.handle('app:download-update', async () => {
    return await autoUpdaterService.downloadUpdate();
  });

  ipcMain.handle('app:cancel-update', () => {
    return autoUpdaterService.cancelDownload();
  });

  ipcMain.handle('app:install-update', async () => {
    return await autoUpdaterService.installUpdateNow();
  });

  ipcMain.handle('window:is-focused', () => {
    const win = BrowserWindow.getFocusedWindow();
    return win ? win.isFocused() : false;
  });

  ipcMain.handle('system:get-storage-info', () => {
    return StorageManagerService.getStorageInfo();
  });

  ipcMain.handle('system:get-db-status', () => {
    return {
      ...DatabaseService.getHealthStatus(),
      security: secretVault.getSecurityStatus()
    };
  });

  ipcMain.handle('system:open-data-folder', async () => {
    return await StorageManagerService.openDataFolder();
  });

  ipcMain.handle('system:reset-data', async (_event, options?: unknown) => {
    const parsed = normalizeResetOptions(options);
    if (parsed.valid === false) {
      return {
        success: false,
        mode: 'app_data_and_config' as const,
        clearModels: false,
        removedTargets: [],
        preservedAssets: getAppDataPreservedAssetList({ clearModels: false }),
        failedTargets: [],
        relaunched: false,
        error: parsed.error
      };
    }
    return await StorageManagerService.resetSystemData(parsed.options);
  });

  ipcMain.handle('system:export-diagnostics', async (event, options?: unknown) => {
    const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
    return await DiagnosticsService.exportDiagnostics(win, options);
  });

  ipcMain.handle('system:export-archive', async (event) => {
    const win = BrowserWindow.fromWebContents(event.sender) || BrowserWindow.getFocusedWindow();
    return await StorageManagerService.exportDataArchive(win);
  });
}
