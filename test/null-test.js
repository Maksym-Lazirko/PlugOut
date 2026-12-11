'use strict';

/*
 * Deterministic null test.
 *
 * A pass-through reference plug-in is compiled for CLAP, LV2 and LADSPA.
 * Each reference is converted to all locally buildable targets, rendered with
 * the same input and static controls, and subtracted sample by sample.
 *
 * A perfect no-loss conversion reaches about -infinity dB. The current kit
 * builder writes a tone/gain placeholder, so this report shows the real limit
 * of the product instead of hiding it.
 */

const fs = require('fs');
const os = require('os');
const path = require('path');
const vm = require('vm');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..');
const HOST = path.join(ROOT, 'host', process.platform === 'win32' ? 'plugout_host.exe' : 'plugout_host');
const REPORT = path.join(__dirname, 'null-test-report.json');
const RATE = 48000;
const BLOCK = 512;
const SECONDS = 1;
const SOURCE_FORMATS = [
  { id: 'clap', name: 'CLAP', target: 'clap' },
  { id: 'lv2', name: 'LV2', target: 'lv2' },
  { id: 'ladspa', name: 'LADSPA', target: 'ladspa' }
];
const TARGETS = ['clap', 'lv2', 'ladspa', 'source', 'vst3'];
const CC = process.platform === 'win32' ? 'g++' : 'c++';
const VST3_ROOT = path.join(ROOT, 'host', 'vendor', 'vst3');
const VST3_SOURCES = [
  'base/source/baseiids.cpp', 'base/source/fbuffer.cpp', 'base/source/fdebug.cpp',
  'base/source/fdynlib.cpp', 'base/source/fobject.cpp', 'base/source/fstreamer.cpp',
  'base/source/fstring.cpp', 'base/source/timer.cpp', 'base/source/updatehandler.cpp',
  'base/thread/source/fcondition.cpp', 'base/thread/source/flock.cpp',
  'pluginterfaces/base/conststringtable.cpp', 'pluginterfaces/base/coreiids.cpp',
  'pluginterfaces/base/funknown.cpp', 'pluginterfaces/base/ustring.cpp',
  'public.sdk/source/common/commoniids.cpp', 'public.sdk/source/common/commonstringconvert.cpp',
  'public.sdk/source/common/pluginview.cpp', 'public.sdk/source/common/systemclipboard_win32.cpp',
  'public.sdk/source/common/threadchecker_win32.cpp', 'public.sdk/source/common/memorystream.cpp',
  'public.sdk/source/main/pluginfactory.cpp', 'public.sdk/source/main/moduleinit.cpp',
  'public.sdk/source/main/dllmain.cpp',
  'public.sdk/source/vst/vstaudioeffect.cpp', 'public.sdk/source/vst/vstbus.cpp',
  'public.sdk/source/vst/vstcomponent.cpp', 'public.sdk/source/vst/vstcomponentbase.cpp',
  'public.sdk/source/vst/vstinitiids.cpp', 'public.sdk/source/vst/vstparameters.cpp',
  'public.sdk/source/vst/vstsinglecomponenteffect.cpp',
  'public.sdk/source/vst/utility/stringconvert.cpp'
].map((file) => path.join(VST3_ROOT, file)).filter((file) => fs.existsSync(file));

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
  return sandbox.PlugOutGenerate;
}

function reportFor(source, name) {
  return {
    name: 'null-' + source.id + '.dll',
    formatId: source.id,
    formatName: source.name,
    confidence: 'high',
    reason: 'null-test pass-through reference',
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
    notes: ['null-test fixture'],
    warnings: [],
    hashAlgo: 'SHA-256',
    sha256: '11'.repeat(32),
    params: [],
    meta: { pluginName: name, vendor: 'PlugOut Test', version: '1.0.0' }
  };
}

function passThroughCore() {
  return `// Pass-through null-test core.
#include "PlugOutCore.h"
#include <algorithm>

namespace plugout {

void Processor::prepare(double sampleRate, int) {
    sampleRate_ = sampleRate > 0.0 ? sampleRate : 48000.0;
    reset();
}

void Processor::reset() noexcept {}

void Processor::setParameter(int index, float value) noexcept {
    if (index < 0 || index >= kParameterCount) return;
    parameters_[index] = std::clamp(value, kParameters[index].minValue, kParameters[index].maxValue);
}

float Processor::parameter(int index) const noexcept {
    if (index < 0 || index >= kParameterCount) return 0.0f;
    return parameters_[index];
}

void Processor::process(float *const *, int, int) noexcept {
    // The adapters already copy input to output. Do nothing here.
}

} // namespace plugout
`;
}

