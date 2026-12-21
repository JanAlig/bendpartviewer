// Bendpart data model and parser.

import { child, children, find, parseXml, walk, type XmlNode } from "./xml.ts";

export type Vec2 = [number, number];

export interface Surface {
  id: string;
  /** Outer loop, arcs discretised, not closed (last point != first point). */
  outer: Vec2[];
  /** Cut-outs, same format as outer. */
  inners: Vec2[][];
}

export interface BendSegment {
  start: Vec2;
  end: Vec2;
  left: string | null;
  right: string | null;
}

export interface Bend {
  id: string;
  /** Signed geometric bend angle in degrees (deviation from flat). */
  angle: number;
  /** Inner bend radius in mm. */
  radius: number;
  /** Bend deduction in mm, if the file provides one. */
  deduction: number | null;
  segments: BendSegment[];
  /** Angles of the bend process steps, sorted by process order. */
  processAngles: number[];
  operations: string[];
  hemming: boolean;
  upperTool: string | null;
  lowerTool: string | null;
  isDefaultTools: boolean;
  /** Position in the bend sequence (1-based), null if unknown. */
  sequence: number | null;
}

/** One back-gauge finger in use for a process. */
export interface GaugeFinger {
  /** Finger number (1, 2, …) from the axis names XB1/RB1/ZB1. */
  index: number;
  /** Contact point in flat-pattern coordinates (centre of the stop edge). */
  point: Vec2;
  /** Finger position along the stop edge, 0..1. */
  rel: number | null;
  /** Which end of the stop edge `rel` is counted from (file's ReferencePointIndex). */
  refIndex: number | null;
  /** Machine axes: X = depth from the die centre, R = height, Z = position along the bed. */
  x: number | null;
  r: number | null;
  z: number | null;
}

/** One tool segment placed in a station (left to right). */
export interface StationSegment {
  length: number;
  /**
   * Horn segment: `length` is the length at the tip; the body above
   * `hornHeight` is shorter by |hornLength| on the horn's side (negative = left).
   */
  hornLength: number;
  hornHeight: number;
  /** Tool cabinet the segment comes from (e.g. "Manual", "MTC-Auto"), if given. */
  cabinet: string | null;
}

/** Upper or lower half of a station: where it sits on the bed and what it is made of. */
export interface StationSide {
  left: number;
  length: number;
  tool: string | null;
  segments: StationSegment[];
}

/** Tool station on the press bed (upper and lower tool at the same place). */
export interface ToolStation {
  id: string;
  /** Index of the tool setup the station belongs to. */
  setup: number;
  /** Lower station position (upper: see `upperSide`). */
  left: number;
  length: number;
  upperSide: StationSide;
  lowerSide: StationSide;
  extensionSide: StationSide | null;
  upper: string | null;
  lower: string | null;
  upperSegments: number[];
  lowerSegments: number[];
  extension: string | null;
}

/** One bend process (a bend can need several, e.g. hem pre-bend + close). */
export interface ProcessStep {
  order: number;
  bendId: string;
  /** Process angle as given in the file (inside angle; null for a hem close). */
  angle: number | null;
  operation: string;
  /** Part orientation relative to the design: none, Flip, Spin or Roll. */
  handling: string | null;
  upperTool: string | null;
  lowerTool: string | null;
  stationId: string | null;
  fingers: GaugeFinger[];
}

export interface Part {
  name: string;
  material: string | null;
  thickness: number;
  machine: string | null;
  defaultUpperTool: string | null;
  defaultLowerTool: string | null;
  version: string | null;
  surfaces: Surface[];
  bends: Bend[];
  /** Bend program in process order (empty if the file has none). */
  steps: ProcessStep[];
  stations: ToolStation[];
  /** Bed length in mm, from the machine name (e.g. "150x3100"), if known. */
  bedLength: number | null;
}

const BULGE_SEGMENTS = 48;

function parseVec(value: string | undefined): Vec2 | null {
  if (!value) return null;
  const parts = value.trim().split(/\s+/).map(Number);
  if (parts.length < 2 || !Number.isFinite(parts[0]) || !Number.isFinite(parts[1])) return null;
  return [parts[0], parts[1]];
}

