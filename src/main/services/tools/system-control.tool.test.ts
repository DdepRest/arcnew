import { EventEmitter } from 'events';
import { gunzipSync } from 'zlib';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import * as childProcess from 'child_process';
import { SystemControlTool } from './system-control.tool';
import { calculateWindowsCommandLineLength, WIN32_COMMAND_LINE_BUDGET } from './system-control.win32-launcher';
import * as win32Launcher from './system-control.win32-launcher';

type MockChildControl = {
  stdin: EventEmitter & { write: ReturnType<typeof vi.fn>; end: ReturnType<typeof vi.fn>; destroy: ReturnType<typeof vi.fn>; closed: boolean };
  kill: ReturnType<typeof vi.fn>;
  triggerExit: (err: any, stdout?: string, stderr?: string) => void;
};

let autoCompleteExec = true;
let lastWrittenBuffers: Buffer[] = [];
let lastChild: MockChildControl | null = null;
let execImpl: ((file: string, args: string[], cb: (err: any, stdout: string, stderr: string) => void, child: MockChildControl) => void) | null = null;

vi.mock('child_process', () => ({
  execFile: vi.fn((file: string, args: string[], _options: any, callback: (err: any, stdout: string, stderr: string) => void) => {
    const stdin = new EventEmitter() as MockChildControl['stdin'];
    stdin.closed = false;
    stdin.write = vi.fn((buf: Buffer, cb?: () => void) => {
      lastWrittenBuffers.push(Buffer.from(buf));
      if (autoCompleteExec && cb) cb();
      return true;
    });
    stdin.end = vi.fn(() => {
      if (autoCompleteExec) {
        stdin.closed = true;
        stdin.emit('close');
      }
    });
    stdin.destroy = vi.fn(() => {
      stdin.closed = true;
      stdin.emit('close');
    });
    const child: MockChildControl = {
      stdin,
      kill: vi.fn(),
      triggerExit: (err, stdout = 'ok', stderr = '') => callback(err, stdout, stderr)
    };
    lastChild = child;
    if (execImpl) {
      execImpl(file, args, callback, child);
    } else if (autoCompleteExec) {
      callback(null, 'ok', '');
    }
    return child;
  })
}));

