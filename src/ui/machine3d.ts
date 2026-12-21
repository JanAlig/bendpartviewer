// Press brake scene for the bend program: the machine (side frames, table,
// ram with hydraulic cylinders, back gauge, control pendant),
// the tools of the current setup and the back-gauge fingers. A generic
// press brake, sized from the bed length of the machine in the file.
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
import type { ExtensionDef, MachineDef, PartDef } from "../core/machinelib.ts";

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
    const x0 = x + (i ? gap : 0);
    const x1 = x + g.length - (i < segs.length - 1 ? gap : 0);
    const h = Math.min(Math.abs(g.hornLength), g.length - 1);
    const horn = g.hornLength && g.hornHeight > 0 ? clipBelow(profile, g.hornHeight) : [];
    if (h > 0 && horn.length >= 3) {
      // Horn segment: the full length is at the tip; the body above the
      // horn height is shorter by the horn length (on the horn's side).
      if (g.hornLength < 0) {
        out.push(extrude(horn, x0, x0 + h, mat));
        out.push(extrude(profile, x0 + h, x1, mat));
      } else {
        out.push(extrude(profile, x0, x1 - h, mat));
        out.push(extrude(horn, x1 - h, x1, mat));
      }
    } else out.push(extrude(profile, x0, x1, mat));
    x += g.length;
  });
  return out;
}

