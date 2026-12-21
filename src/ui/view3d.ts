// 3D view of the folded part (three.js).

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { CSS2DObject, CSS2DRenderer } from "three/addons/renderers/CSS2DRenderer.js";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import type { FoldModel, GroupKind } from "../core/fold.ts";
import { APPROACH, PUNCH_LIFT, type Program, type ProgramStep } from "../core/program.ts";
import { MACHINE_TO_VIEW, MachineScene, type MachineDetail, type ScreenInfo } from "./machine3d.ts";
import type { ToolLibrary } from "../core/tools.ts";
import type { ExtensionDef, MachineDef } from "../core/machinelib.ts";

export interface View3DColors {
  top: string;
  bottom: string;
  side: string;
  radius: string;
}

export type ViewPreset = "iso" | "front" | "top" | "right" | "machine" | "overview";
export type Projection = "persp" | "ortho";

interface GroupMesh {
  kind: GroupKind;
  bendId: string | null;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
}

interface Tag {
  bendId: string;
  mapIdx: number;
  x: number;
  y: number;
  z: number;
  obj: CSS2DObject;
}

const DIRS: Record<ViewPreset, THREE.Vector3> = {
  iso: new THREE.Vector3(0.62, -1, 0.72),
  front: new THREE.Vector3(0, -1, 0.0001),
  top: new THREE.Vector3(0, -0.004, 1),
  right: new THREE.Vector3(1, 0, 0.0001),
  // Operator's view at the press brake: from the front, a little above and left.
  machine: new THREE.Vector3(-0.85, -1, 0.42),
  // The whole press brake, from the front left.
  overview: new THREE.Vector3(-0.75, -1, 0.5),
};

const rigidToMatrix = (p: { r: number[]; t: number[] }) =>
  new THREE.Matrix4().set(p.r[0], p.r[1], p.r[2], p.t[0], p.r[3], p.r[4], p.r[5], p.t[1], p.r[6], p.r[7], p.r[8], p.t[2], 0, 0, 0, 1);

export class View3D {
  readonly renderer: THREE.WebGLRenderer;
  private labels: CSS2DRenderer;
  private scene = new THREE.Scene();
  private persp: THREE.PerspectiveCamera;
  private ortho: THREE.OrthographicCamera;
  private camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  private controls: OrbitControls;
  private root = new THREE.Group();
  private meshes: GroupMesh[] = [];
  private edges: THREE.LineSegments | null = null;
  private tags: Tag[] = [];
  private model: FoldModel | null = null;
  private progress = 1;
  private materials: Record<"top" | "bottom" | "side" | "radius", THREE.MeshStandardMaterial>;
  private highlightMat: THREE.MeshStandardMaterial;
  private highlight: string | null = null;
  private hover: string | null = null;
  private raycaster = new THREE.Raycaster();
  private sun: THREE.DirectionalLight;
  private ground: THREE.Mesh;
  private floor: THREE.Mesh;
  private needsRender = true;
  private tween: { from: THREE.Vector3; to: THREE.Vector3; tFrom: THREE.Vector3; tTo: THREE.Vector3; zFrom: number; zTo: number; start: number } | null = null;
  private showEdges = true;
  private showTags = true;
  private highlightRadii = false;
  private host: HTMLElement;
  private machine: MachineScene | null = null;
  private machineProgram: Program | null = null;
  private machineStep: ProgramStep | null = null;
  private tools: ToolLibrary | null = null;
  private machineDef: MachineDef | null = null;
  private detail: MachineDetail = "machine";
  private extensions: Map<string, ExtensionDef> | null = null;

  /** Text for the control pendant screen of a program step. */
  formatScreen: ((step: ProgramStep) => ScreenInfo) | null = null;
  formatTag: (bendId: string) => { text: string; dir: number } = (id) => ({ text: id, dir: 0 });
  onBendHover: (id: string | null, x: number, y: number) => void = () => {};
  onBendClick: (id: string) => void = () => {};

  constructor(host: HTMLElement) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.0;
    this.renderer.shadowMap.enabled = true;
    this.renderer.localClippingEnabled = true;
    this.renderer.shadowMap.type = THREE.PCFShadowMap;
    this.renderer.domElement.className = "view-canvas";
    host.appendChild(this.renderer.domElement);

    this.labels = new CSS2DRenderer();
    this.labels.domElement.className = "tag-layer";
    host.appendChild(this.labels.domElement);

