// PlugOut test backend — a local "test DAW" service.
// Receives files from the PlugOut page, builds a generated kit when asked,
// runs the native session host in a child process, and returns the result.
// It binds to 127.0.0.1 only. No file leaves this machine.

'use strict';

const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile, execFileSync } = require('child_process');

const PORT = Number(process.env.PLUGOUT_HOST_PORT || 8124);
const ROOT = __dirname;
const APP_ROOT = path.resolve(ROOT, '..');
const VENDOR = path.join(ROOT, 'vendor');
const HOST_SRC = path.join(ROOT, 'plugout_host.cpp');
const HOST_EXE = path.join(ROOT, process.platform === 'win32' ? 'plugout_host.exe' : 'plugout_host');
const PLATFORM = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'macos' : 'linux';
const LIB_EXT = process.platform === 'win32' ? '.dll' : process.platform === 'darwin' ? '.dylib' : '.so';
const VST3_ROOT = path.join(VENDOR, 'vst3');
const VST3_ENABLED = process.platform === 'win32' && fs.existsSync(path.join(VST3_ROOT, 'pluginterfaces', 'vst', 'ivstcomponent.h'));
const VST3_SOURCES = [
  'base/source/baseiids.cpp',
  'base/source/fbuffer.cpp',
  'base/source/fdebug.cpp',
  'base/source/fdynlib.cpp',
  'base/source/fobject.cpp',
  'base/source/fstreamer.cpp',
  'base/source/fstring.cpp',
  'base/source/timer.cpp',
  'base/source/updatehandler.cpp',
  'base/thread/source/fcondition.cpp',
  'base/thread/source/flock.cpp',
  'pluginterfaces/base/conststringtable.cpp',
  'pluginterfaces/base/coreiids.cpp',
  'pluginterfaces/base/funknown.cpp',
  'pluginterfaces/base/ustring.cpp',
  'public.sdk/source/common/commoniids.cpp',
  'public.sdk/source/common/commonstringconvert.cpp',
  'public.sdk/source/common/pluginview.cpp',
  'public.sdk/source/common/systemclipboard_win32.cpp',
  'public.sdk/source/common/threadchecker_win32.cpp',
  'public.sdk/source/common/memorystream.cpp',
  'public.sdk/source/main/pluginfactory.cpp',
  'public.sdk/source/main/moduleinit.cpp',
  'public.sdk/source/main/dllmain.cpp',
  'public.sdk/source/vst/vstaudioeffect.cpp',
  'public.sdk/source/vst/vstbus.cpp',
  'public.sdk/source/vst/vstcomponent.cpp',
  'public.sdk/source/vst/vstcomponentbase.cpp',
  'public.sdk/source/vst/vstinitiids.cpp',
  'public.sdk/source/vst/vstparameters.cpp',
  'public.sdk/source/vst/vstsinglecomponenteffect.cpp',
  'public.sdk/source/vst/utility/stringconvert.cpp'
].map((file) => path.join(VST3_ROOT, file)).filter((file) => fs.existsSync(file));
const SUPPORTED_LOAD = VST3_ENABLED ? ['clap', 'lv2', 'ladspa', 'vst3'] : ['clap', 'lv2', 'ladspa'];
const SUPPORTED_BUILD = VST3_ENABLED ? ['clap', 'lv2', 'ladspa', 'source', 'vst3'] : ['clap', 'lv2', 'ladspa', 'source'];
const FORMAT_LIST = 'CLAP, LV2, LADSPA, VST 3 and Open Source';
const MAX_BODY = 96 * 1024 * 1024;
const MAX_FILES = 600;
const VERSION = '1.0.3';
const STATIC_TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.ico': 'image/x-icon'
};
function originAllowed(origin) {
  if (!origin) return true;
  if (origin === 'null') return true;
  try {
    const parsed = new URL(origin);
    return parsed.protocol === 'http:' && (parsed.hostname === '127.0.0.1' || parsed.hostname === 'localhost');
  } catch (err) {
    return false;
  }
}

let compilerCache;
let hostBuild = null;

/* --------------------------------------------------------------- helpers */

