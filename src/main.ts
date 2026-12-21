import "./styles/app.css";
import type { MultiPolygon } from "polygon-clipping";
import { flatPatternDxf } from "./core/dxf.ts";
import { buildFoldModel, bounds3, type FoldModel } from "./core/fold.ts";
import { flatOutline, ringArea } from "./core/geom.ts";
import { parseBendpart, type Bend, type Part, type StationSide, type Vec2 } from "./core/model.ts";
import { buildProgram, type Handling, type Program, type ProgramStep } from "./core/program.ts";
import { parseToolBox, toolPath, type ToolLibrary, type ToolShape } from "./core/tools.ts";
import { extensionPath, machinePath, parseExtensionBox, parseMachineBox, type ExtensionDef, type MachineDef } from "./core/machinelib.ts";
import { setupPlanHtml, setupsOf } from "./ui/setupplan.ts";
import { fmt, getLang, setLang, t, type Lang, type TKey } from "./i18n.ts";
import * as platform from "./platform.ts";
import { DEFAULT_SETTINGS, normalizeSettings, type Settings } from "./settings.ts";
import { icon } from "./ui/icons.ts";
import { View2D } from "./ui/view2d.ts";
import { View3D, type ViewPreset } from "./ui/view3d.ts";

// ---------------------------------------------------------------------------
// State
// ---------------------------------------------------------------------------

interface CurrentFile {
  name: string;
  path: string | null;
  folder: string | null;
}

const state = {
  settings: { ...DEFAULT_SETTINGS } as Settings,
  part: null as Part | null,
  outline: [] as MultiPolygon,
  model: null as FoldModel | null,
  file: null as CurrentFile | null,
  folder: null as string | null,
  folderFiles: [] as platform.FileEntry[],
  filter: "",
  selectedBend: null as string | null,
  fold: 1,
  playing: false,
  foldedSize: null as [number, number, number] | null,
  program: null as Program | null,
  tools: null as ToolLibrary | null,
  step: 0,
  stepQ: 0,
};

const $ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) => root.querySelector<T>(sel)!;
const $$ = <T extends HTMLElement = HTMLElement>(sel: string, root: ParentNode = document) =>
  Array.from(root.querySelectorAll<T>(sel));
const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

// ---------------------------------------------------------------------------
// Shell
// ---------------------------------------------------------------------------

function shell(): string {
  const tr = (key: TKey) => `data-i18n="${key}"`;
  const tt = (key: TKey) => `data-i18n-title="${key}"`;
  return `
  <header class="topbar">
    <div class="brand"><img src="/logo.png" alt="" /><div><b>BPV</b><small>Bendpart Viewer</small></div></div>
    <button class="btn ghost icon-only" data-action="sidebar" ${tt("files")}>${icon("sidebar")}</button>
    <div class="divider"></div>
    <button class="btn primary" data-action="open">${icon("file", 16)}<span ${tr("open")}></span></button>
    <button class="btn" data-action="folder" data-desktop>${icon("folder", 16)}<span ${tr("openFolder")}></span></button>
    <div class="divider"></div>
    <button class="btn ghost icon-only" data-action="prev" ${tt("prevNext")}>${icon("chevL")}</button>
    <button class="btn ghost icon-only" data-action="next" ${tt("prevNext")}>${icon("chevR")}</button>
    <div class="file-title"><span class="name" id="partName"></span><div class="chips" id="chips"></div></div>
    <div class="segmented" id="viewMode">
      <button data-mode="2d" ${tr("view2d")}></button>
      <button data-mode="split" ${tr("viewSplit")}></button>
      <button data-mode="3d" ${tr("view3d")}></button>
      <button data-mode="program" class="prog-mode">${icon("program", 15)}<span ${tr("viewProgram")}></span></button>
    </div>
    <button class="btn ghost icon-only" data-action="settings" ${tt("settings")}>${icon("settings")}</button>
  </header>

  <div class="body" id="body">
    <aside class="sidebar">
      <div class="tabs">
        <button data-tab="files">${icon("folder", 15)}<span ${tr("files")}></span></button>
        <button data-tab="bends">${icon("bend", 15)}<span ${tr("bends")}></span><span class="count" id="bendCount">0</span></button>
        <button data-tab="info">${icon("info", 15)}<span ${tr("info")}></span></button>
      </div>
      <div class="tab-panel" data-panel="files">
        <div class="panel-head">
          <div class="folder-path">${icon("folder", 14)}<span id="folderPath"></span></div>
          <label class="search">${icon("search", 15)}<input id="fileFilter" type="search" data-i18n-placeholder="search" /></label>
        </div>
        <ul class="file-list" id="fileList"></ul>
      </div>
      <div class="tab-panel" data-panel="bends"><table class="bend-table" id="bendTable"></table></div>
      <div class="tab-panel" data-panel="info" id="infoPanel"></div>
    </aside>

    <main class="workspace" id="workspace">
      <section class="pane" id="pane2d">
        <div class="pane-label">2D</div>
        <div class="toolbar">
          <button class="tool" data-action="fit2d" ${tt("fit")}>${icon("fit")}</button>
          <button class="tool" data-action="rotate2d" ${tt("rotate")}>${icon("rotate")}</button>
          <span class="sep"></span>
          <button class="tool" data-action="measurePoint" ${tt("measurePoint")}>${icon("points")}</button>
          <button class="tool" data-action="measureLine" ${tt("measureLine")}>${icon("lines")}</button>
          <button class="tool" data-action="autoDim" ${tt("autoDim")}>${icon("autodim")}</button>
          <button class="tool" data-action="nextRef" ${tt("nextRef")}>${icon("refnext")}</button>
          <button class="tool" data-action="clearDims" ${tt("clearDims")}>${icon("trash")}</button>
          <span class="sep"></span>
          <button class="tool" data-action="labels" ${tt("labels")}>${icon("tag")}</button>
          <button class="tool" data-action="textDown" ${tt("textSmaller")}>${icon("textDown")}</button>
          <button class="tool" data-action="textUp" ${tt("textBigger")}>${icon("textUp")}</button>
          <span class="sep"></span>
          <button class="tool" data-action="exportDxf" ${tt("exportDxf")}>${icon("download")}</button>
          <button class="tool" data-action="shot2d" ${tt("screenshot")}>${icon("camera")}</button>
        </div>
        <div class="canvas-host" id="host2d"></div>
        <div class="legend" id="legend2d"></div>
      </section>
      <div class="splitter" id="splitter"></div>
      <section class="pane" id="pane3d">
        <div class="pane-label">3D</div>
        <div class="toolbar">
          <button class="tool" data-action="iso" ${tt("iso")}>${icon("cube")}</button>
          <button class="tool" data-action="front" ${tt("front")}>${icon("front")}</button>
          <button class="tool" data-action="top" ${tt("top")}>${icon("topView")}</button>
          <button class="tool" data-action="right" ${tt("right")}>${icon("right")}</button>
          <span class="sep prog-only"></span>
          <button class="tool prog-only" data-action="detail" data-detail="machine" ${tt("detailMachine")}>${icon("press")}</button>
          <button class="tool prog-only" data-action="detail" data-detail="tools" ${tt("detailTools")}>${icon("punch")}</button>
          <button class="tool prog-only" data-action="detail" data-detail="part" ${tt("detailPart")}>${icon("cube")}</button>
          <button class="tool prog-only" data-action="overview" ${tt("overview")}>${icon("fit")}</button>
          <span class="sep"></span>
          <button class="tool" data-action="edges" ${tt("edges")}>${icon("edges")}</button>
          <button class="tool" data-action="xray" ${tt("xray")}>${icon("xray")}</button>
          <button class="tool" data-action="tags" ${tt("bendTags")}>${icon("seq")}</button>
          <button class="tool" data-action="ortho" ${tt("ortho")}>${icon("ortho")}</button>
          <span class="sep"></span>
          <button class="tool" data-action="shot3d" ${tt("screenshot")}>${icon("camera")}</button>
        </div>
        <div class="canvas-host" id="host3d"></div>
        <div class="legend" id="legend3d"></div>
        <div class="fold-bar">
          <button class="tool prog-only" data-action="stepPrev" ${tt("progPrev")}>${icon("chevL")}</button>
          <span class="fold-step" id="foldStep"></span>
          <button class="tool prog-only" data-action="stepNext" ${tt("progNext")}>${icon("chevR")}</button>
          <button class="tool" data-action="play" ${tt("play")}>${icon("play")}</button>
          <label ${tr("fold")}></label>
          <input type="range" id="foldRange" min="0" max="100" value="100" />
          <output id="foldOut">100%</output>
        </div>
      </section>
      <aside class="prog-panel" id="progPanel"></aside>

      <div class="empty-state" id="emptyState">
        <div class="drop-card">
          <div class="hero">${icon("upload", 38)}</div>
          <h2 ${tr("dropTitle")}></h2>
          <p ${tr("dropSub")}></p>
          <div class="actions">
            <button class="btn primary" data-action="open">${icon("file", 16)}<span ${tr("openFile")}></span></button>
            <button class="btn" data-action="folder" data-desktop>${icon("folder", 16)}<span ${tr("openFolder")}></span></button>
          </div>
          <div class="recent" id="recent"></div>
          <div class="credit">BPV · developed by Jan Alig</div>
          <div class="kbd-hints">
            <span><kbd>Ctrl</kbd> <kbd>O</kbd> <span ${tr("open")}></span></span>
            <span><kbd>←</kbd> <kbd>→</kbd> <span ${tr("prevNext")}></span></span>
            <span><kbd>M</kbd> <kbd>L</kbd> <span ${tr("dims")}></span></span>
            <span><kbd>Space</kbd> <span ${tr("fold")}></span></span>
          </div>
        </div>
      </div>
    </main>
  </div>

  <footer class="statusbar">
    <span class="grow status-msg" id="status"></span>
    <span id="cursor"></span>
    <span id="hint"></span>
    <span class="credit">developed by <b>Jan Alig</b></span>
  </footer>

  <div class="tooltip" id="tooltip"></div>
  <div class="drop-overlay" id="dropOverlay"><div>${icon("upload", 22)}<span ${tr("dropTitle")}></span></div></div>
  <div class="toast" id="toast"></div>
  <dialog id="settingsDlg"></dialog>
  <dialog id="planDlg" class="plan-dlg"></dialog>
  `;
}

