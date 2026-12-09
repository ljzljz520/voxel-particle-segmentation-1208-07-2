import { describe, expect, it } from 'vitest';
import { labelVoxels } from '../src/core/connectivity.ts';
import { faceAudit } from '../src/core/connectivity.ts';
import { generateSpecimen } from '../src/core/generate.ts';
import { buildScene, disposeState } from '../src/ui/render.ts';
import { grainPalette } from '../src/core/palette.ts';

describe('tray metering end to end', () => {
  const spec = generateSpecimen({ dims: [48, 44, 40], grains: 24, seed: 5, minCells: 40, maxCells: 300, pairFraction: 0.4 });
  const r = labelVoxels(spec.dims, spec.voxels, 6);
  const scene = buildScene(spec.dims, spec.voxels, r.labels, r.counts, r.minIndex, r.objectCount, grainPalette());

  it('renders one mesh per object with exact cell volumes', () => {
    expect(scene.grains.length).toBe(r.objectCount);
    const total = scene.grains.reduce((n, g) => n + g.cells, 0);
    expect(total).toBe(spec.filledCells);
  });

  it('per-grain face audit sums to the same volumes', () => {
    const rows = faceAudit(r, spec.voxels);
    const perGrain = new Map<number, number>();
    for (const row of rows) perGrain.set(row.objectId, (perGrain.get(row.objectId) ?? 0) + 1);
    expect(perGrain.size).toBe(r.objectCount);
    for (let id = 1; id <= r.objectCount; id++) {
      expect(perGrain.get(id)).toBe(r.counts[id]);
    }
    disposeState(scene);
  });
});
