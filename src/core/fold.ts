// Folded 3D model of a Bendpart.
//
// Every BendSurface is a flat plate in the flat-pattern coordinate system
// (mid-plane at z = 0, top face at z = +t/2). Neighbouring surfaces meet at a
// bend line, which is the centre of the bend zone. The bend zone is 2h wide
// (h = half bend allowance) and becomes a cylindrical arc with the inner
// radius from the file when folded.
//
// The flat mesh is built once. `positionsAt(progress)` maps every vertex into
// 3D for any fold progress 0..1, so the folding can be animated cheaply.

import earcut from "earcut";
import type { MultiPolygon, Polygon } from "polygon-clipping";
import {
  IDENTITY, add2, apply, clip, compose, dot2, norm2, openRing, pointInSurface,
  ringArea, rotationAbout, safeOp, scale2, sub2, surfaceToPolygon, translation,
  type Rigid, type Vec3,
} from "./geom.ts";
import type { Bend, Part, Vec2 } from "./model.ts";

export type GroupKind = "top" | "bottom" | "side" | "bend" | "bendBottom" | "bendSide";

export interface MeshGroup {
  kind: GroupKind;
  /** Bend id for bend groups, otherwise null. */
  bendId: string | null;
  /** Flat coordinates (x, y, z) per vertex. */
  flat: number[];
  /** Mapping index per vertex (see FoldModel.mappings). */
  map: number[];
  index: number[];
}

interface PlateMapping {
  type: "plate";
  surface: number;
}

interface BendMapping {
  type: "bend";
  seg: number;
}

type Mapping = PlateMapping | BendMapping;

/** One bend line segment linking two surfaces, oriented parent -> child. */
export interface BendLink {
  bend: Bend;
  parent: number;
  child: number;
  start: Vec2;
  end: Vec2;
  d: Vec2; // unit direction along the line
  n: Vec2; // unit in-plane normal pointing to the child side
  h: number; // half bend allowance (flat)
  theta: number; // |bend angle| in rad
  sigma: number; // +1: child folds to +z (top), -1: to -z
  radius: number; // inner radius
  neutral: number; // neutral fibre offset from the inner face (mm)
  inTree: boolean;
}

/** Fold progress 0..1: one value for all bends, or one per bend link. */
export type Progress = number | ((link: BendLink) => number);

const progressOf = (p: Progress, l: BendLink): number => Math.min(Math.max(typeof p === "number" ? p : p(l), 0), 1);

export interface FoldModel {
  part: Part;
  thickness: number;
  links: BendLink[];
  groups: MeshGroup[];
  mappings: Mapping[];
  root: number;
  positionsAt(progress: Progress): Float32Array[];
  /** Maps a flat point (with its mapping index) into 3D for the given progress. */
  pointMapper(progress: Progress): (mapIdx: number, x: number, y: number, z: number) => Vec3;
  transformsAt(progress: Progress): Rigid[];
}

const PAD = 1e-3;
const EDGE_TOL = 1e-3;

/** Half of the bend allowance and the resulting neutral-fibre offset. */
export function bendZone(bend: Bend, t: number): { h: number; radius: number; neutral: number } {
  const theta = Math.min(Math.abs(bend.angle), 180) * (Math.PI / 180);
  if (theta < 1e-6) return { h: 0, radius: bend.radius, neutral: t / 2 };

  if (bend.hemming) {
    // Closed hem: flanges lie on each other, no inner radius.
    const neutral = 0.4 * t;
    return { h: (Math.PI * neutral) / 2, radius: 0, neutral };
  }

  const r = Math.max(bend.radius, 0);
  // DIN 6935 correction factor k (neutral fibre at r + k * t / 2).
  const ratio = r / t;
  const kDin = ratio <= 0 ? 0.65 : Math.min(1, 0.65 + 0.5 * Math.log10(ratio));
  const fallbackBA = theta * (r + (kDin * t) / 2);
  let ba = fallbackBA;

  if (bend.deduction !== null && Number.isFinite(bend.deduction)) {
    const ossb = (r + t) * (theta <= Math.PI / 2 + 1e-9 ? Math.tan(theta / 2) : 1);
    const fromBD = 2 * ossb - bend.deduction;
    const neutral = fromBD / theta - r;
    // Accept the file's deduction if the implied neutral fibre is plausible.
    if (fromBD > 0 && neutral >= -0.05 * t && neutral <= 0.75 * t) ba = fromBD;
  }
  return { h: ba / 2, radius: r, neutral: ba / theta - r };
}

