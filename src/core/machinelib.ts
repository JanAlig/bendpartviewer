// BySoft machine library: a BendingMachine .box (gzip'd XML) describes the
// press brake with 3D models (VrModel: points + indexed faces) of the ram
// (Beam), the lower part, the side frames (struts), the upper part and the
// back-gauge fingers, plus 2D contours (table, ram clamp) and contact points
// that tell how the parts sit on each other.
//
// Model coordinates (a, b, c): a = depth (+ towards the back), b = height,
// c = along the bed. The machine frame of BPV is x = c, y = b (shifted),
// z = -a (towards the operator).

import { loopFromVertices, type Vec2 } from "./model.ts";
import { child, children, parseXml, type XmlNode } from "./xml.ts";

export interface MeshDef {
  /** Vertex positions (a, b, c). */
  positions: Float32Array;
  /** Triangle indices. */
  index: Uint32Array;
  /** 0 = opaque, 0.5 = glass. */
  transparency: number;
  color: number | null;
  /** Shape marked red in the model (the stop face of a finger). */
  marked: boolean;
}

export interface PartDef {
  name: string;
  meshes: MeshDef[];
  contour: Vec2[];
  upperContact: Vec2 | null;
  lowerContact: Vec2 | null;
  depth: number | null;
  height: number | null;
  /** Extent of the meshes / contour. */
  min: [number, number, number];
  max: [number, number, number];
}

export interface BackStopRef {
  /** Offsets of the reference point in model coordinates (a, b, c). */
  a: number;
  b: number;
  c: number;
  stop: boolean;
}

export interface BackStopDef {
  model: PartDef;
  refs: BackStopRef[];
  axes: string[];
}

export interface MachineDef {
  name: string;
  width: number;
  cylinderOffset: number;
  sideFrameWidth: number;
  beam: PartDef | null;
  table: PartDef | null;
  upper: PartDef | null;
  lower: PartDef | null;
  left: PartDef | null;
  right: PartDef | null;
  backStops: BackStopDef[];
  /**
   * Parts kept in separate library files (box://System/... links): relative
   * path and a callback that fills the part in once the file is read.
   */
  external: { path: string; apply: (xml: string) => void }[];
}

