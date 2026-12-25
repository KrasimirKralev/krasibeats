#pragma once

#include <juce_core/juce_core.h>
#include <map>
#include <vector>

namespace kb
{

// The engine's copy of EFFECT_PARAMS (core/src/model/effects.ts): same names, ranges and
// defaults. Keep the two in step; every value from song.json is clamped into these ranges.
struct ParamSpec
{
    const char* name;
    double min, max, def;
};

inline const std::vector<ParamSpec>* findEffectParams (const juce::String& type)
{
    static const std::map<juce::String, std::vector<ParamSpec>> table {
        { "gate",       { { "threshold", -80, 0, -50 }, { "attack", 0.1, 50, 1 }, { "release", 5, 1000, 120 } } },
        { "eq",         { { "lowFreq", 20, 500, 100 },     { "lowGain", -18, 18, 0 },
                          { "mid1Freq", 100, 4000, 500 },  { "mid1Gain", -18, 18, 0 }, { "mid1Q", 0.3, 8, 1 },
                          { "mid2Freq", 500, 10000, 2500 }, { "mid2Gain", -18, 18, 0 }, { "mid2Q", 0.3, 8, 1 },
                          { "highFreq", 2000, 18000, 8000 }, { "highGain", -18, 18, 0 } } },
        { "compressor", { { "threshold", -60, 0, -18 }, { "ratio", 1, 20, 4 }, { "attack", 0.3, 200, 10 },
                          { "release", 10, 1000, 120 }, { "output", -12, 24, 0 } } },
        { "delay",      { { "time", 10, 2000, 375 }, { "feedback", 0, 95, 30 }, { "mix", 0, 100, 25 } } },
        { "reverb",     { { "size", 0, 100, 60 }, { "damping", 0, 100, 50 }, { "width", 0, 100, 100 },
                          { "mix", 0, 100, 30 } } },
        { "limiter",    { { "ceiling", -12, 0, -1 }, { "release", 1, 500, 60 } } },
    };

    auto it = table.find (type);
    return it != table.end() ? &it->second : nullptr;
}

// Every param of the effect type: the song's value clamped into range, or the default.
using EffectValues = std::map<juce::String, double>;

inline EffectValues resolveEffectParams (const juce::String& type, const juce::var& params)
{
    EffectValues out;

    if (auto* specs = findEffectParams (type))
    {
        for (auto& spec : *specs)
        {
            const auto& v = params[juce::Identifier (spec.name)];
            const bool numeric = v.isDouble() || v.isInt() || v.isInt64();
            const double value = numeric && std::isfinite ((double) v) ? (double) v : spec.def;
            out[spec.name] = juce::jlimit (spec.min, spec.max, value);
        }
    }

    return out;
}

} // namespace kb