function makeDeps(overrides: Record<string, any> = {}) {
  const policyEvaluate = vi.fn(() => ({ allowed: true, requiresApproval: true }));
  const requestApproval = vi.fn(async (_req: any, _opts?: any) => true);
  const captureActiveWindow = vi.fn(async () => ({
    ok: true as const,
    value: { platform: 'linux' as const, windowId: '12345', pid: 777, appLabel: 'gedit' }
  }));
  const verifyAndFocusWindow = vi.fn(async (): Promise<{ ok: true; value: true } | { ok: false; error: string }> => ({
    ok: true,
    value: true
  }));
  const screen = {
    getAllDisplays: () => [
      { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
      { bounds: { x: -1280, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5 }
    ],
    dipToScreenPoint: ({ x, y }: { x: number; y: number }) => (x < 0 ? { x: Math.round(x * 1.5), y: Math.round(y * 1.5) } : { x, y })
  };

  return {
    policyEvaluate,
    requestApproval,
    captureActiveWindow,
    verifyAndFocusWindow,
    tool: new SystemControlTool({
      policyEngine: { evaluate: policyEvaluate },
      approval: { requestApproval },
      screen,
      targetWindowAdapter: { captureActiveWindow, verifyAndFocusWindow },
      getPlatform: () => 'linux',
      getEnv: () => ({ DISPLAY: ':0' }),
      timeoutMs: 200,
      ...overrides
    })
  };
}

describe('SystemControlTool', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    autoCompleteExec = true;
    lastWrittenBuffers = [];
    lastChild = null;
    execImpl = null;
  });

  it('synchronizes ToolDefinition schema with runtime behavior and rejects capture_screen', async () => {
    const { tool, policyEvaluate, requestApproval } = makeDeps();
    const def = tool.definition;
    expect(def.parameters.required).toEqual(['action']);
    expect(def.parameters.properties.action.enum).toEqual([
      'set_volume', 'get_system_info', 'launch_app', 'mouse_click', 'mouse_move', 'mouse_scroll', 'type_text', 'key_press'
    ]);
    expect(def.description.toLowerCase()).not.toContain('capture');
    expect(def.parameters.properties.volume_level.description).toContain('"0"');
    expect(def.parameters.properties.volume_level.description).not.toContain('+10');
    expect(def.parameters.properties.click_type.enum).toEqual(['left', 'right', 'double', 'middle']);
    expect(def.parameters.properties.scroll_direction.enum).toEqual(['up', 'down']);
    expect(def.parameters.properties.x.description).toContain('DIP');
    expect(def.parameters.properties.scroll_direction.description.toLowerCase()).toContain('required');
    expect(def.parameters.properties.text.description).toContain('stdin');
    expect(def.parameters.properties.key.description).toContain('Windows and Linux X11');

    const res = await tool.execute({ action: 'capture_screen' });
    expect(res).toEqual({ success: false, error: 'UNSUPPORTED_ACTION', toolName: 'system_control' });
    expect(policyEvaluate).not.toHaveBeenCalled();
    expect(requestApproval).not.toHaveBeenCalled();
    expect(childProcess.execFile).not.toHaveBeenCalled();
  });

  it('allows read-only get_system_info without policy or approval prompts', async () => {
    const { tool, policyEvaluate, requestApproval } = makeDeps();
    const res = await tool.execute({ action: 'get_system_info' });
    expect(res.success).toBe(true);
    expect(res.data).toContain('OS:');
    expect(policyEvaluate).not.toHaveBeenCalled();
    expect(requestApproval).not.toHaveBeenCalled();
  });

  it('enforces policy denial and mandatory approval floor even when requiresApproval is false', async () => {
    const denied = makeDeps();
    denied.policyEvaluate.mockReturnValue({ allowed: false, requiresApproval: false });
    expect(await denied.tool.execute({ action: 'set_volume', volume_level: '50' })).toEqual({
      success: false, error: 'POLICY_DENIED', toolName: 'system_control'
    });
    expect(denied.requestApproval).not.toHaveBeenCalled();

    const noPromptPolicy = makeDeps();
    noPromptPolicy.policyEvaluate.mockReturnValue({ allowed: true, requiresApproval: false });
    noPromptPolicy.requestApproval.mockResolvedValue(false);
    expect(await noPromptPolicy.tool.execute({ action: 'set_volume', volume_level: '50' })).toEqual({
      success: false, error: 'APPROVAL_DENIED', toolName: 'system_control'
    });
    expect(noPromptPolicy.requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'SYSTEM', target: 'system_control:set_volume' }),
      { requireTrustedWindow: true }
    );
    expect(childProcess.execFile).not.toHaveBeenCalled();
  });

  it('authorizes and executes Linux X11 launch_app and mouse_click with DIP conversion and --', async () => {
    const { tool, requestApproval } = makeDeps();
    expect((await tool.execute({ action: 'launch_app', app_name: 'gnome-calculator' })).success).toBe(true);
    expect(childProcess.execFile).toHaveBeenCalledWith('gnome-calculator', [], expect.objectContaining({ shell: false }), expect.any(Function));

    vi.clearAllMocks();
    const clickRes = await tool.execute({ action: 'mouse_click', x: -500, y: 300, click_type: 'right' });
    expect(clickRes.success).toBe(true);
    expect(requestApproval).toHaveBeenCalledTimes(1);
    expect(childProcess.execFile).toHaveBeenCalledWith('xdotool', ['mousemove', '--', '-750', '450'], expect.objectContaining({ shell: false }), expect.any(Function));
    expect(childProcess.execFile).toHaveBeenCalledWith('xdotool', ['click', '3'], expect.objectContaining({ shell: false }), expect.any(Function));
  });

  it('sends Linux X11 type_text via --file - stdin without trailing newline, redacts output, and skips XTEST fallback', async () => {
    const { tool, requestApproval } = makeDeps();
    const secret = 'SUPER_SECRET_PASSWORD_999';
    const res = await tool.execute({ action: 'type_text', text: secret });
    expect(res.success).toBe(true);
    expect(res.data).toContain('not confirmed');
    expect(res.data).toContain('XSendEvent');
    expect(res.data).not.toContain(secret);
    expect(res.data).not.toContain('12345');

    const callArgs = (childProcess.execFile as any).mock.calls[0];
    expect(callArgs[0]).toBe('xdotool');
    expect(callArgs[1]).toEqual(['type', '--delay', '50', '--window', '12345', '--file', '-']);
    expect(JSON.stringify(callArgs[1])).not.toContain(secret);
    expect(lastWrittenBuffers[0].toString('utf8')).toBe(secret);

    const approvalReq = requestApproval.mock.calls[0][0] as any;
    expect(JSON.stringify(approvalReq)).not.toContain('12345');
    expect(JSON.stringify(approvalReq)).not.toContain('777');

    vi.clearAllMocks();
    execImpl = (_f, _a, cb) => cb(new Error(`FAIL_${secret}`), '', `STDERR_${secret}`);
    const failRes = await tool.execute({ action: 'type_text', text: secret });
    expect(failRes).toEqual({ success: false, error: 'X11_WINDOW_INPUT_FAILED', toolName: 'system_control' });
    expect(childProcess.execFile).toHaveBeenCalledTimes(1);
  });

  it('sends Windows type_text with dynamic timeout, stdin UTF-16LE Base64, and strict ARC_WIN32_DIAG parsing', async () => {
    const { tool } = makeDeps({
      getPlatform: () => 'win32',
      captureActiveWindow: vi.fn(async () => ({ ok: true as const, value: { platform: 'win32' as const, windowId: '555', pid: 888, appLabel: 'notepad' } }))
    });
    const secret = 'Привет %{F4} SUPER_SECRET_999';
    const b64Secret = Buffer.from(secret, 'utf16le').toString('base64');
    const okDiag = `ARC_WIN32_DIAG:${JSON.stringify({
      version: 1, rc: 0, inputKind: 'unicode', scalarCount: secret.length, chunkCount: secret.length,
      chunksAttempted: secret.length, chunksAccepted: secret.length, expectedEvents: secret.length * 2,
      acceptedEvents: secret.length * 2, elapsedMs: 700, timerMode: 'high_res_waitable', timerFallbackUsed: false,
      waitCount: secret.length - 1, maxWaitMs: 26, totalWaitMs: 650, waitOverrunCount: 0, ilCheck: 'ok'
    })}`;
    execImpl = (_f, _a, cb) => cb(null, okDiag, '');
    const res = await tool.execute({ action: 'type_text', text: secret });
    expect(res.success).toBe(true);
    expect(res.data).toContain('SendInput');
    expect(res.data).toContain('not confirmed');
    expect(res.data).toContain('Do not retry');
    expect(res.data).not.toContain(secret);

    const callArgs = (childProcess.execFile as any).mock.calls[0];
    expect(callArgs[0]).toBe('powershell.exe');
    expect(callArgs[1].slice(0, 2)).toEqual(['-NoProfile', '-Command']);
    expect(calculateWindowsCommandLineLength(callArgs[0], callArgs[1])).toBeLessThanOrEqual(WIN32_COMMAND_LINE_BUDGET);
    const typeMatch = String(callArgs[1][2]).match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/);
    expect(typeMatch).not.toBeNull();
    const typeScript = gunzipSync(Buffer.from(typeMatch![1], 'base64')).toString('utf8');
    expect(typeScript).toContain('ArcUnicodeInput');
    expect(typeScript).not.toContain(secret);
    expect(callArgs[2].timeout).toBeGreaterThan(5000);
    expect(JSON.stringify(callArgs[1])).not.toContain(secret);
    expect(JSON.stringify(callArgs[1])).not.toContain(b64Secret);
    expect(lastWrittenBuffers[0].toString('ascii')).toBe(b64Secret);

    execImpl = (_f, _a, cb) => cb({ code: 41, message: secret }, okDiag.replace('"rc":0', '"rc":41'), secret);
    expect(await tool.execute({ action: 'type_text', text: secret })).toEqual({ success: false, error: 'TARGET_PROCESS_INTEGRITY_UNVERIFIABLE', toolName: 'system_control' });
    execImpl = (_f, _a, cb) => cb(null, 'ok', '');
    expect(await tool.execute({ action: 'type_text', text: 'abc' })).toEqual({ success: false, error: 'TYPE_TEXT_EXECUTION_FAILED', toolName: 'system_control' });
    vi.clearAllMocks();
    execImpl = (_f, _a, cb) => cb({ code: 'ENAMETOOLONG' }, '', '');
    expect(await tool.execute({ action: 'type_text', text: 'abc' })).toEqual({ success: false, error: 'WIN32_COMMAND_TOO_LONG', toolName: 'system_control' });
    expect(childProcess.execFile).toHaveBeenCalledTimes(1);
    vi.clearAllMocks();
    const spy = vi.spyOn(win32Launcher, 'buildWin32PowerShellLaunch').mockReturnValueOnce({ ok: false, error: 'WIN32_COMMAND_TOO_LONG' });
    expect(await tool.execute({ action: 'type_text', text: 'abc' })).toEqual({ success: false, error: 'WIN32_COMMAND_TOO_LONG', toolName: 'system_control' });
    expect(childProcess.execFile).not.toHaveBeenCalled();
    spy.mockRestore();
  });

  it('sends Windows key_press via native VK script and parses key_chord diagnostics on success and failure', async () => {
    const { tool } = makeDeps({
      getPlatform: () => 'win32',
      captureActiveWindow: vi.fn(async () => ({ ok: true as const, value: { platform: 'win32' as const, windowId: '555', pid: 888, appLabel: 'notepad' } }))
    });
    const okDiag = `ARC_WIN32_DIAG:${JSON.stringify({
      version: 1, rc: 0, inputKind: 'key_chord', scalarCount: 0, chunkCount: 1, chunksAttempted: 1, chunksAccepted: 1,
      expectedEvents: 4, acceptedEvents: 4, elapsedMs: 120, timerMode: 'high_res_waitable', timerFallbackUsed: false,
      waitCount: 10, maxWaitMs: 11, totalWaitMs: 105, waitOverrunCount: 0, ilCheck: 'ok'
    })}`;
    execImpl = (_f, _a, cb) => cb(null, okDiag, '');
    const res = await tool.execute({ action: 'key_press', key: 'Alt+F4' });
    expect(res.success).toBe(true);
    expect(res.data).toContain('SendInput');
    expect(res.data).toContain('not confirmed');
    const kpArgs = (childProcess.execFile as any).mock.calls[0];
    expect(kpArgs[1].slice(0, 2)).toEqual(['-NoProfile', '-Command']);
    expect(calculateWindowsCommandLineLength(kpArgs[0], kpArgs[1])).toBeLessThanOrEqual(WIN32_COMMAND_LINE_BUDGET);
    const kpMatch = String(kpArgs[1][2]).match(/FromBase64String\('([A-Za-z0-9+/=]+)'\)/);
    expect(kpMatch).not.toBeNull();
    const decoded = gunzipSync(Buffer.from(kpMatch![1], 'base64')).toString('utf8');
    expect(decoded).not.toContain('WScript.Shell');
    expect(decoded).not.toContain('SendKeys');
    expect(decoded).toContain('ArcWinKeyChord');
    execImpl = (_f, _a, cb) => cb({ code: 35 }, okDiag.replace('"rc":0', '"rc":35'), '');
    expect(await tool.execute({ action: 'key_press', key: 'Alt+F4' })).toEqual({ success: false, error: 'KEY_CHORD_RECOVERY_FAILED', toolName: 'system_control' });
  });

  it('binds key_press to target window and fails closed on Wayland, missing DISPLAY, macOS, and focus errors', async () => {
    const { tool, verifyAndFocusWindow } = makeDeps();
    verifyAndFocusWindow.mockResolvedValueOnce({ ok: false, error: 'TARGET_WINDOW_FOCUS_FAILED' });
    expect(await tool.execute({ action: 'key_press', key: 'Alt+F4' })).toEqual({
      success: false, error: 'TARGET_WINDOW_FOCUS_FAILED', toolName: 'system_control'
    });
    expect(childProcess.execFile).not.toHaveBeenCalled();

    const okKey = await tool.execute({ action: 'key_press', key: 'Alt+F4' });
    expect(okKey.success).toBe(true);
    expect(okKey.data).toContain('XSendEvent');
    expect(childProcess.execFile).toHaveBeenCalledWith('xdotool', ['key', '--window', '12345', '--', 'alt+F4'], expect.objectContaining({ shell: false }), expect.any(Function));

    const wayland = makeDeps({ getEnv: () => ({ XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' }) });
    expect(await wayland.tool.execute({ action: 'type_text', text: 'abc' })).toEqual({ success: false, error: 'WAYLAND_INPUT_UNSUPPORTED', toolName: 'system_control' });
    expect(await wayland.tool.execute({ action: 'key_press', key: 'Enter' })).toEqual({ success: false, error: 'WAYLAND_INPUT_UNSUPPORTED', toolName: 'system_control' });

    const mac = makeDeps({ getPlatform: () => 'darwin' });
    expect(await mac.tool.execute({ action: 'mouse_scroll', scroll_direction: 'down' })).toEqual({ success: false, error: 'MACOS_MOUSE_SCROLL_UNSUPPORTED', toolName: 'system_control' });
    expect(await mac.tool.execute({ action: 'key_press', key: 'Enter' })).toEqual({ success: false, error: 'MACOS_TARGET_WINDOW_VERIFICATION_UNSUPPORTED', toolName: 'system_control' });
    expect(mac.requestApproval).not.toHaveBeenCalled();
  });

  it('delays Buffer zeroing until write callback/close AND process exit, and handles EPIPE and timeout without retry', async () => {
    autoCompleteExec = false;
    const { tool } = makeDeps({ timeoutMs: 80 });
    let capturedBuf!: Buffer;
    let writeCb!: () => void;
    execImpl = (_file, _args, _cb, child) => {
      child.stdin.write = vi.fn((buf: Buffer, cb?: () => void) => {
        capturedBuf = buf;
        writeCb = cb!;
        return true;
      });
    };

    const runPromise = tool.execute({ action: 'type_text', text: 'SECRETBUF' });
    await vi.waitFor(() => expect(capturedBuf).toBeDefined());
    // Emit error alone + exit process: buffer must NOT be cleared yet!
    lastChild!.stdin.emit('error', new Error('EPIPE'));
    lastChild!.triggerExit(null, 'ok', '');
    expect(capturedBuf.equals(Buffer.alloc(capturedBuf.length, 0))).toBe(false);

    // Completing write callback now authorizes zeroing and settles!
    writeCb();
    const res = await runPromise;
    expect(res.success).toBe(true);
    expect(capturedBuf.equals(Buffer.alloc(capturedBuf.length, 0))).toBe(true);

    // Timeout path kills child, destroys stdin, zeroes buffer, and never retries
    vi.clearAllMocks();
    let timeoutBuf!: Buffer;
    execImpl = (_file, _args, _cb, child) => {
      child.stdin.write = vi.fn((buf: Buffer) => {
        timeoutBuf = buf;
        return true;
      });
      child.kill = vi.fn(() => {
        setTimeout(() => child.triggerExit({ code: 'ETIMEDOUT', killed: true }), 5);
      });
    };
    const timeoutPromise = tool.execute({ action: 'type_text', text: 'TIMEOUTSECRET' });
    const timeoutRes = await timeoutPromise;
    expect(timeoutRes).toEqual({ success: false, error: 'EXECUTION_TIMEOUT', toolName: 'system_control' });
    expect(timeoutBuf.equals(Buffer.alloc(timeoutBuf.length, 0))).toBe(true);
    expect(childProcess.execFile).toHaveBeenCalledTimes(1);
    expect(lastChild!.kill).toHaveBeenCalledTimes(1);
    expect(lastChild!.stdin.destroy).toHaveBeenCalledTimes(1);
  });

  it('authorizes and executes mouse_move and mouse_scroll and blocks both on approval denial', async () => {
    const moveOk = makeDeps();
    const moveRes = await moveOk.tool.execute({ action: 'mouse_move', x: -500, y: 300 });
    expect(moveRes.success).toBe(true);
    expect(moveOk.policyEvaluate).toHaveBeenCalledWith('SYSTEM', 'system_control:mouse_move', false);
    expect(moveOk.requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'SYSTEM', target: 'system_control:mouse_move' }),
      { requireTrustedWindow: true }
    );
    expect(childProcess.execFile).toHaveBeenCalledWith('xdotool', ['mousemove', '--', '-750', '450'], expect.objectContaining({ shell: false }), expect.any(Function));

    vi.clearAllMocks();
    const moveDenied = makeDeps();
    moveDenied.requestApproval.mockResolvedValue(false);
    expect(await moveDenied.tool.execute({ action: 'mouse_move', x: 100, y: 100 })).toEqual({
      success: false, error: 'APPROVAL_DENIED', toolName: 'system_control'
    });
    expect(childProcess.execFile).not.toHaveBeenCalled();

    vi.clearAllMocks();
    const scrollOk = makeDeps();
    const scrollRes = await scrollOk.tool.execute({ action: 'mouse_scroll', scroll_direction: 'up' });
    expect(scrollRes.success).toBe(true);
    expect(scrollOk.policyEvaluate).toHaveBeenCalledWith('SYSTEM', 'system_control:mouse_scroll', false);
    expect(scrollOk.requestApproval).toHaveBeenCalledWith(
      expect.objectContaining({ actionType: 'SYSTEM', target: 'system_control:mouse_scroll' }),
      { requireTrustedWindow: true }
    );
    expect(childProcess.execFile).toHaveBeenCalledWith('xdotool', ['click', '--repeat', '5', '4'], expect.objectContaining({ shell: false }), expect.any(Function));

    vi.clearAllMocks();
    const scrollDenied = makeDeps();
    scrollDenied.requestApproval.mockResolvedValue(false);
    expect(await scrollDenied.tool.execute({ action: 'mouse_scroll', scroll_direction: 'down' })).toEqual({
      success: false, error: 'APPROVAL_DENIED', toolName: 'system_control'
    });
    expect(childProcess.execFile).not.toHaveBeenCalled();
  });

  it.each([['0', 0], ['1', 0], ['2', 1], ['100', 50]])(
    'generates safe Windows set_volume script without 1..0 bug for volume %s (steps=%d)',
    async (level, expectedSteps) => {
      const win = makeDeps({ getPlatform: () => 'win32' });
      expect((await win.tool.execute({ action: 'set_volume', volume_level: level })).success).toBe(true);
      const callArgs = (childProcess.execFile as any).mock.calls[0];
      expect(callArgs[0]).toBe('powershell.exe');
      const decoded = Buffer.from(callArgs[1][2], 'base64').toString('utf16le');
      expect(decoded).not.toContain('1..$steps');
      expect(decoded).toContain(`$steps = [Math]::Round(${level} / 2)`);
      expect(decoded).toContain('if ($steps -gt 0) { for ($i = 0; $i -lt $steps; $i++) { $wsh.SendKeys([char]175) } }');
      // Match .NET [Math]::Round half-to-even (banker's rounding) used by PowerShell.
      const raw = Number(level) / 2;
      const floor = Math.floor(raw);
      expect(raw - floor === 0.5 ? (floor % 2 === 0 ? floor : floor + 1) : Math.round(raw)).toBe(expectedSteps);
    }
  );
});