function num(value: string | undefined): number | null {
  if (value === undefined || value === "") return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

function nameFromUri(uri: string | undefined): string | null {
  if (!uri) return null;
  const last = uri.split("/").pop() ?? "";
  return last.split("#")[0] || null;
}

/**
 * Points of a circular arc from p0 to p1 with a DXF-style bulge
 * (bulge = tan(theta / 4), stored on the start vertex). Excludes p0, includes p1.
 */
export function arcPoints(p0: Vec2, p1: Vec2, bulge: number, segments = BULGE_SEGMENTS): Vec2[] {
  const [x0, y0] = p0;
  const [x1, y1] = p1;
  const theta = 4 * Math.atan(bulge);
  const cdx = x1 - x0;
  const cdy = y1 - y0;
  const c = Math.hypot(cdx, cdy);
  if (c < 1e-9 || Math.abs(bulge) < 1e-9) return [p1];
  const sinHalf = Math.sin(theta / 2);
  if (Math.abs(sinHalf) < 1e-12) return [p1];
  const r = Math.abs(c / (2 * sinHalf));
  const mx = (x0 + x1) / 2;
  const my = (y0 + y1) / 2;
  let nx = -cdy / c;
  let ny = cdx / c;
  // Centre offset along the chord normal; sign depends on sweep size and direction.
  const h = Math.sqrt(Math.max(r * r - (c * c) / 4, 0));
  const sideSign = (bulge > 0 ? 1 : -1) * (Math.abs(theta) > Math.PI ? -1 : 1);
  nx *= sideSign;
  ny *= sideSign;
  const cx = mx + nx * h;
  const cy = my + ny * h;
  const a0 = Math.atan2(y0 - cy, x0 - cx);
  const n = Math.max(6, Math.ceil((segments * Math.abs(theta)) / Math.PI));
  const pts: Vec2[] = [];
  for (let i = 1; i <= n; i++) {
    const a = a0 + (theta * i) / n;
    pts.push([cx + r * Math.cos(a), cy + r * Math.sin(a)]);
  }
  pts[pts.length - 1] = [x1, y1];
  return pts;
}

function same(a: Vec2, b: Vec2, eps = 1e-9): boolean {
  return Math.abs(a[0] - b[0]) <= eps && Math.abs(a[1] - b[1]) <= eps;
}

export function loopFromVertices(vertexNodes: XmlNode[]): Vec2[] {
  const verts: { p: Vec2; bulge: number }[] = [];
  for (const v of vertexNodes) {
    const p = parseVec(v.attrs.Location);
    if (!p) continue;
    verts.push({ p, bulge: num(v.attrs.Bulge) ?? 0 });
  }
  if (verts.length === 0) return [];
  const out: Vec2[] = [verts[0].p];
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i];
    const b = verts[(i + 1) % verts.length];
    if (same(a.p, b.p)) continue;
    if (Math.abs(a.bulge) < 1e-9) out.push(b.p);
    else out.push(...arcPoints(a.p, b.p, a.bulge));
  }
  // Drop the closing duplicate(s) and consecutive duplicates.
  const cleaned: Vec2[] = [];
  for (const p of out) {
    if (cleaned.length && same(cleaned[cleaned.length - 1], p, 1e-7)) continue;
    cleaned.push(p);
  }
  while (cleaned.length > 1 && same(cleaned[0], cleaned[cleaned.length - 1], 1e-7)) cleaned.pop();
  return cleaned;
}

