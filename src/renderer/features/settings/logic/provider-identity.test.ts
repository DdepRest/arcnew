import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';
import type { AIProvider } from '../../../stores/aiConfig';
import {
  GEMINI_OPENAI_ENDPOINT,
  buildGeminiSavePlan,
  buildManualSavePlan,
  findMatchingProvider
} from './provider-identity';

function makeProvider(overrides: Partial<AIProvider>): AIProvider {
  return {
    id: 'p1',
    name: 'FreeLLMAPI',
    type: 'local',
    endpoint: 'http://127.0.0.1:31415/v1/chat/completions',
    model: 'auto',
    priority: 1,
    maxTokens: 2048,
    temperature: 0.7,
    enabled: true,
    ...overrides
  };
}

describe('Provider identity matching & configuration preservation (ARC-143)', () => {
  const manualSource = fs.readFileSync(
    path.resolve(__dirname, '../components/sections/providers/ManualIpModal.vue'),
    'utf-8'
  );
  const geminiSource = fs.readFileSync(
    path.resolve(__dirname, '../components/sections/providers/GeminiKeyModal.vue'),
    'utf-8'
  );

  it('scenario 1: failed manual connection leaves previous active profile intact in modal contract', () => {
    expect(manualSource).toContain("if (!testRes?.success)");
    expect(manualSource).toContain("Существующий профиль сохранён без изменений.");
  });

  it('scenario 2: saving an unverified candidate without activation never disables an existing enabled profile', () => {
    const active = makeProvider({ id: 'active-31415', endpoint: 'http://127.0.0.1:31415/v1/chat/completions', enabled: true });
    const plan = buildManualSavePlan({
      providers: [active],
      endpoint: 'http://127.0.0.1:31415/v1/chat/completions',
      name: 'FreeLLMAPI',
      model: 'auto',
      apiKey: 'candidate-key',
      makeActive: false,
      enabled: false,
      now: 12345
    });

    expect(plan.mode).toBe('save');
    expect(plan.provider.id).toBe('freeapi_12345');
    expect(plan.provider.id).not.toBe(active.id);
    expect(plan.provider.enabled).toBe(false);
    expect(active.enabled).toBe(true);
  });

  it('scenario 3: two profiles with identical display names and different endpoints stay separate', () => {
    const p1 = makeProvider({ id: 'gw-a', name: 'FreeLLMAPI', endpoint: 'http://127.0.0.1:31415/v1/chat/completions' });
    expect(findMatchingProvider([p1], { endpoint: 'http://127.0.0.1:31416/v1/chat/completions' })).toBeUndefined();

    const plan = buildManualSavePlan({
      providers: [p1],
      endpoint: 'http://127.0.0.1:31416/v1/chat/completions',
      name: 'FreeLLMAPI',
      model: 'auto',
      apiKey: '',
      makeActive: true,
      enabled: true,
      now: 999
    });
    expect(plan.mode).toBe('save');
    expect(plan.provider.id).toBe('freeapi_999');
    expect(plan.provider.id).not.toBe(p1.id);
  });

  it('scenario 4: replacing an existing enabled provider requires explicit confirmation', () => {
    const active = makeProvider({ id: 'gw-active', endpoint: 'http://127.0.0.1:31415/v1/chat/completions/', enabled: true });

    const unconfirmed = buildManualSavePlan({
      providers: [active],
      endpoint: 'http://127.0.0.1:31415/v1/chat/completions',
      name: 'FreeLLMAPI Updated',
      model: 'llama3',
      apiKey: 'new-key',
      makeActive: true,
      enabled: true,
      confirmedReplaceId: null
    });
    expect(unconfirmed.mode).toBe('needs_replace_confirmation');
    expect(unconfirmed.existing?.id).toBe('gw-active');

    const confirmed = buildManualSavePlan({
      providers: [active],
      endpoint: 'http://127.0.0.1:31415/v1/chat/completions',
      name: 'FreeLLMAPI Updated',
      model: 'llama3',
      apiKey: 'new-key',
      makeActive: true,
      enabled: true,
      confirmedReplaceId: 'gw-active'
    });
    expect(confirmed.mode).toBe('save');
    expect(confirmed.provider.id).toBe('gw-active');
    expect(confirmed.provider.enabled).toBe(true);
  });

  it('scenario 5: Gemini failed verification does not save or write Secret Vault', () => {
    expect(geminiSource).toContain("if (activate && !isVerifiedForCurrentInput.value)");
    expect(geminiSource).toContain("verifiedSignature.value = null;");
    expect(geminiSource).toContain("if (plan.shouldWriteVault && window.api");
  });

  it('scenario 6: Gemini save without activation preserves active working Gemini profile and vault secret', () => {
    const activeGemini = makeProvider({
      id: 'gemini',
      name: 'Google Gemini API',
      type: 'cloud',
      endpoint: GEMINI_OPENAI_ENDPOINT,
      model: 'gemini-2.5-flash',
      apiKey: 'AIza-working-key',
      enabled: true
    });

    const draftPlan = buildGeminiSavePlan({
      providers: [activeGemini],
      apiKey: 'AIza-unverified-key',
      model: 'gemini-2.5-pro',
      makePrimary: true,
      activate: false,
      isVerified: false,
      now: 777
    });
    expect(draftPlan.mode).toBe('save');
    expect(draftPlan.shouldWriteVault).toBe(false);
    expect(draftPlan.provider.id).toBe('gemini_draft_777');
    expect(draftPlan.provider.enabled).toBe(false);
    expect(activeGemini.enabled).toBe(true);

    const replaceUnconfirmed = buildGeminiSavePlan({
      providers: [activeGemini],
      apiKey: 'AIza-new-verified-key',
      model: 'gemini-2.5-pro',
      makePrimary: true,
      activate: true,
      isVerified: true,
      confirmedReplaceId: null
    });
    expect(replaceUnconfirmed.mode).toBe('needs_replace_confirmation');
    expect(replaceUnconfirmed.existing?.id).toBe('gemini');
  });
});
