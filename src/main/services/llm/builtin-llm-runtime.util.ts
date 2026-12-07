import path from 'path';
import fs from 'fs';
import os from 'os';
import type { LlamaModel, LlamaContext, LlamaChatSession } from 'node-llama-cpp';
import { getBuiltinModelsDir } from './builtin-llm-models.util';

export function broadcastBuiltinEvent(channel: string, payload?: any): void {
  try {
    const { BrowserWindow } = require('electron');
    const wins = BrowserWindow.getAllWindows();
    wins.forEach((win: any) => {
      if (payload !== undefined) win.webContents.send(channel, payload);
      else win.webContents.send(channel);
    });
  } catch (e) {
    console.warn('Ignored error in catch', e);
  }
}

export function sendBuiltinTelemetry(params: {
  isLoaded: boolean;
  currentModelName: string;
  session: LlamaChatSession | null;
  context: LlamaContext | null;
  llama: any;
}): void {
  if (!params.isLoaded) return;
  try {
    const modelPath = path.join(getBuiltinModelsDir(), params.currentModelName);
    let modelMemoryMb = 0;
    if (fs.existsSync(modelPath)) {
      modelMemoryMb = Math.round((fs.statSync(modelPath).size / (1024 * 1024)) * 1.1);
    }
    broadcastBuiltinEvent('ai:model-telemetry', {
      modelName: params.currentModelName,
      modelMemoryMb,
      contextUsedTokens: (params.session as any)?.sequence?.nextTokenIndex || 0,
      contextMaxTokens: params.context?.contextSize || 0,
      offloadTarget: params.llama?.gpu ? 'gpu' : 'cpu',
      isLoaded: params.isLoaded,
    });
  } catch (e) {
    console.warn('Ignored error in catch', e);
  }
}

export function checkBuiltinMemoryAndWarnOom(modelPath: string, targetModel: string, settings?: any): boolean {
  const stats = fs.statSync(modelPath);
  const fileSizeMb = stats.size / (1024 * 1024);
  const requiredMb = fileSizeMb * 1.5;
  const availableMb = os.freemem() / (1024 * 1024);

  if (availableMb < requiredMb && !settings?.ignoreOomWarning) {
    broadcastBuiltinEvent('ai:oom-warning', {
      requiredMb: Math.round(requiredMb),
      availableMb: Math.round(availableMb),
      modelName: targetModel,
    });
    console.warn(`[BuiltIn-LLM] OOM Warning: required ~${Math.round(requiredMb)} MB, available ${Math.round(availableMb)} MB. Aborting load.`);
    return false;
  }
  return true;
}

export async function disposeBuiltinSessionAndSequence(session: LlamaChatSession | null): Promise<void> {
  if (!session) return;
  try {
    const seq = (session as any)?.sequence;
    if (typeof (session as any).dispose === 'function') {
      await (session as any).dispose();
    }
    if (seq && typeof seq.dispose === 'function') {
      await seq.dispose();
    }
  } catch (e) {
    console.warn('Ignored error in catch', e);
  }
}

export async function disposeBuiltinLlamaHandles(handles: {
  session: LlamaChatSession | null;
  context: LlamaContext | null;
  model: LlamaModel | null;
  llama?: any;
  includeLlama?: boolean;
}): Promise<void> {
  if (handles.session) {
    try {
      if (typeof (handles.session as any)?.dispose === 'function') {
        await (handles.session as any).dispose();
      }
    } catch (e) { console.warn('Ignored error in catch', e); }
  }
  if (handles.context) {
    try { await handles.context.dispose(); } catch (e) { console.warn('Ignored error in catch', e); }
  }
  if (handles.model) {
    try { await handles.model.dispose(); } catch (e) { console.warn('Ignored error in catch', e); }
  }
  if (handles.includeLlama && handles.llama) {
    try { await handles.llama.dispose(); } catch (e) { console.warn('Ignored error in catch', e); }
  }
}

