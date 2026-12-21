// Bend program for the press brake operator, built from the BendProcesses of
// the .bendpart file: order, tools, back-gauge positions and the part's pose
// at the machine for every step.
//
// Machine frame (mm): x along the bed (same origin as the Z axes of the back
// gauge and the tool stations), y up (0 = top of the die), z towards the
// operator. The bend line lies on x, the back gauge is at z = -X.

import type { BendLink, FoldModel, Progress } from "./fold.ts";
import { apply, compose, rotationAbout, translation, type Rigid, type Vec3 } from "./geom.ts";
import type { Bend, GaugeFinger, Part, ProcessStep, ToolStation, Vec2 } from "./model.ts";
import { dieFor, type DieOpening, type ToolLibrary } from "./tools.ts";

/**
 * Share of a step's progress `q` in which the punch only comes down onto the
 * sheet; the bend itself happens in the rest, while the punch pushes the sheet
 * into the die.
 */
export const APPROACH = 0.3;
/** Punch opening above the sheet when the part is put in (mm). */
export const PUNCH_LIFT = 70;

/** Bend share of the step progress `q` (0 until the punch touches the sheet). */
export const bendShare = (q: number) => Math.min(1, Math.max(0, (q - APPROACH) / (1 - APPROACH)));

export interface MachineFinger extends GaugeFinger {
  /** Finger tip in machine coordinates. */
  pos: Vec3;
  /** Contact point in flat-pattern coordinates (finger position on the stop edge). */
  flat: Vec2;
  /** False if the file's contact point does not lie on this part's geometry. */
  valid: boolean;
}

export interface Handling {
  /** Turned over (top face down compared to the previous step). */
  flip: boolean;
  /** Rotation in the sheet plane, degrees, counter-clockwise seen from above (-180..180]. */
  turn: number;
}

export interface ProgramStep {
  index: number;
  step: ProcessStep;
  bend: Bend;
  link: BendLink | null;
  /** Deviation from flat after this step, degrees (unsigned). */
  angle: number;
  /** Progress of this bend before / after the step. */
  from: number;
  to: number;
  /**
   * Progress of all bends at step progress `q`: 0..APPROACH the punch comes
   * down (part unchanged), then the bend goes from `from` to `to`.
   */
  progressAt(q: number): Progress;
  /** Height of the punch tip (machine y) at `q`; null for flattening (hem close). */
  punchAt(q: number): number | null;
  /** Die opening, from the die name (null for flat / hemming dies). */
  die: DieOpening | null;
  /** Part 3D coordinates -> machine coordinates, for this bend at `q`. */
  poseAt(q: number): Rigid;
  upperTool: string | null;
  lowerTool: string | null;
  station: ToolStation | null;
  fingers: MachineFinger[];
  /** What the operator does with the part before this step (null for the first step). */
  handling: Handling | null;
  /** Flat-pattern direction that points along the bed (+x) at the machine. */
  lateral: Vec2;
  /** Bend line in flat coordinates (longest segment). */
  line: [Vec2, Vec2];
  /** Extent of the bend along the bed (machine x), mm. */
  span: [number, number];
}

export interface Program {
  steps: ProgramStep[];
  stations: ToolStation[];
  bedLength: number | null;
}

const RAD = Math.PI / 180;

function invert(m: Rigid): Rigid {
  // Inverse of a rigid transform (transpose rotation).
  const r = m.r;
  const rt = [r[0], r[3], r[6], r[1], r[4], r[7], r[2], r[5], r[8]];
  const t = m.t;
  return {
    r: rt,
    t: [
      -(rt[0] * t[0] + rt[1] * t[1] + rt[2] * t[2]),
      -(rt[3] * t[0] + rt[4] * t[1] + rt[5] * t[2]),
      -(rt[6] * t[0] + rt[7] * t[1] + rt[8] * t[2]),
    ],
  };
}

const dot2 = (a: Vec2, b: Vec2) => a[0] * b[0] + a[1] * b[1];

/** Deviation from flat (degrees) that a process step bends to. */
function stepDeviation(s: ProcessStep, bend: Bend): number {
  const full = Math.abs(bend.angle);
  if (s.angle === null || /endbend|close/i.test(s.operation)) return full;
  return Math.min(Math.max(180 - s.angle, 0), Math.max(full, 180 - s.angle));
}

