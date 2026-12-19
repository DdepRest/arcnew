import {
  UNIFIED_GPU_REPORT_CSP,
  escapeHtml,
  isValidReportPngDataUri,
} from '../../../../shared/diagnostics/unified-gpu-report-html';
import type { FullDiagnosticsSuiteReport } from '../composables/useFullDiagnosticsSuite';
import type { UnifiedLightingStageResult } from './unified-gpu-diagnostics.types';

export const FULL_DIAGNOSTICS_HTML_TITLE =
  'A.R.C. — Полный диагностический отчёт со скриншотами';

function fmtNum(val: number | null | undefined, suffix = '', digits = 1): string {
  if (typeof val !== 'number' || !Number.isFinite(val)) return '—';
  const text = Number.isInteger(val) || digits === 0 ? String(Math.round(val)) : val.toFixed(digits);
  return suffix ? `${text} ${suffix}` : text;
}

function statusClass(raw: string | null | undefined): string {
  const s = String(raw || '').toUpperCase();
  if (s === 'PASS' || s === 'COMPLETED' || s === 'MEASURED') return 'st-pass';
  if (s === 'FAIL' || s === 'FAILED' || s === 'ABORTED') return 'st-fail';
  if (s === 'WARN' || s === 'CANCELLED' || s === 'UNRELIABLE') return 'st-warn';
  return 'st-skip';
}

function badge(text: string, status = text): string {
  return `<span class="badge ${statusClass(status)}">${escapeHtml(text)}</span>`;
}

export function sanitizeFullDiagnosticsHtmlFilename(reportId: string): string {
  const safeId = String(reportId || '')
    .replace(/[^A-Za-z0-9_-]/g, '-')
    .replace(/-+/g, '-')
    .replace(/^-|-$/g, '')
    .slice(0, 64);
  return safeId.length > 0 ? `${safeId}.html` : `arc-full-diag-${Date.now()}.html`;
}

function renderStageScreenshots(stages: readonly UnifiedLightingStageResult[], compactGallery: boolean): string {
  if (stages.length === 0) {
    return '<div class="empty-note">Скриншоты отсутствуют (этап проверки GPU и освещения не выполнялся или завершился до съёмки).</div>';
  }
  const cards = stages
    .map((s) => {
      const hasValidImg = Boolean(s.screenshotDataUrl && isValidReportPngDataUri(s.screenshotDataUrl));
      const imgHtml = hasValidImg
        ? `<img class="shot-img" src="${s.screenshotDataUrl}" alt="${escapeHtml(s.labelRu)}" />`
        : `<div class="no-img">Снимок недоступен (${escapeHtml(s.reason || s.status || 'SKIPPED')})</div>`;
      const metaHtml = compactGallery
        ? `Mode: <code>${escapeHtml(s.diagnosticMode)}</code> · Grayscale: ${escapeHtml(s.grayscaleEnabled)} · ${s.drawingBufferWidth !== null && s.drawingBufferHeight !== null ? `${escapeHtml(s.drawingBufferWidth)}×${escapeHtml(s.drawingBufferHeight)}` : 'N/A'}`
        : `Mode: <code>${escapeHtml(s.diagnosticMode)}</code> · Grayscale: ${escapeHtml(s.grayscaleEnabled)} · Tier: ${escapeHtml(s.activePbrTier ?? '—')} · Drift: ${escapeHtml(s.configDriftDetected)} · Env: ${escapeHtml(s.hasSceneEnvironment ?? 'N/A')} · Bloom: ${escapeHtml(s.bloomPassEnabled ?? 'N/A')} (${escapeHtml(fmtNum(s.bloomPassStrength, '', 2))})`;
      const pbrRows = !compactGallery && Array.isArray(s.pbrAudit) && s.pbrAudit.length > 0
        ? `<table class="sub-table"><thead><tr><th>Материал</th><th>Metal</th><th>Rough</th><th>Env</th><th>Карты</th></tr></thead><tbody>${s.pbrAudit
            .map((m) => `<tr><td><code>${escapeHtml(m.name)}</code></td><td>${escapeHtml(fmtNum(m.metalness, '', 2))}</td><td>${escapeHtml(fmtNum(m.roughness, '', 3))}</td><td>${escapeHtml(fmtNum(m.envMapIntensity, '', 2))}</td><td>map=${escapeHtml(m.hasMap)} norm=${escapeHtml(m.hasNormalMap)} rough=${escapeHtml(m.hasRoughnessMap)} ao=${escapeHtml(m.hasAoMap)}</td></tr>`)
            .join('')}</tbody></table>`
        : '';
      return `<div class="shot-card"><div class="shot-hdr"><strong>${escapeHtml(s.index)}. ${escapeHtml(s.labelRu)}</strong>${badge(s.status)}</div><div class="muted">${metaHtml}</div>${s.reason ? `<div class="warn-line">${escapeHtml(s.reason)}</div>` : ''}${imgHtml}${pbrRows}</div>`;
    })
    .join('\n');
  return `<div class="shot-grid">${cards}</div>`;
}

