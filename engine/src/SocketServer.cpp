#include "SocketServer.h"

#include <cerrno>
#include <cstring>
#include <fcntl.h>
#include <poll.h>
#include <sys/socket.h>
#include <sys/stat.h>
#include <sys/un.h>
#include <unistd.h>

namespace kb
{

SocketServer::SocketServer (juce::File f, std::function<void (const juce::String&)> lineFn,
                            std::function<void()> connectFn)
    : socketFile (std::move (f)), onLine (std::move (lineFn)), onConnect (std::move (connectFn))
{
}

SocketServer::~SocketServer()
{
    stop();
}

bool SocketServer::start (juce::String& error)
{
    auto dir = socketFile.getParentDirectory();

    if (! dir.createDirectory())
    {
        error = "cannot create " + dir.getFullPathName();
        return false;
    }

    ::chmod (dir.getFullPathName().toRawUTF8(), 0700);
    ::unlink (socketFile.getFullPathName().toRawUTF8());

    listenFd = ::socket (AF_UNIX, SOCK_STREAM | SOCK_CLOEXEC, 0);

    if (listenFd < 0)
    {
        error = "socket: " + juce::String (std::strerror (errno));
        return false;
    }

    sockaddr_un addr {};
    addr.sun_family = AF_UNIX;
    auto path = socketFile.getFullPathName();

    if ((size_t) path.getNumBytesAsUTF8() >= sizeof (addr.sun_path))
    {
        error = "socket path too long";
        return false;
    }

    std::strncpy (addr.sun_path, path.toRawUTF8(), sizeof (addr.sun_path) - 1);

    if (::bind (listenFd, (sockaddr*) &addr, sizeof (addr)) != 0 || ::listen (listenFd, 4) != 0)
    {
        error = "bind/listen: " + juce::String (std::strerror (errno));
        return false;
    }

    ::chmod (path.toRawUTF8(), 0600);

    if (::pipe2 (wakePipe, O_CLOEXEC | O_NONBLOCK) != 0)
    {
        error = "pipe failed";
        return false;
    }

    running = true;
    reader = std::thread ([this] { readerLoop(); });
    writer = std::thread ([this] { writerLoop(); });
    return true;
}

void SocketServer::stop()
{
    if (! running.exchange (false))
        return;

    if (wakePipe[1] >= 0)
        (void) ::write (wakePipe[1], "x", 1);

    queueCv.notify_all();

    if (reader.joinable())
        reader.join();

    if (writer.joinable())
        writer.join();

    closeClient();

    if (listenFd >= 0)
        ::close (listenFd);

    for (auto& fd : wakePipe)
        if (fd >= 0)
            ::close (fd);

    listenFd = -1;
    ::unlink (socketFile.getFullPathName().toRawUTF8());
}

void SocketServer::closeClient()
{
    auto fd = clientFd.exchange (-1);

    if (fd >= 0)
    {
        ::shutdown (fd, SHUT_RDWR);
        ::close (fd);
    }
}

void SocketServer::send (const juce::String& line, bool isEvent)
{
    if (clientFd.load() < 0)
        return;

    {
        std::lock_guard<std::mutex> lock (queueLock);

        if (isEvent && queue.size() > 2000)
            return;

        queue.emplace_back (line + "\n", isEvent);
    }

    queueCv.notify_one();
}

void SocketServer::writerLoop()
{
    while (running)
    {
        std::pair<juce::String, bool> item;

        {
            std::unique_lock<std::mutex> lock (queueLock);
            queueCv.wait (lock, [this] { return ! queue.empty() || ! running; });

            if (! running)
                return;

            item = std::move (queue.front());
            queue.pop_front();
        }

        auto fd = clientFd.load();

        if (fd < 0)
            continue;

        const char* data = item.first.toRawUTF8();
        size_t remaining = item.first.getNumBytesAsUTF8();

        while (remaining > 0)
        {
            auto n = ::send (fd, data, remaining, MSG_NOSIGNAL);

            if (n < 0)
            {
                if (errno == EINTR)
                    continue;

                break; // the reader notices the dead client and drops it
            }

            data += n;
            remaining -= (size_t) n;
        }
    }
}

void SocketServer::readerLoop()
{
    std::string pending;
    char buf[65536];

    while (running)
    {
        pollfd fds[3] {};
        int n = 0;
        fds[n++] = { listenFd, POLLIN, 0 };
        fds[n++] = { wakePipe[0], POLLIN, 0 };
        auto fd = clientFd.load();

        if (fd >= 0)
            fds[n++] = { fd, POLLIN, 0 };

        if (::poll (fds, (nfds_t) n, 500) <= 0)
            continue;

        if (fds[1].revents != 0)
            break;

        if ((fds[0].revents & POLLIN) != 0)
        {
            auto newFd = ::accept4 (listenFd, nullptr, nullptr, SOCK_CLOEXEC);

            if (newFd >= 0)
            {
                closeClient();
                {
                    std::lock_guard<std::mutex> lock (queueLock);
                    queue.clear();
                }
                pending.clear();
                clientFd = newFd;
                ++connectionId;

                if (onConnect)
                    onConnect();
            }

            continue;
        }

        if (fd >= 0 && n == 3 && fds[2].revents != 0)
        {
            auto got = ::recv (fd, buf, sizeof (buf), 0);

            if (got <= 0)
            {
                if (got < 0 && errno == EINTR)
                    continue;

                if (clientFd.load() == fd)
                    closeClient();

                pending.clear();
                continue;
            }

            pending.append (buf, (size_t) got);

            for (auto pos = pending.find ('\n'); pos != std::string::npos; pos = pending.find ('\n'))
            {
                auto line = juce::String::fromUTF8 (pending.data(), (int) pos);
                pending.erase (0, pos + 1);

                if (line.trim().isNotEmpty() && onLine)
                    onLine (line);
            }

            // A song is far below this; anything bigger is a broken client.
            if (pending.size() > 64 * 1024 * 1024)
            {
                closeClient();
                pending.clear();
            }
        }
    }
}

} // namespace kb
