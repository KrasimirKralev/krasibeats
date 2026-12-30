// Shared self-test helpers: throwaway files, a song builder and the engine on the virtual driver.
#pragma once

#include "../EngineApp.h"
#include "../Json.h"
#include "../VirtualDriver.h"
#include <iostream>

namespace kb::test
{

constexpr double sr = 48000.0;

inline juce::File testRoot()
{
    static auto root = []
    {
        auto dir = juce::File::getSpecialLocation (juce::File::userHomeDirectory)
                       .getChildFile (".cache/kb-selftest")
                       .getChildFile (juce::String (juce::Time::currentTimeMillis()));
        dir.createDirectory();
        return dir;
    }();
    return root;
}

inline juce::File writeBuffer (const juce::String& name, const juce::AudioBuffer<float>& b, double rate = sr)
{
    auto f = testRoot().getChildFile (name);
    f.deleteFile();
    juce::WavAudioFormat wav;
    std::unique_ptr<juce::OutputStream> out = std::make_unique<juce::FileOutputStream> (f);
    auto writer = wav.createWriterFor (out, juce::AudioFormatWriterOptions{}.withSampleRate (rate)
                                              .withNumChannels (b.getNumChannels()).withBitsPerSample (32));
    writer->writeFromAudioSampleBuffer (b, 0, b.getNumSamples());
    return f;
}

inline juce::File writeTone (const juce::String& name, double seconds, double hz, float amp)
{
    juce::AudioBuffer<float> b (1, (int) (sr * seconds));

    for (int i = 0; i < b.getNumSamples(); ++i)
        b.setSample (0, i, amp * (float) std::sin (juce::MathConstants<double>::twoPi * hz * i / sr));

    return writeBuffer (name, b);
}

inline juce::AudioBuffer<float> readWav (const juce::File& f, double* rateOut = nullptr, int* bitsOut = nullptr)
{
    juce::AudioFormatManager fm;
    fm.registerBasicFormats();
    std::unique_ptr<juce::AudioFormatReader> r (fm.createReaderFor (f));

    if (r == nullptr)
        return {};

    juce::AudioBuffer<float> b ((int) r->numChannels, (int) r->lengthInSamples);
    r->read (&b, 0, (int) r->lengthInSamples, 0, true, true);

    if (rateOut != nullptr)
        *rateOut = r->sampleRate;

    if (bitsOut != nullptr)
        *bitsOut = (int) r->bitsPerSample;

    return b;
}

inline float rms (const juce::AudioBuffer<float>& b, double from, double len, double rate = sr)
{
    auto start = (int) (from * rate);
    auto num = std::min ((int) (len * rate), b.getNumSamples() - start);
    return num > 0 ? b.getRMSLevel (0, start, num) : 0.0f;
}

// Largest absolute sample over every channel in [from, from + len) seconds.
inline float peak (const juce::AudioBuffer<float>& b, double from, double len, double rate = sr)
{
    auto start = juce::jlimit (0, b.getNumSamples(), (int) (from * rate));
    auto num = std::min ((int) (len * rate), b.getNumSamples() - start);
    float p = 0.0f;

    for (int ch = 0; ch < b.getNumChannels() && num > 0; ++ch)
        p = std::max (p, b.getMagnitude (ch, start, num));

    return p;
}

inline float toDb (float gain)
{
    return juce::Decibels::gainToDecibels (gain, -200.0f);
}

// First sample index at or after `from` seconds whose magnitude (any channel) reaches `threshold`.
inline int onset (const juce::AudioBuffer<float>& b, float threshold, double from = 0.0, double rate = sr)
{
    for (int i = (int) (from * rate); i < b.getNumSamples(); ++i)
        for (int ch = 0; ch < b.getNumChannels(); ++ch)
            if (std::abs (b.getSample (ch, i)) >= threshold)
                return i;

    return -1;
}

inline juce::var args (std::initializer_list<std::pair<const char*, juce::var>> items)
{
    auto o = json::object();

    for (auto& [k, v] : items)
        json::set (o, k, v);

    return o;
}

// Changes one param of an effect made by SongBuilder::effect.
inline void setEffectParam (juce::var& effect, const char* name, double value)
{
    if (auto* params = effect["params"].getDynamicObject())
        params->setProperty (name, value);
}

// Builds song.json the way the core does (docs/song-format.md), in a few lines per test.
struct SongBuilder
{
    juce::var song = json::object();
    juce::Array<juce::var> tracks;
    juce::var sessionTracks = json::object();
    juce::var loop = json::object();
    juce::Array<juce::var> reverbEffects, masterEffects;
    double reverbVolume = 0.0, masterVolume = 0.0;
    int nextId = 1;

