import { watch } from 'vue';
import { useEcoStore } from '../stores/eco.store';
import { usePerformanceStore } from '../stores/performance.store';
import { useSettingsStore } from '../features/settings/stores/settings.store';
import { THEME_PALETTES } from '../assets/styles/theme-palettes.tokens';
import { recordThemeApplied } from '../utils/arcGhostDetector';

export function useAppThemeAndEcoWatchers() {
  const settingsStore = useSettingsStore();
  const perfStore = usePerformanceStore();

  watch(() => settingsStore.darkMode, (isDark) => {
    if (isDark) {
      document.body.classList.add('dark-protocol');
    } else {
      document.body.classList.remove('dark-protocol');
    }
  }, { immediate: true });

  watch(
    () => settingsStore.reactorColorTheme,
    (themeKey) => {
      const key = (themeKey || 'red') as keyof typeof THEME_PALETTES;
      const p = THEME_PALETTES[key] || THEME_PALETTES.red;
      if (typeof document !== 'undefined') {
        const root = document.documentElement;
        root.style.setProperty('--accent', p.color);
        root.style.setProperty('--color-accent', p.color);
        root.style.setProperty('--color-accent-hover', p.hover);
        root.style.setProperty('--color-accent-glow', p.bgAlpha);
        root.style.setProperty('--accent-rgb', p.rgb);
        root.style.setProperty('--accent-color', p.color);
        root.style.setProperty('--accent-text', p.text);
        root.style.setProperty('--accent-border', p.border);
        root.style.setProperty('--accent-border-hover', p.borderHover);
        root.style.setProperty('--accent-bg-alpha', p.bgAlpha);
        root.style.setProperty('--accent-bg-alpha-hover', p.bgAlphaHover);
        root.style.setProperty('--accent-glow', p.glow);
        root.style.setProperty('--accent-glow-strong', p.glowStrong);
        root.style.setProperty('--core-glow', p.rgb);
        recordThemeApplied(key);
      }
    },
    { immediate: true }
  );

  watch(() => useEcoStore().isHidden, (hidden) => {
    if (hidden) document.body.classList.add('eco-hidden');
    else document.body.classList.remove('eco-hidden');
  }, { immediate: true });

  watch(() => useEcoStore().isEcoActive, (active) => {
    if (active) document.body.classList.add('eco-mode-active');
    else document.body.classList.remove('eco-mode-active');
  }, { immediate: true });

  watch(() => perfStore.policy, (p) => {
    if (p.mode === 'GAME_MODE') document.body.classList.add('perf-mode-game');
    else document.body.classList.remove('perf-mode-game');

    if (p.blurLevel === 'OFF') document.body.classList.add('perf-blur-off');
    else document.body.classList.remove('perf-blur-off');
  }, { immediate: true, deep: true });
}
