// 2D flat-pattern view on a HiDPI canvas.

import type { MultiPolygon } from "polygon-clipping";
import type { Bend, Part, Vec2 } from "../core/model.ts";
import { autoDimension, type AutoDims, type GaugeDim, type LinearDim } from "../core/autodim.ts";
import type { ProgramStep } from "../core/program.ts";
import { fmt, t } from "../i18n.ts";

export type MeasureMode = "none" | "point" | "line";

interface Segment {
  a: Vec2;
  b: Vec2;
  bendId?: string;
}

type Dim =
  | { kind: "pp"; a: Vec2; b: Vec2; offset: number }
  | { kind: "ll"; a: Segment; b: Segment; at: Vec2; value: number; parallel: boolean; p1: Vec2; p2: Vec2 };

export interface View2DOptions {
  showLabels: boolean;
  showTools: boolean;
  textSize: number;
  formatAngle: (b: Bend) => string;
}

const SNAP_PX = 12;
const DIM_GAP = 24; // px between the part and the overall dimension lines

export class View2D {
  readonly canvas: HTMLCanvasElement;
  private ctx: CanvasRenderingContext2D;
  private part: Part | null = null;
  private outline: MultiPolygon = [];
  private segments: Segment[] = [];
  private bendSegs: Segment[] = [];
  private snapPoints: Vec2[] = [];
  private bounds = { minX: 0, minY: 0, maxX: 1, maxY: 1 };

  private scale = 1;
  private ox = 0;
  private oy = 0;
  private rot = 0; // quarter turns
  private dpr = 1;
  private layoutW = 0;
  private layoutH = 0;

  private mode: MeasureMode = "none";
  private pending: { a?: Vec2; b?: Vec2; segA?: Segment; segB?: Segment } = {};
  private dims: Dim[] = [];
  private auto: AutoDims | null = null;
  private autoChoices = new Map<string, number>();
  private gaugeHits: { rect: Rect; ids: string[] }[] = [];
  private hoverPoint: Vec2 | null = null;
  private hoverSnap: Vec2 | null = null;
  private hoverSeg: Segment | null = null;
  private hoverBend: string | null = null;
  private highlightBend: string | null = null;
  private program: { steps: ProgramStep[]; current: number } | null = null;
  private autoCache: AutoDims | null = null;
  private panning: { x: number; y: number; ox: number; oy: number; moved: boolean } | null = null;

  opts: View2DOptions;
  onBendHover: (id: string | null, x: number, y: number) => void = () => {};
  onBendClick: (id: string) => void = () => {};
  onStatus: (text: string) => void = () => {};
  onCursor: (p: Vec2 | null) => void = () => {};
  onModeChange: (mode: MeasureMode) => void = () => {};
  onAutoChange: (on: boolean) => void = () => {};

  constructor(host: HTMLElement, opts: View2DOptions) {
    this.opts = opts;
    this.canvas = document.createElement("canvas");
    this.canvas.className = "view-canvas";
    host.appendChild(this.canvas);
    this.ctx = this.canvas.getContext("2d")!;
    new ResizeObserver(() => this.resize()).observe(host);
    this.bindEvents();
  }

  // ---------- public API ----------

  setPart(part: Part | null, outline: MultiPolygon): void {
    this.part = part;
    this.program = null;
    this.autoCache = null;
    this.outline = outline;
    this.dims = [];
    this.setAuto(null);
    this.pending = {};
    this.segments = [];
    this.snapPoints = [];
    this.bendSegs = [];
    if (part) {
      let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
      for (const poly of outline) {
        for (const ring of poly) {
          const r = ring as Vec2[];
          for (let i = 0; i < r.length - 1; i++) {
            const a = r[i];
            const b = r[i + 1];
            this.segments.push({ a, b });
            this.snapPoints.push(a);
            if (Math.hypot(b[0] - a[0], b[1] - a[1]) > 1) this.snapPoints.push([(a[0] + b[0]) / 2, (a[1] + b[1]) / 2]);
            minX = Math.min(minX, a[0]);
            minY = Math.min(minY, a[1]);
            maxX = Math.max(maxX, a[0]);
            maxY = Math.max(maxY, a[1]);
          }
        }
      }
      for (const bend of part.bends) {
        for (const s of bend.segments) {
          const seg = { a: s.start, b: s.end, bendId: bend.id };
          this.bendSegs.push(seg);
          this.snapPoints.push(s.start, s.end, [(s.start[0] + s.end[0]) / 2, (s.start[1] + s.end[1]) / 2]);
        }
      }
      this.bounds = { minX, minY, maxX, maxY };
      // Show the long side horizontally.
      this.rot = maxY - minY > (maxX - minX) * 1.15 ? 1 : 0;
    }
    this.fit();
  }

  /** Bend program mode: shows the order, the current bend and its back-gauge stop. */
  setProgram(steps: ProgramStep[] | null, current = 0): void {
    const was = this.program !== null;
    this.program = steps && steps.length ? { steps, current: Math.min(Math.max(current, 0), steps.length - 1) } : null;
    if (this.program && this.auto) this.setAuto(null);
    if (was !== (this.program !== null)) this.fit();
    else this.draw();
  }

  private bendPhase(id: string): "current" | "done" | "todo" | "none" {
    const p = this.program;
    if (!p) return "none";
    if (p.steps[p.current]?.bend.id === id) return "current";
    let any = false;
    for (const s of p.steps) {
      if (s.bend.id !== id) continue;
      if (s.index < p.current) return "done";
      any = true;
    }
    return any ? "todo" : "none";
  }

  setHighlight(bendId: string | null): void {
    this.highlightBend = bendId;
    this.draw();
  }

  setMode(mode: MeasureMode): void {
    this.mode = this.mode === mode ? "none" : mode;
    this.pending = {};
    this.updateStatus();
    this.onModeChange(this.mode);
    this.draw();
  }

  getMode(): MeasureMode {
    return this.mode;
  }

  cancel(): void {
    if (this.pending.a || this.pending.segA) {
      this.pending = {};
    } else {
      this.mode = "none";
      this.onModeChange(this.mode);
    }
    this.updateStatus();
    this.draw();
  }

  clearDims(): void {
    this.dims = [];
    this.setAuto(null);
    this.pending = {};
    this.updateStatus();
    this.draw();
  }

  /** Toggle the automatic dimensioning proposal. */
  toggleAuto(): void {
    this.autoChoices.clear();
    this.setAuto(this.auto ? null : this.computeAuto());
  }

