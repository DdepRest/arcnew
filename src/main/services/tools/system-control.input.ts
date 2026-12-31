import { maskSecrets } from '../../../shared/utils/log-sanitizer';

export const WINDOWS_ALLOWED_APPS = ['calc.exe', 'notepad.exe', 'mspaint.exe', 'explorer.exe'] as const;
export const MACOS_ALLOWED_APPS = ['Calculator', 'TextEdit', 'Safari'] as const;
export const LINUX_ALLOWED_APPS = ['gnome-calculator', 'gedit', 'firefox'] as const;
export const READ_ONLY_SYSTEM_ACTIONS = ['get_system_info'] as const;
export const SIDE_EFFECTING_SYSTEM_ACTIONS = ['set_volume', 'launch_app', 'mouse_click', 'mouse_move', 'mouse_scroll', 'type_text', 'key_press'] as const;
export const MAX_TYPE_TEXT_UTF16_UNITS = 2000;
export const MAX_TYPE_TEXT_UTF8_BYTES = 8000;

export type SystemControlAction = (typeof READ_ONLY_SYSTEM_ACTIONS)[number] | (typeof SIDE_EFFECTING_SYSTEM_ACTIONS)[number];
export type ClickType = 'left' | 'right' | 'double' | 'middle';
export type ScrollDirection = 'up' | 'down';
export type ValidationResult<T> = { ok: true; value: T; error?: never } | { ok: false; value?: never; error: string };
export type PlatformSupportResult = { ok: true; error?: never } | { ok: false; error: string };
export type CanonicalModifier = 'ctrl' | 'alt' | 'shift' | 'meta' | 'super' | 'win' | 'cmd';

export interface SystemControlDisplayLike {
  bounds: { x: number; y: number; width: number; height: number };
  scaleFactor?: number;
}
export interface SystemControlScreenLike {
  getAllDisplays: () => SystemControlDisplayLike[];
  dipToScreenPoint?: (point: { x: number; y: number }) => { x: number; y: number };
}
export interface ResolvedMouseCoords {
  dipX: number;
  dipY: number;
  targetX: number;
  targetY: number;
}
export interface ParsedKeyChord {
  modifiers: CanonicalModifier[];
  baseKey: string;
  canonicalDisplay: string;
}
export interface TranslatedKeyChord {
  canonicalDisplay: string;
  sequence: string;
  script?: string;
}

