#!/usr/bin/env node
/**
 * ARC-065 Production Bundle Verification Script
 * Scans compiled code and markup files in `out/renderer` (.js, .mjs, .cjs, .html, .css),
 * excluding `.map` source maps and binary assets, to guarantee that all ARC-065 DEV-only
 * diagnostic UI, runner, report builder, and automation controller signatures are stripped.
 */

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ALLOWED_EXTENSIONS = new Set(['.js', '.mjs', '.cjs', '.html', '.css']);

export const FORBIDDEN_ARC065_PROD_SIGNATURES = [
  'useReactorDiagnosticsRunner',
  'buildReactorDiagnosticsHtmlReport',
  'downloadReactorDiagnosticsHtmlReport',
  'ReactorDiagnosticsPanel',
  'reactor-diagnostics-panel',
  'run-reactor-diagnostic-btn',
  'Run Reactor Diagnostic',
  'ARC-065 Automated Reactor Lighting & Material Diagnostic Report',
  '__reactorStage1Debug',
  'applyAutomatedStageMode',
  'beginAutomatedRun',
  'restoreAutomatedRun',
  'acquireRenderLease',
];

export function collectTargetFiles(dirPath, acc = []) {
  if (!fs.existsSync(dirPath)) return acc;
  const entries = fs.readdirSync(dirPath, { withFileTypes: true });
  for (const entry of entries) {
    const fullPath = path.join(dirPath, entry.name);
    if (entry.isDirectory()) {
      collectTargetFiles(fullPath, acc);
    } else if (entry.isFile()) {
      if (entry.name.endsWith('.map')) continue;
      const ext = path.extname(entry.name).toLowerCase();
      if (ALLOWED_EXTENSIONS.has(ext)) {
        acc.push(fullPath);
      }
    }
  }
  return acc;
}

export function verifyProductionBundleDir(rendererOutDir) {
  if (!fs.existsSync(rendererOutDir)) {
    return {
      ok: false,
      scannedFiles: 0,
      jsFiles: 0,
      violations: [`Output directory does not exist: ${rendererOutDir}`],
    };
  }

  const files = collectTargetFiles(rendererOutDir);
  const jsFiles = files.filter((f) => {
    const ext = path.extname(f).toLowerCase();
    return ext === '.js' || ext === '.mjs' || ext === '.cjs';
  });

  if (jsFiles.length === 0) {
    return {
      ok: false,
      scannedFiles: files.length,
      jsFiles: 0,
      violations: [`No compiled JavaScript files found in ${rendererOutDir}`],
    };
  }

  const violations = [];
  for (const filePath of files) {
    const content = fs.readFileSync(filePath, 'utf8');
    for (const signature of FORBIDDEN_ARC065_PROD_SIGNATURES) {
      if (content.includes(signature)) {
        const rel = path.relative(rendererOutDir, filePath);
        violations.push(`Forbidden ARC-065 DEV signature "${signature}" found in ${rel}`);
      }
    }
  }

  return {
    ok: violations.length === 0,
    scannedFiles: files.length,
    jsFiles: jsFiles.length,
    violations,
  };
}

const isMainExecution =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(fileURLToPath(import.meta.url));

if (isMainExecution) {
  const targetDir = path.resolve(process.cwd(), 'out/renderer');
  const result = verifyProductionBundleDir(targetDir);
  if (!result.ok) {
    console.error('[ARC-065 Prod Bundle Check] FAILED:');
    for (const v of result.violations) {
      console.error(`  - ${v}`);
    }
    process.exit(1);
  }
  console.log(
    `[ARC-065 Prod Bundle Check] PASS: Scanned ${result.scannedFiles} files (${result.jsFiles} JS assets) in out/renderer — 0 ARC-065 DEV signatures found.`
  );
}
