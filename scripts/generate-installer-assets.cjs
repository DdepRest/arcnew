#!/usr/bin/env node
/**
 * Deterministic generator for branded A.R.C. NSIS installer BMP graphics.
 * Produces NSIS-compatible 24-bit uncompressed BGR BMP assets (bottom-up rows, 4-byte aligned):
 *   - build/installerSidebar.bmp   (164 x 314)
 *   - build/uninstallerSidebar.bmp (164 x 314)
 *   - build/installerHeader.bmp    (150 x 57)
 *
 * Palette follows A.R.C. Visual Constitution:
 *   --arc-frame #070707 | --arc-plane #0A0A0A | --arc-block #101010 | --accent #EF4444
 */
'use strict';

const fs = require('fs');
const path = require('path');

const OUT_DIR = process.argv[2]
  ? path.resolve(process.argv[2])
  : path.resolve(__dirname, '..', 'build');

const FONT_5X7 = {
  A: ['01110', '10001', '10001', '11111', '10001', '10001', '10001'],
  B: ['11110', '10001', '10001', '11110', '10001', '10001', '11110'],
  C: ['01110', '10001', '10000', '10000', '10000', '10001', '01110'],
  D: ['11100', '10010', '10001', '10001', '10001', '10010', '11100'],
  E: ['11111', '10000', '10000', '11110', '10000', '10000', '11111'],
  F: ['11111', '10000', '10000', '11110', '10000', '10000', '10000'],
  G: ['01110', '10001', '10000', '10111', '10001', '10001', '01110'],
  I: ['01110', '00100', '00100', '00100', '00100', '00100', '01110'],
  L: ['10000', '10000', '10000', '10000', '10000', '10000', '11111'],
  M: ['10001', '11011', '10101', '10101', '10001', '10001', '10001'],
  N: ['10001', '11001', '10101', '10011', '10001', '10001', '10001'],
  O: ['01110', '10001', '10001', '10001', '10001', '10001', '01110'],
  P: ['11110', '10001', '10001', '11110', '10000', '10000', '10000'],
  R: ['11110', '10001', '10001', '11110', '10100', '10010', '10001'],
  S: ['01111', '10000', '10000', '01110', '00001', '00001', '11110'],
  T: ['11111', '00100', '00100', '00100', '00100', '00100', '00100'],
  U: ['10001', '10001', '10001', '10001', '10001', '10001', '01110'],
  V: ['10001', '10001', '10001', '10001', '10001', '01010', '00100'],
  W: ['10001', '10001', '10001', '10101', '10101', '11011', '10001'],
  X: ['10001', '10001', '01010', '00100', '01010', '10001', '10001'],
  '.': ['00000', '00000', '00000', '00000', '00000', '01100', '01100'],
  '-': ['00000', '00000', '00000', '11111', '00000', '00000', '00000'],
  ' ': ['00000', '00000', '00000', '00000', '00000', '00000', '00000'],
  '0': ['01110', '10001', '10011', '10101', '11001', '10001', '01110'],
  '1': ['00100', '01100', '00100', '00100', '00100', '00100', '01110'],
  '2': ['01110', '10001', '00001', '00110', '01000', '10000', '11111'],
  '3': ['11110', '00001', '00001', '01110', '00001', '00001', '11110'],
  '4': ['00010', '00110', '01010', '10010', '11111', '00010', '00010'],
  '5': ['11111', '10000', '11110', '00001', '00001', '10001', '01110'],
  '6': ['01110', '10000', '10000', '11110', '10001', '10001', '01110'],
  '7': ['11111', '00001', '00010', '00100', '01000', '01000', '01000'],
  '8': ['01110', '10001', '10001', '01110', '10001', '10001', '01110'],
  '9': ['01110', '10001', '10001', '01111', '00001', '00001', '01110']
};

class Canvas24 {
  constructor(width, height, bg = [7, 7, 7]) {
    this.width = width;
    this.height = height;
    this.data = new Float32Array(width * height * 3);
    for (let i = 0; i < width * height; i++) {
      this.data[i * 3 + 0] = bg[0];
      this.data[i * 3 + 1] = bg[1];
      this.data[i * 3 + 2] = bg[2];
    }
  }

  blendPixel(x, y, rgb, alpha) {
    const ix = Math.floor(x);
    const iy = Math.floor(y);
    if (ix < 0 || ix >= this.width || iy < 0 || iy >= this.height || alpha <= 0) return;
    const a = Math.min(1, alpha);
    const idx = (iy * this.width + ix) * 3;
    this.data[idx + 0] = this.data[idx + 0] * (1 - a) + rgb[0] * a;
    this.data[idx + 1] = this.data[idx + 1] * (1 - a) + rgb[1] * a;
    this.data[idx + 2] = this.data[idx + 2] * (1 - a) + rgb[2] * a;
  }

  fillRect(x, y, w, h, rgb, alpha = 1) {
    for (let yy = Math.max(0, Math.floor(y)); yy < Math.min(this.height, Math.ceil(y + h)); yy++) {
      for (let xx = Math.max(0, Math.floor(x)); xx < Math.min(this.width, Math.ceil(x + w)); xx++) {
        this.blendPixel(xx, yy, rgb, alpha);
      }
    }
  }

