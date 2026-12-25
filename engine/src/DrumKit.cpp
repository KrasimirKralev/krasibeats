#include "DrumKit.h"
#include <algorithm>

namespace kb
{

namespace
{
    // DRUM_NOTES (core/src/model/types.ts): the note each drum id plays.
    const std::pair<const char*, int> drumNotes[] = {
        { "kick", 36 }, { "snare", 38 }, { "hatClosed", 42 }, { "hatOpen", 46 }, { "tomHigh", 48 },
        { "tomMid", 45 }, { "tomFloor", 43 }, { "crash", 49 }, { "ride", 51 },
    };

    // Incoming GM notes and the drum they hit (GM_TO_DRUM in core/src/model/drum-ops.ts).
    const char* drumIdForNote (int note)
    {
        switch (note)
        {
            case 35: case 36:                   return "kick";
            case 37: case 38: case 40:          return "snare";
            case 42: case 44:                   return "hatClosed";
            case 46:                            return "hatOpen";
            case 48: case 50:                   return "tomHigh";
            case 45: case 47:                   return "tomMid";
            case 41: case 43:                   return "tomFloor";
            case 49: case 52: case 55: case 57: return "crash";
            case 51: case 53: case 59:          return "ride";
            default:                            return nullptr;
        }
    }

    double number (const juce::var& v, const char* name, double fallback = 0.0)
    {
        const auto& x = v[juce::Identifier (name)];
        return (x.isDouble() || x.isInt() || x.isInt64()) && std::isfinite ((double) x) ? (double) x : fallback;
    }
}

int drumNoteFor (const juce::String& drumId)
{
    for (auto& [id, note] : drumNotes)
        if (drumId == id)
            return note;

    return -1;
}

DrumKit DrumKit::load (const juce::File& dir, juce::String& error)
{
    DrumKit kit;
    error.clear();
    const auto json = dir.getChildFile ("kit.json");

    if (! json.existsAsFile())
    {
        error = "no kit.json in " + dir.getFullPathName();
        return {};
    }

    const auto parsed = juce::JSON::parse (json.loadFileAsString());

    if (! parsed["drums"].isArray() || parsed["drums"].size() == 0)
    {
        error = "kit.json has no drums: " + json.getFullPathName();
        return {};
    }

    for (const auto& d : *parsed["drums"].getArray())
    {
        KitDrum drum;
        drum.id = d["id"].toString();
        drum.note = drumNoteFor (drum.id);
        drum.gainDb = (float) juce::jlimit (-48.0, 48.0, number (d, "gainDb"));
        drum.pan = (float) juce::jlimit (-1.0, 1.0, number (d, "pan"));

        if (drum.note < 0)
        {
            error = "kit.json: unknown drum '" + drum.id + "'";
            return {};
        }

        if (auto* layers = d["layers"].getArray())
        {
            for (const auto& l : *layers)
            {
                const auto name = l["file"].toString();
                const auto file = dir.getChildFile (name);

                if (name.isEmpty() || name.containsAnyOf ("/\\") || ! file.existsAsFile())
                {
                    error = "kit sample missing: " + file.getFullPathName();
                    return {};
                }

                drum.layers.push_back ({ file, juce::jlimit (0.0, 1.0, number (l, "min")),
                                         juce::jlimit (0.0, 1.0, number (l, "max", 1.0)),
                                         std::max (0.0, number (l, "start")), std::max (0.0, number (l, "length")) });
            }
        }

        if (drum.layers.empty())
        {
            error = "kit.json: drum '" + drum.id + "' has no samples";
            return {};
        }

        std::sort (drum.layers.begin(), drum.layers.end(), [] (auto& a, auto& b) { return a.min < b.min; });
        kit.drums.push_back (std::move (drum));
    }

    kit.dir = dir;
    return kit;
}

int DrumKit::drumForNote (int note) const
{
    if (auto* id = drumIdForNote (note))
        for (size_t i = 0; i < drums.size(); ++i)
            if (drums[i].id == id)
                return (int) i;

    return -1;
}

int DrumKit::layerFor (int drum, int velocity) const
{
    if (drum < 0 || drum >= (int) drums.size() || drums[(size_t) drum].layers.empty())
        return -1;

    const auto v = juce::jlimit (1, 127, velocity) / 127.0;
    const auto& layers = drums[(size_t) drum].layers;
    int chosen = 0;

    for (size_t i = 0; i < layers.size(); ++i)
        if (v >= layers[i].min)
            chosen = (int) i;

    return chosen;
}

juce::File resolveKitDir (const juce::Array<juce::File>& candidates, juce::StringArray& log)
{
    for (auto& dir : candidates)
    {
        if (dir == juce::File())
            continue;

        juce::String error;

        if (! DrumKit::load (dir, error).drums.empty())
            return dir;

        log.add ("drum kit not usable at " + dir.getFullPathName() + ": " + error);
    }

    log.add ("no drum kit found: drum tracks stay silent");
    return {};
}

juce::File sourceKitDir()
{
   #ifdef KB_SOURCE_KIT_DIR
    return juce::File (KB_SOURCE_KIT_DIR);
   #else
    return {};
   #endif
}

//==============================================================================
const char* DrumKitPlugin::xmlTypeName = "kbdrumkit";

DrumKitPlugin::DrumKitPlugin (te::PluginCreationInfo info) : te::SamplerPlugin (info)
{
    drumOfNote.fill (-1);
}

DrumKitPlugin::~DrumKitPlugin()
{
    notifyListenersOfDeletion();
}

bool DrumKitPlugin::setKit (const DrumKit& kit, juce::String& error)
{
    constexpr int maxSounds = 64; // SamplerPlugin's limit
    int nextNote = 0;
    voices.clear();

    for (size_t d = 0; d < kit.drums.size(); ++d)
    {
        const auto& drum = kit.drums[d];
        Voices v;
        // The two hi-hat sounds are one cymbal: either one stops the other.
        v.chokeGroup = drum.id.startsWith ("hat") ? -2 : (int) d;

        for (auto& layer : drum.layers)
        {
            if (nextNote >= maxSounds)
            {
                error = "the kit has more than " + juce::String (maxSounds) + " samples";
                return false;
            }

            // Length 0 would read past the end of a trimmed file, so it is always explicit.
            error = addSound (layer.file.getFullPathName(), drum.id + " " + juce::String (v.notes.size() + 1),
                              layer.start, layer.length, drum.gainDb);

            if (error.isNotEmpty())
                return false;

            const int index = getNumSounds() - 1;
            setSoundParams (index, nextNote, nextNote, nextNote);
            setSoundGains (index, drum.gainDb, drum.pan);
            setSoundOpenEnded (index, false);
            v.notes.push_back (nextNote++);
            v.mins.push_back (layer.min);
        }

        voices.push_back (std::move (v));
    }

    for (int note = 0; note < 128; ++note)
        drumOfNote[(size_t) note] = kit.drumForNote (note);

    flushPendingUpdates(); // loads every sample now, not on a later message loop turn

    // Room for a busy block so the audio thread never grows the array.
    for (int i = 0; i < 512; ++i)
        scratch.addMidiMessage (juce::MidiMessage::noteOff (10, 0), 0.0, {});

    scratch.clear();
    return true;
}

void DrumKitPlugin::applyToBuffer (const te::PluginRenderContext& fc)
{
    auto* midi = fc.bufferForMidiMessages;

    if (midi == nullptr || voices.empty())
    {
        te::SamplerPlugin::applyToBuffer (fc);
        return;
    }

    scratch.clear();

    // Stop or jump: fade every voice out instead of the sampler's hard cut.
    if (midi->isAllNotesOff)
        for (auto& v : voices)
            for (auto note : v.notes)
                scratch.addMidiMessage (juce::MidiMessage::noteOff (10, note), 0.0, {});

    for (auto& m : *midi)
    {
        if (! m.isNoteOn())
            continue;

        const int drum = drumOfNote[(size_t) m.getNoteNumber()];

        if (drum < 0 || voices[(size_t) drum].notes.empty())
            continue;

        const auto& v = voices[(size_t) drum];
        const auto t = m.getTimeStamp();

        for (auto& other : voices)
            if (other.chokeGroup == v.chokeGroup)
                for (auto note : other.notes)
                    scratch.addMidiMessage (juce::MidiMessage::noteOff (10, note), t, m.mpeSourceID);

        const auto velocity = m.getVelocity() / 127.0;
        size_t layer = 0;

        for (size_t i = 0; i < v.mins.size(); ++i)
            if (velocity >= v.mins[i])
                layer = i;

        scratch.addMidiMessage (juce::MidiMessage::noteOn (10, v.notes[layer], m.getVelocity()), t, m.mpeSourceID);
    }

    auto ctx = fc;
    ctx.bufferForMidiMessages = &scratch;
    te::SamplerPlugin::applyToBuffer (ctx);
}

} // namespace kb
