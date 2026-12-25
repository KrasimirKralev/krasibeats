#include "Effects.h"
#include "GatePlugin.h"
#include "LimiterPlugin.h"

namespace kb
{

namespace
{
    double valueOf (const EffectValues& values, const char* name)
    {
        auto it = values.find (name);
        return it != values.end() ? it->second : 0.0;
    }

    // Sets the parameter (clipped to its own range) only when the value differs.
    int setParam (te::AutomatableParameter* p, double value)
    {
        if (p == nullptr)
            return 0;

        const auto target = p->getValueRange().clipValue ((float) value);

        if (p->getCurrentBaseValue() == target)
            return 0;

        p->setParameter (target, juce::sendNotification);
        return 1;
    }

    int setParam (te::ParameterWithStateValue& p, double value)
    {
        return setParam (p.parameter.get(), value);
    }

    int applyEq (te::EqualiserPlugin& eq, const EffectValues& v)
    {
        // The shelves keep Tracktion's Q of 0.5; the mid bands clip at Tracktion's Q range (0.1..4).
        return setParam (eq.loFreq.get(), valueOf (v, "lowFreq"))
             + setParam (eq.loGain.get(), valueOf (v, "lowGain"))
             + setParam (eq.midFreq1.get(), valueOf (v, "mid1Freq"))
             + setParam (eq.midGain1.get(), valueOf (v, "mid1Gain"))
             + setParam (eq.midQ1.get(), valueOf (v, "mid1Q"))
             + setParam (eq.midFreq2.get(), valueOf (v, "mid2Freq"))
             + setParam (eq.midGain2.get(), valueOf (v, "mid2Gain"))
             + setParam (eq.midQ2.get(), valueOf (v, "mid2Q"))
             + setParam (eq.hiFreq.get(), valueOf (v, "highFreq"))
             + setParam (eq.hiGain.get(), valueOf (v, "highGain"));
    }

    int applyCompressor (te::CompressorPlugin& c, const EffectValues& v)
    {
        // Tracktion keeps the threshold as a gain (floor -40 dB) and the ratio as 1/ratio (<= 0.95).
        const auto ratio = std::max (1.0, valueOf (v, "ratio"));
        return setParam (c.thresholdGain, juce::Decibels::decibelsToGain (valueOf (v, "threshold")))
             + setParam (c.ratio, 1.0 / ratio)
             + setParam (c.attackMs, valueOf (v, "attack"))
             + setParam (c.releaseMs, valueOf (v, "release"))
             + setParam (c.outputDb, valueOf (v, "output"));
    }

    int applyDelay (te::DelayPlugin& d, const EffectValues& v)
    {
        int changed = 0;
        // Never below 10 ms: the delay line length divides the read position (0 would crash).
        const int timeMs = std::max (10, juce::roundToInt (valueOf (v, "time")));

        if (d.lengthMs.get() != timeMs)
        {
            d.lengthMs = timeMs;
            ++changed;
        }

        // Feedback in %, as a gain in dB; Tracktion treats its -30 dB floor as off.
        const auto feedback = valueOf (v, "feedback") / 100.0;
        const auto feedbackDb = feedback > 0.0 ? 20.0 * std::log10 (feedback) : -100.0;
        changed += setParam (d.feedbackDb.get(), std::max ((double) te::DelayPlugin::getMinDelayFeedbackDb(), feedbackDb));
        changed += setParam (d.mixProportion.get(), valueOf (v, "mix") / 100.0);
        return changed;
    }

    int applyReverb (te::ReverbPlugin& r, const EffectValues& v)
    {
        // juce::Reverb scales wet by 3 and dry by 2: these give wet = mix and dry = 1 - mix.
        const auto mix = valueOf (v, "mix") / 100.0;
        return setParam (r.roomSizeParam.get(), valueOf (v, "size") / 100.0)
             + setParam (r.dampParam.get(), valueOf (v, "damping") / 100.0)
             + setParam (r.widthParam.get(), valueOf (v, "width") / 100.0)
             + setParam (r.wetParam.get(), mix / 3.0)
             + setParam (r.dryParam.get(), (1.0 - mix) / 2.0)
             + setParam (r.modeParam.get(), 0.0);
    }
}

juce::String pluginTypeForEffect (const juce::String& effectType)
{
    if (effectType == "gate")        return GatePlugin::xmlTypeName;
    if (effectType == "eq")          return te::EqualiserPlugin::xmlTypeName;
    if (effectType == "compressor")  return te::CompressorPlugin::xmlTypeName;
    if (effectType == "delay")       return te::DelayPlugin::xmlTypeName;
    if (effectType == "reverb")      return te::ReverbPlugin::xmlTypeName;
    if (effectType == "limiter")     return LimiterPlugin::xmlTypeName;
    return {};
}

int applyEffectParams (te::Plugin& plugin, const juce::String& effectType, const EffectValues& values)
{
    if (effectType == "gate")
        if (auto* g = dynamic_cast<GatePlugin*> (&plugin))
            return setParam (g->threshold, valueOf (values, "threshold"))
                 + setParam (g->attack, valueOf (values, "attack"))
                 + setParam (g->release, valueOf (values, "release"));

    if (effectType == "limiter")
        if (auto* l = dynamic_cast<LimiterPlugin*> (&plugin))
            return setParam (l->ceiling, valueOf (values, "ceiling"))
                 + setParam (l->release, valueOf (values, "release"));

    if (auto* eq = dynamic_cast<te::EqualiserPlugin*> (&plugin))
        return applyEq (*eq, values);

    if (auto* c = dynamic_cast<te::CompressorPlugin*> (&plugin))
        return applyCompressor (*c, values);

    if (auto* d = dynamic_cast<te::DelayPlugin*> (&plugin))
        return applyDelay (*d, values);

    if (auto* r = dynamic_cast<te::ReverbPlugin*> (&plugin))
        return applyReverb (*r, values);

    return 0;
}

} // namespace kb
