// Tool setup plan (Einrichtplan): which segments go where on the press brake,
// per tool setup, drawn to scale with positions, plus a table to work from.

import type { StationSide, ToolStation } from "../core/model.ts";
import type { Program } from "../core/program.ts";
import { fmt, t } from "../i18n.ts";

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Automatic tool changer cabinet (as opposed to manual placement). */
export const isAutoCabinet = (name: string | null) => !!name && /auto|mtc|changer/i.test(name) && !/manu/i.test(name);

export interface SetupInfo {
  setup: number;
  stations: ToolStation[];
  /** Program steps (1-based) bent with this setup. */
  steps: number[];
}

export function setupsOf(program: Program): SetupInfo[] {
  const map = new Map<number, SetupInfo>();
  for (const s of program.stations) {
    if (!map.has(s.setup)) map.set(s.setup, { setup: s.setup, stations: [], steps: [] });
    map.get(s.setup)!.stations.push(s);
  }
  for (const st of program.steps) {
    const s = st.station?.setup;
    if (s !== undefined) map.get(s)?.steps.push(st.index + 1);
  }
  for (const info of map.values()) info.stations.sort((a, b) => a.left - b.left);
  return [...map.values()].sort((a, b) => a.setup - b.setup);
}

const segText = (side: StationSide) =>
  side.segments.length
    ? side.segments
        .map((g) => `${fmt(g.length, 0)}${g.hornLength ? ` (${t("horn")} ${g.hornLength < 0 ? "←" : "→"})` : ""}`)
        .join(" + ")
    : fmt(side.length, 0);

/** Scale drawing of one setup: extension, punches, dies, with positions. */
function drawing(info: SetupInfo, bedLength: number | null, activeStation: string | null): string {
  const xs = info.stations.flatMap((s) => [s.upperSide.left, s.upperSide.left + s.upperSide.length, s.lowerSide.left, s.lowerSide.left + s.lowerSide.length]);
  const bed = bedLength ?? Math.max(...xs) + 200;
  const lo = Math.max(0, Math.min(...xs) - 120);
  const hi = Math.min(bed, Math.max(...xs) + 120);
  const W = 1000;
  const sx = (x: number) => ((x - lo) / Math.max(hi - lo, 1)) * W;
  const rowH = 46;
  const yExt = 34;
  const yUp = yExt + 30;
  const yLow = yUp + rowH + 26;
  const yDim = yLow + rowH + 18;
  let svg = "";
  // Bed overview: where the zoomed range lies on the whole bed.
  svg += `<rect x="0" y="0" width="${W}" height="8" rx="2" class="bed-all"/>`;
  svg += `<rect x="${(lo / bed) * W}" y="0" width="${((hi - lo) / bed) * W}" height="8" rx="2" class="bed-zoom"/>`;
  svg += `<text x="0" y="22" class="ax">0</text><text x="${W}" y="22" class="ax" text-anchor="end">${fmt(bed, 0)} mm</text>`;

  const segs = (side: StationSide, y: number, kind: "up" | "low" | "ext", on: boolean) => {
    let out = "";
    const list = side.segments.length ? side.segments : [{ length: side.length, hornLength: 0, hornHeight: 0, cabinet: null }];
    let x = side.left;
    const h = kind === "ext" ? 22 : rowH;
    for (const g of list) {
      const x0 = sx(x);
      const w = Math.max(sx(x + g.length) - x0, 1);
      const auto = isAutoCabinet(g.cabinet);
      out += `<rect x="${x0}" y="${y}" width="${w}" height="${h}" class="seg ${kind} ${on ? "on" : ""} ${auto ? "auto" : ""}"><title>${fmt(g.length, 0)} mm${g.cabinet ? ` · ${esc(g.cabinet)}` : ""}</title></rect>`;
      if (g.hornLength) {
        // Horn: inside the segment at the tip; the body above is shorter there.
        const hl = Math.min(Math.abs(g.hornLength), g.length);
        const hx0 = g.hornLength < 0 ? x0 : sx(x + g.length - hl);
        const hw = Math.abs(sx(x + hl) - sx(x));
        const hy = kind === "up" ? y : y + h - 12;
        out += `<rect x="${hx0}" y="${hy}" width="${hw}" height="${h - 12}" class="seg cut"/>`;
        out += `<rect x="${hx0}" y="${kind === "up" ? y + h - 12 : y}" width="${hw}" height="12" class="seg horn ${on ? "on" : ""}"/>`;
      }
      if (w > 26) out += `<text x="${x0 + w / 2}" y="${y + h / 2 + 4}" class="len" text-anchor="middle">${fmt(g.length, 0)}</text>`;
      x += g.length;
    }
    return out;
  };

  info.stations.forEach((s, i) => {
    const on = s.id === activeStation;
    if (s.extensionSide) svg += segs(s.extensionSide, yExt, "ext", on);
    svg += segs(s.upperSide, yUp, "up", on);
    svg += segs(s.lowerSide, yLow, "low", on);
    // Station number between the rows.
    const mx = sx(s.lowerSide.left + s.lowerSide.length / 2);
    svg += `<circle cx="${mx}" cy="${yUp + rowH + 13}" r="10" class="no ${on ? "on" : ""}"/><text x="${mx}" y="${yUp + rowH + 17}" class="no-t" text-anchor="middle">${i + 1}</text>`;
    // Position dimensions (from the left end of the bed).
    const dim = (side: StationSide, y: number, above: boolean) => {
      const a = sx(side.left);
      const b = sx(side.left + side.length);
      const ty = above ? y - 6 : y + 13;
      return `<line x1="${a}" y1="${y}" x2="${b}" y2="${y}" class="dim"/><line x1="${a}" y1="${y - 4}" x2="${a}" y2="${y + 4}" class="dim"/><line x1="${b}" y1="${y - 4}" x2="${b}" y2="${y + 4}" class="dim"/>
        <text x="${a}" y="${ty}" class="pos">${fmt(side.left, 1)}</text>`;
    };
    svg += dim(s.lowerSide, yDim, false);
    if (Math.abs(s.upperSide.left - s.lowerSide.left) > 0.05 || Math.abs(s.upperSide.length - s.lowerSide.length) > 0.05) svg += dim(s.upperSide, yUp - 6, true);
  });
  svg += `<text x="-6" y="${yUp + rowH / 2 + 4}" class="row" text-anchor="end">${t("progUpper")}</text>`;
  svg += `<text x="-6" y="${yLow + rowH / 2 + 4}" class="row" text-anchor="end">${t("progLower")}</text>`;
  return `<svg class="plan-svg" viewBox="-110 -4 ${W + 120} ${yDim + 26}">${svg}</svg>`;
}

