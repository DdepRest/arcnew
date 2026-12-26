import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as VueRuntime from 'vue';
import { createSSRApp, defineComponent } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as ts from 'typescript';
import fs from 'fs';
import path from 'path';
import * as adaptiveCaptureReport from './adaptive-capture-report';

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
  const reqShim = (id: string) => {
    if (id === './adaptive-capture-report') return adaptiveCaptureReport;
    throw new Error(`Unexpected runtime require in AdaptiveCapturePanel.vue: ${id}`);
  };
  new Function('exports', 'module', 'require', transpiled.outputText)(modExports, moduleObj, reqShim);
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

function makeSample(overrides: Record<string, any> = {}) {
  return {
    sampleSeq: 1,
    nowMs: 1000,
    elapsedMs: 1000,
    fps: 59.84,
    frameIntervalP50Ms: 16.64,
    frameIntervalP95Ms: 24.36,
    frameIntervalSampleCount: 120,
    cpuUpdateMs: 1.234,
    cpuSubmitMs: 2.567,
    currentStep: 1,
    bottleneck: 'gpu-bound',
    activeReason: 'timerless_degrade',
    budgetTargetFps: 60,
    effectiveTargetFps: 60,
    intentionalThrottleReason: 'none',
    isDiagnosticActive: false,
    isBenchmarkModeActive: false,
    displayRefreshStatus: 'known',
    displayRefreshHz: 60.2,
    effectiveConfig: {
      dynamicPointLights: 'eco',
      renderScale: 0.85,
      shadowQuality: 'contact',
      msaaSamples: 4,
      effectiveFxaaEnabled: false,
    },
    matchesBaseConfig: false,
    ...overrides,
  };
}

function makeReport(samples: any[] = [], overrides: Record<string, any> = {}) {
  return {
    session: null,
    transitions: [],
    samples,
    transitionCount: 0,
    sampleCount: samples.length,
    droppedTransitions: 0,
    droppedSamples: 0,
    ...overrides,
  };
}

