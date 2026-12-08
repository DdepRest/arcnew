import { describe, it, expect, vi, beforeEach } from 'vitest';
import { reactive } from 'vue';
import { useTtsSection } from './useTtsSection';

let mountedCallbacks: Array<() => any> = [];
let unmountedCallbacks: Array<() => any> = [];

vi.mock('vue', async () => {
  const actual = await vi.importActual<typeof import('vue')>('vue');
  return {
    ...actual,
    onMounted: vi.fn((cb: () => any) => {
      mountedCallbacks.push(cb);
    }),
    onUnmounted: vi.fn((cb: () => any) => {
      unmountedCallbacks.push(cb);
    })
  };
});

const mockSettingsStore = reactive({
  ttsProvider: 'auto' as 'auto' | 'silero' | 'edge' | 'native',
  voicePresetId: 'aidar',
  voiceVolume: 0.75,
  ttsSpeed: 1.0,
  ttsPitch: 0,
  ttsSampleRate: 48000 as 8000 | 24000 | 48000,
  voiceDspEnabled: false,
  allowCloudTtsFallback: false,
  forcedOfflineMode: false,
  ttsPutAccent: true,
  ttsPutYo: true,
  voiceRuITN: true,
  voiceRuRawCodeMode: false,
  voiceManualTier: 'auto' as 'turbo' | 'auto' | 'eco'
});

vi.mock('../stores/settings.store', () => ({
  useSettingsStore: () => mockSettingsStore
}));

