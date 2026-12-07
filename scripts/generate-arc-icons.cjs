/**
 * Generates A.R.C. application icon assets (build/icon.png and multi-resolution build/icon.ico)
 * from either a master square artwork (<source-image> [output-dir]) or deterministically from the
 * approved A.R.C. SVG brand emblem in src/renderer/components/ui/TitleBar.vue (--brand-emblem [output-dir]),
 * without requiring external binaries or additional npm packages.
 */
const fs = require('fs');
const path = require('path');
const Jimp = require('jimp');

const ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];
const PNG_MASTER_SIZE = 512;
const BRAND_MASTER_SIZE = 1024;
const CORNER_RADIUS_RATIO = 0.16;
const BRAND_INNER_INSET_RATIO = 0.04;
const BRAND_EMBLEM_SCALE_RATIO = 0.68;
const SSAA_OFFSETS = [0.125, 0.375, 0.625, 0.875];
const TITLEBAR_VUE_PATH = path.resolve(__dirname, '../src/renderer/components/ui/TitleBar.vue');

const CANONICAL_COLORS = {
  bgOuter: [7, 7, 7],    // #070707
  bgInner: [10, 10, 10], // #0A0A0A
  accent: [239, 68, 68], // #EF4444
};

/**
 * Encodes an array of { size, pngBuffer } entries into a valid Windows .ico binary buffer
 * using PNG-compressed frames (supported natively by Windows Vista+, Electron, and resedit).
 */
function encodePngFramesToIco(frames) {
  const dirSize = 6 + 16 * frames.length;
  const totalBytes = dirSize + frames.reduce((sum, f) => sum + f.pngBuffer.length, 0);
  const out = Buffer.alloc(totalBytes);
  out.writeUInt16LE(0, 0); // idReserved
  out.writeUInt16LE(1, 2); // idType = 1 (ICO)
  out.writeUInt16LE(frames.length, 4); // idCount

  let dataOffset = dirSize;
  for (let i = 0; i < frames.length; i++) {
    const { size, pngBuffer } = frames[i];
    const off = 6 + i * 16;
    const dimByte = size >= 256 ? 0 : size;
    out.writeUInt8(dimByte, off + 0); // bWidth (0 means 256)
    out.writeUInt8(dimByte, off + 1); // bHeight (0 means 256)
    out.writeUInt8(0, off + 2); // bColorCount
    out.writeUInt8(0, off + 3); // bReserved
    out.writeUInt16LE(1, off + 4); // wPlanes
    out.writeUInt16LE(32, off + 6); // wBitCount (32-bit RGBA)
    out.writeUInt32LE(pngBuffer.length, off + 8); // dwBytesInRes
    out.writeUInt32LE(dataOffset, off + 12); // dwImageOffset
    pngBuffer.copy(out, dataOffset);
    dataOffset += pngBuffer.length;
  }
  return out;
}

/**
 * Applies a crisp anti-aliased rounded-square alpha mask to a square Jimp image.
 */
function applyRoundedSquareMask(img, cornerRadiusRatio = CORNER_RADIUS_RATIO) {
  const size = img.bitmap.width;
  const radius = size * cornerRadiusRatio;
  const innerMin = radius;
  const innerMax = size - 1 - radius;

  img.scan(0, 0, size, size, function (x, y, idx) {
    const dx = x < innerMin ? innerMin - x : x > innerMax ? x - innerMax : 0;
    const dy = y < innerMin ? innerMin - y : y > innerMax ? y - innerMax : 0;
    if (dx === 0 || dy === 0) return;

    const dist = Math.hypot(dx, dy);
    if (dist > radius + 0.75) {
      this.bitmap.data[idx + 3] = 0;
    } else if (dist > radius - 0.75) {
      const coverage = Math.max(0, Math.min(1, (radius + 0.75 - dist) / 1.5));
      this.bitmap.data[idx + 3] = Math.round(this.bitmap.data[idx + 3] * coverage);
    }
  });
}

function forceRgbaPngColorType(img) {
  if (typeof img.colorType === 'function') img.colorType(6); // PNG color type 6 = 32-bit RGBA
  return img;
}

function extractAttr(tagText, attrName) {
  const match = tagText.match(new RegExp(`\\b${attrName}\\s*=\\s*"([^"]+)"`));
  return match ? match[1].trim() : null;
}

/**
 * Parses straight-segment SVG path commands (M, L, l, Z/z) into exact Euclidean line segments.
 * Fails closed on any unsupported command so geometry is never approximated.
 */