function compiler() {
  if (compilerCache !== undefined) return compilerCache;
  const names = process.platform === 'win32' ? ['g++', 'clang++'] : ['g++', 'clang++', 'c++'];
  for (const name of names) {
    try {
      execFileSync(name, ['--version'], { stdio: 'ignore', timeout: 5000 });
      compilerCache = name;
      return name;
    } catch (e) {
      // try the next one
    }
  }
  compilerCache = null;
  return null;
}

function buildHost() {
  return new Promise((resolve) => {
    if (fs.existsSync(HOST_EXE) && fs.statSync(HOST_EXE).mtimeMs >= fs.statSync(HOST_SRC).mtimeMs) {
      resolve({ ok: true, built: false });
      return;
    }
    const cc = compiler();
    if (!cc) {
      resolve({ ok: false, error: 'No C++ compiler found. Install g++ or clang++ to use the test DAW.' });
      return;
    }
    const args = ['-std=c++17', '-O2', '-I', VENDOR, '-I', VST3_ROOT, '-o', HOST_EXE, HOST_SRC];
    if (process.platform === 'linux') args.push('-ldl');
    execFile(cc, args, { timeout: 180000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      if (err) {
        resolve({ ok: false, error: 'The session host did not build.\n' + String(stderr || stdout || err.message).slice(-4000) });
        return;
      }
      resolve({ ok: true, built: true });
    });
  });
}

async function ensureHost() {
  if (!hostBuild) hostBuild = buildHost();
  const result = await hostBuild;
  if (!result.ok) hostBuild = null;
  return result;
}

function readJson(req) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > MAX_BODY) {
        reject(new Error('The upload is too large. The limit is 96 MB.'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      try {
        resolve(JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}'));
      } catch (err) {
        reject(new Error('The request was not valid JSON.'));
      }
    });
    req.on('error', reject);
  });
}

function send(res, status, payload) {
  const body = JSON.stringify(payload);
  const origin = res.plugoutOrigin && originAllowed(res.plugoutOrigin)
    ? res.plugoutOrigin
    : 'http://127.0.0.1:8123';
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Content-Length': Buffer.byteLength(body),
    'Access-Control-Allow-Origin': origin,
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': 'Content-Type',
    'Vary': 'Origin',
    'Cache-Control': 'no-store'
  });
  res.end(body);
}

function serveStatic(req, res, pathname) {
  if (req.method !== 'GET' && req.method !== 'HEAD') return false;
  let rel;
  try { rel = decodeURIComponent(pathname); } catch (err) { return false; }
  if (rel === '/') rel = '/index.html';
  if (!/^\/(?:index\.html|PlugOut\.ico|css\/[A-Za-z0-9._-]+\.css|js\/[A-Za-z0-9._-]+\.js)$/.test(rel)) return false;
  const file = path.join(APP_ROOT, rel.slice(1));
  let data;
  try { data = fs.readFileSync(file); } catch (err) { return false; }
  const type = STATIC_TYPES[path.extname(file).toLowerCase()];
  if (!type) return false;
  res.writeHead(200, {
    'Content-Type': type,
    'Content-Length': data.length,
    'Cache-Control': 'no-cache'
  });
  res.end(req.method === 'HEAD' ? undefined : data);
  return true;
}

function desktopDir() {
  if (process.env.PLUGOUT_DESKTOP) return path.resolve(process.env.PLUGOUT_DESKTOP);
  const home = os.homedir();
  const candidates = [];
  if (process.env.USERPROFILE) candidates.push(path.join(process.env.USERPROFILE, 'Desktop'));
  if (process.env.OneDrive) candidates.push(path.join(process.env.OneDrive, 'Desktop'));
  candidates.push(path.join(home, 'Desktop'));
  for (const candidate of candidates) {
    try { if (fs.statSync(candidate).isDirectory()) return candidate; } catch (err) { /* try the next */ }
  }
  return null;
}