function renderRestorationTable(
  steps: ReadonlyArray<{ stepId: string; titleRu: string; status: string; detail: string; errors: string[] }> | undefined,
  errors: readonly string[] | undefined
): string {
  if (!steps || steps.length === 0) {
    return errors && errors.length > 0
      ? `<div class="warn-line">Ошибки восстановления: ${escapeHtml(errors.join('; '))}</div>`
      : '<div class="empty-note">Таблица R1–R8 отсутствует.</div>';
  }
  const rows = steps
    .map(
      (r) =>
        `<tr><td><code>${escapeHtml(r.stepId)}</code></td><td>${escapeHtml(r.titleRu)}</td><td>${badge(r.status)}</td><td>${escapeHtml(r.detail)}${r.errors.length ? ` · <strong>${escapeHtml(r.errors.join('; '))}</strong>` : ''}</td></tr>`
    )
    .join('\n');
  return `<table><thead><tr><th>Шаг</th><th>Операция</th><th>Статус</th><th>Детали</th></tr></thead><tbody>${rows}</tbody></table>`;
}

function renderBottleneckSection(report: FullDiagnosticsSuiteReport): string {
  const stage = report.stages.bottleneckIsolation;
  const rep = stage.report;
  const head = `<h2>2. ARC-100 · Изоляция узких мест рендера (V1–V11) ${badge(stage.status)}</h2>`;
  if (!rep) {
    return `${head}<div class="empty-note">${escapeHtml(stage.error || 'Этап не выполнялся.')}</div>`;
  }
  const envLine = `<div class="meta-line">Outcome: <code>${escapeHtml(rep.outcomeStatus)}</code> · GPU: <code>${escapeHtml(rep.environment.gpuRenderer)}</code> · TimerQuery: <code>${escapeHtml(rep.environment.gpuTimerSupported)}</code> · Длительность: <code>${escapeHtml(fmtNum(rep.totalDurationMs, 'ms', 0))}</code> · Restoration: ${badge(rep.restorationStatus)}</div>`;
  const rows = rep.screeningResults
    .map(
      (r) =>
        `<tr><td><code>${escapeHtml(r.variantId)}</code></td><td>${escapeHtml(r.label)}</td><td>${badge(r.status)}${r.skipReason ? ` <span class="muted">(${escapeHtml(r.skipReason)})</span>` : ''}</td><td>${escapeHtml(fmtNum(r.pairedBaselineP50Ms, 'ms'))}</td><td>${escapeHtml(fmtNum(r.variantP50Ms, 'ms'))}</td><td>${escapeHtml(fmtNum(r.deltaMedianMs, 'ms'))} (${escapeHtml(fmtNum(r.deltaPercent, '%'))})</td><td>${escapeHtml(fmtNum(r.fpsBeforeMedian, 'fps'))} → ${escapeHtml(fmtNum(r.fpsAfterMedian, 'fps'))}</td></tr>`
    )
    .join('\n');
  const table = rows
    ? `<table><thead><tr><th>ID</th><th>Вариант</th><th>Статус</th><th>Base P50</th><th>Var P50</th><th>Δ ms (%)</th><th>FPS</th></tr></thead><tbody>${rows}</tbody></table>`
    : '<div class="empty-note">Нет строк скрининга.</div>';
  return `${head}<div class="card">${envLine}${rep.abortReason ? `<div class="warn-line">Причина остановки: ${escapeHtml(rep.abortReason)}</div>` : ''}${table}</div>`;
}

