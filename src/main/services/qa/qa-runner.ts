import * as crypto from 'crypto';
import { evaluateQaCaseStatus } from '../../../shared/qa/qa-assertion';
import { QA_COMMAND_ACTIONS, QA_NON_IDEMPOTENT_ACTIONS, type QaTestPlanV1, type QaTestStep } from '../../../shared/qa/qa-plan.schema';
import type { QaCaseResult, QaRunRecord, QaStatus, QaStepEvidence } from '../../../shared/qa/qa.types';
import { evaluateQaCaseAssertions, type QaUiProbeSnapshot } from './qa-assertion.evaluator';
import { resolveQaCommand } from './qa-command-registry';
import type { QaLibraryStore } from './qa-library-store';
import { runQaProcess } from './qa-process-runner';
import type { QaTargetManager } from './qa-target-manager';
import type { Arc160GateBinding } from '../../../shared/qa/qa-acceptance-control';

const COMMAND_SET = new Set<string>(QA_COMMAND_ACTIONS);

export interface QaRunnerDependencies {
  store: QaLibraryStore;
  targetManager: QaTargetManager;
  onRunUpdated?: (run: QaRunRecord) => void;
  onRunCompleted?: (run: QaRunRecord) => void;
  onLog?: (message: string) => void;
  processRunner?: typeof runQaProcess;
  hostInstanceId?: string | null;
  acceptanceGateBinding?: Arc160GateBinding;
}

function aggregateRunStatus(cases: readonly QaCaseResult[], interrupted: boolean): QaStatus {
  if (cases.length === 0) return interrupted ? 'INTERRUPTED' : 'NOT_RUN';
  if (cases.some((c) => c.status === 'FAIL')) return 'FAIL';
  if (interrupted || cases.some((c) => c.status === 'INTERRUPTED')) return 'INTERRUPTED';
  if (cases.some((c) => c.status === 'BLOCKED')) return 'BLOCKED';
  if (cases.some((c) => c.status === 'NOT_RUN')) return 'NOT_RUN';
  return 'PASS';
}

export class QaRunner {
  private activeRunId: string | null = null;
  private activeAbort: AbortController | null = null;

  constructor(private readonly deps: QaRunnerDependencies) {}

  public getActiveRunId(): string | null {
    return this.activeRunId;
  }

  public cancel(runId?: string): boolean {
    if (!this.activeRunId) return false;
    if (runId && runId !== this.activeRunId) return false;
    this.activeAbort?.abort();
    return true;
  }

  public startRun(plan: QaTestPlanV1, workspaceDir: string, workspaceName: string, taskDescription: string): { ok: true; run: QaRunRecord } | { ok: false; error: string } {
    if (this.activeRunId) return { ok: false, error: 'RUN_ACTIVE' };

    const runId = `run_${Date.now().toString(36)}_${crypto.randomBytes(4).toString('hex')}`;
    const now = new Date().toISOString();
    const run: QaRunRecord = {
      runId,
      planId: plan.planId,
      taskId: plan.taskId,
      taskDescription,
      mode: plan.mode,
      workspaceName,
      status: 'RUNNING',
      createdAt: now,
      startedAt: now,
      currentCaseIndex: 0,
      currentStepIndex: 0,
      cases: plan.cases.map((c) => ({
        caseId: c.id,
        title: c.title,
        module: c.module,
        severity: c.severity,
        status: 'NOT_RUN',
        steps: [],
        assertions: []
      }))
    };

    this.deps.store.savePlan(plan);
    this.deps.store.saveRun(run);
    this.activeRunId = runId;
    const abortController = new AbortController();
    this.activeAbort = abortController;
    this.deps.onRunUpdated?.(run);

    void this.executePlan(run, plan, workspaceDir, abortController.signal);
    return { ok: true, run };
  }