const WINDOWS_APP_ALIASES: Record<string, (typeof WINDOWS_ALLOWED_APPS)[number]> = {
  calculator: 'calc.exe', calc: 'calc.exe', 'calc.exe': 'calc.exe',
  notepad: 'notepad.exe', 'notepad.exe': 'notepad.exe', 'text editor': 'notepad.exe', textedit: 'notepad.exe',
  paint: 'mspaint.exe', mspaint: 'mspaint.exe', 'mspaint.exe': 'mspaint.exe',
  explorer: 'explorer.exe', 'explorer.exe': 'explorer.exe', 'file explorer': 'explorer.exe'
};
const MACOS_APP_ALIASES: Record<string, (typeof MACOS_ALLOWED_APPS)[number]> = {
  calculator: 'Calculator', calc: 'Calculator',
  textedit: 'TextEdit', 'text editor': 'TextEdit', notepad: 'TextEdit',
  safari: 'Safari', browser: 'Safari'
};
const LINUX_APP_ALIASES: Record<string, (typeof LINUX_ALLOWED_APPS)[number]> = {
  'gnome-calculator': 'gnome-calculator', calculator: 'gnome-calculator', calc: 'gnome-calculator',
  gedit: 'gedit', 'text editor': 'gedit', notepad: 'gedit',
  firefox: 'firefox', browser: 'firefox'
};
const MODIFIER_MAP: Record<string, CanonicalModifier> = {
  ctrl: 'ctrl', control: 'ctrl', alt: 'alt', shift: 'shift', meta: 'meta', super: 'super', win: 'win', cmd: 'cmd'
};
const NAMED_BASE_KEYS: Record<string, string> = {
  enter: 'Enter', return: 'Return', space: 'Space', tab: 'Tab', escape: 'Escape', esc: 'Esc',
  backspace: 'Backspace', delete: 'Delete', insert: 'Insert', home: 'Home', end: 'End',
  pageup: 'PageUp', pagedown: 'PageDown', up: 'Up', down: 'Down', left: 'Left', right: 'Right',
  f1: 'F1', f2: 'F2', f3: 'F3', f4: 'F4', f5: 'F5', f6: 'F6', f7: 'F7', f8: 'F8', f9: 'F9', f10: 'F10', f11: 'F11', f12: 'F12'
};
const WIN_SENDKEYS_BASE: Record<string, string> = {
  Enter: '{ENTER}', Return: '{ENTER}', Space: ' ', Tab: '{TAB}', Escape: '{ESC}', Esc: '{ESC}',
  Backspace: '{BACKSPACE}', Delete: '{DELETE}', Insert: '{INSERT}', Home: '{HOME}', End: '{END}',
  PageUp: '{PGUP}', PageDown: '{PGDN}', Up: '{UP}', Down: '{DOWN}', Left: '{LEFT}', Right: '{RIGHT}'
};
const X11_KEYSYM_BASE: Record<string, string> = {
  Enter: 'Return', Return: 'Return', Space: 'space', Tab: 'Tab', Escape: 'Escape', Esc: 'Escape',
  Backspace: 'BackSpace', Delete: 'Delete', Insert: 'Insert', Home: 'Home', End: 'End',
  PageUp: 'Page_Up', PageDown: 'Page_Down', Up: 'Up', Down: 'Down', Left: 'Left', Right: 'Right'
};
const MACOS_KEY_CODES: Record<string, number> = {
  Enter: 36, Return: 36, Tab: 48, Space: 49, Backspace: 51, Escape: 53, Esc: 53, Delete: 117,
  Home: 115, End: 119, PageUp: 116, PageDown: 121, Left: 123, Right: 124, Down: 125, Up: 126,
  F1: 122, F2: 120, F3: 99, F4: 118, F5: 96, F6: 97, F7: 98, F8: 100, F9: 101, F10: 109, F11: 103, F12: 111
};

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function isLinuxWaylandSession(env: NodeJS.ProcessEnv = process.env): boolean {
  const sessionType = (env.XDG_SESSION_TYPE || '').trim().toLowerCase();
  return sessionType === 'wayland' || Boolean(env.WAYLAND_DISPLAY && !env.DISPLAY);
}

export function classifyAction(action: unknown): 'read_only' | 'side_effecting' | 'unsupported' {
  if (typeof action !== 'string') return 'unsupported';
  if ((READ_ONLY_SYSTEM_ACTIONS as readonly string[]).includes(action)) return 'read_only';
  if ((SIDE_EFFECTING_SYSTEM_ACTIONS as readonly string[]).includes(action)) return 'side_effecting';
  return 'unsupported';
}

export function checkPlatformSupportForAction(
  action: SystemControlAction,
  platform: NodeJS.Platform,
  env: NodeJS.ProcessEnv = process.env
): PlatformSupportResult {
  if (action === 'get_system_info' || action === 'set_volume' || action === 'launch_app') return { ok: true };
  if (platform === 'darwin') {
    if (action === 'mouse_click' || action === 'mouse_move') return { ok: false, error: 'MACOS_COORDINATE_CONVERSION_UNSUPPORTED' };
    if (action === 'mouse_scroll') return { ok: false, error: 'MACOS_MOUSE_SCROLL_UNSUPPORTED' };
    return { ok: false, error: 'MACOS_TARGET_WINDOW_VERIFICATION_UNSUPPORTED' };
  }
  if (platform !== 'win32') {
    if (isLinuxWaylandSession(env)) return { ok: false, error: 'WAYLAND_INPUT_UNSUPPORTED' };
    if (!env.DISPLAY || !env.DISPLAY.trim()) return { ok: false, error: 'X11_DISPLAY_UNAVAILABLE' };
  }
  return { ok: true };
}

