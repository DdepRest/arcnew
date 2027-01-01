import { describe, expect, it, vi } from 'vitest';
import {
  checkPlatformSupportForAction,
  encodeWindowsUtf16Base64Buffer,
  formatTypeTextPreview,
  parseKeyChord,
  resolveAllowedApp,
  sanitizeAppLabel,
  toSafeSystemControlErrorCode,
  translateKeyChordForPlatform,
  validateAndResolveMouseCoords,
  validateClickType,
  validateScrollDirection,
  validateTypeText,
  validateVolumeLevel
} from './system-control.input';

describe('system-control.input', () => {
  it('validates set_volume strictly as integer strings 0..100', () => {
    expect(validateVolumeLevel('0')).toEqual({ ok: true, value: 0 });
    expect(validateVolumeLevel(' 75 ')).toEqual({ ok: true, value: 75 });
    expect(validateVolumeLevel('100')).toEqual({ ok: true, value: 100 });
    for (const bad of [undefined, null, 50, '', '-1', '101', '+10', '-10', '50.5', 'mute', 'unmute', 'abc']) {
      expect(validateVolumeLevel(bad)).toEqual({ ok: false, error: 'INVALID_PARAMS' });
    }
  });

  it('validates click_type and scroll_direction strictly', () => {
    expect(validateClickType(undefined)).toEqual({ ok: true, value: 'left' });
    expect(validateClickType('double')).toEqual({ ok: true, value: 'double' });
    expect(validateClickType('triple')).toEqual({ ok: false, error: 'INVALID_PARAMS' });
    expect(validateScrollDirection('up')).toEqual({ ok: true, value: 'up' });
    expect(validateScrollDirection('down')).toEqual({ ok: true, value: 'down' });
    expect(validateScrollDirection(undefined)).toEqual({ ok: false, error: 'INVALID_PARAMS' });
    expect(validateScrollDirection('left')).toEqual({ ok: false, error: 'INVALID_PARAMS' });
  });

  it('resolves exact app aliases only and rejects arbitrary substrings', () => {
    expect(resolveAllowedApp('Calculator', 'win32')).toEqual({ ok: true, value: 'calc.exe' });
    expect(resolveAllowedApp('file explorer', 'win32')).toEqual({ ok: true, value: 'explorer.exe' });
    expect(resolveAllowedApp('my-calc-virus.exe', 'win32')).toEqual({ ok: false, error: 'APP_NOT_ALLOWED' });
    expect(resolveAllowedApp('browser', 'darwin')).toEqual({ ok: true, value: 'Safari' });
    expect(resolveAllowedApp('browser', 'linux')).toEqual({ ok: true, value: 'firefox' });
    expect(resolveAllowedApp('firefox.exe', 'linux')).toEqual({ ok: false, error: 'APP_NOT_ALLOWED' });
  });

  it('validates DIP multi-monitor coordinates with mixed DPI, negative origins, and dead space', () => {
    const screen = {
      getAllDisplays: () => [
        { bounds: { x: 0, y: 0, width: 1920, height: 1080 }, scaleFactor: 1 },
        { bounds: { x: -1280, y: 0, width: 1280, height: 720 }, scaleFactor: 1.5 }
      ],
      dipToScreenPoint: ({ x, y }: { x: number; y: number }) => (x < 0 ? { x: Math.round(x * 1.5), y: Math.round(y * 1.5) } : { x, y })
    };
    expect(validateAndResolveMouseCoords(-500, 300, 'win32', screen)).toEqual({ ok: true, value: { dipX: -500, dipY: 300, targetX: -750, targetY: 450 } });
    expect(validateAndResolveMouseCoords(-500, 900, 'win32', screen)).toEqual({ ok: false, error: 'COORDINATES_OUT_OF_BOUNDS' });
    expect(validateAndResolveMouseCoords(undefined, 100, 'win32', screen)).toEqual({ ok: false, error: 'INVALID_PARAMS' });
    expect(validateAndResolveMouseCoords(100, 100, 'win32', { getAllDisplays: () => [] })).toEqual({ ok: false, error: 'DISPLAY_BOUNDS_UNAVAILABLE' });
    expect(validateAndResolveMouseCoords(100, 100, 'win32', { getAllDisplays: () => [{ bounds: { x: 0, y: 0, width: 800, height: 600 } }], dipToScreenPoint: () => ({ x: NaN, y: 0 }) })).toEqual({ ok: false, error: 'COORDINATE_CONVERSION_FAILED' });
    expect(validateAndResolveMouseCoords(100, 100, 'linux', screen, { XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' })).toEqual({ ok: false, error: 'WAYLAND_INPUT_UNSUPPORTED' });
    expect(validateAndResolveMouseCoords(100, 100, 'linux', screen, {})).toEqual({ ok: false, error: 'X11_DISPLAY_UNAVAILABLE' });
    expect(validateAndResolveMouseCoords(100, 100, 'darwin', screen)).toEqual({ ok: false, error: 'MACOS_COORDINATE_CONVERSION_UNSUPPORTED' });
  });

  it('parses and translates key chords strictly per platform', () => {
    const enter = parseKeyChord(undefined);
    expect(enter.ok && enter.value.canonicalDisplay).toBe('Enter');
    expect(parseKeyChord('')).toEqual({ ok: false, error: 'INVALID_PARAMS' });
    expect(parseKeyChord('Ctrl+Control+C')).toEqual({ ok: false, error: 'INVALID_PARAMS' });
    expect(parseKeyChord('Ctrl+Alt+Shift+Meta+A')).toEqual({ ok: false, error: 'INVALID_PARAMS' });
    expect(parseKeyChord('Ctrl+')).toEqual({ ok: false, error: 'INVALID_PARAMS' });
    expect(parseKeyChord('Ctrl')).toEqual({ ok: false, error: 'INVALID_PARAMS' });
    expect(parseKeyChord('Ctrl+a;rm')).toEqual({ ok: false, error: 'INVALID_PARAMS' });

    const altF4 = parseKeyChord('Alt+F4');
    const ctrlC = parseKeyChord('Ctrl+C');
    const ctrlShiftT = parseKeyChord('Ctrl+Shift+T');
    expect(altF4.ok && translateKeyChordForPlatform(altF4.value, 'win32')).toEqual({ ok: true, value: { canonicalDisplay: 'Alt+F4', sequence: 'VK_MENU+VK_F4' } });
    expect(ctrlC.ok && translateKeyChordForPlatform(ctrlC.value, 'win32')).toEqual({ ok: true, value: { canonicalDisplay: 'Ctrl+c', sequence: 'VK_CONTROL+VK_C' } });
    expect(ctrlShiftT.ok && translateKeyChordForPlatform(ctrlShiftT.value, 'win32')).toEqual({ ok: true, value: { canonicalDisplay: 'Ctrl+Shift+t', sequence: 'VK_CONTROL+VK_SHIFT+VK_T' } });

    const winR = parseKeyChord('Win+R');
    expect(winR.ok && translateKeyChordForPlatform(winR.value, 'win32')).toEqual({ ok: false, error: 'UNSUPPORTED_KEY_FOR_PLATFORM' });
    expect(winR.ok && translateKeyChordForPlatform(winR.value, 'linux')).toEqual({ ok: false, error: 'UNSUPPORTED_KEY_FOR_PLATFORM' });
    const superL = parseKeyChord('Super+L');
    expect(superL.ok && translateKeyChordForPlatform(superL.value, 'linux')).toEqual({ ok: true, value: { canonicalDisplay: 'Super+l', sequence: 'super+l' } });
  });

  it('rejects control chars, oversized UTF-8, and malformed UTF-16 surrogates in type_text', () => {
    expect(validateTypeText('Привет %{F4} 😀').ok).toBe(true);
    for (const bad of ['', 'a\nb', 'a\rb', 'a\tb', 'a\0b', 'a\x1bb', 'a'.repeat(2001), '😀'.repeat(1001), '\ud800', '\udc00']) {
      expect(validateTypeText(bad)).toEqual({ ok: false, error: 'INVALID_PARAMS' });
    }
    const hugeUtf8 = 'é'.repeat(4001);
    expect(validateTypeText(hugeUtf8)).toEqual({ ok: false, error: 'INVALID_PARAMS' });
  });

  it('masks secrets in preview/appLabel, checks platform matrix, zeroes utf16 temp buffer, and redacts error codes', () => {
    expect(formatTypeTextPreview('Bearer secretToken1234')).toContain('***');
    expect(formatTypeTextPreview('x'.repeat(250))).toContain('[total 250 chars]');
    expect(sanitizeAppLabel('notepad\n\r')).toBe('notepad');
    expect(checkPlatformSupportForAction('type_text', 'linux', { XDG_SESSION_TYPE: 'wayland', DISPLAY: ':0' })).toEqual({ ok: false, error: 'WAYLAND_INPUT_UNSUPPORTED' });
    expect(checkPlatformSupportForAction('mouse_scroll', 'darwin')).toEqual({ ok: false, error: 'MACOS_MOUSE_SCROLL_UNSUPPORTED' });
    expect(checkPlatformSupportForAction('set_volume', 'linux', {})).toEqual({ ok: true });

    const fillSpy = vi.spyOn(Buffer.prototype, 'fill');
    const b64Buf = encodeWindowsUtf16Base64Buffer('Привет %{F4}');
    expect(Buffer.from(b64Buf.toString('ascii'), 'base64').toString('utf16le')).toBe('Привет %{F4}');
    expect(fillSpy).toHaveBeenCalledWith(0);
    fillSpy.mockRestore();

    expect(toSafeSystemControlErrorCode('mouse_click', { code: 10 })).toBe('DPI_CONTEXT_SWITCH_FAILED');
    expect(toSafeSystemControlErrorCode('mouse_click', { code: 11 })).toBe('MOUSE_POSITION_FAILED');
    expect(toSafeSystemControlErrorCode('mouse_click', { code: 12 })).toBe('DPI_CONTEXT_RESTORE_FAILED');
    expect(toSafeSystemControlErrorCode('type_text', { code: 30 })).toBe('INVALID_PARAMS');
    expect(toSafeSystemControlErrorCode('type_text', { code: 31 })).toBe('UNICODE_INPUT_PARTIAL_OR_FAILED');
    expect(toSafeSystemControlErrorCode('type_text', { code: 32 })).toBe('UNICODE_INPUT_ABORTED_FOCUS_LOST');
    expect(toSafeSystemControlErrorCode('key_press', { code: 33 })).toBe('KEY_STATE_CONFLICT');
    expect(toSafeSystemControlErrorCode('key_press', { code: 35 })).toBe('KEY_CHORD_RECOVERY_FAILED');
    expect(toSafeSystemControlErrorCode('type_text', { code: 37 })).toBe('KEY_STATE_UNVERIFIABLE');
    expect(toSafeSystemControlErrorCode('type_text', { code: 39 })).toBe('UNICODE_INPUT_DEADLINE_EXCEEDED');
    expect(toSafeSystemControlErrorCode('key_press', { code: 40 })).toBe('TARGET_PROCESS_ELEVATED_UIPI');
    expect(toSafeSystemControlErrorCode('key_press', { code: 41 })).toBe('TARGET_PROCESS_INTEGRITY_UNVERIFIABLE');
    expect(toSafeSystemControlErrorCode('key_press', { stderr: 'osascript is not allowed to send keystrokes. (1002)' })).toBe('MACOS_ACCESSIBILITY_PERMISSION_DENIED');
    expect(toSafeSystemControlErrorCode('type_text', new Error('SUPER_SECRET_PASSWORD_999'))).toBe('TYPE_TEXT_EXECUTION_FAILED');
  });
});
