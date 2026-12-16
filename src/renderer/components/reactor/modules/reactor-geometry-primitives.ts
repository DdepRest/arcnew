import * as THREE from 'three';
import * as BufferGeometryUtils from 'three/addons/utils/BufferGeometryUtils.js';

/** Ensures `uv2` exists on any BufferGeometry so PBR `aoMap` samples properly. */
export function ensureUv2(geo: THREE.BufferGeometry | null | undefined): void {
  if (!geo) return;
  const uv = geo.getAttribute('uv');
  if (uv && !geo.getAttribute('uv2')) geo.setAttribute('uv2', uv.clone());
}

/** Box-projected world-scale UVs for ExtrudeGeometry and custom solids. */
export function applyBoxProjectedUvs(geo: THREE.BufferGeometry, uvScale = 0.35): THREE.BufferGeometry {
  if (!geo.getAttribute('normal')) {
    geo.computeVertexNormals();
  }
  const pos = geo.getAttribute('position');
  const norm = geo.getAttribute('normal');
  if (!pos || !norm) return geo;

  const uvs = new Float32Array(pos.count * 2);
  for (let i = 0; i < pos.count; i++) {
    const x = pos.getX(i);
    const y = pos.getY(i);
    const z = pos.getZ(i);
    const ax = Math.abs(norm.getX(i));
    const ay = Math.abs(norm.getY(i));
    const az = Math.abs(norm.getZ(i));

    let u: number;
    let v: number;
    if (az >= ax && az >= ay) {
      u = x * uvScale;
      v = y * uvScale;
    } else if (ax >= ay && ax >= az) {
      u = z * uvScale;
      v = y * uvScale;
    } else {
      u = x * uvScale;
      v = z * uvScale;
    }
    uvs[i * 2] = u;
    uvs[i * 2 + 1] = v;
  }

  geo.setAttribute('uv', new THREE.BufferAttribute(uvs, 2));
  geo.setAttribute('uv2', new THREE.BufferAttribute(uvs.slice(), 2));
  return geo;
}

export function createBeveledArcSector(
  innerR: number,
  outerR: number,
  startAngle: number,
  endAngle: number,
  depth: number,
  bevelSize = 0.045,
  bevelThickness = 0.045,
  curveSegments = 20
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  shape.moveTo(Math.cos(startAngle) * outerR, Math.sin(startAngle) * outerR);
  shape.absarc(0, 0, outerR, startAngle, endAngle, false);
  shape.lineTo(Math.cos(endAngle) * innerR, Math.sin(endAngle) * innerR);
  shape.absarc(0, 0, innerR, endAngle, startAngle, true);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelSegments: 2,
    curveSegments,
  });
  geo.translate(0, 0, -depth * 0.5);
  geo.computeVertexNormals();
  return applyBoxProjectedUvs(geo, 0.24);
}

export function createBeveledTrapezoid(
  bottomW: number,
  topW: number,
  height: number,
  depth: number,
  bevelSize = 0.04,
  bevelThickness = 0.04
): THREE.BufferGeometry {
  const hwBot = bottomW * 0.5;
  const hwTop = topW * 0.5;
  const hh = height * 0.5;

  const shape = new THREE.Shape();
  shape.moveTo(-hwBot, -hh);
  shape.lineTo(hwBot, -hh);
  shape.lineTo(hwTop, hh);
  shape.lineTo(-hwTop, hh);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelSegments: 2,
    curveSegments: 4,
  });
  geo.translate(0, 0, -depth * 0.5);
  geo.computeVertexNormals();
  return applyBoxProjectedUvs(geo, 0.35);
}

export function createBeveledHexagon(
  radius: number,
  depth: number,
  bevelSize = 0.03,
  bevelThickness = 0.03
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  for (let i = 0; i < 6; i++) {
    const a = (Math.PI / 3) * i + Math.PI / 6;
    const x = Math.cos(a) * radius;
    const y = Math.sin(a) * radius;
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelSegments: 2,
    curveSegments: 4,
  });
  geo.translate(0, 0, -depth * 0.5);
  geo.computeVertexNormals();
  return applyBoxProjectedUvs(geo, 0.5);
}

export function createBeveledPolygon(
  points: Array<[number, number]>,
  depth: number,
  bevelSize = 0.04,
  bevelThickness = 0.04,
  uvScale = 0.32
): THREE.BufferGeometry {
  const shape = new THREE.Shape();
  points.forEach(([x, y], idx) => {
    if (idx === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  });
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelSegments: 2,
    curveSegments: 4,
  });
  geo.translate(0, 0, -depth * 0.5);
  geo.computeVertexNormals();
  return applyBoxProjectedUvs(geo, uvScale);
}

