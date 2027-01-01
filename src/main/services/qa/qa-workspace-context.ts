import { execFile } from 'child_process';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as path from 'path';
import type { QaBoundWorkspace, QaResult } from '../../../shared/qa/qa.types';
import { maskSecrets } from '../../../shared/utils/log-sanitizer';
import type { QaWorkspaceContextSummary } from './qa-ai-planner';
import {
  buildSafeDiffPathspec,
  compileGitignoreRules,
  EXCLUDED_DIRS,
  filterGitStatusEntries,
  isAllowedContextPath,
  isGitignored,
  isSensitiveDirSegment,
  loadGitignoreRules,
  parseGitStatusPaths,
  parseGitStatusZ,
  parseNullDelimitedPaths,
  SENSITIVE_NAME_RE,
  type GitignoreRule
} from './qa-context-filter';

export { compileGitignoreRules, isAllowedContextPath, isGitignored, isSensitiveDirSegment, parseGitStatusPaths, SENSITIVE_NAME_RE };
export type { GitignoreRule };

export const QA_CONTEXT_LIMITS = {
  MAX_FILES: 40,
  MAX_FILE_BYTES: 16 * 1024,
  MAX_TOTAL_BYTES: 120 * 1024,
  MAX_DIFF_BYTES: 32 * 1024,
  MAX_TEST_IDS: 200
} as const;