  private async executeStep(
    run: QaRunRecord,
    step: QaTestStep,
    workspaceDir: string,
    evidenceDir: string,
    signal: AbortSignal,
    probes: Map<string, QaUiProbeSnapshot>
  ): Promise<QaStepEvidence> {
    const startedMs = Date.now();
    const startedAt = new Date(startedMs).toISOString();
    const timeoutMs = step.timeoutMs ?? 45_000;

    if (signal.aborted) {
      return {
        stepId: step.id,
        action: step.action,
        status: 'INTERRUPTED',
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: 0,
        error: 'RUN_CANCELED'
      };
    }

    if (COMMAND_SET.has(step.action)) {
      const resolved = resolveQaCommand(step, workspaceDir);
      if (!resolved.ok) {
        const fail = resolved as { ok: false; status: 'BLOCKED' | 'FAIL'; reason: string };
        return {
          stepId: step.id,
          action: step.action,
          status: fail.status,
          startedAt,
          finishedAt: new Date().toISOString(),
          durationMs: Date.now() - startedMs,
          error: fail.reason
        };
      }
      const procFn = this.deps.processRunner ?? runQaProcess;
      const res = await procFn({
        executable: resolved.command.executable,
        args: resolved.command.args,
        cwd: resolved.command.cwd,
        timeoutMs,
        signal
      });
      const finishedAt = new Date().toISOString();
      if (res.aborted) {
        return { stepId: step.id, action: step.action, status: 'INTERRUPTED', startedAt, finishedAt, durationMs: res.durationMs, stdoutSnippet: res.stdout, stderrSnippet: res.stderr, outputTruncated: res.outputTruncated, error: 'RUN_CANCELED' };
      }
      if (res.spawnErrorCode === 'ENOENT') {
        return { stepId: step.id, action: step.action, status: 'BLOCKED', startedAt, finishedAt, durationMs: res.durationMs, error: `Executable not found: ${resolved.command.executable}` };
      }
      if (res.timedOut) {
        return { stepId: step.id, action: step.action, status: 'FAIL', startedAt, finishedAt, durationMs: res.durationMs, exitCode: res.exitCode, stdoutSnippet: res.stdout, stderrSnippet: res.stderr, outputTruncated: res.outputTruncated, error: 'STEP_TIMEOUT' };
      }
      return {
        stepId: step.id,
        action: step.action,
        status: res.exitCode === 0 ? 'PASS' : 'FAIL',
        startedAt,
        finishedAt,
        durationMs: res.durationMs,
        exitCode: res.exitCode,
        stdoutSnippet: res.stdout,
        stderrSnippet: res.stderr,
        outputTruncated: res.outputTruncated,
        ...(res.spawnErrorMessage ? { error: res.spawnErrorMessage } : {})
      };
    }

    // Target lifecycle & CDP UI actions
    const recordProbe = (selector: string | undefined, probe: QaUiProbeSnapshot | undefined) => {
      if (selector && probe) {
        probes.set(`${step.id}:${selector}`, probe);
        probes.set(selector, probe);
      }
    };

    try {
      if (step.action === 'target.start') {
        const res = await this.deps.targetManager.start(run.runId);
        return { stepId: step.id, action: step.action, status: res.ok ? 'PASS' : 'BLOCKED', startedAt, finishedAt: new Date().toISOString(), durationMs: Date.now() - startedMs, resultCode: res.ok ? 'TARGET_STARTED' : 'TARGET_START_FAILED', ...(res.ok ? {} : { error: (res as { ok: false; error: string }).error }) };
      }
      if (step.action === 'target.restart') {
        const res = await this.deps.targetManager.restart(run.runId);
        return { stepId: step.id, action: step.action, status: res.ok ? 'PASS' : 'BLOCKED', startedAt, finishedAt: new Date().toISOString(), durationMs: Date.now() - startedMs, resultCode: res.ok ? 'TARGET_RESTARTED' : 'TARGET_RESTART_FAILED', ...(res.ok ? {} : { error: (res as { ok: false; error: string }).error }) };
      }
      if (step.action === 'target.stop') {
        await this.deps.targetManager.stop();
        return { stepId: step.id, action: step.action, status: 'PASS', startedAt, finishedAt: new Date().toISOString(), durationMs: Date.now() - startedMs, resultCode: 'TARGET_STOPPED' };
      }

      const active = this.deps.targetManager.getActiveTarget();
      if (!active) {
        return { stepId: step.id, action: step.action, status: 'BLOCKED', startedAt, finishedAt: new Date().toISOString(), durationMs: Date.now() - startedMs, resultCode: 'TARGET_NOT_STARTED', error: 'QA Target is not running' };
      }

      let uiRes;
      if (step.action === 'ui.wait_ready') uiRes = await active.adapter.waitReady(timeoutMs);
      else if (step.action === 'ui.wait_testid') uiRes = await active.adapter.waitTestId(step.selector!, timeoutMs);
      else if (step.action === 'ui.click_testid') uiRes = await active.adapter.clickTestId(step.selector!, timeoutMs);
      else if (step.action === 'ui.fill_testid') uiRes = await active.adapter.fillTestId(step.selector!, step.value ?? '', timeoutMs);
      else if (step.action === 'ui.assert_visible') uiRes = await active.adapter.assertVisible(step.selector!, timeoutMs);
      else if (step.action === 'ui.assert_text') uiRes = await active.adapter.assertText(step.selector!, step.value ?? '', step.matchMode ?? 'contains', timeoutMs);
      else if (step.action === 'ui.screenshot') uiRes = await active.adapter.captureScreenshot(evidenceDir, step.artifactName);
      else return { stepId: step.id, action: step.action, status: 'BLOCKED', startedAt, finishedAt: new Date().toISOString(), durationMs: Date.now() - startedMs, error: `Unsupported action ${step.action}` };

      recordProbe(step.selector, uiRes.probe);
      return {
        stepId: step.id,
        action: step.action,
        status: uiRes.ok ? 'PASS' : 'FAIL',
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - startedMs,
        resultCode: uiRes.resultCode,
        ...(uiRes.screenshotRelPath ? { screenshotRelPath: uiRes.screenshotRelPath } : {}),
        ...(uiRes.error ? { error: uiRes.error } : {})
      };
    } catch (err) {
      return {
        stepId: step.id,
        action: step.action,
        status: 'FAIL',
        startedAt,
        finishedAt: new Date().toISOString(),
        durationMs: Date.now() - startedMs,
        error: err instanceof Error ? err.message : 'UI_STEP_ERROR'
      };
    }
  }

