/* PlugOut — format registry
   Real ABI entry points, licences and porting status for each plug-in format. */
(function () {
  'use strict';

  const FORMATS = [
    {
      id: 'vst24',
      name: 'VST 1.x / 2.4',
      short: 'VST 2.4',
      kind: 'binary',
      ext: ['.dll', '.vst', '.so', '.dylib'],
      os: 'Windows · macOS',
      licence: 'Proprietary (discontinued)',
      sdk: 'VST 2.4 SDK',
      entry: 'VSTPluginMain',
      altEntry: 'main',
      buildMode: 'sdk',
      status: 'Vendor SDK',
      blurb: 'Steinberg’s original plug-in ABI. One shared library, one entry point, one dispatcher table.',
      outputNote: 'Generates a VST 2.4 project that builds a native library exporting <b>VSTPluginMain</b>. Place your licensed aeffectx.h in third_party/vst2 — Steinberg no longer ships it, so the kit carries a placeholder note and a porting brief.'
    },
    {
      id: 'vst3',
      name: 'VST 3',
      short: 'VST 3',
      kind: 'bundle',
      ext: ['.vst3'],
      os: 'Windows · macOS · Linux',
      licence: 'MIT (VST 3 SDK)',
      sdk: 'VST 3 SDK',
      entry: 'GetPluginFactory',
      altEntry: 'InitDll',
      buildMode: 'open',
      status: 'Open',
      blurb: 'Component model with a factory export. The bundle is a folder that holds one binary per architecture.',
      outputNote: 'Generates a factory and an AudioEffect processor against <b>GetPluginFactory</b>. The local helper builds it with the bundled MIT-licensed VST 3 SDK. Outside the app, clone the SDK to third_party/vst3sdk or set VST3_SDK_DIR.'
    },
    {
      id: 'au',
      name: 'Audio Unit (AU v2)',
      short: 'AU',
      kind: 'bundle',
      ext: ['.component'],
      os: 'macOS',
      licence: 'Apple system SDK',
      sdk: 'AudioToolbox.framework',
      entry: 'AUFactory',
      altEntry: 'AudioComponent',
      buildMode: 'open',
      status: 'System SDK',
      blurb: 'Apple’s native effect format. A .component bundle exports an AUFactory that returns an AudioComponentPlugInInterface.',
      outputNote: 'Generates a project that builds a real <b>.component</b> bundle with an <b>AUFactory</b> export, Info.plist AudioComponents entry and render callback. Needs only the macOS system frameworks.'
    },
    {
      id: 'auv3',
      name: 'Audio Unit v3',
      short: 'AUv3',
      kind: 'bundle',
      ext: ['.appex'],
      os: 'macOS · iOS',
      licence: 'Apple system SDK',
      sdk: 'AudioToolbox.framework',
      entry: 'AUAudioUnit',
      buildMode: 'sdk',
      status: 'System SDK',
      blurb: 'App-extension form of Audio Unit. The host loads an appex and asks for an AUAudioUnit subclass.',
      outputNote: 'Scaffolds an <b>AUAudioUnit</b> subclass and app-extension Info.plist. Signing and the host app container must be supplied by you.'
    },
    {
      id: 'clap',
      name: 'CLAP',
      short: 'CLAP',
      kind: 'binary',
      ext: ['.clap'],
      os: 'Windows · macOS · Linux',
      licence: 'MIT',
      sdk: 'CLAP headers',
      entry: 'clap_entry',
      buildMode: 'open',
      status: 'Open',
      blurb: 'Clever Audio Plug-in API. Open standard, MIT licensed, one exported clap_entry symbol.',
      outputNote: 'Generates a project that builds a <b>.clap</b> library exporting <b>clap_entry</b>, with a factory, audio ports and a process callback. The CLAP headers are MIT licensed and easy to vendor.'
    },
    {
      id: 'lv2',
      name: 'LV2',
      short: 'LV2',
      kind: 'bundle',
      ext: ['.lv2', '.ttl'],
      os: 'Linux · macOS · Windows',
      licence: 'ISC',
      sdk: 'LV2 headers',
      entry: 'lv2_descriptor',
      buildMode: 'open',
      status: 'Open',
      blurb: 'RDF-described open plug-in standard. A bundle holds a .ttl manifest and a shared library that exports lv2_descriptor.',
      outputNote: 'Generates an <b>.lv2</b> bundle project: shared library with <b>lv2_descriptor</b>, manifest.ttl and plugin.ttl with audio and control ports. Headers are ISC licensed.'
    },
    {
      id: 'aax',
      name: 'AAX (Native)',
      short: 'AAX',
      kind: 'bundle',
      ext: ['.aaxplugin'],
      os: 'Windows · macOS',
      licence: 'Avid developer agreement',
      sdk: 'AAX SDK',
      entry: 'AAX_Init',
      buildMode: 'sdk',
      status: 'Vendor SDK',
      blurb: 'Pro Tools plug-in format. The bundle exports AAX_Init and builds an AAX_ICollection of descriptions.',
      outputNote: 'Generates <b>AAX_Init</b> and an AAX_ICollection skeleton. You need an Avid developer account to get the AAX SDK and code-signing identity.'
    },
    {
      id: 'dx',
      name: 'DirectX (DX)',
      short: 'DX',
      kind: 'binary',
      ext: ['.dll'],
      os: 'Windows',
      licence: 'Microsoft legacy SDK',
      sdk: 'DirectX media SDK',
      entry: 'DllGetClassObject',
      altEntry: 'DllRegisterServer',
      buildMode: 'sdk',
      status: 'Legacy',
      blurb: 'Windows COM plug-in from the DirectX Media era. Registered by CLSID, created through DllGetClassObject.',
      outputNote: 'Generates a COM in-process server with <b>DllGetClassObject</b>, <b>DllRegisterServer</b> and a DX plug-in object skeleton. The retired DirectX media SDK headers and your CLSID complete it.'
    },
    {
      id: 'dxi',
      name: 'DXi',
      short: 'DXi',
      kind: 'binary',
      ext: ['.dll'],
      os: 'Windows',
      licence: 'Microsoft legacy SDK',
      sdk: 'DirectX media SDK + DirectMusic',
      entry: 'DllGetClassObject',
      buildMode: 'sdk',
      status: 'Legacy',
      blurb: 'DirectX instrument. Same COM entry as DX, plus the DirectMusic instrument interfaces for MIDI.',
      outputNote: 'Same COM server scaffold as DX, plus a DirectMusic instrument stub and a MIDI note map. DirectMusic headers and the CLSID are yours to supply.'
    },
    {
      id: 'mas',
      name: 'MAS (MOTU)',
      short: 'MAS',
      kind: 'bundle',
      ext: ['.dpm'],
      os: 'macOS',
      licence: 'MOTU developer agreement',
      sdk: 'MOTU MAS SDK',
      entry: 'MAS plug-in',
      buildMode: 'brief',
      status: 'Brief only',
      blurb: 'MOTU Audio System plug-in for Digital Performer. A .dpm bundle with a resource fork.',
      outputNote: 'Writes a port brief, bundle layout and resource notes. MOTU licenses the MAS SDK privately; no code scaffold can be published.'
    },
    {
      id: 'rtas',
      name: 'RTAS / TDM',
      short: 'RTAS',
      kind: 'bundle',
      ext: ['.dpm', '.dpm.rsr'],
      os: 'Windows · macOS',
      licence: 'Digidesign (retired)',
      sdk: 'RTAS SDK',
      entry: 'RTAS plug-in',
      buildMode: 'brief',
      status: 'Brief only',
      blurb: 'Retired Pro Tools plug-in format before AAX. A .dpm bundle loaded through the Digidesign plug-in library.',
      outputNote: 'Writes a port brief and bundle layout for RTAS. The SDK is retired and licensed; convert to AAX or CLAP instead.'
    },
    {
      id: 'ladspa',
      name: 'LADSPA',
      short: 'LADSPA',
      kind: 'binary',
      ext: ['.so', '.dll', '.dylib'],
      os: 'Linux · macOS · Windows',
      licence: 'LGPL',
      sdk: 'ladspa.h',
      entry: 'ladspa_descriptor',
      buildMode: 'open',
      status: 'Open',
      blurb: 'Linux Audio Developer’s Simple Plug-in API. Single header, descriptor table, audio and control ports.',
      outputNote: 'Generates a project that builds a <b>.so</b> exporting <b>ladspa_descriptor</b> with ports, ranges, run and cleanup. One header, no SDK licence.'
    },
    {
      id: 'rewire',
      name: 'ReWire',
      short: 'ReWire',
      kind: 'binary',
      ext: ['.dll', '.bundle'],
      os: 'Windows · macOS',
      licence: 'Propellerhead (retired)',
      sdk: 'ReWire SDK',
      entry: 'ReWire device',
      buildMode: 'brief',
      status: 'Brief only',
      blurb: 'Propellerhead’s host-to-device audio and MIDI link. Retired in 2020.',
      outputNote: 'Writes a ReWire device brief and panel notes. The SDK is discontinued and no longer licensed; CLAP or VST 3 is the supported path today.'
    },
    {
      id: 'dssi',
      name: 'DSSI',
      short: 'DSSI',
      kind: 'binary',
      ext: ['.so'],
      os: 'Linux',
      licence: 'LGPL / BSD',
      sdk: 'dssi.h + LADSPA',
      entry: 'dssi_descriptor',
      buildMode: 'brief',
      status: 'Brief only',
      blurb: 'LADSPA extension for instruments. Descriptor wraps a LADSPA plug-in and adds MIDI and programs.',
      outputNote: 'Writes a DSSI port brief and bundle layout. A DSSI plug-in needs a full LADSPA descriptor plus MIDI run_synth; build it on the generated LADSPA kit.'
    },
    {
      id: 'ara',
      name: 'ARA (2.x)',
      short: 'ARA',
      kind: 'bundle',
      ext: ['.vst3', '.component', '.aaxplugin'],
      os: 'Windows · macOS',
      licence: 'Celemony ARA SDK',
      sdk: 'ARA SDK',
      entry: 'ARA factory',
      buildMode: 'sdk',
      status: 'Vendor SDK',
      blurb: 'Audio Random Access: an extension, not a plug-in format. It adds document-wide audio access to VST 3, AU or AAX.',
      outputNote: 'Adds an ARA document controller and analysis skeleton to the chosen host format. ARA needs the Celemony SDK and a host that supports ARA.'
    },
    {
      id: 're',
      name: 'Rack Extension (RE)',
      short: 'RE',
      kind: 'bundle',
      ext: ['.u64'],
      os: 'Windows · macOS',
      licence: 'Reason Studios RE SDK',
      sdk: 'Rack Extension SDK',
      entry: 'RE native',
      buildMode: 'brief',
      status: 'Brief only',
      blurb: 'Reason’s plug-in format. Native .u64 library plus a device definition and custom display.',
      outputNote: 'Writes an RE device brief, native library layout and IDL notes. The RE SDK is available from Reason Studios under their developer terms.'
    },
    {
      id: 'source',
      name: 'Open Source (C++17)',
      short: 'Source',
      kind: 'source',
      ext: ['.cpp', '.h', '.hpp', '.c', '.rs'],
      os: 'Any',
      licence: 'No vendor lock-in',
      sdk: 'None',
      entry: '—',
      buildMode: 'open',
      status: 'Open',
      blurb: 'A neutral processor core plus adapters for the open formats. This is the decompile target.',
      outputNote: 'Writes a complete open C++17 port kit: neutral DSP core, CMake project, CLAP, LV2, LADSPA and VST 3 adapters, plus the recovered metadata. No vendor SDK is needed for the open adapters.'
    }
  ];

  const byId = {};
  for (const f of FORMATS) byId[f.id] = f;

  const SOURCE_OPTIONS = [{ id: 'auto', label: 'Auto-detect' }].concat(
    FORMATS.filter((f) => f.id !== 'source').map((f) => ({ id: f.id, label: f.name, hint: f.short }))
  );

  const TARGET_OPTIONS = [{ id: 'source', label: 'Open Source (C++17 / CMake)', hint: 'port kit' }, { sep: true }].concat(
    FORMATS.filter((f) => f.id !== 'source').map((f) => ({ id: f.id, label: f.name, hint: f.status }))
  );

  function extname(name) {
    const base = String(name).split(/[\\/]/).pop();
    const i = base.lastIndexOf('.');
    return i > 0 ? base.slice(i).toLowerCase() : '';
  }

  function stripExt(name) {
    const base = String(name).split(/[\\/]/).pop();
    const i = base.lastIndexOf('.');
    return i > 0 ? base.slice(0, i) : base;
  }

  window.PlugOutFormats = {
    FORMATS: FORMATS,
    byId: byId,
    SOURCE_OPTIONS: SOURCE_OPTIONS,
    TARGET_OPTIONS: TARGET_OPTIONS,
    DEFAULT_TARGET: 'clap',
    extname: extname,
    stripExt: stripExt
  };
})();
