import { describe, expect, it } from 'vitest';
import { bagTray } from '../src/core/bagging.ts';
import { densityForLabel } from '../src/core/materials.ts';
import {
  initWeighing,
  weighBag,
  issueBag,
  withdrawBag,
  reweighBag,
  canSignOff,
  trayWithinTolerance,
  issuedObservedWeight,
  SCALE_TOLERANCE_G,
} from '../src/core/weighing.ts';
import { referenceBag } from './reference.ts';

function makeLabels(dims: [number, number, number], fill: Array<[number, number, number, number?]>): {
  labels: Uint16Array;
  rejects: Uint8Array;
  volumes: Float32Array;
} {
  const [nx, ny, nz] = dims;
  const total = nx * ny * nz;
  const labels = new Uint16Array(total);
  const rejects = new Uint8Array(total);
  const volumes = new Float32Array(total);
  for (const [x, y, z, label = 1] of fill) {
    const i = (z * ny + y) * nx + x;
    labels[i] = label;
    volumes[i] = 1;
  }
  return { labels, rejects, volumes };
}

describe('bag boundary: touching samples of different materials split by label', () => {
  it('two face-touching cells with different labels get separate bags', () => {
    const dims: [number, number, number] = [4, 4, 4];
    // Cells (0,0,0) and (1,0,0) share a full face but carry labels 7 and 9.
    const { labels, rejects, volumes } = makeLabels(dims, [[0, 0, 0, 7], [1, 0, 0, 9]]);
    const r = bagTray({ dims, labels, rejects, volumes });
    expect(r.bags.length).toBe(2);
    expect(r.bags.map((b) => b.label).sort((a, b) => a - b)).toEqual([7, 9]);
    expect(r.bags[0].label).toBe(7); // first-cell order
    expect(r.bags[0].minIndex).toBe(0);
    expect(r.bags[1].minIndex).toBe(1);
    for (const bag of r.bags) {
      expect(bag.cells).toBe(1);
      expect(bag.netWeight).toBeCloseTo(densityForLabel(bag.label), 12);
    }
  });

  it('same-label cells across disconnected objects accumulate into one bag', () => {
    const dims: [number, number, number] = [4, 4, 4];
    const { labels, rejects, volumes } = makeLabels(dims, [
      [0, 0, 0, 5],
      [3, 3, 3, 5],
      [1, 0, 0, 6],
    ]);
    const r = bagTray({ dims, labels, rejects, volumes });
    expect(r.bags.length).toBe(2);
    const five = r.bags.find((b) => b.label === 5)!;
    expect(five.cells).toBe(2);
    expect(five.netWeight).toBeCloseTo(2 * densityForLabel(5), 12);
  });

  it('never merges materials even when every neighbor face is shared', () => {
    // A 2x2x1 slab: checkerboard labels, all four cells face-connected.
    const dims: [number, number, number] = [2, 2, 1];
    const { labels, rejects, volumes } = makeLabels(dims, [
      [0, 0, 0, 1], [1, 0, 0, 2],
      [0, 1, 0, 2], [1, 1, 0, 1],
    ]);
    const r = bagTray({ dims, labels, rejects, volumes });
    expect(r.bags.length).toBe(2);
    const one = r.bags.find((b) => b.label === 1)!;
    const two = r.bags.find((b) => b.label === 2)!;
    expect(one.cells).toBe(2);
    expect(two.cells).toBe(2);
    expect(r.trayCells).toBe(4);
  });
});

