// Press brake scene for the bend program: dies and punches on their tool
// stations, the bed, the upper beam and the back-gauge fingers.
//
// Machine frame (see core/program.ts): x along the bed, y up (0 = top of the
// die), z towards the operator. The 3D view is z-up with the operator looking
// along +y, so machine (x, y, z) is shown at view (x, -z, y).

import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import type { Program, ProgramStep } from "../core/program.ts";
import type { StationSide, ToolStation } from "../core/model.ts";
import { fmt } from "../i18n.ts";
import { dieOpening, type ToolLibrary } from "../core/tools.ts";

/** Machine -> view coordinates. */
export const MACHINE_TO_VIEW = new THREE.Matrix4().set(1, 0, 0, 0, 0, 0, -1, 0, 0, 1, 0, 0, 0, 0, 0, 1);

const DIE_H = 70;
const PUNCH_H = 110;


/** Cross-sections and heights of the tools of one station. */
interface StationTools {
  punch: [number, number][];
  die: [number, number][];
  punchH: number;
  dieH: number;
  /** Die width at the top (for labels and framing). */
  width: number;
}

function stationTools(s: ToolStation, t: number, tools: ToolLibrary | null): StationTools {
  const up = s.upper ? tools?.get(s.upper) : undefined;
  const low = s.lower ? tools?.get(s.lower) : undefined;
  const v = dieOpening(s.lower, t);
  const width = Math.max(v ? v.v + 26 : 40, 40);
  const span = (p: [number, number][], i: number) => Math.max(...p.map((q) => q[i])) - Math.min(...p.map((q) => q[i]));
  const punch = up?.kind === "upper" ? (up.profile as [number, number][]) : punchProfile(!v);
  const die = low?.kind === "lower" ? (low.profile as [number, number][]) : dieProfile(v, width);
  return {
    punch,
    die,
    punchH: Math.max(...punch.map((q) => q[1])),
    dieH: -Math.min(...die.map((q) => q[1])),
    width: low?.kind === "lower" ? span(die, 0) : width,
  };
}

/** Part of a profile below height `h` (for the horns of horn segments). */
function clipBelow(profile: [number, number][], h: number): [number, number][] {
  const out: [number, number][] = [];
  for (let i = 0; i < profile.length; i++) {
    const a = profile[i];
    const b = profile[(i + 1) % profile.length];
    const ina = a[1] <= h;
    const inb = b[1] <= h;
    if (ina) out.push(a);
    if (ina !== inb) {
      const k = (h - a[1]) / (b[1] - a[1]);
      out.push([a[0] + (b[0] - a[0]) * k, h]);
    }
  }
  return out;
}

/** Extrudes the segments of one station side, with a joint between them, and their horns. */
function extrudeSide(profile: [number, number][], side: StationSide, mat: THREE.Material): THREE.Mesh[] {
  const segs = side.segments.length ? side.segments : [{ length: side.length, hornLength: 0, hornHeight: 0, cabinet: null }];
  const out: THREE.Mesh[] = [];
  let x = side.left;
  segs.forEach((g, i) => {
    const gap = segs.length > 1 ? 0.3 : 0;
    out.push(extrude(profile, x + (i ? gap : 0), x + g.length - (i < segs.length - 1 ? gap : 0), mat));
    if (g.hornLength && g.hornHeight > 0) {
      const horn = clipBelow(profile, g.hornHeight);
      if (horn.length >= 3) {
        const [h0, h1] = g.hornLength < 0 ? [x + g.hornLength, x] : [x + g.length, x + g.length + g.hornLength];
        out.push(extrude(horn, h0, h1, mat));
      }
    }
    x += g.length;
  });
  return out;
}

/** Extrudes a cross-section (machine z, y) along the bed from x0 to x1. */
function extrude(profile: [number, number][], x0: number, x1: number, mat: THREE.Material): THREE.Mesh {
  // Shape u = -z, v = y; extrusion along the bed (machine x). The mesh lives
  // in the machine frame (the parent group maps to the view).
  const shape = new THREE.Shape(profile.map(([z, y]) => new THREE.Vector2(-z, y)));
  const geo = new THREE.ExtrudeGeometry(shape, { depth: Math.max(x1 - x0, 0.1), bevelEnabled: false, curveSegments: 6 });
  const mesh = new THREE.Mesh(geo, mat);
  const m = new THREE.Matrix4().makeBasis(new THREE.Vector3(0, 0, -1), new THREE.Vector3(0, 1, 0), new THREE.Vector3(1, 0, 0));
  m.setPosition(x0, 0, 0);
  mesh.matrixAutoUpdate = false;
  mesh.matrix.copy(m);
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  return mesh;
}

