#pragma once

#include <tracktion_engine/tracktion_engine.h>

namespace kb
{

namespace te = tracktion;

// Brickwall limiter with a true ceiling: output samples never exceed `ceiling` dB. A short
// lookahead (reported as latency) lets the gain come down before a peak arrives, so it
// never has to clip. No makeup gain (unlike juce::dsp::Limiter).
class LimiterPlugin : public te::Plugin
{
public:
    explicit LimiterPlugin (te::PluginCreationInfo);
    ~LimiterPlugin() override;

    static const char* getPluginName() { return "KrasiBeats Limiter"; }
    static const char* xmlTypeName;
    static constexpr double lookaheadSeconds = 0.0015;

    juce::String getName() const override              { return "Limiter"; }
    juce::String getPluginType() override              { return xmlTypeName; }
    juce::String getShortName (int) override           { return "Limit"; }
    juce::String getSelectableDescription() override   { return getName(); }
    int getNumOutputChannelsGivenInputs (int n) override { return juce::jmin (n, 2); }
    BusLayout getBusses() const override               { return BusLayout::singleStereoInOut(); }
    double getLatencySeconds() override
    {
        return latencySamples > 0 ? latencySamples / sampleRate : lookaheadSeconds;
    }

    void initialise (const te::PluginInitialisationInfo&) override;
    void deinitialise() override {}
    void reset() override;
    void applyToBuffer (const te::PluginRenderContext&) override;
    void restorePluginStateFromValueTree (const juce::ValueTree&) override;

    te::ParameterWithStateValue ceiling, release;

protected:
    void valueTreePropertyChanged (juce::ValueTree&, const juce::Identifier&) override;

private:
    // Set when the plugin comes back from bypass: its lookahead still holds audio from before
    // the bypass, which must not play. The audio thread clears the state.
    std::atomic<bool> resetPending { false };

    int latencySamples = 0;  // D: audio delay; the gain window spans D + 1 samples
    std::vector<float> delayLine[2];
    std::vector<float> required;   // per-sample gain the ceiling needs, last D + 1 samples
    std::vector<double> smoothed;  // release-smoothed window minimum, last D + 1 samples
    int pos = 0;
    double smoothedSum = 0.0, lastSmoothed = 1.0;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (LimiterPlugin)
};

} // namespace kb
