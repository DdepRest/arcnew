import * as THREE from 'three';

export type PbrTextureTier = 256 | 512 | 1024 | 2048;
export type TextureTierReadyStatus = 'ready' | 'timeout' | 'aborted' | 'superseded' | 'disposed';
export interface TextureTierReadyResult { status: TextureTierReadyStatus; appliedTier: PbrTextureTier | null; waitedMs: number; }

export interface PbrChannelSet {
  albedo: THREE.CanvasTexture;
  normal: THREE.CanvasTexture;
  roughness: THREE.CanvasTexture;
  ao?: THREE.CanvasTexture;
}

export interface ReactorPbrTextureBundle {
  tier: PbrTextureTier;
  anodized: PbrChannelSet;
  gunmetalRoughness: THREE.CanvasTexture;
  heatTintedRoughness: THREE.CanvasTexture;
  brushedTitanium: PbrChannelSet;
  carbon: PbrChannelSet;
  ceramic: PbrChannelSet;
  copper: PbrChannelSet;
  hybridAssetsUsed: boolean;
}

interface DecodedDataMap {
  width: number;
  height: number;
  data: Uint8ClampedArray;
  mean: [number, number, number];
}

function computeDecodedChannelMeans(data: Uint8ClampedArray): [number, number, number] {
  const pixelCount = data.length >>> 2;
  if (pixelCount === 0) return [0.5, 0.5, 0.5];
  let s0 = 0;
  let s1 = 0;
  let s2 = 0;
  for (let i = 0; i < data.length; i += 4) {
    s0 += data[i];
    s1 += data[i + 1];
    s2 += data[i + 2];
  }
  const denom = pixelCount * 255;
  return [s0 / denom, s1 / denom, s2 / denom];
}

const HYBRID_ASSET_URLS = {
  carbon: new URL('../../../assets/reactor-pbr/carbon-twill-data.png', import.meta.url).href,
  anodized: new URL('../../../assets/reactor-pbr/anodized-titanium-data.png', import.meta.url).href,
};

const decodedAssetCache = new Map<string, DecodedDataMap>();
const pendingAssetLoads = new Map<string, Promise<DecodedDataMap | null>>();

/**
 * Exact IEC 61966-2-1 Linear [0..1] -> sRGB [0..1] transfer function.
 * Prevents the classic albedo crush bug where linear reflectance values
 * written directly into SRGBColorSpace CanvasTextures get gamma-decoded twice.
 */
export function linearToSrgb(linear: number): number {
  const c = Math.max(0, Math.min(1, linear));
  if (c <= 0.0031308) return 12.92 * c;
  return 1.055 * Math.pow(c, 1 / 2.4) - 0.055;
}

function lcg(seed: { v: number }): number {
  seed.v = (seed.v * 1664525 + 1013904223) >>> 0;
  return (seed.v >>> 8) / 16777216;
}

function clampByte(v: number): number {
  return v < 0 ? 0 : v > 255 ? 255 : Math.round(v);
}

function tileableValueNoise(x: number, y: number, period: number, seedVal: number): number {
  const gx = (x / period) * period;
  const gy = (y / period) * period;
  const x0 = Math.floor(gx);
  const y0 = Math.floor(gy);
  const fx = gx - x0;
  const fy = gy - y0;
  const sx = fx * fx * (3 - 2 * fx);
  const sy = fy * fy * (3 - 2 * fy);

  const hash = (ix: number, iy: number) => {
    const px = ((ix % period) + period) % period;
    const py = ((iy % period) + period) % period;
    let h = (px * 374761393 + py * 668265263 + seedVal * 1442695041) | 0;
    h = Math.imul(h ^ (h >>> 13), 1274126177);
    return ((h ^ (h >>> 16)) >>> 0) / 4294967295;
  };

  const v00 = hash(x0, y0);
  const v10 = hash(x0 + 1, y0);
  const v01 = hash(x0, y0 + 1);
  const v11 = hash(x0 + 1, y0 + 1);
  return (v00 * (1 - sx) + v10 * sx) * (1 - sy) + (v01 * (1 - sx) + v11 * sx) * sy;
}

