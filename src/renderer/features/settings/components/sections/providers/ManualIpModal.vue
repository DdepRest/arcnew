<script setup lang="ts">
import { ref, computed, watch, onUnmounted } from 'vue';
import { Server, Check, Globe, RefreshCw, Zap, Search } from 'lucide-vue-next';
import ArcModal from '../../../../../components/ui/ArcModal.vue';
import ArcToggle from '../../../../../components/ui/ArcToggle.vue';
import { useAiConfigStore } from '../../../../../stores/aiConfig';
import { normalizeOpenAiEndpoint } from '../../../../../../shared/utils/free-llm.util';
import { validateProviderEndpoint } from '../../../logic/provider-validation';
import { buildManualSavePlan } from '../../../logic/provider-identity';

const props = defineProps<{
  show: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:show', val: boolean): void;
  (e: 'connected', provider: any): void;
}>();

const aiStore = useAiConfigStore();

const providerName = ref('FreeLLMAPI');
const inputIp = ref('127.0.0.1:31415');
const apiKey = ref('');
const modelName = ref('auto');
const makeActive = ref(true);
const isTesting = ref(false);
const isScanning = ref(false);
const testFeedback = ref<{ status: 'success' | 'error'; message: string } | null>(null);
const pendingReplace = ref<{ id: string; name: string; endpoint: string } | null>(null);
let closeTimer: ReturnType<typeof setTimeout> | null = null;
const clearCloseTimer = () => { if (closeTimer) { clearTimeout(closeTimer); closeTimer = null; } };
watch(() => props.show, (open) => { if (!open) { clearCloseTimer(); pendingReplace.value = null; } });
onUnmounted(clearCloseTimer);

const quickPresets = [
  { label: 'FreeLLMAPI (31415)', host: '127.0.0.1:31415', name: 'FreeLLMAPI' },
  { label: 'FreeLLM (Alt 31416)', host: '127.0.0.1:31416', name: 'FreeLLMAPI' },
  { label: 'FreeAPILLM (3067)', host: '127.0.0.1:3067', name: 'FreeAPILLM' },
  { label: 'Ollama (11434)', host: '127.0.0.1:11434', name: 'Ollama' },
  { label: 'LM Studio (1234)', host: '127.0.0.1:1234', name: 'LM Studio' },
];

function selectPreset(preset: typeof quickPresets[0]) {
  inputIp.value = preset.host;
  providerName.value = preset.name;
  testFeedback.value = null;
}

async function scanForFreeLlm() {
  isScanning.value = true;
  testFeedback.value = null;
  try {
    const res = await aiStore.scanFreeLlm();
    if (res && res.found && res.port) {
      inputIp.value = `${res.host || '127.0.0.1'}:${res.port}`;
      providerName.value = 'FreeLLMAPI';
      testFeedback.value = {
        status: 'success',
        message: `Обнаружен запущенный FreeLLM на порту ${res.port}! Эндпоинт настроен автоматически.`
      };
    } else {
      testFeedback.value = {
        status: 'error',
        message: 'FreeLLM не найден на локальных портах 31415..31422. Убедитесь, что FreeLLM запущен.'
      };
    }
  } catch (err: any) {
    testFeedback.value = { status: 'error', message: err?.message || 'Ошибка автопоиска' };
  } finally {
    isScanning.value = false;
  }
}

const computedEndpoint = computed(() => {
  const val = inputIp.value.trim();
  if (!val) return '';
  return normalizeOpenAiEndpoint(val);
});

const endpointValidation = computed(() => validateProviderEndpoint(computedEndpoint.value));

watch([inputIp, providerName, modelName, apiKey], () => { pendingReplace.value = null; });

function getSavePlan(enabled: boolean, confirmedReplaceId?: string | null) {
  return buildManualSavePlan({
    providers: aiStore.providers,
    endpoint: computedEndpoint.value,
    name: providerName.value,
    model: modelName.value,
    apiKey: apiKey.value,
    makeActive: makeActive.value,
    enabled,
    confirmedReplaceId
  });
}

async function handleSaveDisabled() {
  clearCloseTimer();
  testFeedback.value = null;
  pendingReplace.value = null;
  if (!endpointValidation.value.valid) {
    testFeedback.value = { status: 'error', message: endpointValidation.value.error || 'Некорректный адрес эндпоинта.' };
    return;
  }
  isTesting.value = true;
  try {
    const plan = getSavePlan(false);
    const saveRes = await aiStore.saveProvider(plan.provider);
    if (saveRes && saveRes.success === false) {
      testFeedback.value = { status: 'error', message: saveRes.error || 'Не удалось сохранить профиль.' };
      return;
    }
    const preserved = plan.existing?.enabled ? ' Действующий рабочий профиль не затронут.' : '';
    testFeedback.value = {
      status: 'success',
      message: `Профиль сохранён в отключённом состоянии (не проверен).${preserved}`
    };
  } catch (err: any) {
    testFeedback.value = { status: 'error', message: err?.message || String(err) };
  } finally {
    isTesting.value = false;
  }
}