/** Extrudes a cross-section (machine z, y) along the bed from x0 to x1. */
export function extrude(profile: [number, number][], x0: number, x1: number, mat: THREE.Material): THREE.Mesh {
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


// Machine body dimensions (mm, machine frame; die top at y = 0).
const FLOOR = -950;
const FRAME_T = 80;
const FRAME_GAP = 130; // side frame inner face to the bed end
const FRAME_TOP = 1750;
const FRAME_BACK = -1050;
const FRAME_FRONT = 320;
const THROAT_LOW = -260;
const THROAT_HIGH = 470;
const THROAT_DEPTH = -440;
const RAM_H = 640;
const GAUGE_Y = -70; // top of the back-gauge crossbar
const PARK_X = 600;

interface FingerUnit {
  group: THREE.Group; // finger + arm, at (Z, R, -X)
  /** Real finger model (BySoft back stop), placed by its reference point. */
  model: THREE.Group | null;
  def: MachineDef["backStops"][number] | null;
  arm: THREE.Mesh;
  carriage: THREE.Group; // on the crossbar, at (Z, GAUGE_Y, crossbar z)
  label: CSS2DObject;
  nose: number;
  labelOff: boolean;
}

interface GaugePos {
  x: number;
  r: number;
  z: number;
  on: boolean;
  ref: number;
}

export type MachineDetail = "machine" | "tools" | "part";

/** Text on the control pendant screen. */
export interface ScreenInfo {
  step: number;
  steps: number;
  angle: string;
  gauge: string[];
  tools: string;
  handling: string;
}

function roundedRect(w: number, h: number, r: number): THREE.Shape {
  const s = new THREE.Shape();
  const x = -w / 2;
  const y = -h / 2;
  s.moveTo(x + r, y);
  s.lineTo(x + w - r, y);
  s.quadraticCurveTo(x + w, y, x + w, y + r);
  s.lineTo(x + w, y + h - r);
  s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  s.lineTo(x + r, y + h);
  s.quadraticCurveTo(x, y + h, x, y + h - r);
  s.lineTo(x, y + r);
  s.quadraticCurveTo(x, y, x + r, y);
  return s;
}

/** Box with rounded edges (x, y, z sizes), centred. */
function roundBox(w: number, h: number, d: number, r: number, mat: THREE.Material): THREE.Mesh {
  const rr = Math.min(r, w / 2 - 0.1, h / 2 - 0.1);
  const geo = new THREE.ExtrudeGeometry(roundedRect(w, h, rr), { depth: d, bevelEnabled: false, curveSegments: 4 });
  geo.translate(0, 0, -d / 2);
  const m = new THREE.Mesh(geo, mat);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function box(w: number, h: number, d: number, mat: THREE.Material, x: number, y: number, z: number): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.BoxGeometry(w, h, d), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

function cylinder(r: number, h: number, mat: THREE.Material, x: number, y: number, z: number, seg = 40): THREE.Mesh {
  const m = new THREE.Mesh(new THREE.CylinderGeometry(r, r, h, seg), mat);
  m.position.set(x, y, z);
  m.castShadow = true;
  m.receiveShadow = true;
  return m;
}

/** Floor: dark epoxy with a fine grid and yellow-black safety marking around the machine. */
function floorTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = c.height = 512;
  const g = c.getContext("2d")!;
  g.fillStyle = "#3a3f47";
  g.fillRect(0, 0, 512, 512);
  // Speckle.
  for (let i = 0; i < 2600; i++) {
    g.fillStyle = `rgba(255,255,255,${Math.random() * 0.05})`;
    g.fillRect(Math.random() * 512, Math.random() * 512, 2, 2);
  }
  g.strokeStyle = "rgba(255,255,255,0.07)";
  g.lineWidth = 2;
  g.strokeRect(0, 0, 512, 512);
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

function hazardTexture(): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 256;
  c.height = 32;
  const g = c.getContext("2d")!;
  g.fillStyle = "#f2c200";
  g.fillRect(0, 0, 256, 32);
  g.fillStyle = "#1b1b1b";
  for (let x = -32; x < 256; x += 32) {
    g.beginPath();
    g.moveTo(x, 32);
    g.lineTo(x + 16, 32);
    g.lineTo(x + 48, 0);
    g.lineTo(x + 32, 0);
    g.fill();
  }
  const tex = new THREE.CanvasTexture(c);
  tex.wrapS = THREE.RepeatWrapping;
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}

/** Nameplate on the ram: app name and machine size, no maker's branding. */
function plateTexture(text: string, sub: string): THREE.CanvasTexture {
  const c = document.createElement("canvas");
  c.width = 1024;
  c.height = 160;
  const g = c.getContext("2d")!;
  g.fillStyle = "#e6e9ee";
  g.fillRect(0, 0, 1024, 160);
  g.fillStyle = "#ef3340";
  g.fillRect(0, 0, 18, 160);
  g.fillStyle = "#1d222b";
  g.font = "800 72px Inter, 'Segoe UI', sans-serif";
  g.textBaseline = "middle";
  g.fillText(text, 50, 66);
  g.fillStyle = "#5b6475";
  g.font = "600 34px Inter, 'Segoe UI', sans-serif";
  g.fillText(sub, 52, 128);
  const tex = new THREE.CanvasTexture(c);
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = 4;
  return tex;
}

export class MachineScene {
  readonly group = new THREE.Group();
  /** Objects that belong in the working-area camera frame (active station, fingers). */
  readonly focus = new THREE.Group();
  /** The whole machine (for the overview camera). */
  readonly body = new THREE.Group();
  private tooling = new THREE.Group();
  private punches = new THREE.Group();
  private ram = new THREE.Group();
  private ramInner = new THREE.Group();
  private gauge = new THREE.Group();
  private labels: CSS2DObject[] = [];
  private mats: THREE.Material[] = [];
  private floorMats: THREE.Material[] = [];
  private steel: THREE.MeshStandardMaterial;
  private steelActive: THREE.MeshStandardMaterial;
  private paint: THREE.MeshStandardMaterial;
  private cover: THREE.MeshStandardMaterial;
  private dark: THREE.MeshStandardMaterial;
  private chrome: THREE.MeshStandardMaterial;
  private fingerMat: THREE.MeshStandardMaterial;
  private glass!: THREE.MeshPhysicalMaterial;
  private ramMat!: THREE.MeshStandardMaterial;
  private accent: THREE.MeshStandardMaterial;
  private thickness: number;
  private activeStation: string | null = null;
  private tools: ToolLibrary | null;
  private bedLen: number;
  private dieRail!: THREE.Mesh;
  private table!: THREE.Group;
  private rods: { rod: THREE.Mesh; top: number }[] = [];
  private units: FingerUnit[] = [];
  private crossbar!: THREE.Group;
  private screenCtx: CanvasRenderingContext2D;
  private screenTex: THREE.CanvasTexture;
  private punchTop = PUNCH_H;
  private dieBottom = DIE_H;
  private dieTop = DIE_H;

  private machine: MachineDef | null;
  private exts: Map<string, ExtensionDef>;
  /** Real machine: frames, lower part and table stand on the floor (moved with the die height). */
  private standing = new THREE.Group();

  constructor(
    private program: Program,
    thickness: number,
    tools: ToolLibrary | null = null,
    machine: MachineDef | null = null,
    exts: Map<string, ExtensionDef> | null = null,
  ) {
    this.tools = tools;
    this.machine = machine;
    this.exts = exts ?? new Map();
    this.thickness = thickness;
    const std = (color: string, extra: THREE.MeshStandardMaterialParameters = {}) => {
      const m = new THREE.MeshStandardMaterial({ color, metalness: 0.55, roughness: 0.38, ...extra });
      this.mats.push(m);
      return m;
    };
    this.steel = std("#aab3c2", { metalness: 0.75, roughness: 0.3 });
    this.steelActive = std("#d3dbe8", { metalness: 0.75, roughness: 0.26, emissive: new THREE.Color("#2b5fd9"), emissiveIntensity: 0.1 });
    this.paint = std("#2c313a", { metalness: 0.35, roughness: 0.55 });
    this.cover = std("#d9dde3", { metalness: 0.15, roughness: 0.45 });
    this.dark = std("#16191f", { metalness: 0.3, roughness: 0.6 });
    this.chrome = std("#e8edf3", { metalness: 1, roughness: 0.12 });
    this.accent = std("#ef3340", { metalness: 0.3, roughness: 0.4 });
    this.glass = new THREE.MeshPhysicalMaterial({ color: "#9fc4e8", metalness: 0, roughness: 0.05, transparent: true, opacity: 0.28, depthWrite: false, side: THREE.DoubleSide });
    this.mats.push(this.glass);
    this.ramMat = std("#3b4350", { metalness: 0.45, roughness: 0.45 });
    // Back-gauge fingers: always gold.
    this.fingerMat = std("#e8b10e", { metalness: 0.85, roughness: 0.28, emissive: new THREE.Color("#7a5200"), emissiveIntensity: 0.22 });

    const xs = program.stations.flatMap((st) => [st.left, st.left + st.length]);
    this.bedLen = machine?.width ?? program.bedLength ?? (xs.length ? Math.max(...xs) + 300 : 2500);

    const c = document.createElement("canvas");
    c.width = 800;
    c.height = 500;
    this.screenCtx = c.getContext("2d")!;
    this.screenTex = new THREE.CanvasTexture(c);
    this.screenTex.colorSpace = THREE.SRGBColorSpace;

    this.group.matrixAutoUpdate = false;
    this.group.matrix.copy(MACHINE_TO_VIEW);
    this.ram.add(this.ramInner);
    this.group.add(this.body, this.tooling, this.punches, this.ram, this.gauge, this.focus);
    if (machine) this.buildRealBody(machine);
    else this.buildBody();
    this.buildGauge();
  }

  dispose(): void {
    this.group.traverse((o) => {
      if (o instanceof THREE.Mesh) {
        o.geometry.dispose();
        const m = o.material as THREE.MeshStandardMaterial;
        if (m.map && !this.mats.includes(m)) m.map.dispose();
      }
    });
    for (const l of this.labels) l.element.remove();
    for (const u of this.units) u.label.element.remove();
    for (const m of this.mats) m.dispose();
    this.screenTex.dispose();
  }

  // ---------------------------------------------------------------- body

  /**
   * Machine part model -> machine frame: x = c + ox, y = b + oy, z = -(a + oa).
   * Flat (CAD-like) shading, transparent shapes as glass.
   */
  private partMeshes(part: PartDef, mat: THREE.Material, ox: number, oy: number, oa: number, len = 0, cast = true): THREE.Group {
    const g = new THREE.Group();
    const m = new THREE.Matrix4().set(0, 0, 1, ox, 0, 1, 0, oy, -1, 0, 0, -oa, 0, 0, 0, 1);
    for (const md of part.meshes) {
      const geo = new THREE.BufferGeometry();
      geo.setAttribute("position", new THREE.BufferAttribute(md.positions, 3));
      geo.setIndex(new THREE.BufferAttribute(md.index, 1));
      const flat = geo.toNonIndexed();
      geo.dispose();
      flat.computeVertexNormals();
      const mesh = new THREE.Mesh(flat, md.transparency > 0 ? this.glass : mat);
      mesh.castShadow = cast && md.transparency === 0;
      mesh.receiveShadow = true;
      g.add(mesh);
    }
    if (!part.meshes.length && part.contour.length > 2 && len > 0) {
      // Only a 2D contour (a, b): extrude it along the bed. extrude() maps
      // profile (z, y) to the machine frame; the group matrix maps (a, b, c) again,
      // so build it directly in model coordinates: profile z = -a.
      const mesh = extrude(part.contour.map(([a, b]) => [-a, b] as [number, number]), 0, len, mat);
      // The shape is (u = a, v = b), extruded along w = c: model coordinates as they are.
      mesh.matrix.identity();
      mesh.castShadow = cast;
      g.add(mesh);
    }
    g.matrixAutoUpdate = false;
    g.matrix.copy(m);
    return g;
  }

  /**
   * The machine from its BySoft parts, put together by their contact points:
   * die on the table, table on the lower part, lower part on the floor, side
   * frames on the floor, upper part on the frames. The ram hangs on the punch.
   */
  private buildRealBody(def: MachineDef): void {
    const L = def.width;
    const b = this.body;
    b.add(this.standing);
    const st = this.standing; // table top at y = 0; moved down by the die height per setup
    type P = [number, number];
    const T = def.table;
    const tu: P = T?.upperContact ?? [0, 0];
    const tl: P = T?.lowerContact ?? [tu[0], tu[1] - (T?.height ?? 145)];
    // Depth d (towards the back) and height y of a point in the standing frame.
    const tableBottom = { d: tl[0] - tu[0], y: tl[1] - tu[1] };
    if (T) st.add(this.partMeshes(T, this.steel, 0, -tu[1], -tu[0], T.depth && T.depth > 0 ? T.depth : L, false));
    const Lw = def.lower;
    const lu: P = Lw?.upperContact ?? [tl[0], Lw ? Lw.max[1] : 0];
    const ll: P = Lw?.lowerContact ?? [lu[0], Lw ? Lw.min[1] : -830];
    const lowerOff = { d: -lu[0] + tableBottom.d, y: -lu[1] + tableBottom.y };
    if (Lw) st.add(this.partMeshes(Lw, this.cover, 0, lowerOff.y, lowerOff.d, L, false));
    const floor = { d: ll[0] + lowerOff.d, y: ll[1] + lowerOff.y };
    // Side frames: the left one's back cover reaches over to the right frame.
    const sfw = def.sideFrameWidth;
    const span = def.left ? Math.max(def.left.max[2] - sfw, sfw) : L - 2 * def.cylinderOffset - sfw;
    const leftX = (L - span - sfw) / 2;
    const rightX = leftX + span;
    let strutTop = { d: floor.d - 117.5, y: floor.y + 3315 };
    for (const [part, x] of [[def.left, leftX], [def.right, rightX]] as const) {
      if (!part) continue;
      const sl: P = part.lowerContact ?? [0, 0];
      const su: P = part.upperContact ?? [sl[0], part.max[1]];
      st.add(this.partMeshes(part, this.paint, x, floor.y - sl[1], floor.d - sl[0], sfw, false));
      strutTop = { d: floor.d - sl[0] + su[0], y: floor.y - sl[1] + su[1] };
    }
    if (def.upper) {
      const ul: P = def.upper.lowerContact ?? [0, 0];
      st.add(this.partMeshes(def.upper, this.cover, leftX, strutTop.y - ul[1], strutTop.d - ul[0], span + sfw, false));
    }
    // Ram (moves with the punches; y = 0 at the clamp line = top of the punch).
    if (def.beam) {
      const bl: P = def.beam.lowerContact ?? [0, 0];
      this.ramInner.add(this.partMeshes(def.beam, this.ramMat, 0, -bl[1], -bl[0], L));
    }
    // Floor and safety marking, foot switch, pendant (not part of the BySoft model).
    this.buildSurroundings(L, floor.y, st);
  }

  /** Workshop floor with safety marking, foot switch and control pendant. */
  private buildSurroundings(L: number, floorY: number, parent: THREE.Object3D): void {
    const floorTex = floorTexture();
    floorTex.repeat.set((L + 30000) / 500, 60);
    const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, metalness: 0.1, roughness: 0.85 });
    this.mats.push(floorMat);
    this.floorMats.push(floorMat);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(L + 30000, 30000), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(L / 2, floorY, -400);
    floor.receiveShadow = true;
    parent.add(floor);
    const hz = hazardTexture();
    const front = 1100;
    const back = -2400;
    const x0 = -900;
    const x1 = L + 900;
    const stripe = (len: number, x: number, z: number, along: "x" | "z") => {
      const t = hz.clone();
      t.needsUpdate = true;
      t.repeat.set(len / 220, 1);
      const m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.7 });
      this.mats.push(m);
      this.floorMats.push(m);
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(len, 70), m);
      mesh.rotation.x = -Math.PI / 2;
      if (along === "z") mesh.rotation.z = Math.PI / 2;
      mesh.position.set(x, floorY + 0.6, z);
      mesh.receiveShadow = true;
      parent.add(mesh);
    };
    stripe(x1 - x0, (x0 + x1) / 2, front, "x");
    stripe(x1 - x0, (x0 + x1) / 2, back, "x");
    stripe(front - back, x0, (front + back) / 2, "z");
    stripe(front - back, x1, (front + back) / 2, "z");
    const foot = new THREE.Group();
    foot.add(roundBox(300, 110, 260, 20, this.accent));
    foot.add(box(240, 18, 120, this.dark, 0, 50, 40));
    foot.position.set(L / 2 - 350, floorY + 55, 760);
    foot.rotation.y = 0.15;
    parent.add(foot);
    // Control pendant on a stand at the front left.
    const pendant = new THREE.Group();
    pendant.add(roundBox(640, 430, 70, 22, this.dark));
    const screenMat = new THREE.MeshBasicMaterial({ map: this.screenTex, toneMapped: false });
    this.mats.push(screenMat);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(580, 362), screenMat);
    screen.position.set(0, 8, 36);
    pendant.add(screen);
    pendant.add(box(640, 26, 60, this.accent, 0, -228, 0));
    const px = -420;
    const py = floorY + 1650;
    pendant.position.set(px, py, 560);
    pendant.rotation.set(-0.18, 0.5, 0);
    parent.add(pendant);
    parent.add(cylinder(30, py - floorY - 200, this.chrome, px, floorY + (py - floorY - 200) / 2, 520));
    parent.add(roundBox(420, 30, 420, 12, this.dark).translateX(px).translateY(floorY + 15).translateZ(520));
  }

  private buildBody(): void {
    const L = this.bedLen;
    const b = this.body;
    // Floor with a safety marking around the machine.
    const floorTex = floorTexture();
    floorTex.repeat.set((L + 30000) / 500, 60);
    const floorMat = new THREE.MeshStandardMaterial({ map: floorTex, metalness: 0.1, roughness: 0.85 });
    this.mats.push(floorMat);
    this.floorMats.push(floorMat);
    const floor = new THREE.Mesh(new THREE.PlaneGeometry(L + 30000, 30000), floorMat);
    floor.rotation.x = -Math.PI / 2;
    floor.position.set(L / 2, FLOOR, -400);
    floor.receiveShadow = true;
    b.add(floor);
    const hz = hazardTexture();
    const stripe = (len: number, x: number, z: number, along: "x" | "z") => {
      const t = hz.clone();
      t.needsUpdate = true;
      t.repeat.set(len / 220, 1);
      const m = new THREE.MeshStandardMaterial({ map: t, roughness: 0.7 });
      this.mats.push(m);
      this.floorMats.push(m);
      const mesh = new THREE.Mesh(new THREE.PlaneGeometry(len, 70), m);
      mesh.rotation.x = -Math.PI / 2;
      if (along === "z") mesh.rotation.z = Math.PI / 2;
      mesh.position.set(x, FLOOR + 0.6, z);
      mesh.receiveShadow = true;
      b.add(mesh);
    };
    const mx0 = -FRAME_GAP - FRAME_T - 350;
    const mx1 = L + FRAME_GAP + FRAME_T + 350;
    stripe(mx1 - mx0, (mx0 + mx1) / 2, 650, "x");
    stripe(mx1 - mx0, (mx0 + mx1) / 2, FRAME_BACK - 700, "x");
    stripe(650 - (FRAME_BACK - 700), mx0, (650 + FRAME_BACK - 700) / 2, "z");
    stripe(650 - (FRAME_BACK - 700), mx1, (650 + FRAME_BACK - 700) / 2, "z");

    // Side frames: C-shaped plates with a throat for long parts.
    const frameProfile: [number, number][] = [
      [FRAME_BACK, FLOOR], [FRAME_FRONT, FLOOR], [FRAME_FRONT, FLOOR + 60], [FRAME_FRONT - 40, FLOOR + 110],
      [FRAME_FRONT - 40, THROAT_LOW - 40], [FRAME_FRONT, THROAT_LOW],
      [-120, THROAT_LOW], [THROAT_DEPTH + 60, THROAT_LOW - 10], [THROAT_DEPTH, THROAT_LOW + 50],
      [THROAT_DEPTH, THROAT_HIGH - 60], [THROAT_DEPTH + 60, THROAT_HIGH], [FRAME_FRONT - 20, THROAT_HIGH],
      [FRAME_FRONT, THROAT_HIGH + 30], [FRAME_FRONT, FRAME_TOP - 140], [FRAME_FRONT - 140, FRAME_TOP],
      [FRAME_BACK + 120, FRAME_TOP], [FRAME_BACK, FRAME_TOP - 120],
    ];
    for (const x0 of [-FRAME_GAP - FRAME_T, L + FRAME_GAP]) {
      b.add(extrude(frameProfile, x0, x0 + FRAME_T, this.paint));
      // Red edge strip on the throat front and a cover on the outside.
      b.add(box(FRAME_T + 4, 18, 18, this.accent, x0 + FRAME_T / 2, THROAT_HIGH + 12, FRAME_FRONT - 12));
      const outside = x0 < 0 ? x0 - 3 : x0 + FRAME_T + 3;
      const coverPlate = box(6, FRAME_TOP - THROAT_HIGH - 200, FRAME_FRONT - FRAME_BACK - 300, this.cover, outside, (FRAME_TOP + THROAT_HIGH) / 2, (FRAME_FRONT + FRAME_BACK) / 2 - 40);
      b.add(coverPlate);
    }
    // Top cross member and back cover between the frames.
    b.add(box(L + 2 * FRAME_GAP, 140, 220, this.paint, L / 2, FRAME_TOP - 70, FRAME_BACK + 200));
    b.add(box(L + 2 * FRAME_GAP, 900, 12, this.dark, L / 2, FRAME_TOP - 600, FRAME_BACK + 60));

    // Table (lower beam): steel plate between the frames, front cover, die rail.
    this.table = new THREE.Group();
    const tableTop = -DIE_H - 40;
    const plate = box(L + 2 * FRAME_GAP, tableTop - FLOOR, 90, this.paint, L / 2, (tableTop + FLOOR) / 2, 0);
    const front = box(L + 2 * FRAME_GAP - 40, tableTop - FLOOR - 220, 14, this.cover, L / 2, (tableTop + FLOOR) / 2 - 40, 52);
    const strip = box(L + 2 * FRAME_GAP - 40, 16, 16, this.accent, L / 2, tableTop - 120, 60);
    const toe = box(L + 2 * FRAME_GAP - 40, 120, 160, this.dark, L / 2, FLOOR + 60, 60);
    this.table.add(plate, front, strip, toe);
    b.add(this.table);
    this.dieRail = box(L + 40, 40, 100, this.steel, L / 2, -DIE_H - 20, 0);
    b.add(this.dieRail);

    // Ram (upper beam), moves with the punches; its parts sit on the punch clamp line (ramInner.y = punch top).
    const r = this.ramInner;
    const clampLine = 0;
    r.add(box(L + 60, 48, 100, this.steel, L / 2, clampLine + 24, 0)); // clamp rail
    for (let x = 80; x < L - 40; x += 200) {
      r.add(box(70, 42, 22, this.dark, x, clampLine + 30, 58)); // clamps (front)
      r.add(box(18, 10, 8, this.accent, x, clampLine + 40, 72)); // clamp levers
    }
    const ram = box(L + 2 * FRAME_GAP - 30, RAM_H, 90, this.paint, L / 2, clampLine + 48 + RAM_H / 2, 0);
    r.add(ram);
    // Front cover of the ram with the nameplate.
    const coverH = RAM_H - 140;
    r.add(box(L + 2 * FRAME_GAP - 80, coverH, 12, this.cover, L / 2, clampLine + 48 + 70 + coverH / 2, 52));
    const plateMat = new THREE.MeshStandardMaterial({ map: plateTexture("BPV PRESS", `${Math.round(L)} mm`), metalness: 0.1, roughness: 0.5 });
    this.mats.push(plateMat);
    const name = new THREE.Mesh(new THREE.PlaneGeometry(520, 81), plateMat);
    name.position.set(L / 2, clampLine + 48 + 70 + coverH - 90, 58.5);
    r.add(name);
    r.add(box(L + 2 * FRAME_GAP - 80, 16, 16, this.accent, L / 2, clampLine + 48 + 70 + coverH + 10, 56));
    // Hydraulic cylinders above the ram ends (bodies fixed, rods follow the ram).
    const cylTop = FRAME_TOP - 140;
    const cylBottom = cylTop - 520;
    for (const x of [60, L - 60]) {
      b.add(cylinder(115, cylTop - cylBottom, this.paint, x, (cylTop + cylBottom) / 2, -10));
      b.add(cylinder(125, 30, this.dark, x, cylBottom + 15, -10));
      b.add(cylinder(125, 30, this.dark, x, cylTop - 15, -10));
      const rod = cylinder(55, 1, this.chrome, x, 0, -10, 32);
      b.add(rod);
      this.rods.push({ rod, top: cylBottom });
      // Ram end block with the guide in the frame.
      r.add(box(160, 220, 150, this.dark, x, clampLine + 48 + RAM_H - 110, 0));
    }

    // Back-gauge guide rails along X (in the frames, behind the table).
    for (const x of [-FRAME_GAP + 50, L + FRAME_GAP - 50]) {
      b.add(box(80, 70, -FRAME_BACK - 120, this.paint, x, GAUGE_Y - 75, (FRAME_BACK + 120) / 2 - 60));
      b.add(box(34, 16, -FRAME_BACK - 140, this.steel, x, GAUGE_Y - 32, (FRAME_BACK + 120) / 2 - 60));
    }

    // Control pendant on a swivel arm from the left frame.
    const px = -FRAME_GAP - FRAME_T - 420;
    const arm = new THREE.Group();
    arm.add(box(60, 60, 60, this.dark, -FRAME_GAP - FRAME_T - 40, THROAT_HIGH + 520, FRAME_FRONT - 60));
    arm.add(box(420, 50, 50, this.cover, -FRAME_GAP - FRAME_T - 250, THROAT_HIGH + 520, FRAME_FRONT - 60));
    arm.add(cylinder(22, 420, this.chrome, px, THROAT_HIGH + 310, FRAME_FRONT - 60));
    const pendant = new THREE.Group();
    pendant.add(roundBox(640, 430, 70, 22, this.dark));
    const screenMat = new THREE.MeshBasicMaterial({ map: this.screenTex, toneMapped: false });
    this.mats.push(screenMat);
    const screen = new THREE.Mesh(new THREE.PlaneGeometry(580, 362), screenMat);
    screen.position.set(0, 8, 36);
    pendant.add(screen);
    pendant.add(box(640, 26, 60, this.accent, 0, -228, 0));
    pendant.position.set(px, THROAT_HIGH + 60, FRAME_FRONT + 40);
    pendant.rotation.set(-0.18, 0.42, 0);
    arm.add(pendant);
    b.add(arm);

    // Foot switch on the floor in front.
    const foot = new THREE.Group();
    foot.add(roundBox(300, 110, 260, 20, this.accent));
    foot.add(box(240, 18, 120, this.dark, 0, 50, 40));
    foot.position.set(L / 2 - 350, FLOOR + 55, 760);
    foot.rotation.y = 0.15;
    b.add(foot);
    b.add(box(10, 10, 900, this.dark, L / 2 - 350, FLOOR + 5, 300));
  }

  // ---------------------------------------------------------------- back gauge

  private buildGauge(): void {
    const L = this.bedLen;
    const real = this.machine?.backStops.length ? this.machine : null;
    this.crossbar = new THREE.Group();
    if (real) {
      // Gauge bridge between the side frames.
      const x0 = real.cylinderOffset + real.sideFrameWidth + 20;
      const x1 = L - real.cylinderOffset - real.sideFrameWidth - 20;
      this.crossbar.add(box(x1 - x0, 90, 110, this.ramMat, (x0 + x1) / 2, 0, 0));
      this.crossbar.add(box(x1 - x0, 12, 36, this.steel, (x0 + x1) / 2, 51, 20));
      this.crossbar.add(box(x1 - x0, 8, 8, this.accent, (x0 + x1) / 2, 20, 57));
    } else {
      const span = L + 2 * FRAME_GAP - 100;
      this.crossbar.add(box(span, 110, 120, this.paint, L / 2, GAUGE_Y - 55, 0));
      this.crossbar.add(box(span, 14, 40, this.steel, L / 2, GAUGE_Y + 7, 30)); // linear guide
      this.crossbar.add(box(span, 10, 10, this.accent, L / 2, GAUGE_Y - 20, 62));
      for (const x of [-FRAME_GAP + 50, L + FRAME_GAP - 50]) this.crossbar.add(box(110, 150, 180, this.dark, x, GAUGE_Y - 40, 0));
    }
    this.gauge.add(this.crossbar);
    const count = Math.max(real?.backStops.length ?? 2, ...this.program.steps.map((s) => s.fingers.length));
    for (let i = 0; i < count; i++) {
      const nose = Math.max(this.thickness + 5, 10);
      const group = new THREE.Group();
      const def = real?.backStops[i] ?? null;
      let model: THREE.Group | null = null;
      let arm: THREE.Mesh;
      const carriage = new THREE.Group();
      if (def) {
        // BySoft finger model (a, b, c) -> (x = c, y = b, z = -a); placed by its reference point.
        model = this.partMeshes(def.model, this.fingerMat, 0, 0, 0);
        // Colours by the model's shapes: stop nose orange, finger body steel, holder dark.
        // The whole finger in gold, so the back gauge stands out.
        model.children.forEach((m) => ((m as THREE.Mesh).material = this.fingerMat));
        const holder = new THREE.Group();
        holder.add(model);
        group.add(holder);
        arm = box(1, 1, 1, this.steel, 0, 0, 0);
        arm.visible = false;
        group.add(arm);
        carriage.add(box(140, 70, 120, this.steel, 0, 0, 0));
      } else {
        // Stepped stop finger: low nose in front, higher step behind.
        const profile: [number, number][] = [
          [0, -3], [0, nose], [-9, nose], [-9, nose + 16], [-22, nose + 16], [-30, nose + 26], [-70, nose + 26], [-70, -22], [-14, -22], [-8, -3],
        ];
        group.add(extrude(profile, -10, 10, this.fingerMat));
        group.add(box(34, 60, 40, this.fingerMat, 0, nose - 2, -90));
        arm = box(26, 26, 1, this.fingerMat, 0, nose - 10, 0);
        group.add(arm);
        carriage.add(roundBox(110, 90, 130, 10, this.cover));
        carriage.children[0].position.set(0, 45 + 14, 0);
        carriage.add(box(112, 10, 132, this.accent, 0, 104, 0));
        carriage.add(box(40, 200, 40, this.steel, 0, 120, 50)); // R axis column
      }
      const el = document.createElement("div");
      el.className = "machine-tag gauge";
      const label = new CSS2DObject(el);
      label.center.set(0.5, 1);
      group.add(label);
      this.gauge.add(group, carriage);
      this.units.push({ group, model, def, arm, carriage, label, nose, labelOff: false });
    }
  }

  /** Finger positions of a step (unused units parked at the side). */
  private gaugeOf(step: ProgramStep): GaugePos[] {
    const used = step.fingers.filter((f) => f.x !== null);
    return this.units.map((u, i) => {
      // Finger n of the file drives back stop n of the machine.
      const f = used.find((g) => g.index === i + 1) ?? (u.def ? undefined : used[i]);
      if (f) return { x: f.x!, r: f.r ?? 0, z: f.pos[0], on: true, ref: f.refIndex ?? 0 };
      return { x: PARK_X, r: 0, z: i === 0 ? 300 : this.bedLen - 300 * i, on: false, ref: 0 };
    });
  }

  /** Places the back gauge: `from` -> `to` blended by k (0..1). */
  setGaugeBlend(from: ProgramStep | null, to: ProgramStep, k: number): void {
    const b = this.gaugeOf(to);
    const a = from ? this.gaugeOf(from) : b;
    const pos = b.map((p, i) => ({
      x: a[i].x + (p.x - a[i].x) * k,
      r: a[i].r + (p.r - a[i].r) * k,
      z: a[i].z + (p.z - a[i].z) * k,
      on: k < 0.5 ? a[i].on : p.on,
      ref: k < 0.5 ? a[i].ref : p.ref,
    }));
    this.placeGauge(pos);
  }

  /**
   * Reference point of a finger that touches the sheet. Points far back on the
   * finger (e.g. the support on top of it) are no stop for the edge: the
   * nearest stop face at the same height is used instead.
   */
  private contactRef(u: FingerUnit, index: number): { a: number; b: number; c: number } {
    const refs = u.def?.refs ?? [];
    const r = refs[index] ?? refs[0];
    if (!r) return { a: 0, b: 0, c: 0 };
    if (r.stop || r.a <= 60) return r;
    const stops = refs.filter((x) => x.stop);
    if (!stops.length) return r;
    return stops.reduce((best, x) => (Math.abs(x.b - r.b) < Math.abs(best.b - r.b) ? x : best), stops[0]);
  }

  private placeGauge(pos: GaugePos[]): void {
    if (this.units.some((u) => u.def)) {
      // Real fingers: the reference point sits at (Z, R, -X); the bridge is behind the longest finger.
      let back = 0;
      let height = 0;
      pos.forEach((p, i) => {
        const u = this.units[i];
        const ref = this.contactRef(u, p.ref);
        u.group.position.set(p.z, p.r, -p.x);
        u.model?.parent?.position.set(-ref.c, -ref.b, ref.a);
        if (u.def) {
          back = Math.max(back, p.x - ref.a + u.def.model.max[0]);
          height = Math.max(height, p.r - ref.b + (u.def.model.min[1] + u.def.model.max[1]) / 2);
        }
        u.label.position.set(0, (u.def ? u.def.model.max[1] - ref.b : u.nose) + 30, -20);
        u.label.visible = p.on && !u.labelOff;
      });
      this.crossbar.position.set(0, height, -back - 55);
      pos.forEach((p, i) => {
        const u = this.units[i];
        const ref = this.contactRef(u, p.ref);
        const w = u.def ? u.def.model.max[2] - u.def.model.min[2] : 0;
        u.carriage.position.set(p.z - ref.c + w / 2, height + 70, -back - 55);
      });
      return;
    }
    const back = Math.max(...pos.map((p) => p.x)) + 150;
    this.crossbar.position.z = -back;
    pos.forEach((p, i) => {
      const u = this.units[i];
      u.group.position.set(p.z, p.r, -p.x);
      u.carriage.position.set(p.z, GAUGE_Y, -back);
      // Arm from the finger holder back to the carriage.
      const len = Math.max(back - p.x - 110 - 65, 1);
      u.arm.scale.z = len;
      u.arm.position.z = -110 - len / 2;
      u.label.visible = p.on && !u.labelOff;
    });
  }

  // ---------------------------------------------------------------- per step

  /** Shows the tools and back gauge of one program step. */
  setStep(step: ProgramStep, screen?: ScreenInfo): void {
    for (const l of this.labels) {
      l.removeFromParent();
      l.element.remove();
    }
    this.labels = [];
    const clear = (g: THREE.Group) => {
      for (const o of [...g.children]) {
        g.remove(o);
        if (o instanceof THREE.Mesh) o.geometry.dispose();
      }
    };
    clear(this.tooling);
    clear(this.punches);
    clear(this.focus);

    const t = this.thickness;
    this.activeStation = step.station?.id ?? null;
    // Only the tool setup this step is bent with is on the machine.
    const setup = step.station?.setup ?? this.program.stations[0]?.setup ?? 0;
    const list: ToolStation[] = this.program.stations.filter((s) => s.setup === setup);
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
    let dieTop = 0;
    for (const s of list) {
      const on = s.id === this.activeStation;
      const mat = on ? this.steelActive : this.steel;
      const tl = stationTools(s, t, this.tools);
      this.tooling.add(...extrudeSide(tl.die, s.lowerSide, mat));
      this.punches.add(...extrudeSide(tl.punch, s.upperSide, mat));
      let pt = tl.punchH;
      if (s.extensionSide) {
        const e = s.extensionSide;
        const ext = s.extension ? this.exts.get(s.extension) : undefined;
        if (ext) {
          // Real punch holder / extension: its top at the ram, the punch hangs `mounting` below.
          const prof = ext.contour.map(([x, y]) => [-x, y + pt + ext.mounting] as [number, number]);
          this.punches.add(...extrudeSide(prof, e, this.steel));
          pt += ext.mounting;
        } else {
          const h = Number(/-(\d+)$/.exec(s.extension ?? "")?.[1] ?? 60);
          this.punches.add(box(e.length, h, 26, this.steel, e.left + e.length / 2, pt + h / 2, 0));
          pt += h;
        }
      }
      top = Math.max(top, pt);
      bottom = Math.max(bottom, tl.dieH);
      // Height of the die above the table (to its seat; the tang goes into the table).
      const shape = s.lower ? this.tools?.get(s.lower) : undefined;
      dieTop = Math.max(dieTop, shape?.kind === "lower" ? shape.height : tl.dieH);
      if (on) {
        const fb = new THREE.Mesh(new THREE.BoxGeometry(s.length, 10, tl.width), mat);
        fb.position.set(s.left + s.length / 2, -Math.min(tl.dieH, 60) / 2, 0);
        fb.visible = false;
        this.focus.add(fb);
        const lx = s.lowerSide.left + s.lowerSide.length / 2;
        const ux = s.upperSide.left + s.upperSide.length / 2;
        if (s.lower) this.addLabel(s.lower, "die", [lx, -Math.min(tl.dieH, 60), tl.width / 2], this.tooling, 0);
        if (s.upper) this.addLabel(s.upper, "punch", [ux, Math.min(tl.punchH, 120), 0], this.punches, 1);
      }
    }
    this.punchTop = top || PUNCH_H;
    this.dieBottom = bottom || DIE_H;
    this.dieTop = dieTop || DIE_H;
    // Table (and the machine standing on the floor) follow the die height of this setup.
    if (this.machine) this.standing.position.y = -this.dieTop;
    else {
      this.dieRail.position.y = -this.dieBottom - 20;
      this.table.position.y = -(this.dieBottom - DIE_H);
    }
    this.ramInner.position.y = this.punchTop;

    // Back gauge labels and position.
    const used = step.fingers.filter((f) => f.x !== null);
    const same = used.every((f) => fmt(f.x!) === fmt(used[0].x!) && fmt(f.r ?? 0) === fmt(used[0].r ?? 0));
    this.units.forEach((u, i) => {
      const f = used[i];
      if (!f) return;
      // Same X for all fingers: one label is enough.
      u.labelOff = same && i > 0;
      const no = same ? "" : String(f.index);
      const rTxt = f.r !== null && Math.abs(f.r) > 0.05 ? ` · R${no} ${fmt(f.r)}` : "";
      u.label.element.textContent = `X${no} ${fmt(f.x!)}${rTxt}`;
      if (!u.def) u.label.position.set(0, u.nose + 40, -20);
      const hit = new THREE.Mesh(new THREE.BoxGeometry(30, 50, 90), this.fingerMat);
      hit.position.set(f.pos[0], (f.r ?? 0) + 14, -f.x! - 40);
      hit.visible = false;
      this.focus.add(hit);
    });
    this.setGaugeBlend(null, step, 1);
    if (screen) this.drawScreen(screen);
  }

  /**
   * Section view: cut the machine (not the part) at machine x = `x`, keeping
   * everything left of it, so the side view looks into the tools. null = off.
   */
  setSection(x: number | null): void {
    const planes = x === null ? [] : [new THREE.Plane(new THREE.Vector3(-1, 0, 0), x)];
    for (const m of this.mats) {
      if (this.floorMats.includes(m)) continue;
      m.clippingPlanes = planes;
      m.clipShadows = true;
      m.needsUpdate = true;
    }
  }

  /**
   * How much of the machine is shown: everything, only the tools and the
   * back-stop fingers, or nothing but the part.
   */
  setDetail(detail: MachineDetail): void {
    const all = detail === "machine";
    const tools = detail !== "part";
    this.body.visible = all;
    this.ram.visible = all;
    this.crossbar.visible = all;
    for (const u of this.units) {
      u.carriage.visible = all;
      u.group.visible = tools;
    }
    this.tooling.visible = tools;
    this.punches.visible = tools;
  }

  /** Puts the punch tip at height `y` (machine frame); the ram and cylinder rods follow. */
  setPunch(y: number): void {
    this.punches.position.set(0, y, 0);
    this.ram.position.set(0, y, 0);
    const ramTop = y + this.punchTop + 48 + RAM_H;
    for (const { rod, top } of this.rods) {
      const len = Math.max(top - ramTop, 1);
      rod.scale.y = len;
      rod.position.y = ramTop + len / 2;
    }
  }

  private drawScreen(info: ScreenInfo): void {
    const g = this.screenCtx;
    const W = 800;
    const H = 500;
    const bg = g.createLinearGradient(0, 0, 0, H);
    bg.addColorStop(0, "#0f1724");
    bg.addColorStop(1, "#0a0f18");
    g.fillStyle = bg;
    g.fillRect(0, 0, W, H);
    g.fillStyle = "#ef3340";
    g.fillRect(0, 0, W, 56);
    g.fillStyle = "#fff";
    g.font = "800 30px Inter, 'Segoe UI', sans-serif";
    g.textBaseline = "middle";
    g.fillText(`BPV  ·  ${info.step} / ${info.steps}`, 24, 29);
    g.textAlign = "right";
    g.font = "600 24px Inter, 'Segoe UI', sans-serif";
    g.fillText(info.handling, W - 24, 29);
    g.textAlign = "left";
    g.fillStyle = "#8ea0bd";
    g.font = "600 22px Inter, 'Segoe UI', sans-serif";
    g.fillText("∠", 30, 110);
    g.fillStyle = "#fff";
    g.font = "800 64px Inter, 'Segoe UI', sans-serif";
    g.fillText(info.angle, 70, 112);
    g.fillStyle = "#e8b10e";
    g.font = "800 52px Inter, 'Segoe UI', sans-serif";
    info.gauge.slice(0, 3).forEach((line, i) => g.fillText(line, 30, 200 + i * 64));
    g.fillStyle = "#c9d4e5";
    g.font = "600 26px Inter, 'Segoe UI', sans-serif";
    g.fillText(info.tools, 30, H - 40);
    g.fillStyle = "#5d6b82";
    g.font = "600 16px Inter, 'Segoe UI', sans-serif";
    g.textAlign = "right";
    g.fillText("developed by Jan Alig", W - 24, H - 12);
    g.textAlign = "left";
    // Step bar.
    const n = Math.max(info.steps, 1);
    const w = (W - 60) / n;
    for (let i = 0; i < n; i++) {
      g.fillStyle = i + 1 < info.step ? "#3b4a63" : i + 1 === info.step ? "#ef3340" : "#1d2738";
      g.fillRect(30 + i * w + 2, H - 96, w - 4, 16);
    }
    this.screenTex.needsUpdate = true;
  }

  private addLabel(text: string, cls: string, at: [number, number, number], parent: THREE.Object3D, anchorY: number): void {
    const obj = label(text, cls);
    obj.center.set(0.5, anchorY);
    obj.position.set(at[0], at[1], at[2]);
    parent.add(obj);
    this.labels.push(obj);
  }
}
