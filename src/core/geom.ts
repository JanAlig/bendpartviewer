// Small geometry helpers: 2D vectors, rigid 3D transforms, polygon utilities.

import polygonClipping, { type MultiPolygon, type Polygon } from "polygon-clipping";
import type { Surface, Vec2 } from "./model.ts";

export type Vec3 = [number, number, number];

export const sub2 = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
export const add2 = (a: Vec2, b: Vec2): Vec2 => [a[0] + b[0], a[1] + b[1]];
export const scale2 = (a: Vec2, s: number): Vec2 => [a[0] * s, a[1] * s];
export const dot2 = (a: Vec2, b: Vec2): number => a[0] * b[0] + a[1] * b[1];
export const len2 = (a: Vec2): number => Math.hypot(a[0], a[1]);
export const norm2 = (a: Vec2): Vec2 => {
  const l = len2(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l] : [0, 0];
};

/** Rigid transform: p' = R p + t, R row-major 3x3. */
export interface Rigid {
  r: number[];
  t: Vec3;
}

export const IDENTITY: Rigid = { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };

export function apply(m: Rigid, x: number, y: number, z: number): Vec3 {
  const r = m.r;
  return [
    r[0] * x + r[1] * y + r[2] * z + m.t[0],
    r[3] * x + r[4] * y + r[5] * z + m.t[1],
    r[6] * x + r[7] * y + r[8] * z + m.t[2],
  ];
}

/** a ∘ b (apply b first). */
export function compose(a: Rigid, b: Rigid): Rigid {
  const A = a.r;
  const B = b.r;
  const r = [
    A[0] * B[0] + A[1] * B[3] + A[2] * B[6],
    A[0] * B[1] + A[1] * B[4] + A[2] * B[7],
    A[0] * B[2] + A[1] * B[5] + A[2] * B[8],
    A[3] * B[0] + A[4] * B[3] + A[5] * B[6],
    A[3] * B[1] + A[4] * B[4] + A[5] * B[7],
    A[3] * B[2] + A[4] * B[5] + A[5] * B[8],
    A[6] * B[0] + A[7] * B[3] + A[8] * B[6],
    A[6] * B[1] + A[7] * B[4] + A[8] * B[7],
    A[6] * B[2] + A[7] * B[5] + A[8] * B[8],
  ];
  const tb = apply({ r: A, t: a.t }, b.t[0], b.t[1], b.t[2]);
  return { r, t: tb };
}

export function translation(x: number, y: number, z: number): Rigid {
  return { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [x, y, z] };
}

/** Rotation by `angle` (rad) about the unit axis `a` through point `c`. */
export function rotationAbout(c: Vec3, a: Vec3, angle: number): Rigid {
  const [x, y, z] = a;
  const cs = Math.cos(angle);
  const sn = Math.sin(angle);
  const C = 1 - cs;
  const r = [
    cs + x * x * C, x * y * C - z * sn, x * z * C + y * sn,
    y * x * C + z * sn, cs + y * y * C, y * z * C - x * sn,
    z * x * C - y * sn, z * y * C + x * sn, cs + z * z * C,
  ];
  const rc = apply({ r, t: [0, 0, 0] }, c[0], c[1], c[2]);
  return { r, t: [c[0] - rc[0], c[1] - rc[1], c[2] - rc[2]] };
}

// ---------- polygons ----------

export function ringArea(ring: Vec2[]): number {
  let a = 0;
  for (let i = 0, n = ring.length; i < n; i++) {
    const p = ring[i];
    const q = ring[(i + 1) % n];
    a += p[0] * q[1] - q[0] * p[1];
  }
  return a / 2;
}

export function pointInRing(pt: Vec2, ring: Vec2[]): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const [xi, yi] = ring[i];
    const [xj, yj] = ring[j];
    if (yi > pt[1] !== yj > pt[1] && pt[0] < ((xj - xi) * (pt[1] - yi)) / (yj - yi) + xi) inside = !inside;
  }
  return inside;
}

export function pointInSurface(pt: Vec2, s: Surface): boolean {
  if (!pointInRing(pt, s.outer)) return false;
  return !s.inners.some((h) => pointInRing(pt, h));
}

const closeRing = (ring: Vec2[]): Vec2[] => {
  const r = ring.slice();
  const f = r[0];
  const l = r[r.length - 1];
  if (f[0] !== l[0] || f[1] !== l[1]) r.push([f[0], f[1]]);
  return r;
};

/** Open a closed ring (drop duplicate last point). */
export const openRing = (ring: Vec2[]): Vec2[] => {
  if (ring.length > 1) {
    const f = ring[0];
    const l = ring[ring.length - 1];
    if (Math.abs(f[0] - l[0]) < 1e-12 && Math.abs(f[1] - l[1]) < 1e-12) return ring.slice(0, -1);
  }
  return ring;
};

export function surfaceToPolygon(s: Surface): Polygon {
  return [closeRing(s.outer), ...s.inners.map(closeRing)] as Polygon;
}

export function safeOp(fn: () => MultiPolygon, fallback: MultiPolygon): MultiPolygon {
  try {
    return fn();
  } catch {
    return fallback;
  }
}

export const clip = polygonClipping;

/** Union of all surfaces: the flat pattern as rings (outer + holes). */
export function flatOutline(surfaces: Surface[]): MultiPolygon {
  const polys = surfaces.map(surfaceToPolygon);
  if (polys.length === 0) return [];
  return safeOp(
    () => polygonClipping.union(polys[0], ...polys.slice(1)),
    polys.map((p) => p) as MultiPolygon,
  );
}