function renderLightingIsolationSection(report: FullDiagnosticsSuiteReport): string {
  const stage = report.stages.lightingIsolation;
  const rep = stage.report;
  const head = `<h2>3. ARC-107 · Изоляция групп освещения (L1–L10) ${badge(stage.status)}</h2>`;
  if (!rep) {
    return `${head}<div class="empty-note">${escapeHtml(stage.error || 'Этап не выполнялся.')}</div>`;
  }
  const inv = rep.inventorySummary;
  const rect = inv?.groups?.trenchRectLights;
  const invLine = inv
    ? `Инвентарь: <strong>${escapeHtml(inv.totalLightsExpected)}</strong> (${escapeHtml(inv.studioLightCount)} studio + ${escapeHtml(inv.dynamicLightCount)} dynamic)${rect ? ` · trenchRectLights: <code>${escapeHtml(rect.enabledCount)}/${escapeHtml(rect.totalCount)}</code>` : ''}`
    : 'Инвентарь недоступен';
  const b0 = rep.steps.find((s) => s.stepId === 'B0');
  const b0Line = b0
    ? ` · B0: <code>${escapeHtml(fmtNum(b0.p50FrameMs, 'ms'))} / ${escapeHtml(fmtNum(b0.fpsMedian, 'fps'))}</code>`
    : '';
  const allRows = [
    ...rep.screeningResults,
    ...rep.radiometricControlResults,
    ...(rep.coupledControlResult ? [rep.coupledControlResult] : []),
  ];
  const rows = allRows
    .map(
      (r) =>
        `<tr><td><code>${escapeHtml(r.lightingVariantId)}</code></td><td>${escapeHtml(r.label)}</td><td><code>${escapeHtml(r.lightType)} (${escapeHtml(r.lightCount)})</code></td><td>${badge(r.status)}${r.skipReason ? ` <span class="muted">(${escapeHtml(r.skipReason)})</span>` : ''}</td><td>${escapeHtml(fmtNum(r.pairedBaselineP50Ms, 'ms'))}</td><td>${escapeHtml(fmtNum(r.variantP50Ms, 'ms'))}</td><td>${escapeHtml(fmtNum(r.deltaMedianMs, 'ms'))} (${escapeHtml(fmtNum(r.deltaPercent, '%'))})</td></tr>`
    )
    .join('\n');
  const table = rows
    ? `<table><thead><tr><th>ID</th><th>Группа</th><th>Тип</th><th>Статус</th><th>Base P50</th><th>Var P50</th><th>Δ ms (%)</th></tr></thead><tbody>${rows}</tbody></table>`
    : '<div class="empty-note">Нет строк скрининга освещения.</div>';
  return `${head}<div class="card"><div class="meta-line">Outcome: <code>${escapeHtml(rep.outcomeStatus)}</code> · ${invLine}${b0Line} · Restoration: ${badge(rep.restorationStatus)}</div>${rep.abortReason ? `<div class="warn-line">Причина остановки: ${escapeHtml(rep.abortReason)}</div>` : ''}${table}<h3 class="sub-h">Восстановление ARC-107 (R1–R8)</h3>${renderRestorationTable(rep.restorationSteps, rep.restorationErrors)}</div>`;
}

