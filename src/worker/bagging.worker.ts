/// <reference lib="webworker" />
/**
 * Bagging worker. Runs the native linear-sweep bag metering off the main
 * thread and posts per-bag records back. The label raster and reject mask are
 * transferred so a multi-million-cell tray never copies twice.
 */
import { bagTray, type BaggingResult } from '../core/bagging.ts';

export interface BagRequest {
  type: 'bag';
  id: number;
  dims: [number, number, number];
  labels: Uint16Array;
  rejects: Uint8Array;
  volumes: Float32Array | null;
}

export interface BagResponse {
  type: 'bagged';
  id: number;
  result: BaggingResult;
}

self.onmessage = (ev: MessageEvent<BagRequest>) => {
  const msg = ev.data;
  if (msg.type !== 'bag') return;
  const result = bagTray({
    dims: msg.dims,
    labels: msg.labels,
    rejects: msg.rejects,
    volumes: msg.volumes ?? undefined,
  });
  const response: BagResponse = { type: 'bagged', id: msg.id, result };
  (self as unknown as Worker).postMessage(response);
};