async function handleSaveAndConnect(confirmedReplaceId?: string | null) {
  clearCloseTimer();
  testFeedback.value = null;
  if (!endpointValidation.value.valid) {
    testFeedback.value = { status: 'error', message: endpointValidation.value.error || 'Некорректный адрес эндпоинта.' };
    return;
  }
  const plan = getSavePlan(true, confirmedReplaceId ?? null);
  isTesting.value = true;
  try {
    const testRes = await aiStore.testConnection({ ...plan.provider, id: `manual_test_${Date.now()}` });
    if (!testRes?.success) {
      pendingReplace.value = null;
      testFeedback.value = { status: 'error', message: testRes?.error || 'Сервер не ответил. Существующий профиль сохранён без изменений.' };
      return;
    }
    if (plan.mode === 'needs_replace_confirmation' && plan.existing) {
      pendingReplace.value = { id: plan.existing.id, name: plan.existing.name, endpoint: plan.existing.endpoint };
      testFeedback.value = { status: 'success', message: 'Связь проверена. Подтвердите замену существующего активного профиля.' };
      return;
    }
    const saveRes = await aiStore.saveProvider(plan.provider);
    if (saveRes && saveRes.success === false) {
      testFeedback.value = { status: 'error', message: saveRes.error || 'Связь проверена, но сохранить профиль не удалось.' };
      return;
    }
    pendingReplace.value = null;
    testFeedback.value = { status: 'success', message: 'Соединение установлено! Локальный шлюз сохранён и готов к работе.' };
    emit('connected', plan.provider);
    closeTimer = setTimeout(() => { closeTimer = null; emit('update:show', false); }, 1400);
  } catch (err: any) {
    testFeedback.value = { status: 'error', message: err?.message || String(err) };
  } finally {
    isTesting.value = false;
  }
}
</script>

