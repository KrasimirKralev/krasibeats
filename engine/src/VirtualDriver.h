#pragma once

#include "Driver.h"
#include <mutex>
#include <thread>

namespace kb
{

// A sound card made of code: synthetic inputs, optional output capture, simulated unplugging.
// Realtime mode runs its own clock thread; manual mode is driven by the self-tests.
class VirtualDriver : public Driver
{
public:
    enum class Mode { realtime, manual };

    // loopbackDelay > 0 feeds the left output back into IN 1 that many samples later, like a
    // cable from the outputs to the inputs; tests use it to check recording alignment.
    // latencyLate: report no round trip until setReportedLatency(), the way JACK learns it late.
    VirtualDriver (Mode, double sampleRate, int blockSize, int loopbackDelay = 0, bool latencyLate = false);
    ~VirtualDriver() override;

    juce::String getName() const override { return "virtual"; }
    bool open (juce::String&) override { return true; }
    double getSampleRate() const override { return sampleRate; }
    int getBlockSize() const override { return blockSize; }
    int getCallbackBlockSize() const override;
    void start (AudioBridge&) override;
    void stop() override;
    bool isDeviceOk() const override { return deviceOk; }
    std::vector<InputInfo> getInputs() const override;
    juce::StringArray getMidiInputs() const override { return { "Virtual MIDI" }; }
    int getRoundTripLatency() const override { return reportedLatency; }
    OutputInfo getOutput() const override;
    int setOutputMatch (const juce::String&) override;

    void setReportedLatency (int samples);
    // The output of that name is away until it is plugged in again, like a speaker out of reach.
    // Not settled: it is there and its delay is not known yet, like a speaker that wakes up.
    void setOutputPlugged (const juce::String& match, bool plugged, bool settled = true);
    // Runs once, right before or right after the next look at the output: what may happen there.
    void beforeNextLook (std::function<void()>);
    void afterNextLook (std::function<void()>);
    void setCallbackBlock (int frames); // like a JACK server running a smaller period than we prepared
    void setInput (int channel, bool sine, double hz, float amp);
    void addMidi (double secondsFromNow, int note, int velocity);
    void setPlugged (bool plugged);
    void loseServer(); // as when JACK shuts our client down
    bool startCapture (const juce::File&);
    void stopCapture();

    // Self-tests put the take, the outputs and the inputs on one axis of driver frames.
    int64_t getInputOnsetFrame (int channel) const { return gens[juce::jlimit (0, 1, channel)].onsetFrame; }
    int64_t getCaptureStartFrame() const { return captureStart; }

    // Manual mode: render this many frames now on the calling thread; returns the output.
    juce::AudioBuffer<float> processManual (int numFrames);

private:
    void renderBlock (float* outL, float* outR, int n);
    void threadLoop();
    juce::String outputPort() const;           // both with outputLock held
    void countLink (const juce::String& before);

    struct Gen
    {
        std::atomic<bool> sine { false };
        std::atomic<double> hz { 220.0 };
        std::atomic<float> amp { 0.0f };
        double phase = 0.0;
        bool wasOn = false;
        std::atomic<int64_t> onsetFrame { -1 }; // first frame of the latest switch-on
    };

    struct PendingMidi
    {
        int64_t atFrame;
        int note, velocity;
    };

    Mode mode;
    double sampleRate;
    int blockSize;
    std::atomic<int> callbackBlock { 0 }; // 0: the prepared block
    AudioBridge* bridge = nullptr;
    std::atomic<bool> running { false }, deviceOk { true };
    std::thread thread;
    Gen gens[2];
    std::vector<float> inBuf[2], outBuf[2];
    std::atomic<int64_t> framesDone { 0 };
    int loopbackDelay = 0;
    std::atomic<int> reportedLatency { 0 };
    std::vector<float> delayLine;
    size_t delayWrite = 0;

    mutable std::mutex outputLock;
    juce::String outputMatch;
    int outputAsked = 0, outputMoved = 0; // the last setOutputMatch(), and the last that is done
    int outputLinks = 1;
    juce::StringArray outputsAway, outputsWaking;
    mutable std::function<void()> beforeLook, afterLook;

    std::mutex midiLock;
    std::vector<PendingMidi> pendingMidi;

    std::mutex captureLock;
    juce::TimeSliceThread captureThread { "kb capture" };
    std::unique_ptr<juce::AudioFormatWriter::ThreadedWriter> capture;
    std::atomic<int64_t> captureStart { -1 };
};

} // namespace kb
