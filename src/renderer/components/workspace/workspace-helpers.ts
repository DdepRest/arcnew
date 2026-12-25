export type WorkspaceStatusTone = 'ok' | 'warn' | 'err' | 'off' | 'accent';

export interface WorkspaceTabItem {
  id: string;
  label: string;
  count?: number;
  dotClass?: string;
  testId?: string;
}

export interface WorkspaceStatusClasses {
  dotClass: string;
  textClass: string;
}

const STATUS_CLASS_MAP: Record<WorkspaceStatusTone, WorkspaceStatusClasses> = {
  ok: { dotClass: 'bg-[var(--status-ok)]', textClass: 'text-[var(--status-ok)]' },
  warn: { dotClass: 'bg-[var(--status-warn)]', textClass: 'text-[var(--status-warn)]' },
  err: { dotClass: 'bg-[var(--status-err)]', textClass: 'text-[var(--status-err)]' },
  off: { dotClass: 'bg-[var(--status-off)]', textClass: 'text-[var(--arc-text-muted)]' },
  accent: { dotClass: 'bg-[var(--accent)]', textClass: 'text-[var(--arc-text-primary)]' }
};

export function resolveWorkspaceStatusClasses(tone: WorkspaceStatusTone): WorkspaceStatusClasses {
  return STATUS_CLASS_MAP[tone] ?? STATUS_CLASS_MAP.off;
}

/**
 * Resolves the next active tab index for roving horizontal tablist navigation.
 * Returns -1 when the pressed key is not a tablist navigation key.
 */
export function resolveNextTabIndex(
  currentIndex: number,
  total: number,
  key: string
): number {
  if (total <= 0) return -1;
  if (key === 'ArrowRight') return (currentIndex + 1) % total;
  if (key === 'ArrowLeft') return (currentIndex - 1 + total) % total;
  if (key === 'Home') return 0;
  if (key === 'End') return total - 1;
  return -1;
}
