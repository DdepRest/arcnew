import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect } from 'vitest';

const readSrc = (relPath: string) => fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

describe('ARC-144 unified mobile workspace shell contracts', () => {
  it('configures viewport-fit=cover in src/renderer/index.html without interactive-widget=resizes-content', () => {
    const html = readSrc('src/renderer/index.html');
    expect(html).toContain('viewport-fit=cover');
    expect(html).not.toContain('interactive-widget=resizes-content');
  });

  it('uses 100vh/100lvh fallback in global.css without 100dvh or --arc-keyboard-inset', () => {
    const css = readSrc('src/renderer/assets/styles/global.css');
    const cssNoComments = css.replace(/\/\*[\s\S]*?\*\//g, '');
    expect(cssNoComments).toContain('--arc-shell-h: 100vh');
    expect(cssNoComments).toContain('--arc-shell-h: 100lvh');
    expect(cssNoComments).not.toMatch(/\b100dvh\b/);
    expect(cssNoComments).not.toContain('--arc-keyboard-inset');
    expect(css).toContain('@media (max-height: 500px)');
    expect(css).toContain('--arc-mobile-nav-h: 44px');
    expect(css).toContain('--arc-safe-top');
    expect(css).toContain('--arc-safe-bottom');
  });

  it('keeps protected useCommandCenter.ts free from viewport contract / visualViewport edits', () => {
    const cc = readSrc('src/renderer/layouts/composables/useCommandCenter.ts');
    expect(cc).not.toContain('useViewportContract');
    expect(cc).not.toContain('visualViewport');
  });

  it('binds App.vue root height to --arc-shell-h and removes empty checkResize listener', () => {
    const app = readSrc('src/renderer/App.vue');
    expect(app).toContain('data-testid="arc-app-root"');
    expect(app).toContain('var(--arc-shell-h, 100vh)');
    expect(app).toContain('useViewportContract');
    expect(app).not.toContain('checkResize');
  });

  it('isolates Core Dock and aligns top TabBar to --arc-shell-top in CommandCenter.vue', () => {
    const cmd = readSrc('src/renderer/layouts/CommandCenter.vue');
    expect(cmd).toContain('data-testid="arc-core-dock"');
    expect(cmd).toContain('calc(20px + var(--arc-safe-bottom, 0px))');
    expect(cmd).toContain('--arc-shell-top');
    expect(cmd).toContain('syncCanvasState');
  });

  it('binds HolographicProjectionPanel to --arc-ws-top/--arc-ws-bottom and preserves KeepAlive :max="8"', () => {
    const panel = readSrc('src/renderer/layouts/components/HolographicProjectionPanel.vue');
    expect(panel).toContain('data-testid="arc-projection-host"');
    expect(panel).toContain('--arc-ws-top');
    expect(panel).toContain('--arc-ws-bottom');
    expect(panel).toContain('KeepAlive :max="8"');
  });

  it('keeps GlobalNavRail and MobileNavBar aligned to shell geometry with 5 mobile slots', () => {
    const rail = readSrc('src/renderer/components/navigation/GlobalNavRail.vue');
    const mobileNav = readSrc('src/renderer/components/navigation/MobileNavBar.vue');
    const registry = readSrc('src/renderer/config/navigation.registry.ts');

    expect(rail).toContain('--arc-shell-top');
    expect(rail).toContain('--arc-desktop-rail-w');
    expect(mobileNav).toContain('hideMobileNavForKeyboard');
    expect(mobileNav).toContain('--arc-ws-bottom-inset');
    expect(mobileNav).toContain('--arc-effective-safe-bottom');
    expect(registry).toContain('MOBILE_NAV_SLOTS');
    for (const slot of ['core', 'chat', 'tasks', 'modules', 'settings']) {
      expect(registry).toContain(slot);
    }
  });

  it('replaces raw 100vh in ObjectivesList and removes fixed sm:min-w-[280px] in FilesTabView', () => {
    const obj = readSrc('src/renderer/features/objectives/components/ObjectivesList.vue');
    const files = readSrc('src/renderer/features/files/components/FilesTabView.vue');
    expect(obj).toContain('var(--arc-shell-h,100vh)');
    expect(obj).not.toContain('calc(100vh-280px)');
    expect(files).not.toContain('sm:min-w-[280px]');
    expect(files).toContain('flex-col lg:flex-row');
  });

  it('keeps ChatView.vue under 400 lines after ARC-144 viewport integration', () => {
    const chat = readSrc('src/renderer/features/chat/components/ChatView.vue');
    expect(chat.split('\n').length).toBeLessThanOrEqual(400);
    expect(chat).toContain('useViewportContract');
  });

  it('preserves opaque surface ladder tokens in tokens.css', () => {
    const tokens = readSrc('src/renderer/assets/styles/tokens.css');
    expect(tokens).toContain('--arc-frame: #070707');
    expect(tokens).toContain('--arc-plane: #080808');
    expect(tokens).toContain('--arc-block: #131313');
    expect(tokens).toContain('--arc-rail: #070707');
    expect(tokens).toContain('--arc-veil: rgba(0, 0, 0, 0.22)');
  });
});
