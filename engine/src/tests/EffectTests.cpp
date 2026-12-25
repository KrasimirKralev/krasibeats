// Effect self-tests: gate, limiter, EQ, compressor, delay, reverb bus, chain mirroring.
#include "TestSupport.h"

namespace kb
{

using namespace kb::test;

namespace
{
    juce::File writeNoiseThenTone (const juce::String& name, float noiseAmp, double noiseSeconds,
                                   float toneAmp, double toneSeconds)
    {
        juce::Random random (1234);
        const int noise = (int) (noiseSeconds * sr);
        juce::AudioBuffer<float> b (1, noise + (int) (toneSeconds * sr));

        for (int i = 0; i < b.getNumSamples(); ++i)
            b.setSample (0, i, i < noise ? noiseAmp * (2.0f * random.nextFloat() - 1.0f)
                                         : toneAmp * (float) std::sin (juce::MathConstants<double>::twoPi * 440.0 * (i - noise) / sr));

        return writeBuffer (name, b);
    }

    juce::File writeImpulse (const juce::String& name, double seconds, float amp)
    {
        juce::AudioBuffer<float> b (1, (int) (seconds * sr));
        b.clear();
        b.setSample (0, 0, amp);
        return writeBuffer (name, b);
    }

    int peakIndex (const juce::AudioBuffer<float>& b, double from, double len)
    {
        int best = -1;
        float bestValue = 0.0f;

        for (int i = (int) (from * sr); i < std::min (b.getNumSamples(), (int) ((from + len) * sr)); ++i)
            if (std::abs (b.getSample (0, i)) > bestValue)
            {
                bestValue = std::abs (b.getSample (0, i));
                best = i;
            }

        return best;
    }


    // Each meters event holds the peak since the one before, so a single event can be an
    // empty slice: take the loudest.
    double loudestReverb (const std::vector<juce::var>& meters)
    {
        double loudest = -100.0;

        for (auto& m : meters)
            for (int ch = 0; ch < 2; ++ch)
                loudest = std::max (loudest, (double) m["reverb"][ch]);

        return loudest;
    }

    juce::AudioBuffer<float> playFromStart (TestEngine& te, const juce::var& song, double seconds)
    {
        te.request ("transport.stop");
        te.setSong (song);
        te.request ("transport.play", args ({ { "from", 0.0 } }));
        return te.process (seconds);
    }

    float largestDifference (const juce::AudioBuffer<float>& a, const juce::AudioBuffer<float>& b)
    {
        float largest = 0.0f;

        for (int ch = std::min (a.getNumChannels(), b.getNumChannels()); --ch >= 0;)
            for (int i = std::min (a.getNumSamples(), b.getNumSamples()); --i >= 0;)
                largest = std::max (largest, std::abs (a.getSample (ch, i) - b.getSample (ch, i)));

        return largest;
    }
}

class GateTests : public juce::UnitTest
{
public:
    GateTests() : juce::UnitTest ("effects gate", "kb") {}

    void runTest() override
    {
        beginTest ("the gate silences noise below its threshold and passes a loud signal");
        auto file = writeNoiseThenTone ("noise-then-tone.wav", 0.003f, 2.0, 0.5f, 1.0);
        TestEngine te;
        SongBuilder sb;
        auto& t = sb.track ("g");
        sb.audioClip (t, "c1", 0.0, 6.0, file);
        auto& gate = sb.effect (t, "gate", { { "threshold", -30.0 }, { "attack", 1.0 }, { "release", 50.0 } });

        auto open = playFromStart (te, sb.build(), 3.0);
        expectLessThan (rms (open, 0.3, 1.6), 1.0e-6f, "noise is gated");
        expectWithinAbsoluteError (toDb (rms (open, 2.1, 0.8)), toDb (0.5f / std::sqrt (2.0f)), 0.5f,
                                   "the loud part passes unchanged");

        json::set (gate, "on", false);
        auto bypassed = playFromStart (te, sb.build(), 3.0);
        expectGreaterThan (rms (bypassed, 0.3, 1.6), 0.001f, "bypassed: the noise is there");
    }
};

class LimiterTests : public juce::UnitTest
{
public:
    LimiterTests() : juce::UnitTest ("effects limiter", "kb") {}

