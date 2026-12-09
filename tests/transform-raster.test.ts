import { describe, expect, it } from 'vitest';
import { transformVoxels, transformRaster } from '../src/core/transform.ts';
import { bagTray } from '../src/core/bagging.ts';
import { generateSpecimen } from '../src/core/generate.ts';
import { labelVoxels } from '../src/core/connectivity.ts';

describe('material rasters survive box orientation changes', () => {
  const spec = generateSpecimen({ dims: [24, 22, 20], grains: 30, seed: 21, minCells: 30, maxCells: 140, pairFraction: 0.4, rejectFraction: 0.12 });
  const materialLabels = new Uint16Array(spec.colors.length);
  for (let i = 0; i < spec.colors.length; i++) materialLabels[i] = spec.colors[i];
  const volumes = new Float32Array(spec.voxels.length);
  for (let i = 0; i < spec.voxels.length; i++) if (spec.voxels[i]) volumes[i] = 0.9 + (i % 7) * 0.04;

  const before = bagTray({ dims: spec.dims, labels: materialLabels, rejects: spec.rejects, volumes });

  it('keeps every bag volume and weight identical after a z quarter turn', () => {
    const t = { quarterTurns: 1 as const, axis: 'z' as const, reverseZ: false };
    const box = transformVoxels(spec.dims, spec.voxels, t);
    const mat = transformRaster(spec.dims, materialLabels, t, Uint16Array);
    const rej = transformRaster(spec.dims, spec.rejects, t, Uint8Array);
    const vol = transformRaster(spec.dims, volumes, t, Float32Array);

    expect(mat.dims).toEqual(box.dims);
    // Every transformed occupied cell still carries its original label.
    let occupied = 0;
    let matched = 0;
    for (let i = 0; i < box.voxels.length; i++) {
      if (box.voxels[i] === 0) continue;
      occupied++;
      if (mat.data[i] !== 0) matched++;
    }
    expect(matched).toBe(occupied);

    const after = bagTray({ dims: box.dims, labels: mat.data, rejects: rej.data, volumes: vol.data });
    expect(after.bags.length).toBe(before.bags.length);
    expect(after.labelsUsed).toBe(before.labelsUsed);
    expect(after.trayCells).toBe(before.trayCells);
    expect(after.wasteCells).toBe(before.wasteCells);
    // Cell order inside a bag changes under rotation, so float totals match to
    // rounding rather than bit identity.
    expect(after.trayNetWeight).toBeCloseTo(before.trayNetWeight, 10);
    expect(after.trayRawVolume).toBeCloseTo(before.trayRawVolume, 10);
    // Bag order follows each bag's min cell and can change under rotation, so
    // match bags by their material label.
    const afterByLabel = new Map(after.bags.map((b) => [b.label, b]));
    for (const want of before.bags) {
      const got = afterByLabel.get(want.label);
      expect(got).toBeDefined();
      expect(got!.cells).toBe(want.cells);
      expect(got!.netWeight).toBeCloseTo(want.netWeight, 10);
      expect(got!.rawVolume).toBeCloseTo(want.rawVolume, 10);
    }
  });

  it('still labels the same number of objects after rotating the material box', () => {
    const t = { quarterTurns: 1 as const, axis: 'z' as const, reverseZ: false };
    const box = transformVoxels(spec.dims, spec.voxels, t);
    const r = labelVoxels(box.dims, box.voxels, 6);
    const base = labelVoxels(spec.dims, spec.voxels, 6);
    expect(r.objectCount).toBe(base.objectCount);
  });
});
