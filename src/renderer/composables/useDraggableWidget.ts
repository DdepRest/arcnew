import { ref, onMounted, onUnmounted, Ref, nextTick, watch } from 'vue';
import { useSettingsStore } from '../features/settings/stores/settings.store';
import {
  type WidgetAnchor,
  type WidgetPositionData,
  type WidgetDefaultPos,
  type WidgetRegistryRect,
  resolveViewportDimensions,
  resolveInitialWidgetAnchor,
  computeTopSafeMargin,
  computeAbsoluteWidgetPosition,
  computeAnchorFromAbsolutePosition,
  clampWidgetPosition,
  resolveWidgetCollision,
  applyWidgetSnapping,
  calculateDefaultWidgetPosition,
  getLegacyWidgetStorageKeys,
  buildWidgetPositionStyle
} from './draggable-widget.helper';

export type { WidgetAnchor, WidgetPositionData };

// Global registry for collision detection and snapping
const widgetRegistry = new Map<string, WidgetRegistryRect>();

export function useDraggableWidget(
  storageKey: string,
  defaultPos: WidgetDefaultPos,
  widgetRef?: Ref<HTMLElement | null>
) {
  const settingsStore = useSettingsStore();
  const x = ref(0);
  const y = ref(0);

  let cachedWidth = 320;
  let cachedHeight = 150;

  let currentAnchor: WidgetAnchor = resolveInitialWidgetAnchor(defaultPos);
  let currentOffsetX = defaultPos.x;
  let currentOffsetY = defaultPos.y;
  let isCustom = false;

  const isSnapped = ref(false);

  const getViewport = () =>
    resolveViewportDimensions({
      screenW: typeof window !== 'undefined' ? window.innerWidth : undefined,
      screenH: typeof window !== 'undefined' ? window.innerHeight : undefined
    });

  const updateCachedDimensions = () => {
    if (widgetRef && widgetRef.value) {
      const rect = widgetRef.value.getBoundingClientRect();
      if (rect.width > 0) cachedWidth = rect.width;
      if (rect.height > 0) cachedHeight = rect.height;
    }
  };

  const getRealBounds = () => {
    updateCachedDimensions();
    return { width: cachedWidth, height: cachedHeight };
  };

  const computeAbsolutePosition = (
    anchor: WidgetAnchor,
    offsetX: number,
    offsetY: number,
    w = cachedWidth,
    h = cachedHeight
  ): { x: number; y: number } =>
    computeAbsoluteWidgetPosition({ anchor, offsetX, offsetY, width: w, height: h, viewport: getViewport() });

  const computeAnchorFromAbsolute = (
    absX: number,
    absY: number,
    w = cachedWidth,
    h = cachedHeight
  ): { anchor: WidgetAnchor; offsetX: number; offsetY: number } =>
    computeAnchorFromAbsolutePosition({ absX, absY, width: w, height: h, viewport: getViewport() });

  const getTopSafeMargin = () => computeTopSafeMargin(settingsStore.tabBarPosition);

  const resolveCollision = (targetX: number, targetY: number) =>
    resolveWidgetCollision({
      targetX,
      targetY,
      width: cachedWidth,
      height: cachedHeight,
      storageKey,
      registry: widgetRegistry,
      isBottom: defaultPos.isBottom,
      topSafeMargin: getTopSafeMargin(),
      viewport: getViewport()
    });

  const calculateDefaultPosition = () => {
    const { width, height } = getRealBounds();
    const result = calculateDefaultWidgetPosition({
      defaultPos,
      width,
      height,
      storageKey,
      registry: widgetRegistry,
      topSafeMargin: getTopSafeMargin(),
      viewport: getViewport()
    });
    isSnapped.value = result.snapped;
    return { x: result.x, y: result.y };
  };

  const clampPosition = (currentX: number, currentY: number) =>
    clampWidgetPosition({
      currentX,
      currentY,
      width: cachedWidth,
      height: cachedHeight,
      topSafeMargin: getTopSafeMargin(),
      viewport: getViewport()
    });

  const applySnapping = (rawX: number, rawY: number) => {
    const result = applyWidgetSnapping({
      rawX,
      rawY,
      width: cachedWidth,
      height: cachedHeight,
      storageKey,
      registry: widgetRegistry,
      topSafeMargin: getTopSafeMargin(),
      viewport: getViewport()
    });
    isSnapped.value = result.snapped;
    return { x: result.x, y: result.y };
  };

  const updateRegistry = () => {
    widgetRegistry.set(storageKey, {
      x: x.value,
      y: y.value,
      w: cachedWidth,
      h: cachedHeight,
      isRight: defaultPos.isRight,
      isBottom: defaultPos.isBottom
    });
  };

  const savePosition = () => {
    const { anchor, offsetX, offsetY } = computeAnchorFromAbsolute(x.value, y.value, cachedWidth, cachedHeight);
    currentAnchor = anchor;
    currentOffsetX = offsetX;
    currentOffsetY = offsetY;

    const data: WidgetPositionData = {
      anchor,
      offsetX,
      offsetY,
      width: cachedWidth,
      height: cachedHeight,
      version: 8
    };

    localStorage.setItem('arc_widget_v8_' + storageKey, JSON.stringify(data));
  };

  const applyResolvedCustomPosition = (anchor: WidgetAnchor, offsetX: number, offsetY: number) => {
    const abs = computeAbsolutePosition(anchor, offsetX, offsetY);
    const resolved = resolveCollision(abs.x, abs.y);
    x.value = resolved.x;
    y.value = resolved.y;
    if (resolved.y !== abs.y || resolved.x !== abs.x) {
      savePosition();
    }
  };

  const loadPosition = () => {
    const savedV8 = localStorage.getItem('arc_widget_v8_' + storageKey);
    if (savedV8) {
      try {
        const parsed = JSON.parse(savedV8) as WidgetPositionData;
        if (parsed.anchor && typeof parsed.offsetX === 'number') {
          currentAnchor = parsed.anchor;
          currentOffsetX = parsed.offsetX;
          currentOffsetY = parsed.offsetY;
          if (parsed.width) cachedWidth = parsed.width;
          if (parsed.height) cachedHeight = parsed.height;

          applyResolvedCustomPosition(parsed.anchor, parsed.offsetX, parsed.offsetY);
          isCustom = true;
          return;
        }
      } catch (e) { console.warn('Ignored error in catch', e); }
    }

    isCustom = false;
    const defaults = calculateDefaultPosition();
    const clamped = clampPosition(defaults.x, defaults.y);
    x.value = clamped.x;
    y.value = clamped.y;
  };

  const applyClamp = () => {
    updateCachedDimensions();
    if (isCustom) {
      applyResolvedCustomPosition(currentAnchor, currentOffsetX, currentOffsetY);
    } else {
      const defaults = calculateDefaultPosition();
      const clamped = clampPosition(defaults.x, defaults.y);
      x.value = clamped.x;
      y.value = clamped.y;
    }
    updateRegistry();
  };

  const isDragging = ref(false);
  let dragPointerId: number | null = null;
  let startPointerX = 0;
  let startPointerY = 0;
  let initialX = 0;
  let initialY = 0;
  let rAfId: number | null = null;
  let pendingX = 0;
  let pendingY = 0;

  const updateDragPosition = () => {
    rAfId = null;
    if (!isDragging.value) return;

    const clamped = clampPosition(pendingX, pendingY);
    const snapped = applySnapping(clamped.x, clamped.y);
    x.value = snapped.x;
    y.value = snapped.y;
    updateRegistry();
  };

  const onDragStart = (e: MouseEvent | PointerEvent) => {
    if (settingsStore.widgetsLocked) return;

    const target = e.target as HTMLElement;
    if (
      target.closest('button') ||
      target.closest('input') ||
      target.closest('.no-drag') ||
      target.closest('select')
    ) {
      return;
    }

    updateCachedDimensions();
    isDragging.value = true;
    startPointerX = e.clientX;
    startPointerY = e.clientY;
    initialX = x.value;
    initialY = y.value;
    pendingX = initialX;
    pendingY = initialY;

    if ('pointerId' in e && e.target && 'setPointerCapture' in (e.target as Element)) {
      dragPointerId = (e as PointerEvent).pointerId;
      try {
        (e.target as Element).setPointerCapture((e as PointerEvent).pointerId);
      } catch (err) { console.warn('Ignored error in catch', err); }
    }

    window.addEventListener('pointermove', onPointerMove, { passive: true });
    window.addEventListener('pointerup', onPointerUp);
    window.addEventListener('pointercancel', onPointerUp);
    window.addEventListener('mousemove', onPointerMove, { passive: true });
    window.addEventListener('mouseup', onPointerUp);
  };

  const onMouseDown = (e: MouseEvent) => {
    onDragStart(e);
  };

  const onPointerMove = (e: MouseEvent | PointerEvent) => {
    if (!isDragging.value) return;
    pendingX = initialX + (e.clientX - startPointerX);
    pendingY = initialY + (e.clientY - startPointerY);
    if (rAfId === null) {
      rAfId = requestAnimationFrame(updateDragPosition);
    }
  };

  const onPointerUp = (e?: MouseEvent | PointerEvent) => {
    if (!isDragging.value) return;

    if (rAfId !== null) {
      cancelAnimationFrame(rAfId);
      rAfId = null;
    }

    isDragging.value = false;
    isSnapped.value = false;

    if (
      dragPointerId !== null &&
      e &&
      'pointerId' in e &&
      e.target &&
      'releasePointerCapture' in (e.target as Element)
    ) {
      try {
        (e.target as Element).releasePointerCapture(dragPointerId);
      } catch (err) { console.warn('Ignored error in catch', err); }
      dragPointerId = null;
    }

    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    window.removeEventListener('mousemove', onPointerMove);
    window.removeEventListener('mouseup', onPointerUp);

    isCustom = true;
    savePosition();
    updateRegistry();
  };

  const resetPosition = () => {
    for (const key of getLegacyWidgetStorageKeys(storageKey)) {
      localStorage.removeItem(key);
    }
    isCustom = false;
    const defaults = calculateDefaultPosition();
    x.value = defaults.x;
    y.value = defaults.y;

    const { anchor, offsetX, offsetY } = computeAnchorFromAbsolute(x.value, y.value, cachedWidth, cachedHeight);
    currentAnchor = anchor;
    currentOffsetX = offsetX;
    currentOffsetY = offsetY;

    updateRegistry();
  };

  const onResize = () => {
    applyClamp();
  };

  let resizeObs: ResizeObserver | null = null;

  onMounted(() => {
    loadPosition();
    window.addEventListener('arc_widgets_reset_positions', resetPosition);
    window.addEventListener('resize', onResize);

    nextTick(() => {
      setTimeout(() => {
        applyClamp();
        if (widgetRef && widgetRef.value) {
          resizeObs = new ResizeObserver(() => applyClamp());
          resizeObs.observe(widgetRef.value);
        }
      }, 50);
    });
  });

  onUnmounted(() => {
    if (rAfId !== null) cancelAnimationFrame(rAfId);
    window.removeEventListener('pointermove', onPointerMove);
    window.removeEventListener('pointerup', onPointerUp);
    window.removeEventListener('pointercancel', onPointerUp);
    window.removeEventListener('mousemove', onPointerMove);
    window.removeEventListener('mouseup', onPointerUp);
    window.removeEventListener('arc_widgets_reset_positions', resetPosition);
    window.removeEventListener('resize', onResize);
    if (resizeObs) resizeObs.disconnect();
    widgetRegistry.delete(storageKey);
  });

  watch(() => settingsStore.tabBarPosition, () => {
    applyClamp();
  });

  const positionStyle = (customZIndex?: number) =>
    buildWidgetPositionStyle({
      layoutMode: settingsStore.widgetLayoutMode,
      x: x.value,
      y: y.value,
      isDragging: isDragging.value,
      widgetsLocked: Boolean(settingsStore.widgetsLocked),
      customZIndex
    });

  return { x, y, onMouseDown, onDragStart, positionStyle, resetPosition, isSnapped, isDragging };
}
