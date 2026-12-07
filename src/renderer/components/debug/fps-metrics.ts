export const FPS_BUFFER_SIZE = 60;

export type FpsStatus = 'ok' | 'warn' | 'err';

export interface FpsRingBufferState {
  buffer: Float32Array;
  head: number;
  filledCount: number;
}

export interface FpsSparklinePath {
  line: string;
  area: string;
  lastPoint: { x: number; y: number };
}

export function createFpsRingBuffer(size: number = FPS_BUFFER_SIZE): FpsRingBufferState {
  return {
    buffer: new Float32Array(size),
    head: 0,
    filledCount: 0
  };
}

export function resetFpsRingBuffer(state: FpsRingBufferState): void {
  state.head = 0;
  state.filledCount = 0;
}

export function pushFpsSample(state: FpsRingBufferState, sample: number): void {
  const size = state.buffer.length;
  state.buffer[state.head] = sample;
  state.head = (state.head + 1) % size;
  if (state.filledCount < size) state.filledCount++;
}

export function computeWindowMinMax(
  state: FpsRingBufferState,
  windowSize: number = 10
): { min: number; max: number } {
  const size = state.buffer.length;
  let cMin = 999;
  let cMax = 0;
  const searchLimit = Math.min(windowSize, state.filledCount);
  for (let i = 1; i <= searchLimit; i++) {
    const v = state.buffer[(state.head - i + size) % size];
    if (v < cMin) cMin = v;
    if (v > cMax) cMax = v;
  }
  return { min: cMin, max: cMax };
}

export function computeStandardDeviation(state: FpsRingBufferState): string {
  if (state.filledCount === 0) return '0.0';
  let sum = 0;
  for (let i = 0; i < state.filledCount; i++) sum += state.buffer[i];
  const avg = sum / state.filledCount;
  let squareDiffs = 0;
  for (let i = 0; i < state.filledCount; i++) squareDiffs += Math.pow(state.buffer[i] - avg, 2);
  return Math.sqrt(squareDiffs / state.filledCount).toFixed(1);
}

export function countLongAnimationFrames(durations: readonly number[]): number {
  return durations.filter(d => d > 50).length;
}

export function computeStabilityScore(
  standardDeviationStr: string,
  totalSharpDropsCount: number,
  longFramesCount: number
): number {
  const sd = parseFloat(standardDeviationStr);
  const score = 100 - (sd * 3.5) - (totalSharpDropsCount * 4) - (longFramesCount * 2);
  return Math.max(10, Math.min(100, Math.round(score)));
}

export function formatFrameDurationMs(realFps: number): string {
  if (realFps <= 0) return '0.0';
  return (1000 / realFps).toFixed(1);
}

export function classifyFpsStatus(realFps: number, totalSharpDropsCount: number): FpsStatus {
  if (realFps < 28) return 'err';
  return (realFps < 48 || totalSharpDropsCount > 5) ? 'warn' : 'ok';
}

export function getFpsStatusTitle(status: FpsStatus): string {
  return status === 'err' ? 'КРИТИЧНО' : status === 'warn' ? 'ПРОСАДКА' : 'НОРМА';
}

export function isSharpFpsDrop(prevFps: number, delta: number): boolean {
  return prevFps > 0 && delta < -18;
}

export function buildFpsSparklinePath(
  state: FpsRingBufferState,
  monitorHz: number
): FpsSparklinePath {
  const size = state.buffer.length;
  const count = Math.min(60, Math.max(2, state.filledCount));
  const points: { x: number; y: number }[] = [];
  const maxScale = Math.max(60, monitorHz * 1.1);

  for (let i = 0; i < count; i++) {
    const idx = (state.head - count + i + size) % size;
    const val = state.filledCount > 0 ? state.buffer[idx] : 60;
    const x = (i / (count - 1)) * 100;
    const ratio = Math.max(0, Math.min(val, maxScale)) / maxScale;
    const y = 22 - (ratio * 20);
    points.push({ x, y });
  }

  if (points.length < 2) {
    return { line: 'M 0 12 L 100 12', area: 'M 0 12 L 100 12 L 100 24 L 0 24 Z', lastPoint: { x: 100, y: 12 } };
  }

  const line = points.map((p, idx) => `${idx === 0 ? 'M' : 'L'} ${p.x.toFixed(1)} ${p.y.toFixed(1)}`).join(' ');
  const area = `${line} L 100 24 L 0 24 Z`;
  return { line, area, lastPoint: points[points.length - 1] };
}
