import { describe, it, expect } from 'vitest';
import fs from 'node:fs';
import path from 'node:path';

describe('ModelDownloadOverlay migration to ArcModal (ARC-148-T1.3)', () => {
  const source = fs.readFileSync(path.resolve(__dirname, './ModelDownloadOverlay.vue'), 'utf-8');

  it('imports ArcModal and named ESCAPE_PRIORITY and removes legacy shell, veil, and inline hex gradient', () => {
    expect(source).toContain("import ArcModal from './ArcModal.vue';");
    expect(source).toContain("import { ESCAPE_PRIORITY } from '../../composables/useEscapeLayer';");
    expect(source).toContain('<ArcModal');
    expect(source).toContain('</ArcModal>');
    expect(source).not.toContain('fixed inset-0');
    expect(source).not.toContain('arc-glass-veil');
    expect(source).not.toContain('linear-gradient(180deg, #161616 0%, #0E0E0E 100%)');
    expect(source).not.toContain('role="dialog"');
  });

  it('configures ArcModal with blocking consent semantics, MODAL_CRITICAL priority, and static z-[100001]', () => {
    const openTagMatch = source.match(/<ArcModal[\s\S]*?>/);
    expect(openTagMatch).not.toBeNull();
    const openTag = openTagMatch![0];

    expect(openTag).toContain(':show="downloadStore.isConsentOpen"');
    expect(openTag).toContain('title="Загрузка автономной модели"');
    expect(openTag).toContain(':subtitle="downloadStore.consentReason"');
    expect(openTag).toContain('max-width="max-w-md"');
    expect(openTag).toContain('z-index-class="z-[100001]"');
    expect(openTag).toContain(':escape-priority="ESCAPE_PRIORITY.MODAL_CRITICAL"');
    expect(openTag).toContain(':close-on-backdrop="false"');
    expect(openTag).toContain('@close="downloadStore.rejectConsent()"');
  });

  it('places the original warning SVG in #title-prefix', () => {
    const titlePrefixMatch = source.match(/<template #title-prefix>[\s\S]*?<\/template>/);
    expect(titlePrefixMatch).not.toBeNull();
    expect(titlePrefixMatch![0]).toContain('<svg');
    expect(titlePrefixMatch![0]).toContain('text-[var(--accent)]');
    expect(titlePrefixMatch![0]).toContain('M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-3L13.732 4c-.77-1.333-2.694-1.333-3.464 0L3.34 16c-.77 1.333.192 3 1.732 3z');
  });

  it('preserves selectable consent details and formatBytes inside the default slot', () => {
    const afterTitlePrefix = source.slice(source.indexOf('</template>', source.indexOf('#title-prefix')) + '</template>'.length);
    const defaultSlot = afterTitlePrefix.slice(0, afterTitlePrefix.indexOf('<template #footer>'));

    expect(defaultSlot).toContain('select-text');
    expect(defaultSlot).toContain('Модель:');
    expect(defaultSlot).toContain('Размер:');
    expect(defaultSlot).toContain('Авто-отмена через:');
    expect(defaultSlot).toContain('downloadStore.consentModelName');
    expect(defaultSlot).toContain('formatBytes(downloadStore.consentSizeBytes)');
    expect(defaultSlot).toContain('downloadStore.consentTimeoutSeconds');
    expect(source).toContain('const formatBytes = (bytes: number) =>');
  });

  it('preserves both consent action buttons, IDs, labels, and store handlers in #footer', () => {
    const footerMatch = source.match(/<template #footer>[\s\S]*?<\/template>/);
    expect(footerMatch).not.toBeNull();
    const footer = footerMatch![0];

    expect(footer).toContain('id="btn-reject-fallback-consent"');
    expect(footer).toContain('@click="downloadStore.rejectConsent()"');
    expect(footer).toContain('Отклонить');

    expect(footer).toContain('id="btn-approve-fallback-consent"');
    expect(footer).toContain('@click="downloadStore.approveConsent()"');
    expect(footer).toContain('Скачать и продолжить');
  });

  it('does not introduce local timers or direct IPC access inside the component', () => {
    expect(source).not.toContain('setInterval');
    expect(source).not.toContain('setTimeout');
    expect(source).not.toContain('window.api');
  });
});