    this.persp = new THREE.PerspectiveCamera(30, 1, 0.1, 100000);
    this.ortho = new THREE.OrthographicCamera(-1, 1, 1, -1, -100000, 100000);
    for (const c of [this.persp, this.ortho]) {
      c.up.set(0, 0, 1);
      c.position.set(400, -600, 400);
    }
    this.camera = this.persp;

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    this.scene.environmentIntensity = 0.85;

    // Key light with soft shadow (fixed in the world), fill light following the camera.
    this.sun = new THREE.DirectionalLight(0xffffff, 1.6);
    this.sun.castShadow = true;
    this.sun.shadow.mapSize.set(2048, 2048);
    this.sun.shadow.radius = 6;
    this.sun.shadow.bias = -0.0004;
    this.scene.add(this.sun, this.sun.target);
    const fill = new THREE.DirectionalLight(0xffffff, 0.55);
    fill.position.set(-0.4, 0.3, 1);
    this.persp.add(fill);
    this.ortho.add(fill.clone());
    this.scene.add(this.persp, this.ortho);
    this.scene.add(new THREE.HemisphereLight(0xf4f7ff, 0x30343c, 0.55));

    this.ground = new THREE.Mesh(new THREE.PlaneGeometry(1, 1), new THREE.ShadowMaterial({ opacity: 0.28 }));
    this.ground.receiveShadow = true;
    this.ground.visible = false;
    this.scene.add(this.ground);
    this.floor = new THREE.Mesh(
      new THREE.PlaneGeometry(1, 1),
      new THREE.MeshBasicMaterial({ map: floorTexture(), transparent: true, depthWrite: false, toneMapped: false }),
    );
    this.floor.renderOrder = -1;
    this.floor.visible = false;
    this.scene.add(this.floor);
    this.scene.add(this.root);

    const mat = (color: string) =>
      new THREE.MeshStandardMaterial({
        color,
        metalness: 0.32,
        roughness: 0.42,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
      });
    this.materials = { top: mat("#73b8fa"), bottom: mat("#f0b429"), side: mat("#3b4252"), radius: mat("#7ddc4a") };
    this.highlightMat = mat("#ff3b47");
    this.highlightMat.emissive = new THREE.Color("#ff3b47");
    this.highlightMat.emissiveIntensity = 0.35;

    this.controls = new OrbitControls(this.camera, this.renderer.domElement);
    this.controls.enableDamping = true;
    this.controls.dampingFactor = 0.12;
    this.controls.zoomToCursor = true;
    this.controls.screenSpacePanning = true;
    this.controls.addEventListener("change", () => {
      this.needsRender = true;
      this.updateClipRange();
    });
    this.controls.addEventListener("start", () => (this.tween = null));

