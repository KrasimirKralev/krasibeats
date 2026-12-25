#pragma once

#include <tracktion_engine/tracktion_engine.h>
#include <array>
#include <vector>

namespace kb
{

namespace te = tracktion;

struct KitLayer
{
    juce::File file;
    double min = 0.0, max = 1.0;    // velocity / 127 range this layer plays
    double start = 0.0, length = 0.0; // seconds into the file
};

struct KitDrum
{
    juce::String id;   // DrumId (docs/song-format.md): kick, snare, hatClosed, ...
    int note = 0;
    float gainDb = 0.0f, pan = 0.0f;
    std::vector<KitLayer> layers; // sorted by min
};

// The built-in kit, as described by <dir>/kit.json.
struct DrumKit
{
    juce::File dir;
    std::vector<KitDrum> drums;

    // An empty kit and a message when the dir has no usable kit.json or a sample is missing.
    static DrumKit load (const juce::File& dir, juce::String& error);

    // Index into drums for a MIDI note (DRUM_NOTES and the other GM notes of each drum), or -1.
    int drumForNote (int note) const;
    // The velocity layer that plays a hit, or -1 when the drum has no layers.
    int layerFor (int drum, int velocity) const;
};

// The MIDI note a song DrumId plays (DRUM_NOTES in core/src/model/types.ts), or -1.
int drumNoteFor (const juce::String& drumId);

// The first dir that holds a loadable kit. Every dir it skips is logged with the reason.
juce::File resolveKitDir (const juce::Array<juce::File>& candidates, juce::StringArray& log);

// engine/assets/kit in the source tree this binary was built from.
juce::File sourceKitDir();

// Tracktion's sampler playing the kit: each velocity layer is its own sound on a private note,
// and incoming drum notes are turned into exactly one of them. A hit rings to the end of its
// sample (note-offs are ignored); a new hit on the same drum, or on the other hi-hat, fades
// the previous one out.
class DrumKitPlugin : public te::SamplerPlugin
{
public:
    explicit DrumKitPlugin (te::PluginCreationInfo);
    ~DrumKitPlugin() override;

    static const char* getPluginName() { return "KrasiBeats Drum Kit"; }
    static const char* xmlTypeName;

    juce::String getName() const override              { return "Drum Kit"; }
    juce::String getPluginType() override              { return xmlTypeName; }
    juce::String getShortName (int) override           { return "Drums"; }
    juce::String getSelectableDescription() override   { return getName(); }

    // Message thread, once, before the plugin joins a track: loads every sample.
    bool setKit (const DrumKit&, juce::String& error);

    void applyToBuffer (const te::PluginRenderContext&) override;

private:
    struct Voices
    {
        std::vector<int> notes;      // private note per layer
        std::vector<double> mins;    // layer velocity floors
        int chokeGroup = -1;
    };

    std::array<int, 128> drumOfNote {};
    std::vector<Voices> voices;
    te::MidiMessageArray scratch;

    JUCE_DECLARE_NON_COPYABLE_WITH_LEAK_DETECTOR (DrumKitPlugin)
};

} // namespace kb