export function validateVolumeLevel(value: unknown): ValidationResult<number> {
  if (typeof value !== 'string') return { ok: false, error: 'INVALID_PARAMS' };
  const trimmed = value.trim();
  if (!/^\d{1,3}$/.test(trimmed)) return { ok: false, error: 'INVALID_PARAMS' };
  const parsed = Number.parseInt(trimmed, 10);
  if (!Number.isInteger(parsed) || parsed < 0 || parsed > 100) return { ok: false, error: 'INVALID_PARAMS' };
  return { ok: true, value: parsed };
}

export function validateClickType(value: unknown): ValidationResult<ClickType> {
  if (value === undefined) return { ok: true, value: 'left' };
  if (value === 'left' || value === 'right' || value === 'double' || value === 'middle') return { ok: true, value };
  return { ok: false, error: 'INVALID_PARAMS' };
}

export function validateScrollDirection(value: unknown): ValidationResult<ScrollDirection> {
  return value === 'up' || value === 'down' ? { ok: true, value } : { ok: false, error: 'INVALID_PARAMS' };
}

export function hasValidUtf16Surrogates(text: string): boolean {
  for (let i = 0; i < text.length; i++) {
    const code = text.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      if (i + 1 >= text.length) return false;
      const next = text.charCodeAt(i + 1);
      if (next < 0xdc00 || next > 0xdfff) return false;
      i++;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      return false;
    }
  }
  return true;
}

export function validateTypeText(value: unknown): ValidationResult<string> {
  if (typeof value !== 'string' || value.length === 0) return { ok: false, error: 'INVALID_PARAMS' };
  if (value.length > MAX_TYPE_TEXT_UTF16_UNITS || Buffer.byteLength(value, 'utf8') > MAX_TYPE_TEXT_UTF8_BYTES) {
    return { ok: false, error: 'INVALID_PARAMS' };
  }
  if (/[\x00-\x1f\x7f]/.test(value) || !hasValidUtf16Surrogates(value)) {
    return { ok: false, error: 'INVALID_PARAMS' };
  }
  return { ok: true, value };
}

export function resolveAllowedApp(appName: unknown, platform: NodeJS.Platform): ValidationResult<string> {
  if (typeof appName !== 'string') return { ok: false, error: 'APP_NOT_ALLOWED' };
  const normalized = appName.trim().toLowerCase().replace(/\s+/g, ' ');
  if (!normalized) return { ok: false, error: 'APP_NOT_ALLOWED' };
  const map = platform === 'win32' ? WINDOWS_APP_ALIASES : platform === 'darwin' ? MACOS_APP_ALIASES : LINUX_APP_ALIASES;
  const resolved = Object.prototype.hasOwnProperty.call(map, normalized) ? map[normalized] : undefined;
  return resolved ? { ok: true, value: resolved } : { ok: false, error: 'APP_NOT_ALLOWED' };
}

export function validateAndResolveMouseCoords(
  x: unknown,
  y: unknown,
  platform: NodeJS.Platform,
  screenApi: SystemControlScreenLike | null | undefined,
  env: NodeJS.ProcessEnv = process.env
): ValidationResult<ResolvedMouseCoords> {
  if (typeof x !== 'number' || !Number.isFinite(x) || typeof y !== 'number' || !Number.isFinite(y)) {
    return { ok: false, error: 'INVALID_PARAMS' };
  }
  const support = checkPlatformSupportForAction('mouse_move', platform, env);
  if (!support.ok) return { ok: false, error: support.error };

  const dipX = Math.round(x);
  const dipY = Math.round(y);
  let displays: SystemControlDisplayLike[];
  try {
    displays = screenApi?.getAllDisplays?.() ?? [];
  } catch {
    return { ok: false, error: 'DISPLAY_BOUNDS_UNAVAILABLE' };
  }

  const validDisplays = displays.filter((d) => {
    const b = d?.bounds;
    return b && Number.isFinite(b.x) && Number.isFinite(b.y) && Number.isFinite(b.width) && Number.isFinite(b.height) && b.width > 0 && b.height > 0;
  });
  if (validDisplays.length === 0) return { ok: false, error: 'DISPLAY_BOUNDS_UNAVAILABLE' };

  const inside = validDisplays.some(({ bounds: b }) => dipX >= b.x && dipX < b.x + b.width && dipY >= b.y && dipY < b.y + b.height);
  if (!inside) return { ok: false, error: 'COORDINATES_OUT_OF_BOUNDS' };

  if (typeof screenApi?.dipToScreenPoint !== 'function') return { ok: false, error: 'COORDINATE_CONVERSION_FAILED' };
  let converted: { x: number; y: number };
  try {
    converted = screenApi.dipToScreenPoint({ x: dipX, y: dipY });
  } catch {
    return { ok: false, error: 'COORDINATE_CONVERSION_FAILED' };
  }
  if (!converted || !Number.isFinite(converted.x) || !Number.isFinite(converted.y)) {
    return { ok: false, error: 'COORDINATE_CONVERSION_FAILED' };
  }
  return { ok: true, value: { dipX, dipY, targetX: Math.round(converted.x), targetY: Math.round(converted.y) } };
}

