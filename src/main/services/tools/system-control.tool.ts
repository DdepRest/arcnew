import { execFile } from 'child_process';
import os from 'os';
import si from 'systeminformation';
import { ToolDefinition, ToolInstance, ToolResult } from '../../../shared/types/tools';
import { approvalService, ApprovalService } from '../approval.service';
import { PolicyEngine } from '../sandbox/PolicyEngine';
import {
  checkPlatformSupportForAction, classifyAction, encodeWindowsUtf16Base64Buffer, formatTypeTextPreview,
  isPlainObject, LINUX_ALLOWED_APPS, MACOS_ALLOWED_APPS, parseKeyChord, resolveAllowedApp,
  SystemControlAction, SystemControlScreenLike, toSafeSystemControlErrorCode, translateKeyChordForPlatform,
  validateAndResolveMouseCoords, validateClickType, validateScrollDirection, validateTypeText,
  validateVolumeLevel, WINDOWS_ALLOWED_APPS
} from './system-control.input';
import {
  buildWindowsMouseScript, createTargetWindowAdapter, encodePowerShellScript, SystemControlTargetWindowAdapter
} from './system-control.window';
import {
  buildWindowsKeyPressScript, buildWindowsUnicodeTypeScript, calculateWindowsUnicodeTimeoutMs,
  countUnicodeScalars, translateKeyChordToWindowsVk
} from './system-control.win32-input';
import { parseWin32Diagnostics, resolveWin32PublicErrorCode, Win32DiagInputKind } from './system-control.win32-diag';
import { buildWin32PowerShellLaunch } from './system-control.win32-launcher';

export { WINDOWS_ALLOWED_APPS, MACOS_ALLOWED_APPS, LINUX_ALLOWED_APPS };

export interface SystemControlToolDeps {
  policyEngine?: Pick<typeof PolicyEngine, 'evaluate'>;
  approval?: Pick<ApprovalService, 'requestApproval'>;
  screen?: SystemControlScreenLike | null;
  targetWindowAdapter?: SystemControlTargetWindowAdapter;
  getPlatform?: () => NodeJS.Platform;
  getEnv?: () => NodeJS.ProcessEnv;
  timeoutMs?: number;
}

function getDefaultElectronScreen(): SystemControlScreenLike | null {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    return require('electron')?.screen ?? null;
  } catch {
    return null;
  }
}

export class SystemControlTool implements ToolInstance {
  definition: ToolDefinition = {
    name: 'system_control',
    description:
      'Perform authorized OS actions (system info, volume 0-100, allowlisted app launch, and platform-supported mouse/keyboard/text input). Side-effecting actions require policy authorization and explicit user approval; mouse, keyboard, and text actions are supported only on Windows and Linux X11 (blocked on Linux Wayland and macOS).',
    parameters: {
      type: 'object',
      properties: {
        action: {
          type: 'string',
          description: 'Operation: "set_volume", "get_system_info", "launch_app", "mouse_click", "mouse_move", "mouse_scroll", "type_text", "key_press".',
          enum: ['set_volume', 'get_system_info', 'launch_app', 'mouse_click', 'mouse_move', 'mouse_scroll', 'type_text', 'key_press']
        },
        volume_level: { type: 'string', description: 'Integer percentage string from "0" through "100" only (required for set_volume).' },
        app_name: { type: 'string', description: 'Exact supported application alias for launch_app (e.g., "calculator", "notepad", "paint", "explorer", "safari", "firefox").' },
        click_type: { type: 'string', description: 'Mouse click type: "left", "right", "double", or "middle". Default is "left".', enum: ['left', 'right', 'double', 'middle'] },
        x: { type: 'number', description: 'Required finite virtual desktop X coordinate in DIP for mouse_click/mouse_move (Windows and Linux X11 only; negative allowed for secondary monitors).' },
        y: { type: 'number', description: 'Required finite virtual desktop Y coordinate in DIP for mouse_click/mouse_move (Windows and Linux X11 only; negative allowed for secondary monitors).' },
        text: { type: 'string', description: 'Literal text for type_text (Windows SendInput Unicode and Linux X11 xdotool --file - via stdin, targeting verified non-A.R.C. active window). Max 2000 UTF-16 code units and 8000 UTF-8 bytes; ASCII control characters (including newline, carriage return, tab, null) prohibited.' },
        key: { type: 'string', description: 'Key or shortcut for key_press (Windows and Linux X11 only, targeting verified non-A.R.C. active window). Optional only when omitted (defaults to "Enter"). Strict [Modifier+]*BaseKey grammar (Win: Ctrl/Alt/Shift; X11: Ctrl/Alt/Shift/Super/Meta). Single letters act as physical virtual keys (CapsLock/layout dependent); use type_text for literal text.' },
        scroll_direction: { type: 'string', description: 'Required for mouse_scroll: "up" or "down" only (no default).', enum: ['up', 'down'] }
      },
      required: ['action']
    }
  };

