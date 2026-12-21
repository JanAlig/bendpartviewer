// Press brake scene for the bend program: dies and punches on their tool
// stations, the bed, the upper beam and the back-gauge fingers.
//
// Machine frame (see core/program.ts): x along the bed, y up (0 = top of the
// die), z towards the operator. The 3D view is z-up with the operator looking
// along +y, so machine (x, y, z) is shown at view (x, -z, y).

import * as THREE from "three";
import { CSS2DObject } from "three/addons/renderers/CSS2DRenderer.js";
import type { Program, ProgramStep } from "../core/program.ts";
import type { ToolStation } from "../core/model.ts";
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
  /** True if the shapes come from the BySoft library. */
  real: boolean;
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
    real: !!(up || low),
  };
}

/** Extrudes the tool segments of a station, with a small joint between them. */
function extrudeSegments(profile: [number, number][], left: number, length: number, segments: number[], mat: THREE.Material): THREE.Mesh[] {
  const total = segments.reduce((a, b) => a + b, 0);
  if (segments.length < 2 || Math.abs(total - length) > 0.5) return [extrude(profile, left, left + length, mat)];
  const out: THREE.Mesh[] = [];
  let x = left;
  for (const l of segments) {
    out.push(extrude(profile, x + 0.25, x + l - 0.25, mat));
    x += l;
  }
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
  private steelIdle: THREE.MeshStandardMaterial;
  private frameMat: THREE.MeshStandardMaterial;
  private fingerMat: THREE.MeshStandardMaterial;
  private thickness: number;
  private activeStation: string | null = null;

  private tools: ToolLibrary | null;
  private punchTop = PUNCH_H;
  private dieBottom = DIE_H;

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
    this.steelIdle = std("#6c7585", { transparent: true, opacity: 0.4, depthWrite: false });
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
    for (const m of [this.steel, this.steelActive, this.steelIdle, this.frameMat, this.fingerMat]) m.dispose();
  }

  private buildFrame(): void {
    const stations = this.program.stations;
    if (stations.length) {
      const all = stations.map((st) => stationTools(st, this.thickness, this.tools));
      this.punchTop = Math.max(...all.map((x) => x.punchH));
      this.dieBottom = Math.max(...all.map((x) => x.dieH));
    }
    const xs = stations.flatMap((s) => [s.left, s.left + s.length]);
    const bed = this.program.bedLength ?? (xs.length ? Math.max(...xs) + 200 : 2000);
    // Lower beam (bed) under the dies.
    const bedMesh = new THREE.Mesh(new THREE.BoxGeometry(bed, 40, 90), this.frameMat);
    bedMesh.position.set(bed / 2, -this.dieBottom - 20, 0);
    bedMesh.receiveShadow = true;
    this.tooling.add(bedMesh);
    // Upper beam (moves with the punches).
    const beam = new THREE.Mesh(new THREE.BoxGeometry(bed, 60, 70), this.frameMat);
    beam.position.set(bed / 2, this.punchTop + 30, 0);
    this.punches.add(beam);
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
    const active = step.station?.id ?? null;
    this.activeStation = active;
    const list: ToolStation[] = [...this.program.stations];
    // Without station data: a die under the bend.
    if (!list.length) {
      const xs = step.fingers.map((f) => f.pos[0]);
      const mid = xs.length ? (Math.min(...xs) + Math.max(...xs)) / 2 : 0;
      list.push({ id: "_", setup: 0, left: mid - 400, length: 800, upper: step.upperTool, lower: step.lowerTool, upperSegments: [], lowerSegments: [], extension: null });
      this.activeStation = "_";
    }
    for (const s of list) {
      const on = s.id === this.activeStation;
      const mat = on ? this.steelActive : this.steelIdle;
      const tl = stationTools(s, t, this.tools);
      const dies = extrudeSegments(tl.die, s.left, s.length, s.lowerSegments, mat);
      const punches = extrudeSegments(tl.punch, s.left, s.length, s.upperSegments, mat);
      for (const m of [...dies, ...punches]) m.castShadow = on;
      this.tooling.add(...dies);
      this.punches.add(...punches);
      if (on) {
        const box = new THREE.Mesh(new THREE.BoxGeometry(s.length, 10, tl.width), mat);
        box.position.set(s.left + s.length / 2, -Math.min(tl.dieH, 60) / 2, 0);
        box.visible = false;
        this.focus.add(box);
        if (s.lower) this.addLabel(s.lower, "die", [s.left + s.length / 2, -Math.min(tl.dieH, 60), tl.width / 2], this.tooling, 0);
        if (s.upper) this.addLabel(s.upper, "punch", [s.left + s.length / 2, Math.min(tl.punchH, 120), 0], this.punches, 1);
      }
    }

    // Back-gauge fingers: the stop face is at z = -X, the finger reaches back.
    const fingers = step.fingers.filter((f) => f.x !== null);
    for (const f of fingers) {
      const [x, r, z] = f.pos;
      // Typical back-gauge finger: low stop nose in front, body behind.
      const g = new THREE.Group();
      const nose = Math.max(t + 6, 12);
      const profile: [number, number][] = [
        [0, -2], [0, nose], [-14, nose], [-20, nose + 14], [-75, nose + 14], [-75, -18], [-20, -18], [-14, -2],
      ];
      const body = extrude(profile, -11, 11, this.fingerMat);
      g.add(body);
      g.position.set(x, r, z);
      this.fingers.add(g);
      const hit = new THREE.Mesh(new THREE.BoxGeometry(30, 40, 70), this.fingerMat);
      hit.position.set(x, r + 14, z - 30);
      hit.visible = false;
      this.focus.add(hit);
    }
    if (fingers.length) {
      const f = fingers[0];
      const rTxt = f.r && Math.abs(f.r) > 0.05 ? `   R ${fmt(f.r)}` : "";
      const xs = fingers.map((g) => g.pos[0]);
      const mid = (Math.min(...xs) + Math.max(...xs)) / 2;
      this.addLabel(`X ${fmt(f.x!)}${rTxt}`, "gauge", [mid, f.pos[1] + 52, f.pos[2] - 30], this.fingers, 1);
      // Gauge bridge behind the fingers.
      const span = Math.max(...xs) - Math.min(...xs) + 80;
      const bar = new THREE.Mesh(new THREE.BoxGeometry(span, 14, 14), this.frameMat);
      bar.position.set(mid, f.pos[1] + 10, f.pos[2] - 70);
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
