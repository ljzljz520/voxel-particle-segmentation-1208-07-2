/**
 * Native bag metering: split a labeled tray into per-material bags and weigh
 * each bag from the raw per-cell volumes.
 *
 * Boundary contract
 *  - A bag key is the material label only. Two cells that touch on a full face
 *    still go to different bags when their labels differ; connectivity never
 *    merges materials. Cells that share a label accumulate into the same bag no
 *    matter how many disconnected objects they belong to.
 *  - Cells whose reject mask is set are broken particles marked for removal.
 *    They never enter a normal bag: every rejected cell goes to the waste bag
 *    of its own label. Waste is excluded from the tray's issued net weight.
 *
 * Precision contract
 *  - Net weight is sum(rawVolume[i] * density[label]) over the bag's cells.
 *    Multiplication and addition happen in one fixed flat-index order, so the
 *    native sweep and the naive reference produce bit-identical weights.
 *
 * The whole tray is one linear pass over the cell raster with typed-array
 * accumulators; no Map/Set/object allocation happens per cell.
 */
import { densityForLabel, MAX_MATERIAL_LABEL, WASTE_LABEL } from './materials.ts';

export interface BagRecord {
  /** Material label; 0 only on the aggregated waste row when requested. */
  label: number;
  /** Stable bag number, 1-based, ordered by first cell encountered. */
  bagNo: number;
  /** Occupied cells routed to this bag. */
  cells: number;
  /** Sum of the raw per-cell volumes. */
  rawVolume: number;
  /** Grams, from raw volume times the label density. */
  netWeight: number;
  /** Smallest original flat cell number routed to the bag. */
  minIndex: number;
  /** True for waste bags that hold rejected broken particles. */
  waste: boolean;
}

export interface BaggingResult {
  /** Normal material bags in first-cell order. */
  bags: BagRecord[];
  /** One waste bag per label that had rejected cells, label order. */
  wasteBags: BagRecord[];
  /** Aggregated waste row across every label. */
  wasteTotal: BagRecord;
  /** Net weight of every normal bag; the weight the tray is signed off on. */
  trayNetWeight: number;
  /** Raw volume of every normal bag. */
  trayRawVolume: number;
  /** Occupied cells in normal bags. */
  trayCells: number;
  /** Rejected cells routed to waste. */
  wasteCells: number;
  labelsUsed: number;
  elapsedMs: number;
}

export interface BaggingInput {
  dims: readonly [number, number, number];
  /** Per-cell material label; 0 = empty cell. */
  labels: Uint16Array | Uint32Array | Uint8Array;
  /** Per-cell reject flag; non-zero = broken particle to remove. */
  rejects?: Uint8Array;
  /** Per-cell raw volume. Defaults to 1 unit per cell when omitted. */
  volumes?: Float32Array | Float64Array;
  /** Override density lookup; defaults to the built-in catalogue. */
  densityOf?: (label: number) => number;
}

