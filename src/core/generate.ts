/**
 * Synthetic specimen generator, shared by the sample build script and the
 * test suite. Grains are irregular compact blobs grown by unbiased flood
 * growth. Most are isolated; a deliberate subset is planted as pairs that
 * touch on a full face, an edge, or a single corner cell, so the tray's
 * connectivity can be checked against ground truth.
 *
 * A planted pair is accepted only after classifying the actual contact
 * between the two cell sets; a pair whose observed contact differs from the
 * intended class is discarded. Occupied cells are tracked in a flat mask and
 * a one-cell halo, so placement and collision tests are O(cells).
 */

export type ContactKind = 'isolated' | 'face' | 'edge' | 'corner';

export interface GrainSpec {
  /** Contact class of this grain against its planting partner. */
  contact: ContactKind;
  /** Number of cells in this grain. */
  cells: number;
  /** Palette/material slot, 1..255. */
  color: number;
  /** True when the grain is a broken particle that must go to the waste bag. */
  reject?: boolean;
}

export interface GeneratedSpecimen {
  dims: [number, number, number];
  /** 1 = occupied. */
  voxels: Uint8Array;
  /** Palette/material slot per occupied cell; 0 for empty. */
  colors: Uint8Array;
  /** 1 on cells of grains flagged as broken particles; those cells go to waste. */
  rejects: Uint8Array;
  /** One entry per grain, in planting order. */
  grains: GrainSpec[];
  /** Total occupied cells. */
  filledCells: number;
  /** Flat index of the first occupied cell of every grain, in order. */
  seedCells: Int32Array;
}