function writeKitFiles(dir, files) {
  for (const file of files) {
    const full = path.join(dir, file.path);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, file.text != null ? file.text : Buffer.from(file.data));
  }
}

function compile(srcDir, adapter, out, vst3) {
  const args = ['-std=c++17', '-O2', '-I', srcDir, '-I', path.join(ROOT, 'host', 'vendor')];
  if (process.platform === 'win32') args.push('-shared', '-static-libgcc', '-static-libstdc++', '-Wl,--export-all-symbols');
  else args.push('-shared', '-fPIC');
  if (vst3) args.push('-DRELEASE=1', '-I', VST3_ROOT);
  args.push('-o', out, path.join(srcDir, 'PlugOutCore.cpp'), path.join(srcDir, adapter));
  if (vst3) {
    args.push(...VST3_SOURCES);
    if (process.platform === 'win32') args.push('-lole32');
  }
  execFileSync(CC, args, { timeout: vst3 ? 240000 : 180000, stdio: 'pipe' });
}

function buildReference(source, dir) {
  const kit = loadGenerator().buildKit(reportFor(source, 'Null Reference ' + source.name), 'source', {
    analysis: false,
    build: false,
    params: true
  });
  writeKitFiles(dir, kit.files);
  fs.writeFileSync(path.join(dir, 'src', 'PlugOutCore.cpp'), passThroughCore());
  let adapter;
  let out;
  if (source.target === 'clap') {
    adapter = 'clap_adapter.cpp';
    out = path.join(dir, 'reference.clap');
  } else if (source.target === 'lv2') {
    adapter = 'lv2_adapter.cpp';
    out = path.join(dir, 'reference.dll');
  } else {
    adapter = 'ladspa_adapter.cpp';
    out = path.join(dir, 'reference.dll');
  }
  compile(path.join(dir, 'src'), adapter, out);
  return { format: source.target, binary: out, pluginName: 'Null Reference ' + source.name };
}

function buildConverted(source, target, dir) {
  const kit = loadGenerator().buildKit(reportFor(source, 'Null Converted ' + source.name + ' to ' + target), target, {
    analysis: false,
    build: false,
    params: true
  });
  writeKitFiles(dir, kit.files);
  let adapter;
  let out;
  let format = target;
  if (target === 'clap' || target === 'source') {
    adapter = 'clap_adapter.cpp';
    out = path.join(dir, 'converted.clap');
    format = 'clap';
  } else if (target === 'lv2') {
    adapter = 'lv2_adapter.cpp';
    out = path.join(dir, 'converted.dll');
    format = 'lv2';
  } else if (target === 'ladspa') {
    adapter = 'ladspa_adapter.cpp';
    out = path.join(dir, 'converted.dll');
    format = 'ladspa';
  } else if (target === 'vst3') {
    adapter = 'vst3_adapter.cpp';
    out = path.join(dir, 'converted.vst3');
    format = 'vst3';
  } else {
    throw new Error('No local builder for ' + target);
  }
  compile(path.join(dir, 'src'), adapter, out, target === 'vst3');
  return { format, binary: out, ports: kit.ctx.params };
}

function lv2Ports(params) {
  const ports = [
    '0:audio:in',
    '1:audio:in',
    '2:audio:out',
    '3:audio:out'
  ];
  if (params && params.length) {
    params.forEach((p, i) => {
      ports.push((i + 4) + ':control:in:' + p.def + ':' + p.min + ':' + p.max);
    });
  }
  return ports.join(',');
}

function render(binary, format, outFile, staticControls, ports) {
  if (fs.existsSync(outFile)) fs.unlinkSync(outFile);
  const args = [
    '--plugin', binary,
    '--format', format,
    '--rate', String(RATE),
    '--block', String(BLOCK),
    '--seconds', String(SECONDS),
    '--instances', '1',
    '--render', outFile
  ];
  if (staticControls) args.push('--static');
  if (ports) args.push('--ports', ports);
  const stdout = execFileSync(HOST, args, { timeout: 120000, encoding: 'utf8', maxBuffer: 8 * 1024 * 1024 });
  const lines = stdout.trim().split(/\r?\n/).filter(Boolean);
  let result = null;
  for (let i = lines.length - 1; i >= 0; i--) {
    try { result = JSON.parse(lines[i]); break; } catch (err) { /* next */ }
  }
  if (!result || !result.ok) throw new Error((result && result.error) || 'host render failed');
  return fs.readFileSync(outFile);
}

