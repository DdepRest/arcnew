import type {
  UnifiedWindowsGpuDiagnosticReport,
} from './unified-gpu-report-types';
import {
  EXPECTED_LIGHTING_STAGE_IDS,
  EXPECTED_PHASE_IDS,
  EXPECTED_PRESET_IDS,
  EXPECTED_RESTORATION_STEP_IDS,
  getDecodedPngDataUriByteLength,
  isValidReportPngDataUri,
  MAX_UNIFIED_REPORT_BYTES,
  measureUtf8Bytes,
  UNIFIED_REPORT_MAX_AGGREGATE_PNG_BYTES,
  UNIFIED_REPORT_MAX_PNG_BYTES,
  validateUnifiedGpuReportPayload,
} from './unified-gpu-report-validator';

export {
  EXPECTED_LIGHTING_STAGE_IDS,
  EXPECTED_PHASE_IDS,
  EXPECTED_PRESET_IDS,
  EXPECTED_RESTORATION_STEP_IDS,
  getDecodedPngDataUriByteLength,
  isValidReportPngDataUri,
  MAX_UNIFIED_REPORT_BYTES,
  measureUtf8Bytes,
  UNIFIED_REPORT_MAX_AGGREGATE_PNG_BYTES,
  UNIFIED_REPORT_MAX_PNG_BYTES,
  validateUnifiedGpuReportPayload,
};

export const UNIFIED_GPU_REPORT_TITLE =
  'ARC-068 Unified Windows GPU & Reactor Diagnostic Report';

export const UNIFIED_GPU_REPORT_CSP =
  "default-src 'none'; img-src data:; style-src 'unsafe-inline'; script-src 'none'; connect-src 'none'; frame-src 'none'; object-src 'none'; base-uri 'none'; form-action 'none';";

export const SAFE_HTML_FILENAME_REGEX =
  /^arc-gpu-validation-report-[A-Za-z0-9_-]{4,64}\.html$/;

