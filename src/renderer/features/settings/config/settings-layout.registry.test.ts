import { describe, it, expect } from 'vitest';
import {
  DEFAULT_SECTION_MAX_WIDTH_CLASS,
  SECTION_MAX_WIDTH_MAP,
  getSectionMaxWidthClass,
  type SettingsSectionWidthId
} from './settings-layout.registry';

const EXPECTED_WIDTHS: Record<SettingsSectionWidthId, string> = {
  // Family A
  'section-quick': 'max-w-[780px]',
  'section-appearance': 'max-w-[780px]',
  'section-navigation': 'max-w-[780px]',
  'section-widgets': 'max-w-[780px]',
  'section-hotkeys': 'max-w-[780px]',
  'section-integrations': 'max-w-[780px]',
  'section-performance': 'max-w-[780px]',
  'section-safety': 'max-w-[780px]',

  // Family B
  'section-routing': 'max-w-[960px]',
  'section-providers': 'max-w-[1120px]',
  'section-local-ai': 'max-w-[1120px]',
  'section-models': 'max-w-[1120px]',

  // Family C
  'section-stt': 'max-w-[840px]',
  'section-tts': 'max-w-[840px]',
  'section-voice-audio': 'max-w-[840px]',

  // Families D, E, F
  'section-diagnostics': 'max-w-[1040px]',
  'section-graphics': 'max-w-[960px]',
  'section-storage': 'max-w-[880px]',
  'section-updates-latest': 'max-w-[880px]',
  'section-updates-timeline': 'max-w-[880px]'
};

describe('settings-layout.registry', () => {
  it('defines exact static Tailwind width classes for all 20 canonical section IDs', () => {
    const keys = Object.keys(SECTION_MAX_WIDTH_MAP);
    expect(keys).toHaveLength(20);
    expect(Object.isFrozen(SECTION_MAX_WIDTH_MAP)).toBe(true);

    for (const [sectionId, expectedClass] of Object.entries(EXPECTED_WIDTHS)) {
      expect(SECTION_MAX_WIDTH_MAP[sectionId as SettingsSectionWidthId]).toBe(expectedClass);
      expect(getSectionMaxWidthClass(sectionId)).toBe(expectedClass);
    }
  });

  it('returns the safe default width class for unknown, empty, or prototype keys', () => {
    expect(DEFAULT_SECTION_MAX_WIDTH_CLASS).toBe('max-w-[1120px]');
    expect(getSectionMaxWidthClass('section-unknown')).toBe(DEFAULT_SECTION_MAX_WIDTH_CLASS);
    expect(getSectionMaxWidthClass('')).toBe(DEFAULT_SECTION_MAX_WIDTH_CLASS);
    expect(getSectionMaxWidthClass(null)).toBe(DEFAULT_SECTION_MAX_WIDTH_CLASS);
    expect(getSectionMaxWidthClass(undefined)).toBe(DEFAULT_SECTION_MAX_WIDTH_CLASS);
    expect(getSectionMaxWidthClass('toString')).toBe(DEFAULT_SECTION_MAX_WIDTH_CLASS);
    expect(getSectionMaxWidthClass('__proto__')).toBe(DEFAULT_SECTION_MAX_WIDTH_CLASS);
  });
});
