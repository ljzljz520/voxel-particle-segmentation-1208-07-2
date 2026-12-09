import { describe, expect, it } from 'vitest';
import { bagTray } from '../src/core/bagging.ts';
import {
  initWeighing,
  weighBag,
  issueBag,
  withdrawBag,
  reweighBag,
  canSignOff,
  trayWithinTolerance,
  buildBagSheet,
  issuedObservedWeight,
  SCALE_TOLERANCE_G,
} from '../src/core/weighing.ts';
import { densityForLabel } from '../src/core/materials.ts';

function trayWith(labels: number[], rejects: number[], volumes: number[]) {
  return bagTray({
    dims: [labels.length, 1, 1],
    labels: Uint16Array.from(labels),
    rejects: Uint8Array.from(rejects),
    volumes: Float32Array.from(volumes),
  });
}

describe('full bag-sheet workflow through sign-off', () => {
  const labels = [1, 1, 2, 3, 3, 3, 4];
  const rejects = [0, 0, 0, 0, 1, 0, 0]; // one label-3 cell is a broken particle
  const volumes = [1, 1.2, 0.9, 1.1, 1, 0.95, 1];
  const result = trayWith(labels, rejects, volumes);

  it('routes rejects to waste and keeps the normal totals clean', () => {
    expect(result.bags.map((b) => b.label)).toEqual([1, 2, 3, 4]);
    const three = result.bags.find((b) => b.label === 3)!;
    expect(three.cells).toBe(2); // one of three label-3 cells was rejected
    expect(result.wasteBags.length).toBe(1);
    expect(result.wasteBags[0].label).toBe(3);
    expect(result.trayCells + result.wasteCells).toBe(labels.length);
  });

  it('weighs, issues, withdraws, repacks, and signs off inside tolerance', () => {
    const state = initWeighing(result);

    // First weighing: every bag reads 0.1 g heavy but still within 0.2 g.
    for (const bag of state.bags) {
      weighBag(state, bag.record.bagNo, bag.record.netWeight + 0.1);
      issueBag(state, bag.record.bagNo);
    }
    expect(canSignOff(state)).toBe(true);

    // Withdraw the label-2 bag for repacking.
    const target = state.bags.find((b) => b.record.label === 2)!;
    withdrawBag(state, target.record.bagNo);
    expect(canSignOff(state)).toBe(false);

    // Repack: slightly different reading, still per-bag within tolerance.
    reweighBag(state, target.record.bagNo, target.record.netWeight + 0.05);
    issueBag(state, target.record.bagNo);
    expect(trayWithinTolerance(state)).toBe(true);
    expect(canSignOff(state)).toBe(true);
  });

  it('refuses to sign off when a bag is over the 0.2 g scale tolerance', () => {
    const state = initWeighing(result);
    const first = state.bags[0];
    weighBag(state, first.record.bagNo, first.record.netWeight + SCALE_TOLERANCE_G + 0.01);
    expect(() => issueBag(state, first.record.bagNo)).toThrow();
    expect(canSignOff(state)).toBe(false);
  });

  it('emits a tab-separated sheet with density, raw volume, weight and waste rows', () => {
    const state = initWeighing(result);
    for (const bag of state.bags) {
      weighBag(state, bag.record.bagNo, bag.record.netWeight);
      issueBag(state, bag.record.bagNo);
    }
    const sheet = buildBagSheet(result, state, '集成试样盘');
    const lines = sheet.split('\n');
    expect(lines[0]).toContain('袋单');
    expect(sheet).toContain('集成试样盘');
    // One data row per normal bag.
    const dataRows = lines.filter((l) => /^\d+\t/.test(l));
    expect(dataRows.length).toBe(result.bags.length);
    // Density column equals the catalogue density for the row's label.
    const rowOne = dataRows[0].split('\t');
    expect(Number(rowOne[2])).toBeCloseTo(densityForLabel(1), 3);
    expect(sheet).toContain('废料');
    expect(sheet).toContain(`签发净重 ${issuedObservedWeight(state).toFixed(4)} g`);
  });
});
