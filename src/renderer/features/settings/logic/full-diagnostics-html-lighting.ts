import { escapeHtml } from '../../../../shared/diagnostics/unified-gpu-report-html';
import type { FullDiagnosticsSuiteReport } from '../composables/useFullDiagnosticsSuite';
import type { LightingVariantScreeningResult } from './lighting-isolation.types';
import {
  THRESHOLD_FORMULA_TEXT,
  asArray,
  buildScreeningNotesParts,
  classifyLightingScreeningVerdict,
  computeLightingStage2Counters,
  formatDeltaWithPercent,
  formatDriftPercent,
  formatLightingRoleLabel,
  formatMetric,
  formatNullableBoolean,
  formatReasonsList,
  getNormalizedLightingCollections,
  resolveBaselineNoiseMeta,
} from './lighting-isolation-presentation';

export interface HtmlLightingSectionHelpers {
  badge: (text: string, status?: string) => string;
  fmtNum: (val: number | null | undefined, suffix?: string, digits?: number) => string;
  renderRestorationTable: (
    steps: ReadonlyArray<{ stepId: string; titleRu: string; status: string; detail: string; errors: string[] }> | undefined,
    errors: readonly string[] | undefined
  ) => string;
}

function verdictBadgeStatus(verdict: string): string {
  if (verdict === 'candidate') return 'PASS';
  if (verdict === 'unreliable' || verdict === 'aborted') return 'FAIL';
  if (
    verdict === 'below_threshold' ||
    verdict === 'not_selected' ||
    verdict === 'non_positive_delta' ||
    verdict === 'reliability_unknown' ||
    verdict === 'no_delta_data' ||
    verdict === 'verdict_data_missing' ||
    verdict === 'no_threshold_data' ||
    verdict === 'role_unknown'
  ) {
    return 'WARN';
  }
  return 'SKIPPED';
}

function renderScreeningRow(
  row: Partial<LightingVariantScreeningResult>,
  steps: readonly unknown[],
  badge: HtmlLightingSectionHelpers['badge']
): string {
  const variantId = typeof row.lightingVariantId === 'string' && row.lightingVariantId.length > 0
    ? row.lightingVariantId
    : '—';
  const label = typeof row.label === 'string' && row.label.length > 0 ? row.label : '—';
  const roleLabel = formatLightingRoleLabel(row.role);
  const lightType = typeof row.lightType === 'string' && row.lightType.length > 0 ? row.lightType : '—';
  const lightCount = typeof row.lightCount === 'number' && Number.isFinite(row.lightCount) ? String(row.lightCount) : '—';
  const status = typeof row.status === 'string' && row.status.length > 0 ? row.status : '—';
  const verdict = classifyLightingScreeningVerdict(row);
  const noiseMeta = resolveBaselineNoiseMeta(steps, row.baselinePreStepId, row.baselinePostStepId);
  const notesHtml = buildScreeningNotesParts(row, noiseMeta)
    .map((part) => escapeHtml(part))
    .join('<br>');

  return `<tr data-variant-id="${escapeHtml(variantId)}">
    <td><code>${escapeHtml(variantId)}</code></td>
    <td>${escapeHtml(label)}<br><span class="muted">${escapeHtml(roleLabel)}</span></td>
    <td><code>${escapeHtml(lightType)} (${escapeHtml(lightCount)})</code></td>
    <td>${badge(status)}</td>
    <td>${escapeHtml(formatMetric(row.pairedBaselineP50Ms, 'ms'))}</td>
    <td>${escapeHtml(formatMetric(row.variantP50Ms, 'ms'))}</td>
    <td>${escapeHtml(formatDeltaWithPercent(row.deltaMedianMs, row.deltaPercent))}</td>
    <td>${escapeHtml(formatMetric(row.noiseFloorMs, 'ms'))}<br><span class="muted">spread: ${escapeHtml(formatMetric(row.pairSpreadMs, 'ms'))}</span></td>
    <td>${escapeHtml(formatMetric(row.significanceThresholdMs, 'ms'))}</td>
    <td>${escapeHtml(formatDriftPercent(row.baselineDriftRatio))}</td>
    <td>${badge(verdict, verdictBadgeStatus(verdict))}</td>
    <td><span class="muted">${notesHtml}</span></td>
  </tr>`;
}

