# PlugOut

A portable desktop app for reading plug-in containers, recovering their format
and entry points, and generating a port kit for another plug-in format.

The interface follows Classic Mac OS / System 7.5 conventions: a frameless
desktop window with a screen-level menu bar, Platinum window chrome, a centered
title tab, close and zoom boxes, a grow box, barber-pole progress, and a desktop
icon when the document window is closed.

## What it does

- Detects 16 source formats from real container evidence: PE, Mach-O, ELF, LV2
  Turtle, zipped bundles and plain bundles.
- Generates kits for 17 output formats, including VST, AU, CLAP, LV2, AAX, DX,
  LADSPA, ARA and an open C++17 source kit.
- Builds CLAP, LV2, LADSPA and Open Source targets with the local helper.
- Runs uploaded plug-ins and built kits in a native Test DAW session host.
- Saves source kits and compiled plug-ins. The compiled name comes from the
  uploaded file: `readelay.dll` becomes `readelay.clap` or `readelay.lv2`.

## Important limitation

**Audio is not preserved.** Generated
`Processor::process()` is a fixed Gain/Tone/Mix placeholder, not a copy of the
original DSP. The conversion is structurally valid and stable in the host, but
an audio null test against the source fails. The UI, Help, generated
`PORTING.md` and the test record say this plainly.

## Run from source

Requirements: Node.js 20 or newer, npm, and Windows x64 for the packaged build.
A C++ compiler (`g++` or `clang++`) on `PATH` is needed for Build & Test, Save
Plug-in and the Open Source adapters.

```sh
npm install
npm start
```

`npm start` opens the Electron desktop window. The app starts its own local
helper on `127.0.0.1:8124`; no terminal needs to stay open.

Build the portable Windows folder:

```sh
npm run package:win
```

The result is `dist/PlugOut-win32-x64/`. Start `PlugOut.exe` inside that folder.
The folder is about 327 MB because it contains Electron.

Browser-only mode is also available: run `node host/server.js`, then open
`http://127.0.0.1:8124/`.

## Controls

- **Apple menu**: About, Documentation, Format Reference, Desktop Shortcut.
- **File**: open a file or folder, save the kit or compiled plug-in, open the
  analysis, close the window (⌘W), quit (⌘Q).
- **Edit**: copy the static summary, clear the log.
- **View**: analysis, documentation, format reference, zoom the window.
- **Special**: convert (⌘R), decompile (⌘D), Test DAW (⌘T), reset, Desktop
  Shortcut.
- **Close Window** or the close box puts PlugOut on the desktop. Double-click
  the PlugOut icon to restore it. **File ▸ Quit** closes the desktop app.

## Test DAW

The native session host loads CLAP, LV2 and LADSPA binaries and builds CLAP,
LV2, LADSPA and Open Source kits. It reports stable output, silence, bad
samples or a crash. Each test runs in a separate process. It is not a full DAW:
it has no plug-in editor, session file or multi-track routing.

## Tests

```sh
npm run test:matrix   # 272/272 generation pairs, 64/64 local builds
npm run test:null     # 12 cases, currently 0 pass (audio not preserved)
```

See [TESTING.md](TESTING.md) for the full record. The null test is expected to
fail while the generated DSP is a placeholder; that is not hidden.

## Layout

```
desktop/       Electron main process, preload and packaging
css/           Platinum appearance and animations
js/            inspector, formats, generators, adapters, UI and Test DAW
host/          local helper, native session host, CLAP/LV2/LADSPA headers
test/          conversion-matrix and audio-null harnesses
index.html     app window and menu bar
PlugOut.ico    app and shortcut icon
```

## Repository notes

`node_modules/`, `dist/`, `.cloud-attachments/`, `.freebuff/` and generated
test reports are local build or tool files and are ignored. The repository
contains the source, tests, documentation, prebuilt native host and small
assets needed to build the app.
