/**
 * Bag weighing and sign-off workflow.
 *
 * The bagging pass computes every bag's expected net weight from raw volumes;
 * the electronic scale returns an observed net weight per bag. A bag is
 * acceptable when the two differ by less than the scale tolerance. Issuing a
 * bag sheet is only possible once every normal bag has been weighed within
 * tolerance. Withdrawing an issued bag for repacking removes it from the
 * signed-off set; after reweighing and re-issuing, the tray total must still
 * sit inside the original tray tolerance.
 */
import type { BagRecord, BaggingResult } from './bagging.ts';

/** Per-bag scale tolerance, grams: the computed-vs-observed gap must be below. */
export const SCALE_TOLERANCE_G = 0.2;
/** Whole-tray tolerance as a fraction of the original computed net weight. */
export const TRAY_TOLERANCE_FRACTION = 0.005;
/** Absolute floor so very light trays still get a workable tolerance band. */
export const TRAY_TOLERANCE_MIN_G = 0.5;

export type BagStatus = 'pending' | 'weighed' | 'issued' | 'withdrawn';

export interface WeighedBag {
  record: BagRecord;
  status: BagStatus;
  /** Last scale reading for this bag, grams; null until first weighed. */
  observed: number | null;
}

export interface WeighState {
  bags: WeighedBag[];
  /** Net weight the tray was originally computed to carry. */
  originalTrayWeight: number;
  /** Tolerance band around the original weight, grams. */
  trayTolerance: number;
}

export function initWeighing(result: BaggingResult): WeighState {
  const tolerance = Math.max(
    result.trayNetWeight * TRAY_TOLERANCE_FRACTION,
    TRAY_TOLERANCE_MIN_G,
  );
  return {
    bags: result.bags.map((record) => ({
      record,
      status: 'pending' as BagStatus,
      observed: null,
    })),
    originalTrayWeight: result.trayNetWeight,
    trayTolerance: tolerance,
  };
}

export function bagDifference(bag: WeighedBag): number | null {
  return bag.observed === null ? null : bag.observed - bag.record.netWeight;
}

export function withinScaleTolerance(bag: WeighedBag): boolean {
  const d = bagDifference(bag);
  return d !== null && Math.abs(d) < SCALE_TOLERANCE_G;
}

/** Record a scale reading. Only in-tolerance readings may be issued later. */
export function weighBag(state: WeighState, bagNo: number, observed: number): WeighedBag {
  const bag = requireBag(state, bagNo);
  if (!Number.isFinite(observed) || observed < 0) {
    throw new Error(`scale reading out of range: ${observed}`);
  }
  bag.observed = observed;
  bag.status = withinScaleTolerance(bag) ? 'weighed' : 'pending';
  return bag;
}

export function issueBag(state: WeighState, bagNo: number): WeighedBag {
  const bag = requireBag(state, bagNo);
  if (!withinScaleTolerance(bag)) {
    throw new Error(`袋 #${bagNo} 称重超差，无法签发`);
  }
  bag.status = 'issued';
  return bag;
}

/** Pull an issued bag back for repacking; its weight leaves the signed total. */
export function withdrawBag(state: WeighState, bagNo: number): WeighedBag {
  const bag = requireBag(state, bagNo);
  if (bag.status !== 'issued') {
    throw new Error(`袋 #${bagNo} 尚未签发，不能撤回`);
  }
  bag.status = 'withdrawn';
  return bag;
}

/** Reweigh a withdrawn bag after repacking, then it can be issued again. */
export function reweighBag(state: WeighState, bagNo: number, observed: number): WeighedBag {
  const bag = requireBag(state, bagNo);
  if (bag.status !== 'withdrawn') {
    throw new Error(`袋 #${bagNo} 不在撤回状态`);
  }
  return weighBag(state, bagNo, observed);
}

export function allIssued(state: WeighState): boolean {
  return state.bags.every((b) => b.status === 'issued');
}

/** Observed net weight currently signed off (issued bags only). */
export function issuedObservedWeight(state: WeighState): number {
  let sum = 0;
  for (const b of state.bags) if (b.status === 'issued') sum += b.observed ?? 0;
  return sum;
}

/** Computed net weight currently signed off (issued bags only). */
export function issuedComputedWeight(state: WeighState): number {
  let sum = 0;
  for (const b of state.bags) if (b.status === 'issued') sum += b.record.netWeight;
  return sum;
}

/**
 * Tray-level guard used after a repack cycle. The issued observed total must
 * stay within the original tray tolerance band.
 */
export function trayWithinTolerance(state: WeighState): boolean {
  return Math.abs(issuedObservedWeight(state) - state.originalTrayWeight) <= state.trayTolerance;
}

/** Sign off the tray: every bag issued and the total inside the tray band. */
export function canSignOff(state: WeighState): boolean {
  return allIssued(state) && trayWithinTolerance(state);
}

function requireBag(state: WeighState, bagNo: number): WeighedBag {
  const bag = state.bags[bagNo - 1];
  if (!bag || bag.record.bagNo !== bagNo) throw new Error(`unknown bag: ${bagNo}`);
  return bag;
}

/** Tab-separated bag sheet, one row per normal bag plus a waste summary. */
export function buildBagSheet(
  result: BaggingResult,
  state: WeighState,
  trayName: string,
): string {
  const lines: string[] = [];
  lines.push('# 试样分袋称重袋单');
  lines.push(`# 试样盘 ${trayName}`);
  lines.push(`# 原盘净重 ${result.trayNetWeight.toFixed(4)} g · 容差 ±${state.trayTolerance.toFixed(4)} g`);
  lines.push('# 袋号\t物料标签\t密度(g/单位)\t原始体积(单位)\t计算净重(g)\t实称净重(g)\t差值(g)\t状态');
  for (const bag of state.bags) {
    const r = bag.record;
    const density = r.rawVolume === 0 ? 0 : r.netWeight / r.rawVolume;
    const diff = bagDifference(bag);
    lines.push(
      [
        r.bagNo,
        r.label,
        density.toFixed(3),
        r.rawVolume.toFixed(4),
        r.netWeight.toFixed(4),
        bag.observed === null ? '' : bag.observed.toFixed(4),
        diff === null ? '' : diff.toFixed(4),
        statusText(bag.status),
      ].join('\t'),
    );
  }
  const w = result.wasteTotal;
  lines.push(
    ['废料', w.cells ? '多类' : '-', '', w.rawVolume.toFixed(4), w.netWeight.toFixed(4), '', '', '剔除'].join('\t'),
  );
  for (const wb of result.wasteBags) {
    const density = wb.rawVolume === 0 ? 0 : wb.netWeight / wb.rawVolume;
    lines.push(
      ['废料', wb.label, density.toFixed(3), wb.rawVolume.toFixed(4), wb.netWeight.toFixed(4), '', '', '剔除'].join('\t'),
    );
  }
  lines.push(`# 签发净重 ${issuedObservedWeight(state).toFixed(4)} g`);
  return lines.join('\n');
}

function statusText(status: BagStatus): string {
  switch (status) {
    case 'pending': return '待称';
    case 'weighed': return '已称';
    case 'issued': return '已签发';
    case 'withdrawn': return '撤回重装';
  }
}