export function sanitizeDiagnosticText(raw: unknown, maxLen = 512): string {
  if (raw === null || raw === undefined) return '';
  const text = String(raw)
    .replace(/[A-Za-z]:\\Users\\[^\\\s"']+/gi, '[USER_PATH]')
    .replace(/\/(?:Users|home)\/[^/\s"']+/gi, '[USER_PATH]')
    .replace(/[A-Za-z]:\\(?:[^\s"']*\\)?ARC(?:\\[^\s"']*)?/gi, '[PROJECT_PATH]')
    .replace(/\/(?:app\/applet|workspace)(?:\/[^\s"']*)?/gi, '[PROJECT_PATH]')
    .replace(/(sk-[A-Za-z0-9_-]{6})[A-Za-z0-9_-]+/g, '$1***')
    .replace(/(AIza[A-Za-z0-9_-]{6})[A-Za-z0-9_-]+/g, '$1***')
    .replace(/(?:hf_|ghp_)[A-Za-z0-9_-]{6,}/g, '[REDACTED_TOKEN]')
    .replace(/Bearer\s+[A-Za-z0-9_.-]+/gi, 'Bearer [REDACTED]')
    .replace(/([?&](?:api[_-]?key|key|token|secret)=)[^&\s"']+/gi, '$1[REDACTED]');
  return text.length > maxLen ? `${text.slice(0, maxLen)}…` : text;
}

export function escapeHtml(raw: unknown, maxLen = 512): string {
  const sanitized = sanitizeDiagnosticText(raw, maxLen);
  return sanitized
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

export function sanitizeReportFilename(candidate?: unknown, fallbackDate = new Date()): string {
  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    if (
      !trimmed.includes('/') &&
      !trimmed.includes('\\') &&
      !trimmed.includes(':') &&
      !trimmed.includes('..') &&
      SAFE_HTML_FILENAME_REGEX.test(trimmed)
    ) {
      return trimmed;
    }
  }
  const iso = fallbackDate.toISOString().replace(/[:.]/g, '-').replace(/[^A-Za-z0-9_-]/g, '');
  return `arc-gpu-validation-report-${iso.slice(0, 24)}.html`;
}

export function prepareValidatedHtmlReportExport(
  exportRequest: unknown
): { valid: true; html: string; safeFilename: string } | { valid: false; error: string } {
  if (!exportRequest || typeof exportRequest !== 'object' || (exportRequest as any).format !== 'html') {
    return { valid: false, error: 'Unsupported diagnostics export format' };
  }
  const req = exportRequest as { format: 'html'; reportData?: unknown; defaultFilename?: unknown };
  if (req.defaultFilename !== undefined && req.defaultFilename !== null) {
    const fn = String(req.defaultFilename);
    if (fn.includes('/') || fn.includes('\\') || fn.includes(':') || fn.includes('..') || !SAFE_HTML_FILENAME_REGEX.test(fn)) {
      return { valid: false, error: 'Invalid defaultFilename for HTML diagnostics export' };
    }
  }
  const validated = validateUnifiedGpuReportPayload(req.reportData);
  if (validated.valid === false) return validated;
  const html = renderUnifiedGpuDiagnosticHtmlReport(validated.report);
  if (measureUtf8Bytes(html) > MAX_UNIFIED_REPORT_BYTES) {
    return { valid: false, error: 'Generated HTML report exceeds 25 MB limit' };
  }
  return { valid: true, html, safeFilename: sanitizeReportFilename(req.defaultFilename) };
}

function fmtNum(val: number | null | undefined, suffix = '', digits = 1): string {
  if (val === null || val === undefined || !Number.isFinite(val)) return 'N/A';
  const formatted = Number.isInteger(val) || digits === 0 ? String(Math.round(val)) : val.toFixed(digits);
  return suffix ? `${formatted} ${suffix}` : formatted;
}

function fmtOptMeta(val: string | null | undefined): string {
  if (val === null || val === undefined || val.trim() === '') return 'unavailable';
  return escapeHtml(val);
}

const statusClass = (s: string) =>
  s === 'PASS' ? 'st-pass' : s === 'WARN' ? 'st-warn' : s === 'FAIL' ? 'st-fail' : 'st-skip';

export function renderUnifiedGpuDiagnosticHtmlReport(report: UnifiedWindowsGpuDiagnosticReport): string {
  const rt = report.runtimeInfo;
  const caps = report.gpuCapabilities;

  const phasesRows = report.phases
    .map(
      (p) =>
        `<tr><td>${escapeHtml(p.index)}</td><td><code>${escapeHtml(p.id)}</code> · ${escapeHtml(p.titleRu)}</td><td><span class="badge ${statusClass(p.status)}">${escapeHtml(p.status)}</span></td><td>${escapeHtml(fmtNum(p.durationMs, 'ms', 0))}</td><td>${escapeHtml(p.summary)}${p.failureReason ? ` — <strong>${escapeHtml(p.failureReason)}</strong>` : ''}</td></tr>`
    )
    .join('\n');

  const presetRows = report.presetBenchmarks
    .map(
      (b) =>
        `<tr><td><strong>${escapeHtml(b.presetId)}</strong><br><span class="muted">${escapeHtml(b.labelRu)}</span></td><td><span class="badge ${statusClass(b.status)}">${escapeHtml(b.status)}</span></td><td>${escapeHtml(b.textureReadiness)} (req ${escapeHtml(b.expectedPbrTier)} / act ${escapeHtml(b.activePbrTier)}, ${escapeHtml(fmtNum(b.textureWaitMs, 'ms', 0))})</td><td>${escapeHtml(fmtNum(b.avgFps, 'fps', 0))} / ${escapeHtml(fmtNum(b.minFps, 'fps', 0))}</td><td>${escapeHtml(fmtNum(b.avgFrameTimeMs, 'ms', 1))} (P95: ${escapeHtml(fmtNum(b.p95FrameTimeMs, 'ms', 1))}, P99: ${escapeHtml(fmtNum(b.p99FrameTimeMs, 'ms', 1))})</td><td>${escapeHtml(fmtNum(b.threeUpdateTimeMs, 'ms', 2))}</td><td>${escapeHtml(fmtNum(b.drawCalls, '', 0))} / ${escapeHtml(fmtNum(b.particleCount, '', 0))}</td><td>CPU: ${escapeHtml(fmtNum(b.cpuLoadPercent, '%', 0))} · GPU: ${escapeHtml(fmtNum(b.gpuLoadPercent, '%', 0))}</td><td>${escapeHtml(b.sampleCount)} (${escapeHtml(b.renderedFrameDelta)} frames)</td></tr>`
    )
    .join('\n');

  const aaRows = report.aaVerifications
    .map(
      (a) =>
        `<tr><td><strong>${escapeHtml(a.presetId)}</strong></td><td><span class="badge ${statusClass(a.status)}">${escapeHtml(a.status)}</span></td><td>${escapeHtml(a.requestedColorBufferPrecision)} → ${escapeHtml(a.effectiveColorBufferPrecision)} (RT1=${escapeHtml(a.renderTarget1TextureType ?? 'N/A')}, RT2=${escapeHtml(a.renderTarget2TextureType ?? 'N/A')})</td><td>req ${escapeHtml(a.requestedMsaaSamples)}x → exp ${escapeHtml(a.expectedResolvedMsaa)}x (eff=${escapeHtml(a.runtimeEffectiveMsaa ?? 'N/A')}x, RT1=${escapeHtml(a.renderTarget1Samples ?? 'N/A')}x, RT2=${escapeHtml(a.renderTarget2Samples ?? 'N/A')}x)</td><td>req ${escapeHtml(a.requestedFxaaEnabled)} → exp ${escapeHtml(a.expectedFxaaEnabled)} (live=${escapeHtml(a.actualFxaaPassEnabled ?? 'N/A')})</td><td>clamped=${escapeHtml(a.hardwareClampedMsaa)} · zeroAA=${escapeHtml(a.zeroMsaaAndFxaaDisabled)}${a.reason ? ` · ${escapeHtml(a.reason)}` : ''}</td></tr>`
    )
    .join('\n');

  const stageCards = report.lightingStages
    .map((s) => {
      const imgBlock =
        s.screenshotDataUrl && isValidReportPngDataUri(s.screenshotDataUrl)
          ? `<img class="stage-img" src="${s.screenshotDataUrl}" alt="${escapeHtml(s.labelRu)}" />`
          : `<div class="no-img">Снимок недоступен (${escapeHtml(s.reason || 'SKIPPED')})</div>`;
      const pbrRows = s.pbrAudit
        .map(
          (m) =>
            `<tr><td><code>${escapeHtml(m.name)}</code></td><td>${escapeHtml(fmtNum(m.metalness, '', 2))}</td><td>${escapeHtml(fmtNum(m.roughness, '', 3))}</td><td>${escapeHtml(fmtNum(m.envMapIntensity, '', 2))}</td><td>map=${escapeHtml(m.hasMap)} norm=${escapeHtml(m.hasNormalMap)} rough=${escapeHtml(m.hasRoughnessMap)} ao=${escapeHtml(m.hasAoMap)}</td></tr>`
        )
        .join('');
      return `<div class="stage-card"><div class="stage-hdr"><div><strong>${escapeHtml(s.index)}. ${escapeHtml(s.labelRu)}</strong> (<code>${escapeHtml(s.stageId)}</code>)</div><span class="badge ${statusClass(s.status)}">${escapeHtml(s.status)}</span></div><div class="stage-meta">Mode: <code>${escapeHtml(s.diagnosticMode)}</code> · Grayscale: ${escapeHtml(s.grayscaleEnabled)} · Checkpoints A/B/C: ${escapeHtml(s.checkpointAPassed)}/${escapeHtml(s.checkpointBPassed)}/${escapeHtml(s.checkpointCPassed)} · Drift: ${escapeHtml(s.configDriftDetected)} · Buffer: ${s.drawingBufferWidth !== null && s.drawingBufferHeight !== null ? `${escapeHtml(s.drawingBufferWidth)}x${escapeHtml(s.drawingBufferHeight)}` : 'N/A'} · Env: ${escapeHtml(s.hasSceneEnvironment ?? 'N/A')} · Bloom: ${escapeHtml(s.bloomPassEnabled ?? 'N/A')} (${escapeHtml(fmtNum(s.bloomPassStrength, '', 2))})</div>${s.reason ? `<div class="stage-reason">${escapeHtml(s.reason)}</div>` : ''}${imgBlock}${pbrRows ? `<table class="sub-table"><thead><tr><th>Материал</th><th>Metal</th><th>Rough</th><th>EnvMap</th><th>Карты</th></tr></thead><tbody>${pbrRows}</tbody></table>` : ''}</div>`;
    })
    .join('\n');

  const restorationRows = report.restorationSteps
    .map(
      (r) =>
        `<tr><td><code>${escapeHtml(r.stepId)}</code></td><td>${escapeHtml(r.titleRu)}</td><td><span class="badge ${statusClass(r.status)}">${escapeHtml(r.status)}</span></td><td>${escapeHtml(r.detail)}${r.errors.length ? ` · Ошибки: ${escapeHtml(r.errors.join('; '))}` : ''}</td></tr>`
    )
    .join('\n');

  return `<!DOCTYPE html>
<html lang="ru">
<head>
  <meta charset="UTF-8" />
  <meta http-equiv="Content-Security-Policy" content="${UNIFIED_GPU_REPORT_CSP}" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>${escapeHtml(UNIFIED_GPU_REPORT_TITLE)}</title>
  <style>
    :root { color-scheme: dark; }
    body { margin: 0; padding: 24px; background: #070707; color: #ececec; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif; font-size: 13px; line-height: 1.45; }
    h1, h2, h3 { margin: 0 0 10px; font-weight: 600; }
    h1 { font-size: 20px; color: #ffffff; }
    h2 { font-size: 15px; margin-top: 22px; padding-bottom: 6px; border-bottom: 1px solid #242424; color: #f3f3f3; }
    code { font-family: Consolas, "Courier New", monospace; font-size: 12px; color: #d4d4d4; }
    .card { background: #101010; border: 1px solid #222222; border-radius: 10px; padding: 14px 16px; margin-bottom: 14px; }
    .grid-2 { display: grid; grid-template-columns: repeat(auto-fit, minmax(300px, 1fr)); gap: 12px; }
    table { width: 100%; border-collapse: collapse; margin-top: 8px; background: #0a0a0a; border: 1px solid #222222; }
    th, td { padding: 7px 9px; border-bottom: 1px solid #1e1e1e; text-align: left; vertical-align: top; }
    th { color: #9e9e9e; font-weight: 600; background: #101010; }
    .badge { display: inline-block; padding: 2px 7px; border-radius: 4px; font-family: Consolas, monospace; font-size: 11px; font-weight: 700; }
    .st-pass { background: #0f291a; color: #4ade80; border: 1px solid #166534; }
    .st-warn { background: #2d2109; color: #fbbf24; border: 1px solid #92400e; }
    .st-fail { background: #311012; color: #f87171; border: 1px solid #991b1b; }
    .st-skip { background: #1a1a1a; color: #a3a3a3; border: 1px solid #333333; }
    .muted { color: #9a9a9a; font-size: 11px; }
    .stage-grid { display: grid; grid-template-columns: repeat(auto-fit, minmax(360px, 1fr)); gap: 14px; margin-top: 10px; }
    .stage-card { background: #101010; border: 1px solid #242424; border-radius: 10px; padding: 12px; }
    .stage-hdr { display: flex; justify-content: space-between; align-items: center; margin-bottom: 6px; }
    .stage-meta { font-size: 11px; color: #a8a8a8; margin-bottom: 8px; }
    .stage-reason { font-size: 12px; color: #fbbf24; margin-bottom: 8px; }
    .stage-img { width: 100%; max-height: 280px; object-fit: contain; background: #050505; border: 1px solid #222222; border-radius: 6px; display: block; margin-bottom: 8px; }
    .no-img { padding: 24px; text-align: center; background: #0a0a0a; border: 1px dashed #2a2a2a; border-radius: 6px; color: #888888; margin-bottom: 8px; }
    .sub-table th, .sub-table td { padding: 4px 6px; font-size: 11px; }
  </style>
</head>
<body>
  <div class="card">
    <div style="display:flex;justify-content:space-between;align-items:center;flex-wrap:wrap;gap:10px;">
      <h1>${escapeHtml(UNIFIED_GPU_REPORT_TITLE)}</h1>
      <span class="badge ${statusClass(report.overallStatus)}">OVERALL: ${escapeHtml(report.overallStatus)}</span>
    </div>
    <p style="margin:8px 0 4px;">${escapeHtml(report.summaryRu, 1024)}</p>
    <div class="muted">ID: <code>${escapeHtml(report.reportId)}</code> · Схема: <code>${escapeHtml(report.schemaVersion)}</code> · Дата: <code>${escapeHtml(report.generatedAtIso)}</code> · Длительность: <code>${escapeHtml(fmtNum(report.totalDurationMs, 'ms', 0))}</code> · RunState: <code>${escapeHtml(report.runState)}</code> · Restoration: <code>${escapeHtml(report.restorationStatus)}</code> · Сохранённый профиль: <code>${escapeHtml(report.userSavedPreset)}</code> (изменён: ${escapeHtml(report.userGraphicsModified)}) · Профиль Фазы 5: <code>${escapeHtml(report.lightingValidationPreset ?? report.userSavedPreset)}</code> · Консультативная рекомендация: <strong>${escapeHtml(report.advisoryRecommendedPreset ?? 'Н/Д')}</strong> (${escapeHtml(report.advisoryRecommendationReason)})</div>
    ${report.safetyOverride.occurred ? `<div style="margin-top:8px;color:#fbbf24;"><strong>Safety Override:</strong> ${escapeHtml(report.safetyOverride.reason)} (gen ${escapeHtml(report.safetyOverride.initialEmergencyStopGeneration)} → ${escapeHtml(report.safetyOverride.finalEmergencyStopGeneration)})</div>` : ''}
  </div>
  <div class="grid-2">
    <div class="card">
      <h3>Среда выполнения Windows / Electron</h3>
      <div>Версия A.R.C.: <code>${fmtOptMeta(rt.appVersion)}</code> (${escapeHtml(rt.buildCommit)} · ${escapeHtml(rt.buildCommitSource)})</div>
      <div>ОС: <code>${fmtOptMeta(rt.platform)} / ${fmtOptMeta(rt.osRelease)} (${fmtOptMeta(rt.arch)})</code></div>
      <div>Electron: <code>${fmtOptMeta(rt.electronVersion)}</code> · Chromium: <code>${fmtOptMeta(rt.chromeVersion)}</code> · Node: <code>${fmtOptMeta(rt.nodeVersion)}</code></div>
      <div>WebGL2: <code>${escapeHtml(rt.webglState)}</code> · Bridges: <code>audit=${escapeHtml(rt.gpuAuditBridgeReady)} / port=${escapeHtml(rt.validationPortReady)}</code> · RenderGate: <code>${escapeHtml(rt.renderGateFramesVerified)} (+${escapeHtml(rt.completedFramesDelta)} кадр.)</code></div>
    </div>
    <div class="card">
      <h3>Возможности GPU и форматный MSAA (ARC-067)</h3>
      ${caps ? `<div>GPU: <code>${escapeHtml(caps.vendor)} — ${escapeHtml(caps.rendererName)}</code></div><div>WebGL2: <code>${escapeHtml(caps.isWebGL2)}</code> · SoftwareGL: <code>${escapeHtml(caps.isSoftwareGl)}</code> · HalfFloat: <code>${escapeHtml(caps.supportsHalfFloatColorBuffer)}</code> · TimerQuery: <code>${escapeHtml(caps.supportsDisjointTimerQuery)}</code></div><div>MaxTex: <code>${escapeHtml(caps.maxTextureSize)}</code> · MaxAniso: <code>${escapeHtml(caps.maxAnisotropy)}x</code> · MaxSamples: <code>${escapeHtml(caps.maxSamples)}x</code></div><div>RGBA16F ∩ DEPTH24: <code>[${escapeHtml(caps.supportedMsaaTiersHalfFloat.join(', '))}]</code></div><div>RGBA8 ∩ DEPTH24: <code>[${escapeHtml(caps.supportedMsaaTiersUnsignedByte.join(', '))}]</code></div>` : `<div class="muted">Данные возможностей GPU недоступны</div>`}
    </div>
  </div>
  <h2>1. Сводка 6 фаз диагностики</h2>
  <table><thead><tr><th>#</th><th>Фаза</th><th>Статус</th><th>Время</th><th>Результат</th></tr></thead><tbody>${phasesRows}</tbody></table>
  <h2>2. Транзиентный бенчмарк 5 постоянных профилей (Eco → Ultra)</h2>
  <table><thead><tr><th>Пресет</th><th>Статус</th><th>Готовность PBR</th><th>Avg / Min FPS</th><th>Frame / P95 / P99</th><th>Three.js</th><th>Draws / Частицы</th><th>Сырые CPU / GPU</th><th>Выборка</th></tr></thead><tbody>${presetRows}</tbody></table>
  <h2>3. Проверка фактического состояния MSAA / FXAA и RenderTargets</h2>
  <table><thead><tr><th>Пресет</th><th>Статус</th><th>Точность буфера и типы RT1/RT2</th><th>Сэмплы MSAA (req → exp / live)</th><th>FXAA (req → exp / live)</th><th>Инварианты и зажим</th></tr></thead><tbody>${aaRows}</tbody></table>
  <h2>4. Изоляция освещения и материалов (ARC-065 · Профиль: ${escapeHtml(report.lightingValidationPreset ?? report.userSavedPreset)} · 5 этапов + PBR-аудит)</h2>
  <div class="stage-grid">${stageCards}</div>
  <h2>5. Транзакционное восстановление (R1–R8) и проверка целостности</h2>
  <table><thead><tr><th>Шаг</th><th>Операция</th><th>Статус</th><th>Детали</th></tr></thead><tbody>${restorationRows}</tbody></table>
</body>
</html>`;
}
