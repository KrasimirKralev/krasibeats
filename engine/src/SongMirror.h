#pragma once

#include "DrumKit.h"
#include <tracktion_engine/tracktion_engine.h>
#include <map>

namespace kb
{

namespace te = tracktion;

// Makes the Tracktion Edit sound like song.json. The core owns the song; this only follows it.
//
// Signal flow:
//   track:  [drum kit] -> effects -> volume/pan -> reverb send (post-fader) -> meter -> master
//   reverb: aux return -> song.reverb.effects -> song.reverb.volume -> meter -> master
//   master: song.master.volume -> song.master.effects (Tracktion's own master fader stays at 0 dB)
class SongMirror
{
public:
    SongMirror (te::Edit&, const DrumKit&);
    ~SongMirror();

    // Message thread. Returns warnings (missing files, unknown effects) for the log. Applying
    // the same song twice touches nothing: plugins are kept by effect id and only differing
    // values are set.
    juce::StringArray apply (juce::var song, juce::File songDir); // by value: callers pass our own members

    double getTempo() const noexcept { return tempo; }
    int getBeatsPerBar() const noexcept { return beatsPerBar; }
    // Song beats are quarter notes; a Tracktion beat (MIDI note positions) is a 1/denominator note.
    double tracktionBeatsPerQuarter() const noexcept { return beatUnit / 4.0; }
    te::TimePosition beatToTime (double beat) const noexcept;
    double timeToBeat (te::TimePosition) const noexcept;

    te::AudioTrack* findTrack (const juce::String& trackId) const;
    juce::String findTrackId (const te::Track&) const;
    const juce::var& getSong() const noexcept { return song; }
    const juce::File& getSongDir() const noexcept { return songDir; }
    bool isMirrored (const te::Clip&) const;

    // Notes this mirror wrote into its drum clips (anything else in them was recorded).
    static bool isMirroredNote (const te::MidiNote&);
    // A recording merged notes into this track's drum clips: rebuild them on the next apply.
    void forgetDrumClipContents (const juce::String& trackId);

    te::Plugin* findEffectPlugin (const juce::String& effectId) const;
    // Bumped by every change apply() makes to the Edit (tests: an identical song changes nothing).
    int getChangeCount() const noexcept { return changeCount; }

    // Meters, read on the message thread.
    std::vector<std::pair<juce::String, std::array<float, 2>>> takeTrackLevels();
    std::array<float, 2> takeReverbLevels();

private:
    struct Meter
    {
        std::unique_ptr<te::LevelMeasurer::Client> client;
        te::LevelMeasurer* measurer = nullptr;
    };

    struct TrackState
    {
        te::AudioTrack::Ptr track;
        Meter meter;
        te::Plugin::Ptr kit, send;
    };

    struct ClipState
    {
        juce::String trackId;
        juce::File file;
        te::Clip::Ptr clip;
        juce::String notesKey; // drum clips: the notes last written
    };

    struct EffectState
    {
        juce::String type;
        te::Plugin::Ptr plugin;
    };

    using Chain = std::map<juce::String, EffectState>; // by effect id

    TrackState& ensureTrack (const juce::String& id, const juce::String& name);
    void removeTrack (const juce::String& id);
    void applyTrack (const juce::String& id, TrackState&, const juce::var& track, const juce::var& session,
                     juce::StringArray& warnings);
    void applyChain (const juce::String& key, te::PluginList&, const juce::var& effects,
                     std::vector<te::Plugin*>& order, juce::StringArray& warnings);
    void applyReverbBus (const juce::var& bus, juce::StringArray& warnings);
    void applyMaster (const juce::var& master, juce::StringArray& warnings);
    void applyClips (te::AudioTrack&, const juce::String& trackId, const juce::var& track, juce::StringArray& warnings);
    void applyAudioClip (te::AudioTrack&, const juce::String& trackId, const juce::var& clip, juce::StringArray& warnings);
    void applyDrumClip (te::AudioTrack&, const juce::String& trackId, const juce::var& clip, juce::StringArray& warnings);
    void removeClip (const juce::String& clipId);
    void applySession (const juce::var& session);
    te::Plugin::Ptr insertNewPlugin (te::PluginList&, const juce::String& type, int index, juce::StringArray& warnings);
    te::Plugin::Ptr createKitPlugin (juce::StringArray& warnings);
    bool arrange (te::PluginList&, const std::vector<te::Plugin*>& order);
    int setVolume (te::VolumeAndPanPlugin&, double db);
    static void attachMeter (Meter&, te::LevelMeterPlugin*);
    static void detachMeter (Meter&);
    static std::array<float, 2> takeLevels (Meter&);

    te::Edit& edit;
    const DrumKit& kit;
    juce::var song;
    juce::File songDir;
    double tempo = 120.0;
    int beatsPerBar = 4;
    int beatUnit = 4; // the time signature's denominator
    int changeCount = 0;
    std::map<juce::String, TrackState> tracks;
    std::map<juce::String, ClipState> clips;
    std::map<juce::String, Chain> chains; // "track:<id>", "reverb", "master"
    te::AudioTrack::Ptr reverbTrack;
    te::Plugin::Ptr reverbReturn, masterVolume;
    Meter reverbMeter;
};

} // namespace kb
