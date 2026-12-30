// Engine self-tests: the real engine on the virtual driver, driven block by block.
#include "TestSupport.h"
#include "../OutputRouting.h"
#include <sched.h>
#include <sys/resource.h>
#include <sys/socket.h>
#include <sys/syscall.h>
#include <sys/un.h>
#include <unistd.h>

namespace kb
{

using namespace kb::test;

class SocketTests : public juce::UnitTest
{
public:
    SocketTests() : juce::UnitTest ("socket hello", "kb") {}

    void runTest() override
    {
        beginTest ("hello over the unix socket");
        auto sock = testRoot().getChildFile ("run/engine.sock");
        TestEngine te (false, sock);
        int fd = ::socket (AF_UNIX, SOCK_STREAM, 0);
        sockaddr_un addr {};
        addr.sun_family = AF_UNIX;
        std::strncpy (addr.sun_path, sock.getFullPathName().toRawUTF8(), sizeof (addr.sun_path) - 1);
        expect (::connect (fd, (sockaddr*) &addr, sizeof (addr)) == 0, "connect");
        TestEngine::pump (50);
        juce::String line = "{\"id\":7,\"type\":\"hello\"}\n";
        expect (::send (fd, line.toRawUTF8(), (size_t) line.getNumBytesAsUTF8(), 0) > 0);

        std::string got;
        char buf[4096];

        for (int i = 0; i < 200 && got.find ("\"id\":7") == std::string::npos; ++i)
        {
            TestEngine::pump (10);
            auto n = ::recv (fd, buf, sizeof (buf), MSG_DONTWAIT);

            if (n > 0)
                got.append (buf, (size_t) n);
        }

        ::close (fd);
        auto replyLine = juce::StringArray::fromLines (juce::String (got));
        juce::var reply;

        for (auto& l : replyLine)
            if (l.contains ("\"id\":7"))
                reply = juce::JSON::parse (l);

        expect ((bool) reply["ok"], "hello ok: " + juce::String (got).substring (0, 200));
        expectEquals (reply["driver"].toString(), juce::String ("virtual"));
        expectEquals ((double) reply["sampleRate"], sr);
        expect (reply["inputs"].size() == 2);
    }
};

class PlaybackTests : public juce::UnitTest
{
public:
    PlaybackTests() : juce::UnitTest ("playback", "kb") {}

    void runTest() override
    {
        auto tone = writeTone ("tone440.wav", 4.0, 440.0, 0.5f);

        {
            beginTest ("a clip sounds at its beat and nowhere else");
            TestEngine te;
            SongBuilder sb;
            sb.audioClip (sb.track ("g"), "c1", 2.0, 2.0, tone); // beat 2 = 1.0 s at 120 bpm
            expect ((bool) te.setSong (sb.build())["ok"]);
            te.request ("transport.play", args ({ { "from", 0.0 } }));
            auto out = te.process (2.5);
            expectLessThan (rms (out, 0.0, 0.9), 0.001f);
            expectGreaterThan (rms (out, 1.1, 0.8), 0.1f);
            expectLessThan (rms (out, 2.1, 0.3), 0.001f);

            beginTest ("meters show the playing track and the master");
            te.request ("transport.stop");
            TestEngine::pump();
            te.request ("transport.play", args ({ { "from", 2.0 } }));
            TestEngine::pump();
            te.events.clear();
            te.process (0.3);
            te.app->pollNow();
            double loudestTrack = -100.0, loudestMaster = -100.0;

            for (auto& m : te.eventsNamed ("meters"))
            {
                loudestTrack = std::max (loudestTrack, (double) m["tracks"]["g"][0]);
                loudestMaster = std::max (loudestMaster, (double) m["master"][0]);
            }

            expectGreaterThan (loudestTrack, -20.0);
            expectGreaterThan (loudestMaster, -20.0);

            beginTest ("state events report playing and the beat");
            auto states = te.eventsNamed ("state");
            expect (! states.empty() && (bool) states.back()["playing"]);
            te.request ("transport.stop");
        }

        {
            beginTest ("mute silences the track");
            TestEngine te;
            SongBuilder sb;
            sb.audioClip (sb.track ("g"), "c1", 0.0, 4.0, tone);
            auto song = sb.build();
            song["session"]["tracks"]["g"].getDynamicObject()->setProperty ("mute", true);
            te.setSong (song);
            te.request ("transport.play", args ({ { "from", 0.0 } }));
            expectLessThan (rms (te.process (1.0), 0.1, 0.8), 0.001f);
        }

        {
            beginTest ("a second song.set moving the clip moves the sound");
            TestEngine te;
            SongBuilder sb;
            auto& t = sb.track ("g");
            sb.audioClip (t, "c1", 2.0, 2.0, tone);
            te.setSong (sb.build());
            t["clips"].getArray()->getReference (0).getDynamicObject()->setProperty ("start", 4.0);
            te.setSong (sb.build());
            te.request ("transport.play", args ({ { "from", 0.0 } }));
            auto out = te.process (3.2);
            expectLessThan (rms (out, 1.1, 0.8), 0.001f);
            expectGreaterThan (rms (out, 2.1, 0.8), 0.1f);
        }

        {
            beginTest ("the take offset picks the right part of the file");
            TestEngine te;
            auto ramp = testRoot().getChildFile ("two-tones.wav");
            {
                // 1 s of 220 Hz then 1 s of silence: offset 1.0 must play silence.
                juce::WavAudioFormat wav;
                std::unique_ptr<juce::OutputStream> out = std::make_unique<juce::FileOutputStream> (ramp);
                auto w = wav.createWriterFor (out, juce::AudioFormatWriterOptions{}.withSampleRate (sr).withNumChannels (1).withBitsPerSample (32));
                juce::AudioBuffer<float> b (1, (int) (2 * sr));
                b.clear();

                for (int i = 0; i < (int) sr; ++i)
                    b.setSample (0, i, 0.5f * (float) std::sin (juce::MathConstants<double>::twoPi * 220.0 * i / sr));

                w->writeFromAudioSampleBuffer (b, 0, b.getNumSamples());
            }
            SongBuilder sb;
            sb.audioClip (sb.track ("g"), "c1", 0.0, 2.0, ramp, 1.0);
            te.setSong (sb.build());
            te.request ("transport.play", args ({ { "from", 0.0 } }));
            expectLessThan (rms (te.process (0.9), 0.05, 0.8), 0.001f);
        }

        {
            beginTest ("loop playback wraps inside the loop");
            TestEngine te (true);
            SongBuilder sb;
            sb.audioClip (sb.track ("g"), "c1", 0.0, 8.0, tone);
            json::set (sb.loop, "on", true);
            json::set (sb.loop, "start", 0.0);
            json::set (sb.loop, "end", 4.0);
            te.setSong (sb.build());
            te.request ("transport.play", args ({ { "from", 0.0 } }));
            TestEngine::wait (3.0);
            auto status = te.request ("status");
            expect ((bool) status["playing"]);
            expectLessThan ((double) status["beat"], 4.0);
            expectGreaterThan ((double) status["beat"], 0.5);
        }

        {
            beginTest ("render writes the song to a file at the song rate");
            TestEngine te;
            SongBuilder sb;
            sb.audioClip (sb.track ("g"), "c1", 2.0, 2.0, tone);
            te.setSong (sb.build());
            auto file = testRoot().getChildFile ("exports/render.wav");
            auto r = te.request ("render", args ({ { "from", 0.0 }, { "to", 8.0 }, { "file", file.getFullPathName() },
                                                  { "sampleRate", sr } }));
            expect (r.isVoid(), "render replies later");

            for (int i = 0; i < 500 && te.replies.empty(); ++i)
                TestEngine::pump (10);

            expect (! te.replies.empty() && (bool) te.replies.back()["ok"], "render reply");
            expectEquals (te.replies.back()["file"].toString(), file.getFullPathName());
            double rate = 0;
            int bits = 0;
            auto b = readWav (file, &rate, &bits);
            expectEquals (rate, sr);
            expectEquals (bits, 24);
            expectEquals (b.getNumChannels(), 2);
            expectEquals (b.getNumSamples(), (int) (4.0 * sr), "8 beats at 120 bpm, to the sample");

            beginTest ("the render holds the clip at its beat, sample for sample");
            // The tone starts at beat 2 = sample 48000 and stops at beat 4 = sample 96000. It starts
            // at sin 0 = 0, so its first non-zero sample is 48001.
            expectLessThan (peak (b, 0.0, 1.0), 1.0e-6f, "silence before the clip");
            expectEquals (onset (b, 1.0e-3f), (int) sr + 1);
            expectLessThan (peak (b, 2.0, 2.0), 1.0e-6f, "silence after the clip");
            int worst = 0;

            for (int i = (int) sr; i < (int) (2 * sr); ++i)
            {
                auto want = 0.5f * (float) std::sin (juce::MathConstants<double>::twoPi * 440.0 * (i - sr) / sr);

                for (int ch = 0; ch < 2; ++ch)
                    if (std::abs (b.getSample (ch, i) - want) > 1.0e-3f)
                        ++worst;
            }

            expectEquals (worst, 0, "both channels equal the source tone (24-bit tolerance)");

            beginTest ("render from a later beat starts the file there");
            auto part = te.render ("render-part", 3.0, 5.0);
            expectEquals (part.getNumSamples(), (int) sr);
            expectGreaterThan (rms (part, 0.0, 0.45), 0.3f, "the clip's second half plays from sample 0");
            expectLessThan (peak (part, 0.5, 0.5), 1.0e-6f);

            beginTest ("render at another sample rate keeps the length in seconds");
            double rate44 = 0;
            auto b44 = te.render ("render-44k", 0.0, 8.0, 44100.0, &rate44);
            expectEquals (rate44, 44100.0);
            expectEquals (b44.getNumSamples(), (int) (4.0 * 44100.0));
            expectGreaterThan (rms (b44, 1.1, 0.8, 44100.0), 0.3f);

            beginTest ("a float render keeps what is over full scale, a 24-bit one cuts it off");
            SongBuilder loud;

            for (juce::String id : { "a", "b", "c" })
                loud.audioClip (loud.track (id), id + "1", 0.0, 4.0, tone);

            te.setSong (loud.build());
            int cutBits = 0, keptBits = 0;
            auto cut = te.render ("render-loud", 0.0, 4.0, sr, nullptr, &cutBits);
            auto kept = te.render ("render-float", 0.0, 4.0, sr, nullptr, &keptBits, true);
            expectEquals (cutBits, 24);
            expectEquals (keptBits, 32);
            // Three tones of 0.5 on top of each other.
            expectLessThan (peak (cut, 0.0, 2.0), 1.001f);
            expectWithinAbsoluteError (peak (kept, 0.0, 2.0), 1.5f, 1.0e-3f);
        }
    }
};

// Counts the boxes the library opens and closes them: a test would wait for ever on one.
struct BoxWatch : private juce::Timer
{
    BoxWatch() { startTimer (20); }

    int seen = 0;

private:
    void timerCallback() override
    {
        if (juce::ModalComponentManager::getInstance()->cancelAllModalComponents())
            ++seen;
    }
};

class NoWindowTests : public juce::UnitTest
{
public:
    NoWindowTests() : juce::UnitTest ("no window", "kb") {}