function applyTexts(): void {
  for (const el of $$("[data-i18n]")) el.textContent = t(el.dataset.i18n as TKey);
  for (const el of $$("[data-i18n-title]")) el.title = t(el.dataset.i18nTitle as TKey);
  for (const el of $$<HTMLInputElement>("[data-i18n-placeholder]")) el.placeholder = t(el.dataset.i18nPlaceholder as TKey);
  renderLegends();
}

// ---------------------------------------------------------------------------
// Formatting helpers
// ---------------------------------------------------------------------------

function formatAngleValue(angle: number): string {
  if (Math.abs(angle) <= 1e-9) return "±0.0°";
  const sign = angle > 0 ? "+" : "−";
  let mag = Math.abs(angle);
  if (state.settings.reverseAngleDisplay) mag = Math.max(0, 180 - mag);
  return `${sign}${fmt(mag, 1)}°`;
}

function formatBendAngle(b: Bend): string {
  const angles = b.processAngles.length ? b.processAngles : [b.angle];
  return angles.map(formatAngleValue).join("\n");
}

function bendLength(b: Bend): number {
  return b.segments.reduce((s, g) => s + Math.hypot(g.end[0] - g.start[0], g.end[1] - g.start[1]), 0);
}

function density(material: string | null): number {
  const m = (material ?? "").toLowerCase();
  if (/^(1\.4|x\d|v2a|v4a|inox|cr)/.test(m) || m.includes("1.43") || m.includes("1.44")) return 7.9;
  if (/^(al|3\.[0-9]|en ?aw|almg|alu)/.test(m)) return 2.7;
  if (/^(cu|2\.0|ms|brass|messing)/.test(m)) return 8.5;
  return 7.85;
}

function outlineStats(outline: MultiPolygon) {
  let area = 0;
  let holes = 0;
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const poly of outline) {
    poly.forEach((ring, i) => {
      const a = Math.abs(ringArea(ring as Vec2[]));
      area += i === 0 ? a : -a;
      if (i > 0) holes++;
      for (const [x, y] of ring) {
        minX = Math.min(minX, x);
        minY = Math.min(minY, y);
        maxX = Math.max(maxX, x);
        maxY = Math.max(maxY, y);
      }
    });
  }
  return { area, holes, w: maxX - minX, h: maxY - minY };
}

// ---------------------------------------------------------------------------
// Views
// ---------------------------------------------------------------------------

let view2d: View2D;
let view3d: View3D;

function setStatus(text: string, highlight = false): void {
  const el = $("#status");
  el.textContent = text || (state.part ? t("statusLoaded", { name: state.part.name, bends: state.part.bends.length }) : t("statusReady"));
  el.classList.toggle("highlight", highlight && !!text);
}

let toastTimer = 0;
function toast(text: string, error = false): void {
  const el = $("#toast");
  el.textContent = text;
  el.classList.toggle("error", error);
  el.classList.add("on");
  clearTimeout(toastTimer);
  toastTimer = window.setTimeout(() => el.classList.remove("on"), error ? 5000 : 2600);
}

function renderLegends(): void {
  $("#legend2d").innerHTML = `
    <span><i style="color:var(--bend-up);border-top-style:dotted"></i>${t("angle")} &gt; 0</span>
    <span><i style="color:var(--bend-down)"></i>${t("angle")} &lt; 0</span>`;
  const s = state.settings;
  $("#legend3d").innerHTML = `
    <span><span class="sw" style="background:${s.topColor}"></span>${t("topColor")}</span>
    <span><span class="sw" style="background:${s.bottomColor}"></span>${t("bottomColor")}</span>
    ${s.highlightRadii ? `<span><span class="sw" style="background:${s.radiusColor}"></span>${t("radiusColor")}</span>` : ""}`;
}

function showTooltip(id: string | null, x: number, y: number): void {
  const el = $("#tooltip");
  const bend = id ? state.part?.bends.find((b) => b.id === id) : null;
  if (!bend) {
    el.classList.remove("on");
    return;
  }
  const tools = [bend.upperTool, bend.lowerTool].filter(Boolean).join(" / ") || "–";
  el.innerHTML = `
    <h4><span>${t("bend")} ${esc(bend.id)}</span><span>${bend.sequence ? `${t("seq")} ${bend.sequence}` : ""}</span></h4>
    <table>
      <tr><td>${t("angle")}</td><td><b>${esc(formatBendAngle(bend).replace(/\n/g, " → "))}</b></td></tr>
      <tr><td>${t("radius")}</td><td>R ${fmt(bend.radius)} mm</td></tr>
      <tr><td>${t("length")}</td><td>${fmt(bendLength(bend), 1)} mm</td></tr>
      ${bend.deduction !== null ? `<tr><td>BD</td><td>${fmt(bend.deduction, 3)} mm</td></tr>` : ""}
      <tr><td>${t("tools")}</td><td>${esc(tools)}${bend.isDefaultTools ? "" : " ⚠"}</td></tr>
      ${bend.hemming ? `<tr><td></td><td>${t("hem")}</td></tr>` : ""}
    </table>`;
  const pad = 14;
  const w = el.offsetWidth || 220;
  const h = el.offsetHeight || 120;
  el.style.left = `${Math.min(x + pad, window.innerWidth - w - 8)}px`;
  el.style.top = `${Math.min(y + pad, window.innerHeight - h - 8)}px`;
  el.classList.add("on");
}

function selectBend(id: string | null, scroll = true): void {
  if (inProgram() && id && state.program) {
    const s = state.program.steps.find((x) => x.bend.id === id && x.index >= state.step) ?? state.program.steps.find((x) => x.bend.id === id);
    if (s) return setStep(s.index);
  }
  state.selectedBend = state.selectedBend === id ? null : id;
  view2d.setHighlight(state.selectedBend);
  view3d.setHighlight(state.selectedBend);
  for (const row of $$("#bendTable tbody tr")) {
    const active = row.dataset.bend === state.selectedBend;
    row.classList.toggle("active", active);
    if (active && scroll) row.scrollIntoView({ block: "nearest" });
  }
}

// ---------------------------------------------------------------------------
// Sidebar rendering
// ---------------------------------------------------------------------------

function renderFiles(): void {
  const list = $("#fileList");
  $("#folderPath").textContent = state.folder ?? t("noFolder");
  $("#folderPath").title = state.folder ?? "";
  if (!state.folder) {
    list.innerHTML = `<li class="empty-note" style="cursor:default">${platform.isDesktop ? t("noFolder") : t("dropSub")}</li>`;
    return;
  }
  const f = state.filter.trim().toLowerCase();
  const files = state.folderFiles.filter((e) => !f || e.name.toLowerCase().includes(f));
  if (!files.length) {
    list.innerHTML = `<li class="empty-note" style="cursor:default">${t("noFiles")}</li>`;
    return;
  }
  list.innerHTML = files
    .map((e) => {
      const date = e.modified ? new Date(e.modified).toLocaleDateString(getLang() === "de" ? "de-CH" : "en-GB") : "";
      return `<li data-path="${esc(e.path)}" class="${state.file?.path === e.path ? "active" : ""}">${icon("file", 15)}<span class="fname">${esc(e.name)}</span><span class="fmeta">${date}</span></li>`;
    })
    .join("");
  $("#fileList li.active")?.scrollIntoView({ block: "nearest" });
}

function renderRecent(): void {
  const recent = state.settings.recent;
  const el = $("#recent");
  if (!platform.isDesktop || !recent.length) {
    el.innerHTML = "";
    return;
  }
  el.innerHTML = `<h3>${t("recent")}</h3><ul class="file-list">${recent
    .slice(0, 6)
    .map((p) => {
      const name = p.split(/[\\/]/).pop()!.replace(/\.bendpart$/i, "");
      return `<li data-path="${esc(p)}">${icon("file", 15)}<span class="fname">${esc(name)}</span><span class="fmeta">${esc(p.split(/[\\/]/).slice(-2, -1)[0] ?? "")}</span></li>`;
    })
    .join("")}</ul>`;
}

