'use strict';

/*
 * PlugOut conversion matrix.
 *
 * Every source format is paired with every target. Generation is checked for
 * all pairs. The four targets the local compiler can build are built and run
 * through the same native Test DAW host the app uses. Targets that need a
 * vendor SDK are generation-only by design.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { spawn, execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const HOST = 'http://127.0.0.1:' + (process.env.PLUGOUT_HOST_PORT || '8124');
const REPORT = path.join(__dirname, 'conversion-matrix-report.json');
const BUILDABLE = new Set(['clap', 'lv2', 'ladspa', 'source', 'vst3']);
const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

function loadGenerator() {
  const sandbox = {
    console,
    Date,
    Math,
    JSON,
    TextDecoder,
    TextEncoder,
    Uint8Array,
    ArrayBuffer,
    setTimeout,
    clearTimeout,
    navigator: { platform: 'Win32', userAgent: 'Windows NT 10.0 Win64 x64' },
    crypto: require('crypto').webcrypto
  };
  sandbox.window = sandbox;
  sandbox.self = sandbox;
  vm.createContext(sandbox);
  for (const file of ['js/formats.js', 'js/inspect.js', 'js/adapters-open.js', 'js/adapters-native.js', 'js/generate.js']) {
    vm.runInContext(fs.readFileSync(path.join(ROOT, file), 'utf8'), sandbox, { filename: file });
  }
  if (!sandbox.PlugOutFormats || !sandbox.PlugOutGenerate) throw new Error('PlugOut generator globals are missing.');
  return { F: sandbox.PlugOutFormats, G: sandbox.PlugOutGenerate };
}

function reportFor(source, index) {
  return {
    name: 'matrix-' + String(index + 1).padStart(2, '0') + '-' + source.id + (source.kind === 'bundle' ? '.vst3' : '.dll'),
    formatId: source.id,
    formatName: source.name,
    confidence: 'high',
    reason: 'matrix test fixture',
    container: 'test container',
    arch: ['x86-64'],
    bits: 64,
    os: 'Test',
    size: 1024,
    built: null,
    inputKind: 'binary',
    bundleFiles: [],
    mainBinary: null,
    bundleExt: '',
    symbols: ['VSTPluginMain'],
    strings: [],
    notes: ['matrix test fixture'],
    warnings: [],
    hashAlgo: 'SHA-256',
    sha256: String(index).padStart(2, '0').repeat(32),
    params: [
      { name: 'Drive', min: 0, max: 10, def: 2 },
      { name: 'Mix', min: 0, max: 1, def: 0.5 }
    ],
    meta: { pluginName: 'Matrix ' + source.short, vendor: 'Test Vendor', version: '1.2.3' }
  };
}

function encodeEntries(entries) {
  return entries.map((entry) => {
    if (entry.text != null) return { path: entry.path, text: entry.text };
    return { path: entry.path, data: Buffer.from(entry.data).toString('base64') };
  });
}

async function request(route, body, timeoutMs) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs || 420000);
  try {
    const response = await fetch(HOST + route, {
      method: body ? 'POST' : 'GET',
      headers: body ? { 'Content-Type': 'application/json' } : undefined,
      body: body ? JSON.stringify(body) : undefined,
      signal: controller.signal
    });
    const text = await response.text();
    let data;
    try { data = JSON.parse(text); } catch (err) { throw new Error('Non-JSON answer from ' + route + ': ' + text.slice(0, 500)); }
    if (!response.ok) throw new Error((data && data.error) || ('HTTP ' + response.status));
    return data;
  } finally {
    clearTimeout(timer);
  }
}

async function waitHealthy(timeoutMs) {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    try {
      const data = await request('/api/health', null, 2000);
      if (data && data.ok) return data;
    } catch (err) { /* not up yet */ }
    await sleep(250);
  }
  return null;
}

async function ensureHelper() {
  let health = await waitHealthy(1200);
  if (health) return { health, child: null, external: true };
  const child = spawn(process.execPath, [path.join(ROOT, 'host', 'server.js')], {
    cwd: ROOT,
    env: Object.assign({}, process.env, { PLUGOUT_HOST_PORT: String(process.env.PLUGOUT_HOST_PORT || '8124') }),
    stdio: 'ignore',
    windowsHide: true
  });
  health = await waitHealthy(20000);
  if (!health) {
    child.kill();
    throw new Error('The local test host did not start.');
  }
  return { health, child, external: false };
}

function compileSourceAdapters(kit, dir) {
  const src = path.join(dir, 'src');
  const vendor = path.join(ROOT, 'host', 'vendor');
  const compiler = process.platform === 'win32' ? 'g++' : 'c++';
  const outputDir = path.join(dir, 'source-adapters');
  fs.mkdirSync(outputDir, { recursive: true });
  const results = [];
  const targets = [
    { id: 'clap', adapter: 'clap_adapter.cpp', name: 'source.clap' },
    { id: 'lv2', adapter: 'lv2_adapter.cpp', name: 'source.dll' },
    { id: 'ladspa', adapter: 'ladspa_adapter.cpp', name: 'source-ladspa.dll' }
  ];
  for (const target of targets) {
    const out = path.join(outputDir, target.name);
    const args = ['-std=c++17', '-O2', '-I', src, '-I', vendor];
    if (process.platform === 'win32') args.push('-shared', '-static-libgcc', '-static-libstdc++', '-Wl,--export-all-symbols');
    else args.push('-shared', '-fPIC');
    args.push('-o', out, path.join(src, 'PlugOutCore.cpp'), path.join(src, target.adapter));
    try {
      execFileSync(compiler, args, { timeout: 180000, stdio: 'pipe' });
      results.push({ id: target.id, ok: true, size: fs.statSync(out).size });
    } catch (err) {
      results.push({ id: target.id, ok: false, error: String((err && err.stderr) || (err && err.message) || '').slice(-1500) });
    }
  }
  return results;
}

