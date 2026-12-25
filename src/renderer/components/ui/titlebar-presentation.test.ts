import { describe, it, expect } from 'vitest';
import { createSSRApp, defineComponent } from 'vue';
import { renderToString } from 'vue/server-renderer';
import { parse as parseSfc, compileTemplate } from '@vue/compiler-sfc';
import * as VueRuntime from 'vue';
import * as ts from 'typescript';
import fs from 'fs';
import path from 'path';
import {
  formatTitleBarMetrics,
  buildTitleBarBreadcrumbs
} from './titlebar-presentation';

describe('ARC-142 P2: TitleBar presentation helpers and breadcrumb template', () => {
  it('hides GPU metric honestly when gpuLoad is null, undefined, or non-finite', () => {
    const withNull = formatTitleBarMetrics({
      cpuLoad: 24.4,
      memoryUsage: 51.8,
      memoryUsedMb: 8192,
      memoryTotalMb: 16384,
      gpuLoad: null
    });
    expect(withNull.cpuLoadText).toBe('24 %');
    expect(withNull.ramUsageText).toBe('52 %');
    expect(withNull.hasGpuLoad).toBe(false);
    expect(withNull.gpuLoadText).toBeNull();
    expect(withNull.title).toBe('CPU: 24 % | RAM: 8.0/16.0 GB (52 %)');
    expect(withNull.title).not.toContain('GPU');

    expect(formatTitleBarMetrics({ gpuLoad: undefined }).hasGpuLoad).toBe(false);
    expect(formatTitleBarMetrics({ gpuLoad: Number.NaN }).hasGpuLoad).toBe(false);
    expect(formatTitleBarMetrics({ gpuLoad: Infinity }).hasGpuLoad).toBe(false);
  });

  it('shows GPU metric when gpuLoad is a real finite number including 0', () => {
    const active = formatTitleBarMetrics({
      cpuLoad: 12,
      memoryUsage: 40,
      memoryUsedMb: 6400,
      memoryTotalMb: 16384,
      gpuLoad: 56.2
    });
    expect(active.hasGpuLoad).toBe(true);
    expect(active.gpuLoadText).toBe('56 %');
    expect(active.title).toContain('GPU: 56 %');

    const zero = formatTitleBarMetrics({ gpuLoad: 0 });
    expect(zero.hasGpuLoad).toBe(true);
    expect(zero.gpuLoadText).toBe('0 %');
  });

  it('returns empty breadcrumb on Core and accurate breadcrumbs for non-Core tabs', () => {
    expect(
      buildTitleBarBreadcrumbs({ activeTab: 'core', isEn: false })
    ).toEqual([]);

    expect(
      buildTitleBarBreadcrumbs({ activeTab: 'modules', isEn: false })
    ).toEqual([{ id: 'modules', label: 'Модули', isCurrent: true }]);

    expect(
      buildTitleBarBreadcrumbs({ activeTab: 'chat', isEn: true })
    ).toEqual([{ id: 'chat', label: 'Chat', isCurrent: true }]);

    expect(
      buildTitleBarBreadcrumbs({
        activeTab: 'settings',
        isEn: false,
        settingsCategoryLabel: 'ИИ и модели',
        settingsSectionLabel: 'Маршрутизация'
      })
    ).toEqual([
      { id: 'settings', label: 'Настройки', isCurrent: false },
      { id: 'settings-category', label: 'ИИ и модели', isCurrent: false },
      { id: 'settings-section', label: 'Маршрутизация', isCurrent: true }
    ]);

    expect(
      buildTitleBarBreadcrumbs({ activeTab: 'updates', isEn: false })
    ).toEqual([
      { id: 'settings', label: 'Настройки', isCurrent: false },
      { id: 'updates', label: 'Обновления', isCurrent: true }
    ]);
  });

  it('renders TitleBarBreadcrumb.vue with aria-label and aria-current="page" on active segment', async () => {
    const fullPath = path.resolve(__dirname, './TitleBarBreadcrumb.vue');
    const src = fs.readFileSync(fullPath, 'utf8');
    const { descriptor } = parseSfc(src, { filename: fullPath });
    const compiled = compileTemplate({
      source: descriptor.template!.content,
      filename: fullPath,
      id: fullPath,
      compilerOptions: {
        mode: 'function',
        isTS: true,
        expressionPlugins: ['typescript']
      }
    });
    expect(compiled.errors).toEqual([]);
    const transpiled = ts.transpileModule(compiled.code, {
      compilerOptions: {
        target: ts.ScriptTarget.ES2022,
        module: ts.ModuleKind.None
      }
    });
    const renderTemplate = new Function('Vue', transpiled.outputText)(VueRuntime);

    const Harness = defineComponent({
      setup() {
        return {
          segments: buildTitleBarBreadcrumbs({
            activeTab: 'settings',
            isEn: false,
            settingsCategoryLabel: 'ИИ и модели',
            settingsSectionLabel: 'Маршрутизация'
          })
        };
      },
      render: renderTemplate
    });

    const html = await renderToString(createSSRApp(Harness));
    expect(html).toContain('aria-label="Навигационный путь"');
    expect(html).toContain('data-testid="titlebar-breadcrumb"');
    expect(html).toContain('Настройки');
    expect(html).toContain('ИИ и модели');
    expect(html).toContain('Маршрутизация');
    expect(html).toContain('aria-current="page"');
  });
});
