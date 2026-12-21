// Press brake tools: what can be read from a tool name, and the cross-section
// profiles used when the tool's own geometry is not available.

import { loopFromVertices, type Vec2 } from "./model.ts";
import { child, children, parseXml } from "./xml.ts";

export interface DieOpening {
  /** V opening (mm). */
  v: number;
  /** Die angle (degrees). */
  angle: number;
}

/** V opening and die angle from a die name such as "V10-30" or "V32-30-100"; null for flat dies. */
export function dieOpening(name: string | null, thickness: number): DieOpening | null {
  const m = name ? /V\s*(\d+(?:[.,]\d+)?)(?:\s*-\s*(\d+))?/i.exec(name) : null;
  if (m) {
    const v = Number(m[1].replace(",", "."));
    const angle = m[2] ? Number(m[2]) : 88;
    if (v > 0 && v <= 250) return { v, angle: angle > 0 && angle < 180 ? angle : 88 };
    return null; // flattening / hemming die
  }
  return { v: Math.max(6, thickness * 8), angle: 88 };
}

// ---------------------------------------------------------------------------
// BySoft tool library (.box files: gzip'd XML with the tool contour)
// ---------------------------------------------------------------------------


export interface ToolShape {
  kind: "upper" | "lower";
  name: string;
  description: string | null;
  /**
   * Cross-section in the machine frame (z towards the operator, y up):
   * punch tip / die top at y = 0, the working line at z = 0.
   */
  profile: Vec2[];
  /** Tool height (mm). */
  height: number;
  /** Die: V opening and shoulder radius. */
  opening: number | null;
  openingRadius: number | null;
  /** Punch: tip radius. */
  radius: number | null;
  segments: number[];
}

const num = (v: string | undefined): number | null => {
  if (v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** Parses an UpperTool / LowerTool .box document (already un-gzipped). */
export function parseToolBox(xml: string): ToolShape | null {
  const root = parseXml(xml).children.find((c) => c.tag === "UpperTool" || c.tag === "LowerTool");
  if (!root) return null;
  const tag = root.tag;
  const kind = tag === "UpperTool" ? "upper" : "lower";
  const contour = loopFromVertices(children(child(child(root, "Contour"), "Vertices"), "Vertex"));
  if (contour.length < 3) return null;
  const ys = contour.map((p) => p[1]);
  // Upper tools hang from the clamp (y <= 0, tip lowest); lower tools stand
  // on it (die top highest). The tool's x runs to the back, BySoft's front
  // projection is on the -x side: machine z = -x.
  const ref = kind === "upper" ? Math.min(...ys) : Math.max(...ys);
  const profile: Vec2[] = contour.map(([x, y]) => [-x, y - ref]);
  const a = root.attrs;
  return {
    kind,
    name: a.Name ?? "",
    description: a.Description ?? a.DrawingNumber ?? null,
    profile,
    height: num(a.Height) ?? Math.max(...ys) - Math.min(...ys),
    opening: kind === "lower" ? num(a.OpeningWidth) : null,
    openingRadius: kind === "lower" ? num(a.OpeningRadius) : null,
    radius: kind === "upper" ? num(a.Radius) : null,
    segments: children(child(root, "Segments"), kind === "upper" ? "UpperToolSegment" : "LowerToolSegment")
      .map((s) => num(s.attrs.Length))
      .filter((l): l is number => l !== null),
  };
}

/** Tools of a program by name ("P05RFA-175" -> shape). */
export type ToolLibrary = Map<string, ToolShape>;

/** Relative path of a tool in the BySoft system folder. */
export const toolPath = (kind: "upper" | "lower", name: string) => `${kind === "upper" ? "UpperTools" : "LowerTools"}/${name}.box`;

/** Die opening from the library if known, else from the die name. */
export function dieFor(name: string | null, thickness: number, tools?: ToolLibrary | null): DieOpening | null {
  const shape = name ? tools?.get(name) : undefined;
  if (shape?.kind === "lower") {
    if (shape.opening && shape.opening > 0 && shape.opening <= 250) return { v: shape.opening, angle: dieOpening(name, thickness)?.angle ?? 88 };
    return null;
  }
  return dieOpening(name, thickness);
}
