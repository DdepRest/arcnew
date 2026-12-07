import type * as cp from 'child_process';

export const MAX_PENDING_STT_SAMPLES = 32000; // 2s cap at 16kHz
export const MAX_IN_FLIGHT_STT_CHUNKS = 2;
export const FOLLOW_UP_FLUSH_SAMPLE_THRESHOLD = 1024;
export const STT_SAMPLE_RATE = 16000;

export interface SttAudioQueueContext {
  getChild: () => cp.ChildProcess | null;
  isModelLoaded: () => boolean;
}

export function normalizeSttAudioSamples(
  samples: Float32Array | number[] | object | null | undefined
): Float32Array | null {
  if (!samples) return null;
  let f32: Float32Array | null = null;
  if (samples instanceof Float32Array) {
    f32 = samples;
  } else if (Buffer.isBuffer(samples) || samples instanceof Uint8Array) {
    const u8 = samples as Uint8Array;
    f32 = new Float32Array(u8.buffer.slice(u8.byteOffset, u8.byteOffset + u8.byteLength));
  } else if (Array.isArray(samples)) {
    f32 = new Float32Array(samples);
  } else if (typeof samples === 'object' && 'buffer' in samples && (samples as { buffer?: ArrayBufferLike }).buffer) {
    const view = samples as { buffer: ArrayBufferLike; byteOffset?: number; byteLength?: number };
    const offset = view.byteOffset || 0;
    const length = view.byteLength || 0;
    f32 = new Float32Array((view.buffer as ArrayBuffer).slice(offset, offset + length));
  } else if (typeof samples === 'object') {
    f32 = new Float32Array(Object.values(samples));
  }
  if (!f32 || f32.length === 0) return null;
  return f32;
}

export class SttAudioQueue {
  private pendingAudioChunks: Float32Array[] = [];
  private pendingAudioSamples = 0;
  private ipcInFlightChunks = 0;
  private generation = 0;
  private readonly context: SttAudioQueueContext;

  constructor(context: SttAudioQueueContext) {
    this.context = context;
  }

  enqueueAndFlush(f32: Float32Array): void {
    if (!f32 || f32.length === 0) return;
    this.pendingAudioChunks.push(f32);
    this.pendingAudioSamples += f32.length;

    while (this.pendingAudioSamples > MAX_PENDING_STT_SAMPLES && this.pendingAudioChunks.length > 1) {
      const dropped = this.pendingAudioChunks.shift()!;
      this.pendingAudioSamples -= dropped.length;
    }

    this.flush();
  }

  flush(): void {
    const child = this.context.getChild();
    if (!this.context.isModelLoaded() || !child?.connected) {
      this.resetForWorkerTermination();
      return;
    }
    if (this.ipcInFlightChunks >= MAX_IN_FLIGHT_STT_CHUNKS || this.pendingAudioSamples === 0) {
      return;
    }

    let merged: Float32Array;
    if (this.pendingAudioChunks.length === 1) {
      merged = this.pendingAudioChunks[0];
    } else {
      merged = new Float32Array(this.pendingAudioSamples);
      let offset = 0;
      for (const chunk of this.pendingAudioChunks) {
        merged.set(chunk, offset);
        offset += chunk.length;
      }
    }

    const sendGeneration = this.generation;
    const targetChild = child;
    this.pendingAudioChunks = [];
    this.pendingAudioSamples = 0;
    this.ipcInFlightChunks++;
    let callbackHandled = false;

    try {
      targetChild.send({ type: 'chunk', samples: Array.from(merged), sampleRate: STT_SAMPLE_RATE }, () => {
        if (callbackHandled) return;
        callbackHandled = true;
        if (this.generation !== sendGeneration || this.context.getChild() !== targetChild) {
          return;
        }
        this.ipcInFlightChunks = Math.max(0, this.ipcInFlightChunks - 1);
        if (this.pendingAudioSamples >= FOLLOW_UP_FLUSH_SAMPLE_THRESHOLD) {
          this.flush();
        }
      });
    } catch {
      if (!callbackHandled && this.generation === sendGeneration && this.context.getChild() === targetChild) {
        callbackHandled = true;
        this.ipcInFlightChunks = Math.max(0, this.ipcInFlightChunks - 1);
      }
    }
  }

  clearPending(): void {
    this.pendingAudioChunks = [];
    this.pendingAudioSamples = 0;
  }

  resetForWorkerTermination(): void {
    this.pendingAudioChunks = [];
    this.pendingAudioSamples = 0;
    this.ipcInFlightChunks = 0;
    this.generation++;
  }

  getPendingSamples(): number {
    return this.pendingAudioSamples;
  }

  getInFlightChunks(): number {
    return this.ipcInFlightChunks;
  }

  getGeneration(): number {
    return this.generation;
  }
}
