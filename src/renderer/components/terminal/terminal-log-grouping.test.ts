import { describe, it, expect } from 'vitest';
import type { TerminalLog } from '../../stores/terminal.store';
import { formatGroupedLogCopyPayload, groupTerminalLogs } from './terminal-log-grouping';

describe('Terminal log grouping evidence preservation (ARC-143)', () => {
  it('groups consecutive identical logs without mutating source records and preserves all timestamps', () => {
    const logs: TerminalLog[] = [
      { id: 'l1', level: 'WARN', message: 'Retry connection', timestamp: new Date('2026-12-27T10:00:01.100Z') },
      { id: 'l2', level: 'WARN', message: 'Retry connection', timestamp: new Date('2026-12-27T10:00:04.250Z') },
      { id: 'l3', level: 'INFO', message: 'Connected', timestamp: new Date('2026-12-27T10:00:05.000Z') }
    ];
    const snapshot = logs.map((l) => ({ ...l, ts: (l.timestamp as Date).getTime() }));

    const grouped = groupTerminalLogs(logs, (d) => JSON.stringify(d));
    expect(grouped).toHaveLength(2);
    expect(grouped[0].count).toBe(2);
    expect(grouped[0].firstTimestamp).toBe(logs[0].timestamp);
    expect(grouped[0].lastTimestamp).toBe(logs[1].timestamp);
    expect(grouped[0].occurrences).toEqual([
      { id: 'l1', timestamp: logs[0].timestamp },
      { id: 'l2', timestamp: logs[1].timestamp }
    ]);

    expect(logs.map((l) => ({ ...l, ts: (l.timestamp as Date).getTime() }))).toEqual(snapshot);
  });

  it('includes timestamp range and individual occurrence lines when copying grouped entries', () => {
    const logs: TerminalLog[] = [
      { id: 'err-1', level: 'ERROR', message: 'Timeout', timestamp: new Date('2026-12-27T10:00:01.000Z') },
      { id: 'err-2', level: 'ERROR', message: 'Timeout', timestamp: new Date('2026-12-27T10:00:03.000Z') }
    ];
    const [group] = groupTerminalLogs(logs, String);
    const fmt = (raw: TerminalLog['timestamp']) => (raw as Date).toISOString().slice(11, 23);

    const payload = formatGroupedLogCopyPayload(group, fmt, String);
    expect(payload).toContain('10:00:01.000 – 10:00:03.000');
    expect(payload).toContain('(×2)');
    expect(payload).toContain('#1 [10:00:01.000] (err-1)');
    expect(payload).toContain('#2 [10:00:03.000] (err-2)');
  });
});
