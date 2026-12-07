import path from 'path';
import fs from 'fs';
import type { LlamaModel, LlamaContext, LlamaChatSession } from 'node-llama-cpp';
import { ToolDispatcher } from './tools/tool-dispatcher';
import { getToolsPrompt } from './llm/tools-utils';
import { DownloadProgressCallback } from './built-in-llm.types';
import {
  getBuiltinModelEstimatedSizeBytes,
  getBuiltinModelsDir,
  sanitizeBuiltinModelName,
  waitForBuiltinFileUnlock,
} from './llm/builtin-llm-models.util';
import { BuiltinLlmDownloader } from './llm/builtin-llm-downloader';
import {
  buildBuiltinDefaultSystemPrompt,
  buildBuiltinSessionSwitchPrompt,
  mapBuiltinDialogHistory,
} from './llm/builtin-llm-text.util';
import {
  broadcastBuiltinEvent,
  checkBuiltinMemoryAndWarnOom,
  cleanupTruncatedBuiltinFile,
  disposeBuiltinLlamaHandles,
  disposeBuiltinSessionAndSequence,
  loadBuiltinLlamaWithCpuFallback,
  sendBuiltinTelemetry,
  summarizeOrTrimBuiltinContext,
} from './llm/builtin-llm-runtime.util';
import {
  BuiltinPrefillHost,
  runBuiltinCancelPrefill,
  runBuiltinPrefillPartial,
  syncBuiltinSessionHistory,
} from './llm/builtin-llm-prefill';
import {
  ensureBuiltinModelReadyForGenerate,
  runBuiltinIsolatedSingleTurn,
  runBuiltinStreamPrompt,
  runBuiltinTestInferencePrompt,
} from './llm/builtin-llm-generate.util';

export class BuiltInLlmService implements BuiltinPrefillHost {
  private static instance: BuiltInLlmService | null = null;
  private llama: any = null;
  public model: LlamaModel | null = null;
  private context: LlamaContext | null = null;
  public session: LlamaChatSession | null = null;
  public isLoaded = false;
  public currentModelName = '';
  private idleTimer: NodeJS.Timeout | null = null;
  public isGenerating = false;
  private telemetryInterval: NodeJS.Timeout | null = null;
  private activeSessionId: number | null = null;
  private isVoiceBusy = false;
  private voiceIdleResolvers: Array<() => void> = [];
  private downloader = new BuiltinLlmDownloader();

  public prefillActive = false;
  public prefillUserTokens: number[] = [];
  public prefillBaseHistoryTokenIndex = 0;
  public prefillUserStartTokenIndex = -1;
  public lastSyncedHistorySignature = '';
  public activePrefillAbortController: AbortController | null = null;

  private constructor() {}

  public static getInstance(): BuiltInLlmService {
    if (!BuiltInLlmService.instance) {
      BuiltInLlmService.instance = new BuiltInLlmService();
    }
    return BuiltInLlmService.instance;
  }

  public clearModelCache(modelName?: string): void {
    this.downloader.clearModelCache(modelName);
  }

  public setVoiceBusy(busy: boolean) {
    if (this.isVoiceBusy === busy) return;
    this.isVoiceBusy = busy;
    if (busy) {
      console.log('[BuiltIn-LLM] Voice activity detected: pausing background download stream.');
    } else {
      console.log('[BuiltIn-LLM] Voice activity ended: resuming background download stream.');
      const resolvers = [...this.voiceIdleResolvers];
      this.voiceIdleResolvers = [];
      resolvers.forEach((r) => r());
    }
  }

  public async waitIfVoiceBusy(): Promise<void> {
    if (!this.isVoiceBusy) return;
    return new Promise<void>((resolve) => {
      this.voiceIdleResolvers.push(resolve);
    });
  }

  public resetIdleTimer(settings?: any) {
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    const minutes = settings?.llmAutoUnloadMinutes ?? 10;
    if (minutes > 0) {
      this.idleTimer = setTimeout(() => {
        this.autoUnload();
      }, minutes * 60 * 1000);
    }
  }

  private async autoUnload() {
    if (this.isGenerating) {
      console.log('[BuiltIn-LLM] Auto-unload postponed because generation is in progress.');
      this.idleTimer = setTimeout(() => this.autoUnload(), 60 * 1000);
      return;
    }
    console.log('[BuiltIn-LLM] Auto-unload timer triggered due to inactivity.');
    await this.disposeAll();
    broadcastBuiltinEvent('ai:model-unloaded');
  }

