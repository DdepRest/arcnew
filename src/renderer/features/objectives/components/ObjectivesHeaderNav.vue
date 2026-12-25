<template>
  <WorkspaceHeader
    title="Стратегические цели"
    subtitle="Управление системными и долгосрочными намерениями ядра A.R.C."
    :icon="Target"
    :padded="false"
    exit-test-id="objectives-exit-to-core"
  >
    <template #actions>
      <ArcButton
        @click="emit('update:showCreateForm', !showCreateForm)"
        variant="primary"
        size="sm"
      >
        <template #icon>
          <Plus class="w-3.5 h-3.5 shrink-0" />
        </template>
        {{ showCreateForm ? 'Скрыть форму' : 'Создать цель' }}
      </ArcButton>
    </template>

    <template #tabs>
      <WorkspaceTabStrip
        :model-value="activeSection"
        :tabs="sectionTabs"
        aria-label="Разделы стратегических целей"
        id-prefix="objectives-tab"
        @update:model-value="onSectionChange"
      />
    </template>
  </WorkspaceHeader>
</template>

<script setup lang="ts">
import { computed } from 'vue';
import { Plus, Target } from 'lucide-vue-next';
import ArcButton from '../../../components/ui/ArcButton.vue';
import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader.vue';
import WorkspaceTabStrip from '../../../components/workspace/WorkspaceTabStrip.vue';
import type { WorkspaceTabItem } from '../../../components/workspace/workspace-helpers';

type ObjectiveSection = 'goals' | 'topology' | 'diagnostics';

const props = defineProps<{
  activeSection: ObjectiveSection;
  showCreateForm: boolean;
  hasDraftObjective: boolean;
}>();

const emit = defineEmits<{
  (e: 'update:activeSection', section: ObjectiveSection): void;
  (e: 'update:showCreateForm', show: boolean): void;
}>();

const sectionTabs = computed<WorkspaceTabItem[]>(() => [
  { id: 'goals', label: 'ЦЕЛИ И РЕЗУЛЬТАТЫ' },
  {
    id: 'topology',
    label: 'КАРТА ТРАЕКТОРИЙ',
    dotClass: props.hasDraftObjective ? 'bg-[var(--status-warn)] animate-pulse' : undefined
  },
  { id: 'diagnostics', label: 'СИСТЕМНЫЙ АНАЛИЗ' }
]);

function onSectionChange(value: string) {
  emit('update:activeSection', value as ObjectiveSection);
}
</script>
