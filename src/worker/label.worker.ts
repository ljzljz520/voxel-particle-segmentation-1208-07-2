/// <reference lib="webworker" />
/**
 * Labeling worker. Receives a dense box plus connectivity, runs native CCL,
 * and posts the label raster and per-object tables back as transferables.
 */
import { labelVoxels, type Connectivity } from '../core/connectivity.ts';

export interface LabelRequest {
  type: 'label';
  id: number;
  dims: [number, number, number];
  voxels: Uint8Array;
  connectivity: Connectivity;
}

export interface LabelResponse {
  type: 'labeled';
  id: number;
  objectCount: number;
  labels: Uint32Array;
  counts: Uint32Array;
  minIndex: Uint32Array;
  elapsedMs: number;
}

self.onmessage = (ev: MessageEvent<LabelRequest>) => {
  const msg = ev.data;
  if (msg.type !== 'label') return;
  const result = labelVoxels(msg.dims, msg.voxels, msg.connectivity);
  const response: LabelResponse = {
    type: 'labeled',
    id: msg.id,
    objectCount: result.objectCount,
    labels: result.labels,
    counts: result.counts,
    minIndex: result.minIndex,
    elapsedMs: result.elapsedMs,
  };
  (self as unknown as Worker).postMessage(response, [
    result.labels.buffer,
    result.counts.buffer,
    result.minIndex.buffer,
  ]);
};
