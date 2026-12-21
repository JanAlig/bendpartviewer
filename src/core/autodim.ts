// Automatic dimensioning proposal for the flat pattern, done the way the part
// is gauged at the press brake.
//
// Every bend is positioned by the back gauge against its own stop edge, so
// there is no single global reference:
//  - candidates are straight outer edges parallel to the bend line, facing
//    away from it, that a gauge finger can reach (nothing of the part behind
//    them) and that are not on a flange already bent earlier in the sequence
//  - the best one is long enough for the gauge fingers, overlaps the bend
//    laterally and is close (short gauge travel, small error); alternatives
//    are kept so the user can switch the stop per bend
//  - one dimension per bend (stop edge -> bend line); collinear bends gauged
//    against the same edge share it
// Plus the two overall sizes of the blank, taken along its best straight
// outer edge.

import type { MultiPolygon } from "polygon-clipping";
import type { Bend, Vec2 } from "./model.ts";

export interface Edge {
  a: Vec2;
  b: Vec2;
}

export interface RefEdge {
  a: Vec2;
  b: Vec2;
  length: number;
  parallelBends: number;
  score: number;
}

export interface LinearDim {
  kind: "overall" | "end";
  /** Feature points; the value is their distance along `axis`. */
  p1: Vec2;
  p2: Vec2;
  axis: Vec2;
  /** Unit direction pointing away from the part, towards the dimension line. */
  side: Vec2;
  /** Extreme coordinate of the part along `side`. */
  sideBase: number;
  value: number;
  /** Stacking level on its side (0 = closest to the part). */
  level: number;
  bendIds: string[];
}

export interface StopCandidate {
  edge: Edge;
  /** Perpendicular distance stop edge -> bend line (the back-gauge dimension). */
  distance: number;
  /** Unit normal pointing from the bend line towards the stop edge. */
  n: Vec2;
  /** Usable contact length of the edge (mm). */
  length: number;
  /** Set when the stop is the outside of a flange bent earlier in the sequence. */
  viaBend: string | null;
  score: number;
}

export interface GaugeDim {
  bendIds: string[];
  /** Representative bend line. */
  line: Edge;
  /** Unit direction of the bend line. */
  d: Vec2;
  stop: StopCandidate;
  candidates: StopCandidate[];
  choice: number;
}

export interface AutoDims {
  gauges: GaugeDim[];
  /** Oblique bends without a straight parallel stop: coordinates of their ends. */
  ends: LinearDim[];
  overall: LinearDim[];
  /** Bends that could not be dimensioned at all. */
  unresolved: string[];
}

const ANGLE_TOL = Math.sin((0.5 * Math.PI) / 180);
const SAME_POS = 0.05; // mm: positions closer than this share one dimension

const dot = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];
const cross = (a: Vec2, b: Vec2) => a[0] * b[1] - a[1] * b[0];
const sub = (a: Vec2, b: Vec2): Vec2 => [a[0] - b[0], a[1] - b[1]];
const len = (a: Vec2) => Math.hypot(a[0], a[1]);
const unit = (a: Vec2): Vec2 => {
  const l = len(a);
  return l > 1e-12 ? [a[0] / l, a[1] / l] : [1, 0];
};

/** Straight edges of the outer rings, with collinear neighbours merged. */
function straightEdges(outline: MultiPolygon): { a: Vec2; b: Vec2 }[] {
  const edges: { a: Vec2; b: Vec2 }[] = [];
  for (const poly of outline) {
    const ring = (poly[0] as Vec2[]).slice();
    if (ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1]) ring.pop();
    const n = ring.length;
    if (n < 3) continue;
    // Start at a corner so that merged runs do not wrap around.
    const dirAt = (i: number) => unit(sub(ring[(i + 1) % n], ring[i]));
    let start = 0;
    for (let i = 0; i < n; i++) {
      if (Math.abs(cross(dirAt((i - 1 + n) % n), dirAt(i))) > ANGLE_TOL) {
        start = i;
        break;
      }
    }
    let runA = ring[start];
    let runDir = dirAt(start);
    for (let k = 1; k <= n; k++) {
      const i = (start + k) % n;
      const d = dirAt(i);
      const collinear = Math.abs(cross(runDir, d)) < ANGLE_TOL * 0.2 && dot(runDir, d) > 0;
      if (!collinear || k === n) {
        edges.push({ a: runA, b: ring[i] });
        runA = ring[i];
        runDir = d;
      }
    }
  }
  return edges.filter((e) => len(sub(e.b, e.a)) > 1e-6);
}

