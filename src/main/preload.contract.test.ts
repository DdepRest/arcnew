import { beforeAll, beforeEach, describe, expect, expectTypeOf, it, vi } from 'vitest';
import type { SystemInfo } from '../shared/types/ipc';
import type { AiProviderConfig, ArcPreloadApi, DialogMessageRecord, DialogSessionRecord, PreloadUnsubscribe, SkillRecord, UiToastSeverity } from '../shared/types/preload';
import { plain } from './preload-utils';

let exposedApi: ArcPreloadApi = {} as ArcPreloadApi;
const mockExposeInMainWorld = vi.fn((key: string, api: ArcPreloadApi) => {
  if (key === 'api') {
    exposedApi = api;
  }
});
const mockInvoke = vi.fn();
const mockSend = vi.fn();
const mockOn = vi.fn();
const mockRemoveListener = vi.fn();

vi.mock('electron', () => ({
  contextBridge: {
    exposeInMainWorld: (key: string, api: ArcPreloadApi) => mockExposeInMainWorld(key, api)
  },
  ipcRenderer: {
    invoke: (...args: unknown[]) => mockInvoke(...args),
    send: (...args: unknown[]) => mockSend(...args),
    on: (...args: unknown[]) => mockOn(...args),
    removeListener: (...args: unknown[]) => mockRemoveListener(...args)
  }
}));

