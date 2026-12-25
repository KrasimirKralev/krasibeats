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

// Where OUT L / OUT R go. Pure, so the self-tests can check it without a sound server.
struct OutputChoice
{
    bool keepAsIs = false;   // following the default sink, and it is unknown: change nothing
    juce::StringArray ports; // empty: connect nothing; else two (a one-port device doubled)
    juce::String summary;    // for the log, on change
};

// With a match: the physical playback ports whose names contain it, as --input-match picks
// capture ports. Nothing matching connects nothing: falling back to the default sink would move
// the click from headphones to room speakers. Without a match: the default sink's ports.
inline OutputChoice chooseOutputs (const std::vector<PlaybackPort>& playback, const juce::String& ourPrefix,
                                   const juce::String& outputMatch, const juce::String& defaultSink)
{
    OutputChoice c;
    juce::StringArray found;

    for (auto& p : playback)
    {
        if (p.name.startsWith (ourPrefix))
            continue;

        if (outputMatch.isNotEmpty() ? (p.physical && p.name.containsIgnoreCase (outputMatch))
                                     : (defaultSink.isNotEmpty() && p.name.contains (defaultSink + ":playback_")))
            found.add (p.name);
    }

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

} // namespace kb
