import { ref, computed, onUnmounted } from 'vue';
import type { useUIStore } from '../../stores/ui.store';
import type { VkCommandAction, VkControlPayload, VkSendResult } from '../../../shared/types/ipc';

export const VK_CONTROL_TIMEOUT_MS = 4000;

export interface PendingMusicTimeout {
  timerId: ReturnType<typeof setTimeout>;
  cancelOnUnmount: () => void;
}

export interface UseCommandCenterMusicOptions {
  uiStore: ReturnType<typeof useUIStore>;
  showToast: (message: string, type?: 'info' | 'success' | 'error', duration?: number) => unknown;
}

export function useCommandCenterMusic(options: UseCommandCenterMusicOptions) {
  const { uiStore, showToast } = options;

  const isMediaCommandPending = ref(false);
  const prevVolume = ref(0.5);
  const pendingTimeouts = new Set<PendingMusicTimeout>();
  let volumeTxId = 0;
  let isDisposed = false;

  const visibleLyrics = computed(() => {
    if (!uiStore.musicLyrics) return [];
    const lines = uiStore.musicLyrics.split('\n').map((l) => l.trim()).filter((l) => l);
    if (lines.length === 0) return [];

    const duration = uiStore.musicDuration || 1;
    const current = uiStore.musicCurrentTime || 0;
    const progress = Math.max(0, Math.min(1, current / duration));
    let lineIndex = Math.floor(progress * lines.length);
    if (lineIndex >= lines.length) lineIndex = lines.length - 1;

    const start = Math.max(0, lineIndex - 2);
    const end = Math.min(lines.length, start + 5);

    return lines.slice(start, end).map((text, i) => ({
      text,
      isCenter: start + i === lineIndex
    }));
  });

  const vkControlWithTimeout = async (
    action: VkCommandAction,
    data?: VkControlPayload
  ): Promise<VkSendResult> => {
    if (isDisposed) throw new Error('UNMOUNTED');
    if (!window.api?.vkControl) throw new Error('API not available');

    let settled = false;
    let entry: PendingMusicTimeout | undefined;

    const timeoutPromise = new Promise<never>((_, reject) => {
      const rejectOnce = (err: Error) => {
        if (settled) return;
        settled = true;
        reject(err);
      };

      const timerId = setTimeout(() => {
        if (entry) pendingTimeouts.delete(entry);
        rejectOnce(new Error('TIMEOUT'));
      }, VK_CONTROL_TIMEOUT_MS);

      entry = {
        timerId,
        cancelOnUnmount: () => {
          clearTimeout(timerId);
          rejectOnce(new Error('UNMOUNTED'));
        }
      };
      pendingTimeouts.add(entry);
    });

    const requestPromise = (
      data !== undefined ? window.api.vkControl(action, data) : window.api.vkControl(action)
    ).then(
      (res) => {
        if (settled) throw new Error('UNMOUNTED');
        settled = true;
        return res;
      },
      (err) => {
        if (settled) throw new Error('UNMOUNTED');
        settled = true;
        throw err;
      }
    );

    try {
      return await Promise.race([requestPromise, timeoutPromise]);
    } finally {
      if (entry) {
        clearTimeout(entry.timerId);
        pendingTimeouts.delete(entry);
      }
    }
  };

  const cleanupMusicTimers = () => {
    isDisposed = true;
    volumeTxId++;
    const activeEntries = Array.from(pendingTimeouts);
    pendingTimeouts.clear();
    for (const entry of activeEntries) {
      clearTimeout(entry.timerId);
      entry.cancelOnUnmount();
    }
  };

  const handleDiscreteCommandError = (e: unknown) => {
    const errMessage = e instanceof Error ? e.message : String(e);
    if (isDisposed || errMessage === 'UNMOUNTED') return;
    console.error(e);
    if (errMessage === 'TIMEOUT') {
      showToast('Превышено время ожидания VK. Управление возвращено.', 'error');
    } else {
      showToast('Ошибка отправки команды VK', 'error');
    }
  };

  const toggleMusic = async () => {
    if (isDisposed) return;
    if (!uiStore.vkActive) {
      showToast('Откройте вкладку VK Музыка в браузере', 'info');
      return;
    }
    if (isMediaCommandPending.value) return;
    isMediaCommandPending.value = true;
    uiStore.musicLastLocalCommandAt = Date.now();
    try {
      if (typeof window.api?.vkControl === 'function') {
        const action = uiStore.musicState === 'playing' ? 'pause' : 'play';
        const res = await vkControlWithTimeout(action);
        if (isDisposed) return;
        if (res && res.success) {
          uiStore.setMusicState(uiStore.musicState === 'playing' ? 'paused' : 'playing');
        } else {
          showToast('Не удалось изменить статус воспроизведения VK', 'error');
        }
      }
    } catch (e: unknown) {
      handleDiscreteCommandError(e);
    } finally {
      if (!isDisposed) isMediaCommandPending.value = false;
    }
  };

  const nextTrack = async () => {
    if (isDisposed || isMediaCommandPending.value) return;
    if (!uiStore.vkActive) {
      showToast('Откройте вкладку VK Музыка в браузере', 'info');
      return;
    }
    isMediaCommandPending.value = true;
    try {
      if (typeof window.api?.vkControl === 'function') {
        const res = await vkControlWithTimeout('next');
        if (isDisposed) return;
        if (res && res.success) {
          uiStore.setMusicState('playing');
        } else {
          showToast('Не удалось переключить трек VK', 'error');
        }
      }
    } catch (e: unknown) {
      handleDiscreteCommandError(e);
    } finally {
      if (!isDisposed) isMediaCommandPending.value = false;
    }
  };

  const prevTrack = async () => {
    if (isDisposed || isMediaCommandPending.value) return;
    if (!uiStore.vkActive) {
      showToast('Откройте вкладку VK Музыка в браузере', 'info');
      return;
    }
    isMediaCommandPending.value = true;
    try {
      if (typeof window.api?.vkControl === 'function') {
        const res = await vkControlWithTimeout('prev');
        if (isDisposed) return;
        if (res && res.success) {
          uiStore.setMusicState('playing');
        } else {
          showToast('Не удалось переключить трек VK', 'error');
        }
      }
    } catch (e: unknown) {
      handleDiscreteCommandError(e);
    } finally {
      if (!isDisposed) isMediaCommandPending.value = false;
    }
  };

  const seekTrack = async (percentage: number) => {
    if (isDisposed || isMediaCommandPending.value) return;
    const clampedPct = Math.min(100, Math.max(0, Number(percentage) || 0));
    if (!uiStore.vkActive && uiStore.musicDuration <= 0) {
      showToast('Откройте вкладку VK Музыка в браузере', 'info');
      return;
    }
    isMediaCommandPending.value = true;
    try {
      if (uiStore.vkActive && typeof window.api?.vkControl === 'function') {
        const res = await vkControlWithTimeout('seek', { percentage: clampedPct });
        if (isDisposed) return;
        if (res && res.success) {
          uiStore.musicLastSeekTime = Date.now();
          uiStore.musicCurrentTime = Math.floor((clampedPct / 100) * uiStore.musicDuration);
        } else {
          showToast('Не удалось перемотать трек VK', 'error');
        }
      } else if (uiStore.musicDuration > 0) {
        uiStore.musicLastSeekTime = Date.now();
        uiStore.musicCurrentTime = Math.floor((clampedPct / 100) * uiStore.musicDuration);
      }
    } catch (e: unknown) {
      handleDiscreteCommandError(e);
    } finally {
      if (!isDisposed) isMediaCommandPending.value = false;
    }
  };

  const toggleShuffle = async () => {
    if (isDisposed || isMediaCommandPending.value) return;
    isMediaCommandPending.value = true;
    try {
      if (uiStore.vkActive && typeof window.api?.vkControl === 'function') {
        const nextVal = !uiStore.musicShuffled;
        const res = await vkControlWithTimeout('shuffle');
        if (isDisposed) return;
        if (res && res.success) {
          uiStore.setMusicShuffled(nextVal);
        } else {
          showToast('Не удалось изменить режим перемешивания VK', 'error');
        }
      }
    } catch (e: unknown) {
      handleDiscreteCommandError(e);
    } finally {
      if (!isDisposed) isMediaCommandPending.value = false;
    }
  };

  const toggleRepeat = async () => {
    if (isDisposed || isMediaCommandPending.value) return;
    isMediaCommandPending.value = true;
    try {
      if (uiStore.vkActive && typeof window.api?.vkControl === 'function') {
        const current = uiStore.musicRepeated;
        const nextMode: 'off' | 'track' | 'playlist' =
          current === 'off' || current === false ? 'playlist' : current === 'playlist' ? 'track' : 'off';
        const res = await vkControlWithTimeout('repeat');
        if (isDisposed) return;
        if (res && res.success) {
          uiStore.setMusicRepeated(nextMode);
        } else {
          showToast('Не удалось изменить режим повтора VK', 'error');
        }
      }
    } catch (e: unknown) {
      handleDiscreteCommandError(e);
    } finally {
      if (!isDisposed) isMediaCommandPending.value = false;
    }
  };

  const toggleLike = async () => {
    if (isDisposed || isMediaCommandPending.value) return;
    if (!uiStore.vkActive) {
      showToast('Для добавления трека откройте вкладку VK Музыка в браузере', 'info');
      return;
    }
    isMediaCommandPending.value = true;
    try {
      if (typeof window.api?.vkControl === 'function') {
        const nextVal = !uiStore.musicLiked;
        const action = nextVal ? 'save' : 'remove';
        const res = await vkControlWithTimeout(action);
        if (isDisposed) return;
        if (res && res.success) {
          uiStore.setMusicLiked(nextVal);
        } else {
          showToast('Не удалось обновить избранное VK', 'error');
        }
      }
    } catch (e: unknown) {
      handleDiscreteCommandError(e);
    } finally {
      if (!isDisposed) isMediaCommandPending.value = false;
    }
  };

  const toggleMute = async () => {
    if (isDisposed || isMediaCommandPending.value) return;
    isMediaCommandPending.value = true;
    try {
      if (uiStore.vkActive && typeof window.api?.vkControl === 'function') {
        if (uiStore.musicVolume > 0) {
          const oldVol = uiStore.musicVolume;
          prevVolume.value = oldVol;
          const res = await vkControlWithTimeout('volume', { value: 0 });
          if (isDisposed) return;
          if (res && res.success) uiStore.setMusicVolume(0);
          else showToast('Не удалось изменить громкость VK', 'error');
        } else {
          const targetVol = prevVolume.value;
          const res = await vkControlWithTimeout('volume', { value: targetVol });
          if (isDisposed) return;
          if (res && res.success) uiStore.setMusicVolume(targetVol);
          else showToast('Не удалось изменить громкость VK', 'error');
        }
      } else if (uiStore.musicVolume > 0) {
        prevVolume.value = uiStore.musicVolume;
        uiStore.setMusicVolume(0);
      } else {
        uiStore.setMusicVolume(prevVolume.value);
      }
    } catch (e: unknown) {
      handleDiscreteCommandError(e);
    } finally {
      if (!isDisposed) isMediaCommandPending.value = false;
    }
  };

  const handleVolumeInput = async (e: Event) => {
    if (isDisposed) return;
    const input = e.target as HTMLInputElement;
    const val = parseFloat(input.value);
    const oldVol = uiStore.musicVolume;

    uiStore.setMusicVolume(val);

    if (uiStore.vkActive && window.api?.vkControl) {
      volumeTxId++;
      const currentTxId = volumeTxId;
      try {
        const res = await window.api.vkControl('volume', { value: val });
        if (isDisposed || currentTxId !== volumeTxId) return;
        if (!res || !res.success) {
          uiStore.setMusicVolume(oldVol);
          input.value = String(oldVol);
          showToast('Не удалось изменить громкость VK', 'error');
        }
      } catch {
        if (isDisposed || currentTxId !== volumeTxId) return;
        uiStore.setMusicVolume(oldVol);
        input.value = String(oldVol);
        showToast('Ошибка отправки команды VK', 'error');
      }
    }
  };

  onUnmounted(cleanupMusicTimers);

  return {
    visibleLyrics,
    isMediaCommandPending,
    prevVolume,
    pendingTimeouts,
    vkControlWithTimeout,
    cleanupMusicTimers,
    toggleMusic,
    nextTrack,
    prevTrack,
    seekTrack,
    toggleShuffle,
    toggleRepeat,
    toggleLike,
    toggleMute,
    handleVolumeInput
  };
}
