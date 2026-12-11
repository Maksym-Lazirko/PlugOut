/* PlugOut — kit builder
   Turns an inspection report plus a target format into a complete source kit. */
(function () {
  'use strict';

  const F = window.PlugOutFormats;
  const I = window.PlugOutInspect;
  const A = window.PlugOutAdapters;

  const NO_BUILD = { ara: true, dssi: true, mas: true, rtas: true, rewire: true, re: true };
  const BRIEF = { dssi: true, mas: true, rtas: true, rewire: true, re: true };

  function cpp(s) {
    return '"' + String(s).replace(/\\/g, '\\\\').replace(/"/g, '\\"') + '"';
  }

  function hash32(s) {
    let h = 2166136261 >>> 0;
    for (let i = 0; i < s.length; i++) h = Math.imul(h ^ s.charCodeAt(i), 16777619);
    return h >>> 0;
  }

  function fourCC(s) {
    const cleaned = String(s).replace(/[^A-Za-z0-9]/g, '').toUpperCase();
    return (cleaned + 'XXXX').slice(0, 4);
  }

  function identOf(name) {
    const parts = String(name)
      .replace(/[^A-Za-z0-9]+/g, ' ')
      .trim()
      .split(/\s+/)
      .filter(Boolean)
      .slice(0, 4);
    let out = parts.map((w) => w.charAt(0).toUpperCase() + w.slice(1)).join('');
    if (!out) out = 'PlugOutPlugin';
    if (/^[0-9]/.test(out)) out = 'P' + out;
    return out.slice(0, 40);
  }

  function snakeOf(name) {
    return String(name)
      .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
      .replace(/[^A-Za-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .toLowerCase()
      .slice(0, 40) || 'plugout-plugin';
  }

  function cleanVersion(v) {
    const m = String(v || '').match(/\d+(\.\d+){0,3}/);
    return m ? m[0] : '1.0.0';
  }

  function cleanName(name) {
    return String(name || 'Untitled Plug-in').replace(/[<>&"]/g, '').replace(/\s+/g, ' ').trim().slice(0, 48) || 'Untitled Plug-in';
  }

  function paramsFor(report) {
    const base = [
      { id: 'gain', name: 'Gain', unit: 'x', min: 0, max: 2, def: 1, role: 'stub' },
      { id: 'tone', name: 'Tone', unit: '', min: 0, max: 1, def: 0.5, role: 'stub' },
      { id: 'mix', name: 'Mix', unit: '', min: 0, max: 1, def: 1, role: 'stub' }
    ];
    const used = new Set(base.map((p) => p.id));
    const recovered = [];
    for (const p of (report.params || []).slice(0, 9)) {
      let id = snakeOf(p.name).replace(/-/g, '_').slice(0, 24);
      if (!id || id === 'plugout-plugin') id = 'param' + (recovered.length + 1);
      let unique = id;
      let n = 2;
      while (used.has(unique)) unique = id + '_' + n++;
      used.add(unique);
      let min = Number(p.min);
      let max = Number(p.max);
      let def = Number(p.def);
      if (!Number.isFinite(min)) min = 0;
      if (!Number.isFinite(max) || max <= min) max = min + 1;
      if (!Number.isFinite(def)) def = min;
      def = Math.min(max, Math.max(min, def));
      recovered.push({ id: unique, name: String(p.name).slice(0, 30), unit: '', min: min, max: max, def: def, role: 'recovered' });
      if (base.length + recovered.length >= 12) break;
    }
    return base.concat(recovered);
  }

  function makeCtx(report, targetId, options) {
    const target = F.byId[targetId] || F.byId.clap;
    const pluginName = cleanName(report.meta.pluginName);
    const ident = identOf(pluginName);
    const slug = snakeOf(pluginName);
    const vendorClean = cleanName(report.meta.vendor === 'Unknown Vendor' ? 'Your Company' : report.meta.vendor);
    const version = cleanVersion(report.meta.version);
    const seed = slug + ':' + ident;
    const platform = String((typeof navigator !== 'undefined' && (navigator.userAgent || navigator.platform)) || '');
    const lv2Suffix = /Windows|Win32|Win64/i.test(platform) ? '.dll' : /Mac OS|Macintosh|MacIntel/i.test(platform) ? '.dylib' : '.so';
    const uniqueId = (hash32(seed + ':id') & 0x7fffffff) || 0x504c4701;

    const u1 = hash32(seed + ':1');
    const u2 = hash32(seed + ':2');
    const u3 = hash32(seed + ':3');
    const u4 = hash32(seed + ':4');
    const g2 = (u1 >>> 16) & 0xffff;
    const g3 = u1 & 0xffff;

    const guidBytes = [u2, u3, u4].map((n) => [
      (n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff
    ]);
    const flat = guidBytes[0].concat(guidBytes[1], guidBytes[2]);

    return {
      report: report,
      targetId: target.id,
      targetLabel: target.name,
      targetStatus: target.status,
      entry: target.entry,
      licence: target.licence,
      sdk: target.sdk,
      buildMode: target.buildMode,
      pluginName: pluginName,
      ident: ident,
      slug: slug,
      vendor: vendorClean,
      version: version,
      bundleId: 'local.plugout.' + slug,
      year: new Date().getFullYear(),
      sourceName: report.name,
      sourceFormat: report.formatName || 'Unknown format',
      params: paramsFor(report),
      uid: [u1, u2, u3, u4].map((n) => '0x' + n.toString(16).padStart(8, '0').toUpperCase()).join(', '),
      guid: ('{' + [u1, g2, g3].map((n, i) => (i === 0 ? n.toString(16).toUpperCase().padStart(8, '0') : n.toString(16).toUpperCase().padStart(4, '0'))).join('-') + '-' + flat.map((b) => b.toString(16).toUpperCase().padStart(2, '0')).join('') + '}'),
      guidInit: '0x' + u1.toString(16).toUpperCase().padStart(8, '0') + ', 0x' + g2.toString(16).toUpperCase().padStart(4, '0') + ', 0x' + g3.toString(16).toUpperCase().padStart(4, '0') + ', { ' + flat.map((b) => '0x' + b.toString(16).toUpperCase().padStart(2, '0')).join(', ') + ' }',
      code4: fourCC(ident + 'AU'),
      subtype: fourCC(ident),
      manufacturer: fourCC(vendorClean),
      uniqueId: uniqueId >>> 0,
      uniqueIdHex: '0x' + uniqueId.toString(16).toUpperCase().padStart(8, '0'),
      lv2Suffix: lv2Suffix,
      lv2Binary: slug + lv2Suffix,
      options: options
    };
  }

  /* ------------------------------------------------------------------ core */

  function coreHeader(ctx) {
    const rows = ctx.params
      .map((p) => '    { ' + cpp(p.id) + ', ' + cpp(p.name) + ', ' + cpp(p.unit) + ', ' + p.min.toFixed(4) + 'f, ' + p.max.toFixed(4) + 'f, ' + p.def.toFixed(4) + 'f }')
      .join(',\n');
    const defaults = ctx.params.map((p) => p.def.toFixed(4) + 'f').join(', ');

    return `// PlugOutCore.h — neutral processor generated by PlugOut 1.0.3
// Source: ${ctx.sourceName}  (${ctx.sourceFormat})
// Target: ${ctx.targetLabel}
//
// The first three parameters (Gain, Tone, Mix) drive the placeholder DSP below.
// Every parameter after them was recovered from the source container.
// Replace the process() body with the behaviour you want to recover.

#pragma once

namespace plugout {

struct ParameterInfo {
    const char *id;
    const char *name;
    const char *unit;
    float minValue;
    float maxValue;
    float defaultValue;
};

inline constexpr ParameterInfo kParameters[] = {
${rows}
};

inline constexpr int kParameterCount = static_cast<int>(sizeof(kParameters) / sizeof(kParameters[0]));
inline constexpr int kGainParameter = 0;
inline constexpr int kToneParameter = 1;
inline constexpr int kMixParameter = 2;

class Processor {
public:
    void prepare(double sampleRate, int maxBlockSize);
    void reset() noexcept;

    // Channels point at float buffers. Process in place. A null channel is skipped.
    void process(float *const *channels, int channelCount, int frameCount) noexcept;

    void setParameter(int index, float value) noexcept;
    float parameter(int index) const noexcept;

    double sampleRate() const noexcept { return sampleRate_; }

private:
    double sampleRate_ = 48000.0;
    float parameters_[kParameterCount] = { ${defaults} };
    float smoothedGain_ = 1.0f;
    float toneState_[2] = { 0.0f, 0.0f };
};

} // namespace plugout
`;
  }

  function coreSource(ctx) {
    return `// PlugOutCore.cpp — generated by PlugOut 1.0.3
#include "PlugOutCore.h"

#include <algorithm>

namespace plugout {

namespace {
constexpr float kGainSmoothing = 0.002f;
}

void Processor::prepare(double sampleRate, int maxBlockSize) {
    sampleRate_ = sampleRate > 0.0 ? sampleRate : 48000.0;
    (void)maxBlockSize; // Allocate per-block storage in your adapters if needed.
    reset();
}

void Processor::reset() noexcept {
    smoothedGain_ = parameters_[kGainParameter];
    toneState_[0] = 0.0f;
    toneState_[1] = 0.0f;
}

void Processor::setParameter(int index, float value) noexcept {
    if (index < 0 || index >= kParameterCount) return;
    parameters_[index] = std::clamp(value, kParameters[index].minValue, kParameters[index].maxValue);
}

float Processor::parameter(int index) const noexcept {
    if (index < 0 || index >= kParameterCount) return 0.0f;
    return parameters_[index];
}

void Processor::process(float *const *channels, int channelCount, int frameCount) noexcept {
    if (channels == nullptr || channelCount <= 0 || frameCount <= 0) return;

    const float gain = parameters_[kGainParameter];
    const float tone = parameters_[kToneParameter];
    const float mix = parameters_[kMixParameter];
    const float coefficient = 0.01f + tone * 0.9f;
    const int used = channelCount < 2 ? channelCount : 2;

    // TODO: replace this tone + gain placeholder with the original DSP.
    for (int i = 0; i < frameCount; ++i) {
        smoothedGain_ += (gain - smoothedGain_) * kGainSmoothing;
        for (int ch = 0; ch < used; ++ch) {
            float *buffer = channels[ch];
            if (buffer == nullptr) continue;
            toneState_[ch] += (buffer[i] - toneState_[ch]) * coefficient;
            const float wet = toneState_[ch] * smoothedGain_;
            const float dry = buffer[i];
            buffer[i] = dry + (wet - dry) * mix;
        }
    }
}

} // namespace plugout
`;
  }

  /* ----------------------------------------------------------------- CMake */

  function cmakeFor(ctx, targetId) {
    if (NO_BUILD[targetId]) return null;
    const L = [];
    const p = '${PROJECT_NAME}';
    L.push('# CMake project generated by PlugOut 1.0.3');
    L.push('cmake_minimum_required(VERSION 3.20)');
    L.push('project(' + ctx.ident + ' VERSION ' + ctx.version + ' LANGUAGES CXX)');
    L.push('');
    L.push('set(CMAKE_CXX_STANDARD 17)');
    L.push('set(CMAKE_CXX_STANDARD_REQUIRED ON)');
    L.push('set(CMAKE_CXX_EXTENSIONS OFF)');
    L.push('set(CMAKE_POSITION_INDEPENDENT_CODE ON)');
    L.push('');

    const add = (sources, suffix, defs) => {
      L.push('add_library(' + p + ' MODULE ' + sources + ')');
      L.push('target_include_directories(' + p + ' PRIVATE src)');
      if (defs) L.push('target_compile_definitions(' + p + ' PRIVATE ' + defs + ')');
      L.push('set_target_properties(' + p + ' PROPERTIES');
      L.push('    PREFIX ""');
      if (suffix) L.push('    SUFFIX "' + suffix + '"');
      L.push('    CXX_VISIBILITY_PRESET hidden)');
    };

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
    ];

    const addVst3Sources = (target) => {
      L.push('target_compile_definitions(' + target + ' PRIVATE RELEASE=1)');
      L.push('target_sources(' + target + ' PRIVATE');
      for (const source of VST3_SOURCES) L.push('    ${VST3_SDK_DIR}/' + source);
      L.push(')');
      L.push('if(WIN32)');
      L.push('    target_link_libraries(' + target + ' PRIVATE ole32)');
      L.push('endif()');
    };

    const vst3Suffix = (target) => {
      L.push('if(WIN32)');
      L.push('    set_target_properties(' + target + ' PROPERTIES SUFFIX ".vst3")');
      L.push('elseif(APPLE)');
      L.push('    set_target_properties(' + target + ' PROPERTIES SUFFIX "")');
      L.push('endif()');
    };

    if (targetId === 'clap') {
      L.push('set(CLAP_INCLUDE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/clap/include" CACHE PATH "CLAP headers")');
      L.push('# No headers yet? Run: git clone https://github.com/free-audio/clap third_party/clap');
      L.push('');
      add('src/PlugOutCore.cpp src/clap_adapter.cpp', '.clap');
      L.push('target_include_directories(' + p + ' PRIVATE ${CLAP_INCLUDE_DIR})');
      L.push('install(TARGETS ' + p + ' LIBRARY DESTINATION lib/clap)');
    } else if (targetId === 'lv2') {
      L.push('set(LV2_INCLUDE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/lv2/include" CACHE PATH "LV2 headers")');
      L.push('# No headers yet? Run: git clone https://github.com/lv2/lv2 third_party/lv2');
      L.push('# The headers then live in third_party/lv2/include/lv2/. The manifest must name the same binary.');
      L.push('');
      add('src/PlugOutCore.cpp src/lv2_adapter.cpp', '');
      L.push('target_include_directories(' + p + ' PRIVATE ${LV2_INCLUDE_DIR})');
      L.push('set_target_properties(' + p + ' PROPERTIES PREFIX "" OUTPUT_NAME "' + ctx.slug + '" SUFFIX "' + ctx.lv2Suffix + '")');
      L.push('');
      L.push('# Keep the Turtle files next to the shared library.');
      L.push('add_custom_command(TARGET ' + p + ' POST_BUILD');
      L.push('    COMMAND ${CMAKE_COMMAND} -E copy_if_different');
      L.push('            "${CMAKE_CURRENT_SOURCE_DIR}/manifest.ttl"');
      L.push('            "${CMAKE_CURRENT_SOURCE_DIR}/plugin.ttl"');
      L.push('            "$<TARGET_FILE_DIR:' + p + '>")');
      L.push('install(TARGETS ' + p + ' LIBRARY DESTINATION lib/lv2/' + ctx.slug + '.lv2)');
      L.push('install(FILES manifest.ttl plugin.ttl DESTINATION lib/lv2/' + ctx.slug + '.lv2)');
    } else if (targetId === 'ladspa') {
      add('src/PlugOutCore.cpp src/ladspa_adapter.cpp', '');
      L.push('target_include_directories(' + p + ' PRIVATE third_party/ladspa)');
      L.push('install(TARGETS ' + p + ' LIBRARY DESTINATION lib/ladspa)');
      L.push('# vendor ladspa.h into third_party/ladspa/ if your system has none.');
    } else if (targetId === 'dssi') {
      add('src/PlugOutCore.cpp src/ladspa_adapter.cpp src/dssi_adapter.cpp', '');
      L.push('target_include_directories(' + p + ' PRIVATE third_party/ladspa third_party/dssi)');
      L.push('install(TARGETS ' + p + ' LIBRARY DESTINATION lib/dssi)');
      L.push('# dssi.h and ladspa.h must sit in third_party/. DSSI is Linux-first.');
    } else if (targetId === 'au') {
      L.push('if(NOT APPLE)');
      L.push('    message(FATAL_ERROR "Audio Units build on macOS only.")');
      L.push('endif()');
      L.push('');
      add('src/PlugOutCore.cpp src/au_adapter.cpp', '');
      L.push('target_link_libraries(' + p + ' PRIVATE');
      L.push('    "-framework AudioToolbox"');
      L.push('    "-framework AudioUnit"');
      L.push('    "-framework CoreFoundation")');
      L.push('set(BUNDLE_DIR "${CMAKE_BINARY_DIR}/' + ctx.ident + '.component")');
      L.push('set_target_properties(' + p + ' PROPERTIES');
      L.push('    LIBRARY_OUTPUT_DIRECTORY "${BUNDLE_DIR}/Contents/MacOS")');
      L.push('add_custom_command(TARGET ' + p + ' POST_BUILD');
      L.push('    COMMAND ${CMAKE_COMMAND} -E make_directory "${BUNDLE_DIR}/Contents/Resources"');
      L.push('    COMMAND ${CMAKE_COMMAND} -E copy_if_different');
      L.push('            "${CMAKE_CURRENT_SOURCE_DIR}/Resources/Info.plist"');
      L.push('            "${BUNDLE_DIR}/Contents/Resources/Info.plist")');
      L.push('install(TARGETS ' + p + ' LIBRARY DESTINATION "' + ctx.ident + '.component/Contents/MacOS")');
      L.push('install(FILES Resources/Info.plist DESTINATION "' + ctx.ident + '.component/Contents/Resources")');
    } else if (targetId === 'vst3') {
      L.push('set(VST3_SDK_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/vst3sdk" CACHE PATH "VST 3 SDK root")');
      L.push('if(NOT EXISTS "${VST3_SDK_DIR}/pluginterfaces/vst/ivstcomponent.h")');
      L.push('    message(FATAL_ERROR "Set VST3_SDK_DIR to the VST 3 SDK. See PORTING.md.")');
      L.push('endif()');
      L.push('');
      add('src/PlugOutCore.cpp src/vst3_adapter.cpp', '');
      vst3Suffix(p);
      L.push('target_include_directories(' + p + ' PRIVATE ${VST3_SDK_DIR})');
      addVst3Sources(p);
      L.push('if(WIN32)');
      L.push('    install(TARGETS ' + p + ' LIBRARY DESTINATION "lib/vst3/' + ctx.ident + '.vst3/Contents/x86_64-win")');
      L.push('elseif(APPLE)');
      L.push('    install(TARGETS ' + p + ' LIBRARY DESTINATION "lib/vst3/' + ctx.ident + '.vst3/Contents/MacOS")');
      L.push('else()');
      L.push('    install(TARGETS ' + p + ' LIBRARY DESTINATION "lib/vst3/' + ctx.ident + '.vst3/Contents/x86_64-linux")');
      L.push('endif()');
    } else if (targetId === 'vst24') {
      add('src/PlugOutCore.cpp src/vst2_adapter.cpp', '');
      L.push('target_include_directories(' + p + ' PRIVATE third_party/vst2)');
      L.push('if(NOT EXISTS "${CMAKE_CURRENT_SOURCE_DIR}/third_party/vst2/aeffectx.h")');
      L.push('    message(FATAL_ERROR "Place the VST 2.4 SDK header aeffectx.h in third_party/vst2.")');
      L.push('endif()');
      L.push('install(TARGETS ' + p + ' LIBRARY DESTINATION lib/vst)');
    } else if (targetId === 'aax') {
      L.push('set(AAX_SDK_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/aaxsdk" CACHE PATH "AAX SDK root")');
      L.push('if(NOT EXISTS "${AAX_SDK_DIR}")');
      L.push('    message(FATAL_ERROR "Set AAX_SDK_DIR to your licensed AAX SDK.")');
      L.push('endif()');
      L.push('');
      add('src/PlugOutCore.cpp src/aax_adapter.cpp', '');
      L.push('target_include_directories(' + p + ' PRIVATE ${AAX_SDK_DIR}/Interfaces)');
      L.push('install(TARGETS ' + p + ' LIBRARY DESTINATION "' + ctx.ident + '.aaxplugin/Contents/MacOS")');
    } else if (targetId === 'dx' || targetId === 'dxi') {
      L.push('if(NOT WIN32)');
      L.push('    message(FATAL_ERROR "DirectX plug-ins build on Windows only.")');
      L.push('endif()');
      L.push('');
      add('src/PlugOutCore.cpp src/dx_server.cpp', '');
      L.push('if(MSVC)');
      L.push('    set_target_properties(' + p + ' PROPERTIES LINK_FLAGS "/DEF:${CMAKE_CURRENT_SOURCE_DIR}/dx.def")');
      L.push('endif()');
      L.push('install(TARGETS ' + p + ' LIBRARY DESTINATION lib/dx)');
    } else if (targetId === 'source') {
      L.push('set(CLAP_INCLUDE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/clap/include" CACHE PATH "CLAP headers")');
      L.push('set(LV2_INCLUDE_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/lv2/include" CACHE PATH "LV2 headers")');
      L.push('option(PLUGOUT_BUILD_VST3 "Build the VST 3 adapter (needs the SDK)" OFF)');
      L.push('set(VST3_SDK_DIR "${CMAKE_CURRENT_SOURCE_DIR}/third_party/vst3sdk" CACHE PATH "VST 3 SDK root")');
      L.push('');
      L.push('# CLAP');
      L.push('add_library(' + ctx.ident + 'Clap MODULE src/PlugOutCore.cpp src/clap_adapter.cpp)');
      L.push('target_include_directories(' + ctx.ident + 'Clap PRIVATE src ${CLAP_INCLUDE_DIR})');
      L.push('set_target_properties(' + ctx.ident + 'Clap PROPERTIES PREFIX "" SUFFIX ".clap" OUTPUT_NAME "' + ctx.ident + '")');
      L.push('');
      L.push('# LV2');
      L.push('add_library(' + ctx.ident + 'Lv2 MODULE src/PlugOutCore.cpp src/lv2_adapter.cpp)');
      L.push('target_include_directories(' + ctx.ident + 'Lv2 PRIVATE src ${LV2_INCLUDE_DIR})');
      L.push('set_target_properties(' + ctx.ident + 'Lv2 PROPERTIES PREFIX "" SUFFIX "' + ctx.lv2Suffix + '" OUTPUT_NAME "' + ctx.slug + '")');
      L.push('add_custom_command(TARGET ' + ctx.ident + 'Lv2 POST_BUILD');
      L.push('    COMMAND ${CMAKE_COMMAND} -E copy_if_different manifest.ttl plugin.ttl');
      L.push('            "$<TARGET_FILE_DIR:' + ctx.ident + 'Lv2>")');
      L.push('');
      L.push('# LADSPA');
      L.push('add_library(' + ctx.ident + 'Ladspa MODULE src/PlugOutCore.cpp src/ladspa_adapter.cpp)');
      L.push('target_include_directories(' + ctx.ident + 'Ladspa PRIVATE src third_party/ladspa)');
      L.push('set_target_properties(' + ctx.ident + 'Ladspa PROPERTIES PREFIX "" OUTPUT_NAME "' + ctx.slug + '_ladspa")');
      L.push('');
      L.push('if(PLUGOUT_BUILD_VST3)');
      L.push('    add_library(' + ctx.ident + 'Vst3 MODULE src/PlugOutCore.cpp src/vst3_adapter.cpp)');
      L.push('    target_include_directories(' + ctx.ident + 'Vst3 PRIVATE src ${VST3_SDK_DIR})');
      vst3Suffix(ctx.ident + 'Vst3');
      addVst3Sources(ctx.ident + 'Vst3');
      L.push('endif()');
    }
    L.push('');
    return L.join('\n');
  }

  /* -------------------------------------------------------------- porting */

  const BUILD_NOTE = {
    clap: 'Fully self-contained apart from the CLAP headers (MIT). Clone them into third_party/clap, or set CLAP_INCLUDE_DIR.',
    lv2: 'Self-contained apart from the LV2 headers (ISC). The CMake project copies the Turtle files next to the binary.',
    ladspa: 'Self-contained apart from ladspa.h (LGPL). The public header is a single file.',
    dssi: 'A port brief. Build the LADSPA target first: DSSI passes the same handle to a LADSPA descriptor and adds MIDI run_synth.',
    au: 'Builds with the macOS system frameworks only. No extra SDK and no licence form.',
    vst3: 'Builds with the MIT-licensed VST 3 SDK. The kit expects it in third_party/vst3sdk, or set VST3_SDK_DIR. The local helper carries its own copy.',
    vst24: 'Needs a licensed VST 2.4 SDK copy of aeffectx.h. Steinberg retired it; use CLAP or LV2 if you have no licence.',
    aax: 'Needs an Avid developer account, the AAX SDK and an Avid code-signing identity.',
    dx: 'Needs the retired DirectX media SDK headers and a registered CLSID. Windows only.',
    dxi: 'Needs the DirectMusic interfaces and a registered CLSID. Windows only.',
    ara: 'Needs the Celemony ARA SDK. ARA extends a VST 3, AU or AAX plug-in; it is not a stand-alone binary.',
    mas: 'Needs the MOTU MAS SDK. The kit is a port brief, not a build.',
    rtas: 'Retired format. The kit is a port brief. Prefer AAX or CLAP.',
    rewire: 'Retired SDK. The kit is a port brief. Prefer CLAP.',
    re: 'Needs the Reason Studios Rack Extension SDK. The kit is a port brief.',
    source: 'CLAP, LV2 and LADSPA targets build after you clone the open headers. The VST 3 target is optional and off by default.'
  };

  function portingDoc(ctx, targetId) {
    const target = F.byId[targetId];
    const status =
      target.buildMode === 'open'
        ? 'Ready to build (open headers only)'
        : target.buildMode === 'sdk'
        ? 'Scaffold only — vendor SDK required'
        : 'Port brief only — licensed SDK required';

    const lines = [];
    lines.push('# ' + ctx.pluginName + ' — PlugOut port kit');
    lines.push('');
    lines.push('Target: **' + target.name + '**  ');
    lines.push('Entry point: `' + target.entry + '`  ');
    lines.push('Licence: ' + target.licence + '  ');
    lines.push('SDK: ' + target.sdk + '  ');
    lines.push('Status: **' + status + '**');
    lines.push('');
    lines.push('## Where it came from');
    lines.push('');
    lines.push('- File: `' + ctx.sourceName + '`');
    lines.push('- Container: ' + ctx.report.container);
    lines.push('- Machine: ' + (ctx.report.arch.join(', ') || 'unknown') + (ctx.report.bits ? ' / ' + ctx.report.bits + '-bit' : ''));
    lines.push('- Detected format: ' + (ctx.report.formatName || 'unknown') + ' (' + ctx.report.confidence + ')');
    lines.push('- Evidence: ' + ctx.report.reason);
    lines.push('- Inspector: `ANALYSIS.txt` holds the whole static report.');
    lines.push('');
    lines.push('## Build');
    lines.push('');
    lines.push(BUILD_NOTE[targetId] || '');
    lines.push('');
    if (NO_BUILD[targetId]) {
      lines.push('This kit does not contain a CMake project. The format needs a vendor SDK');
      lines.push('that PlugOut cannot distribute. Read `docs/' + targetId.toUpperCase() + '-PORT.md`.');
    } else {
      lines.push('```');
      lines.push('cmake -S . -B build');
      lines.push('cmake --build build');
      lines.push('```');
      lines.push('');
      lines.push('Install rules are in `CMakeLists.txt`. Check the destination for your host.');
    }
    lines.push('');
    lines.push('## What is real');
    lines.push('');
    lines.push('- The entry-point symbol and the ABI call shapes for this target.');
    lines.push('- The parameter table in `src/PlugOutCore.h`, with the recovered range of every control.');
    lines.push('- The build description for the target, including bundle and install paths.');
    lines.push('');
    lines.push('## What you must finish');
    lines.push('');
    lines.push('1. Replace the placeholder tone/gain DSP in `src/PlugOutCore.cpp` with the real behaviour.');
    lines.push('2. Map every parameter to the target\'s parameter API (the core already stores them).');
    lines.push('3. Implement state save and restore, so the host recalls your settings.');
    lines.push('4. Add your licence, publisher name and a support URL.');
    lines.push('5. Test in at least two hosts before you ship.');
    lines.push('');
    if (target.buildMode !== 'open') {
      lines.push('## Licence warning');
      lines.push('');
      lines.push(target.name + ' needs ' + target.sdk + '. PlugOut cannot ship it and does not');
      lines.push('grant you a licence. Check the terms before you publish a binary.');
      lines.push('');
    }
    lines.push('Generated by PlugOut 1.0.3 on ' + new Date().toISOString().slice(0, 10) + '.');
    return lines.join('\n');
  }

  function parameterMap(ctx) {
    const rows = ['id,name,unit,min,max,default,origin'];
    for (const p of ctx.params) {
      rows.push([p.id, '"' + p.name + '"', '"' + p.unit + '"', p.min, p.max, p.def, p.role].join(','));
    }
    return rows.join('\n') + '\n';
  }

  /* ------------------------------------------------------------- assembly */

  function buildKit(report, targetId, options) {
    const opts = options || {};
    const ctx = makeCtx(report, targetId, opts);
    const target = F.byId[targetId];
    const files = [];

    files.push({ path: 'src/PlugOutCore.h', text: coreHeader(ctx) });
    files.push({ path: 'src/PlugOutCore.cpp', text: coreSource(ctx) });
    files.push({ path: '.gitignore', text: 'build/\n*.zip\n*.o\n*.dSYM/\n.DS_Store\n' });
    files.push({ path: 'PORTING.md', text: portingDoc(ctx, targetId) });
    files.push({
      path: 'plugout.json',
      text: JSON.stringify(
        {
          generator: 'PlugOut 1.0.3',
          generated: new Date().toISOString(),
          source: {
            file: report.name,
            format: report.formatName || null,
            confidence: report.confidence,
            evidence: report.reason,
            container: report.container,
            arch: report.arch,
            bits: report.bits,
            sha256: report.sha256
          },
          target: { id: target.id, name: target.name, entry: target.entry, licence: target.licence },
          plugin: {
            name: ctx.pluginName,
            vendor: ctx.vendor,
            version: ctx.version,
            bundleId: ctx.bundleId,
            parameters: ctx.params
          }
        },
        null,
        2
      ) + '\n'
    });

    if (targetId === 'source') {
      files.push(...A.clap(ctx));
      files.push(...A.lv2(ctx));
      files.push(...A.ladspa(ctx));
      files.push(...A.vst3(ctx));
      const cm = cmakeFor(ctx, 'source');
      if (cm && opts.build !== false) files.push({ path: 'CMakeLists.txt', text: cm });
      files.push({
        path: 'docs/OPEN-SOURCE.md',
        text: `# Open source port kit

This kit is the decompile target: a neutral core plus adapters for the open
plug-in standards.

- \`src/PlugOutCore.*\` — the DSP core and the recovered parameter table.
- \`src/clap_adapter.cpp\` — exports \`clap_entry\`.
- \`src/lv2_adapter.cpp\` + \`manifest.ttl\` + \`plugin.ttl\` — LV2 bundle.
- \`src/ladspa_adapter.cpp\` — exports \`ladspa_descriptor\`.
- \`src/vst3_adapter.cpp\` — optional VST 3 factory, off by default.

Clone the open headers next to the sources:

    git clone https://github.com/free-audio/clap third_party/clap
    git clone https://github.com/lv2/lv2 third_party/lv2

Then build:

    cmake -S . -B build
    cmake --build build

## Recovering the DSP

PlugOut reads containers and metadata; it does not decompile machine code.
Use a disassembler on the original binary, keep \`ANALYSIS.txt\` beside you, and
rebuild the signal path in \`Processor::process\`. The adapters and the parameter
table are already done, so the remaining work is the sound.
`
      });
    } else if (BRIEF[targetId] && A.brief) {
      files.push(...A.brief(targetId));
      const cm = cmakeFor(ctx, targetId);
      if (cm && opts.build !== false) files.push({ path: 'CMakeLists.txt', text: cm });
    } else if (typeof A[targetId] === 'function') {
      files.push(...A[targetId](ctx));
      const cm = cmakeFor(ctx, targetId);
      if (cm && opts.build !== false) files.push({ path: 'CMakeLists.txt', text: cm });
    }

    if (opts.params !== false) {
      files.push({ path: 'docs/PARAMETERS.csv', text: parameterMap(ctx) });
    }

    let analysis = null;
    if (opts.analysis !== false) {
      analysis = I.analysisText(
        report,
        [
          'KIT',
          '  Target ............ ' + target.name,
          '  Entry point ....... ' + target.entry,
          '  Licence ........... ' + target.licence,
          '  Port status ....... ' + target.status,
          '  Files ............. ' + (files.length + 1),
          '  Plugin name ....... ' + ctx.pluginName,
          '  Bundle ID ......... ' + ctx.bundleId
        ].join('\n')
      );
      files.push({ path: 'ANALYSIS.txt', text: analysis });
    }

    files.sort((a, b) => a.path.localeCompare(b.path));
    const totalBytes = files.reduce((n, f) => n + (typeof f.text === 'string' ? f.text.length : 0), 0);
    const zipName = 'PlugOut-' + ctx.ident + '-' + (targetId === 'source' ? 'source' : targetId) + '.zip';

    return {
      files: files,
      ctx: ctx,
      target: target,
      analysis: analysis,
      zipName: zipName,
      totalBytes: totalBytes,
      notes: [
        (report.formatName || 'Unknown format') + ' → ' + target.name,
        files.length + ' files',
        target.buildMode === 'open' ? 'open build' : target.buildMode === 'sdk' ? 'SDK required' : 'brief only'
      ]
    };
  }

  window.PlugOutGenerate = { buildKit: buildKit, identOf: identOf, snakeOf: snakeOf };
})();
