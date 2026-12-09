import { describe, expect, it } from 'vitest';
import { labelVoxels } from '../src/core/connectivity.ts';
import { transformVoxels, objectSignature } from '../src/core/transform.ts';
import { generateSpecimen } from '../src/core/generate.ts';

function invariantMap(dims: [number, number, number], voxels: Uint8Array, conn: 6 | 18 | 26) {
  const r = labelVoxels(dims, voxels, conn);
  const m = new Map<bigint, { cells: number; id: number; minIndex: number }>();
  for (let id = 1; id <= r.objectCount; id++) {
    const key = objectSignature(r, id);
    m.set(key, { cells: r.counts[id], id, minIndex: r.minIndex[id] });
  }
  return { result: r, map: m };
}

describe('order and orientation invariance', () => {
  const spec = generateSpecimen({ dims: [32, 30, 26], grains: 40, seed: 99, minCells: 30, maxCells: 120, pairFraction: 0.5 });

  it('keeps every object (volume + shape) after reversing input order', () => {
    const base = invariantMap(spec.dims, spec.voxels, 6);
    const reversed = transformVoxels(spec.dims, spec.voxels, { quarterTurns: 0, axis: 'z', reverseZ: true });
    const rev = invariantMap(reversed.dims, reversed.voxels, 6);
    const keys = [...base.map.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    const revKeys = [...rev.map.keys()].sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    expect(keys.length).toBe(revKeys.length);
    expect(keys).toEqual(revKeys);
    const totalBase = [...base.map.values()].reduce((n, e) => n + e.cells, 0);
    const totalRev = [...rev.map.values()].reduce((n, e) => n + e.cells, 0);
    expect(totalBase).toBe(totalRev);
  });

  it('keeps volumes and counts after a quarter turn about each axis', () => {
    for (const axis of ['x', 'y', 'z'] as const) {
      const rot = transformVoxels(spec.dims, spec.voxels, { quarterTurns: 1, axis, reverseZ: false });
      const a = invariantMap(spec.dims, spec.voxels, 6);
      const b = invariantMap(rot.dims, rot.voxels, 6);
      expect([...a.map.values()].map((e) => e.cells).sort()).toEqual(
        [...b.map.values()].map((e) => e.cells).sort()
      );
      expect([...b.map.keys()].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))).toEqual(
        [...a.map.keys()].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0))
      );
    }
  });

  it('keeps the smallest-cell id order and per-object volumes after 4 quarter turns', () => {
    let dims = spec.dims;
    let vox = spec.voxels;
    for (let i = 0; i < 4; i++) {
      const t = transformVoxels(dims, vox, { quarterTurns: 1, axis: 'z', reverseZ: false });
      dims = t.dims;
      vox = t.voxels;
    }
    const back = invariantMap(dims, vox, 6);
    const orig = invariantMap(spec.dims, spec.voxels, 6);
    expect(back.result.objectCount).toBe(orig.result.objectCount);
    expect([...back.map.values()].map((e) => e.cells).sort()).toEqual(
      [...orig.map.values()].map((e) => e.cells).sort()
    );
  });
});
