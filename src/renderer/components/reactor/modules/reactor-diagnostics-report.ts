import { isValidPngDataUrl } from './reactor-diagnostics-snapshot';
import type {
  CapturedGraphicsConfigSnapshot,
  ReactorDiagnosticStageResult,
  ReactorDiagnosticsSuiteReport,
} from './reactor-diagnostics-types';

const STATUS_CLASS_WHITELIST: Record<string, string> = {
  PASS: 'badge-pass',
  PARTIAL: 'badge-partial',
  FAIL: 'badge-fail',
  CONFIG_DRIFT: 'badge-drift',
  PENDING: 'badge-pending',
  SKIPPED: 'badge-skipped',
};

/**
 * Escapes arbitrary values for safe insertion into HTML text and attributes.
 */
export function escapeHtml(raw: unknown): string {
  if (raw === null || raw === undefined || raw === '') return 'N/A';
  return String(raw)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function safeBadgeClass(status: unknown): string {
  const key = typeof status === 'string' ? status : 'FAIL';
  return STATUS_CLASS_WHITELIST[key] || 'badge-fail';
}

function formatConfigSummary(snap: CapturedGraphicsConfigSnapshot | null): string {
  if (!snap) return 'N/A';
  const req = snap.requestedStoreConfig;
  const eff = snap.runtimeEffectiveConfig;
  const rp = snap.runtimeParameters;
  const reqStr = req
    ? `Store[MSAA=${req.msaaSamples}x, FXAA=${req.fxaaEnabled}, DPR=${req.targetDpr}, Scale=${req.renderScale}, PMREM=${req.pmremQuality}, Env=${req.envMapIntensity}%, AO=${req.aoMode}, Shadow=${req.shadowQuality}, Bloom=${req.bloomEnabled ? `${req.bloomStrength}%@${req.bloomResolutionScale}` : 'off'}, Lights=${req.dynamicPointLights}, Tex=${req.textureResolution}, Particles=${req.particleDensity}%]`
    : 'Store[Invalid]';
  const effStr =
    snap.runtimeConfigAvailable && eff && rp
      ? `Runtime[WebGL=${rp.webglState}, Scale=${rp.effectiveRenderScale}, DPR=${rp.rendererPixelRatio}, BloomScale=${rp.effectiveBloomResolutionScale}, DrawBuf=${rp.dimensions.drawingBufferWidth}x${rp.dimensions.drawingBufferHeight}, Canvas=${rp.dimensions.canvasWidth}x${rp.dimensions.canvasHeight}, BloomBuf=${rp.dimensions.bloomTargetWidth}x${rp.dimensions.bloomTargetHeight}, Env=${eff.envMapIntensity}%, AO=${eff.aoMode}, Lights=${eff.dynamicPointLights}, Adaptive=${JSON.stringify(rp.adaptiveOverrides)}]`
      : `Runtime[UNAVAILABLE: ${snap.runtimeTelemetryError || 'N/A'}]`;
  return `${reqStr} | ${effStr}`;
}

function renderStageCard(stage: ReactorDiagnosticStageResult): string {
  const statusClass = safeBadgeClass(stage.status);
  const canRenderScreenshot =
    stage.status === 'PASS' && isValidPngDataUrl(stage.screenshotDataUrl);

  const imageBlock = canRenderScreenshot
    ? `<img class="stage-img" src="${stage.screenshotDataUrl}" alt="${escapeHtml(stage.label)}" />`
    : `<div class="stage-img-placeholder">
         <div class="placeholder-status">${escapeHtml(stage.status)}</div>
         <div class="placeholder-reason">${escapeHtml(
           stage.failureReason || 'Screenshot omitted for non-PASS stage'
         )}</div>
       </div>`;

  const stats = stage.sceneStats;
  const lights = stats?.lights;
  const canvas = stage.canvasInfo;

  const lightsSummary = lights
    ? `Dir: ${lights.directionalActive}/${lights.directionalTotal} | Hemi: ${lights.hemisphereActive}/${lights.hemisphereTotal} | Spot: ${lights.spotActive}/${lights.spotTotal} | Point: ${lights.pointActive}/${lights.pointTotal} | RectArea: ${lights.rectAreaActive}/${lights.rectAreaTotal}`
    : 'N/A';

  const renderSummary = stats
    ? `Scene: ${stats.rendererRender.sceneCalls} calls / ${stats.rendererRender.sceneTriangles} tris (${stats.rendererRender.scenePoints} pts) | Composer: ${stats.rendererRender.composerTotalCalls} calls / ${stats.rendererRender.composerTotalTriangles} tris`
    : 'N/A';

  const envAndTex = stats
    ? `PMREM env: ${stats.hasSceneEnvironment ? 'ACTIVE' : 'NULL'} | Tier: ${escapeHtml(
        stats.textureStats.activeTier
      )} (Cached: ${escapeHtml(stats.textureStats.cachedTiers.join(', '))}) | Mem: ${
        stats.rendererMemory.geometries
      } geo / ${stats.rendererMemory.textures} tex`
    : 'N/A';

  const canvasSummary = canvas
    ? `DrawBuffer: ${canvas.drawingBufferWidth}x${canvas.drawingBufferHeight} | CSS: ${canvas.cssWidth}x${canvas.cssHeight} | RendererDPR: ${canvas.rendererPixelRatio} | EffDPR: ${canvas.effectiveDpr} | Scale: ${canvas.effectiveRenderScale}`
    : 'N/A';

  return `
    <article class="stage-card">
      <header class="stage-header">
        <div>
          <div class="stage-idx">STAGE 0${escapeHtml(stage.index)} · ${escapeHtml(stage.id)}</div>
          <h3 class="stage-title">${escapeHtml(stage.label)}</h3>
          <p class="stage-desc">${escapeHtml(stage.description)}</p>
        </div>
        <span class="badge ${statusClass}">${escapeHtml(stage.status)}</span>
      </header>
      <div class="stage-media">${imageBlock}</div>
      <table class="meta-table">
        <tbody>
          <tr><th>Mode / Grayscale</th><td>mode=${escapeHtml(stage.diagnosticMode)} | grayscale=${escapeHtml(stage.grayscaleEnabled)} | bloom=${escapeHtml(stage.bloomPassEnabled)} (${escapeHtml(stage.bloomPassStrength)})</td></tr>
          <tr><th>Frames / Timing</th><td>frames: ${escapeHtml(stage.startFrameCount)} → ${escapeHtml(stage.endFrameCount)} | ${escapeHtml(stage.durationMs)} ms</td></tr>
          <tr><th>Canvas &amp; Buffers</th><td>${escapeHtml(canvasSummary)}</td></tr>
          <tr><th>Renderer Stats</th><td>${escapeHtml(renderSummary)}</td></tr>
          <tr><th>Active Lights</th><td>${escapeHtml(lightsSummary)}</td></tr>
          <tr><th>PMREM &amp; Memory</th><td>${escapeHtml(envAndTex)}</td></tr>
          <tr><th>Stage Telemetry</th><td>${escapeHtml(formatConfigSummary(stage.capturedConfig))}</td></tr>
          ${
            stage.failureReason
              ? `<tr><th>Failure / Drift Note</th><td class="err-cell">${escapeHtml(stage.failureReason)}</td></tr>`
              : ''
          }
        </tbody>
      </table>
    </article>`;
}

function renderPbrAuditTable(report: ReactorDiagnosticsSuiteReport): string {
  const firstWithStats = report.stages.find(
    (s) => s.sceneStats && s.sceneStats.pbrAudit && s.sceneStats.pbrAudit.length > 0
  );
  const entries = firstWithStats?.sceneStats?.pbrAudit ?? [];
  if (entries.length === 0) {
    return `<p class="muted">No PBR material audit entries captured.</p>`;
  }
  const rows = entries
    .map(
      (m) => `
      <tr>
        <td>${escapeHtml(m.name)}</td>
        <td>${escapeHtml(m.metalness.toFixed(2))}</td>
        <td>${escapeHtml(m.roughness.toFixed(2))}</td>
        <td>${escapeHtml(m.envMapIntensity.toFixed(3))}</td>
        <td>${escapeHtml(m.hasMap)} (${escapeHtml(m.mapColorSpace)})</td>
        <td>${escapeHtml(m.hasNormalMap)}</td>
        <td>${escapeHtml(m.hasRoughnessMap)} (${escapeHtml(m.roughnessColorSpace)})</td>
        <td>${escapeHtml(m.hasAoMap)}</td>
      </tr>`
    )
    .join('');

  return `
    <table class="data-table">
      <thead>
        <tr>
          <th>Material</th>
          <th>Metalness</th>
          <th>Roughness</th>
          <th>envMapIntensity</th>
          <th>Albedo Map (ColorSpace)</th>
          <th>Normal Map</th>
          <th>Roughness Map (ColorSpace)</th>
          <th>AO Map</th>
        </tr>
      </thead>
      <tbody>${rows}</tbody>
    </table>`;
}

/**
 * Generates a self-contained, offline, XSS-hardened HTML visual report for ARC-065.
 */
export function buildReactorDiagnosticsHtmlReport(
  report: ReactorDiagnosticsSuiteReport
): string {
  const overallClass = safeBadgeClass(report.overallStatus);
  const restClass = safeBadgeClass(report.restorationStatus);
  const stageCardsHtml = report.stages.map(renderStageCard).join('\n');
  const pbrTableHtml = renderPbrAuditTable(report);

  const warningsHtml =
    report.warnings.length > 0
      ? `<ul class="warn-list">${report.warnings.map((w) => `<li>${escapeHtml(w)}</li>`).join('')}</ul>`
      : `<div class="muted">None</div>`;

  const restorationErrorsHtml =
    report.restorationErrors.length > 0
      ? `<ul class="err-list">${report.restorationErrors.map((e) => `<li>${escapeHtml(e)}</li>`).join('')}</ul>`
      : `<div class="ok-text">All 6 restoration categories completed cleanly (0 errors).</div>`;

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1.0" />
  <title>ARC-065 Automated Reactor Lighting &amp; Material Diagnostic Report</title>
  <style>
    :root {
      --bg: #070707;
      --plane: #0a0a0a;
      --block: #101010;
      --border: #222222;
      --text: #f2f2f2;
      --muted: #9a9a9a;
      --accent: #ef4444;
      --ok: #22c55e;
      --warn: #f59e0b;
      --err: #ef4444;
    }
    * { box-sizing: border-box; }
    body {
      margin: 0;
      padding: 24px;
      background: var(--bg);
      color: var(--text);
      font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, sans-serif;
      line-height: 1.45;
    }
    h1, h2, h3 { margin: 0 0 8px 0; font-weight: 600; }
    .container { max-width: 1440px; margin: 0 auto; display: flex; flex-direction: column; gap: 24px; }
    .panel { background: var(--plane); border: 1px solid var(--border); border-radius: 12px; padding: 18px; }
    .top-bar { display: flex; flex-wrap: wrap; justify-content: space-between; align-items: center; gap: 12px; }
    .mono { font-family: ui-monospace, SFMono-Regular, Consolas, monospace; font-size: 12px; }
    .muted { color: var(--muted); font-size: 12px; }
    .ok-text { color: var(--ok); font-size: 12px; font-family: ui-monospace, monospace; }
    .badge {
      display: inline-block;
      padding: 4px 10px;
      border-radius: 6px;
      font-family: ui-monospace, monospace;
      font-size: 12px;
      font-weight: 700;
      border: 1px solid var(--border);
    }
    .badge-pass { background: rgba(34, 197, 94, 0.14); color: #4ade80; border-color: rgba(34, 197, 94, 0.4); }
    .badge-partial { background: rgba(245, 158, 11, 0.15); color: #fbbf24; border-color: rgba(245, 158, 11, 0.4); }
    .badge-fail { background: rgba(239, 68, 68, 0.16); color: #f87171; border-color: rgba(239, 68, 68, 0.45); }
    .badge-drift { background: rgba(245, 158, 11, 0.2); color: #fcd34d; border-color: rgba(245, 158, 11, 0.5); }
    .badge-pending, .badge-skipped { background: #161616; color: #a3a3a3; border-color: #303030; }
    .grid-stages { display: grid; grid-template-columns: repeat(auto-fit, minmax(400px, 1fr)); gap: 16px; }
    .stage-card { background: var(--block); border: 1px solid var(--border); border-radius: 10px; padding: 14px; display: flex; flex-direction: column; gap: 12px; }
    .stage-header { display: flex; justify-content: space-between; align-items: flex-start; gap: 10px; }
    .stage-idx { font-family: ui-monospace, monospace; font-size: 11px; color: var(--muted); }
    .stage-title { font-size: 15px; margin-top: 2px; }
    .stage-desc { font-size: 12px; color: var(--muted); margin: 2px 0 0 0; }
    .stage-media { background: #050505; border: 1px solid var(--border); border-radius: 8px; overflow: hidden; min-height: 220px; display: flex; align-items: center; justify-content: center; }
    .stage-img { width: 100%; height: auto; display: block; object-fit: contain; }
    .stage-img-placeholder { padding: 24px; text-align: center; font-family: ui-monospace, monospace; }
    .placeholder-status { font-size: 14px; font-weight: 700; color: #f87171; margin-bottom: 6px; }
    .placeholder-reason { font-size: 12px; color: var(--muted); }
    .meta-table, .data-table { width: 100%; border-collapse: collapse; font-family: ui-monospace, monospace; font-size: 11px; }
    .meta-table th, .meta-table td, .data-table th, .data-table td { border: 1px solid var(--border); padding: 6px 8px; text-align: left; vertical-align: top; }
    .meta-table th, .data-table th { color: var(--muted); background: #0c0c0c; width: 145px; font-weight: 600; }
    .err-cell { color: #f87171; }
    .warn-list, .err-list { margin: 4px 0 0 18px; padding: 0; font-family: ui-monospace, monospace; font-size: 12px; }
    .warn-list li { color: #fbbf24; }
    .err-list li { color: #f87171; }
  </style>
</head>
<body>
  <div class="container">
    <section class="panel">
      <div class="top-bar">
        <div>
          <div class="mono muted">A.R.C. REACTOR LOOKDEV &amp; PIPELINE DIAGNOSTICS</div>
          <h1>ARC-065 Automated Reactor Lighting &amp; Material Diagnostic Report</h1>
          <div class="mono muted">
            Report ID: ${escapeHtml(report.reportId)} · Generated: ${escapeHtml(report.generatedAtIso)} · Duration: ${escapeHtml(report.totalDurationMs)} ms · Build: v${escapeHtml(report.buildMeta.version)} (${escapeHtml(report.buildMeta.commit)} / ${escapeHtml(report.buildMeta.commitSource)})
          </div>
        </div>
        <div style="display:flex; gap:8px; align-items:center;">
          <span class="badge ${overallClass}">OVERALL: ${escapeHtml(report.overallStatus)}</span>
          <span class="badge ${restClass}">RESTORATION: ${escapeHtml(report.restorationStatus)}</span>
        </div>
      </div>
    </section>

    <section class="panel">
      <h2>1. System, GPU &amp; Baseline Runtime Configuration</h2>
      <table class="meta-table">
        <tbody>
          <tr><th>GPU Vendor / Renderer</th><td>${escapeHtml(report.gpuInfo.vendor)} · ${escapeHtml(report.gpuInfo.renderer)}</td></tr>
          <tr><th>WebGL Capabilities</th><td>Version: ${escapeHtml(report.gpuInfo.webglVersion)} | SoftwareGL: ${escapeHtml(report.gpuInfo.isSoftwareGl)} | HalfFloat: ${escapeHtml(report.gpuInfo.supportsHalfFloatColorBuffer)} | MaxSamples: ${escapeHtml(report.gpuInfo.maxSamples)} | MaxAniso: ${escapeHtml(report.gpuInfo.maxAnisotropy)} | MaxTex: ${escapeHtml(report.gpuInfo.maxTextureSize)}</td></tr>
          <tr><th>Baseline Preset / Tier</th><td>Preset: ${escapeHtml(report.baselineConfig.preset)} | Quality Tier: ${escapeHtml(report.baselineConfig.qualityTier)} | Showcase: ${escapeHtml(report.baselineConfig.showcaseActive)} | Baseline Runtime Available: ${escapeHtml(report.baselineRuntimeAvailable)}</td></tr>
          <tr><th>Baseline Snapshot</th><td>${escapeHtml(formatConfigSummary(report.baselineConfig))}</td></tr>
          <tr><th>Config Drift Detected</th><td>${escapeHtml(report.configDriftDetected)}</td></tr>
          <tr><th>Restoration Status</th><td>${restorationErrorsHtml}</td></tr>
          <tr><th>Warnings</th><td>${warningsHtml}</td></tr>
        </tbody>
      </table>
    </section>

    <section class="panel">
      <h2>2. Five-Stage Visual &amp; Telemetry Comparison</h2>
      <div class="grid-stages">
        ${stageCardsHtml}
      </div>
    </section>

    <section class="panel">
      <h2>3. Seven-Material PBR Surface Audit</h2>
      ${pbrTableHtml}
    </section>
  </div>
</body>
</html>`;
}

/**
 * Triggers a browser Blob download of the self-contained HTML diagnostic report.
 */
export function downloadReactorDiagnosticsHtmlReport(
  report: ReactorDiagnosticsSuiteReport
): string {
  const html = buildReactorDiagnosticsHtmlReport(report);
  if (typeof document === 'undefined' || typeof Blob === 'undefined' || typeof URL === 'undefined') {
    return html;
  }
  const blob = new Blob([html], { type: 'text/html;charset=utf-8' });
  const url = URL.createObjectURL(blob);
  const safeTs = report.generatedAtIso.replace(/[:.]/g, '-');
  const filename = `reactor-diagnostics-report-${safeTs}.html`;
  try {
    const link = document.createElement('a');
    link.href = url;
    link.download = filename;
    link.style.display = 'none';
    document.body?.appendChild(link);
    link.click();
    document.body?.removeChild(link);
  } finally {
    setTimeout(() => {
      try {
        URL.revokeObjectURL(url);
      } catch {}
    }, 1000);
  }
  return html;
}
