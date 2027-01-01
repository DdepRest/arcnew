import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import type { QaStepEvidence } from '../../../shared/qa/qa.types';
import { evaluateQaAssertion } from './qa-assertion.evaluator';
import { isLoopbackWsUrl, parseDevToolsActivePort } from './qa-cdp-adapter';
import { resolveQaCommand } from './qa-command-registry';
import { QaLibraryStore } from './qa-library-store';
import { getQaPaths } from './qa-paths.util';
import { collectQaWorkspaceContext, validateAndBindWorkspace } from './qa-workspace-context';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    fs.rmSync(tempDirs.pop()!, { recursive: true, force: true });
  }
});

describe('qa-assertion.evaluator', () => {
  it('evaluates all 7 assertion types and blocks evidence path escape', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-ev-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'shot.png'), Buffer.from('pngdata'), 'utf8');

    const step: QaStepEvidence = {
      stepId: 's1',
      action: 'cmd.git_status',
      status: 'PASS',
      startedAt: '',
      finishedAt: '',
      durationMs: 5,
      exitCode: 0,
      resultCode: 'OK'
    };
    const steps = new Map([['s1', step]]);
    const probes = new Map([
      ['s1:el', { available: true, visible: true, text: 'Hello World', value: '42' }]
    ]);

    expect(evaluateQaAssertion({ id: 'a1', stepId: 's1', type: 'process.exitCode', expected: 0, required: true }, { evidenceDir: dir, stepEvidenceById: steps }).status).toBe('PASS');
    expect(evaluateQaAssertion({ id: 'a2', stepId: 's1', type: 'tool.resultCode', expected: 'OK', required: true }, { evidenceDir: dir, stepEvidenceById: steps }).status).toBe('PASS');
    expect(evaluateQaAssertion({ id: 'a3', stepId: 's1', type: 'artifact.exists', relativePath: 'shot.png', minBytes: 3, expected: true, required: true }, { evidenceDir: dir, stepEvidenceById: steps }).status).toBe('PASS');
    expect(evaluateQaAssertion({ id: 'a4', stepId: 's1', type: 'artifact.exists', relativePath: '../outside.txt', expected: true, required: true }, { evidenceDir: dir, stepEvidenceById: steps }).status).toBe('FAIL');
    expect(evaluateQaAssertion({ id: 'a5', stepId: 's1', type: 'ui.elementVisible', selector: 'el', expected: true, required: true }, { evidenceDir: dir, stepEvidenceById: steps, uiProbes: probes }).status).toBe('PASS');
    expect(evaluateQaAssertion({ id: 'a6', stepId: 's1', type: 'ui.textEquals', selector: 'el', expected: 'Hello World', required: true }, { evidenceDir: dir, stepEvidenceById: steps, uiProbes: probes }).status).toBe('PASS');
    expect(evaluateQaAssertion({ id: 'a7', stepId: 's1', type: 'ui.textContains', selector: 'el', expected: 'world', caseSensitive: false, required: true }, { evidenceDir: dir, stepEvidenceById: steps, uiProbes: probes }).status).toBe('PASS');
    expect(evaluateQaAssertion({ id: 'a8', stepId: 's1', type: 'ui.elementValue', selector: 'el', expected: '42', required: true }, { evidenceDir: dir, stepEvidenceById: steps, uiProbes: probes }).status).toBe('PASS');
  });
});

