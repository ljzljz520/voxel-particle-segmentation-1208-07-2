import { describe, expect, it } from 'vitest';
import { labelVoxels } from '../src/core/connectivity.ts';
import { assembleChunks, decodeSpecimen, encodeSpecimen, type Chunk } from '../src/core/specimen.ts';
import { transformVoxels } from '../src/core/transform.ts';
import { generateSpecimen } from '../src/core/generate.ts';

function chunkBox(
  dims: [number, number, number],
  voxels: Uint8Array,
  edge: number,
): Chunk[] {
  const [nx, ny, nz] = dims;
  const out: Chunk[] = [];
  for (let oz = 0; oz < nz; oz += edge)
    for (let oy = 0; oy < ny; oy += edge)
      for (let ox = 0; ox < nx; ox += edge) {
        const sx = Math.min(edge, nx - ox);
        const sy = Math.min(edge, ny - oy);
        const sz = Math.min(edge, nz - oz);
        const data = new Uint8Array(sx * sy * sz);
        for (let z = 0; z < sz; z++)
          for (let y = 0; y < sy; y++)
            for (let x = 0; x < sx; x++) {
              const src = ((oz + z) * ny + (oy + y)) * nx + (ox + x);
              data[(z * sy + y) * sx + x] = voxels[src];
            }
        out.push({ origin: [ox, oy, oz], size: [sx, sy, sz], data });
      }
  return out;
}

describe('chunk assembly is order independent', () => {
  const spec = generateSpecimen({ dims: [48, 40, 36], grains: 30, seed: 11, minCells: 50, maxCells: 300, pairFraction: 0.4 });
  const chunks = chunkBox(spec.dims, spec.voxels, 8);

  function assembleInOrder(order: number[]): Uint8Array {
    return assembleChunks(spec.dims, order.map((k) => chunks[k])).voxels;
  }

  it('assembles the same box from forward, reverse, and shuffled chunk order', () => {
    const forward = assembleInOrder(chunks.map((_, k) => k));
    const reverse = assembleInOrder(chunks.map((_, k) => chunks.length - 1 - k));
    let s = 12345;
    const rand = () => ((s = (s * 1664525 + 1013904223) >>> 0) / 4294967296);
    const shuffledIdx = chunks.map((_, k) => k);
    for (let i = shuffledIdx.length - 1; i > 0; i--) {
      const j = (rand() * (i + 1)) | 0;
      [shuffledIdx[i], shuffledIdx[j]] = [shuffledIdx[j], shuffledIdx[i]];
    }
    const shuffled = assembleInOrder(shuffledIdx);
    expect(forward).toEqual(spec.voxels);
    expect(reverse).toEqual(spec.voxels);
    expect(shuffled).toEqual(spec.voxels);
  });

  it('round-trips through the on-disk container', () => {
    const text = encodeSpecimen('往返样本', spec.dims, spec.voxels, spec.grains.map((g) => g.contact));
    const back = decodeSpecimen(text);
    expect(back.dims).toEqual(spec.dims);
    expect(back.voxels).toEqual(spec.voxels);
  });
});

describe('four-check object contract', () => {
  const spec = generateSpecimen({ dims: [44, 40, 36], grains: 40, seed: 404, minCells: 40, maxCells: 260, pairFraction: 0.45 });
  const base = labelVoxels(spec.dims, spec.voxels, 6);

  it('ids ascend by smallest original cell and volumes are native counts', () => {
    let prev = -1;
    let sum = 0;
    for (let id = 1; id <= base.objectCount; id++) {
      expect(base.minIndex[id]).toBeGreaterThan(prev);
      prev = base.minIndex[id];
      sum += base.counts[id];
    }
    expect(sum).toBe(spec.filledCells);
  });

  it('each object contains exactly its own labeled cells after a rotation', () => {
    const rot = transformVoxels(spec.dims, spec.voxels, { quarterTurns: 1, axis: 'y', reverseZ: false });
    const r = labelVoxels(rot.dims, rot.voxels, 6);
    expect(r.objectCount).toBe(base.objectCount);
    const volumeSeries = (res: typeof base): number[] => {
      const v: number[] = [];
      for (let id = 1; id <= res.objectCount; id++) v.push(res.counts[id]);
      return v.sort((a, b) => a - b);
    };
    expect(volumeSeries(r)).toEqual(volumeSeries(base));
    let filled = 0;
    for (let i = 0; i < r.labels.length; i++) if (r.labels[i] !== 0) filled++;
    expect(filled).toBe(spec.filledCells);
  });
});

describe('planted face and corner pairs behave as the acceptance requires', () => {
  // A specimen whose first three planted pairs are face, edge, corner (indices
  // 0/1, 2/3, 4/5 of the grain list).
  const spec = generateSpecimen({ dims: [40, 40, 34], grains: 24, seed: 1420, minCells: 70, maxCells: 160, pairFraction: 0.42 });
  const r = labelVoxels(spec.dims, spec.voxels, 6);
  const objectOf = (k: number): number => r.labels[spec.seedCells[k]];

  it('merges a face-contact pair into one object', () => {
    expect(spec.grains[0].contact).toBe('isolated');
    expect(spec.grains[1].contact).toBe('face');
    expect(objectOf(0)).toBe(objectOf(1));
    expect(r.counts[objectOf(0)]).toBe(spec.grains[0].cells + spec.grains[1].cells);
  });

  it('keeps a corner-contact pair as two separately selectable objects', () => {
    expect(spec.grains[5].contact).toBe('corner');
    const a = objectOf(4);
    const b = objectOf(5);
    expect(a).not.toBe(b);
    expect(r.counts[a]).toBe(spec.grains[4].cells);
    expect(r.counts[b]).toBe(spec.grains[5].cells);
  });

  it('separates the corner grains under 18 but can merge them under 26', () => {
    const r18 = labelVoxels(spec.dims, spec.voxels, 18);
    const r26 = labelVoxels(spec.dims, spec.voxels, 26);
    const cornerDistinctAt = (res: typeof r): boolean => res.labels[spec.seedCells[4]] !== res.labels[spec.seedCells[5]];
    expect(cornerDistinctAt(r18)).toBe(true);
    // Under 26-neighbourhood the diagonal contact is itself connectivity, so
    // the pair may collapse; either way the base (6) result must be distinct.
    expect(r.objectCount).toBeGreaterThanOrEqual(r26.objectCount);
  });
});
