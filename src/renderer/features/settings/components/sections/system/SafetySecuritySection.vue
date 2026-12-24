<template>
  <section id="section-safety" class="scroll-mt-14 flex flex-col gap-6 text-[var(--arc-text-primary)]">
    <SettingsSectionHeader
      variant="workspace"
      categoryLabel="Система"
      title="Безопасность"
      description="Защита файлов, системных команд и сохранность секретных ключей."
      :statusLabel="store.requireConfirm ? 'ПОДТВЕРЖДЕНИЕ ВКЛ' : 'БЕЗ ЗАПРОСА'"
      :statusTone="store.requireConfirm ? 'accent' : 'warn'"
      blockCountText="1 группа"
      :compactOnMobile="true"
      :icon="Shield"
    />

    <div class="flex flex-col gap-7">
      <SettingsGroup
        indexLabel="01"
        title="Подтверждение опасных действий"
        description="Контроль операций с файлами, системными командами и хранилищем ключей."
        :badgeText="store.requireConfirm ? 'Строгий режим' : 'Без запроса'"
      >
        <SettingsBlock title="Политики защиты" subtitle="Контроль перед выполнением">
          <SettingsRow
            id="system.safety.confirm_destructive"
            label="Запрашивать подтверждение перед удалением"
            description="Всегда спрашивать разрешение перед удалением файлов, перезаписью данных или изменением системных параметров."
            data-search="подтверждение деструктивных действий safety confirm destructive удаление файлов"
          >
            <ArcToggle v-model="store.requireConfirm" />
          </SettingsRow>

          <SettingsRow
            id="system.safety.shell"
            label="Запуск команд терминала"
            description="Политика выполнения системных скриптов и команд."
            termTitle="Shell / CLI"
            data-search="выполнение терминальных shell команд cli scripts safety shell терминал"
          >
            <StatusBadge status="warn" label="Ручное подтверждение" />
          </SettingsRow>

          <SettingsRow
            id="system.safety.vault"
            label="Хранилище секретных ключей"
            :description="vaultBackend ? `Механизм шифрования: ${vaultBackend}` : 'Проверка состояния системного хранилища ключей.'"
            data-search="хранилище секретов ключи api dpapi safeStorage"
          >
            <StatusBadge :status="vaultBadgeStatus" :label="vaultBadgeLabel" />
          </SettingsRow>

          <div class="px-3.5 sm:px-5 py-3 border-t border-[var(--arc-divider)] flex flex-wrap items-center justify-between gap-3 bg-[var(--arc-well)]">
            <span class="text-xs text-[var(--arc-text-hint)]">
              Резервное копирование базы данных (без ключей):
            </span>
            <CrossLink tab="system" sectionId="section-storage" label="Открыть «Данные и хранилище»" />
          </div>
        </SettingsBlock>
      </SettingsGroup>
    </div>
  </section>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue';
import { useSettingsStore } from '../../../stores/settings.store';
import SettingsSectionHeader from '../../SettingsSectionHeader.vue';
import SettingsGroup from '../../primitives/SettingsGroup.vue';
import SettingsBlock from '../../primitives/SettingsBlock.vue';
import SettingsRow from '../../primitives/SettingsRow.vue';
import StatusBadge from '../../primitives/StatusBadge.vue';
import CrossLink from '../../primitives/CrossLink.vue';
import ArcToggle from '../../../../../components/ui/ArcToggle.vue';
import { Shield } from 'lucide-vue-next';

const store = useSettingsStore();
const vaultState = ref<'checking' | 'dpapi' | 'memory-only' | 'unavailable'>('checking');
const vaultBackend = ref<string>('');

const vaultBadgeStatus = computed<'ok' | 'warn' | 'off'>(() => {
  if (vaultState.value === 'dpapi') return 'ok';
  if (vaultState.value === 'memory-only' || vaultState.value === 'checking') return 'warn';
  return 'off';
});

const vaultBadgeLabel = computed(() => {
  if (vaultState.value === 'dpapi') return 'Зашифровано (DPAPI)';
  if (vaultState.value === 'memory-only') return 'Только в памяти';
  if (vaultState.value === 'checking') return 'Проверка...';
  return 'Не проверено';
});

onMounted(async () => {
  const api = typeof window !== 'undefined' ? (window as any).api : null;
  if (typeof api?.getDbStatus !== 'function') {
    vaultState.value = 'unavailable';
    return;
  }
  try {
    const status = await api.getDbStatus();
    if (status?.security?.available === true) {
      vaultState.value = 'dpapi';
      vaultBackend.value = status.security.backend || 'safeStorage';
    } else if (status?.security?.available === false) {
      vaultState.value = 'memory-only';
      vaultBackend.value = status.security.backend || 'session_memory_only';
    } else {
      vaultState.value = 'unavailable';
    }
  } catch {
    vaultState.value = 'unavailable';
  }
});
</script>
