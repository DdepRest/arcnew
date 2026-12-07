import { computed, ref, watch, onMounted, onUnmounted, type Ref } from 'vue';
import { useUIStore } from '../../stores/ui.store';
import { useEcoStore } from '../../stores/eco.store';

export interface MusicLocalizations {
  shuffle: string;
  repeatTrack: string;
  repeatPlaylist: string;
  repeatOff: string;
  likeRemove: string;
  likeAdd: string;
  volume: string;
  bgStream: string;
}

export function useMusicCapsulePlayer(
  widgetRef: Ref<HTMLElement | null>,
  emit: {
    (e: 'prevTrack'): void;
    (e: 'nextTrack'): void;
    (e: 'seekTrack', percentage: number): void;
  }
) {
  const uiStore = useUIStore();
  const ecoStore = useEcoStore();

  const progressBarRef = ref<HTMLElement | null>(null);
  const hoverPercentage = ref(0);
  const isHovering = ref(false);
  const isScrubbing = ref(false);
  const scrubPercentage = ref(0);
  const localCurrentTime = ref(uiStore.musicCurrentTime || 0);

  watch(() => uiStore.musicCurrentTime, (newTime) => {
    if (!isScrubbing.value) localCurrentTime.value = newTime;
  });

  watch(() => uiStore.musicTitle, () => {
    localCurrentTime.value = uiStore.musicCurrentTime || 0;
  });

  const handlePrevTrack = () => {
    if (localCurrentTime.value > 2) localCurrentTime.value = 0;
    emit('prevTrack');
  };

  const handleNextTrack = () => {
    localCurrentTime.value = 0;
    emit('nextTrack');
  };

  let tickerFrameId: number | null = null;
  let lastTickerTime = 0;
  const isVisibleInViewport = ref(true);
  let observer: IntersectionObserver | null = null;

  const checkTickShouldRun = () => {
    const active = uiStore.musicState === 'playing' || isScrubbing.value;
    return active && document.visibilityState === 'visible' && ecoStore.isWindowFocused && isVisibleInViewport.value;
  };

  const tick = (now: number) => {
    if (!checkTickShouldRun()) { tickerFrameId = null; return; }
    if (now - lastTickerTime >= 33) {
      lastTickerTime = now;
      if (uiStore.musicState === 'playing' && !isScrubbing.value && uiStore.musicDuration > 0) {
        localCurrentTime.value = Math.min(uiStore.musicDuration, localCurrentTime.value + 0.033);
      }
    }
    tickerFrameId = requestAnimationFrame(tick);
  };

  const updateTickState = () => {
    if (checkTickShouldRun()) {
      if (tickerFrameId === null) {
        lastTickerTime = performance.now();
        tickerFrameId = requestAnimationFrame(tick);
      }
    } else if (tickerFrameId !== null) {
      cancelAnimationFrame(tickerFrameId);
      tickerFrameId = null;
    }
  };

  watch(() => [uiStore.musicState, isScrubbing.value, ecoStore.isWindowFocused], updateTickState);

  const calculatePercentFromEvent = (e: MouseEvent): number => {
    if (!progressBarRef.value) return 0;
    const rect = progressBarRef.value.getBoundingClientRect();
    if (rect.width <= 0) return 0;
    return Math.max(0, Math.min(100, ((e.clientX - rect.left) / rect.width) * 100));
  };

  const onGlobalMouseMove = (e: MouseEvent) => {
    if (isScrubbing.value) scrubPercentage.value = calculatePercentFromEvent(e);
  };

  const onGlobalMouseUp = (e: MouseEvent) => {
    if (!isScrubbing.value) return;
    const finalPct = calculatePercentFromEvent(e);
    isScrubbing.value = false;
    window.removeEventListener('mousemove', onGlobalMouseMove);
    window.removeEventListener('mouseup', onGlobalMouseUp);
    if (uiStore.musicDuration > 0) {
      localCurrentTime.value = (finalPct / 100) * uiStore.musicDuration;
      emit('seekTrack', finalPct);
    }
  };

  onMounted(() => {
    if (widgetRef.value) {
      observer = new IntersectionObserver((entries) => {
        isVisibleInViewport.value = entries[0].isIntersecting;
        updateTickState();
      });
      observer.observe(widgetRef.value);
    }
    document.addEventListener('visibilitychange', updateTickState);
    updateTickState();
  });

  onUnmounted(() => {
    if (observer) { observer.disconnect(); observer = null; }
    document.removeEventListener('visibilitychange', updateTickState);
    if (tickerFrameId !== null) cancelAnimationFrame(tickerFrameId);
    window.removeEventListener('mousemove', onGlobalMouseMove);
    window.removeEventListener('mouseup', onGlobalMouseUp);
  });

  const displayCurrentTime = computed(() =>
    isScrubbing.value && uiStore.musicDuration > 0 ? (scrubPercentage.value / 100) * uiStore.musicDuration : localCurrentTime.value
  );

  const currentProgressPercent = computed(() => {
    if (isScrubbing.value) return scrubPercentage.value;
    if (!uiStore.musicDuration || uiStore.musicDuration <= 0) return 0;
    return Math.min(100, Math.max(0, (localCurrentTime.value / uiStore.musicDuration) * 100));
  });

  const updateHover = (e: MouseEvent) => {
    isHovering.value = true;
    hoverPercentage.value = calculatePercentFromEvent(e);
  };

  const startSeekDrag = (e: MouseEvent) => {
    if (uiStore.vkConnectedClientsCount === 0 || !uiStore.musicDuration) return;
    isScrubbing.value = true;
    scrubPercentage.value = calculatePercentFromEvent(e);
    window.addEventListener('mousemove', onGlobalMouseMove);
    window.addEventListener('mouseup', onGlobalMouseUp);
  };

  const stepProgress = (deltaSeconds: number) => {
    if (uiStore.vkConnectedClientsCount === 0 || !uiStore.musicDuration) return;
    const newTime = Math.max(0, Math.min(uiStore.musicDuration, localCurrentTime.value + deltaSeconds));
    localCurrentTime.value = newTime;
    emit('seekTrack', (newTime / uiStore.musicDuration) * 100);
  };

  const shouldScrollTitle = computed(() => (uiStore.musicTitle || '').length > 28);

  return {
    progressBarRef,
    hoverPercentage,
    isHovering,
    isScrubbing,
    displayCurrentTime,
    currentProgressPercent,
    handlePrevTrack,
    handleNextTrack,
    updateHover,
    startSeekDrag,
    stepProgress,
    shouldScrollTitle
  };
}
