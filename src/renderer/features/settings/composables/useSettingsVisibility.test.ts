import { describe, it, expect, beforeEach, vi } from 'vitest';
import { useSettingsVisibility } from './useSettingsVisibility';
import settingsRegistry from '../../../../../docs/ui-inventory/settings-registry.json';

describe('useSettingsVisibility', () => {
  beforeEach(() => {
    const localStorageMock = (() => {
      let store: Record<string, string> = {};
      return {
        getItem: (key: string) => store[key] || null,
        setItem: (key: string, value: string) => {
          store[key] = value.toString();
        },
        removeItem: (key: string) => {
          delete store[key];
        },
        clear: () => {
          store = {};
        }
      };
    })();
    Object.defineProperty(global, 'localStorage', { value: localStorageMock, writable: true });
    localStorage.clear();
    vi.clearAllMocks();
  });

  it('should initialize with compact mode enabled by default and honor compactVisibility=always', () => {
    const { isCompactMode, visibleControlsCount, totalControlsCount } = useSettingsVisibility();
    expect(settingsRegistry.settings.length).toBe(102);
    expect(totalControlsCount.value).toBe(102);
    expect(isCompactMode.value).toBe(true);
    const expectedVisible = settingsRegistry.settings.filter(
      (s: any) =>
        s.compactVisibility === 'always' ||
        (s.frequency !== 'setup-once' && s.frequency !== 'debug-only' && s.frequency !== 'advanced')
    ).length;
    expect(expectedVisible).toBe(57);
    expect(visibleControlsCount.value).toBe(57);
  });

  it('should keep all 8 critical compactVisibility=always controls visible in compact mode without changing frequency', () => {
    const { setCompactMode, isControlVisible } = useSettingsVisibility();
    setCompactMode(true);

    const alwaysIds = [
      'quick.autostart',
      'quick.background',
      'integrations.web_search.provider',
      'providers.gemini_key',
      'tts.allow_cloud_fallback',
      'system.storage.reset',
      'system.safety.confirm_destructive',
      'system.safety.shell'
    ];

    for (const id of alwaysIds) {
      const entry = settingsRegistry.settings.find((s: any) => s.id === id) as any;
      expect(entry).toBeDefined();
      expect(entry.frequency).toBe('setup-once');
      expect(entry.compactVisibility).toBe('always');
      expect(isControlVisible(id)).toBe(true);
    }
  });

  it('should hide non-always setup-once, advanced and debug-only controls when in compact mode', () => {
    const { isCompactMode, setCompactMode, isControlVisible } = useSettingsVisibility();
    setCompactMode(true);
    expect(isCompactMode.value).toBe(true);

    // setup-once control with default by-frequency visibility
    expect(isControlVisible('settings.stt.auto_clear_cache')).toBe(false);
    expect(isControlVisible('voiceAutoClearCache')).toBe(false);

    // advanced control hidden in basic mode
    expect(isControlVisible('system.gfx.msaa')).toBe(false);
    expect(isControlVisible('system.gfx.bloom')).toBe(false);
    expect(isControlVisible('system.perf.vsync')).toBe(false);

    // weekly / daily controls visible in basic mode
    expect(isControlVisible('settings.general.language')).toBe(true);
    expect(isControlVisible('voice.auto_duck_music')).toBe(true);
  });

  it('should show all controls when compact mode is toggled off', () => {
    const { isCompactMode, setCompactMode, isControlVisible, visibleControlsCount } = useSettingsVisibility();
    setCompactMode(false);
    expect(isCompactMode.value).toBe(false);
    expect(visibleControlsCount.value).toBe(102);

    expect(isControlVisible('settings.stt.auto_clear_cache')).toBe(true);
    expect(isControlVisible('voiceAutoClearCache')).toBe(true);
    expect(isControlVisible('system.gfx.msaa')).toBe(true);
    expect(isControlVisible('system.gfx.bloom')).toBe(true);
  });

  it('should not add global arc-settings-compact class to document.documentElement', () => {
    const addSpy = vi.fn();
    const removeSpy = vi.fn();
    const prevDoc = (global as any).document;
    Object.defineProperty(global, 'document', {
      value: { documentElement: { classList: { add: addSpy, remove: removeSpy } } },
      configurable: true,
      writable: true
    });
    try {
      const { setCompactMode } = useSettingsVisibility();
      setCompactMode(true);
      setCompactMode(false);
      expect(addSpy).not.toHaveBeenCalledWith('arc-settings-compact');
      expect(removeSpy).not.toHaveBeenCalledWith('arc-settings-compact');
    } finally {
      Object.defineProperty(global, 'document', { value: prevDoc, configurable: true, writable: true });
    }
  });
});
