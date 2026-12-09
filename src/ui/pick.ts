/**
 * Ray picking for the tray.
 *
 * Picking is exact triangle-level work in each grain's local frame; there is
 * no screen-space fuzziness, so two grains that share only a corner still
 * resolve to the grain whose surface the ray actually touches.
 */
import { Ray, Raycaster, Vector2, type Camera, type Mesh } from 'three';

export interface PickCandidate {
  id: number;
  mesh: Mesh;
}

export interface PickResult {
  id: number;
  distance: number;
}

export function pickGrain(
  candidates: ReadonlyArray<PickCandidate>,
  camera: Camera,
  ndc: Vector2
): PickResult | null {
  const raycaster = new Raycaster();
  raycaster.setFromCamera(ndc, camera);
  const worldRay = raycaster.ray;

  let best: PickResult | null = null;
  const localRay = new Ray();

  for (const cand of candidates) {
    const geom = cand.mesh.geometry;
    const bs = geom.boundingSphere;
    if (!bs) continue;
    // Cheap sphere reject in world space.
    const sphereCentre = bs.center.clone().applyMatrix4(cand.mesh.matrixWorld);
    const radius = bs.radius * maxScale(cand.mesh.matrixWorld);
    if (!sphereIntersects(worldRay, sphereCentre, radius)) continue;

    // Bring the ray into local space to test actual triangles.
    const inv = cand.mesh.matrixWorld.clone().invert();
    localRay.copy(worldRay).applyMatrix4(inv);
    const hit = intersectGeometry(localRay, geom);
    if (!hit) continue;
    // Map the local parameter back to world distance for ordering.
    const tWorld = hit.t * maxScale(cand.mesh.matrixWorld);
    if (best === null || tWorld < best.distance) {
      best = { id: cand.id, distance: tWorld };
    }
  }
  return best;
}

function maxScale(m: { elements: number[] }): number {
  const e = m.elements;
  return Math.max(
    Math.hypot(e[0], e[1], e[2]),
    Math.hypot(e[4], e[5], e[6]),
    Math.hypot(e[8], e[9], e[10])
  );
}

function sphereIntersects(ray: Ray, centre: Vector3Like, radius: number): boolean {
  const ox = ray.origin.x - centre.x;
  const oy = ray.origin.y - centre.y;
  const oz = ray.origin.z - centre.z;
  const dx = ray.direction.x;
  const dy = ray.direction.y;
  const dz = ray.direction.z;
  const b = ox * dx + oy * dy + oz * dz;
  const c = ox * ox + oy * oy + oz * oz - radius * radius;
  const disc = b * b - c;
  return disc >= 0;
}

interface Vector3Like { x: number; y: number; z: number }

/** Möller–Trumbore over the mesh's index/position attributes. */
function intersectGeometry(
  ray: Ray,
  geom: import('three').BufferGeometry
): { t: number } | null {
  const pos = geom.getAttribute('position');
  if (!pos) return null;
  const index = geom.getIndex();
  const triCount = index ? index.count / 3 : pos.count / 3;
  const o = ray.origin;
  const d = ray.direction;
  let best = Infinity;
  const v0 = { x: 0, y: 0, z: 0 };
  const v1 = { x: 0, y: 0, z: 0 };
  const v2 = { x: 0, y: 0, z: 0 };
  for (let t = 0; t < triCount; t++) {
    const a = index ? index.getX(t * 3) : t * 3;
    const b = index ? index.getX(t * 3 + 1) : t * 3 + 1;
    const c = index ? index.getX(t * 3 + 2) : t * 3 + 2;
    v0.x = pos.getX(a); v0.y = pos.getY(a); v0.z = pos.getZ(a);
    v1.x = pos.getX(b); v1.y = pos.getY(b); v1.z = pos.getZ(b);
    v2.x = pos.getX(c); v2.y = pos.getY(c); v2.z = pos.getZ(c);
    const e1x = v1.x - v0.x, e1y = v1.y - v0.y, e1z = v1.z - v0.z;
    const e2x = v2.x - v0.x, e2y = v2.y - v0.y, e2z = v2.z - v0.z;
    const px = d.y * e2z - d.z * e2y;
    const py = d.z * e2x - d.x * e2z;
    const pz = d.x * e2y - d.y * e2x;
    const det = e1x * px + e1y * py + e1z * pz;
    if (Math.abs(det) < 1e-9) continue;
    const invDet = 1 / det;
    const tx = o.x - v0.x, ty = o.y - v0.y, tz = o.z - v0.z;
    const u = (tx * px + ty * py + tz * pz) * invDet;
    if (u < 0 || u > 1) continue;
    const qx = ty * e1z - tz * e1y;
    const qy = tz * e1x - tx * e1z;
    const qz = tx * e1y - ty * e1x;
    const v = (d.x * qx + d.y * qy + d.z * qz) * invDet;
    if (v < 0 || u + v > 1) continue;
    const dist = (e2x * qx + e2y * qy + e2z * qz) * invDet;
    if (dist > 0 && dist < best) best = dist;
  }
  return best < Infinity ? { t: best } : null;
}
