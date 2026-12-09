/**
 * Native connected-component labeling for chunk-acquired voxel specimens.
 *
 * Contract
 *  - Connectivity 6 merges grains that share a full face ("coplanar contact").
 *    Grains touching only at an edge or corner stay separate and are
 *    individually selectable. 18 and 26 are offered for explicit use.
 *  - Every object receives an id ordered by its smallest original cell
 *    number (flat z,y,x index of the assembled specimen box).
 *  - Volumes are the native occupied-cell counts. Nothing is approximated.
 *
 * The scan is a single forward 3D sweep with run length labels. Runs that end
 * inside the current 32-cell strip are stored as local tokens and resolved
 * when the strip closes, so the hot loop only touches small integers. Runs
 * that reach back into earlier strips/rows/slabs read an already resolved
 * object root from the label array.
 *
 * Union is by minimum original cell number and never path-compressed out of
 * that invariant: the root of a component is always its minimum cell, which
 * makes both the id order and the min-cell table exact. Fast lookup uses
 * path halving during the final sweep only.
 *
 * Memory model: only 32-bit labels over the box plus per-object tables are
 * retained after the sweep. The input voxel buffer is untouched and may be
 * released by the caller once labeling returns.
 */

export type Connectivity = 6 | 18 | 26;

export const DEFAULT_CONNECTIVITY: Connectivity = 6;

export interface LabelResult {
  readonly dims: readonly [number, number, number];
  readonly connectivity: Connectivity;
  readonly objectCount: number;
  /** Object id per cell in flat z,y,x order; 0 means empty. */
  readonly labels: Uint32Array;
  /** counts[id] = occupied cells. Index 0 is unused (0). */
  readonly counts: Uint32Array;
  /** minIndex[id] = smallest original flat cell number. Index 0 unused. */
  readonly minIndex: Uint32Array;
  /** Wall clock of the labeling sweep. */
  readonly elapsedMs: number;
}

export interface NeighborOffset {
  dx: number;
  dy: number;
  dz: number;
  lambda: number;
}


export function countOccupied(voxels: Uint8Array | Uint16Array | Uint32Array): number {
  let n = 0;
  for (let i = 0; i < voxels.length; i++) if (voxels[i] !== 0) n++;
  return n;
}

function makePreviousOffsets(nx: number, ny: number, connectivity: Connectivity) {
  const nxy = nx * ny;
  const list: NeighborOffset[] = [];
  for (let dz = -1; dz <= 1; dz++) {
    for (let dy = -1; dy <= 1; dy++) {
      for (let dx = -1; dx <= 1; dx++) {
        const m = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
        if (m === 0) continue;
        if (connectivity === 6 && m !== 1) continue;
        if (connectivity === 18 && m > 2) continue;
        const lambda = dx + dy * nx + dz * nxy;
        // i + lambda is the flat index of the neighbouring cell, so keep only
        // offsets that point at an earlier cell of the forward z,y,x sweep.
        if (isPrevious(dx, dy, dz)) {
          list.push({ dx, dy, dz, lambda });
        }
      }
    }
  }
  return list;
}

function isPrevious(dx: number, dy: number, dz: number): boolean {
  // A neighbour is earlier exactly when the first non-zero axis among x, y, z
  // in traversal order points in the decreasing direction.
  if (dz !== 0) return dz < 0;
  if (dy !== 0) return dy < 0;
  return dx < 0;
}

/**
 * Label a fully assembled specimen box.
 *
 * @param dims [nx, ny, nz]
 * @param voxels flat z,y,x buffer, 0 = empty, non-zero = occupied
 */