export function buildProgram(model: FoldModel, tools: ToolLibrary | null = null): Program | null {
  const part: Part = model.part;
  if (!part.steps.length) return null;
  const t = model.thickness;
  const bends = new Map(part.bends.map((b) => [b.id, b]));
  const stations = new Map(part.stations.map((s) => [s.id, s]));
  // One representative link per bend: in the spanning tree, longest segment.
  const linkOf = new Map<string, BendLink>();
  for (const l of model.links) {
    const cur = linkOf.get(l.bend.id);
    const len = Math.hypot(l.end[0] - l.start[0], l.end[1] - l.start[1]);
    const curLen = cur ? Math.hypot(cur.end[0] - cur.start[0], cur.end[1] - cur.start[1]) : -1;
    if (!cur || (l.inTree && !cur.inTree) || (l.inTree === cur.inTree && len > curLen)) linkOf.set(l.bend.id, l);
  }

  const state = new Map<string, number>();
  const steps: ProgramStep[] = [];

  for (const s of part.steps) {
    const bend = bends.get(s.bendId);
    if (!bend) continue;
    const link = linkOf.get(bend.id) ?? null;
    const full = Math.abs(bend.angle);
    const dev = stepDeviation(s, bend);
    const from = state.get(bend.id) ?? 0;
    const to = full > 1e-9 ? Math.min(dev / full, 1) : 1;
    const before = new Map(state);
    const progressAt = (q: number): Progress => {
      const qb = bendShare(q);
      return (l: BendLink) => (l.bend.id === bend.id ? from + (to - from) * qb : before.get(l.bend.id) ?? 0);
    };

    // Bend-local frame in flat coordinates (parent side of the link).
    const n: Vec2 = link ? link.n : [0, 1];
    const start: Vec2 = link ? link.start : bend.segments[0]?.start ?? [0, 0];
    const sigma = link ? link.sigma : Math.sign(bend.angle) || 1;
    const h = link ? link.h : 0;
    const a0: Vec2 = [start[0] - h * n[0], start[1] - h * n[1]];

    // Finger contact points that really lie on the part (some files carry
    // stop data from an older geometry revision).
    const valid = s.fingers.filter((f) => onPart(model, f.point));
    const station = s.stationId ? stations.get(s.stationId) ?? null : null;

    // The stop is at the back: on which side of the bend line is it?
    let backSide = 0;
    for (const f of valid) backSide += Math.sign(dot2([f.point[0] - start[0], f.point[1] - start[1]], n));
    if (backSide === 0) backSide = sideFromX(model, start, n, s.fingers) ?? shorterSide(model, start, n);
    const front: Vec3 = backSide > 0 ? [-n[0], -n[1], 0] : [n[0], n[1], 0];
    const up: Vec3 = [0, 0, sigma];
    const lat: Vec3 = [up[1] * front[2] - up[2] * front[1], up[2] * front[0] - up[0] * front[2], up[0] * front[1] - up[1] * front[0]];
    // Local (parent plate) -> machine axes, origin at a0.
    const m0: Rigid = compose({ r: [...lat, ...up, ...front], t: [0, 0, 0] }, translation(-a0[0], -a0[1], 0));
    const latFlat: Vec2 = [lat[0], lat[1]];
    const latOf = (p: Vec2) => dot2([p[0] - a0[0], p[1] - a0[1]], latFlat);
    const ends = bend.segments.flatMap((g) => [latOf(g.start), latOf(g.end)]);
    const bendMid = ends.length ? (Math.min(...ends) + Math.max(...ends)) / 2 : 0;

    // Finger positions on the stop edge and the part's place along the bed.
    // EdgeCenterPoint is the middle of the stop edge, `rel` the position on it;
    // which end `rel` counts from is resolved with the finger Z values.
    const placed = placeFingers(model, valid, latFlat, latOf, bendMid, station);
    let offset: number;
    if (placed) offset = placed.offset;
    else {
      const zs = s.fingers.map((f) => f.z).filter((z): z is number => z !== null);
      offset = (station ? station.left + station.length / 2 : zs.length ? (Math.min(...zs) + Math.max(...zs)) / 2 : 0) - bendMid;
    }
    const off = offset;
    const hemClose = /endbend/i.test(s.operation);
    // Hem close: the larger side lies flat, the flange is pressed onto it.
    const tiltShare = hemClose ? (shorterSide(model, start, n) > 0 ? 0 : 1) : 0.5;

    const lowerName = station?.lower ?? s.lowerTool ?? bend.lowerTool;
    const die = dieFor(lowerName, t, tools);
    // How deep the bend sits in the die: the flanges lie on the die shoulders
    // (+/- V/2 at y = 0) and the punch tip touches the inside of the bend.
    const sinkAt = (q: number): number => {
      const th = link ? link.theta * (from + (to - from) * bendShare(q)) : 0;
      if (!link || !die || hemClose || th <= 1e-6 || h <= 1e-9) return 0;
      const ri = Math.max((2 * h) / th - link.neutral, 0);
      const ro = ri + t;
      const a = th / 2;
      const half = die.v / 2;
      const c = ro * Math.sin(a) < half ? ro * Math.cos(a) - (half - ro * Math.sin(a)) * Math.tan(a) : Math.sqrt(Math.max(ro * ro - half * half, 0));
      return Math.max(ro - c, 0);
    };
    const punchAt = (q: number): number | null => {
      if (hemClose || !die) return null;
      const tip = t - sinkAt(q);
      if (q >= APPROACH) return tip;
      const k = q / APPROACH;
      return tip + PUNCH_LIFT * (1 - k * (2 - k));
    };

    const poseAt = (q: number): Rigid => {
      const tr = model.transformsAt(progressAt(q));
      const toLocal: Rigid = link ? invert(tr[link.parent]) : { r: [1, 0, 0, 0, 1, 0, 0, 0, 1], t: [0, 0, 0] };
      let m = compose(m0, toLocal);
      const th = link ? link.theta * (from + (to - from) * bendShare(q)) : 0;
      if (link && th > 1e-6 && h > 1e-9) {
        const neutralR = (2 * h) / th;
        const rho = Math.max(neutralR - link.neutral, 0) + t / 2;
        const axisLocal: Vec3 = [sigma * n[1], -sigma * n[0], 0];
        const ax: Vec3 = [
          lat[0] * axisLocal[0] + lat[1] * axisLocal[1] + lat[2] * axisLocal[2],
          up[0] * axisLocal[0] + up[1] * axisLocal[1] + up[2] * axisLocal[2],
          front[0] * axisLocal[0] + front[1] * axisLocal[1] + front[2] * axisLocal[2],
        ];
        // Both flanges rise by half the angle (air bending); the arc rests on the die.
        m = compose(rotationAbout([0, rho, 0], ax, -th * tiltShare), m);
        return compose(translation(off, t / 2 - sinkAt(q), 0), m);
      }
      // Flat at the bend: the middle of the bend zone over the die.
      const mid = apply(m0, start[0], start[1], 0);
      return compose(translation(off, t / 2, -mid[2]), m);
    };

    // Fingers in machine coordinates and on the flat pattern.
    const mfingers: MachineFinger[] = s.fingers.map((f) => {
      const flat = placed?.flat.get(f) ?? f.point;
      const x = f.z ?? off + latOf(flat);
      return { ...f, flat, pos: [x, f.r ?? 0, -(f.x ?? 0)] as Vec3, valid: valid.includes(f) };
    });

    // Handling: orientation of the plate about to be bent, at the end of the
    // previous step (taken out of the machine) and now (put back in).
    let handling: Handling | null = null;
    const prev = steps[steps.length - 1];
    if (prev && link) {
      const plate = model.transformsAt(progressAt(0))[link.parent];
      handling = handlingBetween(compose(prev.poseAt(1), plate).r, compose(poseAt(0), plate).r);
    }

    const st = station;
    steps.push({
      index: steps.length,
      step: s,
      bend,
      link,
      angle: dev,
      from,
      to,
      progressAt,
      poseAt,
      punchAt,
      die,
      upperTool: st?.upper ?? s.upperTool ?? bend.upperTool,
      lowerTool: st?.lower ?? s.lowerTool ?? bend.lowerTool,
      station: st,
      fingers: mfingers,
      handling,
      line: longest(bend),
      span: ends.length ? [off + Math.min(...ends), off + Math.max(...ends)] : [off, off],
      lateral: latFlat,
    });
    state.set(bend.id, to);
  }
  return { steps, stations: part.stations, bedLength: part.bedLength };
}

