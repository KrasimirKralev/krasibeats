#pragma once

#include "Driver.h"
#include "DrumKit.h"
#include "SongMirror.h"
#include "SocketServer.h"
#include <map>

namespace kb
{

struct Options
{
    juce::File socket;
    juce::String driver = "jack";
    double sampleRate = 48000.0;
    int blockSize = 256;
    bool manual = false;           // virtual driver driven by self-tests
    int virtualLoopback = 0;       // virtual driver: outputs back into IN 1 after this many samples
    bool virtualLatencyLate = false; // virtual driver: reports that round trip only once told, like JACK
    juce::String inputMatch;       // --input-match: the interface; empty takes the first inputs found
    juce::String outputMatch;      // --output-match: the playback device; empty follows the default sink
    bool connectOutputs = true;
    juce::File configDir;
    juce::File kitDir;             // --kit-dir: tried first
    bool kitFallbacks = true;      // then <exe dir>/assets/kit, then the source tree's engine/assets/kit
};

// Routes Tracktion's recording files to the paths the core asked for, and keeps Tracktion's
// own device handling off so it never opens the system sound card behind our back.
class KbBehaviour : public te::EngineBehaviour
{
public:
    bool autoInitialiseDeviceManager() override { return false; }
    bool addSystemAudioIODeviceTypes() override { return false; }
    // A bar is numerator 1/denominator notes, as the core counts it (count-in, click). MIDI
    // note beats are then 1/denominator notes too: SongMirror converts them from quarters.
    bool lengthOfOneBeatDependsOnTimeSignature() override { return true; }
    bool autoAddClipEdgeFades() override { return false; }

    // A track holds its kit, effects, fader, send and meter; the master its fader and effects.
    te::EditLimits getEditLimits() override
    {
        te::EditLimits limits;
        limits.maxPluginsOnTrack = 64;
        limits.maxNumMasterPlugins = 64;
        return limits;
    }

    juce::File getFileForNewAudioRecording (te::Track& track, const juce::String&) override
    {
        const juce::ScopedLock sl (lock);
        auto it = recordingFiles.find (track.itemID);
        return it != recordingFiles.end() ? it->second : juce::File();
    }

    void setRecordingFile (te::EditItemID id, const juce::File& f)
    {
        const juce::ScopedLock sl (lock);
        recordingFiles[id] = f;
    }

    void clearRecordingFiles()
    {
        const juce::ScopedLock sl (lock);
        recordingFiles.clear();
    }

private:
    juce::CriticalSection lock;
    std::map<te::EditItemID, juce::File> recordingFiles;
};

class KbStorage : public te::PropertyStorage
{
public:
    explicit KbStorage (juce::File dir) : te::PropertyStorage ("KrasiBeats"), folder (std::move (dir)) {}
    juce::File getAppPrefsFolder() override { return folder; }
    juce::File getAppCacheFolder() override { return folder.getChildFile ("cache"); }

private:
    juce::File folder;
};

class EngineApp : private juce::Timer,
                  private te::TransportControl::Listener
{
public:
    explicit EngineApp (Options);
    ~EngineApp() override;

    bool start (juce::String& error);
    void shutdown();

    // Message thread: one protocol line in, the reply goes out through the socket (if any).
    juce::var handleRequest (const juce::var& request);

    te::Engine& getEngine() { return *engine; }
    te::Edit& getEdit() { return *edit; }
    SongMirror& getMirror() { return *mirror; }
    Driver& getDriver() { return *driver; }
    AudioBridge& getBridge() { return *bridge; }
    const DrumKit& getKit() const { return kit; } // empty when no kit was found

    std::function<void (const juce::var&, bool mayDrop)> onEvent; // tests can watch events without a socket
    std::function<void (const juce::var&)> onReply; // and late replies (render)
    std::function<void (int exitCode)> onExit;      // the engine cannot go on (Main ends the process)
    void pollNow() { timerCallback(); }

private:
    juce::var hello();
    juce::var status();
    double currentBeat();
    juce::var songSet (const juce::var&);
    juce::var play (const juce::var&);
    juce::var stopTransport();
    juce::var outputSet (const juce::var&);
    juce::var recordStart (const juce::var&);
    juce::var recordStop (const juce::String& reason);
    void endTake (bool throwAway);
    void recordingAboutToStart (te::InputDeviceInstance&, te::EditItemID) override;
    juce::var render (const juce::var&, int requestId);
    juce::var virtualCommand (const juce::String& type, const juce::var&);

    // mayDrop: a client that lags far behind may miss it, because the next one says it all again.
    void sendEvent (const juce::var&, bool mayDrop = false);
    void sendReply (const juce::var&);
    void timerCallback() override;
    void deviceChanged (bool ok, const juce::String& message);
    void outputChanged();
    juce::var outputState() const;
    void serverLost();
    void applyRecordAdjustment();
    int recordAdjustment() const;
    void setRecordAdjustment (int samples);
    void applyInputRouting();
    void mapClipFiles();
    void prepareMidiInputs();
    void loadKit();
    te::InputDeviceInstance* findInput (const juce::String& input);

    Options options;
    KbBehaviour* behaviour = nullptr;
    std::unique_ptr<te::Engine> engine;
    std::unique_ptr<Driver> driver;
    std::unique_ptr<AudioBridge> bridge;
    DrumKit kit;
    std::unique_ptr<te::Edit> edit;
    std::unique_ptr<SongMirror> mirror;
    std::unique_ptr<SocketServer> server;

    struct RecordingTrack
    {
        juce::String trackId, input;
        juce::File file;
        te::EditItemID itemId;
    };

    std::vector<RecordingTrack> recording;
    double recordStartBeat = 0.0;
    bool recordRequested = false;
    std::optional<te::TimePosition> prerollPunch; // set while a count-in take starts
    int appliedAdjustment = -1; // samples; -1 until the first apply
    std::shared_ptr<te::EditRenderer::Handle> renderHandle;
    juce::var heldSong; // the latest song.set received during an export, applied when it ends
    juce::var lastState;

    JUCE_DECLARE_WEAK_REFERENCEABLE (EngineApp)
};

} // namespace kb