function dieProfile(v: { v: number; angle: number } | null, width: number): [number, number][] {
  const b = width / 2;
  if (!v) return [[-b, -DIE_H], [b, -DIE_H], [b, 0], [-b, 0]];
  const half = v.v / 2;
  const depth = Math.min(half / Math.tan((v.angle * Math.PI) / 360), DIE_H - 12);
  const r = Math.min(half * 0.25, 3);
  return [
    [-b, -DIE_H], [b, -DIE_H], [b, 0],
    [half + r, 0], [half, -r * 0.6], [0, -depth], [-half, -r * 0.6], [-half - r, 0],
    [-b, 0],
  ];
}

function punchProfile(flat: boolean): [number, number][] {
  if (flat) return [[-14, 0], [14, 0], [14, PUNCH_H], [-14, PUNCH_H]];
  const tip = 0.6;
  return [
    [-tip, 0], [tip, 0], [6, 22], [7.5, 40], [7.5, 85], [16, 85], [16, PUNCH_H], [-16, PUNCH_H], [-16, 85], [-7.5, 85], [-7.5, 40], [-6, 22],
  ];
}

function label(text: string, cls: string): CSS2DObject {
  const el = document.createElement("div");
  el.className = `machine-tag ${cls}`;
  el.textContent = text;
  const obj = new CSS2DObject(el);
  obj.center.set(0.5, 1);
  return obj;
}

export class MachineScene {
  readonly group = new THREE.Group();
  /** Objects that belong in the camera frame (active station, fingers). */
  readonly focus = new THREE.Group();
  private tooling = new THREE.Group();
  private punches = new THREE.Group();
  private fingers = new THREE.Group();
  private labels: CSS2DObject[] = [];
  private steel: THREE.MeshStandardMaterial;
  private steelActive: THREE.MeshStandardMaterial;
  private frameMat: THREE.MeshStandardMaterial;
  private fingerMat: THREE.MeshStandardMaterial;
  private thickness: number;
  private activeStation: string | null = null;

  private tools: ToolLibrary | null;
  private bed!: THREE.Mesh;
  private beam!: THREE.Mesh;