<template>
  <ArcModal
    :show="show"
    @close="emit('update:show', false)"
    title="Ручной ввод IP (FreeLLM / OpenAI Gateway)"
    subtitle="Подключение локального или удалённого OpenAI-совместимого шлюза по IP"
    maxWidth="max-w-xl"
  >
    <template #title-prefix>
      <Globe class="w-4 h-4 text-[var(--status-ok)]" />
    </template>

    <div class="flex flex-col gap-4 text-xs font-sans">
      <!-- Quick Info Banner -->
      <div class="p-3 bg-[var(--arc-plane)] border border-[var(--status-ok)]/25 rounded-[12px] flex items-start gap-2.5">
        <Server class="w-4 h-4 text-[var(--status-ok)] shrink-0 mt-0.5" />
        <div class="flex flex-col gap-0.5">
          <span class="text-xs font-sans font-semibold text-[var(--status-ok)]">
            Прямое подключение к шлюзу
          </span>
          <span class="text-xs text-[var(--arc-text-secondary)] leading-relaxed">
            Укажите IP-адрес и порт локального роутера (FreeLLMAPI на порту 31415, 31416 или FreeAPILLM на 3067). Все запросы идут локально без передачи данных в облака.
          </span>
        </div>
      </div>

      <!-- Quick Preset Chips + Auto-scan Button -->
      <div class="flex flex-col gap-1.5">
        <div class="flex flex-wrap items-center justify-between gap-2">
          <span class="text-xs font-sans font-semibold text-[var(--arc-text-secondary)]">
            Быстрые шаблоны IP и портов
          </span>
          <button
            type="button"
            @click="scanForFreeLlm"
            :disabled="isScanning"
            class="min-h-[44px] sm:min-h-[32px] px-2.5 py-1 rounded-[7px] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] border border-[var(--arc-hairline)] hover:border-[var(--status-ok)]/45 text-xs font-sans font-medium text-[var(--status-ok)] flex items-center gap-1.5 cursor-pointer disabled:opacity-50 transition-colors"
          >
            <RefreshCw v-if="isScanning" class="w-3 h-3 animate-spin" />
            <Search v-else class="w-3 h-3" />
            <span>{{ isScanning ? 'Поиск...' : 'Автопоиск FreeLLM' }}</span>
          </button>
        </div>
        <div class="flex flex-wrap gap-2">
          <button
            v-for="preset in quickPresets"
            :key="preset.host"
            type="button"
            :aria-pressed="inputIp === preset.host"
            @click="selectPreset(preset)"
            class="min-h-[44px] sm:min-h-[32px] px-3 py-1 rounded-[8px] text-xs font-mono border transition-colors cursor-pointer flex items-center gap-1.5"
            :class="inputIp === preset.host 
              ? 'bg-[var(--arc-selected)] text-[var(--status-ok)] border-[var(--status-ok)]/45 font-bold' 
              : 'bg-[var(--arc-plane)] text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] border-[var(--arc-hairline)] hover:border-[var(--arc-edge-strong)]'"
          >
            <span>{{ preset.label }}</span>
          </button>
        </div>
      </div>

      <!-- Input: IP Address / Host -->
      <div class="flex flex-col gap-1.5">
        <label class="text-xs font-sans font-semibold text-[var(--arc-text-secondary)] flex items-center justify-between gap-2">
          <span>IP-адрес или хост с портом</span>
          <span class="font-mono text-[var(--status-ok)] font-normal">HTTP / WS</span>
        </label>
        <div class="relative flex items-center">
          <input
            v-model="inputIp"
            type="text"
            placeholder="127.0.0.1:31415 или http://127.0.0.1:31415/v1"
            class="w-full min-h-[44px] sm:min-h-[38px] bg-[var(--arc-input)] border border-[var(--arc-hairline)] focus:border-[var(--status-ok)] rounded-[10px] px-3.5 py-2 text-xs font-mono text-[var(--arc-text-primary)] placeholder-[var(--arc-text-hint)] focus:outline-none transition-colors"
          />
        </div>
        <span class="text-xs font-sans text-[var(--arc-text-muted)]">
          Поддерживается любой IP и порт: <code class="font-mono text-[var(--arc-text-secondary)]">127.0.0.1:31415</code>, <code class="font-mono text-[var(--arc-text-secondary)]">127.0.0.1:31416</code>, сеть <code class="font-mono text-[var(--arc-text-secondary)]">192.168.x.x:31415</code>.
        </span>
      </div>

      <!-- Live Resulting Endpoint Preview -->
      <div class="p-2.5 bg-[var(--arc-plane)] border rounded-[10px] flex flex-wrap items-center justify-between gap-2 text-xs"
        :class="endpointValidation.valid ? 'border-[var(--arc-hairline)]' : 'border-[var(--status-err)]/45'"
      >
        <div class="flex items-center gap-2 min-w-0">
          <span class="font-sans text-[var(--arc-text-muted)] shrink-0">Эндпоинт:</span>
          <span class="font-mono font-semibold truncate" :class="endpointValidation.valid ? 'text-[var(--status-ok)]' : 'text-[var(--status-err)]'">
            {{ computedEndpoint || 'не указан' }}
          </span>
        </div>
        <span v-if="endpointValidation.valid" class="px-2 py-0.5 rounded-[6px] bg-[var(--arc-block)] border border-[var(--status-ok)]/30 text-[var(--status-ok)] text-xs font-sans font-medium shrink-0">
          OpenAI-совместимый
        </span>
        <span v-else class="text-xs font-sans text-[var(--status-err)] shrink-0">
          {{ endpointValidation.error }}
        </span>
      </div>

      <!-- Input: API Key -->
      <div class="flex flex-col gap-1.5">
        <label class="text-xs font-sans font-semibold text-[var(--arc-text-secondary)] flex items-center justify-between gap-2">
          <span>Единый ключ API FreeLLM (Bearer Token)</span>
          <span class="text-[var(--arc-text-muted)] font-normal">Опционально</span>
        </label>
        <div class="relative flex items-center">
          <input
            v-model="apiKey"
            type="password"
            placeholder="freellmapi-72••••••••••••••••••••••••••••••••"
            class="w-full min-h-[44px] sm:min-h-[38px] bg-[var(--arc-input)] border border-[var(--arc-hairline)] focus:border-[var(--status-ok)] rounded-[10px] px-3.5 py-2 text-xs font-mono text-[var(--arc-text-primary)] placeholder-[var(--arc-text-hint)] focus:outline-none transition-colors"
          />
        </div>
        <span class="text-xs font-sans text-[var(--arc-text-muted)]">
          Используйте единый ключ из веб-панели FreeLLM API (вкладка Keys).
        </span>
      </div>

      <!-- Extra settings: Name and Model in 2 columns -->
      <div class="grid grid-cols-1 sm:grid-cols-2 gap-3 pt-1">
        <div class="flex flex-col gap-1">
          <span class="text-xs font-sans font-semibold text-[var(--arc-text-muted)]">
            Имя профиля
          </span>
          <input
            v-model="providerName"
            type="text"
            placeholder="FreeLLMAPI"
            class="min-h-[44px] sm:min-h-[36px] bg-[var(--arc-input)] border border-[var(--arc-hairline)] focus:border-[var(--accent)] rounded-[10px] px-3 py-1.5 text-xs text-[var(--arc-text-primary)] focus:outline-none transition-colors"
          />
        </div>

        <div class="flex flex-col gap-1">
          <span class="text-xs font-sans font-semibold text-[var(--arc-text-muted)]">
            Имя модели (ID)
          </span>
          <input
            v-model="modelName"
            type="text"
            placeholder="auto"
            class="min-h-[44px] sm:min-h-[36px] bg-[var(--arc-input)] border border-[var(--arc-hairline)] focus:border-[var(--accent)] rounded-[10px] px-3 py-1.5 text-xs font-mono text-[var(--arc-text-primary)] focus:outline-none transition-colors"
          />
        </div>
      </div>

      <!-- Toggle: Make Primary / Exclusive -->
      <div
        class="p-3 rounded-[12px] bg-[var(--arc-plane)] border transition-colors"
        :class="makeActive ? 'border-[rgba(var(--accent-rgb),0.45)]' : 'border-[var(--arc-hairline)] hover:border-[var(--arc-edge-strong)]'"
      >
        <ArcToggle
          v-model="makeActive"
          size="sm"
          label="Сделать активным приоритетным шлюзом"
          description="Все запросы диалога и чата будут сразу направляться на указанный IP."
          wrapper-class="w-full"
        />
      </div>

      <div v-if="pendingReplace" class="p-3 rounded-[12px] border border-[var(--status-warn)]/45 bg-[var(--arc-plane)] text-xs space-y-2">
        <p class="text-[var(--arc-text-primary)] leading-relaxed">
          Будет заменён активный профиль <span class="font-mono font-semibold">{{ pendingReplace.name }}</span> ({{ pendingReplace.endpoint }}).
        </p>
        <div class="flex flex-wrap gap-2">
          <button type="button" @click="handleSaveAndConnect(pendingReplace.id)" :disabled="isTesting" class="px-3 py-1.5 rounded-[8px] border border-[var(--status-warn)]/50 bg-[var(--arc-block)] text-[var(--status-warn)] font-semibold cursor-pointer">Подтвердить замену</button>
          <button type="button" @click="pendingReplace = null" class="px-3 py-1.5 rounded-[8px] border border-[var(--arc-hairline)] text-[var(--arc-text-muted)] cursor-pointer">Отмена</button>
        </div>
      </div>

      <!-- Test Feedback Status Banner -->
      <div 
        v-if="testFeedback" 
        class="p-3 rounded-[12px] border bg-[var(--arc-plane)] text-xs font-sans flex items-start gap-2 transition"
        :class="testFeedback.status === 'success' 
          ? 'border-[var(--status-ok)]/35 text-[var(--status-ok)]' 
          : 'border-[var(--status-err)]/35 text-[var(--status-err)]'"
      >
        <Check v-if="testFeedback.status === 'success'" class="w-4 h-4 text-[var(--status-ok)] shrink-0 mt-0.5" />
        <span v-else class="text-[var(--status-err)] font-bold shrink-0">!</span>
        <span class="leading-relaxed">{{ testFeedback.message }}</span>
      </div>
    </div>

    <!-- Modal Actions -->
    <template #footer>
      <div class="flex flex-wrap items-center justify-between gap-2.5 w-full">
        <button
          type="button"
          @click="emit('update:show', false)"
          class="min-h-[44px] sm:min-h-[38px] px-3.5 py-1.5 text-xs font-sans font-medium text-[var(--arc-text-muted)] hover:text-[var(--arc-text-primary)] transition-colors cursor-pointer"
        >
          Отмена
        </button>

        <div class="flex flex-wrap items-center gap-2">
          <button
            type="button"
            @click="handleSaveDisabled"
            :disabled="isTesting || !endpointValidation.valid"
            class="min-h-[44px] sm:min-h-[38px] px-3.5 py-2 rounded-[10px] bg-[var(--arc-block)] hover:bg-[var(--arc-hover)] text-[var(--arc-text-secondary)] hover:text-[var(--arc-text-primary)] border border-[var(--arc-hairline)] text-xs font-sans font-medium transition-colors cursor-pointer disabled:opacity-40"
          >
            Сохранить без активации
          </button>

          <button
            type="button"
            @click="handleSaveAndConnect()"
            :disabled="isTesting || !endpointValidation.valid"
            class="min-h-[44px] sm:min-h-[38px] px-4 py-2 rounded-[10px] bg-[var(--arc-plane)] hover:bg-[var(--arc-hover)] text-[var(--status-ok)] border border-[var(--status-ok)]/45 text-xs font-sans font-semibold transition-colors flex items-center gap-2 cursor-pointer disabled:opacity-40"
          >
            <RefreshCw v-if="isTesting" class="w-3.5 h-3.5 animate-spin" />
            <Zap v-else class="w-3.5 h-3.5" />
            <span>{{ isTesting ? 'Проверка связи...' : 'Проверить и активировать' }}</span>
          </button>
        </div>
      </div>
    </template>
  </ArcModal>
</template>
