# PlugOut Test DAW

A small local session host. It loads a plug-in as native code, plays an audio
session, and reports a crash, no output, bad samples or high CPU. The page and
the host run on your machine. The host binds to `127.0.0.1` only.

## Desktop app

The desktop build is a native application window, not a browser tab. It starts
its own local helper when the window opens, so there is no terminal to keep
open.

```
npm install
npm start
npm run package:win
```

The packaged app is the whole `dist/PlugOut-win32-x64` folder. Start
`PlugOut.exe` inside it. The app reuses an already running helper on port 8124
if one exists. It stops the helper it started when the app closes.

The native session host is prebuilt. A C++ compiler (`g++` or `clang++`) is
still needed for Build & Test, Save Plug-in and the Open Source adapters. The
app searches `PATH` for it.

## Browser helper

Open a terminal in the PlugOut folder and run:

```
node host/server.js
```

On Windows you can also double-click `host/start.cmd`. It starts the helper and
opens the app at `http://127.0.0.1:8124/`. Keep the helper window open while you
test.

The helper also serves the PlugOut page, so `http://127.0.0.1:8124/` is the
complete app. The **Desktop Shortcut…** button in the window creates
`PlugOut.lnk` on your Desktop with the PlugOut icon. The shortcut starts the
helper and opens the app. On macOS and Linux the button writes a `.webloc` or
`.desktop` file instead; start the helper before you open it.

The first test builds `host/plugout_host.exe` from `host/plugout_host.cpp` with
`g++` or `clang++`. A C++ compiler is required. The build takes a few seconds.

The well shows the custom Windows icon of an uploaded PE plug-in (a `.dll`,
`.exe` or an icon-bearing `.clap`/`.vst`) when the helper finds one. A folder or
bundle shows the folder icon; a zipped bundle follows its main binary. Other
files, and PE files with only the generic Windows icon, keep the default chip.
The browser cannot read a file icon by itself, so without the helper the chip
stays (folder uploads still use the folder icon). The app has one **Test in
DAW…** entry; the Test DAW window switches between the uploaded plug-in and the
converted kit.

## What it tests

| Target | Source binary | Converted kit |
| --- | --- | --- |
| CLAP | loads and runs | builds and runs |
| LV2 | loads and runs | builds and runs |
| LADSPA | loads and runs | builds and runs |
| Open Source kit | — | builds the CLAP adapter and runs it |
| VST 2, VST 3, AU, AAX, DX, MAS and others | no, needs their SDK | no, needs their SDK |

The session uses 44.1, 48 or 96 kHz, blocks of 128 to 1024 frames, one or two
instances, and a short music-like input. Control ports get automation. The host
checks every output sample for NaN, infinity and very large values.

## Limits

- It is not a full DAW. It has no plug-in editor, no session file and no
  multi-track routing.
- A silent output is shown as **STABLE · NO OUTPUT**, not as a pass. A silent
  effect usually means a broken port or DSP path.
- The kit test compiles the kit sources directly with `g++` or `clang++`. It does
  not run CMake, so a broken `CMakeLists.txt` is not caught by this test.
- The LV2 test needs the port map in `plugin.ttl`. A bare `.so` without a TTL is
  rejected.
- It tests one main audio port in each direction. Multi-port plug-ins are
  rejected instead of being given the wrong layout.
- A binary built for another operating system cannot be loaded. The host tells
  you which platform the file targets.
- The host cannot build a kit that needs a vendor SDK.
- A plug-in is native code, and a kit is C++ source that the host compiles and
  runs. A crash stops the test process, not the page or the backend. Test only
  files and kits you trust.

## Compiled plug-in save

After a conversion, **Save Plug-in…** compiles the kit with the local C++
compiler and saves only the plug-in. It names the output from the uploaded file:
`readelay.dll` gives `readelay.lv2`.

- LV2: a `readelay.lv2` folder with the compiled library, `manifest.ttl` and
  `plugin.ttl`.
- CLAP, LADSPA and Open Source: one `<name>.clap` or `<name>.dll` file. macOS
  uses `.dylib`; Linux uses `.so`.
- The browser asks for a parent folder for an LV2 bundle, or a file for a single
  binary. If `readelay.lv2` already exists, the app asks before it replaces the
  whole bundle.
- A browser without the folder/file save API downloads `readelay.lv2.zip` with
  the bundle inside.

The build-only API is `POST /api/build-only`. It returns only the compiled
artifact files, not the source kit.

## Files

- `server.js` — local HTTP service on port 8124. It serves the app and the API.
- `plugout_host.cpp` — the session host and format loaders.
- `make-icon.js` — writes `PlugOut.ico`, the Desktop shortcut icon.
- `vendor/` — CLAP, LV2 core and LADSPA headers used to build test kits.

## Disk line

The line under the window title shows the current file or kit size and the free
space on the disk that holds the PlugOut folder. If the helper is not running,
it shows the browser storage estimate instead. A browser cannot read the free
space of the disk that holds the selected file, so the app does not claim to.