export function bagTray(input: BaggingInput): BaggingResult {
  const t0 = now();
  const { labels, rejects, volumes } = input;
  const total = labels.length;
  const densityOf = input.densityOf ?? densityForLabel;

  // Accumulator tables grow on demand, so the occupied raster is scanned once.
  let span = 64;
  let cells = new Uint32Array(span);
  let wasteCellsAcc = new Uint32Array(span);
  let rawVol = new Float64Array(span);
  let weight = new Float64Array(span);
  let wasteVol = new Float64Array(span);
  let wasteWeight = new Float64Array(span);
  let minCell = new Uint32Array(span);
  let wasteMinCell = new Uint32Array(span);
  let seen = new Uint8Array(span);
  let wasteSeen = new Uint8Array(span);
  let densities = new Float64Array(span);
  const growTo = (label: number): void => {
    if (label < span) return;
    if (label > MAX_MATERIAL_LABEL) throw new Error(`material label out of range: ${label}`);
    let next = span;
    while (next <= label) next <<= 1;
    const resize = <T extends Uint32Array | Float64Array | Uint8Array>(arr: T): T => {
      const out = new (arr.constructor as new (n: number) => T)(next);
      out.set(arr as unknown as ArrayLike<number> as unknown as ArrayLike<never>);
      return out;
    };
    cells = resize(cells);
    wasteCellsAcc = resize(wasteCellsAcc);
    rawVol = resize(rawVol);
    weight = resize(weight);
    wasteVol = resize(wasteVol);
    wasteWeight = resize(wasteWeight);
    minCell = resize(minCell);
    wasteMinCell = resize(wasteMinCell);
    seen = resize(seen);
    wasteSeen = resize(wasteSeen);
    const oldDensities = densities;
    densities = new Float64Array(next);
    densities.set(oldDensities);
    for (let l = span; l < next; l++) densities[l] = densityOf(l);
    span = next;
  };
  // Seed every initial density slot.
  for (let l = 1; l < span; l++) densities[l] = densityOf(l);

  const order: number[] = [];
  const wasteOrder: number[] = [];

  let wasteMin = total;

  if (rejects) {
    for (let i = 0; i < total; i++) {
      const label = labels[i];
      if (label === 0) continue;
      if (label >= span) growTo(label);
      const v = volumes ? volumes[i] : 1;
      const d = densities[label];
      if (rejects[i] !== 0) {
        if (!wasteSeen[label]) {
          wasteSeen[label] = 1;
          wasteOrder.push(label);
          wasteMinCell[label] = i;
          if (i < wasteMin) wasteMin = i;
        } else if (i < wasteMinCell[label]) {
          wasteMinCell[label] = i;
        }
        wasteCellsAcc[label]++;
        wasteVol[label] += v;
        wasteWeight[label] += v * d;
        continue;
      }
      if (!seen[label]) {
        seen[label] = 1;
        order.push(label);
        minCell[label] = i;
      } else if (i < minCell[label]) {
        minCell[label] = i;
      }
      cells[label]++;
      rawVol[label] += v;
      weight[label] += v * d;
    }
  } else {
    // No reject stream: drop the per-cell branch entirely.
    for (let i = 0; i < total; i++) {
      const label = labels[i];
      if (label === 0) continue;
      if (label >= span) growTo(label);
      const v = volumes ? volumes[i] : 1;
      if (!seen[label]) {
        seen[label] = 1;
        order.push(label);
        minCell[label] = i;
      } else if (i < minCell[label]) {
        minCell[label] = i;
      }
      cells[label]++;
      rawVol[label] += v;
      weight[label] += v * densities[label];
    }
  }

  const bags: BagRecord[] = order.map((label, k) => ({
    label,
    bagNo: k + 1,
    cells: cells[label],
    rawVolume: rawVol[label],
    netWeight: weight[label],
    minIndex: minCell[label],
    waste: false,
  }));

  const wasteBags: BagRecord[] = wasteOrder.map((label, k) => ({
    label,
    bagNo: k + 1,
    cells: wasteCellsAcc[label],
    rawVolume: wasteVol[label],
    netWeight: wasteWeight[label],
    minIndex: wasteMinCell[label],
    waste: true,
  }));

  // Tray and waste totals are reduced from the per-bag records, in the same
  // group order the naive reference uses, so totals stay bit-identical.
  let trayNetWeight = 0;
  let trayRawVolume = 0;
  let trayCells = 0;
  for (const bag of bags) {
    trayNetWeight += bag.netWeight;
    trayRawVolume += bag.rawVolume;
    trayCells += bag.cells;
  }
  let totalWasteCells = 0;
  let totalWasteVol = 0;
  let totalWasteWeight = 0;
  for (const bag of wasteBags) {
    totalWasteCells += bag.cells;
    totalWasteVol += bag.rawVolume;
    totalWasteWeight += bag.netWeight;
  }

  const wasteTotal: BagRecord = {
    label: WASTE_LABEL,
    bagNo: 0,
    cells: totalWasteCells,
    rawVolume: totalWasteVol,
    netWeight: totalWasteWeight,
    minIndex: totalWasteCells ? wasteMin : 0,
    waste: true,
  };

  return {
    bags,
    wasteBags,
    wasteTotal,
    trayNetWeight,
    trayRawVolume,
    trayCells,
    wasteCells: totalWasteCells,
    labelsUsed: order.length,
    elapsedMs: now() - t0,
  };
}

function now(): number {
  return typeof performance !== 'undefined' ? performance.now() : Date.now();
}