function psString(value) {
  return "'" + String(value).replace(/'/g, "''") + "'";
}

function createShortcut() {
  const desktop = desktopDir();
  if (!desktop) throw new Error('The Desktop folder was not found.');
  if (process.env.PLUGOUT_DESKTOP) fs.mkdirSync(desktop, { recursive: true });
  const targetUrl = 'http://127.0.0.1:' + PORT + '/';

  if (process.platform === 'win32') {
    const desktopApp = process.env.PLUGOUT_DESKTOP_APP && fs.existsSync(process.env.PLUGOUT_DESKTOP_APP)
      ? process.env.PLUGOUT_DESKTOP_APP : null;
    const startCmd = path.join(APP_ROOT, 'host', 'start.cmd');
    const icon = path.join(APP_ROOT, 'PlugOut.ico');
    const shortcutTarget = desktopApp || startCmd;
    const shortcutWorking = desktopApp ? path.dirname(desktopApp) : APP_ROOT;
    if (fs.existsSync(shortcutTarget) && fs.existsSync(icon)) {
      const lnk = path.join(desktop, 'PlugOut.lnk');
      const scriptPath = path.join(os.tmpdir(), 'plugout-shortcut-' + process.pid + '-' + Date.now() + '.ps1');
      const script = [
        '$ErrorActionPreference = "Stop"',
        '$shell = New-Object -ComObject WScript.Shell',
        '$sc = $shell.CreateShortcut(' + psString(lnk) + ')',
        '$sc.TargetPath = ' + psString(shortcutTarget),
        '$sc.WorkingDirectory = ' + psString(shortcutWorking),
        '$sc.IconLocation = ' + psString((desktopApp || icon) + ',0'),
        '$sc.Description = ' + psString('PlugOut - plug-in format converter'),
        '$sc.WindowStyle = 1',
        '$sc.Save()',
        'Write-Output ' + psString(lnk)
      ].join('\r\n');
      try {
        fs.writeFileSync(scriptPath, script, 'utf8');
        execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
          timeout: 20000,
          encoding: 'utf8',
          windowsHide: true
        });
      } catch (err) {
        // Fall back to a .url file below.
      } finally {
        try { fs.unlinkSync(scriptPath); } catch (err) { /* already gone */ }
      }
      if (fs.existsSync(lnk)) {
        return {
          ok: true,
          mode: 'lnk',
          path: lnk,
          hint: 'Double-click the shortcut to start the local helper and open PlugOut.'
        };
      }
    }
    const urlFile = path.join(desktop, 'PlugOut.url');
    const lines = ['[InternetShortcut]', 'URL=' + targetUrl];
    if (fs.existsSync(icon)) lines.push('IconFile=' + icon, 'IconIndex=0');
    fs.writeFileSync(urlFile, lines.join('\r\n') + '\r\n', 'utf8');
    return {
      ok: true,
      mode: 'url',
      path: urlFile,
      hint: 'Double-click the shortcut to open PlugOut. Start the local helper first.'
    };
  }

  if (process.platform === 'darwin') {
    const file = path.join(desktop, 'PlugOut.webloc');
    const plist = '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">\n' +
      '<plist version="1.0"><dict><key>URL</key><string>' + targetUrl + '</string></dict></plist>\n';
    fs.writeFileSync(file, plist, 'utf8');
    return { ok: true, mode: 'webloc', path: file, hint: 'Open the shortcut. Start the helper with node host/server.js first.' };
  }

  const file = path.join(desktop, 'PlugOut.desktop');
  const icon = path.join(APP_ROOT, 'PlugOut.ico');
  fs.writeFileSync(file, '[Desktop Entry]\nType=Application\nName=PlugOut\nExec=xdg-open ' + targetUrl +
    '\nIcon=' + icon + '\nTerminal=false\n', 'utf8');
  fs.chmodSync(file, 0o755);
  return { ok: true, mode: 'desktop', path: file, hint: 'Open the shortcut. Start the helper with node host/server.js first.' };
}

function safePath(entryPath) {
  const normalized = String(entryPath || '').replace(/\\/g, '/');
  if (!normalized || normalized.startsWith('/') || normalized.includes('\0')) return null;
  const parts = normalized.split('/');
  if (parts.some((part) => part === '' || part === '.' || part === '..')) return null;
  if (parts.length > 12) return null;
  return parts.join(path.sep);
}

