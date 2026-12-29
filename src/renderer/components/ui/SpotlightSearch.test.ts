import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('SpotlightSearch accessibility & focus lifecycle hardening (ARC-148-T1.6)', () => {
  const source = fs.readFileSync(path.resolve(__dirname, './SpotlightSearch.vue'), 'utf-8');

  it('preserves dedicated command-palette geometry without migrating to ArcModal', () => {
    expect(source).not.toContain('ArcModal');
    expect(source).toContain('<transition name="fade">');
    expect(source).toContain('fixed inset-0 z-[50000] arc-glass-veil flex items-start justify-center pt-24 px-4 select-none');
    expect(source).toContain('max-w-xl');
    expect(source).toContain('max-h-[450px]');
    expect(source).toContain('@click="close"');
    expect(source).toContain('@click.stop');
  });

  it('exposes accessible dialog semantics and wires panel focus ref and keydown trap', () => {
    const overlayMatch = source.match(/<div\s+v-if="isOpen"[\s\S]*?>/);
    expect(overlayMatch).not.toBeNull();
    const overlay = overlayMatch![0];

    expect(overlay).toContain('role="dialog"');
    expect(overlay).toContain('aria-modal="true"');
    expect(overlay).toContain('aria-label="Навигационный прожектор A.R.C."');
    expect(overlay).toContain('tabindex="-1"');
    expect(overlay).toContain('@keydown="handleDialogKeydown"');
    expect(overlay).toContain('@click="close"');

    const panelMatch = source.match(/<div\s+ref="dialogPanel"[\s\S]*?>/);
    expect(panelMatch).not.toBeNull();
    expect(panelMatch![0]).toContain('tabindex="-1"');
    expect(panelMatch![0]).toContain('@click.stop');
  });

  it('configures search input as an accessible combobox linked to results listbox and active descendant', () => {
    const inputMatch = source.match(/<input[\s\S]*?\/>/);
    expect(inputMatch).not.toBeNull();
    const input = inputMatch![0];

    expect(input).toContain('ref="searchInput"');
    expect(input).toContain('aria-label="Поиск разделов и модулей"');
    expect(input).toContain('role="combobox"');
    expect(input).toContain('aria-autocomplete="list"');
    expect(input).toContain(':aria-expanded="isOpen ? \'true\' : \'false\'"');
    expect(input).toContain(':aria-controls="resultsListId"');
    expect(input).toContain(':aria-activedescendant="activeOptionId"');
    expect(input).toContain('@keydown.down.prevent="moveSelection(1)"');
    expect(input).toContain('@keydown.up.prevent="moveSelection(-1)"');
    expect(input).toContain('@keydown.enter.prevent="selectActive"');

    expect(source).toContain("const resultsListId = 'spotlight-results-list';");
    expect(source).toContain('const getOptionId = (name: string) => `spotlight-option-${name}`;');
    expect(source).toContain('const activeOptionId = computed(() => {');
    expect(source).toContain('return item ? getOptionId(item.name) : undefined;');
  });

  it('keeps empty status outside permanent listbox and uses non-focusable div options', () => {
    const listboxStart = source.indexOf('role="listbox"');
    expect(listboxStart).toBeGreaterThan(-1);

    const statusIdx = source.indexOf('role="status"');
    expect(statusIdx).toBeGreaterThan(-1);
    expect(statusIdx).toBeLessThan(listboxStart);

    const statusBlock = source.slice(source.lastIndexOf('<div', statusIdx), source.indexOf('</div>', statusIdx) + '</div>'.length);
    expect(statusBlock).toContain('v-if="filteredTabs.length === 0"');
    expect(statusBlock).toContain('role="status"');
    expect(statusBlock).toContain('aria-live="polite"');
    expect(statusBlock).toContain('Ничего не найдено');

    const listboxTagStart = source.lastIndexOf('<div', listboxStart);
    const listboxOpenTag = source.slice(listboxTagStart, source.indexOf('>', listboxStart) + 1);
    expect(listboxOpenTag).toContain(':id="resultsListId"');
    expect(listboxOpenTag).toContain('role="listbox"');
    expect(listboxOpenTag).toContain('aria-label="Результаты поиска"');
    expect(listboxOpenTag).not.toContain('v-if=');

    const listboxContent = source.slice(listboxTagStart, source.indexOf('<!-- Footer Info -->'));
    expect(listboxContent).not.toContain('role="status"');
    expect(listboxContent).not.toContain('<button');
    expect(listboxContent).not.toContain('tabindex="0"');

    const optionMatch = listboxContent.match(/<div\s+v-for="\(item, idx\) in filteredTabs"[\s\S]*?>/);
    expect(optionMatch).not.toBeNull();
    const optionTag = optionMatch![0];
    expect(optionTag).toContain(':id="getOptionId(item.name)"');
    expect(optionTag).toContain('role="option"');
    expect(optionTag).toContain(':aria-selected="selectedIndex === idx ? \'true\' : \'false\'"');
    expect(optionTag).toContain('@click="selectTab(item.name)"');
    expect(optionTag).toContain('@mouseenter="selectedIndex = idx"');
    expect(optionTag).not.toContain('tabindex="0"');
  });

  it('implements safe focus capture, Tab trapping, and restoration via arc-modal helpers', () => {
    expect(source).toContain("import { restoreModalFocusSafely, trapModalTabFocus } from './arc-modal.helpers';");
    expect(source).toContain('const dialogPanel = ref<HTMLElement | null>(null);');
    expect(source).toContain('let previouslyFocusedElement: HTMLElement | null = null;');

    const openMatch = source.match(/const open = \(\) => \{[\s\S]*?\n\};/);
    expect(openMatch).not.toBeNull();
    const openFn = openMatch![0];
    expect(openFn).toContain('if (!isOpen.value)');
    expect(openFn).toContain('document.activeElement');
    expect(openFn).toContain('!dialogPanel.value?.contains(active)');
    expect(openFn).toContain('previouslyFocusedElement = active;');
    expect(openFn).toContain("query.value = '';");
    expect(openFn).toContain('selectedIndex.value = 0;');
    expect(openFn).toContain('searchInput.value.focus();');

    const closeMatch = source.match(/const close = \(\) => \{[\s\S]*?\n\};/);
    expect(closeMatch).not.toBeNull();
    const closeFn = closeMatch![0];
    expect(closeFn).toContain('if (!isOpen.value) return;');
    expect(closeFn).toContain('isOpen.value = false;');
    expect(closeFn).toContain('const target = previouslyFocusedElement;');
    expect(closeFn).toContain('previouslyFocusedElement = null;');
    expect(closeFn).toContain('restoreModalFocusSafely(target);');

    const keydownMatch = source.match(/function handleDialogKeydown\(e: KeyboardEvent\) \{[\s\S]*?\n\}/);
    expect(keydownMatch).not.toBeNull();
    const keydownFn = keydownMatch![0];
    expect(keydownFn).toContain("if (e.key !== 'Tab' || !dialogPanel.value) return;");
    expect(keydownFn).toContain('trapModalTabFocus(');
    expect(keydownFn).toContain('e.preventDefault();');

    const unmountMatch = source.match(/onUnmounted\(\(\) => \{[\s\S]*?\n\}\);/);
    expect(unmountMatch).not.toBeNull();
    const unmountFn = unmountMatch![0];
    expect(unmountFn).toContain("window.removeEventListener('keydown', handleKeyDown);");
    expect(unmountFn).toContain("window.removeEventListener('open-spotlight', handleOpenEvent);");
    expect(unmountFn).toContain('restoreModalFocusSafely(previouslyFocusedElement);');
    expect(unmountFn).toContain('previouslyFocusedElement = null;');
  });

  it('preserves Escape priority, hotkeys, open-spotlight event, and navigation routing', () => {
    expect(source).toContain('priority: ESCAPE_PRIORITY.OVERLAY');
    expect(source).toContain('isActive: () => isOpen.value');
    expect(source).toContain("label: 'SpotlightSearch'");
    expect(source).toContain("if ((e.metaKey || e.ctrlKey) && e.key === 'k')");
    expect(source).toContain("window.addEventListener('open-spotlight', handleOpenEvent);");
    expect(source).toContain('getSpotlightNavigationItems()');
    expect(source).toContain('getNavigationIcon(item.iconKey)');
    expect(source).toContain("if (entry?.redirectTarget?.kind === 'settings')");
    expect(source).toContain('void navigateToSection(entry.redirectTarget.tab, entry.redirectTarget.sectionId);');
    expect(source).toContain("uiStore.setActiveTab('settings');");
    expect(source).toContain('uiStore.setActiveTab(tab);');
    expect(source).toContain('selectedIndex.value = (selectedIndex.value + direction + len) % len;');
  });
});