function buildTrianglePoints(radius: number, rotationOffset = -Math.PI / 2): THREE.Vector2[] {
  const pts: THREE.Vector2[] = [];
  for (let i = 0; i < 3; i++) {
    const a = rotationOffset + ((Math.PI * 2) / 3) * i;
    pts.push(new THREE.Vector2(Math.cos(a) * radius, Math.sin(a) * radius));
  }
  return pts;
}

export function createBeveledTriangleFrame(
  outerR: number,
  innerR: number,
  depth: number,
  bevelSize = 0.035,
  bevelThickness = 0.035,
  rotationOffset = -Math.PI / 2
): THREE.BufferGeometry {
  const outerPts = buildTrianglePoints(outerR, rotationOffset);
  const shape = new THREE.Shape();
  shape.moveTo(outerPts[0].x, outerPts[0].y);
  shape.lineTo(outerPts[1].x, outerPts[1].y);
  shape.lineTo(outerPts[2].x, outerPts[2].y);
  shape.closePath();

  const innerPts = buildTrianglePoints(innerR, rotationOffset);
  const hole = new THREE.Path();
  hole.moveTo(innerPts[0].x, innerPts[0].y);
  hole.lineTo(innerPts[2].x, innerPts[2].y);
  hole.lineTo(innerPts[1].x, innerPts[1].y);
  hole.closePath();
  shape.holes.push(hole);

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelSegments: 2,
    curveSegments: 6,
  });
  geo.translate(0, 0, -depth * 0.5);
  geo.computeVertexNormals();
  return applyBoxProjectedUvs(geo, 0.35);
}

export function createBeveledTriangleSolid(
  radius: number,
  depth: number,
  bevelSize = 0.025,
  bevelThickness = 0.025,
  rotationOffset = -Math.PI / 2
): THREE.BufferGeometry {
  const pts = buildTrianglePoints(radius, rotationOffset);
  const shape = new THREE.Shape();
  shape.moveTo(pts[0].x, pts[0].y);
  shape.lineTo(pts[1].x, pts[1].y);
  shape.lineTo(pts[2].x, pts[2].y);
  shape.closePath();

  const geo = new THREE.ExtrudeGeometry(shape, {
    depth,
    bevelEnabled: true,
    bevelThickness,
    bevelSize,
    bevelSegments: 2,
    curveSegments: 4,
  });
  geo.translate(0, 0, -depth * 0.5);
  geo.computeVertexNormals();
  return applyBoxProjectedUvs(geo, 0.4);
}

export function createChamferedRingLathe(
  profilePoints: Array<[number, number]>,
  radialSegments = 72
): THREE.BufferGeometry {
  const pts = profilePoints.map(([r, z]) => new THREE.Vector2(r, z));
  const geo = new THREE.LatheGeometry(pts, radialSegments);
  geo.rotateX(Math.PI / 2);
  geo.computeVertexNormals();
  return applyBoxProjectedUvs(geo, 0.22);
}

function normalizeBatchGeometry(raw: THREE.BufferGeometry): THREE.BufferGeometry {
  if (!raw.getAttribute('normal')) {
    raw.computeVertexNormals();
  }
  const pos = raw.getAttribute('position');
  if (pos && !raw.getAttribute('uv')) {
    applyBoxProjectedUvs(raw, 0.35);
  } else {
    ensureUv2(raw);
  }
  for (const attrName of Object.keys(raw.attributes)) {
    if (attrName !== 'position' && attrName !== 'normal' && attrName !== 'uv' && attrName !== 'uv2') {
      raw.deleteAttribute(attrName);
    }
  }
  return raw;
}

function weldMergedGeometry(mergedGeo: THREE.BufferGeometry): THREE.BufferGeometry {
  try {
    const welded = BufferGeometryUtils.mergeVertices(mergedGeo, 1e-4);
    if (welded && welded !== mergedGeo) { mergedGeo.dispose(); ensureUv2(welded); return welded; }
  } catch { /* fallback to unwelded */ }
  ensureUv2(mergedGeo);
  return mergedGeo;
}

/** Bakes an InstancedMesh into local BufferGeometries relative to targetParent without disposing source geometry. */
export function bakeInstancedMeshGeometries(instancedMesh: THREE.InstancedMesh, targetParent?: THREE.Object3D | null): THREE.BufferGeometry[] {
  const count = instancedMesh.count;
  if (!instancedMesh.geometry || count <= 0) return [];
  instancedMesh.updateMatrixWorld(true);
  targetParent?.updateMatrixWorld(true);
  const baseMatrix = targetParent ? targetParent.matrixWorld.clone().invert().multiply(instancedMesh.matrixWorld) : instancedMesh.matrixWorld.clone();
  const instanceMat = new THREE.Matrix4();
  const combinedMat = new THREE.Matrix4();
  const baked: THREE.BufferGeometry[] = [];
  for (let i = 0; i < count; i++) {
    instancedMesh.getMatrixAt(i, instanceMat);
    combinedMat.multiplyMatrices(baseMatrix, instanceMat);
    const cloned = instancedMesh.geometry.clone();
    cloned.applyMatrix4(combinedMat);
    baked.push(normalizeBatchGeometry(cloned));
  }
  return baked;
}

