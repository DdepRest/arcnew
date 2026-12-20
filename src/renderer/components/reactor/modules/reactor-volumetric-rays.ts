import * as THREE from 'three';

export interface VolumetricRaysUpdateParams {
  enabled: boolean;
  color: THREE.Color;
  intensity: number;
  time: number;
  midLevel: number;
}

const VOLUMETRIC_RAYS_VERTEX_SHADER = /* glsl */ `
  varying vec3 vLocalPos;
  varying vec3 vViewDir;
  varying vec3 vNormalView;

  void main() {
    vLocalPos = position;
    vec4 mvPosition = modelViewMatrix * vec4(position, 1.0);
    vViewDir = normalize(-mvPosition.xyz);
    vNormalView = normalize(normalMatrix * normal);
    gl_Position = projectionMatrix * mvPosition;
  }
`;

const VOLUMETRIC_RAYS_FRAGMENT_SHADER = /* glsl */ `
  uniform vec3 uColor;
  uniform float uIntensity;
  uniform vec2 uPhasePrimary;
  uniform vec2 uPhaseSecondary;
  uniform float uMidLevel;

  varying vec3 vLocalPos;
  varying vec3 vViewDir;
  varying vec3 vNormalView;

  void main() {
    float r = length(vLocalPos.xy);

    // Protect central A / R / C emblem readability: attenuate inner disc r < 0.48
    // and fade smoothly toward the outer chamber aperture rim r = 1.16
    float innerClear = smoothstep(0.24, 0.58, r);
    float outerFade = 1.0 - smoothstep(0.74, 1.16, r);
    float radialBand = innerClear * outerFade;

    // 6-blade aperture light shafts via exact triple/sextuple-angle identities (no atan/cos/sin)
    float invR = 1.0 / max(r, 1e-6);
    float c = vLocalPos.x * invR;
    float s = vLocalPos.y * invR;
    float c2 = c * c;
    float s2 = s * s;
    float c3 = c * (c2 - 3.0 * s2);
    float s3 = s * (3.0 * c2 - s2);
    float c6 = c3 * c3 - s3 * s3;
    float s6 = 2.0 * c3 * s3;
    float shaftPrimary = 0.5 + 0.5 * (c6 * uPhasePrimary.x + s6 * uPhasePrimary.y);
    float shaftSecondary = 0.5 + 0.5 * (s3 * uPhaseSecondary.x + c3 * uPhaseSecondary.y);
    float shaftPattern = mix(0.42, 1.0, pow(shaftPrimary, 1.45) * 0.72 + shaftSecondary * 0.28);

    // Depth fade along Z (-0.32 at plasma well to +0.16 below optic glass)
    float zNorm = clamp((vLocalPos.z + 0.32) / 0.48, 0.0, 1.0);
    float depthFade = (1.0 - zNorm * 0.55) * smoothstep(0.0, 0.22, zNorm);

    float viewFacing = 0.55 + 0.45 * abs(dot(vNormalView, vViewDir));
    float energy = radialBand * shaftPattern * depthFade * viewFacing * uIntensity * (1.0 + uMidLevel * 0.38);

    vec3 warmCoreTint = mix(uColor, vec3(1.0, 0.58, 0.26), 0.24);
    gl_FragColor = vec4(warmCoreTint * energy, clamp(energy * 0.65, 0.0, 0.58));
  }
`;

/**
 * Builds the localized 3D aperture light-scattering cone (`arc-core-volumetric-rays`).
 * Positioned at z = -0.32..+0.16 (strictly behind the optic glass z = 0.34 and A.R.C. emblem z = 0.38).
 * Controlled by `GraphicsConfig.volumetricRays` (active in Cinematic / Showcase, zero cost when hidden).
 */
export function createCoreVolumetricRays(initialColorHex: number): THREE.Mesh {
  const geo = new THREE.CylinderGeometry(1.14, 0.44, 0.48, 36, 1, true);
  geo.rotateX(Math.PI / 2);

  const mat = new THREE.ShaderMaterial({
    uniforms: {
      uColor: { value: new THREE.Color(initialColorHex) },
      uIntensity: { value: 0.0 },
      uPhasePrimary: { value: new THREE.Vector2(1.0, 0.0) },
      uPhaseSecondary: { value: new THREE.Vector2(1.0, 0.0) },
      uMidLevel: { value: 0.0 },
    },
    vertexShader: VOLUMETRIC_RAYS_VERTEX_SHADER,
    fragmentShader: VOLUMETRIC_RAYS_FRAGMENT_SHADER,
    transparent: true,
    blending: THREE.AdditiveBlending,
    depthWrite: false,
    side: THREE.DoubleSide,
  });

  const mesh = new THREE.Mesh(geo, mat);
  mesh.name = 'arc-core-volumetric-rays';
  mesh.position.set(0, 0, -0.08);
  mesh.renderOrder = 5;
  mesh.visible = false;
  mesh.updateMatrix();
  mesh.matrixAutoUpdate = false;
  return mesh;
}

export function updateCoreVolumetricRays(
  mesh: THREE.Mesh | null,
  params: VolumetricRaysUpdateParams
): void {
  if (!mesh) return;
  const shouldShow = params.enabled && params.intensity > 0.005;
  if (mesh.visible !== shouldShow) {
    mesh.visible = shouldShow;
  }
  if (!shouldShow) return;

  const mat = mesh.material as THREE.ShaderMaterial;
  if (mat && mat.uniforms) {
    const a1 = params.time * 0.28;
    const a2 = params.time * 0.18;
    mat.uniforms.uColor.value.copy(params.color);
    mat.uniforms.uIntensity.value = Math.max(0.0, Math.min(1.35, params.intensity));
    mat.uniforms.uPhasePrimary.value.set(Math.cos(a1), Math.sin(a1));
    mat.uniforms.uPhaseSecondary.value.set(Math.cos(a2), Math.sin(a2));
    mat.uniforms.uMidLevel.value = Math.max(0.0, Math.min(1.0, params.midLevel));
  }
}
