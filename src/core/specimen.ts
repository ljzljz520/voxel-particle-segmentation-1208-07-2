/**
 * Specimen acquisition: chunked input assembly and the on-disk container.
 *
 * Chunk inputs carry a dense occupancy mask in the chunk's local frame plus
 * the chunk's placement in the specimen box. Chunks may arrive in any order
 * and may overlap; assembly is by max, so order never changes the result.
 *
 * Container format (JSON, one specimen):
 *   {
 *     "format": "voxel-specimen-tray/1",
 *     "id": string,
 *     "name": string,
 *     "dims": [nx, ny, nz],
 *     "grains": [{ "contact": "..." }],
 *     "palette": [r,g,b, ...] (one colour per palette slot, slot 0 = empty),
 *     "chunks": [{ "origin": [x,y,z], "size": [nx,ny,nz], "data": base64 }]
 *   }
 */

export interface Chunk {
  origin: [number, number, number];
  size: [number, number, number];
  /** Dense occupancy, indexed z,y,x; non-zero = occupied. */
  data: Uint8Array;
  /** Per-cell material label, indexed like data; 0 = empty. */
  labels?: Uint16Array;
  /** Per-cell reject flag, indexed like data; non-zero = broken particle. */
  rejects?: Uint8Array;
  /** Per-cell raw volume, indexed like data. */
  volumes?: Float32Array;
}

export interface SpecimenBox {
  dims: [number, number, number];
  voxels: Uint8Array;
  colors: Uint8Array;
  /** Material label per cell; 0 for empty. */
  labels: Uint16Array;
  /** Reject flag per cell. */
  rejects: Uint8Array;
  /** Raw volume per cell; empty cells carry 0. */
  volumes: Float32Array;
}

/** Assemble chunk masks into one box. Later chunks never erase earlier data. */
export function assembleChunks(
  dims: [number, number, number],
  chunks: ReadonlyArray<Chunk>,
  colorsByChunk?: ReadonlyArray<Uint8Array>
): SpecimenBox {
  const [nx, ny, nz] = dims;
  const voxels = new Uint8Array(nx * ny * nz);
  const colors = new Uint8Array(nx * ny * nz);
  const labels = new Uint16Array(nx * ny * nz);
  const rejects = new Uint8Array(nx * ny * nz);
  const volumes = new Float32Array(nx * ny * nz);
  chunks.forEach((chunk, k) => {
    const [ox, oy, oz] = chunk.origin;
    const [cx, cy, cz] = chunk.size;
    for (let z = 0; z < cz; z++) {
      const tz = oz + z;
      if (tz < 0 || tz >= nz) continue;
      for (let y = 0; y < cy; y++) {
        const ty = oy + y;
        if (ty < 0 || ty >= ny) continue;
        const srcRow = (z * cy + y) * cx;
        const dstRow = (tz * ny + ty) * nx;
        for (let x = 0; x < cx; x++) {
          const tx = ox + x;
          if (tx < 0 || tx >= nx) continue;
          const si = srcRow + x;
          const di = dstRow + tx;
          if (chunk.data[si] !== 0) {
            voxels[di] = 1;
            if (colorsByChunk) colors[di] = colorsByChunk[k][si];
            if (chunk.labels) labels[di] = chunk.labels[si];
            if (chunk.rejects) rejects[di] = chunk.rejects[si];
            if (chunk.volumes) volumes[di] = chunk.volumes[si];
          }
        }
      }
    }
  });
  return { dims, voxels, colors, labels, rejects, volumes };
}

/** A specimen as the tray consumes it, after labeling. */
export interface LoadedSpecimen {
  id: string;
  name: string;
  dims: [number, number, number];
  voxels: Uint8Array;
  palette: Uint8Array;
  objectCount: number;
}

