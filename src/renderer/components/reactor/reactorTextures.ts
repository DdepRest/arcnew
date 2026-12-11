import * as THREE from 'three';

let cachedBrushedMetal: THREE.CanvasTexture | null = null;
let cachedCarbonFiber: THREE.CanvasTexture | null = null;
let cachedHoloReticle: THREE.CanvasTexture | null = null;
let cachedTriangularReticle: THREE.CanvasTexture | null = null;
let cachedArcLogo: THREE.CanvasTexture | null = null;
let cachedCoreThermal: THREE.CanvasTexture | null = null;
let cachedHotCore: THREE.CanvasTexture | null = null;
let cachedOuterEnvelope: THREE.CanvasTexture | null = null;

export function clearStaticTextureCache(): void {
  try { cachedBrushedMetal?.dispose(); } catch {}
  cachedBrushedMetal = null;
  try { cachedCarbonFiber?.dispose(); } catch {}
  cachedCarbonFiber = null;
  try { cachedHoloReticle?.dispose(); } catch {}
  cachedHoloReticle = null;
  try { cachedTriangularReticle?.dispose(); } catch {}
  cachedTriangularReticle = null;
  try { cachedArcLogo?.dispose(); } catch {}
  cachedArcLogo = null;
  try { cachedCoreThermal?.dispose(); } catch {}
  cachedCoreThermal = null;
  try { cachedHotCore?.dispose(); } catch {}
  cachedHotCore = null;
  try { cachedOuterEnvelope?.dispose(); } catch {}
  cachedOuterEnvelope = null;
}

/**
 * Fast PRNG for procedural noise generation (LCG)
 */
function fastRandom(seed: { val: number }): number {
  seed.val = (seed.val * 1664525 + 1013904223) >>> 0;
  return (seed.val >>> 8) / 16777216;
}

/**
 * Creates a procedural brushed metal texture (scratches / anisotropic grain)
 */
