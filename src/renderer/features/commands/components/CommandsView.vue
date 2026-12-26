<template>
  <div class="h-full flex flex-col relative z-10 w-full bg-[var(--arc-plane)] text-[var(--arc-text-primary)] select-none">
    <!-- Header -->
    <WorkspaceHeader
      title="Система команд"
      subtitle="Голосовые навыки, макросы и быстрый запуск приложений"
      :icon="Command"
      exit-test-id="commands-exit-to-core"
    >
      <template #tabs>
        <WorkspaceTabStrip
          v-model="activeTab"
          :tabs="tabs"
          aria-label="Разделы системы команд"
          id-prefix="commands-tab"
        />
      </template>
    </WorkspaceHeader>

    <!-- Content Area -->
    <div class="flex-1 overflow-hidden relative">
      <div class="absolute inset-0 overflow-y-auto custom-scrollbar p-3 sm:p-6 lg:p-8">
        <!-- НАВЫКИ И МАКРОСЫ -->
        <SkillsTab 
          v-if="activeTab === 'skills'"
          :settingsStore="settingsStore"
          :skillsStore="skillsStore"
          :macrosStore="macrosStore"
          v-model:searchQuery="searchQuery"
          v-model:activeCmdId="activeCmdId"
          v-model:openMenuCmdId="openMenuCmdId"
          v-model:newTrigger="newTrigger"
          :filteredMacros="filteredMacros"
          :filteredSkills="filteredSkills"
          :macroPendingDeleteId="macroPendingDeleteId"
          @triggerImport="triggerImport"
          @handleImportMacro="handleImportMacro"
          @exportAllMacros="exportAllMacros"
          @exportMacro="exportMacro"
          @cloneMacro="cloneMacro"
          @requestDeleteMacro="requestDeleteMacro"
          @handleAddTrigger="handleAddTrigger"
        />

        <!-- ЛАУНЧЕР -->
        <LauncherTab 
          v-if="activeTab === 'launcher'"
          :settingsStore="settingsStore"
          :launcherStore="launcherStore"
          :folders="folders"
          :indexing="indexing"
        />
      </div>
    </div>

    <!-- Floating Undo Notification -->
    <UndoDeleteToast 
      :lastDeletedMacro="lastDeletedMacro"
      @undoDelete="undoDelete"
      @finalizeDelete="finalizeDelete"
    />
  </div>
</template>

<script setup lang="ts">
import { Command } from 'lucide-vue-next';
import { useCommandsView } from '../composables/useCommandsView';
import WorkspaceHeader from '../../../components/workspace/WorkspaceHeader.vue';
import WorkspaceTabStrip from '../../../components/workspace/WorkspaceTabStrip.vue';
import SkillsTab from './commandsView/SkillsTab.vue';
import LauncherTab from './commandsView/LauncherTab.vue';
import UndoDeleteToast from './commandsView/UndoDeleteToast.vue';

const {
  settingsStore,
  skillsStore,
  launcherStore,
  macrosStore,
  folders,
  indexing,
  tabs,
  activeTab,
  activeCmdId,
  openMenuCmdId,
  newTrigger,
  searchQuery,
  macroPendingDeleteId,
  lastDeletedMacro,
  filteredMacros,
  filteredSkills,
  requestDeleteMacro,
  undoDelete,
  finalizeDelete,
  cloneMacro,
  exportMacro,
  exportAllMacros,
  triggerImport,
  handleImportMacro,
  handleAddTrigger
} = useCommandsView();
</script>
