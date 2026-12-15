import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import * as THREE from 'three';
import {
  clearStaticTextureCache,
  createArcCenterLogoPbrMaps,
  createArcCenterLogoTexture,
  createCoreThermalTexture,
  createHotCoreTexture,
  createOuterEnvelopeTexture,
  createPlasmaEnergyTexture,
} from '../reactorTextures';
import {
  ARC_LOGO_BASE_NORMAL_SCALE,
  ARC_LOGO_BEVEL_TEXELS_BASE,
  ARC_LOGO_ELEMENTS,
  ARC_LOGO_GROOVE_DEPTH,
  ARC_LOGO_PLANE_WIDTH,
  buildArcCenterLogoPbrMaps,
  buildOffsetContour,
  buildValidatedGrooveContours,
  computeRasterSignedDistanceApprox,
  dilateTransparentEdgeRgb,
  encodeHeightFieldToNormalBytes,
  generateArcLogoScratches,
  pointInCompoundEvenOdd,
  type Pt2 as EngravingPt2,
  type VectorGlyphElement,
} from './reactor-logo-engraving';
import { ReactorTextureRegistry } from './reactor-texture-registry';
import { createReactorMaterials } from './reactor-materials';
import { resetArc098PipelineFlags, setArc098PipelineFlags } from './reactor-postfx-msaa';
import { createReactorLighting } from './reactor-lighting';
import { buildReactorGeometry } from './reactor-geometry';
import {
  APERTURE_MECHANICAL_BOUNDS,
  computeAlertApertureTarget,
  computeReactorViewportTransform,
  createReactorStateDriver,
  mapApertureToMechanicalScale,
} from './reactor-state-driver';
import { DEFAULT_REACTOR_CAMERA } from './reactor-stage1-diagnostics';
import { STATE_SIGNATURES } from './reactor-signatures';
import {
  applyThemeToMaterials,
  clearThemeTextureCache,
  getThemeTextures,
} from './reactor-theme';
import {
  CORE_PLASMA_SHADER_CONFIG,
  evaluateCoreThermalHeat,
  evaluateThermalRampRgb,
  evaluateTriangularCoreRadius,
} from './reactor-core-plasma-shaders';
import {
  ColorGradingVignetteShader,
  GTAO_DENOISE_CONFIG,
  evaluatePoissonDenoiseWeight,
  getPoissonDenoiseLuminance,
  resolveAutoDprCap,
  resolveEffectiveFxaa,
  resolveGtaoPassSettings,
} from './reactor-postfx-shaders';
import { createReactorPostFX } from './reactor-postfx';
import type { GpuCapabilities } from './reactor-gpu-capabilities';
import { GRAPHICS_PRESETS, type GraphicsConfig } from '../../../features/settings/logic/graphics-presets';

type RecordedPathCmd =
  | { type: 'moveTo'; x: number; y: number }
  | { type: 'lineTo'; x: number; y: number }
  | { type: 'closePath' }
  | { type: 'arc'; x: number; y: number; r: number; startAngle: number; endAngle: number; counterclockwise?: boolean };

let canvasMockRasterizeVectors = false;

// Deterministic analytical Canvas2D software rasterizer (opt-in via rasterizeVectorPaths: true).
// NOTE: This is an analytical test model for unit verification, NOT browser Canvas2D/Skia with hardware subpixel AA.
function ensureCanvas2dMock(options?: { rasterizeVectorPaths?: boolean }) {
  canvasMockRasterizeVectors = options?.rasterizeVectorPaths === true;

  const makeCtx = (canvasObj: {
    width: number;
    height: number;
    __imageData?: Uint8ClampedArray;
    __gradientStops?: Array<{ offset: number; color: string }>;
    __radialGradients?: Array<{ cx: number; cy: number; r0: number; r1: number; stops: Array<{ offset: number; color: string }> }>;
    __linearGradients?: Array<{ x0: number; y0: number; x1: number; y1: number; stops: Array<{ offset: number; color: string }> }>;
    __strokes?: Array<{ lineWidth: number; lineCap: string; lineJoin: string; miterLimit: number; strokeStyle: any; clipDepth: number; commands: RecordedPathCmd[] }>;
    __fills?: Array<{ fillStyle: any; fillRule: string; clipDepth: number; commands: RecordedPathCmd[] }>;
    __clips?: Array<{ fillRule: string; clipDepth: number; commands: RecordedPathCmd[] }>;
    __fillRects?: Array<{ x: number; y: number; w: number; h: number; fillStyle: any }>;
    __fontCalls?: Array<{ method: 'fillText' | 'strokeText'; text: string }>;
    __arcs?: Array<{ x: number; y: number; r: number; startAngle: number; endAngle: number }>;
  }) => {
    const rasterizeVectors = canvasMockRasterizeVectors;
    let activeFillStyle: any = null;
    let activeStrokeStyle: any = null;
    let activeLineWidth = 1;
    let activeLineCap = 'butt';
    let activeLineJoin = 'miter';
    let activeMiterLimit = 10;
    let clipDepth = 0;
    let activeClipMask: Uint8Array | null = null;
    const stateStack: Array<{
      fillStyle: any;
      strokeStyle: any;
      lineWidth: number;
      lineCap: string;
      lineJoin: string;
      miterLimit: number;
      clipDepth: number;
      clipMask: Uint8Array | null;
    }> = [];
    let currentPath: RecordedPathCmd[] = [];
    (globalThis as any).__arcLastCanvas = canvasObj;
    canvasObj.__radialGradients = [];
    canvasObj.__linearGradients = [];
    canvasObj.__strokes = [];
    canvasObj.__fills = [];
    canvasObj.__clips = [];
    canvasObj.__fillRects = [];
    canvasObj.__fontCalls = [];
    canvasObj.__arcs = [];

    const parseCssRgba = (color: string): [number, number, number, number] => {
      if (typeof color !== 'string') return [0, 0, 0, 255];
      const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
      if (m) {
        return [
          Math.round(Number(m[1])),
          Math.round(Number(m[2])),
          Math.round(Number(m[3])),
          m[4] !== undefined ? Math.round(Number(m[4]) * 255) : 255,
        ];
      }
      if (color.startsWith('#') && color.length === 7) {
        const hex = parseInt(color.slice(1), 16);
        return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255, 255];
      }
      return [0, 0, 0, 255];
    };

    const parseCssRgbaFloat = (color: string): [number, number, number, number] => {
      if (typeof color !== 'string') return [0, 0, 0, 1];
      const m = color.match(/rgba?\(\s*([\d.]+)\s*,\s*([\d.]+)\s*,\s*([\d.]+)(?:\s*,\s*([\d.]+))?\s*\)/i);
      if (m) {
        return [Number(m[1]), Number(m[2]), Number(m[3]), m[4] !== undefined ? Number(m[4]) : 1];
      }
      if (color.startsWith('#') && color.length === 7) {
        const hex = parseInt(color.slice(1), 16);
        return [(hex >> 16) & 255, (hex >> 8) & 255, hex & 255, 1];
      }
      return [0, 0, 0, 1];
    };

    const ensureBuf = (): Uint8ClampedArray => {
      const len = canvasObj.width * canvasObj.height * 4;
      if (!canvasObj.__imageData || canvasObj.__imageData.length !== len) {
        canvasObj.__imageData = new Uint8ClampedArray(len);
      }
      return canvasObj.__imageData;
    };

    const blendSourceOver = (buf: Uint8ClampedArray, idx: number, sr: number, sg: number, sb: number, sa: number) => {
      if (sa <= 0) return;
      const da = buf[idx + 3] / 255;
      const outA = sa + da * (1 - sa);
      if (outA <= 1e-9) return;
      const invOutA = 1 / outA;
      const dstScale = da * (1 - sa);
      buf[idx] = Math.round((sr * sa + buf[idx] * dstScale) * invOutA);
      buf[idx + 1] = Math.round((sg * sa + buf[idx + 1] * dstScale) * invOutA);
      buf[idx + 2] = Math.round((sb * sa + buf[idx + 2] * dstScale) * invOutA);
      buf[idx + 3] = Math.round(outA * 255);
    };

    const makeStyleSampler = (style: any): ((px: number, py: number) => [number, number, number, number]) => {
      if (style && style.__isLinearGrad && Array.isArray(style.stops) && style.stops.length > 0) {
        const stops = style.stops
          .slice()
          .sort((a: any, b: any) => a.offset - b.offset)
          .map((s: any) => ({ offset: s.offset as number, rgba: parseCssRgbaFloat(s.color) }));
        const dx = style.x1 - style.x0;
        const dy = style.y1 - style.y0;
        const lenSq = dx * dx + dy * dy;
        return (px: number, py: number) => {
          const rawT = lenSq > 1e-12 ? ((px - style.x0) * dx + (py - style.y0) * dy) / lenSq : 0;
          const t = rawT < 0 ? 0 : rawT > 1 ? 1 : rawT;
          let lo = stops[0];
          let hi = stops[stops.length - 1];
          for (let i = 0; i < stops.length - 1; i++) {
            if (t >= stops[i].offset && t <= stops[i + 1].offset) {
              lo = stops[i];
              hi = stops[i + 1];
              break;
            }
          }
          const span = hi.offset - lo.offset;
          const u = span > 1e-9 ? Math.max(0, Math.min(1, (t - lo.offset) / span)) : 0;
          return [
            lo.rgba[0] + (hi.rgba[0] - lo.rgba[0]) * u,
            lo.rgba[1] + (hi.rgba[1] - lo.rgba[1]) * u,
            lo.rgba[2] + (hi.rgba[2] - lo.rgba[2]) * u,
            lo.rgba[3] + (hi.rgba[3] - lo.rgba[3]) * u,
          ];
        };
      }
      const solid = parseCssRgbaFloat(style);
      return () => solid;
    };

    const extractSubpaths = (commands: RecordedPathCmd[]): Array<{ points: Array<[number, number]>; closed: boolean }> => {
      const subpaths: Array<{ points: Array<[number, number]>; closed: boolean }> = [];
      let pts: Array<[number, number]> = [];
      for (const cmd of commands) {
        if (cmd.type === 'moveTo') {
          if (pts.length > 0) subpaths.push({ points: pts, closed: false });
          pts = [[cmd.x, cmd.y]];
        } else if (cmd.type === 'lineTo') {
          pts.push([cmd.x, cmd.y]);
        } else if (cmd.type === 'closePath') {
          if (pts.length > 0) {
            subpaths.push({ points: pts, closed: true });
            pts = [];
          }
        }
      }
      if (pts.length > 0) subpaths.push({ points: pts, closed: false });
      return subpaths;
    };

    const scanlineFillSubpaths = (
      subpaths: Array<{ points: Array<[number, number]>; closed: boolean }>,
      fillRule: string,
      w: number,
      h: number,
      onSpan: (y: number, xStart: number, xEnd: number) => void
    ) => {
      let minY = h;
      let maxY = -1;
      const edges: Array<[number, number, number, number, number]> = [];
      for (const sp of subpaths) {
        const pts = sp.points;
        if (pts.length < 3) continue;
        for (let i = 0; i < pts.length; i++) {
          const a = pts[i];
          const b = pts[(i + 1) % pts.length];
          if (a[1] === b[1]) continue;
          const yLo = a[1] < b[1] ? a[1] : b[1];
          const yHi = a[1] < b[1] ? b[1] : a[1];
          if (yLo < minY) minY = yLo;
          if (yHi > maxY) maxY = yHi;
          edges.push([a[0], a[1], b[0], b[1], b[1] > a[1] ? 1 : -1]);
        }
      }
      if (edges.length === 0) return;
      const y0 = Math.max(0, Math.floor(minY));
      const y1 = Math.min(h - 1, Math.ceil(maxY));
      const isEvenOdd = fillRule === 'evenodd';
      const hits: Array<{ x: number; dir: number }> = [];
      for (let y = y0; y <= y1; y++) {
        const py = y + 0.5;
        hits.length = 0;
        for (let i = 0; i < edges.length; i++) {
          const e = edges[i];
          const ey0 = e[1];
          const ey1 = e[3];
          if ((ey0 > py) !== (ey1 > py)) {
            const ix = e[0] + ((e[2] - e[0]) * (py - ey0)) / (ey1 - ey0);
            hits.push({ x: ix, dir: e[4] });
          }
        }
        if (hits.length < 2) continue;
        hits.sort((a, b) => a.x - b.x);
        if (isEvenOdd) {
          for (let i = 0; i + 1 < hits.length; i += 2) {
            const xs = Math.max(0, Math.ceil(hits[i].x - 0.5));
            const xe = Math.min(w - 1, Math.ceil(hits[i + 1].x - 0.5) - 1);
            if (xs <= xe) onSpan(y, xs, xe);
          }
        } else {
          let winding = 0;
          for (let i = 0; i + 1 < hits.length; i++) {
            winding += hits[i].dir;
            if (winding !== 0) {
              const xs = Math.max(0, Math.ceil(hits[i].x - 0.5));
              const xe = Math.min(w - 1, Math.ceil(hits[i + 1].x - 0.5) - 1);
              if (xs <= xe) onSpan(y, xs, xe);
            }
          }
        }
      }
    };

    const rasterizeFill = (commands: RecordedPathCmd[], style: any, fillRule: string) => {
      const w = canvasObj.width;
      const h = canvasObj.height;
      const buf = ensureBuf();
      const subpaths = extractSubpaths(commands);
      const sample = makeStyleSampler(style);
      const clip = activeClipMask;
      scanlineFillSubpaths(subpaths, fillRule, w, h, (y, xs, xe) => {
        const row = y * w;
        const py = y + 0.5;
        for (let x = xs; x <= xe; x++) {
          const pIdx = row + x;
          if (clip && clip[pIdx] === 0) continue;
          const [sr, sg, sb, sa] = sample(x + 0.5, py);
          blendSourceOver(buf, pIdx * 4, sr, sg, sb, sa);
        }
      });
    };

    const rasterizeClip = (commands: RecordedPathCmd[], fillRule: string) => {
      const w = canvasObj.width;
      const h = canvasObj.height;
      const subpaths = extractSubpaths(commands);
      const nextMask = new Uint8Array(w * h);
      const prevMask = activeClipMask;
      scanlineFillSubpaths(subpaths, fillRule, w, h, (y, xs, xe) => {
        const row = y * w;
        if (!prevMask) {
          for (let x = xs; x <= xe; x++) nextMask[row + x] = 1;
        } else {
          for (let x = xs; x <= xe; x++) {
            const pIdx = row + x;
            if (prevMask[pIdx]) nextMask[pIdx] = 1;
          }
        }
      });
      activeClipMask = nextMask;
    };

    const rasterizeStroke = (commands: RecordedPathCmd[], style: any, lineWidth: number, miterLimit: number) => {
      if (lineWidth <= 0) return;
      const w = canvasObj.width;
      const h = canvasObj.height;
      const buf = ensureBuf();
      const subpaths = extractSubpaths(commands);
      const hw = 0.5 * lineWidth;
      const sample = makeStyleSampler(style);
      const clip = activeClipMask;

      // Fast direct path for single straight open segment (all 109 clipped brushed & scratch strokes)
      if (subpaths.length === 1 && !subpaths[0].closed && subpaths[0].points.length === 2) {
        const [a, b] = subpaths[0].points;
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len < 1e-9) return;
        const tx = dx / len;
        const ty = dy / len;
        const pad = hw + 1;
        const x0 = Math.max(0, Math.floor(Math.min(a[0], b[0]) - pad));
        const x1 = Math.min(w - 1, Math.ceil(Math.max(a[0], b[0]) + pad));
        const y0 = Math.max(0, Math.floor(Math.min(a[1], b[1]) - pad));
        const y1 = Math.min(h - 1, Math.ceil(Math.max(a[1], b[1]) + pad));
        for (let y = y0; y <= y1; y++) {
          const py = y + 0.5;
          const ry = py - a[1];
          const row = y * w;
          for (let x = x0; x <= x1; x++) {
            const pIdx = row + x;
            if (clip && clip[pIdx] === 0) continue;
            const px = x + 0.5;
            const rx = px - a[0];
            const proj = rx * tx + ry * ty;
            if (proj < 0 || proj > len) continue;
            const perp = Math.abs(-rx * ty + ry * tx);
            if (perp < hw) {
              const [sr, sg, sb, sa] = sample(px, py);
              blendSourceOver(buf, pIdx * 4, sr, sg, sb, sa);
            }
          }
        }
        return;
      }

      // General polyline / closed contour stroke with non-overlapping per-stroke coverage mask & miter/bevel joins
      let minX = w;
      let maxX = -1;
      let minY = h;
      let maxY = -1;
      for (const sp of subpaths) {
        for (const p of sp.points) {
          if (p[0] < minX) minX = p[0];
          if (p[0] > maxX) maxX = p[0];
          if (p[1] < minY) minY = p[1];
          if (p[1] > maxY) maxY = p[1];
        }
      }
      if (minX > maxX) return;
      const pad = hw * Math.max(1, miterLimit) + 2;
      const bx0 = Math.max(0, Math.floor(minX - pad));
      const bx1 = Math.min(w - 1, Math.ceil(maxX + pad));
      const by0 = Math.max(0, Math.floor(minY - pad));
      const by1 = Math.min(h - 1, Math.ceil(maxY + pad));
      const bw = bx1 - bx0 + 1;
      const bh = by1 - by0 + 1;
      if (bw <= 0 || bh <= 0) return;
      const mask = new Uint8Array(bw * bh);

      const markRectSegment = (a: [number, number], b: [number, number]) => {
        const dx = b[0] - a[0];
        const dy = b[1] - a[1];
        const len = Math.hypot(dx, dy);
        if (len < 1e-9) return;
        const tx = dx / len;
        const ty = dy / len;
        const spPad = hw + 1;
        const sx0 = Math.max(bx0, Math.floor(Math.min(a[0], b[0]) - spPad));
        const sx1 = Math.min(bx1, Math.ceil(Math.max(a[0], b[0]) + spPad));
        const sy0 = Math.max(by0, Math.floor(Math.min(a[1], b[1]) - spPad));
        const sy1 = Math.min(by1, Math.ceil(Math.max(a[1], b[1]) + spPad));
        for (let y = sy0; y <= sy1; y++) {
          const ry = y + 0.5 - a[1];
          const mRow = (y - by0) * bw;
          for (let x = sx0; x <= sx1; x++) {
            const rx = x + 0.5 - a[0];
            const proj = rx * tx + ry * ty;
            if (proj < 0 || proj > len) continue;
            if (Math.abs(-rx * ty + ry * tx) < hw) mask[mRow + (x - bx0)] = 1;
          }
        }
      };

      const markJoinPoly = (poly: Array<[number, number]>) => {
        scanlineFillSubpaths([{ points: poly, closed: true }], 'nonzero', w, h, (y, xs, xe) => {
          if (y < by0 || y > by1) return;
          const mRow = (y - by0) * bw;
          const c0 = Math.max(bx0, xs);
          const c1 = Math.min(bx1, xe);
          for (let x = c0; x <= c1; x++) mask[mRow + (x - bx0)] = 1;
        });
      };

      for (const sp of subpaths) {
        const pts = sp.points;
        const n = pts.length;
        if (n < 2) continue;
        const segCount = sp.closed ? n : n - 1;
        for (let i = 0; i < segCount; i++) {
          markRectSegment(pts[i], pts[(i + 1) % n]);
        }
        const joinStart = sp.closed ? 0 : 1;
        const joinEnd = sp.closed ? n : n - 1;
        for (let i = joinStart; i < joinEnd; i++) {
          const prev = pts[(i - 1 + n) % n];
          const curr = pts[i];
          const next = pts[(i + 1) % n];
          const e0x = curr[0] - prev[0];
          const e0y = curr[1] - prev[1];
          const l0 = Math.hypot(e0x, e0y);
          const e1x = next[0] - curr[0];
          const e1y = next[1] - curr[1];
          const l1 = Math.hypot(e1x, e1y);
          if (l0 < 1e-9 || l1 < 1e-9) continue;
          const t0x = e0x / l0;
          const t0y = e0y / l0;
          const t1x = e1x / l1;
          const t1y = e1y / l1;
          const cross = t0x * t1y - t0y * t1x;
          if (Math.abs(cross) < 1e-6) continue;
          const sign = cross > 0 ? 1 : -1;
          const n0x = sign * t0y;
          const n0y = -sign * t0x;
          const n1x = sign * t1y;
          const n1y = -sign * t1x;
          const ax = curr[0] + hw * n0x;
          const ay = curr[1] + hw * n0y;
          const bx = curr[0] + hw * n1x;
          const by = curr[1] + hw * n1y;
          const s = ((bx - ax) * t1y - (by - ay) * t1x) / cross;
          const mx = ax + s * t0x;
          const my = ay + s * t0y;
          const miterRatio = Math.hypot(mx - curr[0], my - curr[1]) / hw;
          if (miterRatio <= miterLimit) {
            markJoinPoly([curr, [ax, ay], [mx, my], [bx, by]]);
          } else {
            markJoinPoly([curr, [ax, ay], [bx, by]]);
          }
        }
      }

      for (let y = by0; y <= by1; y++) {
        const py = y + 0.5;
        const mRow = (y - by0) * bw;
        const row = y * w;
        for (let x = bx0; x <= bx1; x++) {
          if (mask[mRow + (x - bx0)] === 0) continue;
          const pIdx = row + x;
          if (clip && clip[pIdx] === 0) continue;
          const [sr, sg, sb, sa] = sample(x + 0.5, py);
          blendSourceOver(buf, pIdx * 4, sr, sg, sb, sa);
        }
      }
    };

    const base: Record<string, any> = {
      clearRect: (x: number, y: number, w: number, h: number) => {
        if (!rasterizeVectors) return;
        const buf = ensureBuf();
        const cw = canvasObj.width;
        const ch = canvasObj.height;
        const x0 = Math.max(0, Math.floor(x));
        const y0 = Math.max(0, Math.floor(y));
        const x1 = Math.min(cw, Math.ceil(x + w));
        const y1 = Math.min(ch, Math.ceil(y + h));
        if (x0 === 0 && y0 === 0 && x1 === cw && y1 === ch) {
          buf.fill(0);
          return;
        }
        for (let py = y0; py < y1; py++) {
          buf.fill(0, (py * cw + x0) * 4, (py * cw + x1) * 4);
        }
      },
      createImageData: (cw: number, ch: number) => ({
        width: cw,
        height: ch,
        data: new Uint8ClampedArray(cw * ch * 4),
      }),
      getImageData: (_sx: number, _sy: number, sw: number, sh: number) => ({
        width: sw,
        height: sh,
        data: canvasObj.__imageData ?? new Uint8ClampedArray(sw * sh * 4),
      }),
      putImageData: (img: { data: Uint8ClampedArray }) => {
        canvasObj.__imageData = img.data;
      },
      createRadialGradient: (_x0: number, _y0: number, r0: number, x1: number, y1: number, r1: number) => {
        const stops: Array<{ offset: number; color: string }> = [];
        const g = {
          __isRadialGrad: true,
          cx: x1,
          cy: y1,
          r0,
          radius: Math.max(1, r1),
          stops,
          addColorStop: (offset: number, color: string) => {
            stops.push({ offset, color });
            canvasObj.__gradientStops = stops;
          },
        };
        canvasObj.__radialGradients!.push({ cx: x1, cy: y1, r0, r1, stops });
        return g;
      },
      fillRect: (x: number, y: number, w: number, h: number) => {
        canvasObj.__fillRects!.push({ x, y, w, h, fillStyle: activeFillStyle });
        if (activeFillStyle && activeFillStyle.__isRadialGrad && activeFillStyle.stops.length > 0) {
          const data = new Uint8ClampedArray(w * h * 4);
          const parsed = activeFillStyle.stops
            .slice()
            .sort((a: any, b: any) => a.offset - b.offset)
            .map((s: any) => ({ offset: s.offset, rgba: parseCssRgba(s.color) }));
          for (let py = 0; py < h; py++) {
            for (let px = 0; px < w; px++) {
              const dist = Math.hypot(px + 0.5 - activeFillStyle.cx, py + 0.5 - activeFillStyle.cy);
              const t = Math.max(0, Math.min(1, dist / activeFillStyle.radius));
              let lo = parsed[0];
              let hi = parsed[parsed.length - 1];
              for (let i = 0; i < parsed.length - 1; i++) {
                if (t >= parsed[i].offset && t <= parsed[i + 1].offset) {
                  lo = parsed[i];
                  hi = parsed[i + 1];
                  break;
                }
              }
              const span = Math.max(1e-6, hi.offset - lo.offset);
              const u = Math.max(0, Math.min(1, (t - lo.offset) / span));
              const idx = (py * w + px) * 4;
              data[idx] = Math.round(lo.rgba[0] + (hi.rgba[0] - lo.rgba[0]) * u);
              data[idx + 1] = Math.round(lo.rgba[1] + (hi.rgba[1] - lo.rgba[1]) * u);
              data[idx + 2] = Math.round(lo.rgba[2] + (hi.rgba[2] - lo.rgba[2]) * u);
              data[idx + 3] = Math.round(lo.rgba[3] + (hi.rgba[3] - lo.rgba[3]) * u);
            }
          }
          canvasObj.__imageData = data;
          return;
        }
        if (rasterizeVectors) {
          const buf = ensureBuf();
          const cw = canvasObj.width;
          const ch = canvasObj.height;
          const sample = makeStyleSampler(activeFillStyle);
          const clip = activeClipMask;
          const x0 = Math.max(0, Math.floor(x));
          const y0 = Math.max(0, Math.floor(y));
          const x1 = Math.min(cw - 1, Math.ceil(x + w) - 1);
          const y1 = Math.min(ch - 1, Math.ceil(y + h) - 1);
          for (let py = y0; py <= y1; py++) {
            const row = py * cw;
            for (let px = x0; px <= x1; px++) {
              const pIdx = row + px;
              if (clip && clip[pIdx] === 0) continue;
              const [sr, sg, sb, sa] = sample(px + 0.5, py + 0.5);
              blendSourceOver(buf, pIdx * 4, sr, sg, sb, sa);
            }
          }
        }
      },
      createLinearGradient: (x0: number, y0: number, x1: number, y1: number) => {
        const stops: Array<{ offset: number; color: string }> = [];
        const lg = {
          __isLinearGrad: true,
          x0,
          y0,
          x1,
          y1,
          stops,
          addColorStop: (offset: number, color: string) => {
            stops.push({ offset, color });
          },
        };
        canvasObj.__linearGradients!.push({ x0, y0, x1, y1, stops });
        return lg;
      },
      beginPath: () => {
        currentPath = [];
      },
      moveTo: (x: number, y: number) => {
        currentPath.push({ type: 'moveTo', x, y });
      },
      lineTo: (x: number, y: number) => {
        currentPath.push({ type: 'lineTo', x, y });
      },
      closePath: () => {
        currentPath.push({ type: 'closePath' });
      },
      arc: (x: number, y: number, r: number, startAngle: number, endAngle: number, counterclockwise?: boolean) => {
        canvasObj.__arcs!.push({ x, y, r, startAngle, endAngle });
        currentPath.push({ type: 'arc', x, y, r, startAngle, endAngle, counterclockwise });
      },
      save: () => {
        stateStack.push({
          fillStyle: activeFillStyle,
          strokeStyle: activeStrokeStyle,
          lineWidth: activeLineWidth,
          lineCap: activeLineCap,
          lineJoin: activeLineJoin,
          miterLimit: activeMiterLimit,
          clipDepth,
          clipMask: activeClipMask,
        });
      },
      restore: () => {
        const prev = stateStack.pop();
        if (prev) {
          activeFillStyle = prev.fillStyle;
          activeStrokeStyle = prev.strokeStyle;
          activeLineWidth = prev.lineWidth;
          activeLineCap = prev.lineCap;
          activeLineJoin = prev.lineJoin;
          activeMiterLimit = prev.miterLimit;
          clipDepth = prev.clipDepth;
          activeClipMask = prev.clipMask;
        } else {
          clipDepth = 0;
          activeClipMask = null;
        }
      },
      clip: (fillRule?: string) => {
        clipDepth++;
        const rule = fillRule ?? 'nonzero';
        canvasObj.__clips!.push({
          fillRule: rule,
          clipDepth,
          commands: currentPath.map((c) => ({ ...c })),
        });
        if (rasterizeVectors) rasterizeClip(currentPath, rule);
      },
      stroke: () => {
        canvasObj.__strokes!.push({
          lineWidth: activeLineWidth,
          lineCap: activeLineCap,
          lineJoin: activeLineJoin,
          miterLimit: activeMiterLimit,
          strokeStyle: activeStrokeStyle,
          clipDepth,
          commands: currentPath.map((c) => ({ ...c })),
        });
        if (rasterizeVectors) rasterizeStroke(currentPath, activeStrokeStyle, activeLineWidth, activeMiterLimit);
      },
      fill: (fillRule?: string) => {
        const rule = fillRule ?? 'nonzero';
        canvasObj.__fills!.push({
          fillStyle: activeFillStyle,
          fillRule: rule,
          clipDepth,
          commands: currentPath.map((c) => ({ ...c })),
        });
        if (rasterizeVectors) rasterizeFill(currentPath, activeFillStyle, rule);
      },
      fillText: (text: string) => {
        canvasObj.__fontCalls!.push({ method: 'fillText', text: String(text) });
      },
      strokeText: (text: string) => {
        canvasObj.__fontCalls!.push({ method: 'strokeText', text: String(text) });
      },
      measureText: () => ({ width: 40 }),
      canvas: canvasObj,
    };
    return new Proxy(base, {
      set(target, prop, value) {
        if (prop === 'fillStyle') activeFillStyle = value;
        if (prop === 'strokeStyle') activeStrokeStyle = value;
        if (prop === 'lineWidth') activeLineWidth = Number(value);
        if (prop === 'lineCap') activeLineCap = String(value);
        if (prop === 'lineJoin') activeLineJoin = String(value);
        if (prop === 'miterLimit') activeMiterLimit = Number(value);
        target[prop as string] = value;
        return true;
      },
      get(target, prop) {
        if (prop in target) return target[prop as string];
        return () => {};
      },
    });
  };

  if (typeof globalThis.document === 'undefined') {
    (globalThis as any).document = {
      createElement: (tag: string) => {
        if (tag === 'canvas') {
          return {
            width: 256,
            height: 256,
            getContext() {
              return makeCtx(this);
            },
          };
        }
        return {};
      },
    };
    return;
  }

  if (typeof HTMLCanvasElement !== 'undefined') {
    const proto = HTMLCanvasElement.prototype as any;
    proto.__arcMocked = true;
    proto.getContext = function () {
      return makeCtx(this);
    };
  }
}

