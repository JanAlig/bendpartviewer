// 3D view of the folded part (three.js).

import * as THREE from "three";
import { OrbitControls } from "three/addons/controls/OrbitControls.js";
import { RoomEnvironment } from "three/addons/environments/RoomEnvironment.js";
import { mergeVertices } from "three/addons/utils/BufferGeometryUtils.js";
import type { FoldModel, GroupKind } from "../core/fold.ts";

export interface View3DColors {
  top: string;
  bottom: string;
  side: string;
  radius: string;
}

export type ViewPreset = "iso" | "front" | "top" | "right";

interface GroupMesh {
  kind: GroupKind;
  bendId: string | null;
  mesh: THREE.Mesh;
  geometry: THREE.BufferGeometry;
}

export class View3D {
  readonly renderer: THREE.WebGLRenderer;
  private scene = new THREE.Scene();
  private camera: THREE.PerspectiveCamera;
  private controls: OrbitControls;
  private root = new THREE.Group();
  private meshes: GroupMesh[] = [];
  private edges: THREE.LineSegments | null = null;
  private model: FoldModel | null = null;
  private materials: Record<"top" | "bottom" | "side" | "radius", THREE.MeshStandardMaterial>;
  private highlightMat: THREE.MeshStandardMaterial;
  private highlight: string | null = null;
  private hover: string | null = null;
  private raycaster = new THREE.Raycaster();
  private needsRender = true;
  private tween: { from: THREE.Vector3; to: THREE.Vector3; tFrom: THREE.Vector3; tTo: THREE.Vector3; upFrom: THREE.Vector3; upTo: THREE.Vector3; start: number } | null = null;
  private showEdges = true;
  private host: HTMLElement;

  onBendHover: (id: string | null, x: number, y: number) => void = () => {};
  onBendClick: (id: string) => void = () => {};