    void runTest() override
    {
        auto tone = writeTone ("limiter-tone.wav", 3.0, 440.0, 0.5f); // -6 dBFS

        {
            beginTest ("a +6 dB sine into a -1 dB ceiling peaks at -1 dB at most");
            TestEngine te;
            SongBuilder sb;
            auto& t = sb.track ("g");
            json::set (t, "volume", 6.0);
            sb.audioClip (t, "c1", 0.0, 6.0, tone);
            sb.masterVolume = 6.0; // master volume runs before the master effects: +6 dBFS in
            auto& limiter = sb.effect (sb.masterEffects, "limiter", { { "ceiling", -1.0 }, { "release", 60.0 } });

            auto out = playFromStart (te, sb.build(), 2.5);
            std::cerr << "limiter peak " << toDb (peak (out, 0.0, 2.5)) << " dB" << std::endl;
            expectLessOrEqual (toDb (peak (out, 0.0, 2.5)), -0.9f, "never above the ceiling");
            expectGreaterThan (toDb (peak (out, 1.0, 1.0)), -1.5f, "held close to the ceiling");

            json::set (limiter, "on", false);
            auto loud = playFromStart (te, sb.build(), 1.0);
            expectGreaterThan (toDb (peak (loud, 0.2, 0.8)), 5.5f, "the master volume boosts before the limiter");

            beginTest ("a burst after silence is caught from its first sample");
            json::set (limiter, "on", true);
            SongBuilder burst;
            juce::AudioBuffer<float> b (1, (int) sr);

            for (int i = 0; i < b.getNumSamples(); ++i) // starts at full amplitude: no ramp to hide behind
                b.setSample (0, i, 0.5f * (float) std::cos (juce::MathConstants<double>::twoPi * 1000.0 * i / sr));

            auto& bt = burst.track ("g");
            json::set (bt, "volume", 6.0);
            burst.audioClip (bt, "c1", 2.0, 2.0, writeBuffer ("burst.wav", b));
            burst.masterVolume = 6.0;
            burst.effect (burst.masterEffects, "limiter", { { "ceiling", -1.0 }, { "release", 60.0 } });
            auto out2 = playFromStart (te, burst.build(), 2.0);
            std::cerr << "burst peak " << toDb (peak (out2, 0.0, 2.0)) << " dB" << std::endl;
            expectLessThan (peak (out2, 0.0, 0.95), 1.0e-6f, "silence before the burst");
            expectLessOrEqual (toDb (peak (out2, 0.9, 1.1)), -0.9f, "the burst never passes the ceiling");
            expectGreaterThan (toDb (peak (out2, 1.0, 0.5)), -1.5f, "the burst plays");
        }

        {
            beginTest ("the limiter reports its lookahead so the master stays in time");
            TestEngine te;
            SongBuilder sb;
            sb.audioClip (sb.track ("g"), "c1", 0.0, 6.0, tone);
            auto& fx = sb.effect (sb.masterEffects, "limiter", { { "ceiling", -1.0 } });
            te.setSong (sb.build());
            auto* plugin = te.app->getMirror().findEffectPlugin (json::str (fx, "id"));
            expect (plugin != nullptr, "limiter plugin exists");

            if (plugin != nullptr)
            {
                expectGreaterThan (plugin->getLatencySeconds(), 0.0005);
                expectLessOrEqual (plugin->getLatencySeconds(), 0.0025);
            }
        }
    }
};

class EqCompDelayTests : public juce::UnitTest
{
public:
    EqCompDelayTests() : juce::UnitTest ("effects eq comp delay", "kb") {}

