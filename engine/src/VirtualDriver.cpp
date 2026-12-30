#include "VirtualDriver.h"

namespace kb
{

VirtualDriver::VirtualDriver (Mode m, double sr, int bs, int loopback, bool latencyLate)
    : mode (m), sampleRate (sr), blockSize (bs), loopbackDelay (loopback), reportedLatency (latencyLate ? 0 : loopback)
{
    jassert (loopbackDelay == 0 || loopbackDelay >= blockSize);
    delayLine.assign ((size_t) (loopbackDelay + 4 * blockSize), 0.0f);

    for (auto& b : inBuf)
        b.resize ((size_t) blockSize);

    for (auto& b : outBuf)
        b.resize ((size_t) blockSize);
}

VirtualDriver::~VirtualDriver()
{
    stop();
    stopCapture();
}

std::vector<InputInfo> VirtualDriver::getInputs() const
{
    return { { "in1", "Virtual IN 1", deviceOk.load() }, { "in2", "Virtual IN 2", deviceOk.load() } };
}

void VirtualDriver::start (AudioBridge& b)
{
    bridge = &b;

    if (mode == Mode::realtime && ! running.exchange (true))
        thread = std::thread ([this] { threadLoop(); });
}

void VirtualDriver::stop()
{
    if (running.exchange (false) && thread.joinable())
        thread.join();
}

int VirtualDriver::getCallbackBlockSize() const
{
    const auto n = callbackBlock.load();
    return n > 0 ? std::min (n, blockSize) : blockSize;
}

void VirtualDriver::setCallbackBlock (int frames)
{
    callbackBlock = frames;
}

void VirtualDriver::setInput (int channel, bool sine, double hz, float amp)
{
    auto& g = gens[juce::jlimit (0, 1, channel)];
    g.hz = hz;
    g.amp = amp;
    g.sine = sine;
}

void VirtualDriver::addMidi (double secondsFromNow, int note, int velocity)
{
    std::lock_guard<std::mutex> lock (midiLock);
    pendingMidi.push_back ({ framesDone.load() + (int64_t) (secondsFromNow * sampleRate), note, velocity });
}

void VirtualDriver::setPlugged (bool plugged)
{
    if (deviceOk.exchange (plugged) != plugged && onDeviceChanged)
        onDeviceChanged (plugged, plugged ? "Virtual interface plugged in" : "Virtual interface unplugged");
}

void VirtualDriver::loseServer()
{
    if (deviceOk.exchange (false) && onDeviceChanged)
        onDeviceChanged (false, "The virtual sound server stopped");

    if (onServerLost)
        onServerLost();
}

void VirtualDriver::setReportedLatency (int samples)
{
    if (reportedLatency.exchange (samples) != samples && onLatencyChanged)
        onLatencyChanged();
}

// Every name is an output of this card, unless a test said that it is away.
juce::String VirtualDriver::outputPort() const
{
    if (outputsAway.contains (outputMatch))
        return {};

    return (outputMatch.isEmpty() ? juce::String ("Virtual output:") : outputMatch) + "playback_1";
}

void VirtualDriver::countLink (const juce::String& before)
{
    const auto now = outputPort();

    if (now.isNotEmpty() && now != before)
        ++outputLinks;
}

OutputInfo VirtualDriver::getOutput() const
{
    OutputInfo now;
    std::function<void()> first, then;
    {
        std::lock_guard<std::mutex> lock (outputLock);
        std::swap (first, beforeLook);
    }

    if (first)
        first();

    {
        std::lock_guard<std::mutex> lock (outputLock);
        now.port = outputPort();
        now.move = outputMoved;
        now.known = ! outputsWaking.contains (outputMatch);
        now.link = outputLinks;
        std::swap (then, afterLook);
    }

    if (then)
        then();

    return now;
}

void VirtualDriver::beforeNextLook (std::function<void()> first)
{
    std::lock_guard<std::mutex> lock (outputLock);
    beforeLook = std::move (first);
}

void VirtualDriver::afterNextLook (std::function<void()> then)
{
    std::lock_guard<std::mutex> lock (outputLock);
    afterLook = std::move (then);
}

int VirtualDriver::setOutputMatch (const juce::String& match)
{
    int move = 0;
    {
        std::lock_guard<std::mutex> lock (outputLock);
        const auto port = outputPort();
        outputMatch = match;
        countLink (port);
        move = ++outputAsked;

        if (! outputsWaking.contains (match))
            outputMoved = move;
    }

    if (onOutputChanged)
        onOutputChanged();

    return move;
}

void VirtualDriver::setOutputPlugged (const juce::String& match, bool plugged, bool settled)
{
    const auto before = getOutput();
    {
        std::lock_guard<std::mutex> lock (outputLock);
        outputsAway.removeString (match);
        outputsWaking.removeString (match);

        if (! plugged)
            outputsAway.add (match);

        if (! settled)
            outputsWaking.add (match);

        countLink (before.port);

        if (! outputsWaking.contains (outputMatch))
            outputMoved = outputAsked;
    }

    if (! (getOutput() == before) && onOutputChanged)
        onOutputChanged();
}

bool VirtualDriver::startCapture (const juce::File& file)
{
    stopCapture();
    file.deleteFile();
    juce::WavAudioFormat wav;
    std::unique_ptr<juce::OutputStream> out = std::make_unique<juce::FileOutputStream> (file);
    auto options = juce::AudioFormatWriterOptions{}.withSampleRate (sampleRate).withNumChannels (2)
                                                    .withBitsPerSample (32);
    auto writer = wav.createWriterFor (out, options);

    if (writer == nullptr)
        return false;

    captureThread.startThread();
    std::lock_guard<std::mutex> lock (captureLock);
    captureStart = -1;
    capture = std::make_unique<juce::AudioFormatWriter::ThreadedWriter> (writer.release(), captureThread, 1 << 18);
    return true;
}

void VirtualDriver::stopCapture()
{
    std::unique_ptr<juce::AudioFormatWriter::ThreadedWriter> old;
    {
        std::lock_guard<std::mutex> lock (captureLock);
        old = std::move (capture);
    }
    old.reset(); // flushes and closes the file
}

void VirtualDriver::renderBlock (float* outL, float* outR, int n)
{
    const bool plugged = deviceOk.load();

    for (int ch = 0; ch < 2; ++ch)
    {
        auto& g = gens[ch];
        auto* dst = inBuf[ch].data();
        const bool on = plugged && g.sine.load();
        const double inc = juce::MathConstants<double>::twoPi * g.hz.load() / sampleRate;
        const float amp = g.amp.load();

        if (on && ! g.wasOn)
            g.onsetFrame = framesDone.load();

        g.wasOn = on;

        for (int i = 0; i < n; ++i)
        {
            dst[i] = on ? amp * (float) std::sin (g.phase) : 0.0f;
            g.phase = std::fmod (g.phase + inc, juce::MathConstants<double>::twoPi);
        }
    }

    if (loopbackDelay > 0)
    {
        const auto size = delayLine.size();
        auto read = (delayWrite + size - (size_t) loopbackDelay) % size;

        for (int i = 0; i < n; ++i)
            inBuf[0][(size_t) i] = plugged ? delayLine[(read + (size_t) i) % size] : 0.0f;
    }

    juce::MidiBuffer midi;
    {
        std::unique_lock<std::mutex> lock (midiLock, std::try_to_lock);

        if (lock.owns_lock() && ! pendingMidi.empty())
        {
            const auto start = framesDone.load();

            for (auto it = pendingMidi.begin(); it != pendingMidi.end();)
            {
                if (it->atFrame < start + n)
                {
                    auto pos = (int) juce::jlimit<int64_t> (0, n - 1, it->atFrame - start);
                    midi.addEvent (it->velocity > 0 ? juce::MidiMessage::noteOn (10, it->note, (juce::uint8) it->velocity)
                                                    : juce::MidiMessage::noteOff (10, it->note), pos);
                    it = pendingMidi.erase (it);
                }
                else
                {
                    ++it;
                }
            }
        }
    }

    if (bridge != nullptr)
        bridge->process (inBuf[0].data(), inBuf[1].data(), outL, outR, n, midi);

    if (loopbackDelay > 0)
    {
        const auto size = delayLine.size();

        for (int i = 0; i < n; ++i)
            delayLine[(delayWrite + (size_t) i) % size] = outL[i];

        delayWrite = (delayWrite + (size_t) n) % size;
    }

    {
        std::unique_lock<std::mutex> lock (captureLock, std::try_to_lock);

        if (lock.owns_lock() && capture != nullptr)
        {
            if (captureStart < 0)
                captureStart = framesDone.load();

            const float* chans[] = { outL, outR };
            capture->write (chans, n);
        }
    }

    framesDone += n;
}

juce::AudioBuffer<float> VirtualDriver::processManual (int numFrames)
{
    juce::AudioBuffer<float> out (2, numFrames);

    for (int done = 0; done < numFrames;)
    {
        auto n = std::min (getCallbackBlockSize(), numFrames - done);
        renderBlock (out.getWritePointer (0, done), out.getWritePointer (1, done), n);
        done += n;
    }

    return out;
}

void VirtualDriver::threadLoop()
{
    auto next = juce::Time::getMillisecondCounterHiRes();

    while (running)
    {
        const auto n = getCallbackBlockSize();
        renderBlock (outBuf[0].data(), outBuf[1].data(), n);
        next += 1000.0 * n / sampleRate;
        auto now = juce::Time::getMillisecondCounterHiRes();

        if (next > now)
            juce::Thread::sleep ((int) (next - now));
        else if (now - next > 200.0)
            next = now; // fell far behind (debugger, suspend): do not try to catch up
    }
}

} // namespace kb
