#pragma once

#include <juce_core/juce_core.h>
#include <atomic>
#include <condition_variable>
#include <deque>
#include <functional>
#include <mutex>
#include <thread>

namespace kb
{

// Unix-socket server for one client at a time (the core). The newest connection wins, so a
// restarted core never waits behind a stale one. Lines in go to onLine on the reader thread.
class SocketServer
{
public:
    SocketServer (juce::File socketFile, std::function<void (const juce::String&)> onLine,
                  std::function<void()> onConnect);
    ~SocketServer();

    bool start (juce::String& error);
    void stop();

    // Thread-safe. What may be dropped is, when the client lags far behind.
    void send (const juce::String& line, bool mayDrop);

    bool hasClient() const noexcept { return clientFd.load() >= 0; }

private:
    void readerLoop();
    void writerLoop();
    void closeClient();

    juce::File socketFile;
    std::function<void (const juce::String&)> onLine;
    std::function<void()> onConnect;

    int listenFd = -1;
    std::atomic<int> clientFd { -1 };
    std::atomic<bool> running { false };
    int wakePipe[2] { -1, -1 };

    std::thread reader, writer;
    std::mutex queueLock;
    std::condition_variable queueCv;
    std::deque<juce::String> queue;
    std::atomic<uint64_t> connectionId { 0 };
};

} // namespace kb