    void runTest() override
    {
        {
            beginTest ("a +12 dB low shelf raises a 60 Hz sine by about 12 dB");
            auto low = writeTone ("sine60.wav", 3.0, 60.0, 0.1f);
            TestEngine te;
            SongBuilder sb;
            auto& t = sb.track ("g");
            sb.audioClip (t, "c1", 0.0, 6.0, low);
            auto& eq = sb.effect (t, "eq", { { "lowFreq", 500.0 }, { "lowGain", 12.0 } });
            auto boosted = playFromStart (te, sb.build(), 2.0);
            auto gain = toDb (rms (boosted, 0.5, 1.4)) - toDb (0.1f / std::sqrt (2.0f));
            std::cerr << "eq low shelf gain at 60 Hz: " << gain << " dB" << std::endl;
            expectWithinAbsoluteError (gain, 12.0f, 1.0f);

            setEffectParam (eq, "lowFreq", 20.0); // shelf far below 60 Hz: little boost left
            auto shifted = playFromStart (te, sb.build(), 2.0);
            expectLessThan (toDb (rms (shifted, 0.5, 1.4)) - toDb (0.1f / std::sqrt (2.0f)), 3.0f);
        }

        {
            beginTest ("the compressor turns a loud signal down");
            auto loud = writeTone ("comp-tone.wav", 3.0, 440.0, 0.5f);
            TestEngine te;
            SongBuilder sb;
            auto& t = sb.track ("g");
            sb.audioClip (t, "c1", 0.0, 6.0, loud);
            sb.effect (t, "compressor", { { "threshold", -30.0 }, { "ratio", 10.0 }, { "attack", 1.0 },
                                          { "release", 50.0 }, { "output", 0.0 } });
            auto out = playFromStart (te, sb.build(), 2.0);
            auto reduction = toDb (0.5f / std::sqrt (2.0f)) - toDb (rms (out, 0.5, 1.4));
            std::cerr << "compressor reduction " << reduction << " dB" << std::endl;
            expectGreaterThan (reduction, 8.0f);
        }

        {
            beginTest ("the delay echoes at the set time");
            // Rendered, not played: live playback reads files through Tracktion's cache with no
            // wait, so a clip's first block can be silent when the test runs faster than real time.
            auto impulse = writeImpulse ("delay-impulse.wav", 1.0, 0.9f);
            TestEngine te;
            SongBuilder sb;
            auto& t = sb.track ("g");
            sb.audioClip (t, "c1", 2.0, 2.0, impulse); // the impulse plays at 1.000 s
            sb.effect (t, "delay", { { "time", 250.0 }, { "feedback", 0.0 }, { "mix", 50.0 } });
            te.setSong (sb.build());
            auto out = te.render ("delay-echo", 0.0, 4.0);
            auto dry = peakIndex (out, 0.9, 0.2);
            auto echo = peakIndex (out, 1.15, 0.2);
            std::cerr << "delay dry at " << dry / sr << " s, echo at " << echo / sr << " s" << std::endl;
            expectWithinAbsoluteError (dry / sr, 1.0, 0.001);
            expectWithinAbsoluteError ((echo - dry) / sr, 0.25, 0.001);
            expectGreaterThan (peak (out, 1.2, 0.1), 0.1f, "the echo is loud");
            expectLessThan (peak (out, 1.4, 0.3), 0.01f, "no feedback: only one echo");
        }

        {
            beginTest ("a delay time of zero is clamped, not a crash");
            auto impulse = writeImpulse ("delay-impulse0.wav", 1.0, 0.9f);
            TestEngine te;
            SongBuilder sb;
            auto& t = sb.track ("g");
            sb.audioClip (t, "c1", 0.0, 2.0, impulse);
            sb.effect (t, "delay", { { "time", 0.0 }, { "feedback", 200.0 }, { "mix", -5.0 } });
            auto out = playFromStart (te, sb.build(), 0.5);
            expect (out.getNumSamples() > 0);
        }
    }
};

class ReverbBusTests : public juce::UnitTest
{
public:
    ReverbBusTests() : juce::UnitTest ("effects reverb bus", "kb") {}

