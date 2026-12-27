import type { TerminalLog } from '../../stores/terminal.store';

export interface LogOccurrence {
  id: string;
  timestamp: TerminalLog['timestamp'];
}

export interface GroupedLogEntry {
  log: TerminalLog;
  count: number;
  firstTimestamp: TerminalLog['timestamp'];
  lastTimestamp: TerminalLog['timestamp'];
  occurrences: LogOccurrence[];
}

export function groupTerminalLogs(
  logs: readonly TerminalLog[],
  serializeDetails: (details: unknown) => string
): GroupedLogEntry[] {
  const result: GroupedLogEntry[] = [];
  for (const log of logs) {
    const serialized = log.details ? serializeDetails(log.details) : '';
    const prev = result[result.length - 1];
    if (
      prev &&
      prev.log.level === log.level &&
      prev.log.message === log.message &&
      (prev.log.details ? serializeDetails(prev.log.details) : '') === serialized
    ) {
      prev.count += 1;
      prev.lastTimestamp = log.timestamp;
      prev.occurrences.push({ id: log.id, timestamp: log.timestamp });
    } else {
      result.push({
        log,
        count: 1,
        firstTimestamp: log.timestamp,
        lastTimestamp: log.timestamp,
        occurrences: [{ id: log.id, timestamp: log.timestamp }]
      });
    }
  }
  return result;
}

export function formatGroupedLogCopyPayload(
  group: GroupedLogEntry,
  formatTime: (raw: TerminalLog['timestamp']) => string,
  serializeDetails: (details: unknown) => string
): string {
  const headerTime = group.count > 1
    ? `${formatTime(group.firstTimestamp)} – ${formatTime(group.lastTimestamp)}`
    : formatTime(group.lastTimestamp);
  const suffix = group.count > 1 ? ` (×${group.count})` : '';
  const occurrencesText = group.count > 1
    ? `\nOccurrences:\n${group.occurrences.map((occ, idx) => `  #${idx + 1} [${formatTime(occ.timestamp)}] (${occ.id})`).join('\n')}`
    : '';
  const detailsText = group.log.details ? `\n${serializeDetails(group.log.details)}` : '';
  return `[${headerTime}] ${group.log.level} ${group.log.message}${suffix}${occurrencesText}${detailsText}`;
}
