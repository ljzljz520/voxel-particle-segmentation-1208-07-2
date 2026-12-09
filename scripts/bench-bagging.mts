/**
 * Bagging acceptance benchmark.
 *
 * Builds a 5,000,000 occupied-cell tray (the dual-core acceptance size), runs
 * the native linear-sweep bag metering and the naive reference metering, and
 * checks:
 *  1. native bag volumes and net weights match the reference label by label;
 *  2. native wall time is at most one third of the reference time;
 *  3. the full split plus bag-sheet data is produced within 1.8 s.
 */
import { writeFileSync } from 'node:fs';
import { bagTray } from '../src/core/bagging.ts';
import { initWeighing, buildBagSheet } from '../src/core/weighing.ts';
import { referenceBag } from '../tests/reference.ts';

const TARGET_CELLS = 5_000_000;
const TIME_BUDGET_MS = 1800;
const SPEED_RATIO = 3;

function buildTray(): {
  dims: [number, number, number];
  labels: Uint16Array;
  rejects: Uint8Array;
  volumes: Float32Array;
} {
  // Edge chosen so the box holds at least the target cells; occupancy fills a
  // dense prefix so the measured work is all real cells, not empty scans.
  const edge = Math.ceil(Math.cbrt(TARGET_CELLS * 1.15));
  const dims: [number, number, number] = [edge, edge, edge];
  const total = edge ** 3;
  const labels = new Uint16Array(total);
  const rejects = new Uint8Array(total);
  const volumes = new Float32Array(total);
  let a = 20241209;
  const rand = () => ((a = (a * 1664525 + 1013904223) >>> 0) / 4294967296);
  let filled = 0;
  for (let i = 0; i < total && filled < TARGET_CELLS; i++) {
    labels[i] = 1 + Math.floor(rand() * 300);
    volumes[i] = 0.85 + rand() * 0.35;
    if (rand() < 0.05) rejects[i] = 1;
    filled++;
  }
  return { dims, labels, rejects, volumes };
}

function main(): void {
  const { dims, labels, rejects, volumes } = buildTray();
  console.log(`tray ${dims.join('×')}, occupied ${labels.filter((v) => v !== 0).length.toLocaleString()}`);

  // Warm up JIT on a smaller raster first, then take steady-state medians so
  // the ratio reflects the algorithmic gap rather than first-run allocation.
  const warmLabels = new Uint16Array(200_000);
  for (let i = 0; i < warmLabels.length; i++) warmLabels[i] = 1 + (i % 64);
  bagTray({ dims: [200, 1000, 1], labels: warmLabels, rejects: new Uint8Array(200_000) });

  const RUNS = 7;
  const refTimes: number[] = [];
  const natTimes: number[] = [];
  let ref = referenceBag(dims, labels, rejects, volumes);
  let native = bagTray({ dims, labels, rejects, volumes });
  for (let run = 0; run < RUNS; run++) {
    const tRef0 = performance.now();
    ref = referenceBag(dims, labels, rejects, volumes);
    refTimes.push(performance.now() - tRef0);

    const tNat0 = performance.now();
    native = bagTray({ dims, labels, rejects, volumes });
    natTimes.push(performance.now() - tNat0);
  }
  const median = (xs: number[]): number => {
    const s = xs.slice().sort((a, b) => a - b);
    return s[Math.floor(s.length / 2)];
  };
  const refMs = median(refTimes);
  const nativeMs = median(natTimes);

  let exact = native.bags.length === ref.bags.length;
  if (exact) {
    for (let k = 0; k < ref.bags.length; k++) {
      if (
        native.bags[k].label !== ref.bags[k].label ||
        native.bags[k].cells !== ref.bags[k].cells ||
        native.bags[k].rawVolume !== ref.bags[k].rawVolume ||
        native.bags[k].netWeight !== ref.bags[k].netWeight
      ) {
        exact = false;
        break;
      }
    }
  }

  // Bag sheet is part of the timed deliverable.
  const tSheet0 = performance.now();
  const state = initWeighing(native);
  const sheet = buildBagSheet(native, state, 'bench-tray');
  const sheetMs = performance.now() - tSheet0;
  const totalMs = nativeMs + sheetMs;

  const withinBudget = totalMs <= TIME_BUDGET_MS;
  const ratio = refMs / nativeMs;
  const fastEnough = ratio >= SPEED_RATIO;
  const pass = exact && withinBudget && fastEnough;

  console.log(`reference: ${refMs.toFixed(1)} ms, native: ${nativeMs.toFixed(1)} ms, ratio ${ratio.toFixed(2)}x`);
  console.log(`bag sheet: ${sheetMs.toFixed(1)} ms, total split+sheet ${totalMs.toFixed(1)} ms <= ${TIME_BUDGET_MS} ms: ${withinBudget}`);
  console.log(`bags ${native.bags.length}, waste labels ${native.wasteBags.length}, exact match: ${exact}`);
  console.log(`PASS: ${pass}`);

  const report = {
    targetCells: TARGET_CELLS,
    occupied: labels.filter((v) => v !== 0).length,
    bagCount: native.bags.length,
    referenceMs: Number(refMs.toFixed(2)),
    nativeMs: Number(nativeMs.toFixed(2)),
    speedRatio: Number(ratio.toFixed(2)),
    sheetMs: Number(sheetMs.toFixed(2)),
    totalMs: Number(totalMs.toFixed(2)),
    budgetMs: TIME_BUDGET_MS,
    exact,
    withinBudget,
    fastEnough,
    sheetRows: sheet.split('\n').length,
    pass,
  };
  writeFileSync('bagging-bench.json', JSON.stringify(report, null, 2));
  if (!pass) process.exitCode = 1;
}

main();