  private startTelemetry() {
    if (this.telemetryInterval) clearInterval(this.telemetryInterval);
    this.telemetryInterval = setInterval(() => {
      sendBuiltinTelemetry({
        isLoaded: this.isLoaded,
        currentModelName: this.currentModelName,
        session: this.session,
        context: this.context,
        llama: this.llama,
      });
    }, 2000);
  }

  private stopTelemetry() {
    if (this.telemetryInterval) {
      clearInterval(this.telemetryInterval);
      this.telemetryInterval = null;
    }
  }

  public async isModelDownloaded(modelName?: string): Promise<boolean> {
    return this.downloader.isModelDownloaded(modelName);
  }

  public getModelEstimatedSizeBytes(modelName?: string): number {
    return getBuiltinModelEstimatedSizeBytes(modelName);
  }

  public getActiveDownloadState() {
    return this.downloader.getActiveDownloadState();
  }

  public async downloadModel(
    modelName: string,
    onProgress: DownloadProgressCallback,
    force: boolean = false
  ): Promise<void> {
    return this.downloader.downloadModel(
      modelName,
      onProgress,
      force,
      { isVoiceBusy: () => this.isVoiceBusy, waitIfVoiceBusy: () => this.waitIfVoiceBusy() },
      (target) => this.isModelDownloaded(target)
    );
  }

  public cancelDownload(): void {
    this.downloader.cancelDownload();
  }

  public async disposeAll(): Promise<void> {
    console.log('[BuiltIn-LLM] Disposing all resources...');
    this.stopTelemetry();
    if (this.idleTimer) {
      clearTimeout(this.idleTimer);
      this.idleTimer = null;
    }
    await disposeBuiltinLlamaHandles({
      session: this.session,
      context: this.context,
      model: this.model,
      llama: this.llama,
      includeLlama: true,
    });
    this.session = null;
    this.context = null;
    this.model = null;
    this.llama = null;
    this.isLoaded = false;
    this.currentModelName = '';
    console.log('[BuiltIn-LLM] All resources disposed.');
  }

  public async initialize(modelName?: string, settings?: any): Promise<boolean> {
    const targetModel = sanitizeBuiltinModelName(modelName);

    if (this.isLoaded && this.currentModelName === targetModel && this.session) {
      this.resetIdleTimer(settings);
      return true;
    }

    const modelPath = path.join(getBuiltinModelsDir(), targetModel);
    if (!fs.existsSync(modelPath)) {
      console.warn(`[BuiltIn-LLM] Model file not found at ${modelPath}`);
      return false;
    }

    if (!checkBuiltinMemoryAndWarnOom(modelPath, targetModel, settings)) {
      return false;
    }

    await waitForBuiltinFileUnlock(modelPath, 15, true);

    try {
      console.log(`[BuiltIn-LLM] Initializing node-llama-cpp with model ${targetModel}...`);
      broadcastBuiltinEvent('ai:model-loading', { modelName: targetModel, status: 'loading' });

      const { LlamaChatSession } = await import('node-llama-cpp');
      await disposeBuiltinLlamaHandles({ session: this.session, context: this.context, model: this.model });
      this.session = null;
      this.context = null;
      this.model = null;

      const loaded = await loadBuiltinLlamaWithCpuFallback(this.llama, modelPath, settings);
      this.llama = loaded.llama;
      this.model = loaded.model;
      this.context = loaded.context;

      const toolDefs = ToolDispatcher.getInstance().getToolDefinitions();
      this.session = new LlamaChatSession({
        contextSequence: this.context.getSequence(),
        systemPrompt: buildBuiltinDefaultSystemPrompt(getToolsPrompt(toolDefs)),
        autoDisposeSequence: false,
      });

      if (settings?.sessionId) {
        this.activeSessionId = settings.sessionId;
      }

      this.isLoaded = true;
      this.currentModelName = targetModel;
      this.resetIdleTimer(settings);
      this.startTelemetry();
      broadcastBuiltinEvent('ai:model-loading', { modelName: targetModel, status: 'ready' });
      console.log(`[BuiltIn-LLM] Model ${targetModel} loaded successfully!`);
      return true;
    } catch (e: any) {
      console.error(`[BuiltIn-LLM] Failed to initialize node-llama-cpp with model ${targetModel}:`, e);
      broadcastBuiltinEvent('ai:model-loading', { modelName: targetModel, status: 'error' });
      this.isLoaded = false;
      this.currentModelName = '';
      cleanupTruncatedBuiltinFile(modelPath, targetModel);
      throw e;
    }
  }

