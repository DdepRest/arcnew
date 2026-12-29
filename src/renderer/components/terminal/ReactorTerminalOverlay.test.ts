import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('ReactorTerminalOverlay accessibility & focus lifecycle hardening (ARC-148-T1.8)', () => {
  const source = fs.readFileSync(path.resolve(__dirname, './ReactorTerminalOverlay.vue'), 'utf-8');

  it('exposes non-modal dialog semantics, labelled heading, and preserves Transition and responsive layout', () => {
    const rootMatch = source.match(/<div\s+v-if="terminalStore\.isTerminalVisible"[\s\S]*?>/);
    expect(rootMatch).not.toBeNull();
    const rootTag = rootMatch![0];

    expect(rootTag).toContain('ref="terminalPanelRef"');
    expect(rootTag).toContain('role="dialog"');
    expect(rootTag).toContain(':aria-labelledby="terminalTitleId"');
    expect(rootTag).toContain('tabindex="-1"');
    expect(rootTag).not.toContain('aria-modal');
    expect(rootTag).not.toContain('@keydown');

    expect(source).toContain("const terminalTitleId = 'reactor-terminal-title';");
    expect(source).toContain('<span :id="terminalTitleId" class="text-[var(--arc-text-primary)] font-bold uppercase tracking-wider text-xs shrink-0">A.R.C. SYS_LOG</span>');

    expect(source).toContain('<Transition name="fade-slide">');
    for (const cls of ['inset-x-3', 'w-auto', 'overflow-x-hidden', 'sm:inset-x-auto', 'sm:right-6', 'sm:w-[440px]', 'z-40']) {
      expect(rootTag).toContain(cls);
    }
    expect(rootTag).toContain("background: 'var(--arc-block-gradient)'");
    expect(rootTag).toContain("maxHeight: 'calc(var(--arc-shell-h, 100vh) - var(--arc-shell-top, 38px) - 96px)'");
  });

  it('selects the first visible enabled control using the shared focusable selector with root panel fallback', () => {
    expect(source).toContain("import { restoreModalFocusSafely } from '../ui/arc-modal.helpers';");
    expect(source).toContain('const terminalPanelRef = ref<HTMLElement | null>(null);');
    expect(source).toContain('let previouslyFocusedElement: HTMLElement | null = null;');
    expect(source).toContain('let focusRequestToken = 0;');
    expect(source).toContain(
      'const TERMINAL_FOCUSABLE_SELECTOR = \'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])\';'
    );

    const helperMatch = source.match(/const focusFirstTerminalControl = \(panel: HTMLElement\) => \{[\s\S]*?\n\};/);
    expect(helperMatch).not.toBeNull();
    const helper = helperMatch![0];
    expect(helper).toContain('panel.querySelectorAll<HTMLElement>(TERMINAL_FOCUSABLE_SELECTOR)');
    expect(helper).toContain('el.getClientRects().length > 0');
    expect(helper).toContain('(first ?? panel).focus();');
  });

  it('uses a synchronous visibility watcher without immediate execution and preserves connected saved targets across rapid reopen and document.body', () => {
    const watchMatch = source.match(
      /watch\(\(\) => terminalStore\.isTerminalVisible, \(visible, wasVisible\) => \{[\s\S]*?\}, \{ flush: 'sync' \}\);/
    );
    expect(watchMatch).not.toBeNull();
    const watchBlock = watchMatch![0];
    expect(watchBlock).not.toContain('immediate: true');

    const openIdx = watchBlock.indexOf('if (visible && !wasVisible)');
    const closeIdx = watchBlock.indexOf('if (!visible && wasVisible)');
    expect(openIdx).toBeGreaterThan(-1);
    expect(closeIdx).toBeGreaterThan(openIdx);

    const openBranch = watchBlock.slice(openIdx, closeIdx);
    const closeBranch = watchBlock.slice(closeIdx);

    // Opening branch: connected previouslyFocusedElement must not be overwritten (including by document.body)
    expect(openBranch).toContain('const token = ++focusRequestToken;');
    expect(openBranch).toContain('const hasConnectedPreviousFocus =');
    expect(openBranch).toContain('previouslyFocusedElement !== null &&');
    expect(openBranch).toContain('previouslyFocusedElement.isConnected !== false;');
    expect(openBranch).toContain('if (!hasConnectedPreviousFocus) {');
    expect(openBranch).toContain("const active = typeof document !== 'undefined' ? document.activeElement : null;");
    expect(openBranch).toContain("typeof HTMLElement !== 'undefined' && active instanceof HTMLElement && !terminalPanelRef.value?.contains(active)");
    expect(openBranch).toContain('? active');
    expect(openBranch).toContain(': null;');

    const hasConnectedCheckIdx = openBranch.indexOf('if (!hasConnectedPreviousFocus)');
    const assignPreviousIdx = openBranch.indexOf('previouslyFocusedElement =');
    expect(hasConnectedCheckIdx).toBeGreaterThan(-1);
    expect(assignPreviousIdx).toBeGreaterThan(hasConnectedCheckIdx);

    // Opening nextTick guards before focusing
    expect(openBranch).toContain('nextTick(() => {');
    expect(openBranch).toContain('if (token !== focusRequestToken || !terminalStore.isTerminalVisible) return;');
    expect(openBranch).toContain('const panel = terminalPanelRef.value;');
    expect(openBranch).toContain('if (!panel?.isConnected) return;');
    expect(openBranch).toContain('focusFirstTerminalControl(panel);');

    // Closing branch: open -> close -> reopen -> close keeps reference until valid nextTick executes
    expect(closeBranch).toContain('const token = ++focusRequestToken;');
    expect(closeBranch).toContain('if (!previouslyFocusedElement) return;');

    const closeNextTickIdx = closeBranch.indexOf('nextTick(() => {');
    expect(closeNextTickIdx).toBeGreaterThan(-1);
    const beforeCloseNextTick = closeBranch.slice(0, closeNextTickIdx);
    const insideCloseNextTick = closeBranch.slice(closeNextTickIdx);

    expect(beforeCloseNextTick).not.toContain('previouslyFocusedElement = null');
    const guardIdx = insideCloseNextTick.indexOf('if (token !== focusRequestToken || terminalStore.isTerminalVisible) return;');
    const captureIdx = insideCloseNextTick.indexOf('const target = previouslyFocusedElement;');
    const clearIdx = insideCloseNextTick.indexOf('previouslyFocusedElement = null;');
    const restoreIdx = insideCloseNextTick.indexOf('restoreModalFocusSafely(target);');
    expect(guardIdx).toBeGreaterThan(-1);
    expect(captureIdx).toBeGreaterThan(guardIdx);
    expect(clearIdx).toBeGreaterThan(captureIdx);
    expect(restoreIdx).toBeGreaterThan(clearIdx);
  });

  it('handles close -> unmount before pending nextTick and preserves copyResetTimer cleanup', () => {
    const unmountMatch = source.match(/onBeforeUnmount\(\(\) => \{[\s\S]*?\n\}\);/);
    expect(unmountMatch).not.toBeNull();
    const unmountFn = unmountMatch![0];

    const tokenIdx = unmountFn.indexOf('focusRequestToken++;');
    const captureIdx = unmountFn.indexOf('const target = previouslyFocusedElement;');
    const clearIdx = unmountFn.indexOf('previouslyFocusedElement = null;');
    const restoreIdx = unmountFn.indexOf('restoreModalFocusSafely(target);');
    const timerIdx = unmountFn.indexOf('if (copyResetTimer) {');

    expect(tokenIdx).toBeGreaterThan(-1);
    expect(captureIdx).toBeGreaterThan(tokenIdx);
    expect(clearIdx).toBeGreaterThan(captureIdx);
    expect(restoreIdx).toBeGreaterThan(clearIdx);
    expect(unmountFn).toContain('if (target) {');
    expect(timerIdx).toBeGreaterThan(restoreIdx);
    expect(unmountFn).toContain('clearTimeout(copyResetTimer);');
    expect(unmountFn).toContain('copyResetTimer = null;');
  });

  it('preserves Escape registration, non-modal Tab behavior, and adds no timers, listeners, or IPC calls in focus lifecycle', () => {
    const escapeMatch = source.match(/useEscapeLayer\(\{[\s\S]*?\}\);/);
    expect(escapeMatch).not.toBeNull();
    const escapeBlock = escapeMatch![0];

    expect(escapeBlock).toContain('priority: ESCAPE_PRIORITY.OVERLAY');
    expect(escapeBlock).toContain('isActive: () => terminalStore.isTerminalVisible');
    expect(escapeBlock).toContain('terminalStore.toggleTerminal();');
    expect(escapeBlock).toContain("label: 'ReactorTerminalOverlay'");

    expect(source).not.toContain('trapModalTabFocus');
    expect(source).not.toContain('resolveDialogTabFocusTarget');
    expect(source).not.toContain("window.addEventListener('keydown'");
    expect(source).not.toContain('.stop(');
    expect(source).not.toContain('.reset(');

    const watchStart = source.indexOf('watch(() => terminalStore.isTerminalVisible');
    const unmountEnd = source.indexOf('const copyLogEntry = async');
    expect(watchStart).toBeGreaterThan(-1);
    expect(unmountEnd).toBeGreaterThan(watchStart);
    const focusLifecycleBlock = source.slice(watchStart, unmountEnd);

    expect(focusLifecycleBlock).not.toContain('setInterval');
    expect(focusLifecycleBlock).not.toContain('setTimeout');
    expect(focusLifecycleBlock).not.toContain('window.api');
    expect(focusLifecycleBlock).not.toContain('addEventListener');
  });

  it('preserves terminal tabs, filters, grouping, clipboard copy, auto-scroll, and ARC-137 integration', () => {
    expect(source).toContain("const activeTab = ref<'logs' | 'arc137'>('logs');");
    expect(source).toContain('LOGS');
    expect(source).toContain('ARC-137');
    for (const filter of ['ALL', 'INFO', 'VOICE', 'EXEC', 'WARN', 'ERROR']) {
      expect(source).toContain(`'${filter}'`);
    }
    expect(source).toContain('groupTerminalLogs(terminalStore.filteredLogs, formatDetails)');
    expect(source).toContain('const copyLogEntry = async (group: GroupedLogEntry) => {');
    expect(source).toContain('copyResetTimer = setTimeout(() => {');
    expect(source).toContain('watch(() => terminalStore.filteredLogs.length, () => {');
    expect(source).toContain('logsContainer.value.scrollTop = logsContainer.value.scrollHeight;');
    expect(source).toContain('<AdaptiveCapturePanel v-if="isDevMode" v-show="activeTab === \'arc137\'" />');
  });
});