export function parseBendpart(xmlText: string, name = "Bendpart"): Part {
  const doc = parseXml(xmlText);
  const root = find(doc, "BendPart") ?? doc.children[0];
  if (!root) throw new Error("Leere Datei / empty file");

  // ---------- metadata ----------
  const props = (root.attrs.Properties ?? "").split("|");
  let material = nameFromUri(child(root, "Material")?.attrs.uri);
  if (!material && props[2]) material = props[2];
  let thickness = num(root.attrs.Thickness);
  if (thickness === null && props[3]) thickness = num(props[3]);
  if (thickness === null) {
    for (const n of walk(root)) {
      const t = num(n.attrs.Thickness);
      if (t !== null) {
        thickness = t;
        break;
      }
    }
  }
  if (thickness === null || thickness <= 0) throw new Error("Keine Materialdicke gefunden / no sheet thickness found");

  const machine = nameFromUri(child(root, "BendingMachine")?.attrs.uri) ?? (props[5] || null);
  const defaults = child(root, "DefaultToolsSettings");
  const defaultUpperTool = nameFromUri(child(defaults, "UpperTool")?.attrs.uri ?? find(root, "UpperTool")?.attrs.uri);
  const defaultLowerTool = nameFromUri(child(defaults, "LowerTool")?.attrs.uri ?? find(root, "LowerTool")?.attrs.uri);

  // ---------- tools by box:id ----------
  const upperById = new Map<string, string>();
  const lowerById = new Map<string, string>();
  const extById = new Map<string, string>();
  for (const n of walk(root)) {
    const uri = n.attrs.uri;
    const id = n.attrs.id;
    if (!uri || !id) continue;
    const toolName = nameFromUri(uri);
    if (!toolName) continue;
    if (uri.includes("/UpperTools/")) upperById.set(id, toolName);
    else if (uri.includes("/LowerTools/")) lowerById.set(id, toolName);
    else if (uri.includes("ToolExtensions/")) extById.set(id, toolName);
  }
  const toolName = (node: XmlNode | null, map: Map<string, string>): string | null => {
    if (!node) return null;
    if (node.attrs.uri) return nameFromUri(node.attrs.uri);
    return node.attrs.ref ? map.get(node.attrs.ref) ?? null : null;
  };

  // ---------- tool setups (stations on the bed) ----------
  const stations: ToolStation[] = [];
  const cabinets = new Map<string, string>();
  for (const n of walk(root)) if (n.tag === "ToolCabinet" && n.attrs.uri && n.attrs.id) cabinets.set(n.attrs.id, nameFromUri(n.attrs.uri) ?? "");
  const cabinetOf = (seg: XmlNode): string | null => {
    const c = child(seg, "ToolCabinet");
    if (!c) return null;
    return c.attrs.uri ? nameFromUri(c.attrs.uri) : c.attrs.ref ? cabinets.get(c.attrs.ref) ?? null : null;
  };
  const side = (st: XmlNode | null, tool: string | null): StationSide => {
    const segments = (child(st, "Segments")?.children ?? []).map((g) => ({
      length: num(g.attrs.Length) ?? 0,
      hornLength: num(g.attrs.HornLength) ?? 0,
      hornHeight: num(g.attrs.HornHeight) ?? 0,
      cabinet: cabinetOf(g),
    }));
    const left = num(st?.attrs.LeftPosition) ?? 0;
    const length = num(st?.attrs.Length) ?? segments.reduce((a, b) => a + b.length, 0);
    return { left, length, tool, segments };
  };
  children(child(root, "ToolSetups") ?? find(root, "ToolSetups"), "ToolSetup").forEach((setup, si) => {
    for (const pair of children(child(setup, "ToolStationPairs"), "ToolStationPair")) {
      const up = child(pair, "UpperStation");
      const low = child(pair, "LowerStation");
      const ext = child(pair, "TopUpperToolExtensionStation");
      const upper = toolName(child(up, "Tool"), upperById);
      const lower = toolName(child(low, "Tool"), lowerById);
      const extension = toolName(child(ext, "ToolExtension"), extById);
      const upperSide = side(up, upper);
      const lowerSide = side(low ?? up, lower);
      stations.push({
        id: pair.attrs.id ?? pair.attrs.Id ?? String(stations.length),
        setup: si,
        left: lowerSide.left,
        length: lowerSide.length,
        upperSide,
        lowerSide,
        extensionSide: ext ? side(ext, extension) : null,
        upper,
        lower,
        upperSegments: upperSide.segments.map((g) => g.length),
        lowerSegments: lowerSide.segments.map((g) => g.length),
        extension,
      });
    }
  });

  // ---------- bend processes ----------
  interface ProcInfo {
    steps: { order: number; angle: number | null; op: string }[];
    upper: string | null;
    lower: string | null;
    hemming: boolean;
  }
  const procs = new Map<string, ProcInfo>();
  const steps: ProcessStep[] = [];
  for (const bp of children(child(root, "BendProcesses") ?? find(root, "BendProcesses"), "BendProcess")) {
    const bendId = bp.attrs.BendId;
    if (!bendId) continue;
    steps.push(parseStep(bp, bendId, upperById, lowerById));
    let info = procs.get(bendId);
    if (!info) {
      info = { steps: [], upper: null, lower: null, hemming: false };
      procs.set(bendId, info);
    }
    const op = (bp.attrs.BendOperation ?? "").trim();
    if (op.toLowerCase().includes("hemming")) info.hemming = true;
    info.steps.push({ order: num(bp.attrs.ProcessOrder) ?? 0, angle: num(bp.attrs.BendAngle), op });
    const upRef = child(bp, "UpperTool")?.attrs.ref;
    const lowRef = child(bp, "LowerTool")?.attrs.ref;
    if (upRef && upperById.has(upRef)) info.upper = upperById.get(upRef)!;
    if (lowRef && lowerById.has(lowRef)) info.lower = lowerById.get(lowRef)!;
  }
  steps.sort((a, b) => a.order - b.order);
  const orderedBendIds = [...procs.entries()]
    .map(([id, p]) => ({ id, order: Math.min(...p.steps.map((s) => s.order)) }))
    .sort((a, b) => a.order - b.order)
    .map((e) => e.id);

  // ---------- surface model ----------
  const surfaces: Surface[] = [];
  const bends: Bend[] = [];
  const models = children(child(root, "BendSurfaceModels") ?? find(root, "BendSurfaceModels"), "BendSurfaceModel");

  for (const model of models) {
    for (const s of children(child(model, "BendSurfaces"), "BendSurface")) {
      const id = s.attrs.id ?? `S${surfaces.length + 1}`;
      const outer = loopFromVertices(children(child(child(s, "OuterContour"), "Vertices"), "Vertex"));
      if (outer.length < 3) continue;
      const inners: Vec2[][] = [];
      for (const ic of child(s, "InnerContours")?.children ?? []) {
        const loop = loopFromVertices(children(child(ic, "Vertices"), "Vertex"));
        if (loop.length >= 3) inners.push(loop);
      }
      surfaces.push({ id, outer, inners });
    }

    for (const bl of children(child(model, "BendLines"), "BendSurfaceBendLine")) {
      const id = bl.attrs.BendId ?? `B${bends.length + 1}`;
      const angle = num(bl.attrs.BendAngle) ?? 0;
      const segments: BendSegment[] = [];
      for (const l of children(child(bl, "Lines"), "BendSurfaceLine")) {
        const start = parseVec(l.attrs.Start);
        const end = parseVec(l.attrs.End);
        if (!start || !end) continue;
        segments.push({
          start,
          end,
          left: child(l, "LeftSurface")?.attrs.ref ?? null,
          right: child(l, "RightSurface")?.attrs.ref ?? null,
        });
      }
      const proc = procs.get(id);
      const steps = proc ? [...proc.steps].sort((a, b) => a.order - b.order) : [];
      const processAngles = steps.map((s) => s.angle).filter((a): a is number => a !== null);
      const hemming = (proc?.hemming ?? false) || Math.abs(angle) >= 179.5;
      if (proc?.hemming && steps.length > processAngles.length) processAngles.push(180);
      const upperTool = proc?.upper ?? defaultUpperTool;
      const lowerTool = proc?.lower ?? defaultLowerTool;
      const seqIndex = orderedBendIds.indexOf(id);
      bends.push({
        id,
        angle,
        radius: num(bl.attrs.BendRadius) ?? 0,
        deduction: num(bl.attrs.BendDeduction),
        segments,
        processAngles,
        operations: steps.map((s) => s.op).filter(Boolean),
        hemming,
        upperTool,
        lowerTool,
        isDefaultTools: upperTool === defaultUpperTool && lowerTool === defaultLowerTool,
        sequence: seqIndex >= 0 ? seqIndex + 1 : null,
      });
    }
  }

  if (surfaces.length === 0) throw new Error("Keine Geometrie (BendSurfaceModel) gefunden / no geometry found");

  return {
    name,
    material,
    thickness,
    machine,
    defaultUpperTool,
    defaultLowerTool,
    version: root.attrs.Version ?? null,
    surfaces,
    bends,
    steps,
    stations,
    bedLength: bedFromMachine(machine),
  };
}

