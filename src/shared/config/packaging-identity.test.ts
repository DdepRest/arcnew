import { describe, expect, it } from 'vitest';
import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { spawnSync } from 'child_process';
import { createRequire } from 'module';
import Jimp from 'jimp';
import { resolveAppWindowIconPath } from '../../main/utils/app-icon.util';

const REPO_ROOT = path.resolve(__dirname, '../../..');
const GENERATOR_SCRIPT = path.join(REPO_ROOT, 'scripts', 'generate-arc-icons.cjs');
const PNG_MAGIC = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const EXPECTED_ICO_SIZES = [16, 24, 32, 48, 64, 128, 256];

const nodeRequire = createRequire(import.meta.url);

type SchemaValidatorFn = (schema: unknown, data: unknown, config?: { name?: string }) => void;

interface AppBuilderScheme {
  definitions?: {
    WindowsConfiguration?: {
      properties?: Record<string, unknown>;
    };
  };
}

function sha256File(filePath: string): string {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function assertRgbaPngHeader(buf: Buffer, expectedWidth: number, expectedHeight: number): void {
  expect(buf.length).toBeGreaterThan(33);
  expect(buf.subarray(0, 8).equals(PNG_MAGIC)).toBe(true);
  expect(buf.subarray(12, 16).toString('ascii')).toBe('IHDR');
  expect(buf.readUInt32BE(16)).toBe(expectedWidth);
  expect(buf.readUInt32BE(20)).toBe(expectedHeight);
  // 32-bit RGBA PNG: bit depth = 8, color type = 6
  expect(buf.readUInt8(24)).toBe(8);
  expect(buf.readUInt8(25)).toBe(6);
}

async function assertDecodedRgbaPngTransparency(buf: Buffer, expectedSize: number): Promise<void> {
  assertRgbaPngHeader(buf, expectedSize, expectedSize);
  const img = await Jimp.read(buf);
  expect(img.bitmap.width).toBe(expectedSize);
  expect(img.bitmap.height).toBe(expectedSize);

  const last = expectedSize - 1;
  const corners: Array<[number, number]> = [
    [0, 0],
    [last, 0],
    [0, last],
    [last, last],
  ];
  for (const [cx, cy] of corners) {
    const rgba = Jimp.intToRGBA(img.getPixelColor(cx, cy));
    expect(rgba.a).toBe(0);
  }

  const mid = Math.floor(expectedSize / 2);
  const centerRgba = Jimp.intToRGBA(img.getPixelColor(mid, mid));
  expect(centerRgba.a).toBe(255);

  if (expectedSize >= 64) {
    const insetSample = Math.floor(expectedSize * 0.35);
    const interiorRgba = Jimp.intToRGBA(img.getPixelColor(insetSample, mid));
    expect(interiorRgba.a).toBe(255);
  }
}

async function assertMultiResolutionRgbaIco(buf: Buffer): Promise<void> {
  expect(buf.length).toBeGreaterThan(1024);
  expect(buf.readUInt16LE(0)).toBe(0); // idReserved
  expect(buf.readUInt16LE(2)).toBe(1); // idType = ICO
  const count = buf.readUInt16LE(4);
  expect(count).toBe(EXPECTED_ICO_SIZES.length);

  const foundSizes: number[] = [];
  for (let i = 0; i < count; i++) {
    const entryOffset = 6 + i * 16;
    const rawW = buf.readUInt8(entryOffset + 0);
    const rawH = buf.readUInt8(entryOffset + 1);
    const w = rawW === 0 ? 256 : rawW;
    const h = rawH === 0 ? 256 : rawH;
    const planes = buf.readUInt16LE(entryOffset + 4);
    const bitCount = buf.readUInt16LE(entryOffset + 6);
    const bytesInRes = buf.readUInt32LE(entryOffset + 8);
    const imageOffset = buf.readUInt32LE(entryOffset + 12);

    expect(w).toBe(h);
    expect(planes).toBe(1);
    expect(bitCount).toBe(32);
    expect(bytesInRes).toBeGreaterThan(64);
    expect(imageOffset + bytesInRes).toBeLessThanOrEqual(buf.length);

    const frameBuf = buf.subarray(imageOffset, imageOffset + bytesInRes);
    await assertDecodedRgbaPngTransparency(frameBuf, w);
    foundSizes.push(w);
  }

  expect(foundSizes).toEqual(EXPECTED_ICO_SIZES);
}

describe('S3-12 & ARC-069 Packaging Identity, Schema, Icons & Metadata', () => {
  it('declares owner-approved metadata, unsigned policy, NSIS identity, and valid icon references in package.json', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));

    expect(pkg.author).toBe('DdepRest');
    expect(pkg.homepage).toBe('https://github.com/DdepRest/arcnew');
    expect(pkg.repository?.url).toBe('https://github.com/DdepRest/arcnew.git');
    expect(pkg.bugs?.url).toBe('https://github.com/DdepRest/arcnew/issues');
    expect(pkg.dependencies).not.toHaveProperty('jimp');
    expect(pkg.devDependencies?.jimp).toBe('^0.22.12');
    expect(pkg.devDependencies?.['electron-builder']).toBe('26.15.3');
    expect(Object.keys(pkg.dependencies || {}).length).toBe(19);

    expect(pkg.build.appId).toBe('com.arc.cognitive');
    expect(pkg.build.productName).toBe('A.R.C.');
    expect(pkg.build.copyright).toContain('DdepRest');
    expect(pkg.build.directories.buildResources).toBe('build');

    expect(pkg.build.win.icon).toBe('build/icon.ico');
    expect(pkg.build.win.requestedExecutionLevel).toBe('asInvoker');
    expect(pkg.build.win.signExecutable).toBe(false);
    expect(pkg.build.win.verifyUpdateCodeSignature).toBe(false);
    expect(pkg.build.win).not.toHaveProperty('publisherName');
    expect(pkg.build.win).not.toHaveProperty('signtoolOptions');
    expect(pkg.build.win).not.toHaveProperty('azureSignOptions');
    expect(pkg.build.win.forceCodeSigning).not.toBe(true);
    expect(pkg.build.win.signAndEditExecutable).not.toBe(false);

    expect(pkg.build.nsis.installerIcon).toBe('build/icon.ico');
    expect(pkg.build.nsis.uninstallerIcon).toBe('build/icon.ico');
    expect(pkg.build.nsis.installerHeaderIcon).toBe('build/icon.ico');
    expect(pkg.build.nsis.shortcutName).toBe('A.R.C.');
    expect(pkg.build.nsis.deleteAppDataOnUninstall).toBe(false);
    expect(pkg.build.nsis.createDesktopShortcut).toBe(true);
    expect(pkg.build.nsis.createStartMenuShortcut).toBe(true);

    const extraResources = Array.isArray(pkg.build.extraResources) ? pkg.build.extraResources : [];
    expect(extraResources).toEqual(
      expect.arrayContaining([expect.objectContaining({ from: 'build/icon.png', to: 'icon.png' })])
    );
    expect(fs.existsSync(path.join(REPO_ROOT, 'build', 'icon.png'))).toBe(true);
    expect(fs.existsSync(path.join(REPO_ROOT, pkg.build.win.icon))).toBe(true);
    expect(fs.existsSync(path.join(REPO_ROOT, pkg.build.nsis.installerIcon))).toBe(true);
    expect(fs.existsSync(path.join(REPO_ROOT, pkg.build.nsis.uninstallerIcon))).toBe(true);
    expect(fs.existsSync(path.join(REPO_ROOT, pkg.build.nsis.installerHeaderIcon))).toBe(true);
  });

  it('validates package.json#build against the installed electron-builder / app-builder-lib 26.15.3 schema', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const ebPkg = nodeRequire('electron-builder/package.json') as { version: string };
    const ablPkg = nodeRequire('app-builder-lib/package.json') as { version: string };
    const scheme = nodeRequire('app-builder-lib/scheme.json') as AppBuilderScheme;
    // Internal schema validator path tied to resolved app-builder-lib@26.15.3
    const { validateSchema } = nodeRequire('app-builder-lib/out/util/config/schemaValidator') as {
      validateSchema: SchemaValidatorFn;
    };

    expect(ebPkg.version).toBe('26.15.3');
    expect(ablPkg.version).toBe('26.15.3');
    expect(typeof validateSchema).toBe('function');

    // Positive: live corrected build configuration passes schema validation
    expect(() => validateSchema(scheme, pkg.build, { name: 'electron-builder' })).not.toThrow();

    // Positive: signExecutable is an explicitly supported WindowsConfiguration property
    const winProps = scheme.definitions?.WindowsConfiguration?.properties ?? {};
    expect(Object.prototype.hasOwnProperty.call(winProps, 'signExecutable')).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(winProps, 'publisherName')).toBe(false);

    // Negative: reintroducing unsupported build.win.publisherName must fail schema validation
    const withUnsupportedPublisher = JSON.parse(JSON.stringify(pkg.build));
    withUnsupportedPublisher.win.publisherName = 'DdepRest';
    expect(() => validateSchema(scheme, withUnsupportedPublisher, { name: 'electron-builder' })).toThrow(
      /Invalid configuration object/i
    );
  });

  it('provides a valid 512x512 32-bit RGBA PNG application icon with transparent corners at build/icon.png', async () => {
    const pngPath = path.join(REPO_ROOT, 'build', 'icon.png');
    expect(fs.existsSync(pngPath)).toBe(true);

    const buf = fs.readFileSync(pngPath);
    await assertDecodedRgbaPngTransparency(buf, 512);
  });

  it('provides a valid multi-resolution 32-bit RGBA Windows ICO at build/icon.ico covering 16..256 px', async () => {
    const icoPath = path.join(REPO_ROOT, 'build', 'icon.ico');
    expect(fs.existsSync(icoPath)).toBe(true);

    const buf = fs.readFileSync(icoPath);
    await assertMultiResolutionRgbaIco(buf);
  });

  it('generates byte-identical PNG and ICO outputs across two independent Node.js --brand-emblem CLI processes', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'arc069-brand-det-'));
    const outA = path.join(tmpRoot, 'run-a');
    const outB = path.join(tmpRoot, 'run-b');

    try {
      const resA = spawnSync(process.execPath, [GENERATOR_SCRIPT, '--brand-emblem', outA], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      expect(resA.status, `CLI run A failed: ${resA.stderr}`).toBe(0);

      const resB = spawnSync(process.execPath, [GENERATOR_SCRIPT, '--brand-emblem', outB], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      expect(resB.status, `CLI run B failed: ${resB.stderr}`).toBe(0);

      const pngA = path.join(outA, 'icon.png');
      const pngB = path.join(outB, 'icon.png');
      const icoA = path.join(outA, 'icon.ico');
      const icoB = path.join(outB, 'icon.ico');

      expect(sha256File(pngA)).toBe(sha256File(pngB));
      expect(sha256File(icoA)).toBe(sha256File(icoB));

      await assertDecodedRgbaPngTransparency(fs.readFileSync(pngA), 512);
      await assertMultiResolutionRgbaIco(fs.readFileSync(icoA));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 30000);

  it('preserves existing <source-image> <output-dir> CLI compatibility via real child process execution', async () => {
    const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'arc069-src-cli-'));
    const srcPng = path.join(tmpRoot, 'source-master.png');
    const outDir = path.join(tmpRoot, 'out');

    try {
      const dummy = new Jimp(256, 256, 0x101010ff);
      await dummy.writeAsync(srcPng);

      const res = spawnSync(process.execPath, [GENERATOR_SCRIPT, srcPng, outDir], {
        cwd: REPO_ROOT,
        encoding: 'utf8',
      });
      expect(res.status, `Source-image CLI failed: ${res.stderr}`).toBe(0);

      await assertDecodedRgbaPngTransparency(fs.readFileSync(path.join(outDir, 'icon.png')), 512);
      await assertMultiResolutionRgbaIco(fs.readFileSync(path.join(outDir, 'icon.ico')));
    } finally {
      fs.rmSync(tmpRoot, { recursive: true, force: true });
    }
  }, 30000);

  it('includes SHA-256 hashes for both build/icon.ico and build/icon.png in generated CycloneDX SBOM', () => {
    const { generateSbom } = nodeRequire(path.join(REPO_ROOT, 'scripts', 'generate-sbom.cjs')) as {
      generateSbom: (opts?: { rootDir?: string }) => {
        bom: {
          components: Array<{ 'bom-ref'?: string; hashes?: Array<{ alg: string; content: string }> }>;
        };
      };
    };

    const { bom } = generateSbom({ rootDir: REPO_ROOT });
    for (const rel of ['build/icon.ico', 'build/icon.png']) {
      const comp = bom.components.find((c) => c['bom-ref'] === `asset:${rel}`);
      expect(comp, `SBOM missing component asset:${rel}`).toBeDefined();
      const shaEntry = comp?.hashes?.find((h) => h.alg === 'SHA-256');
      expect(shaEntry?.content).toBe(sha256File(path.join(REPO_ROOT, rel)));
    }
  });

  it('resolves window icon path safely in dev and packaged modes without throwing when missing', () => {
    const devResolved = resolveAppWindowIconPath({
      isPackaged: false,
      mainDir: path.join(REPO_ROOT, 'out', 'main'),
      cwd: REPO_ROOT,
    });
    expect(devResolved).toBe(path.join(REPO_ROOT, 'build', 'icon.png'));

    const packagedResolved = resolveAppWindowIconPath({
      isPackaged: true,
      resourcesPath: '/mock/resources',
      existsSync: (p) => p === path.join('/mock/resources', 'icon.png'),
    });
    expect(packagedResolved).toBe(path.join('/mock/resources', 'icon.png'));

    const missingResolved = resolveAppWindowIconPath({
      isPackaged: true,
      resourcesPath: '/nonexistent',
      existsSync: () => false,
    });
    expect(missingResolved).toBeUndefined();
  });

  it('keeps THIRD_PARTY_NOTICES.md synchronized with all direct runtime dependencies in package.json', () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO_ROOT, 'package.json'), 'utf8'));
    const notices = fs.readFileSync(path.join(REPO_ROOT, 'THIRD_PARTY_NOTICES.md'), 'utf8');
    const deps = Object.keys(pkg.dependencies || {});

    expect(notices).toContain(`The following ${deps.length} packages`);
    for (const dep of deps) {
      expect(notices).toContain(`| \`${dep}\` |`);
    }
    expect(notices).not.toContain('| `glob` |');
    expect(notices).toContain('CC BY-NC-SA 4.0');
  });

  it('includes honest Windows Authenticode & PE VersionInfo verification scripts and two-stage release workflow', () => {
    const verifier = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'verify-win-artifacts.ps1'), 'utf8');
    const sigHelper = fs.readFileSync(path.join(REPO_ROOT, 'scripts', 'verify-win-signature.ps1'), 'utf8');
    const releaseYml = fs.readFileSync(path.join(REPO_ROOT, '.github', 'workflows', 'release.yml'), 'utf8');

    expect(verifier).toContain('verify-win-signature.ps1');
    expect(verifier).toContain('-RequireSigned');
    expect(verifier).toContain('ARTIFACT_VERIFICATION.json');
    expect(sigHelper).toContain('Get-AuthenticodeSignature');
    expect(sigHelper).toContain('TRUSTED_SIGNED');
    expect(sigHelper).toContain('UNSIGNED');
    expect(sigHelper).toContain('INVALID_OR_UNTRUSTED');

    // Stage 1: prepare-draft-release creates/updates a Draft release only
    expect(releaseYml).toContain('prepare-draft-release:');
    expect(releaseYml).toContain('--draft');
    // Stage 2: publish-release validates 8-gate QA bundle, deletes private QA zip, and flips draft=false
    expect(releaseYml).toContain('publish-release:');
    expect(releaseYml).toContain('--verify-release-gate');
    expect(releaseYml).toContain('--authenticated-owner');
    expect(releaseYml).toContain('gh release delete-asset');
    expect(releaseYml).toContain('gh release edit "$TAG_NAME" --draft=false');
  });
});