function renderBends(): void {
  const part = state.part;
  $("#bendCount").textContent = String(part?.bends.length ?? 0);
  const table = $("#bendTable");
  if (!part || !part.bends.length) {
    table.innerHTML = `<tbody><tr><td class="empty-note">–</td></tr></tbody>`;
    return;
  }
  const bends = [...part.bends].sort((a, b) => (a.sequence ?? 999) - (b.sequence ?? 999) || Number(a.id) - Number(b.id));
  table.innerHTML = `
    <thead><tr><th>${t("seq")}</th><th>${t("angle")}</th><th>${t("radius")}</th><th>${t("length")}</th></tr></thead>
    <tbody>${bends
      .map((b) => {
        const dir = b.angle > 0 ? "up" : b.angle < 0 ? "down" : "";
        const tools = [b.upperTool, b.lowerTool].filter(Boolean).join(" / ");
        return `<tr data-bend="${esc(b.id)}" class="${state.selectedBend === b.id ? "active" : ""}">
          <td><span class="seq">${b.sequence ?? "–"}</span></td>
          <td><span class="ang ${dir}">${esc(formatBendAngle(b)).replace(/\n/g, "<br>")}</span>
            ${b.hemming ? `<span class="badge hem">${t("hem")}</span>` : ""}
            ${!b.isDefaultTools ? `<span class="badge warn" title="${esc(tools)}">${esc(tools)}</span>` : ""}</td>
          <td>R ${fmt(b.radius, 2)}</td>
          <td>${fmt(bendLength(b), 1)}</td>
        </tr>`;
      })
      .join("")}</tbody>`;
}

function renderInfo(): void {
  const part = state.part;
  const panel = $("#infoPanel");
  if (!part) {
    panel.innerHTML = `<div class="empty-note">–</div>`;
    return;
  }
  const st = outlineStats(state.outline);
  const weight = (st.area * part.thickness * density(part.material)) / 1e6; // kg (mm³ * g/cm³ / 1e6)
  const fs = state.foldedSize;
  const row = (k: TKey, v: string) => `<dt>${t(k)}</dt><dd>${v}</dd>`;
  panel.innerHTML = `
    <div class="info-section">${esc(part.name)}</div>
    <dl class="info-grid">
      ${row("material", esc(part.material ?? "–"))}
      ${row("thickness", `${fmt(part.thickness, 2)} mm`)}
      ${row("flatSize", `${fmt(st.w, 1)} × ${fmt(st.h, 1)} mm`)}
      ${fs ? row("foldedSize", `${fmt(fs[0], 1)} × ${fmt(fs[1], 1)} × ${fmt(fs[2], 1)} mm`) : ""}
      ${row("area", `${fmt(st.area / 1e6, 4)} m²`)}
      ${row("weight", `≈ ${fmt(weight, 2)} kg`)}
      ${row("bendCount", String(part.bends.length))}
      ${row("cutouts", String(st.holes))}
    </dl>
    <div class="info-section">${t("tools")}</div>
    <dl class="info-grid">
      ${row("machine", esc(part.machine ?? "–"))}
      ${row("upperTool", esc(part.defaultUpperTool ?? "–"))}
      ${row("lowerTool", esc(part.defaultLowerTool ?? "–"))}
      ${part.bedLength ? row("bedLength", `${fmt(part.bedLength, 0)} mm`) : ""}
    </dl>
    ${
      part.stations.length
        ? `<div class="info-section">${t("stations")}</div>
      <ul class="station-list">${[...part.stations]
        .sort((a, b) => a.left - b.left)
        .map(
          (s, i) => `<li><span class="seq">${i + 1}</span><div><b>${esc(s.upper ?? "–")}</b><b>${esc(s.lower ?? "–")}</b>
            <small>${fmt(s.left, 1)} – ${fmt(s.left + s.length, 1)} mm (${fmt(s.length, 0)})</small></div></li>`,
        )
        .join("")}</ul>`
        : ""
    }`;
}

function renderChips(): void {
  const part = state.part;
  $("#partName").textContent = part?.name ?? "";
  if (!part) {
    $("#chips").innerHTML = "";
    return;
  }
  const st = outlineStats(state.outline);
  const chip = (label: string, value: string) => `<span class="chip">${label} <b>${esc(value)}</b></span>`;
  $("#chips").innerHTML = [
    part.material ? chip("", part.material) : "",
    chip("t", `${fmt(part.thickness, 1)} mm`),
    chip("", `${fmt(st.w, 0)} × ${fmt(st.h, 0)}`),
    chip("", `${part.bends.length} ${t("bends")}`),
  ].join("");
}

// ---------------------------------------------------------------------------
// Bend program (operator mode)
// ---------------------------------------------------------------------------

const inProgram = () => state.settings.viewMode === "program";

/** Bend that stays highlighted when nothing is hovered. */
function baseHighlight(): string | null {
  const step = inProgram() ? currentStep() : null;
  return step ? step.bend.id : state.selectedBend;
}

function currentStep(): ProgramStep | null {
  return state.program?.steps[state.step] ?? null;
}

/** Pushes the program state into the views and the panel. */
function applyProgram(reframe = false): void {
  const on = inProgram() && !!state.program;
  const step = on ? currentStep() : null;
  view2d.setProgram(on ? state.program!.steps : null, state.step);
  view3d.setProgramStep(on ? state.program : null, step, state.stepQ, true, reframe);
  view3d.setHighlight(step ? step.bend.id : state.selectedBend);
  if (!on && state.model) view3d.setFold(state.fold, true);
  renderProgram();
  syncFoldUI();
}

/**
 * Goes to a program step. Going on to the next step (`animated`) shows the
 * operator taking the part out, turning it and putting it back in.
 */
function setStep(index: number, animated = false): void {
  const prog = state.program;
  if (!prog || !prog.steps.length) return;
  stopPlay();
  const next = Math.min(Math.max(index, 0), prog.steps.length - 1);
  if (animated && next === state.step + 1) {
    void transitionTo(next, animToken);
    return;
  }
  state.step = next;
  state.stepQ = 0;
  applyProgram();
}

let animToken = 0;
/** Runs `frame(k)` for k = 0..1 over `duration` ms; false if cancelled (another animation or stop). */
function animate(duration: number, token: number, frame: (k: number) => void): Promise<boolean> {
  return new Promise((resolve) => {
    const start = performance.now();
    const tick = (now: number) => {
      if (token !== animToken) return resolve(false);
      const k = Math.min(1, (now - start) / Math.max(duration, 1));
      frame(k);
      if (k < 1) playRaf = requestAnimationFrame(tick);
      else resolve(true);
    };
    playRaf = requestAnimationFrame(tick);
  });
}

const wait = (ms: number, token: number) => animate(ms, token, () => {});

/** Handling animation from the current step (bent) to step `j` (put in). */
async function transitionTo(j: number, token: number): Promise<boolean> {
  const prog = state.program;
  if (!prog) return false;
  const from = prog.steps[state.step];
  const to = prog.steps[j];
  state.step = j;
  state.stepQ = 0;
  view2d.setProgram(prog.steps, j);
  view3d.setHighlight(to.bend.id);
  renderProgram();
  syncFoldUI();
  const h = to.handling;
  const big = !!h && (h.flip || h.turn !== 0);
  const ok = await animate(big ? 1700 : 700, token, (k) => {
    const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    view3d.setProgramTransition(prog, from, to, e, k >= 1);
  });
  if (!ok || state.program !== prog) {
    if (state.program === prog) view3d.setProgramStep(prog, to, 0, true);
    return false;
  }
  view3d.setProgramStep(prog, to, 0, true);
  return true;
}

/** Plays the program: bend, hand the part over to the next step, bend, … to the end. */
async function playProgram(): Promise<void> {
  const prog = state.program;
  if (!prog?.steps.length) return;
  stopPlay();
  const token = animToken;
  state.playing = true;
  syncFoldUI();
  // At the very end: start over.
  if (state.step === prog.steps.length - 1 && state.stepQ >= 0.999) {
    state.step = 0;
    state.stepQ = 0;
    applyProgram();
  }
  for (;;) {
    const step = prog.steps[state.step];
    const from = state.stepQ >= 0.999 ? 0 : state.stepQ;
    const ok = await animate(2000 * (1 - from), token, (k) => {
      const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
      state.stepQ = from + (1 - from) * e;
      view3d.setProgramStep(prog, step, state.stepQ, k >= 1);
      syncFoldUI();
    });
    if (!ok) return;
    if (state.step >= prog.steps.length - 1) break;
    if (!(await wait(450, token))) return;
    if (!(await transitionTo(state.step + 1, token))) return;
    if (!(await wait(250, token))) return;
  }
  if (token === animToken) {
    state.playing = false;
    syncFoldUI();
  }
}

