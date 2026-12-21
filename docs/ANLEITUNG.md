# BPV – Anleitung

*BPV 4 – Bendpart Viewer · developed by Jan Alig*

BPV zeigt Bystronic-`.bendpart`-Dateien als Abwicklung (2D) und als gebogenes Teil (3D) und führt den
Bediener Schritt für Schritt durch das Biegeprogramm an der Abkantpresse.

**Inhalt**

1. [Installation](#1-installation)
2. [Erster Start](#2-erster-start)
3. [Die Oberfläche](#3-die-oberfläche)
4. [2D: Abwicklung, Messen, Bemassen](#4-2d-abwicklung-messen-bemassen)
5. [3D: gebogenes Teil](#5-3d-gebogenes-teil)
6. [Biegeprogramm für den Bediener](#6-biegeprogramm-für-den-bediener)
7. [Einrichtplan](#7-einrichtplan)
8. [BySoft-Systemordner](#8-bysoft-systemordner)
9. [Einstellungen](#9-einstellungen)
10. [Tastenkürzel](#10-tastenkürzel)
11. [Fragen und Probleme](#11-fragen-und-probleme)

---

## 1. Installation

Die Installer stehen unter **Releases** im GitHub-Projekt.

| System | Datei | So geht's |
| --- | --- | --- |
| Windows 10/11 | `BPV_4.x.x_x64-setup.exe` | Doppelklick, installiert ohne Administratorrechte |
| Windows (Firmen-Verteilung) | `BPV_4.x.x_x64_en-US.msi` | per Softwareverteilung |
| Linux (alle) | `BPV_4.x.x_amd64.AppImage` | `chmod +x BPV_*.AppImage`, dann starten |
| Debian / Ubuntu / Mint | `BPV_4.x.x_amd64.deb` | `sudo apt install ./BPV_*.deb` |
| Fedora / openSUSE | `BPV-4.x.x-1.x86_64.rpm` | `sudo dnf install ./BPV-*.rpm` |

Windows braucht die WebView2-Laufzeit. Sie ist in Windows 10/11 enthalten; fehlt sie, lädt der Installer sie nach.

Nach der Installation öffnet ein Doppelklick auf eine `.bendpart`-Datei direkt BPV.

## 2. Erster Start

![Startbildschirm](images/start.png)

- **Datei öffnen**: Knopf *Öffnen* oder `Ctrl+O`, oder die Datei ins Fenster ziehen.
- **Ordner öffnen**: Knopf *Ordner öffnen* oder `Ctrl+Shift+O`. Alle `.bendpart`-Dateien des Ordners
  erscheinen links unter *Dateien*; mit `←` `→` blättert man durch.
- Unter *Zuletzt geöffnet* stehen die letzten Dateien.

## 3. Die Oberfläche

![Abwicklung und 3D nebeneinander](images/viewer.png)

- **Oben**: Öffnen, Datei vor/zurück, Name und Kennwerte des Teils (Material, Dicke, Grösse, Anzahl Biegungen)
  und rechts die Ansicht: **2D**, **Geteilt**, **3D** oder **Programm** (Tasten `1`–`4`).
- **Seitenleiste** (`Ctrl+B` blendet sie aus):
  - *Dateien* – Dateien des geöffneten Ordners mit Suche
  - *Biegungen* – Biegetabelle in Biegefolge: Winkel, Radius, Länge, abweichende Werkzeuge, Umschläge
  - *Info* – Material, Dicke, Abwicklungs- und Fertigmass, Fläche, Gewicht, Werkzeuge, Maschine, Werkzeugaufbau
- **Biegung anfahren**: Mit der Maus über eine Biegung in 2D, 3D oder in der Tabelle – sie leuchtet überall auf,
  ein Tooltip zeigt Winkel, Radius, Länge und Werkzeuge.
- Der Trenner zwischen 2D und 3D lässt sich verschieben (Doppelklick setzt ihn zurück).

## 4. 2D: Abwicklung, Messen, Bemassen

Werkzeugleiste oben in der 2D-Ansicht:

| Werkzeug | Taste | Funktion |
| --- | --- | --- |
| Einpassen | `F` | ganze Abwicklung ins Fenster |
| Drehen | `R` | Ansicht um 90° drehen |
| Punkt-zu-Punkt | `M` | Abstand zweier Punkte (fängt Ecken, Mitten, Kanten) |
| Kante-zu-Kante | `L` | Abstand paralleler Kanten oder Winkel zwischen zwei Kanten |
| Automatisch bemassen | `A` | Bemassungsvorschlag (siehe unten) |
| Anschlag wechseln | `Shift+A` | anderer Anschlag für die gewählte Biegung |
| Masse löschen | `Entf` | alle Masse weg |
| Labels, Schrift kleiner/grösser | | Biegewinkel ein/aus, Textgrösse |
| DXF / Bild | | Abwicklung als DXF, Ansicht als PNG speichern |

**Automatische Bemassung** (`A`): Jede Biegung wird ab der Kante bemasst, an der sie an der Abkantpresse
angelegt wird – eine gerade Aussenkante, die der Hinteranschlag erreicht, oder der Schenkel einer früher
gebogenen Biegung. Dazu kommen die Gesamtmasse. Passt ein Anschlag nicht, Biegung anklicken und `Shift+A`.

![Automatische Bemassung](images/autodim.png)

Maus: Rad = Zoom, Ziehen = Verschieben, Doppelklick = Einpassen.

## 5. 3D: gebogenes Teil

![Faltanimation](images/fold.png)

- **Faltung**: Schieberegler unten (0 % = flach, 100 % = fertig) oder *Play* bzw. `Leertaste`.
- Werkzeugleiste: Iso, vorne, oben, rechts; Kantenlinien; Röntgen; Biegefolge-Nummern; orthografische Ansicht; Bild speichern.
- Maus: Ziehen = Drehen, Rechts-Ziehen = Verschieben, Rad = Zoom, Doppelklick = Einpassen.
- Oberseite blau, Unterseite gelb (Farben in den Einstellungen änderbar).

## 6. Biegeprogramm für den Bediener

Taste `4` oder Knopf **Programm**. BPV liest die in der `.bendpart`-Datei von BySoft hinterlegte Biegefolge
mit Werkzeugen und Anschlagpositionen und zeigt sie Schritt für Schritt.

![Biegeprogramm](images/program.png)

### Die Schritt-Karte (rechts)

- **Schritt x von y** mit grossen Pfeiltasten; darunter alle Schritte als Kacheln
  (ein Punkt an der Kachel heisst: das Teil muss vorher gedreht oder gewendet werden).
- **Biegewinkel** – bei Umschlägen mit *Vorbiegen* bzw. *Zudrücken*.
- **Teil** – was vor dem Schritt mit dem Teil zu tun ist: *Teil einlegen*, *Gleiche Lage wie vorher*,
  *Wenden: vorne ↔ hinten*, *Wenden: links ↔ rechts*, *90° nach links/rechts drehen* usw.
  Orange umrandet, wenn etwas zu tun ist.
- **Hinteranschlag** – **X** (und **R**, wenn nicht 0) in Gold; haben die Finger unterschiedliche Werte,
  steht jeder Finger einzeln da (*X1*, *X2*). Darunter die Z-Positionen der Finger.
- **Werkzeug** – Ober- und Unterwerkzeug mit Querschnitt, Höhe, V-Öffnung, Radius und Zeichnungsnummer,
  Station und Position auf dem Tisch, darunter der Tisch mit allen Stationen massstäblich.
  Ein Hinweis erscheint, wenn eine andere Station oder Einrichtung gebraucht wird.

### 2D im Programm

- Die Schrittnummern stehen auf den Biegelinien; die aktuelle Biegung ist rot, erledigte grau.
- Die Anschlagfinger sind als goldene Marker an der Anschlagkante eingezeichnet, mit dem X-Mass.

### 3D im Programm

- Das Teil liegt so in der Abkantpresse, wie es eingelegt wird: Matrize, Stempel, Anschlagfinger (gold).
- **Faltung** / `Leertaste`: Der Stempel fährt aufs Blech, dann wird gebogen – wie an der Maschine.
- **Play** spielt die ganze Folge ab: biegen, Teil herausnehmen, drehen/wenden, einlegen, nächste Biegung.
  Der Hinteranschlag fährt dabei auf die nächste Position.
- Schritt wechseln: `→` / `Enter` (mit Animation des Umlegens), `←` zurück, oder die Pfeile an der Zeitleiste.
- **Ansicht** (Knöpfe in der 3D-Leiste oder `V`): *ganze Maschine* – *Teil mit Werkzeugen und Anschlägen* – *nur Teil*.
- **Seitenansicht** (3D-Knopf *rechts*): schneidet die Maschine beim Teil auf, so sieht man Stempel,
  Matrize, Blech und Finger im Schnitt.

| Seitenansicht | Umlegen zwischen zwei Schritten |
| --- | --- |
| ![Seitenansicht](images/program-side.png) | ![Teil wenden](images/handling.png) |

![Ganze Maschine](images/machine.png)

> Die Bilder zeigen die eingebaute generische Maschine. Mit dem BySoft-Systemordner (Kapitel 8)
> erscheint die echte Maschine aus BySoft.

## 7. Einrichtplan

Taste `E` oder Knopf **Einrichtplan** in der Werkzeug-Karte.

![Einrichtplan](images/setup-plan.png)

- Jede Werkzeugeinrichtung massstäblich: oben die Stempelsegmente, unten die Matrizensegmente,
  von links nach rechts mit ihren Längen, Positionen ab dem linken Tischende, Stationsnummern.
- **Hörner** sind orange markiert: unten an der Spitze hat das Segment die volle Länge, darüber ist es kürzer.
- Blau hinterlegt: Segmente aus dem Werkzeugwechsler; weiss: von Hand einzusetzen.
- Mehrere Einrichtungen erscheinen als Reiter mit den Schritten, die sie brauchen.
- Tabelle darunter: Werkzeug, Position, Segmente, Verlängerung, Lager, Schritte. **Drucken** druckt den Plan.

## 8. BySoft-Systemordner

In den **Einstellungen** (Zahnrad oben rechts) steht der BySoft-Systemordner,
Standard `C:\BystronicData\BySoftCam\System`. Darunter zeigt BPV, wie viele Werkzeuge es dort findet.

Mit dem Ordner zeigt BPV:

- die echten Stempel- und Matrizenkonturen mit ihren Segmenten (`UpperTools`, `LowerTools`),
- Werkzeugverlängerungen (`UpperToolExtensions`),
- die echte Maschine der Datei (`BendingMachines`): Ständer, Oberwange mit Werkzeugklemmung, Tisch mit Matrizenaufnahme,
- die echten Anschlagfinger (`BendingMachines` bzw. `BackStopModels`).

**BPV liest dort nur.** Dateien werden schreibgeschützt und ohne Sperre geöffnet; BySoft kann sie
gleichzeitig lesen, schreiben oder umbenennen. BPV schreibt nie in diesen Ordner.

Ohne Ordner (oder wenn ein Werkzeug fehlt) zeichnet BPV allgemeine Formen.

## 9. Einstellungen

- Sprache (Deutsch / English), Design (dunkel / hell)
- Winkelanzeige: Aussen- oder Innenwinkel
- Standardordner für *Ordner öffnen*
- BySoft-Systemordner (siehe oben)
- Werkzeuge in den Biegelabels anzeigen, Biegerichtung umkehren, Biegezonen hervorheben
- Farben für Oberseite, Unterseite, Seitenflächen, Hintergrund
- *Zurücksetzen* stellt alles auf den Auslieferungszustand

## 10. Tastenkürzel

| Taste | Funktion |
| --- | --- |
| `Ctrl+O` / `Ctrl+Shift+O` | Datei / Ordner öffnen |
| `←` `→` | Vorherige / nächste Datei – im Programm: vorheriger / nächster Schritt |
| `Enter` | Programm: nächster Schritt |
| `1` `2` `3` `4` | 2D / Geteilt / 3D / Programm |
| `Leertaste` | Faltung bzw. Biegefolge abspielen |
| `V` | Programm: ganze Maschine / Werkzeuge / nur Teil |
| `E` | Einrichtplan |
| `F` | Ansichten einpassen |
| `R` | 2D um 90° drehen |
| `M` / `L` | Punkt-zu-Punkt / Kante-zu-Kante messen |
| `A` / `Shift+A` | Automatisch bemassen / Anschlag wechseln |
| `Esc` / `Entf` | Abbrechen / Masse löschen |
| `Ctrl+B` | Seitenleiste ein/aus |

## 11. Fragen und Probleme

**Das Teil wirkt verkehrt herum gebogen.**
Einstellungen → *Biegerichtung umkehren*.

**Im Programm fehlt die Biegefolge.**
Die Datei enthält keine Biegeprozesse aus BySoft. Dann zeigt BPV nur Abwicklung und 3D.

**Die Werkzeuge sehen allgemein aus / die Maschine ist nicht die richtige.**
BySoft-Systemordner in den Einstellungen prüfen: Unter dem Feld muss *Gefunden: … Werkzeuge* stehen.
Die Maschine wird über den Maschinennamen in der Datei gesucht (`BendingMachines\<Name>.box`).

**Unter Windows startet die App nicht.**
WebView2-Laufzeit von Microsoft installieren (bei Windows 10/11 meist schon vorhanden).

**Unter Linux startet das AppImage nicht.**
`chmod +x BPV_*.AppImage`; bei sehr alten Systemen das `.deb` bzw. `.rpm` verwenden.

---

*BPV · developed by Jan Alig*
