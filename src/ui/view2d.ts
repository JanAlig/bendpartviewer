// 2D flat-pattern view on a HiDPI canvas.

import type { MultiPolygon } from "polygon-clipping";
import type { Bend, Part, Vec2 } from "../core/model.ts";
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
  private hoverPoint: Vec2 | null = null;
  private hoverSnap: Vec2 | null = null;
  private hoverSeg: Segment | null = null;
  private hoverBend: string | null = null;
  private highlightBend: string | null = null;
  private panning: { x: number; y: number; ox: number; oy: number; moved: boolean } | null = null;

  opts: View2DOptions;
  onBendHover: (id: string | null, x: number, y: number) => void = () => {};
  onBendClick: (id: string) => void = () => {};
  onStatus: (text: string) => void = () => {};
  onCursor: (p: Vec2 | null) => void = () => {};
  onModeChange: (mode: MeasureMode) => void = () => {};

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
    this.outline = outline;
    this.dims = [];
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
    this.pending = {};
    this.updateStatus();
    this.draw();
  }

  rotate(): void {
    this.rot = (this.rot + 1) % 4;
    this.fit();
  }

  fit(): void {
    const w = this.canvas.clientWidth || 1;
    const h = this.canvas.clientHeight || 1;
    const { minX, minY, maxX, maxY } = this.bounds;
    const corners: Vec2[] = [[minX, minY], [maxX, minY], [maxX, maxY], [minX, maxY]].map((p) => this.rotPt(p as Vec2));
    const xs = corners.map((p) => p[0]);
    const ys = corners.map((p) => p[1]);
    const bw = Math.max(...xs) - Math.min(...xs) || 1;
    const bh = Math.max(...ys) - Math.min(...ys) || 1;
    const margin = 56;
    this.scale = Math.max(1e-3, Math.min((w - margin * 2) / bw, (h - margin * 2) / bh));
    const cx = (Math.max(...xs) + Math.min(...xs)) / 2;
    const cy = (Math.max(...ys) + Math.min(...ys)) / 2;
    this.ox = w / 2 - cx * this.scale;
    this.oy = h / 2 + cy * this.scale;
    this.layoutW = w;
    this.layoutH = h;
    this.draw();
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
      const id = bend?.bendId ?? null;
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
      const color = zero ? v("--bend-zero") : up ? v("--bend-up") : v("--bend-down");
      for (const s of bend.segments) {
        const a = this.toScreen(s.start);
        const b = this.toScreen(s.end);
        if (bend.id === hl) {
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
        ctx.lineWidth = bend.id === hl ? 2.2 : 1.5;
        ctx.setLineDash(zero ? [10, 5] : up ? [2, 4] : [9, 5]);
        ctx.beginPath();
        ctx.moveTo(a[0], a[1]);
        ctx.lineTo(b[0], b[1]);
        ctx.stroke();
        ctx.restore();
      }
    }

    // Labels: try positions along the bend line until they do not overlap.
    if (this.opts.showLabels) {
      const placed: Rect[] = [];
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
    for (const d of this.dims) this.drawDim(d, v("--dim"));
    this.drawPending(v("--dim"), v("--accent"));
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

  private dimText(x: number, y: number, text: string, color: string): void {
    const ctx = this.ctx;
    const size = this.opts.textSize + 1;
    ctx.save();
    ctx.font = `700 ${size}px Inter, "Segoe UI", system-ui, sans-serif`;
    const w = ctx.measureText(text).width + 12;
    const h = size + 8;
    ctx.fillStyle = color;
    roundRect(ctx, x - w / 2, y - h / 2, w, h, h / 2);
    ctx.fill();
    ctx.fillStyle = "#0b0d12";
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