async function writeEntries(dir, entries) {
  if (!Array.isArray(entries) || entries.length === 0) throw new Error('The request has no files.');
  if (entries.length > MAX_FILES) throw new Error('The request has too many files.');
  let total = 0;
  for (const entry of entries) {
    const relative = safePath(entry.path);
    if (!relative) throw new Error('Unsafe file path: ' + entry.path);
    const data = entry.text != null ? Buffer.from(String(entry.text), 'utf8') : Buffer.from(String(entry.data || ''), 'base64');
    total += data.length;
    if (total > MAX_BODY) throw new Error('The files are too large.');
    const full = path.join(dir, relative);
    await fs.promises.mkdir(path.dirname(full), { recursive: true });
    await fs.promises.writeFile(full, data);
  }
}

function walk(dir) {
  const out = [];
  const visit = (current) => {
    for (const entry of fs.readdirSync(current, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (entry.isFile()) out.push(full);
    }
  };
  visit(dir);
  return out;
}

function platformOfBinary(file) {
  try {
    const fd = fs.openSync(file, 'r');
    const head = Buffer.alloc(4);
    fs.readSync(fd, head, 0, 4, 0);
    fs.closeSync(fd);
    if (head[0] === 0x4d && head[1] === 0x5a) return 'windows';
    if (head[0] === 0x7f && head[1] === 0x45 && head[2] === 0x4c && head[3] === 0x46) return 'linux';
    const be = head.readUInt32BE(0);
    const le = head.readUInt32LE(0);
    if ([0xcafebabe, 0xbebafeca, 0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(be) ||
        [0xcafebabe, 0xbebafeca, 0xfeedface, 0xfeedfacf, 0xcefaedfe, 0xcffaedfe].includes(le)) {
      return 'macos';
    }
  } catch (err) {
    return 'unknown';
  }
  return 'unknown';
}

function findBinary(dir, format) {
  const files = walk(dir);
  const relative = (file) => path.relative(dir, file).split(path.sep).join('/');
  const extensions = format === 'clap' ? ['.clap', '.dll', '.so', '.dylib'] : format === 'vst3' ? ['.vst3', '.dll'] : ['.so', '.dll', '.dylib'];
  const macMain = files.filter((file) => /\/Contents\/MacOS\/[^/]+$/.test('/' + relative(file)));
  const winMain = files.filter((file) => /\/Contents\/x86_64-win\/[^/]+\.vst3$/i.test('/' + relative(file)));
  const byExtension = files.filter((file) => extensions.includes(path.extname(file).toLowerCase()));
  const pool = winMain.length ? winMain : macMain.length ? macMain : byExtension.length ? byExtension : files;
  if (!pool.length) return null;
  return pool.reduce((a, b) => (fs.statSync(b).size > fs.statSync(a).size ? b : a), pool[0]);
}

function lv2Ports(dir) {
  const ttlFiles = walk(dir).filter((file) => {
    if (!file.toLowerCase().endsWith('.ttl')) return false;
    const parts = path.relative(dir, file).split(path.sep);
    return !parts.includes('build');
  });
  if (!ttlFiles.length) return '';
  const text = ttlFiles.map((file) => fs.readFileSync(file, 'utf8')).join('\n');
  const ports = [];
  const blockPattern = /lv2:port\s*\[([^\]]*)\]/g;
  let match;
  while ((match = blockPattern.exec(text))) {
    const block = match[1];
    const index = /lv2:index\s+(\d+)/.exec(block);
    if (!index) continue;
    const audio = /lv2:AudioPort/.test(block);
    const control = /lv2:ControlPort/.test(block);
    if (!audio && !control) continue;
    const input = /lv2:InputPort/.test(block);
    if (audio) {
      ports.push(index[1] + ':audio:' + (input ? 'in' : 'out'));
    } else {
      const def = Number((/lv2:default\s+(-?[\d.]+)/.exec(block) || [])[1]);
      const min = Number((/lv2:minimum\s+(-?[\d.]+)/.exec(block) || [])[1]);
      const max = Number((/lv2:maximum\s+(-?[\d.]+)/.exec(block) || [])[1]);
      ports.push(index[1] + ':control:' + (input ? 'in' : 'out') + ':' +
        (Number.isFinite(def) ? def : 0.5) + ':' + (Number.isFinite(min) ? min : 0) + ':' +
        (Number.isFinite(max) ? max : 1));
    }
  }
  ports.sort((a, b) => parseInt(a, 10) - parseInt(b, 10));
  return ports.join(',');
}

function runHost({ plugin, format, ports, rate, block, seconds, instances }) {
  return new Promise((resolve) => {
    const args = [
      '--plugin', plugin,
      '--format', format,
      '--rate', String(rate || 48000),
      '--block', String(block || 512),
      '--seconds', String(seconds || 5),
      '--instances', String(instances || 1)
    ];
    if (ports) args.push('--ports', ports);
    execFile(HOST_EXE, args, { timeout: 150000, maxBuffer: 16 * 1024 * 1024 }, (err, stdout, stderr) => {
      let result = null;
      const lines = String(stdout || '').trim().split(/\r?\n/).filter(Boolean);
      for (let i = lines.length - 1; i >= 0; i -= 1) {
        try {
          result = JSON.parse(lines[i]);
          break;
        } catch (e) {
          // keep looking
        }
      }
      if (!result) {
        const timedOut = !!err && err.killed;
        let message = 'The test host stopped without a result.';
        if (timedOut) message = 'The test hit the time limit. The host killed the plug-in.';
        else if (err && typeof err.code === 'number') message = 'The host process stopped with exit code ' + err.code + '. The plug-in most likely crashed.';
        result = {
          ok: false,
          stable: false,
          crashed: !!err && !timedOut,
          error: message,
          stderr: String(stderr || '').slice(-4000)
        };
      } else if (err) {
        result.exitCode = typeof err.code === 'number' ? err.code : 0;
        if (err.killed) {
          result.ok = false;
          result.stable = false;
          result.error = 'The test hit the time limit. The host killed the plug-in.';
        } else if (typeof err.code === 'number' && err.code !== 1) {
          result.crashed = true;
          result.stable = false;
        }
      }
      if (stderr) result.stderr = String(stderr).slice(-4000);
      resolve(result);
    });
  });
}

function compileKit(dir, target) {
  const src = path.join(dir, 'src');
  const buildDir = path.join(dir, 'build');
  fs.mkdirSync(buildDir, { recursive: true });

  let format = target;
  let adapter = 'clap_adapter.cpp';
  let binaryName = 'plugin.clap';
  if (target === 'vst3') {
    adapter = 'vst3_adapter.cpp';
    binaryName = 'plugin.vst3';
  } else if (target === 'source') {
    format = 'clap';
    adapter = 'clap_adapter.cpp';
    binaryName = 'plugin.clap';
  } else if (target === 'lv2') {
    adapter = 'lv2_adapter.cpp';
    binaryName = 'plugin' + LIB_EXT;
    const manifest = path.join(dir, 'manifest.ttl');
    if (fs.existsSync(manifest)) {
      const match = /lv2:binary\s*<([^>]+)>/.exec(fs.readFileSync(manifest, 'utf8'));
      if (match) binaryName = path.basename(match[1]);
    }
  } else if (target === 'ladspa') {
    adapter = 'ladspa_adapter.cpp';
    binaryName = 'plugin' + LIB_EXT;
  }

  const core = path.join(src, 'PlugOutCore.cpp');
  const adapterPath = path.join(src, adapter);
  if (!fs.existsSync(core) || !fs.existsSync(adapterPath)) {
    return { ok: false, error: 'The kit has no ' + (adapter || 'PlugOutCore.cpp') + '.' };
  }

  const cc = compiler();
  if (!cc) return { ok: false, error: 'No C++ compiler found. Install g++ or clang++.' };

  const output = path.join(buildDir, binaryName);
  const args = ['-std=c++17', '-O2', '-I', src, '-I', VENDOR];
  if (process.platform === 'win32') {
    args.push('-shared', '-static-libgcc', '-static-libstdc++', '-Wl,--export-all-symbols');
  } else if (process.platform === 'darwin') {
    args.push('-dynamiclib');
  } else {
    args.push('-shared', '-fPIC');
  }
  if (target === 'vst3') {
    args.push('-DRELEASE=1', '-I', VST3_ROOT);
  }
  args.push('-o', output, core, adapterPath);
  if (target === 'vst3') {
    args.push(...VST3_SOURCES);
    if (process.platform === 'win32') args.push('-lole32');
  }

  const started = Date.now();
  try {
    execFileSync(cc, args, { timeout: target === 'vst3' ? 240000 : 180000, maxBuffer: 24 * 1024 * 1024 });
  } catch (err) {
    const details = String((err && (err.stderr || err.stdout)) || (err && err.message) || '').slice(-6000);
    return { ok: false, error: 'The kit did not build. ' + details };
  }
  if (format === 'lv2') {
    for (const name of ['manifest.ttl', 'plugin.ttl']) {
      const from = path.join(dir, name);
      if (fs.existsSync(from)) fs.copyFileSync(from, path.join(buildDir, name));
    }
  }
  return { ok: true, format, binary: output, binaryName, ms: Date.now() - started, compiler: cc };
}

function clampInt(value, min, max, fallback) {
  const n = Number(value);
  return Number.isFinite(n) ? Math.max(min, Math.min(max, Math.round(n))) : fallback;
}

function optionsOf(body) {
  return {
    rate: clampInt(body.rate, 8000, 384000, 48000),
    block: clampInt(body.block, 16, 8192, 512),
    seconds: Math.max(0.5, Math.min(120, Number(body.seconds) || 5)),
    instances: clampInt(body.instances, 1, 4, 1)
  };
}

function tempDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'plugout-host-'));
}

