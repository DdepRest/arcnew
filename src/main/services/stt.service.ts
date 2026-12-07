import { EventEmitter } from 'events';
import * as path from 'path';
import * as fs from 'fs';
import * as cp from 'child_process';
import { app } from 'electron';
import { resolveSherpaModelDir } from './sherpa-paths.util';
import { sherpaDownloaderService } from './sherpa-downloader.service';
import { applyCorrections } from './stt-corrections.util';
import { buildSttWorkerConfigs, broadcastSttToast, executeSttAutoDownload, isGigaamPreVerified, attemptGigaamHotSwap } from './stt-config.helper';
import { sttCircuitBreaker } from './stt-circuit-breaker.util';
import { ecoService } from './eco.service';
import { SttAudioQueue, normalizeSttAudioSamples } from './stt-audio-queue.helper';
import { SttWatchdog } from './stt-watchdog.helper';
import type { VoiceModelSetupState } from '../../shared/utils/voice-model-state-machine';

export class STTService extends EventEmitter {
  private isListening: boolean = false;
  private child: cp.ChildProcess | null = null;
  private modelLoaded: boolean = false;
  private sttEngine: 'gigaam' | 'legacy' = 'gigaam';
  private activeEngine: 'gigaam' | 'whisper' | 'sherpa' | 'none' = 'none';
  private loadedEngines: Set<'gigaam' | 'whisper' | 'sherpa'> = new Set();
  private activeGigaamSource: string = 'fussraider-multilingual';
  private downloadPromise: Promise<{ success: boolean; error?: string }> | null = null;
  private intentionallyStoppedChildren = new WeakSet<cp.ChildProcess>();
  private isShuttingDown: boolean = false;
  private activeInitPromise: Promise<{ ready: boolean; error?: string }> | null = null;
  public lastInitError: string = '';
  private missingModelsReason: string | null = null;
  private readonly audioQueue: SttAudioQueue;
  private readonly watchdog: SttWatchdog;

