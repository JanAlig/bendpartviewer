# BPV 4 – Bendpart Viewer

Desktop viewer for Bystronic `.bendpart` files – **Windows and Linux**.
Flat pattern and folded part side by side, and the bend program step by step at the press brake.

*developed by Jan Alig*

**🇩🇪 Deutsche Anleitung mit Bildern: [docs/ANLEITUNG.md](docs/ANLEITUNG.md)**

![BPV: 2D flat pattern and 3D part](docs/images/viewer.png)

## Features

### Viewer
- 2D flat pattern and folded 3D part side by side (divider can be dragged), dark and light theme
- Sidebar: all `.bendpart` files of a folder (search, ← → to step through), bend table in bend
  sequence, part info (material, thickness, flat and folded size, weight, tools, machine)
- 3D folded from bend radius, thickness and bend deduction; fold animation, X-ray, edges, view presets
- 2D measuring with snapping (point-to-point, edge-to-edge, angle), DXF export of the flat pattern, PNG export
- Drag & drop, file association (double-click a `.bendpart` opens BPV), German / English

![Fold animation](docs/images/fold.png)

### Automatic dimensioning
`A` dimensions every bend from the edge it is gauged against at the press brake – a reachable straight
outer edge or the flange of an earlier bend – plus the overall size. `Shift+A` switches the stop of the
selected bend.

![Automatic dimensioning](docs/images/autodim.png)

### Bend program for the operator
`4` (or **Program**) shows the bend sequence stored in the file by BySoft, step by step:
bend angle, handling (turn over, rotate), back gauge **X / R** per finger, punch and die with station,
and the part in the press brake. `Space` plays the whole sequence – bend, take the part out, turn it,
put it back in, next bend – with the back gauge driving to each position.

![Bend program](docs/images/program.png)

| Side view (tools and back stops) | Handling between steps |
| --- | --- |
| ![Side view](docs/images/program-side.png) | ![Turning the part over](docs/images/handling.png) |

- 3D view levels (`V`): whole machine / part with tools and back stops / part only
- **Setup plan** (`E`): every tool setup to scale – stations, segments, horns, extensions, positions,
  tool changer or manual – printable
- **BySoft system folder** (Settings, default `C:\BystronicData\BySoftCam\System`): real punch and die
  contours, the real machine (frames, ram with tool clamping, table) and back-stop fingers.
  BPV only reads there: files are opened read-only with full sharing, never written or locked.
  Without the folder, generic shapes are used.

![Setup plan](docs/images/setup-plan.png)

![Press brake](docs/images/machine.png)

## Install

Download the installer from the [releases](../../releases):

| System | File |
| --- | --- |
| Windows 10/11 | `BPV_4.x.x_x64-setup.exe` (installer, no admin rights) or `.msi` |
| Linux (all) | `BPV_4.x.x_amd64.AppImage` – `chmod +x`, then start |
| Debian / Ubuntu / Mint | `BPV_4.x.x_amd64.deb` – `sudo apt install ./BPV_*.deb` |
| Fedora / openSUSE | `BPV-4.x.x-1.x86_64.rpm` |

Windows needs the WebView2 runtime (part of Windows 10/11; the installer fetches it if missing).
Builds of every pull request are attached to its GitHub Actions run (*Artifacts*).

## Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Ctrl+O` / `Ctrl+Shift+O` | Open file / folder |
| `←` `→` | Previous / next file (in the bend program: previous / next step) |
| `1` `2` `3` `4` | 2D / split / 3D / bend program |
| `Enter` | Bend program: next step |
| `Space` | Play fold animation / bend sequence |
| `V` / `E` | Bend program: 3D view level / setup plan |
| `F` | Fit views |
| `R` | Rotate 2D view by 90° |
| `M` / `L` | Point-to-point / edge-to-edge measure |
| `A` / `Shift+A` | Auto-dimension / switch the stop of the selected bend |
| `Esc` / `Del` | Cancel / clear dimensions |
| `Ctrl+B` | Show / hide sidebar |

Mouse: wheel = zoom, drag = pan (2D) / rotate (3D), right-drag = pan (3D), double-click = fit.

## Development

Requirements: Node.js 20+, Rust (stable); on Linux the WebKitGTK libraries:

```bash
sudo apt install build-essential pkg-config libdbus-1-dev libssl-dev libxdo-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf
```

On Windows: Git, Node.js LTS, Rust (rustup) and the Visual Studio Build Tools ("Desktop development with C++").

```bash
npm ci
npm test               # parser, 3D fold, bend program and tool tests on all samples
npm run tauri dev      # desktop app with hot reload
npm run tauri build    # installers in src-tauri/target/release/bundle/
npm run dev            # browser only: http://localhost:1420/?sample=Ash%20Pan
```

GitHub Actions tests and builds Windows and Linux installers on every push and pull request;
a tag `v*` creates a draft release with all installers.

### Project layout

```
src/core/      file format, geometry, 3D folding, bend program, tools / machine library, auto-dimensioning, DXF
src/ui/        2D canvas view, 3D view, press brake scene, setup plan, icons
src/main.ts    application shell, sidebar, program panel, settings, shortcuts
src-tauri/     Rust: read-only file access, gzip, settings, dialogs, installer config
samples/       example .bendpart files and a few BySoft tool contours
docs/          German guide and screenshots
legacy/        BPV v3 (Python/Tk), kept for reference
```

### How the 3D model is built

Every `BendSurface` is a flat plate of the flat pattern; neighbouring plates meet at the bend line in
the middle of the bend zone. Its width is the bend allowance from the file's `BendDeduction`
(fallback: DIN 6935 k-factor). Folding rolls the zone onto a cylinder with the inner `BendRadius`, so
flanges come out at their outer dimensions. `npm test` checks every sample: angle between plates =
bend angle, no gap at the seams, 0 % = flat pattern, short flanges = Bysoft's `AmsBack/FrontFlangeLength`,
and for the bend program that the stop edge sits at the file's back-gauge X / Z.