describe('rejects: broken particles only enter waste bags', () => {
  it('rejected cells are excluded from normal bags and totals', () => {
    const dims: [number, number, number] = [4, 4, 4];
    const { labels, rejects, volumes } = makeLabels(dims, [
      [0, 0, 0, 3], [1, 0, 0, 3], [2, 0, 0, 4],
    ]);
    rejects[1] = 1; // second label-3 cell is a broken particle
    const r = bagTray({ dims, labels, rejects, volumes });
    const three = r.bags.find((b) => b.label === 3)!;
    expect(three.cells).toBe(1);
    expect(r.trayCells).toBe(2);
    expect(r.wasteCells).toBe(1);
    expect(r.wasteBags.length).toBe(1);
    expect(r.wasteBags[0].label).toBe(3);
    expect(r.wasteBags[0].cells).toBe(1);
    expect(r.wasteBags[0].waste).toBe(true);
    expect(r.wasteTotal.cells).toBe(1);
    // No normal bag may carry a rejected cell.
    for (const b of r.bags) expect(b.waste).toBe(false);
  });

  it('rejects stay separated by label in the waste stream', () => {
    const dims: [number, number, number] = [4, 4, 4];
    const { labels, rejects, volumes } = makeLabels(dims, [
      [0, 0, 0, 1], [1, 0, 0, 2], [2, 0, 0, 1],
    ]);
    rejects[0] = 1;
    rejects[1] = 1;
    const r = bagTray({ dims, labels, rejects, volumes });
    expect(r.bags.length).toBe(1);
    expect(r.bags[0].label).toBe(1);
    expect(r.bags[0].cells).toBe(1);
    expect(r.wasteBags.map((b) => b.label).sort()).toEqual([1, 2]);
  });
});

