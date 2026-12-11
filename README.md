# PlugOut

A portable desktop app for reading plug-in containers, recovering their format
and entry points, and generating a port kit for another plug-in format.

<img width="961" height="646" alt="image" src="https://github.com/user-attachments/assets/56f3f741-ede0-4282-ad31-b68ef26c91d8" />


## What it does

- Detects 16 source formats from real container evidence: PE, Mach-O, ELF, LV2
  Turtle, zipped bundles and plain bundles.
- Generates kits for 17 output formats, including VST, AU, CLAP, LV2, AAX, DX,
  LADSPA, ARA and an open C++17 source kit.
- Builds CLAP, LV2, LADSPA and Open Source targets with the local helper.
- Runs uploaded plug-ins and built kits in a native Test DAW session host.
- Saves source kits and compiled plug-ins. The compiled name comes from the
  uploaded file: `readelay.dll` becomes `readelay.clap` or `readelay.lv2`.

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

- **Menu**: About, Documentation, Format Reference, Desktop Shortcut.
- **File**: open a file or folder, save the kit or compiled plug-in, open the
  analysis, close the window (⌘W), quit (⌘Q).
- **Edit**: copy the static summary, clear the log.
- **View**: analysis, documentation, format reference, zoom the window.
- **Special**: convert (⌘R), decompile (⌘D), Test DAW (⌘T), reset, Desktop
  Shortcut.
- **Close Window** or the close box puts PlugOut on the desktop. Double-click
  the PlugOut icon to restore it. **File ▸ Quit** closes the desktop app.

## Test DAW

The native session host loads binaries and VST,CLAP,LV2, LADSPA and Open Source kits builds kits. It reports stable output, silence, bad
samples or a crash. Each test runs in a separate process. It is not a full DAW:
it has no plug-in editor, session file or multi-track routing. The buildable targets are formats with public headers, a plain C entry point and no signing. That is the only set this helper can satisfy on a Windows machine. The rest need a vendor agreement or a different operating system.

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

## License

Released under the [MIT License](LICENSE).
