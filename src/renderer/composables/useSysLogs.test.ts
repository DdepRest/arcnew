import { describe, it, expect } from 'vitest';
import { safeStringifyLog } from './useSysLogs';

describe('useSysLogs safeStringifyLog', () => {
  it('redacts bearer tokens, API keys, and query credentials', () => {
    const raw = 'Authorization: Bearer sk-abc123456789012345678901 https://api.example.com?key=AIzaSyDummySecretValue123456';
    const sanitized = safeStringifyLog(raw);
    expect(sanitized).not.toContain('sk-abc123456789012345678901');
    expect(sanitized).not.toContain('AIzaSyDummySecretValue123456');
  });

  it('handles circular objects without throwing and still masks secrets', () => {
    const payload: Record<string, any> = { token: 'sk-1234567890abcdefghijklmnop' };
    payload.self = payload;
    const sanitized = safeStringifyLog(payload);
    expect(sanitized).toContain('[Circular]');
    expect(sanitized).not.toContain('sk-1234567890abcdefghijklmnop');
  });

  it('redacts secrets inside Error messages', () => {
    const err = new Error('Request failed with AIzaSySuperSecretKeyValue999999');
    const sanitized = safeStringifyLog(err);
    expect(sanitized).not.toContain('AIzaSySuperSecretKeyValue999999');
  });
});
