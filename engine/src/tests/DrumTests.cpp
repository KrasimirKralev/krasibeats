// Drum self-tests: the built-in kit, drum clips on the sampler, pad recording.
#include "TestSupport.h"
#include "../DrumKit.h"
#include "../LimiterPlugin.h"
#include <sys/socket.h>
#include <sys/un.h>
#include <unistd.h>

namespace kb
{

using namespace kb::test;

namespace
{
    constexpr double beatSeconds = 0.5; // 120 bpm
    constexpr float onsetThreshold = 1.0e-4f; // -80 dBFS: the first audible sample of a hit

    juce::var recordArgs (const juce::String& trackId, double from)
    {
        auto file = testRoot().getChildFile ("audio/" + trackId + "-midi.wav");
        juce::Array<juce::var> tracks { args ({ { "trackId", trackId }, { "input", "midi" },
                                                { "file", file.getFullPathName() } }) };
        return args ({ { "from", from }, { "countInBars", 0 }, { "tracks", tracks } });
    }

    // Notes of the first RecordedMidi entry for the track, or an empty list.
    juce::Array<juce::var> recordedNotes (const juce::var& stopReply, const juce::String& trackId)
    {
        for (auto& m : json::array (stopReply, "midi"))
            if (json::str (m, "trackId") == trackId)
                return json::array (m, "notes");

        return {};
    }
}

class KitTests : public juce::UnitTest
{
public:
    KitTests() : juce::UnitTest ("drum kit", "kb") {}

    void runTest() override
    {
        beginTest ("the source tree kit loads: nine drums with velocity layers");
        juce::String error;
        auto kit = DrumKit::load (sourceKitDir(), error);
        expect (error.isEmpty(), error);
        expectEquals ((int) kit.drums.size(), 9);

        for (auto& d : kit.drums)
        {
            expectEquals ((int) d.layers.size(), 5, d.id);

            for (auto& l : d.layers)
                expect (l.file.existsAsFile(), l.file.getFullPathName());
        }

        beginTest ("DRUM_NOTES and the GM aliases map to the nine drums");
        auto drumId = [&kit] (int note)
        {
            auto i = kit.drumForNote (note);
            return i >= 0 ? kit.drums[(size_t) i].id : juce::String ("-");
        };

        expectEquals (drumId (36), juce::String ("kick"));
        expectEquals (drumId (35), juce::String ("kick"));
        expectEquals (drumId (38), juce::String ("snare"));
        expectEquals (drumId (40), juce::String ("snare"));
        expectEquals (drumId (42), juce::String ("hatClosed"));
        expectEquals (drumId (44), juce::String ("hatClosed"));
        expectEquals (drumId (46), juce::String ("hatOpen"));
        expectEquals (drumId (48), juce::String ("tomHigh"));
        expectEquals (drumId (45), juce::String ("tomMid"));
        expectEquals (drumId (43), juce::String ("tomFloor"));
        expectEquals (drumId (41), juce::String ("tomFloor"));
        expectEquals (drumId (49), juce::String ("crash"));
        expectEquals (drumId (57), juce::String ("crash"));
        expectEquals (drumId (51), juce::String ("ride"));
        expectEquals (drumId (59), juce::String ("ride"));
        expectEquals (drumId (60), juce::String ("-"));

        beginTest ("velocity picks exactly one layer, soft to hard");
        auto kick = kit.drumForNote (36);
        expectEquals (kit.layerFor (kick, 1), 0);
        expectEquals (kit.layerFor (kick, 20), 0);
        expectEquals (kit.layerFor (kick, 100), 3);
        expectEquals (kit.layerFor (kick, 127), 4);

        beginTest ("kit dirs resolve in order and a bad --kit-dir falls through");
        auto bad = testRoot().getChildFile ("no-such-kit");
        juce::StringArray log;
        expect (resolveKitDir ({ bad, sourceKitDir() }, log) == sourceKitDir(), "falls through to the source kit");
        expect (log.joinIntoString (" ").contains (bad.getFullPathName()), "the bad dir is logged");
        log.clear();
        expect (resolveKitDir ({ bad }, log) == juce::File(), "nothing found");
        expect (! log.isEmpty(), "nothing found is logged");
    }
};

class DrumPlaybackTests : public juce::UnitTest
{
public:
    DrumPlaybackTests() : juce::UnitTest ("drum playback", "kb") {}