function renderGpuEnvSection(report: FullDiagnosticsSuiteReport): string {
  const stage = report.stages.gpuEnvironment;
  const rep = stage.report;
  const head = `<h2>4. ARC-068 · GPU, 5 профилей и AA/MSAA ${badge(stage.status)}</h2>`;
  if (!rep) {
    return `${head}<div class="empty-note">${escapeHtml(stage.error || 'Этап не выполнялся.')}</div>`;
  }
  const caps = rep.gpuCapabilities;
  const capsHtml = caps
    ? `GPU: <code>${escapeHtml(caps.vendor)} — ${escapeHtml(caps.rendererName)}</code> · WebGL2: <code>${escapeHtml(caps.isWebGL2)}</code> · SoftwareGL: <code>${escapeHtml(caps.isSoftwareGl)}</code> · MaxSamples: <code>${escapeHtml(caps.maxSamples)}x</code> · TimerQuery: <code>${escapeHtml(caps.supportsDisjointTimerQuery)}</code>`
    : 'Данные возможностей GPU недоступны';

  const presetRows = rep.presetBenchmarks
    .map(
      (b) =>
        `<tr><td><strong>${escapeHtml(b.presetId)}</strong><br><span class="muted">${escapeHtml(b.labelRu)}</span></td><td>${badge(b.status)}</td><td>${escapeHtml(b.activePbrTier)} / ${escapeHtml(b.expectedPbrTier)} (${escapeHtml(b.textureReadiness)})</td><td>${escapeHtml(fmtNum(b.avgFps, 'fps', 0))} / ${escapeHtml(fmtNum(b.minFps, 'fps', 0))}</td><td>${escapeHtml(fmtNum(b.avgFrameTimeMs, 'ms'))} (P95: ${escapeHtml(fmtNum(b.p95FrameTimeMs, 'ms'))})</td><td>${escapeHtml(fmtNum(b.drawCalls, '', 0))} / ${escapeHtml(fmtNum(b.particleCount, '', 0))}</td></tr>`
    )
    .join('\n');
  const aaRows = rep.aaVerifications
    .map(
      (a) =>
        `<tr><td><strong>${escapeHtml(a.presetId)}</strong></td><td>${badge(a.status)}</td><td>${escapeHtml(a.requestedMsaaSamples)}x → ${escapeHtml(a.expectedResolvedMsaa)}x (eff=${escapeHtml(a.runtimeEffectiveMsaa ?? 'N/A')}x)</td><td>FXAA: ${escapeHtml(a.requestedFxaaEnabled)} → ${escapeHtml(a.actualFxaaPassEnabled ?? 'N/A')}</td><td>${escapeHtml(a.reason || '—')}</td></tr>`
    )
    .join('\n');
  const warnHtml = rep.warnings.length > 0
    ? `<div class="warn-line">${rep.warnings.map((w) => escapeHtml(w)).join('<br>')}</div>`
    : '';
  return `${head}<div class="card"><div class="meta-line">${capsHtml} · Overall: ${badge(rep.overallStatus)} · Restoration: ${badge(rep.restorationStatus)}</div><div class="meta-line">Рекомендация (консультативно): <strong>${escapeHtml(rep.advisoryRecommendedPreset ?? 'Н/Д')}</strong> — ${escapeHtml(rep.advisoryRecommendationReason)}</div>${warnHtml}<h3 class="sub-h">Профили графики (Eco → Ultra)</h3><table><thead><tr><th>Профиль</th><th>Статус</th><th>PBR</th><th>Avg / Min FPS</th><th>Avg / P95 ms</th><th>Draws / Частицы</th></tr></thead><tbody>${presetRows}</tbody></table><h3 class="sub-h">Проверка MSAA / FXAA</h3><table><thead><tr><th>Профиль</th><th>Статус</th><th>MSAA</th><th>FXAA</th><th>Примечание</th></tr></thead><tbody>${aaRows}</tbody></table><h3 class="sub-h">Детальный PBR-аудит снимков</h3>${renderStageScreenshots(rep.lightingStages, false)}<h3 class="sub-h">Восстановление ARC-068 (R1–R8)</h3>${renderRestorationTable(rep.restorationSteps, rep.restorationErrors)}</div>`;
}

export function countCapturedScreenshots(report: FullDiagnosticsSuiteReport): number {
  const stages = report.stages.gpuEnvironment.report?.lightingStages ?? [];
  return stages.filter((s) => Boolean(s.screenshotDataUrl && isValidReportPngDataUri(s.screenshotDataUrl))).length;
}