export function parseKeyChord(key: unknown): ValidationResult<ParsedKeyChord> {
  if (key === undefined) return { ok: true, value: { modifiers: [], baseKey: 'Enter', canonicalDisplay: 'Enter' } };
  if (typeof key !== 'string') return { ok: false, error: 'INVALID_PARAMS' };
  const trimmed = key.trim();
  if (!trimmed || /[\s\x00-\x1f\x7f]/.test(trimmed)) return { ok: false, error: 'INVALID_PARAMS' };
  const parts = trimmed.split('+');
  if (parts.some((p) => p.length === 0) || parts.length - 1 > 3) return { ok: false, error: 'INVALID_PARAMS' };

  const modifiers: CanonicalModifier[] = [];
  for (const modRaw of parts.slice(0, -1)) {
    const canonical = MODIFIER_MAP[modRaw.toLowerCase()];
    if (!canonical || modifiers.includes(canonical)) return { ok: false, error: 'INVALID_PARAMS' };
    modifiers.push(canonical);
  }

  const baseRaw = parts[parts.length - 1];
  const baseKey = NAMED_BASE_KEYS[baseRaw.toLowerCase()] ?? (/^[A-Za-z0-9]$/.test(baseRaw) ? (modifiers.length > 0 ? baseRaw.toLowerCase() : baseRaw) : undefined);
  if (!baseKey) return { ok: false, error: 'INVALID_PARAMS' };

  const canonicalDisplay = [...modifiers.map((m) => m.charAt(0).toUpperCase() + m.slice(1)), baseKey].join('+');
  return { ok: true, value: { modifiers, baseKey, canonicalDisplay } };
}

export function translateKeyChordForPlatform(chord: ParsedKeyChord, platform: NodeJS.Platform): ValidationResult<TranslatedKeyChord> {
  if (platform === 'win32') {
    const modSet = new Set(chord.modifiers);
    for (const m of modSet) {
      if (m !== 'ctrl' && m !== 'alt' && m !== 'shift') return { ok: false, error: 'UNSUPPORTED_KEY_FOR_PLATFORM' };
    }
    const prefix = `${modSet.has('ctrl') ? '^' : ''}${modSet.has('alt') ? '%' : ''}${modSet.has('shift') ? '+' : ''}`;
    const base = /^F([1-9]|1[0-2])$/.test(chord.baseKey) ? `{${chord.baseKey}}` : WIN_SENDKEYS_BASE[chord.baseKey] ?? chord.baseKey;
    return { ok: true, value: { canonicalDisplay: chord.canonicalDisplay, sequence: `${prefix}${base}` } };
  }

  if (platform === 'darwin') {
    const mods: string[] = [];
    for (const m of chord.modifiers) {
      const macMod = m === 'ctrl' ? 'control down' : m === 'alt' ? 'option down' : m === 'shift' ? 'shift down' : m === 'cmd' || m === 'meta' ? 'command down' : null;
      if (!macMod || mods.includes(macMod)) return { ok: false, error: 'UNSUPPORTED_KEY_FOR_PLATFORM' };
      mods.push(macMod);
    }
    const suffix = mods.length > 0 ? ` using {${mods.join(', ')}}` : '';
    const code = MACOS_KEY_CODES[chord.baseKey];
    if (code !== undefined) return { ok: true, value: { canonicalDisplay: chord.canonicalDisplay, sequence: `key code ${code}${suffix}`, script: `tell application "System Events" to key code ${code}${suffix}` } };
    if (/^[A-Za-z0-9]$/.test(chord.baseKey)) return { ok: true, value: { canonicalDisplay: chord.canonicalDisplay, sequence: `keystroke "${chord.baseKey}"${suffix}`, script: `tell application "System Events" to keystroke "${chord.baseKey}"${suffix}` } };
    return { ok: false, error: 'UNSUPPORTED_KEY_FOR_PLATFORM' };
  }

  const mods: string[] = [];
  for (const m of chord.modifiers) {
    const xMod = m === 'ctrl' ? 'ctrl' : m === 'alt' ? 'alt' : m === 'shift' ? 'shift' : m === 'super' || m === 'meta' ? 'super' : null;
    if (!xMod || mods.includes(xMod)) return { ok: false, error: 'UNSUPPORTED_KEY_FOR_PLATFORM' };
    mods.push(xMod);
  }
  return { ok: true, value: { canonicalDisplay: chord.canonicalDisplay, sequence: [...mods, X11_KEYSYM_BASE[chord.baseKey] ?? chord.baseKey].join('+') } };
}

