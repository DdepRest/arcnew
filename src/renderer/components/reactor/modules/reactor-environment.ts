import * as THREE from 'three';
import type { GraphicsPmremQuality } from '../../../features/settings/logic/graphics-presets';

export interface PmremApplyReport {
  applySeq: number;
  quality: GraphicsPmremQuality;
  cacheHit: boolean;
  rebound: boolean;
  applyMs: number;
  generationMs: number;
  appliedAtMs: number;
}

export interface ReactorStudioEnvironment {
  applyQuality: (quality: GraphicsPmremQuality) => THREE.Texture;
  getCurrentTexture: () => THREE.Texture | null;
  getCurrentQuality?: () => GraphicsPmremQuality | null;
  isQualityCached?: (quality: GraphicsPmremQuality) => boolean;
  getLastApplyReport?: () => PmremApplyReport | null;
  dispose: () => void;
}

/**
 * Builds an offline procedural studio softbox environment scene designed
 * specifically for dark brushed titanium, anodized black metal, and smoked optical glass.
 */
export function buildStudioSoftboxScene(quality: GraphicsPmremQuality): THREE.Scene {
  const envScene = new THREE.Scene();
  envScene.background = new THREE.Color(0x030406);

  const isHigh = quality === 'high';
  const isEco = quality === 'eco';
  const masterGain = isHigh ? 0.75 : isEco ? 0.56 : 0.67;

  const addPanel = (
    w: number,
    h: number,
    colorHex: number,
    intensity: number,
    pos: [number, number, number],
    lookAt: [number, number, number] = [0, 0, 0]
  ) => {
    const geo = new THREE.PlaneGeometry(w, h);
    const col = new THREE.Color(colorHex).multiplyScalar(intensity * masterGain);
    const mat = new THREE.MeshBasicMaterial({ color: col, side: THREE.DoubleSide });
    const mesh = new THREE.Mesh(geo, mat);
    mesh.position.set(pos[0], pos[1], pos[2]);
    mesh.lookAt(lookAt[0], lookAt[1], lookAt[2]);
    envScene.add(mesh);
  };

  // 1. Overhead grazing architectural strip (sculpts upper bridge & bevels without washing flat +Z faces)
  addPanel(13, 4.6, 0xdce0e8, 0.94, [-2.8, 11.8, 6.4]);

  // 2. Left grazing studio strip (reveals 210° diagonal armor planes & chamfers)
  addPanel(4.4, 12.5, 0xcfd5e0, 0.78, [-12.8, -2.8, 7.0]);

  // 3. Right grazing studio strip (reveals 330° diagonal armor planes & dark copper contacts)
  addPanel(4.2, 11.5, 0xd6cfc8, 0.63, [12.8, -2.8, 6.6]);

  // 4. Restrained obsidian-crimson ventral bounce panel (prevents underside crush with dark red environmental accent)
  addPanel(13, 4.5, 0x5c1a22, 0.58, [0, -12.0, 5.5]);

  // 5a. Asymmetric upper-left frontal softbox (creates satin gradient across +Z obsidian armor)
  addPanel(7.6, 3.8, 0xcbd2dc, 0.40, [-5.2, 4.4, 17.2]);

  // 5b. Restrained lower-right frontal fill counter-ribbon (preserves deep asymmetric falloff)
  addPanel(5.4, 2.0, 0xc6c0ba, 0.10, [7.2, -6.2, 15.8]);

  if (!isEco) {
    // 6. Upper-right neutral rim bar for smoked glass Fresnel & dark bevel edge separation
    addPanel(11, 2.0, 0xd8dde6, isHigh ? 0.96 : 0.80, [6.5, 7.5, -9.5]);

    // 7. Back-left rim bar separating obsidian outer silhouette from deep black space
    addPanel(2.3, 11, 0xcbd2dc, isHigh ? 0.86 : 0.72, [-10.5, -2.5, -9.0]);

    // 8. Restrained dark-crimson crown accent (replaces white razor glare strip in Balanced & Cinematic)
    addPanel(11.0, 2.2, 0x6e121c, isHigh ? 0.78 : 0.62, [0, 13.2, 2.2]);
  }

  return envScene;
}

function disposeEnvScene(envScene: THREE.Scene): void {
  envScene.traverse((obj) => {
    const mesh = obj as THREE.Mesh;
    if (mesh.geometry) mesh.geometry.dispose();
    if (mesh.material) {
      if (Array.isArray(mesh.material)) mesh.material.forEach((m) => m.dispose());
      else mesh.material.dispose();
    }
  });
  envScene.clear();
}

/**
 * Manages cached Studio Softbox PMREM RenderTargets keyed by pmremQuality.
 * Never regenerated per frame or on theme color switch.
 */
export function createReactorStudioEnvironment(
  renderer: THREE.WebGLRenderer,
  scene: THREE.Scene
): ReactorStudioEnvironment {
  const pmremGenerator = new THREE.PMREMGenerator(renderer);
  pmremGenerator.compileEquirectangularShader();

  const getNowMs = (): number => (typeof performance !== 'undefined' ? performance.now() : Date.now());
  const targetCache = new Map<GraphicsPmremQuality, THREE.WebGLRenderTarget>();
  let currentQuality: GraphicsPmremQuality | null = null;
  let applySeq = 0;
  let lastApplyReport: PmremApplyReport | null = null;
  let disposed = false;

  const sigmaByQuality: Record<GraphicsPmremQuality, number> = {
    eco: 0.078,
    standard: 0.058,
    high: 0.044,
  };

  const applyQuality = (quality: GraphicsPmremQuality): THREE.Texture => {
    const t0 = getNowMs();
    let rt = targetCache.get(quality);
    const cacheHit = Boolean(rt);
    let generationMs = 0;

    if (!rt) {
      const genStart = getNowMs();
      const studioScene = buildStudioSoftboxScene(quality);
      rt = pmremGenerator.fromScene(studioScene, sigmaByQuality[quality]);
      disposeEnvScene(studioScene);
      targetCache.set(quality, rt);
      generationMs = Math.max(0, getNowMs() - genStart);
    }

    const alreadyBound = currentQuality === quality && scene.environment === rt.texture;
    if (!alreadyBound) {
      currentQuality = quality;
      scene.environment = rt.texture;
    }

    const appliedAtMs = getNowMs();
    applySeq += 1;
    lastApplyReport = {
      applySeq,
      quality,
      cacheHit,
      rebound: !alreadyBound,
      applyMs: Math.max(0, appliedAtMs - t0),
      generationMs,
      appliedAtMs,
    };
    return rt.texture;
  };

  const getCurrentTexture = (): THREE.Texture | null => {
    if (!currentQuality) return null;
    return targetCache.get(currentQuality)?.texture ?? null;
  };

  const getCurrentQuality = (): GraphicsPmremQuality | null => currentQuality;

  const isQualityCached = (quality: GraphicsPmremQuality): boolean => targetCache.has(quality);

  const getLastApplyReport = (): PmremApplyReport | null =>
    lastApplyReport ? { ...lastApplyReport } : null;

  const dispose = () => {
    if (disposed) return;
    disposed = true;
    if (scene.environment === getCurrentTexture()) {
      scene.environment = null;
    }
    targetCache.forEach((rt) => {
      try { rt.dispose(); } catch {}
    });
    targetCache.clear();
    try { pmremGenerator.dispose(); } catch {}
  };

  return {
    applyQuality,
    getCurrentTexture,
    getCurrentQuality,
    isQualityCached,
    getLastApplyReport,
    dispose,
  };
}
