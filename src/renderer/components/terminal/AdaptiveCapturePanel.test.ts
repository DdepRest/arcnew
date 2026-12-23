import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import fs from 'fs';
import path from 'path';

interface TextareaLike {
  focus?: () => void;
  select?: () => void;
  setSelectionRange?: (start: number, end: number) => void;
}

function loadPanelModule() {
  const fullPath = path.resolve(__dirname, './AdaptiveCapturePanel.vue');
  const src = fs.readFileSync(fullPath, 'utf8');
  const { descriptor } = parseSfc(src, { filename: fullPath });
  expect(descriptor.script?.content).toBeTruthy();
  const transpiled = ts.transpileModule(descriptor.script!.content, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.CommonJS,
    },
  });
  const modExports: Record<string, any> = {};
  const moduleObj = { exports: modExports };
  new Function('exports', 'module', transpiled.outputText)(modExports, moduleObj);
  return moduleObj.exports as {
    ARC137_MANUAL_COPY_MESSAGE: string;
    ARC137_UNAVAILABLE_MESSAGE: string;
    copyReportAction: (state: any, textareaEl: TextareaLike | null, clipboardApi?: any) => Promise<boolean>;
    createInitialCapturePanelState: () => any;
    generateMarkdownAction: (state: any) => void;
    refreshCaptureState: (state: any, keepMessage?: boolean) => boolean;
    resolveGlobalCaptureHandle: () => any;
    startCaptureAction: (state: any) => void;
    stopCaptureAction: (state: any) => void;
  };
}

const {
  ARC137_MANUAL_COPY_MESSAGE,
  ARC137_UNAVAILABLE_MESSAGE,
  copyReportAction,
  createInitialCapturePanelState,
  generateMarkdownAction,
  refreshCaptureState,
  resolveGlobalCaptureHandle,
  startCaptureAction,
  stopCaptureAction,
} = loadPanelModule();

function compileSfcTemplate(relPath: string) {
  const fullPath = path.resolve(__dirname, relPath);
  const src = fs.readFileSync(fullPath, 'utf8');
  const { descriptor } = parseSfc(src, { filename: fullPath });
  const compiled = compileTemplate({
    source: descriptor.template!.content,
    filename: fullPath,
    id: fullPath,
    compilerOptions: {
      mode: 'function',
      isTS: true,
      expressionPlugins: ['typescript'],
    },
  });
  expect(compiled.errors).toEqual([]);
  const transpiled = ts.transpileModule(compiled.code, {
    compilerOptions: {
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.None,
    },
  });
  return new Function('Vue', transpiled.outputText)(VueRuntime);
}

function makeHandle(overrides: Partial<Record<'start' | 'stop' | 'isActive' | 'toMarkdown' | 'reset', any>> = {}) {
  let active = false;
  return {
    start: vi.fn(() => {
      if (active) return { started: false as const, reason: 'already_active' as const };
      active = true;
      return { started: true as const };
    }),
    stop: vi.fn((_reason?: string) => {
      if (!active) return { stopped: false as const, reason: 'not_active' as const };
      active = false;
      return { stopped: true as const };
    }),
    isActive: vi.fn(() => active),
    toMarkdown: vi.fn(() => '### ARC-137 Adaptive Transition Capture\nfull-row-data'),
    reset: vi.fn(),
    ...overrides,
  };
}

function setGlobalHandle(handle: unknown) {
  if (handle === undefined) {
    delete (globalThis as Record<string, unknown>).__ARC_ADAPTIVE_CAPTURE__;
  } else {
    (globalThis as Record<string, unknown>).__ARC_ADAPTIVE_CAPTURE__ = handle;
  }
}