const EXPECTED_API_KEYS: readonly (keyof ArcPreloadApi)[] = [
  'abortAiRequest',
  'addProcess',
  'aiCancelPrefill',
  'aiPrefillPartial',
  'aiRequest',
  'analyzeScreenVision',
  'analyzeVision',
  'approveLlmFallback',
  'audioDone',
  'cancelBuiltinDownload',
  'cancelBuiltinModelDownload',
  'cancelSttDownload',
  'cancelUpdateDownload',
  'cancelVoiceSetup',
  'checkBuiltinModel',
  'checkForUpdates',
  'checkOllamaOnline',
  'classifyCommand',
  'clearAudioCache',
  'clearCache',
  'clearLlmCache',
  'clipboard',
  'decisionCreate',
  'decisionGetAll',
  'decisionGetArtifacts',
  'decisionGetCoherenceHistory',
  'decisionGetPredictionNodes',
  'decisionUpdateStatus',
  'deleteAiProvider',
  'dialogAddMessage',
  'dialogBulkArchive',
  'dialogCreateSession',
  'dialogDeleteMessage',
  'dialogDeleteSession',
  'dialogExportSession',
  'dialogGenerateSummary',
  'dialogGetMessages',
  'dialogGetSession',
  'dialogGetTrashConfig',
  'dialogListSessions',
  'dialogMoveToTrash',
  'dialogPermanentDelete',
  'dialogRestoreFromTrash',
  'dialogRunTrashCleanup',
  'dialogSearch',
  'dialogSetTrashConfig',
  'dialogUpdateSession',
  'downloadBuiltinModel',
  'downloadSttModel',
  'downloadUpdate',
  'duckSystemAudio',
  'exportDataArchive',
  'exportDiagnostics',
  'filesList',
  'filesRead',
  'finishCalibration',
  'forceTier',
  'forceUnloadAiModel',
  'getActiveModelDownload',
  'getAdaptiveState',
  'getAiPrefillStats',
  'getAiProviders',
  'getAppVersion',
  'getAvailableModels',
  'getCacheStats',
  'getDbStatus',
  'getDisplayFrequency',
  'getLlmCacheStats',
  'getModulesStatus',
  'getMultimodalModel',
  'getQuarantinedAiProviders',
  'getStorageInfo',
  'getSttStatus',
  'getSystemInfo',
  'getSystemMetrics',
  'getTtsActiveEngine',
  'getTtsPresets',
  'getTtsServerStatus',
  'getTtsTier',
  'getUpdateState',
  'getVkConnectionStatus',
  'getVoiceSetupStatus',
  'initializeBuiltinModel',
  'installUpdateNow',
  'isWindowFocused',
  'launcherAddFolder',
  'launcherGetFolders',
  'launcherLaunch',
  'launcherRefreshIndex',
  'launcherRemoveFolder',
  'launcherSearch',
  'listFiles',
  'listSttModels',
  'loadPerfConfig',
  'logDialog',
  'macrosDelete',
  'macrosExecute',
  'macrosList',
  'macrosLoad',
  'macrosSave',
  'memoryClearAll',
  'memoryCreate',
  'memoryDelete',
  'memoryGetAll',
  'memoryGetByKey',
  'memoryGetStats',
  'memoryImport',
  'memorySearch',
  'memoryUpdate',
  'objectiveAddDependency',
  'objectiveAddOutcome',
  'objectiveApproveDraft',
  'objectiveApproveRoute',
  'objectiveCreate',
  'objectiveDeclineRoute',
  'objectiveDecompose',
  'objectiveDecomposeDraft',
  'objectiveEvaluateHealth',
  'objectiveGenerateRouteMap',
  'objectiveGetAll',
  'objectiveGetEntropyState',
  'objectiveGetGraph',
  'objectiveGetPendingDraft',
  'objectiveModifyRoute',
  'objectiveRollback',
  'objectiveSaveLayout',
  'objectiveSetAutoApprove',
  'objectiveUpdateOutcomeValue',
  'onAiChunk',
  'onAiModelLoading',
  'onAiRouteInfo',
  'onAiTextCorrected',
  'onAppLoadingProgress',
  'onAppModulesLoaded',
  'onAppToast',
  'onApprovalRequest',
  'onDisplayFrequencyChanged',
  'onFocusChanged',
  'onHfCooldownTick',
  'onLlmFallbackRequired',
  'onMediaLouder',
  'onMediaPause',
  'onMediaPlay',
  'onMediaQuieter',
  'onMediaVkConnectionStatus',
  'onMediaVkStatus',
  'onMediaVolume',
  'onModelDownloadProgress',
  'onPlayAudio',
  'onPlayAudioStop',
  'onRollbackProgress',
  'onShowToast',
  'onSttDownloadProgress',
  'onSttEngineReady',
  'onSttFallback',
  'onSttFinal',
  'onSttModelDownloadProgress',
  'onSttModelsUpdated',
  'onSttPartial',
  'onSttReady',
  'onTasksChanged',
  'onTranscriptionChunk',
  'onTranscriptionDownloadProgress',
  'onTtsEngineChanged',
  'onTtsMeta',
  'onUiNavigate',
  'onUiStopAudio',
  'onUiTimerAction',
  'onUpdateStatus',
  'onVoiceSetupProgress',
  'onWake',
  'openDataFolder',
  'pauseVoiceSetup',
  'qaAnalyzeRun',
  'qaBindWorkspace',
  'qaCancelRun',
  'qaGeneratePlan',
  'qaGetHostStatus',
  'qaGetRun',
  'qaListRuns',
  'qaListScenarios',
  'qaPromoteScenario',
  'qaStartHost',
  'qaStartRun',
  'qaStopHost',
  'qaSubscribeToEvents',
  'quitApp',
  'rejectLlmFallback',
  'reloadStt',
  'reloadTtsDictionaries',
  'resetAiProviderHealth',
  'resetCalibration',
  'resetHfCooldown',
  'resetSttBuffer',
  'resetSystem',
  'respondApproval',
  'restartTtsServer',
  'saveAiProvider',
  'savePerfConfig',
  'scanFreeLlm',
  'setEcoState',
  'setSttEngine',
  'setTtsPolicy',
  'setTtsProvider',
  'setVoiceBusy',
  'setVoiceSetupMode',
  'settingsGetKey',
  'settingsIsSafeStorageAvailable',
  'settingsSetKey',
  'showToast',
  'skillsAddTrigger',
  'skillsClone',
  'skillsCreate',
  'skillsList',
  'skillsRemoveTrigger',
  'skillsReset',
  'skillsToggle',
  'skillsUpdateTriggers',
  'speak',
  'startCalibration',
  'startListening',
  'startVoiceSetup',
  'stopListening',
  'stopSpeak',
  'streamAudioChunk',
  'streamAudioEnd',
  'switchSttModel',
  'tasksAiDecompose',
  'tasksBatchUpsert',
  'tasksClearAll',
  'tasksComplete',
  'tasksCreate',
  'tasksDelete',
  'tasksList',
  'tasksSaveAll',
  'tasksUpsert',
  'testAiConnection',
  'testBuiltinModel',
  'toggleFocus',
  'toolsExecute',
  'toolsList',
  'transcriptionCancel',
  'transcriptionCheckModel',
  'transcriptionDownloadModel',
  'transcriptionSendAudioChunk',
  'transcriptionTranscribeGemini',
  'transcriptionTranscribeWhisper',
  'transcriptionTranscribeWhisperChunked',
  'vkControl',
  'windowClose',
  'windowMaximize',
  'windowMinimize',
  'writeClipboard'
] as const;

