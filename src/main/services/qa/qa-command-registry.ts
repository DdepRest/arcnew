import * as fs from 'fs';
import * as path from 'path';
import type { QaCommandAction, QaTestStep } from '../../../shared/qa/qa-plan.schema';

export interface QaResolvedCommand {
  executable: string;
  args: string[];
  cwd: string;
  label: string;
}

export type QaCommandResolveResult =
  | { ok: true; command: QaResolvedCommand }
  | { ok: false; status: 'BLOCKED' | 'FAIL'; reason: string };

const SAFE_TEST_PATH_RE = /^src\/[A-Za-z0-9._/-]+\.test\.ts$/;

function resolveNodeExecutable(): string {
  // Inside Electron Main, process.execPath is electron.exe; prefer system node if present in PATH
  // or ELECTRON_RUN_AS_NODE=1 handled by caller? We resolve explicit node binary when available.
  const envNode = process.env.QA_NODE_PATH;
  if (envNode && fs.existsSync(envNode)) return envNode;
  if (!process.versions.electron) return process.execPath;
  const candidates = process.platform === 'win32'
    ? ['C:\\Program Files\\nodejs\\node.exe', 'node.exe']
    : ['/usr/bin/node', '/usr/local/bin/node', 'node'];
  for (const c of candidates) {
    if (path.isAbsolute(c) && fs.existsSync(c)) return c;
  }
  return 'node';
}

function resolveLocalCli(workspaceDir: string, relCandidates: string[]): string | null {
  for (const rel of relCandidates) {
    const full = path.join(workspaceDir, rel);
    if (fs.existsSync(full)) return full;
  }
  return null;
}

function ensureSafeTestFiles(workspaceDir: string, files: string[] | undefined): { ok: true; files: string[] } | { ok: false; reason: string } {
  if (!files || files.length === 0) return { ok: false, reason: 'No testFiles specified for cmd.vitest_targeted' };
  const resolved: string[] = [];
  const realRoot = fs.realpathSync(workspaceDir);
  for (const f of files) {
    if (!SAFE_TEST_PATH_RE.test(f) || f.includes('..') || f.includes('\\')) {
      return { ok: false, reason: `Unsafe test path: ${f}` };
    }
    const full = path.resolve(realRoot, f);
    if (!fs.existsSync(full)) {
      return { ok: false, reason: `Test file not found: ${f}` };
    }
    const realFile = fs.realpathSync(full);
    const rel = path.relative(realRoot, realFile);
    if (rel.startsWith('..') || path.isAbsolute(rel)) {
      return { ok: false, reason: `Test file escapes workspace: ${f}` };
    }
    resolved.push(f);
  }
  return { ok: true, files: resolved };
}

/**
 * Resolves only fixed allowlisted QA commands using shell:false argv arrays
 * and explicit local CLI entrypoints (no .cmd/.bat shell wrappers).
 */
export function resolveQaCommand(step: QaTestStep, workspaceDir: string): QaCommandResolveResult {
  const action = step.action as QaCommandAction;
  const nodeBin = resolveNodeExecutable();

  switch (action) {
    case 'cmd.git_status':
      return { ok: true, command: { executable: 'git', args: ['status', '--short'], cwd: workspaceDir, label: 'git status' } };
    case 'cmd.git_diff_stat':
      return { ok: true, command: { executable: 'git', args: ['diff', '--stat'], cwd: workspaceDir, label: 'git diff --stat' } };
    case 'cmd.vitest_targeted': {
      const cli = resolveLocalCli(workspaceDir, ['node_modules/vitest/vitest.mjs']);
      if (!cli) return { ok: false, status: 'BLOCKED', reason: 'vitest CLI not found in workspace node_modules' };
      const checked = ensureSafeTestFiles(workspaceDir, step.testFiles);
      if (!checked.ok) return { ok: false, status: 'FAIL', reason: (checked as { ok: false; reason: string }).reason };
      return {
        ok: true,
        command: { executable: nodeBin, args: [cli, 'run', ...checked.files], cwd: workspaceDir, label: 'vitest targeted' }
      };
    }
    case 'cmd.lint_standard': {
      const cli = resolveLocalCli(workspaceDir, ['node_modules/typescript/bin/tsc']);
      if (!cli) return { ok: false, status: 'BLOCKED', reason: 'typescript tsc CLI not found' };
      return { ok: true, command: { executable: nodeBin, args: [cli, '--noEmit'], cwd: workspaceDir, label: 'tsc --noEmit' } };
    }
    case 'cmd.lint_strict': {
      const cli = resolveLocalCli(workspaceDir, ['node_modules/typescript/bin/tsc']);
      if (!cli) return { ok: false, status: 'BLOCKED', reason: 'typescript tsc CLI not found' };
      if (!fs.existsSync(path.join(workspaceDir, 'tsconfig.strict.json'))) {
        return { ok: false, status: 'BLOCKED', reason: 'tsconfig.strict.json not found' };
      }
      return {
        ok: true,
        command: { executable: nodeBin, args: [cli, '-p', 'tsconfig.strict.json', '--noEmit'], cwd: workspaceDir, label: 'tsc strict' }
      };
    }
    case 'cmd.check_sizes': {
      const script = resolveLocalCli(workspaceDir, ['scripts/check-file-sizes.js']);
      if (!script) return { ok: false, status: 'BLOCKED', reason: 'scripts/check-file-sizes.js not found' };
      return { ok: true, command: { executable: nodeBin, args: [script], cwd: workspaceDir, label: 'check-file-sizes' } };
    }
    case 'cmd.check_visual_constitution': {
      const script = resolveLocalCli(workspaceDir, ['scripts/check-visual-constitution.js']);
      if (!script) return { ok: false, status: 'BLOCKED', reason: 'scripts/check-visual-constitution.js not found' };
      return { ok: true, command: { executable: nodeBin, args: [script], cwd: workspaceDir, label: 'check-visual-constitution' } };
    }
    case 'cmd.check_boundaries': {
      const script = resolveLocalCli(workspaceDir, ['scripts/check-static-boundaries.js']);
      if (!script) return { ok: false, status: 'BLOCKED', reason: 'scripts/check-static-boundaries.js not found' };
      return { ok: true, command: { executable: nodeBin, args: [script], cwd: workspaceDir, label: 'check-static-boundaries' } };
    }
    case 'cmd.build_electron': {
      const cli = resolveLocalCli(workspaceDir, ['node_modules/electron-vite/bin/electron-vite.js']);
      if (!cli) return { ok: false, status: 'BLOCKED', reason: 'electron-vite CLI not found' };
      return { ok: true, command: { executable: nodeBin, args: [cli, 'build'], cwd: workspaceDir, label: 'electron-vite build' } };
    }
    case 'cmd.verify_prod_bundle': {
      const script = resolveLocalCli(workspaceDir, ['scripts/verify-arc065-prod-bundle.js']);
      if (!script) return { ok: false, status: 'BLOCKED', reason: 'scripts/verify-arc065-prod-bundle.js not found' };
      return { ok: true, command: { executable: nodeBin, args: [script], cwd: workspaceDir, label: 'verify-arc065-prod-bundle' } };
    }
    default:
      return { ok: false, status: 'BLOCKED', reason: `Unsupported command action: ${String(action)}` };
  }
}
