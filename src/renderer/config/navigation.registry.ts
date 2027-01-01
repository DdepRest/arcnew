import { TAB_REGISTRY, type TabName } from '../../shared/types/ui';
import {
  MODULES_CAPABILITY_DEFINITIONS,
  type CapabilityEntrypoint,
  type CapabilityLifecycleState,
  type ModuleCapabilityDefinition
} from '../../shared/config/modules-capability.registry';

export type NavSlot = 'core' | 'chat' | 'tasks' | 'modules' | 'settings';

export type NavItemGroup = 'primary' | 'workspace' | 'capability' | 'roadmap' | 'legacy';

export type NavIconKey =
  | 'core'
  | 'chat'
  | 'modules'
  | 'objectives'
  | 'tasks'
  | 'files'
  | 'orchestrator'
  | 'agents'
  | 'memory'
  | 'tools'
  | 'skills'
  | 'architecture'
  | 'scenarios'
  | 'commands'
  | 'observability'
  | 'sandbox'
  | 'settings'
  | 'vision'
  | 'transcription'
  | 'qa'
  | 'updates';

export interface NavRedirectTarget {
  kind: 'settings';
  tab: 'updates';
  sectionId: 'section-updates-latest';
}

export interface NavPresentationDef {
  id: TabName;
  labelRu: string;
  labelEn: string;
  /** Exact legacy Core TabBar label preserved from TAB_REGISTRY. */
  tabBarLabel: string;
  descriptionRu: string;
  iconKey: NavIconKey;
  group: NavItemGroup;
  capabilityId?: string;
  redirectTarget?: NavRedirectTarget;
  showInGlobalRail: boolean;
  showInMobileNav: boolean;
  showInSpotlight: boolean;
  allowGlobalPin: boolean;
}

export interface TabAvailability {
  lifecycleState: CapabilityLifecycleState;
  isAvailable: boolean;
  entrypoint: CapabilityEntrypoint | null;
}

export const MOBILE_NAV_SLOTS: readonly NavSlot[] = [
  'core',
  'chat',
  'tasks',
  'modules',
  'settings'
];

/**
 * Presentation-only navigation registry.
 * Does NOT duplicate lifecycle/implementation truth: availability and real entrypoints
 * are derived dynamically from MODULES_CAPABILITY_DEFINITIONS.
 *
 * Legacy note: `updates` is excluded from new non-Core surfaces (GlobalNavRail,
 * MobileNavBar, global pinning options) and routed by SpotlightSearch to
 * Settings -> Updates (`section-updates-latest`). Core TabBar retains its legacy
 * `updates` entries verbatim as an explicit backward-compatibility exception.
 */