function allPoints(outline: MultiPolygon): Vec2[] {
  const pts: Vec2[] = [];
  for (const poly of outline) for (const p of poly[0] as Vec2[]) pts.push(p);
  return pts;
}

export function findReferenceEdges(outline: MultiPolygon, bends: Bend[]): RefEdge[] {
  const pts = allPoints(outline);
  if (pts.length < 3) return [];
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const size = Math.max(maxX - minX, maxY - minY, 1e-6);
  const tol = Math.max(1e-3, size * 1e-6);

  const bendDirs: Vec2[] = [];
  for (const b of bends) {
    // One direction per bend (its longest segment).
    let best: Vec2 | null = null;
    let bestLen = 0;
    for (const s of b.segments) {
      const d = sub(s.end, s.start);
      if (len(d) > bestLen) {
        bestLen = len(d);
        best = unit(d);
      }
    }
    if (best) bendDirs.push(best);
  }

  const candidates: RefEdge[] = [];
  for (const e of straightEdges(outline)) {
    const d = unit(sub(e.b, e.a));
    const length = len(sub(e.b, e.a));
    if (length < size * 0.05) continue;
    // Hull test: every point on the same side of the edge line.
    const nrm: Vec2 = [-d[1], d[0]];
    let minS = Infinity, maxS = -Infinity;
    for (const p of pts) {
      const s = dot(sub(p, e.a), nrm);
      minS = Math.min(minS, s);
      maxS = Math.max(maxS, s);
    }
    const onHull = minS > -tol || maxS < tol;
    if (!onHull) continue;
    const parallelBends = bendDirs.filter((bd) => Math.abs(cross(bd, d)) < ANGLE_TOL).length;
    const ratio = bendDirs.length ? parallelBends / bendDirs.length : 0;
    // Length matters most; parallel bends make the edge usable as a gauge reference.
    let score = length / size + 1.2 * ratio;
    // Edges along the drawing axes give readable, axis-parallel dimensions.
    if (Math.abs(d[0]) < ANGLE_TOL || Math.abs(d[1]) < ANGLE_TOL) score += 0.25;
    // Tie-break: prefer edges at the bottom / left of the drawing.
    const mid: Vec2 = [(e.a[0] + e.b[0]) / 2, (e.a[1] + e.b[1]) / 2];
    score -= 0.001 * ((mid[1] - minY) / size + 0.5 * ((mid[0] - minX) / size));
    candidates.push({ a: e.a, b: e.b, length, parallelBends, score });
  }
  candidates.sort((x, y) => y.score - x.score);
  // Drop near-duplicates (same line) so that cycling gives real alternatives.
  const out: RefEdge[] = [];
  for (const c of candidates) {
    const d = unit(sub(c.b, c.a));
    const dup = out.some((o) => Math.abs(cross(unit(sub(o.b, o.a)), d)) < ANGLE_TOL && Math.abs(cross(d, sub(o.a, c.a))) < tol * 10);
    if (!dup) out.push(c);
  }
  return out;
}


interface OutEdge extends Edge {
  /** Outward normal (material lies on the other side). */
  out: Vec2;
}

function outerEdges(outline: MultiPolygon): OutEdge[] {
  const res: OutEdge[] = [];
  for (const poly of outline) {
    const ring = poly[0] as Vec2[];
    let area = 0;
    for (let i = 0; i < ring.length - 1; i++) area += cross(ring[i], ring[i + 1]);
    const ccw = area > 0;
    for (const e of straightEdges([[ring]] as MultiPolygon)) {
      const d = unit(sub(e.b, e.a));
      // For a CCW ring the material is on the left, so outward is to the right.
      const out: Vec2 = ccw ? [d[1], -d[0]] : [-d[1], d[0]];
      res.push({ ...e, out });
    }
  }
  return res;
}

function allSegments(outline: MultiPolygon): Edge[] {
  const segs: Edge[] = [];
  for (const poly of outline)
    for (const ring of poly) {
      const r = ring as Vec2[];
      for (let i = 0; i < r.length - 1; i++) segs.push({ a: r[i], b: r[i + 1] });
    }
  return segs;
}

function distToSeg(p: Vec2, s: Edge): number {
  const e = sub(s.b, s.a);
  const l2 = dot(e, e);
  const tt = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, dot(sub(p, s.a), e) / l2));
  return len(sub(p, [s.a[0] + e[0] * tt, s.a[1] + e[1] * tt]));
}