  /** Switch the selected (or hovered) bend to its next stop-edge candidate. */
  nextReference(): void {
    const id = this.highlightBend ?? this.hoverBend;
    if (!this.auto) {
      this.toggleAuto();
      return;
    }
    const g = id ? this.auto.gauges.find((x) => x.bendIds.includes(id)) : null;
    if (!id || !g) {
      this.onStatus(t("autoPickBend"));
      return;
    }
    this.autoChoices.set(id, g.choice + 1);
    this.setAuto(this.computeAuto(), id);
  }

  hasAuto(): boolean {
    return this.auto !== null;
  }

  private computeAuto(): AutoDims | null {
    if (!this.part) return null;
    return autoDimension(this.outline, this.part.bends, this.autoChoices);
  }

  private setAuto(auto: AutoDims | null, changed?: string): void {
    const was = this.auto !== null;
    this.auto = auto;
    if (auto) {
      const parts = [t("autoStatus", { n: auto.gauges.length + auto.ends.length + auto.overall.length })];
      if (changed) {
        const g = auto.gauges.find((x) => x.bendIds.includes(changed));
        if (g) parts.push(t("autoStop", { i: g.choice + 1, n: g.candidates.length, v: fmt(g.stop.distance) }));
      }
      if (auto.unresolved.length) parts.push(t("autoUnresolved", { n: auto.unresolved.length }));
      this.onStatus(parts.join(" · "));
    } else if (was) this.updateStatus();
    if (was !== (auto !== null)) {
      this.onAutoChange(auto !== null);
      this.fit();
    } else this.draw();
  }

  rotate(): void {
    this.rot = (this.rot + 1) % 4;
    this.fit();
  }