    void runTest() override
    {
        {
            beginTest ("a hit at beat 2 sounds at beat 2");
            TestEngine te;
            SongBuilder sb;
            sb.drumClip (sb.track ("d", "midi"), "dc1", 0.0, 4.0, { { 2.0, "kick", 100 } });
            expect ((bool) te.setSong (sb.build())["ok"]);
            auto b = te.render ("drum-beat2", 0.0, 4.0); // straight after song.set: the kit is loaded
            auto at = onset (b, onsetThreshold);
            std::cerr << "kick onset " << at / sr << " s" << std::endl;
            expectWithinAbsoluteError (at / sr, 2 * beatSeconds, 0.001);
            expectGreaterThan (peak (b, 1.0, 0.1), 0.1f, "the kick is loud");

            beginTest ("note beats count from the clip start");
            SongBuilder later;
            later.drumClip (later.track ("d", "midi"), "dc1", 4.0, 4.0, { { 1.0, "snare", 100 } });
            te.setSong (later.build());
            auto b2 = te.render ("drum-clip-offset", 0.0, 8.0);
            expectWithinAbsoluteError (onset (b2, onsetThreshold) / sr, 5 * beatSeconds, 0.001);

            beginTest ("the hit stays in time with a limiter on the master");
            SongBuilder limited;
            limited.drumClip (limited.track ("d", "midi"), "dc1", 0.0, 4.0, { { 2.0, "kick", 100 } });
            limited.effect (limited.masterEffects, "limiter", { { "ceiling", -1.0 } });
            te.setSong (limited.build());
            auto b3 = te.render ("drum-limited", 0.0, 4.0);
            expectWithinAbsoluteError (onset (b3, onsetThreshold) / sr, 2 * beatSeconds, 0.001);

            // Note beats from the core are quarter notes whatever the time signature.
            beginTest ("in 6/8 a hit at quarter-beat 1.5 sounds at 1.5 quarter notes");
            SongBuilder sixEight;
            json::set (sixEight.song, "timeSig", json::pair (6, 8));
            sixEight.drumClip (sixEight.track ("d", "midi"), "dc1", 0.0, 4.0, { { 1.5, "kick", 100 } });
            te.setSong (sixEight.build());
            auto b4 = te.render ("drum-6-8", 0.0, 4.0);
            std::cerr << "6/8 kick onset " << onset (b4, onsetThreshold) / sr << " s" << std::endl;
            expectWithinAbsoluteError (onset (b4, onsetThreshold) / sr, 1.5 * beatSeconds, 0.001);
        }

        {
            beginTest ("exactly one velocity layer sounds");
            TestEngine te;
            SongBuilder sb;
            sb.drumClip (sb.track ("d", "midi"), "dc1", 0.0, 8.0, { { 0.0, "kick", 127 }, { 4.0, "kick", 20 } });
            te.setSong (sb.build());
            auto b = te.render ("drum-layers", 0.0, 8.0);
            auto hard = peak (b, 0.0, 0.5), soft = peak (b, 2.0, 0.5);
            std::cerr << "kick peaks: velocity 127 " << hard << ", velocity 20 " << soft << std::endl;
            // Kick-Hardest peaks at 1.0; Kick-Softest at 0.5 with -16.9 dB of velocity gain.
            expectWithinAbsoluteError (hard, 1.0f, 0.15f);
            expectWithinAbsoluteError (soft, 0.072f, 0.02f);

            beginTest ("a crash rings past its note length");
            SongBuilder crash;
            crash.drumClip (crash.track ("d", "midi"), "dc1", 0.0, 4.0, { { 0.0, "crash", 110 } });
            te.setSong (crash.build());
            auto c = te.render ("drum-crash", 0.0, 4.0);
            expectGreaterThan (rms (c, 1.0, 0.2), 0.003f, "still ringing after a second");

            beginTest ("an open hat is choked by a closed hat");
            SongBuilder hats;
            hats.drumClip (hats.track ("d", "midi"), "dc1", 0.0, 4.0, { { 0.0, "hatOpen", 110 }, { 1.0, "hatClosed", 110 } });
            te.setSong (hats.build());
            auto h = te.render ("drum-hats", 0.0, 4.0);
            SongBuilder openOnly;
            openOnly.drumClip (openOnly.track ("d", "midi"), "dc1", 0.0, 4.0, { { 0.0, "hatOpen", 110 } });
            te.setSong (openOnly.build());
            auto o = te.render ("drum-hat-open", 0.0, 4.0);
            // After the closed hat has died away (0.35 s long), only the open hat could still ring.
            expectLessThan (rms (h, 0.95, 0.04), 0.5f * rms (o, 0.95, 0.04), "the open hat stopped");
        }
    }
};

class PadRecordingTests : public juce::UnitTest
{
public:
    PadRecordingTests() : juce::UnitTest ("drum pad recording", "kb") {}

