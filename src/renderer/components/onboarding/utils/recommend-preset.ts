import type { GraphicsPreset } from '../../../features/settings/logic/graphics-presets';

/**
 * Recommend permanent Reactor graphics preset based on detected GPU VRAM (MB):
 * - null / undefined / NaN / <= 0 -> 'Balanced'
 * - < 4096 -> 'Eco'
 * - 4096 .. 6143 -> 'Balanced'
 * - 6144 .. 8191 -> 'HighFidelity'
 * - 8192 .. 12287 -> 'Cinematic'
 * - >= 12288 -> 'Ultra'
 *
 * All 5 permanent profiles remain selectable by the user regardless of VRAM;
 * actual runtime safety is governed by framebuffer capability sanitization and the adaptive FPS governor.
 */
export function recommendGraphicsPreset(
  vramTotalMb: number | null | undefined
): GraphicsPreset {
  if (vramTotalMb == null || Number.isNaN(vramTotalMb) || vramTotalMb <= 0) {
    return 'Balanced';
  }
  if (vramTotalMb < 4096) {
    return 'Eco';
  }
  if (vramTotalMb < 6144) {
    return 'Balanced';
  }
  if (vramTotalMb < 8192) {
    return 'HighFidelity';
  }
  if (vramTotalMb < 12288) {
    return 'Cinematic';
  }
  return 'Ultra';
}