function handlingText(h: Handling | null): { text: string; attn: boolean; icon: string } {
  if (!h) return { text: t("hFirst"), attn: false, icon: "upload" };
  const a = Math.abs(h.turn);
  if (h.flip) {
    if (a === 0) return { text: t("hFlip"), attn: true, icon: "flip" };
    if (a === 180) return { text: t("hFlipLR"), attn: true, icon: "flip" };
    return { text: t("hFlipTurn", { a: h.turn }), attn: true, icon: "flip" };
  }
  if (a === 0) return { text: t("hSame"), attn: false, icon: "check" };
  if (a === 180) return { text: t("hTurn180"), attn: true, icon: "rotate" };
  return { text: t(h.turn > 0 ? "hTurnL" : "hTurnR", { a }), attn: true, icon: "rotate" };
}

function stationNo(id: string | null): number | null {
  if (!id || !state.program) return null;
  const st = state.program.stations.find((s) => s.id === id);
  const sorted = state.program.stations.filter((s) => s.setup === st?.setup).sort((a, b) => a.left - b.left);
  const i = sorted.findIndex((s) => s.id === id);
  return i < 0 ? null : i + 1;
}

/** Bed with the stations of the step's tool setup to scale, the active one and the part highlighted. */
function bedDiagram(prog: Program, step: ProgramStep): string {
  const setup = step.station?.setup ?? prog.stations[0]?.setup;
  const stations = prog.stations.filter((s) => s.setup === setup);
  const xs = stations.flatMap((s) => [s.left, s.left + s.length]).concat(step.span);
  const bed = prog.bedLength ?? Math.max(...xs, 1000) + 100;
  const W = 300;
  const sx = (x: number) => (x / bed) * W;
  const row = (sd: StationSide, y: number, on: boolean) => {
    let x = sd.left;
    const segs = sd.segments.length ? sd.segments.map((g) => g.length) : [sd.length];
    return segs
      .map((l) => {
        const r = `<rect x="${sx(x)}" y="${y}" width="${Math.max(sx(x + l) - sx(x) - 0.4, 1.5)}" height="12" rx="1" class="${on ? "on" : ""}"/>`;
        x += l;
        return r;
      })
      .join("");
  };
  const rects = stations.map((s) => row(s.upperSide, 8, s.id === step.station?.id) + row(s.lowerSide, 26, s.id === step.station?.id)).join("");
  const part = `<rect x="${sx(step.span[0])}" y="21.5" width="${Math.max(sx(step.span[1]) - sx(step.span[0]), 2)}" height="3" class="part"/>`;
  const fingers = step.fingers
    .filter((f) => f.x !== null)
    .map((f) => `<path d="M${sx(f.pos[0])} 2 l-3.5 -4 h7 z" class="finger" transform="translate(0 4)"/>`)
    .join("");
  const ticks = [0, bed / 2, bed]
    .map((x, i) => `<text x="${sx(x)}" y="52" text-anchor="${["start", "middle", "end"][i]}">${fmt(x, 0)}</text>`)
    .join("");
  return `<svg class="bed" viewBox="-4 -4 ${W + 8} 60" preserveAspectRatio="none"><rect x="0" y="40" width="${W}" height="3" class="beam"/>${rects}${part}${fingers}${ticks}</svg>`;
}

/** Back-gauge values: one big X when all fingers agree, else per finger. */
function gaugeHtml(fingers: ProgramStep["fingers"]): string {
  const same = (k: "x" | "r") => fingers.every((f) => Math.abs((f[k] ?? 0) - (fingers[0][k] ?? 0)) < 0.005);
  const rTxt = (r: number | null) => (r !== null && Math.abs(r) > 0.05 ? fmt(r) : null);
  if (same("x") && same("r")) {
    const f = fingers[0];
    const r = rTxt(f.r);
    return `<div class="prog-big">X <b>${fmt(f.x!)}</b><small>mm</small></div>${r ? `<div class="prog-mid">R <b>${r}</b> mm</div>` : ""}
      <div class="prog-sub">${fingers.map((g) => `${t("progFinger", { n: g.index })}: Z ${fmt(g.pos[0], 1)}`).join(" · ")}</div>`;
  }
  return `<div class="finger-grid">${fingers
    .map((f) => {
      const r = rTxt(f.r);
      return `<div class="finger-cell"><small>${t("progFinger", { n: f.index })}</small><div class="prog-big sm">X${f.index} <b>${fmt(f.x!)}</b></div>${r ? `<div class="prog-mid">R${f.index} <b>${r}</b></div>` : ""}<div class="prog-sub">Z ${fmt(f.pos[0], 1)}</div></div>`;
    })
    .join("")}</div>`;
}

/** Program mode 3D: whole machine / tools and back stops / part only. */
function setDetail(detail: Settings["machineDetail"]): void {
  state.settings.machineDetail = detail;
  saveSettings();
  view3d.setMachineDetail(detail);
  syncDetailButtons();
}

function syncDetailButtons(): void {
  for (const b of document.querySelectorAll<HTMLElement>('[data-action="detail"]')) b.classList.toggle("active", b.dataset.detail === state.settings.machineDetail);
}

let planSetup: number | null = null;
/** Setup plan dialog: segments per station, to scale, and as a table. */
function openSetupPlan(setup?: number): void {
  const prog = state.program;
  if (!prog) return;
  const step = currentStep();
  planSetup = setup ?? step?.station?.setup ?? planSetup ?? prog.stations[0]?.setup ?? 0;
  const dlg = $<HTMLDialogElement>("#planDlg");
  dlg.innerHTML = `
    <div class="dlg-head"><h3>${t("setupPlanTitle")} – ${esc(state.part?.name ?? "")}</h3>
      <div class="row"><button class="btn" data-plan-print>${icon("download", 15)}<span>${t("planPrint")}</span></button>
      <button class="btn ghost icon-only" data-close>${icon("close")}</button></div></div>
    <div class="dlg-body plan-body">${setupPlanHtml(prog, planSetup, inProgram() ? step?.station?.id ?? null : null)}</div>`;
  dlg.onclick = (e) => {
    const target = e.target as HTMLElement;
    if (target === dlg || target.closest("[data-close]")) return dlg.close();
    if (target.closest("[data-plan-print]")) {
      document.body.classList.add("print-plan");
      window.print();
      document.body.classList.remove("print-plan");
      return;
    }
    const tab = target.closest<HTMLElement>("[data-plan-setup]");
    if (tab) openSetupPlan(Number(tab.dataset.planSetup));
  };
  if (!dlg.open) dlg.showModal();
}

function toolRow(kind: "upper" | "lower", name: string | null): string {
  const shape = name ? state.tools?.get(name) : undefined;
  const pic = shape ? toolSvg(shape) : icon(kind === "upper" ? "punch" : "die", 20);
  const info = toolInfo(shape);
  return `<div class="tool-row ${kind}"><i class="${shape ? "real" : ""}">${pic}</i><div><small>${t(kind === "upper" ? "progUpper" : "progLower")}</small><b>${esc(name ?? "–")}</b>${info ? `<em>${info}</em>` : ""}</div></div>`;
}