  fit(): void {
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    const { minX, minY, maxX, maxY } = this.bounds;
    // Fit targets: rotated world point + fixed pixel offset (dimension lines).
    const targets: { r: Vec2; px: Vec2 }[] = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]].map((p) => ({
      r: this.rotPt(p as Vec2),
      px: [0, 0],
    }));
    if (this.auto) {
      for (const d of [...this.auto.ends, ...this.auto.overall]) {
        const reach = this.autoReach(d);
        const sd = this.rotPt(d.side);
        const px: Vec2 = [sd[0] * reach, -sd[1] * reach];
        for (const p of [d.p1, d.p2]) {
          const k = d.sideBase - (p[0] * d.side[0] + p[1] * d.side[1]);
          targets.push({ r: this.rotPt([p[0] + d.side[0] * k, p[1] + d.side[1] * k]), px });
        }
      }
    }
    const margin = this.auto ? 28 : 56;
    const top = margin + (this.auto ? 52 : 0); // floating toolbar
    const span = (s: number) => {
      const xs = targets.map((tg) => tg.r[0] * s + tg.px[0]);
      const ys = targets.map((tg) => -tg.r[1] * s + tg.px[1]);
      return { x0: Math.min(...xs), x1: Math.max(...xs), y0: Math.min(...ys), y1: Math.max(...ys) };
    };
    const fits = (s: number) => {
      const e = span(s);
      return e.x1 - e.x0 <= w - 2 * margin && e.y1 - e.y0 <= h - margin - top;
    };
    // Largest scale that fits (the extents grow monotonically with the scale).
    let lo = 1e-4;
    let hi = 1e4;
    if (!fits(lo)) hi = lo;
    for (let i = 0; i < 60 && hi / lo > 1.0005; i++) {
      const mid = Math.sqrt(lo * hi);
      if (fits(mid)) lo = mid;
      else hi = mid;
    }
    this.scale = lo;
    const e = span(lo);
    this.ox = (w - (e.x1 - e.x0)) / 2 - e.x0;
    this.oy = top + (h - margin - top - (e.y1 - e.y0)) / 2 - e.y0;
    this.layoutW = w;
    this.layoutH = h;
    this.draw();
  }

  /** How far (px) beyond the part an overall dimension reaches, including its text. */
  private autoReach(d: LinearDim): number {
    return this.dimOffset(d) + (this.opts.textSize + 9) / 2 + 2;
  }

  private dimOffset(d: LinearDim): number {
    return DIM_GAP + d.level * (this.opts.textSize + 14);
  }

  resize(): void {
    this.dpr = window.devicePixelRatio || 1;
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.canvas.width = Math.max(1, Math.round(w * this.dpr));
    this.canvas.height = Math.max(1, Math.round(h * this.dpr));
    if (this.layoutW > 2 && this.layoutH > 2) {
      // Keep the view centred when the pane changes size.
      this.ox += (w - this.layoutW) / 2;
      this.oy += (h - this.layoutH) / 2;
      this.layoutW = w;
      this.layoutH = h;
      this.draw();
    } else {
      this.fit();
    }
  }

  toPNG(): Promise<Uint8Array> {
    return new Promise((resolve) =>
      this.canvas.toBlob(async (blob) => resolve(new Uint8Array(await blob!.arrayBuffer())), "image/png"),
    );
  }

  // ---------- transforms ----------

  private rotPt(p: Vec2): Vec2 {
    switch (this.rot) {
      case 1: return [-p[1], p[0]];
      case 2: return [-p[0], -p[1]];
      case 3: return [p[1], -p[0]];
      default: return p;
    }
  }

  private unrotPt(p: Vec2): Vec2 {
    switch (this.rot) {
      case 1: return [p[1], -p[0]];
      case 2: return [-p[0], -p[1]];
      case 3: return [-p[1], p[0]];
      default: return p;
    }
  }

  toScreen(p: Vec2): Vec2 {
    const r = this.rotPt(p);
    return [r[0] * this.scale + this.ox, -r[1] * this.scale + this.oy];
  }

  toWorld(x: number, y: number): Vec2 {
    return this.unrotPt([(x - this.ox) / this.scale, -(y - this.oy) / this.scale]);
  }

  // ---------- picking ----------

  private snap(sx: number, sy: number): Vec2 | null {
    let best: Vec2 | null = null;
    let bestD = SNAP_PX;
    for (const p of this.snapPoints) {
      const s = this.toScreen(p);
      const d = Math.hypot(s[0] - sx, s[1] - sy);
      if (d < bestD) {
        bestD = d;
        best = p;
      }
    }
    if (best) return best;
    const seg = this.nearestSegment(sx, sy, [...this.segments, ...this.bendSegs]);
    if (seg) return closestOnSegment(this.toWorld(sx, sy), seg.a, seg.b);
    return null;
  }

  private nearestSegment(sx: number, sy: number, list: Segment[], maxPx = SNAP_PX): Segment | null {
    const w = this.toWorld(sx, sy);
    let best: Segment | null = null;
    let bestD = maxPx / this.scale;
    for (const s of list) {
      const c = closestOnSegment(w, s.a, s.b);
      const d = Math.hypot(c[0] - w[0], c[1] - w[1]);
      if (d < bestD) {
        bestD = d;
        best = s;
      }
    }
    return best;
  }

  private updateStatus(): void {
    if (this.mode === "point") this.onStatus(t(this.pending.a ? (this.pending.b ? "statusPlace" : "statusPick2") : "statusPick1"));
    else if (this.mode === "line") this.onStatus(t(this.pending.segA ? "statusLine2" : "statusLine1"));
    else this.onStatus("");
  }

  // ---------- events ----------

  private bindEvents(): void {
    const c = this.canvas;
    c.addEventListener("wheel", (e) => {
      e.preventDefault();
      const rect = c.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      const factor = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0015));
      const before = this.toWorld(x, y);
      this.scale = Math.min(Math.max(this.scale * factor, 1e-3), 1e4);
      const after = this.toScreen(before);
      this.ox += x - after[0];
      this.oy += y - after[1];
      this.draw();
    }, { passive: false });

    c.addEventListener("pointerdown", (e) => {
      c.setPointerCapture(e.pointerId);
      this.panning = { x: e.clientX, y: e.clientY, ox: this.ox, oy: this.oy, moved: e.button !== 0 };
    });

    c.addEventListener("pointermove", (e) => {
      const rect = c.getBoundingClientRect();
      const x = e.clientX - rect.left;
      const y = e.clientY - rect.top;
      if (this.panning) {
        const dx = e.clientX - this.panning.x;
        const dy = e.clientY - this.panning.y;
        if (Math.hypot(dx, dy) > 3) this.panning.moved = true;
        if (this.panning.moved) {
          this.ox = this.panning.ox + dx;
          this.oy = this.panning.oy + dy;
          c.style.cursor = "grabbing";
          this.draw();
          return;
        }
      }
      this.hoverPoint = this.toWorld(x, y);
      this.onCursor(this.hoverPoint);
      if (this.mode === "point") {
        this.hoverSnap = this.pending.b ? null : this.snap(x, y);
        this.hoverSeg = null;
      } else if (this.mode === "line") {
        this.hoverSeg = this.pending.segB ? null : this.nearestSegment(x, y, [...this.segments, ...this.bendSegs]);
        this.hoverSnap = null;
      } else {
        this.hoverSnap = null;
        this.hoverSeg = null;
      }
      const bend = this.part ? this.nearestSegment(x, y, this.bendSegs, 8) : null;
      let id = bend?.bendId ?? null;
      if (!id && this.mode === "none") {
        const hit = this.gaugeHits.find((g) => x >= g.rect.x && x <= g.rect.x + g.rect.w && y >= g.rect.y && y <= g.rect.y + g.rect.h);
        if (hit) id = hit.ids[0];
      }
      if (id !== this.hoverBend) this.hoverBend = id;
      this.onBendHover(this.mode === "none" ? id : null, e.clientX, e.clientY);
      c.style.cursor = this.mode !== "none" ? "crosshair" : id ? "pointer" : "default";
      this.draw();
    });

    c.addEventListener("pointerleave", () => {
      this.hoverPoint = null;
      this.hoverSnap = null;
      this.hoverSeg = null;
      this.hoverBend = null;
      this.onBendHover(null, 0, 0);
      this.onCursor(null);
      this.draw();
    });

    c.addEventListener("pointerup", (e) => {
      const pan = this.panning;
      this.panning = null;
      c.style.cursor = this.mode !== "none" ? "crosshair" : "default";
      if (!pan || pan.moved || e.button !== 0) return;
      const rect = c.getBoundingClientRect();
      this.click(e.clientX - rect.left, e.clientY - rect.top);
    });

    c.addEventListener("dblclick", () => {
      if (this.mode === "none") this.fit();
    });
    c.addEventListener("contextmenu", (e) => {
      e.preventDefault();
      if (this.mode !== "none") this.cancel();
    });
  }

  private click(x: number, y: number): void {
    if (!this.part) return;
    const w = this.toWorld(x, y);
    if (this.mode === "point") {
      if (!this.pending.a) {
        const p = this.snap(x, y);
        if (p) this.pending.a = p;
      } else if (!this.pending.b) {
        const p = this.snap(x, y);
        if (p && Math.hypot(p[0] - this.pending.a[0], p[1] - this.pending.a[1]) > 1e-6) this.pending.b = p;
      } else {
        this.dims.push({ kind: "pp", a: this.pending.a, b: this.pending.b, offset: signedOffset(this.pending.a, this.pending.b, w) });
        this.pending = {};
      }
    } else if (this.mode === "line") {
      const seg = this.nearestSegment(x, y, [...this.segments, ...this.bendSegs]);
      if (!this.pending.segA) {
        if (seg) this.pending.segA = seg;
      } else if (seg && seg !== this.pending.segA) {
        const dim = lineDim(this.pending.segA, seg, w);
        if (dim) this.dims.push(dim);
        this.pending = {};
      }
    } else if (this.hoverBend) {
      this.onBendClick(this.hoverBend);
    }
    this.updateStatus();
    this.draw();
  }

  // ---------- drawing ----------

  draw(): void {
    const ctx = this.ctx;
    const css = getComputedStyle(document.documentElement);
    const v = (name: string) => css.getPropertyValue(name).trim();
    ctx.setTransform(this.dpr, 0, 0, this.dpr, 0, 0);
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    ctx.clearRect(0, 0, w, h);
    this.drawGrid(w, h, v("--grid"));
    if (!this.part) return;

    // Part fill + contours.
    ctx.beginPath();
    for (const poly of this.outline) {
      for (const ring of poly) {
        (ring as Vec2[]).forEach((p, i) => {
          const s = this.toScreen(p);
          if (i === 0) ctx.moveTo(s[0], s[1]);
          else ctx.lineTo(s[0], s[1]);
        });
        ctx.closePath();
      }
    }
    ctx.fillStyle = v("--part-fill");
    ctx.fill("evenodd");
    ctx.lineWidth = 1.6;
    ctx.strokeStyle = v("--part-stroke");
    ctx.lineJoin = "round";
    ctx.stroke();

    // Bend lines.
    const hl = this.highlightBend ?? this.hoverBend;
    for (const bend of this.part.bends) {
      const up = bend.angle > 1e-9;
      const zero = Math.abs(bend.angle) <= 1e-9;
      const phase = this.bendPhase(bend.id);
      const base = zero ? v("--bend-zero") : up ? v("--bend-up") : v("--bend-down");
      const color = phase === "current" ? v("--accent") : phase === "done" ? v("--text-dim") : base;
      for (const s of bend.segments) {
        const a = this.toScreen(s.start);
        const b = this.toScreen(s.end);
        if (bend.id === hl || phase === "current") {
          ctx.save();
          ctx.strokeStyle = v("--accent");
          ctx.globalAlpha = 0.35;
          ctx.lineWidth = 9;
          ctx.lineCap = "round";
          ctx.beginPath();
          ctx.moveTo(a[0], a[1]);
          ctx.lineTo(b[0], b[1]);
          ctx.stroke();
          ctx.restore();
        }
        ctx.save();
        ctx.strokeStyle = color;
        ctx.lineWidth = phase === "current" ? 3 : bend.id === hl ? 2.2 : 1.5;
        if (phase === "todo" || phase === "none") ctx.globalAlpha = this.program ? 0.45 : 1;
        ctx.setLineDash(phase === "current" || phase === "done" ? [] : zero ? [10, 5] : up ? [2, 4] : [9, 5]);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Labels: try positions along the bend line until they do not overlap.
    const placed: Rect[] = [];
    if (this.program) this.drawSequence(placed, v);
    else if (this.opts.showLabels) {
      const order = [...this.part.bends].sort((a, b) => (a.id === hl ? -1 : b.id === hl ? 1 : 0));
      const candidates = [0.5, 0.36, 0.64, 0.22, 0.78, 0.43, 0.57, 0.29, 0.71, 0.12, 0.88];
      for (const bend of order) {
        const seg = longestSegment(bend);
        if (!seg) continue;
        const a = this.toScreen(seg.start);
        const b = this.toScreen(seg.end);
        const lenPx = Math.hypot(b[0] - a[0], b[1] - a[1]);
        if (lenPx < 18) continue;
        const lines = this.opts.formatAngle(bend).split("\n");
        if (this.opts.showTools && !bend.isDefaultTools) {
          lines.push([bend.upperTool, bend.lowerTool].filter(Boolean).join(" / "));
        }
        const size = this.labelSize(lines);
        let pos: Vec2 | null = null;
        for (const tt of candidates) {
          const x = a[0] + (b[0] - a[0]) * tt;
          const y = a[1] + (b[1] - a[1]) * tt;
          const r = { x: x - size[0] / 2 - 2, y: y - size[1] / 2 - 2, w: size[0] + 4, h: size[1] + 4 };
          if (!placed.some((p) => overlaps(p, r))) {
            pos = [x, y];
            placed.push(r);
            break;
          }
        }
        if (!pos) {
          if (bend.id !== hl) continue; // no free spot: hover shows details
          pos = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
        }
        const up = bend.angle > 1e-9;
        const color = Math.abs(bend.angle) <= 1e-9 ? v("--bend-zero") : up ? v("--bend-up") : v("--bend-down");
        this.drawLabel(pos[0], pos[1], lines, color, bend.id === hl);
      }
    }

    // Dimensions.
    this.gaugeHits = [];
    if (this.program) this.drawProgramStop(placed, v);
    else if (this.auto) this.drawAuto(this.auto, v("--dim"), v("--accent"), hl, placed);
    for (const d of this.dims) this.drawDim(d, v("--dim"));
    this.drawPending(v("--dim"), v("--accent"));
  }

  /** Step numbers on the bend lines (program mode). */
  private drawSequence(placed: Rect[], v: (name: string) => string): void {
    const ctx = this.ctx;
    const prog = this.program!;
    const size = this.opts.textSize + 1;
    const order = [...this.part!.bends].sort((a, b) => Number(this.bendPhase(a.id) === "current") - Number(this.bendPhase(b.id) === "current"));
    // Current bend first when placing, drawn last.
    const jobs: { x: number; y: number; text: string; phase: string; w: number; h: number }[] = [];
    for (const bend of order.reverse()) {
      const nums = prog.steps.filter((s) => s.bend.id === bend.id).map((s) => s.index + 1);
      if (!nums.length) continue;
      const seg = longestSegment(bend);
      if (!seg) continue;
      const phase = this.bendPhase(bend.id);
      const text = nums.join(" · ");
      ctx.save();
      ctx.font = `800 ${phase === "current" ? size + 3 : size}px Inter, "Segoe UI", system-ui, sans-serif`;
      const h = (phase === "current" ? size + 3 : size) + 12;
      const w = Math.max(h, ctx.measureText(text).width + 14);
      ctx.restore();
      const a = this.toScreen(seg.start);
      const b = this.toScreen(seg.end);
      let pos: Vec2 = [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2];
      for (const tt of [0.5, 0.35, 0.65, 0.2, 0.8, 0.1, 0.9]) {
        const x = a[0] + (b[0] - a[0]) * tt;
        const y = a[1] + (b[1] - a[1]) * tt;
        const r = { x: x - w / 2 - 2, y: y - h / 2 - 2, w: w + 4, h: h + 4 };
        if (!placed.some((p) => overlaps(p, r))) {
          pos = [x, y];
          break;
        }
      }
      placed.push({ x: pos[0] - w / 2 - 2, y: pos[1] - h / 2 - 2, w: w + 4, h: h + 4 });
      jobs.push({ x: pos[0], y: pos[1], text, phase, w, h });
    }
    for (const j of jobs.reverse()) {
      ctx.save();
      const cur = j.phase === "current";
      ctx.font = `800 ${cur ? size + 3 : size}px Inter, "Segoe UI", system-ui, sans-serif`;
      roundRect(ctx, j.x - j.w / 2, j.y - j.h / 2, j.w, j.h, j.h / 2);
      ctx.fillStyle = cur ? v("--accent") : j.phase === "done" ? v("--text-dim") : v("--label-bg");
      if (j.phase === "todo") ctx.globalAlpha = 0.9;
      ctx.fill();
      ctx.lineWidth = 1.5;
      ctx.strokeStyle = cur ? v("--accent") : v("--text-dim");
      ctx.stroke();
      ctx.fillStyle = cur ? "#fff" : j.phase === "done" ? v("--bg") : v("--text");
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(j.text, j.x, j.y + 0.5);
      ctx.restore();
    }
  }

  /** Back-gauge fingers and X of the current step (program mode). */
  private drawProgramStop(placed: Rect[], v: (name: string) => string): void {
    const prog = this.program!;
    const step = prog.steps[prog.current];
    if (!step) return;
    const ctx = this.ctx;
    const accent = v("--accent");
    const fingers = step.fingers.filter((f) => f.valid && f.x !== null);
    if (!fingers.length) {
      if (/endbend/i.test(step.step.operation)) return; // closing a hem needs no stop
      // No usable stop data in the file: computed stop proposal.
      this.autoCache ??= autoDimension(this.outline, this.part!.bends, new Map());
      const g = this.autoCache?.gauges.find((x) => x.bendIds.includes(step.bend.id));
      if (g) this.drawGauge(g, accent, true, placed, [], accent);
      return;
    }
    const [la, lb] = step.line;
    const dx = lb[0] - la[0];
    const dy = lb[1] - la[1];
    const dl = Math.hypot(dx, dy) || 1;
    const foot = (p: Vec2): Vec2 => {
      const k = ((p[0] - la[0]) * dx + (p[1] - la[1]) * dy) / (dl * dl);
      return [la[0] + dx * k, la[1] + dy * k];
    };
    const gauge = "#ff8a1f";
    // One X dimension when all fingers have the same X / R, else one per finger.
    const sameX = fingers.every((f) => Math.abs(f.x! - fingers[0].x!) < 0.005 && Math.abs((f.r ?? 0) - (fingers[0].r ?? 0)) < 0.005);
    let dimDone = false;
    for (const f of fingers) {
      const p = this.toScreen(f.flat);
      const q = this.toScreen(foot(f.flat));
      let ux = p[0] - q[0];
      let uy = p[1] - q[1];
      const ul = Math.hypot(ux, uy);
      if (ul < 1e-6) continue;
      ux /= ul;
      uy /= ul;
      // Finger: block outside the part, nose touching the stop edge.
      const wx = -uy;
      const wy = ux;
      ctx.save();
      ctx.fillStyle = gauge;
      ctx.strokeStyle = "#0b0d12";
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      const pt = (along: number, across: number) => [p[0] + ux * along + wx * across, p[1] + uy * along + wy * across] as const;
      const pts = [pt(0, 0), pt(9, -9), pt(30, -9), pt(30, 9), pt(9, 9)];
      pts.forEach(([x, y], i) => (i ? ctx.lineTo(x, y) : ctx.moveTo(x, y)));
      ctx.closePath();
      ctx.fill();
      ctx.stroke();
      ctx.restore();
      placed.push({ x: Math.min(p[0], p[0] + ux * 30) - 10, y: Math.min(p[1], p[1] + uy * 30) - 10, w: Math.abs(ux * 30) + 20, h: Math.abs(uy * 30) + 20 });
      if (dimDone && sameX) continue;
      dimDone = true;
      // X dimension: bend line -> stop, with the value from the machine program.
      ctx.save();
      ctx.strokeStyle = accent;
      ctx.fillStyle = accent;
      ctx.lineWidth = 1.8;
      ctx.beginPath();
      ctx.moveTo(q[0], q[1]);
      ctx.lineTo(p[0], p[1]);
      ctx.stroke();
      if (ul > 16) {
        arrow(ctx, p, q);
        arrow(ctx, q, p);
      }
      ctx.restore();
      const no = sameX ? "" : String(f.index);
      const rTxt = f.r !== null && Math.abs(f.r) > 0.05 ? `  R${no} ${fmt(f.r)}` : "";
      const text = `X${no} ${fmt(f.x!)}${rTxt}`;
      ctx.save();
      ctx.font = `800 ${this.opts.textSize + 4}px Inter, "Segoe UI", system-ui, sans-serif`;
      const tw = ctx.measureText(text).width + 18;
      ctx.restore();
      const th = this.opts.textSize + 14;
      let mx = (p[0] + q[0]) / 2;
      let my = (p[1] + q[1]) / 2;
      if (ul < tw + 20) {
        // Short: put the value beyond the finger.
        const reach = 36 + Math.abs(ux) * tw / 2 + Math.abs(uy) * th / 2;
        mx = p[0] + ux * reach;
        my = p[1] + uy * reach;
      }
      // Keep the value on screen.
      const cw = this.canvas.clientWidth;
      const chh = this.canvas.clientHeight;
      mx = Math.min(Math.max(mx, tw / 2 + 6), cw - tw / 2 - 6);
      my = Math.min(Math.max(my, th / 2 + 6), chh - th / 2 - 6);
      ctx.save();
      ctx.font = `800 ${this.opts.textSize + 4}px Inter, "Segoe UI", system-ui, sans-serif`;
      roundRect(ctx, mx - tw / 2, my - th / 2, tw, th, th / 2);
      ctx.fillStyle = accent;
      ctx.fill();
      ctx.fillStyle = "#fff";
      ctx.textAlign = "center";
      ctx.textBaseline = "middle";
      ctx.fillText(text, mx, my + 0.5);
      ctx.restore();
      placed.push({ x: mx - tw / 2, y: my - th / 2, w: tw, h: th });
    }
  }

  private drawGrid(w: number, h: number, color: string): void {
    const ctx = this.ctx;
    // Adaptive grid: steps of 1/2/5 * 10^n mm, ~ 24px minimum.
    const target = 24 / this.scale;
    const pow = Math.pow(10, Math.floor(Math.log10(target)));
    const step = [1, 2, 5, 10].map((m) => m * pow).find((s) => s >= target) ?? pow * 10;
    ctx.save();
    ctx.fillStyle = color;
    const x0 = Math.floor(-this.ox / this.scale / step) * step;
    const y0 = Math.floor((this.oy - h) / this.scale / step) * step;
    const r = 0.9;
    for (let gx = x0; gx * this.scale + this.ox < w; gx += step) {
      for (let gy = y0; -gy * this.scale + this.oy > 0; gy += step) {
        const sx = gx * this.scale + this.ox;
        const sy = -gy * this.scale + this.oy;
        ctx.fillRect(sx - r / 2, sy - r / 2, r, r);
      }
    }
    ctx.restore();
  }

  private labelSize(lines: string[]): Vec2 {
    const size = this.opts.textSize;
    this.ctx.save();
    this.ctx.font = `600 ${size}px Inter, "Segoe UI", system-ui, sans-serif`;
    const w = Math.max(...lines.map((l) => this.ctx.measureText(l).width)) + 12;
    this.ctx.restore();
    return [w, lines.length * size * 1.25 + 6];
  }

  private drawLabel(x: number, y: number, lines: string[], color: string, active: boolean): void {
    const ctx = this.ctx;
    const size = this.opts.textSize;
    ctx.save();
    ctx.font = `600 ${size}px Inter, "Segoe UI", system-ui, sans-serif`;
    const lh = size * 1.25;
    const width = Math.max(...lines.map((l) => ctx.measureText(l).width)) + 12;
    const height = lines.length * lh + 6;
    const css = getComputedStyle(document.documentElement);
    ctx.fillStyle = css.getPropertyValue("--label-bg").trim();
    ctx.strokeStyle = active ? css.getPropertyValue("--accent").trim() : color;
    ctx.lineWidth = active ? 2 : 1;
    roundRect(ctx, x - width / 2, y - height / 2, width, height, 6);
    ctx.fill();
    ctx.stroke();
    ctx.fillStyle = color;
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    lines.forEach((l, i) => {
      if (i > 0) ctx.fillStyle = css.getPropertyValue("--text-dim").trim();
      ctx.fillText(l, x, y - height / 2 + 3 + lh * (i + 0.5));
    });
    ctx.restore();
  }

  private drawDim(d: Dim, color: string): void {
    if (d.kind === "pp") {
      this.drawAligned(d.a, d.b, d.offset, color, fmt(Math.hypot(d.b[0] - d.a[0], d.b[1] - d.a[1])));
    } else {
      const ctx = this.ctx;
      const p1 = this.toScreen(d.p1);
      const p2 = this.toScreen(d.p2);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.fillStyle = color;
      ctx.lineWidth = 1.2;
      if (d.parallel) {
        ctx.beginPath();
        ctx.moveTo(p1[0], p1[1]);
        ctx.lineTo(p2[0], p2[1]);
        ctx.stroke();
        arrow(ctx, p2, p1);
        arrow(ctx, p1, p2);
        this.dimText((p1[0] + p2[0]) / 2, (p1[1] + p2[1]) / 2, fmt(d.value), color);
      } else {
        const at = this.toScreen(d.at);
        this.dimText(at[0], at[1], `∠ ${fmt(d.value, 1)}°`, color);
      }
      ctx.restore();
    }
  }

  private drawAuto(auto: AutoDims, color: string, accent: string, hl: string | null, placed: Rect[]): void {
    for (const d of [...auto.ends, ...auto.overall]) this.drawLinear(d, hl !== null && d.bendIds.includes(hl) ? accent : color);
    const lines: { a: Vec2; b: Vec2 }[] = [];
    // Highlighted bend last, so that it is drawn on top.
    const order = [...auto.gauges].sort((x, y) => Number(hl !== null && x.bendIds.includes(hl)) - Number(hl !== null && y.bendIds.includes(hl)));
    for (const g of order) {
      const active = hl !== null && g.bendIds.includes(hl);
      this.drawGauge(g, active ? accent : color, active, placed, lines, accent);
    }
  }

  /** One back-gauge dimension: stop edge -> bend line, perpendicular to the bend. */
  private drawGauge(g: GaugeDim, color: string, active: boolean, placed: Rect[], lines: { a: Vec2; b: Vec2 }[], accent: string): void {
    const ctx = this.ctx;
    const { d } = g;
    const { n, distance } = g.stop;
    const base = g.line.a;
    const tOf = (p: Vec2) => (p[0] - base[0]) * d[0] + (p[1] - base[1]) * d[1];
    const bLo = Math.min(0, tOf(g.line.b));
    const bHi = Math.max(0, tOf(g.line.b));
    const sLo = Math.min(tOf(g.stop.edge.a), tOf(g.stop.edge.b));
    const sHi = Math.max(tOf(g.stop.edge.a), tOf(g.stop.edge.b));
    let lo = Math.max(bLo, sLo);
    let hi = Math.min(bHi, sHi);
    if (hi - lo < 1e-6) {
      lo = sLo;
      hi = sHi;
    }
    const at = (tt: number): [Vec2, Vec2] => {
      const pb: Vec2 = [base[0] + d[0] * tt, base[1] + d[1] * tt];
      return [pb, [pb[0] + n[0] * distance, pb[1] + n[1] * distance]];
    };
    const text = fmt(distance);
    ctx.save();
    ctx.font = `700 ${this.opts.textSize + 1}px Inter, "Segoe UI", system-ui, sans-serif`;
    const tw = ctx.measureText(text).width + 12;
    ctx.restore();
    const th = this.opts.textSize + 9;

    // Pick a lateral position where neither the text nor the line collides.
    let best: { tt: number; rect: Rect; a: Vec2; b: Vec2; mx: number; my: number } | null = null;
    for (const f of [0.5, 0.3, 0.7, 0.15, 0.85, 0.4, 0.6, 0.22, 0.78, 0.07, 0.93]) {
      const tt = lo + (hi - lo) * f;
      const [pb, ps] = at(tt);
      const a = this.toScreen(pb);
      const b = this.toScreen(ps);
      let mx = (a[0] + b[0]) / 2;
      let my = (a[1] + b[1]) / 2;
      const sl = Math.hypot(b[0] - a[0], b[1] - a[1]);
      if (sl < tw + 24) {
        // Too short for the text: put it beside the bend line, outside the dimension.
        const ux = (a[0] - b[0]) / (sl || 1);
        const uy = (a[1] - b[1]) / (sl || 1);
        const reach = sl / 2 + 6 + Math.abs(ux) * tw / 2 + Math.abs(uy) * th / 2;
        mx += ux * reach;
        my += uy * reach;
      }
      const rect = { x: mx - tw / 2 - 2, y: my - th / 2 - 2, w: tw + 4, h: th + 4 };
      const cand = { tt, rect, a, b, mx, my };
      best ??= cand;
      if (placed.some((p) => overlaps(p, rect))) continue;
      if (lines.some((l) => segmentsClose(l.a, l.b, a, b, 7))) continue;
      best = cand;
      break;
    }
    if (!best) return;
    placed.push(best.rect);
    lines.push({ a: best.a, b: best.b });
    this.gaugeHits.push({ rect: best.rect, ids: g.bendIds });

    const sa = best.a;
    const sb = best.b;
    ctx.save();
    if (active) {
      // Stop edge: thick line with gauge hatching behind it.
      const e1 = this.toScreen(g.stop.edge.a);
      const e2 = this.toScreen(g.stop.edge.b);
      const el = Math.hypot(e2[0] - e1[0], e2[1] - e1[1]) || 1;
      const ux = (e2[0] - e1[0]) / el;
      const uy = (e2[1] - e1[1]) / el;
      const nn = this.toScreen([g.stop.edge.a[0] + n[0], g.stop.edge.a[1] + n[1]]);
      let nx = nn[0] - e1[0];
      let ny = nn[1] - e1[1];
      const nl = Math.hypot(nx, ny) || 1;
      nx /= nl;
      ny /= nl;
      ctx.strokeStyle = accent;
      ctx.lineCap = "round";
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(e1[0], e1[1]);
      ctx.lineTo(e2[0], e2[1]);
      ctx.stroke();
      ctx.lineWidth = 1.2;
      ctx.beginPath();
      for (let k = 5; k < el - 2; k += 8) {
        const x = e1[0] + ux * k;
        const y = e1[1] + uy * k;
        ctx.moveTo(x + nx * 3, y + ny * 3);
        ctx.lineTo(x + nx * 10 - ux * 5, y + ny * 10 - uy * 5);
      }
      ctx.stroke();
    }
    // Bend line extended to the dimension if the stop lies beside it.
    const [pb] = at(best.tt);
    if (best.tt < bLo - 1e-6 || best.tt > bHi + 1e-6) {
      const near = this.toScreen(at(best.tt < bLo ? bLo : bHi)[0]);
      ctx.strokeStyle = color;
      ctx.globalAlpha = 0.5;
      ctx.lineWidth = 1;
      ctx.setLineDash([3, 3]);
      ctx.beginPath();
      ctx.moveTo(near[0], near[1]);
      ctx.lineTo(this.toScreen(pb)[0], this.toScreen(pb)[1]);
      ctx.stroke();
      ctx.setLineDash([]);
      ctx.globalAlpha = 1;
    }
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = active ? 1.6 : 1.2;
    ctx.beginPath();
    ctx.moveTo(sa[0], sa[1]);
    ctx.lineTo(sb[0], sb[1]);
    ctx.stroke();
    if (Math.hypot(sb[0] - sa[0], sb[1] - sa[1]) > 16) {
      arrow(ctx, sb, sa);
      arrow(ctx, sa, sb);
    }
    ctx.restore();
    if (Math.hypot(sb[0] - sa[0], sb[1] - sa[1]) < tw + 24) {
      // Short dimension: extend the line to the text beside it.
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(sa[0], sa[1]);
      ctx.lineTo(best.mx, best.my);
      ctx.stroke();
      ctx.restore();
    }
    this.dimText(best.mx, best.my, text, color, !!g.stop.viaBend);
  }

  /** Projects a world point onto the dimension line `px` pixels outside the part. */
  private dimLine(d: LinearDim, px: number): (p: Vec2) => Vec2 {
    const lineAt = d.sideBase + px / this.scale;
    return (p) => {
      const k = lineAt - (p[0] * d.side[0] + p[1] * d.side[1]);
      return [p[0] + d.side[0] * k, p[1] + d.side[1] * k];
    };
  }

  private drawLinear(d: LinearDim, color: string): void {
    const ctx = this.ctx;
    const proj = this.dimLine(d, this.dimOffset(d));
    const q1 = proj(d.p1);
    const q2 = proj(d.p2);
    const s1 = this.toScreen(d.p1);
    const s2 = this.toScreen(d.p2);
    const t1 = this.toScreen(q1);
    const t2 = this.toScreen(q2);
    // Extension lines stop a little short of the part and run a bit past the dimension line.
    const ext = (from: Vec2, to: Vec2) => {
      const dx = to[0] - from[0];
      const dy = to[1] - from[1];
      const l = Math.hypot(dx, dy) || 1;
      ctx.moveTo(from[0] + (dx / l) * 4, from[1] + (dy / l) * 4);
      ctx.lineTo(to[0] + (dx / l) * 5, to[1] + (dy / l) * 5);
    };
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.55;
    ctx.beginPath();
    ext(s1, t1);
    ext(s2, t2);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(t1[0], t1[1]);
    ctx.lineTo(t2[0], t2[1]);
    ctx.stroke();
    if (Math.hypot(t2[0] - t1[0], t2[1] - t1[1]) > 18) {
      arrow(ctx, t2, t1);
      arrow(ctx, t1, t2);
    }
    ctx.restore();
    this.dimText((t1[0] + t2[0]) / 2, (t1[1] + t2[1]) / 2, fmt(d.value), color, d.kind === "overall");
  }

  private drawAligned(a: Vec2, b: Vec2, offset: number, color: string, text: string): void {
    const ctx = this.ctx;
    const dir: Vec2 = [b[0] - a[0], b[1] - a[1]];
    const len = Math.hypot(dir[0], dir[1]) || 1;
    const n: Vec2 = [-dir[1] / len, dir[0] / len];
    const a2: Vec2 = [a[0] + n[0] * offset, a[1] + n[1] * offset];
    const b2: Vec2 = [b[0] + n[0] * offset, b[1] + n[1] * offset];
    const sa = this.toScreen(a);
    const sb = this.toScreen(b);
    const sa2 = this.toScreen(a2);
    const sb2 = this.toScreen(b2);
    ctx.save();
    ctx.strokeStyle = color;
    ctx.fillStyle = color;
    ctx.lineWidth = 1;
    ctx.globalAlpha = 0.6;
    ctx.beginPath();
    ctx.moveTo(sa[0], sa[1]);
    ctx.lineTo(sa2[0], sa2[1]);
    ctx.moveTo(sb[0], sb[1]);
    ctx.lineTo(sb2[0], sb2[1]);
    ctx.stroke();
    ctx.globalAlpha = 1;
    ctx.lineWidth = 1.2;
    ctx.beginPath();
    ctx.moveTo(sa2[0], sa2[1]);
    ctx.lineTo(sb2[0], sb2[1]);
    ctx.stroke();
    arrow(ctx, sb2, sa2);
    arrow(ctx, sa2, sb2);
    for (const p of [sa, sb]) {
      ctx.beginPath();
      ctx.arc(p[0], p[1], 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.restore();
    this.dimText((sa2[0] + sb2[0]) / 2, (sa2[1] + sb2[1]) / 2, text, color);
  }

  private dimText(x: number, y: number, text: string, color: string, outlined = false): void {
    const ctx = this.ctx;
    const size = this.opts.textSize + 1;
    ctx.save();
    ctx.font = `700 ${size}px Inter, "Segoe UI", system-ui, sans-serif`;
    const w = ctx.measureText(text).width + 12;
    const h = size + 8;
    roundRect(ctx, x - w / 2, y - h / 2, w, h, h / 2);
    if (outlined) {
      // Overall dimensions: outlined pill so that they read as reference sizes.
      ctx.fillStyle = getComputedStyle(document.documentElement).getPropertyValue("--label-bg").trim();
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = 1.5;
      ctx.stroke();
      ctx.fillStyle = color;
    } else {
      ctx.fillStyle = color;
      ctx.fill();
      ctx.fillStyle = "#0b0d12";
    }
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    ctx.fillText(text, x, y + 0.5);
    ctx.restore();
  }

  private drawPending(dimColor: string, accent: string): void {
    const ctx = this.ctx;
    const mark = (p: Vec2, color: string, size = 5) => {
      const s = this.toScreen(p);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 2;
      ctx.beginPath();
      ctx.arc(s[0], s[1], size, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    };
    const segHL = (s: Segment, color: string) => {
      const a = this.toScreen(s.a);
      const b = this.toScreen(s.b);
      ctx.save();
      ctx.strokeStyle = color;
      ctx.lineWidth = 4;
      ctx.lineCap = "round";
      ctx.globalAlpha = 0.85;
      ctx.beginPath();
      ctx.moveTo(a[0], a[1]);
      ctx.lineTo(b[0], b[1]);
      ctx.stroke();
      ctx.restore();
    };

    if (this.mode === "point") {
      if (this.hoverSnap) mark(this.hoverSnap, accent, 6);
      if (this.pending.a) mark(this.pending.a, dimColor);
      const b = this.pending.b ?? this.hoverSnap;
      if (this.pending.a && b) {
        const off = this.pending.b && this.hoverPoint ? signedOffset(this.pending.a, this.pending.b, this.hoverPoint) : 0;
        this.ctx.globalAlpha = this.pending.b ? 1 : 0.7;
        this.drawAligned(this.pending.a, b, off, dimColor, fmt(Math.hypot(b[0] - this.pending.a[0], b[1] - this.pending.a[1])));
        this.ctx.globalAlpha = 1;
      }
    } else if (this.mode === "line") {
      if (this.pending.segA) segHL(this.pending.segA, dimColor);
      if (this.hoverSeg) segHL(this.hoverSeg, accent);
      if (this.pending.segA && this.hoverSeg && this.hoverSeg !== this.pending.segA && this.hoverPoint) {
        const d = lineDim(this.pending.segA, this.hoverSeg, this.hoverPoint);
        if (d) {
          this.ctx.globalAlpha = 0.75;
          this.drawDim(d, dimColor);
          this.ctx.globalAlpha = 1;
        }
      }
    }
  }
}

// ---------- helpers ----------

interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

/** Two screen segments run (nearly) on top of each other. */
function segmentsClose(a1: Vec2, a2: Vec2, b1: Vec2, b2: Vec2, px: number): boolean {
  const dx = a2[0] - a1[0];
  const dy = a2[1] - a1[1];
  const l = Math.hypot(dx, dy) || 1;
  const ux = dx / l;
  const uy = dy / l;
  const ex = b2[0] - b1[0];
  const ey = b2[1] - b1[1];
  const el = Math.hypot(ex, ey) || 1;
  if (Math.abs(ux * ey - uy * ex) / el > 0.05) return false;
  const off = (p: Vec2) => Math.abs((p[0] - a1[0]) * -uy + (p[1] - a1[1]) * ux);
  if (off(b1) > px) return false;
  const along = (p: Vec2) => (p[0] - a1[0]) * ux + (p[1] - a1[1]) * uy;
  const p1 = along(b1);
  const p2 = along(b2);
  return Math.max(p1, p2) > 2 && Math.min(p1, p2) < l - 2;
}

const overlaps = (a: Rect, b: Rect) => a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h;

function longestSegment(b: Bend) {
  let best = null as Bend["segments"][number] | null;
  let bestLen = -1;
  for (const s of b.segments) {
    const l = Math.hypot(s.end[0] - s.start[0], s.end[1] - s.start[1]);
    if (l > bestLen) {
      bestLen = l;
      best = s;
    }
  }
  return best;
}

export function closestOnSegment(p: Vec2, a: Vec2, b: Vec2): Vec2 {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const l2 = dx * dx + dy * dy;
  if (l2 < 1e-18) return a;
  const tt = Math.min(1, Math.max(0, ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l2));
  return [a[0] + tt * dx, a[1] + tt * dy];
}

function signedOffset(a: Vec2, b: Vec2, p: Vec2): number {
  const dx = b[0] - a[0];
  const dy = b[1] - a[1];
  const len = Math.hypot(dx, dy) || 1;
  return ((p[0] - a[0]) * -dy + (p[1] - a[1]) * dx) / len;
}

/** Distance between two (nearly) parallel edges, or the angle between them. */
function lineDim(a: Segment, b: Segment, at: Vec2): Dim | null {
  const da: Vec2 = [a.b[0] - a.a[0], a.b[1] - a.a[1]];
  const db: Vec2 = [b.b[0] - b.a[0], b.b[1] - b.a[1]];
  const la = Math.hypot(da[0], da[1]);
  const lb = Math.hypot(db[0], db[1]);
  if (la < 1e-9 || lb < 1e-9) return null;
  const cross = (da[0] * db[1] - da[1] * db[0]) / (la * lb);
  const dotv = (da[0] * db[0] + da[1] * db[1]) / (la * lb);
  if (Math.abs(cross) < 0.0175) {
    // Parallel: perpendicular distance, drawn through the click position.
    const n: Vec2 = [-da[1] / la, da[0] / la];
    const foot = (s: Segment): Vec2 => {
      const k = (at[0] - s.a[0]) * n[0] + (at[1] - s.a[1]) * n[1];
      return [at[0] - n[0] * k, at[1] - n[1] * k];
    };
    const p1 = foot(a);
    const p2 = foot(b);
    return { kind: "ll", a, b, at, value: Math.hypot(p2[0] - p1[0], p2[1] - p1[1]), parallel: true, p1, p2 };
  }
  const ang = (Math.acos(Math.min(1, Math.abs(dotv))) * 180) / Math.PI;
  return { kind: "ll", a, b, at, value: ang, parallel: false, p1: at, p2: at };
}

function arrow(ctx: CanvasRenderingContext2D, from: Vec2, to: Vec2): void {
  const ang = Math.atan2(to[1] - from[1], to[0] - from[0]);
  const s = 8;
  ctx.beginPath();
  ctx.moveTo(to[0], to[1]);
  ctx.lineTo(to[0] - s * Math.cos(ang - 0.35), to[1] - s * Math.sin(ang - 0.35));
  ctx.lineTo(to[0] - s * Math.cos(ang + 0.35), to[1] - s * Math.sin(ang + 0.35));
  ctx.closePath();
  ctx.fill();
}

function roundRect(ctx: CanvasRenderingContext2D, x: number, y: number, w: number, h: number, r: number): void {
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.arcTo(x + w, y, x + w, y + h, r);
  ctx.arcTo(x + w, y + h, x, y + h, r);
  ctx.arcTo(x, y + h, x, y, r);
  ctx.arcTo(x, y, x + w, y, r);
  ctx.closePath();
}
