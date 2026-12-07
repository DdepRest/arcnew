import { describe, it, expect, vi } from 'vitest';
import {
  prepareLocalAudioSamples,
  executeChunkedWhisperTranscription,
  appendBoundedDebugLog,
  inferAudioMimeType,
  isSupportedMediaFile,
  WHISPER_UPLOAD_CHUNK_SIZE_BYTES
} from './transcription-io.helper';

describe('transcription-io.helper', () => {
  describe('appendBoundedDebugLog, inferAudioMimeType, isSupportedMediaFile', () => {
    it('caps debug logs at maxEntries (200) using circular buffer replacement', () => {
      const logs: string[] = [];
      for (let i = 0; i < 205; i++) {
        appendBoundedDebugLog(logs, 'LOG', [`entry-${i}`], 200);
      }
      expect(logs).toHaveLength(200);
      expect(logs[0]).toContain('entry-5');
      expect(logs[199]).toContain('entry-204');
    });

    it('infers audio mime type from File.type or extension', () => {
      expect(inferAudioMimeType({ name: 'clip.m4a', type: '' } as File)).toBe('audio/m4a');
      expect(inferAudioMimeType({ name: 'voice.ogg', type: '' } as File)).toBe('audio/ogg');
      expect(inferAudioMimeType({ name: 'track.wav', type: 'audio/wav' } as File)).toBe('audio/wav');
      expect(inferAudioMimeType({ name: 'unknown.bin', type: '' } as File)).toBe('audio/mp3');
    });

    it('checks supported media file MIME prefix', () => {
      expect(isSupportedMediaFile({ name: 'song.mp3', type: 'audio/mpeg' } as File)).toBe(true);
      expect(isSupportedMediaFile({ name: 'movie.mkv', type: 'video/x-matroska' } as File)).toBe(true);
      expect(isSupportedMediaFile({ name: 'notes.txt', type: 'text/plain' } as File)).toBe(false);
    });
  });

  describe('prepareLocalAudioSamples AudioContext lifecycle', () => {
    it('does NOT instantiate AudioContext when file.arrayBuffer() rejects', async () => {
      const audioContextSpy = vi.fn();
      (globalThis as any).window = {
        AudioContext: audioContextSpy
      };

      const failingFile = {
        arrayBuffer: vi.fn().mockRejectedValue(new Error('Disk read error'))
      } as unknown as File;

      await expect(prepareLocalAudioSamples(failingFile)).rejects.toThrow('Disk read error');
      expect(audioContextSpy).not.toHaveBeenCalled();
    });

    it('closes AudioContext in finally even when decodeAudioData rejects', async () => {
      const closeSpy = vi.fn().mockResolvedValue(undefined);
      class MockAudioContext {
        sampleRate = 16000;
        decodeAudioData = vi.fn().mockRejectedValue(new Error('Corrupt audio header'));
        close = closeSpy;
      }
      (globalThis as any).window = {
        AudioContext: MockAudioContext
      };

      const file = {
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(16))
      } as unknown as File;

      await expect(prepareLocalAudioSamples(file)).rejects.toThrow('Corrupt audio header');
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });

    it('closes AudioContext in finally when OfflineAudioContext.startRendering rejects', async () => {
      const closeSpy = vi.fn().mockResolvedValue(undefined);
      class MockAudioContext {
        sampleRate = 48000;
        decodeAudioData = vi.fn().mockResolvedValue({
          sampleRate: 48000,
          duration: 1,
          getChannelData: () => new Float32Array(48000)
        });
        close = closeSpy;
      }
      class MockOfflineAudioContext {
        destination = {};
        createBufferSource() {
          return { buffer: null, connect: vi.fn(), start: vi.fn() };
        }
        startRendering() {
          return Promise.reject(new Error('Resample failure'));
        }
      }
      (globalThis as any).window = { AudioContext: MockAudioContext };
      (globalThis as any).OfflineAudioContext = MockOfflineAudioContext;

      const file = {
        arrayBuffer: vi.fn().mockResolvedValue(new ArrayBuffer(32))
      } as unknown as File;

      await expect(prepareLocalAudioSamples(file)).rejects.toThrow('Resample failure');
      expect(closeSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('executeChunkedWhisperTranscription', () => {
    it('uploads chunks in 10MB slices and aborts immediately when shouldAbort() becomes true without starting inference', async () => {
      const samples = new Float32Array((WHISPER_UPLOAD_CHUNK_SIZE_BYTES / 4) + 100);
      let aborted = false;

      const sendAudioChunk = vi.fn().mockImplementation(async () => {
        aborted = true; // Abort after 1st chunk
        return { success: true };
      });
      const transcribeWhisperChunked = vi.fn();

      const res = await executeChunkedWhisperTranscription({
        samples,
        modelId: 'Xenova/whisper-tiny',
        device: 'cpu',
        transport: { sendAudioChunk, transcribeWhisperChunked },
        shouldAbort: () => aborted
      });

      expect(res).toEqual({
        success: false,
        cancelled: true,
        error: 'Transcription cancelled'
      });
      expect(sendAudioChunk).toHaveBeenCalledTimes(1);
      expect(transcribeWhisperChunked).not.toHaveBeenCalled();
    });

    it('falls back to CPU when GPU (dml/cuda) fails with a non-cancellation error, but NEVER falls back on cancellation', async () => {
      const samples = new Float32Array(100);
      const sendAudioChunk = vi.fn().mockResolvedValue({ success: true });
      const onGpuFallback = vi.fn();

      // Case 1: GPU hardware failure -> retries on CPU
      const transcribeGpuFail = vi
        .fn()
        .mockResolvedValueOnce({ success: false, error: 'DML device lost' })
        .mockResolvedValueOnce({ success: true, result: { text: 'CPU fallback ok', chunks: [] } });

      const fallbackRes = await executeChunkedWhisperTranscription({
        samples,
        modelId: 'Xenova/whisper-small',
        device: 'dml',
        transport: { sendAudioChunk, transcribeWhisperChunked: transcribeGpuFail },
        shouldAbort: () => false,
        onGpuFallback
      });

      expect(fallbackRes.success).toBe(true);
      expect(fallbackRes.usedCpuFallback).toBe(true);
      expect(onGpuFallback).toHaveBeenCalledWith('DML device lost');
      expect(transcribeGpuFail).toHaveBeenCalledTimes(2);
      expect(transcribeGpuFail.mock.calls[1][2]).toBe('cpu');

      // Case 2: Cancelled error during GPU run -> returns cancelled: true without CPU fallback
      const transcribeCancelled = vi
        .fn()
        .mockResolvedValueOnce({ success: false, error: 'Operation cancelled by user' });

      const cancelRes = await executeChunkedWhisperTranscription({
        samples,
        modelId: 'Xenova/whisper-small',
        device: 'dml',
        transport: { sendAudioChunk, transcribeWhisperChunked: transcribeCancelled },
        shouldAbort: () => false
      });

      expect(cancelRes).toEqual({
        success: false,
        cancelled: true,
        error: 'Operation cancelled by user'
      });
      expect(transcribeCancelled).toHaveBeenCalledTimes(1);
    });
  });
});
