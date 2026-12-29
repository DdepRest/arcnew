import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('VoiceQuickPanel STT model popover accessibility & focus lifecycle (ARC-148-T1.7)', () => {
  const source = fs.readFileSync(path.resolve(__dirname, './VoiceQuickPanel.vue'), 'utf-8');

  it('wires accessible trigger attributes while preserving title, handler, and visible content', () => {
    const triggerMatch = source.match(/<button\s+ref="modelMenuTriggerRef"[\s\S]*?>/);
    expect(triggerMatch).not.toBeNull();
    const trigger = triggerMatch![0];

    expect(trigger).toContain('ref="modelMenuTriggerRef"');
    expect(trigger).toContain('type="button"');
    expect(trigger).toContain('aria-haspopup="dialog"');
    expect(trigger).toContain(':aria-expanded="showModelMenu ? \'true\' : \'false\'"');
    expect(trigger).toContain(':aria-controls="modelMenuId"');
    expect(trigger).toContain(':aria-label="`Управление моделями STT: ${displayModelLabel}`"');
    expect(trigger).toContain('title="Управление моделями STT"');
    expect(trigger).toContain('@click="toggleModelMenu"');
    expect(source).toContain('<span>{{ displayModelLabel }}</span>');
    expect(source).toContain('<ChevronUp v-if="showModelMenu"');
    expect(source).toContain('<ChevronDown v-else');
  });

  it('exposes non-modal dialog semantics and preserves popover transition, dimensions, z-index, and styling', () => {
    const popoverMatch = source.match(/<div\s+v-if="showModelMenu"[\s\S]*?>/);
    expect(popoverMatch).not.toBeNull();
    const popover = popoverMatch![0];

    expect(popover).toContain('ref="modelMenuPanelRef"');
    expect(popover).toContain(':id="modelMenuId"');
    expect(popover).toContain('role="dialog"');
    expect(popover).toContain(':aria-labelledby="modelMenuTitleId"');
    expect(popover).toContain('tabindex="-1"');
    expect(popover).not.toContain('aria-modal');
    expect(popover).not.toContain('@keydown');
    expect(popover).toContain('absolute bottom-full mb-2 w-80');
    expect(popover).toContain('z-50');
    expect(popover).toContain("linear-gradient(180deg, #161616 0%, #0E0E0E 100%)");
    expect(popover).toContain("inset 0 1px 0 rgba(255, 255, 255, 0.08), 0 20px 48px rgba(0, 0, 0, 0.85)");

    expect(source).toContain('<transition name="fade-slide" @after-enter="onAfterEnter">');
    expect(source).toContain("const modelMenuId = 'voice-stt-model-popover'");
    expect(source).toContain("modelMenuTitleId = 'voice-stt-model-popover-title'");
    expect(source).toContain('<span :id="modelMenuTitleId">Модели STT (Распознавание)</span>');
  });

  it('focuses the first visible enabled control on open with fallback to panel and nextTick token guards', () => {
    expect(source).toMatch(/import\s+\{[^}]*\bnextTick\b[^}]*\}\s+from\s+'vue';/);
    expect(source).toContain("import { restoreModalFocusSafely } from '../ui/arc-modal.helpers';");
    expect(source).toContain('const modelMenuTriggerRef = ref<HTMLButtonElement | null>(null)');
    expect(source).toContain('modelMenuPanelRef = ref<HTMLElement | null>(null)');
    expect(source).toContain('let focusRequestToken = 0;');

    expect(source).toContain(
      'const POPOVER_FOCUSABLE_SELECTOR = \'button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])\';'
    );

    const helperMatch = source.match(/const focusFirstModelMenuControl = \(panel: HTMLElement\) => \{[\s\S]*?\};/);
    expect(helperMatch).not.toBeNull();
    const helper = helperMatch![0];
    expect(helper).toContain('panel.querySelectorAll<HTMLElement>(POPOVER_FOCUSABLE_SELECTOR)');
    expect(helper).toContain('el.getClientRects().length > 0');
    expect(helper).toContain('(first ?? panel).focus();');

    const openMatch = source.match(/const openModelMenu = \(\) => \{[\s\S]*?\n/);
    expect(openMatch).not.toBeNull();
    const openFn = openMatch![0];
    expect(openFn).toContain('if (showModelMenu.value || !isPanelVisible.value) return;');
    expect(openFn).toContain('const token = ++focusRequestToken;');
    expect(openFn).toContain('showModelMenu.value = true;');
    expect(openFn).toContain('fetchModels();');
    expect(openFn).toContain('nextTick(() => {');
    expect(openFn).toContain('if (token !== focusRequestToken || !showModelMenu.value || !isPanelVisible.value) return;');
    expect(openFn).toContain('const panel = modelMenuPanelRef.value;');
    expect(openFn).toContain('if (panel?.isConnected) focusFirstModelMenuControl(panel);');
  });

  it('closes idempotently and restores focus safely through restoreModalFocusSafely', () => {
    const closeMatch = source.match(/const closeModelMenu = \(restoreFocus = true\) => \{[\s\S]*?\n/);
    expect(closeMatch).not.toBeNull();
    const closeFn = closeMatch![0];

    expect(closeFn).toContain('const token = ++focusRequestToken;');
    expect(closeFn.indexOf('++focusRequestToken')).toBeLessThan(closeFn.indexOf('if (!showModelMenu.value) return;'));
    expect(closeFn).toContain('showModelMenu.value = false;');
    expect(closeFn).toContain('if (!restoreFocus) return;');
    expect(closeFn).toContain('const target = modelMenuTriggerRef.value;');
    expect(closeFn).toContain('nextTick(() => {');
    expect(closeFn).toContain('if (token !== focusRequestToken || showModelMenu.value || !isPanelVisible.value) return;');
    expect(closeFn).toContain('restoreModalFocusSafely(target);');

    expect(source).toContain('const toggleModelMenu = () => { if (showModelMenu.value) closeModelMenu(true); else openModelMenu(); };');
  });

  it('registers Escape with ESCAPE_PRIORITY.POPOVER and without Tab traps or new listeners/timers/IPC', () => {
    expect(source).toContain("import { ESCAPE_PRIORITY, useEscapeLayer } from '../../composables/useEscapeLayer';");
    const escapeMatch = source.match(/useEscapeLayer\(\{[\s\S]*?\}\);/);
    expect(escapeMatch).not.toBeNull();
    const escapeBlock = escapeMatch![0];

    expect(escapeBlock).toContain('priority: ESCAPE_PRIORITY.POPOVER');
    expect(escapeBlock).toContain('isActive: () => showModelMenu.value && isPanelVisible.value');
    expect(escapeBlock).toContain('closeModelMenu(true);');
    expect(escapeBlock).not.toContain('return false');
    expect(escapeBlock).toContain("label: 'VoiceQuickPanelModelMenu'");

    expect(source).not.toContain('trapModalTabFocus');
    expect(source).not.toContain('resolveDialogTabFocusTarget');
    expect(source).not.toContain("window.addEventListener('keydown'");

    const lifecycleBlock = source.slice(
      source.indexOf('const POPOVER_FOCUSABLE_SELECTOR'),
      source.indexOf('onMounted(')
    );
    expect(lifecycleBlock).not.toContain('setInterval');
    expect(lifecycleBlock).not.toContain('setTimeout');
    expect(lifecycleBlock).not.toContain('window.api');
    expect(lifecycleBlock).not.toContain('addEventListener');
  });

  it('synchronizes popover closing with parent visibility and invalidates tokens on unmount', () => {
    expect(source).toContain(
      'const isPanelVisible = computed(() => Boolean(isListening.value || isTranscribing.value || showDone.value || uiStore.isSoftPaused));'
    );
    expect(source).toContain('<div v-if="isPanelVisible" class="z-40 mb-1 relative flex flex-col items-center" id="voice-quick-panel-overlay">');
    expect(source).toContain("watch(isPanelVisible, (visible) => { if (!visible) closeModelMenu(false); }, { flush: 'sync' });");

    const unmountMatch = source.match(/onUnmounted\(\(\) => \{[\s\S]*?\n\}\);/);
    expect(unmountMatch).not.toBeNull();
    const unmountFn = unmountMatch![0];
    expect(unmountFn).toContain('focusRequestToken++;');
    expect(unmountFn).toContain('if (unsubscribeProgress) { unsubscribeProgress(); unsubscribeProgress = null; }');
    expect(unmountFn).toContain('if (unsubscribeModelsUpdated) { unsubscribeModelsUpdated(); unsubscribeModelsUpdated = null; }');
    expect(unmountFn).toContain('if (unsubscribeFallback) { unsubscribeFallback(); unsubscribeFallback = null; }');
    expect(unmountFn).toContain('if (unsubscribeReady) { unsubscribeReady(); unsubscribeReady = null; }');
    expect(unmountFn).toContain('if (unsubscribeEngineReady) { unsubscribeEngineReady(); unsubscribeEngineReady = null; }');
    expect(unmountFn).toContain('if (quarantineInterval) { clearInterval(quarantineInterval); quarantineInterval = null; }');
  });

  it('preserves existing STT management logic, pre-existing timers, and Russian UI strings', () => {
    expect(source).toContain('const fetchModels = async () => {');
    expect(source).toContain('const setupProgressSubscription = () => {');
    expect(source).toContain('const downloadModel = async (model: STTModelItem) => {');
    expect(source).toContain('const selectModel = async (model: STTModelItem) => {');
    expect(source).toContain('quarantineInterval = setInterval(fetchModels, 30000);');
    expect(source).toContain('setTimeout(() => { showDone.value = false; }, 2000);');

    expect(source).toContain('Модели STT (Распознавание)');
    expect(source).toContain('title="Обновить"');
    expect(source).toContain('Live Speech (Sherpa)');
    expect(source).toContain('Fallback-режим');
    expect(source).toContain('File Transcription (Whisper)');
    expect(source).toContain('Карантин LLM');
    expect(source).toContain('Повреждена (SHA-256)');
    expect(source).toContain('Блокирована');
    expect(source).toContain('Для файлов');
  });
});
