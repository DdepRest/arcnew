import * as fs from 'fs';
import * as path from 'path';
import type { QaAssertion } from '../../../shared/qa/qa-assertion';
import type { QaAssertionResult, QaStepEvidence } from '../../../shared/qa/qa.types';

export interface QaUiProbeSnapshot {
  visible?: boolean;
  text?: string | null;
  value?: string | null;
  available: boolean;
  reason?: string;
}

export interface QaAssertionEvaluationContext {
  evidenceDir: string;
  stepEvidenceById: ReadonlyMap<string, QaStepEvidence>;
  uiProbes?: ReadonlyMap<string, QaUiProbeSnapshot>;
}

function isInsideDir(candidate: string, baseDir: string): boolean {
  const rel = path.relative(path.resolve(baseDir), path.resolve(candidate));
  return rel !== '' && !rel.startsWith('..') && !path.isAbsolute(rel);
}

function safeResolveEvidencePath(evidenceDir: string, relativePath: string): string | null {
  if (!relativePath || relativePath.includes('\0') || relativePath.includes('\\') || path.isAbsolute(relativePath)) {
    return null;
  }
  const base = path.resolve(evidenceDir);
  const resolved = path.resolve(base, relativePath);
  if (!isInsideDir(resolved, base)) return null;
  return resolved;
}

