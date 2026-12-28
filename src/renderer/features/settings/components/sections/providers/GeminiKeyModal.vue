<script setup lang="ts">
import { ref, watch, computed } from 'vue';
import { 
  Sparkles, Eye, EyeOff, Check, ExternalLink, 
  ShieldCheck, AlertTriangle, RefreshCw, Key, CheckCircle2
} from 'lucide-vue-next';
import ArcModal from '../../../../../components/ui/ArcModal.vue';
import ArcToggle from '../../../../../components/ui/ArcToggle.vue';
import { useAiConfigStore } from '../../../../../stores/aiConfig';
import { buildGeminiSavePlan, findAnyGeminiProvider, GEMINI_OPENAI_ENDPOINT, isMaskedSecretPlaceholder } from '../../../logic/provider-identity';

const props = defineProps<{ show: boolean }>();
const emit = defineEmits<{ (e: 'update:show', value: boolean): void; (e: 'saved', key: string): void }>();

const aiStore = useAiConfigStore();
const apiKey = ref('');
const showKey = ref(false);
const selectedModel = ref('gemini-2.5-flash');
const makePrimaryInRouter = ref(true);
const isTesting = ref(false);
const isSaving = ref(false);
const testStatus = ref<{ status: 'idle' | 'loading' | 'success' | 'warning' | 'error'; message?: string }>({ status: 'idle' });
const existingKeyMasked = ref('');
const isEncryptedVault = ref(false);
const pendingReplace = ref<{ id: string; name: string; model: string } | null>(null);

const GEMINI_MODELS = [
  { id: 'gemini-2.5-flash', name: 'Gemini 2.5 Flash', tag: 'Рекомендуется', desc: 'Ультра-быстрая и мощная модель по умолчанию' },
  { id: 'gemini-2.5-pro', name: 'Gemini 2.5 Pro', tag: 'Когнитивный флагман', desc: 'Глубокое рассуждение и сложный анализ' }
];

const verifiedSignature = ref<string | null>(null);
const currentSignature = computed(() => `${apiKey.value.trim()}|${selectedModel.value}`);
const isVerifiedForCurrentInput = computed(() => Boolean(verifiedSignature.value && verifiedSignature.value === currentSignature.value));
const hasValidInput = computed(() => {
  const trimmed = apiKey.value.trim();
  return trimmed.length >= 10 && !isMaskedSecretPlaceholder(trimmed);
});

const loadInitialState = async () => {
  testStatus.value = { status: 'idle' };
  verifiedSignature.value = null;
  pendingReplace.value = null;
  
  if (window.api && (window.api as any).settingsIsSafeStorageAvailable) {
    try {
      const res = await (window.api as any).settingsIsSafeStorageAvailable();
      isEncryptedVault.value = res?.available ?? false;
    } catch {
      isEncryptedVault.value = false;
    }
  }

  let currentKey = '';
  let hasStoredKey = false;
  const geminiProvider = findAnyGeminiProvider(aiStore.providers);

  if (geminiProvider) {
    if (geminiProvider.model && GEMINI_MODELS.some(m => m.id === geminiProvider.model)) {
      selectedModel.value = geminiProvider.model;
    }
    if (geminiProvider.apiKey) {
      if (isMaskedSecretPlaceholder(geminiProvider.apiKey)) {
        hasStoredKey = true;
      } else {
        currentKey = geminiProvider.apiKey;
      }
    } else if ((geminiProvider as any).hasApiKey) {
      hasStoredKey = true;
    }
  }

  if (!currentKey && window.api && (window.api as any).settingsGetKey) {
    try {
      const res = await (window.api as any).settingsGetKey('gemini_api_key');
      if (res && res.success && res.value && !isMaskedSecretPlaceholder(res.value)) {
        currentKey = res.value;
      }
    } catch {
      // Ignored
    }
  }

  if (currentKey) {
    apiKey.value = currentKey;
    const trimmed = currentKey.trim();
    existingKeyMasked.value = trimmed.length > 8 ? `${trimmed.slice(0, 6)}••••••••${trimmed.slice(-4)}` : '••••••••';
  } else {
    apiKey.value = '';
    existingKeyMasked.value = hasStoredKey ? '••••••••' : '';
  }
};