function renderProgram(): void {
  const panel = $("#progPanel");
  if (!inProgram()) {
    panel.innerHTML = "";
    return;
  }
  const prog = state.program;
  if (!state.part) {
    panel.innerHTML = "";
    return;
  }
  if (!prog || !prog.steps.length) {
    panel.innerHTML = `<div class="prog-empty">${icon("info", 22)}<p>${t("progNone")}</p></div>`;
    return;
  }
  const step = prog.steps[state.step];
  const n = prog.steps.length;
  const prev = state.step > 0 ? prog.steps[state.step - 1] : null;
  const sign = step.bend.angle < 0 ? -1 : 1;
  const ang = formatAngleValue(sign * step.angle);
  const op = /endbend/i.test(step.step.operation)
    ? t("opClose")
    : /prebend/i.test(step.step.operation)
      ? t("opPrebend")
      : /stepradius/i.test(step.step.operation)
        ? t("opStep")
        : "";
  const hd = handlingText(step.handling);
  const gaugeFingers = step.fingers.filter((f) => f.x !== null);
  const f0 = gaugeFingers[0];
  const anyValid = gaugeFingers.some((f) => f.valid);
  const st = step.station;
  const stNo = stationNo(st?.id ?? null);
  const toolChange = !!prev && (prev.station?.id ?? null) !== (st?.id ?? null);
  const chips = prog.steps
    .map((s) => {
      const cls = s.index === state.step ? "on" : s.index < state.step ? "done" : "";
      const flag = s.handling && (s.handling.flip || s.handling.turn) ? " turn" : "";
      return `<button class="chip-step ${cls}${flag}" data-step="${s.index}" title="${t("bend")} ${esc(s.bend.id)}">${s.index + 1}</button>`;
    })
    .join("");
  const setupChange = !!prev && (prev.station?.setup ?? null) !== (st?.setup ?? null);
  const setupNo = st ? setupsOf(prog).findIndex((x) => x.setup === st.setup) + 1 : 0;
  panel.innerHTML = `
    <div class="prog-head">
      <button class="btn icon-only big" data-action="stepPrev" title="${t("progPrev")}" ${state.step === 0 ? "disabled" : ""}>${icon("chevL", 22)}</button>
      <div class="prog-count"><small>${t("progStep")}</small><b>${state.step + 1}</b><span>${t("progOf")} ${n}</span></div>
      <button class="btn primary icon-only big" data-action="stepNext" title="${t("progNext")}" ${state.step === n - 1 ? "disabled" : ""}>${icon("chevR", 22)}</button>
    </div>
    <div class="prog-steps">${chips}</div>

    <section class="prog-card">
      <h4>${t("progAngle")}</h4>
      <div class="prog-big angle">${esc(ang)}</div>
      ${op ? `<span class="badge hem">${esc(op)}</span>` : ""}
    </section>

    <section class="prog-card handling ${hd.attn ? "attn" : ""}">
      <h4>${t("progHandling")}</h4>
      <div class="prog-handling">${icon(hd.icon, 22)}<span>${esc(hd.text)}</span></div>
    </section>

    <section class="prog-card gauge">
      <h4>${t("progGauge")}</h4>
      ${
        f0
          ? `${gaugeHtml(gaugeFingers)}
             ${anyValid ? "" : `<div class="prog-warn">${t("progGaugeOff")}</div>`}`
          : /endbend/i.test(step.step.operation)
            ? `<div class="prog-sub">${t("progNoGaugeHem")}</div>`
            : `<div class="prog-warn">${t("progNoGauge")}</div>`
      }
    </section>

    <section class="prog-card tools ${toolChange ? "attn" : ""}">
      <h4>${t("progTools")}${setupsOf(prog).length > 1 ? ` · ${t("planSetup", { n: setupNo })}` : ""}${stNo ? ` · ${t("progStation", { n: stNo })}` : ""}</h4>
      ${toolRow("upper", step.upperTool)}
      ${toolRow("lower", step.lowerTool)}
      ${st ? `<div class="prog-sub">${fmt(st.left, 1)} – ${fmt(st.left + st.length, 1)} mm · ${fmt(st.length, 0)} mm${st.lowerSegments.length > 1 ? ` (${st.lowerSegments.map((x) => fmt(x, 0)).join(" + ")})` : ""}</div>` : ""}
      ${prog.stations.length ? bedDiagram(prog, step) : ""}
      ${setupChange ? `<div class="prog-warn">${t("progSetupChange", { n: setupNo })}</div>` : toolChange ? `<div class="prog-warn">${t("progToolChange")}</div>` : ""}
      ${prog.stations.length ? `<button class="btn plan-btn" data-action="setupPlan">${icon("plan", 16)}<span>${t("setupPlanTitle")}</span></button>` : ""}
    </section>`;
}

/**
 * Tool shapes of the part's program from the BySoft system folder (desktop),
 * or from samples/bysoft in the browser dev mode. Read only; missing tools
 * keep the generic shapes.
 */
async function loadTools(part: Part): Promise<void> {
  const wanted = new Map<string, "upper" | "lower">();
  for (const s of part.stations) {
    if (s.upper) wanted.set(s.upper, "upper");
    if (s.lower) wanted.set(s.lower, "lower");
  }
  for (const s of part.steps) {
    if (s.upperTool) wanted.set(s.upperTool, "upper");
    if (s.lowerTool) wanted.set(s.lowerTool, "lower");
  }
  const root = state.settings.bysoftSystem;
  if (platform.isDesktop && !root) return;
  // Read-only access to the BySoft system folder (browser dev mode: samples/bysoft).
  const read = async (rel: string): Promise<string | null> => {
    try {
      let bytes: Uint8Array;
      if (platform.isDesktop) bytes = await platform.bysoftRead(root, rel);
      else {
        const res = await fetch(`/samples/bysoft/${rel.split("/").map(encodeURIComponent).join("/")}`);
        if (!res.ok) return null;
        bytes = new Uint8Array(await res.arrayBuffer());
      }
      return await platform.decodeBytes(bytes);
    } catch {
      return null; // not in the library: generic shape
    }
  };
  const lib: ToolLibrary = new Map();
  await Promise.all(
    [...wanted].map(async ([name, kind]) => {
      const xml = await read(toolPath(kind, name));
      const shape = xml ? parseToolBox(xml) : null;
      if (shape) lib.set(name, shape);
    }),
  );
  // Machine (frames, ram, table, back stops) and punch extensions.
  let machine: MachineDef | null = null;
  // Dev: ?machine=<name> tries another machine of the library.
  const machineName = (import.meta.env.DEV && new URLSearchParams(location.search).get("machine")) || part.machine;
  if (machineName) {
    machine = machineCache.get(machineName) ?? null;
    if (!machine && !machineCache.has(machineName)) {
      const xml = await read(machinePath(machineName));
      machine = xml ? parseMachineBox(xml) : null;
      // Parts in separate library files (e.g. back-stop fingers).
      for (const ext of machine?.external ?? []) {
        const x = await read(ext.path);
        if (x) ext.apply(x);
      }
      if (machine) machine.backStops = machine.backStops.filter((b) => b.model.meshes.length || b.model.contour.length);
      machineCache.set(machineName, machine);
    }
  }
  const exts = new Map<string, ExtensionDef>();
  for (const s of part.stations) {
    if (!s.extension || exts.has(s.extension)) continue;
    const xml = await read(extensionPath(s.extension));
    const ext = xml ? parseExtensionBox(xml) : null;
    if (ext) exts.set(s.extension, ext);
  }
  if (state.part !== part) return;
  if (lib.size) state.tools = lib;
  view3d.setToolLibrary(lib.size ? lib : null);
  view3d.setMachineLibrary(machine, exts);
  rebuildModel(false);
}

const machineCache = new Map<string, MachineDef | null>();

/** Small cross-section drawing of a tool for the step card. */
function toolSvg(shape: ToolShape | undefined): string {
  if (!shape) return "";
  const p = shape.profile;
  const xs = p.map((q) => q[0]);
  const ys = p.map((q) => q[1]);
  const x0 = Math.min(...xs), x1 = Math.max(...xs), y0 = Math.min(...ys), y1 = Math.max(...ys);
  const pad = 2;
  const d = p.map((q, i) => `${i ? "L" : "M"}${(q[0] - x0 + pad).toFixed(2)} ${(y1 - q[1] + pad).toFixed(2)}`).join("") + "Z";
  return `<svg class="tool-shape" viewBox="0 0 ${(x1 - x0 + 2 * pad).toFixed(1)} ${(y1 - y0 + 2 * pad).toFixed(1)}"><path d="${d}"/></svg>`;
}

function toolInfo(shape: ToolShape | undefined): string {
  if (!shape) return "";
  const parts = [`H ${fmt(shape.height, 0)}`];
  if (shape.kind === "upper" && shape.radius !== null) parts.push(`R ${fmt(shape.radius, 1)}`);
  if (shape.kind === "lower" && shape.opening !== null) parts.push(`V ${fmt(shape.opening, 0)}`, shape.openingRadius !== null ? `R ${fmt(shape.openingRadius, 1)}` : "");
  if (shape.description) parts.push(esc(shape.description));
  return parts.filter(Boolean).join(" · ");
}

// ---------------------------------------------------------------------------
// Loading
// ---------------------------------------------------------------------------

function rebuildModel(resetCamera: boolean): void {
  if (!state.part) return;
  try {
    state.model = buildFoldModel(state.part, { invert: state.settings.invertBends });
    const b = bounds3(state.model.positionsAt(1));
    state.foldedSize = [b.max[0] - b.min[0], b.max[1] - b.min[1], b.max[2] - b.min[2]];
  } catch (err) {
    console.error(err);
    state.model = null;
    state.foldedSize = null;
    state.program = null;
    toast(`3D: ${(err as Error).message}`, true);
  }
  view3d.setModel(state.model, state.fold);
  try {
    state.program = state.model ? buildProgram(state.model, state.tools) : null;
  } catch (err) {
    console.error(err);
    state.program = null;
  }
  if (!resetCamera) state.step = Math.min(state.step, Math.max((state.program?.steps.length ?? 1) - 1, 0));
  else state.step = 0;
  state.stepQ = 0;
  applyProgram(true);
}

async function loadFile(file: platform.LoadedFile): Promise<void> {
  let part: Part;
  try {
    part = parseBendpart(file.xml, file.name);
  } catch (err) {
    toast(`${t("errorLoad")}: ${(err as Error).message}`, true);
    return;
  }
  state.part = part;
  state.file = { name: file.name, path: file.path, folder: file.folder };
  state.selectedBend = null;
  state.outline = flatOutline(part.surfaces);
  stopPlay();
  state.fold = 1;
  syncFoldUI();
  view2d.setPart(part, state.outline);
  state.tools = null;
  view3d.setToolLibrary(null);
  view3d.setMachineLibrary(null, null);
  rebuildModel(true);
  void loadTools(part);
  $("#emptyState").hidden = true;
  renderChips();
  renderBends();
  renderInfo();
  setStatus("");
  platform.setWindowTitle(`${part.name} – BPV`);

  if (file.path) {
    const recent = [file.path, ...state.settings.recent.filter((p) => p !== file.path)].slice(0, 12);
    state.settings.recent = recent;
    saveSettings();
    if (file.folder && file.folder !== state.folder) await openFolder(file.folder, false);
  }
  renderFiles();
}

