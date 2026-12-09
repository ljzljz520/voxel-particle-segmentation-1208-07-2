import { describe, expect, it } from 'vitest';
import { labelVoxels, faceAudit, faceMask } from '../src/core/connectivity.ts';

function box(dims: [number, number, number], cells: number[][]): Uint8Array {
  const v = new Uint8Array(dims[0] * dims[1] * dims[2]);
  for (const [x, y, z] of cells) v[(z * dims[1] + y) * dims[0] + x] = 1;
  return v;
}

describe('corner-only grains retain separate identity', () => {
  it('two cubes meeting at one corner are two objects with distinct volumes', () => {
    const dims: [number, number, number] = [4, 4, 4];
    const v = box(dims, [[0, 0, 0], [1, 1, 1], [1, 1, 1 + 1]]);
    const r = labelVoxels(dims, v, 6);
    // (0,0,0) isolated corner; (1,1,1)-(1,1,2) face adjacent pair.
    expect(r.objectCount).toBe(2);
    expect(r.counts[1]).toBe(1);
    expect(r.counts[2]).toBe(2);
    // Volumes are exact; a face-merged pair counts 2 cells.
    let sum = 0;
    for (let i = 1; i <= r.objectCount; i++) sum += r.counts[i];
    expect(sum).toBe(3);
  });

  it('face audit exposes the six faces of a lone cube and matches neighbours', () => {
    const dims: [number, number, number] = [3, 3, 3];
    const v = box(dims, [[1, 1, 1]]);
    const r = labelVoxels(dims, v, 6);
    const rows = faceAudit(r, v);
    expect(rows.length).toBe(1);
    expect(rows[0].objectId).toBe(1);
    expect(rows[0].exposed).toBe(0b111111);

    const two = box(dims, [[1, 1, 1], [2, 1, 1]]);
    const r2 = labelVoxels(dims, two, 6);
    expect(r2.objectCount).toBe(1);
    const audit = faceAudit(r2, two);
    // Shared face is gone, so -x of the second and +x of the first are hidden.
    expect(faceMask(dims, two, 1, 1, 1) & 0b1).toBe(0);
    expect(faceMask(dims, two, 2, 1, 1) & 0b1000).toBe(0);
    expect(audit.length).toBe(2);
  });
});