interface SerializedChunk {
  origin: [number, number, number];
  size: [number, number, number];
  data: string;
  /** Base64 little-endian Uint16 material labels. */
  labels?: string;
  /** Base64 reject flags. */
  rejects?: string;
  /** Base64 Float32 raw per-cell volumes. */
  volumes?: string;
}

interface SerializedSpecimen {
  format: string;
  id: string;
  name: string;
  dims: [number, number, number];
  grains: Array<{ contact: string }>;
  palette: number[][];
  /** Density (g/volume unit) indexed by material label; index 0 unused. */
  densities?: number[];
  chunks: SerializedChunk[];
}

const FORMAT = 'voxel-specimen-tray/1';

export interface EncodeExtras {
  labels?: Uint16Array;
  rejects?: Uint8Array;
  volumes?: Float32Array;
  densities?: number[];
}

export function encodeSpecimen(
  name: string,
  dims: [number, number, number],
  voxels: Uint8Array,
  contacts: string[],
  extras: EncodeExtras = {}
): string {
  // Store the box as a single tight chunk in the origin frame.
  const chunk: SerializedChunk = {
    origin: [0, 0, 0],
    size: [dims[0], dims[1], dims[2]],
    data: base64(voxels),
  };
  if (extras.labels) chunk.labels = base64(new Uint8Array(extras.labels.buffer, extras.labels.byteOffset, extras.labels.byteLength));
  if (extras.rejects) chunk.rejects = base64(extras.rejects);
  if (extras.volumes) chunk.volumes = base64(new Uint8Array(extras.volumes.buffer, extras.volumes.byteOffset, extras.volumes.byteLength));
  const out: SerializedSpecimen = {
    format: FORMAT,
    id: name.replace(/\W+/g, '-').toLowerCase(),
    name,
    dims,
    grains: contacts.map((contact) => ({ contact })),
    palette: [],
    chunks: [chunk],
  };
  if (extras.densities) out.densities = extras.densities;
  return JSON.stringify(out);
}

/** Decode a container back into assembled voxels and bagging rasters. */
export function decodeSpecimen(text: string): {
  id: string;
  name: string;
  dims: [number, number, number];
  voxels: Uint8Array;
  labels: Uint16Array;
  rejects: Uint8Array;
  volumes: Float32Array;
  densities: number[] | null;
} {
  const doc = JSON.parse(text) as SerializedSpecimen;
  if (doc.format !== FORMAT) throw new Error(`unsupported specimen format: ${doc.format}`);
  const chunks = doc.chunks.map((c) => {
    const cells = c.size[0] * c.size[1] * c.size[2];
    return {
      origin: c.origin,
      size: c.size,
      data: fromBase64(c.data, cells),
      labels: c.labels ? new Uint16Array(fromBase64(c.labels, cells * 2).buffer) : undefined,
      rejects: c.rejects ? fromBase64(c.rejects, cells) : undefined,
      volumes: c.volumes ? new Float32Array(fromBase64(c.volumes, cells * 4).buffer) : undefined,
    } satisfies Chunk;
  });
  const assembled = assembleChunks(doc.dims, chunks);
  return {
    id: doc.id,
    name: doc.name,
    dims: doc.dims,
    voxels: assembled.voxels,
    labels: assembled.labels,
    rejects: assembled.rejects,
    volumes: assembled.volumes,
    densities: doc.densities ?? null,
  };
}

function base64(bytes: Uint8Array): string {
  let bin = '';
  const CHUNK = 0x8000;
  for (let i = 0; i < bytes.length; i += CHUNK) {
    bin += String.fromCharCode(...bytes.subarray(i, i + CHUNK));
  }
  return btoa(bin);
}

function fromBase64(text: string, expected: number): Uint8Array {
  const bin = atob(text);
  if (bin.length !== expected) throw new Error('chunk payload length mismatch');
  const out = new Uint8Array(expected);
  for (let i = 0; i < expected; i++) out[i] = bin.charCodeAt(i);
  return out;
}
