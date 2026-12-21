# BPV 4 – Bendpart Viewer

Desktop viewer for Bystronic `.bendpart` files – **Windows and Linux**.

*developed by Jan Alig*

2D flat pattern and folded 3D part side by side, with measuring tools, bend table and fold animation.

*Deutsch weiter unten.*

---

## English

### What's new in v4

BPV 4 is a complete rewrite with [Tauri](https://tauri.app) (Rust) and a web UI (TypeScript + three.js):

- **Runs on Windows and Linux** (installer, `.AppImage`, `.deb`, `.rpm`), small download, fast start
- **New 3D engine**: real-time OpenGL view, folded from bend radius, thickness and bend deduction
  - fold animation (0–100 %) with play button
  - X-ray mode, edge lines, view presets, smooth orbit/zoom/pan
  - trays and boxes are turned open side up automatically
- **New UI**: dark and light theme, split view with draggable divider, sidebar with
  - **Files**: all `.bendpart` files of a folder, search, ← → to step through
  - **Bends**: bend table in bend sequence – angle, radius, length, non-default tools, hems
  - **Info**: material, thickness, flat and folded size, area, approx. weight, tools, machine
- Hover a bend in 2D, 3D or the table: it lights up everywhere, with a tooltip
- **Bend program for the operator** (`4` or the *Program* button): the bend sequence, tools and back-gauge
  positions stored in the `.bendpart` file (from Bysoft), step by step with big numbers:
  bend angle, what to do with the part (turn over front↔back / left↔right, rotate), back gauge **X** (and R),
  punch and die with their station, and the tool setup on the bed to scale. The 3D view shows the part in
  the press brake – die, punch, back-gauge fingers – and `Space` plays the bend; the right-side view
  (`3D → right`) shows the cross-section as at the machine. 2D shows the step numbers on the bend lines,
  the current bend and the fingers with the X dimension. `←` `→` / `Enter` go through the steps.
  The bend animation is like at the machine: the punch comes down onto the sheet first, then pushes it
  into the die between the shoulders. `Space` plays the whole sequence: bend, take the part out, turn it
  as needed (animated), put it back in, next bend. Each back-gauge finger shows its own X / R.
  The whole press brake is modelled (generic design, sized from the bed length): side frames, table,
  ram with hydraulic cylinders and clamps, back gauge with crossbar, carriages and fingers that drive
  to each step's position, control pendant showing the step, foot switch, safety laser, workshop floor.
  3D toolbar (or `V`): whole machine / part with tools and back stops / part only; *fit whole machine*;
  the right-side view cuts the machine open at the part. With the BySoft system folder the real machine
  (frames, ram with tool clamping, table, back-stop fingers) is read from `BendingMachines/`.
- **Setup plan** (`E` or the button on the tool card): every tool setup to scale – stations, segments
  left to right with lengths, horns, extensions, positions from the left end of the bed, tool changer
  or manual – plus a table; printable. Only the setup of the current step is on the machine in 3D.
- **BySoft system folder** (settings, default `C:\BystronicData\BySoftCam\System`): the real punch and
  die contours (`UpperTools/*.box`, `LowerTools/*.box`) with their segments are drawn in the press brake
  view and on the step card (height, V opening, radii). Without the folder, generic shapes are used.
  BPV only reads there – files are opened read-only with full sharing, never written or locked.
- **Automatic dimensioning** (`A`): every bend is dimensioned from the edge it is gauged against at the
  press brake – a straight outer edge parallel to the bend that a back-gauge finger can reach, or the
  flange of a bend done earlier in the sequence. One dimension per bend plus the overall size;
  oblique bends get the coordinates of their ends. Select a bend and press `Shift+A` to switch its stop.
- 2D measuring with snapping (corners, midpoints, edges): point-to-point and edge-to-edge (distance or angle)
- 3D: bend sequence tags, orthographic view, soft shadow; bend zones in sheet colour (optional highlight)
- Bend labels placed so they don't overlap
- Export: flat pattern as **DXF**, 2D/3D view as **PNG**
- Drag & drop of files and folders, file association for `.bendpart` (double-click opens BPV)
- German / English, outside or inside angle display

### Install

Download from the GitHub release:

| System | File |
| --- | --- |
| Windows 10/11 | `BPV_4.x.x_x64-setup.exe` (installer, no admin rights) or `.msi` |
| Linux (all) | `BPV_4.x.x_amd64.AppImage` – `chmod +x`, then start |
| Debian / Ubuntu / Mint | `BPV_4.x.x_amd64.deb` – `sudo apt install ./BPV_*.deb` |
| Fedora / openSUSE | `BPV-4.x.x-1.x86_64.rpm` |

Windows needs the WebView2 runtime (part of Windows 10/11; the installer fetches it if missing).

### Keyboard shortcuts

| Key | Action |
| --- | --- |
| `Ctrl+O` / `Ctrl+Shift+O` | Open file / folder |
| `←` `→` | Previous / next file in the folder |
| `1` `2` `3` `4` | 2D / split / 3D / bend program |
| `←` `→` `Enter` | Bend program: previous / next step |
| `E` | Setup plan |
| `F` | Fit both views |
| `R` | Rotate 2D view by 90° |
| `M` / `L` | Point-to-point / edge-to-edge measure |
| `A` / `Shift+A` | Auto-dimension / switch the stop of the selected bend |
| `Esc` / `Del` | Cancel / clear dimensions |
| `Space` | Play fold animation |
| `Ctrl+B` | Show / hide sidebar |

Mouse: wheel = zoom, drag = pan (2D) / rotate (3D), right-drag = pan (3D), double-click = fit.

### Development

Requirements: Node.js 20+, Rust (stable), and on Linux the WebKitGTK libraries:

```bash
sudo apt install build-essential pkg-config libdbus-1-dev libssl-dev libxdo-dev libwebkit2gtk-4.1-dev libayatana-appindicator3-dev librsvg2-dev patchelf
```

```bash
npm install
npm test               # parser + 3D fold tests on all samples
npm run tauri dev      # desktop app with hot reload
npm run tauri build    # installers in src-tauri/target/release/bundle/
npm run dev            # browser only: http://localhost:1420/?sample=Ash%20Pan
```

GitHub Actions builds Windows and Linux on every push. A tag `v*` creates a draft release with all installers.

### Project layout

```
src/core/      file format, geometry, 3D folding, bend program, auto-dimensioning, DXF export (no UI, tested)
src/ui/        2D canvas view, 3D three.js view, press brake scene, icons
src/main.ts    application shell, sidebar, settings, shortcuts
src-tauri/     Rust: file access, gzip, settings, dialogs, installer config
samples/       example .bendpart files
legacy/        BPV v3 (Python/Tk), kept for reference
```

### How the 3D model is built

Every `BendSurface` is a flat plate of the flat pattern. Neighbouring plates meet at the bend line,
which is the centre of the bend zone. Its width is the bend allowance, derived from the file's
`BendDeduction` (fallback: DIN 6935 k-factor). When folding, the zone is rolled onto a cylinder with
the inner `BendRadius`, so flanges come out at their outer dimensions (e.g. `test_5050x5` → 50 × 50 mm).
Cut-outs reaching into a bend zone are kept. Positive bend angles fold towards the top side
(confirmed with the `SheetHandling` of all samples); if a part looks inverted, use
*Settings → Invert bend direction*.

`npm test` checks the fold against independent criteria for every sample: angle between plate
normals = bend angle, no gap at the seams, 0 % fold = flat pattern, and the short flange lengths
against Bysoft's own `AmsBack/FrontFlangeLength`.

---

## Deutsch

### Neu in v4

BPV 4 ist komplett neu gebaut mit [Tauri](https://tauri.app) (Rust) und einer Web-Oberfläche (TypeScript + three.js):

- **Läuft auf Windows und Linux** (Installer, `.AppImage`, `.deb`, `.rpm`), kleiner Download, schneller Start
- **Neue 3D-Ansicht**: echtes OpenGL in Echtzeit, gefaltet aus Biegeradius, Blechdicke und Biegeabzug
  - Faltanimation (0–100 %) mit Play-Taste
  - Röntgenmodus, Kantenlinien, Standardansichten, flüssiges Drehen/Zoomen/Verschieben
  - Wannen und Kästen werden automatisch mit der Öffnung nach oben gezeigt
- **Neue Oberfläche**: dunkles und helles Design, geteilte Ansicht mit verschiebbarem Trenner, Seitenleiste mit
  - **Dateien**: alle `.bendpart`-Dateien eines Ordners, Suche, mit ← → durchblättern
  - **Biegungen**: Biegetabelle in Biegefolge – Winkel, Radius, Länge, abweichende Werkzeuge, Umschläge
  - **Info**: Material, Dicke, Abwicklungs- und Fertigmass, Fläche, ca. Gewicht, Werkzeuge, Maschine
- Biegung in 2D, 3D oder Tabelle anfahren: sie leuchtet überall auf, mit Tooltip
- **Biegeprogramm für den Bediener** (`4` oder Knopf *Programm*): die in der `.bendpart`-Datei (aus Bysoft)
  hinterlegte Biegefolge mit Werkzeugen und Anschlagpositionen, Schritt für Schritt mit grossen Zahlen:
  Biegewinkel, was mit dem Teil zu tun ist (wenden vorne↔hinten / links↔rechts, drehen), Hinteranschlag
  **X** (und R), Ober- und Unterwerkzeug mit Station und der Werkzeugaufbau massstäblich auf dem Tisch.
  Die 3D-Ansicht zeigt das Teil in der Abkantpresse – Matrize, Stempel, Anschlagfinger –, `Leertaste`
  spielt die Biegung ab; die Seitenansicht (3D → rechts) zeigt den Schnitt wie an der Maschine. In 2D
  stehen die Schrittnummern auf den Biegelinien, die aktuelle Biegung und die Finger mit dem X-Mass.
  `←` `→` / `Enter` blättern durch die Schritte. Die Biegeanimation läuft wie an der Maschine: erst fährt
  der Stempel aufs Blech, dann drückt er es zwischen den Matrizenschultern ins V. `Leertaste` spielt die
  ganze Folge ab: biegen, Teil herausnehmen, wenn nötig drehen/wenden (animiert), einlegen, nächste Biegung.
  Jeder Anschlagfinger zeigt sein eigenes X / R. Die ganze Abkantpresse ist nachgebaut (generisches Design,
  Grösse aus der Tischlänge): Ständer, Tisch, Oberwange mit Hydraulikzylindern und Klemmen, Hinteranschlag mit
  Traverse, Schlitten und Fingern, die pro Schritt auf ihre Position fahren, Bedienpult mit Schrittanzeige,
  Fussschalter, Lasersicherung, Hallenboden. 3D-Werkzeugleiste: *ganze Maschine*; die Seitenansicht schneidet
  die Maschine beim Teil auf. Ansicht umschalten (Werkzeugleiste oder `V`): ganze Maschine / Teil mit Werkzeugen
  und Anschlägen / nur Teil. Mit dem BySoft-Systemordner wird die echte Maschine (Ständer, Oberwange mit
  Werkzeugklemmung, Tisch, Anschlagfinger) aus `BendingMachines/` gelesen.
- **Einrichtplan** (`E` oder Knopf in der Werkzeug-Karte): jede Werkzeugeinrichtung massstäblich – Stationen,
  Segmente von links nach rechts mit Längen, Hörner, Verlängerungen, Positionen ab linkem Tischende,
  Werkzeugwechsler oder manuell – plus Tabelle, druckbar. In 3D steht nur die Einrichtung des aktuellen Schritts.
- **BySoft-Systemordner** (Einstellungen, Standard `C:\BystronicData\BySoftCam\System`): die echten
  Stempel- und Matrizenkonturen (`UpperTools/*.box`, `LowerTools/*.box`) mit ihren Segmenten erscheinen in der
  Maschinenansicht und auf der Schritt-Karte (Höhe, V-Öffnung, Radien). Ohne Ordner: generische Formen.
  BPV liest dort nur – Dateien werden schreibgeschützt und ohne Sperre geöffnet, nie geschrieben.
- **Automatische Bemassung** (`A`): jede Biegung wird ab der Kante bemasst, an der sie an der Abkantpresse
  angelegt wird – eine gerade Aussenkante parallel zur Biegung, die der Hinteranschlag erreicht, oder der
  Schenkel einer in der Biegefolge früheren Biegung. Ein Mass pro Biegung plus Gesamtmasse; schräge
  Biegungen werden über ihre Endpunkte bemasst. Biegung wählen und `Shift+A` wechselt den Anschlag.
- 2D-Messen mit Fang (Ecken, Mitten, Kanten): Punkt-zu-Punkt und Kante-zu-Kante (Abstand oder Winkel)
- 3D: Biegefolge-Marken, orthografische Ansicht, weicher Schatten; Biegezonen in Blechfarbe (optional hervorhebbar)
- Biegewinkel-Labels überlappen sich nicht mehr
- Export: Abwicklung als **DXF**, 2D/3D-Ansicht als **PNG**
- Dateien und Ordner per Drag & Drop, Dateizuordnung für `.bendpart` (Doppelklick öffnet BPV)
- Deutsch / Englisch, Aussen- oder Innenwinkel

### Installation

Aus dem GitHub-Release herunterladen:

| System | Datei |
| --- | --- |
| Windows 10/11 | `BPV_4.x.x_x64-setup.exe` (Installer, ohne Adminrechte) oder `.msi` |
| Linux (alle) | `BPV_4.x.x_amd64.AppImage` – `chmod +x`, dann starten |
| Debian / Ubuntu / Mint | `BPV_4.x.x_amd64.deb` – `sudo apt install ./BPV_*.deb` |
| Fedora / openSUSE | `BPV-4.x.x-1.x86_64.rpm` |

Windows braucht die WebView2-Runtime (in Windows 10/11 enthalten; der Installer lädt sie sonst nach).

### Tastenkürzel

| Taste | Funktion |
| --- | --- |
| `Ctrl+O` / `Ctrl+Shift+O` | Datei / Ordner öffnen |
| `←` `→` | Vorherige / nächste Datei im Ordner |
| `1` `2` `3` `4` | 2D / Geteilt / 3D / Biegeprogramm |
| `←` `→` `Enter` | Biegeprogramm: vorheriger / nächster Schritt |
| `E` | Einrichtplan |
| `F` | Beide Ansichten einpassen |
| `R` | 2D-Ansicht um 90° drehen |
| `M` / `L` | Punkt-zu-Punkt / Kante-zu-Kante messen |
| `A` / `Shift+A` | Automatisch bemassen / Anschlag der gewählten Biegung wechseln |
| `Esc` / `Entf` | Abbrechen / Masse löschen |
| `Leertaste` | Faltanimation abspielen |
| `Ctrl+B` | Seitenleiste ein/aus |

Maus: Rad = Zoom, Ziehen = Verschieben (2D) / Drehen (3D), Rechts-Ziehen = Verschieben (3D), Doppelklick = Einpassen.

### Entwicklung

Siehe englischen Abschnitt oben (`npm install`, `npm test`, `npm run tauri dev`, `npm run tauri build`).
GitHub Actions baut bei jedem Push Windows und Linux; ein Tag `v*` erzeugt einen Release-Entwurf mit allen Installern.

### Hinweis zur 3D-Faltung

Positive Biegewinkel falten zur Oberseite (geprüft mit dem `SheetHandling` aller Beispieldateien).
Wirkt ein Teil verkehrt, hilft *Einstellungen → Biegerichtung umkehren*.
Die alte Python-Version (BPV v3) liegt unter `legacy/`.