describe('ARC-057 — Plasma Look Development, Material Separation & Render Calibration', () => {
  beforeEach(() => {
    ensureCanvas2dMock();
    clearStaticTextureCache();
    clearThemeTextureCache();
  });

  afterEach(() => {
    clearStaticTextureCache();
    clearThemeTextureCache();
  });

  it('1. replaces #include <emissivemap_fragment> once, samples outerEnvelopeMap in Balanced/Cinematic, and unbinds plasmaVortexMat.emissiveMap cleanly', () => {
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    const expectedEnvTex = createOuterEnvelopeTexture(256);
    const expectedThermalTex = createCoreThermalTexture(512);

    for (const preset of [GRAPHICS_PRESETS.Balanced, GRAPHICS_PRESETS.Cinematic]) {
      mats.applyGraphicsConfig(preset, null);

      // plasmaOuterEnvelopeMat keeps outerEnvelopeMap bound and samples it via USE_EMISSIVEMAP / vEmissiveMapUv
      expect(mats.plasmaOuterEnvelopeMat.emissiveMap).toBe(expectedEnvTex);
      // plasmaVortexMat intentionally unbinds emissiveMap in Balanced/Cinematic (radial falloff via vColor, filaments via map)
      expect(mats.plasmaVortexMat.emissiveMap).toBeNull();

      for (const mat of [
        mats.singularityCoreEmissiveMat,
        mats.plasmaOuterEnvelopeMat,
        mats.plasmaVortexMat,
      ]) {
        const stub = {
          vertexShader: THREE.ShaderLib.standard.vertexShader,
          fragmentShader: THREE.ShaderLib.standard.fragmentShader,
          uniforms: {},
        } as any;
        mat.onBeforeCompile(stub, {} as any);

        // Single-pass replacement guarantees Three.js emissiveMap chunk does NOT execute before custom logic
        expect(stub.fragmentShader).not.toContain('#include <emissivemap_fragment>');
        // Raw map UV sampling under #ifdef USE_MAP replaces crushed diffuseColor turbulence
        expect(stub.fragmentShader).toContain('#ifdef USE_MAP');
        expect(stub.fragmentShader).toContain('texture2D(map, vMapUv)');
        expect(stub.fragmentShader).not.toContain('dot(diffuseColor.rgb');

        if (mat === mats.plasmaOuterEnvelopeMat) {
          expect(stub.fragmentShader).toContain('#ifdef USE_EMISSIVEMAP');
          expect(stub.fragmentShader).toContain('vEmissiveMapUv');
          expect(stub.fragmentShader).toContain('texture2D(emissiveMap, arcEnvUv)');
          expect(stub.fragmentShader).toContain('pow(max(arcEnvMapSample.r');
          // Preserve Three.js r174 hardware sRGB decoding without manual double-decode
          expect(stub.fragmentShader).not.toContain('sRGBTransferEOTF');
        }
      }
    }

    // Eco restores pure static fallback with untouched ShaderLib fragment & valid emissiveMaps
    mats.applyGraphicsConfig(GRAPHICS_PRESETS.Eco, null);
    expect(mats.plasmaOuterEnvelopeMat.emissiveMap).toBe(expectedEnvTex);
    expect(mats.plasmaVortexMat.emissiveMap).toBe(expectedThermalTex);
    const envEcoStub = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {},
    } as any;
    mats.plasmaOuterEnvelopeMat.onBeforeCompile(envEcoStub, {} as any);
    expect(envEcoStub.fragmentShader).toBe(THREE.ShaderLib.standard.fragmentShader);
    expect(mats.plasmaOuterEnvelopeMat.customProgramCacheKey()).toContain('eco-static');

    mats.dispose();
    registry.disposeAll();
  });

  it('2. validates isolated 4-stop thermal ramp progression, outer-envelope UV alignment, and theme synchronization', () => {
    // Isolated emission chromaticity ramp only (does NOT simulate full GPU framebuffer or Bloom)
    const crimsonHue: [number, number, number] = [1.0, 0.013, 0.027];
    const outer = evaluateThermalRampRgb(0.05, crimsonHue);
    const midOrange = evaluateThermalRampRgb(0.45, crimsonHue);
    const innerAmber = evaluateThermalRampRgb(0.75, crimsonHue);
    const hotCore = evaluateThermalRampRgb(0.98, crimsonHue);

    // Monotonic warming from dark crimson boundary -> saturated red/orange -> fiery amber -> warm ivory center
    expect(outer[0]).toBeGreaterThan(0.40);
    expect(outer[0]).toBeLessThan(0.55);
    expect(midOrange[0]).toBeGreaterThan(outer[0] * 1.9);
    expect(midOrange[1]).toBeGreaterThan(outer[1] * 4);
    expect(innerAmber[1]).toBeGreaterThan(midOrange[1]);
    expect(hotCore[1]).toBeGreaterThan(innerAmber[1]);
    expect(hotCore[2]).toBeGreaterThan(innerAmber[2]);

    // Deterministic static texture cache & color space for outer envelope
    const env1 = createOuterEnvelopeTexture(256);
    const env2 = createOuterEnvelopeTexture(256);
    expect(env1).toBe(env2);
    expect(env1.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(env1.wrapS).toBe(THREE.ClampToEdgeWrapping);
    expect(env1.wrapT).toBe(THREE.ClampToEdgeWrapping);

    // Validate transformed outer-envelope UV range (geometry r_uv = 0.342..0.449) against actual texture pixels
    const envData = (env1.image as any).__imageData as Uint8ClampedArray;
    const sampleRedAtUv = (u: number, v: number): number => {
      const cx = Math.max(0, Math.min(255, Math.floor(Math.max(0.01, Math.min(0.99, u)) * 256)));
      const cy = Math.max(0, Math.min(255, Math.floor(Math.max(0.01, Math.min(0.99, v)) * 256)));
      return envData[(cy * 256 + cx) * 4];
    };
    const scale = CORE_PLASMA_SHADER_CONFIG.outerEnvelopeUvScale;
    const innerRed = sampleRedAtUv(0.5 + 0.342 * scale, 0.5);
    const midRed = sampleRedAtUv(0.5 + 0.395 * scale, 0.5);
    const outerRed = sampleRedAtUv(0.5 + 0.449 * scale, 0.5);
    // Transformed UV band lands directly on the bright annular profile without clamping to dark edges
    expect(innerRed).toBeGreaterThan(200);
    expect(midRed).toBeGreaterThan(190);
    expect(outerRed).toBeGreaterThan(160);
    // Verify unaligned 1.4x scale would have pushed mid/outer geometry past texture edge into black
    expect(sampleRedAtUv(0.5 + 0.449 * 1.4, 0.5)).toBeLessThan(15);

    // Core thermal map remains visibly luminous at r = 0.22/0.54 (main body sample outside hot core r = 0.145)
    const thermal = createCoreThermalTexture(256);
    const thermalData = (thermal.image as any).__imageData as Uint8ClampedArray;
    const r022UvOffset = Math.round((0.22 / 0.54) * 0.46 * 256);
    const bodyIdx = (128 * 256 + (128 + r022UvOffset)) * 4;
    expect(thermalData[bodyIdx]).toBeGreaterThan(220);
    expect(thermalData[bodyIdx + 1]).toBeGreaterThan(80);

    // Runtime theme synchronization updates plasmaOuterEnvelopeMat.map while preserving outerEnvelopeMap
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    const initialRedMap = mats.plasmaOuterEnvelopeMat.map;
    const initialEnvEmissive = mats.plasmaOuterEnvelopeMat.emissiveMap;
    expect(initialEnvEmissive).toBe(env1);

    applyThemeToMaterials('blue', mats);
    const bluePlasmaMap = getThemeTextures('blue').plasmaMap;
    expect(mats.plasmaOuterEnvelopeMat.map).toBe(bluePlasmaMap);
    expect(mats.plasmaOuterEnvelopeMat.map).not.toBe(initialRedMap);
    expect(mats.plasmaOuterEnvelopeMat.map).toBe(mats.singularityCoreEmissiveMat.map);
    expect(mats.plasmaOuterEnvelopeMat.map).toBe(mats.plasmaVortexMat.map);
    expect(mats.plasmaOuterEnvelopeMat.emissiveMap).toBe(initialEnvEmissive);

    applyThemeToMaterials('green', mats);
    const greenPlasmaMap = getThemeTextures('green').plasmaMap;
    expect(mats.plasmaOuterEnvelopeMat.map).toBe(greenPlasmaMap);
    expect(mats.plasmaOuterEnvelopeMat.map).not.toBe(bluePlasmaMap);
    expect(mats.plasmaOuterEnvelopeMat.emissiveMap).toBe(initialEnvEmissive);

    mats.dispose();
    registry.disposeAll();
  });

  it('3. enforces independent plasmaOuterEnvelopeMat lifecycle, Cinematic central shader emission contract, OFF/Power=0 blackout, and disposal separation', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(24, 16 / 9, 0.5, 500);
    camera.position.set(2.2, 1.6, 41.2);
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    const lighting = createReactorLighting(scene, 0xff1e2e);
    const geometry = buildReactorGeometry(scene, mats, lighting, 'high');

    let activeState = 'idle';
    let activePower = 1.0;
    const activeConfig: GraphicsConfig = { ...GRAPHICS_PRESETS.Balanced };

    const driver = createReactorStateDriver({
      scene,
      camera,
      renderer: { getContext: () => ({ isContextLost: () => false }) } as any,
      materials: mats,
      lighting,
      geometry,
      particles: {
        sparks: null,
        dustParticles: null,
        containmentLattice: null,
        dataNodes: null,
        nebulaMat: null,
        nebulaMesh: null,
      } as any,
      postfx: {
        composer: { render: () => {} },
        bloomPass: { enabled: true, strength: 0.2, radius: 0.22, threshold: 0.58 },
      } as any,
      getSettingsStore: () => ({
        reactorColorTheme: 'red',
        graphicsQuality: 'Medium',
        graphicsConfig: activeConfig,
        reactorPower: activePower,
        reactorSpeed: 1.0,
      }),
      getSystemStore: () => ({ cpuUsage: 15, ramUsage: 30 }),
      getUIStore: () => ({}),
      getReactorState: () => activeState,
      getIntensity: () => 1.0,
      getAudioTargets: () => ({
        bassTarget: 0,
        midTarget: 0,
        trebleTarget: 0,
        currentAudioTarget: 0,
      }),
      getCoreCenter: () => ({ x: 640, y: 360 }),
      getCoreScale: () => 1.0,
      getEffectiveConfig: () => activeConfig,
    });

    const outerEnv = scene.getObjectByName('arc-plasma-outer-envelope') as THREE.Mesh;
    const contField = scene.getObjectByName('arc-plasma-containment-field') as THREE.Mesh;
    const hotCore = scene.getObjectByName('arc-plasma-white-core') as THREE.Mesh;

    // Assigned synchronously before first rendered frame & independent from plasmaVortexMat
    expect(outerEnv.material).toBe(mats.plasmaOuterEnvelopeMat);
    expect(contField.material).toBe(mats.plasmaVortexMat);
    expect(outerEnv.material).not.toBe(contField.material);

    // Confirm geometry constraint: white hot core max radius < 0.18, so r = 0.22 is outside hot core
    scene.updateMatrixWorld(true);
    const pos = hotCore.geometry.getAttribute('position');
    const v = new THREE.Vector3();
    let hotMaxR = 0;
    for (let i = 0; i < pos.count; i++) {
      v.fromBufferAttribute(pos, i).applyMatrix4(hotCore.matrixWorld);
      hotMaxR = Math.max(hotMaxR, Math.hypot(v.x, v.y));
    }
    expect(hotMaxR).toBeLessThan(0.22);

    // Filtering propagates to outerEnvelopeMap across applyGraphicsConfig
    const envTexRef = mats.plasmaOuterEnvelopeMat.emissiveMap!;
    expect(envTexRef).toBe(createOuterEnvelopeTexture(256));
    mats.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, { maxAnisotropy: 8 } as any);
    expect(envTexRef.anisotropy).toBe(Math.min(GRAPHICS_PRESETS.Cinematic.anisotropy, 8));
    expect(envTexRef.minFilter).toBe(THREE.LinearMipmapLinearFilter);

    // Central plasma shader emission contract under active Cinematic mode
    // (verified before driver.updateFrame mutates uEmissiveGain for Balanced runtime updates)
    expect(mats.singularityCoreEmissiveMat.customProgramCacheKey()).toBe(
      `arc-plasma-body-cinematic-${CORE_PLASMA_SHADER_CONFIG.cacheVersion}`
    );
    const coreShaderStub = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {} as Record<string, { value: unknown }>,
    } as any;
    mats.singularityCoreEmissiveMat.onBeforeCompile(coreShaderStub, {} as any);
    expect(coreShaderStub.uniforms.uEmissiveGain).toBeDefined();
    expect(coreShaderStub.uniforms.uEmissiveGain.value).toBeCloseTo(
      CORE_PLASMA_SHADER_CONFIG.bodyGain.cinematic,
      4
    );
    expect(coreShaderStub.fragmentShader).toContain('uniform float uEmissiveGain;');
    expect(coreShaderStub.fragmentShader).toContain(
      'float arcEnergy = mix(0.46, uEmissiveGain, smoothstep(0.08, 0.84, arcHeat))'
    );
    expect(coreShaderStub.fragmentShader).toContain(
      'totalEmissiveRadiance = arcRamp * arcDrive * arcEnergy;'
    );

    // Warm up idle frames: verify independent envelope lifecycle & positive CPU-side central emission drive
    for (let i = 0; i < 20; i++) driver.updateFrame(0.032);
    expect(outerEnv.visible).toBe(true);
    expect(mats.plasmaOuterEnvelopeMat.opacity).toBeGreaterThan(0.35);
    expect(mats.plasmaOuterEnvelopeMat.emissiveIntensity).toBeGreaterThan(0.8);
    expect(mats.plasmaVortexMat.opacity).toBeLessThan(mats.plasmaOuterEnvelopeMat.opacity);
    expect(mats.singularityCoreEmissiveMat.emissiveIntensity).toBeGreaterThan(0);

    // Complete OFF blackout & clean restoration
    activeState = 'off';
    for (let i = 0; i < 80; i++) driver.updateFrame(0.05);
    expect(outerEnv.visible).toBe(false);
    expect(mats.plasmaOuterEnvelopeMat.opacity).toBe(0);
    expect(mats.plasmaOuterEnvelopeMat.emissiveIntensity).toBe(0);

    activeState = 'idle';
    for (let i = 0; i < 40; i++) driver.updateFrame(0.05);
    expect(outerEnv.visible).toBe(true);
    expect(mats.plasmaOuterEnvelopeMat.opacity).toBeGreaterThan(0.3);
    expect(mats.plasmaOuterEnvelopeMat.emissiveIntensity).toBeGreaterThan(0.7);

    // Zero power blackout
    activePower = 0.0;
    for (let i = 0; i < 80; i++) driver.updateFrame(0.05);
    expect(outerEnv.visible).toBe(false);
    expect(mats.plasmaOuterEnvelopeMat.opacity).toBe(0);
    expect(mats.plasmaOuterEnvelopeMat.emissiveIntensity).toBe(0);

    // Strict disposal ownership: mats.dispose() disposes plasmaOuterEnvelopeMat once, never cached textures
    let envMatDisposed = 0;
    const origMatDispose = mats.plasmaOuterEnvelopeMat.dispose.bind(mats.plasmaOuterEnvelopeMat);
    mats.plasmaOuterEnvelopeMat.dispose = () => {
      envMatDisposed++;
      origMatDispose();
    };
    let envTexDisposed = 0;
    const origTexDispose = envTexRef.dispose.bind(envTexRef);
    envTexRef.dispose = () => {
      envTexDisposed++;
      origTexDispose();
    };

    mats.dispose();
    expect(envMatDisposed).toBe(1);
    expect(envTexDisposed).toBe(0);

    clearStaticTextureCache();
    expect(envTexDisposed).toBe(1);
    registry.disposeAll();
  });

  it('4. validates exact Three.js r174 PoissonDenoiseShader depth/normal/luma weights, FXAA-vs-MSAA4x, DPR 1.25 default cap, and preserved contrast curve', () => {
    expect(GTAO_DENOISE_CONFIG).toEqual({
      lumaPhi: 10,
      depthPhi: 2,
      normalPhi: 4.5,
      radius: 3,
      samples: 8,
    });

    // Under Three.js r174 linear-clamped depthSimilarity = max(1 - depthDiff / depthPhi, 0):
    // 1) depthDiff = 1.5 distinguishes depthPhi=2 (0.25) from depthPhi=3 (0.50)
    const wDepth15Phi2 = evaluatePoissonDenoiseWeight({ depthDiff: 1.5, normalDot: 1.0, depthPhi: 2 });
    const wDepth15Phi3 = evaluatePoissonDenoiseWeight({ depthDiff: 1.5, normalDot: 1.0, depthPhi: 3 });
    expect(wDepth15Phi2).toBeCloseTo(0.25, 6);
    expect(wDepth15Phi3).toBeCloseTo(0.50, 6);
    expect(wDepth15Phi2).toBeLessThan(wDepth15Phi3);

    // 2) depthDiff = 2.4 crosses depthPhi=2 cutoff (0.0 rejected) while depthPhi=3 still leaks 0.20
    const wDepth24Phi2 = evaluatePoissonDenoiseWeight({ depthDiff: 2.4, normalDot: 1.0, depthPhi: 2 });
    const wDepth24Phi3 = evaluatePoissonDenoiseWeight({ depthDiff: 2.4, normalDot: 1.0, depthPhi: 3 });
    expect(wDepth24Phi2).toBe(0);
    expect(wDepth24Phi3).toBeCloseTo(0.20, 6);

    // 3) depthDiff >= 3.0 clamps both cleanly to 0
    expect(evaluatePoissonDenoiseWeight({ depthDiff: 4.0, normalDot: 1.0, depthPhi: 2 })).toBe(0);
    expect(evaluatePoissonDenoiseWeight({ depthDiff: 4.0, normalDot: 1.0, depthPhi: 3 })).toBe(0);

    // 4) Normal similarity pow(max(dot, 0), normalPhi): 60-degree bevel (dot = 0.5)
    const wNormal45 = evaluatePoissonDenoiseWeight({ depthDiff: 0, normalDot: 0.5, normalPhi: 4.5 });
    const wNormal30 = evaluatePoissonDenoiseWeight({ depthDiff: 0, normalDot: 0.5, normalPhi: 3.0 });
    expect(wNormal45).toBeCloseTo(Math.pow(0.5, 4.5), 6);
    expect(wNormal30).toBeCloseTo(0.125, 6);
    expect(wNormal45).toBeLessThan(wNormal30);

    // 5) Luminance similarity max(1 - lumaDiff / lumaPhi, 0) using exact 0.2125/0.7154/0.0721 weights
    expect(getPoissonDenoiseLuminance([1, 1, 1])).toBeCloseTo(1.0, 6);
    const wLuma5 = evaluatePoissonDenoiseWeight({ depthDiff: 0, normalDot: 1.0, lumaDiff: 5.0, lumaPhi: 10 });
    const wLuma10 = evaluatePoissonDenoiseWeight({ depthDiff: 0, normalDot: 1.0, lumaDiff: 10.0, lumaPhi: 10 });
    expect(wLuma5).toBeCloseTo(0.5, 6);
    expect(wLuma10).toBe(0);

    const balancedGtao = resolveGtaoPassSettings(false);
    const cinematicGtao = resolveGtaoPassSettings(true);
    expect(balancedGtao).toEqual({
      blendIntensity: 0.36,
      gtaoMaterial: {
        radius: 0.38,
        distanceExponent: 1.6,
        thickness: 1.15,
        scale: 1.0,
        samples: 8,
        distanceFallOff: 0.9,
      },
    });
    expect(cinematicGtao).toEqual({
      blendIntensity: 0.42,
      gtaoMaterial: {
        radius: 0.46,
        distanceExponent: 1.6,
        thickness: 1.15,
        scale: 1.0,
        samples: 14,
        distanceFallOff: 0.9,
      },
    });
    expect(balancedGtao.blendIntensity).toBeLessThan(cinematicGtao.blendIntensity);

    // Honor explicit fxaaEnabled overrides across MSAA tiers (factory MSAA >= 2x presets default fxaaEnabled to false)
    expect(resolveEffectiveFxaa(true, 4)).toBe(true);
    expect(resolveEffectiveFxaa(true, 2)).toBe(true);
    expect(resolveEffectiveFxaa(true, 0)).toBe(true);
    expect(resolveEffectiveFxaa(false, 0)).toBe(false);

    // Performance-safe DPR cap: default strictly <= 1.25; integrated GPUs stay <= 1.25 even if headroom flag set
    const discreteCaps: GpuCapabilities = {
      isWebGL2: true,
      maxTextureSize: 8192,
      maxAnisotropy: 16,
      maxSamples: 4,
      supportsHalfFloatColorBuffer: true,
      supportsDisjointTimerQuery: true,
      supportsShadows: true,
      vendor: 'NVIDIA Corporation',
      rendererName: 'ANGLE (NVIDIA, NVIDIA GeForce RTX 4070 Direct3D11)',
      isSoftwareGl: false,
    };
    const igpuCaps: GpuCapabilities = {
      ...discreteCaps,
      vendor: 'Intel',
      rendererName: 'ANGLE (Intel, Intel(R) UHD Graphics 630 Direct3D11)',
    };
    expect(resolveAutoDprCap(2.0, discreteCaps, false)).toBe(1.25);
    expect(resolveAutoDprCap(2.0, igpuCaps, false)).toBe(1.25);
    expect(resolveAutoDprCap(2.0, igpuCaps, true)).toBe(1.25);
    expect(resolveAutoDprCap(2.0, discreteCaps, true)).toBe(1.5);

    // Existing contrast curve is preserved unchanged pending live GPU A/B captures
    expect(ColorGradingVignetteShader.fragmentShader).toContain(
      '(col - vec3(0.02)) * uContrast + vec3(0.02)'
    );
  });

  it('5. ARC-058: preserves STATE_SIGNATURES apertureOpen contract, bounds XY aperture scaling on real scene-graph geometry, and guarantees 3D Z-clearance and unobstructed core', () => {
    // 1. Verify canonical STATE_SIGNATURES[state].apertureOpen values and monotonic mapping
    expect(STATE_SIGNATURES.idle.apertureOpen).toBe(0.4);
    expect(STATE_SIGNATURES.listening.apertureOpen).toBe(0.85);
    expect(STATE_SIGNATURES.processing.apertureOpen).toBe(1.0);
    expect(STATE_SIGNATURES.speaking.apertureOpen).toBe(1.3);
    expect(STATE_SIGNATURES.alert.apertureOpen).toBe(0.55);
    expect(STATE_SIGNATURES.error.apertureOpen).toBe(0.18);

    const idleScale = mapApertureToMechanicalScale(STATE_SIGNATURES.idle.apertureOpen);
    const listeningScale = mapApertureToMechanicalScale(STATE_SIGNATURES.listening.apertureOpen);
    const processingScale = mapApertureToMechanicalScale(STATE_SIGNATURES.processing.apertureOpen);
    const speakingScale = mapApertureToMechanicalScale(STATE_SIGNATURES.speaking.apertureOpen);

    expect(idleScale).toBeCloseTo(0.978, 4);
    expect(listeningScale).toBeGreaterThan(idleScale);
    expect(processingScale).toBeGreaterThan(listeningScale);
    expect(speakingScale).toBeGreaterThan(processingScale);
    expect(mapApertureToMechanicalScale(-10)).toBe(APERTURE_MECHANICAL_BOUNDS.minScale);
    expect(mapApertureToMechanicalScale(10)).toBe(APERTURE_MECHANICAL_BOUNDS.maxScale);
    expect(mapApertureToMechanicalScale(Number.NaN)).toBeCloseTo(0.978, 4);

    // 2. Verify deterministic time-stepped alert/error malfunction oscillation (no per-frame random noise)
    const alertT0 = computeAlertApertureTarget(0.01, STATE_SIGNATURES.alert.pulseRate, 0.2, false);
    const alertT0Repeat = computeAlertApertureTarget(0.01, STATE_SIGNATURES.alert.pulseRate, 0.2, false);
    expect(alertT0).toBe(alertT0Repeat);
    // Holds stable across adjacent 60fps frames within the same malfunction window
    expect(computeAlertApertureTarget(0.016, STATE_SIGNATURES.alert.pulseRate, 0.2, false)).toBe(alertT0);
    // Alternates between 1.2 and 0.7 across a full 6 Hz cycle
    const sampledTargets = new Set<number>();
    for (let step = 0; step < 24; step++) {
      sampledTargets.add(
        computeAlertApertureTarget(step * 0.015, STATE_SIGNATURES.alert.pulseRate, 0.2, false)
      );
    }
    expect(sampledTargets.has(1.2)).toBe(true);
    expect(sampledTargets.has(0.7)).toBe(true);
    // Respects prefersReducedMotion
    expect(computeAlertApertureTarget(0.05, STATE_SIGNATURES.alert.pulseRate, 0.2, true)).toBe(0.2);

    // 3. Build actual project scene graph via buildReactorGeometry and test live 3D/2D transforms
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(24, 16 / 9, 0.5, 500);
    camera.position.set(0, 0, 41.2);
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    const lighting = createReactorLighting(scene, 0xff1e2e);
    const geometry = buildReactorGeometry(scene, mats, lighting, 'high');

    let activeState = 'idle';
    let trebleLevel = 0.0;
    const activeConfig: GraphicsConfig = { ...GRAPHICS_PRESETS.Balanced, springPhysics: true };

    const driver = createReactorStateDriver({
      scene,
      camera,
      renderer: { getContext: () => ({ isContextLost: () => false }) } as any,
      materials: mats,
      lighting,
      geometry,
      particles: {
        sparks: null,
        dustParticles: null,
        containmentLattice: null,
        dataNodes: null,
        nebulaMat: null,
        nebulaMesh: null,
      } as any,
      postfx: {
        composer: { render: () => {} },
        bloomPass: { enabled: true, strength: 0.2, radius: 0.22, threshold: 0.58 },
      } as any,
      getSettingsStore: () => ({
        reactorColorTheme: 'red',
        graphicsQuality: 'Medium',
        graphicsConfig: activeConfig,
        reactorPower: 1.0,
        reactorSpeed: 1.0,
      }),
      getSystemStore: () => ({ cpuUsage: 15, ramUsage: 30 }),
      getUIStore: () => ({}),
      getReactorState: () => activeState,
      getIntensity: () => 1.0,
      getAudioTargets: () => ({
        bassTarget: 0,
        midTarget: 0,
        trebleTarget: trebleLevel,
        currentAudioTarget: trebleLevel,
      }),
      getCoreCenter: () => ({ x: 640, y: 360 }),
      getCoreScale: () => 1.0,
      getEffectiveConfig: () => activeConfig,
    });

    const apertureRim = scene.getObjectByName('arc-aperture-inner-rim') as THREE.Mesh;
    const shutterBlades = scene.getObjectByName('arc-iris-shutter-blades') as THREE.Mesh;
    const wireTriangle = scene.getObjectByName('arc-inner-wire-triangle') as THREE.Mesh;
    const whiteCore = scene.getObjectByName('arc-plasma-white-core') as THREE.Mesh;
    const mainBody = scene.getObjectByName('arc-triangular-core-mesh') as THREE.Mesh;
    const irisCopperActuator = apertureRim.children.find(
      (c) => c !== shutterBlades && c instanceof THREE.Mesh
    ) as THREE.Mesh;

    expect(apertureRim).toBeTruthy();
    expect(shutterBlades).toBeTruthy();
    expect(irisCopperActuator).toBeTruthy();
    expect(wireTriangle).toBeTruthy();

    // Helper to extract local Chamber-XY triangles of the entire opaque aperture assembly
    const chamberRoot = scene.getObjectByName('arc-central-chamber-root') as THREE.Group;
    const getApertureMinRadiusAndPointOcclusion = () => {
      scene.updateMatrixWorld(true);
      const invChamber = chamberRoot.matrixWorld.clone().invert();
      const meshes = [apertureRim, shutterBlades, irisCopperActuator];
      const tris: Array<[number, number, number, number, number, number]> = [];
      let minRadius = Infinity;
      const v = new THREE.Vector3();

      for (const m of meshes) {
        const matToChamber = invChamber.clone().multiply(m.matrixWorld);
        const pos = m.geometry.getAttribute('position');
        const idx = m.geometry.getIndex();
        for (let i = 0; i < pos.count; i++) {
          v.fromBufferAttribute(pos, i).applyMatrix4(matToChamber);
          minRadius = Math.min(minRadius, Math.hypot(v.x, v.y));
        }
        const triCount = idx ? idx.count / 3 : pos.count / 3;
        for (let t = 0; t < triCount; t++) {
          const i0 = idx ? idx.getX(t * 3) : t * 3;
          const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
          const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
          v.fromBufferAttribute(pos, i0).applyMatrix4(matToChamber);
          const x0 = v.x, y0 = v.y;
          v.fromBufferAttribute(pos, i1).applyMatrix4(matToChamber);
          const x1 = v.x, y1 = v.y;
          v.fromBufferAttribute(pos, i2).applyMatrix4(matToChamber);
          const x2 = v.x, y2 = v.y;
          const area2 = Math.abs((x1 - x0) * (y2 - y0) - (x2 - x0) * (y1 - y0));
          if (area2 > 1e-6) {
            tris.push([x0, y0, x1, y1, x2, y2]);
          }
        }
      }

      const isPointOccluded = (px: number, py: number): boolean => {
        for (let i = 0; i < tris.length; i++) {
          const [x0, y0, x1, y1, x2, y2] = tris[i];
          const d1 = (px - x1) * (y0 - y1) - (x0 - x1) * (py - y1);
          const d2 = (px - x2) * (y1 - y2) - (x1 - x2) * (py - y2);
          const d3 = (px - x0) * (y2 - y0) - (x2 - x0) * (py - y0);
          const hasNeg = d1 < -1e-6 || d2 < -1e-6 || d3 < -1e-6;
          const hasPos = d1 > 1e-6 || d2 > 1e-6 || d3 > 1e-6;
          if (!(hasNeg && hasPos)) return true;
        }
        return false;
      };

      return { minRadius, isPointOccluded };
    };

    // Measure whiteCore max radius and mainBody flat-edge apothem in chamber coordinates
    scene.updateMatrixWorld(true);
    const invChamberInit = chamberRoot.matrixWorld.clone().invert();
    const whiteToChamber = invChamberInit.clone().multiply(whiteCore.matrixWorld);
    const whitePos = whiteCore.geometry.getAttribute('position');
    const tmpV = new THREE.Vector3();
    let whiteCoreMaxR = 0;
    for (let i = 0; i < whitePos.count; i++) {
      tmpV.fromBufferAttribute(whitePos, i).applyMatrix4(whiteToChamber);
      whiteCoreMaxR = Math.max(whiteCoreMaxR, Math.hypot(tmpV.x, tmpV.y));
    }

    const statesToVerify = ['idle', 'listening', 'processing', 'speaking', 'alert', 'error'];
    for (const st of statesToVerify) {
      activeState = st;
      trebleLevel = st === 'speaking' ? 0.9 : 0.2;
      for (let f = 0; f < 30; f++) {
        driver.updateFrame(f % 7 === 0 ? 0.08 : 0.016);
        expect(apertureRim.scale.x).toBeGreaterThanOrEqual(APERTURE_MECHANICAL_BOUNDS.minScale);
        expect(apertureRim.scale.x).toBeLessThanOrEqual(APERTURE_MECHANICAL_BOUNDS.maxScale);
        expect(apertureRim.scale.y).toBe(apertureRim.scale.x);
        // Z scale is locked to 1.0 so irisCopperActuator never collides with arc-inner-wire-triangle
        expect(apertureRim.scale.z).toBe(1.0);
      }

      scene.updateMatrixWorld(true);
      const invChamber = chamberRoot.matrixWorld.clone().invert();
      const actuatorBox = new THREE.Box3().setFromObject(irisCopperActuator).applyMatrix4(invChamber);
      const wireBox = new THREE.Box3().setFromObject(wireTriangle).applyMatrix4(invChamber);
      const bodyBox = new THREE.Box3().setFromObject(mainBody).applyMatrix4(invChamber);
      // 3D Z-order clearance: actuator back face (-0.094) stays strictly in front of wire front face (-0.105)
      expect(actuatorBox.min.z).toBeGreaterThan(wireBox.max.z);
      expect(wireBox.min.z).toBeGreaterThan(bodyBox.max.z);

      const { minRadius, isPointOccluded } = getApertureMinRadiusAndPointOcclusion();
      // Minimum world radius of the entire opaque iris assembly clears both white-hot core and mainBody flat-edge apothem (0.2799)
      expect(minRadius).toBeGreaterThan(whiteCoreMaxR);
      expect(minRadius).toBeGreaterThan(0.2799);

      // Verify 0 occluded points across the entire white-hot core and the inscribed flat-edge circle (r <= 0.275) of mainBody
      for (const rTest of [0.0, 0.08, 0.14, 0.20, 0.275]) {
        for (let a = 0; a < 12; a++) {
          const ang = (a * Math.PI * 2) / 12;
          expect(isPointOccluded(Math.cos(ang) * rTest, Math.sin(ang) * rTest)).toBe(false);
        }
      }
    }

    // Also verify non-spring execution path (springPhysics: false)
    activeConfig.springPhysics = false;
    activeState = 'idle';
    trebleLevel = 0.0;
    for (let f = 0; f < 30; f++) driver.updateFrame(0.032);
    expect(apertureRim.scale.x).toBeGreaterThanOrEqual(APERTURE_MECHANICAL_BOUNDS.minScale);
    expect(apertureRim.scale.x).toBeLessThanOrEqual(APERTURE_MECHANICAL_BOUNDS.maxScale);
    expect(apertureRim.scale.z).toBe(1.0);

    mats.dispose();
    registry.disposeAll();
  });

  it('6. ARC-058: validates triangular distance metric rhoTri, monotonic thermal control points, shared plasmaEnergyMap alpha safety, and untouched createHotCoreTexture', () => {
    // 1. Triangular distance metric control points
    expect(evaluateTriangularCoreRadius(0, 0)).toBeCloseTo(0.0, 6);
    // Mid-apothem points -> 0.5
    expect(evaluateTriangularCoreRadius(0, 0.25)).toBeCloseTo(0.5, 5);
    expect(evaluateTriangularCoreRadius(0, -0.5)).toBeCloseTo(0.5, 5);
    expect(evaluateTriangularCoreRadius(0.21650635, -0.125)).toBeCloseTo(0.5, 5);
    // All 3 flat-edge midpoints -> 1.0
    expect(evaluateTriangularCoreRadius(0, 0.5)).toBeCloseTo(1.0, 5);
    expect(evaluateTriangularCoreRadius(0.4330127, -0.25)).toBeCloseTo(1.0, 5);
    expect(evaluateTriangularCoreRadius(-0.4330127, -0.25)).toBeCloseTo(1.0, 5);
    // All 3 triangle vertices (-90°, +30°, +150°) -> 1.0
    expect(evaluateTriangularCoreRadius(0, -1.0)).toBeCloseTo(1.0, 5);
    expect(evaluateTriangularCoreRadius(0.8660254, 0.5)).toBeCloseTo(1.0, 5);
    expect(evaluateTriangularCoreRadius(-0.8660254, 0.5)).toBeCloseTo(1.0, 5);

    // 2. Thermal heat control points map monotonically into the 3 distinct thermal zones
    const heatCenter = evaluateCoreThermalHeat(0.0, 0.95, 0.46, 1.0);
    const heatMid = evaluateCoreThermalHeat(0.5, 0.45, 0.46, 1.0);
    const heatEdge = evaluateCoreThermalHeat(1.0, 0.25, 0.46, 1.0);
    expect(heatCenter).toBeGreaterThan(0.76);
    expect(heatMid).toBeGreaterThanOrEqual(0.42);
    expect(heatMid).toBeLessThanOrEqual(0.76);
    expect(heatEdge).toBeLessThan(0.42);
    expect(heatCenter).toBeGreaterThan(heatMid);
    expect(heatMid).toBeGreaterThan(heatEdge);

    // 3. Shared plasmaEnergyMap preserves radial alpha graduation while maintaining a safe outer floor (>= 0.56)
    const plasmaTex = createPlasmaEnergyTexture(256, 0xff1e2e);
    const plasmaData = (plasmaTex.image as any).__imageData as Uint8ClampedArray;
    expect(plasmaData).toBeTruthy();
    const centerIdx = (128 * 256 + 128) * 4;
    const edgeIdx = (128 * 256 + 255) * 4;
    const cornerIdx = 0;
    // Radial alpha graduation is preserved for Eco additive materials (center alpha > outer alpha)
    expect(plasmaData[centerIdx + 3]).toBeGreaterThan(plasmaData[edgeIdx + 3]);
    // Outer edge & corner alpha stay >= ~0.55 (140/255) with non-black RGB floor
    expect(plasmaData[edgeIdx + 3]).toBeGreaterThanOrEqual(140);
    expect(plasmaData[cornerIdx + 3]).toBeGreaterThanOrEqual(140);
    expect(plasmaData[cornerIdx]).toBeGreaterThanOrEqual(16);

    // 4. createHotCoreTexture() remains untouched: center alpha === 255, outer perimeter alpha === 0
    const hotTex = createHotCoreTexture(256);
    const hotData = (hotTex.image as any).__imageData as Uint8ClampedArray;
    expect(hotData[(128 * 256 + 128) * 4 + 3]).toBe(255);
    expect(hotData[3]).toBe(0);
    expect(hotData[(128 * 256 + 255) * 4 + 3]).toBe(0);

    // 5. createOuterEnvelopeTexture() flat-edge UV sample (r_uv = 0.171 * 0.80) is raised
    const envTex = createOuterEnvelopeTexture(256);
    const envData = (envTex.image as any).__imageData as Uint8ClampedArray;
    const flatEdgeY = Math.floor((0.5 + 0.171 * CORE_PLASMA_SHADER_CONFIG.outerEnvelopeUvScale) * 256);
    expect(envData[(flatEdgeY * 256 + 128) * 4]).toBeGreaterThan(175);

    // 6. Per-material shader alpha contracts & surface roughness/metalness calibration
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    expect(mats.singularityCoreEmissiveMat.roughness).toBeCloseTo(0.54, 4);
    expect(mats.singularityCoreEmissiveMat.metalness).toBeCloseTo(0.08, 4);

    mats.applyGraphicsConfig(GRAPHICS_PRESETS.Balanced, null);
    const bodyStub = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {},
    } as any;
    mats.singularityCoreEmissiveMat.onBeforeCompile(bodyStub, {} as any);
    expect(bodyStub.fragmentShader).toContain('diffuseColor.a = opacity;');
    expect(bodyStub.fragmentShader).toContain('float rhoTri = clamp(');
    expect(bodyStub.fragmentShader).not.toContain('length(vArcCoreLocal) * 0.84');

    const envStub = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {},
    } as any;
    mats.plasmaOuterEnvelopeMat.onBeforeCompile(envStub, {} as any);
    expect(envStub.fragmentShader).toContain('diffuseColor.a = opacity * clamp(0.65 + 0.35 * arcEnvMask, 0.0, 1.0);');

    const vortexStub = {
      vertexShader: THREE.ShaderLib.standard.vertexShader,
      fragmentShader: THREE.ShaderLib.standard.fragmentShader,
      uniforms: {},
    } as any;
    mats.plasmaVortexMat.onBeforeCompile(vortexStub, {} as any);
    expect(vortexStub.fragmentShader).toContain('diffuseColor.a = opacity * clamp(0.32 + 0.68 * arcFilamentStep, 0.0, 1.0);');

    mats.dispose();
    registry.disposeAll();
  });

  it('7. ARC-059: separates Eco and Balanced/Cinematic hot-core calibration, prevents double thermal darkening, and enforces local A/R/C glyph contrast', () => {
    // 1. Eco vs Balanced/Cinematic Hot-Core Calibration within immutable r = 0.145 geometry
    expect(CORE_PLASMA_SHADER_CONFIG.cacheVersion).toBe('v5');
    expect(CORE_PLASMA_SHADER_CONFIG.hotCoreGain.balanced).toBeCloseTo(0.94, 4);
    expect(CORE_PLASMA_SHADER_CONFIG.hotCoreGain.cinematic).toBeCloseTo(1.06, 4);
    expect(CORE_PLASMA_SHADER_CONFIG.hotCoreGain.balanced).toBeLessThan(
      CORE_PLASMA_SHADER_CONFIG.hotCoreGain.cinematic
    );
    expect(CORE_PLASMA_SHADER_CONFIG.hotCoreGain.cinematic).toBeLessThan(1.45);

    // Eco mechanism: createHotCoreTexture(256) compacts visible luminous footprint inside r = 0.145
    const hotTex = createHotCoreTexture(256);
    const hotData = (hotTex.image as any).__imageData as Uint8ClampedArray;
    // Center peak (128, 128) retains alpha === 255
    expect(hotData[(128 * 256 + 128) * 4 + 3]).toBe(255);
    // Mid-radius (effR = 0.45 along +X: x = 128 + round(0.45 * 128) = 186, y = 128) has reduced alpha (< 135)
    const midHotIdx = (128 * 256 + 186) * 4;
    expect(hotData[midHotIdx + 3]).toBeLessThan(135);
    expect(hotData[midHotIdx + 3]).toBeGreaterThan(70);
    // Reaches zero alpha by effR >= 0.84 (x = 128 + round(0.86 * 128) = 238, y = 128) and corners
    expect(hotData[(128 * 256 + 238) * 4 + 3]).toBe(0);
    expect(hotData[3]).toBe(0);

    // Procedural mechanism: Balanced & Cinematic apply per-tier uHotGain via mix(0.76, uHotGain, ...), while Eco uses NOOP
    const registry = new ReactorTextureRegistry();
    const bundle = registry.getBootstrapBundle(4, true);
    const mats = createReactorMaterials('red', bundle);
    expect(mats.singularityPointMat.opacity).toBeCloseTo(0.86, 4);

    mats.applyGraphicsConfig(GRAPHICS_PRESETS.Eco, null);
    const ecoHotStub = {
      vertexShader: THREE.ShaderLib.basic.vertexShader,
      fragmentShader: THREE.ShaderLib.basic.fragmentShader,
      uniforms: {},
    } as any;
    mats.singularityPointMat.onBeforeCompile(ecoHotStub, {} as any);
    expect(ecoHotStub.fragmentShader).toBe(THREE.ShaderLib.basic.fragmentShader);

    for (const [preset, expectedGain] of [
      [GRAPHICS_PRESETS.Balanced, 0.94],
      [GRAPHICS_PRESETS.Cinematic, 1.06],
    ] as const) {
      mats.applyGraphicsConfig(preset, null);
      const procHotStub = {
        vertexShader: THREE.ShaderLib.basic.vertexShader,
        fragmentShader: THREE.ShaderLib.basic.fragmentShader,
        uniforms: {},
      } as any;
      mats.singularityPointMat.onBeforeCompile(procHotStub, {} as any);
      expect(procHotStub.fragmentShader).toContain('mix(0.76, uHotGain, smoothstep(0.22, 0.88, arcHotLuma))');
      expect(procHotStub.uniforms.uHotGain.value).toBeCloseTo(expectedGain, 4);
    }

    // 2. Coupled 3-Zone Thermal Separation (Deterministic Local-Space -> Shader UV -> CanvasTexture Sampling)
    clearStaticTextureCache();
    const texSize = 256;
    const thermalTex = createCoreThermalTexture(texSize);
    expect(thermalTex.flipY).toBe(true);
    const thermalData = (thermalTex.image as any).__imageData as Uint8ClampedArray;
    const crimsonHue: [number, number, number] = [1.0, 0.013, 0.027];

    const sampleThermalAtLocalPoint = (localX: number, localY: number) => {
      const rhoTri = evaluateTriangularCoreRadius(localX, localY);
      const u = Math.max(0.01, Math.min(0.99, 0.5 + localX * 0.46));
      const v = Math.max(0.01, Math.min(0.99, 0.5 + localY * 0.46));
      const normY = thermalTex.flipY ? 1.0 - v : v;
      const px = Math.min(texSize - 1, Math.max(0, Math.floor(u * texSize)));
      const py = Math.min(texSize - 1, Math.max(0, Math.floor(normY * texSize)));
      const idx = (py * texSize + px) * 4;
      const r = thermalData[idx];
      const g = thermalData[idx + 1];
      const b = thermalData[idx + 2];
      const mapHeat = Math.max(
        0,
        Math.min(1, (r / 255) * 0.36 + (g / 255) * 0.44 + (b / 255) * 0.20)
      );
      const coupledHeat = evaluateCoreThermalHeat(rhoTri, mapHeat, 0.46, 1.0);
      const rampRgb = evaluateThermalRampRgb(coupledHeat, crimsonHue);
      return { localX, localY, rhoTri, u, v, px, py, r, g, b, mapHeat, coupledHeat, rampRgb };
    };

    const centerSample = sampleThermalAtLocalPoint(0, 0);
    const edgeMidpointSamples = [
      sampleThermalAtLocalPoint(0, 0.5),
      sampleThermalAtLocalPoint(0.4330127, -0.25),
      sampleThermalAtLocalPoint(-0.4330127, -0.25),
    ];
    const vertexSamples = [
      sampleThermalAtLocalPoint(0, -1),
      sampleThermalAtLocalPoint(0.8660254, 0.5),
      sampleThermalAtLocalPoint(-0.8660254, 0.5),
    ];

    // Center (0, 0): warm ivory (moderated blue <= 190, not pure-white 230) and strong coupled core heat
    expect(centerSample.rhoTri).toBeCloseTo(0.0, 5);
    expect(centerSample.r).toBe(255);
    expect(centerSample.b).toBeLessThanOrEqual(190);
    expect(centerSample.mapHeat).toBeGreaterThan(0.88);
    expect(centerSample.coupledHeat).toBeGreaterThan(0.88);

    // Three edge midpoints: rhoTri === 1.0 on triangular perimeter; UV at radial 0.5 samples saturated red/orange transition band
    for (const edgeSample of edgeMidpointSamples) {
      expect(edgeSample.rhoTri).toBeCloseTo(1.0, 5);
      expect(edgeSample.r).toBeGreaterThanOrEqual(245);
      expect(edgeSample.g).toBeGreaterThanOrEqual(100);
      expect(edgeSample.b).toBeLessThanOrEqual(75);
      expect(edgeSample.mapHeat).toBeGreaterThanOrEqual(0.55);
      expect(edgeSample.mapHeat).toBeLessThanOrEqual(0.70);
      expect(edgeSample.coupledHeat).toBeGreaterThanOrEqual(0.21);
      expect(edgeSample.coupledHeat).toBeLessThanOrEqual(0.25);
      expect(edgeSample.coupledHeat).toBeLessThan(centerSample.coupledHeat);

      const transitionRamp = evaluateThermalRampRgb(edgeSample.mapHeat, crimsonHue);
      expect(transitionRamp[0]).toBeGreaterThan(0.95);
      expect(transitionRamp[0] / Math.max(0.01, transitionRamp[2])).toBeGreaterThan(6.5);
      expect(edgeSample.rampRgb[0] / Math.max(0.01, edgeSample.rampRgb[2])).toBeGreaterThan(6.5);
    }

    // Three vertices: rhoTri === 1.0 at triangle corners; UV at radial 1.0 samples dark crimson outer boundary
    for (const vertexSample of vertexSamples) {
      expect(vertexSample.rhoTri).toBeCloseTo(1.0, 5);
      expect(vertexSample.r).toBeLessThan(145);
      expect(vertexSample.g).toBeLessThan(20);
      expect(vertexSample.b).toBeLessThan(20);
      expect(vertexSample.mapHeat).toBeLessThan(0.06);
      expect(vertexSample.coupledHeat).toBeLessThan(0.12);
      for (const edgeSample of edgeMidpointSamples) {
        expect(vertexSample.coupledHeat).toBeLessThan(edgeSample.coupledHeat);
      }
    }

    // 3. ARC-094 / ARC-095: Custom Industrial Closed Vector A.R.C. Wordmark in ARC-093 Recessed Crown Channel (1024x320 / 1.16x0.3625, 16:5)
    // Note: This analytical test validates recorded Canvas closed-polygon paths, evenodd counters, perpendicular stroke mass,
    // 3D mounting/clearances, camera visibility, and PBR material model; live GPU Bloom/ACES pixels require Windows GPU review.
    clearStaticTextureCache();
    const logoTex1024 = createArcCenterLogoTexture();
    const logoCanvas1024 = (globalThis as any).__arcLastCanvas;
    expect(logoTex1024).toBeInstanceOf(THREE.DataTexture);
    expect((logoTex1024.image as any).width).toBe(1024);
    expect((logoTex1024.image as any).height).toBe(320);
    expect(logoCanvas1024.width).toBe(1024);
    expect(logoCanvas1024.height).toBe(320);
    expect(logoCanvas1024.width / logoCanvas1024.height).toBeCloseTo(16 / 5, 5);
    expect(logoTex1024.colorSpace).toBe(THREE.SRGBColorSpace);
    expect(logoTex1024.generateMipmaps).toBe(true);
    expect(logoTex1024.anisotropy).toBe(16);
    expect(logoTex1024.minFilter).toBe(THREE.LinearMipmapLinearFilter);
    expect(logoTex1024.magFilter).toBe(THREE.LinearFilter);
    expect(logoTex1024.premultiplyAlpha).toBe(false);
    // Same size returns cached instance
    expect(createArcCenterLogoTexture(1024)).toBe(logoTex1024);
    let disposed1024 = 0;
    const origDispose1024 = logoTex1024.dispose.bind(logoTex1024);
    logoTex1024.dispose = () => {
      disposed1024++;
      origDispose1024();
    };
    // Requesting a different size disposes previous cached texture and creates a new 2048x640 texture
    const logoTex2048 = createArcCenterLogoTexture(2048);
    const logoCanvas2048 = (globalThis as any).__arcLastCanvas;
    expect(disposed1024).toBe(1);
    expect(logoTex2048).not.toBe(logoTex1024);
    expect(logoTex2048).toBeInstanceOf(THREE.DataTexture);
    expect((logoTex2048.image as any).width).toBe(2048);
    expect((logoTex2048.image as any).height).toBe(640);
    expect(logoCanvas2048.width).toBe(2048);
    expect(logoCanvas2048.height).toBe(640);
    expect(logoCanvas2048.width / logoCanvas2048.height).toBeCloseTo(16 / 5, 5);

    type Pt2 = { x: number; y: number };
    type BBox2 = { minX: number; maxX: number; minY: number; maxY: number };
    const mergeBBox = (a: BBox2, b: BBox2): BBox2 => ({
      minX: Math.min(a.minX, b.minX),
      maxX: Math.max(a.maxX, b.maxX),
      minY: Math.min(a.minY, b.minY),
      maxY: Math.max(a.maxY, b.maxY),
    });

    // Strictly parses recorded Canvas path commands into closed polygonal subpaths (rejects missing closePath or arc calls)
    const parseClosedSubpaths = (commands: RecordedPathCmd[]): Pt2[][] => {
      const contours: Pt2[][] = [];
      let current: Pt2[] | null = null;
      for (const cmd of commands) {
        if (cmd.type === 'moveTo') {
          expect(current, 'previous subpath must be closed via closePath()').toBeNull();
          current = [{ x: cmd.x, y: cmd.y }];
        } else if (cmd.type === 'lineTo') {
          expect(current, 'lineTo must follow moveTo').not.toBeNull();
          current!.push({ x: cmd.x, y: cmd.y });
        } else if (cmd.type === 'closePath') {
          expect(current, 'closePath must close an open subpath').not.toBeNull();
          expect(current!.length, 'closed polygon requires >= 3 vertices').toBeGreaterThanOrEqual(3);
          contours.push(current!);
          current = null;
        } else {
          throw new Error(`Unexpected Canvas path command in closed vector silhouette: ${cmd.type}`);
        }
      }
      expect(current, 'unclosed trailing subpath detected').toBeNull();
      return contours;
    };

    const polygonSignedArea = (pts: Pt2[]): number => {
      let sum = 0;
      for (let i = 0; i < pts.length; i++) {
        const a = pts[i];
        const b = pts[(i + 1) % pts.length];
        sum += a.x * b.y - b.x * a.y;
      }
      return 0.5 * sum;
    };

    const pointInPolygon = (pt: Pt2, pts: Pt2[]): boolean => {
      let inside = false;
      for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
        const xi = pts[i].x;
        const yi = pts[i].y;
        const xj = pts[j].x;
        const yj = pts[j].y;
        const intersects = (yi > pt.y) !== (yj > pt.y) && pt.x < ((xj - xi) * (pt.y - yi)) / (yj - yi) + xi;
        if (intersects) inside = !inside;
      }
      return inside;
    };

    const pointInCompoundEvenOdd = (pt: Pt2, contours: Pt2[][]): boolean => {
      let parity = false;
      for (const c of contours) {
        if (pointInPolygon(pt, c)) parity = !parity;
      }
      return parity;
    };

    const segmentsIntersect = (a1: Pt2, a2: Pt2, b1: Pt2, b2: Pt2): boolean => {
      const eps = 1e-7;
      const orient = (p: Pt2, q: Pt2, r: Pt2) => (q.x - p.x) * (r.y - p.y) - (q.y - p.y) * (r.x - p.x);
      const onSeg = (p: Pt2, q: Pt2, r: Pt2) =>
        Math.min(p.x, r.x) - eps <= q.x &&
        q.x <= Math.max(p.x, r.x) + eps &&
        Math.min(p.y, r.y) - eps <= q.y &&
        q.y <= Math.max(p.y, r.y) + eps;
      const o1 = orient(a1, a2, b1);
      const o2 = orient(a1, a2, b2);
      const o3 = orient(b1, b2, a1);
      const o4 = orient(b1, b2, a2);
      if (((o1 > eps && o2 < -eps) || (o1 < -eps && o2 > eps)) && ((o3 > eps && o4 < -eps) || (o3 < -eps && o4 > eps))) {
        return true;
      }
      if (Math.abs(o1) <= eps && onSeg(a1, b1, a2)) return true;
      if (Math.abs(o2) <= eps && onSeg(a1, b2, a2)) return true;
      if (Math.abs(o3) <= eps && onSeg(b1, a1, b2)) return true;
      if (Math.abs(o4) <= eps && onSeg(b1, a2, b2)) return true;
      return false;
    };

    const hasPolygonSelfIntersection = (pts: Pt2[]): boolean => {
      const n = pts.length;
      for (let i = 0; i < n; i++) {
        const a1 = pts[i];
        const a2 = pts[(i + 1) % n];
        for (let j = i + 2; j < n; j++) {
          if (i === 0 && j === n - 1) continue; // adjacent wrap-around edge
          const b1 = pts[j];
          const b2 = pts[(j + 1) % n];
          if (segmentsIntersect(a1, a2, b1, b2)) return true;
        }
      }
      return false;
    };

    const contoursHaveEdgeIntersection = (c1: Pt2[], c2: Pt2[]): boolean => {
      for (let i = 0; i < c1.length; i++) {
        const a1 = c1[i];
        const a2 = c1[(i + 1) % c1.length];
        for (let j = 0; j < c2.length; j++) {
          const b1 = c2[j];
          const b2 = c2[(j + 1) % c2.length];
          if (segmentsIntersect(a1, a2, b1, b2)) return true;
        }
      }
      return false;
    };

    const computePolygonBBox = (pts: Pt2[]): BBox2 => {
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      for (const p of pts) {
        if (p.x < minX) minX = p.x;
        if (p.x > maxX) maxX = p.x;
        if (p.y < minY) minY = p.y;
        if (p.y > maxY) maxY = p.y;
      }
      return { minX, maxX, minY, maxY };
    };

    const computeContoursBBox = (contours: Pt2[][]): BBox2 =>
      contours.reduce(
        (acc, c) => mergeBBox(acc, computePolygonBBox(c)),
        { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity }
      );

    // Exact closed-polygon miter stroke bounding box including closing edges and every vertex join
    const computeClosedStrokeBBox = (stroke: {
      lineWidth: number;
      lineJoin: string;
      miterLimit: number;
      commands: RecordedPathCmd[];
    }): BBox2 => {
      const contours = parseClosedSubpaths(stroke.commands);
      const hw = stroke.lineWidth * 0.5;
      let minX = Infinity;
      let maxX = -Infinity;
      let minY = Infinity;
      let maxY = -Infinity;
      const includePt = (x: number, y: number) => {
        if (x < minX) minX = x;
        if (x > maxX) maxX = x;
        if (y < minY) minY = y;
        if (y > maxY) maxY = y;
      };
      for (const pts of contours) {
        const n = pts.length;
        const edgeDirs: Pt2[] = [];
        for (let i = 0; i < n; i++) {
          const p0 = pts[i];
          const p1 = pts[(i + 1) % n];
          const dx = p1.x - p0.x;
          const dy = p1.y - p0.y;
          const len = Math.hypot(dx, dy);
          const u = { x: dx / len, y: dy / len };
          edgeDirs.push(u);
          const nx = -u.y * hw;
          const ny = u.x * hw;
          includePt(p0.x + nx, p0.y + ny);
          includePt(p0.x - nx, p0.y - ny);
          includePt(p1.x + nx, p1.y + ny);
          includePt(p1.x - nx, p1.y - ny);
        }
        if (stroke.lineJoin === 'miter') {
          for (let i = 0; i < n; i++) {
            const u1 = edgeDirs[(i - 1 + n) % n];
            const u2 = edgeDirs[i];
            const cross = u1.x * u2.y - u1.y * u2.x;
            if (Math.abs(cross) <= 1e-6) continue;
            const out1 = cross > 0 ? { x: u1.y, y: -u1.x } : { x: -u1.y, y: u1.x };
            const out2 = cross > 0 ? { x: u2.y, y: -u2.x } : { x: -u2.y, y: u2.x };
            const bx = out1.x + out2.x;
            const by = out1.y + out2.y;
            const bLen = Math.hypot(bx, by);
            if (bLen <= 1e-6) continue;
            const mx = bx / bLen;
            const my = by / bLen;
            const cosAlpha = out1.x * mx + out1.y * my;
            if (cosAlpha > 1e-6 && 1 / cosAlpha <= stroke.miterLimit) {
              const miterDist = hw / cosAlpha;
              includePt(pts[i].x + mx * miterDist, pts[i].y + my * miterDist);
            }
          }
        }
      }
      return { minX, maxX, minY, maxY };
    };

    const pointToLineDistance = (pt: Pt2, a: Pt2, b: Pt2): number => {
      const dx = b.x - a.x;
      const dy = b.y - a.y;
      return Math.abs(dx * (a.y - pt.y) - dy * (a.x - pt.x)) / Math.hypot(dx, dy);
    };

    const segmentPerpendicularDistance = (a0: Pt2, a1: Pt2, b0: Pt2, b1: Pt2): number => {
      const uaLen = Math.hypot(a1.x - a0.x, a1.y - a0.y);
      const ubLen = Math.hypot(b1.x - b0.x, b1.y - b0.y);
      const crossNorm = Math.abs(((a1.x - a0.x) * (b1.y - b0.y) - (a1.y - a0.y) * (b1.x - b0.x)) / (uaLen * ubLen));
      expect(crossNorm, 'measured opposing wall edges must be parallel').toBeLessThan(0.01);
      return 0.5 * (pointToLineDistance(a0, b0, b1) + pointToLineDistance(a1, b0, b1));
    };

    const verifyWordmarkCanvas = (logoCanvas: any, expectedWidth: number, expectedHeight: number) => {
      const scale = expectedWidth / 1024;
      expect(logoCanvas.width).toBe(expectedWidth);
      expect(logoCanvas.height).toBe(expectedHeight);

      // 100% transparent backdrop: zero radial gradients, zero fillRects, zero arcs, zero font calls
      expect(logoCanvas.__radialGradients.length).toBe(0);
      expect(logoCanvas.__linearGradients.length).toBe(1);
      expect(logoCanvas.__linearGradients[0].stops.length).toBe(4);
      for (const stop of logoCanvas.__linearGradients[0].stops) {
        const m = stop.color.match(/rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)/);
        expect(m).toBeTruthy();
        expect(Number(m![1])).toBeLessThanOrEqual(222);
        expect(Number(m![2])).toBeLessThanOrEqual(222);
        expect(Number(m![3])).toBeLessThanOrEqual(222);
        expect(Number(m![4])).toBeCloseTo(0.92, 3);
      }
      expect(logoCanvas.__fillRects.length).toBe(0);
      expect(logoCanvas.__arcs.length).toBe(0);
      expect(logoCanvas.__fontCalls.length).toBe(0);

      // Exact ARC-094 operation counts: 18 fills (3 layers x 6 elements) + 6 unclipped Layer 1 groove strokes
      // + ARC-096 Layer 4 clipped dual-scale brushed grain (11 macro + 34 micro) & 32 scratches (64 strokes) = 109 clipped strokes
      expect(logoCanvas.__fills.length).toBe(18);
      const unclippedStrokes = logoCanvas.__strokes.filter((s: any) => s.clipDepth === 0);
      const clippedStrokes = logoCanvas.__strokes.filter((s: any) => s.clipDepth >= 1);
      expect(unclippedStrokes.length).toBe(6);
      expect(logoCanvas.__clips.length).toBe(1);
      expect(logoCanvas.__clips[0].fillRule).toBe('evenodd');
      expect(clippedStrokes.length).toBe(109);

      const expectedLayers = [
        { name: 'groove', style: 'rgba(4, 6, 9, 0.94)', yOffset: -3.5 * scale },
        { name: 'catchlight', style: 'rgba(214, 222, 234, 0.62)', yOffset: 3.0 * scale },
        { name: 'face', style: 'linear-grad', yOffset: 0 },
      ] as const;

      const expectedElementSpecs = [
        { label: 'A', contourCounts: [8, 4] },
        { label: 'dot1', contourCounts: [8] },
        { label: 'R', contourCounts: [11, 6] },
        { label: 'dot2', contourCounts: [8] },
        { label: 'C', contourCounts: [20] },
        { label: 'dot3', contourCounts: [8] },
      ] as const;

      let overallBox: BBox2 = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
      let faceOverallBox: BBox2 = { minX: Infinity, maxX: -Infinity, minY: Infinity, maxY: -Infinity };
      const faceContoursByElement: Pt2[][][] = [];
      const grooveBoxesByElement: BBox2[] = [];

      // Verify all 3 layers in strict order: groove (0..5) -> catchlight (6..11) -> face (12..17)
      expectedLayers.forEach((layer, layerIdx) => {
        const layerFills = logoCanvas.__fills.slice(layerIdx * 6, (layerIdx + 1) * 6);
        expect(layerFills.length, `${layer.name} fill count`).toBe(6);

        layerFills.forEach((fillRec: any, elIdx: number) => {
          const spec = expectedElementSpecs[elIdx];
          if (layer.style === 'linear-grad') {
            expect(fillRec.fillStyle?.__isLinearGrad, `${layer.name} ${spec.label} linear gradient`).toBe(true);
          } else {
            expect(fillRec.fillStyle, `${layer.name} ${spec.label} fillStyle`).toBe(layer.style);
          }
          expect(fillRec.fillRule, `${layer.name} ${spec.label} fillRule`).toBe('evenodd');

          const contours = parseClosedSubpaths(fillRec.commands);
          expect(
            contours.map((c) => c.length),
            `${layer.name} ${spec.label} contour vertex counts`
          ).toEqual([...spec.contourCounts]);

          // Geometric validity: no zero-length edges, non-zero area, no self-intersections
          for (const contour of contours) {
            expect(Math.abs(polygonSignedArea(contour)), `${layer.name} ${spec.label} non-zero area`).toBeGreaterThan(100 * scale * scale);
            for (let i = 0; i < contour.length; i++) {
              const p0 = contour[i];
              const p1 = contour[(i + 1) % contour.length];
              expect(Math.hypot(p1.x - p0.x, p1.y - p0.y), `${layer.name} ${spec.label} non-zero edge`).toBeGreaterThan(1 * scale);
            }
            expect(hasPolygonSelfIntersection(contour), `${layer.name} ${spec.label} no self-intersection`).toBe(false);
          }

          // For compound glyphs (A and R), inner hole must be strictly inside outer contour with zero edge intersections
          if (contours.length === 2) {
            const [outer, hole] = contours;
            expect(contoursHaveEdgeIntersection(outer, hole), `${layer.name} ${spec.label} outer/hole edge disjoint`).toBe(false);
            for (const pt of hole) {
              expect(pointInPolygon(pt, outer), `${layer.name} ${spec.label} hole vertex strictly inside outer`).toBe(true);
            }
          }

          const fillBox = computeContoursBBox(contours);
          overallBox = mergeBBox(overallBox, fillBox);

          if (layerIdx === 0) {
            // Groove layer also emits one stroke per element with exact miter outline config
            const strokeRec = logoCanvas.__strokes[elIdx];
            expect(strokeRec.strokeStyle).toBe('rgba(4, 6, 9, 0.94)');
            expect(strokeRec.lineWidth).toBeCloseTo(7.0 * scale, 5);
            expect(strokeRec.lineCap).toBe('butt');
            expect(strokeRec.lineJoin).toBe('miter');
            expect(strokeRec.miterLimit).toBe(4);
            expect(strokeRec.commands).toEqual(fillRec.commands);
            const grooveStrokeBox = computeClosedStrokeBBox(strokeRec);
            grooveBoxesByElement.push(grooveStrokeBox);
            overallBox = mergeBBox(overallBox, grooveStrokeBox);
          } else if (layerIdx === 2) {
            faceContoursByElement.push(contours);
            faceOverallBox = mergeBBox(faceOverallBox, fillBox);
          }
        });
      });

      // Verify exact Y-offset alignment across layers (Layer 1 = Face - 3.5*scale, Layer 2 = Face + 3.0*scale)
      for (let elIdx = 0; elIdx < 6; elIdx++) {
        const grooveContours = parseClosedSubpaths(logoCanvas.__fills[elIdx].commands);
        const catchContours = parseClosedSubpaths(logoCanvas.__fills[6 + elIdx].commands);
        const faceContours = faceContoursByElement[elIdx];
        for (let ci = 0; ci < faceContours.length; ci++) {
          for (let vi = 0; vi < faceContours[ci].length; vi++) {
            expect(grooveContours[ci][vi].x).toBeCloseTo(faceContours[ci][vi].x, 5);
            expect(grooveContours[ci][vi].y - faceContours[ci][vi].y).toBeCloseTo(-3.5 * scale, 5);
            expect(catchContours[ci][vi].x).toBeCloseTo(faceContours[ci][vi].x, 5);
            expect(catchContours[ci][vi].y - faceContours[ci][vi].y).toBeCloseTo(3.0 * scale, 5);
          }
        }
      }

      const [aContours, dot1Contours, rContours, dot2Contours, cContours, dot3Contours] = faceContoursByElement;
      const [aOuter, aHole] = aContours;
      const [rOuter, rHole] = rContours;
      const [cOuter] = cContours;

      // Exact face bounds, uniform 240px cap height, Y=282 baseline, X=512 horizontal centering
      const aBox = computeContoursBBox(aContours);
      const dot1Box = computeContoursBBox(dot1Contours);
      const rBox = computeContoursBBox(rContours);
      const dot2Box = computeContoursBBox(dot2Contours);
      const cBox = computeContoursBBox(cContours);
      const dot3Box = computeContoursBBox(dot3Contours);

      for (const letterBox of [aBox, rBox, cBox]) {
        expect(letterBox.minY).toBeCloseTo(42 * scale, 4);
        expect(letterBox.maxY).toBeCloseTo(282 * scale, 4);
        expect(letterBox.maxY - letterBox.minY).toBeCloseTo(240 * scale, 4);
      }
      expect(aBox.minX).toBeCloseTo(98 * scale, 4);
      expect(aBox.maxX).toBeCloseTo(302 * scale, 4);
      expect(dot1Box.minX).toBeCloseTo(328 * scale, 4);
      expect(dot1Box.maxX).toBeCloseTo(362 * scale, 4);
      expect(rBox.minX).toBeCloseTo(398 * scale, 4);
      expect(rBox.maxX).toBeCloseTo(584 * scale, 4);
      expect(dot2Box.minX).toBeCloseTo(610 * scale, 4);
      expect(dot2Box.maxX).toBeCloseTo(644 * scale, 4);
      expect(cBox.minX).toBeCloseTo(680 * scale, 4);
      expect(cBox.maxX).toBeCloseTo(866 * scale, 4);
      expect(dot3Box.minX).toBeCloseTo(892 * scale, 4);
      expect(dot3Box.maxX).toBeCloseTo(926 * scale, 4);
      expect(0.5 * (faceOverallBox.minX + faceOverallBox.maxX)).toBeCloseTo(512 * scale, 4);

      // Measure actual perpendicular stroke thicknesses from recorded polygon edges (all principal members in [31.0, 34.5] * scale)
      const assertPrincipalThickness = (val: number, expectedPx: number, label: string) => {
        expect(val, `${label} expected`).toBeCloseTo(expectedPx * scale, 1);
        expect(val, `${label} min bound`).toBeGreaterThanOrEqual(31.0 * scale - 1e-4);
        expect(val, `${label} max bound`).toBeLessThanOrEqual(34.5 * scale + 1e-4);
      };

      // A geometry: clipped 62px apex, perpendicular diagonal legs (~33.56px), crossbar (31px), upper counter (~77.2x113), lower opening
      expect(aOuter[1].x - aOuter[0].x).toBeCloseTo(62 * scale, 4);
      expect(aOuter[0].y).toBeCloseTo(42 * scale, 4);
      expect(aOuter[1].y).toBeCloseTo(42 * scale, 4);
      const aLeftLegThick = segmentPerpendicularDistance(aOuter[7], aOuter[0], aOuter[6], aOuter[5]);
      const aRightLegThick = segmentPerpendicularDistance(aOuter[1], aOuter[2], aOuter[4], aOuter[3]);
      const aTopBarThick = aHole[0].y - aOuter[0].y;
      const aCrossbarThick = aOuter[4].y - aHole[2].y;
      assertPrincipalThickness(aLeftLegThick, 33.56, 'A left leg');
      assertPrincipalThickness(aRightLegThick, 33.56, 'A right leg');
      assertPrincipalThickness(aTopBarThick, 31.0, 'A top bar');
      assertPrincipalThickness(aCrossbarThick, 31.0, 'A crossbar');

      const aHoleBox = computePolygonBBox(aHole);
      expect(aHoleBox.maxX - aHoleBox.minX).toBeCloseTo(77.2 * scale, 1);
      expect(aHoleBox.maxY - aHoleBox.minY).toBeCloseTo(113 * scale, 1);
      expect(aOuter[6].y - aOuter[5].y).toBeCloseTo(65 * scale, 4);
      expect(aOuter[4].x - aOuter[5].x).toBeCloseTo(95.54 * scale, 2);
      expect(aOuter[3].x - aOuter[6].x).toBeCloseTo(134 * scale, 4);
      // Evenodd interior samples for A
      expect(pointInCompoundEvenOdd({ x: 200 * scale, y: 140 * scale }, aContours), 'A upper counter transparent').toBe(false);
      expect(pointInCompoundEvenOdd({ x: 200 * scale, y: 201.5 * scale }, aContours), 'A crossbar filled').toBe(true);
      expect(pointInCompoundEvenOdd({ x: 200 * scale, y: 250 * scale }, aContours), 'A lower opening transparent').toBe(false);

      // R geometry: 34px stem, faceted D-bowl, 33.23px 45-deg chamfers, 33.55px diagonal leg, 110x70 counter, open stem-to-leg
      const rStemThick = rOuter[9].x - rOuter[10].x;
      const rBowlTopThick = rHole[0].y - rOuter[0].y;
      const rBowlMidThick = rOuter[8].y - rHole[5].y;
      const rBowlRightThick = rOuter[2].x - rHole[2].x;
      const rTopChamferThick = segmentPerpendicularDistance(rOuter[1], rOuter[2], rHole[1], rHole[2]);
      const rBotChamferThick = segmentPerpendicularDistance(rOuter[3], rOuter[4], rHole[3], rHole[4]);
      const rDiagLegThick = segmentPerpendicularDistance(rOuter[4], rOuter[5], rOuter[7], rOuter[6]);
      assertPrincipalThickness(rStemThick, 34.0, 'R stem');
      assertPrincipalThickness(rBowlTopThick, 31.0, 'R bowl top');
      assertPrincipalThickness(rBowlMidThick, 31.0, 'R bowl mid');
      assertPrincipalThickness(rBowlRightThick, 34.0, 'R bowl right');
      assertPrincipalThickness(rTopChamferThick, 33.23, 'R top-right chamfer');
      assertPrincipalThickness(rBotChamferThick, 33.23, 'R bottom-right chamfer');
      assertPrincipalThickness(rDiagLegThick, 33.55, 'R diagonal leg');

      const rHoleBox = computePolygonBBox(rHole);
      expect(rHoleBox.maxX - rHoleBox.minX).toBeCloseTo(110 * scale, 4);
      expect(rHoleBox.maxY - rHoleBox.minY).toBeCloseTo(70 * scale, 4);
      expect(rOuter[7].x - rOuter[8].x).toBeCloseTo(74 * scale, 4);
      expect(rOuter[6].x - rOuter[9].x).toBeCloseTo(116 * scale, 4);
      // Evenodd interior samples for R
      expect(pointInCompoundEvenOdd({ x: 480 * scale, y: 108 * scale }, rContours), 'R bowl counter transparent').toBe(false);
      expect(pointInCompoundEvenOdd({ x: 545 * scale, y: 230 * scale }, rContours), 'R diagonal leg filled').toBe(true);
      expect(pointInCompoundEvenOdd({ x: 475 * scale, y: 240 * scale }, rContours), 'R lower opening transparent').toBe(false);

      // C geometry: 20-vertex single concave contour, 34px spine & terminals, 31px arms, 33.23px 45-deg chamfers, 112px open mouth
      const cSpineThick = cOuter[8].x - cOuter[19].x;
      const cTopArmThick = cOuter[7].y - cOuter[0].y;
      const cBotArmThick = cOuter[17].y - cOuter[10].y;
      const cUpperTermThick = cOuter[3].x - cOuter[4].x;
      const cLowerTermThick = cOuter[14].x - cOuter[13].x;
      const cTopLeftChamfer = segmentPerpendicularDistance(cOuter[19], cOuter[0], cOuter[8], cOuter[7]);
      const cTopRightChamfer = segmentPerpendicularDistance(cOuter[1], cOuter[2], cOuter[6], cOuter[5]);
      const cBotRightChamfer = segmentPerpendicularDistance(cOuter[15], cOuter[16], cOuter[12], cOuter[11]);
      const cBotLeftChamfer = segmentPerpendicularDistance(cOuter[17], cOuter[18], cOuter[10], cOuter[9]);
      assertPrincipalThickness(cSpineThick, 34.0, 'C spine');
      assertPrincipalThickness(cTopArmThick, 31.0, 'C top arm');
      assertPrincipalThickness(cBotArmThick, 31.0, 'C bottom arm');
      assertPrincipalThickness(cUpperTermThick, 34.0, 'C upper terminal');
      assertPrincipalThickness(cLowerTermThick, 34.0, 'C lower terminal');
      assertPrincipalThickness(cTopLeftChamfer, 33.23, 'C top-left chamfer');
      assertPrincipalThickness(cTopRightChamfer, 33.23, 'C top-right chamfer');
      assertPrincipalThickness(cBotRightChamfer, 33.23, 'C bottom-right chamfer');
      assertPrincipalThickness(cBotLeftChamfer, 33.23, 'C bottom-left chamfer');

      // Right-side mouth opening (Y=106 -> Y=218 = 112px) and inner cavity
      expect(cOuter[14].y - cOuter[3].y).toBeCloseTo(112 * scale, 4);
      expect(cOuter[13].y - cOuter[4].y).toBeCloseTo(112 * scale, 4);
      expect(cOuter[5].x - cOuter[8].x).toBeCloseTo(118 * scale, 4);
      expect(cOuter[10].y - cOuter[7].y).toBeCloseTo(178 * scale, 4);
      // Evenodd interior samples for C
      expect(pointInCompoundEvenOdd({ x: 773 * scale, y: 162 * scale }, cContours), 'C cavity center transparent').toBe(false);
      expect(pointInCompoundEvenOdd({ x: 850 * scale, y: 162 * scale }, cContours), 'C mouth opening transparent').toBe(false);
      expect(pointInCompoundEvenOdd({ x: 775 * scale, y: 57.5 * scale }, cContours), 'C upper arm filled').toBe(true);
      expect(pointInCompoundEvenOdd({ x: 775 * scale, y: 266.5 * scale }, cContours), 'C lower arm filled').toBe(true);

      // Three machined octagonal dot separators (34x34, 8px 45-deg chamfers, Y=248..282 baseline aligned)
      const dotBoxes = [dot1Box, dot2Box, dot3Box];
      const dotContoursList = [dot1Contours[0], dot2Contours[0], dot3Contours[0]];
      const dotExpectedXs = [328, 610, 892];
      dotContoursList.forEach((dotPts, idx) => {
        const dBox = dotBoxes[idx];
        const x0 = dotExpectedXs[idx] * scale;
        expect(dBox.maxX - dBox.minX).toBeCloseTo(34 * scale, 4);
        expect(dBox.maxY - dBox.minY).toBeCloseTo(34 * scale, 4);
        expect(dBox.minY).toBeCloseTo(248 * scale, 4);
        expect(dBox.maxY).toBeCloseTo(282 * scale, 4);
        // 8px horizontal/vertical chamfer offsets
        expect(dotPts[0].x - x0).toBeCloseTo(8 * scale, 4);
        expect(dotPts[2].y - 248 * scale).toBeCloseTo(8 * scale, 4);
        expect(pointInCompoundEvenOdd({ x: x0 + 17 * scale, y: 265 * scale }, [dotPts]), `dot${idx + 1} center filled`).toBe(true);
      });

      // Face horizontal clearances (26 / 36 / 26 / 36 / 26)
      expect(dot1Box.minX - aBox.maxX).toBeCloseTo(26 * scale, 4);
      expect(rBox.minX - dot1Box.maxX).toBeCloseTo(36 * scale, 4);
      expect(dot2Box.minX - rBox.maxX).toBeCloseTo(26 * scale, 4);
      expect(cBox.minX - dot2Box.maxX).toBeCloseTo(36 * scale, 4);
      expect(dot3Box.minX - cBox.maxX).toBeCloseTo(26 * scale, 4);

      // Groove clearances after actual 7px miter stroke expansion (>= 15 * scale air gap, zero intersections)
      for (let i = 0; i < grooveBoxesByElement.length - 1; i++) {
        const airGap = grooveBoxesByElement[i + 1].minX - grooveBoxesByElement[i].maxX;
        expect(
          airGap,
          `groove air gap ${expectedElementSpecs[i].label} -> ${expectedElementSpecs[i + 1].label}`
        ).toBeGreaterThanOrEqual(15 * scale);
      }

      // Minimum canvas edge margins >= 30 * scale on all four sides (zero clipping)
      expect(overallBox.minX, 'left margin').toBeGreaterThanOrEqual(30 * scale);
      expect(logoCanvas.width - overallBox.maxX, 'right margin').toBeGreaterThanOrEqual(30 * scale);
      expect(overallBox.minY, 'top margin').toBeGreaterThanOrEqual(30 * scale);
      expect(logoCanvas.height - overallBox.maxY, 'bottom margin').toBeGreaterThanOrEqual(30 * scale);

      // ARC-094 overall engraving occupancy: width 80-84% (~81.66%), height 78-82% (~78.13%)
      const occupiedWidthRatio = (overallBox.maxX - overallBox.minX) / logoCanvas.width;
      const occupiedHeightRatio = (overallBox.maxY - overallBox.minY) / logoCanvas.height;
      expect(occupiedWidthRatio, `${expectedWidth}x${expectedHeight} width occupancy`).toBeGreaterThanOrEqual(0.80);
      expect(occupiedWidthRatio, `${expectedWidth}x${expectedHeight} width occupancy`).toBeLessThanOrEqual(0.84);
      expect(occupiedHeightRatio, `${expectedWidth}x${expectedHeight} height occupancy`).toBeGreaterThanOrEqual(0.78);
      expect(occupiedHeightRatio, `${expectedWidth}x${expectedHeight} height occupancy`).toBeLessThanOrEqual(0.82);

      return {
        overallBox,
        faceOverallBox,
        occupiedWidthRatio,
        occupiedHeightRatio,
        faceContoursByElement,
        normalizedLegThickness: aLeftLegThick / expectedWidth,
      };
    };

    const metrics1024 = verifyWordmarkCanvas(logoCanvas1024, 1024, 320);
    const metrics2048 = verifyWordmarkCanvas(logoCanvas2048, 2048, 640);

    // Exact 2x coordinate & normalized metric consistency between 1024x320 and 2048x640 instances
    expect(metrics2048.occupiedWidthRatio).toBeCloseTo(metrics1024.occupiedWidthRatio, 5);
    expect(metrics2048.occupiedHeightRatio).toBeCloseTo(metrics1024.occupiedHeightRatio, 5);
    expect(metrics2048.normalizedLegThickness).toBeCloseTo(metrics1024.normalizedLegThickness, 6);
    expect(metrics2048.overallBox.minX).toBeCloseTo(metrics1024.overallBox.minX * 2, 4);
    expect(metrics2048.overallBox.maxX).toBeCloseTo(metrics1024.overallBox.maxX * 2, 4);
    expect(metrics2048.overallBox.minY).toBeCloseTo(metrics1024.overallBox.minY * 2, 4);
    expect(metrics2048.overallBox.maxY).toBeCloseTo(metrics1024.overallBox.maxY * 2, 4);
    for (let elIdx = 0; elIdx < 6; elIdx++) {
      for (let ci = 0; ci < metrics1024.faceContoursByElement[elIdx].length; ci++) {
        for (let vi = 0; vi < metrics1024.faceContoursByElement[elIdx][ci].length; vi++) {
          expect(metrics2048.faceContoursByElement[elIdx][ci][vi].x).toBeCloseTo(
            metrics1024.faceContoursByElement[elIdx][ci][vi].x * 2,
            4
          );
          expect(metrics2048.faceContoursByElement[elIdx][ci][vi].y).toBeCloseTo(
            metrics1024.faceContoursByElement[elIdx][ci][vi].y * 2,
            4
          );
        }
      }
    }

    // Verify arcCenterLogoMat is non-emissive MeshStandardMaterial with DoubleSide, NormalBlending, and calibrated ARC-096 PBR response
    expect(mats.arcCenterLogoMat).toBeInstanceOf(THREE.MeshStandardMaterial);
    expect(mats.arcCenterLogoMat.side).toBe(THREE.DoubleSide);
    expect(mats.arcCenterLogoMat.blending).toBe(THREE.NormalBlending);
    expect(mats.arcCenterLogoMat.color.getHex()).toBe(0xffffff);
    expect(mats.arcCenterLogoMat.opacity).toBeCloseTo(0.90, 4);
    expect(mats.arcCenterLogoMat.roughness).toBeCloseTo(1.0, 4);
    expect(mats.arcCenterLogoMat.metalness).toBeCloseTo(0.46, 4);
    expect(mats.arcCenterLogoMat.envMapIntensity).toBeCloseTo(0.82, 4);
    expect(mats.arcCenterLogoMat.map).toBeInstanceOf(THREE.DataTexture);
    expect(mats.arcCenterLogoMat.normalMap).toBeInstanceOf(THREE.DataTexture);
    expect(mats.arcCenterLogoMat.roughnessMap).toBeInstanceOf(THREE.DataTexture);
    expect(mats.arcCenterLogoMat.normalScale.x).toBeCloseTo(ARC_LOGO_BASE_NORMAL_SCALE, 4);
    expect(mats.arcCenterLogoMat.normalScale.y).toBeCloseTo(ARC_LOGO_BASE_NORMAL_SCALE, 4);
    expect(mats.arcCenterLogoMat.emissive.getHex()).toBe(0x000000);
    expect(mats.arcCenterLogoMat.emissiveIntensity).toBe(0);
    expect(mats.arcCenterLogoMat.depthWrite).toBe(false);
    expect(mats.arcCenterLogoMat.polygonOffset).toBe(true);
    expect(mats.arcCenterLogoMat.polygonOffsetFactor).toBe(-2);
    expect(mats.arcCenterLogoMat.polygonOffsetUnits).toBe(-2);

    // Verify assembled ARC-093 recessed crown engraving channel, removed nameplate, C-shaped crown bezel, support, clearances & screen-space size
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(DEFAULT_REACTOR_CAMERA.fov, 16 / 9, 0.5, 500);
    camera.position.set(...DEFAULT_REACTOR_CAMERA.position);
    camera.lookAt(...DEFAULT_REACTOR_CAMERA.target);
    const lighting = createReactorLighting(scene, 0xff1e2e);
    const geometry = buildReactorGeometry(scene, mats, lighting, 'high');
    scene.updateMatrixWorld(true);

    const chamberRoot = scene.getObjectByName('arc-central-chamber-root') as THREE.Group;
    const hudMesh = scene.getObjectByName('arc-central-hud-mesh') as THREE.Mesh;
    const hudGroup = scene.getObjectByName('arc-central-letters-logo') as THREE.Group;
    const mergedRingMesh = scene.getObjectByName('arc-merged-chamber-ringFrameMat') as THREE.Mesh;
    const mergedTitaniumMesh = scene.getObjectByName('arc-merged-chamber-brushedTitanium') as THREE.Mesh;
    const mergedAnodizedMesh = scene.getObjectByName('arc-merged-chamber-anodizedBlack') as THREE.Mesh;
    const mergedCopperMesh = scene.getObjectByName('arc-merged-chamber-copperWinding') as THREE.Mesh;
    const glassMesh = scene.getObjectByName('arc-chamber-optic-glass') as THREE.Mesh;
    const edge0TubeMesh = scene.getObjectByName('arc-inner-plasma-tube-0') as THREE.Mesh;

    expect(chamberRoot).toBeTruthy();
    expect(hudMesh).toBeTruthy();
    expect(hudGroup).toBeTruthy();
    expect(mergedRingMesh).toBeTruthy();
    expect(mergedTitaniumMesh).toBeTruthy();
    expect(mergedAnodizedMesh).toBeTruthy();
    expect(mergedCopperMesh).toBeTruthy();
    expect(glassMesh).toBeTruthy();
    expect(edge0TubeMesh).toBeTruthy();

    // 3A. Logo plane dimensions, aspect ratio, local & chamber-root placement
    const hudGeoParams = (hudMesh.geometry as THREE.PlaneGeometry).parameters;
    expect(hudGeoParams.width).toBeCloseTo(1.16, 4);
    expect(hudGeoParams.height).toBeCloseTo(0.3625, 4);
    expect(hudGeoParams.width / hudGeoParams.height).toBeCloseTo(16 / 5, 5);
    expect(hudMesh.position.x).toBeCloseTo(0, 4);
    expect(hudMesh.position.y).toBeCloseTo(1.070, 4);
    expect(hudMesh.position.z).toBeCloseTo(-0.072, 4);
    expect(hudGroup.position.z).toBeCloseTo(0.38, 4);
    expect(hudMesh.renderOrder).toBe(7);

    const invChamber = chamberRoot.matrixWorld.clone().invert();
    const hudWorldPos = new THREE.Vector3();
    hudMesh.getWorldPosition(hudWorldPos);
    const hudChamberPos = hudWorldPos.clone().applyMatrix4(invChamber);
    expect(hudChamberPos.x).toBeCloseTo(0, 4);
    expect(hudChamberPos.y).toBeCloseTo(1.070, 4);
    expect(hudChamberPos.z).toBeCloseTo(0.3080, 4);

    const planeMinX = hudChamberPos.x - hudGeoParams.width * 0.5;
    const planeMaxX = hudChamberPos.x + hudGeoParams.width * 0.5;
    const planeMinY = hudChamberPos.y - hudGeoParams.height * 0.5;
    const planeMaxY = hudChamberPos.y + hudGeoParams.height * 0.5;
    expect(planeMinX).toBeCloseTo(-0.58, 4);
    expect(planeMaxX).toBeCloseTo(0.58, 4);
    expect(planeMinY).toBeCloseTo(0.88875, 5);
    expect(planeMaxY).toBeCloseTo(1.25125, 5);

    // Helper to extract transformed triangles of a mesh in chamberRoot space
    type ChamberTri = {
      a: THREE.Vector3;
      b: THREE.Vector3;
      c: THREE.Vector3;
      normal: THREE.Vector3;
      center: THREE.Vector3;
    };
    const extractChamberTriangles = (mesh: THREE.Mesh): ChamberTri[] => {
      const matToChamber = invChamber.clone().multiply(mesh.matrixWorld);
      const pos = mesh.geometry.getAttribute('position');
      const idx = mesh.geometry.getIndex();
      const triCount = idx ? idx.count / 3 : pos.count / 3;
      const tris: ChamberTri[] = [];
      const ab = new THREE.Vector3();
      const ac = new THREE.Vector3();
      for (let t = 0; t < triCount; t++) {
        const i0 = idx ? idx.getX(t * 3) : t * 3;
        const i1 = idx ? idx.getX(t * 3 + 1) : t * 3 + 1;
        const i2 = idx ? idx.getX(t * 3 + 2) : t * 3 + 2;
        const a = new THREE.Vector3().fromBufferAttribute(pos, i0).applyMatrix4(matToChamber);
        const b = new THREE.Vector3().fromBufferAttribute(pos, i1).applyMatrix4(matToChamber);
        const c = new THREE.Vector3().fromBufferAttribute(pos, i2).applyMatrix4(matToChamber);
        ab.subVectors(b, a);
        ac.subVectors(c, a);
        const normal = new THREE.Vector3().crossVectors(ab, ac);
        if (normal.lengthSq() <= 1e-12) continue;
        normal.normalize();
        const center = new THREE.Vector3().addVectors(a, b).add(c).multiplyScalar(1 / 3);
        tris.push({ a, b, c, normal, center });
      }
      return tris;
    };
    const computeBoxFromTris = (tris: ChamberTri[]): THREE.Box3 => {
      const box = new THREE.Box3();
      for (const tri of tris) {
        box.expandByPoint(tri.a);
        box.expandByPoint(tri.b);
        box.expandByPoint(tri.c);
      }
      return box;
    };

    // 3B. Verify removed ARC-092 crown nameplate and open C-shaped titanium crown bezel
    const ringTris = extractChamberTriangles(mergedRingMesh);
    const removedNameplateTris = ringTris.filter(
      (tri) =>
        Math.abs(tri.center.x) < 0.735 &&
        tri.center.y > 0.84 &&
        tri.center.y < 1.36 &&
        tri.center.z > 0.25
    );
    expect(removedNameplateTris.length).toBe(0);

    const titaniumTris = extractChamberTriangles(mergedTitaniumMesh);
    const crownBezelTris = titaniumTris.filter((tri) => Math.hypot(tri.center.x, tri.center.y) < 2.6);
    expect(crownBezelTris.length).toBeGreaterThan(50);
    const crownBezelBox = computeBoxFromTris(crownBezelTris);
    expect(crownBezelBox.min.x).toBeCloseTo(-2.0905, 2);
    expect(crownBezelBox.max.x).toBeCloseTo(2.0905, 2);
    expect(crownBezelBox.min.y).toBeCloseTo(-2.4139, 2);
    expect(crownBezelBox.max.y).toBeCloseTo(1.2140, 2);
    expect(crownBezelBox.min.z).toBeCloseTo(0.2360, 3);
    expect(crownBezelBox.max.z).toBeCloseTo(0.3840, 3);

    // Central recessed engraving channel must have ZERO titanium front-face triangles
    const centralChannelTitaniumTris = crownBezelTris.filter(
      (tri) =>
        Math.abs(tri.center.x) < 0.82 &&
        tri.center.y > 0.94 &&
        tri.center.y < 1.19 &&
        tri.center.z > 0.35
    );
    expect(centralChannelTitaniumTris.length).toBe(0);

    // Left and right upper crown titanium legs remain intact beyond |x| > 0.83
    const upperLeftTitaniumTris = crownBezelTris.filter(
      (tri) => tri.center.x < -0.83 && tri.center.y > 0.91 && tri.center.z > 0.35
    );
    const upperRightTitaniumTris = crownBezelTris.filter(
      (tri) => tri.center.x > 0.83 && tri.center.y > 0.91 && tri.center.z > 0.35
    );
    expect(upperLeftTitaniumTris.length).toBeGreaterThan(0);
    expect(upperRightTitaniumTris.length).toBeGreaterThan(0);

    // Verify strictly positive-Z front face normals on C-shaped crownBezelMesh (10-vertex polygon cap = 8 flat front tris, zero inverted)
    const crownFrontPosZ = crownBezelTris.filter((tri) => tri.center.z > 0.382 && tri.normal.z > 0.999);
    const crownFrontNegZ = crownBezelTris.filter((tri) => tri.center.z > 0.380 && tri.normal.z < -0.5);
    expect(crownFrontPosZ.length).toBe(8);
    expect(crownFrontNegZ.length).toBe(0);

    // 3C. Deterministic 33x17 (561-point) logo plane support raycast against exposed anodized mainBarrelMesh front face
    const raycaster = new THREE.Raycaster();
    const negZDir = new THREE.Vector3(0, 0, -1).transformDirection(chamberRoot.matrixWorld).normalize();
    const supportCols = 33;
    const supportRows = 17;
    let supportedPoints = 0;
    let unsupportedPoints = 0;
    const planeSampleWorldPoints: THREE.Vector3[] = [];
    const worldToChamberNormal = new THREE.Matrix3().getNormalMatrix(invChamber);
    for (let r = 0; r < supportRows; r++) {
      const v = r / (supportRows - 1);
      const localY = (v - 0.5) * hudGeoParams.height;
      for (let c = 0; c < supportCols; c++) {
        const u = c / (supportCols - 1);
        const localX = (u - 0.5) * hudGeoParams.width;
        const ptWorld = new THREE.Vector3(localX, localY, 0).applyMatrix4(hudMesh.matrixWorld);
        planeSampleWorldPoints.push(ptWorld);
        raycaster.set(ptWorld, negZDir);
        const hits = raycaster.intersectObject(mergedAnodizedMesh, false);
        if (hits.length === 0 || !hits[0].face) {
          unsupportedPoints++;
        } else {
          const hitChamber = hits[0].point.clone().applyMatrix4(invChamber);
          const hitNormalWorld = hits[0].face.normal.clone().transformDirection(mergedAnodizedMesh.matrixWorld);
          const hitNormalChamber = hitNormalWorld.applyMatrix3(worldToChamberNormal).normalize();
          const isFlatMainBarrel =
            Math.abs(hitChamber.z - 0.3040) < 0.001 &&
            hitNormalChamber.z > 0.999 &&
            Math.abs(hits[0].distance - 0.0040) < 0.001;
          if (isFlatMainBarrel) supportedPoints++;
          else unsupportedPoints++;
        }
      }
    }
    expect(planeSampleWorldPoints.length).toBe(561);
    expect(supportedPoints).toBe(561);
    expect(unsupportedPoints).toBe(0);

    // Exact 17x9 (153-point) raycast check: zero titanium bezel geometry overlaps the recessed logo plane footprint
    let channelTitaniumHits = 0;
    for (let r = 0; r < 9; r++) {
      const localY = (r / 8 - 0.5) * hudGeoParams.height;
      for (let c = 0; c < 17; c++) {
        const localX = (c / 16 - 0.5) * hudGeoParams.width;
        const probeFrontWorld = new THREE.Vector3(localX, localY, 0.14).applyMatrix4(hudMesh.matrixWorld);
        raycaster.set(probeFrontWorld, negZDir);
        if (raycaster.intersectObject(mergedTitaniumMesh, false).length > 0) channelTitaniumHits++;
      }
    }
    expect(channelTitaniumHits).toBe(0);

    // 3D. Crown bezel end concealment inside edge0-yoke-L/R & neighbor clearance checks on transformed scene geometry
    const yokeLTris = ringTris.filter(
      (tri) => tri.center.x < -0.735 && tri.center.x > -1.08 && tri.center.y > 0.78 && tri.center.y < 1.47 && tri.center.z > 0.20
    );
    const yokeRTris = ringTris.filter(
      (tri) => tri.center.x > 0.735 && tri.center.x < 1.08 && tri.center.y > 0.78 && tri.center.y < 1.47 && tri.center.z > 0.20
    );
    const clip12Tris = ringTris.filter(
      (tri) => Math.abs(tri.center.x) > 1.12 && Math.abs(tri.center.x) < 1.60 && tri.center.y > 0.55 && tri.center.y < 1.00 && tri.center.z > 0.30
    );
    const copperTris = extractChamberTriangles(mergedCopperMesh);
    const edge0StrapTris = copperTris.filter(
      (tri) => Math.abs(tri.center.x) > 0.80 && Math.abs(tri.center.x) < 1.00 && tri.center.y > 0.85 && tri.center.y < 1.40 && tri.center.z > 0.40
    );
    expect(yokeLTris.length).toBeGreaterThan(20);
    expect(yokeRTris.length).toBeGreaterThan(20);
    expect(clip12Tris.length).toBeGreaterThan(20);
    expect(edge0StrapTris.length).toBeGreaterThan(10);

    const yokeLBox = computeBoxFromTris(yokeLTris);
    const yokeRBox = computeBoxFromTris(yokeRTris);
    const strapRBox = computeBoxFromTris(edge0StrapTris.filter((t) => t.center.x > 0));
    const clipRBox = computeBoxFromTris(clip12Tris.filter((t) => t.center.x > 0));
    const glassBox = computeBoxFromTris(extractChamberTriangles(glassMesh));
    const edge0TubeBox = computeBoxFromTris(extractChamberTriangles(edge0TubeMesh));

    // Verify both C-shaped crown bezel ends (|x| = 0.836..0.884, y = 0.916..1.214, z = 0.236..0.384) terminate inside edge0-yoke-L/R
    expect(yokeLBox.min.y).toBeLessThan(0.916);
    expect(yokeLBox.max.y).toBeGreaterThan(1.214);
    expect(yokeLBox.min.z).toBeLessThan(0.236);
    expect(yokeLBox.max.z).toBeGreaterThan(0.384);
    expect(yokeRBox.min.y).toBeLessThan(0.916);
    expect(yokeRBox.max.y).toBeGreaterThan(1.214);
    expect(yokeRBox.min.z).toBeLessThan(0.236);
    expect(yokeRBox.max.z).toBeGreaterThan(0.384);

    const posXDir = new THREE.Vector3(1, 0, 0).transformDirection(chamberRoot.matrixWorld).normalize();
    const negXDir = new THREE.Vector3(-1, 0, 0).transformDirection(chamberRoot.matrixWorld).normalize();
    for (let s = 0; s <= 12; s++) {
      const ySlice = 0.92 + (s / 12) * (1.21 - 0.92);
      // Right yoke inner and outer walls at bezel front z = 0.38
      const rInnerOrigin = new THREE.Vector3(0, ySlice, 0.38).applyMatrix4(chamberRoot.matrixWorld);
      raycaster.set(rInnerOrigin, posXDir);
      const rInnerHits = raycaster.intersectObject(mergedRingMesh, false);
      expect(rInnerHits.length, `yokeR inner hit at y=${ySlice.toFixed(2)}`).toBeGreaterThan(0);
      const yokeRInnerX = rInnerHits[0].point.clone().applyMatrix4(invChamber).x;
      expect(yokeRInnerX).toBeLessThan(0.78);

      const rOuterOrigin = new THREE.Vector3(1.4, ySlice, 0.38).applyMatrix4(chamberRoot.matrixWorld);
      raycaster.set(rOuterOrigin, negXDir);
      const rOuterHits = raycaster.intersectObject(mergedRingMesh, false);
      expect(rOuterHits.length, `yokeR outer hit at y=${ySlice.toFixed(2)}`).toBeGreaterThan(0);
      const yokeROuterX = rOuterHits[0].point.clone().applyMatrix4(invChamber).x;
      expect(yokeROuterX).toBeGreaterThan(1.02);

      // Left yoke inner and outer walls at bezel front z = 0.38
      const lInnerOrigin = new THREE.Vector3(0, ySlice, 0.38).applyMatrix4(chamberRoot.matrixWorld);
      raycaster.set(lInnerOrigin, negXDir);
      const lInnerHits = raycaster.intersectObject(mergedRingMesh, false);
      expect(lInnerHits.length, `yokeL inner hit at y=${ySlice.toFixed(2)}`).toBeGreaterThan(0);
      const yokeLInnerX = lInnerHits[0].point.clone().applyMatrix4(invChamber).x;
      expect(yokeLInnerX).toBeGreaterThan(-0.78);

      const lOuterOrigin = new THREE.Vector3(-1.4, ySlice, 0.38).applyMatrix4(chamberRoot.matrixWorld);
      raycaster.set(lOuterOrigin, posXDir);
      const lOuterHits = raycaster.intersectObject(mergedRingMesh, false);
      expect(lOuterHits.length, `yokeL outer hit at y=${ySlice.toFixed(2)}`).toBeGreaterThan(0);
      const yokeLOuterX = lOuterHits[0].point.clone().applyMatrix4(invChamber).x;
      expect(yokeLOuterX).toBeLessThan(-1.02);
    }

    // Logo plane clearances to flanking yokes, copper straps, glassWindow, clip-1/2, edge0-tube, plasma, and arc-trench-0
    expect(planeMinX - yokeLBox.max.x).toBeGreaterThanOrEqual(0.15);
    expect(yokeRBox.min.x - planeMaxX).toBeGreaterThanOrEqual(0.15);
    expect(hudChamberPos.z).toBeLessThan(yokeRBox.max.z - 0.15);
    expect(strapRBox.min.x - planeMaxX).toBeGreaterThanOrEqual(0.25);
    expect(planeMinY - glassBox.max.y).toBeGreaterThanOrEqual(0.04);
    expect(clipRBox.min.x - planeMaxX).toBeGreaterThanOrEqual(0.55);
    expect(0.3040 - edge0TubeBox.max.z).toBeGreaterThan(0.001);
    expect(hudChamberPos.z - edge0TubeBox.max.z).toBeGreaterThan(0.005);
    expect(planeMinY).toBeGreaterThan(0.78);

    let upperTrenchMinY = Infinity;
    scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || !obj.name.startsWith('arc-merged-trenches-')) return;
      const tris = extractChamberTriangles(obj);
      for (const tri of tris) {
        for (const p of [tri.a, tri.b, tri.c]) {
          if (p.y > 1.35 && Math.abs(p.x) < 1.5) {
            upperTrenchMinY = Math.min(upperTrenchMinY, p.y);
          }
        }
      }
    });
    expect(upperTrenchMinY - planeMaxY).toBeGreaterThanOrEqual(0.65);

    // 3E. Camera occlusion check from DEFAULT_REACTOR_CAMERA across all 561 plane samples & visible glyph corners
    // Verified both in default root transform and under the runtime 1280x720 computeReactorViewportTransform()
    const opaqueOccluders: THREE.Mesh[] = [];
    scene.traverse((obj) => {
      if (!(obj instanceof THREE.Mesh) || obj === hudMesh || !obj.visible) return;
      const matsArr = Array.isArray(obj.material) ? obj.material : [obj.material];
      const hasOpaque = matsArr.some((m) => m && !m.transparent);
      if (hasOpaque) opaqueOccluders.push(obj);
    });
    const camOrigin = new THREE.Vector3(...DEFAULT_REACTOR_CAMERA.position);
    const glyphLocalLeft = (metrics1024.overallBox.minX / 1024 - 0.5) * hudGeoParams.width;
    const glyphLocalRight = (metrics1024.overallBox.maxX / 1024 - 0.5) * hudGeoParams.width;
    const glyphLocalTop = (0.5 - metrics1024.overallBox.minY / 320) * hudGeoParams.height;
    const glyphLocalBottom = (0.5 - metrics1024.overallBox.maxY / 320) * hudGeoParams.height;
    const visibleGlyphLocalCorners = [
      new THREE.Vector3(glyphLocalLeft, glyphLocalBottom, 0),
      new THREE.Vector3(glyphLocalRight, glyphLocalBottom, 0),
      new THREE.Vector3(glyphLocalLeft, glyphLocalTop, 0),
      new THREE.Vector3(glyphLocalRight, glyphLocalTop, 0),
    ];
    const checkCameraOcclusions = (cols: number, rows: number): number => {
      const occluderBoxes = opaqueOccluders.map((mesh) => {
        if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox();
        return {
          mesh,
          box: mesh.geometry.boundingBox!.clone().applyMatrix4(mesh.matrixWorld),
        };
      });
      const targets: THREE.Vector3[] = [];
      for (let r = 0; r < rows; r++) {
        const v = r / (rows - 1);
        const localY = (v - 0.5) * hudGeoParams.height;
        for (let c = 0; c < cols; c++) {
          const u = c / (cols - 1);
          const localX = (u - 0.5) * hudGeoParams.width;
          targets.push(new THREE.Vector3(localX, localY, 0).applyMatrix4(hudMesh.matrixWorld));
        }
      }
      for (const corner of visibleGlyphLocalCorners) {
        targets.push(corner.clone().applyMatrix4(hudMesh.matrixWorld));
      }
      let occluded = 0;
      const rayDir = new THREE.Vector3();
      for (const targetPt of targets) {
        rayDir.subVectors(targetPt, camOrigin);
        const targetDist = rayDir.length();
        rayDir.divideScalar(targetDist);
        raycaster.set(camOrigin, rayDir);
        raycaster.far = targetDist - 1e-4;
        let hitFound = false;
        for (const { mesh, box } of occluderBoxes) {
          if (!raycaster.ray.intersectsBox(box)) continue;
          if (raycaster.intersectObject(mesh, false).length > 0) {
            hitFound = true;
            break;
          }
        }
        if (hitFound) occluded++;
      }
      raycaster.far = Infinity;
      return occluded;
    };

    expect(checkCameraOcclusions(supportCols, supportRows)).toBe(0);

    const tf720Vis = computeReactorViewportTransform({
      winW: 1280,
      winH: 720,
      camZ: DEFAULT_REACTOR_CAMERA.position[2],
      fov: DEFAULT_REACTOR_CAMERA.fov,
      aspect: 1280 / 720,
      centerProp: { x: 640, y: 720 * 0.47 },
      scaleProp: 1.0,
    });
    const savedReactorPos = geometry.reactorGroup.position.clone();
    const savedReactorScale = geometry.reactorGroup.scale.clone();
    geometry.reactorGroup.position.set(tf720Vis.x, tf720Vis.y, 0);
    geometry.reactorGroup.scale.setScalar(tf720Vis.scale);
    scene.updateMatrixWorld(true);
    expect(checkCameraOcclusions(11, 5)).toBe(0);
    geometry.reactorGroup.position.copy(savedReactorPos);
    geometry.reactorGroup.scale.copy(savedReactorScale);
    scene.updateMatrixWorld(true);

    // 3F. Physical glyph scale and real screen-space projection via computeReactorViewportTransform()
    const visiblePhysicalWidth = glyphLocalRight - glyphLocalLeft;
    const visiblePhysicalHeight = glyphLocalTop - glyphLocalBottom;
    expect(visiblePhysicalWidth).toBeCloseTo(0.9473, 2);
    expect(visiblePhysicalHeight).toBeCloseTo(0.2832, 2);

    const faceLocalLeft = (metrics1024.faceOverallBox.minX / 1024 - 0.5) * hudGeoParams.width;
    const faceLocalRight = (metrics1024.faceOverallBox.maxX / 1024 - 0.5) * hudGeoParams.width;
    const faceLocalTop = (0.5 - metrics1024.faceOverallBox.minY / 320) * hudGeoParams.height;
    const faceLocalBottom = (0.5 - metrics1024.faceOverallBox.maxY / 320) * hudGeoParams.height;
    const faceLocalCorners = [
      new THREE.Vector3(faceLocalLeft, faceLocalBottom, 0),
      new THREE.Vector3(faceLocalRight, faceLocalBottom, 0),
      new THREE.Vector3(faceLocalLeft, faceLocalTop, 0),
      new THREE.Vector3(faceLocalRight, faceLocalTop, 0),
    ];

    const projectLocalCornersPixels = (winW: number, winH: number, corners: THREE.Vector3[]) => {
      const projCam = new THREE.PerspectiveCamera(DEFAULT_REACTOR_CAMERA.fov, winW / winH, 0.5, 500);
      projCam.position.set(...DEFAULT_REACTOR_CAMERA.position);
      projCam.lookAt(...DEFAULT_REACTOR_CAMERA.target);
      projCam.updateMatrixWorld(true);
      projCam.updateProjectionMatrix();

      const tf = computeReactorViewportTransform({
        winW,
        winH,
        camZ: DEFAULT_REACTOR_CAMERA.position[2],
        fov: DEFAULT_REACTOR_CAMERA.fov,
        aspect: winW / winH,
        centerProp: { x: winW / 2, y: winH * 0.47 },
        scaleProp: 1.0,
      });
      const prevPos = geometry.reactorGroup.position.clone();
      const prevScale = geometry.reactorGroup.scale.clone();
      geometry.reactorGroup.position.set(tf.x, tf.y, 0);
      geometry.reactorGroup.scale.setScalar(tf.scale);
      scene.updateMatrixWorld(true);

      let minPxX = Infinity;
      let maxPxX = -Infinity;
      let minPxY = Infinity;
      let maxPxY = -Infinity;
      for (const corner of corners) {
        const ndc = corner.clone().applyMatrix4(hudMesh.matrixWorld).project(projCam);
        const pxX = (ndc.x + 1) * 0.5 * winW;
        const pxY = (1 - ndc.y) * 0.5 * winH;
        minPxX = Math.min(minPxX, pxX);
        maxPxX = Math.max(maxPxX, pxX);
        minPxY = Math.min(minPxY, pxY);
        maxPxY = Math.max(maxPxY, pxY);
      }

      geometry.reactorGroup.position.copy(prevPos);
      geometry.reactorGroup.scale.copy(prevScale);
      scene.updateMatrixWorld(true);
      return { scale: tf.scale, widthPx: maxPxX - minPxX, heightPx: maxPxY - minPxY };
    };

    const proj720 = projectLocalCornersPixels(1280, 720, visibleGlyphLocalCorners);
    expect(proj720.scale).toBeCloseTo(1.10, 2);
    expect(proj720.heightPx).toBeGreaterThanOrEqual(12.0);
    expect(proj720.heightPx).toBeLessThanOrEqual(14.0);
    expect(proj720.widthPx).toBeGreaterThan(42.0);
    expect(proj720.widthPx).toBeLessThan(45.0);

    const proj720Face = projectLocalCornersPixels(1280, 720, faceLocalCorners);
    expect(proj720Face.heightPx).toBeGreaterThanOrEqual(12.0);
    expect(proj720Face.heightPx).toBeLessThanOrEqual(13.0);

    const proj1080 = projectLocalCornersPixels(1920, 1080, visibleGlyphLocalCorners);
    expect(proj1080.scale).toBeCloseTo(1.10, 2);
    expect(proj1080.heightPx).toBeGreaterThan(18.5);
    expect(proj1080.heightPx).toBeLessThan(20.5);
    expect(proj1080.widthPx).toBeGreaterThan(63.0);
    expect(proj1080.widthPx).toBeLessThan(67.0);

    const proj800 = projectLocalCornersPixels(1280, 800, visibleGlyphLocalCorners);
    expect(proj800.scale).toBeCloseTo(1.10, 2);
    expect(proj800.heightPx).toBeGreaterThan(13.5);
    expect(proj800.heightPx).toBeLessThan(15.5);
    expect(proj800.widthPx).toBeGreaterThan(46.5);
    expect(proj800.widthPx).toBeLessThan(50.0);

    let activeState = 'idle';
    let activePower = 1.0;
    const activeConfig: GraphicsConfig = { ...GRAPHICS_PRESETS.Balanced };

    const driver = createReactorStateDriver({
      scene,
      camera,
      renderer: { getContext: () => ({ isContextLost: () => false }) } as any,
      materials: mats,
      lighting,
      geometry,
      particles: {
        sparks: null,
        dustParticles: null,
        containmentLattice: null,
        dataNodes: null,
        nebulaMat: null,
        nebulaMesh: null,
      } as any,
      postfx: {
        composer: { render: () => {} },
        bloomPass: { enabled: true, strength: 0.2, radius: 0.22, threshold: 0.58 },
      } as any,
      getSettingsStore: () => ({
        reactorColorTheme: 'red',
        graphicsQuality: 'Medium',
        graphicsConfig: activeConfig,
        reactorPower: activePower,
        reactorSpeed: 1.0,
      }),
      getSystemStore: () => ({ cpuUsage: 15, ramUsage: 30 }),
      getUIStore: () => ({}),
      getReactorState: () => activeState,
      getIntensity: () => 1.0,
      getAudioTargets: () => ({ bassTarget: 0, midTarget: 0, trebleTarget: 0, currentAudioTarget: 0 }),
      getCoreCenter: () => ({ x: 640, y: 360 }),
      getCoreScale: () => 1.0,
      getEffectiveConfig: () => activeConfig,
    });

    for (let i = 0; i < 20; i++) driver.updateFrame(0.032);
    const activeLogoOpacity = mats.arcCenterLogoMat.opacity;
    expect(activeLogoOpacity).toBeGreaterThan(0);
    expect(activeLogoOpacity).toBeLessThanOrEqual(0.96);

    activeState = 'off';
    for (let i = 0; i < 8; i++) driver.updateFrame(0.05);
    const midOffOpacity = mats.arcCenterLogoMat.opacity;
    expect(midOffOpacity).toBeLessThan(activeLogoOpacity);
    expect(midOffOpacity).toBeGreaterThan(0);

    for (let i = 0; i < 80; i++) driver.updateFrame(0.05);
    expect(mats.arcCenterLogoMat.opacity).toBe(0);

    activeState = 'idle';
    activePower = 0;
    for (let i = 0; i < 80; i++) driver.updateFrame(0.05);
    expect(mats.arcCenterLogoMat.opacity).toBe(0);

    mats.dispose();
    registry.disposeAll();
  }, 15000);

  it('8. ARC-060: enforces symmetric EffectComposer MSAA render targets, disposal on samples/type changes, and consistent multi-frame RenderPass readBuffer', () => {
    const scene = new THREE.Scene();
    const camera = new THREE.PerspectiveCamera(24, 16 / 9, 0.5, 500);
    const caps: GpuCapabilities = {
      isWebGL2: true,
      maxTextureSize: 8192,
      maxAnisotropy: 16,
      maxSamples: 4,
      supportsHalfFloatColorBuffer: true,
      supportsDisjointTimerQuery: true,
      supportsShadows: true,
      vendor: 'NVIDIA Corporation',
      rendererName: 'ANGLE (NVIDIA GeForce RTX 4070)',
      isSoftwareGl: false,
    };

    let currentDpr = 1;
    const mockRenderer = {
      toneMapping: THREE.NoToneMapping,
      toneMappingExposure: 1.0,
      getPixelRatio: () => currentDpr,
      setPixelRatio: (dpr: number) => {
        currentDpr = dpr;
      },
      getSize: (v: THREE.Vector2) => v.set(1280, 720),
      setSize: () => {},
      getDrawingBufferSize: (v: THREE.Vector2) => v.set(1280 * currentDpr, 720 * currentDpr),
      capabilities: { isWebGL2: true, maxSamples: 4 },
      getRenderTarget: () => null,
      setRenderTarget: () => {},
      clear: () => {},
      render: () => {},
    } as unknown as THREE.WebGLRenderer;

    setArc098PipelineFlags({ singleResolveMsaa: false });
    const postfx = createReactorPostFX(scene, camera, mockRenderer, 1280, 720, GRAPHICS_PRESETS.Balanced, caps);
    try {
      const rt1 = postfx.composer.renderTarget1;
      const rt2 = postfx.composer.renderTarget2;

      // Initial MSAA symmetry
      expect(rt1.samples).toBe(2);
      expect(rt2.samples).toBe(2);
      expect(rt1.samples).toBe(rt2.samples);

      let rt1Disposed = 0;
      let rt2Disposed = 0;
      const origRt1Dispose = rt1.dispose.bind(rt1);
      const origRt2Dispose = rt2.dispose.bind(rt2);
      rt1.dispose = () => {
        rt1Disposed++;
        origRt1Dispose();
      };
      rt2.dispose = () => {
        rt2Disposed++;
        origRt2Dispose();
      };

      // Eco (0) -> Balanced (2) -> Cinematic (4) -> Eco (0) transitions synchronize & dispose both targets identically
      postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Eco, caps);
      expect(rt1.samples).toBe(0);
      expect(rt2.samples).toBe(0);
      expect(rt1Disposed).toBeGreaterThanOrEqual(1);
      expect(rt2Disposed).toBe(rt1Disposed);

      const afterEcoDisposed = rt1Disposed;
      postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Balanced, caps);
      expect(rt1.samples).toBe(2);
      expect(rt2.samples).toBe(2);
      expect(rt1Disposed).toBeGreaterThan(afterEcoDisposed);
      expect(rt2Disposed).toBe(rt1Disposed);

      const afterBalancedDisposed = rt1Disposed;
      postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, caps);
      expect(rt1.samples).toBe(4);
      expect(rt2.samples).toBe(4);
      expect(rt1Disposed).toBeGreaterThan(afterBalancedDisposed);
      expect(rt2Disposed).toBe(rt1Disposed);

      // Cinematic (4x) -> Eco (0x)
      const afterCinematicDisposed = rt1Disposed;
      postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Eco, caps);
      expect(rt1.samples).toBe(0);
      expect(rt2.samples).toBe(0);
      expect(rt1Disposed).toBeGreaterThan(afterCinematicDisposed);
      expect(rt2Disposed).toBe(rt1Disposed);

      // Same-resolution samples change (Cinematic at 2x -> Cinematic at 4x) disposes both targets once via explicit syncTargetsAndPasses check
      postfx.applyGraphicsConfig({ ...GRAPHICS_PRESETS.Cinematic, msaaSamples: 2 }, caps);
      const beforeSameResSamplesChange = rt1Disposed;
      postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, caps);
      expect(rt1.samples).toBe(4);
      expect(rt2.samples).toBe(4);
      expect(rt1Disposed).toBe(beforeSameResSamplesChange + 1);
      expect(rt2Disposed).toBe(beforeSameResSamplesChange + 1);

      // Same-resolution texture.type transition (HalfFloat -> UnsignedByte) disposes both targets once
      const beforeTypeChangeDisposed = rt1Disposed;
      const noHdrCaps: GpuCapabilities = { ...caps, supportsHalfFloatColorBuffer: false };
      postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, noHdrCaps);
      expect(rt1.texture.type).toBe(THREE.UnsignedByteType);
      expect(rt2.texture.type).toBe(THREE.UnsignedByteType);
      expect(rt1Disposed).toBe(beforeTypeChangeDisposed + 1);
      expect(rt2Disposed).toBe(beforeTypeChangeDisposed + 1);

      // Verify 4+ consecutive composer.render() frames under active GTAO (odd number of swap passes) and without GTAO
      const renderPass = postfx.composer.passes[0];
      const recordedReadBufferSamples: number[] = [];
      renderPass.render = (_renderer: any, _writeBuffer: any, readBuffer: THREE.WebGLRenderTarget) => {
        recordedReadBufferSamples.push(readBuffer.samples);
      };
      for (let i = 1; i < postfx.composer.passes.length; i++) {
        postfx.composer.passes[i].render = () => {};
      }

      // Active GTAO in Cinematic (targetSamples = 4, needsSwap = true on GTAO, ColorGrade, Output)
      postfx.applyGraphicsConfig(GRAPHICS_PRESETS.Cinematic, caps);
      recordedReadBufferSamples.length = 0;
      for (let frame = 0; frame < 6; frame++) {
        postfx.composer.render(0.016);
      }
      expect(recordedReadBufferSamples).toEqual([4, 4, 4, 4, 4, 4]);

      // Without GTAO (Balanced with aoMode: 'off', targetSamples = 2)
      postfx.applyGraphicsConfig({ ...GRAPHICS_PRESETS.Balanced, aoMode: 'off' }, caps);
      recordedReadBufferSamples.length = 0;
      for (let frame = 0; frame < 6; frame++) {
        postfx.composer.render(0.016);
      }
      expect(recordedReadBufferSamples).toEqual([2, 2, 2, 2, 2, 2]);
    } finally {
      postfx.dispose();
      resetArc098PipelineFlags();
    }
  });
});