    void runTest() override
    {
        // MIDI arrives per audio block (256 frames): a recorded note is within half a block of
        // the hit. Allow a whole block.
        const double tolerance = 256.0 / sr / beatSeconds;

        {
            beginTest ("pad notes come back from record.stop with their beats and velocities");
            TestEngine te;
            SongBuilder sb;
            sb.track ("d", "midi", true);
            te.setSong (sb.build());
            auto r = te.request ("record.start", recordArgs ("d", 4.0));
            expect ((bool) r["ok"], json::stringify (r));
            // Through the request the core's tests use; `at` is seconds from now.
            auto pad = [] (double at, int note, int velocity)
            {
                return args ({ { "at", at }, { "note", note }, { "velocity", velocity } });
            };
            auto sent = te.request ("virtual.midi", args ({ { "events", juce::Array<juce::var> {
                pad (0.5, 38, 90), pad (0.6, 38, 0),   // beat 5
                pad (1.0, 36, 120), pad (1.1, 36, 0),  // beat 6
            } } }));
            expect ((bool) sent["ok"], json::stringify (sent));
            te.process (1.5);
            auto result = te.request ("record.stop");
            std::cerr << "pad record result: " << json::stringify (result) << std::endl;
            auto notes = recordedNotes (result, "d");
            expectEquals (notes.size(), 2);

            if (notes.size() == 2)
            {
                expectWithinAbsoluteError ((double) notes[0]["beat"], 5.0, tolerance);
                expectEquals ((int) notes[0]["note"], 38);
                expectEquals ((int) notes[0]["velocity"], 90);
                expectWithinAbsoluteError ((double) notes[1]["beat"], 6.0, tolerance);
                expectEquals ((int) notes[1]["note"], 36);
                expectEquals ((int) notes[1]["velocity"], 120);
            }

            expect (result["takes"].size() == 0, "no audio take for a MIDI track");
        }

        {
            beginTest ("in 6/8 pad notes come back in quarter-note beats");
            TestEngine te;
            SongBuilder sb;
            json::set (sb.song, "timeSig", json::pair (6, 8));
            sb.track ("d", "midi", true);
            te.setSong (sb.build());
            auto r = te.request ("record.start", recordArgs ("d", 4.0));
            expect ((bool) r["ok"], json::stringify (r));
            te.driver().addMidi (0.5, 38, 90);  // beat 5
            te.driver().addMidi (0.6, 38, 0);
            te.driver().addMidi (1.0, 36, 120); // beat 6
            te.driver().addMidi (1.1, 36, 0);
            te.process (1.5);
            auto result = te.request ("record.stop");
            std::cerr << "6/8 pad record result: " << json::stringify (result) << std::endl;
            auto notes = recordedNotes (result, "d");
            expectEquals (notes.size(), 2);

            if (notes.size() == 2)
            {
                expectWithinAbsoluteError ((double) notes[0]["beat"], 5.0, tolerance);
                expectWithinAbsoluteError ((double) notes[1]["beat"], 6.0, tolerance);
            }
        }

        {
            // JACK can run a smaller period than the engine prepared for (another program asks for
            // it): MIDI then comes per smaller block, and a note must still land within half of one.
            beginTest ("pads recorded with callbacks shorter than the prepared block land in the middle of theirs");
            TestEngine te;
            te.driver().setCallbackBlock (128);
            SongBuilder sb;
            sb.track ("d", "midi", true);
            te.setSong (sb.build());
            auto r = te.request ("record.start", recordArgs ("d", 4.0));
            expect ((bool) r["ok"], json::stringify (r));
            te.driver().addMidi (0.5, 38, 90);  // beat 5
            te.driver().addMidi (0.6, 38, 0);
            te.driver().addMidi (1.0, 36, 120); // beat 6
            te.driver().addMidi (1.1, 36, 0);
            te.process (1.5);
            auto result = te.request ("record.stop");
            std::cerr << "short-callback pad record result: " << json::stringify (result) << std::endl;
            auto notes = recordedNotes (result, "d");
            expectEquals (notes.size(), 2);
            const double halfCallback = 65.0 / sr / beatSeconds;

            if (notes.size() == 2)
            {
                expectWithinAbsoluteError ((double) notes[0]["beat"], 5.0, halfCallback);
                expectWithinAbsoluteError ((double) notes[1]["beat"], 6.0, halfCallback);
            }
        }

        {
            // A count-in take is punched in again at the pre-roll (ACC-B): pads take that path too.
            beginTest ("pads recorded after a count-in come back at their beats");
            TestEngine te (true);
            SongBuilder sb;
            sb.track ("d", "midi", true);
            te.setSong (sb.build());
            auto rec = recordArgs ("d", 8.0);
            json::set (rec, "countInBars", 1);
            auto r = te.request ("record.start", rec);
            expect ((bool) r["ok"], json::stringify (r));
            // Realtime: anchor on where the transport is now (the pre-roll starts at beat 3.5).
            const double beatNow = (double) te.request ("status")["beat"];
            const auto beatIn = [beatNow] (double seconds) { return beatNow + seconds / beatSeconds; };
            te.driver().addMidi (1.0, 40, 70);    // in the count-in
            te.driver().addMidi (1.1, 40, 0);
            te.driver().addMidi (3.25, 38, 90);   // after it
            te.driver().addMidi (3.35, 38, 0);
            te.driver().addMidi (3.75, 36, 120);
            te.driver().addMidi (3.85, 36, 0);
            TestEngine::wait (4.3);
            auto result = te.request ("record.stop");
            std::cerr << "count-in pad record: now " << beatNow << " result " << json::stringify (result) << std::endl;
            auto notes = recordedNotes (result, "d");
            juce::Array<juce::var> afterCountIn;

            for (auto& n : notes)
                if ((double) n["beat"] >= 8.0 - tolerance)
                    afterCountIn.add (n);

            expectEquals (afterCountIn.size(), 2);

            if (afterCountIn.size() == 2)
            {
                expectWithinAbsoluteError ((double) afterCountIn[0]["beat"], beatIn (3.25), 1.5 * tolerance);
                expectEquals ((int) afterCountIn[0]["note"], 38);
                expectWithinAbsoluteError ((double) afterCountIn[1]["beat"], beatIn (3.75), 1.5 * tolerance);
                expectEquals ((int) afterCountIn[1]["velocity"], 120);
            }
        }

        {
            beginTest ("pads recorded over a drum clip come back alone and the clip stays");
            TestEngine te;
            SongBuilder sb;
            auto& d = sb.track ("d", "midi", true);
            sb.drumClip (d, "dc1", 4.0, 8.0, { { 0.0, "kick", 100 }, { 2.0, "snare", 100 } });
            auto song = sb.build();
            te.setSong (song);
            auto before = te.render ("drum-before-overdub", 0.0, 12.0);
            te.request ("record.start", recordArgs ("d", 4.0));
            te.driver().addMidi (0.25, 42, 70); // beat 4.5
            te.driver().addMidi (0.3, 42, 0);
            te.driver().addMidi (0.75, 46, 110); // beat 5.5
            te.driver().addMidi (0.8, 46, 0);
            auto during = te.process (1.5);
            expectGreaterThan (peak (during, 0.0, 0.1), 0.1f, "the drum clip plays while pads are recorded");
            auto result = te.request ("record.stop");
            std::cerr << "pad overdub result: " << json::stringify (result) << std::endl;
            auto notes = recordedNotes (result, "d");
            expectEquals (notes.size(), 2, "only the new notes");

            if (notes.size() == 2)
            {
                expectEquals ((int) notes[0]["note"], 42);
                expectWithinAbsoluteError ((double) notes[0]["beat"], 4.5, tolerance);
                expectEquals ((int) notes[1]["note"], 46);
                expectWithinAbsoluteError ((double) notes[1]["beat"], 5.5, tolerance);
            }

            // The song's clip is back to its own notes: the render matches the one before recording.
            auto after = te.render ("drum-after-overdub", 0.0, 12.0);
            expectEquals (after.getNumSamples(), before.getNumSamples());
            float maxDiff = 0.0f;

            for (int ch = 0; ch < std::min (after.getNumChannels(), before.getNumChannels()); ++ch)
                for (int i = 0; i < std::min (after.getNumSamples(), before.getNumSamples()); ++i)
                    maxDiff = std::max (maxDiff, std::abs (after.getSample (ch, i) - before.getSample (ch, i)));

            expectLessThan (maxDiff, 1.0e-4f, "no recorded hat left in the clip");
            expectWithinAbsoluteError (onset (after, onsetThreshold) / sr, 4 * beatSeconds, 0.001);
            expectGreaterThan (peak (after, 3.0, 0.1), 0.1f, "the snare is still there");
        }

        {
            beginTest ("an armed drum track plays the pads live");
            TestEngine te;
            SongBuilder sb;
            sb.track ("d", "midi", true);
            te.setSong (sb.build());
            auto silent = te.process (0.3);
            expectLessThan (peak (silent, 0.0, 0.3), 1.0e-6f, "quiet before a pad is hit");
            te.driver().addMidi (0.1, 38, 120);
            auto hit = te.process (0.5);
            const auto at = onset (hit, onsetThreshold);
            std::cerr << "live pad onset " << at / sr << " s" << std::endl;
            expectGreaterThan (peak (hit, 0.0, 0.5), 0.1f, "the snare sounds while stopped");
            expectWithinAbsoluteError (at / sr, 0.1, 2 * 256.0 / sr);

            beginTest ("disarmed, the pads are silent");
            SongBuilder off;
            off.track ("d", "midi", false);
            te.setSong (off.build());
            te.process (1.5); // let the first snare ring out
            te.driver().addMidi (0.1, 38, 120);
            auto none = te.process (0.5);
            expectLessThan (peak (none, 0.0, 0.5), 1.0e-6f);
        }

        {
            beginTest ("a master limiter moves recorded pads back by its lookahead");
            // Tracktion takes the playback latency off recorded MIDI: a player hears the song
            // 1.5 ms late through the limiter and hits that late, so the note lands where they
            // heard it. Here the hits do not listen, so they move 72 samples earlier.
            auto recordOne = [this] (bool limiter)
            {
                TestEngine te;
                SongBuilder sb;
                sb.track ("d", "midi", true);

                if (limiter)
                    sb.effect (sb.masterEffects, "limiter");

                te.setSong (sb.build());
                te.request ("record.start", recordArgs ("d", 4.0));
                te.driver().addMidi (0.5, 38, 90);
                te.process (1.0);
                auto notes = recordedNotes (te.request ("record.stop"), "d");
                expectEquals (notes.size(), 1);
                return notes.size() == 1 ? (double) notes[0]["beat"] : -1.0;
            };

            const auto plain = recordOne (false), limited = recordOne (true);
            const auto shiftSamples = (limited - plain) * beatSeconds * sr;
            std::cerr << "master limiter moves a recorded pad by " << shiftSamples << " samples" << std::endl;
            expectWithinAbsoluteError (shiftSamples, -std::round (LimiterPlugin::lookaheadSeconds * sr), 2.0);
        }

        {
            beginTest ("after an export, pads still record");
            TestEngine te;
            SongBuilder sb;
            sb.drumClip (sb.track ("d", "midi", true), "dc1", 0.0, 4.0, { { 0.0, "kick", 100 } });
            te.setSong (sb.build());
            expect (te.render ("drum-before-record", 0.0, 4.0).getNumSamples() > 0);
            auto r = te.request ("record.start", recordArgs ("d", 8.0));
            expect ((bool) r["ok"], json::stringify (r));
            te.driver().addMidi (0.5, 36, 100); // beat 9
            te.process (1.0);
            auto notes = recordedNotes (te.request ("record.stop"), "d");
            expectEquals (notes.size(), 1);

            if (notes.size() == 1)
                expectWithinAbsoluteError ((double) notes[0]["beat"], 9.0, tolerance);
        }
    }
};

class KitDirTests : public juce::UnitTest
{
public:
    KitDirTests() : juce::UnitTest ("drum kit dir", "kb") {}