describe('ARC-138 AdaptiveCapturePanel', () => {
  const originalHandle = (globalThis as Record<string, unknown>).__ARC_ADAPTIVE_CAPTURE__;

  beforeEach(() => {
    setGlobalHandle(undefined);
  });

  afterEach(() => {
    setGlobalHandle(originalHandle);
    vi.restoreAllMocks();
  });

  it('handles missing and malformed global handles safely', () => {
    const state = createInitialCapturePanelState();
    expect(resolveGlobalCaptureHandle()).toBeNull();
    expect(refreshCaptureState(state)).toBe(false);
    expect(state.available).toBe(false);
    expect(state.isCapturing).toBe(false);
    expect(state.statusMessage).toBe(ARC137_UNAVAILABLE_MESSAGE);

    setGlobalHandle('not-an-object');
    expect(resolveGlobalCaptureHandle()).toBeNull();
    expect(refreshCaptureState(state)).toBe(false);

    setGlobalHandle({ start: () => ({ started: true }), stop: () => ({ stopped: true }), isActive: () => false });
    expect(resolveGlobalCaptureHandle()).toBeNull();
    expect(refreshCaptureState(state)).toBe(false);
  });

  it('detects valid handle, active/inactive status, and handle appearing/disappearing on refresh', () => {
    const state = createInitialCapturePanelState();
    const handle = makeHandle({ isActive: vi.fn(() => false) });
    setGlobalHandle(handle);

    expect(refreshCaptureState(state)).toBe(true);
    expect(state.available).toBe(true);
    expect(state.isCapturing).toBe(false);
    expect(handle.toMarkdown).not.toHaveBeenCalled();

    handle.isActive.mockReturnValue(true);
    expect(refreshCaptureState(state)).toBe(true);
    expect(state.isCapturing).toBe(true);

    setGlobalHandle(undefined);
    expect(refreshCaptureState(state)).toBe(false);
    expect(state.available).toBe(false);
    expect(state.isCapturing).toBe(false);
  });

  it('handles start success, already_active, and runtime_not_ready responses', () => {
    const state = createInitialCapturePanelState();
    const handle = makeHandle();
    setGlobalHandle(handle);

    startCaptureAction(state);
    expect(handle.start).toHaveBeenCalledTimes(1);
    expect(state.available).toBe(true);
    expect(state.isCapturing).toBe(true);
    expect(state.statusTone).toBe('ok');
    expect(handle.toMarkdown).not.toHaveBeenCalled();

    startCaptureAction(state);
    expect(state.statusMessage).toContain('уже активен');
    expect(state.statusTone).toBe('warn');

    const notReady = makeHandle({
      start: vi.fn(() => ({ started: false as const, reason: 'runtime_not_ready' as const })),
    });
    setGlobalHandle(notReady);
    startCaptureAction(state);
    expect(state.statusMessage).toContain('не готов');
    expect(state.statusTone).toBe('warn');
  });

  it('calls stop with exact manual argument, handles not_active, and never calls toMarkdown or reset', () => {
    const state = createInitialCapturePanelState();
    const handle = makeHandle();
    setGlobalHandle(handle);

    stopCaptureAction(state);
    expect(handle.stop).toHaveBeenCalledWith('manual');
    expect(state.statusMessage).toContain('неактивен');
    expect(state.statusTone).toBe('warn');
    expect(handle.toMarkdown).not.toHaveBeenCalled();
    expect(handle.reset).not.toHaveBeenCalled();

    startCaptureAction(state);
    stopCaptureAction(state);
    expect(handle.stop).toHaveBeenLastCalledWith('manual');
    expect(state.isCapturing).toBe(false);
    expect(state.statusTone).toBe('ok');
    expect(handle.toMarkdown).not.toHaveBeenCalled();
    expect(handle.reset).not.toHaveBeenCalled();
  });

  it('generates full untruncated Markdown only on explicit action, including while capture is active', () => {
    const fullReport = `### ARC-137 Adaptive Transition Capture\n${'row|'.repeat(120)}`;
    const state = createInitialCapturePanelState();
    const handle = makeHandle({ toMarkdown: vi.fn(() => fullReport) });
    setGlobalHandle(handle);

    refreshCaptureState(state);
    startCaptureAction(state);
    expect(handle.toMarkdown).not.toHaveBeenCalled();

    generateMarkdownAction(state);
    expect(handle.toMarkdown).toHaveBeenCalledTimes(1);
    expect(state.isCapturing).toBe(true);
    expect(state.reportMarkdown).toBe(fullReport);
    expect(state.statusTone).toBe('ok');
  });

  it('copies exact report via Clipboard API and falls back to manual textarea selection when unavailable or rejected', async () => {
    const state = createInitialCapturePanelState();
    state.reportMarkdown = '### Report\nexact-line';
    const writeText = vi.fn().mockResolvedValue(undefined);
    const textarea: TextareaLike = {
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
    };

    const ok = await copyReportAction(state, textarea, { writeText });
    expect(ok).toBe(true);
    expect(writeText).toHaveBeenCalledWith(state.reportMarkdown);
    expect(state.showManualSelectHint).toBe(false);
    expect(state.statusTone).toBe('ok');
    expect(state.statusMessage).toContain('скопирован');

    const missingOk = await copyReportAction(state, textarea, null);
    expect(missingOk).toBe(false);
    expect(state.showManualSelectHint).toBe(true);
    expect(state.statusMessage).toBe(ARC137_MANUAL_COPY_MESSAGE);
    expect(state.statusMessage).not.toContain('скопирован');
    expect(textarea.focus).toHaveBeenCalled();
    expect(textarea.select).toHaveBeenCalled();
    expect(textarea.setSelectionRange).toHaveBeenCalledWith(0, state.reportMarkdown.length);

    const rejected = vi.fn().mockRejectedValue(new Error('Permission denied'));
    const textarea2: TextareaLike = {
      focus: vi.fn(),
      select: vi.fn(),
      setSelectionRange: vi.fn(),
    };
    const rejectOk = await copyReportAction(state, textarea2, { writeText: rejected });
    expect(rejectOk).toBe(false);
    expect(state.showManualSelectHint).toBe(true);
    expect(state.statusTone).toBe('warn');
    expect(state.statusMessage).not.toContain('скопирован');
    expect(textarea2.focus).toHaveBeenCalledTimes(1);
    expect(textarea2.select).toHaveBeenCalledTimes(1);
    expect(textarea2.setSelectionRange).toHaveBeenCalledWith(0, state.reportMarkdown.length);
  });

  it('isolates exceptions thrown by isActive, start, stop and toMarkdown', () => {
    const state = createInitialCapturePanelState();

    setGlobalHandle(makeHandle({ isActive: vi.fn(() => { throw new Error('boom-active'); }) }));
    expect(() => refreshCaptureState(state)).not.toThrow();
    expect(state.available).toBe(false);
    expect(state.statusTone).toBe('err');
    expect(state.statusMessage).toContain('boom-active');

    setGlobalHandle(makeHandle({ start: vi.fn(() => { throw new Error('boom-start'); }) }));
    expect(() => startCaptureAction(state)).not.toThrow();
    expect(state.statusTone).toBe('err');
    expect(state.statusMessage).toContain('boom-start');

    setGlobalHandle(makeHandle({ stop: vi.fn(() => { throw new Error('boom-stop'); }) }));
    expect(() => stopCaptureAction(state)).not.toThrow();
    expect(state.statusTone).toBe('err');
    expect(state.statusMessage).toContain('boom-stop');

    state.reportMarkdown = 'keep-existing';
    setGlobalHandle(makeHandle({ toMarkdown: vi.fn(() => { throw new Error('boom-md'); }) }));
    expect(() => generateMarkdownAction(state)).not.toThrow();
    expect(state.statusTone).toBe('err');
    expect(state.statusMessage).toContain('boom-md');
    expect(state.reportMarkdown).toBe('keep-existing');
  });

  it('renders read-only textarea, 44px touch targets, and design tokens via SSR', async () => {
    const render = compileSfcTemplate('./AdaptiveCapturePanel.vue');
    const state = createInitialCapturePanelState();
    state.available = true;
    state.isCapturing = true;
    state.reportMarkdown = '### ARC-137 Adaptive Transition Capture\nline-1';
    state.statusMessage = 'Готово';
    state.statusTone = 'ok';
    state.showManualSelectHint = true;

    const app = createSSRApp(
      defineComponent({
        setup() {
          return {
            state,
            statusToneClass: 'text-[var(--status-ok)]',
            ARC137_UNAVAILABLE_MESSAGE,
            onRefresh: () => {},
            onStart: () => {},
            onStop: () => {},
            onGenerate: () => {},
            onCopy: () => {},
          };
        },
        render,
      }),
    );
    const html = await renderToString(app);
    expect(html).toContain('readonly');
    expect(html).toContain('Старт захвата');
    expect(html).toContain('Стоп захвата');
    expect(html).toContain('Сформировать Markdown');
    expect(html).toContain('Копировать отчёт');
    expect(html).toContain('min-h-[44px]');
    expect(html).toContain('var(--arc-block)');
    expect(html).toContain('var(--accent)');
    expect(html).toContain('line-1');
    expect(html).toContain('удерживайте палец');
  });

  it('preserves terminal integration, mobile responsiveness, lifecycle safety and file constraints', () => {
    const panelPath = path.resolve(__dirname, './AdaptiveCapturePanel.vue');
    const overlayPath = path.resolve(__dirname, './ReactorTerminalOverlay.vue');
    const panelSrc = fs.readFileSync(panelPath, 'utf8');
    const overlaySrc = fs.readFileSync(overlayPath, 'utf8');

    expect(panelSrc.split('\n').length).toBeLessThanOrEqual(300);
    expect(panelSrc).toContain('import type { AdaptiveTransitionCaptureHandle }');
    expect(panelSrc).not.toMatch(/^\s*import\s+\{[^}]*\}\s+from\s+['"]\.\.\/reactor\//m);
    expect(panelSrc).not.toContain('onUnmounted');
    expect(panelSrc).not.toContain('setInterval');
    expect(panelSrc).not.toContain('setTimeout');
    expect(panelSrc).not.toContain('localStorage');
    expect(panelSrc).not.toContain('.reset(');
    expect(panelSrc).not.toContain('.getReport(');
    expect(panelSrc).not.toMatch(/#[0-9a-fA-F]{3,8}\b/);
    const buttonCount = (panelSrc.match(/min-h-\[44px\]/g) ?? []).length;
    expect(buttonCount).toBeGreaterThanOrEqual(5);

    expect(overlaySrc).toContain("activeTab = ref<'logs' | 'arc137'>('logs')");
    expect(overlaySrc).toContain('ARC-137');
    expect(overlaySrc).toContain('LOGS');
    expect(overlaySrc).toContain('v-show="activeTab === \'logs\'"');
    expect(overlaySrc).toContain('v-show="activeTab === \'arc137\'"');
    expect(overlaySrc).toContain('<AdaptiveCapturePanel');
    for (const filter of ['ALL', 'INFO', 'VOICE', 'EXEC', 'WARN', 'ERROR']) {
      expect(overlaySrc).toContain(`'${filter}'`);
    }
    for (const cls of ['inset-x-3', 'bottom-20', 'w-auto', 'max-h-[75vh]', 'overflow-x-hidden', 'sm:right-6', 'sm:bottom-24', 'sm:w-[440px]', 'sm:max-h-[60vh]']) {
      expect(overlaySrc).toContain(cls);
    }
    expect(overlaySrc).not.toContain('.stop(');
    expect(overlaySrc).not.toContain('.reset(');
  });
});
