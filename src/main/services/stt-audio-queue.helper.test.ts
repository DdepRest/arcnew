import { describe, it, expect, vi } from 'vitest';
import {
  SttAudioQueue,
  normalizeSttAudioSamples,
  MAX_PENDING_STT_SAMPLES,
  MAX_IN_FLIGHT_STT_CHUNKS,
  FOLLOW_UP_FLUSH_SAMPLE_THRESHOLD,
  STT_SAMPLE_RATE
} from './stt-audio-queue.helper';

describe('stt-audio-queue.helper', () => {
  describe('normalizeSttAudioSamples', () => {
    it('returns Float32Array directly when already a Float32Array with length > 0', () => {
      const f32 = new Float32Array([0.1, -0.2, 0.5]);
      expect(normalizeSttAudioSamples(f32)).toBe(f32);
    });

    it('converts number[] and numeric-keyed plain object to Float32Array', () => {
      const fromArray = normalizeSttAudioSamples([0.25, -0.5]);
      expect(fromArray).toBeInstanceOf(Float32Array);
      expect(Array.from(fromArray!)).toEqual([0.25, -0.5]);

      const fromObject = normalizeSttAudioSamples({ 0: 0.5, 1: -0.25 });
      expect(fromObject).toBeInstanceOf(Float32Array);
      expect(Array.from(fromObject!)).toEqual([0.5, -0.25]);
    });

    it('returns null for empty or invalid payloads', () => {
      expect(normalizeSttAudioSamples(new Float32Array(0))).toBeNull();
      expect(normalizeSttAudioSamples([])).toBeNull();
      expect(normalizeSttAudioSamples({})).toBeNull();
      expect(normalizeSttAudioSamples(null)).toBeNull();
    });
  });

  describe('SttAudioQueue', () => {
    it('batches pending Float32Array chunks and sends chunk payload with sampleRate = 16000', () => {
      const sendCallbacks: Array<(err?: Error | null) => void> = [];
      const mockChild = {
        connected: true,
        send: vi.fn((_msg: any, cb?: (err?: Error | null) => void) => {
          if (cb) sendCallbacks.push(cb);
          return true;
        })
      };
      const queue = new SttAudioQueue({
        getChild: () => mockChild as any,
        isModelLoaded: () => true
      });

      const a = new Float32Array([1, 2]);
      const b = new Float32Array([3, 4]);
      queue.enqueueAndFlush(a);
      expect(mockChild.send).toHaveBeenCalledTimes(1);
      expect(mockChild.send.mock.calls[0][0]).toEqual({
        type: 'chunk',
        samples: [1, 2],
        sampleRate: STT_SAMPLE_RATE
      });
      expect(queue.getInFlightChunks()).toBe(1);
      expect(queue.getPendingSamples()).toBe(0);

      queue.enqueueAndFlush(b);
      expect(mockChild.send).toHaveBeenCalledTimes(2);
      expect(queue.getInFlightChunks()).toBe(2);
    });

    it('respects MAX_IN_FLIGHT_STT_CHUNKS and drops oldest chunks when MAX_PENDING_STT_SAMPLES is exceeded', () => {
      const sendCallbacks: Array<(err?: Error | null) => void> = [];
      const mockChild = {
        connected: true,
        send: vi.fn((_msg: any, cb?: (err?: Error | null) => void) => {
          if (cb) sendCallbacks.push(cb);
          return true;
        })
      };
      const queue = new SttAudioQueue({
        getChild: () => mockChild as any,
        isModelLoaded: () => true
      });

      // Fill 2 in-flight slots
      queue.enqueueAndFlush(new Float32Array(100));
      queue.enqueueAndFlush(new Float32Array(100));
      expect(queue.getInFlightChunks()).toBe(MAX_IN_FLIGHT_STT_CHUNKS);

      // Now enqueue chunks while at max in-flight
      const chunk1 = new Float32Array(20000);
      const chunk2 = new Float32Array(15000);
      const chunk3 = new Float32Array(10000);
      queue.enqueueAndFlush(chunk1);
      expect(queue.getPendingSamples()).toBe(20000);

      // Adding chunk2 (20000 + 15000 = 35000 > 32000) drops chunk1 (20000), leaving 15000
      queue.enqueueAndFlush(chunk2);
      expect(queue.getPendingSamples()).toBe(15000);

      // Adding chunk3 (15000 + 10000 = 25000 <= 32000) keeps both
      queue.enqueueAndFlush(chunk3);
      expect(queue.getPendingSamples()).toBe(25000);
      expect(queue.getPendingSamples()).toBeLessThanOrEqual(MAX_PENDING_STT_SAMPLES);
    });

    it('triggers follow-up flush on callback completion only when pendingAudioSamples >= FOLLOW_UP_FLUSH_SAMPLE_THRESHOLD (1024)', () => {
      const sendCallbacks: Array<(err?: Error | null) => void> = [];
      const mockChild = {
        connected: true,
        send: vi.fn((_msg: any, cb?: (err?: Error | null) => void) => {
          if (cb) sendCallbacks.push(cb);
          return true;
        })
      };
      const queue = new SttAudioQueue({
        getChild: () => mockChild as any,
        isModelLoaded: () => true
      });

      queue.enqueueAndFlush(new Float32Array(100));
      queue.enqueueAndFlush(new Float32Array(100));
      expect(mockChild.send).toHaveBeenCalledTimes(2);

      // Enqueue 512 samples (< 1024 threshold) while 2 chunks are in flight
      queue.enqueueAndFlush(new Float32Array(512));
      expect(queue.getPendingSamples()).toBe(512);

      // Complete first in-flight callback: should NOT auto-flush because 512 < 1024
      sendCallbacks[0]();
      expect(queue.getInFlightChunks()).toBe(1);
      expect(mockChild.send).toHaveBeenCalledTimes(2);
      expect(queue.getPendingSamples()).toBe(512);

      // Block 2nd slot again, add another 512 samples so pending reaches 1024
      queue.enqueueAndFlush(new Float32Array(512));
      // Notice enqueueAndFlush calls flush() directly, which flushes the 1024 samples immediately since inFlight was 1!
      expect(mockChild.send).toHaveBeenCalledTimes(3);
      expect(queue.getPendingSamples()).toBe(0);
      expect(queue.getInFlightChunks()).toBe(2);

      // Now with 2 in-flight, enqueue FOLLOW_UP_FLUSH_SAMPLE_THRESHOLD (1024) samples
      queue.enqueueAndFlush(new Float32Array(FOLLOW_UP_FLUSH_SAMPLE_THRESHOLD));
      expect(queue.getPendingSamples()).toBe(FOLLOW_UP_FLUSH_SAMPLE_THRESHOLD);

      // Completing an in-flight callback now triggers follow-up flush because pending >= 1024
      sendCallbacks[1]();
      expect(mockChild.send).toHaveBeenCalledTimes(4);
      expect(queue.getPendingSamples()).toBe(0);
    });

    it('separates clearPending() from resetForWorkerTermination() and guards stale worker callbacks', () => {
      const sendCallbacks: Array<(err?: Error | null) => void> = [];
      let currentChild: any = {
        connected: true,
        send: vi.fn((_msg: any, cb?: (err?: Error | null) => void) => {
          if (cb) sendCallbacks.push(cb);
          return true;
        })
      };
      const queue = new SttAudioQueue({
        getChild: () => currentChild,
        isModelLoaded: () => true
      });

      queue.enqueueAndFlush(new Float32Array(100));
      queue.enqueueAndFlush(new Float32Array(100));
      queue.enqueueAndFlush(new Float32Array(500));
      expect(queue.getInFlightChunks()).toBe(2);
      expect(queue.getPendingSamples()).toBe(500);
      const genBeforeClear = queue.getGeneration();

      // clearPending clears pending samples/chunks but preserves ipcInFlightChunks and generation
      queue.clearPending();
      expect(queue.getPendingSamples()).toBe(0);
      expect(queue.getInFlightChunks()).toBe(2);
      expect(queue.getGeneration()).toBe(genBeforeClear);

      // resetForWorkerTermination clears pending, resets ipcInFlightChunks to 0, and increments generation
      queue.resetForWorkerTermination();
      expect(queue.getPendingSamples()).toBe(0);
      expect(queue.getInFlightChunks()).toBe(0);
      expect(queue.getGeneration()).toBe(genBeforeClear + 1);

      // New worker starts and sends 1 chunk
      currentChild = {
        connected: true,
        send: vi.fn((_msg: any, cb?: (err?: Error | null) => void) => {
          if (cb) sendCallbacks.push(cb);
          return true;
        })
      };
      queue.enqueueAndFlush(new Float32Array(100));
      expect(queue.getInFlightChunks()).toBe(1);

      // Late callbacks from previous worker must NOT decrement the new worker's in-flight count
      sendCallbacks[0]();
      sendCallbacks[1]();
      expect(queue.getInFlightChunks()).toBe(1);
    });

    it('handles synchronous callback + throw in child.send without double-decrementing ipcInFlightChunks', () => {
      const mockChild = {
        connected: true,
        send: vi.fn((_msg: any, cb?: (err?: Error | null) => void) => {
          if (cb) cb(new Error('sync callback error'));
          throw new Error('sync send throw');
        })
      };
      const queue = new SttAudioQueue({
        getChild: () => mockChild as any,
        isModelLoaded: () => true
      });

      queue.enqueueAndFlush(new Float32Array(128));
      expect(queue.getInFlightChunks()).toBe(0);
    });
  });
});