watch(() => props.show, (isOpen) => { if (isOpen) loadInitialState(); });
watch([apiKey, selectedModel], () => { pendingReplace.value = null; });

const handleClose = () => {
  emit('update:show', false);
};

const openAiStudio = () => {
  const targetUrl = 'https://aistudio.google.com/app/apikey';
  if (typeof window !== 'undefined' && (window.api as any)?.openExternal) {
    (window.api as any).openExternal(targetUrl);
  }
};

const testCurrentKey = async () => {
  const key = apiKey.value.trim();
  if (!key || isMaskedSecretPlaceholder(key)) {
    testStatus.value = { status: 'error', message: 'Введите реальный ключ API перед проверкой.' };
    return;
  }

  isTesting.value = true;
  testStatus.value = { status: 'loading', message: 'Проверка ключа через Google API...' };

  try {
    const testProvider = {
      id: 'gemini_test_' + Date.now(), name: 'Google Gemini API', type: 'cloud' as const,
      endpoint: GEMINI_OPENAI_ENDPOINT, model: selectedModel.value, apiKey: key,
      maxTokens: 50, temperature: 0.1, enabled: true, priority: 1
    };

    const res = await aiStore.testConnection(testProvider);
    if (res.success) {
      verifiedSignature.value = currentSignature.value;
      testStatus.value = { status: 'success', message: 'Соединение успешно! Ключ проверен и готов к активации.' };
    } else {
      verifiedSignature.value = null;
      const is401 = res.error && (res.error.includes('401') || res.error.toLowerCase().includes('unauthorized') || res.error.toLowerCase().includes('invalid'));
      testStatus.value = {
        status: 'error',
        message: is401
          ? 'Ошибка 401 Unauthorized: Ключ не распознан Google API. Проверьте правильность ключа.'
          : (res.error || 'Ошибка проверки связи.')
      };
    }
  } catch (err: any) {
    testStatus.value = { status: 'error', message: err.message || 'Сетевой сбой при проверке соединения.' };
  } finally {
    isTesting.value = false;
  }
};

const handleSave = async (activate: boolean = true, confirmedReplaceId?: string | null) => {
  const key = apiKey.value.trim();
  if (!key || isMaskedSecretPlaceholder(key)) {
    testStatus.value = { status: 'error', message: 'Введите реальный ключ API (маскированное значение нельзя сохранить).' };
    return;
  }
  if (activate && !isVerifiedForCurrentInput.value) {
    testStatus.value = { status: 'error', message: 'Сначала успешно проверьте ключ, либо сохраните профиль без активации.' };
    return;
  }
  const plan = buildGeminiSavePlan({
    providers: aiStore.providers, apiKey: key, model: selectedModel.value,
    makePrimary: makePrimaryInRouter.value, activate,
    isVerified: isVerifiedForCurrentInput.value, confirmedReplaceId: confirmedReplaceId ?? null
  });
  if (plan.mode === 'needs_replace_confirmation' && plan.existing) {
    pendingReplace.value = { id: plan.existing.id, name: plan.existing.name, model: plan.existing.model };
    return;
  }
  isSaving.value = true;
  try {
    if (plan.shouldWriteVault && window.api && (window.api as any).settingsSetKey) {
      await (window.api as any).settingsSetKey('gemini_api_key', key);
    }
    const saveRes = await aiStore.saveProvider(plan.provider);
    if (saveRes && saveRes.success === false) {
      testStatus.value = { status: 'error', message: 'Не удалось сохранить ключ: ' + (saveRes.error || 'ошибка сохранения') };
      return;
    }
    pendingReplace.value = null;
    if (activate && isVerifiedForCurrentInput.value) {
      if (makePrimaryInRouter.value) {
        aiStore.providers.forEach(p => { if (p.id !== plan.provider.id) { p.isExclusive = false; if (p.priority === 1) p.priority = 2; } });
      }
      await aiStore.resetQuarantine(plan.provider.id);
      emit('saved', key);
      handleClose();
      return;
    }
    aiStore.clearProviderTestState(plan.provider.id);
    testStatus.value = {
      status: 'warning',
      message: 'Сохранены только метаданные отключённого черновика. Непроверенный ключ НЕ записан в Secret Vault и не заменил существующие профили — введите и проверьте ключ перед активацией.'
    };
  } catch (err: any) {
    testStatus.value = { status: 'error', message: 'Не удалось сохранить ключ: ' + (err.message || String(err)) };
  } finally {
    isSaving.value = false;
  }
};
</script>