function bedFromMachine(machine: string | null): number | null {
  const m = machine?.match(/\d+\s*x\s*(\d{3,5})/i);
  return m ? Number(m[1]) : null;
}

function parseStep(bp: XmlNode, bendId: string, upperById: Map<string, string>, lowerById: Map<string, string>): ProcessStep {
  const axes = new Map<string, number>();
  for (const a of child(bp, "AxisPositions")?.children ?? []) {
    const v = num(a.attrs.RawValue);
    if (a.attrs.AxisName && v !== null) axes.set(a.attrs.AxisName, v);
  }
  const fingers: GaugeFinger[] = [];
  for (const c of walk(bp)) {
    if (c.tag !== "BackStopConfig" || c.attrs.IsParked === "True") continue;
    const index = Number((c.attrs.IndexedAxis ?? "").replace(/\D/g, "")) || fingers.length + 1;
    const point = parseVec(c.attrs.EdgeCenterPoint);
    if (!point) continue;
    fingers.push({
      index,
      point,
      rel: num(c.attrs.EdgeRelativePosition),
      refIndex: num(c.attrs.ReferencePointIndex),
      x: axes.get(`XB${index}`) ?? null,
      r: axes.get(`RB${index}`) ?? null,
      z: axes.get(`ZB${index}`) ?? null,
    });
  }
  const ref = (tag: string) => child(bp, tag)?.attrs.ref ?? null;
  const upRef = ref("UpperTool");
  const lowRef = ref("LowerTool");
  return {
    order: num(bp.attrs.ProcessOrder) ?? 0,
    bendId,
    angle: num(bp.attrs.BendAngle),
    operation: (bp.attrs.BendOperation ?? "").trim(),
    handling: bp.attrs.SheetHandling?.trim() || null,
    upperTool: upRef ? upperById.get(upRef) ?? null : null,
    lowerTool: lowRef ? lowerById.get(lowRef) ?? null : null,
    stationId: ref("ToolStationPair"),
    fingers,
  };
}