(async () => {
  const { F, G } = loadGenerator();
  const sources = F.FORMATS.filter((f) => f.id !== 'source');
  const targets = F.FORMATS;
  const helper = await ensureHelper();
  const report = {
    started: new Date().toISOString(),
    host: helper.health,
    sourceFormats: sources.length,
    targetFormats: targets.length,
    pairs: sources.length * targets.length,
    generation: { passed: 0, failed: [] },
    builds: { passed: 0, failed: [], results: [] },
    sourceAdapters: null
  };

  console.log('Host ' + (helper.external ? 'reused' : 'started') + ' on ' + HOST + '.');
  console.log('Generating ' + report.pairs + ' source → target kits...');

  const generated = [];
  for (let si = 0; si < sources.length; si++) {
    const source = sources[si];
    const input = reportFor(source, si);
    for (const target of targets) {
      try {
        const kit = G.buildKit(input, target.id, { analysis: true, build: true, params: true });
        if (!kit || !Array.isArray(kit.files) || kit.files.length === 0) throw new Error('empty kit');
        const paths = new Set(kit.files.map((file) => file.path));
        if (!paths.has('src/PlugOutCore.cpp') || !paths.has('src/PlugOutCore.h') || !paths.has('plugout.json')) {
          throw new Error('core files are missing');
        }
        if (target.id === 'source') {
          for (const adapter of ['src/clap_adapter.cpp', 'src/lv2_adapter.cpp', 'src/ladspa_adapter.cpp', 'src/vst3_adapter.cpp']) {
            if (!paths.has(adapter)) throw new Error('missing ' + adapter);
          }
        } else if (target.buildMode === 'open' && target.id !== 'au' && target.id !== 'source') {
          const adapter = 'src/' + target.id + '_adapter.cpp';
          if (!paths.has(adapter)) throw new Error('missing ' + adapter);
        }
        report.generation.passed++;
        generated.push({ source: source.id, target: target.id, files: kit.files.length, kit });
      } catch (err) {
        report.generation.failed.push({ source: source.id, target: target.id, error: err.message });
      }
    }
  }
  console.log('Generation: ' + report.generation.passed + '/' + report.pairs + ' passed.');

  const buildPairs = [];
  for (const source of sources) {
    for (const target of targets) {
      if (BUILDABLE.has(target.id)) buildPairs.push({ source, target });
    }
  }
  console.log('Building and running ' + buildPairs.length + ' local build pairs through the Test DAW host...');

  let sourceKit = null;
  for (let i = 0; i < buildPairs.length; i++) {
    const pair = buildPairs[i];
    const generatedPair = generated.find((item) => item.source === pair.source.id && item.target === pair.target.id);
    if (!generatedPair) {
      report.builds.failed.push({ source: pair.source.id, target: pair.target.id, error: 'generation failed' });
      continue;
    }
    if (pair.target.id === 'source' && !sourceKit) sourceKit = generatedPair.kit;
    let result;
    try {
      const answer = await request('/api/build-test', {
        name: generatedPair.kit.zipName,
        entries: encodeEntries(generatedPair.kit.files),
        rate: 48000,
        block: 512,
        seconds: 1,
        instances: 1
      }, 420000);
      result = {
        source: pair.source.id,
        target: pair.target.id,
        ok: !!answer.ok,
        stable: !!answer.stable,
        crashed: !!answer.crashed,
        silent: !!answer.silent,
        format: answer.format,
        blocks: answer.blocks,
        peakDbfs: answer.peakDbfs,
        error: answer.error || ''
      };
      if (!answer.ok || !answer.stable || answer.crashed) {
        report.builds.failed.push(result);
      } else {
        report.builds.passed++;
      }
    } catch (err) {
      result = { source: pair.source.id, target: pair.target.id, ok: false, error: err.message };
      report.builds.failed.push(result);
    }
    report.builds.results.push(result);
    process.stdout.write('.');
    if ((i + 1) % 16 === 0) process.stdout.write(' ' + (i + 1) + '/' + buildPairs.length + '\n');
  }
  if (buildPairs.length % 16 !== 0) process.stdout.write('\n');
  console.log('Build and Test DAW run: ' + report.builds.passed + '/' + buildPairs.length + ' passed.');

  if (sourceKit) {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugout-source-adapters-'));
    try {
      for (const file of sourceKit.files) {
        const full = path.join(dir, file.path);
        fs.mkdirSync(path.dirname(full), { recursive: true });
        fs.writeFileSync(full, file.text != null ? file.text : Buffer.from(file.data));
      }
      report.sourceAdapters = compileSourceAdapters(sourceKit, dir);
      const failedAdapters = report.sourceAdapters.filter((item) => !item.ok);
      if (failedAdapters.length) report.builds.failed.push({ source: 'source', target: 'all-open-adapters', error: JSON.stringify(failedAdapters) });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }

  report.finished = new Date().toISOString();
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
  console.log('Report: ' + REPORT);
  if (helper.child) helper.child.kill();
  const failed = report.generation.failed.length + report.builds.failed.length;
  process.exit(failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