async function openPath(path: string): Promise<void> {
  try {
    if (await platform.isDir(path)) {
      await openFolder(path, true);
      return;
    }
    await loadFile(await platform.readPath(path));
  } catch (err) {
    toast(`${t("errorLoad")}: ${String((err as Error)?.message ?? err)}`, true);
  }
}

async function openFolder(path: string, loadFirst: boolean): Promise<void> {
  try {
    state.folderFiles = await platform.listFolder(path);
  } catch (err) {
    toast(String(err), true);
    return;
  }
  state.folder = path;
  state.settings.lastFolder = path;
  saveSettings();
  setTab("files");
  renderFiles();
  if (loadFirst && state.folderFiles.length && !state.part) await openPath(state.folderFiles[0].path);
}

async function actionOpen(): Promise<void> {
  const res = await platform.pickFile(state.folder ?? (state.settings.defaultFolder || undefined));
  if (!res) return;
  if (typeof res === "string") await openPath(res);
  else await loadFile(await platform.readBrowserFile(res));
}

async function actionFolder(): Promise<void> {
  const res = await platform.pickFolder(state.folder ?? (state.settings.defaultFolder || undefined));
  if (res) await openFolder(res, true);
}

async function stepFile(dir: number): Promise<void> {
  if (!state.folderFiles.length) return;
  const f = state.filter.trim().toLowerCase();
  const files = state.folderFiles.filter((e) => !f || e.name.toLowerCase().includes(f));
  if (!files.length) return;
  const idx = files.findIndex((e) => e.path === state.file?.path);
  const next = files[(idx + dir + files.length) % files.length];
  await openPath(next.path);
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

let saveTimer = 0;
function saveSettings(): void {
  clearTimeout(saveTimer);
  saveTimer = window.setTimeout(() => platform.saveSettingsRaw(state.settings).catch(() => {}), 300);
}

function applySettings(): void {
  const s = state.settings;
  document.documentElement.dataset.theme = s.theme;
  setLang(s.language);
  applyTexts();
  view2d.opts.showLabels = s.showLabels;
  view2d.opts.showTools = s.showTools;
  view2d.opts.textSize = s.textSize;
  view2d.draw();
  view3d.setColors({ top: s.topColor, bottom: s.bottomColor, side: s.sideColor, radius: s.radiusColor }, s.highlightRadii);
  view3d.setEdges(s.showEdges);
  view3d.setTags(s.showBendTags);
  view3d.setProjection(s.projection);
  view3d.setMachineDetail(s.machineDetail);
  syncDetailButtons();
  $('[data-action="tags"]').classList.toggle("active", s.showBendTags);
  $('[data-action="ortho"]').classList.toggle("active", s.projection === "ortho");
  view3d.refreshTheme();
  $("#pane3d").style.background = s.background3d || "";
  setViewMode(s.viewMode, false);
  setTab(s.sidebarTab);
  $('[data-action="labels"]').classList.toggle("active", s.showLabels);
  $('[data-action="edges"]').classList.toggle("active", s.showEdges);
  renderBends();
  renderInfo();
  renderChips();
  renderFiles();
  renderRecent();
  setStatus("");
}

function openSettings(): void {
  const s = state.settings;
  const dlg = $<HTMLDialogElement>("#settingsDlg");
  const sw = (key: keyof Settings, label: TKey) =>
    `<label class="field"><span>${t(label)}</span><span class="switch"><input type="checkbox" data-key="${key}" ${s[key] ? "checked" : ""}/><span></span></span></label>`;
  const color = (key: keyof Settings, label: TKey) =>
    `<label class="field"><span>${t(label)}</span><input type="color" data-key="${key}" value="${s[key] || "#1a1f2a"}"/></label>`;
  dlg.innerHTML = `
    <div class="dlg-head"><h3>${t("settings")}</h3><button class="btn ghost icon-only" data-close>${icon("close")}</button></div>
    <div class="dlg-body">
      <div class="field"><span>${t("language")}</span>
        <div class="segmented"><button data-set="language:de" class="${s.language === "de" ? "active" : ""}">Deutsch</button><button data-set="language:en" class="${s.language === "en" ? "active" : ""}">English</button></div></div>
      <div class="field"><span>${t("theme")}</span>
        <div class="segmented"><button data-set="theme:dark" class="${s.theme === "dark" ? "active" : ""}">${t("dark")}</button><button data-set="theme:light" class="${s.theme === "light" ? "active" : ""}">${t("light")}</button></div></div>
      <div class="field"><span>${t("angleMode")}</span>
        <div class="segmented"><button data-set="reverseAngleDisplay:false" class="${!s.reverseAngleDisplay ? "active" : ""}">${t("outsideAngle")}</button><button data-set="reverseAngleDisplay:true" class="${s.reverseAngleDisplay ? "active" : ""}">${t("insideAngle")}</button></div></div>
      ${platform.isDesktop ? `<div class="field"><span>${t("defaultFolder")}</span><div class="row"><input type="text" readonly value="${esc(s.defaultFolder)}" id="defFolder"/><button class="btn" data-pick-folder>${t("choose")}</button></div></div>` : ""}
      ${platform.isDesktop ? `<div class="field"><span>${t("bysoftSystem")}</span><div class="field-stack"><div class="row"><input type="text" id="bysoftDir" value="${esc(s.bysoftSystem)}" spellcheck="false"/><button class="btn" data-pick-bysoft>${t("choose")}</button></div><small class="field-note" id="bysoftNote"></small></div></div>` : ""}
      ${sw("showTools", "showTools")}
      ${sw("invertBends", "invertBends")}
      ${sw("highlightRadii", "highlightRadii")}
      <div class="dlg-section">${t("colors")}</div>
      ${color("topColor", "topColor")}
      ${color("bottomColor", "bottomColor")}
      ${s.highlightRadii ? color("radiusColor", "radiusColor") : ""}
      ${color("sideColor", "sideColor")}
      ${color("background3d", "background")}
      <div class="dlg-section">${t("shortcuts")}</div>
      <div class="shortcut-list">
        <span><kbd>Ctrl</kbd> <kbd>O</kbd></span><span>${t("openFile")}</span>
        <span><kbd>←</kbd> <kbd>→</kbd></span><span>${t("prevNext")}</span>
        <span><kbd>1</kbd> <kbd>2</kbd> <kbd>3</kbd> <kbd>4</kbd></span><span>${t("view2d")} / ${t("viewSplit")} / ${t("view3d")} / ${t("viewProgram")}</span>
        <span><kbd>←</kbd> <kbd>→</kbd> <kbd>Enter</kbd></span><span>${t("viewProgram")}: ${t("progPrev")} · ${t("progNext")}</span>
        <span><kbd>V</kbd> <kbd>E</kbd></span><span>${t("detailCycle")} · ${t("setupPlanTitle")}</span>
        <span><kbd>F</kbd> <kbd>R</kbd></span><span>${t("fit")} · ${t("rotate")}</span>
        <span><kbd>M</kbd> <kbd>L</kbd> <kbd>Esc</kbd></span><span>${t("measurePoint")} · ${t("measureLine")}</span>
        <span><kbd>A</kbd> <kbd>Shift</kbd>+<kbd>A</kbd></span><span>${t("autoDim")} · ${t("nextRef")}</span>
        <span><kbd>Space</kbd></span><span>${t("play")}</span>
        <span><kbd>Ctrl</kbd> <kbd>B</kbd></span><span>${t("files")}</span>
      </div>
    </div>
    <div class="dlg-foot"><button class="btn" data-reset>${t("reset")}</button><button class="btn primary" data-close>${t("close")}</button></div>`;

  dlg.onclick = async (e) => {
    const target = e.target as HTMLElement;
    if (target === dlg || target.closest("[data-close]")) {
      dlg.close();
      return;
    }
    const set = target.closest<HTMLElement>("[data-set]");
    if (set) {
      const [key, raw] = set.dataset.set!.split(":");
      const value = raw === "true" ? true : raw === "false" ? false : raw;
      (state.settings as unknown as Record<string, unknown>)[key] = value;
      saveSettings();
      applySettings();
      openSettings();
      return;
    }
    if (target.closest("[data-pick-folder]")) {
      const folder = await platform.pickFolder(s.defaultFolder || undefined);
      if (folder) {
        state.settings.defaultFolder = folder;
        saveSettings();
        $<HTMLInputElement>("#defFolder").value = folder;
      }
      return;
    }
    if (target.closest("[data-pick-bysoft]")) {
      const folder = await platform.pickFolder(state.settings.bysoftSystem || undefined);
      if (folder) {
        state.settings.bysoftSystem = folder;
        saveSettings();
        $<HTMLInputElement>("#bysoftDir").value = folder;
        checkBysoft();
        if (state.part) void loadTools(state.part);
      }
      return;
    }
    if (target.closest("[data-reset]")) {
      const keep = { recent: state.settings.recent, lastFolder: state.settings.lastFolder };
      state.settings = { ...DEFAULT_SETTINGS, ...keep };
      saveSettings();
      applySettings();
      rebuildModel(false);
      openSettings();
    }
  };
  dlg.oninput = (e) => {
    const input = e.target as HTMLInputElement;
    if (input.id === "bysoftDir") {
      state.settings.bysoftSystem = input.value.trim();
      saveSettings();
      clearTimeout(bysoftTimer);
      bysoftTimer = window.setTimeout(() => {
        checkBysoft();
        if (state.part) void loadTools(state.part);
      }, 400);
      return;
    }
    const key = input.dataset.key as keyof Settings | undefined;
    if (!key) return;
    const value = input.type === "checkbox" ? input.checked : input.value;
    (state.settings as unknown as Record<string, unknown>)[key] = value;
    saveSettings();
    applySettings();
    if (key === "invertBends") rebuildModel(false);
    if (key === "highlightRadii") openSettings();
  };
  if (!dlg.open) dlg.showModal();
  checkBysoft();
}

let bysoftTimer = 0;
/** Shows in the settings what the BySoft system folder contains. */
async function checkBysoft(): Promise<void> {
  const note = document.querySelector<HTMLElement>("#bysoftNote");
  if (!note) return;
  const dirs = await platform.bysoftScan(state.settings.bysoftSystem).catch(() => []);
  const count = (name: string) => dirs.find((d) => d.name.toLowerCase() === name)?.files.length ?? 0;
  const upper = count("uppertools");
  const lower = count("lowertools");
  note.textContent = upper + lower ? t("bysoftFound", { upper, lower }) : t("bysoftMissing");
  note.classList.toggle("bad", !(upper + lower));
}

// ---------------------------------------------------------------------------
// View mode, tabs, splitter, fold
// ---------------------------------------------------------------------------

let sidebarBeforeProgram = false;
function setViewMode(mode: Settings["viewMode"], save = true): void {
  const was = state.settings.viewMode;
  state.settings.viewMode = mode;
  if ((was === "program") !== (mode === "program") || !save) {
    // Operator mode: the whole width for machine view and step card.
    if (mode === "program") {
      sidebarBeforeProgram = $("#body").classList.contains("no-sidebar");
      $("#body").classList.add("no-sidebar");
    } else if (was === "program") $("#body").classList.toggle("no-sidebar", sidebarBeforeProgram);
    stopPlay();
    state.stepQ = 0;
    if (state.part) applyProgram(true);
    else renderProgram();
  }
  $("#workspace").dataset.mode = mode;
  for (const b of $$("#viewMode button")) b.classList.toggle("active", b.dataset.mode === mode);
  applySplit();
  if (save) {
    saveSettings();
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        view2d.fit();
        view3d.frame(mode === "program" ? "machine" : "iso", false);
      }),
    );
  }
}