function loadLocalDataPng(key: keyof typeof HYBRID_ASSET_URLS): Promise<DecodedDataMap | null> {
  const cached = decodedAssetCache.get(key);
  if (cached) return Promise.resolve(cached);
  const existing = pendingAssetLoads.get(key);
  if (existing) return existing;

  if (typeof Image === 'undefined' || typeof document === 'undefined') {
    return Promise.resolve(null);
  }

  const p = new Promise<DecodedDataMap | null>((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      try {
        const c = document.createElement('canvas');
        c.width = img.naturalWidth || img.width;
        c.height = img.naturalHeight || img.height;
        const ctx = c.getContext('2d');
        if (!ctx || c.width === 0 || c.height === 0) {
          resolve(null);
          return;
        }
        ctx.drawImage(img, 0, 0);
        const imgData = ctx.getImageData(0, 0, c.width, c.height);
        const decoded: DecodedDataMap = {
          width: c.width,
          height: c.height,
          data: imgData.data,
          mean: computeDecodedChannelMeans(imgData.data),
        };
        decodedAssetCache.set(key, decoded);
        resolve(decoded);
      } catch {
        resolve(null);
      }
    };
    img.onerror = () => resolve(null);
    img.src = HYBRID_ASSET_URLS[key];
  });

  pendingAssetLoads.set(key, p);
  return p;
}

function sampleDecodedChannel(map: DecodedDataMap, u: number, v: number, channel: 0 | 1 | 2): number {
  const x = ((u % 1) + 1) % 1 * map.width;
  const y = ((v % 1) + 1) % 1 * map.height;
  const x0 = Math.floor(x) % map.width;
  const y0 = Math.floor(y) % map.height;
  const x1 = (x0 + 1) % map.width;
  const y1 = (y0 + 1) % map.height;
  const fx = x - Math.floor(x);
  const fy = y - Math.floor(y);

  const c00 = map.data[(y0 * map.width + x0) * 4 + channel] / 255;
  const c10 = map.data[(y0 * map.width + x1) * 4 + channel] / 255;
  const c01 = map.data[(y1 * map.width + x0) * 4 + channel] / 255;
  const c11 = map.data[(y1 * map.width + x1) * 4 + channel] / 255;

  return (c00 * (1 - fx) + c10 * fx) * (1 - fy) + (c01 * (1 - fx) + c11 * fx) * fy;
}

function makeCanvasTexture(
  canvas: HTMLCanvasElement, colorSpace: THREE.ColorSpace, repeatX: number, repeatY: number, anisotropy: number, trilinear: boolean
): THREE.CanvasTexture {
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = colorSpace;
  tex.wrapS = THREE.RepeatWrapping; tex.wrapT = THREE.RepeatWrapping;
  tex.repeat.set(repeatX, repeatY);
  tex.generateMipmaps = true;
  tex.minFilter = trilinear ? THREE.LinearMipmapLinearFilter : THREE.LinearMipmapNearestFilter;
  tex.magFilter = THREE.LinearFilter; tex.anisotropy = anisotropy; tex.needsUpdate = true;
  return tex;
}

