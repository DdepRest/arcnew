import { spawn, execFileSync } from 'child_process';
import * as path from 'path';
import * as fs from 'fs';
import * as os from 'os';
import { app } from 'electron';
import { isValidSileroModelFile } from './python_sync.util';

export const SILERO_PACKAGED_MODEL_REL_PATH = path.join('resources', 'models', 'silero-v5', 'v5_6_ru.pt');

export interface ResolvedPython {
  exe: string;
  kind: 'python-embed' | 'silero-env' | 'system';
}

export function getPythonServerPath(relativePath: string): string {
  const isDev = !app?.isPackaged || process.env.NODE_ENV === 'development';
  const appPath = app?.getAppPath ? app.getAppPath() : process.cwd();
  const resPath = process.resourcesPath || path.join(appPath, '..');
  const possiblePaths = isDev
    ? [path.join(process.cwd(), relativePath), path.join(appPath, relativePath), path.join(resPath, relativePath)]
    : [path.join(resPath, relativePath), path.join(appPath, '..', relativePath), path.join(process.cwd(), relativePath), path.join(appPath, relativePath)];
  for (const p of possiblePaths) {
    if (p && fs.existsSync(p)) return p;
  }
  return isDev ? path.join(process.cwd(), relativePath) : path.join(resPath, relativePath);
}

export function resolveSileroModelPathWithLookup(getPathFn: (rel: string) => string): string | null {
  const envModel = process.env.ARC_SILERO_MODEL_PATH?.trim();
  if (envModel && isValidSileroModelFile(envModel)) return envModel;
  const relCandidates = [
    SILERO_PACKAGED_MODEL_REL_PATH,
    path.join('models', 'silero-v5', 'v5_6_ru.pt'),
    path.join('data', 'models', 'silero-v5', 'v5_6_ru.pt'),
    path.join('data', 'v5_6_ru.pt'),
    path.join('Voice', 'models', 'v5_6_ru.pt'),
    path.join('Voice', 'models', 'silero-v5', 'v5_6_ru.pt'),
    'v5_6_ru.pt'
  ];
  for (const rel of relCandidates) {
    const resolved = getPathFn(rel);
    if (resolved && isValidSileroModelFile(resolved)) return resolved;
  }
  try {
    const userModel = app?.getPath ? path.join(app.getPath('userData'), 'models', 'silero-v5', 'v5_6_ru.pt') : '';
    if (userModel && isValidSileroModelFile(userModel)) return userModel;
  } catch {}
  if (!process.env.VITEST) {
    const appData = process.env.APPDATA || '';
    const localAppData = process.env.LOCALAPPDATA || '';
    const home = os.homedir();
    const extra = [
      appData ? path.join(appData, 'a.r.c.', 'models', 'silero-v5', 'v5_6_ru.pt') : '',
      appData ? path.join(appData, 'A.R.C.', 'models', 'silero-v5', 'v5_6_ru.pt') : '',
      appData ? path.join(appData, 'Electron', 'models', 'silero-v5', 'v5_6_ru.pt') : '',
      localAppData ? path.join(localAppData, 'ARC_Voice', 'models', 'silero-v5', 'v5_6_ru.pt') : '',
      path.join(home, '.cache', 'torch', 'hub', 'snakers4_silero-models_master', 'v5_6_ru.pt'),
      path.join(home, '.cache', 'torch', 'hub', 'checkpoints', 'v5_6_ru.pt')
    ];
    for (const c of extra) {
      if (c && isValidSileroModelFile(c)) return c;
    }
  }
  return null;
}

export function resolvePythonExeWithLookup(getPathFn: (rel: string) => string): ResolvedPython | null {
  const isWin = process.platform === 'win32';
  const embedSub = isWin ? path.join('python-embed', 'python.exe') : path.join('python-embed', 'bin', 'python3');
  const resEmbed = getPathFn(path.join('resources', embedSub));
  if (resEmbed && fs.existsSync(resEmbed)) return { exe: resEmbed, kind: 'python-embed' };
  const directEmbed = getPathFn(embedSub);
  if (directEmbed && fs.existsSync(directEmbed)) return { exe: directEmbed, kind: 'python-embed' };
  try {
    const userEmbed = app?.getPath ? path.join(app.getPath('userData'), embedSub) : '';
    if (userEmbed && fs.existsSync(userEmbed)) return { exe: userEmbed, kind: 'python-embed' };
  } catch {}
  const venvRel = isWin ? path.join('silero_env', 'Scripts', 'python.exe') : path.join('silero_env', 'bin', 'python');
  const venvExe = getPathFn(venvRel);
  if (venvExe && fs.existsSync(venvExe)) return { exe: venvExe, kind: 'silero-env' };
  try {
    const userVenv = app?.getPath ? path.join(app.getPath('userData'), venvRel) : '';
    if (userVenv && fs.existsSync(userVenv)) return { exe: userVenv, kind: 'silero-env' };
  } catch {}
  let candidate: string | null = null;
  try {
    if (isWin) {
      const whereOut = execFileSync('where.exe', ['python'], { encoding: 'utf-8', timeout: 3000 });
      const valid = whereOut.split(/\r?\n/).map(l => l.trim()).filter(l => l && !l.toLowerCase().includes('windowsapps'));
      if (valid.length > 0) candidate = valid[0];
    } else {
      const whichOut = execFileSync('which', ['python3'], { encoding: 'utf-8', timeout: 3000 }).trim();
      if (whichOut) candidate = whichOut;
    }
  } catch {}
  if (candidate && fs.existsSync(candidate)) {
    try {
      const testOut = execFileSync(candidate, ['-c', 'print(1)'], { encoding: 'utf-8', timeout: 3000, stdio: 'pipe' });
      if (testOut.trim() === '1') return { exe: candidate, kind: 'system' };
    } catch {}
  }
  return null;
}

export function createPythonVenvAsync(pythonExe: string, envPath: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const child = spawn(pythonExe, ['-m', 'venv', envPath], { shell: false, windowsHide: true, stdio: 'ignore' });
    child.once('error', reject);
    child.once('close', (code) => (code === 0 ? resolve() : reject(new Error(`venv exited with code ${code}`))));
  });
}