function applySplit(): void {
  const r = state.settings.viewMode === "program" ? Math.min(state.settings.splitRatio, 0.45) : state.settings.splitRatio;
  const split = state.settings.viewMode === "split" || state.settings.viewMode === "program";
  $("#pane2d").style.flex = split ? `0 0 ${r * 100}%` : "1 1 100%";
  $("#pane3d").style.flex = "1 1 0";
}

function setTab(tab: Settings["sidebarTab"]): void {
  state.settings.sidebarTab = tab;
  for (const b of $$(".tabs button")) b.classList.toggle("active", b.dataset.tab === tab);
  for (const p of $$(".tab-panel")) p.classList.toggle("active", p.dataset.panel === tab);
}

function syncFoldUI(): void {
  const range = $<HTMLInputElement>("#foldRange");
  const prog = inProgram() && !!state.program?.steps.length;
  const pct = Math.round((prog ? state.stepQ : state.fold) * 100);
  $("#foldStep").textContent = prog ? `${t("progStep")} ${state.step + 1}` : "";
  range.value = String(pct);
  range.style.setProperty("--fill", `${pct}%`);
  $("#foldOut").textContent = `${pct}%`;
  $('[data-action="play"]').innerHTML = icon(state.playing ? "pause" : "play");
}

let playRaf = 0;
function stopPlay(): void {
  animToken++;
  state.playing = false;
  cancelAnimationFrame(playRaf);
  syncFoldUI();
}

function togglePlay(): void {
  if (!state.model) return;
  if (inProgram() && state.program?.steps.length) {
    if (state.playing) {
      stopPlay();
      view3d.setProgramStep(state.program, currentStep(), state.stepQ, true);
      return;
    }
    return void playProgram();
  }
  if (state.playing) {
    stopPlay();
    view3d.setFold(state.fold, true);
    return;
  }
  state.playing = true;
  const from = state.fold >= 0.999 ? 0 : state.fold;
  const duration = 2600 * (1 - from);
  const start = performance.now();
  const step = (now: number) => {
    const k = Math.min(1, (now - start) / Math.max(duration, 1));
    const e = k < 0.5 ? 2 * k * k : 1 - Math.pow(-2 * k + 2, 2) / 2;
    state.fold = from + (1 - from) * e;
    view3d.setFold(state.fold, k >= 1);
    syncFoldUI();
    if (k < 1 && state.playing) playRaf = requestAnimationFrame(step);
    else stopPlay();
  };
  syncFoldUI();
  playRaf = requestAnimationFrame(step);
}

// ---------------------------------------------------------------------------
// Export
// ---------------------------------------------------------------------------

async function exportImage(which: "2d" | "3d"): Promise<void> {
  if (!state.part) return;
  const bytes = which === "2d" ? await view2d.toPNG() : await view3d.toPNG();
  const path = await platform.saveFile(`${state.part.name}_${which}.png`, bytes, { name: "PNG", extensions: ["png"] }, state.file?.folder);
  if (path) toast(t("saved", { path }));
}

async function exportDxf(): Promise<void> {
  if (!state.part) return;
  const text = flatPatternDxf(state.part, state.outline, (a) => formatAngleValue(a).replace("−", "-"));
  const path = await platform.saveFile(`${state.part.name}.dxf`, new TextEncoder().encode(text), { name: "DXF", extensions: ["dxf"] }, state.file?.folder);
  if (path) toast(t("saved", { path }));
}

// ---------------------------------------------------------------------------
// Events
// ---------------------------------------------------------------------------