/** Generates a tangent-space normal canvas from a normalized scalar heightfield [0..1] via tileable Sobel. */
function heightToNormalCanvas(height: Float32Array, size: number, strength: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas'); canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const img = ctx.createImageData(size, size), data = img.data, mask = size - 1;
  for (let y = 0; y < size; y++) {
    const ym = (y - 1) & mask, yp = (y + 1) & mask;
    for (let x = 0; x < size; x++) {
      const xm = (x - 1) & mask, xp = (x + 1) & mask;
      const tl = height[ym * size + xm], t = height[ym * size + x], tr = height[ym * size + xp];
      const l = height[y * size + xm], r = height[y * size + xp];
      const bl = height[yp * size + xm], b = height[yp * size + x], br = height[yp * size + xp];
      const dx = (tr + 2 * r + br) - (tl + 2 * l + bl), dy = (bl + 2 * b + br) - (tl + 2 * t + tr);
      let nx = -dx * strength, ny = -dy * strength, nz = 1.0;
      const invLen = 1.0 / Math.sqrt(nx * nx + ny * ny + nz * nz);
      nx *= invLen; ny *= invLen; nz *= invLen;
      const idx = (y * size + x) * 4;
      data[idx] = clampByte((nx * 0.5 + 0.5) * 255); data[idx + 1] = clampByte((ny * 0.5 + 0.5) * 255);
      data[idx + 2] = clampByte((nz * 0.5 + 0.5) * 255); data[idx + 3] = 255;
    }
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

function scalarToLinearCanvas(values: Float32Array, size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas'); canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const img = ctx.createImageData(size, size), data = img.data;
  for (let i = 0; i < size * size; i++) {
    const byte = clampByte(values[i] * 255), p = i * 4;
    data[p] = byte; data[p + 1] = byte; data[p + 2] = byte; data[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Packs AO into Red (Three.js aoMap.r) and Roughness into Green (Three.js roughnessMap.g). */
function ormToLinearCanvas(ao: Float32Array, roughness: Float32Array, size: number): HTMLCanvasElement {
  const canvas = document.createElement('canvas'); canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const img = ctx.createImageData(size, size), data = img.data;
  for (let i = 0; i < size * size; i++) {
    const p = i * 4;
    data[p] = clampByte(ao[i] * 255); data[p + 1] = clampByte(roughness[i] * 255);
    data[p + 2] = 255; data[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/** Writes LINEAR albedo reflectance [0..1] with tint, encoded to sRGB via IEC linearToSrgb(). */
function scalarToSrgbAlbedoCanvas(values: Float32Array, size: number, rTint = 1, gTint = 1, bTint = 1): HTMLCanvasElement {
  const canvas = document.createElement('canvas'); canvas.width = size; canvas.height = size;
  const ctx = canvas.getContext('2d');
  if (!ctx) return canvas;
  const img = ctx.createImageData(size, size), data = img.data;
  for (let i = 0; i < size * size; i++) {
    const lin = values[i], p = i * 4;
    data[p] = clampByte(linearToSrgb(lin * rTint) * 255);
    data[p + 1] = clampByte(linearToSrgb(lin * gTint) * 255);
    data[p + 2] = clampByte(linearToSrgb(lin * bTint) * 255);
    data[p + 3] = 255;
  }
  ctx.putImageData(img, 0, 0);
  return canvas;
}

/**
 * 1. Obsidian Titanium — ultra-smooth CNC-anodized obsidian metal (dominant primary chassis).
 * Uses local hybrid PNG data map when loaded; smooth tileable fBm fallback otherwise.
 * Zero artificial panel seams or micro-mill striping.
 */
function buildAnodizedSet(
  size: number,
  aniso: number,
  trilinear: boolean,
  hybridMap?: DecodedDataMap | null
): {
  set: PbrChannelSet;
  gunmetalRoughness: THREE.CanvasTexture;
  heatTintedRoughness: THREE.CanvasTexture;
} {
  const total = size * size;
  const height = new Float32Array(total);
  const rough = new Float32Array(total);
  const gunmetalRough = new Float32Array(total);
  const heatTintedRough = new Float32Array(total);
  const albedo = new Float32Array(total);
  const ao = new Float32Array(total);

  const m0 = hybridMap ? hybridMap.mean[0] : 0.5;
  const m1 = hybridMap ? hybridMap.mean[1] : 0.5;
  const m2 = hybridMap ? hybridMap.mean[2] : 0.5;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;

      let h: number;
      let rMod: number;
      let cavityAo: number;
      if (hybridMap) {
        // Mean-centered hybrid PNG variance in ultra-smooth low-texture range
        h = 0.5 + (sampleDecodedChannel(hybridMap, u, v, 0) - m0) * 0.38;
        rMod = 0.5 + (sampleDecodedChannel(hybridMap, u, v, 1) - m1) * 0.55;
        cavityAo = 0.90 + (sampleDecodedChannel(hybridMap, u, v, 2) - m2) * 0.50;
      } else {
        const n1 = tileableValueNoise(u * 8, v * 8, 8, 17);
        const n2 = tileableValueNoise(u * 24, v * 24, 24, 53);
        const n3 = tileableValueNoise(u * 64, v * 64, 64, 97);
        h = 0.5 + (n1 - 0.5) * 0.21 + (n2 - 0.5) * 0.12 + (n3 - 0.5) * 0.05;
        rMod = 0.5 + (n2 - 0.5) * 0.45 - (n3 - 0.5) * 0.18;
        cavityAo = 0.90 + (n1 - 0.5) * 0.10;
      }

      height[idx] = Math.max(0, Math.min(1, h));
      // Aerospace Obsidian Titanium: linear 0.044..0.062 (center 0.052 — deep black with readable satin sheen)
      albedo[idx] = Math.max(0.044, Math.min(0.062, 0.052 + (h - 0.5) * 0.022));
      // Controlled satin anodized roughness clamp 0.46..0.52 (avg ~0.490)
      rough[idx] = Math.max(0.46, Math.min(0.52, 0.490 + (rMod - 0.5) * 0.06));
      // Dedicated Dark Gunmetal satin roughness clamp 0.35..0.41 (avg ~0.380) from same rMod coordinates
      gunmetalRough[idx] = Math.max(0.35, Math.min(0.41, 0.380 + (rMod - 0.5) * 0.06));
      // Dedicated Heat-Tinted Alloy satin roughness clamp 0.40..0.46 (avg ~0.430) from same rMod coordinates
      heatTintedRough[idx] = Math.max(0.40, Math.min(0.46, 0.430 + (rMod - 0.5) * 0.06));
      ao[idx] = Math.max(0.82, Math.min(1.0, 0.90 + (cavityAo - 0.5) * 0.14));
    }
  }

  const orm = makeCanvasTexture(ormToLinearCanvas(ao, rough, size), THREE.NoColorSpace, 2, 2, aniso, trilinear);
  return {
    set: {
      albedo: makeCanvasTexture(scalarToSrgbAlbedoCanvas(albedo, size, 0.95, 0.98, 1.03), THREE.SRGBColorSpace, 2, 2, aniso, trilinear),
      normal: makeCanvasTexture(heightToNormalCanvas(height, size, 0.78), THREE.NoColorSpace, 2, 2, aniso, trilinear),
      roughness: orm,
      ao: orm,
    },
    gunmetalRoughness: makeCanvasTexture(scalarToLinearCanvas(gunmetalRough, size), THREE.NoColorSpace, 2, 2, aniso, trilinear),
    heatTintedRoughness: makeCanvasTexture(scalarToLinearCanvas(heatTintedRough, size), THREE.NoColorSpace, 2, 2, aniso, trilinear),
  };
}

/**
 * 2. Brushed Titanium — whisper-fine directional satin alloy reserved strictly for thin trims & crown bezel.
 */
function buildBrushedTitaniumSet(size: number, aniso: number, trilinear: boolean): PbrChannelSet {
  const total = size * size;
  const height = new Float32Array(total);
  const rough = new Float32Array(total);
  const albedo = new Float32Array(total);
  const ao = new Float32Array(total);
  const seed = { v: 1337 };

  const rowStreaks = new Float32Array(size);
  for (let y = 0; y < size; y++) {
    rowStreaks[y] = (lcg(seed) - 0.5) * 0.10 + Math.sin((y / size) * Math.PI * 18) * 0.022;
  }

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const streak = rowStreaks[y];
    const streakPrev = rowStreaks[(y - 1 + size) % size];
    const smoothStreak = streak * 0.72 + streakPrev * 0.28;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const longBrush = tileableValueNoise(u * 4, v * 64, 64, 31) - 0.5;
      const fineBrush = tileableValueNoise(u * 8, v * 128, 128, 83) - 0.5;

      const h = 0.5 + smoothStreak * 0.42 + longBrush * 0.16 + fineBrush * 0.07;
      height[idx] = Math.max(0, Math.min(1, h));
      // Selective machined titanium: linear 0.125..0.166 (center 0.144)
      albedo[idx] = Math.max(0.125, Math.min(0.166, 0.144 + smoothStreak * 0.030 + longBrush * 0.016 + fineBrush * 0.007));
      // Controlled machined titanium linear roughness clamp 0.31..0.37 (post-clamp quantized mean ~0.340)
      rough[idx] = Math.max(0.31, Math.min(0.37, 0.326 - smoothStreak * 0.09 + Math.abs(longBrush) * 0.08));
      ao[idx] = Math.max(0.88, Math.min(1.0, 0.94 + smoothStreak * 0.08));
    }
  }

  const orm = makeCanvasTexture(ormToLinearCanvas(ao, rough, size), THREE.NoColorSpace, 2, 2, aniso, trilinear);
  return {
    albedo: makeCanvasTexture(scalarToSrgbAlbedoCanvas(albedo, size, 0.97, 0.99, 1.02), THREE.SRGBColorSpace, 2, 2, aniso, trilinear),
    normal: makeCanvasTexture(heightToNormalCanvas(height, size, 1.15), THREE.NoColorSpace, 2, 2, aniso, trilinear),
    roughness: orm,
    ao: orm,
  };
}

/**
 * 3. Carbon Composite — deep obsidian 3K 2x2 diagonal twill weave for recessed trays & service decks.
 */
function buildCarbonTwillSet(
  size: number,
  aniso: number,
  trilinear: boolean,
  hybridMap?: DecodedDataMap | null
): PbrChannelSet {
  const total = size * size;
  const height = new Float32Array(total);
  const rough = new Float32Array(total);
  const albedo = new Float32Array(total);
  const ao = new Float32Array(total);
  const cell = Math.max(4, size >> 5);

  const m0 = hybridMap ? hybridMap.mean[0] : 0.5;
  const m1 = hybridMap ? hybridMap.mean[1] : 0.5;
  const m2 = hybridMap ? hybridMap.mean[2] : 0.5;

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const cy = Math.floor(y / cell);
    const ly = (y % cell) / cell;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const cx = Math.floor(x / cell);
      const lx = (x % cell) / cell;
      const idx = y * size + x;

      let h: number;
      let warpFactor: number;
      let rVal: number;
      if (hybridMap) {
        h = Math.max(0, Math.min(1, 0.6029 + (sampleDecodedChannel(hybridMap, u, v, 0) - m0)));
        warpFactor = Math.max(0, Math.min(1, 0.5250 + (sampleDecodedChannel(hybridMap, u, v, 1) - m1)));
        rVal = Math.max(0, Math.min(1, 0.4512 + (sampleDecodedChannel(hybridMap, u, v, 2) - m2)));
      } else {
        const twillPhase = (cx + cy) & 3;
        const isWarp = twillPhase < 2;
        const arch = isWarp
          ? Math.sin(lx * Math.PI) * (0.72 + 0.28 * Math.sin(ly * Math.PI))
          : Math.sin(ly * Math.PI) * (0.72 + 0.28 * Math.sin(lx * Math.PI));
        const strand = isWarp ? Math.sin(ly * Math.PI * 6) * 0.032 : Math.sin(lx * Math.PI * 6) * 0.032;
        h = Math.max(0, Math.min(1, 0.22 + arch * 0.68 + strand));
        warpFactor = isWarp ? 0.85 : 0.2;
        rVal = isWarp ? 0.36 + (1 - arch) * 0.14 : 0.42 + (1 - arch) * 0.14;
      }

      height[idx] = h;
      // Deep obsidian carbon composite: linear 0.011..0.021
      albedo[idx] = Math.max(0.011, Math.min(0.021, 0.0108 + h * 0.0056 + warpFactor * 0.0027));
      // Matte carbon weave roughness clamp: 0.52..0.64 (post-clamp quantized mean ~0.580)
      rough[idx] = Math.max(0.52, Math.min(0.64, 0.52 + rVal * 0.133));
      ao[idx] = Math.max(0.74, Math.min(1.0, 0.76 + h * 0.24));
    }
  }

  const orm = makeCanvasTexture(ormToLinearCanvas(ao, rough, size), THREE.NoColorSpace, 4, 4, aniso, trilinear);
  return {
    albedo: makeCanvasTexture(scalarToSrgbAlbedoCanvas(albedo, size, 0.98, 0.99, 1.01), THREE.SRGBColorSpace, 4, 4, aniso, trilinear),
    normal: makeCanvasTexture(heightToNormalCanvas(height, size, 1.55), THREE.NoColorSpace, 4, 4, aniso, trilinear),
    roughness: orm,
    ao: orm,
  };
}

/**
 * 4. Obsidian Ceramic — ultra-matte sintered dark dielectric separating recessed cavities from metallic chassis.
 */
function buildDarkCeramicSet(size: number, aniso: number, trilinear: boolean): PbrChannelSet {
  const total = size * size;
  const height = new Float32Array(total);
  const rough = new Float32Array(total);
  const albedo = new Float32Array(total);

  for (let y = 0; y < size; y++) {
    const v = y / size;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const macro = tileableValueNoise(u * 12, v * 12, 12, 71) - 0.5;
      const fine = tileableValueNoise(u * 48, v * 48, 48, 113) - 0.5;

      height[idx] = Math.max(0, Math.min(1, 0.50 + macro * 0.13 + fine * 0.08));
      // Deep matte obsidian ceramic: linear 0.021..0.031 (center 0.0255)
      albedo[idx] = Math.max(0.021, Math.min(0.031, 0.0255 + macro * 0.005 + fine * 0.003));
      // High matte roughness 0.83..0.93 (avg ~0.880)
      rough[idx] = Math.max(0.83, Math.min(0.93, 0.88 - macro * 0.04 - fine * 0.03));
    }
  }

  return {
    albedo: makeCanvasTexture(scalarToSrgbAlbedoCanvas(albedo, size, 1.00, 1.00, 0.99), THREE.SRGBColorSpace, 3, 3, aniso, trilinear),
    normal: makeCanvasTexture(heightToNormalCanvas(height, size, 0.85), THREE.NoColorSpace, 3, 3, aniso, trilinear),
    roughness: makeCanvasTexture(scalarToLinearCanvas(rough, size), THREE.NoColorSpace, 3, 3, aniso, trilinear),
  };
}

/**
 * 5. Smoked Copper — rare, restrained dark burnished bronze-copper for functional electrical contacts & coils.
 */
function buildCopperAlloySet(size: number, aniso: number, trilinear: boolean): PbrChannelSet {
  const total = size * size;
  const height = new Float32Array(total);
  const rough = new Float32Array(total);
  const albedo = new Float32Array(total);
  const seed = { v: 7741 };

  for (let y = 0; y < size; y++) {
    const v = y / size;
    const streak = (lcg(seed) - 0.5) * 0.08 + Math.sin(v * Math.PI * 24) * 0.016;
    for (let x = 0; x < size; x++) {
      const u = x / size;
      const idx = y * size + x;
      const micro = (tileableValueNoise(u * 16, v * 64, 64, 59) - 0.5) * 0.05;
      height[idx] = Math.max(0, Math.min(1, 0.5 + streak + micro));
      // Smoked dark bronze-copper: scalar 0.20..0.28 * tint (0.78, 0.48, 0.32), luma ~0.128
      albedo[idx] = Math.max(0.20, Math.min(0.28, 0.24 + streak * 0.07 + micro * 0.045));
      // Controlled satin copper contact roughness clamp 0.37..0.43 (post-clamp quantized mean ~0.400)
      rough[idx] = Math.max(0.37, Math.min(0.43, 0.399 - streak * 0.09 + Math.abs(micro) * 0.14));
    }
  }

  return {
    albedo: makeCanvasTexture(scalarToSrgbAlbedoCanvas(albedo, size, 0.78, 0.48, 0.32), THREE.SRGBColorSpace, 2, 2, aniso, trilinear),
    normal: makeCanvasTexture(heightToNormalCanvas(height, size, 1.00), THREE.NoColorSpace, 2, 2, aniso, trilinear),
    roughness: makeCanvasTexture(scalarToLinearCanvas(rough, size), THREE.NoColorSpace, 2, 2, aniso, trilinear),
  };
}

function disposeChannelSet(set: PbrChannelSet): void {
  try { set.albedo.dispose(); } catch {}
  try { set.normal.dispose(); } catch {}
  try { set.roughness.dispose(); } catch {}
  if (set.ao && set.ao !== set.roughness) {
    try { set.ao.dispose(); } catch {}
  }
}

function disposeBundle(bundle: ReactorPbrTextureBundle): void {
  for (const set of [bundle.anodized, bundle.brushedTitanium, bundle.carbon, bundle.ceramic, bundle.copper]) {
    disposeChannelSet(set);
  }
  try { bundle.gunmetalRoughness.dispose(); } catch {}
  try { bundle.heatTintedRoughness.dispose(); } catch {}
}

function scheduleChunk(fn: () => void): number {
  if (typeof window !== 'undefined' && typeof (window as any).requestIdleCallback === 'function') {
    return (window as any).requestIdleCallback(fn, { timeout: 120 });
  }
  return setTimeout(fn, 0) as unknown as number;
}

export class ReactorTextureRegistry {
  private cache = new Map<PbrTextureTier, ReactorPbrTextureBundle>();
  private tierUsageOrder: PbrTextureTier[] = [];
  private readonly maxCachedTiers = 2;
  private pinnedSessionDepth = 0;
  private activeTier: PbrTextureTier = 256;
  private appliedTier: PbrTextureTier | null = null;
  private pendingTier: PbrTextureTier | null = null;
  private generationToken = 0;
  private disposed = false;
  private readyWaiters = new Set<{ tier: PbrTextureTier; tokenAtStart: number; settle: (status: TextureTierReadyStatus) => void }>();

  public mapRequestedResolutionToTier(requested: number): PbrTextureTier {
    if (requested >= 2048) return 2048;
    if (requested >= 1024) return 1024;
    if (requested >= 512) return 512;
    return 256;
  }

  private touchTier(tier: PbrTextureTier): void {
    const idx = this.tierUsageOrder.indexOf(tier);
    if (idx !== -1) this.tierUsageOrder.splice(idx, 1);
    this.tierUsageOrder.push(tier);
  }

  public setPinnedForSession(pinned: boolean): void {
    this.pinnedSessionDepth = pinned ? this.pinnedSessionDepth + 1 : Math.max(0, this.pinnedSessionDepth - 1);
  }

  public isPinnedForSession(): boolean {
    return this.pinnedSessionDepth > 0;
  }

  public getBootstrapBundle(anisotropy = 4, trilinear = true): ReactorPbrTextureBundle {
    void loadLocalDataPng('anodized');
    void loadLocalDataPng('carbon');

    const existing = this.cache.get(256);
    if (existing) {
      this.touchTier(256);
      return existing;
    }

    const anodizedPng = decodedAssetCache.get('anodized') ?? null;
    const carbonPng = decodedAssetCache.get('carbon') ?? null;
    const anodizedMaps = buildAnodizedSet(256, anisotropy, trilinear, anodizedPng);
    const bundle: ReactorPbrTextureBundle = {
      tier: 256,
      anodized: anodizedMaps.set,
      gunmetalRoughness: anodizedMaps.gunmetalRoughness,
      heatTintedRoughness: anodizedMaps.heatTintedRoughness,
      brushedTitanium: buildBrushedTitaniumSet(256, anisotropy, trilinear),
      carbon: buildCarbonTwillSet(256, anisotropy, trilinear, carbonPng),
      ceramic: buildDarkCeramicSet(256, anisotropy, trilinear),
      copper: buildCopperAlloySet(256, anisotropy, trilinear),
      hybridAssetsUsed: Boolean(anodizedPng || carbonPng),
    };
    this.cache.set(256, bundle);
    this.touchTier(256);
    this.activeTier = 256;
    this.appliedTier = 256;
    return bundle;
  }

  private settleWaiters(status: TextureTierReadyStatus, match: (w: { tier: PbrTextureTier; tokenAtStart: number }) => boolean): void {
    for (const waiter of Array.from(this.readyWaiters)) {
      if (match(waiter)) waiter.settle(status);
    }
  }

  public requestTier(
    tier: PbrTextureTier,
    anisotropy: number,
    trilinear: boolean,
    onReady: (bundle: ReactorPbrTextureBundle) => void
  ): void {
    if (this.disposed) return;
    const token = ++this.generationToken;
    this.settleWaiters('superseded', (w) => w.tokenAtStart < token);

    const cached = this.cache.get(tier);
    if (cached) {
      this.activeTier = tier;
      this.pendingTier = null;
      this.touchTier(tier);
      this.applyBundleFiltering(cached, anisotropy, trilinear);
      onReady(cached);
      this.appliedTier = tier;
      this.settleWaiters('ready', (w) => w.tier === tier);
      return;
    }

    this.pendingTier = tier;
    const secondarySize = Math.min(tier, 1024);

    Promise.all([loadLocalDataPng('anodized'), loadLocalDataPng('carbon')]).then(
      ([anodizedPng, carbonPng]) => {
        if (this.disposed || token !== this.generationToken) return;

        const partial: Partial<ReactorPbrTextureBundle> = {
          tier,
          hybridAssetsUsed: Boolean(anodizedPng || carbonPng),
        };
        const steps: Array<() => void> = [
          () => {
            const anodizedMaps = buildAnodizedSet(tier, anisotropy, trilinear, anodizedPng);
            partial.anodized = anodizedMaps.set;
            partial.gunmetalRoughness = anodizedMaps.gunmetalRoughness;
            partial.heatTintedRoughness = anodizedMaps.heatTintedRoughness;
          },
          () => { partial.brushedTitanium = buildBrushedTitaniumSet(tier, anisotropy, trilinear); },
          () => { partial.carbon = buildCarbonTwillSet(secondarySize, anisotropy, trilinear, carbonPng); },
          () => { partial.ceramic = buildDarkCeramicSet(secondarySize, anisotropy, trilinear); },
          () => { partial.copper = buildCopperAlloySet(secondarySize, anisotropy, trilinear); },
        ];

        let stepIdx = 0;
        const runNext = () => {
          if (this.disposed || token !== this.generationToken) {
            for (const set of [partial.anodized, partial.brushedTitanium, partial.carbon, partial.ceramic, partial.copper]) {
              if (set) disposeChannelSet(set);
            }
            try { partial.gunmetalRoughness?.dispose(); } catch {}
            try { partial.heatTintedRoughness?.dispose(); } catch {}
            return;
          }

          if (stepIdx < steps.length) {
            steps[stepIdx++]();
            scheduleChunk(runNext);
            return;
          }

          const fullBundle = partial as ReactorPbrTextureBundle;
          this.cache.set(tier, fullBundle);
          this.touchTier(tier);
          this.activeTier = tier;
          this.pendingTier = null;
          onReady(fullBundle);
          this.appliedTier = tier;
          this.settleWaiters('ready', (w) => w.tier === tier);
        };

        scheduleChunk(runNext);
      }
    );
  }

  public whenTierReady(
    tier: PbrTextureTier,
    options?: { timeoutMs?: number; signal?: AbortSignal }
  ): Promise<TextureTierReadyResult> {
    if (this.disposed) return Promise.resolve({ status: 'disposed', appliedTier: this.appliedTier, waitedMs: 0 });
    if (options?.signal?.aborted) return Promise.resolve({ status: 'aborted', appliedTier: this.appliedTier, waitedMs: 0 });
    if (this.appliedTier === tier && this.pendingTier === null) {
      return Promise.resolve({ status: 'ready', appliedTier: this.appliedTier, waitedMs: 0 });
    }
    const startMs = typeof performance !== 'undefined' ? performance.now() : Date.now();
    const tokenAtStart = this.generationToken;
    return new Promise<TextureTierReadyResult>((resolve) => {
      let done = false;
      let timer: ReturnType<typeof setTimeout> | null = null;
      const finish = (status: TextureTierReadyStatus) => {
        if (done) return;
        done = true;
        this.readyWaiters.delete(waiter);
        if (timer !== null) clearTimeout(timer);
        options?.signal?.removeEventListener('abort', onAbort);
        const now = typeof performance !== 'undefined' ? performance.now() : Date.now();
        resolve({ status, appliedTier: this.appliedTier, waitedMs: Math.max(0, now - startMs) });
      };
      const onAbort = () => finish('aborted');
      const waiter = { tier, tokenAtStart, settle: finish };
      this.readyWaiters.add(waiter);
      options?.signal?.addEventListener('abort', onAbort, { once: true });
      if (options?.timeoutMs && Number.isFinite(options.timeoutMs) && options.timeoutMs > 0) {
        timer = setTimeout(() => finish('timeout'), options.timeoutMs);
      }
    });
  }

  private forEachBundleTexture(bundle: ReactorPbrTextureBundle, fn: (tex: THREE.CanvasTexture) => void): void {
    for (const s of [bundle.anodized, bundle.brushedTitanium, bundle.carbon, bundle.ceramic, bundle.copper]) {
      fn(s.albedo); fn(s.normal); fn(s.roughness);
      if (s.ao && s.ao !== s.roughness) fn(s.ao);
    }
    fn(bundle.gunmetalRoughness); fn(bundle.heatTintedRoughness);
  }

  private applyBundleFiltering(bundle: ReactorPbrTextureBundle, anisotropy: number, trilinear: boolean): void {
    const minFilter = trilinear ? THREE.LinearMipmapLinearFilter : THREE.LinearMipmapNearestFilter;
    this.forEachBundleTexture(bundle, (tex) => {
      if (tex.anisotropy !== anisotropy || tex.minFilter !== minFilter) {
        tex.anisotropy = anisotropy; tex.minFilter = minFilter; tex.needsUpdate = true;
      }
    });
  }

  /** Updates filtering on the active tier only; inactive cached tiers update lazily on activation. */
  public updateFiltering(anisotropy: number, trilinear: boolean): void {
    const active = this.cache.get(this.activeTier);
    if (active) this.applyBundleFiltering(active, anisotropy, trilinear);
  }

  public isBundleReferencedByMaterials(bundle: ReactorPbrTextureBundle, materials?: unknown): boolean {
    if (!materials || typeof materials !== 'object') return false;
    const owned = new Set<THREE.Texture>();
    this.forEachBundleTexture(bundle, (tex) => owned.add(tex));
    for (const val of Object.values(materials as Record<string, unknown>)) {
      if (!(val instanceof THREE.Material)) continue;
      const mat = val as THREE.MeshStandardMaterial;
      if ((mat.map && owned.has(mat.map)) || (mat.normalMap && owned.has(mat.normalMap)) || (mat.roughnessMap && owned.has(mat.roughnessMap)) || (mat.aoMap && owned.has(mat.aoMap))) return true;
    }
    return false;
  }

  /** Safe max-2-tier LRU eviction: never evicts active/applied/pending/pinned or material-bound tiers. */
  public evictUnusedTiers(materials?: unknown): PbrTextureTier[] {
    if (this.disposed || this.pinnedSessionDepth > 0 || this.pendingTier !== null || this.cache.size <= this.maxCachedTiers) return [];
    const evicted: PbrTextureTier[] = [];
    for (let i = 0; i < this.tierUsageOrder.length && this.cache.size > this.maxCachedTiers; ) {
      const candidate = this.tierUsageOrder[i];
      if (candidate === this.activeTier || candidate === this.appliedTier) { i++; continue; }
      const bundle = this.cache.get(candidate);
      if (!bundle) { this.tierUsageOrder.splice(i, 1); continue; }
      if (this.isBundleReferencedByMaterials(bundle, materials)) { i++; continue; }
      this.cache.delete(candidate); this.tierUsageOrder.splice(i, 1);
      disposeBundle(bundle); evicted.push(candidate);
    }
    return evicted;
  }

  public getEstimatedTextureMemoryBytes(): number {
    let bytes = 0;
    this.cache.forEach((bundle) => {
      this.forEachBundleTexture(bundle, (tex) => {
        const img = tex.image as { width?: number; height?: number } | undefined;
        if (img?.width && img?.height) bytes += Math.round(img.width * img.height * 4 * 1.333);
      });
    });
    return bytes;
  }

  public getActiveTier(): PbrTextureTier { return this.activeTier; }
  public getAppliedTier(): PbrTextureTier | null { return this.appliedTier; }
  public getCachedTierCount(): number { return this.cache.size; }
  public getTextureStats(): { activeTier: PbrTextureTier; cachedTiers: PbrTextureTier[]; hybridAssetsUsed: boolean } {
    const active = this.cache.get(this.activeTier);
    return { activeTier: this.activeTier, cachedTiers: Array.from(this.cache.keys()), hybridAssetsUsed: Boolean(active?.hybridAssetsUsed) };
  }

  public isOwnedTexture(tex: THREE.Texture | null | undefined): boolean {
    if (!tex) return false;
    let found = false;
    for (const bundle of this.cache.values()) {
      this.forEachBundleTexture(bundle, (owned) => { if (owned === tex) found = true; });
      if (found) return true;
    }
    return false;
  }

  public disposeAll(): void {
    this.disposed = true;
    this.pendingTier = null;
    this.pinnedSessionDepth = 0;
    this.generationToken++;
    this.settleWaiters('disposed', () => true);
    this.cache.forEach((bundle) => disposeBundle(bundle));
    this.cache.clear();
    this.tierUsageOrder.length = 0;
  }
}
