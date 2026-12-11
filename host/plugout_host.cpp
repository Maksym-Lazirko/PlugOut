// PlugOut Session Host — a small native "test DAW" engine.
// Loads one CLAP, LV2, LADSPA or VST 3 plug-in, runs an audio session, and prints one
// JSON result line. It is a separate process so a plug-in crash cannot take
// down the PlugOut backend or the browser.

#include <algorithm>
#include <chrono>
#include <cmath>
#include <cstdint>
#include <cstdio>
#include <cstdlib>
#include <cstring>
#include <string>
#include <vector>

#include <clap/clap.h>
#include <ladspa.h>
#include <lv2/core/lv2.h>

#define INIT_CLASS_IID
#include "pluginterfaces/base/ipluginbase.h"
#include "pluginterfaces/vst/ivstcomponent.h"
#include "pluginterfaces/vst/ivstaudioprocessor.h"
#include "pluginterfaces/vst/vsttypes.h"
#include "pluginterfaces/vst/vstspeaker.h"
#undef INIT_CLASS_IID

#ifdef _WIN32
#define WIN32_LEAN_AND_MEAN
#include <windows.h>
#else
#include <dlfcn.h>
#endif

namespace {

constexpr double kPi = 3.14159265358979323846;

struct Options {
    std::string plugin;
    std::string format;
    int rate = 48000;
    int block = 512;
    double seconds = 5.0;
    int instances = 1;
    std::string ports;
    std::string render;
    bool staticControls = false;
};

struct Metrics {
    double peak = 0.0;
    double sumsq = 0.0;
    uint64_t count = 0;
    uint64_t nan = 0;
    uint64_t inf = 0;
    uint64_t wild = 0;
    uint64_t subnormal = 0;
};

struct Result {
    bool ok = false;
    std::string error;
    std::string pluginName;
    uint64_t blocks = 0;
    double ms = 0.0;
    double cpu = 0.0;
    std::vector<float> envelope;
    std::vector<std::string> notes;
    Metrics metrics;
};

/* --------------------------------------------------------------- helpers */

std::string escapeJson(const std::string &text) {
    std::string out;
    out.reserve(text.size() + 8);
    for (unsigned char c : text) {
        switch (c) {
        case '"': out += "\\\""; break;
        case '\\': out += "\\\\"; break;
        case '\n': out += "\\n"; break;
        case '\r': out += "\\r"; break;
        case '\t': out += "\\t"; break;
        default:
            if (c < 0x20) {
                char buf[8];
                std::snprintf(buf, sizeof(buf), "\\u%04x", c);
                out += buf;
            } else {
                out += static_cast<char>(c);
            }
        }
    }
    return out;
}

double dbFromAmplitude(double amplitude) {
    if (!(amplitude > 0.0)) return -120.0;
    return 20.0 * std::log10(amplitude);
}

double parseNumber(const std::string &text, double fallback) {
    try {
        size_t used = 0;
        double value = std::stod(text, &used);
        return used ? value : fallback;
    } catch (...) {
        return fallback;
    }
}

std::vector<std::string> split(const std::string &text, char sep) {
    std::vector<std::string> parts;
    std::string part;
    for (char c : text) {
        if (c == sep) {
            parts.push_back(part);
            part.clear();
        } else {
            part += c;
        }
    }
    parts.push_back(part);
    return parts;
}

FILE *gRenderFile = nullptr;

void writeRender(const float *left, const float *right, uint32_t frames) {
    if (gRenderFile == nullptr) return;
    for (uint32_t i = 0; i < frames; ++i) {
        const float l = left ? left[i] : 0.0f;
        const float r = right ? right[i] : l;
        const float pair[2] = {l, r};
        std::fwrite(pair, sizeof(float), 2, gRenderFile);
    }
}

void fillInput(float *left, float *right, uint32_t frames, int64_t startFrame, double rate) {
    static const double notes[4] = {220.0, 277.18, 329.63, 440.0};
    for (uint32_t i = 0; i < frames; ++i) {
        const double t = static_cast<double>(startFrame + i) / rate;
        const int note = static_cast<int>(t * 2.0) & 3;
        const double f = notes[note];
        double l = 0.18 * std::sin(2.0 * kPi * f * t) + 0.02 * std::sin(2.0 * kPi * 37.0 * t);
        double r = 0.18 * std::sin(2.0 * kPi * f * 1.5 * t) + 0.02 * std::sin(2.0 * kPi * 41.0 * t);
        if (std::fmod(t, 2.0) < 0.0012) {
            l += 0.3;
            r -= 0.3;
        }
        left[i] = static_cast<float>(l);
        right[i] = static_cast<float>(r);
    }
}

void scanSamples(const float *samples, uint32_t frames, Metrics &m) {
    for (uint32_t i = 0; i < frames; ++i) {
        const float value = samples[i];
        if (std::isnan(value)) {
            ++m.nan;
            continue;
        }
        if (std::isinf(value)) {
            ++m.inf;
            continue;
        }
        const double a = std::fabs(static_cast<double>(value));
        if (a > m.peak) m.peak = a;
        if (a > 16.0) ++m.wild;
        if (a > 0.0 && a < 1e-30) ++m.subnormal;
        m.sumsq += a * a;
        ++m.count;
    }
}

void addEnvelope(const float *left, const float *right, uint32_t frames, int64_t frame,
                 int64_t totalFrames, std::vector<float> &envelope) {
    if (envelope.empty() || totalFrames <= 0) return;
    const size_t bins = envelope.size();
    const size_t bin = static_cast<size_t>((static_cast<double>(frame) / totalFrames) * bins);
    if (bin >= bins) return;
    float peak = 0.0f;
    for (uint32_t i = 0; i < frames; ++i) {
        peak = std::max(peak, std::fabs(left[i]));
        peak = std::max(peak, std::fabs(right[i]));
    }
    envelope[bin] = std::max(envelope[bin], peak);
}

/* ------------------------------------------------------------ dynamic lib */

#ifdef _WIN32

std::wstring widen(const std::string &text) {
    if (text.empty()) return std::wstring();
    const int size = MultiByteToWideChar(CP_UTF8, 0, text.c_str(), -1, nullptr, 0);
    std::wstring wide(size > 0 ? size - 1 : 0, L'\0');
    if (size > 1) MultiByteToWideChar(CP_UTF8, 0, text.c_str(), -1, &wide[0], size);
    return wide;
}

using LibHandle = HMODULE;

LibHandle openLibrary(const std::string &path) { return LoadLibraryW(widen(path).c_str()); }
void *librarySymbol(LibHandle lib, const char *name) { return reinterpret_cast<void *>(GetProcAddress(lib, name)); }
void closeLibrary(LibHandle lib) { FreeLibrary(lib); }
std::string libraryError() { return "Windows error " + std::to_string(GetLastError()); }

#else

using LibHandle = void *;

LibHandle openLibrary(const std::string &path) { return dlopen(path.c_str(), RTLD_NOW | RTLD_LOCAL); }
void *librarySymbol(LibHandle lib, const char *name) { return dlsym(lib, name); }
void closeLibrary(LibHandle lib) { dlclose(lib); }
std::string libraryError() {
    const char *error = dlerror();
    return error ? error : "unknown dynamic loader error";
}

#endif

/* ------------------------------------------------------------------- CLAP */

const void *clapHostGetExtension(const clap_host_t *, const char *) { return nullptr; }
void clapHostRequestRestart(const clap_host_t *) {}
void clapHostRequestProcess(const clap_host_t *) {}
void clapHostRequestCallback(const clap_host_t *) {}

uint32_t emptyEventsSize(const clap_input_events_t *) { return 0; }
const clap_event_header_t *emptyEventsGet(const clap_input_events_t *, uint32_t) { return nullptr; }
bool emptyEventsPush(const clap_output_events_t *, const clap_event_header_t *) { return false; }

struct ClapPortBuffers {
    std::vector<std::vector<float>> storage;
    std::vector<float *> channels;
    clap_audio_buffer_t buffer{};
};

ClapPortBuffers makeClapBuffers(uint32_t ports, const std::vector<uint32_t> &channels, uint32_t frames) {
    ClapPortBuffers out;
    out.storage.resize(ports);
    out.channels.assign(static_cast<size_t>(ports) * 2, nullptr);
    for (uint32_t p = 0; p < ports; ++p) {
        const uint32_t count = std::min<uint32_t>(std::max<uint32_t>(channels[p], 1), 2);
        out.storage[p].resize(static_cast<size_t>(count) * frames);
        std::fill(out.storage[p].begin(), out.storage[p].end(), 0.0f);
        for (uint32_t c = 0; c < count; ++c) out.channels[p * 2 + c] = out.storage[p].data() + c * frames;
    }
    out.buffer.data32 = out.channels.data();
    out.buffer.data64 = nullptr;
    out.buffer.channel_count = 2;
    out.buffer.latency = 0;
    out.buffer.constant_mask = 0;
    return out;
}

bool runClap(const Options &opts, Result &result) {
    LibHandle lib = openLibrary(opts.plugin);
    if (!lib) {
        result.error = "Cannot load the library: " + libraryError();
        return false;
    }
    auto *entry = static_cast<const clap_plugin_entry_t *>(librarySymbol(lib, "clap_entry"));
    if (!entry) {
        closeLibrary(lib);
        result.error = "The binary has no clap_entry symbol.";
        return false;
    }
    if (!entry->init(opts.plugin.c_str())) {
        closeLibrary(lib);
        result.error = "clap_entry.init() returned false.";
        return false;
    }

    const auto *factory = static_cast<const clap_plugin_factory_t *>(entry->get_factory(CLAP_PLUGIN_FACTORY_ID));
    if (!factory || factory->get_plugin_count(factory) == 0) {
        entry->deinit();
        closeLibrary(lib);
        result.error = "The CLAP factory reports no plug-in.";
        return false;
    }
    const clap_plugin_descriptor_t *descriptor = factory->get_plugin_descriptor(factory, 0);
    if (!descriptor) {
        entry->deinit();
        closeLibrary(lib);
        result.error = "The CLAP factory returned no descriptor.";
        return false;
    }
    result.pluginName = descriptor->name ? descriptor->name : "CLAP plug-in";

    clap_host_t host{};
    clap_version_t version = CLAP_VERSION_INIT;
    host.clap_version = version;
    host.host_data = nullptr;
    host.name = "PlugOut Session Host";
    host.vendor = "PlugOut";
    host.url = "https://plugout.local/";
    host.version = "1.0";
    host.get_extension = &clapHostGetExtension;
    host.request_restart = &clapHostRequestRestart;
    host.request_process = &clapHostRequestProcess;
    host.request_callback = &clapHostRequestCallback;

    const clap_plugin_t *plugin = factory->create_plugin(factory, &host, descriptor->id);
    if (!plugin) {
        entry->deinit();
        closeLibrary(lib);
        result.error = "create_plugin() returned null.";
        return false;
    }
    if (!plugin->init(plugin)) {
        plugin->destroy(plugin);
        entry->deinit();
        closeLibrary(lib);
        result.error = "plugin.init() returned false.";
        return false;
    }

    auto abortPlugin = [&](const std::string &message) {
        plugin->destroy(plugin);
        entry->deinit();
        closeLibrary(lib);
        result.error = message;
        return false;
    };

    const auto *audioPorts = static_cast<const clap_plugin_audio_ports_t *>(
        plugin->get_extension(plugin, CLAP_EXT_AUDIO_PORTS));
    uint32_t inPorts = 1;
    uint32_t outPorts = 1;
    if (audioPorts) {
        inPorts = audioPorts->count(plugin, true);
        outPorts = audioPorts->count(plugin, false);
        result.notes.push_back("CLAP audio ports: " + std::to_string(inPorts) +
                               " in / " + std::to_string(outPorts) + " out.");
        clap_audio_port_info_t info{};
        if (inPorts > 0 && audioPorts->get(plugin, 0, true, &info) && info.channel_count > 2) {
            return abortPlugin("The host tests mono or stereo main ports. This plug-in has an input with " +
                               std::to_string(info.channel_count) + " channels.");
        }
        info = clap_audio_port_info_t{};
        if (outPorts > 0 && audioPorts->get(plugin, 0, false, &info) && info.channel_count > 2) {
            return abortPlugin("The host tests mono or stereo main ports. This plug-in has an output with " +
                               std::to_string(info.channel_count) + " channels.");
        }
    } else {
        result.notes.push_back("No audio-ports extension. The host assumes a stereo main port.");
    }
    if (outPorts == 0) return abortPlugin("The plug-in reports no audio output.");
    if (inPorts > 1 || outPorts > 1) {
        return abortPlugin("The host tests one main port per direction. This plug-in reports " +
                           std::to_string(inPorts) + " in / " + std::to_string(outPorts) + " out.");
    }

    ClapPortBuffers input;
    if (inPorts == 1) input = makeClapBuffers(1, {2}, static_cast<uint32_t>(opts.block));
    ClapPortBuffers output = makeClapBuffers(1, {2}, static_cast<uint32_t>(opts.block));

    if (!plugin->activate(plugin, static_cast<double>(opts.rate), static_cast<uint32_t>(opts.block),
                          static_cast<uint32_t>(opts.block))) {
        plugin->destroy(plugin);
        entry->deinit();
        closeLibrary(lib);
        result.error = "plugin.activate() returned false.";
        return false;
    }
    plugin->start_processing(plugin);

    clap_input_events_t inEvents{};
    inEvents.ctx = nullptr;
    inEvents.size = &emptyEventsSize;
    inEvents.get = &emptyEventsGet;
    clap_output_events_t outEvents{};
    outEvents.ctx = nullptr;
    outEvents.try_push = &emptyEventsPush;

    const int64_t totalBlocks = static_cast<int64_t>(opts.seconds * opts.rate / opts.block);
    result.envelope.assign(48, 0.0f);
    const auto started = std::chrono::steady_clock::now();
    int64_t frame = 0;

    for (int64_t b = 0; b < totalBlocks; ++b) {
        if (inPorts == 1) {
            std::fill(input.storage[0].begin(), input.storage[0].end(), 0.0f);
            fillInput(input.storage[0].data(), input.storage[0].data() + opts.block,
                      static_cast<uint32_t>(opts.block), frame, opts.rate);
        }
        std::fill(output.storage[0].begin(), output.storage[0].end(), 0.0f);

        clap_process_t process{};
        process.steady_time = frame;
        process.frames_count = static_cast<uint32_t>(opts.block);
        process.transport = nullptr;
        process.audio_inputs = inPorts == 1 ? &input.buffer : nullptr;
        process.audio_inputs_count = inPorts == 1 ? 1 : 0;
        process.audio_outputs = &output.buffer;
        process.audio_outputs_count = 1;
        process.in_events = &inEvents;
        process.out_events = &outEvents;

        plugin->process(plugin, &process);

        writeRender(output.storage[0].data(), output.storage[0].data() + opts.block,
                    static_cast<uint32_t>(opts.block));
        scanSamples(output.storage[0].data(), static_cast<uint32_t>(opts.block), result.metrics);
        scanSamples(output.storage[0].data() + opts.block, static_cast<uint32_t>(opts.block), result.metrics);
        addEnvelope(output.storage[0].data(), output.storage[0].data() + opts.block,
                    static_cast<uint32_t>(opts.block), frame, totalBlocks * opts.block, result.envelope);
        frame += opts.block;
        result.blocks++;
    }

    const auto ended = std::chrono::steady_clock::now();
    result.ms = std::chrono::duration<double, std::milli>(ended - started).count();

    result.notes.push_back("CLAP " + std::to_string(entry->clap_version.major) + "." +
                           std::to_string(entry->clap_version.minor));

    plugin->stop_processing(plugin);
    plugin->deactivate(plugin);
    plugin->destroy(plugin);
    entry->deinit();
    closeLibrary(lib);

    result.ok = true;
    return true;
}

/* -------------------------------------------------------------------- VST 3 */

bool runVst3(const Options &opts, Result &result) {
    using namespace Steinberg;
    using namespace Steinberg::Vst;

    LibHandle lib = openLibrary(opts.plugin);
    if (!lib) {
        result.error = "Cannot load the library: " + libraryError();
        return false;
    }

    auto initDll = reinterpret_cast<bool (*)()>(librarySymbol(lib, "InitDll"));
    auto exitDll = reinterpret_cast<bool (*)()>(librarySymbol(lib, "ExitDll"));
    if (initDll && !initDll()) {
        closeLibrary(lib);
        result.error = "InitDll() returned false.";
        return false;
    }

    IPluginFactory *factory = nullptr;
    IComponent *component = nullptr;
    IAudioProcessor *processor = nullptr;
    bool initialized = false;
    bool active = false;
    bool processing = false;

    auto fail = [&](const std::string &message) {
        if (processor != nullptr) {
            if (processing) processor->setProcessing(false);
            processor->release();
            processor = nullptr;
        }
        if (component != nullptr) {
            if (active) component->setActive(false);
            if (initialized) component->terminate();
            component->release();
            component = nullptr;
        }
        if (factory != nullptr) {
            factory->release();
            factory = nullptr;
        }
        if (exitDll) exitDll();
        closeLibrary(lib);
        result.error = message;
        return false;
    };

    auto getFactory = reinterpret_cast<IPluginFactory *(*)()>(librarySymbol(lib, "GetPluginFactory"));
    if (!getFactory) return fail("The binary has no GetPluginFactory symbol.");

    factory = getFactory();
    if (!factory) return fail("GetPluginFactory() returned null.");

    PClassInfo info{};
    bool found = false;
    const int32 classes = factory->countClasses();
    for (int32 i = 0; i < classes; ++i) {
        PClassInfo candidate{};
        if (factory->getClassInfo(i, &candidate) != kResultOk) continue;
        if (std::strcmp(candidate.category, kVstAudioEffectClass) == 0) {
            info = candidate;
            found = true;
            break;
        }
    }
    if (!found) return fail("The VST 3 factory has no audio effect class.");
    result.pluginName = info.name;

    if (factory->createInstance(info.cid, IComponent::iid, reinterpret_cast<void **>(&component)) != kResultOk ||
        component == nullptr) {
        return fail("createInstance() returned no component.");
    }
    factory->release();
    factory = nullptr;

    if (component->initialize(nullptr) != kResultOk) return fail("IComponent::initialize() failed.");
    initialized = true;

    if (component->queryInterface(IAudioProcessor::iid, reinterpret_cast<void **>(&processor)) != kResultOk ||
        processor == nullptr) {
        return fail("The component does not implement IAudioProcessor.");
    }
    if (processor->canProcessSampleSize(kSample32) == kResultFalse) {
        return fail("The host runs 32-bit audio. This plug-in does not accept 32-bit samples.");
    }

    const int32 inputBuses = component->getBusCount(kAudio, kInput);
    const int32 outputBuses = component->getBusCount(kAudio, kOutput);
    if (outputBuses == 0) return fail("The plug-in reports no audio output bus.");
    if (inputBuses > 1 || outputBuses > 1) {
        return fail("The host tests one audio bus per direction. This plug-in reports " +
                    std::to_string(inputBuses) + " in / " + std::to_string(outputBuses) + " out.");
    }

    BusInfo outputInfo{};
    if (component->getBusInfo(kAudio, kOutput, 0, outputInfo) != kResultOk) {
        return fail("getBusInfo() failed for the output bus.");
    }
    if (outputInfo.channelCount < 1 || outputInfo.channelCount > 2) {
        return fail("The host tests mono or stereo outputs. This output has " +
                    std::to_string(outputInfo.channelCount) + " channels.");
    }

    int32 inputChannels = 0;
    if (inputBuses > 0) {
        BusInfo inputInfo{};
        if (component->getBusInfo(kAudio, kInput, 0, inputInfo) != kResultOk) {
            return fail("getBusInfo() failed for the input bus.");
        }
        if (inputInfo.channelCount > 2) {
            return fail("The host tests mono or stereo inputs. This input has " +
                        std::to_string(inputInfo.channelCount) + " channels.");
        }
        inputChannels = inputInfo.channelCount;
    }

    SpeakerArrangement inputArrangement[1] = {inputChannels == 1 ? SpeakerArr::kMono : SpeakerArr::kStereo};
    SpeakerArrangement outputArrangement[1] = {outputInfo.channelCount == 1 ? SpeakerArr::kMono : SpeakerArr::kStereo};
    if (processor->setBusArrangements(inputBuses > 0 ? inputArrangement : nullptr, inputBuses > 0 ? 1 : 0,
                                      outputArrangement, 1) != kResultOk) {
        result.notes.push_back("The plug-in refused the stereo bus layout; the test used its default layout.");
    }

    ProcessSetup setup{};
    setup.processMode = kRealtime;
    setup.symbolicSampleSize = kSample32;
    setup.maxSamplesPerBlock = opts.block;
    setup.sampleRate = static_cast<double>(opts.rate);
    if (processor->setupProcessing(setup) != kResultOk) return fail("setupProcessing() failed.");
    if (component->setActive(true) != kResultOk) return fail("setActive(true) failed.");
    active = true;
    const tresult processingState = processor->setProcessing(true);
    if (processingState != kResultOk && processingState != kNotImplemented) {
        return fail("setProcessing(true) failed.");
    }
    processing = true;

    const int32 outputChannels = outputInfo.channelCount;
    const size_t block = static_cast<size_t>(opts.block);
    std::vector<float> inputStorage(static_cast<size_t>(inputChannels) * block, 0.0f);
    std::vector<float> outputStorage(static_cast<size_t>(outputChannels) * block, 0.0f);
    std::vector<float *> inputPointers(static_cast<size_t>(inputChannels), nullptr);
    std::vector<float *> outputPointers(static_cast<size_t>(outputChannels), nullptr);
    for (int32 ch = 0; ch < inputChannels; ++ch) inputPointers[ch] = inputStorage.data() + ch * block;
    for (int32 ch = 0; ch < outputChannels; ++ch) outputPointers[ch] = outputStorage.data() + ch * block;

    std::vector<float> left(block, 0.0f);
    std::vector<float> right(block, 0.0f);

    AudioBusBuffers inputBus{};
    inputBus.numChannels = inputChannels;
    inputBus.channelBuffers32 = inputChannels > 0 ? inputPointers.data() : nullptr;
    AudioBusBuffers outputBus{};
    outputBus.numChannels = outputChannels;
    outputBus.channelBuffers32 = outputPointers.data();

    const int64_t totalBlocks = static_cast<int64_t>(opts.seconds * opts.rate / opts.block);
    result.envelope.assign(48, 0.0f);
    const auto started = std::chrono::steady_clock::now();
    int64_t frame = 0;

    for (int64_t b = 0; b < totalBlocks; ++b) {
        fillInput(left.data(), right.data(), static_cast<uint32_t>(opts.block), frame, opts.rate);
        for (int32 ch = 0; ch < inputChannels; ++ch) {
            const float *source = ch == 0 ? left.data() : right.data();
            std::copy(source, source + block, inputPointers[ch]);
        }
        std::fill(outputStorage.begin(), outputStorage.end(), 0.0f);

        ProcessData data{};
        data.processMode = kRealtime;
        data.symbolicSampleSize = kSample32;
        data.numSamples = opts.block;
        data.numInputs = inputChannels > 0 ? 1 : 0;
        data.inputs = inputChannels > 0 ? &inputBus : nullptr;
        data.numOutputs = 1;
        data.outputs = &outputBus;

        processor->process(data);

        writeRender(outputPointers[0], outputChannels > 1 ? outputPointers[1] : outputPointers[0],
                    static_cast<uint32_t>(opts.block));
        for (int32 ch = 0; ch < outputChannels; ++ch) {
            scanSamples(outputPointers[ch], static_cast<uint32_t>(opts.block), result.metrics);
        }
        addEnvelope(outputPointers[0], outputChannels > 1 ? outputPointers[1] : outputPointers[0],
                    static_cast<uint32_t>(opts.block), frame, totalBlocks * opts.block, result.envelope);
        frame += opts.block;
        result.blocks++;

        if (result.metrics.nan > 0 || result.metrics.inf > 0) break;
    }

    const auto ended = std::chrono::steady_clock::now();
    result.ms = std::chrono::duration<double, std::milli>(ended - started).count();
    result.notes.push_back("VST 3 audio effect: " + std::to_string(inputChannels) + " in / " +
                           std::to_string(outputChannels) + " out.");
    result.notes.push_back("Latency: " + std::to_string(processor->getLatencySamples()) + " samples.");

    processor->setProcessing(false);
    processing = false;
    component->setActive(false);
    active = false;
    component->terminate();
    initialized = false;
    processor->release();
    processor = nullptr;
    component->release();
    component = nullptr;
    if (exitDll) exitDll();
    closeLibrary(lib);

    result.ok = true;
    return true;
}

/* -------------------------------------------------------------------- LV2 */

struct Lv2PortSpec {
    uint32_t index = 0;
    bool audio = true;
    bool input = true;
    double value = 0.5;
    double min = 0.0;
    double max = 1.0;
    bool bounded = false;
};

std::vector<Lv2PortSpec> parsePorts(const std::string &text) {
    std::vector<Lv2PortSpec> ports;
    if (text.empty()) return ports;
    for (const std::string &item : split(text, ',')) {
        const std::vector<std::string> parts = split(item, ':');
        if (parts.size() < 3) continue;
        Lv2PortSpec port;
        port.index = static_cast<uint32_t>(std::strtoul(parts[0].c_str(), nullptr, 10));
        port.audio = parts[1] == "audio";
        port.input = parts[2] == "in";
        if (parts.size() > 3) port.value = parseNumber(parts[3], 0.5);
        if (parts.size() > 5) {
            port.min = parseNumber(parts[4], 0.0);
            port.max = parseNumber(parts[5], 1.0);
            port.bounded = true;
        }
        ports.push_back(port);
    }
    return ports;
}

bool runLv2(const Options &opts, Result &result) {
    LibHandle lib = openLibrary(opts.plugin);
    if (!lib) {
        result.error = "Cannot load the library: " + libraryError();
        return false;
    }
    auto descriptorFn = reinterpret_cast<const LV2_Descriptor *(*)(uint32_t)>(
        librarySymbol(lib, "lv2_descriptor"));
    if (!descriptorFn) {
        closeLibrary(lib);
        result.error = "The binary has no lv2_descriptor symbol.";
        return false;
    }
    const LV2_Descriptor *descriptor = descriptorFn(0);
    if (!descriptor) {
        closeLibrary(lib);
        result.error = "lv2_descriptor(0) returned null.";
        return false;
    }
    result.pluginName = descriptor->URI ? descriptor->URI : "LV2 plug-in";

    std::vector<Lv2PortSpec> ports = parsePorts(opts.ports);
    if (ports.empty()) {
        closeLibrary(lib);
        result.error = "No LV2 port map. The host needs plugin.ttl or the whole .lv2 folder to connect the ports.";
        return false;
    }

    std::string bundlePath = opts.plugin;
    const size_t slash = bundlePath.find_last_of("/\\");
    bundlePath = slash == std::string::npos ? "." : bundlePath.substr(0, slash);

    const LV2_Feature *features[] = {nullptr};
    LV2_Handle handle = descriptor->instantiate(descriptor, static_cast<double>(opts.rate),
                                                bundlePath.c_str(), features);
    if (!handle) {
        closeLibrary(lib);
        result.error = "LV2 instantiate() returned null.";
        return false;
    }

    std::vector<std::vector<float>> audio(ports.size());
    std::vector<float> controls(ports.size(), 0.0f);
    for (size_t i = 0; i < ports.size(); ++i) {
        if (ports[i].audio) {
            audio[i].assign(static_cast<size_t>(opts.block), 0.0f);
            descriptor->connect_port(handle, ports[i].index, audio[i].data());
        } else {
            controls[i] = static_cast<float>(ports[i].value);
            descriptor->connect_port(handle, ports[i].index, &controls[i]);
        }
    }

    if (descriptor->activate) descriptor->activate(handle);
    result.envelope.assign(48, 0.0f);
    const int64_t totalBlocks = static_cast<int64_t>(opts.seconds * opts.rate / opts.block);
    const auto started = std::chrono::steady_clock::now();
    int64_t frame = 0;
    int controlCount = 0;
    for (const Lv2PortSpec &port : ports) {
        if (!port.audio && port.input) ++controlCount;
    }

    for (int64_t b = 0; b < totalBlocks; ++b) {
        float *left = nullptr;
        float *right = nullptr;
        for (size_t i = 0; i < ports.size(); ++i) {
            if (!ports[i].audio || !ports[i].input) continue;
            std::fill(audio[i].begin(), audio[i].end(), 0.0f);
            if (!left) left = audio[i].data();
            else if (!right) right = audio[i].data();
        }
        if (left && right) {
            fillInput(left, right, static_cast<uint32_t>(opts.block), frame, opts.rate);
        }
        for (size_t i = 0; i < ports.size(); ++i) {
            if (ports[i].audio || !ports[i].input) continue;
            if (!opts.staticControls && ports[i].bounded) {
                const double t = static_cast<double>(frame) / opts.rate;
                const double pos = 0.5 + 0.5 * std::sin(2.0 * kPi * 0.11 * t + static_cast<double>(i));
                controls[i] = static_cast<float>(ports[i].min + (ports[i].max - ports[i].min) * pos);
            }
        }
        descriptor->run(handle, static_cast<uint32_t>(opts.block));

        float *outLeft = nullptr;
        float *outRight = nullptr;
        for (size_t i = 0; i < ports.size(); ++i) {
            if (!ports[i].audio || ports[i].input) continue;
            scanSamples(audio[i].data(), static_cast<uint32_t>(opts.block), result.metrics);
            if (!outLeft) outLeft = audio[i].data();
            else if (!outRight) outRight = audio[i].data();
        }
        if (outLeft && outRight) {
            writeRender(outLeft, outRight, static_cast<uint32_t>(opts.block));
            addEnvelope(outLeft, outRight, static_cast<uint32_t>(opts.block), frame,
                        totalBlocks * opts.block, result.envelope);
        } else if (outLeft) {
            writeRender(outLeft, outLeft, static_cast<uint32_t>(opts.block));
        }
        frame += opts.block;
        result.blocks++;
    }

    const auto ended = std::chrono::steady_clock::now();
    result.ms = std::chrono::duration<double, std::milli>(ended - started).count();
    if (descriptor->deactivate) descriptor->deactivate(handle);
    descriptor->cleanup(handle);
    closeLibrary(lib);

    result.notes.push_back("LV2 ports: " + std::to_string(ports.size()) + " (" +
                           std::to_string(controlCount) + " control input" + (controlCount == 1 ? "" : "s") + ").");
    result.ok = true;
    return true;
}

/* ----------------------------------------------------------------- LADSPA */

bool runLadspa(const Options &opts, Result &result) {
    LibHandle lib = openLibrary(opts.plugin);
    if (!lib) {
        result.error = "Cannot load the library: " + libraryError();
        return false;
    }
    auto descriptorFn = reinterpret_cast<const LADSPA_Descriptor *(*)(unsigned long)>(
        librarySymbol(lib, "ladspa_descriptor"));
    if (!descriptorFn) {
        closeLibrary(lib);
        result.error = "The binary has no ladspa_descriptor symbol.";
        return false;
    }
    const LADSPA_Descriptor *descriptor = descriptorFn(0);
    if (!descriptor) {
        closeLibrary(lib);
        result.error = "ladspa_descriptor(0) returned null.";
        return false;
    }
    result.pluginName = descriptor->Name ? descriptor->Name : "LADSPA plug-in";

    LADSPA_Handle handle = descriptor->instantiate(descriptor, static_cast<unsigned long>(opts.rate));
    if (!handle) {
        closeLibrary(lib);
        result.error = "LADSPA instantiate() returned null.";
        return false;
    }

    const unsigned long portCount = descriptor->PortCount;
    std::vector<std::vector<float>> audio(portCount);
    std::vector<float> controls(portCount, 0.0f);
    std::vector<bool> isAudio(portCount, false);
    std::vector<bool> isInput(portCount, false);
    unsigned long audioIn = 0;
    unsigned long audioOut = 0;
    unsigned long controlCount = 0;

    for (unsigned long i = 0; i < portCount; ++i) {
        const LADSPA_PortDescriptor p = descriptor->PortDescriptors[i];
        isAudio[i] = LADSPA_IS_PORT_AUDIO(p) != 0;
        isInput[i] = LADSPA_IS_PORT_INPUT(p) != 0;
        if (isAudio[i]) {
            audio[i].assign(static_cast<size_t>(opts.block), 0.0f);
            descriptor->connect_port(handle, i, audio[i].data());
            if (isInput[i]) ++audioIn;
            else ++audioOut;
        } else {
            const LADSPA_PortRangeHint &hint = descriptor->PortRangeHints[i];
            if (LADSPA_IS_HINT_BOUNDED_BELOW(hint.HintDescriptor) &&
                LADSPA_IS_HINT_BOUNDED_ABOVE(hint.HintDescriptor)) {
                controls[i] = (hint.LowerBound + hint.UpperBound) * 0.5f;
            }
            if (isInput[i]) ++controlCount;
            descriptor->connect_port(handle, i, &controls[i]);
        }
    }

    if (descriptor->activate) descriptor->activate(handle);
    result.envelope.assign(48, 0.0f);
    const int64_t totalBlocks = static_cast<int64_t>(opts.seconds * opts.rate / opts.block);
    const auto started = std::chrono::steady_clock::now();
    int64_t frame = 0;

    for (int64_t b = 0; b < totalBlocks; ++b) {
        float *left = nullptr;
        float *right = nullptr;
        for (unsigned long i = 0; i < portCount; ++i) {
            if (!isAudio[i] || !isInput[i]) continue;
            std::fill(audio[i].begin(), audio[i].end(), 0.0f);
            if (!left) left = audio[i].data();
            else if (!right) right = audio[i].data();
        }
        if (left && right) fillInput(left, right, static_cast<uint32_t>(opts.block), frame, opts.rate);
        for (unsigned long i = 0; i < portCount; ++i) {
            if (isAudio[i] || !isInput[i]) continue;
            const LADSPA_PortRangeHint &hint = descriptor->PortRangeHints[i];
            if (!opts.staticControls &&
                LADSPA_IS_HINT_BOUNDED_BELOW(hint.HintDescriptor) &&
                LADSPA_IS_HINT_BOUNDED_ABOVE(hint.HintDescriptor)) {
                const double t = static_cast<double>(frame) / opts.rate;
                const double pos = 0.5 + 0.5 * std::sin(2.0 * kPi * 0.11 * t + static_cast<double>(i));
                controls[i] = static_cast<float>(hint.LowerBound + (hint.UpperBound - hint.LowerBound) * pos);
            }
        }
        descriptor->run(handle, static_cast<unsigned long>(opts.block));

        float *outLeft = nullptr;
        float *outRight = nullptr;
        for (unsigned long i = 0; i < portCount; ++i) {
            if (!isAudio[i] || isInput[i]) continue;
            scanSamples(audio[i].data(), static_cast<uint32_t>(opts.block), result.metrics);
            if (!outLeft) outLeft = audio[i].data();
            else if (!outRight) outRight = audio[i].data();
        }
        if (outLeft && outRight) {
            writeRender(outLeft, outRight, static_cast<uint32_t>(opts.block));
            addEnvelope(outLeft, outRight, static_cast<uint32_t>(opts.block), frame,
                        totalBlocks * opts.block, result.envelope);
        } else if (outLeft) {
            writeRender(outLeft, outLeft, static_cast<uint32_t>(opts.block));
        }
        frame += opts.block;
        result.blocks++;
    }

    const auto ended = std::chrono::steady_clock::now();
    result.ms = std::chrono::duration<double, std::milli>(ended - started).count();
    if (descriptor->deactivate) descriptor->deactivate(handle);
    if (descriptor->cleanup) descriptor->cleanup(handle);
    closeLibrary(lib);

    result.notes.push_back("LADSPA ports: " + std::to_string(audioIn) + " audio in / " +
                           std::to_string(audioOut) + " out, " + std::to_string(controlCount) +
                           " control in.");
    result.ok = true;
    return true;
}

/* ------------------------------------------------------------------ main */

void writeResult(const Options &opts, Result &result) {
    const double audioSeconds = result.blocks * static_cast<double>(opts.block) / opts.rate;
    result.cpu = audioSeconds > 0.0 ? (result.ms / 1000.0) / audioSeconds * 100.0 : 0.0;
    const bool stable = result.ok && result.metrics.nan == 0 && result.metrics.inf == 0 && result.metrics.wild == 0;
    const bool silent = result.ok && result.metrics.peak < 1e-6;
    const double peakDb = dbFromAmplitude(result.metrics.peak);
    const double rms = result.metrics.count ? std::sqrt(result.metrics.sumsq / result.metrics.count) : 0.0;

    std::string json = "{";
    json += "\"ok\":" + std::string(result.ok ? "true" : "false");
    json += ",\"stable\":" + std::string(stable ? "true" : "false");
    json += ",\"silent\":" + std::string(silent ? "true" : "false");
    json += ",\"format\":\"" + escapeJson(opts.format) + "\"";
    json += ",\"plugin\":\"" + escapeJson(result.pluginName) + "\"";
    json += ",\"rate\":" + std::to_string(opts.rate);
    json += ",\"block\":" + std::to_string(opts.block);
    json += ",\"seconds\":" + std::to_string(opts.seconds);
    json += ",\"blocks\":" + std::to_string(result.blocks);
    json += ",\"instances\":" + std::to_string(opts.instances);
    json += ",\"peakDbfs\":" + std::to_string(peakDb);
    json += ",\"rmsDbfs\":" + std::to_string(dbFromAmplitude(rms));
    json += ",\"nan\":" + std::to_string(result.metrics.nan);
    json += ",\"inf\":" + std::to_string(result.metrics.inf);
    json += ",\"wild\":" + std::to_string(result.metrics.wild);
    json += ",\"subnormal\":" + std::to_string(result.metrics.subnormal);
    json += ",\"ms\":" + std::to_string(result.ms);
    json += ",\"cpuPercent\":" + std::to_string(result.cpu);
    json += ",\"envelope\":[";
    for (size_t i = 0; i < result.envelope.size(); ++i) {
        if (i) json += ",";
        char buf[32];
        std::snprintf(buf, sizeof(buf), "%.4f", result.envelope[i]);
        json += buf;
    }
    json += "],\"notes\":[";
    for (size_t i = 0; i < result.notes.size(); ++i) {
        if (i) json += ",";
        json += "\"" + escapeJson(result.notes[i]) + "\"";
    }
    json += "]";
    if (!result.ok) json += ",\"error\":\"" + escapeJson(result.error) + "\"";
    json += "}";
    std::printf("%s\n", json.c_str());
    std::fflush(stdout);
}

Options parseArgs(int argc, char **argv) {
    Options opts;
    for (int i = 1; i < argc; ++i) {
        const std::string arg = argv[i];
        const bool hasNext = i + 1 < argc;
        if (arg == "--plugin" && hasNext) opts.plugin = argv[++i];
        else if (arg == "--format" && hasNext) opts.format = argv[++i];
        else if (arg == "--rate" && hasNext) opts.rate = std::atoi(argv[++i]);
        else if (arg == "--block" && hasNext) opts.block = std::atoi(argv[++i]);
        else if (arg == "--seconds" && hasNext) opts.seconds = std::atof(argv[++i]);
        else if (arg == "--instances" && hasNext) opts.instances = std::atoi(argv[++i]);
        else if (arg == "--ports" && hasNext) opts.ports = argv[++i];
        else if (arg == "--render" && hasNext) opts.render = argv[++i];
        else if (arg == "--static") opts.staticControls = true;
    }
    return opts;
}

} // namespace