function bindEvents(): void {
  document.addEventListener("click", async (e) => {
    const target = e.target as HTMLElement;
    const actionEl = target.closest<HTMLElement>("[data-action]");
    if (actionEl) {
      const a = actionEl.dataset.action!;
      switch (a) {
        case "open": return actionOpen();
        case "folder": return actionFolder();
        case "settings": return openSettings();
        case "sidebar": $("#body").classList.toggle("no-sidebar"); return;
        case "prev": return stepFile(-1);
        case "next": return stepFile(1);
        case "fit2d": return view2d.fit();
        case "rotate2d": return view2d.rotate();
        case "measurePoint": return view2d.setMode("point");
        case "measureLine": return view2d.setMode("line");
        case "clearDims": return view2d.clearDims();
        case "autoDim": return view2d.toggleAuto();
        case "nextRef": return view2d.nextReference();
        case "labels":
          state.settings.showLabels = !state.settings.showLabels;
          saveSettings();
          return applySettings();
        case "textUp":
        case "textDown":
          state.settings.textSize = Math.min(28, Math.max(8, state.settings.textSize + (a === "textUp" ? 1 : -1)));
          saveSettings();
          view2d.opts.textSize = state.settings.textSize;
          return view2d.draw();
        case "iso":
        case "front":
        case "top":
        case "right":
        case "overview":
          return view3d.frame(a as ViewPreset);
        case "edges":
          state.settings.showEdges = !state.settings.showEdges;
          saveSettings();
          view3d.setEdges(state.settings.showEdges);
          actionEl.classList.toggle("active", state.settings.showEdges);
          return;
        case "xray": {
          const on = !actionEl.classList.contains("active");
          actionEl.classList.toggle("active", on);
          return view3d.setXray(on);
        }
        case "tags":
          state.settings.showBendTags = !state.settings.showBendTags;
          saveSettings();
          return applySettings();
        case "ortho":
          state.settings.projection = state.settings.projection === "ortho" ? "persp" : "ortho";
          saveSettings();
          return applySettings();
        case "play": return togglePlay();
        case "shot2d": return exportImage("2d");
        case "shot3d": return exportImage("3d");
        case "exportDxf": return exportDxf();
        case "setupPlan": return openSetupPlan();
        case "detail": return setDetail(actionEl.dataset.detail as Settings["machineDetail"]);
        case "stepPrev": return setStep(state.step - 1);
        case "stepNext": return setStep(state.step + 1, true);
      }
    }
    const mode = target.closest<HTMLElement>("#viewMode button");
    if (mode) return setViewMode(mode.dataset.mode as Settings["viewMode"]);
    const tab = target.closest<HTMLElement>(".tabs button");
    if (tab) {
      setTab(tab.dataset.tab as Settings["sidebarTab"]);
      saveSettings();
      return;
    }
    const fileItem = target.closest<HTMLElement>(".file-list li[data-path]");
    if (fileItem) return openPath(fileItem.dataset.path!);
    const chip = target.closest<HTMLElement>(".chip-step[data-step]");
    if (chip) return setStep(Number(chip.dataset.step));
    const bendRow = target.closest<HTMLElement>("#bendTable tbody tr[data-bend]");
    if (bendRow) return selectBend(bendRow.dataset.bend!, false);
  });

  $("#bendTable").addEventListener("mouseover", (e) => {
    const row = (e.target as HTMLElement).closest<HTMLElement>("tr[data-bend]");
    const id = row?.dataset.bend ?? null;
    view2d.setHighlight(id ?? baseHighlight());
    view3d.setHighlight(id ?? baseHighlight());
  });
  $("#bendTable").addEventListener("mouseleave", () => {
    view2d.setHighlight(state.selectedBend);
    view3d.setHighlight(state.selectedBend);
  });

  $<HTMLInputElement>("#fileFilter").addEventListener("input", (e) => {
    state.filter = (e.target as HTMLInputElement).value;
    renderFiles();
  });

  const range = $<HTMLInputElement>("#foldRange");
  range.addEventListener("input", () => {
    const value = Number(range.value) / 100;
    stopPlay();
    if (inProgram() && state.program?.steps.length) {
      state.stepQ = value;
      view3d.setProgramStep(state.program, currentStep(), state.stepQ, false);
    } else {
      state.fold = value;
      view3d.setFold(state.fold, false);
    }
    syncFoldUI();
  });
  range.addEventListener("change", () => {
    if (inProgram() && state.program?.steps.length) view3d.setProgramStep(state.program, currentStep(), state.stepQ, true);
    else view3d.setFold(state.fold, true);
  });

  // Splitter
  const splitter = $("#splitter");
  splitter.addEventListener("pointerdown", (e) => {
    splitter.setPointerCapture(e.pointerId);
    splitter.classList.add("dragging");
    const rect = $("#workspace").getBoundingClientRect();
    const move = (ev: PointerEvent) => {
      state.settings.splitRatio = Math.min(0.85, Math.max(0.15, (ev.clientX - rect.left) / rect.width));
      applySplit();
    };
    const up = () => {
      splitter.classList.remove("dragging");
      splitter.removeEventListener("pointermove", move);
      splitter.removeEventListener("pointerup", up);
      saveSettings();
    };
    splitter.addEventListener("pointermove", move);
    splitter.addEventListener("pointerup", up);
  });
  splitter.addEventListener("dblclick", () => {
    state.settings.splitRatio = 0.5;
    applySplit();
    saveSettings();
  });

  // Keyboard
  window.addEventListener("keydown", (e) => {
    if ((e.target as HTMLElement).closest("input, dialog")) {
      if (e.key === "Escape") (e.target as HTMLElement).blur();
      return;
    }
    const ctrl = e.ctrlKey || e.metaKey;
    const key = e.key.toLowerCase();
    if (ctrl && key === "o") {
      e.preventDefault();
      if (e.shiftKey) actionFolder();
      else actionOpen();
    } else if (ctrl && key === "b") {
      e.preventDefault();
      $("#body").classList.toggle("no-sidebar");
    } else if (ctrl) {
      return;
    } else if (inProgram() && state.program?.steps.length && ["arrowright", "arrowleft", "enter", "home", "end"].includes(key)) {
      e.preventDefault();
      if (key === "arrowright" || key === "enter") setStep(state.step + 1, true);
      else if (key === "arrowleft") setStep(state.step - 1);
      else if (key === "home") setStep(0);
      else setStep(state.program.steps.length - 1);
    } else if (key === "arrowright" || key === "pagedown") {
      e.preventDefault();
      stepFile(1);
    } else if (key === "arrowleft" || key === "pageup") {
      e.preventDefault();
      stepFile(-1);
    } else if (key === "1") setViewMode("2d");
    else if (key === "2") setViewMode("split");
    else if (key === "3") setViewMode("3d");
    else if (key === "4" || key === "p") setViewMode(inProgram() ? "split" : "program");
    else if (key === "e" && state.program?.stations.length) openSetupPlan();
    else if (key === "v" && inProgram()) {
      const order: Settings["machineDetail"][] = ["machine", "tools", "part"];
      setDetail(order[(order.indexOf(state.settings.machineDetail) + 1) % 3]);
    }
    else if (key === "f") {
      view2d.fit();
      view3d.frame(inProgram() ? "machine" : "iso");
    } else if (key === "r") view2d.rotate();
    else if (key === "m") view2d.setMode("point");
    else if (key === "l") view2d.setMode("line");
    else if (key === "a" && e.shiftKey) view2d.nextReference();
    else if (key === "a") view2d.toggleAuto();
    else if (key === "escape") {
      view2d.cancel();
      if (state.selectedBend) selectBend(state.selectedBend);
    } else if (key === "delete" || key === "backspace") view2d.clearDims();
    else if (key === " ") {
      e.preventDefault();
      togglePlay();
    }
  });

  // Browser drag & drop (desktop uses the native event below).
  const overlay = $("#dropOverlay");
  window.addEventListener("dragover", (e) => {
    e.preventDefault();
    if (!platform.isDesktop) overlay.classList.add("on");
  });
  window.addEventListener("dragleave", (e) => {
    if (!e.relatedTarget) overlay.classList.remove("on");
  });
  window.addEventListener("drop", async (e) => {
    e.preventDefault();
    overlay.classList.remove("on");
    if (platform.isDesktop) return;
    const file = e.dataTransfer?.files?.[0];
    if (file) await loadFile(await platform.readBrowserFile(file));
  });
  platform.onDesktopDrop(
    (paths) => {
      if (paths[0]) openPath(paths[0]);
    },
    (on) => overlay.classList.toggle("on", on),
  );
}

// ---------------------------------------------------------------------------
// Start
// ---------------------------------------------------------------------------

async function main(): Promise<void> {
  state.settings = normalizeSettings(await platform.loadSettingsRaw());
  setLang(state.settings.language as Lang);
  document.documentElement.dataset.theme = state.settings.theme;
  $("#app").innerHTML = shell();
  if (!platform.isDesktop) for (const el of $$("[data-desktop]")) el.style.display = "none";

  view2d = new View2D($("#host2d"), {
    showLabels: state.settings.showLabels,
    showTools: state.settings.showTools,
    textSize: state.settings.textSize,
    formatAngle: formatBendAngle,
  });
  view3d = new View3D($("#host3d"));
  if (import.meta.env.DEV) Object.assign(window, { __bpv: { view2d, view3d, state } });

  view2d.onStatus = (text) => setStatus(text, true);
  view2d.onCursor = (p) => {
    $("#cursor").textContent = p ? `X ${fmt(p[0], 2)}   Y ${fmt(p[1], 2)}` : "";
  };
  view2d.onModeChange = (mode) => {
    $('[data-action="measurePoint"]').classList.toggle("active", mode === "point");
    $('[data-action="measureLine"]').classList.toggle("active", mode === "line");
  };
  view2d.onAutoChange = (on) => $('[data-action="autoDim"]').classList.toggle("active", on);
  view2d.onBendHover = (id, x, y) => {
    showTooltip(id, x, y);
    view3d.setHighlight(id ?? baseHighlight());
  };
  view2d.onBendClick = (id) => {
    selectBend(id);
    setTab("bends");
  };
  view3d.formatScreen = (step) => {
    const fingers = step.fingers.filter((f) => f.x !== null);
    const same = fingers.every((f) => Math.abs(f.x! - fingers[0].x!) < 0.005);
    const gauge = fingers.length
      ? same
        ? [`X ${fmt(fingers[0].x!)}`]
        : fingers.map((f) => `X${f.index} ${fmt(f.x!)}`)
      : ["—"];
    const sign = step.bend.angle < 0 ? -1 : 1;
    return {
      step: step.index + 1,
      steps: state.program?.steps.length ?? 1,
      angle: formatAngleValue(sign * step.angle),
      gauge,
      tools: [step.upperTool, step.lowerTool].filter(Boolean).join("  /  "),
      handling: handlingText(step.handling).text,
    };
  };
  view3d.formatTag = (id) => {
    const b = state.part?.bends.find((x) => x.id === id);
    return { text: String(b?.sequence ?? id), dir: b?.angle ?? 0 };
  };
  view3d.onBendHover = (id, x, y) => {
    showTooltip(id, x, y);
    view2d.setHighlight(id ?? baseHighlight());
  };
  view3d.onBendClick = (id) => {
    selectBend(id);
    setTab("bends");
  };

  bindEvents();
  applySettings();
  syncFoldUI();

  const start = await platform.startupPath();
  if (start) await openPath(start);
  else {
    const folder = state.settings.lastFolder || state.settings.defaultFolder;
    if (folder && platform.isDesktop) await openFolder(folder, false).catch(() => {});
  }

  // Dev/test hook: load a sample via URL (?sample=name) in browser mode.
  const sample = new URLSearchParams(location.search).get("sample");
  if (sample && !platform.isDesktop) {
    const res = await fetch(`/samples/${encodeURIComponent(sample)}.bendpart`);
    if (res.ok) {
      const xml = await platform.decodeBytes(new Uint8Array(await res.arrayBuffer()));
      await loadFile({ name: sample, path: null, folder: null, xml });
    }
  }
}

main();
