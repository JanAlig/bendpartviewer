import type { Lang } from "./i18n.ts";

export interface Settings {
  language: Lang;
  theme: "dark" | "light";
  reverseAngleDisplay: boolean;
  invertBends: boolean;
  defaultFolder: string;
  lastFolder: string;
  recent: string[];
  topColor: string;
  bottomColor: string;
  sideColor: string;
  radiusColor: string;
  background3d: string;
  showEdges: boolean;
  showBendTags: boolean;
  highlightRadii: boolean;
  projection: "persp" | "ortho";
  showLabels: boolean;
  showTools: boolean;
  textSize: number;
  viewMode: "split" | "2d" | "3d" | "program";
  splitRatio: number;
  sidebarTab: "files" | "bends" | "info";
  /** BySoft system folder with the tool and machine library (read only). */
  bysoftSystem: string;
  /** Program mode 3D: whole machine, tools and back stops, or the part only. */
  machineDetail: "machine" | "tools" | "part";
}

export const DEFAULT_SETTINGS: Settings = {
  language: "de",
  theme: "dark",
  reverseAngleDisplay: false,
  invertBends: false,
  defaultFolder: "",
  lastFolder: "",
  recent: [],
  topColor: "#73b8fa",
  bottomColor: "#f0b429",
  sideColor: "#3b4252",
  radiusColor: "#7ddc4a",
  background3d: "",
  showEdges: true,
  showBendTags: true,
  highlightRadii: false,
  projection: "persp",
  showLabels: true,
  showTools: true,
  textSize: 12,
  viewMode: "split",
  splitRatio: 0.5,
  sidebarTab: "files",
  machineDetail: "machine",
  bysoftSystem: typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent) ? "C:\\BystronicData\\BySoftCam\\System" : "",
};

/** Accept settings from older versions (BPV v3 snake_case keys) too. */
export function normalizeSettings(raw: unknown): Settings {
  const s: Settings = { ...DEFAULT_SETTINGS };
  if (!raw || typeof raw !== "object") return s;
  const r = raw as Record<string, unknown>;
  const pick = <K extends keyof Settings>(key: K, ...aliases: string[]) => {
    for (const k of [key as string, ...aliases]) {
      const v = r[k];
      if (v !== undefined && v !== null && typeof v === typeof DEFAULT_SETTINGS[key]) {
        s[key] = v as Settings[K];
        return;
      }
    }
  };
  pick("language");
  pick("theme");
  pick("reverseAngleDisplay", "reverse_angle_display");
  pick("invertBends");
  pick("defaultFolder", "default_folder");
  pick("lastFolder");
  pick("topColor", "top_color");
  pick("bottomColor", "bottom_color");
  pick("sideColor");
  pick("radiusColor", "radius_color");
  pick("background3d");
  pick("showEdges");
  pick("showBendTags");
  pick("highlightRadii");
  pick("projection");
  pick("showLabels");
  pick("showTools");
  pick("textSize");
  pick("viewMode");
  pick("splitRatio");
  pick("sidebarTab");
  pick("bysoftSystem");
  pick("machineDetail");
  if (!["machine", "tools", "part"].includes(s.machineDetail)) s.machineDetail = "machine";
  if (Array.isArray(r.recent)) s.recent = r.recent.filter((x) => typeof x === "string").slice(0, 12);
  if (s.language !== "de" && s.language !== "en") s.language = "de";
  if (!["split", "2d", "3d", "program"].includes(s.viewMode)) s.viewMode = "split";
  if (s.projection !== "ortho") s.projection = "persp";
  s.splitRatio = Math.min(0.85, Math.max(0.15, s.splitRatio));
  s.textSize = Math.min(28, Math.max(8, s.textSize));
  return s;
}
