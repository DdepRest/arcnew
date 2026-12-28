import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AIProvider } from '../../../stores/aiConfig';
import { ProviderManager } from '../../../../main/services/llm/providers/provider-manager';
import {
  CANONICAL_GEMINI_SECRET_KEY,
  SecretVaultService
} from '../../../../main/services/security/secret-vault.service';
import {
  GEMINI_DRAFT_ID_PREFIX,
  GEMINI_OPENAI_ENDPOINT,
  LEGACY_GEMINI_DRAFT_ID_PREFIX,
  MASKED_SECRET_PLACEHOLDER,
  buildGeminiSavePlan,
  buildManualSavePlan,
  createGeminiDraftId,
  findAnyGeminiProvider,
  findMatchingProvider,
  isGeminiDraftProviderId,
  isMaskedSecretPlaceholder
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
    expect(draftPlan.provider.id).toBe(`${GEMINI_DRAFT_ID_PREFIX}777`);
    expect(isGeminiDraftProviderId(draftPlan.provider.id)).toBe(true);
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

  it('scenario 7: unverified Gemini draft NEVER modifies or deletes CANONICAL_GEMINI_SECRET_KEY in real ProviderManager + SecretVaultService', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-gemini-vault-test-'));
    const vaultPath = path.join(tmpDir, 'secrets.vault.json');
    const providersPath = path.join(tmpDir, 'ai-providers.json');
    const prevEnvKey = process.env.GEMINI_API_KEY;

    try {
      const vault = new SecretVaultService(vaultPath);
      const manager = new ProviderManager(providersPath, vault);
      const workingKey = 'AIzaSyWorkingCanonicalKey_1111111111111';
      const candidateKey = 'AIzaSyUnverifiedCandidate_99999999999';

      // Seed existing enabled Gemini profile with canonical key
      const seedRes = manager.saveProvider({
        id: 'gemini',
        name: 'Google Gemini API',
        type: 'cloud',
        endpoint: GEMINI_OPENAI_ENDPOINT,
        model: 'gemini-2.5-flash',
        priority: 1,
        maxTokens: 4096,
        temperature: 0.7,
        enabled: true,
        apiKey: workingKey,
        isExclusive: true
      });
      expect(seedRes.success).toBe(true);
      expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(workingKey);

      // Save unverified candidate WITHOUT activation -> must omit apiKey and leave Vault byte-for-byte untouched
      const plan1 = buildGeminiSavePlan({
        providers: manager.getProviders(),
        apiKey: candidateKey,
        model: 'gemini-2.5-pro',
        makePrimary: true,
        activate: false,
        isVerified: false,
        now: 1001
      });
      expect(plan1.shouldWriteVault).toBe(false);
      expect(plan1.vaultSkipped).toBe(true);
      expect('apiKey' in plan1.provider).toBe(false);
      expect(plan1.provider.apiKey).toBeUndefined();
      expect(plan1.provider.enabled).toBe(false);
      expect(plan1.provider.id).toBe(`${GEMINI_DRAFT_ID_PREFIX}1001`);

      manager.saveProvider(JSON.parse(JSON.stringify(plan1.provider)));
      expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(workingKey);
      expect(process.env.GEMINI_API_KEY).toBe(workingKey);

      const afterDraft1 = manager.getProviders();
      const activeGemini = afterDraft1.find((p) => p.id === 'gemini');
      expect(activeGemini?.enabled).toBe(true);
      expect(activeGemini?.model).toBe('gemini-2.5-flash');

      // Repeated unverified draft save still preserves canonical key & active profile
      const plan2 = buildGeminiSavePlan({
        providers: afterDraft1,
        apiKey: 'AIzaSySecondCandidate_88888888888888',
        model: 'gemini-2.5-pro',
        makePrimary: false,
        activate: false,
        isVerified: false,
        now: 1002
      });
      expect('apiKey' in plan2.provider).toBe(false);
      manager.saveProvider(JSON.parse(JSON.stringify(plan2.provider)));
      expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(workingKey);
      expect(manager.getProviders().find((p) => p.id === 'gemini')?.enabled).toBe(true);

      // Verified activation with explicit confirmation updates canonical key & activates
      const verifiedKey = 'AIzaSyVerifiedNewKey_2222222222222222';
      const replacePlan = buildGeminiSavePlan({
        providers: manager.getProviders(),
        apiKey: verifiedKey,
        model: 'gemini-2.5-pro',
        makePrimary: true,
        activate: true,
        isVerified: true,
        confirmedReplaceId: 'gemini'
      });
      expect(replacePlan.mode).toBe('save');
      expect(replacePlan.shouldWriteVault).toBe(true);
      expect(replacePlan.provider.apiKey).toBe(verifiedKey);
      manager.saveProvider(JSON.parse(JSON.stringify(replacePlan.provider)));
      expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(verifiedKey);
      expect(manager.getProviders().find((p) => p.id === 'gemini')?.model).toBe('gemini-2.5-pro');
      expect(manager.getProviders().find((p) => p.id === 'gemini')?.enabled).toBe(true);
    } finally {
      if (prevEnvKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevEnvKey;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('scenario 8: preserves existing INACTIVE Gemini profile and canonical key on unverified draft save', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-gemini-inactive-test-'));
    const vaultPath = path.join(tmpDir, 'secrets.vault.json');
    const providersPath = path.join(tmpDir, 'ai-providers.json');
    const prevEnvKey = process.env.GEMINI_API_KEY;

    try {
      const vault = new SecretVaultService(vaultPath);
      const manager = new ProviderManager(providersPath, vault);
      const inactiveKey = 'AIzaSyExistingInactiveKey_33333333333';

      manager.saveProvider({
        id: 'gemini',
        name: 'Google Gemini API',
        type: 'cloud',
        endpoint: GEMINI_OPENAI_ENDPOINT,
        model: 'gemini-2.5-flash',
        priority: 2,
        maxTokens: 4096,
        temperature: 0.7,
        enabled: false,
        apiKey: inactiveKey,
        isExclusive: false
      });
      expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(inactiveKey);

      const draftPlan = buildGeminiSavePlan({
        providers: manager.getProviders(),
        apiKey: 'AIzaSyUnverifiedOverInactive_4444444',
        model: 'gemini-2.5-pro',
        makePrimary: false,
        activate: false,
        isVerified: false,
        now: 2002
      });
      expect(draftPlan.shouldWriteVault).toBe(false);
      expect('apiKey' in draftPlan.provider).toBe(false);
      expect(draftPlan.provider.id).not.toBe('gemini');
      manager.saveProvider(JSON.parse(JSON.stringify(draftPlan.provider)));

      expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(inactiveKey);
      expect(manager.getProviders().find((p) => p.id === 'gemini')?.model).toBe('gemini-2.5-flash');
    } finally {
      if (prevEnvKey === undefined) delete process.env.GEMINI_API_KEY;
      else process.env.GEMINI_API_KEY = prevEnvKey;
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('scenario 9: rejects MASKED_SECRET_PLACEHOLDER as a writable key in helper and modal', () => {
    expect(isMaskedSecretPlaceholder(MASKED_SECRET_PLACEHOLDER)).toBe(true);
    expect(isMaskedSecretPlaceholder(`  ${MASKED_SECRET_PLACEHOLDER}  `)).toBe(true);
    expect(isMaskedSecretPlaceholder('AIzaSyRealKey123456')).toBe(false);
    expect(isMaskedSecretPlaceholder('')).toBe(false);

    const plan = buildGeminiSavePlan({
      providers: [],
      apiKey: MASKED_SECRET_PLACEHOLDER,
      model: 'gemini-2.5-flash',
      makePrimary: true,
      activate: true,
      isVerified: true
    });
    expect(plan.shouldWriteVault).toBe(false);
    expect(plan.vaultSkipped).toBe(true);
    expect('apiKey' in plan.provider).toBe(false);

    expect(geminiSource).toContain('isMaskedSecretPlaceholder');
    expect(geminiSource).toContain('НЕ записан в Secret Vault');
  });

  describe('Gemini draft credential isolation (real ProviderManager + SecretVaultService)', () => {
    function withIsolatedVault(fn: (ctx: { vault: SecretVaultService; manager: ProviderManager; providersPath: string }) => void) {
      const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-gemini-draft-iso-'));
      const vaultPath = path.join(tmpDir, 'secrets.vault.json');
      const providersPath = path.join(tmpDir, 'ai-providers.json');
      const prevEnvKey = process.env.GEMINI_API_KEY;
      try {
        const vault = new SecretVaultService(vaultPath);
        const manager = new ProviderManager(providersPath, vault);
        fn({ vault, manager, providersPath });
      } finally {
        if (prevEnvKey === undefined) delete process.env.GEMINI_API_KEY;
        else process.env.GEMINI_API_KEY = prevEnvKey;
        fs.rmSync(tmpDir, { recursive: true, force: true });
      }
    }

    it('A: active Gemini provider survives unverified draft creation and deletion', () => {
      withIsolatedVault(({ vault, manager }) => {
        const workingKey = 'AIzaSyActiveCanonical_AAAAAAAAAAAAAA';
        manager.saveProvider({
          id: 'gemini',
          name: 'Google Gemini API',
          type: 'cloud',
          endpoint: GEMINI_OPENAI_ENDPOINT,
          model: 'gemini-2.5-flash',
          priority: 1,
          maxTokens: 4096,
          temperature: 0.7,
          enabled: true,
          apiKey: workingKey,
          isExclusive: true
        });
        expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(workingKey);
        expect(process.env.GEMINI_API_KEY).toBe(workingKey);

        const draftPlan = buildGeminiSavePlan({
          providers: manager.getProviders(),
          apiKey: 'AIzaSyDraftCandidate_BBBBBBBBBBBBBB',
          model: 'gemini-2.5-pro',
          makePrimary: true,
          activate: false,
          isVerified: false,
          now: 5001
        });
        expect(isGeminiDraftProviderId(draftPlan.provider.id)).toBe(true);
        expect(draftPlan.provider.id.startsWith(GEMINI_DRAFT_ID_PREFIX)).toBe(true);

        manager.saveProvider(JSON.parse(JSON.stringify(draftPlan.provider)));
        const savedDraft = manager.getProviders().find((p) => p.id === draftPlan.provider.id);
        expect(savedDraft).toBeDefined();
        expect(savedDraft?.apiKey).toBe('');
        expect(savedDraft?.hasApiKey).toBe(false);
        expect(savedDraft?.enabled).toBe(false);
        expect(vault.resolveProviderApiKey(draftPlan.provider.id)).toMatchObject({ status: 'missing', value: null });

        manager.deleteProvider(draftPlan.provider.id);
        expect(manager.getProviders().find((p) => p.id === draftPlan.provider.id)).toBeUndefined();
        expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(workingKey);
        expect(process.env.GEMINI_API_KEY).toBe(workingKey);
        expect(manager.getProviders().find((p) => p.id === 'gemini')?.enabled).toBe(true);
      });
    });

    it('B: inactive Gemini provider and canonical key survive draft creation and deletion', () => {
      withIsolatedVault(({ vault, manager }) => {
        const inactiveKey = 'AIzaSyInactiveCanonical_CCCCCCCCCCCC';
        manager.saveProvider({
          id: 'gemini',
          name: 'Google Gemini API',
          type: 'cloud',
          endpoint: GEMINI_OPENAI_ENDPOINT,
          model: 'gemini-2.5-flash',
          priority: 2,
          maxTokens: 4096,
          temperature: 0.7,
          enabled: false,
          apiKey: inactiveKey,
          isExclusive: false
        });

        const draftPlan = buildGeminiSavePlan({
          providers: manager.getProviders(),
          apiKey: 'AIzaSyDraftForInactive_DDDDDDDDDDDD',
          model: 'gemini-2.5-pro',
          makePrimary: false,
          activate: false,
          isVerified: false,
          now: 6001
        });
        manager.saveProvider(JSON.parse(JSON.stringify(draftPlan.provider)));
        expect(manager.getProviders().find((p) => p.id === draftPlan.provider.id)?.hasApiKey).toBe(false);

        manager.deleteProvider(draftPlan.provider.id);
        expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(inactiveKey);
        expect(process.env.GEMINI_API_KEY).toBe(inactiveKey);
        const orig = manager.getProviders().find((p) => p.id === 'gemini');
        expect(orig?.model).toBe('gemini-2.5-flash');
        expect(orig?.enabled).toBe(false);
        expect(orig?.hasApiKey).toBe(true);
      });
    });

    it('C: legacy gemini_draft_* IDs cannot read, write, migrate, or delete the canonical Gemini key', () => {
      withIsolatedVault(({ vault, manager, providersPath }) => {
        const canonicalKey = 'AIzaSyCanonicalProtected_EEEEEEEEEEE';
        manager.saveProvider({
          id: 'gemini',
          name: 'Google Gemini API',
          type: 'cloud',
          endpoint: GEMINI_OPENAI_ENDPOINT,
          model: 'gemini-2.5-flash',
          priority: 1,
          maxTokens: 4096,
          temperature: 0.7,
          enabled: true,
          apiKey: canonicalKey,
          isExclusive: true
        });

        const legacyDraftId = `${LEGACY_GEMINI_DRAFT_ID_PREFIX}1700000000000`;
        expect(isGeminiDraftProviderId(legacyDraftId)).toBe(true);
        expect(findAnyGeminiProvider([{
          id: legacyDraftId,
          name: 'Google Gemini API (не проверен)',
          type: 'cloud',
          endpoint: GEMINI_OPENAI_ENDPOINT,
          model: 'gemini-2.5-pro',
          priority: 2,
          maxTokens: 4096,
          temperature: 0.7,
          enabled: false
        }])).toBeUndefined();

        // Direct Vault write attempt on legacy draft ID must be refused
        const writeAttempt = vault.setProviderApiKey(legacyDraftId, 'AIzaSyOverwriteAttempt_XXXXXXXXXXXX', true);
        expect(writeAttempt.success).toBe(false);
        expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(canonicalKey);

        // Saving legacy draft via ProviderManager must not expose canonical key or overwrite it
        manager.saveProvider({
          id: legacyDraftId,
          name: 'Google Gemini API (legacy draft)',
          type: 'cloud',
          endpoint: GEMINI_OPENAI_ENDPOINT,
          model: 'gemini-2.5-pro',
          priority: 3,
          maxTokens: 4096,
          temperature: 0.7,
          enabled: false,
          apiKey: 'AIzaSyIgnoredDraftKey_YYYYYYYYYYYYY'
        });

        const listedLegacy = manager.getProviders().find((p) => p.id === legacyDraftId);
        expect(listedLegacy?.hasApiKey).toBe(false);
        expect(listedLegacy?.apiKey).toBe('');
        expect(listedLegacy?.enabled).toBe(false);
        expect(vault.resolveProviderApiKey(legacyDraftId)).toMatchObject({ status: 'missing', value: null });
        expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(canonicalKey);

        // Startup migration must also ignore legacy draft apiKey persisted on disk
        const diskProviders = JSON.parse(fs.readFileSync(providersPath, 'utf8'));
        diskProviders.push({
          id: `${LEGACY_GEMINI_DRAFT_ID_PREFIX}migrated_check`,
          name: 'Google Gemini API (old)',
          type: 'cloud',
          endpoint: GEMINI_OPENAI_ENDPOINT,
          model: 'gemini-2.5-pro',
          priority: 4,
          maxTokens: 4096,
          temperature: 0.7,
          enabled: false,
          apiKey: 'AIzaSyStaleDiskDraft_ZZZZZZZZZZZZZZ'
        });
        fs.writeFileSync(providersPath, JSON.stringify(diskProviders, null, 2));
        const reloadedManager = new ProviderManager(providersPath, vault);
        expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(canonicalKey);
        expect(reloadedManager.getProviders().find((p) => p.id === `${LEGACY_GEMINI_DRAFT_ID_PREFIX}migrated_check`)?.hasApiKey).toBe(false);

        // Deleting both legacy drafts must leave canonical key and env intact
        reloadedManager.deleteProvider(legacyDraftId);
        reloadedManager.deleteProvider(`${LEGACY_GEMINI_DRAFT_ID_PREFIX}migrated_check`);
        expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(canonicalKey);
        expect(process.env.GEMINI_API_KEY).toBe(canonicalKey);
        expect(reloadedManager.getProviders().find((p) => p.id === 'gemini')?.enabled).toBe(true);
      });
    });

    it('D: genuine Gemini provider retains normal store, masked reload, verified replacement, and deletion', () => {
      withIsolatedVault(({ vault, manager }) => {
        const key1 = 'AIzaSyGenuineKeyOne_111111111111111';
        const key2 = 'AIzaSyGenuineKeyTwo_222222222222222';

        manager.saveProvider({
          id: 'gemini',
          name: 'Google Gemini API',
          type: 'cloud',
          endpoint: GEMINI_OPENAI_ENDPOINT,
          model: 'gemini-2.5-flash',
          priority: 1,
          maxTokens: 4096,
          temperature: 0.7,
          enabled: true,
          apiKey: key1,
          isExclusive: true
        });
        expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(key1);
        expect(manager.getProviders().find((p) => p.id === 'gemini')?.apiKey).toBe(MASKED_SECRET_PLACEHOLDER);
        expect(manager.getProviders().find((p) => p.id === 'gemini')?.hasApiKey).toBe(true);

        // Masked reload save keeps key1 intact
        const loaded = manager.getProviders().find((p) => p.id === 'gemini')!;
        manager.saveProvider({ ...loaded, model: 'gemini-2.5-pro' });
        expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(key1);

        // Verified replacement updates canonical key to key2
        const replacePlan = buildGeminiSavePlan({
          providers: manager.getProviders(),
          apiKey: key2,
          model: 'gemini-2.5-pro',
          makePrimary: true,
          activate: true,
          isVerified: true,
          confirmedReplaceId: 'gemini'
        });
        manager.saveProvider(JSON.parse(JSON.stringify(replacePlan.provider)));
        expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(key2);
        expect(process.env.GEMINI_API_KEY).toBe(key2);

        // Deleting genuine Gemini owner deletes canonical credential per existing contract
        manager.deleteProvider('gemini');
        expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).status).toBe('missing');
        expect(process.env.GEMINI_API_KEY).toBeUndefined();
      });
    });

    it('E: repeated draft creation/deletion and collision avoidance never affect real Gemini credential', () => {
      withIsolatedVault(({ vault, manager }) => {
        const canonicalKey = 'AIzaSyRealRepeatedTest_FFFFFFFFFFFF';
        manager.saveProvider({
          id: 'gemini',
          name: 'Google Gemini API',
          type: 'cloud',
          endpoint: GEMINI_OPENAI_ENDPOINT,
          model: 'gemini-2.5-flash',
          priority: 1,
          maxTokens: 4096,
          temperature: 0.7,
          enabled: true,
          apiKey: canonicalKey,
          isExclusive: true
        });

        const draftIds: string[] = [];
        for (let i = 0; i < 3; i += 1) {
          const plan = buildGeminiSavePlan({
            providers: manager.getProviders(),
            apiKey: `AIzaSyCandidate_${i}_GGGGGGGGGGGGGGGG`,
            model: 'gemini-2.5-pro',
            makePrimary: false,
            activate: false,
            isVerified: false,
            now: 9000 // Force identical timestamp to verify collision avoidance
          });
          expect(draftIds).not.toContain(plan.provider.id);
          draftIds.push(plan.provider.id);
          manager.saveProvider(JSON.parse(JSON.stringify(plan.provider)));
          const draft = manager.getProviders().find((p) => p.id === plan.provider.id);
          expect(draft?.hasApiKey).toBe(false);
          expect(draft?.apiKey).toBe('');
        }

        expect(createGeminiDraftId(9000, draftIds)).toBe(`${GEMINI_DRAFT_ID_PREFIX}9000_3`);

        for (const id of draftIds) {
          manager.deleteProvider(id);
          expect(vault.getSecret(CANONICAL_GEMINI_SECRET_KEY).value).toBe(canonicalKey);
          expect(process.env.GEMINI_API_KEY).toBe(canonicalKey);
        }

        expect(manager.getProviders().find((p) => p.id === 'gemini')?.enabled).toBe(true);
      });
    });
  });
});