const TEST_ID_ATTR_RE = /data-testid\s*=\s*["']([a-zA-Z0-9][a-zA-Z0-9._-]{0,79})["']/g;

export interface QaWorkspaceBindingInternal {
  workspace: QaBoundWorkspace;
  realPath: string;
}

export function validateAndBindWorkspace(rawPath: string): QaResult<QaWorkspaceBindingInternal> {
  if (!rawPath || typeof rawPath !== 'string' || !path.isAbsolute(rawPath)) {
    return { ok: false, error: 'WORKSPACE_INVALID', message: 'Путь к репозиторию должен быть абсолютным.' };
  }
  let realPath: string;
  try {
    realPath = fs.realpathSync(rawPath);
    if (!fs.statSync(realPath).isDirectory()) {
      return { ok: false, error: 'WORKSPACE_INVALID', message: 'Выбранный путь не является каталогом.' };
    }
  } catch {
    return { ok: false, error: 'WORKSPACE_INVALID', message: 'Каталог недоступен.' };
  }

  const pkgPath = path.join(realPath, 'package.json');
  const hasPackageJson = fs.existsSync(pkgPath);
  if (!hasPackageJson) {
    return { ok: false, error: 'WORKSPACE_INVALID', message: 'В выбранном каталоге не найден package.json.' };
  }

  let packageName: string | undefined;
  try {
    const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8'));
    if (typeof pkg?.name === 'string') packageName = pkg.name.slice(0, 80);
  } catch {
    return { ok: false, error: 'WORKSPACE_INVALID', message: 'Файл package.json повреждён.' };
  }

  const isGitRepo = fs.existsSync(path.join(realPath, '.git'));
  const workspaceId = crypto.createHash('sha256').update(realPath, 'utf8').digest('hex').slice(0, 16);
  const name = path.basename(realPath);
  const displayPath = maskSecrets(realPath);

  return {
    ok: true,
    value: {
      realPath,
      workspace: {
        workspaceId,
        name,
        isGitRepo,
        hasPackageJson,
        packageName,
        boundAt: new Date().toISOString(),
        displayPath
      }
    }
  };
}

function execGitRaw(cwd: string, args: string[], timeoutMs = 4_000): Promise<string> {
  return new Promise((resolve) => {
    execFile('git', args, { cwd, shell: false, windowsHide: true, timeout: timeoutMs, maxBuffer: 256 * 1024, encoding: 'utf8' }, (err, stdout) => {
      if (err) {
        resolve('');
        return;
      }
      resolve(String(stdout ?? ''));
    });
  });
}

function execGitSafe(cwd: string, args: string[], timeoutMs = 4_000): Promise<string> {
  return execGitRaw(cwd, args, timeoutMs).then((out) => maskSecrets(out).slice(0, QA_CONTEXT_LIMITS.MAX_DIFF_BYTES));
}

export async function collectQaWorkspaceContext(realPath: string, taskDescription: string): Promise<QaWorkspaceContextSummary> {
  const ignoreRules = loadGitignoreRules(realPath);
  const hasNegationRules = ignoreRules.some((r) => r.negated);
  const isGitRepo = fs.existsSync(path.join(realPath, '.git'));

  // Use NUL-delimited (-z) output so spaces, Unicode, quotes, and special pathspec characters are never mangled.
  const [rawGitStatusZ, rawDiffNamesZ] = isGitRepo
    ? await Promise.all([
        execGitRaw(realPath, ['status', '--short', '-z']),
        execGitRaw(realPath, ['diff', '--name-only', '-z'])
      ])
    : ['', ''];

  const statusEntries = parseGitStatusZ(rawGitStatusZ);
  const { changedFiles: allowedStatusFiles, statusText } = filterGitStatusEntries(statusEntries, ignoreRules);
  const discoveredPaths = new Set<string>(allowedStatusFiles);
  for (const rel of parseNullDelimitedPaths(rawDiffNamesZ)) {
    if (isAllowedContextPath(rel, ignoreRules)) discoveredPaths.add(rel);
  }
  // Strictly filter out sensitive and gitignored paths BEFORE invoking git diff.
  const changedFiles = Array.from(discoveredPaths);
  const diffPathspec = buildSafeDiffPathspec(changedFiles);
  const gitStatus = isGitRepo ? maskSecrets(statusText).slice(0, QA_CONTEXT_LIMITS.MAX_DIFF_BYTES) : '';

  // --literal-pathspecs prevents filenames like `:(glob)**` from expanding to sensitive files.
  const [gitDiffStat, gitDiff] = isGitRepo && diffPathspec.length > 0
    ? await Promise.all([
        execGitSafe(realPath, ['--literal-pathspecs', 'diff', '--stat', '--', ...diffPathspec]),
        execGitSafe(realPath, ['--literal-pathspecs', 'diff', '--', ...diffPathspec])
      ])
    : ['', ''];

  const changedSet = new Set(changedFiles.map((f) => f.toLowerCase()));
  const changedDirs = new Set(changedFiles.map((f) => path.posix.dirname(f).toLowerCase()));

  const keywords = taskDescription
    .toLowerCase()
    .split(/[^a-z0-9а-яё_-]+/i)
    .filter((w) => w.length >= 3)
    .slice(0, 12);

  const candidates: string[] = [];
  const testIds = new Set<string>();

  const walk = (dir: string, depth: number) => {
    if (depth > 6 || candidates.length >= 1200) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (entry.isSymbolicLink()) continue;
      if (EXCLUDED_DIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      const rel = path.relative(realPath, full).split(path.sep).join('/');

      if (entry.isDirectory()) {
        if (!hasNegationRules && isGitignored(rel, true, ignoreRules)) continue;
        walk(full, depth + 1);
        continue;
      }
      if (!entry.isFile()) continue;
      if (!isAllowedContextPath(rel, ignoreRules)) continue;
      if (!/\.(?:ts|tsx|js|mjs|cjs|vue|json)$/i.test(entry.name)) continue;
      candidates.push(rel);

      if (entry.name.endsWith('.vue') && testIds.size < QA_CONTEXT_LIMITS.MAX_TEST_IDS) {
        try {
          const stat = fs.statSync(full);
          if (stat.size <= 128 * 1024) {
            const text = fs.readFileSync(full, 'utf8');
            TEST_ID_ATTR_RE.lastIndex = 0;
            let match: RegExpExecArray | null;
            while ((match = TEST_ID_ATTR_RE.exec(text)) !== null) {
              testIds.add(match[1]);
              if (testIds.size >= QA_CONTEXT_LIMITS.MAX_TEST_IDS) break;
            }
          }
        } catch {
          // Ignore unreadable file
        }
      }
    }
  };

  walk(realPath, 0);

  const score = (rel: string): number => {
    const low = rel.toLowerCase();
    const dir = path.posix.dirname(low);
    let s = 0;
    if (changedSet.has(low)) s += 50;
    else if (changedDirs.has(dir)) s += 10;
    if (low.endsWith('.test.ts')) s += 3;
    if (low.includes('src/main/services/qa') || low.includes('src/renderer/features/qa')) s += 5;
    for (const kw of keywords) {
      if (low.includes(kw)) s += 4;
    }
    return s;
  };

  const fileList = candidates
    .sort((a, b) => score(b) - score(a) || a.localeCompare(b))
    .slice(0, QA_CONTEXT_LIMITS.MAX_FILES);

  const snippets: Array<{ path: string; content: string }> = [];
  let totalBytes = 0;
  for (const rel of fileList) {
    if (totalBytes >= QA_CONTEXT_LIMITS.MAX_TOTAL_BYTES) break;
    const full = path.join(realPath, rel);
    try {
      const stat = fs.statSync(full);
      if (stat.size > QA_CONTEXT_LIMITS.MAX_FILE_BYTES) continue;
      const content = maskSecrets(fs.readFileSync(full, 'utf8'));
      const byteLen = Buffer.byteLength(content, 'utf8');
      if (totalBytes + byteLen > QA_CONTEXT_LIMITS.MAX_TOTAL_BYTES) break;
      snippets.push({ path: rel, content });
      totalBytes += byteLen;
    } catch {
      // Skip unreadable file
    }
  }

  return {
    workspaceName: path.basename(realPath),
    isGitRepo,
    fileList,
    changedFiles,
    gitStatus,
    gitDiffStat,
    gitDiff,
    testIds: Array.from(testIds).slice(0, QA_CONTEXT_LIMITS.MAX_TEST_IDS),
    snippets
  };
}
