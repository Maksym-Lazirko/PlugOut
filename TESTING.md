# PlugOut test record

Tested on Windows x64 with Node 24, Electron 39, and MinGW g++.

## Desktop app

The packaged app is `dist/PlugOut-win32-x64/PlugOut.exe`. The whole folder is the
portable application.

- Started the packaged app with no separate helper. It started its own helper,
  served the app in an Electron window, and answered `/api/health`.
- Opened the real `readelay.dll` test file (a copy of `version.dll`) in the
  packaged window. It was detected as VST 1.x / 2.4.
- Converted it to CLAP in the packaged app. The kit was
  `PlugOut-Readelay-clap.zip`.
- Opened Test DAW and ran **Build & Test**. Result: **STABLE**, 468 blocks,
  5 s at 48 kHz, peak -6.3 dBFS, no NaN or infinity.
- Save Plug-in produced a 176,555-byte `readelay.clap` with a test file handle.
  The real OS file and folder dialogs were not clicked by the automated test.

The app needs a C++ compiler on `PATH` for Build & Test, Save Plug-in and the
Open Source adapters. The native session host is prebuilt. The packaged folder
is about 327 MB because it contains Electron.

## Conversion matrix

Command:

```
npm run test:matrix
```

Result: **272/272 generation pairs passed**. This is 16 source formats times 17
target formats. Every kit contained the core files, manifest and the target
adapter where one exists.

**80/80 local build pairs passed**: 16 source formats times the five targets that
the local compiler can build: CLAP, LV2, LADSPA, VST 3 and Open Source. Each kit
was compiled by the helper and run in the native Test DAW host. Every run was
stable, with audio output. The VST 3 builds use the MIT-licensed VST 3 SDK that
is bundled in `host/vendor/vst3`.

The one Open Source kit also compiled all three open adapters:

- CLAP: 176,555 bytes
- LV2: 173,196 bytes
- LADSPA: 173,706 bytes

The conversion matrix is a kit-generation and native-build test. It does not
prove that a physical source file was detected correctly; that is the separate
inspector path. It also does not build targets that need a vendor SDK.

## Interface pass

- Removed the native Windows frame. The Electron shell is now a frameless
  desktop, so the System 7 menu bar is the topmost chrome and there is no second
  set of minimize/maximize/close buttons.
- Added a System 7 menu bar: Apple, File, Edit, View and Special. File menus
  open files and folders, save the kit, save the plug-in, inspect the analysis,
  close the window and quit.
- Centered the window title tab, added the grow box and the screen desktop icon.
  The close box and **Close Window** now close the document window to the
  desktop; **File > Quit** (⌘Q) closes the desktop app. The Help window documents
  this.
- ⌘W closes the frontmost dialog. It does not reach the main window while a
  modal alert is open.
- Added stepped menu, window close/open, zoom, desktop-icon, barber-pole
  progress and Test DAW meter animations. Reduced-motion turns them off.
- Automated window checks passed: all five menus, Escape close, About and
  Documentation, Format Reference, zoom, Clear Log, Test DAW, Actions, Quit/Stay,
  close-to-desktop and restore, grow box, title-bar drag, ⌘W frontmost close,
  modal-alert blocking and the grow-box viewport clamp.
- With a loaded test file, conversion, analysis, File > Save Kit, source and
  target popups, Reset, Save Plug-in, Copy Summary, Save Analysis, Test DAW
  rate picker/Recheck and the Test DAW kit switch also passed. Build & Test on
  the generated CLAP kit was **STABLE**: 468 blocks, -6.3 dBFS, no NaN/Inf.
- Desktop Shortcut created `PlugOut.lnk` in a temporary Desktop folder. The
  shortcut points at the packaged app; no file was written to the real Desktop.

## Audio null test

Command:

```
npm run test:null
```

Result: **0 passed, 15 failed**.

The test used a pass-through CLAP/LV2/LADSPA reference, converted it to every
locally buildable target, rendered both with the same input and static controls,
and subtracted them.

Every case measured:

- null depth: **-26.13 dB**
- correlation: **0.9988**
- peak difference: **0.1622**

A no-loss conversion needs a null depth near negative infinity. This does not.

## Why the null test fails

`js/generate.js` writes a fixed Gain/Tone/Mix placeholder into
`Processor::process()`. Its own generated `PORTING.md` says the user must replace
that function with the original DSP. PlugOut reads containers, entry points and
parameters. It does not decompile machine code and does not copy the original
audio behaviour.

The UI now says this in the conversion disclosure, the log and the Help window.
The conversion is structurally valid and stable in the host, but it is **not**
audio-preserving. A null test against a real plug-in will also fail.

## Not covered

- The 12 target formats that need a vendor SDK or another operating system:
  VST 2.4, AU (macOS), AUv3, AAX, DX, DXi, MAS, RTAS, ReWire, DSSI, ARA and Rack
  Extension. Generation for all of them passed; compilation was not possible
  here.
- The 12 non-loadable source formats. The Test DAW loads CLAP, LV2, LADSPA and
  VST 3 only.
- The real OS file/folder picker dialogs. The save path was exercised with test
  handles.
- A real external DAW. The local Test DAW is the native session host in
  `host/plugout_host.cpp`.

The harnesses write `test/conversion-matrix-report.json` and
`test/null-test-report.json`. These generated reports are ignored by git.