/**
 * Operator action between two part orientations (row-major 3x3, design -> machine):
 * optionally turn the part over towards you (about the bed axis), then rotate it flat.
 */
export function handlingBetween(prev: number[], cur: number[]): Handling {
  const mul = (a: number[], b: number[]) => {
    const r = new Array(9).fill(0);
    for (let i = 0; i < 3; i++) for (let j = 0; j < 3; j++) for (let k = 0; k < 3; k++) r[i * 3 + j] += a[i * 3 + k] * b[k * 3 + j];
    return r;
  };
  const tr = (a: number[]) => [a[0], a[3], a[6], a[1], a[4], a[7], a[2], a[5], a[8]];
  // Remove the tilt about the bed axis that the flanges have in the die.
  const untilt = (m: number[]) => {
    const phi = Math.abs(m[5]) > 1e-9 ? -Math.atan(m[8] / m[5]) : 0;
    const c = Math.cos(phi);
    const s = Math.sin(phi);
    return mul([1, 0, 0, 0, c, -s, 0, s, c], m);
  };
  prev = untilt(prev);
  cur = untilt(cur);
  const rel = mul(cur, tr(prev));
  // Design top normal (design z) in machine y: did it change sign?
  const flip = prev[5] * cur[5] < 0;
  const y = flip ? mul(rel, [1, 0, 0, 0, -1, 0, 0, 0, -1]) : rel;
  let turn = Math.atan2(y[2], y[0]) / RAD;
  // Snap to quarter turns (flanges tilt a little in the machine).
  const q = Math.round(turn / 90) * 90;
  turn = Math.abs(turn - q) < 12 ? q : Math.round(turn);
  if (turn <= -180) turn += 360;
  if (Object.is(turn, -0)) turn = 0;
  return { flip, turn };
}

