/**
 * Sample catalog: 180 unchanging grain layouts. Every sample is generated
 * from a fixed seed and its shape never depends on load order or orientation.
 *
 * A battery specimen packs all 180 grains into one tray. Individual samples
 * carry progressively more grains so the grain list, the volume readout, and
 * the picking behaviour can be exercised at several scales.
 */
import { generateSpecimen, type GeneratedSpecimen } from '../core/generate.ts';

export interface SampleDescriptor {
  id: string;
  name: string;
  /** Number of grains in the sample. */
  grains: number;
  dims: [number, number, number];
  /** Deterministic seed. */
  seed: number;
  /** Maximum grain cells; spread for both tiny and chunky grains. */
  minCells: number;
  maxCells: number;
  pairFraction: number;
}

const BASE: Omit<SampleDescriptor, 'id' | 'name' | 'grains' | 'seed'> = {
  dims: [96, 96, 72],
  minCells: 240,
  maxCells: 900,
  pairFraction: 0.42,
};

/** 180 catalogue entries, stable across builds. */
export function sampleCatalog(): SampleDescriptor[] {
  const out: SampleDescriptor[] = [];
  const tiers = [
    { count: 1, dims: [24, 24, 20] as [number, number, number], min: 60, max: 140 },
    { count: 8, dims: [32, 32, 28] as [number, number, number], min: 60, max: 140 },
    { count: 24, dims: [40, 40, 34] as [number, number, number], min: 70, max: 160 },
    { count: 60, dims: [48, 48, 40] as [number, number, number], min: 80, max: 180 },
    { count: 120, dims: [56, 56, 48] as [number, number, number], min: 90, max: 200 },
    { count: 180, dims: [64, 64, 52] as [number, number, number], min: 100, max: 220 },
  ];
  let idx = 0;
  for (const tier of tiers) {
    for (let k = 0; k < 30 && out.length < 180; k++) {
      const grains = Math.max(tier.count, Math.round(tier.count * (1 + k / 60)));
      out.push({
        // `grains` is the number planted; face-contact pairs merge under the
        // default 6-neighbourhood, so the selectable object count is smaller.
        // The on-disk manifest spells both numbers out.
        id: `specimen-${String(idx + 1).padStart(3, '0')}`,
        name: `样本 ${String(idx + 1).padStart(3, '0')}`,
        grains,
        seed: 1000 + idx * 7,
        dims: tier.dims,
        minCells: tier.min,
        maxCells: tier.max,
        pairFraction: BASE.pairFraction,
      });
      idx++;
    }
  }
  return out;
}

export interface BuiltSample extends GeneratedSpecimen {
  descriptor: SampleDescriptor;
}

export function buildSample(descriptor: SampleDescriptor): BuiltSample {
  const spec = generateSpecimen({
    dims: descriptor.dims,
    grains: descriptor.grains,
    seed: descriptor.seed,
    minCells: descriptor.minCells,
    maxCells: descriptor.maxCells,
    pairFraction: descriptor.pairFraction,
  });
  return { ...spec, descriptor };
}
