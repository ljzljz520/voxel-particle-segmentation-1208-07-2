/**
 * Reference connected-component labeling: straightforward union of every
 * occupied cell with all occupied neighbors, used by the test suite as an
 * independent oracle. Not optimized, intentionally naive.
 */
import type { Connectivity } from '../src/core/connectivity.ts';

export interface RefResult {
  ids: number[];
  counts: number[];
  mins: number[];
}

export function referenceLabel(
  dims: [number, number, number],
  voxels: Uint8Array,
  connectivity: Connectivity
): RefResult {
  const [nx, ny, nz] = dims;
  const total = nx * ny * nz;
  const parent = new Array<number>(total);
  const minCell = new Array<number>(total);
  const filled = new Array<boolean>(total);
  for (let i = 0; i < total; i++) {
    parent[i] = i;
    minCell[i] = i;
    filled[i] = voxels[i] !== 0;
  }
  const find = (a: number): number => {
    while (parent[a] !== a) {
      parent[a] = parent[parent[a]];
      a = parent[a];
    }
    return a;
  };
  const union = (a: number, b: number) => {
    const ra = find(a);
    const rb = find(b);
    if (ra === rb) return;
    if (minCell[ra] <= minCell[rb]) parent[rb] = ra;
    else parent[ra] = rb;
  };
  for (let z = 0; z < nz; z++) {
    for (let y = 0; y < ny; y++) {
      for (let x = 0; x < nx; x++) {
        const i = (z * ny + y) * nx + x;
        if (!filled[i]) continue;
        for (let dz = -1; dz <= 1; dz++) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              const m = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
              if (m === 0) continue;
              if (connectivity === 6 && m !== 1) continue;
              if (connectivity === 18 && m > 2) continue;
              const xx = x + dx;
              const yy = y + dy;
              const zz = z + dz;
              if (xx < 0 || xx >= nx || yy < 0 || yy >= ny || zz < 0 || zz >= nz) continue;
              const p = (zz * ny + yy) * nx + xx;
              if (filled[p]) union(i, p);
            }
          }
        }
      }
    }
  }

  const roots: number[] = [];
  const ids = new Array<number>(total).fill(0);
  for (let i = 0; i < total; i++) {
    if (!filled[i]) continue;
    const r = find(i);
    if (!roots.includes(r)) roots.push(r);
  }
  // Order remains by smallest original cell of every component, but read it
  // from the cells themselves since union order is not guaranteed to match.
  const rootMin = new Map<number, number>();
  for (let i = 0; i < total; i++) {
    if (!filled[i]) continue;
    const r = find(i);
    const cur = rootMin.get(r);
    if (cur === undefined || i < cur) rootMin.set(r, i);
  }
  roots.sort((a, b) => (rootMin.get(a)! - rootMin.get(b)!));
  const idOf = new Map<number, number>();
  roots.forEach((r, k) => idOf.set(r, k + 1));
  const counts = new Array<number>(roots.length + 1).fill(0);
  const mins = new Array<number>(roots.length + 1).fill(0);
  for (let i = 0; i < total; i++) {
    if (!filled[i]) continue;
    const id = idOf.get(find(i))!;
    ids[i] = id;
    counts[id]++;
  }
  roots.forEach((r, k) => (mins[k + 1] = minCell[r]));
  return { ids, counts, mins };
}