function clean(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (err) {
    // Windows may still hold a file for a moment; the OS cleans its temp folder.
  }
}

/* ----------------------------------------------------------------- routes */

async function handle(req, res) {
  const url = new URL(req.url, 'http://127.0.0.1');
  const origin = req.headers.origin;
  res.plugoutOrigin = origin;

  if (origin && !originAllowed(origin)) {
    send(res, 403, { ok: false, error: 'This origin is not allowed to use the test host.' });
    return;
  }

  if (req.method === 'OPTIONS') {
    res.writeHead(204, {
      'Access-Control-Allow-Origin': origin || 'http://127.0.0.1:8123',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type',
      'Vary': 'Origin'
    });
    res.end();
    return;
  }

  if (serveStatic(req, res, url.pathname)) return;

  if (url.pathname === '/api/health' && req.method === 'GET') {
    send(res, 200, {
      ok: true,
      version: VERSION,
      platform: PLATFORM,
      hostBuilt: fs.existsSync(HOST_EXE),
      compiler: compiler(),
      formats: SUPPORTED_LOAD,
      buildTargets: SUPPORTED_BUILD
    });
    return;
  }

  if (url.pathname === '/api/disk' && req.method === 'GET') {
    try {
      if (typeof fs.statfsSync !== 'function') throw new Error('statfs is not available');
      const stats = fs.statfsSync(APP_ROOT);
      send(res, 200, {
        ok: true,
        free: Number(stats.bavail) * Number(stats.bsize),
        total: Number(stats.blocks) * Number(stats.bsize),
        path: APP_ROOT
      });
    } catch (err) {
      send(res, 200, { ok: false, error: 'The disk free space is not available.' });
    }
    return;
  }

  if (url.pathname === '/api/icon' && req.method === 'POST') {
    const body = await readJson(req);
    const dir = tempDir();
    try {
      if (process.platform !== 'win32') {
        send(res, 200, { ok: false, error: 'Windows file icons are not available on this platform.' });
        return;
      }
      const raw = Buffer.from(String(body.data || ''), 'base64');
      if (!raw.length) {
        send(res, 200, { ok: false, error: 'The file has no icon data.' });
        return;
      }
      if (raw.length > 16 * 1024 * 1024) {
        send(res, 200, { ok: false, error: 'The file is too large for icon extraction.' });
        return;
      }
      const requested = String(body.name || (body.path ? path.basename(body.path) : '') || 'plugout.dll');
      const name = path.basename(requested).replace(/[^\w.\- ]+/g, '_') || 'plugout.dll';
      const file = path.join(dir, name);
      fs.writeFileSync(file, raw);
      const scriptPath = path.join(dir, 'icon.ps1');
      const script = [
        '$ErrorActionPreference = "Stop"',
        'Add-Type -AssemblyName System.Drawing',
        'function Get-IconData($icon) {',
        '  $bmp = $icon.ToBitmap()',
        '  $stream = New-Object System.IO.MemoryStream',
        '  $bmp.Save($stream, [System.Drawing.Imaging.ImageFormat]::Png)',
        '  return [Convert]::ToBase64String($stream.ToArray())',
        '}',
        '$icon = [System.Drawing.Icon]::ExtractAssociatedIcon(' + psString(file) + ')',
        'if ($null -eq $icon) { exit 2 }',
        '$target = Get-IconData $icon',
        '$blank = Join-Path ' + psString(dir) + ' ("plugout-blank" + [System.IO.Path]::GetExtension(' + psString(file) + '))',
        '[System.IO.File]::WriteAllBytes($blank, [byte[]](0))',
        'try {',
        '  $blankIcon = [System.Drawing.Icon]::ExtractAssociatedIcon($blank)',
        '  if ($null -ne $blankIcon) {',
        '    $generic = Get-IconData $blankIcon',
        '    if ($target -eq $generic) { exit 3 }',
        '  }',
        '} catch { }',
        '[Console]::Out.Write($target)'
      ].join('\r\n');
      fs.writeFileSync(scriptPath, script, 'utf8');
      const output = execFileSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath], {
        timeout: 15000,
        encoding: 'utf8',
        maxBuffer: 4 * 1024 * 1024,
        windowsHide: true
      }).trim();
      if (!output) {
        send(res, 200, { ok: false, error: 'The file has no icon.' });
        return;
      }
      send(res, 200, { ok: true, icon: 'data:image/png;base64,' + output });
    } catch (err) {
      if (err && err.status === 3) {
        send(res, 200, { ok: false, error: 'The file has no custom icon.' });
        return;
      }
      send(res, 200, { ok: false, error: 'The file icon could not be read.' });
    } finally {
      clean(dir);
    }
    return;
  }

  if (url.pathname === '/api/shortcut' && req.method === 'POST') {
    await readJson(req);
    try {
      send(res, 200, createShortcut());
    } catch (err) {
      send(res, 200, { ok: false, error: err && err.message ? err.message : String(err) });
    }
    return;
  }

  if (url.pathname === '/api/test' && req.method === 'POST') {
    const body = await readJson(req);
    const dir = tempDir();
    try {
      const format = String(body.format || '').toLowerCase();
      if (!SUPPORTED_LOAD.includes(format)) {
        send(res, 200, {
          ok: false,
          unsupported: true,
          format,
          error: 'The test host loads CLAP, LV2 and LADSPA. ' + (format || 'This format') +
            ' needs its own SDK. Convert it to CLAP, LV2 or LADSPA, then test the built kit.'
        });
        return;
      }
      await writeEntries(dir, body.entries);
      const binary = findBinary(dir, format);
      if (!binary) {
        send(res, 200, { ok: false, format, error: 'The upload has no binary to load. Drop the whole bundle folder or its .zip.' });
        return;
      }
      const platform = platformOfBinary(binary);
      if (platform !== 'unknown' && platform !== PLATFORM) {
        send(res, 200, {
          ok: false,
          format,
          unsupported: true,
          error: 'This is a ' + platform + ' binary. The test host runs on ' + PLATFORM +
            ' and cannot load it. Convert it to CLAP, LV2, LADSPA or VST 3, build that kit, and test the build.'
        });
        return;
      }
      const host = await ensureHost();
      if (!host.ok) {
        send(res, 200, { ok: false, stage: 'host', error: host.error });
        return;
      }
      const options = optionsOf(body);
      const result = await runHost({
        plugin: binary,
        format,
        ports: format === 'lv2' ? lv2Ports(dir) : '',
        ...options
      });
      result.file = path.relative(dir, binary).split(path.sep).join('/');
      result.source = 'upload';
      console.log(new Date().toISOString(), 'test upload', format, result.ok ? 'ok' : 'failed', result.plugin || '');
      send(res, 200, result);
    } finally {
      clean(dir);
    }
    return;
  }

  if (url.pathname === '/api/build-only' && req.method === 'POST') {
    const body = await readJson(req);
    const dir = tempDir();
    try {
      await writeEntries(dir, body.entries);
      const metaPath = path.join(dir, 'plugout.json');
      if (!fs.existsSync(metaPath)) {
        send(res, 200, { ok: false, stage: 'build', error: 'This archive is not a PlugOut kit.' });
        return;
      }
      let meta;
      try {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      } catch (err) {
        send(res, 200, { ok: false, stage: 'build', error: 'The kit manifest is not readable.' });
        return;
      }
      const target = meta && meta.target ? meta.target.id : null;
      if (!SUPPORTED_BUILD.includes(target)) {
        send(res, 200, {
          ok: false,
          unsupported: true,
          kitTarget: target,
          error: 'The local compiler builds ' + FORMAT_LIST + ' kits. ' + (target || 'This target') +
            ' needs its vendor SDK, so it cannot be saved as a compiled plug-in.'
        });
        return;
      }
      const built = compileKit(dir, target);
      if (!built.ok) {
        send(res, 200, { ok: false, stage: 'build', kitTarget: target, error: built.error });
        return;
      }
      const buildDir = path.join(dir, 'build');
      const names = target === 'lv2' ? ['manifest.ttl', 'plugin.ttl', built.binaryName] : [built.binaryName];
      const files = [];
      for (const name of names) {
        const file = path.join(buildDir, name);
        if (!fs.existsSync(file)) {
          send(res, 200, { ok: false, stage: 'artifact', kitTarget: target, error: 'The build did not write ' + name + '.' });
          return;
        }
        files.push({ path: name, data: fs.readFileSync(file).toString('base64'), size: fs.statSync(file).size });
      }
      console.log(new Date().toISOString(), 'build save', target, built.binaryName, files.length + ' file(s)');
      send(res, 200, { ok: true, target: built.format, kitTarget: target, binaryName: built.binaryName, files, buildMs: built.ms });
    } finally {
      clean(dir);
    }
    return;
  }

  if (url.pathname === '/api/build-test' && req.method === 'POST') {
    const body = await readJson(req);
    const dir = tempDir();
    try {
      await writeEntries(dir, body.entries);
      const metaPath = path.join(dir, 'plugout.json');
      if (!fs.existsSync(metaPath)) {
        send(res, 200, { ok: false, stage: 'build', error: 'This archive is not a PlugOut kit.' });
        return;
      }
      let meta;
      try {
        meta = JSON.parse(fs.readFileSync(metaPath, 'utf8'));
      } catch (err) {
        send(res, 200, { ok: false, stage: 'build', error: 'The kit manifest is not readable.' });
        return;
      }
      const target = meta && meta.target ? meta.target.id : null;
      if (!SUPPORTED_BUILD.includes(target)) {
        send(res, 200, {
          ok: false,
          unsupported: true,
          kitTarget: target,
          error: 'The test host builds ' + FORMAT_LIST + ' kits. ' + (target || 'This target') +
            ' needs its vendor SDK, so it cannot be built here. Use a DAW that supports it.'
        });
        return;
      }
      const host = await ensureHost();
      if (!host.ok) {
        send(res, 200, { ok: false, stage: 'host', error: host.error });
        return;
      }
      const built = compileKit(dir, target);
      if (!built.ok) {
        send(res, 200, { ok: false, stage: 'build', kitTarget: target, error: built.error });
        return;
      }
      const options = optionsOf(body);
      const result = await runHost({
        plugin: built.binary,
        format: built.format,
        ports: built.format === 'lv2' ? lv2Ports(dir) : '',
        ...options
      });
      result.kitTarget = target;
      result.buildMs = built.ms;
      result.binaryName = built.binaryName;
      result.source = 'kit';
      console.log(new Date().toISOString(), 'test kit', target, result.ok ? 'ok' : 'failed', result.plugin || '');
      send(res, 200, result);
    } finally {
      clean(dir);
    }
    return;
  }

  send(res, 404, { ok: false, error: 'Unknown route.' });
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    try {
      send(res, 500, { ok: false, error: err && err.message ? err.message : String(err) });
    } catch (e) {
      res.destroy();
    }
  });
});

server.on('error', (err) => {
  console.error('Test DAW could not start: ' + err.message);
  process.exit(1);
});

server.listen(PORT, '127.0.0.1', () => {
  console.log('PlugOut app on http://127.0.0.1:' + PORT + '/');
  console.log('PlugOut test DAW API on http://127.0.0.1:' + PORT + '/api/health');
  console.log('Platform: ' + PLATFORM + ' · compiler: ' + (compiler() || 'none') + ' · host: ' + (fs.existsSync(HOST_EXE) ? 'ready' : 'builds on first test'));
  console.log('Keep this window open while you test. Press Ctrl+C to stop.');
});