/** Does the ray p + s*dir (s > eps) hit any segment? */
function rayHits(p: Vec2, dir: Vec2, segs: Edge[], eps: number): boolean {
  for (const s of segs) {
    const e = sub(s.b, s.a);
    const den = cross(dir, e);
    if (Math.abs(den) < 1e-12) continue;
    const w = sub(s.a, p);
    const tRay = cross(w, e) / den;
    const u = cross(w, dir) / den;
    if (tRay > eps && u >= -1e-9 && u <= 1 + 1e-9) return true;
  }
  return false;
}

function bendLine(b: Bend): { line: Edge; d: Vec2; t0: number; t1: number } | null {
  let best: Edge | null = null;
  let bestLen = 0;
  for (const s of b.segments) {
    const l = len(sub(s.end, s.start));
    if (l > bestLen) {
      bestLen = l;
      best = { a: s.start, b: s.end };
    }
  }
  if (!best) return null;
  const d = unit(sub(best.b, best.a));
  let t0 = Infinity, t1 = -Infinity;
  for (const s of b.segments)
    for (const p of [s.start, s.end]) {
      const tt = dot(sub(p, best.a), d);
      t0 = Math.min(t0, tt);
      t1 = Math.max(t1, tt);
    }
  return { line: best, d, t0, t1 };
}

/** Typical back-gauge travel; stops further away are possible but penalised. */
const GAUGE_RANGE = 600;
/** Shorter straight pieces (arc facets, notch flanks) are no stop. */
const MIN_STOP = 5;
/** Two gauge fingers need some edge length. */
const FINGER_LEN = 30;

function stopCandidates(
  geo: NonNullable<ReturnType<typeof bendLine>>,
  edges: OutEdge[],
  segs: Edge[],
  earlier: { id: string; geo: NonNullable<ReturnType<typeof bendLine>> }[],
  size: number,
): StopCandidate[] {
  const { line, d, t0, t1 } = geo;
  const nrm: Vec2 = [-d[1], d[0]];
  const bendLen = Math.max(t1 - t0, 1e-6);
  const tol = Math.max(1e-3, size * 1e-6);
  const out: StopCandidate[] = [];
  for (const e of edges) {
    const ed = unit(sub(e.b, e.a));
    if (Math.abs(cross(ed, d)) > ANGLE_TOL) continue;
    const s = dot(sub(e.a, line.a), nrm);
    if (Math.abs(s) < tol) continue; // the bend line itself lies on the edge
    const n: Vec2 = s > 0 ? nrm : [-nrm[0], -nrm[1]];
    if (dot(e.out, n) < 0.99) continue; // must face away from the bend
    const distance = Math.abs(s);
    // Reachable for a gauge finger: free behind at least one point of the edge.
    const ea = dot(sub(e.a, line.a), d);
    const eb = dot(sub(e.b, line.a), d);
    const lo = Math.min(ea, eb);
    const hi = Math.max(ea, eb);
    let free = false;
    for (const f of [0.5, 0.25, 0.75, 0.1, 0.9]) {
      const tt = lo + (hi - lo) * f;
      const p: Vec2 = [line.a[0] + d[0] * tt + n[0] * distance, line.a[1] + d[1] * tt + n[1] * distance];
      if (!rayHits(p, n, segs, tol * 10)) {
        free = true;
        break;
      }
    }
    if (!free) continue;
    // Not on a flange that an earlier bend has already folded up.
    const blocked = earlier.some((o) => {
      if (Math.abs(cross(o.geo.d, d)) > ANGLE_TOL) return false;
      const so = dot(sub(o.geo.line.a, line.a), n);
      if (!(so > tol && so < distance - tol)) return false;
      const oa = dot(sub(o.geo.line.a, line.a), d) + o.geo.t0 * dot(o.geo.d, d);
      const ob = dot(sub(o.geo.line.a, line.a), d) + o.geo.t1 * dot(o.geo.d, d);
      return Math.max(oa, ob) > lo + tol && Math.min(oa, ob) < hi - tol;
    });
    if (blocked) continue;
    const length = hi - lo;
    if (length < MIN_STOP) continue;
    const overlap = Math.max(0, Math.min(hi, t1) - Math.max(lo, t0));
    let score = 0;
    score += Math.min(length, FINGER_LEN) / FINGER_LEN; // room for two fingers
    score += 0.6 * Math.min(1, overlap / Math.min(bendLen, length)); // lateral support
    score -= 0.8 * (distance / size); // short gauge travel
    if (distance > GAUGE_RANGE) score -= 1;
    out.push({ edge: { a: e.a, b: e.b }, distance, n, length, score, viaBend: null });
  }
  // The outside of a flange bent earlier is a stop as well (nearest one per side).
  for (const sign of [1, -1]) {
    let best: (typeof earlier)[number] | null = null;
    let bestS = Infinity;
    for (const o of earlier) {
      if (Math.abs(cross(o.geo.d, d)) > ANGLE_TOL) continue;
      const so = dot(sub(o.geo.line.a, line.a), nrm) * sign;
      if (so > tol && so < bestS) {
        bestS = so;
        best = o;
      }
    }
    if (!best) continue;
    const n: Vec2 = [nrm[0] * sign, nrm[1] * sign];
    const od = dot(best.geo.d, d);
    const oa = dot(sub(best.geo.line.a, line.a), d) + best.geo.t0 * od;
    const ob = dot(sub(best.geo.line.a, line.a), d) + best.geo.t1 * od;
    const lo = Math.min(oa, ob);
    const hi = Math.max(oa, ob);
    const length = hi - lo;
    if (length < MIN_STOP) continue;
    const overlap = Math.max(0, Math.min(hi, t1) - Math.max(lo, t0));
    const p0: Vec2 = [line.a[0] + d[0] * lo + n[0] * bestS, line.a[1] + d[1] * lo + n[1] * bestS];
    const p1: Vec2 = [line.a[0] + d[0] * hi + n[0] * bestS, line.a[1] + d[1] * hi + n[1] * bestS];
    let score = Math.min(length, FINGER_LEN) / FINGER_LEN + 0.6 * Math.min(1, overlap / Math.min(bendLen, length)) - 0.8 * (bestS / size);
    score -= 0.35; // a bent flange is a less precise stop than a cut edge
    out.push({ edge: { a: p0, b: p1 }, distance: bestS, n, length, score, viaBend: best.id });
  }
  return out.sort((x, y) => y.score - x.score);
}