export function evaluateQaAssertion(
  assertion: QaAssertion,
  ctx: QaAssertionEvaluationContext
): QaAssertionResult {
  const step = ctx.stepEvidenceById.get(assertion.stepId);
  if (!step) {
    return {
      assertionId: assertion.id,
      type: assertion.type,
      stepId: assertion.stepId,
      required: assertion.required,
      expected: assertion.expected,
      actual: null,
      status: 'NOT_RUN',
      reason: `Step "${assertion.stepId}" did not execute`
    };
  }

  if (step.status === 'INTERRUPTED') {
    return {
      assertionId: assertion.id,
      type: assertion.type,
      stepId: assertion.stepId,
      required: assertion.required,
      expected: assertion.expected,
      actual: null,
      status: 'INTERRUPTED',
      reason: step.error ?? 'Step was interrupted'
    };
  }

  switch (assertion.type) {
    case 'process.exitCode': {
      if (step.status === 'BLOCKED' && (step.exitCode === undefined || step.exitCode === null)) {
        return {
          assertionId: assertion.id,
          type: assertion.type,
          stepId: assertion.stepId,
          required: assertion.required,
          expected: assertion.expected,
          actual: null,
          status: 'BLOCKED',
          reason: step.error ?? 'Command unavailable or blocked'
        };
      }
      if (step.exitCode === undefined || step.exitCode === null) {
        return {
          assertionId: assertion.id,
          type: assertion.type,
          stepId: assertion.stepId,
          required: assertion.required,
          expected: assertion.expected,
          actual: null,
          status: 'FAIL',
          reason: 'No process exitCode recorded'
        };
      }
      const pass = step.exitCode === assertion.expected;
      return {
        assertionId: assertion.id,
        type: assertion.type,
        stepId: assertion.stepId,
        required: assertion.required,
        expected: assertion.expected,
        actual: step.exitCode,
        status: pass ? 'PASS' : 'FAIL',
        ...(pass ? {} : { reason: `Expected exitCode ${assertion.expected}, got ${step.exitCode}` })
      };
    }

    case 'tool.resultCode': {
      if (step.status === 'BLOCKED' && (step.resultCode === undefined || step.resultCode === null)) {
        return {
          assertionId: assertion.id,
          type: assertion.type,
          stepId: assertion.stepId,
          required: assertion.required,
          expected: assertion.expected,
          actual: null,
          status: 'BLOCKED',
          reason: step.error ?? 'Tool action blocked'
        };
      }
      if (step.resultCode === undefined || step.resultCode === null) {
        return {
          assertionId: assertion.id,
          type: assertion.type,
          stepId: assertion.stepId,
          required: assertion.required,
          expected: assertion.expected,
          actual: null,
          status: 'FAIL',
          reason: 'No resultCode recorded'
        };
      }
      const pass = String(step.resultCode) === String(assertion.expected);
      return {
        assertionId: assertion.id,
        type: assertion.type,
        stepId: assertion.stepId,
        required: assertion.required,
        expected: assertion.expected,
        actual: step.resultCode,
        status: pass ? 'PASS' : 'FAIL',
        ...(pass ? {} : { reason: `Expected resultCode "${assertion.expected}", got "${step.resultCode}"` })
      };
    }

    case 'artifact.exists': {
      const target = safeResolveEvidencePath(ctx.evidenceDir, assertion.relativePath);
      if (!target) {
        return {
          assertionId: assertion.id,
          type: assertion.type,
          stepId: assertion.stepId,
          required: assertion.required,
          expected: true,
          actual: false,
          status: 'FAIL',
          reason: 'Artifact path escapes run evidence directory'
        };
      }
      try {
        const realBase = fs.realpathSync(ctx.evidenceDir);
        const stat = fs.lstatSync(target);
        if (stat.isSymbolicLink() || !stat.isFile()) {
          return {
            assertionId: assertion.id,
            type: assertion.type,
            stepId: assertion.stepId,
            required: assertion.required,
            expected: true,
            actual: false,
            status: 'FAIL',
            reason: 'Artifact is not a regular file'
          };
        }
        const realTarget = fs.realpathSync(target);
        if (!isInsideDir(realTarget, realBase)) {
          return {
            assertionId: assertion.id,
            type: assertion.type,
            stepId: assertion.stepId,
            required: assertion.required,
            expected: true,
            actual: false,
            status: 'FAIL',
            reason: 'Artifact realpath escapes evidence directory'
          };
        }
        const minBytes = assertion.minBytes ?? 1;
        const pass = stat.size >= minBytes;
        return {
          assertionId: assertion.id,
          type: assertion.type,
          stepId: assertion.stepId,
          required: assertion.required,
          expected: true,
          actual: pass,
          status: pass ? 'PASS' : 'FAIL',
          ...(pass ? {} : { reason: `Artifact size ${stat.size} < minBytes ${minBytes}` })
        };
      } catch {
        return {
          assertionId: assertion.id,
          type: assertion.type,
          stepId: assertion.stepId,
          required: assertion.required,
          expected: true,
          actual: false,
          status: step.status === 'BLOCKED' ? 'BLOCKED' : 'FAIL',
          reason: step.status === 'BLOCKED' ? (step.error ?? 'Artifact step blocked') : 'Artifact file not found'
        };
      }
    }

    case 'ui.elementVisible':
    case 'ui.textEquals':
    case 'ui.textContains':
    case 'ui.elementValue': {
      const probeKey = `${assertion.stepId}:${assertion.selector}`;
      const probe = ctx.uiProbes?.get(probeKey) ?? ctx.uiProbes?.get(assertion.selector);
      if (!probe || !probe.available) {
        return {
          assertionId: assertion.id,
          type: assertion.type,
          stepId: assertion.stepId,
          required: assertion.required,
          expected: assertion.expected,
          actual: null,
          status: step.status === 'FAIL' ? 'FAIL' : 'BLOCKED',
          reason: probe?.reason ?? step.error ?? 'UI probe unavailable'
        };
      }
      if (assertion.type === 'ui.elementVisible') {
        const actual = Boolean(probe.visible);
        const pass = actual === assertion.expected;
        return {
          assertionId: assertion.id,
          type: assertion.type,
          stepId: assertion.stepId,
          required: assertion.required,
          expected: assertion.expected,
          actual,
          status: pass ? 'PASS' : 'FAIL',
          ...(pass ? {} : { reason: `Visibility expected ${assertion.expected}, got ${actual}` })
        };
      }
      if (assertion.type === 'ui.elementValue') {
        const actual = probe.value ?? '';
        const pass = actual === assertion.expected;
        return {
          assertionId: assertion.id,
          type: assertion.type,
          stepId: assertion.stepId,
          required: assertion.required,
          expected: assertion.expected,
          actual,
          status: pass ? 'PASS' : 'FAIL',
          ...(pass ? {} : { reason: `Element value mismatch for "${assertion.selector}"` })
        };
      }
      const rawActual = probe.text ?? '';
      if (assertion.type === 'ui.textEquals') {
        const actual = assertion.trim === false ? rawActual : rawActual.trim();
        const expected = assertion.trim === false ? assertion.expected : assertion.expected.trim();
        const pass = actual === expected;
        return {
          assertionId: assertion.id,
          type: assertion.type,
          stepId: assertion.stepId,
          required: assertion.required,
          expected: assertion.expected,
          actual,
          status: pass ? 'PASS' : 'FAIL',
          ...(pass ? {} : { reason: `Text mismatch for "${assertion.selector}"` })
        };
      }
      const cs = assertion.caseSensitive !== false;
      const pass = cs
        ? rawActual.includes(assertion.expected)
        : rawActual.toLowerCase().includes(assertion.expected.toLowerCase());
      return {
        assertionId: assertion.id,
        type: assertion.type,
        stepId: assertion.stepId,
        required: assertion.required,
        expected: assertion.expected,
        actual: rawActual,
        status: pass ? 'PASS' : 'FAIL',
        ...(pass ? {} : { reason: `Text does not contain expected substring for "${assertion.selector}"` })
      };
    }
  }
}

export function evaluateQaCaseAssertions(
  assertions: readonly QaAssertion[],
  ctx: QaAssertionEvaluationContext
): QaAssertionResult[] {
  return assertions.map((a) => evaluateQaAssertion(a, ctx));
}