  constructor(host: HTMLElement) {
    this.host = host;
    this.renderer = new THREE.WebGLRenderer({ antialias: true, alpha: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.renderer.domElement.className = "view-canvas";
    host.appendChild(this.renderer.domElement);

    this.camera = new THREE.PerspectiveCamera(30, 1, 0.1, 100000);
    this.camera.up.set(0, 0, 1);
    this.camera.position.set(400, -600, 400);

    const pmrem = new THREE.PMREMGenerator(this.renderer);
    this.scene.environment = pmrem.fromScene(new RoomEnvironment(), 0.04).texture;
    const key = new THREE.DirectionalLight(0xffffff, 1.4);
    key.position.set(0.5, -0.8, 1);
    this.camera.add(key);
    this.scene.add(this.camera);
    this.scene.add(new THREE.HemisphereLight(0xffffff, 0x404858, 0.6));
    this.scene.add(this.root);

    const mat = (color: string) =>
      new THREE.MeshStandardMaterial({
        color,
        metalness: 0.25,
        roughness: 0.48,
        side: THREE.DoubleSide,
        polygonOffset: true,
        polygonOffsetFactor: 1,
        polygonOffsetUnits: 1,
        envMapIntensity: 0.9,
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
    this.controls.addEventListener("change", () => (this.needsRender = true));
    this.controls.addEventListener("start", () => (this.tween = null));

    new ResizeObserver(() => this.resize()).observe(host);
    this.bindPointer();
    this.resize();
    this.loop();
  }

  // ---------- public API ----------

  setModel(model: FoldModel | null, progress = 1): void {
    this.clear();
    this.model = model;
    if (!model) {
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
      mesh.userData.bendId = g.bendId;
      this.root.add(mesh);
      this.meshes.push({ kind: g.kind, bendId: g.bendId, mesh, geometry });
    });
    this.autoOrient(model);
    this.rebuildEdges();
    this.frame("iso", false);
  }

  /**
   * Turn the part over (rotation, not a mirror) when most of the folded
   * material lies below the base plate, so trays stand open side up.
   */
  private autoOrient(model: FoldModel): void {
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

  setFold(progress: number, final = true): void {
    if (!this.model) return;
    const positions = this.model.positionsAt(progress);
    this.meshes.forEach((m, i) => {
      const attr = m.geometry.getAttribute("position") as THREE.BufferAttribute;
      (attr.array as Float32Array).set(positions[i]);
      attr.needsUpdate = true;
      this.computeNormals(m.geometry, m.kind);
      m.geometry.computeBoundingSphere();
      m.geometry.computeBoundingBox();
    });
    if (final) this.rebuildEdges();
    else if (this.edges) this.edges.visible = false;
    this.needsRender = true;
  }

  setColors(c: View3DColors): void {
    this.materials.top.color.set(c.top);
    this.materials.bottom.color.set(c.bottom);
    this.materials.side.color.set(c.side);
    this.materials.radius.color.set(c.radius);
    this.needsRender = true;
  }

  setEdges(on: boolean): void {
    this.showEdges = on;
    if (this.edges) this.edges.visible = on;
    this.needsRender = true;
  }

  setXray(on: boolean): void {
    for (const m of [...Object.values(this.materials), this.highlightMat]) {
      m.transparent = on;
      m.opacity = on ? 0.32 : 1;
      m.depthWrite = !on;
      m.needsUpdate = true;
    }
    this.needsRender = true;
  }

  setHighlight(bendId: string | null): void {
    this.highlight = bendId;
    this.applyHighlight();
  }

  frame(preset: ViewPreset, animate = true): void {
    const box = new THREE.Box3().setFromObject(this.root);
    if (box.isEmpty()) return;
    const center = box.getCenter(new THREE.Vector3());
    const radius = box.getBoundingSphere(new THREE.Sphere()).radius || 1;
    const dirs: Record<ViewPreset, THREE.Vector3> = {
      iso: new THREE.Vector3(0.62, -1, 0.72),
      front: new THREE.Vector3(0, -1, 0),
      top: new THREE.Vector3(0, -0.004, 1),
      right: new THREE.Vector3(1, 0, 0),
    };
    const ups: Record<ViewPreset, THREE.Vector3> = {
      iso: new THREE.Vector3(0, 0, 1),
      front: new THREE.Vector3(0, 0, 1),
      top: new THREE.Vector3(0, 0, 1),
      right: new THREE.Vector3(0, 0, 1),
    };
    const fov = (this.camera.fov * Math.PI) / 180;
    const aspect = Math.max(this.camera.aspect, 0.3);
    const fit = Math.min(fov, 2 * Math.atan(Math.tan(fov / 2) * aspect));
    const dist = (radius / Math.sin(fit / 2)) * 1.08;
    const to = center.clone().add(dirs[preset].normalize().multiplyScalar(dist));
    this.camera.near = Math.max(dist / 1000, 0.01);
    this.camera.far = dist * 20;
    this.camera.updateProjectionMatrix();
    if (!animate) {
      this.camera.position.copy(to);
      this.camera.up.copy(ups[preset]);
      this.controls.target.copy(center);
      this.camera.lookAt(center);
      this.controls.update();
      this.tween = null;
    } else {
      this.tween = {
        from: this.camera.position.clone(),
        to,
        tFrom: this.controls.target.clone(),
        tTo: center,
        upFrom: this.camera.up.clone(),
        upTo: ups[preset],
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

  /** Folded bounding box size (x, y, z) at the current progress. */
  size(): THREE.Vector3 {
    return new THREE.Box3().setFromObject(this.root).getSize(new THREE.Vector3());
  }

  requestRender(): void {
    this.needsRender = true;
  }

  // ---------- internals ----------

  private materialFor(kind: GroupKind, bendId: string | null): THREE.Material {
    if (bendId && (bendId === this.highlight || bendId === this.hover)) return this.highlightMat;
    switch (kind) {
      case "top": return this.materials.top;
      case "bottom": return this.materials.bottom;
      case "bend": return this.materials.radius;
      default: return this.materials.side;
    }
  }

  private applyHighlight(): void {
    for (const m of this.meshes) m.mesh.material = this.materialFor(m.kind, m.bendId);
    this.needsRender = true;
  }

  private computeNormals(geometry: THREE.BufferGeometry, kind: GroupKind): void {
    if (kind !== "bend") {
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
    const faceN: THREE.Vector3[] = [];
    for (let f = 0; f < index.count; f += 3) {
      a.fromBufferAttribute(pos, index.getX(f));
      b.fromBufferAttribute(pos, index.getX(f + 1));
      c.fromBufferAttribute(pos, index.getX(f + 2));
      n.subVectors(c, b).cross(a.clone().sub(b));
      faceN.push(n.clone());
    }
    // Orient consistently with the first face normal of each vertex key.
    for (let f = 0; f < index.count; f += 3) {
      const fn = faceN[f / 3];
      for (let k = 0; k < 3; k++) {
        const kk = key(index.getX(f + k));
        const v = acc.get(kk);
        if (!v) acc.set(kk, fn.clone());
        else v.add(fn.dot(v) < 0 ? fn.clone().negate() : fn);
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
    this.edges = new THREE.LineSegments(edgesGeo, new THREE.LineBasicMaterial({ color, transparent: true, opacity: 0.85 }));
    this.edges.visible = this.showEdges;
    this.edges.raycast = () => {};
    this.root.add(this.edges);
    this.needsRender = true;
  }

  refreshTheme(): void {
    if (this.edges) {
      const css = getComputedStyle(document.documentElement);
      (this.edges.material as THREE.LineBasicMaterial).color.set(css.getPropertyValue("--edge-3d").trim() || "#0b0d12");
    }
    this.needsRender = true;
  }

  private clear(): void {
    for (const m of this.meshes) {
      this.root.remove(m.mesh);
      m.geometry.dispose();
    }
    this.meshes = [];
    if (this.edges) {
      this.root.remove(this.edges);
      this.edges.geometry.dispose();
      this.edges = null;
    }
  }

  private resize(): void {
    const w = this.host.clientWidth;
    const h = this.host.clientHeight;
    if (w < 2 || h < 2) return;
    this.renderer.setPixelRatio(window.devicePixelRatio || 1);
    this.renderer.setSize(w, h, false);
    this.camera.aspect = w / h;
    this.camera.updateProjectionMatrix();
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
      this.camera.up.lerpVectors(this.tween.upFrom, this.tween.upTo, e).normalize();
      this.camera.lookAt(this.controls.target);
      if (k >= 1) this.tween = null;
      this.needsRender = true;
    }
    if (this.controls.update()) this.needsRender = true;
    if (!this.needsRender) return;
    this.needsRender = false;
    this.renderer.render(this.scene, this.camera);
  };
}