<template>
  <ArcModal
    :show="show"
    title="Конфигурация Google Gemini API"
    subtitle="Безопасное сохранение ключа и устранение 401 Unauthorized в роутере"
    max-width="max-w-xl"
    @close="handleClose"
  >
    <template #title-prefix>
      <div class="p-1 rounded bg-[var(--arc-plane)] border border-[var(--status-ok)]/30 text-[var(--status-ok)]">
        <Sparkles class="w-3.5 h-3.5" />
      </div>
    </template>

    <div class="flex flex-col gap-4 text-[var(--arc-text-primary)] font-sans">
      <!-- Status & Security Badges -->
      <div class="flex flex-wrap items-center justify-between gap-2 p-3 rounded-[12px] bg-[var(--arc-plane)] border border-[var(--arc-hairline)]">
        <div class="flex items-center gap-2 min-w-0">
          <div
            class="w-2 h-2 rounded-full shrink-0"
            :class="isVerifiedForCurrentInput ? 'bg-[var(--status-ok)]' : (existingKeyMasked ? 'bg-[var(--status-warn)]' : 'bg-[var(--arc-text-muted)]')"
          ></div>
          <span class="text-xs font-mono text-[var(--arc-text-primary)] truncate">
            {{ isVerifiedForCurrentInput ? `Ключ проверен: ${existingKeyMasked || 'готов'}` : (existingKeyMasked ? `Ключ установлен (не проверен): ${existingKeyMasked}` : 'Ключ не настроен') }}
          </span>
        </div>
        <div class="flex items-center gap-1.5 px-2.5 py-1 rounded-[6px] bg-[var(--arc-block)] border border-[var(--status-ok)]/30 text-[var(--status-ok)] text-xs font-mono tracking-wider shrink-0">
          <ShieldCheck class="w-3 h-3" />
          <span>{{ isEncryptedVault ? 'OS DPAPI AES-256' : 'SafeStorage' }}</span>
        </div>
      </div>

      <!-- Quick AI Studio Banner -->
      <div class="p-3.5 rounded-[12px] bg-[var(--arc-plane)] border border-[var(--status-ok)]/25 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
        <div class="flex items-center gap-2.5 min-w-0">
          <div class="p-2 rounded-[10px] bg-[var(--arc-block)] border border-[var(--status-ok)]/30 text-[var(--status-ok)] shrink-0">
            <Key class="w-4 h-4" />
          </div>
          <div class="flex flex-col min-w-0">
            <span class="text-xs font-sans font-semibold text-[var(--arc-text-primary)]">Бесплатный ключ Gemini API</span>
            <span class="text-xs font-sans text-[var(--arc-text-secondary)]">Мгновенная генерация без привязки карты в Google AI Studio.</span>
          </div>
        </div>
        <button
          type="button"
          @click="openAiStudio"
          class="min-h-[44px] sm:min-h-[34px] shrink-0 px-3.5 py-1.5 rounded-[10px] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] text-[var(--status-ok)] border border-[var(--status-ok)]/35 text-xs font-sans font-semibold transition flex items-center justify-center gap-1.5 cursor-pointer outline-none"
        >
          <span>Получить ключ</span>
          <ExternalLink class="w-3 h-3" />
        </button>
      </div>

      <!-- Key Input Field -->
      <div class="flex flex-col gap-1.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <label class="text-xs font-sans font-semibold text-[var(--arc-text-secondary)]">API-ключ (Gemini Key)</label>
          <span class="text-xs font-sans text-[var(--arc-text-muted)]">Шифруется в SafeStorage</span>
        </div>
        <div class="relative flex items-center">
          <input
            :type="showKey ? 'text' : 'password'"
            v-model="apiKey"
            placeholder="AIzaSy..."
            class="w-full min-h-[44px] pl-4 pr-14 rounded-[12px] bg-[var(--arc-input)] hover:bg-[var(--arc-hover)] focus:bg-[var(--arc-input)] border border-[var(--arc-hairline)] focus:border-[var(--accent)] text-sm font-mono text-[var(--arc-text-primary)] placeholder:text-[var(--arc-text-hint)] transition duration-150 outline-none"
          />
          <button
            type="button"
            :aria-label="showKey ? 'Скрыть ключ' : 'Показать ключ'"
            @click="showKey = !showKey"
            class="min-h-[44px] min-w-[44px] sm:min-h-[36px] sm:min-w-[36px] absolute right-1 rounded-[8px] flex items-center justify-center text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] transition cursor-pointer"
            title="Показать / скрыть ключ"
          >
            <EyeOff v-if="showKey" class="w-4 h-4" />
            <Eye v-else class="w-4 h-4" />
          </button>
        </div>
      </div>

      <!-- Model Selection -->
      <div class="flex flex-col gap-2 pt-1">
        <label class="text-xs font-sans font-semibold text-[var(--arc-text-secondary)]">Основная модель Gemini</label>
        <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
          <button
            v-for="model in GEMINI_MODELS"
            :key="model.id"
            type="button"
            :aria-pressed="selectedModel === model.id"
            @click="selectedModel = model.id"
            class="min-h-[44px] p-3 rounded-[12px] border text-left transition flex flex-col gap-1 cursor-pointer outline-none"
            :class="selectedModel === model.id 
              ? 'bg-[var(--arc-selected)] border-[var(--accent)]' 
              : 'bg-[var(--arc-plane)] border-[var(--arc-hairline)] hover:border-[var(--arc-edge-strong)] hover:bg-[var(--arc-hover)]'"
          >
            <div class="flex items-center justify-between gap-2">
              <span class="text-xs font-sans font-semibold text-[var(--arc-text-primary)]">{{ model.name }}</span>
              <span v-if="selectedModel === model.id" class="w-1.5 h-1.5 rounded-full bg-[var(--accent)] shrink-0"></span>
            </div>
            <span class="text-xs font-sans text-[var(--arc-text-muted)] leading-tight">{{ model.desc }}</span>
          </button>
        </div>
      </div>

      <!-- Priority Router Option -->
      <div class="p-3.5 rounded-[12px] bg-[var(--arc-plane)] border transition-colors" :class="makePrimaryInRouter ? 'border-[rgba(var(--accent-rgb),0.45)]' : 'border-[var(--arc-hairline)] hover:border-[var(--arc-edge-strong)]'">
        <ArcToggle
          v-model="makePrimaryInRouter"
          size="sm"
          label="Приоритет в роутере"
          description="Назначить Gemini основным шлюзом и сбросить карантин ошибок 401."
          wrapper-class="w-full"
        />
      </div>

      <div v-if="pendingReplace" class="p-3 rounded-[12px] border border-[var(--status-warn)]/45 bg-[var(--arc-plane)] text-xs space-y-2">
        <p class="text-[var(--arc-text-primary)] leading-relaxed">Будет заменён активный профиль <span class="font-mono font-semibold">{{ pendingReplace.name }}</span> ({{ pendingReplace.model }}) и ключ в Secret Vault.</p>
        <div class="flex flex-wrap gap-2">
          <button type="button" @click="handleSave(true, pendingReplace.id)" :disabled="isSaving" class="px-3 py-1.5 rounded-[8px] border border-[var(--status-warn)]/50 bg-[var(--arc-block)] text-[var(--status-warn)] font-semibold cursor-pointer">Подтвердить замену</button>
          <button type="button" @click="pendingReplace = null" class="px-3 py-1.5 rounded-[8px] border border-[var(--arc-hairline)] text-[var(--arc-text-muted)] cursor-pointer">Отмена</button>
        </div>
      </div>

      <!-- Test Status Box -->
      <div 
        v-if="testStatus.status !== 'idle'" 
        class="p-3 rounded-[12px] text-xs flex items-center gap-2.5 transition bg-[var(--arc-plane)] border"
        :class="{
          'border-[var(--arc-hairline)] text-[var(--arc-text-secondary)]': testStatus.status === 'loading',
          'border-[var(--status-ok)]/30 text-[var(--status-ok)]': testStatus.status === 'success',
          'border-[var(--status-warn)]/40 text-[var(--status-warn)]': testStatus.status === 'warning',
          'border-[var(--status-err)]/30 text-[var(--status-err)]': testStatus.status === 'error'
        }"
      >
        <RefreshCw v-if="testStatus.status === 'loading'" class="w-4 h-4 animate-spin shrink-0 text-[var(--arc-text-muted)]" />
        <CheckCircle2 v-else-if="testStatus.status === 'success'" class="w-4 h-4 shrink-0 text-[var(--status-ok)]" />
        <AlertTriangle v-else-if="testStatus.status === 'warning'" class="w-4 h-4 shrink-0 text-[var(--status-warn)]" />
        <AlertTriangle v-else-if="testStatus.status === 'error'" class="w-4 h-4 shrink-0 text-[var(--status-err)]" />
        <span class="font-sans leading-relaxed">{{ testStatus.message }}</span>
      </div>
    </div>

    <!-- Modal Footer Actions -->
    <template #footer>
      <div class="w-full flex flex-wrap items-center justify-between gap-2.5">
        <button
          type="button"
          @click="testCurrentKey"
          :disabled="!hasValidInput || isTesting || isSaving"
          class="min-h-[44px] sm:min-h-[38px] px-4 py-2 rounded-[10px] border border-[var(--arc-hairline)] hover:border-[var(--arc-edge-strong)] bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] text-xs font-sans font-semibold transition flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer outline-none"
        >
          <RefreshCw class="w-3.5 h-3.5" :class="{ 'animate-spin': isTesting }" />
          <span>{{ isTesting ? 'Проверка...' : 'Проверить ключ' }}</span>
        </button>

        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            @click="handleClose"
            class="min-h-[44px] sm:min-h-[38px] px-4 py-2 rounded-[10px] border border-[var(--arc-hairline)] hover:border-[var(--arc-edge-strong)] bg-transparent text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] text-xs font-sans font-medium transition cursor-pointer outline-none"
          >
            Отмена
          </button>
          <button
            type="button"
            @click="handleSave(false)"
            :disabled="!hasValidInput || isSaving"
            class="min-h-[44px] sm:min-h-[38px] px-3.5 py-2 rounded-[10px] border border-[var(--arc-hairline)] hover:border-[var(--arc-edge-strong)] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] text-xs font-sans font-medium transition flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer outline-none"
          >
            <span>Сохранить без активации</span>
          </button>
          <button
            type="button"
            @click="handleSave(true)"
            :disabled="!hasValidInput || !isVerifiedForCurrentInput || isSaving"
            class="min-h-[44px] sm:min-h-[38px] px-5 py-2 rounded-[10px] bg-[var(--accent)] hover:opacity-90 text-[var(--arc-text-primary)] text-xs font-sans font-semibold transition flex items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer outline-none"
          >
            <Check class="w-3.5 h-3.5" />
            <span>{{ isSaving ? 'Сохранение...' : 'Сохранить и активировать' }}</span>
          </button>
        </div>
      </div>
    </template>
  </ArcModal>
</template>