export function renderLightingIsolationSection(
  report: FullDiagnosticsSuiteReport,
  helpers: HtmlLightingSectionHelpers
): string {
  const { badge, fmtNum, renderRestorationTable } = helpers;
  const stage = report.stages.lightingIsolation;
  const rep = stage.report;
  const head = `<h2>3. ARC-107 · Изоляция групп освещения (L1–L10) ${badge(stage.status)}</h2>`;
  if (!rep) {
    return `${head}<div class="empty-note">${escapeHtml(stage.error || 'Этап не выполнялся.')}</div>`;
  }

  const col = getNormalizedLightingCollections(rep);
  const counters = computeLightingStage2Counters(rep);
  const inv = rep.inventorySummary;
  const rect = inv?.groups?.trenchRectLights;
  const invLine = inv
    ? `Инвентарь: <strong>${escapeHtml(inv.totalLightsExpected)}</strong> (${escapeHtml(inv.studioLightCount)} studio + ${escapeHtml(inv.dynamicLightCount)} dynamic)${rect ? ` · trenchRectLights: <code>${escapeHtml(rect.enabledCount)}/${escapeHtml(rect.totalCount)}</code>` : ''}`
    : 'Инвентарь недоступен';
  const b0 = col.steps.find((s) => s?.stepId === 'B0');
  const b0Line = b0
    ? ` · B0: <code>${escapeHtml(fmtNum(b0.p50FrameMs, 'ms'))} / ${escapeHtml(fmtNum(b0.fpsMedian, 'fps'))}</code>`
    : '';

  const stage2IdsText = counters.stage2VariantIds.length > 0
    ? counters.stage2VariantIds.map((id) => escapeHtml(id)).join(', ')
    : '—';
  const countersHtml = `<div class="meta-line">Прошли скрининг (<code>performance_ofat</code>): <strong>${escapeHtml(counters.screeningPassedCount)}</strong> · Получили результат Stage 2: <strong>${escapeHtml(counters.stage2ResultCount)}</strong> (${stage2IdsText}) · Подтверждены: <strong>${escapeHtml(counters.confirmedCount)}</strong> · Лимит отбора Stage 2: <code>${escapeHtml(counters.maxCandidates)}</code></div>`;
  const ruleHtml = `<div class="meta-line">Правило значимости: <code>${escapeHtml(THRESHOLD_FORMULA_TEXT)}</code>; требуются <code>measurementReliable === true</code>, положительное ускорение выше порога и обратное подтверждение Stage 2 (только для <code>performance_ofat</code>; до ${escapeHtml(counters.maxCandidates)} кандидатов).</div>`;

  const allScreeningRows = [
    ...col.screeningResults,
    ...col.radiometricControlResults,
    ...(col.coupledControlResult ? [col.coupledControlResult] : []),
  ];
  const screeningBody = allScreeningRows
    .map((row) => renderScreeningRow(row, col.steps, badge))
    .join('\n');
  const screeningTable = screeningBody
    ? `<table><thead><tr><th>ID</th><th>Group / Role</th><th>Type</th><th>Status</th><th>Base P50</th><th>Variant P50</th><th>Delta ms (%)</th><th>Noise / Spread</th><th>Threshold</th><th>Drift (%)</th><th>Verdict</th><th>Notes / Reasons</th></tr></thead><tbody>${screeningBody}</tbody></table>`
    : '<div class="empty-note">Нет строк скрининга освещения.</div>';

  const stage2Body = col.confirmatoryResults
    .map((c) => {
      const id = typeof c.lightingVariantId === 'string' && c.lightingVariantId.length > 0
        ? c.lightingVariantId
        : '—';
      const label = typeof c.label === 'string' && c.label.length > 0 ? c.label : '—';
      const order = typeof c.reverseOrderIndex === 'number' && Number.isFinite(c.reverseOrderIndex)
        ? `#${c.reverseOrderIndex}`
        : '—';
      const confirmed = c.effectConfirmed === true;
      const reliableText = formatNullableBoolean(c.measurementReliable);
      const confirmationReason = typeof c.confirmationReason === 'string' && c.confirmationReason.length > 0
        ? c.confirmationReason
        : '—';
      const unreliableText = formatReasonsList(c.unreliableReasons);
      return `<tr data-confirmatory-id="${escapeHtml(id)}">
        <td><code>${escapeHtml(id)}</code><br><span class="muted">${escapeHtml(label)}</span></td>
        <td>${escapeHtml(order)}</td>
        <td>${escapeHtml(formatDeltaWithPercent(c.screeningDeltaMedianMs, c.screeningDeltaPercent))}</td>
        <td>${escapeHtml(formatMetric(c.confirmatoryPairedBaselineP50Ms, 'ms'))} / ${escapeHtml(formatMetric(c.confirmatoryVariantP50Ms, 'ms'))}</td>
        <td>${escapeHtml(formatDeltaWithPercent(c.confirmatoryDeltaMedianMs, c.confirmatoryDeltaPercent))}</td>
        <td>${escapeHtml(formatMetric(c.confirmatoryNoiseFloorMs, 'ms'))}<br><span class="muted">thr: ${escapeHtml(formatMetric(c.confirmatorySignificanceThresholdMs, 'ms'))}</span></td>
        <td>${escapeHtml(formatDriftPercent(c.confirmatoryBaselineDriftRatio))}</td>
        <td>${badge(confirmed ? 'CONFIRMED' : 'NOT_CONFIRMED', confirmed ? 'PASS' : 'WARN')}<br><span class="muted">reliable: ${escapeHtml(reliableText)}</span></td>
        <td>${escapeHtml(confirmationReason)}<br><span class="muted">unreliableReasons: ${escapeHtml(unreliableText)}</span></td>
      </tr>`;
    })
    .join('\n');
  const stage2Html = stage2Body
    ? `<table><thead><tr><th>ID / Group</th><th>Order</th><th>Screen Delta ms (%)</th><th>Confirm Base / Var P50</th><th>Confirm Delta ms (%)</th><th>Noise / Threshold</th><th>Drift (%)</th><th>Status</th><th>Reason / Unreliable</th></tr></thead><tbody>${stage2Body}</tbody></table>`
    : `<div class="empty-note">${escapeHtml(counters.emptyStage2Message ?? '')}</div>`;

  const rankingBody = col.rankedConfirmedLightingGroups
    .map((r) => {
      const id = typeof r.lightingVariantId === 'string' && r.lightingVariantId.length > 0 ? r.lightingVariantId : '—';
      const label = typeof r.label === 'string' && r.label.length > 0 ? r.label : '—';
      const rank = typeof r.rank === 'number' && Number.isFinite(r.rank) ? `#${r.rank}` : '—';
      const group = typeof r.targetGroupId === 'string' ? r.targetGroupId : '—';
      const lightType = typeof r.lightType === 'string' ? r.lightType : '—';
      const lightCount = typeof r.lightCount === 'number' && Number.isFinite(r.lightCount) ? String(r.lightCount) : '—';
      return `<tr>
        <td>${escapeHtml(rank)}</td>
        <td><code>${escapeHtml(id)}</code> · ${escapeHtml(label)}</td>
        <td><code>${escapeHtml(group)}</code> (${escapeHtml(lightType)}, ${escapeHtml(lightCount)})</td>
        <td>${escapeHtml(formatDeltaWithPercent(r.screeningDeltaMedianMs, r.screeningDeltaPercent))}</td>
        <td>${escapeHtml(formatDeltaWithPercent(r.confirmatoryDeltaMedianMs, r.confirmatoryDeltaPercent))}</td>
        <td>${escapeHtml(formatMetric(r.averagedConfirmedDeltaMs, 'ms'))}</td>
      </tr>`;
    })
    .join('\n');
  const rankingHtml = rankingBody
    ? `<table><thead><tr><th>Rank</th><th>Variant</th><th>Group</th><th>Screen Delta</th><th>Confirm Delta</th><th>Avg Confirmed Delta</th></tr></thead><tbody>${rankingBody}</tbody></table>`
    : '<div class="empty-note">Подтверждённых групп: 0</div>';

  const safeRestSteps = asArray<{
    stepId: string;
    titleRu: string;
    status: string;
    detail: string;
    errors: string[];
  }>(rep.restorationSteps);
  const safeRestErrors = asArray<string>(rep.restorationErrors);

  return `${head}<div class="card">
    <div class="meta-line">Outcome: <code>${escapeHtml(rep.outcomeStatus)}</code> · ${invLine}${b0Line} · Restoration: ${badge(rep.restorationStatus)}</div>
    ${ruleHtml}
    ${countersHtml}
    ${rep.abortReason ? `<div class="warn-line">Причина остановки: ${escapeHtml(rep.abortReason)}</div>` : ''}
    ${screeningTable}
    <h3 class="sub-h">Обратное подтверждение ARC-107 (Stage 2)</h3>
    ${stage2Html}
    <h3 class="sub-h">Рейтинг подтверждённых групп</h3>
    ${rankingHtml}
    <h3 class="sub-h">Восстановление ARC-107 (R1–R8)</h3>
    ${renderRestorationTable(safeRestSteps, safeRestErrors)}
  </div>`;
}
