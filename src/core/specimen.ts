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
}

export interface SpecimenBox {
  dims: [number, number, number];
  voxels: Uint8Array;
  colors: Uint8Array;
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
          if (chunk.data[srcRow + x] !== 0) {
            voxels[dstRow + tx] = 1;
            if (colorsByChunk) colors[dstRow + tx] = colorsByChunk[k][srcRow + x];
          }
        }
      }
    }
  });
  return { dims, voxels, colors };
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
}

interface SerializedSpecimen {
  format: string;
  id: string;
  name: string;
  dims: [number, number, number];
  grains: Array<{ contact: string }>;
  palette: number[][];
  chunks: SerializedChunk[];
}

const FORMAT = 'voxel-specimen-tray/1';

export function encodeSpecimen(
  name: string,
  dims: [number, number, number],
  voxels: Uint8Array,
  contacts: string[]
): string {
  // Store the box as a single tight chunk in the origin frame.
  const out: SerializedSpecimen = {
    format: FORMAT,
    id: name.replace(/\W+/g, '-').toLowerCase(),
    name,
    dims,
    grains: contacts.map((contact) => ({ contact })),
    palette: [],
    chunks: [{ origin: [0, 0, 0], size: [dims[0], dims[1], dims[2]], data: base64(voxels) }],
  };
  return JSON.stringify(out);
}

/** Decode a container back into assembled voxels. */
export function decodeSpecimen(text: string): {
  id: string;
  name: string;
  dims: [number, number, number];
  voxels: Uint8Array;
} {
  const doc = JSON.parse(text) as SerializedSpecimen;
  if (doc.format !== FORMAT) throw new Error(`unsupported specimen format: ${doc.format}`);
  const chunks = doc.chunks.map((c) => ({
    origin: c.origin,
    size: c.size,
    data: fromBase64(c.data, c.size[0] * c.size[1] * c.size[2]),
  }));
  const assembled = assembleChunks(doc.dims, chunks);
  return { id: doc.id, name: doc.name, dims: doc.dims, voxels: assembled.voxels };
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
