import * as THREE from 'three';

export type Pt2 = readonly [number, number];
export type ArcLogoElementId = 'A' | 'dot1' | 'R' | 'dot2' | 'C' | 'dot3';
export interface VectorGlyphElement { readonly id: ArcLogoElementId; readonly contours: readonly (readonly Pt2[])[]; }
export interface ArcCenterLogoPbrMaps { albedo: THREE.DataTexture; normal: THREE.DataTexture; roughness: THREE.DataTexture; }
export interface EngravingScratch {
  readonly index: number; readonly elementId: ArcLogoElementId; readonly tier: 1 | 2;
  readonly x0: number; readonly y0: number; readonly x1: number; readonly y1: number;
  readonly length: number; readonly tx: number; readonly ty: number; readonly width: number; readonly hw: number;
  readonly depthScene: number; readonly ampH: number; readonly rScratch: number;
}

// ARC_LOGO_GROOVE_DEPTH controls simulated height-field/Normal Map relief amplitude only (ARC-093 geometry unchanged)
export const ARC_LOGO_PLANE_WIDTH = 1.16, ARC_LOGO_PLANE_HEIGHT = 0.3625, ARC_LOGO_GROOVE_DEPTH = 0.0036;
export const ARC_LOGO_BASE_NORMAL_SCALE = 0.56, ARC_LOGO_BEVEL_TEXELS_BASE = 9.5, ARC_LOGO_PRNG_SEED = 0x5A3C91E7;
const GROOVE_HALF_STROKE_BASE = 3.5, GROOVE_Y_OFFSET_BASE = -3.5, CATCHLIGHT_Y_OFFSET_BASE = 3.0, GROOVE_MITER_LIMIT = 4;

const makeDot = (x: number): readonly Pt2[] => [
  [x + 8, 248], [x + 26, 248], [x + 34, 256], [x + 34, 274], [x + 26, 282], [x + 8, 282], [x, 274], [x, 256],
];

// Authoritative ARC-094 industrial geometric contours on 1024x320 (16:5) base grid (centered at X=512, Y=42..282)
export const ARC_LOGO_ELEMENTS: readonly VectorGlyphElement[] = [
  { id: 'A', contours: [
    [[169, 42], [231, 42], [302, 282], [267, 282], [247.77, 217], [152.23, 217], [133, 282], [98, 282]],
    [[194.83, 73], [205.17, 73], [238.60, 186], [161.40, 186]],
  ] },
  { id: 'dot1', contours: [makeDot(328)] },
  { id: 'R', contours: [
    [[398, 42], [542, 42], [576, 76], [576, 140], [542, 174], [584, 282], [548, 282], [506, 174], [432, 174], [432, 282], [398, 282]],
    [[432, 73], [526, 73], [542, 89], [542, 127], [526, 143], [432, 143]],
  ] },
  { id: 'dot2', contours: [makeDot(610)] },
  { id: 'C', contours: [[
    [716, 42], [834, 42], [866, 74], [866, 106], [832, 106], [832, 87], [818, 73], [732, 73], [714, 91], [714, 233],
    [732, 251], [818, 251], [832, 237], [832, 218], [866, 218], [866, 250], [834, 282], [716, 282], [680, 246], [680, 78],
  ]] },
  { id: 'dot3', contours: [makeDot(892)] },
];