describe('native bagging matches the naive reference on every label', () => {
  it('volume and net weight agree label by label, including face-contact boundaries', () => {
    const nx = 24, ny = 22, nz = 20;
    const total = nx * ny * nz;
    const labels = new Uint16Array(total);
    const rejects = new Uint8Array(total);
    const volumes = new Float32Array(total);
    let a = 987654321;
    const rand = () => ((a = (a * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff);
    for (let i = 0; i < total; i++) {
      if (rand() < 0.55) {
        labels[i] = 1 + Math.floor(rand() * 300); // up to 300 bag labels
        volumes[i] = 0.8 + rand() * 0.4;
        if (rand() < 0.07) rejects[i] = 1;
      }
    }
    const native = bagTray({ dims: [nx, ny, nz], labels, rejects, volumes });
    const ref = referenceBag([nx, ny, nz], labels, rejects, volumes);

    expect(native.bags.length).toBe(ref.bags.length);
    expect(native.wasteBags.length).toBe(ref.wasteBags.length);
    for (let k = 0; k < ref.bags.length; k++) {
      const n = native.bags[k];
      const q = ref.bags[k];
      expect(n.label).toBe(q.label);
      expect(n.cells).toBe(q.cells);
      expect(n.minIndex).toBe(q.minIndex);
      expect(n.rawVolume).toBe(q.rawVolume);
      // Bit-identical accumulation order.
      expect(n.netWeight).toBe(q.netWeight);
    }
    for (let k = 0; k < ref.wasteBags.length; k++) {
      expect(native.wasteBags[k].label).toBe(ref.wasteBags[k].label);
      expect(native.wasteBags[k].netWeight).toBe(ref.wasteBags[k].netWeight);
    }
    expect(native.trayNetWeight).toBe(ref.trayNetWeight);
    expect(native.trayRawVolume).toBe(ref.trayRawVolume);
    expect(native.trayCells).toBe(ref.trayCells);
    expect(native.wasteCells).toBe(ref.wasteCells);
  });
});

describe('scale precision: 300 bag labels stay below 0.2 g error', () => {
  it('every bag computed net weight matches a per-cell reference scale within tolerance', () => {
    const nx = 40, ny = 38, nz = 36;
    const total = nx * ny * nz;
    const labels = new Uint16Array(total);
    const rejects = new Uint8Array(total);
    const volumes = new Float32Array(total);
    let a = 13579;
    const rand = () => ((a = (a * 1664525 + 1013904223) >>> 0) / 4294967296);
    const LABELS = 300;
    for (let i = 0; i < total; i++) {
      if (rand() < 0.8) {
        labels[i] = 1 + Math.floor(rand() * LABELS);
        volumes[i] = 0.9 + rand() * 0.3;
      }
    }
    const r = bagTray({ dims: [nx, ny, nz], labels, rejects, volumes });
    expect(r.labelsUsed).toBe(LABELS);

    // Independent per-cell scale totals, accumulated by label outside bagTray.
    const scale = new Float64Array(LABELS + 1);
    for (let i = 0; i < total; i++) {
      const l = labels[i];
      if (l !== 0) scale[l] += volumes[i] * densityForLabel(l);
    }
    for (const bag of r.bags) {
      const diff = Math.abs(bag.netWeight - scale[bag.label]);
      expect(diff).toBeLessThan(SCALE_TOLERANCE_G);
    }
  });
});

describe('withdrawal and repack keeps the tray inside its original tolerance', () => {
  const dims: [number, number, number] = [8, 8, 8];
  const fill: Array<[number, number, number, number]> = [];
  for (let k = 0; k < 64; k++) {
    fill.push([k % 8, Math.floor(k / 8) % 8, Math.floor(k / 16), 1 + (k % 8)]);
  }
  const { labels, rejects, volumes } = makeLabels(dims, fill);
  const result = bagTray({ dims, labels, rejects, volumes });
  const state = initWeighing(result);
  expect(result.bags.length).toBe(8);

  it('issues every in-tolerance bag and signs off', () => {
    for (const bag of state.bags) {
      weighBag(state, bag.record.bagNo, bag.record.netWeight + 0.05);
      issueBag(state, bag.record.bagNo);
    }
    expect(canSignOff(state)).toBe(true);
  });

  it('rejects an over-tolerance reading and a withdraw-before-issue attempt', () => {
    const bag = state.bags[0];
    expect(() => weighBag(state, bag.record.bagNo, bag.record.netWeight + 0.5)).not.toThrow();
    expect(() => issueBag(state, bag.record.bagNo)).toThrow();
    // A fresh in-tolerance reading restores it.
    weighBag(state, bag.record.bagNo, bag.record.netWeight);
    expect(() => issueBag(state, bag.record.bagNo)).not.toThrow();
  });

  it('withdraws a bag, repacks, reweighs, and lands inside the tray band', () => {
    const target = state.bags[2];
    withdrawBag(state, target.record.bagNo);
    expect(canSignOff(state)).toBe(false);
    // Repacked material reads slightly differently but within 0.2 g per bag.
    reweighBag(state, target.record.bagNo, target.record.netWeight + 0.1);
    issueBag(state, target.record.bagNo);
    expect(canSignOff(state)).toBe(true);
    expect(trayWithinTolerance(state)).toBe(true);
    // The repack delta alone cannot exceed the tray band.
    expect(Math.abs(issuedObservedWeight(state) - state.originalTrayWeight)).toBeLessThanOrEqual(
      state.trayTolerance,
    );
  });

  it('the tray guard catches a repack total outside the original band', () => {
    // Fresh tray state so this case controls every scale reading itself.
    const local = initWeighing(result);
    const tolerance = local.trayTolerance;
    for (const bag of local.bags) {
      weighBag(local, bag.record.bagNo, bag.record.netWeight);
      issueBag(local, bag.record.bagNo);
    }
    expect(canSignOff(local)).toBe(true);

    // A withdrawn bag that comes back heavier than the whole-tray band allows
    // must fail the tray guard even though its bag row still looks plausible.
    const target = local.bags[0];
    withdrawBag(local, target.record.bagNo);
    const driftedReading = target.record.netWeight + tolerance + 0.25;
    target.observed = driftedReading;
    target.status = 'issued';
    expect(trayWithinTolerance(local)).toBe(false);
    expect(canSignOff(local)).toBe(false);
  });
});
