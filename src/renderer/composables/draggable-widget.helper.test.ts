import { describe, it, expect } from 'vitest';
import {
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

describe('draggable-widget.helper', () => {
  const viewport = { screenW: 1920, screenH: 1080 };

  it('resolves viewport dimensions with 1920x1080 fallback', () => {
    expect(resolveViewportDimensions()).toEqual({ screenW: 1920, screenH: 1080 });
    expect(resolveViewportDimensions({})).toEqual({ screenW: 1920, screenH: 1080 });
    expect(resolveViewportDimensions({ screenH: 900 })).toEqual({ screenW: 1920, screenH: 900 });
    expect(resolveViewportDimensions({ screenW: 1440 })).toEqual({ screenW: 1440, screenH: 1080 });
    expect(resolveViewportDimensions({ screenW: 2560, screenH: 1440 })).toEqual({
      screenW: 2560,
      screenH: 1440
    });
  });

  it('resolves initial widget anchor for all corner flags', () => {
    expect(resolveInitialWidgetAnchor({})).toBe('tl');
    expect(resolveInitialWidgetAnchor({ isRight: true, isBottom: false })).toBe('tr');
    expect(resolveInitialWidgetAnchor({ isRight: false, isBottom: true })).toBe('bl');
    expect(resolveInitialWidgetAnchor({ isRight: true, isBottom: true })).toBe('br');
  });

  it('computes top safe margin for top and non-top tabBarPosition', () => {
    expect(computeTopSafeMargin('top')).toBe(96);
    expect(computeTopSafeMargin('bottom')).toBe(48);
    expect(computeTopSafeMargin(undefined)).toBe(48);
  });

  it('converts all four anchors to absolute positions and back with strict > midpoint comparison', () => {
    const width = 320;
    const height = 150;

    expect(
      computeAbsoluteWidgetPosition({ anchor: 'tl', offsetX: 24, offsetY: 64, width, height, viewport })
    ).toEqual({ x: 24, y: 64 });
    expect(
      computeAbsoluteWidgetPosition({ anchor: 'tr', offsetX: 24, offsetY: 64, width, height, viewport })
    ).toEqual({ x: 1576, y: 64 });
    expect(
      computeAbsoluteWidgetPosition({ anchor: 'bl', offsetX: 24, offsetY: 64, width, height, viewport })
    ).toEqual({ x: 24, y: 866 });
    expect(
      computeAbsoluteWidgetPosition({ anchor: 'br', offsetX: 24, offsetY: 64, width, height, viewport })
    ).toEqual({ x: 1576, y: 866 });

    expect(
      computeAnchorFromAbsolutePosition({ absX: 24, absY: 64, width, height, viewport })
    ).toEqual({ anchor: 'tl', offsetX: 24, offsetY: 64 });
    expect(
      computeAnchorFromAbsolutePosition({ absX: 1576, absY: 64, width, height, viewport })
    ).toEqual({ anchor: 'tr', offsetX: 24, offsetY: 64 });
    expect(
      computeAnchorFromAbsolutePosition({ absX: 24, absY: 866, width, height, viewport })
    ).toEqual({ anchor: 'bl', offsetX: 24, offsetY: 64 });
    expect(
      computeAnchorFromAbsolutePosition({ absX: 1576, absY: 866, width, height, viewport })
    ).toEqual({ anchor: 'br', offsetX: 24, offsetY: 64 });

    // Exact center (absX + width/2 === 960, absY + height/2 === 540) stays in 'tl' due to strict >
    expect(
      computeAnchorFromAbsolutePosition({ absX: 800, absY: 465, width, height, viewport }).anchor
    ).toBe('tl');
    expect(
      computeAnchorFromAbsolutePosition({ absX: 801, absY: 466, width, height, viewport }).anchor
    ).toBe('br');
  });

  it('clamps widget coordinates within 8px edges and topSafeMargin', () => {
    expect(
      clampWidgetPosition({
        currentX: -20,
        currentY: 10,
        width: 320,
        height: 150,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 8, y: 48 });

    expect(
      clampWidgetPosition({
        currentX: 2000,
        currentY: 1200,
        width: 320,
        height: 150,
        topSafeMargin: 96,
        viewport
      })
    ).toEqual({ x: 1592, y: 922 });
  });

  it('excludes the widget own storageKey when resolving collisions against an identical overlapping rect', () => {
    const registry = new Map<string, WidgetRegistryRect>([
      ['self', { x: 32, y: 64, w: 320, h: 150 }]
    ]);

    expect(
      resolveWidgetCollision({
        targetX: 32,
        targetY: 64,
        width: 320,
        height: 150,
        storageKey: 'self',
        registry,
        isBottom: false,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 32, y: 64 });
  });

  it('resolves AABB collisions respecting strict boundaries, direction, and the 10-iteration limit', () => {
    const registry = new Map<string, WidgetRegistryRect>([
      ['first', { x: 32, y: 64, w: 320, h: 150 }],
      ['second', { x: 32, y: 230, w: 320, h: 150 }]
    ]);

    // Touching edges (targetX = 352 === first.x + first.w) do not overlap due to strict < and >
    expect(
      resolveWidgetCollision({
        targetX: 352,
        targetY: 64,
        width: 320,
        height: 150,
        storageKey: 'probe',
        registry,
        isBottom: false,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 352, y: 64 });

    // Downward chain: collides with 'first' (y -> 230), then 'second' (y -> 396)
    expect(
      resolveWidgetCollision({
        targetX: 32,
        targetY: 64,
        width: 320,
        height: 150,
        storageKey: 'probe',
        registry,
        isBottom: false,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 32, y: 396 });

    // Upward direction when isBottom is true: rect.y (500) - height (150) - 16 = 334
    const bottomRegistry = new Map<string, WidgetRegistryRect>([
      ['other', { x: 32, y: 500, w: 320, h: 150 }]
    ]);
    expect(
      resolveWidgetCollision({
        targetX: 32,
        targetY: 500,
        width: 320,
        height: 150,
        storageKey: 'probe',
        registry: bottomRegistry,
        isBottom: true,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 32, y: 334 });

    // 10-iteration limit stops after 10 jumps even if a dense stack continues
    const stacked = new Map<string, WidgetRegistryRect>();
    for (let i = 0; i < 12; i++) {
      stacked.set(`w${i}`, { x: 32, y: 64 + i * 66, w: 320, h: 50 });
    }
    expect(
      resolveWidgetCollision({
        targetX: 32,
        targetY: 64,
        width: 320,
        height: 50,
        storageKey: 'probe',
        registry: stacked,
        isBottom: false,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 32, y: 64 + 10 * 66 });
  });

  it('preserves Map insertion order and first-overlap break behavior during collision resolution', () => {
    const rectA: WidgetRegistryRect = { x: 32, y: 60, w: 320, h: 50 }; // ends at 110 -> pushes to 126
    const rectB: WidgetRegistryRect = { x: 32, y: 95, w: 320, h: 25 }; // ends at 120 -> pushes to 136

    const orderAB = new Map<string, WidgetRegistryRect>([
      ['a', rectA],
      ['b', rectB]
    ]);
    const orderBA = new Map<string, WidgetRegistryRect>([
      ['b', rectB],
      ['a', rectA]
    ]);

    // When 'a' is first, first pass breaks on 'a' (y -> 126), which no longer overlaps 'a' or 'b'
    expect(
      resolveWidgetCollision({
        targetX: 32,
        targetY: 100,
        width: 320,
        height: 150,
        storageKey: 'probe',
        registry: orderAB,
        isBottom: false,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 32, y: 126 });

    // When 'b' is first, first pass breaks on 'b' (y -> 136), which no longer overlaps 'b' or 'a'
    expect(
      resolveWidgetCollision({
        targetX: 32,
        targetY: 100,
        width: 320,
        height: 150,
        storageKey: 'probe',
        registry: orderBA,
        isBottom: false,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 32, y: 136 });
  });

  it('applies magnetic 16px grid and strict <24px threshold boundary', () => {
    const emptyRegistry = new Map<string, WidgetRegistryRect>();
    expect(
      applyWidgetSnapping({
        rawX: 35,
        rawY: 69,
        width: 320,
        height: 150,
        storageKey: 'w1',
        registry: emptyRegistry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 32, y: 64, snapped: true });

    const registry = new Map<string, WidgetRegistryRect>([
      ['anchor', { x: 400, y: 300, w: 200, h: 100 }]
    ]);

    // Distance 23 (< 24) snaps left edge to anchor right edge + 16 (600 + 16 = 616)
    // Distance 24 (not < 24) on Y uses magnetic grid (Math.round(424 / 16) * 16 = 27 * 16 = 432)
    expect(
      applyWidgetSnapping({
        rawX: 623,
        rawY: 424,
        width: 320,
        height: 150,
        storageKey: 'w1',
        registry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 616, y: 432, snapped: true });
  });

  it('exercises all four X-axis widget-to-widget snapping branches with isolated neighbor and 16px spacing', () => {
    // Neighbor spans X: [500..700], Y: [400..500]; unrelated rawY = 700 => magnetic grid y = 704
    const registry = new Map<string, WidgetRegistryRect>([
      ['neighbor', { x: 500, y: 400, w: 200, h: 100 }]
    ]);

    // 1. Current left edge to neighbor right edge: |rawX - 700| = 23 < 24 => snX = 700 + 16 = 716
    expect(
      applyWidgetSnapping({
        rawX: 723,
        rawY: 700,
        width: 320,
        height: 150,
        storageKey: 'moving',
        registry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 716, y: 704, snapped: true });

    // 2. Current right edge to neighbor left edge: |(rawX + 320) - 500| = 23 < 24 => snX = 500 - 320 - 16 = 164
    expect(
      applyWidgetSnapping({
        rawX: 203,
        rawY: 700,
        width: 320,
        height: 150,
        storageKey: 'moving',
        registry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 164, y: 704, snapped: true });

    // 3. Left-edge alignment: |rawX - 500| = 23 < 24 => snX = 500
    expect(
      applyWidgetSnapping({
        rawX: 523,
        rawY: 700,
        width: 320,
        height: 150,
        storageKey: 'moving',
        registry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 500, y: 704, snapped: true });

    // 4. Right-edge alignment: |(rawX + 320) - 700| = 23 < 24 => snX = 700 - 320 = 380
    expect(
      applyWidgetSnapping({
        rawX: 403,
        rawY: 700,
        width: 320,
        height: 150,
        storageKey: 'moving',
        registry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 380, y: 704, snapped: true });
  });

  it('exercises all four Y-axis widget-to-widget snapping branches with isolated neighbor and 16px spacing', () => {
    // Neighbor spans X: [500..700], Y: [400..500]; unrelated rawX = 900 => magnetic grid x = 896
    const registry = new Map<string, WidgetRegistryRect>([
      ['neighbor', { x: 500, y: 400, w: 200, h: 100 }]
    ]);

    // 1. Current top edge to neighbor bottom edge: |rawY - 500| = 23 < 24 => snY = 500 + 16 = 516
    expect(
      applyWidgetSnapping({
        rawX: 900,
        rawY: 523,
        width: 320,
        height: 150,
        storageKey: 'moving',
        registry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 896, y: 516, snapped: true });

    // 2. Current bottom edge to neighbor top edge: |(rawY + 150) - 400| = 23 < 24 => snY = 400 - 150 - 16 = 234
    expect(
      applyWidgetSnapping({
        rawX: 900,
        rawY: 273,
        width: 320,
        height: 150,
        storageKey: 'moving',
        registry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 896, y: 234, snapped: true });

    // 3. Top-edge alignment: |rawY - 400| = 23 < 24 => snY = 400
    expect(
      applyWidgetSnapping({
        rawX: 900,
        rawY: 423,
        width: 320,
        height: 150,
        storageKey: 'moving',
        registry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 896, y: 400, snapped: true });

    // 4. Bottom-edge alignment: |(rawY + 150) - 500| = 23 < 24 => snY = 500 - 150 = 350
    expect(
      applyWidgetSnapping({
        rawX: 900,
        rawY: 373,
        width: 320,
        height: 150,
        storageKey: 'moving',
        registry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 896, y: 350, snapped: true });
  });

  it('exercises all four screen-edge snapping conditions and overrides out-of-bounds widget snaps', () => {
    const emptyRegistry = new Map<string, WidgetRegistryRect>();

    // Left screen edge: snX (0) < 16 => snX = 16; rawY = 300 => grid y = 304
    expect(
      applyWidgetSnapping({
        rawX: 4,
        rawY: 300,
        width: 320,
        height: 150,
        storageKey: 'w1',
        registry: emptyRegistry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 16, y: 304, snapped: true });

    // Right screen edge: snX (1600) + width (320) > screenW (1920) - 16 => snX = 1920 - 320 - 16 = 1584
    expect(
      applyWidgetSnapping({
        rawX: 1600,
        rawY: 300,
        width: 320,
        height: 150,
        storageKey: 'w1',
        registry: emptyRegistry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 1584, y: 304, snapped: true });

    // Top screen edge: snY (48) < minY (48) + 8 => snY = 56; rawX = 300 => grid x = 304
    expect(
      applyWidgetSnapping({
        rawX: 300,
        rawY: 48,
        width: 320,
        height: 150,
        storageKey: 'w1',
        registry: emptyRegistry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 304, y: 56, snapped: true });

    // Bottom screen edge: maxY = 1080 - 150 - 8 = 922; snY (912) > maxY - 16 (906) => snY = 906
    expect(
      applyWidgetSnapping({
        rawX: 300,
        rawY: 912,
        width: 320,
        height: 150,
        storageKey: 'w1',
        registry: emptyRegistry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 304, y: 906, snapped: true });

    // Screen-edge override after widget snap:
    // rawX = -216 => rawX + width = 104, within 4px (< 24) of neighbor.x (100),
    // so widget snapping sets snX = 100 - 320 - 16 = -236 (< 16),
    // which screen-edge snapping then overrides to x = 16.
    const neighborRegistry = new Map<string, WidgetRegistryRect>([
      ['neighbor', { x: 100, y: 500, w: 100, h: 100 }]
    ]);
    expect(
      applyWidgetSnapping({
        rawX: -216,
        rawY: 700,
        width: 320,
        height: 150,
        storageKey: 'moving',
        registry: neighborRegistry,
        topSafeMargin: 48,
        viewport
      })
    ).toEqual({ x: 16, y: 704, snapped: true });
  });

  it('calculates default widget position with topSafeMargin floor, collision, and snapping', () => {
    const registry = new Map<string, WidgetRegistryRect>();
    expect(
      calculateDefaultWidgetPosition({
        defaultPos: { x: 24, y: 20, isRight: true, isBottom: false },
        width: 320,
        height: 150,
        storageKey: 'hud',
        registry,
        topSafeMargin: 96,
        viewport
      })
    ).toEqual({ x: 1584, y: 104, snapped: true });
  });

  it('returns the exact eight legacy storage keys in deletion order', () => {
    expect(getLegacyWidgetStorageKeys('telemetry')).toEqual([
      'arc_widget_v7_telemetry',
      'arc_widget_v6_telemetry',
      'arc_widget_v5_telemetry',
      'arc_widget_v4_telemetry',
      'arc_widget_v3_telemetry',
      'arc_widget_v2_telemetry',
      'arc_widget_telemetry',
      'telemetry'
    ]);
  });

  it('builds exact dock and floating position style objects', () => {
    expect(
      buildWidgetPositionStyle({
        layoutMode: 'dock',
        x: 100,
        y: 200,
        isDragging: false,
        widgetsLocked: false
      })
    ).toEqual({
      position: 'relative',
      width: '100%',
      zIndex: 25,
      userSelect: 'none',
      pointerEvents: 'auto'
    });

    expect(
      buildWidgetPositionStyle({
        layoutMode: 'float',
        x: 120,
        y: 240,
        isDragging: false,
        widgetsLocked: true,
        customZIndex: 42
      })
    ).toEqual({
      position: 'fixed',
      left: 0,
      top: 0,
      transform: 'translate(120px, 240px)',
      willChange: 'auto',
      cursor: 'default',
      userSelect: 'none',
      zIndex: 42
    });

    expect(
      buildWidgetPositionStyle({
        layoutMode: 'float',
        x: 120,
        y: 240,
        isDragging: true,
        widgetsLocked: false,
        customZIndex: 42
      })
    ).toEqual({
      position: 'fixed',
      left: 0,
      top: 0,
      transform: 'translate(120px, 240px)',
      willChange: 'transform',
      cursor: 'grabbing',
      userSelect: 'none',
      zIndex: 60
    });
  });
});
