#include "LimiterPlugin.h"

namespace kb
{

const char* LimiterPlugin::xmlTypeName = "kblimiter";

LimiterPlugin::LimiterPlugin (te::PluginCreationInfo info) : te::Plugin (info)
{
    ceiling = { *this, "ceiling", "ceiling", "Ceiling", -1.0f, { -12.0f, 0.0f } };
    release = { *this, "release", "release", "Release", 60.0f, { 1.0f, 500.0f } };
}

LimiterPlugin::~LimiterPlugin()
{
    notifyListenersOfDeletion();
    ceiling.reset();
    release.reset();
}

void LimiterPlugin::initialise (const te::PluginInitialisationInfo& info)
{
    latencySamples = juce::jmax (1, juce::roundToInt (lookaheadSeconds * info.sampleRate));
    const auto window = (size_t) latencySamples + 1;

    for (auto& d : delayLine)
        d.assign (window, 0.0f);

    required.assign (window, 1.0f);
    smoothed.assign (window, 1.0);
    reset();
}

void LimiterPlugin::reset()
{
    for (auto& d : delayLine)
        std::fill (d.begin(), d.end(), 0.0f);

    std::fill (required.begin(), required.end(), 1.0f);
    std::fill (smoothed.begin(), smoothed.end(), 1.0);
    smoothedSum = (double) smoothed.size();
    lastSmoothed = 1.0;
    pos = 0;
}

// Per sample: g = gain the ceiling needs; h = min of g over the window [n - D, n]; r follows h
// down at once and up with the release time (so r <= h); the applied gain is the mean of r over
// the window. Every r in that window is <= g[n - D], so x[n - D] * gain stays under the ceiling.
void LimiterPlugin::applyToBuffer (const te::PluginRenderContext& fc)
{
    if (fc.destBuffer == nullptr || required.empty())
        return;

    if (resetPending.exchange (false))
        reset();

    const int numChannels = juce::jmin (2, fc.destBuffer->getNumChannels());
    const auto window = (int) required.size();
    const float limit = juce::Decibels::decibelsToGain (ceiling.getCurrentValue());
    const double releaseCoef = 1.0 - std::exp (-1.0 / (juce::jmax (1.0f, release.getCurrentValue()) * 0.001 * sampleRate));
    float* data[2] = { nullptr, nullptr };

    for (int ch = 0; ch < numChannels; ++ch)
        data[ch] = fc.destBuffer->getWritePointer (ch, fc.bufferStartSample);

    for (int i = 0; i < fc.bufferNumSamples; ++i)
    {
        float in = 0.0f;

        for (int ch = 0; ch < numChannels; ++ch)
        {
            in = std::max (in, std::abs (data[ch][i]));
            delayLine[ch][(size_t) pos] = data[ch][i];
        }

        required[(size_t) pos] = in > limit ? limit / in : 1.0f;
        float h = 1.0f;

        for (auto g : required)
            h = std::min (h, g);

        const double r = h < lastSmoothed ? (double) h : lastSmoothed + ((double) h - lastSmoothed) * releaseCoef;
        lastSmoothed = r;
        smoothedSum += r - smoothed[(size_t) pos];
        smoothed[(size_t) pos] = r;
        const auto gain = (float) (smoothedSum / window);
        const auto oldest = (size_t) ((pos + 1) % window);

        for (int ch = 0; ch < numChannels; ++ch)
            data[ch][i] = juce::jlimit (-limit, limit, delayLine[ch][oldest] * gain);

        if (++pos == window)
        {
            pos = 0;
            smoothedSum = 0.0; // re-add once per window so rounding never drifts

            for (auto s : smoothed)
                smoothedSum += s;
        }
    }
}

void LimiterPlugin::valueTreePropertyChanged (juce::ValueTree& v, const juce::Identifier& id)
{
    // Either way round: while bypassed the plugin is not called, so the flag waits for its
    // first block back.
    if (id == te::IDs::enabled && v == state)
        resetPending = true;

    te::Plugin::valueTreePropertyChanged (v, id);
}

void LimiterPlugin::restorePluginStateFromValueTree (const juce::ValueTree& v)
{
    ceiling.setFromValueTree (v);
    release.setFromValueTree (v);
}

} // namespace kb
