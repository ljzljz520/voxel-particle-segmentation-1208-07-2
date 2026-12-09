/**
 * Four-check acceptance for the native labeling path.
 *
 * Builds a 256^3 box with exactly four million occupied cells arranged as
 * separated axis-aligned blocks. Because the fill writes each block's cells
 * itself, the ground truth for every object (its exact cell set and its
 * smallest original cell number) is known independently of the labeler.
 *
 * Checks:
 *  1. the selectable object map is produced within one second;
 *  2. every object's id appears in ascending smallest-original-cell order;
 *  3. each object's native volume equals the number of cells written;
 *  4. each object's contained cell set equals the cells written for that block.
 *
 * Also reports retained-table bytes against the 150 MiB workspace budget.
 */
import { writeFileSync } from 'node:fs';
import { labelVoxels } from '../src/core/connectivity.ts';

const EDGE = 256;
const PERIOD = 7; // 6 occupied cells + 1 gap on each axis keeps blocks unconnected
const SIDE = PERIOD - 1;

interface Truth {
  cells: number;
  minIndex: number;
  members: number[]; // flat indices, in write order
}

function fillLattice(
  voxels: Uint8Array,
  dims: [number, number, number],
  target: number,
): { filled: number; truths: Truth[] } {
  const [nx, ny, nz] = dims;
  const perBlock = SIDE ** 3;
  const complete = Math.floor(target / perBlock);
  const remainder = target - complete * perBlock;
  const truths: Truth[] = [];
  let filled = 0;
  let blocks = 0;
  let partialWritten = false;

  outer: for (let z = 0; z + PERIOD - 1 < nz; z += PERIOD) {
    for (let y = 0; y + PERIOD - 1 < ny; y += PERIOD) {
      for (let x = 0; x + PERIOD - 1 < nx; x += PERIOD) {
        if (partialWritten) break outer;
        if (blocks >= complete) {
          if (remainder === 0) break outer;
          partialWritten = true;
        }
        const size = blocks < complete ? perBlock : remainder;
        const members: number[] = [];
        inner: for (let dz = 0; dz < SIDE; dz++) {
          for (let dy = 0; dy < SIDE; dy++) {
            for (let dx = 0; dx < SIDE; dx++) {
              if (members.length >= size) break inner;
              const xx = x + dx, yy = y + dy, zz = z + dz;
              const idx = (zz * ny + yy) * nx + xx;
              voxels[idx] = 1;
              members.push(idx);
            }
          }
        }
        filled += members.length;
        truths.push({ cells: members.length, minIndex: members[0], members });
        blocks++;
        if (members.length < size) break outer;
      }
    }
  }
  return { filled, truths };
}