describe('ARC-095 — Realistic PBR Engraving & Scratched Metal (Rev 8 Analytical Verification)', () => {
  beforeEach(() => {
    ensureCanvas2dMock();
    clearStaticTextureCache();
    clearThemeTextureCache();
  });

  afterEach(() => {
    clearStaticTextureCache();
    clearThemeTextureCache();
  });

  it('enforces DataTexture contracts, API identity, single-owner cache disposal, and applyGraphicsConfig sync', () => {
    const maps1024 = createArcCenterLogoPbrMaps(1024);
    expect(createArcCenterLogoTexture(1024)).toBe(maps1024.albedo);
    expect(createArcCenterLogoPbrMaps(1024)).toBe(maps1024);

    const assertTexContract = (tex: THREE.DataTexture, w: number, h: number, cs: THREE.ColorSpace) => {
      expect(tex).toBeInstanceOf(THREE.DataTexture);
      expect((tex.image as any).width).toBe(w);
      expect((tex.image as any).height).toBe(h);
      expect((tex.image as any).data).toBeInstanceOf(Uint8Array);
      expect(((tex.image as any).data as Uint8Array).length).toBe(w * h * 4);
      expect(tex.format).toBe(THREE.RGBAFormat);
      expect(tex.type).toBe(THREE.UnsignedByteType);
      expect(tex.colorSpace).toBe(cs);
      expect(tex.flipY).toBe(true);
      expect(tex.wrapS).toBe(THREE.ClampToEdgeWrapping);
      expect(tex.wrapT).toBe(THREE.ClampToEdgeWrapping);
      expect(tex.magFilter).toBe(THREE.LinearFilter);
      expect(tex.minFilter).toBe(THREE.LinearMipmapLinearFilter);
      expect(tex.generateMipmaps).toBe(true);
      expect(tex.anisotropy).toBe(16);
      expect(tex.mipmaps.length).toBe(0);
      expect(tex.premultiplyAlpha).toBe(false);
    };

    assertTexContract(maps1024.albedo, 1024, 320, THREE.SRGBColorSpace);
    assertTexContract(maps1024.normal, 1024, 320, THREE.NoColorSpace);
    assertTexContract(maps1024.roughness, 1024, 320, THREE.NoColorSpace);

    // ReactorMaterials binds the exact cached maps and applies graphics config identically to all 3 maps
    const mats = createReactorMaterials('crimson');
    expect(mats.arcCenterLogoMap).toBe(maps1024.albedo);
    expect(mats.arcCenterLogoMat.map).toBe(maps1024.albedo);
    expect(mats.arcCenterLogoMat.normalMap).toBe(maps1024.normal);
    expect(mats.arcCenterLogoMat.roughnessMap).toBe(maps1024.roughness);

    mats.applyGraphicsConfig({ ...GRAPHICS_PRESETS.Balanced, anisotropy: 8, trilinearFiltering: false }, { maxAnisotropy: 12 } as GpuCapabilities);
    for (const tex of [maps1024.albedo, maps1024.normal, maps1024.roughness]) {
      expect(tex.anisotropy).toBe(8);
      expect(tex.minFilter).toBe(THREE.LinearMipmapLinearFilter);
      expect(tex.magFilter).toBe(THREE.LinearFilter);
    }

    // Track exact dispose counts on 1024 maps
    const disp1024 = { albedo: 0, normal: 0, roughness: 0 };
    (['albedo', 'normal', 'roughness'] as const).forEach((k) => {
      const orig = maps1024[k].dispose.bind(maps1024[k]);
      maps1024[k].dispose = () => { disp1024[k]++; orig(); };
    });

    // Single-owner rule: mats.dispose() must NOT dispose cached logo PBR textures
    mats.dispose();
    expect(disp1024).toEqual({ albedo: 0, normal: 0, roughness: 0 });

    // Resolution switch 1024 -> 2048 disposes each cached 1024 map exactly once
    const maps2048 = createArcCenterLogoPbrMaps(2048);
    expect(disp1024).toEqual({ albedo: 1, normal: 1, roughness: 1 });
    assertTexContract(maps2048.albedo, 2048, 640, THREE.SRGBColorSpace);
    assertTexContract(maps2048.normal, 2048, 640, THREE.NoColorSpace);
    assertTexContract(maps2048.roughness, 2048, 640, THREE.NoColorSpace);

    const disp2048 = { albedo: 0, normal: 0, roughness: 0 };
    (['albedo', 'normal', 'roughness'] as const).forEach((k) => {
      const orig = maps2048[k].dispose.bind(maps2048[k]);
      maps2048[k].dispose = () => { disp2048[k]++; orig(); };
    });
    clearStaticTextureCache();
    expect(disp2048).toEqual({ albedo: 1, normal: 1, roughness: 1 });
  });

  it('verifies L0 transparent-pixel RGB dilation, deterministic Voronoi tie-breaking, and zero inter-glyph bleed', () => {
    // 1. Tie-breaking test: min d2 -> min sy -> min sx, preserving A === 0 and opaque pixels untouched
    const w = 9, h = 9;
    const rgba = new Uint8Array(w * h * 4);
    const setPx = (x: number, y: number, r: number, g: number, b: number, a: number) => {
      const i = (y * w + x) * 4;
      rgba[i] = r; rgba[i + 1] = g; rgba[i + 2] = b; rgba[i + 3] = a;
    };
    // Horizontal tie at (4, 1): seeds at (2, 1) [10,20,30] and (6, 1) [200,210,220] -> smaller sx=(2,1) wins
    setPx(2, 1, 10, 20, 30, 255);
    setPx(6, 1, 200, 210, 220, 255);
    // Vertical tie at (4, 5) between (4, 3) [40,50,60] and (4, 7) [140,150,160] -> smaller sy=(4,3) wins
    setPx(4, 3, 40, 50, 60, 180);
    setPx(4, 7, 140, 150, 160, 255);

    dilateTransparentEdgeRgb(rgba, w, h);
    const getPx = (x: number, y: number) => {
      const i = (y * w + x) * 4;
      return [rgba[i], rgba[i + 1], rgba[i + 2], rgba[i + 3]];
    };
    // Opaque pixels untouched
    expect(getPx(2, 1)).toEqual([10, 20, 30, 255]);
    expect(getPx(6, 1)).toEqual([200, 210, 220, 255]);
    expect(getPx(4, 3)).toEqual([40, 50, 60, 180]);
    // Horizontal tie -> min sx wins, A stays 0
    expect(getPx(4, 1)).toEqual([10, 20, 30, 0]);
    // Vertical tie -> min sy wins, A stays 0
    expect(getPx(4, 5)).toEqual([40, 50, 60, 0]);
    // Every initially transparent pixel retains A === 0
    for (let y = 0; y < h; y++) {
      for (let x = 0; x < w; x++) {
        if ((x === 2 && y === 1) || (x === 6 && y === 1) || (x === 4 && y === 3) || (x === 4 && y === 7)) continue;
        expect(getPx(x, y)[3]).toBe(0);
      }
    }

    // 2. Zero inter-glyph contamination across >= 15px gap: two vertical bars separated by 18px
    const gw = 60, gh = 20;
    const gapRgba = new Uint8Array(gw * gh * 4);
    for (let y = 4; y < 16; y++) {
      for (let x = 5; x <= 14; x++) {
        const i = (y * gw + x) * 4;
        gapRgba[i] = 150; gapRgba[i + 1] = 160; gapRgba[i + 2] = 170; gapRgba[i + 3] = 240;
      }
      for (let x = 33; x <= 42; x++) {
        const i = (y * gw + x) * 4;
        gapRgba[i] = 40; gapRgba[i + 1] = 50; gapRgba[i + 2] = 60; gapRgba[i + 3] = 240;
      }
    }
    dilateTransparentEdgeRgb(gapRgba, gw, gh);
    // Pixels adjacent to left glyph (x = 15..23) inherit left glyph RGB only; right side (x = 24..32) inherits right glyph
    for (let x = 15; x <= 23; x++) {
      const i = (10 * gw + x) * 4;
      expect([gapRgba[i], gapRgba[i + 1], gapRgba[i + 2], gapRgba[i + 3]]).toEqual([150, 160, 170, 0]);
    }
    for (let x = 24; x <= 32; x++) {
      const i = (10 * gw + x) * 4;
      expect([gapRgba[i], gapRgba[i + 1], gapRgba[i + 2], gapRgba[i + 3]]).toEqual([40, 50, 60, 0]);
    }
  });

  it('validates buildOffsetContour miter/bevel/collinear/180-deg rules, strict groove validation, and controlled failure safety', () => {
    // 1. Square outward offset +3.5: miterRatio = sqrt(2) <= 4 -> 4 vertices expanded by 3.5 on all sides
    const sq: EngravingPt2[] = [[10, 10], [50, 10], [50, 50], [10, 50]];
    const sqOut = buildOffsetContour(sq, 3.5, 4);
    expect(sqOut.length).toBe(4);
    expect(sqOut[0][0]).toBeCloseTo(6.5, 5);
    expect(sqOut[0][1]).toBeCloseTo(6.5, 5);
    expect(sqOut[2][0]).toBeCloseTo(53.5, 5);
    expect(sqOut[2][1]).toBeCloseTo(53.5, 5);

    // 2. Sharp convex wedge where miterRatio > 4 -> bevel replaces vertex with [A_i, B_i] (+1 vertex)
    const sharpWedge: EngravingPt2[] = [[0, 0], [100, 10], [0, 20]];
    const beveled = buildOffsetContour(sharpWedge, 3.5, 4);
    expect(beveled.length).toBe(4); // apex at [100, 10] has half-angle ~5.71 deg -> miterRatio ~10.05 > 4 -> 2 bevel vertices

    // 3. Collinear vertex (dot > 0) emits single midpoint
    const withCollinear: EngravingPt2[] = [[0, 0], [20, 0], [40, 0], [40, 40], [0, 40]];
    const colOut = buildOffsetContour(withCollinear, 3.5, 4);
    expect(colOut.length).toBe(5);
    expect(colOut[1][0]).toBeCloseTo(20, 5);
    expect(colOut[1][1]).toBeCloseTo(-3.5, 5);

    // 4. 180-degree spike reversal (dot < 0) emits [A_i, B_i]
    const spike: EngravingPt2[] = [[0, 0], [30, 0], [10, 0], [10, 30], [0, 30]];
    const spikeOut = buildOffsetContour(spike, 2, 4);
    expect(spikeOut.length).toBe(6);

    // 5. All 6 authoritative ARC-094 elements pass strict groove contour validation at scale 1 and 2
    for (const scale of [1, 2]) {
      for (const el of ARC_LOGO_ELEMENTS) {
        const rings = buildValidatedGrooveContours(el, scale);
        expect(rings.length).toBe(el.contours.length);
      }
    }

    // 6. Invalid inverted/self-intersecting contour throws controlled error and leaves cachedArcLogoMaps intact
    const cachedBefore = createArcCenterLogoPbrMaps(1024);
    const badBowtie: VectorGlyphElement = {
      id: 'dot1',
      contours: [[[0, 0], [40, 40], [40, 0], [0, 40]]],
    };
    expect(() => buildValidatedGrooveContours(badBowtie, 1)).toThrow(/ARC-095 invalid offset contour/);
    expect(() => buildArcCenterLogoPbrMaps(1024, [badBowtie])).toThrow(/ARC-095 invalid offset contour/);
    // Also verify too-small hole collapsing under -3.5 inward offset throws cleanly
    const tinyHole: VectorGlyphElement = {
      id: 'A',
      contours: [
        [[10, 10], [110, 10], [110, 110], [10, 110]],
        [[50, 50], [54, 50], [54, 54], [50, 54]],
      ],
    };
    expect(() => buildArcCenterLogoPbrMaps(1024, [tinyHole])).toThrow(/ARC-095 invalid offset contour/);
    expect(createArcCenterLogoPbrMaps(1024)).toBe(cachedBefore);
  });

  it('verifies computeRasterSignedDistanceApprox reference strip, 3-layer union accuracy <= 1px, and seam monotonicity', () => {
    // 1. Reference 1D union [0, 10] U [5, 15] embedded at x0 = 10 in a 40x15 raster
    const w = 40, h = 15, x0 = 10;
    const strip = new Float32Array(w * h);
    for (let y = 0; y < h; y++) {
      for (let x = x0; x < x0 + 15; x++) strip[y * w + x] = 1;
    }
    const sdStrip = computeRasterSignedDistanceApprox(strip, w, h);
    const midY = 7;
    expect(sdStrip[midY * w + (x0 + 6)]).toBeCloseTo(6.5, 5);
    expect(sdStrip[midY * w + (x0 + 7)]).toBeCloseTo(7.5, 5);
    const interpAt7 = 0.5 * (sdStrip[midY * w + (x0 + 6)] + sdStrip[midY * w + (x0 + 7)]);
    expect(interpAt7).toBeCloseTo(7.0, 5);

    // 2. Compare raster signed distance against exact continuous distance to 3-layer union boundary on real 1024x320 contours
    const W = 1024, H = 320;
    const prepped = ARC_LOGO_ELEMENTS.map((el) => ({
      id: el.id,
      groove: buildValidatedGrooveContours(el, 1),
      face: el.contours,
      catchC: el.contours.map((c) => c.map(([x, y]): EngravingPt2 => [x, y + 3.0])),
    }));
    const inUnionContinuous = (px: number, py: number) =>
      prepped.some((p) => pointInCompoundEvenOdd(px, py, p.groove) || pointInCompoundEvenOdd(px, py, p.face) || pointInCompoundEvenOdd(px, py, p.catchC));
    const unionCov = new Float32Array(W * H);
    for (let y = 0; y < H; y++) {
      for (let x = 0; x < W; x++) {
        unionCov[y * W + x] = inUnionContinuous(x + 0.5, y + 0.5) ? 1 : 0;
      }
    }
    const sdLogo = computeRasterSignedDistanceApprox(unionCov, W, H);

    // Brute-force local radial continuous boundary distance for representative test probes (horizontal, vertical, diagonal, acute, holes)
    const exactBoundaryDist = (px: number, py: number): number => {
      const inside = inUnionContinuous(px, py);
      let lo = 0, hi = 48;
      let minDist = hi;
      for (let a = 0; a < 72; a++) {
        const ang = (a / 72) * Math.PI * 2;
        const dx = Math.cos(ang), dy = Math.sin(ang);
        let found = false;
        let rPrev = 0;
        for (let r = 0.25; r <= minDist; r += 0.25) {
          if (inUnionContinuous(px + r * dx, py + r * dy) !== inside) {
            lo = rPrev; hi = r; found = true; break;
          }
          rPrev = r;
        }
        if (!found) continue;
        for (let iter = 0; iter < 8; iter++) {
          const mid = 0.5 * (lo + hi);
          if (inUnionContinuous(px + mid * dx, py + mid * dy) !== inside) hi = mid; else lo = mid;
        }
        if (hi < minDist) minDist = hi;
      }
      return inside ? minDist : -minDist;
    };

    const probes: Array<[number, number, string]> = [
      [200, 46, 'A top horizontal seam'],
      [152, 160, 'A left diagonal leg'],
      [200, 140, 'A triangular counter'],
      [415, 160, 'R vertical stem'],
      [480, 108, 'R bowl counter'],
      [560, 230, 'R diagonal leg'],
      [700, 162, 'C vertical spine'],
      [775, 58, 'C top arm horizontal'],
      [345, 265, 'dot1 center'],
      [627, 265, 'dot2 center'],
      [909, 265, 'dot3 center'],
    ];
    for (const [px, py, label] of probes) {
      const approx = sdLogo[py * W + px];
      const exact = exactBoundaryDist(px + 0.5, py + 0.5);
      expect(Math.abs(approx - exact), `${label}: approx=${approx.toFixed(2)} exact=${exact.toFixed(2)}`).toBeLessThanOrEqual(1.0);
    }

    // Monotonicity across internal Layer 1/3 seam at y=42 on R top bar (x=470: from top edge y=36 down to bar interior y=55)
    for (let y = 37; y <= 50; y++) {
      expect(sdLogo[y * W + 470]).toBeGreaterThanOrEqual(sdLogo[(y - 1) * W + 470] - 0.15);
    }
  });

  it('verifies normal map Sobel signs, physical tilt calibration, 1024<->2048 invariance, and vertical asymmetry', () => {
    // 1. Synthetic linear ramps verify exact OpenGL tangent-space signs: nx = -slope*gx, ny = +slope*gy
    const rw = 16, rh = 16;
    const rampX = new Float32Array(rw * rh);
    const rampY = new Float32Array(rw * rh);
    for (let y = 0; y < rh; y++) {
      for (let x = 0; x < rw; x++) {
        rampX[y * rw + x] = x * 0.05; // gx > 0 -> nx < 0 -> R < 128
        rampY[y * rw + x] = y * 0.05; // gy > 0 -> ny > 0 -> G > 128
      }
    }
    const nRampX = encodeHeightFieldToNormalBytes(rampX, rw, rh, 2.0);
    const nRampY = encodeHeightFieldToNormalBytes(rampY, rw, rh, 2.0);
    const cIdx = (8 * rw + 8) * 4;
    expect(nRampX[cIdx]).toBeLessThan(128);
    expect(nRampX[cIdx + 1]).toBe(128);
    expect(nRampY[cIdx]).toBe(128);
    expect(nRampY[cIdx + 1]).toBeGreaterThan(128);

    // 2. Real 1024x320 and 2048x640 normal maps: 4 recessed wall directions & calibrated peak slope
    const maps1024 = buildArcCenterLogoPbrMaps(1024);
    const maps2048 = buildArcCenterLogoPbrMaps(2048);
    const n1024 = (maps1024.normal.image as any).data as Uint8Array;
    const n2048 = (maps2048.normal.image as any).data as Uint8Array;

    // Sample R vertical stem left & right walls at y=220 (stem x=398..432, groove outer ~394.5..435.5)
    let maxLeftR = 128, minRightR = 128;
    for (let x = 392; x <= 410; x++) maxLeftR = Math.max(maxLeftR, n1024[(220 * 1024 + x) * 4]);
    for (let x = 422; x <= 440; x++) minRightR = Math.min(minRightR, n1024[(220 * 1024 + x) * 4]);
    expect(maxLeftR, 'recessed left wall R > 128').toBeGreaterThan(180);
    expect(minRightR, 'recessed right wall R < 128').toBeLessThan(76);

    // Sample C top arm top & bottom walls at x=775 (arm y=42..73, groove top ~35, catchlight bottom ~76)
    let minTopG = 128, maxBotG = 128;
    for (let y = 32; y <= 52; y++) minTopG = Math.min(minTopG, n1024[(y * 1024 + 775) * 4 + 1]);
    for (let y = 62; y <= 82; y++) maxBotG = Math.max(maxBotG, n1024[(y * 1024 + 775) * 4 + 1]);
    expect(minTopG, 'recessed top wall G < 128').toBeLessThan(76);
    expect(maxBotG, 'recessed bottom wall G > 128').toBeGreaterThan(180);

    // Peak effective physical bevel angle calibration (~26.65 deg) and 1024 <-> 2048 invariance (<= 2%)
    // Averaged over a scratch-free vertical span (one macro-brush period) on R stem to remove single-row grain phase jitter
    const measureMeanPeakTilt = (buf: Uint8Array, W: number, yStart: number, yEnd: number, xStart: number, xEnd: number) => {
      let sumDeg = 0, cnt = 0, minB = 255;
      for (let yRow = yStart; yRow <= yEnd; yRow++) {
        let maxTan = 0;
        for (let x = xStart; x <= xEnd; x++) {
          const i = (yRow * W + x) * 4;
          const nx = (buf[i] / 255) * 2 - 1;
          const ny = (buf[i + 1] / 255) * 2 - 1;
          const nz = Math.max(1e-4, (buf[i + 2] / 255) * 2 - 1);
          const effTan = ARC_LOGO_BASE_NORMAL_SCALE * (Math.hypot(nx, ny) / nz);
          if (effTan > maxTan) maxTan = effTan;
          if (buf[i + 2] < minB) minB = buf[i + 2];
        }
        sumDeg += (Math.atan(maxTan) * 180) / Math.PI;
        cnt++;
      }
      return { deg: sumDeg / cnt, minB };
    };
    const peak1024 = measureMeanPeakTilt(n1024, 1024, 240, 265, 392, 412);
    const peak2048 = measureMeanPeakTilt(n2048, 2048, 480, 530, 784, 824);
    const theoreticalDeg = (Math.atan((ARC_LOGO_GROOVE_DEPTH * 1.5) / (ARC_LOGO_BEVEL_TEXELS_BASE * (ARC_LOGO_PLANE_WIDTH / 1024))) * 180) / Math.PI;
    expect(theoreticalDeg).toBeCloseTo(26.65, 1);
    expect(Math.abs(peak1024.deg - theoreticalDeg)).toBeLessThan(1.5);
    expect(peak1024.minB).toBeGreaterThanOrEqual(218);
    expect(peak1024.minB).toBeLessThanOrEqual(228);
    expect(Math.abs(peak2048.deg - peak1024.deg) / peak1024.deg).toBeLessThanOrEqual(0.02);

    // Vertical asymmetry check: dot1 (x=328..362) has strong normal relief at iy in [248..282], flat (128,128,255) at iy in [42..76]
    let dotSignalBottom = 0, dotSignalTop = 0;
    for (let y = 248; y <= 282; y++) {
      for (let x = 328; x <= 362; x++) {
        const i = (y * 1024 + x) * 4;
        dotSignalBottom = Math.max(dotSignalBottom, Math.abs(n1024[i] - 128), Math.abs(n1024[i + 1] - 128));
      }
    }
    for (let y = 42; y <= 76; y++) {
      for (let x = 328; x <= 362; x++) {
        const i = (y * 1024 + x) * 4;
        dotSignalTop = Math.max(dotSignalTop, Math.abs(n1024[i] - 128), Math.abs(n1024[i + 1] - 128));
      }
    }
    expect(dotSignalBottom).toBeGreaterThan(45);
    expect(dotSignalTop).toBe(0);

    maps1024.albedo.dispose(); maps1024.normal.dispose(); maps1024.roughness.dispose();
    maps2048.albedo.dispose(); maps2048.normal.dispose(); maps2048.roughness.dispose();
  });

  it('verifies 32 deterministic scratches, G-channel roughnessMap zone calibration, and zero outside/counter leakage', () => {
    const scratchesA = generateArcLogoScratches(1);
    const scratchesB = generateArcLogoScratches(1);
    expect(scratchesA.length).toBe(32);
    expect(scratchesA.filter((s) => s.tier === 1).length).toBe(12);
    expect(scratchesA.filter((s) => s.tier === 2).length).toBe(20);
    expect(scratchesA).toEqual(scratchesB);
    expect(scratchesA.map((s) => s.elementId)).toEqual([
      ...Array(8).fill('A'), ...Array(2).fill('dot1'), ...Array(9).fill('R'),
      ...Array(2).fill('dot2'), ...Array(9).fill('C'), ...Array(2).fill('dot3'),
    ]);

    // Bit-for-bit deterministic PBR map regeneration across cache clears
    const run1 = createArcCenterLogoPbrMaps(1024);
    const n1 = Uint8Array.from((run1.normal.image as any).data as Uint8Array);
    const r1 = Uint8Array.from((run1.roughness.image as any).data as Uint8Array);
    clearStaticTextureCache();
    const run2 = createArcCenterLogoPbrMaps(1024);
    const n2 = (run2.normal.image as any).data as Uint8Array;
    const r2 = (run2.roughness.image as any).data as Uint8Array;
    let normalDiffs = 0, roughDiffs = 0, invalidRoughPixels = 0;
    for (let i = 0; i < n1.length; i++) {
      if (n1[i] !== n2[i]) normalDiffs++;
      if (r1[i] !== r2[i]) roughDiffs++;
    }
    expect(normalDiffs).toBe(0);
    expect(roughDiffs).toBe(0);

    // G-channel equals R and B everywhere, A === 255 everywhere
    for (let i = 0; i < r1.length; i += 4) {
      if (r1[i] !== r1[i + 1] || r1[i + 2] !== r1[i + 1] || r1[i + 3] !== 255) invalidRoughPixels++;
    }
    expect(invalidRoughPixels).toBe(0);

    const rAt = (x: number, y: number) => r1[(y * 1024 + x) * 4 + 1];
    const nAt = (x: number, y: number) => {
      const i = (y * 1024 + x) * 4;
      return [n1[i], n1[i + 1], n1[i + 2]];
    };

    // Calibrated zones on G-channel:
    // Neutral exterior & counter interiors: 166 and flat normal (128, 128, 255)
    for (const [x, y] of [[10, 10], [512, 10], [200, 145], [480, 108], [773, 162], [850, 162]]) {
      expect(rAt(x, y)).toBe(166);
      expect(nAt(x, y)).toEqual([128, 128, 255]);
    }
    // Groove-only top lip above R top bar (y=36..40, x=470): [201..217]
    expect(rAt(470, 38)).toBeGreaterThanOrEqual(201);
    expect(rAt(470, 38)).toBeLessThanOrEqual(217);
    // Catchlight-only lower edge below R stem bottom (y=283..284, x=415): [71..82]
    expect(rAt(415, 283)).toBeGreaterThanOrEqual(71);
    expect(rAt(415, 283)).toBeLessThanOrEqual(82);
    // Etched face interior (R stem interior y=220, x=415): non-scratch [77..122] or scratch core [61..79]
    const faceR = rAt(415, 220);
    expect(faceR).toBeGreaterThanOrEqual(61);
    expect(faceR).toBeLessThanOrEqual(122);

    // At least one scratch core hits calibrated [61..79] range inside glyph faces
    let minFaceScratchG = 255;
    for (const sc of scratchesA) {
      const cx = Math.round(0.5 * (sc.x0 + sc.x1));
      const cy = Math.round(0.5 * (sc.y0 + sc.y1));
      const el = ARC_LOGO_ELEMENTS.find((e) => e.id === sc.elementId)!;
      if (pointInCompoundEvenOdd(cx + 0.5, cy + 0.5, el.contours)) {
        minFaceScratchG = Math.min(minFaceScratchG, rAt(cx, cy));
      }
    }
    expect(minFaceScratchG).toBeGreaterThanOrEqual(61);
    expect(minFaceScratchG).toBeLessThanOrEqual(79);
  });

  it('runs deterministic CPU 2x2 mip control approximation (NOT hardware mipmap proof) at LOD 4.27 / 5.27 and 53x17', () => {
    // Explicit disclaimer: CPU 2x2 box-filter chain is a deterministic control approximation,
    // NOT a proof of GPU hardware anisotropic trilinear mipmap filtering.
    const downsample2x2 = (src: Uint8Array, w: number, h: number): { data: Uint8Array; w: number; h: number } => {
      const nw = Math.max(1, w >> 1), nh = Math.max(1, h >> 1);
      const dst = new Uint8Array(nw * nh * 4);
      for (let y = 0; y < nh; y++) {
        for (let x = 0; x < nw; x++) {
          const sx0 = Math.min(w - 1, x * 2), sx1 = Math.min(w - 1, sx0 + 1);
          const sy0 = Math.min(h - 1, y * 2), sy1 = Math.min(h - 1, sy0 + 1);
          const idx00 = (sy0 * w + sx0) * 4, idx10 = (sy0 * w + sx1) * 4;
          const idx01 = (sy1 * w + sx0) * 4, idx11 = (sy1 * w + sx1) * 4;
          const o = (y * nw + x) * 4;
          for (let c = 0; c < 4; c++) {
            dst[o + c] = Math.round((src[idx00 + c] + src[idx10 + c] + src[idx01 + c] + src[idx11 + c]) * 0.25);
          }
        }
      }
      return { data: dst, w: nw, h: nh };
    };
    const buildMipChain = (l0: Uint8Array, w: number, h: number) => {
      const chain = [{ data: l0, w, h }];
      while (chain[chain.length - 1].w > 1 || chain[chain.length - 1].h > 1) {
        const prev = chain[chain.length - 1];
        chain.push(downsample2x2(prev.data, prev.w, prev.h));
      }
      return chain;
    };

    const m1024 = buildArcCenterLogoPbrMaps(1024);
    const m2048 = buildArcCenterLogoPbrMaps(2048);
    const rChain1024 = buildMipChain((m1024.roughness.image as any).data as Uint8Array, 1024, 320);
    const rChain2048 = buildMipChain((m2048.roughness.image as any).data as Uint8Array, 2048, 640);
    // Exact full mip pyramid counts: L0..L10 (11 levels) for 1024x320 and L0..L11 (12 levels) for 2048x640
    expect(rChain1024.length).toBe(11);
    expect(rChain2048.length).toBe(12);
    expect([rChain1024[4].w, rChain1024[4].h]).toEqual([64, 20]); // LOD 4.27 lower bracket
    expect([rChain1024[5].w, rChain1024[5].h]).toEqual([32, 10]); // LOD 4.27 upper bracket
    expect([rChain2048[5].w, rChain2048[5].h]).toEqual([64, 20]); // LOD 5.27 lower bracket
    expect([rChain2048[6].w, rChain2048[6].h]).toEqual([32, 10]); // LOD 5.27 upper bracket

    // Equivalent 64x20 mip level (L4 of 1024 vs L5 of 2048) stays consistent across resolutions
    let sumAbsDiff = 0;
    const g4 = rChain1024[4].data, g5 = rChain2048[5].data;
    for (let i = 0; i < g4.length; i += 4) sumAbsDiff += Math.abs(g4[i + 1] - g5[i + 1]);
    expect(sumAbsDiff / (64 * 20)).toBeLessThan(2.5);

    // Alpha-aware dark-halo check on synthetic edge: L0 RGB dilation prevents RGB darkening at 53x17 / L4 downsampling
    const sw = 1024, sh = 320;
    const synth = new Uint8Array(sw * sh * 4);
    for (let y = 42; y < 282; y++) {
      for (let x = 200; x < 300; x++) {
        const i = (y * sw + x) * 4;
        synth[i] = 166; synth[i + 1] = 176; synth[i + 2] = 190; synth[i + 3] = 224;
      }
    }
    dilateTransparentEdgeRgb(synth, sw, sh);
    const synthMips = buildMipChain(synth, sw, sh);
    // After dilation, every mip level L4 (64x20) pixel keeps exact un-darkened RGB = (166, 176, 190) (zero black halo bleed)
    for (let i = 0; i < synthMips[4].data.length; i += 4) {
      expect(synthMips[4].data[i]).toBe(166);
      expect(synthMips[4].data[i + 1]).toBe(176);
      expect(synthMips[4].data[i + 2]).toBe(190);
    }

    // Supplementary 53x17 area-box check on roughness map preserves strong macro contrast between glyphs and exterior
    let min53 = 255, max53 = 0;
    const r0 = (m1024.roughness.image as any).data as Uint8Array;
    for (let ty = 0; ty < 17; ty++) {
      const y0 = Math.floor((ty * 320) / 17), y1 = Math.max(y0 + 1, Math.floor(((ty + 1) * 320) / 17));
      for (let tx = 0; tx < 53; tx++) {
        const x0 = Math.floor((tx * 1024) / 53), x1 = Math.max(x0 + 1, Math.floor(((tx + 1) * 1024) / 53));
        let acc = 0, cnt = 0;
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { acc += r0[(y * 1024 + x) * 4 + 1]; cnt++; }
        const avg = acc / cnt;
        if (avg < min53) min53 = avg;
        if (avg > max53) max53 = avg;
      }
    }
    expect(max53 - min53).toBeGreaterThan(35);

    m1024.albedo.dispose(); m1024.normal.dispose(); m1024.roughness.dispose();
    m2048.albedo.dispose(); m2048.normal.dispose(); m2048.roughness.dispose();
  });
});


