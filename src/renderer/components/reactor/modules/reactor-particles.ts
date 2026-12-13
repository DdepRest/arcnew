import * as THREE from "three";
import type { ReactorMaterials } from "./reactor-materials";
import {
  PARTICLE_LAYER_CAPACITIES,
  computeParticleLayerCounts,
  type ParticleLayerActiveCounts,
} from "./reactor-particle-flow";

export interface ReactorParticles {
  containmentLattice: THREE.LineSegments;
  dataNodes: THREE.Points;
  sparksSystem: THREE.Points;
  dustParticles: THREE.Points;
  bokehSystem: THREE.Points;
  energySparksSystem: THREE.Points;
  hudOrbitals: THREE.Group;
  hudLabels: THREE.Sprite[];
  applyParticleDensity: (density: number, useLegacyBudget?: boolean) => ParticleLayerActiveCounts;
  dispose: () => void;
}

export function createHUDLabel(text: string, position: THREE.Vector3): THREE.Sprite | undefined {
  const canvas = document.createElement("canvas");
  const ctx = canvas.getContext("2d");
  if (!ctx) return;
  canvas.width = 256;
  canvas.height = 64;
  ctx.fillStyle = "rgba(0,0,0,0)";
  ctx.fillRect(0, 0, 256, 64);
  ctx.font = text.length === 1 ? 'bold 48px "Inter", sans-serif' : 'bold 24px "Inter", sans-serif';
  ctx.fillStyle = "rgba(255,255,255,0.9)";
  ctx.textAlign = text.length === 1 ? "center" : "left";
  ctx.fillText(text, text.length === 1 ? 128 : 0, 45);

  const texture = new THREE.CanvasTexture(canvas);
  const material = new THREE.SpriteMaterial({ map: texture, transparent: true, opacity: 0 });
  const sprite = new THREE.Sprite(material);
  sprite.position.copy(position);
  sprite.scale.set(4, 1, 1);
  return sprite;
}

function createRadialParticleTexture(size: number, stops: Array<[number, string]>): THREE.CanvasTexture {
  const canvas = document.createElement("canvas");
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext("2d");
  if (ctx) {
    const c = size / 2;
    const grad = ctx.createRadialGradient(c, c, 0, c, c, c);
    for (const [offset, col] of stops) grad.addColorStop(offset, col);
    ctx.fillStyle = grad;
    ctx.fillRect(0, 0, size, size);
  }
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.needsUpdate = true;
  return tex;
}

function sampleFullScreenCell(index: number, cols: number, rows: number, halfW: number, halfH: number): [number, number] {
  const col = index % cols;
  const row = Math.floor(index / cols) % rows;
  const cellW = (halfW * 2) / cols;
  const cellH = (halfH * 2) / rows;
  let x = -halfW + (col + 0.12 + Math.random() * 0.76) * cellW;
  let y = -halfH + (row + 0.12 + Math.random() * 0.76) * cellH;
  if (x * x + y * y < 2.25) {
    const ang = Math.atan2(y, x);
    const pushR = 1.72 + Math.random() * 0.85;
    x = Math.cos(ang) * pushR;
    y = Math.sin(ang) * pushR;
  }
  return [x, y];
}

function resolveInitColor(arg2: unknown, arg3: unknown): THREE.Color {
  for (const candidate of [arg3, arg2]) {
    if (!candidate) continue;
    if (candidate instanceof THREE.Color) return candidate.clone();
    if (typeof candidate === "number") return new THREE.Color(candidate);
    if (typeof candidate === "object" && "currentColor" in (candidate as any)) {
      const c = (candidate as ReactorMaterials).currentColor;
      if (c instanceof THREE.Color) return c.clone();
    }
  }
  return new THREE.Color(0xef4444);
}

function resolveReactorGroup(scene: THREE.Scene, arg2: unknown, arg3: unknown): THREE.Group {
  if (arg2 instanceof THREE.Group) return arg2;
  if (arg3 instanceof THREE.Group) return arg3;
  const fallback = new THREE.Group();
  scene.add(fallback);
  return fallback;
}

function createAdditivePoints(
  name: string,
  count: number,
  size: number,
  opacity: number,
  map: THREE.Texture,
  parent: THREE.Object3D,
  initParticle: (i: number, pos: Float32Array, vel: Float32Array) => void
): THREE.Points {
  const geo = new THREE.BufferGeometry();
  const pos = new Float32Array(count * 3);
  const colors = new Float32Array(count * 3);
  const vel = new Float32Array(count * 3);
  const phases = new Float32Array(count);
  const freqs = new Float32Array(count);

  for (let i = 0; i < count; i++) {
    initParticle(i, pos, vel);
    phases[i] = Math.random() * Math.PI * 2;
    freqs[i] = 0.4 + Math.random() * 0.6;
  }
  geo.setAttribute("position", new THREE.BufferAttribute(pos, 3));
  geo.setAttribute("color", new THREE.BufferAttribute(colors, 3));
  const mat = new THREE.PointsMaterial({
    color: 0xffffff,
    size,
    map,
    transparent: true,
    opacity,
    vertexColors: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    sizeAttenuation: true,
  });
  const pts = new THREE.Points(geo, mat);
  pts.name = name;
  pts.frustumCulled = false;
  pts.userData = {
    initialPositions: new Float32Array(pos),
    velocities: vel,
    phases,
    freqs,
  };
  parent.add(pts);
  return pts;
}

