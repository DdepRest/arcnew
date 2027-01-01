import { describe, it, expect } from 'vitest';
import {
  NAVIGATION_ITEMS,
  MOBILE_NAV_SLOTS,
  getGlobalRailItems,
  getMobileNavItems,
  getSpotlightNavigationItems,
  getPinnableTabNames,
  getTabAvailability,
  resolveActiveNavSlot,
  resolveGlobalRailActiveId
} from './navigation.registry';
import { TAB_REGISTRY, type TabName } from '../../shared/types/ui';
import { MODULES_CAPABILITY_DEFINITIONS } from '../../shared/config/modules-capability.registry';

describe('navigation.registry', () => {
  it('covers every TabName with exact legacy Core TabBar labels', () => {
    const tabNames = Object.keys(TAB_REGISTRY) as TabName[];
    for (const tab of tabNames) {
      expect(NAVIGATION_ITEMS[tab]).toBeDefined();
      expect(NAVIGATION_ITEMS[tab].tabBarLabel).toBe(TAB_REGISTRY[tab]);
      expect('implemented' in NAVIGATION_ITEMS[tab]).toBe(false);
    }
  });

  it('derives planned modules as unavailable with null entrypoints from MODULES_CAPABILITY_DEFINITIONS', () => {
    const plannedTabs: TabName[] = ['agents', 'tools', 'architecture', 'sandbox'];
    for (const tab of plannedTabs) {
      const availability = getTabAvailability(tab);
      expect(availability.lifecycleState).toBe('planned');
      expect(availability.isAvailable).toBe(false);
      expect(availability.entrypoint).toBeNull();
    }

    const railIds = getGlobalRailItems().map((item) => item.id);
    for (const tab of plannedTabs) {
      expect(railIds).not.toContain(tab);
    }
  });

  it('preserves real indirect capability entrypoints', () => {
    expect(getTabAvailability('orchestrator').entrypoint).toEqual({
      tab: 'settings',
      section: 'intelligence',
      label: 'Маршрутизация в Settings'
    });
    expect(getTabAvailability('skills').entrypoint).toEqual({
      tab: 'commands',
      label: 'Открыть команды'
    });
    expect(getTabAvailability('scenarios').entrypoint).toEqual({
      tab: 'commands',
      label: 'Открыть сценарии'
    });
    expect(getTabAvailability('observability').entrypoint).toEqual({
      tab: 'vision',
      label: 'Открыть обзор'
    });

    const plannedIds = MODULES_CAPABILITY_DEFINITIONS.filter((d) => d.lifecycleState === 'planned').map((d) => d.id);
    expect(plannedIds).toEqual(['agents', 'tools-mcp', 'architecture', 'sandbox']);
  });

  it('excludes updates from GlobalNavRail, MobileNavBar, and global pinning while routing Spotlight to Settings -> Updates', () => {
    expect(getGlobalRailItems().map((i) => i.id)).not.toContain('updates');
    expect(getMobileNavItems().map((i) => i.id)).not.toContain('updates');
    expect(getPinnableTabNames()).not.toContain('updates');

    const spotlightUpdates = getSpotlightNavigationItems().find((i) => i.id === 'updates');
    expect(spotlightUpdates).toBeDefined();
    expect(spotlightUpdates?.redirectTarget).toEqual({
      kind: 'settings',
      tab: 'updates',
      sectionId: 'section-updates-latest'
    });
  });

  it('defines five fixed MobileNavBar slots and resolves exactly one slot for every TabName', () => {
    expect(MOBILE_NAV_SLOTS).toEqual(['core', 'chat', 'tasks', 'modules', 'settings']);
    expect(getMobileNavItems().map((i) => i.id)).toEqual(['core', 'chat', 'tasks', 'modules', 'settings']);

    expect(resolveActiveNavSlot('core')).toBe('core');
    expect(resolveActiveNavSlot('chat')).toBe('chat');
    expect(resolveActiveNavSlot('tasks')).toBe('tasks');
    expect(resolveActiveNavSlot('settings')).toBe('settings');
    expect(resolveActiveNavSlot('updates')).toBe('settings');
    expect(resolveActiveNavSlot('orchestrator')).toBe('settings');
    expect(resolveActiveNavSlot('modules')).toBe('modules');
    expect(resolveActiveNavSlot('skills')).toBe('modules');
    expect(resolveActiveNavSlot('scenarios')).toBe('modules');
    expect(resolveActiveNavSlot('observability')).toBe('modules');
    expect(resolveActiveNavSlot('vision')).toBe('modules');
    expect(resolveActiveNavSlot('transcription')).toBe('modules');
  });

  it('resolves exactly one visible GlobalNavRail destination for every TabName', () => {
    const railIds = getGlobalRailItems().map((i) => i.id);
    const allTabs = Object.keys(TAB_REGISTRY) as TabName[];

    for (const tab of allTabs) {
      const target = resolveGlobalRailActiveId(tab);
      expect(railIds).toContain(target);
    }

    expect(resolveGlobalRailActiveId('core')).toBe('core');
    expect(resolveGlobalRailActiveId('chat')).toBe('chat');
    expect(resolveGlobalRailActiveId('tasks')).toBe('tasks');
    expect(resolveGlobalRailActiveId('settings')).toBe('settings');
    expect(resolveGlobalRailActiveId('updates')).toBe('settings');
    expect(resolveGlobalRailActiveId('orchestrator')).toBe('settings');
    expect(resolveGlobalRailActiveId('skills')).toBe('commands');
    expect(resolveGlobalRailActiveId('scenarios')).toBe('commands');
    expect(resolveGlobalRailActiveId('observability')).toBe('vision');
    expect(resolveGlobalRailActiveId('agents')).toBe('modules');
    expect(resolveGlobalRailActiveId('tools')).toBe('modules');
    expect(resolveGlobalRailActiveId('architecture')).toBe('modules');
    expect(resolveGlobalRailActiveId('sandbox')).toBe('modules');
    expect(resolveGlobalRailActiveId('qa')).toBe('qa');
  });
});
