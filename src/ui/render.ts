/**
 * Scene construction for the tray. Each grain gets one merged surface mesh
 * built in a single pass over the occupancy raster, so face culling happens
 * once and draw counts stay at one per grain.
 */
import {
  AmbientLight,
  BufferAttribute,
  BufferGeometry,
  Color,
  DirectionalLight,
  Group,
  Mesh,
  MeshStandardMaterial,
  PerspectiveCamera,
  Scene,
  Vector3,
} from 'three';

export interface GrainRenderable {
  id: number;
  mesh: Mesh;
  cells: number;
  minIndex: number;
  centre: Vector3;
}

export interface RendererState {
  scene: Scene;
  camera: PerspectiveCamera;
  root: Group;
  grains: GrainRenderable[];
  dims: readonly [number, number, number];
  byId: Map<number, GrainRenderable>;
  highlightColor: Color;
}

// Cell-face corner layouts: for each normal, the four quad corners relative
// to the cell's minimum corner, ordered to give outward-facing triangles.
const FACE_QUADS: ReadonlyArray<{
  normal: readonly [number, number, number];
  quad: ReadonlyArray<readonly [number, number, number]>;
}> = [
  { normal: [0, 0, 1], quad: [[0, 0, 1], [1, 0, 1], [1, 1, 1], [0, 1, 1]] },
  { normal: [0, 0, -1], quad: [[0, 0, 0], [0, 1, 0], [1, 1, 0], [1, 0, 0]] },
  { normal: [0, 1, 0], quad: [[0, 1, 0], [0, 1, 1], [1, 1, 1], [1, 1, 0]] },
  { normal: [0, -1, 0], quad: [[0, 0, 0], [1, 0, 0], [1, 0, 1], [0, 0, 1]] },
  { normal: [1, 0, 0], quad: [[1, 0, 0], [1, 1, 0], [1, 1, 1], [1, 0, 1]] },
  { normal: [-1, 0, 0], quad: [[0, 0, 0], [0, 0, 1], [0, 1, 1], [0, 1, 0]] },
];

interface FaceBuffers {
  pos: number[];
  nor: number[];
  col: number[];
}

