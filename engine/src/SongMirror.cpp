#include "SongMirror.h"
#include "Effects.h"
#include "Json.h"
#include <set>

namespace kb
{

namespace
{
    constexpr double silentDb = -60.0;     // SILENT_DB in core/src/model/types.ts: this and below is silence
    constexpr double maxFaderDb = 6.0;     // api.md: volumes run -60..6 dB
    constexpr double drumNoteBeats = 1.0 / 16.0; // the kit ignores note-offs, so any short length will do
    const juce::Identifier mirroredNoteId ("kbMirrored");

    // Fader position for a song volume in dB: at or below -60 dB is true silence.
    float faderPosition (double db)
    {
        return db <= silentDb ? 0.0f : te::decibelsToVolumeFaderPosition ((float) std::min (db, maxFaderDb));
    }

    int setParam (te::AutomatableParameter* p, float value)
    {
        if (p == nullptr)
            return 0;

        const auto target = p->getValueRange().clipValue (value);

        if (p->getCurrentBaseValue() == target)
            return 0;

        p->setParameter (target, juce::sendNotification);
        return 1;
    }

    bool samePosition (const te::ClipPosition& a, const te::ClipPosition& b)
    {
        constexpr double tolerance = 1.0e-7;
        return std::abs (a.getStart().inSeconds() - b.getStart().inSeconds()) < tolerance
            && std::abs (a.getEnd().inSeconds() - b.getEnd().inSeconds()) < tolerance
            && std::abs (a.getOffset().inSeconds() - b.getOffset().inSeconds()) < tolerance;
    }
}

SongMirror::SongMirror (te::Edit& e, const DrumKit& k) : edit (e), kit (k)
{
    juce::StringArray ignored;
    auto all = te::getAudioTracks (edit);
    reverbTrack = edit.insertNewAudioTrack (te::TrackInsertPoint (nullptr, all.isEmpty() ? nullptr : all.getLast()), nullptr);
    reverbTrack->setName ("Reverb");
    reverbTrack->setSoloIsolate (true); // soloing a track keeps the reverb it sends to
    reverbReturn = insertNewPlugin (reverbTrack->pluginList, te::AuxReturnPlugin::xmlTypeName, 0, ignored);
    attachMeter (reverbMeter, reverbTrack->getLevelMeterPlugin());

    // The song's master volume is our own fader at the head of the master list, so the master
    // effects (the limiter) come after it; Tracktion's master fader runs last and stays at 0 dB.
    masterVolume = insertNewPlugin (edit.getMasterPluginList(), te::VolumeAndPanPlugin::xmlTypeName, 0, ignored);

    if (auto mv = edit.getMasterVolumePlugin())
        mv->setVolumeDb (0.0f);
}

SongMirror::~SongMirror()
{
    for (auto& [id, state] : tracks)
        detachMeter (state.meter);

    detachMeter (reverbMeter);
}

te::TimePosition SongMirror::beatToTime (double beat) const noexcept
{
    return te::TimePosition::fromSeconds (beat * 60.0 / tempo);
}

double SongMirror::timeToBeat (te::TimePosition t) const noexcept
{
    return t.inSeconds() * tempo / 60.0;
}

te::AudioTrack* SongMirror::findTrack (const juce::String& trackId) const
{
    auto it = tracks.find (trackId);
    return it != tracks.end() ? it->second.track.get() : nullptr;
}

juce::String SongMirror::findTrackId (const te::Track& t) const
{
    for (auto& [id, state] : tracks)
        if (state.track.get() == &t)
            return id;

    return {};
}

juce::StringArray SongMirror::apply (juce::var newSong, juce::File dir)
{
    juce::StringArray warnings;
    song = newSong;
    songDir = dir;
    tempo = juce::jlimit (20.0, 400.0, json::num (song, "tempo", 120.0));

    if (auto* ts = song["timeSig"].getArray(); ts != nullptr && ts->size() == 2)
    {
        beatsPerBar = juce::jlimit (1, 32, (int) (*ts)[0]);
        beatUnit = juce::jlimit (1, 32, (int) (*ts)[1]);
    }

    if (auto* t0 = edit.tempoSequence.getTempo (0); t0->getBpm() != tempo)
    {
        t0->setBpm (tempo);
        ++changeCount;
    }

    if (auto timeSig = edit.tempoSequence.getTimeSig (0); timeSig->numerator != beatsPerBar || timeSig->denominator != beatUnit)
    {
        timeSig->numerator = beatsPerBar;
        timeSig->denominator = beatUnit;
        ++changeCount;
    }

    const auto& session = song["session"];
    std::set<juce::String> seen;

    for (const auto& t : json::array (song, "tracks"))
    {
        auto id = json::str (t, "id");

        if (id.isEmpty() || seen.count (id) > 0)
            continue;

        seen.insert (id);
        auto& state = ensureTrack (id, json::str (t, "name"));
        applyTrack (id, state, t, session["tracks"][juce::Identifier (id)], warnings);
        applyClips (*state.track, id, t, warnings);
    }

    std::vector<juce::String> gone;

    for (auto& [id, state] : tracks)
        if (seen.count (id) == 0)
            gone.push_back (id);

    for (auto& id : gone)
        removeTrack (id);

    applyReverbBus (song["reverb"], warnings);
    applyMaster (song["master"], warnings);
    applySession (session);
    edit.getUndoManager().clearUndoHistory();
    return warnings;
}

SongMirror::TrackState& SongMirror::ensureTrack (const juce::String& id, const juce::String& name)
{
    auto it = tracks.find (id);

    if (it == tracks.end())
    {
        auto all = te::getAudioTracks (edit);
        auto t = edit.insertNewAudioTrack (te::TrackInsertPoint (nullptr, all.isEmpty() ? nullptr : all.getLast()), nullptr);
        it = tracks.emplace (id, TrackState { t, {}, nullptr, nullptr }).first;
        attachMeter (it->second.meter, t->getLevelMeterPlugin());
        ++changeCount;
    }

    if (it->second.track->getName() != name)
        it->second.track->setName (name);

    return it->second;
}

void SongMirror::removeTrack (const juce::String& id)
{
    auto it = tracks.find (id);

    if (it == tracks.end())
        return;

    for (auto c = clips.begin(); c != clips.end();)
        c = c->second.trackId == id ? clips.erase (c) : std::next (c);

    chains.erase ("track:" + id);
    detachMeter (it->second.meter);
    edit.deleteTrack (it->second.track.get());
    tracks.erase (it);
    ++changeCount;
}

te::Plugin::Ptr SongMirror::insertNewPlugin (te::PluginList& list, const juce::String& type, int index,
                                             juce::StringArray& warnings)
{
    te::Plugin::Ptr plugin = edit.getPluginCache().createNewPlugin (type, {});

    if (plugin != nullptr)
        plugin = list.insertPlugin (plugin->state, index);

    if (plugin == nullptr)
        warnings.add ("could not add a " + type + " plugin");
    else
        ++changeCount;

    return plugin;
}

te::Plugin::Ptr SongMirror::createKitPlugin (juce::StringArray& warnings)
{
    te::Plugin::Ptr plugin = edit.getPluginCache().createNewPlugin (DrumKitPlugin::xmlTypeName, {});
    juce::String error;

    if (auto* drums = dynamic_cast<DrumKitPlugin*> (plugin.get()); drums != nullptr && drums->setKit (kit, error))
        return plugin;

    warnings.add ("could not load the drum kit: " + (error.isEmpty() ? juce::String ("no sampler") : error));
    return nullptr;
}

int SongMirror::setVolume (te::VolumeAndPanPlugin& vp, double db)
{
    return setParam (vp.volParam.get(), faderPosition (db));
}

void SongMirror::applyTrack (const juce::String& id, TrackState& state, const juce::var& t, const juce::var& session,
                             juce::StringArray& warnings)
{
    auto& at = *state.track;
    std::vector<te::Plugin*> order;
    const bool drums = json::str (t, "kind") == "drums";

    if (drums && state.kit == nullptr && ! kit.drums.empty())
    {
        if (auto plugin = createKitPlugin (warnings))
        {
            state.kit = at.pluginList.insertPlugin (plugin->state, 0);

            if (state.kit == nullptr)
                warnings.add ("no room for the drum kit on track " + id);
            else
                ++changeCount;
        }
    }
    else if (! drums && state.kit != nullptr)
    {
        state.kit->removeFromParent();
        state.kit = nullptr;
        ++changeCount;
    }

    if (state.kit != nullptr)
        order.push_back (state.kit.get());

    applyChain ("track:" + id, at.pluginList, t["effects"], order, warnings);

    if (auto* vp = at.getVolumePlugin())
    {
        changeCount += setVolume (*vp, json::num (t, "volume", 0.0));
        changeCount += setParam (vp->panParam.get(), (float) juce::jlimit (-1.0, 1.0, json::num (t, "pan", 0.0)));
        order.push_back (vp);
    }

    // Post-fader send to the reverb bus (bus 0); -60 dB and below is off.
    if (state.send == nullptr)
        state.send = insertNewPlugin (at.pluginList, te::AuxSendPlugin::xmlTypeName, -1, warnings);

    if (auto* send = dynamic_cast<te::AuxSendPlugin*> (state.send.get()))
    {
        changeCount += setParam (send->gain.get(), faderPosition (json::num (t, "reverbSend", silentDb)));
        order.push_back (send);
    }

    if (auto* meter = at.getLevelMeterPlugin())
        order.push_back (meter);

    if (arrange (at.pluginList, order))
        ++changeCount;

    if (const bool mute = json::flag (session, "mute"); at.isMuted (false) != mute)
    {
        at.setMute (mute);
        ++changeCount;
    }

    if (const bool solo = json::flag (session, "solo"); at.isSolo (false) != solo)
    {
        at.setSolo (solo);
        ++changeCount;
    }
}

void SongMirror::applyChain (const juce::String& key, te::PluginList& list, const juce::var& effects,
                             std::vector<te::Plugin*>& order, juce::StringArray& warnings)
{
    auto& chain = chains[key];
    std::set<juce::String> seen;

    if (auto* array = effects.getArray())
    {
        for (const auto& e : *array)
        {
            const auto id = json::str (e, "id"), type = json::str (e, "type");
            const auto pluginType = pluginTypeForEffect (type);

            if (id.isEmpty() || seen.count (id) > 0)
                continue;

            if (pluginType.isEmpty())
            {
                warnings.add ("unknown effect type '" + type + "'");
                continue;
            }

            seen.insert (id);
            const auto values = resolveEffectParams (type, e["params"]);
            const bool on = json::flag (e, "on", true);
            auto it = chain.find (id);

            if (it != chain.end() && it->second.type != type)
            {
                it->second.plugin->removeFromParent();
                chain.erase (it);
                it = chain.end();
                ++changeCount;
            }

            if (it == chain.end())
            {
                te::Plugin::Ptr plugin = edit.getPluginCache().createNewPlugin (pluginType, {});

                if (plugin == nullptr)
                {
                    warnings.add ("could not create a " + type + " effect");
                    continue;
                }

                // Set up before it joins the chain, so it never plays with default values.
                applyEffectParams (*plugin, type, values);
                plugin->setEnabled (on);
                plugin = list.insertPlugin (plugin->state, -1);

                if (plugin == nullptr)
                {
                    warnings.add ("no room for " + type + " effect " + id);
                    continue;
                }

                it = chain.emplace (id, EffectState { type, plugin }).first;
                ++changeCount;
            }
            else
            {
                changeCount += applyEffectParams (*it->second.plugin, type, values);

                if (it->second.plugin->isEnabled() != on)
                {
                    it->second.plugin->setEnabled (on); // a bypass, not a graph rebuild
                    ++changeCount;
                }
            }

            order.push_back (it->second.plugin.get());
        }
    }

    for (auto it = chain.begin(); it != chain.end();)
    {
        if (seen.count (it->first) == 0)
        {
            it->second.plugin->removeFromParent();
            it = chain.erase (it);
            ++changeCount;
        }
        else
        {
            ++it;
        }
    }
}

// Puts the plugins of `order` into that order. Plugin order changes are invisible to the
// Edit's change watcher, so a move restarts playback here.
bool SongMirror::arrange (te::PluginList& list, const std::vector<te::Plugin*>& order)
{
    std::vector<te::Plugin*> current;

    for (auto* p : list)
        if (std::find (order.begin(), order.end(), p) != order.end())
            current.push_back (p);

    if (current == order)
        return false;

    for (auto* p : order)
        if (auto from = list.state.indexOf (p->state); from >= 0)
            list.state.moveChild (from, list.state.getNumChildren() - 1, nullptr);

    edit.restartPlayback();
    return true;
}

void SongMirror::applyReverbBus (const juce::var& bus, juce::StringArray& warnings)
{
    auto& at = *reverbTrack;
    std::vector<te::Plugin*> order;

    if (reverbReturn != nullptr)
        order.push_back (reverbReturn.get());

    applyChain ("reverb", at.pluginList, bus["effects"], order, warnings);

    if (auto* vp = at.getVolumePlugin())
    {
        changeCount += setVolume (*vp, json::num (bus, "volume", 0.0));
        order.push_back (vp);
    }

    if (auto* meter = at.getLevelMeterPlugin())
        order.push_back (meter);

    if (arrange (at.pluginList, order))
        ++changeCount;
}

void SongMirror::applyMaster (const juce::var& master, juce::StringArray& warnings)
{
    auto& list = edit.getMasterPluginList();
    std::vector<te::Plugin*> order;

    if (auto* vp = dynamic_cast<te::VolumeAndPanPlugin*> (masterVolume.get()))
    {
        changeCount += setVolume (*vp, json::num (master, "volume", 0.0));
        order.push_back (vp);
    }

    applyChain ("master", list, master["effects"], order, warnings);

    if (arrange (list, order))
        ++changeCount;
}

void SongMirror::applyClips (te::AudioTrack& at, const juce::String& trackId, const juce::var& t,
                             juce::StringArray& warnings)
{
    std::set<juce::String> seen;

    for (const auto& c : json::array (t, "clips"))
    {
        auto id = json::str (c, "id");

        if (id.isEmpty() || seen.count (id) > 0)
            continue;

        seen.insert (id);
        const auto kind = json::str (c, "kind");

        if (kind == "audio")
            applyAudioClip (at, trackId, c, warnings);
        else if (kind == "drums")
            applyDrumClip (at, trackId, c, warnings);
    }

    std::vector<juce::String> gone;

    for (auto& [id, state] : clips)
        if (state.trackId == trackId && seen.count (id) == 0)
            gone.push_back (id);

    for (auto& id : gone)
        removeClip (id);
}

void SongMirror::removeClip (const juce::String& clipId)
{
    auto it = clips.find (clipId);

    if (it == clips.end())
        return;

    if (it->second.clip != nullptr)
        it->second.clip->removeFromParent();

    clips.erase (it);
    ++changeCount;
}

void SongMirror::applyAudioClip (te::AudioTrack& at, const juce::String& trackId, const juce::var& c,
                                 juce::StringArray& warnings)
{
    const auto id = json::str (c, "id");
    const auto& takes = json::array (c, "takes");

    if (takes.isEmpty())
    {
        removeClip (id);
        return;
    }

    const auto& take = takes[juce::jlimit (0, takes.size() - 1, json::integer (c, "activeTake"))];
    auto file = songDir.getChildFile (json::str (take, "file"));
    auto startBeat = json::num (c, "start");
    auto start = beatToTime (startBeat).inSeconds();
    auto end = beatToTime (startBeat + std::max (0.0, json::num (c, "length"))).inSeconds();
    auto offset = json::num (take, "offset");

    // A take that begins after the clip start plays silence first: start the audio later instead.
    if (offset < 0.0)
    {
        start -= offset;
        offset = 0.0;
    }

    if (end - start < 0.0005 || ! file.existsAsFile())
    {
        if (! file.existsAsFile())
            warnings.add ("missing take file " + file.getFullPathName());

        removeClip (id);
        return;
    }

    auto it = clips.find (id);

    if (it != clips.end() && (it->second.trackId != trackId || it->second.file != file))
    {
        removeClip (id);
        it = clips.end();
    }

    te::ClipPosition pos { { te::TimePosition::fromSeconds (start), te::TimePosition::fromSeconds (end) },
                           te::TimeDuration::fromSeconds (offset) };

    if (it == clips.end())
    {
        auto clip = at.insertWaveClip (json::str (c, "name", "clip"), file, pos, false);

        if (clip == nullptr)
        {
            warnings.add ("could not create clip " + id);
            return;
        }

        it = clips.emplace (id, ClipState { trackId, file, clip, {} }).first;
        ++changeCount;
    }
    else if (! samePosition (it->second.clip->getPosition(), pos))
    {
        it->second.clip->setPosition (pos);
        ++changeCount;
    }

    if (auto* wave = dynamic_cast<te::WaveAudioClip*> (it->second.clip.get()))
    {
        const auto gain = (float) juce::jlimit (-60.0, 24.0, json::num (c, "gain"));
        const auto fadeIn = te::TimeDuration::fromSeconds (std::max (0.0, json::num (c, "fadeIn")));
        const auto fadeOut = te::TimeDuration::fromSeconds (std::max (0.0, json::num (c, "fadeOut")));

        if (wave->getGainDB() != gain)
        {
            wave->setGainDB (gain);
            ++changeCount;
        }

        if (wave->getFadeIn() != fadeIn)
        {
            wave->setFadeIn (fadeIn);
            ++changeCount;
        }

        if (wave->getFadeOut() != fadeOut)
        {
            wave->setFadeOut (fadeOut);
            ++changeCount;
        }
    }
}

// A drum clip becomes a MIDI clip on the track; the track's kit plays it. Note beats count
// from the clip start.
void SongMirror::applyDrumClip (te::AudioTrack& at, const juce::String& trackId, const juce::var& c,
                                juce::StringArray& warnings)
{
    const auto id = json::str (c, "id");
    const auto startBeat = json::num (c, "start");
    const auto length = std::max (0.0, json::num (c, "length"));

    if (length < drumNoteBeats)
    {
        removeClip (id);
        return;
    }

    struct Hit { double beat; int note, velocity; };
    std::vector<Hit> hits;
    const auto scale = tracktionBeatsPerQuarter();
    juce::String key (beatUnit); // a new denominator moves every note: rewrite them
    key << '|';

    for (const auto& n : json::array (c, "notes"))
    {
        const auto drum = json::str (n, "drum");
        const auto note = drumNoteFor (drum);
        const auto beat = json::num (n, "beat");

        if (note < 0)
        {
            warnings.add ("unknown drum '" + drum + "' in clip " + id);
            continue;
        }

        if (beat < 0.0 || beat >= length)
            continue; // hidden by a trim: outside the clip

        const auto velocity = juce::jlimit (1, 127, json::integer (n, "velocity", 100));
        hits.push_back ({ beat, note, velocity });
        key << juce::String (beat, 9) << ':' << note << ':' << velocity << ';';
    }

    auto it = clips.find (id);

    if (it != clips.end() && (it->second.trackId != trackId || dynamic_cast<te::MidiClip*> (it->second.clip.get()) == nullptr))
    {
        removeClip (id);
        it = clips.end();
    }

    const te::ClipPosition pos { { beatToTime (startBeat), beatToTime (startBeat + length) }, te::TimeDuration() };

    if (it == clips.end())
    {
        auto clip = at.insertMIDIClip (json::str (c, "name", "drums"), pos.time, nullptr);

        if (clip == nullptr)
        {
            warnings.add ("could not create clip " + id);
            return;
        }

        it = clips.emplace (id, ClipState { trackId, {}, clip, "-" }).first;
        ++changeCount;
    }
    else if (! samePosition (it->second.clip->getPosition(), pos))
    {
        it->second.clip->setPosition (pos);
        ++changeCount;
    }

    if (it->second.notesKey != key)
    {
        auto& sequence = static_cast<te::MidiClip&> (*it->second.clip).getSequence();
        sequence.clear (nullptr);

        for (auto& h : hits)
            if (auto* note = sequence.addNote (h.note, te::BeatPosition::fromBeats (h.beat * scale),
                                               te::BeatDuration::fromBeats (drumNoteBeats * scale), h.velocity, 0, nullptr))
                note->state.setProperty (mirroredNoteId, true, nullptr);

        it->second.notesKey = key;
        ++changeCount;
    }
}

bool SongMirror::isMirroredNote (const te::MidiNote& note)
{
    return note.state.getProperty (mirroredNoteId, false);
}

void SongMirror::forgetDrumClipContents (const juce::String& trackId)
{
    for (auto& [id, state] : clips)
        if (state.trackId == trackId && dynamic_cast<te::MidiClip*> (state.clip.get()) != nullptr)
            state.notesKey = "-";
}

void SongMirror::applySession (const juce::var& session)
{
    auto& tc = edit.getTransport();
    const auto& loop = session["loop"];
    auto loopStart = json::num (loop, "start", 0.0);
    auto loopEnd = std::max (loopStart + 0.25, json::num (loop, "end", 16.0));
    const te::TimeRange loopRange { beatToTime (loopStart), beatToTime (loopEnd) };
    const auto current = tc.getLoopRange();

    if (std::abs (current.getStart().inSeconds() - loopRange.getStart().inSeconds()) > 1.0e-7
        || std::abs (current.getEnd().inSeconds() - loopRange.getEnd().inSeconds()) > 1.0e-7)
    {
        tc.setLoopRange (loopRange);
        ++changeCount;
    }

    if (const bool looping = json::flag (loop, "on"); tc.looping.get() != looping)
    {
        tc.looping = looping;
        ++changeCount;
    }

    if (const bool click = json::flag (session, "click", true); edit.clickTrackEnabled.get() != click)
    {
        edit.clickTrackEnabled = click;
        ++changeCount;
    }

    te::Edit::CountIn countIn;

    switch (json::integer (session, "countInBars", 1))
    {
        case 0:  countIn = te::Edit::CountIn::none; break;
        case 2:  countIn = te::Edit::CountIn::twoBar; break;
        default: countIn = te::Edit::CountIn::oneBar; break;
    }

    if (edit.getCountInMode() != countIn)
    {
        edit.setCountInMode (countIn);
        ++changeCount;
    }
}

void SongMirror::attachMeter (Meter& meter, te::LevelMeterPlugin* plugin)
{
    if (plugin != nullptr)
    {
        meter.client = std::make_unique<te::LevelMeasurer::Client>();
        meter.measurer = &plugin->measurer;
        meter.measurer->addClient (*meter.client);
    }
}

void SongMirror::detachMeter (Meter& meter)
{
    if (meter.measurer != nullptr && meter.client != nullptr)
        meter.measurer->removeClient (*meter.client);

    meter.measurer = nullptr;
    meter.client.reset();
}

std::array<float, 2> SongMirror::takeLevels (Meter& meter)
{
    std::array<float, 2> lr { -100.0f, -100.0f };

    if (meter.client != nullptr)
        for (int ch = 0; ch < 2; ++ch)
            lr[(size_t) ch] = meter.client->getAndClearAudioLevel (ch).dB;

    return lr;
}

std::vector<std::pair<juce::String, std::array<float, 2>>> SongMirror::takeTrackLevels()
{
    std::vector<std::pair<juce::String, std::array<float, 2>>> out;

    for (auto& [id, state] : tracks)
        out.emplace_back (id, takeLevels (state.meter));

    return out;
}

std::array<float, 2> SongMirror::takeReverbLevels()
{
    return takeLevels (reverbMeter);
}

te::Plugin* SongMirror::findEffectPlugin (const juce::String& effectId) const
{
    for (auto& [key, chain] : chains)
        if (auto it = chain.find (effectId); it != chain.end())
            return it->second.plugin.get();

    return nullptr;
}

bool SongMirror::isMirrored (const te::Clip& clip) const
{
    for (auto& [id, state] : clips)
        if (state.clip.get() == &clip)
            return true;

    return false;
}

} // namespace kb
