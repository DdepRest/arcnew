# ARC-079 — Decision -> Action -> Executor Lifecycle & Objective Step Planning Audit

- **Status:** Read-Only Architectural Audit & Follow-up Specification (Phase 3 / Workstream E of `ARC-078`)
- **Date:** 2026-12-08
- **Parent Task:** `ARC-078`
- **Protected Zone Notice:** Per `AGENTS.md` Section 3 (`src/main/services/objective/ObjectiveEngine.ts` is a protected component) and `ARC-078` scope locks, no runtime files in `src/main/services/decision/**` or `src/main/services/objective/**` were modified during `ARC-078`. All runtime changes are deferred to `ARC-079`.

---

## 1. Audited Runtime Files (Read-Only Inspection)

| File | Current Responsibility | Audited Lines / Findings |
|---|---|---|
| `src/main/services/decision/DecisionGovernor.ts` | Evaluates `DecisionContext`, runs `DecisionEngine.decide(context)`, logs decisions to SQLite (`decision_logs`), and broadcasts `decision:made` to renderer windows. | Lines `15–166`: Returns a `Decision` object (`type`, `confidence`, `reasoning`, `suggestedAction`, `approvalRequired`, `riskLevel`, `outcome`), but does not track post-decision `Action` dispatch or execution completion state transitions. |
| `src/main/services/decision/DecisionEngine.ts` | Rule-based and heuristic scoring engine producing `Decision` proposals. | Produces `DecisionType` (`SUGGEST`, `WARN`, `ACT`, `ASK_APPROVAL`, `DEFER`, `NOOP`), without an explicit `ActionEnvelope` contract binding a `Decision.id` to an executor lifecycle. |
| `src/main/services/objective/ObjectiveExecutionLoop.ts` | Iterates over planned objective steps, invokes tool executors, and handles retries/failures. | Executes `ObjectiveStep` records directly from `ObjectiveEngine` without a unified `Action` state machine (`PROPOSED -> APPROVED -> DISPATCHED -> EXECUTING -> VERIFYING -> COMPLETED | FAILED | ROLLED_BACK`). |
| `src/main/services/objective/ObjectiveEngine.ts` | High-level objective planning, LLM breakdown parsing, and step scheduling (`Protected Component`). | Lines `752–802`: When the LLM step-breakdown parser extracts zero valid steps (`steps.length === 0`), the fallback branch fabricates a synthetic demo step: `type: 'READ_FILE'`, `target: 'src/renderer/components/reactor/ReactorCore.vue'`, `description: 'Verify core rendering logic'`. |

---

## 2. Finding 1: Gap Between `Decision` Evaluation and `Action` Execution Lifecycle

Currently, `DecisionGovernor.evaluate()` records a static decision row in `decision_logs` (`outcome: 'pending' | 'blocked'`) and updates `outcome` via `recordFeedback(decisionId, outcome, userFeedback)`. However:
1. There is no first-class `Action` entity linking a `Decision` (`decisionId`) to the concrete tool invocation executed by `ObjectiveExecutionLoop` or `ActionService`.
2. If an approved action fails mid-execution or times out, `decision_logs` is not automatically transitioned through `DISPATCHED -> EXECUTING -> FAILED` with structured error telemetry.

### Target Remediation Specification for `ARC-079` (Part A)
- Introduce an explicit `ActionExecutionRecord` (`actionId`, `decisionId`, `objectiveId`, `stepId`, `toolName`, `lifecycleState`, `startedAt`, `finishedAt`, `exitCode`, `errorCode`, `verificationResult`).
- Enforce deterministic lifecycle transitions:
  `PROPOSED -> APPROVED | REJECTED -> DISPATCHED -> EXECUTING -> VERIFYING -> COMPLETED | FAILED | ROLLED_BACK`.
- Wire `ObjectiveExecutionLoop` and `DecisionGovernor` so every autonomous or operator-approved tool execution updates the linked `decision_logs` and `action_executions` records atomically.

---

## 3. Finding 2: Synthetic `ReactorCore.vue` Fallback in `ObjectiveEngine.ts:752–802`

In `src/main/services/objective/ObjectiveEngine.ts` (lines `752–802`), when `parseStepsFromResponse()` returns an empty array:
```ts
if (steps.length === 0) {
  steps.push({
    id: crypto.randomUUID(),
    objectiveId: objective.id,
    title: 'Analyze core architecture',
    description: 'Verify core rendering logic',
    type: 'READ_FILE',
    target: 'src/renderer/components/reactor/ReactorCore.vue',
    status: 'PENDING',
    order: 1
  });
}
```
- **Risk:** If an operator submits an objective whose LLM plan fails to parse (e.g., malformed JSON or empty response from a local GGUF model), `ObjectiveEngine` silently fabricates an unrelated `READ_FILE` step against `src/renderer/components/reactor/ReactorCore.vue`, misleading the operator into thinking the objective is analyzing the 3D Reactor.

### Target Remediation Specification for `ARC-079` (Part B)
- When explicit authorization to modify `src/main/services/objective/ObjectiveEngine.ts` is granted under `ARC-079`:
  1. Remove the synthetic `READ_FILE` fallback targeting `src/renderer/components/reactor/ReactorCore.vue`.
  2. Fail closed when `steps.length === 0`: transition the objective to `status: 'FAILED'` (or `'NEEDS_CLARIFICATION'`) with structured error code `OBJECTIVE_PLAN_PARSE_EMPTY` and surface the raw planning diagnostic to the operator UI.
  3. Add unit tests verifying that malformed or empty LLM planning responses never generate synthetic `READ_FILE` steps.