    SongBuilder()
    {
        json::set (song, "format", "krasibeats-song");
        json::set (song, "version", 1);
        json::set (song, "id", "s1");
        json::set (song, "name", "Self Test");
        json::set (song, "tempo", 120.0);
        json::set (song, "timeSig", json::pair (4, 4));
        json::set (song, "sampleRate", sr);
        json::set (loop, "on", false);
        json::set (loop, "start", 0.0);
        json::set (loop, "end", 16.0);
    }

    juce::var& track (const juce::String& id, const juce::String& input = "in1", bool armed = false)
    {
        auto t = json::object();
        json::set (t, "id", id);
        json::set (t, "name", id.toUpperCase());
        json::set (t, "kind", input == "midi" ? "drums" : "audio");
        json::set (t, "color", "blue");
        json::set (t, "volume", 0.0);
        json::set (t, "pan", 0.0);
        json::set (t, "reverbSend", -60.0);
        json::set (t, "effects", juce::Array<juce::var>());
        json::set (t, "clips", juce::Array<juce::var>());
        tracks.add (t);
        auto s = json::object();
        json::set (s, "input", input);
        json::set (s, "armed", armed);
        json::set (s, "monitor", false);
        json::set (s, "mute", false);
        json::set (s, "solo", false);
        json::set (sessionTracks, juce::Identifier (id), s);
        return tracks.getReference (tracks.size() - 1);
    }

    void audioClip (juce::var& t, const juce::String& id, double start, double length,
                    const juce::File& file, double offset = 0.0)
    {
        auto take = json::object();
        json::set (take, "id", id + "-t1");
        json::set (take, "file", file.getRelativePathFrom (testRoot()));
        json::set (take, "offset", offset);
        auto c = json::object();
        json::set (c, "id", id);
        json::set (c, "kind", "audio");
        json::set (c, "name", id);
        json::set (c, "start", start);
        json::set (c, "length", length);
        json::set (c, "gain", 0.0);
        json::set (c, "fadeIn", 0.0);
        json::set (c, "fadeOut", 0.0);
        json::set (c, "takes", juce::Array<juce::var> { take });
        json::set (c, "activeTake", 0);
        t["clips"].getArray()->add (c);
    }

    // A drum clip; notes are { beat from the clip start, drum id, velocity }.
    juce::var& drumClip (juce::var& t, const juce::String& id, double start, double length,
                         std::initializer_list<std::tuple<double, const char*, int>> notes)
    {
        juce::Array<juce::var> list;

        for (auto& [beat, drum, velocity] : notes)
        {
            auto n = json::object();
            json::set (n, "id", id + "-n" + juce::String (list.size()));
            json::set (n, "beat", beat);
            json::set (n, "drum", juce::String (drum));
            json::set (n, "velocity", velocity);
            list.add (n);
        }

        auto c = json::object();
        json::set (c, "id", id);
        json::set (c, "kind", "drums");
        json::set (c, "name", id);
        json::set (c, "start", start);
        json::set (c, "length", length);
        json::set (c, "notes", list);
        t["clips"].getArray()->add (c);
        return t["clips"].getArray()->getReference (t["clips"].size() - 1);
    }

    // Appends an effect to a track's chain (or to reverbEffects / masterEffects) and returns it.
    juce::var& effect (juce::Array<juce::var>& chain, const juce::String& type,
                       std::initializer_list<std::pair<const char*, double>> params = {}, bool on = true)
    {
        auto e = json::object();
        json::set (e, "id", "fx" + juce::String (nextId++));
        json::set (e, "type", type);
        json::set (e, "on", on);
        auto p = json::object();

        for (auto& [k, v] : params)
            json::set (p, k, v);

        json::set (e, "params", p);
        chain.add (e);
        return chain.getReference (chain.size() - 1);
    }