export function buildScene(
  dims: readonly [number, number, number],
  voxels: Uint8Array,
  labels: Uint32Array,
  counts: Uint32Array,
  minIndex: Uint32Array,
  objectCount: number,
  palette: Float32Array
): RendererState {
  const [nx, ny, nz] = dims;
  const scene = new Scene();
  scene.background = new Color(0x0f1216);

  scene.add(new AmbientLight(0xffffff, 0.6));
  const key = new DirectionalLight(0xffffff, 1.1);
  key.position.set(1, 1.8, 1.2);
  scene.add(key);
  const fill = new DirectionalLight(0xaecbff, 0.35);
  fill.position.set(-1.2, -0.5, -0.8);
  scene.add(fill);
  const rim = new DirectionalLight(0xffe0b0, 0.25);
  rim.position.set(-0.4, 0.6, -1.4);
  scene.add(rim);

  const root = new Group();
  scene.add(root);

  const buffers = new Map<number, FaceBuffers>();
  for (let id = 1; id <= objectCount; id++) {
    buffers.set(id, { pos: [], nor: [], col: [] });
  }

  const occupied = (x: number, y: number, z: number): boolean =>
    x >= 0 && x < nx && y >= 0 && y < ny && z >= 0 && z < nz &&
    voxels[(z * ny + y) * nx + x] !== 0;

  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      const rowBase = (z * ny + y) * nx;
      for (let x = 0; x < nx; x++) {
        const fi = rowBase + x;
        if (voxels[fi] === 0) continue;
        const id = labels[fi];
        if (id === 0) continue;
        const buf = buffers.get(id)!;
        const slot = paletteSlot(id);
        const r = palette[slot * 3];
        const g = palette[slot * 3 + 1];
        const b = palette[slot * 3 + 2];

        for (let f = 0; f < FACE_QUADS.length; f++) {
          const def = FACE_QUADS[f];
          const [ndx, ndy, ndz] = def.normal;
          if (occupied(x + ndx, y + ndy, z + ndz)) continue;
          const q = def.quad;
          const emit = (a: number, b2: number, c: number) => {
            for (const k of [a, b2, c]) {
              buf.pos.push(x + q[k][0], y + q[k][1], z + q[k][2]);
              buf.nor.push(ndx, ndy, ndz);
              buf.col.push(r, g, b);
            }
          };
          emit(0, 1, 2);
          emit(0, 2, 3);
        }
      }
    }
  }

  const grains: GrainRenderable[] = [];
  const byId = new Map<number, GrainRenderable>();
  const centreAcc = new Map<number, [number, number, number, number]>();

  for (let id = 1; id <= objectCount; id++) {
    const buf = buffers.get(id)!;
    if (buf.pos.length === 0) continue;
    const positions = new Float32Array(buf.pos);
    const normals = new Float32Array(buf.nor);
    const colors = new Float32Array(buf.col);
    const geometry = new BufferGeometry();
    geometry.setAttribute('position', new BufferAttribute(positions, 3));
    geometry.setAttribute('normal', new BufferAttribute(normals, 3));
    geometry.setAttribute('color', new BufferAttribute(colors, 3));

    const colour = new Color(
      palette[paletteSlot(id) * 3],
      palette[paletteSlot(id) * 3 + 1],
      palette[paletteSlot(id) * 3 + 2],
    );
    const material = new MeshStandardMaterial({
      vertexColors: true,
      roughness: 0.6,
      metalness: 0.06,
    });
    const mesh = new Mesh(geometry, material);
    mesh.name = `grain-${id}`;
    mesh.userData.grainId = id;
    mesh.userData.baseColour = colour.clone();
    geometry.computeBoundingSphere();
    geometry.computeBoundingBox();
    root.add(mesh);

    // Centre from surviving vertices is close enough for framing.
    const sph = geometry.boundingSphere!;
    const centre = sph.center.clone();
    grains.push({
      id,
      mesh,
      cells: counts[id],
      minIndex: minIndex[id],
      centre,
    });
    byId.set(id, grains[grains.length - 1]);
  }
  void centreAcc;

  return {
    scene,
    camera: new PerspectiveCamera(42, 1, 0.1, 1e5),
    root,
    grains,
    dims,
    byId,
    highlightColor: new Color(0xffd54a),
  };
}

export function paletteSlot(id: number): number {
  return ((id - 1) % 180) + 1;
}

export function disposeState(state: RendererState): void {
  state.root.traverse((obj) => {
    if ((obj as Mesh).isMesh) {
      const mesh = obj as Mesh;
      mesh.geometry.dispose();
      const mat = mesh.material;
      if (Array.isArray(mat)) mat.forEach((m) => m.dispose());
      else mat.dispose();
    }
  });
  state.scene.clear();
}

export function specimenBounds(
  dims: readonly [number, number, number],
  labels: Uint32Array
): { centre: Vector3; radius: number } {
  const [nx, ny, nz] = dims;
  const nxy = nx * ny;
  let minX = Infinity, minY = Infinity, minZ = Infinity;
  let maxX = -Infinity, maxY = -Infinity, maxZ = -Infinity;
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++) {
      const rowBase = (z * ny + y) * nx;
      for (let x = 0; x < nx; x++) {
        if (labels[rowBase + x] === 0) continue;
        if (x < minX) minX = x;
        if (y < minY) minY = y;
        if (z < minZ) minZ = z;
        if (x > maxX) maxX = x;
        if (y > maxY) maxY = y;
        if (z > maxZ) maxZ = z;
      }
    }
  if (!Number.isFinite(minX)) return { centre: new Vector3(0, 0, 0), radius: 10 };
  const centre = new Vector3((minX + maxX) / 2, (minY + maxY) / 2, (minZ + maxZ) / 2);
  void nxy;
  const radius = Math.max(maxX - minX, maxY - minY, maxZ - minZ) * 0.75 + 4;
  return { centre, radius };
}