export function createBrushedMetalTexture(width = 256, height = 256): THREE.CanvasTexture {
  if (cachedBrushedMetal) {
    cachedBrushedMetal.needsUpdate = true;
    return cachedBrushedMetal;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const imgData = ctx.createImageData(width, height);
    const data32 = new Uint32Array(imgData.data.buffer);
    const seed = { val: 1337 };

    for (let y = 0; y < height; y++) {
      const lineNoise = (fastRandom(seed) - 0.5) * 16;
      const rowOffset = y * width;
      for (let x = 0; x < width; x++) {
        const smoothWave = Math.sin((x / width) * Math.PI * 4) * 4;
        const pixelNoise = (fastRandom(seed) - 0.5) * 4;
        const val = Math.min(255, Math.max(0, (128 + lineNoise + smoothWave + pixelNoise) | 0));
        data32[rowOffset + x] = 0xFF000000 | (val << 16) | (val << 8) | val;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(2, 2);
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 8;
  cachedBrushedMetal = texture;
  return texture;
}

/**
 * Creates a procedural carbon fiber twill weave bump/roughness texture
 */
export function createCarbonFiberTexture(width = 256, height = 256): THREE.CanvasTexture {
  if (cachedCarbonFiber) {
    cachedCarbonFiber.needsUpdate = true;
    return cachedCarbonFiber;
  }
  const canvas = document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    ctx.fillStyle = '#161618';
    ctx.fillRect(0, 0, width, height);

    const tileSize = 16;
    for (let y = 0; y < height; y += tileSize) {
      for (let x = 0; x < width; x += tileSize) {
        const isOdd = ((x / tileSize) + (y / tileSize)) % 2 === 0;
        ctx.fillStyle = isOdd ? '#1e1e22' : '#151518';
        ctx.fillRect(x, y, tileSize, tileSize);

        // Soft sub-stripe highlight for subtle weave depth without hard stair-stepping
        ctx.fillStyle = isOdd ? 'rgba(255,255,255,0.035)' : 'rgba(0,0,0,0.12)';
        ctx.fillRect(x, y, tileSize, tileSize / 2);
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  texture.repeat.set(6, 6);
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.anisotropy = 8;
  cachedCarbonFiber = texture;
  return texture;
}

/**
 * Creates an intricate procedural sci-fi plasma energy texture for the reactor heart
 */
export function createPlasmaEnergyTexture(size = 256, hexColor = 0x00d4ff): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const cx = size / 2;
    const cy = size / 2;

    // White-hot inner plasma core transitioning cleanly to saturated crimson edges (compact falloff prevents logo washout).
    // Preserves radial alpha graduation for Eco additive materials while keeping a safe outer floor (>= 0.56)
    // so RepeatWrapping UV scrolling never causes 95% transparency dropouts.
    const bgGrad = ctx.createRadialGradient(cx, cy, 0, cx, cy, size * 0.5);
    const r = (hexColor >> 16) & 255;
    const g = (hexColor >> 8) & 255;
    const b = hexColor & 255;
    const hotR = Math.min(255, r + 95);
    const hotG = Math.min(255, g + 165);
    const hotB = Math.min(255, b + 150);
    const floorR = Math.max(16, Math.round(r * 0.24));
    const floorG = Math.max(6, Math.round(g * 0.20));
    const floorB = Math.max(8, Math.round(b * 0.20));
    bgGrad.addColorStop(0.0, `rgba(${hotR}, ${hotG}, ${hotB}, 0.95)`);
    bgGrad.addColorStop(0.20, `rgba(${Math.min(255, r + 45)}, ${Math.min(255, g + 55)}, ${Math.min(255, b + 48)}, 0.86)`);
    bgGrad.addColorStop(0.44, `rgba(${r}, ${g}, ${b}, 0.74)`);
    bgGrad.addColorStop(0.72, `rgba(${Math.round(r * 0.62)}, ${Math.round(g * 0.56)}, ${Math.round(b * 0.56)}, 0.64)`);
    bgGrad.addColorStop(1.0, `rgba(${floorR}, ${floorG}, ${floorB}, 0.56)`);
    ctx.fillStyle = bgGrad;
    ctx.fillRect(0, 0, size, size);

    // Subtle turbulent plasma containment filaments
    const hiR = Math.min(255, r + 70);
    const hiG = Math.min(255, g + 48);
    const hiB = Math.min(255, b + 48);
    ctx.strokeStyle = `rgba(${hiR}, ${hiG}, ${hiB}, 0.28)`;
    ctx.lineWidth = 1.3;
    for (let rad = 14; rad < size * 0.45; rad += 11) {
      ctx.beginPath();
      for (let a = 0; a <= Math.PI * 2 + 0.1; a += 0.15) {
        const noise = Math.sin(a * 6 + rad * 0.2) * 2.5 + Math.cos(a * 9) * 1.5;
        const x = cx + Math.cos(a) * (rad + noise);
        const y = cy + Math.sin(a) * (rad + noise);
        if (a === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
      ctx.stroke();
    }

    // Restrained 3-fold harmonic radial energy rays (12 rays)
    ctx.strokeStyle = `rgba(${hiR}, ${hiG}, ${hiB}, 0.18)`;
    for (let i = 0; i < 12; i++) {
      const angle = ((Math.PI * 2) / 12) * i;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * 12, cy + Math.sin(angle) * 12);
      ctx.lineTo(
        cx + Math.cos(angle) * (size * 0.45),
        cy + Math.sin(angle) * (size * 0.45)
      );
      ctx.stroke();
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.RepeatWrapping;
  texture.wrapT = THREE.RepeatWrapping;
  return texture;
}

/**
 * Deterministic thermal plasma texture for the central triangular core body (ARC-056).
 * Centered strictly at UV (0.5, 0.5) with white-amber core -> orange-red -> saturated crimson
 * -> deep ruby outer band and subtle 3-fold turbulent plasma filaments (no blue/cyan tones).
 * Owned by the static texture cache and cleared via clearStaticTextureCache().
 */
export function createCoreThermalTexture(size = 512): THREE.CanvasTexture {
  if (cachedCoreThermal) {
    cachedCoreThermal.needsUpdate = true;
    return cachedCoreThermal;
  }
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const imgData = ctx.createImageData(size, size);
    const data = imgData.data;
    const half = size * 0.5;
    const invHalf = 1 / half;

    for (let y = 0; y < size; y++) {
      const ny = (y + 0.5 - half) * invHalf;
      for (let x = 0; x < size; x++) {
        const nx = (x + 0.5 - half) * invHalf;
        const rad = Math.hypot(nx, ny);
        const ang = Math.atan2(ny, nx);

        // Downward-pointing 3-fold triangular symmetry shaping + deterministic plasma filaments
        const triHarmonic = Math.cos(3 * (ang + Math.PI / 2)) * 0.085;
        const effR = Math.max(0, rad - triHarmonic * Math.min(1, rad * 1.4));

        const f1 = Math.sin(nx * 11.0 + Math.cos(ny * 9.0) * 1.6) * Math.cos(ny * 10.5 - Math.sin(nx * 8.5) * 1.4);
        const f2 = Math.sin(rad * 22.0 - Math.cos(ang * 3.0) * 2.2 + f1 * 1.5);
        const vein = Math.pow(0.5 + 0.5 * Math.sin(ang * 6.0 + rad * 12.0 + f1 * 2.1), 2.0);
        const filament = (f1 * 0.5 + 0.5) * 0.45 + (f2 * 0.5 + 0.5) * 0.30 + vein * 0.25;

        // Coupled 3-zone thermal profile: compact warm-ivory center, bright saturated red/orange mid-zone, dark crimson outer boundary
        const baseHeat = Math.max(0, Math.min(1, 1.0 - Math.pow(effR * 1.03, 1.44)));
        const centerBoost = Math.max(0, 1.0 - Math.min(1, effR * 2.50)) * 0.12;
        const heat = Math.max(
          0,
          Math.min(1, baseHeat * (0.82 + filament * 0.28) + centerBoost)
        );

        // 4-stop thermal blackbody ramp: dark crimson boundary -> saturated red-orange -> fiery amber -> warm ivory center
        let r: number;
        let g: number;
        let b: number;
        if (heat < 0.26) {
          const t = heat / 0.26;
          r = 16 + t * 144;
          g = 2 + t * 14;
          b = 4 + t * 10;
        } else if (heat < 0.60) {
          const t = (heat - 0.26) / 0.34;
          r = 160 + t * 92;
          g = 16 + t * 88;
          b = 14 + t * 14;
        } else if (heat < 0.84) {
          const t = (heat - 0.60) / 0.24;
          r = 252 + t * 3;
          g = 104 + t * 94;
          b = 28 + t * 66;
        } else {
          const t = (heat - 0.84) / 0.16;
          r = 255;
          g = 198 + t * 36;
          b = 94 + t * 90;
        }

        const idx = (y * size + x) * 4;
        data[idx] = Math.max(0, Math.min(255, Math.round(r)));
        data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
        data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  cachedCoreThermal = texture;
  return texture;
}

/**
 * Deterministic compact white-hot to warm-amber singularity texture (ARC-056).
 * Soft edge falloff to transparent black prevents harsh polygonal edges under AdditiveBlending.
 */
export function createHotCoreTexture(size = 256): THREE.CanvasTexture {
  if (cachedHotCore) {
    cachedHotCore.needsUpdate = true;
    return cachedHotCore;
  }
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const imgData = ctx.createImageData(size, size);
    const data = imgData.data;
    const half = size * 0.5;
    const invHalf = 1 / half;

    for (let y = 0; y < size; y++) {
      const ny = (y + 0.5 - half) * invHalf;
      for (let x = 0; x < size; x++) {
        const nx = (x + 0.5 - half) * invHalf;
        const rad = Math.hypot(nx, ny);
        const ang = Math.atan2(ny, nx);

        const triShape = Math.cos(3 * (ang + Math.PI / 2)) * 0.065;
        const effR = Math.max(0, rad - triShape * Math.min(1, rad));
        const cell = 0.84 + 0.16 * Math.sin(nx * 14.0 + Math.cos(ny * 13.0)) * Math.cos(ny * 14.0 - Math.sin(nx * 12.0));
        const edgeMask = Math.max(0, Math.min(1, 1.0 - Math.pow(effR / 0.82, 1.50)));
        const core = Math.max(0, Math.min(1, Math.pow(edgeMask, 1.55) * cell));

        // Compact warm-ivory center -> warm amber -> rich orange feather -> transparent black inside r = 0.145
        const r = 246 * Math.pow(core, 0.58);
        const g = 226 * Math.pow(core, 1.12);
        const b = 188 * Math.pow(core, 1.90);
        const a = 255 * Math.pow(edgeMask, 1.25);

        const idx = (y * size + x) * 4;
        data[idx] = Math.max(0, Math.min(255, Math.round(r)));
        data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
        data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
        data[idx + 3] = Math.max(0, Math.min(255, Math.round(a)));
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  cachedHotCore = texture;
  return texture;
}

/**
 * Deterministic annular crimson corona texture for the dedicated outer plasma envelope (ARC-057).
 * Peaks across the annular envelope ring (r ~0.50..0.78) and feathers cleanly to zero at perimeter.
 * Owned by the static texture cache and cleared via clearStaticTextureCache().
 */
export function createOuterEnvelopeTexture(size = 256): THREE.CanvasTexture {
  if (cachedOuterEnvelope) {
    cachedOuterEnvelope.needsUpdate = true;
    return cachedOuterEnvelope;
  }
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const imgData = ctx.createImageData(size, size);
    const data = imgData.data;
    const half = size * 0.5;
    const invHalf = 1 / half;

    for (let y = 0; y < size; y++) {
      const ny = (y + 0.5 - half) * invHalf;
      for (let x = 0; x < size; x++) {
        const nx = (x + 0.5 - half) * invHalf;
        const rad = Math.hypot(nx, ny);
        const ang = Math.atan2(ny, nx);

        const triMod = Math.cos(3 * (ang + Math.PI / 2)) * 0.055;
        const effR = Math.max(0, rad - triMod * Math.min(1, rad));
        const innerRise = Math.max(0, Math.min(1, (effR - 0.06) / 0.26));
        const outerFall = Math.max(0, Math.min(1, 1.0 - Math.pow(Math.max(0, (effR - 0.56) / 0.42), 1.65)));
        const swirl = 0.80 + 0.20 * Math.sin(ang * 6.0 + effR * 14.0) * Math.cos(ang * 3.0 - effR * 9.0);
        const density = Math.max(0, Math.min(1, (0.38 + 0.62 * innerRise) * outerFall * swirl));

        const r = 248 * Math.pow(density, 0.72);
        const g = 68 * Math.pow(density, 1.45);
        const b = 28 * Math.pow(density, 1.75);

        const idx = (y * size + x) * 4;
        data[idx] = Math.max(0, Math.min(255, Math.round(r)));
        data[idx + 1] = Math.max(0, Math.min(255, Math.round(g)));
        data[idx + 2] = Math.max(0, Math.min(255, Math.round(b)));
        data[idx + 3] = 255;
      }
    }
    ctx.putImageData(imgData, 0, 0);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.wrapS = THREE.ClampToEdgeWrapping;
  texture.wrapT = THREE.ClampToEdgeWrapping;
  texture.generateMipmaps = true;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  cachedOuterEnvelope = texture;
  return texture;
}

/**
 * Creates a soft radial Gaussian glow texture for soft glowing particles
 */
export function createGlowParticleTexture(size = 128, hexColor = 0x00d4ff): THREE.CanvasTexture {
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const center = size / 2;
    const gradient = ctx.createRadialGradient(center, center, 0, center, center, center);
    const r = (hexColor >> 16) & 255;
    const g = (hexColor >> 8) & 255;
    const b = hexColor & 255;
    gradient.addColorStop(0, `rgba(${r}, ${g}, ${b}, 1.0)`);
    gradient.addColorStop(0.2, `rgba(${r}, ${g}, ${b}, 0.8)`);
    gradient.addColorStop(0.5, `rgba(${r}, ${g}, ${b}, 0.25)`);
    gradient.addColorStop(1.0, `rgba(${r}, ${g}, ${b}, 0.0)`);

    ctx.fillStyle = gradient;
    ctx.fillRect(0, 0, size, size);
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  return texture;
}

/**
 * Creates an intricate sci-fi reticle / HUD circle texture for glass optics
 */
export function createHolographicReticleTexture(size = 512): THREE.CanvasTexture {
  if (cachedHoloReticle) {
    cachedHoloReticle.needsUpdate = true;
    return cachedHoloReticle;
  }
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const cx = size / 2;
    const cy = size / 2;

    ctx.clearRect(0, 0, size, size);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.7)';
    ctx.lineWidth = 2;

    // Outer ring
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.45, 0, Math.PI * 2);
    ctx.stroke();

    // Dotted inner ring
    ctx.setLineDash([6, 12]);
    ctx.beginPath();
    ctx.arc(cx, cy, size * 0.38, 0, Math.PI * 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // Radial ticks
    const ticks = 36;
    for (let i = 0; i < ticks; i++) {
      const angle = (Math.PI * 2 / ticks) * i;
      const rInner = size * 0.40;
      const rOuter = size * (i % 3 === 0 ? 0.44 : 0.42);
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(angle) * rInner, cy + Math.sin(angle) * rInner);
      ctx.lineTo(cx + Math.cos(angle) * rOuter, cy + Math.sin(angle) * rOuter);
      ctx.stroke();
    }

    // Crosshairs
    ctx.lineWidth = 1.5;
    ctx.beginPath();
    ctx.moveTo(cx - size * 0.15, cy); ctx.lineTo(cx - size * 0.05, cy);
    ctx.moveTo(cx + size * 0.05, cy); ctx.lineTo(cx + size * 0.15, cy);
    ctx.moveTo(cx, cy - size * 0.15); ctx.lineTo(cx, cy - size * 0.05);
    ctx.moveTo(cx, cy + size * 0.05); ctx.lineTo(cx, cy + size * 0.15);
    ctx.stroke();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  cachedHoloReticle = texture;
  return texture;
}

/**
 * Creates an intricate triangular sci-fi reticle / HUD texture for the central triangular core
 */
export function createTriangularReticleTexture(size = 512): THREE.CanvasTexture {
  if (cachedTriangularReticle) {
    cachedTriangularReticle.needsUpdate = true;
    return cachedTriangularReticle;
  }
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = size;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const cx = size / 2;
    const cy = size / 2;

    ctx.clearRect(0, 0, size, size);
    ctx.strokeStyle = 'rgba(255, 255, 255, 0.85)';
    ctx.lineWidth = 2.5;

    const drawTriangle = (r: number, offsetAngle = -Math.PI / 2) => {
      ctx.beginPath();
      for (let i = 0; i < 3; i++) {
        const a = offsetAngle + (i * 2 * Math.PI) / 3;
        const x = cx + Math.cos(a) * r;
        const y = cy + Math.sin(a) * r;
        if (i === 0) ctx.moveTo(x, y);
        else ctx.lineTo(x, y);
      }
      ctx.closePath();
    };

    // 1. Outer Triangular Frame
    drawTriangle(size * 0.44);
    ctx.stroke();

    // 2. Secondary Dotted Inner Triangle
    ctx.setLineDash([8, 10]);
    ctx.lineWidth = 1.5;
    drawTriangle(size * 0.36);
    ctx.stroke();
    ctx.setLineDash([]);

    // 3. Central Power Triangle
    ctx.lineWidth = 2;
    drawTriangle(size * 0.22);
    ctx.stroke();

    // 4. Inverted Core Grid
    ctx.setLineDash([4, 6]);
    ctx.lineWidth = 1;
    drawTriangle(size * 0.14, Math.PI / 2);
    ctx.stroke();
    ctx.setLineDash([]);

    // 5. Corner Targeting Brackets & Ticks
    for (let i = 0; i < 3; i++) {
      const a = -Math.PI / 2 + (i * 2 * Math.PI) / 3;
      const vx = cx + Math.cos(a) * (size * 0.44);
      const vy = cy + Math.sin(a) * (size * 0.44);

      // Radial energy line from center through vertex
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.moveTo(cx + Math.cos(a) * (size * 0.15), cy + Math.sin(a) * (size * 0.15));
      ctx.lineTo(cx + Math.cos(a) * (size * 0.47), cy + Math.sin(a) * (size * 0.47));
      ctx.stroke();

      // Corner target dot
      ctx.beginPath();
      ctx.arc(vx, vy, 4, 0, Math.PI * 2);
      ctx.fillStyle = 'rgba(255, 255, 255, 0.9)';
      ctx.fill();
    }

    // 6. Perimeter Edge Measurement Ticks
    ctx.lineWidth = 1;
    for (let side = 0; side < 3; side++) {
      const a1 = -Math.PI / 2 + (side * 2 * Math.PI) / 3;
      const a2 = -Math.PI / 2 + (((side + 1) % 3) * 2 * Math.PI) / 3;
      const x1 = cx + Math.cos(a1) * (size * 0.44);
      const y1 = cy + Math.sin(a1) * (size * 0.44);
      const x2 = cx + Math.cos(a2) * (size * 0.44);
      const y2 = cy + Math.sin(a2) * (size * 0.44);

      for (let t = 1; t < 6; t++) {
        const frac = t / 6;
        const px = x1 + (x2 - x1) * frac;
        const py = y1 + (y2 - y1) * frac;
        const nx = -(y2 - y1) / size * 8;
        const ny = (x2 - x1) / size * 8;

        ctx.beginPath();
        ctx.moveTo(px, py);
        ctx.lineTo(px + nx, py + ny);
        ctx.stroke();
      }
    }
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  cachedTriangularReticle = texture;
  return texture;
}

/**
 * Creates a horizontal 16:5 custom industrial laser-engraved A.R.C. vector wordmark texture
 * seated directly in the recessed anodized upper crown channel (1024x320 default, 2048x640 at 2x,
 * 100% transparent backdrop, ARC-094 closed filled silhouettes).
 */
export function createArcCenterLogoTexture(size = 1024): THREE.CanvasTexture {
  const height = Math.round((size * 5) / 16);
  if (cachedArcLogo) {
    const cachedImg = cachedArcLogo.image as { width?: number; height?: number } | undefined;
    if (cachedImg?.width === size && cachedImg?.height === height) {
      cachedArcLogo.needsUpdate = true;
      return cachedArcLogo;
    }
    cachedArcLogo.dispose();
    cachedArcLogo = null;
  }
  const canvas = document.createElement('canvas');
  canvas.width = size;
  canvas.height = height;
  const ctx = canvas.getContext('2d');

  if (ctx) {
    const scale = size / 1024;
    ctx.clearRect(0, 0, size, height);

    type Pt2 = readonly [number, number];
    type VectorGlyphElement = {
      readonly id: 'A' | 'dot1' | 'R' | 'dot2' | 'C' | 'dot3';
      readonly contours: readonly (readonly Pt2[])[];
    };

    const makeOctagonalDot = (x: number): readonly Pt2[] => [
      [x + 8, 248],
      [x + 26, 248],
      [x + 34, 256],
      [x + 34, 274],
      [x + 26, 282],
      [x + 8, 282],
      [x, 274],
      [x, 256],
    ];

    // Authoritative ARC-094 industrial geometric contours on 1024x320 (16:5) base grid (centered at X=512, Y=42..282)
    const elements: readonly VectorGlyphElement[] = [
      {
        id: 'A',
        contours: [
          [
            [169, 42],
            [231, 42],
            [302, 282],
            [267, 282],
            [247.77, 217],
            [152.23, 217],
            [133, 282],
            [98, 282],
          ],
          [
            [194.83, 73],
            [205.17, 73],
            [238.60, 186],
            [161.40, 186],
          ],
        ],
      },
      { id: 'dot1', contours: [makeOctagonalDot(328)] },
      {
        id: 'R',
        contours: [
          [
            [398, 42],
            [542, 42],
            [576, 76],
            [576, 140],
            [542, 174],
            [584, 282],
            [548, 282],
            [506, 174],
            [432, 174],
            [432, 282],
            [398, 282],
          ],
          [
            [432, 73],
            [526, 73],
            [542, 89],
            [542, 127],
            [526, 143],
            [432, 143],
          ],
        ],
      },
      { id: 'dot2', contours: [makeOctagonalDot(610)] },
      {
        id: 'C',
        contours: [
          [
            [716, 42],
            [834, 42],
            [866, 74],
            [866, 106],
            [832, 106],
            [832, 87],
            [818, 73],
            [732, 73],
            [714, 91],
            [714, 233],
            [732, 251],
            [818, 251],
            [832, 237],
            [832, 218],
            [866, 218],
            [866, 250],
            [834, 282],
            [716, 282],
            [680, 246],
            [680, 78],
          ],
        ],
      },
      { id: 'dot3', contours: [makeOctagonalDot(892)] },
    ];

    const traceCompoundContours = (contours: readonly (readonly Pt2[])[], yOffset: number) => {
      ctx.beginPath();
      for (const contour of contours) {
        ctx.moveTo(contour[0][0] * scale, contour[0][1] * scale + yOffset);
        for (let i = 1; i < contour.length; i++) {
          ctx.lineTo(contour[i][0] * scale, contour[i][1] * scale + yOffset);
        }
        ctx.closePath();
      }
    };

    ctx.save();
    ctx.lineCap = 'butt';
    ctx.lineJoin = 'miter';
    ctx.miterLimit = 4;

    // Layer 1: Dark recessed engraved groove (-3.5px vertical offset + 7px miter surround)
    ctx.fillStyle = 'rgba(4, 6, 9, 0.94)';
    ctx.strokeStyle = 'rgba(4, 6, 9, 0.94)';
    ctx.lineWidth = 7.0 * scale;
    for (const el of elements) {
      traceCompoundContours(el.contours, -3.5 * scale);
      ctx.fill('evenodd');
      ctx.stroke();
    }

    // Layer 2: Restrained lower-edge catchlight (+3.0px vertical offset)
    ctx.fillStyle = 'rgba(196, 204, 216, 0.52)';
    for (const el of elements) {
      traceCompoundContours(el.contours, 3.0 * scale);
      ctx.fill('evenodd');
    }

    // Layer 3: Etched steel face (centered)
    ctx.fillStyle = 'rgba(168, 178, 192, 0.88)';
    for (const el of elements) {
      traceCompoundContours(el.contours, 0);
      ctx.fill('evenodd');
    }

    ctx.restore();
  }

  const texture = new THREE.CanvasTexture(canvas);
  texture.colorSpace = THREE.SRGBColorSpace;
  texture.generateMipmaps = true;
  texture.anisotropy = 16;
  texture.minFilter = THREE.LinearMipmapLinearFilter;
  texture.magFilter = THREE.LinearFilter;
  texture.needsUpdate = true;
  cachedArcLogo = texture;
  return texture;
}