  private async executePlan(run: QaRunRecord, plan: QaTestPlanV1, workspaceDir: string, signal: AbortSignal): Promise<void> {
    const evidenceDir = this.deps.store.getRunEvidenceDir(run.runId);
    let stoppedByCritical = false;

    try {
      for (let ci = 0; ci < plan.cases.length; ci++) {
        const testCase = plan.cases[ci];
        const caseResult = run.cases[ci];
        if (signal.aborted || stoppedByCritical) {
          caseResult.status = signal.aborted ? 'INTERRUPTED' : 'NOT_RUN';
          continue;
        }

        run.currentCaseIndex = ci;
        caseResult.startedAt = new Date().toISOString();
        const stepEvidenceMap = new Map<string, QaStepEvidence>();
        const uiProbes = new Map<string, QaUiProbeSnapshot>();
        const allowRetry = testCase.retryPolicy === 'once_idempotent_only';

        for (let si = 0; si < testCase.steps.length; si++) {
          const step = testCase.steps[si];
          run.currentStepIndex = si;
          this.deps.store.saveRun(run);

          let ev = await this.executeStep(run, step, workspaceDir, evidenceDir, signal, uiProbes);
          if (ev.status === 'FAIL' && allowRetry && !QA_NON_IDEMPOTENT_ACTIONS.has(step.action) && !signal.aborted) {
            this.deps.onLog?.(`Повтор идемпотентного шага ${step.id} (${step.action})`);
            ev = await this.executeStep(run, step, workspaceDir, evidenceDir, signal, uiProbes);
          }

          caseResult.steps.push(ev);
          stepEvidenceMap.set(step.id, ev);
          this.deps.store.saveRun(run);
          this.deps.onRunUpdated?.(run);

          if (typeof __ARC_QA_ACCEPTANCE__ !== 'undefined' && __ARC_QA_ACCEPTANCE__ && step.action === 'target.start' && ev.status === 'PASS') {
            const activeTarget = this.deps.targetManager.getActiveTarget();
            if (activeTarget) {
              const { readGateBindingFromEnv, waitAtAcceptanceGate } = await import('./acceptance/acceptance-gate');
              const binding = this.deps.acceptanceGateBinding ?? readGateBindingFromEnv() ?? undefined;
              if (binding) {
                const gateRes = await waitAtAcceptanceGate({
                  runId: run.runId,
                  stepId: step.id,
                  hostInstanceId: this.deps.hostInstanceId ?? null,
                  targetPid: activeTarget.pid,
                  targetUserDataDir: activeTarget.userDataDir,
                  runStatus: run.status,
                  signal,
                  bindingOverride: binding
                });
                if (!gateRes.ok) {
                  const gateErr = 'error' in gateRes ? gateRes.error : 'GATE_ERROR';
                  this.deps.onLog?.(`Acceptance gate ${gateRes.status}: ${gateErr}`);
                  if (gateRes.status === 'ABORTED') break;
                }
              }
            }
          }

          if (ev.status === 'INTERRUPTED') break;
          if (ev.status === 'FAIL' && step.critical) {
            stoppedByCritical = true;
            break;
          }
        }

        const assertionResults = evaluateQaCaseAssertions(testCase.assertions, {
          evidenceDir,
          stepEvidenceById: stepEvidenceMap,
          uiProbes
        });
        caseResult.assertions = assertionResults;
        caseResult.status = evaluateQaCaseStatus(testCase.assertions, assertionResults, {
          interrupted: signal.aborted,
          stepStatuses: caseResult.steps.map((s) => s.status),
          expectedStepCount: testCase.steps.length
        });
        caseResult.finishedAt = new Date().toISOString();
        caseResult.durationMs = caseResult.startedAt ? Date.now() - Date.parse(caseResult.startedAt) : 0;

        // Automatically preserve every passing case as a draft regression scenario (never auto-approved).
        if (caseResult.status === 'PASS') {
          this.deps.store.saveDraftScenario(plan, testCase);
        }

        this.deps.store.saveRun(run);
        this.deps.onRunUpdated?.(run);
      }
    } finally {
      await this.deps.targetManager.stop();
      run.status = aggregateRunStatus(run.cases, signal.aborted);
      run.finishedAt = new Date().toISOString();
      if (signal.aborted) run.error = 'RUN_CANCELED';
      this.deps.store.saveRun(run);
      this.activeRunId = null;
      this.activeAbort = null;
      this.deps.onRunUpdated?.(run);
      this.deps.onRunCompleted?.(run);
    }
  }
}