int main(int argc, char **argv) {
    Options opts = parseArgs(argc, argv);
    if (opts.plugin.empty() || opts.format.empty()) {
        std::printf("{\"ok\":false,\"error\":\"Use --plugin <path> --format clap|lv2|ladspa|vst3.\"}\n");
        return 2;
    }
    if (opts.rate < 8000 || opts.rate > 384000) opts.rate = 48000;
    if (opts.block < 16 || opts.block > 8192) opts.block = 512;
    if (opts.seconds < 0.5 || opts.seconds > 120.0) opts.seconds = 5.0;
    if (opts.instances < 1 || opts.instances > 4) opts.instances = 1;

    if (!opts.render.empty()) {
        gRenderFile = std::fopen(opts.render.c_str(), "wb");
        if (gRenderFile == nullptr) {
            std::printf("{\"ok\":false,\"error\":\"Cannot open the render output file.\"}\n");
            return 2;
        }
    }

    const int runs = opts.instances;
    Result combined;
    combined.envelope.assign(48, 0.0f);

    for (int run = 0; run < runs; ++run) {
        Result one;
        one.envelope.assign(48, 0.0f);
        bool ok = false;
        if (opts.format == "clap") ok = runClap(opts, one);
        else if (opts.format == "lv2") ok = runLv2(opts, one);
        else if (opts.format == "ladspa") ok = runLadspa(opts, one);
        else if (opts.format == "vst3") ok = runVst3(opts, one);
        else {
            one.error = "The test host loads CLAP, LV2, LADSPA and VST 3. " + opts.format +
                        " needs its own SDK and host.";
            ok = false;
        }

        combined.ok = run == 0 ? ok : (combined.ok && ok);
        combined.blocks += one.blocks;
        combined.ms += one.ms;
        combined.metrics.peak = std::max(combined.metrics.peak, one.metrics.peak);
        combined.metrics.sumsq += one.metrics.sumsq;
        combined.metrics.count += one.metrics.count;
        combined.metrics.nan += one.metrics.nan;
        combined.metrics.inf += one.metrics.inf;
        combined.metrics.wild += one.metrics.wild;
        combined.metrics.subnormal += one.metrics.subnormal;
        for (size_t i = 0; i < combined.envelope.size() && i < one.envelope.size(); ++i) {
            combined.envelope[i] = std::max(combined.envelope[i], one.envelope[i]);
        }
        if (!one.pluginName.empty()) combined.pluginName = one.pluginName;
        for (const std::string &note : one.notes) {
            if (std::find(combined.notes.begin(), combined.notes.end(), note) == combined.notes.end()) {
                combined.notes.push_back(note);
            }
        }
        if (!ok) {
            combined.error = one.error;
            break;
        }
    }

    if (gRenderFile != nullptr) {
        std::fclose(gRenderFile);
        gRenderFile = nullptr;
    }
    writeResult(opts, combined);
    return combined.ok ? 0 : 1;
}