export async function loadBuiltinLlamaWithCpuFallback(
  existingLlama: any,
  modelPath: string,
  settings?: any
): Promise<{ llama: any; model: LlamaModel; context: LlamaContext }> {
  const { getLlama } = await import('node-llama-cpp');
  let llamaInstance = existingLlama;

  if (!llamaInstance) {
    try {
      llamaInstance = await getLlama();
      console.log(`[BuiltIn-LLM] Llama initialized. GPU support: ${llamaInstance?.gpu}`);
    } catch (gpuErr: any) {
      console.warn(`[BuiltIn-LLM] Default getLlama failed (${gpuErr?.message}), falling back to CPU mode...`);
      llamaInstance = await getLlama({ gpu: false });
    }
  }

  const ctxSize = settings?.llmMaxContextSize || 2048;
  let gpuLayersObj: number | undefined = undefined;
  if (settings?.llmGpuOffloadMode === 'cpu') gpuLayersObj = 0;
  else if (settings?.llmGpuOffloadMode === 'gpu') gpuLayersObj = -1;
  else if (settings?.llmGpuOffloadMode === 'split') gpuLayersObj = settings?.llmGpuLayers || 20;

  try {
    const model = await llamaInstance.loadModel({
      modelPath,
      ...(gpuLayersObj !== undefined ? { gpuLayers: gpuLayersObj } : {}),
    });
    const context = await model.createContext({ contextSize: ctxSize, sequences: 4 });
    return { llama: llamaInstance, model, context };
  } catch (gpuLoadErr: any) {
    console.warn(`[BuiltIn-LLM] Primary GPU load failed (${gpuLoadErr?.message}). Retrying with fresh CPU Llama instance (getLlama({ gpu: false }))...`);
    try {
      if (llamaInstance) {
        try { await llamaInstance.dispose(); } catch (e) { console.warn('Ignored error in catch', e); }
      }
      const cpuLlama = await getLlama({ gpu: false });
      const model = await cpuLlama.loadModel({ modelPath, gpuLayers: 0 });
      const context = await model.createContext({ contextSize: ctxSize, sequences: 4 });
      return { llama: cpuLlama, model, context };
    } catch (cpuLoadErr: any) {
      console.error(`[BuiltIn-LLM] CPU model load also failed:`, cpuLoadErr);
      throw cpuLoadErr;
    }
  }
}

export function cleanupTruncatedBuiltinFile(modelPath: string, targetModel: string): void {
  try {
    if (fs.existsSync(modelPath)) {
      const stats = fs.statSync(modelPath);
      let minSize = 350 * 1024 * 1024;
      if (targetModel.includes('1.8b')) minSize = 1000 * 1024 * 1024;
      if (targetModel.includes('3b')) minSize = 1800 * 1024 * 1024;
      if (stats.size < minSize) {
        console.warn(`[BuiltIn-LLM] Unlinking truncated model file ${modelPath} (${stats.size} bytes).`);
        fs.unlinkSync(modelPath);
      }
    }
  } catch (delErr) {
    console.error(`[BuiltIn-LLM] Failed to check/delete truncated model file:`, delErr);
  }
}

export async function summarizeOrTrimBuiltinContext(
  context: LlamaContext | null,
  session: LlamaChatSession,
  mappedHistory: any[],
  settings: any,
  callback: (chunk: string, done: boolean) => void
): Promise<boolean> {
  const ctxSize = settings?.llmMaxContextSize || 2048;
  const currentTokens = (session as any)?.sequence?.nextTokenIndex || 0;

  if (settings?.llmContextSummarization !== false && mappedHistory.length > 2 && currentTokens > ctxSize * 0.8) {
    console.log(`[BuiltIn-LLM] Context over 80% (${currentTokens}/${ctxSize}). Running summarization...`);
    callback('Провожу сжатие контекста старых сообщений для экономии памяти. Секунду...', false);
    try {
      const messagesToSummarize = mappedHistory.slice(0, -1);
      const lastMessage = mappedHistory[mappedHistory.length - 1];
      const summaryPrompt = `Сожми следующий диалог в краткое резюме, сохранив ключевые факты и решения: ${JSON.stringify(messagesToSummarize)}`;

      let tempSequence: any = null;
      let summary = '';
      try {
        const { LlamaChatSession } = await import('node-llama-cpp');
        tempSequence = context!.getSequence();
        const tempSession = new LlamaChatSession({
          contextSequence: tempSequence,
          systemPrompt: 'Ты — A.R.C., интеллектуальный ассистент. Твой пол — ИСКЛЮЧИТЕЛЬНО МУЖСКОЙ. О себе говори в мужском роде.',
          autoDisposeSequence: false,
        });
        await tempSession.prompt(summaryPrompt, {
          temperature: 0.1,
          maxTokens: 200,
          onTextChunk: (chunk: string) => { summary += chunk; },
        });
      } finally {
        if (tempSequence) {
          try { tempSequence.dispose(); } catch (e) { console.warn('Ignored error in catch', e); }
        }
      }

      if (summary) {
        mappedHistory.length = 0;
        mappedHistory.push({ type: 'user', text: `Резюме предыдущего диалога: ${summary}` });
        mappedHistory.push(lastMessage);
        return true;
      }
    } catch (sumErr) {
      console.warn('[BuiltIn-LLM] Summarization failed:', sumErr);
      if (mappedHistory.length > 4) {
        mappedHistory.splice(0, mappedHistory.length - 4);
        return true;
      }
    }
  } else if (currentTokens > ctxSize * 0.9 && mappedHistory.length > 4) {
    mappedHistory.splice(0, mappedHistory.length - 4);
    return true;
  }

  return false;
}
