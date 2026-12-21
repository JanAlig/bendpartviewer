// Flat pattern as an ASCII DXF (R12 entities, readable by every CAD system).

import type { MultiPolygon } from "polygon-clipping";
import type { Part, Vec2 } from "./model.ts";

export function flatPatternDxf(part: Part, outline: MultiPolygon, angleText: (angle: number) => string): string {
  const out: string[] = [];
  const g = (code: number, value: string | number) => out.push(String(code), typeof value === "number" ? num(value) : value);
  const num = (v: number) => (Math.abs(v) < 1e-12 ? "0" : v.toFixed(6).replace(/\.?0+$/, ""));

  const layers: [string, number][] = [["CONTOUR", 7], ["CUTOUT", 7], ["BEND_UP", 5], ["BEND_DOWN", 1], ["BEND_TEXT", 8]];
  g(0, "SECTION");
  g(2, "HEADER");
  g(9, "$ACADVER");
  g(1, "AC1009");
  g(9, "$INSUNITS");
  g(70, 4);
  g(0, "ENDSEC");
  g(0, "SECTION");
  g(2, "TABLES");
  g(0, "TABLE");
  g(2, "LAYER");
  g(70, layers.length);
  for (const [name, color] of layers) {
    g(0, "LAYER");
    g(2, name);
    g(70, 0);
    g(62, color);
    g(6, "CONTINUOUS");
  }
  g(0, "ENDTAB");
  g(0, "ENDSEC");
  g(0, "SECTION");
  g(2, "ENTITIES");

  for (const poly of outline) {
    poly.forEach((ringRaw, i) => {
      const ring = ringRaw as Vec2[];
      const pts = ring.length > 1 && ring[0][0] === ring[ring.length - 1][0] && ring[0][1] === ring[ring.length - 1][1] ? ring.slice(0, -1) : ring;
      g(0, "POLYLINE");
      g(8, i === 0 ? "CONTOUR" : "CUTOUT");
      g(66, 1);
      g(70, 1);
      for (const [x, y] of pts) {
        g(0, "VERTEX");
        g(8, i === 0 ? "CONTOUR" : "CUTOUT");
        g(10, x);
        g(20, y);
      }
      g(0, "SEQEND");
    });
  }

  const textHeight = Math.max(2, part.thickness * 1.5);
  for (const bend of part.bends) {
    const layer = bend.angle >= 0 ? "BEND_UP" : "BEND_DOWN";
    for (const s of bend.segments) {
      g(0, "LINE");
      g(8, layer);
      g(10, s.start[0]);
      g(20, s.start[1]);
      g(11, s.end[0]);
      g(21, s.end[1]);
    }
    const s = bend.segments[0];
    if (!s) continue;
    const mx = (s.start[0] + s.end[0]) / 2;
    const my = (s.start[1] + s.end[1]) / 2;
    g(0, "TEXT");
    g(8, "BEND_TEXT");
    g(10, mx + textHeight * 0.4);
    g(20, my + textHeight * 0.4);
    g(40, textHeight);
    g(1, `${angleText(bend.angle).replace(/°/g, "%%d")} R${num(Math.round(bend.radius * 100) / 100)}`);
  }

  g(0, "ENDSEC");
  g(0, "EOF");
  return out.join("\r\n") + "\r\n";
}
