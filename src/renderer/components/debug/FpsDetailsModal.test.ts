import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('FpsDetailsModal migration to ArcModal (ARC-148-T1.2)', () => {
  const source = fs.readFileSync(path.resolve(__dirname, './FpsDetailsModal.vue'), 'utf-8');

  it('uses shared ArcModal and removes legacy Teleport shell, backdrop classes, and unused X import', () => {
    expect(source).toContain("import ArcModal from '../ui/ArcModal.vue';");
    expect(source).toContain('<ArcModal');
    expect(source).toContain('</ArcModal>');
    expect(source).not.toContain('<Teleport to="body">');
    expect(source).not.toContain('bg-black/80');
    expect(source).not.toContain('backdrop-blur-sm');
    expect(source).toMatch(/import\s*\{\s*Gauge,\s*Download,\s*RotateCcw\s*\}\s*from\s*'lucide-vue-next';/);
    expect(source).not.toMatch(/\bX\b/);
  });

  it('configures ArcModal bindings with default Escape priority and static z-[100000]', () => {
    const openTagMatch = source.match(/<ArcModal[\s\S]*?>/);
    expect(openTagMatch).not.toBeNull();
    const openTag = openTagMatch![0];

    expect(openTag).toContain(':show="modelValue"');
    expect(openTag).toContain(":title=\"isRu ? 'Аудит производительности WebGL' : 'WebGL Performance Audit'\"");
    expect(openTag).toContain('subtitle="A.R.C. ENGINE · РЕАЛЬНАЯ КАДРОВАЯ ЧАСТОТА"');
    expect(openTag).toContain('max-width="max-w-xl"');
    expect(openTag).toContain('z-index-class="z-[100000]"');
    expect(openTag).toContain('@close="$emit(\'update:modelValue\', false)"');
    expect(openTag).not.toContain('escape-priority');
    expect(openTag).not.toContain('escapePriority');
  });

  it('preserves text selection on default slot root content container', () => {
    expect(source).toContain('<div class="space-y-3 font-mono text-xs select-text">');
  });

  it('renders Gauge icon in #title-prefix and preserves Export CSV / Reset Stats in #footer', () => {
    const titlePrefixMatch = source.match(/<template #title-prefix>[\s\S]*?<\/template>/);
    expect(titlePrefixMatch).not.toBeNull();
    expect(titlePrefixMatch![0]).toContain('<Gauge class="w-4 h-4 shrink-0 text-[var(--arc-text-secondary)]" />');

    const footerMatch = source.match(/<template #footer>[\s\S]*?<\/template>/);
    expect(footerMatch).not.toBeNull();
    expect(footerMatch![0]).toContain('<div class="w-full flex items-center justify-between gap-2">');
    expect(footerMatch![0]).toContain("@click=\"$emit('export-csv')\"");
    expect(footerMatch![0]).toContain("@click=\"$emit('reset-stats')\"");
    expect(footerMatch![0]).toContain('Экспорт CSV');
    expect(footerMatch![0]).toContain('Сбросить метрики');
  });

  it('preserves public props, emits, presets, profiler stats, graphics quality, and cache purge', () => {
    const propsMatch = source.match(/defineProps<\{[\s\S]*?\}>\(\);/);
    expect(propsMatch).not.toBeNull();
    expect(propsMatch![0]).toContain('modelValue: boolean;');
    expect(propsMatch![0]).toContain('isRu: boolean;');
    expect(propsMatch![0]).toContain('gpuInfo:');

    const emitsMatch = source.match(/defineEmits<\{[\s\S]*?\}>\(\);/);
    expect(emitsMatch).not.toBeNull();
    expect(emitsMatch![0]).toContain("(e: 'update:modelValue', value: boolean): void;");
    expect(emitsMatch![0]).toContain("(e: 'apply-preset', preset: 'eco' | 'balanced' | 'ultra'): void;");
    expect(emitsMatch![0]).toContain("(e: 'export-csv'): void;");
    expect(emitsMatch![0]).toContain("(e: 'reset-stats'): void;");

    expect(source).toContain("@click=\"$emit('apply-preset', 'eco')\"");
    expect(source).toContain("@click=\"$emit('apply-preset', 'balanced')\"");
    expect(source).toContain("@click=\"$emit('apply-preset', 'ultra')\"");

    expect(source).toContain('uiStore.profilerStats.drawCalls');
    expect(source).toContain('uiStore.profilerStats.dpr');
    expect(source).toContain('uiStore.profilerStats.gpuLoad');

    expect(source).toContain('settingsStore.graphicsQuality = q.k');
    expect(source).toContain('function purgeRenderCache()');
    expect(source).toContain("window.dispatchEvent(new Event('arc_purge_render_cache'));");
  });
});