export function sanitizeAppLabel(raw: unknown): string {
  const cleaned = maskSecrets(typeof raw === 'string' ? raw : '').replace(/[\x00-\x1f\x7f]+/g, ' ').trim();
  if (!cleaned) return 'unknown app';
  return cleaned.length > 80 ? `${cleaned.slice(0, 80)}…` : cleaned;
}

export function formatTypeTextPreview(text: string): string {
  const masked = maskSecrets(text).replace(/[\x00-\x1f\x7f]/g, (ch) => `\\x${ch.charCodeAt(0).toString(16).padStart(2, '0')}`);
  return masked.length > 200 ? `${masked.slice(0, 200)}… [total ${text.length} chars]` : masked;
}

export function encodeWindowsUtf16Base64Buffer(text: string): Buffer {
  const utf16Buffer = Buffer.from(text, 'utf16le');
  try {
    return Buffer.from(utf16Buffer.toString('base64'), 'ascii');
  } finally {
    utf16Buffer.fill(0);
  }
}

export function toSafeSystemControlErrorCode(action: string, err: unknown): string {
  const e = err as { code?: unknown; killed?: unknown; message?: unknown; stderr?: unknown } | null | undefined;
  const code = e?.code;
  const codeMap: Record<number, string> = {
    10: 'DPI_CONTEXT_SWITCH_FAILED', 11: 'MOUSE_POSITION_FAILED', 12: 'DPI_CONTEXT_RESTORE_FAILED',
    20: 'TARGET_WINDOW_CLOSED', 21: 'TARGET_WINDOW_CHANGED', 22: 'TARGET_WINDOW_FOCUS_FAILED',
    30: 'INVALID_PARAMS', 31: 'UNICODE_INPUT_PARTIAL_OR_FAILED'
  };
  if (typeof code === 'number' && codeMap[code]) return codeMap[code];
  if (code === 'ETIMEDOUT' || e?.killed === true) return 'EXECUTION_TIMEOUT';
  if (code === 'ENOENT') return 'EXECUTABLE_NOT_FOUND';
  const internalText = `${typeof e?.message === 'string' ? e.message : ''}\n${typeof e?.stderr === 'string' ? e.stderr : ''}`;
  if (/not allowed to send keystrokes|not allowed assistive access|not authorized to send apple events|\(1002\)|\(-1719\)|\(-1743\)/i.test(internalText)) {
    return 'MACOS_ACCESSIBILITY_PERMISSION_DENIED';
  }
  if (code === 'EACCES' || code === 'EPERM' || /permission denied/i.test(internalText)) return 'OS_PERMISSION_DENIED';
  return action === 'type_text' ? 'TYPE_TEXT_EXECUTION_FAILED' : 'SYSTEM_CONTROL_EXECUTION_FAILED';
}