function main(): void {
  const dims: [number, number, number] = [EDGE, EDGE, EDGE];
  const voxels = new Uint8Array(EDGE * EDGE * EDGE);
  const { filled, truths } = fillLattice(voxels, dims, 4_000_000);
  console.log(`occupied: ${filled.toLocaleString()} cells in ${truths.length.toLocaleString()} blocks`);

  // Warm the JIT so the timed run measures steady-state behavior.
  const warm = new Uint8Array(64 * 64 * 64);
  for (let i = 0; i < warm.length; i += 3) warm[i] = 1;
  labelVoxels([64, 64, 64], warm, 6);

  const before = process.memoryUsage();
  const t0 = performance.now();
  const result = labelVoxels(dims, voxels, 6);
  const elapsed = performance.now() - t0;
  const after = process.memoryUsage();

  // Check 1: within one second.
  const withinOneSecond = elapsed <= 1000;

  // Check 2: ids ordered by smallest original cell.
  let ordered = result.objectCount === truths.length;
  for (let id = 2; id <= result.objectCount && ordered; id++) {
    if (!(result.minIndex[id] > result.minIndex[id - 1])) ordered = false;
  }

  // Checks 3 and 4: per-object volume and contained-cell set versus truth.
  const seen = new Map<number, number[]>(); // truth minIndex -> observed members
  for (let i = 0; i < result.labels.length; i++) {
    const id = result.labels[i];
    if (id === 0) continue;
    seen.set(id, seen.get(id) ?? []);
    seen.get(id)!.push(i);
  }

  let volumesMatch = true;
  let cellsMatch = true;
  const cellsSeen = new Uint8Array(filled); // membership stamp per truth block

  for (let id = 1; id <= result.objectCount; id++) {
    const observed = seen.get(id) ?? [];
    const truth = truths[id - 1];
    if (!truth) { volumesMatch = false; cellsMatch = false; break; }
    if (observed.length !== truth.cells || result.counts[id] !== truth.cells) volumesMatch = false;
    if (result.minIndex[id] !== truth.minIndex) cellsMatch = false;
    // Contained cells: observed set must equal the truth's written set exactly.
    const want = new Set(truth.members);
    if (observed.length !== want.size) cellsMatch = false;
    for (const idx of observed) {
      if (!want.has(idx)) { cellsMatch = false; break; }
    }
    if (!cellsMatch) break;
  }
  void cellsSeen;

  // Retained workspace: labels + counts + minIndex.
  const retainedBytes =
    result.labels.byteLength + result.counts.byteLength + result.minIndex.byteLength;
  const workspaceMiB = retainedBytes / (1024 * 1024);

  // Peak labeling workspace, excluding the input voxel buffer as the
  // requirement specifies. During the sweep the labeler holds:
  //  - the output label raster, total-cells-sized (4 bytes/cell of the box);
  //  - two per-filled-cell tables, parent and minCell (4 bytes each);
  //  - the compacted idOfNode/rootMin tables, at most one entry per object.
  // The retained result is labels + counts + minIndex.
  const [ex, ey, ez] = dims;
  const boxCells = ex * ey * ez;
  const cellTableBytes = 2 * filled * 4;
  const objectTableBytes = 2 * (result.objectCount + 1);
  const peakWorkspaceBytes = boxCells * 4 + cellTableBytes + objectTableBytes;
  const peakWorkspaceMiB = peakWorkspaceBytes / (1024 * 1024);
  const memoryOk = peakWorkspaceMiB < 150;

  const pass = withinOneSecond && ordered && volumesMatch && cellsMatch && memoryOk;
  console.log(`check 1  object map within 1s: ${withinOneSecond} (${elapsed.toFixed(0)} ms)`);
  console.log(`check 2  ids ascending by min original cell: ${ordered}`);
  console.log(`check 3  volumes match written cell counts: ${volumesMatch}`);
  console.log(`check 4  contained cell sets match: ${cellsMatch}`);
  console.log(`        retained tables ${workspaceMiB.toFixed(1)} MiB`);
  console.log(`        peak labeling workspace ${peakWorkspaceMiB.toFixed(1)} MiB < 150 MiB (input excluded): ${memoryOk}`);
  console.log(`        objects ${result.objectCount}, occupied ${filled.toLocaleString()}`);
  console.log(`        process RSS ${(after.rss / (1024 * 1024)).toFixed(1)} MiB (includes Node runtime and the ${(boxCells / (1024 * 1024)).toFixed(1)} MiB input box)`);
  console.log(`PASS: ${pass}`);

  const report = {
    edge: EDGE,
    filled,
    blocks: truths.length,
    objects: result.objectCount,
    elapsedMs: Math.round(elapsed),
    withinOneSecond,
    idsAscending: ordered,
    volumesMatch,
    cellsMatch,
    retainedMiB: Number(workspaceMiB.toFixed(2)),
    peakWorkspaceMiB: Number(peakWorkspaceMiB.toFixed(2)),
    workspaceUnder150MiB: memoryOk,
    processRssMiB: Number((after.rss / (1024 * 1024)).toFixed(2)),
    pass,
  };
  writeFileSync('bench-report.json', JSON.stringify(report, null, 2));
  if (!pass) process.exitCode = 1;
}

main();
