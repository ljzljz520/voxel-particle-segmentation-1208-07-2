/**
 * Material catalogue for specimen bagging.
 *
 * Every occupied cell carries an original material label (1..65535). Two real
 * samples may touch on a full face and merge into one selectable object under
 * 6-connectivity, but when their labels differ they are still different
 * materials and must leave the tray in separate bags. Labels therefore live
 * per cell, never per connected object.
 *
 * Density is grams per unit of raw volume. It is deterministic in the label so
 * the same material weighs the same on every tray and in every test run.
 */

export const MAX_MATERIAL_LABEL = 65535;
export const WASTE_LABEL = 0;

/** Deterministic density (g per raw-volume unit) for a material label. */
export function densityForLabel(label: number): number {
  if (!Number.isInteger(label) || label <= 0 || label > MAX_MATERIAL_LABEL) {
    throw new Error(`invalid material label: ${label}`);
  }
  // Fixed-point step keeps the value exactly representable enough that sums of
  // integer volumes stay on a short decimal expansion.
  return Math.round((0.8 + ((label * 37) % 821) / 100) * 1000) / 1000;
}

/** Densities indexed by label (index 0 unused). Useful for hot loops. */
export function densityTable(maxLabel: number): Float64Array {
  const out = new Float64Array(Math.max(1, maxLabel + 1));
  for (let label = 1; label <= maxLabel; label++) out[label] = densityForLabel(label);
  return out;
}

export interface MaterialInfo {
  label: number;
  name: string;
  density: number;
}

export function materialInfo(label: number): MaterialInfo {
  return {
    label,
    name: materialName(label),
    density: densityForLabel(label),
  };
}

export function materialName(label: number): string {
  return `物料 M${String(label).padStart(3, '0')}`;
}
