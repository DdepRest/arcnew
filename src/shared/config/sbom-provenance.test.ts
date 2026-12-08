import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

// eslint-disable-next-line @typescript-eslint/no-var-requires
const sbomGen = require('../../../scripts/generate-sbom.cjs');

const REPO_ROOT = path.resolve(__dirname, '../../..');

describe('S4-05 CycloneDX 1.5 SBOM & License Provenance', () => {
  it('generates a valid CycloneDX 1.5 JSON SBOM covering npm, Python Silero, pinned ML models, and local assets', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-sbom-test-'));
    try {
      const outPath = path.join(tmpDir, 'sbom-cyclonedx.json');
      const result = sbomGen.generateSbom({
        rootDir: REPO_ROOT,
        outputPath: outPath,
        commitSha: '1234567890abcdef1234567890abcdef12345678'
      });

      expect(fs.existsSync(outPath)).toBe(true);
      const parsed = JSON.parse(fs.readFileSync(outPath, 'utf8'));

      expect(parsed.bomFormat).toBe('CycloneDX');
      expect(parsed.specVersion).toBe('1.5');
      expect(parsed.serialNumber).toMatch(/^urn:uuid:/);
      expect(parsed.metadata.component.name).toBe('A.R.C.');
      expect(parsed.metadata.component.authors[0].name).toBe('DdepRest');

      // Explicit non-commercial release boundary due to bundled Silero TTS CC-BY-NC-SA-4.0
      const policyProp = parsed.metadata.component.properties.find(
        (p: { name: string }) => p.name === 'arc:distributionPolicy'
      );
      expect(policyProp?.value).toBe('non-commercial-open-source');

      // Every direct runtime dependency in package.json must appear in SBOM
      const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
      const npmNames = new Set(
        parsed.components
          .filter((c: { properties?: Array<{ name: string; value: string }> }) =>
            c.properties?.some((p) => p.name === 'arc:ecosystem' && p.value === 'npm')
          )
          .map((c: { name: string }) => c.name)
      );
      for (const dep of Object.keys(pkg.dependencies || {})) {
        expect(npmNames.has(dep)).toBe(true);
      }

      // Python Silero runtime dependencies (9 core + 2 optional = 11)
      expect(result.counts.python).toBe(11);

      // Pinned ML models with SHA-256 and revisions
      const mlModels = parsed.components.filter((c: { type: string }) => c.type === 'machine-learning-model');
      expect(mlModels.length).toBeGreaterThanOrEqual(5);

      const silero = mlModels.find((m: { name: string }) => m.name === 'v5_6_ru.pt');
      expect(silero).toBeDefined();
      expect(silero.licenses[0].license.id).toBe('CC-BY-NC-SA-4.0');
      expect(silero.hashes[0].alg).toBe('SHA-256');
      expect(silero.hashes[0].content).toBe('04cc9b1d08ce38bcaa9d02c488d80d3e6806d17f7eaa7c95982f36a3cbf50b2e');
      expect(
        silero.properties.some((p: { name: string; value: string }) => p.name === 'arc:commercialUseAllowed' && p.value === 'false')
      ).toBe(true);

      // Bundled fonts & A.R.C. icon assets (4 font families + build/icon.ico + build/icon.png = 6)
      expect(result.counts.assets).toBe(6);
      const icoComp = parsed.components.find((c: { 'bom-ref': string }) => c['bom-ref'] === 'asset:build/icon.ico');
      const pngComp = parsed.components.find((c: { 'bom-ref': string }) => c['bom-ref'] === 'asset:build/icon.png');
      expect(icoComp).toBeDefined();
      expect(pngComp).toBeDefined();
      expect(icoComp.hashes[0].content).toMatch(/^[0-9a-f]{64}$/);
      expect(pngComp.hashes[0].content).toMatch(/^[0-9a-f]{64}$/);

      // Shipped runtime engine (Electron) must be included and categorized accurately
      const electronComp = parsed.components.find((c: { name: string }) => c.name === 'electron');
      expect(electronComp).toBeDefined();
      expect(electronComp.scope).toBe('required');
      expect(
        electronComp.properties.find((p: { name: string }) => p.name === 'arc:dependencyCategory')?.value
      ).toBe('shipped-runtime-engine');

      // Build-time optional packages must NOT appear in runtime SBOM
      for (const excluded of [
        '@esbuild/win32-x64',
        '@rollup/rollup-win32-x64-msvc',
        '@tailwindcss/oxide-win32-x64-msvc',
        'lightningcss-win32-x64-msvc',
        'jimp'
      ]) {
        expect(npmNames.has(excluded)).toBe(false);
      }

      // Runtime optional native packages (such as sherpa-onnx-win-x64) remain preserved as runtime-optional
      const npmComps = parsed.components.filter((c: { properties?: Array<{ name: string; value: string }> }) =>
        c.properties?.some((p) => p.name === 'arc:ecosystem' && p.value === 'npm')
      );
      const validCategories = new Set(['runtime-required', 'runtime-optional', 'shipped-runtime-engine']);
      for (const comp of npmComps) {
        const cat = comp.properties.find((p: { name: string }) => p.name === 'arc:dependencyCategory')?.value;
        expect(validCategories.has(cat)).toBe(true);
      }
      expect(
        npmComps.some((c: { name: string; properties: Array<{ name: string; value: string }> }) =>
          c.name.startsWith('sherpa-onnx-') &&
          c.properties.some((p) => p.name === 'arc:dependencyCategory' && p.value === 'runtime-optional')
        )
      ).toBe(true);

      // Total component count is dynamically consistent with sub-category sums
      expect(result.counts.total).toBe(
        result.counts.npm + result.counts.python + result.counts.mlModels + result.counts.assets
      );
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  it('fails closed when build/icon.ico or build/icon.png is missing, empty, or malformed', () => {
    const tmpIconDir = fs.mkdtempSync(path.join(os.tmpdir(), 'arc-sbom-icons-'));
    try {
      // Missing icons
      expect(() =>
        sbomGen.generateSbom({
          rootDir: REPO_ROOT,
          iconDir: tmpIconDir
        })
      ).toThrow(/Required packaging icon asset is missing: build\/icon\.ico/);

      // Copy valid icon.ico, leave icon.png missing
      fs.copyFileSync(path.join(REPO_ROOT, 'build', 'icon.ico'), path.join(tmpIconDir, 'icon.ico'));
      expect(() =>
        sbomGen.generateSbom({
          rootDir: REPO_ROOT,
          iconDir: tmpIconDir
        })
      ).toThrow(/Required packaging icon asset is missing: build\/icon\.png/);

      // Empty 0-byte icon.png
      fs.writeFileSync(path.join(tmpIconDir, 'icon.png'), Buffer.alloc(0));
      expect(() =>
        sbomGen.generateSbom({
          rootDir: REPO_ROOT,
          iconDir: tmpIconDir
        })
      ).toThrow(/empty \(0 bytes\): build\/icon\.png/);

      // Malformed non-PNG bytes in icon.png
      fs.writeFileSync(path.join(tmpIconDir, 'icon.png'), Buffer.from('not-a-valid-png-header-at-all'));
      expect(() =>
        sbomGen.generateSbom({
          rootDir: REPO_ROOT,
          iconDir: tmpIconDir
        })
      ).toThrow(/Malformed PNG header in required packaging icon asset: build\/icon\.png/);

      // Valid icon.png, malformed icon.ico
      fs.copyFileSync(path.join(REPO_ROOT, 'build', 'icon.png'), path.join(tmpIconDir, 'icon.png'));
      fs.writeFileSync(path.join(tmpIconDir, 'icon.ico'), Buffer.from('invalid-ico-header-bytes'));
      expect(() =>
        sbomGen.generateSbom({
          rootDir: REPO_ROOT,
          iconDir: tmpIconDir
        })
      ).toThrow(/Malformed ICO header in required packaging icon asset: build\/icon\.ico/);
    } finally {
      fs.rmSync(tmpIconDir, { recursive: true, force: true });
    }
  });

  it('documents the non-commercial Silero boundary and RC bundle checklist honestly', () => {
    const notices = fs.readFileSync(path.join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    const rcNotes = fs.readFileSync(path.join(REPO_ROOT, 'docs', 'release-notes-v1.0.12-rc.md'), 'utf8');
    const releaseYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'release.yml'), 'utf8');

    expect(notices).toContain('Non-Commercial Distribution Boundary');
    expect(notices).toContain('OFL-1.1');
    expect(rcNotes).toContain('UNSIGNED');
    expect(rcNotes).toContain('CC BY-NC-SA 4.0');
    expect(rcNotes).toContain('sbom-cyclonedx.json');
    expect(releaseYml).toContain('npm run generate:sbom');
    expect(releaseYml).toContain('dist/sbom-cyclonedx.json');
    expect(releaseYml).toContain('dist/ARTIFACT_VERIFICATION.json');
  });
});