  public async generate(
    text: string,
    history: any[],
    modelName: string,
    settings: any,
    callback: (chunk: string, done: boolean) => void
  ): Promise<void> {
    this.isGenerating = true;
    try {
      this.resetIdleTimer(settings);
      const targetModel = modelName || 'LFM2.5-2.6B-Q4_K_M.gguf';
      if (!(await ensureBuiltinModelReadyForGenerate(this, targetModel, settings, callback))) return;

      const incomingSessionId = settings?.sessionId || null;
      if (incomingSessionId && this.activeSessionId !== incomingSessionId) {
        console.log(`[BuiltIn-LLM] Session switch detected (${this.activeSessionId} -> ${incomingSessionId}). Resetting context sequence...`);
        await disposeBuiltinSessionAndSequence(this.session);
        this.session = null;
        if (this.context) {
          const { LlamaChatSession } = await import('node-llama-cpp');
          this.session = new LlamaChatSession({
            contextSequence: this.context.getSequence(),
            systemPrompt: buildBuiltinSessionSwitchPrompt(settings?.systemPrompt),
            autoDisposeSequence: false,
          });
        }
        this.activeSessionId = incomingSessionId;
      }

      if (!this.session) throw new Error('Chat session is not initialized.');

      const mappedHistory = mapBuiltinDialogHistory(history, text);
      if (await summarizeOrTrimBuiltinContext(this.context, this.session, mappedHistory, settings, callback)) {
        this.prefillActive = false;
      }

      syncBuiltinSessionHistory(this, mappedHistory);
      await runBuiltinStreamPrompt(this.session, text, callback);
    } catch (err: any) {
      console.error('[BuiltIn-LLM] Generation error:', err);
      throw err;
    } finally {
      this.isGenerating = false;
      this.prefillActive = false;
      this.prefillUserTokens = [];
      this.prefillUserStartTokenIndex = -1;
      this.resetIdleTimer(settings);
    }
  }

  public async prefillPartial(stableText: string, history: any[] = [], modelName?: string, settings?: any) {
    return runBuiltinPrefillPartial(this, stableText, history, modelName, settings);
  }

  public getPrefillState() {
    return {
      active: this.prefillActive,
      userTokens: [...this.prefillUserTokens],
      baseHistoryTokenIndex: this.prefillBaseHistoryTokenIndex,
    };
  }

  public async cancelPrefill(_reason: string = 'cancelled'): Promise<void> {
    return runBuiltinCancelPrefill(this);
  }

  public async generateSingleTurn(prompt: string, systemPrompt: string, modelName: string): Promise<string> {
    const targetModel = modelName || 'LFM2.5-2.6B-Q4_K_M.gguf';
    if (!(await this.isModelDownloaded(targetModel))) {
      console.warn(`[BuiltIn-LLM SingleTurn] Model ${targetModel} missing. Returning prompt as fallback.`);
      return prompt;
    }
    if (!this.isLoaded || this.currentModelName !== targetModel) {
      await this.initialize(targetModel);
    }
    if (!this.context) throw new Error('BuiltIn LLM context is not initialized.');
    return runBuiltinIsolatedSingleTurn(this.context, prompt, systemPrompt);
  }

  public async testInference(modelName?: string, promptText?: string, maxTokens?: number): Promise<string> {
    const targetModel = modelName || 'LFM2.5-2.6B-Q4_K_M.gguf';
    console.log(`[BuiltIn-LLM Test] Running direct inference test for ${targetModel}...`);

    if (!(await this.isModelDownloaded(targetModel))) {
      throw new Error(`Модель ${targetModel} не найдена на диске. Сначала скачайте её.`);
    }
    if (!this.isLoaded || this.currentModelName !== targetModel) {
      await this.initialize(targetModel);
    }
    if (!this.session) throw new Error('Не удалось инициализировать сессию инференса.');
    return runBuiltinTestInferencePrompt(this.session, promptText, maxTokens);
  }
}
