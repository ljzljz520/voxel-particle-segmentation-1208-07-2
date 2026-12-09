import { describe, expect, it } from 'vitest';
import { BufferAttribute, BufferGeometry, Mesh, PerspectiveCamera, Vector2, Vector3 } from 'three';
import { pickGrain } from '../src/ui/pick.ts';

function cubeAt(cx: number, cy: number, cz: number): Mesh {
  const pos: number[] = [];
  const nor: number[] = [];
  const quad = (corners: number[][], n: number[]) => {
    for (const tri of [[0, 1, 2], [0, 2, 3]]) {
      for (const k of tri) { pos.push(...corners[k]); nor.push(...n); }
    }
  };
  const x0 = cx, y0 = cy, z0 = cz, x1 = cx + 1, y1 = cy + 1, z1 = cz + 1;
  quad([[x0, y0, z1], [x1, y0, z1], [x1, y1, z1], [x0, y1, z1]], [0, 0, 1]);
  quad([[x0, y0, z0], [x0, y1, z0], [x1, y1, z0], [x1, y0, z0]], [0, 0, -1]);
  quad([[x0, y1, z0], [x0, y1, z1], [x1, y1, z1], [x1, y1, z0]], [0, 1, 0]);
  quad([[x0, y0, z0], [x1, y0, z0], [x1, y0, z1], [x0, y0, z1]], [0, -1, 0]);
  quad([[x1, y0, z0], [x1, y1, z0], [x1, y1, z1], [x1, y0, z1]], [1, 0, 0]);
  quad([[x0, y0, z0], [x0, y0, z1], [x0, y1, z1], [x0, y1, z0]], [-1, 0, 0]);
  const g = new BufferGeometry();
  g.setAttribute('position', new BufferAttribute(new Float32Array(pos), 3));
  g.setAttribute('normal', new BufferAttribute(new Float32Array(nor), 3));
  g.computeBoundingSphere();
  return new Mesh(g);
}

describe('ray picking distinguishes corner-touching grains', () => {
  const a = cubeAt(0, 0, 0);
  const b = cubeAt(1, 1, 1);

  it('resolves each cube when aimed at its own front face', () => {
    // Look up the +z axis at the pair from below, so the near cube is the
    // one containing the ray.
    const camera = new PerspectiveCamera(50, 1, 0.1, 100);
    camera.position.set(0.5, 0.5, -4);
    camera.lookAt(0.5, 0.5, 0);
    camera.updateMatrixWorld();
    const p = new Vector3(0.5, 0.5, 0).project(camera);
    const hitFront = pickGrain([{ id: 1, mesh: a }, { id: 2, mesh: b }], camera, new Vector2(p.x, p.y));
    expect(hitFront?.id).toBe(1);

    // From the opposite side, looking toward -z at cube b, the near cube is b.
    const camera2 = new PerspectiveCamera(50, 1, 0.1, 100);
    camera2.position.set(1.5, 1.5, 5);
    camera2.lookAt(1.5, 1.5, 0);
    camera2.updateMatrixWorld();
    const p2 = new Vector3(1.5, 1.5, 0).project(camera2);
    const hitBack = pickGrain([{ id: 1, mesh: a }, { id: 2, mesh: b }], camera2, new Vector2(p2.x, p2.y));
    expect(hitBack?.id).toBe(2);
  });
});