    void runTest() override
    {
        // 0.5 s of tone at beat 0, then silence: whatever sounds after 0.6 s is the reverb tail.
        auto burst = writeTone ("reverb-burst.wav", 0.5, 440.0, 0.5f);

        auto song = [&] (double sendDb, bool solo)
        {
            SongBuilder sb;
            auto& t = sb.track ("g");
            json::set (t, "reverbSend", sendDb);
            sb.audioClip (t, "c1", 0.0, 1.0, burst);
            sb.track ("other");
            sb.effect (sb.reverbEffects, "reverb", { { "size", 80.0 }, { "mix", 100.0 } });
            auto s = sb.build();

            if (solo)
                s["session"]["tracks"]["g"].getDynamicObject()->setProperty ("solo", true);

            return s;
        };

        {
            beginTest ("a send reaches the reverb bus: meter and tail");
            TestEngine te;
            te.setSong (song (0.0, false));
            te.request ("transport.play", args ({ { "from", 0.0 } }));
            te.process (0.3);
            te.events.clear();
            te.process (0.1);
            te.app->pollNow();
            auto meters = te.eventsNamed ("meters");
            expect (! meters.empty());
            std::cerr << "reverb meter " << loudestReverb (meters) << " dB" << std::endl;
            expectGreaterThan (loudestReverb (meters), -40.0, "reverb meter moves");

            auto tail = te.process (1.0);
            expectGreaterThan (rms (tail, 0.3, 0.5), 0.001f, "the tail rings after the source stops");
        }

        {
            beginTest ("soloing the sending track keeps its reverb");
            TestEngine te;
            auto soloed = playFromStart (te, song (0.0, true), 1.5);
            expectGreaterThan (rms (soloed, 0.7, 0.5), 0.001f, "tail with solo");
        }

        {
            beginTest ("a send at -60 dB is off"); // a fresh engine: no tail left from a test before
            TestEngine te;
            auto dry = playFromStart (te, song (-60.0, false), 1.5);
            expectLessThan (peak (dry, 0.7, 0.8), 1.0e-6f, "no tail without the send");
            te.events.clear();
            te.app->pollNow();
            auto quiet = te.eventsNamed ("meters");
            expect (! quiet.empty());
            expectLessThan (loudestReverb (quiet), -90.0, "reverb meter silent");
        }

        {
            beginTest ("the reverb tail is in the render");
            TestEngine te;
            te.setSong (song (0.0, false));
            auto b = te.render ("reverb-tail", 0.0, 4.0);
            expectGreaterThan (b.getNumSamples(), 0);
            expectGreaterThan (rms (b, 0.7, 0.5), 0.001f, "render keeps the reverb tail");
        }

        {
            beginTest ("a new engine's first render is the same as its next, and holds no dry reverb sound");
            // Rendered at once: nothing has been through this reverb before, not even silence.
            TestEngine te;
            te.setSong (song (0.0, false));
            auto first = te.render ("reverb-first", 0.0, 2.0);
            auto next = te.render ("reverb-next", 0.0, 2.0);
            expect (first.getNumSamples() > 0 && first.getNumSamples() == next.getNumSamples());
            expectLessThan (largestDifference (first, next), 1.0e-6f);
        }

        {
            beginTest ("the first sound played through the reverb holds no dry sound either");
            // Silence first, as in a window that is open but does not play. The reverb's first echo
            // comes after 25 ms, so until then two plays of the same tone are the same. Stopped before
            // that echo, the first play also shows that none of it waits in the reverb for the next.
            TestEngine te;
            te.setSong (song (0.0, false));
            te.process (0.2);
            auto first = playFromStart (te, song (0.0, false), 0.02);
            te.request ("transport.stop");
            te.process (12.0); // until the tail is gone
            auto next = playFromStart (te, song (0.0, false), 0.02);
            expectGreaterThan (peak (next, 0.0, 0.02), 0.3f, "the tone plays");
            expectLessThan (largestDifference (first, next), 0.001f);
        }

        {
            beginTest ("a sound shorter than the reverb's first echo gets its reverb too");
            // 10 ms of tone: it is over, and the reverb still silent, when the first echo is 15 ms off.
            TestEngine te;
            SongBuilder sb;
            auto& t = sb.track ("g");
            sb.audioClip (t, "c1", 2.0, 2.0, writeTone ("reverb-short.wav", 0.01, 440.0, 0.5f)); // at 1.000 s
            sb.effect (t, "reverb", { { "mix", 100.0 } });
            te.setSong (sb.build());
            auto out = te.render ("reverb-short", 0.0, 4.0);
            expectGreaterThan (peak (out, 1.03, 0.2), 0.002f, "its echoes come out");
        }

        {
            beginTest ("reverb mix 0 is unity and mix 100 has no dry sound");
            {
                auto tone = writeTone ("reverb-unity.wav", 2.0, 440.0, 0.5f);
                TestEngine te;
                SongBuilder sb;
                auto& t = sb.track ("g");
                sb.audioClip (t, "c1", 0.0, 4.0, tone);
                sb.effect (t, "reverb", { { "mix", 0.0 } });
                auto unity = playFromStart (te, sb.build(), 1.5);
                expectWithinAbsoluteError (toDb (rms (unity, 0.5, 0.8)), toDb (0.5f / std::sqrt (2.0f)), 0.2f);
            }

            // A fresh engine (no tail left from the tone) and a render (the clip's first block is
            // read for sure). The reverb's first echo comes 25 ms after the input: between 12 ms
            // (its 10 ms gain smoothing done) and 24 ms only dry sound could play.
            TestEngine fresh;
            SongBuilder wet;
            auto& w = wet.track ("g");
            wet.audioClip (w, "c1", 2.0, 2.0, writeTone ("reverb-burst200.wav", 0.2, 440.0, 0.5f)); // at 1.000 s
            auto& reverb = wet.effect (w, "reverb", { { "mix", 100.0 } });
            fresh.setSong (wet.build());
            auto out = fresh.render ("reverb-wet", 0.0, 4.0);
            expectLessThan (peak (out, 1.012, 0.012), 0.01f, "no dry sound through a 100% wet reverb");
            expectGreaterThan (rms (out, 1.3, 0.5), 0.001f, "but there is reverb");

            setEffectParam (reverb, "mix", 0.0);
            fresh.setSong (wet.build());
            auto dryOut = fresh.render ("reverb-dry", 0.0, 4.0);
            expectGreaterThan (peak (dryOut, 1.012, 0.012), 0.45f, "mix 0: the same window is the dry tone");
        }
    }
};

class ChainTests : public juce::UnitTest
{
public:
    ChainTests() : juce::UnitTest ("effects chain", "kb") {}