    void runTest() override
    {
        // One block is 5 ms: the library keeps no take of 10 ms or less, and wants to say so in a box.
        for (int i = 0; i < 10; ++i)
        {
            const int countIn = i / 5, blocks = i % 5;
            const auto name = juce::String (countIn) + "-" + juce::String (blocks);
            beginTest ("a take stopped at once is answered: count-in " + juce::String (countIn)
                       + ", blocks played " + juce::String (blocks));
            TestEngine te; // driven by hand, so that no other block runs
            SongBuilder sb;
            sb.track ("g", "in1", true);
            te.setSong (sb.build());
            BoxWatch boxes;
            auto file = testRoot().getChildFile ("audio/g-take-at-once-" + name + ".wav");
            juce::Array<juce::var> tracks { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", file.getFullPathName() } }) };
            auto r = te.request ("record.start", args ({ { "from", 8.0 }, { "countInBars", countIn }, { "tracks", tracks } }));
            expect ((bool) r["ok"], json::stringify (r));

            for (int b = 0; b < blocks; ++b)
                te.process (256.0 / sr);

            auto result = te.request ("record.stop");
            expectEquals (boxes.seen, 0, "a box nobody can click");
            expect ((bool) result["ok"], json::stringify (result));

            // 10 ms or less is no take; a longer one is there with its file. Without a count-in
            // that is from the third block on.
            if (countIn == 0)
                expectEquals (json::array (result, "takes").size(), blocks > 2 ? 1 : 0);

            for (const auto& take : json::array (result, "takes"))
                expect ((double) take["seconds"] > 0.01 && juce::File (take["file"].toString()).existsAsFile(),
                        json::stringify (take));

            expect (! te.app->getEdit().getTransport().isRecording(), "still recording");

            // The next take is a whole one.
            auto next = testRoot().getChildFile ("audio/g-take-after-" + name + ".wav");
            juce::Array<juce::var> again { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", next.getFullPathName() } }) };
            r = te.request ("record.start", args ({ { "from", 8.0 }, { "countInBars", 0 }, { "tracks", again } }));
            expect ((bool) r["ok"], json::stringify (r));
            te.process (1.0);
            result = te.request ("record.stop");
            expectEquals (result["takes"].size(), 1);

            if (result["takes"].size() == 1)
                expectWithinAbsoluteError ((double) result["takes"][0]["seconds"], 1.0, 0.05);
        }

        {
            beginTest ("the library opens no box: it is logged, and a question is answered with cancel");
            TestEngine te;
            SongBuilder sb;
            te.setSong (sb.build());
            BoxWatch boxes;
            auto& ui = te.app->getEdit().engine.getUIBehaviour();
            bool ok = true;
            int choice = -1;
            ui.showWarningAlert ("Title", "First line\nsecond line");
            ui.showWarningMessage ("A warning");
            ui.showInfoMessage ("A note");
            ui.showOkCancelAlertBoxAsync ("Title", "Overwrite?", {}, {}, [&] (bool b) { ok = b; });
            ui.showYesNoCancelAlertBoxAsync ("Title", "Save?", {}, {}, {}, [&] (int c) { choice = c; });
            TestEngine::wait (0.2);
            expectEquals (boxes.seen, 0);
            expect (! ok, "ok/cancel is answered with cancel");
            expectEquals (choice, 0, "yes/no/cancel is answered with cancel");
        }
    }
};

class RecordingTests : public juce::UnitTest
{
public:
    RecordingTests() : juce::UnitTest ("recording", "kb") {}

    void runTest() override
    {
        {
            beginTest ("a recorded take holds the input at the right beat");
            TestEngine te (true);
            SongBuilder sb;
            sb.track ("g", "in1", true);
            te.setSong (sb.build());
            te.driver().setInput (0, true, 220.0, 0.3f);
            auto file = testRoot().getChildFile ("audio/g-take-1.wav");
            juce::Array<juce::var> tracks { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", file.getFullPathName() } }) };
            auto r = te.request ("record.start", args ({ { "from", 4.0 }, { "countInBars", 0 }, { "tracks", tracks } }));
            expect ((bool) r["ok"], json::stringify (r));
            TestEngine::wait (1.0);
            expectGreaterThan ((double) file.getSize(), 0.5 * sr * 4, "audio reaches the disk while recording");
            TestEngine::wait (0.5);
            auto result = te.request ("record.stop");
            auto& takes = *result["takes"].getArray();
            expectEquals (takes.size(), 1);

            if (takes.size() == 1)
            {
                expectEquals (takes[0]["file"].toString(), file.getFullPathName());
                expectWithinAbsoluteError ((double) takes[0]["start"], 4.0, 0.05);
                expectWithinAbsoluteError ((double) takes[0]["seconds"], 1.5, 0.05);
            }

            auto b = readWav (file);
            expectWithinAbsoluteError (rms (b, 0.2, 1.0), 0.3f / std::sqrt (2.0f), 0.02f);
            expect (te.app->getEdit().getTransport().isRecording() == false);
            expect (! te.eventsNamed ("recorded").empty(), "recorded event");
        }

        {
            beginTest ("count-in plays one bar before recording starts");
            TestEngine te (true);
            SongBuilder sb;
            sb.track ("g", "in1", true);
            te.setSong (sb.build());
            te.driver().setInput (0, true, 220.0, 0.3f);
            auto file = testRoot().getChildFile ("audio/g-take-2.wav");
            juce::Array<juce::var> tracks { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", file.getFullPathName() } }) };
            te.request ("record.start", args ({ { "from", 8.0 }, { "countInBars", 1 }, { "tracks", tracks } }));
            TestEngine::wait (1.0);
            auto mid = te.request ("status");
            expect ((bool) mid["countIn"], "counting in after 1 s");
            TestEngine::wait (2.0);
            auto result = te.request ("record.stop");
            auto& takes = *result["takes"].getArray();
            expectEquals (takes.size(), 1);

            if (takes.size() == 1)
            {
                // The file also holds the pre-roll (one bar plus half a beat = 4.5 beats); the core
                // starts the clip at the requested beat and offsets the take into the file.
                expectWithinAbsoluteError ((double) takes[0]["start"], 8.0 - 4.5, 0.05);
                expectWithinAbsoluteError ((double) takes[0]["seconds"], 3.0, 0.15);
            }
        }

        // A bar is numerator · 4 / denominator quarter notes, as the core counts it; the pre-roll
        // adds half a Tracktion beat, which in x/8 is an eighth (0.25 quarter).
        auto countInTake = [this] (int num, int den, const juce::String& name, double& countingAt1s, double& countingAt2s)
        {
            TestEngine te (true);
            SongBuilder sb;
            json::set (sb.song, "timeSig", json::pair (num, den));
            sb.track ("g", "in1", true);
            te.setSong (sb.build());
            te.driver().setInput (0, true, 220.0, 0.3f);
            auto file = testRoot().getChildFile ("audio/" + name + ".wav");
            juce::Array<juce::var> tracks { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", file.getFullPathName() } }) };
            auto r = te.request ("record.start", args ({ { "from", 8.0 }, { "countInBars", 1 }, { "tracks", tracks } }));
            expect ((bool) r["ok"], json::stringify (r));
            TestEngine::wait (1.0);
            countingAt1s = (bool) te.request ("status")["countIn"] ? 1.0 : 0.0;
            TestEngine::wait (1.0);
            countingAt2s = (bool) te.request ("status")["countIn"] ? 1.0 : 0.0;
            TestEngine::wait (1.0);
            auto result = te.request ("record.stop");
            std::cerr << num << "/" << den << " count-in result: " << json::stringify (result) << std::endl;
            return result["takes"].size() == 1 ? (double) result["takes"][0]["start"] : -1.0;
        };

        {
            beginTest ("in 6/8 a one-bar count-in is 3 quarter notes long");
            double at1 = 0, at2 = 0;
            auto start = countInTake (6, 8, "g-take-6-8", at1, at2);
            expectEquals (at1, 1.0, "counting in after 1 s");
            expectEquals (at2, 0.0, "the count-in (1.5 s + an eighth) is over after 2 s");
            expectWithinAbsoluteError (start, 8.0 - 3.0 - 0.25, 0.05);
        }

        {
            beginTest ("in 9/8 a one-bar count-in is 4.5 quarter notes long");
            double at1 = 0, at2 = 0;
            auto start = countInTake (9, 8, "g-take-9-8", at1, at2);
            expectEquals (at1, 1.0, "counting in after 1 s");
            expectEquals (at2, 1.0, "still counting in after 2 s (2.25 s + an eighth)");
            expectWithinAbsoluteError (start, 8.0 - 4.5 - 0.25, 0.05);
        }

        {
            beginTest ("loop recording keeps every pass");
            TestEngine te (true);
            SongBuilder sb;
            sb.track ("g", "in1", true);
            json::set (sb.loop, "on", true);
            json::set (sb.loop, "start", 0.0);
            json::set (sb.loop, "end", 4.0);
            te.setSong (sb.build());
            te.driver().setInput (0, true, 220.0, 0.3f);
            auto file = testRoot().getChildFile ("audio/g-take-3.wav");
            juce::Array<juce::var> tracks { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", file.getFullPathName() } }) };
            te.request ("record.start", args ({ { "from", 0.0 }, { "countInBars", 0 }, { "tracks", tracks } }));
            TestEngine::wait (4.6);
            auto result = te.request ("record.stop");
            std::cerr << "loop record result: " << json::stringify (result) << std::endl;
            auto& takes = *result["takes"].getArray();
            expectEquals (takes.size(), 1);

            if (takes.size() == 1)
            {
                expectWithinAbsoluteError ((double) takes[0]["seconds"], 4.6, 0.1);
                expect (takes[0]["loop"].isObject(), "loop range reported");
            }
        }

        {
            beginTest ("a loop under 2 seconds refuses to record and never reports recording");
            TestEngine te (true);
            SongBuilder sb;
            sb.track ("g", "in1", true);
            json::set (sb.loop, "on", true);
            json::set (sb.loop, "start", 0.0);
            json::set (sb.loop, "end", 3.0); // 1.5 s at 120 bpm: Tracktion will not loop-record it
            te.setSong (sb.build());
            te.driver().setInput (0, true, 220.0, 0.3f);
            auto file = testRoot().getChildFile ("audio/g-take-short-loop.wav");
            juce::Array<juce::var> tracks { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", file.getFullPathName() } }) };
            auto r = te.request ("record.start", args ({ { "from", 0.0 }, { "countInBars", 0 }, { "tracks", tracks } }));
            expect (! (bool) r["ok"], "record.start fails: " + json::stringify (r));
            expectEquals (r["error"].toString(),
                          juce::String ("The loop is shorter than 2 seconds. Make it longer or turn the loop off to record."));
            te.app->pollNow();
            TestEngine::wait (0.3);
            expect (! (bool) te.request ("status")["recording"], "status is not recording");

            for (auto& s : te.eventsNamed ("state"))
                expect (! (bool) s["recording"], "a state event said recording: " + json::stringify (s));

            expect (! te.app->getEdit().getTransport().isRecording());
            expect (te.eventsNamed ("recorded").empty(), "no recorded event");
            expect (! file.existsAsFile(), "no take file");

            // The refusal leaves nothing behind: without the loop the same request records.
            json::set (sb.loop, "on", false);
            te.setSong (sb.build());
            auto again = te.request ("record.start", args ({ { "from", 0.0 }, { "countInBars", 0 }, { "tracks", tracks } }));
            expect ((bool) again["ok"], json::stringify (again));
            TestEngine::wait (0.5);
            expectEquals (te.request ("record.stop")["takes"].size(), 1);
        }

        {
            beginTest ("unplugging while recording finalizes the take");
            TestEngine te (true);
            SongBuilder sb;
            sb.track ("g", "in1", true);
            te.setSong (sb.build());
            te.driver().setInput (0, true, 220.0, 0.3f);
            auto file = testRoot().getChildFile ("audio/g-take-4.wav");
            juce::Array<juce::var> tracks { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", file.getFullPathName() } }) };
            te.request ("record.start", args ({ { "from", 0.0 }, { "countInBars", 0 }, { "tracks", tracks } }));
            TestEngine::wait (1.0);
            te.request ("virtual.unplug");
            TestEngine::pump (100);
            auto recorded = te.eventsNamed ("recorded");
            expect (! recorded.empty(), "recorded event after unplug");

            if (! recorded.empty())
            {
                expectEquals (recorded.back()["reason"].toString(), juce::String ("device-lost"));
                expectEquals (recorded.back()["result"]["takes"].size(), 1);
            }

            expect (! (bool) te.request ("status")["recording"]);
            expect (! te.eventsNamed ("device").empty());
            auto refused = te.request ("record.start", args ({ { "from", 0.0 }, { "tracks", tracks } }));
            expect (! (bool) refused["ok"], "no recording while unplugged");
            te.request ("virtual.replug");
            TestEngine::pump (50);
            expect ((bool) te.request ("hello")["deviceOk"]);
        }
    }
};

class AlignmentTests : public juce::UnitTest
{
public:
    AlignmentTests() : juce::UnitTest ("alignment", "kb") {}

    void runTest() override
    {
        beginTest ("a take recorded through a 1000-sample round trip lines up with the song");
        auto click = testRoot().getChildFile ("impulse.wav");
        {
            juce::WavAudioFormat wav;
            std::unique_ptr<juce::OutputStream> out = std::make_unique<juce::FileOutputStream> (click);
            auto w = wav.createWriterFor (out, juce::AudioFormatWriterOptions{}.withSampleRate (sr).withNumChannels (1).withBitsPerSample (32));
            juce::AudioBuffer<float> b (1, (int) (0.5 * sr));
            b.clear();
            b.setSample (0, 0, 0.9f);
            w->writeFromAudioSampleBuffer (b, 0, b.getNumSamples());
        }

        TestEngine te (true, {}, 1000);
        SongBuilder sb;
        sb.audioClip (sb.track ("src", "none"), "imp", 2.0, 1.0, click); // impulse at 1.0 s
        sb.track ("rec", "in1", true);
        te.setSong (sb.build());
        auto file = testRoot().getChildFile ("audio/rec-take-1.wav");
        juce::Array<juce::var> tracks { args ({ { "trackId", "rec" }, { "input", "in1" }, { "file", file.getFullPathName() } }) };
        te.request ("record.start", args ({ { "from", 0.0 }, { "countInBars", 0 }, { "tracks", tracks } }));
        TestEngine::wait (2.0);
        auto result = te.request ("record.stop");
        auto& takes = *result["takes"].getArray();
        expectEquals (takes.size(), 1);

        if (takes.size() == 1)
        {
            auto b = readWav (file);
            int peakIndex = 0;
            float peak = 0.0f;

            for (int i = 0; i < b.getNumSamples(); ++i)
                if (std::abs (b.getSample (0, i)) > peak)
                {
                    peak = std::abs (b.getSample (0, i));
                    peakIndex = i;
                }

            auto songSeconds = (double) takes[0]["start"] * 60.0 / 120.0 + peakIndex / sr;
            std::cerr << "impulse recorded at " << songSeconds << " s (peak " << peak << ")" << std::endl;
            expectGreaterThan (peak, 0.5f);
            expectWithinAbsoluteError (songSeconds, 1.0, 0.002);
        }

        beginTest ("a round trip the driver reports after start, then changes, still lines up the take");
        {
            // JACK learns its latency only once the ports are connected, and it moves with the quantum.
            // A fresh config: Tracktion stores the adjustment, and the test above already set one.
            TestEngine late (true, {}, 1000, [] (Options& o)
            {
                o.virtualLatencyLate = true;
                o.configDir = testRoot().getChildFile ("config-late-latency");
            });
            late.driver().setReportedLatency (600);
            TestEngine::pump (50);
            late.driver().setReportedLatency (1000);
            TestEngine::pump (50);
            SongBuilder s;
            s.audioClip (s.track ("src", "none"), "imp", 2.0, 1.0, click); // impulse at 1.0 s
            s.track ("rec", "in1", true);
            late.setSong (s.build());
            auto f = testRoot().getChildFile ("audio/rec-take-late.wav");
            juce::Array<juce::var> tr { args ({ { "trackId", "rec" }, { "input", "in1" }, { "file", f.getFullPathName() } }) };
            late.request ("record.start", args ({ { "from", 0.0 }, { "countInBars", 0 }, { "tracks", tr } }));
            TestEngine::wait (2.0);
            auto r = late.request ("record.stop");
            expectEquals (r["takes"].size(), 1);

            if (r["takes"].size() == 1)
            {
                auto b = readWav (f);
                int at = 0;
                float best = 0.0f;

                for (int i = 0; i < b.getNumSamples(); ++i)
                    if (std::abs (b.getSample (0, i)) > best)
                    {
                        best = std::abs (b.getSample (0, i));
                        at = i;
                    }

                auto songSeconds = (double) r["takes"][0]["start"] * 60.0 / 120.0 + at / sr;
                std::cerr << "late-latency impulse recorded at " << songSeconds << " s (peak " << best << ")" << std::endl;
                expectGreaterThan (best, 0.5f);
                expectWithinAbsoluteError (songSeconds, 1.0, 0.002);
            }
        }

        beginTest ("an output that comes back with another delay as a take begins still lines it up");
        {
            TestEngine back (true, {}, 1000, [] (Options& o)
            {
                o.virtualLatencyLate = true;
                o.configDir = testRoot().getChildFile ("config-output-back");
            });
            back.driver().setReportedLatency (600);
            TestEngine::pump (50);
            SongBuilder s;
            s.audioClip (s.track ("src", "none"), "imp", 2.0, 1.0, click); // impulse at 1.0 s
            s.track ("rec", "in1", true);
            back.setSong (s.build());
            auto f = testRoot().getChildFile ("audio/rec-take-output-back.wav");
            juce::Array<juce::var> tr { args ({ { "trackId", "rec" }, { "input", "in1" }, { "file", f.getFullPathName() } }) };
            // Both looks of the take see the new connection: a delay read before them is the old one's.
            back.driver().beforeNextLook ([&back]
            {
                back.driver().setOutputPlugged ({}, false);
                back.driver().setReportedLatency (1000);
                back.driver().setOutputPlugged ({}, true);
            });
            const auto started = back.request ("record.start", args ({ { "from", 0.0 }, { "countInBars", 0 }, { "tracks", tr } }));
            expect ((bool) started["ok"], json::stringify (started));
            TestEngine::wait (2.0);
            auto r = back.request ("record.stop");
            expectEquals (r["takes"].size(), 1);

            if (r["takes"].size() == 1)
            {
                auto b = readWav (f);
                int at = 0;
                float best = 0.0f;

                for (int i = 0; i < b.getNumSamples(); ++i)
                    if (std::abs (b.getSample (0, i)) > best)
                    {
                        best = std::abs (b.getSample (0, i));
                        at = i;
                    }

                expectGreaterThan (best, 0.5f);
                expectWithinAbsoluteError ((double) r["takes"][0]["start"] * 60.0 / 120.0 + at / sr, 1.0, 0.002);
            }
        }

        beginTest ("a count-in take through a 1000-sample round trip lines up with the song");
        {
            // A count-in take is punched in again at the pre-roll as Tracktion starts it.
            TestEngine t (true, {}, 1000);
            SongBuilder s;
            s.audioClip (s.track ("src", "none"), "imp", 10.0, 1.0, click); // impulse at 5.0 s
            s.track ("rec", "in1", true);
            t.setSong (s.build());
            auto f = testRoot().getChildFile ("audio/rec-take-count-in.wav");
            juce::Array<juce::var> tr { args ({ { "trackId", "rec" }, { "input", "in1" }, { "file", f.getFullPathName() } }) };
            t.request ("record.start", args ({ { "from", 8.0 }, { "countInBars", 1 }, { "tracks", tr } }));
            TestEngine::wait (4.5);
            auto r = t.request ("record.stop");
            expectEquals (r["takes"].size(), 1);

            if (r["takes"].size() == 1)
            {
                auto b = readWav (f);
                int at = 0;
                float best = 0.0f;

                for (int i = 0; i < b.getNumSamples(); ++i)
                    if (std::abs (b.getSample (0, i)) > best)
                    {
                        best = std::abs (b.getSample (0, i));
                        at = i;
                    }

                auto songSeconds = (double) r["takes"][0]["start"] * 60.0 / 120.0 + at / sr;
                std::cerr << "count-in impulse recorded at " << songSeconds << " s (peak " << best << ")" << std::endl;
                expectGreaterThan (best, 0.5f);
                expectWithinAbsoluteError ((double) r["takes"][0]["start"], 8.0 - 4.5, 0.002);
                expectWithinAbsoluteError (songSeconds, 5.0, 0.002);
            }
        }

        beginTest ("loop recording after a count-in keeps the pre-roll before the passes");
        TestEngine te2 (true);
        SongBuilder sb2;
        sb2.track ("g", "in1", true);
        json::set (sb2.loop, "on", true);
        json::set (sb2.loop, "start", 8.0);
        json::set (sb2.loop, "end", 12.0);
        te2.setSong (sb2.build());
        te2.driver().setInput (0, true, 220.0, 0.3f);
        auto file2 = testRoot().getChildFile ("audio/g-take-9.wav");
        juce::Array<juce::var> tracks2 { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", file2.getFullPathName() } }) };
        te2.request ("record.start", args ({ { "from", 8.0 }, { "countInBars", 1 }, { "tracks", tracks2 } }));
        TestEngine::wait (6.0);
        auto result2 = te2.request ("record.stop");
        std::cerr << "loop+count-in result: " << json::stringify (result2) << std::endl;
        auto& takes2 = *result2["takes"].getArray();
        expectEquals (takes2.size(), 1);

        if (takes2.size() == 1)
        {
            expect (takes2[0]["loop"].isObject(), "loop reported");
            expectLessThan ((double) takes2[0]["start"], 8.0);
        }

        beginTest ("a master limiter keeps a take on the same sample");
        // The limiter's lookahead is latency on the master: the same round trip must land the
        // impulse where it lands without it.
        auto recordImpulse = [&] (bool limiter, const juce::String& name)
        {
            TestEngine t (true, {}, 1000);
            SongBuilder s;
            s.audioClip (s.track ("src", "none"), "imp", 2.0, 1.0, click); // impulse at 1.0 s
            s.track ("rec", "in1", true);

            if (limiter)
                s.effect (s.masterEffects, "limiter");

            t.setSong (s.build());
            auto f = testRoot().getChildFile ("audio/" + name + ".wav");
            juce::Array<juce::var> tr { args ({ { "trackId", "rec" }, { "input", "in1" }, { "file", f.getFullPathName() } }) };
            t.request ("record.start", args ({ { "from", 0.0 }, { "countInBars", 0 }, { "tracks", tr } }));
            TestEngine::wait (2.0);
            auto r = t.request ("record.stop");

            if (r["takes"].size() != 1)
                return -1.0;

            auto b = readWav (f);
            int at = 0;
            float best = 0.0f;

            for (int i = 0; i < b.getNumSamples(); ++i)
                if (std::abs (b.getSample (0, i)) > best)
                {
                    best = std::abs (b.getSample (0, i));
                    at = i;
                }

            return (double) r["takes"][0]["start"] * 60.0 / 120.0 * sr + at; // song sample
        };

        const auto plain = recordImpulse (false, "align-plain");
        const auto limited = recordImpulse (true, "align-limited");
        std::cerr << "impulse recorded at song sample " << plain << " without a master limiter, "
                  << limited << " with one" << std::endl;
        expectGreaterThan (plain, 0.0);
        expectWithinAbsoluteError (limited, plain, 1.0);

        beginTest ("a master limiter keeps a render's length and onset");
        auto tone = writeTone ("align-tone.wav", 4.0, 440.0, 0.5f);
        TestEngine r;
        SongBuilder rs;
        rs.audioClip (rs.track ("g"), "c1", 2.0, 2.0, tone); // beat 2 = sample 48000
        rs.effect (rs.masterEffects, "limiter");
        r.setSong (rs.build());
        auto rendered = r.render ("align-limited", 0.0, 8.0);
        expectEquals (rendered.getNumSamples(), (int) (4.0 * sr));
        expectEquals (onset (rendered, 1.0e-3f), (int) sr + 1, "sin 0 = 0: the first non-zero sample is 48001");

        // What the limiter holds back is taken off the start of the file, and what plays there with it.
        auto fromTheStart = [&] (const juce::String& name, bool drums, bool onMaster, bool onTrack)
        {
            TestEngine t;
            SongBuilder s;

            if (drums)
                s.drumClip (s.track ("d", "midi"), "dc1", 0.0, 4.0, { { 0.0, "kick", 100 } });
            else
                s.audioClip (s.track ("g"), "c1", 0.0, 4.0, tone);

            auto& other = s.track ("other");

            if (onTrack)
                s.effect (*other["effects"].getArray(), "limiter");

            if (onMaster)
                s.effect (s.masterEffects, "limiter", { { "ceiling", 0.0 } });

            t.setSong (s.build());
            return t.render (name, 0.0, 2.0);
        };

        for (const bool drums : { false, true })
        {
            const juce::String what (drums ? "a hit" : "a clip");
            auto free = fromTheStart ("start-plain", drums, false, false);

            for (const bool master : { true, false })
            {
                beginTest (what + " at the start of a render is whole with a limiter on "
                           + (master ? "the master" : "another track"));
                auto held = fromTheStart ("start-held", drums, master, ! master);
                int wrong = 0, last = -1;

                for (int i = 0; i < (int) (0.5 * sr); ++i)
                    if (std::abs (free.getSample (0, i) - held.getSample (0, i)) > 1.0e-4f)
                    {
                        ++wrong;
                        last = i;
                    }

                std::cerr << what << (master ? ", master" : ", track") << ": " << wrong
                          << " samples differ, the last is " << last << std::endl;
                expectEquals (wrong, 0);
            }
        }
    }
};

static SocketTests socketTests;
// ACC-B: a take must keep every block from its start, whatever the message thread is doing.
// Manual mode makes "the message thread is late" exact: blocks are rendered before the
// message loop runs again, as under CPU load.
class TakeStartTests : public juce::UnitTest
{
public:
    TakeStartTests() : juce::UnitTest ("take start", "kb") {}

    void runTest() override
    {
        constexpr int lateBlocks = 10;
        const double lateSeconds = lateBlocks * 256 / sr;
        const auto recordArgs = [] (const juce::File& file)
        {
            juce::Array<juce::var> tracks { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", file.getFullPathName() } }) };
            return args ({ { "from", 0.0 }, { "countInBars", 0 }, { "tracks", tracks } });
        };
        const auto song = [] (bool armed, bool extraClip)
        {
            SongBuilder sb;
            sb.track ("g", "in1", armed);
            auto& o = sb.track ("o", "none");

            if (extraClip)
                sb.audioClip (o, "c1", 2.0, 1.0, writeTone ("take-start-extra.wav", 1.0, 330.0, 0.1f));

            return sb.build();
        };
        // The audio thread runs ahead, then the message thread catches up and the take goes on.
        const auto lateThenOn = [lateSeconds] (TestEngine& te, double seconds)
        {
            te.driver().processManual ((int) (lateSeconds * sr));
            TestEngine::pump (5);

            for (int i = 0; i < (int) (seconds * 10); ++i)
                te.process (0.1);
        };
        const auto checkWhole = [this] (const juce::var& result, const juce::File& file, double expected)
        {
            std::cerr << "take result: " << json::stringify (result) << " frames " << readWav (file).getNumSamples() << std::endl;
            expectEquals (result["takes"].size(), 1);

            if (result["takes"].size() == 1)
            {
                expectWithinAbsoluteError ((double) result["takes"][0]["seconds"], expected, 0.03, "every block is in the take");
                expectWithinAbsoluteError ((double) readWav (file).getNumSamples() / sr, expected, 0.03, "every block is in the file");
            }
        };

        {
            beginTest ("a take started straight after the arm keeps every block");
            TestEngine te;
            te.setSong (song (false, false));
            te.process (0.1);
            te.setSong (song (true, false)); // no message-loop turn between the arm and the take
            te.driver().setInput (0, true, 440.0, 0.3f);
            auto file = testRoot().getChildFile ("audio/take-start-1.wav");
            auto r = te.request ("record.start", recordArgs (file));
            expect ((bool) r["ok"], json::stringify (r));
            lateThenOn (te, 1.5);
            checkWhole (te.request ("record.stop"), file, lateSeconds + 1.5);
        }

        {
            beginTest ("a take started while playing keeps every block");
            TestEngine te;
            te.setSong (song (true, false));
            te.process (0.1);
            te.request ("transport.play", args ({ { "from", 0.0 } }));
            te.process (0.5);
            te.driver().setInput (0, true, 440.0, 0.3f);
            auto file = testRoot().getChildFile ("audio/take-start-2.wav");
            auto r = te.request ("record.start", recordArgs (file));
            expect ((bool) r["ok"], json::stringify (r));
            lateThenOn (te, 1.5);
            checkWhole (te.request ("record.stop"), file, lateSeconds + 1.5);
        }

        {
            beginTest ("a song change in the first second of a take keeps every block");
            TestEngine te;
            te.setSong (song (true, false));
            te.process (0.1);
            te.driver().setInput (0, true, 440.0, 0.3f);
            auto file = testRoot().getChildFile ("audio/take-start-3.wav");
            auto r = te.request ("record.start", recordArgs (file));
            expect ((bool) r["ok"], json::stringify (r));
            te.process (0.3);
            te.setSong (song (true, true));
            lateThenOn (te, 1.0);
            checkWhole (te.request ("record.stop"), file, 0.3 + lateSeconds + 1.0);
        }

        {
            beginTest ("loop recording keeps every pass when the message thread is late");
            TestEngine te;
            auto looped = [] (bool armed)
            {
                SongBuilder sb;
                sb.track ("g", "in1", armed);
                json::set (sb.loop, "on", true);
                json::set (sb.loop, "start", 0.0);
                json::set (sb.loop, "end", 4.0); // 2 s
                return sb.build();
            };
            te.setSong (looped (false));
            te.process (0.1);
            te.setSong (looped (true));
            te.driver().setInput (0, true, 440.0, 0.3f);
            auto file = testRoot().getChildFile ("audio/take-start-4.wav");
            auto r = te.request ("record.start", recordArgs (file));
            expect ((bool) r["ok"], json::stringify (r));
            lateThenOn (te, 1.9);
            lateThenOn (te, 2.0); // late again just after the loop point
            auto result = te.request ("record.stop");
            std::cerr << "loop take result: " << json::stringify (result) << std::endl;
            expectEquals (result["takes"].size(), 1);

            if (result["takes"].size() == 1)
                expectWithinAbsoluteError ((double) result["takes"][0]["seconds"], 2 * lateSeconds + 3.9, 0.03, "every pass is in the take");
        }

        // Realtime from here: the audio thread runs on while the message thread is held, as under
        // load (manual mode cannot place a count-in: Tracktion waits for the audio thread there).
        for (int busy = 0; busy < 2; ++busy)
        {
            beginTest (busy == 0 ? "a take armed and started back to back keeps every block (realtime)"
                                 : "a take armed and started back to back keeps every block while the message thread is busy");
            TestEngine te (true);
            te.setSong (song (false, false));
            TestEngine::pump (20);
            te.setSong (song (true, false));
            te.driver().setInput (0, true, 440.0, 0.3f);
            auto file = testRoot().getChildFile ("audio/take-start-rt-" + juce::String (busy) + ".wav");
            auto r = te.request ("record.start", recordArgs (file));
            expect ((bool) r["ok"], json::stringify (r));

            if (busy == 1)
                juce::Thread::sleep (300);

            TestEngine::wait (1.0);
            auto result = te.request ("record.stop");
            std::cerr << "realtime take result: " << json::stringify (result) << std::endl;
            expectEquals (result["takes"].size(), 1);

            if (result["takes"].size() == 1)
                expectWithinAbsoluteError ((double) result["takes"][0]["seconds"], busy == 1 ? 1.3 : 1.0, 0.1);
        }

        // The file starts one pre-roll (count-in bar + half a beat) before `from` (the core's rule).
        for (int busy = 0; busy < 2; ++busy)
        {
            beginTest (busy == 0 ? "a count-in take starts at the pre-roll"
                                 : "a count-in take starts at the pre-roll while the message thread is busy");
            TestEngine te (true);
            SongBuilder sb;
            sb.track ("g", "in1", true);
            te.setSong (sb.build());
            TestEngine::pump (20);
            te.driver().setInput (0, true, 440.0, 0.3f);
            auto file = testRoot().getChildFile ("audio/take-start-ci-" + juce::String (busy) + ".wav");
            juce::Array<juce::var> tracks { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", file.getFullPathName() } }) };
            auto r = te.request ("record.start", args ({ { "from", 8.0 }, { "countInBars", 1 }, { "tracks", tracks } }));
            expect ((bool) r["ok"], json::stringify (r));

            if (busy == 1)
                juce::Thread::sleep (300);

            TestEngine::wait (busy == 1 ? 2.7 : 3.0);
            auto result = te.request ("record.stop");
            std::cerr << "count-in take result: " << json::stringify (result) << std::endl;
            expectEquals (result["takes"].size(), 1);

            if (result["takes"].size() == 1)
            {
                expectWithinAbsoluteError ((double) result["takes"][0]["start"], 8.0 - 4.5, 0.002, "the file starts at the pre-roll");
                expectWithinAbsoluteError ((double) result["takes"][0]["seconds"], 3.0, 0.15);
            }
        }
    }
};

// ACC-A: transport.play straight after the song.set that added a clip plays it from its first
// sample. The file is new each time, as when the core pastes a fresh clip.
class PlayStartTests : public juce::UnitTest
{
public:
    PlayStartTests() : juce::UnitTest ("play start", "kb") {}

    void runTest() override
    {
        constexpr int burstFrames = 960; // 20 ms at 48 kHz
        const auto burstFile = [] (const juce::String& name)
        {
            juce::AudioBuffer<float> b (1, (int) (0.5 * sr));
            b.clear();

            for (int i = 0; i < burstFrames; ++i)
                b.setSample (0, i, 0.5f * (float) std::sin (juce::MathConstants<double>::twoPi * 1000.0 * i / sr));

            return writeBuffer (name + "-" + juce::String (juce::Time::currentTimeMillis()) + ".wav", b);
        };
        // Frames from the first to the last audible sample, the way the acceptance test counts.
        const auto soundLength = [] (const juce::AudioBuffer<float>& b)
        {
            const auto first = onset (b, 1.0e-4f);
            int last = first;

            for (int i = std::max (0, first); i < b.getNumSamples(); ++i)
                for (int ch = 0; ch < b.getNumChannels(); ++ch)
                    if (std::abs (b.getSample (ch, i)) > 1.0e-4f)
                        last = i;

            return first < 0 ? 0 : last - first + 1;
        };
        const auto burstSong = [] (const juce::File& file)
        {
            SongBuilder sb;
            sb.audioClip (sb.track ("g"), "c1", 0.0, 1.0, file);
            return sb.build();
        };

        {
            beginTest ("a clip played straight after the song.set that added it keeps its first block");
            TestEngine te;
            te.setSong (SongBuilder().build());
            te.process (0.1);
            te.setSong (burstSong (burstFile ("play-start-manual")));
            te.request ("transport.play", args ({ { "from", 0.0 } }));
            auto out = te.process (0.4);
            std::cerr << "manual burst onset " << onset (out, 1.0e-4f) << " length " << soundLength (out) << std::endl;
            expectEquals (onset (out, 1.0e-4f), 1, "the burst starts at the play start");
            expectGreaterOrEqual (soundLength (out), burstFrames - 2);
        }

        {
            beginTest ("a clip played straight after the song.set that added it keeps its first block (realtime)");
            TestEngine te (true);
            te.setSong (SongBuilder().build());
            TestEngine::wait (0.2);
            auto capture = testRoot().getChildFile ("play-start-capture.wav");
            expect (te.driver().startCapture (capture));
            te.setSong (burstSong (burstFile ("play-start-rt")));
            te.request ("transport.play", args ({ { "from", 0.0 } }));
            TestEngine::wait (0.4);
            te.request ("transport.stop");
            te.driver().stopCapture();
            auto out = readWav (capture);
            std::cerr << "realtime burst length " << soundLength (out) << std::endl;
            expectGreaterOrEqual (soundLength (out), burstFrames - 2);
        }

        {
            beginTest ("a drum note at beat 0 played straight after the song.set that added it is whole");
            SongBuilder sb;
            sb.drumClip (sb.track ("d", "midi"), "dc1", 0.0, 4.0, { { 0.0, "kick", 100 } });
            const auto song = sb.build();
            TestEngine te;
            te.setSong (SongBuilder().build());
            te.process (0.1);
            te.setSong (song);
            te.request ("transport.play", args ({ { "from", 0.0 } }));
            auto out = te.process (0.4);
            te.request ("transport.stop");
            auto ref = te.render ("play-start-kick", 0.0, 1.0);
            const auto at = onset (out, 1.0e-4f), refAt = onset (ref, 1.0e-4f);
            std::cerr << "kick onset played " << at << " rendered " << refAt << std::endl;
            expectEquals (at, refAt, "the kick starts where the render has it");
            expectWithinAbsoluteError (peak (out, 0.0, 0.05), peak (ref, 0.0, 0.05), 0.01f, "its attack is all there");
        }
    }
};

// A computer that is late with one callback must not leave a hole in what the virtual device plays:
// the tests and the package checks measure sound on it to the sample.
class SlowCallbackTests : public juce::UnitTest
{
public:
    SlowCallbackTests() : juce::UnitTest ("slow callback", "kb") {}

    void runTest() override
    {
        // Every sample says where it stands in the clip.
        constexpr int frames = 48000;
        juce::AudioBuffer<float> ramp (1, frames);

        for (int i = 0; i < frames; ++i)
            ramp.setSample (0, i, (float) (i + 1) / (float) frames);

        const auto file = writeBuffer ("slow-callback-ramp.wav", ramp);

        // Plays the clip while one callback takes far too long. How far behind its own first
        // sample does its last one come?
        const auto framesLost = [&] (std::optional<double> cpuLimit)
        {
            TestEngine te;
            auto& dm = te.app->getEngine().getDeviceManager();

            if (cpuLimit)
                dm.setCpuLimitBeforeMuting (*cpuLimit);

            SongBuilder sb;
            sb.audioClip (sb.track ("g"), "c1", 0.0, 2.0, file);
            te.setSong (sb.build());
            LateOnce late;
            dm.deviceManager.addAudioCallback (&late);
            te.request ("transport.play", args ({ { "from", 0.0 } }));
            const auto out = te.process (1.5);
            dm.deviceManager.removeAudioCallback (&late);
            expect (late.wasLate, "one callback was late");
            const auto first = onset (out, 1.0e-6f);
            int last = first;

            for (int i = std::max (0, first); i < out.getNumSamples(); ++i)
                if (std::abs (out.getSample (0, i)) > 1.0e-6f)
                    last = i;

            return last - first + 1 - frames;
        };

        beginTest ("one late callback leaves no hole on the virtual device");
        expectWithinAbsoluteError (framesLost ({}), 0, 2);

        beginTest ("with Tracktion's own limit it leaves at least one silent block");
        expectGreaterOrEqual (framesLost (0.98), 256);
    }

private:
    struct LateOnce : juce::AudioIODeviceCallback
    {
        void audioDeviceIOCallbackWithContext (const float* const*, int, float* const* out, int numOut, int numFrames,
                                               const juce::AudioIODeviceCallbackContext&) override
        {
            for (int ch = 0; ch < numOut; ++ch)
                if (out[ch] != nullptr)
                    juce::FloatVectorOperations::clear (out[ch], numFrames);

            if (++calls == 40)
            {
                juce::Thread::sleep (80);
                wasLate = true;
            }
        }

        void audioDeviceAboutToStart (juce::AudioIODevice*) override {}
        void audioDeviceStopped() override {}

        int calls = 0;
        bool wasLate = false;
    };
};

// The render thread reads the live Edit, so a song.set during an export must wait for it.
class ExportHoldTests : public juce::UnitTest
{
public:
    ExportHoldTests() : juce::UnitTest ("song during export", "kb") {}

    void runTest() override
    {
        auto low = writeTone ("hold-low.wav", 2.0, 220.0, 0.3f);
        auto high = writeTone ("hold-high.wav", 2.0, 880.0, 0.3f);
        SongBuilder sb;
        sb.audioClip (sb.track ("a"), "ca", 0.0, 4.0, low);   // 0..2 s
        auto& b = sb.track ("b");
        sb.audioClip (b, "cb", 8.0, 4.0, high);               // 4..6 s
        sb.effect (b, "compressor");
        const auto both = sb.build();
        SongBuilder onlyA;
        onlyA.audioClip (onlyA.track ("a"), "ca", 0.0, 4.0, low);
        const auto withoutB = onlyA.build();

        beginTest ("a song.set during an export answers ok at once and the export keeps the song it started with");
        TestEngine te;
        te.setSong (both);
        auto file = testRoot().getChildFile ("exports/hold.wav");
        te.replies.clear();
        auto r = te.request ("render", args ({ { "from", 0.0 }, { "to", 480.0 }, { "file", file.getFullPathName() },
                                              { "sampleRate", sr } })); // 4 minutes: still running below
        expect (r.isVoid(), "render replies later");
        auto set = te.setSong (withoutB);
        expect ((bool) set["ok"], json::stringify (set));
        expect (te.replies.empty(), "the export is still running");
        expect (te.app->getMirror().findTrack ("b") != nullptr, "the Edit is left alone until the export ends");

        auto play = te.request ("transport.play", args ({ { "from", 0.0 } }));
        juce::Array<juce::var> tracks { args ({ { "trackId", "a" }, { "input", "in1" },
                                                { "file", testRoot().getChildFile ("audio/hold-take.wav").getFullPathName() } }) };
        auto rec = te.request ("record.start", args ({ { "from", 0.0 }, { "countInBars", 0 }, { "tracks", tracks } }));
        std::cerr << "during the export: play " << json::stringify (play) << " record.start " << json::stringify (rec)
                  << " status " << json::stringify (te.request ("status")) << std::endl;

        for (int i = 0; i < 6000 && te.replies.empty(); ++i)
            TestEngine::pump (10);

        std::cerr << "after the export: status " << json::stringify (te.request ("status")) << std::endl;

        expect (! te.replies.empty() && (bool) te.replies.back()["ok"], "render reply");
        auto out = readWav (file);
        expectGreaterThan (rms (out, 0.1, 1.5), 0.05f, "track a is in the export");
        expectGreaterThan (rms (out, 4.1, 1.5), 0.05f, "track b is in the export: it was in the song when the export started");

        beginTest ("after the export the held song is live");
        expect (te.app->getMirror().findTrack ("b") == nullptr, "track b is gone");
        expect (te.app->getMirror().findTrack ("a") != nullptr);
        te.request ("transport.play", args ({ { "from", 8.0 } }));
        expectLessThan (rms (te.process (1.0), 0.1, 0.8), 0.001f, "track b no longer plays");
        te.request ("transport.stop");
        TestEngine::pump();
        te.request ("transport.play", args ({ { "from", 0.0 } }));
        expectGreaterThan (rms (te.process (1.0), 0.1, 0.8), 0.05f, "track a still plays");
        te.request ("transport.stop");
    }
};

// When the sound server shuts the client down, the take is saved and the engine exits
// non-zero, so its unit starts it again.
class ServerLostTests : public juce::UnitTest
{
public:
    ServerLostTests() : juce::UnitTest ("server lost", "kb") {}

    void runTest() override
    {
        beginTest ("a sound server shutdown saves the take and exits with code 1");
        TestEngine te;
        int exitCode = -1;
        te.app->onExit = [&exitCode] (int code) { exitCode = code; };
        SongBuilder sb;
        sb.track ("g", "in1", true);
        te.setSong (sb.build());
        te.driver().setInput (0, true, 440.0, 0.3f);
        auto file = testRoot().getChildFile ("audio/server-lost.wav");
        juce::Array<juce::var> tracks { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", file.getFullPathName() } }) };
        expect ((bool) te.request ("record.start", args ({ { "from", 0.0 }, { "countInBars", 0 }, { "tracks", tracks } }))["ok"]);
        te.process (1.0);
        te.events.clear();
        te.driver().loseServer();
        TestEngine::wait (1.0);

        auto recorded = te.eventsNamed ("recorded");
        expectEquals ((int) recorded.size(), 1, "the take is saved");

        if (recorded.size() == 1)
        {
            expectEquals (recorded[0]["reason"].toString(), juce::String ("device-lost"));
            expectEquals (recorded[0]["result"]["takes"].size(), 1);
        }

        auto device = te.eventsNamed ("device");
        expect (! device.empty() && ! (bool) device.back()["ok"], "the core is told the device is gone");
        expectEquals (exitCode, 1, "the engine exits non-zero");
    }
};

// The acceptance tests' alignment check, with no cable (round trip 0): the take against what the
// engine monitored, a marker clip as the song clock. Driver frames put the take, the outputs and
// the input's real onset on one axis, so each part of an error can be told apart.
class MonitorGeometryTests : public juce::UnitTest
{
public:
    MonitorGeometryTests() : juce::UnitTest ("monitor geometry", "kb") {}

    void runTest() override
    {
        juce::AudioBuffer<float> b (1, (int) (0.5 * sr));
        b.clear();

        for (int i = 0; i < 960; ++i)
            b.setSample (0, i, 0.5f * (float) std::sin (juce::MathConstants<double>::twoPi * 1000.0 * i / sr));

        auto burst = writeBuffer ("geometry-marker.wav", b);

        for (auto [countIn, limiter] : { std::pair { 0, false }, std::pair { 1, false }, std::pair { 0, true } })
        {
            beginTest ("count-in " + juce::String (countIn) + (limiter ? ", master limiter" : "")
                       + ": with no round trip a take sits where its input arrived");
            TestEngine te (true);
            SongBuilder sb;

            if (limiter)
                sb.effect (sb.masterEffects, "limiter");

            json::set (sb.track ("g", "in1", true), "pan", 1.0);
            sb.sessionTracks["g"].getDynamicObject()->setProperty ("monitor", true);
            auto& m = sb.track ("m", "none");
            json::set (m, "pan", -1.0);
            sb.audioClip (m, "mk", 8.25, 1.0, burst);
            te.setSong (sb.build());
            TestEngine::wait (0.3);
            const auto tag = juce::String (countIn) + (limiter ? "-limiter" : "");
            auto capFile = testRoot().getChildFile ("geometry-capture-" + tag + ".wav");
            expect (te.driver().startCapture (capFile));
            auto take = testRoot().getChildFile ("audio/geometry-take-" + tag + ".wav");
            juce::Array<juce::var> tracks { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", take.getFullPathName() } }) };
            expect ((bool) te.request ("record.start", args ({ { "from", 8.0 }, { "countInBars", countIn }, { "tracks", tracks } }))["ok"]);

            for (int i = 0; i < 2000 && (double) te.request ("status")["beat"] < 8.6; ++i)
                TestEngine::wait (0.002);

            te.driver().setInput (0, true, 440.0, 0.3f);
            TestEngine::wait (0.6);
            auto r = te.request ("record.stop");
            te.driver().stopCapture();
            te.driver().setInput (0, false, 440.0, 0.0f);
            expectEquals (r["takes"].size(), 1);

            if (r["takes"].size() != 1)
                continue;

            auto cap = readWav (capFile);
            auto rec = readWav (take);
            int markerAt = -1, monitorAt = -1;

            for (int i = 0; i < cap.getNumSamples() && markerAt < 0; ++i)
                if (std::abs (cap.getSample (0, i) - cap.getSample (1, i)) > 1.0e-4f)
                    markerAt = i;

            for (int i = std::max (0, markerAt + 1000); i < cap.getNumSamples() && monitorAt < 0; ++i)
                if (std::abs (cap.getSample (1, i)) > 1.0e-4f)
                    monitorAt = i;

            const int takeAt = onset (rec, 1.0e-4f);
            const auto captureStart = te.driver().getCaptureStartFrame();
            const auto inputFrame = te.driver().getInputOnsetFrame (0);
            // The marker's first non-zero sample is its sample 1, at beat 8.25 = 4.125 s.
            const auto markerFrame = captureStart + markerAt - 1;
            const auto songAt = [markerFrame] (int64_t frame) { return 4.125 + (double) (frame - markerFrame) / sr; };
            const double takeSong = (double) r["takes"][0]["start"] * 0.5 + takeAt / sr;
            const auto vsInput = juce::roundToInt ((takeSong - songAt (inputFrame)) * sr);
            const auto monitorDelay = (int) (captureStart + monitorAt - inputFrame);
            const auto vsMonitor = juce::roundToInt ((takeSong - songAt (captureStart + monitorAt)) * sr);
            std::cerr << "geometry count-in " << countIn << (limiter ? " limiter" : "") << ": take start " << (double) r["takes"][0]["start"]
                      << " take vs input " << vsInput << " monitor delay " << monitorDelay
                      << " take vs monitor " << vsMonitor << std::endl;
            expect (markerAt >= 0 && monitorAt >= 0 && takeAt >= 0 && inputFrame >= 0, "every onset found");
            expectWithinAbsoluteError (vsInput, 0, 3, "the take sits where its input arrived");
        }
    }
};

// Tracktion takes a posted start as a callback begins and a posted position further down, once the
// inputs have placed the block. This keeps one callback between the two until a take posted both.
struct StartInsideCallback : te::InputDeviceInstance::Consumer, te::TransportControl::Listener
{
    // Message thread: the last call before a take posts its start.
    void recordingAboutToStart (te::InputDeviceInstance& input, te::EditItemID) override
    {
        context = &input.context;
        input.addConsumer (this);
        inside.wait (2000);
    }

    // Audio thread.
    void acceptInputBuffer (choc::buffer::ChannelArrayView<float>) override
    {
        if (done)
            return;

        done = true;
        inside.signal();

        for (int i = 0; i < 2000 && ! context->isPlayPending(); ++i)
            juce::Thread::sleep (1);

        startWasPosted = context->isPlayPending();
    }

    te::EditPlaybackContext* context = nullptr;
    juce::WaitableEvent inside;
    bool done = false;
    std::atomic<bool> startWasPosted { false };
};

// Fills over half of the time of every callback, on one core with an audio thread that gives way: a
// new playback context often has to wait for a callback, and goes on the very moment that lets it.
// Also reads how far ahead of the stream a context counts its samples.
struct BusyCallbacks : te::InputDeviceInstance::Consumer
{
    explicit BusyCallbacks (te::DeviceManager& d) : dm (d)
    {
        sched_getaffinity (0, sizeof (allCores), &allCores);
        CPU_ZERO (&oneCore);
        CPU_SET (sched_getcpu(), &oneCore);
        sched_setaffinity (0, sizeof (oneCore), &oneCore);
    }

    ~BusyCallbacks() override { sched_setaffinity (0, sizeof (allCores), &allCores); }

    void acceptInputBuffer (choc::buffer::ChannelArrayView<float>) override
    {
        const auto end = juce::Time::getMillisecondCounterHiRes() + 1.5;

        if (! std::exchange (givesWay, true))
        {
            sched_setaffinity (0, sizeof (oneCore), &oneCore);
            setpriority (PRIO_PROCESS, (id_t) syscall (SYS_gettid), 19);
        }

        if (auto* context = asked.exchange (nullptr))
        {
            distance = context->getSyncPoint()->referenceSamplePosition - std::llround (dm.getCurrentStreamTime() * sr);
            answered.signal();
        }

        while (juce::Time::getMillisecondCounterHiRes() < end) {}
    }

    te::DeviceManager& dm;
    cpu_set_t allCores, oneCore;
    bool givesWay = false;
    std::atomic<te::EditPlaybackContext*> asked { nullptr };
    std::atomic<int64_t> distance { 0 };
    juce::WaitableEvent answered;
};

// The record adjustment must hold at every block size and round trip, for plain and count-in
// takes alike: an impulse through the cable must come back on its song sample.
class AlignmentMatrixTests : public juce::UnitTest
{
public:
    AlignmentMatrixTests() : juce::UnitTest ("alignment matrix", "kb") {}

    void runTest() override
    {
        juce::AudioBuffer<float> b (1, (int) (0.5 * sr));
        b.clear();
        b.setSample (0, 0, 0.9f);
        const auto click = writeBuffer ("matrix-impulse.wav", b);

        for (int block : { 128, 256, 1024 })
            for (int roundTrip : { block, 2 * block, 3000 })
            {
                const auto name = juce::String (block) + "-" + juce::String (roundTrip);
                beginTest ("block " + juce::String (block) + ", round trip " + juce::String (roundTrip));
                TestEngine t (true, {}, roundTrip, [&] (Options& o)
                {
                    o.blockSize = block;
                    o.configDir = testRoot().getChildFile ("config-matrix-" + name);
                });

                const auto plain = errorFor (t, click, 0.0, 0, "matrix-plain-" + name);
                const auto countIn = errorFor (t, click, 8.0, 1, "matrix-count-in-" + name);
                std::cerr << "block " << block << " round trip " << roundTrip << ": plain " << plain
                          << " count-in " << countIn << " samples" << std::endl;
                expectWithinAbsoluteError (plain, 0, 3, "plain take");
                expectWithinAbsoluteError (countIn, 0, 3, "count-in take");
            }

        beginTest ("a count-in take from the song start (pre-roll below zero)");
        TestEngine t (true, {}, 512, [] (Options& o) { o.configDir = testRoot().getChildFile ("config-matrix-zero"); });
        const auto fromZero = errorFor (t, click, 0.0, 1, "matrix-count-in-zero");
        std::cerr << "count-in from beat 0: " << fromZero << " samples" << std::endl;
        expectWithinAbsoluteError (fromZero, 0, 3);

        // JACK can run a smaller period than the engine prepared for: Tracktion is then called
        // with the smaller block, and no take may move. Over half the prepared block and up to it
        // behave differently in Tracktion (see recordAdjustment).
        for (auto [prepared, callback, roundTrip] : { std::tuple { 256, 128, 512 }, std::tuple { 256, 192, 512 },
                                                      std::tuple { 1024, 128, 3000 }, std::tuple { 1024, 768, 3000 } })
        {
            const auto name = juce::String (prepared) + "-" + juce::String (callback);
            beginTest ("prepared for " + juce::String (prepared) + ", called with " + juce::String (callback)
                       + ", round trip " + juce::String (roundTrip));
            TestEngine s (true, {}, roundTrip, [&] (Options& o)
            {
                o.blockSize = prepared;
                o.configDir = testRoot().getChildFile ("config-matrix-short-" + name);
            });
            s.driver().setCallbackBlock (callback);
            const auto plain = errorFor (s, click, 0.0, 0, "matrix-short-plain-" + name);
            const auto countIn = errorFor (s, click, 8.0, 1, "matrix-short-count-in-" + name);
            std::cerr << "prepared " << prepared << " called with " << callback << " round trip " << roundTrip
                      << ": plain " << plain << " count-in " << countIn << " samples" << std::endl;
            expectWithinAbsoluteError (plain, 0, 3, "plain take");
            expectWithinAbsoluteError (countIn, 0, 3, "count-in take");
        }

        beginTest ("a take whose start is posted in the middle of a callback");
        {
            StartInsideCallback inside;
            TestEngine h (true, {}, 512, [] (Options& o) { o.configDir = testRoot().getChildFile ("config-matrix-inside"); });
            h.app->getEdit().getTransport().addListener (&inside);
            const auto error = errorFor (h, click, 0.0, 0, "matrix-inside");
            std::cerr << "start inside a callback: " << error << " samples" << std::endl;
            expect (inside.startWasPosted, "the start was posted inside a callback");
            expectWithinAbsoluteError (error, 0, 3);
        }

        beginTest ("a new playback context counts the stream's samples, also one made as a callback ends");
        {
            constexpr int block = 128, contexts = 60;
            TestEngine h (true, {}, 512, [] (Options& o)
            {
                o.blockSize = block;
                o.configDir = testRoot().getChildFile ("config-matrix-context");
            });
            SongBuilder s;
            s.track ("rec", "in1", true);
            h.setSong (s.build());
            BusyCallbacks busy (h.app->getEngine().getDeviceManager());
            auto other = te::Edit::createSingleTrackEdit (h.app->getEngine());
            other->getTransport().ensureContextAllocated();
            auto* input = other->getCurrentPlaybackContext()->getAllInputs()[0];
            input->addConsumer (&busy);
            auto& edit = h.app->getEdit();
            int answers = 0, off = 0;

            for (int i = 0; i < contexts; ++i)
            {
                // Letting go of the old context ends with a callback: the new one comes at every
                // point of the callbacks after it.
                edit.getTransport().freePlaybackContext();
                std::this_thread::sleep_for (std::chrono::microseconds (250 * (i % 12)));
                edit.getTransport().ensureContextAllocated();
                auto* context = edit.getCurrentPlaybackContext();
                context->blockUntilSyncPointChange();
                busy.asked = context;
                answers += busy.answered.wait (1000);
                off += busy.distance != block; // a context counts one prepared block ahead
            }

            std::cerr << "new contexts: " << answers << ", a block out: " << off << std::endl;
            input->removeConsumer (&busy);
            expectEquals (answers, contexts);
            expectEquals (off, 0);
        }
    }

private:
    // Recorded song sample of an impulse two beats after `from`, minus where the song put it.
    int errorFor (TestEngine& t, const juce::File& click, double from, int countInBars, const juce::String& name)
    {
        const auto impulseBeat = from + 2.0;
        SongBuilder s;
        s.audioClip (s.track ("src", "none"), "imp", impulseBeat, 1.0, click);
        s.track ("rec", "in1", true);
        t.setSong (s.build());
        auto f = testRoot().getChildFile ("audio/" + name + ".wav");
        juce::Array<juce::var> tr { args ({ { "trackId", "rec" }, { "input", "in1" }, { "file", f.getFullPathName() } }) };
        t.request ("record.start", args ({ { "from", from }, { "countInBars", countInBars }, { "tracks", tr } }));
        TestEngine::wait (countInBars > 0 ? 3.5 : 1.3);
        auto r = t.request ("record.stop");

        if (r["takes"].size() != 1)
            return std::numeric_limits<int>::min();

        auto rec = readWav (f);
        int at = 0;
        float best = 0.0f;

        for (int i = 0; i < rec.getNumSamples(); ++i)
            if (std::abs (rec.getSample (0, i)) > best)
            {
                best = std::abs (rec.getSample (0, i));
                at = i;
            }

        if (best < 0.5f)
            return std::numeric_limits<int>::max();

        return juce::roundToInt (((double) r["takes"][0]["start"] - impulseBeat) * 0.5 * sr) + at;
    }
};

// The acceptance tests run the binary: their cable test needs the virtual loopback as a flag.
class LoopbackFlagTests : public juce::UnitTest
{
public:
    LoopbackFlagTests() : juce::UnitTest ("virtual loopback flag", "kb") {}

    void runTest() override
    {
        const auto exe = juce::File::getSpecialLocation (juce::File::currentExecutableFile);
        const auto config = testRoot().getChildFile ("config-loopback-flag").getFullPathName();

        beginTest ("--virtual-loopback sets the cable and reports it as the round trip");
        {
            auto sock = testRoot().getChildFile ("run-loopback/engine.sock");
            sock.getParentDirectory().createDirectory();
            juce::ChildProcess child;
            expect (child.start (juce::StringArray { exe.getFullPathName(), "--socket", sock.getFullPathName(), "--driver", "virtual",
                                                     "--virtual-loopback", "1000", "--config-dir", config },
                                 juce::ChildProcess::wantStdErr), "started");

            for (int i = 0; i < 200 && ! sock.exists() && child.isRunning(); ++i)
                juce::Thread::sleep (25);

            juce::Thread::sleep (300);
            expect (child.isRunning(), "running");
            child.kill();
            const auto err = child.readAllProcessOutput();
            expect (err.contains ("round trip 1000"), "round trip logged: " + err.substring (0, 300));
        }

        for (auto bad : { "100", "24001", "abc", "-5", "" })
        {
            beginTest ("--virtual-loopback '" + juce::String (bad) + "' is refused");
            juce::ChildProcess child;
            expect (child.start (juce::StringArray { exe.getFullPathName(), "--driver", "virtual", "--config-dir", config,
                                                     "--socket", testRoot().getChildFile ("run-loopback/bad.sock").getFullPathName(),
                                                     "--virtual-loopback", bad },
                                 juce::ChildProcess::wantStdErr), "started");
            const bool exited = child.waitForProcessToFinish (5000);

            if (! exited)
                child.kill();

            const auto err = child.readAllProcessOutput();
            expect (exited, "exited");
            expectEquals ((int) child.getExitCode(), 2);
            expect (err.contains ("--virtual-loopback"), "explained: " + err.substring (0, 300));
        }
    }
};

// --output-match: the audio interface, not the default sink (maybe HDMI monitor speakers, with a
// delay they do not report). The choice is pure: these cases need no sound server.
class OutputRoutingTests : public juce::UnitTest
{
public:
    OutputRoutingTests() : juce::UnitTest ("output routing", "kb") {}

    void runTest() override
    {
        const juce::String us = "KrasiBeats:";
        const juce::String aux0 = "alsa_output.usb-Focusrite_Scarlett_2i2_USB-00.pro-output-0:playback_AUX0";
        const juce::String aux1 = "alsa_output.usb-Focusrite_Scarlett_2i2_USB-00.pro-output-0:playback_AUX1";
        const std::vector<PlaybackPort> desk {
            { aux1, true }, { aux0, true },                                   // listed out of order
            { "both_monitors:playback_FL", false }, { "both_monitors:playback_FR", false },
            { "Scarlett loopback:playback_FL", false },                       // a virtual node, not the device
            { us + "in_1", false }, { us + "in_2", false },
        };

        beginTest ("a match picks the device's two playback ports, sorted");
        {
            auto c = chooseOutputs (desk, us, "Scarlett", "both_monitors");
            expect (! c.keepAsIs);
            expect (c.ports == juce::StringArray { aux0, aux1 }, c.ports.joinIntoString (", "));
            expectEquals (c.summary, "outputs: " + aux0 + ", " + aux1 + " (match \"Scarlett\")");
        }

        beginTest ("the match ignores case, as --input-match does");
        expect (chooseOutputs (desk, us, "scarlett", {}).ports == juce::StringArray { aux0, aux1 });

        beginTest ("a device with one playback port gets it on both sides");
        {
            const std::vector<PlaybackPort> mono { { "alsa_output.usb-Mono_Box-00:playback_MONO", true } };
            auto c = chooseOutputs (mono, us, "Mono_Box", {});
            expect (c.ports == juce::StringArray { mono[0].name, mono[0].name }, c.ports.joinIntoString (", "));
        }

        beginTest ("a match with no device connects nothing and never falls back to the default sink");
        {
            const std::vector<PlaybackPort> unplugged { { "both_monitors:playback_FL", false }, { "both_monitors:playback_FR", false } };
            auto c = chooseOutputs (unplugged, us, "Scarlett", "both_monitors");
            expect (! c.keepAsIs, "the old connections are dropped");
            expect (c.ports.isEmpty(), c.ports.joinIntoString (", "));
            expectEquals (c.summary, juce::String ("outputs: none, no playback device matches \"Scarlett\""));
        }

        beginTest ("a node that is not a device is never picked, whatever its name");
        {
            const std::vector<PlaybackPort> fake { { "Scarlett loopback:playback_FL", false }, { "Scarlett loopback:playback_FR", false } };
            expect (chooseOutputs (fake, us, "Scarlett", {}).ports.isEmpty());
        }

        beginTest ("a match that is a whole client name also takes a sink made of others");
        {
            const juce::String left = "mixer/Both screens:playback_FL", right = "mixer/Both screens:playback_FR";
            const std::vector<PlaybackPort> screens { { right, false }, { "Both screens left:playback_FL", false }, { left, false }, { aux0, true } };
            expect (chooseOutputs (screens, us, "mixer/Both screens:", {}).ports == juce::StringArray { left, right });
            expect (chooseOutputs (screens, us, "Both screens:", {}).ports.isEmpty(), "part of a name is not the name");
        }

        beginTest ("a whole client name is not the end of another one");
        {
            const juce::String left = "Audio:playback_FL", right = "Audio:playback_FR";
            const std::vector<PlaybackPort> acme { { "Acme Audio:playback_FL", true }, { "Acme Audio:playback_FR", true } };
            auto both = acme;
            both.push_back ({ left, false });
            both.push_back ({ right, false });
            expect (chooseOutputs (both, us, "Audio:", {}).ports == juce::StringArray { left, right });
            expect (chooseOutputs (both, us, {}, "Audio").ports == juce::StringArray { left, right }, "the default sink too");
            expect (chooseOutputs (acme, us, "Audio:", {}).ports.isEmpty(), "one that is away has no stand-in");
            expect (chooseOutputs (acme, us, {}, "Audio").keepAsIs);
            expectEquals (chooseOutputs (acme, us, "audio", {}).ports.size(), 2, "any other text may be a part");
            const std::vector<PlaybackPort> made { { "mixer/Audio:playback_FL", false }, { "mixer/Audio:playback_FR", false } };
            expectEquals (chooseOutputs (made, us, {}, "Audio").ports.size(), 2, "the desktop leaves out who made a sink");
        }

        beginTest ("names that differ only in capitals are two devices, as in JACK");
        {
            const std::vector<PlaybackPort> sinks { { "Mix:playback_FL", false }, { "Mix:playback_FR", false },
                                                    { "mix:playback_FL", false }, { "mix:playback_FR", false } };
            expect (chooseOutputs (sinks, us, "Mix:", {}).ports == juce::StringArray { "Mix:playback_FL", "Mix:playback_FR" });
            expect (chooseOutputs (sinks, us, "mix:", {}).ports == juce::StringArray { "mix:playback_FL", "mix:playback_FR" });
        }

        beginTest ("a device comes before a virtual sink of the same name");
        {
            const std::vector<PlaybackPort> twins { { "Box:playback_FL", false }, { "Box:playback_FR", false }, { "Box:playback_AUX0", true } };
            expect (chooseOutputs (twins, us, "Box:", {}).ports == juce::StringArray { "Box:playback_AUX0", "Box:playback_AUX0" });
        }

        beginTest ("our own ports are never picked");
        {
            const std::vector<PlaybackPort> ours { { us + "Scarlett_in", true }, { aux0, true } };
            expect (chooseOutputs (ours, us, "Scarlett", {}).ports == juce::StringArray { aux0, aux0 });
        }

        beginTest ("no match follows the default sink as before");
        {
            auto c = chooseOutputs (desk, us, {}, "both_monitors");
            expect (! c.keepAsIs);
            expect (c.ports == juce::StringArray { "both_monitors:playback_FL", "both_monitors:playback_FR" }, c.ports.joinIntoString (", "));
            expectEquals (c.summary, juce::String ("outputs: default sink both_monitors"));
        }

        beginTest ("no match and no known default sink leaves the connections as they are");
        {
            auto c = chooseOutputs (desk, us, {}, {});
            expect (c.keepAsIs);
            auto none = chooseOutputs (desk, us, {}, "no_such_sink");
            expect (none.keepAsIs, "a sink with no ports changes nothing, as before");
        }

        // A device that is awake tells its delay with the link. One that has to wake up tells it
        // later, and until then there is a number too: the one from before, or a block.
        beginTest ("a delay that is told with the link counts after a while");
        {
            DelaySettling s;
            expect (! s.add (0, 256));
            expect (! s.add (50, 812)); // the link's own news takes a moment
            expect (! s.add (50 + DelaySettling::still, 812));
            expect (! s.add (DelaySettling::guess - 1, 812));
            expect (s.add (DelaySettling::guess, 812));
        }

        beginTest ("a delay that is told later counts once it stood still");
        {
            DelaySettling s;
            const double told = DelaySettling::atOnce + 100;
            expect (! s.add (0, 812));
            expect (! s.add (told, 10876));
            expect (! s.add (told + DelaySettling::still - 1, 10876));
            expect (s.add (told + DelaySettling::still, 10876));
            DelaySettling sleeper;
            expect (! sleeper.add (0, 812));
            expect (! sleeper.add (DelaySettling::guess - 50, 10876));
            expect (! sleeper.add (DelaySettling::guess, 10876));
            expect (sleeper.add (DelaySettling::guess - 50 + DelaySettling::still, 10876));
        }

        beginTest ("a delay that never settles is waited for only so long");
        {
            DelaySettling s;

            for (int i = 1; i <= 25; ++i)
                expect (! s.add (i * 100.0 - 50.0, i));

            expect (s.add (DelaySettling::longest, 26));
        }
    }
};

// output.set: the sound moves to another output while the song goes on, without starting again.
class OutputMoveTests : public juce::UnitTest
{
public:
    OutputMoveTests() : juce::UnitTest ("output move", "kb") {}

    void runTest() override
    {
        const auto toTv = [] { return args ({ { "match", "Living room TV:" } }); };

        beginTest ("hello says where the sound goes");
        TestEngine te;
        auto now = te.request ("hello")["output"];
        expect ((bool) now["ready"] && (bool) now["ok"], json::stringify (now));
        expect (now["port"].toString().isNotEmpty(), json::stringify (now));
        expect (now.hasProperty ("move") && (int) now["move"] == 0, json::stringify (now));

        beginTest ("the song goes on while its sound moves");
        SongBuilder sb;
        sb.audioClip (sb.track ("g"), "c1", 0.0, 8.0, writeTone ("move-tone.wav", 4.0, 440.0, 0.5f));
        te.setSong (sb.build());
        te.request ("transport.play", args ({ { "from", 0.0 } }));
        const auto before = te.process (0.5);
        te.events.clear();
        const auto answer = te.request ("output.set", toTv());
        expect ((bool) answer["ok"] && (int) answer["move"] == 1, json::stringify (answer));
        const auto after = te.process (0.5);
        expect ((bool) te.request ("status")["playing"]);

        for (double at = 0.1; at < 0.5; at += 0.01)
            expectGreaterThan (peak (before, at, 0.01), 0.4f);

        for (double at = 0.0; at < 0.49; at += 0.01)
            expectGreaterThan (peak (after, at, 0.01), 0.4f);

        beginTest ("an event says where it goes now");
        auto moved = te.eventsNamed ("output");
        expectEquals ((int) moved.size(), 1);

        if (! moved.empty())
        {
            expect ((bool) moved.back()["ok"]);
            expectEquals ((int) moved.back()["move"], (int) answer["move"]);
            expectEquals (moved.back()["port"].toString(), juce::String ("Living room TV:playback_1"));
            expectEquals ((int) moved.back()["roundTrip"], te.driver().getRoundTripLatency());
        }

        expectEquals (te.request ("hello")["output"]["port"].toString(), juce::String ("Living room TV:playback_1"));

        beginTest ("a move is done when the delay of its output is known");
        const auto tablet = [&te] (bool settled)
        {
            te.request ("virtual.output", args ({ { "match", "Tablet:" }, { "on", true }, { "settled", settled } }));
        };
        tablet (false);
        const auto last = (int) te.request ("output.set", args ({ { "match", "Tablet:" } }))["move"];
        now = te.request ("hello")["output"];
        expectEquals (now["port"].toString(), juce::String ("Tablet:playback_1"));
        expect (! (bool) now["ready"] && (int) now["move"] == last - 1, json::stringify (now));
        tablet (true);
        now = te.request ("hello")["output"];
        expect ((bool) now["ready"] && (int) now["move"] == last, json::stringify (now));
        te.request ("output.set", toTv());
        TestEngine::pump();

        beginTest ("an output that goes away, and one that is back, is an event");
        te.events.clear();
        te.request ("virtual.output", args ({ { "match", "Living room TV:" }, { "on", false } }));
        TestEngine::pump();
        te.request ("virtual.output", args ({ { "match", "Living room TV:" }, { "on", true } }));
        TestEngine::pump();
        moved = te.eventsNamed ("output");
        expectEquals ((int) moved.size(), 2);

        if (moved.size() == 2)
        {
            expect ((bool) moved[0]["ready"] && ! (bool) moved[0]["ok"], json::stringify (moved[0]));
            expect ((bool) moved[1]["ok"], json::stringify (moved[1]));
        }

        beginTest ("a running take keeps the output it began on");
        SongBuilder rec;
        rec.track ("g", "in1", true);
        TestEngine live (true);
        live.setSong (rec.build());
        const auto file = testRoot().getChildFile ("audio/output-move-take.wav");
        juce::Array<juce::var> tracks { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", file.getFullPathName() } }) };
        live.request ("record.start", args ({ { "from", 0.0 }, { "countInBars", 0 }, { "tracks", tracks } }));
        TestEngine::wait (0.3);
        expect (! (bool) live.request ("output.set", toTv())["ok"]);
        TestEngine::wait (0.2);
        expectEquals (live.request ("record.stop")["takes"].size(), 1);
        expect ((bool) live.request ("output.set", toTv())["ok"]);

        beginTest ("no take starts while the delay of its output is not known");
        const auto tv = [&live] (bool settled)
        {
            live.request ("virtual.output", args ({ { "match", "Living room TV:" }, { "on", true }, { "settled", settled } }));
            TestEngine::pump();
        };
        tv (false);
        now = live.request ("hello")["output"];
        expect ((bool) now["ok"] && ! (bool) now["ready"], json::stringify (now));
        live.request ("transport.play", args ({ { "from", 0.0 } }));
        const auto second = testRoot().getChildFile ("audio/output-move-second.wav");
        juce::Array<juce::var> again { args ({ { "trackId", "g" }, { "input", "in1" }, { "file", second.getFullPathName() } }) };
        const auto take = [&again] { return args ({ { "from", 0.0 }, { "countInBars", 0 }, { "tracks", again } }); };
        const auto early = live.request ("record.start", take());
        expect (! (bool) early["ok"]);
        expect (early["error"].toString().startsWith ("the output was only just connected"), json::stringify (early));
        expect ((bool) live.request ("status")["playing"], "what plays goes on");
        expect (! second.existsAsFile());
        tv (true);
        expect ((bool) live.request ("record.start", take())["ok"]);
        TestEngine::wait (0.2);
        expectEquals (live.request ("record.stop")["takes"].size(), 1);

        beginTest ("no take goes on with an output that came back while it was made ready");
        const auto third = testRoot().getChildFile ("audio/output-move-third.wav");
        again.set (0, args ({ { "trackId", "g" }, { "input", "in1" }, { "file", third.getFullPathName() } }));

        for (const bool wasThere : { false, true })
        {
            live.driver().setOutputPlugged ("Living room TV:", wasThere);
            TestEngine::pump();
            // Between the first look at the output and the reading of its delay.
            live.driver().afterNextLook ([&live, wasThere]
            {
                // Was it there, it goes first, and its delay is told again before the last look.
                if (wasThere)
                    live.driver().setOutputPlugged ("Living room TV:", false);

                live.driver().setOutputPlugged ("Living room TV:", true, wasThere);
            });
            const auto stale = live.request ("record.start", take());
            expect (! (bool) stale["ok"]);
            expect (stale["error"].toString().startsWith ("the output was only just connected"), json::stringify (stale));
            TestEngine::wait (0.1);
            now = live.request ("status");
            expect (! (bool) now["recording"] && ! (bool) now["playing"], json::stringify (now));
            expect (! third.existsAsFile(), "what it had written is gone");
        }

        tv (true);
        expect ((bool) live.request ("record.start", take())["ok"]);
        TestEngine::wait (0.2);
        expectEquals (live.request ("record.stop")["takes"].size(), 1);

        beginTest ("a take that is stopped before its first block does not play on");
        for (int i = 0; i < 5; ++i)
        {
            third.deleteFile();
            expect ((bool) live.request ("record.start", take())["ok"]);
            live.request ("record.stop");
            TestEngine::wait (0.1);
            now = live.request ("status");
            expect (! (bool) now["recording"] && ! (bool) now["playing"], json::stringify (now));
            live.request ("transport.stop");
        }

        beginTest ("a take goes on without a sound when its output goes away while it is made ready");
        third.deleteFile();
        live.driver().afterNextLook ([&live] { live.driver().setOutputPlugged ("Living room TV:", false); });
        expect ((bool) live.request ("record.start", take())["ok"]);
        TestEngine::wait (0.2);
        expectEquals (live.request ("record.stop")["takes"].size(), 1);
        tv (true);

        beginTest ("a client that lags behind misses numbers only, no change");
        live.certain.clear();
        live.events.clear();
        live.request ("transport.play", args ({ { "from", 0.0 } }));
        TestEngine::wait (0.3);
        live.request ("transport.stop");
        TestEngine::wait (0.1);
        tv (false);
        live.request ("virtual.unplug");
        TestEngine::pump();
        juce::StringArray certain;

        for (const auto& e : live.certain)
            if (json::str (e, "event") != "log")
                certain.add (json::str (e, "event") + (e.hasProperty ("playing") ? ((bool) e["playing"] ? " plays" : " stops") : juce::String()));

        expectEquals (certain.joinIntoString (", "), juce::String ("state plays, state stops, output, device"));
        expectGreaterThan ((int) live.eventsNamed ("state").size(), 5);
        expectGreaterThan ((int) live.eventsNamed ("meters").size(), 5);
    }
};

// What a clip keeps from one block (its last sample, for a fade) is for the next block only. A clip
// that played past its end is not asked for sound again until the play line is back inside it, and
// the sample it had ended on then came out once more, as a click.
class StaleSampleTests : public juce::UnitTest
{
public:
    StaleSampleTests() : juce::UnitTest ("stale sample", "kb") {}

    void runTest() override
    {
        // A clip of one beat (0.5 s) cut out of a longer take: silence, then a level that starts
        // 10 ms before the clip's end and goes on in the file after it.
        juce::AudioBuffer<float> b (1, (int) sr);
        b.clear();

        for (int i = (int) (0.49 * sr); i < b.getNumSamples(); ++i)
            b.setSample (0, i, 0.5f);

        const auto file = writeBuffer ("stale-sample.wav", b);
        const auto songWithClipAt = [&] (double beat)
        {
            SongBuilder sb;
            sb.audioClip (sb.track ("g"), "c1", beat, 1.0, file);
            return sb.build();
        };
        const auto level = [] (const juce::AudioBuffer<float>& out) { return peak (out, 0.0, 10.0); };
        const auto playPastTheEnd = [&] (TestEngine& te)
        {
            te.setSong (songWithClipAt (0.0));
            te.request ("transport.play", args ({ { "from", 0.0 } }));
            expectGreaterThan (level (te.process (0.8)), 0.2f, "the clip was heard");
            te.request ("transport.stop");
            expectLessThan (level (te.process (0.2)), 1.0e-6f, "silent once it is stopped");
        };

        {
            beginTest ("a played clip moved under the stopped play line makes no sound");
            TestEngine te;
            playPastTheEnd (te);
            te.setSong (songWithClipAt (1.0)); // the play line stands 0.8 s in, at beat 1.6
            expectLessThan (level (te.process (0.2)), 1.0e-6f);
        }

        {
            beginTest ("a clip played past its end starts clean from its middle");
            TestEngine te;
            playPastTheEnd (te);
            te.request ("transport.play", args ({ { "from", 0.2 } }));
            expectLessThan (level (te.process (0.2)), 1.0e-6f);
        }

        {
            beginTest ("a stop inside a clip still fades out from where the clip was");
            juce::AudioBuffer<float> held (1, (int) sr);

            for (int i = 0; i < held.getNumSamples(); ++i)
                held.setSample (0, i, 0.5f);

            SongBuilder sb;
            sb.audioClip (sb.track ("g"), "c1", 0.0, 2.0, writeBuffer ("stale-held.wav", held));
            TestEngine te;
            te.setSong (sb.build());
            te.request ("transport.play", args ({ { "from", 0.0 } }));
            const auto playing = te.process (0.5);
            const auto last = playing.getSample (0, playing.getNumSamples() - 1);
            expectGreaterThan (last, 0.2f, "still playing when it is stopped");
            te.request ("transport.stop");
            const auto out = te.process (0.1);
            expectWithinAbsoluteError (out.getSample (0, 0), last, 0.01f);
            expectWithinAbsoluteError (out.getSample (0, 20), last * 0.5f, 0.02f);
            expectLessThan (peak (out, 41.0 / sr, 0.09), 1.0e-6f);
        }
    }
};

static TakeStartTests takeStartTests;
static PlayStartTests playStartTests;
static SlowCallbackTests slowCallbackTests;
static StaleSampleTests staleSampleTests;
static MonitorGeometryTests monitorGeometryTests;
static AlignmentMatrixTests alignmentMatrixTests;
static LoopbackFlagTests loopbackFlagTests;
static OutputRoutingTests outputRoutingTests;
static OutputMoveTests outputMoveTests;
static ServerLostTests serverLostTests;
static ExportHoldTests exportHoldTests;
static AlignmentTests alignmentTests;
static PlaybackTests playbackTests;
static RecordingTests recordingTests;
static NoWindowTests noWindowTests;

int runSelfTests (const juce::String& filter)
{
    juce::UnitTestRunner runner;
    runner.setAssertOnFailure (false);
    juce::Array<juce::UnitTest*> tests;

    for (auto* t : juce::UnitTest::getTestsInCategory ("kb"))
        if (filter.isEmpty() || t->getName().containsIgnoreCase (filter))
            tests.add (t);

    runner.runTests (tests);
    int failures = 0, passes = 0;

    for (int i = 0; i < runner.getNumResults(); ++i)
    {
        auto* r = runner.getResult (i);
        failures += r->failures;
        passes += r->passes;
    }

    std::cout << "SELFTEST " << (failures == 0 ? "PASS" : "FAIL") << " passes=" << passes
              << " failures=" << failures << std::endl;
    return failures == 0 ? 0 : 1;
}

} // namespace kb
