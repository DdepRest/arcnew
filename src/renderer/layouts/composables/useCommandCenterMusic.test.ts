import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { setActivePinia, createPinia } from 'pinia';
import { useCommandCenterMusic, VK_CONTROL_TIMEOUT_MS } from './useCommandCenterMusic';
import { useCommandCenter } from './useCommandCenter';
import { useUIStore } from '../../stores/ui.store';

let unmountedCallbacks: Array<() => void> = [];

vi.mock('vue', async () => {
  const actual = await vi.importActual<typeof import('vue')>('vue');
  return {
    ...actual,
    onMounted: vi.fn(),
    onUnmounted: vi.fn((cb: () => void) => {
      unmountedCallbacks.push(cb);
    })
  };
});

describe('ARC-074.6 — useCommandCenterMusic timeout registry, unmount guards, and VK music controls', () => {
  beforeEach(() => {
    setActivePinia(createPinia());
    unmountedCallbacks = [];
    vi.clearAllMocks();
    vi.useFakeTimers();

    vi.stubGlobal('document', {
      createElement: vi.fn().mockImplementation((tag: string) => {
        let val = '';
        return {
          tag,
          get value() {
            return val;
          },
          set value(v: string) {
            val = v;
          }
        };
      })
    });
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  const setupOnlineStore = () => {
    const uiStore = useUIStore();
    uiStore.setVkConnectionStatus({
      connectedClientsCount: 1,
      serverPort: 8765,
      serverError: null,
      serverRunning: true
    });
    return uiStore;
  };

  it('1. clears timeout and removes registry entry when VK request succeeds before 4000 ms', async () => {
    let resolveVk!: (res: any) => void;
    const mockVkControl = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveVk = resolve;
        })
    );
    vi.stubGlobal('window', {
      api: { vkControl: mockVkControl },
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });

    const uiStore = setupOnlineStore();
    const showToast = vi.fn();
    const music = useCommandCenterMusic({ uiStore, showToast });

    const reqPromise = music.vkControlWithTimeout('play');
    expect(music.pendingTimeouts.size).toBe(1);

    resolveVk({ success: true, clientCount: 1 });
    const res = await reqPromise;

    expect(res).toEqual({ success: true, clientCount: 1 });
    expect(music.pendingTimeouts.size).toBe(0);

    // Advancing past 4000 ms after resolution does nothing
    vi.advanceTimersByTime(VK_CONTROL_TIMEOUT_MS + 1000);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('2. rejects with Error("TIMEOUT") after 4000 ms and surfaces the exact Russian timeout toast', async () => {
    const mockVkControl = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal('window', {
      api: { vkControl: mockVkControl },
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const uiStore = setupOnlineStore();
    const showToast = vi.fn();
    const music = useCommandCenterMusic({ uiStore, showToast });

    const togglePromise = music.toggleMusic();
    expect(music.isMediaCommandPending.value).toBe(true);
    expect(music.pendingTimeouts.size).toBe(1);

    vi.advanceTimersByTime(3999);
    expect(music.isMediaCommandPending.value).toBe(true);

    vi.advanceTimersByTime(1);
    await togglePromise;

    expect(music.pendingTimeouts.size).toBe(0);
    expect(music.isMediaCommandPending.value).toBe(false);
    expect(showToast).toHaveBeenCalledWith(
      'Превышено время ожидания VK. Управление возвращено.',
      'error'
    );
    errorSpy.mockRestore();
  });

  it('3. settles multiple pending timeout operations with Error("UNMOUNTED") on unmount and cleanup is idempotent', async () => {
    const mockVkControl = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal('window', {
      api: { vkControl: mockVkControl },
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });

    const uiStore = setupOnlineStore();
    const showToast = vi.fn();
    const music = useCommandCenterMusic({ uiStore, showToast });

    const p1 = music.vkControlWithTimeout('play');
    const p2 = music.vkControlWithTimeout('next');
    const p3 = music.vkControlWithTimeout('shuffle');
    expect(music.pendingTimeouts.size).toBe(3);

    // Trigger unmount cleanup
    expect(unmountedCallbacks.length).toBeGreaterThan(0);
    unmountedCallbacks.forEach((cb) => cb());

    // Calling cleanupMusicTimers repeatedly must be safe and idempotent
    expect(() => {
      music.cleanupMusicTimers();
      music.cleanupMusicTimers();
    }).not.toThrow();

    expect(music.pendingTimeouts.size).toBe(0);
    await expect(p1).rejects.toThrow('UNMOUNTED');
    await expect(p2).rejects.toThrow('UNMOUNTED');
    await expect(p3).rejects.toThrow('UNMOUNTED');

    // Subsequent calls after disposal reject immediately with UNMOUNTED
    await expect(music.vkControlWithTimeout('pause')).rejects.toThrow('UNMOUNTED');
  });

  it('4. UNMOUNTED errors during active discrete commands do not produce console.error or user-facing error toasts', async () => {
    const mockVkControl = vi.fn(() => new Promise(() => {}));
    vi.stubGlobal('window', {
      api: { vkControl: mockVkControl },
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});

    const uiStore = setupOnlineStore();
    uiStore.setMusicState('paused');
    const showToast = vi.fn();
    const music = useCommandCenterMusic({ uiStore, showToast });

    const pendingAction = music.toggleMusic();
    expect(music.pendingTimeouts.size).toBe(1);

    music.cleanupMusicTimers();
    await pendingAction;

    expect(errorSpy).not.toHaveBeenCalled();
    expect(showToast).not.toHaveBeenCalled();
    expect(uiStore.musicState).toBe('paused');
    errorSpy.mockRestore();
  });

  it('5. guards against post-await store mutations and toasts when VK IPC resolves at the same microtask boundary as unmount', async () => {
    let resolveVk!: (res: any) => void;
    const mockVkControl = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveVk = resolve;
        })
    );
    vi.stubGlobal('window', {
      api: { vkControl: mockVkControl },
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });

    const uiStore = setupOnlineStore();
    uiStore.setMusicState('paused');
    const showToast = vi.fn();
    const music = useCommandCenterMusic({ uiStore, showToast });

    const actionPromise = music.toggleMusic();

    // Resolve IPC and immediately dispose in the same synchronous turn before microtask resumption
    resolveVk({ success: true, clientCount: 1 });
    music.cleanupMusicTimers();

    await actionPromise;

    // Post-await isDisposed guard prevents store mutation and toast
    expect(uiStore.musicState).toBe('paused');
    expect(showToast).not.toHaveBeenCalled();

    // Calling discrete actions after disposal performs no synchronous fallback or store mutation
    await music.toggleMute();
    expect(uiStore.musicVolume).toBe(0.5);
  });

  it('6. keeps handleVolumeInput on direct window.api.vkControl without 4000 ms timeout wrapper', async () => {
    let resolveVol!: (res: any) => void;
    const mockVkControl = vi.fn(
      () =>
        new Promise((resolve) => {
          resolveVol = resolve;
        })
    );
    vi.stubGlobal('window', {
      api: { vkControl: mockVkControl },
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });

    const uiStore = setupOnlineStore();
    uiStore.setMusicVolume(0.5);
    const showToast = vi.fn();
    const music = useCommandCenterMusic({ uiStore, showToast });

    const input = document.createElement('input');
    input.value = '0.85';
    const volPromise = music.handleVolumeInput({ target: input } as unknown as Event);

    // Must not register a 4000 ms timeout in pendingTimeouts
    expect(music.pendingTimeouts.size).toBe(0);
    expect(uiStore.musicVolume).toBe(0.85);

    // Advancing past 4000 ms must NOT cause a timeout rollback or toast on slider input
    vi.advanceTimersByTime(10000);
    expect(uiStore.musicVolume).toBe(0.85);
    expect(showToast).not.toHaveBeenCalled();

    resolveVol({ success: true, clientCount: 1 });
    await volPromise;
    expect(uiStore.musicVolume).toBe(0.85);
  });

  it('7. invalidates older out-of-order volume responses and suppresses late volume responses after unmount', async () => {
    const resolvers: Array<(res: any) => void> = [];
    const mockVkControl = vi.fn(
      () =>
        new Promise((resolve) => {
          resolvers.push(resolve);
        })
    );
    vi.stubGlobal('window', {
      api: { vkControl: mockVkControl },
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });

    const uiStore = setupOnlineStore();
    uiStore.setMusicVolume(0.5);
    const showToast = vi.fn();
    const music = useCommandCenterMusic({ uiStore, showToast });

    const input1 = document.createElement('input');
    input1.value = '0.2';
    const p1 = music.handleVolumeInput({ target: input1 } as unknown as Event);

    const input2 = document.createElement('input');
    input2.value = '0.9';
    const p2 = music.handleVolumeInput({ target: input2 } as unknown as Event);

    // Second request succeeds first
    resolvers[1]({ success: true, clientCount: 1 });
    await p2;
    expect(uiStore.musicVolume).toBe(0.9);

    // First (older) request fails later — must NOT roll back the newer 0.9 volume or show toast
    resolvers[0]({ success: false, reason: 'stale' });
    await p1;
    expect(uiStore.musicVolume).toBe(0.9);
    expect(showToast).not.toHaveBeenCalled();

    // Now start a 3rd volume request, then unmount before it resolves with failure
    const input3 = document.createElement('input');
    input3.value = '0.4';
    const p3 = music.handleVolumeInput({ target: input3 } as unknown as Event);
    expect(uiStore.musicVolume).toBe(0.4);

    music.cleanupMusicTimers();

    resolvers[2]({ success: false, reason: 'failed_after_unmount' });
    await p3;

    // Must not roll back or show toast after unmount
    expect(uiStore.musicVolume).toBe(0.4);
    expect(showToast).not.toHaveBeenCalled();
  });

  it('8. preserves the exact five-line visibleLyrics window and center-line calculation', () => {
    const uiStore = setupOnlineStore();
    const showToast = vi.fn();
    const music = useCommandCenterMusic({ uiStore, showToast });

    expect(music.visibleLyrics.value).toEqual([]);

    uiStore.musicLyrics = [
      '  Строка 1  ',
      '',
      'Строка 2',
      'Строка 3',
      'Строка 4',
      'Строка 5',
      'Строка 6',
      'Строка 7',
      'Строка 8'
    ].join('\n');
    uiStore.musicDuration = 80;
    uiStore.musicCurrentTime = 40; // progress = 0.5 -> lineIndex = Math.floor(0.5 * 8) = 4 ('Строка 5')

    // start = max(0, 4 - 2) = 2 ('Строка 3'), end = min(8, 2 + 5) = 7 ('Строка 7')
    expect(music.visibleLyrics.value).toEqual([
      { text: 'Строка 3', isCenter: false },
      { text: 'Строка 4', isCenter: false },
      { text: 'Строка 5', isCenter: true },
      { text: 'Строка 6', isCenter: false },
      { text: 'Строка 7', isCenter: false }
    ]);

    // At 100% progress, clamps lineIndex to lines.length - 1
    uiStore.musicCurrentTime = 80;
    const endWindow = music.visibleLyrics.value;
    expect(endWindow[endWindow.length - 1]).toEqual({ text: 'Строка 8', isCenter: true });
  });

  it('9. preserves playback actions, VK payloads, state mutations, Russian error messages, and the 34-property useCommandCenter contract', async () => {
    const mockVkControl = vi.fn().mockResolvedValue({ success: true, clientCount: 1 });
    vi.stubGlobal('window', {
      api: {
        vkControl: mockVkControl,
        listFiles: vi.fn().mockResolvedValue([])
      },
      innerWidth: 1280,
      innerHeight: 800,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn()
    });

    const cc = useCommandCenter();
    const expectedKeys = [
      'uiStore',
      'settingsStore',
      'isAwakening',
      'toasts',
      'showToast',
      'localizations',
      'isCanvasActive',
      'visibleLyrics',
      'coreCenter',
      'coreScaleProps',
      'coreStyle',
      'projectionTitle',
      'isUnhandledTab',
      'closeProjection',
      'handleCoreClick',
      'formatTime',
      'toggleMusic',
      'nextTrack',
      'prevTrack',
      'seekTrack',
      'toggleShuffle',
      'toggleRepeat',
      'toggleLike',
      'toggleMute',
      'handleVolumeInput',
      'isMediaCommandPending',
      'fileSearch',
      'selectedFile',
      'filteredFiles',
      'triggerWorkspaceAction',
      'isCameraActive',
      'videoPlayer',
      'initializeCamera',
      'stopCamera'
    ];
    expect(Object.keys(cc)).toEqual(expectedKeys);
    expect(Object.keys(cc)).toHaveLength(34);

    setupOnlineStore();
    cc.uiStore.musicDuration = 200;

    // seekTrack clamps percentage to [0, 100] and sends { percentage }
    await cc.seekTrack(150);
    expect(mockVkControl).toHaveBeenLastCalledWith('seek', { percentage: 100 });
    expect(cc.uiStore.musicCurrentTime).toBe(200);

    // toggleRepeat cycles off -> playlist -> track -> off
    cc.uiStore.setMusicRepeated('off');
    await cc.toggleRepeat();
    expect(cc.uiStore.musicRepeated).toBe('playlist');
    await cc.toggleRepeat();
    expect(cc.uiStore.musicRepeated).toBe('track');
    await cc.toggleRepeat();
    expect(cc.uiStore.musicRepeated).toBe('off');

    // toggleMute stores prevVolume and restores it
    cc.uiStore.setMusicVolume(0.65);
    await cc.toggleMute();
    expect(mockVkControl).toHaveBeenLastCalledWith('volume', { value: 0 });
    expect(cc.uiStore.musicVolume).toBe(0);
    await cc.toggleMute();
    expect(mockVkControl).toHaveBeenLastCalledWith('volume', { value: 0.65 });
    expect(cc.uiStore.musicVolume).toBe(0.65);
  });
});