    new ResizeObserver(() => this.resize()).observe(host);
    this.bindPointer();
    this.resize();
    this.loop();
  }

  // ---------- public API ----------

  setModel(model: FoldModel | null, progress = 1): void {
    this.leaveMachine();
    this.clear();
    this.model = model;
    this.progress = progress;
    if (!model) {
      this.ground.visible = false;
      this.floor.visible = false;
      this.needsRender = true;
      return;
    }
    const positions = model.positionsAt(progress);
    model.groups.forEach((g, i) => {
      const geometry = new THREE.BufferGeometry();
      geometry.setAttribute("position", new THREE.BufferAttribute(positions[i], 3));
      geometry.setIndex(g.index);
      this.computeNormals(geometry, g.kind);
      const mesh = new THREE.Mesh(geometry, this.materialFor(g.kind, g.bendId));
      mesh.castShadow = true;
      mesh.userData.bendId = g.bendId;
      this.root.add(mesh);
      this.meshes.push({ kind: g.kind, bendId: g.bendId, mesh, geometry });
    });
    this.autoOrient(model);
    this.buildTags(model);
    this.rebuildEdges();
    this.updateStage();
    this.frame("iso", false);
  }

  setFold(progress: number, final = true): void {
    if (!this.model || this.machine) return;
    this.progress = progress;
    this.updatePositions(this.model.positionsAt(progress), final);
  }

  /**
   * Shows the part at the press brake for one program step, `q` = progress of
   * that bend (0 = put in, 1 = bent). `step` null returns to the normal view.
   */
  setProgramStep(program: Program | null, step: ProgramStep | null, q: number, final = true, reframe = false): void {
    if (!this.model || !program || !step) {
      if (this.machine) {
        this.leaveMachine();
        this.autoOrient(this.model ?? undefined);
        if (this.model) this.updatePositions(this.model.positionsAt(this.progress), true);
        for (const tag of this.tags) tag.obj.visible = this.showTags;
        this.frame("iso", false);
      }
      return;
    }
    const machine = this.ensureMachine(program, step);
    if (machine.created) reframe = true;
    const p = step.poseAt(q);
    const positions = this.model.positionsAt(step.progressAt(q));
    this.placePart(rigidToMatrix(p), positions, final);
    this.machine!.setPunch(step.punchAt(q) ?? this.flattenContact(positions, p.r, p.t, q));
    if (reframe) this.frame("machine", false);
  }

  /**
   * Between two program steps: the operator takes the part out (up and
   * towards the front), turns it as needed and puts it back in for `to`.
   * k = 0..1.
   */
  setProgramTransition(program: Program, from: ProgramStep, to: ProgramStep, k: number, final = false): void {
    if (!this.model) return;
    // The shape does not change while the part is handled: update it once.
    const reshape = this.machineStep !== to || final;
    this.ensureMachine(program, to);
    const positions = this.model.positionsAt(to.progressAt(0));
    const A = rigidToMatrix(from.poseAt(1));
    const B = rigidToMatrix(to.poseAt(0));
    // Centre of the part (part coordinates).
    const c = new THREE.Vector3();
    let n = 0;
    for (const a of positions)
      for (let i = 0; i < a.length; i += 3) {
        c.x += a[i];
        c.y += a[i + 1];
        c.z += a[i + 2];
        n++;
      }
    c.divideScalar(Math.max(n, 1));
    const box = new THREE.Box3();
    for (const a of positions) for (let i = 0; i < a.length; i += 3) box.expandByPoint(new THREE.Vector3(a[i], a[i + 1], a[i + 2]));
    const size = box.getSize(new THREE.Vector3()).length();
    const cA = c.clone().applyMatrix4(A);
    const cB = c.clone().applyMatrix4(B);
    const lift = new THREE.Vector3(0, 60 + size * 0.25, 60 + size * 0.45); // up and towards the operator
    const qa = new THREE.Quaternion().setFromRotationMatrix(A);
    const qb = new THREE.Quaternion().setFromRotationMatrix(B);
    const ease = (x: number) => (x <= 0 ? 0 : x >= 1 ? 1 : x * x * (3 - 2 * x));
    const out = ease(k / 0.28);
    const turn = ease((k - 0.22) / 0.56);
    const back = ease((k - 0.72) / 0.28);
    const centre = cA.clone().lerp(cB, turn).addScaledVector(lift, out * (1 - back));
    const rot = qa.clone().slerp(qb, turn);
    const m = new THREE.Matrix4().compose(new THREE.Vector3(), rot, new THREE.Vector3(1, 1, 1));
    const rc = c.clone().applyMatrix4(m);
    m.setPosition(centre.sub(rc));
    this.placePart(m, reshape ? positions : null, true);
    this.machine!.setPunch(this.model.thickness + PUNCH_LIFT);
    // The back gauge drives to the next position while the part is handled.
    this.machine!.setGaugeBlend(from, to, Math.min(1, Math.max(0, (k - 0.2) / 0.6)));
  }

  /**
   * Near / far planes follow the camera distance (zooming far out or close in
   * must not cut the scene), and the machine section of the side view is
   * dropped once the view turns away from the side.
   */
  private updateClipRange(): void {
    const d = this.persp.position.distanceTo(this.controls.target);
    const near = Math.max(d / 3000, 0.05);
    const far = Math.max(d * 40, 80000);
    if (Math.abs(this.persp.near - near) / near > 0.2 || this.persp.far < far * 0.5) {
      this.persp.near = near;
      this.persp.far = far;
      this.persp.updateProjectionMatrix();
    }
    if (this.machine && this.sectionOn) {
      const dir = this.camera.position.clone().sub(this.controls.target).normalize();
      if (Math.abs(dir.x) < 0.75) {
        this.machine.setSection(null);
        this.sectionOn = false;
      }
    }
  }

  private sectionOn = false;

  private ensureMachine(program: Program, step: ProgramStep): { created: boolean } {
    let created = false;
    if (!this.machine || this.machineProgram !== program) {
      this.leaveMachine();
      this.machine = new MachineScene(program, this.model!.thickness, this.tools, this.machineDef, this.extensions);
      this.machineProgram = program;
      this.scene.add(this.machine.group);
      this.machine.setDetail(this.detail);
      for (const tag of this.tags) tag.obj.visible = false;
      // Workshop haze: the floor fades out into the background.
      const light = document.documentElement.dataset.theme === "light";
      this.scene.fog = this.detail === "machine" ? new THREE.Fog(light ? "#e4e8ef" : "#151820", 9000, 26000) : null;
      created = true;
    }
    if (this.machineStep !== step) {
      this.machine.setStep(step, this.formatScreen?.(step));
      this.machineStep = step;
    }
    return { created };
  }

  /** Part pose in machine coordinates and its current shape. */
  private placePart(pose: THREE.Matrix4, positions: Float32Array[] | null, final: boolean): void {
    this.root.matrixAutoUpdate = false;
    this.root.matrix.multiplyMatrices(MACHINE_TO_VIEW, pose);
    this.root.updateMatrixWorld(true);
    if (positions) this.updatePositions(positions, final);
    else this.needsRender = true;
  }

  /** Flattening tool (hem close): punch on the highest point of the part over the die. */
  private flattenContact(positions: Float32Array[], r: number[], t: number[], q: number): number {
    let top = this.model?.thickness ?? 0;
    for (const a of positions)
      for (let i = 0; i < a.length; i += 3) {
        const z = r[6] * a[i] + r[7] * a[i + 1] + r[8] * a[i + 2] + t[2];
        if (Math.abs(z) > 40) continue;
        const y = r[3] * a[i] + r[4] * a[i + 1] + r[5] * a[i + 2] + t[1];
        if (y > top) top = y;
      }
    if (q >= APPROACH) return top;
    const k = q / APPROACH;
    return top + PUNCH_LIFT * (1 - k * (2 - k));
  }

  /** Tool shapes from the BySoft library (used from the next program step shown). */
  setToolLibrary(tools: ToolLibrary | null): void {
    this.tools = tools;
    this.machineProgram = null;
  }

  /** Whole machine, tools and back stops only, or the part alone (program mode). */
  setMachineDetail(detail: MachineDetail): void {
    this.detail = detail;
    if (this.machine) {
      this.machine.setDetail(detail);
      const light = document.documentElement.dataset.theme === "light";
      this.scene.fog = detail === "machine" ? new THREE.Fog(light ? "#e4e8ef" : "#151820", 9000, 26000) : null;
      this.updateStage();
      this.needsRender = true;
    }
  }

  /** Machine model and punch extensions from the BySoft library (null: generic machine). */
  setMachineLibrary(machine: MachineDef | null, extensions: Map<string, ExtensionDef> | null): void {
    this.machineDef = machine;
    this.extensions = extensions;
    this.machineProgram = null;
  }

  private leaveMachine(): void {
    if (!this.machine) return;
    this.scene.fog = null;
    this.scene.remove(this.machine.group);
    this.machine.dispose();
    this.machine = null;
    this.machineProgram = null;
    this.machineStep = null;
    this.root.matrixAutoUpdate = true;
    this.needsRender = true;
  }

  private updatePositions(positions: Float32Array[], final: boolean): void {
    this.meshes.forEach((m, i) => {
      const attr = m.geometry.getAttribute("position") as THREE.BufferAttribute;
      (attr.array as Float32Array).set(positions[i]);
      attr.needsUpdate = true;
      this.computeNormals(m.geometry, m.kind);
      m.geometry.computeBoundingSphere();
      m.geometry.computeBoundingBox();
    });
    this.updateTags();
    if (final) {
      this.rebuildEdges();
      this.updateStage();
    } else if (this.edges) this.edges.visible = false;
    this.needsRender = true;
  }

  setColors(c: View3DColors, highlightRadii: boolean): void {
    this.materials.top.color.set(c.top);
    this.materials.bottom.color.set(c.bottom);
    this.materials.side.color.set(c.side);
    this.materials.radius.color.set(c.radius);
    if (highlightRadii !== this.highlightRadii) {
      this.highlightRadii = highlightRadii;
      this.applyHighlight();
    }
    this.needsRender = true;
  }

  setEdges(on: boolean): void {
    this.showEdges = on;
    if (this.edges) this.edges.visible = on;
    this.needsRender = true;
  }

  setTags(on: boolean): void {
    this.showTags = on;
    for (const tag of this.tags) tag.obj.visible = on && !this.machine;
    this.needsRender = true;
  }

  setXray(on: boolean): void {
    for (const m of [...Object.values(this.materials), this.highlightMat]) {
      m.transparent = on;
      m.opacity = on ? 0.32 : 1;
      m.depthWrite = !on;
      m.needsUpdate = true;
    }
    for (const m of this.meshes) m.mesh.castShadow = !on;
    this.needsRender = true;
  }

  setProjection(p: Projection): void {
    const next = p === "ortho" ? this.ortho : this.persp;
    if (next === this.camera) return;
    // Keep the view: same direction and an equivalent zoom.
    const target = this.controls.target.clone();
    if (next === this.ortho) {
      const dist = this.persp.position.distanceTo(target);
      this.ortho.position.copy(this.persp.position);
      this.ortho.zoom = 1;
      this.setOrthoFrustum(2 * dist * Math.tan((this.persp.fov * Math.PI) / 360));
    } else {
      const h = (this.ortho.top - this.ortho.bottom) / this.ortho.zoom;
      const d = h / (2 * Math.tan((this.persp.fov * Math.PI) / 360));
      const dir = this.ortho.position.clone().sub(target).normalize();
      this.persp.position.copy(target).add(dir.multiplyScalar(d));
    }
    this.camera = next;
    this.camera.lookAt(target);
    this.controls.object = next;
    this.controls.update();
    this.tween = null;
    this.needsRender = true;
  }

  setHighlight(bendId: string | null): void {
    this.highlight = bendId;
    this.applyHighlight();
  }

  frame(preset: ViewPreset, animate = true): void {
    if (this.machine && preset === "iso") preset = "machine";
    if (this.machine) {
      // Side view at the machine: cut away the right side frame and tools beyond the part.
      if (preset === "right") {
        this.root.updateMatrixWorld(true);
        const pb = new THREE.Box3().setFromObject(this.root, true);
        this.machine.setSection(pb.max.x + 40);
        this.sectionOn = true;
      } else {
        this.machine.setSection(null);
        this.sectionOn = false;
      }
    }
    if (!this.machine && preset === "overview") preset = "iso";
    if (this.machine && preset === "overview" && this.detail !== "machine") preset = "machine";
    this.root.updateMatrixWorld(true);
    const box = new THREE.Box3().setFromObject(this.root, true);
    if (preset === "overview" && this.machine) {
      // The whole machine (without the floor plane).
      this.machine.group.updateMatrixWorld(true);
      this.machine.body.traverse((o) => {
        if (o instanceof THREE.Mesh && !(o.geometry instanceof THREE.PlaneGeometry)) box.expandByObject(o);
      });
    }
    if (this.machine && preset !== "overview") {
      this.machine.group.updateMatrixWorld(true);
      box.expandByObject(this.machine.focus, true);
    }
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getBoundingSphere(new THREE.Sphere()).radius || 1;
    const aspect = Math.max(this.persp.aspect, 0.3);
    const fov = (this.persp.fov * Math.PI) / 180;
    const fit = Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * aspect));
    const dist = (radius / Math.sin(fit / 2)) * 1.02;
    const to = center.clone().add(DIRS[preset].clone().normalize().multiplyScalar(dist));
    this.persp.near = Math.max(dist / 3000, 0.05);
    this.persp.far = Math.max(dist * 40, 80000);
    this.persp.updateProjectionMatrix();
    // Ortho: zoom so that the bounding sphere fits.
    const orthoH = (2 * radius * 1.04) / Math.min(1, aspect);
    const zoomTo = this.camera === this.ortho ? (this.ortho.top - this.ortho.bottom) / orthoH : 1;
    if (!animate) {
      this.camera.position.copy(to);
      this.controls.target.copy(center);
      if (this.camera === this.ortho) this.ortho.zoom = zoomTo;
      this.camera.lookAt(center);
      this.camera.updateProjectionMatrix();
      this.controls.update();
      this.tween = null;
    } else {
      this.tween = {
        from: this.camera.position.clone(),
        to,
        tFrom: this.controls.target.clone(),
        tTo: center,
        zFrom: this.camera === this.ortho ? this.ortho.zoom : 1,
        zTo: zoomTo,
        start: performance.now(),
      };
    }
    this.needsRender = true;
  }

  async toPNG(): Promise<Uint8Array> {
    this.renderer.render(this.scene, this.camera);
    const blob = await new Promise<Blob>((r) => this.renderer.domElement.toBlob((b) => r(b!), "image/png"));
    return new Uint8Array(await blob.arrayBuffer());
  }

  refreshTheme(): void {
    if (this.edges) {
      const css = getComputedStyle(document.documentElement);
      (this.edges.material as THREE.LineBasicMaterial).color.set(css.getPropertyValue("--edge-3d").trim() || "#0b0d12");
    }
    const light = document.documentElement.dataset.theme === "light";
    (this.ground.material as THREE.ShadowMaterial).opacity = light ? 0.18 : 0.45;
    (this.floor.material as THREE.MeshBasicMaterial).color.set(light ? "#d9dee8" : "#525c72");
    for (const tag of this.tags) this.styleTag(tag);
    this.needsRender = true;
  }

  // ---------- internals ----------

  private materialFor(kind: GroupKind, bendId: string | null): THREE.Material {
    if (bendId && (bendId === this.highlight || bendId === this.hover)) return this.highlightMat;
    switch (kind) {
      case "top": return this.materials.top;
      case "bottom": return this.materials.bottom;
      case "bend": return this.highlightRadii ? this.materials.radius : this.materials.top;
      case "bendBottom": return this.highlightRadii ? this.materials.radius : this.materials.bottom;
      default: return this.materials.side;
    }
  }

  private applyHighlight(): void {
    for (const m of this.meshes) m.mesh.material = this.materialFor(m.kind, m.bendId);
    for (const tag of this.tags) tag.obj.element.classList.toggle("active", tag.bendId === this.highlight || tag.bendId === this.hover);
    this.needsRender = true;
  }

  /**
   * Turn the part over (rotation, not a mirror) when most of the folded
   * material lies below the base plate, so trays stand open side up.
   */
  private autoOrient(model?: FoldModel): void {
    if (!model) return;
    const pos = model.positionsAt(1);
    let sum = 0;
    let count = 0;
    for (const a of pos) {
      for (let i = 2; i < a.length; i += 3) sum += a[i];
      count += a.length / 3;
    }
    this.root.rotation.set(count && sum / count < -model.thickness ? Math.PI : 0, 0, 0);
    this.root.updateMatrixWorld(true);
  }

  /** Ground shadow plane and shadow camera around the part. */
  private updateStage(): void {
    const box = new THREE.Box3().setFromObject(this.root);
    if (this.machine && this.detail !== "machine") {
      this.machine.group.updateMatrixWorld(true);
      box.expandByObject(this.machine.focus, true);
    } else if (this.machine) {
      // Shadows over the whole machine.
      this.machine.group.updateMatrixWorld(true);
      this.machine.body.traverse((o) => {
        if (o instanceof THREE.Mesh && !(o.geometry instanceof THREE.PlaneGeometry)) box.expandByObject(o);
      });
      const want = 4096;
      if (this.sun.shadow.mapSize.x !== want) {
        this.sun.shadow.mapSize.set(want, want);
        this.sun.shadow.map?.dispose();
        this.sun.shadow.map = null;
      }
    }
    if (box.isEmpty()) {
      this.ground.visible = false;
      return;
    }
    const size = box.getSize(new THREE.Vector3());
    const center = box.getCenter(new THREE.Vector3());
    const r = Math.max(size.x, size.y, size.z, 1);
    const ownStage = !this.machine || this.detail !== "machine";
    this.ground.visible = ownStage;
    this.ground.position.set(center.x, center.y, box.min.z - r * 0.004);
    this.ground.scale.set(r * 4, r * 4, 1);
    this.floor.visible = ownStage;
    this.floor.position.set(center.x, center.y, box.min.z - r * 0.006);
    this.floor.scale.set(r * 2.6, r * 2.6, 1);
    if (this.machine) this.sun.position.set(center.x - r * 0.35, center.y - r * 0.55, center.z + r * 0.9);
    else this.sun.position.set(center.x + r * 0.5, center.y - r * 0.35, center.z + r * 1.3);
    this.sun.target.position.copy(center);
    const cam = this.sun.shadow.camera;
    cam.left = -r * 1.2;
    cam.right = r * 1.2;
    cam.top = r * 1.2;
    cam.bottom = -r * 1.2;
    cam.near = 0.1;
    cam.far = r * 6;
    cam.updateProjectionMatrix();
    this.sun.shadow.normalBias = r * 0.0015;
    this.needsRender = true;
  }

  private buildTags(model: FoldModel): void {
    const seen = new Set<string>();
    model.links.forEach((l, li) => {
      if (seen.has(l.bend.id) || !l.inTree) return;
      const mapIdx = model.mappings.findIndex((m) => m.type === "bend" && m.seg === li);
      if (mapIdx < 0) return;
      seen.add(l.bend.id);
      const el = document.createElement("div");
      el.className = "bend-tag";
      const obj = new CSS2DObject(el);
      obj.center.set(0.5, 0.5);
      // Midpoint of the bend line, on the outer (convex) face.
      const tag: Tag = {
        bendId: l.bend.id,
        mapIdx,
        x: (l.start[0] + l.end[0]) / 2,
        y: (l.start[1] + l.end[1]) / 2,
        z: (-l.sigma * model.thickness) / 2,
        obj,
      };
      this.styleTag(tag);
      obj.visible = this.showTags;
      this.root.add(obj);
      this.tags.push(tag);
    });
    this.updateTags();
  }

  private styleTag(tag: Tag): void {
    const { text, dir } = this.formatTag(tag.bendId);
    tag.obj.element.textContent = text;
    tag.obj.element.dataset.dir = dir > 0 ? "up" : dir < 0 ? "down" : "zero";
  }

  private updateTags(): void {
    if (!this.model || !this.tags.length) return;
    const map = this.model.pointMapper(this.progress);
    for (const tag of this.tags) {
      const q = map(tag.mapIdx, tag.x, tag.y, tag.z);
      tag.obj.position.set(q[0], q[1], q[2]);
    }
  }

  private computeNormals(geometry: THREE.BufferGeometry, kind: GroupKind): void {
    if (kind !== "bend" && kind !== "bendBottom") {
      geometry.computeVertexNormals();
      return;
    }
    // Smooth across band seams: accumulate face normals by position.
    const pos = geometry.getAttribute("position") as THREE.BufferAttribute;
    const index = geometry.getIndex()!;
    const acc = new Map<string, THREE.Vector3>();
    const key = (i: number) =>
      `${Math.round(pos.getX(i) * 1000)},${Math.round(pos.getY(i) * 1000)},${Math.round(pos.getZ(i) * 1000)}`;
    const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3();
    const n = new THREE.Vector3();
    for (let f = 0; f < index.count; f += 3) {
      a.fromBufferAttribute(pos, index.getX(f));
      b.fromBufferAttribute(pos, index.getX(f + 1));
      c.fromBufferAttribute(pos, index.getX(f + 2));
      n.subVectors(c, b).cross(a.clone().sub(b));
      for (let k = 0; k < 3; k++) {
        const kk = key(index.getX(f + k));
        const v = acc.get(kk);
        if (!v) acc.set(kk, n.clone());
        else v.add(n.dot(v) < 0 ? n.clone().negate() : n);
      }
    }
    const normals = new Float32Array(pos.count * 3);
    for (let i = 0; i < pos.count; i++) {
      const v = acc.get(key(i));
      if (!v) continue;
      v.normalize();
      normals[i * 3] = v.x;
      normals[i * 3 + 1] = v.y;
      normals[i * 3 + 2] = v.z;
    }
    geometry.setAttribute("normal", new THREE.BufferAttribute(normals, 3));
  }

  private rebuildEdges(): void {
    if (this.edges) {
      this.root.remove(this.edges);
      this.edges.geometry.dispose();
      this.edges = null;
    }
    if (!this.meshes.length) return;
    const parts: number[] = [];
    for (const m of this.meshes) {
      const pos = m.geometry.getAttribute("position");
      const idx = m.geometry.getIndex()!;
      for (let i = 0; i < idx.count; i++) {
        const v = idx.getX(i);
        parts.push(pos.getX(v), pos.getY(v), pos.getZ(v));
      }
    }
    const merged = new THREE.BufferGeometry();
    merged.setAttribute("position", new THREE.Float32BufferAttribute(parts, 3));
    const welded = mergeVertices(merged, 1e-3);
    const edgesGeo = new THREE.EdgesGeometry(welded, 28);
    merged.dispose();
    welded.dispose();
    const css = getComputedStyle(document.documentElement);
    const color = css.getPropertyValue("--edge-3d").trim() || "#0b0d12";
    this.edges = new THREE.LineSegments(edgesGeo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.7 }));
    this.edges.visible = this.showEdges;
    this.edges.raycast = () => {};
    this.root.add(this.edges);
    this.needsRender = true;
  }

  private clear(): void {
    for (const m of this.meshes) {
      this.root.remove(m.mesh);
      m.geometry.dispose();
    }
    this.meshes = [];
    for (const tag of this.tags) {
      this.root.remove(tag.obj);
      tag.obj.element.remove();
    }
    this.tags = [];
    if (this.edges) {
      this.root.remove(this.edges);
      this.edges.geometry.dispose();
      this.edges = null;
    }
  }

  private setOrthoFrustum(height: number): void {
    const aspect = this.persp.aspect;
    this.ortho.top = height / 2;
    this.ortho.bottom = -height / 2;
    this.ortho.left = (-height / 2) * aspect;
    this.ortho.right = (height / 2) * aspect;
    this.ortho.updateProjectionMatrix();
  }

  private resize(): void {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (w < 2 || h < 2) return;
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.setSize(w, h, false);
    this.labels.setSize(w, h);
    this.persp.aspect = w / h;
    this.persp.updateProjectionMatrix();
    this.setOrthoFrustum(this.ortho.top - this.ortho.bottom || 1);
    this.needsRender = true;
  }

  private pick(e: PointerEvent): string | null {
    const rect = this.renderer.domElement.getBoundingClientRect();
    const ndc = new THREE.Vector2(((e.clientX - rect.left) / rect.width) * 2 - 1, -((e.clientY - rect.top) / rect.height) * 2 + 1);
    this.raycaster.setFromCamera(ndc, this.camera);
    const hits = this.raycaster.intersectObjects(this.meshes.map((m) => m.mesh), false);
    if (!hits.length) return null;
    return (hits[0].object.userData.bendId as string | null) ?? null;
  }

  private bindPointer(): void {
    const el = this.renderer.domElement;
    let down: { x: number; y: number } | null = null;
    let raf = 0;
    el.addEventListener("pointerdown", (e) => (down = { x: e.clientX, y: e.clientY }));
    el.addEventListener("pointermove", (e) => {
      if (e.buttons) return;
      cancelAnimationFrame(raf);
      raf = requestAnimationFrame(() => {
        const id = this.pick(e);
        if (id !== this.hover) {
          this.hover = id;
          this.applyHighlight();
        }
        el.style.cursor = id ? "pointer" : "grab";
        this.onBendHover(id, e.clientX, e.clientY);
      });
    });
    el.addEventListener("pointerleave", () => {
      if (this.hover) {
        this.hover = null;
        this.applyHighlight();
      }
      this.onBendHover(null, 0, 0);
    });
    el.addEventListener("pointerup", (e) => {
      if (!down || Math.hypot(e.clientX - down.x, e.clientY - down.y) > 4 || e.button !== 0) return;
      const id = this.pick(e);
      if (id) this.onBendClick(id);
    });
    el.addEventListener("dblclick", () => this.frame("iso"));
  }

  private loop = (): void => {
    requestAnimationFrame(this.loop);
    if (this.tween) {
      const k = Math.min(1, (performance.now() - this.tween.start) / 450);
      const e = k < 0.5 ? 4 * k * k * k : 1 - Math.pow(-2 * k + 2, 3) / 2;
      this.camera.position.lerpVectors(this.tween.from, this.tween.to, e);
      this.controls.target.lerpVectors(this.tween.tFrom, this.tween.tTo, e);
      if (this.camera === this.ortho) {
        this.ortho.zoom = this.tween.zFrom + (this.tween.zTo - this.tween.zFrom) * e;
        this.ortho.updateProjectionMatrix();
      }
      this.camera.lookAt(this.controls.target);
      if (k >= 1) this.tween = null;
      this.needsRender = true;
    }
    if (this.controls.update()) this.needsRender = true;
    if (!this.needsRender) return;
    this.needsRender = false;
    this.renderer.render(this.scene, this.camera);
    this.labels.render(this.scene, this.camera);
  };
}

/** Soft round floor patch that fades out, so the part has a ground to stand on. */
function floorTexture(): THREE.Texture {
  const size = 256;
  const canvas = document.createElement("canvas");
  canvas.width = canvas.height = size;
  const ctx = canvas.getContext("2d")!;
  const g = ctx.createRadialGradient(size / 2, size / 2, 0, size / 2, size / 2, size / 2);
  g.addColorStop(0, "rgba(255,255,255,0.55)");
  g.addColorStop(0.45, "rgba(255,255,255,0.28)");
  g.addColorStop(1, "rgba(255,255,255,0)");
  ctx.fillStyle = g;
  ctx.fillRect(0, 0, size, size);
  const tex = new THREE.CanvasTexture(canvas);
  tex.colorSpace = THREE.SRGBColorSpace;
  return tex;
}
