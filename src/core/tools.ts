// Press brake tools: what can be read from a tool name, and the cross-section
// profiles used when the tool's own geometry is not available.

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
