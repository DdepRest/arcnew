export type SettingsSectionWidthId =
  | 'section-quick'
  | 'section-appearance'
  | 'section-navigation'
  | 'section-widgets'
  | 'section-hotkeys'
  | 'section-integrations'
  | 'section-performance'
  | 'section-safety'
  | 'section-routing'
  | 'section-providers'
  | 'section-local-ai'
  | 'section-models'
  | 'section-stt'
  | 'section-tts'
  | 'section-voice-audio'
  | 'section-diagnostics'
  | 'section-graphics'
  | 'section-storage'
  | 'section-updates-latest'
  | 'section-updates-timeline';

export type SectionMaxWidthClass =
  | 'max-w-[780px]'
  | 'max-w-[840px]'
  | 'max-w-[880px]'
  | 'max-w-[960px]'
  | 'max-w-[1040px]'
  | 'max-w-[1120px]';

export const DEFAULT_SECTION_MAX_WIDTH_CLASS: SectionMaxWidthClass = 'max-w-[1120px]';

export const SECTION_MAX_WIDTH_MAP: Readonly<Record<SettingsSectionWidthId, SectionMaxWidthClass>> =
  Object.freeze({
    // Family A: Everyday flat ledger (780px)
    'section-quick': 'max-w-[780px]',
    'section-appearance': 'max-w-[780px]',
    'section-navigation': 'max-w-[780px]',
    'section-widgets': 'max-w-[780px]',
    'section-hotkeys': 'max-w-[780px]',
    'section-integrations': 'max-w-[780px]',
    'section-performance': 'max-w-[780px]',
    'section-safety': 'max-w-[780px]',

    // Family B: AI workspace (960px routing, 1120px workbench/catalogs)
    'section-routing': 'max-w-[960px]',
    'section-providers': 'max-w-[1120px]',
    'section-local-ai': 'max-w-[1120px]',
    'section-models': 'max-w-[1120px]',

    // Family C: Voice live console (840px)
    'section-stt': 'max-w-[840px]',
    'section-tts': 'max-w-[840px]',
    'section-voice-audio': 'max-w-[840px]',

    // Families D, E, F: Diagnostics, Graphics, Storage & Updates
    'section-diagnostics': 'max-w-[1040px]',
    'section-graphics': 'max-w-[960px]',
    'section-storage': 'max-w-[880px]',
    'section-updates-latest': 'max-w-[880px]',
    'section-updates-timeline': 'max-w-[880px]'
  });

export function getSectionMaxWidthClass(sectionId?: string | null): SectionMaxWidthClass {
  if (!sectionId) return DEFAULT_SECTION_MAX_WIDTH_CLASS;
  return (
    Object.prototype.hasOwnProperty.call(SECTION_MAX_WIDTH_MAP, sectionId)
      ? SECTION_MAX_WIDTH_MAP[sectionId as SettingsSectionWidthId]
      : DEFAULT_SECTION_MAX_WIDTH_CLASS
  );
}