describe('ARC-096 - Canvas2D Software Rasterizer Self-Checks', () => {
  beforeEach(() => {
    ensureCanvas2dMock({ rasterizeVectorPaths: true });
  });

  afterEach(() => {
    ensureCanvas2dMock({ rasterizeVectorPaths: false });
  });

  it('verifies even-odd fill, clipping/state stack, LinearGradient stops, strokes, and Porter-Duff source-over composition', () => {
    // Explicit scope: deterministic analytical software rasterizer for unit testing, NOT browser Skia/Direct2D subpixel AA.
    const makeTestCanvas = (w: number, h: number) => {
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d')!;
      ctx.clearRect(0, 0, w, h);
      return {
        c,
        ctx,
        px: (x: number, y: number): [number, number, number, number] => {
          const d = ctx.getImageData(0, 0, w, h).data;
          const i = (y * w + x) * 4;
          return [d[i], d[i + 1], d[i + 2], d[i + 3]];
        },
      };
    };

    // A. Even-odd fill: outer polygon filled, interior hole alpha === 0, exterior alpha === 0
    {
      const { ctx, px } = makeTestCanvas(64, 64);
      ctx.fillStyle = 'rgba(180, 190, 200, 0.92)';
      ctx.beginPath();
      ctx.moveTo(8, 8); ctx.lineTo(56, 8); ctx.lineTo(56, 56); ctx.lineTo(8, 56); ctx.closePath();
      ctx.moveTo(20, 20); ctx.lineTo(44, 20); ctx.lineTo(44, 44); ctx.lineTo(20, 44); ctx.closePath();
      ctx.fill('evenodd');
      expect(px(14, 14)).toEqual([180, 190, 200, Math.round(0.92 * 255)]);
      expect(px(32, 32)[3]).toBe(0);
      expect(px(2, 2)[3]).toBe(0);
    }

    // B. Clipping & state stack: outside clip discarded, inside hole discarded, restore() removes clip
    {
      const { ctx, px } = makeTestCanvas(64, 64);
      ctx.save();
      ctx.beginPath();
      ctx.moveTo(10, 10); ctx.lineTo(54, 10); ctx.lineTo(54, 54); ctx.lineTo(10, 54); ctx.closePath();
      ctx.moveTo(22, 22); ctx.lineTo(42, 22); ctx.lineTo(42, 42); ctx.lineTo(22, 42); ctx.closePath();
      ctx.clip('evenodd');
      ctx.strokeStyle = 'rgba(200, 120, 80, 1.0)';
      ctx.lineWidth = 6;
      ctx.beginPath(); ctx.moveTo(0, 32); ctx.lineTo(64, 32); ctx.stroke();
      expect(px(4, 32)[3]).toBe(0);
      expect(px(32, 32)[3]).toBe(0);
      expect(px(16, 32)).toEqual([200, 120, 80, 255]);
      ctx.restore();
      ctx.fillStyle = 'rgba(90, 100, 110, 1.0)';
      ctx.fillRect(0, 0, 8, 8);
      expect(px(4, 4)).toEqual([90, 100, 110, 255]);
    }

    // C. LinearGradient: verify all 4 ARC-096 stops and representative midpoints within +/- 1/255
    {
      const { ctx, px } = makeTestCanvas(16, 100);
      const g = ctx.createLinearGradient(0, 0, 0, 100);
      g.addColorStop(0.0, 'rgba(164, 174, 188, 0.92)');
      g.addColorStop(0.38, 'rgba(202, 211, 222, 0.92)');
      g.addColorStop(0.72, 'rgba(182, 192, 206, 0.92)');
      g.addColorStop(1.0, 'rgba(194, 203, 216, 0.92)');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 16, 100);
      const expectGradAt = (y: number, exp: [number, number, number, number]) => {
        const got = px(8, y);
        for (let c = 0; c < 4; c++) expect(Math.abs(got[c] - exp[c])).toBeLessThanOrEqual(1);
      };
      const aByte = Math.round(0.92 * 255);
      expectGradAt(0, [164, 174, 188, aByte]);
      expectGradAt(19, [183, 193, 205, aByte]); // midpoint between 0.0 and 0.38 (y+0.5 = 19.5 -> t=0.195)
      expectGradAt(38, [202, 211, 222, aByte]);
      expectGradAt(55, [192, 201, 214, aByte]); // midpoint between 0.38 and 0.72
      expectGradAt(72, [182, 192, 206, aByte]);
      expectGradAt(86, [188, 198, 211, aByte]); // midpoint between 0.72 and 1.0
      expectGradAt(99, [194, 203, 216, aByte]);
    }

    // D. Stroke: horizontal and diagonal 45-deg lines — coverage inside width, zero outside & beyond butt caps
    {
      const { ctx, px } = makeTestCanvas(80, 80);
      ctx.lineCap = 'butt';
      ctx.strokeStyle = 'rgba(210, 220, 230, 1.0)';
      ctx.lineWidth = 6;
      ctx.beginPath(); ctx.moveTo(10, 20); ctx.lineTo(60, 20); ctx.stroke();
      expect(px(35, 20)).toEqual([210, 220, 230, 255]);
      expect(px(35, 18)[3]).toBe(255);
      expect(px(35, 15)[3]).toBe(0);
      expect(px(6, 20)[3]).toBe(0);
      expect(px(64, 20)[3]).toBe(0);

      ctx.beginPath(); ctx.moveTo(12, 36); ctx.lineTo(52, 76); ctx.stroke();
      expect(px(32, 56)).toEqual([210, 220, 230, 255]);
      expect(px(32, 50)[3]).toBe(0);
      expect(px(8, 32)[3]).toBe(0);
    }

    // E. Alpha composition: two semi-transparent source-over layers vs exact analytical Porter-Duff formula
    {
      const { ctx, px } = makeTestCanvas(16, 16);
      ctx.fillStyle = 'rgba(214, 222, 234, 0.62)';
      ctx.fillRect(0, 0, 16, 16);
      ctx.fillStyle = 'rgba(182, 192, 206, 0.92)';
      ctx.fillRect(0, 0, 16, 16);
      const a1 = 0.62, a2 = 0.92;
      const outA = a2 + a1 * (1 - a2);
      const blendCh = (c1: number, c2: number) => Math.round((c2 * a2 + c1 * a1 * (1 - a2)) / outA);
      const exp: [number, number, number, number] = [blendCh(214, 182), blendCh(222, 192), blendCh(234, 206), Math.round(outA * 255)];
      const got = px(8, 8);
      for (let c = 0; c < 4; c++) expect(Math.abs(got[c] - exp[c])).toBeLessThanOrEqual(1);
    }
  });
});