/** Whole plan as HTML (all setups, the one of the current step first selected). */
export function setupPlanHtml(program: Program, selected: number, activeStation: string | null): string {
  const setups = setupsOf(program);
  if (!setups.length) return `<p class="empty-note">${t("planNone")}</p>`;
  const cur = setups.find((s) => s.setup === selected) ?? setups[0];
  const tabs =
    setups.length > 1
      ? `<div class="segmented plan-tabs">${setups
          .map(
            (s, i) =>
              `<button data-plan-setup="${s.setup}" class="${s === cur ? "active" : ""}">${t("planSetup", { n: i + 1 })}<small>${s.steps.length ? ` · ${t("progStep")} ${s.steps.join(", ")}` : ""}</small></button>`,
          )
          .join("")}</div>`
      : "";
  const rows = cur.stations
    .map((s, i) => {
      const side = (sd: StationSide) => `<td><b>${esc(sd.tool ?? "–")}</b></td><td class="num">${fmt(sd.left, 1)} – ${fmt(sd.left + sd.length, 1)}</td><td class="segs">${segText(sd)}</td>`;
      const cab = [...new Set([...s.upperSide.segments, ...s.lowerSide.segments].map((g) => g.cabinet).filter((c): c is string => !!c))];
      const steps = program.steps.filter((st) => st.station?.id === s.id).map((st) => st.index + 1);
      return `<tr class="${s.id === activeStation ? "on" : ""}"><td><span class="seq">${i + 1}</span></td>${side(s.upperSide)}${side(s.lowerSide)}
        <td>${s.extension ? esc(s.extension) : ""}</td><td>${cab.map((c) => `<span class="badge ${isAutoCabinet(c) ? "auto" : ""}">${esc(c)}</span>`).join(" ")}</td><td>${steps.join(", ")}</td></tr>`;
    })
    .join("");
  return `${tabs}
    ${drawing(cur, program.bedLength, activeStation)}
    <div class="plan-legend"><span><i class="seg-sw"></i>${t("planManual")}</span><span><i class="seg-sw auto"></i>${t("planAuto")}</span><span><i class="seg-sw horn"></i>${t("horn")}</span><span>${t("planPosNote")}</span></div>
    <table class="plan-table">
      <thead><tr><th>#</th><th>${t("progUpper")}</th><th>${t("planPos")}</th><th>${t("planSegments")}</th><th>${t("progLower")}</th><th>${t("planPos")}</th><th>${t("planSegments")}</th><th>${t("planExt")}</th><th>${t("planCabinet")}</th><th>${t("progStep")}</th></tr></thead>
      <tbody>${rows}</tbody>
    </table>`;
}