export const NAVIGATION_ITEMS: Record<TabName, NavPresentationDef> = {
  core: {
    id: 'core',
    labelRu: 'Ядро',
    labelEn: 'Core',
    tabBarLabel: TAB_REGISTRY.core,
    descriptionRu: 'Главный экран управления и 3D-Реактор',
    iconKey: 'core',
    group: 'primary',
    showInGlobalRail: true,
    showInMobileNav: true,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  chat: {
    id: 'chat',
    labelRu: 'Диалог',
    labelEn: 'Chat',
    tabBarLabel: TAB_REGISTRY.chat,
    descriptionRu: 'Основной канал общения с A.R.C.',
    iconKey: 'chat',
    group: 'primary',
    capabilityId: 'ai-chat',
    showInGlobalRail: true,
    showInMobileNav: true,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  tasks: {
    id: 'tasks',
    labelRu: 'Задачи',
    labelEn: 'Tasks',
    tabBarLabel: TAB_REGISTRY.tasks,
    descriptionRu: 'Активные задачи, спринты и расписание',
    iconKey: 'tasks',
    group: 'primary',
    capabilityId: 'tasks-engine',
    showInGlobalRail: true,
    showInMobileNav: true,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  objectives: {
    id: 'objectives',
    labelRu: 'Цели',
    labelEn: 'Objectives',
    tabBarLabel: TAB_REGISTRY.objectives,
    descriptionRu: 'Стратегические цели и декомпозиция',
    iconKey: 'objectives',
    group: 'workspace',
    capabilityId: 'strategic-objectives',
    showInGlobalRail: true,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  files: {
    id: 'files',
    labelRu: 'Файлы',
    labelEn: 'Files',
    tabBarLabel: TAB_REGISTRY.files,
    descriptionRu: 'Проводник рабочих файлов',
    iconKey: 'files',
    group: 'workspace',
    showInGlobalRail: true,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  memory: {
    id: 'memory',
    labelRu: 'Память',
    labelEn: 'Memory',
    tabBarLabel: TAB_REGISTRY.memory,
    descriptionRu: 'База фактов и долговременная память',
    iconKey: 'memory',
    group: 'workspace',
    capabilityId: 'memory-engine',
    showInGlobalRail: true,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  commands: {
    id: 'commands',
    labelRu: 'Команды',
    labelEn: 'Commands',
    tabBarLabel: TAB_REGISTRY.commands,
    descriptionRu: 'Макросы, навыки и сценарии автоматизации',
    iconKey: 'commands',
    group: 'workspace',
    capabilityId: 'scenarios',
    showInGlobalRail: true,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  transcription: {
    id: 'transcription',
    labelRu: 'Аудио',
    labelEn: 'Audio',
    tabBarLabel: TAB_REGISTRY.transcription,
    descriptionRu: 'Транскрибация и речевой контур',
    iconKey: 'transcription',
    group: 'workspace',
    capabilityId: 'speech-stt',
    showInGlobalRail: true,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  vision: {
    id: 'vision',
    labelRu: 'Обзор',
    labelEn: 'Vision',
    tabBarLabel: TAB_REGISTRY.vision,
    descriptionRu: 'Камера и визуальная наблюдаемость',
    iconKey: 'vision',
    group: 'workspace',
    capabilityId: 'observability',
    showInGlobalRail: true,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  qa: {
    id: 'qa',
    labelRu: 'QA',
    labelEn: 'QA',
    tabBarLabel: TAB_REGISTRY.qa,
    descriptionRu: 'Автономный QA Host, планы проверок и библиотека регрессии',
    iconKey: 'qa',
    group: 'workspace',
    showInGlobalRail: true,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  modules: {
    id: 'modules',
    labelRu: 'Модули',
    labelEn: 'Modules',
    tabBarLabel: TAB_REGISTRY.modules,
    descriptionRu: 'Обзор подсистем, пинов и дорожной карты',
    iconKey: 'modules',
    group: 'primary',
    showInGlobalRail: true,
    showInMobileNav: true,
    showInSpotlight: true,
    allowGlobalPin: false
  },
  settings: {
    id: 'settings',
    labelRu: 'Настройки',
    labelEn: 'Settings',
    tabBarLabel: TAB_REGISTRY.settings,
    descriptionRu: 'Конфигурация ядра, ИИ, голоса и системы',
    iconKey: 'settings',
    group: 'primary',
    showInGlobalRail: true,
    showInMobileNav: true,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  orchestrator: {
    id: 'orchestrator',
    labelRu: 'Оркестратор',
    labelEn: 'Orchestrator',
    tabBarLabel: TAB_REGISTRY.orchestrator,
    descriptionRu: 'Маршрутизация локальных и облачных моделей',
    iconKey: 'orchestrator',
    group: 'capability',
    capabilityId: 'orchestrator',
    showInGlobalRail: false,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  skills: {
    id: 'skills',
    labelRu: 'Навыки',
    labelEn: 'Skills',
    tabBarLabel: TAB_REGISTRY.skills,
    descriptionRu: 'Реестр процедурных навыков',
    iconKey: 'skills',
    group: 'capability',
    capabilityId: 'skills',
    showInGlobalRail: false,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  scenarios: {
    id: 'scenarios',
    labelRu: 'Сценарии',
    labelEn: 'Scenarios',
    tabBarLabel: TAB_REGISTRY.scenarios,
    descriptionRu: 'Редактор логики и сценариев',
    iconKey: 'scenarios',
    group: 'capability',
    capabilityId: 'scenarios',
    showInGlobalRail: false,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  observability: {
    id: 'observability',
    labelRu: 'Наблюдаемость',
    labelEn: 'Observability',
    tabBarLabel: TAB_REGISTRY.observability,
    descriptionRu: 'Мониторинг нагрузки и логов',
    iconKey: 'observability',
    group: 'capability',
    capabilityId: 'observability',
    showInGlobalRail: false,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  agents: {
    id: 'agents',
    labelRu: 'Агенты',
    labelEn: 'Agents',
    tabBarLabel: TAB_REGISTRY.agents,
    descriptionRu: 'Автономные агенты (запланировано)',
    iconKey: 'agents',
    group: 'roadmap',
    capabilityId: 'agents',
    showInGlobalRail: false,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  tools: {
    id: 'tools',
    labelRu: 'Утилиты',
    labelEn: 'Tools',
    tabBarLabel: TAB_REGISTRY.tools,
    descriptionRu: 'MCP и системные утилиты (запланировано)',
    iconKey: 'tools',
    group: 'roadmap',
    capabilityId: 'tools-mcp',
    showInGlobalRail: false,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  architecture: {
    id: 'architecture',
    labelRu: 'Архитектура',
    labelEn: 'Architecture',
    tabBarLabel: TAB_REGISTRY.architecture,
    descriptionRu: 'Топология ядра (запланировано)',
    iconKey: 'architecture',
    group: 'roadmap',
    capabilityId: 'architecture',
    showInGlobalRail: false,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  sandbox: {
    id: 'sandbox',
    labelRu: 'Песочница',
    labelEn: 'Sandbox',
    tabBarLabel: TAB_REGISTRY.sandbox,
    descriptionRu: 'Изолированная среда (запланировано)',
    iconKey: 'sandbox',
    group: 'roadmap',
    capabilityId: 'sandbox',
    showInGlobalRail: false,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: true
  },
  updates: {
    id: 'updates',
    labelRu: 'Обновления',
    labelEn: 'Updates',
    tabBarLabel: TAB_REGISTRY.updates,
    descriptionRu: 'Открывается в Настройки → Обновления',
    iconKey: 'updates',
    group: 'legacy',
    redirectTarget: {
      kind: 'settings',
      tab: 'updates',
      sectionId: 'section-updates-latest'
    },
    showInGlobalRail: false,
    showInMobileNav: false,
    showInSpotlight: true,
    allowGlobalPin: false
  }
};

export const GLOBAL_RAIL_ORDER: readonly TabName[] = [
  'core',
  'chat',
  'tasks',
  'objectives',
  'files',
  'memory',
  'commands',
  'transcription',
  'vision',
  'qa',
  'modules',
  'settings'
];

export const SPOTLIGHT_ORDER: readonly TabName[] = [
  'core',
  'chat',
  'objectives',
  'tasks',
  'files',
  'orchestrator',
  'agents',
  'memory',
  'tools',
  'skills',
  'architecture',
  'scenarios',
  'commands',
  'observability',
  'sandbox',
  'settings',
  'vision',
  'transcription',
  'qa',
  'modules',
  'updates'
];

const CAPABILITY_BY_ID = new Map<string, ModuleCapabilityDefinition>(
  MODULES_CAPABILITY_DEFINITIONS.map((def) => [def.id, def])
);

export function resolveCapabilityForTab(tab: TabName): ModuleCapabilityDefinition | null {
  const item = NAVIGATION_ITEMS[tab];
  if (!item?.capabilityId) return null;
  return CAPABILITY_BY_ID.get(item.capabilityId) ?? null;
}

export function getTabAvailability(tab: TabName): TabAvailability {
  const cap = resolveCapabilityForTab(tab);
  if (!cap) {
    return {
      lifecycleState: 'implemented',
      isAvailable: true,
      entrypoint: { tab }
    };
  }
  return {
    lifecycleState: cap.lifecycleState,
    isAvailable: cap.lifecycleState === 'implemented' && cap.entrypoint !== null,
    entrypoint: cap.entrypoint ? { ...cap.entrypoint } : null
  };
}

export function getGlobalRailItems(): NavPresentationDef[] {
  return GLOBAL_RAIL_ORDER
    .map((id) => NAVIGATION_ITEMS[id])
    .filter((item) => item.showInGlobalRail && getTabAvailability(item.id).isAvailable);
}

export function getMobileNavItems(): NavPresentationDef[] {
  return MOBILE_NAV_SLOTS
    .map((id) => NAVIGATION_ITEMS[id])
    .filter((item) => item.showInMobileNav);
}

export function getSpotlightNavigationItems(): NavPresentationDef[] {
  return SPOTLIGHT_ORDER
    .map((id) => NAVIGATION_ITEMS[id])
    .filter((item) => item.showInSpotlight);
}

export function getPinnableTabNames(): TabName[] {
  return (Object.keys(NAVIGATION_ITEMS) as TabName[]).filter(
    (id) => NAVIGATION_ITEMS[id].allowGlobalPin
  );
}

export function resolveActiveNavSlot(activeTab: TabName): NavSlot {
  if (activeTab === 'core') return 'core';
  if (activeTab === 'chat') return 'chat';
  if (activeTab === 'tasks') return 'tasks';
  if (activeTab === 'settings' || activeTab === 'updates' || activeTab === 'orchestrator') {
    return 'settings';
  }
  return 'modules';
}

/**
 * Resolves the single GlobalNavRail item to highlight for any active TabName.
 * Indirect capability entrypoints highlight their real host workspace; planned
 * or hidden roadmap tabs fall back to `modules`.
 */
export function resolveGlobalRailActiveId(activeTab: TabName): TabName {
  if (activeTab === 'updates' || activeTab === 'orchestrator') return 'settings';
  if (activeTab === 'skills' || activeTab === 'scenarios') return 'commands';
  if (activeTab === 'observability') return 'vision';
  const def = NAVIGATION_ITEMS[activeTab];
  if (def?.showInGlobalRail && getTabAvailability(activeTab).isAvailable) {
    return activeTab;
  }
  return 'modules';
}
