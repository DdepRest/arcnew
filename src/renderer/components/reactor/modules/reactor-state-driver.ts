import * as THREE from "three";
import type { ReactorMaterials } from "./reactor-materials";
import type { ReactorLighting } from "./reactor-lighting";
import type { ReactorParticles } from "./reactor-particles";
import type { ReactorPostFX } from "./reactor-postfx";
import type { ReactorGeometryResult } from "./reactor-geometry";
import { themeAccentHex } from "./reactor-theme";
import type { GraphicsConfig } from "../../../features/settings/logic/graphics-presets";
import {
  getActiveDiagnosticFlags,
  recordDiagnosticFrameSample,
} from "../../../features/settings/composables/useRenderBottleneckDiag";
import {
  resolveSignatureForState,
  createDefaultSignature,
  lerpSignature,
  computeOverloadPulseInjection,
  computeAlarmZoneModulation,
  computeDeterministicCoreJitterOffset,
  computeCorePatternBoost,
  computeConduitRunnerProgress,
  type ReactorSignatureVector,
  type ZoneFocusMultipliers,
} from "./reactor-signatures";
import {
  computeReactorVisualTargets,
  computeLoadDrivenSpeed,
  computeRamGlowPulse,
  computeRunnerSpeedMultiplier,
  mapBassToCoreScale,
  mapMidToTurbineSpeed,
  mapTrebleToFilamentIntensity,
  exponentialSmooth,
  type AudioBands,
  type ReactorVisualTargets,
} from "../reactorMetrics";
import {
  createReactorEnergyIlluminationController,
  type AudioEnvelopeState,
  type EnergyIlluminationFrameInput,
  type RawAudioTargets,
} from "./reactor-energy-illumination";
import {
  cloneFrozenEnergyState,
  type ReactorFrozenEnergyState,
  type ReactorLightingSceneRefs,
  type ReactorRgbColor,
} from "./reactor-lighting-diag-override";
import {
  createReactorParticleFlowController,
  type ParticleFlowFrameInput,
} from "./reactor-particle-flow";
import { createReactorBaseTransformTracker } from "./reactor-state-driver-dirty";

export interface ReactorStateDriverParams {
  scene: THREE.Scene;
  camera: THREE.PerspectiveCamera;
  renderer: THREE.WebGLRenderer;
  materials: ReactorMaterials;
  lighting: ReactorLighting;
  particles: ReactorParticles;
  postfx: ReactorPostFX;
  geometry: ReactorGeometryResult;
  getEffectiveConfig?: () => GraphicsConfig;
  getEffectiveConfigRef?: () => Readonly<GraphicsConfig>;
  externalTelemetryOwned?: boolean;
  onFpsSample?: (sample: { fps: number; threeUpdateTimeMs: number | null; nowMs: number }) => void;
  getReactorState: () => string;
  getVoiceState?: () => string;
  getIntensity: () => number | undefined;
  getCoreCenter: () => { x: number; y: number } | undefined;
  getCoreScale: () => number | undefined;
  getSettingsStore: () => any;
  getSystemStore: () => any;
  getUIStore: () => any;
  getAudioTargets: () => {
    bassTarget: number;
    midTarget: number;
    trebleTarget: number;
    currentAudioTarget: number;
  };
}

export interface SceneUpdateResult {
  ok: boolean;
  reactorTransformChanged: boolean;
  shadowInvalidationRequired: boolean;
  basePosX: number;
  basePosY: number;
  basePosZ: number;
  activeParticles: number;
}

export const REACTOR_OUTER_RADIUS = 5.62;

const CONDUIT_PORT_STARTS = [
  { x: 0, y: -2.25, z: 0.22 },
  { x: 1.948, y: 1.125, z: 0.22 },
  { x: -1.948, y: 1.125, z: 0.22 },
] as const;

const CONDUIT_EXT_ENDS = [
  { x: 0, y: -4.85, z: 0.35 },
  { x: 4.200, y: 2.425, z: 0.35 },
  { x: -4.200, y: 2.425, z: 0.35 },
] as const;

const CONDUIT_MID_POINTS = [
  { x: 0, y: -3.55, z: 0.40 },
  { x: 3.074, y: 1.775, z: 0.40 },
  { x: -3.074, y: 1.775, z: 0.40 },
] as const;

export function computeReactorViewportTransform(params: {
  winW: number;
  winH: number;
  camZ: number;
  fov: number;
  aspect: number;
  centerProp?: { x: number; y: number };
  scaleProp?: number;
}): { x: number; y: number; scale: number } {
  const { winW, winH, camZ, fov, aspect, centerProp, scaleProp } = params;
  const baseScale = scaleProp !== undefined ? scaleProp : 1.0;
  const safeW = Math.max(winW, 1);
  const safeH = Math.max(winH, 1);
  const safeAspect = aspect > 0 ? aspect : safeW / safeH;
  const halfFovRad = ((fov * 0.5) * Math.PI) / 180.0;
  const vHalfHeight = Math.max(20, camZ) * Math.tan(halfFovRad);
  const vHalfWidth = vHalfHeight * safeAspect;

  let targetX = 0;
  let targetY = 0;
  if (centerProp) {
    const normX = centerProp.x > 1.5 ? centerProp.x / safeW : centerProp.x;
    const normY = centerProp.y > 1.5 ? centerProp.y / safeH : centerProp.y;
    targetX = (normX - 0.5) * 2.0 * vHalfWidth;
    targetY = -(normY - 0.5) * 2.0 * vHalfHeight;
  }

  // Apply +10% scale boost when viewport allows; clamp strictly so reactor never clips or overlaps UI.
  // On narrow/portrait screens (phones, narrow panes), allow width-driven scaling below 0.90 so the
  // full outer silhouette fits horizontally with ~6% breathing margin on each side.
  const desiredScale = baseScale * 1.10;
  const isNarrowViewport = safeAspect < 1.05 || safeW < 768;
  const yBottomSafe = -vHalfHeight * 0.75; // Safe distance above bottom dock bar
  const yTopSafe = vHalfHeight * 0.84;     // Safe distance below top header bar
  const xSideSafe = vHalfWidth * (isNarrowViewport ? 0.87 : 0.74);
  const maxScaleBottom = Math.max(0.25, (targetY - yBottomSafe) / REACTOR_OUTER_RADIUS);
  const maxScaleTop = Math.max(0.25, (yTopSafe - targetY) / REACTOR_OUTER_RADIUS);
  const maxScaleSide = Math.max(0.25, (xSideSafe - Math.abs(targetX)) / REACTOR_OUTER_RADIUS);
  const maxAllowedScale = Math.min(maxScaleBottom, maxScaleTop, maxScaleSide);
  const safeScale = Math.max(0.25, Math.min(desiredScale, maxAllowedScale));

  return { x: targetX, y: targetY, scale: safeScale };
}

export const APERTURE_MECHANICAL_BOUNDS = {
  minScale: 0.96,
  maxScale: 1.14,
  baseOffset: 0.91,
  rawSlope: 0.17,
} as const;

export function mapApertureToMechanicalScale(rawAperture: number): number {
  const safeRaw = Number.isFinite(rawAperture) ? rawAperture : 0.4;
  const mapped =
    APERTURE_MECHANICAL_BOUNDS.baseOffset +
    safeRaw * APERTURE_MECHANICAL_BOUNDS.rawSlope;
  return Math.min(
    APERTURE_MECHANICAL_BOUNDS.maxScale,
    Math.max(APERTURE_MECHANICAL_BOUNDS.minScale, mapped)
  );
}

export function computeAlertApertureTarget(
  elapsedTime: number,
  pulseRate: number,
  fallbackAperture: number,
  prefersReducedMotion: boolean
): number {
  if (prefersReducedMotion) {
    return fallbackAperture;
  }
  const rate = Math.max(1.0, Number.isFinite(pulseRate) ? pulseRate : 6.0);
  const phase = elapsedTime * rate * Math.PI * 2.0;
  const compositeWave = Math.sin(phase) + 0.45 * Math.sin(phase * 1.732 + 0.8);
  return compositeWave >= 0.0 ? 1.2 : 0.7;
}

