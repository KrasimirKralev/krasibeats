#include "GatePlugin.h"

namespace kb
{

const char* GatePlugin::xmlTypeName = "kbgate";

GatePlugin::GatePlugin (te::PluginCreationInfo info) : te::Plugin (info)
{
    threshold = { *this, "threshold", "threshold", "Threshold", -50.0f, { -80.0f, 0.0f } };
    attack = { *this, "attack", "attack", "Attack", 1.0f, { 0.1f, 50.0f } };
    release = { *this, "release", "release", "Release", 120.0f, { 5.0f, 1000.0f } };

    // Below the threshold the gain falls as (level / threshold)^9: 6 dB under is already -54 dB.
    gate.setRatio (10.0f);
}

GatePlugin::~GatePlugin()
{
    notifyListenersOfDeletion();
    threshold.reset();
    attack.reset();
    release.reset();
}

void GatePlugin::initialise (const te::PluginInitialisationInfo& info)
{
    gate.prepare ({ info.sampleRate, (juce::uint32) juce::jmax (1, info.blockSizeSamples), 2 });
    appliedThreshold = 1.0e9f;
    updateGate();
}

void GatePlugin::reset()
{
    gate.reset();
}

// Audio thread: the gate's coefficients are only touched here, never from the message thread.
void GatePlugin::updateGate()
{
    const auto t = threshold.getCurrentValue(), a = attack.getCurrentValue(), r = release.getCurrentValue();

    if (t != appliedThreshold || a != appliedAttack || r != appliedRelease)
    {
        gate.setThreshold (t);
        gate.setAttack (a);
        gate.setRelease (r);
        appliedThreshold = t;
        appliedAttack = a;
        appliedRelease = r;
    }
}

void GatePlugin::applyToBuffer (const te::PluginRenderContext& fc)
{
    if (fc.destBuffer == nullptr)
        return;

    updateGate();
    const int numChannels = juce::jmin (2, fc.destBuffer->getNumChannels());

    for (int ch = 0; ch < numChannels; ++ch)
    {
        auto* d = fc.destBuffer->getWritePointer (ch, fc.bufferStartSample);

        for (int i = 0; i < fc.bufferNumSamples; ++i)
            d[i] = gate.processSample (ch, d[i]);
    }
}

void GatePlugin::restorePluginStateFromValueTree (const juce::ValueTree& v)
{
    threshold.setFromValueTree (v);
    attack.setFromValueTree (v);
    release.setFromValueTree (v);
}

} // namespace kb