function readStereo(buffer) {
  const count = Math.floor(buffer.length / 4);
  const frames = Math.floor(count / 2);
  const left = new Float32Array(frames);
  const right = new Float32Array(frames);
  for (let i = 0; i < frames; i++) {
    left[i] = buffer.readFloatLE(i * 8);
    right[i] = buffer.readFloatLE(i * 8 + 4);
  }
  return { left, right, frames };
}

function compare(a, b) {
  const n = Math.min(a.frames, b.frames);
  if (!n) return { error: 'no frames' };
  let origSq = 0;
  let diffSq = 0;
  let origPeak = 0;
  let diffPeak = 0;
  let dot = 0;
  let aSq = 0;
  let bSq = 0;
  for (let i = 0; i < n; i++) {
    for (const pair of [[a.left[i], b.left[i]], [a.right[i], b.right[i]]]) {
      const x = pair[0];
      const y = pair[1];
      const d = x - y;
      origSq += x * x;
      diffSq += d * d;
      dot += x * y;
      aSq += x * x;
      bSq += y * y;
      if (Math.abs(x) > origPeak) origPeak = Math.abs(x);
      if (Math.abs(d) > diffPeak) diffPeak = Math.abs(d);
    }
  }
  const origRms = Math.sqrt(origSq / (n * 2));
  const diffRms = Math.sqrt(diffSq / (n * 2));
  const nullDb = diffRms > 0 && origRms > 0 ? 20 * Math.log10(diffRms / origRms) : -Infinity;
  const correlation = aSq > 0 && bSq > 0 ? dot / Math.sqrt(aSq * bSq) : 0;
  return {
    frames: n,
    originalRms: origRms,
    originalPeak: origPeak,
    differenceRms: diffRms,
    differencePeak: diffPeak,
    nullDepthDb: nullDb,
    correlation,
    pass: nullDb <= -100
  };
}

(async () => {
  const report = {
    started: new Date().toISOString(),
    rate: RATE,
    block: BLOCK,
    seconds: SECONDS,
    method: 'Same deterministic input; static controls; sample-by-sample left/right subtraction.',
    sourceFormatsLoaded: SOURCE_FORMATS.map((s) => s.id),
    cases: [],
    passed: 0,
    failed: 0,
    unsupported: [
      'VST 1.x / 2.4',
      'VST 3',
      'Audio Unit (AU v2)',
      'Audio Unit v3',
      'AAX (Native)',
      'DirectX (DX)',
      'DXi',
      'MAS (MOTU)',
      'RTAS / TDM',
      'ReWire',
      'DSSI',
      'ARA',
      'Rack Extension (RE)'
    ]
  };

  for (const source of SOURCE_FORMATS) {
    const sourceDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugout-null-source-'));
    try {
      const reference = buildReference(source, sourceDir);
      const referenceRaw = readStereo(render(reference.binary, reference.format, path.join(sourceDir, 'reference.raw'), true,
        reference.format === 'lv2' ? '0:audio:in,1:audio:in,2:audio:out,3:audio:out' : null));

      for (const target of TARGETS) {
        const targetDir = fs.mkdtempSync(path.join(os.tmpdir(), 'plugout-null-target-'));
        try {
          const converted = buildConverted(source, target, targetDir);
          const convertedRaw = readStereo(render(converted.binary, converted.format, path.join(targetDir, 'converted.raw'), true,
            converted.format === 'lv2' ? lv2Ports(converted.ports) : null));
          const result = compare(referenceRaw, convertedRaw);
          const item = {
            source: source.id,
            target,
            sourceBinary: path.basename(reference.binary),
            convertedBinary: path.basename(converted.binary),
            ...result
          };
          if (result.pass) report.passed++;
          else report.failed++;
          report.cases.push(item);
          console.log(source.id + ' -> ' + target + ': null ' +
            (Number.isFinite(result.nullDepthDb) ? result.nullDepthDb.toFixed(1) : '-inf') + ' dB, ' +
            (result.pass ? 'PASS' : 'FAIL'));
        } finally {
          fs.rmSync(targetDir, { recursive: true, force: true });
        }
      }
    } finally {
      fs.rmSync(sourceDir, { recursive: true, force: true });
    }
  }

  report.finished = new Date().toISOString();
  fs.writeFileSync(REPORT, JSON.stringify(report, null, 2));
  console.log('Null test: ' + report.passed + ' passed, ' + report.failed + ' failed. Report: ' + REPORT);
  process.exit(report.failed ? 1 : 0);
})().catch((err) => {
  console.error(err);
  process.exit(1);
});
