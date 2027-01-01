import * as fs from 'fs';
import * as path from 'path';

export const EXCLUDED_DIRS = new Set([
  '.git',
  'node_modules',
  'out',
  'dist',
  'build',
  'data',
  'qa-data',
  'coverage',
  '.cache',
  '.test-cache'
]);

// Exclude any file whose name contains "key", "secret", "credential", "token", .env*, certs or binaries.
export const SENSITIVE_NAME_RE = /(?:^\.env|\.(?:key|pem|pfx|p12|crt|cer|db|sqlite|sqlite3|log|exe|dll|node|png|jpg|jpeg|gif|webp|ico|woff2?|ttf|zip|7z|gz|pt|gguf|bin)$|key|secret|credential|token)/i;
const SENSITIVE_DIR_SEGMENT_RE = /^(?:\.env.*|secrets?|credentials?|tokens?|keys?)$/i;

export interface GitignoreRule {
  negated: boolean;
  dirOnly: boolean;
  rooted: boolean;
  regex: RegExp;
}

function globToRegexSource(glob: string): string {
  let out = '';
  for (let i = 0; i < glob.length; i++) {
    const ch = glob[i];
    if (ch === '\\' && i + 1 < glob.length) {
      out += glob[++i].replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      continue;
    }
    if (ch === '*') {
      if (glob[i + 1] === '*') {
        if (glob[i + 2] === '/') {
          out += '(?:.*/)?';
          i += 2;
        } else {
          out += '.*';
          i += 1;
        }
      } else {
        out += '[^/]*';
      }
      continue;
    }
    if (ch === '?') {
      out += '[^/]';
      continue;
    }
    out += ch.replace(/[.+^${}()|[\]\\]/g, '\\$&');
  }
  return out;
}

export function compileGitignoreRules(lines: readonly string[]): GitignoreRule[] {
  const rules: GitignoreRule[] = [];
  for (const rawLine of lines) {
    let line = rawLine.replace(/\r$/, '').replace(/(?<!\\)\s+$/, '');
    if (!line || line.startsWith('#')) continue;

    let negated = false;
    if (line.startsWith('!')) {
      negated = true;
      line = line.slice(1);
    } else if (line.startsWith('\\#') || line.startsWith('\\!')) {
      line = line.slice(1);
    }
    if (!line) continue;

    let dirOnly = false;
    if (line.endsWith('/')) {
      dirOnly = true;
      line = line.replace(/\/+$/, '');
    }
    if (!line) continue;

    const rooted = line.startsWith('/') || line.includes('/');
    const globSrc = globToRegexSource(line.replace(/^\/+/, ''));
    const expr = rooted ? `^${globSrc}(?:/.*)?$` : `(?:^|/)${globSrc}(?:/.*)?$`;
    rules.push({ negated, dirOnly, rooted, regex: new RegExp(expr) });
  }
  return rules;
}

export function isGitignored(relPosix: string, isDirectory: boolean, rules: readonly GitignoreRule[]): boolean {
  const norm = relPosix.replace(/^\/+/, '').replace(/\/+$/, '');
  if (!norm) return false;
  let ignored = false;
  for (const rule of rules) {
    if (rule.dirOnly) {
      if (isDirectory) {
        if (rule.regex.test(norm)) ignored = !rule.negated;
      } else {
        const parent = path.posix.dirname(norm);
        if (parent !== '.' && rule.regex.test(parent)) ignored = !rule.negated;
      }
      continue;
    }
    if (rule.regex.test(norm)) ignored = !rule.negated;
  }
  return ignored;
}

export function loadGitignoreRules(rootDir: string): GitignoreRule[] {
  const ignorePath = path.join(rootDir, '.gitignore');
  if (!fs.existsSync(ignorePath)) return [];
  try {
    return compileGitignoreRules(fs.readFileSync(ignorePath, 'utf8').split(/\r?\n/));
  } catch {
    return [];
  }
}

export function isAllowedContextPath(relPosix: string, ignoreRules: readonly GitignoreRule[]): boolean {
  const norm = relPosix.split('\\').join('/').replace(/^\.\//, '').replace(/^\/+/, '');
  if (!norm || norm.includes('\0') || /^[A-Za-z]:/.test(norm)) return false;
  const segments = norm.split('/');
  if (segments.some((seg) => !seg || seg === '..' || seg === '.' || EXCLUDED_DIRS.has(seg))) return false;
  if (segments.slice(0, -1).some((dirSeg) => SENSITIVE_DIR_SEGMENT_RE.test(dirSeg))) return false;
  const base = segments[segments.length - 1];
  if (SENSITIVE_NAME_RE.test(base)) return false;
  if (isGitignored(norm, false, ignoreRules)) return false;
  return true;
}

function unquoteGitPath(p: string): string {
  let s = p.trim();
  if (s.startsWith('"') && s.endsWith('"') && s.length >= 2) {
    s = s.slice(1, -1).replace(/\\(["\\])/g, '$1');
  }
  return s.split('\\').join('/').replace(/^\.\//, '');
}

export function parseGitStatusLinePaths(rawLine: string): string[] {
  if (rawLine.length < 4) return [];
  const body = rawLine.slice(3).trim();
  const renameIdx = body.lastIndexOf(' -> ');
  if (renameIdx !== -1) {
    return [unquoteGitPath(body.slice(0, renameIdx)), unquoteGitPath(body.slice(renameIdx + 4))].filter(Boolean);
  }
  const single = unquoteGitPath(body);
  return single ? [single] : [];
}

export function parseGitStatusPaths(gitStatusShort: string): string[] {
  const paths = new Set<string>();
  for (const rawLine of gitStatusShort.split(/\r?\n/)) {
    const linePaths = parseGitStatusLinePaths(rawLine);
    const chosen = linePaths[linePaths.length - 1];
    if (chosen && !chosen.endsWith('/')) paths.add(chosen);
  }
  return Array.from(paths);
}

export function filterGitStatusLines(rawStatus: string, ignoreRules: readonly GitignoreRule[]): string {
  const kept: string[] = [];
  for (const line of rawStatus.split(/\r?\n/)) {
    if (!line.trim()) continue;
    const paths = parseGitStatusLinePaths(line);
    if (paths.length === 0) continue;
    if (paths.every((p) => !p.endsWith('/') && isAllowedContextPath(p, ignoreRules))) {
      kept.push(line);
    }
  }
  return kept.join('\n');
}

export function buildSafeDiffPathspec(allowedPaths: readonly string[]): string[] {
  const out: string[] = [];
  let totalChars = 0;
  for (const p of allowedPaths) {
    if (out.length >= 60) break;
    if (totalChars + p.length + 3 > 4000) break;
    out.push(p);
    totalChars += p.length + 3;
  }
  return out;
}
