#pragma once

#include <tracktion_engine/tracktion_engine.h>

namespace kb
{

namespace te = tracktion;

// Noise gate on juce::dsp::NoiseGate: threshold dB, attack and release in ms (effects.ts "gate").
class GatePlugin : public te::Plugin
{
public:
    explicit GatePlugin (te::PluginCreationInfo);
    ~GatePlugin() override;

    static const char* getPluginName() { return "KrasiBeats Noise Gate"; }
    static const char* xmlTypeName;

    juce::String getName() const override              { return "Noise Gate"; }
    juce::String getPluginType() override              { return xmlTypeName; }
    juce::String getShortName (int) override           { return "Gate"; }
    juce::String getSelectableDescription() override   { return getName(); }
    int getNumOutputChannelsGivenInputs (int n) override { return juce::jmin (n, 2); }
    BusLayout getBusses() const override               { return BusLayout::singleStereoInOut(); }

    void initialise (const te::PluginInitialisationInfo&) override;
    void deinitialise() override {}
    void reset() override;
    void applyToBuffer (const te::PluginRenderContext&) override;
    void restorePluginStateFromValueTree (const juce::ValueTree&) override;

    te::ParameterWithStateValue threshold, attack, release;

private:
    juce::dsp::NoiseGate<float> gate;
    float appliedThreshold = 1.0e9f, appliedAttack = -1.0f, appliedRelease = -1.0f;

    void updateGate();

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (GatePlugin)
};

} // namespace kb
