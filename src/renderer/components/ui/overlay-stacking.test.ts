import { describe, it, expect } from 'vitest';
import fs from 'fs';
import path from 'path';

function readRendererFile(relPath: string): string {
  return fs.readFileSync(path.resolve(__dirname, '../..', relPath), 'utf8');
}

function extractNumericZ(source: string, pattern: RegExp, label: string): number {
  const match = source.match(pattern);
  if (!match || !match[1]) {
    throw new Error(`Could not extract z-index for ${label}`);
  }
  return Number(match[1]);
}

describe('Overlay stacking order & navigation clearance (ARC-142 P4)', () => {
  it('keeps ApprovalDialog strictly above TitleBar, modals, downloads, SyncToast, and CommandCenter toasts', () => {
    const approvalZ = extractNumericZ(
      readRendererFile('components/security/ApprovalDialog.vue'),
      /id="approval-dialog-backdrop"[\s\S]*?z-\[(\d+)\]/,
      'ApprovalDialog'
    );
    const titleBarZ = extractNumericZ(
      readRendererFile('components/ui/TitleBar.vue'),
      /\.title-bar\s*\{[\s\S]*?z-index:\s*(\d+)/,
      'TitleBar'
    );
    const modelDownloadZ = extractNumericZ(
      readRendererFile('components/ui/ModelDownloadOverlay.vue'),
      /z-\[(\d+)\]/,
      'ModelDownloadOverlay'
    );
    const downloadDockZ = extractNumericZ(
      readRendererFile('components/ui/DownloadNotificationDock.vue'),
      /id="arc-download-notification-dock"[\s\S]*?z-\[(\d+)\]/,
      'DownloadNotificationDock'
    );
    const syncToastZ = extractNumericZ(
      readRendererFile('components/ui/SyncToast.vue'),
      /z-\[(\d+)\]/,
      'SyncToast'
    );
    const arcModalZ = extractNumericZ(
      readRendererFile('components/ui/ArcModal.vue'),
      /z-\[(\d+)\]/,
      'ArcModal'
    );
    const spotlightZ = extractNumericZ(
      readRendererFile('components/ui/SpotlightSearch.vue'),
      /z-\[(\d+)\]/,
      'SpotlightSearch'
    );
    const toastZ = extractNumericZ(
      readRendererFile('layouts/CommandCenter.vue'),
      /class="fixed z-\[(\d+)\][\s\S]*?aria-label="Системные уведомления"/,
      'CommandCenter toast'
    );

    expect(syncToastZ).toBeGreaterThan(downloadDockZ);
    expect(syncToastZ).toBeGreaterThan(toastZ);
    expect(syncToastZ).toBeGreaterThan(arcModalZ);
    expect(syncToastZ).toBeLessThan(titleBarZ);
    expect(syncToastZ).toBeLessThan(approvalZ);

    expect(approvalZ).toBeGreaterThan(titleBarZ);
    expect(approvalZ).toBeGreaterThan(modelDownloadZ);
    expect(approvalZ).toBeGreaterThan(downloadDockZ);
    expect(approvalZ).toBeGreaterThan(syncToastZ);
    expect(approvalZ).toBeGreaterThan(arcModalZ);
    expect(approvalZ).toBeGreaterThan(spotlightZ);
    expect(approvalZ).toBeGreaterThan(toastZ);
    expect(approvalZ).toBeLessThan(999999);
  });

  it('mounts ApprovalDialog outside the opacity-animated <main> stacking context in App.vue', () => {
    const appVue = readRendererFile('App.vue');
    const mainMatch = appVue.match(/<main[\s\S]*?<\/main>/);
    expect(mainMatch, 'App.vue must contain <main>...</main>').not.toBeNull();
    expect(mainMatch![0]).not.toContain('<ApprovalDialog');

    const afterMain = appVue.slice(appVue.indexOf('</main>') + '</main>'.length);
    const templateEnd = afterMain.indexOf('</template>');
    expect(afterMain.slice(0, templateEnd)).toContain('<ApprovalDialog />');
  });

  it('offsets MacroEditorView below the 38px TitleBar', () => {
    const macroView = readRendererFile('features/commands/components/MacroEditorView.vue');
    expect(macroView).toContain('fixed top-[38px] right-0 bottom-0 left-0 z-[50000]');
    expect(macroView).not.toContain('fixed inset-0 z-[50000]');
  });

  it('clears GlobalNavRail and MobileNavBar for CommandCenter toasts on non-Core screens and keeps SyncToast clear on mobile', () => {
    const commandCenter = readRendererFile('layouts/CommandCenter.vue');
    expect(commandCenter).toContain("isCanvasActive ? 'bottom-[68px] lg:bottom-6 left-4 right-4 sm:right-auto lg:left-[72px]' : 'bottom-6 left-6'");

    const syncToast = readRendererFile('components/ui/SyncToast.vue');
    expect(syncToast).toContain('bottom-[68px] lg:bottom-6 right-4 lg:right-6');
  });

  it('preserves KeepAlive :max="8" in active HolographicProjectionPanel', () => {
    const panel = readRendererFile('layouts/components/HolographicProjectionPanel.vue');
    expect(panel).toContain('<KeepAlive :max="8">');
  });
});
