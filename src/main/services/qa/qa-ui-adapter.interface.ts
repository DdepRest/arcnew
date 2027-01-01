import type { QaUiProbeSnapshot } from './qa-assertion.evaluator';

export interface QaUiActionResult {
  ok: boolean;
  resultCode: string;
  probe?: QaUiProbeSnapshot;
  screenshotRelPath?: string;
  error?: string;
}

/**
 * UI automation adapter contract.
 * MVP implements loopback-only CDP for isolated A.R.C. Target windows.
 * Future Windows UIA/FlaUI adapters can implement this same interface.
 */
export interface QaUiAutomationAdapter {
  connect(timeoutMs?: number): Promise<{ ok: boolean; error?: string }>;
  disconnect(): Promise<void>;
  waitReady(timeoutMs?: number): Promise<QaUiActionResult>;
  waitTestId(selector: string, timeoutMs?: number): Promise<QaUiActionResult>;
  clickTestId(selector: string, timeoutMs?: number): Promise<QaUiActionResult>;
  fillTestId(selector: string, value: string, timeoutMs?: number): Promise<QaUiActionResult>;
  assertVisible(selector: string, timeoutMs?: number): Promise<QaUiActionResult>;
  assertText(selector: string, expected: string, matchMode: 'equals' | 'contains', timeoutMs?: number): Promise<QaUiActionResult>;
  captureScreenshot(evidenceDir: string, artifactName?: string): Promise<QaUiActionResult>;
}
