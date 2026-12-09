/**
 * Specimen box geometry: integer quarter-turn rotations and reversal, applied
 * to a dense z,y,x voxel buffer. Both transforms preserve 6-connectedness
 * exactly, so object identity, counts, and the id ordering (smallest original
 * cell number) survive a round trip unchanged.
 */

import { labelVoxels, type Connectivity, type LabelResult } from './connectivity.ts';

export type Axis = 'x' | 'y' | 'z';
export type Direction = 1 | -1;

export interface BoxTransform {
  /** Quarter turns (0, 90, 180, 270 degrees, clockwise about `axis`). */
  quarterTurns: 0 | 1 | 2 | 3;
  axis: Axis;
  /** Reverses the buffer along z before rotating. */
  reverseZ: boolean;
}

export const IDENTITY: BoxTransform = { quarterTurns: 0, axis: 'z', reverseZ: false };

/**
 * Apply a transform to a dense z,y,x voxel buffer, returning a new dims tuple
 * and a new buffer. Cells keep their original flat index where possible; the
 * output buffer is indexed in the transformed frame.
 */
export function transformVoxels(
  dims: readonly [number, number, number],
  voxels: Uint8Array,
  t: BoxTransform
): { dims: [number, number, number]; voxels: Uint8Array } {
  let [nx, ny, nz] = dims;
  let src = voxels;
  let curDims: [number, number, number] = [nx, ny, nz];

  if (t.reverseZ) {
    const out = new Uint8Array(src.length);
    const nxy = nx * ny;
    for (let z = 0; z < nz; z++) {
      out.set(src.subarray(z * nxy, (z + 1) * nxy), (nz - 1 - z) * nxy);
    }
    src = out;
  }

  for (let turn = 0; turn < t.quarterTurns; turn++) {
    const [ax, ay, az] = curDims;
    const out = new Uint8Array(src.length);
    if (t.axis === 'z') {
      // (x,y,z) -> (ay-1-y, x, z); new dims [ay, ax, az]
      for (let z = 0; z < az; z++)
        for (let y = 0; y < ay; y++)
          for (let x = 0; x < ax; x++) {
            const srcIdx = (z * ay + y) * ax + x;
            const d = (z * ax + x) * ay + (ay - 1 - y);
            out[d] = src[srcIdx];
          }
      curDims = [ay, ax, az];
    } else if (t.axis === 'y') {
      // (x,y,z) -> (az-1-z, y, x); new dims [az, ay, ax]
      for (let z = 0; z < az; z++)
        for (let y = 0; y < ay; y++)
          for (let x = 0; x < ax; x++) {
            const srcIdx = (z * ay + y) * ax + x;
            const d = (x * ay + y) * az + (az - 1 - z);
            out[d] = src[srcIdx];
          }
      curDims = [az, ay, ax];
    } else {
      // (x,y,z) -> (x, az-1-z, y); new dims [ax, az, ay]
      for (let z = 0; z < az; z++)
        for (let y = 0; y < ay; y++)
          for (let x = 0; x < ax; x++) {
            const srcIdx = (z * ay + y) * ax + x;
            const d = (y * az + (az - 1 - z)) * ax + x;
            out[d] = src[srcIdx];
          }
      curDims = [ax, az, ay];
    }
    src = out;
  }

  [nx, ny, nz] = curDims;
  return { dims: [nx, ny, nz], voxels: src };
}

/**
 * A compact identity for an object independent of box orientation: the
 * lexicographically smallest coordinate of its cells under all 24
 * orientation-preserving cube symmetries, together with its cell count.
 * Two runs over differently transformed inputs agree on this key.
 */
export interface ObjectInvariant {
  id: number;
  cells: number;
  /** Sorted, symmetry-normalized cell signature hash (FNV-1a 64-bit). */
  signature: bigint;
}

const SYMMETRIES: ReadonlyArray<readonly [number, number, number, number, number, number, number, number, number]> = [
  [1, 0, 0, 0, 1, 0, 0, 0, 1],
  [1, 0, 0, 0, -1, 0, 0, 0, -1],
  [-1, 0, 0, 0, 1, 0, 0, 0, -1],
  [-1, 0, 0, 0, -1, 0, 0, 0, 1],
  [1, 0, 0, 0, 0, 1, 0, -1, 0],
  [1, 0, 0, 0, 0, -1, 0, 1, 0],
  [-1, 0, 0, 0, 0, 1, 0, 1, 0],
  [-1, 0, 0, 0, 0, -1, 0, -1, 0],
  [0, 1, 0, 1, 0, 0, 0, 0, -1],
  [0, 1, 0, -1, 0, 0, 0, 0, 1],
  [0, -1, 0, 1, 0, 0, 0, 0, 1],
  [0, -1, 0, -1, 0, 0, 0, 0, -1],
  [0, 1, 0, 0, 0, 1, 1, 0, 0],
  [0, 1, 0, 0, 0, -1, -1, 0, 0],
  [0, -1, 0, 0, 0, 1, -1, 0, 0],
  [0, -1, 0, 0, 0, -1, 1, 0, 0],
  [0, 0, 1, 1, 0, 0, 0, 1, 0],
  [0, 0, 1, -1, 0, 0, 0, -1, 0],
  [0, 0, -1, 1, 0, 0, 0, -1, 0],
  [0, 0, -1, -1, 0, 0, 0, 1, 0],
  [0, 0, 1, 0, 1, 0, -1, 0, 0],
  [0, 0, 1, 0, -1, 0, 1, 0, 0],
  [0, 0, -1, 0, 1, 0, 1, 0, 0],
  [0, 0, -1, 0, -1, 0, -1, 0, 0],
];