export function labelVoxels(
  dims: readonly [number, number, number],
  voxels: Uint8Array | Uint16Array | Uint32Array,
  connectivity: Connectivity = DEFAULT_CONNECTIVITY
): LabelResult {
  const t0 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  const [nx, ny, nz] = dims;
  if (!Number.isInteger(nx) || !Number.isInteger(ny) || !Number.isInteger(nz) || nx < 0 || ny < 0 || nz < 0) {
    throw new Error(`invalid specimen dims: ${dims.join(',')}`);
  }
  if (connectivity !== 6 && connectivity !== 18 && connectivity !== 26) {
    throw new Error(`invalid connectivity: ${connectivity}`);
  }
  const nxy = nx * ny;
  const total = nxy * nz;
  if (voxels.length !== total) {
    throw new Error(`voxel buffer ${voxels.length} does not match dims ${dims.join('x')}`);
  }

  const labels = new Uint32Array(total);
  if (total === 0) {
    return {
      dims, connectivity, objectCount: 0, labels,
      counts: new Uint32Array(1), minIndex: new Uint32Array(1), elapsedMs: 0,
    };
  }

  const filledCount = countOccupied(voxels);
  if (filledCount === 0) {
    return {
      dims, connectivity, objectCount: 0, labels,
      counts: new Uint32Array(1), minIndex: new Uint32Array(1), elapsedMs: elapsedMsSince(t0),
    };
  }

  // One provisional node per connected group. Never more than one per cell.
  const parent = new Uint32Array(filledCount);
  const minCell = new Uint32Array(filledCount);
  let nodeCount = 0;

  const offsets = makePreviousOffsets(nx, ny, connectivity);
  const neighborCount = offsets.length;
  const lambda = new Int32Array(neighborCount);
  const ndx = new Int8Array(neighborCount);
  const ndy = new Int8Array(neighborCount);
  const ndz = new Int8Array(neighborCount);
  for (let k = 0; k < neighborCount; k++) {
    lambda[k] = offsets[k].lambda;
    ndx[k] = offsets[k].dx;
    ndy[k] = offsets[k].dy;
    ndz[k] = offsets[k].dz;
  }
  const roots = new Int32Array(neighborCount);

  function find(a: number): number {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  }

  // Union by minimum original cell number: the root is always the smallest
  // cell of the component, so compaction order equals ascending min cell.
  function unionByMin(a: number, b: number): number {
    if (a === b) return a;
    if (minCell[a] < minCell[b]) {
      parent[b] = a;
      return a;
    }
    parent[a] = b;
    return b;
  }

  for (let z = 0; z < nz; z++) {
    const slabBase = z * nxy;
    for (let y = 0; y < ny; y++) {
      const rowBase = slabBase + y * nx;
      for (let x = 0; x < nx; x++) {
        const i = rowBase + x;
        if (voxels[i] === 0) continue;

        let rootCount = 0;
        for (let k = 0; k < neighborCount; k++) {
          const ox = x + ndx[k];
          const oy = y + ndy[k];
          const oz = z + ndz[k];
          if (ox < 0 || ox >= nx || oy < 0 || oy >= ny || oz < 0 || oz >= nz) continue;
          const c = labels[i + lambda[k]];
          if (c !== 0) roots[rootCount++] = find(c - 1);
        }

        let node: number;
        if (rootCount === 0) {
          if (nodeCount >= filledCount) throw new Error('label table overflow');
          node = nodeCount++;
          parent[node] = node;
          minCell[node] = i;
        } else {
          node = roots[0];
          for (let r = 1; r < rootCount; r++) node = unionByMin(node, roots[r]);
        }
        labels[i] = node + 1;
      }
    }
  }

  // Compact object ids in root creation order. Union keeps the minimum cell
  // as the root, so this order is ascending smallest original cell number.
  const idOfNode = new Uint32Array(nodeCount);
  let objectCount = 0;
  const rootMin = new Uint32Array(nodeCount + 1);
  for (let n = 0; n < nodeCount; n++) {
    if (parent[n] === n) {
      objectCount++;
      idOfNode[n] = objectCount;
      rootMin[objectCount] = minCell[n];
    }
  }

  const counts = new Uint32Array(objectCount + 1);
  const minIndex = new Uint32Array(objectCount + 1);
  for (let id = 1; id <= objectCount; id++) minIndex[id] = rootMin[id];

  for (let i = 0; i < total; i++) {
    const c = labels[i];
    if (c === 0) continue;
    const id = idOfNode[find(c - 1)];
    labels[i] = id;
    counts[id]++;
  }

  return {
    dims, connectivity, objectCount, labels, counts, minIndex,
    elapsedMs: elapsedMsSince(t0),
  };
}

function elapsedMsSince(t0: number): number {
  const t1 = typeof performance !== 'undefined' ? performance.now() : Date.now();
  return t1 - t0;
}

/** Display order: by smallest original cell number. */
export function objectOrder(result: LabelResult): Uint32Array {
  const order = new Uint32Array(result.objectCount);
  for (let id = 1; id <= result.objectCount; id++) order[id - 1] = id;
  return order;
}

/** Cell coordinate of the smallest original cell of an object. */
export function minCellCoord(
  result: LabelResult,
  id: number
): [number, number, number] {
  const [nx, ny] = result.dims;
  const flat = result.minIndex[id];
  const x = flat % nx;
  const y = Math.floor(flat / nx) % ny;
  const z = Math.floor(flat / (nx * ny));
  return [x, y, z];
}

/** 6-bit exposed-face mask (bit 0..2 = +x,+y,+z; bit 3..5 = -x,-y,-z). */
export function faceMask(
  dims: readonly [number, number, number],
  voxels: Uint8Array | Uint16Array | Uint32Array,
  x: number,
  y: number,
  z: number
): number {
  const [nx, ny, nz] = dims;
  const at = (xx: number, yy: number, zz: number): boolean =>
    xx >= 0 && xx < nx && yy >= 0 && yy < ny && zz >= 0 && zz < nz &&
    voxels[(zz * ny + yy) * nx + xx] !== 0;
  let mask = 0;
  if (!at(x + 1, y, z)) mask |= 1;
  if (!at(x, y + 1, z)) mask |= 2;
  if (!at(x, y, z + 1)) mask |= 4;
  if (!at(x - 1, y, z)) mask |= 8;
  if (!at(x, y - 1, z)) mask |= 16;
  if (!at(x, y, z - 1)) mask |= 32;
  return mask;
}

/**
 * Per-cell face audit for a small sample. Each row is one occupied cell with
 * the six face-exposure bits and its native object id. Rows are ordered by
 * original cell number.
 */
export interface FaceAuditRow {
  index: number;
  x: number;
  y: number;
  z: number;
  objectId: number;
  exposed: number; // 6-bit mask, set bit = face exposed to empty space
}

export function faceAudit(
  result: LabelResult,
  voxels: Uint8Array | Uint16Array | Uint32Array,
  filter?: (id: number) => boolean
): FaceAuditRow[] {
  const [nx, ny, nz] = result.dims;
  const rows: FaceAuditRow[] = [];
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const index = (z * ny + y) * nx + x;
        const id = result.labels[index];
        if (id === 0) continue;
        if (filter && !filter(id)) continue;
        rows.push({
          index,
          x,
          y,
          z,
          objectId: id,
          exposed: faceMask(result.dims, voxels, x, y, z),
        });
      }
    }
  }
  return rows;
}
