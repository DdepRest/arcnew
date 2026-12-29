import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('App.vue OllamaDialog migration to ArcModal (ARC-148-T1.4)', () => {
  const source = fs.readFileSync(path.resolve(__dirname, './App.vue'), 'utf-8');

  it('imports ArcModal and named ESCAPE_PRIORITY and removes manual useEscapeLayer registration', () => {
    expect(source).toContain("import ArcModal from './components/ui/ArcModal.vue';");
    expect(source).toContain("import { ESCAPE_PRIORITY } from './composables/useEscapeLayer';");
    expect(source).not.toContain('useEscapeLayer(');
    expect(source).not.toContain("label: 'OllamaDialog'");
    expect(source).not.toContain('fixed inset-0 arc-glass-veil');
    expect(source).not.toContain('linear-gradient(180deg, #161616 0%, #0E0E0E 100%)');
    expect(source).not.toContain('role="dialog"');
    expect(source).not.toContain('#title-prefix');
  });

  it('renders ArcModal outside the opacity-animated <main> element with approved bindings', () => {
    const mainMatch = source.match(/<main[\s\S]*?<\/main>/);
    expect(mainMatch).not.toBeNull();
    expect(mainMatch![0]).not.toContain('<ArcModal');

    const afterMain = source.slice(source.indexOf('</main>') + '</main>'.length);
    const openTagMatch = afterMain.match(/<ArcModal[\s\S]*?>/);
    expect(openTagMatch).not.toBeNull();
    const openTag = openTagMatch![0];

    expect(openTag).toContain(':show="showOllamaDialog"');
    expect(openTag).toContain('title="Отсутствует модель Ollama"');
    expect(openTag).not.toContain('subtitle=');
    expect(openTag).toContain('max-width="max-w-md"');
    expect(openTag).toContain('z-index-class="z-[100000]"');
    expect(openTag).toContain(':escape-priority="ESCAPE_PRIORITY.MODAL_CRITICAL"');
    expect(openTag).toContain(':close-on-backdrop="false"');
    expect(openTag).toContain('@close="showOllamaDialog = false"');
  });

  it('preserves selectable dynamic Ollama model prompt inside the default slot', () => {
    const modalMatch = source.match(/<ArcModal[\s\S]*?<\/ArcModal>/);
    expect(modalMatch).not.toBeNull();
    const modalBlock = modalMatch![0];
    const afterOpenTag = modalBlock.slice(modalBlock.indexOf('>') + 1);
    const defaultSlot = afterOpenTag.slice(0, afterOpenTag.indexOf('<template #footer>'));

    expect(defaultSlot).toContain('select-text');
    expect(defaultSlot).toContain('LLM-модель {{ ollamaModelName }} не найдена. Скачать её сейчас?');
  });

  it('preserves Позже and Скачать buttons with type="button" and exact handlers in #footer', () => {
    const footerMatch = source.match(/<template #footer>[\s\S]*?<\/template>/);
    expect(footerMatch).not.toBeNull();
    const footer = footerMatch![0];

    expect(footer).toMatch(/<button[\s\S]*?type="button"[\s\S]*?@click="showOllamaDialog = false"[\s\S]*?>\s*Позже\s*<\/button>/);
    expect(footer).toMatch(/<button[\s\S]*?type="button"[\s\S]*?@click="downloadOllamaModel"[\s\S]*?>\s*Скачать\s*<\/button>/);
  });

  it('preserves useAppIpcBootstrap and downloadOllamaModel integration', () => {
    expect(source).toContain("import { useAppIpcBootstrap } from './composables/useAppIpcBootstrap';");
    expect(source).toContain('const { downloadOllamaModel, mountBootstrap, unmountBootstrap } = useAppIpcBootstrap({');
    expect(source).toContain('showOllamaDialog,');
    expect(source).toContain('ollamaModelName');
  });
});