  constructor() {
    super();
    this.audioQueue = new SttAudioQueue({ getChild: () => this.child, isModelLoaded: () => this.modelLoaded });
    this.watchdog = new SttWatchdog();
    ecoService.on('state-change', (state) => {
      if (this.child && this.child.connected) this.startHeartbeat(state === 'hidden' ? 30000 : 2000);
    });
  }
  private startHeartbeat(intervalMs: number = 2000) {
    this.watchdog.startHeartbeat(this.child, intervalMs, {
      isCurrentWorker: (worker) => this.child === worker,
      isShuttingDown: () => this.isShuttingDown,
      onForceRestartRequired: (worker) => {
        if (this.child !== worker || this.isShuttingDown) return;
        this.terminateWorker(true);
        this.initializeModels('whisper-small').then((r) => { if (r.ready) console.log('[STT] Voice: STT Listening started'); }).catch(() => {});
      }
    });
  }
  setEngine(engine: 'gigaam' | 'legacy') {
    this.sttEngine = engine;
    if (this.child && this.child.connected) this.child.send({ type: 'set_engine', sttEngine: engine });
  }
  async startListening(modelName?: string, options?: { allowAutoDownload?: boolean }): Promise<boolean> {
    this.isShuttingDown = false;
    if (this.isListening) return true;
    if (!this.modelLoaded) {
      const anyInstalled = resolveSherpaModelDir('zipformer-ru').isComplete || resolveSherpaModelDir('whisper-small').isComplete || resolveSherpaModelDir('gigaam-ctc').isComplete;
      if (!anyInstalled) {
        if (options?.allowAutoDownload === true) {
          console.log('[STT] Explicit auto-download consented during startListening...');
          await this.autoDownloadMissingModels(false);
        } else {
          this.lastInitError = '';
          this.missingModelsReason = 'Голосовые модели STT не установлены. Настройте голосовой контур в мастере первого запуска или в настройках.';
          console.warn('[STT] Cannot start listening: no STT models installed and auto-download not consented.');
          broadcastSttToast(this.missingModelsReason, 'warning', 5000);
          return false;
        }
      }
      this.missingModelsReason = null;
      const initResult = await this.initializeModels(modelName);
      if (!initResult.ready) {
        this.lastInitError = initResult.error || 'Ошибка инициализации STT';
        console.error('[STT] Initialization failed:', initResult.error);
        return false;
      }
      this.lastInitError = '';
    }
    this.isListening = true;
    return true;
  }
  async autoDownloadMissingModels(
    includeGigaamOrOpts: boolean | { includeGigaam?: boolean; includeWhisper?: boolean; includeZipformer?: boolean } | ((data: any) => void) = false,
    onProgress?: (data: any) => void
  ): Promise<{ success: boolean; cancelled?: boolean; error?: string }> {
    const opts = typeof includeGigaamOrOpts === 'function' ? false : includeGigaamOrOpts;
    const progressCb = typeof includeGigaamOrOpts === 'function' ? includeGigaamOrOpts : onProgress;
    if (this.downloadPromise) return this.downloadPromise;
    this.downloadPromise = (async () => {
      try {
        return await executeSttAutoDownload(opts, progressCb, async () => {
          if (this.child?.connected && this.activeEngine !== 'gigaam') await this.triggerGigaamHotSwapIfReady();
        });
      } finally { this.downloadPromise = null; }
    })();
    return this.downloadPromise;
  }
  stopListening() { this.isListening = false; }
  shutdown(): void { this.isShuttingDown = true; this.isListening = false; this.terminateWorker(true); }
  private terminateWorker(intentional: boolean = false) {
    this.activeInitPromise = null;
    this.watchdog.stopHeartbeat();
    this.audioQueue.resetForWorkerTermination();
    if (this.child) {
      const proc = this.child;
      if (intentional) this.intentionallyStoppedChildren.add(proc);
      this.child = null;
      try { if (proc.connected) proc.disconnect(); proc.kill('SIGTERM'); } catch {}
    }
    this.modelLoaded = false;
    this.activeEngine = 'none';
    this.loadedEngines.clear();
  }
  async switchModel(modelId: string, reason: 'user_switch' | 'crash' = 'user_switch'): Promise<{ ready: boolean; error?: string; loading?: boolean; message?: string }> {
    const isGiga = modelId === 'gigaam-ctc' || modelId === 'gigaam';
    const targetKey = isGiga ? 'gigaam-ctc' : (modelId === 'zipformer-ru' ? 'zipformer-ru' : 'whisper-small');
    const targetDirRes = resolveSherpaModelDir(targetKey);
    if (!targetDirRes.isComplete && this.modelLoaded && this.child?.connected) {
      console.log(`[STT] Model ${modelId} files missing. Keeping current engine active and downloading in background.`);
      broadcastSttToast('Модель загружается, текущий движок активен', 'info');
      this.downloadAndHotSwapModel(targetKey);
      return { ready: true, loading: true, message: 'Модель загружается, текущий движок активен' };
    }
    if (isGiga) {
      this.sttEngine = 'gigaam';
      if (this.child?.connected && this.modelLoaded) {
        this.child.send({ type: 'set_engine', sttEngine: 'gigaam' });
        if (this.activeEngine === 'gigaam' || await this.triggerGigaamHotSwapIfReady()) {
          this.activeEngine = 'gigaam';
          this.emit('engine-ready', { engine: 'gigaam' });
          return { ready: true };
        }
      }
    } else {
      this.sttEngine = 'legacy';
      if (this.child?.connected) this.child.send({ type: 'set_engine', sttEngine: 'legacy' });
    }
    this.isShuttingDown = false;
    this.terminateWorker(reason === 'user_switch');
    return this.initializeModels(modelId);
  }
  private downloadAndHotSwapModel(modelKey: string) {
    const broadcast = (data: any) => {
      try { require('electron').BrowserWindow.getAllWindows().forEach((w: any) => w.webContents.send('stt:download-progress', data)); } catch {}
    };
    sherpaDownloaderService.downloadModel(modelKey, broadcast).then(async (res) => {
      if (res.success) {
        console.log(`[STT] Background download of ${modelKey} succeeded.`);
        if (modelKey === 'gigaam-ctc') {
          await this.triggerGigaamHotSwapIfReady();
          broadcastSttToast('Модель GigaAM успешно подключена', 'success');
        } else {
          broadcastSttToast('Модель загружена и готова к работе', 'success');
        }
      } else if (res.cancelled) {
        console.log(`[STT] Background download of ${modelKey} cancelled by user.`);
      } else {
        console.warn(`[STT] Background download error: ${res.error}`);
        broadcastSttToast(`Загрузка ${modelKey} прервана: ${res.error || 'сбой сети'}. Текущий движок активен.`, 'warning');
      }
    }).catch((err) => console.warn('[STT] Download exception:', err?.message || err));
  }
  async reinitialize(modelName?: string, reason: 'user_switch' | 'crash' = 'user_switch'): Promise<{ ready: boolean; error?: string }> {
    return this.switchModel(modelName || 'zipformer-ru', reason);
  }
  private resolveWorkerScriptPath(): string | undefined {
    return [
      process.resourcesPath ? path.join(process.resourcesPath, 'scripts', 'stt_worker.js') : '',
      process.resourcesPath ? path.join(process.resourcesPath, 'app.asar.unpacked', 'scripts', 'stt_worker.js') : '',
      path.join(app.getAppPath(), 'scripts', 'stt_worker.js'),
      path.join(process.cwd(), 'scripts', 'stt_worker.js'),
      path.join(__dirname, '..', '..', 'scripts', 'stt_worker.js')
    ].filter(Boolean).find((p) => fs.existsSync(p));
  }