  drawRing(cx, cy, radius, thickness, rgb, alpha = 1, startDeg = 0, endDeg = 360) {
    const half = thickness * 0.5;
    const outer = radius + half + 1.5;
    for (let y = Math.max(0, Math.floor(cy - outer)); y <= Math.min(this.height - 1, Math.ceil(cy + outer)); y++) {
      for (let x = Math.max(0, Math.floor(cx - outer)); x <= Math.min(this.width - 1, Math.ceil(cx + outer)); x++) {
        const dx = x + 0.5 - cx;
        const dy = y + 0.5 - cy;
        const edge = Math.abs(Math.hypot(dx, dy) - radius) - half;
        if (edge >= 1) continue;
        if (endDeg - startDeg < 360) {
          let deg = (Math.atan2(dy, dx) * 180) / Math.PI + 90;
          if (deg < 0) deg += 360;
          const s = ((startDeg % 360) + 360) % 360;
          const e = ((endDeg % 360) + 360) % 360;
          if (!(s <= e ? deg >= s && deg <= e : deg >= s || deg <= e)) continue;
        }
        this.blendPixel(x, y, rgb, alpha * Math.max(0, Math.min(1, 0.7 - edge)));
      }
    }
  }

  drawGlow(cx, cy, radius, rgb, maxAlpha) {
    for (let y = Math.max(0, Math.floor(cy - radius)); y <= Math.min(this.height - 1, Math.ceil(cy + radius)); y++) {
      for (let x = Math.max(0, Math.floor(cx - radius)); x <= Math.min(this.width - 1, Math.ceil(cx + radius)); x++) {
        const d = Math.hypot(x + 0.5 - cx, y + 0.5 - cy);
        if (d >= radius) continue;
        const t = 1 - d / radius;
        this.blendPixel(x, y, rgb, maxAlpha * t * t * t);
      }
    }
  }

  drawReactorEmblem(cx, cy, scale, accentRgb, mutedRgb, isUninstall) {
    this.drawGlow(cx, cy, 42 * scale, accentRgb, isUninstall ? 0.14 : 0.24);
    this.drawGlow(cx, cy, 18 * scale, accentRgb, isUninstall ? 0.22 : 0.38);
    this.drawRing(cx, cy, 44 * scale, 1.0, [255, 255, 255], 0.09);
    for (let i = 0; i < 24; i++) {
      const angle = (i * 15 * Math.PI) / 180;
      const isMajor = i % 6 === 0;
      const rIn = (isMajor ? 39 : 41.5) * scale;
      const rOut = 46.5 * scale;
      for (let s = 0; s <= 6; s++) {
        const r = rIn + ((rOut - rIn) * s) / 6;
        this.blendPixel(cx + Math.cos(angle) * r, cy + Math.sin(angle) * r, isMajor ? accentRgb : mutedRgb, isMajor ? 0.8 : 0.35);
      }
    }
    this.drawRing(cx, cy, 31 * scale, 2.2 * scale, accentRgb, 0.9, 12, 108);
    this.drawRing(cx, cy, 31 * scale, 2.2 * scale, accentRgb, 0.9, 132, 228);
    this.drawRing(cx, cy, 31 * scale, 2.2 * scale, accentRgb, 0.9, 252, 348);
    this.drawRing(cx, cy, 20 * scale, 1.1, [235, 235, 235], 0.42);
    this.drawRing(cx, cy, 13 * scale, 1.8 * scale, accentRgb, 0.92);
    this.drawGlow(cx, cy, 7.5 * scale, [255, 225, 225], isUninstall ? 0.55 : 0.85);
    this.drawRing(cx, cy, 2.5 * scale, 4.5 * scale, [255, 240, 240], isUninstall ? 0.7 : 0.95);
  }

  measureText(text, scale, letterGap = 1) {
    return text.length ? text.length * (5 * scale) + (text.length - 1) * letterGap * scale : 0;
  }

  drawText(text, x, y, scale, rgb, alpha = 1, letterGap = 1) {
    let cursor = Math.round(x);
    for (const rawCh of text.toUpperCase()) {
      const glyph = FONT_5X7[rawCh] || FONT_5X7[' '];
      for (let row = 0; row < glyph.length; row++) {
        for (let col = 0; col < glyph[row].length; col++) {
          if (glyph[row][col] === '1') this.fillRect(cursor + col * scale, y + row * scale, scale, scale, rgb, alpha);
        }
      }
      cursor += (5 + letterGap) * scale;
    }
  }

  drawCenteredText(text, cx, y, scale, rgb, alpha = 1, letterGap = 1) {
    this.drawText(text, Math.round(cx - this.measureText(text, scale, letterGap) / 2), y, scale, rgb, alpha, letterGap);
  }

