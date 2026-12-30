#include "EngineApp.h"
#include "GatePlugin.h"
#include "Json.h"
#include "LimiterPlugin.h"
#include "VirtualDriver.h"
#include "JackDriver.h"
#include <iostream>
#include <set>

namespace kb
{

namespace
{
    struct RequestError : std::runtime_error
    {
        using std::runtime_error::runtime_error;
    };

    void require (bool condition, const juce::String& message)
    {
        if (! condition)
            throw RequestError (message.toStdString());
    }

    float toDb (float gain)
    {
        return gain > 0.00001f ? juce::Decibels::gainToDecibels (gain) : -100.0f;
    }

    void logLine (const juce::String& level, const juce::String& message)
    {
        std::cerr << "[engine " << level << "] " << message << std::endl;
    }

    // The engine has no window of its own and nobody sits in front of one. Tracktion's version of
    // this class opens an alert box and waits, on the message thread, for a click on it: the request
    // being answered never ends and the core waits with it (a take stopped in its first 10 ms did
    // that). So what the library has to say goes to the log, and what it asks is answered with the
    // choice that changes nothing.
    class KbUi : public te::UIBehaviour
    {
    public:
        void showWarningAlert (const juce::String& title, const juce::String& message) override
        {
            say ("warn", title + ": " + message);
        }

        void showWarningMessage (const juce::String& message) override { say ("warn", message); }
        void showInfoMessage (const juce::String& message) override { say ("info", message); }

        void showOkCancelAlertBoxAsync (const juce::String& title, const juce::String& message,
                                        const juce::String&, const juce::String&,
                                        std::function<void (bool)> callback) override
        {
            say ("warn", title + ": " + message + " (answered: cancel)");

            if (callback)
                callback (false);
        }

        void showYesNoCancelAlertBoxAsync (const juce::String& title, const juce::String& message,
                                           const juce::String&, const juce::String&, const juce::String&,
                                           std::function<void (int)> callback) override
        {
            say ("warn", title + ": " + message + " (answered: cancel)");

            if (callback)
                callback (0);
        }

    private:
        static void say (const juce::String& level, const juce::String& message)
        {
            logLine (level, message.replaceCharacters ("\r\n", "  "));
        }
    };