describe('useTtsSection composable', () => {
  beforeEach(() => {
    mountedCallbacks = [];
    unmountedCallbacks = [];
    mockSettingsStore.ttsProvider = 'auto';
    mockSettingsStore.voicePresetId = 'aidar';
    mockSettingsStore.voiceVolume = 0.75;
    mockSettingsStore.ttsSampleRate = 48000;
    mockSettingsStore.allowCloudTtsFallback = false;
    mockSettingsStore.forcedOfflineMode = false;
    vi.clearAllMocks();
  });

  it('converts voiceVolumePercent between 0..1 store value and 0..100 slider percentage and updates sample rate', () => {
    const section = useTtsSection();
    expect(section.voiceVolumePercent.value).toBe(75);

    section.voiceVolumePercent.value = 40;
    expect(mockSettingsStore.voiceVolume).toBe(0.4);

    section.onSampleRateChange('24000');
    expect(mockSettingsStore.ttsSampleRate).toBe(24000);
  });

  it('checks Silero server status, updates diagnostics, and selects first preset when current preset is missing', async () => {
    (globalThis as any).window = {
      api: {
        getTtsServerStatus: vi.fn().mockResolvedValue({
          online: true,
          status: 'ready',
          modelInstalled: true,
          dictionaries: { loaded: true, totalEntries: 120 },
          dependencies: { ready: true }
        }),
        getVoiceSetupStatus: vi.fn().mockResolvedValue({
          overallSetupState: 'ready'
        }),
        getTtsPresets: vi.fn().mockResolvedValue([
          { id: 'xenia', name: 'Ксения' },
          { id: 'baya', name: 'Бая' }
        ])
      }
    };

    mockSettingsStore.voicePresetId = 'unknown_preset';
    const section = useTtsSection();

    await section.checkSileroServer();
    expect(section.sileroServerStatus.value).toBe('online');
    expect(section.sileroModelInstalled.value).toBe(true);
    expect(section.voiceSetupState.value).toBe('ready');
    expect(section.serverDotClass.value).toBe('bg-[var(--status-ok)]');

    await section.fetchTtsPresets();
    expect(section.presets.value).toHaveLength(2);
    expect(mockSettingsStore.voicePresetId).toBe('xenia');
  });

  it('normalizes provider value change, schedules 1800ms presets refresh timer, and replaces/clears it on unmount', async () => {
    vi.useFakeTimers();
    try {
      const setTtsProvider = vi.fn().mockResolvedValue({
        provider: 'silero',
        activeEngine: 'silero',
        lastErrorReason: null
      });
      const getTtsPresets = vi.fn().mockResolvedValue([{ id: 'aidar', name: 'Айдар' }]);
      const getTtsServerStatus = vi.fn().mockResolvedValue({ online: true });

      (globalThis as any).window = {
        api: {
          setTtsProvider,
          getTtsPresets,
          getTtsServerStatus
        }
      };

      const section = useTtsSection();

      // Invalid provider falls back to 'auto'
      await section.onProviderValueChange('invalid_engine');
      expect(mockSettingsStore.ttsProvider).toBe('auto');
      expect(setTtsProvider).toHaveBeenCalledWith('auto');
      expect(section.confirmedActiveEngine.value).toBe('silero');

      // Rapid second call replaces the previous 1800ms timeout
      await section.onProviderValueChange('silero');
      vi.advanceTimersByTime(1000);
      expect(getTtsPresets).not.toHaveBeenCalled();

      // Unmount before 1800ms elapses: timer must be cleared and never call getTtsPresets
      unmountedCallbacks[0]();
      vi.advanceTimersByTime(2000);
      expect(getTtsPresets).not.toHaveBeenCalled();
    } finally {
      vi.useRealTimers();
    }
  });

  it('polls getTtsTier every 5000ms while mounted, cleans up interval and IPC subscription on unmount, and guards post-unmount async completions', async () => {
    vi.useFakeTimers();
    try {
      const unsubEngineChanged = vi.fn();
      let resolveRestart!: () => void;
      const restartPromise = new Promise<void>((r) => {
        resolveRestart = r;
      });

      const getTtsTier = vi.fn().mockResolvedValue('heavy');
      const getTtsServerStatus = vi.fn().mockResolvedValue({ online: true });
      const restartTtsServer = vi.fn(() => restartPromise);

      (globalThis as any).window = {
        api: {
          getTtsServerStatus,
          getTtsActiveEngine: vi.fn().mockResolvedValue({ activeEngine: 'silero' }),
          onTtsEngineChanged: vi.fn(() => unsubEngineChanged),
          getTtsPresets: vi.fn().mockResolvedValue([]),
          getTtsTier,
          restartTtsServer
        }
      };

      const section = useTtsSection();
      await mountedCallbacks[0]();

      expect(getTtsTier).toHaveBeenCalledTimes(1);
      expect(section.currentTier.value).toBe('Base');

      vi.advanceTimersByTime(5000);
      expect(getTtsTier).toHaveBeenCalledTimes(2);

      // Start restartServer(), then unmount before restartTtsServer resolves
      const pendingRestart = section.restartServer();
      const callsBeforeUnmount = getTtsServerStatus.mock.calls.length;

      unmountedCallbacks[0]();
      expect(unsubEngineChanged).toHaveBeenCalledTimes(1);

      // Interval must no longer fire after unmount
      vi.advanceTimersByTime(10000);
      expect(getTtsTier).toHaveBeenCalledTimes(2);

      // Resolve restart after unmount: follow-up checkSileroServer must be skipped
      resolveRestart();
      await pendingRestart;
      expect(getTtsServerStatus.mock.calls.length).toBe(callsBeforeUnmount);
    } finally {
      vi.useRealTimers();
    }
  });

  it('computes ttsStatus from confirmed activeEngine rather than unconfirmed selected provider', async () => {
    let engineChangedCb: ((state: { provider?: string; activeEngine?: string | null; lastErrorReason?: string | null }) => void) | null = null;

    (globalThis as any).window = {
      api: {
        getTtsServerStatus: vi.fn().mockResolvedValue({ online: true, status: 'ready', modelInstalled: true }),
        getTtsActiveEngine: vi.fn().mockResolvedValue({ provider: 'silero', activeEngine: null }),
        onTtsEngineChanged: vi.fn((cb: any) => {
          engineChangedCb = cb;
          return () => {};
        }),
        setTtsProvider: vi.fn().mockResolvedValue({ provider: 'silero', activeEngine: null }),
        getTtsPresets: vi.fn().mockResolvedValue([]),
        getTtsTier: vi.fn().mockResolvedValue('heavy')
      }
    };

    mockSettingsStore.ttsProvider = 'silero';
    const section = useTtsSection();
    await mountedCallbacks[0]();

    // Provider is selected and Silero server is online, but activeEngine is not confirmed -> must NOT report active Silero
    expect(section.confirmedActiveEngine.value).toBeNull();
    expect(section.ttsStatus.value.headerLabel).toBe('СЕРВЕР ОНЛАЙН · ОЖИДАНИЕ');
    expect(section.ttsStatus.value.activeEngineLabel).toBe('Ожидание синтеза');
    expect(section.ttsStatus.value.readinessLayer).not.toBe('active');

    // Explicit provider change returning unconfirmed activeEngine keeps status unconfirmed
    await section.onProviderValueChange('silero');
    expect(section.confirmedActiveEngine.value).toBeNull();
    expect(section.ttsStatus.value.headerLabel).toBe('СЕРВЕР ОНЛАЙН · ОЖИДАНИЕ');
    expect(section.ttsStatus.value.activeEngineLabel).toBe('Ожидание синтеза');

    // Engine-changed IPC with provider only (activeEngine: null) still must NOT treat provider as activeEngine
    engineChangedCb!({ provider: 'silero', activeEngine: null });
    expect(section.confirmedActiveEngine.value).toBeNull();
    expect(section.ttsStatus.value.headerLabel).toBe('СЕРВЕР ОНЛАЙН · ОЖИДАНИЕ');

    // Once activeEngine is confirmed as 'silero', ttsStatus transitions to active Silero
    engineChangedCb!({ provider: 'auto', activeEngine: 'silero' });
    expect(section.confirmedActiveEngine.value).toBe('silero');
    expect(section.ttsStatus.value.headerLabel).toBe('АКТИВЕН: SILERO');
    expect(section.ttsStatus.value.activeEngineLabel).toBe('Silero');
    expect(section.ttsStatus.value.readinessLayer).toBe('active');

    unmountedCallbacks[0]();
  });
});