export function createReactorStateDriver(params: ReactorStateDriverParams) {
  const {
    scene,
    camera,
    renderer,
    materials,
    lighting,
    particles,
    postfx,
    geometry,
    getReactorState,
    getIntensity,
    getCoreCenter,
    getCoreScale,
    getSettingsStore,
    getSystemStore,
    getUIStore,
    getAudioTargets,
  } = params;

  let manualPulseValue = 0.0;
  const prefersReducedMotion =
    typeof window !== "undefined" && typeof window.matchMedia === "function"
      ? window.matchMedia("(prefers-reduced-motion: reduce)").matches
      : false;

  // Smoothed Audio Levels
  let smoothBass = 0.0;
  let smoothMid = 0.0;
  let smoothTreble = 0.0;
  let smoothTotal = 0.0;
  let lastTelemetry2HzTime = 0.0;

  // Smoothed Visual Targets
  const currentVisuals: ReactorVisualTargets = {
    coreIntensity: 0.6,
    coreScale: 1.0,
    ringIntensity: 0.5,
    ringSpeed: 1.0,
    particleIntensity: 0.4,
    signalIntensity: 0.3,
    bloomStrength: 0.5,
    frameActivity: 0.2,
  };

  // Reactor State Signatures & Micro-Life Orchestration
  const currentSignature = createDefaultSignature();
  let lastObservedState = 'idle';
  let lastObservedVoice = 'IDLE';
  let idleBlinkActive = false;
  let idleBlinkEndTime = 0;
  let nextIdleBlinkTime = 8.0 + Math.random() * 10.0;
  let turbineBoostMultiplier = 1.0;
  let turbineBoostEndTime = 0;
  let neuroFiringIndex = 0;
  let apertureSpringScale = mapApertureToMechanicalScale(currentSignature.apertureOpen);
  let apertureSpringVel = 0.0;

  const clock = new THREE.Clock();

  // Cached Object References for High-Performance Animation
  const energyRods: THREE.Object3D[] = [];
  const quantumBits: THREE.Object3D[] = [];
  let coreMotesObj: THREE.Points | null = null;

  // Core 4.1 Triangular Central Chamber references
  let centralChamberRoot: THREE.Group | null = null;
  let chamberShell: THREE.Group | null = null;
  let chamberClamps: THREE.Group | null = null;
  let apertureInnerRim: THREE.Object3D | null = null;
  let triangularCoreMesh: THREE.Mesh | null = null;
  let triangularCoreBasic: THREE.Mesh | null = null;
  let plasmaWhiteCoreMesh: THREE.Mesh | null = null;
  let plasmaOuterEnvelopeMesh: THREE.Mesh | null = null;
  let plasmaContainmentFieldMesh: THREE.Mesh | null = null;
  let innerTriWireMesh: THREE.Mesh | null = null;
  let hudLensMesh: THREE.Mesh | null = null;
  let coreSpillLight: THREE.PointLight | null = null;
  let volumetricRaysMesh: THREE.Mesh | null = null;
  const conduitRunners: THREE.Object3D[] = [];
  let conduitRunnersInst: THREE.InstancedMesh | null = null;
  const conduitRunnerPrevU = new Float32Array(3);
  const conduitRunnerMatrix = new THREE.Matrix4();
  const portDiodes: THREE.Object3D[] = [];
  let portDiodesInst: THREE.InstancedMesh | null = null;
  let nodeScreensInst: THREE.InstancedMesh | null = null;
  let nodeLedsInst: THREE.InstancedMesh | null = null;
  const tempNodeScreenColor = new THREE.Color();
  const bearingIndicators: THREE.Mesh[] = [];
  const innerEdgeTubes: THREE.Mesh[] = [];
  let secondaryConduitIndicatorMesh: THREE.Mesh | null = null;
  const outerClampLights: THREE.PointLight[] = [];

  let primaryRingGroup: THREE.Group | null = null;
  let secondaryRingGroup: THREE.Group | null = null;
  let dataOrbitGroup: THREE.Group | null = null;
  const vertexLights: THREE.PointLight[] = [];
  const processNodes: THREE.Group[] = [];
  const processNodeCache: { screen: THREE.Mesh | null; led: THREE.Mesh | null }[] = [];
  const unlitTubeColor = new THREE.Color(0x2a080c);
  const unlitFacetedColor = new THREE.Color(0x050508);
  const unlitGlassColor = new THREE.Color(0x0e0c12);
  const unlitBlack = new THREE.Color(0x000000);
  const whiteHotBaseColor = new THREE.Color(0xfff4f2);
  const warmSpillTint = new THREE.Color(0xff6020);

  const tempCenterColor = new THREE.Color();
  const tempTrenchColor = new THREE.Color();
  const tempRingColor = new THREE.Color();
  const tempOuterColor = new THREE.Color();

  // Set invariant brand color

  let powerEnvelope = 1.0;

  function smoothStepStage(val: number, min: number, max: number): number {
    if (val <= min) return 0.0;
    if (val >= max) return 1.0;
    const t = (val - min) / (max - min);
    return t * t * (3 - 2 * t);
  }

  geometry.reactorGroup.traverse((child) => {
    if (child.name === "energyRod") energyRods.push(child);
    if (child.name === "quantumBit") quantumBits.push(child);
    if (child.name === "arc-core-motes") coreMotesObj = child as THREE.Points;
    if (child.name === "arc-central-chamber-root") centralChamberRoot = child as THREE.Group;
    if (child.name === "arc-chamber-shell") chamberShell = child as THREE.Group;
    if (child.name === "arc-chamber-clamps") chamberClamps = child as THREE.Group;
    if (child.name === "arc-aperture-inner-rim") apertureInnerRim = child;
    if (child.name === "arc-triangular-core-mesh") triangularCoreMesh = child as THREE.Mesh;
    if (child.name === "arc-triangular-core-basic") triangularCoreBasic = child as THREE.Mesh;
    if (child.name === "arc-plasma-white-core") plasmaWhiteCoreMesh = child as THREE.Mesh;
    if (child.name === "arc-plasma-outer-envelope") {
      plasmaOuterEnvelopeMesh = child as THREE.Mesh;
      if (materials.plasmaOuterEnvelopeMat) {
        plasmaOuterEnvelopeMesh.material = materials.plasmaOuterEnvelopeMat;
      }
    }
    if (child.name === "arc-plasma-containment-field") plasmaContainmentFieldMesh = child as THREE.Mesh;
    if (child.name === "arc-inner-wire-triangle") innerTriWireMesh = child as THREE.Mesh;
    if (child.name === "arc-core-hud-lens") hudLensMesh = child as THREE.Mesh;
    if (child.name === "arc-core-spill-light") coreSpillLight = child as THREE.PointLight;
    if (child.name === "arc-core-volumetric-rays") volumetricRaysMesh = child as THREE.Mesh;
    if (child.name === "arc-instanced-conduit-runners" && child instanceof THREE.InstancedMesh) {
      conduitRunnersInst = child;
    }
    if (child.name.startsWith("arc-conduit-runner-")) conduitRunners.push(child);
    if (child.name.startsWith("arc-inner-plasma-tube-")) {
      const idx = parseInt(child.name.replace("arc-inner-plasma-tube-", ""), 10);
      innerEdgeTubes[idx] = child as THREE.Mesh;
    }
    if (child.name === "arc-instanced-port-diodes" && child instanceof THREE.InstancedMesh) {
      portDiodesInst = child;
    }
    if (child.name.startsWith("arc-inner-port-diode-")) {
      const idx = parseInt(child.name.replace("arc-inner-port-diode-", ""), 10);
      portDiodes[idx] = child;
    }
    if (child.name === "arc-instanced-node-screens" && child instanceof THREE.InstancedMesh) {
      nodeScreensInst = child;
    }
    if (child.name === "arc-instanced-node-leds" && child instanceof THREE.InstancedMesh) {
      nodeLedsInst = child;
    }
    if (child.name === "arc-bearing-indicators-ring") {
      bearingIndicators[0] = child as THREE.Mesh;
    } else if (child.name.startsWith("arc-bearing-indicator-")) {
      const idx = parseInt(child.name.replace("arc-bearing-indicator-", ""), 10);
      bearingIndicators[idx] = child as THREE.Mesh;
    }
    if (child.name === "arc-merged-trenches-secondaryIndicator") {
      secondaryConduitIndicatorMesh = child as THREE.Mesh;
    }
    if (child.name.startsWith("arc-vertex-light-")) {
      const idx = parseInt(child.name.replace("arc-vertex-light-", ""), 10);
      vertexLights[idx] = child as THREE.PointLight;
    }
    if (child.name.startsWith("arc-clamp-light-")) {
      const idx = parseInt(child.name.replace("arc-clamp-light-", ""), 10);
      outerClampLights[idx] = child as THREE.PointLight;
    }
    if (child.name === "arc-containment-ring-primary") primaryRingGroup = child as THREE.Group;
    if (child.name === "arc-containment-ring-secondary") secondaryRingGroup = child as THREE.Group;
    if (child.name === "arc-data-orbit") dataOrbitGroup = child as THREE.Group;
    if (child.name.startsWith("arc-process-node-")) processNodes.push(child as THREE.Group);
  });

  for (let idx = 0; idx < processNodes.length; idx++) {
    const node = processNodes[idx];
    const scr = node.getObjectByName(`arc-node-screen-${idx}`);
    const ld = node.getObjectByName(`arc-node-led-${idx}`);
    processNodeCache.push({
      screen: scr instanceof THREE.Mesh ? scr : null,
      led: ld instanceof THREE.Mesh ? ld : null,
    });
  }

  const energyIllumination = createReactorEnergyIlluminationController({
    materials,
    lighting,
    postfx,
    coreSpillLight,
    volumetricRaysMesh,
    vertexLights,
    outerClampLights,
  });
  // Keep mutable ref for ARC-107 lighting group snapshot/restore without re-traversing scene
  const resolvedCoreSpillLight = coreSpillLight;

  const particleFlow = createReactorParticleFlowController({
    particles,
    coreMotesObj,
  });

  const reusableFallbackAudio: RawAudioTargets = {
    bassTarget: 0,
    midTarget: 0,
    trebleTarget: 0,
    currentAudioTarget: 0,
  };
  const reusableSmoothedBands: AudioBands = {
    bass: 0,
    mid: 0,
    treble: 0,
    total: 0,
  };
  const reusableCoreCenterWorld = { x: 0, y: 0 };
  const reusableParticleFlowInput: ParticleFlowFrameInput = {
    elapsedTime: 0,
    state: "idle",
    voiceState: "IDLE",
    envelope: energyIllumination.getEnvelopeState(),
    particleDensity: 100,
    coreCenterWorld: reusableCoreCenterWorld,
    reducedMotion: prefersReducedMotion,
    accentColor: materials.currentColor,
    particleIntensity: 0.4,
    signatureEmission: currentSignature.particleEmission,
    signatureParticleFocus: currentSignature.zoneFocus.particles,
    stageRings: 1.0,
    useLegacyBudget: false,
  };
  const reusableZoneFocus: ZoneFocusMultipliers = {
    core: currentSignature.zoneFocus.core,
    lattice: currentSignature.zoneFocus.lattice,
    trench: currentSignature.zoneFocus.trench,
    rings: currentSignature.zoneFocus.rings,
    particles: currentSignature.zoneFocus.particles,
  };
  const reusableEnergyFrameInput: EnergyIlluminationFrameInput = {
    elapsedTime: 0,
    state: "idle",
    envelope: energyIllumination.getEnvelopeState(),
    absorbedEnergy: 0,
    effectiveConfig: undefined,
    isGlowActive: true,
    masterGlow: 1.0,
    stageCenter: 1.0,
    stageTrench: 1.0,
    stageRings: 1.0,
    stageOuter: 1.0,
    coreIntensity: 0.6,
    bloomStrengthVisual: 0.5,
    glowIntensity: currentSignature.glowIntensity,
    coreJitter: currentSignature.coreJitter,
    zoneFocus: reusableZoneFocus,
    manualPulseValue: 0,
    ramPulseMult: 1.0,
    reducedMotion: prefersReducedMotion,
    enablePerimeterLightOverride: undefined,
    freezeReservoir: false,
    lightColorOverride: undefined,
  };
  let frozenEnergyState: ReactorFrozenEnergyState | null = null;
  const reusableFrozenEnvelope: AudioEnvelopeState = {
    smoothTotal: 0.0,
    smoothBass: 0.0,
    smoothMid: 0.0,
    smoothTreble: 0.0,
    coreEnergyReservoir: 0.0,
  };
  const reusableFrozenZoneFocus: ZoneFocusMultipliers = {
    core: 0.4,
    lattice: 0.10,
    trench: 0.3,
    rings: 0.3,
    particles: 0.5,
  };
  const reusableFrozenLightColor: ReactorRgbColor = { r: 0, g: 0, b: 0 };
  const lightingSceneRefs: ReactorLightingSceneRefs = {
    coreSpillLight: null,
    vertexLights,
    outerClampLights,
  };

  // Viewport-aware reactor scale helper: increases displayed reactor scale by ~10% (8-12% target)
  // when viewport dimensions allow, while enforcing safe clearance from bottom dock, top bar, and side edges
  // (including narrow portrait/mobile viewports where width is the limiting dimension).
  const computeViewportTransform = (
    centerProp: { x: number; y: number } | undefined,
    scaleProp: number | undefined
  ): { x: number; y: number; scale: number } => {
    const baseScale = scaleProp !== undefined ? scaleProp : 1.0;
    if (typeof window === "undefined") {
      return { x: 0, y: 0, scale: baseScale * 1.10 };
    }
    const winW = Math.max(window.innerWidth || 1280, 1);
    const winH = Math.max(window.innerHeight || 800, 1);
    const camZ = camera ? Math.max(20, camera.position.z) : 41.2;
    const fov = camera ? camera.fov : 24;
    const aspect = camera && camera.aspect > 0 ? camera.aspect : winW / winH;

    return computeReactorViewportTransform({
      winW,
      winH,
      camZ,
      fov,
      aspect,
      centerProp,
      scaleProp,
    });
  };

  let cachedVpValid = false;
  let cachedVpWinW = 0;
  let cachedVpWinH = 0;
  let cachedVpCamZ = 0;
  let cachedVpFov = 0;
  let cachedVpAspect = 0;
  let cachedVpCenterX = Number.NaN;
  let cachedVpCenterY = Number.NaN;
  let cachedVpScale = Number.NaN;
  let cachedVpResult = { x: 0, y: 0, scale: 1 };
  const getCachedViewportTransform = (
    centerProp?: { x: number; y: number },
    scaleProp?: number
  ) => {
    const winW = typeof window !== 'undefined' ? window.innerWidth : 1280;
    const winH = typeof window !== 'undefined' ? window.innerHeight : 720;
    const camZ = camera.position.z;
    const fov = camera.fov;
    const aspect = camera.aspect;
    const cx = centerProp ? centerProp.x : Number.NaN;
    const cy = centerProp ? centerProp.y : Number.NaN;
    const sc = scaleProp !== undefined ? scaleProp : Number.NaN;
    const changed =
      !cachedVpValid ||
      winW !== cachedVpWinW ||
      winH !== cachedVpWinH ||
      Math.abs(camZ - cachedVpCamZ) > 1e-4 ||
      Math.abs(fov - cachedVpFov) > 1e-4 ||
      Math.abs(aspect - cachedVpAspect) > 1e-5 ||
      (Number.isNaN(cx) !== Number.isNaN(cachedVpCenterX) || cx !== cachedVpCenterX) ||
      (Number.isNaN(cy) !== Number.isNaN(cachedVpCenterY) || cy !== cachedVpCenterY) ||
      (Number.isNaN(sc) !== Number.isNaN(cachedVpScale) || sc !== cachedVpScale);
    if (changed) {
      cachedVpValid = true;
      cachedVpWinW = winW;
      cachedVpWinH = winH;
      cachedVpCamZ = camZ;
      cachedVpFov = fov;
      cachedVpAspect = aspect;
      cachedVpCenterX = cx;
      cachedVpCenterY = cy;
      cachedVpScale = sc;
      cachedVpResult = computeViewportTransform(centerProp, scaleProp);
    }
    return cachedVpResult;
  };

  // Set initial position and viewport-safe scale right away
  const initTransform = getCachedViewportTransform(getCoreCenter(), getCoreScale());
  geometry.reactorGroup.position.x = initTransform.x;
  geometry.reactorGroup.position.y = initTransform.y;
  geometry.reactorGroup.scale.setScalar(initTransform.scale);

  const initGfx: GraphicsConfig | undefined = params.getEffectiveConfigRef
    ? (params.getEffectiveConfigRef() as GraphicsConfig)
    : params.getEffectiveConfig
      ? params.getEffectiveConfig()
      : getSettingsStore().graphicsConfig;
  const transformTracker = createReactorBaseTransformTracker(geometry.reactorGroup, {
    shadowQuality: initGfx?.shadowQuality ?? null,
    dynamicPointLights: initGfx?.dynamicPointLights ?? null,
  });
  let nodeScreensZeroed = false;

  let fpsFrameCount = 0;
  let fpsTime = performance.now();
  let currentFps = 60;
  let lastFrameExecMs = 2.0;

  const triggerPulse = () => {
    manualPulseValue = 1.0;
  };

  const triggerOutwardEnergyPulse = (conduitIdx: number) => {
    // Find a dormant or dissipating energy runner in the outer glass ring
    const dormantRunner = geometry.lightRunners.find(
      (r) =>
        r.group.userData.state === "dormant" ||
        r.group.userData.state === "dissipating"
    );
    if (dormantRunner) {
      const uData = dormantRunner.group.userData;
      const baseAngles = [-Math.PI / 2, Math.PI / 6, (5 * Math.PI) / 6];
      const targetAngle = baseAngles[conduitIdx % 3];

      dormantRunner.group.rotation.z = targetAngle;

      uData.direction = Math.random() > 0.45 ? 1 : -1;
      uData.baseSpeed = uData.direction * (0.28 + Math.random() * 0.25);
      uData.state = "igniting";
      uData.timer = 0.25 + Math.random() * 0.25;
      uData.maxLife = 1.8 + Math.random() * 1.4;
      uData.pulseOffset = Math.random() * 10;
      uData.opacity = Math.max(uData.opacity || 0, 0.25);
    }
  };

  let frameErrorLogged = false;
  const reusableSceneUpdateResult: SceneUpdateResult = {
    ok: true,
    reactorTransformChanged: false,
    shadowInvalidationRequired: false,
    basePosX: geometry.reactorGroup.position.x,
    basePosY: geometry.reactorGroup.position.y,
    basePosZ: geometry.reactorGroup.position.z,
    activeParticles: 0,
  };

  const computeActiveParticleCount = (useLegacyParticleBudget: boolean): number => {
    const sparkDraw = particles.sparksSystem && particles.sparksSystem.visible ? particles.sparksSystem.geometry.drawRange.count : 0;
    const energySparkDraw = particles.energySparksSystem && particles.energySparksSystem.visible ? particles.energySparksSystem.geometry.drawRange.count : 0;
    const dustDraw = particles.dustParticles && particles.dustParticles.visible ? particles.dustParticles.geometry.drawRange.count : 0;
    const bokehObj = particles.bokehSystem || (particles.sparksSystem?.userData?.bokehSystem as THREE.Points | undefined);
    const bokehDraw = bokehObj && bokehObj.visible ? bokehObj.geometry.drawRange.count : 0;
    return particles.sparksSystem && !particles.sparksSystem.visible
      ? 0
      : sparkDraw > 0 && sparkDraw < 99999
        ? sparkDraw + energySparkDraw + dustDraw + bokehDraw
        : useLegacyParticleBudget
          ? 88
          : 450;
  };

  const updateScene = (delta: number): SceneUpdateResult => {
    try {
      const perfNow = performance.now();
      const elapsedTime = clock.getElapsedTime();
    const settingsStore = getSettingsStore();
    const uiStore = getUIStore();
    const systemStore = getSystemStore();

    const diagFlags = getActiveDiagnosticFlags();

    // 1. Legacy FPS Regulator — active only when external runtime profiler does not own telemetry
    if (!params.externalTelemetryOwned) {
      fpsFrameCount++;
      if (perfNow - fpsTime >= 250) {
        currentFps = (fpsFrameCount * 1000) / (perfNow - fpsTime);
        fpsFrameCount = 0;
        fpsTime = perfNow;

        const activeTotalParticles = computeActiveParticleCount(Boolean(diagFlags.useLegacyParticleBudget));
        const hasFps = Number.isFinite(currentFps) && currentFps > 0;
        const measuredFps = hasFps ? Math.round(currentFps) : null;
        const measuredFrameTime = hasFps ? parseFloat((1000 / currentFps).toFixed(1)) : null;
        const measuredThreeTime = Number.isFinite(lastFrameExecMs) ? parseFloat(lastFrameExecMs.toFixed(1)) : null;
        const rawCalls = params.renderer?.info.render.calls;
        const measuredDrawCalls = typeof rawCalls === 'number' && Number.isFinite(rawCalls) ? rawCalls : null;

        uiStore.updateProfilerStats({
          fps: measuredFps,
          frameTime: measuredFrameTime,
          dpr: params.renderer ? parseFloat((params.renderer.getPixelRatio() || 1).toFixed(2)) : null,
          drawCalls: measuredDrawCalls,
          particleCount: activeTotalParticles,
          threeUpdateTime: measuredThreeTime,
        });

        recordDiagnosticFrameSample({
          fps: measuredFps,
          frameTime: measuredFrameTime,
          threeUpdateTime: measuredThreeTime,
          drawCalls: measuredDrawCalls,
          particleCount: activeTotalParticles,
          cpuLoad: systemStore?.isReady ? (systemStore.metrics?.cpuLoad ?? null) : null,
          gpuLoad: systemStore?.isReady ? (systemStore.metrics?.gpuLoad ?? null) : null,
        });

        params.onFpsSample?.({
          fps: currentFps,
          threeUpdateTimeMs: measuredThreeTime,
          nowMs: perfNow,
        });
      }
    }

    // 2. Compute Audio Bands & Visual Targets
    const state = getReactorState();
    const voiceState = params.getVoiceState ? params.getVoiceState() : 'IDLE';

    // Wake Word Attention-Snap (FSM IDLE -> TRIGGERED or IDLE -> LISTENING)
    const isWakeSnap =
      (voiceState === 'TRIGGERED' && lastObservedVoice !== 'TRIGGERED') ||
      (state === 'listening' && lastObservedState === 'idle');

    if (isWakeSnap) {
      turbineBoostMultiplier = 1.30;
      turbineBoostEndTime = elapsedTime + 0.30; // 300ms +30% RPM boost
      geometry.lightRunners.forEach((runner) => {
        const uData = runner.group.userData;
        uData.state = 'igniting';
        uData.timer = 0.35;
        uData.opacity = 0.95;
      });
    }
    lastObservedVoice = voiceState;
    lastObservedState = state;

    // Decay turbine boost back to 1.0
    if (elapsedTime >= turbineBoostEndTime && turbineBoostMultiplier > 1.0) {
      turbineBoostMultiplier = Math.max(1.0, turbineBoostMultiplier - delta * 2.0);
    }

    // Resolve & Lerp State Signature Vector (tau = 0.15s, instant error tau = 0.02s)
    const targetSignature = resolveSignatureForState(state);
    const isInstantTransition = (state === 'alert' || state === 'error');
    lerpSignature(currentSignature, targetSignature, delta, isInstantTransition);

    // IDLE Micro-Life (core flash 80-150ms every 8-20s, skipped under high compute load)
    const isHighCompute = Boolean(uiStore && uiStore.isHighComputeLoad);
    if (state === 'idle' && !isHighCompute) {
      if (!idleBlinkActive && elapsedTime >= nextIdleBlinkTime) {
        idleBlinkActive = true;
        idleBlinkEndTime = elapsedTime + 0.12; // 120ms flash
      } else if (idleBlinkActive && elapsedTime >= idleBlinkEndTime) {
        idleBlinkActive = false;
        nextIdleBlinkTime = elapsedTime + 8.0 + Math.random() * 12.0; // 8-20s interval
      }
    } else {
      idleBlinkActive = false;
    }
    if (idleBlinkActive) {
      manualPulseValue = Math.max(manualPulseValue, 0.75);
    }

    // Color Theme Lerp (300ms transition) — ensure targetColor always matches active store theme
    const expectedThemeHex = themeAccentHex(settingsStore.reactorColorTheme);
    if (materials.targetColor.getHex() !== expectedThemeHex) {
      materials.targetColor.setHex(expectedThemeHex);
    }
    materials.currentColor.lerp(materials.targetColor, Math.min(delta * 5.0, 1.0));

    // Active reactor theme color
    const activeColor = materials.currentColor;

    const rawAudio = getAudioTargets ? getAudioTargets() : reusableFallbackAudio;
    const envelope = energyIllumination.stepAudioEnvelope(
      delta,
      rawAudio,
      settingsStore.isAudioReactive !== false
    );
    smoothBass = envelope.smoothBass;
    smoothMid = envelope.smoothMid;
    smoothTreble = envelope.smoothTreble;
    smoothTotal = envelope.smoothTotal;

    reusableSmoothedBands.bass = smoothBass;
    reusableSmoothedBands.mid = smoothMid;
    reusableSmoothedBands.treble = smoothTreble;
    reusableSmoothedBands.total = smoothTotal;

    const targetProps = computeReactorVisualTargets(
      state,
      settingsStore.reactorPower,
      settingsStore.reactorSpeed,
      reusableSmoothedBands,
      getIntensity()
    );

    // Power down the reactor visually only if power is zero or state is explicitly 'off'
    const isLightOff = state === 'off' || settingsStore.reactorPower <= 0.001;
    if (isLightOff) {
      targetProps.coreIntensity = 0.0;
      targetProps.ringIntensity = 0.0;
      targetProps.particleIntensity = 0.0;
      targetProps.signalIntensity = 0.0;
      targetProps.bloomStrength = 0.0;
    }

    // Smooth Visual Target Transitions
    currentVisuals.coreIntensity = exponentialSmooth(currentVisuals.coreIntensity, targetProps.coreIntensity, 6.0, delta);
    currentVisuals.coreScale = exponentialSmooth(currentVisuals.coreScale, targetProps.coreScale, 6.0, delta);
    currentVisuals.ringIntensity = exponentialSmooth(currentVisuals.ringIntensity, targetProps.ringIntensity, 6.0, delta);
    currentVisuals.ringSpeed = exponentialSmooth(currentVisuals.ringSpeed, targetProps.ringSpeed, 6.0, delta);
    currentVisuals.particleIntensity = exponentialSmooth(currentVisuals.particleIntensity, targetProps.particleIntensity, 6.0, delta);
    currentVisuals.signalIntensity = exponentialSmooth(currentVisuals.signalIntensity, targetProps.signalIntensity, 6.0, delta);
    currentVisuals.bloomStrength = exponentialSmooth(currentVisuals.bloomStrength, targetProps.bloomStrength, 5.0, delta);
    currentVisuals.frameActivity = exponentialSmooth(currentVisuals.frameActivity, targetProps.frameActivity, 6.0, delta);

    // Decay manual pulse value
    manualPulseValue = Math.max(0.0, manualPulseValue - delta * 2.5);

    // 3. Theme Overload Effects (Color is constant, intensity changes)
    const cpuLoad = systemStore.cpuUsage || 10;
    const ramUsage = systemStore.ramUsage || 20;
    const isOverloadedState = state === "alert" || state === "error";

    if (isOverloadedState) {
      // Deterministic overload/fault pulse injection without per-frame random strobing
      manualPulseValue = Math.max(
        manualPulseValue,
        computeOverloadPulseInjection(state, elapsedTime, prefersReducedMotion)
      );
    }

    // Master Staged Power Ignition & Shutdown Envelope (0.0 = total dormancy, 1.0 = full operation)
    const targetIgnition = isLightOff ? 0.0 : 1.0;
    // Smooth transition for cinematic staged propagation (faster to prevent "too slow" feeling)
    powerEnvelope = exponentialSmooth(powerEnvelope, targetIgnition, 4.0, delta);
    if (powerEnvelope < 0.0005) powerEnvelope = 0.0;

    // 4 Spatial Staged Activation Waves (Center -> Trench/Plasma -> Containment Rings -> Outer Perimeter/Locks):
    // Stage 1 (Center / Singularity / Chamber): 0.00 -> 0.45
    const stageCenter = smoothStepStage(powerEnvelope, 0.00, 0.45);
    // Stage 2 (Trench Waveguides & Plasma Vortex): 0.20 -> 0.70
    const stageTrench = smoothStepStage(powerEnvelope, 0.20, 0.70);
    // Stage 3 (Containment Rings & Conduits & Sparks): 0.45 -> 0.88
    const stageRings = smoothStepStage(powerEnvelope, 0.45, 0.88);
    // Stage 4 (Outer Perimeter Clamps & Vertex Lights & Bloom): 0.65 -> 1.00
    const stageOuter = smoothStepStage(powerEnvelope, 0.65, 1.00);

    const isGlowActive = powerEnvelope > 0.0008;
    const masterGlow = powerEnvelope;

    // Prepare smoothly interpolated base diffuse colors for each spatial stage (Zero allocations)
    tempCenterColor.copy(unlitTubeColor).lerp(activeColor, stageCenter * 0.85);
    tempTrenchColor.copy(unlitTubeColor).lerp(activeColor, stageTrench * 0.85);
    tempRingColor.copy(unlitTubeColor).lerp(activeColor, stageRings * 0.85);
    tempOuterColor.copy(unlitGlassColor).lerp(activeColor, stageOuter * 0.15);

    // Zone focus dynamic multipliers (Block B & C)
    let latticeFocus = currentSignature.zoneFocus ? currentSignature.zoneFocus.lattice : 1.0;
    if (state === 'listening') {
      // СЛУШАЮ: lattice-«ухо»: opacity проволоки пропорциональна уровню микрофона
      latticeFocus *= (0.2 + smoothTotal * 3.0);
    }

    let ringsFocus = currentSignature.zoneFocus ? currentSignature.zoneFocus.rings : 1.0;
    if (state === 'speaking') {
      // ГОВОРЮ: огибающая реального спектра bass
      ringsFocus *= (0.5 + smoothBass * 1.5);
    }

    if (state === 'alert' || state === 'error') {
      latticeFocus *= computeAlarmZoneModulation(
        state,
        elapsedTime,
        currentSignature.pulseRate,
        'lattice',
        prefersReducedMotion
      );
      ringsFocus *= computeAlarmZoneModulation(
        state,
        elapsedTime,
        currentSignature.pulseRate,
        'rings',
        prefersReducedMotion
      );
    }

    const gfx: GraphicsConfig | undefined = params.getEffectiveConfigRef
      ? (params.getEffectiveConfigRef() as GraphicsConfig)
      : params.getEffectiveConfig
        ? params.getEffectiveConfig()
        : settingsStore.graphicsConfig;
    const isBloomDisabled = gfx ? !gfx.bloomEnabled : settingsStore.graphicsQuality === "Low";
    postfx.bloomPass.enabled = !isBloomDisabled;
    const bloomOffEmissiveBoost = isBloomDisabled ? 1.25 : 1.0;

    // Ensure all 3 inner edge tubes are cached (fallback lookup via scene.getObjectByName)
    for (let tIdx = 0; tIdx < 3; tIdx++) {
      if (!innerEdgeTubes[tIdx]) {
        const found = scene.getObjectByName(`arc-inner-plasma-tube-${tIdx}`) as THREE.Mesh | undefined;
        if (found) innerEdgeTubes[tIdx] = found;
      }
    }

    // Emissive and Surface Material Color sync for ALL reactor components with phased spatial staging
    if (!isGlowActive) {
      // Complete dark/off resting state: unlit dark glass & tubes without emission
      materials.neonTubeMat.color.copy(unlitTubeColor);
      materials.neonTubeMat.emissive.setHex(0x000000);
      materials.neonTubeMat.emissiveIntensity = 0.0;

      try {
        for (let idx = 0; idx < 3; idx++) {
          const tube = innerEdgeTubes[idx];
          if (tube?.material instanceof THREE.MeshStandardMaterial) {
            tube.material.color.copy(unlitTubeColor);
            tube.material.emissive.setHex(0x000000);
            tube.material.emissiveIntensity = 0.0;
          }
        }
      } catch (err) {
        console.warn("[ReactorStateDriver] innerEdgeTubes reset error:", err);
      }

      materials.coreDiodeMat.color.copy(unlitTubeColor);
      materials.coreDiodeMat.emissive.setHex(0x000000);
      materials.coreDiodeMat.emissiveIntensity = 0.0;

      materials.ringFrameMat.emissive.setHex(0x000000);
      materials.ringFrameMat.emissiveIntensity = 0.0;

      materials.singularityFacetedMat.color.copy(unlitFacetedColor);
      materials.singularityFacetedMat.emissive.setHex(0x000000);
      materials.singularityFacetedMat.emissiveIntensity = 0.0;

      materials.singularityCoreEmissiveMat.color.setHex(0x000000);
      materials.singularityCoreEmissiveMat.emissive.setHex(0x000000);
      materials.singularityCoreEmissiveMat.emissiveIntensity = 0.0;

      materials.singularityInnerWireMat.color.setHex(0x000000);
      materials.singularityInnerWireMat.opacity = 0.0;
      materials.singularityPointMat.opacity = 0.0;

      materials.plasmaVortexMat.opacity = 0.0;
      materials.plasmaVortexMat.emissive.setHex(0x000000);
      materials.plasmaVortexMat.emissiveIntensity = 0.0;
      if (materials.plasmaOuterEnvelopeMat) {
        materials.plasmaOuterEnvelopeMat.opacity = 0.0;
        materials.plasmaOuterEnvelopeMat.emissive.setHex(0x000000);
        materials.plasmaOuterEnvelopeMat.emissiveIntensity = 0.0;
      }
      if (plasmaOuterEnvelopeMesh) plasmaOuterEnvelopeMesh.visible = false;
      if (coreSpillLight) {
        coreSpillLight.intensity = 0.0;
        coreSpillLight.visible = false;
      }
      if (volumetricRaysMesh) {
        volumetricRaysMesh.visible = false;
      }

      for (let bIdx = 0; bIdx < 3; bIdx++) {
        const bMat = bearingIndicators[bIdx]?.material;
        if (bMat instanceof THREE.MeshStandardMaterial) {
          bMat.color.copy(unlitTubeColor);
          bMat.emissive.setHex(0x000000);
          bMat.emissiveIntensity = 0.0;
        }
      }
      if (secondaryConduitIndicatorMesh?.material instanceof THREE.MeshStandardMaterial) {
        secondaryConduitIndicatorMesh.material.color.copy(unlitTubeColor);
        secondaryConduitIndicatorMesh.material.emissive.setHex(0x000000);
        secondaryConduitIndicatorMesh.material.emissiveIntensity = 0.0;
      }

      materials.energyWaveMat.opacity = 0.0;
      materials.energyArcMat.opacity = 0.0;
      materials.coronaMat.opacity = 0.0;

      materials.criticalWhite.emissive.setHex(0x000000);
      materials.criticalWhite.emissiveIntensity = 0.0;

      materials.outerGlassRingMat.color.copy(unlitGlassColor);
    } else {
      // Stage 1: Primary Volumetric Plasma Source (White-Hot Center + Saturated Crimson Envelope)
      materials.singularityCoreEmissiveMat.color.copy(unlitBlack).lerp(activeColor, stageCenter);
      materials.singularityCoreEmissiveMat.emissive.copy(activeColor);

      // White-hot inner plasma core tint & controlled animated intensity
      materials.singularityPointMat.color.copy(whiteHotBaseColor).lerp(activeColor, 0.24);
      materials.singularityPointMat.opacity = Math.min(
        0.96,
        (0.76 + currentVisuals.coreIntensity * 0.14 + smoothBass * 0.10 + manualPulseValue * 0.08) * stageCenter
      );

      materials.singularityInnerWireMat.color.copy(activeColor);
      materials.singularityInnerWireMat.opacity = Math.min(0.38, (0.20 + smoothTotal * 0.18 + smoothBass * 0.10) * stageCenter);

      materials.singularityFacetedMat.color.copy(unlitFacetedColor).lerp(activeColor, stageCenter * 0.18);
      materials.singularityFacetedMat.emissive.copy(activeColor);
      materials.singularityFacetedMat.emissiveIntensity =
        (0.24 + currentVisuals.coreIntensity * 0.10 + smoothTotal * 0.20) * stageCenter * bloomOffEmissiveBoost;

      // Stage 2: Primary Energy Distribution Channels, Waveguides, Electromagnetic Containment Field & Port Diodes
      // Emissive hierarchy: Primary Plasma > Inner Tubes (~0.54) > Primary Channels (~0.48) > Bearings (~0.32)
      const lightTier = gfx?.dynamicPointLights ?? "standard";
      const isFullPerimeterLights = diagFlags.overrideActive
        ? diagFlags.enablePerimeterPointLights
        : lightTier === "full" || diagFlags.enablePerimeterPointLights;
      const perimeterLightComp = isFullPerimeterLights ? 0.0 : 0.04;
      materials.neonTubeMat.color.copy(tempTrenchColor);
      materials.neonTubeMat.emissive.copy(activeColor);
      const baseTubeIntensity = (2.15 + perimeterLightComp + smoothTotal * 0.34 + smoothBass * 0.26 + manualPulseValue * 0.22) * stageTrench * bloomOffEmissiveBoost;
      materials.neonTubeMat.emissiveIntensity = baseTubeIntensity;

      // Secondary segmented conduit indicator channel: noticeably less luminous (~42% of primary conductor)
      if (secondaryConduitIndicatorMesh?.material instanceof THREE.MeshStandardMaterial) {
        secondaryConduitIndicatorMesh.material.color.copy(tempTrenchColor);
        secondaryConduitIndicatorMesh.material.emissive.copy(activeColor);
        secondaryConduitIndicatorMesh.material.emissiveIntensity = baseTubeIntensity * 0.42;
      }

      // Idea 8: 3-Band Spatial Audio Mapping across the 3 inner triangle plasma tubes (bass, mid, treble)
      try {
        const use3Band = !gfx || gfx.spatialAudioBands !== false;
        const bass = smoothBass || 0;
        const mid = smoothMid || 0;
        const treble = smoothTreble || 0;
        const innerBaseIntensity = (2.65 + perimeterLightComp + smoothTotal * 0.36 + manualPulseValue * 0.24) * stageTrench * bloomOffEmissiveBoost;
        const freqMultiplier = 0.36 * stageTrench * bloomOffEmissiveBoost;
        for (let idx = 0; idx < 3; idx++) {
          const tube = innerEdgeTubes[idx];
          if (tube?.material instanceof THREE.MeshStandardMaterial) {
            const bandVal = !use3Band ? smoothTotal : idx === 0 ? bass : idx === 1 ? mid : treble;
            tube.material.color.copy(tempTrenchColor);
            tube.material.emissive.copy(activeColor);
            tube.material.emissiveIntensity = innerBaseIntensity + (bandVal || 0) * freqMultiplier;
          }
        }
      } catch (err) {
        console.warn("[ReactorStateDriver] innerEdgeTubes audio update error:", err);
      }

      materials.coreDiodeMat.color.copy(tempTrenchColor);
      materials.coreDiodeMat.emissive.copy(activeColor);
      materials.coreDiodeMat.emissiveIntensity = (2.85 + perimeterLightComp + smoothBass * 0.34 + manualPulseValue * 0.22) * stageTrench * bloomOffEmissiveBoost;

      // Synchronized Bearing Status Indicators (tertiary emissive level phased with rotor azimuth & plasma activity)
      const rotorAzimuth = geometry.internalTurbine.rotation.z;
      for (let bIdx = 0; bIdx < 3; bIdx++) {
        const bMat = bearingIndicators[bIdx]?.material;
        if (bMat instanceof THREE.MeshStandardMaterial) {
          const bearingPhase = 0.5 + 0.5 * Math.sin(rotorAzimuth * 3.0 + (bIdx * Math.PI * 2) / 3);
          bMat.color.copy(tempTrenchColor);
          bMat.emissive.copy(activeColor);
          bMat.emissiveIntensity =
            (0.32 + bearingPhase * 0.16 + smoothMid * 0.20 + currentVisuals.coreIntensity * 0.10) *
            stageRings *
            bloomOffEmissiveBoost;
        }
      }

      // Independent Rear Outer Energy Envelope (renderOrder = 1)
      if (materials.plasmaOuterEnvelopeMat) {
        materials.plasmaOuterEnvelopeMat.color.copy(activeColor);
        materials.plasmaOuterEnvelopeMat.emissive.copy(activeColor);
        materials.plasmaOuterEnvelopeMat.emissiveIntensity =
          (0.95 + currentVisuals.coreIntensity * 0.35 + smoothTotal * 0.55 + smoothBass * 0.35 + manualPulseValue * 0.30) *
          stageCenter *
          bloomOffEmissiveBoost;
        materials.plasmaOuterEnvelopeMat.opacity = Math.min(
          0.76,
          (0.44 + currentVisuals.coreIntensity * 0.10 + smoothTotal * 0.16 + smoothBass * 0.10) * stageCenter
        );
      }

      // Independent Front Containment Field (renderOrder = 4, crisp magnetic filaments)
      materials.plasmaVortexMat.color.copy(activeColor);
      materials.plasmaVortexMat.emissive.copy(activeColor);
      materials.plasmaVortexMat.emissiveIntensity = (0.86 + smoothTotal * 0.50 + smoothBass * 0.20) * stageTrench * bloomOffEmissiveBoost;
      materials.plasmaVortexMat.opacity = Math.min(0.46, (0.28 + smoothTotal * 0.14 + smoothBass * 0.06) * stageTrench);

      // Stage 3: Containment Rings, Energy Conduits & Wavefields
      // Keep gunmetal structural supports strictly non-emissive so red light only reflects physically from energy elements
      materials.ringFrameMat.emissive.setHex(0x000000);
      materials.ringFrameMat.emissiveIntensity = 0.0;

      materials.energyWaveMat.color.copy(activeColor);
      const shockwaveFactor = !gfx || gfx.shockwavesEnabled !== false ? 1.0 + manualPulseValue * 0.40 : 0.25;
      materials.energyWaveMat.opacity = (0.12 + smoothBass * 0.24) * stageRings * shockwaveFactor;
      materials.energyArcMat.color.copy(activeColor);
      materials.energyArcMat.opacity = 0.16 * stageRings;
      materials.coronaMat.color.copy(activeColor);
      materials.coronaMat.opacity = 0.14 * stageRings;

      // Stage 4: Outer Perimeter, Locks, Outer Glass Tint & Critical Accents
      materials.outerGlassRingMat.color.copy(tempOuterColor);
      materials.criticalWhite.emissive.copy(activeColor);
      materials.criticalWhite.emissiveIntensity = 0.38 * stageOuter * currentSignature.glowIntensity * ringsFocus * bloomOffEmissiveBoost;
    }

    // Synchronize engraved horizontal A.R.C. wordmark (non-emissive physical standard material, active opacity 0.82, off/power=0 fade to 0)
    if (materials.arcCenterLogoMat) {
      materials.arcCenterLogoMat.opacity = isGlowActive ? 0.82 * stageCenter : 0.0;
    }

    if (triangularCoreBasic && triangularCoreBasic.material instanceof THREE.MeshBasicMaterial) {
      triangularCoreBasic.material.color.copy(activeColor);
      triangularCoreBasic.material.opacity = isGlowActive ? (0.75 + smoothTotal * 0.25) * stageCenter : 0.0;
    }

    // Animate plasma energy texture coordinates inside core
    if (materials.plasmaEnergyMap) {
      materials.plasmaEnergyMap.offset.x = (elapsedTime * 0.12 * currentVisuals.ringSpeed) % 1.0;
      materials.plasmaEnergyMap.offset.y = (elapsedTime * 0.08 * currentVisuals.ringSpeed) % 1.0;
    }

    // 4. Transform & Reactor Root Smoothing (with +10% viewport-safe responsive scaling)
    const vpTransform = getCachedViewportTransform(getCoreCenter(), getCoreScale());
    const targetX3d = vpTransform.x;
    const targetY3d = vpTransform.y;
    const scl = vpTransform.scale;

    geometry.reactorGroup.scale.x += (scl - geometry.reactorGroup.scale.x) * 4.0 * delta;
    geometry.reactorGroup.scale.y += (scl - geometry.reactorGroup.scale.y) * 4.0 * delta;
    geometry.reactorGroup.scale.z += (scl - geometry.reactorGroup.scale.z) * 4.0 * delta;
    const jitterActive = currentSignature.coreJitter > 0.05 && !prefersReducedMotion;
    const nextJitterX = jitterActive
      ? computeDeterministicCoreJitterOffset(
          elapsedTime,
          currentSignature.coreJitter,
          'x',
          prefersReducedMotion
        )
      : 0;
    const nextJitterY = jitterActive
      ? computeDeterministicCoreJitterOffset(
          elapsedTime,
          currentSignature.coreJitter,
          'y',
          prefersReducedMotion
        )
      : 0;
    const transformStep = transformTracker.step({
      reactorGroup: geometry.reactorGroup,
      targetX3d,
      targetY3d,
      delta,
      jitterActive,
      nextJitterX,
      nextJitterY,
      nowMs: perfNow,
      shadowQuality: gfx?.shadowQuality ?? null,
      dynamicPointLights: gfx?.dynamicPointLights ?? null,
    });

    // 5. A.R.C. Core 4.3 Triangular Central Chamber State Choreography
    if (centralChamberRoot) {
      if (triangularCoreMesh) {
        const patternBoost = computeCorePatternBoost(
          state,
          currentSignature.pulsePattern,
          currentSignature.pulseRate,
          elapsedTime,
          smoothBass,
          smoothMid,
          smoothTotal,
          prefersReducedMotion
        );
        if (isGlowActive) {
          materials.singularityCoreEmissiveMat.emissiveIntensity =
            (0.74 + currentVisuals.coreIntensity * 0.50) *
            (0.95 + patternBoost * 0.52 + manualPulseValue * 0.26) *
            stageCenter *
            bloomOffEmissiveBoost;
        } else {
          materials.singularityCoreEmissiveMat.emissiveIntensity = 0.0;
        }
        if (plasmaWhiteCoreMesh) {
          plasmaWhiteCoreMesh.scale.setScalar(1.0);
        }
        if (plasmaOuterEnvelopeMesh) {
          plasmaOuterEnvelopeMesh.visible = isGlowActive;
          plasmaOuterEnvelopeMesh.scale.setScalar(1.0);
        }
        if (plasmaContainmentFieldMesh) {
          plasmaContainmentFieldMesh.scale.setScalar(1.0);
        }
        if (innerTriWireMesh) {
          innerTriWireMesh.scale.setScalar(1.0);
        }
      }

      if (hudLensMesh) {
        if (hudLensMesh.material instanceof THREE.MeshBasicMaterial) {
          hudLensMesh.material.color.copy(activeColor);
        }
      }

      if (apertureInnerRim) {
        const baseAperture =
          state === 'error' || state === 'alert'
            ? computeAlertApertureTarget(
                elapsedTime,
                currentSignature.pulseRate,
                currentSignature.apertureOpen,
                prefersReducedMotion
              )
            : currentSignature.apertureOpen;
        const rawAperture =
          baseAperture + smoothTreble * 0.15 + (idleBlinkActive ? 0.15 : 0);
        const targetAperture = mapApertureToMechanicalScale(rawAperture);
        if (!gfx || gfx.springPhysics !== false) {
          const springDt = Math.min(Math.max(0.0, delta), 0.033);
          const force = (targetAperture - apertureSpringScale) * 140.0;
          apertureSpringVel =
            (apertureSpringVel + force * springDt) * Math.exp(-12.0 * springDt);
          apertureSpringScale += apertureSpringVel * springDt;
          if (apertureSpringScale < APERTURE_MECHANICAL_BOUNDS.minScale) {
            apertureSpringScale = APERTURE_MECHANICAL_BOUNDS.minScale;
            if (apertureSpringVel < 0) apertureSpringVel = 0;
          } else if (apertureSpringScale > APERTURE_MECHANICAL_BOUNDS.maxScale) {
            apertureSpringScale = APERTURE_MECHANICAL_BOUNDS.maxScale;
            if (apertureSpringVel > 0) apertureSpringVel = 0;
          }
          apertureInnerRim.scale.set(apertureSpringScale, apertureSpringScale, 1.0);
        } else {
          apertureSpringScale = targetAperture;
          apertureSpringVel = 0;
          apertureInnerRim.scale.set(targetAperture, targetAperture, 1.0);
        }
      }

      // Deterministic Conduit Curves & Outward Energy Flow (instanced with zero per-frame allocations)
      const runnerCount = conduitRunnersInst ? conduitRunnersInst.count : conduitRunners.length;
      for (let i = 0; i < runnerCount; i++) {
        const slot = i % 3;
        const pStart = CONDUIT_PORT_STARTS[slot];
        const pEnd = CONDUIT_EXT_ENDS[slot];
        const pMid = CONDUIT_MID_POINTS[slot];

        const u = computeConduitRunnerProgress(
          state,
          currentSignature.pulsePattern,
          currentSignature.runnerSpeed,
          elapsedTime,
          i,
          smoothMid,
          prefersReducedMotion
        );

        const oneMinusU = 1.0 - u;
        const w0 = oneMinusU * oneMinusU;
        const w1 = 2.0 * oneMinusU * u;
        const w2 = u * u;

        const posX = w0 * pStart.x + w1 * pMid.x + w2 * pEnd.x;
        const posY = w0 * pStart.y + w1 * pMid.y + w2 * pEnd.y;
        const posZ = w0 * pStart.z + w1 * pMid.z + w2 * pEnd.z;

        if (conduitRunnersInst) {
          conduitRunnerMatrix.makeTranslation(posX, posY, posZ);
          conduitRunnersInst.setMatrixAt(i, conduitRunnerMatrix);
        }
        const anchor = conduitRunners[i];
        if (anchor) anchor.position.set(posX, posY, posZ);

        const prevU = conduitRunnerPrevU[slot];
        conduitRunnerPrevU[slot] = u;
        if (u >= 0.95 && prevU < 0.95) {
          triggerOutwardEnergyPulse(slot);
        }

        if (u <= 0.15) {
          const diodeMat = portDiodesInst
            ? portDiodesInst.material
            : portDiodes[slot] instanceof THREE.Mesh
              ? (portDiodes[slot] as THREE.Mesh).material
              : null;
          if (diodeMat instanceof THREE.MeshStandardMaterial) {
            diodeMat.emissiveIntensity = isGlowActive
              ? 1.55 * currentSignature.glowIntensity * stageTrench * bloomOffEmissiveBoost
              : 0.0;
          }
        }
      }
      if (conduitRunnersInst) {
        conduitRunnersInst.instanceMatrix.needsUpdate = true;
      }
    }

    // 6. Stage 2 3-Tier Containment System Animation
    const loadSpeedMult = computeLoadDrivenSpeed(cpuLoad, 1.0);
    const globalSpeed = settingsStore.reactorSpeed * currentVisuals.ringSpeed * loadSpeedMult;

    if (primaryRingGroup) {
      primaryRingGroup.rotation.z -= delta * 0.45 * globalSpeed * (state === 'processing' ? 4.0 : 1.0);
    }

    if (secondaryRingGroup) {
      secondaryRingGroup.rotation.z += delta * 0.35 * globalSpeed * (state === 'processing' ? 4.0 : 1.0);
      const secPulse = Math.sin(elapsedTime * 2.8) * 0.02 + (state === 'speaking' ? smoothBass * 0.15 : smoothBass * 0.04);
      secondaryRingGroup.scale.setScalar(1.0 + secPulse);
    }

    if (dataOrbitGroup) {
      dataOrbitGroup.rotation.z -= delta * 0.75 * globalSpeed * (state === 'processing' ? 4.0 : 1.0);
    }

    // 7. Dual Turbine Counter-Rotation
    const turbineBase = currentSignature.turbineRPM * turbineBoostMultiplier;
    const midTurbineSpeed = mapMidToTurbineSpeed(smoothMid, globalSpeed * turbineBase);
    geometry.internalTurbine.rotation.z += 1.6 * midTurbineSpeed * delta;
    geometry.internalTurbineSecondary.rotation.z -= 2.3 * midTurbineSpeed * delta;
    geometry.plasmaFilaments.rotation.z += 0.9 * midTurbineSpeed * delta;

    // 8. Plasma Filaments & Energy Rods
    for (let idx = 0; idx < energyRods.length; idx++) {
      const rodPulse = Math.sin(elapsedTime * 12 + idx * 1.5) * 0.15 + 0.85;
      energyRods[idx].scale.setScalar(rodPulse + smoothTreble * 0.3);
    }

    // 9. Stage 6 Process Nodes & Signals (Instanced screens & LEDs with legacy per-mesh fallback)
    const outerEmissiveGain = currentSignature.glowIntensity * stageOuter * bloomOffEmissiveBoost;
    if (nodeScreensInst && nodeScreensInst.material instanceof THREE.MeshStandardMaterial) {
      nodeScreensInst.material.color.copy(tempTrenchColor);
      nodeScreensInst.material.emissive.copy(activeColor);
      nodeScreensInst.material.emissiveIntensity = isGlowActive ? outerEmissiveGain : 0.0;
      if (isGlowActive) {
        nodeScreensZeroed = false;
        for (let idx = 0; idx < nodeScreensInst.count; idx++) {
          const nodePulse = Math.sin(elapsedTime * 4.0 + idx * 1.2) * 0.2 + 0.8;
          const scale = 0.95 + currentVisuals.signalIntensity * nodePulse * 0.34;
          tempNodeScreenColor.setRGB(scale, scale, scale);
          nodeScreensInst.setColorAt(idx, tempNodeScreenColor);
        }
        if (nodeScreensInst.instanceColor) nodeScreensInst.instanceColor.needsUpdate = true;
      } else if (!nodeScreensZeroed) {
        tempNodeScreenColor.setRGB(0.0, 0.0, 0.0);
        for (let idx = 0; idx < nodeScreensInst.count; idx++) {
          nodeScreensInst.setColorAt(idx, tempNodeScreenColor);
        }
        if (nodeScreensInst.instanceColor) nodeScreensInst.instanceColor.needsUpdate = true;
        nodeScreensZeroed = true;
      }
    }
    if (nodeLedsInst && nodeLedsInst.material instanceof THREE.MeshStandardMaterial) {
      nodeLedsInst.material.emissive.copy(activeColor);
      nodeLedsInst.material.emissiveIntensity = isGlowActive
        ? (0.90 + smoothTreble * 0.45) * outerEmissiveGain
        : 0.0;
    }
    if (!nodeScreensInst || !nodeLedsInst) {
      for (let idx = 0; idx < processNodeCache.length; idx++) {
        const cached = processNodeCache[idx];
        const nodePulse = Math.sin(elapsedTime * 4.0 + idx * 1.2) * 0.2 + 0.8;
        if (!nodeScreensInst && cached?.screen && cached.screen.material instanceof THREE.MeshStandardMaterial) {
          cached.screen.material.color.copy(tempTrenchColor);
          cached.screen.material.emissive.copy(activeColor);
          cached.screen.material.emissiveIntensity = isGlowActive
            ? (0.95 + currentVisuals.signalIntensity * nodePulse * 0.34) * outerEmissiveGain
            : 0.0;
        }
        if (!nodeLedsInst && cached?.led && cached.led.material instanceof THREE.MeshStandardMaterial) {
          cached.led.material.emissive.copy(activeColor);
          cached.led.material.emissiveIntensity = isGlowActive
            ? (0.90 + smoothTreble * 0.45) * outerEmissiveGain
            : 0.0;
        }
      }
    }

    // 10. Outer Ring Energy Runners update (index loops; zero closures)
    const runnerSpeedMult = computeRunnerSpeedMultiplier(ramUsage, smoothTotal);
    let ringSpeedFactor = (0.5 + currentVisuals.ringSpeed * 0.5) * (0.8 + runnerSpeedMult * 0.3) * currentSignature.runnerSpeed;
    if (isHighCompute) ringSpeedFactor *= 0.5;

    const lightRunnersList = geometry.lightRunners;
    let activeRunnerCount = 0;
    for (let i = 0; i < lightRunnersList.length; i++) {
      const st = lightRunnersList[i].group.userData.state;
      if (st === "active" || st === "igniting") activeRunnerCount++;
    }

    for (let idx = 0; idx < lightRunnersList.length; idx++) {
      const runner = lightRunnersList[idx];
      const uData = runner.group.userData;

      // 1. Spontaneous State Machine (dormant -> igniting -> active -> dissipating -> dormant)
      if (!uData.state) {
        uData.state = "active";
        uData.timer = 1.5 + (idx % 3);
        uData.opacity = 0.72;
      }

      if (uData.state === "dormant") {
        uData.opacity = Math.max(0.0, uData.opacity - delta * 4.0);
        uData.timer -= delta;

        // Spontaneous discharge or audio/load-triggered spark (capped to 4 active runners so outer ring stays restrained)
        const canIgnite = activeRunnerCount < 4;
        const suddenDischarge =
          canIgnite &&
          !isHighCompute &&
          ((smoothBass > 0.35 || smoothTotal > 0.25 || (state === "processing" && Math.random() < 0.25)) &&
            Math.random() < 0.14);

        if ((uData.timer <= 0 && canIgnite) || suddenDischarge) {
          activeRunnerCount++;
          // Re-spawn at a fresh random angle on the ring with a new direction and velocity
          runner.group.rotation.z = Math.random() * Math.PI * 2;
          uData.direction = Math.random() > 0.45 ? 1 : -1;
          uData.baseSpeed = uData.direction * (0.2 + Math.random() * 0.25);
          uData.state = "igniting";
          uData.timer = 0.35 + Math.random() * 0.45;
          uData.maxLife = 1.8 + Math.random() * 2.2;
          uData.pulseOffset = Math.random() * 10;
        }
      } else if (uData.state === "igniting") {
        uData.opacity = Math.min(0.82, uData.opacity + delta * 2.4);
        uData.timer -= delta;
        if (uData.timer <= 0) {
          uData.state = "active";
          uData.timer = uData.maxLife || 2.5;
        }
      } else if (uData.state === "active") {
        uData.timer -= delta;
        // Subtle organic breathing while traveling through the glass conduit
        const breath = Math.sin(elapsedTime * (uData.pulseFreq || 4.0) + (uData.pulseOffset || idx)) * 0.12;
        uData.opacity = Math.min(0.88, Math.max(0.46, 0.70 + breath + smoothTotal * 0.14));

        if (uData.timer <= 0) {
          uData.state = "dissipating";
          uData.timer = 0.5 + Math.random() * 0.6;
        }
      } else if (uData.state === "dissipating") {
        uData.opacity = Math.max(0.0, uData.opacity - delta * 2.2);
        uData.timer -= delta;
        if (uData.opacity <= 0.01 || uData.timer <= 0) {
          uData.opacity = 0.0;
          uData.state = "dormant";
          uData.timer = 0.4 + Math.random() * 1.4;
        }
      }

      // 2. Smooth, calm motion along the toroidal glass conduit
      const spd = uData.baseSpeed * ringSpeedFactor * (state === 'speaking' ? 1.0 + smoothMid * 2.0 : 1.0);
      runner.group.rotation.z += spd * delta;

      // 3. Dynamic Glow & Theme Synchronization (Stage 3 - Rings & Runners) + Dormant Visibility Culling
      const curOpacity = uData.opacity || 0;
      const isRunnerVisible = isGlowActive && stageRings > 0.001 && curOpacity > 0.002;
      if (runner.group.visible !== isRunnerVisible) {
        runner.group.visible = isRunnerVisible;
      }

      if (!isRunnerVisible) {
        runner.coreMat.opacity = 0.0;
        runner.coreMat.emissiveIntensity = 0.0;
        runner.glowMat.opacity = 0.0;
        runner.glowMat.emissiveIntensity = 0.0;
      } else {
        const pulse = Math.sin(elapsedTime * 6.0 + (uData.pulseOffset || idx)) * 0.12 + 0.86;
        const intensity = (0.86 + currentVisuals.coreIntensity * 0.52) * (0.82 + smoothTotal * 0.38) * pulse * curOpacity * stageRings * currentSignature.glowIntensity * bloomOffEmissiveBoost;

        runner.coreMat.color.copy(activeColor);
        runner.coreMat.emissive.copy(activeColor);
        runner.coreMat.emissiveIntensity = intensity * 0.96;
        runner.coreMat.opacity = Math.min(0.76, curOpacity * 0.78 * stageRings);

        runner.glowMat.color.copy(activeColor);
        runner.glowMat.emissive.copy(activeColor);
        runner.glowMat.emissiveIntensity = intensity * 0.44;
        runner.glowMat.opacity = Math.min(0.36, curOpacity * 0.38 * stageRings);
      }
    }

    // 11. Quantum Bits & Data Motes (pDensity 100 = 100% full pool; >100 boosts brightness & energy)
    const pDensity = gfx ? gfx.particleDensity : 100;
    const pFraction = Math.min(1.0, Math.max(0.0, pDensity / 100));
    const pBoost = 1.0 + Math.max(0.0, (pDensity - 100) / 100) * 0.45;

    if (pDensity > 0) {
      for (let i = 0; i < quantumBits.length; i++) {
        const child = quantumBits[i];
        child.userData.angle += delta * child.userData.speed * (1.0 + smoothTotal * 3.0);
        const r = child.userData.baseRadius;
        child.position.x = Math.cos(child.userData.angle) * r;
        child.position.y = Math.sin(child.userData.angle) * r;
        const baseZ = child.userData.baseZ || 0;
        if (smoothTotal > 0.05) {
          child.position.z = baseZ + (Math.sin(elapsedTime * 8 + child.userData.phase) * 0.15) * smoothTotal;
        } else {
          child.position.z += (baseZ - child.position.z) * 0.1;
        }
      }
    }

    if (particles.containmentLattice) {
      particles.containmentLattice.visible = false;
    }

    if (particles.dataNodes) {
      particles.dataNodes.visible = false;
    }

    // 12. 3-Layer Dynamic Particle Flow & Magnetic Capture (450 Particle Pool)
    reusableCoreCenterWorld.x = geometry.reactorGroup.position.x;
    reusableCoreCenterWorld.y = geometry.reactorGroup.position.y;
    reusableParticleFlowInput.elapsedTime = elapsedTime;
    reusableParticleFlowInput.state = state;
    reusableParticleFlowInput.voiceState = voiceState;
    reusableParticleFlowInput.envelope = envelope;
    reusableParticleFlowInput.particleDensity = pDensity;
    reusableParticleFlowInput.coreCenterWorld = reusableCoreCenterWorld;
    reusableParticleFlowInput.reducedMotion = prefersReducedMotion;
    reusableParticleFlowInput.accentColor = activeColor;
    reusableParticleFlowInput.particleIntensity = currentVisuals.particleIntensity;
    reusableParticleFlowInput.signatureEmission = currentSignature.particleEmission;
    reusableParticleFlowInput.signatureParticleFocus = currentSignature.zoneFocus.particles;
    reusableParticleFlowInput.stageRings = stageRings;
    reusableParticleFlowInput.useLegacyBudget = diagFlags.useLegacyParticleBudget;
    const particleStep = particleFlow.updateFrame(delta, reusableParticleFlowInput);

    // 13. Reactor Energy Illumination, Reservoir, Volumetric Rays, Plasma & Bloom
    const ramPulseMult = computeRamGlowPulse(ramUsage, elapsedTime);
    const perimeterOverride = diagFlags.overrideActive
      ? diagFlags.enablePerimeterPointLights
      : diagFlags.enablePerimeterPointLights
        ? true
        : undefined;

    const trenchAlarmMult =
      state === 'alert' || state === 'error'
        ? computeAlarmZoneModulation(
            state,
            elapsedTime,
            currentSignature.pulseRate,
            'trench',
            prefersReducedMotion
          )
        : 1.0;
    reusableZoneFocus.core = currentSignature.zoneFocus.core;
    reusableZoneFocus.lattice = currentSignature.zoneFocus.lattice;
    reusableZoneFocus.trench = currentSignature.zoneFocus.trench * trenchAlarmMult;
    reusableZoneFocus.rings = currentSignature.zoneFocus.rings;
    reusableZoneFocus.particles = currentSignature.zoneFocus.particles;

    if (frozenEnergyState) {
      reusableFrozenEnvelope.smoothTotal = frozenEnergyState.envelope.smoothTotal;
      reusableFrozenEnvelope.smoothBass = frozenEnergyState.envelope.smoothBass;
      reusableFrozenEnvelope.smoothMid = frozenEnergyState.envelope.smoothMid;
      reusableFrozenEnvelope.smoothTreble = frozenEnergyState.envelope.smoothTreble;
      reusableFrozenEnvelope.coreEnergyReservoir = frozenEnergyState.envelope.coreEnergyReservoir;
      reusableFrozenZoneFocus.core = frozenEnergyState.zoneFocus.core;
      reusableFrozenZoneFocus.lattice = frozenEnergyState.zoneFocus.lattice;
      reusableFrozenZoneFocus.trench = frozenEnergyState.zoneFocus.trench;
      reusableFrozenZoneFocus.rings = frozenEnergyState.zoneFocus.rings;
      reusableFrozenZoneFocus.particles = frozenEnergyState.zoneFocus.particles;
      reusableFrozenLightColor.r = frozenEnergyState.lightColor.r;
      reusableFrozenLightColor.g = frozenEnergyState.lightColor.g;
      reusableFrozenLightColor.b = frozenEnergyState.lightColor.b;

      reusableEnergyFrameInput.elapsedTime = elapsedTime;
      reusableEnergyFrameInput.state = frozenEnergyState.state;
      reusableEnergyFrameInput.envelope = reusableFrozenEnvelope;
      reusableEnergyFrameInput.absorbedEnergy = frozenEnergyState.absorbedEnergy;
      reusableEnergyFrameInput.effectiveConfig = gfx;
      reusableEnergyFrameInput.isGlowActive = frozenEnergyState.isGlowActive;
      reusableEnergyFrameInput.masterGlow = frozenEnergyState.masterGlow;
      reusableEnergyFrameInput.stageCenter = frozenEnergyState.stageCenter;
      reusableEnergyFrameInput.stageTrench = frozenEnergyState.stageTrench;
      reusableEnergyFrameInput.stageRings = frozenEnergyState.stageRings;
      reusableEnergyFrameInput.stageOuter = frozenEnergyState.stageOuter;
      reusableEnergyFrameInput.coreIntensity = frozenEnergyState.coreIntensity;
      reusableEnergyFrameInput.bloomStrengthVisual = frozenEnergyState.bloomStrengthVisual;
      reusableEnergyFrameInput.glowIntensity = frozenEnergyState.glowIntensity;
      reusableEnergyFrameInput.coreJitter = frozenEnergyState.coreJitter;
      reusableEnergyFrameInput.zoneFocus = reusableFrozenZoneFocus;
      reusableEnergyFrameInput.manualPulseValue = frozenEnergyState.manualPulseValue;
      reusableEnergyFrameInput.ramPulseMult = frozenEnergyState.ramPulseMult;
      reusableEnergyFrameInput.reducedMotion = frozenEnergyState.reducedMotion;
      reusableEnergyFrameInput.enablePerimeterLightOverride = undefined;
      reusableEnergyFrameInput.freezeReservoir = true;
      reusableEnergyFrameInput.lightColorOverride = reusableFrozenLightColor;
    } else {
      reusableEnergyFrameInput.elapsedTime = elapsedTime;
      reusableEnergyFrameInput.state = state;
      reusableEnergyFrameInput.envelope = envelope;
      reusableEnergyFrameInput.absorbedEnergy = particleStep.absorbedEnergy;
      reusableEnergyFrameInput.effectiveConfig = gfx;
      reusableEnergyFrameInput.isGlowActive = isGlowActive;
      reusableEnergyFrameInput.masterGlow = masterGlow;
      reusableEnergyFrameInput.stageCenter = stageCenter;
      reusableEnergyFrameInput.stageTrench = stageTrench;
      reusableEnergyFrameInput.stageRings = stageRings;
      reusableEnergyFrameInput.stageOuter = stageOuter;
      reusableEnergyFrameInput.coreIntensity = currentVisuals.coreIntensity;
      reusableEnergyFrameInput.bloomStrengthVisual = currentVisuals.bloomStrength;
      reusableEnergyFrameInput.glowIntensity = currentSignature.glowIntensity;
      reusableEnergyFrameInput.coreJitter = currentSignature.coreJitter;
      reusableEnergyFrameInput.zoneFocus = reusableZoneFocus;
      reusableEnergyFrameInput.manualPulseValue = manualPulseValue;
      reusableEnergyFrameInput.ramPulseMult = ramPulseMult;
      reusableEnergyFrameInput.reducedMotion = prefersReducedMotion;
      reusableEnergyFrameInput.enablePerimeterLightOverride = perimeterOverride;
      reusableEnergyFrameInput.freezeReservoir = false;
      reusableEnergyFrameInput.lightColorOverride = undefined;
    }
    energyIllumination.updateEnergy(delta, reusableEnergyFrameInput);

    // 14. Telemetry 2 Hz periodic sample (audioEnvelope & effectiveGlow post-modulation)
    if (elapsedTime - lastTelemetry2HzTime >= 0.5) {
      lastTelemetry2HzTime = elapsedTime;
      const audioEnvelope = Number(smoothTotal.toFixed(3));
      const effectiveGlow = Number(materials.singularityCoreEmissiveMat.emissiveIntensity.toFixed(3));
      const audioContextState = (typeof window !== "undefined" && (window as any).audioManager?.getAudioContextState)
        ? (window as any).audioManager.getAudioContextState()
        : ((typeof window !== "undefined" && (window as any).sysAudioCtx?.state) || 'none');
      if (typeof window !== "undefined") {
        (window as any).__reactorLastTelemetry = {
          state,
          audioEnvelope,
          effectiveGlow,
          audioContextState,
          timestamp: elapsedTime,
        };
      }
    }

    reusableSceneUpdateResult.ok = true;
    reusableSceneUpdateResult.reactorTransformChanged = transformStep.baseTransformChanged;
    reusableSceneUpdateResult.shadowInvalidationRequired = transformStep.shadowInvalidationRequired;
    reusableSceneUpdateResult.basePosX = transformStep.basePosX;
    reusableSceneUpdateResult.basePosY = transformStep.basePosY;
    reusableSceneUpdateResult.basePosZ = transformStep.basePosZ;
    reusableSceneUpdateResult.activeParticles = particleStep.activeCounts.totalActive;
    frameErrorLogged = false;
    return reusableSceneUpdateResult;
    } catch (err) {
      if (!frameErrorLogged) {
        frameErrorLogged = true;
        console.warn("[A.R.C. StateDriver] Scene update error:", err);
      }
      reusableSceneUpdateResult.ok = false;
      reusableSceneUpdateResult.reactorTransformChanged = false;
      reusableSceneUpdateResult.shadowInvalidationRequired = false;
      reusableSceneUpdateResult.activeParticles = 0;
      return reusableSceneUpdateResult;
    }
  };

  /**
   * Backward-compatible wrapper for legacy callers & unit tests: runs CPU updateScene() + composer.render().
   * Primary live loop in useReactor3D.ts calls updateScene() directly and owns composer.render().
   */
  const updateFrame = (delta: number): boolean => {
    const perfNow = performance.now();
    const res = updateScene(delta);
    if (!res.ok) return false;
    try {
      const gl = params.renderer?.getContext();
      if (gl && typeof gl.isContextLost === "function" && gl.isContextLost()) {
        return false;
      }
      postfx.composer.render();
      lastFrameExecMs = lastFrameExecMs * 0.7 + (performance.now() - perfNow) * 0.3;
      frameErrorLogged = false;
      return true;
    } catch (err) {
      if (!frameErrorLogged) {
        frameErrorLogged = true;
        console.warn("[A.R.C. StateDriver] Render skipped due to WebGL context loss or error:", err);
      }
      return false;
    }
  };

  const setDiagnosticFrozenEnergyState = (next: ReactorFrozenEnergyState | null) => {
    frozenEnergyState = cloneFrozenEnergyState(next);
    if (!frozenEnergyState) {
      reusableEnergyFrameInput.lightColorOverride = undefined;
      reusableEnergyFrameInput.freezeReservoir = false;
    }
  };
  const getDiagnosticFrozenEnergyState = (): ReactorFrozenEnergyState | null =>
    cloneFrozenEnergyState(frozenEnergyState);
  const captureCurrentLightColor = (): ReactorRgbColor => ({
    r: materials.currentColor.r,
    g: materials.currentColor.g,
    b: materials.currentColor.b,
  });
  const getLightingSceneRefs = (): ReactorLightingSceneRefs => {
    lightingSceneRefs.coreSpillLight = resolvedCoreSpillLight;
    return lightingSceneRefs;
  };
  const getPrefersReducedMotion = (): boolean => prefersReducedMotion;

  return {
    updateScene,
    updateFrame,
    triggerPulse,
    setDiagnosticFrozenEnergyState,
    getDiagnosticFrozenEnergyState,
    captureCurrentLightColor,
    getLightingSceneRefs,
    getPrefersReducedMotion,
  };
}

