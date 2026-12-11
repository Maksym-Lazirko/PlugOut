<p align="center">
  <img src="assets/plugout-logo.svg" width="144" height="144" alt="PlugOut logo: a platinum app icon with a black microchip">
</p>

<h1 align="center">PlugOut</h1>

<p align="center">
  <b>Plug-in format converter &amp; source recovery desk</b><br>
  Version 1.0.3 &middot; Classic Mac OS / System 7.5 interface
</p>

---

## Read Me

PlugOut reads a plug-in container, recovers its format and entry points, and
generates a port kit for another plug-in format. It runs as a frameless System
7.5 application: a Platinum window on a patterned desktop, a screen-level
menu bar with an Apple menu, a centered title tab, close and zoom boxes, a grow
box and a barber-pole progress bar.

Close the window and PlugOut goes back to the desktop. Double-click its icon to
open the window again. **File ▸ Quit** is the command that leaves the app.

> **Important:** the generated audio is not the original audio. Read
> [Audio is not preserved](#audio-is-not-preserved) before you convert.

## What PlugOut does

- Detects 16 source formats from real container evidence: PE, Mach-O, ELF, LV2
  Turtle, zipped bundles and plain bundles.
- Generates kits for 17 output formats, including VST, AU, CLAP, LV2, AAX, DX,
  LADSPA, ARA and an open C++17 source kit.
- Builds CLAP, LV2, LADSPA and Open Source targets with the local helper.
- Runs uploaded plug-ins and built kits in a native Test DAW session host.
- Saves source kits and compiled plug-ins. The compiled name comes from the
  uploaded file: `readelay.dll` becomes `readelay.clap` or `readelay.lv2`.

## Audio is not preserved

**PlugOut makes a valid port kit, but it does not copy the original sound.**

Generated `Processor::process()` is a fixed Gain/Tone/Mix placeholder, not a
copy of the original DSP. The conversion is structurally valid and stable in
the host, but an audio null test against the source fails in all 12 cases
(null depth −26.13 dB, correlation 0.9988). The window states this in the
conversion disclosure and the log. The generated `PORTING.md` says it too, and
[TESTING.md](TESTING.md) records the measurements.

Do not treat a generated kit as a finished port. Use it as a correct shell,
then put the original DSP into `Processor::process()`.

## System requirements

- Windows x64 for the portable build. This is the tested platform.
- Node.js 20 or newer and npm to run from source.
- A C++ compiler on `PATH` (`g++` or `clang++`) for **Build & Test**,
  **Save Plug-in** and the Open Source adapters.
- For the closest System 7.5 look, Chicago and Geneva must be installed.
  Without them, the window uses Tahoma or Verdana.

## Installing PlugOut

### From source

```sh
npm install
npm start
```

`npm start` opens the desktop window. The app starts its own local helper on
`127.0.0.1:8124`, so no terminal needs to stay open.

### Portable build

```sh
npm run package:win
```

The result is `dist/PlugOut-win32-x64/`. Start `PlugOut.exe` inside that folder.
Move the whole folder to use the app on another Windows computer. The folder is
about 327 MB because it contains Electron.

### In a browser

Run `node host/server.js`, then open `http://127.0.0.1:8124/`. The same
Platinum window appears in the browser tab.

## Working with PlugOut

**1. Add a plug-in.** Drop a file on the well, or press **Choose File…** or
**Choose Folder…**. The **Detected** panel lists the format, evidence,
container, machine, entry points and parameters. **Test in DAW…** loads the
source in the Test DAW when the format is CLAP, LV2 or LADSPA.

**2. Choose the output.** Use the **Convert to** popup for one of the 17
targets. Set the kit options: Analysis report, CMake build files and Parameter
map.

**3. Convert.** Press **Convert** (⌘R). The barber-pole bar shows progress and
the log records each step. Then use **Save Kit…** for the source kit, **Save
Plug-in…** to compile a target the local helper can build, or **Analysis…** to
read the report.

**Decompile** (⌘D) sets the output to **Open Source (C++17)** and runs Convert.
It writes a scaffold with the placeholder DSP. It does not recover the original
machine code or source code.

The source format popup is set to **Auto-detect** unless you pick a format
yourself. Reset clears the file, the kit and the log.

## The PlugOut window

- **Title bar** — drag it to move the window. The close box sends the window to
  the desktop. The zoom box fills the desktop below the menu bar.
- **Line under the title** — shows the size of the file or kit, and the free
  space on the PlugOut disk. It says *PlugOut disk* when the helper reports the
  free space, and *browser storage* when the helper is not running.
- **Status bar** — **Actions…**, **Documentation…**, **Desktop Shortcut…** and
  **Close Window**.
- **Grow box** — drag the bottom-right corner to resize the window.
- **Desktop icon** — PlugOut waits here after the window closes. Double-click
  it, or select it and press Enter, to open the window again.

## The menus

| Menu | Commands |
| --- | --- |
| **Apple** | About PlugOut… · Documentation… · Format Reference… · Desktop Shortcut… |
| **File** | Open File… (⌘O) · Open Folder… · Save Kit… (⌘S) · Save Plug-in… · Analysis… (⌘I) · Close Window (⌘W) · Quit PlugOut (⌘Q) |
| **Edit** | Copy Summary · Clear Log |
| **View** | Analysis… · Documentation… · Format Reference… · Zoom Window |
| **Special** | Convert (⌘R) · Decompile (⌘D) · Test in DAW… (⌘T) · Reset · Desktop Shortcut… |

Menu items that need a loaded file stay dimmed until the file is ready. **Save
Plug-in…** is available only for a target the local helper can compile.

## Keys

| Keys | Action |
| --- | --- |
| ⌘O | Open File… |
| ⌘S | Save Kit… |
| ⌘R | Convert |
| ⌘D | Decompile |
| ⌘I | Analysis… |
| ⌘T | Test in DAW… |
| ⌘W | Close the front window or dialog |
| ⌘Q | Quit PlugOut |
| Esc | Close an open menu |

On Windows, press Ctrl in place of ⌘. The menus show ⌘ on every platform.

## The Test DAW

The local helper compiles CLAP, LV2, LADSPA and Open Source kits. Its native
session host loads CLAP, LV2 and LADSPA binaries and runs a test session.
**Build & Test** compiles a kit and runs it with a test signal at 44.1, 48 or
96 kHz. The meter shows peak and RMS levels.
Each test runs in a separate process and reports one result:

- **STABLE** — audio came out, with no bad samples.
- **STABLE · NO OUTPUT** — the plug-in ran but produced no signal.
- **UNSTABLE OUTPUT** — the output held NaN or infinity.
- **CRASHED** — the host process stopped.

A build that does not finish shows **BUILD FAILED** or **STOPPED**, and a file
the host cannot load shows **NOT SUPPORTED**.

This is a test host, not a full DAW. It has no plug-in editor, session file or
multi-track routing. The other 13 target formats need a vendor SDK or another
operating system, so PlugOut can generate them but cannot build them here.

## Running the tests

```sh
npm run test:matrix   # 272/272 generation pairs, 64/64 local builds
npm run test:null     # 12 cases, 0 pass (audio is not preserved)
```

See [TESTING.md](TESTING.md) for the full record, including the cases that are
not covered: the 13 targets that need a vendor SDK or another operating system,
the real OS file and folder dialogs, and an external DAW.

## Inside the PlugOut folder

```
assets/        logo for this Read Me (SVG version of the app icon)
desktop/       Electron main process, preload and packaging
css/           Platinum appearance and animations
js/            inspector, formats, generators, adapters, UI and Test DAW
host/          local helper, native session host, CLAP/LV2/LADSPA headers
test/          conversion-matrix and audio-null harnesses
index.html     app window and menu bar
PlugOut.ico    app and shortcut icon
```

## Repository notes

`node_modules/`, `dist/`, `.cloud-attachments/`, `.freebuff/` and generated test
reports are local build or tool files and are ignored. The repository holds the
source, tests, documentation, the prebuilt native host and the small assets
needed to build the app.

The Platinum window chrome is rebuilt in HTML and CSS. The logo is an original
SVG.
