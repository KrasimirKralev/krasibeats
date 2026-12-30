#pragma once

#include "Driver.h"
#include "OutputRouting.h"
#include <jack/jack.h>
#include <jack/midiport.h>
#include <condition_variable>
#include <mutex>
#include <optional>
#include <thread>

namespace kb
{

// Our own JACK client on PipeWire's libjack (run through pw-jack). Inputs follow the interface
// named by inputMatch, or the first one found without it; outputs go to the one named by
// outputMatch, or follow the default sink without one; it reconnects when ports come and go, and
// when setOutputMatch() names another output.
class JackDriver : public Driver
{
public:
    // wantedBlock / wantedRate: the block size the engine asks the sound server for.
    JackDriver (juce::String inputMatch, juce::String outputMatch, bool connectOutputs, int wantedBlock, double wantedRate);
    ~JackDriver() override;

    juce::String getName() const override { return "jack"; }
    bool open (juce::String& error) override;
    double getSampleRate() const override { return sampleRate; }
    int getBlockSize() const override { return blockSize; }
    int getCallbackBlockSize() const override { return std::min (blockSize, serverBlock.load()); }
    void start (AudioBridge&) override;
    void stop() override;
    bool isDeviceOk() const override { return deviceOk; }
    std::vector<InputInfo> getInputs() const override;
    juce::StringArray getMidiInputs() const override;
    int getRoundTripLatency() const override { return roundTrip; }
    OutputInfo getOutput() const override;
    int setOutputMatch (const juce::String&) override;

    // Diagnostics for --list-ports.
    juce::StringArray describePorts() const;

private:
    static int processCallback (jack_nframes_t, void*);
    static void registrationCallback (jack_port_id_t, int, void*);
    static void connectCallback (jack_port_id_t, jack_port_id_t, int, void*);
    static void shutdownCallback (void*);
    static int bufferSizeCallback (jack_nframes_t, void*);
    int process (jack_nframes_t);
    void watcherLoop();
    void connectAll();
    void measureLatency();
    juce::String outputPort() const;
    void reportOutput (const OutputInfo&, int links);
    juce::StringArray findPorts (unsigned long flags, const char* type) const;
    juce::String defaultSinkName() const;
    OutputChoice chooseOutputPorts() const;

    juce::String inputMatch, outputMatch; // outputMatch: under stateLock, it may change
    bool connectOutputs;
    int wantedBlock;
    double wantedRate;
    std::atomic<int> serverBlock { 0 };
    jack_client_t* client = nullptr;
    jack_port_t* inPorts[2] { nullptr, nullptr };
    jack_port_t* outPorts[2] { nullptr, nullptr };
    jack_port_t* midiPort = nullptr;
    double sampleRate = 48000.0;
    int blockSize = 256;
    std::atomic<int> roundTrip { 0 };
    std::atomic<bool> deviceOk { false }, active { false };
    AudioBridge* bridge = nullptr;
    juce::String inputNames[2];
    juce::StringArray midiSources;
    OutputInfo output;
    int linksSeen = 0;    // the outputLinks that it was looked at after
    bool linking = false; // the outputs are being connected to another device
    juce::String lastOutputs; // watcher thread: the outputs log only on change
    mutable std::mutex stateLock;

    std::thread watcher;
    mutable std::mutex wakeLock;
    std::condition_variable wakeCv;
    bool wake = false, quit = false;
    int outputAsked = 0; // the last setOutputMatch(): the watcher does it
    int outputLinks = 0; // the connections of OUT L that JACK told of, also those of other programs
};

} // namespace kb