function longest(b: Bend): [Vec2, Vec2] {
  let best: [Vec2, Vec2] = [b.segments[0]?.start ?? [0, 0], b.segments[0]?.end ?? [0, 0]];
  let bl = -1;
  for (const s of b.segments) {
    const l = Math.hypot(s.end[0] - s.start[0], s.end[1] - s.start[1]);
    if (l > bl) {
      bl = l;
      best = [s.start, s.end];
    }
  }
  return best;
}

function distSeg(p: Vec2, a: Vec2, b: Vec2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  const t = l2 < 1e-18 ? 0 : Math.max(0, Math.min(1, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return Math.hypot(p[0] - a[0] - t * dx, p[1] - a[1] - t * dy);
}

/** Does a stop contact point lie on the part outline or on a bend line? */
function onPart(model: FoldModel, p: Vec2): boolean {
  const tol = 1;
  for (const s of model.part.surfaces)
    for (let k = 0; k < s.outer.length; k++) if (distSeg(p, s.outer[k], s.outer[(k + 1) % s.outer.length]) < tol) return true;
  for (const b of model.part.bends) for (const g of b.segments) if (distSeg(p, g.start, g.end) < tol) return true;
  return false;
}

/** Length of the straight stop edge whose middle is `p`, parallel to `dir`. */
function stopEdgeLength(model: FoldModel, p: Vec2, dir: Vec2): number | null {
  const segs: [Vec2, Vec2][] = [];
  for (const s of model.part.surfaces) for (let k = 0; k < s.outer.length; k++) segs.push([s.outer[k], s.outer[(k + 1) % s.outer.length]]);
  for (const b of model.part.bends) for (const g of b.segments) segs.push([g.start, g.end]);
  const dl = Math.hypot(dir[0], dir[1]) || 1;
  const u: Vec2 = [dir[0] / dl, dir[1] / dl];
  const along = (q: Vec2) => (q[0] - p[0]) * u[0] + (q[1] - p[1]) * u[1];
  const off = (q: Vec2) => Math.abs((q[0] - p[0]) * u[1] - (q[1] - p[1]) * u[0]);
  // Exact: an edge whose middle is the point.
  let best: number | null = null;
  for (const [a, b] of segs) {
    const l = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (l < 1e-6 || off(a) > 0.02 || off(b) > 0.02) continue;
    if (Math.abs(along(a) + along(b)) < 0.1 && (best === null || l > best)) best = l;
  }
  if (best !== null) return best;
  // BySoft's edge can run on into a corner rounding: take the straight run on
  // the line through the point (collinear pieces joined) and assume the point
  // is its middle, i.e. the edge reaches as far on the other side.
  // Only the outline of the surface the point lies on: an edge does not run on
  // over a bend line into a neighbouring flange (that one stands up in 3D).
  const onLine = ([a, b]: [Vec2, Vec2]) => off(a) < 0.02 && off(b) < 0.02 && Math.hypot(b[0] - a[0], b[1] - a[1]) > 1e-6;
  const holds = ([a, b]: [Vec2, Vec2]) => onLine([a, b]) && Math.min(along(a), along(b)) <= 0.05 && Math.max(along(a), along(b)) >= -0.05;
  const own = model.part.surfaces
    .map((sf) => sf.outer.map((q, k) => [q, sf.outer[(k + 1) % sf.outer.length]] as [Vec2, Vec2]))
    .filter((edges) => edges.some(holds));
  const parts = (own.length ? own.flat() : segs)
    .filter(onLine)
    .map(([a, b]) => [Math.min(along(a), along(b)), Math.max(along(a), along(b))] as [number, number])
    .sort((x, y) => x[0] - y[0]);
  let lo = 0;
  let hi = 0;
  let found = false;
  for (const [s0, s1] of parts) {
    if (!found) {
      if (s0 <= 0.05 && s1 >= -0.05) {
        lo = s0;
        hi = s1;
        found = true;
      }
      continue;
    }
    if (s0 <= hi + 0.05) hi = Math.max(hi, s1);
  }
  if (!found) return null;
  // Extend backwards over pieces touching the start.
  for (const [s0, s1] of [...parts].reverse()) if (s1 >= lo - 0.05 && s0 < lo) lo = s0;
  return 2 * Math.max(-lo, hi);
}

interface Placement {
  offset: number;
  flat: Map<GaugeFinger, Vec2>;
}

function placeFingers(
  model: FoldModel,
  fingers: GaugeFinger[],
  latFlat: Vec2,
  latOf: (p: Vec2) => number,
  bendMid: number,
  station: ToolStation | null,
): Placement | null {
  const usable = fingers.filter((f) => f.z !== null);
  if (!usable.length) return null;
  const [f1, f2] = usable;
  if (
    f2 &&
    Math.hypot(f1.point[0] - f2.point[0], f1.point[1] - f2.point[1]) < 1e-6 &&
    f1.rel !== null &&
    f2.rel !== null &&
    Math.abs(f2.rel - f1.rel) > 1e-6
  ) {
    // Two fingers on one edge: the Z difference fixes length and direction.
    const k = (f2.z! - f1.z!) / (f2.rel - f1.rel);
    const flat = new Map<GaugeFinger, Vec2>();
    for (const f of usable) {
      const sh = f.rel !== null ? (f.rel - 0.5) * k : 0;
      flat.set(f, [f.point[0] + latFlat[0] * sh, f.point[1] + latFlat[1] * sh]);
    }
    return { offset: f1.z! - (f1.rel - 0.5) * k - latOf(f1.point), flat };
  }
  // Each finger: contact point = centre +/- (rel - 0.5) * edge length along the bed.
  const options = usable.map((f) => {
    const len = f.rel !== null ? stopEdgeLength(model, f.point, latFlat) : null;
    const shift = len !== null && f.rel !== null ? (f.rel - 0.5) * len : 0;
    return [1, -1].map((o) => {
      const flat: Vec2 = [f.point[0] + latFlat[0] * shift * o, f.point[1] + latFlat[1] * shift * o];
      return { f, flat, offset: f.z! - latOf(flat) };
    });
  });
  // All combinations; the fingers must agree on the offset, and the bend should
  // sit on its tool station.
  let best: { score: number; pick: (typeof options)[number] } | null = null;
  const combos = 1 << options.length;
  for (let mask = 0; mask < combos; mask++) {
    const pick = options.map((o, i) => o[(mask >> i) & 1]);
    const offs = pick.map((p) => p.offset);
    const spread = Math.max(...offs) - Math.min(...offs);
    const offset = offs.reduce((a, b) => a + b, 0) / offs.length;
    const centre = station ? Math.abs(offset + bendMid - (station.left + station.length / 2)) : 0;
    const score = spread * 10 + centre;
    if (!best || score < best.score - 1e-9) best = { score, pick };
  }
  const pick = best!.pick;
  return { offset: pick.reduce((a, p) => a + p.offset, 0) / pick.length, flat: new Map(pick.map((p) => [p.f, p.flat])) };
}

/** Without usable contact points: the side whose flange reach matches the gauge X best. */
function sideFromX(model: FoldModel, start: Vec2, n: Vec2, fingers: GaugeFinger[]): number | null {
  const x = fingers.find((f) => f.x !== null)?.x;
  if (x == null) return null;
  let pos = 0;
  let neg = 0;
  for (const s of model.part.surfaces)
    for (const p of s.outer) {
      const d = dot2([p[0] - start[0], p[1] - start[1]], n);
      pos = Math.max(pos, d);
      neg = Math.max(neg, -d);
    }
  return Math.abs(pos - x) <= Math.abs(neg - x) ? 1 : -1;
}

/** Without stop data: put the side with the shorter flange to the back. */
function shorterSide(model: FoldModel, start: Vec2, n: Vec2): number {
  let pos = 0;
  let neg = 0;
  for (const s of model.part.surfaces)
    for (const p of s.outer) {
      const d = dot2([p[0] - start[0], p[1] - start[1]], n);
      pos = Math.max(pos, d);
      neg = Math.max(neg, -d);
    }
  return pos <= neg ? 1 : -1;
}