    void runTest() override
    {
        auto low = writeTone ("chain-sine60.wav", 3.0, 60.0, 0.1f); // -20 dBFS
        TestEngine te;
        SongBuilder sb;
        auto& t = sb.track ("g");
        sb.audioClip (t, "c1", 0.0, 6.0, low);
        auto& eqFx = sb.effect (t, "eq", { { "lowFreq", 500.0 }, { "lowGain", 12.0 } });
        auto& limFx = sb.effect (t, "limiter", { { "ceiling", -12.0 } });
        auto eqId = json::str (eqFx, "id");
        auto limId = json::str (limFx, "id");

        beginTest ("EQ then limiter: the limiter catches the boost");
        auto out = playFromStart (te, sb.build(), 1.5);
        expectLessOrEqual (toDb (peak (out, 0.2, 1.3)), -11.9f);
        auto& mirror = te.app->getMirror();
        auto* eq = mirror.findEffectPlugin (eqId);
        auto* lim = mirror.findEffectPlugin (limId);
        expect (eq != nullptr && lim != nullptr, "both plugins exist");

        if (eq == nullptr || lim == nullptr)
            return;

        const auto eqItem = eq->itemID, limItem = lim->itemID;

        beginTest ("a param change keeps the same plugin");
        setEffectParam (limFx, "ceiling", -10.0); // the boosted sine peaks near -8 dB: still caught
        auto out2 = playFromStart (te, sb.build(), 1.5);
        expectLessOrEqual (toDb (peak (out2, 0.2, 1.3)), -9.9f);
        expectGreaterThan (toDb (peak (out2, 0.2, 1.3)), -10.6f, "the new ceiling, not the old -12 dB");
        expect (mirror.findEffectPlugin (limId) == lim && lim->itemID == limItem, "same limiter");

        beginTest ("on=false bypasses the limiter");
        json::set (limFx, "on", false);
        auto out3 = playFromStart (te, sb.build(), 1.5);
        expectGreaterThan (toDb (peak (out3, 0.2, 1.3)), -10.0f, "boost passes when the limiter is off");
        expect (mirror.findEffectPlugin (limId) == lim, "toggling keeps the plugin");
        expect (! lim->isEnabled());
        json::set (limFx, "on", true);
        setEffectParam (limFx, "ceiling", -12.0);

        beginTest ("limiter then EQ: the boost comes after the limiter");
        auto chain = t["effects"].getArray();
        chain->swap (0, 1);
        auto out4 = playFromStart (te, sb.build(), 1.5);
        expectGreaterThan (toDb (peak (out4, 0.2, 1.3)), -10.0f, "order changed");
        expect (mirror.findEffectPlugin (eqId) == eq && eq->itemID == eqItem, "reorder keeps the EQ");
        expect (mirror.findEffectPlugin (limId) == lim && lim->itemID == limItem, "reorder keeps the limiter");

        beginTest ("removing an effect removes its plugin");
        chain->remove (0); // the limiter
        auto out5 = playFromStart (te, sb.build(), 1.0);
        expect (mirror.findEffectPlugin (limId) == nullptr, "limiter gone");
        expectGreaterThan (toDb (peak (out5, 0.2, 0.7)), -10.0f);

        beginTest ("an identical song.set while playing changes nothing");
        SongBuilder steady;
        auto& s = steady.track ("g");
        steady.audioClip (s, "c1", 0.0, 6.0, writeTone ("steady.wav", 3.0, 440.0, 0.5f));
        steady.effect (s, "eq", { { "mid1Gain", 3.0 } });
        steady.effect (s, "compressor");
        steady.effect (steady.masterEffects, "limiter");
        steady.effect (steady.reverbEffects, "reverb", { { "mix", 100.0 } });
        auto song = steady.build();
        te.request ("transport.stop");
        te.setSong (song);
        te.request ("transport.play", args ({ { "from", 0.0 } }));
        auto before = te.process (0.5);
        const auto changesBefore = mirror.getChangeCount();
        te.setSong (song);
        auto after = te.process (0.5);
        expectEquals (mirror.getChangeCount(), changesBefore, "no plugin, param or clip touched");
        juce::AudioBuffer<float> joined (1, before.getNumSamples() + after.getNumSamples());
        joined.copyFrom (0, 0, before, 0, 0, before.getNumSamples());
        joined.copyFrom (0, before.getNumSamples(), after, 0, 0, after.getNumSamples());
        float maxStep = 0.0f;

        for (int i = (int) (0.2 * sr); i < joined.getNumSamples(); ++i)
            maxStep = std::max (maxStep, std::abs (joined.getSample (0, i) - joined.getSample (0, i - 1)));

        expectLessThan (maxStep, 0.06f, "no jump in the output");
        expectGreaterThan (rms (joined, 0.55, 0.4), 0.1f, "still playing");
    }
};

static GateTests gateTests;
static LimiterTests limiterTests;
static EqCompDelayTests eqCompDelayTests;
static ReverbBusTests reverbBusTests;
static ChainTests chainTests;

} // namespace kb
