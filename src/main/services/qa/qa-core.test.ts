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
});