  async initializeModels(requestedModel?: string): Promise<{ ready: boolean; error?: string }> {
    this.isShuttingDown = false;
    if (this.modelLoaded && this.child && this.child.connected) return { ready: true };
    if (this.activeInitPromise) return this.activeInitPromise;
    this.activeInitPromise = new Promise<{ ready: boolean; error?: string }>((resolve) => {
      this.terminateWorker(true);
      const gigaDirRes = resolveSherpaModelDir('gigaam-ctc');
      const whisperDirRes = resolveSherpaModelDir('whisper-small');
      const sherpaDirRes = resolveSherpaModelDir('zipformer-ru');
      const activeMode = (this.sttEngine === 'gigaam' && gigaDirRes.isComplete && requestedModel !== 'zipformer-ru') ? 'gigaam' : 'legacy';
      if (activeMode === 'gigaam' && !gigaDirRes.isComplete) {
        this.activeInitPromise = null;
        return resolve({ ready: false, error: 'GigaAM CTC model is not ready' });
      }
      if (activeMode !== 'gigaam' && !sherpaDirRes.isComplete && !whisperDirRes.isComplete) {
        this.activeInitPromise = null;
        return resolve({ ready: false, error: sherpaDirRes.missingFiles?.join(', ') || whisperDirRes.missingFiles?.join(', ') || 'Sherpa/Whisper models incomplete' });
      }
      const { vadConfig, sherpaConfig, whisperConfig, gigaamConfig, gigaamSourceInfo } = buildSttWorkerConfigs(activeMode);
      const workerScriptPath = this.resolveWorkerScriptPath();
      if (!workerScriptPath) {
        this.activeInitPromise = null;
        return resolve({ ready: false, error: 'stt_worker.js script missing' });
      }
      try {
        const extraNodePaths = [
          process.resourcesPath ? path.join(process.resourcesPath, 'app.asar.unpacked', 'node_modules') : '',
          path.join(app.getAppPath(), 'node_modules'),
          process.env.NODE_PATH || ''
        ].filter(Boolean).join(path.delimiter);
        const proc = cp.fork(workerScriptPath, [], { stdio: ['pipe', 'pipe', 'pipe', 'ipc'], env: { ...process.env, NODE_PATH: extraNodePaths } });
        this.child = proc;
        this.watchdog.resetWorkerSession();
        let hasResolved = false;
        const finishInit = (result: { ready: boolean; error?: string }) => {
          if (hasResolved) return;
          hasResolved = true;
          this.watchdog.clearInitTimer();
          this.activeInitPromise = null;
          resolve(result);
        };
        this.watchdog.startInitTimer(proc, () => {
          if (!hasResolved && this.child === proc) {
            console.error('[STT] Worker initialization failed: Timeout initializing worker (30s)');
            this.terminateWorker();
            finishInit({ ready: false, error: 'Timeout initializing worker' });
          }
        });
        if (proc.stdout) proc.stdout.on('data', (d) => console.log(`[STT Worker] ${d.toString().trim()}`));
        if (proc.stderr) {
          proc.stderr.on('data', (d) => {
            const errStr = d.toString().trim();
            console.error(`[STT Worker] ${errStr}`);
            const action = this.watchdog.handleStderrChunk(errStr);
            if (action === 'fallback_to_whisper') {
              if (this.child === proc && proc.connected) proc.send({ type: 'fallback_to_whisper' });
              this.activeEngine = 'whisper';
              this.emit('engine-ready', { engine: 'whisper' });
            } else if (action === 'reset_buffer' && this.child === proc && proc.connected) {
              proc.send({ type: 'reset_buffer' });
            }
          });
        }
        proc.on('message', (msg: any) => {
          if (!msg || this.child !== proc) return;
          if (msg.type === 'pong') { this.watchdog.handlePong(proc); return; }
          if (msg.type === 'engine_ready') {
            const readyEngine = msg.engine || 'whisper';
            this.activeEngine = readyEngine;
            if (readyEngine === 'gigaam' || readyEngine === 'whisper' || readyEngine === 'sherpa') this.loadedEngines.add(readyEngine);
            console.log(`[STT] Engine ready: ${this.activeEngine}`);
            this.emit('engine-ready', { engine: this.activeEngine });
          } else if ((msg.type === 'init_result' || msg.type === 'worker-ready') && !hasResolved) {
            if (msg.success) {
              this.modelLoaded = true;
              this.lastInitError = '';
              this.missingModelsReason = null;
              this.loadedEngines.clear();
              if (msg.hasGigaam) this.loadedEngines.add('gigaam');
              if (msg.hasWhisper) this.loadedEngines.add('whisper');
              if (!msg.hasGigaam && !msg.hasWhisper) this.loadedEngines.add('sherpa');
              if (!this.activeEngine || this.activeEngine === 'none') {
                this.activeEngine = msg.hasGigaam ? 'gigaam' : (msg.hasWhisper ? 'whisper' : 'sherpa');
              }
              this.loadedEngines.add(this.activeEngine);
              console.log(`[STT] Worker initialized successfully. Active: ${this.activeEngine}. GigaAM: ${msg.hasGigaam}, Whisper: ${msg.hasWhisper}, VAD: ${msg.hasVad}`);
              this.emit('ready', { model: 'stt-v2', engine: this.activeEngine });
              this.emit('engine-ready', { engine: this.activeEngine });
              finishInit({ ready: true });
              this.startHeartbeat(ecoService.getState() === 'hidden' ? 30000 : 2000);
              if (!msg.hasGigaam && gigaamConfig && gigaamSourceInfo) {
                attemptGigaamHotSwap(this.child, this.activeGigaamSource, gigaamConfig, gigaamSourceInfo);
              }
            } else {
              console.error('[STT] Worker init failed:', msg.error);
              this.terminateWorker();
              finishInit({ ready: false, error: msg.error });
            }
          } else if (msg.type === 'zero_engines_error') {
            console.error('[STT] Worker reported zero engines available.');
            this.lastInitError = 'Ни один движок STT не готов. Проверьте установленные модели в настройках.';
            broadcastSttToast(this.lastInitError, 'error');
          } else if (msg.type === 'partial' && msg.text) {
            this.emit('partial', msg.text);
          } else if (msg.type === 'final' && msg.text) {
            const text = applyCorrections(msg.text.trim());
            if (text) this.emit('final', text, { engine: msg.engine || this.activeEngine, latencyMs: msg.latencyMs || 0 });
          }
        });
        proc.on('error', (err) => {
          console.error('[STT] Worker error:', err);
          if (this.child === proc) { this.terminateWorker(); finishInit({ ready: false, error: err.message }); }
        });
        proc.on('exit', (code, signal) => {
          const wasIntentional = this.isShuttingDown || this.intentionallyStoppedChildren.has(proc);
          if (wasIntentional || code === 0 || signal === 'SIGTERM') {
            console.log(`[STT] Worker exited cleanly (code: ${code}, signal: ${signal})`);
            if (this.child === proc) this.terminateWorker(true);
            finishInit({ ready: false, error: 'Worker stopped' });
            return;
          }
          if (this.child !== proc) { finishInit({ ready: false, error: 'Superseded worker stopped' }); return; }
          console.warn(`[STT] Worker exited with code ${code}, signal: ${signal}`);
          const { trippedCrashLoop } = this.watchdog.recordUnexpectedExit();
          const isCrash = code === -1 || code === 4294967295 || signal === 'SIGSEGV' || signal === 'SIGABRT';
          if (isCrash && gigaamSourceInfo && sttCircuitBreaker.recordWorkerCrash(code, signal, this.activeGigaamSource, gigaamSourceInfo.dir)) {
            console.warn('[STT] Circuit breaker tripped! Fallback to Whisper Small int8 without GigaAM');
          }
          this.terminateWorker();
          if (trippedCrashLoop) {
            const msg = `Критическая ошибка STT: циклическое падение (${code}, ${signal}). Микрофон отключен.`;
            this.lastInitError = msg;
            this.isListening = false;
            console.error(`[STT] ${msg}`);
            broadcastSttToast(msg, 'error');
            finishInit({ ready: false, error: msg });
            return;
          }
          if (!hasResolved) {
            finishInit({ ready: false, error: `Worker exited prematurely (code: ${code}, signal: ${signal})` });
          } else if (!this.isShuttingDown) {
            console.log('[STT] Unexpected worker exit during runtime, recovering floor Whisper...');
            this.initializeModels('whisper-small').then((r) => { if (r.ready) console.log('[STT] Voice: STT Listening started'); }).catch(() => {});
          }
        });
        const isGigaamBlocked = gigaamSourceInfo ? sttCircuitBreaker.isSourceBlocked(this.activeGigaamSource, gigaamSourceInfo.dir) : true;
        const initialGigaamConfig = !isGigaamBlocked && gigaamSourceInfo && (this.sttEngine === 'gigaam' || isGigaamPreVerified(gigaamSourceInfo.dir)) ? gigaamConfig : null;
        proc.send({ type: 'init', sttEngine: this.sttEngine, vadConfig, whisperConfig, sherpaConfig, gigaamConfig: initialGigaamConfig });
      } catch (err: any) {
        this.terminateWorker();
        this.activeInitPromise = null;
        resolve({ ready: false, error: err.message });
      }
    });
    return this.activeInitPromise;
  }

