import type { LlamaContext, LlamaChatSession } from 'node-llama-cpp';
import { StreamingThinkingFilter } from './thinking-cleaner';
import { DownloadProgressCallback } from '../built-in-llm.types';
import {
  cleanGeneratedBuiltinResponse,
  cleanTestInferenceResponse,
  stripBuiltinFormatTags,
} from './builtin-llm-text.util';

export interface BuiltinGenerateHost {
  isLoaded: boolean;
  currentModelName: string;
  isModelDownloaded(modelName?: string): Promise<boolean>;
  downloadModel(modelName: string, onProgress: DownloadProgressCallback, force?: boolean): Promise<void>;
  initialize(modelName?: string, settings?: any): Promise<boolean>;
}

export async function ensureBuiltinModelReadyForGenerate(
  host: BuiltinGenerateHost,
  targetModel: string,
  settings: any,
  callback: (chunk: string, done: boolean) => void
): Promise<boolean> {
  const exists = await host.isModelDownloaded(targetModel);
  if (!exists) {
    if (!settings?.autoDownloadLargeModels) {
      console.warn(`[BuiltIn-LLM] Model ${targetModel} is missing and autoDownloadLargeModels is disabled. Download blocked.`);
      callback('Облачный сервис сейчас недоступен, а встроенная локальная модель не установлена. Загрузите её в разделе настроек ИИ.', true);
      return false;
    }
    console.log(`[BuiltIn-LLM] Model ${targetModel} is missing. Consent granted, initiating automatic download...`);
    callback(`Идет автоматическое скачивание файлов встроенной модели (${targetModel}). Пожалуйста, подождите...`, false);
    let lastPct = -1;
    let lastLog = 0;
    await host.downloadModel(targetModel, (loaded, total) => {
      const pct = total > 0 ? Math.floor((loaded / total) * 100) : 0;
      const now = Date.now();
      if (pct !== lastPct && (now - lastLog >= 2000 || pct === 100)) {
        lastPct = pct;
        lastLog = now;
        console.log(`[BuiltIn-LLM Download] ${targetModel}: ${pct}%`);
      }
    });
  }

  if (!host.isLoaded || host.currentModelName !== targetModel) {
    try {
      const initSuccess = await host.initialize(targetModel, settings);
      if (!initSuccess) {
        callback(`Не удалось инициализировать модель ${targetModel}. Возможно, недостаточно памяти.`, true);
        return false;
      }
    } catch (firstErr: any) {
      console.warn(`[BuiltIn-LLM] Primary load failed for ${targetModel}: ${firstErr?.message || firstErr}. Checking file validity...`);
      const fileValid = await host.isModelDownloaded(targetModel);
      if (!fileValid) {
        if (!settings?.autoDownloadLargeModels) {
          callback(`Файл модели (${targetModel}) поврежден. Пожалуйста, перескачайте его вручную в настройках ИИ.`, true);
          return false;
        }
        callback(`Обнаружен поврежденный файл модели (${targetModel}). Скачиваю чистую версию...`, false);
        let lastPct = -1;
        let lastLog = 0;
        await host.downloadModel(targetModel, (loaded, total) => {
          const pct = total > 0 ? Math.floor((loaded / total) * 100) : 0;
          const now = Date.now();
          if (pct !== lastPct && (now - lastLog >= 2000 || pct === 100)) {
            lastPct = pct;
            lastLog = now;
            console.log(`[BuiltIn-LLM Recovery Download] ${targetModel}: ${pct}%`);
          }
        }, true);
        try {
          await host.initialize(targetModel);
        } catch (secondErr: any) {
          throw new Error(`Модель ${targetModel} недоступна для запуска: ${secondErr?.message || secondErr}`);
        }
      } else {
        throw new Error(`Модель ${targetModel} недоступна для запуска: ${firstErr?.message || firstErr}`);
      }
    }
  }
  return true;
}

export async function runBuiltinStreamPrompt(
  session: LlamaChatSession,
  text: string,
  callback: (chunk: string, done: boolean) => void
): Promise<void> {
  let fullResponse = '';
  const cleanInputText = stripBuiltinFormatTags(text);
  await new Promise((resolve) => setImmediate(resolve));

  const thinkingFilter = new StreamingThinkingFilter();
  let streamedLength = 0;

  await session.prompt(cleanInputText, {
    temperature: 0.7,
    topP: 0.9,
    maxTokens: 250,
    repeatPenalty: { penalty: 1.18, presencePenalty: 0.1, frequencyPenalty: 0.1 },
    onTextChunk: async (chunk: string) => {
      fullResponse += chunk;
      thinkingFilter.processChunk(chunk, (cleanChunk) => {
        streamedLength += cleanChunk.length;
        callback(cleanChunk, false);
      });
      await new Promise((resolve) => setImmediate(resolve));
    },
  });

  thinkingFilter.finalize((cleanChunk) => {
    streamedLength += cleanChunk.length;
    callback(cleanChunk, false);
  });

  const finalResponse = cleanGeneratedBuiltinResponse(fullResponse, cleanInputText);
  if (streamedLength > 0) {
    callback('', true);
  } else {
    callback(finalResponse, true);
  }
}

export async function runBuiltinIsolatedSingleTurn(
  context: LlamaContext,
  prompt: string,
  systemPrompt: string
): Promise<string> {
  let tempSequence: any = null;
  let tempSession: any = null;
  try {
    const { LlamaChatSession } = await import('node-llama-cpp');
    tempSequence = context.getSequence();
    tempSession = new LlamaChatSession({
      contextSequence: tempSequence,
      systemPrompt,
      autoDisposeSequence: false,
    });

    let response = '';
    await tempSession.prompt(prompt, {
      temperature: 0.1,
      maxTokens: 96,
      repeatPenalty: { penalty: 1.2, presencePenalty: 0.1, frequencyPenalty: 0.1 },
      onTextChunk: (chunk: string) => { response += chunk; },
    });
    return response.trim();
  } catch (err: any) {
    console.warn(`[BuiltIn-LLM SingleTurn] Isolated execution failed: ${err.message || err}`);
    return prompt;
  } finally {
    if (tempSession && typeof tempSession.dispose === 'function') {
      try { await tempSession.dispose(); } catch (e) { console.warn('Ignored error in catch', e); }
    }
    if (tempSequence) {
      try { await tempSequence.dispose(); } catch (e) { console.warn('Ignored error in catch', e); }
    }
  }
}

export async function runBuiltinTestInferencePrompt(
  session: LlamaChatSession,
  promptText?: string,
  maxTokens?: number
): Promise<string> {
  const prompt = promptText || 'Поздоровайся и скажи "Я готов к работе" очень кратко!';
  let response = '';
  await session.prompt(prompt, {
    temperature: 0.7,
    maxTokens: maxTokens || 60,
    onTextChunk: (chunk: string) => { response += chunk; },
  });
  return cleanTestInferenceResponse(response);
}