  private readonly policyEngine: Pick<typeof PolicyEngine, 'evaluate'>;
  private readonly approval: Pick<ApprovalService, 'requestApproval'>;
  private readonly customScreen: SystemControlScreenLike | null | undefined;
  private readonly targetWindowAdapter: SystemControlTargetWindowAdapter;
  private readonly getPlatform: () => NodeJS.Platform;
  private readonly getEnv: () => NodeJS.ProcessEnv;
  private readonly timeoutMs: number;

  constructor(deps: SystemControlToolDeps = {}) {
    this.policyEngine = deps.policyEngine ?? PolicyEngine;
    this.approval = deps.approval ?? approvalService;
    this.customScreen = deps.screen;
    this.getPlatform = deps.getPlatform ?? (() => process.platform);
    this.getEnv = deps.getEnv ?? (() => process.env);
    this.timeoutMs = deps.timeoutMs ?? 5000;
    this.targetWindowAdapter = deps.targetWindowAdapter ?? createTargetWindowAdapter({
      runBinary: (file, args) => this.runBinary(file, args),
      getPlatform: this.getPlatform,
      getEnv: this.getEnv
    });
  }

  private fail(error: string): ToolResult { return { success: false, error, toolName: this.definition.name }; }
  private ok(data: string): ToolResult { return { success: true, data, toolName: this.definition.name }; }

  private async authorize(action: string, target: string, reason: string, metadata?: Record<string, unknown>): Promise<string | null> {
    const policy = this.policyEngine.evaluate('SYSTEM', `system_control:${action}`, false);
    if (!policy || policy.allowed !== true) return 'POLICY_DENIED';
    try {
      const approved = await this.approval.requestApproval({ actionType: 'SYSTEM', target, reason, metadata }, { requireTrustedWindow: true });
      return approved === true ? null : 'APPROVAL_DENIED';
    } catch {
      return 'APPROVAL_DENIED';
    }
  }

  private async handleGetSystemInfo(): Promise<ToolResult> {
    const [battery, time, cpu] = await Promise.all([
      si.battery().catch(() => ({ hasBattery: false, percent: 0, isCharging: false })),
      si.time(),
      si.currentLoad().catch(() => ({ currentLoad: 0 }))
    ]);
    const batteryInfo = battery.hasBattery ? `Battery: ${battery.percent}% (${battery.isCharging ? 'Charging' : 'Discharging'})` : 'Battery: Desktop/AC (No battery detected)';
    return this.ok(`OS: ${os.type()} ${os.release()} (${os.arch()})\nUptime: ${(time.uptime / 3600).toFixed(1)} hours\nCPU Load: ${cpu.currentLoad.toFixed(1)}%\n${batteryInfo}`);
  }