const num = (v: string | undefined): number | null => {
  if (v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

const vec = (v: string | undefined): Vec2 | null => {
  if (!v) return null;
  const p = v.trim().split(/\s+/).map(Number);
  return p.length >= 2 && p.every(Number.isFinite) ? [p[0], p[1]] : null;
};

function meshesOf(vr: XmlNode | null): MeshDef[] {
  const out: MeshDef[] = [];
  let lastPoints: Float32Array | null = null;
  for (const shape of children(child(vr, "Shapes"), "VrShape")) {
    const pts = children(child(shape, "Points"), "Vertex3");
    let positions: Float32Array | null = null;
    if (pts.length) {
      positions = new Float32Array(pts.length * 3);
      pts.forEach((p, i) => {
        const v = (p.attrs.Location ?? "").trim().split(/\s+/).map(Number);
        positions![i * 3] = v[0] || 0;
        positions![i * 3 + 1] = v[1] || 0;
        positions![i * 3 + 2] = v[2] || 0;
      });
      lastPoints = positions;
    } else positions = lastPoints; // shape without points reuses the previous ones
    if (!positions) continue;
    const n = positions.length / 3;
    const idx: number[] = [];
    let poly: number[] = [];
    for (const tok of (shape.attrs.CoordinateIndex ?? "").trim().split(/\s+/)) {
      const k = Number(tok);
      if (!Number.isFinite(k)) continue;
      if (k < 0) {
        for (let i = 1; i + 1 < poly.length; i++) idx.push(poly[0], poly[i], poly[i + 1]);
        poly = [];
      } else if (k < n) poly.push(k);
    }
    for (let i = 1; i + 1 < poly.length; i++) idx.push(poly[0], poly[i], poly[i + 1]);
    if (!idx.length) continue;
    const tr = num(shape.attrs.Transparency) ?? 0;
    const dc = shape.attrs.DiffuseColor;
    out.push({
      positions,
      index: Uint32Array.from(idx),
      transparency: tr > 0 ? tr : 0,
      color: dc && dc !== "0" ? parseInt(dc, 16) : null,
      marked: (shape.attrs.SpecularColor ?? "").toLowerCase() === "ff0000",
    });
  }
  return out;
}

/** "box://System/BackStopModels/XPERT40-Z1#guid" -> "BackStopModels/XPERT40-Z1.box". */
export function libraryPath(uri: string): string | null {
  const m = /^box:\/\/System\/(.+?)(?:#.*)?$/.exec(uri);
  if (!m) return null;
  return `${m[1].split("/").map((p) => decodeURIComponent(p)).join("/")}.box`;
}

function refsOf(node: XmlNode | null): BackStopRef[] {
  return children(child(node, "ReferencePoints"), "BackStopReferencePoint").map((r) => ({
    a: num(r.attrs.OffsetX) ?? 0,
    b: num(r.attrs.OffsetY) ?? 0,
    c: num(r.attrs.OffsetZ) ?? 0,
    stop: r.attrs.Type === "Stop",
  }));
}

function partOf(node: XmlNode | null, byId: Map<string, XmlNode>): PartDef | null {
  if (!node) return null;
  if (node.attrs.ref && byId.has(node.attrs.ref)) node = byId.get(node.attrs.ref)!;
  let vr = child(node, "VrModel");
  if (vr?.attrs.ref && byId.has(vr.attrs.ref)) vr = byId.get(vr.attrs.ref)!;
  const meshes = meshesOf(vr);
  const contour = loopFromVertices(children(child(child(node, "Contour"), "Vertices"), "Vertex"));
  const min: [number, number, number] = [Infinity, Infinity, Infinity];
  const max: [number, number, number] = [-Infinity, -Infinity, -Infinity];
  for (const m of meshes)
    for (let i = 0; i < m.positions.length; i += 3)
      for (let k = 0; k < 3; k++) {
        min[k] = Math.min(min[k], m.positions[i + k]);
        max[k] = Math.max(max[k], m.positions[i + k]);
      }
  for (const [a, b] of contour) {
    min[0] = Math.min(min[0], a);
    max[0] = Math.max(max[0], a);
    min[1] = Math.min(min[1], b);
    max[1] = Math.max(max[1], b);
  }
  if (!meshes.length && !contour.length) return null;
  return {
    name: node.attrs.Name ?? "",
    meshes,
    contour,
    upperContact: vec(node.attrs.UpperContactPoint),
    lowerContact: vec(node.attrs.LowerContactPoint),
    depth: num(node.attrs.Depth),
    height: num(node.attrs.Height),
    min,
    max,
  };
}

/** Parses a BendingMachine .box document (already un-gzipped). */
export function parseMachineBox(xml: string): MachineDef | null {
  const root = parseXml(xml).children.find((c) => c.tag === "BendingMachine");
  if (!root) return null;
  const byId = new Map<string, XmlNode>();
  const stack = [root];
  while (stack.length) {
    const n = stack.pop()!;
    if (n.attrs.id) byId.set(n.attrs.id, n);
    for (const c of n.children) stack.push(c);
  }
  const a = root.attrs;
  const backStops: BackStopDef[] = [];
  const external: MachineDef["external"] = [];
  for (const bs of children(child(root, "BackStops"), "BackStop")) {
    let modelNode = child(bs, "Model");
    if (modelNode?.attrs.ref && byId.has(modelNode.attrs.ref)) modelNode = byId.get(modelNode.attrs.ref)!;
    const axes = children(child(bs, "Axes"), "LinearContinuousAxis").map((x) => x.attrs.AxisName ?? "");
    const model = partOf(modelNode, byId);
    if (model) {
      backStops.push({ model, refs: refsOf(modelNode), axes });
      continue;
    }
    // Finger model in BackStopModels/: filled in when that file is read.
    const path = modelNode?.attrs.uri ? libraryPath(modelNode.attrs.uri) : null;
    if (!path) continue;
    const slot = backStops.length;
    backStops.push({ model: { name: "", meshes: [], contour: [], upperContact: null, lowerContact: null, depth: null, height: null, min: [0, 0, 0], max: [0, 0, 0] }, refs: [], axes });
    external.push({
      path,
      apply: (xml) => {
        const r = parseXml(xml).children.find((c) => c.tag === "BackStopModel");
        const m = partOf(r ?? null, new Map());
        if (r && m) backStops[slot] = { model: m, refs: refsOf(r), axes };
      },
    });
  }
  return {
    name: a.Name ?? "",
    width: num(a.Width) ?? 3000,
    cylinderOffset: num(a.CylinderOffset) ?? 150,
    sideFrameWidth: num(a.SideFrameWidth) ?? 50,
    beam: partOf(child(child(root, "Beam"), "Model"), byId),
    table: partOf(child(child(root, "Table"), "Model"), byId),
    upper: partOf(child(root, "UpperMachinePart"), byId),
    lower: partOf(child(root, "LowerMachinePart"), byId),
    left: partOf(child(root, "LeftSideStrut"), byId),
    right: partOf(child(root, "RightSideStrut"), byId),
    backStops,
    external,
  };
}

/** Relative path of a machine in the BySoft system folder. */
export const machinePath = (name: string) => `BendingMachines/${name}.box`;

/** Punch extension (holder between ram and punch): contour and mounting height. */
export interface ExtensionDef {
  name: string;
  contour: Vec2[];
  height: number;
  /** Distance from the top of the extension down to the top of the punch. */
  mounting: number;
}

export function parseExtensionBox(xml: string): ExtensionDef | null {
  const root = parseXml(xml).children.find((c) => c.tag === "UpperToolExtension" || c.tag === "ToolComponentPunchHolder");
  if (!root) return null;
  const contour = loopFromVertices(children(child(child(root, "Contour"), "Vertices"), "Vertex"));
  if (contour.length < 3) return null;
  const low = vec(root.attrs.LowerContactPoint);
  return {
    name: root.attrs.Name ?? "",
    contour,
    height: num(root.attrs.Height) ?? 0,
    mounting: num(root.attrs.MountingHeight) ?? (low ? -low[1] : 0),
  };
}

export const extensionPath = (name: string) => `UpperToolExtensions/${name}.box`;