function parseSvgStraightSegments(pathData) {
  const tokenRx = /([A-Za-z])|([-+]?(?:\d+\.?\d*|\.\d+)(?:[eE][-+]?\d+)?)/g;
  const tokens = [];
  let m;
  while ((m = tokenRx.exec(pathData)) !== null) {
    tokens.push(m[1] ? { type: 'cmd', val: m[1] } : { type: 'num', val: Number(m[2]) });
  }

  const segments = [];
  let i = 0, cmd = '', cx = 0, cy = 0, sx = 0, sy = 0;

  const readPair = () => {
    if (i + 1 >= tokens.length || tokens[i].type !== 'num' || tokens[i + 1].type !== 'num') {
      throw new Error(`Invalid SVG coordinate pair near token index ${i} in path "${pathData}"`);
    }
    const pair = [tokens[i].val, tokens[i + 1].val];
    i += 2;
    return pair;
  };

  while (i < tokens.length) {
    if (tokens[i].type === 'cmd') {
      cmd = tokens[i++].val;
      if (cmd === 'Z' || cmd === 'z') {
        if (cx !== sx || cy !== sy) segments.push({ x1: cx, y1: cy, x2: sx, y2: sy });
        cx = sx;
        cy = sy;
        continue;
      }
    }
    if (cmd === 'M') {
      [cx, cy] = readPair();
      sx = cx;
      sy = cy;
      cmd = 'L';
    } else if (cmd === 'L') {
      const [x, y] = readPair();
      segments.push({ x1: cx, y1: cy, x2: x, y2: y });
      cx = x;
      cy = y;
    } else if (cmd === 'l') {
      const [dx, dy] = readPair();
      const nx = cx + dx, ny = cy + dy;
      segments.push({ x1: cx, y1: cy, x2: nx, y2: ny });
      cx = nx;
      cy = ny;
    } else {
      throw new Error(`Unsupported SVG path command "${cmd}" in brand emblem path`);
    }
  }

  if (segments.length === 0) throw new Error('Parsed SVG brand emblem contains zero line segments');
  return segments;
}

/**
 * Reads and validates the exact A.R.C. SVG brand emblem from TitleBar.vue (read-only).
 */
function readBrandEmblemSpecFromTitleBar(titleBarPath = TITLEBAR_VUE_PATH) {
  const source = fs.readFileSync(titleBarPath, 'utf8');
  const svgMatch = source.match(/<svg\b([^>]*\blogo-icon\b[^>]*)>([\s\S]*?)<\/svg>/);
  if (!svgMatch) throw new Error(`Could not locate A.R.C. .logo-icon <svg> block in ${titleBarPath}`);
  const pathMatch = svgMatch[2].match(/<path\b([^>]*)\/?>/);
  if (!pathMatch) throw new Error(`Could not locate <path> element inside .logo-icon <svg> in ${titleBarPath}`);

  const viewBoxRaw = extractAttr(svgMatch[1], 'viewBox');
  const fill = extractAttr(svgMatch[1], 'fill');
  const strokeLinecap = extractAttr(pathMatch[1], 'stroke-linecap');
  const strokeLinejoin = extractAttr(pathMatch[1], 'stroke-linejoin');
  const strokeWidthRaw = extractAttr(pathMatch[1], 'stroke-width');
  const d = extractAttr(pathMatch[1], 'd');

  if (!viewBoxRaw || !d || !strokeWidthRaw) {
    throw new Error('Missing required SVG attributes (viewBox, stroke-width, d) in TitleBar.vue');
  }
  const vbParts = viewBoxRaw.split(/\s+/).map(Number);
  if (vbParts.length !== 4 || vbParts.some((n) => !Number.isFinite(n)) || vbParts[2] <= 0 || vbParts[3] <= 0) {
    throw new Error(`Invalid viewBox "${viewBoxRaw}" in TitleBar.vue`);
  }
  const strokeWidth = Number(strokeWidthRaw);
  if (!Number.isFinite(strokeWidth) || strokeWidth <= 0) {
    throw new Error(`Invalid stroke-width "${strokeWidthRaw}" in TitleBar.vue`);
  }
  if (fill !== 'none' || strokeLinecap !== 'round' || strokeLinejoin !== 'round') {
    throw new Error(`Unexpected TitleBar.vue emblem stroke style (fill=${fill}, cap=${strokeLinecap}, join=${strokeLinejoin})`);
  }

  return {
    vbMinX: vbParts[0],
    vbMinY: vbParts[1],
    vbWidth: vbParts[2],
    vbHeight: vbParts[3],
    strokeWidth,
    d,
    segments: parseSvgStraightSegments(d),
  };
}