export function createReactorParticles(
  scene: THREE.Scene,
  reactorGroupOrColor: THREE.Group | ReactorMaterials | THREE.Color | number,
  materialsOrGroup?: ReactorMaterials | THREE.Group | string,
  _graphicsQuality?: string
): ReactorParticles {
  const hudLabels: THREE.Sprite[] = [];
  const reactorGroup = resolveReactorGroup(scene, reactorGroupOrColor, materialsOrGroup);
  const initColor = resolveInitColor(reactorGroupOrColor, materialsOrGroup);

  const softMoteTex = createRadialParticleTexture(128, [
    [0.0, "rgba(255, 255, 255, 1.0)"],
    [0.16, "rgba(255, 255, 255, 0.92)"],
    [0.36, "rgba(255, 255, 255, 0.46)"],
    [0.64, "rgba(255, 255, 255, 0.12)"],
    [1.0, "rgba(255, 255, 255, 0.0)"],
  ]);
  const bokehOrbTex = createRadialParticleTexture(128, [
    [0.0, "rgba(255, 255, 255, 0.78)"],
    [0.24, "rgba(255, 255, 255, 0.44)"],
    [0.52, "rgba(255, 255, 255, 0.18)"],
    [0.78, "rgba(255, 255, 255, 0.06)"],
    [1.0, "rgba(255, 255, 255, 0.0)"],
  ]);

  const latticeGeo = new THREE.IcosahedronGeometry(40, 1);
  const latticeWire = new THREE.WireframeGeometry(latticeGeo);
  const latticeMat = new THREE.LineBasicMaterial({
    color: 0xffffff,
    transparent: true,
    opacity: 0.0,
    blending: THREE.AdditiveBlending,
  });
  const containmentLattice = new THREE.LineSegments(latticeWire, latticeMat);
  containmentLattice.visible = false;
  scene.add(containmentLattice);

  const nodesGeo = new THREE.BufferGeometry();
  nodesGeo.setAttribute("position", new THREE.BufferAttribute(new Float32Array(90), 3));
  nodesGeo.setAttribute("color", new THREE.BufferAttribute(new Float32Array(90), 3));
  const nodesMat = new THREE.PointsMaterial({
    color: 0xffffff,
    size: 0.15,
    transparent: true,
    opacity: 0.0,
    vertexColors: true,
    blending: THREE.AdditiveBlending,
  });
  const dataNodes = new THREE.Points(nodesGeo, nodesMat);
  dataNodes.visible = false;
  scene.add(dataNodes);

  const nebulaUniforms = {
    uTime: { value: 0.0 },
    uColor: { value: new THREE.Color(initColor.getHex()) },
    uIntensity: { value: 1.0 },
  };
  const nebulaGeo = new THREE.PlaneGeometry(34, 21);
  const nebulaMat = new THREE.MeshBasicMaterial({ color: 0x000000, transparent: true, opacity: 0.0, depthWrite: false });
  const nebulaMesh = new THREE.Mesh(nebulaGeo, nebulaMat);
  nebulaMesh.position.set(0, 0, -2.5);
  nebulaMesh.renderOrder = -10;
  nebulaMesh.name = "arc-space-nebula";
  nebulaMesh.visible = false;
  scene.add(nebulaMesh);

  // LAYER 1A: Ambient Spatial Dust (116 motes in scene space)
  const dustParticles = createAdditivePoints(
    "arc-ambient-dust",
    PARTICLE_LAYER_CAPACITIES.dust,
    0.26,
    0.74,
    softMoteTex,
    scene,
    (i, pos) => {
      const [x, y] = sampleFullScreenCell(i, 15, 8, 14.7, 8.4);
      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = -5.2 + Math.random() * 4.4;
    }
  );

  // LAYER 1B: Foreground Soft Bokeh System (24 orbs in scene space)
  const bokehSystem = createAdditivePoints(
    "arc-bokeh-orbs",
    PARTICLE_LAYER_CAPACITIES.bokeh,
    0.78,
    0.46,
    bokehOrbTex,
    scene,
    (i, pos, vel) => {
      const [x, y] = sampleFullScreenCell(i, 6, 4, 14.3, 8.2);
      pos[i * 3] = x;
      pos[i * 3 + 1] = y;
      pos[i * 3 + 2] = 1.2 + Math.random() * 2.5;
      vel[i * 3] = (Math.random() - 0.5) * 0.16;
      vel[i * 3 + 1] = 0.09 + Math.random() * 0.15;
      vel[i * 3 + 2] = (Math.random() - 0.5) * 0.05;
    }
  );

  // LAYER 2: Magnetic Stream System (210 particles in reactorGroup local space)
  const streamCount = PARTICLE_LAYER_CAPACITIES.stream;
  const sparksSystem = createAdditivePoints(
    "arc-magnetic-stream",
    streamCount,
    0.38,
    0.90,
    softMoteTex,
    reactorGroup,
    (i, pos, vel) => {
      const theta = (i / streamCount) * Math.PI * 2 + (Math.random() - 0.5) * 0.35;
      const rad = 1.72 + ((i % 21) / 21) * 4.95;
      pos[i * 3] = Math.cos(theta) * rad;
      pos[i * 3 + 1] = Math.sin(theta) * rad;
      pos[i * 3 + 2] = (Math.random() - 0.5) * 0.75;
      vel[i * 3] = (Math.random() - 0.5) * 0.20;
      vel[i * 3 + 1] = (Math.random() - 0.5) * 0.20;
      vel[i * 3 + 2] = (Math.random() - 0.5) * 0.06;
    }
  );
  sparksSystem.userData.bokehSystem = bokehSystem;
  sparksSystem.userData.nebulaUniforms = nebulaUniforms;
  sparksSystem.userData.nebulaMesh = nebulaMesh;

  // LAYER 3: High-Energy Core / Channel Sparks (100 particles in reactorGroup)
  const energySparksCount = PARTICLE_LAYER_CAPACITIES.sparks;
  const energySparksSystem = createAdditivePoints(
    "arc-core-motes",
    energySparksCount,
    0.24,
    0.88,
    softMoteTex,
    reactorGroup,
    (i, pos) => {
      const baseAngle = -Math.PI / 2 + ((i % 3) * Math.PI * 2) / 3;
      const angle = baseAngle + (Math.random() - 0.5) * 0.65;
      const rad = 1.68 + (i / energySparksCount) * 2.15;
      pos[i * 3] = Math.cos(angle) * rad;
      pos[i * 3 + 1] = Math.sin(angle) * rad;
      pos[i * 3 + 2] = -0.14 + Math.random() * 0.38;
    }
  );

  for (const sys of [dustParticles, bokehSystem, sparksSystem, energySparksSystem]) {
    const colAttr = sys.geometry.attributes.color as THREE.BufferAttribute;
    const arr = colAttr.array as Float32Array;
    for (let i = 0; i < colAttr.count; i++) {
      arr[i * 3] = initColor.r;
      arr[i * 3 + 1] = initColor.g;
      arr[i * 3 + 2] = initColor.b;
    }
  }

  const hudOrbitals = new THREE.Group();
  hudOrbitals.name = "arc-hud-orbitals";
  reactorGroup.add(hudOrbitals);

  const reusableActiveCounts: ParticleLayerActiveCounts = {
    dust: 0, bokeh: 0, ambientTotal: 0, stream: 0, sparks: 0, total: 0,
    dustActive: 0, bokehActive: 0, ambientTotalActive: 0,
    streamActive: 0, sparksActive: 0, totalActive: 0,
  };

  let lastAppliedDensity = Number.NaN;
  let lastAppliedLegacyBudget: boolean | null = null;

  const applyParticleDensity = (density: number, useLegacyBudget = false): ParticleLayerActiveCounts => {
    if (density === lastAppliedDensity && useLegacyBudget === lastAppliedLegacyBudget) {
      return reusableActiveCounts;
    }
    lastAppliedDensity = density;
    lastAppliedLegacyBudget = useLegacyBudget;
    const counts = computeParticleLayerCounts(density, useLegacyBudget, reusableActiveCounts);
    dustParticles.visible = counts.dustActive > 0;
    dustParticles.geometry.setDrawRange(0, counts.dustActive);
    bokehSystem.visible = counts.bokehActive > 0;
    bokehSystem.geometry.setDrawRange(0, counts.bokehActive);
    sparksSystem.visible = counts.streamActive > 0;
    sparksSystem.geometry.setDrawRange(0, counts.streamActive);
    energySparksSystem.visible = counts.sparksActive > 0;
    energySparksSystem.geometry.setDrawRange(0, counts.sparksActive);
    return counts;
  };

  const dispose = () => {
    softMoteTex.dispose();
    bokehOrbTex.dispose();
    nebulaGeo.dispose();
    nebulaMat.dispose();
    latticeGeo.dispose();
    containmentLattice.geometry.dispose();
    latticeMat.dispose();
    dataNodes.geometry.dispose();
    nodesMat.dispose();
    for (const sys of [dustParticles, bokehSystem, sparksSystem, energySparksSystem]) {
      sys.geometry.dispose();
      (sys.material as THREE.Material).dispose();
    }
    hudLabels.forEach((lbl) => {
      lbl.material.map?.dispose();
      lbl.material.dispose();
    });
  };

  return {
    containmentLattice,
    dataNodes,
    sparksSystem,
    dustParticles,
    bokehSystem,
    energySparksSystem,
    hudOrbitals,
    hudLabels,
    applyParticleDensity,
    dispose,
  };
}
