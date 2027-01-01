import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, describe, expect, it } from 'vitest';
import { parseArcStartupMode } from './startup-mode';
import { validateStrictTargetIsolation } from '../services/qa/qa-paths.util';

const tempDirs: string[] = [];

afterEach(() => {
  while (tempDirs.length) {
    const d = tempDirs.pop()!;
    fs.rmSync(d, { recursive: true, force: true });
  }
});

describe('startup-mode parser', () => {
  it('parses normal, qa-host, and qa-target modes', () => {
    expect(parseArcStartupMode(['electron', 'index.js'])).toEqual({ ok: true, mode: { kind: 'normal' } });
    expect(parseArcStartupMode(['electron', 'index.js', '--arc-qa-host', '--arc-qa-root=/tmp/arc-qa'])).toEqual({
      ok: true,
      mode: { kind: 'qa-host', qaRootOverride: '/tmp/arc-qa' }
    });
    const target = parseArcStartupMode([
      'electron',
      '--arc-qa-target',
      '--arc-qa-run-id=run_123',
      '--arc-qa-profile=/tmp/arc-qa/targets/run_123/userData',
      '--arc-qa-root=/tmp/arc-qa'
    ]);
    expect(target.ok).toBe(true);
    if (target.ok && target.mode.kind === 'qa-target') {
      expect(target.mode.runId).toBe('run_123');
    }
  });

  it('rejects conflicting, malformed, and orphan QA flags', () => {
    expect(parseArcStartupMode(['electron', '--arc-qa-host', '--arc-qa-target']).ok).toBe(false);
    expect(parseArcStartupMode(['electron', '--arc-qa-target', '--arc-qa-run-id=bad/id']).ok).toBe(false);
    expect(parseArcStartupMode(['electron', '--arc-qa-run-id=run_123']).ok).toBe(false);
  });
});

describe('validateStrictTargetIsolation', () => {
  it('rejects profile overlapping main data or host dirs and accepts isolated run target dir', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-qa-iso-'));
    tempDirs.push(root);
    const qaRoot = path.join(root, 'qa');
    const mainData = path.join(root, 'main-data');
    const goodProfile = path.join(qaRoot, 'targets', 'run_1', 'userData');
    fs.mkdirSync(goodProfile, { recursive: true });
    fs.mkdirSync(mainData, { recursive: true });

    expect(validateStrictTargetIsolation({ runId: 'run_1', profileDir: goodProfile, qaRoot, mainDataDir: mainData }).ok).toBe(true);
    expect(validateStrictTargetIsolation({ runId: 'run_1', profileDir: mainData, qaRoot, mainDataDir: mainData }).ok).toBe(false);
    expect(validateStrictTargetIsolation({ runId: 'run_1', profileDir: path.join(qaRoot, 'host', 'userData'), qaRoot, mainDataDir: mainData }).ok).toBe(false);
  });
});