function distToSegment(px, py, seg) {
  const vx = seg.x2 - seg.x1, vy = seg.y2 - seg.y1;
  const lenSq = vx * vx + vy * vy;
  if (lenSq === 0) return Math.hypot(px - seg.x1, py - seg.y1);
  const t = Math.max(0, Math.min(1, ((px - seg.x1) * vx + (py - seg.y1) * vy) / lenSq));
  return Math.hypot(px - (seg.x1 + t * vx), py - (seg.y1 + t * vy));
}

function roundedBoxSdf(px, py, cx, cy, halfExtent, radius) {
  const qx = Math.abs(px - cx) - (halfExtent - radius);
  const qy = Math.abs(py - cy) - (halfExtent - radius);
  return Math.hypot(Math.max(qx, 0), Math.max(qy, 0)) + Math.min(Math.max(qx, qy), 0) - radius;
}

/**
 * Deterministically rasterizes the TitleBar.vue A.R.C. SVG emblem onto a 1024x1024 RGBA master:
 *   Layer 1: Outer flat background #070707
 *   Layer 2: Inner flat matte surface #0A0A0A (inset = 4%, innerRadius = outerRadius - inset)
 *   Layer 3: Exact stroked SVG emblem #EF4444 (8-capsule Euclidean SDF, 4x4 fixed subpixel SSAA)
 */
function renderBrandEmblemMaster(spec) {
  const S = BRAND_MASTER_SIZE;
  const img = new Jimp(S, S, 0x070707ff);
  const data = img.bitmap.data;

  const outerRadius = S * CORNER_RADIUS_RATIO;
  const inset = Math.round(S * BRAND_INNER_INSET_RATIO);
  const innerRadius = outerRadius - inset;
  const center = S / 2;
  const innerHalfExtent = (S - inset * 2) / 2;

  const emblemSpan = S * BRAND_EMBLEM_SCALE_RATIO;
  const scaleX = emblemSpan / spec.vbWidth;
  const scaleY = emblemSpan / spec.vbHeight;
  const originX = (S - emblemSpan) / 2;
  const originY = (S - emblemSpan) / 2;
  const halfStroke = spec.strokeWidth / 2;

  let minSvgX = Infinity, minSvgY = Infinity, maxSvgX = -Infinity, maxSvgY = -Infinity;
  for (const seg of spec.segments) {
    minSvgX = Math.min(minSvgX, seg.x1, seg.x2);
    maxSvgX = Math.max(maxSvgX, seg.x1, seg.x2);
    minSvgY = Math.min(minSvgY, seg.y1, seg.y2);
    maxSvgY = Math.max(maxSvgY, seg.y1, seg.y2);
  }
  const bbMinX = Math.floor(originX + (minSvgX - spec.vbMinX - halfStroke) * scaleX) - 2;
  const bbMaxX = Math.ceil(originX + (maxSvgX - spec.vbMinX + halfStroke) * scaleX) + 2;
  const bbMinY = Math.floor(originY + (minSvgY - spec.vbMinY - halfStroke) * scaleY) - 2;
  const bbMaxY = Math.ceil(originY + (maxSvgY - spec.vbMinY + halfStroke) * scaleY) + 2;

  const [bgR, bgG, bgB] = CANONICAL_COLORS.bgOuter;
  const [inR, inG, inB] = CANONICAL_COLORS.bgInner;
  const [acR, acG, acB] = CANONICAL_COLORS.accent;
  const segments = spec.segments;
  const invScaleX = 1 / scaleX, invScaleY = 1 / scaleY;

  for (let py = 0; py < S; py++) {
    const inEmblemY = py >= bbMinY && py <= bbMaxY;
    for (let px = 0; px < S; px++) {
      let innerHits = 0, emblemHits = 0;
      const checkEmblem = inEmblemY && px >= bbMinX && px <= bbMaxX;

      for (let sy = 0; sy < 4; sy++) {
        const sampleY = py + SSAA_OFFSETS[sy];
        const svgY = spec.vbMinY + (sampleY - originY) * invScaleY;
        for (let sx = 0; sx < 4; sx++) {
          const sampleX = px + SSAA_OFFSETS[sx];
          if (roundedBoxSdf(sampleX, sampleY, center, center, innerHalfExtent, innerRadius) <= 0) innerHits++;
          if (checkEmblem) {
            const svgX = spec.vbMinX + (sampleX - originX) * invScaleX;
            let minDist = Infinity;
            for (let k = 0; k < segments.length; k++) {
              const d = distToSegment(svgX, svgY, segments[k]);
              if (d < minDist) minDist = d;
            }
            if (minDist <= halfStroke) emblemHits++;
          }
        }
      }

      let r = bgR, g = bgG, b = bgB;
      if (innerHits > 0) {
        const a2 = innerHits / 16;
        r = Math.round(r * (1 - a2) + inR * a2);
        g = Math.round(g * (1 - a2) + inG * a2);
        b = Math.round(b * (1 - a2) + inB * a2);
      }
      if (emblemHits > 0) {
        const a3 = emblemHits / 16;
        r = Math.round(r * (1 - a3) + acR * a3);
        g = Math.round(g * (1 - a3) + acG * a3);
        b = Math.round(b * (1 - a3) + acB * a3);
      }
      const idx = (py * S + px) * 4;
      data[idx] = r; data[idx + 1] = g; data[idx + 2] = b; data[idx + 3] = 255;
    }
  }
  return img;
}