  async triggerGigaamHotSwapIfReady(): Promise<boolean> {
    if (this.activeEngine === 'gigaam' && this.child?.connected) return true;
    const { gigaamConfig, gigaamSourceInfo } = buildSttWorkerConfigs();
    if (gigaamConfig && gigaamSourceInfo && this.child && this.child.connected && this.activeEngine !== 'gigaam') {
      const ok = await attemptGigaamHotSwap(this.child, this.activeGigaamSource, gigaamConfig, gigaamSourceInfo);
      if (ok) this.activeEngine = 'gigaam';
      return ok || (this.activeEngine as any) === 'gigaam';
    }
    return false;
  }

  feedChunk(samples: Float32Array | number[] | object) {
    if (!this.modelLoaded || !this.child?.connected) return;
    try {
      const f32 = normalizeSttAudioSamples(samples);
      if (f32) this.audioQueue.enqueueAndFlush(f32);
    } catch (err) { console.error('[STT] Exception in feedChunk:', err); }
  }

  endStream() {
    this.audioQueue.clearPending();
    if (this.child && this.child.connected) {
      try { this.child.send({ type: 'end_stream' }); } catch (err) { console.error('[STT] Exception in endStream:', err); }
    }
  }

  resetBuffer() {
    this.audioQueue.clearPending();
    if (this.child && this.child.connected) {
      try { this.child.send({ type: 'reset_buffer' }); } catch (err) { console.error('[STT] Exception in resetBuffer:', err); }
    }
  }

