// Abstraction over the desktop shell (Tauri) and a plain browser fallback.
// The browser mode is used for development and makes the UI testable.

export interface LoadedFile {
  name: string;
  path: string | null;
  folder: string | null;
  xml: string;
}

export interface FileEntry {
  name: string;
  path: string;
  size: number;
  modified: number;
}

export const isDesktop = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;

const SETTINGS_KEY = "bpv.settings";

async function tauriInvoke<T>(cmd: string, args?: Record<string, unknown>): Promise<T> {
  const { invoke } = await import("@tauri-apps/api/core");
  return invoke<T>(cmd, args);
}

export async function decodeBytes(bytes: Uint8Array): Promise<string> {
  let data = bytes;
  if (bytes[0] === 0x1f && bytes[1] === 0x8b) {
    const stream = new Blob([bytes as BlobPart]).stream().pipeThrough(new DecompressionStream("gzip"));
    data = new Uint8Array(await new Response(stream).arrayBuffer());
  }
  return new TextDecoder("utf-8").decode(data).replace(/^\uFEFF/, "");
}

export async function readPath(path: string): Promise<LoadedFile> {
  return tauriInvoke<LoadedFile>("read_bendpart", { path });
}

export async function readBrowserFile(file: File): Promise<LoadedFile> {
  const xml = await decodeBytes(new Uint8Array(await file.arrayBuffer()));
  return { name: file.name.replace(/\.bendpart$/i, ""), path: null, folder: null, xml };
}

export async function listFolder(path: string): Promise<FileEntry[]> {
  if (!isDesktop) return [];
  return tauriInvoke<FileEntry[]>("list_folder", { path });
}

export async function isDir(path: string): Promise<boolean> {
  if (!isDesktop) return false;
  return tauriInvoke<boolean>("is_dir", { path });
}

export async function startupPath(): Promise<string | null> {
  if (!isDesktop) return null;
  return tauriInvoke<string | null>("startup_path");
}

export async function loadSettingsRaw(): Promise<unknown> {
  if (isDesktop) {
    try {
      return await tauriInvoke<unknown>("load_settings");
    } catch {
      return null;
    }
  }
  try {
    return JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? "null");
  } catch {
    return null;
  }
}

export async function saveSettingsRaw(value: unknown): Promise<void> {
  if (isDesktop) {
    await tauriInvoke("save_settings", { settings: value });
    return;
  }
  localStorage.setItem(SETTINGS_KEY, JSON.stringify(value));
}

/** Shows an open dialog. Returns null if cancelled. */
export async function pickFile(defaultPath?: string): Promise<string | File | null> {
  if (isDesktop) {
    const { open } = await import("@tauri-apps/plugin-dialog");
    const res = await open({
      multiple: false,
      directory: false,
      defaultPath: defaultPath || undefined,
      filters: [{ name: "Bendpart", extensions: ["bendpart", "xml"] }],
    });
    return typeof res === "string" ? res : null;
  }
  return new Promise((resolve) => {
    const input = document.createElement("input");
    input.type = "file";
    input.accept = ".bendpart,.xml";
    input.onchange = () => resolve(input.files?.[0] ?? null);
    input.click();
  });
}

export async function pickFolder(defaultPath?: string): Promise<string | null> {
  if (!isDesktop) return null;
  const { open } = await import("@tauri-apps/plugin-dialog");
  const res = await open({ directory: true, multiple: false, defaultPath: defaultPath || undefined });
  return typeof res === "string" ? res : null;
}

/** Save bytes to a user-chosen file. Returns the path (or file name in browser mode). */
export async function saveFile(
  suggestedName: string,
  bytes: Uint8Array,
  filter: { name: string; extensions: string[] },
  defaultFolder?: string | null,
): Promise<string | null> {
  if (isDesktop) {
    const { save } = await import("@tauri-apps/plugin-dialog");
    const sep = defaultFolder && defaultFolder.includes("\\") ? "\\" : "/";
    const target = await save({
      defaultPath: defaultFolder ? `${defaultFolder}${sep}${suggestedName}` : suggestedName,
      filters: [filter],
    });
    if (!target) return null;
    const { invoke } = await import("@tauri-apps/api/core");
    await invoke("write_file", bytes, { headers: { path: encodeURIComponent(target) } });
    return target;
  }
  const url = URL.createObjectURL(new Blob([bytes as BlobPart]));
  const a = document.createElement("a");
  a.href = url;
  a.download = suggestedName;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
  return suggestedName;
}

export async function setWindowTitle(title: string): Promise<void> {
  document.title = title;
  if (!isDesktop) return;
  try {
    const { getCurrentWindow } = await import("@tauri-apps/api/window");
    await getCurrentWindow().setTitle(title);
  } catch {
    /* ignore */
  }
}

/** Calls back with dropped paths (desktop) – browser drops are handled via DOM events. */
export async function onDesktopDrop(cb: (paths: string[]) => void, hover: (on: boolean) => void): Promise<void> {
  if (!isDesktop) return;
  const { getCurrentWebview } = await import("@tauri-apps/api/webview");
  await getCurrentWebview().onDragDropEvent((event) => {
    const p = event.payload;
    if (p.type === "enter" || p.type === "over") hover(true);
    else if (p.type === "leave") hover(false);
    else if (p.type === "drop") {
      hover(false);
      cb(p.paths);
    }
  });
}

export interface LibraryFolder {
  name: string;
  files: string[];
}

/** Sub-folders and files of the BySoft system folder (listing only, nothing is opened). */
export async function bysoftScan(root: string): Promise<LibraryFolder[]> {
  if (!isDesktop || !root) return [];
  return tauriInvoke<LibraryFolder[]>("bysoft_scan", { root });
}

/** One file of the BySoft system folder, read-only and without locking it. */
export async function bysoftRead(root: string, rel: string): Promise<Uint8Array> {
  const data = await tauriInvoke<ArrayBuffer | number[]>("bysoft_read", { root, rel });
  return data instanceof ArrayBuffer ? new Uint8Array(data) : new Uint8Array(data);
}

export const isWindows = typeof navigator !== "undefined" && /windows/i.test(navigator.userAgent);
