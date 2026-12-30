#include "JackDriver.h"
#include <cstring>
#include <iostream>

namespace kb
{

JackDriver::JackDriver (juce::String match, juce::String outMatch, bool outputs, int block, double rate)
    : inputMatch (std::move (match)), outputMatch (std::move (outMatch)), connectOutputs (outputs),
      wantedBlock (block), wantedRate (rate)
{
}

JackDriver::~JackDriver()
{
    stop();
}

bool JackDriver::open (juce::String& error)
{
    jack_status_t status {};

    // A request only (PipeWire's node.latency): the graph may run at another size, so the real
    // one is read below. A PIPEWIRE_LATENCY already in the environment wins.
    const auto latency = juce::String (wantedBlock) + "/" + juce::String (juce::roundToInt (wantedRate));
    setenv ("PIPEWIRE_LATENCY", latency.toRawUTF8(), 0);
    client = jack_client_open ("KrasiBeats", JackNoStartServer, &status);

    if (client == nullptr)
    {
        error = "cannot connect to the sound server (JACK/PipeWire), status " + juce::String ((int) status);
        return false;
    }

    sampleRate = (double) jack_get_sample_rate (client);
    blockSize = (int) jack_get_buffer_size (client);
    serverBlock = blockSize;
    inPorts[0] = jack_port_register (client, "in_1", JACK_DEFAULT_AUDIO_TYPE, JackPortIsInput, 0);
    inPorts[1] = jack_port_register (client, "in_2", JACK_DEFAULT_AUDIO_TYPE, JackPortIsInput, 0);
    outPorts[0] = jack_port_register (client, "out_L", JACK_DEFAULT_AUDIO_TYPE, JackPortIsOutput, 0);
    outPorts[1] = jack_port_register (client, "out_R", JACK_DEFAULT_AUDIO_TYPE, JackPortIsOutput, 0);
    midiPort = jack_port_register (client, "midi_in", JACK_DEFAULT_MIDI_TYPE, JackPortIsInput, 0);

    if (inPorts[0] == nullptr || inPorts[1] == nullptr || outPorts[0] == nullptr || outPorts[1] == nullptr)
    {
        error = "cannot register ports";
        return false;
    }

    jack_set_process_callback (client, processCallback, this);
    jack_set_port_registration_callback (client, registrationCallback, this);
    jack_set_port_connect_callback (client, connectCallback, this);
    jack_set_buffer_size_callback (client, bufferSizeCallback, this);
    jack_on_shutdown (client, shutdownCallback, this);
    return true;
}

// The server may change its block later (another app asks for a smaller one). Tracktion stays
// prepared for the first size (the bridge splits bigger blocks); the port latencies change with
// it, so wake the watcher to read them now and re-apply the record adjustment.
int JackDriver::bufferSizeCallback (jack_nframes_t n, void* arg)
{
    auto* self = static_cast<JackDriver*> (arg);

    if (self->serverBlock.exchange ((int) n) != (int) n)
    {
        std::cerr << "[engine info] sound server block is now " << n << " (engine prepared for " << self->blockSize << ")" << std::endl;
        {
            std::lock_guard<std::mutex> lock (self->wakeLock);
            self->wake = true;
        }
        self->wakeCv.notify_one();
    }

    return 0;
}

void JackDriver::start (AudioBridge& b)
{
    bridge = &b;

    if (client == nullptr || active.exchange (true))
        return;

    jack_activate (client);
    quit = false;
    watcher = std::thread ([this] { watcherLoop(); });
    {
        std::lock_guard<std::mutex> lock (wakeLock);
        wake = true;
    }
    wakeCv.notify_one();
}

void JackDriver::stop()
{
    {
        std::lock_guard<std::mutex> lock (wakeLock);
        quit = true;
    }
    wakeCv.notify_one();

    if (watcher.joinable())
        watcher.join();

    if (client != nullptr)
    {
        if (active.exchange (false))
            jack_deactivate (client);

        jack_client_close (client);
        client = nullptr;
    }
}

int JackDriver::processCallback (jack_nframes_t n, void* arg)
{
    return static_cast<JackDriver*> (arg)->process (n);
}

int JackDriver::process (jack_nframes_t n)
{
    auto* in1 = static_cast<const float*> (jack_port_get_buffer (inPorts[0], n));
    auto* in2 = static_cast<const float*> (jack_port_get_buffer (inPorts[1], n));
    auto* outL = static_cast<float*> (jack_port_get_buffer (outPorts[0], n));
    auto* outR = static_cast<float*> (jack_port_get_buffer (outPorts[1], n));
    juce::MidiBuffer midi;

    if (midiPort != nullptr)
    {
        auto* mbuf = jack_port_get_buffer (midiPort, n);
        auto count = jack_midi_get_event_count (mbuf);

        for (uint32_t i = 0; i < count; ++i)
        {
            jack_midi_event_t ev;

            if (jack_midi_event_get (&ev, mbuf, i) == 0 && ev.size > 0 && ev.size <= 3)
                midi.addEvent (ev.buffer, (int) ev.size, (int) ev.time);
        }
    }

    if (bridge != nullptr)
    {
        // Unplugged inputs must record silence, not whatever the port last held.
        const bool ok = deviceOk.load();
        bridge->process (ok ? in1 : nullptr, ok ? in2 : nullptr, outL, outR, (int) n, midi);
    }
    else
    {
        std::memset (outL, 0, sizeof (float) * n);
        std::memset (outR, 0, sizeof (float) * n);
    }

    return 0;
}

void JackDriver::registrationCallback (jack_port_id_t, int, void* arg)
{
    auto* self = static_cast<JackDriver*> (arg);
    {
        std::lock_guard<std::mutex> lock (self->wakeLock);
        self->wake = true;
    }
    self->wakeCv.notify_one();
}

// Of every connection in the graph. Another program may take OUT L away and put it back between two
// looks of the watcher: the port is the same then, and its delay is told anew.
void JackDriver::connectCallback (jack_port_id_t a, jack_port_id_t b, int connected, void* arg)
{
    auto* self = static_cast<JackDriver*> (arg);
    const auto isOurs = [self] (jack_port_id_t id) { return jack_port_by_id (self->client, id) == self->outPorts[0]; };

    if (connected == 0 || ! (isOurs (a) || isOurs (b)))
        return;

    {
        std::lock_guard<std::mutex> lock (self->wakeLock);
        ++self->outputLinks;
    }
    self->wakeCv.notify_one();
}

void JackDriver::shutdownCallback (void* arg)
{
    auto* self = static_cast<JackDriver*> (arg);
    {
        // The client is dead now: the watcher's latency polling must not touch it again.
        std::lock_guard<std::mutex> lock (self->wakeLock);
        self->quit = true;
    }
    self->wakeCv.notify_one();

    if (self->deviceOk.exchange (false) && self->onDeviceChanged)
        self->onDeviceChanged (false, "The sound server stopped");

    if (self->onServerLost)
        self->onServerLost();
}

// A take that starts right after the outputs were connected to another device must be put right by
// that device's delay, so the output is not reported as known before the delay has settled. That
// holds for one that was asked for as for one that came back by itself.
void JackDriver::watcherLoop()
{
    using Clock = std::chrono::steady_clock;
    OutputInfo now;
    int asked = 0; // the setOutputMatch() that the ports are connected for
    int links = 0; // the outputLinks that it knows of
    std::optional<DelaySettling> settling;
    Clock::time_point connected;

    for (;;)
    {
        bool portsChanged = false, connect = false, linked = false;
        {
            std::unique_lock<std::mutex> lock (wakeLock);
            wakeCv.wait_for (lock, std::chrono::milliseconds (settling ? 50 : 1000), [&]
            {
                return wake || outputAsked != asked || outputLinks != links || quit;
            });

            if (quit)
                return;

            portsChanged = wake;
            wake = false;
            connect = portsChanged || outputAsked != asked;
            asked = outputAsked;
            linked = outputLinks != links;
            links = outputLinks;
        }

        // Ports arrive in bursts when a device appears; let the burst settle first.
        if (portsChanged)
            std::this_thread::sleep_for (std::chrono::milliseconds (300));

        // Not connected now, and the same as ever after connectAll(): it was gone and is back.
        const auto before = outputPort();

        if (connect)
            connectAll();
        else
            measureLatency();

        const auto port = outputPort();

        // Counted from the last connection that JACK told of, those of connectAll() too.
        if (port != now.port || port != before || linked)
        {
            now.port = port;
            settling.reset();
            connected = Clock::now();

            if (port.isNotEmpty())
            {
                settling.emplace();
                ++now.link;
            }
        }

        if (settling && settling->add (std::chrono::duration<double, std::milli> (Clock::now() - connected).count(), roundTrip))
            settling.reset();

        now.known = ! settling;

        if (now.known)
            now.move = asked;

        reportOutput (now, links);
    }
}

// The server settles our ports' latency after the connections are made, and changes it with
// the quantum, so the watcher re-reads it every second as well as after connecting.
void JackDriver::measureLatency()
{
    jack_latency_range_t cap {}, play {};
    jack_port_get_latency_range (inPorts[0], JackCaptureLatency, &cap);
    jack_port_get_latency_range (outPorts[0], JackPlaybackLatency, &play);
    const auto now = (int) (cap.max + play.max);

    if (roundTrip.exchange (now) != now && onLatencyChanged)
        onLatencyChanged();
}

// What OUT L is connected to now, also when another program moved it.
juce::String JackDriver::outputPort() const
{
    juce::String port;

    if (const char** connected = jack_port_get_connections (outPorts[0]))
    {
        if (connected[0] != nullptr)
            port = juce::String::fromUTF8 (connected[0]);

        jack_free (connected);
    }

    return port;
}

void JackDriver::reportOutput (const OutputInfo& now, int links)
{
    bool changed = false;
    {
        std::lock_guard<std::mutex> lock (stateLock);
        // Somebody may have asked while it was linking, and heard that it is not known.
        changed = linking || ! (now == output);
        linking = false;
        output = now;
        linksSeen = links;
    }

    if (changed && onOutputChanged)
        onOutputChanged();
}

// Not known either while a move waits for the watcher, or the ports would change in a take, nor
// after a connection that it has not looked at.
OutputInfo JackDriver::getOutput() const
{
    int asked = 0, links = 0;
    {
        std::lock_guard<std::mutex> lock (wakeLock);
        asked = outputAsked;
        links = outputLinks;
    }
    std::lock_guard<std::mutex> lock (stateLock);
    const bool looked = ! linking && output.move == asked && linksSeen == links;
    return { output.port, output.move, output.known && looked, output.link + links };
}

int JackDriver::setOutputMatch (const juce::String& match)
{
    if (! connectOutputs)
        return 0;

    {
        std::lock_guard<std::mutex> lock (stateLock);
        outputMatch = match;
    }
    int move = 0;
    {
        // After the name: the watcher never does this move with the name before.
        std::lock_guard<std::mutex> lock (wakeLock);
        move = ++outputAsked;
    }
    wakeCv.notify_one();
    return move;
}

juce::StringArray JackDriver::findPorts (unsigned long flags, const char* type) const
{
    juce::StringArray result;

    if (client == nullptr)
        return result;

    if (const char** ports = jack_get_ports (client, nullptr, type, flags))
    {
        for (int i = 0; ports[i] != nullptr; ++i)
            result.add (juce::String::fromUTF8 (ports[i]));

        jack_free (ports);
    }

    return result;
}

juce::String JackDriver::defaultSinkName() const
{
    juce::ChildProcess proc;

    if (! proc.start (juce::StringArray { "wpctl", "inspect", "@DEFAULT_AUDIO_SINK@" }, juce::ChildProcess::wantStdOut))
        return {};

    // Its lines fit into the pipe, so it ends before they are read. One that hangs, as the session
    // manager may, must not hold up the watcher.
    if (! proc.waitForProcessToFinish (2000))
    {
        proc.kill();
        proc.waitForProcessToFinish (200);
        return {};
    }

    for (auto line : juce::StringArray::fromLines (proc.readAllProcessOutput()))
    {
        line = line.trim().trimCharactersAtStart ("* ");

        if (line.startsWith ("node.description"))
            return line.fromFirstOccurrenceOf ("\"", false, false).upToLastOccurrenceOf ("\"", false, false);
    }

    return {};
}

OutputChoice JackDriver::chooseOutputPorts() const
{
    const auto physical = findPorts (JackPortIsInput | JackPortIsPhysical, JACK_DEFAULT_AUDIO_TYPE);
    std::vector<PlaybackPort> playback;

    for (auto& p : findPorts (JackPortIsInput, JACK_DEFAULT_AUDIO_TYPE))
        playback.push_back ({ p, physical.contains (p) });

    const auto ourName = juce::String::fromUTF8 (jack_get_client_name (client)) + ":";
    const auto match = [this]
    {
        std::lock_guard<std::mutex> lock (stateLock);
        return outputMatch;
    }();
    return chooseOutputs (playback, ourName, match, match.isEmpty() ? defaultSinkName() : juce::String());
}

void JackDriver::connectAll()
{
    if (client == nullptr)
        return;

    const auto ourName = juce::String::fromUTF8 (jack_get_client_name (client)) + ":";

    // Inputs: the interface's capture ports, in port-name order (AUX0 = IN 1, AUX1 = IN 2).
    juce::StringArray capture;

    for (auto& p : findPorts (JackPortIsOutput | JackPortIsPhysical, JACK_DEFAULT_AUDIO_TYPE))
        if (matchesPort (p, inputMatch))
            capture.add (p);

    capture.sort (true);
    juce::String newNames[2];

    for (int i = 0; i < 2; ++i)
    {
        auto ourPort = ourName + (i == 0 ? "in_1" : "in_2");
        const char** existing = jack_port_get_connections (inPorts[i]);

        if (existing != nullptr)
        {
            for (int k = 0; existing[k] != nullptr; ++k)
                if (i >= capture.size() || capture[i] != juce::String::fromUTF8 (existing[k]))
                    jack_disconnect (client, existing[k], ourPort.toRawUTF8());

            jack_free (existing);
        }

        if (i < capture.size())
        {
            if (! jack_port_connected_to (inPorts[i], capture[i].toRawUTF8()))
                jack_connect (client, capture[i].toRawUTF8(), ourPort.toRawUTF8());

            newNames[i] = capture[i];
        }
    }

    // Outputs: the device outputMatch names, else the default sink like any other app on this
    // desktop, and only those ports: after an unplug and replug the old default would go on
    // playing into the room. An unknown default sink (wpctl failed) leaves them as they are.
    if (connectOutputs)
    {
        const auto choice = chooseOutputPorts();

        // From the first new link on the delay is only a guess. The watcher says so when it is
        // done here; a take must not begin in between.
        if (! choice.ports.isEmpty() && choice.ports[0] != outputPort())
        {
            std::lock_guard<std::mutex> lock (stateLock);
            linking = true;
        }

        for (int i = 0; i < 2 && ! choice.keepAsIs; ++i)
        {
            const auto target = choice.ports.isEmpty() ? juce::String() : choice.ports[i];
            auto ourPort = ourName + (i == 0 ? "out_L" : "out_R");

            if (const char** existing = jack_port_get_connections (outPorts[i]))
            {
                for (int k = 0; existing[k] != nullptr; ++k)
                    if (target != juce::String::fromUTF8 (existing[k]))
                        jack_disconnect (client, ourPort.toRawUTF8(), existing[k]);

                jack_free (existing);
            }

            if (target.isNotEmpty() && ! jack_port_connected_to (outPorts[i], target.toRawUTF8()))
                jack_connect (client, ourPort.toRawUTF8(), target.toRawUTF8());
        }

        if (choice.summary != lastOutputs)
        {
            lastOutputs = choice.summary;
            std::cerr << "[engine info] " << choice.summary << std::endl;
        }
    }

    // MIDI: every hardware MIDI source except the loop-back "Midi Through".
    juce::StringArray sources;

    for (auto& p : findPorts (JackPortIsOutput | JackPortIsPhysical, JACK_DEFAULT_MIDI_TYPE))
    {
        if (p.containsIgnoreCase ("Midi Through"))
            continue;

        sources.add (p);

        if (! jack_port_connected_to (midiPort, p.toRawUTF8()))
            jack_connect (client, p.toRawUTF8(), (ourName + "midi_in").toRawUTF8());
    }

    measureLatency();
    const bool ok = ! capture.isEmpty();
    {
        std::lock_guard<std::mutex> lock (stateLock);
        inputNames[0] = newNames[0];
        inputNames[1] = newNames[1];
        midiSources = sources;
    }

    if (deviceOk.exchange (ok) != ok && onDeviceChanged)
        onDeviceChanged (ok, ok ? "Audio interface connected (" + capture[0].upToFirstOccurrenceOf (":", false, false) + ")"
                                : "Audio interface unplugged");
}

std::vector<InputInfo> JackDriver::getInputs() const
{
    std::lock_guard<std::mutex> lock (stateLock);
    return { { "in1", inputNames[0].isNotEmpty() ? inputNames[0] : juce::String ("IN 1"), inputNames[0].isNotEmpty() },
             { "in2", inputNames[1].isNotEmpty() ? inputNames[1] : juce::String ("IN 2"), inputNames[1].isNotEmpty() } };
}

juce::StringArray JackDriver::getMidiInputs() const
{
    std::lock_guard<std::mutex> lock (stateLock);
    return midiSources;
}

juce::StringArray JackDriver::describePorts() const
{
    juce::StringArray lines;

    for (auto& p : findPorts (0, nullptr))
        lines.add (p);

    lines.add ("default sink: " + defaultSinkName());
    lines.add ("output match: " + (outputMatch.isEmpty() ? juce::String ("none (outputs follow the default sink)") : "\"" + outputMatch + "\""));
    lines.add ("would pick: " + chooseOutputPorts().summary);
    lines.add ("round trip: " + juce::String (roundTrip.load()) + " samples");
    return lines;
}

} // namespace kb