  getStatus() {
    const modelsInstalled = resolveSherpaModelDir('zipformer-ru').isComplete || resolveSherpaModelDir('whisper-small').isComplete || resolveSherpaModelDir('gigaam-ctc').isComplete;
    const mapEngineToModelId = (eng: 'gigaam' | 'whisper' | 'sherpa') => eng === 'gigaam' ? 'gigaam-ctc' : eng === 'whisper' ? 'whisper-small' : 'zipformer-ru';
    const loadedModelIds = this.modelLoaded ? Array.from(this.loadedEngines).map(mapEngineToModelId) : [];
    const activeModelId = this.modelLoaded && this.activeEngine !== 'none' ? mapEngineToModelId(this.activeEngine) : null;
    const setupState: VoiceModelSetupState = this.activeInitPromise ? 'checking' : this.lastInitError ? 'failed' : !modelsInstalled ? (this.missingModelsReason ? 'consent_required' : 'missing') : 'ready';
    return {
      ready: this.modelLoaded, modelLoaded: this.modelLoaded, engine: this.sttEngine, activeEngine: this.activeEngine,
      lastError: this.lastInitError || null, modelsInstalled,
      missingReason: !modelsInstalled ? (this.missingModelsReason || 'Локальные модели STT ещё не скачаны') : null,
      setupState, loadedModelIds, activeModelId
    };
  }

  getWorkerPid(): number | null {
    return this.child && !this.child.killed ? (this.child.pid ?? null) : null;
  }
}

export const sttService = new STTService();
