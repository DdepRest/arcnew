import { app, BrowserWindow, dialog } from 'electron';
import fs from 'fs';
import { providerManager } from './llm/providers/provider-manager';
import { logger } from '../utils/logger';
import { getRuntimeBuildMetadata } from '../../shared/config/build-metadata';
import {
  maskSecrets,
  sanitizeLogLine,
  collectSystemAndMetrics,
  collectStorageDiagnostics,
  collectSchedulerAndLogTail,
  type DiagnosticsReport
} from './diagnostics-collectors.util';

export { maskSecrets, sanitizeLogLine, type DiagnosticsReport };

export class DiagnosticsService {
  /** Collect an anonymized system diagnostics report. */
  public static async collectReport(customUserDataDir?: string): Promise<DiagnosticsReport> {
    const userDataPath = customUserDataDir || (app && typeof app.getPath === 'function' ? app.getPath('userData') : process.cwd());

    const runtimeVersion = app && typeof app.getVersion === 'function' ? app.getVersion() : undefined;
    const buildMeta = getRuntimeBuildMetadata(runtimeVersion);
    const appInfo = {
      version: buildMeta.version,
      commit: buildMeta.commit,
      commitSource: buildMeta.commitSource,
      nodeVersion: process.versions.node || '',
      chromeVersion: process.versions.chrome || '',
      electronVersion: process.versions.electron || '',
      platform: process.platform,
      arch: process.arch
    };

    const { system, metrics } = await collectSystemAndMetrics();
    const storage = collectStorageDiagnostics(userDataPath);

    let providersList: DiagnosticsReport['providers'] = [];
    try {
      if (providerManager && typeof providerManager.getProviders === 'function') {
        const rawProviders = await providerManager.getProviders();
        providersList = rawProviders.map(p => ({
          id: p.id,
          name: p.name,
          type: p.type,
          enabled: Boolean(p.enabled),
          model: p.model || '',
          hasApiKey: Boolean(p.hasApiKey),
          apiKeyStatus: p.apiKeyStatus || (p.hasApiKey ? 'ok' : 'missing')
        }));
      }
    } catch (err) {
      logger.warn('[Diagnostics] Failed to collect providers:', err);
    }

    const { scheduler, recentLogTail } = collectSchedulerAndLogTail(userDataPath);

    return {
      timestamp: new Date().toISOString(),
      schemaVersion: 1,
      app: appInfo,
      system,
      metrics,
      storage,
      providers: providersList,
      scheduler,
      recentLogTail
    };
  }

  /** Show native save dialog and write formatted report JSON or validated ARC-068 HTML. */
  public static async exportDiagnostics(
    parentWindow?: BrowserWindow | null,
    exportRequest?: unknown
  ): Promise<{ success: boolean; exportedFormat?: 'json' | 'html'; filePath?: string; canceled?: boolean; error?: string }> {
    try {
      if (exportRequest !== undefined && exportRequest !== null) {
        const { prepareValidatedHtmlReportExport } = await import('../../shared/diagnostics/unified-gpu-report-html');
        const prepared = prepareValidatedHtmlReportExport(exportRequest);
        if (prepared.valid === false) return { success: false, error: prepared.error };
        const dlgOpts = {
          title: 'Экспорт HTML-отчёта диагностики GPU и 3D-реактора (ARC-068)',
          defaultPath: prepared.safeFilename,
          filters: [{ name: 'HTML Diagnostic Report', extensions: ['html'] }],
        };
        const res = parentWindow && !parentWindow.isDestroyed()
          ? await dialog.showSaveDialog(parentWindow, dlgOpts)
          : await dialog.showSaveDialog(dlgOpts);
        if (res.canceled || !res.filePath) return { success: false, canceled: true };
        await fs.promises.writeFile(res.filePath, prepared.html, 'utf-8');
        return { success: true, exportedFormat: 'html' };
      }

      const report = await this.collectReport();
      const dateStr = new Date().toISOString().replace(/[:.]/g, '-');
      const options = {
        title: 'Экспорт отчета диагностики A.R.C.',
        defaultPath: `arc-diagnostics-${dateStr}.json`,
        filters: [{ name: 'JSON Diagnostics', extensions: ['json'] }]
      };
      const result = parentWindow && !parentWindow.isDestroyed()
        ? await dialog.showSaveDialog(parentWindow, options)
        : await dialog.showSaveDialog(options);
      if (result.canceled || !result.filePath) return { success: false, canceled: true };
      await fs.promises.writeFile(result.filePath, JSON.stringify(report, null, 2), 'utf-8');
      return { success: true, exportedFormat: 'json', filePath: result.filePath };
    } catch (err: any) {
      logger.error('[Diagnostics] Failed to export diagnostics:', err);
      const { sanitizeDiagnosticText } = await import('../../shared/diagnostics/unified-gpu-report-html');
      const rawMsg = err?.message || String(err);
      return { success: false, error: sanitizeDiagnosticText(maskSecrets(rawMsg)) };
    }
  }
}
