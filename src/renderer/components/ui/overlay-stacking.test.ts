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

  it('offsets MacroEditorView below the 38px TitleBar and coordinates z-index with ArcModal, SyncToast, and TitleBar', () => {
    const macroView = readRendererFile('features/commands/components/MacroEditorView.vue');
    expect(macroView).toContain('fixed top-[38px] right-0 bottom-0 left-0 z-[49000]');
    expect(macroView).not.toContain('fixed inset-0 z-[50000]');

    const macroZ = extractNumericZ(macroView, /fixed top-\[38px\] right-0 bottom-0 left-0 z-\[(\d+)\]/, 'MacroEditorView');
    const arcModalZ = extractNumericZ(readRendererFile('components/ui/ArcModal.vue'), /z-\[(\d+)\]/, 'ArcModal');
    const syncToastZ = extractNumericZ(readRendererFile('components/ui/SyncToast.vue'), /z-\[(\d+)\]/, 'SyncToast');
    const titleBarZ = extractNumericZ(readRendererFile('components/ui/TitleBar.vue'), /\.title-bar\s*\{[\s\S]*?z-index:\s*(\d+)/, 'TitleBar');
    const liteMenuZ = extractNumericZ(macroView, /\.litecontextmenu\s*\{[\s\S]*?z-index:\s*(\d+)/, 'litecontextmenu');

    expect(macroZ).toBeLessThan(arcModalZ);
    expect(liteMenuZ).toBeLessThan(syncToastZ);
    expect(syncToastZ).toBeLessThan(titleBarZ);
  });

  it('clears GlobalNavRail and MobileNavBar for CommandCenter toasts on non-Core screens and keeps SyncToast clear on mobile and 24px on desktop/Core', () => {
    const commandCenter = readRendererFile('layouts/CommandCenter.vue');
    expect(commandCenter).toContain("isCanvasActive ? 'left-4 right-4 sm:right-auto lg:left-[calc(72px+var(--arc-safe-left,0px))]' : 'left-6 right-6 sm:right-auto'");
    expect(commandCenter).toContain('bottom: isCanvasActive && mobileWorkspace');
    expect(commandCenter).toContain("? 'calc(var(--arc-ws-bottom, var(--arc-safe-bottom, 0px)) + 12px)'");
    expect(commandCenter).toContain(": 'calc(var(--arc-shell-bottom, var(--arc-safe-bottom, 0px)) + 24px)'");
    expect(commandCenter).not.toMatch(/bottom:\s*isCanvasActive\s*&&\s*mobileWorkspace[\s\S]*?\+\s*(?:56|44)px/);
    expect(commandCenter).toContain('z-[999]');

    const resolveCmdToastBottom = (isCanvasActive: boolean, mobileWorkspace: boolean) =>
      isCanvasActive && mobileWorkspace
        ? 'calc(var(--arc-ws-bottom, var(--arc-safe-bottom, 0px)) + 12px)'
        : 'calc(var(--arc-shell-bottom, var(--arc-safe-bottom, 0px)) + 24px)';
    expect(resolveCmdToastBottom(true, true)).toBe('calc(var(--arc-ws-bottom, var(--arc-safe-bottom, 0px)) + 12px)');
    expect(resolveCmdToastBottom(true, false)).toBe('calc(var(--arc-shell-bottom, var(--arc-safe-bottom, 0px)) + 24px)');
    expect(resolveCmdToastBottom(false, true)).toBe('calc(var(--arc-shell-bottom, var(--arc-safe-bottom, 0px)) + 24px)');
    expect(resolveCmdToastBottom(false, false)).toBe('calc(var(--arc-shell-bottom, var(--arc-safe-bottom, 0px)) + 24px)');

    const syncToast = readRendererFile('components/ui/SyncToast.vue');
    expect(syncToast).toContain('const isMobileWorkspaceToast = computed(() => uiStore.activeTab !== \'core\' && mobileWorkspace.value);');
    expect(syncToast).toContain('bottom: isMobileWorkspaceToast');
    expect(syncToast).toContain("? 'calc(var(--arc-ws-bottom, var(--arc-safe-bottom, 0px)) + 12px)'");
    expect(syncToast).toContain(": 'calc(var(--arc-shell-bottom, var(--arc-safe-bottom, 0px)) + 24px)'");
    expect(syncToast).toContain("right: 'calc(16px + var(--arc-safe-right, 0px))'");
    expect(syncToast).toContain("maxWidth: 'calc(100vw - 32px - var(--arc-safe-left, 0px) - var(--arc-safe-right, 0px))'");
    expect(syncToast).toContain('z-[99950]');
    expect(syncToast).not.toMatch(/\+\s*(?:56|44)px/);
  });

  it('preserves KeepAlive :max="8" in active HolographicProjectionPanel', () => {
    const panel = readRendererFile('layouts/components/HolographicProjectionPanel.vue');
    expect(panel).toContain('<KeepAlive :max="8">');
  });

  it('integrates AudioActivationBanner into workspace flex slots and unified Core top stack (ARC-146)', () => {
    const appVue = readRendererFile('App.vue');
    expect(appVue).not.toContain('right-6 z-30');
    expect(appVue).not.toContain('bottom: \'calc(64px + var(--arc-shell-bottom, 0px))\'');
    expect(appVue).toContain('<CommandCenter :show-audio-prompt="isAppReady && !wizardOpen" />');
    expect(appVue).toContain('<MacroEditorView :show-audio-prompt="isAppReady && !wizardOpen" />');

    const panel = readRendererFile('layouts/components/HolographicProjectionPanel.vue');
    const bannerIdx = panel.indexOf('<AudioActivationBanner');
    const keepAliveIdx = panel.indexOf('<KeepAlive :max="8">');
    expect(bannerIdx).toBeGreaterThan(-1);
    expect(bannerIdx).toBeLessThan(keepAliveIdx);

    const macroView = readRendererFile('features/commands/components/MacroEditorView.vue');
    const macroHeaderIdx = macroView.indexOf('<MacroEditorHeader');
    const macroBannerIdx = macroView.indexOf('<AudioActivationBanner');
    expect(macroBannerIdx).toBeGreaterThan(macroHeaderIdx);

    const cmd = readRendererFile('layouts/CommandCenter.vue');
    expect(cmd).toContain('data-testid="core-top-banner-stack"');
    expect(cmd).toContain('flex flex-col items-center gap-2 pointer-events-none');
    expect(cmd).toContain('<AudioActivationBanner');
    expect(cmd).toContain('<UnifiedGpuDiagBanner');

    const gpuBanner = readRendererFile('layouts/components/UnifiedGpuDiagBanner.vue');
    expect(gpuBanner).toContain('w-full pointer-events-auto');
    expect(gpuBanner).not.toContain('top-[54px]');
    expect(gpuBanner).not.toContain('top-[94px]');
    expect(gpuBanner).not.toContain('absolute left-1/2');
  });

  it('coordinates mobile WidgetsLayer offset with measured banner stack height and constrains desktop stack width between expanded docks (ARC-146)', () => {
    const cmd = readRendererFile('layouts/CommandCenter.vue');
    expect(cmd).toContain('ref="bannerStackRef"');
    expect(cmd).toContain(':topBannerBottomOffset="topBannerBottomOffset"');
    expect(cmd).toContain('new ResizeObserver');
    expect(cmd).toContain('disconnectBannerObserver()');
    expect(cmd).toContain('lg:max-w-[calc(100%-684px-var(--arc-safe-left,0px)-var(--arc-safe-right,0px))]');

    const widgets = readRendererFile('components/widgets/WidgetsLayer.vue');
    expect(widgets).toContain('topBannerBottomOffset?: number;');
    expect(widgets).toContain('top: mobileTriggerTopStyle');
    expect(widgets).toContain('top: mobileDrawerTopStyle');
    expect(widgets).toContain('maxHeight: mobileDrawerMaxHeightStyle');

    const gpuBanner = readRendererFile('layouts/components/UnifiedGpuDiagBanner.vue');
    expect(gpuBanner).toContain('min-w-0 flex-1 flex flex-col gap-0.5');
    expect(gpuBanner).toContain('truncate min-w-0');
  });
});

