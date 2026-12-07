import { ref, computed } from 'vue';

export function createSettingsWidgetsSlice() {
  const tasksFullscreen = ref(true);

  // VK Music custom audio page URL
  const vkAudioUrl = ref('https://vk.ru/audios553297430');
  const showMusicWidget = ref(true);
  const autoHideMusicWidget = ref(false);

  // Widget Controls (HUD Toggle & Lock)
  const showTechnicalHUD = ref(true);
  const showTimelineWidget = ref(true);
  const showSmartRouterWidget = ref(true);
  const showEnvironmentWidget = ref(false);
  const showVoiceWidget = ref(true);

  const showTelemetryWidget = computed({
    get: () => showTechnicalHUD.value,
    set: (val: boolean) => { showTechnicalHUD.value = val; }
  });
  const showRoutingDiagramWidget = computed({
    get: () => showSmartRouterWidget.value,
    set: (val: boolean) => { showSmartRouterWidget.value = val; }
  });
  const showActionTimelineWidget = computed({
    get: () => showTimelineWidget.value,
    set: (val: boolean) => { showTimelineWidget.value = val; }
  });

  const widgetsLocked = ref(false);
  const widgetsDim = ref(true);
  const widgetDimOpacity = ref(50);

  // Modular Dock Panels Architecture
  const widgetLayoutMode = ref<'dock' | 'float'>('dock');
  const leftDockCollapsed = ref(false);
  const rightDockCollapsed = ref(false);

  function toggleLeftDock() {
    leftDockCollapsed.value = !leftDockCollapsed.value;
  }

  function toggleRightDock() {
    rightDockCollapsed.value = !rightDockCollapsed.value;
  }

  function toggleCleanCenter() {
    if (!leftDockCollapsed.value || !rightDockCollapsed.value) {
      leftDockCollapsed.value = true;
      rightDockCollapsed.value = true;
    } else {
      leftDockCollapsed.value = false;
      rightDockCollapsed.value = false;
    }
  }

  const widgetSizes = ref<Record<string, 'S' | 'M' | 'L'>>({
    'tech-hud': 'L',
    'timeline': 'L',
    'smart-router': 'L',
    'profiler': 'L',
    'music': 'L',
    'fps': 'L'
  });
  const widgetCompact = ref<Record<string, boolean>>({
    'tech-hud': true,
    'timeline': true,
    'smart-router': true,
    'profiler': true,
    'music': true,
    'fps': true
  });
  const widgetModes = ref<Record<string, 'ambient' | 'compact' | 'expanded'>>({
    'tech-hud': 'compact',
    'timeline': 'compact',
    'smart-router': 'compact',
    'profiler': 'compact',
    'music': 'compact',
    'fps': 'compact'
  });

  function getWidgetMode(key: string): 'ambient' | 'compact' | 'expanded' {
    if (widgetLayoutMode.value === 'dock') {
      return 'compact';
    }
    if (widgetModes.value[key]) return widgetModes.value[key];
    return widgetCompact.value[key] === false ? 'expanded' : 'compact';
  }

  function setWidgetMode(key: string, mode: 'ambient' | 'compact' | 'expanded') {
    widgetModes.value[key] = mode;
    widgetCompact.value[key] = mode !== 'expanded';
  }

  const widgetPreset = ref<'minimal' | 'standard' | 'full' | 'custom'>('standard');

  function resetWidgetPositions() {
    const keys = [
      'technical_hud',
      'music_capsule',
      'assistant_timeline',
      'smart_router_diagram',
      'fps_overlay'
    ];
    keys.forEach(key => {
      localStorage.removeItem('arc_widget_v8_' + key);
      localStorage.removeItem('arc_widget_v7_' + key);
      localStorage.removeItem('arc_widget_v6_' + key);
      localStorage.removeItem('arc_widget_v5_' + key);
      localStorage.removeItem('arc_widget_v4_' + key);
      localStorage.removeItem('arc_widget_v3_' + key);
      localStorage.removeItem('arc_widget_v2_' + key);
      localStorage.removeItem('arc_widget_' + key);
      localStorage.removeItem('arc_widget_arc_widget_' + key);
      localStorage.removeItem('arc_widget_v6_arc_widget_' + key);
      localStorage.removeItem(key);
    });
    if (typeof window !== 'undefined') {
      window.dispatchEvent(new Event('arc_widgets_reset_positions'));
    }
  }

  return {
    tasksFullscreen,
    vkAudioUrl,
    showMusicWidget,
    autoHideMusicWidget,
    showTechnicalHUD,
    showTimelineWidget,
    showSmartRouterWidget,
    showEnvironmentWidget,
    showVoiceWidget,
    showTelemetryWidget,
    showRoutingDiagramWidget,
    showActionTimelineWidget,
    widgetsLocked,
    widgetsDim,
    widgetDimOpacity,
    widgetLayoutMode,
    leftDockCollapsed,
    rightDockCollapsed,
    toggleLeftDock,
    toggleRightDock,
    toggleCleanCenter,
    widgetSizes,
    widgetCompact,
    widgetModes,
    getWidgetMode,
    setWidgetMode,
    widgetPreset,
    resetWidgetPositions,
  };
}