  constructor(
    private program: Program,
    thickness: number,
    tools: ToolLibrary | null = null,
  ) {
    this.tools = tools;
    this.thickness = thickness;
    const std = (color: string, extra: THREE.MeshStandardMaterialParameters = {}) =>
      new THREE.MeshStandardMaterial({ color, metalness: 0.55, roughness: 0.38, ...extra });
    this.steel = std("#9aa4b5");
    this.steelActive = std("#c9d2e0", { emissive: new THREE.Color("#2b5fd9"), emissiveIntensity: 0.12 });
    this.frameMat = std("#3a414f", { metalness: 0.3, roughness: 0.6 });
    this.fingerMat = std("#ff8a1f", { metalness: 0.2, roughness: 0.45, emissive: new THREE.Color("#ff6a00"), emissiveIntensity: 0.25 });
    this.group.matrixAutoUpdate = false;
    this.group.matrix.copy(MACHINE_TO_VIEW);
    this.group.add(this.tooling, this.punches, this.fingers, this.focus);
    this.buildFrame();
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) o.geometry.dispose();
    });
    for (const l of this.labels) l.element.remove();
    for (const m of [this.steel, this.steelActive, this.frameMat, this.fingerMat]) m.dispose();
  }

  private buildFrame(): void {
    const stations = this.program.stations;
    const xs = stations.flatMap((s) => [s.left, s.left + s.length]);
    const bed = this.program.bedLength ?? (xs.length ? Math.max(...xs) + 200 : 2000);
    // Lower beam (bed) under the dies.
    this.bed = new THREE.Mesh(new THREE.BoxGeometry(bed, 40, 90), this.frameMat);
    this.bed.position.set(bed / 2, -DIE_H - 20, 0);
    this.bed.receiveShadow = true;
    this.tooling.add(this.bed);
    // Upper beam (moves with the punches).
    this.beam = new THREE.Mesh(new THREE.BoxGeometry(bed, 60, 70), this.frameMat);
    this.beam.position.set(bed / 2, PUNCH_H + 30, 0);
    this.punches.add(this.beam);
  }

  /** Shows the tools and back gauge of one program step. */
  setStep(step: ProgramStep): void {
    for (const l of this.labels) {
      l.removeFromParent();
      l.element.remove();
    }
    this.labels = [];
    const dispose = (g: THREE.Group, keep = 0) => {
      for (const o of g.children.slice(keep)) {
        g.remove(o);
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      }
    };
    dispose(this.tooling, 1);
    dispose(this.punches, 1);
    dispose(this.fingers);
    dispose(this.focus);

    const t = this.thickness;
    this.activeStation = step.station?.id ?? null;
    // Only the tool setup this step is bent with is on the machine.
    const setup = step.station?.setup ?? this.program.stations[0]?.setup ?? 0;
    const list: ToolStation[] = this.program.stations.filter((s) => s.setup === setup);
    // Without station data: a die under the bend.
    if (!list.length) {
      const xs = step.fingers.map((f) => f.pos[0]);
      const mid = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : (step.span[0] + step.span[1]) / 2;
      const sd = (tool: string | null): StationSide => ({ left: mid - 400, length: 800, tool, segments: [] });
      list.push({
        id: "_", setup: 0, left: mid - 400, length: 800, upperSide: sd(step.upperTool), lowerSide: sd(step.lowerTool), extensionSide: null,
        upper: step.upperTool, lower: step.lowerTool, upperSegments: [], lowerSegments: [], extension: null,
      });
      this.activeStation = "_";
    }
    let top = 0;
    let bottom = 0;
    for (const s of list) {
      const on = s.id === this.activeStation;
      const mat = on ? this.steelActive : this.steel;
      const tl = stationTools(s, t, this.tools);
      const dies = extrudeSide(tl.die, s.lowerSide, mat);
      const punches = extrudeSide(tl.punch, s.upperSide, mat);
      this.tooling.add(...dies);
      this.punches.add(...punches);
      let pt = tl.punchH;
      if (s.extensionSide) {
        // Punch extension between punch and upper beam.
        const h = Number(/-(\d+)$/.exec(s.extension ?? "")?.[1] ?? 60);
        const e = s.extensionSide;
        const ext = new THREE.Mesh(new THREE.BoxGeometry(e.length, h, 26), this.steel);
        ext.position.set(e.left + e.length / 2, pt + h / 2, 0);
        this.punches.add(ext);
        pt += h;
      }
      top = Math.max(top, pt);
      bottom = Math.max(bottom, tl.dieH);
      if (on) {
        const box = new THREE.Mesh(new THREE.BoxGeometry(s.length, 10, tl.width), mat);
        box.position.set(s.left + s.length / 2, -Math.min(tl.dieH, 60) / 2, 0);
        box.visible = false;
        this.focus.add(box);
        const lx = s.lowerSide.left + s.lowerSide.length / 2;
        const ux = s.upperSide.left + s.upperSide.length / 2;
        if (s.lower) this.addLabel(s.lower, "die", [lx, -Math.min(tl.dieH, 60), tl.width / 2], this.tooling, 0);
        if (s.upper) this.addLabel(s.upper, "punch", [ux, Math.min(tl.punchH, 120), 0], this.punches, 1);
      }
    }
    this.beam.position.y = top + 30;
    this.bed.position.y = -bottom - 20;

    // Back-gauge fingers: each finger has its own X (depth), R (height) and Z
    // (along the bed). The stop face is at z = -X, the finger reaches back to
    // the gauge bridge.
    const fingers = step.fingers.filter((f) => f.x !== null);
    const back = fingers.length ? Math.max(...fingers.map((f) => f.x!)) : 0;
    for (const f of fingers) {
      const [x, r, z] = f.pos;
      const g = new THREE.Group();
      const nose = Math.max(t + 5, 10);
      // Stepped stop finger: low stop nose in front, higher step behind.
      const profile: [number, number][] = [
        [0, -3], [0, nose], [-9, nose], [-9, nose + 16], [-22, nose + 16], [-30, nose + 26], [-70, nose + 26], [-70, -22], [-14, -22], [-8, -3],
      ];
      g.add(extrude(profile, -10, 10, this.fingerMat));
      // Arm back to the bridge (fingers move in X independently).
      const armLen = Math.max(back - f.x!, 0) + 40;
      const arm = new THREE.Mesh(new THREE.BoxGeometry(16, 14, armLen), this.frameMat);
      arm.position.set(0, nose + 8, -70 - armLen / 2);
      g.add(arm);
      g.position.set(x, r, z);
      this.fingers.add(g);
      const hit = new THREE.Mesh(new THREE.BoxGeometry(30, 50, 80), this.fingerMat);
      hit.position.set(x, r + 14, z - 35);
      hit.visible = false;
      this.focus.add(hit);
      const rTxt = f.r !== null && Math.abs(f.r) > 0.05 ? ` · R${f.index} ${fmt(f.r)}` : "";
      this.addLabel(`X${f.index} ${fmt(f.x!)}${rTxt}`, "gauge", [x, r + nose + 34, z - 20], this.fingers, 1);
    }
    if (fingers.length) {
      // Gauge bridge behind the fingers.
      const xs = fingers.map((g) => g.pos[0]);
      const span = Math.max(...xs) - Math.min(...xs) + 140;
      const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
      const bar = new THREE.Mesh(new THREE.BoxGeometry(span, 24, 24), this.frameMat);
      const r0 = Math.max(...fingers.map((f) => f.pos[1]));
      bar.position.set(mid, r0 + 18, -back - 120);
      this.fingers.add(bar);
    }
  }

  /** Puts the punch tip at height `y` (machine frame). */
  setPunch(y: number): void {
    this.punches.position.set(0, y, 0);
  }

  private addLabel(text: string, cls: string, at: [number, number, number], parent: THREE.Object3D, anchorY: number): void {
    const obj = label(text, cls);
    obj.center.set(0.5, anchorY);
    obj.position.set(at[0], at[1], at[2]);
    parent.add(obj);
    this.labels.push(obj);
  }
}