describe('qa-workspace-context', () => {
  it('excludes secrets/build dirs, masks tokens, and extracts data-testid', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-ws-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'sample-app' }), 'utf8');
    fs.writeFileSync(path.join(dir, '.env'), 'SECRET=sk-1234567890', 'utf8');
    fs.mkdirSync(path.join(dir, 'node_modules', 'pkg'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', 'pkg', 'index.js'), 'ignore', 'utf8');
    fs.mkdirSync(path.join(dir, 'src'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'App.vue'), '<button data-testid="qa-submit-btn">Go</button>', 'utf8');
    fs.writeFileSync(path.join(dir, 'src', 'cfg.ts'), 'const k = "sk-abcdef123456";', 'utf8');

    const bound = validateAndBindWorkspace(dir);
    expect(bound.ok).toBe(true);
    const ctx = await collectQaWorkspaceContext(dir, 'submit button');
    expect(ctx.fileList.some((f) => f.includes('node_modules'))).toBe(false);
    expect(ctx.fileList.some((f) => f.includes('.env'))).toBe(false);
    expect(ctx.testIds).toContain('qa-submit-btn');
    const cfg = ctx.snippets.find((s) => s.path === 'src/cfg.ts');
    expect(cfg?.content).not.toContain('sk-abcdef123456');
  });

  it('excludes key-named files, evaluates ordered gitignore rules (negation/globs/rooted/dir), and parses git status paths', async () => {
    const { compileGitignoreRules, isGitignored, parseGitStatusPaths, SENSITIVE_NAME_RE } = await import('./qa-workspace-context');
    expect(SENSITIVE_NAME_RE.test('apiKeyHelper.ts')).toBe(true);
    expect(SENSITIVE_NAME_RE.test('my_key.json')).toBe(true);
    expect(SENSITIVE_NAME_RE.test('service.ts')).toBe(false);

    const rules = compileGitignoreRules([
      '# comment',
      '/root-only.ts',
      'logs/',
      '**/*.tmp.ts',
      'generated/*.js',
      '!generated/keep.js'
    ]);
    expect(isGitignored('root-only.ts', false, rules)).toBe(true);
    expect(isGitignored('src/root-only.ts', false, rules)).toBe(false);
    expect(isGitignored('logs/app.ts', false, rules)).toBe(true);
    expect(isGitignored('src/logs', true, rules)).toBe(true);
    expect(isGitignored('a/b/foo.tmp.ts', false, rules)).toBe(true);
    expect(isGitignored('generated/drop.js', false, rules)).toBe(true);
    expect(isGitignored('generated/keep.js', false, rules)).toBe(false);

    const status = [
      ' M src/a.ts',
      'R  src/old.ts -> src/new.ts',
      '?? "src/with space.ts"'
    ].join('\n');
    expect(parseGitStatusPaths(status)).toEqual(['src/a.ts', 'src/new.ts', 'src/with space.ts']);
  });
});

describe('qa-command-registry and qa-cdp-adapter', () => {
  it('returns BLOCKED for missing local CLI and rejects unsafe test path', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-cmd-'));
    tempDirs.push(dir);
    const blocked = resolveQaCommand({ id: 's1', action: 'cmd.lint_standard' }, dir);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) expect((blocked as { ok: false; status: string }).status).toBe('BLOCKED');

    fs.mkdirSync(path.join(dir, 'node_modules', 'vitest'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'node_modules', 'vitest', 'vitest.mjs'), '', 'utf8');
    const badPath = resolveQaCommand({ id: 's2', action: 'cmd.vitest_targeted', testFiles: ['src/../evil.test.ts'] }, dir);
    expect(badPath.ok).toBe(false);
  });

  it('parses DevToolsActivePort strictly as 127.0.0.1 and rejects non-loopback ws URLs', () => {
    expect(parseDevToolsActivePort('9222\n/devtools/browser/abc\n')).toEqual({
      port: 9222,
      host: '127.0.0.1',
      browserPath: '/devtools/browser/abc'
    });
    expect(isLoopbackWsUrl('ws://127.0.0.1:9222/devtools/page/1')).toBe(true);
    expect(isLoopbackWsUrl('ws://0.0.0.0:9222/devtools/page/1')).toBe(false);
    expect(isLoopbackWsUrl('ws://192.168.1.5:9222/devtools/page/1')).toBe(false);
  });
});