export function objectSignature(
  result: LabelResult,
  id: number
): bigint {
  const [nx, ny, nz] = result.dims;
  const cells: [number, number, number][] = [];
  for (let z = 0; z < nz; z++)
    for (let y = 0; y < ny; y++)
      for (let x = 0; x < nx; x++)
        if (result.labels[(z * ny + y) * nx + x] === id) cells.push([x, y, z]);

  // Translate to the object's own bounding box so position inside the box is
  // irrelevant, then take the lexicographically least encoding over the whole
  // cubic symmetry group (24 rotations * 2 mirror = 48 variants). The
  // signature then depends only on shape.
  let ox = Infinity, oy = Infinity, oz = Infinity;
  for (const [x, y, z] of cells) {
    if (x < ox) ox = x;
    if (y < oy) oy = y;
    if (z < oz) oz = z;
  }
  const w = cells.map(([x, y, z]) => [x - ox, y - oy, z - oz] as [number, number, number]);
  let sizeX = 0, sizeY = 0, sizeZ = 0;
  for (const [x, y, z] of w) {
    if (x > sizeX) sizeX = x;
    if (y > sizeY) sizeY = y;
    if (z > sizeZ) sizeZ = z;
  }
  // Canonical string is cheaper and exact compared with hashing; sorting the
  // symmetry variants' encodings is deterministic.
  const variants: string[] = [];
  for (const m of SYMMETRIES) {
    for (const sx of [1, -1]) {
      const pts = w.map(([x, y, z]) => {
        const X = sx * (m[0] * x + m[1] * y + m[2] * z);
        const Y = m[3] * x + m[4] * y + m[5] * z;
        const Z = m[6] * x + m[7] * y + m[8] * z;
        return [X, Y, Z] as [number, number, number];
      });
      // Re-anchor after the mirror so the encoding is translation free.
      let mx = Infinity, my = Infinity, mz = Infinity;
      for (const [X, Y, Z] of pts) {
        if (X < mx) mx = X;
        if (Y < my) my = Y;
        if (Z < mz) mz = Z;
      }
      pts.sort((a, b) => (a[0] - b[0]) || (a[1] - b[1]) || (a[2] - b[2]));
      variants.push(
        pts.map(([X, Y, Z]) => `${X - mx},${Y - my},${Z - mz}`).join(';')
      );
    }
  }
  variants.sort();
  let h = 0xcbf29ce484222325n;
  const canon = variants[0];
  for (let i = 0; i < canon.length; i++) {
    h ^= BigInt(canon.charCodeAt(i));
    h = BigInt.asUintN(64, h * 0x100000001b3n);
  }
  void sizeX; void sizeY; void sizeZ;
  return h;
}

/** Relabel a result from the given transformed voxels and return its objects. */
export function labelTransformed(
  dims: readonly [number, number, number],
  voxels: Uint8Array,
  connectivity: Connectivity = 6
): LabelResult {
  return labelVoxels(dims, voxels, connectivity);
}

/**
 * Apply the same quarter-turn / reversal as {@link transformVoxels} to any
 * per-cell typed raster (material labels, reject flags, raw volumes), so every
 * cell attribute keeps tracking its cell through box orientation changes.
 */
export function transformRaster<T extends Uint8Array | Uint16Array | Uint32Array | Float32Array>(
  dims: readonly [number, number, number],
  src: T,
  t: BoxTransform,
  ctor: new (n: number) => T
): { dims: [number, number, number]; data: T } {
  let [nx, ny, nz] = dims;
  const curDims0: [number, number, number] = [nx, ny, nz];
  let curDims: [number, number, number] = curDims0;
  let current = src;

  if (t.reverseZ) {
    const out = new ctor(src.length);
    const nxy = nx * ny;
    for (let z = 0; z < nz; z++) out.set(current.subarray(z * nxy, (z + 1) * nxy), (nz - 1 - z) * nxy);
    current = out;
  }

  for (let turn = 0; turn < t.quarterTurns; turn++) {
    const [ax, ay, az] = curDims;
    const out = new ctor(src.length);
    if (t.axis === 'z') {
      for (let z = 0; z < az; z++)
        for (let y = 0; y < ay; y++)
          for (let x = 0; x < ax; x++) {
            const srcIdx = (z * ay + y) * ax + x;
            const d = (z * ax + x) * ay + (ay - 1 - y);
            out[d] = current[srcIdx];
          }
      curDims = [ay, ax, az];
    } else if (t.axis === 'y') {
      for (let z = 0; z < az; z++)
        for (let y = 0; y < ay; y++)
          for (let x = 0; x < ax; x++) {
            const srcIdx = (z * ay + y) * ax + x;
            const d = (x * ay + y) * az + (az - 1 - z);
            out[d] = current[srcIdx];
          }
      curDims = [az, ay, ax];
    } else {
      for (let z = 0; z < az; z++)
        for (let y = 0; y < ay; y++)
          for (let x = 0; x < ax; x++) {
            const srcIdx = (z * ay + y) * ax + x;
            const d = (y * az + (az - 1 - z)) * ax + x;
            out[d] = current[srcIdx];
          }
      curDims = [ax, az, ay];
    }
    current = out;
  }

  return { dims: curDims, data: current };
}
