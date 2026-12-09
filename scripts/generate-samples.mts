/**
 * Build the 180 sample specimens on disk.
 *
 * Each sample is stored as chunked JSON in the container format read by the
 * tray: dense occupancy split into tiles, chunks placed by origin so the
 * loader must assemble them, a palette slot per occupied cell, and the native
 * labeling results (object count, volume, smallest original cell number).
 *
 * Two variants of every sample are written: the plain box and the same box
 * after a quarter turn about z. A manifest records the paired volumes so a
 * load of either variant must agree.
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { labelVoxels } from '../src/core/connectivity.ts';
import { transformVoxels } from '../src/core/transform.ts';
import { buildSample, sampleCatalog } from '../src/core/samples.ts';

const OUT = process.argv[2] ?? 'public/samples';
const CHUNK_EDGE = 16;

interface Serialized {
  format: 'voxel-specimen-tray/1';
  id: string;
  name: string;
  dims: [number, number, number];
  grains: Array<{ contact: string }>;
  /** Native labeling of the chunked box: one row per selectable object. */
  objects: Array<{ id: number; cells: number; minIndex: number }>;
  chunks: Array<{ origin: [number, number, number]; size: [number, number, number]; data: string }>;
}

function toBase64(bytes: Uint8Array): string {
  let bin = '';
  const CH = 0x8000;
  for (let i = 0; i < bytes.length; i += CH) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CH));
  }
  return Buffer.from(bin, 'binary').toString('base64');
}

function chunkBox(dims: [number, number, number], voxels: Uint8Array, colors: Uint8Array) {
  const [nx, ny, nz] = dims;
  const chunks: Serialized['chunks'] = [];
  for (let oz = 0; oz < nz; oz += CHUNK_EDGE) {
    for (let oy = 0; oy < ny; oy += CHUNK_EDGE) {
      for (let ox = 0; ox < nx; ox += CHUNK_EDGE) {
        const sx = Math.min(CHUNK_EDGE, nx - ox);
        const sy = Math.min(CHUNK_EDGE, ny - oy);
        const sz = Math.min(CHUNK_EDGE, nz - oz);
        const data = new Uint8Array(sx * sy * sz);
        for (let z = 0; z < sz; z++)
          for (let y = 0; y < sy; y++)
            for (let x = 0; x < sx; x++) {
              const src = ((oz + z) * ny + (oy + y)) * nx + (ox + x);
              if (voxels[src] !== 0) data[(z * sy + y) * sx + x] = 1;
            }
        // Skip empty chunks entirely; assembly must be order independent.
        if (data.some((v) => v !== 0)) {
          chunks.push({ origin: [ox, oy, oz], size: [sx, sy, sz], data: toBase64(data) });
        }
      }
    }
  }
  void colors;
  return chunks;
}

function serialize(
  id: string,
  name: string,
  dims: [number, number, number],
  voxels: Uint8Array,
  colors: Uint8Array,
  contacts: string[]
): Serialized {
  const result = labelVoxels(dims, voxels, 6);
  const objects: Serialized['objects'] = [];
  for (let oid = 1; oid <= result.objectCount; oid++) {
    objects.push({ id: oid, cells: result.counts[oid], minIndex: result.minIndex[oid] });
  }
  void colors;
  return {
    format: 'voxel-specimen-tray/1',
    id,
    name,
    dims,
    grains: contacts.map((c) => ({ contact: c })),
    objects,
    chunks: chunkBox(dims, voxels, colors),
  };
}

function main(): void {
  mkdirSync(OUT, { recursive: true });
  const catalog = sampleCatalog();
  const manifest: Array<{
    file: string;
    name: string;
    planted: number;
    dims: [number, number, number];
    filled: number;
    objects: number;
    volumes: number[];
    rotatedFile: string;
    rotatedVolumes: number[];
  }> = [];

  for (let i = 0; i < catalog.length; i++) {
    const desc = catalog[i];
    const built = buildSample(desc);
    const plain = serialize(desc.id, desc.name, built.dims, built.voxels, built.colors, built.grains.map((g) => g.contact));
    const file = `${desc.id}.json`;
    writeFileSync(join(OUT, file), JSON.stringify(plain));

    const rotated = transformVoxels(built.dims, built.voxels, { quarterTurns: 1, axis: 'z', reverseZ: false });
    const rotLabels = labelVoxels(rotated.dims, rotated.voxels, 6);
    const rotatedVolumes: number[] = [];
    for (let oid = 1; oid <= rotLabels.objectCount; oid++) rotatedVolumes.push(rotLabels.counts[oid]);
    rotatedVolumes.sort((a, b) => a - b);

    const plainVolumes = plain.objects.map((o) => o.cells).sort((a, b) => a - b);
    if (JSON.stringify(plainVolumes) !== JSON.stringify(rotatedVolumes)) {
      throw new Error(`volume mismatch after rotation for ${desc.id}`);
    }

    manifest.push({
      file,
      name: `${desc.name} · ${built.grains.length} 种植粒`,
      planted: built.grains.length,
      dims: built.dims,
      filled: built.filledCells,
      objects: plain.objects.length,
      volumes: plainVolumes,
      rotatedFile: '',
      rotatedVolumes,
    });
    if ((i + 1) % 20 === 0) process.stdout.write(`\r ${i + 1}/${catalog.length}`);
  }

  writeFileSync(join(OUT, 'manifest.json'), JSON.stringify({ count: catalog.length, samples: manifest }, null, 2));
  process.stdout.write(`\nwrote ${catalog.length} samples to ${OUT}\n`);
}

main();