function splitMarkdownRow(line: string): string[] {
  const inner = line.replace(/^\|/, '').replace(/\|$/, '');
  const cells: string[] = [];
  let current = '';
  for (let i = 0; i < inner.length; i++) {
    const ch = inner[i];
    if (ch === '\\' && i + 1 < inner.length) {
      current += ch + inner[i + 1];
      i++;
    } else if (ch === '|') {
      cells.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  cells.push(current.trim());
  return cells;
}

function makeHandle(overrides: Partial<Record<'start' | 'stop' | 'isActive' | 'toMarkdown' | 'getReport' | 'reset', any>> = {}) {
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
    getReport: vi.fn(() => makeReport([makeSample()])),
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

    setGlobalHandle({
      start: () => ({ started: true }),
      stop: () => ({ stopped: true }),
      isActive: () => false,
      toMarkdown: () => '',
    });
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
    expect(handle.getReport).not.toHaveBeenCalled();

    generateMarkdownAction(state);
    expect(handle.toMarkdown).toHaveBeenCalledTimes(1);
    expect(handle.getReport).toHaveBeenCalledTimes(1);
    expect(handle.stop).not.toHaveBeenCalled();
    expect(handle.reset).not.toHaveBeenCalled();
    expect(state.isCapturing).toBe(true);
    expect(state.reportMarkdown).toContain(fullReport);
    expect(state.reportMarkdown).toContain('#### Runtime Samples');
    expect(state.statusTone).toBe('ok');
  });

  it('exports full sorted samples with tie-breakers, empty state, post-stop export, and 240-sample bound', () => {
    const samples = [
      makeSample({ sampleSeq: 3, elapsedMs: 3000, fps: 42.1, activeReason: 'third' }),
      makeSample({ sampleSeq: 2, elapsedMs: 2500, fps: 48.2, activeReason: 'tie-b' }),
      makeSample({ sampleSeq: 2, elapsedMs: 2000, fps: 49.0, activeReason: 'tie-a' }),
      makeSample({ sampleSeq: 1, elapsedMs: 1000.4, fps: 59.9, frameIntervalP95Ms: 21.7, cpuUpdateMs: 1.5, cpuSubmitMs: 3.125 }),
    ];
    const originalOrder = samples.map((s) => s.activeReason);
    const report = makeReport(samples, { sampleCount: 6, droppedSamples: 2 });
    const state = createInitialCapturePanelState();
    const handle = makeHandle({ getReport: vi.fn(() => report) });
    setGlobalHandle(handle);

    startCaptureAction(state);
    stopCaptureAction(state);
    expect(handle.getReport).not.toHaveBeenCalled();

    generateMarkdownAction(state);
    expect(samples.map((s) => s.activeReason)).toEqual(originalOrder);
    expect(state.reportMarkdown).toContain('#### Runtime Samples (4 retained / reported 6, dropped 2)');
    expect(state.reportMarkdown).toContain(
      '| # | t(ms) | Step | Bottleneck | FPS | P50 | P95 | N | CPU Upd | CPU Sub | Budget | Eff FPS | Reason | Throttle | Diag | Bench | Refresh | Lights/Scale/Shadow/MSAA/FXAA | Base |',
    );
    const rows = state.reportMarkdown.split('\n').filter((line: string) => /^\| \d+ \|/.test(line));
    expect(rows).toHaveLength(4);
    expect(rows[0]).toContain('| 1 | 1000 |');
    expect(rows[0]).toContain('| 59.9 | 16.6 | 21.7 | 120 | 1.50 | 3.13 | 60 | 60 |');
    expect(rows[1]).toContain('tie-a');
    expect(rows[2]).toContain('tie-b');
    expect(rows[3]).toContain('third');

    // Empty samples state
    handle.getReport.mockReturnValue(makeReport([], { sampleCount: 0, droppedSamples: 0 }));
    generateMarkdownAction(state);
    expect(state.reportMarkdown).toContain('### ARC-137 Adaptive Transition Capture\nfull-row-data');
    expect(state.reportMarkdown).toContain('#### Runtime Samples (0 retained / reported 0, dropped 0)\nNo runtime samples captured.');

    // Exactly 240 samples without truncation
    const full240 = Array.from({ length: 240 }, (_, i) =>
      makeSample({ sampleSeq: 240 - i, elapsedMs: (240 - i) * 1000 }),
    );
    handle.getReport.mockReturnValue(makeReport(full240, { sampleCount: 240, droppedSamples: 10 }));
    generateMarkdownAction(state);
    expect(state.reportMarkdown).toContain('#### Runtime Samples (240 retained / reported 240, dropped 10)');
    const rows240 = state.reportMarkdown.split('\n').filter((line: string) => /^\| \d+ \|/.test(line));
    expect(rows240).toHaveLength(240);
    const seqs = rows240.map((r: string) => Number(splitMarkdownRow(r)[0]));
    expect(seqs).toEqual(Array.from({ length: 240 }, (_, i) => i + 1));
  });

  it('escapes Markdown table characters and formats nullable/non-finite metrics safely', () => {
    const sample = makeSample({
      fps: null,
      frameIntervalP50Ms: Number.NaN,
      frameIntervalP95Ms: Number.POSITIVE_INFINITY,
      frameIntervalSampleCount: Number.NEGATIVE_INFINITY,
      cpuUpdateMs: null,
      cpuSubmitMs: Number.NaN,
      budgetTargetFps: null,
      effectiveTargetFps: Number.NaN,
      activeReason: 'a\\b|c\nd\r\ne',
      intentionalThrottleReason: 'focus|lost',
      displayRefreshStatus: 'unknown',
      displayRefreshHz: null,
      effectiveConfig: null,
      matchesBaseConfig: undefined,
    });
    const out = adaptiveCaptureReport.formatAdaptiveCaptureSamplesMarkdown(makeReport([sample]));
    const dataLine = out.split('\n')[3];
    const cells = splitMarkdownRow(dataLine);
    expect(cells).toHaveLength(19);
    expect(cells[4]).toBe('—');
    expect(cells[5]).toBe('—');
    expect(cells[6]).toBe('—');
    expect(cells[7]).toBe('—');
    expect(cells[8]).toBe('—');
    expect(cells[9]).toBe('—');
    expect(cells[10]).toBe('—');
    expect(cells[11]).toBe('—');
    expect(cells[12]).toBe('a\\\\b\\|c d e');
    expect(cells[13]).toBe('focus\\|lost');
    expect(cells[16]).toBe('unknown');
    expect(cells[17]).toBe('—');
    expect(cells[18]).toBe('—');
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

    setGlobalHandle(makeHandle({ getReport: vi.fn(() => { throw new Error('boom-report'); }) }));
    expect(() => generateMarkdownAction(state)).not.toThrow();
    expect(state.statusTone).toBe('err');
    expect(state.statusMessage).toContain('boom-report');
    expect(state.reportMarkdown).toBe('keep-existing');

    for (const bad of [
      null,
      { samples: 'bad', sampleCount: 0, droppedSamples: 0 },
      { samples: [], sampleCount: -1, droppedSamples: 0 },
      { samples: [], sampleCount: 1.5, droppedSamples: 0 },
      { samples: [], sampleCount: Number.NaN, droppedSamples: 0 },
      { samples: [], sampleCount: 0, droppedSamples: -2 },
      { samples: [], sampleCount: 0, droppedSamples: Number.POSITIVE_INFINITY },
    ]) {
      setGlobalHandle(makeHandle({ getReport: vi.fn(() => bad) }));
      expect(() => generateMarkdownAction(state)).not.toThrow();
      expect(state.statusTone).toBe('err');
      expect(state.reportMarkdown).toBe('keep-existing');
    }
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
    const formatterPath = path.resolve(__dirname, './adaptive-capture-report.ts');
    const overlayPath = path.resolve(__dirname, './ReactorTerminalOverlay.vue');
    const panelSrc = fs.readFileSync(panelPath, 'utf8');
    const formatterSrc = fs.readFileSync(formatterPath, 'utf8');
    const overlaySrc = fs.readFileSync(overlayPath, 'utf8');

    expect(panelSrc.split('\n').length).toBeLessThanOrEqual(300);
    expect(formatterSrc.split('\n').length).toBeLessThanOrEqual(150);
    expect(panelSrc).toContain('import type { AdaptiveTransitionCaptureHandle }');
    expect(panelSrc).not.toMatch(/^\s*import\s+\{[^}]*\}\s+from\s+['"]\.\.\/reactor\//m);
    expect(panelSrc).not.toContain('onUnmounted');
    expect(panelSrc).not.toContain('setInterval');
    expect(panelSrc).not.toContain('setTimeout');
    expect(panelSrc).not.toContain('localStorage');
    expect(panelSrc).not.toContain('.reset(');
    expect(panelSrc.match(/\.getReport\(/g) ?? []).toHaveLength(1);
    expect(formatterSrc).toContain('import type {');
    expect(formatterSrc).not.toMatch(/^\s*import\s+\{[^}]*\}\s+from\s+['"]\.\.\/reactor\//m);
    expect(formatterSrc).not.toContain('setInterval');
    expect(formatterSrc).not.toContain('setTimeout');
    expect(formatterSrc).not.toContain('localStorage');
    expect(formatterSrc).not.toContain('globalThis');
    expect(formatterSrc).not.toContain('ipcRenderer');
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
    for (const cls of ['inset-x-3', 'w-auto', 'overflow-x-hidden', 'sm:inset-x-auto', 'sm:right-6', 'sm:w-[440px]', 'z-40']) {
      expect(overlaySrc).toContain(cls);
    }
    expect(overlaySrc).toContain("const isMobileWorkspaceOverlay = computed(() => uiStore.activeTab !== 'core' && mobileWorkspace.value);");
    expect(overlaySrc).toContain("? 'calc(var(--arc-ws-bottom, var(--arc-safe-bottom, 0px)) + 12px)'");
    expect(overlaySrc).toContain(": 'calc(var(--arc-shell-bottom, var(--arc-safe-bottom, 0px)) + 80px)'");
    expect(overlaySrc).toContain("maxHeight: 'calc(var(--arc-shell-h, 100vh) - var(--arc-shell-top, 38px) - 96px)'");
    expect(overlaySrc).not.toContain('.stop(');
    expect(overlaySrc).not.toContain('.reset(');
  });
});