  async execute(params: {
    action: string; volume_level?: string; app_name?: string; click_type?: string;
    x?: number; y?: number; text?: string; key?: string; scroll_direction?: string;
  }): Promise<ToolResult> {
    if (!isPlainObject(params)) return this.fail('INVALID_PARAMS');
    const { action } = params;
    const actionKind = classifyAction(action);
    if (actionKind === 'unsupported') return this.fail('UNSUPPORTED_ACTION');
    if (actionKind === 'read_only') {
      try { return await this.handleGetSystemInfo(); } catch (err) { return this.fail(toSafeSystemControlErrorCode(action, err)); }
    }

    const platform = this.getPlatform();
    const env = this.getEnv();
    const isWin = platform === 'win32';
    const isMac = platform === 'darwin';
    const platformCheck = checkPlatformSupportForAction(action as SystemControlAction, platform, env);
    if (!platformCheck.ok) return this.fail(platformCheck.error);

    try {
      if (action === 'mouse_click' || action === 'mouse_move') {
        const clickCheck = action === 'mouse_click' ? validateClickType(params.click_type) : { ok: true as const, value: 'left' as const };
        if (!clickCheck.ok) return this.fail(clickCheck.error);
        const coords = validateAndResolveMouseCoords(params.x, params.y, platform, this.customScreen !== undefined ? this.customScreen : getDefaultElectronScreen(), env);
        if (!coords.ok) return this.fail(coords.error);
        const authErr = await this.authorize(
          action, `system_control:${action}`,
          action === 'mouse_click' ? `Perform ${clickCheck.value} mouse click at DIP (${coords.value.dipX}, ${coords.value.dipY}).` : `Move mouse cursor to DIP (${coords.value.dipX}, ${coords.value.dipY}).`,
          { action, dipX: coords.value.dipX, dipY: coords.value.dipY, clickType: action === 'mouse_click' ? clickCheck.value : undefined }
        );
        if (authErr) return this.fail(authErr);
        if (isWin) {
          const script = buildWindowsMouseScript(coords.value.targetX, coords.value.targetY, action === 'mouse_click', clickCheck.value);
          await this.runBinary('powershell.exe', ['-NoProfile', '-EncodedCommand', encodePowerShellScript(script)]);
          return this.ok(action === 'mouse_click' ? `Mouse ${clickCheck.value} click executed at DIP (${coords.value.dipX}, ${coords.value.dipY})` : `Mouse moved to DIP (${coords.value.dipX}, ${coords.value.dipY})`);
        }
        await this.runBinary('xdotool', ['mousemove', '--', String(coords.value.targetX), String(coords.value.targetY)]);
        if (action === 'mouse_click') {
          const btn = clickCheck.value === 'right' ? '3' : clickCheck.value === 'middle' ? '2' : '1';
          await this.runBinary('xdotool', clickCheck.value === 'double' ? ['click', '--repeat', '2', '--delay', '100', btn] : ['click', btn]);
        }
        return this.ok(`Mouse action executed at DIP (${coords.value.dipX}, ${coords.value.dipY}) on Linux`);
      }

      if (action === 'mouse_scroll') {
        const dir = validateScrollDirection(params.scroll_direction);
        if (!dir.ok) return this.fail(dir.error);
        const authErr = await this.authorize(action, 'system_control:mouse_scroll', `Scroll mouse wheel ${dir.value}.`, { action, direction: dir.value });
        if (authErr) return this.fail(authErr);
        if (isWin) {
          const ps = `Add-Type -TypeDefinition 'using System; using System.Runtime.InteropServices; public static class ArcScroll { [DllImport("user32.dll")] public static extern void mouse_event(uint dwFlags, uint dx, uint dy, int dwData, int dwExtraInfo); }'; [ArcScroll]::mouse_event(0x0800, 0, 0, ${dir.value === 'up' ? 600 : -600}, 0)`;
          await this.runBinary('powershell.exe', ['-NoProfile', '-EncodedCommand', encodePowerShellScript(ps)]);
          return this.ok(`Scrolled ${dir.value} on Windows`);
        }
        await this.runBinary('xdotool', ['click', '--repeat', '5', dir.value === 'up' ? '4' : '5']);
        return this.ok(`Scrolled ${dir.value} on Linux`);
      }

      if (action === 'type_text') {
        const textRes = validateTypeText(params.text);
        if (!textRes.ok) return this.fail(textRes.error);
        const winRes = await this.targetWindowAdapter.captureActiveWindow();
        if (!winRes.ok) return this.fail(winRes.error);
        const targetWin = winRes.value;
        const authErr = await this.authorize(
          action, `system_control:type_text → ${targetWin.appLabel}`,
          `Type text (${textRes.value.length} chars) into "${targetWin.appLabel}": ${formatTypeTextPreview(textRes.value)}`,
          { action, appLabel: targetWin.appLabel, textLength: textRes.value.length }
        );
        if (authErr) return this.fail(authErr);
        const verify = await this.targetWindowAdapter.verifyAndFocusWindow(targetWin);
        if (!verify.ok) return this.fail(verify.error);
        if (isWin) {
          const scalarCount = countUnicodeScalars(textRes.value);
          const timeoutPlan = calculateWindowsUnicodeTimeoutMs(scalarCount);
          const script = buildWindowsUnicodeTypeScript(targetWin.windowId, targetWin.pid, timeoutPlan.internalDeadlineMs);
          const launch = buildWin32PowerShellLaunch(script);
          if (!launch.ok) return this.fail(launch.error);
          const winRes = await this.runWin32InputScript(action, 'unicode', launch.file, launch.args, encodeWindowsUtf16Base64Buffer(textRes.value), timeoutPlan.timeoutMs);
          if (!winRes.ok) return this.fail(winRes.error);
          return this.ok(`Text input events dispatched and accepted by Windows SendInput (${textRes.value.length} chars, ${scalarCount} scalars); application receipt is not confirmed. Do not retry automatically.`);
        }
        try {
          await this.runBinaryWithStdin('xdotool', ['type', '--delay', '50', '--window', targetWin.windowId, '--file', '-'], Buffer.from(textRes.value, 'utf8'), this.timeoutMs);
        } catch (err) {
          return this.fail(toSafeSystemControlErrorCode(action, err) === 'EXECUTION_TIMEOUT' ? 'EXECUTION_TIMEOUT' : 'X11_WINDOW_INPUT_FAILED');
        }
        return this.ok(`Text event dispatched to target X11 window (${textRes.value.length} chars); application receipt is not confirmed (XSendEvent). Do not retry automatically.`);
      }

      if (action === 'key_press') {
        const parsed = parseKeyChord(params.key);
        if (!parsed.ok) return this.fail(parsed.error);
        const translated = translateKeyChordForPlatform(parsed.value, platform);
        if (!translated.ok) return this.fail(translated.error);
        const winRes = await this.targetWindowAdapter.captureActiveWindow();
        if (!winRes.ok) return this.fail(winRes.error);
        const targetWin = winRes.value;
        const authErr = await this.authorize(
          action, `system_control:key_press → ${targetWin.appLabel} (${translated.value.canonicalDisplay} → ${translated.value.sequence})`,
          `Send key combination ${translated.value.canonicalDisplay} to "${targetWin.appLabel}".`,
          { action, appLabel: targetWin.appLabel, key: translated.value.canonicalDisplay, translated: translated.value.sequence }
        );
        if (authErr) return this.fail(authErr);
        const verify = await this.targetWindowAdapter.verifyAndFocusWindow(targetWin);
        if (!verify.ok) return this.fail(verify.error);
        if (isWin) {
          const vkChord = translateKeyChordToWindowsVk(parsed.value);
          if (!vkChord.ok) return this.fail(vkChord.error);
          const script = buildWindowsKeyPressScript(targetWin.windowId, targetWin.pid, vkChord.value);
          const launch = buildWin32PowerShellLaunch(script);
          if (!launch.ok) return this.fail(launch.error);
          const winRes = await this.runWin32InputScript(action, 'key_chord', launch.file, launch.args, null, this.timeoutMs);
          if (!winRes.ok) return this.fail(winRes.error);
          return this.ok(`Key chord events dispatched and accepted by Windows SendInput (${translated.value.canonicalDisplay}); application receipt is not confirmed. Do not retry automatically.`);
        }
        try {
          await this.runBinary('xdotool', ['key', '--window', targetWin.windowId, '--', translated.value.sequence]);
        } catch (err) {
          return this.fail(toSafeSystemControlErrorCode(action, err) === 'EXECUTION_TIMEOUT' ? 'EXECUTION_TIMEOUT' : 'X11_WINDOW_INPUT_FAILED');
        }
        return this.ok(`Key event dispatched to target X11 window (${translated.value.canonicalDisplay}); application receipt is not confirmed (XSendEvent). Do not retry automatically.`);
      }

      if (action === 'set_volume') {
        const vol = validateVolumeLevel(params.volume_level);
        if (!vol.ok) return this.fail(vol.error);
        const authErr = await this.authorize(action, 'system_control:set_volume', `Set system volume to ${vol.value}%.`, { action, volumeLevel: vol.value });
        if (authErr) return this.fail(authErr);
        if (isWin) {
          const ps = `$wsh = New-Object -ComObject WScript.Shell; 1..50 | ForEach-Object { $wsh.SendKeys([char]174) }; $steps = [Math]::Round(${vol.value} / 2); if ($steps -gt 0) { for ($i = 0; $i -lt $steps; $i++) { $wsh.SendKeys([char]175) } }`;
          await this.runBinary('powershell.exe', ['-NoProfile', '-EncodedCommand', encodePowerShellScript(ps)]);
          return this.ok(`Volume set to approx ${vol.value}%`);
        }
        if (isMac) {
          await this.runBinary('/usr/bin/osascript', ['-e', `set volume output volume ${vol.value}`]);
          return this.ok(`Volume set to ${vol.value}% on macOS`);
        }
        await this.runBinary('amixer', ['-D', 'pulse', 'sset', 'Master', `${vol.value}%`]);
        return this.ok(`Volume set to ${vol.value}% on Linux`);
      }

      const appRes = resolveAllowedApp(params.app_name, platform);
      if (!appRes.ok) return this.fail(appRes.error);
      const authErr = await this.authorize(action, `system_control:launch_app:${appRes.value}`, `Launch allowed application ${appRes.value}.`, { action, app: appRes.value });
      if (authErr) return this.fail(authErr);
      if (isMac) await this.runBinary('/usr/bin/open', ['-a', appRes.value]);
      else await this.runBinary(appRes.value, []);
      return this.ok(`Launched ${appRes.value}`);
    } catch (err) {
      return this.fail(toSafeSystemControlErrorCode(action, err));
    }
  }