/** Bakes static InstancedMeshes sharing one material into a single welded static Mesh, disposing originals. */
export function mergeBakedInstancedMeshes(
  instancedMeshes: THREE.InstancedMesh[],
  material: THREE.Material,
  targetParent: THREE.Object3D,
  name: string
): THREE.Mesh | null {
  if (instancedMeshes.length === 0) return null;
  const bakedList: THREE.BufferGeometry[] = [];
  for (const inst of instancedMeshes) for (const g of bakeInstancedMeshGeometries(inst, targetParent)) bakedList.push(g);
  if (bakedList.length === 0) return null;
  const allIndexed = bakedList.every((g) => Boolean(g.index));
  const normalized = bakedList.map((g) => {
    if (!allIndexed && g.index) { const ni = g.toNonIndexed(); g.dispose(); return ni; }
    return g;
  });
  const mergedRaw = BufferGeometryUtils.mergeGeometries(normalized, false);
  for (const g of normalized) g.dispose();
  const disposedOriginals = new Set<THREE.BufferGeometry>();
  for (const inst of instancedMeshes) {
    inst.parent?.remove(inst);
    if (inst.geometry && !disposedOriginals.has(inst.geometry)) { disposedOriginals.add(inst.geometry); inst.geometry.dispose(); }
    inst.dispose?.();
  }
  if (!mergedRaw) return null;
  const mergedMesh = new THREE.Mesh(weldMergedGeometry(mergedRaw), material);
  mergedMesh.name = name; mergedMesh.updateMatrix(); mergedMesh.matrixAutoUpdate = false;
  targetParent.add(mergedMesh);
  return mergedMesh;
}

function isFiniteMatrix4(m: THREE.Matrix4): boolean {
  for (let i = 0; i < 16; i++) if (!Number.isFinite(m.elements[i])) return false;
  return true;
}

/** Merges static meshes sharing one material into a single welded draw call in targetParent local space, committing atomically. */
export function mergeGeometryBatch(meshes: THREE.Mesh[], material: THREE.Material, targetParent: THREE.Object3D, name: string): THREE.Mesh | null {
  if (meshes.length === 0) return null;
  targetParent.updateMatrixWorld(true);
  for (const mesh of meshes) mesh.updateMatrixWorld(true);
  if (!isFiniteMatrix4(targetParent.matrixWorld) || Math.abs(targetParent.matrixWorld.determinant()) <= 1e-10) return null;
  const invParentWorld = targetParent.matrixWorld.clone().invert();
  if (!isFiniteMatrix4(invParentWorld)) return null;
  const allIndexed = meshes.every((m) => Boolean(m.geometry?.index));
  const geos: THREE.BufferGeometry[] = [];
  const disposeTemps = () => { for (const g of geos) { try { g.dispose(); } catch {} } };
  let mergedRaw: THREE.BufferGeometry | null = null;
  try {
    const localMat = new THREE.Matrix4();
    for (const mesh of meshes) {
      if (!mesh.geometry || !isFiniteMatrix4(mesh.matrixWorld)) { disposeTemps(); return null; }
      localMat.multiplyMatrices(invParentWorld, mesh.matrixWorld);
      if (!isFiniteMatrix4(localMat)) { disposeTemps(); return null; }
      const raw = !allIndexed && mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
      raw.applyMatrix4(localMat);
      geos.push(normalizeBatchGeometry(raw));
    }
    mergedRaw = BufferGeometryUtils.mergeGeometries(geos, false);
    disposeTemps();
    if (!mergedRaw) return null;
    const mergedMesh = new THREE.Mesh(weldMergedGeometry(mergedRaw), material);
    mergedMesh.name = name; mergedMesh.updateMatrix(); mergedMesh.matrixAutoUpdate = false;
    targetParent.add(mergedMesh);
    const disposed = new Set<THREE.BufferGeometry>();
    for (const mesh of meshes) {
      mesh.parent?.remove(mesh);
      if (mesh.geometry && !disposed.has(mesh.geometry)) { disposed.add(mesh.geometry); mesh.geometry.dispose(); }
    }
    return mergedMesh;
  } catch {
    disposeTemps();
    if (mergedRaw) { try { mergedRaw.dispose(); } catch {} }
    return null;
  }
}