describe('ARC-096 - Engraving Visibility and Downsampled Readability', () => {
  beforeEach(() => {
    ensureCanvas2dMock({ rasterizeVectorPaths: true });
    clearStaticTextureCache();
    clearThemeTextureCache();
  });

  afterEach(() => {
    ensureCanvas2dMock({ rasterizeVectorPaths: false });
    clearStaticTextureCache();
    clearThemeTextureCache();
  });

  const srgbByteToLinear = (byteVal: number): number => {
    const c = Math.max(0, Math.min(1, byteVal / 255));
    return c <= 0.04045 ? c / 12.92 : Math.pow((c + 0.055) / 1.055, 2.4);
  };

  const rec709LinearY = (rByte: number, gByte: number, bByte: number): number =>
    0.2126 * srgbByteToLinear(rByte) + 0.7152 * srgbByteToLinear(gByte) + 0.0722 * srgbByteToLinear(bByte);

  const BG_ANODIZED_RGB: readonly [number, number, number] = [0x3f, 0x40, 0x42]; // #3f4042
  const BG_LIN_RGB: readonly [number, number, number] = [
    srgbByteToLinear(BG_ANODIZED_RGB[0]),
    srgbByteToLinear(BG_ANODIZED_RGB[1]),
    srgbByteToLinear(BG_ANODIZED_RGB[2]),
  ];
  const BG_LIN_Y = 0.2126 * BG_LIN_RGB[0] + 0.7152 * BG_LIN_RGB[1] + 0.0722 * BG_LIN_RGB[2];

  it('verifies Rec.709 photometric calibration (1024 gradient samples), source ceilings, stroke counts, and zero counter/exterior leakage', () => {
    // Exact Rec.709 1024-sample gradient integration at t_i = (i + 0.5) / 1024, i = 0..1023
    const stops = [
      { t: 0.0, rgb: [164, 174, 188] as const },
      { t: 0.38, rgb: [202, 211, 222] as const },
      { t: 0.72, rgb: [182, 192, 206] as const },
      { t: 1.0, rgb: [194, 203, 216] as const },
    ];
    let faceYSum = 0;
    for (let i = 0; i < 1024; i++) {
      const t = (i + 0.5) / 1024;
      let lo = stops[0], hi = stops[stops.length - 1];
      for (let s = 0; s < stops.length - 1; s++) {
        if (t >= stops[s].t && t <= stops[s + 1].t) { lo = stops[s]; hi = stops[s + 1]; break; }
      }
      const u = (t - lo.t) / (hi.t - lo.t);
      const r = lo.rgb[0] + (hi.rgb[0] - lo.rgb[0]) * u;
      const g = lo.rgb[1] + (hi.rgb[1] - lo.rgb[1]) * u;
      const b = lo.rgb[2] + (hi.rgb[2] - lo.rgb[2]) * u;
      faceYSum += rec709LinearY(r, g, b);
    }
    const faceMeanY = faceYSum / 1024;
    expect(faceMeanY).toBeCloseTo(0.5533, 3);
    expect(faceMeanY * 0.92).toBeCloseTo(0.5090, 3);
    expect(faceMeanY * 0.92 * 0.90).toBeCloseTo(0.4581, 3);
    expect(faceMeanY * 0.92 * 0.90).toBeGreaterThan(0.3173); // > ARC-094 (0.3173) and ARC-095 (0.2701)

    const catchY = rec709LinearY(214, 222, 234);
    expect(catchY).toBeCloseTo(0.7248, 3);
    expect(catchY * 0.62).toBeCloseTo(0.4494, 3);
    expect(catchY * 0.62 * 0.90).toBeCloseTo(0.4044, 3);
    expect(BG_LIN_Y).toBeCloseTo(0.0512, 3);

    // Rasterize real 1024x320 PBR maps with software rasterizer enabled
    const maps = buildArcCenterLogoPbrMaps(1024);
    const logoCanvas = (globalThis as any).__arcLastCanvas;
    const clippedStrokes = logoCanvas.__strokes.filter((s: any) => s.clipDepth >= 1);
    const unclippedStrokes = logoCanvas.__strokes.filter((s: any) => s.clipDepth === 0);
    expect(unclippedStrokes.length).toBe(6);
    expect(clippedStrokes.length).toBe(109); // 11 macro + 34 micro + 64 scratch

    // Verify source RGB ceilings on separate masks: Face gradient <= 222, Catchlight-only <= 234, Exterior alpha === 0
    for (const stop of logoCanvas.__linearGradients[0].stops) {
      const m = stop.color.match(/rgba\(\s*(\d+),\s*(\d+),\s*(\d+),\s*([\d.]+)\s*\)/);
      expect(Math.max(Number(m![1]), Number(m![2]), Number(m![3]))).toBeLessThanOrEqual(222);
    }

    const albedo = (maps.albedo.image as any).data as Uint8Array;
    const prepped = ARC_LOGO_ELEMENTS.map((el) => ({
      groove: buildValidatedGrooveContours(el, 1),
      face: el.contours,
      catchC: el.contours.map((c) => c.map(([x, y]): EngravingPt2 => [x, y + 3.0])),
    }));

    let maxCatchOnlyRgb = 0;
    let catchOnlyCount = 0;
    let faceCount = 0;
    let faceAlphaMin = 255;
    let exteriorNonZeroAlpha = 0;
    let grooveOnlyYSum = 0;
    let grooveOnlyCount = 0;
    let faceYSumRaster = 0;

    for (let y = 0; y < 320; y++) {
      for (let x = 0; x < 1024; x++) {
        const px = x + 0.5, py = y + 0.5;
        let inG = false, inF = false, inC = false;
        for (let ei = 0; ei < prepped.length; ei++) {
          const p = prepped[ei];
          if (!inG && pointInCompoundEvenOdd(px, py, p.groove)) inG = true;
          if (!inF && pointInCompoundEvenOdd(px, py, p.face)) inF = true;
          if (!inC && pointInCompoundEvenOdd(px, py, p.catchC)) inC = true;
        }
        const i = (y * 1024 + x) * 4;
        const r = albedo[i], g = albedo[i + 1], b = albedo[i + 2], a = albedo[i + 3];
        if (!inG && !inF && !inC) {
          if (a !== 0) exteriorNonZeroAlpha++;
        } else if (inF) {
          faceCount++;
          if (a < faceAlphaMin) faceAlphaMin = a;
          faceYSumRaster += rec709LinearY(r, g, b);
        } else if (inC && !inF) {
          catchOnlyCount++;
          maxCatchOnlyRgb = Math.max(maxCatchOnlyRgb, r, g, b);
        } else if (inG && !inF && !inC) {
          grooveOnlyCount++;
          grooveOnlyYSum += rec709LinearY(r, g, b);
        }
      }
    }

    expect(exteriorNonZeroAlpha).toBe(0);
    expect(faceCount).toBeGreaterThan(20000);
    expect(faceAlphaMin).toBeGreaterThanOrEqual(234); // >= 0.92 * 255
    expect(catchOnlyCount).toBeGreaterThan(500);
    expect(maxCatchOnlyRgb).toBeLessThanOrEqual(234);
    expect(grooveOnlyCount).toBeGreaterThan(2000);
    expect(faceYSumRaster / faceCount).toBeGreaterThan(0.45);
    expect(grooveOnlyYSum / grooveOnlyCount).toBeLessThan(0.01);

    maps.albedo.dispose(); maps.normal.dispose(); maps.roughness.dispose();
  });

  it('verifies normal map edge types (straight, diagonal, corners), non-saturation, and 1024 <-> 2048 invariance', () => {
    const maps1024 = buildArcCenterLogoPbrMaps(1024);
    const maps2048 = buildArcCenterLogoPbrMaps(2048);
    const n1024 = (maps1024.normal.image as any).data as Uint8Array;
    const n2048 = (maps2048.normal.image as any).data as Uint8Array;

    // Zero 8-bit saturation on active bevel/engraved pixels (0 < R,G < 255 and B > 128)
    let saturatedRg = 0;
    let invalidB = 0;
    for (let i = 0; i < n1024.length; i += 4) {
      if (n1024[i] === 0 || n1024[i] === 255 || n1024[i + 1] === 0 || n1024[i + 1] === 255) saturatedRg++;
      if (n1024[i + 2] <= 128) invalidB++;
    }
    expect(saturatedRg).toBe(0);
    expect(invalidB).toBe(0);

    // 1. Straight vertical bevel (R stem left wall y=250, scratch-free row, x=392..412): R in [200..218], B in [218..228]
    let maxVertR = 128, minVertB = 255;
    for (let x = 392; x <= 412; x++) {
      const i = (250 * 1024 + x) * 4;
      if (n1024[i] > maxVertR) maxVertR = n1024[i];
      if (n1024[i + 2] < minVertB) minVertB = n1024[i + 2];
    }
    expect(maxVertR).toBeGreaterThanOrEqual(200);
    expect(maxVertR).toBeLessThanOrEqual(218);
    expect(minVertB).toBeGreaterThanOrEqual(218);
    expect(minVertB).toBeLessThanOrEqual(228);

    // 2. Straight horizontal bevel (C top arm top wall x=775, y=32..52): G < 80, B in [218..228]
    let minHorizG = 128, minHorizB = 255;
    for (let y = 32; y <= 52; y++) {
      const i = (y * 1024 + 775) * 4;
      if (n1024[i + 1] < minHorizG) minHorizG = n1024[i + 1];
      if (n1024[i + 2] < minHorizB) minHorizB = n1024[i + 2];
    }
    expect(minHorizG).toBeGreaterThanOrEqual(38);
    expect(minHorizG).toBeLessThanOrEqual(56);
    expect(minHorizB).toBeGreaterThanOrEqual(218);
    expect(minHorizB).toBeLessThanOrEqual(228);

    // 3. Diagonal bevel (A left outer leg y=160, x=126..148): strong combined X and Y tilt
    let maxDiagX = 0, maxDiagY = 0;
    for (let x = 126; x <= 148; x++) {
      const i = (160 * 1024 + x) * 4;
      maxDiagX = Math.max(maxDiagX, Math.abs(n1024[i] - 128));
      maxDiagY = Math.max(maxDiagY, Math.abs(n1024[i + 1] - 128));
    }
    expect(maxDiagX).toBeGreaterThan(55);
    expect(maxDiagY).toBeGreaterThan(15);

    // 4. Corner region (R top-left corner x=392..408, y=34..50): valid non-saturated compound slope (B > 180)
    let cornerMinB = 255;
    for (let y = 34; y <= 50; y++) {
      for (let x = 392; x <= 408; x++) {
        cornerMinB = Math.min(cornerMinB, n1024[(y * 1024 + x) * 4 + 2]);
      }
    }
    expect(cornerMinB).toBeGreaterThan(180);
    expect(cornerMinB).toBeLessThan(245);

    // 5. 1024 <-> 2048 effective tilt invariance <= 2% on straight vertical bevel span (R stem y=240..265 vs 480..530)
    const meanPeakTiltSpan = (buf: Uint8Array, W: number, y0: number, y1: number, x0: number, x1: number) => {
      let sumDeg = 0, cnt = 0;
      for (let yRow = y0; yRow <= y1; yRow++) {
        let maxTan = 0;
        for (let x = x0; x <= x1; x++) {
          const i = (yRow * W + x) * 4;
          const nx = (buf[i] / 255) * 2 - 1;
          const ny = (buf[i + 1] / 255) * 2 - 1;
          const nz = Math.max(1e-4, (buf[i + 2] / 255) * 2 - 1);
          const effTan = ARC_LOGO_BASE_NORMAL_SCALE * (Math.hypot(nx, ny) / nz);
          if (effTan > maxTan) maxTan = effTan;
        }
        sumDeg += (Math.atan(maxTan) * 180) / Math.PI;
        cnt++;
      }
      return sumDeg / cnt;
    };
    const deg1024 = meanPeakTiltSpan(n1024, 1024, 240, 265, 392, 412);
    const deg2048 = meanPeakTiltSpan(n2048, 2048, 480, 530, 784, 824);
    expect(Math.abs(deg2048 - deg1024) / deg1024).toBeLessThanOrEqual(0.02);

    maps1024.albedo.dispose(); maps1024.normal.dispose(); maps1024.roughness.dispose();
    maps2048.albedo.dispose(); maps2048.normal.dispose(); maps2048.roughness.dispose();
  });

  it('verifies two-level readability (96x30 & 128x40) via Model A (exact fractional Area-Box) and Model B (Trilinear L3/L4), 4-phase stability, and 1024<->2048 consistency', () => {
    // Explicit disclaimer: CPU Model A & Model B verify photometric/geometric downsampling & 4-phase subpixel stability.
    // Final GPU GGX/PMREM/ACES/Bloom appearance & absence of visual moire remain Windows/WebGL2 visual acceptance criteria.
    const maps1024 = buildArcCenterLogoPbrMaps(1024);
    const maps2048 = buildArcCenterLogoPbrMaps(2048);
    const a1024 = (maps1024.albedo.image as any).data as Uint8Array;
    const n1024 = (maps1024.normal.image as any).data as Uint8Array;
    const r1024 = (maps1024.roughness.image as any).data as Uint8Array;
    const a2048 = (maps2048.albedo.image as any).data as Uint8Array;
    const n2048 = (maps2048.normal.image as any).data as Uint8Array;
    const r2048 = (maps2048.roughness.image as any).data as Uint8Array;

    // Pre-convert Albedo L0 to linear RGBA float (RGB converted sRGB->linear, alpha kept separate)
    const toLinearRgba = (srgb: Uint8Array): Float32Array => {
      const out = new Float32Array(srgb.length);
      for (let i = 0; i < srgb.length; i += 4) {
        out[i] = srgbByteToLinear(srgb[i]);
        out[i + 1] = srgbByteToLinear(srgb[i + 1]);
        out[i + 2] = srgbByteToLinear(srgb[i + 2]);
        out[i + 3] = srgb[i + 3] / 255;
      }
      return out;
    };
    const linA1024 = toLinearRgba(a1024);
    const linA2048 = toLinearRgba(a2048);

    // Model A: Exact fractional Area-Box integration over [ox*sx, (ox+1)*sx] x [oy*sy, (oy+1)*sy]
    const areaBoxSampleFloat4 = (src: Float32Array, sw: number, sh: number, dw: number, dh: number): Float32Array => {
      const dst = new Float32Array(dw * dh * 4);
      const sx = sw / dw, sy = sh / dh;
      for (let dy = 0; dy < dh; dy++) {
        const y0 = dy * sy, y1 = (dy + 1) * sy;
        const iy0 = Math.floor(y0), iy1 = Math.min(sh - 1, Math.ceil(y1) - 1);
        for (let dx = 0; dx < dw; dx++) {
          const x0 = dx * sx, x1 = (dx + 1) * sx;
          const ix0 = Math.floor(x0), ix1 = Math.min(sw - 1, Math.ceil(x1) - 1);
          let c0 = 0, c1 = 0, c2 = 0, c3 = 0, wSum = 0;
          for (let py = iy0; py <= iy1; py++) {
            const wy = Math.min(y1, py + 1) - Math.max(y0, py);
            if (wy <= 0) continue;
            const row = py * sw;
            for (let px = ix0; px <= ix1; px++) {
              const wx = Math.min(x1, px + 1) - Math.max(x0, px);
              if (wx <= 0) continue;
              const wt = wx * wy;
              const si = (row + px) * 4;
              c0 += src[si] * wt; c1 += src[si + 1] * wt; c2 += src[si + 2] * wt; c3 += src[si + 3] * wt;
              wSum += wt;
            }
          }
          const di = (dy * dw + dx) * 4;
          const invW = wSum > 0 ? 1 / wSum : 1;
          dst[di] = c0 * invW; dst[di + 1] = c1 * invW; dst[di + 2] = c2 * invW; dst[di + 3] = c3 * invW;
        }
      }
      return dst;
    };

    const areaBoxSampleBytes = (src: Uint8Array, sw: number, sh: number, dw: number, dh: number): Float32Array => {
      const f = new Float32Array(src.length);
      for (let i = 0; i < src.length; i++) f[i] = src[i];
      return areaBoxSampleFloat4(f, sw, sh, dw, dh);
    };

    // Model B: Mip pyramid + trilinear sampling (hardware-oriented: encoded normal RGB averaged without intermediate renormalization)
    const buildFloatMipChain = (l0: Float32Array, w: number, h: number) => {
      const chain: Array<{ data: Float32Array; w: number; h: number }> = [{ data: l0, w, h }];
      while (chain[chain.length - 1].w > 1 || chain[chain.length - 1].h > 1) {
        const prev = chain[chain.length - 1];
        const nw = Math.max(1, prev.w >> 1), nh = Math.max(1, prev.h >> 1);
        const dst = new Float32Array(nw * nh * 4);
        for (let y = 0; y < nh; y++) {
          const sy0 = Math.min(prev.h - 1, y * 2), sy1 = Math.min(prev.h - 1, sy0 + 1);
          for (let x = 0; x < nw; x++) {
            const sx0 = Math.min(prev.w - 1, x * 2), sx1 = Math.min(prev.w - 1, sx0 + 1);
            const i00 = (sy0 * prev.w + sx0) * 4, i10 = (sy0 * prev.w + sx1) * 4;
            const i01 = (sy1 * prev.w + sx0) * 4, i11 = (sy1 * prev.w + sx1) * 4;
            const o = (y * nw + x) * 4;
            for (let c = 0; c < 4; c++) dst[o + c] = 0.25 * (prev.data[i00 + c] + prev.data[i10 + c] + prev.data[i01 + c] + prev.data[i11 + c]);
          }
        }
        chain.push({ data: dst, w: nw, h: nh });
      }
      return chain;
    };

    const bytesToFloat4 = (src: Uint8Array): Float32Array => {
      const out = new Float32Array(src.length);
      for (let i = 0; i < src.length; i++) out[i] = src[i];
      return out;
    };

    const bilinearAt = (lvl: { data: Float32Array; w: number; h: number }, u: number, v: number): [number, number, number, number] => {
      const fx = Math.max(0, Math.min(lvl.w - 1, u * lvl.w - 0.5));
      const fy = Math.max(0, Math.min(lvl.h - 1, v * lvl.h - 0.5));
      const x0 = Math.floor(fx), x1 = Math.min(lvl.w - 1, x0 + 1), tx = fx - x0;
      const y0 = Math.floor(fy), y1 = Math.min(lvl.h - 1, y0 + 1), ty = fy - y0;
      const i00 = (y0 * lvl.w + x0) * 4, i10 = (y0 * lvl.w + x1) * 4;
      const i01 = (y1 * lvl.w + x0) * 4, i11 = (y1 * lvl.w + x1) * 4;
      const out: [number, number, number, number] = [0, 0, 0, 0];
      for (let c = 0; c < 4; c++) {
        const top = lvl.data[i00 + c] * (1 - tx) + lvl.data[i10 + c] * tx;
        const bot = lvl.data[i01 + c] * (1 - tx) + lvl.data[i11 + c] * tx;
        out[c] = top * (1 - ty) + bot * ty;
      }
      return out;
    };

    const trilinearGrid = (
      chain: Array<{ data: Float32Array; w: number; h: number }>,
      dw: number, dh: number, phaseX = 0, phaseY = 0
    ): Float32Array => {
      const lod = Math.log2(chain[0].w / dw);
      const loIdx = Math.floor(lod);
      const hiIdx = Math.min(chain.length - 1, loIdx + 1);
      const frac = lod - loIdx;
      const out = new Float32Array(dw * dh * 4);
      for (let y = 0; y < dh; y++) {
        const v = (y + 0.5 + phaseY) / dh;
        for (let x = 0; x < dw; x++) {
          const u = (x + 0.5 + phaseX) / dw;
          const s0 = bilinearAt(chain[loIdx], u, v);
          const s1 = bilinearAt(chain[hiIdx], u, v);
          const o = (y * dw + x) * 4;
          for (let c = 0; c < 4; c++) out[o + c] = s0[c] + (s1[c] - s0[c]) * frac;
        }
      }
      return out;
    };

    const compositeLinearLuminance = (linRgba: Float32Array, idx4: number): number => {
      const aEff = Math.max(0, Math.min(1, linRgba[idx4 + 3] * 0.90));
      const r = linRgba[idx4] * aEff + BG_LIN_RGB[0] * (1 - aEff);
      const g = linRgba[idx4 + 1] * aEff + BG_LIN_RGB[1] * (1 - aEff);
      const b = linRgba[idx4 + 2] * aEff + BG_LIN_RGB[2] * (1 - aEff);
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };

    const decodeNormalTiltDeg = (encRgba: Float32Array, idx4: number): number => {
      const nx = ((encRgba[idx4] / 255) * 2 - 1) * ARC_LOGO_BASE_NORMAL_SCALE;
      const ny = ((encRgba[idx4 + 1] / 255) * 2 - 1) * ARC_LOGO_BASE_NORMAL_SCALE;
      const nz = Math.max(1e-4, (encRgba[idx4 + 2] / 255) * 2 - 1);
      const len = Math.hypot(nx, ny, nz);
      const cosTheta = Math.max(-1, Math.min(1, nz / len));
      return (Math.acos(cosTheta) * 180) / Math.PI;
    };

    // Build Model A grids (96x30 and 128x40) and Model B mip chains (1024 and 2048)
    const modA96_A = areaBoxSampleFloat4(linA1024, 1024, 320, 96, 30);
    const modA96_N = areaBoxSampleBytes(n1024, 1024, 320, 96, 30);
    const modA96_R = areaBoxSampleBytes(r1024, 1024, 320, 96, 30);

    const modA128_A = areaBoxSampleFloat4(linA1024, 1024, 320, 128, 40);
    const modA128_N = areaBoxSampleBytes(n1024, 1024, 320, 128, 40);
    const modA128_R = areaBoxSampleBytes(r1024, 1024, 320, 128, 40);

    const modA128_A_2048 = areaBoxSampleFloat4(linA2048, 2048, 640, 128, 40);
    const modA128_R_2048 = areaBoxSampleBytes(r2048, 2048, 640, 128, 40);

    const aChain1024 = buildFloatMipChain(linA1024, 1024, 320);
    const nChain1024 = buildFloatMipChain(bytesToFloat4(n1024), 1024, 320);
    const rChain1024 = buildFloatMipChain(bytesToFloat4(r1024), 1024, 320);
    const aChain2048 = buildFloatMipChain(linA2048, 2048, 640);
    const rChain2048 = buildFloatMipChain(bytesToFloat4(r2048), 2048, 640);

    const modB96_A = trilinearGrid(aChain1024, 96, 30, 0, 0);
    const modB96_N = trilinearGrid(nChain1024, 96, 30, 0, 0);
    const modB96_R = trilinearGrid(rChain1024, 96, 30, 0, 0);
    const modB96_A_2048 = trilinearGrid(aChain2048, 96, 30, 0, 0);
    const modB96_R_2048 = trilinearGrid(rChain2048, 96, 30, 0, 0);

    const preppedFace = ARC_LOGO_ELEMENTS.map((el) => el.contours);
    const isInteriorFaceCell = (gx: number, gy: number, gw: number, gh: number, phaseX = 0, phaseY = 0): boolean => {
      const bx = ((gx + 0.5 + phaseX) / gw) * 1024;
      const by = ((gy + 0.5 + phaseY) / gh) * 320;
      const padX = (1024 / gw) * 0.55;
      const padY = (320 / gh) * 0.55;
      for (const contours of preppedFace) {
        if (
          pointInCompoundEvenOdd(bx, by, contours) &&
          pointInCompoundEvenOdd(bx - padX, by, contours) &&
          pointInCompoundEvenOdd(bx + padX, by, contours) &&
          pointInCompoundEvenOdd(bx, by - padY, contours) &&
          pointInCompoundEvenOdd(bx, by + padY, contours)
        ) {
          return true;
        }
      }
      return false;
    };

    const analyzeGrid = (alb: Float32Array, nrm: Float32Array, rgh: Float32Array, gw: number, gh: number, phaseX = 0, phaseY = 0) => {
      const faceLums: number[] = [];
      let maxTiltDeg = 0, minRough = 255, maxRough = 0;
      for (let y = 0; y < gh; y++) {
        for (let x = 0; x < gw; x++) {
          const i4 = (y * gw + x) * 4;
          const tilt = decodeNormalTiltDeg(nrm, i4);
          if (tilt > maxTiltDeg) maxTiltDeg = tilt;
          const rG = rgh[i4 + 1];
          if (rG < minRough) minRough = rG;
          if (rG > maxRough) maxRough = rG;
          if (isInteriorFaceCell(x, y, gw, gh, phaseX, phaseY)) {
            faceLums.push(compositeLinearLuminance(alb, i4));
          }
        }
      }
      const meanFaceY = faceLums.reduce((s, v) => s + v, 0) / Math.max(1, faceLums.length);
      const varFaceY = faceLums.reduce((s, v) => s + (v - meanFaceY) * (v - meanFaceY), 0) / Math.max(1, faceLums.length);
      return { count: faceLums.length, meanFaceY, stdFaceY: Math.sqrt(varFaceY), maxTiltDeg, roughRange: maxRough - minRough };
    };

    const statsA96 = analyzeGrid(modA96_A, modA96_N, modA96_R, 96, 30);
    const statsB96 = analyzeGrid(modB96_A, modB96_N, modB96_R, 96, 30);
    const statsA128 = analyzeGrid(modA128_A, modA128_N, modA128_R, 128, 40);

    // Level 1 (96x30) checks on both Model A and Model B
    for (const [label, st, alb] of [['ModelA-96', statsA96, modA96_A], ['ModelB-96', statsB96, modB96_A]] as const) {
      expect(st.count, `${label} face interior cell count`).toBeGreaterThan(80);
      expect(st.meanFaceY / BG_LIN_Y, `${label} Face-vs-anodizedBlack contrast`).toBeGreaterThan(5.0);
      expect(st.stdFaceY, `${label} non-collapsed face texture variation`).toBeGreaterThan(0.01);
      expect(st.maxTiltDeg, `${label} surviving normal bevel tilt`).toBeGreaterThan(4.0);
      expect(st.roughRange, `${label} surviving roughness zone contrast`).toBeGreaterThan(50);

      // Open interior counters (A counter, R bowl counter, C opening) remain near background and clearly darker than face
      const counterPts: Array<[number, number]> = [[200, 145], [480, 108], [773, 162]];
      for (const [cx, cy] of counterPts) {
        const gx = Math.floor((cx / 1024) * 96);
        const gy = Math.floor((cy / 320) * 30);
        const counterY = compositeLinearLuminance(alb, (gy * 96 + gx) * 4);
        expect(counterY, `${label} open counter (${cx},${cy})`).toBeLessThan(st.meanFaceY * 0.45);
      }

      // Groove lip above R top bar stays darker than metallic face
      const gxR = Math.floor((470 / 1024) * 96);
      const gyGroove = Math.floor((37 / 320) * 30);
      const grooveY = compositeLinearLuminance(alb, (gyGroove * 96 + gxR) * 4);
      expect(grooveY, `${label} groove darker than face`).toBeLessThan(st.meanFaceY * 0.70);
    }

    // Level 2 (128x40): stronger bevel tilt & detail preservation than 96x30, plus measurable Tier 1 & Tier 2 scratch contrast
    expect(statsA128.maxTiltDeg).toBeGreaterThan(statsA96.maxTiltDeg);
    expect(statsA128.roughRange).toBeGreaterThanOrEqual(statsA96.roughRange);

    const scratches = generateArcLogoScratches(1);
    const measureScratchTierSignalAt128 = (tier: 1 | 2) => {
      let maxDelta = 0;
      for (const sc of scratches) {
        if (sc.tier !== tier) continue;
        const cx = 0.5 * (sc.x0 + sc.x1), cy = 0.5 * (sc.y0 + sc.y1);
        const el = ARC_LOGO_ELEMENTS.find((e) => e.id === sc.elementId)!;
        if (!pointInCompoundEvenOdd(cx, cy, el.contours)) continue;
        const gx = Math.max(1, Math.min(126, Math.floor((cx / 1024) * 128)));
        const gy = Math.max(1, Math.min(38, Math.floor((cy / 320) * 40)));
        const centerR = modA128_R[(gy * 128 + gx) * 4 + 1];
        const nbAvgR = 0.25 * (
          modA128_R[(gy * 128 + (gx - 1)) * 4 + 1] +
          modA128_R[(gy * 128 + (gx + 1)) * 4 + 1] +
          modA128_R[((gy - 1) * 128 + gx) * 4 + 1] +
          modA128_R[((gy + 1) * 128 + gx) * 4 + 1]
        );
        maxDelta = Math.max(maxDelta, Math.abs(nbAvgR - centerR));
      }
      return maxDelta;
    };
    expect(measureScratchTierSignalAt128(1)).toBeGreaterThan(4.0);
    expect(measureScratchTierSignalAt128(2)).toBeGreaterThan(1.5);

    // 1024 <-> 2048 downsampled consistency (Model B L3/L4 vs L4/L5 at 96x30 and Model A at 128x40)
    const statsB96_2048 = analyzeGrid(modB96_A_2048, modB96_N, modB96_R_2048, 96, 30);
    const statsA128_2048 = analyzeGrid(modA128_A_2048, modA128_N, modA128_R_2048, 128, 40);
    expect(Math.abs(statsB96_2048.meanFaceY - statsB96.meanFaceY) / statsB96.meanFaceY).toBeLessThan(0.03);
    expect(Math.abs(statsA128_2048.meanFaceY - statsA128.meanFaceY) / statsA128.meanFaceY).toBeLessThan(0.03);

    // 4-Phase Stability at 96x30 (subpixel phase shifts (0,0), (0.5,0), (0,0.5), (0.5,0.5) in output pixels)
    // Verifies sampling phase stability only (NOT visual moire proof on GPU)
    const phases: Array<[number, number]> = [[0, 0], [0.5, 0], [0, 0.5], [0.5, 0.5]];
    const phaseMeans: number[] = [];
    const phaseStds: number[] = [];
    for (const [pxShift, pyShift] of phases) {
      const gridA = trilinearGrid(aChain1024, 96, 30, pxShift, pyShift);
      const st = analyzeGrid(gridA, modB96_N, modB96_R, 96, 30, pxShift, pyShift);
      phaseMeans.push(st.meanFaceY);
      phaseStds.push(st.stdFaceY);
    }
    const minMean = Math.min(...phaseMeans), maxMean = Math.max(...phaseMeans);
    const minStd = Math.min(...phaseStds), maxStd = Math.max(...phaseStds);
    expect((maxMean - minMean) / ((minMean + maxMean) * 0.5)).toBeLessThan(0.03);
    expect(minStd).toBeGreaterThan(0.005);
    expect(maxStd / minStd).toBeLessThanOrEqual(2.0);

    maps1024.albedo.dispose(); maps1024.normal.dispose(); maps1024.roughness.dispose();
    maps2048.albedo.dispose(); maps2048.normal.dispose(); maps2048.roughness.dispose();
  }, 15000);
});



