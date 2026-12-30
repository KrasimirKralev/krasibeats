#pragma once

#include <juce_core/juce_core.h>
#include <vector>

namespace kb
{

struct PlaybackPort
{
    juce::String name;
    bool physical = false;
};

// What --input-match and --output-match mean. A text that ends like a client's name ("Audio:") is
// that whole name, letter for letter, so "Acme Audio:" and "AUDIO:" are other devices. Any other
// text is looked for anywhere, in capitals or not.
inline bool matchesPort (const juce::String& port, const juce::String& match)
{
    return match.endsWithChar (':') ? port.startsWith (match) : port.containsIgnoreCase (match);
}

// The desktop tells the default sink's own name only. A sink that an application made has that
// one's name before it in JACK ("mixer/Both screens:").
inline bool isSinkPort (const juce::String& port, const juce::String& sink)
{
    const auto playback = sink + ":playback_";
    return port.startsWith (playback) || port.contains ("/" + playback);
}

// Where OUT L / OUT R go. Pure, so the self-tests can check it without a sound server.
struct OutputChoice
{
    bool keepAsIs = false;   // following the default sink, and it is unknown: change nothing
    juce::StringArray ports; // empty: connect nothing; else two (a one-port device doubled)
    juce::String summary;    // for the log, on change
};

// With a match: the physical playback ports it means, as --input-match picks capture ports. A
// match that is a whole client name ("Both screens:") may also be a sink made of others, which has
// no physical port. Nothing matching connects nothing: falling back to the default sink would move
// the click from headphones to room speakers. Without a match: the default sink's ports.
inline OutputChoice chooseOutputs (const std::vector<PlaybackPort>& playback, const juce::String& ourPrefix,
                                   const juce::String& outputMatch, const juce::String& defaultSink)
{
    OutputChoice c;
    juce::StringArray found, virtualSink;
    const bool wholeName = outputMatch.endsWithChar (':');

    for (auto& p : playback)
    {
        if (p.name.startsWith (ourPrefix))
            continue;

        if (outputMatch.isEmpty())
        {
            if (defaultSink.isNotEmpty() && isSinkPort (p.name, defaultSink))
                found.add (p.name);
        }
        else if (matchesPort (p.name, outputMatch))
        {
            if (p.physical)
                found.add (p.name);
            else if (wholeName)
                virtualSink.add (p.name);
        }
    }

    if (found.isEmpty())
        found = virtualSink;

    found.sort (true);

    if (! found.isEmpty())
        c.ports = { found[0], found[std::min (1, found.size() - 1)] };

    if (outputMatch.isNotEmpty())
    {
        c.summary = c.ports.isEmpty() ? "outputs: none, no playback device matches \"" + outputMatch + "\""
                                      : "outputs: " + c.ports.joinIntoString (", ") + " (match \"" + outputMatch + "\")";
    }
    else if (c.ports.isEmpty())
    {
        c.keepAsIs = true;
        c.summary = defaultSink.isEmpty() ? juce::String ("outputs: unchanged, the default sink is unknown")
                                          : "outputs: unchanged, the default sink " + defaultSink + " has no playback ports";
    }
    else
    {
        c.summary = "outputs: default sink " + defaultSink;
    }

    return c;
}

// Once the outputs are connected to another device, the server tells our ports' delay. A device
// that is awake has it at once; one that has to wake up first tells it later, and until then the
// number is only a guess of the server's. So what is told at once is trusted after a while, and
// what comes later as soon as it stood still. A device that keeps changing its mind is waited for
// only so long. Times in ms from the connection, so the self-tests need no clock.
class DelaySettling
{
public:
    static constexpr double atOnce = 300.0, still = 500.0, guess = 1500.0, longest = 2500.0;

    // Feed what is reported now. True once it can be used.
    bool add (double ms, int samples)
    {
        if (samples != last)
        {
            last = samples;
            since = ms;
        }

        return ms >= longest || (ms - since >= still && (since > atOnce || ms >= guess));
    }

private:
    int last = -1;
    double since = 0.0;
};

} // namespace kb