export function autoDimension(outline: MultiPolygon, bends: Bend[], choices: Map<string, number> = new Map()): AutoDims | null {
  const pts = allPoints(outline);
  if (pts.length < 3) return null;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const [x, y] of pts) {
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  const size = Math.max(maxX - minX, maxY - minY, 1e-6);
  const edges = outerEdges(outline);
  const segs = allSegments(outline);

  const geos = new Map(bends.map((b) => [b.id, bendLine(b)] as const));
  const gauges: GaugeDim[] = [];
  const unresolved: string[] = [];
  for (const b of bends) {
    const geo = geos.get(b.id);
    if (!geo) continue;
    // Bends earlier in the sequence are already folded when this one is gauged.
    const earlier = b.sequence == null ? [] : bends
      .filter((o) => o.sequence != null && o.sequence < b.sequence! && o.id !== b.id)
      .map((o) => ({ id: o.id, geo: geos.get(o.id)! }))
      .filter((o) => o.geo);
    const cands = stopCandidates(geo, edges, segs, earlier, size);
    if (!cands.length) {
      unresolved.push(b.id);
      continue;
    }
    const choice = (choices.get(b.id) ?? 0) % cands.length;
    // Collinear bends gauged against the same edge share one dimension.
    const stop = cands[choice];
    const twin = gauges.find(
      (g) =>
        Math.abs(cross(g.d, geo.d)) < ANGLE_TOL &&
        Math.abs(dot(sub(geo.line.a, g.line.a), [-g.d[1], g.d[0]])) < SAME_POS &&
        Math.abs(g.stop.distance - stop.distance) < SAME_POS &&
        dot(g.stop.n, stop.n) > 0.99 &&
        g.stop.viaBend === stop.viaBend,
    );
    if (twin) twin.bendIds.push(b.id);
    else gauges.push({ bendIds: [b.id], line: geo.line, d: geo.d, stop, candidates: cands, choice });
  }

  // Oblique bends: x/y coordinates of both ends, where they end on the outline,
  // measured along the blank frame from its nearer outer side.
  const overall = overallDims(outline, bends, pts);
  const ends: LinearDim[] = [];
  const stillOpen: string[] = [];
  const onOutline = 3.5; // mm: bend ends usually sit in a small relief step next to the edge
  for (const id of unresolved) {
    const geo = geos.get(id)!;
    const endpoints: Vec2[] = [
      [geo.line.a[0] + geo.d[0] * geo.t0, geo.line.a[1] + geo.d[1] * geo.t0],
      [geo.line.a[0] + geo.d[0] * geo.t1, geo.line.a[1] + geo.d[1] * geo.t1],
    ];
    const oVals = (ax: Vec2) => pts.map((p) => dot(p, ax));
    let any = false;
    for (const p of endpoints) {
      // Only ends on a real straight outer edge; ends in a relief or inside the
      // part (at another bend) are defined by that feature.
      const edge = edges.find((e) => len(sub(e.b, e.a)) >= MIN_STOP && distToSeg(p, e) <= onOutline);
      if (!edge) continue;
      any = true;
      // Coordinate along that edge, in the blank frame.
      const ed = unit(sub(edge.b, edge.a));
      const frame = overall.reduce((m, o) => (Math.abs(dot(o.axis, ed)) > Math.abs(dot(m.axis, ed)) ? o : m));
      const axis = frame.axis;
      const other = overall.find((o) => o !== frame)!.axis;
      const aMin = dot(frame.p1, axis);
      const aMax = dot(frame.p2, axis);
      const ov = oVals(other);
      const oMin = Math.min(...ov);
      const oMax = Math.max(...ov);
      const pa = dot(p, axis);
      const fromMin = pa - aMin <= aMax - pa;
      const ref = fromMin ? frame.p1 : frame.p2;
      const value = fromMin ? pa - aMin : aMax - pa;
      // Dimension on the outer side the end is nearest to.
      const po = dot(p, other);
      const sideDir: Vec2 = po - oMin < oMax - po ? [-other[0], -other[1]] : other;
      const sideBase = Math.max(...pts.map((q) => dot(q, sideDir)));
      const dup = ends.find((x) => Math.abs(x.value - value) < SAME_POS && dot(x.side, sideDir) > 0.99 && x.p1 === ref);
      if (dup) {
        if (!dup.bendIds.includes(id)) dup.bendIds.push(id);
        continue;
      }
      ends.push({ kind: "end", p1: ref, p2: p, axis, side: sideDir, sideBase, value, level: 0, bendIds: [id] });
    }
    if (!any) stillOpen.push(id);
  }
  // Stack per side, short ones closest to the part; the overall size goes outermost.
  const sides: Vec2[] = [];
  for (const d of [...ends, ...overall]) if (!sides.some((sd) => dot(sd, d.side) > 0.99)) sides.push(d.side);
  for (const sd of sides) {
    const list = ends.filter((e) => dot(e.side, sd) > 0.99).sort((a, b) => a.value - b.value);
    list.forEach((e, i) => (e.level = i));
    for (const o of overall) if (dot(o.side, sd) > 0.99) o.level = list.length;
  }

  return { gauges, ends, overall, unresolved: stillOpen };
}