const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v);
const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;
const smoothstepRange = (e0: number, e1: number, x: number): number => { const c = clamp((x - e0) / (e1 - e0), 0, 1); return c * c * (3 - 2 * c); };
function signedArea2(pts: readonly Pt2[]): number {
  let s = 0;
  for (let i = 0; i < pts.length; i++) { const a = pts[i], b = pts[(i + 1) % pts.length]; s += a[0] * b[1] - b[0] * a[1]; }
  return s;
}
function pointInRing(x: number, y: number, ring: readonly Pt2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const xi = ring[i][0], yi = ring[i][1], xj = ring[j][0], yj = ring[j][1];
    if ((yi > y) !== (yj > y) && x < ((xj - xi) * (y - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}
export function pointInCompoundEvenOdd(x: number, y: number, contours: readonly (readonly Pt2[])[]): boolean {
  let inside = false;
  for (let i = 0; i < contours.length; i++) if (pointInRing(x, y, contours[i])) inside = !inside;
  return inside;
}

function segmentsIntersectStrict(a: Pt2, b: Pt2, c: Pt2, d: Pt2): boolean {
  const cr = (p: Pt2, q: Pt2, r: Pt2) => (q[0] - p[0]) * (r[1] - p[1]) - (q[1] - p[1]) * (r[0] - p[0]);
  const d1 = cr(a, b, c), d2 = cr(a, b, d), d3 = cr(c, d, a), d4 = cr(c, d, b);
  if (((d1 > 1e-7 && d2 < -1e-7) || (d1 < -1e-7 && d2 > 1e-7)) && ((d3 > 1e-7 && d4 < -1e-7) || (d3 < -1e-7 && d4 > 1e-7))) return true;
  const on = (p: Pt2, q: Pt2, r: Pt2) => r[0] >= Math.min(p[0], q[0]) - 1e-7 && r[0] <= Math.max(p[0], q[0]) + 1e-7 && r[1] >= Math.min(p[1], q[1]) - 1e-7 && r[1] <= Math.max(p[1], q[1]) + 1e-7;
  return (Math.abs(d1) <= 1e-7 && on(a, b, c)) || (Math.abs(d2) <= 1e-7 && on(a, b, d)) || (Math.abs(d3) <= 1e-7 && on(c, d, a)) || (Math.abs(d4) <= 1e-7 && on(c, d, b));
}

function ringsIntersect(r1: readonly Pt2[], r2: readonly Pt2[], self = false): boolean {
  for (let i = 0; i < r1.length; i++) {
    const a = r1[i], b = r1[(i + 1) % r1.length], j0 = self ? i + 2 : 0;
    for (let j = j0; j < r2.length; j++) if (!(self && i === 0 && j === r2.length - 1) && segmentsIntersectStrict(a, b, r2[j], r2[(j + 1) % r2.length])) return true;
  }
  return false;
}
interface OffsetBuildResult { points: Pt2[]; edgeSpans: Array<[number, number, number, number]>; }
function buildOffsetContourInternal(contour: readonly Pt2[], signedOffset: number, miterLimit = GROOVE_MITER_LIMIT): OffsetBuildResult {
  const n = contour.length;
  if (n < 3) throw new Error('ARC-095 invalid contour: fewer than 3 vertices');
  const orientSign = signedArea2(contour) >= 0 ? 1 : -1;
  const tx = new Float64Array(n), ty = new Float64Array(n), nx = new Float64Array(n), ny = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const a = contour[i], b = contour[(i + 1) % n], ex = b[0] - a[0], ey = b[1] - a[1], len = Math.hypot(ex, ey);
    if (!Number.isFinite(len) || len <= 1e-9) throw new Error('ARC-095 invalid contour: degenerate edge');
    tx[i] = ex / len; ty[i] = ey / len; nx[i] = orientSign * ty[i]; ny[i] = -orientSign * tx[i];
  }
  const out: Pt2[] = [], startIdx = new Int32Array(n), endIdx = new Int32Array(n), absD = Math.abs(signedOffset);
  for (let i = 0; i < n; i++) {
    const prev = (i - 1 + n) % n, vx = contour[i][0], vy = contour[i][1];
    const ax = vx + signedOffset * nx[prev], ay = vy + signedOffset * ny[prev];
    const bx = vx + signedOffset * nx[i], by = vy + signedOffset * ny[i];
    const cross = tx[prev] * ty[i] - ty[prev] * tx[i], dot = tx[prev] * tx[i] + ty[prev] * ty[i];
    const pushOne = (p: Pt2) => { const idx = out.length; out.push(p); endIdx[prev] = idx; startIdx[i] = idx; };
    const pushBevel = () => { endIdx[prev] = out.length; out.push([ax, ay]); startIdx[i] = out.length; out.push([bx, by]); };
    if (Math.abs(cross) < 1e-6) { if (dot > 0) pushOne([0.5 * (ax + bx), 0.5 * (ay + by)]); else pushBevel(); }
    else {
      const s = ((bx - ax) * ty[i] - (by - ay) * tx[i]) / cross, mx = ax + s * tx[prev], my = ay + s * ty[prev];
      const miterRatio = absD > 1e-9 ? Math.hypot(mx - vx, my - vy) / absD : 0;
      if (signedOffset * orientSign * cross > 0 && miterRatio > miterLimit) pushBevel(); else pushOne([mx, my]);
    }
  }
  const edgeSpans: Array<[number, number, number, number]> = [];
  for (let i = 0; i < n; i++) edgeSpans.push([startIdx[i], endIdx[i], tx[i], ty[i]]);
  return { points: out, edgeSpans };
}
export function buildOffsetContour(contour: readonly Pt2[], signedOffset: number, miterLimit = GROOVE_MITER_LIMIT): Pt2[] { return buildOffsetContourInternal(contour, signedOffset, miterLimit).points; }
function assertValidSimpleRing(label: string, origAreaSign: number, res: OffsetBuildResult): void {
  const pts = res.points, fail = (msg: string) => { throw new Error(`ARC-095 invalid offset contour (${label}): ${msg}`); };
  if (pts.length < 3) fail('fewer than 3 vertices');
  for (const p of pts) if (!Number.isFinite(p[0]) || !Number.isFinite(p[1])) fail('non-finite coordinates');
  for (const [si, ei, otx, oty] of res.edgeSpans) if ((pts[ei][0] - pts[si][0]) * otx + (pts[ei][1] - pts[si][1]) * oty <= 1e-7) fail('inverted or collapsed edge');
  const a2 = signedArea2(pts);
  if (!Number.isFinite(a2) || Math.abs(a2) <= 1e-4 || (a2 > 0 ? 1 : -1) !== origAreaSign) fail('degenerate or inverted area');
  if (ringsIntersect(pts, pts, true)) fail('self-intersecting polygon');
}

export function buildValidatedGrooveContours(element: VectorGlyphElement, scale: number): Pt2[][] {
  if (element.contours.length === 0) throw new Error(`ARC-095 invalid element (${element.id}): empty contours`);
  const shiftY = GROOVE_Y_OFFSET_BASE * scale, halfStroke = GROOVE_HALF_STROKE_BASE * scale;
  const scaleShift = (ring: readonly Pt2[]): Pt2[] => ring.map(([x, y]) => [x * scale, y * scale + shiftY]);
  const origOuter = scaleShift(element.contours[0]);
  const outerRes = buildOffsetContourInternal(origOuter, +halfStroke, GROOVE_MITER_LIMIT);
  assertValidSimpleRing(`${element.id}:outer`, signedArea2(origOuter) >= 0 ? 1 : -1, outerRes);
  const holes: Pt2[][] = [];
  for (let hi = 1; hi < element.contours.length; hi++) {
    const origHole = scaleShift(element.contours[hi]);
    const holeRes = buildOffsetContourInternal(origHole, -halfStroke, GROOVE_MITER_LIMIT);
    assertValidSimpleRing(`${element.id}:hole${hi}`, signedArea2(origHole) >= 0 ? 1 : -1, holeRes);
    if (ringsIntersect(outerRes.points, holeRes.points)) throw new Error(`ARC-095 invalid offset contour (${element.id}:hole${hi}): intersects outer contour`);
    for (const pt of holeRes.points) if (!pointInRing(pt[0], pt[1], outerRes.points)) throw new Error(`ARC-095 invalid offset contour (${element.id}:hole${hi}): hole escapes outer contour`);
    for (let pj = 0; pj < holes.length; pj++) if (ringsIntersect(holes[pj], holeRes.points)) throw new Error(`ARC-095 invalid offset contour (${element.id}:hole${hi}): intersects sibling hole`);
    holes.push(holeRes.points);
  }
  return [outerRes.points, ...holes];
}

// Exact O(W*H) 2-pass squared-Euclidean Voronoi EDT with lexicographical tie-break (min d2 -> min sy -> min sx)
export function computeEdt2D(seeds: Uint8Array, width: number, height: number): { distSq: Float32Array; nearestIdx: Int32Array } {
  const total = width * height, INF = 1e20, rowDistSq = new Float32Array(total), rowSeedX = new Int32Array(total);
  for (let y = 0; y < height; y++) {
    const row = y * width;
    for (let x = 0, last = -1; x < width; x++) {
      if (seeds[row + x] !== 0) last = x;
      rowSeedX[row + x] = last; rowDistSq[row + x] = last >= 0 ? (x - last) * (x - last) : INF;
    }
    for (let x = width - 1, last = -1; x >= 0; x--) {
      if (seeds[row + x] !== 0) last = x;
      if (last >= 0) { const d2 = (last - x) * (last - x); if (d2 < rowDistSq[row + x]) { rowDistSq[row + x] = d2; rowSeedX[row + x] = last; } }
    }
  }
  const distSq = new Float32Array(total), nearestIdx = new Int32Array(total), v = new Int32Array(height), z = new Float64Array(height + 1);
  for (let x = 0; x < width; x++) {
    let k = -1;
    for (let q = 0; q < height; q++) {
      const fq = rowDistSq[q * width + x];
      if (fq >= INF * 0.5) continue;
      if (k < 0) { k = 0; v[0] = q; z[0] = -Infinity; z[1] = Infinity; continue; }
      let s = 0;
      while (k >= 0) { const r = v[k]; s = ((fq + q * q) - (rowDistSq[r * width + x] + r * r)) / (2 * (q - r)); if (s > z[k]) break; k--; }
      k++; v[k] = q; z[k] = k === 0 ? -Infinity : s; z[k + 1] = Infinity;
    }
    if (k < 0) { for (let y = 0; y < height; y++) { distSq[y * width + x] = INF; nearestIdx[y * width + x] = -1; } continue; }
    for (let y = 0, idx = 0; y < height; y++) {
      while (z[idx + 1] < y) idx++;
      const sy = v[idx], dy = y - sy;
      distSq[y * width + x] = dy * dy + rowDistSq[sy * width + x];
      nearestIdx[y * width + x] = sy * width + rowSeedX[sy * width + x];
    }
  }
  return { distSq, nearestIdx };
}

export function dilateTransparentEdgeRgb(rgba: Uint8Array, width: number, height: number): void {
  const total = width * height, seeds = new Uint8Array(total);
  let hasSeed = false;
  for (let i = 0; i < total; i++) if (rgba[i * 4 + 3] > 0) { seeds[i] = 1; hasSeed = true; }
  if (!hasSeed) return;
  const { nearestIdx } = computeEdt2D(seeds, width, height);
  for (let i = 0; i < total; i++) if (seeds[i] === 0 && nearestIdx[i] >= 0) {
    const d = i * 4, s = nearestIdx[i] * 4;
    rgba[d] = rgba[s]; rgba[d + 1] = rgba[s + 1]; rgba[d + 2] = rgba[s + 2]; rgba[d + 3] = 0;
  }
}
export function computeRasterSignedDistanceApprox(unionCov: Float32Array, width: number, height: number): Float32Array {
  const total = width * height, outsideSeeds = new Uint8Array(total), insideSeeds = new Uint8Array(total);
  for (let i = 0; i < total; i++) { if (unionCov[i] >= 0.5) insideSeeds[i] = 1; else outsideSeeds[i] = 1; }
  const toOutside = computeEdt2D(outsideSeeds, width, height).distSq, toInside = computeEdt2D(insideSeeds, width, height).distSq, sd = new Float32Array(total);
  for (let i = 0; i < total; i++) {
    const cov = unionCov[i];
    sd[i] = cov > 0 && cov < 1 ? cov - 0.5 : cov >= 1 ? Math.sqrt(toOutside[i]) - 0.5 : -(Math.sqrt(toInside[i]) - 0.5);
  }
  return sd;
}
export function generateArcLogoScratches(scale = 1): EngravingScratch[] {
  let state = ARC_LOGO_PRNG_SEED >>> 0;
  const nextFloat = (): number => ((state = (Math.imul(state, 1664525) + 1013904223) >>> 0) / 4294967296);
  const counts: Record<ArcLogoElementId, readonly [number, number]> = { A: [3, 5], dot1: [1, 1], R: [3, 6], dot2: [1, 1], C: [3, 6], dot3: [1, 1] };
  const scratches: EngravingScratch[] = [];
  for (const el of ARC_LOGO_ELEMENTS) {
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const pt of el.contours[0]) { if (pt[0] < minX) minX = pt[0]; if (pt[0] > maxX) maxX = pt[0]; if (pt[1] < minY) minY = pt[1]; if (pt[1] > maxY) maxY = pt[1]; }
    const elW = maxX - minX, elH = maxY - minY, isDot = el.id.startsWith('dot'), [t1, t2] = counts[el.id];
    for (const tier of [...Array<1>(t1).fill(1), ...Array<2>(t2).fill(2)]) {
      const uCx = nextFloat(), uCy = nextFloat(), uFam = nextFloat(), uAng = nextFloat(), uLen = nextFloat(), uWid = nextFloat(), uDep = nextFloat();
      const cx = (minX + 0.12 * elW + 0.76 * elW * uCx) * scale, cy = (minY + 0.12 * elH + 0.76 * elH * uCy) * scale;
      const rad = ((uFam < 0.70 ? -12 + 22 * uAng : uFam < 0.85 ? 18 + 24 * uAng : -38 + 18 * uAng) * Math.PI) / 180;
      const tx = Math.cos(rad), ty = Math.sin(rad);
      const length = (isDot ? (tier === 1 ? 28 + 18 * uLen : 18 + 12 * uLen) : (tier === 1 ? 85 + 100 * uLen : 45 + 55 * uLen)) * scale;
      const width = (isDot ? (tier === 1 ? 6.0 + 2.5 * uWid : 3.8 + 1.8 * uWid) : (tier === 1 ? 10.0 + 5.0 * uWid : 5.5 + 3.0 * uWid)) * scale;
      const depthScene = tier === 1 ? 0.00105 + 0.00045 * uDep : 0.00050 + 0.00030 * uDep;
      scratches.push({
        index: scratches.length, elementId: el.id, tier, x0: cx - 0.5 * length * tx, y0: cy - 0.5 * length * ty,
        x1: cx + 0.5 * length * tx, y1: cy + 0.5 * length * ty, length, tx, ty, width, hw: 0.5 * width,
        depthScene, ampH: depthScene / ARC_LOGO_GROOVE_DEPTH, rScratch: (tier === 1 ? 0.28 : 0.31) - 0.04 * uDep,
      });
    }
  }
  return scratches;
}

export function encodeHeightFieldToNormalBytes(
  heightField: Float32Array, width: number, height: number,
  slopeCoeff = ARC_LOGO_GROOVE_DEPTH / ((ARC_LOGO_PLANE_WIDTH / width) * ARC_LOGO_BASE_NORMAL_SCALE)
): Uint8Array {
  const out = new Uint8Array(width * height * 4);
  for (let y = 0; y < height; y++) {
    const ym = y > 0 ? y - 1 : 0, yp = y < height - 1 ? y + 1 : height - 1;
    for (let x = 0; x < width; x++) {
      const xm = x > 0 ? x - 1 : 0, xp = x < width - 1 ? x + 1 : width - 1;
      const hTL = heightField[ym * width + xm], hTC = heightField[ym * width + x], hTR = heightField[ym * width + xp];
      const hML = heightField[y * width + xm], hMR = heightField[y * width + xp];
      const hBL = heightField[yp * width + xm], hBC = heightField[yp * width + x], hBR = heightField[yp * width + xp];
      const gx = (-hTL + hTR - 2 * hML + 2 * hMR - hBL + hBR) / 8, gy = (-hTL - 2 * hTC - hTR + hBL + 2 * hBC + hBR) / 8;
      const nxRaw = -slopeCoeff * gx, nyRaw = slopeCoeff * gy, invLen = 1 / Math.hypot(nxRaw, nyRaw, 1), idx = (y * width + x) * 4;
      out[idx] = Math.round((nxRaw * invLen * 0.5 + 0.5) * 255); out[idx + 1] = Math.round((nyRaw * invLen * 0.5 + 0.5) * 255);
      out[idx + 2] = Math.round((invLen * 0.5 + 0.5) * 255); out[idx + 3] = 255;
    }
  }
  return out;
}

function configureLogoDataTexture(tex: THREE.DataTexture, colorSpace: THREE.ColorSpace): THREE.DataTexture {
  tex.colorSpace = colorSpace; tex.flipY = true; tex.wrapS = THREE.ClampToEdgeWrapping; tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.magFilter = THREE.LinearFilter; tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.generateMipmaps = true; tex.anisotropy = 16; tex.mipmaps = []; tex.premultiplyAlpha = false; tex.needsUpdate = true;
  return tex;
}

function traceCompound(ctx: CanvasRenderingContext2D, contours: readonly (readonly Pt2[])[], scale: number, yOffset: number): void {
  ctx.beginPath();
  for (const c of contours) { ctx.moveTo(c[0][0] * scale, c[0][1] * scale + yOffset); for (let i = 1; i < c.length; i++) ctx.lineTo(c[i][0] * scale, c[i][1] * scale + yOffset); ctx.closePath(); }
}

function rasterizeAlbedoToRgba(elements: readonly VectorGlyphElement[], scratches: readonly EngravingScratch[], width: number, height: number, scale: number): Uint8Array {
  const canvas = document.createElement('canvas'); canvas.width = width; canvas.height = height;
  const ctx = canvas.getContext('2d');
  if (!ctx) return new Uint8Array(width * height * 4);
  ctx.clearRect(0, 0, width, height);
  ctx.save(); ctx.lineCap = 'butt'; ctx.lineJoin = 'miter'; ctx.miterLimit = GROOVE_MITER_LIMIT;
  ctx.fillStyle = 'rgba(4, 6, 9, 0.94)'; ctx.strokeStyle = 'rgba(4, 6, 9, 0.94)'; ctx.lineWidth = 7.0 * scale;
  for (const el of elements) { traceCompound(ctx, el.contours, scale, GROOVE_Y_OFFSET_BASE * scale); ctx.fill('evenodd'); ctx.stroke(); }
  ctx.fillStyle = 'rgba(214, 222, 234, 0.62)';
  for (const el of elements) { traceCompound(ctx, el.contours, scale, CATCHLIGHT_Y_OFFSET_BASE * scale); ctx.fill('evenodd'); }
  const faceGrad = ctx.createLinearGradient(0, 42 * scale, 0, 282 * scale);
  faceGrad.addColorStop(0.0, 'rgba(164, 174, 188, 0.92)'); faceGrad.addColorStop(0.38, 'rgba(202, 211, 222, 0.92)');
  faceGrad.addColorStop(0.72, 'rgba(182, 192, 206, 0.92)'); faceGrad.addColorStop(1.0, 'rgba(194, 203, 216, 0.92)');
  ctx.fillStyle = faceGrad;
  for (const el of elements) { traceCompound(ctx, el.contours, scale, 0); ctx.fill('evenodd'); }
  ctx.restore();
  // Layer 4 (ARC-096): Dual-scale brushed grain (11 macro + 34 micro) & 32 scratches (64 strokes) strictly inside evenodd clip
  ctx.save(); ctx.beginPath();
  for (const el of elements) for (const c of el.contours) { ctx.moveTo(c[0][0] * scale, c[0][1] * scale); for (let i = 1; i < c.length; i++) ctx.lineTo(c[i][0] * scale, c[i][1] * scale); ctx.closePath(); }
  ctx.clip('evenodd'); ctx.lineCap = 'butt';
  const strokeSeg = (x0: number, y0: number, x1: number, y1: number, style: string, lw: number) => {
    ctx.strokeStyle = style; ctx.lineWidth = lw;
    ctx.beginPath(); ctx.moveTo(x0, y0); ctx.lineTo(x1, y1); ctx.stroke();
  };
  const strokeBrush = (y0: number, y1: number, step: number, lw: number, hi: string, lo: string) => {
    for (let r = y0, k = 0; r <= y1; r += step, k++) strokeSeg(92 * scale, (r - 6) * scale, 932 * scale, (r + 12) * scale, k % 2 === 0 ? hi : lo, lw * scale);
  };
  strokeBrush(46, 278, 22, 7.5, 'rgba(218, 226, 236, 0.14)', 'rgba(34, 42, 52, 0.16)');
  strokeBrush(44, 280, 7, 1.6, 'rgba(214, 222, 234, 0.07)', 'rgba(38, 46, 56, 0.08)');
  for (const sc of scratches) {
    const t1 = sc.tier === 1, off = sc.width * (t1 ? 0.48 : 0.44);
    strokeSeg(sc.x0, sc.y0, sc.x1, sc.y1, t1 ? 'rgba(18, 24, 32, 0.50)' : 'rgba(24, 30, 38, 0.34)', sc.width * (t1 ? 0.62 : 0.58));
    strokeSeg(sc.x0 - sc.ty * off, sc.y0 + sc.tx * off, sc.x1 - sc.ty * off, sc.y1 + sc.tx * off, t1 ? 'rgba(220, 228, 238, 0.36)' : 'rgba(210, 218, 230, 0.22)', sc.width * (t1 ? 0.42 : 0.38));
  }
  ctx.restore();
  const imgData = ctx.getImageData(0, 0, width, height), rgba = new Uint8Array(width * height * 4);
  if (imgData?.data && imgData.data.length === rgba.length) rgba.set(imgData.data);
  dilateTransparentEdgeRgb(rgba, width, height);
  return rgba;
}

export function buildArcCenterLogoPbrMaps(size = 1024, elementsOverride?: readonly VectorGlyphElement[]): ArcCenterLogoPbrMaps {
  const width = size, height = Math.round((size * 5) / 16), scale = width / 1024, elements = elementsOverride ?? ARC_LOGO_ELEMENTS;
  const prepped = elements.map((el) => {
    const groove = buildValidatedGrooveContours(el, scale);
    const face = el.contours.map((c) => c.map(([x, y]): Pt2 => [x * scale, y * scale]));
    const catchC = el.contours.map((c) => c.map(([x, y]): Pt2 => [x * scale, y * scale + CATCHLIGHT_Y_OFFSET_BASE * scale]));
    let minX = Infinity, maxX = -Infinity, minY = Infinity, maxY = -Infinity;
    for (const ring of [groove[0], face[0], catchC[0]]) for (const p of ring) {
      if (p[0] < minX) minX = p[0]; if (p[0] > maxX) maxX = p[0]; if (p[1] < minY) minY = p[1]; if (p[1] > maxY) maxY = p[1];
    }
    return { id: el.id, groove, face, catchC, minX: Math.max(0, Math.floor(minX) - 2), maxX: Math.min(width - 1, Math.ceil(maxX) + 2), minY: Math.max(0, Math.floor(minY) - 2), maxY: Math.min(height - 1, Math.ceil(maxY) + 2) };
  });
  const scratches = generateArcLogoScratches(scale);
  let albedo: THREE.DataTexture | null = null, normal: THREE.DataTexture | null = null, roughness: THREE.DataTexture | null = null;
  try {
    albedo = configureLogoDataTexture(new THREE.DataTexture(rasterizeAlbedoToRgba(elements, scratches, width, height, scale), width, height, THREE.RGBAFormat, THREE.UnsignedByteType), THREE.SRGBColorSpace);
    const total = width * height, inGroove = new Uint8Array(total), inCatch = new Uint8Array(total), inFace = new Uint8Array(total), ownerEl = new Int8Array(total).fill(-1);
    const catchCov = new Float32Array(total), faceCov = new Float32Array(total), unionCov = new Float32Array(total);
    for (let ei = 0; ei < prepped.length; ei++) {
      const p = prepped[ei];
      for (let y = p.minY; y <= p.maxY; y++) {
        const py = y + 0.5, row = y * width;
        for (let x = p.minX; x <= p.maxX; x++) {
          const px = x + 0.5, idx = row + x;
          const g = pointInCompoundEvenOdd(px, py, p.groove) ? 1 : 0, c = pointInCompoundEvenOdd(px, py, p.catchC) ? 1 : 0, f = pointInCompoundEvenOdd(px, py, p.face) ? 1 : 0;
          if (g || c || f) { if (g) inGroove[idx] = 1; if (c) inCatch[idx] = 1; if (f) inFace[idx] = 1; ownerEl[idx] = ei; }
        }
      }
      for (let y = p.minY; y <= p.maxY; y++) {
        const row = y * width;
        for (let x = p.minX; x <= p.maxX; x++) {
          const idx = row + x, g0 = inGroove[idx], c0 = inCatch[idx], f0 = inFace[idx];
          let boundary = false;
          for (let dy = -1; dy <= 1 && !boundary; dy++) for (let dx = -1; dx <= 1; dx++) {
            const ni = clamp(y + dy, 0, height - 1) * width + clamp(x + dx, 0, width - 1);
            if (inGroove[ni] !== g0 || inCatch[ni] !== c0 || inFace[ni] !== f0) { boundary = true; break; }
          }
          if (!boundary) { catchCov[idx] = c0; faceCov[idx] = f0; unionCov[idx] = g0 || c0 || f0 ? 1 : 0; continue; }
          let cs = 0, fs = 0, us = 0;
          for (let sy = 0; sy < 4; sy++) for (let sx = 0; sx < 4; sx++) {
            const px = x + (sx + 0.5) * 0.25, py = y + (sy + 0.5) * 0.25;
            const g = pointInCompoundEvenOdd(px, py, p.groove), c = pointInCompoundEvenOdd(px, py, p.catchC), f = pointInCompoundEvenOdd(px, py, p.face);
            if (c) cs++; if (f) fs++; if (g || c || f) us++;
          }
          catchCov[idx] = cs / 16; faceCov[idx] = fs / 16; unionCov[idx] = us / 16;
          if (us > 0 && ownerEl[idx] < 0) ownerEl[idx] = ei;
        }
      }
    }
    const sdUnion = computeRasterSignedDistanceApprox(unionCov, width, height), heightField = new Float32Array(total).fill(1.0), roughData = new Uint8Array(total * 4);
    const cosA = Math.cos((2.5 * Math.PI) / 180), sinA = Math.sin((2.5 * Math.PI) / 180), bevelPx = ARC_LOGO_BEVEL_TEXELS_BASE * scale;
    const scratchesByEl = prepped.map((p) => scratches.filter((s) => s.elementId === p.id));
    for (let y = 0; y < height; y++) {
      const by = (y + 0.5) / scale, row = y * width;
      for (let x = 0; x < width; x++) {
        const idx = row + x, uCov = unionCov[idx], fCov = faceCov[idx], cCov = catchCov[idx], oIdx = idx * 4;
        if (uCov <= 0) { roughData[oIdx] = roughData[oIdx + 1] = roughData[oIdx + 2] = 166; roughData[oIdx + 3] = 255; continue; }
        const bx = (x + 0.5) / scale, bxRot = bx * cosA + by * sinA, byRot = -bx * sinA + by * cosA;
        const macroBrush = 0.62 * Math.sin(byRot * 0.19 + 0.015 * bxRot + 0.5) + 0.38 * Math.sin(byRot * 0.28 - 0.012 * bxRot + 1.9);
        const microGrain = 0.60 * Math.sin(byRot * 1.15 + 0.04 * bxRot + 0.7) + 0.40 * Math.sin(byRot * 1.85 - 0.03 * bxRot + 2.1);
        const etchWave = 0.60 * Math.sin(byRot * 0.065 + 0.012 * bxRot + 1.2) + 0.40 * Math.cos(bxRot * 0.022 - 0.035 * byRot + 0.4);
        const t = clamp(sdUnion[idx] / bevelPx, 0, 1), hBase = 1.0 - t * t * (3.0 - 2.0 * t), rFace = 0.39 + 0.045 * macroBrush + 0.025 * microGrain + 0.02 * etchWave;
        let dHScratches = 0, scratchMask = 0, bestW = 0, rScratch = rFace;
        if (fCov > 0) {
          const localScratches = ownerEl[idx] >= 0 ? scratchesByEl[ownerEl[idx]] : scratches, px = x + 0.5, py = y + 0.5;
          for (let si = 0; si < localScratches.length; si++) {
            const sc = localScratches[si], sRaw = (px - sc.x0) * sc.tx + (py - sc.y0) * sc.ty;
            if (sRaw < -sc.hw || sRaw > sc.length + sc.hw) continue;
            const sCl = clamp(sRaw, 0, sc.length), u = Math.hypot(px - (sc.x0 + sCl * sc.tx), py - (sc.y0 + sCl * sc.ty)) / sc.hw;
            if (u >= 1) continue;
            const sNorm = sRaw / sc.length, w = smoothstepRange(0, 0.20, sNorm) * smoothstepRange(0, 0.20, 1 - sNorm) * (sc.tier === 1 ? (1 - u * u) * (1 - u * u) : (1 - u) * (1 - u) * (1 + 0.5 * u));
            if (-sc.ampH * w < dHScratches) dHScratches = -sc.ampH * w;
            if (w > bestW) { bestW = w; scratchMask = w; rScratch = sc.rScratch; }
          }
        }
        heightField[idx] = clamp(hBase + fCov * smoothstepRange(0.22, 0.68, t) * (dHScratches + 0.042 * macroBrush + 0.018 * microGrain), -0.50, 1.0);
        const rGroove = 0.82 + 0.03 * etchWave, rBevel = 0.30 + 0.02 * etchWave, bevelBand = clamp(4 * t * (1 - t), 0, 1);
        let r = lerp(lerp(0.65, rGroove, uCov), rFace, fCov);
        r = lerp(r, rBevel, clamp(Math.max(cCov * (1 - fCov), fCov * bevelBand * 0.65), 0, 1));
        r = lerp(r, rScratch, clamp(fCov * scratchMask, 0, 1));
        const rByte = Math.round(clamp(r, 0.24, 0.85) * 255);
        roughData[oIdx] = roughData[oIdx + 1] = roughData[oIdx + 2] = rByte; roughData[oIdx + 3] = 255;
      }
    }
    normal = configureLogoDataTexture(new THREE.DataTexture(encodeHeightFieldToNormalBytes(heightField, width, height), width, height, THREE.RGBAFormat, THREE.UnsignedByteType), THREE.NoColorSpace);
    roughness = configureLogoDataTexture(new THREE.DataTexture(roughData, width, height, THREE.RGBAFormat, THREE.UnsignedByteType), THREE.NoColorSpace);
    return { albedo, normal, roughness };
  } catch (err) {
    [albedo, normal, roughness].forEach((tex) => { try { tex?.dispose(); } catch {} });
    throw err;
  }
}

export function createArcCenterLogoMaterial(maps: ArcCenterLogoPbrMaps): THREE.MeshStandardMaterial {
  return new THREE.MeshStandardMaterial({
    map: maps.albedo, normalMap: maps.normal, roughnessMap: maps.roughness,
    normalScale: new THREE.Vector2(ARC_LOGO_BASE_NORMAL_SCALE, ARC_LOGO_BASE_NORMAL_SCALE),
    color: 0xffffff, transparent: true, opacity: 0.90, blending: THREE.NormalBlending,
    side: THREE.DoubleSide, depthWrite: false, roughness: 1.0, metalness: 0.46, envMapIntensity: 0.82,
    emissive: 0x000000, emissiveIntensity: 0.0, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -2,
  });
}
