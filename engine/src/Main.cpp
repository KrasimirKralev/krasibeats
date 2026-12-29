#include "EngineApp.h"
#include "JackDriver.h"
#include <csignal>
#include <iostream>

namespace kb
{
int runSelfTests (const juce::String& filter);
}

namespace
{
    std::atomic<bool> quitRequested { false };

    void onSignal (int)
    {
        quitRequested = true;
    }

    struct QuitWatcher : juce::Timer
    {
        void timerCallback() override
        {
            if (quitRequested)
                juce::MessageManager::getInstance()->stopDispatchLoop();
        }
    };

    void usage()
    {
        std::cerr << "krasibeats-engine --socket PATH [--driver jack|virtual] [--sample-rate N] [--block-size N]\n"
                     "                  [--input-match TEXT] [--no-output-connect] [--config-dir DIR] [--kit-dir DIR]\n"
                     "                  [--output-match TEXT] [--virtual-loopback SAMPLES]\n"
                     "--input-match / --output-match pick the interface whose port names contain TEXT,\n"
                     "or whose own name is TEXT when that ends with a colon;\n"
                     "with no --input-match the first inputs found are taken, and with no --output-match\n"
                     "the outputs follow the default sink.\n"
                     "krasibeats-engine --selftest [NAME]   |   --list-ports\n"
                     "The drum kit is read from --kit-dir, else <binary dir>/assets/kit, else the source tree.\n";
    }
}

int main (int argc, char** argv)
{
    juce::ScopedJuceInitialiser_GUI juceInit;
    kb::Options options;
    bool selftest = false, listPorts = false, badLoopback = false;
    juce::String filter;

    for (int i = 1; i < argc; ++i)
    {
        const juce::String arg (argv[i]);
        auto next = [&] { return i + 1 < argc ? juce::String (argv[++i]) : juce::String(); };

        if (arg == "--socket")                 options.socket = juce::File (next());
        else if (arg == "--driver")            options.driver = next();
        else if (arg == "--sample-rate")       options.sampleRate = next().getDoubleValue();
        else if (arg == "--block-size")        options.blockSize = next().getIntValue();
        else if (arg == "--input-match")       options.inputMatch = next();
        else if (arg == "--output-match")      options.outputMatch = next();
        else if (arg == "--no-output-connect") options.connectOutputs = false;
        else if (arg == "--config-dir")        options.configDir = juce::File (next());
        else if (arg == "--kit-dir")           options.kitDir = juce::File::getCurrentWorkingDirectory().getChildFile (next());
        else if (arg == "--list-ports")        listPorts = true;
        else if (arg == "--help" || arg == "-h")
        {
            usage();
            return 0;
        }
        else if (arg == "--virtual-loopback")
        {
            // A cable from OUT L back into IN 1 this many samples later, reported as the round trip.
            const auto value = next();
            badLoopback = value.isEmpty() || ! value.containsOnly ("0123456789");
            options.virtualLoopback = value.getIntValue();
        }
        else if (arg == "--selftest")
        {
            selftest = true;

            if (i + 1 < argc && argv[i + 1][0] != '-')
                filter = argv[++i];
        }
        else
        {
            usage();
            return 2;
        }
    }

    // The cable delays by at least one block, and Tracktion undoes at most 500 ms of round trip.
    const auto maxLoopback = (int) (options.sampleRate / 2);

    if (badLoopback || (options.virtualLoopback != 0 && (options.driver != "virtual" || options.virtualLoopback < options.blockSize
                                                         || options.virtualLoopback > maxLoopback)))
    {
        std::cerr << "--virtual-loopback takes 0 (off) or " << options.blockSize << " to " << maxLoopback
                  << " samples (one block to 500 ms), with --driver virtual" << std::endl;
        return 2;
    }

    if (selftest)
        return kb::runSelfTests (filter);

    if (listPorts)
    {
        kb::JackDriver driver (options.inputMatch, options.outputMatch, false, options.blockSize, options.sampleRate);
        juce::String error;

        if (! driver.open (error))
        {
            std::cerr << error << std::endl;
            return 1;
        }

        for (auto& line : driver.describePorts())
            std::cout << line << "\n";

        return 0;
    }

    if (options.socket == juce::File())
    {
        usage();
        return 2;
    }

    std::signal (SIGTERM, onSignal);
    std::signal (SIGINT, onSignal);
    std::signal (SIGPIPE, SIG_IGN);

    kb::EngineApp app (options);
    juce::String error;

    if (! app.start (error))
    {
        std::cerr << "engine failed to start: " << error << std::endl;
        return 1;
    }

    int exitCode = 0;
    app.onExit = [&exitCode] (int code)
    {
        exitCode = code;
        juce::MessageManager::getInstance()->stopDispatchLoop();
    };

    QuitWatcher watcher;
    watcher.startTimer (100);
    juce::MessageManager::getInstance()->runDispatchLoop();
    app.shutdown();
    return exitCode;
}