function stripPolygon(link: { start: Vec2; end: Vec2; d: Vec2 }, nSide: Vec2, a: number, b: number): Polygon {
  const s0 = sub2(link.start, scale2(link.d, PAD));
  const e0 = add2(link.end, scale2(link.d, PAD));
  return [[
    add2(s0, scale2(nSide, a)),
    add2(e0, scale2(nSide, a)),
    add2(e0, scale2(nSide, b)),
    add2(s0, scale2(nSide, b)),
    add2(s0, scale2(nSide, a)),
  ]] as Polygon;
}

/** Signed distance along n and coordinate along d, relative to the link start. */
function linkCoords(link: BendLink, p: Vec2): { w: number; s: number } {
  const rel = sub2(p, link.start);
  return { w: dot2(rel, link.n), s: dot2(rel, link.d) };
}

function onLine(link: BendLink, a: Vec2, b: Vec2, wTarget: number): boolean {
  const ca = linkCoords(link, a);
  const cb = linkCoords(link, b);
  const len = Math.hypot(link.end[0] - link.start[0], link.end[1] - link.start[1]);
  const inside = (s: number) => s >= -PAD * 2 - EDGE_TOL && s <= len + PAD * 2 + EDGE_TOL;
  return (
    Math.abs(ca.w - wTarget) < EDGE_TOL &&
    Math.abs(cb.w - wTarget) < EDGE_TOL &&
    inside(ca.s) &&
    inside(cb.s)
  );
}

