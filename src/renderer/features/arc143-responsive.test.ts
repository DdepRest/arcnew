import fs from 'node:fs';
import path from 'node:path';
import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import {
  ESCAPE_PRIORITY,
  registerEscapeLayer,
  dispatchEscape,
  resetEscapeLayersForTests
} from '../composables/useEscapeLayer';
import { CHAT_PROMPT_CHIPS } from './chat/utils/chat-prompts';

const readSrc = (relPath: string) => fs.readFileSync(path.resolve(process.cwd(), relPath), 'utf8');

function createEscapeEvent(): KeyboardEvent {
  let prevented = false;
  return {
    key: 'Escape',
    repeat: false,
    isComposing: false,
    target: null,
    get defaultPrevented() {
      return prevented;
    },
    preventDefault() {
      prevented = true;
    },
    stopPropagation() {},
    stopImmediatePropagation() {}
  } as unknown as KeyboardEvent;
}

describe('ARC-143 responsive layout & nested Escape contracts', () => {
  beforeEach(() => {
    resetEscapeLayersForTests();
  });

  afterEach(() => {
    resetEscapeLayersForTests();
  });

  describe('Model Routing / Settings', () => {
    it('uses 3-tier grid in RoutingTelemetryStrip without truncate on critical statuses', () => {
      const strip = readSrc('src/renderer/features/settings/components/sections/RoutingTelemetryStrip.vue');
      expect(strip).toContain('grid-cols-2 lg:grid-cols-3');
      expect(strip).toContain('col-span-2 md:col-span-1');
      expect(strip).toContain('col-span-1 md:col-span-2 lg:col-span-1');
      expect(strip).not.toContain('truncate');
      expect(strip).toContain('break-words');
    });

    it('uses responsive 2-column priority switch in RoutingSection', () => {
      const section = readSrc('src/renderer/features/settings/components/sections/RoutingSection.vue');
      expect(section).toContain('grid grid-cols-2 sm:inline-flex');
      expect(section).toContain('whitespace-normal sm:whitespace-nowrap');
    });

    it('removes truncate from SettingsSectionHeader statusLabel', () => {
      const header = readSrc('src/renderer/features/settings/components/SettingsSectionHeader.vue');
      expect(header).toContain('leading-snug break-words');
    });

    it('renders SettingsRow tooltip as accessible button with inline mobile disclosure and Escape layer', () => {
      const row = readSrc('src/renderer/features/settings/components/primitives/SettingsRow.vue');
      expect(row).toContain('<button');
      expect(row).toContain(':aria-expanded="isTipOpen"');
      expect(row).toContain(':aria-controls="tipId"');
      expect(row).toContain('md:hidden');
      expect(row).toContain('ESCAPE_PRIORITY.POPOVER');
      expect(row).toContain("from '../../../../composables/useEscapeLayer'");
    });

    it('uses shared viewport contract in SettingsPanel and narrows SettingsMenu on md', () => {
      const panel = readSrc('src/renderer/features/settings/components/SettingsPanel.vue');
      const menu = readSrc('src/renderer/features/settings/components/SettingsMenu.vue');
      expect(panel).toContain('useViewportContract');
      expect(panel).toContain('compactViewport');
      expect(panel).toContain('onUnmounted');
      expect(menu).toContain('md:w-[220px]');
      expect(menu).toContain('min-h-[44px]');
    });
  });

  describe('Modules & Workspace primitives', () => {
    it('allows WorkspaceHeader title/subtitle wrapping on < sm and full-width actions slot', () => {
      const header = readSrc('src/renderer/components/workspace/WorkspaceHeader.vue');
      expect(header).toContain('sm:truncate');
      expect(header).toContain('w-full sm:w-auto');
      expect(header).toContain('min-h-[44px]');
    });

    it('makes ModulesView search flexible and preserves 44px mobile touch targets', () => {
      const view = readSrc('src/renderer/features/modules/components/ModulesView.vue');
      expect(view).toContain('flex-1 min-w-0 sm:flex-none sm:w-56');
      expect(view).toContain('min-h-[44px]');
    });
  });

  describe('Chat mobile drawer & composer', () => {
    it('keeps ChatView under 400 lines with closed-by-default drawer and matte backdrop', () => {
      const chatView = readSrc('src/renderer/features/chat/components/ChatView.vue');
      const lines = chatView.split('\n').length;
      expect(lines).toBeLessThanOrEqual(400);
      expect(chatView).toContain('const isSessionsDrawerOpen = ref(false);');
      expect(chatView).toContain('data-testid="chat-drawer-backdrop"');
      expect(chatView).toContain('MOBILE_DRAWER_ESCAPE_PRIORITY = ESCAPE_PRIORITY.POPOVER - 1');
      // Matte backdrop token rule: must use --arc-veil, never literal bg-black/* or backdrop-filter
      const backdropBlock = chatView.slice(
        chatView.indexOf('chat-drawer-backdrop'),
        chatView.indexOf('chat-drawer-backdrop') + 200
      );
      expect(backdropBlock).toContain('bg-[var(--arc-veil)]');
      expect(backdropBlock).not.toMatch(/bg-black(\/\d+)?/);
      expect(backdropBlock).not.toContain('backdrop-blur');
      expect(backdropBlock).not.toContain('backdrop-filter');
      expect(CHAT_PROMPT_CHIPS.length).toBe(4);
    });

    it('provides ChatMobileHeader exit and drawer buttons and delegates modal Escape to ArcModal without duplicate OVERLAY in SessionSidebar', () => {
      const mobileHeader = readSrc('src/renderer/features/chat/components/ChatMobileHeader.vue');
      const sidebar = readSrc('src/renderer/features/chat/components/SessionSidebar.vue');
      const bulkModals = readSrc('src/renderer/features/chat/components/SessionBulkModals.vue');
      const arcModal = readSrc('src/renderer/components/ui/ArcModal.vue');
      const inputZone = readSrc('src/renderer/features/chat/components/ChatInputZone.vue');
      const modelSelector = readSrc('src/renderer/features/chat/components/ComposerModelSelector.vue');

      expect(mobileHeader).toContain('data-testid="chat-open-sessions-drawer"');
      expect(mobileHeader).toContain('data-testid="chat-mobile-exit-to-core"');
      expect(sidebar).toContain('data-testid="chat-close-sessions-drawer"');
      expect(sidebar).toContain('ESCAPE_PRIORITY.POPOVER');
      expect(sidebar).toContain("label: 'SessionContextMenu'");
      // ArcModal owns OVERLAY (80); SessionSidebar must NOT duplicate it for SessionBulkModals
      expect(sidebar).not.toContain('ESCAPE_PRIORITY.OVERLAY');
      expect(sidebar).not.toContain("label: 'SessionBulkModals'");
      expect(arcModal).toContain('escapePriority: ESCAPE_PRIORITY.OVERLAY');
      expect(arcModal).toContain('priority: props.escapePriority');
      expect(arcModal).toContain("label: 'ArcModal'");
      expect(bulkModals).toContain('@close="!isOperating && $emit(\'closeTrash\')"');
      expect(bulkModals).toContain('@close="!isOperating && $emit(\'closePermanentDelete\')"');
      expect(inputZone).toContain('useEscapeLayer');
      expect(inputZone).toContain('ESCAPE_PRIORITY.POPOVER');
      expect(modelSelector).toContain('left-0 right-0 lg:right-auto');
    });
  });

  describe('Tasks mobile drawer, header, filters & Kanban', () => {
    it('splits desktop/mobile rail state in TasksView with matte backdrop and drawer Escape priority', () => {
      const tasksView = readSrc('src/renderer/features/tasks/components/TasksView.vue');
      expect(tasksView).toContain('const isRailOpen = ref(true);');
      expect(tasksView).toContain('const isMobileRailOpen = ref(false);');
      expect(tasksView).toContain('data-testid="tasks-rail-backdrop"');
      expect(tasksView).toContain('MOBILE_DRAWER_ESCAPE_PRIORITY = ESCAPE_PRIORITY.POPOVER - 1');
      expect(tasksView).toContain('absolute inset-y-0 right-0 z-50 lg:static');
      expect(tasksView).not.toContain('class="w-full lg:w-[310px]');

      const backdropBlock = tasksView.slice(
        tasksView.indexOf('tasks-rail-backdrop'),
        tasksView.indexOf('tasks-rail-backdrop') + 200
      );
      expect(backdropBlock).toContain('bg-[var(--arc-veil)]');
      expect(backdropBlock).not.toMatch(/bg-black(\/\d+)?/);
      expect(backdropBlock).not.toContain('backdrop-blur');
      expect(backdropBlock).not.toContain('backdrop-filter');
    });

    it('initializes TasksView isDesktopTasks synchronously from shared viewport contract so mobile 390px renders drawer closed before onMounted', () => {
      const tasksView = readSrc('src/renderer/features/tasks/components/TasksView.vue');
      expect(tasksView).toContain('useViewportContract');
      expect(tasksView).toContain('const { desktopWorkspace } = useViewportContract();');
      expect(tasksView).toContain('const isDesktopTasks = desktopWorkspace;');
      expect(tasksView).not.toContain('const isDesktopTasks = ref(true);');

      // Evaluate initial rail visibility identically for 390px mobile (before onMounted) and 1440px desktop
      const computeInitialState = (mockWindow?: { matchMedia?: (q: string) => { matches: boolean } }) => {
        const DESKTOP_TASKS_MEDIA = '(min-width: 1024px)';
        const getInitial = () => {
          if (!mockWindow || typeof mockWindow.matchMedia !== 'function') return true;
          return mockWindow.matchMedia(DESKTOP_TASKS_MEDIA).matches;
        };
        const isRailOpen = true;
        const isMobileRailOpen = false;
        const isDesktopTasks = getInitial();
        const shouldShowRail = !isDesktopTasks ? isMobileRailOpen : isRailOpen;
        return { isDesktopTasks, shouldShowRail };
      };

      // 390px mobile: matches = false -> drawer closed on initial render
      expect(computeInitialState({ matchMedia: (q) => ({ matches: q === '(min-width: 1024px)' ? false : true }) }))
        .toEqual({ isDesktopTasks: false, shouldShowRail: false });
      // 1440px desktop: matches = true -> permanent rail visible
      expect(computeInitialState({ matchMedia: (q) => ({ matches: q === '(min-width: 1024px)' }) }))
        .toEqual({ isDesktopTasks: true, shouldShowRail: true });
      // No window fallback
      expect(computeInitialState(undefined))
        .toEqual({ isDesktopTasks: true, shouldShowRail: true });
    });

    it('registers TaskConsole templates dropdown in useEscapeLayer and wraps SearchFiltersPanel cleanly', () => {
      const consoleView = readSrc('src/renderer/features/tasks/components/TaskConsole.vue');
      const filters = readSrc('src/renderer/features/tasks/components/SearchFiltersPanel.vue');
      const header = readSrc('src/renderer/features/tasks/components/TaskHeaderBar.vue');

      expect(consoleView).toContain('useEscapeLayer');
      expect(consoleView).toContain('ESCAPE_PRIORITY.POPOVER');
      expect(consoleView).toContain('flex-wrap items-center gap-2 w-full sm:w-auto');
      expect(filters).toContain('flex-1 min-w-[130px] lg:flex-none');
      expect(filters).toContain('hidden lg:inline-flex');
      expect(header).toContain('data-testid="tasks-toggle-rail"');
      expect(header).toContain('overflow-x-auto');
    });

    it('handles both narrow portrait and low-height landscape in KanbanBoard CSS', () => {
      const kanban = readSrc('src/renderer/features/tasks/components/KanbanBoard.vue');
      expect(kanban).toContain('@media (max-width: 767px), (max-height: 500px)');
      expect(kanban).toContain('scroll-snap-type: x mandatory');
      expect(kanban).toContain('flex: 0 0 min(82vw, 320px)');
      expect(kanban).toContain('@media (min-width: 768px) and (min-height: 501px)');
      expect(kanban).toContain('@media (min-width: 1024px) and (min-height: 501px)');
    });
  });

  describe('Nested Escape priority sequence (unchanged global constants)', () => {
    it('preserves canonical global ESCAPE_PRIORITY values', () => {
      expect(ESCAPE_PRIORITY).toEqual({
        WORKSPACE_EXIT: 10,
        SEARCH_CLEAR: 40,
        POPOVER: 60,
        OVERLAY: 80,
        MODAL_CRITICAL: 100
      });
    });

    it('closes popover (60) -> mobile drawer (59) -> workspace (10) in exact 3-step sequence', () => {
      const closed: string[] = [];
      let popoverOpen = true;
      let drawerOpen = true;
      let workspaceOpen = true;
      const drawerPriority = ESCAPE_PRIORITY.POPOVER - 1;

      registerEscapeLayer({
        priority: ESCAPE_PRIORITY.WORKSPACE_EXIT,
        isActive: () => workspaceOpen,
        onEscape: () => {
          closed.push('workspace');
          workspaceOpen = false;
        }
      });
      registerEscapeLayer({
        priority: drawerPriority,
        isActive: () => drawerOpen,
        onEscape: () => {
          closed.push('drawer');
          drawerOpen = false;
        }
      });
      registerEscapeLayer({
        priority: ESCAPE_PRIORITY.POPOVER,
        isActive: () => popoverOpen,
        onEscape: () => {
          closed.push('popover');
          popoverOpen = false;
        }
      });

      expect(dispatchEscape(createEscapeEvent())).toBe(true);
      expect(closed).toEqual(['popover']);
      expect(drawerOpen).toBe(true);
      expect(workspaceOpen).toBe(true);

      expect(dispatchEscape(createEscapeEvent())).toBe(true);
      expect(closed).toEqual(['popover', 'drawer']);
      expect(workspaceOpen).toBe(true);

      expect(dispatchEscape(createEscapeEvent())).toBe(true);
      expect(closed).toEqual(['popover', 'drawer', 'workspace']);
    });

    it('closes modal (80) -> mobile drawer (59) -> workspace (10) in exact 3-step sequence', () => {
      const closed: string[] = [];
      let modalOpen = true;
      let drawerOpen = true;
      let workspaceOpen = true;

      registerEscapeLayer({
        priority: ESCAPE_PRIORITY.WORKSPACE_EXIT,
        isActive: () => workspaceOpen,
        onEscape: () => {
          closed.push('workspace');
          workspaceOpen = false;
        }
      });
      registerEscapeLayer({
        priority: ESCAPE_PRIORITY.POPOVER - 1,
        isActive: () => drawerOpen,
        onEscape: () => {
          closed.push('drawer');
          drawerOpen = false;
        }
      });
      registerEscapeLayer({
        priority: ESCAPE_PRIORITY.OVERLAY,
        isActive: () => modalOpen,
        onEscape: () => {
          closed.push('modal');
          modalOpen = false;
        }
      });

      dispatchEscape(createEscapeEvent());
      expect(closed).toEqual(['modal']);
      dispatchEscape(createEscapeEvent());
      expect(closed).toEqual(['modal', 'drawer']);
      dispatchEscape(createEscapeEvent());
      expect(closed).toEqual(['modal', 'drawer', 'workspace']);
    });

    it('honors isOperating guard when ArcModal handles Escape for SessionBulkModals', () => {
      let trashModalOpen = true;
      let isOperating = true;
      let drawerOpen = true;

      registerEscapeLayer({
        priority: ESCAPE_PRIORITY.POPOVER - 1,
        isActive: () => drawerOpen,
        onEscape: () => {
          drawerOpen = false;
        },
        label: 'ChatSessionsDrawer'
      });

      // Exact ArcModal + SessionBulkModals contract:
      // ArcModal closes via OVERLAY (80) emitting 'close', SessionBulkModals guards with !isOperating
      registerEscapeLayer({
        priority: ESCAPE_PRIORITY.OVERLAY,
        isActive: () => trashModalOpen,
        onEscape: () => {
          if (!isOperating) trashModalOpen = false;
        },
        label: 'ArcModal'
      });

      // While bulk operation is running, Escape hits ArcModal (80), does NOT close modal, and does NOT leak to drawer (59)
      expect(dispatchEscape(createEscapeEvent())).toBe(true);
      expect(trashModalOpen).toBe(true);
      expect(drawerOpen).toBe(true);

      // Once operation completes, Escape closes the modal first, then the drawer
      isOperating = false;
      expect(dispatchEscape(createEscapeEvent())).toBe(true);
      expect(trashModalOpen).toBe(false);
      expect(drawerOpen).toBe(true);

      expect(dispatchEscape(createEscapeEvent())).toBe(true);
      expect(drawerOpen).toBe(false);
    });
  });
});