describe('qa-library-store', () => {
  it('recovers interrupted runs, keeps analysis read-only on status, and versions promoted scenarios', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-store-'));
    tempDirs.push(root);
    const store = new QaLibraryStore(getQaPaths(root));
    store.saveRun({
      runId: 'run_1',
      planId: 'plan_1',
      taskId: 'ARC-159',
      taskDescription: 'desc',
      mode: 'AUTO_QA',
      workspaceName: 'repo',
      status: 'RUNNING',
      createdAt: new Date().toISOString(),
      currentCaseIndex: 0,
      currentStepIndex: 0,
      cases: [{ caseId: 'c1', title: 'C1', module: 'qa', severity: 'high', status: 'NOT_RUN', steps: [], assertions: [] }]
    });

    expect(store.recoverInterruptedRuns()).toBe(1);
    const recovered = store.getRun('run_1');
    expect(recovered?.status).toBe('INTERRUPTED');
    expect(recovered?.cases[0].status).toBe('INTERRUPTED');

    store.saveAnalysis('run_1', {
      generatedAt: new Date().toISOString(),
      summary: 'note',
      confirmedFacts: ['f1'],
      hypotheses: ['h1'],
      failureGroups: [],
      followUpChecks: []
    });
    expect(store.getRun('run_1')?.status).toBe('INTERRUPTED');

    const draft = store.saveDraftScenario(
      { schemaVersion: 1, planId: 'plan_1', taskId: 'ARC-159', mode: 'AUTO_QA', summary: 's', cases: [] },
      { id: 'c1', title: 'T', module: 'qa', severity: 'low', preconditions: [], timeoutMs: 5000, retryPolicy: 'none', steps: [], assertions: [] }
    );
    expect(draft.status).toBe('draft');
    const p1 = store.promoteScenario(draft.scenarioId);
    expect(p1?.status).toBe('approved');
    expect(p1?.version).toBe(1);
    const p2 = store.promoteScenario(draft.scenarioId);
    expect(p2?.version).toBe(2);
  });

  it('rejects non-testid selectors in QaCdpAdapter and masks secrets in runQaProcess', async () => {
    const { QaCdpAdapter } = await import('./qa-cdp-adapter');
    const { runQaProcess } = await import('./qa-process-runner');
    const adapter = new QaCdpAdapter(os.tmpdir());
    await expect(adapter.waitTestId('div > .btn')).rejects.toThrow('INVALID_SELECTOR');
    await expect(adapter.clickTestId('#id')).rejects.toThrow('INVALID_SELECTOR');

    const res = await runQaProcess({
      executable: process.execPath,
      args: ['-e', 'console.log("token=sk-1234567890abcdef")'],
      cwd: os.tmpdir(),
      timeoutMs: 5_000
    });
    expect(res.exitCode).toBe(0);
    expect(res.stdout).not.toContain('sk-1234567890abcdef');

    const prevOpenAi = process.env.OPENAI_API_KEY;
    const prevArcKey = process.env.ARC_TEST_API_KEY;
    const prevSecret = process.env.MY_SECRET_TOKEN;
    process.env.OPENAI_API_KEY = 'sk-leak-check-openai';
    process.env.ARC_TEST_API_KEY = 'arc-leak-check-key';
    process.env.MY_SECRET_TOKEN = 'secret-leak-check-tok';
    try {
      const envRes = await runQaProcess({
        executable: process.execPath,
        args: ['-e', 'console.log(JSON.stringify({ o: process.env.OPENAI_API_KEY || null, a: process.env.ARC_TEST_API_KEY || null, s: process.env.MY_SECRET_TOKEN || null, nodeOpts: process.env.NODE_OPTIONS || null, nodePath: process.env.NODE_PATH || null, pyPath: process.env.PYTHONPATH || null, eRunNode: process.env.ELECTRON_RUN_AS_NODE || null, custom: process.env.CUSTOM_QA_VAR || null, noColor: process.env.NO_COLOR || null, ci: process.env.CI || null }))'],
        cwd: os.tmpdir(),
        timeoutMs: 5_000,
        env: {
          PATH: process.env.PATH,
          OPENAI_API_KEY: 'bypass-attempt-secret',
          NODE_OPTIONS: '--require=/tmp/evil.js',
          NODE_PATH: '/tmp/evil-modules',
          PYTHONPATH: '/tmp/evil-py',
          ELECTRON_RUN_AS_NODE: '1',
          CUSTOM_QA_VAR: 'should-be-dropped'
        },
        extraEnv: {
          OPENAI_API_KEY: 'must-still-block',
          NODE_OPTIONS: '--inspect',
          NODE_PATH: '/tmp/bad',
          PYTHONPATH: '/tmp/bad-py',
          ELECTRON_RUN_AS_NODE: '1',
          CUSTOM_QA_VAR: 'should-be-dropped-too',
          NO_COLOR: '1'
        }
      });
      expect(envRes.exitCode).toBe(0);
      const parsed = JSON.parse(envRes.stdout.trim());
      expect(parsed).toEqual({
        o: null,
        a: null,
        s: null,
        nodeOpts: null,
        nodePath: null,
        pyPath: null,
        eRunNode: null,
        custom: null,
        noColor: '1',
        ci: '1'
      });
    } finally {
      if (prevOpenAi === undefined) delete process.env.OPENAI_API_KEY; else process.env.OPENAI_API_KEY = prevOpenAi;
      if (prevArcKey === undefined) delete process.env.ARC_TEST_API_KEY; else process.env.ARC_TEST_API_KEY = prevArcKey;
      if (prevSecret === undefined) delete process.env.MY_SECRET_TOKEN; else process.env.MY_SECRET_TOKEN = prevSecret;
    }
  });

  it('excludes modified tracked sensitive files from git diff, git diff --stat, and git status before invoking diff', async () => {
    const { execFileSync } = await import('child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-gitdiff-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'diff-repo' }), 'utf8');
    fs.mkdirSync(path.join(dir, 'src', 'secrets'), { recursive: true });
    fs.writeFileSync(path.join(dir, 'src', 'safe.ts'), 'export const v = 1;\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'src', 'apiKey.ts'), 'export const k = "initial";\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'src', 'secrets', 'cfg.ts'), 'export const c = "initial";\n', 'utf8');

    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'qa@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'QA'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['add', '.'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });

    const sentinel = 'ULTRA_SECRET_SENTINEL_987654';
    fs.writeFileSync(path.join(dir, 'src', 'safe.ts'), 'export const v = 2;\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'src', 'apiKey.ts'), `export const k = "${sentinel}";\n`, 'utf8');
    fs.writeFileSync(path.join(dir, 'src', 'secrets', 'cfg.ts'), `export const c = "${sentinel}_DIR";\n`, 'utf8');

    const ctx = await collectQaWorkspaceContext(dir, 'update safe file');
    expect(ctx.changedFiles).toContain('src/safe.ts');
    expect(ctx.changedFiles?.some((p) => p.includes('apiKey') || p.includes('secrets'))).toBe(false);
    expect(ctx.gitStatus).toContain('src/safe.ts');
    expect(ctx.gitStatus).not.toContain('apiKey');
    expect(ctx.gitStatus).not.toContain('secrets');
    expect(ctx.gitDiffStat).toContain('src/safe.ts');
    expect(ctx.gitDiffStat).not.toContain('apiKey');
    expect(ctx.gitDiffStat).not.toContain('secrets');
    expect(ctx.gitDiff).toContain('export const v = 2;');
    expect(ctx.gitDiff).not.toContain(sentinel);
    expect(ctx.snippets.some((s) => s.content.includes(sentinel))).toBe(false);
  });

  it('prevents :(glob)** git pathspec bypass, blocks sensitive dir variants, and handles spaces/Unicode/special chars', async () => {
    const { execFileSync } = await import('child_process');
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-pathspec-'));
    tempDirs.push(dir);
    fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name: 'pathspec-repo' }), 'utf8');

    const sensitiveDirs = ['privateKeys', 'api-keys', 'secrets-prod', 'credentials-vault', 'tokens_backup'];
    for (const d of sensitiveDirs) {
      fs.mkdirSync(path.join(dir, 'src', d), { recursive: true });
      fs.writeFileSync(path.join(dir, 'src', d, 'config.ts'), 'export const x = "init";\n', 'utf8');
    }
    const unicodeFile = 'src/модуль проверки [v1].ts';
    const globName = ':(glob)**';
    fs.writeFileSync(path.join(dir, unicodeFile), 'export const u = 1;\n', 'utf8');
    fs.writeFileSync(path.join(dir, globName), 'glob-literal-v1\n', 'utf8');

    execFileSync('git', ['init'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'qa@example.com'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'QA'], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['--literal-pathspecs', 'add', '--', 'package.json', unicodeFile, globName, ...sensitiveDirs.map((d) => `src/${d}/config.ts`)], { cwd: dir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: dir, stdio: 'ignore' });

    const sentinel = 'GLOB_BYPASS_SENTINEL_424242';
    for (const d of sensitiveDirs) {
      fs.writeFileSync(path.join(dir, 'src', d, 'config.ts'), `export const x = "${sentinel}_${d}";\n`, 'utf8');
    }
    fs.writeFileSync(path.join(dir, unicodeFile), 'export const u = 2;\n', 'utf8');
    fs.writeFileSync(path.join(dir, globName), 'glob-literal-v2\n', 'utf8');

    const ctx = await collectQaWorkspaceContext(dir, 'проверка модуля');
    expect(ctx.changedFiles).toContain(unicodeFile);
    expect(ctx.changedFiles).toContain(globName);
    expect(ctx.fileList).toContain(unicodeFile);
    expect(ctx.gitStatus).toContain(unicodeFile);
    expect(ctx.gitDiff).toContain('export const u = 2;');
    expect(ctx.gitDiff).toContain('glob-literal-v2');

    for (const d of sensitiveDirs) {
      expect(ctx.changedFiles?.some((p) => p.includes(d))).toBe(false);
      expect(ctx.fileList.some((p) => p.includes(d))).toBe(false);
      expect(ctx.gitStatus).not.toContain(d);
      expect(ctx.gitDiffStat).not.toContain(d);
    }
    expect(ctx.gitDiff).not.toContain(sentinel);
    expect(ctx.snippets.some((s) => s.content.includes(sentinel))).toBe(false);
  });

  it('blocks acronym-to-word CamelCase sensitive directory names without blocking normal directories', async () => {
    const { isAllowedContextPath, isSensitiveDirSegment } = await import('./qa-workspace-context');
    const blockedDirs = ['APIKeys', 'JWTSecrets', 'DBCredentials', 'OAuthTokens', 'SSLKey', 'APIKeyVault'];
    for (const d of blockedDirs) {
      expect(isSensitiveDirSegment(d), `${d} must be flagged sensitive`).toBe(true);
      expect(isAllowedContextPath(`src/${d}/config.ts`, []), `src/${d}/config.ts must be excluded`).toBe(false);
    }

    const allowedDirs = ['security', 'UIControls', 'HTTPSProxy', 'components'];
    for (const d of allowedDirs) {
      expect(isSensitiveDirSegment(d), `${d} must stay allowed`).toBe(false);
      expect(isAllowedContextPath(`src/${d}/index.ts`, []), `src/${d}/index.ts must stay allowed`).toBe(true);
    }
  });
});