export interface GenerateOptions {
  dims?: [number, number, number];
  grains?: number;
  seed?: number;
  minCells?: number;
  maxCells?: number;
  /** Fraction of grains emitted as planted contact pairs. */
  pairFraction?: number;
  /** Fraction of grains planted as broken particles that must be rejected. */
  rejectFraction?: number;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const dirs: ReadonlyArray<readonly [number, number, number]> = [
  [1, 0, 0], [-1, 0, 0],
  [0, 1, 0], [0, -1, 0],
  [0, 0, 1], [0, 0, -1],
];

const offsets26: ReadonlyArray<readonly [number, number, number]> = (() => {
  const out: [number, number, number][] = [];
  for (let dz = -1; dz <= 1; dz++)
    for (let dy = -1; dy <= 1; dy++)
      for (let dx = -1; dx <= 1; dx++)
        if (dx !== 0 || dy !== 0 || dz !== 0) out.push([dx, dy, dz]);
  return out;
})();

/** Strongest contact between two disjoint occupied cell sets. */
export function classifyContact(
  a: ReadonlySet<number>,
  b: ReadonlySet<number>,
  dims: readonly [number, number, number]
): ContactKind {
  const [nx, ny, nz] = dims;
  const nxy = nx * ny;
  let face = false, edge = false, corner = false;
  for (const idx of a) {
    const x = idx % nx;
    const y = Math.floor(idx / nx) % ny;
    const z = Math.floor(idx / nxy);
    for (const [dx, dy, dz] of offsets26) {
      const xx = x + dx, yy = y + dy, zz = z + dz;
      if (xx < 0 || xx >= nx || yy < 0 || yy >= ny || zz < 0 || zz >= nz) continue;
      if (!b.has((zz * ny + yy) * nx + xx)) continue;
      const m = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
      if (m === 1) face = true;
      else if (m === 2) edge = true;
      else corner = true;
    }
  }
  return face ? 'face' : edge ? 'edge' : corner ? 'corner' : 'isolated';
}

export function generateSpecimen(opts: GenerateOptions = {}): GeneratedSpecimen {
  const dims = opts.dims ?? [64, 64, 64];
  const grainCount = opts.grains ?? 180;
  const minCells = opts.minCells ?? 120;
  const maxCells = opts.maxCells ?? 1500;
  const pairFraction = opts.pairFraction ?? 0.4;
  const rejectFraction = opts.rejectFraction ?? 0.06;
  const rand = mulberry32(opts.seed ?? 20241209);
  const [nx, ny, nz] = dims;
  const nxy = nx * ny;
  const total = nxy * nz;
  const voxels = new Uint8Array(total);
  const colors = new Uint8Array(total);
  const rejects = new Uint8Array(total);
  // 1 when the cell is occupied or lies within the one-cell halo of one.
  const blocked = new Uint8Array(total);
  const grains: GrainSpec[] = [];
  const seedCells = new Int32Array(grainCount);

  const at = (x: number, y: number, z: number) => (z * ny + y) * nx + x;

  const mark = (idx: number) => {
    const x = idx % nx;
    const y = Math.floor(idx / nx) % ny;
    const z = Math.floor(idx / nxy);
    for (let dz = -1; dz <= 1; dz++)
      for (let dy = -1; dy <= 1; dy++)
        for (let dx = -1; dx <= 1; dx++) {
          const xx = x + dx, yy = y + dy, zz = z + dz;
          if (xx < 0 || xx >= nx || yy < 0 || yy >= ny || zz < 0 || zz >= nz) continue;
          blocked[(zz * ny + yy) * nx + xx] = 1;
        }
  };

  /** Grow a blob of about `target` cells away from all blocked cells. */
  const grow = (target: number): Set<number> | null => {
    for (let tries = 0; tries < 200; tries++) {
      const sx = 1 + ((rand() * (nx - 2)) | 0);
      const sy = 1 + ((rand() * (ny - 2)) | 0);
      const sz = 1 + ((rand() * (nz - 2)) | 0);
      const start = at(sx, sy, sz);
      if (blocked[start] !== 0) continue;
      const cells = new Set<number>([start]);
      const frontier: number[] = [start];
      while (cells.size < target && frontier.length > 0) {
        const pick = (rand() * frontier.length) | 0;
        const pIdx = frontier[pick];
        const px = pIdx % nx;
        const py = Math.floor(pIdx / nx) % ny;
        const pz = Math.floor(pIdx / nxy);
        const d = dirs[(rand() * 6) | 0];
        const xx = px + d[0], yy = py + d[1], zz = pz + d[2];
        if (xx < 1 || xx >= nx - 1 || yy < 1 || yy >= ny - 1 || zz < 1 || zz >= nz - 1) {
          frontier.splice(pick, 1);
          continue;
        }
        const q = at(xx, yy, zz);
        if (blocked[q] !== 0) {
          frontier.splice(pick, 1);
          continue;
        }
        if (!cells.has(q)) {
          cells.add(q);
          frontier.push(q);
        } else if (rand() < 0.25) {
          frontier.splice(pick, 1);
        }
      }
      if (cells.size >= Math.min(8, target)) {
        // Compact the blob so its bounds match its cell count, keeping pair
        // offsets exact.
        for (const idx of cells) {
          if (blocked[idx] !== 0) return null;
        }
        return cells;
      }
    }
    return null;
  };

  const bounds = (cells: ReadonlySet<number>) => {
    let x0 = Infinity, y0 = Infinity, z0 = Infinity, x1 = -1, y1 = -1, z1 = -1;
    for (const idx of cells) {
      const x = idx % nx;
      const y = Math.floor(idx / nx) % ny;
      const z = Math.floor(idx / nxy);
      if (x < x0) x0 = x; if (y < y0) y0 = y; if (z < z0) z0 = z;
      if (x > x1) x1 = x; if (y > y1) y1 = y; if (z > z1) z1 = z;
    }
    return { x0, y0, z0, x1, y1, z1 };
  };

  const shift = (cells: ReadonlySet<number>, dx: number, dy: number, dz: number) => {
    const out = new Set<number>();
    for (const idx of cells) {
      const x = idx % nx + dx;
      const y = Math.floor(idx / nx) % ny + dy;
      const z = Math.floor(idx / nxy) + dz;
      if (x < 1 || x >= nx - 1 || y < 1 || y >= ny - 1 || z < 1 || z >= nz - 1) return null;
      out.add((z * ny + y) * nx + x);
    }
    return out;
  };

  /** No cell of `cells` lies in the halo of earlier grains. */
  const clearAt = (cells: ReadonlySet<number>): boolean => {
    for (const idx of cells) if (blocked[idx] !== 0) return false;
    return true;
  };

  /**
   * A pair partner may touch the anchor, so its collision test works against
   * actual voxels: no cell may be occupied by an earlier grain, and none may
   * be within one cell of one, except cells adjacent to the anchor itself.
   */
  const touchesOnlyAnchor = (cells: ReadonlySet<number>, anchor: ReadonlySet<number>): boolean => {
    for (const idx of cells) {
      if (blocked[idx] === 0) continue;
      const x = idx % nx;
      const y = Math.floor(idx / nx) % ny;
      const z = Math.floor(idx / nxy);
      let near = false;
      for (const [dx, dy, dz] of offsets26) {
        const xx = x + dx, yy = y + dy, zz = z + dz;
        if (xx < 0 || xx >= nx || yy < 0 || yy >= ny || zz < 0 || zz >= nz) continue;
        if (anchor.has((zz * ny + yy) * nx + xx)) { near = true; break; }
      }
      if (!near) return false;
    }
    return true;
  };

  /**
   * Contact between two placed cell sets must be exactly `kind`: at least one
   * pair at that distance class present and no pair at a closer class.
   */
  const cellsTouchOnly = (
    a: ReadonlySet<number>,
    b: ReadonlySet<number>,
    kind: ContactKind,
    boxDims: readonly [number, number, number]
  ): boolean => {
    const [bx, by, bz] = boxDims;
    const bxy = bx * by;
    let strongest = 3; // 1 face, 2 edge, 3 corner, 4 none
    for (const idx of b) {
      const x = idx % bx;
      const y = Math.floor(idx / bx) % by;
      const z = Math.floor(idx / bxy);
      for (const [dx, dy, dz] of offsets26) {
        const xx = x + dx, yy = y + dy, zz = z + dz;
        if (xx < 0 || xx >= bx || yy < 0 || yy >= by || zz < 0 || zz >= bz) continue;
        if (!a.has((zz * by + yy) * bx + xx)) continue;
        const m = Math.abs(dx) + Math.abs(dy) + Math.abs(dz);
        if (m < strongest) strongest = m;
      }
    }
    const wanted = kind === 'face' ? 1 : kind === 'edge' ? 2 : 3;
    return strongest === wanted;
  };

  const commit = (cells: ReadonlySet<number>, color: number, reject = false) => {
    for (const idx of cells) {
      voxels[idx] = 1;
      colors[idx] = color;
      if (reject) rejects[idx] = 1;
      mark(idx);
    }
  };

  const pairKinds: ContactKind[] = ['face', 'edge', 'corner'];
  const pairsWanted = Math.floor((pairFraction * grainCount) / 2);
  let pairsPlaced = 0;
  let paletteCounter = 0;
  const nextColor = () => (paletteCounter = paletteCounter % 255 + 1);

  let failures = 0;
  const maxFailures = grainCount * 60;

  const placePair = (blob: Set<number>, kind: ContactKind): void => {
    const bb = bounds(blob);
    const w = bb.x1 - bb.x0;
    const h = bb.y1 - bb.y0;
    const d = bb.z1 - bb.z0;
    const a = blob; // grown in place, already clear of every earlier grain

    const deltas: Array<[number, number, number]> =
      kind === 'face'
        ? [[w + 1, 0, 0], [-(w + 1), 0, 0], [0, h + 1, 0], [0, -(h + 1), 0], [0, 0, d + 1], [0, 0, -(d + 1)]]
        : kind === 'edge'
          ? [
              [w + 1, 1, 0], [w + 1, -1, 0], [-(w + 1), 1, 0], [-(w + 1), -1, 0],
              [0, h + 1, 1], [0, h + 1, -1], [0, -(h + 1), 1], [0, -(h + 1), -1],
              [1, 0, d + 1], [-1, 0, d + 1], [1, 0, -(d + 1)], [-1, 0, -(d + 1)],
            ]
          : [
              [w + 1, h + 1, 0], [w + 1, -(h + 1), 0], [-(w + 1), h + 1, 0], [-(w + 1), -(h + 1), 0],
              [w + 1, 0, d + 1], [w + 1, 0, -(d + 1)], [-(w + 1), 0, d + 1], [-(w + 1), 0, -(d + 1)],
              [0, h + 1, d + 1], [0, h + 1, -(d + 1)], [0, -(h + 1), d + 1], [0, -(h + 1), -(d + 1)],
              [w + 1, h + 1, 1], [w + 1, 1, d + 1],
            ];

    const shuffled = deltas.slice();
    for (let i = shuffled.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      [shuffled[i], shuffled[j]] = [shuffled[j], shuffled[i]];
    }

    for (const delta of shuffled) {
      const b = shift(a, delta[0], delta[1], delta[2]);
      if (!b || b.size !== a.size) continue;
      // Reject any cell of b adjacent to a cell of a beyond the intended
      // contact class: check b once against actual voxels.
      if (!cellsTouchOnly(a, b, kind, dims)) continue;
      if (!clearAt(b) && !touchesOnlyAnchor(b, a)) continue;

      const colorA = nextColor();
      const seedA = a.values().next().value as number;
      const rejectA = rand() < rejectFraction;
      commit(a, colorA, rejectA);
      grains.push({ contact: 'isolated', cells: a.size, color: colorA, reject: rejectA });
      seedCells[grains.length - 1] = seedA;

      const colorB = nextColor();
      const seedB = b.values().next().value as number;
      const rejectB = rand() < rejectFraction;
      commit(b, colorB, rejectB);
      grains.push({ contact: kind, cells: b.size, color: colorB, reject: rejectB });
      seedCells[grains.length - 1] = seedB;
      pairsPlaced++;
      return;
    }
    failures++;
  };

  while (grains.length < grainCount && failures < maxFailures) {
    const target = minCells + ((rand() * (maxCells - minCells + 1)) | 0);

    if (pairsPlaced < pairsWanted && grains.length + 2 <= grainCount) {
      const kind = pairKinds[pairsPlaced % 3];
      const blob = grow(target);
      if (!blob) { failures++; continue; }
      placePair(blob, kind);
      continue;
    }

    const blob = grow(target);
    if (!blob) { failures++; continue; }
    if (!clearAt(blob)) { failures++; continue; }
    const color = nextColor();
    const reject = rand() < rejectFraction;
    const seed = blob.values().next().value as number;
    commit(blob, color, reject);
    grains.push({ contact: 'isolated', cells: blob.size, color, reject });
    seedCells[grains.length - 1] = seed;
  }

  let filledCells = 0;
  for (let i = 0; i < total; i++) if (voxels[i] !== 0) filledCells++;
  return { dims, voxels, colors, rejects, grains, filledCells, seedCells };
}