export function renderFullDiagnosticsHtmlReport(report: FullDiagnosticsSuiteReport): string {
  const shotStages = report.stages.gpuEnvironment.report?.lightingStages ?? [];
  const shotCount = countCapturedScreenshots(report);
  const buildText = `${escapeHtml(report.buildMeta.version)} (${escapeHtml(report.buildMeta.commit)} · ${escapeHtml(report.buildMeta.commitSource)})`;

  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${UNIFIED_GPU_REPORT_CSP}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(FULL_DIAGNOSTICS_HTML_TITLE)}</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; padding: 20px; background: #070707; color: #ececec; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 13px; line-height: 1.45; }
    h1 { margin: 0; font-size: 20px; color: #ffffff; }
    h2 { font-size: 15px; margin: 22px 0 8px; padding-bottom: 6px; border-bottom: 1px solid #242424; display: flex; align-items: center; gap: 8px; flex-wrap: wrap; }
    .sub-h { font-size: 13px; margin: 16px 0 6px; color: #d4d4d4; }
    code { font-family: Consolas, "Courier New", monospace; font-size: 12px; color: #d4d4d4; }
    .card { background: #101010; border: 1px solid #222222; border-radius: 10px; padding: 14px 16px; margin-bottom: 14px; }
    .meta-line { font-size: 12px; color: #b4b4b4; margin-bottom: 6px; }
    .muted { color: #9a9a9a; font-size: 11px; }
    .warn-line { margin: 8px 0; padding: 8px 10px; border-radius: 6px; background: #1c1507; border: 1px solid #713f12; color: #fbbf24; font-size: 12px; }
    .empty-note { padding: 12px; border-radius: 8px; background: #0a0a0a; border: 1px dashed #2a2a2a; color: #8c8c8c; font-size: 12px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; background: #0a0a0a; border: 1px solid #222222; }
    th, td { padding: 7px 9px; border-bottom: 1px solid #1e1e1e; text-align: left; vertical-align: top; }
    th { color: #9e9e9e; font-weight: 600; background: #101010; }
    .sub-table th, .sub-table td { padding: 4px 6px; font-size: 11px; }
    .badge { display: inline-block; padding: 2px 7px; border-radius: 4px; font-family: Consolas, monospace; font-size: 11px; font-weight: 700; }
    .st-pass { background: #0f291a; color: #4ade80; border: 1px solid #166534; }
    .st-warn { background: #2d2109; color: #fbbf24; border: 1px solid #92400e; }
    .st-fail { background: #311012; color: #f87171; border: 1px solid #991b1b; }
    .st-skip { background: #1a1a1a; color: #a3a3a3; border: 1px solid #333333; }
    .shot-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 12px; margin-top: 10px; }
    .shot-card { background: #0d0d0d; border: 1px solid #242424; border-radius: 10px; padding: 10px; display: flex; flex-direction: column; gap: 6px; }
    .shot-hdr { display: flex; justify-content: space-between; align-items: center; gap: 8px; }
    .shot-img { width: 100%; max-height: 260px; object-fit: contain; background: #050505; border: 1px solid #222222; border-radius: 6px; display: block; }
    .no-img { padding: 22px; text-align: center; background: #080808; border: 1px dashed #2a2a2a; border-radius: 6px; color: #888888; }
    .pill-row { display: flex; flex-wrap: wrap; gap: 8px; margin-top: 10px; font-size: 12px; }
    .stage-pill { background: #0a0a0a; border: 1px solid #242424; border-radius: 8px; padding: 6px 10px; display: flex; align-items: center; gap: 8px; }
  </style>
</head>
<body>
  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
      <h1>${escapeHtml(FULL_DIAGNOSTICS_HTML_TITLE)}</h1>
      ${badge(report.runState.toUpperCase(), report.runState)}
    </div>
    <div class="meta-line" style="margin-top:8px;">
      ID: <code>${escapeHtml(report.reportId)}</code> · Схема: <code>${escapeHtml(report.schemaVersion)}</code> · Дата: <code>${escapeHtml(report.generatedAtIso)}</code> · Длительность: <code>${escapeHtml(fmtNum(report.totalDurationMs, 'ms', 0))}</code>
    </div>
    <div class="meta-line">
      Профиль на старте: <code>${escapeHtml(report.savedPresetAtStart)}</code> (<code>dynamicPointLights=${escapeHtml(report.savedDynamicPointLightsAtStart)}</code>) · Сборка: <code>${buildText}</code> · Скриншотов: <strong>${escapeHtml(shotCount)}</strong>
    </div>
    <div class="pill-row">
      <div class="stage-pill"><span>ARC-100 (Узкие места)</span>${badge(report.stages.bottleneckIsolation.status)}</div>
      <div class="stage-pill"><span>ARC-107 (Освещение)</span>${badge(report.stages.lightingIsolation.status)}</div>
      <div class="stage-pill"><span>ARC-068 (GPU и кадры)</span>${badge(report.stages.gpuEnvironment.status)}</div>
    </div>
  </div>

  <h2>1. Скриншоты Реактора (${escapeHtml(shotCount)} / ${escapeHtml(shotStages.length)})</h2>
  ${renderStageScreenshots(shotStages, true)}

  ${renderBottleneckSection(report)}
  ${renderLightingIsolationSection(report)}
  ${renderGpuEnvSection(report)}
</body>
</html>`;
}