async function emitIconsFromSquareMaster(master, outputDir) {
  const absOut = path.resolve(outputDir);
  fs.mkdirSync(absOut, { recursive: true });

  const png512 = master.clone().resize(PNG_MASTER_SIZE, PNG_MASTER_SIZE, Jimp.RESIZE_BICUBIC);
  applyRoundedSquareMask(png512, CORNER_RADIUS_RATIO);
  forceRgbaPngColorType(png512);
  const pngOutPath = path.join(absOut, 'icon.png');
  await png512.writeAsync(pngOutPath);

  const frames = [];
  for (const size of ICO_SIZES) {
    const resized = master.clone().resize(size, size, Jimp.RESIZE_BICUBIC);
    applyRoundedSquareMask(resized, CORNER_RADIUS_RATIO);
    forceRgbaPngColorType(resized);
    frames.push({ size, pngBuffer: await resized.getBufferAsync(Jimp.MIME_PNG) });
  }

  const icoBuffer = encodePngFramesToIco(frames);
  const icoOutPath = path.join(absOut, 'icon.ico');
  fs.writeFileSync(icoOutPath, icoBuffer);

  return {
    pngOutPath,
    icoOutPath,
    icoSizes: ICO_SIZES,
    icoBytes: icoBuffer.length,
    pngBytes: fs.statSync(pngOutPath).size,
  };
}

async function generateArcIcons(sourcePath, outputDir) {
  const master = await Jimp.read(path.resolve(sourcePath));
  const minDim = Math.min(master.bitmap.width, master.bitmap.height);
  const inset = Math.round(minDim * 0.065);
  const cropSize = minDim - inset * 2;
  master.crop(Math.round((master.bitmap.width - cropSize) / 2), Math.round((master.bitmap.height - cropSize) / 2), cropSize, cropSize);
  return emitIconsFromSquareMaster(master, outputDir);
}

async function generateBrandEmblemIcons(outputDir, titleBarPath = TITLEBAR_VUE_PATH) {
  const spec = readBrandEmblemSpecFromTitleBar(titleBarPath);
  return emitIconsFromSquareMaster(renderBrandEmblemMaster(spec), outputDir);
}

if (require.main === module) {
  const firstArg = process.argv[2];
  const defaultOut = path.resolve(__dirname, '../build');
  if (!firstArg) {
    console.error('Usage:\n  node scripts/generate-arc-icons.cjs <source-image> [output-dir]\n  node scripts/generate-arc-icons.cjs --brand-emblem [output-dir]');
    process.exit(1);
  }
  const run = firstArg === '--brand-emblem'
    ? generateBrandEmblemIcons(process.argv[3] || defaultOut)
    : generateArcIcons(firstArg, process.argv[3] || defaultOut);

  run
    .then((res) => console.log('Generated A.R.C. icons:', JSON.stringify(res)))
    .catch((err) => { console.error('Icon generation failed:', err); process.exit(1); });
}

module.exports = {
  ICO_SIZES,
  CANONICAL_COLORS,
  encodePngFramesToIco,
  parseSvgStraightSegments,
  readBrandEmblemSpecFromTitleBar,
  generateArcIcons,
  generateBrandEmblemIcons,
};