    juce::var& effect (juce::var& t, const juce::String& type,
                       std::initializer_list<std::pair<const char*, double>> params = {}, bool on = true)
    {
        return effect (*t["effects"].getArray(), type, params, on);
    }

    juce::var build (int countInBars = 0)
    {
        json::set (song, "tracks", tracks);
        auto reverb = json::object();
        json::set (reverb, "volume", reverbVolume);
        json::set (reverb, "effects", reverbEffects);
        json::set (song, "reverb", reverb);
        auto master = json::object();
        json::set (master, "volume", masterVolume);
        json::set (master, "effects", masterEffects);
        json::set (song, "master", master);
        json::set (song, "markers", juce::Array<juce::var>());
        auto session = json::object();
        json::set (session, "loop", loop);
        json::set (session, "click", false);
        json::set (session, "countInBars", countInBars);
        json::set (session, "tracks", sessionTracks);
        json::set (song, "session", session);
        return juce::JSON::parse (json::stringify (song)); // deep copy
    }
};

struct TestEngine
{
    std::unique_ptr<EngineApp> app;
    std::vector<juce::var> events, replies;
    std::vector<juce::var> certain; // the events that a client hears of however far it lags behind
    int nextId = 1;

    explicit TestEngine (bool realtime = false, juce::File socket = {}, int loopback = 0,
                         std::function<void (Options&)> tweak = {})
    {
        Options o;
        o.driver = "virtual";
        o.manual = ! realtime;
        o.virtualLoopback = loopback;
        o.socket = socket;
        o.configDir = testRoot().getChildFile ("config");

        if (tweak)
            tweak (o);

        app = std::make_unique<EngineApp> (o);
        juce::String error;

        if (! app->start (error))
            std::cerr << "engine start failed: " << error << std::endl;

        app->onEvent = [this] (const juce::var& e, bool mayDrop)
        {
            events.push_back (e);

            if (! mayDrop)
                certain.push_back (e);
        };
        app->onReply = [this] (const juce::var& r) { replies.push_back (r); };
    }

    juce::var request (const juce::String& type, juce::var args = {})
    {
        if (! args.isObject())
            args = json::object();

        json::set (args, "id", nextId++);
        json::set (args, "type", type);
        return app->handleRequest (args);
    }

    juce::var setSong (const juce::var& song)
    {
        auto args = json::object();
        json::set (args, "song", song);
        json::set (args, "songDir", testRoot().getFullPathName());
        return request ("song.set", args);
    }

    VirtualDriver& driver() { return static_cast<VirtualDriver&> (app->getDriver()); }

    juce::AudioBuffer<float> process (double seconds)
    {
        auto out = driver().processManual ((int) (seconds * sr));
        pump();
        return out;
    }

    // Renders [from, to) beats to a WAV through the render request and reads it back.
    juce::AudioBuffer<float> render (const juce::String& name, double from, double to, double rate = sr,
                                     double* rateOut = nullptr, int* bitsOut = nullptr, bool asFloat = false)
    {
        auto file = testRoot().getChildFile ("exports/" + name + ".wav");
        replies.clear();
        auto r = request ("render", args ({ { "from", from }, { "to", to }, { "file", file.getFullPathName() },
                                            { "sampleRate", rate }, { "float", asFloat } }));

        if (! r.isVoid())
            return {};

        for (int i = 0; i < 1000 && replies.empty(); ++i)
            pump (10);

        if (replies.empty() || ! (bool) replies.back()["ok"])
            return {};

        return readWav (file, rateOut, bitsOut);
    }

    static void pump (int ms = 20)
    {
        juce::MessageManager::getInstance()->runDispatchLoopUntil (ms);
    }

    // Realtime mode: let the virtual sound card run for this long.
    static void wait (double seconds)
    {
        auto end = juce::Time::getMillisecondCounterHiRes() + seconds * 1000.0;

        while (juce::Time::getMillisecondCounterHiRes() < end)
            juce::MessageManager::getInstance()->runDispatchLoopUntil (5);
    }

    std::vector<juce::var> eventsNamed (const juce::String& name) const
    {
        std::vector<juce::var> out;

        for (auto& e : events)
            if (json::str (e, "event") == name)
                out.push_back (e);

        return out;
    }
};

} // namespace kb::test