    // Tracktion splits a loop recording into "<name>_take_N" files; the core expects one file
    // holding the passes back to back (protocol RecordedTake.loop), so join them again.
    int joinLoopPasses (const juce::File& first)
    {
        juce::Array<juce::File> parts { first };

        for (int n = 2;; ++n)
        {
            auto f = first.getSiblingFile (first.getFileNameWithoutExtension() + "_take_" + juce::String (n))
                         .withFileExtension (first.getFileExtension());

            if (! f.existsAsFile())
                break;

            parts.add (f);
        }

        if (parts.size() < 2)
            return 1;

        juce::AudioFormatManager fm;
        fm.registerBasicFormats();
        std::unique_ptr<juce::AudioFormatReader> head (fm.createReaderFor (first));

        if (head == nullptr)
            return 1;

        auto tmp = first.getSiblingFile (first.getFileNameWithoutExtension() + ".joining.wav");
        {
            juce::WavAudioFormat wav;
            std::unique_ptr<juce::OutputStream> out = std::make_unique<juce::FileOutputStream> (tmp);
            auto writer = wav.createWriterFor (out, juce::AudioFormatWriterOptions{}
                                                        .withSampleRate (head->sampleRate)
                                                        .withNumChannels ((int) head->numChannels)
                                                        .withBitsPerSample (32));

            if (writer == nullptr)
                return 1;

            head.reset();

            for (auto& part : parts)
                if (std::unique_ptr<juce::AudioFormatReader> r { fm.createReaderFor (part) })
                    writer->writeFromAudioReader (*r, 0, (juce::int64) r->lengthInSamples);
        }

        if (! tmp.moveFileTo (first))
            return 1;

        for (int i = 1; i < parts.size(); ++i)
            parts[i].deleteFile();

        return parts.size();
    }
}

EngineApp::EngineApp (Options o) : options (std::move (o))
{
}

EngineApp::~EngineApp()
{
    shutdown();
}

bool EngineApp::start (juce::String& error)
{
    if (options.configDir == juce::File())
        options.configDir = juce::File::getSpecialLocation (juce::File::userHomeDirectory)
                                .getChildFile (".config/krasibeats/engine");

    options.configDir.createDirectory();
    auto beh = std::make_unique<KbBehaviour>();
    behaviour = beh.get();
    engine = std::make_unique<te::Engine> (std::make_unique<KbStorage> (options.configDir),
                                           std::make_unique<KbUi>(), std::move (beh));
    engine->getPluginManager().createBuiltInType<GatePlugin>();
    engine->getPluginManager().createBuiltInType<LimiterPlugin>();
    engine->getPluginManager().createBuiltInType<DrumKitPlugin>();

    if (options.driver == "virtual")
        driver = std::make_unique<VirtualDriver> (options.manual ? VirtualDriver::Mode::manual
                                                                 : VirtualDriver::Mode::realtime,
                                                  options.sampleRate, options.blockSize, options.virtualLoopback,
                                                  options.virtualLatencyLate);
    else
        driver = std::make_unique<JackDriver> (options.inputMatch, options.outputMatch, options.connectOutputs,
                                               options.blockSize, options.sampleRate);

    if (! driver->open (error))
        return false;

    bridge = std::make_unique<AudioBridge> (engine->getDeviceManager().getHostedAudioDeviceInterface());
    bridge->prepare (driver->getSampleRate(), driver->getBlockSize());
    auto& dm = engine->getDeviceManager();
    dm.dispatchPendingUpdates();

    // After a callback about five times too slow Tracktion mutes one block and holds the song still
    // for it. A sound card has lost that block anyway, and the pause lets a loaded computer recover.
    // The virtual device waits for every block, so nothing may be missing from what it plays.
    if (options.driver == "virtual")
        dm.setCpuLimitBeforeMuting (1000.0);

    // Tracktion adds the hosted "MIDI Input" only on a MIDI rescan, and its own start-up stops
    // the rescan timer before it fires. Ask again and let it run now, so pads work from the
    // first song.set on.
    dm.rescanMidiDeviceList();

    for (int i = 0; i < 200 && dm.getNumMidiInDevices() == 0; ++i)
        juce::MessageManager::getInstance()->runDispatchLoopUntil (5);

    if (dm.getNumMidiInDevices() == 0)
        logLine ("warn", "no MIDI input: pads will not play or record");

    // On a fresh config that scan also stores default MIDI devices, and storing one schedules
    // another rescan that rebuilds every live input. Let it land now, not in the middle of a take.
    auto& storage = engine->getPropertyStorage();
    auto midiDefaultsSettled = [&]
    {
        return storage.getProperty (te::SettingID::defaultMidiOutDevice).toString() == dm.getDefaultMidiOutDeviceID()
            && storage.getProperty (te::SettingID::defaultMidiInDevice).toString() == dm.getDefaultMidiInDeviceID();
    };

    for (int i = 0; i < 200 && ! midiDefaultsSettled(); ++i)
        juce::MessageManager::getInstance()->runDispatchLoopUntil (5);

    for (int i = 0; i < dm.getNumWaveInDevices(); ++i)
        if (auto* wi = dm.getWaveInDevice (i))
        {
            wi->setEnabled (true);
            wi->setBitDepth (32);
        }

    applyRecordAdjustment();
    prepareMidiInputs();
    loadKit();
    edit = te::Edit::createSingleTrackEdit (*engine, te::Edit::EditRole::forEditing);

    for (auto* t : te::getAudioTracks (*edit))
        edit->deleteTrack (t);

    mirror = std::make_unique<SongMirror> (*edit, kit);
    edit->getTransport().ensureContextAllocated();

    juce::WeakReference<EngineApp> weak (this);
    driver->onDeviceChanged = [weak] (bool ok, const juce::String& message)
    {
        juce::MessageManager::callAsync ([weak, ok, message]
        {
            if (weak != nullptr)
                weak->deviceChanged (ok, message);
        });
    };

    driver->onLatencyChanged = [weak]
    {
        juce::MessageManager::callAsync ([weak]
        {
            if (weak != nullptr)
                weak->applyRecordAdjustment();
        });
    };

    // Posted after the driver's onLatencyChanged, so what the event says is already in use.
    driver->onOutputChanged = [weak]
    {
        juce::MessageManager::callAsync ([weak]
        {
            if (weak != nullptr)
                weak->outputChanged();
        });
    };

    // Posted after the driver's onDeviceChanged, so the take is saved before the exit.
    driver->onServerLost = [weak]
    {
        juce::MessageManager::callAsync ([weak]
        {
            if (weak != nullptr)
                weak->serverLost();
        });
    };

    driver->start (*bridge);

    if (options.socket != juce::File())
    {
        server = std::make_unique<SocketServer> (options.socket,
            [weak] (const juce::String& line)
            {
                juce::MessageManager::callAsync ([weak, line]
                {
                    if (weak == nullptr)
                        return;

                    auto parsed = juce::JSON::parse (line);
                    auto reply = weak->handleRequest (parsed);

                    if (! reply.isVoid())
                        weak->sendReply (reply);
                });
            },
            [weak]
            {
                juce::MessageManager::callAsync ([weak]
                {
                    if (weak != nullptr)
                        weak->lastState = juce::var();
                });
            });

        if (! server->start (error))
            return false;
    }

    startTimerHz (30);
    logLine ("info", "started driver=" + driver->getName() + " rate=" + juce::String (driver->getSampleRate())
                         + " block=" + juce::String (driver->getBlockSize()));
    return true;
}

// The kit is looked for in --kit-dir, next to the binary (the installed app), then in the source
// tree. Without one the engine still runs; drum tracks are silent.
void EngineApp::loadKit()
{
    juce::Array<juce::File> dirs;

    if (options.kitDir != juce::File())
        dirs.add (options.kitDir);

    if (options.kitFallbacks)
    {
        dirs.add (juce::File::getSpecialLocation (juce::File::currentExecutableFile)
                      .getParentDirectory().getChildFile ("assets/kit"));
        dirs.add (sourceKitDir());
    }

    juce::StringArray log;
    const auto dir = resolveKitDir (dirs, log);
    // A missing fallback is normal (dev build, installed app); a bad --kit-dir or no kit is not.
    const bool worrying = dir == juce::File() || (options.kitDir != juce::File() && dir != options.kitDir);

    for (auto& line : log)
        logLine (worrying ? "warn" : "info", line);

    juce::String error;
    kit = dir != juce::File() ? DrumKit::load (dir, error) : DrumKit();

    if (! kit.drums.empty())
        logLine ("info", "drum kit " + dir.getFullPathName());
}

// Pads are heard whenever their track is armed, and recorded notes are merged into the drum
// clip they overlap, so that clip keeps playing while pads are recorded over it (Tracktion
// mutes a recording track's clips unless it merges). The mirror tells the merged notes apart.
void EngineApp::prepareMidiInputs()
{
    // The hosted MIDI input stamps every event of a block with its start, which Tracktion maps one
    // prepared block back. Recording them that plus half a callback block later puts each note in
    // the middle of the block it arrived in: within half a block (2.7 ms at 256 frames) of the hit.
    const auto adjustMs = (driver->getBlockSize() + 0.5 * driver->getCallbackBlockSize()) / driver->getSampleRate() * 1000.0;

    for (auto& mi : engine->getDeviceManager().getMidiInDevices())
    {
        if (! mi->isEnabled())
            mi->setEnabled (true);

        mi->recordingEnabled = true;
        mi->mergeRecordings = true;
        mi->replaceExistingClips = false;

        if (mi->getManualAdjustmentMs() != adjustMs)
            mi->setManualAdjustmentMs (adjustMs);
    }
}

void EngineApp::shutdown()
{
    stopTimer();

    if (server != nullptr)
        server->stop();

    if (edit != nullptr && recordRequested)
        recordStop ("stopped");

    if (driver != nullptr)
        driver->stop();

    renderHandle.reset();
    mirror.reset();
    edit.reset();

    if (engine != nullptr)
    {
        engine->getDeviceManager().deviceManager.closeAudioDevice();
        engine->getDeviceManager().removeHostedAudioDeviceInterface();
    }

    server.reset();
    bridge.reset();
    driver.reset();
    engine.reset();
}

juce::var EngineApp::handleRequest (const juce::var& request)
{
    const auto type = json::str (request, "type");
    const auto id = json::integer (request, "id");
    juce::var result;

    try
    {
        if (type == "hello")                    result = hello();
        else if (type == "status")              result = status();
        else if (type == "song.set")            result = songSet (request);
        else if (type == "transport.play")      result = play (request);
        else if (type == "transport.stop")      result = stopTransport();
        else if (type == "transport.locate")
        {
            edit->getTransport().setPosition (mirror->beatToTime (json::num (request, "beat")));
            result = json::object();
        }
        else if (type == "output.set")          result = outputSet (request);
        else if (type == "record.start")        result = recordStart (request);
        else if (type == "record.stop")         result = recordStop ("stopped");
        else if (type == "render")
        {
            result = render (request, id);

            if (result.isVoid())
                return {}; // replied when the render finishes
        }
        else if (type.startsWith ("virtual."))  result = virtualCommand (type, request);
        else throw RequestError (("unknown request type '" + type + "'").toStdString());
    }
    catch (const std::exception& e)
    {
        auto failure = json::object();
        json::set (failure, "id", id);
        json::set (failure, "ok", false);
        json::set (failure, "error", juce::String (e.what()));
        logLine ("warn", type + " failed: " + e.what());
        return failure;
    }

    if (! result.isObject())
        result = json::object();

    json::set (result, "id", id);
    json::set (result, "ok", true);
    return result;
}

juce::var EngineApp::hello()
{
    auto r = json::object();
    json::set (r, "engine", "krasibeats-engine");
    json::set (r, "version", "1.0.0");
    json::set (r, "driver", driver->getName());
    json::set (r, "sampleRate", driver->getSampleRate());
    json::set (r, "blockSize", driver->getBlockSize());
    juce::Array<juce::var> inputs;

    for (auto& in : driver->getInputs())
    {
        auto o = json::object();
        json::set (o, "id", in.id);
        json::set (o, "name", in.name);
        json::set (o, "connected", in.connected);
        inputs.add (o);
    }

    json::set (r, "inputs", inputs);
    juce::Array<juce::var> midi;

    for (auto& m : driver->getMidiInputs())
        midi.add (m);

    json::set (r, "midiInputs", midi);
    json::set (r, "deviceOk", driver->isDeviceOk());
    json::set (r, "output", outputState());
    return r;
}

juce::var EngineApp::outputState() const
{
    const auto output = driver->getOutput();
    auto o = json::object();
    json::set (o, "ready", output.known);
    json::set (o, "ok", output.ok());
    json::set (o, "port", output.port);
    json::set (o, "move", output.move);
    json::set (o, "roundTrip", driver->getRoundTripLatency());
    return o;
}

// Moves the sound to another output without a pause. The answer only says that it was understood:
// the "output" event with this number says where the sound goes now, once a take can start on it.
juce::var EngineApp::outputSet (const juce::var& request)
{
    require (! recordRequested, "a take is running: it is put right by the delay of the output it began on");
    const auto move = driver->setOutputMatch (json::str (request, "match"));
    require (move > 0, "this engine cannot change its output");
    auto r = json::object();
    json::set (r, "move", move);
    return r;
}

double EngineApp::currentBeat()
{
    auto& tc = edit->getTransport();
    auto* ctx = edit->getCurrentPlaybackContext();

    if (ctx != nullptr && (tc.isPlaying() || recordRequested))
        return mirror->timeToBeat (ctx->getPosition());

    return mirror->timeToBeat (tc.getPosition());
}

juce::var EngineApp::status()
{
    auto& tc = edit->getTransport();
    auto r = json::object();
    auto beat = currentBeat();
    json::set (r, "playing", tc.isPlaying());
    json::set (r, "recording", recordRequested);
    json::set (r, "countIn", recordRequested && beat < recordStartBeat - 0.001);
    json::set (r, "beat", beat);
    json::set (r, "deviceOk", driver->isDeviceOk());

    if (recordRequested)
    {
        juce::Array<juce::var> list;

        for (auto& t : recording)
        {
            auto o = json::object();
            json::set (o, "trackId", t.trackId);
            json::set (o, "file", t.file.getFullPathName());
            json::set (o, "start", recordStartBeat);
            list.add (o);
        }

        json::set (r, "recordingTracks", list);
    }

    return r;
}

juce::var EngineApp::songSet (const juce::var& request)
{
    require (request["song"].isObject(), "song.set needs a song");

    // The render thread reads the live Edit: keep the latest song until the export ends.
    if (renderHandle != nullptr)
    {
        heldSong = request;
        auto r = json::object();
        json::set (r, "warnings", juce::Array<juce::var>());
        return r;
    }

    auto warnings = mirror->apply (request["song"], juce::File (json::str (request, "songDir")));

    if (! recordRequested)
        applyInputRouting();

    edit->dispatchPendingUpdatesSynchronously();
    mapClipFiles();

    for (auto& w : warnings)
        logLine ("warn", w);

    auto r = json::object();
    juce::Array<juce::var> list;

    for (auto& w : warnings)
        list.add (w);

    json::set (r, "warnings", list);
    return r;
}

// The live graph reads clip files with a 0 ms timeout and plays silence until Tracktion's cache
// thread has mapped a new file, some ms later. Map them now, so a play sent at once starts with
// each clip's first sample. A -1 timeout maps on this thread, as Tracktion's CacheAudioFormatReader does.
void EngineApp::mapClipFiles()
{
    auto& cache = engine->getAudioFileManager().cache;

    for (auto* track : te::getAudioTracks (*edit))
        for (auto* clip : track->getClips())
            if (auto* audio = dynamic_cast<te::AudioClipBase*> (clip))
                if (auto file = audio->getPlaybackFile(); file.isValid())
                    if (auto reader = cache.createReader (file))
                    {
                        float lmax = 0, lmin = 0, rmax = 0, rmin = 0;
                        reader->setReadPosition (0);
                        (void) reader->getRange (1, lmax, lmin, rmax, rmin, -1);
                    }
}

te::InputDeviceInstance* EngineApp::findInput (const juce::String& input)
{
    auto* ctx = edit->getCurrentPlaybackContext();

    if (ctx == nullptr)
        return nullptr;

    const juce::String wanted = input == "in2" ? "IN 2" : input == "midi" ? "MIDI Input" : "IN 1";

    for (auto* inst : ctx->getAllInputs())
        if (inst->owner.getName() == wanted)
            return inst;

    return nullptr;
}

void EngineApp::applyInputRouting()
{
    const auto& song = mirror->getSong();
    const auto& sessionTracks = song["session"]["tracks"];

    for (auto input : { juce::String ("in1"), juce::String ("in2"), juce::String ("midi") })
    {
        auto* inst = findInput (input);

        if (inst == nullptr)
            continue;

        std::set<te::EditItemID> wanted;
        bool monitor = false;

        for (const auto& t : json::array (song, "tracks"))
        {
            auto id = json::str (t, "id");
            const auto& s = sessionTracks[juce::Identifier (id)];
            auto trackInput = json::str (s, "input");
            bool matches = trackInput == input || (trackInput == "in12" && input == "in1");
            bool armed = json::flag (s, "armed");
            bool mon = json::flag (s, "monitor");

            if (! matches || ! (armed || mon))
                continue;

            if (auto* at = mirror->findTrack (id))
            {
                wanted.insert (at->itemID);
                monitor = monitor || mon;

                // Re-adding a target rebuilds the graph: only touch what changed.
                if (! inst->getTargets().contains (at->itemID))
                {
                    if (auto dest = inst->setTarget (at->itemID, false, nullptr))
                        (*dest)->recordEnabled = armed;
                }
                else if (inst->isRecordingEnabled (at->itemID) != armed)
                {
                    inst->setRecordingEnabled (at->itemID, armed);
                }
            }
        }

        for (auto target : inst->getTargets())
            if (wanted.count (target) == 0)
                (void) inst->removeTarget (target, nullptr);

        // Audio is monitored only on request (the interface monitors directly); pads have no
        // sound of their own, so an armed drum track always plays them.
        inst->owner.setMonitorMode (monitor ? te::InputDevice::MonitorMode::on
                                    : input == "midi" ? te::InputDevice::MonitorMode::automatic
                                                      : te::InputDevice::MonitorMode::off);
    }
}

juce::var EngineApp::play (const juce::var& request)
{
    auto& tc = edit->getTransport();

    if (recordRequested)
        return json::object();

    if (json::has (request, "from"))
        tc.setPosition (mirror->beatToTime (std::max (0.0, json::num (request, "from"))));

    tc.play (false);
    return json::object();
}

juce::var EngineApp::stopTransport()
{
    if (recordRequested)
        return recordStop ("stopped");

    edit->getTransport().stop (false, false);
    return json::object();
}

juce::var EngineApp::recordStart (const juce::var& request)
{
    require (! recordRequested, "already recording");
    require (driver->isDeviceOk(), "the audio interface is not connected");
    // The output first and its delay after it: whatever the driver connects from here on is another
    // link at the last look, below, also when the delay read here is already the new one's.
    const auto output = driver->getOutput();
    const juce::String justConnected = "the output was only just connected, try again in a moment";
    require (output.known, justConnected);
    const auto adjustment = recordAdjustment();
    auto& tc = edit->getTransport();
    tc.stop (false, false);
    tc.ensureContextAllocated();
    prepareMidiInputs();
    const auto from = std::max (0.0, json::num (request, "from"));

    switch (json::integer (request, "countInBars", 1))
    {
        case 0:  edit->setCountInMode (te::Edit::CountIn::none); break;
        case 2:  edit->setCountInMode (te::Edit::CountIn::twoBar); break;
        default: edit->setCountInMode (te::Edit::CountIn::oneBar); break;
    }

    behaviour->clearRecordingFiles();
    recording.clear();
    std::set<te::EditItemID> recordingIds;

    for (const auto& t : json::array (request, "tracks"))
    {
        RecordingTrack rt { json::str (t, "trackId"), json::str (t, "input"), juce::File (json::str (t, "file")), {} };
        auto* at = mirror->findTrack (rt.trackId);
        require (at != nullptr, "unknown track " + rt.trackId);
        auto* inst = findInput (rt.input);
        require (inst != nullptr, "no input " + rt.input);

        if (! inst->getTargets().contains (at->itemID))
        {
            auto dest = inst->setTarget (at->itemID, false, nullptr);
            require ((bool) dest, "cannot route " + rt.input + " to " + rt.trackId);
        }

        if (! inst->isRecordingEnabled (at->itemID))
            inst->setRecordingEnabled (at->itemID, true);
        rt.itemId = at->itemID;
        recordingIds.insert (at->itemID);

        if (rt.input != "midi")
        {
            require (rt.file.getParentDirectory().createDirectory(), "cannot create the audio folder");
            behaviour->setRecordingFile (at->itemID, rt.file);
        }

        recording.push_back (rt);
    }

    require (! recording.empty(), "no track to record");

    if (auto* ctx = edit->getCurrentPlaybackContext())
        for (auto* inst : ctx->getAllInputs())
            for (auto target : inst->getTargets())
                if (recordingIds.count (target) == 0 && inst->isRecordingEnabled (target))
                    inst->setRecordingEnabled (target, false);

    // Tracktion answers every arm or target change with an async update that stops that track's
    // running take (InputDeviceInstance::updateRecordingStatus), and under load the take has
    // written blocks by then and is cut. A new playback context drops those pending updates with
    // the old input instances; the new ones read the routing as it is now.
    tc.freePlaybackContext();
    tc.ensureContextAllocated();
    edit->dispatchPendingUpdatesSynchronously();
    setRecordAdjustment (adjustment);
    tc.setPosition (mirror->beatToTime (from));
    recordStartBeat = from;
    recordRequested = true;

    // With a count-in Tracktion punches in at `from`, but the file starts at the pre-roll (the core
    // hides it): recordingAboutToStart punches each input in again there as Tracktion starts it.
    if (edit->getNumCountInBeats() > 0)
    {
        const auto& ts = edit->tempoSequence;
        prerollPunch = ts.toTime (ts.toBeats (mirror->beatToTime (from))
                                  - te::BeatDuration::fromBeats (edit->getNumCountInBeats() + 0.5)); // as Tracktion does
        tc.addListener (this);
    }

    tc.record (false);
    tc.removeListener (this);
    prerollPunch.reset();

    // Making it ready took a moment, in which an output may have come back, the same one too. Its
    // delay is not the one that the take is put right by. One that went away changes nothing:
    // nobody hears it.
    const auto now = driver->getOutput();
    const bool otherOutput = ! now.known || (now.ok() && now.link != output.link);

    // Tracktion refuses some takes (a loop under 2 s) with only a warning: undo the set-up so
    // the core never shows a take that is not running.
    if (otherOutput || ! tc.isRecording())
    {
        const bool shortLoop = tc.looping.get() && tc.getLoopRange().getLength() < te::TimeDuration::fromSeconds (2.0);
        endTake (true);
        recordRequested = false;
        recording.clear();
        behaviour->clearRecordingFiles();
        applyInputRouting();
        require (! otherOutput, justConnected);
        throw RequestError (shortLoop ? "The loop is shorter than 2 seconds. Make it longer or turn the loop off to record."
                                      : "Recording could not start.");
    }

    return json::object();
}

// Tracktion calls this as it starts each input's take, before it lets the audio thread play: a
// count-in take punched in again here starts in the first playing block, like a take without one.
// Nothing is written yet, so the take at `from` closes empty.
void EngineApp::recordingAboutToStart (te::InputDeviceInstance& inst, te::EditItemID target)
{
    if (! prerollPunch)
        return;

    const auto preroll = *prerollPunch;
    prerollPunch.reset(); // the new take calls back in here as it starts

    te::InputDeviceInstance::StopRecordingParameters stop;
    stop.targetsToStop = { target };
    stop.unloopedTimeToEndRecording = preroll;
    inst.prepareToStopRecording ({ target });
    (void) inst.stopRecording (stop);

    auto params = te::getDefaultRecordingParameters (inst.context, preroll, preroll);
    params.punchRange = { preroll, te::Edit::getMaximumEditTimeRange().getEnd() };
    params.targets = { target };

    if (auto [contexts, errors] = te::extract (inst.prepareToRecord (params)); errors.isEmpty())
        (void) inst.startRecording (std::move (contexts));
    else
        logLine ("warn", "count-in pre-roll not recorded: " + errors.joinIntoString ("; "));

    prerollPunch = preroll;
}

// Tracktion leaves the start of a take to the next block of sound, and a stop that comes before it
// does not take that back: the song would play on. It goes with the playback context.
void EngineApp::endTake (bool throwAway)
{
    auto& tc = edit->getTransport();
    auto* ctx = edit->getCurrentPlaybackContext();
    const bool notBegun = ctx != nullptr && ctx->isPlayPending();
    tc.stop (throwAway && tc.isRecording(), false);

    if (notBegun)
    {
        tc.freePlaybackContext();
        tc.ensureContextAllocated();
    }
}

juce::var EngineApp::recordStop (const juce::String& reason)
{
    auto result = json::object();
    juce::Array<juce::var> takes, midi;

    if (recordRequested)
    {
        auto& tc = edit->getTransport();
        const bool wasLooping = tc.looping.get();
        const auto loopRange = tc.getLoopRange();
        endTake (false);
        edit->dispatchPendingUpdatesSynchronously();

        for (auto& rt : recording)
        {
            auto* at = mirror->findTrack (rt.trackId);

            if (at == nullptr)
                continue;

            te::Clip::Array toRemove;
            double firstStart = 1.0e12;
            int waveCount = 0;
            std::vector<std::tuple<double, int, int>> hits; // beat, note, velocity

            for (auto* clip : at->getClips())
            {
                const bool mirrored = mirror->isMirrored (*clip);

                if (auto* wave = dynamic_cast<te::WaveAudioClip*> (clip))
                {
                    if (mirrored || wave->getSourceFileReference().getFile() != rt.file)
                        continue;

                    firstStart = std::min (firstStart, wave->getPosition().getStart().inSeconds()
                                                           - wave->getPosition().getOffset().inSeconds());
                    ++waveCount;
                    toRemove.add (clip);
                }
                else if (auto* mc = dynamic_cast<te::MidiClip*> (clip); mc != nullptr && rt.input == "midi")
                {
                    // Recorded notes are in a new clip, or merged into a drum clip of the song.
                    const auto clipStartBeat = mirror->timeToBeat (mc->getPosition().getStart());
                    const auto offsetBeats = mc->getPosition().getOffset().inSeconds() * mirror->getTempo() / 60.0;

                    // Note beats are Tracktion beats (1/denominator notes); the core counts quarters.
                    for (auto* note : mc->getSequence().getNotes())
                        if (! mirrored || ! SongMirror::isMirroredNote (*note))
                            hits.emplace_back (clipStartBeat + note->getStartBeat().inBeats() / mirror->tracktionBeatsPerQuarter() - offsetBeats,
                                               note->getNoteNumber(), note->getVelocity());

                    if (! mirrored)
                        toRemove.add (clip);
                }
            }

            if (waveCount > 0 && rt.file.existsAsFile())
            {
                for (auto* clip : toRemove)
                    clip->removeFromParent();

                toRemove.clear();
                engine->getAudioFileManager().releaseAllFiles();
                const int passes = wasLooping ? joinLoopPasses (rt.file) : 1;
                te::AudioFile af (*engine, rt.file);
                engine->getAudioFileManager().forceFileUpdate (af);
                auto info = af.getInfo();
                auto take = json::object();
                json::set (take, "trackId", rt.trackId);
                json::set (take, "file", rt.file.getFullPathName());
                json::set (take, "start", mirror->timeToBeat (te::TimePosition::fromSeconds (firstStart)));
                json::set (take, "seconds", info.getLengthInSeconds());
                json::set (take, "channels", info.numChannels);

                if (wasLooping && passes > 1)
                {
                    auto loop = json::object();
                    json::set (loop, "start", mirror->timeToBeat (loopRange.getStart()));
                    json::set (loop, "end", mirror->timeToBeat (loopRange.getEnd()));
                    json::set (take, "loop", loop);
                }

                takes.add (take);
            }

            if (rt.input == "midi")
            {
                std::sort (hits.begin(), hits.end());
                juce::Array<juce::var> notes;

                for (auto& [beat, note, velocity] : hits)
                {
                    auto o = json::object();
                    json::set (o, "beat", beat);
                    json::set (o, "note", note);
                    json::set (o, "velocity", velocity);
                    notes.add (o);
                }

                auto m = json::object();
                json::set (m, "trackId", rt.trackId);
                json::set (m, "notes", notes);
                midi.add (m);
                mirror->forgetDrumClipContents (rt.trackId); // the re-apply below drops merged notes
            }

            for (auto* clip : toRemove)
                clip->removeFromParent();
        }

        recordRequested = false;
        recording.clear();
        behaviour->clearRecordingFiles();
        mirror->apply (mirror->getSong(), mirror->getSongDir());
        applyInputRouting();
        edit->getUndoManager().clearUndoHistory();
    }

    json::set (result, "takes", takes);
    json::set (result, "midi", midi);

    auto ev = json::object();
    json::set (ev, "event", "recorded");
    json::set (ev, "result", result);
    json::set (ev, "reason", reason);

    if (! takes.isEmpty() || ! midi.isEmpty())
        sendEvent (ev);

    return result;
}

juce::var EngineApp::render (const juce::var& request, int requestId)
{
    require (! recordRequested, "cannot export while recording");
    require (renderHandle == nullptr, "an export is already running");
    edit->getTransport().stop (false, false);
    juce::File file (json::str (request, "file"));
    require (file.getParentDirectory().createDirectory(), "cannot create the export folder");
    auto from = mirror->beatToTime (std::max (0.0, json::num (request, "from")));
    auto to = mirror->beatToTime (json::num (request, "to"));
    require (to > from, "nothing to export");

    te::Renderer::Parameters params (*edit);
    params.destFile = file;
    params.time = te::TimeRange (from, to);
    params.audioFormat = engine->getAudioFileFormatManager().getWavFormat();
    params.sampleRateForAudio = json::num (request, "sampleRate", driver->getSampleRate());
    // JUCE writes 32 bits as float: a part that is over full scale by itself is not cut off.
    params.bitDepth = json::flag (request, "float") ? 32 : 24;
    params.usePlugins = true;
    params.useMasterPlugins = true;

    juce::WeakReference<EngineApp> weak (this);
    renderHandle = te::EditRenderer::render (std::move (params),
        [weak, requestId, file] (auto res)
        {
            const bool ok = (bool) res;
            juce::String error = ok ? juce::String() : juce::String (res.error());
            juce::MessageManager::callAsync ([weak, requestId, file, ok, error]
            {
                if (weak == nullptr)
                    return;

                weak->renderHandle.reset(); // joins the render thread, which ends the render status
                // Rendering freed the live graph: bring it back so monitoring, meters and recording work.
                weak->edit->getTransport().ensureContextAllocated();

                if (! weak->recordRequested)
                    weak->applyInputRouting();

                if (! weak->heldSong.isVoid())
                {
                    const auto held = std::exchange (weak->heldSong, juce::var());

                    try
                    {
                        (void) weak->songSet (held);
                    }
                    catch (const std::exception& e)
                    {
                        logLine ("warn", juce::String ("song.set held during the export failed: ") + e.what());
                    }
                }

                auto reply = json::object();
                json::set (reply, "id", requestId);
                json::set (reply, "ok", ok);

                if (ok)
                    json::set (reply, "file", file.getFullPathName());
                else
                    json::set (reply, "error", error.isEmpty() ? juce::String ("export failed") : error);

                weak->sendReply (reply);
            });
        },
        nullptr);

    return {};
}

juce::var EngineApp::virtualCommand (const juce::String& type, const juce::var& request)
{
    auto* vd = dynamic_cast<VirtualDriver*> (driver.get());
    require (vd != nullptr, "virtual commands need --driver virtual");

    if (type == "virtual.input")
    {
        vd->setInput (json::integer (request, "channel", 1) - 1, json::str (request, "kind") == "sine",
                      json::num (request, "hz", 220.0), (float) json::num (request, "amp", 0.3));
    }
    else if (type == "virtual.midi")
    {
        for (const auto& e : json::array (request, "events"))
            vd->addMidi (json::num (e, "at"), json::integer (e, "note", 36), json::integer (e, "velocity", 100));
    }
    else if (type == "virtual.unplug")  vd->setPlugged (false);
    else if (type == "virtual.replug")  vd->setPlugged (true);
    else if (type == "virtual.output")
    {
        vd->setOutputPlugged (json::str (request, "match"), json::flag (request, "on"), json::flag (request, "settled", true));
    }
    else if (type == "virtual.capture")
    {
        if (json::flag (request, "on"))
            require (vd->startCapture (juce::File (json::str (request, "file"))), "cannot capture");
        else
            vd->stopCapture();
    }
    else
    {
        throw RequestError (("unknown request type '" + type + "'").toStdString());
    }

    return json::object();
}

void EngineApp::sendEvent (const juce::var& ev, bool mayDrop)
{
    if (onEvent)
        onEvent (ev, mayDrop);

    if (server != nullptr)
        server->send (json::stringify (ev), mayDrop);
}

void EngineApp::sendReply (const juce::var& reply)
{
    if (onReply)
        onReply (reply);

    if (server != nullptr)
        server->send (json::stringify (reply), false);
}

void EngineApp::timerCallback()
{
    if (edit == nullptr)
        return;

    auto& tc = edit->getTransport();
    const bool playing = tc.isPlaying();
    const auto beat = currentBeat();
    const bool countIn = recordRequested && beat < recordStartBeat - 0.001;

    auto state = json::object();
    json::set (state, "event", "state");
    json::set (state, "playing", playing || recordRequested);
    json::set (state, "recording", recordRequested);
    json::set (state, "countIn", countIn);
    json::set (state, "beat", beat);
    json::set (state, "looping", tc.looping.get());

    const bool changed = lastState.isVoid() || (bool) lastState["playing"] != (playing || recordRequested)
                         || (bool) lastState["recording"] != recordRequested
                         || (bool) lastState["countIn"] != countIn;

    if (playing || recordRequested || changed)
    {
        sendEvent (state, ! changed);
        lastState = state;
    }

    auto meters = json::object();
    json::set (meters, "event", "meters");
    juce::Array<juce::var> inputs { toDb (bridge->takeInputPeak (0)), toDb (bridge->takeInputPeak (1)) };
    json::set (meters, "inputs", inputs);
    auto trackLevels = json::object();

    for (auto& [id, lr] : mirror->takeTrackLevels())
        json::set (trackLevels, juce::Identifier (id), json::pair (lr[0], lr[1]));

    json::set (meters, "tracks", trackLevels);
    const auto reverb = mirror->takeReverbLevels();
    json::set (meters, "reverb", json::pair (reverb[0], reverb[1]));
    json::set (meters, "master", json::pair (toDb (bridge->takeOutputPeak (0)), toDb (bridge->takeOutputPeak (1))));
    sendEvent (meters, true);
}

// Input samples Tracktion drops at the start of a take to undo the round trip (read as each take is
// prepared). Its input stamps lag the play head by the prepared block, which the first playing block
// hides only when callbacks are over half that size; shorter ones (JACK can shrink them after start)
// start the take a block later, a whole prepared block early. The alignment matrix pins each case.
int EngineApp::recordAdjustment() const
{
    const auto prepared = driver->getBlockSize(), callback = driver->getCallbackBlockSize();
    const auto early = 2 * callback > prepared ? prepared - callback : prepared;
    return driver->getRoundTripLatency() - early;
}

void EngineApp::setRecordAdjustment (int samples)
{
    // Always set on the first call: Tracktion keeps the last value in its settings file.
    if (samples == appliedAdjustment)
        return;

    appliedAdjustment = samples;
    auto& dm = engine->getDeviceManager();

    for (int i = 0; i < dm.getNumWaveInDevices(); ++i)
        if (auto* wi = dm.getWaveInDevice (i))
            wi->setRecordAdjustment (te::TimeDuration::fromSeconds (samples / driver->getSampleRate()));
}

void EngineApp::applyRecordAdjustment()
{
    if (recordRequested)
        return; // the take in progress keeps its own; record.start sets it for the next one

    const auto before = appliedAdjustment;
    setRecordAdjustment (recordAdjustment());

    if (appliedAdjustment != before)
        logLine ("info", "record adjustment " + juce::String (appliedAdjustment) + " samples (round trip "
                             + juce::String (driver->getRoundTripLatency()) + ")");
}

// A JACK client the server shut down never works again: exit non-zero so the unit restarts the
// engine. Wait a moment first: the socket writer drops what is still queued when it stops.
void EngineApp::serverLost()
{
    if (recordRequested)
        recordStop ("device-lost");

    logLine ("warn", "the sound server shut down: exiting so the engine can be started again");
    juce::WeakReference<EngineApp> weak (this);
    juce::Timer::callAfterDelay (500, [weak]
    {
        if (weak != nullptr && weak->onExit)
            weak->onExit (1);
    });
}

void EngineApp::outputChanged()
{
    auto ev = outputState();
    json::set (ev, "event", "output");
    sendEvent (ev);
}

void EngineApp::deviceChanged (bool ok, const juce::String& message)
{
    logLine (ok ? "info" : "warn", message);

    if (! ok)
    {
        if (recordRequested)
            recordStop ("device-lost");
        else
            edit->getTransport().stop (false, false);
    }

    auto ev = json::object();
    json::set (ev, "event", "device");
    json::set (ev, "ok", ok);
    json::set (ev, "message", message);
    sendEvent (ev);
}

} // namespace kb
