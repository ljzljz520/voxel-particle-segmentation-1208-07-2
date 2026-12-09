import { describe, expect, it } from 'vitest';
import { labelVoxels } from '../src/core/connectivity.ts';
import { referenceLabel } from './reference.ts';

function box(dims: [number, number, number], filled: number[][], code = 1): Uint8Array {
  const v = new Uint8Array(dims[0] * dims[1] * dims[2]);
  for (const [x, y, z] of filled) v[(z * dims[1] + y) * dims[0] + x] = code;
  return v;
}

describe('connected component labeling', () => {
  it('keeps two grains that meet only at a corner separate under 6-connectivity', () => {
    const dims: [number, number, number] = [4, 4, 4];
    const v = box(dims, [[0, 0, 0], [1, 1, 1]]);
    const r = labelVoxels(dims, v, 6);
    expect(r.objectCount).toBe(2);
    expect(r.counts[1]).toBe(1);
    expect(r.counts[2]).toBe(1);
    expect(Array.from(r.labels.slice(0, 3))).toEqual([1, 0, 0]);
  });

  it('merges face-adjacent grains and orders ids by smallest original cell', () => {
    const dims: [number, number, number] = [4, 4, 4];
    const v = box(dims, [[2, 2, 2], [3, 2, 2], [0, 0, 0]]);
    const r = labelVoxels(dims, v, 6);
    expect(r.objectCount).toBe(2);
    // cell (0,0,0) = index 0 -> object 1; the pair's minimum cell is at (2,2,2)
    expect(r.counts[1]).toBe(1);
    expect(r.counts[2]).toBe(2);
    expect(r.minIndex[1]).toBe(0);
    expect(r.minIndex[2]).toBe((2 * 4 + 2) * 4 + 2);
  });

  it('separates diagonal neighbours under 6 but merges them under 26', () => {
    const dims: [number, number, number] = [3, 3, 3];
    const v = box(dims, [[0, 0, 0], [1, 1, 0]]);
    expect(labelVoxels(dims, v, 6).objectCount).toBe(2);
    expect(labelVoxels(dims, v, 26).objectCount).toBe(1);
  });

  it('matches a naive reference implementation on random specimens', () => {
    for (let seed = 0; seed < 40; seed++) {
      let a = seed + 1;
      const rand = () => ((a = (a * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
      const dims: [number, number, number] = [7, 6, 5];
      const v = new Uint8Array(7 * 6 * 5);
      for (let i = 0; i < v.length; i++) if (rand() < 0.18) v[i] = 1;
      for (const c of [6, 18, 26] as const) {
        const fast = labelVoxels(dims, v, c);
        const ref = referenceLabel(dims, v, c);
        expect(fast.objectCount).toBe(ref.counts.length - 1);
        for (let id = 1; id <= fast.objectCount; id++) {
          expect(fast.counts[id]).toBe(ref.counts[id]);
          expect(fast.minIndex[id]).toBe(ref.mins[id]);
        }
        expect(Array.from(fast.labels)).toEqual(ref.ids);
      }
    }
  });
});