  private runBinary(file: string, args: string[], timeoutMs = this.timeoutMs): Promise<string> {
    return new Promise((resolve, reject) => {
      execFile(file, args, { shell: false, timeout: timeoutMs }, (error, stdout, stderr) => {
        if (error) reject(error);
        else resolve((stdout || stderr || '').toString());
      });
    });
  }

  private async runWin32InputScript(
    action: string,
    expectedKind: Win32DiagInputKind,
    file: string,
    args: string[],
    payloadBuffer: Buffer | null,
    timeoutMs: number
  ): Promise<{ ok: true; error?: never } | { ok: false; error: string }> {
    const outcome = payloadBuffer
      ? await this.runBinaryWithStdinOutcome(file, args, payloadBuffer, timeoutMs)
      : await this.runBinaryOutcome(file, args, timeoutMs);
    const diag = parseWin32Diagnostics(outcome.stdout);
    if (!outcome.ok) {
      if ((outcome.err as { code?: unknown } | undefined)?.code === 'ENAMETOOLONG') return { ok: false, error: 'WIN32_COMMAND_TOO_LONG' };
      if (toSafeSystemControlErrorCode(action, outcome.err) === 'EXECUTION_TIMEOUT') return { ok: false, error: 'EXECUTION_TIMEOUT' };
      if (diag && diag.inputKind === expectedKind && diag.rc !== 0) {
        return { ok: false, error: resolveWin32PublicErrorCode(diag.rc) ?? toSafeSystemControlErrorCode(action, outcome.err) };
      }
      return { ok: false, error: toSafeSystemControlErrorCode(action, outcome.err) };
    }
    if (!diag || diag.inputKind !== expectedKind) {
      return { ok: false, error: action === 'type_text' ? 'TYPE_TEXT_EXECUTION_FAILED' : 'SYSTEM_CONTROL_EXECUTION_FAILED' };
    }
    if (diag.rc !== 0) {
      return { ok: false, error: resolveWin32PublicErrorCode(diag.rc) ?? (action === 'type_text' ? 'TYPE_TEXT_EXECUTION_FAILED' : 'SYSTEM_CONTROL_EXECUTION_FAILED') };
    }
    if (diag.acceptedEvents !== diag.expectedEvents || diag.chunksAccepted !== diag.chunkCount) {
      return { ok: false, error: expectedKind === 'unicode' ? 'UNICODE_INPUT_PARTIAL_OR_FAILED' : 'KEY_CHORD_PARTIAL_OR_FAILED' };
    }
    return { ok: true };
  }