export function buildFoldModel(part: Part, options: { invert?: boolean } = {}): FoldModel {
  const dirSign = options.invert ? -1 : 1;
  const t = part.thickness;
  const surfaces = part.surfaces;
  const indexById = new Map(surfaces.map((s, i) => [s.id, i]));

  // ---------- bend links ----------
  interface RawLink {
    bend: Bend;
    a: number;
    b: number;
    start: Vec2;
    end: Vec2;
    left: number | undefined;
    right: number | undefined;
  }
  const raw: RawLink[] = [];
  for (const bend of part.bends) {
    for (const seg of bend.segments) {
      const left = seg.left ? indexById.get(seg.left) : undefined;
      const right = seg.right ? indexById.get(seg.right) : undefined;
      if (left === undefined || right === undefined || left === right) continue;
      raw.push({ bend, a: left, b: right, start: seg.start, end: seg.end, left, right });
    }
  }

  // Spanning tree from the largest surface.
  const areas = surfaces.map((s) => Math.abs(ringArea(s.outer)));
  let root = 0;
  areas.forEach((a, i) => {
    if (a > areas[root]) root = i;
  });
  const parentLink = new Map<number, number>();
  const visited = new Set<number>([root]);
  const queue = [root];
  const links: BendLink[] = [];

  const makeLink = (r: RawLink, parent: number, child: number, inTree: boolean): BendLink => {
    const d = norm2(sub2(r.end, r.start));
    // Normal pointing to the child: probe both sides of the segment midpoint.
    const mid = scale2(add2(r.start, r.end), 0.5);
    let n: Vec2 = r.right === child ? [d[1], -d[0]] : [-d[1], d[0]];
    const eps = Math.max(1e-3, t * 0.01);
    const probeChild = pointInSurface(add2(mid, scale2(n, eps)), surfaces[child]);
    const probeOther = pointInSurface(add2(mid, scale2(n, -eps)), surfaces[child]);
    if (!probeChild && probeOther) n = [-n[0], -n[1]];
    const zone = bendZone(r.bend, t);
    return {
      bend: r.bend,
      parent,
      child,
      start: r.start,
      end: r.end,
      d,
      n,
      h: zone.h,
      theta: Math.min(Math.abs(r.bend.angle), 180) * (Math.PI / 180),
      sigma: (r.bend.angle >= 0 ? 1 : -1) * dirSign,
      radius: zone.radius,
      neutral: zone.neutral,
      inTree,
    };
  };

  const used = new Set<number>();
  while (queue.length) {
    const cur = queue.shift()!;
    raw.forEach((r, i) => {
      if (used.has(i)) return;
      const other = r.a === cur ? r.b : r.b === cur ? r.a : -1;
      if (other < 0 || visited.has(other)) return;
      used.add(i);
      visited.add(other);
      parentLink.set(other, links.length);
      links.push(makeLink(r, cur, other, true));
      queue.push(other);
    });
  }
  // Remaining links (closing loops or duplicate segments) still need bend zones.
  raw.forEach((r, i) => {
    if (used.has(i)) return;
    links.push(makeLink(r, r.a, r.b, false));
  });

  // ---------- flat mesh ----------
  const groups: MeshGroup[] = [];
  const mappings: Mapping[] = [];
  const groupFor = (kind: GroupKind, bendId: string | null): MeshGroup => {
    let g = groups.find((x) => x.kind === kind && x.bendId === bendId);
    if (!g) {
      g = { kind, bendId, flat: [], map: [], index: [] };
      groups.push(g);
    }
    return g;
  };

  const addFaces = (poly: MultiPolygon, mapIdx: number, top: MeshGroup, bottom: MeshGroup) => {
    for (const p of poly) {
      const rings = p.map((r) => openRing(r as Vec2[])).filter((r) => r.length >= 3);
      if (!rings.length) continue;
      const coords: number[] = [];
      const holes: number[] = [];
      rings.forEach((ring, i) => {
        if (i > 0) holes.push(coords.length / 2);
        for (const [x, y] of ring) coords.push(x, y);
      });
      const tris = earcut(coords, holes, 2);
      for (const [g, z] of [[top, t / 2], [bottom, -t / 2]] as const) {
        const base = g.flat.length / 3;
        for (let i = 0; i < coords.length; i += 2) {
          g.flat.push(coords[i], coords[i + 1], z);
          g.map.push(mapIdx);
        }
        for (const k of tris) g.index.push(base + k);
      }
    }
  };

  const addSides = (poly: MultiPolygon, mapIdx: number, g: MeshGroup, skip: (a: Vec2, b: Vec2) => boolean) => {
    for (const p of poly) {
      for (const ringRaw of p) {
        const ring = openRing(ringRaw as Vec2[]);
        for (let i = 0; i < ring.length; i++) {
          const a = ring[i];
          const b = ring[(i + 1) % ring.length];
          if (skip(a, b)) continue;
          const base = g.flat.length / 3;
          g.flat.push(a[0], a[1], t / 2, b[0], b[1], t / 2, b[0], b[1], -t / 2, a[0], a[1], -t / 2);
          g.map.push(mapIdx, mapIdx, mapIdx, mapIdx);
          g.index.push(base, base + 1, base + 2, base, base + 2, base + 3);
        }
      }
    }
  };

  const top = groupFor("top", null);
  const bottom = groupFor("bottom", null);
  const sides = groupFor("side", null);

  surfaces.forEach((surface, si) => {
    const attached = links
      .map((l, li) => ({ l, li }))
      .filter(({ l }) => (l.parent === si || l.child === si) && l.h > 1e-9);
    const base = surfaceToPolygon(surface);
    let plate: MultiPolygon = [base];
    const zoneParts: { li: number; side: number; region: MultiPolygon }[] = [];

    for (const { l, li } of attached) {
      const side = l.child === si ? 1 : -1; // +n is the child side
      const nSide = scale2(l.n, side);
      const strip = stripPolygon(l, nSide, 0, l.h);
      const region = safeOp(() => clip.intersection(base, strip), []);
      if (region.length) zoneParts.push({ li, side, region });
      plate = safeOp(() => clip.difference(plate, strip), plate);
    }

    mappings.push({ type: "plate", surface: si });
    const plateMap = mappings.length - 1;
    addFaces(plate, plateMap, top, bottom);
    const atTangent = attached.map(({ l }) => ({ l, side: l.child === si ? 1 : -1 }));
    addSides(plate, plateMap, sides, (a, b) =>
      atTangent.some(({ l, side }) => onLine(l, a, b, side * l.h) || onLine(l, a, b, 0)),
    );

    // Bend-zone halves on this surface, sliced into bands for the arc.
    for (const { li, side, region } of zoneParts) {
      const l = links[li];
      mappings.push({ type: "bend", seg: li });
      const mapIdx = mappings.length - 1;
      const bendId = l.bend.id;
      const faces = groupFor("bend", bendId);
      const facesBottom = groupFor("bendBottom", bendId);
      const walls = groupFor("bendSide", bendId);
      const bandCount = Math.max(2, Math.ceil((l.theta * 180) / Math.PI / 6 / 2));
      const nSide = scale2(l.n, side);
      const bandEdges: number[] = [];
      for (let k = 0; k <= bandCount; k++) bandEdges.push((l.h * k) / bandCount);
      for (let k = 0; k < bandCount; k++) {
        const a = k === 0 ? -PAD : bandEdges[k];
        const b = k === bandCount - 1 ? l.h + PAD : bandEdges[k + 1];
        const band = safeOp(() => clip.intersection(region, stripPolygon(l, nSide, a, b)), []);
        if (!band.length) continue;
        addFaces(band, mapIdx, faces, facesBottom);
        addSides(band, mapIdx, walls, (p, q) =>
          bandEdges.some((w) => onLine(l, p, q, side * w)) || onLine(l, p, q, side * l.h),
        );
      }
    }
  });

  // ---------- positions ----------
  const linkTransform = (l: BendLink, progress: number): Rigid => {
    const th = l.theta * progress;
    if (th < 1e-7 || l.h <= 1e-9) return IDENTITY;
    const neutralR = (2 * l.h) / th;
    const inner = Math.max(neutralR - l.neutral, 0);
    const rho = inner + t / 2;
    const a0: Vec3 = [l.start[0] - l.h * l.n[0], l.start[1] - l.h * l.n[1], 0];
    const c: Vec3 = [a0[0], a0[1], l.sigma * rho];
    const axis: Vec3 = [l.sigma * l.n[1], -l.sigma * l.n[0], 0];
    return compose(rotationAbout(c, axis, th), translation(-2 * l.h * l.n[0], -2 * l.h * l.n[1], 0));
  };

  const transformsAt = (progress: Progress): Rigid[] => {
    const result: Rigid[] = surfaces.map(() => IDENTITY);
    const done = new Set<number>([root]);
    const order = [root];
    while (order.length) {
      const cur = order.shift()!;
      links.forEach((l) => {
        if (!l.inTree || l.parent !== cur || done.has(l.child)) return;
        result[l.child] = compose(result[cur], linkTransform(l, progressOf(progress, l)));
        done.add(l.child);
        order.push(l.child);
      });
    }
    return result;
  };

  const pointMapper = (progress: Progress) => {
    const tr = transformsAt(progress);
    // Per-link bend-zone parameters for this progress.
    const linkInfo = links.map((l) => {
      const th = l.theta * progressOf(progress, l);
      const parentM = tr[l.parent];
      if (th < 1e-7 || l.h <= 1e-9) return { flat: true, parentM, th, c: [0, 0, 0] as Vec3, axis: [0, 0, 1] as Vec3 };
      const neutralR = (2 * l.h) / th;
      const inner = Math.max(neutralR - l.neutral, 0);
      const rho = inner + t / 2;
      const c: Vec3 = [l.start[0] - l.h * l.n[0], l.start[1] - l.h * l.n[1], l.sigma * rho];
      const axis: Vec3 = [l.sigma * l.n[1], -l.sigma * l.n[0], 0];
      return { flat: false, parentM, th, c, axis };
    });
    return (mapIdx: number, x: number, y: number, z: number): Vec3 => {
      const m = mappings[mapIdx];
      if (m.type === "plate") return apply(tr[m.surface], x, y, z);
      const l = links[m.seg];
      const info = linkInfo[m.seg];
      if (info.flat) return apply(info.parentM, x, y, z);
      const rel: Vec2 = [x - l.start[0], y - l.start[1]];
      const w = Math.min(Math.max(dot2(rel, l.n), -l.h), l.h);
      const f = (w + l.h) / (2 * l.h);
      // Point projected back to the parent tangent line, then rolled onto the arc.
      const px = x - (w + l.h) * l.n[0];
      const py = y - (w + l.h) * l.n[1];
      const local = apply(rotationAbout(info.c, info.axis, f * info.th), px, py, z);
      return apply(info.parentM, local[0], local[1], local[2]);
    };
  };

  const positionsAt = (progress: Progress): Float32Array[] => {
    const map = pointMapper(progress);
    return groups.map((g) => {
      const out = new Float32Array(g.flat.length);
      for (let v = 0; v < g.map.length; v++) {
        const q = map(g.map[v], g.flat[v * 3], g.flat[v * 3 + 1], g.flat[v * 3 + 2]);
        out[v * 3] = q[0];
        out[v * 3 + 1] = q[1];
        out[v * 3 + 2] = q[2];
      }
      return out;
    });
  };

  return { part, thickness: t, links, groups, mappings, root, positionsAt, pointMapper, transformsAt };
}

/** Axis-aligned bounding box of positions. */
export function bounds3(arrays: Float32Array[]): { min: Vec3; max: Vec3 } {
  const min: Vec3 = [Infinity, Infinity, Infinity];
  const max: Vec3 = [-Infinity, -Infinity, -Infinity];
  for (const a of arrays) {
    for (let i = 0; i < a.length; i += 3) {
      for (let k = 0; k < 3; k++) {
        if (a[i + k] < min[k]) min[k] = a[i + k];
        if (a[i + k] > max[k]) max[k] = a[i + k];
      }
    }
  }
  return { min, max };
}
