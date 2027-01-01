import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { callQaAiModel, clearQaAiCooldowns } from './qa-ai-client';

const tempDirs: string[] = [];

afterEach(() => {
  clearQaAiCooldowns();
  while (tempDirs.length) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

function writeProvidersFile(providers: unknown[]): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-ai-'));
  tempDirs.push(dir);
  const fp = path.join(dir, 'ai-providers.json');
  fs.writeFileSync(fp, JSON.stringify(providers, null, 2), 'utf8');
  return fp;
}

describe('qa-ai-client isolation and policies', () => {
  it('returns QA_AI_BUILTIN_UNAVAILABLE when only built-in model is selected and no provider is enabled', async () => {
    const fp = writeProvidersFile([
      { id: 'openrouter', type: 'cloud', endpoint: 'https://openrouter.ai/api/v1/chat/completions', model: 'm', enabled: false }
    ]);
    const res = await callQaAiModel({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      providersFilePath: fp,
      modelSettings: { useLocalLLM: true, activeModelName: 'built-in-llama' }
    });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('QA_AI_BUILTIN_UNAVAILABLE');
  });

  it('blocks cloud provider when forcedOfflineMode is enabled', async () => {
    const fp = writeProvidersFile([
      { id: 'cloud1', type: 'cloud', endpoint: 'https://api.example.com/v1/chat/completions', model: 'm', enabled: true, priority: 1 }
    ]);
    const res = await callQaAiModel({
      systemPrompt: 'sys',
      userPrompt: 'usr',
      providersFilePath: fp,
      modelSettings: { forcedOfflineMode: true },
      resolveApiKey: () => 'sk-test'
    });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('QA_AI_OFFLINE_BLOCKED');
  });

  it('retries once on 500 and never retries on 401', async () => {
    const fp = writeProvidersFile([
      { id: 'cloud1', type: 'cloud', endpoint: 'https://api.example.com/v1/chat/completions', model: 'm', enabled: true, priority: 1 }
    ]);
    const post500 = vi.fn()
      .mockRejectedValueOnce({ response: { status: 500 }, message: 'boom' })
      .mockResolvedValueOnce({ data: { choices: [{ message: { content: '{"ok":true}' } }] } });

    const r1 = await callQaAiModel({
      systemPrompt: 's',
      userPrompt: 'u',
      providersFilePath: fp,
      resolveApiKey: () => 'sk-123456',
      httpPost: post500 as any
    });
    expect(r1.ok).toBe(true);
    expect(post500).toHaveBeenCalledTimes(2);

    clearQaAiCooldowns();
    const post401 = vi.fn().mockRejectedValue({ response: { status: 401 }, message: 'unauth' });
    const r2 = await callQaAiModel({
      systemPrompt: 's',
      userPrompt: 'u',
      providersFilePath: fp,
      resolveApiKey: () => 'sk-123456',
      httpPost: post401 as any
    });
    expect(r2.ok).toBe(false);
    expect(post401).toHaveBeenCalledTimes(1);
  });

  it('does not import BuiltInLlmService, ProviderManager, ProviderHealthManager, or aiRouter', () => {
    const srcDir = path.join(process.cwd(), 'src', 'main', 'services', 'qa');
    const files = fs.readdirSync(srcDir).filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'));
    const forbidden = [
      'built-in-llm.service',
      'provider-manager',
      'provider-health',
      'ai-router',
      'executeRequestFallbackChain',
      'getProviders('
    ];
    for (const file of files) {
      const content = fs.readFileSync(path.join(srcDir, file), 'utf8');
      for (const token of forbidden) {
        expect(content, `${file} must not reference ${token}`).not.toContain(token);
      }
    }
  });

  it('does not fall back when exclusive provider fails, and allows loopback Ollama in forcedOfflineMode', async () => {
    const fpExcl = writeProvidersFile([
      { id: 'excl', type: 'cloud', endpoint: 'https://api.example.com/v1/chat/completions', model: 'm1', enabled: true, isExclusive: true, priority: 1 },
      { id: 'other', type: 'cloud', endpoint: 'https://api2.example.com/v1/chat/completions', model: 'm2', enabled: true, priority: 2 }
    ]);
    const postExcl = vi.fn().mockRejectedValue({ response: { status: 403 }, message: 'forbidden' });
    const resExcl = await callQaAiModel({
      systemPrompt: 's',
      userPrompt: 'u',
      providersFilePath: fpExcl,
      resolveApiKey: () => 'sk-123456',
      httpPost: postExcl as any
    });
    expect(resExcl.ok).toBe(false);
    expect(resExcl.error).toBe('QA_AI_EXCLUSIVE_BLOCKED');
    expect(postExcl).toHaveBeenCalledTimes(1);

    const fpOllama = writeProvidersFile([
      { id: 'ollama', type: 'local', endpoint: 'http://127.0.0.1:11434/api/chat', model: 'qwen', enabled: true, priority: 1 }
    ]);
    const postOllama = vi.fn().mockResolvedValue({ data: { message: { content: '{"ok":true}' } } });
    const resOllama = await callQaAiModel({
      systemPrompt: 's',
      userPrompt: 'u',
      providersFilePath: fpOllama,
      modelSettings: { forcedOfflineMode: true },
      httpPost: postOllama as any
    });
    expect(resOllama.ok).toBe(true);
    expect(resOllama.value?.providerId).toBe('ollama');
  });

  it('passes maxRedirects: 0 and never sends repo context to cloud when useLocalLLM is primary', async () => {
    const fp = writeProvidersFile([
      { id: 'cloud1', type: 'cloud', endpoint: 'https://api.example.com/v1/chat/completions', model: 'gpt-x', enabled: true, priority: 1 }
    ]);
    const postSpy = vi.fn().mockResolvedValue({ data: { choices: [{ message: { content: 'ok' } }] } });

    const resLocalOnly = await callQaAiModel({
      systemPrompt: 's',
      userPrompt: 'repo secret context',
      providersFilePath: fp,
      modelSettings: { useLocalLLM: true, localLLMPriority: 'primary' },
      resolveApiKey: () => 'sk-test',
      httpPost: postSpy as any
    });
    expect(resLocalOnly.ok).toBe(false);
    expect(resLocalOnly.error).toBe('QA_AI_BUILTIN_UNAVAILABLE');
    expect(postSpy).not.toHaveBeenCalled();

    const resCloud = await callQaAiModel({
      systemPrompt: 's',
      userPrompt: 'u',
      providersFilePath: fp,
      resolveApiKey: () => 'sk-test',
      httpPost: postSpy as any
    });
    expect(resCloud.ok).toBe(true);
    expect(postSpy.mock.calls[0][2]?.maxRedirects).toBe(0);
  });

  it('orders cloud before Ollama when localLLMPriority is fallback and honors activeModelKey and localLLMModel', async () => {
    const fp = writeProvidersFile([
      { id: 'ollama', type: 'local', endpoint: 'http://127.0.0.1:11434/api/chat', model: 'default-local', enabled: true, priority: 1 },
      { id: 'cloudA', type: 'cloud', endpoint: 'https://a.example.com/v1/chat/completions', model: 'model-a', enabled: true, priority: 2 },
      { id: 'cloudB', type: 'cloud', endpoint: 'https://b.example.com/v1/chat/completions', model: 'model-b', enabled: true, priority: 3 }
    ]);
    const called: Array<{ url: string; model: string }> = [];
    const postFn = vi.fn(async (url: string, body: any) => {
      called.push({ url, model: body.model });
      if (url.includes('127.0.0.1')) return { data: { message: { content: '{"ok":true}' } } };
      throw { response: { status: 403 }, message: 'blocked' };
    });

    const res = await callQaAiModel({
      systemPrompt: 's',
      userPrompt: 'u',
      providersFilePath: fp,
      modelSettings: {
        activeModelKey: 'cloudB',
        useLocalLLM: true,
        localLLMPriority: 'fallback',
        localLLMModel: 'qwen2.5-coder:7b'
      },
      resolveApiKey: () => 'sk-test',
      httpPost: postFn as any
    });
    expect(res.ok).toBe(true);
    expect(res.value?.providerId).toBe('ollama');
    expect(res.value?.model).toBe('qwen2.5-coder:7b');
    expect(called.map((c) => c.url)).toEqual([
      'https://b.example.com/v1/chat/completions',
      'https://a.example.com/v1/chat/completions',
      'http://127.0.0.1:11434/api/chat'
    ]);
  });

  it('enforces explicit exclusiveProviderId without falling back to other providers', async () => {
    const fp = writeProvidersFile([
      { id: 'p1', type: 'cloud', endpoint: 'https://1.example.com/v1/chat/completions', model: 'm1', enabled: true, priority: 1 },
      { id: 'p2', type: 'cloud', endpoint: 'https://2.example.com/v1/chat/completions', model: 'm2', enabled: true, priority: 2 }
    ]);
    const postFn = vi.fn().mockRejectedValue({ response: { status: 403 }, message: 'denied' });
    const res = await callQaAiModel({
      systemPrompt: 's',
      userPrompt: 'u',
      providersFilePath: fp,
      modelSettings: { exclusiveProviderId: 'p2' },
      resolveApiKey: () => 'sk-test',
      httpPost: postFn as any
    });
    expect(res.ok).toBe(false);
    expect(res.error).toBe('QA_AI_EXCLUSIVE_BLOCKED');
    expect(postFn).toHaveBeenCalledTimes(1);
    expect(postFn.mock.calls[0][0]).toBe('https://2.example.com/v1/chat/completions');
  });
});