  private runBinaryOutcome(file: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; stdout: string; err?: unknown }> {
    return new Promise((resolve) => {
      execFile(file, args, { shell: false, timeout: timeoutMs }, (error, stdout) => {
        const raw: unknown = stdout;
        const out = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : '';
        if (error) resolve({ ok: false, stdout: out, err: error });
        else resolve({ ok: true, stdout: out });
      });
    });
  }

  private async runBinaryWithStdin(file: string, args: string[], payloadBuffer: Buffer, timeoutMs: number): Promise<string> {
    const res = await this.runBinaryWithStdinOutcome(file, args, payloadBuffer, timeoutMs);
    if (!res.ok) throw res.err;
    return res.stdout;
  }

  private runBinaryWithStdinOutcome(file: string, args: string[], payloadBuffer: Buffer, timeoutMs: number): Promise<{ ok: boolean; stdout: string; err?: unknown }> {
    return new Promise((resolve) => {
      let settled = false;
      let bufferCleared = false;
      let writeDone = false;
      let streamDestroyed = false;
      let processDone = false;
      let timedOut = false;
      let pendingOutcome: { ok: boolean; stdout: string; err?: unknown } | null = null;

      const maybeZeroAndSettle = () => {
        if (!bufferCleared && (writeDone || streamDestroyed) && processDone) {
          payloadBuffer.fill(0);
          bufferCleared = true;
        }
        if (!settled && bufferCleared && pendingOutcome) {
          settled = true;
          clearTimeout(timeoutTimer);
          resolve(pendingOutcome);
        }
      };

      const child = execFile(file, args, { shell: false, timeout: timeoutMs }, (error, stdout) => {
        processDone = true;
        const raw: unknown = stdout;
        const out = typeof raw === 'string' ? raw : Buffer.isBuffer(raw) ? raw.toString('utf8') : '';
        pendingOutcome = timedOut
          ? { ok: false, stdout: out, err: { code: 'ETIMEDOUT', killed: true } }
          : error ? { ok: false, stdout: out, err: error } : { ok: true, stdout: out };
        maybeZeroAndSettle();
      });

      const timeoutTimer = setTimeout(() => {
        if (processDone) return;
        timedOut = true;
        try { child.kill?.(); } catch { /* ignore */ }
        if (child.stdin && !child.stdin.closed) {
          try { child.stdin.destroy?.(); } catch { streamDestroyed = true; }
        } else {
          streamDestroyed = true;
        }
        maybeZeroAndSettle();
      }, timeoutMs);

      const stdin = child?.stdin;
      if (!stdin) {
        writeDone = true;
        streamDestroyed = true;
        try { child?.kill?.(); } catch { /* ignore */ }
        pendingOutcome = pendingOutcome ?? { ok: false, stdout: '', err: { code: 'SYSTEM_CONTROL_EXECUTION_FAILED' } };
        maybeZeroAndSettle();
        return;
      }

      stdin.on?.('error', () => { maybeZeroAndSettle(); });
      stdin.on?.('close', () => { streamDestroyed = true; maybeZeroAndSettle(); });
      try {
        stdin.write(payloadBuffer, () => { writeDone = true; maybeZeroAndSettle(); });
        stdin.end();
      } catch {
        try { stdin.destroy?.(); } catch { streamDestroyed = true; }
        maybeZeroAndSettle();
      }
    });
  }
}
