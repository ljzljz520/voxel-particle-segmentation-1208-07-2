import { generateSpecimen } from '../src/core/generate.ts';
import { labelVoxels } from '../src/core/connectivity.ts';

const dims: [number, number, number] = [256, 256, 256];
const t0 = performance.now();
const spec = generateSpecimen({ dims, grains: 180, seed: 7, minCells: 400, maxCells: 30000, pairFraction: 0.3 });
const tGen = performance.now();
console.log('generated grains', spec.grains.length, 'filled', spec.filledCells, 'in', (tGen - t0).toFixed(0), 'ms');
console.log('contact mix', spec.grains.reduce((m, g) => (m[g.contact] = (m[g.contact] ?? 0) + 1, m), {} as Record<string, number>));

const r = labelVoxels(dims, spec.voxels, 6);
const t1 = performance.now();
console.log('objects', r.objectCount, 'elapsed', r.elapsedMs.toFixed(1), 'ms');
let sum = 0;
for (let i = 1; i <= r.objectCount; i++) sum += r.counts[i];
console.log('sum counts', sum, 'expected', spec.filledCells);