describe('Preload Bridge Public Contract & Modular Composition (ARC-077.3)', () => {
  beforeAll(async () => {
    vi.clearAllMocks();
    await import('./preload');
  });

  beforeEach(() => {
    mockInvoke.mockReset();
    mockSend.mockReset();
    mockOn.mockReset();
    mockRemoveListener.mockReset();
  });

  it('calls contextBridge.exposeInMainWorld("api", api) exactly once', () => {
    expect(mockExposeInMainWorld).toHaveBeenCalledTimes(1);
    expect(mockExposeInMainWorld).toHaveBeenCalledWith('api', expect.any(Object));
  });

  it('exposes the exact 253-property public API surface (209 regular incl. 13 qa*, 43 on*, 1 nested clipboard)', () => {
    const actualKeys = Object.keys(exposedApi).sort();
    expect(actualKeys).toHaveLength(253);
    expect(actualKeys).toEqual([...EXPECTED_API_KEYS]);

    expect(typeof exposedApi.clipboard).toBe('object');
    expect(exposedApi.clipboard).not.toBeNull();
    expect(typeof exposedApi.clipboard.writeText).toBe('function');

    const nonClipboardKeys = actualKeys.filter((k) => k !== 'clipboard');
    expect(nonClipboardKeys).toHaveLength(252);
    for (const key of nonClipboardKeys) {
      expect(typeof (exposedApi as unknown as Record<string, unknown>)[key]).toBe('function');
    }

    const onMethods = actualKeys.filter((k) => /^on[A-Z]/.test(k));
    expect(onMethods).toHaveLength(43);

    // Ensure the 3 stale declarations are absent from runtime
    expect('onAiModelTelemetry' in exposedApi).toBe(false);
    expect('onAiModelUnloaded' in exposedApi).toBe(false);
    expect('onAiOomWarning' in exposedApi).toBe(false);
  });

  it('does not leak raw Electron primitives at top level', () => {
    const rawElectronKeys = [
      'ipcRenderer',
      'contextBridge',
      'on',
      'once',
      'send',
      'invoke',
      'removeListener'
    ];
    for (const key of rawElectronKeys) {
      expect(key in exposedApi).toBe(false);
    }
  });

  it('ensures all 43 on* methods strip the raw Electron event, forward payloads, and remove the exact listener on unsubscribe', () => {
    const onMethods = Object.keys(exposedApi)
      .filter((k) => /^on[A-Z]/.test(k))
      .sort();
    expect(onMethods).toHaveLength(43);

    const zeroArgMethods = new Set([
      'onAppModulesLoaded',
      'onMediaPause',
      'onPlayAudioStop',
      'onUiStopAudio',
      'onWake'
    ]);

    for (const methodName of onMethods) {
      mockOn.mockClear();
      mockRemoveListener.mockClear();

      const callback = vi.fn();
      const unsubscribe = (exposedApi as Record<string, any>)[methodName](callback);

      expect(typeof unsubscribe).toBe('function');
      expect(unsubscribe).not.toHaveProperty('invoke');
      expect(unsubscribe).not.toHaveProperty('send');

      expect(mockOn).toHaveBeenCalledTimes(1);
      const [channel, registeredListener] = mockOn.mock.calls[0];
      expect(typeof channel).toBe('string');
      expect(typeof registeredListener).toBe('function');

      const fakeIpcEvent = { senderId: 99, __rawElectronEvent: true };
      const samplePayload =
        methodName === 'onUiNavigate'
          ? { tab: 'chat' }
          : methodName === 'onUiTimerAction'
            ? { action: 'start', minutes: 25 }
            : { sample: methodName };

      registeredListener(fakeIpcEvent, samplePayload);

      expect(callback).toHaveBeenCalledTimes(1);
      for (const arg of callback.mock.calls[0]) {
        expect(arg).not.toBe(fakeIpcEvent);
      }

      if (methodName === 'onUiNavigate') {
        expect(callback).toHaveBeenCalledWith('chat');
      } else if (methodName === 'onUiTimerAction') {
        expect(callback).toHaveBeenCalledWith('start', 25);
      } else if (zeroArgMethods.has(methodName)) {
        expect(callback.mock.calls[0]).toHaveLength(0);
      } else {
        expect(callback).toHaveBeenCalledWith(samplePayload);
      }

      unsubscribe();
      expect(mockRemoveListener).toHaveBeenCalledWith(channel, registeredListener);
    }
  });

  it('specifically verifies onWake contract with zero-payload emission', () => {
    const callback = vi.fn();
    const unsubscribe = exposedApi.onWake(callback);

    expect(typeof unsubscribe).toBe('function');
    expect(mockOn).toHaveBeenCalledWith('voice:wake', expect.any(Function));

    const [, registeredListener] = mockOn.mock.calls[0];
    const fakeIpcEvent = { sender: 'main' };
    registeredListener(fakeIpcEvent);

    expect(callback).toHaveBeenCalledTimes(1);
    expect(callback.mock.calls[0]).toHaveLength(0);

    unsubscribe();
    expect(mockRemoveListener).toHaveBeenCalledWith('voice:wake', registeredListener);
  });

  it('verifies plain() JSON serialization helper behavior including nested BigInt and circular references', () => {
    expect(plain('arc')).toBe('arc');
    expect(plain(42)).toBe(42);
    expect(plain(true)).toBe(true);
    expect(plain(null)).toBeNull();
    expect(plain(undefined)).toBeUndefined();

    const inputObj = {
      id: 1,
      nested: [1, 2],
      fn: () => 'ignored',
      undef: undefined
    };
    const serialized = plain(inputObj);
    expect(serialized).toEqual({ id: 1, nested: [1, 2] });
    expect(serialized).not.toBe(inputObj);
    expect('fn' in serialized).toBe(false);
    expect('undef' in serialized).toBe(false);

    // Circular reference throws in JSON.stringify and returns original reference
    const circular: Record<string, unknown> = { name: 'loop' };
    circular.self = circular;
    expect(plain(circular)).toBe(circular);

    // Object with nested BigInt throws in JSON.stringify and returns original reference
    const objWithBigInt = { value: 1n };
    expect(plain(objWithBigInt)).toBe(objWithBigInt);
  });

  it('verifies all 14 plain() callsites serialize their payload before invoking ipcRenderer.invoke', () => {
    const callsiteCases: Array<{
      name: string;
      run: () => void;
      channel: string;
      extractSerializedArg: (args: unknown[]) => unknown;
    }> = [
      {
        name: 'dialogSearch',
        run: () =>
          exposedApi.dialogSearch('q', 10, {
            archived: true,
            fn: (() => {}) as unknown as boolean
          } as any),
        channel: 'dialog:search',
        extractSerializedArg: (args) => args[3]
      },
      {
        name: 'dialogBulkArchive',
        run: () => exposedApi.dialogBulkArchive([1, 2], true),
        channel: 'dialog:bulk-archive',
        extractSerializedArg: (args) => args[1]
      },
      {
        name: 'dialogMoveToTrash',
        run: () => exposedApi.dialogMoveToTrash([3, 4]),
        channel: 'dialog:move-to-trash',
        extractSerializedArg: (args) => args[1]
      },
      {
        name: 'dialogRestoreFromTrash',
        run: () => exposedApi.dialogRestoreFromTrash([5, 6]),
        channel: 'dialog:restore-from-trash',
        extractSerializedArg: (args) => args[1]
      },
      {
        name: 'dialogPermanentDelete',
        run: () => exposedApi.dialogPermanentDelete([7, 8]),
        channel: 'dialog:permanent-delete',
        extractSerializedArg: (args) => args[1]
      },
      {
        name: 'dialogListSessions',
        run: () =>
          exposedApi.dialogListSessions(20, 0, {
            trash: false,
            fn: () => {}
          } as any),
        channel: 'dialog:list-sessions',
        extractSerializedArg: (args) => args[3]
      },
      {
        name: 'dialogAddMessage',
        run: () =>
          exposedApi.dialogAddMessage(1, 'user', 'hi', {
            tag: 'ok',
            fn: () => {}
          }),
        channel: 'dialog:add-message',
        extractSerializedArg: (args) => args[4]
      },
      {
        name: 'dialogUpdateSession',
        run: () =>
          exposedApi.dialogUpdateSession(1, {
            name: 'updated',
            fn: () => {}
          }),
        channel: 'dialog:update-session',
        extractSerializedArg: (args) => args[2]
      },
      {
        name: 'exportDiagnostics',
        run: () =>
          exposedApi.exportDiagnostics({
            includeLogs: true,
            fn: () => {}
          }),
        channel: 'system:export-diagnostics',
        extractSerializedArg: (args) => args[1]
      },
      {
        name: 'speak',
        run: () =>
          exposedApi.speak(
            'Привет',
            'neutral',
            1.0,
            1.0,
            'http://localhost:8020',
            48000,
            true,
            true,
            'xenia',
            false,
            true,
            'q-1'
          ),
        channel: 'voice:speak',
        extractSerializedArg: (args) => args[1]
      },
      {
        name: 'aiRequest',
        run: () =>
          exposedApi.aiRequest('prompt', [{ role: 'user' }], 'req-1', {
            temperature: 0.3,
            fn: () => {}
          }),
        channel: 'ai:request',
        extractSerializedArg: (args) => args[1]
      },
      {
        name: 'aiPrefillPartial',
        run: () =>
          exposedApi.aiPrefillPartial({
            partialText: 'hel',
            settings: { fn: () => {} }
          }),
        channel: 'ai:prefill-partial',
        extractSerializedArg: (args) => args[1]
      },
      {
        name: 'analyzeVision',
        run: () =>
          exposedApi.analyzeVision({
            prompt: 'describe',
            fn: (() => {}) as any
          } as any),
        channel: 'ai:analyze-vision',
        extractSerializedArg: (args) => args[1]
      },
      {
        name: 'memoryImport',
        run: () =>
          exposedApi.memoryImport([
            { key: 'k1', value: 'v1', fn: () => {} }
          ]),
        channel: 'memory:import',
        extractSerializedArg: (args) => args[1]
      }
    ];

    expect(callsiteCases).toHaveLength(14);

    for (const tc of callsiteCases) {
      mockInvoke.mockClear();
      tc.run();
      expect(mockInvoke, `${tc.name} did not invoke ipcRenderer.invoke`).toHaveBeenCalledTimes(1);
      const callArgs = mockInvoke.mock.calls[0];
      expect(callArgs[0]).toBe(tc.channel);
      const serializedArg = tc.extractSerializedArg(callArgs);
      expect(serializedArg).toBeDefined();
      expect(JSON.stringify(serializedArg)).toBeDefined();
      if (typeof serializedArg === 'object' && serializedArg !== null && !Array.isArray(serializedArg)) {
        expect('fn' in (serializedArg as Record<string, unknown>)).toBe(false);
      }
    }

    // Verify exportDiagnostics(undefined) passes undefined unchanged
    mockInvoke.mockClear();
    exposedApi.exportDiagnostics(undefined);
    expect(mockInvoke).toHaveBeenCalledWith('system:export-diagnostics', undefined);
  });

  it('supports "warning" severity on showToast and onShowToast (ui:show-toast)', () => {
    exposedApi.showToast('Security warning', 'warning', 5000);
    expect(mockInvoke).toHaveBeenCalledWith('ui:show-toast', {
      message: 'Security warning',
      type: 'warning',
      duration: 5000
    });

    const toastCallback = vi.fn();
    const unsubscribe = exposedApi.onShowToast(toastCallback);
    const [, registeredListener] = mockOn.mock.calls[0];

    const fakeEvent = { senderId: 1 };
    const warningPayload = {
      message: 'Security warning',
      type: 'warning' as const,
      duration: 5000
    };
    registeredListener(fakeEvent, warningPayload);

    expect(toastCallback).toHaveBeenCalledTimes(1);
    expect(toastCallback).toHaveBeenCalledWith(warningPayload);
    unsubscribe();
    expect(mockRemoveListener).toHaveBeenCalledWith('ui:show-toast', registeredListener);
  });

  it('verifies respondApproval handles both parameter forms and rejects invalid payloads locally', async () => {
    mockInvoke.mockResolvedValue({ success: true });

    await exposedApi.respondApproval('req-101', true);
    expect(mockInvoke).toHaveBeenCalledWith('ui:approval-response', {
      id: 'req-101',
      approved: true
    });

    mockInvoke.mockClear();
    await exposedApi.respondApproval({ id: 'req-102', approved: false });
    expect(mockInvoke).toHaveBeenCalledWith('ui:approval-response', {
      id: 'req-102',
      approved: false
    });

    mockInvoke.mockClear();
    const invalidResult = await exposedApi.respondApproval('   ', true);
    expect(invalidResult).toEqual({ success: false, error: 'INVALID_PAYLOAD' });
    expect(mockInvoke).not.toHaveBeenCalled();
  });

  it('enforces compile-time TypeScript contract parity for restored ARC-077.3 catalog signatures', () => {
    // Dialog domain
    expectTypeOf(exposedApi.dialogAddMessage).toEqualTypeOf<
      (
        sessionId: number,
        role: string,
        content: string,
        metadata?: Record<string, unknown> | string | null
      ) => Promise<DialogMessageRecord>
    >();
    expectTypeOf(exposedApi.dialogUpdateSession).toEqualTypeOf<
      (
        id: number,
        data: Partial<DialogSessionRecord> & Record<string, unknown>
      ) => Promise<boolean | { success: boolean }>
    >();
    expectTypeOf(exposedApi.dialogDeleteSession).toEqualTypeOf<
      (id: number) => Promise<boolean | { success: boolean }>
    >();
    expectTypeOf(exposedApi.dialogDeleteMessage).toEqualTypeOf<
      (id: number) => Promise<boolean | { success: boolean }>
    >();
    expectTypeOf(exposedApi.dialogGenerateSummary).toEqualTypeOf<
      (
        sessionId: number
      ) => Promise<string | { success: boolean; summary?: string; error?: string }>
    >();

    // System & Tasks/Files domains
    expectTypeOf(exposedApi.getSystemInfo).toEqualTypeOf<
      () => Promise<SystemInfo & { distro?: string; cpu?: string; usedMemory?: number }>
    >();
    expectTypeOf(exposedApi.exportDiagnostics).toEqualTypeOf<
      (options?: Record<string, unknown>) => Promise<{ success: boolean; filePath?: string; canceled?: boolean; error?: string }>
    >();
    expectTypeOf(exposedApi.showToast).toEqualTypeOf<
      (
        message: string,
        type?: UiToastSeverity,
        duration?: number
      ) => Promise<{ success: boolean }>
    >();
    expectTypeOf(exposedApi.tasksList).toEqualTypeOf<
      () => Promise<Array<Record<string, unknown>>>
    >();
    expectTypeOf(exposedApi.tasksSaveAll).toEqualTypeOf<
      (tasks: Array<Record<string, unknown>>) => Promise<boolean>
    >();
    expectTypeOf(exposedApi.tasksCreate).toEqualTypeOf<
      (data: Record<string, unknown>) => Promise<Record<string, unknown> | null>
    >();
    expectTypeOf(exposedApi.tasksDelete).toEqualTypeOf<
      (id: string) => Promise<boolean | { success: boolean; id?: string; error?: string }>
    >();
    expectTypeOf(exposedApi.tasksUpsert).toEqualTypeOf<
      (
        task: Record<string, unknown>
      ) => Promise<{ success: boolean; task?: Record<string, unknown>; error?: string }>
    >();
    expectTypeOf(exposedApi.tasksBatchUpsert).toEqualTypeOf<
      (
        tasks: Array<Record<string, unknown>>,
        source?: 'renderer' | 'ai_tool' | 'system'
      ) => Promise<{
        success: boolean;
        tasks: Array<Record<string, unknown>>;
        failed: unknown[];
        error?: string;
      }>
    >();

    // TTS, Voice/STT & Transcription domains
    expectTypeOf(exposedApi.restartTtsServer).toEqualTypeOf<() => Promise<void>>();
    expectTypeOf(exposedApi.reloadTtsDictionaries).toEqualTypeOf<
      () => Promise<{ success: boolean; data?: Record<string, unknown>; error?: string }>
    >();
    expectTypeOf(exposedApi.getTtsPresets).toEqualTypeOf<
      () => Promise<Array<Record<string, unknown>>>
    >();
    expectTypeOf(exposedApi.onWake).toEqualTypeOf<(callback: () => void) => PreloadUnsubscribe>();
    expectTypeOf(exposedApi.getCacheStats).toEqualTypeOf<
      () => Promise<{
        entries: number;
        sizeBytes: number;
        hits: number;
        misses: number;
        evictions: number;
      }>
    >();
    expectTypeOf(exposedApi.finishCalibration).toEqualTypeOf<
      (audioBuffer: unknown) => Promise<{ ok?: boolean; success?: boolean }>
    >();
    expectTypeOf(exposedApi.transcriptionTranscribeWhisper).toEqualTypeOf<
      (
        modelName: string,
        samples: Float32Array,
        device?: string
      ) => Promise<{ success: boolean; result?: unknown; error?: string }>
    >();

    // AI, Memory/Skills & Objectives domains
    expectTypeOf(exposedApi.aiRequest).toEqualTypeOf<
      (
        text: string,
        context: unknown[],
        reqId: string,
        settings?: Record<string, unknown>
      ) => Promise<string | { success: boolean; error?: string }>
    >();
    expectTypeOf(exposedApi.aiPrefillPartial).toEqualTypeOf<
      (payload: {
        partialText: string;
        context?: unknown[];
        settings?: Record<string, unknown>;
        utteranceId?: string;
      }) => Promise<unknown>
    >();
    expectTypeOf(exposedApi.getAiPrefillStats).toEqualTypeOf<
      () => Promise<Record<string, unknown>>
    >();
    expectTypeOf(exposedApi.clearLlmCache).toEqualTypeOf<
      () => Promise<{ deleted?: number } | void>
    >();
    expectTypeOf(exposedApi.getAiProviders).toEqualTypeOf<() => Promise<AiProviderConfig[]>>();
    expectTypeOf(exposedApi.saveAiProvider).toEqualTypeOf<
      (
        provider: AiProviderConfig
      ) => Promise<{ success: boolean; storageMode?: string; error?: string }>
    >();
    expectTypeOf(exposedApi.skillsList).toEqualTypeOf<() => Promise<SkillRecord[]>>();
    expectTypeOf(exposedApi.macrosSave).toEqualTypeOf<
      (
        id: string,
        data: Record<string, unknown>
      ) => Promise<boolean | { success: boolean; error?: string }>
    >();
    expectTypeOf(exposedApi.macrosLoad).toEqualTypeOf<
      (id: string) => Promise<({ name?: string; description?: string } & Record<string, unknown>) | null>
    >();
    expectTypeOf(exposedApi.objectiveDecompose).toEqualTypeOf<
      (data: {
        objectiveId: string;
        taskDescriptionText: string;
      }) => Promise<{ success: boolean; draft: unknown }>
    >();
    expectTypeOf(exposedApi.objectiveDecomposeDraft).toEqualTypeOf<
      (data: { objectiveId: string; taskDescriptionText?: string }) => Promise<unknown>
    >();
    expectTypeOf(exposedApi.objectiveGenerateRouteMap).toEqualTypeOf<
      (objectiveId: string) => Promise<unknown>
    >();
    expectTypeOf(exposedApi.objectiveSaveLayout).toEqualTypeOf<
      (data: { objectiveId: string; layout: unknown }) => Promise<boolean>
    >();
  });
});