  toBmp24Buffer() {
    const rowSize = Math.ceil((this.width * 3) / 4) * 4;
    const pixelArraySize = rowSize * this.height;
    const fileSize = 54 + pixelArraySize;
    const buf = Buffer.alloc(fileSize);
    buf.write('BM', 0, 'ascii');
    buf.writeUInt32LE(fileSize, 2);
    buf.writeUInt32LE(54, 10);
    buf.writeUInt32LE(40, 14);
    buf.writeInt32LE(this.width, 18);
    buf.writeInt32LE(this.height, 22);
    buf.writeUInt16LE(1, 26);
    buf.writeUInt16LE(24, 28);
    buf.writeUInt32LE(pixelArraySize, 34);
    buf.writeInt32LE(2835, 38);
    buf.writeInt32LE(2835, 42);
    for (let y = 0; y < this.height; y++) {
      const srcY = this.height - 1 - y;
      const rowOffset = 54 + y * rowSize;
      for (let x = 0; x < this.width; x++) {
        const srcIdx = (srcY * this.width + x) * 3;
        const dstIdx = rowOffset + x * 3;
        buf[dstIdx + 0] = Math.max(0, Math.min(255, Math.round(this.data[srcIdx + 2])));
        buf[dstIdx + 1] = Math.max(0, Math.min(255, Math.round(this.data[srcIdx + 1])));
        buf[dstIdx + 2] = Math.max(0, Math.min(255, Math.round(this.data[srcIdx + 0])));
      }
    }
    return buf;
  }
}

function buildSidebar(isUninstall) {
  const W = 164, H = 314;
  const c = new Canvas24(W, H, [7, 7, 7]);
  const accent = isUninstall ? [185, 78, 62] : [239, 68, 68];
  const muted = [148, 152, 158];
  for (let y = 0; y < H; y++) c.fillRect(0, y, W, 1, [14, 14, 15], Math.sin((y / H) * Math.PI) * 0.48);
  for (let x = 16; x < W; x += 24) c.fillRect(x, 0, 1, H, [255, 255, 255], 0.025);
  for (let y = 20; y < H; y += 24) c.fillRect(0, y, W, 1, [255, 255, 255], 0.025);
  c.fillRect(0, 0, W, 2, accent, 0.92);
  c.fillRect(W - 1, 0, 1, H, [255, 255, 255], 0.12);
  c.fillRect(14, 18, 22, 1, accent, 0.9);
  c.fillRect(W - 36, 18, 22, 1, [255, 255, 255], 0.16);
  c.fillRect(12, H - 14, 10, 1, accent, 0.65);
  c.fillRect(12, H - 23, 1, 10, accent, 0.65);
  c.fillRect(W - 22, H - 14, 10, 1, [255, 255, 255], 0.18);
  c.fillRect(W - 13, H - 23, 1, 10, [255, 255, 255], 0.18);
  c.drawCenteredText(isUninstall ? 'UNINSTALL' : 'INSTALLER', W / 2, 28, 1, muted, 0.72, 2);
  c.drawReactorEmblem(W / 2, 122, 1.05, accent, muted, isUninstall);
  c.fillRect(28, 189, W - 56, 1, [255, 255, 255], 0.12);
  c.drawCenteredText('A.R.C.', W / 2, 204, 3, [242, 242, 244], 1, 1);
  c.drawCenteredText('AUTONOMOUS', W / 2, 236, 1, accent, 0.92, 1);
  c.drawCenteredText('REACTOR CORE', W / 2, 248, 1, [196, 199, 204], 0.85, 1);
  c.fillRect(28, 268, W - 56, 1, [255, 255, 255], 0.08);
  c.drawCenteredText('WIN X64', W / 2, 280, 1, muted, 0.65, 1);
  c.drawCenteredText(isUninstall ? 'DATA SAFE' : 'AUTO UPDATE', W / 2, 292, 1, accent, 0.78, 1);
  return c.toBmp24Buffer();
}

function buildHeader() {
  const W = 150, H = 57;
  const c = new Canvas24(W, H, [8, 8, 8]);
  const accent = [239, 68, 68];
  const muted = [150, 154, 160];
  for (let x = 0; x < W; x++) c.fillRect(x, 0, 1, H, [18, 18, 20], (x / W) * 0.45);
  c.fillRect(0, 0, W, 1, [255, 255, 255], 0.06);
  c.fillRect(0, H - 1, W, 1, accent, 0.85);
  c.fillRect(0, H - 2, W, 1, [255, 255, 255], 0.08);
  c.drawReactorEmblem(W - 29, H / 2 - 1, 0.42, accent, muted, false);
  c.drawText('A.R.C.', 12, 15, 2, [242, 242, 244], 1, 1);
  c.drawText('SETUP X64', 12, 35, 1, muted, 0.8, 1);
  return c.toBmp24Buffer();
}

fs.mkdirSync(OUT_DIR, { recursive: true });
for (const item of [
  { file: 'installerSidebar.bmp', buf: buildSidebar(false) },
  { file: 'uninstallerSidebar.bmp', buf: buildSidebar(true) },
  { file: 'installerHeader.bmp', buf: buildHeader() }
]) {
  const target = path.join(OUT_DIR, item.file);
  fs.writeFileSync(target, item.buf);
  console.log(`[Installer Assets] Generated ${target} (${item.buf.length} bytes)`);
}
