#pragma once

#include <tracktion_engine/tracktion_engine.h>
#include <atomic>
#include <functional>

namespace kb
{

namespace te = tracktion;

// Feeds Tracktion's hosted device from whatever clock drives us (JACK or the virtual driver).
class AudioBridge
{
public:
    explicit AudioBridge (te::HostedAudioDeviceInterface& h) : hosted (h) {}

    // Message thread, before the driver starts calling process().
    void prepare (double sampleRate, int maxBlockSize)
    {
        maxBlock = maxBlockSize;
        scratch.setSize (2, maxBlock, false, true, false);
        te::HostedAudioDeviceInterface::Parameters p;
        p.sampleRate = sampleRate;
        p.blockSize = maxBlock;
        p.useMidiDevices = false;
        p.inputChannels = 2;
        p.outputChannels = 2;
        p.inputNames = { "IN 1", "IN 2" };
        p.outputNames = { "OUT L", "OUT R" };
        hosted.initialise (p);
        hosted.prepareToPlay (sampleRate, maxBlock);
    }

    // Audio thread. Any of the pointers may be null (silence in, discarded out).
    void process (const float* in1, const float* in2, float* outL, float* outR, int numFrames,
                  juce::MidiBuffer& midi) noexcept
    {
        for (int done = 0; done < numFrames;)
        {
            auto n = std::min (maxBlock, numFrames - done);
            juce::AudioBuffer<float> block (scratch.getArrayOfWritePointers(), 2, n);
            copyIn (block, 0, in1, done, n);
            copyIn (block, 1, in2, done, n);
            trackPeak (inPeak[0], block.getReadPointer (0), n);
            trackPeak (inPeak[1], block.getReadPointer (1), n);

            juce::MidiBuffer chunkMidi;

            if (! midi.isEmpty())
                chunkMidi.addEvents (midi, done, n, -done);

            hosted.processBlock (block, chunkMidi);
            copyOut (block, 0, outL, done, n);
            copyOut (block, 1, outR, done, n);
            trackPeak (outPeak[0], block.getReadPointer (0), n);
            trackPeak (outPeak[1], block.getReadPointer (1), n);
            done += n;
        }
    }

    float takeInputPeak (int ch) noexcept { return inPeak[ch].exchange (0.0f); }
    float takeOutputPeak (int ch) noexcept { return outPeak[ch].exchange (0.0f); }
    int getMaxBlock() const noexcept { return maxBlock; }

private:
    static void copyIn (juce::AudioBuffer<float>& b, int ch, const float* src, int offset, int n) noexcept
    {
        if (src != nullptr)
            juce::FloatVectorOperations::copy (b.getWritePointer (ch), src + offset, n);
        else
            juce::FloatVectorOperations::clear (b.getWritePointer (ch), n);
    }

    static void copyOut (const juce::AudioBuffer<float>& b, int ch, float* dst, int offset, int n) noexcept
    {
        if (dst != nullptr)
            juce::FloatVectorOperations::copy (dst + offset, b.getReadPointer (ch), n);
    }

    static void trackPeak (std::atomic<float>& peak, const float* data, int n) noexcept
    {
        auto range = juce::FloatVectorOperations::findMinAndMax (data, n);
        auto p = std::max (std::abs (range.getStart()), std::abs (range.getEnd()));
        auto old = peak.load();

        while (p > old && ! peak.compare_exchange_weak (old, p)) {}
    }

    te::HostedAudioDeviceInterface& hosted;
    juce::AudioBuffer<float> scratch;
    int maxBlock = 512;
    std::atomic<float> inPeak[2] { 0.0f, 0.0f }, outPeak[2] { 0.0f, 0.0f };
};

struct InputInfo
{
    juce::String id, name;
    bool connected = false;
};

// Where OUT L goes.
struct OutputInfo
{
    juce::String port;  // a playback port's name, empty while nothing is connected
    int move = 0;       // the last setOutputMatch() that is done, not one on its way
    bool known = false; // false until the driver has looked, and while a new port's delay is not settled
    int link = 0;       // counts the connections: the same port, gone and back, is another one

    bool ok() const { return port.isNotEmpty(); }
    bool operator== (const OutputInfo& o) const { return port == o.port && move == o.move && known == o.known && link == o.link; }
};

class Driver
{
public:
    virtual ~Driver() = default;

    virtual juce::String getName() const = 0;
    virtual bool open (juce::String& error) = 0;
    virtual double getSampleRate() const = 0;
    virtual int getBlockSize() const = 0;

    // Frames per call into Tracktion: the bridge splits a bigger server period into prepared
    // blocks, a smaller one (JACK can shrink it after start) comes through as it is.
    virtual int getCallbackBlockSize() const { return getBlockSize(); }
    virtual void start (AudioBridge&) = 0;
    virtual void stop() = 0;
    virtual bool isDeviceOk() const = 0;
    virtual std::vector<InputInfo> getInputs() const = 0;
    virtual juce::StringArray getMidiInputs() const { return {}; }

    // Samples between a sound leaving the outputs and coming back in (for record alignment).
    virtual int getRoundTripLatency() const { return 0; }

    virtual OutputInfo getOutput() const { return {}; }

    // Moves the outputs to another device while the song goes on; an empty match follows the
    // default sink. Returns the number of this move, which getOutput() has once it is done and
    // getRoundTripLatency() is the new device's. 0: this driver cannot.
    virtual int setOutputMatch (const juce::String&) { return 0; }

    // Called from any thread when the interface disappears or comes back.
    std::function<void (bool ok, const juce::String& message)> onDeviceChanged;

    // Called from any thread when getRoundTripLatency() changes: JACK knows it only once the
    // ports are connected, after start().
    std::function<void()> onLatencyChanged;

    // Called from any thread when getOutput() is another: after the first look, after each
    // setOutputMatch(), when the device goes away or comes back, and when its delay is known.
    std::function<void()> onOutputChanged;

    // Called from any thread when the sound server itself goes away: a JACK client cannot get
    // it back, so the engine exits and its unit starts it again.
    std::function<void()> onServerLost;
};

} // namespace kb
