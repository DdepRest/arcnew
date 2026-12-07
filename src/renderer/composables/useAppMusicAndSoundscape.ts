import { watch } from 'vue';
import { logger } from '../utils/logger';
import { useUIStore } from '../stores/ui.store';
import { audioManager } from './useAudioManager';
import { audioDuckingManager } from '../audio/audio-ducking-manager';

const RADIO_STREAMS = [
  'https://coderadio-relay-ffm.freecodecamp.org/radio/8010/radio.mp3',
  'https://coderadio-relay-ams.freecodecamp.org/radio/8010/radio.mp3',
  'https://coderadio-admin.freecodecamp.org/radio/8010/radio.mp3'
];

export function useAppMusicAndSoundscape() {
  const uiStore = useUIStore();

  let currentAudio: HTMLAudioElement | null = null;
  let musicAudio: HTMLAudioElement | null = null;
  let ambientAudioCtx: AudioContext | null = null;
  let ambientGain: GainNode | null = null;
  let ambientOscillators: OscillatorNode[] = [];
  let isAmbientPlaying = false;
  let isActivatingAmbientFallback = false;
  let unsubVkConnectionStatus: (() => void) | null = null;
  let unsubVkStatus: (() => void) | null = null;

  const stopAmbientSoundscape = () => {
    if (ambientOscillators.length > 0) {
      ambientOscillators.forEach(osc => {
        try {
          osc.stop();
          osc.disconnect();
        } catch (_) { logger.warn('Ignored error in catch', _); }
      });
      ambientOscillators = [];
    }
    isAmbientPlaying = false;
  };

  const pauseAmbientSoundscape = () => {
    if (ambientAudioCtx && ambientAudioCtx.state === 'running') {
      ambientAudioCtx.suspend().catch(() => {});
    }
    isAmbientPlaying = false;
  };

  const startAmbientSoundscape = () => {
    try {
      const AudioCtx = window.AudioContext || (window as any).webkitAudioContext;
      if (!ambientAudioCtx) ambientAudioCtx = new AudioCtx();
      if (ambientAudioCtx.state === 'suspended') ambientAudioCtx.resume().catch(() => {});

      stopAmbientSoundscape();

      ambientGain = ambientAudioCtx.createGain();
      const vol = uiStore.musicVolume !== undefined ? uiStore.musicVolume : 0.5;
      ambientGain.gain.setValueAtTime(Math.max(0, Math.min(1, vol)) * 0.12, ambientAudioCtx.currentTime);

      const filter = ambientAudioCtx.createBiquadFilter();
      filter.type = 'lowpass';
      filter.frequency.setValueAtTime(450, ambientAudioCtx.currentTime);

      const freqs = [108, 162, 216, 324];
      ambientOscillators = freqs.map((freq, idx) => {
        const osc = ambientAudioCtx!.createOscillator();
        osc.type = idx % 2 === 0 ? 'sine' : 'triangle';
        osc.frequency.setValueAtTime(freq, ambientAudioCtx!.currentTime);

        const subGain = ambientAudioCtx!.createGain();
        subGain.gain.setValueAtTime(0.25 / freqs.length, ambientAudioCtx!.currentTime);

        osc.connect(subGain);
        subGain.connect(filter);
        try { osc.start(); } catch (_) { logger.warn('Ignored error in catch', _); }
        return osc;
      });

      filter.connect(ambientGain);
      ambientGain.connect(ambientAudioCtx.destination);
      isAmbientPlaying = true;
      uiStore.setMusicState('playing');
      uiStore.setMusicTitle('A.R.C. Quantum Soundscape');
    } catch (err) {
      console.warn('[Soundscape] Ambient soundscape notice:', err);
      uiStore.setMusicState('playing');
      uiStore.setMusicTitle('A.R.C. Media Stream');
    }
  };

  const resumeAmbientSoundscape = () => {
    if (ambientAudioCtx && ambientAudioCtx.state === 'suspended') {
      ambientAudioCtx.resume().catch(() => {});
      isAmbientPlaying = true;
    } else if (!isAmbientPlaying) {
      startAmbientSoundscape();
    }
  };

  watch(() => uiStore.musicVolume, (newVol) => {
    const clampedVol = Math.max(0, Math.min(1, newVol));
    if (musicAudio) musicAudio.volume = clampedVol;
    if (ambientGain && ambientAudioCtx) {
      try {
        ambientGain.gain.setValueAtTime(clampedVol * 0.12, ambientAudioCtx.currentTime);
      } catch (_) { logger.warn('Ignored error in catch', _); }
    }
  });

  const handleStopAudio = () => {
    if (window.api && (window.api as any).stopSpeak) {
      (window.api as any).stopSpeak().catch((e: any) => console.error('Failed to call stopSpeak', e));
    }
    if (window.api && (window.api as any).abortAiRequest) {
      (window.api as any).abortAiRequest().catch((e: any) => console.error('Failed to abort ai request', e));
    }
    if (audioManager) audioManager.stopAll();
    if (typeof window !== 'undefined' && 'speechSynthesis' in window) {
      try { window.speechSynthesis.cancel(); } catch (_) { logger.warn('Ignored error in catch', _); }
    }
    if (musicAudio) {
      try { musicAudio.pause(); musicAudio.currentTime = 0; } catch (_) { logger.warn('Ignored error in catch', _); }
    }
    if (currentAudio) {
      currentAudio.pause();
      currentAudio.currentTime = 0;
      currentAudio = null;
      if (window.api && (window.api as any).audioDone) (window.api as any).audioDone();
    }
    uiStore.setSoftPaused(false);
    uiStore.setReactorState('idle');
  };

  const handlePauseAudio = () => {
    if (currentAudio) { currentAudio.pause(); uiStore.setSoftPaused(true); }
  };

  const handleResumeAudio = () => {
    if (currentAudio) {
      currentAudio.play().catch(e => console.error('Failed to resume audio', e));
      uiStore.setSoftPaused(false);
    }
  };

  const playRadioStream = (index: number) => {
    if (index >= RADIO_STREAMS.length) {
      if (!isActivatingAmbientFallback) {
        isActivatingAmbientFallback = true;
        console.warn('[Media] All CodeRadio stream relays unreachable, activating Quantum Soundscape.');
        if (musicAudio) {
          try { musicAudio.pause(); } catch (_) { logger.warn('Ignored error in catch', _); }
          musicAudio = null;
        }
        startAmbientSoundscape();
        setTimeout(() => { isActivatingAmbientFallback = false; }, 1200);
      }
      return;
    }

    try {
      if (musicAudio) {
        try { musicAudio.pause(); } catch (_) { logger.warn('Ignored error in catch', _); }
        musicAudio = null;
      }
      musicAudio = new Audio(RADIO_STREAMS[index]);
      musicAudio.loop = true;
      musicAudio.crossOrigin = 'anonymous';
      musicAudio.volume = Math.max(0, Math.min(1, uiStore.musicVolume));

      let hasHandledFailure = false;
      const onStreamFailed = (errReason?: any) => {
        if (hasHandledFailure) return;
        hasHandledFailure = true;
        console.warn(`[Media] CodeRadio relay [${index}] failed (${errReason?.message || errReason || 'offline'}), attempting next relay...`);
        playRadioStream(index + 1);
      };
      musicAudio.onerror = () => onStreamFailed('network/connection reset');
      musicAudio.play().then(() => {
        uiStore.setMusicState('playing');
        uiStore.setMusicTitle('FreeCodeCamp Code Radio');
      }).catch(e => onStreamFailed(e));
    } catch {
      playRadioStream(index + 1);
    }
  };

  const handleLocalMusicPlay = () => {
    if (!uiStore.vkActive) {
      console.warn('[Media] Blocked local play: VK not active');
      return;
    }
    if (isAmbientPlaying && ambientAudioCtx && ambientAudioCtx.state === 'suspended') {
      resumeAmbientSoundscape();
      return;
    }
    if (musicAudio && musicAudio.src) {
      musicAudio.play().then(() => uiStore.setMusicState('playing'))
        .catch(e => {
          console.warn('[Media] Stream playback failed, retrying relays:', e?.message || e);
          playRadioStream(0);
        });
    } else {
      playRadioStream(0);
    }
  };

  const handleLocalMusicPause = () => {
    if (musicAudio) {
      try { musicAudio.pause(); } catch (_) { logger.warn('Ignored error in catch', _); }
    }
    if (isAmbientPlaying) pauseAmbientSoundscape();
    uiStore.setMusicState('paused');
  };

  const mountMediaListeners = () => {
    window.addEventListener('arc:stop-audio', handleStopAudio);
    window.addEventListener('arc:pause-audio', handlePauseAudio);
    window.addEventListener('arc:resume-audio', handleResumeAudio);
    window.addEventListener('arc:music-play', handleLocalMusicPlay);
    window.addEventListener('arc:music-pause', handleLocalMusicPause);
    audioDuckingManager.init();

    const api = window.api as any;
    if (api?.onMediaPlay) {
      api.onMediaPlay((data: { url: string; title: string }) => {
        logger.info('Music play triggered:', data);
        if (!musicAudio) {
          musicAudio = new Audio(data.url);
          musicAudio.loop = true;
          musicAudio.crossOrigin = 'anonymous';
        } else if (musicAudio.src !== data.url) {
          musicAudio.src = data.url;
        }
        musicAudio.volume = uiStore.musicVolume;
        musicAudio.play().then(() => {
          uiStore.setMusicState('playing');
          uiStore.setMusicTitle(data.title || 'Атмосферный Эмбиент');
        }).catch(e => console.error('Music playback failed:', e));
      });
    }
    if (api?.onMediaPause) {
      api.onMediaPause(() => {
        logger.info('Music pause triggered');
        if (musicAudio) { musicAudio.pause(); uiStore.setMusicState('paused'); }
      });
    }
    if (api?.getVkConnectionStatus) {
      api.getVkConnectionStatus().then((status: any) => {
        if (status) uiStore.setVkConnectionStatus(status);
      }).catch((e: any) => console.warn('Failed to get initial VK connection status:', e));
    }
    if (api?.onMediaVkConnectionStatus) {
      unsubVkConnectionStatus = api.onMediaVkConnectionStatus((status: any) => {
        if (status) uiStore.setVkConnectionStatus(status);
      });
    }
    if (api?.onMediaVkStatus) {
      unsubVkStatus = api.onMediaVkStatus((data: any) => uiStore.applyVkStatus(data));
    }
    if (api?.onMediaVolume) {
      api.onMediaVolume((data: any) => {
        const newVol = typeof data === 'number' ? data : data?.volume;
        if (typeof newVol === 'number') {
          uiStore.setMusicVolume(newVol);
          if (musicAudio) musicAudio.volume = newVol;
        }
      });
    }
    if (api?.onMediaQuieter) {
      api.onMediaQuieter((data?: any) => {
        const hasExplicitVol = typeof data?.volume === 'number';
        const newVol = hasExplicitVol ? data.volume : Math.max(0, uiStore.musicVolume - 0.15);
        uiStore.setMusicVolume(newVol);
        if (musicAudio) musicAudio.volume = newVol;
        if (!hasExplicitVol && uiStore.vkActive && api?.vkControl) {
          api.vkControl('volume', { value: newVol }).catch((e: unknown) => console.error(e));
        }
      });
    }
    if (api?.onMediaLouder) {
      api.onMediaLouder((data?: any) => {
        const hasExplicitVol = typeof data?.volume === 'number';
        const newVol = hasExplicitVol ? data.volume : Math.min(1.0, uiStore.musicVolume + 0.15);
        uiStore.setMusicVolume(newVol);
        if (musicAudio) musicAudio.volume = newVol;
        if (!hasExplicitVol && uiStore.vkActive && api?.vkControl) {
          api.vkControl('volume', { value: newVol }).catch((e: unknown) => console.error(e));
        }
      });
    }
  };

  const unmountMediaListeners = () => {
    window.removeEventListener('arc:stop-audio', handleStopAudio);
    window.removeEventListener('arc:pause-audio', handlePauseAudio);
    window.removeEventListener('arc:resume-audio', handleResumeAudio);
    window.removeEventListener('arc:music-play', handleLocalMusicPlay);
    window.removeEventListener('arc:music-pause', handleLocalMusicPause);
    if (unsubVkConnectionStatus) unsubVkConnectionStatus();
    if (unsubVkStatus) unsubVkStatus();
    if (musicAudio) {
      try { musicAudio.pause(); } catch (_) { logger.warn('Ignored error in catch', _); }
      musicAudio = null;
    }
    stopAmbientSoundscape();
    audioDuckingManager.cleanup();
  };

  return { mountMediaListeners, unmountMediaListeners };
}