/** Overall length and width of the blank, along its best straight outer edge. */
function overallDims(outline: MultiPolygon, bends: Bend[], pts: Vec2[]): LinearDim[] {
  // Frame: drawing axes or the best straight edge, whichever gives the smaller blank.
  const ref = findReferenceEdges(outline, bends)[0];
  const area = (u: Vec2) => {
    const v: Vec2 = [-u[1], u[0]];
    const us = pts.map((p) => dot(p, u));
    const vs = pts.map((p) => dot(p, v));
    return (Math.max(...us) - Math.min(...us)) * (Math.max(...vs) - Math.min(...vs));
  };
  let eu: Vec2 = [1, 0];
  if (ref) {
    const re = unit(sub(ref.b, ref.a));
    if (area(re) < area(eu) * 0.995) eu = re;
  }
  const ev: Vec2 = [-eu[1], eu[0]];
  const res: LinearDim[] = [];
  for (const [axis, sideDir] of [[eu, [-ev[0], -ev[1]]], [ev, [-eu[0], -eu[1]]]] as [Vec2, Vec2][]) {
    // Dimension line on the "low" side perpendicular to the axis.
    let pMin = pts[0], pMax = pts[0];
    for (const p of pts) {
      if (dot(p, axis) < dot(pMin, axis)) pMin = p;
      if (dot(p, axis) > dot(pMax, axis)) pMax = p;
    }
    const sideBase = Math.max(...pts.map((p) => dot(p, sideDir)));
    res.push({ kind: "overall", p1: pMin, p2: pMax, axis, side: sideDir, sideBase, value: dot(pMax, axis) - dot(pMin, axis), level: 0, bendIds: [] });
  }
  return res;
}