    void runTest() override
    {
        {
            beginTest ("the engine binary stays up with a bad --kit-dir");
            auto exe = juce::File::getSpecialLocation (juce::File::currentExecutableFile);
            auto sock = testRoot().getChildFile ("run-kit/engine.sock");
            sock.getParentDirectory().createDirectory();
            juce::ChildProcess child;
            juce::StringArray cmd { exe.getFullPathName(), "--socket", sock.getFullPathName(), "--driver", "virtual",
                                    "--kit-dir", testRoot().getChildFile ("no-such-kit").getFullPathName(),
                                    "--config-dir", testRoot().getChildFile ("config-kit").getFullPathName() };
            expect (child.start (cmd, juce::ChildProcess::wantStdErr), "started");

            for (int i = 0; i < 200 && ! sock.exists(); ++i)
                juce::Thread::sleep (25);

            int fd = ::socket (AF_UNIX, SOCK_STREAM, 0);
            sockaddr_un addr {};
            addr.sun_family = AF_UNIX;
            std::strncpy (addr.sun_path, sock.getFullPathName().toRawUTF8(), sizeof (addr.sun_path) - 1);
            expect (::connect (fd, (sockaddr*) &addr, sizeof (addr)) == 0, "connect");
            juce::String line = "{\"id\":1,\"type\":\"hello\"}\n";
            ::send (fd, line.toRawUTF8(), (size_t) line.getNumBytesAsUTF8(), 0);
            std::string got;
            char buf[4096];

            for (int i = 0; i < 200 && got.find ("\"id\":1") == std::string::npos; ++i)
            {
                juce::Thread::sleep (10);
                auto n = ::recv (fd, buf, sizeof (buf), MSG_DONTWAIT);

                if (n > 0)
                    got.append (buf, (size_t) n);
            }

            ::close (fd);
            expect (juce::String (got).contains ("\"ok\":true"), "hello answered: " + juce::String (got).substring (0, 120));
            expect (child.isRunning(), "still running");
            child.kill();
            auto err = child.readAllProcessOutput();
            expect (err.contains ("no-such-kit"), "the bad kit dir is logged");
        }

        {
            beginTest ("with no kit anywhere the engine runs and drum tracks are silent");
            TestEngine te (false, {}, 0, [] (Options& o)
            {
                o.kitDir = testRoot().getChildFile ("no-such-kit");
                o.kitFallbacks = false;
            });
            expect (te.app->getKit().drums.empty(), "no kit");
            expect ((bool) te.request ("hello")["ok"]);
            SongBuilder sb;
            sb.drumClip (sb.track ("d", "midi"), "dc1", 0.0, 4.0, { { 2.0, "kick", 100 } });
            auto tone = writeTone ("kitless-tone.wav", 1.0, 440.0, 0.5f);
            sb.audioClip (sb.track ("g"), "c1", 4.0, 2.0, tone);
            expect ((bool) te.setSong (sb.build())["ok"]);
            auto b = te.render ("kitless", 0.0, 8.0);
            expectLessThan (peak (b, 0.0, 1.9), 1.0e-6f, "the drum track is silent");
            expectGreaterThan (peak (b, 2.1, 0.5), 0.1f, "audio tracks still play");
        }
    }
};

static KitTests kitTests;
static DrumPlaybackTests drumPlaybackTests;
static PadRecordingTests padRecordingTests;
static KitDirTests kitDirTests;

} // namespace kb
